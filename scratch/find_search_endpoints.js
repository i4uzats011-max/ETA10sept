const fs = require('fs');
const js = fs.readFileSync('scratch/chunk-SHVJK6VH.js', 'utf8');

const regex = /https?:\/\/[^\s"'`]+|\/v1\.[^\s"'`]+|\/search\/[^\s"'`]+/g;
let m;
const found = new Set();
while ((m = regex.exec(js)) !== null) {
  if (m[0].toLowerCase().includes('container') || m[0].toLowerCase().includes('search')) {
    found.add(m[0]);
  }
}
console.log('Endpoints found:', Array.from(found));
