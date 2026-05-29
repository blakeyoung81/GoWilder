'use strict';

const { normalizeAirlineCode } = require('./letsfgClient');
const { normalizeIsoDate, cleanIata, parseAirlinesParam } = require('./routeUtils');

/**
 * Register LetsFG-backed multi-airline routes on an Express app.
 * Used by the main server (local) and the dedicated LetsFG worker (cloud).
 */
function registerCompareAirlinesRoutes(app, { multiAirline, maxDays = 60 }) {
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
        const allowedCarriers = parseAirlinesParam(req.query.airlines);
        const filterFlights = arr => {
            if (!allowedCarriers) return arr;
            return arr.filter(f => {
                const code = String(f.airlineCode || normalizeAirlineCode(f.airline) || '').toUpperCase();
                return allowedCarriers.has(code);
            });
        };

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
        if (dates.length > maxDays) {
            return res.status(400).json({ error: `range too long; max ${maxDays} days` });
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
}

module.exports = { registerCompareAirlinesRoutes };
