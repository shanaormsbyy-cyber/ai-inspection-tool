'use strict';

const config = require('../config');
const logger = require('../utils/logger');

// Routes that bypass authentication
const PUBLIC_PREFIXES = ['/webhooks', '/health'];

/**
 * API key authentication middleware.
 * Checks Authorization: Bearer <key> or X-Api-Key header.
 * Skips auth for webhooks/* and health routes.
 */
function authMiddleware(req, res, next) {
  // Allow public routes
  const isPublic = PUBLIC_PREFIXES.some((prefix) =>
    req.path.startsWith(prefix)
  );
  if (isPublic) {
    return next();
  }

  // Extract API key from header
  let providedKey = null;

  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    providedKey = authHeader.slice(7).trim();
  }

  if (!providedKey) {
    providedKey = req.headers['x-api-key'];
  }

  if (!providedKey) {
    logger.warn('Auth failed: No API key provided', {
      ip: req.ip,
      path: req.path,
      method: req.method,
    });
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'API key required. Provide via Authorization: Bearer <key> or X-Api-Key header.',
    });
  }

  const expectedKey = config.api.key;
  if (!expectedKey || providedKey !== expectedKey) {
    logger.warn('Auth failed: Invalid API key', {
      ip: req.ip,
      path: req.path,
      method: req.method,
      keyPrefix: providedKey.substring(0, 4) + '...',
    });
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Invalid API key.',
    });
  }

  next();
}

module.exports = authMiddleware;
