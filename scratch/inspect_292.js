const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

async function run() {
  await mongoose.connect(uri);
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  const containers = await Container.find({}).lean();
  console.log('Total containers in DB:', containers.length);
  
  const c292 = containers.filter(c => 
    (c.container && String(c.container).includes('292')) || 
    (c.containerNumber && String(c.containerNumber).includes('292'))
  );
  console.log('292 matches:', JSON.stringify(c292, null, 2));

  process.exit(0);
}
run().catch(e => { console.error(e); process.exit(1); });
