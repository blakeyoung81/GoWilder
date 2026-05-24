const { createGoWildCache } = require('../lib/gowildCache');
const { openStore } = require('../lib/gowildStore');
const { createCheapestMonthService } = require('../lib/gowildCheapestMonth');

async function run() {
    try {
        console.log("Opening store and cache...");
        const store = openStore();
        const cache = createGoWildCache(store);
        const cheapestMonth = createCheapestMonthService(cache);
        
        console.log("Running findCheapestMonth SLC -> XNA...");
        const result = await cheapestMonth.findCheapestMonth({
            origin: 'SLC',
            destination: 'XNA',
            startDate: '2026-07-01',
            endDate: '2026-07-29',
            concurrency: 3
        });
        
        console.log("Success! Window:", result.window);
        console.log("Total days with priced flights:", result.stats.daysWithFlights);
        console.log("Total days errored:", result.stats.daysErrored);
        if (result.days && result.days.length) {
            console.log("First day status:", result.days[0].date, "source:", result.days[0].source, "flights:", result.days[0].flightCount);
        }
    } catch (err) {
        console.error("Sweep failed:", err.message);
        if (err.stack) console.error(err.stack);
    }
}
run();
