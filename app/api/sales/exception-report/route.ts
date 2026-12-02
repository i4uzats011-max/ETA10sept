import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { isSalesPersonOrHeadAuthenticated, isAdminAuthenticated } from '@/lib/auth';
import { evaluateBalanceException, IBalanceExceptionEvaluation } from '@/lib/exceptionReport';
import { parseMetricNumber } from '@/lib/metricUtils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Short-lived cache for full Exception Report computation to avoid re-scanning 5,500+ docs on tab switches/badges
let exceptionBaseCache: {
  key: string;
  cachedAt: number;
  base: {
    summary: any;
    containerSummaries: any[];
    allEvaluatedItems: any[];
    availableContainers: any[];
    availableWarehouses: string[];
  };
} | null = null;
const EXCEPTION_CACHE_TTL_MS = 45_000;

function sumReceiptItemsMetric(wh: any, field: 'quantity' | 'volume' | 'weight'): number {
  if (!wh || !Array.isArray(wh.items) || wh.items.length === 0) return 0;
  let total = 0;
  for (const it of wh.items) {
    total += parseMetricNumber(it?.[field]);
  }
  return total;
}

export async function GET(req: NextRequest) {
  // Allow Sales Head, Developer Admin, or Super Admin
  const isAuthorized = isSalesPersonOrHeadAuthenticated(req) || isAdminAuthenticated(req);
  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized. Sales Head or Admin access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);

    const selectedContainer = searchParams.get('container')?.trim() || 'ALL';
    const selectedWarehouse = searchParams.get('warehouse')?.trim() || 'ALL';
    const selectedCategory = searchParams.get('category')?.trim() || 'ALL';
    const searchQuery = searchParams.get('search')?.trim().toLowerCase() || '';
    const onlyFinalized = searchParams.get('onlyFinalized') === 'true';
    const summaryOnly = searchParams.get('summaryOnly') === '1';
    const forceRefresh = searchParams.get('refresh') === '1';

    const cacheKey = `${selectedWarehouse}|||${selectedContainer}`;
    let baseData =
      !forceRefresh && exceptionBaseCache && exceptionBaseCache.key === cacheKey && Date.now() - exceptionBaseCache.cachedAt < EXCEPTION_CACHE_TTL_MS
        ? exceptionBaseCache.base
        : null;

    if (summaryOnly && baseData) {
      return NextResponse.json({ success: true, summary: baseData.summary });
    }

    if (!baseData) {
      // 1. Build queries and fetch Container, Shipment, and WarehouseReceipt in parallel for maximum speed
      const shipmentQuery: Record<string, any> = {};
      const whQuery: Record<string, any> = {};
      if (selectedWarehouse !== 'ALL') {
        const whRegex = new RegExp(`^${selectedWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        shipmentQuery.warehouse = whRegex;
        whQuery.warehouse = whRegex;
      }

      const [containerDocs, shipments, whReceipts] = await Promise.all([
        Container.find({})
          .select('container containerNumber shippingLine loadingDate eta destinationDate status planStatus isFinalized warehouse isDelivered')
          .sort({ loadingDate: -1, container: 1 })
          .lean(),
        Shipment.find(shipmentQuery)
          .select('receipt receiptId container containerNumber warehouse date loadingDate quantity volume weight party mainMarka subMarka commodity english rate remarks')
          .lean(),
        WarehouseReceipt.find(whQuery)
          .select('receipt warehouse date quantity weight volume items party mainMarka subMarka commodity english salesPerson salesRate salesRemarks')
          .lean(),
      ]);

    const containerMap = new Map<string, any>();
    containerDocs.forEach((c: any) => {
      if (c.container) {
        containerMap.set(c.container.toUpperCase().trim(), c);
      }
    });

    const whMap = new Map<string, any>();
    whReceipts.forEach((wh: any) => {
      const cleanR = (wh.receipt || '').toUpperCase().trim();
      if (!cleanR) return;
      whMap.set(cleanR, wh);
      const compoundKey = `${String(wh.warehouse || '').toLowerCase().trim()}___${cleanR}`;
      whMap.set(compoundKey, wh);
      if (wh._id) {
        whMap.set(`ID___${String(wh._id)}`, wh);
      }
    });

    // 4. Aggregate ALL Shipments by (warehouse, receipt) so Load = total loaded across all containers
    interface IGroupedReceiptLoad {
      groupKey: string;
      receipt: string;
      warehouse: string;
      party: string;
      mainMarka: string;
      subMarka: string;
      commodity: string;
      loadingDate: string;
      loadedQty: number;      // ctn
      loadedCbm: number;      // lcbm
      loadedWeight: number;   // weight
      containers: string[];   // all containers carrying this receipt
      containerNumbers: string[];
      shippingLines: string[];
      rates: string[];
      remarks: string[];
      whDoc?: any;
    }

    const groupedMap = new Map<string, IGroupedReceiptLoad>();

    for (const s of shipments) {
      const rNum = (s.receipt || '').trim();
      if (!rNum) continue;
      const cleanR = rNum.toUpperCase();
      const cAlias = (s.container || '').toUpperCase().trim() || 'UNASSIGNED';
      const cDoc = containerMap.get(cAlias);

      const whMatch =
        (s.receiptId && whMap.get(`ID___${String(s.receiptId)}`)) ||
        whMap.get(`${String(s.warehouse || '').toLowerCase().trim()}___${cleanR}`) ||
        whMap.get(cleanR);

      const effectiveWarehouse = (whMatch?.warehouse || s.warehouse || cDoc?.warehouse || 'China Warehouse').trim();
      const groupKey = `${effectiveWarehouse.toLowerCase()}___${cleanR}`;

      const sQty = Math.round(parseMetricNumber(s.quantity));
      const sCbm = parseMetricNumber(s.volume);
      const sWeight = parseMetricNumber(s.weight);

      if (!groupedMap.has(groupKey)) {
        groupedMap.set(groupKey, {
          groupKey,
          receipt: whMatch?.receipt || rNum,
          warehouse: effectiveWarehouse,
          party: s.party || whMatch?.party || '',
          mainMarka: s.mainMarka || whMatch?.mainMarka || '',
          subMarka: s.subMarka || whMatch?.subMarka || '',
          commodity: s.english || s.commodity || whMatch?.english || whMatch?.commodity || '',
          loadingDate: s.loadingDate || cDoc?.loadingDate || s.date || whMatch?.date || '',
          loadedQty: sQty,
          loadedCbm: Number(sCbm.toFixed(3)),
          loadedWeight: Number(sWeight.toFixed(2)),
          containers: cAlias !== 'UNASSIGNED' ? [cAlias] : [],
          containerNumbers: (cDoc?.containerNumber || s.containerNumber) ? [cDoc?.containerNumber || s.containerNumber] : [],
          shippingLines: [cDoc?.shippingLine || s.shippingLine || 'MSC'],
          rates: s.rate ? [s.rate] : [],
          remarks: s.remarks ? [s.remarks] : [],
          whDoc: whMatch,
        });
      } else {
        const existing = groupedMap.get(groupKey)!;
        existing.loadedQty += sQty;
        existing.loadedCbm = Number((existing.loadedCbm + sCbm).toFixed(3));
        existing.loadedWeight = Number((existing.loadedWeight + sWeight).toFixed(2));
        if (cAlias !== 'UNASSIGNED' && !existing.containers.includes(cAlias)) {
          existing.containers.push(cAlias);
        }
        const cn = cDoc?.containerNumber || s.containerNumber;
        if (cn && !existing.containerNumbers.includes(cn)) existing.containerNumbers.push(cn);
        const sl = cDoc?.shippingLine || s.shippingLine;
        if (sl && !existing.shippingLines.includes(sl)) existing.shippingLines.push(sl);
        if (!existing.party && s.party) existing.party = s.party;
        if (!existing.mainMarka && s.mainMarka) existing.mainMarka = s.mainMarka;
        if (!existing.subMarka && s.subMarka) existing.subMarka = s.subMarka;
        if (s.rate && !existing.rates.includes(s.rate)) existing.rates.push(s.rate);
        if (s.remarks && !existing.remarks.includes(s.remarks)) existing.remarks.push(s.remarks);
      }
    }

    // Also include unloaded WarehouseReceipts (0 loaded) when viewing ALL containers so partial-zero WH entries are caught
    if (selectedContainer === 'ALL') {
      for (const wh of whReceipts) {
        const rNum = (wh.receipt || '').trim();
        if (!rNum) continue;
        const cleanR = rNum.toUpperCase();
        const effectiveWarehouse = (wh.warehouse || 'China Warehouse').trim();
        const groupKey = `${effectiveWarehouse.toLowerCase()}___${cleanR}`;
        if (!groupedMap.has(groupKey)) {
          groupedMap.set(groupKey, {
            groupKey,
            receipt: rNum,
            warehouse: effectiveWarehouse,
            party: wh.party || '',
            mainMarka: wh.mainMarka || '',
            subMarka: wh.subMarka || '',
            commodity: wh.english || wh.commodity || '',
            loadingDate: wh.date || '',
            loadedQty: 0,
            loadedCbm: 0,
            loadedWeight: 0,
            containers: [],
            containerNumbers: [],
            shippingLines: [],
            rates: [],
            remarks: [],
            whDoc: wh,
          });
        }
      }
    }

    // 5. Evaluate Balance Exceptions:
    //    r-cbm - lcbm = b cbm
    //    r-ctn - ctn = b ctn
    //    r-weight - weight = b weight
    const allEvaluatedItems: any[] = [];
    const containerStatsMap = new Map<string, {
      totalItems: number;
      mismatchCount: number;
      matchedCount: number;
      receivedCartons: number;
      loadedCartons: number;
      balanceCartons: number;
      receivedCbm: number;
      loadedCbm: number;
      balanceCbm: number;
      receivedWeight: number;
      loadedWeight: number;
      balanceWeight: number;
      categories: Record<string, number>;
    }>();

    let overallLoadedCartons = 0;
    let overallReceivedCartons = 0;
    let overallBalanceCartons = 0;
    let overallLoadedCbm = 0;
    let overallReceivedCbm = 0;
    let overallBalanceCbm = 0;
    let overallLoadedWeight = 0;
    let overallReceivedWeight = 0;
    let overallBalanceWeight = 0;
    const globalCategoryCounts: Record<string, number> = {};

    const selectedContainerUpper = selectedContainer !== 'ALL' ? selectedContainer.toUpperCase().trim() : '';

    for (const [groupKey, item] of groupedMap.entries()) {
      const wh = item.whDoc;
      const topQty = wh ? Math.round(parseMetricNumber(wh.quantity)) : 0;
      const topCbm = wh ? parseMetricNumber(wh.volume) : 0;
      const topWt = wh ? parseMetricNumber(wh.weight) : 0;
      const receivedQty = topQty > 0 ? topQty : Math.round(sumReceiptItemsMetric(wh, 'quantity'));
      const receivedCbm = topCbm > 0 ? topCbm : sumReceiptItemsMetric(wh, 'volume');
      const receivedWeight = topWt > 0 ? topWt : sumReceiptItemsMetric(wh, 'weight');

      const evalResult: IBalanceExceptionEvaluation = evaluateBalanceException(
        receivedQty,
        item.loadedQty,
        receivedCbm,
        item.loadedCbm,
        receivedWeight,
        item.loadedWeight
      );

      // Determine containers associated with this receipt
      const itemContainers = item.containers.length > 0 ? item.containers : ['IN WAREHOUSE'];

      // Check container filter if a specific container is selected
      const matchesContainerFilter =
        !selectedContainerUpper ||
        itemContainers.some((c) => c.toUpperCase().trim() === selectedContainerUpper);

      // Update per-container stats for all real containers carrying this receipt
      for (const cAlias of item.containers) {
        if (!containerStatsMap.has(cAlias)) {
          containerStatsMap.set(cAlias, {
            totalItems: 0,
            mismatchCount: 0,
            matchedCount: 0,
            receivedCartons: 0,
            loadedCartons: 0,
            balanceCartons: 0,
            receivedCbm: 0,
            loadedCbm: 0,
            balanceCbm: 0,
            receivedWeight: 0,
            loadedWeight: 0,
            balanceWeight: 0,
            categories: {},
          });
        }
        const cStats = containerStatsMap.get(cAlias)!;
        cStats.totalItems += 1;
        cStats.receivedCartons += evalResult.ctn.received;
        cStats.loadedCartons += evalResult.ctn.loaded;
        cStats.balanceCartons += evalResult.ctn.balance;
        cStats.receivedCbm = Number((cStats.receivedCbm + evalResult.cbm.received).toFixed(3));
        cStats.loadedCbm = Number((cStats.loadedCbm + evalResult.cbm.loaded).toFixed(3));
        cStats.balanceCbm = Number((cStats.balanceCbm + evalResult.cbm.balance).toFixed(3));
        cStats.receivedWeight = Number((cStats.receivedWeight + evalResult.weight.received).toFixed(2));
        cStats.loadedWeight = Number((cStats.loadedWeight + evalResult.weight.loaded).toFixed(2));
        cStats.balanceWeight = Number((cStats.balanceWeight + evalResult.weight.balance).toFixed(2));

        if (evalResult.hasException) {
          cStats.mismatchCount += 1;
          cStats.categories[evalResult.category] = (cStats.categories[evalResult.category] || 0) + 1;
        } else {
          cStats.matchedCount += 1;
        }
      }

      if (!matchesContainerFilter) continue;

      overallReceivedCartons += evalResult.ctn.received;
      overallLoadedCartons += evalResult.ctn.loaded;
      overallBalanceCartons += evalResult.ctn.balance;
      overallReceivedCbm = Number((overallReceivedCbm + evalResult.cbm.received).toFixed(3));
      overallLoadedCbm = Number((overallLoadedCbm + evalResult.cbm.loaded).toFixed(3));
      overallBalanceCbm = Number((overallBalanceCbm + evalResult.cbm.balance).toFixed(3));
      overallReceivedWeight = Number((overallReceivedWeight + evalResult.weight.received).toFixed(2));
      overallLoadedWeight = Number((overallLoadedWeight + evalResult.weight.loaded).toFixed(2));
      overallBalanceWeight = Number((overallBalanceWeight + evalResult.weight.balance).toFixed(2));

      if (!evalResult.hasException) {
        continue;
      }

      // Count category globally for matched filter scope
      globalCategoryCounts[evalResult.category] = (globalCategoryCounts[evalResult.category] || 0) + 1;
      globalCategoryCounts[evalResult.categoryGroup] = (globalCategoryCounts[evalResult.categoryGroup] || 0) + 1;

      const primaryContainer =
        selectedContainerUpper && itemContainers.includes(selectedContainerUpper)
          ? selectedContainerUpper
          : itemContainers[0];
      const cDoc = containerMap.get(primaryContainer);

      allEvaluatedItems.push({
        id: groupKey,
        container: item.containers.length > 0 ? item.containers.join(', ') : 'IN WAREHOUSE',
        primaryContainer,
        containers: item.containers,
        containerNumber: item.containerNumbers.join(', ') || cDoc?.containerNumber || '',
        shippingLine: item.shippingLines[0] || cDoc?.shippingLine || 'MSC',
        isFinalized: Boolean(cDoc?.isFinalized),
        planStatus: cDoc?.planStatus || (cDoc?.containerNumber ? 'Finalized' : 'Planning'),
        receipt: item.receipt,
        warehouse: item.warehouse || wh?.warehouse || 'China Warehouse',
        loadingDate: item.loadingDate || cDoc?.loadingDate || wh?.date || '',
        party: item.party || wh?.party || 'General Party',
        mainMarka: item.mainMarka || wh?.mainMarka || '—',
        subMarka: item.subMarka || wh?.subMarka || '—',
        commodity: item.commodity || wh?.english || wh?.commodity || 'General Goods',
        salesPerson: wh?.salesPerson || '',
        salesRate: wh?.salesRate || (item.rates.length > 0 ? item.rates[0] : ''),
        salesRemarks: wh?.salesRemarks || (item.remarks.length > 0 ? item.remarks[0] : ''),
        // CTN (r-ctn - ctn = b ctn)
        rCtn: evalResult.ctn.received,
        lCtn: evalResult.ctn.loaded,
        bCtn: evalResult.ctn.balance,
        receivedCartons: evalResult.ctn.received,
        loadedCartons: evalResult.ctn.loaded,
        cartonDiff: evalResult.ctn.balance,
        isCartonZero: evalResult.ctn.isZero,
        // CBM (r-cbm - lcbm = b cbm)
        rCbm: evalResult.cbm.received,
        lCbm: evalResult.cbm.loaded,
        bCbm: evalResult.cbm.balance,
        receivedCbm: evalResult.cbm.received,
        loadedCbm: evalResult.cbm.loaded,
        cbmDiff: evalResult.cbm.balance,
        isCbmZero: evalResult.cbm.isZero,
        // Weight (r-weight - weight = b weight)
        rWeight: evalResult.weight.received,
        lWeight: evalResult.weight.loaded,
        bWeight: evalResult.weight.balance,
        receivedWeight: evalResult.weight.received,
        loadedWeight: evalResult.weight.loaded,
        weightDiff: evalResult.weight.balance,
        isWeightZero: evalResult.weight.isZero,
        // Exception details
        hasZeroException: true,
        category: evalResult.category,
        categoryLabel: evalResult.categoryLabel,
        categoryGroup: evalResult.categoryGroup,
        summary: evalResult.summary,
        hasDiscrepancy: true,
      });
    }

      // Build container summary list
      const containerSummaries = Array.from(containerStatsMap.entries()).map(([cAlias, stats]) => {
        const cDoc = containerMap.get(cAlias);
        return {
          container: cAlias,
          containerNumber: cDoc?.containerNumber || '',
          shippingLine: cDoc?.shippingLine || 'MSC',
          warehouse: cDoc?.warehouse || 'China Warehouse',
          loadingDate: cDoc?.loadingDate || '',
          eta: (cDoc?.eta && cDoc.eta !== 'N/A') ? cDoc.eta : (cDoc?.destinationDate || 'Pending'),
          planStatus: cDoc?.planStatus || (cDoc?.containerNumber ? 'Finalized' : 'Planning'),
          isFinalized: Boolean(cDoc?.isFinalized),
          isDelivered: Boolean(cDoc?.isDelivered),
          totalItems: stats.totalItems,
          mismatchCount: stats.mismatchCount,
          matchedCount: stats.matchedCount,
          receivedCartons: stats.receivedCartons,
          loadedCartons: stats.loadedCartons,
          netCartonDiff: stats.balanceCartons,
          receivedCbm: stats.receivedCbm,
          loadedCbm: stats.loadedCbm,
          netCbmDiff: stats.balanceCbm,
          receivedWeight: stats.receivedWeight,
          loadedWeight: stats.loadedWeight,
          netWeightDiff: stats.balanceWeight,
          hasDiscrepancies: stats.mismatchCount > 0,
          categories: stats.categories,
        };
      });

      containerSummaries.sort((a, b) => b.mismatchCount - a.mismatchCount);

      const availableContainers = containerDocs.map((c) => {
        const stats = containerStatsMap.get(c.container.toUpperCase().trim());
        return {
          container: c.container,
          containerNumber: c.containerNumber || '',
          mismatchCount: stats?.mismatchCount || 0,
          matchedCount: stats?.matchedCount || 0,
          isFinalized: Boolean(c.isFinalized),
          planStatus: c.planStatus || 'Planning',
          loadingDate: c.loadingDate || '',
          shippingLine: c.shippingLine || 'MSC',
        };
      });

      const availableWarehouses = Array.from(
        new Set(
          [
            ...containerDocs.map((c) => c.warehouse).filter(Boolean),
            ...shipments.map((s) => s.warehouse).filter(Boolean),
            ...whReceipts.map((w) => w.warehouse).filter(Boolean),
          ]
        )
      );

      const matchedTotal = Math.max(0, groupedMap.size - allEvaluatedItems.length);

      baseData = {
        summary: {
          totalContainers: containerDocs.length,
          containersWithMismatches: containerSummaries.filter((c) => c.mismatchCount > 0).length,
          totalMismatches: allEvaluatedItems.length,
          zeroExceptionsCount: allEvaluatedItems.length,
          filteredMismatches: allEvaluatedItems.length,
          totalMatched: matchedTotal,
          overallLoadedCartons,
          overallReceivedCartons,
          netCartonDiff: overallBalanceCartons,
          overallLoadedCbm,
          overallReceivedCbm,
          netCbmDiff: overallBalanceCbm,
          overallLoadedWeight,
          overallReceivedWeight,
          netWeightDiff: overallBalanceWeight,
          categoryCounts: globalCategoryCounts,
        },
        containerSummaries,
        allEvaluatedItems,
        availableContainers,
        availableWarehouses,
      };
      exceptionBaseCache = { key: cacheKey, cachedAt: Date.now(), base: baseData };
    }

    if (summaryOnly) {
      return NextResponse.json({
        success: true,
        summary: baseData.summary,
      });
    }

    // Filter mismatch items by Category & Search Query cleanly from cached/computed base
    let filteredItems = baseData.allEvaluatedItems;

    if (selectedCategory !== 'ALL') {
      const selectedList = selectedCategory
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== 'ALL');

      if (selectedList.length > 0) {
        const selectedSet = new Set(selectedList);
        filteredItems = filteredItems.filter(
          (i) => selectedSet.has(i.categoryGroup) || selectedSet.has(i.category)
        );
      }
    }

    if (searchQuery) {
      filteredItems = filteredItems.filter((i) => {
        return (
          (i.receipt && i.receipt.toLowerCase().includes(searchQuery)) ||
          (i.container && i.container.toLowerCase().includes(searchQuery)) ||
          (i.containerNumber && i.containerNumber.toLowerCase().includes(searchQuery)) ||
          (i.party && i.party.toLowerCase().includes(searchQuery)) ||
          (i.mainMarka && i.mainMarka.toLowerCase().includes(searchQuery)) ||
          (i.subMarka && i.subMarka.toLowerCase().includes(searchQuery)) ||
          (i.commodity && i.commodity.toLowerCase().includes(searchQuery)) ||
          (i.salesPerson && i.salesPerson.toLowerCase().includes(searchQuery))
        );
      });
    }

    return NextResponse.json({
      success: true,
      summary: {
        ...baseData.summary,
        filteredMismatches: filteredItems.length,
      },
      containerSummaries: baseData.containerSummaries,
      items: filteredItems,
      availableContainers: baseData.availableContainers,
      availableWarehouses: baseData.availableWarehouses,
    });
  } catch (error: any) {
    console.error('Exception Report API Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to generate Exception Report' },
      { status: 500 }
    );
  }
}
