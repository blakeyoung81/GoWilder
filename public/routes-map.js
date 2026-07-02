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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    FRONTIER_DESTINATIONS,
    HUB_ROUTES,
    getSkiplagCandidates,
    getStopoverCandidates
  };
}

// ────────────────────────────────────────────────────────
// Client-side Leaflet Interactive Map implementation
// ────────────────────────────────────────────────────────
if (typeof window !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    // Check if L (Leaflet) is available
    if (typeof L === 'undefined') {
      console.error('Leaflet library is not loaded');
      return;
    }

    const map = L.map('route-map', {
      center: [39.8283, -98.5795],
      zoom: 4,
      minZoom: 3,
      maxZoom: 10
    });

    // Sleek premium light-mode Positron tiles
    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
      subdomains: 'abcd',
      maxZoom: 20
    }).addTo(map);

    let activeMarkers = [];
    let activeLines = [];
    let allAirports = [];
    let airportsMap = new Map();
    let selectedHub = null;

    // Cache the map globally so that inline onclick handlers can call focusAirport
    window.focusAirport = function(code, lat, lng) {
      if (lat && lng) {
        map.setView([lat, lng], 6);
        // Find and open tooltip/popup for the marker
        activeMarkers.forEach(m => {
          const latLng = m.getLatLng();
          // tolerance check due to floating points
          if (Math.abs(latLng.lat - lat) < 0.001 && Math.abs(latLng.lng - lng) < 0.001) {
            m.openPopup();
          }
        });
      }
    };

    function clearMapLayers() {
      activeMarkers.forEach(m => map.removeLayer(m));
      activeLines.forEach(l => map.removeLayer(l));
      activeMarkers = [];
      activeLines = [];
    }

    function showError(msg) {
      const errPanel = document.getElementById('routes-error');
      if (errPanel) {
        errPanel.textContent = msg;
        errPanel.hidden = false;
      }
    }

    function drawOverviewMap() {
      clearMapLayers();
      allAirports.forEach(a => {
        if (a.lat && a.lng) {
          const marker = L.circleMarker([a.lat, a.lng], {
            radius: 4,
            color: 'rgba(201, 99, 66, 0.45)',
            fillColor: '#C96342',
            fillOpacity: 0.5,
            weight: 1
          }).addTo(map);
          
          marker.bindTooltip(`<strong>${a.city || a.code}</strong> (${a.code})<br>${a.name}`, { direction: 'top', opacity: 0.95 });
          
          marker.on('click', () => {
            const input = document.getElementById('route-origin-input');
            if (input) {
              input.value = a.code;
              loadHubRoutes(a.code);
            }
          });
          activeMarkers.push(marker);
        }
      });
    }

    function loadHubRoutes(hubCode) {
      if (!hubCode) return;
      hubCode = hubCode.trim().toUpperCase();

      const errPanel = document.getElementById('routes-error');
      if (errPanel) errPanel.hidden = true;

      const loadBtn = document.getElementById('route-load-btn');
      if (loadBtn) {
        loadBtn.disabled = true;
        loadBtn.textContent = 'Loading…';
      }

      fetch(`/api/routes?origin=${hubCode}`)
        .then(r => {
          if (!r.ok) {
            return r.json().then(e => { throw new Error(e.error || 'Failed to fetch routes'); });
          }
          return r.json();
        })
        .then(data => {
          selectedHub = hubCode;
          window.lastRoutesPayload = data;
          renderRoutesMap(data);
        })
        .catch(err => {
          console.error('Failed to load routes:', err);
          showError(err.message || 'Failed to load routes for selected hub.');
        })
        .finally(() => {
          if (loadBtn) {
            loadBtn.disabled = false;
            loadBtn.textContent = 'Show routes';
          }
        });
    }

    function renderRoutesMap(payload) {
      clearMapLayers();
      const { hub, outbound, inboundOnly, stats } = payload;

      const footerTitle = document.getElementById('routes-footer-title');
      const footerMeta = document.getElementById('routes-footer-meta');
      const legend = document.getElementById('routes-legend');

      if (footerTitle) footerTitle.textContent = `${hub.city} (${hub.code}) — ${hub.name}`;
      if (footerMeta) footerMeta.textContent = `${stats.outboundCount} nonstop spokes outbound, ${stats.inboundCount} inbound-only spokes`;
      if (legend) legend.hidden = false;

      const boundsGroup = [];

      // Draw Hub Marker
      if (hub.lat && hub.lng) {
        const hubMarker = L.circleMarker([hub.lat, hub.lng], {
          radius: 9,
          color: '#DC2626',
          fillColor: '#EF4444',
          fillOpacity: 0.9,
          weight: 2
        }).addTo(map);
        hubMarker.bindTooltip(`Selected Hub: ${hub.city} (${hub.code})`, { permanent: true, direction: 'top', className: 'hub-tooltip' });
        activeMarkers.push(hubMarker);
        boundsGroup.push([hub.lat, hub.lng]);
      }

      const showOut = document.getElementById('toggle-layer-out')?.checked !== false;
      const showIn = document.getElementById('toggle-layer-in')?.checked !== false;

      // Draw Outbound Spokes
      if (showOut) {
        outbound.forEach(dest => {
          if (dest.lat && dest.lng && hub.lat && hub.lng) {
            const line = L.polyline([[hub.lat, hub.lng], [dest.lat, dest.lng]], {
              color: '#2E7D32',
              weight: 1.5,
              opacity: 0.5
            }).addTo(map);
            
            line.on('mouseover', () => line.setStyle({ weight: 3, opacity: 0.8, color: '#C96342' }));
            line.on('mouseout', () => line.setStyle({ weight: 1.5, opacity: 0.5, color: '#2E7D32' }));
            activeLines.push(line);

            const marker = L.circleMarker([dest.lat, dest.lng], {
              radius: 5.5,
              color: '#2E7D32',
              fillColor: '#4CAF50',
              fillOpacity: 0.8,
              weight: 1.5
            }).addTo(map);

            const popupHtml = `
              <div style="font-family:'Outfit',sans-serif;font-size:13px;padding:2px;">
                <strong>${dest.city} (${dest.code})</strong><br>
                Nonstop from ${hub.code}<br>
                <a href="cheapest.html?origin=${hub.code}&destination=${dest.code}" style="color:#C96342;font-weight:600;text-decoration:none;margin-top:6px;display:inline-block;">Find Cheapest Month Fares →</a>
              </div>
            `;
            marker.bindPopup(popupHtml);
            marker.bindTooltip(`${dest.city} (${dest.code})`, { direction: 'top', opacity: 0.9 });
            activeMarkers.push(marker);
            boundsGroup.push([dest.lat, dest.lng]);
          }
        });
      }

      // Draw Inbound Only Spokes
      if (showIn) {
        inboundOnly.forEach(dest => {
          if (dest.lat && dest.lng && hub.lat && hub.lng) {
            const line = L.polyline([[dest.lat, dest.lng], [hub.lat, hub.lng]], {
              color: '#C96342',
              weight: 1.5,
              opacity: 0.5,
              dashArray: '4, 4'
            }).addTo(map);

            line.on('mouseover', () => line.setStyle({ weight: 3, opacity: 0.8 }));
            line.on('mouseout', () => line.setStyle({ weight: 1.5, opacity: 0.5 }));
            activeLines.push(line);

            const marker = L.circleMarker([dest.lat, dest.lng], {
              radius: 4.5,
              color: '#C96342',
              fillColor: '#E88261',
              fillOpacity: 0.7,
              weight: 1.5
            }).addTo(map);

            const popupHtml = `
              <div style="font-family:'Outfit',sans-serif;font-size:13px;padding:2px;">
                <strong>${dest.city} (${dest.code})</strong><br>
                Inbound to ${hub.code} only<br>
                <a href="cheapest.html?origin=${dest.code}&destination=${hub.code}" style="color:#C96342;font-weight:600;text-decoration:none;margin-top:6px;display:inline-block;">Find Inbound Fares →</a>
              </div>
            `;
            marker.bindPopup(popupHtml);
            marker.bindTooltip(`${dest.city} (${dest.code})`, { direction: 'top', opacity: 0.9 });
            activeMarkers.push(marker);
            boundsGroup.push([dest.lat, dest.lng]);
          }
        });
      }

      if (boundsGroup.length > 0) {
        map.fitBounds(L.latLngBounds(boundsGroup), { padding: [30, 30], maxZoom: 6 });
      }

      renderSidebarLists(payload);
    }

    function renderSidebarLists(payload) {
      const { hub, outbound, inboundOnly } = payload;

      const outList = document.getElementById('routes-list-out');
      const inList = document.getElementById('routes-list-in');
      const outCount = document.getElementById('routes-count-out');
      const inCount = document.getElementById('routes-count-in');

      const filterVal = document.getElementById('routes-list-filter')?.value.trim().toLowerCase() || '';

      const filterApts = (list) => {
        if (!filterVal) return list;
        return list.filter(a =>
          a.code.toLowerCase().includes(filterVal) ||
          (a.city && a.city.toLowerCase().includes(filterVal)) ||
          (a.name && a.name.toLowerCase().includes(filterVal))
        );
      };

      const filteredOut = filterApts(outbound);
      const filteredIn = filterApts(inboundOnly);

      if (outCount) outCount.textContent = filteredOut.length;
      if (inCount) inCount.textContent = filteredIn.length;

      const buildItemHtml = (dest, isInbound) => {
        const originVal = isInbound ? dest.code : hub.code;
        const destVal = isInbound ? hub.code : dest.code;
        return `
          <li class="routes-airport-item" data-code="${dest.code}">
            <button class="routes-airport-focus" type="button" onclick="focusAirport('${dest.code}', ${dest.lat}, ${dest.lng})">
              <div class="routes-airport-item__code">${dest.code}</div>
              <div class="routes-airport-item__city">${dest.city} - ${dest.name}</div>
            </button>
            <a class="routes-fares-link" href="cheapest.html?origin=${originVal}&destination=${destVal}">Find Fares</a>
          </li>
        `;
      };

      if (outList) outList.innerHTML = filteredOut.map(a => buildItemHtml(a, false)).join('');
      if (inList) inList.innerHTML = filteredIn.map(a => buildItemHtml(a, true)).join('');
    }

    // Bind event listeners
    const loadBtn = document.getElementById('route-load-btn');
    if (loadBtn) {
      loadBtn.addEventListener('click', () => {
        const input = document.getElementById('route-origin-input');
        if (input) loadHubRoutes(input.value);
      });
    }

    const input = document.getElementById('route-origin-input');
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') loadHubRoutes(input.value);
      });
    }

    const filterInput = document.getElementById('routes-list-filter');
    if (filterInput) {
      filterInput.addEventListener('input', () => {
        if (window.lastRoutesPayload) {
          renderSidebarLists(window.lastRoutesPayload);
        }
      });
    }

    ['toggle-layer-out', 'toggle-layer-in'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', () => {
          if (window.lastRoutesPayload) renderRoutesMap(window.lastRoutesPayload);
        });
      }
    });

    const clearBtn = document.getElementById('routes-clear-btn');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        const input = document.getElementById('route-origin-input');
        if (input) input.value = '';
        selectedHub = null;
        window.lastRoutesPayload = null;
        drawOverviewMap();
        map.setView([39.8283, -98.5795], 4);
        
        const footerTitle = document.getElementById('routes-footer-title');
        const footerMeta = document.getElementById('routes-footer-meta');
        const legend = document.getElementById('routes-legend');
        if (footerTitle) footerTitle.textContent = 'All Frontier Stations';
        if (footerMeta) footerMeta.textContent = `Click any station dot to load its nonstop spoke network.`;
        if (legend) legend.hidden = true;
        
        if (document.getElementById('routes-list-out')) document.getElementById('routes-list-out').innerHTML = '';
        if (document.getElementById('routes-list-in')) document.getElementById('routes-list-in').innerHTML = '';
        if (document.getElementById('routes-count-out')) document.getElementById('routes-count-out').textContent = '0';
        if (document.getElementById('routes-count-in')) document.getElementById('routes-count-in').textContent = '0';
      });
    }

    // Load initial data
    fetch('/api/frontier-airports')
      .then(r => r.json())
      .then(data => {
        allAirports = data.airports || [];
        allAirports.forEach(a => airportsMap.set(a.code, a));

        const dl = document.getElementById('frontier-airport-list');
        if (dl) {
          dl.innerHTML = allAirports.map(a => `
            <option value="${a.code}">${a.city || ''} (${a.code}) - ${a.name || ''}</option>
          `).join('');
        }

        drawOverviewMap();
        loadHubRoutes('DEN');
        if (input) input.value = 'DEN';
      })
      .catch(err => {
        console.error('Failed to load airports:', err);
        showError('Failed to load airport autocomplete list.');
      });
  });
}
