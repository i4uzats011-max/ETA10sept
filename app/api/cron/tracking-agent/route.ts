import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { isAdminAuthenticated } from '@/lib/auth';
import { runContainerTrackingAgent } from '@/lib/containerTrackingAgent';

export const dynamic = 'force-dynamic';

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

  const isAuthorized =
    isVercelCron ||
    authHeader === `Bearer ${cronSecret}` ||
    querySecret === cronSecret ||
    isAdminAuthenticated(req);

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized cron execution' }, { status: 401 });
  }

  try {
    const summary = await runContainerTrackingAgent({ forceRun: true });
    const changedToday = summary.results.filter((r) => r.dailyChange?.changedToday).length;

    return NextResponse.json({
      success: true,
      message: 'Tracking Agent & ML ETA Snapshot Auto-Run Completed',
      runAt: summary.runAt,
      totalTracked: summary.totalTracked,
      successful: summary.successful,
      failed: summary.failed,
      changedToday,
    });
  } catch (err: any) {
    console.error('[Cron Tracking Agent] Error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Tracking Agent cron failed' },
      { status: 500 }
    );
  }
}
