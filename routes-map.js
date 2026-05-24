'use strict';

/**
 * Comprehensive Frontier Airlines (F9) route network.
 *
 * This file contains all known Frontier destinations grouped by hub.
 * Used by the skiplag and stay-the-night APIs to search a wider net
 * of candidate connecting cities instead of a hardcoded top-10 list.
 *
 * Last updated: May 2026.  Frontier adjusts routes seasonally —
 * stale entries simply return zero results (no harm).
 */

// Every airport Frontier serves (deduplicated master list)
const ALL_FRONTIER_AIRPORTS = [
  // Major Hubs / Focus Cities
  'DEN', 'MCO', 'LAS', 'ATL', 'MIA', 'DFW', 'PHX', 'PHL', 'TPA', 'MDW',
  'CLE', 'TTN', 'ORD',

  // Domestic destinations
  'ABQ', 'AUS', 'BDL', 'BHM', 'BNA', 'BOI', 'BOS', 'BUF', 'BUR', 'BWI',
  'CHS', 'CID', 'CLE', 'CLT', 'CMH', 'CVG', 'DAL', 'DSM', 'DTW', 'ELP',
  'EWR', 'FAT', 'FLL', 'GRR', 'GSP', 'HOU', 'IAD', 'IAH', 'IND', 'ISP',
  'JAX', 'JFK', 'LGA', 'LGB', 'MCI', 'MEM', 'MKE', 'MSP', 'MSY', 'MYR',
  'OAK', 'OKC', 'OMA', 'ONT', 'ORF', 'PBI', 'PDX', 'PIT', 'PNS', 'PVD',
  'RDU', 'RIC', 'RNO', 'RSW', 'SAN', 'SAT', 'SAV', 'SDF', 'SEA', 'SFO',
  'SJC', 'SLC', 'SMF', 'SNA', 'SRQ', 'STL', 'SYR', 'TUL', 'TUS', 'TYS',
  'VPS', 'XNA',

  // Caribbean & International
  'SJU', 'STT', 'STX',                         // US Virgin Islands / PR
  'CUN', 'SJD', 'PVR', 'GDL',                  // Mexico
  'PUJ', 'SDQ',                                 // Dominican Republic
  'MBJ', 'KIN',                                 // Jamaica
  'SXM',                                        // Sint Maarten
  'AUA',                                        // Aruba
  'NAS',                                        // Bahamas
  'SJO',                                        // Costa Rica
  'SAL',                                        // El Salvador
  'GUA',                                        // Guatemala
  'SAP',                                        // Honduras
  'BOG',                                        // Colombia
];

// Deduplicate
const FRONTIER_DESTINATIONS = [...new Set(ALL_FRONTIER_AIRPORTS)];

/**
 * Hub-specific nonstop route maps.
 * These are the airports reachable nonstop from each hub/focus city.
 * Used to intelligently pick skiplag candidate destinations:
 * e.g. if origin is DEN, we only search cities that DEN has nonstop service to,
 * since a skiplag requires A -> C with a stop at B.
 */
const HUB_ROUTES = {
  DEN: [
    'ABQ', 'ATL', 'AUS', 'BDL', 'BHM', 'BNA', 'BOI', 'BOS', 'BUF', 'BUR',
    'BWI', 'CHS', 'CID', 'CLE', 'CLT', 'CMH', 'CVG', 'DAL', 'DFW', 'DSM',
    'DTW', 'ELP', 'EWR', 'FAT', 'FLL', 'GRR', 'GSP', 'HOU', 'IAD', 'IAH',
    'IND', 'ISP', 'JAX', 'JFK', 'LAS', 'LGA', 'MCO', 'MCI', 'MDW', 'MEM',
    'MIA', 'MKE', 'MSP', 'MSY', 'MYR', 'OAK', 'OKC', 'OMA', 'ONT', 'ORD',
    'ORF', 'PBI', 'PDX', 'PHL', 'PHX', 'PIT', 'PNS', 'PVD', 'RDU', 'RIC',
    'RNO', 'RSW', 'SAN', 'SAT', 'SAV', 'SDF', 'SEA', 'SFO', 'SJC', 'SLC',
    'SMF', 'SNA', 'SRQ', 'STL', 'SYR', 'TPA', 'TTN', 'TUL', 'TUS', 'TYS',
    'VPS', 'XNA',
    // International from DEN
    'CUN', 'SJD', 'PVR', 'SJU', 'PUJ', 'MBJ', 'CID'
  ],
  MCO: [
    'ABQ', 'ATL', 'AUS', 'BDL', 'BHM', 'BNA', 'BOS', 'BUF', 'BWI', 'CHS',
    'CID', 'CLE', 'CLT', 'CMH', 'CVG', 'DEN', 'DFW', 'DSM', 'DTW', 'EWR',
    'GRR', 'GSP', 'IAD', 'IND', 'ISP', 'JFK', 'LAS', 'LGA', 'MCI', 'MDW',
    'MEM', 'MIA', 'MKE', 'MSP', 'MSY', 'OMA', 'ORD', 'PHL', 'PHX', 'PIT',
    'PVD', 'RDU', 'RIC', 'SAN', 'SAT', 'SDF', 'SEA', 'SFO', 'SLC', 'STL',
    'SYR', 'TTN', 'TYS', 'XNA',
    'CUN', 'SJU', 'PUJ', 'SDQ', 'SJO'
  ],
  LAS: [
    'ATL', 'AUS', 'BNA', 'BOI', 'BOS', 'BUR', 'BWI', 'CLE', 'CLT', 'CMH',
    'CVG', 'DEN', 'DFW', 'DTW', 'EWR', 'FLL', 'IAD', 'IAH', 'IND', 'JFK',
    'MCI', 'MCO', 'MDW', 'MIA', 'MKE', 'MSP', 'MSY', 'OAK', 'OMA', 'ORD',
    'PDX', 'PHL', 'PHX', 'PIT', 'RDU', 'SAN', 'SAT', 'SEA', 'SFO', 'SJC',
    'SLC', 'SMF', 'STL', 'TPA', 'TUL', 'TUS',
    'CUN', 'SJD'
  ],
  ATL: [
    'ABQ', 'AUS', 'BDL', 'BOI', 'BOS', 'BUF', 'BWI', 'CHS', 'CLE', 'CLT',
    'CMH', 'CVG', 'DEN', 'DFW', 'DTW', 'ELP', 'EWR', 'FLL', 'IAD', 'IND',
    'ISP', 'JAX', 'JFK', 'LAS', 'LGA', 'MCI', 'MCO', 'MDW', 'MIA', 'MKE',
    'MSP', 'MSY', 'MYR', 'OMA', 'ORD', 'PBI', 'PDX', 'PHL', 'PHX', 'PIT',
    'PNS', 'PVD', 'RDU', 'RIC', 'RSW', 'SAN', 'SAT', 'SAV', 'SDF', 'SEA',
    'SFO', 'SLC', 'SNA', 'SRQ', 'STL', 'SYR', 'TPA', 'TTN', 'TUL', 'TUS',
    'TYS', 'VPS', 'XNA',
    'CUN', 'SJU', 'PUJ', 'MBJ', 'NAS', 'SDQ'
  ],
  MIA: [
    'ATL', 'AUS', 'BDL', 'BOS', 'BWI', 'CLE', 'CLT', 'CMH', 'CVG', 'DEN',
    'DFW', 'DTW', 'EWR', 'IAD', 'IND', 'ISP', 'JFK', 'LAS', 'LGA', 'MCO',
    'MDW', 'MKE', 'MSP', 'ORD', 'PHL', 'PHX', 'PIT', 'PVD', 'RDU', 'SAN',
    'SEA', 'SFO', 'STL', 'TPA', 'TTN',
    'CUN', 'SJU', 'PUJ', 'SDQ', 'BOG', 'GUA', 'SAL', 'SAP', 'SJO', 'MBJ', 'KIN'
  ],
  PHX: [
    'ATL', 'AUS', 'BNA', 'BOI', 'BUR', 'CLE', 'CMH', 'CVG', 'DEN', 'DFW',
    'DTW', 'ELP', 'EWR', 'FLL', 'HOU', 'IAH', 'IND', 'JFK', 'LAS', 'MCI',
    'MCO', 'MDW', 'MIA', 'MKE', 'MSP', 'MSY', 'OAK', 'OMA', 'ORD', 'PDX',
    'PHL', 'PIT', 'RDU', 'SAN', 'SAT', 'SEA', 'SFO', 'SJC', 'SLC', 'SMF',
    'STL', 'TPA', 'TUL', 'TUS',
    'CUN', 'SJD', 'PVR', 'GDL'
  ],
  DFW: [
    'ATL', 'BNA', 'BOS', 'BWI', 'CLE', 'CLT', 'CMH', 'CVG', 'DEN', 'DTW',
    'EWR', 'FLL', 'IAD', 'IND', 'JAX', 'JFK', 'LAS', 'LGA', 'MCI', 'MCO',
    'MDW', 'MIA', 'MKE', 'MSP', 'MSY', 'OMA', 'ORD', 'PHL', 'PHX', 'PIT',
    'RDU', 'SAN', 'SAT', 'SEA', 'SFO', 'SLC', 'STL', 'TPA', 'TUL',
    'CUN', 'SJU', 'PUJ'
  ],
  PHL: [
    'ATL', 'AUS', 'BNA', 'CHS', 'CLE', 'CLT', 'CMH', 'CVG', 'DEN', 'DFW',
    'DTW', 'FLL', 'IAH', 'IND', 'JAX', 'LAS', 'MCI', 'MCO', 'MDW', 'MIA',
    'MKE', 'MSP', 'MSY', 'MYR', 'OMA', 'ORD', 'PBI', 'PHX', 'PIT', 'RDU',
    'RSW', 'SAN', 'SAV', 'SDF', 'SEA', 'SFO', 'SJU', 'SLC', 'SRQ', 'STL',
    'TPA', 'TUS', 'TYS', 'XNA',
    'CUN', 'PUJ', 'SDQ', 'SXM', 'MBJ'
  ],
  TPA: [
    'ATL', 'BDL', 'BOS', 'BUF', 'BWI', 'CLE', 'CLT', 'CMH', 'CVG', 'DEN',
    'DFW', 'DTW', 'EWR', 'IND', 'ISP', 'JFK', 'LAS', 'LGA', 'MCI', 'MDW',
    'MIA', 'MKE', 'MSP', 'ORD', 'PHL', 'PHX', 'PIT', 'PVD', 'RDU', 'SDF',
    'STL', 'SYR', 'TTN', 'XNA',
    'CUN', 'SJU'
  ],
  MDW: [
    'ATL', 'AUS', 'BNA', 'CLE', 'CLT', 'CVG', 'DEN', 'DFW', 'DTW', 'EWR',
    'FLL', 'IND', 'JAX', 'LAS', 'MCI', 'MCO', 'MIA', 'MKE', 'MSP', 'MSY',
    'OMA', 'PHL', 'PHX', 'PIT', 'RDU', 'RSW', 'SAN', 'SAT', 'SDF', 'SEA',
    'SFO', 'SLC', 'STL', 'TPA', 'TUL',
    'CUN', 'SJU', 'PUJ'
  ],
  CLE: [
    'ATL', 'AUS', 'BNA', 'DEN', 'DFW', 'FLL', 'LAS', 'MCO', 'MDW', 'MIA',
    'MSY', 'MYR', 'PBI', 'PHL', 'PHX', 'RSW', 'SAN', 'SFO', 'SJU', 'TPA',
    'CUN', 'PUJ'
  ]
};

/**
 * Get the best candidate destinations for skiplag searches from a given origin.
 *
 * Strategy:
 *  1. If we have a hub route map for the origin, use ALL nonstop destinations
 *     from that hub (minus the real destination and the origin itself).
 *  2. Otherwise, fall back to the full FRONTIER_DESTINATIONS list.
 *
 * We also cap the number of parallel searches to avoid hammering Frontier
 * with too many requests at once.
 *
 * @param {string} origin - IATA code of departure airport
 * @param {string} destination - IATA code of the real destination (exclude it)
 * @param {object} [options]
 * @param {number} [options.maxCandidates=30] - Max cities to search
 * @returns {string[]} Array of IATA codes to search as skiplag targets
 */
function getSkiplagCandidates(origin, destination, options = {}) {
  const { maxCandidates = 30 } = options;
  const originUpper = origin.toUpperCase();
  const destUpper = destination.toUpperCase();

  let pool;
  if (HUB_ROUTES[originUpper]) {
    // We have nonstop data for this hub — use all of its routes
    pool = HUB_ROUTES[originUpper];
  } else {
    // Fallback: use full network; the Frontier API will naturally
    // return empty results for non-existent routes
    pool = FRONTIER_DESTINATIONS;
  }

  const candidates = pool.filter(c => c !== originUpper && c !== destUpper);

  // Prioritize: put major hubs first (higher chance of connecting flights)
  const hubs = ['DEN', 'MCO', 'LAS', 'ATL', 'MIA', 'DFW', 'PHX', 'PHL', 'TPA', 'MDW', 'ORD'];
  const prioritized = [
    ...candidates.filter(c => hubs.includes(c)),
    ...candidates.filter(c => !hubs.includes(c))
  ];

  return prioritized.slice(0, maxCandidates);
}

/**
 * Get stopovers candidate cities — cities that are interesting layover spots.
 * Returns the full list minus origin and destination.
 */
function getStopoverCandidates(origin, destination) {
  return FRONTIER_DESTINATIONS.filter(
    c => c !== origin.toUpperCase() && c !== destination.toUpperCase()
  );
}

module.exports = {
  FRONTIER_DESTINATIONS,
  HUB_ROUTES,
  getSkiplagCandidates,
  getStopoverCandidates
};
