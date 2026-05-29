const { openStore } = require('../lib/gowildStore');
const { createMultiAirlineService } = require('../lib/multiAirlineService');
const { createCheapestMonthService } = require('../lib/gowildCheapestMonth');

(async () => {
    const store = openStore();
    const multi = createMultiAirlineService(store);
    const cheapest = createCheapestMonthService(multi);

    try {
        const result = await cheapest.findCheapestMonth({
            origin: 'SLC',
            destination: 'XNA',
            days: 3,
            startOffsetDays: 1,
            goWildOnly: false
        });
        console.log(JSON.stringify(result, null, 2));
    } catch (e) {
        console.error(e);
    }
})();
