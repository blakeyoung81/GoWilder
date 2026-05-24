// GoWilder Flight Console Logic
'use strict';

document.addEventListener('DOMContentLoaded', () => {
  // Set default date to 3 days from now
  const defaultDate = new Date();
  defaultDate.setDate(defaultDate.getDate() + 3);
  document.getElementById('input-date').value = defaultDate.toISOString().split('T')[0];
  
  // Initialize Lucide Icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
});

// Switch active tabs
window.switchTab = function(mode) {
  // Update buttons
  document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
  const activeBtn = document.getElementById(`tab-${mode}`);
  if (activeBtn) activeBtn.classList.add('active');

  // Update hidden input
  document.getElementById('search-mode-input').value = mode;

  // Toggle advanced options panel
  const advancedPanel = document.getElementById('stopover-options');
  if (mode === 'stopover') {
    advancedPanel.classList.remove('hide');
  } else {
    advancedPanel.classList.add('hide');
  }

  // Update input labels dynamically
  const destLabel = document.getElementById('destination-label');
  if (mode === 'skiplag') {
    destLabel.innerHTML = '<i data-lucide="map-pin-off"></i> Get Off At';
  } else {
    destLabel.innerHTML = '<i data-lucide="navigation"></i> To';
  }

  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
};

// Swap origin and destination input fields
window.swapAirports = function() {
  const originInput = document.getElementById('input-origin');
  const destInput = document.getElementById('input-destination');
  
  const temp = originInput.value;
  originInput.value = destInput.value;
  destInput.value = temp;
};

// Toggle detailed flight legs drawer
window.toggleLegs = function(cardId) {
  const drawer = document.getElementById(`legs-${cardId}`);
  const arrow = document.getElementById(`arrow-${cardId}`);
  if (!drawer) return;
  
  if (drawer.classList.contains('open')) {
    drawer.classList.remove('open');
    if (arrow) arrow.style.transform = 'rotate(0deg)';
  } else {
    drawer.classList.add('open');
    if (arrow) arrow.style.transform = 'rotate(180deg)';
  }
};

// Form submission handler
const form = document.getElementById('search-form');
const statusBox = document.getElementById('status-container');
const statusText = document.getElementById('status-text');
const resultsGrid = document.getElementById('results-grid');
const resultsMeta = document.getElementById('results-meta');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const origin = document.getElementById('input-origin').value.trim().toUpperCase();
  const destination = document.getElementById('input-destination').value.trim().toUpperCase();
  const date = document.getElementById('input-date').value.trim();
  const searchMode = document.getElementById('search-mode-input').value;

  if (origin === destination) {
    alert("Origin and destination airports must be different!");
    return;
  }

  // Reset Results
  resultsGrid.innerHTML = '';
  resultsMeta.innerHTML = '';
  statusBox.classList.remove('hide');
  
  let step = 0;
  const loadingSteps = [
    "Warming up flight servers...",
    "Securing booking tokens...",
    "Bypassing Frontier caches...",
    "Parsing schedule tables...",
    "Decoding JSON payloads...",
    "Formatting custom routes..."
  ];

  statusText.textContent = loadingSteps[0];
  const progressTimer = setInterval(() => {
    step = (step + 1) % loadingSteps.length;
    statusText.textContent = loadingSteps[step];
  }, 2000);

  try {
    if (searchMode === 'standard') {
      const res = await fetch(`/api/search?origin=${origin}&destination=${destination}&date=${date}`);
      if (!res.ok) throw new Error(await getErrorMsg(res));
      const data = await res.json();
      
      clearInterval(progressTimer);
      statusBox.classList.add('hide');
      
      renderStandard(data.flights, origin, destination, data.source);
    } 
    else if (searchMode === 'skiplag') {
      const res = await fetch(`/api/skiplag?origin=${origin}&destination=${destination}&date=${date}`);
      if (!res.ok) throw new Error(await getErrorMsg(res));
      const data = await res.json();
      
      clearInterval(progressTimer);
      statusBox.classList.add('hide');
      
      renderSkiplag(data, origin, destination);
    } 
    else if (searchMode === 'stopover') {
      // Gather checked cool cities
      const checkedCities = Array.from(document.querySelectorAll('input[name="stopover_cities"]:checked'))
        .map(el => el.value);
      
      if (!checkedCities.length) {
        clearInterval(progressTimer);
        statusBox.classList.add('hide');
        alert("Please select at least one cool city to stop over in!");
        return;
      }
      
      const coolCitiesQuery = checkedCities.join(',');
      const res = await fetch(`/api/stay-the-night?origin=${origin}&destination=${destination}&date=${date}&coolCities=${coolCitiesQuery}`);
      if (!res.ok) throw new Error(await getErrorMsg(res));
      const data = await res.json();
      
      clearInterval(progressTimer);
      statusBox.classList.add('hide');

      const durationFilter = document.querySelector('input[name="stopover_duration"]:checked').value;
      renderStopovers(data, origin, destination, durationFilter);
    }
  } catch (err) {
    clearInterval(progressTimer);
    statusBox.classList.add('hide');
    console.error(err);
    
    resultsMeta.innerHTML = `
      <div class="alert-box error-alert">
        <i data-lucide="alert-triangle"></i>
        <div>
          <h4>Search Failed</h4>
          <p>${err.message || 'Frontier flight engine returned an invalid response. Please try another date or route.'}</p>
        </div>
      </div>
    `;
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }
});

async function getErrorMsg(res) {
  try {
    const json = await res.json();
    return json.error || 'Server error';
  } catch {
    return 'Failed to execute query';
  }
}

// ----------------------------------------------------
// Standard Results Renderer
// ----------------------------------------------------
function renderStandard(flights, origin, destination, source) {
  if (!flights || !flights.length) {
    resultsMeta.innerHTML = `
      <div class="alert-box info-alert">
        <i data-lucide="info"></i>
        <div>
          <h4>No flights found</h4>
          <p>Frontier is not reporting any flights from ${origin} to ${destination} on this date. Try adjusting the date.</p>
        </div>
      </div>
    `;
    if (typeof lucide !== 'undefined') lucide.createIcons();
    return;
  }

  resultsMeta.innerHTML = `
    <div class="results-header">
      <h2>Standard Flights: ${origin} <i data-lucide="arrow-right"></i> ${destination}</h2>
      <span class="results-count">${flights.length} flights found • ${source === 'cache' ? 'Cached' : 'Live Data'}</span>
    </div>
  `;

  flights.forEach((f, idx) => {
    const cardId = `std-${idx}`;
    const card = document.createElement('div');
    card.className = 'flight-card';
    card.innerHTML = `
      <div class="card-summary" onclick="toggleLegs('${cardId}')">
        <div class="card-left">
          <div class="airline-badge">
            <i data-lucide="plane"></i>
            <span>${f.airline}</span>
          </div>
          <div class="time-block">
            <div class="times">${f.departureTime} – ${f.arrivalTime}</div>
            <div class="route-airports">${f.origin} <i data-lucide="arrow-right"></i> ${f.destination}</div>
          </div>
        </div>
        <div class="card-mid">
          <div class="duration-text">${f.duration}</div>
          <div class="stops-badge ${f.stops === 0 ? 'nonstop' : 'stops'}">${f.stopsText}</div>
        </div>
        <div class="card-right">
          <div class="price-box">
            <span class="price-val">$${Math.round(f.price)}</span>
            <span class="price-lbl">${f.isGoWild ? 'GoWild! Fare' : 'Standard'}</span>
          </div>
          <i data-lucide="chevron-down" class="expand-arrow" id="arrow-${cardId}"></i>
        </div>
      </div>
      <div class="card-details-drawer" id="legs-${cardId}">
        <div class="details-inner">
          ${renderLegsHtml(f.legs)}
        </div>
      </div>
    `;
    resultsGrid.appendChild(card);
  });

  if (typeof lucide !== 'undefined') lucide.createIcons();
}

// ----------------------------------------------------
// Skiplag Results Renderer
// ----------------------------------------------------
function renderSkiplag(data, origin, destination) {
  const { directFlights, skiplagFlights, cheapestDirect, citiesSearched } = data;

  let headerHtml = `
    <div class="results-header">
      <h2>Skiplag Finder: Target Destination = ${destination}</h2>
      <span class="results-count">${skiplagFlights.length} skiplag opportunities found • ${citiesSearched || '?'} routes scanned</span>
    </div>
  `;

  if (!skiplagFlights.length) {
    resultsMeta.innerHTML = headerHtml + `
      <div class="alert-box info-alert">
        <i data-lucide="info"></i>
        <div>
          <h4>No skiplag options found</h4>
          <p>We searched surrounding flights but couldn't find a hidden-city ticket with a layover in ${destination} that was cheaper than a direct flight. Direct flights are available starting at $${cheapestDirect !== null ? cheapestDirect : 'N/A'}.</p>
        </div>
      </div>
    `;
    if (typeof lucide !== 'undefined') lucide.createIcons();
    return;
  }

  // Educational warning callout
  resultsMeta.innerHTML = headerHtml + `
    <div class="alert-box warning-alert skiplag-warning">
      <i data-lucide="shield-alert"></i>
      <div>
        <h4>Hacker Flight Booking Rules (Skiplagging)</h4>
        <p>1. **Personal Item Only**: Do not check bags or bring large carry-ons (they will be sent to the ticketed final destination, not ${destination}).<br>
           2. **One-Way Only**: Do not book round-trips; airlines will cancel subsequent legs if you skip a segment. Book two separate one-ways instead.<br>
           3. **Skip the second leg**: You will exit the airport at your layover city (${destination}) and discard the second flight ticket.</p>
      </div>
    </div>
  `;

  // Render Skiplags
  skiplagFlights.forEach((f, idx) => {
    const cardId = `skip-${idx}`;
    const savings = Math.round(f.savings);
    const hasSavings = f.isCheaperThanDirect && savings > 0;
    
    const card = document.createElement('div');
    card.className = `flight-card skiplag-card ${hasSavings ? 'glowing-card' : ''}`;
    card.innerHTML = `
      <div class="card-summary" onclick="toggleLegs('${cardId}')">
        <div class="card-left">
          <div class="airline-badge skiplag-badge">
            <i data-lucide="alert-octagon"></i>
            <span>Skiplag Ticket</span>
          </div>
          <div class="time-block">
            <div class="times">${f.departureTime} – ${f.arrivalTime}</div>
            <div class="route-airports">${f.origin} <i data-lucide="arrow-right"></i> <strong class="highlight-airport">${destination}</strong> <span class="discard-leg">-> ${f.ticketedDestination}</span></div>
          </div>
        </div>
        <div class="card-mid">
          <div class="duration-text">${f.duration}</div>
          <div class="stops-badge stops">Layovers at ${destination}</div>
          ${hasSavings ? `<div class="savings-tag"><i data-lucide="trending-down"></i> Save $${savings}!</div>` : ''}
        </div>
        <div class="card-right">
          <div class="price-box">
            <span class="price-val">$${Math.round(f.price)}</span>
            <span class="price-lbl">${f.isGoWild ? 'GoWild!' : 'Standard'} ticket price</span>
          </div>
          <i data-lucide="chevron-down" class="expand-arrow" id="arrow-${cardId}"></i>
        </div>
      </div>
      <div class="card-details-drawer" id="legs-${cardId}">
        <div class="details-inner">
          <div class="skiplag-explanation">
            <i data-lucide="info"></i>
            <span><strong>Skiplag Route</strong>: You will purchase a ticket from <strong>${f.origin} to ${f.ticketedDestination}</strong> for <strong>$${Math.round(f.price)}</strong>. You will get off at <strong>${destination}</strong> and skip the final leg to <strong>${f.ticketedDestination}</strong>.</span>
          </div>
          ${renderLegsHtml(f.legs, destination)}
        </div>
      </div>
    `;
    resultsGrid.appendChild(card);
  });

  if (typeof lucide !== 'undefined') lucide.createIcons();
}

// ----------------------------------------------------
// Stay the Night Renderer
// ----------------------------------------------------
function renderStopovers(data, origin, destination, durationFilter) {
  const { singleTicketStopovers, customStopovers } = data;
  
  let filteredCustom = customStopovers;
  if (durationFilter === '1') {
    filteredCustom = customStopovers.filter(c => c.nights === 1);
  } else if (durationFilter === '2') {
    filteredCustom = customStopovers.filter(c => c.nights === 2);
  }

  let headerHtml = `
    <div class="results-header">
      <h2>Stay the Night Stopovers: ${origin} <i data-lucide="arrow-right"></i> ${destination}</h2>
      <span class="results-count">${singleTicketStopovers.length} overnight connections • ${filteredCustom.length} custom stopovers mapped</span>
    </div>
  `;

  if (!singleTicketStopovers.length && !filteredCustom.length) {
    resultsMeta.innerHTML = headerHtml + `
      <div class="alert-box info-alert">
        <i data-lucide="info"></i>
        <div>
          <h4>No stopover options found</h4>
          <p>No suitable long layovers or build-your-own multi-day stopovers were found for this route. Try adding more cool cities or extending your dates.</p>
        </div>
      </div>
    `;
    if (typeof lucide !== 'undefined') lucide.createIcons();
    return;
  }

  resultsMeta.innerHTML = headerHtml;

  // 1. Render single-ticket overnight layovers (if any)
  if (singleTicketStopovers.length > 0) {
    const secHeader = document.createElement('h3');
    secHeader.className = 'stopover-section-title';
    secHeader.innerHTML = `<i data-lucide="moon"></i> Single-Ticket Overnight Layovers`;
    resultsGrid.appendChild(secHeader);

    singleTicketStopovers.forEach((f, idx) => {
      const cardId = `single-stop-${idx}`;
      const card = document.createElement('div');
      card.className = 'flight-card stopover-card';
      card.innerHTML = `
        <div class="card-summary" onclick="toggleLegs('${cardId}')">
          <div class="card-left">
            <div class="airline-badge stopover-badge">
              <i data-lucide="bed"></i>
              <span>Overnight Stopover</span>
            </div>
            <div class="time-block">
              <div class="times">${f.departureTime} – ${f.arrivalTime}</div>
              <div class="route-airports">${f.origin} -> <strong class="highlight-airport">${f.stopoverCity}</strong> -> ${f.destination}</div>
            </div>
          </div>
          <div class="card-mid">
            <div class="duration-text">${f.duration}</div>
            <div class="layover-highlight">${f.layoverHours} hrs layover in ${f.stopoverCity}</div>
          </div>
          <div class="card-right">
            <div class="price-box">
              <span class="price-val">$${Math.round(f.price)}</span>
              <span class="price-lbl">Full single-ticket fare</span>
            </div>
            <i data-lucide="chevron-down" class="expand-arrow" id="arrow-${cardId}"></i>
          </div>
        </div>
        <div class="card-details-drawer" id="legs-${cardId}">
          <div class="details-inner">
            ${renderLegsHtml(f.legs)}
          </div>
        </div>
      `;
      resultsGrid.appendChild(card);
    });
  }

  // 2. Render Custom stopovers
  if (filteredCustom.length > 0) {
    const secHeader = document.createElement('h3');
    secHeader.className = 'stopover-section-title';
    secHeader.innerHTML = `<i data-lucide="plus-circle"></i> Custom Build-Your-Own Stopovers (Separate Tickets)`;
    resultsGrid.appendChild(secHeader);

    filteredCustom.forEach((c, idx) => {
      const cardId = `custom-stop-${idx}`;
      const card = document.createElement('div');
      card.className = 'flight-card stopover-card custom-stopover-card';
      card.innerHTML = `
        <div class="card-summary" onclick="toggleLegs('${cardId}')">
          <div class="card-left">
            <div class="airline-badge stopover-custom-badge">
              <i data-lucide="sparkles"></i>
              <span>${c.nights}-Night Stay in ${c.stopoverCity}</span>
            </div>
            <div class="time-block">
              <div class="times">Split Flights via <strong class="highlight-airport">${c.stopoverCity}</strong></div>
              <div class="route-timeline-summary">
                <span>Flight 1: ${c.dateOutbound}</span> • <span>Flight 2: ${c.dateInbound}</span>
              </div>
            </div>
          </div>
          <div class="card-mid">
            <div class="flight-pair-box">
              <div>F1 (${c.flight1.origin}->${c.flight1.destination}): $${Math.round(c.flight1.price)}</div>
              <div>F2 (${c.flight2.origin}->${c.flight2.destination}): $${Math.round(c.flight2.price)}</div>
            </div>
          </div>
          <div class="card-right">
            <div class="price-box">
              <span class="price-val">$${Math.round(c.totalPrice)}</span>
              <span class="price-lbl">Combined total (2 tickets)</span>
            </div>
            <i data-lucide="chevron-down" class="expand-arrow" id="arrow-${cardId}"></i>
          </div>
        </div>
        <div class="card-details-drawer" id="legs-${cardId}">
          <div class="details-inner">
            <div class="custom-timeline-visual">
              <div class="timeline-step">
                <i data-lucide="plane-takeoff"></i>
                <div class="step-details">
                  <h5>Flight 1: Depart ${c.flight1.origin}</h5>
                  <p>${c.flight1.departureTime} on ${c.dateOutbound}</p>
                </div>
              </div>
              <div class="timeline-stay">
                <i data-lucide="bed-double"></i>
                <div class="step-details">
                  <h5>Stay in ${c.stopoverCity} for ${c.nights} night${c.nights === 1 ? '' : 's'}</h5>
                  <p>Explore ${c.stopoverCity}! Check in: ${c.dateOutbound} | Check out: ${c.dateInbound}</p>
                </div>
              </div>
              <div class="timeline-step">
                <i data-lucide="plane-landing"></i>
                <div class="step-details">
                  <h5>Flight 2: Depart ${c.flight2.origin} to ${c.flight2.destination}</h5>
                  <p>${c.flight2.departureTime} on ${c.dateInbound}</p>
                </div>
              </div>
            </div>
            
            <h4 class="sub-drawer-title">Detailed Flight Routing</h4>
            <h5>Ticket 1: ${c.flight1.origin} to ${c.flight1.destination} ($${Math.round(c.flight1.price)})</h5>
            ${renderLegsHtml(c.flight1.legs)}
            
            <h5 class="margin-top-drawer">Ticket 2: ${c.flight2.origin} to ${c.flight2.destination} ($${Math.round(c.flight2.price)})</h5>
            ${renderLegsHtml(c.flight2.legs)}
          </div>
        </div>
      `;
      resultsGrid.appendChild(card);
    });
  }

  if (typeof lucide !== 'undefined') lucide.createIcons();
}

// ----------------------------------------------------
// Utility: Render Legs Details
// ----------------------------------------------------
function renderLegsHtml(legs, skiplagGetOffAirport = null) {
  if (!legs || !legs.length) return `<p class="no-legs">No leg breakdown available.</p>`;
  
  let html = `<div class="legs-timeline">`;
  legs.forEach((leg, idx) => {
    const isSkiplagGetOff = skiplagGetOffAirport && leg.destination === skiplagGetOffAirport;
    const isSkippedLeg = skiplagGetOffAirport && idx > legs.findIndex(l => l.destination === skiplagGetOffAirport);

    html += `
      <div class="leg-item ${isSkippedLeg ? 'skipped-leg' : ''} ${isSkiplagGetOff ? 'get-off-leg' : ''}">
        <div class="leg-indicator">
          <div class="indicator-node"></div>
          ${idx < legs.length - 1 ? '<div class="indicator-line"></div>' : ''}
        </div>
        <div class="leg-content">
          <div class="leg-header">
            <h4>Leg ${idx + 1}: ${leg.origin} <i data-lucide="arrow-right" class="inline-icon"></i> ${leg.destination}</h4>
            <span class="flight-num">Flight F9 #${leg.flightNumber}</span>
          </div>
          <div class="leg-times">
            <div><i data-lucide="clock"></i> Depart: <strong>${leg.departureTime}</strong> (${formatLegDate(leg.departureDate)})</div>
            <div><i data-lucide="check-circle-2"></i> Arrive: <strong>${leg.arrivalTime}</strong> (${formatLegDate(leg.arrivalDate)})</div>
          </div>
          <div class="leg-meta">
            <span>Duration: ${leg.duration}</span>
            ${isSkiplagGetOff ? `<span class="get-off-callout"><i data-lucide="user-check"></i> GET OFF HERE — SKIP NEXT LEGS</span>` : ''}
            ${isSkippedLeg ? `<span class="skipped-callout"><i data-lucide="x-circle"></i> DISCARDED LEG</span>` : ''}
          </div>
        </div>
      </div>
    `;
  });
  html += `</div>`;
  return html;
}

function formatLegDate(dateStr) {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr.split('T')[0];
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch {
    return dateStr.split('T')[0];
  }
}
