const bcrypt = require('bcryptjs');
const db = require('../config/db');

async function seedAdmin() {
  const mobile = String(process.env.ADMIN_MOBILE || '').replace(/\D/g, '').slice(-10);
  const password = process.env.ADMIN_INITIAL_PASSWORD || '';
  const fullName = process.env.ADMIN_FULL_NAME || 'Admin';

  if (mobile.length !== 10 || !password) {
    console.error('❌ ADMIN_MOBILE (10 digits) and ADMIN_INITIAL_PASSWORD must be set in environment variables.');
    process.exit(1);
  }

  try {
    const hash = await bcrypt.hash(password, 10);
    await db.query(
      `INSERT INTO public.admins (mobile_number, password_hash, full_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (mobile_number) DO UPDATE SET
         password_hash = EXCLUDED.password_hash,
         full_name = EXCLUDED.full_name`,
      [mobile, hash, fullName]
    );
    console.log(`✅ Admin account seeded/updated for mobile ${mobile}.`);
  } catch (err) {
    console.error('❌ Failed to seed admin:', err.message);
    process.exitCode = 1;
  } finally {
    const pool = db.getPool();
    if (pool) await pool.end();
  }
}

if (require.main === module) {
  seedAdmin();
}

module.exports = { seedAdmin };
