const { execSync } = require('child_process');

try {
    const diff = execSync('git diff HEAD script.js', { encoding: 'utf-8' });
    const lines = diff.split('\n');
    let output = [];
    let insideFlightCard = false;
    let count = 0;
    
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes('renderFlightCard')) {
            insideFlightCard = true;
            count = 0;
        }
        if (insideFlightCard) {
            output.push(lines[i]);
            count++;
            if (count > 80) {
                insideFlightCard = false;
            }
        }
    }
    console.log(output.join('\n'));
} catch (e) {
    console.error(e);
}
