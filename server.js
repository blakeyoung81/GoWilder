/* Local dev convenience: load .env.local (gitignored) so `npm start` picks up
   ANTHROPIC_API_KEY etc. without a dotenv dependency. On Vercel, env vars are
   injected by the platform and .env.local is never deployed. */
if (!process.env.VERCEL) {
    try {
        const fsBoot = require('fs');
        const pathBoot = require('path');
        const envFile = pathBoot.join(__dirname, '.env.local');
        if (fsBoot.existsSync(envFile)) {
            for (const line of fsBoot.readFileSync(envFile, 'utf8').split('\n')) {
                const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
                if (m && process.env[m[1]] === undefined) {
                    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
                }
            }
        }
    } catch { /* ignore */ }
}

const express = require('express');
const cors = require('cors');
const path = require('path');
const { getFrontierRouteModel } = require('./frontierRoutes');
const {
    clearFrontierCache,
    proxyStatus,
    FrontierError,
} = require('./lib/frontierFaresHttp');
const { openStore } = require('./lib/gowildStore');
const { createGoWildCache } = require('./lib/gowildCache');
const { createGoWildCrawler } = require('./lib/gowildCrawler');
const { createCheapestMonthService, MAX_DAYS } = require('./lib/gowildCheapestMonth');
const { createMultiAirlineService } = require('./lib/multiAirlineService');
const { normalizeAirlineCode } = require('./lib/letsfgClient');
const { createTripPlanner } = require('./lib/tripPlanner');
const { requireAuth } = require('./lib/authMiddleware');
const { getSupabaseAdmin } = require('./lib/supabaseAdmin');
const { getStripe } = require('./lib/stripeClient');
const {
    getGowilderNetSession,
    fetchSingleFromGowilderNet,
    fetchInboundFromGowilderNet,
    streamSearchFromGowilderNet,
    normalizeGowilderNetFlight,
} = require('./lib/gowilderNetClient');
const {
    getAirportTimezone,
    isGoWildBlackoutDate,
    getGoWildBookingWindow,
    getAlternateAirports,
    decorateFlightWithLinksAndMeta,
    buildCompositeSplitFlight,
    evaluateRoundTripOption,
    createLiveTracker,
} = require('./lib/tripOptimizer');

const app = express();
const PORT = process.env.PORT || 3000;

let frontierRoutesCache = null;
function frontierRoutesModel() {
    if (!frontierRoutesCache) frontierRoutesCache = getFrontierRouteModel();
    return frontierRoutesCache;
}

/**
 * Background crawler is OFF by default — every Frontier scrape is triggered
 * on-demand by a user search and cached in SQLite via `gowildCache`. Set
 * `GOWILD_CRAWLER=on` to additionally pre-warm the cache in the background.
 */
const gowildCrawlerEnabled = /^(1|true|yes|on)$/i.test(String(process.env.GOWILD_CRAWLER || ''));

const store = openStore();
const cache = createGoWildCache(store);
const crawler = createGoWildCrawler(store);
const multiAirline = createMultiAirlineService(store);
const liveTracker = createLiveTracker(store, cache);
/**
 * The "cheapest month" view shows REAL Frontier fares, so it is backed by the
 * live Frontier HTTP cache (`cache`), not the multi-airline LetsFG path. The
 * LetsFG path requires an external scraper/worker and silently degrades to a
 * synthetic generator when that worker is absent (e.g. on Vercel), which would
 * surface fabricated prices here. Multi-airline comparison lives in its own
 * `/api/compare-airlines` endpoint instead.
 */
const cheapestMonth = createCheapestMonthService(cache);
const tripPlanner = createTripPlanner({ cache, cheapestMonth, routesModel: frontierRoutesModel });

app.use(cors({ origin: true, allowedHeaders: ['Content-Type', 'Authorization'] }));

/**
 * Stripe webhook — MUST be mounted before express.json() with a raw body
 * parser scoped to just this path. Signature verification needs the exact
 * raw bytes Stripe sent; once the global JSON parser touches the body it's
 * already been consumed/transformed and verification fails. Stripe can't
 * send a user JWT, so this route is also naturally excluded from requireAuth
 * by virtue of being mounted before it.
 */
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
    const sig = req.headers['stripe-signature'];
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    let event;
    try {
        event = getStripe().webhooks.constructEvent(req.body, sig, secret);
    } catch (err) {
        console.error('Stripe webhook signature verification failed:', err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    try {
        const supabase = getSupabaseAdmin();
        if (event.type === 'checkout.session.completed') {
            const session = event.data.object;
            const userId = session.client_reference_id;
            if (userId && session.subscription) {
                const sub = await getStripe().subscriptions.retrieve(session.subscription);
                const { error: updateErr } = await supabase.from('subscriptions').update({
                    stripe_customer_id: session.customer,
                    stripe_subscription_id: sub.id,
                    status: sub.status,
                    current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
                    updated_at: new Date().toISOString(),
                }).eq('user_id', userId);
                // A silent write failure here means a paying customer never gets
                // unlocked — throw so we 500 and Stripe auto-retries the webhook,
                // instead of acking a subscription update that never happened.
                if (updateErr) throw updateErr;
            }
        } else if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
            const sub = event.data.object;
            const { error: updateErr } = await supabase.from('subscriptions').update({
                stripe_subscription_id: sub.id,
                status: event.type === 'customer.subscription.deleted' ? 'canceled' : sub.status,
                current_period_end: sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null,
                updated_at: new Date().toISOString(),
            }).eq('stripe_customer_id', sub.customer);
            if (updateErr) throw updateErr;
        }
        res.json({ received: true });
    } catch (err) {
        console.error('Stripe webhook handling failed:', err.message);
        res.status(500).json({ error: 'webhook handling failed' });
    }
});

app.use(express.json({ limit: '1mb' }));

/**
 * Public config for the frontend auth client. Must stay unauthenticated —
 * a visitor needs this before they have a session. SUPABASE_ANON_KEY is
 * safe to expose client-side by design (access is enforced by Supabase's
 * Row Level Security, not by keeping this key secret).
 */
// Local-only escape hatch: run the site without Supabase sign-in. Ignored on
// hosted deploys so it can never unlock production.
const LOCAL_NO_AUTH = /^(1|true|yes)$/i.test(process.env.LOCAL_NO_AUTH || '')
    && !process.env.VERCEL && !process.env.RENDER;
if (LOCAL_NO_AUTH) console.warn('LOCAL_NO_AUTH: sign-in disabled (local dev only)');

app.get('/api/config', (_req, res) => {
    res.json({
        authDisabled: LOCAL_NO_AUTH,
        supabaseUrl: process.env.SUPABASE_URL || null,
        supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null,
    });
});

/**
 * Every other /api/* route requires a signed-in Supabase session. Mounted
 * after /api/config (which must stay open) so it covers /api/search,
 * /api/plan, /api/cheapest-month, /api/gowild, /api/skiplag, etc. with no
 * per-route changes.
 */
/**
 * Partner apps (e.g. the Blake & Daniela site) call a couple of read-only
 * endpoints server-to-server with a shared secret instead of a user session.
 * Only GET /api/search and GET /api/routes are reachable this way.
 */
const PARTNER_KEY = process.env.PARTNER_API_KEY || '';
const PARTNER_PATHS = new Set(['/search', '/routes']);
function partnerAuth(req, res, next) {
    const sent = String(req.headers['x-partner-key'] || '');
    if (!PARTNER_KEY || !sent) return next();
    const a = Buffer.from(sent);
    const b = Buffer.from(PARTNER_KEY);
    const ok = a.length === b.length && require('crypto').timingSafeEqual(a, b);
    if (!ok || req.method !== 'GET' || !PARTNER_PATHS.has(req.path)) {
        return res.status(403).json({ error: 'partner_forbidden' });
    }
    req.userId = 'partner';
    req.partner = true;
    next();
}

app.use('/api', partnerAuth, (req, res, next) => {
    if (req.partner) return next();
    if (LOCAL_NO_AUTH) { req.userId = 'local'; req.userEmail = 'local@localhost'; req.localNoAuth = true; return next(); }
    return requireAuth(req, res, next);
});

app.post('/api/checkout/create-session', async (req, res) => {
    try {
        const priceId = process.env.STRIPE_PRICE_ID;
        if (!priceId) return res.status(500).json({ error: 'Billing is not configured yet.' });
        const origin = `${req.protocol}://${req.get('host')}`;
        const session = await getStripe().checkout.sessions.create({
            mode: 'subscription',
            line_items: [{ price: priceId, quantity: 1 }],
            customer_email: req.userEmail,
            client_reference_id: req.userId,
            success_url: `${origin}/index.html?view=planner&upgraded=1`,
            cancel_url: `${origin}/index.html?view=planner`,
        });
        res.json({ url: session.url });
    } catch (err) {
        console.error('create-session failed:', err.message);
        res.status(500).json({ error: err.message || 'Could not start checkout.' });
    }
});

app.post('/api/checkout/portal-session', async (req, res) => {
    try {
        const supabase = getSupabaseAdmin();
        const { data: sub, error: subErr } = await supabase.from('subscriptions').select('stripe_customer_id').eq('user_id', req.userId).maybeSingle();
        if (subErr) throw subErr;
        if (!sub || !sub.stripe_customer_id) {
            return res.status(400).json({ error: 'No billing account yet — subscribe first.' });
        }
        const origin = `${req.protocol}://${req.get('host')}`;
        const portal = await getStripe().billingPortal.sessions.create({
            customer: sub.stripe_customer_id,
            return_url: `${origin}/profile.html`,
        });
        res.json({ url: portal.url });
    } catch (err) {
        console.error('portal-session failed:', err.message);
        res.status(500).json({ error: err.message || 'Could not open billing portal.' });
    }
});

/**
 * Static assets live in public/ — ONLY that directory is web-served. Serving
 * the repo root exposed server source (server.js, lib/*) as downloadable
 * files on Vercel, whose edge serves static files before Express runs.
 * On Vercel, a `public` directory with no build command automatically
 * becomes the static output root, which is what actually fixes it there;
 * this express.static keeps local dev identical.
 */
const staticRoot = path.join(__dirname, 'public');
app.use(express.static(staticRoot));

/** Pretty URLs on Vercel and locally */
app.get('/', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'index.html'));
});
app.get('/cheapest', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'cheapest.html'));
});
app.get('/anywhere', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'anywhere.html'));
});
app.get('/gowild', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'gowild.html'));
});
app.get('/routes', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'routes.html'));
});
app.get('/skiplag', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'skiplag.html'));
});
app.get('/stay-the-night', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'stay-the-night.html'));
});
app.get('/optimizer', (_req, res) => {
    res.sendFile(path.join(staticRoot, 'optimizer.html'));
});

function normalizeIsoDate(raw) {
    const s = String(raw || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const day = Number(m[3]);
    const d = new Date(y, mo - 1, day);
    if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== day) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function stripFareMeta(rows) {
    return rows.map(({ fareSource, ...rest }) => rest);
}

app.get('/api/search', async (req, res) => {
    const { origin, destination, date } = req.query;
    const force = /^(1|true|yes)$/i.test(String(req.query.force || req.query.refresh || ''));

    if (!origin || !destination || !date) {
        return res.status(400).json({ error: 'Missing origin, destination, or date' });
    }

    const isoDate = normalizeIsoDate(date);
    if (!isoDate) {
        return res.status(400).json({ error: 'Invalid date — use YYYY-MM-DD' });
    }

    try {
        const { flights, source, meta } = await cache.getOrFetch({
            origin,
            destination,
            isoDate,
            force,
        });

        const goWild = parseBoolQuery(req.query.goWild || req.query.goWildOnly, false);
        const mappedFlights = mapFlightFares(flights, goWild);

        res.json({
            flights: stripFareMeta(mappedFlights),
            meta: {
                date: isoDate,
                origin: meta.origin,
                destination: meta.destination,
                source: source || 'unknown',
                lastScrapedAt: meta.lastScrapedAt ?? null,
                lowestStandard: meta.lowestStandard ?? null,
                lowestGoWild: meta.lowestGoWild ?? null,
                lowestDiscountDen: meta.lowestDiscountDen ?? null,
            },
        });
    } catch (err) {
        const status = err instanceof FrontierError ? 502 : 500;
        console.error('Frontier fare fetch failed:', err.code || '', err.message);
        res.status(status).json({
            error: err.message || 'Failed to load fares from Frontier',
            code: err.code || 'UNKNOWN',
        });
    }
});

app.post('/api/search/cache/clear', (req, res) => {
    clearFrontierCache();
    res.json({ ok: true });
});

/**
 * POST /api/plan — AI Trip Architect (SSE).
 *   Body: { messages: [{role:'user'|'assistant', content:string}], context?: { origin } }
 *   Streams: event:delta {text} · event:tool {name,input} · event:tool_result
 *            {name,ok,summary} · event:done {text} · event:error {message}
 */
app.post('/api/plan', async (req, res) => {
    const body = req.body || {};
    const rawMessages = Array.isArray(body.messages) ? body.messages : null;
    if (!rawMessages || !rawMessages.length) {
        return res.status(400).json({ error: 'messages[] is required' });
    }
    // Sanitize to {role, content:string} turns; the agent adds tool turns itself.
    const messages = rawMessages
        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .map(m => ({ role: m.role, content: m.content }))
        .slice(-20);
    if (!messages.length || messages[messages.length - 1].role !== 'user') {
        return res.status(400).json({ error: 'conversation must end with a user message' });
    }

    /**
     * The AI Planner is the one feature with a real per-use cost (Claude API
     * calls), so it gets one free conversation per account, then requires an
     * active subscription. This check MUST happen before any SSE headers are
     * sent — once `Content-Type: text/event-stream` goes out, the client's
     * stream parser can no longer read a plain JSON error body.
     */
    const isOwner = /^blakeyoung81@gmail\.com$/i.test(String(req.userEmail || '').trim());
    let trialAlreadyUsed = false;
    if (!req.localNoAuth && !isOwner) try {
        const supabase = getSupabaseAdmin();
        const [subRes, userRes] = await Promise.all([
            supabase.from('subscriptions').select('status').eq('user_id', req.userId).maybeSingle(),
            supabase.from('app_users').select('planner_trial_used').eq('id', req.userId).maybeSingle(),
        ]);
        // PostgREST returns {data: null, error} on failure — it does not throw.
        // A missing/broken table must fail CLOSED (block access), never silently
        // fall through as "no subscription, trial not used yet" (free access).
        if (subRes.error) throw subRes.error;
        if (userRes.error) throw userRes.error;
        const isSubscribed = subRes.data && subRes.data.status === 'active';
        trialAlreadyUsed = !!(userRes.data && userRes.data.planner_trial_used);
        if (!isSubscribed && trialAlreadyUsed) {
            return res.status(402).json({
                error: 'upgrade_required',
                message: 'You’ve used your free AI Planner conversation — subscribe to keep planning.',
            });
        }
    } catch (err) {
        console.error('planner trial/subscription check failed:', err.message);
        return res.status(500).json({ error: 'Could not verify your plan access — try again.' });
    }

    res.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    let closed = false;
    const send = (event, data) => {
        if (closed) return;
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const ac = new AbortController();
    // Use the RESPONSE close (real client disconnect). req 'close' fires as soon
    // as express.json() finishes reading the POST body, which would abort us
    // immediately.
    res.on('close', () => { closed = true; ac.abort(); });

    const origin = body.context && body.context.origin
        ? String(body.context.origin).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3)
        : null;

    try {
        await tripPlanner.runPlan({ messages, context: { origin }, send, signal: ac.signal });
        // Idempotent — marks the free trial spent. Harmless no-op for an
        // already-subscribed user, since their access never depends on this flag.
        if (!req.localNoAuth) getSupabaseAdmin().from('app_users').update({ planner_trial_used: true }).eq('id', req.userId)
            .then(() => {}, err => console.error('failed to mark planner trial used:', err.message));
    } catch (err) {
        send('error', { message: err && err.message ? err.message : 'Planner failed.' });
    } finally {
        if (!closed) res.end();
    }
});

function cleanIata(raw) {
    return String(raw || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
}

/**
 * Parse an `?airlines=AA,DL,UA` style query param into a Set of normalized
 * IATA codes. Returns null when the caller didn't supply a filter so the
 * downstream code can short-circuit. We strip any non A-Z chars and cap at
 * 2 chars per code so junk input can't blow up the filter.
 */
function parseAirlinesParam(raw) {
    if (raw == null || raw === '') return null;
    const codes = String(raw)
        .split(',')
        .map(s => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3))
        .filter(Boolean);
    return codes.length ? new Set(codes) : null;
}

/**
 * GET /api/cheapest-month
 *   Returns the cheapest itinerary per day for the next N days on a route.
 *   Optional ?stream=1 enables Server-Sent Events so the UI can show
 *   real-time progress while live scrapes resolve.
 */
app.get('/api/cheapest-month', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const destination = cleanIata(req.query.destination);
    if (origin.length !== 3 || destination.length !== 3) {
        return res.status(400).json({ error: 'origin and destination must be 3-letter IATA codes' });
    }
    if (origin === destination) {
        return res.status(400).json({ error: 'origin and destination cannot be the same airport' });
    }

    const startDate = req.query.startDate ? normalizeIsoDate(req.query.startDate) : null;
    const endDate = req.query.endDate ? normalizeIsoDate(req.query.endDate) : null;
    if ((req.query.startDate && !startDate) || (req.query.endDate && !endDate)) {
        return res.status(400).json({ error: 'startDate / endDate must be YYYY-MM-DD' });
    }
    if (startDate && endDate && startDate > endDate) {
        return res.status(400).json({ error: 'startDate must be on or before endDate' });
    }
    const days = Math.max(1, Math.min(MAX_DAYS, Number(req.query.days) || 30));
    const startOffsetDays = Math.max(0, Math.min(180, Number(req.query.startOffsetDays) || 1));
    const goWildOnly = /^(1|true|yes|on)$/i.test(String(req.query.goWildOnly || ''));
    const force = /^(1|true|yes|on)$/i.test(String(req.query.force || req.query.refresh || ''));
    const wantsStream = /^(1|true|yes|on)$/i.test(String(req.query.stream || ''));
    const concurrency = Math.max(1, Math.min(6, Number(req.query.concurrency) || 3));

    if (wantsStream) {
        res.set({
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();

        const send = (event, data) => {
            res.write(`event: ${event}\n`);
            res.write(`data: ${JSON.stringify(data)}\n\n`);
        };

        send('start', { origin, destination, days, startOffsetDays, startDate, endDate, goWildOnly });

        let closed = false;
        req.on('close', () => { closed = true; });

        try {
            const result = await cheapestMonth.findCheapestMonth({
                origin,
                destination,
                days,
                startOffsetDays,
                startDate,
                endDate,
                goWildOnly,
                concurrency,
                force,
                onProgress: p => {
                    if (closed) return;
                    send('progress', p);
                },
            });
            if (!closed) {
                send('done', result);
                res.end();
            }
        } catch (err) {
            if (!closed) {
                send('error', { message: err.message || String(err), code: err.code || 'UNKNOWN' });
                res.end();
            }
        }
        return;
    }

    try {
        const result = await cheapestMonth.findCheapestMonth({
            origin,
            destination,
            days,
            startOffsetDays,
            startDate,
            endDate,
            goWildOnly,
            concurrency,
            force,
        });
        res.json(result);
    } catch (err) {
        const status = err instanceof FrontierError ? 502 : 500;
        console.error('cheapest-month failed:', err.code || '', err.message);
        res.status(status).json({ error: err.message || 'cheapest-month failed', code: err.code || 'UNKNOWN' });
    }
});

/**
 * GET /api/compare-airlines
 *   Streams (SSE) the cheapest itineraries from every airline LetsFG can see
 *   for a (origin, destination) pair, one day at a time. Pair with the
 *   existing /api/cheapest-month call — Frontier results land immediately,
 *   then these stream in over the next minutes.
 *
 *   Required query: origin, destination, startDate, endDate (YYYY-MM-DD).
 *   Optional: stream=1 (SSE; default JSON), mode (fast|full; default fast),
 *             force=1 (bypass cache), concurrency (default 1, max 3).
 */
app.get('/api/compare-airlines', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const destination = cleanIata(req.query.destination);
    if (origin.length !== 3 || destination.length !== 3) {
        return res.status(400).json({ error: 'origin and destination must be 3-letter IATA codes' });
    }
    if (origin === destination) {
        return res.status(400).json({ error: 'origin and destination cannot be the same airport' });
    }

    const startDate = req.query.startDate ? normalizeIsoDate(req.query.startDate) : null;
    const endDate = req.query.endDate ? normalizeIsoDate(req.query.endDate) : null;
    if (!startDate || !endDate) {
        return res.status(400).json({ error: 'startDate and endDate are required (YYYY-MM-DD)' });
    }
    if (startDate > endDate) {
        return res.status(400).json({ error: 'startDate must be on or before endDate' });
    }

    const mode = String(req.query.mode || 'fast').toLowerCase() === 'full' ? 'full' : 'fast';
    const force = /^(1|true|yes|on)$/i.test(String(req.query.force || req.query.refresh || ''));
    const wantsStream = /^(1|true|yes|on)$/i.test(String(req.query.stream || ''));
    const concurrency = Math.max(1, Math.min(3, Number(req.query.concurrency) || 1));
    /* Optional carrier filter — CSV like `AA,DL,UA,B6`. We still scrape every
       connector LetsFG fans out to (its CLI doesn't expose a per-connector
       allow-list), but we drop carriers the caller doesn't want before they
       hit the wire so the UI stays uncluttered. Empty / missing = no filter. */
    const allowedCarriers = parseAirlinesParam(req.query.airlines);
    /* Flights from cache/LetsFG often have only `airline` (full name like
       "American Airlines"), not the IATA code. Normalize before checking the
       allow-list so the filter works against either form. */
    const filterFlights = arr => {
        if (!allowedCarriers) return arr;
        return arr.filter(f => {
            const code = String(f.airlineCode || normalizeAirlineCode(f.airline) || '').toUpperCase();
            return allowedCarriers.has(code);
        });
    };

    /* Build the date range up-front so we can clip to a sane upper bound. */
    const dates = [];
    {
        const [y1, m1, d1] = startDate.split('-').map(Number);
        const [y2, m2, d2] = endDate.split('-').map(Number);
        const cur = new Date(y1, m1 - 1, d1);
        const end = new Date(y2, m2 - 1, d2);
        while (cur <= end) {
            const y = cur.getFullYear();
            const m = String(cur.getMonth() + 1).padStart(2, '0');
            const d = String(cur.getDate()).padStart(2, '0');
            dates.push(`${y}-${m}-${d}`);
            cur.setDate(cur.getDate() + 1);
        }
    }
    if (dates.length > MAX_DAYS) {
        return res.status(400).json({ error: `range too long; max ${MAX_DAYS} days` });
    }

    const abort = new AbortController();
    req.on('close', () => abort.abort());

    if (wantsStream) {
        res.set({
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();

        const send = (event, data) => {
            try {
                res.write(`event: ${event}\n`);
                res.write(`data: ${JSON.stringify(data)}\n\n`);
            } catch { /* socket gone */ }
        };

        send('start', {
            origin, destination, mode, force,
            totalDays: dates.length,
            startDate: dates[0],
            endDate: dates[dates.length - 1],
        });

        try {
            const result = await multiAirline.scanRange({
                origin, destination, dates, force, mode, concurrency,
                signal: abort.signal,
                onDay: (row, idx, total) => {
                    send('day', {
                        done: idx + 1,
                        total,
                        date: row.date,
                        source: row.source,
                        flights: filterFlights(row.flights),
                        elapsedMs: row.elapsedMs,
                        cacheAgeMs: row.cacheAgeMs,
                        error: row.error || null,
                        errorCode: row.errorCode || null,
                    });
                },
            });
            send('done', { origin: result.origin, destination: result.destination, totalDays: dates.length });
        } catch (err) {
            send('error', { message: err.message || String(err), code: err.code || 'UNKNOWN' });
        } finally {
            try { res.end(); } catch { /* ignore */ }
        }
        return;
    }

    try {
        const result = await multiAirline.scanRange({
            origin, destination, dates, force, mode, concurrency,
            signal: abort.signal,
        });
        res.json({
            origin: result.origin,
            destination: result.destination,
            mode,
            window: { startDate: dates[0], endDate: dates[dates.length - 1], days: dates.length },
            days: result.days.map(d => ({ ...d, flights: filterFlights(d.flights) })),
        });
    } catch (err) {
        res.status(500).json({ error: err.message || 'compare-airlines failed', code: err.code || 'UNKNOWN' });
    }
});

/**
 * Single-day variant — cheap call for a "Compare on this day" button.
 */
app.get('/api/compare-airlines/day', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const destination = cleanIata(req.query.destination);
    const date = req.query.date ? normalizeIsoDate(req.query.date) : null;
    if (origin.length !== 3 || destination.length !== 3) {
        return res.status(400).json({ error: 'origin/destination must be 3-letter IATA codes' });
    }
    if (!date) return res.status(400).json({ error: 'date required (YYYY-MM-DD)' });

    const force = /^(1|true|yes|on)$/i.test(String(req.query.force || req.query.refresh || ''));
    const mode = String(req.query.mode || 'fast').toLowerCase() === 'full' ? 'full' : 'fast';
    const allowedCarriers = parseAirlinesParam(req.query.airlines);

    const abort = new AbortController();
    req.on('close', () => abort.abort());

    try {
        const r = await multiAirline.getOrFetch({
            origin, destination, isoDate: date, force, mode, signal: abort.signal,
        });
        const flights = allowedCarriers
            ? r.flights.filter(f => {
                const code = String(f.airlineCode || normalizeAirlineCode(f.airline) || '').toUpperCase();
                return allowedCarriers.has(code);
            })
            : r.flights;
        res.json({
            origin, destination, date,
            source: r.source,
            elapsedMs: r.elapsedMs,
            cacheAgeMs: r.cacheAgeMs,
            flights,
        });
    } catch (err) {
        res.status(502).json({ error: err.message || 'compare-airlines/day failed', code: err.code || 'UNKNOWN' });
    }
});

app.get('/api/account', async (req, res) => {
    const isOwner = /^blakeyoung81@gmail\.com$/i.test(String(req.userEmail || '').trim());
    if (req.localNoAuth || isOwner) {
        return res.json({ email: req.userEmail, subscriptionStatus: 'active', currentPeriodEnd: null, plannerTrialUsed: false });
    }
    try {
        const supabase = getSupabaseAdmin();
        const { data: sub, error: subErr } = await supabase.from('subscriptions').select('status, current_period_end').eq('user_id', req.userId).maybeSingle();
        if (subErr) throw subErr;
        const { data: userRow, error: userErr } = await supabase.from('app_users').select('planner_trial_used').eq('id', req.userId).maybeSingle();
        if (userErr) throw userErr;
        res.json({
            email: req.userEmail,
            subscriptionStatus: sub ? sub.status : 'none',
            currentPeriodEnd: sub ? sub.current_period_end : null,
            plannerTrialUsed: !!(userRow && userRow.planner_trial_used),
        });
    } catch (err) {
        console.error('account fetch failed:', err.message);
        res.status(500).json({ error: 'Could not load account details.' });
    }
});

app.get('/api/frontier-airports', (req, res) => {
    try {
        const model = frontierRoutesModel();
        res.json({
            airports: model.listAirports(),
            stats: model.airportStats(),
        });
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Failed to load Frontier airport list' });
    }
});

function parseNumberQuery(value) {
    if (value == null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function parseBoolQuery(value, fallback = false) {
    if (value == null) return fallback;
    if (typeof value === 'boolean') return value;
    return /^(1|true|yes|on)$/i.test(String(value));
}

function mapFlightFares(flights, goWild = false) {
    if (!Array.isArray(flights)) return [];
    return flights.map(f => {
        let price = f.price;
        let isGoWild = !!f.isGoWild;
        const gwFare = f.goWildFare != null && Number(f.goWildFare) > 0 ? Number(f.goWildFare) : null;
        const stdFare = f.standardFare != null && Number(f.standardFare) > 0 ? Number(f.standardFare) : null;
        const hasGoWild = gwFare != null && (f.goWildBookable !== false || Number(f.goWildSeatsRemaining) > 0);

        if (f.carrier === 'F9') {
            if (goWild && gwFare != null) {
                price = gwFare;
                isGoWild = true;
            } else if (hasGoWild && (stdFare == null || gwFare <= stdFare)) {
                price = gwFare;
                isGoWild = true;
            } else if (stdFare != null) {
                price = stdFare;
                isGoWild = false;
            }
        }
        return {
            ...f,
            price: Number(price || gwFare || stdFare || 0),
            isGoWild,
            goWildBookable: hasGoWild,
            goWildFare: gwFare,
            standardFare: stdFare,
        };
    });
}

app.get('/api/gowild', (req, res) => {
    try {
        const filters = {
            origin: req.query.origin ? String(req.query.origin).toUpperCase() : undefined,
            destination: req.query.destination ? String(req.query.destination).toUpperCase() : undefined,
            minDate: req.query.minDate ? normalizeIsoDate(req.query.minDate) : undefined,
            maxDate: req.query.maxDate ? normalizeIsoDate(req.query.maxDate) : undefined,
            maxPrice: parseNumberQuery(req.query.maxPrice),
            minPrice: parseNumberQuery(req.query.minPrice),
            nonstopOnly: parseBoolQuery(req.query.nonstopOnly, false),
            gowildOnly: parseBoolQuery(req.query.gowildOnly, true),
            sort: req.query.sort,
            limit: parseNumberQuery(req.query.limit),
            offset: parseNumberQuery(req.query.offset),
        };

        const flights = store.searchFlights(filters);
        res.json({
            flights,
            stats: store.getStats(),
            filters,
            mode: gowildCrawlerEnabled ? 'on-demand + background crawler' : 'on-demand',
            cache: { ttlMs: cache.ttlMs, emptyTtlMs: cache.emptyTtlMs },
            crawler: gowildCrawlerEnabled ? crawler.getStatus() : { enabled: false },
        });
    } catch (err) {
        console.error('gowild query failed:', err);
        res.status(500).json({ error: err.message || 'gowild query failed' });
    }
});

app.get('/api/gowild/status', (req, res) => {
    res.json({
        mode: gowildCrawlerEnabled ? 'on-demand + background crawler' : 'on-demand',
        cache: {
            ttlMs: cache.ttlMs,
            emptyTtlMs: cache.emptyTtlMs,
        },
        stats: store.getStats(),
        crawler: gowildCrawlerEnabled ? crawler.getStatus() : { enabled: false },
    });
});

app.post('/api/gowild/sweep', async (req, res) => {
    if (!gowildCrawlerEnabled) {
        return res.status(409).json({
            error: 'Background crawler is disabled. Start the server with GOWILD_CRAWLER=on or run `npm run crawl:once` to bulk-warm the cache.',
        });
    }
    try {
        const processed = await crawler.drainOnce();
        res.json({ ok: true, processed, stats: store.getStats(), crawler: crawler.getStatus() });
    } catch (err) {
        res.status(500).json({ error: err.message || 'sweep failed' });
    }
});

/**
 * GET /api/anywhere?origin=XNA&date=YYYY-MM-DD[&force=1] — SSE.
 * "Where can I fly from X on this day?" Searches every Frontier destination
 * reachable nonstop from the origin or one stop via its nonstop hubs,
 * streaming each destination as it lands. Every result goes through the
 * shared SQLite cache, so repeat searches are instant. If every egress IP is
 * rate-limited, the stream emits `waiting` and resumes when one cools down.
 */
function anywhereDestinations(origin) {
    const model = frontierRoutesModel();
    const direct = (model.getRoutesPayload(origin) || { outbound: [] }).outbound.map(a => a.code);
    const out = new Set(direct);
    for (const hub of direct) {
        const viaHub = (model.getRoutesPayload(hub) || { outbound: [] }).outbound.map(a => a.code);
        for (const c of viaHub) out.add(c);
    }
    out.delete(origin);
    return [...out];
}

async function findNearbyOperatingDates(origin, destination, isoDate) {
    const model = frontierRoutesModel();
    const direct = (model.getRoutesPayload(origin) || { outbound: [] }).outbound.map(a => a.code);
    const probeDest = destination && destination.length === 3 ? destination : (direct[0] || 'DEN');
    const offsets = [-1, 1, -2, 2, 3, -3];
    const candidates = offsets.map(off => addDays(isoDate, off));
    const alternatives = [];

    await Promise.all(
        candidates.map(async candDate => {
            try {
                const { flights } = await cache.getOrFetch({
                    origin,
                    destination: probeDest,
                    isoDate: candDate,
                    force: false,
                });
                const valid = (flights || []).filter(
                    f => !f.legs || !f.legs[0] || String(f.legs[0].departureDate).slice(0, 10) === candDate
                );
                if (valid.length > 0) {
                    const prices = valid.map(f => Number(f.goWildFare || f.price || f.standardFare || 0)).filter(n => n > 0);
                    alternatives.push({
                        date: candDate,
                        probeDestination: probeDest,
                        flightCount: valid.length,
                        lowestPrice: prices.length ? Math.min(...prices) : null,
                    });
                }
            } catch {
                /* ignore probe error */
            }
        })
    );

    alternatives.sort((a, b) => a.date.localeCompare(b.date));
    return alternatives;
}

app.get('/api/gowilder-net/session', async (_req, res) => {
    try {
        const session = await getGowilderNetSession();
        res.json(session);
    } catch (err) {
        res.json({ valid: false, error: err.message });
    }
});

app.get('/api/nearby-dates', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const destination = req.query.destination ? cleanIata(req.query.destination) : null;
    const isoDate = normalizeIsoDate(req.query.date);
    if (origin.length !== 3 || !isoDate) {
        return res.status(400).json({ error: 'origin (IATA) and date (YYYY-MM-DD) are required' });
    }
    try {
        const alternatives = await findNearbyOperatingDates(origin, destination, isoDate);
        res.json({ origin, destination, requestedDate: isoDate, alternatives });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to check nearby dates' });
    }
});

async function handleRoundTripOptimizer(req, res) {
    const origin = cleanIata(req.query.origin || 'XNA');
    const destination = cleanIata(req.query.destination || 'MIA');
    const outboundDate = normalizeIsoDate(req.query.outboundDate || req.query.date || '2026-10-29');
    const returnDate = normalizeIsoDate(req.query.returnDate || addDays(outboundDate || '2026-10-29', 3));
    const force = parseBoolQuery(req.query.force || req.query.refresh, false);
    const includeAlternates = parseBoolQuery(req.query.includeAlternates, true);
    const includeExtendedReturn = parseBoolQuery(req.query.includeExtendedReturn, true);
    const extendedReturnDate = normalizeIsoDate(req.query.extendedReturnDate || addDays(returnDate, 4));

    if (origin.length !== 3 || destination.length !== 3 || !outboundDate || !returnDate) {
        return res.status(400).json({ error: 'origin, destination, outboundDate, and returnDate are required' });
    }
    const model = frontierRoutesModel();
    const directHubs = (model.getRoutesPayload(origin) || { outbound: [] }).outbound.map(a => a.code);
    const primaryHub = cleanIata(req.query.hub) || directHubs[0] || 'DEN';
    const nextDay = addDays(outboundDate, 1);

    const altAirports = includeAlternates ? getAlternateAirports(destination).filter(a => a.code !== destination) : [];

    try {
        const [
            outboundDirect,
            hubLeg1,
            hubLeg2NextDay,
            returnDirect,
            extendedReturnDirect,
            ...altResults
        ] = await Promise.all([
            cache.getOrFetch({ origin, destination, isoDate: outboundDate, force }).catch(() => ({ flights: [], meta: {} })),
            primaryHub !== destination
                ? cache.getOrFetch({ origin, destination: primaryHub, isoDate: outboundDate, force }).catch(() => ({ flights: [], meta: {} }))
                : Promise.resolve({ flights: [], meta: {} }),
            primaryHub !== destination
                ? cache.getOrFetch({ origin: primaryHub, destination, isoDate: nextDay, force }).catch(() => ({ flights: [], meta: {} }))
                : Promise.resolve({ flights: [], meta: {} }),
            cache.getOrFetch({ origin: destination, destination: origin, isoDate: returnDate, force }).catch(() => ({ flights: [], meta: {} })),
            includeExtendedReturn && extendedReturnDate && extendedReturnDate !== returnDate
                ? cache.getOrFetch({ origin: destination, destination: origin, isoDate: extendedReturnDate, force }).catch(() => ({ flights: [], meta: {} }))
                : Promise.resolve({ flights: [], meta: {} }),
            ...altAirports.flatMap(alt => [
                cache.getOrFetch({ origin, destination: alt.code, isoDate: outboundDate, force }).catch(() => ({ flights: [], meta: {} })),
                primaryHub !== alt.code
                    ? cache.getOrFetch({ origin: primaryHub, destination: alt.code, isoDate: nextDay, force }).catch(() => ({ flights: [], meta: {} }))
                    : Promise.resolve({ flights: [], meta: {} }),
                cache.getOrFetch({ origin: alt.code, destination: origin, isoDate: returnDate, force }).catch(() => ({ flights: [], meta: {} })),
            ]),
        ]);

        const outDecorated = stripFareMeta(mapFlightFares(outboundDirect.flights || [], false)).map(f =>
            decorateFlightWithLinksAndMeta(f, outboundDate, outboundDirect.meta?.lastScrapedAt)
        );
        const leg1Decorated = stripFareMeta(mapFlightFares(hubLeg1.flights || [], false)).map(f =>
            decorateFlightWithLinksAndMeta(f, outboundDate, hubLeg1.meta?.lastScrapedAt)
        );
        const leg2Decorated = stripFareMeta(mapFlightFares(hubLeg2NextDay.flights || [], false)).map(f =>
            decorateFlightWithLinksAndMeta(f, nextDay, hubLeg2NextDay.meta?.lastScrapedAt)
        );
        const retDecorated = stripFareMeta(mapFlightFares(returnDirect.flights || [], false)).map(f =>
            decorateFlightWithLinksAndMeta(f, returnDate, returnDirect.meta?.lastScrapedAt)
        );
        const extRetDecorated = stripFareMeta(mapFlightFares(extendedReturnDirect.flights || [], false)).map(f =>
            decorateFlightWithLinksAndMeta(f, extendedReturnDate, extendedReturnDirect.meta?.lastScrapedAt)
        );

        const options = [];
        let optIdx = 1;

        // 1. Single-ticket outbound + primary return
        for (const outF of outDecorated) {
            for (const retF of retDecorated) {
                const ev = evaluateRoundTripOption({
                    id: `opt-${optIdx++}`,
                    label: `Single-Ticket ${origin} → ${destination} (${outboundDate}) + Return (${returnDate})`,
                    strategy: 'single-ticket',
                    outboundFlight: outF,
                    returnFlight: retF,
                    destinationIata: destination,
                });
                if (ev) options.push(ev);
            }
        }

        // 2. 2-Ticket Hub Split outbound (e.g. XNA -> DEN on Thu + DEN -> MIA on Fri) + primary return
        for (const l1 of leg1Decorated) {
            for (const l2 of leg2Decorated) {
                const comp = buildCompositeSplitFlight(l1, l2);
                if (!comp) continue;
                for (const retF of retDecorated) {
                    const ev = evaluateRoundTripOption({
                        id: `opt-${optIdx++}`,
                        label: `2-Ticket Split via ${primaryHub} (${origin}→${primaryHub} ${outboundDate} + ${primaryHub}→${destination} ${nextDay}) + Return (${returnDate})`,
                        strategy: 'split-ticket-hub',
                        outboundFlight: comp,
                        returnFlight: retF,
                        destinationIata: destination,
                    });
                    if (ev) options.push(ev);
                }
            }
        }

        // 3. Alternate destination airports (FLL, PBI, MCO)
        altAirports.forEach((alt, idx) => {
            const altOutRaw = altResults[idx * 3] || { flights: [], meta: {} };
            const altHubLeg2Raw = altResults[idx * 3 + 1] || { flights: [], meta: {} };
            const altRetRaw = altResults[idx * 3 + 2] || { flights: [], meta: {} };

            const altOutDec = stripFareMeta(mapFlightFares(altOutRaw.flights || [], false)).map(f =>
                decorateFlightWithLinksAndMeta(f, outboundDate, altOutRaw.meta?.lastScrapedAt)
            );
            const altHubLeg2Dec = stripFareMeta(mapFlightFares(altHubLeg2Raw.flights || [], false)).map(f =>
                decorateFlightWithLinksAndMeta(f, nextDay, altHubLeg2Raw.meta?.lastScrapedAt)
            );
            const altRetDec = stripFareMeta(mapFlightFares(altRetRaw.flights || [], false)).map(f =>
                decorateFlightWithLinksAndMeta(f, returnDate, altRetRaw.meta?.lastScrapedAt)
            );

            // Use either return fromMIA (retDecorated) or return from alt airport (altRetDec)
            const candidateReturns = [...retDecorated, ...altRetDec];

            for (const outF of altOutDec) {
                for (const retF of candidateReturns) {
                    const ev = evaluateRoundTripOption({
                        id: `opt-${optIdx++}`,
                        label: `Alternate Airport ${alt.code} (${alt.name}): ${origin} → ${alt.code} (${outboundDate}) + Return ${retF.origin} → ${origin} (${returnDate})`,
                        strategy: 'alternate-airport',
                        outboundFlight: outF,
                        returnFlight: retF,
                        destinationIata: alt.code,
                        alternateAirportMeta: alt,
                    });
                    if (ev) options.push(ev);
                }
            }

            // Hub split into alternate airport (e.g. XNA -> DEN Thu + DEN -> FLL Fri morning)
            for (const l1 of leg1Decorated) {
                for (const l2 of altHubLeg2Dec) {
                    const comp = buildCompositeSplitFlight(l1, l2);
                    if (!comp) continue;
                    for (const retF of candidateReturns) {
                        const ev = evaluateRoundTripOption({
                            id: `opt-${optIdx++}`,
                            label: `2-Ticket Split into ${alt.code} (${origin}→${primaryHub} + ${primaryHub}→${alt.code} ${nextDay}) + Return ${retF.origin} → ${origin} (${returnDate})`,
                            strategy: 'split-alternate-airport',
                            outboundFlight: comp,
                            returnFlight: retF,
                            destinationIata: alt.code,
                            alternateAirportMeta: alt,
                        });
                        if (ev) options.push(ev);
                    }
                }
            }
        });

        // 4. Extended Return Date (e.g. Thu, Nov 5) for much better destination hours & lower fare
        if (extRetDecorated.length > 0) {
            for (const outF of outDecorated) {
                for (const extRet of extRetDecorated) {
                    const ev = evaluateRoundTripOption({
                        id: `opt-${optIdx++}`,
                        label: `Extended Stay (${outboundDate} → ${extendedReturnDate}): ${origin} → ${destination} + Return ${extendedReturnDate}`,
                        strategy: 'extended-stay',
                        outboundFlight: outF,
                        returnFlight: extRet,
                        destinationIata: destination,
                    });
                    if (ev) options.push(ev);
                }
            }
            for (const l1 of leg1Decorated) {
                for (const l2 of leg2Decorated) {
                    const comp = buildCompositeSplitFlight(l1, l2);
                    if (!comp) continue;
                    for (const extRet of extRetDecorated) {
                        const ev = evaluateRoundTripOption({
                            id: `opt-${optIdx++}`,
                            label: `Extended Stay + 2-Ticket Split (${outboundDate} → ${extendedReturnDate})`,
                            strategy: 'extended-stay-split',
                            outboundFlight: comp,
                            returnFlight: extRet,
                            destinationIata: destination,
                        });
                        if (ev) options.push(ev);
                    }
                }
            }
        }

        // Sort options by optimizer score descending
        options.sort((a, b) => b.score - a.score);

        // Identify the primary single-ticket baseline so UI can highlight the exact comparison
        const primaryBaseline = options.find(o => o.strategy === 'single-ticket') || options[0] || null;

        res.json({
            origin,
            destination,
            originTimezone: getAirportTimezone(origin),
            destinationTimezone: getAirportTimezone(destination),
            hub: primaryHub,
            outboundDate,
            nextDay,
            returnDate,
            extendedReturnDate,
            blackoutCheck: {
                outbound: isGoWildBlackoutDate(outboundDate),
                nextDay: isGoWildBlackoutDate(nextDay),
                returnDate: isGoWildBlackoutDate(returnDate),
                extendedReturnDate: extendedReturnDate ? isGoWildBlackoutDate(extendedReturnDate) : null,
            },
            bookingWindows: {
                outboundLeg1: getGoWildBookingWindow(origin, outboundDate),
                outboundLeg2NextDay: getGoWildBookingWindow(primaryHub, nextDay),
                returnLeg: getGoWildBookingWindow(destination, returnDate),
                extendedReturnLeg: extendedReturnDate ? getGoWildBookingWindow(destination, extendedReturnDate) : null,
            },
            alternateAirports: getAlternateAirports(destination),
            primaryBaseline,
            rankedOptions: options,
            outboundFlights: outDecorated,
            hubSplitOutbound: {
                leg1Date: outboundDate,
                leg1Flights: leg1Decorated,
                leg2Date: nextDay,
                leg2Flights: leg2Decorated,
            },
            returnFlights: retDecorated,
            extendedReturnFlights: extRetDecorated,
        });
    } catch (err) {
        console.error('Round-trip optimizer failed:', err);
        res.status(500).json({ error: err.message || 'Round-trip lookup failed' });
    }
}

app.get('/api/roundtrip', handleRoundTripOptimizer);
app.get('/api/optimizer', handleRoundTripOptimizer);

// ────────────────────────────────────────────────────────
// Live GoWild! Route & Seat Watchlist Tracker
// ────────────────────────────────────────────────────────

app.get('/api/tracker', async (req, res) => {
    try {
        const force = parseBoolQuery(req.query.refresh || req.query.force, false);
        const items = force
            ? await liveTracker.refreshAll({ force: true })
            : await liveTracker.getHydratedWatchlist();
        res.json({
            watchlist: items,
            history: liveTracker.getHistory(null, 50),
            checkedAt: Date.now(),
        });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to load live tracker' });
    }
});

app.post('/api/tracker/refresh', async (req, res) => {
    try {
        const items = await liveTracker.refreshAll({ force: true });
        res.json({
            watchlist: items,
            history: liveTracker.getHistory(null, 50),
            checkedAt: Date.now(),
        });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to refresh live tracker' });
    }
});

app.post('/api/tracker', async (req, res) => {
    try {
        const { origin, destination, departDate, label, targetFlightNumber } = req.body || {};
        if (!origin || !destination || !departDate) {
            return res.status(400).json({ error: 'origin, destination, and departDate are required' });
        }
        const iso = normalizeIsoDate(departDate);
        if (!iso) return res.status(400).json({ error: 'departDate must be YYYY-MM-DD' });
        liveTracker.addWatchItem({
            origin: cleanIata(origin),
            destination: cleanIata(destination),
            departDate: iso,
            label: label || `${cleanIata(origin)} → ${cleanIata(destination)} (${iso})`,
            targetFlightNumber: targetFlightNumber || null,
        });
        const items = await liveTracker.getHydratedWatchlist();
        res.json({ ok: true, watchlist: items });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to add watch item' });
    }
});

app.delete('/api/tracker/:id', async (req, res) => {
    try {
        liveTracker.removeWatchItem(req.params.id);
        const items = await liveTracker.getHydratedWatchlist();
        res.json({ ok: true, watchlist: items });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to remove watch item' });
    }
});

app.get('/api/inbound', async (req, res) => {
    const destination = cleanIata(req.query.destination || req.query.origin);
    const isoDate = normalizeIsoDate(req.query.date);
    if (destination.length !== 3 || !isoDate) {
        return res.status(400).json({ error: 'destination (IATA) and date (YYYY-MM-DD) are required' });
    }
    const model = frontierRoutesModel();
    const nameOf = code => {
        const a = model.listAirports().find(x => x.code === code);
        return a ? a.city || a.name : code;
    };
    try {
        const result = await fetchInboundFromGowilderNet({
            destination,
            isoDate,
            maxWorkers: Math.max(1, Math.min(10, Number(req.query.max_workers) || 10)),
        });
        const originsList = [];
        for (const [origCode, flights] of Object.entries(result.origins || {})) {
            store.upsertScrape({
                origin: origCode,
                destination,
                departDate: isoDate,
                flights,
                status: flights.length ? 'ok' : 'noFlights',
            });
            originsList.push({
                origin: origCode,
                city: nameOf(origCode),
                flights,
            });
        }
        return res.json({
            destination,
            date: isoDate,
            totalOrigins: originsList.length,
            origins: originsList,
            summary: result.summary,
        });
    } catch (err) {
        // Fallback for Vercel serverless (where Python curl_cffi isn't installed):
        // scan candidate origins via the pure-Node Frontier HTTP cache
        try {
            const candidateOrigins = anywhereDestinations(destination).slice(0, 20);
            const originsList = [];
            const CONC = 3;
            for (let i = 0; i < candidateOrigins.length; i += CONC) {
                const slice = candidateOrigins.slice(i, i + CONC);
                await Promise.all(
                    slice.map(async origCode => {
                        try {
                            const r = await cache.getOrFetch({ origin: origCode, destination, isoDate });
                            if (r.flights && r.flights.length) {
                                originsList.push({
                                    origin: origCode,
                                    city: nameOf(origCode),
                                    flights: stripFareMeta(mapFlightFares(r.flights, false)),
                                });
                            }
                        } catch {
                            /* ignore single route error */
                        }
                    })
                );
            }
            return res.json({
                destination,
                date: isoDate,
                totalOrigins: originsList.length,
                origins: originsList,
                summary: { source: 'node-fallback' },
            });
        } catch (fallbackErr) {
            return res.status(500).json({ error: fallbackErr.message || 'Inbound search failed' });
        }
    }
});

app.get('/api/anywhere', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const isoDate = normalizeIsoDate(req.query.date);
    if (origin.length !== 3 || !isoDate) {
        return res.status(400).json({ error: 'origin (IATA) and date (YYYY-MM-DD) are required' });
    }
    const force = /^(1|true|yes)$/i.test(String(req.query.force || ''));
    const dests = anywhereDestinations(origin);
    if (!dests.length) return res.status(404).json({ error: `No Frontier routes known from ${origin}` });

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (event, data) => {
        if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    let closed = false;
    const ac = new AbortController();
    req.on('close', () => { closed = true; ac.abort(); });

    const model = frontierRoutesModel();
    const nameOf = code => {
        const a = model.listAirports().find(x => x.code === code);
        return a ? a.city || a.name : code;
    };

    const formatForAnywhere = list =>
        list.map(f => ({
            departureTime: f.departureTime,
            arrivalTime: f.arrivalTime,
            duration: f.duration,
            stops: f.stops ?? Math.max(0, (f.legs || []).length - 1),
            stopsText: f.stopsText,
            price: f.price ?? f.standardFare ?? f.goWildFare ?? null,
             isGoWild: !!f.isGoWild,
            standardFare: f.standardFare ?? f.price ?? null,
            discountDenFare: f.discountDenFare ?? null,
            goWildFare: f.goWildFare ?? null,
            goWildSeatsRemaining: f.goWildSeatsRemaining || 0,
            legs: f.legs || [],
        }));

    send('start', { origin, date: isoDate, total: dests.length });

    let done = 0;
    let found = 0;
    const emittedDests = new Set();

    // Use gowilder.net's 5-worker cloud SSE stream first so we never hit local Frontier IP rate limits
    const useCloudStream = !/^(0|false|no|off)$/i.test(String(process.env.GOWILDER_NET_STREAM || '1'));
    let cloudSucceeded = false;

    if (useCloudStream && !closed) {
        try {
            let totalFromStream = dests.length;
            await streamSearchFromGowilderNet({
                origin,
                isoDate,
                maxWorkers: 5,
                signal: ac.signal,
                onEvent: (event, data) => {
                    if (closed || !data) return;
                    if (event === 'start' && data.total_destinations) {
                        totalFromStream = data.total_destinations;
                    } else if (event === 'flights' && data.destination && Array.isArray(data.flights)) {
                        const destCode = cleanIata(data.destination);
                        const normFlights = data.flights
                            .map(raw => normalizeGowilderNetFlight(raw, origin, destCode))
                            .filter(Boolean);
                        if (normFlights.length && !emittedDests.has(destCode)) {
                            emittedDests.add(destCode);
                            found++;
                            store.upsertScrape({
                                origin,
                                destination: destCode,
                                departDate: isoDate,
                                flights: normFlights,
                                status: 'ok',
                            });
                            send('destination', {
                                destination: destCode,
                                city: nameOf(destCode),
                                source: 'gowilder.net',
                                flights: formatForAnywhere(normFlights),
                            });
                        }
                    } else if (event === 'progress') {
                        done = Number(data.completed) || done;
                        totalFromStream = Number(data.total) || totalFromStream;
                        send('progress', { completed: done, total: totalFromStream, found });
                    } else if (event === 'complete') {
                        done = Number(data.total_checked) || totalFromStream;
                        cloudSucceeded = true;
                    }
                },
            });
            // Mark checked destinations with 0 flights in SQLite cache so subsequent single lookups know it's empty
            if (cloudSucceeded) {
                for (const d of dests) {
                    if (!emittedDests.has(d)) {
                        store.upsertScrape({
                            origin,
                            destination: d,
                            departDate: isoDate,
                            flights: [],
                            status: 'noFlights',
                        });
                    }
                }
            }
        } catch (err) {
            console.warn('gowilder.net stream fallback to local worker:', err.message);
        }
    }

    if (!cloudSucceeded && !closed) {
        const queue = dests.filter(d => !emittedDests.has(d));
        const worker = async () => {
            while (queue.length && !closed) {
                const destination = queue.shift();
                for (;;) {
                    try {
                        const { flights, source } = await cache.getOrFetch({ origin, destination, isoDate, force });
                        const list = (flights || []).filter(f => !f.legs || !f.legs[0] || String(f.legs[0].departureDate).slice(0, 10) === isoDate);
                        if (list.length) {
                            found++;
                            emittedDests.add(destination);
                            send('destination', {
                                destination,
                                city: nameOf(destination),
                                source,
                                flights: formatForAnywhere(list),
                            });
                        }
                        break;
                    } catch (err) {
                        if (err.code === 'RATE_LIMITED' && !closed) {
                            const wait = Math.max(30, err.retryAfterSec || 60);
                            send('waiting', { seconds: wait, egress: proxyStatus() });
                            await new Promise(r => setTimeout(r, wait * 1000));
                            continue;
                        }
                        send('destination_error', { destination, error: err.message });
                        break;
                    }
                }
                done++;
                send('progress', { completed: done, total: dests.length, found });
            }
        };
        const workers = Math.max(1, Math.min(4, Number(process.env.ANYWHERE_WORKERS) || 2));
        await Promise.all(Array.from({ length: workers }, worker));
    }

    if (!closed) {
        let nearbyAlternatives = [];
        if (found === 0) {
            try {
                nearbyAlternatives = await findNearbyOperatingDates(origin, null, isoDate);
                if (nearbyAlternatives.length) {
                    send('nearby_dates', {
                        origin,
                        requestedDate: isoDate,
                        alternatives: nearbyAlternatives,
                    });
                }
            } catch {
                /* ignore */
            }
        }
        send('complete', { completed: done || dests.length, total: dests.length, found, nearbyAlternatives });
        res.end();
    }
});

app.get('/api/egress', (_req, res) => res.json({ egress: proxyStatus() }));

app.get('/api/routes', (req, res) => {
    const raw = req.query.origin || 'DEN';
    const origin = String(raw).trim().toUpperCase();

    try {
        const payload = frontierRoutesModel().getRoutesPayload(origin);
        if (!payload) {
            return res.status(404).json({
                error: `Frontier city-pair list does not include ${origin}. Pick another hub.`,
                code: origin,
            });
        }
        res.json(payload);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Failed to build route map payload' });
    }
});

// ────────────────────────────────────────────────────────
// Skiplag (Hidden-City) Finder
// ────────────────────────────────────────────────────────

function addDays(dateStr, days) {
    const d = new Date(dateStr + 'T12:00:00');
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
}

/**
 * GET /api/skiplag
 *   Finds hidden-city ticketing opportunities: flights to a further
 *   destination that connect through the user's actual target city.
 *
 *   Uses the frontierRoutes model to intelligently pick candidate
 *   destinations from the full Frontier network, then searches each
 *   via the SQLite-backed cache so repeated searches are instant.
 *
 *   Query: ?origin=DEN&destination=ATL&date=2026-06-01
 *   Optional: ?maxCandidates=30 (default 25)
 */
app.get('/api/skiplag', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const destination = cleanIata(req.query.destination);
    const date = req.query.date ? normalizeIsoDate(req.query.date) : null;

    if (origin.length !== 3 || destination.length !== 3) {
        return res.status(400).json({ error: 'origin and destination must be 3-letter IATA codes' });
    }
    if (!date) {
        return res.status(400).json({ error: 'date is required (YYYY-MM-DD)' });
    }
    if (origin === destination) {
        return res.status(400).json({ error: 'origin and destination cannot be the same airport' });
    }

    const maxCandidates = Math.max(5, Math.min(50, Number(req.query.maxCandidates) || 25));
    const goWild = parseBoolQuery(req.query.goWild || req.query.goWildOnly, false);

    try {
        // 1. Fetch direct flights to establish baseline price
        let directFlights = [];
        try {
            const directResult = await cache.getOrFetch({ origin, destination, isoDate: date });
            const frontierMapped = mapFlightFares(directResult.flights || [], goWild);
            directFlights.push(...frontierMapped);
        } catch (e) {
            console.error('Skiplag direct Frontier fetch failed:', e.message);
        }
        try {
            const multiDirectResult = await multiAirline.getOrFetch({ origin, destination, isoDate: date });
            directFlights.push(...(multiDirectResult.flights || []));
        } catch (e) {
            console.error('Skiplag direct multi-airline fetch failed:', e.message);
        }

        const cheapestDirect = directFlights.reduce(
            (min, f) => (Number(f.price) < min ? Number(f.price) : min),
            Infinity
        );

        // 2. Build candidate list from Frontier's actual route network
        let targetCities = [];
        try {
            const routePayload = frontierRoutesModel().getRoutesPayload(origin);
            if (routePayload && routePayload.outbound) {
                targetCities = routePayload.outbound
                    .map(a => a.code)
                    .filter(c => c !== origin && c !== destination);
            }
        } catch (e) {
            console.error('Skiplag route model failed:', e.message);
        }

        // Fallback if route model is empty
        if (!targetCities.length) {
            const fallback = ['DEN', 'MCO', 'LAS', 'ATL', 'MIA', 'DFW', 'PHX', 'PHL', 'TPA', 'MDW',
                'ORD', 'CLE', 'CLT', 'DTW', 'MSP', 'BOS', 'JFK', 'SFO', 'SEA', 'SAN'];
            targetCities = fallback.filter(c => c !== origin && c !== destination);
        }

        // Prioritize hubs (higher chance of connecting flights)
        const hubPriority = ['DEN', 'MCO', 'LAS', 'ATL', 'MIA', 'DFW', 'PHX', 'PHL', 'TPA', 'MDW', 'ORD'];
        targetCities.sort((a, b) => {
            const aHub = hubPriority.indexOf(a);
            const bHub = hubPriority.indexOf(b);
            if (aHub !== -1 && bHub === -1) return -1;
            if (aHub === -1 && bHub !== -1) return 1;
            if (aHub !== -1 && bHub !== -1) return aHub - bHub;
            return 0;
        });
        targetCities = targetCities.slice(0, maxCandidates);

        // 3. Search each candidate via cache (parallel, bounded)
        const CONCURRENCY = 4;
        const skiplagFlights = [];
        const searchResults = [];

        for (let batch = 0; batch < targetCities.length; batch += CONCURRENCY) {
            const slice = targetCities.slice(batch, batch + CONCURRENCY);
            const batchResults = await Promise.allSettled(
                slice.map(async (c) => {
                    const f9Promise = cache.getOrFetch({ origin, destination: c, isoDate: date })
                        .then(r => ({ city: c, flights: mapFlightFares(r.flights || [], goWild) }))
                        .catch(() => ({ city: c, flights: [] }));

                    const multiPromise = multiAirline.getOrFetch({ origin, destination: c, isoDate: date })
                        .then(r => ({ city: c, flights: r.flights || [] }))
                        .catch(() => ({ city: c, flights: [] }));

                    const [f9Res, multiRes] = await Promise.all([f9Promise, multiPromise]);
                    return {
                        city: c,
                        flights: [...(f9Res.flights || []), ...(multiRes.flights || [])]
                    };
                })
            );
            searchResults.push(...batchResults);
        }

        // 4. Find flights where the user's real destination is a layover
        for (const result of searchResults) {
            if (result.status !== 'fulfilled' || !result.value) continue;
            const { city: targetCity, flights } = result.value;

            for (const f of flights) {
                if (!f.legs || f.legs.length < 2) continue;

                const stopIndex = f.legs.findIndex(leg => leg.destination === destination);
                if (stopIndex !== -1 && stopIndex < f.legs.length - 1) {
                    const price = Number(f.price);
                    const isCheaper = cheapestDirect !== Infinity && price < cheapestDirect;
                    skiplagFlights.push({
                        ...f,
                        skiplagDestination: destination,
                        ticketedDestination: targetCity,
                        originalDestination: targetCity,
                        isCheaperThanDirect: isCheaper,
                        savings: isCheaper ? Math.round((cheapestDirect - price) * 100) / 100 : 0,
                        skiplagLegIndex: stopIndex,
                    });
                }
            }
        }

        skiplagFlights.sort((a, b) => {
            if (a.isCheaperThanDirect && !b.isCheaperThanDirect) return -1;
            if (!a.isCheaperThanDirect && b.isCheaperThanDirect) return 1;
            return Number(a.price) - Number(b.price);
        });

        res.json({
            directFlights: stripFareMeta(directFlights),
            skiplagFlights: stripFareMeta(skiplagFlights),
            cheapestDirect: cheapestDirect === Infinity ? null : cheapestDirect,
            citiesSearched: targetCities.length,
        });
    } catch (e) {
        console.error('Skiplag search failed:', e);
        res.status(500).json({ error: e.message || 'Skiplag search failed' });
    }
});

// ────────────────────────────────────────────────────────
// Stay the Night — Extended-Layover Discovery
// ────────────────────────────────────────────────────────

/**
 * GET /api/stay-the-night
 *   Discovers flights with extended layovers (6h+) in cities the user
 *   thinks are cool — turning an annoying connection into a mini-trip.
 *
 *   Also builds compound itineraries: separate tickets for leg 1 (today)
 *   and leg 2 (next day) through a cool stopover city.
 *
 *   Query: ?origin=DEN&destination=MIA&date=2026-06-01
 *   Optional: ?coolCities=LAS,ATL,SJU (default: popular spots)
 */
app.get('/api/stay-the-night', async (req, res) => {
    const origin = cleanIata(req.query.origin);
    const destination = cleanIata(req.query.destination);
    const date = req.query.date ? normalizeIsoDate(req.query.date) : null;
    const coolCitiesParam = String(req.query.coolCities || 'DEN,MCO,LAS,MIA,ATL,SJU,CUN,SAN,BNA,AUS');

    if (origin.length !== 3 || destination.length !== 3) {
        return res.status(400).json({ error: 'origin and destination must be 3-letter IATA codes' });
    }
    if (!date) {
        return res.status(400).json({ error: 'date is required (YYYY-MM-DD)' });
    }
    if (origin === destination) {
        return res.status(400).json({ error: 'origin and destination cannot be the same airport' });
    }

    try {
        const coolCities = coolCitiesParam
            .split(',')
            .map(c => c.trim().toUpperCase())
            .filter(c => c && c !== origin && c !== destination);

        const goWild = parseBoolQuery(req.query.goWild || req.query.goWildOnly, false);
        // 1. Fetch direct flights to find single-ticket stopovers
        let standardFlights = [];
        try {
            const result = await cache.getOrFetch({ origin, destination, isoDate: date });
            standardFlights = mapFlightFares(result.flights || [], goWild);
        } catch (e) {
            console.error('Stay-the-night standard fetch failed:', e.message);
        }

        // 2. Find single-ticket extended layovers in cool cities
        const singleTicketStopovers = [];
        for (const f of standardFlights) {
            if (f.stops > 0 && f.legs && f.legs.length > 1) {
                for (let i = 0; i < f.legs.length - 1; i++) {
                    const leg1 = f.legs[i];
                    const leg2 = f.legs[i + 1];
                    const layoverCity = leg1.destination;

                    if (coolCities.includes(layoverCity)) {
                        const depUtc = leg2.departureDateTimeUtc
                            ? new Date(leg2.departureDateTimeUtc)
                            : new Date(leg2.departureDateTime);
                        const arrUtc = leg1.arrivalDateTimeUtc
                            ? new Date(leg1.arrivalDateTimeUtc)
                            : new Date(leg1.arrivalDateTime);

                        const layoverMs = depUtc.getTime() - arrUtc.getTime();
                        const layoverHours = Math.max(0, layoverMs / (1000 * 60 * 60));

                        if (layoverHours >= 6) {
                            singleTicketStopovers.push({
                                type: 'single-ticket',
                                layoverCity,
                                layoverHours: Math.round(layoverHours * 10) / 10,
                                isOvernight: layoverHours >= 10,
                                flight: f,
                                leg1Summary: {
                                    from: leg1.origin,
                                    to: leg1.destination,
                                    depart: leg1.departureTime,
                                    arrive: leg1.arrivalTime,
                                    flightNumber: leg1.flightNumber,
                                },
                                leg2Summary: {
                                    from: leg2.origin,
                                    to: leg2.destination,
                                    depart: leg2.departureTime,
                                    arrive: leg2.arrivalTime,
                                    flightNumber: leg2.flightNumber,
                                },
                                totalPrice: f.price,
                            });
                        }
                    }
                }
            }
        }

        // 3. Build compound stopovers: separate tickets through cool cities
        const nextDate = addDays(date, 1);
        const compoundStopovers = [];
        const COMPOUND_CONCURRENCY = 3;

        for (let batch = 0; batch < coolCities.length; batch += COMPOUND_CONCURRENCY) {
            const slice = coolCities.slice(batch, batch + COMPOUND_CONCURRENCY);
            const leg1Promises = slice.map(city =>
                cache.getOrFetch({ origin, destination: city, isoDate: date })
                    .then(r => ({ city, flights: mapFlightFares(r.flights || [], goWild) }))
                    .catch(() => ({ city, flights: [] }))
            );
            const leg2Promises = slice.map(city =>
                cache.getOrFetch({ origin: city, destination, isoDate: nextDate })
                    .then(r => ({ city, flights: mapFlightFares(r.flights || [], goWild) }))
                    .catch(() => ({ city, flights: [] }))
            );

            const [leg1Results, leg2Results] = await Promise.all([
                Promise.all(leg1Promises),
                Promise.all(leg2Promises),
            ]);

            for (let i = 0; i < slice.length; i++) {
                const city = slice[i];
                const toCity = leg1Results[i].flights;
                const fromCity = leg2Results[i].flights;

                if (toCity.length && fromCity.length) {
                    const cheapestTo = toCity.reduce((min, f) =>
                        Number(f.price) < Number(min.price) ? f : min
                    );
                    const cheapestFrom = fromCity.reduce((min, f) =>
                        Number(f.price) < Number(min.price) ? f : min
                    );

                    compoundStopovers.push({
                        type: 'compound',
                        stopoverCity: city,
                        leg1: {
                            date,
                            price: Number(cheapestTo.price),
                            flight: cheapestTo,
                        },
                        leg2: {
                            date: nextDate,
                            price: Number(cheapestFrom.price),
                            flight: cheapestFrom,
                        },
                        totalPrice:
                            Math.round((Number(cheapestTo.price) + Number(cheapestFrom.price)) * 100) / 100,
                        allLeg1Options: toCity.length,
                        allLeg2Options: fromCity.length,
                    });
                }
            }
        }

        compoundStopovers.sort((a, b) => a.totalPrice - b.totalPrice);

        // Sort single-ticket by layover length (longest first — more time to explore)
        singleTicketStopovers.sort((a, b) => b.layoverHours - a.layoverHours);

        res.json({
            standardFlights: stripFareMeta(standardFlights),
            singleTicketStopovers: singleTicketStopovers.map(s => ({
                ...s,
                flight: stripFareMeta([s.flight])[0],
            })),
            compoundStopovers: compoundStopovers.map(s => ({
                ...s,
                leg1: { ...s.leg1, flight: stripFareMeta([s.leg1.flight])[0] },
                leg2: { ...s.leg2, flight: stripFareMeta([s.leg2.flight])[0] },
            })),
            coolCitiesSearched: coolCities,
        });
    } catch (e) {
        console.error('Stay-the-night search failed:', e);
        res.status(500).json({ error: e.message || 'Stay-the-night search failed' });
    }
});

/** Anything that fell through every route above: styled 404 for pages, JSON for API paths. */
app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'not_found' });
    }
    res.status(404).sendFile(path.join(staticRoot, '404.html'));
});

module.exports = app;

function startLocalServer() {
    const server = app.listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`);
        console.log(`GoWild SQLite store: ${store.dbPath}`);
        console.log(
            `GoWild cache mode: on-demand (TTL=${Math.round(cache.ttlMs / 60000)}min, empty-TTL=${Math.round(
                cache.emptyTtlMs / 60000
            )}min). Searches fill the library automatically.`
        );
        if (process.env.LETSFG_DISABLED === '1') {
            console.log('LetsFG multi-airline: disabled (LETSFG_DISABLED=1)');
        }
        if (gowildCrawlerEnabled) {
            const cfg = crawler.getStatus().config;
            console.log(
                `GoWild background crawler ENABLED (origins=${cfg.origins.join(',')}, window=${cfg.dateWindowDays}d, delay=${cfg.requestDelayMs}ms, refresh=${Math.round(
                    cfg.refreshIntervalMs / 60000
                )}min)`
            );
            crawler.start();
        }
    });

    async function shutdown() {
        try { await crawler.stop(); } catch { /* ignore */ }
        try { store.close(); } catch { /* ignore */ }
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 4000).unref();
    }

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

/* Vercel loads server.js as a serverless handler; locally we bind a port. */
if (!process.env.VERCEL) {
    startLocalServer();
}
