const mongoose = require('mongoose');

async function migrate() {
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;

  console.log('=== Checking Collections for GZ and YW ===');
  const collections = await db.collections();
  for (const col of collections) {
    const name = col.collectionName;
    try {
      const gzCount = await col.countDocuments({ warehouse: { $in: ['GZ', 'gz', 'Guangzhou'] } });
      const ywCount = await col.countDocuments({ warehouse: { $in: ['YW', 'yw', 'Yiwu'] } });
      if (gzCount > 0 || ywCount > 0) {
        console.log(`Found in collection ${name}: GZ=${gzCount}, YW=${ywCount}`);
      }
    } catch (_) {}
  }

  // Check unique constraints before updating warehousereceipts
  // Some receipts might exist in both GZ and RS-21 with same receipt number
  const receiptsCol = db.collection('warehousereceipts');
  const gzDocs = await receiptsCol.find({ warehouse: { $in: ['GZ', 'gz', 'Guangzhou'] } }).toArray();
  console.log(`Processing ${gzDocs.length} GZ receipts...`);

  let gzUpdated = 0;
  let gzMergedOrSkipped = 0;
  for (const doc of gzDocs) {
    const existingRs21 = await receiptsCol.findOne({
      receipt: doc.receipt,
      warehouse: 'RS-21'
    });

    if (existingRs21) {
      // If already present in RS-21, delete the redundant GZ record
      await receiptsCol.deleteOne({ _id: doc._id });
      gzMergedOrSkipped++;
    } else {
      // Transfer to RS-21
      await receiptsCol.updateOne(
        { _id: doc._id },
        {
          $set: {
            warehouse: 'RS-21',
            warehouseEntry: 'RS-21',
            updatedAt: new Date()
          }
        }
      );
      gzUpdated++;
    }
  }
  console.log(`GZ -> RS-21: Transferred ${gzUpdated}, Merged/Removed duplicates: ${gzMergedOrSkipped}`);

  const ywDocs = await receiptsCol.find({ warehouse: { $in: ['YW', 'yw', 'Yiwu'] } }).toArray();
  console.log(`Processing ${ywDocs.length} YW receipts...`);

  let ywUpdated = 0;
  let ywMergedOrSkipped = 0;
  for (const doc of ywDocs) {
    const existingAs14 = await receiptsCol.findOne({
      receipt: doc.receipt,
      warehouse: 'AS-14'
    });

    if (existingAs14) {
      // If already present in AS-14, delete the redundant YW record
      await receiptsCol.deleteOne({ _id: doc._id });
      ywMergedOrSkipped++;
    } else {
      // Transfer to AS-14
      await receiptsCol.updateOne(
        { _id: doc._id },
        {
          $set: {
            warehouse: 'AS-14',
            warehouseEntry: 'AS-14',
            updatedAt: new Date()
          }
        }
      );
      ywUpdated++;
    }
  }
  console.log(`YW -> AS-14: Transferred ${ywUpdated}, Merged/Removed duplicates: ${ywMergedOrSkipped}`);

  // Also check chinasyncmismatches
  const mismatchCol = db.collection('chinasyncmismatches');
  const gzMismatches = await mismatchCol.updateMany(
    { warehouse: { $in: ['GZ', 'gz', 'Guangzhou'] } },
    { $set: { warehouse: 'RS-21' } }
  );
  const ywMismatches = await mismatchCol.updateMany(
    { warehouse: { $in: ['YW', 'yw', 'Yiwu'] } },
    { $set: { warehouse: 'AS-14' } }
  );
  console.log(`Mismatches updated: GZ->RS-21: ${gzMismatches.modifiedCount}, YW->AS-14: ${ywMismatches.modifiedCount}`);

  // Verify final distinct warehouses in warehousereceipts
  const finalWh = await receiptsCol.distinct('warehouse');
  console.log('Final distinct warehouses in warehousereceipts:', finalWh);

  await mongoose.disconnect();
  console.log('Migration complete!');
}

migrate().catch(err => {
  console.error('Migration failed:', err);
  process.exit(1);
});

async function cleanUploadHistory() {
  await mongoose.connect(process.env.MONGO_URI);
  const col = mongoose.connection.db.collection('uploadhistories');
  const gz = await col.updateMany({ warehouse: 'GZ' }, { $set: { warehouse: 'RS-21' } });
  const yw = await col.updateMany({ warehouse: 'YW' }, { $set: { warehouse: 'AS-14' } });
  console.log('UploadHistory updated: GZ->RS-21:', gz.modifiedCount, 'YW->AS-14:', yw.modifiedCount);
  await mongoose.disconnect();
}
cleanUploadHistory().catch(console.error);
