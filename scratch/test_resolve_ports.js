const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const match = env.match(/MONGO_URI=(.+)/);
const uri = match ? match[1].trim() : '';

function resolvePortsAccurate(c) {
  const shippedTo = String(c.shippedTo || c.destination || '').trim();
  const remarksText = Array.isArray(c.remarks) ? c.remarks.map(r => r.remarks || '').join(' ') : '';
  const jsonShippedTo = String(c.jsonCargoData?.shipped_to || '').trim();
  const allText = `${shippedTo} ${remarksText} ${jsonShippedTo}`.toUpperCase();

  // Sea Gateway Port
  let seaPort = 'Gateway Sea Port (Nhava Sheva / Mundra)';
  if (allText.includes('MUNDRA')) {
    seaPort = 'Mundra Port (Gujarat)';
  } else if (allText.includes('PIPAVAV')) {
    seaPort = 'Pipavav Port (Gujarat)';
  } else if (allText.includes('NHAVA') || allText.includes('JNPT')) {
    seaPort = 'Nhava Sheva Port (JNPT, Mumbai)';
  }

  // Dry Port / Final Clearance Location
  let dryPort = '';
  if (allText.includes('KATHUWAS') || allText.includes('NEEMRANA') || allText.includes('KHATUWAS')) {
    dryPort = 'ICD Kathuwas / Neemrana (PFT CONCOR, RJ)';
  } else if (allText.includes('LONI') || allText.includes('GHAZIABAD')) {
    dryPort = 'ICD Loni / Ghaziabad (UP)';
  } else if (allText.includes('DADRI')) {
    dryPort = 'ICD Dadri (Noida / UP)';
  } else if (allText.includes('PATPARGANJ') || allText.includes('PPG')) {
    dryPort = 'ICD Patparganj (Delhi)';
  } else if (allText.includes('TUGHLAKABAD') || allText.includes('TKD')) {
    dryPort = 'ICD Tughlakabad (TKD, Delhi)';
  } else if (allText.includes('GARHI') || allText.includes('HARSARU')) {
    dryPort = 'ICD Garhi Harsaru (Gurgaon / Haryana)';
  } else if (allText.includes('ACTL') || allText.includes('FARIDABAD') || allText.includes('PALWAL')) {
    dryPort = 'ICD ACTL Faridabad / Palwal';
  } else if (allText.includes('NEW DABLA') || allText.includes('MAHENDRAGARH') || allText.includes('DABLA')) {
    dryPort = 'ICD New Dabla / Mahendragarh (Haryana)';
  } else if (allText.includes('CHITROD')) {
    dryPort = 'Chitrod Rail Hub (Ahmedabad Division)';
  } else if (allText.includes('SANAND') || allText.includes('AHMEDABAD')) {
    dryPort = 'ICD Sanand / Thar (Ahmedabad)';
  } else if (allText.includes('LUDHIANA') || allText.includes('DHANDE')) {
    dryPort = 'ICD Dhandari Kalan / Ludhiana (Punjab)';
  } else if (shippedTo && !shippedTo.toUpperCase().includes('PORT')) {
    dryPort = `Dry Port (${shippedTo})`;
  } else {
    dryPort = 'Dry Port Destination Pending (Track on Rail LDB)';
  }

  const fullRoute = `${seaPort} ➔ Rail Out (CONCOR) ➔ ${dryPort}`;
  return { seaPort, dryPort, fullRoute };
}

async function run() {
  await mongoose.connect(uri);
  const Container = mongoose.model('Container', new mongoose.Schema({}, { strict: false }));
  const activeContainers = await Container.find({
    isDelivered: { $ne: true },
    containerNumber: { $exists: true, $ne: '' }
  }).lean();

  console.log(`Checking ${activeContainers.length} containers:`);
  activeContainers.forEach(c => {
    const { seaPort, dryPort } = resolvePortsAccurate(c);
    console.log(`${c.container} | Sea: ${seaPort} | Dry: ${dryPort}`);
  });
  process.exit(0);
}

run();
