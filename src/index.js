'use strict';

require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');
const cron = require('node-cron');

const config = require('./config');
const logger = require('./utils/logger');
const db = require('./db');
const auth = require('./middleware/auth');
const { photoAnalysisQueue, getQueueStats, closeQueues } = require('./queues');
const { startWorkers } = require('./queues/photoProcessor');
const slackService = require('./services/slack');

// Route handlers
const webhooksRouter = require('./routes/webhooks');
const standardsRouter = require('./routes/standards');
const inspectionsRouter = require('./routes/inspections');
const propertiesRouter = require('./routes/properties');
const uploadRouter = require('./routes/upload');

const app = express();

// ─── Security Middleware ──────────────────────────────────────────────────────

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'"],
      },
    },
  })
);

app.use(
  cors({
    origin: process.env.CORS_ORIGINS
      ? process.env.CORS_ORIGINS.split(',')
      : '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Api-Key', 'X-Breezeway-Signature'],
  })
);

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
  skip: (req) => req.path.startsWith('/webhooks'), // Don't rate limit webhooks
});
app.use(limiter);

// Stricter rate limit for auth'd API
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path.startsWith('/webhooks') || req.path === '/health',
});
app.use('/api', apiLimiter);

// ─── Body Parsing ─────────────────────────────────────────────────────────────

// Capture raw body for webhook verification before JSON parsing
app.use(
  express.json({
    limit: '10mb',
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ─── Static Dashboard ─────────────────────────────────────────────────────────

app.use(
  express.static(path.join(__dirname, '..', 'dashboard'), {
    maxAge: config.env === 'production' ? '1d' : '0',
  })
);

// Serve uploaded files (local storage mode)
app.use(
  '/uploads',
  express.static(path.resolve(config.storage.localPath), {
    maxAge: '7d',
  })
);

// ─── Authentication ───────────────────────────────────────────────────────────

app.use(auth);

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health check (no auth required)
app.get('/health', async (req, res) => {
  const dbOk = await db.testConnection();
  let queueStats = null;
  try {
    queueStats = await getQueueStats();
  } catch (_) {}

  const status = dbOk ? 'ok' : 'degraded';

  res.status(dbOk ? 200 : 503).json({
    status,
    timestamp: new Date().toISOString(),
    version: process.env.npm_package_version || '1.0.0',
    environment: config.env,
    services: {
      database: dbOk ? 'ok' : 'error',
      queue: queueStats ? 'ok' : 'unknown',
    },
    queue: queueStats,
    uptime: Math.floor(process.uptime()),
  });
});

// Webhook routes (no auth, but signature verified)
app.use('/webhooks', webhooksRouter);

// API routes (auth required via middleware)
app.use('/standards', standardsRouter);
app.use('/inspections', inspectionsRouter);
app.use('/properties', propertiesRouter);
app.use('/upload', uploadRouter);

// Slack interactivity endpoint
app.post('/slack/interactivity', express.urlencoded({ extended: true }), async (req, res) => {
  try {
    const payload = JSON.parse(req.body.payload || '{}');
    logger.info('Slack interactivity received', { type: payload.type });

    const result = await slackService.handleInteractivity(payload);

    if (result.action === 'resolve') {
      // Auto-resolve the alert in DB
      if (result.data?.photoId) {
        await db.query(
          `UPDATE alerts
           SET resolved_at = NOW(), resolved_by = $1
           WHERE inspection_photo_id = $2 AND resolved_at IS NULL`,
          [result.userId || 'slack-user', result.data.photoId]
        );
      }
    }

    // Slack expects a 200 response quickly
    res.status(200).json({ ok: true });
  } catch (err) {
    logger.error('Slack interactivity error', { error: err.message });
    res.status(200).json({ ok: false }); // Always 200 to Slack
  }
});

// Dashboard catch-all (SPA)
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'dashboard', 'index.html'));
});

// ─── Global Error Handler ─────────────────────────────────────────────────────

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Route ${req.method} ${req.path} not found`,
  });
});

// Global error handler
app.use((err, req, res, next) => {
  logger.error('Unhandled error', {
    error: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
  });

  const status = err.status || err.statusCode || 500;
  res.status(status).json({
    error: err.name || 'Internal Server Error',
    message:
      config.env === 'production'
        ? 'An unexpected error occurred'
        : err.message,
    ...(config.env !== 'production' && { stack: err.stack }),
  });
});

// ─── Cron Jobs ────────────────────────────────────────────────────────────────

function startCronJobs() {
  const digestCron = config.inspection.dailyDigestTime || '0 8 * * *';

  if (!cron.validate(digestCron)) {
    logger.warn('Invalid daily digest cron expression', { cron: digestCron });
    return;
  }

  cron.schedule(digestCron, async () => {
    logger.info('Running daily digest cron job');
    try {
      await sendDailyDigest();
    } catch (err) {
      logger.error('Daily digest cron failed', { error: err.message });
    }
  });

  logger.info('Cron jobs started', { dailyDigest: digestCron });
}

async function sendDailyDigest() {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  try {
    // Fetch today's stats
    const statsResult = await db.query(
      `SELECT
         COUNT(*) AS total,
         COUNT(CASE WHEN pass_fail = 'PASS' THEN 1 END) AS passed,
         COUNT(CASE WHEN pass_fail = 'FAIL' THEN 1 END) AS failed,
         ROUND(AVG(overall_score), 1) AS avg_score
       FROM inspections
       WHERE submitted_at >= $1 AND submitted_at < $2`,
      [yesterday, today]
    );

    const stats = statsResult.rows[0];
    const total = parseInt(stats.total) || 0;
    const passed = parseInt(stats.passed) || 0;
    const passRate = total > 0 ? Math.round((passed / total) * 100) : 0;

    // Fetch top issues
    const issuesResult = await db.query(
      `SELECT issue->>'description' AS description, COUNT(*) AS count
       FROM inspections i
       JOIN inspection_photos ip ON ip.inspection_id = i.id
       CROSS JOIN LATERAL jsonb_array_elements(ip.issues_json) AS issue
       WHERE i.submitted_at >= $1 AND i.submitted_at < $2
       GROUP BY issue->>'description'
       ORDER BY count DESC
       LIMIT 5`,
      [yesterday, today]
    );

    // Fetch critical issues count
    const criticalResult = await db.query(
      `SELECT COUNT(*) AS count
       FROM alerts
       WHERE severity = 'CRITICAL' AND created_at >= $1`,
      [yesterday]
    );

    // Fetch cleaner rankings
    const cleanerResult = await db.query(
      `SELECT
         cleaner_name AS name,
         COUNT(*) AS total,
         ROUND(
           COUNT(CASE WHEN pass_fail = 'PASS' THEN 1 END)::numeric /
           NULLIF(COUNT(CASE WHEN pass_fail IN ('PASS','FAIL') THEN 1 END), 0) * 100, 0
         ) AS pass_rate,
         ROUND(AVG(overall_score), 0) AS avg_score
       FROM inspections
       WHERE submitted_at >= $1 AND submitted_at < $2
         AND cleaner_name IS NOT NULL
       GROUP BY cleaner_name
       ORDER BY pass_rate DESC NULLS LAST
       LIMIT 5`,
      [yesterday, today]
    );

    await slackService.sendDailyDigest({
      totalInspections: total,
      passRate,
      avgScore: parseFloat(stats.avg_score) || 0,
      criticalIssues: parseInt(criticalResult.rows[0]?.count) || 0,
      topIssues: issuesResult.rows.map((r) => ({
        description: r.description,
        count: parseInt(r.count),
      })),
      cleanerRankings: cleanerResult.rows.map((r) => ({
        name: r.name,
        passRate: parseFloat(r.pass_rate) || 0,
        avgScore: parseFloat(r.avg_score) || 0,
        total: parseInt(r.total),
      })),
    });

    logger.info('Daily digest sent', { total, passRate });
  } catch (err) {
    logger.error('Failed to build/send daily digest', { error: err.message });
  }
}

// ─── Server Startup ───────────────────────────────────────────────────────────

async function start() {
  logger.info('Starting AI Inspection Tool...', {
    env: config.env,
    port: config.port,
    node: process.version,
  });

  // Test DB connection (non-blocking)
  db.testConnection().then((ok) => {
    if (!ok) {
      logger.warn('Database connection failed on startup. Will retry on queries.');
    }
  });

  // Start Bull queue workers
  try {
    startWorkers();
    logger.info('Queue workers started');
  } catch (err) {
    logger.error('Failed to start queue workers', { error: err.message });
  }

  // Start cron jobs
  startCronJobs();

  // Start HTTP server
  const server = app.listen(config.port, () => {
    logger.info(`Server listening on port ${config.port}`, {
      port: config.port,
      env: config.env,
      dashboard: `http://localhost:${config.port}/`,
    });
  });

  server.on('error', (err) => {
    logger.error('Server error', { error: err.message });
    process.exit(1);
  });

  // ─── Graceful Shutdown ──────────────────────────────────────────────────────

  const shutdown = async (signal) => {
    logger.info(`Received ${signal}. Shutting down gracefully...`);

    server.close(async () => {
      logger.info('HTTP server closed');

      try {
        await closeQueues();
        logger.info('Queues closed');
      } catch (err) {
        logger.error('Error closing queues', { error: err.message });
      }

      try {
        await db.pool.end();
        logger.info('Database pool closed');
      } catch (err) {
        logger.error('Error closing database pool', { error: err.message });
      }

      logger.info('Shutdown complete');
      process.exit(0);
    });

    // Force exit after 30 seconds
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 30000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', { error: err.message, stack: err.stack });
    shutdown('uncaughtException');
  });

  process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled promise rejection', {
      reason: reason?.message || reason,
      stack: reason?.stack,
    });
  });

  return server;
}

start();

module.exports = app; // For testing
