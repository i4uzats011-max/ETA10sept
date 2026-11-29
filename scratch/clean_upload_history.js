const mongoose = require('mongoose');

async function cleanUploadHistory() {
  const conn = await mongoose.connect(process.env.MONGO_URI);
  const db = conn.connection.db;
  const col = db.collection('uploadhistories');
  const gz = await col.updateMany({ warehouse: 'GZ' }, { $set: { warehouse: 'RS-21' } });
  const yw = await col.updateMany({ warehouse: 'YW' }, { $set: { warehouse: 'AS-14' } });
  console.log('UploadHistory updated: GZ->RS-21:', gz.modifiedCount, 'YW->AS-14:', yw.modifiedCount);
  await mongoose.disconnect();
}
cleanUploadHistory().catch(console.error);
