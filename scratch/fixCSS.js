const fs = require('fs');
const path = require('path');

const cssPath = path.join(__dirname, '..', 'styles.css');
let css = fs.readFileSync(cssPath, 'utf-8');

// 1. Replace map background colors
css = css.replace(/background-color:\s*#eef1ed;/g, 'background-color: var(--bg-base);');
css = css.replace(/rgba\(255,\s*255,\s*255,\s*0\.9\)/g, 'rgba(255, 112, 67, 0.06)');

css = css.replace(/rgba\(250,\s*250,\s*250,\s*[\d\.]+\)/g, (m) => 'var(--bg-glass)');
css = css.replace(/rgba\(250,\s*249,\s*245,\s*0\.92\)/g, 'rgba(11, 15, 25, 0.92)');
css = css.replace(/rgba\(250,\s*249,\s*245,\s*0\.55\)/g, 'rgba(11, 15, 25, 0.75)');
css = css.replace(/rgba\(250,\s*249,\s*245,\s*0\.35\)/g, 'rgba(11, 15, 25, 0.55)');

// 2. Replace hardcoded sidebar & search config backgrounds
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.78\);/g, 'background: var(--bg-glass);');
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.92\);/g, 'background: var(--bg-glass-heavy);');
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.95\);/g, 'background: var(--bg-glass);');
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.98\);/g, 'background: var(--bg-glass-heavy);');
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.9\);/g, 'background: var(--bg-glass);');
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.72\);/g, 'background: var(--bg-glass);');
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.65\);/g, 'background: var(--bg-glass);');
css = css.replace(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.5\);/g, 'background: var(--bg-glass);');

css = css.replace(/background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.92\);/g, 'background-color: var(--bg-glass-heavy);');

// 3. Replace linear-gradients containing white/light colors
css = css.replace(/background:\s*linear-gradient\(160deg,\s*rgba\(201,\s*99,\s*66,\s*0\.09\),\s*rgba\(255,\s*255,\s*255,\s*0\.98\)\);/g, 'background: linear-gradient(160deg, rgba(255, 112, 67, 0.15), var(--bg-glass-heavy));');
css = css.replace(/background:\s*linear-gradient\(165deg,\s*rgba\(255,\s*255,\s*255,\s*0\.98\)\s*0%,\s*rgba\(250,\s*249,\s*245,\s*0\.92\)\s*100%\);/g, 'background: linear-gradient(165deg, rgba(30, 41, 59, 0.7) 0%, rgba(15, 23, 42, 0.8) 100%);');

// 4. Update basic elements
css = css.replace(/background:\s*white;/g, 'background: var(--bg-glass);');
css = css.replace(/background-color:\s*white;/g, 'background-color: var(--bg-glass);');
css = css.replace(/background:\s*#fff;/g, 'background: var(--bg-glass);');
css = css.replace(/background-color:\s*#fff;/g, 'background-color: var(--bg-glass);');
css = css.replace(/background:\s*#faf9f5;/g, 'background: var(--bg-base);');
css = css.replace(/background-color:\s*#faf9f5;/g, 'background-color: var(--bg-base);');

// 5. Replace toggle active buttons so they look nice
css = css.replace(/\.toggle-btn\.active\s*\{\s*background:\s*white;/g, '.toggle-btn.active {\n    background: var(--primary);\n    color: white;');
css = css.replace(/\.search-input:focus\s*\{\s*border-color:\s*var\(--primary\);\s*background:\s*white;/g, '.search-input:focus {\n    border-color: var(--primary);\n    background: var(--bg-glass-heavy);');

// 6. Update general light borders
css = css.replace(/border-color:\s*#d1d5db;/g, 'border-color: var(--border-subtle);');
css = css.replace(/border-right:\s*1px\s*solid\s*#e5e7eb;/g, 'border-right: 1px solid var(--border-subtle);');
css = css.replace(/border-bottom:\s*1px\s*solid\s*#e5e7eb;/g, 'border-bottom: 1px solid var(--border-subtle);');
css = css.replace(/border:\s*1px\s*solid\s*#e5e7eb;/g, 'border: 1px solid var(--border-subtle);');
css = css.replace(/border:\s*1px\s*solid\s*#e2e8f0;/g, 'border: 1px solid var(--border-subtle);');
css = css.replace(/border-color:\s*#e5e7eb;/g, 'border-color: var(--border-subtle);');

// 7. Update text colors that should be white in dark mode
css = css.replace(/color:\s*#111827;/g, 'color: var(--text-main);');
css = css.replace(/color:\s*#1f2937;/g, 'color: var(--text-main);');
css = css.replace(/color:\s*#374151;/g, 'color: var(--text-main);');
css = css.replace(/color:\s*#4b5563;/g, 'color: var(--text-muted);');
css = css.replace(/color:\s*#6b7280;/g, 'color: var(--text-muted);');
css = css.replace(/color:\s*#9ca3af;/g, 'color: var(--text-muted);');

// 8. Flight card specific white-on-white gradients
css = css.replace(/background:\s*linear-gradient\(180deg,\s*white\s*0%,\s*rgba\(16,\s*185,\s*129,\s*0\.01\)\s*100%\);/g, 'background: linear-gradient(180deg, var(--bg-glass)\t0%, rgba(16, 185, 129, 0.01) 100%);');

fs.writeFileSync(cssPath, css, 'utf-8');
console.log('CSS updated successfully.');
