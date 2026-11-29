const fs = require('fs');

let content = fs.readFileSync('app/admin/page.tsx', 'utf8');

// 1. Remove Party Messages button
const partyMsgBtnRegex = /<button\s+type="button"\s+onClick=\{\(\) => setActiveAdminTab\('notifications'\)\}[\s\S]*?<\/button>\s*/;
if (partyMsgBtnRegex.test(content)) {
  content = content.replace(partyMsgBtnRegex, '');
  console.log('1. Removed Party Messages button');
} else {
  console.log('1. Party Messages button not found');
}

// 2. Remove tracking-agent button
const trackingAgentBtnRegex = /<button\s+type="button"\s+onClick=\{\(\) => setActiveAdminTab\('tracking-agent'\)\}[\s\S]*?<\/button>\s*/;
if (trackingAgentBtnRegex.test(content)) {
  content = content.replace(trackingAgentBtnRegex, '');
  console.log('2. Removed tracking-agent button');
} else {
  console.log('2. tracking-agent button not found');
}

// 3. Remove standalone tracking-agent tab content
const trackingAgentBlockRegex = /\{\/\* ── TAB: CONTAINER TRACKING AGENT VS PORT DATE COMPARISON ── \*\/\}[\s\S]*?\{activeAdminTab === 'tracking-agent' && \([\s\S]*?<\ContainerTrackingAgentComparison \/>[\s\S]*?\)\}\s*/;
if (trackingAgentBlockRegex.test(content)) {
  content = content.replace(trackingAgentBlockRegex, '');
  console.log('3. Removed standalone tracking-agent block');
} else {
  console.log('3. Standalone tracking-agent block not found');
}

// 4. Remove PartyArrivalNotifications content block
const notifBlockRegex = /\{\/\* ── TAB: PARTY ARRIVAL NOTIFICATIONS \(WHATSAPP NOTIFICATIONS\) ── \*\/\}[\s\S]*?\{activeAdminTab === 'notifications' && \([\s\S]*?<PartyArrivalNotifications \/>[\s\S]*?\)\}\s*/;
if (notifBlockRegex.test(content)) {
  content = content.replace(notifBlockRegex, '');
  console.log('4. Removed PartyArrivalNotifications block');
} else {
  console.log('4. PartyArrivalNotifications block not found');
}

// 5. Replace activeAdminTab === 'api-sync' block with ContainerTrackingAgentComparison
const apiSyncRegex = /\{\/\* ── TAB 5: CONTAINER MAPPING \(INTERNAL ALIAS TO CARRIER NUMBER\) ── \*\/\}[\s\S]*?\{activeAdminTab === 'api-sync' && \([\s\S]*?<\/form>\s*<\/div>\s*<\/div>\s*\)\}/;
if (apiSyncRegex.test(content)) {
  const replacement = `{/* ── TAB 5: CONTAINER MAPPING (AGENT VS ACTUAL PORT DATE & DESTINATION COMPARISON) ── */}
        {activeAdminTab === 'api-sync' && (
          <ContainerTrackingAgentComparison />
        )}`;
  content = content.replace(apiSyncRegex, replacement);
  console.log('5. Replaced api-sync form with ContainerTrackingAgentComparison');
} else {
  console.log('5. api-sync block regex not matched, checking alternate...');
}

fs.writeFileSync('app/admin/page.tsx', content, 'utf8');
console.log('Done writing updated app/admin/page.tsx');
