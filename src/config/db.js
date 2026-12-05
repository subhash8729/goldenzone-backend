const { Pool, types } = require('pg');
const config = require('./env');

// Parse PostgreSQL INT8 (OID 20, e.g. COUNT(*)) and NUMERIC/DECIMAL (OID 1700) as JS numbers
types.setTypeParser(20, (val) => (val === null ? null : parseInt(val, 10)));
types.setTypeParser(1700, (val) => (val === null ? null : parseFloat(val)));

let pool = null;

function getPool() {
  if (!pool) {
    if (!config.db.connectionString) {
      throw new Error('DATABASE_URL (or SUPABASE_DB_URL) is not configured.');
    }

    pool = new Pool({
      connectionString: config.db.connectionString,
      ssl: config.db.ssl ? { rejectUnauthorized: false } : false,
      max: config.db.max,
      idleTimeoutMillis: config.db.idleTimeoutMillis,
      connectionTimeoutMillis: config.db.connectionTimeoutMillis
    });
  }
  return pool;
}

/**
 * Execute a parameterized PostgreSQL query ($1, $2, ...).
 * Returns the result rows array, with `.insertId` (from RETURNING id) and `.affectedRows` attached.
 */
async function query(sql, params = []) {
  const p = getPool();
  const result = await p.query(sql, params);
  const rows = result.rows || [];
  rows.insertId = rows[0]?.id ?? null;
  rows.affectedRows = result.rowCount ?? 0;
  return rows;
}

/**
 * Execute multiple operations inside an atomic PostgreSQL transaction.
 */
async function withTransaction(callback) {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function testConnection() {
  try {
    const p = getPool();
    await p.query('SELECT 1');
    return { connected: true };
  } catch (error) {
    return { connected: false, error: error.message };
  }
}

module.exports = {
  getPool,
  query,
  withTransaction,
  testConnection
};
