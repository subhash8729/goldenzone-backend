const app = require('./app');
const config = require('./config/env');
const db = require('./config/db');
const { testSupabaseConnection } = require('./config/supabase');

async function startServer() {
  if (config.nodeEnv === 'production') {
    const required = [
      ['DATABASE_URL', config.db.connectionString],
      ['JWT_SECRET', process.env.JWT_SECRET],
      ['RAZORPAY_KEY_ID', config.razorpayKeyId],
      ['RAZORPAY_KEY_SECRET', config.razorpayKeySecret],
      ['RAZORPAY_WEBHOOK_SECRET', config.razorpayWebhookSecret],
      ['RENFLAIR_API_KEY', config.renflairApiKey]
    ].filter(([, value]) => !value);

    if (required.length > 0) {
      throw new Error(`Missing required production environment variables: ${required.map(([key]) => key).join(', ')}`);
    }
  }

  // Test Supabase PostgreSQL connection
  const dbStatus = await db.testConnection();
  if (dbStatus.connected) {
    console.log('✅ [Database]: Successfully connected to Supabase PostgreSQL.');
  } else {
    console.warn(`⚠️ [Database Warning]: Could not connect to PostgreSQL: ${dbStatus.error}`);
    console.warn('💡 [Hint]: Set DATABASE_URL (and SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) in server/.env.');
  }

  if (config.supabase.url && config.supabase.serviceRoleKey) {
    const sbStatus = await testSupabaseConnection();
    if (sbStatus.connected) {
      console.log('✅ [Supabase]: Service-role client verified.');
    } else {
      console.warn(`⚠️ [Supabase Client Warning]: ${sbStatus.error}`);
    }
  }

  app.listen(config.port, () => {
    console.log('======================================================');
    console.log(`💎 Golden Zone Server running on port ${config.port}`);
    console.log(`🌐 Storefront: http://localhost:${config.port}`);
    console.log(`🔗 API Base: http://localhost:${config.port}/api`);
    console.log(`👑 Admin Mobile: ${config.adminMobile}`);
    console.log('======================================================');
  });
}

startServer();
