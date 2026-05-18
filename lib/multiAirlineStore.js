'use strict';

/**
 * SQLite cache for cross-airline (LetsFG-sourced) flight scrapes.
 *
 * Kept in its own table set so the Frontier-specific schema (GoWild fares,
 * den-discount fares, seat counts) stays clean and the multi-airline data
 * doesn't have to pretend to be Frontier rows. The shapes are similar enough
 * that the UI renders both with the same flight-card code path; storage is
 * the only thing that differs.
 *
 * Tables:
 *   - `multi_routes`  : (origin, destination, depart_date) + last-scrape meta
 *   - `multi_flights` : one row per surfaced itinerary, with `carrier` and
 *                       enough leg detail (legs_json) to draw the card
 */

function attachMultiAirlineStore(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS multi_routes (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            origin          TEXT    NOT NULL,
            destination     TEXT    NOT NULL,
            depart_date     TEXT    NOT NULL,
            enqueued_at     INTEGER NOT NULL,
            last_scraped_at INTEGER,
            last_status     TEXT,
            last_error      TEXT,
            last_elapsed_ms INTEGER,
            UNIQUE (origin, destination, depart_date)
        );

        CREATE INDEX IF NOT EXISTS idx_multi_routes_last_scraped_at
            ON multi_routes (last_scraped_at);

        CREATE TABLE IF NOT EXISTS multi_flights (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            route_id            INTEGER NOT NULL REFERENCES multi_routes(id) ON DELETE CASCADE,
            origin              TEXT    NOT NULL,
            destination         TEXT    NOT NULL,
            depart_date         TEXT    NOT NULL,
            departure_datetime  TEXT,
            arrival_datetime    TEXT,
            departure_time_text TEXT,
            arrival_time_text   TEXT,
            duration_text       TEXT,
            duration_seconds    INTEGER NOT NULL DEFAULT 0,
            stops               INTEGER NOT NULL DEFAULT 0,
            stops_text          TEXT,
            carrier             TEXT    NOT NULL,
            airline_name        TEXT,
            flight_number       TEXT,
            flight_numbers_json TEXT,
            legs_json           TEXT,
            price               REAL    NOT NULL,
            price_raw           REAL,
            currency_raw        TEXT,
            booking_url         TEXT,
            source              TEXT,
            source_tier         TEXT,
            offer_id            TEXT,
            is_next_day_arrival INTEGER NOT NULL DEFAULT 0,
            scraped_at          INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_multi_flights_lookup
            ON multi_flights (origin, destination, depart_date);
        CREATE INDEX IF NOT EXISTS idx_multi_flights_carrier
            ON multi_flights (carrier, depart_date);
    `);

    const stmts = {
        upsertRoute: db.prepare(`
            INSERT INTO multi_routes (origin, destination, depart_date, enqueued_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT (origin, destination, depart_date) DO NOTHING
        `),
        getRoute: db.prepare(`
            SELECT * FROM multi_routes WHERE origin = ? AND destination = ? AND depart_date = ?
        `),
        getMeta: db.prepare(`
            SELECT id, origin, destination, depart_date,
                   last_scraped_at, last_status, last_error, last_elapsed_ms
            FROM multi_routes WHERE origin = ? AND destination = ? AND depart_date = ?
        `),
        deleteFlights: db.prepare(`DELETE FROM multi_flights WHERE route_id = ?`),
        insertFlight: db.prepare(`
            INSERT INTO multi_flights (
                route_id, origin, destination, depart_date,
                departure_datetime, arrival_datetime,
                departure_time_text, arrival_time_text,
                duration_text, duration_seconds,
                stops, stops_text,
                carrier, airline_name, flight_number, flight_numbers_json, legs_json,
                price, price_raw, currency_raw,
                booking_url, source, source_tier, offer_id,
                is_next_day_arrival, scraped_at
            ) VALUES (
                @route_id, @origin, @destination, @depart_date,
                @departure_datetime, @arrival_datetime,
                @departure_time_text, @arrival_time_text,
                @duration_text, @duration_seconds,
                @stops, @stops_text,
                @carrier, @airline_name, @flight_number, @flight_numbers_json, @legs_json,
                @price, @price_raw, @currency_raw,
                @booking_url, @source, @source_tier, @offer_id,
                @is_next_day_arrival, @scraped_at
            )
        `),
        markScraped: db.prepare(`
            UPDATE multi_routes
            SET last_scraped_at = ?, last_status = ?, last_error = ?, last_elapsed_ms = ?
            WHERE id = ?
        `),
        listFlights: db.prepare(`
            SELECT * FROM multi_flights
            WHERE origin = ? AND destination = ? AND depart_date = ?
            ORDER BY price ASC, departure_datetime ASC
        `),
        countFlights: db.prepare(`SELECT COUNT(*) AS n FROM multi_flights`),
    };

    function rowToFlight(r) {
        let legs = [];
        try { legs = JSON.parse(r.legs_json || '[]'); } catch { legs = []; }
        let flightNumbers = [];
        try { flightNumbers = JSON.parse(r.flight_numbers_json || '[]'); } catch { flightNumbers = []; }
        return {
            origin: r.origin,
            destination: r.destination,
            departDate: r.depart_date,
            isGoWild: false,
            goWildBookable: false,
            price: Number(r.price),
            priceRaw: r.price_raw,
            currencyRaw: r.currency_raw,
            standardFare: Number(r.price),
            discountDenFare: null,
            goWildFare: null,
            duration: r.duration_text || '',
            durationSeconds: r.duration_seconds || 0,
            stops: r.stops,
            stopsText: r.stops_text || '',
            departureDateTime: r.departure_datetime,
            arrivalDateTime: r.arrival_datetime,
            departureTime: r.departure_time_text || '',
            arrivalTime: r.arrival_time_text || '',
            carrier: r.carrier,
            airline: r.airline_name || r.carrier,
            flightNumber: r.flight_number || '',
            flightNumbers,
            legs,
            isNextDayArrival: !!r.is_next_day_arrival,
            goWildSeatsRemaining: null,
            standardSeatsRemaining: null,
            bookingUrl: r.booking_url || null,
            source: r.source || 'letsfg',
            sourceTier: r.source_tier || null,
            offerId: r.offer_id || null,
            provider: 'letsfg',
            scrapedAt: r.scraped_at,
        };
    }

    function upsertRoute(origin, destination, departDate) {
        stmts.upsertRoute.run(origin, destination, departDate, Date.now());
        return stmts.getRoute.get(origin, destination, departDate);
    }

    const upsertScrapeTxn = db.transaction((route, flights, status, error, elapsedMs) => {
        stmts.deleteFlights.run(route.id);
        const now = Date.now();
        for (const f of flights) {
            stmts.insertFlight.run({
                route_id: route.id,
                origin: route.origin,
                destination: route.destination,
                depart_date: route.depart_date,
                departure_datetime: f.departureDateTime || null,
                arrival_datetime: f.arrivalDateTime || null,
                departure_time_text: f.departureTime || null,
                arrival_time_text: f.arrivalTime || null,
                duration_text: f.duration || null,
                duration_seconds: Number(f.durationSeconds) || 0,
                stops: Number.isFinite(f.stops) ? f.stops : 0,
                stops_text: f.stopsText || null,
                carrier: f.carrier || 'UNK',
                airline_name: f.airline || null,
                flight_number: f.flightNumber || '',
                flight_numbers_json: JSON.stringify(f.flightNumbers || []),
                legs_json: JSON.stringify(f.legs || []),
                price: Number(f.price) || 0,
                price_raw: Number.isFinite(f.priceRaw) ? Number(f.priceRaw) : null,
                currency_raw: f.currencyRaw || null,
                booking_url: f.bookingUrl || null,
                source: f.source || 'letsfg',
                source_tier: f.sourceTier || null,
                offer_id: f.offerId || null,
                is_next_day_arrival: f.isNextDayArrival ? 1 : 0,
                scraped_at: now,
            });
        }
        stmts.markScraped.run(now, status, error || null, Number(elapsedMs) || null, route.id);
    });

    function upsertScrape({ origin, destination, departDate, flights, status, error, elapsedMs }) {
        const route = upsertRoute(origin, destination, departDate);
        upsertScrapeTxn(route, flights || [], status || 'ok', error || null, elapsedMs);
        return route;
    }

    function listFlights(origin, destination, departDate) {
        return stmts.listFlights.all(origin, destination, departDate).map(rowToFlight);
    }

    function getMeta(origin, destination, departDate) {
        const row = stmts.getMeta.get(origin, destination, departDate);
        if (!row) return null;
        return {
            id: row.id,
            origin: row.origin,
            destination: row.destination,
            departDate: row.depart_date,
            lastScrapedAt: row.last_scraped_at,
            lastStatus: row.last_status,
            lastError: row.last_error,
            lastElapsedMs: row.last_elapsed_ms,
        };
    }

    function getStats() {
        return { multiFlightTotal: stmts.countFlights.get().n };
    }

    return { upsertScrape, listFlights, getMeta, getStats };
}

module.exports = { attachMultiAirlineStore };
