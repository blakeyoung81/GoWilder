/**
 * Vercel serverless entry point.
 *
 * Vercel auto-detects files under `/api` as functions. We simply re-export the
 * Express app defined in `server.js` (which already guards its `app.listen`
 * with `if (!process.env.VERCEL)`), so the same app serves both local dev and
 * production. `vercel.json` rewrites every `/api/*` request here.
 */
module.exports = require('../server.js');
