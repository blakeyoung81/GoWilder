const Database = require('better-sqlite3');
console.log('Opening DB...');
try {
  const db = new Database('/Users/blakeyoung/Library/Mobile Documents/com~apple~CloudDocs/Coding/Flights/data/gowild.sqlite', { timeout: 2000 });
  console.log('Opened successfully!');
  db.close();
  console.log('Closed successfully!');
} catch (e) {
  console.error('Failed to open database:', e);
}
