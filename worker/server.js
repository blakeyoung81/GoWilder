'use strict';

/**
 * Dedicated LetsFG worker — long-running Express host for /api/compare-airlines.
 * Deploy to Render, Railway, Fly.io, etc. Point Vercel's LETSFG_WORKER_URL here.
 */

const express = require('express');
const cors = require('cors');
const path = require('path');
const { openStore } = require('../lib/gowildStore');
const { createMultiAirlineService } = require('../lib/multiAirlineService');
const { registerCompareAirlinesRoutes } = require('../lib/compareAirlinesRoutes');

const PORT = Number(process.env.PORT) || 8080;
const MAX_DAYS = Number(process.env.LETSFG_MAX_DAYS) || 60;

const allowedOrigins = (process.env.ALLOWED_ORIGINS
    || 'https://gowilder.vercel.app,http://localhost:3000,http://127.0.0.1:3000')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

function isAllowedOrigin(origin) {
    if (!origin) return true;
    if (allowedOrigins.includes(origin) || allowedOrigins.includes('*')) return true;
    if (/^https:\/\/gowilder[a-z0-9-]*\.vercel\.app$/i.test(origin)) return true;
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
    return false;
}

const app = express();
app.use(cors({
    origin(origin, cb) {
        cb(null, isAllowedOrigin(origin));
    },
}));

const store = openStore();
const multiAirline = createMultiAirlineService(store);

app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'letsfg-worker' });
});

registerCompareAirlinesRoutes(app, { multiAirline, maxDays: MAX_DAYS });

const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`LetsFG worker listening on port ${PORT}`);
    console.log(`SQLite: ${store.dbPath}`);
    console.log(`CORS origins: ${allowedOrigins.join(', ')}`);
});

async function shutdown() {
    try { store.close(); } catch { /* ignore */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 4000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
