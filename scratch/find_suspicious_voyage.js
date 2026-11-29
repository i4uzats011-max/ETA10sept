const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const Container = mongoose.connection.collection('containers');
  const all = await Container.find({ isDelivered: { $ne: true } }).toArray();

  const suspicious = [];
  for (const c of all) {
    const load = c.loadingDate || (c.createdAt ? new Date(c.createdAt).toISOString().slice(0, 10) : '');
    const port = c.portDate;
    if (load && port && port !== 'Pending') {
      const d1 = new Date(load);
      const d2 = new Date(port);
      const diff = Math.round((d2 - d1) / 86400000);
      if (diff < 18) {
        suspicious.push({
          container: c.container,
          actual: c.containerNumber,
          shippingLine: c.shippingLine,
          load,
          port,
          diffDays: diff,
          eta: c.eta
        });
      }
    }
  }

  console.log(`Found ${suspicious.length} suspicious containers with voyage < 18 days:`);
  console.table(suspicious);
  process.exit(0);
}

main();
