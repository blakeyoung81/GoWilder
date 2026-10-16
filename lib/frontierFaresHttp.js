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
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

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

    // Frontier's search response leaves every `*SeatsRemaining` field null — the
    // real per-fare-class availability is encoded in the fare KEY instead. The key
    // looks like `0~GW~X~F9~GW00PNW~WILD~~0~4~~X|<segments>`; field index 8 (here
    // `4`) is the seats-remaining count (capped at 4 for GoWild). We read it from
    // the key so `goWildBookable` reflects whether a GoWild seat is actually for
    // sale, not the always-null numeric field.
    const seatsFromKey = key => {
        if (!key || typeof key !== 'string') return null;
        const n = Number(key.split('|')[0].split('~')[8]);
        return Number.isFinite(n) ? n : null;
    };
    let gwSeats = Number(flight.goWildFareSeatsRemaining);
    if (!Number.isFinite(gwSeats) || gwSeats <= 0) {
        const fromKey = seatsFromKey(flight.goWildFareKey);
        if (fromKey != null) gwSeats = fromKey;
    }
    gwSeats = Number.isFinite(gwSeats) && gwSeats > 0 ? gwSeats : 0;

    let stdSeats = Number(flight.standardFareSeatsRemaining);
    if (!Number.isFinite(stdSeats) || stdSeats <= 0) {
        const fromKey = seatsFromKey(flight.standardFareKey);
        if (fromKey != null) stdSeats = fromKey;
    }
    stdSeats = Number.isFinite(stdSeats) && stdSeats > 0 ? stdSeats : 0;

    let price;
    let isGoWild = false;
    if (gw != null && flight.isGoWildFareEnabled && gwSeats > 0) {
        price = gw;
        isGoWild = true;
    } else if (standard != null) {
        price = standard;
    } else if (gw != null && gwSeats > 0) {
        price = gw;
        isGoWild = !!flight.isGoWildFareEnabled;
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

    return {
        isGoWild,
        goWildBookable: isGoWild,
        price: Number(price),
        duration: flight.duration || 'Unknown',
        stops: stopCount,
        stopsText,
        departureDate: firstLeg ? firstLeg.departureDateFormatted || '' : '',
        arrivalDate: lastLeg ? lastLeg.arrivalDateFormatted || '' : '',
        departureTime: firstLeg ? firstLeg.departureDateFormatted || '' : '',
        arrivalTime: lastLeg ? lastLeg.arrivalDateFormatted || '' : '',
        goWildSeatsRemaining: gwSeats,
        standardSeatsRemaining: stdSeats,
        carrier: 'F9',
        airline: 'Frontier',
        logo: 'assets/logo-Bpk6nBJt.png',
        origin: String(origin).toUpperCase(),
        destination: String(destination).toUpperCase(),
        standardFare: standard,
        goWildFare: gw,
        fareSource: 'flightData',
        legs: legs.map(l => ({
            origin: l.departureStation,
            destination: l.arrivalStation,
            departureTime: l.departureDateFormatted,
            arrivalTime: l.arrivalDateFormatted,
            departureDate: l.departureDate,
            arrivalDate: l.arrivalDate,
            duration: l.durationFormatted,
            flightNumber: l.flightNumber
        })),
        rawStops: Array.isArray(flight.stops) ? flight.stops.map(s => ({
            station: s.station,
            duration: s.duration,
            durationFormatted: s.durationFormatted
        })) : []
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

// Frontier's bot protection blocks the IP (HTTP 406) after short bursts, so
// every live fetch goes through one gate: few in flight, spaced out.
const MAX_INFLIGHT = Math.max(1, Number(process.env.FRONTIER_MAX_INFLIGHT) || 2);
const MIN_GAP_MS = Math.max(0, Number(process.env.FRONTIER_MIN_GAP_MS) || 1500);
let inflight = 0;
let lastStartAt = 0;
const waiters = [];
async function throttled(fn) {
    while (inflight >= MAX_INFLIGHT) await new Promise(r => waiters.push(r));
    inflight++;
    const wait = lastStartAt + MIN_GAP_MS - Date.now();
    lastStartAt = Math.max(Date.now(), lastStartAt + MIN_GAP_MS);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    try {
        return await fn();
    } finally {
        inflight--;
        const next = waiters.shift();
        if (next) next();
    }
}

// Preferred transport: curl_cffi with a Chrome TLS fingerprint (see
// scripts/frontier_fetch.py). Node's own TLS handshake gets DataDome-blocked
// quickly. Set FRONTIER_PYTHON to override the interpreter; FRONTIER_FETCHER=node
// forces the plain Node client.
const CURL_CFFI_PYTHON = (() => {
    if (/^node$/i.test(process.env.FRONTIER_FETCHER || '')) return null;
    const candidates = [process.env.FRONTIER_PYTHON, path.join(__dirname, '..', '.venv-letsfg', 'bin', 'python')];
    return candidates.find(p => p && fs.existsSync(p)) || null;
})();
const FETCH_SCRIPT = path.join(__dirname, '..', 'scripts', 'frontier_fetch.py');

// Egress pool. FRONTIER_PROXIES is a comma list of "direct" and/or proxy URLs
// (http://user:pass@host:port, socks5h://127.0.0.1:1080, …). DataDome allows
// roughly a dozen searches per IP before a ~10-15 min block, so each egress
// that gets blocked cools down and the next one takes over.
const PROXIES = String(process.env.FRONTIER_PROXIES || 'direct').split(',').map(s => s.trim()).filter(Boolean);
const PROXY_COOLDOWN_MS = Number(process.env.FRONTIER_PROXY_COOLDOWN_MS) || 12 * 60 * 1000;
const cooledUntil = new Map();
let proxyCursor = 0;

function pickProxy() {
    for (let i = 0; i < PROXIES.length; i++) {
        const p = PROXIES[(proxyCursor + i) % PROXIES.length];
        if ((cooledUntil.get(p) || 0) <= Date.now()) {
            proxyCursor = (proxyCursor + i + 1) % PROXIES.length;
            return p;
        }
    }
    return null;
}

function proxyStatus() {
    return PROXIES.map(p => ({
        egress: p.replace(/\/\/[^@]*@/, '//***@'),
        coolingForSec: Math.max(0, Math.round(((cooledUntil.get(p) || 0) - Date.now()) / 1000)),
    }));
}

function runFetchScript(url, proxy, timeoutMs) {
    return new Promise((resolve, reject) => {
        execFile(CURL_CFFI_PYTHON, [FETCH_SCRIPT, url, proxy], { timeout: timeoutMs + 5000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
            if (err) return reject(err);
            try {
                const out = JSON.parse(stdout);
                resolve({ status: out.status, body: out.body || '', signedIn: out.signedIn ?? null });
            } catch (e) {
                reject(e);
            }
        });
    });
}

async function fetchViaCurlCffi(url, timeoutMs) {
    let last = { status: 0, body: '' };
    for (let attempt = 0; attempt < PROXIES.length; attempt++) {
        const proxy = pickProxy();
        if (!proxy) break;
        last = await runFetchScript(url, proxy, timeoutMs);
        if (last.status === 200 && last.body.length >= 4000) return last;
        if (last.status === 403 || last.status === 406 || last.status === 429 || last.status === 0) {
            cooledUntil.set(proxy, Date.now() + PROXY_COOLDOWN_MS);
            continue;
        }
        return last;
    }
    const err = new FrontierError('All egress IPs are cooling down after Frontier rate limits', 'RATE_LIMITED');
    err.retryAfterSec = Math.max(...PROXIES.map(p => Math.round(((cooledUntil.get(p) || 0) - Date.now()) / 1000)), 0);
    throw err;
}

function departsOn(flight, iso) {
    const dep = flight && flight.legs && flight.legs[0] && flight.legs[0].departureDate;
    return !dep || String(dep).slice(0, 10) === iso;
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

    const job = throttled(async () => {
        const url = bookingUrl(o, d, iso);
        if (!url) throw new FrontierError('Could not build Frontier booking URL', 'BAD_URL');

        const tryGowilderNetFallback = async origErr => {
            if (/^(0|false|no|off)$/i.test(String(process.env.GOWILDER_NET_FALLBACK || '1'))) {
                throw origErr;
            }
            try {
                const { fetchSingleFromGowilderNet } = require('./gowilderNetClient');
                const gwRes = await fetchSingleFromGowilderNet({ origin: o, destination: d, isoDate: iso });
                const result = {
                    flights: gwRes.flights || [],
                    source: gwRes.source || 'gowilder.net',
                    meta: {
                        url,
                        origin: o,
                        destination: d,
                        date: iso,
                        lowestStandard: gwRes.meta ? gwRes.meta.lowestStandard : null,
                        lowestGoWild: gwRes.meta ? gwRes.meta.lowestGoWild : null,
                        lowestDiscountDen: gwRes.meta ? gwRes.meta.lowestDiscountDen : null,
                    },
                };
                setCached(key, result);
                return result;
            } catch {
                throw origErr;
            }
        };

        const timeoutMs = Number(process.env.FRONTIER_HTTP_TIMEOUT_MS) || 30_000;
        let store = CURL_CFFI_PYTHON ? null : await getSessionStore();

        const exec = () => CURL_CFFI_PYTHON ? fetchViaCurlCffi(url, timeoutMs) :
            request(url, {
                cookieStore: store,
                referer: 'https://www.flyfrontier.com/',
                timeoutMs: Number(process.env.FRONTIER_HTTP_TIMEOUT_MS) || 30_000,
            });

        let res;
        try {
            res = await exec();
        } catch (e) {
            if (e && e.code === 'RATE_LIMITED') {
                return await tryGowilderNetFallback(e);
            }
            resetClient();
            if (!CURL_CFFI_PYTHON) store = await getSessionStore();
            try {
                res = await exec();
            } catch (err) {
                const wrapped = err instanceof FrontierError
                    ? err
                    : new FrontierError(`Frontier request failed: ${err.message}`, 'NETWORK');
                return await tryGowilderNetFallback(wrapped);
            }
        }

        const html = res.body || '';
        if (typeof html !== 'string' || html.length < 4000) {
            return await tryGowilderNetFallback(
                new FrontierError('Frontier returned an unexpectedly short response', 'SHORT_BODY')
            );
        }

        const noFlightsUi =
            /ibe-flightselect-section-noflights/i.test(html) ||
            /img_noflight/i.test(html) ||
            /img_NAcalendar/i.test(html);

        let payload = extractFlightDataBlock(html);
        if (!payload || !Array.isArray(payload.journeys)) {
            payload = extractInlineJourneysObject(html);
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

        let flights = flightsFromPayload(payload, o, d);

        // Frontier keeps the search in the server-side session, so concurrent
        // requests sharing one cookie jar can get each other's dates back.
        // Retry once on a private session, then drop anything still off-date.
        const offDate = list => list.some(f => !departsOn(f, iso));
        if (offDate(flights)) {
            const isolated = new CookieStore();
            await request('https://www.flyfrontier.com/?mobile=true', {
                cookieStore: isolated,
                referer: 'https://www.google.com/',
                timeoutMs: 15_000,
            }).catch(() => {});
            const retry = await request(url, {
                cookieStore: isolated,
                referer: 'https://www.flyfrontier.com/',
                timeoutMs: Number(process.env.FRONTIER_HTTP_TIMEOUT_MS) || 30_000,
            }).catch(() => null);
            const retryHtml = (retry && retry.body) || '';
            const retryPayload = extractFlightDataBlock(retryHtml) || extractInlineJourneysObject(retryHtml);
            if (retryPayload && Array.isArray(retryPayload.journeys)) {
                payload = retryPayload;
                flights = flightsFromPayload(payload, o, d);
            }
            flights = flights.filter(f => departsOn(f, iso));
        }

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
                signedIn: res.signedIn ?? null,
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
    });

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
    proxyStatus,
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
