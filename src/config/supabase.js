const { createClient } = require('@supabase/supabase-js');
const config = require('./env');

let supabaseAdmin = null;

/**
 * Returns the backend-only Supabase client authenticated with the service role key.
 * Never import or expose this client or its credentials in frontend code.
 */
function getSupabaseAdmin() {
  if (!supabaseAdmin) {
    if (!config.supabase.url || !config.supabase.serviceRoleKey) {
      return null;
    }

    supabaseAdmin = createClient(config.supabase.url, config.supabase.serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false
      }
    });
  }

  return supabaseAdmin;
}

/**
 * Ensures the configured Supabase Storage bucket exists and uploads an image buffer,
 * returning its public URL. Useful for optional server-side media uploads.
 */
async function uploadImageToStorage({ fileBuffer, filePath, contentType = 'image/jpeg' }) {
  const client = getSupabaseAdmin();
  if (!client) {
    throw new Error('Supabase Storage is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing).');
  }

  const bucket = config.supabase.storageBucket || 'product-images';
  const { error: uploadError } = await client.storage
    .from(bucket)
    .upload(filePath, fileBuffer, { contentType, upsert: true });

  if (uploadError) {
    throw new Error(`Supabase Storage upload failed: ${uploadError.message}`);
  }

  const { data } = client.storage.from(bucket).getPublicUrl(filePath);
  return data.publicUrl;
}

async function testSupabaseConnection() {
  const client = getSupabaseAdmin();
  if (!client) {
    return { configured: false, connected: false, error: 'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY not set' };
  }

  try {
    const { error } = await client.from('site_settings').select('setting_key').limit(1);
    if (error) {
      return { configured: true, connected: false, error: error.message };
    }
    return { configured: true, connected: true };
  } catch (err) {
    return { configured: true, connected: false, error: err.message };
  }
}

module.exports = {
  getSupabaseAdmin,
  uploadImageToStorage,
  testSupabaseConnection
};
