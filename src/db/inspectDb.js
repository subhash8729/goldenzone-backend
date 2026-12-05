const db = require('../config/db');

async function inspect() {
  console.log('--- CONNECTING & INSPECTING SUPABASE POSTGRESQL DATABASE ---');
  try {
    const status = await db.testConnection();
    console.log('Connection status:', status);

    const [dbInfo] = await db.query('SELECT current_database() AS db, version() AS pg_version');
    console.log('Current Database:', dbInfo.db);
    console.log('PostgreSQL Version:', dbInfo.pg_version);

    const tables = await db.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    );
    console.log('Tables found:', tables.map((t) => t.table_name));

    console.log('\n--- TABLE ROW COUNTS ---');
    for (const t of tables) {
      const tableName = t.table_name;
      const [cnt] = await db.query(`SELECT COUNT(*) AS c FROM "${tableName}"`);
      console.log(`  ${tableName}: ${cnt.c} rows`);
    }

    console.log('\n--- FOREIGN KEY CONSTRAINTS ---');
    const fks = await db.query(`
      SELECT
        tc.table_name,
        tc.constraint_name,
        kcu.column_name,
        ccu.table_name AS referenced_table,
        ccu.column_name AS referenced_column,
        rc.delete_rule,
        rc.update_rule
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      JOIN information_schema.referential_constraints rc
        ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
      ORDER BY tc.table_name, tc.constraint_name
    `);
    console.table(fks);
  } catch (err) {
    console.error('Inspection failed:', err);
  } finally {
    const pool = db.getPool();
    if (pool) await pool.end();
  }
}

inspect();
