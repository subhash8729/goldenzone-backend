const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const databaseUrl = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '';
const isLocalDb =
  databaseUrl.includes('localhost') ||
  databaseUrl.includes('127.0.0.1');

const dbSsl =
  process.env.DB_SSL !== undefined
    ? process.env.DB_SSL === 'true'
    : !isLocalDb;

module.exports = {
  port: process.env.PORT || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  db: {
    connectionString: databaseUrl,
    ssl: dbSsl,
    max: parseInt(process.env.DB_POOL_MAX || '15', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  },
  supabase: {
    url: process.env.SUPABASE_URL || '',
    anonKey: process.env.SUPABASE_ANON_KEY || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    storageBucket: process.env.SUPABASE_STORAGE_BUCKET || 'product-images'
  },
  jwtSecret: process.env.JWT_SECRET || 'goldenzone_secure_jwt_secret_2026',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  adminMobile: process.env.ADMIN_MOBILE || '7976580806',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  adminUrl: process.env.ADMIN_URL || 'http://localhost:5174',
  googleMapsBaseUrl: process.env.GOOGLE_MAPS_BASE_URL || 'https://www.google.com/maps',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  renflairApiKey: process.env.RENFLAIR_API_KEY || '',
  renflairApiUrl: process.env.RENFLAIR_API_URL || 'https://sms.renflair.in/V1.php',
  appDomain: process.env.APP_DOMAIN || 'goldenzone.in',
  appName: process.env.APP_NAME || 'Golden Zone'
};
