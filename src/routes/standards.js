'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const db = require('../db');
const storageService = require('../services/storage');
const logger = require('../utils/logger');

const router = express.Router();

// Multer configuration for reference image uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
  },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPEG, PNG, and WebP images are allowed.'));
    }
  },
});

/**
 * GET /standards
 * List all standards with optional filters.
 */
router.get('/', async (req, res) => {
  try {
    const { unit_id, task_name, active } = req.query;

    const conditions = [];
    const params = [];
    let idx = 1;

    if (unit_id) {
      conditions.push(`cs.unit_id = $${idx++}`);
      params.push(unit_id);
    }
    if (task_name) {
      conditions.push(`LOWER(cs.task_name) LIKE LOWER($${idx++})`);
      params.push(`%${task_name}%`);
    }
    if (active !== undefined) {
      conditions.push(`cs.active = $${idx++}`);
      params.push(active === 'true');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await db.query(
      `SELECT
         cs.*,
         u.name AS unit_name,
         p.name AS property_name,
         p.id AS property_id
       FROM checklist_standards cs
       JOIN units u ON u.id = cs.unit_id
       JOIN properties p ON p.id = u.property_id
       ${where}
       ORDER BY p.name, u.name, cs.task_name`,
      params
    );

    res.json({ data: result.rows, total: result.rowCount });
  } catch (err) {
    logger.error('GET /standards error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch standards', details: err.message });
  }
});

/**
 * GET /standards/task-names
 * List all unique task names across all standards.
 */
router.get('/task-names', async (req, res) => {
  try {
    const result = await db.query(
      `SELECT DISTINCT task_name
       FROM checklist_standards
       WHERE active = TRUE
       ORDER BY task_name`
    );
    res.json({ data: result.rows.map((r) => r.task_name) });
  } catch (err) {
    logger.error('GET /standards/task-names error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch task names' });
  }
});

/**
 * GET /standards/:id
 * Get a single standard by ID.
 */
router.get('/:id', async (req, res) => {
  try {
    const result = await db.query(
      `SELECT
         cs.*,
         u.name AS unit_name,
         p.name AS property_name,
         p.id AS property_id
       FROM checklist_standards cs
       JOIN units u ON u.id = cs.unit_id
       JOIN properties p ON p.id = u.property_id
       WHERE cs.id = $1`,
      [req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Standard not found' });
    }

    res.json({ data: result.rows[0] });
  } catch (err) {
    logger.error('GET /standards/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch standard', details: err.message });
  }
});

/**
 * POST /standards
 * Create a new standard.
 */
router.post('/', async (req, res) => {
  try {
    const {
      unit_id,
      task_name,
      required_description,
      towel_count,
      severity,
      reference_image_urls,
      active,
    } = req.body;

    if (!unit_id || !task_name) {
      return res.status(400).json({ error: 'unit_id and task_name are required' });
    }

    // Verify unit exists
    const unitCheck = await db.query('SELECT id FROM units WHERE id = $1', [unit_id]);
    if (!unitCheck.rows.length) {
      return res.status(404).json({ error: 'Unit not found' });
    }

    const validSeverities = ['CRITICAL', 'WARNING', 'INFO'];
    const sev = (severity || 'WARNING').toUpperCase();
    if (!validSeverities.includes(sev)) {
      return res.status(400).json({ error: 'severity must be CRITICAL, WARNING, or INFO' });
    }

    const result = await db.query(
      `INSERT INTO checklist_standards
         (unit_id, task_name, required_description, towel_count, severity, reference_image_urls, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        unit_id,
        task_name.trim(),
        required_description || null,
        towel_count ? parseInt(towel_count, 10) : 0,
        sev,
        JSON.stringify(reference_image_urls || []),
        active !== false,
      ]
    );

    logger.info('Standard created', { id: result.rows[0].id, taskName: task_name });
    res.status(201).json({ data: result.rows[0] });
  } catch (err) {
    logger.error('POST /standards error', { error: err.message });
    if (err.code === '23503') {
      return res.status(400).json({ error: 'Invalid unit_id: unit does not exist' });
    }
    res.status(500).json({ error: 'Failed to create standard', details: err.message });
  }
});

/**
 * PUT /standards/:id
 * Update an existing standard.
 */
router.put('/:id', async (req, res) => {
  try {
    const {
      task_name,
      required_description,
      towel_count,
      severity,
      reference_image_urls,
      active,
    } = req.body;

    const existing = await db.query(
      'SELECT * FROM checklist_standards WHERE id = $1',
      [req.params.id]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ error: 'Standard not found' });
    }

    const current = existing.rows[0];
    const validSeverities = ['CRITICAL', 'WARNING', 'INFO'];
    const sev = severity ? severity.toUpperCase() : current.severity;
    if (!validSeverities.includes(sev)) {
      return res.status(400).json({ error: 'severity must be CRITICAL, WARNING, or INFO' });
    }

    const result = await db.query(
      `UPDATE checklist_standards
       SET task_name = $1,
           required_description = $2,
           towel_count = $3,
           severity = $4,
           reference_image_urls = $5,
           active = $6,
           updated_at = NOW()
       WHERE id = $7
       RETURNING *`,
      [
        task_name !== undefined ? task_name.trim() : current.task_name,
        required_description !== undefined ? required_description : current.required_description,
        towel_count !== undefined ? parseInt(towel_count, 10) : current.towel_count,
        sev,
        JSON.stringify(reference_image_urls !== undefined ? reference_image_urls : current.reference_image_urls),
        active !== undefined ? active : current.active,
        req.params.id,
      ]
    );

    logger.info('Standard updated', { id: req.params.id });
    res.json({ data: result.rows[0] });
  } catch (err) {
    logger.error('PUT /standards/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to update standard', details: err.message });
  }
});

/**
 * DELETE /standards/:id
 * Delete a standard (soft delete by setting active = false, or hard delete).
 */
router.delete('/:id', async (req, res) => {
  try {
    const hard = req.query.hard === 'true';

    if (hard) {
      await db.query('DELETE FROM checklist_standards WHERE id = $1', [req.params.id]);
      logger.info('Standard hard deleted', { id: req.params.id });
    } else {
      // Soft delete
      const result = await db.query(
        'UPDATE checklist_standards SET active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING id',
        [req.params.id]
      );
      if (!result.rows.length) {
        return res.status(404).json({ error: 'Standard not found' });
      }
      logger.info('Standard soft deleted', { id: req.params.id });
    }

    res.json({ success: true, message: 'Standard deleted' });
  } catch (err) {
    logger.error('DELETE /standards/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to delete standard', details: err.message });
  }
});

/**
 * POST /standards/upload-reference
 * Upload a reference image for a standard.
 */
router.post('/upload-reference', upload.single('image'), async (req, res) => {
  try {
    const { standard_id } = req.body;

    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }
    if (!standard_id) {
      return res.status(400).json({ error: 'standard_id is required' });
    }

    // Verify standard exists
    const stdCheck = await db.query(
      'SELECT id, reference_image_urls FROM checklist_standards WHERE id = $1',
      [standard_id]
    );
    if (!stdCheck.rows.length) {
      return res.status(404).json({ error: 'Standard not found' });
    }

    // Upload image
    const filename = `ref_${standard_id}_${Date.now()}.${req.file.originalname.split('.').pop()}`;
    const imageUrl = await storageService.uploadPhoto(
      req.file.buffer,
      filename,
      req.file.mimetype
    );

    // Update reference_image_urls array
    const currentUrls = stdCheck.rows[0].reference_image_urls || [];
    const updatedUrls = [...currentUrls, imageUrl];

    await db.query(
      'UPDATE checklist_standards SET reference_image_urls = $1, updated_at = NOW() WHERE id = $2',
      [JSON.stringify(updatedUrls), standard_id]
    );

    logger.info('Reference image uploaded', { standardId: standard_id, url: imageUrl });
    res.json({ data: { url: imageUrl, allUrls: updatedUrls } });
  } catch (err) {
    logger.error('POST /standards/upload-reference error', { error: err.message });
    res.status(500).json({ error: 'Failed to upload reference image', details: err.message });
  }
});

module.exports = router;
