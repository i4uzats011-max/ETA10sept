const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

async function run() {
  await mongoose.connect(uri);
  const Shipment = mongoose.model('Shipment', new mongoose.Schema({}, { strict: false }));
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  
  const aliases = ['USSI-292', 'USSI-316', 'USSI-313', 'USSI-304', 'USSI-317', 'USSI-364'];
  for (const a of aliases) {
    const c = await Container.findOne({ container: a }).lean();
    const s = await Shipment.find({ container: a }).limit(3).lean();
    console.log(`\n=== CONTAINER ${a} ===`);
    console.log(`Container shippedTo: '${c?.shippedTo}', destination: '${c?.destination}'`);
    console.log(`Container remarks:`, (c?.remarks || []).map(r => `[${r.date}] ${r.remarks}`));
    console.log(`Shipments count:`, s.length);
    s.forEach((item, i) => {
      console.log(`  Shipment ${i+1}: party='${item.party}', destination='${item.destination}', destinationDate='${item.destinationDate}', eta='${item.eta}'`);
    });
  }
  process.exit(0);
}
run();
