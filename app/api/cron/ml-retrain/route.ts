import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { connectToDatabase } from '@/lib/mongodb';
import { isAdminAuthenticated } from '@/lib/auth';
import { detectFeatureDriftAndAutoRetrain, getOrInitModelState } from '@/lib/loadingPlanMlEngine';
import { fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';

const execFileAsync = promisify(execFile);

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleMlDriftAndRetrain(req);
}

export async function POST(req: NextRequest) {
  return handleMlDriftAndRetrain(req);
}

async function handleMlDriftAndRetrain(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET || 'cron_secret_bearer_token_998877';
  const querySecret = req.nextUrl?.searchParams?.get('secret');
  const isVercelCron = req.headers.get('x-vercel-cron') === '1';

  const isCronAuthorized =
    isVercelCron ||
    authHeader === `Bearer ${cronSecret}` ||
    querySecret === cronSecret;
  const isAdmin = isAdminAuthenticated(req);

  if (!isCronAuthorized && !isAdmin) {
    return NextResponse.json({ error: 'Unauthorized cron execution' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const newsRes = await fetchAndStoreTradeNews().catch(() => null);
    if (newsRes?.liveRegulationSummary && Object.keys(newsRes.liveRegulationSummary).length > 0) {
      await LoadingPlanModelState.updateOne(
        { modelKey: 'primary_loading_plan_model' },
        { $set: { liveRegulationSignals: newsRes.liveRegulationSummary } }
      ).catch(() => null);
    }
    const forceParam = req.nextUrl?.searchParams?.get('force') === '1';
    const driftStatus = await detectFeatureDriftAndAutoRetrain({
      autoRetrainIfNeeded: true,
      forceRetrain: forceParam,
      triggerSource: forceParam ? 'scheduled_15m_cron' : 'scheduled_cron',
    });

    let pythonTrained = false;
    if (driftStatus.autoRetrainTriggered) {
      try {
        const scriptPath = path.join(process.cwd(), 'ml', 'train_loading_plan_model.py');
        await execFileAsync('py', [scriptPath], { timeout: 25000 });
        pythonTrained = true;
      } catch {
        // Non-fatal if Python unavailable on serverless host; TS ensemble already retrained
      }
    }

    const state = await getOrInitModelState();
    return NextResponse.json({
      success: true,
      driftStatus,
      pythonTrained,
      modelVersion: state?.modelVersion,
      silhouette: state?.metrics?.clusteringSilhouette,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[Cron ML Retrain Error]:', err);
    return NextResponse.json({ error: err?.message || 'Cron drift check failed' }, { status: 500 });
  }
}
