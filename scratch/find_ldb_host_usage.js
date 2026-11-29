const fs = require('fs');
const js = fs.readFileSync('scratch/chunk-SHVJK6VH.js', 'utf8');

const matches = [];
let pos = 0;
while (true) {
  const found = js.indexOf('LDB_HOST', pos);
  if (found === -1) break;
  matches.push(js.slice(Math.max(0, found - 50), found + 150));
  pos = found + 8;
}

console.log('Total LDB_HOST occurrences:', matches.length);
matches.forEach((m, i) => console.log(`[${i}]:`, m.replace(/\s+/g, ' ')));
