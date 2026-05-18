'use strict';

/**
 * Debug helper: dump the raw FlightData payload Frontier server-renders into
 * /Flight/InternalSelect. Run with:
 *   node scripts/dumpFlightData.js DEN LAS 2026-06-15
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');
const { bookingUrl, _internal } = require('../lib/frontierFaresHttp');
const { CookieStore, decodeHtmlEntities } = _internal;

const UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';

function request(url, cookieStore, referer) {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        const headers = {
            'User-Agent': UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'Accept-Encoding': 'gzip, deflate, br',
            Host: u.hostname,
        };
        if (referer) headers.Referer = referer;
        const cookieHeader = cookieStore.headerFor(u.hostname);
        if (cookieHeader) headers.Cookie = cookieHeader;

        const req = https.request(
            { method: 'GET', hostname: u.hostname, port: 443, path: `${u.pathname}${u.search}`, headers },
            res => {
                cookieStore.storeFromResponse(res.headers, u.hostname);
                if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                    res.resume();
                    const next = new URL(res.headers.location, url).toString();
                    return resolve(request(next, cookieStore, referer));
                }
                const chunks = [];
                res.on('data', c => chunks.push(c));
                res.on('end', () => {
                    const buf = Buffer.concat(chunks);
                    const enc = (res.headers['content-encoding'] || '').toLowerCase();
                    let body = buf;
                    if (enc === 'gzip') body = zlib.gunzipSync(buf);
                    else if (enc === 'deflate') body = zlib.inflateSync(buf);
                    else if (enc === 'br') body = zlib.brotliDecompressSync(buf);
                    resolve({ status: res.statusCode, body: body.toString('utf8') });
                });
            }
        );
        req.on('error', reject);
        req.end();
    });
}

(async () => {
    const [origin = 'DEN', destination = 'LAS', date = '2026-06-15', outFile] = process.argv.slice(2);
    const url = bookingUrl(origin, destination, date);
    if (!url) {
        console.error('Invalid args');
        process.exit(1);
    }

    const store = new CookieStore();
    await request('https://www.flyfrontier.com/?mobile=true', store, 'https://www.google.com/');
    const { status, body } = await request(url, store, 'https://www.flyfrontier.com/');

    const m = body.match(/FlightData\s*=\s*(['"`])([\s\S]*?)\1\s*;/);
    if (!m) {
        console.error('No FlightData blob (status=' + status + ', body bytes=' + body.length + ')');
        process.exit(2);
    }

    const payload = JSON.parse(decodeHtmlEntities(m[2]));
    const journey = payload.journeys?.[0];
    const flight = journey?.flights?.[0];

    const summary = {
        topKeys: Object.keys(payload),
        meta: {
            lowestStandardAmount: payload.lowestStandardAmount,
            lowestGWAmount: payload.lowestGWAmount,
            lowestDDAmount: payload.lowestDDAmount,
            journeys: payload.journeys?.length,
        },
        journeyKeys: journey ? Object.keys(journey) : null,
        flightKeys: flight ? Object.keys(flight) : null,
        legKeys: flight?.legs?.[0] ? Object.keys(flight.legs[0]) : null,
        firstFlight: flight,
    };
    console.log(JSON.stringify(summary, null, 2));

    if (outFile) {
        fs.writeFileSync(path.resolve(outFile), JSON.stringify(payload, null, 2));
        console.error('wrote', outFile);
    }
})().catch(e => {
    console.error(e);
    process.exit(1);
});
