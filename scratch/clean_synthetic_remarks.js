const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

async function run() {
  await mongoose.connect(uri);
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  
  // Find all containers and filter out synthetic remarks created by previous test script
  const containers = await Container.find({}).lean();
  let cleanedCount = 0;

  for (const c of containers) {
    if (Array.isArray(c.remarks) && c.remarks.length > 0) {
      const filtered = c.remarks.filter(r => 
        !String(r.remarks || '').includes('ICD Tughlakabad (TKD, Delhi)') &&
        !String(r.remarks || '').includes('Maal loaded & container departed origin port (China)')
      );
      if (filtered.length !== c.remarks.length) {
        await Container.updateOne({ _id: c._id }, { $set: { remarks: filtered } });
        cleanedCount++;
      }
    }
  }

  console.log(`Cleaned synthetic remarks from ${cleanedCount} containers.`);
  process.exit(0);
}
run();
