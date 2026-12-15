'use strict';
const { Pool, types } = require('pg');

// Return DATE columns as plain 'YYYY-MM-DD' strings instead of timezone-shifted JS Dates.
types.setTypeParser(1082, (v) => v);

function sslFor(url) {
  // Local databases don't use TLS; hosted ones (e.g. Render) do.
  if (process.env.PGSSL === 'disable') return false;
  if (/localhost|127\.0\.0\.1/.test(url)) return false;
  if (process.env.PGSSL === 'require') return { rejectUnauthorized: false };
  // Render's internal URL (no domain suffix) does not need TLS.
  try {
    const host = new URL(url).hostname;
    if (!host.includes('.')) return false;
  } catch { /* fall through */ }
  return { rejectUnauthorized: false };
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
}

const pool = new Pool({ connectionString, ssl: sslFor(connectionString), max: 10 });

module.exports = { pool, query: (text, params) => pool.query(text, params) };
