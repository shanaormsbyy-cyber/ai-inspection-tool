'use strict';

const { photoAnalysisQueue } = require('./index');
const db = require('../db');
const storageService = require('../services/storage');
const aiAnalysis = require('../services/aiAnalysis');
const slackService = require('../services/slack');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Process a single photo analysis job.
 *
 * Job data shape:
 * {
 *   photoId: uuid,           // inspection_photos.id
 *   photoUrl: string,        // URL to download from
 *   taskName: string,        // checklist item name
 *   inspectionId: uuid,      // parent inspection
 *   unitId: uuid,            // unit ID
 *   cleanerName: string,
 *   propertyName: string,
 *   unitName: string,
 * }
 */
async function processPhotoJob(job) {
  const { photoId, photoUrl, taskName, inspectionId, unitId, cleanerName, propertyName, unitName } = job.data;

  logger.info('Processing photo analysis job', {
    jobId: job.id,
    photoId,
    taskName,
    inspectionId,
  });

  await job.progress(5);

  // ─── Step 1: Get photo data (buffer passed directly for manual uploads) ────
  let photoData;
  try {
    if (job.data.photoBuffer) {
      // Manual upload — buffer already provided as base64, no download needed
      const buffer = Buffer.from(job.data.photoBuffer, 'base64');
      photoData = {
        buffer,
        base64: job.data.photoBuffer,
        mimeType: job.data.photoMimeType || 'image/jpeg',
      };
      logger.debug('Using pre-supplied photo buffer', { photoId, size: `${(buffer.length / 1024).toFixed(1)}KB` });
    } else {
      photoData = await storageService.downloadPhoto(photoUrl);
      logger.debug('Photo downloaded', { photoId, size: `${(photoData.buffer.length / 1024).toFixed(1)}KB` });
    }
  } catch (err) {
    logger.error('Failed to get photo', { photoId, photoUrl, error: err.message });
    await updatePhotoError(photoId, `Photo fetch failed: ${err.message}`);
    throw err;
  }

  await job.progress(20);

  // ─── Step 2: Look up checklist standards ────────────────────────────────────
  let standard = null;
  try {
    const stdResult = await db.query(
      `SELECT cs.*, u.name as unit_name, p.name as property_name, p.global_standards_json
       FROM checklist_standards cs
       JOIN units u ON u.id = cs.unit_id
       JOIN properties p ON p.id = u.property_id
       WHERE cs.unit_id = $1
         AND LOWER(cs.task_name) = LOWER($2)
         AND cs.active = TRUE
       LIMIT 1`,
      [unitId, taskName]
    );
    standard = stdResult.rows[0] || null;
  } catch (err) {
    logger.warn('Could not look up standards for task', { unitId, taskName, error: err.message });
  }

  // ─── Step 3: Get property global rules ──────────────────────────────────────
  let globalRules = {};
  if (standard?.global_standards_json) {
    globalRules = standard.global_standards_json;
  } else {
    try {
      const propResult = await db.query(
        `SELECT p.global_standards_json
         FROM units u
         JOIN properties p ON p.id = u.property_id
         WHERE u.id = $1`,
        [unitId]
      );
      if (propResult.rows[0]?.global_standards_json) {
        globalRules = propResult.rows[0].global_standards_json;
      }
    } catch (err) {
      logger.warn('Could not fetch property global rules', { unitId, error: err.message });
    }
  }

  await job.progress(30);

  // ─── Step 4: Build task context and run AI analysis ─────────────────────────
  const taskContext = {
    taskName: taskName || 'General Inspection',
    requiredDescription: standard?.required_description || null,
    towelCount: standard?.towel_count || 0,
    severity: standard?.severity || 'WARNING',
    globalRules,
    propertyName: standard?.property_name || propertyName || 'Unknown Property',
    unitName: standard?.unit_name || unitName || 'Unknown Unit',
    mimeType: photoData.mimeType,
  };

  let analysisResult;
  try {
    analysisResult = await aiAnalysis.analyzePhoto(photoData.buffer, taskContext);
    logger.info('AI analysis complete', {
      photoId,
      score: analysisResult.score,
      pass: analysisResult.pass,
      issueCount: analysisResult.issues?.length,
    });
  } catch (err) {
    logger.error('AI analysis failed', { photoId, error: err.message });
    await updatePhotoError(photoId, `AI analysis failed: ${err.message}`);
    throw err;
  }

  await job.progress(60);

  // ─── Step 5: Save results to database ───────────────────────────────────────
  const photoPassFail = analysisResult.pass ? 'PASS' : 'FAIL';
  try {
    await db.query(
      `UPDATE inspection_photos
       SET ai_score = $1,
           issues_json = $2,
           ai_raw_response = $3,
           pass_fail = $4,
           towel_count_detected = $5,
           processed_at = NOW()
       WHERE id = $6`,
      [
        analysisResult.score,
        JSON.stringify(analysisResult.issues || []),
        analysisResult.rawResponse || '',
        photoPassFail,
        analysisResult.towelCount,
        photoId,
      ]
    );
    logger.debug('Photo results saved to database', { photoId, score: analysisResult.score });
  } catch (err) {
    logger.error('Failed to save photo results', { photoId, error: err.message });
    throw err;
  }

  await job.progress(70);

  // ─── Step 6: Update parent inspection score ──────────────────────────────────
  try {
    // Calculate average score across all processed photos for this inspection
    const scoreResult = await db.query(
      `SELECT
         COUNT(*) AS total,
         COUNT(CASE WHEN processed_at IS NOT NULL THEN 1 END) AS processed,
         AVG(ai_score) AS avg_score,
         COUNT(CASE WHEN pass_fail = 'FAIL' THEN 1 END) AS fail_count,
         COUNT(CASE WHEN pass_fail = 'PASS' THEN 1 END) AS pass_count
       FROM inspection_photos
       WHERE inspection_id = $1`,
      [inspectionId]
    );

    const stats = scoreResult.rows[0];
    const avgScore = stats.avg_score ? Math.round(parseFloat(stats.avg_score) * 100) / 100 : 0;
    const allProcessed = parseInt(stats.processed) >= parseInt(stats.total);
    const anyFailed = parseInt(stats.fail_count) > 0;

    // Determine overall pass/fail
    let overallPassFail = 'PENDING';
    if (allProcessed) {
      overallPassFail = anyFailed ? 'FAIL' : 'PASS';
    } else if (anyFailed) {
      // Mark as FAIL early if any photo failed
      overallPassFail = 'FAIL';
    }

    await db.query(
      `UPDATE inspections
       SET overall_score = $1,
           pass_fail = $2,
           processed_photos = $3::int,
           updated_at = NOW()
       WHERE id = $4`,
      [avgScore, overallPassFail, stats.processed, inspectionId]
    );

    logger.info('Inspection score updated', {
      inspectionId,
      avgScore,
      overallPassFail,
      processed: stats.processed,
      total: stats.total,
    });
  } catch (err) {
    logger.error('Failed to update inspection score', { inspectionId, error: err.message });
    // Non-fatal, continue to Slack notification
  }

  await job.progress(80);

  // ─── Step 7: Send Slack alert ────────────────────────────────────────────────
  let slackResult = null;
  let slackChannel = config.slack.defaultChannel;

  // Try to get unit's property Slack channel
  try {
    const channelResult = await db.query(
      `SELECT p.slack_channel
       FROM units u
       JOIN properties p ON p.id = u.property_id
       WHERE u.id = $1`,
      [unitId]
    );
    if (channelResult.rows[0]?.slack_channel) {
      slackChannel = channelResult.rows[0].slack_channel;
    }
  } catch (_) {}

  try {
    if (!analysisResult.pass) {
      slackResult = await slackService.sendFailAlert({
        channel: slackChannel,
        propertyName: taskContext.propertyName,
        unitName: taskContext.unitName,
        cleanerName: cleanerName || 'Unknown',
        taskName: taskName || 'Inspection',
        submittedAt: new Date(),
        score: analysisResult.score,
        issues: analysisResult.issues || [],
        photoUrl: photoUrl,
        inspectionId,
        photoId,
      });
    } else {
      // Only send pass alert if inspection is fully complete
      const inspResult = await db.query(
        'SELECT pass_fail, processed_photos, total_photos FROM inspections WHERE id = $1',
        [inspectionId]
      );
      const insp = inspResult.rows[0];
      if (insp && insp.pass_fail === 'PASS' && insp.processed_photos >= insp.total_photos) {
        slackResult = await slackService.sendPassAlert({
          channel: slackChannel,
          propertyName: taskContext.propertyName,
          unitName: taskContext.unitName,
          cleanerName: cleanerName || 'Unknown',
          score: analysisResult.score,
          inspectionId,
        });
      }
    }
  } catch (err) {
    logger.error('Failed to send Slack notification', { error: err.message, photoId });
    // Non-fatal
  }

  await job.progress(90);

  // ─── Step 8: Save alert record to database ───────────────────────────────────
  if (slackResult && !analysisResult.pass) {
    try {
      const topSeverity = analysisResult.issues?.some((i) => i.severity === 'CRITICAL')
        ? 'CRITICAL'
        : 'WARNING';

      await db.query(
        `INSERT INTO alerts (inspection_photo_id, inspection_id, slack_message_ts, slack_channel, severity)
         VALUES ($1, $2, $3, $4, $5)`,
        [photoId, inspectionId, slackResult.ts, slackResult.channel, topSeverity]
      );
      logger.debug('Alert record saved', { photoId, ts: slackResult.ts });
    } catch (err) {
      logger.error('Failed to save alert record', { photoId, error: err.message });
    }
  }

  await job.progress(100);

  return {
    photoId,
    score: analysisResult.score,
    pass: analysisResult.pass,
    issueCount: analysisResult.issues?.length || 0,
    slackSent: !!slackResult,
  };
}

/**
 * Update a photo record with an error state.
 */
async function updatePhotoError(photoId, errorMessage) {
  try {
    await db.query(
      `UPDATE inspection_photos
       SET ai_raw_response = $1, pass_fail = 'FAIL', processed_at = NOW()
       WHERE id = $2`,
      [errorMessage, photoId]
    );
  } catch (err) {
    logger.error('Failed to update photo error state', { photoId, error: err.message });
  }
}

/**
 * Start the queue workers.
 */
function startWorkers() {
  const concurrency = config.queues.concurrency || 3;

  photoAnalysisQueue.process(concurrency, processPhotoJob);

  logger.info('Photo analysis queue workers started', { concurrency });
}

module.exports = { startWorkers, processPhotoJob };
