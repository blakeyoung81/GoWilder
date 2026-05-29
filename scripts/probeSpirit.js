'use strict';

/**
 * Recon v2: load Spirit's homepage, programmatically fill the flight-search
 * widget, click search, and dump every XHR that fires. Goal is to identify
 * the real flight-availability endpoint + its request/response shape so we
 * can call it directly from a worker.
 *
 * Usage: node scripts/probeSpirit.js DEN LAS 06/07/2026
 */

const { chromium } = require('playwright');

function defaultDate() {
    const d = new Date(); d.setDate(d.getDate() + 21);
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

async function main() {
    const origin = (process.argv[2] || 'DEN').toUpperCase();
    const dest = (process.argv[3] || 'LAS').toUpperCase();
    const date = process.argv[4] || defaultDate();
    const HEADED = process.env.HEADED === '1';

    const browser = await chromium.launch({
        headless: !HEADED,
        args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
    });
    const ctx = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
        viewport: { width: 1440, height: 900 },
        locale: 'en-US',
        timezoneId: 'America/Denver',
    });
    await ctx.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
        window.chrome = { runtime: {} };
    });

    const page = await ctx.newPage();
    const seen = new Map();
    const interesting = [];
    const reqs = new Map();

    page.on('request', req => {
        const u = req.url();
        if (/(availability|journey|flight|fare|booking|search|trip|station)/i.test(u) && !/content\.spirit\.com|quiq/i.test(u) && !/\.(js|css|png|jpg|svg|woff)/i.test(u)) {
            seen.set(u, (seen.get(u) || 0) + 1);
            reqs.set(u, { method: req.method(), postData: req.postData(), headers: req.headers() });
        }
    });
    page.on('response', async resp => {
        const u = resp.url();
        const ct = resp.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        if (!/(availability|journey|flight|fare|booking|search|trip|station)/i.test(u)) return;
        if (/content\.spirit\.com|quiq/i.test(u)) return;
        try {
            const body = await resp.text();
            interesting.push({ url: u, status: resp.status(), method: resp.request().method(), len: body.length, hasJourneys: /journey|flightItin|priceModels|fare|trip/i.test(body), preview: body.slice(0, 1200), reqInfo: reqs.get(u) });
        } catch {}
    });

    console.log('Loading https://www.spirit.com/');
    await page.goto('https://www.spirit.com/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(4_000);

    /* Save initial HTML for selector inspection */
    require('fs').writeFileSync('/tmp/spirit-home.html', await page.content());
    console.log('homepage rendered, saved to /tmp/spirit-home.html');

    /* Dump structure of the search widget so we can target it */
    const widget = await page.evaluate(() => {
        function describe(el) { if (!el) return null; return { tag: el.tagName, id: el.id, cls: el.className, type: el.type, placeholder: el.placeholder, ariaLabel: el.getAttribute('aria-label'), name: el.name }; }
        const inputs = [...document.querySelectorAll('input, button[type="submit"], button[aria-label*="search" i], button[aria-label*="flight" i]')].slice(0, 30);
        return inputs.map(describe);
    });
    console.log('\nVisible input/button shape on homepage:');
    widget.forEach((w, i) => console.log(' ', i, JSON.stringify(w)));

    /* Try clicking the "One Way" toggle if exists, then fill from/to/date */
    try {
        await page.locator('text=/one\\s*way/i').first().click({ timeout: 3000 });
        console.log('clicked One Way');
    } catch {}

    /* Spirit "From" input is typically an autocomplete typeahead */
    try {
        const fromField = page.locator('input[id*="from" i], input[name*="from" i], input[aria-label*="From" i], input[aria-label*="Origin" i]').first();
        await fromField.click({ timeout: 5000 });
        await page.keyboard.type(origin, { delay: 80 });
        await page.waitForTimeout(800);
        await page.keyboard.press('Enter');
        console.log('filled From:', origin);
    } catch (e) { console.log('FROM fill failed:', e.message); }

    try {
        const toField = page.locator('input[id*="to" i], input[name*="to" i], input[aria-label*="To" i], input[aria-label*="Destination" i]').first();
        await toField.click({ timeout: 5000 });
        await page.keyboard.type(dest, { delay: 80 });
        await page.waitForTimeout(800);
        await page.keyboard.press('Enter');
        console.log('filled To:', dest);
    } catch (e) { console.log('TO fill failed:', e.message); }

    try {
        const dateField = page.locator('input[id*="depart" i], input[aria-label*="depart" i], input[placeholder*="depart" i]').first();
        await dateField.click({ timeout: 5000 });
        await page.keyboard.type(date, { delay: 60 });
        await page.keyboard.press('Escape');
        console.log('filled date:', date);
    } catch (e) { console.log('DATE fill failed:', e.message); }

    /* Click search */
    try {
        const searchBtn = page.locator('button:has-text("Search"), button:has-text("Find Flights"), button[aria-label*="search" i]').first();
        await searchBtn.click({ timeout: 5000 });
        console.log('clicked Search');
    } catch (e) { console.log('SEARCH click failed:', e.message); }

    console.log('waiting up to 40s for flight-search XHR…');
    await page.waitForTimeout(40_000);

    console.log('\n=== flight-ish requests captured ===');
    [...seen.entries()].forEach(([u, n]) => console.log(`  ${n}x  ${u.slice(0, 200)}`));

    console.log('\n=== flight-ish JSON responses ===');
    for (const r of interesting) {
        console.log(`\n[${r.method} ${r.status}] ${r.url.slice(0, 200)}`);
        console.log(`  len: ${r.len}, journey-ish: ${r.hasJourneys}`);
        if (r.reqInfo?.postData) console.log(`  postData: ${String(r.reqInfo.postData).slice(0, 400)}`);
        if (r.reqInfo?.headers) {
            const interesting_h = Object.entries(r.reqInfo.headers).filter(([k]) => /auth|token|conv|x-|key|api/i.test(k));
            if (interesting_h.length) console.log(`  request headers:`, Object.fromEntries(interesting_h));
        }
        console.log(`  preview: ${(r.preview || '').replace(/\s+/g, ' ').slice(0, 800)}`);
    }

    const finalUrl = page.url();
    console.log('\nfinal page URL:', finalUrl);
    require('fs').writeFileSync('/tmp/spirit-final.html', await page.content());
    console.log('final HTML saved to /tmp/spirit-final.html');

    await browser.close();
}

main().catch(e => { console.error(e); process.exit(1); });
