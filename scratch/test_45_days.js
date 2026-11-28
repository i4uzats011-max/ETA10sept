// Test 45-day rule and answer variation
const SMART_JUSTIFIED_EXCUSES = [
  "Due to seasonal vessel congestion and berth waiting queues at the major transshipment hub (Singapore / Colombo), the connecting feeder vessel departure experienced a slight operational delay.",
  "Unfavorable maritime monsoon sea conditions and high swell in the shipping corridor required the vessel captain to maintain reduced cruising speed for cargo safety.",
  "The container terminal at the transit port experienced heavy holiday cargo volume, resulting in an extended container crane handling and vessel transshipment queue.",
  "The vessel underwent routine port maritime safety inspection and customs clearance queuing at the intermediate transshipment hub before receiving green channel clearance.",
  "Due to feeder vessel schedule realignment and brief berth maintenance at the terminal, the sailing schedule was adjusted by a few days.",
  "Heavy maritime traffic in the transshipment corridor caused minor navigational spacing delays, but all containers remain secure and in good order."
];

function getRandomExcuse() {
  const idx = Math.floor(Math.random() * SMART_JUSTIFIED_EXCUSES.length);
  return SMART_JUSTIFIED_EXCUSES[idx];
}

function test45DayRule() {
  console.log("=== TEST 1: Under 45 days inquiry ===");
  const under45Receipt = {
    receiptNo: "RS-101",
    date: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString(), // 15 days ago
    status: "In Transit"
  };
  const diffDays1 = Math.floor((Date.now() - new Date(under45Receipt.date).getTime()) / (1000 * 60 * 60 * 24));
  const isOver45_1 = diffDays1 >= 45;
  console.log(`Elapsed days: ${diffDays1}, Is Over 45 Days? ${isOver45_1}`);
  if (!isOver45_1) {
    console.log("Bot Response: Your cargo is currently within our standard 45-day transit timeline. It is progressing normally on schedule and is not delayed.");
  }

  console.log("\n=== TEST 2: Over 45 days inquiry (Multiple calls for variation) ===");
  const over45Receipt = {
    receiptNo: "RS-202",
    date: new Date(Date.now() - 50 * 24 * 60 * 60 * 1000).toISOString(), // 50 days ago
    eta: "2026-12-05",
    status: "In Transit"
  };
  const diffDays2 = Math.floor((Date.now() - new Date(over45Receipt.date).getTime()) / (1000 * 60 * 60 * 24));
  const isOver45_2 = diffDays2 >= 45;
  console.log(`Elapsed days: ${diffDays2}, Is Over 45 Days? ${isOver45_2}`);
  
  for (let i = 1; i <= 3; i++) {
    const excuse = getRandomExcuse();
    console.log(`Call #${i} Answer: We sincerely apologize for the delay. ${excuse} Rest assured your cargo is safe. Current updated ETA is ${over45Receipt.eta}.`);
  }
}

test45DayRule();
