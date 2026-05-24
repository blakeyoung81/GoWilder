'use strict';

/**
 * Background GoWild! crawler.
 *
 *   - Generates the (origin, destination, depart_date) work set from the
 *     Frontier route graph + a configurable date window.
 *   - Enqueues those tuples into the SQLite store.
 *   - Drains the queue at a polite rate, scraping fares via
 *     `fetchFrontierFares` (HTTP-only, no browser, no login).
 *   - Periodically re-runs to refresh stale rows (`refreshIntervalMs`) and
 *     advance the rolling date window.
 *
 * Default scope is intentionally small (DEN outbound, 60-day window, ~5400
 * scrapes) so the first sweep completes in roughly 90 minutes. Override via
 * env vars before relying on it for serious traffic.
 */

const { getFrontierRouteModel } = require('../frontierRoutes');
const { fetchFrontierFares, FrontierError } = require('./frontierFaresHttp');

function toLocalISODate(date) {
    const d = new Date(date);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function parseList(value, fallback) {
    if (!value) return fallback;
    return String(value)
        .split(',')
        .map(s => s.trim().toUpperCase())
        .filter(s => /^[A-Z]{3}$/.test(s));
}

function defaultConfig() {
    const reqDelayMs = Number(process.env.GOWILD_REQUEST_DELAY_MS);
    const stallMs = Number(process.env.GOWILD_LOOP_PAUSE_MS);
    const dateWindowDays = Number(process.env.GOWILD_DATE_WINDOW_DAYS);
    const refreshIntervalMs = Number(process.env.GOWILD_REFRESH_MS);
    const sweepBatch = Number(process.env.GOWILD_SWEEP_BATCH);

    return {
        origins: parseList(process.env.GOWILD_ORIGINS, ['DEN']),
        /** Empty = use full Frontier outbound graph from each origin. */
        destinationFilter: parseList(process.env.GOWILD_DESTINATIONS, []),
        startOffsetDays: Number(process.env.GOWILD_START_OFFSET_DAYS) || 1,
        dateWindowDays: Number.isFinite(dateWindowDays) && dateWindowDays > 0 ? dateWindowDays : 60,
        requestDelayMs: Number.isFinite(reqDelayMs) && reqDelayMs >= 0 ? reqDelayMs : 1200,
        loopPauseMs: Number.isFinite(stallMs) && stallMs >= 0 ? stallMs : 30_000,
        refreshIntervalMs:
            Number.isFinite(refreshIntervalMs) && refreshIntervalMs > 0
                ? refreshIntervalMs
                : 6 * 60 * 60 * 1000,
        sweepBatch: Number.isFinite(sweepBatch) && sweepBatch > 0 ? sweepBatch : 50,
        /** If true, perform a single full sweep then exit (used for tests / cron). */
        oneShot: /^(1|true|yes)$/i.test(String(process.env.GOWILD_ONE_SHOT || '')),
        verbose: !/^(0|false|no)$/i.test(String(process.env.GOWILD_VERBOSE || 'true')),
    };
}

function expandRoutes(config) {
    const model = getFrontierRouteModel();
    const filter = new Set(config.destinationFilter || []);
    const tuples = [];

    for (const origin of config.origins) {
        const payload = model.getRoutesPayload(origin);
        if (!payload) continue;
        const dests = payload.outbound
            .map(a => a.code)
            .filter(code => (filter.size ? filter.has(code) : true));
        for (const destination of dests) {
            if (destination === origin) continue;
            tuples.push({ origin, destination });
        }
    }
    return tuples;
}

function expandDates(config) {
    const out = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let i = config.startOffsetDays; i < config.startOffsetDays + config.dateWindowDays; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() + i);
        out.push(toLocalISODate(d));
    }
    return out;
}

function buildWorkSet(config) {
    const routes = expandRoutes(config);
    const dates = expandDates(config);
    const out = [];
    for (const r of routes) {
        for (const departDate of dates) {
            out.push({ origin: r.origin, destination: r.destination, departDate });
        }
    }
    return out;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function createGoWildCrawler(store, overrides = {}) {
    const config = { ...defaultConfig(), ...overrides };
    let running = false;
    let stopped = false;
    let activeLoop = null;
    const status = {
        startedAt: null,
        lastSweepAt: null,
        lastBatchSize: 0,
        scrapedTotal: 0,
        errorTotal: 0,
        lastError: null,
        config,
    };

    function log(...args) {
        if (config.verbose) console.log('[gowild-crawler]', ...args);
    }

    function planQueue() {
        const tuples = buildWorkSet(config);
        store.enqueueRoutes(tuples);
        return tuples.length;
    }

    async function scrapeOne(route) {
        try {
            const result = await fetchFrontierFares(
                { origin: route.origin, destination: route.destination, isoDate: route.depart_date },
                { bypassCache: true, cacheTtlMs: 0 }
            );
            store.upsertScrape({
                origin: route.origin,
                destination: route.destination,
                departDate: route.depart_date,
                flights: result.flights,
                status: result.flights.length ? 'ok' : result.source || 'empty',
            });
            status.scrapedTotal += 1;
        } catch (err) {
            status.errorTotal += 1;
            status.lastError = `${err.code || 'ERR'}: ${err.message}`;
            store.upsertScrape({
                origin: route.origin,
                destination: route.destination,
                departDate: route.depart_date,
                flights: [],
                status: err instanceof FrontierError ? err.code || 'error' : 'error',
                error: err.message,
            });
            log('scrape failed', route.origin, route.destination, route.depart_date, status.lastError);
        }
    }

    async function drainOnce() {
        const queued = planQueue();
        log(`queue planned: ${queued} tuples (origins=${config.origins.join(',')}, window=${config.dateWindowDays}d)`);

        let processedThisSweep = 0;
        while (!stopped) {
            const batch = store.nextRoutesDue(config.sweepBatch, config.refreshIntervalMs);
            if (!batch.length) break;
            status.lastBatchSize = batch.length;
            for (const route of batch) {
                if (stopped) return processedThisSweep;
                await scrapeOne(route);
                processedThisSweep += 1;
                if (config.requestDelayMs > 0) await sleep(config.requestDelayMs);
            }
        }
        status.lastSweepAt = Date.now();
        log(`sweep complete — processed ${processedThisSweep} routes this pass`);
        return processedThisSweep;
    }

    async function loop() {
        running = true;
        status.startedAt = Date.now();
        try {
            while (!stopped) {
                await drainOnce();
                if (stopped || config.oneShot) break;
                await sleep(config.loopPauseMs);
            }
        } finally {
            running = false;
        }
    }

    function start() {
        if (running) return;
        stopped = false;
        activeLoop = loop().catch(err => {
            status.lastError = err.message;
            running = false;
            log('crawler loop crashed:', err.message);
        });
    }

    async function stop() {
        stopped = true;
        if (activeLoop) {
            try { await activeLoop; } catch { /* swallow */ }
        }
    }

    function getStatus() {
        return {
            running,
            stopped,
            startedAt: status.startedAt,
            lastSweepAt: status.lastSweepAt,
            lastBatchSize: status.lastBatchSize,
            scrapedTotal: status.scrapedTotal,
            errorTotal: status.errorTotal,
            lastError: status.lastError,
            config: status.config,
        };
    }

    return { start, stop, getStatus, drainOnce, planQueue };
}

module.exports = {
    createGoWildCrawler,
    buildWorkSet,
    defaultConfig,
};
