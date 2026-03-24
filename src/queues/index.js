'use strict';

const Bull = require('bull');
const config = require('../config');
const logger = require('../utils/logger');

// Railway provides REDIS_URL — prefer it over individual vars
const redisConfig = process.env.REDIS_URL
  ? {
      url: process.env.REDIS_URL,
      tls: process.env.REDIS_URL.startsWith('rediss://') ? {} : undefined,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    }
  : {
      host: config.redis.host,
      port: config.redis.port,
      ...(config.redis.password && { password: config.redis.password }),
      ...(config.redis.tls && { tls: {} }),
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    };

/**
 * Photo analysis queue.
 * Processes photos through AI analysis pipeline.
 */
const photoAnalysisQueue = new Bull('photo-analysis', {
  redis: redisConfig,
  defaultJobOptions: {
    attempts: config.queues.attempts,
    backoff: {
      type: 'exponential',
      delay: config.queues.backoffDelay,
    },
    removeOnComplete: 100,   // Keep last 100 completed jobs
    removeOnFail: 500,        // Keep last 500 failed jobs
  },
});

// ─── Event Handlers ────────────────────────────────────────────────────────────

photoAnalysisQueue.on('ready', () => {
  logger.info('Photo analysis queue ready', {
    host: config.redis.host,
    port: config.redis.port,
  });
});

photoAnalysisQueue.on('error', (err) => {
  logger.error('Photo analysis queue error', { error: err.message, stack: err.stack });
});

photoAnalysisQueue.on('waiting', (jobId) => {
  logger.debug('Job waiting', { jobId, queue: 'photo-analysis' });
});

photoAnalysisQueue.on('active', (job) => {
  logger.info('Job started', {
    jobId: job.id,
    queue: 'photo-analysis',
    data: {
      photoId: job.data?.photoId,
      taskName: job.data?.taskName,
    },
  });
});

photoAnalysisQueue.on('completed', (job, result) => {
  logger.info('Job completed', {
    jobId: job.id,
    queue: 'photo-analysis',
    photoId: job.data?.photoId,
    score: result?.score,
    pass: result?.pass,
    duration: `${Date.now() - job.timestamp}ms`,
  });
});

photoAnalysisQueue.on('failed', (job, err) => {
  logger.error('Job failed', {
    jobId: job.id,
    queue: 'photo-analysis',
    photoId: job.data?.photoId,
    attempts: job.attemptsMade,
    maxAttempts: config.queues.attempts,
    error: err.message,
  });
});

photoAnalysisQueue.on('stalled', (job) => {
  logger.warn('Job stalled', {
    jobId: job.id,
    queue: 'photo-analysis',
    photoId: job.data?.photoId,
  });
});

photoAnalysisQueue.on('progress', (job, progress) => {
  logger.debug('Job progress', {
    jobId: job.id,
    progress,
    photoId: job.data?.photoId,
  });
});

/**
 * Get queue health statistics.
 */
async function getQueueStats() {
  const [waiting, active, completed, failed, delayed] = await Promise.all([
    photoAnalysisQueue.getWaitingCount(),
    photoAnalysisQueue.getActiveCount(),
    photoAnalysisQueue.getCompletedCount(),
    photoAnalysisQueue.getFailedCount(),
    photoAnalysisQueue.getDelayedCount(),
  ]);

  return { waiting, active, completed, failed, delayed };
}

/**
 * Gracefully close the queue.
 */
async function closeQueues() {
  logger.info('Closing queues...');
  await photoAnalysisQueue.close();
  logger.info('Queues closed.');
}

module.exports = {
  photoAnalysisQueue,
  getQueueStats,
  closeQueues,
};
