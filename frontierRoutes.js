'use strict';

const fs = require('fs');
const path = require('path');
const { airports } = require('airports-json');

/** URL slug / city label oddities → IATA (scheduled service airports). */
const SLUG_TO_IATA = {
    fayetteville: 'XNA',
    'san-jose-3': 'SJO',
    'cabo-san-lucas': 'SJD',
    cancun: 'CUN',
    cincinnati: 'CVG',
    knoxville: 'TYS',
    'long-island': 'ISP',
    'ontario-ca': 'ONT',
    'orange-county': 'SNA',
    'providence-island': 'PLS',
    'puerto-vallarta': 'PVR',
    raleigh: 'RDU',
    'santiago-de-los-caballeros': 'STI',
    sarasota: 'SRQ',
    'st-maarten': 'SXM',
    'new-york': 'LGA',
    washington: 'DCA',
};

function slugify(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

function airportScore(a) {
    if (a.type === 'large_airport') return 3;
    if (a.type === 'medium_airport') return 2;
    return 1;
}

function buildSlugMaps() {
    const byIata = new Map();
    const slugToAirport = new Map();

    for (const a of airports) {
        if (!a.iata_code || String(a.iata_code).length !== 3 || a.scheduled_service !== 'yes') continue;

        byIata.set(a.iata_code, a);

        const slug = slugify(a.municipality || '');
        if (!slug) continue;

        const prev = slugToAirport.get(slug);
        if (!prev || airportScore(a) > airportScore(prev)) {
            slugToAirport.set(slug, a);
        }
    }

    return { byIata, slugToAirport };
}

function resolveSlug(slug, byIata, slugToAirport) {
    const override = SLUG_TO_IATA[slug];
    if (override) return byIata.get(override);

    let resolved = slugToAirport.get(slug);
    if (resolved) return resolved;

    const trimmed = slug.replace(/-\d+$/, '');
    if (trimmed !== slug) return slugToAirport.get(trimmed);

    return null;
}

function parseFrontierEdges(text, byIata, slugToAirport) {
    const outbound = new Map();

    const re = /flights-from-([a-z0-9-]+)-to-([a-z0-9-]+)\)/gi;
    let m;
    while ((m = re.exec(text))) {
        const oApt = resolveSlug(m[1], byIata, slugToAirport);
        const dApt = resolveSlug(m[2], byIata, slugToAirport);
        if (!oApt || !dApt) continue;

        const oc = oApt.iata_code;
        const dc = dApt.iata_code;

        if (!outbound.has(oc)) outbound.set(oc, new Set());
        outbound.get(oc).add(dc);
    }

    return outbound;
}

function toPublicAirport(record) {
    return {
        code: record.iata_code,
        name: record.name,
        city: record.municipality || '',
        lat: Number(record.latitude_deg),
        lng: Number(record.longitude_deg),
    };
}

/** One IATA code per line; optional supplementary stations (OpenFlights, etc.). */
function loadExtraStationCodes(fileName) {
    const fp = path.join(__dirname, 'data', fileName);
    if (!fs.existsSync(fp)) return [];
    return fs.readFileSync(fp, 'utf8')
        .split(/\r?\n/)
        .map(s => String(s || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3))
        .filter(c => c.length === 3);
}

function buildFrontierRouteModel() {
    const { byIata, slugToAirport } = buildSlugMaps();
    const sitemapPath = path.join(__dirname, 'data', 'frontier-sitemap.txt');
    const text = fs.readFileSync(sitemapPath, 'utf8');
    const outbound = parseFrontierEdges(text, byIata, slugToAirport);

    /** Every city Frontier markets on their city-city sitemap. */
    const networkCodesFromSitemap = new Set();
    for (const [o, dests] of outbound) {
        networkCodesFromSitemap.add(o);
        dests.forEach(d => networkCodesFromSitemap.add(d));
    }

    /**
     * Union in OpenFlightNetwork route endpoints for airline `"Frontier Airlines"`
     * (DB id 2468 in OpenFlights' `routes.dat`). The marketing sitemap tends to
     * be ahead of OSS data, but the reverse occasionally happens — merge both
     * so the datalist autocomplete is as complete as practical without opening
     * a browser automation session.
     */
    const extraFromOpenFlights = loadExtraStationCodes('frontier-openflights-stations.txt');

    /** Superset surfaced to `/api/frontier-airports`. */
    const networkCodes = new Set(networkCodesFromSitemap);
    for (const code of extraFromOpenFlights) networkCodes.add(code);

    /** Only in the OpenFlights file (not reachable from slug edges). */
    const openFlightOnlyCodes = extraFromOpenFlights.filter(c => !networkCodesFromSitemap.has(c));

    function listAirports() {
        const rows = [];
        for (const code of networkCodes) {
            const r = byIata.get(code);
            const outboundCount = outbound.get(code)?.size || 0;
            /* Airport metadata comes from OSS `airports-json`; if unknown,
               still expose the station so travelers can paste the IATA. */
            if (r) {
                rows.push({
                    ...toPublicAirport(r),
                    outboundCount,
                    fromOpenFlightsOnly: !networkCodesFromSitemap.has(code),
                });
            } else {
                rows.push({
                    code,
                    name: `Frontier (${code})`,
                    city: '',
                    lat: null,
                    lng: null,
                    outboundCount,
                    unknownMeta: true,
                    fromOpenFlightsOnly: !networkCodesFromSitemap.has(code),
                });
            }
        }
        rows.sort((a, b) => {
            if (b.outboundCount !== a.outboundCount) return b.outboundCount - a.outboundCount;
            return a.code.localeCompare(b.code);
        });
        return rows;
    }

    /**
     * Origins that have at least one Frontier nonstop **into** `hub`,
     * excluding `hub` itself.
     */
    function inboundOrigins(hub) {
        const origins = [];
        for (const [origin, dests] of outbound) {
            if (origin === hub) continue;
            if (dests.has(hub)) origins.push(origin);
        }
        return origins;
    }

    function getRoutesPayload(originCode) {
        const hub = String(originCode || '').trim().toUpperCase();
        if (!networkCodes.has(hub)) return null;

        const hubRecord = byIata.get(hub);
        if (!hubRecord) return null;

        const destCodes = [...(outbound.get(hub) || [])];
        const incOrigins = inboundOrigins(hub);

        const outboundCount = destCodes.length;
        const inboundCount = incOrigins.length;

        const outboundPorts = destCodes
            .map(c => byIata.get(c))
            .filter(Boolean)
            .map(toPublicAirport);

        const destSet = new Set(destCodes);
        /** Cities that fly nonstop into `hub` where Frontier does not publish `hub → city`. */
        const inboundOnlyPorts = incOrigins
            .filter(code => !destSet.has(code))
            .map(c => byIata.get(c))
            .filter(Boolean)
            .map(toPublicAirport);

        return {
            hub: toPublicAirport(hubRecord),
            outbound: outboundPorts,
            inboundOnly: inboundOnlyPorts,
            stats: {
                /** Matches footer: nonstop spokes out + distinct origins flying in. */
                routesListed: outboundCount + inboundCount,
                outboundCount,
                inboundCount,
            },
        };
    }

    return {
        listAirports,
        getRoutesPayload,
        networkCodes,
        /** Introspection for callers / diagnostics */
        airportStats() {
            return {
                mergedCount: networkCodes.size,
                sitemapCount: networkCodesFromSitemap.size,
                openFlightsMerged: extraFromOpenFlights.length,
                openFlightOnlyMerged: openFlightOnlyCodes.length,
            };
        },
    };
}

let cachedModel = null;

function getFrontierRouteModel() {
    if (!cachedModel) cachedModel = buildFrontierRouteModel();
    return cachedModel;
}

module.exports = {
    buildFrontierRouteModel,
    getFrontierRouteModel,
};


