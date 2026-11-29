const fs = require('fs');
const mongoose = require('mongoose');
const https = require('https');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function testLdbApi(cntrNo) {
  return new Promise((resolve) => {
    const url = `https://ldb.co.in/api/gatishakti/v1.0/search/container?containerNumber=${cntrNo}`;
    const req = https.get(url, {
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      },
      timeout: 8000
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch(e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });
    req.on('error', (err) => resolve({ error: err.message }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
  });
}

async function main() {
  await mongoose.connect(mongoUri);
  const items = await mongoose.connection.collection('containers').find({
    container: { $in: ['USSI-316', 'USSI-292', 'USSI-364', 'USSI-313', 'USSI-190', 'USSI-145', 'USSI-139'] }
  }, {
    projection: { container: 1, containerNumber: 1, shippingLine: 1, shippedTo: 1, portDate: 1 }
  }).toArray();

  for (const item of items) {
    console.log(`\nContainer: ${item.container} (${item.containerNumber || 'NO_NUM'})`);
    if (item.containerNumber) {
      const result = await testLdbApi(item.containerNumber);
      console.log('LDB Result:', JSON.stringify(result, null, 2));
    }
  }
  process.exit(0);
}

main();
