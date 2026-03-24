'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { photoAnalysisQueue } = require('../queues');
const webhookVerify = require('../middleware/webhookVerify');
const logger = require('../utils/logger');

const router = express.Router();

// Apply webhook signature verification to all webhook routes
router.use(webhookVerify);

/**
 * POST /webhooks/breezeway
 * Receives events from Breezeway.
 */
router.post('/breezeway', async (req, res) => {
  const event = req.body;
  const eventType = event?.event || event?.type || event?.event_type;

  logger.info('Received Breezeway webhook', {
    eventType,
    checklistId: event?.checklist_id || event?.data?.checklist_id,
    ip: req.ip,
  });

  // Always respond 200 immediately to prevent Breezeway timeouts
  res.status(200).json({ received: true, eventType });

  // Process asynchronously
  setImmediate(async () => {
    try {
      switch (eventType) {
        case 'checklist.submitted':
        case 'checklist_submitted':
          await handleChecklistSubmitted(event);
          break;

        case 'checklist.photo_added':
        case 'checklist_photo_added':
          await handlePhotoAdded(event);
          break;

        case 'checklist.completed':
        case 'checklist_completed':
          await handleChecklistCompleted(event);
          break;

        default:
          logger.debug('Unhandled Breezeway event type', { eventType });
      }
    } catch (err) {
      logger.error('Error processing Breezeway webhook', {
        eventType,
        error: err.message,
        stack: err.stack,
      });
    }
  });
});

/**
 * Handle checklist.submitted event.
 * Creates inspection record and queues all photos for analysis.
 */
async function handleChecklistSubmitted(event) {
  const data = event.data || event;
  const {
    checklist_id,
    property_id,
    unit_id,
    cleaner_name,
    cleaner,
    items,
    submitted_at,
    property_name,
    unit_name,
  } = data;

  if (!checklist_id) {
    logger.warn('handleChecklistSubmitted: missing checklist_id', { data });
    return;
  }

  logger.info('Processing checklist submitted', {
    checklistId: checklist_id,
    propertyId: property_id,
    unitId: unit_id,
  });

  // Find or create the unit record
  let dbUnit = null;
  try {
    dbUnit = await findOrCreateUnit(property_id, unit_id, unit_name, property_name);
  } catch (err) {
    logger.error('Failed to find/create unit for checklist', {
      checklistId: checklist_id,
      error: err.message,
    });
    return;
  }

  const cleanerName = cleaner_name || cleaner?.name || 'Unknown';

  // Check if inspection already exists (idempotency)
  const existing = await db.query(
    'SELECT id FROM inspections WHERE breezeway_checklist_id = $1',
    [checklist_id]
  );
  if (existing.rows.length > 0) {
    logger.info('Inspection already exists for checklist', {
      checklistId: checklist_id,
      inspectionId: existing.rows[0].id,
    });
    return;
  }

  // Collect all photos across all items
  const photosToProcess = [];
  const itemsList = Array.isArray(items) ? items : [];

  for (const item of itemsList) {
    const photoUrls = item.photo_urls || item.photos || item.images || [];
    for (const url of photoUrls) {
      if (url) {
        photosToProcess.push({
          taskName: item.task_name || item.name || item.title || 'Inspection',
          photoUrl: typeof url === 'string' ? url : url.url,
        });
      }
    }
  }

  const totalPhotos = photosToProcess.length;

  // Create the inspection record
  let inspectionId;
  try {
    const result = await db.query(
      `INSERT INTO inspections
         (unit_id, breezeway_checklist_id, breezeway_property_id, breezeway_unit_id,
          cleaner_name, submitted_at, pass_fail, total_photos, processed_photos)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, 0)
       RETURNING id`,
      [
        dbUnit.id,
        checklist_id,
        property_id || null,
        unit_id || null,
        cleanerName,
        submitted_at ? new Date(submitted_at) : new Date(),
        totalPhotos,
      ]
    );
    inspectionId = result.rows[0].id;
    logger.info('Inspection created', { inspectionId, checklistId: checklist_id, totalPhotos });
  } catch (err) {
    logger.error('Failed to create inspection record', { checklistId: checklist_id, error: err.message });
    return;
  }

  // Create inspection_photo records and queue jobs
  let queuedCount = 0;
  for (const photo of photosToProcess) {
    try {
      const photoResult = await db.query(
        `INSERT INTO inspection_photos (inspection_id, task_name, photo_url, pass_fail)
         VALUES ($1, $2, $3, 'PENDING')
         RETURNING id`,
        [inspectionId, photo.taskName, photo.photoUrl]
      );
      const photoId = photoResult.rows[0].id;

      await photoAnalysisQueue.add(
        {
          photoId,
          photoUrl: photo.photoUrl,
          taskName: photo.taskName,
          inspectionId,
          unitId: dbUnit.id,
          cleanerName,
          propertyName: dbUnit.property_name || 'Unknown Property',
          unitName: dbUnit.unit_name || 'Unknown Unit',
        },
        {
          jobId: `photo-${photoId}`,
          priority: 1,
        }
      );

      queuedCount++;
    } catch (err) {
      logger.error('Failed to queue photo job', {
        inspectionId,
        taskName: photo.taskName,
        error: err.message,
      });
    }
  }

  logger.info('Photos queued for analysis', {
    inspectionId,
    checklistId: checklist_id,
    total: totalPhotos,
    queued: queuedCount,
  });
}

/**
 * Handle checklist.photo_added event.
 * Queues a single photo for analysis.
 */
async function handlePhotoAdded(event) {
  const data = event.data || event;
  const { checklist_id, task_name, photo_url, photo } = data;

  const url = photo_url || photo?.url;
  if (!checklist_id || !url) {
    logger.warn('handlePhotoAdded: missing checklist_id or photo_url', { data });
    return;
  }

  logger.info('Processing photo added', { checklistId: checklist_id, taskName: task_name });

  // Find the existing inspection
  const inspResult = await db.query(
    `SELECT i.id, i.unit_id, i.cleaner_name,
            u.name as unit_name, p.name as property_name
     FROM inspections i
     JOIN units u ON u.id = i.unit_id
     JOIN properties p ON p.id = u.property_id
     WHERE i.breezeway_checklist_id = $1`,
    [checklist_id]
  );

  if (!inspResult.rows.length) {
    logger.warn('No inspection found for checklist', { checklistId: checklist_id });
    return;
  }

  const inspection = inspResult.rows[0];

  // Create photo record
  const photoResult = await db.query(
    `INSERT INTO inspection_photos (inspection_id, task_name, photo_url, pass_fail)
     VALUES ($1, $2, $3, 'PENDING')
     RETURNING id`,
    [inspection.id, task_name || 'Inspection', url]
  );
  const photoId = photoResult.rows[0].id;

  // Update total_photos count
  await db.query(
    'UPDATE inspections SET total_photos = total_photos + 1 WHERE id = $1',
    [inspection.id]
  );

  // Queue the job
  await photoAnalysisQueue.add({
    photoId,
    photoUrl: url,
    taskName: task_name || 'Inspection',
    inspectionId: inspection.id,
    unitId: inspection.unit_id,
    cleanerName: inspection.cleaner_name,
    propertyName: inspection.property_name,
    unitName: inspection.unit_name,
  });

  logger.info('Single photo queued for analysis', { photoId, inspectionId: inspection.id });
}

/**
 * Handle checklist.completed event.
 * Triggers final scoring/status update.
 */
async function handleChecklistCompleted(event) {
  const data = event.data || event;
  const { checklist_id } = data;

  if (!checklist_id) return;

  logger.info('Processing checklist completed', { checklistId: checklist_id });

  // Find inspection and check if all photos are processed
  const result = await db.query(
    `SELECT id, total_photos, processed_photos, pass_fail
     FROM inspections
     WHERE breezeway_checklist_id = $1`,
    [checklist_id]
  );

  if (!result.rows.length) {
    logger.warn('No inspection found for completed checklist', { checklistId: checklist_id });
    return;
  }

  const inspection = result.rows[0];
  logger.info('Checklist completion processed', {
    inspectionId: inspection.id,
    processed: inspection.processed_photos,
    total: inspection.total_photos,
    passFail: inspection.pass_fail,
  });
}

/**
 * Find or create a unit record, along with its parent property if needed.
 */
async function findOrCreateUnit(breezePropertyId, breezeUnitId, unitName, propertyName) {
  // Try to find by Breezeway unit ID
  if (breezeUnitId) {
    const result = await db.query(
      `SELECT u.id, u.name as unit_name, p.name as property_name
       FROM units u
       JOIN properties p ON p.id = u.property_id
       WHERE u.breezeway_unit_id = $1`,
      [breezeUnitId]
    );
    if (result.rows.length > 0) {
      return result.rows[0];
    }
  }

  // Find or create property first
  let propertyId;
  const propName = propertyName || `Property ${breezePropertyId || 'Unknown'}`;

  if (breezePropertyId) {
    // Try to find property by a naming convention
    const propResult = await db.query(
      `SELECT id, name FROM properties WHERE name = $1 LIMIT 1`,
      [propName]
    );
    if (propResult.rows.length > 0) {
      propertyId = propResult.rows[0].id;
    }
  }

  if (!propertyId) {
    // Find the first/default property, or create one
    const defaultProp = await db.query('SELECT id, name FROM properties LIMIT 1');
    if (defaultProp.rows.length > 0) {
      propertyId = defaultProp.rows[0].id;
    } else {
      const newProp = await db.query(
        'INSERT INTO properties (name) VALUES ($1) RETURNING id, name',
        [propName]
      );
      propertyId = newProp.rows[0].id;
    }
  }

  // Create the unit
  const uName = unitName || `Unit ${breezeUnitId || 'Unknown'}`;
  const unitResult = await db.query(
    `INSERT INTO units (property_id, name, breezeway_unit_id)
     VALUES ($1, $2, $3)
     RETURNING id, name as unit_name`,
    [propertyId, uName, breezeUnitId || null]
  );

  // Get property name for return value
  const propInfo = await db.query('SELECT name FROM properties WHERE id = $1', [propertyId]);

  return {
    id: unitResult.rows[0].id,
    unit_name: unitResult.rows[0].unit_name,
    property_name: propInfo.rows[0]?.name || propName,
  };
}

module.exports = router;
