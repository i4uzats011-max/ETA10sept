import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/lib/mongodb';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { isStaffOrAdminAuthenticated, isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import { translateToEnglish, hasChineseCharacters } from '@/lib/translate';
import { computeContainerStatus } from '@/lib/containerStatus';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Lean field projection for fast admin/staff list views (excludes large nested payloads like jsonCargoData)
const SHIPMENT_LIST_PROJECTION = {
  receipt: 1,
  container: 1,
  containerNumber: 1,
  blNumber: 1,
  shippingLine: 1,
  stockstatus: 1,
  warehouse: 1,
  date: 1,
  warehouseEntry: 1,
  quantity: 1,
  weight: 1,
  volume: 1,
  commodity: 1,
  chinese: 1,
  english: 1,
  packaging: 1,
  subMarka: 1,
  mainMarka: 1,
  eta: 1,
  previousEta: 1,
  etaChangeMessage: 1,
  status: 1,
  shippedFrom: 1,
  shippedTo: 1,
  currentLocation: 1,
  startDate: 1,
  destinationDate: 1,
  vesselName: 1,
  voyageNumber: 1,
  lastApiSync: 1,
  etaUpdatedAt: 1,
  deliveryDate: 1,
  daysToDeliver: 1,
  isDelivered: 1,
  party: 1,
  loadingDate: 1,
  receiptId: 1,
  originalTotalQuantity: 1,
  isSplit: 1,
  splitIndex: 1,
  rawEta: 1,
  portDate: 1,
  etaBufferDays: 1,
  lastModifiedBy: 1,
  lastModifiedByRole: 1,
  rate: 1,
  'Overall / Receipt Freight Rate': 1,
  rateFixed: 1,
  remarks: 1,
  messageSent: 1,
  messageSentAt: 1,
  messageSentDate: 1,
  uploadBatchId: 1,
  uploadedAt: 1,
  createdAt: 1,
};

// Minimal projection specifically for /admin/view Cargo Master Table
const COMPACT_VIEW_PROJECTION = {
  receipt: 1,
  container: 1,
  containerNumber: 1,
  blNumber: 1,
  shippingLine: 1,
  stockstatus: 1,
  warehouse: 1,
  date: 1,
  warehouseEntry: 1,
  quantity: 1,
  weight: 1,
  volume: 1,
  commodity: 1,
  english: 1,
  subMarka: 1,
  mainMarka: 1,
  eta: 1,
  status: 1,
  shippedFrom: 1,
  shippedTo: 1,
  startDate: 1,
  destinationDate: 1,
  deliveryDate: 1,
  isDelivered: 1,
  party: 1,
  receiptId: 1,
  rawEta: 1,
  portDate: 1,
  uploadedAt: 1,
};

// Short-TTL in-memory cache for Container lookup (avoids re-reading 181 containers on every chunk)
let cachedContainers: { data: any[]; expiresAt: number } | null = null;
const CONTAINER_CACHE_TTL_MS = 30_000;

// Short-TTL in-memory cache for lightweight filter metadata (?meta=true)
let cachedMeta: { data: any; expiresAt: number } | null = null;
const META_CACHE_TTL_MS = 30_000;

async function getContainersForEnrichment(bypassCache = false): Promise<any[]> {
  const now = Date.now();
  if (!bypassCache && cachedContainers && cachedContainers.expiresAt > now) {
    return cachedContainers.data;
  }
  const data = await Container.find({})
    .select('container containerNumber isDelivered deliveryDate status destinationDate eta rawEta portDate shippedTo remarks')
    .lean();
  cachedContainers = { data, expiresAt: now + CONTAINER_CACHE_TTL_MS };
  return data;
}

function buildContainerMap(containers: any[]) {
  const cMap = new Map<string, any>();
  for (const c of containers as any[]) {
    cMap.set(String(c.container || '').toUpperCase().trim(), c);
  }
  return cMap;
}

function applyContainerEnrichment(shipments: any[], cMap: Map<string, any>) {
  if (!Array.isArray(shipments) || shipments.length === 0) return shipments;
  return shipments.map((s: any) => {
    const obj = typeof s.toObject === 'function' ? s.toObject() : { ...s };
    const cDoc = cMap.get(String(obj.container || '').toUpperCase().trim());
    if (cDoc) {
      if (cDoc.isDelivered && !obj.isDelivered) obj.isDelivered = true;
      if (!obj.deliveryDate && cDoc.deliveryDate) obj.deliveryDate = cDoc.deliveryDate;
      if ((!obj.eta || obj.eta === 'N/A' || obj.eta === 'Pending') && cDoc.eta) obj.eta = cDoc.eta;
      if (!obj.destinationDate && cDoc.destinationDate) obj.destinationDate = cDoc.destinationDate;
      if (!obj.containerNumber && cDoc.containerNumber) obj.containerNumber = cDoc.containerNumber;
    }
    const computed = computeContainerStatus({
      container: obj.container || cDoc?.container,
      containerNumber: obj.containerNumber || cDoc?.containerNumber,
      isDelivered: Boolean(obj.isDelivered || cDoc?.isDelivered),
      deliveryDate: obj.deliveryDate || cDoc?.deliveryDate,
      status: obj.status || cDoc?.status,
      destinationDate: obj.destinationDate || cDoc?.destinationDate,
      eta: obj.eta || cDoc?.eta,
      rawEta: obj.rawEta || cDoc?.rawEta,
      portDate: obj.portDate || cDoc?.portDate,
      shippedTo: obj.shippedTo || cDoc?.shippedTo,
      remarks: cDoc?.remarks || obj.containerRemarks,
    });
    obj.status = computed.status;
    return obj;
  });
}

async function enrichShipmentsWithContainerStatus(shipments: any[], preloadedContainers?: any[]) {
  if (!Array.isArray(shipments) || shipments.length === 0) return shipments;
  if (preloadedContainers) {
    return applyContainerEnrichment(shipments, buildContainerMap(preloadedContainers));
  }
  const aliases = Array.from(
    new Set(shipments.map((s) => String(s.container || '').trim()).filter(Boolean))
  );
  const containers = aliases.length
    ? await Container.find({ container: { $in: aliases } })
        .select('container containerNumber isDelivered deliveryDate status destinationDate eta rawEta portDate shippedTo remarks')
        .lean()
    : [];
  return applyContainerEnrichment(shipments, buildContainerMap(containers));
}

// GET: Returns data for Admin 1 and Admin 2 (Staff)
export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const metaOnly = searchParams.get('meta') === 'true';
  const summaryOnly = searchParams.get('summary') === 'true';
  const suggestType = searchParams.get('suggest')?.trim(); // 'marka' | 'receipt' | 'container'
  const suggestQ = searchParams.get('q')?.trim() || '';
  const searchQuery = searchParams.get('search')?.trim();
  const fetchAll = searchParams.get('all') === 'true';
  const limitParam = searchParams.get('limit');
  const pageParam = searchParams.get('page');
  const skipParam = searchParams.get('skip');
  const beforeIdParam = searchParams.get('beforeId')?.trim();
  const skipCount = searchParams.get('skipCount') === '1';
  const fresh = searchParams.get('fresh') === '1';
  const isCompact = searchParams.get('compact') === 'true';
  const includeFull = searchParams.get('full') === 'true';

  // Server-side multi-select filter parameters (supports repeated params cleanly)
  const markas = searchParams.getAll('marka').map((v) => v.trim()).filter(Boolean);
  const mainMarkas = searchParams.getAll('mainMarka').map((v) => v.trim()).filter(Boolean);
  const subMarkas = searchParams.getAll('subMarka').map((v) => v.trim()).filter(Boolean);
  const receipts = searchParams.getAll('receipt').map((v) => v.trim()).filter(Boolean);
  const containersFilter = searchParams.getAll('container').map((v) => v.trim()).filter(Boolean);
  const actualContainersFilter = searchParams.getAll('actualContainer').map((v) => v.trim()).filter(Boolean);
  const carriersFilter = searchParams.getAll('carrier').map((v) => v.trim()).filter(Boolean);
  const statusesFilter = searchParams.getAll('status').map((v) => v.trim()).filter(Boolean);
  const warehouseEntriesFilter = searchParams.getAll('warehouseEntry').map((v) => v.trim()).filter(Boolean);

  const hasStructuredFilters = Boolean(
    markas.length ||
    mainMarkas.length ||
    subMarkas.length ||
    receipts.length ||
    containersFilter.length ||
    actualContainersFilter.length ||
    carriersFilter.length ||
    statusesFilter.length ||
    warehouseEntriesFilter.length
  );

  const projection = includeFull
    ? undefined
    : isCompact
    ? COMPACT_VIEW_PROJECTION
    : SHIPMENT_LIST_PROJECTION;

  try {
    await connectToDatabase();

    // ULTRA-FAST SUMMARY MODE: Returns only total document count (<50ms) for instant initial page load
    if (summaryOnly) {
      const total = await Shipment.estimatedDocumentCount();
      return NextResponse.json({ success: true, total });
    }

    // LIVE AUTOCOMPLETE SUGGESTIONS MODE: Search Marka, Receipt No, or Container No as user types
    if (suggestType) {
      const escaped = suggestQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = escaped ? new RegExp(escaped, 'i') : null;
      const maxResults = 100;

      if (suggestType === 'marka') {
        const matchMain = regex ? { mainMarka: regex } : { mainMarka: { $exists: true, $nin: ['', null] } };
        const matchSub = regex ? { subMarka: regex } : { subMarka: { $exists: true, $nin: ['', null] } };

        const [mainRes, subRes] = await Promise.all([
          Shipment.aggregate([
            { $match: matchMain },
            { $group: { _id: '$mainMarka', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
            { $limit: maxResults },
          ]),
          Shipment.aggregate([
            { $match: matchSub },
            { $group: { _id: '$subMarka', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
            { $limit: maxResults },
          ]),
        ]);

        const merged = new Map<string, { value: string; count: number; isMain: boolean; isSub: boolean }>();
        for (const r of mainRes) {
          const val = String(r._id || '').trim();
          if (!val) continue;
          merged.set(val, { value: val, count: r.count || 0, isMain: true, isSub: false });
        }
        for (const r of subRes) {
          const val = String(r._id || '').trim();
          if (!val) continue;
          const existing = merged.get(val);
          if (existing) {
            existing.count += r.count || 0;
            existing.isSub = true;
          } else {
            merged.set(val, { value: val, count: r.count || 0, isMain: false, isSub: true });
          }
        }

        const qLower = suggestQ.toLowerCase();
        const items = Array.from(merged.values())
          .sort((a, b) => {
            if (qLower) {
              const aStarts = a.value.toLowerCase().startsWith(qLower) ? 0 : 1;
              const bStarts = b.value.toLowerCase().startsWith(qLower) ? 0 : 1;
              if (aStarts !== bStarts) return aStarts - bStarts;
            }
            return a.value.localeCompare(b.value);
          })
          .slice(0, maxResults);

        return NextResponse.json({ success: true, type: 'marka', items });
      }

      if (suggestType === 'receipt') {
        const matchCond = regex ? { receipt: regex } : { receipt: { $exists: true, $nin: ['', null] } };
        const res = await Shipment.aggregate([
          { $match: matchCond },
          { $group: { _id: '$receipt', count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
          { $limit: maxResults },
        ]);
        const qLower = suggestQ.toLowerCase();
        const items = res
          .map((r: any) => ({ value: String(r._id || '').trim(), count: r.count || 0 }))
          .filter((i: any) => Boolean(i.value))
          .sort((a: any, b: any) => {
            if (qLower) {
              const aStarts = a.value.toLowerCase().startsWith(qLower) ? 0 : 1;
              const bStarts = b.value.toLowerCase().startsWith(qLower) ? 0 : 1;
              if (aStarts !== bStarts) return aStarts - bStarts;
            }
            return a.value.localeCompare(b.value);
          });
        return NextResponse.json({ success: true, type: 'receipt', items });
      }

      if (suggestType === 'container') {
        const matchAlias = regex ? { container: regex } : { container: { $exists: true, $nin: ['', null] } };
        const matchActual = regex ? { containerNumber: regex } : { containerNumber: { $exists: true, $nin: ['', null] } };

        const [aliasRes, actualRes] = await Promise.all([
          Shipment.aggregate([
            { $match: matchAlias },
            { $group: { _id: '$container', count: { $sum: 1 }, actual: { $first: '$containerNumber' } } },
            { $sort: { _id: 1 } },
            { $limit: maxResults },
          ]),
          regex
            ? Shipment.aggregate([
                { $match: matchActual },
                { $group: { _id: '$containerNumber', count: { $sum: 1 }, alias: { $first: '$container' } } },
                { $sort: { _id: 1 } },
                { $limit: maxResults },
              ])
            : Promise.resolve([]),
        ]);

        const merged = new Map<string, { value: string; count: number; hint?: string }>();
        for (const r of aliasRes) {
          const val = String(r._id || '').trim();
          if (!val) continue;
          merged.set(val, { value: val, count: r.count || 0, hint: r.actual || undefined });
        }
        for (const r of actualRes) {
          const val = String(r._id || '').trim();
          if (!val || merged.has(val)) continue;
          merged.set(val, { value: val, count: r.count || 0, hint: r.alias ? `Alias: ${r.alias}` : undefined });
        }

        const items = Array.from(merged.values())
          .sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true }))
          .slice(0, maxResults);

        return NextResponse.json({ success: true, type: 'container', items });
      }

      return NextResponse.json({ success: true, items: [] });
    }

    // FAST METADATA MODE: Load ONLY unique Marka (Main + Sub unified), Receipt Nos, and Container Nos
    if (metaOnly) {
      const now = Date.now();
      if (!fresh && cachedMeta && cachedMeta.expiresAt > now) {
        return NextResponse.json(cachedMeta.data);
      }

      const [facet] = await Shipment.aggregate([
        {
          $facet: {
            total: [{ $count: 'count' }],
            mainMarks: [
              { $match: { mainMarka: { $exists: true, $nin: ['', null] } } },
              { $group: { _id: '$mainMarka', count: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            subMarks: [
              { $match: { subMarka: { $exists: true, $nin: ['', null] } } },
              { $group: { _id: '$subMarka', count: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            receipts: [
              { $match: { receipt: { $exists: true, $nin: ['', null] } } },
              { $group: { _id: '$receipt', count: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            containers: [
              { $match: { container: { $exists: true, $nin: ['', null] } } },
              { $group: { _id: '$container', count: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            actualContainers: [
              { $match: { containerNumber: { $exists: true, $nin: ['', null] } } },
              { $group: { _id: '$containerNumber', count: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            carriers: [
              { $match: { shippingLine: { $exists: true, $nin: ['', null] } } },
              { $group: { _id: '$shippingLine', count: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
            warehouseEntries: [
              { $match: { warehouseEntry: { $exists: true, $nin: ['', null] } } },
              { $group: { _id: '$warehouseEntry', count: { $sum: 1 } } },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ]);

      // Combine Main Marka and Sub Marka into one unified Marka list (with combined counts)
      const markaCountMap = new Map<string, number>();
      const mainMarkCounts: Record<string, number> = {};
      const subMarkCounts: Record<string, number> = {};

      for (const m of facet?.mainMarks || []) {
        const val = String(m._id || '').trim();
        if (!val) continue;
        mainMarkCounts[val] = m.count || 0;
        markaCountMap.set(val, (markaCountMap.get(val) || 0) + (m.count || 0));
      }
      for (const s of facet?.subMarks || []) {
        const val = String(s._id || '').trim();
        if (!val) continue;
        subMarkCounts[val] = s.count || 0;
        markaCountMap.set(val, (markaCountMap.get(val) || 0) + (s.count || 0));
      }

      const markasList = Array.from(markaCountMap.keys()).sort((a, b) => a.localeCompare(b));
      const markaCounts: Record<string, number> = {};
      for (const k of markasList) {
        markaCounts[k] = markaCountMap.get(k) || 0;
      }

      const receiptCounts: Record<string, number> = {};
      const receiptsList = (facet?.receipts || []).map((r: any) => {
        const val = String(r._id || '').trim();
        receiptCounts[val] = r.count || 0;
        return val;
      }).filter(Boolean);

      const carrierCounts: Record<string, number> = {};
      const carriersList = (facet?.carriers || []).map((c: any) => {
        const val = String(c._id || '').trim();
        carrierCounts[val] = c.count || 0;
        return val;
      }).filter(Boolean);

      const metaPayload = {
        success: true,
        total: facet?.total?.[0]?.count || 0,
        markas: markasList,
        markaCounts,
        mainMarks: Object.keys(mainMarkCounts),
        mainMarkCounts,
        subMarks: Object.keys(subMarkCounts),
        subMarkCounts,
        receipts: receiptsList,
        receiptCounts,
        containers: (facet?.containers || []).map((c: any) => String(c._id || '').trim()).filter(Boolean),
        actualContainers: (facet?.actualContainers || []).map((c: any) => String(c._id || '').trim()).filter(Boolean),
        carriers: carriersList,
        carrierCounts,
        warehouseEntries: (facet?.warehouseEntries || []).map((w: any) => String(w._id || '').trim()).filter(Boolean),
        statuses: ['Pending', 'In Transit', 'Arrived', 'Processing for Clearance', 'Delivered'],
      };

      cachedMeta = { data: metaPayload, expiresAt: now + META_CACHE_TTL_MS };
      return NextResponse.json(metaPayload);
    }

    if (fetchAll) {
      const parsedLimit = limitParam ? parseInt(limitParam, 10) : 25000;
      const limit = Math.max(1, Math.min(Number.isFinite(parsedLimit) ? parsedLimit : 25000, 100000));
      const parsedPage = pageParam ? parseInt(pageParam, 10) : null;
      const parsedSkip = skipParam ? parseInt(skipParam, 10) : null;
      const validBeforeId =
        beforeIdParam && mongoose.Types.ObjectId.isValid(beforeIdParam)
          ? new mongoose.Types.ObjectId(beforeIdParam)
          : null;

      const hasPagination = Boolean(
        validBeforeId ||
        (parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1) ||
        (parsedSkip !== null && Number.isFinite(parsedSkip) && parsedSkip >= 0)
      );
      const skip = validBeforeId
        ? 0
        : parsedSkip !== null && Number.isFinite(parsedSkip) && parsedSkip >= 0
        ? parsedSkip
        : parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1
        ? (parsedPage - 1) * limit
        : 0;
      const page = parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1
        ? parsedPage
        : Math.floor(skip / limit) + 1;

      const filter: Record<string, any> = validBeforeId ? { _id: { $lt: validBeforeId } } : {};

      // Run shipments fetch, optional total count, and container status lookup in parallel
      const shipmentQuery = Shipment.find(filter, projection)
        .sort({ _id: -1 })
        .skip(skip)
        .limit(limit)
        .batchSize(Math.min(limit, 5000))
        .lean();

      const [rawShipments, total, allContainers] = await Promise.all([
        shipmentQuery,
        hasPagination && !skipCount ? Shipment.countDocuments({}) : Promise.resolve(null),
        getContainersForEnrichment(fresh),
      ]);

      const shipments = await enrichShipmentsWithContainerStatus(rawShipments, allContainers);
      const effectiveTotal = total ?? shipments.length;
      const nextBeforeId =
        shipments.length > 0 ? String(shipments[shipments.length - 1]._id) : null;
      const hasMore = hasPagination
        ? validBeforeId
          ? shipments.length === limit
          : skip + shipments.length < effectiveTotal
        : false;

      return NextResponse.json({
        shipments,
        count: shipments.length,
        total: total ?? undefined,
        page,
        skip,
        limit,
        nextBeforeId,
        totalPages: total !== null ? Math.max(1, Math.ceil(total / limit)) : undefined,
        hasMore,
      });
    }

    // If neither search query nor structured filters are provided, return empty array for search-first admin mode
    if (!searchQuery && !hasStructuredFilters) {
      return NextResponse.json({ shipments: [], count: 0, message: 'Search query, filters, meta=true, or all=true required' });
    }

    const andConditions: Record<string, any>[] = [];

    if (markas.length > 0) {
      andConditions.push({
        $or: [{ mainMarka: { $in: markas } }, { subMarka: { $in: markas } }],
      });
    }
    if (mainMarkas.length > 0) {
      andConditions.push({ mainMarka: { $in: mainMarkas } });
    }
    if (subMarkas.length > 0) {
      andConditions.push({ subMarka: { $in: subMarkas } });
    }
    if (receipts.length > 0) {
      andConditions.push({ receipt: { $in: receipts } });
    }
    if (containersFilter.length > 0) {
      andConditions.push({
        $or: [
          { container: { $in: containersFilter } },
          { containerNumber: { $in: containersFilter } },
        ],
      });
    }
    if (actualContainersFilter.length > 0) {
      andConditions.push({ containerNumber: { $in: actualContainersFilter } });
    }
    if (carriersFilter.length > 0) {
      andConditions.push({ shippingLine: { $in: carriersFilter } });
    }
    if (warehouseEntriesFilter.length > 0) {
      andConditions.push({ warehouseEntry: { $in: warehouseEntriesFilter } });
    }

    if (searchQuery) {
      const regex = new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      andConditions.push({
        $or: [
          { receipt: regex },
          { container: regex },
          { containerNumber: regex },
          { blNumber: regex },
          { shippingLine: regex },
          { commodity: regex },
          { english: regex },
          { status: regex },
          { warehouseEntry: regex },
          { stockstatus: regex },
          { warehouse: regex },
          { mainMarka: regex },
          { subMarka: regex },
          { party: regex },
          { date: regex },
        ],
      });
    }

    const mongoQuery = andConditions.length === 1 ? andConditions[0] : andConditions.length > 1 ? { $and: andConditions } : {};
    const searchLimit = limitParam ? Math.min(parseInt(limitParam, 10), 100000) : 5000;

    const [rawShipments, allContainers] = await Promise.all([
      Shipment.find(mongoQuery, projection)
        .sort({ _id: -1 })
        .limit(searchLimit)
        .batchSize(Math.min(searchLimit, 5000))
        .lean(),
      getContainersForEnrichment(fresh),
    ]);

    let shipments = await enrichShipmentsWithContainerStatus(rawShipments, allContainers);
    if (statusesFilter.length > 0) {
      const statusSet = new Set(statusesFilter);
      shipments = shipments.filter((s: any) => statusSet.has(s.status));
    }
    return NextResponse.json({ shipments, count: shipments.length });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch shipments' }, { status: 500 });
  }
}

// Single-row edit (PUT) - SUPER ADMIN ONLY (Direct DB update, Zero API calls)
export async function PUT(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { id, ...updateFields } = body;

    if (!id) {
      return NextResponse.json({ error: 'Shipment ID is required for editing' }, { status: 400 });
    }

    await connectToDatabase();

    const existing = await Shipment.findById(id);
    if (!existing) {
      return NextResponse.json({ error: 'Shipment not found' }, { status: 404 });
    }

    if (updateFields.eta !== undefined && updateFields.eta !== existing.eta) {
      updateFields.etaUpdatedAt = new Date();
    }

    // Auto-translate Chinese commodity name if provided or updated
    const rawCn = updateFields.chinese || (hasChineseCharacters(updateFields.commodity) ? updateFields.commodity : '');
    if (rawCn && hasChineseCharacters(rawCn)) {
      if (!updateFields.english || updateFields.english === 'General Merchandise' || hasChineseCharacters(updateFields.english)) {
        updateFields.english = translateToEnglish(rawCn);
      }
      if (!updateFields.chinese) {
        updateFields.chinese = rawCn;
      }
    }

    const authUser = getAuthenticatedUser(req);
    updateFields.lastModifiedBy = authUser.username;
    updateFields.lastModifiedByRole = authUser.role;

    if (updateFields.rate !== undefined) {
      updateFields['Overall / Receipt Freight Rate'] = String(updateFields.rate).trim();
    }

    // Direct database update: Zero external API calls during user edits
    const updated = await Shipment.findByIdAndUpdate(id, { $set: updateFields }, { new: true });

    if (updateFields.blNumber !== undefined && updated?.container) {
      await Container.findOneAndUpdate(
        { container: updated.container },
        { $set: { blNumber: updateFields.blNumber } }
      ).catch(() => {});
    }

    // Sync "Overall / Receipt Freight Rate" receipt no. wise to WarehouseReceipt if updated
    if (updateFields.rate !== undefined && updated?.receipt) {
      const cleanRate = String(updateFields.rate).trim();
      await WarehouseReceipt.updateMany(
        { $or: [{ receipt: String(updated.receipt).trim() }, { receiptNumber: String(updated.receipt).trim() }] },
        { $set: { rate: cleanRate, 'Overall / Receipt Freight Rate': cleanRate } }
      );
    }

    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'Shipment',
      entityId: String(id),
      description: `Updated cargo shipment ${updated?.receipt || id} (Container: ${updated?.container || 'N/A'})`,
      details: { id, receipt: updated?.receipt, container: updated?.container, updatedFields: Object.keys(updateFields) },
    });

    return NextResponse.json({ success: true, shipment: updated });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to update shipment' }, { status: 500 });
  }
}

// Single-row or batch delete (DELETE) - SUPER ADMIN ONLY
export async function DELETE(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const idFromQuery = searchParams.get('id');

    let idToDelete = idFromQuery;

    if (!idToDelete) {
      try {
        const body = await req.json();
        idToDelete = body.id;
      } catch {
        // Body reading optional
      }
    }

    if (!idToDelete) {
      return NextResponse.json({ error: 'Shipment ID is required' }, { status: 400 });
    }

    await connectToDatabase();

    const existingShipment = await Shipment.findById(idToDelete);
    if (!existingShipment) {
      return NextResponse.json({ error: 'Shipment record not found' }, { status: 404 });
    }

    const qtyToRestore = parseInt(String(existingShipment.quantity || 0), 10) || 0;
    if (existingShipment.receipt) {
      let whReceipt: any = null;
      if (existingShipment.receiptId) {
        whReceipt = await WarehouseReceipt.findById(existingShipment.receiptId);
      }
      if (!whReceipt) {
        const whFilter: any = {
          receipt: new RegExp(`^${existingShipment.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (existingShipment.warehouse) {
          whFilter.warehouse = new RegExp(`^${existingShipment.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        whReceipt = await WarehouseReceipt.findOne(whFilter);
      }
      if (!whReceipt) {
        whReceipt = await WarehouseReceipt.findOne({
          receipt: new RegExp(`^${existingShipment.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
      }
      if (whReceipt) {
        whReceipt.loadedQuantity = Math.max(0, (whReceipt.loadedQuantity || 0) - qtyToRestore);
        whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
        if (whReceipt.loadedQuantity <= 0) {
          whReceipt.status = 'Received in Warehouse';
          whReceipt.stockstatus = 'In Stock';
        } else {
          whReceipt.status = 'Partially Loaded';
          whReceipt.stockstatus = 'Partially Dispatched';
        }
        await whReceipt.save();
      }
    }

    if (existingShipment.container) {
      await Container.findOneAndUpdate(
        { container: existingShipment.container },
        {
          $inc: {
            shipmentCount: -1,
            totalQuantity: -qtyToRestore,
          },
        }
      );
    }

    const deleted = await Shipment.findByIdAndDelete(idToDelete);

    await recordEditLog(req, {
      action: 'DELETE',
      entityType: 'Shipment',
      entityId: String(idToDelete),
      description: `Deleted cargo shipment ${existingShipment.receipt} from container ${existingShipment.container || 'N/A'} (Restored ${qtyToRestore} ctns to warehouse)`,
      details: { id: idToDelete, receipt: existingShipment.receipt, container: existingShipment.container, quantity: qtyToRestore },
    });

    return NextResponse.json({ success: true, message: 'Shipment deleted successfully and warehouse stock restored.' });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to delete shipment' }, { status: 500 });
  }
}

// Bulk Actions (POST) - SUPER ADMIN ONLY
export async function POST(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { action, ids, updateData } = body;

    if (action === 'create') {
      const createData = body.shipment || body.data;
      if (!createData || !createData.container || !createData.receipt) {
        return NextResponse.json({ error: 'Receipt and Container are required for creating a shipment' }, { status: 400 });
      }

      const authUser = getAuthenticatedUser(req);
      const hasValidEta = createData.eta && createData.eta !== 'N/A' && createData.eta !== 'Pending';
      const created = await Shipment.create({
        ...createData,
        uploadedAt: new Date(),
        lastModifiedBy: authUser.username,
        lastModifiedByRole: authUser.role,
        eta: createData.eta || 'N/A',
        ...(hasValidEta ? { etaUpdatedAt: new Date() } : {}),
        status: createData.status || 'Pending',
      });

      if (createData.rate && created.receipt) {
        const cleanRate = String(createData.rate).trim();
        await WarehouseReceipt.updateMany(
          { $or: [{ receipt: String(created.receipt).trim() }, { receiptNumber: String(created.receipt).trim() }] },
          { $set: { rate: cleanRate, 'Overall / Receipt Freight Rate': cleanRate } }
        );
        await Shipment.findByIdAndUpdate(created._id, {
          $set: { 'Overall / Receipt Freight Rate': cleanRate },
        });
      }

      if (createData.blNumber && created.container) {
        await Container.findOneAndUpdate(
          { container: String(created.container).trim() },
          { $set: { blNumber: String(createData.blNumber).trim() } }
        ).catch(() => {});
      }

      await recordEditLog(req, {
        action: 'CREATE',
        entityType: 'Shipment',
        entityId: String(created._id),
        description: `Created shipment for receipt ${created.receipt} in container ${created.container}`,
        details: { receipt: created.receipt, container: created.container, quantity: created.quantity },
      });

      return NextResponse.json({
        success: true,
        message: 'Shipment created successfully',
        shipment: created,
      });
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'No item IDs provided for bulk action' }, { status: 400 });
    }

    await connectToDatabase();

    if (action === 'bulk-delete') {
      const matchingShipments = await Shipment.find({ _id: { $in: ids } });

      // Restore stock in warehouse receipts and update container counts for each deleted shipment
      for (const s of matchingShipments) {
        const qtyToRestore = parseInt(String(s.quantity || 0), 10) || 0;
        if (s.receipt) {
          let whReceipt: any = null;
          if (s.receiptId) {
            whReceipt = await WarehouseReceipt.findById(s.receiptId);
          }
          if (!whReceipt) {
            const whFilter: any = {
              receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            };
            if (s.warehouse) {
              whFilter.warehouse = new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
            }
            whReceipt = await WarehouseReceipt.findOne(whFilter);
          }
          if (!whReceipt) {
            whReceipt = await WarehouseReceipt.findOne({
              receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            });
          }
          if (whReceipt) {
            whReceipt.loadedQuantity = Math.max(0, (whReceipt.loadedQuantity || 0) - qtyToRestore);
            whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
            if (whReceipt.loadedQuantity <= 0) {
              whReceipt.status = 'Received in Warehouse';
              whReceipt.stockstatus = 'In Stock';
            } else {
              whReceipt.status = 'Partially Loaded';
              whReceipt.stockstatus = 'Partially Dispatched';
            }
            await whReceipt.save();
          }
        }

        if (s.container) {
          await Container.findOneAndUpdate(
            { container: s.container },
            {
              $inc: {
                shipmentCount: -1,
                totalQuantity: -qtyToRestore,
              },
            }
          );
        }
      }

      const result = await Shipment.deleteMany({ _id: { $in: ids } });

      await recordEditLog(req, {
        action: 'DELETE',
        entityType: 'Shipment',
        entityId: ids.slice(0, 10).join(', '),
        description: `Bulk deleted ${result.deletedCount} cargo shipment records and restored warehouse inventory`,
        details: { count: result.deletedCount, ids: ids.slice(0, 50) },
      });

      return NextResponse.json({
        success: true,
        message: `Successfully deleted ${result.deletedCount} record(s) and restored warehouse inventory stock`,
        count: result.deletedCount,
      });
    } else if (action === 'bulk-edit') {
      if (!updateData || typeof updateData !== 'object') {
        return NextResponse.json({ error: 'Missing updateData object for bulk edit' }, { status: 400 });
      }

      // Filter out empty string fields
      const cleanedUpdateData: Record<string, any> = {};
      Object.keys(updateData).forEach((key) => {
        if (updateData[key] !== undefined && updateData[key] !== null && updateData[key] !== '') {
          cleanedUpdateData[key] = updateData[key];
        }
      });

      if (cleanedUpdateData.eta !== undefined) {
        cleanedUpdateData.etaUpdatedAt = new Date();
      }

      const authUser = getAuthenticatedUser(req);
      cleanedUpdateData.lastModifiedBy = authUser.username;
      cleanedUpdateData.lastModifiedByRole = authUser.role;

      // Direct database update: Zero external API calls during bulk edits
      const result = await Shipment.updateMany(
        { _id: { $in: ids } },
        { $set: cleanedUpdateData }
      );

      if (cleanedUpdateData.blNumber) {
        const matchingForContainers = await Shipment.find({ _id: { $in: ids } }).select({ container: 1 }).lean();
        const containersToUpdate = Array.from(new Set(matchingForContainers.map((s: any) => s.container).filter(Boolean)));
        if (containersToUpdate.length > 0) {
          await Container.updateMany(
            { container: { $in: containersToUpdate } },
            { $set: { blNumber: cleanedUpdateData.blNumber } }
          ).catch(() => {});
        }
      }

      await recordEditLog(req, {
        action: 'UPDATE',
        entityType: 'Shipment',
        entityId: ids.slice(0, 10).join(', '),
        description: `Bulk updated ${result.modifiedCount} cargo shipments (${Object.keys(cleanedUpdateData).filter(k => !k.startsWith('lastModified')).join(', ')})`,
        details: { count: result.modifiedCount, updatedFields: Object.keys(cleanedUpdateData) },
      });

      return NextResponse.json({
        success: true,
        message: `Successfully updated ${result.modifiedCount} record(s)`,
        count: result.modifiedCount,
      });
    } else {
      return NextResponse.json({ error: "Invalid action. Expected 'create', 'bulk-delete', or 'bulk-edit'" }, { status: 400 });
    }
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Bulk operation failed' }, { status: 500 });
  }
}
