const fs = require('fs');

const env = fs.readFileSync('.env', 'utf8');
const apiKey = env.match(/GEMINI_API_KEY=([^\r\n]+)/)[1].trim();

async function check(cntr, existing) {
  const prompt = `You are a maritime shipping line and container expert.
Container ISO: "${cntr}"
Existing DB Shipping Line: "${existing}"

In freight logistics, "SEACO", "BEACON", and "FLORENS" are container leasing equipment providers (lessors) whose boxes are leased out to actual Ocean Shipping Lines (such as CMA CGM, COSCO, ONE, MSC, MAERSK, EVERGREEN, HMM, etc.) for maritime transit.
What is the actual Ocean Shipping Line / operating carrier for this container on China-to-India trade, or how should it be represented?
Respond strictly in JSON:
{
  "container": "${cntr}",
  "isLeasingBox": true or false,
  "leasingOwner": "Name of lessor",
  "operatingShippingLine": "Official Carrier Name",
  "canonicalCode": "CODE"
}`;

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' }
    })
  });
  const json = await res.json();
  if (json.candidates && json.candidates[0]?.content?.parts[0]?.text) {
    console.log(cntr, '->', JSON.parse(json.candidates[0].content.parts[0].text));
  } else {
    console.log(cntr, 'Error:', json);
  }
}

async function run() {
  await check('CMAU7817342', 'CMA_CGM');
  await check('GESU6221024', 'SEACO');
  await check('FFAU1880670', 'FLORENS');
  await check('BEAU6150833', 'BEACON');
}
run();
