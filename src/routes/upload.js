'use strict';

/**
 * Manual Upload Route
 * Allows photos to be submitted directly without Breezeway.
 * POST /upload  — multipart/form-data
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { photoAnalysisQueue } = require('../queues');
const storageService = require('../services/storage');
const logger = require('../utils/logger');
const config = require('../config');

const router = express.Router();

// ─── Multer Setup ─────────────────────────────────────────────────────────────

const storage = multer.memoryStorage(); // Keep in memory, we'll save to storage service

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024, files: 20 }, // 20MB per file, max 20 files
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic'];
    if (allowed.includes(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error(`Invalid file type: ${file.mimetype}. Only JPEG, PNG, WebP, HEIC allowed.`));
    }
  },
});

// ─── POST /upload ─────────────────────────────────────────────────────────────

/**
 * Submit a manual inspection with photos.
 *
 * Form fields:
 *   property_id   — UUID of property (required if unit_id not given)
 *   unit_id       — UUID of unit (optional — will use/create default unit for property)
 *   unit_name     — Name of unit (used when creating a new unit)
 *   cleaner_name  — Name of cleaner/inspector
 *   task_names    — JSON array of task names matching photo order, e.g. ["Bedroom","Bathroom"]
 *                   OR a single string applied to all photos
 *   notes         — Optional general notes
 *
 * Files:
 *   photos[]      — One or more image files
 */
router.post('/', upload.array('photos'), async (req, res) => {
  const files = req.files || [];

  if (files.length === 0) {
    return res.status(400).json({ error: 'At least one photo is required.' });
  }

  const { property_id, unit_id: unitIdParam, unit_name, cleaner_name, notes } = req.body;

  // Parse task_names — could be JSON array or single string
  let taskNames = [];
  try {
    const raw = req.body.task_names || req.body.task_name || 'General Inspection';
    taskNames = typeof raw === 'string'
      ? (raw.startsWith('[') ? JSON.parse(raw) : new Array(files.length).fill(raw))
      : raw;
  } catch (_) {
    taskNames = new Array(files.length).fill('General Inspection');
  }

  // Pad taskNames to match file count
  while (taskNames.length < files.length) {
    taskNames.push(taskNames[taskNames.length - 1] || 'General Inspection');
  }

  try {
    // ── 1. Resolve or create unit ────────────────────────────────────────────
    let unitId = unitIdParam;

    if (!unitId) {
      if (!property_id) {
        return res.status(400).json({ error: 'Either unit_id or property_id is required.' });
      }

      // Check property exists
      const propResult = await db.query('SELECT id, name FROM properties WHERE id = $1', [property_id]);
      if (propResult.rows.length === 0) {
        return res.status(404).json({ error: `Property not found: ${property_id}` });
      }

      const resolvedUnitName = unit_name || 'Default Unit';

      // Find or create a unit with that name under this property
      const existingUnit = await db.query(
        'SELECT id FROM units WHERE property_id = $1 AND name = $2',
        [property_id, resolvedUnitName]
      );

      if (existingUnit.rows.length > 0) {
        unitId = existingUnit.rows[0].id;
      } else {
        const newUnit = await db.query(
          'INSERT INTO units (property_id, name) VALUES ($1, $2) RETURNING id',
          [property_id, resolvedUnitName]
        );
        unitId = newUnit.rows[0].id;
        logger.info('Created new unit for manual upload', { unitId, property_id, name: resolvedUnitName });
      }
    }

    // Verify unit exists and get property info
    const unitResult = await db.query(
      `SELECT u.id, u.name AS unit_name, p.name AS property_name, p.slack_channel, p.global_standards_json
       FROM units u
       JOIN properties p ON p.id = u.property_id
       WHERE u.id = $1`,
      [unitId]
    );

    if (unitResult.rows.length === 0) {
      return res.status(404).json({ error: `Unit not found: ${unitId}` });
    }

    const unitInfo = unitResult.rows[0];

    // ── 2. Create inspection record ──────────────────────────────────────────
    const inspectionResult = await db.query(
      `INSERT INTO inspections (unit_id, cleaner_name, submitted_at, pass_fail, notes)
       VALUES ($1, $2, NOW(), 'PENDING', $3)
       RETURNING id`,
      [unitId, cleaner_name || 'Manual Upload', notes || null]
    );

    const inspectionId = inspectionResult.rows[0].id;
    logger.info('Created inspection for manual upload', {
      inspectionId,
      unitId,
      cleaner: cleaner_name,
      photoCount: files.length,
    });

    // ── 3. Save each photo and queue for analysis ────────────────────────────
    const photoRecords = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const taskName = taskNames[i] || 'General Inspection';
      const filename = `${uuidv4()}${path.extname(file.originalname) || '.jpg'}`;

      // Save to storage
      let photoUrl;
      try {
        photoUrl = await storageService.uploadPhoto(file.buffer, filename, file.mimetype);
      } catch (storageErr) {
        logger.error('Failed to save uploaded photo', { error: storageErr.message, filename });
        photoUrl = null;
      }

      // Create photo record
      const photoResult = await db.query(
        `INSERT INTO inspection_photos (inspection_id, task_name, photo_url, local_path)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [
          inspectionId,
          taskName,
          photoUrl,
          !storageService.isS3Mode() ? photoUrl : null,
        ]
      );

      const photoId = photoResult.rows[0].id;
      photoRecords.push({ photoId, taskName, photoUrl });

      // Queue for AI analysis
      await photoAnalysisQueue.add(
        {
          photoId,
          inspectionId,
          unitId,
          taskName,
          photoUrl,
          photoBuffer: file.buffer.toString('base64'), // Pass buffer directly — no re-download needed
          photoMimeType: file.mimetype,
          cleanerName: cleaner_name || 'Manual Upload',
          propertyName: unitInfo.property_name,
          unitName: unitInfo.unit_name,
          slackChannel: unitInfo.slack_channel,
          source: 'manual',
        },
        {
          jobId: `manual-${photoId}`,
          priority: 1, // Manual uploads get slightly higher priority
        }
      );

      logger.info('Photo queued for analysis', { photoId, taskName, inspectionId });
    }

    // ── 4. Respond immediately ───────────────────────────────────────────────
    res.status(202).json({
      message: 'Inspection submitted. Photos are being analysed — check the dashboard for results.',
      inspection_id: inspectionId,
      photo_count: files.length,
      photos: photoRecords.map((p) => ({
        id: p.photoId,
        task_name: p.taskName,
        status: 'queued',
      })),
    });
  } catch (err) {
    logger.error('Manual upload error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Upload failed.', detail: err.message });
  }
});

// ─── GET /upload/properties ───────────────────────────────────────────────────
// Convenience endpoint for the upload form to populate property + unit dropdowns

router.get('/properties', async (req, res) => {
  try {
    const result = await db.query(
      `SELECT p.id AS property_id, p.name AS property_name,
              u.id AS unit_id, u.name AS unit_name
       FROM properties p
       LEFT JOIN units u ON u.property_id = p.id
       ORDER BY p.name, u.name`
    );

    // Group units under properties
    const map = {};
    for (const row of result.rows) {
      if (!map[row.property_id]) {
        map[row.property_id] = { id: row.property_id, name: row.property_name, units: [] };
      }
      if (row.unit_id) {
        map[row.property_id].units.push({ id: row.unit_id, name: row.unit_name });
      }
    }

    res.json(Object.values(map));
  } catch (err) {
    logger.error('Failed to fetch properties for upload form', { error: err.message });
    res.status(500).json({ error: 'Failed to load properties.' });
  }
});

// ─── GET /upload/task-names ───────────────────────────────────────────────────
// Common task names for the upload form autocomplete

router.get('/task-names', async (req, res) => {
  try {
    const result = await db.query(
      `SELECT DISTINCT task_name FROM checklist_standards
       WHERE active = TRUE ORDER BY task_name`
    );

    const defaults = [
      'Master Bedroom', 'Bedroom 1', 'Bedroom 2', 'Bedroom 3',
      'Master Bathroom', 'Bathroom', 'Ensuite',
      'Kitchen', 'Living Room', 'Dining Room',
      'Laundry', 'Garage', 'Outdoor / Patio', 'Pool Area',
      'Entry / Hallway', 'General Inspection',
    ];

    const fromDb = result.rows.map((r) => r.task_name);
    const combined = [...new Set([...fromDb, ...defaults])].sort();

    res.json(combined);
  } catch (err) {
    res.json(['Master Bedroom', 'Bathroom', 'Kitchen', 'Living Room', 'General Inspection']);
  }
});

module.exports = router;
