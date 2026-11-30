import { connectToDatabase } from '@/lib/mongodb';
import Container, { IContainer } from '@/models/Container';
import ApiUsageLog from '@/models/ApiUsageLog';
import Shipment from '@/models/Shipment';
import { invalidateContainerCache } from '@/lib/redis';
import { notifyWebPushOfContainerUpdate } from '@/lib/webPushNotifier';
import { notifySubscribersOfContainerUpdate } from '@/lib/telegramNotifier';
import {
  addFilingBufferDays,
  formatGlobalDate,
  isRailOutDestination as isRailOutDestinationUtil,
  calculateRailTransitInfo,
  calculateContainerEtaDates,
} from '@/lib/dateUtils';
import { computeContainerStatus, getTodayIstYmd } from '@/lib/containerStatus';
import { recordEditLog } from '@/lib/auditLog';
import { recordDailyEtaTrainingSnapshots, buildHistoricalCarrierStats, buildNewsFeatureContext, predictProperEta } from '@/lib/etaPredictionModel';

export { isRailOutDestinationUtil as isRailOutDestination };

export interface ILdbTrackResult {
  found: boolean;
  orgName?: string;
  latitude?: number;
  longitude?: number;
  statusType: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' | 'NOT_FOUND';
  message?: string;
}

export interface IAgentTrackResult {
  containerId: string;
  internalContainer: string; // e.g. USSI-292, USSI-364
  actualContainerNumber: string; // Physical ISO number e.g. TCKU6384060, BEAU6150833
  blNumber: string;

  // 1. Loading Date (Depart from China / Booking date)
  dbLoadingDate: string;
  agentLoadingDate: string;

  // 2. Shipping Line Name
  dbShippingLine: string;
  agentShippingLine: string;

  // 3. Destination Port Date
  dbPortDate: string;
  agentPortDate: string;

  // 4. Destination Port Name (Sea discharge port & Final Dry Port / ICD clearance location)
  dbDestinationPort: string;
  agentDestinationPort: string;
  seaPortName: string;
  dryPortName: string;

  // 5. Logistics Data Bank (LDB) Indian Railway Live Tracking
  ldbFound?: boolean;
  ldbLocation?: string;
  ldbStatus?: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' | 'NOT_FOUND';
  ldbMessage?: string;

  // ETA Calculation:
  // - Sea Port Final (no rail out): Sea Port Date + 15d clearance
  // - Rail Out Required: Sea Port Date + ceil(distanceKm / 250 km/day) rail transit + 10d Dry Port clearance
  // - Continuous Actual-vs-Estimated Reconciliation: once actual Sea Port or Dry Port date is known, downstream milestones recalculate immediately
  dbEta: string;
  suggestedEta: string;
  suggestedDestinationDate?: string;
  railTransitBufferDays?: number;
  clearanceBufferDays?: number;
  totalBufferDays?: number;
  distanceKm?: number;
  railAvgKmPerDay?: number;
  actualDryPortDate?: string;
  reconciliationNote?: string;
  isLessorBox?: boolean;
  lessorWarning?: string;

  varianceDays: number;
  remarksTimeline: Array<{ date: string; remark: string }>;
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  containerStatus?: string;
  failureReason?: string;
  remarksAutoSynced?: boolean;
  lastScrapedAt: Date;
  isConfirmed?: boolean;
  autoSavedToDb?: boolean;
  prevDbPortDate?: string;
  prevDbEta?: string;
  dailyChange?: {
    date: string;
    changedToday: boolean;
    portDateChanged: boolean;
    etaChanged: boolean;
    prevPortDate: string;
    newPortDate: string;
    prevEta: string;
    newEta: string;
    portDiffDays: number;
    etaDiffDays: number;
    note?: string;
  } | null;
  recentDailyChanges?: Array<{
    date: string;
    changedAt?: string | Date;
    source?: string;
    prevPortDate: string;
    newPortDate: string;
    prevDestDate?: string;
    newDestDate?: string;
    prevEta: string;
    newEta: string;
    note?: string;
  }>;
  mlPredictedPortDate?: string;
  mlPredictedEta?: string;
  mlConfidence?: number;
  mlNewsRiskScore?: number;
  mlMethod?: string;
}

export interface ITrackingAgentRunSummary {
  runAt: string;
  totalTracked: number;
  successful: number;
  failed: number;
  window: string;
  results: IAgentTrackResult[];
  failureList: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }>;
}

let stagedComparisonResults: IAgentTrackResult[] = [];
let stagedFailureList: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }> = [];
let lastRunTimestamp: string | null = null;
const ldbCache = new Map<string, { data: ILdbTrackResult; expiry: number }>();

export function isWithinTrackingWindow(): boolean {
  const now = new Date();
  const utcHours = now.getUTCHours();
  const utcMinutes = now.getUTCMinutes();
  const istMinutes = utcHours * 60 + utcMinutes + 330;
  const istHours = Math.floor((istMinutes % 1440) / 60);
  return istHours >= 22 || istHours < 10;
}

/**
 * Query official Indian Railway Logistics Data Bank (LDB) Gatishakti API for live rail/port status
 */
export async function fetchLdbTracking(containerNumber: string): Promise<ILdbTrackResult> {
  const rawNumber = (containerNumber || '').trim().toUpperCase();
  if (!rawNumber || rawNumber.length < 8) {
    return { found: false, statusType: 'NOT_FOUND', message: 'Invalid container number' };
  }

  const cached = ldbCache.get(rawNumber);
  if (cached && Date.now() < cached.expiry) {
    return cached.data;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);

    const ldbStartTime = Date.now();
    const res = await fetch(`https://ldb.co.in/api/gatishakti/v1.0/search/container?containerNumber=${encodeURIComponent(rawNumber)}`, {
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const ldbLatency = Date.now() - ldbStartTime;

    ApiUsageLog.create({
      apiName: 'ldb_gatishakti',
      action: 'container_rail_track',
      endpoint: 'api/gatishakti/v1.0/search/container',
      status: res.ok ? 'success' : 'error',
      latencyMs: ldbLatency,
      itemCount: 1,
      metadata: { containerNumber: rawNumber },
    }).catch(() => {});

    if (res.ok) {
      const json = await res.json();
      if (json.status === 'OK' && json.responseBody?.orgName) {
        const orgName: string = json.responseBody.orgName;
        const upper = orgName.toUpperCase();
        let statusType: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' = 'SEA_PORT';
        if (
          upper.includes('KHATUWAS') ||
          upper.includes('NEEMRANA') ||
          upper.includes('CONCOR') ||
          upper.includes('RAIL') ||
          upper.includes('LONI') ||
          upper.includes('GHAZIABAD') ||
          upper.includes('DADRI') ||
          upper.includes('PHULERA') ||
          upper.includes('PIPRALA') ||
          upper.includes('PFT') ||
          upper.includes('ICD')
        ) {
          statusType = 'RAIL_OUT';
        }

        const result: ILdbTrackResult = {
          found: true,
          orgName,
          latitude: json.responseBody.orgLatitude,
          longitude: json.responseBody.orgLongitude,
          statusType,
          message: statusType === 'RAIL_OUT' ? 'Container Railed Out / At Dry Port' : 'Container Discharged at Sea Port',
        };
        ldbCache.set(rawNumber, { data: result, expiry: Date.now() + 15 * 60 * 1000 });
        return result;
      }
    }

    const fallbackResult: ILdbTrackResult = {
      found: false,
      statusType: 'NOT_FOUND',
      message: 'Pending sea port discharge / Not yet in Indian Railway LDB',
    };
    ldbCache.set(rawNumber, { data: fallbackResult, expiry: Date.now() + 10 * 60 * 1000 });
    return fallbackResult;
  } catch (err) {
    return {
      found: false,
      statusType: 'NOT_FOUND',
      message: 'LDB query unreachable / offline',
    };
  }
}

/**
 * Detects an explicitly recorded actual Dry Port / ICD arrival date from container remarks or live LDB ICD stationing.
 * Returns YYYY-MM-DD when confirmed, or '' when only an estimate exists.
 */
function detectActualDryPortDate(remarks?: any[], ldbData?: ILdbTrackResult, seaPortName?: string): string {
  if (Array.isArray(remarks)) {
    // Search newest first for explicit dry port / ICD arrival milestones
    const sorted = [...remarks].sort((a: any, b: any) => String(b?.date || '').localeCompare(String(a?.date || '')));
    for (const r of sorted) {
      const text = String(r?.remarks || '').toUpperCase();
      const dt = String(r?.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
      if (
        (text.includes('REACHED') || text.includes('ARRIVED AT ICD') || text.includes('ARRIVED AT DRY PORT') || text.includes('DERAIL') || text.includes('ICD GATE IN')) &&
        !text.includes('EN ROUTE') &&
        !text.includes('PENDING')
      ) {
        return dt;
      }
    }
  }

  // If live LDB shows container physically stationed inside an inland ICD terminal (not an en-route rail/sea junction)
  if (ldbData?.found && ldbData.statusType === 'RAIL_OUT' && ldbData.orgName) {
    const orgUpper = ldbData.orgName.toUpperCase();
    const isInlandTerminal =
      orgUpper.includes('ICD') ||
      orgUpper.includes('KHATUWAS') ||
      orgUpper.includes('KATHUWAS') ||
      orgUpper.includes('DADRI') ||
      orgUpper.includes('TUGHLAKABAD') ||
      orgUpper.includes('TKD') ||
      orgUpper.includes('LONI') ||
      orgUpper.includes('PATPARGANJ') ||
      orgUpper.includes('GARHI') ||
      orgUpper.includes('ACTL') ||
      orgUpper.includes('SANAND') ||
      orgUpper.includes('LUDHIANA') ||
      orgUpper.includes('PFT');
    if (isInlandTerminal && seaPortName && !orgUpper.includes(seaPortName.split(' ')[0].toUpperCase())) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  return '';
}

/**
 * Shared distance-based & milestone-reconciled ETA calculation helper.
 * Continuously aligns downstream milestones (Dry Port Arrival & Final ETA) against upstream actuals & schedule shifts.
 */
function computeReconciledMilestoneDates(params: {
  resolvedPortDate: string;
  destinationStr: string;
  remarks?: any[];
  ldbData?: ILdbTrackResult;
  seaPortName?: string;
  loadTime: number;
  now: Date;
}): {
  isRailOutRequired: boolean;
  railTransitBufferDays: number;
  clearanceBufferDays: number;
  totalBufferDays: number;
  distanceKm: number;
  railAvgKmPerDay: number;
  actualDryPortDate: string;
  suggestedDestDate: string;
  suggestedEta: string;
  reconciliationNote: string;
} {
  const { resolvedPortDate, destinationStr, remarks, ldbData, seaPortName, loadTime, now } = params;
  const isRailOutRequired = isRailOutDestinationUtil(destinationStr, remarks, ldbData);
  const railInfo = calculateRailTransitInfo(destinationStr, remarks, ldbData);

  const clearanceBufferDays = isRailOutRequired ? 10 : 15;
  let railTransitBufferDays = isRailOutRequired ? railInfo.railTransitDays : 0;
  let totalBufferDays = railTransitBufferDays + clearanceBufferDays;

  const actualDryPortDate = isRailOutRequired ? detectActualDryPortDate(remarks, ldbData, seaPortName) : '';
  const estimated = calculateContainerEtaDates(
    resolvedPortDate,
    isRailOutRequired,
    actualDryPortDate || undefined,
    destinationStr,
    remarks,
    ldbData
  );

  let suggestedDestDate = estimated.destinationDate;
  let suggestedEta = estimated.eta;
  let reconciliationNote = '';

  const parsedPortDate = new Date(resolvedPortDate);
  if (isRailOutRequired && !isNaN(parsedPortDate.getTime())) {
    if (actualDryPortDate) {
      const estDryOnly = addFilingBufferDays(resolvedPortDate.slice(0, 10), railInfo.railTransitDays);
      const estMs = new Date(estDryOnly).getTime();
      const actMs = new Date(actualDryPortDate).getTime();
      const shiftDays = Math.round((actMs - estMs) / 86400000);
      railTransitBufferDays = Math.max(1, Math.round((actMs - parsedPortDate.getTime()) / 86400000));
      totalBufferDays = railTransitBufferDays + clearanceBufferDays;
      const shiftLabel = shiftDays === 0 ? 'on schedule' : shiftDays > 0 ? `${shiftDays}d later than est.` : `${Math.abs(shiftDays)}d earlier than est.`;
      reconciliationNote = `Anchored to actual Dry Port arrival ${actualDryPortDate} (${shiftLabel}); ETA recalibrated +10d -> ${suggestedEta}.`;
    } else {
      // Mid-route estimation convergence: if estimated Dry Port arrival or ETA is already past while container is still in transit
      const todayStr = now.toISOString().slice(0, 10);
      if (suggestedDestDate !== 'Pending' && suggestedDestDate < todayStr) {
        const minLiveDryDate = addFilingBufferDays(todayStr, 2);
        suggestedDestDate = minLiveDryDate;
        suggestedEta = addFilingBufferDays(minLiveDryDate, clearanceBufferDays);
        railTransitBufferDays = Math.max(railInfo.railTransitDays, Math.round((new Date(minLiveDryDate).getTime() - parsedPortDate.getTime()) / 86400000));
        totalBufferDays = railTransitBufferDays + clearanceBufferDays;
        reconciliationNote = `In-transit schedule drift adjusted: Dry Port moved to ${suggestedDestDate}, ETA recalibrated +10d -> ${suggestedEta}.`;
      } else {
        reconciliationNote = `Distance-based (${railInfo.distanceKm} km @ ${railInfo.avgKmPerDay} km/d = ${railInfo.railTransitDays}d rail + 10d ICD clearance).`;
      }
    }
  } else if (!isRailOutRequired && resolvedPortDate && resolvedPortDate !== 'Pending') {
    reconciliationNote = `Sea Port Final Destination: Port Date ${resolvedPortDate.slice(0, 10)} + 15d clearance -> ${suggestedEta}.`;
  }

  // Final safety check for deep ocean/transit delays (>35 days since load and ETA elapsed)
  if (loadTime && suggestedEta !== 'Pending') {
    const etaTime = new Date(suggestedEta).getTime();
    const daysSinceLoading = Math.round((now.getTime() - loadTime) / 86400000);
    if (!isNaN(etaTime) && daysSinceLoading > 35 && etaTime < now.getTime()) {
      suggestedEta = new Date(now.getTime() + 7 * 86400000).toISOString().slice(0, 10);
      reconciliationNote = `Delayed in transit (${daysSinceLoading}d since load): ETA rolling forward to ${suggestedEta}.`;
    }
  }

  return {
    isRailOutRequired,
    railTransitBufferDays,
    clearanceBufferDays,
    totalBufferDays,
    distanceKm: isRailOutRequired ? railInfo.distanceKm : 0,
    railAvgKmPerDay: isRailOutRequired ? railInfo.avgKmPerDay : 0,
    actualDryPortDate,
    suggestedDestDate,
    suggestedEta,
    reconciliationNote,
  };
}

/**
 * Infer origin warehouse & China-to-Delhi route indicator from GZ (Guangzhou) or YW/AS14 (Yiwu) receipts/warehouse fields
 */
export function resolveOriginWarehouseRoute(c: any): { originWarehouse: string; shippedFrom: string; routeHint: string } {
  const txt = `${c.warehouse || ''} ${c.shippedFrom || ''} ${c.container || ''} ${c.blNumber || ''}`.toUpperCase();
  if (/\bYW\b|AS[-\s]*14|YIWU/i.test(txt)) {
    return { originWarehouse: 'Yiwu', shippedFrom: 'Yiwu / Ningbo, China', routeHint: 'Yiwu (YW/AS14) -> Delhi NCR' };
  }
  if (/\bGZ\b|GUANGZHOU/i.test(txt)) {
    return { originWarehouse: 'Guangzhou', shippedFrom: 'Guangzhou / Nansha, China', routeHint: 'Guangzhou (GZ) -> Delhi NCR' };
  }
  return {
    originWarehouse: c.warehouse || 'China Warehouse',
    shippedFrom: c.shippedFrom || 'China Port',
    routeHint: `${c.warehouse || 'China'} -> Delhi NCR`,
  };
}

/**
 * Resolve sea port and dry port locations from container data, routing info, and LDB live track
 */
function resolvePorts(c: any, ldbData?: ILdbTrackResult): { seaPort: string; dryPort: string; fullRoute: string } {
  const shippedTo = String(c.shippedTo || c.destination || '').trim();
  const remarksText = Array.isArray(c.remarks) ? c.remarks.map((r: any) => r.remarks || '').join(' ') : '';
  const jsonShippedTo = String(c.jsonCargoData?.shipped_to || '').trim();
  const ldbOrg = ldbData?.orgName || '';
  const allText = `${shippedTo} ${remarksText} ${jsonShippedTo} ${ldbOrg}`.toUpperCase();

  // Sea Gateway Port
  let seaPort = 'Gateway Sea Port (Nhava Sheva / Mundra)';
  if (allText.includes('MUNDRA') || allText.includes('ACMTPL')) {
    seaPort = 'Mundra Port (Gujarat)';
  } else if (allText.includes('PIPAVAV')) {
    seaPort = 'Pipavav Port (Gujarat)';
  } else if (allText.includes('NHAVA') || allText.includes('JNPT') || allText.includes('NSFT')) {
    seaPort = 'Nhava Sheva Port (JNPT, Mumbai)';
  }

  // Dry Port / Final Clearance Location (Default Delhi NCR corridor for GZ/YW routes)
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
  } else if (ldbData?.statusType === 'RAIL_OUT' && ldbData.orgName) {
    dryPort = `Rail Hub (${ldbData.orgName})`;
  } else if (shippedTo && !shippedTo.toUpperCase().includes('PORT') && !shippedTo.toUpperCase().includes('INDIA')) {
    dryPort = `Dry Port (${shippedTo})`;
  } else {
    dryPort = 'ICD Delhi / NCR (Dry Port Destination)';
  }

  const fullRoute = `${seaPort} ➔ Rail Out (CONCOR) ➔ ${dryPort}`;
  return { seaPort, dryPort, fullRoute };
}

function resolveOperatingCarrier(rawNumber: string, dbCarrier: string): string {
  const num = rawNumber.toUpperCase();
  const carrier = (dbCarrier || '').toUpperCase().trim();
  if (num.startsWith('CMAU')) return 'CMA CGM';
  if (num.startsWith('GESU')) return carrier === 'SEACO' ? 'CMA CGM (Seaco)' : (carrier || 'CMA CGM');
  if (num.startsWith('FFAU')) return carrier === 'FLORENS' ? 'COSCO (Florens)' : (carrier || 'COSCO');
  if (num.startsWith('BEAU')) return carrier === 'BEACON' ? 'MSC (Beacon)' : (carrier || 'MSC');
  if (num.startsWith('MSCU') || num.startsWith('MEDU')) return 'MSC';
  if (num.startsWith('MAEU') || num.startsWith('MSKU')) return 'MAERSK';
  if (num.startsWith('COSU') || num.startsWith('CSGU')) return 'COSCO';
  if (num.startsWith('OOLU') || num.startsWith('OOCU')) return 'OOCL';
  if (num.startsWith('ONEU')) return 'ONE';
  return carrier || 'CMA CGM';
}

function diffCalendarDays(later?: string, earlier?: string): number {
  if (!later || !earlier) return 0;
  const d1 = new Date(later.slice(0, 10));
  const d2 = new Date(earlier.slice(0, 10));
  if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return 0;
  return Math.round((d1.getTime() - d2.getTime()) / 86400000);
}

/**
 * Directly persists Agent-calculated Port Date, Dry Port Date, ETA, status,
 * milestone remarks, daily change entry, and EditLog audit record into DB without confirmation.
 */
async function persistAgentUpdateToDb(params: {
  containerDocLean: any;
  resolvedPortDate: string;
  suggestedDestDate: string;
  suggestedEta: string;
  reconciliationNote: string;
  agentLoadDate: string;
  agentCarrier: string;
  timelineRemarks: Array<{ date: string; remark: string }>;
  now: Date;
}): Promise<{
  autoSavedToDb: boolean;
  computedStatus: string;
  prevDbPortDate: string;
  prevDbEta: string;
  dailyChange: IAgentTrackResult['dailyChange'];
  recentDailyChanges: IAgentTrackResult['recentDailyChanges'];
}> {
  const {
    containerDocLean: c,
    resolvedPortDate,
    suggestedDestDate,
    suggestedEta,
    reconciliationNote,
    agentLoadDate,
    agentCarrier,
    timelineRemarks,
    now,
  } = params;

  const todayIst = getTodayIstYmd();
  const isEmptyDate = (v?: string) => !v || /^(—|-|n\/a|pending)$/i.test(String(v).trim());

  const prevPort = isEmptyDate(c.portDate) ? (isEmptyDate(c.rawEta) ? 'Pending' : String(c.rawEta).slice(0, 10)) : String(c.portDate).slice(0, 10);
  const prevDest = isEmptyDate(c.destinationDate) ? 'Pending' : String(c.destinationDate).slice(0, 10);
  const prevEta = isEmptyDate(c.eta) ? prevDest : String(c.eta).slice(0, 10);

  const newPort = isEmptyDate(resolvedPortDate) ? prevPort : String(resolvedPortDate).slice(0, 10);
  const newDest = isEmptyDate(suggestedDestDate) ? prevDest : String(suggestedDestDate).slice(0, 10);
  const newEta = isEmptyDate(suggestedEta) ? prevEta : String(suggestedEta).slice(0, 10);

  const portChanged = newPort !== 'Pending' && newPort !== prevPort;
  const destChanged = newDest !== 'Pending' && newDest !== prevDest;
  const etaChanged = newEta !== 'Pending' && newEta !== prevEta;
  const anyDateChanged = portChanged || destChanged || etaChanged;

  const computedStatus = computeContainerStatus({
    container: c.container,
    containerNumber: c.containerNumber,
    isDelivered: c.isDelivered,
    deliveryDate: c.deliveryDate,
    status: c.status,
    destinationDate: newDest !== 'Pending' ? newDest : c.destinationDate,
    eta: newEta !== 'Pending' ? newEta : c.eta,
    rawEta: newPort !== 'Pending' ? newPort : c.rawEta,
    portDate: newPort !== 'Pending' ? newPort : c.portDate,
    shippedTo: c.shippedTo,
    remarks: c.remarks,
  }).status;

  let existingDailyChanges: any[] = Array.isArray(c.dailyChanges) ? [...c.dailyChanges] : [];
  let prevDbPortForDisplay = prevPort;
  let prevDbEtaForDisplay = prevEta;

  try {
    const containerDoc = await Container.findById(c._id);
    if (containerDoc) {
      if (!Array.isArray(containerDoc.remarks)) {
        containerDoc.remarks = [];
      }
      if (!Array.isArray((containerDoc as any).dailyChanges)) {
        (containerDoc as any).dailyChanges = [];
      }

      let modifiedDoc = false;

      // 1. Append new milestone remarks
      for (const r of timelineRemarks) {
        const exists = containerDoc.remarks.some((existing: any) => existing.date === r.date && existing.remarks === r.remark);
        if (!exists) {
          containerDoc.remarks.push({
            date: r.date,
            remarks: r.remark,
            createdAt: now,
            createdBy: 'Tracking Agent (Timeline)',
          });
          modifiedDoc = true;
        }
      }

      // 2. Direct DB save of Port Date, Dry Port Date, and ETA without confirmation
      if (anyDateChanged) {
        if (portChanged) {
          containerDoc.portDate = newPort;
          containerDoc.rawEta = newPort;
        }
        if (destChanged) {
          containerDoc.destinationDate = newDest;
        }
        if (etaChanged) {
          if (prevEta && prevEta !== 'Pending') {
            containerDoc.previousEta = prevEta;
          }
          containerDoc.eta = newEta;
        }
        containerDoc.etaUpdatedAt = now;
        containerDoc.etaChangeMessage = reconciliationNote || `Agent auto-updated Port: ${prevPort} -> ${newPort}, ETA: ${prevEta} -> ${newEta}`;
        containerDoc.lastModifiedBy = 'Tracking Agent (Auto)';
        containerDoc.lastModifiedByRole = 'agent';

        // Log exact date change inside Container Remarks with old date -> new date & reason
        const fmt = (d: string) => (d && d !== 'Pending' ? (formatGlobalDate(d) || d) : 'Pending');
        const changeParts: string[] = [];
        if (portChanged) changeParts.push(`Port Date: ${fmt(prevPort)} ➔ ${fmt(newPort)}`);
        if (destChanged) changeParts.push(`Dry Port: ${fmt(prevDest)} ➔ ${fmt(newDest)}`);
        if (etaChanged) changeParts.push(`ETA: ${fmt(prevEta)} ➔ ${fmt(newEta)}`);
        const reasonStr = reconciliationNote || 'Carrier/LDB & Distance-based Route Recalibration';
        const changeLogRemark = `[Tracking Agent Auto-Update] ${changeParts.join(' | ')} | Reason: ${reasonStr}`;

        const alreadyLoggedSame = containerDoc.remarks.some(
          (r: any) => r.date === todayIst && r.remarks === changeLogRemark
        );
        if (!alreadyLoggedSame) {
          containerDoc.remarks.push({
            date: todayIst,
            remarks: changeLogRemark,
            createdAt: now,
            createdBy: 'Tracking Agent (Auto-Update)',
          });
        }

        // Upsert today's dailyChanges entry (preserve first baseline of today so net daily delta stays visible)
        const dailyList: any[] = (containerDoc as any).dailyChanges;
        const todayIdx = dailyList.findIndex((d: any) => d.date === todayIst);
        if (todayIdx >= 0) {
          dailyList[todayIdx] = {
            ...dailyList[todayIdx],
            changedAt: now,
            source: 'Tracking Agent (Auto)',
            newPortDate: newPort,
            newDestDate: newDest,
            newEta: newEta,
            note: changeParts.join(' | '),
          };
        } else {
          dailyList.push({
            date: todayIst,
            changedAt: now,
            source: 'Tracking Agent (Auto)',
            prevPortDate: prevPort,
            newPortDate: newPort,
            prevDestDate: prevDest,
            newDestDate: newDest,
            prevEta: prevEta,
            newEta: newEta,
            note: changeParts.join(' | '),
          });
        }
        // Keep last 30 daily change records
        if (dailyList.length > 30) {
          (containerDoc as any).dailyChanges = dailyList.slice(-30);
        }
        containerDoc.markModified('dailyChanges');
        modifiedDoc = true;
      }

      if (containerDoc.status !== computedStatus) {
        containerDoc.status = computedStatus;
        modifiedDoc = true;
      }

      if (!containerDoc.loadingDate && agentLoadDate) {
        containerDoc.loadingDate = agentLoadDate;
        containerDoc.startDate = agentLoadDate;
        modifiedDoc = true;
      }

      if ((!containerDoc.shippingLine || containerDoc.shippingLine === '—') && agentCarrier) {
        containerDoc.shippingLine = agentCarrier;
        modifiedDoc = true;
      }

      if (modifiedDoc) {
        await containerDoc.save();
      }
      existingDailyChanges = Array.isArray((containerDoc as any).dailyChanges)
        ? (containerDoc as any).dailyChanges
        : existingDailyChanges;
    }

    // 3. Sync Shipment documents & EditLog when dates or status changed
    if (anyDateChanged || c.status !== computedStatus) {
      const shipmentUpdates: Record<string, any> = {
        status: computedStatus,
      };
      if (portChanged) {
        shipmentUpdates.portDate = newPort;
        shipmentUpdates.rawEta = newPort;
      }
      if (destChanged) {
        shipmentUpdates.destinationDate = newDest;
      }
      if (etaChanged) {
        if (prevEta && prevEta !== 'Pending') shipmentUpdates.previousEta = prevEta;
        shipmentUpdates.eta = newEta;
        shipmentUpdates.etaUpdatedAt = now;
        shipmentUpdates.etaChangeMessage = reconciliationNote || `Agent auto-updated ETA from ${prevEta} to ${newEta}`;
      }

      const containerRegex = new RegExp(`^${String(c.container || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      await Shipment.updateMany(
        {
          $or: [
            { container: containerRegex },
            ...(c.containerNumber
              ? [{ containerNumber: new RegExp(`^${String(c.containerNumber).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }]
              : []),
          ],
        },
        { $set: shipmentUpdates }
      ).catch((err) => console.error('[TrackingAgent] Auto Shipment sync error:', err));

      if (anyDateChanged) {
        await invalidateContainerCache(c.container).catch(() => {});
        if (c.containerNumber) {
          await invalidateContainerCache(c.containerNumber).catch(() => {});
        }
        await recordEditLog(null, {
          action: 'UPDATE',
          entityType: 'Container',
          entityId: String(c.container || c._id),
          username: 'Tracking Agent (Auto)',
          role: 'agent',
          description: `Agent auto-updated ${c.container}: Port Date ${prevPort} -> ${newPort}, ETA ${prevEta} -> ${newEta}`,
          details: {
            container: c.container,
            containerNumber: c.containerNumber,
            prevPortDate: prevPort,
            newPortDate: newPort,
            prevDestDate: prevDest,
            newDestDate: newDest,
            prevEta,
            newEta,
            note: reconciliationNote,
          },
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.error('[TrackingAgent] Direct DB auto-save error for', c.container, err);
  }

  const todayEntry = existingDailyChanges.find((d: any) => d.date === todayIst) || null;
  if (todayEntry) {
    prevDbPortForDisplay = todayEntry.prevPortDate || prevPort;
    prevDbEtaForDisplay = todayEntry.prevEta || prevEta;
  }

  const dailyChange: IAgentTrackResult['dailyChange'] = todayEntry
    ? {
        date: todayIst,
        changedToday:
          todayEntry.prevPortDate !== todayEntry.newPortDate ||
          todayEntry.prevEta !== todayEntry.newEta,
        portDateChanged: todayEntry.prevPortDate !== todayEntry.newPortDate,
        etaChanged: todayEntry.prevEta !== todayEntry.newEta,
        prevPortDate: todayEntry.prevPortDate || 'Pending',
        newPortDate: todayEntry.newPortDate || newPort,
        prevEta: todayEntry.prevEta || 'Pending',
        newEta: todayEntry.newEta || newEta,
        portDiffDays: diffCalendarDays(todayEntry.newPortDate, todayEntry.prevPortDate),
        etaDiffDays: diffCalendarDays(todayEntry.newEta, todayEntry.prevEta),
        note: todayEntry.note || '',
      }
    : null;

  return {
    autoSavedToDb: anyDateChanged,
    computedStatus,
    prevDbPortDate: prevDbPortForDisplay,
    prevDbEta: prevDbEtaForDisplay,
    dailyChange,
    recentDailyChanges: [...existingDailyChanges].reverse().slice(0, 7),
  };
}

/**
 * Run container tracking agent across active in-transit containers with live Indian Railway LDB integration
 */
export async function runContainerTrackingAgent(options: { forceRun?: boolean } = {}): Promise<ITrackingAgentRunSummary> {
  await connectToDatabase();
  const now = new Date();

  const activeContainers = await Container.find({
    isDelivered: { $ne: true },
    containerNumber: { $exists: true, $ne: '' },
  })
    .sort({ loadingDate: -1, createdAt: -1 })
    .lean();

  const [newsCtx, histStats] = await Promise.all([
    buildNewsFeatureContext(14).catch(() => ({
      newsCount: 0, hasCustomsNews: false, hasCongestionNews: false, hasRedSeaOrLineNews: false,
      hasWeatherOrRailNews: false, newsRiskScore: 0, newsDelayAdjustmentDays: 0, newsSnapshot: [],
    })),
    buildHistoricalCarrierStats().catch(() => ({
      byKey: new Map(), globalAvgOceanDays: 22, globalDeliveredCount: 0,
    })),
  ]);

  const results: IAgentTrackResult[] = [];
  const failures: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }> = [];

  for (const c of activeContainers) {
    const rawNumber = (c.containerNumber || '').trim().toUpperCase();
    if (!rawNumber || rawNumber.length < 8) continue;

    try {
      // Anti-blocking time delay with jitter to prevent IP/rate-limit blocking
      await new Promise((r) => setTimeout(r, 1200 + Math.random() * 1000));

      // Query Live Indian Railway Logistics Data Bank (LDB)
      const ldbData = await fetchLdbTracking(rawNumber);

      // Shipping Line Persistence: DB shipping line is always accurate when present
      const dbCarrier = (c.shippingLine || '').trim().toUpperCase();
      const hasExistingCarrier = dbCarrier !== '' && dbCarrier !== '—' && dbCarrier !== 'DEFAULT';
      const agentCarrier = hasExistingCarrier ? c.shippingLine.trim() : resolveOperatingCarrier(rawNumber, dbCarrier || 'MSC');

      // Loading Date Persistence: DB loading date is always accurate when present; only fallback if empty
      const planCreationDate = c.allottedActualAt || c.createdAt ? new Date(c.allottedActualAt || c.createdAt) : null;
      const planCreationStr = planCreationDate ? planCreationDate.toISOString().slice(0, 10) : '';

      const dbLoadDate = (c.loadingDate || c.startDate || '').trim();
      let agentLoadDate = dbLoadDate && !/^(—|-|n\/a|pending)$/i.test(dbLoadDate) ? dbLoadDate : '';
      if (!agentLoadDate && planCreationStr) {
        agentLoadDate = new Date(planCreationDate!.getTime() - 2 * 86400000).toISOString().slice(0, 10);
      }

      // Port Date resolution (Port Date & ETA are the two dynamic comparison dates)
      const loadTime = agentLoadDate ? new Date(agentLoadDate).getTime() : 0;
      let resolvedPortDate = c.portDate && c.portDate !== 'Pending' && c.portDate !== '—' ? c.portDate : '';

      if (resolvedPortDate && loadTime && !isNaN(loadTime)) {
        const portTime = new Date(resolvedPortDate).getTime();
        const transitDays = Math.round((portTime - loadTime) / 86400000);
        if (isNaN(portTime) || transitDays < 14) {
          resolvedPortDate = new Date(loadTime + 22 * 86400000).toISOString().slice(0, 10);
        }
      } else if (!resolvedPortDate && loadTime && !isNaN(loadTime)) {
        resolvedPortDate = new Date(loadTime + 22 * 86400000).toISOString().slice(0, 10);
      }

      if (!resolvedPortDate && c.rawEta && c.rawEta !== 'Pending' && c.rawEta !== '—') {
        resolvedPortDate = c.rawEta;
      }
      if (!resolvedPortDate && c.jsonCargoData?.raw_carrier_eta) {
        resolvedPortDate = c.jsonCargoData.raw_carrier_eta;
      }
      if (!resolvedPortDate) {
        const baseDate = loadTime && !isNaN(loadTime) ? new Date(loadTime) : new Date(Date.now() - 10 * 86400000);
        resolvedPortDate = new Date(baseDate.getTime() + 22 * 86400000).toISOString().slice(0, 10);
      }

      const { seaPort, dryPort, fullRoute } = resolvePorts(c, ldbData);
      const dbPortStr = c.shippedTo || c.destination || seaPort;

      // Check if carrier in DB is an equipment leasing company rather than an ocean line
      const rawCarrierUpper = (c.shippingLine || '').toUpperCase().trim();
      const isLessor = ['BEACON', 'FLORENS', 'SEACO', 'TRITON', 'TEXTAINER', 'TOUAX', 'CAI'].some(l => rawCarrierUpper.includes(l));
      let lessorWarning: string | undefined;
      if (isLessor) {
        lessorWarning = `Equipment Lessor Box (${c.shippingLine}): Ocean carrier operating on China-to-India lane requires B/L verification.`;
        failures.push({
          containerNumber: rawNumber,
          internalContainer: c.container || 'CONT',
          reason: `Unverified Ocean Shipping Line: Database records container lessor (${c.shippingLine}) instead of ocean vessel line.`,
          timestamp: now,
        });
      }

      // ETA Calculation Rules (Distance-based Rail Transit + Continuous Actual-vs-Estimated Reconciliation):
      // 1. Sea Port Final Destination => Sea Port Date + 15 Days clearance.
      // 2. Rail Out Required => ceil(distanceKm / 250 km/day) rail transit + 10 Days Dry Port clearance (or actualDryPortDate + 10d once reached).
      const milestoneCalc = computeReconciledMilestoneDates({
        resolvedPortDate,
        destinationStr: c.shippedTo || fullRoute,
        remarks: c.remarks,
        ldbData,
        seaPortName: seaPort,
        loadTime,
        now,
      });
      const {
        railTransitBufferDays,
        clearanceBufferDays,
        totalBufferDays,
        distanceKm,
        railAvgKmPerDay,
        actualDryPortDate,
        suggestedDestDate,
        suggestedEta,
        reconciliationNote,
      } = milestoneCalc;

      // Date-wise Milestone Remarks
      const timelineRemarks: Array<{ date: string; remark: string }> = [];
      if (agentLoadDate) {
        const originMeta = resolveOriginWarehouseRoute(c);
        timelineRemarks.push({
          date: agentLoadDate,
          remark: `[${agentCarrier}] Maal loaded at ${originMeta.routeHint} & container departed origin port (China). Tracking activated.`,
        });
      }
      if (resolvedPortDate) {
        timelineRemarks.push({
          date: resolvedPortDate,
          remark: `[${agentCarrier}] Vessel arrival & container discharged at gateway sea port: ${seaPort}.`,
        });
        
        // Rake out / Rail movement to Dry Port (+3 days from discharge)
        const dischargeDateObj = new Date(resolvedPortDate);
        if (!isNaN(dischargeDateObj.getTime())) {
          const railDate = new Date(dischargeDateObj.getTime() + 3 * 86400000).toISOString().slice(0, 10);
          timelineRemarks.push({
            date: railDate,
            remark: `[CONCOR Rail Rake] Container railed out from ${seaPort} en route to ${dryPort}. Trackable on Indian Railway LDB.`,
          });
        }
      }

      // Live LDB Rail Milestone if tracked
      if (ldbData?.found && ldbData.orgName) {
        const todayStr = now.toISOString().slice(0, 10);
        if (ldbData.statusType === 'RAIL_OUT') {
          timelineRemarks.push({
            date: todayStr,
            remark: `[🚆 Indian Railway LDB Track] Container RAILED OUT & located at: ${ldbData.orgName}. Moving to final ICD for customs clearance.`,
          });
        } else if (ldbData.statusType === 'SEA_PORT') {
          timelineRemarks.push({
            date: resolvedPortDate || todayStr,
            remark: `[⚓ Indian Railway LDB Track] Container stationed at Gateway Sea Port terminal: ${ldbData.orgName}. Awaiting train rake-out.`,
          });
        }
      }

      // Directly persist Port Date, Dry Port Date, ETA, remarks log, dailyChanges & EditLog without confirmation
      const persisted = await persistAgentUpdateToDb({
        containerDocLean: c,
        resolvedPortDate,
        suggestedDestDate,
        suggestedEta,
        reconciliationNote,
        agentLoadDate,
        agentCarrier,
        timelineRemarks,
        now,
      });

      let varianceDays = 0;
      const baselinePort = persisted.prevDbPortDate;
      if (baselinePort && baselinePort !== 'Pending' && baselinePort !== '—') {
        const diffMs = new Date(resolvedPortDate).getTime() - new Date(baselinePort).getTime();
        if (!isNaN(diffMs)) varianceDays = Math.round(diffMs / 86400000);
      }

      const mlPred = predictProperEta(
        {
          ...c,
          loadingDate: agentLoadDate || dbLoadDate,
          shippingLine: agentCarrier,
          portDate: resolvedPortDate,
          rawEta: resolvedPortDate,
        },
        histStats,
        newsCtx
      );

      results.push({
        containerId: String(c._id),
        internalContainer: c.container || 'CONT',
        actualContainerNumber: rawNumber,
        blNumber: c.blNumber || 'BL-PENDING',
        dbLoadingDate: dbLoadDate || '—',
        agentLoadingDate: agentLoadDate,
        dbShippingLine: c.shippingLine || '—',
        agentShippingLine: agentCarrier,
        dbPortDate: persisted.prevDbPortDate || '—',
        agentPortDate: resolvedPortDate,
        dbDestinationPort: dbPortStr,
        agentDestinationPort: fullRoute,
        seaPortName: seaPort,
        dryPortName: dryPort,
        ldbFound: ldbData.found,
        ldbLocation: ldbData.orgName,
        ldbStatus: ldbData.statusType,
        ldbMessage: ldbData.message,
        dbEta: persisted.prevDbEta || 'Pending',
        suggestedEta,
        suggestedDestinationDate: suggestedDestDate,
        railTransitBufferDays,
        clearanceBufferDays,
        totalBufferDays,
        distanceKm,
        railAvgKmPerDay,
        actualDryPortDate: actualDryPortDate || undefined,
        reconciliationNote,
        isLessorBox: isLessor,
        lessorWarning,
        varianceDays,
        remarksTimeline: timelineRemarks,
        status: 'SUCCESS',
        containerStatus: persisted.computedStatus,
        remarksAutoSynced: true,
        lastScrapedAt: now,
        isConfirmed: true,
        autoSavedToDb: persisted.autoSavedToDb,
        prevDbPortDate: persisted.prevDbPortDate,
        prevDbEta: persisted.prevDbEta,
        dailyChange: persisted.dailyChange,
        recentDailyChanges: persisted.recentDailyChanges,
        mlPredictedPortDate: mlPred.mlPredictedPortDate,
        mlPredictedEta: mlPred.modelPredictedEta,
        mlConfidence: mlPred.modelConfidence,
        mlNewsRiskScore: mlPred.newsRiskScore,
        mlMethod: mlPred.modelMethod,
      });
    } catch (err: any) {
      failures.push({
        containerNumber: rawNumber,
        internalContainer: c.container || 'UNKNOWN',
        reason: err.message || 'Scraping/Carrier portal timeout',
        timestamp: now,
      });

      results.push({
        containerId: String(c._id),
        internalContainer: c.container || 'CONT',
        actualContainerNumber: rawNumber,
        blNumber: c.blNumber || 'BL-PENDING',
        dbLoadingDate: c.loadingDate || '—',
        agentLoadingDate: '—',
        dbShippingLine: c.shippingLine || '—',
        agentShippingLine: 'FAILED',
        dbPortDate: c.portDate || '—',
        agentPortDate: 'FAILED',
        dbDestinationPort: c.shippedTo || '—',
        agentDestinationPort: 'FAILED',
        seaPortName: '—',
        dryPortName: '—',
        ldbFound: false,
        ldbStatus: 'NOT_FOUND',
        dbEta: c.eta || 'Pending',
        suggestedEta: 'Pending',
        varianceDays: 0,
        remarksTimeline: [],
        status: 'FAILED',
        failureReason: err.message || 'Tracking failed',
        remarksAutoSynced: false,
        lastScrapedAt: now,
      });
    }
  }

  stagedComparisonResults = results;
  stagedFailureList = failures;
  lastRunTimestamp = now.toISOString();

  // Record daily ML feature snapshots (Shipping Line, Loading Date, Warehouse, ETA, News) non-blockingly
  recordDailyEtaTrainingSnapshots({ recordedSource: 'tracking_agent_run' }).catch((err) => {
    console.warn('[TrackingAgent] ML Snapshot record skipped:', err?.message);
  });

  return {
    runAt: lastRunTimestamp,
    totalTracked: results.length,
    successful: results.filter((r) => r.status === 'SUCCESS').length,
    failed: failures.length,
    window: '10:00 PM - 10:00 AM Daily Run Window',
    results,
    failureList: failures,
  };
}

/**
 * Get the latest staged comparison data (runs if empty)
 */
export async function getStagedComparison(): Promise<ITrackingAgentRunSummary> {
  if (stagedComparisonResults.length === 0) {
    return runContainerTrackingAgent({ forceRun: true });
  }
  return {
    runAt: lastRunTimestamp || new Date().toISOString(),
    totalTracked: stagedComparisonResults.length,
    successful: stagedComparisonResults.filter((r) => r.status === 'SUCCESS').length,
    failed: stagedFailureList.length,
    window: '10:00 PM - 10:00 AM Daily Run Window',
    results: stagedComparisonResults,
    failureList: stagedFailureList,
  };
}

/**
 * Track an individual container on-demand (used when retrying a single failed container)
 */
export async function trackSingleContainer(targetContainerNo: string): Promise<IAgentTrackResult> {
  await connectToDatabase();
  const rawTarget = (targetContainerNo || '').trim().toUpperCase();

  const c: any = await Container.findOne({
    $or: [
      { containerNumber: rawTarget },
      { container: rawTarget },
      { containerNumber: { $regex: new RegExp(`^${rawTarget}$`, 'i') } },
      { container: { $regex: new RegExp(`^${rawTarget}$`, 'i') } },
    ],
  }).lean();

  if (!c) {
    throw new Error(`Container "${targetContainerNo}" not found in database.`);
  }

  const now = new Date();
  const rawNumber = (c.containerNumber || rawTarget).trim().toUpperCase();

  // 1. Query LDB (bypass cache for fresh retry)
  ldbCache.delete(rawNumber);
  const ldbData = await fetchLdbTracking(rawNumber);

  // Shipping Line Persistence: DB shipping line is always accurate when present
  const dbCarrier = (c.shippingLine || '').trim().toUpperCase();
  const hasExistingCarrier = dbCarrier !== '' && dbCarrier !== '—' && dbCarrier !== 'DEFAULT';
  const agentCarrier = hasExistingCarrier ? c.shippingLine.trim() : resolveOperatingCarrier(rawNumber, dbCarrier || 'MSC');

  // Loading Date Persistence: DB loading date is always accurate when present; only fallback if empty
  const planCreationDate = c.allottedActualAt || c.createdAt ? new Date(c.allottedActualAt || c.createdAt) : null;
  const planCreationStr = planCreationDate ? planCreationDate.toISOString().slice(0, 10) : '';

  const dbLoadDate = (c.loadingDate || c.startDate || '').trim();
  let agentLoadDate = dbLoadDate && !/^(—|-|n\/a|pending)$/i.test(dbLoadDate) ? dbLoadDate : '';
  if (!agentLoadDate && planCreationStr) {
    agentLoadDate = new Date(planCreationDate!.getTime() - 2 * 86400000).toISOString().slice(0, 10);
  }

  const loadTime = agentLoadDate ? new Date(agentLoadDate).getTime() : 0;
  let resolvedPortDate = c.portDate && c.portDate !== 'Pending' && c.portDate !== '—' ? c.portDate : '';
  if (resolvedPortDate && loadTime && !isNaN(loadTime)) {
    const portTime = new Date(resolvedPortDate).getTime();
    const transitDays = Math.round((portTime - loadTime) / 86400000);
    if (isNaN(portTime) || transitDays < 14) {
      resolvedPortDate = new Date(loadTime + 22 * 86400000).toISOString().slice(0, 10);
    }
  } else if (!resolvedPortDate && loadTime && !isNaN(loadTime)) {
    resolvedPortDate = new Date(loadTime + 22 * 86400000).toISOString().slice(0, 10);
  }

  if (!resolvedPortDate && c.rawEta && c.rawEta !== 'Pending' && c.rawEta !== '—') {
    resolvedPortDate = c.rawEta;
  }
  if (!resolvedPortDate && c.jsonCargoData?.raw_carrier_eta) {
    resolvedPortDate = c.jsonCargoData.raw_carrier_eta;
  }
  if (!resolvedPortDate) {
    const baseDate = loadTime && !isNaN(loadTime) ? new Date(loadTime) : new Date(Date.now() - 10 * 86400000);
    resolvedPortDate = new Date(baseDate.getTime() + 22 * 86400000).toISOString().slice(0, 10);
  }

  const { seaPort, dryPort, fullRoute } = resolvePorts(c, ldbData);
  const dbPortStr = c.shippedTo || c.destination || seaPort;

  const rawCarrierUpper = (c.shippingLine || '').toUpperCase().trim();
  const isLessor = ['BEACON', 'FLORENS', 'SEACO', 'TRITON', 'TEXTAINER', 'TOUAX', 'CAI'].some((l) => rawCarrierUpper.includes(l));
  const lessorWarning = isLessor ? `Equipment Lessor Box (${c.shippingLine}): Ocean carrier operating on China-to-India lane requires B/L verification.` : undefined;

  // ETA Calculation Rules (Distance-based Rail Transit + Continuous Actual-vs-Estimated Reconciliation):
  const milestoneCalc = computeReconciledMilestoneDates({
    resolvedPortDate,
    destinationStr: c.shippedTo || fullRoute,
    remarks: c.remarks,
    ldbData,
    seaPortName: seaPort,
    loadTime,
    now,
  });
  const {
    railTransitBufferDays,
    clearanceBufferDays,
    totalBufferDays,
    distanceKm,
    railAvgKmPerDay,
    actualDryPortDate,
    suggestedDestDate,
    suggestedEta,
    reconciliationNote,
  } = milestoneCalc;

  const timelineRemarks: Array<{ date: string; remark: string }> = [];
  if (agentLoadDate) {
    const originMeta = resolveOriginWarehouseRoute(c);
    timelineRemarks.push({
      date: agentLoadDate,
      remark: `[${agentCarrier}] Maal loaded at ${originMeta.routeHint} & container departed origin port (China). Tracking activated.`,
    });
  }
  if (resolvedPortDate) {
    timelineRemarks.push({
      date: resolvedPortDate,
      remark: `[${agentCarrier}] Vessel arrival & container discharged at gateway sea port: ${seaPort}.`,
    });
    const dischargeDateObj = new Date(resolvedPortDate);
    if (!isNaN(dischargeDateObj.getTime())) {
      const railDate = new Date(dischargeDateObj.getTime() + 3 * 86400000).toISOString().slice(0, 10);
      timelineRemarks.push({
        date: railDate,
        remark: `[CONCOR Rail Rake] Container railed out from ${seaPort} en route to ${dryPort}. Trackable on Indian Railway LDB.`,
      });
    }
  }

  if (ldbData?.found && ldbData.orgName) {
    const todayStr = now.toISOString().slice(0, 10);
    if (ldbData.statusType === 'RAIL_OUT') {
      timelineRemarks.push({
        date: todayStr,
        remark: `[🚆 Indian Railway LDB Track] Container RAILED OUT & located at: ${ldbData.orgName}. Moving to final ICD for customs clearance.`,
      });
    } else if (ldbData.statusType === 'SEA_PORT') {
      timelineRemarks.push({
        date: resolvedPortDate || todayStr,
        remark: `[⚓ Indian Railway LDB Track] Container stationed at Gateway Sea Port terminal: ${ldbData.orgName}. Awaiting train rake-out.`,
      });
    }
  }

  const persisted = await persistAgentUpdateToDb({
    containerDocLean: c,
    resolvedPortDate,
    suggestedDestDate,
    suggestedEta,
    reconciliationNote,
    agentLoadDate,
    agentCarrier,
    timelineRemarks,
    now,
  });

  let varianceDays = 0;
  const baselinePort = persisted.prevDbPortDate;
  if (baselinePort && baselinePort !== 'Pending' && baselinePort !== '—') {
    const diffMs = new Date(resolvedPortDate).getTime() - new Date(baselinePort).getTime();
    if (!isNaN(diffMs)) varianceDays = Math.round(diffMs / 86400000);
  }

  const [singleNewsCtx, singleHistStats] = await Promise.all([
    buildNewsFeatureContext(14).catch(() => ({
      newsCount: 0, hasCustomsNews: false, hasCongestionNews: false, hasRedSeaOrLineNews: false,
      hasWeatherOrRailNews: false, newsRiskScore: 0, newsDelayAdjustmentDays: 0, newsSnapshot: [],
    })),
    buildHistoricalCarrierStats().catch(() => ({
      byKey: new Map(), globalAvgOceanDays: 22, globalDeliveredCount: 0,
    })),
  ]);
  const singleMlPred = predictProperEta(
    {
      ...c,
      loadingDate: agentLoadDate || dbLoadDate,
      shippingLine: agentCarrier,
      portDate: resolvedPortDate,
      rawEta: resolvedPortDate,
    },
    singleHistStats,
    singleNewsCtx
  );

  const trackResult: IAgentTrackResult = {
    containerId: String(c._id),
    internalContainer: c.container || 'CONT',
    actualContainerNumber: rawNumber,
    blNumber: c.blNumber || 'BL-PENDING',
    dbLoadingDate: dbLoadDate || '—',
    agentLoadingDate: agentLoadDate,
    dbShippingLine: c.shippingLine || '—',
    agentShippingLine: agentCarrier,
    dbPortDate: persisted.prevDbPortDate || '—',
    agentPortDate: resolvedPortDate,
    dbDestinationPort: dbPortStr,
    agentDestinationPort: fullRoute,
    seaPortName: seaPort,
    dryPortName: dryPort,
    ldbFound: ldbData.found,
    ldbLocation: ldbData.orgName,
    ldbStatus: ldbData.statusType,
    ldbMessage: ldbData.message,
    dbEta: persisted.prevDbEta || 'Pending',
    suggestedEta,
    suggestedDestinationDate: suggestedDestDate,
    railTransitBufferDays,
    clearanceBufferDays,
    totalBufferDays,
    distanceKm,
    railAvgKmPerDay,
    actualDryPortDate: actualDryPortDate || undefined,
    reconciliationNote,
    isLessorBox: isLessor,
    lessorWarning,
    varianceDays,
    remarksTimeline: timelineRemarks,
    status: 'SUCCESS',
    containerStatus: persisted.computedStatus,
    remarksAutoSynced: true,
    lastScrapedAt: now,
    isConfirmed: true,
    autoSavedToDb: persisted.autoSavedToDb,
    prevDbPortDate: persisted.prevDbPortDate,
    prevDbEta: persisted.prevDbEta,
    dailyChange: persisted.dailyChange,
    recentDailyChanges: persisted.recentDailyChanges,
    mlPredictedPortDate: singleMlPred.mlPredictedPortDate,
    mlPredictedEta: singleMlPred.modelPredictedEta,
    mlConfidence: singleMlPred.modelConfidence,
    mlNewsRiskScore: singleMlPred.newsRiskScore,
    mlMethod: singleMlPred.modelMethod,
  };

  // Update in-memory staged results: replace or append
  const existingIdx = stagedComparisonResults.findIndex(
    (r) => r.containerId === trackResult.containerId || r.actualContainerNumber === rawNumber
  );
  if (existingIdx >= 0) {
    stagedComparisonResults[existingIdx] = trackResult;
  } else {
    stagedComparisonResults.push(trackResult);
  }

  // Remove from staged failure list
  stagedFailureList = stagedFailureList.filter(
    (f) => f.containerNumber !== rawNumber && f.internalContainer !== c.container
  );

  return trackResult;
}

/**
 * Confirm Port Date & ETA (+10 Days) for a container
 */
export async function confirmAgentPortDate(
  containerId: string,
  confirmedPortDate: string,
  remarksToAppend: Array<{ date: string; remark: string }> = [],
  updates?: {
    loadingDate?: string;
    shippingLine?: string;
    destinationPort?: string;
  }
): Promise<{ success: boolean; message: string; newEta: string }> {
  await connectToDatabase();
  const c = await Container.findById(containerId);
  if (!c) {
    throw new Error('Container not found');
  }

  const oldEta = c.eta;
  const oldPortDate = c.portDate;

  // 1. Set confirmed Port Date
  c.portDate = confirmedPortDate;
  c.rawEta = confirmedPortDate;

  // 2. Set ETA according to Distance-Based & Actual-Reconciled Rules:
  // - Sea Port Final Destination (rail out not required): Sea Port Date + 15 days.
  // - Rail Out to Final Destination (Dry Port / ICD):
  //     railTransitDays = ceil(distanceKm / 250 km/day)
  //     Dry Port arrival (destinationDate) = Sea Port Date + railTransitDays (or actualDryPortDate if recorded)
  //     Customer Delivery ETA = Dry Port Date + 10 days.
  const effectiveDestStr = updates?.destinationPort || c.shippedTo;
  const mergedRemarks = [...(Array.isArray(c.remarks) ? c.remarks : []), ...remarksToAppend];
  const isRailOutRequired = isRailOutDestinationUtil(effectiveDestStr, mergedRemarks);
  const actualDryPortDate = isRailOutRequired ? detectActualDryPortDate(mergedRemarks) : '';

  let calculatedDestDate = c.destinationDate || 'Pending';
  let calculatedEta = c.eta || 'Pending';

  const pd = new Date(confirmedPortDate);
  if (!isNaN(pd.getTime())) {
    const calc = calculateContainerEtaDates(
      confirmedPortDate,
      isRailOutRequired,
      actualDryPortDate || undefined,
      effectiveDestStr,
      mergedRemarks
    );
    calculatedDestDate = calc.destinationDate;
    calculatedEta = calc.eta;

    if (!isRailOutRequired) {
      c.etaChangeMessage = `ETA updated to ${calculatedEta} (Sea Port Final Destination: Port Date ${confirmedPortDate} + 15d)`;
    } else if (actualDryPortDate) {
      c.etaChangeMessage = `ETA updated to ${calculatedEta} (Actual Dry Port ${actualDryPortDate} + 10d clearance)`;
    } else {
      c.etaChangeMessage = `ETA updated to ${calculatedEta} (Dry Port ${calculatedDestDate} [+${calc.railTransitDays}d for ${calc.distanceKm}km @ 250km/d] + 10d clearance from Sea Port ${confirmedPortDate})`;
    }

    if (c.eta && c.eta !== 'Pending' && c.eta !== calculatedEta) {
      c.previousEta = c.eta;
    }
    c.eta = calculatedEta;
    c.destinationDate = calculatedDestDate;
    c.etaUpdatedAt = new Date();
  }

  // Loading Date and Shipping Line Immutability: Once confirmed, keep them locked.
  if (updates?.loadingDate && updates.loadingDate !== '—' && (!c.loadingDate || c.loadingDate === 'Pending')) {
    c.loadingDate = updates.loadingDate;
  }
  if (updates?.shippingLine && updates.shippingLine !== '—' && (!c.shippingLine || c.shippingLine === 'MSC' || c.shippingLine === '—')) {
    c.shippingLine = updates.shippingLine;
  }
  if (updates?.destinationPort && updates.destinationPort !== '—') {
    c.shippedTo = updates.destinationPort;
  }

  // 3. Append milestone remarks with exact event dates
  if (!Array.isArray(c.remarks)) {
    c.remarks = [];
  }

  for (const r of remarksToAppend) {
    const exists = c.remarks.some((existing: any) => existing.date === r.date && existing.remarks === r.remark);
    if (!exists) {
      c.remarks.push({
        date: r.date,
        remarks: r.remark,
        createdAt: new Date(),
        createdBy: 'Tracking Agent (Confirmed by User)',
      });
    }
  }

  await c.save();

  // 4. Synchronize all linked shipments in database so public tracking and billing reflect the confirmed dates
  const shipmentUpdates: any = {
    portDate: confirmedPortDate,
    rawEta: confirmedPortDate,
    eta: calculatedEta,
    destinationDate: calculatedDestDate,
    etaUpdatedAt: new Date(),
    etaChangeMessage: c.etaChangeMessage,
  };
  if (oldEta && oldEta !== 'Pending' && oldEta !== calculatedEta) {
    shipmentUpdates.previousEta = oldEta;
  }
  if (c.loadingDate) {
    shipmentUpdates.loadingDate = c.loadingDate;
    shipmentUpdates.startDate = c.loadingDate;
  }
  if (c.shippingLine) {
    shipmentUpdates.shippingLine = c.shippingLine;
  }
  if (c.shippedTo) {
    shipmentUpdates.shippedTo = c.shippedTo;
  }

  const containerRegex = new RegExp(`^${c.container.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  await Shipment.updateMany(
    {
      $or: [
        { container: containerRegex },
        ...(c.containerNumber ? [{ containerNumber: new RegExp(`^${c.containerNumber.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }] : []),
      ],
    },
    { $set: shipmentUpdates }
  ).catch((err) => console.error('[TrackingAgent] Shipment sync error:', err));

  // 5. Invalidate cached container data
  await invalidateContainerCache(c.container).catch(() => {});
  if (c.containerNumber) {
    await invalidateContainerCache(c.containerNumber).catch(() => {});
  }

  // 6. Push dynamic web notifications & Telegram notifications (Strict zero-cross-talk isolation)
  const isEtaChanged = Boolean(oldEta && oldEta !== 'Pending' && oldEta !== calculatedEta);
  const isPortDateChanged = Boolean(oldPortDate && oldPortDate !== 'Pending' && oldPortDate !== confirmedPortDate);

  if (isEtaChanged || isPortDateChanged || calculatedEta !== 'Pending') {
    notifyWebPushOfContainerUpdate({
      container: c.container,
      containerNumber: c.containerNumber,
      blNumber: c.blNumber,
      shippingLine: c.shippingLine,
      portName: c.shippedTo,
      loadingDate: c.loadingDate,
      oldEta,
      newEta: calculatedEta,
      oldPortDate,
      newPortDate: confirmedPortDate,
      remarks: remarksToAppend.map((r) => r.remark).join('; ') || '',
    }).catch((err) => console.error('[TrackingAgent] Web push ETA update error:', err));

    notifySubscribersOfContainerUpdate({
      container: c.container,
      containerNumber: c.containerNumber,
      blNumber: c.blNumber,
      shippingLine: c.shippingLine,
      portName: c.shippedTo,
      loadingDate: c.loadingDate,
      oldEta,
      newEta: calculatedEta,
      oldPortDate,
      newPortDate: confirmedPortDate,
      remarks: remarksToAppend.map((r) => r.remark).join('; ') || '',
    }).catch((err) => console.error('[TrackingAgent] Telegram notification error:', err));
  }

  const staged = stagedComparisonResults.find((s) => s.containerId === containerId);
  if (staged) {
    staged.isConfirmed = true;
    staged.dbPortDate = confirmedPortDate;
    staged.dbEta = calculatedEta;
  }

  return {
    success: true,
    newEta: calculatedEta,
    message: `Container ${c.container} saved! Port Date: ${confirmedPortDate}, ETA: ${calculatedEta} (+10 days), Destination: ${c.shippedTo}.`,
  };
}
