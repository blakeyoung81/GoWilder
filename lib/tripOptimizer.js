'use strict';

/**
 * Frontier GoWild! Trip Optimizer & Live Route/Seat Watchlist Tracker.
 *
 * Responsibilities:
 *   1. Resolve airport IANA timezones and convert local flight timestamps to UTC.
 *   2. Check official 2026-2027 Frontier GoWild! blackout dates.
 *   3. Compute 24-hour GoWild! booking window open timestamps & separate
 *      estimated pass taxes/fees (~$15.40/segment) from verified live fares.
 *   4. Discover alternate destination airports (e.g. MIA / FLL / PBI / MCO)
 *      with ground-transit time & cost metadata.
 *   5. Build & rank round-trip combinations (Single-Ticket, 2-Ticket Hub Split,
 *      Alternate Airport, and Extended-Stay Thursday return) by destination
 *      hours, cost per destination hour, travel burden, and connection risk.
 *   6. Persist a Live Route & Seat Watchlist in SQLite with history snapshots.
 */

const { airports: RAW_AIRPORTS } = require('airports-json');

// Explicit IANA timezones for Frontier hubs & major airports
const EXPLICIT_IATA_TZ = {
    // Eastern (America/New_York)
    MIA: 'America/New_York', FLL: 'America/New_York', PBI: 'America/New_York',
    MCO: 'America/New_York', TPA: 'America/New_York', RSW: 'America/New_York',
    JAX: 'America/New_York', SRQ: 'America/New_York', ATL: 'America/New_York',
    CLT: 'America/New_York', RDU: 'America/New_York', PHL: 'America/New_York',
    EWR: 'America/New_York', LGA: 'America/New_York', JFK: 'America/New_York',
    ISP: 'America/New_York', BOS: 'America/New_York', BDL: 'America/New_York',
    BWI: 'America/New_York', DCA: 'America/New_York', IAD: 'America/New_York',
    ORF: 'America/New_York', RIC: 'America/New_York', PIT: 'America/New_York',
    CLE: 'America/New_York', CMH: 'America/New_York', CVG: 'America/New_York',
    DTW: 'America/New_York', IND: 'America/New_York', BUF: 'America/New_York',
    SYR: 'America/New_York', MYR: 'America/New_York', SAV: 'America/New_York',
    CHS: 'America/New_York', GRR: 'America/New_York', TYS: 'America/New_York',
    // Central (America/Chicago)
    XNA: 'America/Chicago', LIT: 'America/Chicago', MEM: 'America/Chicago',
    BNA: 'America/Chicago', TUL: 'America/Chicago', OKC: 'America/Chicago',
    DFW: 'America/Chicago', DAL: 'America/Chicago', IAH: 'America/Chicago',
    HOU: 'America/Chicago', AUS: 'America/Chicago', SAT: 'America/Chicago',
    MSY: 'America/Chicago', STL: 'America/Chicago', MCI: 'America/Chicago',
    ORD: 'America/Chicago', MDW: 'America/Chicago', MKE: 'America/Chicago',
    MSP: 'America/Chicago', DSM: 'America/Chicago', OMA: 'America/Chicago',
    CID: 'America/Chicago', FAR: 'America/Chicago', MSN: 'America/Chicago',
    PNS: 'America/Chicago',
    // Mountain (America/Denver & America/Phoenix)
    DEN: 'America/Denver', COS: 'America/Denver', SLC: 'America/Denver',
    ABQ: 'America/Denver', ELP: 'America/Denver', BOI: 'America/Denver',
    MSO: 'America/Denver', BZN: 'America/Denver',
    PHX: 'America/Phoenix', TUS: 'America/Phoenix',
    // Pacific (America/Los_Angeles)
    LAS: 'America/Los_Angeles', LAX: 'America/Los_Angeles', ONT: 'America/Los_Angeles',
    SNA: 'America/Los_Angeles', BUR: 'America/Los_Angeles', SAN: 'America/Los_Angeles',
    PSP: 'America/Los_Angeles', SFO: 'America/Los_Angeles', OAK: 'America/Los_Angeles',
    SJC: 'America/Los_Angeles', SMF: 'America/Los_Angeles', PDX: 'America/Los_Angeles',
    SEA: 'America/Los_Angeles', RNO: 'America/Los_Angeles',
    // Caribbean / International
    SJU: 'America/Puerto_Rico', BQN: 'America/Puerto_Rico', STT: 'America/Puerto_Rico',
    CUN: 'America/Cancun', SJD: 'America/Mazatlan', PVR: 'America/Mexico_City',
    PUJ: 'America/Santo_Domingo', SDQ: 'America/Santo_Domingo', MBJ: 'America/Jamaica',
    NAS: 'America/Nassau', GUA: 'America/Guatemala', SJO: 'America/Costa_Rica',
};

const US_STATE_TZ = {
    ME: 'America/New_York', NH: 'America/New_York', VT: 'America/New_York',
    MA: 'America/New_York', RI: 'America/New_York', CT: 'America/New_York',
    NY: 'America/New_York', NJ: 'America/New_York', PA: 'America/New_York',
    DE: 'America/New_York', MD: 'America/New_York', DC: 'America/New_York',
    VA: 'America/New_York', WV: 'America/New_York', NC: 'America/New_York',
    SC: 'America/New_York', GA: 'America/New_York', FL: 'America/New_York',
    OH: 'America/New_York', MI: 'America/New_York', IN: 'America/New_York',
    KY: 'America/New_York',
    AL: 'America/Chicago', AR: 'America/Chicago', IL: 'America/Chicago',
    IA: 'America/Chicago', KS: 'America/Chicago', LA: 'America/Chicago',
    MN: 'America/Chicago', MS: 'America/Chicago', MO: 'America/Chicago',
    NE: 'America/Chicago', ND: 'America/Chicago', OK: 'America/Chicago',
    SD: 'America/Chicago', TN: 'America/Chicago', TX: 'America/Chicago',
    WI: 'America/Chicago',
    CO: 'America/Denver', ID: 'America/Denver', MT: 'America/Denver',
    NM: 'America/Denver', UT: 'America/Denver', WY: 'America/Denver',
    AZ: 'America/Phoenix',
    CA: 'America/Los_Angeles', NV: 'America/Los_Angeles', OR: 'America/Los_Angeles',
    WA: 'America/Los_Angeles',
    AK: 'America/Anchorage', HI: 'Pacific/Honolulu', PR: 'America/Puerto_Rico',
};

const airportMetaByIata = new Map();
if (Array.isArray(RAW_AIRPORTS)) {
    for (const a of RAW_AIRPORTS) {
        if (a && a.iata_code && a.iata_code.length === 3) {
            airportMetaByIata.set(a.iata_code.toUpperCase(), a);
        }
    }
}

function getAirportTimezone(iata) {
    const code = String(iata || '').trim().toUpperCase();
    if (EXPLICIT_IATA_TZ[code]) return EXPLICIT_IATA_TZ[code];
    const meta = airportMetaByIata.get(code);
    if (meta && meta.iso_region && meta.iso_region.startsWith('US-')) {
        const st = meta.iso_region.slice(3);
        if (US_STATE_TZ[st]) return US_STATE_TZ[st];
    }
    return 'America/New_York';
}

/**
 * Convert a local wall-clock ISO string ("2026-10-29T19:59:00") in a given IANA
 * timezone to an exact UTC epoch timestamp (ms).
 */
function localIsoToUtcMs(localIsoStr, timeZone) {
    if (!localIsoStr) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(localIsoStr).trim());
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4] || 0);
    const minute = Number(m[5] || 0);
    const second = Number(m[6] || 0);

    // Initial guess assuming UTC
    const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
    const tz = timeZone || 'America/New_York';

    try {
        const fmt = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        });
        const parts = {};
        for (const p of fmt.formatToParts(new Date(utcGuess))) {
            parts[p.type] = p.value;
        }
        const tzHour = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
        const asIfUtc = Date.UTC(
            Number(parts.year),
            Number(parts.month) - 1,
            Number(parts.day),
            tzHour,
            Number(parts.minute),
            Number(parts.second)
        );
        const offsetMs = asIfUtc - utcGuess;
        return utcGuess - offsetMs;
    } catch {
        return utcGuess;
    }
}

/**
 * Official 2026–2027 Frontier GoWild! Blackout Dates.
 * Source: https://www.flyfrontier.com/deals/gowild-pass/
 */
const GOWILD_BLACKOUT_DATES_2026 = new Set([
    // 2026
    '2026-01-01', '2026-01-03', '2026-01-04',
    '2026-01-15', '2026-01-16', '2026-01-19',
    '2026-02-12', '2026-02-13', '2026-02-16',
    '2026-03-13', '2026-03-14', '2026-03-15', '2026-03-20', '2026-03-21', '2026-03-22',
    '2026-03-27', '2026-03-28', '2026-03-29',
    '2026-04-03', '2026-04-04', '2026-04-05', '2026-04-06',
    '2026-05-21', '2026-05-22', '2026-05-25',
    '2026-06-25', '2026-06-26', '2026-06-27', '2026-06-28',
    '2026-07-02', '2026-07-03', '2026-07-04', '2026-07-05', '2026-07-06',
    '2026-09-03', '2026-09-04', '2026-09-07',
    '2026-10-08', '2026-10-09', '2026-10-11', '2026-10-12',
    '2026-11-24', '2026-11-25', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01',
    '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24',
    '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
    // Early 2027
    '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04',
]);

function isGoWildBlackoutDate(isoDate) {
    const clean = String(isoDate || '').slice(0, 10);
    const isBlackout = GOWILD_BLACKOUT_DATES_2026.has(clean);
    return {
        date: clean,
        isBlackout,
        reason: isBlackout ? 'Official 2026–2027 Frontier GoWild! Pass blackout period' : null,
    };
}

/**
 * Domestic GoWild! booking window opens at 12:01 AM the calendar day before
 * departure in the origin airport's local time zone.
 */
function getGoWildBookingWindow(originIata, departDateIso, nowMs = Date.now()) {
    const cleanDate = String(departDateIso || '').slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleanDate);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    d.setDate(d.getDate() - 1);
    const openDateIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const tz = getAirportTimezone(originIata);
    const opensAtMs = localIsoToUtcMs(`${openDateIso}T00:01:00`, tz);
    const departsEndMs = localIsoToUtcMs(`${cleanDate}T23:59:59`, tz);
    const isOpenNow = opensAtMs != null && nowMs >= opensAtMs && nowMs <= departsEndMs;
    const hoursUntilOpen = opensAtMs != null ? Math.max(0, Math.round(((opensAtMs - nowMs) / 3600000) * 10) / 10) : null;
    const bo = isGoWildBlackoutDate(cleanDate);

    return {
        origin: String(originIata || '').toUpperCase(),
        originTimezone: tz,
        departDate: cleanDate,
        windowOpenDate: openDateIso,
        windowOpensLocalDate: openDateIso,
        windowOpenLocal: `${openDateIso} 12:01 AM (${tz})`,
        windowOpensLocalText: `${openDateIso} 12:01 AM (${tz})`,
        opensAtMs,
        windowOpensUtcMs: opensAtMs,
        isOpenNow,
        isWindowOpenNow: isOpenNow,
        hoursUntilOpen,
        hoursUntilWindowOpens: hoursUntilOpen,
        isBlackout: bo.isBlackout,
        blackoutReason: bo.reason,
    };
}

/**
 * Co-terminal / regional alternate airport groups with ground-transit estimates.
 */
const ALTERNATE_AIRPORT_CLUSTERS = {
    MIA: [
        { code: 'MIA', name: 'Miami International', groundMinutesToTarget: 0, groundCostEst: 0, transitNote: 'Primary target airport' },
        { code: 'FLL', name: 'Fort Lauderdale-Hollywood', groundMinutesToTarget: 40, groundCostEst: 25, transitNote: '30 mi north · 35m Brightline / Uber to Miami (~$15–$40)' },
        { code: 'PBI', name: 'West Palm Beach', groundMinutesToTarget: 75, groundCostEst: 40, transitNote: '70 mi north · 1h 10m Brightline direct to Miami (~$25–$55)' },
        { code: 'MCO', name: 'Orlando International', groundMinutesToTarget: 210, groundCostEst: 65, transitNote: '3h 30m Brightline high-speed train from MCO Terminal C to Miami (~$49–$79)' },
    ],
    FLL: [
        { code: 'FLL', name: 'Fort Lauderdale-Hollywood', groundMinutesToTarget: 0, groundCostEst: 0, transitNote: 'Primary target airport' },
        { code: 'MIA', name: 'Miami International', groundMinutesToTarget: 40, groundCostEst: 25, transitNote: '30 mi south · 35m Brightline / Tri-Rail / Uber' },
        { code: 'PBI', name: 'West Palm Beach', groundMinutesToTarget: 45, groundCostEst: 25, transitNote: '45 mi north · 35m Brightline / Tri-Rail' },
        { code: 'MCO', name: 'Orlando International', groundMinutesToTarget: 175, groundCostEst: 55, transitNote: '2h 55m Brightline train from MCO to Fort Lauderdale' },
    ],
};

function getAlternateAirports(destinationIata) {
    const code = String(destinationIata || '').trim().toUpperCase();
    if (ALTERNATE_AIRPORT_CLUSTERS[code]) return ALTERNATE_AIRPORT_CLUSTERS[code];
    return [{ code, name: code, groundMinutesToTarget: 0, groundCostEst: 0, transitNote: 'Target airport' }];
}

function buildBookingUrl(origin, destination, isoDate, ftype = 'GW') {
    const cleanIso = String(isoDate || '').slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleanIso);
    if (!m) return null;
    const cal = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const dd = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(cal);
    const q = new URLSearchParams({
        o1: String(origin).toUpperCase(),
        d1: String(destination).toUpperCase(),
        dd1: dd,
        ADT: '1',
        mon: 'true',
        promo: '',
        ftype: ftype || 'GW',
    });
    return `https://booking.flyfrontier.com/Flight/InternalSelect?${q.toString()}`;
}

function buildFrontierBookingLinks(origin, destination, isoDate) {
    const gw = buildBookingUrl(origin, destination, isoDate, 'GW');
    const std = buildBookingUrl(origin, destination, isoDate, 'STD');
    return {
        goWild: gw,
        standard: std,
        goWildBookingUrl: gw,
        standardBookingUrl: std,
    };
}

/**
 * Extract exact UTC start and end timestamps (ms) for a flight object using its legs.
 */
function getFlightUtcBounds(flight, fallbackDateIso) {
    const legs = Array.isArray(flight && flight.legs) ? flight.legs : [];
    if (legs.length > 0) {
        const firstLeg = legs[0];
        const lastLeg = legs[legs.length - 1];
        const depOrigin = firstLeg.origin || flight.origin;
        const arrDest = lastLeg.destination || flight.destination;
        const depIso = firstLeg.departureDate || firstLeg.departureDateTime || flight.departureIso;
        const arrIso = lastLeg.arrivalDate || lastLeg.arrivalDateTime || flight.arrivalIso;
        const startMs = localIsoToUtcMs(depIso, getAirportTimezone(depOrigin));
        const endMs = localIsoToUtcMs(arrIso, getAirportTimezone(arrDest));
        if (startMs != null && endMs != null) {
            return {
                startMs,
                endMs: endMs >= startMs ? endMs : endMs + 86400000,
                departIso: depIso,
                arriveIso: arrIso,
                originTz: getAirportTimezone(depOrigin),
                destTz: getAirportTimezone(arrDest),
            };
        }
    }
    const baseMs = localIsoToUtcMs(`${fallbackDateIso}T12:00:00`, getAirportTimezone(flight && flight.origin));
    return {
        startMs: baseMs,
        endMs: baseMs ? baseMs + 4 * 3600000 : null,
        departIso: `${fallbackDateIso}T12:00:00`,
        arriveIso: `${fallbackDateIso}T16:00:00`,
        originTz: getAirportTimezone(flight && flight.origin),
        destTz: getAirportTimezone(flight && flight.destination),
    };
}

function estimate24hGoWildTaxes(flight) {
    const legs = Array.isArray(flight && flight.legs) ? flight.legs : [];
    const segCount = Math.max(1, legs.length || ((Number(flight && flight.stops) || 0) + 1));
    return Math.round(segCount * 15.4 * 100) / 100;
}

function decorateFlightWithLinksAndMeta(flight, isoDate, scrapedAtOverride = null) {
    if (!flight) return null;
    const origin = String(flight.origin || '').toUpperCase();
    const destination = String(flight.destination || '').toUpperCase();
    const bounds = getFlightUtcBounds(flight, isoDate);
    const travelHours = (bounds.startMs != null && bounds.endMs != null)
        ? Math.round(((bounds.endMs - bounds.startMs) / 3600000) * 10) / 10
        : null;

    const legs = (flight.legs || []).map((l, idx) => {
        const legDate = String(l.departureDate || isoDate).slice(0, 10);
        return {
            ...l,
            legIndex: idx + 1,
            departDateIso: legDate,
            departDate: legDate,
            goWildBookingUrl: buildBookingUrl(l.origin, l.destination, legDate, 'GW'),
            standardBookingUrl: buildBookingUrl(l.origin, l.destination, legDate, 'STD'),
        };
    });

    const legBookingLinks = legs.map(l => ({
        legIndex: l.legIndex,
        origin: l.origin,
        destination: l.destination,
        departDate: l.departDateIso,
        flightNumber: l.flightNumber || 'F9',
        goWildBookingUrl: l.goWildBookingUrl,
        standardBookingUrl: l.standardBookingUrl,
    }));

    const layovers = [];
    for (let i = 0; i < legs.length - 1; i++) {
        const l1 = legs[i];
        const l2 = legs[i + 1];
        const arrMs = localIsoToUtcMs(l1.arrivalDate, getAirportTimezone(l1.destination));
        const depMs = localIsoToUtcMs(l2.departureDate, getAirportTimezone(l2.origin));
        if (arrMs != null && depMs != null && depMs >= arrMs) {
            const hrs = Math.round(((depMs - arrMs) / 3600000) * 10) / 10;
            layovers.push({
                airport: l1.destination,
                hours: hrs,
                isOvernight: hrs >= 8,
            });
        }
    }

    const estPassFare = estimate24hGoWildTaxes(flight);
    const stdFare = flight.standardFare != null ? Number(flight.standardFare) : (flight.price != null ? Number(flight.price) : null);
    const gwFare = flight.goWildFare != null ? Number(flight.goWildFare) : null;

    return {
        ...flight,
        standardFare: stdFare,
        goWildFare: gwFare,
        estimated24hGoWildFare: estPassFare,
        departDateIso: isoDate,
        arriveDateIso: bounds.arriveIso ? String(bounds.arriveIso).slice(0, 10) : isoDate,
        startUtcMs: bounds.startMs,
        endUtcMs: bounds.endMs,
        travelHours,
        layovers,
        hasOvernightLayover: layovers.some(x => x.isOvernight),
        verifiedLiveFares: {
            standardFare: stdFare,
            discountDenFare: flight.discountDenFare != null ? Number(flight.discountDenFare) : null,
            goWildEarlyFare: gwFare,
            goWildSeatsRemaining: flight.goWildSeatsRemaining != null ? Number(flight.goWildSeatsRemaining) : null,
            scrapedAt: scrapedAtOverride || flight.scrapedAt || Date.now(),
        },
        estimated24hGoWild: {
            estimatedPassFare: estPassFare,
            isEstimateOnly: true,
            note: 'Estimate only (~$15.40/segment taxes+fees) if seats remain when the 24h GoWild window opens.',
            bookingWindow: getGoWildBookingWindow(origin, isoDate),
        },
        bookingLinks: buildFrontierBookingLinks(origin, destination, isoDate),
        legBookingLinks,
        legs,
    };
}

/**
 * Evaluate and score a complete Round-Trip itinerary option (Outbound + Return).
 */
function evaluateRoundTripOption(opts) {
    const id = opts.id || 'opt-1';
    const label = opts.label || opts.title || 'Round-Trip Option';
    const strategy = opts.strategy || opts.category || 'single-ticket';
    const outbound = opts.outboundFlight || opts.outbound;
    const returnFlight = opts.returnFlight || opts.inbound;
    const altAirportInfo = opts.alternateAirportMeta || opts.altAirportInfo || null;

    if (!outbound || !returnFlight) return null;

    const outEndMs = outbound.endUtcMs;
    const retStartMs = returnFlight.startUtcMs;
    const outTravelHours = Number(outbound.travelHours) || 0;
    const retTravelHours = Number(returnFlight.travelHours) || 0;
    const totalTravelHours = Math.round((outTravelHours + retTravelHours) * 10) / 10;

    const hoursAtDestination = (outEndMs != null && retStartMs != null && retStartMs > outEndMs)
        ? Math.round(((retStartMs - outEndMs) / 3600000) * 10) / 10
        : 0;
    const usableDestinationDays = Math.round((hoursAtDestination / 24) * 100) / 100;

    const outStd = outbound.verifiedLiveFares.standardFare;
    const outGwEarly = outbound.verifiedLiveFares.goWildEarlyFare;
    const retStd = returnFlight.verifiedLiveFares.standardFare;
    const retGwEarly = returnFlight.verifiedLiveFares.goWildEarlyFare;

    const liveStandardTotal = (outStd != null && retStd != null)
        ? Math.round((outStd + retStd) * 100) / 100
        : null;
    const liveGoWildEarlyTotal = (outGwEarly != null && retGwEarly != null)
        ? Math.round((outGwEarly + retGwEarly) * 100) / 100
        : null;

    const bestOutLive = Math.min(...[outStd, outGwEarly].filter(v => v != null && v > 0));
    const bestRetLive = Math.min(...[retStd, retGwEarly].filter(v => v != null && v > 0));
    const bestLiveTotal = (Number.isFinite(bestOutLive) && Number.isFinite(bestRetLive))
        ? Math.round((bestOutLive + bestRetLive) * 100) / 100
        : null;

    const est24hTotal = Math.round(
        ((outbound.estimated24hGoWild.estimatedPassFare || 30.8) +
            (returnFlight.estimated24hGoWild.estimatedPassFare || 30.8)) * 100
    ) / 100;

    const groundCost = altAirportInfo ? (Number(altAirportInfo.groundCostEst) || 0) * 2 : 0;
    const effectiveCost = (bestLiveTotal || 350) + groundCost;
    const costPerDestinationHourLive = hoursAtDestination > 0 && bestLiveTotal != null
        ? Math.round((bestLiveTotal / hoursAtDestination) * 100) / 100
        : null;
    const estimatedPerHour24hGoWild = hoursAtDestination > 0
        ? Math.round((est24hTotal / hoursAtDestination) * 100) / 100
        : null;

    const warnings = [];
    if (outbound.hasOvernightLayover) {
        const ov = (outbound.layovers || []).find(l => l.isOvernight);
        warnings.push(`Overnight layover in ${ov ? ov.airport : 'hub'} (${ov ? ov.hours + 'h' : 'overnight'}) on outbound`);
    }
    if (returnFlight.hasOvernightLayover) {
        const ov = (returnFlight.layovers || []).find(l => l.isOvernight);
        warnings.push(`Overnight layover in ${ov ? ov.airport : 'hub'} (${ov ? ov.hours + 'h' : 'overnight'}) on return`);
    }
    if (strategy.includes('split')) {
        warnings.push('Self-transfer 2-ticket split: each leg is booked separately; Frontier does not protect missed connections across separate tickets.');
    }
    if (hoursAtDestination > 0 && hoursAtDestination < 36) {
        warnings.push(`Short time at destination (${hoursAtDestination}h / ${usableDestinationDays} days) compared to ${totalTravelHours}h total travel time.`);
    }
    if (/^[456]:\d{2}\s*AM/i.test(String(returnFlight.departureTime || ''))) {
        warnings.push(`Early morning return departure (${returnFlight.departureTime}) from ${returnFlight.origin}.`);
    }
    if (altAirportInfo && altAirportInfo.code !== 'MIA') {
        warnings.push(`Flies into ${altAirportInfo.code} (${altAirportInfo.name}): ${altAirportInfo.transitNote}.`);
    }

    let score = 50;
    score += Math.min(35, hoursAtDestination * 0.45);
    score -= Math.min(30, totalTravelHours * 0.65);
    score -= Math.min(20, (effectiveCost / 25));
    if (strategy.includes('split')) score -= 4;
    if (hoursAtDestination < totalTravelHours) score -= 12;
    score = Math.max(5, Math.min(99, Math.round(score)));

    let verdictCode = 'SOLID_OPTION';
    let verdictLabel = 'Balanced Option';
    if (hoursAtDestination < totalTravelHours || (hoursAtDestination < 32 && totalTravelHours > 35)) {
        verdictCode = 'POOR_ITINERARY';
        verdictLabel = `Poor Time-to-Travel Ratio (${hoursAtDestination}h at Dest vs ${totalTravelHours}h Travel)`;
    } else if (hoursAtDestination >= 90) {
        verdictCode = 'HIGH_VALUE';
        verdictLabel = `Best Destination Time (${usableDestinationDays} Full Days in Miami)`;
    } else if (hoursAtDestination >= 35 && strategy.includes('split')) {
        verdictCode = 'HIGH_VALUE';
        verdictLabel = 'Faster Friday Arrival via 2-Ticket Hub Split';
    } else if (altAirportInfo && altAirportInfo.code === 'MCO') {
        verdictCode = 'SOLID_OPTION';
        verdictLabel = 'Arrives Friday Noon in Orlando + Brightline to Miami';
    }

    const timing = {
        hoursAtDestination,
        usableDestinationDays,
        outboundDurationHours: outTravelHours,
        returnDurationHours: retTravelHours,
        totalTravelHours,
    };

    const pricing = {
        liveStandardTotal,
        liveGoWildEarlyTotal,
        bestLiveTotal,
        estimated24hGoWildTotal: est24hTotal,
        estimated24hDisclaimer: 'Estimate only (~$15.40/segment taxes+fees). Subject to GoWild seat availability inside the 24-hour booking window.',
        groundTransferEstRoundTrip: groundCost,
        costPerDestinationHourLive,
        estimatedPerHour24hGoWild,
    };

    return {
        id,
        label,
        title: label,
        strategy,
        category: strategy,
        verdict: verdictLabel,
        verdictCode,
        verdictLabel,
        score,
        timing,
        pricing,
        metrics: {
            ...timing,
            ...pricing,
            costPerDestinationHour: costPerDestinationHourLive,
        },
        warnings,
        altAirportInfo,
        outbound,
        inbound: returnFlight,
        returnFlight,
    };
}

function buildCompositeSplitFlight(leg1Dec, leg2Dec) {
    if (!leg1Dec || !leg2Dec) return null;
    const startMs = leg1Dec.startUtcMs;
    const endMs = leg2Dec.endUtcMs;
    if (startMs != null && endMs != null && endMs <= startMs) return null;
    const travelHours = (startMs != null && endMs != null && endMs >= startMs)
        ? Math.round(((endMs - startMs) / 3600000) * 10) / 10
        : null;

    const std1 = leg1Dec.verifiedLiveFares.standardFare;
    const std2 = leg2Dec.verifiedLiveFares.standardFare;
    const gw1 = leg1Dec.verifiedLiveFares.goWildEarlyFare;
    const gw2 = leg2Dec.verifiedLiveFares.goWildEarlyFare;

    const combinedStd = (std1 != null && std2 != null) ? Math.round((std1 + std2) * 100) / 100 : null;
    const leg1BestGw = gw1 != null ? gw1 : std1;
    const leg2BestGw = gw2 != null ? gw2 : std2;
    const combinedGwEarly = (leg1BestGw != null && leg2BestGw != null && (gw1 != null || gw2 != null))
        ? Math.round((leg1BestGw + leg2BestGw) * 100) / 100
        : null;

    const hubLayoverHours = (leg1Dec.endUtcMs != null && leg2Dec.startUtcMs != null)
        ? Math.round(((leg2Dec.startUtcMs - leg1Dec.endUtcMs) / 3600000) * 10) / 10
        : null;
    if (hubLayoverHours != null && hubLayoverHours < 0.75) return null;

    const allLegs = [...(leg1Dec.legs || []), ...(leg2Dec.legs || [])].map((l, i) => ({
        ...l,
        legIndex: i + 1,
    }));
    const legBookingLinks = [
        ...(leg1Dec.legBookingLinks || []),
        ...(leg2Dec.legBookingLinks || []),
    ].map((lb, i) => ({ ...lb, legIndex: i + 1 }));

    const seats = Math.min(
        leg1Dec.verifiedLiveFares.goWildSeatsRemaining || 99,
        leg2Dec.verifiedLiveFares.goWildSeatsRemaining || 99
    );
    const estPass = Math.round(((leg1Dec.estimated24hGoWild.estimatedPassFare || 15.4) + (leg2Dec.estimated24hGoWild.estimatedPassFare || 15.4)) * 100) / 100;

    return {
        origin: leg1Dec.origin,
        destination: leg2Dec.destination,
        departDateIso: leg1Dec.departDateIso,
        arriveDateIso: leg2Dec.arriveDateIso,
        departureTime: leg1Dec.departureTime,
        arrivalTime: leg2Dec.arrivalTime,
        duration: travelHours ? `${Math.floor(travelHours)}h ${Math.round((travelHours % 1) * 60)}m` : 'Split Ticket',
        stops: Math.max(1, allLegs.length - 1),
        stopsText: `2-Ticket Split via ${leg1Dec.destination} (${allLegs.length - 1} stop${allLegs.length - 1 === 1 ? '' : 's'})`,
        standardFare: combinedStd,
        goWildFare: combinedGwEarly,
        goWildSeatsRemaining: seats < 99 ? seats : null,
        estimated24hGoWildFare: estPass,
        startUtcMs: startMs,
        endUtcMs: endMs,
        travelHours,
        hasOvernightLayover: hubLayoverHours != null && hubLayoverHours >= 8,
        layovers: [
            ...(hubLayoverHours != null ? [{ airport: leg1Dec.destination, hours: hubLayoverHours, isOvernight: hubLayoverHours >= 8 }] : []),
            ...(leg2Dec.layovers || []),
        ],
        verifiedLiveFares: {
            standardFare: combinedStd,
            discountDenFare: null,
            goWildEarlyFare: combinedGwEarly,
            goWildSeatsRemaining: seats < 99 ? seats : null,
            scrapedAt: Math.min(leg1Dec.verifiedLiveFares.scrapedAt, leg2Dec.verifiedLiveFares.scrapedAt),
        },
        estimated24hGoWild: {
            estimatedPassFare: estPass,
            isEstimateOnly: true,
            note: 'Two separate GoWild bookings required (Leg 1 window opens day before Leg 1; Leg 2 window opens day before Leg 2).',
            bookingWindow: leg1Dec.estimated24hGoWild.bookingWindow,
            secondLegBookingWindow: leg2Dec.estimated24hGoWild.bookingWindow,
        },
        bookingLinks: {
            ...leg1Dec.bookingLinks,
            leg2GoWild: leg2Dec.bookingLinks.goWild,
            leg2Standard: leg2Dec.bookingLinks.standard,
        },
        legBookingLinks,
        legs: allLegs,
    };
}

/**
 * SQLite-backed Live Route & Seat Watchlist Tracker.
 */
function createLiveTracker(store, cache) {
    const db = store.db;
    db.exec(`
        CREATE TABLE IF NOT EXISTS gowild_watchlist (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            origin TEXT NOT NULL,
            destination TEXT NOT NULL,
            depart_date TEXT NOT NULL,
            label TEXT,
            created_at INTEGER NOT NULL,
            UNIQUE(origin, destination, depart_date)
        );
        CREATE TABLE IF NOT EXISTS gowild_watchlist_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            origin TEXT NOT NULL,
            destination TEXT NOT NULL,
            depart_date TEXT NOT NULL,
            checked_at INTEGER NOT NULL,
            lowest_standard REAL,
            lowest_gowild REAL,
            max_gowild_seats INTEGER,
            flight_count INTEGER NOT NULL
        );
    `);

    const insertWatch = db.prepare(`
        INSERT OR IGNORE INTO gowild_watchlist (origin, destination, depart_date, label, created_at)
        VALUES (?, ?, ?, ?, ?)
    `);
    const deleteWatchById = db.prepare(`
        DELETE FROM gowild_watchlist WHERE id = ?
    `);
    const deleteWatchByRoute = db.prepare(`
        DELETE FROM gowild_watchlist WHERE origin = ? AND destination = ? AND depart_date = ?
    `);
    const listWatchedStmt = db.prepare(`
        SELECT * FROM gowild_watchlist ORDER BY depart_date ASC, origin ASC
    `);
    const insertHistory = db.prepare(`
        INSERT INTO gowild_watchlist_history (origin, destination, depart_date, checked_at, lowest_standard, lowest_gowild, max_gowild_seats, flight_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const recentHistoryStmt = db.prepare(`
        SELECT checked_at AS checkedAt, lowest_standard AS lowestStandard, lowest_gowild AS lowestGoWild, max_gowild_seats AS maxGoWildSeats, flight_count AS flightCount
        FROM gowild_watchlist_history
        WHERE origin = ? AND destination = ? AND depart_date = ?
        ORDER BY checked_at DESC
        LIMIT 10
    `);
    const allHistoryStmt = db.prepare(`
        SELECT origin, destination, depart_date AS departDate, checked_at AS checkedAt, lowest_standard AS lowestStandard, lowest_gowild AS lowestGoWild, max_gowild_seats AS maxGoWildSeats, flight_count AS flightCount
        FROM gowild_watchlist_history
        ORDER BY checked_at DESC
        LIMIT ?
    `);

    const defaultSeeds = [
        ['XNA', 'MIA', '2026-10-29', 'Outbound Single-Ticket (XNA → DEN → MIA)'],
        ['XNA', 'DEN', '2026-10-29', 'Outbound Leg 1 Position (XNA → DEN Nonstop)'],
        ['DEN', 'MIA', '2026-10-30', 'Outbound Leg 2 Friday (DEN → MIA)'],
        ['DEN', 'FLL', '2026-10-30', 'Outbound Leg 2 Alt Friday (DEN → FLL)'],
        ['XNA', 'MCO', '2026-10-29', 'Outbound Alt + Brightline (XNA → DEN → MCO)'],
        ['MIA', 'XNA', '2026-11-01', 'Sunday Return (MIA → DEN → XNA Same-Day)'],
        ['MIA', 'XNA', '2026-11-05', 'Thursday Extended Return (MIA → DEN → XNA Same-Day)'],
    ];
    for (const [o, d, dt, lbl] of defaultSeeds) {
        insertWatch.run(o, d, dt, lbl, Date.now());
    }

    function addWatchItem({ origin, destination, departDate, label = '' }) {
        const o = String(origin || '').trim().toUpperCase();
        const d = String(destination || '').trim().toUpperCase();
        const dt = String(departDate || '').trim().slice(0, 10);
        insertWatch.run(o, d, dt, label || `${o} → ${d}`, Date.now());
        return { origin: o, destination: d, departDate: dt, label };
    }

    function removeWatchItem(idOrObj) {
        if (typeof idOrObj === 'object' && idOrObj !== null) {
            deleteWatchByRoute.run(
                String(idOrObj.origin || '').toUpperCase(),
                String(idOrObj.destination || '').toUpperCase(),
                String(idOrObj.departDate || '').slice(0, 10)
            );
        } else {
            deleteWatchById.run(Number(idOrObj));
        }
        return { ok: true };
    }

    async function getHydratedWatchlist({ force = false } = {}) {
        const rows = listWatchedStmt.all();
        const items = await Promise.all(
            rows.map(async row => {
                const o = row.origin;
                const d = row.destination;
                const dt = row.depart_date;
                let flights = [];
                let source = 'cache';
                let lastScrapedAt = null;
                let lowStd = null;
                let lowGw = null;
                let maxSeats = 0;

                try {
                    const res = await cache.getOrFetch({ origin: o, destination: d, isoDate: dt, force });
                    flights = (res.flights || []).map(f => decorateFlightWithLinksAndMeta(f, dt));
                    source = res.source || 'cache';
                    lastScrapedAt = (res.meta && res.meta.lastScrapedAt) || Date.now();

                    const stdVals = flights.map(f => f.verifiedLiveFares.standardFare).filter(v => v != null && v > 0);
                    const gwVals = flights.map(f => f.verifiedLiveFares.goWildEarlyFare).filter(v => v != null && v > 0);
                    const seatVals = flights.map(f => f.verifiedLiveFares.goWildSeatsRemaining || 0);

                    lowStd = stdVals.length ? Math.min(...stdVals) : null;
                    lowGw = gwVals.length ? Math.min(...gwVals) : null;
                    maxSeats = seatVals.length ? Math.max(...seatVals) : 0;

                    if (force || recentHistoryStmt.all(o, d, dt).length === 0) {
                        insertHistory.run(o, d, dt, Date.now(), lowStd, lowGw, maxSeats, flights.length);
                    }
                } catch {
                    /* ignore */
                }

                const history = recentHistoryStmt.all(o, d, dt);
                const windowInfo = getGoWildBookingWindow(o, dt);
                const minEst = flights.length
                    ? Math.min(...flights.map(f => f.estimated24hGoWildFare || 15.4))
                    : 15.4;

                return {
                    id: row.id,
                    origin: o,
                    destination: d,
                    departDate: dt,
                    label: row.label || `${o} → ${d}`,
                    source,
                    lastScrapedAt,
                    lowestStandard: lowStd,
                    lowestGoWildEarly: lowGw,
                    estimated24hGoWild: minEst,
                    maxGoWildSeats: maxSeats,
                    bookingWindow: windowInfo,
                    bookingLinks: buildFrontierBookingLinks(o, d, dt),
                    flights,
                    history,
                };
            })
        );
        return items;
    }

    async function refreshAll({ force = true } = {}) {
        return getHydratedWatchlist({ force });
    }

    function getHistory(_id = null, limit = 50) {
        return allHistoryStmt.all(limit);
    }

    return {
        addRoute: addWatchItem,
        removeRoute: removeWatchItem,
        addWatchItem,
        removeWatchItem,
        getHydratedWatchlist,
        refreshAll,
        getHistory,
    };
}

module.exports = {
    getAirportTimezone,
    localIsoToUtcMs,
    isGoWildBlackoutDate,
    getGoWildBookingWindow,
    getAlternateAirports,
    buildBookingUrl,
    buildFrontierBookingLinks,
    getFlightUtcBounds,
    decorateFlightWithLinksAndMeta,
    buildCompositeSplitFlight,
    evaluateRoundTripOption,
    createLiveTracker,
};
