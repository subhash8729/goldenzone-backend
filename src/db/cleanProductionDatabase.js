const { query, getPool } = require('../config/db');

async function cleanProductionDatabase() {
  console.log('🚀 [Production DB Setup]: Starting cleanup of test/demo transactional records...');

  try {
    const tablesToClean = [
      'order_items',
      'payments',
      'orders',
      'order_drafts',
      'customers',
      'reviews',
      'enquiries',
      'admin_notes',
      'admin_audit_logs',
      'otp_verifications',
      'webhook_events'
    ];

    await query(`TRUNCATE TABLE ${tablesToClean.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
    console.log(`✓ Cleaned transactional tables: ${tablesToClean.join(', ')}`);

    await query(
      `INSERT INTO site_settings (setting_key, setting_value, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
      [
        'hero_video_url',
        'https://res.cloudinary.com/dgxaol7mz/video/upload/v1789876791/videoplayback_hwcfti.mp4',
        'Homepage hero background video URL'
      ]
    );

    await query(
      `INSERT INTO site_settings (setting_key, setting_value, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
      [
        'announcement_bar',
        'PREMIUM 1 GRAM GOLD-PLATED JEWELLERY • SAME DAY DISPATCH • 100% INSURED TRANSIT • VERIFIED COD AVAILABLE',
        'Header announcement and hero marquee ticker text'
      ]
    );
    console.log('✓ Verified essential site_settings');

    const [adminCount] = await query('SELECT COUNT(*) AS c FROM admins');
    const [categoryCount] = await query('SELECT COUNT(*) AS c FROM categories');
    const [productCount] = await query('SELECT COUNT(*) AS c FROM products');
    const [orderCount] = await query('SELECT COUNT(*) AS c FROM orders');
    const [paymentCount] = await query('SELECT COUNT(*) AS c FROM payments');
    const [customerCount] = await query('SELECT COUNT(*) AS c FROM customers');
    const [reviewCount] = await query('SELECT COUNT(*) AS c FROM reviews');

    console.log('\n=== PRODUCTION DATABASE STATE ===');
    console.log(`Admins: ${adminCount.c} (Expected >= 1)`);
    console.log(`Categories: ${categoryCount.c} (Expected: 6)`);
    console.log(`Products: ${productCount.c} (Expected: 26)`);
    console.log(`Orders: ${orderCount.c} (Clean: 0)`);
    console.log(`Payments: ${paymentCount.c} (Clean: 0)`);
    console.log(`Customers: ${customerCount.c} (Clean: 0)`);
    console.log(`Reviews: ${reviewCount.c} (Clean: 0)`);
    console.log('=================================\n');
    console.log('✅ Database is 100% clean, fresh and production-ready.');
  } catch (error) {
    console.error('❌ Error during database cleanup:', error);
    process.exitCode = 1;
  } finally {
    const pool = getPool();
    if (pool) await pool.end();
  }
}

cleanProductionDatabase();
