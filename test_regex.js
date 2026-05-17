const axios = require('axios');

async function test() {
    const url = 'https://booking.flyfrontier.com/Flight/InternalSelect?o1=DEN&d1=LAS&dd1=May%2018,%202026&ADT=1&mon=true&promo=';
    const res = await axios.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }});
    const html = res.data;
    const scriptMatch = html.match(/<script.*?type="text\/javascript".*?>([\s\S]*?)<\/script>/gi);
    if (!scriptMatch) {
        console.log("No scripts matched");
        return;
    }
    let found = false;
    for (const scriptTag of scriptMatch) {
        if (scriptTag.includes('journeys')) {
            console.log("Found journeys script!");
            let content = scriptTag;
            const start = content.indexOf('{');
            const end = content.lastIndexOf('}') + 1;
            const jsonStr = content.substring(start, end);
            try {
                const data = JSON.parse(jsonStr);
                console.log("Success parsing JSON! Journeys:", data.journeys.length);
                found = true;
            } catch (e) {
                console.log("Failed parsing json", e.message);
            }
        }
    }
    if (!found) console.log("Journeys script not found");
}
test();
