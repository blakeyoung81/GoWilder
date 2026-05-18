'use strict';

/**
 * Standalone crawler entry-point. Useful for cron / one-shot sweeps:
 *   GOWILD_ONE_SHOT=1 GOWILD_ORIGINS=DEN GOWILD_DATE_WINDOW_DAYS=30 node scripts/runCrawler.js
 *
 * Honors the same env vars as the in-server crawler (see `lib/gowildCrawler.js`).
 */

const { openStore } = require('../lib/gowildStore');
const { createGoWildCrawler } = require('../lib/gowildCrawler');

(async () => {
    const store = openStore();
    const crawler = createGoWildCrawler(store);

    const startStats = store.getStats();
    console.log(
        `[gowild-crawler] starting one-shot sweep (db=${store.dbPath}, baseline: ${startStats.routeTotal} routes, ${startStats.flightTotal} flights)`
    );

    const cfg = crawler.getStatus().config;
    console.log(
        `[gowild-crawler] config origins=${cfg.origins.join(',')} window=${cfg.dateWindowDays}d delay=${cfg.requestDelayMs}ms`
    );

    crawler.start();
    const interval = setInterval(() => {
        const s = crawler.getStatus();
        console.log(
            `[gowild-crawler] progress scrapes=${s.scrapedTotal} errors=${s.errorTotal} batch=${s.lastBatchSize} stats=${JSON.stringify(store.getStats())}`
        );
    }, 30_000);

    process.on('SIGINT', async () => {
        clearInterval(interval);
        await crawler.stop();
        store.close();
        process.exit(0);
    });

    /** Wait for the crawler loop to exit on its own (oneShot=true). */
    while (crawler.getStatus().running) {
        await new Promise(r => setTimeout(r, 1000));
    }
    clearInterval(interval);
    const final = store.getStats();
    console.log(
        `[gowild-crawler] done. flights=${final.flightTotal} routes=${final.routeTotal} gowild=${final.goWildTotal}`
    );
    store.close();
})().catch(err => {
    console.error(err);
    process.exit(1);
});
