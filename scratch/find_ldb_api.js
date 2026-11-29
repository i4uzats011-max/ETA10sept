const fs = require('fs');
const js = fs.readFileSync('scratch/chunk-SHVJK6VH.js', 'utf8');

const idx = js.indexOf('LDB_HOST');
if (idx !== -1) {
  console.log('LDB_HOST snippet:');
  console.log(js.slice(idx - 100, idx + 400));
}

const cntrIdx = js.indexOf('cntrsearchErrors');
if (cntrIdx !== -1) {
  console.log('\ncntrsearch snippet:');
  console.log(js.slice(cntrIdx - 100, cntrIdx + 500));
}

const apiGatewayIdx = js.indexOf('https://ldb.co.in/apigateway');
if (apiGatewayIdx !== -1) {
  console.log('\napigateway snippet:');
  console.log(js.slice(apiGatewayIdx - 100, apiGatewayIdx + 400));
}
