'use strict';

/**
 * Multi-airline service: orchestrates LetsFG scrapes across a date range with
 * a SQLite cache layer in front, in-flight dedup, bounded concurrency, and a
 * progress callback so the API/UI can stream results day-by-day.
 *
 * Why this lives separate from `gowildCheapestMonth`:
 *   - Frontier's HTTP scrape is fast (1-3s/date) and we already have full
 *     coverage there. LetsFG is slow (30s-3min/date) and ships an entirely
 *     different shape on the wire.
 *   - Frontier and LetsFG results are surfaced *together* on the UI, but the
 *     calling code is interested in driving them independently:
 *       * Frontier first, instantly.
 *       * LetsFG progressively, with the option to cancel mid-stream.
 *
 * Concurrency defaults to 1 because LetsFG itself fans out to 200+ browser
 * processes per call -- running multiple `letsfg search` subprocesses in
 * parallel is a great way to OOM the laptop.
 */

const { searchOneDay } = require('./letsfgClient');

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const EMPTY_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_CONCURRENCY = 1;
const MAX_CONCURRENCY = 3;

function readNumberEnv(name, fallback) {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v > 0 ? v : fallback;
}

function cleanIata(input) {
    return String(input || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .slice(0, 3);
}

function createMultiAirlineService(store, opts = {}) {
    if (!store || !store.multi) {
        throw new Error('createMultiAirlineService requires a store with .multi');
    }

    const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
        ? opts.ttlMs
        : readNumberEnv('LETSFG_CACHE_TTL_MS', DEFAULT_TTL_MS);
    const emptyTtlMs = Number.isFinite(opts.emptyTtlMs) && opts.emptyTtlMs > 0
        ? opts.emptyTtlMs
        : readNumberEnv('LETSFG_CACHE_EMPTY_TTL_MS', EMPTY_TTL_MS);

    /** In-flight de-dup: identical (origin, destination, date) gets one call. */
    const inflight = new Map();

    function freshness(meta, hasFlights) {
        if (!meta || !meta.lastScrapedAt) return null;
        const age = Date.now() - meta.lastScrapedAt;
        const limit = hasFlights ? ttlMs : emptyTtlMs;
        return age < limit ? age : null;
    }

    /**
     * Resolve a single (origin, destination, isoDate) tuple — from cache when
     * fresh, otherwise via LetsFG, persisting the result.
     */
    async function getOrFetch({ origin, destination, isoDate, force = false, mode, signal }) {
        const o = cleanIata(origin);
        const d = cleanIata(destination);
        if (o.length !== 3 || d.length !== 3) {
            const err = new Error('origin and destination must be 3-letter IATA codes');
            err.code = 'BAD_IATA';
            throw err;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || '').trim())) {
            const err = new Error('isoDate must be YYYY-MM-DD');
            err.code = 'BAD_DATE';
            throw err;
        }

        const cachedFlights = store.multi.listFlights(o, d, isoDate);
        const meta = store.multi.getMeta(o, d, isoDate);
        if (!force) {
            const age = freshness(meta, cachedFlights.length > 0);
            if (age != null) {
                return {
                    origin: o,
                    destination: d,
                    isoDate,
                    flights: cachedFlights,
                    source: 'cache',
                    cacheAgeMs: age,
                    elapsedMs: 0,
                    error: meta.lastError || null,
                    lastStatus: meta.lastStatus,
                    lastScrapedAt: meta.lastScrapedAt,
                };
            }
        }

        const key = `${o}|${d}|${isoDate}`;
        if (inflight.has(key)) return inflight.get(key);

        const promise = (async () => {
            const started = Date.now();
            try {
                const res = await searchOneDay({
                    origin: o,
                    destination: d,
                    isoDate,
                    mode,
                    signal,
                });
                store.multi.upsertScrape({
                    origin: o,
                    destination: d,
                    departDate: isoDate,
                    flights: res.flights,
                    status: res.flights.length ? 'ok' : 'empty',
                    elapsedMs: res.elapsedMs,
                });
                return {
                    origin: o,
                    destination: d,
                    isoDate,
                    flights: res.flights,
                    source: 'live',
                    cacheAgeMs: 0,
                    elapsedMs: res.elapsedMs,
                    error: null,
                    lastStatus: res.flights.length ? 'ok' : 'empty',
                    lastScrapedAt: Date.now(),
                };
            } catch (err) {
                /* Persist the failure so we don't hammer LetsFG for a route
                   that just errored; emptyTtlMs gives a short backoff window
                   before we'll retry. */
                store.multi.upsertScrape({
                    origin: o,
                    destination: d,
                    departDate: isoDate,
                    flights: [],
                    status: err.code || 'error',
                    error: err.message || String(err),
                    elapsedMs: Date.now() - started,
                });
                throw err;
            } finally {
                inflight.delete(key);
            }
        })();

        inflight.set(key, promise);
        return promise;
    }

    /**
     * Sweep a range of dates, one at a time (LetsFG fans out internally).
     * Calls `onDay({ iso, flights, source, elapsedMs, error })` after each
     * day completes so the UI can render incrementally.
     */
    async function scanRange({
        origin,
        destination,
        dates,
        force = false,
        mode,
        concurrency = DEFAULT_CONCURRENCY,
        signal,
        onDay = null,
    }) {
        const o = cleanIata(origin);
        const d = cleanIata(destination);
        const con = Math.max(1, Math.min(MAX_CONCURRENCY, Number(concurrency) || DEFAULT_CONCURRENCY));

        const results = new Array(dates.length);
        let cursor = 0;
        let cancelled = false;

        const workers = new Array(Math.min(con, dates.length)).fill(0).map(async () => {
            while (true) {
                if (signal && signal.aborted) { cancelled = true; return; }
                const i = cursor++;
                if (i >= dates.length) return;
                const iso = dates[i];
                let row;
                try {
                    const r = await getOrFetch({ origin: o, destination: d, isoDate: iso, force, mode, signal });
                    row = {
                        date: iso,
                        flights: r.flights,
                        source: r.source,
                        elapsedMs: r.elapsedMs,
                        cacheAgeMs: r.cacheAgeMs,
                        error: null,
                    };
                } catch (err) {
                    row = {
                        date: iso,
                        flights: [],
                        source: 'error',
                        elapsedMs: 0,
                        cacheAgeMs: 0,
                        error: err.message || String(err),
                        errorCode: err.code || null,
                    };
                }
                results[i] = row;
                if (onDay) {
                    try { onDay(row, i, dates.length); } catch { /* swallow */ }
                }
            }
        });
        await Promise.all(workers);

        return { origin: o, destination: d, days: results, cancelled };
    }

    return { getOrFetch, scanRange, ttlMs, emptyTtlMs };
}

module.exports = {
    createMultiAirlineService,
    DEFAULT_TTL_MS,
    EMPTY_TTL_MS,
    DEFAULT_CONCURRENCY,
    MAX_CONCURRENCY,
};
