const fs = require('fs');
const js = fs.readFileSync('scratch/chunk-SHVJK6VH.js', 'utf8');

const target = 'basePathFNR=Gn.FNR_HOST';
const idx = js.indexOf(target);
if (idx !== -1) {
  console.log('Class methods around basePathFNR:');
  console.log(js.slice(idx - 200, idx + 2500));
}
