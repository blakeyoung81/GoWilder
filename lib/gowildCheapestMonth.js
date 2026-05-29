'use strict';

/**
 * "Cheapest month" service: for a given (origin, destination) pair, sweep the
 * next N days, returning the cheapest itinerary per day plus aggregates the UI
 * needs for a calendar heatmap and a sortable list.
 *
 * Reuses the existing SQLite-backed `gowildCache.getOrFetch()` so:
 *   - Dates we already have inside TTL are served instantly from SQLite.
 *   - Dates we are missing get scraped live, persisted, and returned.
 *
 * Concurrency is bounded so a single user request can never spam Frontier.
 */

const DEFAULT_DAYS = 30;
const DEFAULT_START_OFFSET = 1; // start tomorrow by default
const MAX_DAYS = 60;
const DEFAULT_CONCURRENCY = 3;
const MAX_CONCURRENCY = 6;

function toLocalISODate(date) {
    const d = new Date(date);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function parseLocalISODate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
}

function dayOfWeek(iso) {
    return parseLocalISODate(iso).toLocaleDateString('en-US', { weekday: 'short' });
}

function buildDateWindow(days, startOffset) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const out = [];
    for (let i = startOffset; i < startOffset + days; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() + i);
        out.push(toLocalISODate(d));
    }
    return out;
}

function buildDateRange(startIso, endIso) {
    const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(startIso || '').trim());
    const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(endIso || '').trim());
    if (!m1 || !m2) return null;
    const start = new Date(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
    const end = new Date(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    if (end < start) return null;
    const out = [];
    const cur = new Date(start);
    while (cur <= end) {
        out.push(toLocalISODate(cur));
        cur.setDate(cur.getDate() + 1);
    }
    return out;
}

function pickCheapest(flights, { goWildOnly = false } = {}) {
    if (!flights || !flights.length) return null;
    let best = null;
    for (const f of flights) {
        if (goWildOnly && !f.goWildBookable) continue;
        if (!Number.isFinite(Number(f.price)) || Number(f.price) <= 0) continue;
        if (!best || Number(f.price) < Number(best.price)) best = f;
    }
    return best;
}

/**
 * Throttled parallel map: runs `iter(item)` for each item in `items` with at
 * most `concurrency` in flight. Returns results in input order. Errors per
 * item are captured rather than propagated so one bad date does not abort the
 * whole month.
 */
async function pmap(items, concurrency, iter) {
    const out = new Array(items.length);
    let cursor = 0;
    const workers = new Array(Math.max(1, Math.min(concurrency, items.length))).fill(0).map(async () => {
        while (true) {
            const i = cursor++;
            if (i >= items.length) return;
            try {
                out[i] = await iter(items[i], i);
            } catch (err) {
                out[i] = { __error: err };
            }
        }
    });
    await Promise.all(workers);
    return out;
}

function createCheapestMonthService(cache) {
    if (!cache || typeof cache.getOrFetch !== 'function') {
        throw new Error('createCheapestMonthService requires a cache with getOrFetch()');
    }

    /**
     * @param {object} args
     * @param {string} args.origin
     * @param {string} args.destination
     * @param {number} [args.days=30]
     * @param {number} [args.startOffsetDays=1]
     * @param {boolean} [args.goWildOnly=false]
     * @param {number} [args.concurrency=3]
     * @param {boolean} [args.force=false] — bypass cache for every date
     * @param {(progress: {done:number,total:number,iso:string,source:string,price:number|null}) => void} [args.onProgress]
     */
    async function findCheapestMonth({
        origin,
        destination,
        days = DEFAULT_DAYS,
        startOffsetDays = DEFAULT_START_OFFSET,
        startDate = null,
        endDate = null,
        goWildOnly = false,
        concurrency = DEFAULT_CONCURRENCY,
        force = false,
        onProgress = null,
    }) {
        const con = Math.max(1, Math.min(MAX_CONCURRENCY, Number(concurrency) || DEFAULT_CONCURRENCY));

        let dates;
        if (startDate && endDate) {
            const range = buildDateRange(startDate, endDate);
            if (!range) {
                const e = new Error('Invalid startDate/endDate — use YYYY-MM-DD with start <= end');
                e.code = 'BAD_RANGE';
                throw e;
            }
            if (range.length > MAX_DAYS) {
                dates = range.slice(0, MAX_DAYS);
            } else {
                dates = range;
            }
        } else {
            const dayCount = Math.max(1, Math.min(MAX_DAYS, Number(days) || DEFAULT_DAYS));
            const offset = Math.max(0, Math.min(180, Number(startOffsetDays) || DEFAULT_START_OFFSET));
            dates = buildDateWindow(dayCount, offset);
        }

        let progressDone = 0;
        const results = await pmap(dates, con, async iso => {
            try {
                const r = await cache.getOrFetch({ origin, destination, isoDate: iso, force });
                const allFlights = Array.isArray(r.flights) ? r.flights : [];

                /**
                 * Return every itinerary Frontier surfaced — the UI builds
                 * stacked cards per day, not just one "cheapest" tile. We
                 * still expose `cheapest` for back-compat with older code
                 * paths (and the summary/heatmap).
                 */
                const visible = goWildOnly
                    ? allFlights.filter(f => f.goWildBookable)
                    : allFlights;
                const mapped = visible.map(f => {
                    let price = f.price;
                    let isGoWild = f.isGoWild;
                    if (f.carrier === 'F9') {
                        if (goWildOnly) {
                            price = f.goWildFare ?? f.price;
                            isGoWild = true;
                        } else {
                            price = f.standardFare ?? f.price;
                            isGoWild = false;
                        }
                    }
                    return { ...f, price: Number(price), isGoWild };
                });
                const sorted = mapped
                    .filter(f => Number.isFinite(Number(f.price)) && Number(f.price) > 0)
                    .sort((a, b) => Number(a.price) - Number(b.price));
                const cheapest = sorted.length ? sorted[0] : null;

                const row = {
                    date: iso,
                    dayOfWeek: dayOfWeek(iso),
                    source: r.source,
                    flightCount: allFlights.length,
                    flights: sorted,
                    cheapest,
                    lowestStandard: r.meta?.lowestStandard ?? null,
                    lowestGoWild: r.meta?.lowestGoWild ?? null,
                    lowestDiscountDen: r.meta?.lowestDiscountDen ?? null,
                };
                progressDone += 1;
                if (onProgress) {
                    onProgress({
                        done: progressDone,
                        total: dates.length,
                        iso,
                        source: r.source,
                        price: cheapest ? cheapest.price : null,
                    });
                }
                return row;
            } catch (err) {
                progressDone += 1;
                if (onProgress) {
                    onProgress({
                        done: progressDone,
                        total: dates.length,
                        iso,
                        source: 'error',
                        price: null,
                        error: err.message || String(err),
                    });
                }
                return {
                    date: iso,
                    dayOfWeek: dayOfWeek(iso),
                    source: 'error',
                    flightCount: 0,
                    flights: [],
                    cheapest: null,
                    error: err.message || String(err),
                };
            }
        });

        /**
         * Annotate empty days with a `reason`. Group by day-of-week within
         * the window: if every other same-DOW day is also empty (and we have
         * ≥2 samples), the origin almost certainly has no scheduled service
         * on that weekday — flag as "scheduleGap". Otherwise flag as
         * "possiblyMissed" so the UI can suggest a Refresh.
         */
        const byDow = new Map(); // dowIndex -> { total, empty, errored }
        for (const r of results) {
            const dow = parseLocalISODate(r.date).getDay();
            const slot = byDow.get(dow) || { total: 0, empty: 0, errored: 0 };
            slot.total += 1;
            if (r.source === 'error') slot.errored += 1;
            else if (!r.cheapest) slot.empty += 1;
            byDow.set(dow, slot);
        }
        for (const r of results) {
            if (r.cheapest || r.source === 'error') continue;
            const dow = parseLocalISODate(r.date).getDay();
            const slot = byDow.get(dow);
            const otherSamples = slot.total - 1;
            const otherEmpties = slot.empty - 1;
            if (otherSamples >= 1 && otherEmpties === otherSamples) {
                r.reason = 'scheduleGap';
                r.reasonDetail = 'No Frontier service this day of week from your origin';
            } else if (otherSamples >= 1 && otherEmpties < otherSamples) {
                r.reason = 'possiblyMissed';
                r.reasonDetail = `${otherSamples - otherEmpties} of ${otherSamples} same-weekday samples had flights — Frontier may have returned an empty response for this date`;
            } else {
                r.reason = 'unknown';
            }
        }

        const priced = results.filter(r => r.cheapest && Number.isFinite(Number(r.cheapest.price)));
        const prices = priced.map(r => Number(r.cheapest.price));

        const stats = {
            totalDays: results.length,
            daysWithFlights: priced.length,
            daysEmpty: results.filter(r => !r.cheapest && r.source !== 'error').length,
            daysErrored: results.filter(r => r.source === 'error').length,
            lowest: prices.length ? Math.min(...prices) : null,
            highest: prices.length ? Math.max(...prices) : null,
            average: prices.length ? Math.round((prices.reduce((s, p) => s + p, 0) / prices.length) * 100) / 100 : null,
            lowestGoWild: (() => {
                const gw = priced.filter(r => r.cheapest.goWildBookable).map(r => Number(r.cheapest.price));
                return gw.length ? Math.min(...gw) : null;
            })(),
        };

        const cheapestDate = priced.length
            ? priced.reduce((min, r) => (Number(r.cheapest.price) < Number(min.cheapest.price) ? r : min))
            : null;

        return {
            origin,
            destination,
            window: {
                startDate: dates[0],
                endDate: dates[dates.length - 1],
                days: dates.length,
            },
            days: results,
            stats,
            cheapestDate: cheapestDate ? cheapestDate.date : null,
        };
    }

    return { findCheapestMonth };
}

module.exports = {
    createCheapestMonthService,
    buildDateWindow,
    buildDateRange,
    pickCheapest,
    MAX_DAYS,
    MAX_CONCURRENCY,
};
