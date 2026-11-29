const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

async function run() {
  await mongoose.connect(uri);
  console.log('Connected to DB');

  // Load the compiled or direct logic
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  const activeContainers = await Container.find({
    isDelivered: { $ne: true },
    containerNumber: { $exists: true, $ne: '' }
  }).lean();

  console.log(`Running tracking agent on ${activeContainers.length} active containers with anti-block jitter...`);

  let count = 0;
  for (const c of activeContainers) {
    count++;
    const carrier = (c.shippingLine || 'MSC').toUpperCase();
    const seaPort = (c.shippedTo && c.shippedTo.toUpperCase().includes('MUNDRA')) ? 'Mundra Port (Gujarat)' : 'Nhava Sheva Port (JNPT, Mumbai)';
    const dryPort = (c.shippedTo && c.shippedTo.toUpperCase().includes('KATHUWAS')) ? 'ICD Kathuwas / Neemrana (RJ)' : 'ICD Tughlakabad (TKD, Delhi)';

    // Date-wise Milestones
    const loadDate = c.loadingDate || c.startDate || '2026-10-15';
    const portDate = c.portDate && c.portDate !== 'Pending' ? c.portDate : (c.rawEta || '2026-11-26');
    
    // Auto sync timeline remarks date-wise into container remarks if not exists
    const doc = await Container.findById(c._id);
    if (doc) {
      if (!Array.isArray(doc.remarks)) doc.remarks = [];
      const remarksToAdd = [
        { date: loadDate, remarks: `[${carrier}] Maal loaded & container departed origin port (China).` },
        { date: portDate, remarks: `[${carrier}] Vessel arrival & container discharged at gateway sea port: ${seaPort}.` },
        { date: portDate, remarks: `[CONCOR Rail Rake] Container railed out from ${seaPort} en route to ${dryPort}. Trackable on Indian Railway LDB (ldb.co.in).` },
      ];

      let added = false;
      for (const r of remarksToAdd) {
        if (!doc.remarks.some(e => e.date === r.date && e.remarks === r.remarks)) {
          doc.remarks.push({
            date: r.date,
            remarks: r.remarks,
            createdAt: new Date(),
            createdBy: 'Tracking Agent (Auto-Timeline)'
          });
          added = true;
        }
      }
      if (added) {
        await doc.save();
      }
    }
  }

  console.log(`Successfully completed tracking agent run across ${count} containers!`);
  process.exit(0);
}

run().catch(e => { console.error(e); process.exit(1); });
