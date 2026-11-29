const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const doc = await mongoose.connection.collection('uploadhistories').findOne({
    $or: [{ fileName: /USSI-350/i }, { originalName: /USSI-350/i }]
  });
  console.log('Upload history doc:', doc);
  process.exit(0);
}

main();
