'use strict';

const crypto = require('crypto');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Verify Breezeway webhook signature.
 * Expects signature in X-Breezeway-Signature header as HMAC-SHA256 of raw body.
 * The raw body must have been captured by express.json's verify option.
 */
function webhookVerify(req, res, next) {
  const secret = config.breezeway.webhookSecret;

  // If no secret is configured, skip verification (dev mode)
  if (!secret) {
    logger.warn('Webhook verification skipped: BREEZEWAY_WEBHOOK_SECRET not set', {
      path: req.path,
    });
    return next();
  }

  const signature = req.headers['x-breezeway-signature'];
  if (!signature) {
    logger.warn('Webhook rejected: Missing X-Breezeway-Signature header', {
      ip: req.ip,
      path: req.path,
    });
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing webhook signature header.',
    });
  }

  // Raw body must be available (set by express.json verify option)
  const rawBody = req.rawBody;
  if (!rawBody) {
    logger.error('Webhook verification failed: rawBody not available. Check express.json verify option.');
    return res.status(500).json({
      error: 'Internal Server Error',
      message: 'Webhook verification misconfiguration.',
    });
  }

  // Compute expected signature
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(rawBody);
  const expectedSignature = hmac.digest('hex');

  // Support both raw hex and "sha256=<hex>" format
  const cleanSignature = signature.startsWith('sha256=')
    ? signature.slice(7)
    : signature;

  // Constant-time comparison to prevent timing attacks
  let valid = false;
  try {
    valid = crypto.timingSafeEqual(
      Buffer.from(cleanSignature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  } catch (_) {
    valid = false;
  }

  if (!valid) {
    logger.warn('Webhook rejected: Invalid signature', {
      ip: req.ip,
      path: req.path,
      receivedPrefix: cleanSignature.substring(0, 8) + '...',
    });
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Invalid webhook signature.',
    });
  }

  logger.debug('Webhook signature verified', { path: req.path });
  next();
}

module.exports = webhookVerify;
