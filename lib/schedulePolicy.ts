import ApiUsageLog from '@/models/ApiUsageLog';
import WarehouseReceipt from '@/models/WarehouseReceipt';

const IST_OFFSET_MS = 330 * 60 * 1000;

export interface IstClock {
  nowUtc: Date;
  istDate: Date;
  istYmd: string;
  istHHMM: string;
  istHour: number;
  istMinute: number;
  istMinsOfDay: number;
  istDayOfWeek: number; // 0 = Sunday
}

export function getIstClock(now: Date = new Date()): IstClock {
  const istDate = new Date(now.getTime() + IST_OFFSET_MS);
  const istHour = istDate.getUTCHours();
  const istMinute = istDate.getUTCMinutes();
  return {
    nowUtc: now,
    istDate,
    istYmd: istDate.toISOString().slice(0, 10),
    istHHMM: istDate.toISOString().slice(11, 16),
    istHour,
    istMinute,
    istMinsOfDay: istHour * 60 + istMinute,
    istDayOfWeek: istDate.getUTCDay(),
  };
}

export function formatIstMins(totalMins: number): string {
  const m = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  const period = hh >= 12 ? 'PM' : 'AM';
  const hh12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${String(hh12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${period} IST`;
}

export function toIstHHMMFromDate(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(11, 16);
}

/**
 * 1. ML Auto-Tune Schedule:
 *    - Allowed ONLY between 10:00 PM (22:00) and 08:00 AM (08:00) IST
 *    - Interval: Strictly once every 30 minutes (29m jitter tolerance)
 */
export async function checkMlAutoTuneSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  if (options.bypass) {
    return { allowed: true, reason: 'Admin forced override', clock };
  }

  const inNightWindow = clock.istHour >= 22 || clock.istHour < 8;
  if (!inNightWindow) {
    return {
      allowed: false,
      reason: `ML Auto-Tune paused during daytime (runs every 30m only from 10:00 PM to 08:00 AM IST; current: ${formatIstMins(clock.istMinsOfDay)})`,
      clock,
    };
  }

  const latestMlRun: any = await ApiUsageLog.findOne({
    apiName: 'ml_cron_15m',
    status: 'success',
  })
    .sort({ createdAt: -1 })
    .select('createdAt')
    .lean();

  if (latestMlRun?.createdAt) {
    const elapsedMs = clock.nowUtc.getTime() - new Date(latestMlRun.createdAt).getTime();
    const minIntervalMs = 29 * 60 * 1000;
    if (elapsedMs < minIntervalMs) {
      const waitMin = Math.ceil((30 * 60 * 1000 - elapsedMs) / 60000);
      return {
        allowed: false,
        reason: `ML Auto-Tune 30-min interval cooldown active (next allowed in ~${Math.max(1, waitMin)} min)`,
        clock,
      };
    }
  }

  return { allowed: true, reason: 'Within 10:00 PM – 08:00 AM IST 30-min window', clock };
}

/**
 * 2. Customs / Warehouse Rules Bulk Recalculation Schedule:
 *    - Runs ONCE a week on SUNDAY (IST dayOfWeek === 0)
 */
export async function checkSundayCustomsSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  if (options.bypass) {
    return { allowed: true, reason: 'Admin/migration override', clock };
  }

  if (clock.istDayOfWeek !== 0) {
    return {
      allowed: false,
      reason: `Warehouse Customs Rules Sync runs weekly on Sunday IST (today is ${clock.istDate.toUTCString().slice(0, 3)})`,
      clock,
    };
  }

  // Compute start of current Sunday in UTC (00:00 IST)
  const istMidnightMs = Date.UTC(
    clock.istDate.getUTCFullYear(),
    clock.istDate.getUTCMonth(),
    clock.istDate.getUTCDate(),
    0,
    0,
    0
  ) - IST_OFFSET_MS;

  const alreadyRanToday: any = await ApiUsageLog.findOne({
    apiName: 'cron_12am_routine',
    status: 'success',
    createdAt: { $gte: new Date(istMidnightMs) },
  })
    .select('createdAt')
    .lean();

  if (alreadyRanToday) {
    return {
      allowed: false,
      reason: `Weekly Sunday Customs Rules Sync already completed today (${clock.istYmd})`,
      clock,
    };
  }

  return { allowed: true, reason: 'Sunday weekly Customs Rules update due', clock };
}

/**
 * 3. ETA Tracking Agent Schedule:
 *    - Allowed ONLY between 10:00 PM (22:00) and 10:00 AM (10:00) IST
 *    - Strictly MAX 2 checks inside that overnight 12-hour window (>= 4h gap between check #1 and #2)
 */
export async function checkTrackingAgentSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  if (options.bypass) {
    return { allowed: true, runsInWindow: 0, reason: 'Admin forced override', clock };
  }

  const inOvernightWindow = clock.istHour >= 22 || clock.istHour < 10;
  if (!inOvernightWindow) {
    return {
      allowed: false,
      runsInWindow: 0,
      reason: `ETA Tracking Agent paused during 10:00 AM – 10:00 PM IST (runs 2x only between 10:00 PM and 10:00 AM IST; current: ${formatIstMins(clock.istMinsOfDay)})`,
      clock,
    };
  }

  // Start of current 22:00 IST -> 10:00 IST window
  const windowBaseIst = new Date(clock.istDate.getTime());
  if (clock.istHour < 10) {
    windowBaseIst.setUTCDate(windowBaseIst.getUTCDate() - 1);
  }
  const windowStartUtcMs =
    Date.UTC(
      windowBaseIst.getUTCFullYear(),
      windowBaseIst.getUTCMonth(),
      windowBaseIst.getUTCDate(),
      22,
      0,
      0
    ) - IST_OFFSET_MS;

  const windowRuns = await ApiUsageLog.find({
    apiName: 'tracking_agent_cron',
    status: 'success',
    createdAt: { $gte: new Date(windowStartUtcMs) },
  })
    .sort({ createdAt: -1 })
    .select('createdAt')
    .lean();

  if (windowRuns.length >= 2) {
    return {
      allowed: false,
      runsInWindow: windowRuns.length,
      reason: `ETA Tracking Agent already completed 2/2 checks for tonight's 10:00 PM – 10:00 AM IST window`,
      clock,
    };
  }

  if (windowRuns.length === 1 && windowRuns[0]?.createdAt) {
    const elapsedMs = clock.nowUtc.getTime() - new Date(windowRuns[0].createdAt).getTime();
    const minSpacingMs = 4 * 60 * 60 * 1000;
    if (elapsedMs < minSpacingMs) {
      const waitMin = Math.ceil((minSpacingMs - elapsedMs) / 60000);
      return {
        allowed: false,
        runsInWindow: windowRuns.length,
        reason: `ETA Tracking Agent check #2 spaced >= 4h after check #1 (next check allowed in ~${waitMin} min)`,
        clock,
      };
    }
  }

  return {
    allowed: true,
    runsInWindow: windowRuns.length,
    reason: `Overnight check #${windowRuns.length + 1}/2 allowed (10:00 PM – 10:00 AM IST)`,
    clock,
  };
}

function parsePortalTimestampIstMins(rawCst: string): number | null {
  const m = String(rawCst || '').trim().match(/(\d{4}-\d{2}-\d{2})[T\s](\d{2}):(\d{2})/);
  if (!m) return null;
  const utcMs = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00+08:00`);
  if (isNaN(utcMs)) return null;
  const ist = new Date(utcMs + IST_OFFSET_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/**
 * 4. China Warehouse API Sync Schedule (ALL IST):
 *    - Frequency: Once every 1 hour (58m jitter tolerance)
 *    - Start time: max(10:00 AM IST, firstReceiptEntryLogIST)
 *    - Stop time:  min(10:00 PM IST, max(7:00 PM IST, lastReceiptEntryLogIST))
 *      (Hard stop: never checks after 10:00 PM IST!)
 */
export async function computeChinaSyncWindowIst(): Promise<{
  startMinsIST: number;
  stopMinsIST: number;
  firstEntryLogMinsIST: number | null;
  lastEntryLogMinsIST: number | null;
  startLabel: string;
  stopLabel: string;
}> {
  const FLOOR_START_MINS = 10 * 60; // 10:00 AM IST
  const CEIL_START_MINS = 12 * 60;  // Safe bootstrap cap if today/recent logs were delayed
  const FLOOR_STOP_MINS = 19 * 60;  // 07:00 PM IST
  const HARD_CAP_STOP_MINS = 22 * 60; // 10:00 PM IST

  const lookbackDate = new Date(Date.now() - 14 * 86400 * 1000);
  const recentReceipts = await WarehouseReceipt.find({
    chinaId: { $exists: true, $ne: '' },
    createdAt: { $gte: lookbackDate },
  })
    .sort({ createdAt: -1 })
    .limit(400)
    .select('createdAt chinaRawDate')
    .lean();

  const entryMinsList: number[] = [];
  for (const r of recentReceipts as any[]) {
    const portalMins = r.chinaRawDate ? parsePortalTimestampIstMins(r.chinaRawDate) : null;
    if (portalMins !== null && portalMins >= 8 * 60 && portalMins <= 23 * 60 + 59) {
      entryMinsList.push(portalMins);
      continue;
    }
    if (r.createdAt) {
      const dIst = new Date(new Date(r.createdAt).getTime() + IST_OFFSET_MS);
      const mins = dIst.getUTCHours() * 60 + dIst.getUTCMinutes();
      // Ignore early-morning backfill syncs (< 09:30 IST) when estimating operating start
      if (mins >= 9 * 60 + 30) {
        entryMinsList.push(mins);
      }
    }
  }

  let firstEntryLogMinsIST: number | null = null;
  let lastEntryLogMinsIST: number | null = null;
  if (entryMinsList.length > 0) {
    firstEntryLogMinsIST = Math.min(...entryMinsList);
    lastEntryLogMinsIST = Math.max(...entryMinsList);
  }

  const rawStart = Math.max(FLOOR_START_MINS, firstEntryLogMinsIST ?? FLOOR_START_MINS);
  const startMinsIST = Math.min(CEIL_START_MINS, rawStart);

  // Stop = min(10:00 PM IST, max(7:00 PM IST, lastReceiptEntryLogIST))
  const candidateStop = Math.max(FLOOR_STOP_MINS, lastEntryLogMinsIST ?? FLOOR_STOP_MINS);
  const stopMinsIST = Math.min(HARD_CAP_STOP_MINS, candidateStop);

  return {
    startMinsIST,
    stopMinsIST,
    firstEntryLogMinsIST,
    lastEntryLogMinsIST,
    startLabel: formatIstMins(startMinsIST),
    stopLabel: formatIstMins(stopMinsIST),
  };
}

export async function checkChinaSyncSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  const windowInfo = await computeChinaSyncWindowIst().catch(() => ({
    startMinsIST: 10 * 60,
    stopMinsIST: 19 * 60,
    firstEntryLogMinsIST: null,
    lastEntryLogMinsIST: null,
    startLabel: '10:00 AM IST',
    stopLabel: '07:00 PM IST',
  }));

  if (options.bypass) {
    return { allowed: true, reason: 'Manual/Admin override', clock, windowInfo };
  }

  if (clock.istMinsOfDay < windowInfo.startMinsIST || clock.istMinsOfDay > windowInfo.stopMinsIST) {
    return {
      allowed: false,
      reason: `China Warehouse API Sync paused outside operating window (${windowInfo.startLabel} – ${windowInfo.stopLabel}; current: ${formatIstMins(clock.istMinsOfDay)})`,
      clock,
      windowInfo,
    };
  }

  const lastHourlyRun: any = await ApiUsageLog.findOne({
    apiName: 'china_cron_1h',
    status: 'success',
  })
    .sort({ createdAt: -1 })
    .select('createdAt')
    .lean();

  if (lastHourlyRun?.createdAt) {
    const elapsedMs = clock.nowUtc.getTime() - new Date(lastHourlyRun.createdAt).getTime();
    const minIntervalMs = 58 * 60 * 1000;
    if (elapsedMs < minIntervalMs) {
      const waitMin = Math.ceil((60 * 60 * 1000 - elapsedMs) / 60000);
      return {
        allowed: false,
        reason: `China Warehouse hourly sync cooldown active (1 call/hour; next allowed in ~${Math.max(1, waitMin)} min)`,
        clock,
        windowInfo,
      };
    }
  }

  return {
    allowed: true,
    reason: `Within hourly China Sync window (${windowInfo.startLabel} – ${windowInfo.stopLabel})`,
    clock,
    windowInfo,
  };
}
