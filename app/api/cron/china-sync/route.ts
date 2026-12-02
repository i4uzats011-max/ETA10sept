import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { isAdminAuthenticated } from '@/lib/auth';
import { runChinaWarehouseSync } from '@/lib/chinaSyncEngine';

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

  const isAuthorized =
    isVercelCron ||
    authHeader === `Bearer ${cronSecret}` ||
    querySecret === cronSecret ||
    isAdminAuthenticated(req);

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized cron execution' }, { status: 401 });
  }

  try {
    const daysBackParam = req.nextUrl?.searchParams?.get('days');
    const daysBack = daysBackParam ? parseInt(daysBackParam, 10) : 3;

    const result = await runChinaWarehouseSync({
      mode: 'sync',
      warehouse: 'ALL',
      daysBack,
    });

    // Continuous ML background refresh (time-guarded so China sync cron never times out)
    let mlSyncSummary: any = null;
    try {
      const { matchAndLearnFromActualPlans } = await import('@/lib/loadingPlanMlEngine');
      const { processPendingCustomerQueriesIfDue } = await import('@/lib/queryAutoResponder');
      const [feedbackRes] = await Promise.all([
        Promise.race([
          matchAndLearnFromActualPlans({ allowDivergentGroupMatch: true }).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000)),
        ]),
        Promise.race([
          processPendingCustomerQueriesIfDue({ minIntervalMs: 30_000 }).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
        ]),
      ]);
      mlSyncSummary = { matchedPlans: (feedbackRes as any)?.matchedCount || 0 };
    } catch (mlErr: any) {
      console.warn('[Cron China Sync] Non-fatal ML auto-learn error:', mlErr?.message);
    }

    return NextResponse.json({
      success: true,
      message: 'China Warehouse Auto-Sync Completed',
      data: result,
      mlSyncSummary,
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
