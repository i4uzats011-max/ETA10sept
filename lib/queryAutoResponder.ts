import { connectToDatabase } from '@/lib/mongodb';
import TrackingQuery from '@/models/TrackingQuery';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import SalesMessage from '@/models/SalesMessage';
import { generateHumanCustomerReply } from '@/lib/dualAiService';
import { getSmartExcuse, getLatestTradeNewsForContext } from '@/lib/tradeNewsService';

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
 * Generates a pseudo-random, deterministic human jitter window for a query (135 to 195 minutes:
 * 2 hrs 15 mins to 3 hrs 15 mins, e.g. 2h 15m, 2h 45m, 3h 05m, 3h 10m).
 */
function getVariableHumanDelayMinutes(idStr: string): number {
  let hash = 0;
  for (let i = 0; i < idStr.length; i++) {
    hash = (hash << 5) - hash + idStr.charCodeAt(i);
    hash |= 0;
  }
  const variance = Math.abs(hash) % 60; // 0 to 59 minutes
  return 135 + variance; // 135 to 194 minutes (2h 15m - 3h 14m)
}

/**
 * Scans pending customer queries and automatically replies like our chat interface:
 * - Uses realistic China-India trade excuses & maritime news (Customs RMS, berth congestion, rail rake allocation)
 * - Variable timing: Replies only after an organic human window (2h 15m to 3h 15m) has elapsed
 * - Verified against live DB: if goods are delivered, accurately confirms delivery dates
 */
export async function processPendingCustomerQueries(options?: {
  forceImmediate?: boolean;
}): Promise<IAutoReplyResult> {
  await connectToDatabase();

  const pendingQueries = await TrackingQuery.find({ status: 'Pending' })
    .sort({ createdAt: 1 })
    .limit(50);

  if (pendingQueries.length === 0) {
    return { processedCount: 0, skippedPrematureCount: 0, repliedQueries: [] };
  }

  const now = Date.now();
  const todayStr = new Date().toISOString().slice(0, 10);
  const liveNewsContext = await getLatestTradeNewsForContext();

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

      // Human variable timing check: only reply if query has matured past its variable threshold
      if (!options?.forceImmediate && elapsedMinutes < targetDelayMinutes) {
        skippedPrematureCount++;
        continue;
      }

      const receiptNo = String(query.receiptNo || '').trim();
      const receiptList = receiptNo.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);

      // 1. Fetch live DB records for all receipts
      const [whList, shList] = await Promise.all([
        WarehouseReceipt.find({ receipt: { $in: [receiptNo, ...receiptList] } }).lean(),
        Shipment.find({ receipt: { $in: [receiptNo, ...receiptList] } }).lean(),
      ]);

      // 2. Build detailed per-receipt tracking context
      const shipmentDetails = receiptList.map((rNo) => {
        const sh = shList.find((s) => s.receipt === rNo);
        const wh = whList.find((w) => w.receipt === rNo);

        const container = sh?.container || wh?.container || 'TBA';
        const rawStatus = (sh?.status || wh?.status || 'In Transit').trim();
        const deliveryDate = sh?.deliveryDate || '';
        const isDelivered =
          rawStatus.toLowerCase().includes('deliver') ||
          (deliveryDate && deliveryDate <= todayStr);

        return {
          receipt: rNo,
          container,
          commodity: wh?.english || wh?.commodity || wh?.chinese || 'General Cargo',
          status: isDelivered ? 'Delivered' : rawStatus,
          isDelivered: Boolean(isDelivered),
          deliveryDate,
          portDate: sh?.destinationDate || '',
          rawEta: sh?.rawEta || '',
          eta: sh?.eta || sh?.actualEta || '',
        };
      });

      // 3. Get smart excuse for in-transit items
      const allDelivered =
        shipmentDetails.length > 0 &&
        shipmentDetails.every((s) => s.isDelivered || s.status.toLowerCase().includes('deliver'));

      const smartExcuse = allDelivered
        ? ''
        : getSmartExcuse();

      // 4. Generate chat-style human response with excuses / live news via Dual AI
      const aiReply = await generateHumanCustomerReply({
        customerName: query.senderName,
        receiptNo,
        marka: query.marka || whList[0]?.mainMarka,
        customerMessage: query.message,
        todayDate: todayStr,
        shipmentDetails,
        smartExcuse,
        newsContext: liveNewsContext,
      });

      // 5. Update query in database
      query.reply = aiReply;
      query.status = 'Answered';
      query.replyAt = new Date();
      query.repliedBy = 'Customer Support Executive (Chat Policy)';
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
          message: `💬 [Chat-Style Customer Response]: "${aiReply}"`,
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
        aiReply,
        delayMinutes: elapsedMinutes,
        targetDelayMinutes,
      });
    } catch (queryErr: any) {
      console.error(`Error auto-replying to query ${query._id}:`, queryErr.message);
    }
  }

  return {
    processedCount: repliedQueries.length,
    skippedPrematureCount,
    repliedQueries,
  };
}
