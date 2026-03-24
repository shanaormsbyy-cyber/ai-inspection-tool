'use strict';

const express = require('express');
const db = require('../db');
const { photoAnalysisQueue } = require('../queues');
const storageService = require('../services/storage');
const aiAnalysis = require('../services/aiAnalysis');
const slackService = require('../services/slack');
const logger = require('../utils/logger');

const router = express.Router();

/**
 * GET /inspections
 * List inspections with optional filters and pagination.
 */
router.get('/', async (req, res) => {
  try {
    const {
      unit_id,
      property_id,
      date_from,
      date_to,
      pass_fail,
      cleaner_name,
      page = 1,
      limit = 20,
    } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10));
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10)));
    const offset = (pageNum - 1) * limitNum;

    const conditions = [];
    const params = [];
    let idx = 1;

    if (unit_id) {
      conditions.push(`i.unit_id = $${idx++}`);
      params.push(unit_id);
    }
    if (property_id) {
      conditions.push(`u.property_id = $${idx++}`);
      params.push(property_id);
    }
    if (date_from) {
      conditions.push(`i.submitted_at >= $${idx++}`);
      params.push(new Date(date_from));
    }
    if (date_to) {
      conditions.push(`i.submitted_at <= $${idx++}`);
      params.push(new Date(date_to));
    }
    if (pass_fail) {
      conditions.push(`i.pass_fail = $${idx++}`);
      params.push(pass_fail.toUpperCase());
    }
    if (cleaner_name) {
      conditions.push(`LOWER(i.cleaner_name) LIKE LOWER($${idx++})`);
      params.push(`%${cleaner_name}%`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    // Count total
    const countResult = await db.query(
      `SELECT COUNT(*) as total
       FROM inspections i
       JOIN units u ON u.id = i.unit_id
       ${where}`,
      params
    );
    const total = parseInt(countResult.rows[0].total, 10);

    // Fetch page
    const result = await db.query(
      `SELECT
         i.*,
         u.name AS unit_name,
         p.name AS property_name,
         p.id AS property_id,
         (SELECT COUNT(*) FROM inspection_photos ip WHERE ip.inspection_id = i.id) AS photo_count,
         (SELECT COUNT(*) FROM inspection_photos ip WHERE ip.inspection_id = i.id AND ip.pass_fail = 'FAIL') AS failed_photo_count
       FROM inspections i
       JOIN units u ON u.id = i.unit_id
       JOIN properties p ON p.id = u.property_id
       ${where}
       ORDER BY i.submitted_at DESC NULLS LAST, i.created_at DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limitNum, offset]
    );

    res.json({
      data: result.rows,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (err) {
    logger.error('GET /inspections error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch inspections', details: err.message });
  }
});

/**
 * GET /inspections/stats/cleaners
 * Cleaner performance statistics.
 */
router.get('/stats/cleaners', async (req, res) => {
  try {
    const { date_from, date_to } = req.query;

    const conditions = ["i.cleaner_name IS NOT NULL AND i.cleaner_name != ''"];
    const params = [];
    let idx = 1;

    if (date_from) {
      conditions.push(`i.submitted_at >= $${idx++}`);
      params.push(new Date(date_from));
    }
    if (date_to) {
      conditions.push(`i.submitted_at <= $${idx++}`);
      params.push(new Date(date_to));
    }

    const where = `WHERE ${conditions.join(' AND ')}`;

    const result = await db.query(
      `SELECT
         i.cleaner_name,
         COUNT(*) AS total_inspections,
         COUNT(CASE WHEN i.pass_fail = 'PASS' THEN 1 END) AS passed,
         COUNT(CASE WHEN i.pass_fail = 'FAIL' THEN 1 END) AS failed,
         ROUND(
           COUNT(CASE WHEN i.pass_fail = 'PASS' THEN 1 END)::numeric /
           NULLIF(COUNT(CASE WHEN i.pass_fail IN ('PASS','FAIL') THEN 1 END), 0) * 100, 1
         ) AS pass_rate,
         ROUND(AVG(i.overall_score), 1) AS avg_score,
         MAX(i.submitted_at) AS last_inspection
       FROM inspections i
       ${where}
       GROUP BY i.cleaner_name
       ORDER BY pass_rate DESC NULLS LAST, total_inspections DESC`,
      params
    );

    // Get common issues per cleaner
    const cleanerStats = await Promise.all(
      result.rows.map(async (cleaner) => {
        const issuesResult = await db.query(
          `SELECT issue->>'description' AS description, COUNT(*) AS count
           FROM inspections i
           JOIN inspection_photos ip ON ip.inspection_id = i.id
           CROSS JOIN LATERAL jsonb_array_elements(ip.issues_json) AS issue
           WHERE i.cleaner_name = $1
             AND ip.processed_at IS NOT NULL
           GROUP BY issue->>'description'
           ORDER BY count DESC
           LIMIT 3`,
          [cleaner.cleaner_name]
        );

        return {
          ...cleaner,
          total_inspections: parseInt(cleaner.total_inspections),
          passed: parseInt(cleaner.passed),
          failed: parseInt(cleaner.failed),
          pass_rate: parseFloat(cleaner.pass_rate) || 0,
          avg_score: parseFloat(cleaner.avg_score) || 0,
          common_issues: issuesResult.rows,
        };
      })
    );

    res.json({ data: cleanerStats });
  } catch (err) {
    logger.error('GET /inspections/stats/cleaners error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch cleaner stats', details: err.message });
  }
});

/**
 * GET /inspections/stats/properties
 * Property-level statistics.
 */
router.get('/stats/properties', async (req, res) => {
  try {
    const { date_from, date_to } = req.query;

    const conditions = [];
    const params = [];
    let idx = 1;

    if (date_from) {
      conditions.push(`i.submitted_at >= $${idx++}`);
      params.push(new Date(date_from));
    }
    if (date_to) {
      conditions.push(`i.submitted_at <= $${idx++}`);
      params.push(new Date(date_to));
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await db.query(
      `SELECT
         p.id AS property_id,
         p.name AS property_name,
         p.address,
         COUNT(DISTINCT u.id) AS unit_count,
         COUNT(DISTINCT i.id) AS total_inspections,
         COUNT(DISTINCT CASE WHEN i.pass_fail = 'PASS' THEN i.id END) AS passed,
         COUNT(DISTINCT CASE WHEN i.pass_fail = 'FAIL' THEN i.id END) AS failed,
         ROUND(
           COUNT(DISTINCT CASE WHEN i.pass_fail = 'PASS' THEN i.id END)::numeric /
           NULLIF(COUNT(DISTINCT CASE WHEN i.pass_fail IN ('PASS','FAIL') THEN i.id END), 0) * 100, 1
         ) AS pass_rate,
         ROUND(AVG(i.overall_score), 1) AS avg_score,
         MAX(i.submitted_at) AS last_inspection
       FROM properties p
       LEFT JOIN units u ON u.property_id = p.id
       LEFT JOIN inspections i ON i.unit_id = u.id
       ${where}
       GROUP BY p.id, p.name, p.address
       ORDER BY total_inspections DESC`,
      params
    );

    res.json({
      data: result.rows.map((r) => ({
        ...r,
        total_inspections: parseInt(r.total_inspections) || 0,
        passed: parseInt(r.passed) || 0,
        failed: parseInt(r.failed) || 0,
        pass_rate: parseFloat(r.pass_rate) || 0,
        avg_score: parseFloat(r.avg_score) || 0,
      })),
    });
  } catch (err) {
    logger.error('GET /inspections/stats/properties error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch property stats', details: err.message });
  }
});

/**
 * GET /inspections/:id
 * Get a single inspection with all photos and issues.
 */
router.get('/:id', async (req, res) => {
  try {
    const inspResult = await db.query(
      `SELECT
         i.*,
         u.name AS unit_name,
         u.room_config_json,
         p.name AS property_name,
         p.id AS property_id,
         p.slack_channel
       FROM inspections i
       JOIN units u ON u.id = i.unit_id
       JOIN properties p ON p.id = u.property_id
       WHERE i.id = $1`,
      [req.params.id]
    );

    if (!inspResult.rows.length) {
      return res.status(404).json({ error: 'Inspection not found' });
    }

    const inspection = inspResult.rows[0];

    // Fetch photos
    const photosResult = await db.query(
      `SELECT ip.*,
              a.id AS alert_id,
              a.slack_message_ts,
              a.slack_channel AS alert_channel,
              a.resolved_at,
              a.resolved_by,
              a.escalated
       FROM inspection_photos ip
       LEFT JOIN alerts a ON a.inspection_photo_id = ip.id
       WHERE ip.inspection_id = $1
       ORDER BY ip.created_at`,
      [req.params.id]
    );

    inspection.photos = photosResult.rows.map((p) => ({
      ...p,
      issues_json: p.issues_json || [],
    }));

    res.json({ data: inspection });
  } catch (err) {
    logger.error('GET /inspections/:id error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch inspection', details: err.message });
  }
});

/**
 * POST /inspections/:id/photos/:photoId/rerun
 * Re-run AI analysis on a specific photo.
 */
router.post('/:id/photos/:photoId/rerun', async (req, res) => {
  try {
    const { id: inspectionId, photoId } = req.params;

    // Verify photo belongs to inspection
    const photoResult = await db.query(
      `SELECT ip.*, i.unit_id, i.cleaner_name, u.name as unit_name, p.name as property_name
       FROM inspection_photos ip
       JOIN inspections i ON i.id = ip.inspection_id
       JOIN units u ON u.id = i.unit_id
       JOIN properties p ON p.id = u.property_id
       WHERE ip.id = $1 AND ip.inspection_id = $2`,
      [photoId, inspectionId]
    );

    if (!photoResult.rows.length) {
      return res.status(404).json({ error: 'Photo not found for this inspection' });
    }

    const photo = photoResult.rows[0];

    if (!photo.photo_url) {
      return res.status(400).json({ error: 'Photo has no URL to re-analyze' });
    }

    // Queue a new analysis job with higher priority
    const job = await photoAnalysisQueue.add(
      {
        photoId,
        photoUrl: photo.photo_url,
        taskName: photo.task_name,
        inspectionId,
        unitId: photo.unit_id,
        cleanerName: photo.cleaner_name,
        propertyName: photo.property_name,
        unitName: photo.unit_name,
        rerun: true,
      },
      {
        jobId: `rerun-${photoId}-${Date.now()}`,
        priority: 10, // Higher priority for reruns
      }
    );

    logger.info('Photo analysis re-queued', { photoId, inspectionId, jobId: job.id });

    res.json({
      success: true,
      message: 'Photo re-analysis queued',
      jobId: job.id,
    });
  } catch (err) {
    logger.error('POST /inspections/:id/photos/:photoId/rerun error', { error: err.message });
    res.status(500).json({ error: 'Failed to requeue analysis', details: err.message });
  }
});

/**
 * POST /alerts/:id/resolve
 * Mark an alert as resolved.
 */
router.post('/alerts/:id/resolve', async (req, res) => {
  try {
    const { resolved_by, notes } = req.body;
    const alertId = req.params.id;

    const result = await db.query(
      `UPDATE alerts
       SET resolved_at = NOW(), resolved_by = $1, notes = $2
       WHERE id = $3
       RETURNING *`,
      [resolved_by || 'API', notes || null, alertId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Alert not found' });
    }

    const alert = result.rows[0];

    // Update Slack message to show resolved
    if (alert.slack_message_ts && alert.slack_channel) {
      const resolvedBy = resolved_by || 'Someone';
      await slackService.updateMessage(
        alert.slack_channel,
        alert.slack_message_ts,
        `✅ *RESOLVED* by ${resolvedBy} — ${new Date().toLocaleString()}${notes ? `\nNotes: ${notes}` : ''}`
      );
    }

    logger.info('Alert resolved', { alertId, resolvedBy: resolved_by });
    res.json({ data: alert, message: 'Alert resolved successfully' });
  } catch (err) {
    logger.error('POST /alerts/:id/resolve error', { error: err.message });
    res.status(500).json({ error: 'Failed to resolve alert', details: err.message });
  }
});

/**
 * POST /alerts/:id/escalate
 * Escalate an alert to the secondary channel.
 */
router.post('/alerts/:id/escalate', async (req, res) => {
  try {
    const { escalated_by, reason } = req.body;
    const alertId = req.params.id;

    // Get alert details
    const alertResult = await db.query(
      `SELECT a.*, ip.photo_url, ip.task_name, ip.ai_score, ip.issues_json,
              i.cleaner_name, u.name as unit_name, p.name as property_name
       FROM alerts a
       JOIN inspection_photos ip ON ip.id = a.inspection_photo_id
       JOIN inspections i ON i.id = a.inspection_id
       JOIN units u ON u.id = i.unit_id
       JOIN properties p ON p.id = u.property_id
       WHERE a.id = $1`,
      [alertId]
    );

    if (!alertResult.rows.length) {
      return res.status(404).json({ error: 'Alert not found' });
    }

    const alert = alertResult.rows[0];

    // Mark as escalated in database
    await db.query(
      `UPDATE alerts
       SET escalated = TRUE, escalated_at = NOW(), escalated_by = $1
       WHERE id = $2`,
      [escalated_by || 'API', alertId]
    );

    // Send to escalation channel via Slack
    const escalationChannel = require('../config').slack.escalationChannel;
    await slackService.sendFailAlert({
      channel: escalationChannel,
      propertyName: alert.property_name,
      unitName: alert.unit_name,
      cleanerName: alert.cleaner_name,
      taskName: `🚨 ESCALATED: ${alert.task_name}`,
      submittedAt: new Date(),
      score: alert.ai_score || 0,
      issues: alert.issues_json || [],
      photoUrl: alert.photo_url,
      inspectionId: alert.inspection_id,
      photoId: alert.inspection_photo_id,
    });

    logger.info('Alert escalated', { alertId, escalatedBy: escalated_by });
    res.json({ success: true, message: 'Alert escalated to secondary channel' });
  } catch (err) {
    logger.error('POST /alerts/:id/escalate error', { error: err.message });
    res.status(500).json({ error: 'Failed to escalate alert', details: err.message });
  }
});

module.exports = router;
