import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { connectToDatabase } from '@/lib/mongodb';
import { isAdminAuthenticated } from '@/lib/auth';
import { runContainerTrackingAgent } from '@/lib/containerTrackingAgent';
import { checkTrackingAgentSchedule } from '@/lib/schedulePolicy';
import ApiUsageLog from '@/models/ApiUsageLog';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleTrackingAgentCron(req);
}

export async function POST(req: NextRequest) {
  return handleTrackingAgentCron(req);
}

async function handleTrackingAgentCron(req: NextRequest) {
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
    const schedule = await checkTrackingAgentSchedule({ bypass: isAdmin && forceParam });
    if (!schedule.allowed) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: schedule.reason,
        runsInWindow: schedule.runsInWindow,
        istTime: schedule.clock.istHHMM,
        window: '12:00 AM – 08:00 AM IST (max 2 checks)',
        durationMs: Date.now() - startedAt,
      });
    }

    const summary = await runContainerTrackingAgent({ forceRun: true, source: 'scheduled_12am_8am_cron' });
    const changedToday = summary.results.filter((r) => r.dailyChange?.changedToday).length;

    await ApiUsageLog.create({
      apiName: 'tracking_agent_cron',
      action: forceParam ? 'tracking_agent_forced' : `tracking_agent_check_${schedule.runsInWindow + 1}_of_2`,
      endpoint: '/api/cron/tracking-agent',
      status: 'success',
      itemCount: Number(summary.totalTracked || 0),
      latencyMs: Date.now() - startedAt,
      metadata: {
        successful: summary.successful,
        failed: summary.failed,
        changedToday,
        istTime: schedule.clock.istHHMM,
      },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'Tracking Agent & ML ETA Snapshot Auto-Run Completed',
      runAt: summary.runAt,
      totalTracked: summary.totalTracked,
      successful: summary.successful,
      failed: summary.failed,
      changedToday,
      checkSlot: `${schedule.runsInWindow + 1}/2 (12:00 AM – 08:00 AM IST)`,
    });
  } catch (err: any) {
    console.error('[Cron Tracking Agent] Error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Tracking Agent cron failed' },
      { status: 500 }
    );
  }
}
