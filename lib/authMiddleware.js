/**
 * requireAuth — Express middleware gating /api/* behind a signed-in
 * Supabase session. Verifies the bearer token against Supabase directly
 * (rather than decoding the JWT locally) so it works regardless of which
 * signing scheme a given Supabase project uses.
 */
const { getSupabaseAdmin } = require('./supabaseAdmin');

async function requireAuth(req, res, next) {
    const header = req.headers.authorization || '';
    const headerToken = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    const queryToken = req.query && (req.query.token || req.query.access_token)
        ? String(req.query.token || req.query.access_token).trim()
        : null;
    const token = headerToken || queryToken;
    if (!token) {
        return res.status(401).json({ error: 'auth_required', message: 'Sign in to use Go Wild Flight Finder.' });
    }

    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.auth.getUser(token);
        if (error || !data || !data.user) {
            return res.status(401).json({ error: 'auth_required', message: 'Your session expired — sign in again.' });
        }
        req.userId = data.user.id;
        req.userEmail = data.user.email;
        next();
    } catch (err) {
        console.error('requireAuth failed:', err.message);
        res.status(500).json({ error: 'auth_check_failed', message: 'Could not verify your session.' });
    }
}

module.exports = { requireAuth };
