const { runContainerTrackingAgent } = require('./lib/containerTrackingAgent');

async function test() {
  console.log('Testing tracking agent...');
  const res = await runContainerTrackingAgent({ forceRun: true });
  console.log('Total tracked:', res.totalTracked);
  console.log('Success:', res.successful);
  console.log('Failed:', res.failed);
  
  const sample = res.results.slice(0, 5);
  sample.forEach(s => {
    console.log(`\nContainer: ${s.internalContainer} (${s.actualContainerNumber})`);
    console.log(`  Sea Port: ${s.seaPortName}`);
    console.log(`  Dry Port: ${s.dryPortName}`);
    console.log(`  LDB Found: ${s.ldbFound}, Status: ${s.ldbStatus}, Location: ${s.ldbLocation}`);
    console.log(`  Port Date: ${s.agentPortDate}, Suggested ETA: ${s.suggestedEta}`);
  });
  process.exit(0);
}

test().catch(e => {
  console.error(e);
  process.exit(1);
});
