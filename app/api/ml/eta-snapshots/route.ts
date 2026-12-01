import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { CONFIG } from '@/lib/config';
import { isStaffOrAdminAuthenticated } from '@/lib/auth';
import Container from '@/models/Container';
import EtaTrainingSnapshot from '@/models/EtaTrainingSnapshot';
import {
  buildHistoricalCarrierStats,
  buildNewsFeatureContext,
  predictProperEta,
  recordDailyEtaTrainingSnapshots,
} from '@/lib/etaPredictionModel';

export const dynamic = 'force-dynamic';

function isAuthorizedRequest(req: NextRequest): boolean {
  const authHeader = req.headers.get('authorization');
  const querySecret = req.nextUrl?.searchParams?.get('secret');
  const isVercelCron = req.headers.get('x-vercel-cron') === '1';
  const cronOk =
    isVercelCron ||
    authHeader === `Bearer ${CONFIG.CRON_SECRET}` ||
    querySecret === CONFIG.CRON_SECRET;
  return cronOk || isStaffOrAdminAuthenticated(req);
}

/**
 * GET /api/ml/eta-snapshots
 * - ?predictContainer=USSI-355 : Returns live ETA prediction & feature vector for a single container
 * - ?snapshotDate=2026-11-30&container=...&limit=100 : Lists recorded ML feature snapshots
 */
export async function GET(req: NextRequest) {
  if (!isAuthorizedRequest(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const predictContainer = (searchParams.get('predictContainer') || '').trim().toUpperCase();

    if (predictContainer) {
      const containerDoc: any = await Container.findOne({
        $or: [{ container: predictContainer }, { containerNumber: predictContainer }],
      }).lean();
      if (!containerDoc) {
        return NextResponse.json({ error: `Container ${predictContainer} not found` }, { status: 404 });
      }
      const [newsCtx, histStats] = await Promise.all([
        buildNewsFeatureContext(14),
        buildHistoricalCarrierStats(),
      ]);
      const prediction = predictProperEta(containerDoc, histStats, newsCtx);
      return NextResponse.json({
        success: true,
        container: containerDoc.container,
        containerNumber: containerDoc.containerNumber,
        shippingLine: containerDoc.shippingLine,
        warehouse: containerDoc.warehouse,
        loadingDate: containerDoc.loadingDate || containerDoc.startDate,
        prediction,
        driftMonitor: histStats.driftMonitor || null,
        telemetry: histStats.telemetry || null,
        newsContext: {
          newsCount: newsCtx.newsCount,
          newsRiskScore: newsCtx.newsRiskScore,
          newsDelayAdjustmentDays: newsCtx.newsDelayAdjustmentDays,
          flags: {
            customs: newsCtx.hasCustomsNews,
            congestion: newsCtx.hasCongestionNews,
            redSeaOrLine: newsCtx.hasRedSeaOrLineNews,
            weatherOrRail: newsCtx.hasWeatherOrRailNews,
          },
        },
      });
    }

    const filter: Record<string, any> = {};
    const snapshotDate = searchParams.get('snapshotDate');
    const container = searchParams.get('container');
    if (snapshotDate) filter.snapshotDate = snapshotDate;
    if (container) filter.container = container.trim().toUpperCase();

    const limit = Math.min(250, Math.max(1, Number(searchParams.get('limit') || 100)));

    const [snapshots, totalCount, distinctDates, labeledCount] = await Promise.all([
      EtaTrainingSnapshot.find(filter)
        .sort({ snapshotDate: -1, loadingDate: -1 })
        .limit(limit)
        .lean(),
      EtaTrainingSnapshot.countDocuments(filter),
      EtaTrainingSnapshot.distinct('snapshotDate'),
      EtaTrainingSnapshot.countDocuments({ isDelivered: true }),
    ]);

    return NextResponse.json({
      success: true,
      summary: {
        totalSnapshots: totalCount,
        distinctDates: distinctDates.sort().reverse(),
        labeledDeliveredSnapshots: labeledCount,
      },
      snapshots,
    });
  } catch (err: any) {
    console.error('[ML ETA Snapshots GET Error]:', err);
    return NextResponse.json({ error: err?.message || 'Failed to fetch ETA snapshots' }, { status: 500 });
  }
}

/**
 * POST /api/ml/eta-snapshots
 * Triggers daily/manual feature snapshot recording for all active In-Transit containers.
 */
export async function POST(req: NextRequest) {
  if (!isAuthorizedRequest(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const result = await recordDailyEtaTrainingSnapshots({
      snapshotDate: body?.snapshotDate,
      recordedSource: body?.recordedSource || 'api_manual_trigger',
    });
    return NextResponse.json({ success: true, ...result });
  } catch (err: any) {
    console.error('[ML ETA Snapshots POST Error]:', err);
    return NextResponse.json({ error: err?.message || 'Failed to record ETA snapshots' }, { status: 500 });
  }
}
