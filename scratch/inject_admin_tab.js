const fs = require('fs');

const path = 'app/admin/page.tsx';
let code = fs.readFileSync(path, 'utf8');

// 1. Add import if missing
if (!code.includes('ContainerTrackingAgentComparison')) {
  code = "import ContainerTrackingAgentComparison from '@/components/ContainerTrackingAgentComparison';\n" + code;
}

// 2. Add 'tracking-agent' to AdminTab type
if (!code.includes("'tracking-agent'")) {
  code = code.replace(
    "type AdminTab = 'loader-hub'",
    "type AdminTab = 'tracking-agent' | 'loader-hub'"
  );
}

// 3. Add Tab Button next to manual-eta
const manualBtnRegex = /(<button\s+type="button"\s+onClick=\{\(\)\s*=>\s*setActiveAdminTab\('manual-eta'\))/;
if (code.match(manualBtnRegex) && !code.includes("setActiveAdminTab('tracking-agent')")) {
  const newBtn = `<button
              type="button"
              onClick={() => setActiveAdminTab('tracking-agent')}
              className={\`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full \${
                activeAdminTab === 'tracking-agent'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }\`}
            >
              <Ship className="w-4 h-4 shrink-0" />
              <span className="truncate">Port Date Agent vs ETA</span>
            </button>

            $1`;
  code = code.replace(manualBtnRegex, newBtn);
}

// 4. Render component when activeAdminTab === 'tracking-agent'
const manualTabSection = "{/* ── TAB 3: MANUAL ETA & CONTAINER CONTROL (ZERO API DEPENDENCY) ── */}";
if (code.includes(manualTabSection) && !code.includes('<ContainerTrackingAgentComparison')) {
  const newTabRender = `{/* ── TAB: CONTAINER TRACKING AGENT VS PORT DATE COMPARISON ── */}
        {activeAdminTab === 'tracking-agent' && (
          <ContainerTrackingAgentComparison />
        )}

        ` + manualTabSection;
  code = code.replace(manualTabSection, newTabRender);
}

fs.writeFileSync(path, code, 'utf8');
console.log('Successfully injected ContainerTrackingAgentComparison into app/admin/page.tsx');
