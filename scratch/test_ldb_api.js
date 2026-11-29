const fs = require('fs');
const https = require('https');

async function testLdbApi(cntrNo) {
  return new Promise((resolve) => {
    const url = `https://ldb.co.in/api/gatishakti/v1.0/search/container?containerNumber=${cntrNo}`;
    console.log(`Testing LDB Gatishakti API for: ${cntrNo} -> ${url}`);
    const req = https.get(url, {
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      },
      timeout: 10000
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        console.log(`Status: ${res.statusCode}`);
        console.log(`Response headers:`, res.headers);
        console.log(`Response body:`, body);
        resolve({ status: res.statusCode, body });
      });
    });
    req.on('error', (err) => {
      console.log('Error:', err.message);
      resolve({ error: err.message });
    });
    req.on('timeout', () => {
      req.destroy();
      console.log('Timeout');
      resolve({ error: 'timeout' });
    });
  });
}

testLdbApi('BMOU5669691');
