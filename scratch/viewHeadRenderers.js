const { execSync } = require('child_process');

try {
    const content = execSync('git show HEAD:script.js', { encoding: 'utf-8' });
    const lines = content.split('\n');
    
    let renderStandardStart = lines.findIndex(l => l.includes('function renderStandard'));
    let renderSkiplagStart = lines.findIndex(l => l.includes('function renderSkiplag'));
    let renderStopoversStart = lines.findIndex(l => l.includes('function renderStopovers'));
    
    console.log("=== renderStandard ===");
    console.log(lines.slice(renderStandardStart, renderSkiplagStart).join('\n'));
    console.log("=== renderSkiplag ===");
    console.log(lines.slice(renderSkiplagStart, renderStopoversStart).join('\n'));
} catch (e) {
    console.error(e);
}
