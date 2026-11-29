const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  
  const upload = await db.collection('uploadhistories').findOne({ batchId: 'UPL-1795782853432-JVRV2' });
  if (upload) {
    console.log('Upload History:', {
      fileName: upload.fileName,
      originalName: upload.originalName,
      batchId: upload.batchId,
      uploadedAt: upload.uploadedAt,
      summary: upload.summary
    });
  } else {
    const recentUploads = await db.collection('uploadhistories').find({}).sort({ uploadedAt: -1 }).limit(5).toArray();
    console.log('Recent uploads:', recentUploads.map(u => ({ name: u.originalName || u.fileName, batch: u.batchId, date: u.uploadedAt })));
  }

  // Check Container documents for USSI-350, 358, 363, 364
  const containers = await db.collection('containers').find({
    container: { $in: ['USSI-350', 'USSI-358', 'USSI-363', 'USSI-364'] }
  }).toArray();
  for (const c of containers) {
    console.log(`\nContainer ${c.container}:`);
    console.log(`  Actual: ${c.containerNumber}`);
    console.log(`  Shipping Line: ${c.shippingLine}`);
    console.log(`  Loading Date: '${c.loadingDate}'`);
    console.log(`  Port Date: '${c.portDate}'`);
    console.log(`  ETA: '${c.eta}'`);
    console.log(`  CreatedAt: ${c.createdAt}`);
  }
  process.exit(0);
}

main();
