const mongoose = require('mongoose');

async function audit() {
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;

  const collections = ['warehousereceipts', 'shipments', 'uploadhistories', 'chinasyncmismatches'];
  const results = {};

  for (const cName of collections) {
    const col = db.collection(cName);
    const gz = await col.countDocuments({ warehouse: { $in: ['GZ', 'gz', 'Guangzhou'] } });
    const yw = await col.countDocuments({ warehouse: { $in: ['YW', 'yw', 'Yiwu'] } });
    const rs21 = await col.countDocuments({ warehouse: 'RS-21' });
    const as14 = await col.countDocuments({ warehouse: 'AS-14' });
    const yw55 = await col.countDocuments({ warehouse: 'YW-55' });
    results[cName] = { GZ: gz, YW: yw, 'RS-21': rs21, 'AS-14': as14, 'YW-55': yw55 };
  }

  console.log('AUDIT_RESULTS:\n' + JSON.stringify(results, null, 2));

  const newsCol = db.collection('tradenews');
  const newsCount = await newsCol.countDocuments();
  console.log('TRADE_NEWS_COUNT:', newsCount);

  await mongoose.disconnect();
}

audit().catch(console.error);
