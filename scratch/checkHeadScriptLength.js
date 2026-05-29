const { execSync } = require('child_process');

try {
    const content = execSync('git show HEAD:script.js', { encoding: 'utf-8' });
    const lines = content.split('\n');
    console.log("Length: " + lines.length);
    console.log(lines.slice(0, 200).join('\n'));
} catch (e) {
    console.error(e);
}
