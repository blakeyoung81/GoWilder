const fs = require('fs');
const path = require('path');

const filesToUpdate = [
    'cheapest.html',
    'index.html',
    'routes.html',
    'day-trips.html',
    'gowild.html',
    'skiplag.html',
    'stay-the-night.html',
    'profile.html'
];

for (const file of filesToUpdate) {
    const filePath = path.join(__dirname, '..', file);
    if (!fs.existsSync(filePath)) continue;
    
    let content = fs.readFileSync(filePath, 'utf-8');
    
    // Replace backgrounds safely
    content = content.replace(/background:\s*(#fff|white|#ffffff);/gi, 'background: var(--bg-glass);');
    content = content.replace(/background-color:\s*(#fff|white|#ffffff);/gi, 'background-color: var(--bg-glass);');
    
    // Replace gradients containing white/light colors
    content = content.replace(/#fff\b/g, (match, offset, string) => {
        // check if it's color: #fff or background: ... #fff
        // we can check if it is preceded by "color:" or "color: "
        const pre = string.slice(Math.max(0, offset - 10), offset);
        if (/color:\s*$/i.test(pre)) {
            return match; // keep text color white
        }
        return 'var(--bg-glass)';
    });

    content = content.replace(/white\b/g, (match, offset, string) => {
        const pre = string.slice(Math.max(0, offset - 10), offset);
        if (/color:\s*$/i.test(pre)) {
            return match; // keep text color white
        }
        return 'var(--bg-glass)';
    });

    content = content.replace(/background:\s*linear-gradient\([^)]*\)/gi, (gradient) => {
        // replace white/light colors in linear gradients
        return gradient
            .replace(/#fff\b/g, 'var(--bg-glass)')
            .replace(/white\b/g, 'var(--bg-glass)')
            .replace(/#faf9f5\b/g, 'var(--bg-base)')
            .replace(/#eef1ed\b/g, 'var(--bg-base)');
    });

    fs.writeFileSync(filePath, content, 'utf-8');
}
console.log('HTML files updated successfully.');
