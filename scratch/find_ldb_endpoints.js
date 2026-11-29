const fs = require('fs');
const js = fs.readFileSync('scratch/chunk-SHVJK6VH.js', 'utf8');

// Find all occurrences of LDB_HOST or /api/ldb or similar
const regex = /LDB_HOST\s*\+\s*['"`]([^'"`]+)['"`]/g;
let m;
while ((m = regex.exec(js)) !== null) {
  console.log('LDB_HOST +', m[1]);
}

const regex2 = /LDB2_HOST\s*\+\s*['"`]([^'"`]+)['"`]/g;
while ((m = regex2.exec(js)) !== null) {
  console.log('LDB2_HOST +', m[1]);
}

const regex3 = /FNR_HOST\s*\+\s*['"`]([^'"`]+)['"`]/g;
while ((m = regex3.exec(js)) !== null) {
  console.log('FNR_HOST +', m[1]);
}

// Also check any service with container or search
const serviceRegex = /([a-zA-Z0-9_$]+)\s*:\s*['"`]\/([^'"`]+)['"`]/g;
while ((m = serviceRegex.exec(js)) !== null) {
  if (m[2].includes('container') || m[2].includes('cntr') || m[2].includes('track')) {
    console.log('Service endpoint:', m[1], m[2]);
  }
}
