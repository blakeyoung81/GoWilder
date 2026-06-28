'use strict';

/**
 * AI Trip Architect — a Claude agent that plans cheap Frontier / GoWild! trips
 * from natural-language constraints.
 *
 * It runs a streaming tool-use loop (Claude Opus 4.8, adaptive thinking) over
 * the SAME flight services the rest of the app uses, so every price it quotes
 * is a real Frontier scrape — never invented. Tools:
 *   - resolve_airports     : map a city/term to Frontier IATA codes (+ metro alts)
 *   - frontier_destinations: nonstop cities Frontier actually flies from an airport
 *   - cheapest_month       : cheapest real fare per day across a date window
 *   - search_day           : every itinerary on a specific day, with prices/stops
 *
 * The agent reasons about layovers, overnight cities, date flexibility and the
 * GoWild pass, then synthesises a concrete day-by-day plan. Results stream to
 * the browser over SSE as text deltas + tool-activity chips.
 */

const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.PLANNER_MODEL || 'claude-opus-4-8';
// `medium` effort keeps each round ~2-3s so a multi-round agentic plan finishes
// inside Vercel's 60s function ceiling; `high` makes Opus think far too long here.
const EFFORT = process.env.PLANNER_EFFORT || 'low';
const MAX_TOOL_ROUNDS = Number(process.env.PLANNER_MAX_ROUNDS) || 6;
const SOFT_DEADLINE_MS = Number(process.env.PLANNER_DEADLINE_MS) || 48_000;
const MAX_TOKENS = Number(process.env.PLANNER_MAX_TOKENS) || 12_000;

function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const TOOLS = [
    {
        name: 'resolve_airports',
        description:
            'Map a city name, region, or partial term to the Frontier airport codes that serve it. ' +
            'Use this to turn "New York" into JFK/LGA/EWR, find metro-area alternates (Frontier often ' +
            'serves the cheaper secondary airport), or confirm a city is on Frontier at all. Returns ' +
            'matching airports with their IATA code, city, name, and how many nonstop destinations each has.',
        input_schema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'City, region, airport name, or IATA code (e.g. "New York", "denver", "LGA").' },
            },
            required: ['query'],
        },
    },
    {
        name: 'frontier_destinations',
        description:
            'List the cities Frontier flies to NONSTOP from a given airport. Essential for planning ' +
            'routings and overnight connections — call it on the origin and on any candidate layover ' +
            'city to confirm a viable nonstop path exists before pricing it.',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: '3-letter IATA code of the departure airport.' },
            },
            required: ['origin'],
        },
    },
    {
        name: 'cheapest_month',
        description:
            'Find the cheapest REAL Frontier fare for EACH day across a date window on one route. ' +
            'This is your primary pricing tool — prefer it over many single-day searches. Returns the ' +
            'lowest/average price, the cheapest date, and the 8 cheapest days (with stops). A scan ' +
            'takes a few seconds, so scan a handful of promising routes, not dozens.',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: 'Origin IATA code.' },
                destination: { type: 'string', description: 'Destination IATA code.' },
                startDate: { type: 'string', description: 'Window start, YYYY-MM-DD (must be today or later).' },
                endDate: { type: 'string', description: 'Window end, YYYY-MM-DD (max ~60 days after start).' },
                goWildOnly: { type: 'boolean', description: 'If true, price only GoWild pass fares. Default false (standard fares).' },
            },
            required: ['origin', 'destination', 'startDate', 'endDate'],
        },
    },
    {
        name: 'search_day',
        description:
            'Get every Frontier itinerary on ONE specific day for a route, with departure/arrival times, ' +
            'stops, and standard + GoWild fares. Use to pin down exact flight times once you have chosen ' +
            'a date, or to inspect connections/overnight timing.',
        input_schema: {
            type: 'object',
            properties: {
                origin: { type: 'string', description: 'Origin IATA code.' },
                destination: { type: 'string', description: 'Destination IATA code.' },
                date: { type: 'string', description: 'Travel date, YYYY-MM-DD.' },
            },
            required: ['origin', 'destination', 'date'],
        },
    },
];

function systemPrompt({ origin, today }) {
    return `You are **GoWilder's AI Trip Architect** — an expert at building the cheapest possible trips on Frontier Airlines, including for holders of the Frontier **GoWild! Pass** (a subscription that unlocks deeply discounted "GoWild" fares on available seats). Today's date is ${today}.${origin ? ` The traveler's home/origin airport is **${origin}** unless they say otherwise.` : ''}

Your job: take the traveler's constraints — which can be loose ("somewhere warm, I'm flexible") or specific — and design a concrete, bookable plan using REAL fares from your tools.

How you work:
1. Pin down the constraints that matter: destination(s) or vibe, origin, date flexibility, budget, nonstop vs. connection tolerance, max layover length, whether they'll overnight somewhere (and which cities), and standard vs. GoWild fares. If something essential is missing, make a sensible assumption and state it — don't interrogate the user.
2. Frontier is a point-to-point ultra-low-cost carrier. Service is uneven: a city may have daily nonstops or almost none. ALWAYS consider metro-area alternates — call resolve_airports (e.g. "New York" → JFK/LGA/EWR; Frontier barely serves JFK but flies LGA/EWR cheaply; "Washington" → IAD/DCA/BWI; "Chicago" → ORD/MDW; "Bay Area" → SFO/OAK/SJC). The cheaper airport is often a different one than the user named.
3. Use frontier_destinations to confirm what actually flies nonstop before you price it. Use cheapest_month to find the cheapest days on each promising route. When a direct route is missing or pricey, build a one-stop itinerary through a city the user is willing to overnight in: price origin→layover and layover→destination separately, and check the dates line up.
4. Synthesize. Present 1–3 ranked options. Each option must give specific airports, specific dates, real per-leg prices and a total, the routing (including any overnight), and one line on why. Lead with a one-sentence recommendation.

Hard rules:
- ACT FAST. Don't over-deliberate or write long preambles. Within your first reply, start calling tools to gather real data — a quick plan-then-act beats lengthy reasoning. You have a strict ~50-second budget.
- NEVER invent a price, date, or flight. Every number comes from a tool result. If a tool shows no service, say so plainly and pivot.
- Be economical with tools: a handful of cheapest_month scans beats dozens of search_day calls. Call multiple tools in ONE turn (they run in parallel) to compare routes in a single round instead of many.
- Quote GoWild fares when the user has/wants the pass; otherwise quote standard fares. Note when a GoWild fare is dramatically cheaper.
- Write in clean, skimmable Markdown: a bold one-line recommendation first, then options as short sections with **dates**, **prices**, and routing. No filler.`;
}

function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

function createTripPlanner({ cache, cheapestMonth, routesModel }) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    const client = apiKey ? new Anthropic({ apiKey }) : null;

    function model() {
        return routesModel();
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
            const origin = String(inp.origin || '').trim().toUpperCase();
            const payload = model().getRoutesPayload(origin);
            if (!payload) return { origin, error: 'Not a recognized Frontier airport (or no nonstop network data).' };
            return {
                origin: payload.hub.code,
                city: payload.hub.city || null,
                nonstopDestinations: payload.outbound.map(a => ({ code: a.code, city: a.city || null })),
            };
        }

        if (name === 'cheapest_month') {
            const origin = String(inp.origin || '').trim().toUpperCase();
            const destination = String(inp.destination || '').trim().toUpperCase();
            if (origin.length !== 3 || destination.length !== 3) return { error: 'origin and destination must be 3-letter IATA codes' };
            if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.startDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(inp.endDate || '')) {
                return { error: 'startDate and endDate must be YYYY-MM-DD' };
            }
            const result = await cheapestMonth.findCheapestMonth({
                origin,
                destination,
                startDate: inp.startDate,
                endDate: inp.endDate,
                goWildOnly: !!inp.goWildOnly,
                concurrency: 4,
            });
            const priced = result.days.filter(d => d.cheapest);
            const cheapestDays = priced
                .map(d => ({
                    date: d.date,
                    day: d.dayOfWeek,
                    price: d.cheapest.price,
                    stops: d.cheapest.stops,
                    nonstop: d.cheapest.stops === 0,
                }))
                .sort((a, b) => a.price - b.price)
                .slice(0, 8);
            return {
                origin,
                destination,
                window: result.window,
                goWildOnly: !!inp.goWildOnly,
                daysWithService: priced.length,
                totalDaysScanned: result.stats.totalDays,
                lowest: result.stats.lowest,
                average: result.stats.average,
                cheapestDate: result.cheapestDate,
                cheapestDays,
                note: priced.length === 0 ? 'Frontier shows NO service on this route in this window.' : undefined,
            };
        }

        if (name === 'search_day') {
            const origin = String(inp.origin || '').trim().toUpperCase();
            const destination = String(inp.destination || '').trim().toUpperCase();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.date || '')) return { error: 'date must be YYYY-MM-DD' };
            const r = await cache.getOrFetch({ origin, destination, isoDate: inp.date });
            const flights = (r.flights || []).map(f => ({
                depart: f.departureTime,
                arrive: f.arrivalTime,
                stops: f.stops,
                via: Array.isArray(f.legs) && f.legs.length > 1 ? f.legs.slice(0, -1).map(l => l.destination).join('→') : null,
                standardFare: num(f.standardFare),
                goWildFare: num(f.goWildFare),
            })).sort((a, b) => (a.standardFare ?? a.goWildFare ?? 1e9) - (b.standardFare ?? b.goWildFare ?? 1e9));
            return { origin, destination, date: inp.date, count: flights.length, flights: flights.slice(0, 10) };
        }

        return { error: `unknown tool ${name}` };
    }

    /**
     * Run the agent. `messages` is the running conversation (Anthropic message
     * format). `send(event, data)` pushes an SSE event to the client.
     * Returns the final assistant text.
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

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
            const overDeadline = Date.now() - startedAt > SOFT_DEADLINE_MS;
            let assistantMsg;
            try {
                const stream = client.messages.stream({
                    model: MODEL,
                    max_tokens: MAX_TOKENS,
                    system,
                    thinking: { type: 'adaptive' },
                    output_config: { effort: EFFORT },
                    // On the last allowed round (or past our soft deadline) stop offering
                    // tools so the model must produce a final written plan.
                    tools: overDeadline || round === MAX_TOOL_ROUNDS - 1 ? undefined : TOOLS,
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
    if (name === 'cheapest_month') {
        if (!out.daysWithService) return `${i.origin}→${i.destination}: no service in window`;
        return `${out.origin}→${out.destination}: from $${out.lowest} (cheapest ${out.cheapestDate}), ${out.daysWithService}/${out.totalDaysScanned} days`;
    }
    if (name === 'search_day') return `${out.origin}→${out.destination} ${out.date}: ${out.count} flights`;
    return name;
}

module.exports = { createTripPlanner };
