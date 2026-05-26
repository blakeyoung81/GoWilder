'use strict';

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

function cleanIata(raw) {
    return String(raw || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
}

/**
 * Parse an `?airlines=AA,DL,UA` style query param into a Set of normalized
 * IATA codes. Returns null when the caller didn't supply a filter.
 */
function parseAirlinesParam(raw) {
    if (raw == null || raw === '') return null;
    const codes = String(raw)
        .split(',')
        .map(s => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3))
        .filter(Boolean);
    return codes.length ? new Set(codes) : null;
}

module.exports = {
    normalizeIsoDate,
    cleanIata,
    parseAirlinesParam,
};
