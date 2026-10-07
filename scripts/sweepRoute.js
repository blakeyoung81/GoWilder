#!/usr/bin/env node
/**
 * Fill the GoWild SQLite cache for one or more routes over a date range,
 * without the web server. Waits out Frontier rate limits.
 * Add --force to re-scrape instead of using cached results (e.g. after signing in).
 *   FRONTIER_PROXIES=direct,socks5h://127.0.0.1:1080 node scripts/sweepRoute.js XNA MIA,FLL 2026-11-01 2026-11-30
 */
const { openStore } = require('../lib/gowildStore');
const { createGoWildCache } = require('../lib/gowildCache');

const force = process.argv.includes('--force');
const [origin, dests, start, end] = process.argv.slice(2).filter(a => a !== '--force');
const cache = createGoWildCache(openStore());
const sleep = ms => new Promise(r => setTimeout(r, ms));

function* days(a, b) {
    for (let d = new Date(a + 'T12:00:00Z'); d <= new Date(b + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
        yield d.toISOString().slice(0, 10);
    }
}

(async () => {
    for (const destination of dests.split(',')) {
        for (const isoDate of days(start, end)) {
            for (;;) {
                try {
                    const { flights } = await cache.getOrFetch({ origin, destination, isoDate, force });
                    const best = flights.reduce((m, f) => Math.min(m, f.standardFare ?? f.price ?? Infinity), Infinity);
                    const gw = flights.reduce((m, f) => Math.min(m, f.goWildFare ?? Infinity), Infinity);
                    console.log(destination, isoDate, flights.length ? `std ${best} gw ${gw === Infinity ? '-' : gw}` : 'none');
                    break;
                } catch (err) {
                    if (err.code === 'RATE_LIMITED') {
                        console.log(destination, isoDate, `rate limited, waiting ${err.retryAfterSec}s`);
                        await sleep(Math.max(30, err.retryAfterSec || 60) * 1000);
                        continue;
                    }
                    console.log(destination, isoDate, 'error', err.code || err.message);
                    break;
                }
            }
        }
    }
    console.log('DONE');
})();
