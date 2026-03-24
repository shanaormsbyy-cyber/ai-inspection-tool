'use strict';

const winston = require('winston');
const path = require('path');
const fs = require('fs');

const config = require('../config');

const logDir = config.logging.dir || './logs';

// Ensure log directory exists
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

const { combine, timestamp, printf, colorize, json, errors } = winston.format;

const devFormat = combine(
  colorize({ all: true }),
  timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  errors({ stack: true }),
  printf(({ timestamp, level, message, stack, ...meta }) => {
    let log = `${timestamp} [${level}]: ${message}`;
    if (stack) log += `\n${stack}`;
    const metaStr = Object.keys(meta).length ? JSON.stringify(meta, null, 2) : '';
    if (metaStr) log += ` ${metaStr}`;
    return log;
  })
);

const prodFormat = combine(
  timestamp(),
  errors({ stack: true }),
  json()
);

const transports = [];

// Console transport
transports.push(
  new winston.transports.Console({
    format: config.env === 'production' ? prodFormat : devFormat,
    handleExceptions: true,
  })
);

// File transports for production / always
transports.push(
  new winston.transports.File({
    filename: path.join(logDir, 'error.log'),
    level: 'error',
    format: combine(timestamp(), errors({ stack: true }), json()),
    maxsize: 10 * 1024 * 1024, // 10MB
    maxFiles: 10,
    tailable: true,
  })
);

transports.push(
  new winston.transports.File({
    filename: path.join(logDir, 'combined.log'),
    format: combine(timestamp(), errors({ stack: true }), json()),
    maxsize: 20 * 1024 * 1024, // 20MB
    maxFiles: 14,
    tailable: true,
  })
);

const logger = winston.createLogger({
  level: config.logging.level || 'info',
  transports,
  exitOnError: false,
});

// Stream for Morgan-style HTTP logging if needed
logger.stream = {
  write: (message) => {
    logger.http(message.trim());
  },
};

module.exports = logger;
