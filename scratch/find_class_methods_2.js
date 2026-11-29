const fs = require('fs');
const js = fs.readFileSync('scratch/chunk-SHVJK6VH.js', 'utf8');

const target = 'basePathFNR=Gn.FNR_HOST';
const idx = js.indexOf(target);
if (idx !== -1) {
  console.log('Class methods 2000-6000:');
  console.log(js.slice(idx + 2400, idx + 6000));
}
