const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

// Import our compiled or direct logic
async function run() {
  await mongoose.connect(uri);
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  
  // Find 202, 292, 364
  const testAliases = ['202', '292', '364'];
  for (const alias of testAliases) {
    const doc = await Container.findOne({ container: { $regex: alias, $options: 'i' } }).lean();
    if (doc) {
      console.log(`\n=== CONTAINER ${doc.container} ===`);
      console.log('Container #:', doc.containerNumber);
      console.log('Shipping Line:', doc.shippingLine);
      console.log('DB Loading Date:', doc.loadingDate || doc.startDate || '—');
      console.log('DB Port Date:', doc.portDate || doc.rawEta || '—');
      console.log('DB ShippedTo:', doc.shippedTo || doc.destination || '—');
      console.log('Current ETA:', doc.eta || '—');

      // Check our agent port date logic
      let resolvedPortDate = doc.portDate && doc.portDate !== 'Pending' ? doc.portDate : '';
      if (!resolvedPortDate && doc.rawEta && doc.rawEta !== 'Pending') {
        resolvedPortDate = doc.rawEta;
      }
      if (!resolvedPortDate && doc.jsonCargoData?.raw_carrier_eta) {
        resolvedPortDate = doc.jsonCargoData.raw_carrier_eta;
      }
      console.log('Agent Resolved Port Date:', resolvedPortDate);

      // ETA + 10 Days
      if (resolvedPortDate) {
        const pd = new Date(resolvedPortDate);
        const eta10 = new Date(pd.getTime() + 10 * 86400000).toISOString().slice(0, 10);
        console.log('Suggested ETA (+10 Days):', eta10);
      }
    } else {
      console.log(`\nContainer with alias ${alias} not found.`);
    }
  }
  process.exit(0);
}
run().catch(e => { console.error(e); process.exit(1); });
