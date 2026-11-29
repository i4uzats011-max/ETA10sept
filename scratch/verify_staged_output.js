const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const Container = mongoose.connection.collection('containers');
  const items = await Container.find({
    container: { $in: ['USSI-350', 'USSI-358', 'USSI-363', 'USSI-364'] }
  }).toArray();

  for (const c of items) {
    console.log(`\n========================================`);
    console.log(`Container: ${c.container} (${c.containerNumber})`);
    console.log(`Shipping Line: ${c.shippingLine}`);
    console.log(`Loading Date: ${c.loadingDate}`);
    console.log(`Port Date: ${c.portDate}`);
    console.log(`ETA: ${c.eta} | DestinationDate: ${c.destinationDate}`);
    console.log(`Shipped To: ${c.shippedTo}`);
    console.log('Remarks:', c.remarks?.map(r => `[${r.date}] ${r.remarks}`));
  }
  process.exit(0);
}

main();
