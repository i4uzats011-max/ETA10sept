const https = require('https');

async function testEndpoint(name, url, method = 'GET', body = null) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const options = {
      hostname: u.hostname,
      port: 443,
      path: u.pathname + u.search,
      method: method,
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      timeout: 6000
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        console.log(`[${name}] Status: ${res.statusCode}, Body: ${data.slice(0, 300)}`);
        resolve({ name, status: res.statusCode, data });
      });
    });
    req.on('error', (e) => resolve({ name, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ name, error: 'timeout' }); });
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function testAll() {
  const cntr = 'TCKU6384060';
  await testEndpoint('Gatishakti', `https://ldb.co.in/api/gatishakti/v1.0/search/container?containerNumber=${cntr}`);
  await testEndpoint('LDB v1.0 search', `https://ldb.co.in/api/ldb/v1.0.0/container/search/${cntr}`);
  await testEndpoint('LDB v2.0 search', `https://ldb.co.in/api/ldbv2/v1.0.0/container/search/${cntr}`);
  await testEndpoint('LDB POST container', `https://ldb.co.in/api/ldb/v1.0.0/container/search`, 'POST', { containerNumber: cntr });
  await testEndpoint('Rail API', `https://ldb.co.in/api/rail/v1.0.0/container/search/${cntr}`);
}

testAll();
