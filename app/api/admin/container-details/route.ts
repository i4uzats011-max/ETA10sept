import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import { isAdminAuthenticated } from '@/lib/auth';
import { isRailOutDestination, calculateContainerEtaDates, addFilingBufferDays, calculateRailTransitInfo } from '@/lib/dateUtils';
import { computeContainerStatus } from '@/lib/containerStatus';
import { buildHistoricalCarrierStats, buildNewsFeatureContext, predictProperEta } from '@/lib/etaPredictionModel';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const containerAlias = searchParams.get('container')?.trim();

  if (!containerAlias) {
    return NextResponse.json({ error: 'Container parameter required' }, { status: 400 });
  }

  try {
    await connectToDatabase();
    const escaped = containerAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fuzzyPattern = escaped.replace(/[-_\s]+/g, '[-_\\s]*');
    const regex = new RegExp(`^${fuzzyPattern}$`, 'i');

    // 1. Check Container fleet model first
    let doc: any = await Container.findOne({
      $or: [{ container: regex }, { containerNumber: regex }],
    }).lean();

    // 2. Fallback to Shipment records if not found in Container
    if (!doc) {
      doc = await Shipment.findOne({
        $or: [{ container: regex }, { containerNumber: regex }],
      }).lean();
    }

    if (!doc) {
      return NextResponse.json({ error: 'Container alias not found' }, { status: 404 });
    }

    const remarksList = doc.remarks || doc.containerRemarks || [];
    const isRail = isRailOutDestination(doc.shippedTo, remarksList);

    // Customer delivery / clearance ETA must prioritize doc.eta
    let effectiveEta = '';
    if (doc.eta && doc.eta !== 'Pending' && doc.eta !== 'N/A' && doc.eta !== '—') {
      effectiveEta = doc.eta;
    } else if (doc.destinationDate && doc.destinationDate !== 'Pending' && doc.destinationDate !== 'N/A' && doc.destinationDate !== '—') {
      // If it's rail out, reaching ICD (destinationDate) needs 10 days clearance for customer delivery
      effectiveEta = isRail ? addFilingBufferDays(doc.destinationDate, 10) : doc.destinationDate;
    } else if (doc.rawEta || doc.portDate) {
      const basePort = doc.rawEta || doc.portDate;
      const calculated = calculateContainerEtaDates(basePort, isRail, undefined, doc.shippedTo, remarksList);
      effectiveEta = calculated.eta;
    } else {
      effectiveEta = 'Pending';
    }

    let effectiveDestDate = '';
    if (doc.destinationDate && doc.destinationDate !== 'Pending' && doc.destinationDate !== 'N/A' && doc.destinationDate !== '—') {
      effectiveDestDate = doc.destinationDate;
    } else if (isRail && (doc.rawEta || doc.portDate)) {
      const { railTransitDays } = calculateRailTransitInfo(doc.shippedTo, remarksList);
      effectiveDestDate = addFilingBufferDays(doc.rawEta || doc.portDate, railTransitDays);
    } else if (doc.rawEta || doc.portDate) {
      effectiveDestDate = doc.rawEta || doc.portDate;
    }

    const hasValidEta = effectiveEta && effectiveEta !== 'N/A' && effectiveEta !== 'Pending';
    const rawEtaUpdated = doc.etaUpdatedAt || doc.lastApiSync || (hasValidEta ? doc.updatedAt : null);

    const computedStatus = computeContainerStatus({
      container: doc.container,
      containerNumber: doc.containerNumber,
      isDelivered: doc.isDelivered,
      deliveryDate: doc.deliveryDate,
      status: doc.status,
      destinationDate: effectiveDestDate,
      eta: effectiveEta,
      rawEta: doc.rawEta || doc.portDate,
      portDate: doc.portDate || doc.rawEta,
      shippedTo: doc.shippedTo,
      remarks: remarksList,
    }).status;

    const [newsCtx, histStats] = await Promise.all([
      buildNewsFeatureContext(14).catch(() => ({
        newsCount: 0, hasCustomsNews: false, hasCongestionNews: false, hasRedSeaOrLineNews: false,
        hasWeatherOrRailNews: false, newsRiskScore: 0, newsDelayAdjustmentDays: 0, newsSnapshot: [],
      })),
      buildHistoricalCarrierStats().catch(() => ({
        byKey: new Map(), globalAvgOceanDays: 22, globalDeliveredCount: 0,
      })),
    ]);
    const mlPrediction = predictProperEta(doc, histStats, newsCtx);

    return NextResponse.json({
      container: doc.container,
      containerNumber: doc.containerNumber || '',
      blNumber: doc.blNumber || '',
      shippingLine: doc.shippingLine || 'MSC',
      shippedFrom: doc.shippedFrom || 'Ningbo / Shanghai, China',
      shippedTo: doc.shippedTo || 'India Port',
      startDate: doc.startDate || doc.loadingDate || '',
      loadingDate: doc.loadingDate || doc.startDate || '',
      rawEta: doc.rawEta || doc.portDate || '',
      portDate: doc.portDate || doc.rawEta || '',
      destinationDate: effectiveDestDate,
      eta: effectiveEta,
      isRailOut: isRail,
      etaBufferDays: doc.etaBufferDays ?? (isRail ? 20 : 15),
      etaUpdatedAt: rawEtaUpdated ? new Date(rawEtaUpdated).toISOString() : null,
      lastApiSync: doc.lastApiSync ? new Date(doc.lastApiSync).toISOString() : null,
      status: computedStatus,
      isDelivered: Boolean(doc.isDelivered),
      shipmentCount: doc.shipmentCount || 0,
      remarks: remarksList,
      mlPredictedPortDate: mlPrediction.mlPredictedPortDate,
      mlPredictedEta: mlPrediction.modelPredictedEta,
      mlConfidence: mlPrediction.modelConfidence,
      mlNewsRiskScore: mlPrediction.newsRiskScore,
      mlMethod: mlPrediction.modelMethod,
      mlFactors: mlPrediction.modelFactors,
      transportMode: mlPrediction.transportMode,
      currentTransportMode: mlPrediction.currentTransportMode,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch details' }, { status: 500 });
  }
}
