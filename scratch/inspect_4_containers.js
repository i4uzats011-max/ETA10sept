const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const Container = mongoose.connection.collection('containers');
  const query = {
    $or: [
      { container: { $in: ['USSI-363', 'USSI-350', 'USSI-358', 'USSI-364', '363', '350', '358', '364'] } },
      { containerNumber: { $in: ['USSI-363', 'USSI-350', 'USSI-358', 'USSI-364', '363', '350', '358', '364'] } }
    ]
  };
  const list = await Container.find(query).toArray();
  console.log(`Found ${list.length} containers:`);
  for (const c of list) {
    console.log('\n======================================================');
    console.log(`Container: ${c.container} | Actual: ${c.containerNumber} | ID: ${c._id}`);
    console.log(`Shipping Line: ${c.shippingLine}`);
    console.log(`Loading Date: ${c.loadingDate} | Start Date: ${c.startDate}`);
    console.log(`Port Date: ${c.portDate}`);
    console.log(`ETA: ${c.eta} | Destination Date: ${c.destinationDate} | Raw ETA: ${c.rawEta}`);
    console.log(`Shipped To: ${c.shippedTo} | Destination: ${c.destination}`);
    console.log(`Vessel: ${c.vesselName} | Voyage: ${c.voyageNumber}`);
    console.log('JSON Cargo Data:', JSON.stringify(c.jsonCargoData, null, 2));
    console.log('Remarks:', JSON.stringify(c.remarks, null, 2));
  }
  process.exit(0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
