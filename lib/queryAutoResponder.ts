import fs from 'fs';
import path from 'path';
import { connectToDatabase } from '@/lib/mongodb';
import TrackingQuery from '@/models/TrackingQuery';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import ReceiptTracking from '@/models/ReceiptTracking';
import LoadingPlanPrediction from '@/models/LoadingPlanPrediction';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import SalesMessage from '@/models/SalesMessage';
import ApiUsageLog from '@/models/ApiUsageLog';
import { generateHumanCustomerReply, IShipmentDetailItem } from '@/lib/dualAiService';
import { getSmartExcuse, getLatestTradeNewsForContext } from '@/lib/tradeNewsService';
import { isMarkaMatch, normalizeWhGroupCode, resolveLiveReceiptsForTrackingDoc } from '@/lib/liveTrackingResolver';

export interface IAutoReplyResult {
  processedCount: number;
  skippedPrematureCount: number;
  repliedQueries: Array<{
    queryId: string;
    receiptNo: string;
    customerMessage: string;
    aiReply: string;
    delayMinutes: number;
    targetDelayMinutes: number;
  }>;
}

/**
 * Generates a deterministic human-like reply window between 15 and 45 minutes
 * (e.g. 17m, 26m, 34m, 43m) so responses feel organic and timely.
 */
function getVariableHumanDelayMinutes(idStr: string): number {
  let hash = 0;
  for (let i = 0; i < idStr.length; i++) {
    hash = (hash << 5) - hash + idStr.charCodeAt(i);
    hash |= 0;
  }
  const variance = Math.abs(hash) % 31; // 0 to 30 minutes
  return 15 + variance; // 15 to 45 minutes
}

function loadMlSummarySnapshot(): string {
  try {
    const p = path.join(process.cwd(), 'ml', 'trained_model_summary.json');
    if (!fs.existsSync(p)) return '';
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    const sm = parsed?.stageModels || {};
    const dryMae = sm?.dry_clearance_buffer?.ensembleCvMaeDays;
    const seaMae = sm?.sea_clearance_buffer?.ensembleCvMaeDays;
    const loadMae = sm?.load_to_deliv?.ensembleCvMaeDays;
    return [
      loadMae ? `ML Load->Delivery CV MAE ~${Number(loadMae).toFixed(1)}d` : '',
      dryMae ? `Dry clearance MAE ~${Number(dryMae).toFixed(1)}d` : '',
      seaMae ? `Sea clearance MAE ~${Number(seaMae).toFixed(1)}d` : '',
    ]
      .filter(Boolean)
      .join(' | ');
  } catch {
    return '';
  }
}

/**
 * Scans pending customer queries and automatically replies within 15–45 minutes
 * with latest Container/Warehouse sync updates + ML ETA/Loading intelligence + warm human touch.
 */
export async function processPendingCustomerQueries(options?: {
  forceImmediate?: boolean;
  token?: string;
}): Promise<IAutoReplyResult> {
  await connectToDatabase();

  const qFilter: Record<string, any> = { status: 'Pending' };
  if (options?.token) qFilter.token = options.token;

  const pendingQueries = await TrackingQuery.find(qFilter)
    .sort({ createdAt: 1 })
    .limit(50);

  if (pendingQueries.length === 0) {
    return { processedCount: 0, skippedPrematureCount: 0, repliedQueries: [] };
  }

  const now = Date.now();
  const todayStr = new Date().toISOString().slice(0, 10);
  const [liveNewsContext, modelState, activePredPlans] = await Promise.all([
    getLatestTradeNewsForContext().catch(() => ''),
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
      .select('modelVersion metrics learnedConstraints')
      .lean()
      .catch(() => null),
    LoadingPlanPrediction.find({ status: { $in: ['Predicted', 'Frozen'] } })
      .sort({ createdAt: -1 })
      .limit(20)
      .select('planName warehouseGroup items status targetCbm createdAt')
      .lean()
      .catch(() => []),
  ]);
  const mlSummaryText = loadMlSummarySnapshot();

  const repliedQueries: Array<{
    queryId: string;
    receiptNo: string;
    customerMessage: string;
    aiReply: string;
    delayMinutes: number;
    targetDelayMinutes: number;
  }> = [];

  let skippedPrematureCount = 0;

  for (const query of pendingQueries) {
    try {
      const queryIdStr = query._id.toString();
      const createdAtMs = new Date(query.createdAt || now).getTime();
      const elapsedMinutes = Math.floor((now - createdAtMs) / 60000);
      const targetDelayMinutes = getVariableHumanDelayMinutes(queryIdStr);

      // Human 15-45 min window check
      if (!options?.forceImmediate && elapsedMinutes < targetDelayMinutes) {
        skippedPrematureCount++;
        continue;
      }

      const receiptNo = String(query.receiptNo || '').trim();
      const receiptList = Array.from(
        new Set(
          receiptNo
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );

      // 1. Resolve LIVE status using ReceiptTracking + liveTrackingResolver FIRST so composite key
      // (Receipt No. + Marka + Warehouse) never mixes up duplicate receipt numbers across different parties.
      const trackingDoc = query.token ? await ReceiptTracking.findOne({ token: query.token }).lean() : null;
      const liveResolvedList = trackingDoc
        ? await resolveLiveReceiptsForTrackingDoc(trackingDoc, { includeAdminFields: true }).catch(() => [])
        : [];
      const matchingResolved = liveResolvedList.filter((lr) =>
        receiptList.some((rNo) => rNo.toUpperCase() === String(lr.receiptNo || '').trim().toUpperCase())
      );

      // 2. Also fetch WarehouseReceipt, Shipment, and Container docs matching this token's warehouse & marka
      const [whList, shList] = await Promise.all([
        WarehouseReceipt.find({ receipt: { $in: [receiptNo, ...receiptList] } }).lean(),
        Shipment.find({ receipt: { $in: [receiptNo, ...receiptList] } }).lean(),
      ]);

      const resolvedContainerNames = Array.from(
        new Set([
          ...matchingResolved.map((m) => String(m.containerNo || '').trim()),
          ...(shList as any[]).map((s) => String(s.container || '').trim()),
        ].filter(Boolean))
      );
      const contDocs = resolvedContainerNames.length
        ? await Container.find({ container: { $in: resolvedContainerNames } })
            .select('container status loadingDate eta destinationDate deliveryDate isDelivered currentLocation vesselName mlEtaPrediction')
            .lean()
        : [];
      const contMap = new Map<string, any>();
      for (const c of contDocs as any[]) {
        if (c.container) contMap.set(String(c.container).trim().toUpperCase(), c);
      }

      // Check active ML predicted loading plans internally (timeframe insights only, never leaked to customer)
      const queuedPlanByReceipt = new Map<string, string>();
      for (const p of activePredPlans as any[]) {
        for (const it of p.items || []) {
          const rk = String(it?.receipt || '').trim().toUpperCase();
          if (rk && !queuedPlanByReceipt.has(rk)) {
            queuedPlanByReceipt.set(rk, `${p.planName || p.warehouseGroup} (${p.status})`);
          }
        }
      }

      // 3. Build verified per-receipt details scoped cleanly to THIS customer/tracking link
      const shipmentDetails: IShipmentDetailItem[] = [];
      const queryMarkaHint = String(query.marka || (trackingDoc as any)?.name || '').trim();

      if (matchingResolved.length > 0) {
        for (const mr of matchingResolved) {
          const rNo = String(mr.receiptNo || '').trim();
          const cNo = String(mr.containerNo || '').trim();
          const cDoc = cNo ? contMap.get(cNo.toUpperCase()) : null;
          const whNorm = normalizeWhGroupCode(mr.warehouse || '');
          const matchedWh = (whList as any[]).find(
            (w) =>
              String(w.receipt || '').trim().toUpperCase() === rNo.toUpperCase() &&
              (!whNorm || normalizeWhGroupCode(w.warehouse) === whNorm)
          );
          const isDeliv =
            Boolean(cDoc?.isDelivered) ||
            /deliver/i.test(String(mr.status || '')) ||
            (Boolean(mr.deliveryDate) && String(mr.deliveryDate) <= todayStr);
          const isInWh = /warehouse|received/i.test(String(mr.status || '')) && !cNo;

          shipmentDetails.push({
            receipt: rNo,
            container: cNo || (isInWh ? 'Not Loaded Yet (At China Warehouse)' : 'Scheduled Container'),
            commodity: mr.itemName || matchedWh?.english || matchedWh?.commodity || 'General Cargo',
            status: isDeliv ? 'Delivered' : isInWh ? 'In China Warehouse (Pending Loading)' : String(mr.status || 'In Transit'),
            isDelivered: isDeliv,
            deliveryDate: String(mr.deliveryDate || cDoc?.deliveryDate || ''),
            portDate: cDoc?.destinationDate || '',
            eta: String(mr.eta || cDoc?.eta || cDoc?.mlEtaPrediction?.predictedEta || ''),
            warehouse: mr.warehouse || matchedWh?.warehouse || '',
            quantity: Number(mr.ctn || matchedWh?.quantity || 0) || undefined,
            remainingQuantity: isInWh ? Number(matchedWh?.remainingQuantity ?? mr.ctn ?? 0) : undefined,
            loadingDate: cDoc?.loadingDate || '',
            currentLocation: cDoc?.currentLocation || '',
            vesselName: cDoc?.vesselName || '',
            loadingPlanQueueNote: isInWh
              ? queuedPlanByReceipt.has(rNo.toUpperCase())
                ? 'Scheduled in upcoming loading batch'
                : 'Ready in active warehouse dispatch queue'
              : undefined,
          });
        }
      } else {
        for (const rNo of receiptList.length > 0 ? receiptList : [receiptNo]) {
          const allWh = (whList as any[]).filter((w) => String(w.receipt || '').trim().toUpperCase() === rNo.toUpperCase());
          const allSh = (shList as any[]).filter((s) => String(s.receipt || '').trim().toUpperCase() === rNo.toUpperCase());
          // Prefer records matching query/link Marka & WarehouseGroup strictly so duplicates NEVER mix across parties
          const queryWhNorm = normalizeWhGroupCode(String((trackingDoc as any)?.receipts?.find((rx: any) => String(rx.receiptNo || '').trim().toUpperCase() === rNo.toUpperCase())?.warehouse || ''));
          const shMatches = queryMarkaHint
            ? allSh.filter((s) => isMarkaMatch(queryMarkaHint, s.mainMarka || s.subMarka || s.party) && (!queryWhNorm || !normalizeWhGroupCode(s.warehouse) || normalizeWhGroupCode(s.warehouse) === queryWhNorm))
            : allSh;
          const whMatches = queryMarkaHint
            ? allWh.filter((w) => isMarkaMatch(queryMarkaHint, w.mainMarka || w.subMarka || w.party) && (!queryWhNorm || normalizeWhGroupCode(w.warehouse) === queryWhNorm))
            : allWh;
          // CRITICAL GUARD: If Marka matched WarehouseReceipt but NO Shipment matches that Marka, DO NOT borrow another customer's Shipment!
          const finalSh = shMatches.length > 0 ? shMatches : (whMatches.length > 0 ? [] : allSh);
          const finalWh = whMatches.length > 0 ? whMatches : allWh;
          const primaryWh = finalWh[0];
          const commName = primaryWh?.english || primaryWh?.commodity || finalSh[0]?.english || finalSh[0]?.commodity || 'General Cargo';

          for (const sh of finalSh) {
            const cKey = String(sh.container || '').trim().toUpperCase();
            const cont = contMap.get(cKey);
            const rawStatus = String(cont?.status || sh.status || 'In Transit').trim();
            const delDate = String(sh.deliveryDate || cont?.deliveryDate || '').trim();
            const isDelivered =
              Boolean(sh.isDelivered || cont?.isDelivered) ||
              rawStatus.toLowerCase().includes('deliver') ||
              (Boolean(delDate) && delDate <= todayStr);
            const contEta = String(cont?.eta || sh.eta || sh.actualEta || cont?.destinationDate || sh.destinationDate || '').trim();
            const mlPredEta = String(cont?.mlEtaPrediction?.predictedEta || '').trim();

            shipmentDetails.push({
              receipt: rNo,
              container: sh.container || 'Container Assigned',
              commodity: sh.english || sh.commodity || commName,
              status: isDelivered ? 'Delivered' : rawStatus,
              isDelivered,
              deliveryDate: delDate,
              portDate: sh.destinationDate || cont?.destinationDate || '',
              eta: contEta && contEta !== 'N/A' ? contEta : mlPredEta,
              warehouse: sh.warehouse || primaryWh?.warehouse || '',
              quantity: Number(sh.quantity || 0) || undefined,
              loadingDate: sh.loadingDate || cont?.loadingDate || '',
              currentLocation: cont?.currentLocation || sh.currentLocation || '',
              vesselName: cont?.vesselName || sh.vesselName || '',
            });
          }

          for (const wh of finalWh) {
            const remQty = wh.remainingQuantity !== undefined && wh.remainingQuantity !== null ? Number(wh.remainingQuantity) : Number(wh.quantity || 0);
            if (finalSh.length === 0 || (remQty > 0 && !wh.isDelivered && !/delivered|fully loaded/i.test(String(wh.status || '')))) {
              shipmentDetails.push({
                receipt: rNo,
                container: finalSh.length > 0 ? 'Warehouse Remaining Stock' : 'Not Loaded Yet (At China Warehouse)',
                commodity: wh.english || wh.commodity || wh.chinese || 'General Cargo',
                status: remQty > 0 ? 'In China Warehouse (Pending Container Loading)' : String(wh.status || 'Received in Warehouse'),
                isDelivered: Boolean(wh.isDelivered),
                warehouse: wh.warehouse || 'China WH',
                quantity: Number(wh.quantity || 0),
                remainingQuantity: remQty,
                loadingPlanQueueNote: queuedPlanByReceipt.has(rNo.toUpperCase())
                  ? 'Scheduled in upcoming loading batch'
                  : 'Ready in active warehouse dispatch queue',
              });
            }
          }
        }
      }

      // 3. Get smart excuse for non-delivered items + ML model corridor experience
      const allDelivered =
        shipmentDetails.length > 0 &&
        shipmentDetails.every((s) => s.isDelivered || s.status.toLowerCase().includes('deliver'));

      const smartExcuse = allDelivered ? '' : getSmartExcuse();
      const whLeadStats = (modelState as any)?.learnedConstraints?.warehouseLeadTimeStats || {};
      const avgDaysLearned = (modelState as any)?.metrics?.avgDaysToLoad || whLeadStats?.['RS-21']?.avgDaysToLoad || '';
      const mlExperienceContext = [
        mlSummaryText,
        avgDaysLearned ? `ML avg warehouse->load cycle ~${Math.round(Number(avgDaysLearned))}d` : '',
        queuedPlanByReceipt.size > 0 ? `${queuedPlanByReceipt.size} active ML container plans scheduled` : '',
      ]
        .filter(Boolean)
        .join(' • ');

      // 4. Generate experienced, human-touch chat response backed by ML + latest DB status
      const aiReply = await generateHumanCustomerReply({
        customerName: query.senderName,
        receiptNo,
        marka: query.marka || (whList[0] as any)?.mainMarka,
        customerMessage: query.message,
        todayDate: todayStr,
        shipmentDetails,
        smartExcuse,
        newsContext: liveNewsContext,
        mlExperienceContext,
      });

      if (!aiReply || aiReply.trim().length < 8) {
        continue;
      }

      // 5. Update query in database
      query.reply = aiReply.trim();
      query.status = 'Answered';
      query.replyAt = new Date();
      query.repliedBy = 'Customer Support Executive (ML + Live Operations)';
      await query.save();

      // 6. Broadcast to SalesMessage
      const containerSummary = Array.from(new Set(shipmentDetails.map((s) => s.container))).join(', ');
      try {
        await SalesMessage.create({
          receiptNo,
          container: containerSummary,
          senderUsername: 'customer_support',
          senderName: 'Customer Support Executive',
          senderRole: 'developer',
          recipientUsername: 'all',
          message: `💬 [Auto Customer Reply (${elapsedMinutes}m SLA)]: "${aiReply.trim()}"`,
          type: 'text',
          isRead: true,
          metadata: {
            queryId: query._id.toString(),
            token: query.token,
            answeredAt: query.replyAt,
            elapsedMinutes,
            targetDelayMinutes,
          },
        });
      } catch (logErr) {
        console.warn('Non-blocking: Failed to broadcast AI reply in SalesMessage:', logErr);
      }

      repliedQueries.push({
        queryId: query._id.toString(),
        receiptNo,
        customerMessage: query.message,
        aiReply: aiReply.trim(),
        delayMinutes: elapsedMinutes,
        targetDelayMinutes,
      });
    } catch (queryErr: any) {
      console.error(`Error auto-replying to query ${query._id}:`, queryErr.message);
      await ApiUsageLog.create({
        apiName: 'customer_query_autoreply',
        action: 'query_reply_error',
        endpoint: '/api/admin/tracking-queries/auto-reply',
        status: 'error',
        itemCount: 1,
        errorMessage: String(queryErr?.message || 'Auto-reply error').slice(0, 300),
        metadata: { queryId: query._id?.toString(), receiptNo: query.receiptNo },
      }).catch(() => {});
    }
  }

  if (repliedQueries.length > 0) {
    await ApiUsageLog.create({
      apiName: 'customer_query_autoreply',
      action: 'auto_reply_batch',
      endpoint: '/api/admin/tracking-queries/auto-reply',
      status: 'success',
      itemCount: repliedQueries.length,
      metadata: {
        processedCount: repliedQueries.length,
        skippedPrematureCount,
        receipts: repliedQueries.map((r) => r.receiptNo),
      },
    }).catch(() => {});
  }

  return {
    processedCount: repliedQueries.length,
    skippedPrematureCount,
    repliedQueries,
  };
}

/**
 * Throttled background/inline trigger called automatically when tracking pages,
 * admin dashboards, sales sheets, or cron jobs run, so pending queries always
 * receive a warm human + ML reply inside their 15–45 minute window.
 */
export async function processPendingCustomerQueriesIfDue(opts?: {
  token?: string;
  minIntervalMs?: number;
}): Promise<IAutoReplyResult | null> {
  try {
    await connectToDatabase();
    const pendingFilter: Record<string, any> = { status: 'Pending' };
    if (opts?.token) pendingFilter.token = opts.token;
    const pendingCount = await TrackingQuery.countDocuments(pendingFilter);
    if (pendingCount === 0) return null;

    if (!opts?.token) {
      const minInterval = opts?.minIntervalMs ?? 60_000;
      const lastRun: any = await ApiUsageLog.findOne({ apiName: 'customer_query_autoreply' })
        .sort({ createdAt: -1 })
        .select('createdAt')
        .lean();
      const lastMs = lastRun?.createdAt ? new Date(lastRun.createdAt).getTime() : 0;
      if (Date.now() - lastMs < minInterval) return null;
    }

    return await processPendingCustomerQueries({ token: opts?.token });
  } catch {
    return null;
  }
}
