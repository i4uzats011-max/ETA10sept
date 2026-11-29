const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  const collections = await db.listCollections().toArray();
  console.log('Collections:', collections.map(c => c.name));

  const targetIds = ['USSI-350', 'USSI-358', 'USSI-363', 'USSI-364', '350', '358', '363', '364', 'CMAU7817342', 'GESU6221024', 'FFAU1880670', 'BEAU6150833'];

  for (const col of collections) {
    const colName = col.name;
    if (colName === 'containers') continue;
    try {
      const docs = await db.collection(colName).find({
        $or: [
          { container: { $in: targetIds } },
          { container_id: { $in: targetIds } },
          { containerId: { $in: targetIds } },
          { container_no: { $in: targetIds } },
          { containerNumber: { $in: targetIds } },
          { actual_container_no: { $in: targetIds } },
          { trackingNo: { $in: targetIds } }
        ]
      }).limit(10).toArray();

      if (docs.length > 0) {
        console.log(`\nFound ${docs.length} in collection '${colName}':`);
        for (const d of docs) {
          console.log(JSON.stringify(d, null, 2));
        }
      }
    } catch(e) {}
  }

  process.exit(0);
}

main();
