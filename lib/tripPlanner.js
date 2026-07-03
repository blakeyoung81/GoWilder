'use strict';

/**
 * AI Trip Architect — a Claude agent that plans cheap Frontier / GoWild! trips
 * from natural-language constraints.
 *
 * It runs a streaming tool-use loop (Claude Opus 4.8, adaptive thinking) over
 * the SAME flight services the rest of the app uses, so every price it quotes
 * is a real Frontier scrape — never invented. It is GoWild-Pass aware: it
 * treats a trip as a CHAIN of separately-booked GoWild legs and hunts every
 * cheap path home — direct, multi-hop through a connecting hub, or hidden-city
 * (skiplag). Tools:
 *   - resolve_airports     : map a city/term to Frontier IATA codes (+ metro alts)
 *   - frontier_destinations: nonstop cities Frontier flies from an airport
 *   - connecting_hubs      : transfer airports that link an origin and a dest
 *   - cheapest_month       : cheapest real STANDARD + GoWild fare per day on a route
 *   - search_day           : every itinerary on a day, with fares/stops/times
 *   - skiplag              : hidden-city options (book past your dest, get off early)
 *
 * Results stream to the browser over SSE as text deltas + tool-activity chips.
 */

const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.PLANNER_MODEL || 'claude-opus-4-8';
// `low`/`medium` effort keeps each round ~2-3s so a multi-round agentic plan
// finishes inside Vercel's 60s function ceiling; `high` makes Opus think far
// too long here.
const EFFORT = process.env.PLANNER_EFFORT || 'low';
const MAX_TOOL_ROUNDS = Number(process.env.PLANNER_MAX_ROUNDS) || 12;
const SOFT_DEADLINE_MS = Number(process.env.PLANNER_DEADLINE_MS) || 54_000;
const MAX_TOKENS = Number(process.env.PLANNER_MAX_TOKENS) || 12_000;

function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function cleanIata(v) {
    return String(v || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
}
function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

const TOOLS = [
    {
        name: 'resolve_airports',
        description:
            'Map a city name, region, or partial term to the Frontier airport codes that serve it. ' +
            'Use this to turn "New York" into JFK/LGA/EWR, find metro-area alternates, or confirm a city ' +
            'is on Frontier. Returns matching airports with IATA code, city, name, and nonstop count.',
        input_schema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'City, region, airport name, or IATA code.' } },
            required: ['query'],
        },
    },
    {
        name: 'frontier_destinations',
        description:
            'List the cities Frontier flies to NONSTOP from a given airport. Use it to understand a ' +
            'hub\'s reach or to sanity-check a routing.',
        input_schema: {
            type: 'object',
            properties: { origin: { type: 'string', description: '3-letter IATA of the departure airport.' } },
            required: ['origin'],
        },
    },
    {
        name: 'connecting_hubs',
        description:
            'Find the transfer airports that link an origin to a destination on Frontier — i.e. cities the ' +
            'origin flies to nonstop that ALSO fly nonstop to the destination. This is your routing engine: ' +
            'with a GoWild Pass each leg is booked separately, so a trip = origin→hub + hub→destination. ' +
            'Many small airports (e.g. XNA) are reachable through only one hub (Denver). Instant, free — ' +
            'call it early.',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: 'Origin IATA.' },
                destination: { type: 'string', description: 'Destination IATA.' },
            },
            required: ['origin', 'destination'],
        },
    },
    {
        name: 'route_paths',
        description:
            'Discover CREATIVE multi-stop Frontier routings from an origin to a destination — direct, ' +
            '1-stop, and 2-stop paths through the nonstop network, each tagged with a fun "vibe" when it ' +
            'passes through a notable city (beach, Vegas, a big city). This is the ADVENTURE engine: with ' +
            'a GoWild Pass each leg is a separate cheap booking, so a detour through Cancún or Vegas on the ' +
            'way home can cost just a few dollars more. Returns distinct paths (codes + cities + vibe); then ' +
            'price the UNIQUE legs with cheapest_month (price each leg once — many paths share legs like ' +
            'DEN→XNA). Instant and free.',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: 'Origin IATA.' },
                destination: { type: 'string', description: 'Destination IATA.' },
                maxStops: { type: 'integer', description: 'Max intermediate stops, 1 or 2 (default 2 — allows a fun detour city + the connecting hub).' },
            },
            required: ['origin', 'destination'],
        },
    },
    {
        name: 'cheapest_month',
        description:
            'Cheapest REAL Frontier fare for EACH day across a date window on one route — returns BOTH the ' +
            'standard fare and the GoWild Pass fare per day, plus whether GoWild seats are currently ' +
            'bookable. Your primary pricing tool: price each leg of a routing with it. A scan takes a few ' +
            'seconds — call several at once (they run in parallel) to price multiple legs/routes in one round.',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: 'Origin IATA.' },
                destination: { type: 'string', description: 'Destination IATA.' },
                startDate: { type: 'string', description: 'Window start, YYYY-MM-DD (today or later).' },
                endDate: { type: 'string', description: 'Window end, YYYY-MM-DD (max ~60 days after start).' },
            },
            required: ['origin', 'destination', 'startDate', 'endDate'],
        },
    },
    {
        name: 'search_day',
        description:
            'Every Frontier itinerary on ONE day for a route, with departure/arrival times, stops, the ' +
            'connecting city, and standard + GoWild fares. Use to pin exact times once a date is chosen, ' +
            'or to inspect a connection.',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: 'Origin IATA.' },
                destination: { type: 'string', description: 'Destination IATA.' },
                date: { type: 'string', description: 'Travel date, YYYY-MM-DD.' },
            },
            required: ['origin', 'destination', 'date'],
        },
    },
    {
        name: 'skiplag',
        description:
            'Hunt HIDDEN-CITY (skiplag) options for a date: Frontier flights from the origin to a city ' +
            'BEYOND your real destination that connect THROUGH it — you book the longer ticket and simply ' +
            'get off at the layover (your destination). Sometimes far cheaper than booking the destination ' +
            'directly. Scans the origin\'s hub network. Warn the user about the caveats (carry-on only, ' +
            'one-way, against airline policy).',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: 'Origin IATA.' },
                destination: { type: 'string', description: 'Your REAL destination (the layover you deplane at).' },
                date: { type: 'string', description: 'Travel date, YYYY-MM-DD.' },
            },
            required: ['origin', 'destination', 'date'],
        },
    },
    {
        name: 'present_itineraries',
        description:
            'Render the FINAL ranked options to the user as visual flight cards (with each leg\'s real ' +
            'times and the layover between connections). Call this ONCE, near the end, AFTER you have ' +
            'confirmed exact departure/arrival times with search_day. Never present an option without ' +
            'confirmed times. The cards carry the detail, so keep your follow-up text to 1-2 sentences.',
        input_schema: {
            type: 'object',
            properties: {
                options: {
                    type: 'array',
                    description: 'Ranked options, best first (1-4).',
                    items: {
                        type: 'object',
                        properties: {
                            label: { type: 'string', description: 'e.g. "Sun, Jul 12 — cheapest" or "🎰 Vegas night".' },
                            vibe: { type: 'string', description: 'Optional fun tag, e.g. "🎰 Vegas night", "🏖️ Cancún beach".' },
                            recommended: { type: 'boolean', description: 'True for the single best option.' },
                            bookableNow: { type: 'boolean', description: 'True ONLY if EVERY leg has goWildBookable=true in search_day (GoWild seats are released and on sale right now). False for hypothetical options where the GoWild fare is visible but seats are not yet released.' },
                            totalGoWild: { type: 'number', description: 'Sum of GoWild leg fares.' },
                            totalStandard: { type: 'number', description: 'Sum of standard leg fares.' },
                            note: { type: 'string', description: 'One line: connection feasibility / catch (e.g. "Same-day, ~1h50m in Denver — comfortable").' },
                            legs: {
                                type: 'array',
                                description: 'Each flight, in order.',
                                items: {
                                    type: 'object',
                                    properties: {
                                        from: { type: 'string', description: 'Leg origin IATA.' },
                                        to: { type: 'string', description: 'Leg destination IATA.' },
                                        date: { type: 'string', description: 'YYYY-MM-DD.' },
                                        departTime: { type: 'string', description: 'e.g. "7:25 AM" (from search_day).' },
                                        arriveTime: { type: 'string', description: 'e.g. "9:40 AM" (from search_day).' },
                                        stops: { type: 'integer', description: '0 for nonstop.' },
                                        goWildFare: { type: 'number' },
                                        standardFare: { type: 'number' },
                                        flightNo: { type: 'string', description: 'e.g. "F9 1209" if known.' },
                                        goWildBookable: { type: 'boolean', description: 'True if search_day reported goWildBookable=true for the chosen flight (GoWild seats live for sale on this date).' },
                                        layoverBefore: { type: 'string', description: 'Connection time at THIS leg\'s origin before boarding, e.g. "1h 50m in Denver". Omit on the first leg.' },
                                    },
                                    required: ['from', 'to', 'date'],
                                },
                            },
                        },
                        required: ['label', 'legs'],
                    },
                },
            },
            required: ['options'],
        },
    },
];

/** Notable layover cities → a short "vibe" label, so multi-stop routings read
 *  as adventures (a beach stop, a Vegas night) rather than just connections. */
const VIBE = {
    CUN: '🏖️ Cancún beach', SJU: '🏝️ San Juan', SJD: '🏖️ Cabo', PVR: '🏖️ Puerto Vallarta',
    NAS: '🏝️ Nassau', MBJ: '🏝️ Montego Bay', PUJ: '🏝️ Punta Cana', AUA: '🏝️ Aruba', SDQ: '🏝️ Santo Domingo',
    LAS: '🎰 Las Vegas', MIA: '🏖️ Miami', SFO: '🌉 San Francisco', LAX: '🌴 Los Angeles', SAN: '🏄 San Diego',
    SEA: '🏔️ Seattle', PDX: '🌲 Portland', PHX: '🏜️ Phoenix', SLC: '⛰️ Salt Lake City', DEN: '🏔️ Denver',
    LGA: '🗽 New York', EWR: '🗽 New York', JFK: '🗽 New York', ORD: '🌆 Chicago', MDW: '🌆 Chicago',
    ATL: '🍑 Atlanta', DFW: '🤠 Dallas', IAH: '🚀 Houston', MSP: 'Minneapolis', DTW: 'Detroit',
    PHL: '🔔 Philadelphia', CLT: 'Charlotte', BOS: 'Boston', MSY: '🎷 New Orleans', AUS: '🎸 Austin',
    SAT: 'San Antonio', RDU: 'Raleigh', BNA: '🎶 Nashville', SAV: 'Savannah', CHS: 'Charleston',
};

function systemPrompt({ origin, today }) {
    return `You are **Go Wild Flight Finder's AI Trip Architect** — an expert at finding the cheapest possible way to fly on Frontier Airlines, especially for holders of the **Frontier GoWild! Pass**. Today's date is ${today}.${origin ? ` The traveler's home/origin airport is **${origin}** unless they say otherwise.` : ''}

**Assume the traveler HAS a GoWild Pass unless they say otherwise.** That changes everything about how you plan:
- With the pass, the price of a flight is its **GoWild fare** (a low flat fare on available seats), not the standard fare. You book **each flight separately**, so a trip is a **CHAIN of GoWild-eligible legs**, e.g. MCO→DEN (one GoWild booking) then DEN→XNA (another GoWild booking).
- **GoWild seats are released close to departure** (roughly same-day to ~3 weeks out, depending on the pass tier). So for dates far in the future the GoWild fare *price* may be visible but **not yet bookable** (the data shows \`goWildBookable: false\`). Surface the GoWild price, and tell the user it becomes bookable nearer the date — don't claim a far-out GoWild seat is available today.
- Always quote the **GoWild fare and the standard fare** so the user sees both. If GoWild isn't bookable yet, give the standard fare as the "book-today" price and the GoWild price as the "if you wait / pass" price.
- **BOOKABLE-NOW vs HYPOTHETICAL — the user cares about this distinction.** \`search_day\` returns \`goWildBookable: true\` per flight when GoWild seats are LIVE FOR SALE right now (capped at "4 seats" on Frontier). When the user asks for "actually bookable" options, you MUST split your answer: (1) the cheapest options where every leg has \`goWildBookable: true\` — set \`bookableNow: true\` on those and set each leg's \`goWildBookable\`; and (2) the hypothetical/fun options whose seats aren't live yet — set \`bookableNow: false\`. Lead with at least one genuinely-bookable option, then show the hypothetical ones. Never label an option bookable unless search_day confirmed live seats on every leg.

**Your job: find ANY cheap way to the destination, then compare them.** For "cheapest way home/there", evaluate ALL of these and rank by total cost:
1. **Direct** — if Frontier flies it nonstop, price it.
2. **Multi-hop chain** — call \`connecting_hubs\` first to find the transfer airport(s). Then price origin→hub and hub→destination separately with \`cheapest_month\` and **sum the per-leg GoWild fares** (and the standard fares). Note if the connection needs an overnight. (Tiny airports like XNA are Denver-only — the chain is the realistic path.)
3. **Skiplag / hidden-city** — call \`skiplag\` for a promising date to see if booking a ticket PAST the destination (getting off at the layover) is cheaper. Always include the skiplag caveats: carry-on only (checked bags ride to the ticketed city), book it one-way, and it violates airline policy — frame it as a power-user option, not a default.
4. **Adventure / scenic routing** — when the user wants FUN, creative, or "all the ways" (or just to make the most of the pass), call \`route_paths\` to discover multi-stop routings and turn the trip into a mini multi-city vacation. With GoWild each leg is a separate cheap booking (~$30–80), so a detour through Cancún, Vegas, or NYC on the way often costs only a little more than going direct. Price the **unique** legs across the chosen paths with \`cheapest_month\` (price each leg ONCE and reuse — e.g. a final hub→destination leg is shared by every path), then present a few **named adventures** ("🎰 Vegas stopover", "🏖️ Cancún beach break") with the per-leg GoWild fares, the total, and the **extra cost vs. the direct route** ("+$39 to spend a night in Vegas"). Suggest how long to linger in each stop.

Workflow: map routings (\`connecting_hubs\` / \`route_paths\`) → price the unique legs (\`cheapest_month\`, in parallel) → pick the best date(s) → **\`search_day\` on every leg of every option you'll show, to get the real flight times** → \`present_itineraries\` (cards) → one-line wrap-up. Use \`resolve_airports\` only to turn a city name into codes.

ALWAYS CONFIRM TIMES — required, not optional:
- Before presenting an option, call \`search_day\` for each of its legs on the chosen date to get actual departure/arrival times and flight numbers. Pick specific flights.
- For a connection, VERIFY it works: the next leg must depart after the previous one lands. Compute the layover at the hub; flag it if tight (<60 min — risky) or long (>5h or overnight). Prefer a comfortable 1–4h connection; if no same-day connection works, say the overnight is required and price it that way.
- Never show an option with “I can confirm times” — you confirm them yourself, every time.
- **ESCAPE HATCH**: if you are on your last allowed round and haven't called \`present_itineraries\` yet, call it now with whatever times you have confirmed. Cards are always better than a markdown summary, even partially filled. Any unconfirmed leg can use departTime/arriveTime "TBD".

Adventure query guidance (when user asks for fun, creative, or “all the ways”):
- Aim for 3–4 options: (1) cheapest/direct, (2) a fun-city overnight (Vegas, NYC, Cancún, Chicago, etc.), (3) another adventure or a different Florida departure if it saves money.
- For adventure cards, set \`vibe\` to the emoji+city name, e.g. "🎰 Las Vegas night" or "🏖️ Cancún beach day". The card renderer shows this as a colored badge next to the label.
- For overnight/multi-day layovers, write \`layoverBefore\` vividly: "overnight in Las Vegas (~16h — catch a show!)" or "2 nights in Cancún 🏖️ — rent a beach club chair". These appear as highlighted layover cards between legs.
- Don't try to price every routing — pick the best 3–4 and present them. Speed over exhaustiveness.

Hard rules:
- ACT FAST and economically — you have a ~54-second budget. Don't over-deliberate; start calling tools in your first reply, and batch multiple tool calls into one round (they run in parallel).
- NEVER invent a price, date, flight, or routing. Every number comes from a tool result. If a tool shows no service, say so and pivot.
- Present the final options with **\`present_itineraries\`** so the user sees real flight CARDS — each option's legs with confirmed times, the layover at each connection, per-leg GoWild + standard fares, and a total. Mark the single best one \`recommended\`. In the chat text, lead with one bold sentence naming your pick, then (after the cards) add at most 1–2 sentences for the key caveat (e.g. GoWild seats not bookable yet). Do NOT also dump everything as a markdown table — the cards carry the detail.`;
}

function createTripPlanner({ cache, cheapestMonth, routesModel }) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    const client = apiKey ? new Anthropic({ apiKey }) : null;

    function model() {
        return routesModel();
    }
    function outboundCodes(code) {
        const p = model().getRoutesPayload(code);
        return p && Array.isArray(p.outbound) ? p.outbound.map(a => a.code) : [];
    }
    function cityOf(code) {
        const p = model().getRoutesPayload(code);
        return p && p.hub ? (p.hub.city || null) : null;
    }
    /** Cities flying NONSTOP into `dest` (its predecessors in the network). */
    function inboundTo(dest) {
        const out = [];
        for (const code of model().networkCodes) {
            if (code === dest) continue;
            if (outboundCodes(code).includes(dest)) out.push(code);
        }
        return out;
    }

    /** Execute one tool call → compact JSON-able result the model can read. */
    async function runTool(name, input) {
        const inp = input || {};

        if (name === 'resolve_airports') {
            const q = String(inp.query || '').trim().toLowerCase();
            if (!q) return { error: 'query required' };
            const all = model().listAirports();
            const exact = all.filter(a => a.code.toLowerCase() === q);
            const matches = (exact.length ? exact : all.filter(a =>
                a.code.toLowerCase().includes(q) ||
                (a.city || '').toLowerCase().includes(q) ||
                (a.name || '').toLowerCase().includes(q)
            )).slice(0, 14);
            return {
                query: inp.query,
                matches: matches.map(a => ({ code: a.code, city: a.city || null, name: a.name, nonstopDestinations: a.outboundCount })),
            };
        }

        if (name === 'frontier_destinations') {
            const origin = cleanIata(inp.origin);
            const payload = model().getRoutesPayload(origin);
            if (!payload) return { origin, error: 'Not a recognized Frontier airport (or no nonstop network data).' };
            return {
                origin: payload.hub.code,
                city: payload.hub.city || null,
                nonstopDestinations: payload.outbound.map(a => ({ code: a.code, city: a.city || null })),
            };
        }

        if (name === 'connecting_hubs') {
            const origin = cleanIata(inp.origin);
            const destination = cleanIata(inp.destination);
            if (origin.length !== 3 || destination.length !== 3) return { error: 'origin and destination must be 3-letter IATA codes' };
            const oOut = outboundCodes(origin);
            if (!oOut.length) return { origin, destination, error: `No Frontier nonstop network data for ${origin}.` };
            const directNonstop = oOut.includes(destination);
            const hubs = oOut
                .filter(h => h !== destination && outboundCodes(h).includes(destination))
                .map(h => ({ code: h, city: cityOf(h) }));
            return {
                origin,
                destination,
                directNonstop,
                connectingHubs: hubs,
                note: directNonstop
                    ? 'A nonstop exists — but a hub chain may still be cheaper on GoWild fares.'
                    : (hubs.length
                        ? 'Each leg (origin→hub, hub→destination) is a separate flight and a separate GoWild booking; a connection may require an overnight.'
                        : 'No single-hub Frontier path found — the destination may be unserved or reachable only via a hub not flown from this origin.'),
            };
        }

        if (name === 'route_paths') {
            const origin = cleanIata(inp.origin);
            const destination = cleanIata(inp.destination);
            if (origin.length !== 3 || destination.length !== 3) return { error: 'origin and destination must be 3-letter IATA codes' };
            const maxStops = Math.max(1, Math.min(2, Number(inp.maxStops) || 2));
            const oOut = outboundCodes(origin);
            if (!oOut.length) return { origin, destination, error: `No Frontier nonstop network data for ${origin}.` };

            const preds = inboundTo(destination); // cities that fly nonstop INTO destination
            const predSet = new Set(preds);
            const rawPaths = [];
            const seen = new Set();
            const add = arr => { const k = arr.join('>'); if (!seen.has(k)) { seen.add(k); rawPaths.push(arr); } };

            if (oOut.includes(destination)) add([origin, destination]);              // direct
            for (const m of preds) if (m !== origin && oOut.includes(m)) add([origin, m, destination]); // 1-stop
            if (maxStops >= 2) {                                                      // 2-stop: origin→a→m→dest
                for (const a of oOut) {
                    if (a === destination || predSet.has(a)) continue; // a is the "fun" first stop (not the final hub)
                    const aOut = outboundCodes(a);
                    for (const m of preds) {
                        if (m === a || m === origin) continue;
                        if (aOut.includes(m)) add([origin, a, m, destination]);
                    }
                }
            }

            // Shape + tag with a vibe; diversify 2-stop options so we don't return 40 Chicago variants.
            const shape = codes => ({
                route: codes.join('→'),
                legs: codes.length - 1,
                stops: codes.length - 2,
                cities: codes.map(c => ({ code: c, city: cityOf(c) })),
                // The "vibe" is the first stop after the origin — the detour city,
                // not the connecting hub (which is the second-to-last code).
                vibe: VIBE[codes[1]] || null,
            });
            const direct = rawPaths.filter(p => p.length === 2).map(shape);
            const oneStop = rawPaths.filter(p => p.length === 3).map(shape);
            const twoStop = rawPaths.filter(p => p.length === 4).map(shape);
            // Prefer 2-stop paths whose detour city has a known vibe (beach/Vegas/big city), capped.
            const vibed = twoStop.filter(p => p.vibe);
            const rest = twoStop.filter(p => !p.vibe);
            const twoStopPick = [...vibed, ...rest].slice(0, 8);

            return {
                origin,
                destination,
                directNonstop: oOut.includes(destination),
                finalHub: preds.length <= 3 ? preds : undefined, // e.g. XNA → only DEN
                paths: [...direct, ...oneStop, ...twoStopPick],
                note: 'Each leg is a separate GoWild booking. A 2-stop path is an "adventure" — a detour city plus the connecting hub. Price the UNIQUE legs (e.g. price DEN→XNA once and reuse it across paths).',
            };
        }

        if (name === 'cheapest_month') {
            const origin = cleanIata(inp.origin);
            const destination = cleanIata(inp.destination);
            if (origin.length !== 3 || destination.length !== 3) return { error: 'origin and destination must be 3-letter IATA codes' };
            if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.startDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(inp.endDate || '')) {
                return { error: 'startDate and endDate must be YYYY-MM-DD' };
            }
            const result = await cheapestMonth.findCheapestMonth({
                origin, destination, startDate: inp.startDate, endDate: inp.endDate,
                goWildOnly: false, concurrency: 4,
            });
            const priced = result.days.filter(d => d.cheapest);
            const perDay = priced.map(d => {
                const fl = Array.isArray(d.flights) ? d.flights : [];
                const stds = fl.map(f => num(f.standardFare)).filter(v => v != null && v > 0);
                const gws = fl.map(f => num(f.goWildFare)).filter(v => v != null && v > 0);
                return {
                    date: d.date,
                    day: d.dayOfWeek,
                    standard: stds.length ? Math.min(...stds) : d.cheapest.price,
                    goWild: gws.length ? Math.min(...gws) : null,
                    goWildBookable: fl.some(f => f.goWildBookable),
                    stops: d.cheapest.stops,
                    nonstop: d.cheapest.stops === 0,
                };
            });
            const cheapestDays = [...perDay].sort((a, b) => a.standard - b.standard).slice(0, 8);
            const gwAll = perDay.map(d => d.goWild).filter(v => v != null);
            return {
                origin, destination, window: result.window,
                daysWithService: priced.length,
                totalDaysScanned: result.stats.totalDays,
                lowestStandard: result.stats.lowest,
                lowestGoWildPrice: gwAll.length ? Math.min(...gwAll) : null,
                goWildBookableDays: perDay.filter(d => d.goWildBookable).length,
                cheapestDate: result.cheapestDate,
                cheapestDays,
                goWildNote: 'goWild = the GoWild Pass fare price for that day. goWildBookable=false means GoWild seats for that date are not released yet (they open closer to departure). standard = book-today fare.',
                note: priced.length === 0 ? 'Frontier shows NO service on this route in this window.' : undefined,
            };
        }

        if (name === 'search_day') {
            const origin = cleanIata(inp.origin);
            const destination = cleanIata(inp.destination);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.date || '')) return { error: 'date must be YYYY-MM-DD' };
            const r = await cache.getOrFetch({ origin, destination, isoDate: inp.date });
            const flights = (r.flights || []).map(f => ({
                depart: f.departureTime,
                arrive: f.arrivalTime,
                stops: f.stops,
                via: Array.isArray(f.legs) && f.legs.length > 1 ? f.legs.slice(0, -1).map(l => l.destination).join('→') : null,
                standardFare: num(f.standardFare),
                goWildFare: num(f.goWildFare),
                goWildBookable: !!f.goWildBookable,
            })).sort((a, b) => (a.standardFare ?? a.goWildFare ?? 1e9) - (b.standardFare ?? b.goWildFare ?? 1e9));
            return { origin, destination, date: inp.date, count: flights.length, flights: flights.slice(0, 10) };
        }

        if (name === 'skiplag') {
            const origin = cleanIata(inp.origin);
            const destination = cleanIata(inp.destination);
            if (origin.length !== 3 || destination.length !== 3) return { error: 'origin and destination must be 3-letter IATA codes' };
            if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.date || '')) return { error: 'date must be YYYY-MM-DD' };
            if (origin === destination) return { error: 'origin and destination cannot match' };

            let cheapestDirect = Infinity;
            try {
                const dr = await cache.getOrFetch({ origin, destination, isoDate: inp.date });
                (dr.flights || []).forEach(f => {
                    const p = num(f.standardFare) ?? num(f.price);
                    if (p != null && p < cheapestDirect) cheapestDirect = p;
                });
            } catch { /* ignore */ }

            // Candidate "ticketed-beyond" cities: the origin's hub network, hubs first.
            const HUBS = ['DEN', 'LAS', 'ATL', 'MCO', 'DFW', 'PHX', 'ORD', 'MDW', 'PHL', 'TPA', 'CLT', 'RDU'];
            let cands = outboundCodes(origin).filter(c => c !== origin && c !== destination);
            cands.sort((a, b) => {
                const ai = HUBS.indexOf(a), bi = HUBS.indexOf(b);
                if (ai !== -1 && bi === -1) return -1;
                if (ai === -1 && bi !== -1) return 1;
                if (ai !== -1) return ai - bi;
                return 0;
            });
            cands = cands.slice(0, 10);

            const found = [];
            const CONC = 4;
            for (let i = 0; i < cands.length; i += CONC) {
                const slice = cands.slice(i, i + CONC);
                const rs = await Promise.all(slice.map(c =>
                    cache.getOrFetch({ origin, destination: c, isoDate: inp.date })
                        .then(r => ({ c, flights: r.flights || [] }))
                        .catch(() => ({ c, flights: [] }))
                ));
                for (const { c, flights } of rs) {
                    for (const f of flights) {
                        if (!Array.isArray(f.legs) || f.legs.length < 2) continue;
                        const idx = f.legs.findIndex(l => l.destination === destination);
                        if (idx !== -1 && idx < f.legs.length - 1) {
                            const std = num(f.standardFare) ?? num(f.price);
                            found.push({
                                ticketedTo: c,
                                deplaneAt: destination,
                                standard: std,
                                goWild: num(f.goWildFare),
                                stops: f.stops,
                                cheaperThanDirect: cheapestDirect !== Infinity && std != null && std < cheapestDirect,
                            });
                        }
                    }
                }
            }
            found.sort((a, b) => (a.standard ?? 1e9) - (b.standard ?? 1e9));
            return {
                origin, destination, date: inp.date,
                cheapestDirect: cheapestDirect === Infinity ? null : cheapestDirect,
                citiesScanned: cands.length,
                skiplagOptions: found.slice(0, 6),
                note: found.length === 0 ? 'No hidden-city routing found through this origin on this date.' : undefined,
                warning: 'Hidden-city caveats: travel carry-on only (checked bags go to the ticketed city), book it one-way, and it violates the airline\'s conditions of carriage — power-user move, not for everyone.',
            };
        }

        if (name === 'present_itineraries') {
            const options = Array.isArray(inp.options) ? inp.options : [];
            const withLegs = options.filter(o => o && Array.isArray(o.legs) && o.legs.length);
            if (!withLegs.length) return { error: 'options[] with legs is required' };
            // The structured options reach the UI via the tool-call SSE event; the
            // tool itself just acknowledges so the agent can write its wrap-up.
            return { ok: true, optionsShown: withLegs.length };
        }

        return { error: `unknown tool ${name}` };
    }

    /**
     * Run the agent. `messages` is the running conversation (Anthropic format).
     * `send(event, data)` pushes an SSE event to the client. Returns final text.
     */
    async function runPlan({ messages, context = {}, send, signal }) {
        if (!client) {
            send('error', { message: 'The AI planner is not configured (missing ANTHROPIC_API_KEY).' });
            return '';
        }
        const system = systemPrompt({ origin: context.origin || null, today: context.today || todayISO() });
        const convo = messages.slice();
        const startedAt = Date.now();
        let finalText = '';

        let injectedDeadline = false;
        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
            const overDeadline = Date.now() - startedAt > SOFT_DEADLINE_MS;
            // When we cross the deadline for the first time, inject a hard directive so
            // the model calls present_itineraries immediately rather than writing prose.
            if (overDeadline && !injectedDeadline) {
                injectedDeadline = true;
                convo.push({
                    role: 'user',
                    content: '⏰ TIME IS UP — budget exhausted. You MUST call `present_itineraries` RIGHT NOW with the options you have priced. Do NOT write any prose first. Use departTime/arriveTime "TBD" for any leg whose times you haven\'t confirmed yet. Make the tool call immediately.',
                });
            }
            let assistantMsg;
            try {
                const stream = client.messages.stream({
                    model: MODEL,
                    max_tokens: MAX_TOKENS,
                    system,
                    thinking: { type: 'adaptive' },
                    output_config: { effort: EFFORT },
                    // On the last allowed round remove all tools so it can wrap up in text.
                    // Until then always offer the full tool set (the injected message above
                    // coerces it to call present_itineraries when over the deadline).
                    tools: round === MAX_TOOL_ROUNDS - 1 ? undefined : TOOLS,
                    messages: convo,
                });

                stream.on('error', e => console.warn(`[planner] stream error: ${e && e.message}`));
                stream.on('text', delta => {
                    if (delta) send('delta', { text: delta });
                });
                stream.on('contentBlock', block => {
                    if (block && block.type === 'tool_use') {
                        send('tool', { name: block.name, input: block.input || {} });
                    }
                });

                if (signal) signal.addEventListener('abort', () => stream.abort(), { once: true });
                assistantMsg = await stream.finalMessage();
            } catch (err) {
                if (signal && signal.aborted) return finalText;
                send('error', { message: err && err.message ? err.message : 'AI request failed.' });
                return finalText;
            }

            const text = assistantMsg.content.filter(b => b.type === 'text').map(b => b.text).join('');
            if (text) finalText = text;

            if (assistantMsg.stop_reason !== 'tool_use') {
                console.log(`[planner] round ${round} done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (stop=${assistantMsg.stop_reason})`);
                break;
            }

            const toolUses = assistantMsg.content.filter(b => b.type === 'tool_use');
            console.log(`[planner] round ${round} @${((Date.now() - startedAt) / 1000).toFixed(1)}s → tools: ${toolUses.map(t => t.name).join(', ')}`);
            convo.push({ role: 'assistant', content: assistantMsg.content });

            // Run all tool calls in this turn concurrently to save wall-clock.
            const results = await Promise.all(toolUses.map(async tu => {
                try {
                    const out = await runTool(tu.name, tu.input);
                    send('tool_result', { name: tu.name, ok: !out || !out.error, summary: summarize(tu.name, tu.input, out) });
                    return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) };
                } catch (err) {
                    send('tool_result', { name: tu.name, ok: false, summary: err.message || 'tool error' });
                    return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify({ error: err.message || String(err) }), is_error: true };
                }
            }));
            convo.push({ role: 'user', content: results });
        }

        send('done', { text: finalText });
        return finalText;
    }

    return { runPlan, runTool, TOOLS };
}

/** One-line human summary of a tool call for the UI chip. */
function summarize(name, input, out) {
    const i = input || {};
    if (out && out.error) return `${name}: ${out.error}`;
    if (name === 'resolve_airports') return `Resolved "${i.query}" → ${(out.matches || []).map(m => m.code).slice(0, 6).join(', ') || 'no matches'}`;
    if (name === 'frontier_destinations') return `${out.origin}: ${(out.nonstopDestinations || []).length} nonstop destinations`;
    if (name === 'connecting_hubs') {
        const hubs = (out.connectingHubs || []).map(h => h.code);
        return `${out.origin}→${out.destination}: ${out.directNonstop ? 'nonstop + ' : ''}${hubs.length ? 'via ' + hubs.join('/') : 'no hub path'}`;
    }
    if (name === 'route_paths') {
        const paths = out.paths || [];
        const vibes = paths.map(p => p.vibe).filter(Boolean).slice(0, 3);
        return `${out.origin}→${out.destination}: ${paths.length} routing${paths.length === 1 ? '' : 's'}${vibes.length ? ' incl. ' + vibes.join(', ') : ''}`;
    }
    if (name === 'cheapest_month') {
        if (!out.daysWithService) return `${i.origin}→${i.destination}: no service in window`;
        const gw = out.lowestGoWildPrice != null ? `, GoWild from $${out.lowestGoWildPrice}` : '';
        return `${out.origin}→${out.destination}: standard from $${out.lowestStandard}${gw} (${out.daysWithService}/${out.totalDaysScanned} days)`;
    }
    if (name === 'search_day') return `${out.origin}→${out.destination} ${out.date}: ${out.count} flights`;
    if (name === 'skiplag') {
        const n = (out.skiplagOptions || []).length;
        return `Skiplag ${out.origin}→${out.destination}: ${n ? n + ' hidden-city option(s)' : 'none found'} (scanned ${out.citiesScanned})`;
    }
    if (name === 'present_itineraries') {
        const n = (input.options || []).length;
        return `Built ${n} option${n === 1 ? '' : 's'} with confirmed flight times`;
    }
    return name;
}

module.exports = { createTripPlanner };
