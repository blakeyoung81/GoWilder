const fs = require('fs');
const path = require('path');

const filesToUpdate = ['cheapest.html', 'index.html', 'routes.html', 'day-trips.html', 'gowild.html', 'skiplag.html'];

for (const file of filesToUpdate) {
    const filePath = path.join(__dirname, '..', file);
    if (!fs.existsSync(filePath)) continue;
    
    let content = fs.readFileSync(filePath, 'utf-8');
    
    // Replace hardcoded light colors with css variables or dark mode colors
    content = content.replace(/background:\s*#fff/g, 'background: var(--bg-glass)');
    content = content.replace(/background-color:\s*#fff/g, 'background-color: var(--bg-glass)');
    content = content.replace(/color:\s*#111/g, 'color: var(--text-main)');
    content = content.replace(/color:\s*#222/g, 'color: var(--text-main)');
    content = content.replace(/color:\s*#555/g, 'color: var(--text-muted)');
    content = content.replace(/color:\s*#666/g, 'color: var(--text-muted)');
    content = content.replace(/color:\s*#888/g, 'color: var(--text-muted)');
    content = content.replace(/rgba\(0,0,0,0\.\d+\)/g, (match) => {
        // change dark shadows to light borders/shadows for dark mode if it's border
        // or just use glass borders
        return 'var(--border-subtle)';
    });
    content = content.replace(/rgba\(255,255,255,0\.\d+\)/g, (match) => {
        return 'var(--bg-glass)';
    });

    fs.writeFileSync(filePath, content, 'utf-8');
}
console.log('UI updated for dark mode');
