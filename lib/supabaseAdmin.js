/**
 * Server-side Supabase client, used for verifying user sessions and for
 * trusted reads/writes to app_users / subscriptions (bypasses Row Level
 * Security via the service-role key — never expose this key client-side).
 */
const { createClient } = require('@supabase/supabase-js');
// supabase-js eagerly constructs a Realtime client, which throws on Node <22
// without a global WebSocket. We don't use Realtime features (only
// auth.getUser() + Postgrest reads/writes), but the constructor check runs
// regardless — supply the `ws` package as the transport so it doesn't throw.
const ws = require('ws');

let client = null;

function getSupabaseAdmin() {
    if (client) return client;
    const url = process.env.SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) {
        throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured.');
    }
    client = createClient(url, serviceKey, {
        auth: { autoRefreshToken: false, persistSession: false },
        realtime: { transport: ws },
    });
    return client;
}

module.exports = { getSupabaseAdmin };
