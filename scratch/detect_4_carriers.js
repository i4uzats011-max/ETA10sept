const { detectCarrierWithGemini } = require('./lib/carrierDetector');

async function test() {
  const containers = [
    { id: 'USSI-350', no: 'CMAU7817342', curr: 'CMA_CGM' },
    { id: 'USSI-358', no: 'GESU6221024', curr: 'SEACO' },
    { id: 'USSI-363', no: 'FFAU1880670', curr: 'FLORENS' },
    { id: 'USSI-364', no: 'BEAU6150833', curr: 'BEACON' },
  ];

  for (const c of containers) {
    console.log(`\nDetecting for ${c.id} (${c.no}) with current '${c.curr}'...`);
    const res = await detectCarrierWithGemini(c.no, c.curr);
    console.log('Result:', JSON.stringify(res, null, 2));
  }
  process.exit(0);
}

test().catch(e => {
  console.error(e);
  process.exit(1);
});
