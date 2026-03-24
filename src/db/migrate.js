'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const config = require('../config');

async function migrate() {
  const poolOpts = process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } }
    : {
        host: config.database.host,
        port: config.database.port,
        database: config.database.name,
        user: config.database.user,
        password: config.database.password,
        ssl: config.database.ssl ? { rejectUnauthorized: false } : false,
      };
  const pool = new Pool(poolOpts);

  console.log('Starting database migration...');
  console.log(`Host: ${config.database.host}:${config.database.port}`);
  console.log(`Database: ${config.database.name}`);

  let client;
  try {
    client = await pool.connect();
    console.log('Connected to database successfully.');

    // Read migration file
    const migrationPath = path.join(__dirname, '..', 'migrations', '001_initial.sql');
    if (!fs.existsSync(migrationPath)) {
      throw new Error(`Migration file not found: ${migrationPath}`);
    }

    const sql = fs.readFileSync(migrationPath, 'utf8');
    console.log(`Running migration: 001_initial.sql`);

    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('COMMIT');
      console.log('Migration 001_initial.sql completed successfully.');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }

    // Verify tables were created
    const tablesResult = await client.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `);

    console.log('\nTables in database:');
    tablesResult.rows.forEach((row) => {
      console.log(`  - ${row.table_name}`);
    });

    console.log('\nMigration completed successfully.');
  } catch (err) {
    console.error('Migration failed:', err.message);
    if (err.detail) console.error('Detail:', err.detail);
    if (err.hint) console.error('Hint:', err.hint);
    process.exit(1);
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

migrate();
