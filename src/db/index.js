'use strict';

const { Pool } = require('pg');
const config = require('../config');
const logger = require('../utils/logger');

// Railway (and most PaaS) provides DATABASE_URL — prefer it over individual vars
const poolConfig = process.env.DATABASE_URL
  ? {
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      min: config.database.poolMin,
      max: config.database.poolMax,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    }
  : {
      host: config.database.host,
      port: config.database.port,
      database: config.database.name,
      user: config.database.user,
      password: config.database.password,
      min: config.database.poolMin,
      max: config.database.poolMax,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      ...(config.database.ssl && { ssl: { rejectUnauthorized: false } }),
    };

const pool = new Pool(poolConfig);

pool.on('connect', (client) => {
  logger.debug('New database client connected', {
    host: config.database.host,
    database: config.database.name,
  });
});

pool.on('error', (err, client) => {
  logger.error('Unexpected error on idle database client', {
    error: err.message,
    stack: err.stack,
  });
});

pool.on('remove', (client) => {
  logger.debug('Database client removed from pool');
});

/**
 * Execute a parameterized query against the database.
 * @param {string} text - SQL query string with $1, $2, ... placeholders
 * @param {Array} [params] - Query parameters
 * @returns {Promise<import('pg').QueryResult>}
 */
async function query(text, params) {
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    const duration = Date.now() - start;
    logger.debug('Executed query', {
      query: text.substring(0, 100),
      duration: `${duration}ms`,
      rows: result.rowCount,
    });
    return result;
  } catch (err) {
    const duration = Date.now() - start;
    logger.error('Database query error', {
      query: text.substring(0, 200),
      params,
      error: err.message,
      duration: `${duration}ms`,
    });
    throw err;
  }
}

/**
 * Get a dedicated client for transactions.
 * Remember to call client.release() when done.
 * @returns {Promise<import('pg').PoolClient>}
 */
async function getClient() {
  const client = await pool.connect();
  const originalRelease = client.release.bind(client);
  client.release = () => {
    client.release = originalRelease;
    return client.release();
  };
  return client;
}

/**
 * Run multiple queries in a transaction.
 * @param {Function} fn - Async function receiving the client
 */
async function withTransaction(fn) {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Test the database connection.
 */
async function testConnection() {
  try {
    const result = await query('SELECT NOW() AS now, current_database() AS db');
    logger.info('Database connection successful', {
      time: result.rows[0].now,
      database: result.rows[0].db,
    });
    return true;
  } catch (err) {
    logger.error('Database connection failed', { error: err.message });
    return false;
  }
}

module.exports = { pool, query, getClient, withTransaction, testConnection };
