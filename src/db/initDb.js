const fs = require('fs');
const path = require('path');
const { getPool } = require('../config/db');

async function initializeDatabase() {
  console.log('🔄 Connecting to Supabase PostgreSQL to initialize database...');

  const pool = getPool();
  const client = await pool.connect();

  try {
    const schemaPath = path.resolve(__dirname, '../../../finalmigration/schema.sql');
    const seedPath = path.resolve(__dirname, '../../../finalmigration/seed.sql');

    if (!fs.existsSync(schemaPath) || !fs.existsSync(seedPath)) {
      throw new Error(`Schema or seed file not found at ${schemaPath}`);
    }

    console.log('📄 Executing finalmigration/schema.sql...');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    await client.query(schemaSql);
    console.log('✅ PostgreSQL schema, triggers, views, and RLS policies created successfully.');

    console.log('🌱 Executing finalmigration/seed.sql...');
    const seedSql = fs.readFileSync(seedPath, 'utf8');
    await client.query(seedSql);
    console.log('✅ Database seeded successfully with 6 categories, 26 products, 61 images, and site settings.');

    console.log('🎉 Supabase PostgreSQL initialization complete!');
  } catch (error) {
    console.error('❌ Failed to initialize database:', error.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  initializeDatabase();
}

module.exports = { initializeDatabase };
