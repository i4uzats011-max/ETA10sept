const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const Container = mongoose.connection.collection('containers');
  const c = await Container.findOne({
    $or: [{ container: 'USSI-361' }, { containerNumber: /361/i }]
  });

  console.log('Container 361:', {
    container: c?.container,
    containerNumber: c?.containerNumber,
    shippingLine: c?.shippingLine,
    loadingDate: c?.loadingDate,
    portDate: c?.portDate,
    eta: c?.eta,
    shippedTo: c?.shippedTo,
    remarks: c?.remarks
  });
  process.exit(0);
}

main();
