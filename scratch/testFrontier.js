const { _internal } = require('../lib/frontierFaresHttp');
const { extractFlightDataBlock, extractInlineJourneysObject, decodeHtmlEntities } = _internal;
const https = require('https');

(async () => {
    const url = 'https://booking.flyfrontier.com/Flight/InternalSelect?o1=DEN&d1=LAS&dd1=June+1%2C+2026&ADT=1&mon=true&promo=&ftype=STD';
    https.get(url, (res) => {
        let data = '';
        res.on('data', d => data += d);
        res.on('end', () => {
            const block = extractFlightDataBlock(data);
            if (block) {
                const payload = extractInlineJourneysObject(block);
                if (payload && payload.journeys && payload.journeys[0]) {
                    const flight = payload.journeys[0].flights[0];
                    console.log('Raw Flight GoWild fields:');
                    console.log('goWildFare:', flight.goWildFare);
                    console.log('isGoWildFareEnabled:', flight.isGoWildFareEnabled);
                    console.log('goWildFareSeatsRemaining:', flight.goWildFareSeatsRemaining);
                }
            } else {
                console.log('No block found');
            }
        });
    });
})();
