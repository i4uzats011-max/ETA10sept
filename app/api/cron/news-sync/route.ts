import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { isAdminAuthenticated } from '@/lib/auth';
import { fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import { recordDailyEtaTrainingSnapshots } from '@/lib/etaPredictionModel';
import { detectFeatureDriftAndAutoRetrain } from '@/lib/loadingPlanMlEngine';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { backfillAllSalesClearanceRemarks } from '@/lib/salesClearanceRemarkEngine';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleNewsSync(req);
}

export async function POST(req: NextRequest) {
  return handleNewsSync(req);
}

async function handleNewsSync(req: NextRequest) {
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
    const result = await fetchAndStoreTradeNews();
    if (result?.liveRegulationSummary && Object.keys(result.liveRegulationSummary).length > 0) {
      await LoadingPlanModelState.updateOne(
        { modelKey: 'primary_loading_plan_model' },
        { $set: { liveRegulationSignals: result.liveRegulationSummary } }
      ).catch(() => null);
    }
    const mlSnapshotResult = await recordDailyEtaTrainingSnapshots({
      recordedSource: 'midnight_news_sync_cron',
    }).catch((e) => ({ error: e?.message || 'Snapshot recording skipped' }));
    const lpDriftResult = await detectFeatureDriftAndAutoRetrain({
      autoRetrainIfNeeded: true,
      triggerSource: 'live_news_regulation_sync',
    }).catch((e) => ({ error: e?.message || 'Drift check skipped' }));
    const salesRemarksSync = await backfillAllSalesClearanceRemarks({
      receiptFilter: { remainingQuantity: { $gt: 0 } },
    }).catch(() => null);

    return NextResponse.json({
      success: true,
      message: 'Midnight China-India Trade & Shipping News Sync Completed',
      data: result,
      mlSnapshots: mlSnapshotResult,
      loadingPlanDrift: lpDriftResult,
      salesRemarksSync,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[Cron News Sync Error]:', err);
    return NextResponse.json(
      {
        success: false,
        error: err?.message || 'Trade news sync failed',
      },
      { status: 500 }
    );
  }
}
