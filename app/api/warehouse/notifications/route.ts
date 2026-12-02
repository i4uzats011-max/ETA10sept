import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import MarkaAddress from '@/models/MarkaAddress';
import ReceiptTracking from '@/models/ReceiptTracking';
import { isStaffOrAdminAuthenticated } from '@/lib/auth';
import { formatGlobalDate } from '@/lib/dateUtils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Short-lived in-memory cache for distinct inward dates to avoid repeating full scans on every date switch
let distinctDatesCache: { dates: string[]; cachedAt: number } | null = null;
const DATES_CACHE_TTL_MS = 60_000;

async function getSortedDistinctDates(forceRefresh = false): Promise<string[]> {
  const now = Date.now();
  if (!forceRefresh && distinctDatesCache && now - distinctDatesCache.cachedAt < DATES_CACHE_TTL_MS) {
    return distinctDatesCache.dates;
  }
  const agg = await WarehouseReceipt.aggregate([
    { $match: { date: { $type: 'string', $ne: '' } } },
    { $group: { _id: '$date' } },
    { $sort: { _id: -1 } },
  ]);
  const dates = agg.map((d: any) => String(d?._id || '').trim()).filter(Boolean);
  distinctDatesCache = { dates, cachedAt: now };
  return dates;
}

// GET: Fetch Inward Receipts for Party Arrival Notifications (strictly date-wise unless explicit search/ALL)
export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const dateParam = searchParams.get('date')?.trim() || '';
    const searchParam = searchParams.get('search')?.trim() || '';
    const statusParam = searchParams.get('status')?.trim(); // 'all' | 'pending' | 'sent'
    const warehouseParam = searchParams.get('warehouse')?.trim();
    const forceDates = searchParams.get('refresh') === '1';

    // 1. Fetch distinct receipt dates via cached aggregation
    const sortedDistinctDates = await getSortedDistinctDates(forceDates);

    // Date-wise default: load ONLY the latest date on initial open instead of all 2,000+ rows
    const effectiveDate =
      dateParam && dateParam !== 'ALL'
        ? dateParam
        : !searchParam && dateParam !== 'ALL'
        ? sortedDistinctDates[0] || ''
        : '';

    const query: Record<string, any> = {};

    if (effectiveDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
        query.date = effectiveDate;
      } else {
        const escapedDate = effectiveDate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        query.date = new RegExp(`^${escapedDate}`, 'i');
      }
    }

    if (warehouseParam && warehouseParam !== 'ALL') {
      const escapedWh = warehouseParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.warehouse = new RegExp(`^${escapedWh}$`, 'i');
    }

    if (statusParam === 'pending') {
      query.messageSent = { $ne: true };
    } else if (statusParam === 'sent') {
      query.messageSent = true;
    }

    if (searchParam) {
      const escaped = searchParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      query.$or = [
        { receipt: regex },
        { warehouseEntry: regex },
        { mainMarka: regex },
        { subMarka: regex },
        { party: regex },
        { english: regex },
        { commodity: regex },
        { phone: regex },
        { partyPhone: regex },
      ];
    }

    const receipts = await WarehouseReceipt.find(query)
      .select(
        '_id receipt warehouse warehouseEntry date mainMarka subMarka party english commodity chinese quantity weight volume phone partyPhone rate "Overall / Receipt Freight Rate" salesRate messageSent messageSentAt messageSentDate createdAt'
      )
      .sort({ date: -1, createdAt: -1 })
      .limit(effectiveDate ? 500 : searchParam ? 300 : 500)
      .lean();

    // 2. Fetch all MarkaAddress records to auto-populate party mobile numbers for marks missing phone
    const marksNeedingPhone = Array.from(
      new Set(
        receipts
          .filter((r: any) => !r.phone && !r.partyPhone && (r.mainMarka || r.subMarka))
          .map((r: any) => (r.mainMarka || r.subMarka || '').trim().toUpperCase())
          .filter(Boolean)
      )
    );

    const markaDirectory = new Map<string, string>();
    if (marksNeedingPhone.length > 0) {
      const markaDocs = await MarkaAddress.find({
        marka: { $in: marksNeedingPhone.map((m) => new RegExp(`^${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')) },
      }).select('marka phone').lean();

      for (const m of markaDocs) {
        if (m.phone && m.phone.trim()) {
          markaDirectory.set(m.marka.toUpperCase().trim(), m.phone.trim());
        }
      }
    }

    // 3. Find if any receipts or markas are linked to public tracking links
    const receiptNumbers = Array.from(
      new Set(receipts.map((r: any) => String(r.receipt || '').trim()).filter(Boolean))
    );
    const markNames = Array.from(
      new Set(
        receipts
          .map((r: any) => (r.mainMarka || r.subMarka || r.party || '').trim())
          .filter(Boolean)
      )
    );

    const trackingDocs =
      receiptNumbers.length > 0 || markNames.length > 0
        ? await ReceiptTracking.find({
            $or: [
              ...(receiptNumbers.length > 0 ? [{ 'receipts.receiptNo': { $in: receiptNumbers } }] : []),
              ...(markNames.length > 0
                ? [{ name: { $in: markNames.slice(0, 120).map((m) => new RegExp(`^${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')) } }]
                : []),
            ],
          })
            .select('token name receipts.receiptNo')
            .lean()
        : [];

    const receiptToTokenMap = new Map<string, string>();
    const markaToTokenMap = new Map<string, string>();

    trackingDocs.forEach((doc: any) => {
      const docToken = doc.token;
      if (doc.name) {
        markaToTokenMap.set(doc.name.trim().toUpperCase(), docToken);
      }
      (doc.receipts || []).forEach((rec: any) => {
        if (rec.receiptNo) {
          receiptToTokenMap.set(String(rec.receiptNo).trim(), docToken);
        }
      });
    });

    // Also populate stats for the selected date / filter
    let totalCartons = 0;
    let totalWeight = 0;
    let totalVolume = 0;
    let pendingCount = 0;
    let sentCount = 0;

    const formattedReceipts = receipts.map((r: any) => {
      const markKey = (r.mainMarka || r.subMarka || '').trim().toUpperCase();
      const resolvedPhone = r.phone || r.partyPhone || markaDirectory.get(markKey) || '';

      const isSent = Boolean(r.messageSent);
      if (isSent) {
        sentCount++;
      } else {
        pendingCount++;
      }

      const q = parseInt(String(r.quantity || 0), 10);
      if (!isNaN(q)) totalCartons += q;

      const wt = parseFloat(String(r.weight || 0));
      if (!isNaN(wt)) totalWeight += wt;

      const vol = parseFloat(String(r.volume || 0));
      if (!isNaN(vol)) totalVolume += vol;

      return {
        _id: String(r._id),
        receipt: r.receipt || '',
        warehouse: r.warehouse || 'RS-21 Warehouse',
        warehouseEntry: r.warehouseEntry || '',
        date: r.date || '',
        mainMarka: r.mainMarka || '',
        subMarka: r.subMarka || '',
        party: r.party || '',
        english: r.english || r.commodity || '',
        commodity: r.commodity || '',
        chinese: r.chinese || '',
        quantity: r.quantity || 0,
        weight: r.weight || '0',
        volume: r.volume || '0',
        phone: resolvedPhone,
        rate: r['Overall / Receipt Freight Rate'] || r.salesRate || r.rate || '',
        trackingToken: receiptToTokenMap.get(String(r.receipt || '').trim()) || markaToTokenMap.get(markKey) || null,
        trackingUrl: (receiptToTokenMap.get(String(r.receipt || '').trim()) || markaToTokenMap.get(markKey))
          ? `/track/${receiptToTokenMap.get(String(r.receipt || '').trim()) || markaToTokenMap.get(markKey)}`
          : null,
        messageSent: isSent,
        messageSentAt: r.messageSentAt ? new Date(r.messageSentAt).toISOString() : null,
        messageSentDate: r.messageSentDate || (r.messageSentAt ? formatGlobalDate(r.messageSentAt) : ''),
      };
    });

    return NextResponse.json({
      success: true,
      selectedDate: effectiveDate,
      receipts: formattedReceipts,
      distinctDates: sortedDistinctDates,
      stats: {
        total: formattedReceipts.length,
        pending: pendingCount,
        sent: sentCount,
        totalCartons,
        totalWeight: Math.round(totalWeight * 100) / 100,
        totalVolume: Math.round(totalVolume * 100) / 100,
      },
    });
  } catch (error: any) {
    console.error('Error fetching notification receipts:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to fetch notification receipts' },
      { status: 500 }
    );
  }
}

// POST: Manage Notification Actions (mark-sent, mark-unsent, save-mobile)
export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const { action } = body;

    // ACTION 1: Mark Message as Sent & Record Timestamp
    if (action === 'mark-sent') {
      const { receiptId, receiptIds, receipt, warehouse, rate, message } = body;
      const now = new Date();
      const dateFormatted = formatGlobalDate(now);
      const nowIso = now.toISOString();

      // Extract rate if passed directly or if present in message text
      let cleanRate = String(rate || '').trim();
      if (!cleanRate && message) {
        const m = String(message).match(/(?:^|\n|\r|[\s,;])(?:Overall\s*[\/\-]?\s*Receipt\s*)?(?:Freight\s*)?Rate[:\s\-]*([^\n\r,]+)/i);
        if (m && m[1]) {
          cleanRate = m[1].trim();
        }
      }

      const updatePayload: Record<string, any> = {
        messageSent: true,
        messageSentAt: now,
        messageSentDate: dateFormatted,
      };
      // Strictly do not overwrite or modify current data if rate was not provided
      // When rate is present, save strictly into DB field "Overall / Receipt Freight Rate" and "rate"
      if (cleanRate) {
        updatePayload.rate = cleanRate;
        updatePayload['Overall / Receipt Freight Rate'] = cleanRate;
      }

      if (Array.isArray(receiptIds) && receiptIds.length > 0) {
        await WarehouseReceipt.updateMany(
          { _id: { $in: receiptIds } },
          { $set: updatePayload }
        );
        const docs = await WarehouseReceipt.find({ _id: { $in: receiptIds } }, { receipt: 1, receiptNumber: 1 });
        const recList = docs.map((d: any) => d.receipt || d.receiptNumber).filter(Boolean);
        if (recList.length > 0) {
          await Shipment.updateMany(
            { receipt: { $in: recList } },
            { $set: updatePayload }
          );
        }
        return NextResponse.json({
          success: true,
          messageSent: true,
          messageSentAt: nowIso,
          messageSentDate: dateFormatted,
          rate: cleanRate || undefined,
          updatedCount: receiptIds.length,
        });
      }

      let effectiveReceiptNo = receipt ? receipt.trim() : '';

      if (receiptId) {
        const updatedDoc = await WarehouseReceipt.findByIdAndUpdate(receiptId, {
          $set: updatePayload,
        }, { new: true });
        if (!effectiveReceiptNo && updatedDoc) {
          effectiveReceiptNo = updatedDoc.receipt || updatedDoc.receiptNumber || '';
        }
      } else if (effectiveReceiptNo) {
        const query: Record<string, any> = { receipt: effectiveReceiptNo };
        if (warehouse) query.warehouse = warehouse.trim();
        await WarehouseReceipt.updateMany(query, {
          $set: updatePayload,
        });
      } else {
        return NextResponse.json({ error: 'Receipt identifier required' }, { status: 400 });
      }

      // Also sync to matching Shipment documents if any
      if (effectiveReceiptNo) {
        await Shipment.updateMany(
          { receipt: effectiveReceiptNo },
          { $set: updatePayload }
        );
      }

      return NextResponse.json({
        success: true,
        messageSent: true,
        messageSentAt: nowIso,
        messageSentDate: dateFormatted,
        rate: cleanRate || undefined,
      });
    }

    // ACTION 2: Mark Message as Unsent
    if (action === 'mark-unsent') {
      const { receiptId, receiptIds, receipt } = body;

      if (Array.isArray(receiptIds) && receiptIds.length > 0) {
        await WarehouseReceipt.updateMany(
          { _id: { $in: receiptIds } },
          {
            $set: {
              messageSent: false,
              messageSentAt: null,
              messageSentDate: '',
            },
          }
        );
        return NextResponse.json({ success: true, messageSent: false });
      }

      if (receiptId) {
        await WarehouseReceipt.findByIdAndUpdate(receiptId, {
          $set: {
            messageSent: false,
            messageSentAt: null,
            messageSentDate: '',
          },
        });
      } else if (receipt) {
        await WarehouseReceipt.updateMany(
          { receipt: receipt.trim() },
          {
            $set: {
              messageSent: false,
              messageSentAt: null,
              messageSentDate: '',
            },
          }
        );
      }

      return NextResponse.json({ success: true, messageSent: false });
    }

    // ACTION 3: Save Party Mobile Number For Future Reference
    if (action === 'save-mobile') {
      const { receiptId, receipt, marka, party, phone } = body;
      const cleanPhone = String(phone || '').trim();

      if (!cleanPhone) {
        return NextResponse.json({ error: 'Phone number is required' }, { status: 400 });
      }

      // 1. Update this Warehouse Receipt
      if (receiptId) {
        await WarehouseReceipt.findByIdAndUpdate(receiptId, {
          $set: {
            phone: cleanPhone,
            partyPhone: cleanPhone,
          },
        });
      } else if (receipt) {
        await WarehouseReceipt.updateMany(
          { receipt: receipt.trim() },
          {
            $set: {
              phone: cleanPhone,
              partyPhone: cleanPhone,
            },
          }
        );
      }

      // 2. Also update matching Shipment records
      if (receipt) {
        await Shipment.updateMany(
          { receipt: receipt.trim() },
          {
            $set: {
              phone: cleanPhone,
              partyPhone: cleanPhone,
            },
          }
        );
      }

      // 3. Save into MarkaAddress directory for FUTURE REFERENCE
      const effectiveMarka = (marka || '').trim().toUpperCase();
      if (effectiveMarka) {
        await MarkaAddress.findOneAndUpdate(
          { marka: new RegExp(`^${effectiveMarka.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          {
            $set: {
              phone: cleanPhone,
              purchaserName: party || effectiveMarka,
            },
            $setOnInsert: {
              marka: effectiveMarka,
              registrationType: 'Unregistered',
              state: 'Delhi',
            },
          },
          { upsert: true, new: true }
        );

        // Also update all other warehouse receipts with the same Mark that don't have a phone
        await WarehouseReceipt.updateMany(
          {
            $or: [{ mainMarka: effectiveMarka }, { subMarka: effectiveMarka }],
            phone: { $in: ['', null] },
          },
          {
            $set: {
              phone: cleanPhone,
              partyPhone: cleanPhone,
            },
          }
        );
      }

      return NextResponse.json({
        success: true,
        phone: cleanPhone,
        message: `Mobile number ${cleanPhone} saved for Mark '${effectiveMarka || receipt}' for future reference!`,
      });
    }

    // ACTION 4: Save Warehouse Entry Record #
    if (action === 'save-entry') {
      const { receiptId, receipt, warehouseEntry } = body;
      const cleanEntry = String(warehouseEntry || '').trim();

      if (receiptId) {
        await WarehouseReceipt.findByIdAndUpdate(receiptId, {
          $set: { warehouseEntry: cleanEntry },
        });
      } else if (receipt) {
        await WarehouseReceipt.updateMany(
          { receipt: receipt.trim() },
          { $set: { warehouseEntry: cleanEntry } }
        );
      }

      if (receipt) {
        await Shipment.updateMany(
          { receipt: receipt.trim() },
          { $set: { warehouseEntry: cleanEntry } }
        );
      }

      return NextResponse.json({
        success: true,
        warehouseEntry: cleanEntry,
        message: `Warehouse Entry #${cleanEntry} saved successfully!`,
      });
    }

    // ACTION 5: Save Freight / Shipping Rate for Receipt
    if (action === 'save-rate') {
      const { receiptId, receipt, rate, message } = body;
      let cleanRate = String(rate || '').trim();
      if (!cleanRate && message) {
        const m = String(message).match(/(?:^|\n|\r|[\s,;])(?:Overall\s*[\/\-]?\s*Receipt\s*)?(?:Freight\s*)?Rate[:\s\-]*([^\n\r,]+)/i);
        if (m && m[1]) {
          cleanRate = m[1].trim();
        }
      }

      let effectiveReceiptNo = receipt ? receipt.trim() : '';

      if (cleanRate) {
        const rateUpdate = {
          rate: cleanRate,
          'Overall / Receipt Freight Rate': cleanRate,
        };

        if (receiptId) {
          const updatedDoc = await WarehouseReceipt.findByIdAndUpdate(receiptId, {
            $set: rateUpdate,
          }, { new: true });
          if (!effectiveReceiptNo && updatedDoc) {
            effectiveReceiptNo = updatedDoc.receipt || updatedDoc.receiptNumber || '';
          }
        }

        if (effectiveReceiptNo) {
          // Strictly save rate receipt no. wise without changing any other fields in current DB
          await WarehouseReceipt.updateMany(
            { $or: [{ receipt: effectiveReceiptNo }, { receiptNumber: effectiveReceiptNo }] },
            { $set: rateUpdate }
          );

          await Shipment.updateMany(
            { receipt: effectiveReceiptNo },
            { $set: rateUpdate }
          );
        }
      }

      return NextResponse.json({
        success: true,
        rate: cleanRate,
        message: `Saved Overall / Receipt Freight Rate "${cleanRate || 'None'}" for Receipt ${effectiveReceiptNo || receiptId}!`,
      });
    }

    return NextResponse.json({ error: 'Invalid action provided' }, { status: 400 });
  } catch (error: any) {
    console.error('Error handling notification action:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to process notification action' },
      { status: 500 }
    );
  }
}
