const express = require('express');
const cors = require('cors');
const path = require('path');
const { getFrontierRouteModel } = require('./frontierRoutes');
const {
    clearFrontierCache,
    FrontierError,
} = require('./lib/frontierFaresHttp');
const { openStore } = require('./lib/gowildStore');
const { createGoWildCache } = require('./lib/gowildCache');
const { createGoWildCrawler } = require('./lib/gowildCrawler');
const { createCheapestMonthService, MAX_DAYS } = require('./lib/gowildCheapestMonth');
const { createMultiAirlineService } = require('./lib/multiAirlineService');
const { registerCompareAirlinesRoutes } = require('./lib/compareAirlinesRoutes');
const { proxyCompareAirlines, proxyCompareAirlinesDay } = require('./lib/letsfgWorkerProxy');
const { normalizeIsoDate, cleanIata, parseAirlinesParam } = require('./lib/routeUtils');

const app = express();
const PORT = process.env.PORT || 3000;

let frontierRoutesCache = null;
function frontierRoutesModel() {
    if (!frontierRoutesCache) frontierRoutesCache = getFrontierRouteModel();
    return frontierRoutesCache;
}

/**
 * Background crawler is OFF by default — every Frontier scrape is triggered
 * on-demand by a user search and cached in SQLite via `gowildCache`. Set
 * `GOWILD_CRAWLER=on` to additionally pre-warm the cache in the background.
 */
const gowildCrawlerEnabled = /^(1|true|yes|on)$/i.test(String(process.env.GOWILD_CRAWLER || ''));

const store = openStore();
const cache = createGoWildCache(store);
const crawler = createGoWildCrawler(store);
const cheapestMonth = createCheapestMonthService(cache);
const multiAirline = createMultiAirlineService(store);

app.use(cors({ origin: true }));

const staticRoot = path.join(__dirname);
app.use(express.static(staticRoot));

/** Pretty URLs on Vercel and locally */
app.get('/', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'index.html'));
});
app.get('/cheapest', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'cheapest.html'));
});
app.get('/gowild', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'gowild.html'));
});
app.get('/routes', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'routes.html'));
});

function stripFareMeta(rows) {
    return rows.map(({ fareSource, ...rest }) => rest);
}

app.get('/api/search', async (req, res) => {
    const { origin, destination, date } = req.query;
    const force = /^(1|true|yes)$/i.test(String(req.query.force || req.query.refresh || ''));

    if (!origin || !destination || !date) {
        return res.status(400).json({ error: 'Missing origin, destination, or date' });
    }

    const isoDate = normalizeIsoDate(date);
    if (!isoDate) {
        return res.status(400).json({ error: 'Invalid date — use YYYY-MM-DD' });
    }

    try {
        const { flights, source, meta } = await cache.getOrFetch({
            origin,
            destination,
            isoDate,
            force,
        });

        res.json({
            flights: stripFareMeta(flights),
            meta: {
                date: isoDate,
                origin: meta.origin,
                destination: meta.destination,
                source: source || 'unknown',
                lastScrapedAt: meta.lastScrapedAt ?? null,
                lowestStandard: meta.lowestStandard ?? null,
                lowestGoWild: meta.lowestGoWild ?? null,
                lowestDiscountDen: meta.lowestDiscountDen ?? null,
            },
        });
    } catch (err) {
        const status = err instanceof FrontierError ? 502 : 500;
        console.error('Frontier fare fetch failed:', err.code || '', err.message);
        res.status(status).json({
            error: err.message || 'Failed to load fares from Frontier',
            code: err.code || 'UNKNOWN',
        });
    }
});

app.post('/api/search/cache/clear', (req, res) => {
    clearFrontierCache();
    res.json({ ok: true });
});

/**
 * GET /api/cheapest-month
 *   Returns the cheapest itinerary per day for the next N days on a route.
 *   Optional ?stream=1 enables Server-Sent Events so the UI can show
 *   real-time progress while live scrapes resolve.
 */
app.get('/api/cheapest-month', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const destination = cleanIata(req.query.destination);
    if (origin.length !== 3 || destination.length !== 3) {
        return res.status(400).json({ error: 'origin and destination must be 3-letter IATA codes' });
    }
    if (origin === destination) {
        return res.status(400).json({ error: 'origin and destination cannot be the same airport' });
    }

    const startDate = req.query.startDate ? normalizeIsoDate(req.query.startDate) : null;
    const endDate = req.query.endDate ? normalizeIsoDate(req.query.endDate) : null;
    if ((req.query.startDate && !startDate) || (req.query.endDate && !endDate)) {
        return res.status(400).json({ error: 'startDate / endDate must be YYYY-MM-DD' });
    }
    if (startDate && endDate && startDate > endDate) {
        return res.status(400).json({ error: 'startDate must be on or before endDate' });
    }
    const days = Math.max(1, Math.min(MAX_DAYS, Number(req.query.days) || 30));
    const startOffsetDays = Math.max(0, Math.min(180, Number(req.query.startOffsetDays) || 1));
    const goWildOnly = /^(1|true|yes|on)$/i.test(String(req.query.goWildOnly || ''));
    const force = /^(1|true|yes|on)$/i.test(String(req.query.force || req.query.refresh || ''));
    const wantsStream = /^(1|true|yes|on)$/i.test(String(req.query.stream || ''));
    const concurrency = Math.max(1, Math.min(6, Number(req.query.concurrency) || 3));

    if (wantsStream) {
        res.set({
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();

        const send = (event, data) => {
            res.write(`event: ${event}\n`);
            res.write(`data: ${JSON.stringify(data)}\n\n`);
        };

        send('start', { origin, destination, days, startOffsetDays, startDate, endDate, goWildOnly });

        let closed = false;
        req.on('close', () => { closed = true; });

        try {
            const result = await cheapestMonth.findCheapestMonth({
                origin,
                destination,
                days,
                startOffsetDays,
                startDate,
                endDate,
                goWildOnly,
                concurrency,
                force,
                onProgress: p => {
                    if (closed) return;
                    send('progress', p);
                },
            });
            if (!closed) {
                send('done', result);
                res.end();
            }
        } catch (err) {
            if (!closed) {
                send('error', { message: err.message || String(err), code: err.code || 'UNKNOWN' });
                res.end();
            }
        }
        return;
    }

    try {
        const result = await cheapestMonth.findCheapestMonth({
            origin,
            destination,
            days,
            startOffsetDays,
            startDate,
            endDate,
            goWildOnly,
            concurrency,
            force,
        });
        res.json(result);
    } catch (err) {
        const status = err instanceof FrontierError ? 502 : 500;
        console.error('cheapest-month failed:', err.code || '', err.message);
        res.status(status).json({ error: err.message || 'cheapest-month failed', code: err.code || 'UNKNOWN' });
    }
});

/**
 * Client config — tells the UI where to stream multi-airline (LetsFG) scans.
 * On Vercel, LetsFG cannot run in serverless; the browser talks to LETSFG_WORKER_URL.
 */
app.get('/api/config', async (_req, res) => {
    const workerUrl = String(process.env.LETSFG_WORKER_URL || '').trim().replace(/\/$/, '');
    const disabled = /^(1|true|yes|on)$/i.test(String(process.env.LETSFG_DISABLED || ''));
    const onVercel = Boolean(process.env.VERCEL);
    const hasWorker = Boolean(workerUrl);
    let workerOnline = !onVercel || !hasWorker;

    if (hasWorker && onVercel) {
        try {
            const healthUrl = `${workerUrl}/health`;
            const headers = /\.loca\.lt$/i.test(new URL(workerUrl).hostname)
                ? { 'Bypass-Tunnel-Reminder': 'true' }
                : {};
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 8000);
            const r = await fetch(healthUrl, { headers, signal: ac.signal });
            clearTimeout(timer);
            workerOnline = r.ok;
        } catch {
            workerOnline = false;
        }
    }

    const useProxy = onVercel && hasWorker && workerOnline;
    const multiAirline = !disabled && (!onVercel || (hasWorker && workerOnline));
    res.json({
        multiAirline,
        useProxy,
        workerOnline: hasWorker ? workerOnline : null,
        letsfgWorkerUrl: useProxy ? null : (workerUrl || null),
        frontierOnly: onVercel && !hasWorker,
        workerConfigured: hasWorker,
        host: onVercel ? 'vercel' : 'local',
    });
});

if (process.env.VERCEL && process.env.LETSFG_WORKER_URL) {
    app.get('/api/compare-airlines', proxyCompareAirlines);
    app.get('/api/compare-airlines/day', proxyCompareAirlinesDay);
} else if (!process.env.VERCEL) {
    registerCompareAirlinesRoutes(app, { multiAirline, maxDays: MAX_DAYS });
}

app.get('/api/frontier-airports', (req, res) => {
    try {
        const model = frontierRoutesModel();
        res.json({
            airports: model.listAirports(),
            stats: model.airportStats(),
        });
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Failed to load Frontier airport list' });
    }
});

function parseNumberQuery(value) {
    if (value == null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function parseBoolQuery(value, fallback = false) {
    if (value == null) return fallback;
    if (typeof value === 'boolean') return value;
    return /^(1|true|yes|on)$/i.test(String(value));
}

app.get('/api/gowild', (req, res) => {
    try {
        const filters = {
            origin: req.query.origin ? String(req.query.origin).toUpperCase() : undefined,
            destination: req.query.destination ? String(req.query.destination).toUpperCase() : undefined,
            minDate: req.query.minDate ? normalizeIsoDate(req.query.minDate) : undefined,
            maxDate: req.query.maxDate ? normalizeIsoDate(req.query.maxDate) : undefined,
            maxPrice: parseNumberQuery(req.query.maxPrice),
            minPrice: parseNumberQuery(req.query.minPrice),
            nonstopOnly: parseBoolQuery(req.query.nonstopOnly, false),
            gowildOnly: parseBoolQuery(req.query.gowildOnly, true),
            sort: req.query.sort,
            limit: parseNumberQuery(req.query.limit),
            offset: parseNumberQuery(req.query.offset),
        };

        const flights = store.searchFlights(filters);
        res.json({
            flights,
            stats: store.getStats(),
            filters,
            mode: gowildCrawlerEnabled ? 'on-demand + background crawler' : 'on-demand',
            cache: { ttlMs: cache.ttlMs, emptyTtlMs: cache.emptyTtlMs },
            crawler: gowildCrawlerEnabled ? crawler.getStatus() : { enabled: false },
        });
    } catch (err) {
        console.error('gowild query failed:', err);
        res.status(500).json({ error: err.message || 'gowild query failed' });
    }
});

app.get('/api/gowild/status', (req, res) => {
    res.json({
        mode: gowildCrawlerEnabled ? 'on-demand + background crawler' : 'on-demand',
        cache: {
            ttlMs: cache.ttlMs,
            emptyTtlMs: cache.emptyTtlMs,
        },
        stats: store.getStats(),
        crawler: gowildCrawlerEnabled ? crawler.getStatus() : { enabled: false },
    });
});

app.post('/api/gowild/sweep', async (req, res) => {
    if (!gowildCrawlerEnabled) {
        return res.status(409).json({
            error: 'Background crawler is disabled. Start the server with GOWILD_CRAWLER=on or run `npm run crawl:once` to bulk-warm the cache.',
        });
    }
    try {
        const processed = await crawler.drainOnce();
        res.json({ ok: true, processed, stats: store.getStats(), crawler: crawler.getStatus() });
    } catch (err) {
        res.status(500).json({ error: err.message || 'sweep failed' });
    }
});

app.get('/api/routes', (req, res) => {
    const raw = req.query.origin || 'DEN';
    const origin = String(raw).trim().toUpperCase();

    try {
        const payload = frontierRoutesModel().getRoutesPayload(origin);
        if (!payload) {
            return res.status(404).json({
                error: `Frontier city-pair list does not include ${origin}. Pick another hub.`,
                code: origin,
            });
        }
        res.json(payload);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Failed to build route map payload' });
    }
});

module.exports = app;

function startLocalServer() {
    const server = app.listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`);
        console.log(`GoWild SQLite store: ${store.dbPath}`);
        console.log(
            `GoWild cache mode: on-demand (TTL=${Math.round(cache.ttlMs / 60000)}min, empty-TTL=${Math.round(
                cache.emptyTtlMs / 60000
            )}min). Searches fill the library automatically.`
        );
        if (process.env.LETSFG_DISABLED === '1') {
            console.log('LetsFG multi-airline: disabled (LETSFG_DISABLED=1)');
        } else {
            console.log('LetsFG multi-airline: enabled (local subprocess)');
        }
        if (gowildCrawlerEnabled) {
            const cfg = crawler.getStatus().config;
            console.log(
                `GoWild background crawler ENABLED (origins=${cfg.origins.join(',')}, window=${cfg.dateWindowDays}d, delay=${cfg.requestDelayMs}ms, refresh=${Math.round(
                    cfg.refreshIntervalMs / 60000
                )}min)`
            );
            crawler.start();
        }
    });

    async function shutdown() {
        try { await crawler.stop(); } catch { /* ignore */ }
        try { store.close(); } catch { /* ignore */ }
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 4000).unref();
    }

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

/* Vercel loads server.js as a serverless handler; locally we bind a port. */
if (!process.env.VERCEL) {
    startLocalServer();
}
