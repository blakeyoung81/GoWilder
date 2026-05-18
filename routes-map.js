(() => {
    function gowilderApiBase() {
        if (typeof window === 'undefined') return '';
        const custom = window.__GOWILDER_API_BASE__;
        if (custom != null && String(custom).trim()) return String(custom).replace(/\/$/, '');
        if (window.location.protocol === 'file:') {
            const port = window.__GOWILDER_SERVER_PORT__ || '3000';
            return `http://127.0.0.1:${port}`;
        }
        return '';
    }

    function apiUrl(path) {
        const base = gowilderApiBase();
        const p = path.startsWith('/') ? path : `/${path}`;
        return base ? `${base}${p}` : p;
    }

    const DEFAULT_ORIGIN = 'DEN';

    const els = {
        input: document.getElementById('route-origin-input'),
        loadBtn: document.getElementById('route-load-btn'),
        clearBtn: document.getElementById('routes-clear-btn'),
        error: document.getElementById('routes-error'),
        datalist: document.getElementById('frontier-airport-list'),
        title: document.getElementById('routes-footer-title'),
        meta: document.getElementById('routes-footer-meta'),
        legend: document.getElementById('routes-legend'),
        listFilter: document.getElementById('routes-list-filter'),
        listOut: document.getElementById('routes-list-out'),
        listIn: document.getElementById('routes-list-in'),
        countOut: document.getElementById('routes-count-out'),
        countIn: document.getElementById('routes-count-in'),
        toggleOut: document.getElementById('toggle-layer-out'),
        toggleIn: document.getElementById('toggle-layer-in'),
    };

    let map;
    let routeLayer;
    let hubLayerGroup;
    let outboundLayerGroup;
    let inboundLayerGroup;
    /** @type {Map<string, L.Marker>} */
    const markerByCode = new Map();
    /** @type {Map<string, L.LatLngTuple>} */
    const coordsByCode = new Map();

    let layerToggleWired = false;

    function openDrawer() {
        const drawer = document.getElementById('mobile-drawer');
        const overlay = document.getElementById('mobile-drawer-overlay');
        const btn = document.querySelector('.mobile-menu-btn');
        if (!drawer || !overlay) return;
        drawer.classList.add('is-open');
        overlay.classList.add('is-visible');
        drawer.setAttribute('aria-hidden', 'false');
        overlay.setAttribute('aria-hidden', 'false');
        document.body.classList.add('menu-open');
        if (btn) btn.setAttribute('aria-expanded', 'true');
    }

    function closeDrawer() {
        const drawer = document.getElementById('mobile-drawer');
        const overlay = document.getElementById('mobile-drawer-overlay');
        const btn = document.querySelector('.mobile-menu-btn');
        if (!drawer || !overlay) return;
        drawer.classList.remove('is-open');
        overlay.classList.remove('is-visible');
        drawer.setAttribute('aria-hidden', 'true');
        overlay.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('menu-open');
        if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function wireDrawer() {
        const menuBtn = document.querySelector('.mobile-menu-btn');
        const drawerClose = document.getElementById('mobile-drawer-close');
        const drawerOverlay = document.getElementById('mobile-drawer-overlay');

        menuBtn &&
            menuBtn.addEventListener('click', () => {
                const open = menuBtn.getAttribute('aria-expanded') === 'true';
                if (open) closeDrawer();
                else openDrawer();
            });

        drawerClose &&
            drawerClose.addEventListener('click', () => {
                closeDrawer();
            });

        drawerOverlay &&
            drawerOverlay.addEventListener('click', () => {
                closeDrawer();
            });

        document.addEventListener('keydown', e => {
            if (e.key === 'Escape') closeDrawer();
        });
    }

    function showError(message) {
        els.error.textContent = message;
        els.error.hidden = false;
    }

    function hideError() {
        els.error.hidden = true;
        els.error.textContent = '';
    }

    function normalizeIata(raw) {
        return String(raw || '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z]/g, '')
            .slice(0, 3);
    }

    function markerIcon(color, large) {
        const dot = large ? 12 : 8;
        const border = large ? 2 : 1;
        const box = large ? 16 : 10;
        const anchor = large ? 8 : 5;
        const html = `<div style="background:${color};width:${dot}px;height:${dot}px;border:${border}px solid white;border-radius:50%;box-shadow:0 0 4px rgba(0,0,0,0.4);cursor:pointer;"></div>`;
        return L.divIcon({
            className: 'gw-route-marker',
            html,
            iconSize: [box, box],
            iconAnchor: [anchor, anchor],
        });
    }

    function sortPorts(ports) {
        return [...ports].sort((a, b) => {
            const ca = String(a.city || '')
                .split('/')[0]
                .trim()
                .toLowerCase();
            const cb = String(b.city || '')
                .split('/')[0]
                .trim()
                .toLowerCase();
            if (ca !== cb) return ca.localeCompare(cb);
            return a.code.localeCompare(b.code);
        });
    }

    function wireLayerToggles() {
        if (layerToggleWired) return;
        layerToggleWired = true;
        const sync = () => syncLayerVisibility();
        els.toggleOut && els.toggleOut.addEventListener('change', sync);
        els.toggleIn && els.toggleIn.addEventListener('change', sync);
    }

    function syncLayerVisibility() {
        if (!routeLayer || !outboundLayerGroup || !inboundLayerGroup) return;
        if (els.toggleOut.checked) {
            if (!routeLayer.hasLayer(outboundLayerGroup)) routeLayer.addLayer(outboundLayerGroup);
        } else if (routeLayer.hasLayer(outboundLayerGroup)) {
            routeLayer.removeLayer(outboundLayerGroup);
        }
        if (els.toggleIn.checked) {
            if (!routeLayer.hasLayer(inboundLayerGroup)) routeLayer.addLayer(inboundLayerGroup);
        } else if (routeLayer.hasLayer(inboundLayerGroup)) {
            routeLayer.removeLayer(inboundLayerGroup);
        }
    }

    function focusAirport(code) {
        const upper = String(code || '').toUpperCase();
        const ll = coordsByCode.get(upper);
        if (!ll || !map) return;
        map.flyTo(ll, Math.max(map.getZoom(), 6), { duration: 0.45 });
        const m = markerByCode.get(upper);
        if (m) m.openTooltip();
    }

    function searchBlob(port) {
        return `${port.code} ${port.city || ''} ${port.name || ''}`.toLowerCase();
    }

    function applyListFilter() {
        const q = (els.listFilter && els.listFilter.value.trim().toLowerCase()) || '';
        document.querySelectorAll('#routes-list-out > li, #routes-list-in > li').forEach(li => {
            const blob = li.dataset.search || '';
            const show = !q || blob.includes(q);
            li.classList.toggle('is-hidden', !show);
        });
    }

    function renderSideLists(payload) {
        if (!els.listOut || !els.listIn) return;

        const hubCode = payload.hub.code;
        els.listOut.innerHTML = '';
        els.listIn.innerHTML = '';

        const outSorted = sortPorts(payload.outbound);
        const inSorted = sortPorts(payload.inboundOnly);

        els.countOut && (els.countOut.textContent = String(outSorted.length));
        els.countIn && (els.countIn.textContent = String(inSorted.length));

        function appendRow(ul, port, kind) {
            const li = document.createElement('li');
            li.dataset.search = searchBlob(port);

            const wrap = document.createElement('div');
            wrap.className = 'routes-airport-item';

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'routes-airport-focus';
            btn.dataset.code = port.code;
            const cityLine = String(port.city || '')
                .split('/')[0]
                .trim();
            btn.innerHTML = `<span class="routes-airport-item__code">${port.code}</span><div class="routes-airport-item__city">${cityLine || '—'}</div>`;
            btn.addEventListener('click', () => focusAirport(port.code));

            const fares = document.createElement('a');
            fares.className = 'routes-fares-link';
            if (kind === 'out') {
                fares.href = `index.html?origin=${encodeURIComponent(hubCode)}&dest=${encodeURIComponent(port.code)}`;
                fares.setAttribute('aria-label', `Open home search for ${hubCode} to ${port.code}`);
            } else {
                fares.href = `index.html?origin=${encodeURIComponent(port.code)}&dest=${encodeURIComponent(hubCode)}`;
                fares.setAttribute('aria-label', `Open home search for ${port.code} to ${hubCode}`);
            }
            fares.textContent = 'Fares';

            wrap.appendChild(btn);
            wrap.appendChild(fares);
            li.appendChild(wrap);
            ul.appendChild(li);
        }

        outSorted.forEach(p => appendRow(els.listOut, p, 'out'));
        inSorted.forEach(p => appendRow(els.listIn, p, 'in'));

        applyListFilter();
    }

    function renderMap(payload) {
        const hubPt = [payload.hub.lat, payload.hub.lng];
        coordsByCode.clear();
        coordsByCode.set(payload.hub.code, hubPt);
        payload.outbound.forEach(p => coordsByCode.set(p.code, [p.lat, p.lng]));
        payload.inboundOnly.forEach(p => coordsByCode.set(p.code, [p.lat, p.lng]));

        if (!map) {
            map = L.map('route-map', { zoomControl: true }).setView(hubPt, 4);
            L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
                attribution:
                    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
                subdomains: 'abcd',
                maxZoom: 20,
            }).addTo(map);
            routeLayer = L.layerGroup().addTo(map);
            wireLayerToggles();
        }

        routeLayer.clearLayers();
        markerByCode.clear();

        hubLayerGroup = L.layerGroup();
        outboundLayerGroup = L.layerGroup();
        inboundLayerGroup = L.layerGroup();

        const lineStyle = {
            color: '#DC2626',
            weight: 2.5,
            opacity: 0.8,
            dashArray: '5 5',
            lineCap: 'round',
            lineJoin: 'round',
        };

        const hubMarker = L.marker(hubPt, { icon: markerIcon('#DC2626', true) });
        hubMarker.bindTooltip(`${payload.hub.code} — ${payload.hub.city}`);
        hubMarker.addTo(hubLayerGroup);

        payload.outbound.forEach(dest => {
            const ll = [dest.lat, dest.lng];
            L.polyline([hubPt, ll], lineStyle).addTo(outboundLayerGroup);
            const m = L.marker(ll, { icon: markerIcon('#2E7D32', false) });
            m.bindTooltip(`${dest.code} — ${dest.city}`);
            m.addTo(outboundLayerGroup);
            markerByCode.set(dest.code, m);
        });

        payload.inboundOnly.forEach(src => {
            const ll = [src.lat, src.lng];
            L.polyline([hubPt, ll], lineStyle).addTo(inboundLayerGroup);
            const m = L.marker(ll, { icon: markerIcon('#C96342', false) });
            m.bindTooltip(`${src.code} — ${src.city}`);
            m.addTo(inboundLayerGroup);
            markerByCode.set(src.code, m);
        });

        hubLayerGroup.addTo(routeLayer);
        if (els.toggleOut && els.toggleOut.checked) outboundLayerGroup.addTo(routeLayer);
        if (els.toggleIn && els.toggleIn.checked) inboundLayerGroup.addTo(routeLayer);

        const boundsPts = [
            hubPt,
            ...payload.outbound.map(d => [d.lat, d.lng]),
            ...payload.inboundOnly.map(d => [d.lat, d.lng]),
        ];

        if (boundsPts.length <= 1) {
            map.setView(hubPt, 5);
        } else {
            map.fitBounds(L.latLngBounds(boundsPts), { padding: [48, 48], maxZoom: 8 });
        }

        const cityLabel = String(payload.hub.city || '').split('/')[0].trim();
        els.title.textContent = `${payload.hub.code} — ${cityLabel}`;
        const st = payload.stats;
        els.meta.innerHTML =
            `<span style="font-weight:600">${st.routesListed}</span> routes <span aria-hidden="true">•</span> ` +
            `<span style="font-weight:600">${st.outboundCount}</span> out <span aria-hidden="true">•</span> ` +
            `<span style="font-weight:600">${st.inboundCount}</span> in`;

        els.legend.hidden = false;

        renderSideLists(payload);

        requestAnimationFrame(() => map.invalidateSize());
        setTimeout(() => map.invalidateSize(), 140);
    }

    async function loadFrontierAirportsDatalist() {
        try {
            const res = await fetch(apiUrl('/api/frontier-airports'));
            if (!res.ok) return;
            const data = await res.json();
            const frag = document.createDocumentFragment();
            for (const a of data.airports || []) {
                const opt = document.createElement('option');
                opt.value = a.code;
                opt.label = `${a.city ? `${a.city} · ` : ''}${a.code}`;
                frag.appendChild(opt);
            }
            els.datalist.appendChild(frag);
        } catch {
            /* datalist is optional */
        }
    }

    async function loadRoutes(originCode) {
        hideError();
        els.loadBtn.disabled = true;
        els.title.textContent = 'Loading…';
        els.meta.textContent = '';
        if (els.listOut) els.listOut.innerHTML = '';
        if (els.listIn) els.listIn.innerHTML = '';

        try {
            const res = await fetch(apiUrl(`/api/routes?origin=${encodeURIComponent(originCode)}`));

            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                showError(body.error || `Could not load routes for ${originCode}.`);
                els.title.textContent = 'No map data';
                els.legend.hidden = true;
                if (els.countOut) els.countOut.textContent = '0';
                if (els.countIn) els.countIn.textContent = '0';
                return;
            }

            const payload = await res.json();
            renderMap(payload);
        } catch {
            showError('Network error loading routes. Is the GoWilder server running (npm start)?');
            els.title.textContent = 'Offline';
            els.legend.hidden = true;
        } finally {
            els.loadBtn.disabled = false;
        }
    }

    function applyUrl(originCode) {
        const url = new URL(window.location.href);
        url.searchParams.set('origin', originCode);
        window.history.replaceState({}, '', `${url.pathname}?${url.searchParams.toString()}`);
    }

    function clearSelection() {
        window.history.replaceState({}, '', 'routes.html');
        els.input.value = DEFAULT_ORIGIN;
        if (els.listFilter) els.listFilter.value = '';
        if (els.toggleOut) els.toggleOut.checked = true;
        if (els.toggleIn) els.toggleIn.checked = true;
        loadRoutes(DEFAULT_ORIGIN);
    }

    document.addEventListener('DOMContentLoaded', async () => {
        wireDrawer();
        await loadFrontierAirportsDatalist();

        const params = new URLSearchParams(window.location.search);
        const initial = normalizeIata(params.get('origin')) || DEFAULT_ORIGIN;
        els.input.value = initial;

        els.listFilter &&
            els.listFilter.addEventListener('input', () => {
                applyListFilter();
            });

        els.listFilter &&
            els.listFilter.addEventListener('keydown', e => {
                if (e.key === 'Escape') {
                    els.listFilter.value = '';
                    applyListFilter();
                }
            });

        els.loadBtn.addEventListener('click', () => {
            const code = normalizeIata(els.input.value);
            if (code.length !== 3) {
                showError('Enter a valid 3-letter IATA airport code (for example DEN or ATL).');
                return;
            }
            applyUrl(code);
            loadRoutes(code);
        });

        els.input.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                els.loadBtn.click();
            }
        });

        els.clearBtn.addEventListener('click', clearSelection);

        loadRoutes(initial);
    });
})();
