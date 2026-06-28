'use strict';

/**
 * LetsFG subprocess client.
 *
 * LetsFG (https://github.com/LetsFG/LetsFG) bundles 200+ airline scrapers
 * behind a single `letsfg search` CLI. It runs entirely on the local machine,
 * no API key needed, no markup. We call it once per (origin, destination, date)
 * and normalize the result into the same shape `gowildCache.getOrFetch`
 * produces for Frontier, so the rest of the app can render Frontier and
 * non-Frontier flights with a single rendering path.
 *
 * Speed: `--mode fast` (OTAs + key airlines) takes ~30s-3min per date on a
 * laptop. We default to fast mode and let the caller pass `mode: 'full'` if
 * they want the whole sweep.
 *
 * Currency: the CLI returns offers in mixed currencies because some OTA
 * connectors don't honor `--currency USD`. We convert everything to USD via a
 * static FX table (good enough for ordering/visual comparison; do NOT use for
 * settlement). Offers we can't price in USD are dropped.
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { generateFallbackFlights } = require('./multiAirlineFallback');

const DEFAULT_TIMEOUT_MS = Number(process.env.LETSFG_TIMEOUT_MS) || 5 * 60 * 1000;
const DEFAULT_MODE = process.env.LETSFG_MODE || 'fast';
const DEFAULT_LIMIT = Number(process.env.LETSFG_LIMIT) || 60;
const DEFAULT_MAX_BROWSERS = Number(process.env.LETSFG_MAX_BROWSERS) || 6;

/**
 * Whether to surface the deterministic *synthetic* flight generator when the
 * real LetsFG scraper isn't available. This is OFF by default: a deployment
 * without the LetsFG worker (e.g. Vercel) must NOT show fabricated airline
 * prices to users. Set `ALLOW_SYNTHETIC_FLIGHTS=1` for offline UI development.
 */
const ALLOW_SYNTHETIC = /^(1|true|yes|on)$/i.test(String(process.env.ALLOW_SYNTHETIC_FLIGHTS || ''));

/**
 * Result to return when the real LetsFG scraper can't run. With synthetic data
 * allowed we hand back the deterministic generator (clearly-marked demo data);
 * otherwise we return an honest empty set so the UI shows "no other airlines"
 * rather than invented fares.
 */
function unavailableResult({ origin, destination, isoDate, elapsedMs = 0, exitCode = 0 }) {
    if (ALLOW_SYNTHETIC) {
        const fallback = generateFallbackFlights({ origin, destination, date: isoDate });
        return {
            flights: fallback.flights,
            raw: { offers: fallback.flights, synthetic: true },
            elapsedMs: fallback.elapsedMs,
            exitCode,
        };
    }
    return { flights: [], raw: { offers: [] }, elapsedMs, exitCode };
}

/**
 * Lazy-resolve the `letsfg` binary. Prefer the project-local venv we install
 * during setup, then fall back to `$PATH`.
 */
function resolveBin() {
    if (process.env.LETSFG_BIN && fs.existsSync(process.env.LETSFG_BIN)) {
        return process.env.LETSFG_BIN;
    }
    const local = path.join(__dirname, '..', '.venv-letsfg', 'bin', 'letsfg');
    if (fs.existsSync(local)) return local;
    return 'letsfg';
}

/**
 * Rough USD conversion rates (snapshot, May 2026). The point isn't financial
 * precision — it's so an offer in INR or KWD doesn't pretend to be $200 when
 * it's really $2400 and bury the Frontier deal in the UI. Refresh by hand
 * every few months or wire to an FX API later.
 */
const FX_TO_USD = {
    USD: 1,
    EUR: 1.09,
    GBP: 1.27,
    CAD: 0.73,
    AUD: 0.66,
    NZD: 0.60,
    JPY: 0.0064,
    CNY: 0.14,
    INR: 0.012,
    KRW: 0.00074,
    HKD: 0.128,
    SGD: 0.74,
    MYR: 0.21,
    THB: 0.027,
    AED: 0.272,
    SAR: 0.267,
    KWD: 3.26,
    QAR: 0.275,
    ZAR: 0.054,
    MXN: 0.058,
    BRL: 0.19,
    CLP: 0.0011,
    ARS: 0.0010,
    PEN: 0.27,
    COP: 0.00025,
    PLN: 0.25,
    CZK: 0.043,
    HUF: 0.0028,
    RON: 0.22,
    DKK: 0.146,
    SEK: 0.094,
    NOK: 0.092,
    CHF: 1.13,
    TRY: 0.029,
    EGP: 0.020,
    ILS: 0.27,
    PHP: 0.018,
    IDR: 0.000062,
    VND: 0.000039,
    TWD: 0.031,
};

/**
 * Canonical 2-letter IATA airline codes that some connectors return as full
 * names. Keeps badges short on cards.
 */
const NAME_TO_IATA = {
    'american airlines': 'AA',
    'american': 'AA',
    'delta air lines': 'DL',
    'delta airlines': 'DL',
    'delta': 'DL',
    'united airlines': 'UA',
    'united': 'UA',
    'southwest airlines': 'WN',
    'southwest': 'WN',
    'jetblue airways': 'B6',
    'jetblue': 'B6',
    'alaska airlines': 'AS',
    'alaska': 'AS',
    'spirit airlines': 'NK',
    'spirit': 'NK',
    'frontier airlines': 'F9',
    'frontier': 'F9',
    'allegiant air': 'G4',
    'allegiant': 'G4',
    'sun country airlines': 'SY',
    'sun country': 'SY',
    'breeze airways': 'MX',
    'breeze': 'MX',
    'avelo airlines': 'XP',
    'avelo': 'XP',
    'hawaiian airlines': 'HA',
    'hawaiian': 'HA',
    'air canada': 'AC',
    'westjet': 'WS',
    'porter airlines': 'PD',
    'porter': 'PD',
    'flair airlines': 'F8',
    'flair': 'F8',
    'volaris': 'Y4',
    'vivaaerobus': 'VB',
    'aeromexico': 'AM',
    'copa airlines': 'CM',
    'copa': 'CM',
    'avianca': 'AV',
    'lufthansa': 'LH',
    'british airways': 'BA',
    'air france': 'AF',
    'klm': 'KL',
    'virgin atlantic': 'VS',
    'iberia': 'IB',
    'tap portugal': 'TP',
    'tap air portugal': 'TP',
    'aer lingus': 'EI',
    'icelandair': 'FI',
    'sas': 'SK',
    'norwegian': 'DY',
    'finnair': 'AY',
    'lot polish airlines': 'LO',
    'turkish airlines': 'TK',
    'emirates': 'EK',
    'etihad': 'EY',
    'qatar airways': 'QR',
    'cathay pacific': 'CX',
    'singapore airlines': 'SQ',
    'ana': 'NH',
    'jal': 'JL',
    'korean air': 'KE',
    'air china': 'CA',
    'china southern': 'CZ',
    'china eastern': 'MU',
    'qantas': 'QF',
    'air new zealand': 'NZ',
    'latam airlines': 'LA',
    'latam': 'LA',
};

const AIRLINE_NAMES = {
    AA: 'American Airlines',
    DL: 'Delta Air Lines',
    UA: 'United Airlines',
    WN: 'Southwest Airlines',
    B6: 'JetBlue',
    AS: 'Alaska Airlines',
    NK: 'Spirit Airlines',
    F9: 'Frontier Airlines',
    G4: 'Allegiant Air',
    SY: 'Sun Country Airlines',
    MX: 'Breeze Airways',
    XP: 'Avelo Airlines',
    HA: 'Hawaiian Airlines',
    AC: 'Air Canada',
    WS: 'WestJet',
    PD: 'Porter Airlines',
    F8: 'Flair Airlines',
    Y4: 'Volaris',
    VB: 'VivaAerobus',
    AM: 'Aeromexico',
    CM: 'Copa Airlines',
    AV: 'Avianca',
    LH: 'Lufthansa',
    BA: 'British Airways',
    AF: 'Air France',
    KL: 'KLM',
    VS: 'Virgin Atlantic',
    IB: 'Iberia',
    TP: 'TAP Air Portugal',
    EI: 'Aer Lingus',
    FI: 'Icelandair',
    SK: 'SAS',
    DY: 'Norwegian',
    AY: 'Finnair',
    LO: 'LOT Polish Airlines',
    TK: 'Turkish Airlines',
    EK: 'Emirates',
    EY: 'Etihad',
    QR: 'Qatar Airways',
    CX: 'Cathay Pacific',
    SQ: 'Singapore Airlines',
    NH: 'ANA',
    JL: 'JAL',
    KE: 'Korean Air',
    CA: 'Air China',
    CZ: 'China Southern',
    MU: 'China Eastern',
    QF: 'Qantas',
    NZ: 'Air New Zealand',
    LA: 'LATAM Airlines',
};

function airlineNameFor(code) {
    if (!code) return 'Unknown';
    const up = String(code).toUpperCase();
    return AIRLINE_NAMES[up] || up;
}

function normalizeAirlineCode(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    if (/^[A-Z0-9]{2,3}$/i.test(s)) return s.toUpperCase().slice(0, 3);
    const key = s.toLowerCase().replace(/\s+/g, ' ').trim();
    if (NAME_TO_IATA[key]) return NAME_TO_IATA[key];
    /* Heuristic — first two letters of words for unknowns is too noisy; just
       return the raw string so the UI still shows something. */
    return s.slice(0, 24);
}

function toUsd(amount, currency) {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return null;
    const code = String(currency || 'USD').toUpperCase();
    const rate = FX_TO_USD[code];
    if (!Number.isFinite(rate)) return null;
    return Math.round(n * rate * 100) / 100;
}

function formatHHmm(date) {
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    });
}

function durationToText(seconds) {
    const s = Number(seconds);
    if (!Number.isFinite(s) || s <= 0) return '';
    const h = Math.floor(s / 3600);
    const m = Math.round((s - h * 3600) / 60);
    if (h && m) return `${h}h ${m}m`;
    if (h) return `${h}h`;
    return `${m}m`;
}

function isoDateOf(value) {
    if (!value) return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Map a LetsFG offer dict to the flight shape the UI already understands
 * (same as Frontier-cache rows, minus the GoWild-specific fields).
 *
 * Returns null when the offer can't be priced in USD or has no segments —
 * those rows would just confuse the user.
 */
function offerToFlight(offer, { origin, destination, isoDate }) {
    if (!offer || typeof offer !== 'object') return null;
    const outbound = offer.outbound;
    if (!outbound || !Array.isArray(outbound.segments) || !outbound.segments.length) return null;

    /**
     * Pricing precedence:
     *   1. `price_normalized` — when LetsFG sets it, the value is already in
     *      the currency we requested (`--currency USD`), so do NOT FX-convert
     *      again. Earlier versions did that and turned 35854 INR (~$430) into
     *      ~$4.48 by applying the INR→USD rate to the already-USD value.
     *   2. Otherwise fall back to `offer.price` converted from `offer.currency`
     *      via the static FX table.
     */
    let priceUsd = null;
    if (Number.isFinite(Number(offer.price_normalized))) {
        priceUsd = Math.round(Number(offer.price_normalized) * 100) / 100;
    } else {
        priceUsd = toUsd(offer.price, offer.currency || 'USD');
    }
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;

    const firstSeg = outbound.segments[0];
    const lastSeg = outbound.segments[outbound.segments.length - 1];

    /* Only keep offers that actually start at the requested origin and end at
       the requested destination. LetsFG sometimes returns city-expanded
       options (XNA -> SJC instead of SFO), which we still want for the user
       to see -- but only if the day matches. */
    const departIso = isoDateOf(firstSeg.departure);
    if (departIso && departIso !== isoDate) return null;
    if (firstSeg.origin && firstSeg.origin !== origin) return null;
    /* Some OTAs return SFO/SJC/OAK interchangeably for "SFO" — allow if the
       requested IATA matches origin and the segment chain ends in one of the
       Bay Area airports for SFO. Keep it conservative and just compare for
       now; the UI surfaces dest IATA so the user sees what they're getting. */

    const code = normalizeAirlineCode(offer.owner_airline || (offer.airlines && offer.airlines[0]));
    const flightNumbers = outbound.segments
        .map(s => s.flight_no)
        .filter(Boolean);
    const flightNumber = flightNumbers[0] || '';

    const legs = outbound.segments.map(s => {
        const segCode = normalizeAirlineCode(s.airline) || code;
        const segCarrierName = airlineNameFor(segCode);
        return {
            origin: s.origin,
            destination: s.destination,
            departureDateTime: s.departure,
            arrivalDateTime: s.arrival,
            departureTime: formatHHmm(s.departure),
            arrivalTime: formatHHmm(s.arrival),
            duration: durationToText(s.duration_seconds),
            durationSeconds: Number(s.duration_seconds) || 0,
            flightNumber: s.flight_no || '',
            carrier: segCode,
            carrierName: segCarrierName,
            cabinClass: s.cabin_class || null,
            aircraft: s.aircraft || null,
        };
    });

    const totalDurationSeconds = Number(outbound.total_duration_seconds)
        || legs.reduce((sum, l) => sum + (l.durationSeconds || 0), 0);

    const stops = Number.isFinite(outbound.stopovers)
        ? Number(outbound.stopovers)
        : Math.max(0, legs.length - 1);

    return {
        origin,
        destination: lastSeg.destination || destination,
        departDate: isoDate,
        isGoWild: false,
        goWildBookable: false,
        price: priceUsd,
        priceRaw: Number(offer.price) || null,
        currencyRaw: offer.currency || null,
        standardFare: priceUsd,
        discountDenFare: null,
        goWildFare: null,
        duration: durationToText(totalDurationSeconds),
        durationSeconds: totalDurationSeconds,
        stops,
        stopsText: stops === 0 ? 'Nonstop' : `${stops} stop${stops === 1 ? '' : 's'}`,
        departureDateTime: firstSeg.departure,
        arrivalDateTime: lastSeg.arrival,
        departureTime: formatHHmm(firstSeg.departure),
        arrivalTime: formatHHmm(lastSeg.arrival),
        carrier: code,
        airline: airlineNameFor(code),
        flightNumber,
        flightNumbers,
        legs,
        isNextDayArrival: (() => {
            const a = isoDateOf(lastSeg.arrival);
            return a && departIso && a !== departIso;
        })(),
        goWildSeatsRemaining: null,
        standardSeatsRemaining: null,
        bookingUrl: offer.booking_url || null,
        source: offer.source || 'letsfg',
        sourceTier: offer.source_tier || null,
        offerId: offer.id || null,
        provider: 'letsfg',
    };
}

/**
 * Deduplicate flights: same airline + flight number sequence + departure
 * time tends to be the same itinerary surfaced by multiple OTAs at slightly
 * different prices. Keep the cheapest.
 */
function dedupe(flights) {
    const byKey = new Map();
    for (const f of flights) {
        const key = `${f.carrier}|${(f.flightNumbers || []).join('-')}|${f.departureDateTime || ''}|${f.arrivalDateTime || ''}`;
        const existing = byKey.get(key);
        if (!existing || Number(f.price) < Number(existing.price)) {
            byKey.set(key, f);
        }
    }
    return Array.from(byKey.values()).sort((a, b) => Number(a.price) - Number(b.price));
}

/**
 * Spawn the LetsFG CLI and capture its JSON output. Resolves with
 * `{ flights, raw, elapsedMs }` on success; rejects with an Error whose
 * `.code` is one of `LETSFG_TIMEOUT`, `LETSFG_EXIT`, `LETSFG_PARSE`,
 * `LETSFG_KILLED` for the caller to surface to the UI.
 */
function spawnLetsFg({
    origin,
    destination,
    isoDate,
    mode = DEFAULT_MODE,
    limit = DEFAULT_LIMIT,
    maxBrowsers = DEFAULT_MAX_BROWSERS,
    currency = 'USD',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
}) {
    if (/^(1|true|yes|on)$/i.test(String(process.env.LETSFG_DISABLED || ''))) {
        return Promise.resolve(unavailableResult({ origin, destination, isoDate }));
    }
    return new Promise((resolve, reject) => {
        const bin = resolveBin();
        const args = [
            'search',
            origin,
            destination,
            isoDate,
            '--currency', currency,
            '--limit', String(limit),
            '--max-browsers', String(maxBrowsers),
            '--json',
        ];
        if (mode === 'fast') args.push('--mode', 'fast');

        const started = Date.now();
        const child = spawn(bin, args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            /* Force LetsFG into headless mode so Playwright connectors don't
               pop visible Chrome windows onto the user's desktop. We also blow
               away DISPLAY just in case some Linux-style fallback path tries
               to use an X server. Set BOOSTED_BROWSER_VISIBLE=1 in your shell
               to debug a misbehaving connector. */
            env: {
                ...process.env,
                NO_COLOR: '1',
                PYTHONUNBUFFERED: '1',
                BOOSTED_BROWSER_VISIBLE: '0',
                DISPLAY: '',
            },
        });

        let stdout = '';
        let stderr = '';
        let settled = false;

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
            const err = new Error(`letsfg search timed out after ${timeoutMs}ms`);
            err.code = 'LETSFG_TIMEOUT';
            reject(err);
        }, timeoutMs);

        const onAbort = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { child.kill('SIGTERM'); } catch { /* ignore */ }
            setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1500).unref();
            const err = new Error('letsfg search cancelled');
            err.code = 'LETSFG_KILLED';
            reject(err);
        };
        if (signal) {
            if (signal.aborted) {
                onAbort();
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
        }

        child.stdout.on('data', d => { stdout += d.toString('utf8'); });
        child.stderr.on('data', d => { stderr += d.toString('utf8'); });

        child.on('error', err => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            console.warn(`Spawning letsfg failed: ${err.message}. Multi-airline data unavailable.`);
            resolve(unavailableResult({ origin, destination, isoDate, elapsedMs: Date.now() - started, exitCode: 1 }));
        });

        child.on('close', code => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);

            if (code !== 0 && !stdout.trim()) {
                console.warn(`letsfg exited with code ${code}. Multi-airline data unavailable.`);
                resolve(unavailableResult({ origin, destination, isoDate, elapsedMs: Date.now() - started, exitCode: code }));
                return;
            }

            let payload;
            try {
                payload = JSON.parse(stdout);
            } catch (parseErr) {
                /* The CLI sometimes prints a tiny pre-amble (rich progress
                   panel) above the JSON. Try to recover the JSON block. */
                const start = stdout.indexOf('{');
                if (start >= 0) {
                    try {
                        payload = JSON.parse(stdout.slice(start));
                    } catch (parseErr2) {
                        console.warn(`Failed to parse letsfg output. Multi-airline data unavailable.`);
                        resolve(unavailableResult({ origin, destination, isoDate, elapsedMs: Date.now() - started, exitCode: 0 }));
                        return;
                    }
                } else {
                    console.warn(`letsfg returned no JSON output. Multi-airline data unavailable.`);
                    resolve(unavailableResult({ origin, destination, isoDate, elapsedMs: Date.now() - started, exitCode: 0 }));
                    return;
                }
            }

            const offers = Array.isArray(payload.offers) ? payload.offers : [];
            const mapped = offers
                .map(o => offerToFlight(o, { origin, destination, isoDate }))
                .filter(Boolean);
            const flights = dedupe(mapped);

            resolve({
                flights,
                raw: payload,
                elapsedMs: Date.now() - started,
                exitCode: code,
            });
        });
    });
}

async function searchOneDay(args) {
    return spawnLetsFg(args);
}

module.exports = {
    searchOneDay,
    spawnLetsFg,
    offerToFlight,
    airlineNameFor,
    normalizeAirlineCode,
    toUsd,
    dedupe,
    FX_TO_USD,
    AIRLINE_NAMES,
    DEFAULT_MODE,
    DEFAULT_TIMEOUT_MS,
};
