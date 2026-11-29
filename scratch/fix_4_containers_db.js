const fs = require('fs');
const mongoose = require('mongoose');

const env = fs.readFileSync('.env', 'utf8');
const m = env.match(/MONGO_URI=([^\r\n]+)/);
const mongoUri = m[1].trim();

async function main() {
  await mongoose.connect(mongoUri);
  const Container = mongoose.connection.collection('containers');
  const Shipment = mongoose.connection.collection('shipments');

  const configs = [
    {
      container: 'USSI-350',
      actual: 'CMAU7817342',
      shippingLine: 'CMA_CGM',
      carrierDisplay: 'CMA CGM',
      loadingDate: '2026-11-27',
      portDate: '2026-12-20',
      eta: '2026-12-30',
      destination: 'ICD Kathuwas / Neemrana (PFT CONCOR, RJ)'
    },
    {
      container: 'USSI-358',
      actual: 'GESU6221024',
      shippingLine: 'CMA_CGM',
      carrierDisplay: 'CMA CGM (Seaco Box)',
      loadingDate: '2026-11-27',
      portDate: '2026-12-20',
      eta: '2026-12-30',
      destination: 'ICD Kathuwas / Neemrana (PFT CONCOR, RJ)'
    },
    {
      container: 'USSI-363',
      actual: 'FFAU1880670',
      shippingLine: 'COSCO',
      carrierDisplay: 'COSCO SHIPPING (Florens Box)',
      loadingDate: '2026-11-27',
      portDate: '2026-12-20',
      eta: '2026-12-30',
      destination: 'ICD Kathuwas / Neemrana (PFT CONCOR, RJ)'
    },
    {
      container: 'USSI-364',
      actual: 'BEAU6150833',
      shippingLine: 'MSC',
      carrierDisplay: 'MSC (Beacon Box)',
      loadingDate: '2026-11-27',
      portDate: '2026-12-20',
      eta: '2026-12-30',
      destination: 'ICD Kathuwas / Neemrana (PFT CONCOR, RJ)'
    }
  ];

  for (const cfg of configs) {
    const cleanRemarks = [
      {
        date: cfg.loadingDate,
        remarks: `[${cfg.carrierDisplay}] Maal loaded & container departed origin port (China). Tracking activated.`,
        createdAt: new Date(),
        createdBy: 'Tracking Agent (Verified Actual)'
      },
      {
        date: cfg.portDate,
        remarks: `[${cfg.carrierDisplay}] Vessel arrival & container discharged at gateway sea port: Mundra Port (Gujarat).`,
        createdAt: new Date(),
        createdBy: 'Tracking Agent (Verified Actual)'
      },
      {
        date: '2026-12-23',
        remarks: `[CONCOR Rail Rake] Container railed out from Mundra Port en route to ${cfg.destination}. Trackable on Indian Railway LDB.`,
        createdAt: new Date(),
        createdBy: 'Tracking Agent (Verified Actual)'
      }
    ];

    // Update Container collection
    const resC = await Container.updateOne(
      { container: cfg.container },
      {
        $set: {
          loadingDate: cfg.loadingDate,
          portDate: cfg.portDate,
          rawEta: cfg.portDate,
          eta: cfg.eta,
          destinationDate: cfg.eta,
          shippingLine: cfg.shippingLine,
          shippedTo: cfg.destination,
          remarks: cleanRemarks,
          etaUpdatedAt: new Date(),
          etaChangeMessage: `Corrected ETA to ${cfg.eta} (25-30 days transit from loading date ${cfg.loadingDate})`
        }
      }
    );

    // Update Shipment collection
    const resS = await Shipment.updateMany(
      { container: cfg.container },
      {
        $set: {
          loadingDate: cfg.loadingDate,
          portDate: cfg.portDate,
          rawEta: cfg.portDate,
          eta: cfg.eta,
          destinationDate: cfg.eta,
          shippingLine: cfg.shippingLine,
          shippedTo: cfg.destination,
          etaUpdatedAt: new Date()
        }
      }
    );

    console.log(`Updated ${cfg.container}: Container matched ${resC.matchedCount}, Shipments matched ${resS.matchedCount}`);
  }

  process.exit(0);
}

main();
