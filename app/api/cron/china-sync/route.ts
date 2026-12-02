import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { connectToDatabase } from '@/lib/mongodb';
import { isAdminAuthenticated } from '@/lib/auth';
import { runChinaWarehouseSync } from '@/lib/chinaSyncEngine';
import { checkChinaSyncSchedule } from '@/lib/schedulePolicy';
import ApiUsageLog from '@/models/ApiUsageLog';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleChinaSync(req);
}

export async function POST(req: NextRequest) {
  return handleChinaSync(req);
}

async function handleChinaSync(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = CONFIG.CRON_SECRET;
  const querySecret = req.nextUrl?.searchParams?.get('secret');
  const isVercelCron = req.headers.get('x-vercel-cron') === '1';
  const isAdmin = isAdminAuthenticated(req);

  const isAuthorized =
    isVercelCron ||
    authHeader === `Bearer ${cronSecret}` ||
    querySecret === cronSecret ||
    isAdmin;

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized cron execution' }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    await connectToDatabase();
    const forceParam = req.nextUrl?.searchParams?.get('force') === '1';
    const schedule = await checkChinaSyncSchedule({ bypass: isAdmin && forceParam });
    if (!schedule.allowed) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: schedule.reason,
        istTime: schedule.clock.istHHMM,
        operatingWindow: `${schedule.windowInfo.startLabel} – ${schedule.windowInfo.stopLabel}`,
        interval: 'Once every 1 hour',
        durationMs: Date.now() - startedAt,
      });
    }

    const daysBackParam = req.nextUrl?.searchParams?.get('days');
    const daysBack = daysBackParam ? parseInt(daysBackParam, 10) : 3;

    const result = await runChinaWarehouseSync({
      mode: 'sync',
      warehouse: 'ALL',
      daysBack,
    });

    // Lightweight customer query auto-reply pass (ML auto-tune stays strictly in 10 PM – 8 AM IST window)
    try {
      const { processPendingCustomerQueriesIfDue } = await import('@/lib/queryAutoResponder');
      await Promise.race([
        processPendingCustomerQueriesIfDue({ minIntervalMs: 60_000 }).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
      ]);
    } catch {
      // non-fatal
    }

    await ApiUsageLog.create({
      apiName: 'china_cron_1h',
      action: forceParam ? 'china_sync_forced' : 'china_hourly_sync',
      endpoint: '/api/cron/china-sync',
      status: 'success',
      itemCount: Number((result as any)?.totalChecked || 0),
      latencyMs: Date.now() - startedAt,
      metadata: {
        operatingWindow: `${schedule.windowInfo.startLabel} – ${schedule.windowInfo.stopLabel}`,
        istTime: schedule.clock.istHHMM,
      },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'China Warehouse Hourly Auto-Sync Completed',
      operatingWindow: `${schedule.windowInfo.startLabel} – ${schedule.windowInfo.stopLabel}`,
      data: result,
    });
  } catch (err: any) {
    console.error('[Cron China Sync] Error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err.message || 'China Warehouse sync failed',
      },
      { status: 500 }
    );
  }
}
