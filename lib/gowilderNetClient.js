'use strict';

/**
 * Node wrapper around `scripts/gowilder_net_fetch.py` (which uses curl_cffi +
 * the user's premium gowilder.net JWT from Chrome Local Storage).
 *
 * Provides:
 *   - Single-route fallback when direct Frontier requests hit DataDome HTTP 406/429
 *   - Fast multi-worker outbound streaming (`/api/flights/search/stream`)
 *   - Fast multi-worker inbound sweep (`/api/flights/inbound`)
 *   - Fast day-trip discovery (`/api/flights/day-trips`)
 *   - Session status check (`/api/auth/session`)
 */

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const PYTHON_BIN = (() => {
    const candidates = [
        process.env.FRONTIER_PYTHON,
        path.join(__dirname, '..', '.venv-letsfg', 'bin', 'python'),
        'python3',
    ];
    return candidates.find(p => p && (p === 'python3' || fs.existsSync(p))) || 'python3';
})();

const SCRIPT_PATH = path.join(__dirname, '..', 'scripts', 'gowilder_net_fetch.py');

function formatClockTime(isoDateTime) {
    if (!isoDateTime) return '';
    const m = /T(\d{2}):(\d{2})/.exec(String(isoDateTime));
    if (!m) return String(isoDateTime);
    const hh24 = Number(m[1]);
    const mm = m[2];
    const period = hh24 >= 12 ? 'PM' : 'AM';
    const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
    return `${hh12}:${mm} ${period}`;
}

function formatDurationString(raw) {
    if (!raw) return 'Unknown';
    const s = String(raw).trim();
    // Formats from gowilder.net: "HH:MM:SS" or "D.HH:MM:SS" (e.g. "1.03:45:00" = 27h 45m)
    const dayMatch = /^(\d+)\.(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (dayMatch) {
        const days = Number(dayMatch[1]);
        const hours = days * 24 + Number(dayMatch[2]);
        const mins = Number(dayMatch[3]);
        return `${hours}h ${mins}m`;
    }
    const hmsMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (hmsMatch) {
        const hours = Number(hmsMatch[1]);
        const mins = Number(hmsMatch[2]);
        return `${hours}h ${mins}m`;
    }
    return s;
}

function readNum(...vals) {
    for (const v of vals) {
        if (v == null) continue;
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
}

/**
 * Convert a gowilder.net flight object into GoWilder's normalized internal flight object.
 */
function normalizeGowilderNetFlight(rawFlight, fallbackOrigin, fallbackDest) {
    if (!rawFlight || typeof rawFlight !== 'object') return null;

    const origin = String(rawFlight.origin || fallbackOrigin || '').toUpperCase();
    const destination = String(rawFlight.destination || fallbackDest || '').toUpperCase();
    const fares = rawFlight.fares || {};
    const gwObj = fares.go_wild || null;
    const ddObj = fares.discount_den || null;
    const stdObj = fares.standard || null;

    const gwFare = gwObj ? readNum(gwObj.total) : null;
    const ddFare = ddObj ? readNum(ddObj.total) : null;
    const stdFare = readNum(stdObj && stdObj.total, ddFare);

    const gwSeats = gwObj && Number.isFinite(Number(gwObj.available_seats))
        ? Math.max(0, Number(gwObj.available_seats))
        : (gwFare != null ? 1 : 0);
    const stdSeats = stdObj && Number.isFinite(Number(stdObj.available_seats))
        ? Math.max(0, Number(stdObj.available_seats))
        : (ddObj && Number.isFinite(Number(ddObj.available_seats)) ? Math.max(0, Number(ddObj.available_seats)) : 0);

    const isGoWild = gwFare != null;
    const price = gwFare != null ? gwFare : (stdFare != null ? stdFare : 0);

    const segments = Array.isArray(rawFlight.segments) ? rawFlight.segments : [];
    const legs = segments.map(seg => ({
        origin: seg.departure_airport || origin,
        destination: seg.arrival_airport || destination,
        departureTime: formatClockTime(seg.departure_time),
        arrivalTime: formatClockTime(seg.arrival_time),
        departureDate: seg.departure_time || rawFlight.departure_time || '',
        arrivalDate: seg.arrival_time || rawFlight.arrival_time || '',
        duration: formatDurationString(seg.flight_time),
        flightNumber: String(seg.flight_number || '').replace(/^F9\s*/i, ''),
    }));

    const stopCount = Number.isFinite(Number(rawFlight.stops))
        ? Number(rawFlight.stops)
        : Math.max(0, legs.length - 1);

    let stopsText = 'Nonstop';
    if (stopCount > 0) {
        const viaAirports = legs.slice(0, -1).map(l => l.destination).filter(Boolean);
        stopsText = viaAirports.length
            ? `${stopCount} stop${stopCount === 1 ? '' : 's'} (${viaAirports.join(', ')})`
            : `${stopCount} stop${stopCount === 1 ? '' : 's'}`;
    }

    const depClock = formatClockTime(rawFlight.departure_time) || (legs[0] && legs[0].departureTime) || '';
    const arrClock = formatClockTime(rawFlight.arrival_time) || (legs[legs.length - 1] && legs[legs.length - 1].arrivalTime) || '';

    return {
        isGoWild,
        goWildBookable: isGoWild,
        price: Number(price),
        duration: formatDurationString(rawFlight.total_trip_time),
        stops: stopCount,
        stopsText,
        departureDate: depClock,
        arrivalDate: arrClock,
        departureTime: depClock,
        arrivalTime: arrClock,
        departureIso: rawFlight.departure_time || '',
        arrivalIso: rawFlight.arrival_time || '',
        goWildSeatsRemaining: gwSeats,
        standardSeatsRemaining: stdSeats,
        carrier: 'F9',
        airline: 'Frontier',
        logo: 'assets/logo-Bpk6nBJt.png',
        origin,
        destination,
        standardFare: stdFare,
        discountDenFare: ddFare,
        goWildFare: gwFare,
        fareSource: 'gowilder.net',
        bookingLinks: rawFlight.booking_links || null,
        legs,
        rawStops: [],
    };
}

const TOKEN_FILE = path.join(__dirname, '..', 'data', 'gowilder-net-token.json');
const GOWILDER_BASE = 'https://www.gowilder.net';

function loadGowilderToken() {
    if (process.env.GOWILDER_NET_TOKEN) {
        return String(process.env.GOWILDER_NET_TOKEN).trim();
    }
    try {
        if (fs.existsSync(TOKEN_FILE)) {
            const d = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
            if (d && d.token) return String(d.token).trim();
        }
    } catch {
        /* ignore */
    }
    return null;
}

function gowilderHeaders() {
    const token = loadGowilderToken();
    const h = {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        Referer: 'https://www.gowilder.net/',
    };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
}

async function nodeFetchGowilderJson(apiPath, timeoutMs = 45_000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
        const res = await fetch(`${GOWILDER_BASE}${apiPath}`, {
            headers: gowilderHeaders(),
            signal: ac.signal,
        });
        if (!res.ok) {
            throw new Error(`gowilder.net HTTP ${res.status}`);
        }
        return await res.json();
    } finally {
        clearTimeout(t);
    }
}

function runPythonJson(args, timeoutMs = 60_000) {
    if (process.env.VERCEL) {
        return Promise.reject(new Error('Python disabled on Vercel serverless; using Node HTTPS fallback'));
    }
    return new Promise((resolve, reject) => {
        execFile(
            PYTHON_BIN,
            [SCRIPT_PATH, ...args],
            { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
            (err, stdout, stderr) => {
                if (err && !stdout) {
                    return reject(new Error(stderr || err.message));
                }
                try {
                    const parsed = JSON.parse(String(stdout || '').trim());
                    resolve(parsed);
                } catch (parseErr) {
                    reject(new Error(`Failed to parse gowilder.net output: ${parseErr.message}`));
                }
            }
        );
    });
}

async function getGowilderNetSession() {
    try {
        return await runPythonJson(['session'], 25_000);
    } catch {
        return await nodeFetchGowilderJson('/api/auth/session', 15_000);
    }
}

async function fetchSingleFromGowilderNet({ origin, destination, isoDate }) {
    const o = String(origin || '').trim().toUpperCase();
    const d = String(destination || '').trim().toUpperCase();
    const iso = String(isoDate || '').trim();
    let raw;
    try {
        raw = await runPythonJson(['single', o, d, iso], 50_000);
    } catch {
        const qs = new URLSearchParams({ origin: o, destination: d, date: iso });
        raw = await nodeFetchGowilderJson(`/api/flights/search/single?${qs.toString()}`, 45_000);
    }
    const list = Array.isArray(raw.flights) ? raw.flights : [];
    const flights = list
        .map(f => normalizeGowilderNetFlight(f, o, d))
        .filter(Boolean);

    const stdVals = flights.map(f => f.standardFare).filter(v => v != null);
    const gwVals = flights.map(f => f.goWildFare).filter(v => v != null);
    const ddVals = flights.map(f => f.discountDenFare).filter(v => v != null);

    return {
        flights,
        source: flights.length ? 'gowilder.net' : (raw.source || 'noFlights'),
        meta: {
            origin: o,
            destination: d,
            date: iso,
            lowestStandard: stdVals.length ? Math.min(...stdVals) : null,
            lowestGoWild: gwVals.length ? Math.min(...gwVals) : null,
            lowestDiscountDen: ddVals.length ? Math.min(...ddVals) : null,
        },
    };
}

async function fetchInboundFromGowilderNet({ destination, isoDate, maxWorkers = 10 }) {
    const d = String(destination || '').trim().toUpperCase();
    const iso = String(isoDate || '').trim();
    let raw;
    try {
        raw = await runPythonJson(['inbound', d, iso, String(maxWorkers)], 95_000);
    } catch {
        const qs = new URLSearchParams({ destination: d, date: iso, max_workers: String(maxWorkers) });
        raw = await nodeFetchGowilderJson(`/api/flights/inbound?${qs.toString()}`, 55_000);
    }
    const flightsByOrigin = raw.flights && typeof raw.flights === 'object' ? raw.flights : {};
    const normalizedByOrigin = {};
    for (const [origCode, arr] of Object.entries(flightsByOrigin)) {
        if (!Array.isArray(arr)) continue;
        const norm = arr.map(f => normalizeGowilderNetFlight(f, origCode, d)).filter(Boolean);
        if (norm.length) normalizedByOrigin[origCode.toUpperCase()] = norm;
    }
    return {
        destination: d,
        date: iso,
        origins: normalizedByOrigin,
        summary: raw.summary || null,
    };
}

async function nodeStreamSearchFromGowilderNet({ origin, isoDate, maxWorkers = 5, onEvent, signal }) {
    const o = String(origin || '').trim().toUpperCase();
    const iso = String(isoDate || '').trim();
    const qs = new URLSearchParams({ origin: o, date: iso, max_workers: String(maxWorkers) });
    const res = await fetch(`${GOWILDER_BASE}/api/flights/search/stream?${qs.toString()}`, {
        headers: { ...gowilderHeaders(), Accept: 'text/event-stream' },
        signal,
    });
    if (!res.ok || !res.body) {
        throw new Error(`gowilder.net stream HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            for (const line of block.split('\n')) {
                if (line.startsWith('data:')) {
                    try {
                        const payload = JSON.parse(line.slice(5).trim());
                        const evType = payload.type || 'message';
                        if (onEvent) onEvent(evType, payload);
                    } catch {
                        /* ignore */
                    }
                }
            }
        }
    }
    return { aborted: false, code: 0 };
}

/**
 * Stream all outbound destinations from gowilder.net using SSE (`--jsonl`).
 */
function streamSearchFromGowilderNet({ origin, isoDate, maxWorkers = 5, onEvent, signal }) {
    if (process.env.VERCEL) {
        return nodeStreamSearchFromGowilderNet({ origin, isoDate, maxWorkers, onEvent, signal });
    }
    return new Promise((resolve, reject) => {
        const o = String(origin || '').trim().toUpperCase();
        const iso = String(isoDate || '').trim();
        const child = spawn(PYTHON_BIN, [SCRIPT_PATH, 'stream', o, iso, String(maxWorkers), '--jsonl'], {
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        let finished = false;
        let buf = '';

        const cleanup = () => {
            if (!child.killed) {
                try { child.kill('SIGTERM'); } catch { /* ignore */ }
            }
        };

        if (signal) {
            if (signal.aborted) {
                cleanup();
                return resolve({ aborted: true });
            }
            signal.addEventListener('abort', () => {
                cleanup();
                if (!finished) {
                    finished = true;
                    resolve({ aborted: true });
                }
            }, { once: true });
        }

        const handleLine = line => {
            const trimmed = line.trim();
            if (!trimmed) return;
            try {
                const msg = JSON.parse(trimmed);
                if (onEvent) onEvent(msg.event, msg.data);
            } catch {
                /* ignore malformed line */
            }
        };

        child.stdout.on('data', chunk => {
            buf += chunk.toString('utf8');
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, idx);
                buf = buf.slice(idx + 1);
                handleLine(line);
            }
        });

        child.on('error', () => {
            if (finished) return;
            finished = true;
            nodeStreamSearchFromGowilderNet({ origin, isoDate, maxWorkers, onEvent, signal })
                .then(resolve)
                .catch(reject);
        });

        child.on('close', code => {
            if (buf.trim()) handleLine(buf);
            if (finished) return;
            finished = true;
            resolve({ aborted: false, code });
        });
    });
}

module.exports = {
    getGowilderNetSession,
    fetchSingleFromGowilderNet,
    fetchInboundFromGowilderNet,
    streamSearchFromGowilderNet,
    normalizeGowilderNetFlight,
};
