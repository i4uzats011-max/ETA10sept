const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

async function run() {
  await mongoose.connect(uri);
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  const docs = await Container.find({ container: { $regex: '364', $options: 'i' } }).lean();
  console.log('364 docs:', JSON.stringify(docs, null, 2));
  process.exit(0);
}
run();
