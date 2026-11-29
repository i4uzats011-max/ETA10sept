const fs = require('fs');

const js = fs.readFileSync('scratch/ldb_main.js', 'utf8');

const regex = /https?:\/\/[a-zA-Z0-9_\-\.\/:]+/g;
const matches = js.match(regex) || [];
console.log('URLs:', Array.from(new Set(matches)));

const routes = js.match(/path:\s*['"][^'"]+['"]/g) || [];
console.log('Routes:', routes);

// Look for chunk files
const chunks = js.match(/chunk-[A-Z0-9]+\.js/g) || [];
console.log('Chunks:', Array.from(new Set(chunks)));
