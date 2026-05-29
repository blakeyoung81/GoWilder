'use strict';

/**
 * SQLite-backed cache of Frontier GoWild! fare scrapes.
 *
 * Two tables:
 *   - `routes`   : the (origin, destination, date) tuples the crawler should sweep
 *                  plus bookkeeping (`last_scraped_at`, `last_status`).
 *   - `flights`  : one row per Frontier itinerary returned for a given scrape;
 *                  every column needed to surface "real flights and costs" in
 *                  the UI without re-hitting Frontier.
 *
 * Single-writer / many-reader model: every write happens through `upsertScrape`
 * inside a transaction. Reads are plain SELECTs.
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { attachMultiAirlineStore } = require('./multiAirlineStore');

function resolveDbPath(opts = {}) {
    const envPath = process.env.GOWILD_DB_PATH;
    if (opts.dbPath) return opts.dbPath;
    if (envPath) return envPath;
    if (process.env.VERCEL) {
        return '/tmp/gowild.sqlite';
    }
    return path.join(__dirname, '..', 'data', 'gowild.sqlite');
}

function ensureParentDir(file) {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function openStore(opts = {}) {
    const dbPath = resolveDbPath(opts);
    ensureParentDir(dbPath);

    if (process.env.VERCEL && dbPath === '/tmp/gowild.sqlite') {
        const seedPath = path.join(__dirname, '..', 'data', 'gowild.sqlite');
        if (!fs.existsSync(dbPath)) {
            try {
                if (fs.existsSync(seedPath)) {
                    fs.copyFileSync(seedPath, dbPath);
                    console.log('Successfully seeded database to /tmp/gowild.sqlite');
                } else {
                    console.warn('Seed database not found at', seedPath);
                }
            } catch (err) {
                console.error('Failed to seed database:', err.message);
            }
        }
    }

    const db = new Database(dbPath);
    // Vercel serverless /tmp folder does not fully support WAL mode journal file handling in all serverless concurrency cases.
    // Use TRUNCATE or DELETE mode journal on Vercel, WAL mode locally.
    if (process.env.VERCEL) {
        db.pragma('journal_mode = TRUNCATE');
    } else {
        db.pragma('journal_mode = WAL');
    }
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');

    db.exec(`
        CREATE TABLE IF NOT EXISTS routes (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            origin          TEXT    NOT NULL,
            destination     TEXT    NOT NULL,
            depart_date     TEXT    NOT NULL,
            enqueued_at     INTEGER NOT NULL,
            last_scraped_at INTEGER,
            last_status     TEXT,
            last_error      TEXT,
            UNIQUE (origin, destination, depart_date)
        );

        CREATE INDEX IF NOT EXISTS idx_routes_last_scraped_at
            ON routes (last_scraped_at);
        CREATE INDEX IF NOT EXISTS idx_routes_depart_date
            ON routes (depart_date);

        CREATE TABLE IF NOT EXISTS flights (
            id                       INTEGER PRIMARY KEY AUTOINCREMENT,
            route_id                 INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
            origin                   TEXT    NOT NULL,
            destination              TEXT    NOT NULL,
            depart_date              TEXT    NOT NULL,
            departure_datetime       TEXT,
            arrival_datetime         TEXT,
            departure_datetime_utc   TEXT,
            arrival_datetime_utc     TEXT,
            departure_time_text      TEXT,
            arrival_time_text        TEXT,
            duration_text            TEXT,
            stops                    INTEGER NOT NULL DEFAULT 0,
            stops_text               TEXT,
            carrier                  TEXT,
            flight_number            TEXT,
            flight_numbers_json      TEXT,
            legs_json                TEXT,
            price                    REAL    NOT NULL,
            is_gowild                INTEGER NOT NULL DEFAULT 0,
            gowild_bookable          INTEGER NOT NULL DEFAULT 0,
            standard_fare            REAL,
            discount_den_fare        REAL,
            gowild_fare              REAL,
            gowild_seats_remaining   INTEGER,
            standard_seats_remaining INTEGER,
            is_next_day_arrival      INTEGER NOT NULL DEFAULT 0,
            scraped_at               INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_flights_lookup
            ON flights (origin, destination, depart_date);
        CREATE INDEX IF NOT EXISTS idx_flights_gowild_price
            ON flights (gowild_bookable, price);
        CREATE INDEX IF NOT EXISTS idx_flights_depart_date
            ON flights (depart_date);
    `);

    const statements = {
        upsertRoute: db.prepare(`
            INSERT INTO routes (origin, destination, depart_date, enqueued_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT (origin, destination, depart_date) DO NOTHING
        `),
        getRoute: db.prepare(`
            SELECT * FROM routes WHERE origin = ? AND destination = ? AND depart_date = ?
        `),
        getRouteMeta: db.prepare(`
            SELECT id, origin, destination, depart_date, last_scraped_at, last_status, last_error
            FROM routes WHERE origin = ? AND destination = ? AND depart_date = ?
        `),
        deleteFlightsForRoute: db.prepare(`DELETE FROM flights WHERE route_id = ?`),
        insertFlight: db.prepare(`
            INSERT INTO flights (
                route_id, origin, destination, depart_date,
                departure_datetime, arrival_datetime,
                departure_datetime_utc, arrival_datetime_utc,
                departure_time_text, arrival_time_text,
                duration_text, stops, stops_text,
                carrier, flight_number, flight_numbers_json, legs_json,
                price, is_gowild, gowild_bookable,
                standard_fare, discount_den_fare, gowild_fare,
                gowild_seats_remaining, standard_seats_remaining,
                is_next_day_arrival, scraped_at
            ) VALUES (
                @route_id, @origin, @destination, @depart_date,
                @departure_datetime, @arrival_datetime,
                @departure_datetime_utc, @arrival_datetime_utc,
                @departure_time_text, @arrival_time_text,
                @duration_text, @stops, @stops_text,
                @carrier, @flight_number, @flight_numbers_json, @legs_json,
                @price, @is_gowild, @gowild_bookable,
                @standard_fare, @discount_den_fare, @gowild_fare,
                @gowild_seats_remaining, @standard_seats_remaining,
                @is_next_day_arrival, @scraped_at
            )
        `),
        markRouteScraped: db.prepare(`
            UPDATE routes
            SET last_scraped_at = ?, last_status = ?, last_error = ?
            WHERE id = ?
        `),
        countFlights: db.prepare(`SELECT COUNT(*) AS n FROM flights`),
        countRoutes: db.prepare(`SELECT COUNT(*) AS n FROM routes`),
        countGoWild: db.prepare(`SELECT COUNT(*) AS n FROM flights WHERE gowild_bookable = 1`),
        countStaleRoutes: db.prepare(`
            SELECT COUNT(*) AS n FROM routes
            WHERE last_scraped_at IS NULL OR last_scraped_at < ?
        `),
        listFlightsForRoute: db.prepare(`
            SELECT * FROM flights
            WHERE origin = ? AND destination = ? AND depart_date = ?
            ORDER BY price ASC, departure_datetime ASC
        `),
    };

    function upsertRoute(origin, destination, departDate) {
        statements.upsertRoute.run(origin, destination, departDate, Date.now());
        return statements.getRoute.get(origin, destination, departDate);
    }

    const upsertScrapeTxn = db.transaction((route, flights, status, error) => {
        statements.deleteFlightsForRoute.run(route.id);
        const now = Date.now();
        for (const f of flights) {
            statements.insertFlight.run({
                route_id: route.id,
                origin: route.origin,
                destination: route.destination,
                depart_date: route.depart_date,
                departure_datetime: f.departureDateTime || null,
                arrival_datetime: f.arrivalDateTime || null,
                departure_datetime_utc: f.departureDateTimeUtc || null,
                arrival_datetime_utc: f.arrivalDateTimeUtc || null,
                departure_time_text: f.departureTime || null,
                arrival_time_text: f.arrivalTime || null,
                duration_text: f.duration || null,
                stops: Number.isFinite(f.stops) ? f.stops : 0,
                stops_text: f.stopsText || null,
                carrier: f.carrier || 'F9',
                flight_number: f.flightNumber || '',
                flight_numbers_json: JSON.stringify(f.flightNumbers || []),
                legs_json: JSON.stringify(f.legs || []),
                price: Number(f.price) || 0,
                is_gowild: f.isGoWild ? 1 : 0,
                gowild_bookable: (f.goWildBookable ?? f.isGoWild) ? 1 : 0,
                standard_fare: f.standardFare ?? null,
                discount_den_fare: f.discountDenFare ?? null,
                gowild_fare: f.goWildFare ?? null,
                gowild_seats_remaining: f.goWildSeatsRemaining ?? null,
                standard_seats_remaining: f.standardSeatsRemaining ?? null,
                is_next_day_arrival: f.isNextDayArrival ? 1 : 0,
                scraped_at: now,
            });
        }
        statements.markRouteScraped.run(now, status, error || null, route.id);
    });

    /**
     * Replace the cached flight set for a route in one transaction.
     * `status` is a short tag (`ok`, `empty`, `error`) the worker fills in.
     */
    function upsertScrape({ origin, destination, departDate, flights, status, error }) {
        const route = upsertRoute(origin, destination, departDate);
        upsertScrapeTxn(route, flights || [], status || 'ok', error || null);
    }

    function listFlights(origin, destination, departDate) {
        return statements.listFlightsForRoute.all(origin, destination, departDate).map(rowToFlight);
    }

    /**
     * Returns `null` when the route has never been scraped, otherwise the
     * bookkeeping row from the `routes` table. Lets the on-demand cache
     * distinguish "miss — go fetch" from "hit, just empty".
     */
    function getRouteMeta(origin, destination, departDate) {
        const o = String(origin || '').toUpperCase();
        const d = String(destination || '').toUpperCase();
        const row = statements.getRouteMeta.get(o, d, departDate);
        if (!row) return null;
        return {
            id: row.id,
            origin: row.origin,
            destination: row.destination,
            departDate: row.depart_date,
            lastScrapedAt: row.last_scraped_at,
            lastStatus: row.last_status,
            lastError: row.last_error,
        };
    }

    /**
     * Generic search across the cached corpus. All filters optional; results are
     * sorted by price asc by default. The intent is "show me cheap GoWild seats
     * matching these constraints" — not "give me everything".
     */
    function searchFlights(filters = {}) {
        const where = [];
        const params = [];

        if (filters.gowildOnly !== false) where.push('gowild_bookable = 1');
        if (filters.origin) {
            where.push('origin = ?');
            params.push(String(filters.origin).toUpperCase());
        }
        if (filters.destination) {
            where.push('destination = ?');
            params.push(String(filters.destination).toUpperCase());
        }
        if (filters.minDate) {
            where.push('depart_date >= ?');
            params.push(filters.minDate);
        }
        if (filters.maxDate) {
            where.push('depart_date <= ?');
            params.push(filters.maxDate);
        }
        if (Number.isFinite(filters.maxPrice)) {
            where.push('price <= ?');
            params.push(Number(filters.maxPrice));
        }
        if (Number.isFinite(filters.minPrice)) {
            where.push('price >= ?');
            params.push(Number(filters.minPrice));
        }
        if (filters.nonstopOnly) where.push('stops = 0');

        const orderBy = filters.sort === 'date'
            ? 'depart_date ASC, price ASC'
            : filters.sort === 'recent'
            ? 'scraped_at DESC, price ASC'
            : 'price ASC, depart_date ASC';

        const limit = Math.min(Math.max(Number(filters.limit) || 200, 1), 2000);
        const offset = Math.max(Number(filters.offset) || 0, 0);

        const sql = `
            SELECT * FROM flights
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY ${orderBy}
            LIMIT ? OFFSET ?
        `;
        const rows = db.prepare(sql).all(...params, limit, offset);
        return rows.map(rowToFlight);
    }

    function getStats() {
        const flightTotal = statements.countFlights.get().n;
        const goWildTotal = statements.countGoWild.get().n;
        const routeTotal = statements.countRoutes.get().n;
        return { flightTotal, goWildTotal, routeTotal };
    }

    function countStaleRoutes(maxAgeMs) {
        const cutoff = Date.now() - maxAgeMs;
        return statements.countStaleRoutes.get(cutoff).n;
    }

    /**
     * Pull the next batch of (route, date) tuples the crawler should refresh.
     * Picks routes that have never been scraped first, then the stalest.
     */
    function nextRoutesDue(limit, maxAgeMs) {
        const cutoff = Date.now() - maxAgeMs;
        const sql = `
            SELECT id, origin, destination, depart_date, last_scraped_at
            FROM routes
            WHERE depart_date >= date('now', 'localtime')
              AND (last_scraped_at IS NULL OR last_scraped_at < ?)
            ORDER BY
                CASE WHEN last_scraped_at IS NULL THEN 0 ELSE 1 END,
                last_scraped_at ASC,
                depart_date ASC
            LIMIT ?
        `;
        return db.prepare(sql).all(cutoff, Math.max(1, Math.min(limit, 500)));
    }

    function close() {
        db.close();
    }

    function rowToFlight(r) {
        let legs = [];
        try { legs = JSON.parse(r.legs_json || '[]'); } catch { legs = []; }
        let flightNumbers = [];
        try { flightNumbers = JSON.parse(r.flight_numbers_json || '[]'); } catch { flightNumbers = []; }

        return {
            origin: r.origin,
            destination: r.destination,
            departDate: r.depart_date,
            isGoWild: !!r.is_gowild,
            goWildBookable: !!r.gowild_bookable,
            price: Number(r.price),
            standardFare: r.standard_fare,
            discountDenFare: r.discount_den_fare,
            goWildFare: r.gowild_fare,
            duration: r.duration_text || '',
            stops: r.stops,
            stopsText: r.stops_text || '',
            departureDateTime: r.departure_datetime,
            arrivalDateTime: r.arrival_datetime,
            departureDateTimeUtc: r.departure_datetime_utc,
            arrivalDateTimeUtc: r.arrival_datetime_utc,
            departureTime: r.departure_time_text || '',
            arrivalTime: r.arrival_time_text || '',
            carrier: r.carrier || 'F9',
            flightNumber: r.flight_number || '',
            flightNumbers,
            legs,
            isNextDayArrival: !!r.is_next_day_arrival,
            goWildSeatsRemaining: r.gowild_seats_remaining,
            standardSeatsRemaining: r.standard_seats_remaining,
            scrapedAt: r.scraped_at,
            airline: 'Frontier',
        };
    }

    function enqueueRoutes(pairs) {
        const txn = db.transaction(rows => {
            for (const row of rows) {
                statements.upsertRoute.run(row.origin, row.destination, row.departDate, Date.now());
            }
        });
        txn(pairs);
    }

    const multi = attachMultiAirlineStore(db);

    return {
        db,
        dbPath,
        upsertScrape,
        listFlights,
        getRouteMeta,
        searchFlights,
        getStats,
        countStaleRoutes,
        nextRoutesDue,
        enqueueRoutes,
        close,
        multi,
    };
}

module.exports = { openStore };
