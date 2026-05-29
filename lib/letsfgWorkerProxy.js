'use strict';

const http = require('http');
const https = require('https');

function workerBase() {
    const base = String(process.env.LETSFG_WORKER_URL || '').trim().replace(/\/$/, '');
    if (!base) {
        const err = new Error('LETSFG_WORKER_URL is not configured');
        err.code = 'LETSFG_NO_WORKER';
        throw err;
    }
    return base;
}

function forwardRequest(req, res, pathWithQuery) {
    let base;
    try {
        base = workerBase();
    } catch (err) {
        return res.status(503).json({ error: err.message, code: err.code });
    }

    const target = new URL(pathWithQuery, `${base}/`);
    const lib = target.protocol === 'https:' ? https : http;

    const headers = {
        accept: req.headers.accept || '*/*',
        'accept-encoding': req.headers['accept-encoding'] || 'identity',
    };
    if (/\.loca\.lt$/i.test(target.hostname)) {
        headers['Bypass-Tunnel-Reminder'] = 'true';
    }

    const upstream = lib.request(
        target,
        { method: req.method, headers },
        upRes => {
            const code = upRes.statusCode || 502;
            if (code >= 500 && !res.headersSent) {
                return res.status(503).json({
                    error: 'LetsFG worker is offline. On your Mac run: cd Desktop/Flights && npm run stack',
                    code: 'LETSFG_WORKER_OFFLINE',
                    upstreamStatus: code,
                });
            }
            res.status(code);
            for (const [k, v] of Object.entries(upRes.headers)) {
                if (k.toLowerCase() === 'transfer-encoding') continue;
                if (v != null) res.setHeader(k, v);
            }
            res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
            upRes.pipe(res);
        }
    );

    upstream.on('error', err => {
        if (!res.headersSent) {
            res.status(502).json({
                error: err.message || 'LetsFG worker unreachable',
                code: 'LETSFG_WORKER_UNREACHABLE',
            });
        } else {
            try { res.end(); } catch { /* ignore */ }
        }
    });

    req.on('close', () => upstream.destroy());
    upstream.end();
}

function proxyCompareAirlines(req, res) {
    forwardRequest(req, res, `/api/compare-airlines?${new URLSearchParams(req.query).toString()}`);
}

function proxyCompareAirlinesDay(req, res) {
    forwardRequest(req, res, `/api/compare-airlines/day?${new URLSearchParams(req.query).toString()}`);
}

module.exports = {
    proxyCompareAirlines,
    proxyCompareAirlinesDay,
    workerBase,
};
