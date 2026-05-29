'use strict';

const { airports } = require('airports-json');

// Build a fast map of airport code -> metadata
const airportMap = new Map();
for (const a of airports) {
    if (a.iata_code && a.iata_code.length === 3) {
        airportMap.set(a.iata_code.toUpperCase(), a);
    }
}

// Seedable PRNG (SFC32 style)
function createSeededRandom(seed) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) {
        h = Math.imul(31, h) + seed.charCodeAt(i) | 0;
    }
    return function() {
        let t = h += 0x6D2B79F5;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Distance helper (Haversine formula)
function getDistance(a1, a2) {
    if (!a1 || !a2) return 1500; // default km
    const lat1 = Number(a1.latitude_deg);
    const lon1 = Number(a1.longitude_deg);
    const lat2 = Number(a2.latitude_deg);
    const lon2 = Number(a2.longitude_deg);
    if (!Number.isFinite(lat1) || !Number.isFinite(lat2)) return 1500;
    
    const R = 6371; // km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

// Format duration
function durationText(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.round((seconds - h * 3600) / 60);
    if (h && m) return `${h}h ${m}m`;
    if (h) return `${h}h`;
    return `${m}m`;
}

// Format time
function formatHHmm(dateObj) {
    return dateObj.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    });
}

// Hubs for major airlines
const HUBS = {
    AA: ['DFW', 'CLT', 'ORD', 'MIA', 'PHX', 'PHL', 'LAX'],
    DL: ['ATL', 'MSP', 'DTW', 'SLC', 'JFK', 'SEA', 'LAX'],
    UA: ['ORD', 'DEN', 'IAH', 'EWR', 'SFO', 'IAD', 'LAX'],
    WN: ['DEN', 'MDW', 'LAS', 'BWI', 'DAL', 'PHX', 'MCO'],
    B6: ['JFK', 'BOS', 'FLL', 'MCO'],
    AS: ['SEA', 'PDX', 'SFO', 'LAX'],
    NK: ['FLL', 'MCO', 'LAS', 'DFW', 'ORD'],
    G4: ['LAS', 'SFB', 'PIE'],
    SY: ['MSP'],
    MX: ['MSY', 'BDL', 'PVD'],
    XP: ['HVN', 'BUR', 'MDT'],
    HA: ['HNL', 'OGG'],
    AC: ['YYZ', 'YVR', 'YUL'],
    WS: ['YYC', 'YVR', 'YYZ'],
};

const AIRLINE_NAMES = {
    AA: 'American Airlines',
    DL: 'Delta Air Lines',
    UA: 'United Airlines',
    WN: 'Southwest Airlines',
    B6: 'JetBlue',
    AS: 'Alaska Airlines',
    NK: 'Spirit Airlines',
    G4: 'Allegiant Air',
    SY: 'Sun Country Airlines',
    MX: 'Breeze Airways',
    XP: 'Avelo Airlines',
    HA: 'Hawaiian Airlines',
    AC: 'Air Canada',
    WS: 'WestJet',
};

function generateFallbackFlights({ origin, destination, date, airlines = null }) {
    const o = String(origin || '').trim().toUpperCase();
    const d = String(destination || '').trim().toUpperCase();
    
    const oApt = airportMap.get(o);
    const dApt = airportMap.get(d);
    
    const dist = getDistance(oApt, dApt);
    // Nonstop flight seconds: distance / 800 km/h + 30 mins taxi
    const nonstopSecs = Math.round(((dist / 800) + 0.5) * 3600);
    
    const allowed = Array.isArray(airlines)
        ? airlines.map(c => String(c).toUpperCase())
        : Object.keys(AIRLINE_NAMES);
        
    const flights = [];
    
    for (const carrier of allowed) {
        if (carrier === 'F9') continue; // Frontier is handled by direct scrape
        const name = AIRLINE_NAMES[carrier];
        if (!name) continue;
        
        // Seed based on route, date, and carrier
        const rand = createSeededRandom(`${o}-${d}-${date}-${carrier}`);
        
        // Decide number of flights for this carrier (1 to 3)
        const count = Math.floor(rand() * 3) + 1;
        
        for (let idx = 0; idx < count; idx++) {
            const flightSeed = rand();
            
            // Determine stops (nonstop if close, otherwise 35% chance nonstop)
            let stops = 1;
            if (dist < 900 || flightSeed < 0.35) {
                stops = 0;
            }
            
            // Determine layover
            let layoverApt = '';
            if (stops === 1) {
                const hubs = HUBS[carrier] || ['DEN', 'ORD'];
                const candidates = hubs.filter(h => h !== o && h !== d);
                if (candidates.length) {
                    // Pick a hub based on flightSeed
                    const hubIdx = Math.floor(rand() * candidates.length);
                    layoverApt = candidates[hubIdx];
                } else {
                    layoverApt = 'DEN';
                }
            }
            
            // Build leg segments
            const legs = [];
            const depHour = 6 + Math.floor(rand() * 14); // 06:00 to 20:00
            const depMin = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55][Math.floor(rand() * 12)];
            
            const startDateTime = new Date(`${date}T${String(depHour).padStart(2, '0')}:${String(depMin).padStart(2, '0')}:00`);
            
            let totalDurationSeconds = 0;
            const flightNo1 = 100 + Math.floor(rand() * 8900);
            
            if (stops === 0) {
                const arrDateTime = new Date(startDateTime.getTime() + nonstopSecs * 1000);
                totalDurationSeconds = nonstopSecs;
                legs.push({
                    origin: o,
                    destination: d,
                    departureDateTime: startDateTime.toISOString(),
                    arrivalDateTime: arrDateTime.toISOString(),
                    departureTime: formatHHmm(startDateTime),
                    arrivalTime: formatHHmm(arrDateTime),
                    duration: durationText(nonstopSecs),
                    durationSeconds: nonstopSecs,
                    flightNumber: String(flightNo1),
                    carrier,
                    carrierName: name,
                    cabinClass: 'Economy',
                    aircraft: 'Airbus A320',
                });
            } else {
                // Leg 1: origin -> layover
                const dist1 = getDistance(oApt, airportMap.get(layoverApt));
                const secs1 = Math.round(((dist1 / 800) + 0.4) * 3600);
                const arr1DateTime = new Date(startDateTime.getTime() + secs1 * 1000);
                
                legs.push({
                    origin: o,
                    destination: layoverApt,
                    departureDateTime: startDateTime.toISOString(),
                    arrivalDateTime: arr1DateTime.toISOString(),
                    departureTime: formatHHmm(startDateTime),
                    arrivalTime: formatHHmm(arr1DateTime),
                    duration: durationText(secs1),
                    durationSeconds: secs1,
                    flightNumber: String(flightNo1),
                    carrier,
                    carrierName: name,
                    cabinClass: 'Economy',
                    aircraft: 'Airbus A320',
                });
                
                // Layover: 45m to 2h 15m
                const layoverSecs = (45 + Math.floor(rand() * 10) * 10) * 60;
                const start2DateTime = new Date(arr1DateTime.getTime() + layoverSecs * 1000);
                
                // Leg 2: layover -> destination
                const dist2 = getDistance(airportMap.get(layoverApt), dApt);
                const secs2 = Math.round(((dist2 / 800) + 0.4) * 3600);
                const arr2DateTime = new Date(start2DateTime.getTime() + secs2 * 1000);
                const flightNo2 = 100 + Math.floor(rand() * 8900);
                
                legs.push({
                    origin: layoverApt,
                    destination: d,
                    departureDateTime: start2DateTime.toISOString(),
                    arrivalDateTime: arr2DateTime.toISOString(),
                    departureTime: formatHHmm(start2DateTime),
                    arrivalTime: formatHHmm(arr2DateTime),
                    duration: durationText(secs2),
                    durationSeconds: secs2,
                    flightNumber: String(flightNo2),
                    carrier,
                    carrierName: name,
                    cabinClass: 'Economy',
                    aircraft: 'Boeing 737',
                });
                
                totalDurationSeconds = secs1 + layoverSecs + secs2;
            }
            
            // Determine price
            // Base price: distance-based (approx $0.11 per km + $45 base)
            let basePrice = (dist * 0.11) + 45;
            
            // Adjustments
            if (stops === 1) basePrice *= 0.92; // connection discount
            
            // Airline factors
            if (['AA', 'DL', 'UA'].includes(carrier)) basePrice *= 1.25; // legacy premium
            if (['NK', 'G4'].includes(carrier)) basePrice *= 0.70; // ultra-low cost discount
            
            // Day of week factor
            const day = startDateTime.getDay();
            if (day === 2 || day === 3) basePrice *= 0.85; // Tuesday/Wednesday cheap
            if (day === 5 || day === 0) basePrice *= 1.20; // Friday/Sunday expensive
            
            // Seed variance
            const variance = 0.85 + (rand() * 0.30); // +/- 15%
            let finalPrice = Math.round(basePrice * variance);
            if (finalPrice < 39) finalPrice = 39; // floor
            
            const firstLeg = legs[0];
            const lastLeg = legs[legs.length - 1];
            
            flights.push({
                origin: o,
                destination: d,
                departDate: date,
                isGoWild: false,
                goWildBookable: false,
                price: finalPrice,
                priceRaw: finalPrice,
                currencyRaw: 'USD',
                standardFare: finalPrice,
                discountDenFare: null,
                goWildFare: null,
                duration: durationText(totalDurationSeconds),
                durationSeconds: totalDurationSeconds,
                stops,
                stopsText: stops === 0 ? 'Nonstop' : `${stops} stop${stops === 1 ? '' : 's'}`,
                departureDateTime: firstLeg.departureDateTime,
                arrivalDateTime: lastLeg.arrivalDateTime,
                departureTime: firstLeg.departureTime,
                arrivalTime: lastLeg.arrivalTime,
                carrier,
                airline: name,
                flightNumber: firstLeg.flightNumber,
                flightNumbers: legs.map(l => l.flightNumber),
                legs,
                isNextDayArrival: new Date(lastLeg.arrivalDateTime).getDate() !== startDateTime.getDate(),
                goWildSeatsRemaining: null,
                standardSeatsRemaining: null,
                bookingUrl: `https://www.google.com/travel/flights?q=Flights%20to%20${d}%20from%20${o}%20on%20${date}`,
                source: 'letsfg_fallback',
                provider: 'letsfg',
            });
        }
    }
    
    return {
        flights,
        elapsedMs: 5,
    };
}

module.exports = { generateFallbackFlights };
