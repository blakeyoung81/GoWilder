'use strict';

/**
 * On-demand SQLite cache in front of the live Frontier HTTP client.
 *
 * Behavior:
 *   1. Look up the (origin, destination, isoDate) tuple in SQLite.
 *   2. If the route was scraped within `ttlMs`, hydrate the cached rows and
 *      return them — no network call to Frontier.
 *   3. Otherwise, scrape Frontier live via `fetchFrontierFares`, persist the
 *      result through the store (which records the route + every itinerary in a
 *      single transaction), and return it.
 *
 * The frontend never has to know which path served the response; the API
 * payload is identical, with a `meta.source` tag of `cache` vs `live` so
 * debugging is easy.
 *
 * In-flight de-dup: two concurrent requests for the same tuple share one
 * Frontier hit via the existing `pendingRequests` map inside
 * `frontierFaresHttp.js`, so we don't add a second layer of mutex here.
 */

const { fetchFrontierFares } = require('./frontierFaresHttp');

const DEFAULT_TTL_MS = process.env.VERCEL ? 7 * 24 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
const EMPTY_TTL_MS = process.env.VERCEL ? 7 * 24 * 60 * 60 * 1000 : 30 * 60 * 1000;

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

function summarize(flights) {
    const out = {
        lowestStandard: null,
        lowestGoWild: null,
        lowestDiscountDen: null,
    };
    for (const f of flights) {
        if (Number.isFinite(f.standardFare) && (out.lowestStandard == null || f.standardFare < out.lowestStandard)) {
            out.lowestStandard = f.standardFare;
        }
        if (Number.isFinite(f.discountDenFare) && (out.lowestDiscountDen == null || f.discountDenFare < out.lowestDiscountDen)) {
            out.lowestDiscountDen = f.discountDenFare;
        }
        if (f.goWildBookable && Number.isFinite(f.goWildFare) && (out.lowestGoWild == null || f.goWildFare < out.lowestGoWild)) {
            out.lowestGoWild = f.goWildFare;
        }
    }
    return out;
}

function createGoWildCache(store, opts = {}) {
    const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
        ? opts.ttlMs
        : readNumberEnv('GOWILD_CACHE_TTL_MS', DEFAULT_TTL_MS);
    const emptyTtlMs = Number.isFinite(opts.emptyTtlMs) && opts.emptyTtlMs > 0
        ? opts.emptyTtlMs
        : readNumberEnv('GOWILD_CACHE_EMPTY_TTL_MS', EMPTY_TTL_MS);

    function isFresh(meta, hasFlights) {
        if (!meta || !meta.lastScrapedAt) return false;
        // A failed scrape (SHORT_BODY, NETWORK, …) is not "no flights" —
        // never serve it from cache, or blocked days show up as empty.
        if (!hasFlights && meta.lastStatus && !/^(ok|noFlights|empty)$/.test(meta.lastStatus)) return false;
        const age = Date.now() - meta.lastScrapedAt;
        const limit = hasFlights ? ttlMs : emptyTtlMs;
        return age < limit;
    }

    async function getOrFetch({ origin, destination, isoDate, force = false }) {
        const o = cleanIata(origin);
        const d = cleanIata(destination);
        if (o.length !== 3 || d.length !== 3) {
            const err = new Error('Origin and destination must be 3-letter IATA codes');
            err.code = 'BAD_IATA';
            throw err;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || '').trim())) {
            const err = new Error('Invalid date — use YYYY-MM-DD');
            err.code = 'BAD_DATE';
            throw err;
        }

        const meta = store.getRouteMeta(o, d, isoDate);
        const cachedFlights = store.listFlights(o, d, isoDate);

        if (!force && meta && isFresh(meta, cachedFlights.length > 0)) {
            return {
                flights: cachedFlights,
                source: 'cache',
                meta: {
                    origin: o,
                    destination: d,
                    date: isoDate,
                    lastScrapedAt: meta.lastScrapedAt,
                    lastStatus: meta.lastStatus,
                    ...summarize(cachedFlights),
                },
            };
        }

        /**
         * Cache miss / stale. Bypass the HTTP client's own in-memory cache so
         * we don't double-cache, and let it manage in-flight de-dup so two
         * concurrent users only trigger one Frontier hit.
         */
        let live;
        try {
            live = await fetchFrontierFares(
                { origin: o, destination: d, isoDate },
                { bypassCache: true, cacheTtlMs: 0 }
            );
        } catch (err) {
            if (cachedFlights.length > 0 || (meta && /^(ok|noFlights|empty)$/.test(meta.lastStatus || ''))) {
                return {
                    flights: cachedFlights,
                    source: 'stale-cache',
                    meta: {
                        origin: o,
                        destination: d,
                        date: isoDate,
                        lastScrapedAt: meta ? meta.lastScrapedAt : null,
                        lastStatus: meta ? meta.lastStatus : 'ok',
                        ...summarize(cachedFlights),
                    },
                };
            }
            store.upsertScrape({
                origin: o,
                destination: d,
                departDate: isoDate,
                flights: [],
                status: err.code || 'error',
                error: err.message,
            });
            throw err;
        }

        store.upsertScrape({
            origin: o,
            destination: d,
            departDate: isoDate,
            flights: live.flights || [],
            status: live.flights && live.flights.length ? 'ok' : (live.source || 'empty'),
        });

        return {
            flights: live.flights || [],
            source: 'live',
            meta: {
                origin: o,
                destination: d,
                date: isoDate,
                ...(live.meta || {}),
                source: live.source,
            },
        };
    }

    return { getOrFetch, ttlMs, emptyTtlMs };
}

module.exports = { createGoWildCache };
