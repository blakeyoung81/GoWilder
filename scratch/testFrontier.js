const { _internal } = require('../lib/frontierFaresHttp');
const { extractFlightDataBlock, extractInlineJourneysObject, decodeHtmlEntities } = _internal;
const https = require('https');

(async () => {
    // Testing with a valid future date
    const url = 'https://booking.flyfrontier.com/Flight/InternalSelect?o1=DEN&d1=LAS&dd1=June+15%2C+2026&ADT=1&mon=true&promo=&ftype=STD';
    
    const options = {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36'
        }
    };

    https.get(url, options, (res) => {
        let data = '';
        res.on('data', d => data += d);
        res.on('end', () => {
            let payload = extractFlightDataBlock(data);
            if (!payload || !Array.isArray(payload.journeys)) {
                payload = extractInlineJourneysObject(data);
            }

            if (payload && payload.journeys && payload.journeys[0]) {
                const flight = payload.journeys[0].flights[0];
                console.log('Flight found!');
                console.log('Carrier/Flight #:', flight.carrierCode, flight.flightNumber);
                console.log('Raw Flight GoWild fields:');
                console.log('goWildFare:', flight.goWildFare);
                console.log('isGoWildFareEnabled:', flight.isGoWildFareEnabled);
                console.log('goWildFareSeatsRemaining:', flight.goWildFareSeatsRemaining);
            } else {
                console.log('No flight payload found in response HTML');
                if (data.includes('Access Denied') || res.statusCode === 403) {
                    console.log('Response returned 403 / Access Denied (Frontier Cloudflare block)');
                } else {
                    console.log('Status code:', res.statusCode);
                    console.log('Response length:', data.length);
                }
            }
        });
    }).on('error', (e) => {
        console.error('Request error:', e);
    });
})();
