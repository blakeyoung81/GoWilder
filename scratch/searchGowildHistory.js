const { execSync } = require('child_process');

try {
    const commits = execSync('git log --format="%H" gowild.html', { encoding: 'utf-8' }).trim().split('\n');
    console.log(`Found ${commits.length} commits affecting gowild.html`);
    for (const commit of commits) {
        const content = execSync(`git show ${commit}:gowild.html`, { encoding: 'utf-8' });
        const hasCard = content.includes('flight-card');
        console.log(`Commit ${commit}: has flight-card? ${hasCard}`);
    }
} catch (e) {
    console.error(e);
}
