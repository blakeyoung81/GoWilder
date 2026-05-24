const { fetchFrontierFares } = require('../lib/frontierFaresHttp');

async function run() {
    try {
        console.log("Calling fetchFrontierFares SLC -> XNA...");
        const result = await fetchFrontierFares({ origin: 'SLC', destination: 'XNA', isoDate: '2026-07-01' });
        console.log("Result source:", result.source);
        console.log("Result flights count:", result.flights.length);
    } catch (err) {
        console.error("Failed with error:", err.message);
        console.error("Error code:", err.code);
        if (err.stack) console.error(err.stack);
    }
}
run();
