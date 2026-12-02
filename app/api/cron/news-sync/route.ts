import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { connectToDatabase } from '@/lib/mongodb';
import { isAdminAuthenticated } from '@/lib/auth';
import { fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import { recordDailyEtaTrainingSnapshots } from '@/lib/etaPredictionModel';
import { detectFeatureDriftAndAutoRetrain } from '@/lib/loadingPlanMlEngine';
import { checkSundayCustomsSchedule } from '@/lib/schedulePolicy';
import { tuneExceptionReportMlModel } from '@/lib/exceptionReportMl';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import ApiUsageLog from '@/models/ApiUsageLog';
import {
  backfillAllSalesClearanceRemarks,
  ensureAiVerificationForCommodities,
} from '@/lib/salesClearanceRemarkEngine';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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

  const isAdmin = isAdminAuthenticated(req);

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized cron execution' }, { status: 401 });
  }

  const startedAt = Date.now();
  const isFullMigration = req.nextUrl?.searchParams?.get('fullMigration') === '1';
  const migrateBatch = Number(req.nextUrl?.searchParams?.get('migrateBatch') || 0);
  const migrateScope = req.nextUrl?.searchParams?.get('scope') || '';
  const forceParam = req.nextUrl?.searchParams?.get('force') === '1' || req.nextUrl?.searchParams?.get('customs') === '1';
  const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

  try {
    await connectToDatabase();

    // Weekly Sunday Warehouse Customs Rules enforcement unless Admin manually overrides/migrates
    const schedule = await checkSundayCustomsSchedule({
      bypass: isAdmin && (forceParam || isFullMigration || migrateBatch > 0),
    });
    if (!schedule.allowed && !(isAdmin && migrateBatch > 0)) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: schedule.reason,
        istTime: schedule.clock.istHHMM,
        schedule: 'Weekly on Sunday IST',
        durationMs: Date.now() - startedAt,
      });
    }

    // Fast chunked migration mode (?migrateBatch=600&scope=warehouse|shipments)
    if (migrateBatch > 0) {
      const targetScope = migrateScope === 'shipments' ? 'shipments' : 'warehouse';
      const syncRes = await backfillAllSalesClearanceRemarks({
        forceAll: true,
        scope: targetScope,
        batchLimit: migrateBatch,
        receiptFilter: targetScope === 'warehouse' ? { aiClearanceSummary: { $in: ['', null] } } : undefined,
        shipmentFilter: targetScope === 'shipments' ? { aiRemarksEvaluatedOnce: { $ne: true } } : undefined,
      });
      return NextResponse.json({
        success: true,
        mode: 'chunked_migration',
        targetScope,
        syncRes,
        durationMs: Date.now() - startedAt,
      });
    }

    const result = await withTimeout(fetchAndStoreTradeNews().catch(() => null), 8000, null as any);
    if (result?.liveRegulationSummary && Object.keys(result.liveRegulationSummary).length > 0) {
      await LoadingPlanModelState.updateOne(
        { modelKey: 'primary_loading_plan_model' },
        { $set: { liveRegulationSignals: result.liveRegulationSummary } }
      ).catch(() => null);
    }

    // 1. Verify any brand-new unknown commodities from active warehouse & new shipments using Multi-AI failover (8s cap)
    const [whCommodities, shCommodities] = await Promise.all([
      WarehouseReceipt.distinct('english', { remainingQuantity: { $gt: 0 }, isDelivered: { $ne: true } }).catch(() => []),
      Shipment.distinct('english', { aiRemarksEvaluatedOnce: { $ne: true } }).catch(() => []),
    ]);
    const aiVerifiedNewCount = await withTimeout(
      ensureAiVerificationForCommodities([
        ...(whCommodities as string[]),
        ...(shCommodities as string[]),
      ]).catch(() => 0),
      8000,
      0
    );

    // 2. Daily 12 AM Recalculation:
    // - Warehouse stock (including remaining cartons of Partly Loaded receipts): updated DAILY with Today Rules
    // - Container Shipments: evaluated ONE-TIME using Loading Date (only un-evaluated new shipments, capped 600/run)
    const warehouseSync = await backfillAllSalesClearanceRemarks({
      forceAll: true,
      scope: 'warehouse',
      receiptFilter: isFullMigration
        ? {}
        : {
            isDelivered: { $ne: true },
            status: { $nin: ['Delivered', 'Fully Loaded'] },
            $or: [{ remainingQuantity: { $gt: 0 } }, { remainingQuantity: null }],
          },
    }).catch((e) => ({ error: e?.message || 'WH sync error', warehouseProcessed: 0, warehouseUpdated: 0, shipmentProcessed: 0, shipmentUpdated: 0, skippedAlreadyEvaluated: 0, clearedAutoSalesRemarks: 0, totalProcessed: 0 }));

    const oneTimeShipmentSync = await backfillAllSalesClearanceRemarks({
      forceAll: false,
      scope: 'shipments',
      batchLimit: 600,
      shipmentFilter: { aiRemarksEvaluatedOnce: { $ne: true } },
    }).catch((e) => ({ error: e?.message || 'Shipment sync error', warehouseProcessed: 0, warehouseUpdated: 0, shipmentProcessed: 0, shipmentUpdated: 0, skippedAlreadyEvaluated: 0, clearedAutoSalesRemarks: 0, totalProcessed: 0 }));

    // Only run secondary ML snapshot & light drift check if elapsed time < 30s so 12 AM cron never hits Vercel 504
    const elapsedBeforeMl = Date.now() - startedAt;
    const mlSnapshotResult =
      elapsedBeforeMl < 30000
        ? await withTimeout(
            recordDailyEtaTrainingSnapshots({ recordedSource: 'midnight_news_sync_cron' }).catch((e) => ({
              error: e?.message || 'Snapshot recording skipped',
            })),
            12000,
            { error: 'Snapshot step skipped (time guard)' }
          )
        : { skipped: true, reason: 'Elapsed time guard' };

    const lpDriftResult =
      Date.now() - startedAt < 42000
        ? await withTimeout(
            detectFeatureDriftAndAutoRetrain({
              autoRetrainIfNeeded: false,
              triggerSource: 'live_news_regulation_sync',
            }).catch((e) => ({ error: e?.message || 'Drift check skipped' })),
            10000,
            { error: 'Drift step skipped (time guard)' }
          )
        : { skipped: true, reason: 'Elapsed time guard' };

    const exceptionMlResult =
      Date.now() - startedAt < 46000
        ? await withTimeout(
            tuneExceptionReportMlModel({ trainedSource: 'sunday_weekly_cron' }).catch((e) => ({
              error: e?.message || 'Exception ML calibration skipped',
            })),
            8000,
            { error: 'Exception ML step skipped (time guard)' }
          )
        : { skipped: true, reason: 'Elapsed time guard' };

    const durationMs = Date.now() - startedAt;
    const processedTotal = (warehouseSync.warehouseProcessed || 0) + (oneTimeShipmentSync.shipmentProcessed || 0);
    const updatedTotal = (warehouseSync.warehouseUpdated || 0) + (oneTimeShipmentSync.shipmentUpdated || 0);
    const hasPartialError = Boolean((warehouseSync as any).error || (oneTimeShipmentSync as any).error || (lpDriftResult as any)?.error);

    await ApiUsageLog.create({
      apiName: 'cron_12am_routine',
      action: 'midnight_remarks_and_rules_sync',
      endpoint: '/api/cron/news-sync',
      model: 'multi_ai_plus_ml_rules',
      status: hasPartialError ? 'error' : 'success',
      itemCount: processedTotal,
      latencyMs: durationMs,
      errorMessage: hasPartialError
        ? [String((warehouseSync as any).error || ''), String((oneTimeShipmentSync as any).error || ''), String((lpDriftResult as any)?.error || '')]
            .filter(Boolean)
            .join(' | ')
            .slice(0, 300)
        : '',
      metadata: {
        aiVerifiedNewCount,
        warehouseProcessed: warehouseSync.warehouseProcessed || 0,
        warehouseUpdated: warehouseSync.warehouseUpdated || 0,
        shipmentProcessed: oneTimeShipmentSync.shipmentProcessed || 0,
        shipmentUpdated: oneTimeShipmentSync.shipmentUpdated || 0,
        skippedAlreadyEvaluated: (warehouseSync.skippedAlreadyEvaluated || 0) + (oneTimeShipmentSync.skippedAlreadyEvaluated || 0),
        updatedTotal,
        pendingOrFailedCount: Math.max(0, processedTotal - updatedTotal - (warehouseSync.skippedAlreadyEvaluated || 0) - (oneTimeShipmentSync.skippedAlreadyEvaluated || 0)),
        newsCount: (result as any)?.savedCount ?? (result as any)?.articles?.length ?? 0,
      },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'Midnight 12 AM China-India Customs Rules, AI BIS Verification & Remarks Sync Completed',
      data: result,
      aiVerifiedNewCount,
      warehouseSync,
      oneTimeShipmentSync,
      mlSnapshots: mlSnapshotResult,
      loadingPlanDrift: lpDriftResult,
      exceptionMlResult,
      durationMs,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[Cron News Sync Error]:', err);
    await ApiUsageLog.create({
      apiName: 'cron_12am_routine',
      action: 'midnight_remarks_and_rules_sync',
      endpoint: '/api/cron/news-sync',
      status: 'error',
      itemCount: 0,
      latencyMs: Date.now() - startedAt,
      errorMessage: String(err?.message || 'Trade news & 12 AM remarks sync failed').slice(0, 300),
    }).catch(() => {});
    return NextResponse.json(
      {
        success: false,
        error: err?.message || 'Trade news sync failed',
      },
      { status: 500 }
    );
  }
}
