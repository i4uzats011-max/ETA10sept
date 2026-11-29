const fs = require('fs');
const mongoose = require('mongoose');
const https = require('https');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function queryLdb(cntrNo) {
  return new Promise((resolve) => {
    const url = `https://ldb.co.in/api/gatishakti/v1.0/search/container?containerNumber=${cntrNo}`;
    const req = https.get(url, {
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      },
      timeout: 6000
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          if (json.status === 'OK' && json.responseBody) {
            resolve({ found: true, orgName: json.responseBody.orgName, timestamp: json.timestamp });
          } else {
            resolve({ found: false, message: json.message || 'Not found' });
          }
        } catch(e) {
          resolve({ found: false, error: e.message });
        }
      });
    });
    req.on('error', (err) => resolve({ found: false, error: err.message }));
    req.on('timeout', () => { req.destroy(); resolve({ found: false, error: 'timeout' }); });
  });
}

async function scanAll() {
  await mongoose.connect(mongoUri);
  const items = await mongoose.connection.collection('containers').find({
    containerNumber: { $exists: true, $nin: ['', null] }
  }, {
    projection: { container: 1, containerNumber: 1, shippingLine: 1, shippedTo: 1, portDate: 1 }
  }).toArray();

  console.log(`Found ${items.length} containers with containerNumber.`);
  const results = [];

  for (const item of items) {
    const res = await queryLdb(item.containerNumber);
    results.push({
      container: item.container,
      containerNumber: item.containerNumber,
      dbShippedTo: item.shippedTo,
      dbPortDate: item.portDate,
      ldbFound: res.found,
      ldbLocation: res.orgName || res.message
    });
  }

  console.table(results);
  process.exit(0);
}

scanAll();
