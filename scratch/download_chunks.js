const fs = require('fs');
const https = require('https');

const chunks = ['chunk-SHVJK6VH.js', 'chunk-UUDQCGC5.js', 'chunk-OXVY4BEJ.js', 'chunk-LICKRVKA.js', 'chunk-Y2WK5PIK.js'];

async function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

async function main() {
  for (const c of chunks) {
    try {
      const data = await fetchUrl(`https://ldb.co.in/ldb/${c}`);
      fs.writeFileSync(`scratch/${c}`, data);
      console.log(`Saved ${c}, size: ${data.length}`);
      
      // Look for api endpoints
      const matches = data.match(/['"][^'"]*api[^'"]*['"]/gi) || [];
      const searchMatches = data.match(/['"][^'"]*search[^'"]*['"]/gi) || [];
      const postMatches = data.match(/\.(post|get)\([^\)]+\)/gi) || [];
      
      console.log(`  api matches:`, Array.from(new Set(matches)).slice(0, 10));
      console.log(`  search matches:`, Array.from(new Set(searchMatches)).slice(0, 10));
      if (postMatches.length) {
        console.log(`  http calls:`, postMatches.slice(0, 5));
      }
    } catch (e) {
      console.error(c, e.message);
    }
  }
}

main();
