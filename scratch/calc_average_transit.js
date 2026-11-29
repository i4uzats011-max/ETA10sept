const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const Container = mongoose.connection.collection('containers');
  const all = await Container.find({}).toArray();

  const diffs = [];
  console.log(`Total containers: ${all.length}`);
  for (const c of all) {
    const load = c.loadingDate || c.startDate;
    const port = c.portDate;
    if (load && port && port !== 'Pending') {
      const d1 = new Date(load);
      const d2 = new Date(port);
      if (!isNaN(d1.getTime()) && !isNaN(d2.getTime())) {
        const days = Math.round((d2 - d1) / 86400000);
        diffs.push({ container: c.container, load, port, days, eta: c.eta });
      }
    }
  }

  console.log(`Containers with both load and port dates: ${diffs.length}`);
  diffs.sort((a,b) => a.days - b.days);
  console.table(diffs.slice(0, 15));
  console.table(diffs.slice(-15));

  const validDiffs = diffs.filter(d => d.days >= 15 && d.days <= 45);
  if (validDiffs.length > 0) {
    const avg = validDiffs.reduce((sum, d) => sum + d.days, 0) / validDiffs.length;
    console.log(`Average voyage days for valid containers: ${avg.toFixed(1)} days`);
  }
  process.exit(0);
}

main();
