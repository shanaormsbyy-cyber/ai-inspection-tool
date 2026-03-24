'use strict';

require('dotenv').config();

const required = (name) => {
  const val = process.env[name];
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
};

const optional = (name, defaultVal = undefined) => {
  return process.env[name] || defaultVal;
};

const config = {
  env: optional('NODE_ENV', 'development'),
  port: parseInt(optional('PORT', '3000'), 10),

  api: {
    key: optional('API_KEY', 'changeme-api-key-in-production'),
  },

  database: {
    host: optional('DB_HOST', 'localhost'),
    port: parseInt(optional('DB_PORT', '5432'), 10),
    name: optional('DB_NAME', 'inspection_tool'),
    user: optional('DB_USER', 'postgres'),
    password: optional('DB_PASSWORD', 'postgres'),
    ssl: optional('DB_SSL', 'false') === 'true',
    poolMin: parseInt(optional('DB_POOL_MIN', '2'), 10),
    poolMax: parseInt(optional('DB_POOL_MAX', '10'), 10),
  },

  redis: {
    host: optional('REDIS_HOST', 'localhost'),
    port: parseInt(optional('REDIS_PORT', '6379'), 10),
    password: optional('REDIS_PASSWORD', undefined),
    tls: optional('REDIS_TLS', 'false') === 'true',
  },

  anthropic: {
    apiKey: optional('ANTHROPIC_API_KEY', ''),
    model: optional('ANTHROPIC_MODEL', 'claude-sonnet-4-20250514'),
    maxTokens: parseInt(optional('ANTHROPIC_MAX_TOKENS', '1024'), 10),
  },

  breezeway: {
    apiKey: optional('BREEZEWAY_API_KEY', ''),
    baseUrl: optional('BREEZEWAY_BASE_URL', 'https://api.breezeway.io/v1'),
    webhookSecret: optional('BREEZEWAY_WEBHOOK_SECRET', ''),
  },

  slack: {
    botToken: optional('SLACK_BOT_TOKEN', ''),
    defaultChannel: optional('SLACK_DEFAULT_CHANNEL', '#inspection-alerts'),
    winsChannel: optional('SLACK_WINS_CHANNEL', '#inspection-wins'),
    escalationChannel: optional('SLACK_ESCALATION_CHANNEL', '#inspection-escalations'),
    signingSecret: optional('SLACK_SIGNING_SECRET', ''),
  },

  storage: {
    s3Bucket: optional('S3_BUCKET', ''),
    s3Region: optional('S3_REGION', 'us-east-1'),
    s3AccessKeyId: optional('AWS_ACCESS_KEY_ID', ''),
    s3SecretAccessKey: optional('AWS_SECRET_ACCESS_KEY', ''),
    localPath: optional('LOCAL_STORAGE_PATH', './uploads'),
    baseUrl: optional('STORAGE_BASE_URL', ''),
  },

  queues: {
    concurrency: parseInt(optional('QUEUE_CONCURRENCY', '3'), 10),
    attempts: parseInt(optional('QUEUE_ATTEMPTS', '3'), 10),
    backoffDelay: parseInt(optional('QUEUE_BACKOFF_DELAY', '5000'), 10),
  },

  inspection: {
    passThreshold: parseInt(optional('PASS_THRESHOLD', '70'), 10),
    dailyDigestTime: optional('DAILY_DIGEST_TIME', '0 8 * * *'),
    dailyDigestChannel: optional('DAILY_DIGEST_CHANNEL', '#inspection-digest'),
  },

  logging: {
    level: optional('LOG_LEVEL', 'info'),
    dir: optional('LOG_DIR', './logs'),
  },
};

module.exports = config;
