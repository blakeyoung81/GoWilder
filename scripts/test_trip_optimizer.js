#!/usr/bin/env node
'use strict';

const assert = require('assert');
const {
    getAirportTimezone,
    localIsoToUtcMs,
    isGoWildBlackoutDate,
    getGoWildBookingWindow,
    buildFrontierBookingLinks,
    decorateFlightWithLinksAndMeta,
    buildCompositeSplitFlight,
    evaluateRoundTripOption,
} = require('../lib/tripOptimizer');

console.log('Running GoWilder Trip Optimizer & Timezone unit tests...');

// 1. Timezone resolution
assert.strictEqual(getAirportTimezone('XNA'), 'America/Chicago');
assert.strictEqual(getAirportTimezone('DEN'), 'America/Denver');
assert.strictEqual(getAirportTimezone('MIA'), 'America/New_York');
assert.strictEqual(getAirportTimezone('FLL'), 'America/New_York');

// 2. Blackout date checks
assert.strictEqual(isGoWildBlackoutDate('2026-10-29').isBlackout, false);
assert.strictEqual(isGoWildBlackoutDate('2026-10-30').isBlackout, false);
assert.strictEqual(isGoWildBlackoutDate('2026-11-01').isBlackout, false);
assert.strictEqual(isGoWildBlackoutDate('2026-11-25').isBlackout, true);

// 3. Booking window calculation (Oct 29 departure opens Oct 28 00:01 local origin time)
const bw = getGoWildBookingWindow('XNA', '2026-10-29');
assert.strictEqual(bw.windowOpensLocalDate, '2026-10-28');
assert.strictEqual(bw.originTimezone, 'America/Chicago');
assert.ok(bw.windowOpensUtcMs > 0);

// 4. Exact timezone & DST transition math for XNA -> DEN -> MIA (Oct 29 - Nov 1, 2026)
const outboundFlight = decorateFlightWithLinksAndMeta({
    origin: 'XNA',
    destination: 'MIA',
    departureTime: '7:59 PM',
    arrivalTime: '12:44 AM',
    duration: '27h 45m',
    stops: 1,
    stopsText: '1 stop (DEN)',
    price: 175.58,
    standardFare: 175.58,
    goWildFare: 177.97,
    goWildSeatsRemaining: 5,
    legs: [
        {
            flightNumber: 'F9 1091',
            origin: 'XNA',
            destination: 'DEN',
            departureDate: '2026-10-29T19:59:00',
            arrivalDate: '2026-10-29T21:05:00',
            departureTime: '7:59 PM',
            arrivalTime: '9:05 PM',
            duration: '2h 06m',
            layoverAfter: '21h 51m',
        },
        {
            flightNumber: 'F9 1280',
            origin: 'DEN',
            destination: 'MIA',
            departureDate: '2026-10-30T18:56:00',
            arrivalDate: '2026-10-31T00:44:00',
            departureTime: '6:56 PM',
            arrivalTime: '12:44 AM',
            duration: '3h 48m',
        },
    ],
}, '2026-10-29');

const returnFlight = decorateFlightWithLinksAndMeta({
    origin: 'MIA',
    destination: 'XNA',
    departureTime: '5:50 AM',
    arrivalTime: '7:04 PM',
    duration: '14h 14m',
    stops: 1,
    stopsText: '1 stop (DEN)',
    price: 175.58,
    standardFare: 175.58,
    goWildFare: 197.97,
    goWildSeatsRemaining: 5,
    legs: [
        {
            flightNumber: 'F9 1279',
            origin: 'MIA',
            destination: 'DEN',
            departureDate: '2026-11-01T05:50:00',
            arrivalDate: '2026-11-01T08:29:00',
            departureTime: '5:50 AM',
            arrivalTime: '8:29 AM',
            duration: '4h 39m',
            layoverAfter: '7h 44m',
        },
        {
            flightNumber: 'F9 4344',
            origin: 'DEN',
            destination: 'XNA',
            departureDate: '2026-11-01T16:13:00',
            arrivalDate: '2026-11-01T19:04:00',
            departureTime: '4:13 PM',
            arrivalTime: '7:04 PM',
            duration: '1h 51m',
        },
    ],
}, '2026-11-01');

const evaluated = evaluateRoundTripOption({
    id: 'test-1',
    label: 'Baseline Single-Ticket XNA -> MIA',
    strategy: 'single-ticket',
    outboundFlight,
    returnFlight,
    destinationIata: 'MIA',
});

assert.ok(evaluated, 'Expected evaluated option to be returned');
// Outbound duration: 27h 45m = 27.8h
assert.strictEqual(evaluated.timing.outboundDurationHours, 27.8);
// Return duration on Nov 1 (including DST fallback): ~14.2h - 15.2h
assert.ok(evaluated.timing.returnDurationHours >= 14.2 && evaluated.timing.returnDurationHours <= 15.3);
// Hours in Miami: Oct 31 00:44 EDT to Nov 1 05:50 EST = 29h 06m (or 30h 06m with DST 2am fallback hour)
assert.ok(evaluated.timing.hoursAtDestination >= 29.0 && evaluated.timing.hoursAtDestination <= 30.2);
// Total verified standard round-trip = $175.58 + $175.58 = $351.16
assert.strictEqual(evaluated.pricing.liveStandardTotal, 351.16);
// Total verified GoWild early round-trip = $177.97 + $197.97 = $375.94
assert.strictEqual(evaluated.pricing.liveGoWildEarlyTotal, 375.94);
// Estimated 24h GoWild window (4 segments * $15.40 = $61.60)
assert.strictEqual(evaluated.pricing.estimated24hGoWildTotal, 61.6);
assert.strictEqual(evaluated.pricing.estimated24hDisclaimer.includes('Estimate only'), true);
// Verdict should flag POOR_ITINERARY because travel hours > destination hours
assert.strictEqual(evaluated.verdictCode, 'POOR_ITINERARY');

// 5. Verify booking URLs contain ftype=GW and ftype=STD
const links = buildFrontierBookingLinks('XNA', 'MIA', '2026-10-29');
assert.ok(links.goWildBookingUrl.includes('ftype=GW'));
assert.ok(links.standardBookingUrl.includes('ftype=STD'));

console.log('✅ All Trip Optimizer & Timezone unit tests passed!');
