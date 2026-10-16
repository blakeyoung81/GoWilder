/**
 * Resolve `/api/...` against the Node server when the page is `file://` or another origin.
 * Optional overrides: `window.__GOWILDER_API_BASE__` or `window.__GOWILDER_SERVER_PORT__` (default 3000).
 */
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

const POPULAR_DESTINATIONS = [
    { dest: 'Denver, CO', code: 'DEN' },
    { dest: 'Las Vegas, NV', code: 'LAS' },
    { dest: 'Atlanta, GA', code: 'ATL' },
    { dest: 'Dallas/Fort Worth, TX', code: 'DFW' },
    { dest: 'Orlando, FL', code: 'MCO' },
    { dest: 'Phoenix/Sky Harbor, AZ', code: 'PHX' },
    { dest: 'San Diego, CA', code: 'SAN' },
    { dest: 'Chicago, IL', code: 'MDW' },
    { dest: 'Miami, FL', code: 'MIA' },
    { dest: 'Cancun, Mexico', code: 'CUN' },
    { dest: 'Boise, ID', code: 'BOI' },
    { dest: 'Minneapolis/St. Paul, MN', code: 'MSP' },
    { dest: 'Austin, TX', code: 'AUS' },
    { dest: 'Nashville, TN', code: 'BNA' },
    { dest: 'Oklahoma City, OK', code: 'OKC' },
];

/** One-off search from / Routes “Fares” deep links (`?dest=LAS`). */
function destinationsForHomeSearch(singleIata) {
    const raw = String(singleIata || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
    if (raw.length !== 3) return POPULAR_DESTINATIONS;
    const hit = POPULAR_DESTINATIONS.find(d => d.code === raw);
    if (hit) return [hit];
    return [{ dest: raw, code: raw }];
}

const MONTH_MAP = {
    january: 0,
    jan: 0,
    february: 1,
    feb: 1,
    march: 2,
    mar: 2,
    april: 3,
    apr: 3,
    may: 4,
    june: 5,
    jun: 5,
    july: 6,
    jul: 6,
    august: 7,
    aug: 7,
    september: 8,
    sept: 8,
    sep: 8,
    october: 9,
    oct: 9,
    november: 10,
    nov: 10,
    december: 11,
    dec: 11,
};

const FL_CODES = ['MCO', 'TPA', 'FLL', 'MIA', 'RSW', 'JAX', 'PBI'];

function toLocalISODate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function parseLocalISODate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
}

function orderedAirports(text) {
    const upper = text.toUpperCase();
    const re = /\b([A-Z]{3})\b/g;
    const seen = new Set();
    const out = [];
    let m;
    while ((m = re.exec(upper)) !== null) {
        const c = m[1];
        if (!seen.has(c)) {
            seen.add(c);
            out.push(c);
        }
    }
    return out;
}

function parseTripWindow(text, baseYear) {
    const lower = text.toLowerCase();
    const monthRange =
        /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\s+(\d{1,2})\s*[–\-]\s+(\d{1,2})\b/i.exec(
            lower
        );

    if (monthRange) {
        const monthKey = monthRange[1].toLowerCase();
        const mo = MONTH_MAP[monthKey];
        if (mo === undefined) return null;
        const d1 = Number(monthRange[2]);
        const d2 = Number(monthRange[3]);
        const start = new Date(baseYear, mo, d1);
        const end = new Date(baseYear, mo, d2);
        if (end < start) return null;
        return { start: toLocalISODate(start), end: toLocalISODate(end) };
    }

    const slashRange = /\b(\d{1,2})\/(\d{1,2})\s*[–\-]\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(
        text
    );
    if (slashRange) {
        let year = baseYear;
        if (slashRange[5]) {
            const y = Number(slashRange[5]);
            year = y < 100 ? 2000 + y : y;
        }
        const m1 = Number(slashRange[1]) - 1;
        const day1 = Number(slashRange[2]);
        const m2 = Number(slashRange[3]) - 1;
        const day2 = Number(slashRange[4]);
        const start = new Date(year, m1, day1);
        const end = new Date(year, m2, day2);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return null;
        return { start: toLocalISODate(start), end: toLocalISODate(end) };
    }

    if (/next\s+two\s+weeks/i.test(text) || /next\s+2\s+weeks/i.test(text)) {
        const today = new Date();
        const start = new Date(today);
        start.setDate(start.getDate() + 1);
        const end = new Date(start);
        end.setDate(end.getDate() + 13);
        return { start: toLocalISODate(start), end: toLocalISODate(end) };
    }

    return null;
}

function inferRouteFromBrief(text) {
    const codes = orderedAirports(text);
    let origin = '';
    let hub = '';
    let destinations = [];

    if (codes.length >= 3) {
        origin = codes[0];
        hub = codes[1];
        destinations = codes.slice(2);
    } else if (codes.length === 2) {
        origin = codes[0];
        hub = '';
        destinations = [codes[1]];
    } else if (codes.length === 1) {
        origin = codes[0];
        hub = '';
        destinations = [];
    }

    const upper = text.toUpperCase();
    if (
        destinations.length === 0 &&
        (/FLORIDA|\bFL\b/.test(upper) || /ORLANDO/.test(upper) || /TAMPA/.test(upper) || /FT\.?\s*LAUD/i.test(text))
    ) {
        destinations = FL_CODES.slice(0, 3);
    }

    return { origin, hub, destinations };
}

function escapeHtml(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
}

/**
 * Tiny, safe Markdown → HTML renderer for the AI planner's replies. Escapes
 * first (the content is our own model output, but we never trust-by-default),
 * then applies headings, bold/italic, inline code, links, bullet/numbered
 * lists, rules, and paragraphs. Intentionally small — not a full CommonMark.
 */
function renderPlannerMarkdown(md) {
    const inline = txt => escapeHtml(txt)
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');

    const lines = String(md || '').replace(/\r/g, '').split('\n');
    const cells = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    const isTableSep = s => /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(s) && s.includes('-');

    let html = '';
    let list = null; // 'ul' | 'ol'
    const closeList = () => { if (list) { html += `</${list}>`; list = null; } };

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const line = raw.replace(/\s+$/, '');
        if (!line.trim()) { closeList(); continue; }
        let m;

        // GFM table: a "| … |" header row immediately followed by a "|---|---|" separator.
        if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
            closeList();
            const head = cells(line);
            let body = '';
            i += 2; // skip header + separator
            while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
                const cs = cells(lines[i]);
                body += '<tr>' + head.map((_, ci) => `<td>${inline(cs[ci] || '')}</td>`).join('') + '</tr>';
                i++;
            }
            i--; // step back; loop will increment
            html += `<div class="planner-table-wrap"><table class="planner-table"><thead><tr>${head.map(h => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
            continue;
        }

        if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
            closeList();
            const lvl = Math.min(m[1].length + 1, 5);
            html += `<h${lvl}>${inline(m[2])}</h${lvl}>`;
        } else if (/^(---+|\*\*\*+|___+)$/.test(line.trim())) {
            closeList();
            html += '<hr>';
        } else if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) {
            if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; }
            html += `<li>${inline(m[1])}</li>`;
        } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
            if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; }
            html += `<li>${inline(m[1])}</li>`;
        } else {
            closeList();
            html += `<p>${inline(line)}</p>`;
        }
    }
    closeList();
    return html;
}

/**
 * Render the AI planner's final ranked options (from the `present_itineraries`
 * tool) as flight cards — each leg with confirmed times, the layover between
 * connections, per-leg GoWild + standard fares, and a Book link.
 */
function plannerItineraryHtml(options) {
    if (!Array.isArray(options) || !options.length) return '';
    const money = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? '$' + Math.round(Number(v)) : null);
    const fmtDate = iso => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
        if (!m) return escapeHtml(iso || '');
        const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    };
    const legCard = leg => {
        const from = escapeHtml(String(leg.from || '').toUpperCase());
        const to = escapeHtml(String(leg.to || '').toUpperCase());
        const stops = Number(leg.stops) || 0;
        const stopTxt = stops === 0 ? 'Nonstop' : `${stops} stop${stops === 1 ? '' : 's'}`;
        const gw = money(leg.goWildFare);
        const std = money(leg.standardFare);
        const liveDot = leg.goWildBookable === true
            ? '<span class="itin-seat-live" title="GoWild seats live for sale"><i class="ph-fill ph-circle" aria-hidden="true"></i> live</span> '
            : '';
        const fareTxt = gw
            ? `${liveDot}<span class="itin-gw">GoWild ${gw}</span>${std ? ` <span class="itin-std">/ ${std} std</span>` : ''}`
            : (std ? `<span class="itin-std">${std} std</span>` : '');
        const book = (typeof frontierBookingUrl === 'function' && leg.date && leg.from && leg.to)
            ? frontierBookingUrl(leg.from, leg.to, leg.date) : null;
        const flightNo = leg.flightNo ? ` · ${escapeHtml(leg.flightNo)}` : '';
        return `
<div class="itin-leg">
  <div class="itin-leg__row">
    <div class="itin-leg__end"><div class="itin-code">${from}</div><div class="itin-time">${escapeHtml(leg.departTime || '—')}</div></div>
    <div class="itin-leg__mid">
      <div class="itin-leg__line"><span></span><i class="ph-fill ph-airplane-tilt" aria-hidden="true"></i><span></span></div>
      <div class="itin-leg__stops">${stopTxt}</div>
    </div>
    <div class="itin-leg__end"><div class="itin-code">${to}</div><div class="itin-time">${escapeHtml(leg.arriveTime || '—')}</div></div>
    <div class="itin-leg__fare">${fareTxt}${book ? `<a class="itin-book" href="${escapeHtml(book)}" target="_blank" rel="noopener noreferrer">Book</a>` : ''}</div>
  </div>
  <div class="itin-leg__date"><i class="ph ph-calendar-blank" aria-hidden="true"></i> ${fmtDate(leg.date)}${flightNo}</div>
</div>`;
    };
    const isOvernight = s => /overnight|night|days?|evening|morning/i.test(String(s || ''));
    const cards = options.map(opt => {
        const legs = Array.isArray(opt.legs) ? opt.legs : [];
        const gwT = money(opt.totalGoWild);
        const stdT = money(opt.totalStandard);
        const vibe = opt.vibe ? `<span class="itin-vibe">${escapeHtml(opt.vibe)}</span> ` : '';
        const bookBadge = opt.bookableNow === true
            ? '<span class="itin-book-now"><i class="ph-fill ph-check-circle" aria-hidden="true"></i> Bookable now</span>'
            : (opt.bookableNow === false
                ? '<span class="itin-book-later"><i class="ph ph-clock" aria-hidden="true"></i> Seats open later</span>'
                : '');
        let body = '';
        legs.forEach(leg => {
            if (leg.layoverBefore) {
                const overnight = isOvernight(leg.layoverBefore);
                const icon = overnight ? 'ph-moon' : 'ph-clock-countdown';
                const cls = overnight ? 'itin-layover itin-layover--overnight' : 'itin-layover';
                body += `<div class="${cls}"><i class="ph ${icon}" aria-hidden="true"></i> ${escapeHtml(leg.layoverBefore)}</div>`;
            }
            body += legCard(leg);
        });
        return `
<div class="plan-itin ${opt.recommended ? 'plan-itin--best' : ''}">
  <div class="plan-itin__head">
    <div class="plan-itin__label">${opt.recommended ? '<span class="itin-best">★ Best</span> ' : ''}${bookBadge}${vibe}${escapeHtml(opt.label || 'Option')}</div>
    <div class="plan-itin__totals">${gwT ? `<span class="itin-total itin-total--gw">GoWild ${gwT}</span>` : ''}${stdT ? `<span class="itin-total">${stdT} std</span>` : ''}</div>
  </div>
  ${body}
  ${opt.note ? `<div class="plan-itin__note"><i class="ph ph-info" aria-hidden="true"></i> ${escapeHtml(opt.note)}</div>` : ''}
</div>`;
    }).join('');
    return `<div class="plan-itins">${cards}</div>`;
}

/** Shown in place of the planner's answer once the free conversation is used
 *  and the account has no active subscription. The CTA is wired via the
 *  delegated .paywall-panel__cta click handler, which posts to
 *  /api/checkout/create-session and redirects to Stripe Checkout. */
function plannerPaywallHtml() {
    return `
<div class="paywall-panel">
  <i class="ph ph-sparkle" aria-hidden="true"></i>
  <h3>You've used your free trip plan</h3>
  <p>Subscribe to keep planning unlimited GoWild adventures with the AI Trip Architect. Every other search tool on Go Wild Flight Finder stays free.</p>
  <button type="button" class="paywall-panel__cta">Upgrade to continue</button>
</div>`;
}

/** Self-contained CSS for the standalone/shareable itinerary page — mirrors the
 *  in-app card styles but bundles its own variables so the page renders anywhere. */
const ITINERARY_SHARE_CSS = `
:root{--ink:#18211c;--green:#1f5d3a;--green-soft:rgba(31,93,58,.10);--amber:#C77B30;--line:rgba(20,30,24,.10);--muted:#6C757D;--primary:#C96342;--purple:#6b52c8;--paper:#f7f6f1;}
*{box-sizing:border-box;}
body{margin:0;background:var(--paper);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;line-height:1.5;-webkit-font-smoothing:antialiased;}
.share-wrap{max-width:680px;margin:0 auto;padding:32px 20px 56px;}
.share-head{display:flex;align-items:center;gap:10px;margin-bottom:6px;}
.share-logo{width:34px;height:34px;border-radius:9px;background:var(--green);color:#fff;display:flex;align-items:center;justify-content:center;font-size:19px;}
.share-brand{font-weight:800;font-size:1.15rem;letter-spacing:-.01em;}
.share-sub{color:var(--muted);font-size:.9rem;margin:2px 0 22px;}
.plan-itins{display:flex;flex-direction:column;gap:14px;}
.plan-itin{border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(16,24,20,.04),0 12px 28px -20px rgba(16,24,20,.25);padding:14px;overflow:hidden;}
.plan-itin--best{border-color:rgba(31,93,58,.4);box-shadow:0 2px 6px rgba(16,24,20,.06),0 18px 40px -18px rgba(31,93,58,.3);}
.plan-itin__head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;}
.plan-itin__label{font-weight:800;font-size:.98rem;color:var(--ink);display:flex;align-items:center;gap:7px;flex-wrap:wrap;}
.itin-best{font-size:.64rem;font-weight:800;letter-spacing:.4px;text-transform:uppercase;color:#fff;background:var(--green);padding:3px 8px;border-radius:999px;}
.plan-itin__totals{display:flex;gap:6px;align-items:center;}
.itin-total{font-size:.78rem;font-weight:700;color:var(--muted);padding:3px 9px;border-radius:999px;background:#f4f5f2;border:1px solid var(--line);}
.itin-total--gw{color:var(--green);background:var(--green-soft);border-color:rgba(31,93,58,.2);}
.itin-leg{border:1px solid var(--line);border-radius:12px;padding:10px 12px;background:#fcfcfb;}
.itin-leg__row{display:flex;align-items:center;gap:12px;}
.itin-leg__end{text-align:center;min-width:52px;}
.itin-code{font-weight:800;font-size:1.02rem;color:var(--ink);letter-spacing:.02em;}
.itin-time{font-size:.76rem;color:var(--muted);margin-top:1px;white-space:nowrap;}
.itin-leg__mid{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;min-width:70px;}
.itin-leg__line{display:flex;align-items:center;gap:5px;width:100%;color:var(--green);}
.itin-leg__line span{flex:1;height:2px;background:linear-gradient(90deg,transparent,rgba(31,93,58,.35),transparent);border-radius:2px;}
.itin-leg__line i{font-size:15px;}
.itin-leg__stops{font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);}
.itin-leg__fare{text-align:right;min-width:92px;display:flex;flex-direction:column;align-items:flex-end;gap:4px;}
.itin-gw{font-weight:800;font-size:.82rem;color:var(--green);}
.itin-std{font-size:.72rem;color:var(--muted);}
.itin-book{font-size:.72rem;font-weight:800;color:#fff;background:var(--primary);padding:3px 12px;border-radius:999px;text-decoration:none;}
.itin-leg__date{font-size:.72rem;color:var(--muted);margin-top:7px;display:flex;align-items:center;gap:5px;}
.itin-leg__date i{font-size:12px;}
.itin-layover{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;margin:7px 0 7px 14px;padding:3px 11px;border-radius:999px;font-size:.74rem;font-weight:700;color:var(--amber);background:rgba(199,123,48,.10);border:1px dashed rgba(199,123,48,.4);}
.itin-layover i{font-size:13px;}
.itin-layover--overnight{color:var(--purple);background:rgba(107,82,200,.08);border-color:rgba(107,82,200,.35);font-size:.78rem;padding:5px 13px;}
.itin-vibe{display:inline-flex;align-items:center;font-size:.68rem;font-weight:800;letter-spacing:.3px;text-transform:uppercase;color:var(--amber);background:rgba(199,123,48,.12);border:1px solid rgba(199,123,48,.3);padding:2px 8px;border-radius:999px;}
.plan-itin__note{margin-top:10px;font-size:.82rem;line-height:1.5;color:var(--muted);display:flex;align-items:flex-start;gap:6px;}
.plan-itin__note i{font-size:14px;margin-top:1px;flex:none;}
.share-foot{margin-top:22px;font-size:.78rem;color:var(--muted);line-height:1.6;}
@media print{body{background:#fff;}.plan-itin{box-shadow:none;}.share-actions{display:none;}}
.share-actions{display:flex;gap:8px;margin:18px 0 0;}
.share-actions button{font-family:inherit;font-size:.82rem;font-weight:700;color:var(--ink);background:#fff;border:1px solid var(--line);border-radius:999px;padding:7px 15px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;}
.share-actions button:hover{border-color:var(--green);color:var(--green);}
`;

/** Build a complete, self-contained HTML document for an itinerary set so the
 *  user can open it as its own page, print it, or save it as a PDF. */
function plannerShareDocument(options, summary) {
    const cards = plannerItineraryHtml(options);
    const sub = summary ? escapeHtml(summary) : 'Your Frontier GoWild! trip plan';
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Go Wild Flight Finder — your trip plan</title>
<script src="https://unpkg.com/@phosphor-icons/web" defer><\/script>
<style>${ITINERARY_SHARE_CSS}</style>
</head>
<body>
<div class="share-wrap">
  <div class="share-head">
    <div class="share-logo"><i class="ph-fill ph-airplane-takeoff"></i></div>
    <div class="share-brand">Go Wild Flight Finder</div>
  </div>
  <p class="share-sub">${sub}</p>
  ${cards}
  <div class="share-actions">
    <button onclick="window.print()"><i class="ph ph-printer"></i> Print / Save PDF</button>
  </div>
  <p class="share-foot">GoWild fares open ~3 weeks before departure; until then the standard fare is the book-today price. Each leg is a separate GoWild booking. Times confirmed from Frontier's schedule at generation time — reconfirm before booking.</p>
</div>
</body>
</html>`;
}

/** Open an itinerary set as a standalone shareable page in a new browser tab. */
function plannerOpenSharePage(options, summary) {
    try {
        const doc = plannerShareDocument(options, summary);
        const blob = new Blob([doc], { type: 'text/html' });
        const url = URL.createObjectURL(blob);
        const win = window.open(url, '_blank', 'noopener');
        if (!win) { // popup blocked — fall back to same-tab navigation
            window.location.href = url;
        }
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
        console.warn('share page failed', err);
    }
}

const PLANNER_STORE_KEY = 'gowilder-planner-store-v1';

function frontierBookingUrl(origin, destination, isoDate, ftype = 'GW') {
    const cleanIso = String(isoDate || '').slice(0, 10);
    const parts = cleanIso.split('-').map(Number);
    const y = parts[0];
    const m = parts[1];
    const day = parts[2];
    const cal = new Date(y, m - 1, day);
    const dd = Number.isNaN(cal.getTime())
        ? cleanIso
        : new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(cal);
    const q = new URLSearchParams({
        o1: origin,
        d1: destination,
        dd1: dd,
        ADT: '1',
        mon: 'true',
        promo: '',
        ftype: ftype || 'GW',
    });
    return `https://booking.flyfrontier.com/Flight/InternalSelect?${q.toString()}`;
}

function plannerGenId() {
    return crypto.randomUUID?.() || `pl-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function plannerRelativeTime(ts) {
    const diff = Date.now() - ts;
    if (diff < 60_000) return 'Just now';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    const days = Math.floor(diff / 86_400_000);
    return `${days}d ago`;
}

function plannerDefaultStore() {
    return { conversations: [], activeId: null };
}

function plannerLoadStore() {
    try {
        const raw = localStorage.getItem(PLANNER_STORE_KEY);
        if (!raw) return plannerDefaultStore();
        const data = JSON.parse(raw);
        if (!Array.isArray(data.conversations)) return plannerDefaultStore();
        return {
            conversations: data.conversations,
            activeId: data.activeId || null,
        };
    } catch {
        return plannerDefaultStore();
    }
}

function plannerSaveStore(store) {
    try {
        localStorage.setItem(PLANNER_STORE_KEY, JSON.stringify(store));
    } catch {
        /* quota / private mode */
    }
}

function plannerTitleFromText(text) {
    const line = text
        .trim()
        .split(/\n/)[0]
        .trim();
    if (!line) return 'New chat';
    return line.length > 52 ? `${line.slice(0, 49)}…` : line;
}

function buildPlannerSearchChips(effectiveOrigin, hub, florida, trimmed) {
    const chips = [];
    const maxChips = 14;
    const dayCap = Math.min(trimmed.length, 4);

    for (let i = 0; i < dayCap && chips.length < maxChips; i++) {
        const iso = trimmed[i];
        if (hub && hub !== effectiveOrigin) {
            chips.push(`Searching flights from ${effectiveOrigin} to ${hub} on ${iso}`);
            for (const f of florida) {
                if (chips.length >= maxChips) break;
                chips.push(`Searching flights from ${hub} to ${f} on ${iso}`);
            }
        } else {
            for (const f of florida) {
                if (chips.length >= maxChips) break;
                chips.push(`Searching flights from ${effectiveOrigin} to ${f} on ${iso}`);
            }
        }
    }

    if (trimmed.length > dayCap && chips.length < maxChips) {
        chips.push(`…plus ${trimmed.length - dayCap} more day(s) in your window`);
    }
    return chips;
}

async function enrichPlannerScores(scores, effectiveOrigin, hub, limit) {
    const slice = scores.slice(0, limit);
    const rows = await Promise.all(
        slice.map(async row => {
            if (row.mode === 'via-hub' && hub) {
                const [leg1Flight, leg2Flight] = await Promise.all([
                    fetchCheapestFare(effectiveOrigin, hub, row.iso),
                    fetchCheapestFare(hub, row.floridaCode, row.iso),
                ]);
                return { ...row, leg1Flight, leg2Flight };
            }
            const leg1Flight = await fetchCheapestFare(effectiveOrigin, row.floridaCode, row.iso);
            return { ...row, leg1Flight, leg2Flight: null };
        })
    );
    return rows;
}

function plannerFlightCardHtml(from, to, flight, iso) {
    if (!flight) return '';
    const price = Number(flight.price);
    const safePrice = Number.isFinite(price) ? price.toFixed(2) : String(flight.price ?? '—');
    const dep = flight.departureTime || '—';
    const arr = flight.arrivalTime || '—';
    const dur = flight.duration || '—';
    const stops = flight.stops ?? 0;
    const stopsTag =
        stops === 0
            ? '<span class="tag-nonstop">Direct</span>'
            : `<span class="tag-stop">${escapeHtml(flight.stopsText || `${stops} stop(s)`)}</span>`;
    const book = frontierBookingUrl(from, to, iso);

    return `
<div class="planner-flight-card">
  <div style="display:flex;align-items:center;gap:12px;width:100%">
    <div class="planner-flight-card__route">
      <div class="planner-flight-card__station">
        <div class="planner-flight-card__code">${escapeHtml(from)}</div>
        <div class="planner-flight-card__time">${escapeHtml(dep)}</div>
      </div>
      <div class="planner-flight-card__mid">
        <div class="planner-flight-card__line">
          <span></span>
          <i class="ph-fill ph-airplane-tilt planner-flight-card__plane" aria-hidden="true"></i>
          <span></span>
        </div>
        <div class="planner-flight-card__meta">
          <span>${escapeHtml(dur)}</span>
          ${stopsTag}
        </div>
      </div>
      <div class="planner-flight-card__station">
        <div class="planner-flight-card__code">${escapeHtml(to)}</div>
        <div class="planner-flight-card__time">${escapeHtml(arr)}</div>
      </div>
    </div>
    <div class="planner-flight-card__right">
      <div class="planner-flight-card__price">$${safePrice}</div>
      <a href="${escapeHtml(book)}" target="_blank" rel="noopener noreferrer" class="planner-book-btn">Book</a>
    </div>
  </div>
</div>`;
}

function plannerUserMessageHtml(text) {
    const paras = text.trim().split(/\n+/).filter(Boolean);
    if (!paras.length) return '';
    return paras.map(p => `<p>${escapeHtml(p)}</p>`).join('');
}

function plannerRankCardsHtml(topScores, fmtLong, effectiveOrigin, hub) {
    let html = `<div class="planner-rank-grid">`;
    topScores.forEach((row, idx) => {
        const detail =
            row.mode === 'via-hub' && hub
                ? `${effectiveOrigin}→${hub} ($${row.leg1}) + ${hub}→${row.floridaCode} ($${row.leg2})`
                : `${effectiveOrigin}→${row.floridaCode} (direct)`;
        html += `
<div class="planner-rank-card ${idx === 0 ? 'planner-rank-card--best' : ''}" data-planner-rank-idx="${idx}">
  <div class="planner-rank-badge">#${idx + 1}</div>
  <div class="planner-rank-meta">
    <strong>${fmtLong.format(parseLocalISODate(row.iso))}</strong>
    ${escapeHtml(detail)}
    <br><span style="font-size:12px">Click to use this departure date on Home search.</span>
  </div>
  <div class="planner-rank-price"><span>from ~</span>$${Math.round(row.total)}</div>
</div>`;
    });
    html += `</div>`;
    return html;
}

function enumerateDatesInclusive(startIso, endIso) {
    const start = parseLocalISODate(startIso);
    const end = parseLocalISODate(endIso);
    const out = [];
    const cur = new Date(start);
    while (cur <= end) {
        out.push(toLocalISODate(cur));
        cur.setDate(cur.getDate() + 1);
    }
    return out;
}

async function fetchCheapestFare(origin, destination, dateIso) {
    try {
        const response = await fetch(
            apiUrl(
                `/api/search?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(
                    destination
                )}&date=${encodeURIComponent(dateIso)}`
            )
        );
        if (!response.ok) return null;
        const data = await response.json();
        if (!data.flights || data.flights.length === 0) return null;
        const sorted = [...data.flights].sort((a, b) => Number(a.price) - Number(b.price));
        return sorted[0];
    } catch {
        return null;
    }
}

async function scoreOutboundDay(origin, hub, floridaCodes, iso) {
    if (!hub || hub === origin) {
        let best = null;
        let bestFl = '';
        const fares = await Promise.all(
            floridaCodes.map(async code => {
                const f = await fetchCheapestFare(origin, code, iso);
                return { code, f };
            })
        );
        for (const row of fares) {
            if (!row.f) continue;
            const p = Number(row.f.price);
            if (best === null || p < best) {
                best = p;
                bestFl = row.code;
            }
        }
        return best === null
            ? null
            : {
                  total: best,
                  floridaCode: bestFl,
                  mode: 'direct',
                  leg1: null,
                  leg2: null,
              };
    }

    const leg1 = await fetchCheapestFare(origin, hub, iso);
    if (!leg1) return null;

    let best2 = null;
    let bestFl = '';
    const leg2rows = await Promise.all(
        floridaCodes.map(async code => {
            const f = await fetchCheapestFare(hub, code, iso);
            return { code, f };
        })
    );

    for (const row of leg2rows) {
        if (!row.f) continue;
        const p = Number(row.f.price);
        if (best2 === null || p < best2) {
            best2 = p;
            bestFl = row.code;
        }
    }

    if (best2 === null) return null;

    return {
        total: Number(leg1.price) + best2,
        floridaCode: bestFl,
        mode: 'via-hub',
        leg1: Number(leg1.price),
        leg2: best2,
    };
}

function buildDateCards(container) {
    const today = new Date();
    const fmtShortDow = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
    const fmtMonthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

    container.innerHTML = '';
    let firstIso = '';

    for (let i = 0; i < 30; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() + i);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'date-card' + (i === 1 ? ' active' : '');
        btn.dataset.iso = toLocalISODate(d);

        let primary = fmtShortDow.format(d);
        if (i === 0) primary = 'Today';
        else if (i === 1) primary = 'Tomorrow';

        const secondary = fmtMonthDay.format(d);
        
        // Premium programmatic Peak / Weekend / Midweek badge detection
        const dayOfWeek = d.getDay(); // 0 = Sunday, 1 = Monday, ..., 5 = Friday, 6 = Saturday
        let badgeHtml = '';
        if (dayOfWeek === 5 || dayOfWeek === 0) {
            badgeHtml = '<div class="date-card__badges"><span class="date-card__badge badge-peak" title="Higher-demand Peak travel day">Peak</span></div>';
        } else if (dayOfWeek === 6) {
            badgeHtml = '<div class="date-card__badges"><span class="date-card__badge badge-weekend" title="Weekend travel day">Weekend</span></div>';
        } else {
            badgeHtml = '<div class="date-card__badges"><span class="date-card__badge badge-midweek" title="Lower-demand Midweek travel day">Midweek</span></div>';
        }

        btn.innerHTML = `
            <span class="date-card__label">${primary}</span>
            <span class="date-card__meta">${secondary}</span>
            ${badgeHtml}
        `;

        container.appendChild(btn);
        if (i === 1) firstIso = btn.dataset.iso;
    }

    const initial = container.querySelector('.date-card.active');
    return initial ? initial.dataset.iso : firstIso || toLocalISODate(new Date());
}

function ensureDateCard(container, iso, onPick) {
    if (container.querySelector(`[data-iso="${iso}"]`)) return;

    const parsed = parseLocalISODate(iso);
    const fmtShortDow = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
    const fmtMd = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'date-card';
    btn.dataset.iso = iso;
    btn.innerHTML = `
            <span class="date-card__label">${fmtShortDow.format(parsed)}</span>
            <span class="date-card__meta">${fmtMd.format(parsed)} · Planner</span>
            <div class="date-card__badges"><span class="date-card__badge badge-peak">Planner</span></div>
        `;
    container.insertBefore(btn, container.firstChild);

    btn.addEventListener('click', () => {
        container.querySelectorAll('.date-card').forEach(c => c.classList.remove('active'));
        btn.classList.add('active');
        btn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        onPick(iso);
    });
}

function wireDateCards(container, onPick) {
    container.querySelectorAll('.date-card').forEach(card => {
        card.addEventListener('click', () => {
            container.querySelectorAll('.date-card').forEach(c => c.classList.remove('active'));
            card.classList.add('active');
            card.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            onPick(card.dataset.iso);
        });
    });
}

function setResultsContext(origin, isoDate, inbound, destHint = '') {
    const el = document.getElementById('results-context');
    if (!el) return;

    let label = isoDate;
    if (isoDate) {
        const parsed = parseLocalISODate(isoDate);
        label = new Intl.DateTimeFormat('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            year: 'numeric',
        }).format(parsed);
    }

    const dir = inbound ? `return flights to ${origin}` : `destinations from ${origin}`;
    el.textContent = `Showing ${dir}${destHint} • ${label}`;
}

function emptyHomeStateHtml() {
    return `
        <div class="results-empty">
            <div class="results-empty__visual" aria-hidden="true">
                <i class="ph-fill ph-airplane-tilt"></i>
            </div>
            <h3 class="results-empty__title">Pick a day, run one search</h3>
            <p class="results-empty__lead">
                Go Wild Flight Finder scans multiple destinations at once for the fare tier Frontier returned — fewer taps, quicker comparisons.
            </p>
            <ol class="results-empty__steps">
                <li>
                    <span class="step-num">1</span>
                    <span>Choose a date chip in the sidebar (swipe sideways on your phone).</span>
                </li>
                <li>
                    <span class="step-num">2</span>
                    <span>Press the sidebar <strong>Search</strong> button — one request loads every destination card below.</span>
                </li>
            </ol>
            <p class="results-empty__hint">
                <a href="routes.html">Browse Frontier nonstop routes on the map →</a>
            </p>
        </div>
    `;
}

function showGridState(container, html, variant = '') {
    container.innerHTML = `<div class="results-state ${variant}" role="status">${html}</div>`;
}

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
    if (btn) {
        btn.setAttribute('aria-expanded', 'true');
    }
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
    if (btn) {
        btn.setAttribute('aria-expanded', 'false');
    }
}

function setActiveView(which) {
    const home = document.getElementById('view-home');
    const planner = document.getElementById('view-planner');

    document.querySelectorAll('[data-nav="home"]').forEach(el => {
        el.classList.toggle('active', which === 'home');
        el.classList.toggle('mobile-drawer__link--active', which === 'home');
    });
    document.querySelectorAll('[data-nav="planner"]').forEach(el => {
        el.classList.toggle('active', which === 'planner');
        el.classList.toggle('mobile-drawer__link--active', which === 'planner');
    });

    if (home) {
        home.classList.toggle('is-hidden', which !== 'home');
        home.setAttribute('aria-hidden', which !== 'home' ? 'true' : 'false');
    }
    if (planner) {
        planner.classList.toggle('is-hidden', which !== 'planner');
        planner.setAttribute('aria-hidden', which !== 'planner' ? 'true' : 'false');
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const openPlannerDeepLink =
        new URLSearchParams(window.location.search).get('view') === 'planner' ||
        (window.location.hash && window.location.hash.toLowerCase() === '#planner');
    if (openPlannerDeepLink) {
        setActiveView('planner');
        // Optional ?ask=<prompt> deep-link: prefill the composer (e.g. from a
        // homepage feature tile). The user reviews it and hits send.
        const ask = new URLSearchParams(window.location.search).get('ask');
        if (ask) {
            const comp = document.getElementById('planner-composer-input');
            if (comp) comp.value = ask.slice(0, 500);
        }
    }

    const container = document.getElementById('flights-container');
    const searchBtn = document.querySelector('.search-btn');
    const originInput = document.querySelector('.search-input');
    const dateListEl = document.getElementById('date-list');
    const toggleHelp = document.getElementById('toggle-help');

    let selectedDateIso = '';
    let flightDirection = 'outbound';
    /** When set, Home search queries only this airport (from Routes deep link). */
    let fareSearchDestFilter = null;
    let lastAggregatedResults = [];

    const preParams = new URLSearchParams(window.location.search);
    const preOrigin = preParams.get('origin') || preParams.get('from');
    const preDest = preParams.get('dest') || preParams.get('destination');
    const preDate = preParams.get('date');
    const preDir = (preParams.get('direction') || '').toLowerCase();
    const preScreen = (preParams.get('screen') || '').toLowerCase();

    if (preOrigin && originInput) {
        const o = preOrigin.trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
        if (o.length === 3) {
            originInput.value = o;
            const chipCode = document.querySelector('.airport-chip .code');
            if (chipCode) chipCode.textContent = o;
        }
    }
    if (preDest) {
        const d = preDest.trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
        if (d.length === 3) fareSearchDestFilter = d;
    }
    if (preDir === 'inbound' || preDir === 'outbound') {
        flightDirection = preDir;
    }

    const updateContext = () => {
        const origin = (originInput && originInput.value.trim().toUpperCase()) || 'XNA';
        const destHint = fareSearchDestFilter ? ` · ${fareSearchDestFilter}` : '';
        setResultsContext(origin, selectedDateIso, flightDirection === 'inbound', destHint);
    };

    document.querySelectorAll('[data-nav]').forEach(link => {
        link.addEventListener('click', e => {
            e.preventDefault();
            const nav = link.getAttribute('data-nav');
            if (nav === 'home' || nav === 'planner') {
                setActiveView(nav);
                closeDrawer();
            }
        });
    });

    document.querySelectorAll('[data-open-planner]').forEach(btn => {
        btn.addEventListener('click', () => setActiveView('planner'));
    });

    const toggleRoot = document.getElementById('flight-direction-toggle');
    if (toggleRoot) {
        toggleRoot.querySelectorAll('[data-dir]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-dir') === flightDirection);
            btn.addEventListener('click', () => {
                flightDirection = btn.getAttribute('data-dir');
                toggleRoot.querySelectorAll('[data-dir]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                if (toggleHelp) {
                    toggleHelp.textContent =
                        flightDirection === 'inbound'
                            ? 'Searching return fares from popular destinations back to your home airport.'
                            : 'Searching flights departing from your origin.';
                }
                updateContext();
            });
        });
    }

    if (dateListEl) {
        selectedDateIso = buildDateCards(dateListEl);
        wireDateCards(dateListEl, iso => {
            selectedDateIso = iso;
            updateContext();
        });

        if (preDate && /^\d{4}-\d{2}-\d{2}$/.test(preDate.trim())) {
            const cleanPreDate = preDate.trim();
            ensureDateCard(dateListEl, cleanPreDate, isoPick => {
                selectedDateIso = isoPick;
                updateContext();
            });
            dateListEl.querySelectorAll('.date-card').forEach(c => {
                c.classList.toggle('active', c.dataset.iso === cleanPreDate);
            });
            selectedDateIso = cleanPreDate;
        }

        // Auto-center the active date card on page load
        setTimeout(() => {
            const activeCard = dateListEl.querySelector('.date-card.active');
            if (activeCard) {
                activeCard.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
            }
        }, 150);
    }

    const calendarBtn = document.querySelector('.date-actions .text-btn');
    if (calendarBtn && dateListEl) {
        calendarBtn.addEventListener('click', () => {
            dateListEl.closest('.date-selection')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            window.setTimeout(() => {
                const active = dateListEl.querySelector('.date-card.active');
                active?.focus();
            }, 400);
        });
    }

    showGridState(container, emptyHomeStateHtml(), 'results-state--empty');

    updateContext();

    window.switchSearchDateAndRun = function(iso, destFilter = undefined) {
        if (!iso) return;
        if (destFilter !== undefined) {
            fareSearchDestFilter = destFilter || null;
        }
        if (dateListEl) {
            ensureDateCard(dateListEl, iso, isoPick => {
                selectedDateIso = isoPick;
                updateContext();
            });
            dateListEl.querySelectorAll('.date-card').forEach(c => c.classList.toggle('active', c.dataset.iso === iso));
            const targetCard = dateListEl.querySelector(`[data-iso="${iso}"]`);
            if (targetCard) {
                targetCard.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            }
        }
        selectedDateIso = iso;
        updateContext();
        handleSearch();
    };

    document.addEventListener('gowilder:apply-planner-date', e => {
        const iso = e.detail && e.detail.iso;
        if (!iso || !dateListEl) return;
        ensureDateCard(dateListEl, iso, isoPick => {
            selectedDateIso = isoPick;
            updateContext();
        });
        
        const targetCard = dateListEl.querySelector(`[data-iso="${iso}"]`);
        dateListEl.querySelectorAll('.date-card').forEach(c => c.classList.toggle('active', c.dataset.iso === iso));
        if (targetCard) {
            targetCard.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        }

        selectedDateIso = iso;
        updateContext();
        setActiveView('home');
    });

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

    window.loadReturnFlightsForCard = async function(cardId, retOrigin, retDest, retDateIso) {
        const resultsEl = document.getElementById(`return-results-${cardId}`);
        const dateInputEl = document.getElementById(`return-date-input-${cardId}`);
        if (!resultsEl) return;
        if (dateInputEl && dateInputEl.value !== retDateIso) dateInputEl.value = retDateIso;

        // Highlight active chip
        const panel = document.getElementById(`return-panel-${cardId}`);
        if (panel) {
            panel.querySelectorAll('[data-ret-date]').forEach(btn => {
                const isAct = btn.getAttribute('data-ret-date') === retDateIso;
                btn.style.background = isAct ? 'var(--primary, #1f7a4d)' : 'rgba(31,122,77,0.08)';
                btn.style.color = isAct ? '#fff' : 'var(--text-main)';
            });
        }

        resultsEl.innerHTML = `<div style="padding:10px 0;color:var(--text-muted);font-size:0.9rem;"><i class="ph ph-spinner ph-spin"></i> Searching return flights ${escapeHtml(retOrigin)} → ${escapeHtml(retDest)} on ${escapeHtml(retDateIso)}…</div>`;
        try {
            const res = await fetch(apiUrl(`/api/search?origin=${encodeURIComponent(retOrigin)}&destination=${encodeURIComponent(retDest)}&date=${encodeURIComponent(retDateIso)}`));
            const data = await res.json();
            const flights = Array.isArray(data.flights) ? data.flights : [];
            if (!flights.length) {
                const nearRes = await fetch(apiUrl(`/api/nearby-dates?origin=${encodeURIComponent(retOrigin)}&destination=${encodeURIComponent(retDest)}&date=${encodeURIComponent(retDateIso)}`)).catch(() => null);
                const nearData = nearRes && nearRes.ok ? await nearRes.json() : null;
                const alts = (nearData && Array.isArray(nearData.alternatives)) ? nearData.alternatives : [];
                const altButtons = alts.map(a => {
                    const dLabel = parseLocalISODate(a.date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                    return `<button type="button" onclick="loadReturnFlightsForCard('${cardId}','${retOrigin}','${retDest}','${a.date}')" style="padding:6px 12px;border-radius:999px;border:1px solid var(--primary,#1f7a4d);background:rgba(31,122,77,0.1);color:var(--text-main);cursor:pointer;font-weight:600;font-size:0.85rem;">${escapeHtml(dLabel)}${a.lowestPrice ? ` ($${Math.round(a.lowestPrice)})` : ''}</button>`;
                }).join(' ');
                resultsEl.innerHTML = `
                    <div style="padding:10px 12px;border-radius:8px;background:rgba(0,0,0,0.03);font-size:0.9rem;">
                        <strong>No Frontier return flights ${escapeHtml(retOrigin)} → ${escapeHtml(retDest)} on ${escapeHtml(retDateIso)}.</strong>
                        ${altButtons ? `<div style="margin-top:8px;">Nearest operating return dates: <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">${altButtons}</div></div>` : ''}
                    </div>
                `;
                return;
            }
            const bookRetUrl = frontierBookingUrl(retOrigin, retDest, retDateIso);
            resultsEl.innerHTML = flights.map(f => {
                const gwBadge = f.goWildFare != null
                    ? `<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#1f7a4d;color:#fff;font-size:0.78rem;font-weight:600;margin-right:6px;">GoWild $${Math.round(f.goWildFare)}${f.goWildSeatsRemaining ? ` · ${f.goWildSeatsRemaining} seats` : ''}</span>`
                    : '';
                const legsSummary = Array.isArray(f.legs) && f.legs.length
                    ? f.legs.map(l => `F9 ${l.flightNumber} (${l.origin} ${l.departureTime} → ${l.destination} ${l.arrivalTime})`).join(' + ')
                    : '';
                return `
                    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding:10px 12px;margin-top:8px;border-radius:8px;border:1px solid var(--border-subtle,#e2e0d8);background:var(--bg-glass-heavy,#fff);">
                        <div>
                            <div style="font-weight:600;font-size:0.96rem;">${escapeHtml(f.departureTime)} → ${escapeHtml(f.arrivalTime)} · <span style="color:var(--text-muted);font-weight:500;">${escapeHtml(f.duration)} · ${escapeHtml(f.stopsText)}</span></div>
                            ${legsSummary ? `<div style="font-size:0.82rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(legsSummary)}</div>` : ''}
                        </div>
                        <div style="display:flex;align-items:center;gap:10px;">
                            <div style="text-align:right;">
                                ${gwBadge}
                                <span style="font-weight:700;font-size:1.05rem;">$${Math.round(f.price || f.standardFare || 0)}</span>
                            </div>
                            <a href="${escapeHtml(bookRetUrl)}" target="_blank" rel="noopener noreferrer" class="btn-book-card" style="display:inline-flex;padding:6px 12px;font-size:0.85rem;">Book Return <i class="ph ph-arrow-square-out" style="margin-left:4px;"></i></a>
                        </div>
                    </div>
                `;
            }).join('');
        } catch (err) {
            resultsEl.innerHTML = `<div style="color:#b91c1c;font-size:0.88rem;">Could not load return flights: ${escapeHtml(err.message)}</div>`;
        }
    };

    window.openReturnFlightsPanel = function(cardId, depAirport, arrAirport, outboundDateIso) {
        const drawer = document.getElementById(`legs-${cardId}`);
        const arrow = document.getElementById(`arrow-${cardId}`);
        if (drawer && !drawer.classList.contains('open')) {
            drawer.classList.add('open');
            if (arrow) arrow.style.transform = 'rotate(180deg)';
        }
        const panel = document.getElementById(`return-panel-${cardId}`);
        if (!panel) return;
        panel.hidden = false;

        // Build 8 quick return date chips starting 1 day after outbound
        const baseDate = parseLocalISODate(outboundDateIso || selectedDateIso || toLocalISODate(new Date()));
        const chipsEl = document.getElementById(`return-chips-${cardId}`);
        let defaultRetIso = '';
        if (chipsEl && !chipsEl.hasChildNodes()) {
            const chips = [];
            for (let offset = 1; offset <= 10; offset++) {
                const d = new Date(baseDate);
                d.setDate(baseDate.getDate() + offset);
                const iso = toLocalISODate(d);
                const dow = d.getDay();
                // Frontier flies into XNA on Thursdays (4) & Sundays (0)
                const isPreferred = (arrAirport === 'XNA' || depAirport === 'XNA') ? (dow === 0 || dow === 4) : (offset === 3);
                if (!defaultRetIso && isPreferred) defaultRetIso = iso;
                const label = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                chips.push(`<button type="button" data-ret-date="${iso}" onclick="loadReturnFlightsForCard('${cardId}','${arrAirport}','${depAirport}','${iso}')" style="padding:5px 10px;border-radius:999px;border:1px solid var(--border-subtle,#d5d3cb);background:rgba(31,122,77,0.08);cursor:pointer;font-size:0.82rem;font-weight:${isPreferred ? '600' : '400'};">${escapeHtml(label)}</button>`);
            }
            chipsEl.innerHTML = chips.join('');
        }
        if (!defaultRetIso) {
            const d = new Date(baseDate);
            d.setDate(baseDate.getDate() + 3);
            defaultRetIso = toLocalISODate(d);
        }
        window.loadReturnFlightsForCard(cardId, arrAirport, depAirport, defaultRetIso);
    };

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

    function renderLegsHtml(legs, skiplagGetOffAirport = null) {
        if (!legs || !legs.length) return `<p class="no-legs">No leg breakdown available.</p>`;
        
        let html = `<div class="legs-timeline">`;
        legs.forEach((leg, idx) => {
            const isSkiplagGetOff = skiplagGetOffAirport && leg.destination === skiplagGetOffAirport;
            const isSkippedLeg = skiplagGetOffAirport && idx > legs.findIndex(l => l.destination === skiplagGetOffAirport);
            const legIso = String(leg.departureDate || leg.departureDateTime || selectedDateIso || '').slice(0, 10);
            const legGwUrl = (leg.origin && leg.destination && /^\d{4}-\d{2}-\d{2}$/.test(legIso))
                ? frontierBookingUrl(leg.origin, leg.destination, legIso, 'GW')
                : null;

            html += `
                <div class="leg-item ${isSkippedLeg ? 'skipped-leg' : ''} ${isSkiplagGetOff ? 'get-off-leg' : ''}">
                    <div class="leg-indicator">
                        <div class="indicator-node"></div>
                        ${idx < legs.length - 1 ? '<div class="indicator-line"></div>' : ''}
                    </div>
                    <div class="leg-content">
                        <div class="leg-header">
                            <h4>Leg ${idx + 1}: ${leg.origin} <i class="ph ph-arrow-right"></i> ${leg.destination}</h4>
                            <span class="flight-num">Flight F9 #${leg.flightNumber}</span>
                        </div>
                        <div class="leg-times">
                            <div><i class="ph ph-clock"></i> Depart: <strong>${leg.departureTime || ''}</strong> (${formatLegDate(leg.departureDate || leg.departureDateTime)})</div>
                            <div><i class="ph ph-check-circle"></i> Arrive: <strong>${leg.arrivalTime || ''}</strong> (${formatLegDate(leg.arrivalDate || leg.arrivalDateTime)})</div>
                        </div>
                        <div class="leg-meta" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                            <span>Duration: ${leg.duration || ''}</span>
                            ${legGwUrl ? `<a href="${escapeHtml(legGwUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:0.8rem;font-weight:600;color:var(--primary,#1f7a4d);text-decoration:none;">Book Leg ${idx + 1} (${leg.origin}→${leg.destination}) on GoWild ↗</a>` : ''}
                            ${isSkiplagGetOff ? `<span class="get-off-callout"><i class="ph ph-user-check"></i> GET OFF HERE — SKIP NEXT LEGS</span>` : ''}
                            ${isSkippedLeg ? `<span class="skipped-callout"><i class="ph ph-x-circle"></i> DISCARDED LEG</span>` : ''}
                        </div>
                    </div>
                </div>
            `;
        });
        html += `</div>`;
        return html;
    }

    function renderFlightCard(flight, destInfo, index) {
        const card = document.createElement('div');
        const cardId = `flight-${index}`;
        const gwFare = Number(flight.goWildFare);
        const stdFare = Number(flight.standardFare || flight.price);
        const hasGoWild = Number.isFinite(gwFare) && gwFare > 0;
        card.className = 'flight-card' + ((flight.isGoWild || hasGoWild) ? ' is-gowild-card' : '');
        card.tabIndex = 0;
        card.style.animationDelay = `${index * 0.045}s`;

        const origin = (originInput && originInput.value.trim().toUpperCase()) || 'XNA';
        const depAirport = flightDirection === 'inbound' ? destInfo.code : origin;
        const arrAirport = flightDirection === 'inbound' ? origin : destInfo.code;
        const bookGwUrl = frontierBookingUrl(depAirport, arrAirport, selectedDateIso, 'GW');
        const bookStdUrl = frontierBookingUrl(depAirport, arrAirport, selectedDateIso, 'STD');

        const seats = hasGoWild ? Number(flight.goWildSeatsRemaining) : Number(flight.standardSeatsRemaining);
        const availBits = [];
        if (hasGoWild) {
            availBits.push(
                `<a href="${escapeHtml(bookGwUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation();" class="avail-chip avail-gowild is-on" style="text-decoration:none;"><i class="ph-fill ph-lightning"></i> GoWild! $${gwFare.toFixed(2)}${seats > 0 ? ` · ${seats} seats` : ''} · Book GoWild ↗</a>`
            );
        }
        if (Number.isFinite(stdFare) && stdFare > 0) {
            availBits.push(
                `<a href="${escapeHtml(bookStdUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation();" class="avail-chip" style="text-decoration:none;"><i class="ph ph-ticket"></i> Standard $${stdFare.toFixed(2)} ↗</a>`
            );
        }
        availBits.push(
            `<button type="button" class="avail-chip" style="cursor:pointer;border:1px solid var(--primary,#1f7a4d);background:rgba(31,122,77,0.08);color:var(--text-main);font-weight:600;" onclick="event.stopPropagation(); openReturnFlightsPanel('${cardId}','${depAirport}','${arrAirport}','${selectedDateIso}')"><i class="ph ph-arrows-left-right"></i> Find Return (${arrAirport} → ${depAirport})</button>`
        );
        const availStrip = availBits.length ? `<div class="card-availability">${availBits.join('')}</div>` : '';

        const headlinePrice = hasGoWild ? gwFare : stdFare;
        const headlineLabel = hasGoWild ? 'GoWild! Fare' : 'Standard';

        card.innerHTML = `
            <div class="card-summary" onclick="toggleLegs('${cardId}')">
                <div class="card-left">
                    <div class="airline-badge">
                        <i class="ph ph-airplane"></i>
                        <span>${flight.airline || flight.carrier || 'Frontier'}</span>
                    </div>
                    <div class="time-block">
                        <div class="times">${flight.departureTime} – ${flight.arrivalTime}</div>
                        <div class="route-airports">${depAirport} <i class="ph ph-arrow-right"></i> ${arrAirport} <small style="color:var(--text-muted);font-weight:400;margin-left:4px;">${escapeHtml(destInfo.dest || '')}</small></div>
                    </div>
                </div>
                <div class="card-mid">
                    <div class="duration-text">${flight.duration}</div>
                    <div class="stops-badge ${flight.stops === 0 ? 'nonstop' : 'stops'}">
                        ${flight.stopsText || (flight.stops === 0 ? 'Nonstop' : `${flight.stops} stop(s)`)}
                    </div>
                </div>
                <div class="card-right">
                    <div class="price-box">
                        <span class="price-val">$${Math.round(headlinePrice || flight.price || 0)}</span>
                        <span class="price-lbl">${headlineLabel}</span>
                    </div>
                    <i class="ph ph-caret-down expand-arrow" id="arrow-${cardId}"></i>
                </div>
            </div>
            ${availStrip}
            <div class="card-details-drawer" id="legs-${cardId}">
                <div class="details-inner">
                    ${renderLegsHtml(flight.legs)}
                    <div style="margin-top: 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                        <button type="button" class="btn-secondary" style="padding:8px 14px;border-radius:8px;cursor:pointer;" onclick="openReturnFlightsPanel('${cardId}','${depAirport}','${arrAirport}','${selectedDateIso}')">
                            <i class="ph ph-arrows-left-right" aria-hidden="true"></i> Find Return Flights (${arrAirport} → ${depAirport})
                        </button>
                        <div style="display:flex;flex-wrap:wrap;gap:8px;">
                            <a href="${escapeHtml(bookGwUrl)}" target="_blank" rel="noopener noreferrer" class="btn-book-card" style="display: inline-flex; background: var(--gw-green, #1f7a4d);">
                                <span>Book GoWild! (${depAirport} → ${arrAirport})${hasGoWild ? ` · $${gwFare.toFixed(2)}` : ''}</span>
                                <i class="ph ph-arrow-square-out" aria-hidden="true" style="margin-left: 4px;"></i>
                            </a>
                            <a href="${escapeHtml(bookStdUrl)}" target="_blank" rel="noopener noreferrer" class="btn-book-card" style="display: inline-flex; opacity: 0.9;">
                                <span>Book Standard${Number.isFinite(stdFare) && stdFare > 0 ? ` · $${stdFare.toFixed(2)}` : ''}</span>
                                <i class="ph ph-arrow-square-out" aria-hidden="true" style="margin-left: 4px;"></i>
                            </a>
                        </div>
                    </div>
                    <div id="return-panel-${cardId}" hidden style="margin-top:16px;padding-top:14px;border-top:1px dashed var(--border-subtle,#d5d3cb);">
                        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
                            <strong style="font-size:0.95rem;"><i class="ph ph-airplane-landing"></i> Return Flights: ${arrAirport} → ${depAirport}</strong>
                            <input type="date" id="return-date-input-${cardId}" class="search-input" style="width:auto;padding:4px 8px;font-size:0.85rem;" onchange="loadReturnFlightsForCard('${cardId}','${arrAirport}','${depAirport}',this.value)">
                        </div>
                        <div id="return-chips-${cardId}" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;"></div>
                        <div id="return-results-${cardId}"></div>
                    </div>
                </div>
            </div>
        `;

        container.appendChild(card);
    }

    function applyFiltersAndRender() {
        if (!lastAggregatedResults || lastAggregatedResults.length === 0) return;

        const stopsEl = document.getElementById('filter-stops');
        const priceEl = document.getElementById('filter-price');
        const fareEl = document.getElementById('filter-fare');
        const sortEl = document.getElementById('filter-sort');

        const stopsVal = stopsEl ? stopsEl.value : 'any';
        const priceVal = priceEl ? priceEl.value : 'any';
        const fareVal = fareEl ? fareEl.value : 'all';
        const sortVal = sortEl ? sortEl.value : 'price';

        // 1. Filter results
        let filtered = [...lastAggregatedResults];

        if (stopsVal === 'nonstop') {
            filtered = filtered.filter(item => item.flight.stops === 0);
        }

        if (priceVal !== 'any') {
            const maxPrice = Number(priceVal);
            filtered = filtered.filter(item => Number(item.flight.goWildFare || item.flight.price) <= maxPrice);
        }

        if (fareVal === 'gowild') {
            filtered = filtered.filter(item => item.flight.isGoWild === true || Number(item.flight.goWildFare) > 0);
        } else if (fareVal === 'standard') {
            filtered = filtered.filter(item => Number(item.flight.standardFare || item.flight.price) > 0);
        }

        // 2. Sort results
        if (sortVal === 'price') {
            filtered.sort((a, b) => {
                const pa = Number(a.flight.goWildFare || a.flight.price || 0);
                const pb = Number(b.flight.goWildFare || b.flight.price || 0);
                return pa - pb;
            });
        } else if (sortVal === 'duration') {
            filtered.sort((a, b) => {
                const getSec = f => {
                    if (f.durationSeconds) return f.durationSeconds;
                    const match = /(\d+)\s*(?:h|hr|hrs)/i.exec(f.duration);
                    const minMatch = /(\d+)\s*(?:m|min|mins)/i.exec(f.duration);
                    const h = match ? Number(match[1]) : 0;
                    const m = minMatch ? Number(minMatch[1]) : 0;
                    return h * 3600 + m * 60;
                };
                return getSec(a.flight) - getSec(b.flight);
            });
        } else if (sortVal === 'dest') {
            filtered.sort((a, b) => a.destInfo.dest.localeCompare(b.destInfo.dest));
        }

        // 3. Render filtered
        container.innerHTML = '';
        if (filtered.length === 0) {
            showGridState(container, '<strong>No flights match your filters.</strong><br>Try widening your price range or stops criteria.', '');
        } else {
            filtered.forEach((row, idx) => {
                renderFlightCard(row.flight, row.destInfo, idx);
            });
        }
    }

    // Bind change events to interactive filter select dropdowns
    ['filter-stops', 'filter-price', 'filter-fare', 'filter-sort'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', applyFiltersAndRender);
        }
    });

    async function handleSearch() {
        const origin = (originInput && originInput.value.trim().toUpperCase()) || 'XNA';
        const dateStr = selectedDateIso || toLocalISODate(new Date());

        // Swap the feature-grid landing out for the live results region.
        document.getElementById('home-landing')?.classList.add('is-hidden');
        document.getElementById('results-live')?.classList.remove('is-hidden');

        if (!dateStr) {
            showGridState(container, '<strong>Pick a travel date first.</strong>', '');
            return;
        }

        updateContext();

        const searchDestinations = destinationsForHomeSearch(fareSearchDestFilter);

        showGridState(
            container,
            `<i class="ph ph-spinner ph-spin" aria-hidden="true"></i> Searching ${searchDestinations.length} route${searchDestinations.length === 1 ? '' : 's'}…`,
            'results-state--loading'
        );

        searchBtn.disabled = true;
        searchBtn.innerHTML = `<span>Searching…</span> <i class="ph ph-spinner ph-spin" aria-hidden="true"></i>`;

        const aggregated = [];
        let searchFault = '';

        await Promise.all(
            searchDestinations.map(async (dest, i) => {
                try {
                    const from = flightDirection === 'inbound' ? dest.code : origin;
                    const to = flightDirection === 'inbound' ? origin : dest.code;

                    const response = await fetch(
                        apiUrl(
                            `/api/search?origin=${encodeURIComponent(from)}&destination=${encodeURIComponent(
                                to
                            )}&date=${encodeURIComponent(dateStr)}`
                        )
                    );

                    if (!response.ok) {
                        if (!searchFault) {
                            try {
                                const errBody = await response.json();
                                const parts = [errBody.error, errBody.hint].filter(Boolean);
                                searchFault = parts.join(' — ') || `Server error (${response.status})`;
                            } catch {
                                searchFault = `Server error (${response.status})`;
                            }
                        }
                        return;
                    }

                    const data = await response.json();
                    if (!data.flights || data.flights.length === 0) {
                        return;
                    }

                    const sorted = [...data.flights].sort((a, b) => Number(a.price) - Number(b.price));
                    aggregated.push({
                        flight: sorted[0],
                        destInfo: dest,
                        order: i,
                    });
                } catch {
                    /* one route failed; continue */
                }
            })
        );

        container.innerHTML = '';
        lastAggregatedResults = aggregated; // Save the raw search results

        const dirPhrase = flightDirection === 'inbound' ? `into ${origin}` : `from ${origin}`;

        if (aggregated.length === 0) {
            let nearbyHtml = '';
            try {
                const nearRes = await fetch(
                    apiUrl(
                        `/api/nearby-dates?origin=${encodeURIComponent(origin)}${
                            fareSearchDestFilter ? `&destination=${encodeURIComponent(fareSearchDestFilter)}` : ''
                        }&date=${encodeURIComponent(dateStr)}`
                    )
                );
                if (nearRes.ok) {
                    const nearData = await nearRes.json();
                    const alts = Array.isArray(nearData.alternatives) ? nearData.alternatives : [];
                    if (alts.length > 0) {
                        const btns = alts.map(a => {
                            const dLabel = parseLocalISODate(a.date).toLocaleDateString('en-US', {
                                weekday: 'short',
                                month: 'short',
                                day: 'numeric',
                            });
                            return `<button type="button" onclick="switchSearchDateAndRun('${a.date}')" class="btn-primary" style="width:auto;padding:8px 14px;font-size:0.9rem;display:inline-flex;align-items:center;gap:6px;"><i class="ph ph-calendar-check"></i> ${escapeHtml(dLabel)}${a.lowestPrice ? ` · from $${Math.round(a.lowestPrice)}` : ''}</button>`;
                        }).join(' ');
                        nearbyHtml = `
                            <div style="margin-top:14px;padding:14px;border-radius:10px;background:rgba(31,122,77,0.08);border:1px solid rgba(31,122,77,0.25);">
                                <div style="font-weight:600;margin-bottom:8px;">Frontier doesn't fly ${escapeHtml(dirPhrase)} on ${escapeHtml(dateStr)} — nearest operating dates:</div>
                                <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;">${btns}</div>
                                <div style="margin-top:10px;font-size:0.86rem;">
                                    Or jump directly to <strong>XNA → MIA</strong> on <a href="#" onclick="event.preventDefault(); switchSearchDateAndRun('2026-10-29','MIA')">Thu, Oct 29</a> or <a href="anywhere.html?origin=${encodeURIComponent(origin)}&date=${encodeURIComponent(alts[0].date)}">search all 48 destinations on Anywhere →</a>
                                </div>
                            </div>
                        `;
                    }
                }
            } catch {
                /* ignore nearby probe failure */
            }
            const faultLine = searchFault
                ? `<br><span class="results-error-detail">${escapeHtml(searchFault)}</span>`
                : '';
            showGridState(
                container,
                `<strong>No Frontier flights surfaced ${dirPhrase} on ${escapeHtml(dateStr)}.</strong><br>Frontier only operates from ${escapeHtml(origin)} on select days of the week (e.g., Thursdays &amp; Sundays for XNA).${faultLine}${nearbyHtml}`
            );
        } else {
            applyFiltersAndRender();
        }

        searchBtn.disabled = false;
        searchBtn.innerHTML = `<span>Search ${flightDirection === 'inbound' ? `to ${origin}` : `from ${origin}`}</span> <i class="ph-bold ph-arrow-right"></i>`;
    }

    if (originInput) {
        originInput.addEventListener('input', () => {
            fareSearchDestFilter = null;
            const o = originInput.value.trim().toUpperCase() || 'XNA';
            searchBtn.innerHTML = `<span>Search ${flightDirection === 'inbound' ? `to ${o}` : `from ${o}`}</span> <i class="ph-bold ph-arrow-right"></i>`;
            updateContext();
        });
    }

    searchBtn.addEventListener('click', handleSearch);

    // Auto-run search if deep-linked with ?date=..., ?screen=departure_flights, or ?dest=...
    if (!openPlannerDeepLink && (preDate || preDest || preScreen === 'departure_flights' || preScreen === 'return_flights')) {
        setTimeout(() => {
            handleSearch();
        }, 80);
    }

    // Delegated handler: "Open as shareable page" on any AI itinerary set.
    document.addEventListener('click', e => {
        const shareBtn = e.target.closest && e.target.closest('.plan-share-btn');
        if (!shareBtn) return;
        e.preventDefault();
        try {
            const options = JSON.parse(decodeURIComponent(shareBtn.dataset.itins || '[]'));
            if (Array.isArray(options) && options.length) plannerOpenSharePage(options);
        } catch (err) { console.warn('share decode failed', err); }
    });

    // Returning from a successful Stripe Checkout (?upgraded=1): confirm it
    // worked — without this, a paying customer lands back with no indication
    // their subscription is active. Strip the param so refreshes don't re-toast.
    if (new URLSearchParams(window.location.search).get('upgraded') === '1') {
        const params = new URLSearchParams(window.location.search);
        params.delete('upgraded');
        const qs = params.toString();
        history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
        const toast = document.createElement('div');
        toast.className = 'upgrade-toast';
        toast.innerHTML = '<i class="ph-fill ph-check-circle" aria-hidden="true"></i> You\'re subscribed — unlimited AI trip planning unlocked.';
        document.body.appendChild(toast);
        setTimeout(() => toast.classList.add('is-visible'), 50);
        setTimeout(() => { toast.classList.remove('is-visible'); setTimeout(() => toast.remove(), 400); }, 6000);
    }

    // Delegated handler: "Upgrade" CTA on the AI Planner paywall panel.
    document.addEventListener('click', async e => {
        const upgradeBtn = e.target.closest && e.target.closest('.paywall-panel__cta');
        if (!upgradeBtn) return;
        e.preventDefault();
        const original = upgradeBtn.textContent;
        upgradeBtn.disabled = true;
        upgradeBtn.textContent = 'Redirecting…';
        try {
            const res = await fetch('/api/checkout/create-session', { method: 'POST' });
            const data = await res.json();
            if (!res.ok || !data.url) throw new Error(data.error || 'Could not start checkout.');
            window.location.href = data.url;
        } catch (err) {
            upgradeBtn.disabled = false;
            upgradeBtn.textContent = original;
            alert(err.message || 'Could not start checkout — try again.');
        }
    });

    const menuBtn = document.querySelector('.mobile-menu-btn');
    const drawerClose = document.getElementById('mobile-drawer-close');
    const drawerOverlay = document.getElementById('mobile-drawer-overlay');

    if (menuBtn) {
        menuBtn.addEventListener('click', () => {
            const open = menuBtn.getAttribute('aria-expanded') === 'true';
            if (open) closeDrawer();
            else openDrawer();
        });
    }

    if (drawerClose) {
        drawerClose.addEventListener('click', () => {
            closeDrawer();
        });
    }

    if (drawerOverlay) {
        drawerOverlay.addEventListener('click', () => {
            closeDrawer();
        });
    }

    /* ——— Trip Planner (chat + live fare scan) ——— */
    const plannerComposer = document.getElementById('planner-composer-input');
    const plannerSend = document.getElementById('planner-send');
    const plannerFollowups = document.getElementById('planner-followups');
    const plannerConvosEl = document.getElementById('planner-convos');
    const plannerFeed = document.getElementById('planner-chat-feed');
    const plannerChatScroll = document.getElementById('planner-chat-scroll');
    const plannerChatTitle = document.getElementById('planner-chat-title');
    const plannerChatSubtitle = document.getElementById('planner-chat-subtitle');
    const plannerSidebarPanel = document.getElementById('planner-sidebar-panel');
    const plannerSidebarOverlay = document.getElementById('planner-sidebar-overlay');
    const plannerOpenSidebar = document.getElementById('planner-open-sidebar');
    const plannerNewChatSidebar = document.getElementById('planner-new-chat');

    const plannerOrigin = document.getElementById('planner-origin');
    const plannerHub = document.getElementById('planner-hub');
    const plannerStart = document.getElementById('planner-start');
    const plannerEnd = document.getElementById('planner-end');
    const plannerParse = document.getElementById('planner-parse');
    const plannerRun = document.getElementById('planner-run');
    const plannerReset = document.getElementById('planner-reset');
    const plannerResults = document.getElementById('planner-results');

    let plannerStore = plannerLoadStore();

    const PLANNER_QUICK_PROMPTS = [
        {
            label: 'Florida + hub + 3 airports',
            prompt:
                'Florida, June 3–10. Route: XNA → DEN → MCO or TPA or FLL. Visiting friends near Orlando and SeaWorld — find best outbound dates.',
        },
        {
            label: 'Flexible — cheapest days',
            prompt:
                'I’m flexible on dates. Home XNA, connect via DEN. Compare MCO, TPA, and FLL for the cheapest outbound days in the next two weeks.',
        },
        {
            label: 'Cheapest days to LAS',
            prompt: 'Destination Las Vegas, flexible in the next two weeks from XNA via DEN. Rank the cheapest departure days.',
        },
    ];

    const PLANNER_FOLLOWUP_CHIPS = [
        { label: 'Try Dallas (DFW) instead of Denver', prompt: 'Same trip idea but route via DFW instead of DEN — compare cheapest days.' },
        { label: 'Rank return legs later', prompt: 'For the best outbound day you found, what should I expect for return flights FL → DEN → XNA?' },
        { label: 'Widen date window +2 weeks', prompt: 'Expand my search window by two more weeks and rerun — still XNA to Florida via DEN.' },
    ];

    function plannerPersistStore() {
        plannerSaveStore(plannerStore);
    }

    function plannerShrinkFlight(f) {
        if (!f) return null;
        return {
            price: f.price,
            departureTime: f.departureTime,
            arrivalTime: f.arrivalTime,
            duration: f.duration,
            stops: f.stops,
            stopsText: f.stopsText,
        };
    }

    function defaultFloridaChecks(targets) {
        document.querySelectorAll('.planner-checks input[name="fl"]').forEach(cb => {
            cb.checked = targets.includes(cb.value);
        });
    }

    function readFloridaSelections() {
        const sel = [];
        document.querySelectorAll('.planner-checks input[name="fl"]:checked').forEach(cb => sel.push(cb.value));
        return sel;
    }

    function fillPlannerDatesFallback() {
        const today = new Date();
        const start = new Date(today);
        start.setDate(start.getDate() + 1);
        const end = new Date(start);
        end.setDate(end.getDate() + 7);
        if (plannerStart) plannerStart.value = toLocalISODate(start);
        if (plannerEnd) plannerEnd.value = toLocalISODate(end);
    }

    function plannerEnsureConversation() {
        if (!plannerStore.conversations.length) {
            const conv = {
                id: plannerGenId(),
                title: 'Trip Planner',
                updatedAt: Date.now(),
                messages: [],
            };
            plannerStore.conversations.push(conv);
            plannerStore.activeId = conv.id;
            plannerPersistStore();
            return;
        }
        if (!plannerStore.activeId || !plannerStore.conversations.some(c => c.id === plannerStore.activeId)) {
            const sorted = [...plannerStore.conversations].sort((a, b) => b.updatedAt - a.updatedAt);
            plannerStore.activeId = sorted[0].id;
            plannerPersistStore();
        }
    }

    function plannerActiveConversation() {
        return plannerStore.conversations.find(c => c.id === plannerStore.activeId);
    }

    function plannerCloseSidebarMobile() {
        if (!plannerSidebarPanel || !plannerSidebarOverlay) return;
        plannerSidebarPanel.classList.remove('is-open');
        plannerSidebarOverlay.classList.remove('is-visible');
        plannerSidebarOverlay.setAttribute('aria-hidden', 'true');
    }

    function plannerOpenSidebarMobile() {
        if (!plannerSidebarPanel || !plannerSidebarOverlay) return;
        plannerSidebarPanel.classList.add('is-open');
        plannerSidebarOverlay.classList.add('is-visible');
        plannerSidebarOverlay.setAttribute('aria-hidden', 'false');
    }

    function plannerAutosizeComposer() {
        if (!plannerComposer) return;
        plannerComposer.style.height = 'auto';
        plannerComposer.style.height = `${Math.min(plannerComposer.scrollHeight, 140)}px`;
    }

    function plannerSyncSendEnabled() {
        if (!plannerSend || !plannerComposer) return;
        const ok = plannerComposer.value.trim().length > 0;
        plannerSend.disabled = !ok;
    }

    function plannerWelcomeHtml() {
        const examples = [
            { emoji: '🗺️', label: 'Turn a trip home into a GoWild adventure (fun detours)', prompt: "I have a Frontier GoWild pass. Turn my trip from Orlando (MCO) home to XNA into a fun multi-city adventure — show creative routings (a beach stop, a night in Vegas, etc.), the GoWild fare per leg, and how much extra each detour costs vs. going straight home." },
            { emoji: '🗽', label: 'Cheapest weekend MCO → NYC in July (try LGA & EWR)', prompt: "What's the cheapest weekend to fly from Orlando (MCO) to the New York City area in July 2026? Compare LGA and EWR, not just JFK." },
            { emoji: '🏖️', label: 'A cheap warm getaway from Orlando, flexible dates', prompt: "Find me the cheapest warm-weather long-weekend getaway from Orlando (MCO) in July 2026. I'm flexible on dates and open to a cheap connection or an overnight if it saves real money. Give me 2–3 ranked options." },
        ];
        const cards = examples.map(e =>
            `<button type="button" class="planner-example" data-prompt="${escapeHtml(e.prompt)}">
                <span class="planner-example__emoji">${e.emoji}</span>
                <span class="planner-example__label">${escapeHtml(e.label)}</span>
                <i class="ph ph-arrow-up-right" aria-hidden="true"></i>
            </button>`
        ).join('');
        return `
<div class="planner-welcome">
  <div class="planner-welcome__badge"><i class="ph-fill ph-sparkle" aria-hidden="true"></i> AI Trip Architect</div>
  <h2 class="planner-welcome__title">Tell me where you want to go — I'll find the cheapest way there.</h2>
  <p class="planner-welcome__sub">I search <strong>real Frontier fares</strong> across whole months, compare nearby metro airports, and build a concrete plan with dates and prices — connections and overnights included. Just describe your trip and how flexible you are.</p>
  <div class="planner-welcome__examples">${cards}</div>
</div>`;
    }

    function plannerRenderAssistantPayload(payload) {
        if (payload.ai) {
            let html = '';
            if (payload.tools && payload.tools.length) {
                html += '<div class="planner-tooltrail">';
                payload.tools.forEach(t => {
                    const icon = t.status === 'done' ? 'ph-check-circle' : t.status === 'error' ? 'ph-warning-circle' : 'ph-circle-notch ph-spin';
                    const label = t.status === 'running' ? plannerToolLabel(t) : (t.summary || plannerToolLabel(t));
                    html += `<div class="planner-toolchip planner-toolchip--${t.status}"><i class="ph ${icon}" aria-hidden="true"></i><span>${escapeHtml(label)}</span></div>`;
                });
                html += '</div>';
            }
            if (payload.upgradeRequired) {
                html += plannerPaywallHtml();
            } else if (payload.itineraries && payload.itineraries.length) {
                html += plannerItineraryHtml(payload.itineraries);
                const enc = encodeURIComponent(JSON.stringify(payload.itineraries));
                html += `<div class="plan-itins-bar"><button type="button" class="plan-share-btn" data-itins="${enc}"><i class="ph ph-export" aria-hidden="true"></i> Open as shareable page</button></div>`;
            }
            if (payload.error) {
                html += `<div class="planner-assistant-prose"><p>${escapeHtml(payload.error)}</p></div>`;
            } else if (payload.markdown) {
                html += `<div class="planner-assistant-prose planner-md">${renderPlannerMarkdown(payload.markdown)}</div>`;
                if (payload.streaming) html += '<span class="planner-caret" aria-hidden="true"></span>';
            } else if (payload.streaming) {
                html += `<div class="planner-thinking"><i class="ph ph-spinner ph-spin" aria-hidden="true"></i><span>Planning your trip…</span></div>`;
            }
            return html;
        }
        if (payload.thinking) {
            return `<div class="planner-thinking"><i class="ph ph-spinner ph-spin" aria-hidden="true"></i><span>Scanning fares across your window…</span></div>`;
        }
        if (payload.parseNote) {
            return `<div class="planner-assistant-prose"><p>${escapeHtml(payload.parseNote)}</p></div>`;
        }
        if (payload.error) {
            return `<div class="planner-assistant-prose"><p>${escapeHtml(payload.error)}</p></div>`;
        }

        let html = '';

        if (payload.chips && payload.chips.length) {
            const chips = payload.chips.map(c => `<span class="planner-chip">${escapeHtml(c)}</span>`).join('');
            html += `<div class="planner-search-chips">
                <div class="planner-search-chips__label"><i class="ph ph-magnifying-glass" aria-hidden="true"></i><span>Searched:</span></div>
                <div class="planner-chip-row">${chips}</div>
              </div>`;
        }

        html += `<div class="planner-assistant-prose">`;
        (payload.paragraphs || []).forEach(p => {
            html += `<p>${escapeHtml(p)}</p>`;
        });
        html += `</div>`;

        const fmtLong = new Intl.DateTimeFormat('en-US', {
            weekday: 'long',
            month: 'short',
            day: 'numeric',
            year: 'numeric',
        });

        if (payload.topScores && payload.topScores.length) {
            html += plannerRankCardsHtml(payload.topScores, fmtLong, payload.effectiveOrigin, payload.hub);
            html += `<p style="margin-top:12px;font-size:13px;color:var(--text-muted)">Showing up to ${payload.windowDays} scanned day(s). Tap a row to send that departure date to Home search.</p>`;
        }

        if (payload.enrichedRows && payload.enrichedRows.length) {
            html += `<div class="planner-section-label">Sample lowest fares (top days)</div>`;
            payload.enrichedRows.forEach(row => {
                html += `<p style="font-size:13px;font-weight:600;margin:12px 0 6px">${escapeHtml(
                    fmtLong.format(parseLocalISODate(row.iso))
                )} · ${escapeHtml(row.floridaCode)} · ~$${Math.round(row.total)}</p>`;
                if (row.mode === 'via-hub' && payload.hub) {
                    html += plannerFlightCardHtml(payload.effectiveOrigin, payload.hub, row.leg1Flight, row.iso);
                    html += plannerFlightCardHtml(payload.hub, row.floridaCode, row.leg2Flight, row.iso);
                } else {
                    html += plannerFlightCardHtml(payload.effectiveOrigin, row.floridaCode, row.leg1Flight, row.iso);
                }
            });
        }

        if (payload.flHint) {
            html += `<p style="margin-top:14px;font-size:13px;color:var(--text-muted)">${escapeHtml(payload.flHint)}</p>`;
        }

        return html;
    }

    function plannerWireRankCards(rootEl, topScores) {
        if (!rootEl || !topScores || !topScores.length) return;
        rootEl.querySelectorAll('.planner-rank-card').forEach(card => {
            card.style.cursor = 'pointer';
            card.title = 'Use this departure date on Home';
            card.addEventListener('click', () => {
                const idx = Number(card.getAttribute('data-planner-rank-idx'));
                const row = topScores[idx];
                if (!row) return;
                document.dispatchEvent(new CustomEvent('gowilder:apply-planner-date', { detail: { iso: row.iso } }));
            });
        });
    }

    function plannerScrollFeedToBottom() {
        const el = plannerChatScroll || plannerFeed;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    }

    function plannerRenderFollowups() {
        if (!plannerFollowups) return;
        plannerFollowups.innerHTML = '';
        [...PLANNER_QUICK_PROMPTS, ...PLANNER_FOLLOWUP_CHIPS].forEach(item => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'chip-btn';
            b.textContent = item.label;
            b.addEventListener('click', () => {
                if (!plannerComposer) return;
                plannerComposer.value = item.prompt;
                plannerAutosizeComposer();
                plannerSyncSendEnabled();
                plannerComposer.focus();
            });
            plannerFollowups.appendChild(b);
        });
    }

    function plannerRenderConversationList() {
        if (!plannerConvosEl) return;
        plannerConvosEl.innerHTML = '';
        const sorted = [...plannerStore.conversations].sort((a, b) => b.updatedAt - a.updatedAt);

        sorted.forEach(conv => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `planner-convo-btn${conv.id === plannerStore.activeId ? ' is-active' : ''}`;
            const lastAi = [...conv.messages].reverse().find(m => m.role === 'assistant' && m.payload && !m.payload.thinking);
            let preview = '';
            if (lastAi && lastAi.payload && lastAi.payload.paragraphs && lastAi.payload.paragraphs[0]) {
                preview = lastAi.payload.paragraphs[0];
            } else preview = 'Ask for destinations, dates, and stops…';

            btn.innerHTML = `
              <div class="planner-convo-btn__row">
                <div class="planner-convo-btn__main">
                  <div class="planner-convo-btn__title">${escapeHtml(conv.title || 'Chat')}</div>
                  <div class="planner-convo-btn__preview">${escapeHtml(preview)}</div>
                </div>
                <div class="planner-convo-btn__when">${escapeHtml(plannerRelativeTime(conv.updatedAt))}</div>
              </div>`;
            btn.addEventListener('click', () => {
                plannerStore.activeId = conv.id;
                plannerPersistStore();
                plannerRenderConversationList();
                plannerRenderChatFeed();
                plannerUpdateToolbar();
                plannerCloseSidebarMobile();
            });
            plannerConvosEl.appendChild(btn);
        });
    }

    function plannerRenderChatFeed() {
        if (!plannerFeed) return;
        plannerEnsureConversation();
        const conv = plannerActiveConversation();
        if (!conv || conv.messages.length === 0) {
            plannerFeed.innerHTML = plannerWelcomeHtml();
            plannerUpdateToolbar();
            plannerScrollFeedToBottom();
            return;
        }

        plannerFeed.innerHTML = '';
        conv.messages.forEach(msg => {
            const wrap = document.createElement('div');
            wrap.className = `planner-msg planner-msg--${msg.role === 'user' ? 'user' : 'assistant'}`;
            const bubble = document.createElement('div');
            bubble.className = 'planner-msg-bubble';
            if (msg.role === 'user') {
                bubble.innerHTML = plannerUserMessageHtml(msg.text || '');
            } else if (msg.payload) {
                bubble.innerHTML = plannerRenderAssistantPayload(msg.payload);
                plannerWireRankCards(bubble, msg.payload.topScores);
            }
            wrap.appendChild(bubble);
            plannerFeed.appendChild(wrap);
        });
        plannerScrollFeedToBottom();
        plannerUpdateToolbar();
    }

    function plannerUpdateToolbar() {
        plannerEnsureConversation();
        const conv = plannerActiveConversation();
        if (plannerChatTitle) plannerChatTitle.textContent = conv ? conv.title || 'AI Trip Architect' : 'AI Trip Architect';
        const totalMsgs = conv && conv.messages ? conv.messages.length : 0;
        if (plannerChatSubtitle) {
            plannerChatSubtitle.textContent =
                totalMsgs === 0
                    ? 'Describe your trip — I plan the cheapest Frontier routing from real fares.'
                    : `${totalMsgs} message${totalMsgs === 1 ? '' : 's'} in this chat`;
        }
    }

    function plannerApplyBriefToFields(brief) {
        const raw = brief.trim();
        const baseYear = new Date().getFullYear();
        const win = parseTripWindow(raw, baseYear);
        const route = inferRouteFromBrief(raw);

        if (route.origin && plannerOrigin) plannerOrigin.value = route.origin;
        if (route.hub !== undefined && plannerHub) plannerHub.value = route.hub;

        if (route.destinations.length) {
            const flHits = route.destinations.filter(c => FL_CODES.includes(c));
            if (flHits.length > 0) defaultFloridaChecks(flHits);
            else defaultFloridaChecks([]);
        }

        if (win) {
            if (plannerStart) plannerStart.value = win.start;
            if (plannerEnd) plannerEnd.value = win.end;
        } else if (plannerStart && plannerEnd && (!plannerStart.value || !plannerEnd.value)) {
            fillPlannerDatesFallback();
        }
    }

    async function plannerBuildAssistantPayload(brief) {
        plannerApplyBriefToFields(brief);

        let hub = (plannerHub && plannerHub.value.trim().toUpperCase()) || '';
        let florida = readFloridaSelections();
        const route = inferRouteFromBrief(brief);

        if (route.origin && plannerOrigin) plannerOrigin.value = route.origin;
        if (route.hub !== undefined && plannerHub) plannerHub.value = route.hub;
        hub = (plannerHub && plannerHub.value.trim().toUpperCase()) || '';

        const effectiveOrigin = (plannerOrigin && plannerOrigin.value.trim().toUpperCase()) || 'XNA';

        if (route.destinations.length) {
            florida = route.destinations;
            const flHits = route.destinations.filter(c => FL_CODES.includes(c));
            if (flHits.length > 0) defaultFloridaChecks(flHits);
            else defaultFloridaChecks([]);
        }

        if (!florida.length) {
            return {
                error:
                    'Select at least one Florida airport under Trip settings (or include airport codes like MCO / TPA / FLL in your message).',
            };
        }

        const startIso = plannerStart && plannerStart.value;
        const endIso = plannerEnd && plannerEnd.value;
        if (!startIso || !endIso || startIso > endIso) {
            return { error: 'Pick a valid date window (start ≤ end) under Trip settings, or include readable dates in your brief.' };
        }

        const dates = enumerateDatesInclusive(startIso, endIso);
        const MAX_DAYS = 14;
        const trimmed = dates.length > MAX_DAYS ? dates.slice(0, MAX_DAYS) : dates;

        const chips = buildPlannerSearchChips(effectiveOrigin, hub, florida, trimmed);

        const scores = [];
        for (const iso of trimmed) {
            const row = await scoreOutboundDay(effectiveOrigin, hub, florida, iso);
            if (row) scores.push({ iso, ...row });
        }

        scores.sort((a, b) => a.total - b.total);

        if (!scores.length) {
            return {
                chips,
                paragraphs: [
                    'No priced legs surfaced for this window (Frontier gaps or slow fare loads). Try widening the dates, switching hubs, or choosing different airports.',
                ],
                topScores: [],
                effectiveOrigin,
                hub,
                windowDays: trimmed.length,
            };
        }

        const topScores = scores.slice(0, 8);
        const enriched = await enrichPlannerScores(topScores, effectiveOrigin, hub, 2);
        const enrichedRows = enriched.map(row => ({
            iso: row.iso,
            total: row.total,
            floridaCode: row.floridaCode,
            mode: row.mode,
            leg1Flight: plannerShrinkFlight(row.leg1Flight),
            leg2Flight: plannerShrinkFlight(row.leg2Flight),
        }));

        const paragraphs = [];
        const hubPhrase =
            hub && hub !== effectiveOrigin
                ? `${effectiveOrigin} → ${hub} → (${florida.join(', ')})`
                : `${effectiveOrigin} → (${florida.join(', ')})`;
        paragraphs.push(`Here are the best outbound days we found for ${hubPhrase} across ${trimmed.length} day(s) in your window.`);

        const flHint =
            florida.some(c => FL_CODES.includes(c)) &&
            `Tip: Central Florida trips are often simplest via MCO; compare drives from ${topScores[0].floridaCode} if you are splitting SeaWorld and stops east of Orlando.`;

        return {
            chips,
            paragraphs,
            topScores,
            enrichedRows,
            effectiveOrigin,
            hub,
            windowDays: trimmed.length,
            flHint: flHint || '',
        };
    }

    function plannerStartNewChat() {
        const conv = {
            id: plannerGenId(),
            title: 'New chat',
            updatedAt: Date.now(),
            messages: [],
        };
        plannerStore.conversations.unshift(conv);
        plannerStore.activeId = conv.id;
        plannerPersistStore();
        fillPlannerDatesFallback();
        if (plannerOrigin) plannerOrigin.value = 'XNA';
        if (plannerHub) plannerHub.value = 'DEN';
        defaultFloridaChecks(['MCO', 'TPA', 'FLL']);
        if (plannerComposer) plannerComposer.value = '';
        plannerAutosizeComposer();
        plannerSyncSendEnabled();
        if (plannerResults) {
            plannerResults.innerHTML = '';
            plannerResults.classList.remove('is-visible');
        }
        plannerRenderConversationList();
        plannerRenderChatFeed();
        plannerUpdateToolbar();
        plannerCloseSidebarMobile();
    }

    let plannerBusy = false;

    function plannerOriginHint() {
        const el = document.getElementById('planner-origin') || document.getElementById('origin');
        const raw = (el && el.value) || localStorage.getItem('cm.origin') || '';
        const code = String(raw).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
        return code.length === 3 ? code : null;
    }

    function plannerToolLabel(t) {
        const i = t.input || {};
        if (t.name === 'resolve_airports') return `Looking up airports for “${i.query || '…'}”`;
        if (t.name === 'frontier_destinations') return `Checking nonstops from ${i.origin || '…'}`;
        if (t.name === 'cheapest_month') return `Scanning ${i.origin || '?'}→${i.destination || '?'} fares`;
        if (t.name === 'search_day') return `Checking ${i.origin || '?'}→${i.destination || '?'} on ${i.date || '…'}`;
        return t.name;
    }

    function plannerHandlePlanEvent(ev, data, payload, onUpdate) {
        if (ev === 'delta') {
            payload.markdown += data.text || '';
            onUpdate();
        } else if (ev === 'tool') {
            if (data.name === 'present_itineraries') {
                // Structured final options → rendered as flight cards (not a chip).
                payload.itineraries = (data.input && Array.isArray(data.input.options)) ? data.input.options : [];
            } else {
                payload.tools.push({ name: data.name, input: data.input || {}, status: 'running' });
            }
            onUpdate();
        } else if (ev === 'tool_result') {
            const t = [...payload.tools].reverse().find(x => x.name === data.name && x.status === 'running');
            if (t) {
                t.status = data.ok ? 'done' : 'error';
                if (data.summary) t.summary = data.summary;
            }
            onUpdate();
        } else if (ev === 'done') {
            if (data.text) payload.markdown = data.text;
            payload.streaming = false;
            onUpdate();
        } else if (ev === 'error') {
            payload.error = data.message || 'The planner hit an error.';
            payload.streaming = false;
            onUpdate();
        }
    }

    async function plannerStreamPlan(messages, origin, payload, onUpdate) {
        const res = await fetch('/api/plan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages, context: origin ? { origin } : {} }),
        });
        if (!res.ok || !res.body) {
            let msg = 'The AI planner is unavailable right now.';
            let errCode = null;
            try {
                const j = await res.json();
                if (j && j.message) msg = j.message;
                if (j && j.error) errCode = j.error;
            } catch { /* ignore */ }
            if (res.status === 402 || errCode === 'upgrade_required') {
                payload.upgradeRequired = true;
            } else {
                payload.error = msg;
            }
            payload.streaming = false;
            onUpdate();
            return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let curEvent = null;
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl).replace(/\r$/, '');
                buf = buf.slice(nl + 1);
                if (line.startsWith('event: ')) {
                    curEvent = line.slice(7).trim();
                } else if (line.startsWith('data: ')) {
                    let data;
                    try { data = JSON.parse(line.slice(6)); } catch { continue; }
                    plannerHandlePlanEvent(curEvent, data, payload, onUpdate);
                }
            }
        }
    }

    async function plannerSubmitUserMessage(text) {
        const trimmed = text.trim();
        if (!trimmed) return;

        plannerEnsureConversation();
        const conv = plannerActiveConversation();
        if (!conv) return;
        if (plannerBusy) return;
        plannerBusy = true;

        conv.messages.push({ role: 'user', id: plannerGenId(), text: trimmed });
        if (!conv.title || conv.title === 'New chat') conv.title = plannerTitleFromText(trimmed);
        conv.updatedAt = Date.now();

        const aiMsg = {
            role: 'assistant',
            id: plannerGenId(),
            payload: { ai: true, markdown: '', tools: [], streaming: true },
        };
        conv.messages.push(aiMsg);
        plannerPersistStore();
        plannerRenderConversationList();
        plannerRenderChatFeed();

        // Update only the streaming bubble in place (no full feed re-render per token).
        const bubbles = plannerFeed ? plannerFeed.querySelectorAll('.planner-msg--assistant .planner-msg-bubble') : [];
        const bubble = bubbles.length ? bubbles[bubbles.length - 1] : null;
        const onUpdate = () => {
            if (bubble) {
                bubble.innerHTML = plannerRenderAssistantPayload(aiMsg.payload);
                plannerScrollFeedToBottom();
            }
        };

        // Build the conversation history for the API (drop the in-flight bubble).
        const history = conv.messages
            .filter(m =>
                (m.role === 'user' && m.text) ||
                (m.role === 'assistant' && m.payload && m.payload.ai && m.id !== aiMsg.id && m.payload.markdown)
            )
            .map(m => ({ role: m.role, content: m.role === 'user' ? m.text : m.payload.markdown }));

        try {
            await plannerStreamPlan(history, plannerOriginHint(), aiMsg.payload, onUpdate);
        } catch (err) {
            aiMsg.payload.error = err && err.message ? err.message : 'The planner hit a network error.';
        } finally {
            plannerBusy = false;
        }
        aiMsg.payload.streaming = false;
        conv.updatedAt = Date.now();
        plannerPersistStore();
        onUpdate();
        plannerRenderConversationList();
        plannerSyncSendEnabled();
    }

    if (plannerStart && plannerEnd && !plannerStart.value && !plannerEnd.value) {
        fillPlannerDatesFallback();
    }

    plannerEnsureConversation();
    plannerRenderFollowups();
    plannerRenderConversationList();
    plannerRenderChatFeed();
    plannerAutosizeComposer();
    plannerSyncSendEnabled();

    if (plannerComposer) {
        plannerComposer.addEventListener('input', () => {
            plannerAutosizeComposer();
            plannerSyncSendEnabled();
        });
        plannerComposer.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!plannerSend || plannerSend.disabled) return;
                plannerSend.click();
            }
        });
    }

    if (plannerSend) {
        plannerSend.addEventListener('click', async () => {
            if (!plannerComposer || plannerBusy) return;
            const t = plannerComposer.value.trim();
            if (!t) return;
            plannerComposer.value = '';
            plannerAutosizeComposer();
            plannerSend.disabled = true;
            await plannerSubmitUserMessage(t);
            plannerSyncSendEnabled();
        });
    }

    // Clickable example prompts on the welcome screen (delegated).
    if (plannerFeed) {
        plannerFeed.addEventListener('click', e => {
            const ex = e.target.closest('.planner-example');
            if (!ex || plannerBusy) return;
            const prompt = ex.getAttribute('data-prompt') || '';
            if (!prompt) return;
            if (plannerComposer) { plannerComposer.value = ''; plannerAutosizeComposer(); }
            plannerSubmitUserMessage(prompt).then(() => plannerSyncSendEnabled());
        });
    }

    if (plannerNewChatSidebar) {
        plannerNewChatSidebar.addEventListener('click', () => plannerStartNewChat());
    }
    if (plannerReset) {
        plannerReset.addEventListener('click', () => plannerStartNewChat());
    }

    if (plannerOpenSidebar) {
        plannerOpenSidebar.addEventListener('click', () => plannerOpenSidebarMobile());
    }
    if (plannerSidebarOverlay) {
        plannerSidebarOverlay.addEventListener('click', () => plannerCloseSidebarMobile());
    }

    if (plannerParse) {
        plannerParse.addEventListener('click', () => {
            plannerEnsureConversation();
            const conv = plannerActiveConversation();
            const lastUser = conv ? [...conv.messages].reverse().find(m => m.role === 'user') : null;
            const raw = (lastUser && lastUser.text) || (plannerComposer && plannerComposer.value.trim()) || '';
            if (!raw) {
                if (plannerResults) {
                    plannerResults.innerHTML =
                        '<p class="planner-parse-note">Type a brief in the composer (or send a message first), then use this button.</p>';
                    plannerResults.classList.add('is-visible');
                }
                return;
            }

            plannerApplyBriefToFields(raw);
            const route = inferRouteFromBrief(raw);

            const note = `Parsed from your text — Origin ${route.origin || '—'}, hub ${route.hub || '(direct)'}, targets ${
                readFloridaSelections().join(', ') || '—'
            }, window ${plannerStart && plannerStart.value} → ${plannerEnd && plannerEnd.value}`;

            if (plannerResults) {
                plannerResults.innerHTML = `<p class="planner-parse-note"><strong>${escapeHtml(note)}</strong></p>`;
                plannerResults.classList.add('is-visible');
            }
        });
    }

    if (plannerRun) {
        plannerRun.addEventListener('click', async () => {
            const brief = (plannerComposer && plannerComposer.value.trim()) || '';
            plannerApplyBriefToFields(brief);

            let hub = (plannerHub && plannerHub.value.trim().toUpperCase()) || '';
            let florida = readFloridaSelections();
            const route = inferRouteFromBrief(brief);

            if (route.origin && plannerOrigin) plannerOrigin.value = route.origin;
            if (route.hub !== undefined && plannerHub) plannerHub.value = route.hub;
            hub = (plannerHub && plannerHub.value.trim().toUpperCase()) || '';

            const effectiveOrigin = (plannerOrigin && plannerOrigin.value.trim().toUpperCase()) || 'XNA';

            if (route.destinations.length) {
                florida = route.destinations;
                const flHits = route.destinations.filter(c => FL_CODES.includes(c));
                if (flHits.length > 0) defaultFloridaChecks(flHits);
                else defaultFloridaChecks([]);
            }

            if (!florida.length) {
                if (plannerResults) {
                    plannerResults.innerHTML =
                        '<div class="planner-results-empty">Select at least one destination airport (or include codes like MCO/TPA in your brief).</div>';
                    plannerResults.classList.add('is-visible');
                }
                return;
            }

            const startIso = plannerStart && plannerStart.value;
            const endIso = plannerEnd && plannerEnd.value;
            if (!startIso || !endIso || startIso > endIso) {
                if (plannerResults) {
                    plannerResults.innerHTML =
                        '<div class="planner-results-empty">Pick a valid date window (start ≤ end).</div>';
                    plannerResults.classList.add('is-visible');
                }
                return;
            }

            const dates = enumerateDatesInclusive(startIso, endIso);
            const MAX_DAYS = 14;
            const trimmed = dates.length > MAX_DAYS ? dates.slice(0, MAX_DAYS) : dates;

            plannerRun.disabled = true;
            plannerRun.innerHTML = `<span>Scanning ${trimmed.length} days…</span> <i class="ph ph-spinner ph-spin" aria-hidden="true"></i>`;

            const scores = [];
            for (const iso of trimmed) {
                const row = await scoreOutboundDay(effectiveOrigin, hub, florida, iso);
                if (row) scores.push({ iso, ...row });
            }

            plannerRun.disabled = false;
            plannerRun.innerHTML = `<span>Scan dates (no chat)</span> <i class="ph-bold ph-calendar-check" aria-hidden="true"></i>`;

            scores.sort((a, b) => a.total - b.total);

            if (!scores.length) {
                if (plannerResults) {
                    plannerResults.innerHTML =
                        '<div class="planner-results-empty">No priced legs surfaced for this window (Frontier gaps or slow fare loads). Try widening dates or switching hubs.</div>';
                    plannerResults.classList.add('is-visible');
                }
                return;
            }

            const topScores = scores.slice(0, 8);

            const fmtLong = new Intl.DateTimeFormat('en-US', {
                weekday: 'long',
                month: 'short',
                day: 'numeric',
                year: 'numeric',
            });

            const hubNote =
                hub && hub !== effectiveOrigin ? `${effectiveOrigin}→${hub} + ${hub}→` : `${effectiveOrigin}→`;

            let html = `<h3 class="planner-results-title">Best departure days (${hubNote}best of ${florida.join(', ')})</h3>`;

            if (brief) {
                html += `<div class="planner-context-box"><strong>Your brief</strong>\n${escapeHtml(brief)}</div>`;
            }

            const floridaTripHint =
                florida.some(c => FL_CODES.includes(c)) &&
                `<span style="font-size:12px">Central Florida visits are usually easiest from MCO; cross-check drives from ${topScores[0]?.floridaCode || 'your airport'} when planning SeaWorld vs east-of-Orlando stops.</span>`;

            html += `<div class="planner-rank-grid">`;

            topScores.forEach((row, idx) => {
                const detail =
                    row.mode === 'via-hub'
                        ? `${effectiveOrigin}→${hub} ($${row.leg1}) + ${hub}→${row.floridaCode} ($${row.leg2})`
                        : `${effectiveOrigin}→${row.floridaCode} (direct)`;

                html += `
                    <div class="planner-rank-card ${idx === 0 ? 'planner-rank-card--best' : ''}">
                        <div class="planner-rank-badge">#${idx + 1}</div>
                        <div class="planner-rank-meta">
                            <strong>${fmtLong.format(parseLocalISODate(row.iso))}</strong>
                            ${detail}<br>
                            ${floridaTripHint || '<span style="font-size:12px">Tap a row to jump Home with this departure date pinned.</span>'}
                        </div>
                        <div class="planner-rank-price"><span>from ~</span>$${Math.round(row.total)}</div>
                    </div>`;
            });

            html += `</div>`;
            html += `<p style="margin-top:16px;font-size:13px;color:var(--text-muted)">Showing up to ${MAX_DAYS} days from your window (cap keeps scraping reasonable). Tap a ranked row to send that date to Home search.</p>`;

            if (plannerResults) {
                plannerResults.innerHTML = html;
                plannerResults.classList.add('is-visible');
            }

            if (plannerResults) {
                plannerResults.querySelectorAll('.planner-rank-card').forEach((card, idx) => {
                    card.style.cursor = 'pointer';
                    card.title = 'Use this departure date on Home';
                    card.addEventListener('click', () => {
                        const row = topScores[idx];
                        if (!row) return;
                        document.dispatchEvent(new CustomEvent('gowilder:apply-planner-date', { detail: { iso: row.iso } }));
                    });
                });
            }
        });
    }

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        if (plannerSidebarPanel && plannerSidebarPanel.classList.contains('is-open')) {
            plannerCloseSidebarMobile();
            return;
        }
        closeDrawer();
    });

    searchBtn.innerHTML = `<span>Search from ${(originInput && originInput.value.trim().toUpperCase()) || 'XNA'}</span> <i class="ph-bold ph-arrow-right"></i>`;
});


