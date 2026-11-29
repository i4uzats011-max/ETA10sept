const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  const plans = await db.collection('loadingplans').find({
    $or: [
      { container: { $in: ['USSI-350', 'USSI-358', 'USSI-363', 'USSI-364'] } },
      { planNumber: { $regex: /350|358|363|364/ } }
    ]
  }).toArray();
  console.log(`Found ${plans.length} loading plans:`);
  for (const p of plans) {
    console.log(JSON.stringify(p, null, 2));
  }
  process.exit(0);
}

main();
