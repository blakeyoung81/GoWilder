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

const app = express();
app.use(cors({
    origin(origin, cb) {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
            return cb(null, true);
        }
        cb(null, false);
    },
}));

const store = openStore();
const multiAirline = createMultiAirlineService(store);

app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'letsfg-worker' });
});

registerCompareAirlinesRoutes(app, { multiAirline, maxDays: MAX_DAYS });

const server = app.listen(PORT, () => {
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
