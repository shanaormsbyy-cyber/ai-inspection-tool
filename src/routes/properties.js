'use strict';

const express = require('express');
const db = require('../db');
const logger = require('../utils/logger');

const router = express.Router();

// ─── Properties ───────────────────────────────────────────────────────────────

/**
 * GET /properties
 * List all properties.
 */
router.get('/', async (req, res) => {
  try {
    const result = await db.query(
      `SELECT
         p.*,
         COUNT(DISTINCT u.id) AS unit_count,
         COUNT(DISTINCT i.id) AS total_inspections,
         ROUND(AVG(i.overall_score), 1) AS avg_inspection_score
       FROM properties p
       LEFT JOIN units u ON u.property_id = p.id
       LEFT JOIN inspections i ON i.unit_id = u.id
       GROUP BY p.id
       ORDER BY p.name`
    );

    res.json({
      data: result.rows.map((r) => ({
        ...r,
        unit_count: parseInt(r.unit_count) || 0,
        total_inspections: parseInt(r.total_inspections) || 0,
        avg_inspection_score: parseFloat(r.avg_inspection_score) || null,
      })),
    });
  } catch (err) {
    logger.error('GET /properties error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch properties', details: err.message });
  }
});

/**
 * GET /properties/:id
 * Get a single property with its units.
 */
router.get('/:id', async (req, res) => {
  try {
    const propResult = await db.query(
      `SELECT
         p.*,
         COUNT(DISTINCT u.id) AS unit_count
       FROM properties p
       LEFT JOIN units u ON u.property_id = p.id
       WHERE p.id = $1
       GROUP BY p.id`,
      [req.params.id]
    );

    if (!propResult.rows.length) {
      return res.status(404).json({ error: 'Property not found' });
    }

    const property = propResult.rows[0];
    property.unit_count = parseInt(property.unit_count) || 0;

    // Fetch units
    const unitsResult = await db.query(
      `SELECT
         u.*,
         COUNT(DISTINCT i.id) AS total_inspections,
         COUNT(DISTINCT cs.id) AS standards_count
       FROM units u
       LEFT JOIN inspections i ON i.unit_id = u.id
       LEFT JOIN checklist_standards cs ON cs.unit_id = u.id AND cs.active = TRUE
       WHERE u.property_id = $1
       GROUP BY u.id
       ORDER BY u.name`,
      [req.params.id]
    );

    property.units = unitsResult.rows.map((u) => ({
      ...u,
      total_inspections: parseInt(u.total_inspections) || 0,
      standards_count: parseInt(u.standards_count) || 0,
    }));

    res.json({ data: property });
  } catch (err) {
    logger.error('GET /properties/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch property', details: err.message });
  }
});

/**
 * POST /properties
 * Create a new property.
 */
router.post('/', async (req, res) => {
  try {
    const { name, address, slack_channel, global_standards_json } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'name is required' });
    }

    const result = await db.query(
      `INSERT INTO properties (name, address, slack_channel, global_standards_json)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [
        name.trim(),
        address || null,
        slack_channel || '#inspection-alerts',
        JSON.stringify(global_standards_json || {}),
      ]
    );

    logger.info('Property created', { id: result.rows[0].id, name });
    res.status(201).json({ data: result.rows[0] });
  } catch (err) {
    logger.error('POST /properties error', { error: err.message });
    res.status(500).json({ error: 'Failed to create property', details: err.message });
  }
});

/**
 * PUT /properties/:id
 * Update a property.
 */
router.put('/:id', async (req, res) => {
  try {
    const { name, address, slack_channel, global_standards_json } = req.body;

    const existing = await db.query('SELECT * FROM properties WHERE id = $1', [req.params.id]);
    if (!existing.rows.length) {
      return res.status(404).json({ error: 'Property not found' });
    }

    const current = existing.rows[0];

    const result = await db.query(
      `UPDATE properties
       SET name = $1,
           address = $2,
           slack_channel = $3,
           global_standards_json = $4,
           updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [
        name !== undefined ? name.trim() : current.name,
        address !== undefined ? address : current.address,
        slack_channel !== undefined ? slack_channel : current.slack_channel,
        JSON.stringify(
          global_standards_json !== undefined ? global_standards_json : current.global_standards_json
        ),
        req.params.id,
      ]
    );

    logger.info('Property updated', { id: req.params.id });
    res.json({ data: result.rows[0] });
  } catch (err) {
    logger.error('PUT /properties/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to update property', details: err.message });
  }
});

/**
 * DELETE /properties/:id
 * Delete a property (cascades to units, standards, inspections).
 */
router.delete('/:id', async (req, res) => {
  try {
    const result = await db.query(
      'DELETE FROM properties WHERE id = $1 RETURNING id, name',
      [req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Property not found' });
    }

    logger.info('Property deleted', { id: req.params.id, name: result.rows[0].name });
    res.json({ success: true, message: 'Property deleted', deleted: result.rows[0] });
  } catch (err) {
    logger.error('DELETE /properties/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to delete property', details: err.message });
  }
});

// ─── Units ────────────────────────────────────────────────────────────────────

/**
 * GET /properties/:id/units
 * List all units for a property.
 */
router.get('/:id/units', async (req, res) => {
  try {
    // Verify property exists
    const propCheck = await db.query('SELECT id FROM properties WHERE id = $1', [req.params.id]);
    if (!propCheck.rows.length) {
      return res.status(404).json({ error: 'Property not found' });
    }

    const result = await db.query(
      `SELECT
         u.*,
         COUNT(DISTINCT i.id) AS total_inspections,
         COUNT(DISTINCT CASE WHEN i.pass_fail = 'PASS' THEN i.id END) AS passed_inspections,
         COUNT(DISTINCT CASE WHEN i.pass_fail = 'FAIL' THEN i.id END) AS failed_inspections,
         ROUND(AVG(i.overall_score), 1) AS avg_score,
         COUNT(DISTINCT cs.id) AS standards_count,
         MAX(i.submitted_at) AS last_inspection
       FROM units u
       LEFT JOIN inspections i ON i.unit_id = u.id
       LEFT JOIN checklist_standards cs ON cs.unit_id = u.id AND cs.active = TRUE
       WHERE u.property_id = $1
       GROUP BY u.id
       ORDER BY u.name`,
      [req.params.id]
    );

    res.json({
      data: result.rows.map((u) => ({
        ...u,
        total_inspections: parseInt(u.total_inspections) || 0,
        passed_inspections: parseInt(u.passed_inspections) || 0,
        failed_inspections: parseInt(u.failed_inspections) || 0,
        avg_score: parseFloat(u.avg_score) || null,
        standards_count: parseInt(u.standards_count) || 0,
      })),
    });
  } catch (err) {
    logger.error('GET /properties/:id/units error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch units', details: err.message });
  }
});

/**
 * POST /properties/:id/units
 * Create a unit for a property.
 */
router.post('/:id/units', async (req, res) => {
  try {
    const { name, breezeway_unit_id, room_config_json } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'name is required' });
    }

    // Verify property exists
    const propCheck = await db.query('SELECT id FROM properties WHERE id = $1', [req.params.id]);
    if (!propCheck.rows.length) {
      return res.status(404).json({ error: 'Property not found' });
    }

    const result = await db.query(
      `INSERT INTO units (property_id, name, breezeway_unit_id, room_config_json)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [
        req.params.id,
        name.trim(),
        breezeway_unit_id || null,
        JSON.stringify(room_config_json || {}),
      ]
    );

    logger.info('Unit created', { id: result.rows[0].id, name, propertyId: req.params.id });
    res.status(201).json({ data: result.rows[0] });
  } catch (err) {
    logger.error('POST /properties/:id/units error', { error: err.message });
    res.status(500).json({ error: 'Failed to create unit', details: err.message });
  }
});

/**
 * PUT /units/:id
 * Update a unit.
 */
router.put('/units/:id', async (req, res) => {
  try {
    const { name, breezeway_unit_id, room_config_json } = req.body;

    const existing = await db.query('SELECT * FROM units WHERE id = $1', [req.params.id]);
    if (!existing.rows.length) {
      return res.status(404).json({ error: 'Unit not found' });
    }

    const current = existing.rows[0];

    const result = await db.query(
      `UPDATE units
       SET name = $1,
           breezeway_unit_id = $2,
           room_config_json = $3,
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [
        name !== undefined ? name.trim() : current.name,
        breezeway_unit_id !== undefined ? breezeway_unit_id : current.breezeway_unit_id,
        JSON.stringify(room_config_json !== undefined ? room_config_json : current.room_config_json),
        req.params.id,
      ]
    );

    logger.info('Unit updated', { id: req.params.id });
    res.json({ data: result.rows[0] });
  } catch (err) {
    logger.error('PUT /units/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to update unit', details: err.message });
  }
});

/**
 * DELETE /units/:id
 * Delete a unit (cascades to standards and inspections).
 */
router.delete('/units/:id', async (req, res) => {
  try {
    const result = await db.query(
      'DELETE FROM units WHERE id = $1 RETURNING id, name',
      [req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Unit not found' });
    }

    logger.info('Unit deleted', { id: req.params.id, name: result.rows[0].name });
    res.json({ success: true, message: 'Unit deleted', deleted: result.rows[0] });
  } catch (err) {
    logger.error('DELETE /units/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to delete unit', details: err.message });
  }
});

module.exports = router;
