const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

async function run() {
  await mongoose.connect(uri);
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  const containers = await Container.find({ isDelivered: { $ne: true } }).lean();
  console.log('Active containers count:', containers.length);

  const destinations = {};
  for (const c of containers) {
    const key = `${c.container} (${c.containerNumber || 'no-number'}): shippedTo='${c.shippedTo || ''}', destination='${c.destination || ''}'`;
    const lastRemark = (c.remarks && c.remarks.length > 0) ? c.remarks[c.remarks.length - 1].remarks : '';
    console.log(`${c.container} | Line: ${c.shippingLine || ''} | ShippedTo: ${c.shippedTo || ''} | PortDate: ${c.portDate || ''} | LastRemark: ${lastRemark.slice(0, 50)}`);
  }
  process.exit(0);
}
run();
