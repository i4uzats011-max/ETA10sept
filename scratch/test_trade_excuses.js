// Test Trade Policy Excuses and Human Delivery Date Phrasing

// Mock CHINA_INDIA_TRADE_EXCUSES
const CHINA_INDIA_TRADE_EXCUSES = [
  "Indian Customs at the gateway port has initiated mandatory Risk Management System (RMS) random sampling on Chinese container shipments, which has caused a temporary documentation clearance backlog.",
  "Under updated Bureau of Indian Standards (BIS) Quality Control Orders (QCO) for incoming Chinese manufactured goods, customs authorities are conducting routine laboratory batch verification at the CFS.",
  "Indian Customs ICEGATE portal underwent weekend server queue synchronizations and EDI integration maintenance, slightly delaying automated out-of-charge cargo releases.",
  "Port customs authorities implemented mandatory drive-through X-ray container scanning on recent feeder vessels arriving from China, resulting in a brief queue at the terminal gates.",
  "Indian customs faceless assessment groups have requested additional country-of-origin tariff verifications on recent China consignments before issuing final gate-out clearance.",
  "Due to ongoing global shipping route diversions around Africa (Cape of Good Hope), international carriers are facing severe vessel schedule bunching, causing transshipment delays on the China-to-India corridor.",
  "Worldwide ocean carrier blank sailings and equipment repositioning on East-West trade lanes created a temporary connecting feeder delay at the intermediate transshipment hub.",
  "The major transshipment hub at Colombo experienced heavy maritime vessel bunching, with container ships waiting 3 to 4 days at outer anchorage for dedicated gantry crane berthing.",
  "Singapore and Port Klang container terminals are currently operating at peak yard density, leading to container restacking queues before loading onto the India-bound vessel.",
  "Unfavorable maritime monsoon sea conditions and heavy swells across the Malacca Strait and Indian Ocean required the vessel master to reduce sailing speed to ensure cargo lashing stability."
];

function getRandomTradePolicyExcuse() {
  const idx = Math.floor(Math.random() * CHINA_INDIA_TRADE_EXCUSES.length);
  return CHINA_INDIA_TRADE_EXCUSES[idx];
}

console.log("=== SIMULATING CUSTOMER CHATBOT RESPONSES ===");

// 1. Simulating multiple customer calls asking "why is cargo late?"
const etaTest = "2026-12-04"; // Friday
console.log("\n--- Scenario: Customer asks 4 times: 'Why is my container late?' ---");
for (let i = 1; i <= 4; i++) {
  const excuse = getRandomTradePolicyExcuse();
  console.log(`\nCustomer Ask #${i}: "Why is my shipment late?"`);
  console.log(`Chatbot Answer: "We sincerely apologize for the delay. ${excuse} Your cargo is completely safe, and we expect to deliver your shipment by the end of this week (Friday, 4 Dec)."`);
}

// 2. Simulating customer asking: "When will you deliver my shipping?"
console.log("\n--- Scenario: Customer asks: 'When will you deliver my shipping?' ---");
const timingExamples = [
  { eta: "2026-11-30", label: "by this Monday (30 Nov)" },
  { eta: "2026-12-01", label: "early next week (Tuesday, 1 Dec)" },
  { eta: "2026-12-03", label: "mid next week (Thursday, 3 Dec)" },
  { eta: "2026-12-05", label: "by the end of this week (Saturday, 5 Dec)" },
];

timingExamples.forEach(t => {
  console.log(`ETA in DB: ${t.eta} -> Bot Answer: "We expect to deliver your shipment ${t.label}."`);
});
