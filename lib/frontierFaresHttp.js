'use strict';

/**
 * Direct-HTTP Frontier fare client (no browser automation, no third-party deps).
 *
 * Strategy:
 *   1. Warm up a session against `flyfrontier.com` to collect cookies.
 *   2. GET `/Flight/InternalSelect` on `booking.flyfrontier.com` with those cookies.
 *   3. Parse the inline `FlightData = '…';` blob that Frontier server-renders into
 *      the booking page. The string is HTML-entity encoded JSON; once decoded it
 *      yields the same itinerary list the production booking UI consumes — full
 *      standard / Discount Den / GoWild fares, durations, leg times, etc.
 *
 * Implemented with Node's built-in `https` module + `zlib` so it works in any
 * sandboxed Node runtime without pulling third-party network libraries.
 */

const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');

const FRONTIER_UA =
    process.env.FRONTIER_USER_AGENT ||
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';

const BASE_HEADERS = {
    'User-Agent': FRONTIER_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br',
    'Sec-Ch-Ua': '"Chromium";v="148", "Google Chrome";v="148", "Not/A)Brand";v="99"',
    'Sec-Ch-Ua-Mobile': '?0',
    'Sec-Ch-Ua-Platform': '"macOS"',
    'Upgrade-Insecure-Requests': '1',
    Connection: 'keep-alive',
};

class FrontierError extends Error {
    constructor(message, code = 'FRONTIER_ERROR') {
        super(message);
        this.name = 'FrontierError';
        this.code = code;
    }
}

class CookieStore {
    constructor() {
        this.byDomain = new Map();
    }
    /**
     * Parse a Set-Cookie header value into { name, value, domain, path, expires }.
     * Very small subset of RFC 6265 — good enough for what Frontier sets.
     */
    static parseSetCookie(line, requestHost) {
        const parts = line.split(';');
        const head = parts[0].trim();
        const eq = head.indexOf('=');
        if (eq <= 0) return null;
        const name = head.slice(0, eq).trim();
        const value = head.slice(eq + 1).trim();
        const cookie = { name, value, domain: requestHost, path: '/', expires: 0 };
        for (let i = 1; i < parts.length; i++) {
            const seg = parts[i].trim();
            const sEq = seg.indexOf('=');
            const k = (sEq < 0 ? seg : seg.slice(0, sEq)).toLowerCase();
            const v = sEq < 0 ? '' : seg.slice(sEq + 1).trim();
            if (k === 'domain' && v) cookie.domain = v.replace(/^\./, '');
            else if (k === 'path' && v) cookie.path = v;
            else if (k === 'expires' && v) {
                const t = Date.parse(v);
                if (!Number.isNaN(t)) cookie.expires = t;
            } else if (k === 'max-age' && v) {
                const n = Number(v);
                if (Number.isFinite(n)) cookie.expires = Date.now() + n * 1000;
            }
        }
        return cookie;
    }
    storeFromResponse(resHeaders, requestHost) {
        const raw = resHeaders['set-cookie'];
        if (!raw) return;
        for (const line of raw) {
            const c = CookieStore.parseSetCookie(line, requestHost);
            if (!c) continue;
            const bucket = this.byDomain.get(c.domain) || new Map();
            if (c.expires && c.expires < Date.now()) {
                bucket.delete(c.name);
            } else {
                bucket.set(c.name, c);
            }
            this.byDomain.set(c.domain, bucket);
        }
    }
    headerFor(host) {
        const now = Date.now();
        const out = [];
        for (const [domain, bucket] of this.byDomain.entries()) {
            if (!domainMatches(host, domain)) continue;
            for (const cookie of bucket.values()) {
                if (cookie.expires && cookie.expires < now) continue;
                out.push(`${cookie.name}=${cookie.value}`);
            }
        }
        return out.join('; ');
    }
}

function domainMatches(host, cookieDomain) {
    if (host === cookieDomain) return true;
    return host.endsWith(`.${cookieDomain}`);
}

function decodeBody(buf, headers) {
    const enc = String(headers['content-encoding'] || '').toLowerCase();
    if (enc === 'gzip') return zlib.gunzipSync(buf).toString('utf8');
    if (enc === 'deflate') return zlib.inflateSync(buf).toString('utf8');
    if (enc === 'br') return zlib.brotliDecompressSync(buf).toString('utf8');
    return buf.toString('utf8');
}

function request(url, { headers = {}, cookieStore, referer, timeoutMs = 30_000, redirectsLeft = 5 } = {}) {
    return new Promise((resolve, reject) => {
        let finished = false;
        const finish = (err, value) => {
            if (finished) return;
            finished = true;
            err ? reject(err) : resolve(value);
        };

        const u = new URL(url);
        const cookieHeader = cookieStore ? cookieStore.headerFor(u.hostname) : '';

        const reqHeaders = {
            ...BASE_HEADERS,
            Host: u.hostname,
            ...headers,
        };
        if (cookieHeader) reqHeaders.Cookie = cookieHeader;
        if (referer) reqHeaders.Referer = referer;

        const req = https.request(
            {
                method: 'GET',
                hostname: u.hostname,
                port: u.port || 443,
                path: `${u.pathname}${u.search}`,
                headers: reqHeaders,
            },
            res => {
                if (cookieStore) cookieStore.storeFromResponse(res.headers, u.hostname);

                const status = res.statusCode || 0;

                if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                    if (redirectsLeft <= 0) {
                        res.resume();
                        return finish(new FrontierError('Too many redirects', 'REDIRECT_LOOP'));
                    }
                    res.resume();
                    const next = new URL(res.headers.location, url).toString();
                    return resolve(
                        request(next, {
                            headers,
                            cookieStore,
                            referer,
                            timeoutMs,
                            redirectsLeft: redirectsLeft - 1,
                        })
                    );
                }

                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    try {
                        const body = decodeBody(Buffer.concat(chunks), res.headers);
                        finish(null, { status, headers: res.headers, body, finalUrl: url });
                    } catch (err) {
                        finish(new FrontierError(`Response decode failed: ${err.message}`, 'DECODE'));
                    }
                });
                res.on('error', err => finish(new FrontierError(err.message, 'STREAM')));
            }
        );

        req.on('error', err => finish(new FrontierError(err.message, 'NETWORK')));
        req.setTimeout(timeoutMs, () => {
            req.destroy(new FrontierError('Request timed out', 'TIMEOUT'));
        });
        req.end();
    });
}

let sessionStore = null;
let sessionWarmedAt = 0;
const SESSION_MAX_AGE_MS = 25 * 60 * 1000;

async function getSessionStore() {
    if (sessionStore && Date.now() - sessionWarmedAt < SESSION_MAX_AGE_MS) {
        return sessionStore;
    }
    const store = new CookieStore();
    try {
        await request('https://www.flyfrontier.com/?mobile=true', {
            cookieStore: store,
            referer: 'https://www.google.com/',
            timeoutMs: 15_000,
        });
    } catch {
        /* warmup is best-effort */
    }
    sessionStore = store;
    sessionWarmedAt = Date.now();
    return store;
}

function resetClient() {
    sessionStore = null;
    sessionWarmedAt = 0;
}

function isoToLongDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const day = Number(m[3]);
    const cal = new Date(y, mo, day);
    if (cal.getFullYear() !== y || cal.getMonth() !== mo || cal.getDate() !== day) return null;
    return new Intl.DateTimeFormat('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
    }).format(cal);
}

function bookingUrl(origin, destination, isoDate) {
    const dd = isoToLongDate(isoDate);
    if (!dd) return null;
    const q = new URLSearchParams({
        o1: origin,
        d1: destination,
        dd1: dd,
        ADT: '1',
        mon: 'true',
        promo: '',
        ftype: 'STD',
    });
    return `https://booking.flyfrontier.com/Flight/InternalSelect?${q.toString()}`;
}

function decodeHtmlEntities(text) {
    return String(text)
        .replace(/&quot;/g, '"')
        .replace(/&#34;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/\\u0026/g, '&');
}

function extractFlightDataBlock(html) {
    if (!html) return null;
    const m = html.match(/FlightData\s*=\s*(['"`])([\s\S]*?)\1\s*;/);
    if (!m) return null;
    try {
        return JSON.parse(decodeHtmlEntities(m[2]));
    } catch {
        return null;
    }
}

function extractInlineJourneysObject(html) {
    if (!html) return null;
    const scripts = html.match(/<script\b[^>]*>([\s\S]*?)<\/script>/gi) || [];
    for (const s of scripts) {
        if (!s.includes('journeys')) continue;
        const start = s.indexOf('{');
        const end = s.lastIndexOf('}');
        if (start < 0 || end <= start) continue;
        try {
            const parsed = JSON.parse(s.slice(start, end + 1));
            if (parsed && Array.isArray(parsed.journeys)) return parsed;
        } catch {
            /* try next script */
        }
    }
    return null;
}

function readFareNumber(...values) {
    for (const v of values) {
        if (v == null) continue;
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) return n;
    }
    return null;
}

function nullableSeats(v) {
    if (v == null) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return null;
    return n;
}

function normalizeLeg(leg) {
    if (!leg) return null;
    return {
        origin: String(leg.departureStation || '').toUpperCase(),
        destination: String(leg.arrivalStation || '').toUpperCase(),
        departureDateTime: leg.departureDate || null,
        arrivalDateTime: leg.arrivalDate || null,
        departureDateTimeUtc: leg.departureDateUtc || null,
        arrivalDateTimeUtc: leg.arrivalDateUtc || null,
        departureTime: leg.departureDateFormatted || '',
        arrivalTime: leg.arrivalDateFormatted || '',
        duration: leg.durationFormatted || leg.flightTime || leg.duration || '',
        flightNumber: leg.flightNumber != null ? String(leg.flightNumber) : '',
        carrier: leg.carrierCode || 'F9',
        isNextDayArrival: !!leg.isNextDayArrival,
    };
}

function normalizeFlight(flight, origin, destination) {
    const legs = Array.isArray(flight.legs) && flight.legs.length ? flight.legs : [];
    const firstLeg = legs[0] || null;
    const lastLeg = legs[legs.length - 1] || firstLeg;

    const gw = readFareNumber(flight.goWildFare);
    const standard = readFareNumber(
        flight.standardFare,
        flight.discountDenFare,
        flight.economyFare,
        flight.basicStandardFare,
        flight.basicEconomyFare,
        flight.premiumFare
    );

    /**
     * GoWild seats are unlocked only when Frontier flags `isGoWildFareEnabled`
     * AND publishes a non-zero GoWild fare. Otherwise the fare blob may still
     * show a stale GW number that isn't actually bookable.
     */
    const goWildBookable = !!flight.isGoWildFareEnabled && gw != null && gw > 0;

    let price;
    let isGoWild = false;
    if (goWildBookable) {
        price = gw;
        isGoWild = true;
    } else if (standard != null) {
        price = standard;
    } else if (gw != null) {
        price = gw;
    } else {
        price = 0;
    }

    const stopCount =
        Number.isFinite(Number(flight.stopCount)) && Number(flight.stopCount) >= 0
            ? Number(flight.stopCount)
            : Number.isFinite(Number(flight.stops)) && Number(flight.stops) >= 0
            ? Number(flight.stops)
            : Math.max(legs.length - 1, 0);

    const stopsText =
        flight.stopsText && String(flight.stopsText).trim()
            ? String(flight.stopsText).trim()
            : stopCount === 0
            ? 'Nonstop'
            : `${stopCount} stop${stopCount === 1 ? '' : 's'}`;

    const normalizedLegs = legs.map(normalizeLeg).filter(Boolean);
    const flightNumbers = normalizedLegs.map(l => l.flightNumber).filter(Boolean);

    return {
        isGoWild,
        goWildBookable,
        price: Number(price),
        duration: flight.duration || (firstLeg && firstLeg.durationFormatted) || 'Unknown',
        stops: stopCount,
        stopsText,
        departureTime: firstLeg ? firstLeg.departureDateFormatted || '' : '',
        arrivalTime: lastLeg ? lastLeg.arrivalDateFormatted || '' : '',
        departureDateTime: firstLeg ? firstLeg.departureDate || null : null,
        arrivalDateTime: lastLeg ? lastLeg.arrivalDate || null : null,
        departureDateTimeUtc: firstLeg ? firstLeg.departureDateUtc || null : null,
        arrivalDateTimeUtc: lastLeg ? lastLeg.arrivalDateUtc || null : null,
        isNextDayArrival: !!flight.isNextDayArrival,
        goWildSeatsRemaining: nullableSeats(flight.goWildFareSeatsRemaining),
        standardSeatsRemaining: nullableSeats(flight.standardFareSeatsRemaining),
        flightNumbers,
        flightNumber: flightNumbers[0] || '',
        carrier: (firstLeg && firstLeg.carrierCode) || 'F9',
        legs: normalizedLegs,
        airline: 'Frontier',
        logo: 'assets/logo-Bpk6nBJt.png',
        origin: String(origin).toUpperCase(),
        destination: String(destination).toUpperCase(),
        standardFare: standard,
        discountDenFare: readFareNumber(flight.discountDenFare),
        goWildFare: gw,
        fareSource: 'flightData',
    };
}

function flightsFromPayload(payload, origin, destination) {
    if (!payload || !Array.isArray(payload.journeys) || !payload.journeys.length) return [];
    const out = [];
    for (const journey of payload.journeys) {
        if (!journey || !Array.isArray(journey.flights)) continue;
        for (const f of journey.flights) {
            out.push(normalizeFlight(f, origin, destination));
        }
    }
    return out;
}

function cleanIata(input) {
    return String(input || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .slice(0, 3);
}

const cache = new Map();
function cacheKey(o, d, iso) {
    return `${o}|${d}|${iso}`;
}
function getCached(key, ttlMs) {
    const hit = cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > ttlMs) {
        cache.delete(key);
        return null;
    }
    return hit.value;
}
function setCached(key, value, maxEntries = 500) {
    cache.set(key, { value, at: Date.now() });
    if (cache.size > maxEntries) {
        const firstKey = cache.keys().next().value;
        cache.delete(firstKey);
    }
}
function clearFrontierCache() {
    cache.clear();
}

const pendingRequests = new Map();

function emptyResult(url, o, d, iso, source) {
    return { flights: [], source, meta: { url, origin: o, destination: d, date: iso } };
}

async function fetchFrontierFares({ origin, destination, isoDate }, opts = {}) {
    const o = cleanIata(origin);
    const d = cleanIata(destination);
    if (o.length !== 3 || d.length !== 3) {
        throw new FrontierError('Origin and destination must be 3-letter IATA codes', 'BAD_IATA');
    }

    const iso = String(isoDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
        throw new FrontierError('Invalid date — use YYYY-MM-DD', 'BAD_DATE');
    }

    const envTtl = Number(process.env.FRONTIER_CACHE_TTL_MS);
    const cacheTtlMs =
        typeof opts.cacheTtlMs === 'number'
            ? opts.cacheTtlMs
            : Number.isFinite(envTtl) && envTtl > 0
            ? envTtl
            : 10 * 60 * 1000;
    const key = cacheKey(o, d, iso);

    if (!opts.bypassCache && cacheTtlMs > 0) {
        const cached = getCached(key, cacheTtlMs);
        if (cached) return cached;
    }

    if (pendingRequests.has(key)) return pendingRequests.get(key);

    const job = (async () => {
        const url = bookingUrl(o, d, iso);
        if (!url) throw new FrontierError('Could not build Frontier booking URL', 'BAD_URL');

        let store = await getSessionStore();

        const exec = () =>
            request(url, {
                cookieStore: store,
                referer: 'https://www.flyfrontier.com/',
                timeoutMs: Number(process.env.FRONTIER_HTTP_TIMEOUT_MS) || 30_000,
            });

        let res;
        try {
            res = await exec();
        } catch (e) {
            resetClient();
            store = await getSessionStore();
            try {
                res = await exec();
            } catch (err) {
                throw err instanceof FrontierError
                    ? err
                    : new FrontierError(`Frontier request failed: ${err.message}`, 'NETWORK');
            }
        }

        let html = res.body || '';
        if (typeof html !== 'string' || html.length < 4000) {
            throw new FrontierError('Frontier returned an unexpectedly short response', 'SHORT_BODY');
        }

        const detectNoFlightsUi = h =>
            /ibe-flightselect-section-noflights/i.test(h) ||
            /img_noflight/i.test(h) ||
            /img_NAcalendar/i.test(h);

        let noFlightsUi = detectNoFlightsUi(html);

        let payload = extractFlightDataBlock(html);
        if (!payload || !Array.isArray(payload.journeys)) {
            payload = extractInlineJourneysObject(html);
        }

        /**
         * Frontier's `InternalSelect` endpoint occasionally returns the
         * "no flights" UI for connection routes even when bookable
         * itineraries exist — most often when the pricing engine times out
         * mid-render. We retry up to N times with a fresh cookie jar and
         * a small backoff. Empirically, ~30% of false-empty XNA→SFO scans
         * recover by attempt 2 and another ~15% by attempt 3.
         *
         * The caller can disable retries with `opts.retryOnEmpty = false`
         * (used by the scraper's internal flows to avoid infinite loops).
         * The retry budget is capped at FRONTIER_EMPTY_RETRIES (default 3
         * total attempts including the initial one).
         */
        const looksEmpty = noFlightsUi || !payload || !Array.isArray(payload.journeys) || !payload.journeys.length;
        if (looksEmpty && opts.retryOnEmpty !== false) {
            /* Default 2 = initial request + ONE fresh-cookie retry. Push to 3+
               via FRONTIER_EMPTY_RETRIES when you prioritize fewer false empties over speed. */
            const maxAttempts = Math.max(1, Math.min(5, Number(process.env.FRONTIER_EMPTY_RETRIES) || 2));
            for (let attempt = 2; attempt <= maxAttempts; attempt++) {
                /* exponential-ish backoff: 600ms → 1500ms → 2400ms */
                await new Promise(r => setTimeout(r, 300 + attempt * 300));
                resetClient();
                let payload2 = null, html2 = null;
                try {
                    const freshStore = await getSessionStore();
                    const resN = await request(url, {
                        cookieStore: freshStore,
                        referer: 'https://www.flyfrontier.com/',
                        timeoutMs: Number(process.env.FRONTIER_HTTP_TIMEOUT_MS) || 30_000,
                    });
                    if (resN && typeof resN.body === 'string' && resN.body.length >= 4000) {
                        html2 = resN.body;
                        payload2 = extractFlightDataBlock(html2);
                        if (!payload2 || !Array.isArray(payload2.journeys)) {
                            payload2 = extractInlineJourneysObject(html2);
                        }
                    }
                } catch {
                    /* try the next attempt */
                }
                if (payload2 && Array.isArray(payload2.journeys) && payload2.journeys.length) {
                    html = html2;
                    noFlightsUi = detectNoFlightsUi(html2);
                    payload = payload2;
                    break;
                }
            }
        }

        if (!payload) {
            if (noFlightsUi) {
                const result = emptyResult(url, o, d, iso, 'noFlights');
                setCached(key, result);
                return result;
            }
            throw new FrontierError(
                'Could not parse Frontier itinerary payload (FlightData missing)',
                'PARSE'
            );
        }

        const flights = flightsFromPayload(payload, o, d);

        if (!flights.length) {
            const result = emptyResult(url, o, d, iso, noFlightsUi ? 'noFlights' : 'empty');
            setCached(key, result);
            return result;
        }

        const result = {
            flights,
            source: 'flightData',
            meta: {
                url,
                origin: o,
                destination: d,
                date: iso,
                lowestStandard: readFareNumber(payload.lowestStandardAmount),
                lowestGoWild: readFareNumber(payload.lowestGWAmount),
                lowestDiscountDen: readFareNumber(payload.lowestDDAmount),
            },
        };
        setCached(key, result);
        return result;
    })();

    pendingRequests.set(key, job);
    try {
        return await job;
    } finally {
        pendingRequests.delete(key);
    }
}

module.exports = {
    fetchFrontierFares,
    bookingUrl,
    isoToLongDate,
    resetClient,
    clearFrontierCache,
    FrontierError,
    _internal: {
        extractFlightDataBlock,
        extractInlineJourneysObject,
        normalizeFlight,
        flightsFromPayload,
        decodeHtmlEntities,
        CookieStore,
    },
};
