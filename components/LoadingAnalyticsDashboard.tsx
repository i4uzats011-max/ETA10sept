'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  ArcElement,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import { Bar, Doughnut, Line, Pie } from 'react-chartjs-2';
import {
  BarChart3,
  Boxes,
  CheckSquare,
  Clock,
  Cpu,
  Filter,
  Layers,
  RefreshCw,
  ShieldAlert,
  Square,
  Warehouse,
} from 'lucide-react';

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  ArcElement,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  Filler
);

export type AnalyticsSectionKey =
  | 'risk-analysis'
  | 'warehouse-stock'
  | 'if-loaded'
  | 'fifo-time'
  | 'model-learning'
  | 'scenarios';

type StatusFilter = 'ALL' | 'Loading' | 'In Transit' | 'Predicted' | 'Delivered';
type BasisFilter = 'all' | 'weight' | 'cbm' | 'cartons';
type TimeMetricFilter = 'all' | 'entries' | 'cbm' | 'weightKg' | 'cartons';

interface LoadingAnalyticsDashboardProps {
  focusSection?: AnalyticsSectionKey | null;
  refreshSignal?: string | number;
  onClearFocus?: () => void;
  onOpenPredictorTab?: () => void;
}

const DURATION_LABELS = ['0-5d', '6-10d', '11-15d', '16-20d', '21-30d', '31-45d', '46+d'] as const;
const AGING_LABELS = ['0-7d', '8-15d', '16-30d', '31-60d', '60+d'] as const;

export default function LoadingAnalyticsDashboard({
  focusSection,
  refreshSignal,
  onClearFocus,
  onOpenPredictorTab,
}: LoadingAnalyticsDashboardProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<any>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');
  const [autoSync, setAutoSync] = useState<boolean>(false);

  // Multi-select Warehouse & Container filters
  const [selectedWarehouses, setSelectedWarehouses] = useState<string[]>([]); // empty = ALL
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [selectedContainerIds, setSelectedContainerIds] = useState<string[]>([]); // empty = ALL matching containers
  const [containerSearch, setContainerSearch] = useState<string>('');
  const [showContainerPicker, setShowContainerPicker] = useState<boolean>(false);

  // Chart dimension selectors & Granular Parameter Threshold Filters
  const [riskBasis, setRiskBasis] = useState<BasisFilter>('all');
  const [timeMetric, setTimeMetric] = useState<TimeMetricFilter>('all');
  const [scenarioMetric, setScenarioMetric] = useState<'cbm' | 'weightKg' | 'cartons' | 'entries'>('cbm');
  const [lpCurveMode, setLpCurveMode] = useState<'curve' | 'bars'>('curve');
  const [tuningBusy, setTuningBusy] = useState<'match_tune' | 'full_tune' | null>(null);
  const [tuneResult, setTuneResult] = useState<any>(null);
  const [minSpaceUtilFilter, setMinSpaceUtilFilter] = useState<number>(0);
  const [minWeightUtilFilter, setMinWeightUtilFilter] = useState<number>(0);
  const [maxRiskPctFilter, setMaxRiskPctFilter] = useState<number>(100);
  const [maxAvgDaysFilter, setMaxAvgDaysFilter] = useState<number>(365);
  const [showThresholdFilters, setShowThresholdFilters] = useState<boolean>(true);

  const sectionRefs = useRef<Record<AnalyticsSectionKey, HTMLDivElement | null>>({
    'risk-analysis': null,
    'warehouse-stock': null,
    'if-loaded': null,
    'fifo-time': null,
    'model-learning': null,
    scenarios: null,
  });

  const fetchAnalytics = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ml/loading-plan?analytics=1&ts=${Date.now()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to load analytics');
      setData(json);
      setLastSyncedAt(new Date().toLocaleTimeString());
    } catch (e: any) {
      setError(e?.message || 'Analytics fetch error');
    } finally {
      setLoading(false);
    }
  }, []);

  const triggerManualTune = useCallback(
    async (mode: 'match_tune' | 'full_tune') => {
      if (tuningBusy) return;
      setTuningBusy(mode);
      try {
        const res = await fetch('/api/ml/loading-plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'tune-and-measure', mode }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || 'Tuning failed');
        }
        setTuneResult(json);
        await fetchAnalytics(true);
        window.dispatchEvent(new Event('loading-analytics-updated'));
      } catch (e: any) {
        setTuneResult({
          success: false,
          message: e?.message || 'Tuning error',
        });
      } finally {
        setTuningBusy(null);
      }
    },
    [tuningBusy, fetchAnalytics]
  );

  // Initial fetch + refreshSignal + custom events (debounced focus refresh so tab switching never lags browser)
  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics, refreshSignal]);

  useEffect(() => {
    let lastFocusRefresh = Date.now();
    const onExternalUpdate = () => fetchAnalytics(true);
    const onFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFocusRefresh > 180_000) {
        lastFocusRefresh = Date.now();
        fetchAnalytics(true);
      }
    };
    window.addEventListener('loading-analytics-updated', onExternalUpdate);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('loading-analytics-updated', onExternalUpdate);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [fetchAnalytics]);

  useEffect(() => {
    if (!autoSync) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') fetchAnalytics(true);
    }, 300_000);
    return () => clearInterval(timer);
  }, [autoSync, fetchAnalytics]);

  // Auto-scroll to deep-linked chart section when navigated from Parameter Help
  useEffect(() => {
    if (!focusSection || loading) return;
    const el = sectionRefs.current[focusSection];
    if (el) {
      setTimeout(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }
  }, [focusSection, loading]);

  const allWarehouses: string[] = useMemo(() => data?.warehouses || [], [data]);
  const warehouseInventory: any[] = useMemo(() => data?.warehouseInventory || [], [data]);
  const allContainers: any[] = useMemo(() => data?.containersByStatus || [], [data]);
  const statusCounts = useMemo(
    () => data?.statusCounts || { Loading: 0, 'In Transit': 0, Delivered: 0, Predicted: 0 },
    [data]
  );
  const benchmarks = data?.historicalBenchmarks || {};
  const etaAnalytics = data?.etaLearningAnalytics || { summary: {}, learningCurve: [], actualVsPredicted: [] };
  const lpAnalytics = data?.loadPlanLearningAnalytics || { summary: {}, learningCurve: [] };

  // Filter Warehouses (empty = ALL)
  const activeWhSet = useMemo(() => {
    if (selectedWarehouses.length === 0) return null;
    return new Set(selectedWarehouses.map((w) => w.toUpperCase()));
  }, [selectedWarehouses]);

  const filteredWarehouseInv = useMemo(() => {
    if (!activeWhSet) return warehouseInventory;
    return warehouseInventory.filter((w) => activeWhSet.has(String(w.warehouse || '').toUpperCase()));
  }, [warehouseInventory, activeWhSet]);

  // Filter Containers by Status + Selected Warehouse(s) + Granular Parameter Thresholds
  const containersByWhAndStatus = useMemo(() => {
    return allContainers.filter((c) => {
      if (statusFilter !== 'ALL' && c.statusBucket !== statusFilter) return false;
      if (activeWhSet) {
        const cWhs = String(c.warehouse || '')
          .split(',')
          .map((x) => x.trim().toUpperCase())
          .filter(Boolean);
        const matches = cWhs.some((w) => activeWhSet.has(w));
        if (!matches) return false;
      }
      if (minSpaceUtilFilter > 0 && Number(c.spaceUtilPct || 0) < minSpaceUtilFilter) return false;
      if (minWeightUtilFilter > 0 && Number(c.weightUtilPct || 0) < minWeightUtilFilter) return false;
      const cRiskPct = Number(c.riskAnalysis?.cbm?.combinedRiskPct ?? 0);
      if (maxRiskPctFilter < 100 && cRiskPct > maxRiskPctFilter) return false;
      if (maxAvgDaysFilter < 365 && Number(c.avgDaysToLoad || 0) > maxAvgDaysFilter) return false;
      return true;
    });
  }, [allContainers, statusFilter, activeWhSet, minSpaceUtilFilter, minWeightUtilFilter, maxRiskPctFilter, maxAvgDaysFilter]);

  // Final Selected Containers (empty selectedContainerIds = ALL in containersByWhAndStatus)
  const selectedContainers = useMemo(() => {
    if (selectedContainerIds.length === 0) return containersByWhAndStatus;
    const idSet = new Set(selectedContainerIds);
    return containersByWhAndStatus.filter((c) => idSet.has(c.id));
  }, [containersByWhAndStatus, selectedContainerIds]);

  // Live Real-Time Historical Benchmark Delta Comparison for Filtered Containers
  const liveFilterBenchmarkFeedback = useMemo(() => {
    const n = selectedContainers.length;
    const fAvgCbm = n ? Math.round((selectedContainers.reduce((s, c) => s + Number(c.totalCbm || 0), 0) / n) * 10) / 10 : 0;
    const fAvgWt = n ? Math.round(selectedContainers.reduce((s, c) => s + Number(c.totalWeightKg || 0), 0) / n) : 0;
    const fAvgRisk = n
      ? Math.round((selectedContainers.reduce((s, c) => s + Number(c.riskAnalysis?.cbm?.combinedRiskPct || 0), 0) / n) * 10) / 10
      : 0;
    const fAvgDays = n ? Math.round((selectedContainers.reduce((s, c) => s + Number(c.avgDaysToLoad || 0), 0) / n) * 10) / 10 : 0;

    const hCbm = Number(benchmarks?.spaceAndWeight?.cbm?.avg || 0);
    const hWt = Number(benchmarks?.spaceAndWeight?.weightKg?.avg || 0);
    const hRisk = Number(benchmarks?.riskCap?.avg || 0);
    const hDays = Number(benchmarks?.fifo?.avg || 0);

    return {
      filteredCount: n,
      totalCount: allContainers.length,
      fAvgCbm,
      deltaCbm: Math.round((fAvgCbm - hCbm) * 10) / 10,
      fAvgWtKg: fAvgWt,
      deltaWtKg: fAvgWt - hWt,
      fAvgRisk,
      deltaRisk: Math.round((fAvgRisk - hRisk) * 10) / 10,
      fAvgDays,
      deltaDays: Math.round((fAvgDays - hDays) * 10) / 10,
      hCbm,
      hWt,
      hRisk,
      hDays,
    };
  }, [selectedContainers, allContainers.length, benchmarks]);

  const searchablePickerContainers = useMemo(() => {
    const q = containerSearch.trim().toUpperCase();
    if (!q) return containersByWhAndStatus;
    return containersByWhAndStatus.filter(
      (c) =>
        String(c.container || '').toUpperCase().includes(q) ||
        String(c.containerNumber || '').toUpperCase().includes(q) ||
        String(c.warehouse || '').toUpperCase().includes(q)
    );
  }, [containersByWhAndStatus, containerSearch]);

  const toggleWarehouse = (wh: string) => {
    setSelectedWarehouses((prev) => (prev.includes(wh) ? prev.filter((x) => x !== wh) : [...prev, wh]));
  };

  const toggleContainerId = (id: string) => {
    setSelectedContainerIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // Aggregate Risk Tier helper across any list of rawBuckets
  const aggregateRiskTiers = useCallback((rawBucketList: any[]) => {
    const tiers = ['veryRisky', 'risky', 'normal', 'safe'] as const;
    const totals = {
      veryRisky: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
      risky: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
      normal: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
      safe: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
      totalCbm: 0,
      totalCartons: 0,
      totalWeightKg: 0,
      totalEntries: 0,
    };
    for (const b of rawBucketList) {
      if (!b) continue;
      for (const t of tiers) {
        totals[t].cbm += Number(b[t]?.cbm || 0);
        totals[t].cartons += Number(b[t]?.cartons || 0);
        totals[t].weightKg += Number(b[t]?.weightKg || 0);
        totals[t].entries += Number(b[t]?.entries || 0);
      }
      totals.totalCbm += Number(b.totalCbm || 0);
      totals.totalCartons += Number(b.totalCartons || 0);
      totals.totalWeightKg += Number(b.totalWeightKg || 0);
      totals.totalEntries += Number(b.totalEntries || 0);
    }
    const pct = (part: number, tot: number) => (tot > 0 ? Math.round((part / tot) * 1000) / 10 : 0);
    const weightPct = [
      pct(totals.veryRisky.weightKg, totals.totalWeightKg),
      pct(totals.risky.weightKg, totals.totalWeightKg),
      pct(totals.normal.weightKg, totals.totalWeightKg),
      pct(totals.safe.weightKg, totals.totalWeightKg),
    ];
    const cbmPct = [
      pct(totals.veryRisky.cbm, totals.totalCbm),
      pct(totals.risky.cbm, totals.totalCbm),
      pct(totals.normal.cbm, totals.totalCbm),
      pct(totals.safe.cbm, totals.totalCbm),
    ];
    const ctnPct = [
      pct(totals.veryRisky.cartons, totals.totalCartons),
      pct(totals.risky.cartons, totals.totalCartons),
      pct(totals.normal.cartons, totals.totalCartons),
      pct(totals.safe.cartons, totals.totalCartons),
    ];
    const mixPct = [0, 1, 2, 3].map((i) => Math.round(((weightPct[i] + cbmPct[i] + ctnPct[i]) / 3) * 10) / 10);
    return { totals, weightPct, cbmPct, ctnPct, mixPct };
  }, []);

  const whRiskAgg = useMemo(
    () => aggregateRiskTiers(filteredWarehouseInv.map((w) => w.rawBuckets)),
    [filteredWarehouseInv, aggregateRiskTiers]
  );

  const contRiskAgg = useMemo(
    () => aggregateRiskTiers(selectedContainers.map((c) => c.rawBuckets)),
    [selectedContainers, aggregateRiskTiers]
  );

  // Aggregate Warehouse Totals & Projections
  const whTotals = useMemo(() => {
    let entries = 0;
    let cbm = 0;
    let weightKg = 0;
    let cartons = 0;
    for (const w of filteredWarehouseInv) {
      entries += Number(w.entryCount || 0);
      cbm += Number(w.totalCbm || 0);
      weightKg += Number(w.totalWeightKg || 0);
      cartons += Number(w.totalCartons || 0);
    }
    return {
      entries,
      cbm: Math.round(cbm * 100) / 100,
      weightKg: Math.round(weightKg),
      cartons: Math.round(cartons),
      containers68Cbm: Math.round((cbm / 68.0) * 10) / 10,
      containers28Ton: Math.round((weightKg / 28000) * 10) / 10,
      avgDensity: cbm > 0 ? Math.round(weightKg / cbm) : 0,
    };
  }, [filteredWarehouseInv]);

  // Aggregate Receipt -> Loading Date Time Analysis across Selected Containers
  const aggregatedTimeStats = useMemo(() => {
    let totalEntries = 0;
    let sumDays = 0;
    let sumCbmDays = 0;
    let sumWtDays = 0;
    let sumCtnDays = 0;
    let timedCbm = 0;
    let timedWtKg = 0;
    let timedCartons = 0;

    let minDays: number | null = null;
    let maxDays: number | null = null;
    let minDaysCount = 0;
    let maxDaysCount = 0;
    let minReceiptRef = '';
    let maxReceiptRef = '';

    let minLotCbm: number | null = null;
    let maxLotCbm = 0;
    let minLotWtKg: number | null = null;
    let maxLotWtKg = 0;
    let minLotCtn: number | null = null;
    let maxLotCtn = 0;

    let minContEntries: number | null = null;
    let maxContEntries = 0;

    const bucketSums: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }> = {};
    for (const lbl of DURATION_LABELS) bucketSums[lbl] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0 };

    const containerDayMeans: number[] = [];

    for (const c of selectedContainers) {
      const tr = c.timeRaw;
      if (!tr || !tr.entryCount) continue;
      totalEntries += tr.entryCount;
      sumDays += tr.sumDays || 0;
      sumCbmDays += tr.sumCbmDays || 0;
      sumWtDays += tr.sumWtDays || 0;
      sumCtnDays += tr.sumCtnDays || 0;
      timedCbm += tr.timedCbm || 0;
      timedWtKg += tr.timedWtKg || 0;
      timedCartons += tr.timedCartons || 0;
      containerDayMeans.push(c.avgDaysToLoad || 0);

      if (minContEntries === null || tr.entryCount < minContEntries) minContEntries = tr.entryCount;
      if (tr.entryCount > maxContEntries) maxContEntries = tr.entryCount;

      if (minDays === null || tr.minDays < minDays) {
        minDays = tr.minDays;
        minDaysCount = tr.minCount || 0;
        minReceiptRef = c.minReceipt || '';
      } else if (tr.minDays === minDays) {
        minDaysCount += tr.minCount || 0;
      }

      if (maxDays === null || tr.maxDays > maxDays) {
        maxDays = tr.maxDays;
        maxDaysCount = tr.maxCount || 0;
        maxReceiptRef = c.maxReceipt || '';
      } else if (tr.maxDays === maxDays) {
        maxDaysCount += tr.maxCount || 0;
      }

      if (tr.minLotCbm > 0 && (minLotCbm === null || tr.minLotCbm < minLotCbm)) minLotCbm = tr.minLotCbm;
      if (tr.maxLotCbm > maxLotCbm) maxLotCbm = tr.maxLotCbm;
      if (tr.minLotWtKg > 0 && (minLotWtKg === null || tr.minLotWtKg < minLotWtKg)) minLotWtKg = tr.minLotWtKg;
      if (tr.maxLotWtKg > maxLotWtKg) maxLotWtKg = tr.maxLotWtKg;
      if (tr.minLotCtn > 0 && (minLotCtn === null || tr.minLotCtn < minLotCtn)) minLotCtn = tr.minLotCtn;
      if (tr.maxLotCtn > maxLotCtn) maxLotCtn = tr.maxLotCtn;

      for (const lbl of DURATION_LABELS) {
        const db = tr.durationBuckets?.[lbl];
        if (db) {
          bucketSums[lbl].entries += Number(db.entries || 0);
          bucketSums[lbl].cbm += Number(db.cbm || 0);
          bucketSums[lbl].weightKg += Number(db.weightKg || 0);
          bucketSums[lbl].cartons += Number(db.cartons || 0);
        }
      }
    }

    const activeContsWithTime = selectedContainers.filter((c) => (c.timeRaw?.entryCount || 0) > 0).length;
    const meanEntryDays = totalEntries > 0 ? Math.round((sumDays / totalEntries) * 10) / 10 : 0;
    const meanCbmDays = timedCbm > 0 ? Math.round((sumCbmDays / timedCbm) * 10) / 10 : 0;
    const meanWtDays = timedWtKg > 0 ? Math.round((sumWtDays / timedWtKg) * 10) / 10 : 0;
    const meanCtnDays = timedCartons > 0 ? Math.round((sumCtnDays / timedCartons) * 10) / 10 : 0;
    const stdContMeans =
      containerDayMeans.length > 1
        ? Math.round(
            Math.sqrt(
              containerDayMeans.reduce((s, d) => s + (d - meanEntryDays) ** 2, 0) / containerDayMeans.length
            ) * 10
          ) / 10
        : selectedContainers[0]?.stdDevDays || 0;

    return {
      totalEntries,
      timedCbm: Math.round(timedCbm * 100) / 100,
      timedWtKg: Math.round(timedWtKg),
      timedCartons: Math.round(timedCartons),
      minDays: minDays ?? 0,
      minDaysCount,
      minReceiptRef,
      maxDays: maxDays ?? 0,
      maxDaysCount,
      maxReceiptRef,
      meanEntryDays,
      meanCbmDays,
      meanWtDays,
      meanCtnDays,
      stdDevDays: stdContMeans,
      entriesPerCont: {
        min: minContEntries ?? 0,
        avg: activeContsWithTime > 0 ? Math.round((totalEntries / activeContsWithTime) * 10) / 10 : 0,
        max: maxContEntries,
      },
      cbmPerLot: {
        min: minLotCbm ?? 0,
        avg: totalEntries > 0 ? Math.round((timedCbm / totalEntries) * 100) / 100 : 0,
        max: maxLotCbm,
      },
      wtPerLot: {
        min: minLotWtKg ?? 0,
        avg: totalEntries > 0 ? Math.round(timedWtKg / totalEntries) : 0,
        max: maxLotWtKg,
      },
      ctnPerLot: {
        min: minLotCtn ?? 0,
        avg: totalEntries > 0 ? Math.round((timedCartons / totalEntries) * 10) / 10 : 0,
        max: maxLotCtn,
      },
      bucketSums,
    };
  }, [selectedContainers]);

  // Aggregate Scenario Distributions across Selected Warehouses
  const scenarioAgg = useMemo(() => {
    const aging: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }> = {};
    for (const lbl of AGING_LABELS) aging[lbl] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0 };

    const densityMap: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }> = {};
    const categoryMap: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number; riskSum: number }> = {};

    for (const w of filteredWarehouseInv) {
      for (const lbl of AGING_LABELS) {
        const b = w.fifoAging?.[lbl];
        if (b) {
          aging[lbl].entries += b.entries || 0;
          aging[lbl].cbm += b.cbm || 0;
          aging[lbl].weightKg += b.weightKg || 0;
          aging[lbl].cartons += b.cartons || 0;
        }
      }
      for (const [dk, dv] of Object.entries(w.densityMix || {}) as any[]) {
        if (!densityMap[dk]) densityMap[dk] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0 };
        densityMap[dk].entries += dv.entries || 0;
        densityMap[dk].cbm += dv.cbm || 0;
        densityMap[dk].weightKg += dv.weightKg || 0;
        densityMap[dk].cartons += dv.cartons || 0;
      }
      for (const [ck, cv] of Object.entries(w.categories || {}) as any[]) {
        if (!categoryMap[ck]) categoryMap[ck] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0, riskSum: 0 };
        categoryMap[ck].entries += cv.entries || 0;
        categoryMap[ck].cbm += cv.cbm || 0;
        categoryMap[ck].weightKg += cv.weightKg || 0;
        categoryMap[ck].cartons += cv.cartons || 0;
        categoryMap[ck].riskSum += cv.riskSum || 0;
      }
    }

    return {
      aging,
      densityEntries: Object.entries(densityMap),
      categoryEntries: Object.entries(categoryMap).sort((a, b) => b[1].cbm - a[1].cbm),
    };
  }, [filteredWarehouseInv]);

  const makePieDataset = (pctArr: number[]) => ({
    labels: [
      `Very Risky (${pctArr[0]}%)`,
      `Risky (${pctArr[1]}%)`,
      `Normal (${pctArr[2]}%)`,
      `Safe (${pctArr[3]}%)`,
    ],
    datasets: [
      {
        data: pctArr,
        backgroundColor: [
          'rgba(225, 29, 72, 0.90)',
          'rgba(249, 115, 22, 0.88)',
          'rgba(245, 158, 11, 0.85)',
          'rgba(16, 185, 129, 0.88)',
        ],
        borderColor: '#ffffff',
        borderWidth: 2,
      },
    ],
  });

  const pieOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        position: 'bottom' as const,
        labels: { boxWidth: 10, font: { size: 10, weight: 'bold' as const } },
      },
    },
  };

  if (loading && !data) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-sm">
        <RefreshCw className="w-8 h-8 animate-spin text-indigo-600 mx-auto mb-3" />
        <p className="text-sm font-black text-slate-800">
          Loading Real-Time Warehouse, Load Plan &amp; Model Learning Analytics...
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Computing multi-warehouse risk pies, receipt-to-load timing, if-load simulations, and ETA/ML success curves.
        </p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-rose-50 rounded-2xl border border-rose-200 p-6 text-center space-y-3">
        <p className="text-sm font-bold text-rose-800">{error}</p>
        <button
          onClick={() => fetchAnalytics()}
          className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold"
        >
          Retry Analytics
        </button>
      </div>
    );
  }

  const displayedContainers = selectedContainers.slice(0, 18);

  return (
    <div className="space-y-6">
      {/* Header & Dynamic Auto-Sync Controls */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl p-5 shadow-lg border border-indigo-800/40 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="w-11 h-11 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center shrink-0">
              <BarChart3 className="w-6 h-6 text-indigo-300" />
            </div>
            <div>
              <div className="flex items-center flex-wrap gap-2">
                <h3 className="text-base font-black tracking-tight">
                  Load Plan, Warehouse &amp; ML Learning Analytics Suite
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/20 border border-emerald-400/30 text-emerald-200">
                  LIVE SYNC {lastSyncedAt ? `@ ${lastSyncedAt}` : ''}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                Multi-warehouse &amp; multi-container filtering across Weight, CBM &amp; CTN + Receipt-to-Load Timing + If-Load Simulation + ETA &amp; Load Plan Success Curves.
              </p>
            </div>
          </div>

          <div className="flex items-center flex-wrap gap-2">
            {focusSection && onClearFocus && (
              <button
                type="button"
                onClick={onClearFocus}
                className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-bold"
              >
                Clear Section Focus
              </button>
            )}
            <button
              type="button"
              onClick={() => setAutoSync((v) => !v)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                autoSync
                  ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                  : 'bg-white/10 border-white/15 text-slate-300'
              }`}
            >
              Auto-Update: {autoSync ? 'ON (5m)' : 'PAUSED'}
            </button>
            <button
              type="button"
              onClick={() => fetchAnalytics()}
              disabled={loading}
              className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Sync Now</span>
            </button>
            {onOpenPredictorTab && (
              <button
                type="button"
                onClick={onOpenPredictorTab}
                className="px-3.5 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-black shadow"
              >
                Open Load Plan Generator →
              </button>
            )}
          </div>
        </div>

        {/* Multi-Select Warehouse & Container Global Filters */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2 border-t border-white/10">
          {/* Warehouse Multi-Select */}
          <div className="bg-white/5 rounded-xl p-3 border border-white/10 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-black text-indigo-200">
              <span className="flex items-center space-x-1.5">
                <Warehouse className="w-3.5 h-3.5" />
                <span>Select Warehouse(s): {selectedWarehouses.length === 0 ? 'ALL Combined' : selectedWarehouses.join(', ')}</span>
              </span>
              {selectedWarehouses.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedWarehouses([])}
                  className="text-[10px] underline text-amber-300"
                >
                  Select All
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedWarehouses([])}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-black border transition ${
                  selectedWarehouses.length === 0
                    ? 'bg-emerald-500 text-white border-emerald-400'
                    : 'bg-white/10 text-slate-300 border-white/15 hover:bg-white/20'
                }`}
              >
                ALL Warehouses ({allWarehouses.length})
              </button>
              {allWarehouses.map((wh) => {
                const active = selectedWarehouses.includes(wh);
                return (
                  <button
                    key={wh}
                    type="button"
                    onClick={() => toggleWarehouse(wh)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-black border transition flex items-center space-x-1 ${
                      active
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-white/10 text-slate-200 border-white/15 hover:bg-white/20'
                    }`}
                  >
                    {active ? <CheckSquare className="w-3 h-3" /> : <Square className="w-3 h-3 opacity-60" />}
                    <span>{wh}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Container Status + Multi-Select Container Picker */}
          <div className="bg-white/5 rounded-xl p-3 border border-white/10 space-y-2 relative">
            <div className="flex items-center justify-between text-[11px] font-black text-indigo-200">
              <span className="flex items-center space-x-1.5">
                <Boxes className="w-3.5 h-3.5" />
                <span>
                  Load Containers ({selectedContainerIds.length === 0 ? `ALL ${containersByWhAndStatus.length} Shown` : `${selectedContainers.length} Selected`})
                </span>
              </span>
              <div className="flex items-center space-x-2">
                {selectedContainerIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedContainerIds([])}
                    className="text-[10px] underline text-amber-300"
                  >
                    Reset to All
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowContainerPicker((v) => !v)}
                  className="px-2 py-0.5 rounded bg-indigo-500/40 hover:bg-indigo-500/60 border border-indigo-400/40 text-[10px] font-black text-white flex items-center space-x-1"
                >
                  <Filter className="w-3 h-3" />
                  <span>{showContainerPicker ? 'Close Container Picker' : 'Pick 1 or More Containers'}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(['ALL', 'Loading', 'In Transit', 'Predicted', 'Delivered'] as StatusFilter[]).map((st) => {
                const cnt =
                  st === 'ALL'
                    ? (statusCounts.Loading || 0) + (statusCounts['In Transit'] || 0) + (statusCounts.Delivered || 0) + (statusCounts.Predicted || 0)
                    : statusCounts[st] || 0;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-black border transition ${
                      statusFilter === st
                        ? 'bg-indigo-500 text-white border-indigo-300'
                        : 'bg-white/10 text-slate-300 border-white/15 hover:bg-white/20'
                    }`}
                  >
                    {st} ({cnt})
                  </button>
                );
              })}
            </div>

            {showContainerPicker && (
              <div className="mt-2 p-2.5 rounded-xl bg-slate-900 border border-indigo-500/40 space-y-2 max-h-52 overflow-y-auto">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={containerSearch}
                    onChange={(e) => setContainerSearch(e.target.value)}
                    placeholder="Filter containers by alias, box#, or warehouse..."
                    className="flex-1 px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white placeholder:text-slate-400"
                  />
                  <button
                    type="button"
                    onClick={() => setSelectedContainerIds([])}
                    className="px-2 py-1 rounded bg-emerald-600 text-[10px] font-bold text-white"
                  >
                    Select All
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {searchablePickerContainers.slice(0, 40).map((c) => {
                    const checked = selectedContainerIds.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleContainerId(c.id)}
                        className={`text-left px-2 py-1.5 rounded-lg border text-[10px] font-mono flex items-center justify-between transition ${
                          checked
                            ? 'bg-indigo-600/90 border-indigo-400 text-white'
                            : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        <span className="truncate font-bold">
                          {checked ? '✓ ' : ''}{c.container} ({c.statusBucket})
                        </span>
                        <span className="opacity-80 shrink-0 ml-1">{c.totalCbm}m³ | {(c.totalWeightKg / 1000).toFixed(1)}t</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Granular Threshold Controls & Real-Time Historical Benchmark Delta Strip */}
        <div className="pt-2 border-t border-white/10 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowThresholdFilters((v) => !v)}
              className="text-[11px] font-black text-indigo-200 flex items-center space-x-1.5 hover:text-white"
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Granular Threshold Filters ({showThresholdFilters ? 'Hide' : 'Show'})</span>
            </button>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setMinSpaceUtilFilter(Math.round(benchmarks?.spaceAndWeight?.spaceUtilPct?.avg || 95));
                  setMinWeightUtilFilter(0);
                  setMaxRiskPctFilter(Math.round(benchmarks?.riskCap?.avg || 25));
                  setMaxAvgDaysFilter(365);
                }}
                className="px-2 py-0.5 rounded bg-emerald-600/80 hover:bg-emerald-500 text-[10px] font-black text-white"
              >
                Snap to Historical Avg
              </button>
              <button
                type="button"
                onClick={() => {
                  setMinSpaceUtilFilter(0);
                  setMinWeightUtilFilter(0);
                  setMaxRiskPctFilter(100);
                  setMaxAvgDaysFilter(365);
                }}
                className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] font-bold text-slate-200"
              >
                Reset Thresholds
              </button>
            </div>
          </div>

          {showThresholdFilters && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="bg-black/40 rounded-xl p-2.5 border border-white/10 space-y-1">
                <div className="flex justify-between text-[10px] font-bold">
                  <span className="text-slate-300">Min Space Util %</span>
                  <span className="font-mono text-indigo-300">&ge; {minSpaceUtilFilter}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={minSpaceUtilFilter}
                  onChange={(e) => setMinSpaceUtilFilter(Number(e.target.value))}
                  className="w-full accent-indigo-400"
                />
                <div className="text-[9px] font-mono text-slate-400">
                  Hist Avg: {benchmarks?.spaceAndWeight?.spaceUtilPct?.avg ?? 0}% | Med: {benchmarks?.spaceAndWeight?.spaceUtilPct?.median ?? 0}%
                </div>
              </div>

              <div className="bg-black/40 rounded-xl p-2.5 border border-white/10 space-y-1">
                <div className="flex justify-between text-[10px] font-bold">
                  <span className="text-slate-300">Min Weight Util %</span>
                  <span className="font-mono text-emerald-300">&ge; {minWeightUtilFilter}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={minWeightUtilFilter}
                  onChange={(e) => setMinWeightUtilFilter(Number(e.target.value))}
                  className="w-full accent-emerald-400"
                />
                <div className="text-[9px] font-mono text-slate-400">
                  Hist Avg: {benchmarks?.spaceAndWeight?.weightUtilPct?.avg ?? 0}% | Mode: {benchmarks?.spaceAndWeight?.weightUtilPct?.mostFrequent ?? 0}%
                </div>
              </div>

              <div className="bg-black/40 rounded-xl p-2.5 border border-white/10 space-y-1">
                <div className="flex justify-between text-[10px] font-bold">
                  <span className="text-slate-300">Max Risk Cap %</span>
                  <span
                    className={`font-mono font-black ${
                      maxRiskPctFilter <= (benchmarks?.riskCap?.avg || 25) ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    &le; {maxRiskPctFilter}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={maxRiskPctFilter}
                  onChange={(e) => setMaxRiskPctFilter(Number(e.target.value))}
                  className="w-full accent-rose-400"
                />
                <div className="text-[9px] font-mono text-slate-400">
                  Hist Avg Risk: {benchmarks?.riskCap?.avg ?? 0}% | Med: {benchmarks?.riskCap?.median ?? 0}%
                </div>
              </div>

              <div className="bg-black/40 rounded-xl p-2.5 border border-white/10 space-y-1">
                <div className="flex justify-between text-[10px] font-bold">
                  <span className="text-slate-300">Max Avg Load Days</span>
                  <span className="font-mono text-amber-300">{maxAvgDaysFilter >= 365 ? 'ALL' : `≤ ${maxAvgDaysFilter}d`}</span>
                </div>
                <input
                  type="range"
                  min={3}
                  max={365}
                  step={1}
                  value={maxAvgDaysFilter}
                  onChange={(e) => setMaxAvgDaysFilter(Number(e.target.value))}
                  className="w-full accent-amber-400"
                />
                <div className="text-[9px] font-mono text-slate-400">
                  Hist FIFO Mean: {benchmarks?.fifo?.avg ?? 0}d | Med: {benchmarks?.fifo?.median ?? 0}d
                </div>
              </div>
            </div>
          )}

          {/* Real-Time Filtered Metrics vs Historical Benchmark Delta Feedback */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[10px] font-mono bg-black/50 rounded-xl p-2.5 border border-white/10">
            <div>
              <span className="text-slate-400">Matched Containers: </span>
              <strong className="text-white">
                {liveFilterBenchmarkFeedback.filteredCount} / {liveFilterBenchmarkFeedback.totalCount}
              </strong>
            </div>
            <div>
              <span className="text-slate-400">Avg CBM: </span>
              <strong className={Math.abs(liveFilterBenchmarkFeedback.deltaCbm) <= 5 ? 'text-emerald-300' : 'text-amber-300'}>
                {liveFilterBenchmarkFeedback.fAvgCbm}m³ ({liveFilterBenchmarkFeedback.deltaCbm >= 0 ? '+' : ''}
                {liveFilterBenchmarkFeedback.deltaCbm} vs {liveFilterBenchmarkFeedback.hCbm})
              </strong>
            </div>
            <div>
              <span className="text-slate-400">Avg Weight: </span>
              <strong className="text-cyan-300">
                {(liveFilterBenchmarkFeedback.fAvgWtKg / 1000).toFixed(1)}t ({liveFilterBenchmarkFeedback.deltaWtKg >= 0 ? '+' : ''}
                {(liveFilterBenchmarkFeedback.deltaWtKg / 1000).toFixed(1)}t)
              </strong>
            </div>
            <div>
              <span className="text-slate-400">Filtered Risk %: </span>
              <strong
                className={
                  liveFilterBenchmarkFeedback.fAvgRisk <= liveFilterBenchmarkFeedback.hRisk ? 'text-emerald-300' : 'text-rose-400'
                }
              >
                {liveFilterBenchmarkFeedback.fAvgRisk}% ({liveFilterBenchmarkFeedback.deltaRisk >= 0 ? '+' : ''}
                {liveFilterBenchmarkFeedback.deltaRisk}% vs Avg {liveFilterBenchmarkFeedback.hRisk}%)
              </strong>
            </div>
            <div>
              <span className="text-slate-400">Avg Load Days: </span>
              <strong className={liveFilterBenchmarkFeedback.fAvgDays <= liveFilterBenchmarkFeedback.hDays ? 'text-emerald-300' : 'text-amber-300'}>
                {liveFilterBenchmarkFeedback.fAvgDays}d ({liveFilterBenchmarkFeedback.deltaDays >= 0 ? '+' : ''}
                {liveFilterBenchmarkFeedback.deltaDays}d vs {liveFilterBenchmarkFeedback.hDays}d)
              </strong>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 1: RISK OF GOODS PIE CHARTS (Weight Wise, CBM Wise, CTN Wise, Mix + Warehouse & Container Pickers) */}
      <div
        ref={(el) => {
          sectionRefs.current['risk-analysis'] = el;
        }}
        className={`bg-white rounded-2xl border p-5 shadow-sm space-y-4 transition ${
          focusSection === 'risk-analysis' ? 'border-rose-500 ring-2 ring-rose-300' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <ShieldAlert className="w-4 h-4 text-rose-600" />
              <span>1. Risk of Goods Pie Analysis (Weight-Wise, CBM-Wise, CTN-Wise &amp; Combined)</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              Filtered dynamically for{' '}
              <strong>{selectedWarehouses.length === 0 ? 'All Warehouses' : selectedWarehouses.join(', ')}</strong> &bull;{' '}
              <strong>{selectedContainers.length} Container(s)</strong> across Very Risky, Risky, Normal &amp; Safe tiers.
            </p>
          </div>
          <div className="flex items-center flex-wrap gap-1.5">
            {(
              [
                { k: 'all', label: 'Show All 4 Bases' },
                { k: 'weight', label: 'Weight Wise (kg)' },
                { k: 'cbm', label: 'CBM Wise (m³)' },
                { k: 'cartons', label: 'CTN Wise (Cartons)' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.k}
                type="button"
                onClick={() => setRiskBasis(tab.k)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                  riskBasis === tab.k
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Warehouse Balance Risk Pie Charts */}
        <div className="space-y-2">
          <div className="text-[11px] font-black uppercase tracking-wider text-slate-600 flex items-center justify-between">
            <span>A. Selected Warehouse(s) Stock Risk Distribution</span>
            <span className="font-mono text-slate-500">
              {whTotals.entries} Entries &bull; {whTotals.cbm} m³ &bull; {whTotals.weightKg.toLocaleString()} kg &bull; {whTotals.cartons.toLocaleString()} CTN
            </span>
          </div>
          <div
            className={`grid gap-3 ${
              riskBasis === 'all' ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 md:grid-cols-2'
            }`}
          >
            {(riskBasis === 'all' || riskBasis === 'weight') && (
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-1">
                <div className="text-[11px] font-black text-slate-800 text-center">WH Risk — Weight Wise (%)</div>
                <div className="h-52">
                  <Pie data={makePieDataset(whRiskAgg.weightPct)} options={pieOptions} />
                </div>
              </div>
            )}
            {(riskBasis === 'all' || riskBasis === 'cbm') && (
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-1">
                <div className="text-[11px] font-black text-slate-800 text-center">WH Risk — CBM Wise (%)</div>
                <div className="h-52">
                  <Pie data={makePieDataset(whRiskAgg.cbmPct)} options={pieOptions} />
                </div>
              </div>
            )}
            {(riskBasis === 'all' || riskBasis === 'cartons') && (
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-1">
                <div className="text-[11px] font-black text-slate-800 text-center">WH Risk — CTN Wise (%)</div>
                <div className="h-52">
                  <Pie data={makePieDataset(whRiskAgg.ctnPct)} options={pieOptions} />
                </div>
              </div>
            )}
            <div className="bg-rose-50/50 rounded-xl border border-rose-200 p-3 space-y-1">
              <div className="text-[11px] font-black text-rose-900 text-center">
                WH Risk — Combined Avg Mix (%)
              </div>
              <div className="h-52">
                <Pie data={makePieDataset(whRiskAgg.mixPct)} options={pieOptions} />
              </div>
            </div>
          </div>
        </div>

        {/* Selected Load Container(s) Risk Pie Charts + Stacked Container Comparison */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-black uppercase tracking-wider text-slate-600 flex items-center justify-between">
            <span>B. Selected Load Container(s) Risk Distribution</span>
            <span className="font-mono text-slate-500">
              {selectedContainers.length} Container(s) &bull; {Math.round(contRiskAgg.totals.totalCbm)} m³ &bull;{' '}
              {Math.round(contRiskAgg.totals.totalWeightKg).toLocaleString()} kg &bull;{' '}
              {Math.round(contRiskAgg.totals.totalCartons).toLocaleString()} CTN
            </span>
          </div>
          <div
            className={`grid gap-3 ${
              riskBasis === 'all' ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 md:grid-cols-2'
            }`}
          >
            {(riskBasis === 'all' || riskBasis === 'weight') && (
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-1">
                <div className="text-[11px] font-black text-slate-800 text-center">Container Risk — Weight Wise (%)</div>
                <div className="h-52">
                  <Pie data={makePieDataset(contRiskAgg.weightPct)} options={pieOptions} />
                </div>
              </div>
            )}
            {(riskBasis === 'all' || riskBasis === 'cbm') && (
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-1">
                <div className="text-[11px] font-black text-slate-800 text-center">Container Risk — CBM Wise (%)</div>
                <div className="h-52">
                  <Pie data={makePieDataset(contRiskAgg.cbmPct)} options={pieOptions} />
                </div>
              </div>
            )}
            {(riskBasis === 'all' || riskBasis === 'cartons') && (
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-1">
                <div className="text-[11px] font-black text-slate-800 text-center">Container Risk — CTN Wise (%)</div>
                <div className="h-52">
                  <Pie data={makePieDataset(contRiskAgg.ctnPct)} options={pieOptions} />
                </div>
              </div>
            )}
            <div className="bg-indigo-50/50 rounded-xl border border-indigo-200 p-3 space-y-1">
              <div className="text-[11px] font-black text-indigo-900 text-center">Container Risk — Combined Avg (%)</div>
              <div className="h-52">
                <Pie data={makePieDataset(contRiskAgg.mixPct)} options={pieOptions} />
              </div>
            </div>
          </div>

          {displayedContainers.length > 0 && (
            <div className="bg-slate-50 rounded-xl border border-slate-200 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <h5 className="text-xs font-black text-slate-800">
                  Per-Container Risk Breakdown ({riskBasis === 'weight' ? 'Weight %' : riskBasis === 'cartons' ? 'CTN %' : 'CBM %'})
                </h5>
                <span className="text-[10px] font-mono text-slate-500">Showing {displayedContainers.length} container(s)</span>
              </div>
              <div className="h-56">
                <Bar
                  data={{
                    labels: displayedContainers.map((c) => c.container),
                    datasets: (
                      [
                        ['Very Risky %', 'veryRiskyPct', 'rgba(225, 29, 72, 0.90)'],
                        ['Risky %', 'riskyPct', 'rgba(249, 115, 22, 0.88)'],
                        ['Normal %', 'normalPct', 'rgba(245, 158, 11, 0.85)'],
                        ['Safe %', 'safePct', 'rgba(16, 185, 129, 0.88)'],
                      ] as const
                    ).map(([label, key, color]) => {
                      const bKey = riskBasis === 'weight' ? 'weight' : riskBasis === 'cartons' ? 'cartons' : 'cbm';
                      return {
                        label,
                        data: displayedContainers.map((c) => Number(c.riskAnalysis?.[bKey]?.[key] || 0)),
                        backgroundColor: color,
                      };
                    }),
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                      x: { stacked: true },
                      y: { stacked: true, max: 100, ticks: { callback: (v) => `${v}%` } },
                    },
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* SECTION 2: WAREHOUSE INVENTORY (CBM, Weight, CTN) & 40FT SPACE/WEIGHT UTILIZATION */}
      <div
        ref={(el) => {
          sectionRefs.current['warehouse-stock'] = el;
        }}
        className={`bg-white rounded-2xl border p-5 shadow-sm space-y-4 transition ${
          focusSection === 'warehouse-stock' ? 'border-indigo-500 ring-2 ring-indigo-300' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <Warehouse className="w-4 h-4 text-indigo-600" />
              <span>2. Warehouse Goods Volume, Weight &amp; Space Utilization vs 68 CBM / 28 Ton</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              How much goods are currently sitting in each selected warehouse and how many 40ft containers their Space vs Weight fills.
            </p>
          </div>
          {benchmarks?.spaceAndWeight?.cbm?.count > 0 && (
            <span className="px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-[10px] font-mono font-black text-indigo-800">
              Hist Loaded Avg: {benchmarks.spaceAndWeight.cbm.avg}m³ ({benchmarks.spaceAndWeight.spaceUtilPct.avg}%) &bull;{' '}
              {(benchmarks.spaceAndWeight.weightKg.avg / 1000).toFixed(1)}t ({benchmarks.spaceAndWeight.weightUtilPct.avg}%)
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {[
            ['WH Entries', whTotals.entries.toLocaleString(), 'Receipt lots', 'text-slate-900'],
            ['WH Volume (CBM)', `${whTotals.cbm} m³`, `= ${whTotals.containers68Cbm} × 68m³ boxes`, 'text-indigo-700'],
            ['WH Weight', `${(whTotals.weightKg / 1000).toFixed(1)} t`, `${whTotals.weightKg.toLocaleString()} kg (${whTotals.containers28Ton} × 28t)`, 'text-emerald-700'],
            ['WH Cartons', whTotals.cartons.toLocaleString(), 'Unloaded CTN balance', 'text-amber-700'],
            ['Avg Density', `${whTotals.avgDensity} kg/m³`, 'Ideal 28t/68m³ = 412', 'text-violet-700'],
            [
              'Space / Weight Ratio',
              `${whTotals.containers68Cbm} vs ${whTotals.containers28Ton}`,
              whTotals.containers68Cbm >= whTotals.containers28Ton ? 'Space-constrained stock' : 'Weight-heavy stock',
              'text-rose-700',
            ],
          ].map(([title, val, sub, cls]) => (
            <div key={String(title)} className="bg-slate-50 rounded-xl border border-slate-200 p-3">
              <div className="text-[10px] font-bold uppercase text-slate-500">{title}</div>
              <div className={`text-base font-black font-mono mt-0.5 ${cls}`}>{val}</div>
              <div className="text-[10px] text-slate-500 mt-0.5">{sub}</div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Warehouse CBM & Weight (Tons) */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">Warehouse-Wise Unloaded CBM vs Weight (Tons)</h5>
            <div className="h-60">
              <Bar
                data={{
                  labels: filteredWarehouseInv.map((w) => w.warehouse),
                  datasets: [
                    {
                      label: 'Balance CBM (m³)',
                      data: filteredWarehouseInv.map((w) => w.totalCbm),
                      backgroundColor: 'rgba(79, 70, 229, 0.85)',
                      yAxisID: 'y',
                      borderRadius: 5,
                    },
                    {
                      label: 'Balance Weight (Tons)',
                      data: filteredWarehouseInv.map((w) => Math.round((w.totalWeightKg / 1000) * 10) / 10),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                      yAxisID: 'y1',
                      borderRadius: 5,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: {
                    y: { beginAtZero: true, position: 'left', title: { display: true, text: 'CBM (m³)' } },
                    y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'Tons' } },
                  },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>

          {/* 40ft Container Equivalents by 68 CBM vs 28 Ton */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">
              40ft Container Equivalents Needed: 68 CBM (Space) vs 28 Ton (Weight)
            </h5>
            <div className="h-60">
              <Bar
                data={{
                  labels: filteredWarehouseInv.map((w) => w.warehouse),
                  datasets: [
                    {
                      label: 'Containers Needed by Space (÷ 68 CBM)',
                      data: filteredWarehouseInv.map((w) => w.containersNeededBy68Cbm),
                      backgroundColor: 'rgba(99, 102, 241, 0.88)',
                      borderRadius: 5,
                    },
                    {
                      label: 'Containers Needed by Weight (÷ 28 Ton)',
                      data: filteredWarehouseInv.map((w) => w.containersNeededBy28Ton),
                      backgroundColor: 'rgba(245, 158, 11, 0.85)',
                      borderRadius: 5,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: { y: { beginAtZero: true, title: { display: true, text: 'No. of 40ft Containers' } } },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 3: IF-LOADED CBM VS WEIGHT (WAREHOUSE-WISE & PER CONTAINER) */}
      <div
        ref={(el) => {
          sectionRefs.current['if-loaded'] = el;
        }}
        className={`bg-white rounded-2xl border p-5 shadow-sm space-y-4 transition ${
          focusSection === 'if-loaded' ? 'border-emerald-500 ring-2 ring-emerald-300' : 'border-slate-200'
        }`}
      >
        <div>
          <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
            <Boxes className="w-4 h-4 text-emerald-600" />
            <span>3. &quot;If Loaded&quot; 40ft Container CBM vs Weight — Warehouse-Wise &amp; Container Comparison</span>
          </h4>
          <p className="text-[11px] text-slate-500">
            Compares projected FIFO 40ft container utilization (Space % of 68 CBM vs Weight % of 28 Ton) if you load each warehouse now vs loaded/predicted containers.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Warehouse-Wise If-Loaded 40ft Simulation */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3">
            <h5 className="text-xs font-black text-slate-800">
              If Loaded Now (Warehouse-Wise): Avg Space % (68 CBM) vs Weight % (28t)
            </h5>
            <div className="h-56">
              <Bar
                data={{
                  labels: filteredWarehouseInv.map((w) => `${w.warehouse} (${w.ifLoadedProjection?.projectedContainersCount || 0}c)`),
                  datasets: [
                    {
                      label: 'If-Loaded Space Util (% of 68 CBM)',
                      data: filteredWarehouseInv.map((w) => w.ifLoadedProjection?.spaceUtilPct || 0),
                      backgroundColor: 'rgba(79, 70, 229, 0.88)',
                      borderRadius: 5,
                    },
                    {
                      label: 'If-Loaded Weight Util (% of 28 Ton)',
                      data: filteredWarehouseInv.map((w) => w.ifLoadedProjection?.weightUtilPct || 0),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                      borderRadius: 5,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: { y: { beginAtZero: true, max: 115, ticks: { callback: (v) => `${v}%` } } },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[10px]">
              {filteredWarehouseInv.map((w) => (
                <div key={w.warehouse} className="bg-white rounded-lg border border-slate-200 px-2.5 py-1.5 flex items-center justify-between font-mono">
                  <strong className="text-slate-900">{w.warehouse}</strong>
                  <span className="text-slate-600">
                    {w.ifLoadedProjection?.avgContainerCbm}m³ / {(Number(w.ifLoadedProjection?.avgContainerWeightKg || 0) / 1000).toFixed(1)}t
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-black">
                    {w.ifLoadedProjection?.limitingFactor}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Selected Load Containers: CBM vs Weight Tons */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3">
            <h5 className="text-xs font-black text-slate-800">
              Selected Containers: Actual / Predicted Space (CBM) vs Weight (Tons)
            </h5>
            <div className="h-56">
              <Bar
                data={{
                  labels: displayedContainers.map((c) => c.container),
                  datasets: [
                    {
                      label: 'Container Volume (CBM)',
                      data: displayedContainers.map((c) => c.totalCbm),
                      backgroundColor: 'rgba(99, 102, 241, 0.85)',
                      yAxisID: 'y',
                      borderRadius: 5,
                    },
                    {
                      label: 'Container Weight (Tons)',
                      data: displayedContainers.map((c) => Math.round((c.totalWeightKg / 1000) * 10) / 10),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                      yAxisID: 'y1',
                      borderRadius: 5,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: {
                    y: { beginAtZero: true, position: 'left', max: 75, title: { display: true, text: 'CBM (Target 68)' } },
                    y1: { beginAtZero: true, position: 'right', max: 32, grid: { drawOnChartArea: false }, title: { display: true, text: 'Tons (Target 28)' } },
                  },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
            {benchmarks?.byWarehouse?.length > 0 && (
              <div className="text-[10px] text-slate-600 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {benchmarks.byWarehouse.slice(0, 4).map((bw: any) => (
                  <div key={bw.warehouse} className="bg-white rounded-lg border border-slate-200 px-2.5 py-1 font-mono truncate">
                    <strong>{bw.warehouse} Avg:</strong> {bw.cbm.avg}m³ (±{bw.cbm.stdDev}) | {(bw.weightKg.avg / 1000).toFixed(1)}t
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

      </div>

      {/* SECTION 4: RECEIPT DATE -> LOADING DATE TIME ANALYSIS (MIN, AVG, MAX FOR ENTRIES, CBM, WEIGHT, CTN) */}
      <div
        ref={(el) => {
          sectionRefs.current['fifo-time'] = el;
        }}
        className={`bg-white rounded-2xl border p-5 shadow-sm space-y-4 transition ${
          focusSection === 'fifo-time' ? 'border-amber-500 ring-2 ring-amber-300' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <Clock className="w-4 h-4 text-amber-600" />
              <span>4. Receipt Date → Loading Date Elapsed Time (Min, Mean, Max across Entries, CBM, Weight &amp; CTN)</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              Dynamically calculated across <strong>{selectedContainers.length} Selected Container(s)</strong> ({aggregatedTimeStats.totalEntries} timed receipt entries).
            </p>
          </div>
          <div className="flex items-center flex-wrap gap-1.5">
            {(
              [
                ['all', 'All 4 Parameters (%)'],
                ['entries', 'No. of Entries'],
                ['cbm', 'CBM (m³)'],
                ['weightKg', 'Weight (kg)'],
                ['cartons', 'CTN (Cartons)'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTimeMetric(k)}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${
                  timeMetric === k
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {/* Min / Mean / Max Matrix Table across ALL 4 Parameters */}
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-900 text-slate-200 text-[10px] uppercase">
              <tr>
                <th className="p-2.5">Parameter</th>
                <th className="p-2.5 text-right">Total Sampled</th>
                <th className="p-2.5 text-right text-emerald-300">Minimum (Min)</th>
                <th className="p-2.5 text-right text-indigo-300">Mean / Average</th>
                <th className="p-2.5 text-right text-rose-300">Maximum (Max)</th>
                <th className="p-2.5">Notes / Min-Max Context</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
              <tr className="bg-amber-50/40">
                <td className="p-2.5 font-sans font-black text-slate-900">Wait Time (Days: Receipt → Load)</td>
                <td className="p-2.5 text-right">{aggregatedTimeStats.totalEntries} entries</td>
                <td className="p-2.5 text-right font-black text-emerald-700">
                  {aggregatedTimeStats.minDays}d ({aggregatedTimeStats.minDaysCount}×)
                </td>
                <td className="p-2.5 text-right font-black text-indigo-700">
                  {aggregatedTimeStats.meanEntryDays}d (σ ±{aggregatedTimeStats.stdDevDays}d)
                </td>
                <td className="p-2.5 text-right font-black text-rose-700">
                  {aggregatedTimeStats.maxDays}d ({aggregatedTimeStats.maxDaysCount}×)
                </td>
                <td className="p-2.5 font-sans text-[10px] text-slate-600">
                  Min #{aggregatedTimeStats.minReceiptRef || '—'} &bull; Max #{aggregatedTimeStats.maxReceiptRef || '—'}
                </td>
              </tr>
              <tr>
                <td className="p-2.5 font-sans font-bold text-slate-800">No. of Entries (Per Container)</td>
                <td className="p-2.5 text-right">{aggregatedTimeStats.totalEntries}</td>
                <td className="p-2.5 text-right text-emerald-700">{aggregatedTimeStats.entriesPerCont.min} /cnt</td>
                <td className="p-2.5 text-right text-indigo-700">{aggregatedTimeStats.entriesPerCont.avg} /cnt</td>
                <td className="p-2.5 text-right text-rose-700">{aggregatedTimeStats.entriesPerCont.max} /cnt</td>
                <td className="p-2.5 font-sans text-[10px] text-slate-500">Entry-weighted mean days: {aggregatedTimeStats.meanEntryDays}d</td>
              </tr>
              <tr>
                <td className="p-2.5 font-sans font-bold text-slate-800">CBM (Per Entry &amp; CBM-Weighted Time)</td>
                <td className="p-2.5 text-right">{aggregatedTimeStats.timedCbm} m³</td>
                <td className="p-2.5 text-right text-emerald-700">{aggregatedTimeStats.cbmPerLot.min} m³</td>
                <td className="p-2.5 text-right text-indigo-700">{aggregatedTimeStats.cbmPerLot.avg} m³</td>
                <td className="p-2.5 text-right text-rose-700">{aggregatedTimeStats.cbmPerLot.max} m³</td>
                <td className="p-2.5 font-sans text-[10px] text-slate-500">CBM-weighted mean time: {aggregatedTimeStats.meanCbmDays}d</td>
              </tr>
              <tr>
                <td className="p-2.5 font-sans font-bold text-slate-800">Weight (Per Entry &amp; Weight-Weighted Time)</td>
                <td className="p-2.5 text-right">{aggregatedTimeStats.timedWtKg.toLocaleString()} kg</td>
                <td className="p-2.5 text-right text-emerald-700">{aggregatedTimeStats.wtPerLot.min.toLocaleString()} kg</td>
                <td className="p-2.5 text-right text-indigo-700">{aggregatedTimeStats.wtPerLot.avg.toLocaleString()} kg</td>
                <td className="p-2.5 text-right text-rose-700">{aggregatedTimeStats.wtPerLot.max.toLocaleString()} kg</td>
                <td className="p-2.5 font-sans text-[10px] text-slate-500">Weight-weighted mean time: {aggregatedTimeStats.meanWtDays}d</td>
              </tr>
              <tr>
                <td className="p-2.5 font-sans font-bold text-slate-800">CTN (Per Entry &amp; CTN-Weighted Time)</td>
                <td className="p-2.5 text-right">{aggregatedTimeStats.timedCartons.toLocaleString()}</td>
                <td className="p-2.5 text-right text-emerald-700">{aggregatedTimeStats.ctnPerLot.min} CTN</td>
                <td className="p-2.5 text-right text-indigo-700">{aggregatedTimeStats.ctnPerLot.avg} CTN</td>
                <td className="p-2.5 text-right text-rose-700">{aggregatedTimeStats.ctnPerLot.max.toLocaleString()} CTN</td>
                <td className="p-2.5 font-sans text-[10px] text-slate-500">CTN-weighted mean time: {aggregatedTimeStats.meanCtnDays}d</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Duration Buckets for Entries, CBM, Weight & CTN */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">
              Receipt-to-Load Duration Distribution ({timeMetric === 'all' ? '% Share Across All 4 Params' : timeMetric})
            </h5>
            <div className="h-60">
              <Bar
                data={{
                  labels: [...DURATION_LABELS],
                  datasets:
                    timeMetric === 'all'
                      ? (
                          [
                            ['No. Entries %', 'entries', aggregatedTimeStats.totalEntries, 'rgba(79, 70, 229, 0.85)'],
                            ['CBM %', 'cbm', aggregatedTimeStats.timedCbm, 'rgba(14, 165, 233, 0.85)'],
                            ['Weight %', 'weightKg', aggregatedTimeStats.timedWtKg, 'rgba(16, 185, 129, 0.85)'],
                            ['CTN %', 'cartons', aggregatedTimeStats.timedCartons, 'rgba(245, 158, 11, 0.85)'],
                          ] as const
                        ).map(([label, key, tot, color]) => ({
                          label,
                          data: DURATION_LABELS.map((lbl) =>
                            tot > 0 ? Math.round(((aggregatedTimeStats.bucketSums[lbl]?.[key] || 0) / tot) * 1000) / 10 : 0
                          ),
                          backgroundColor: color,
                          borderRadius: 4,
                        }))
                      : [
                          {
                            label:
                              timeMetric === 'entries'
                                ? 'No. of Entries'
                                : timeMetric === 'cbm'
                                ? 'CBM (m³)'
                                : timeMetric === 'weightKg'
                                ? 'Weight (kg)'
                                : 'Cartons (CTN)',
                            data: DURATION_LABELS.map((lbl) =>
                              Math.round((aggregatedTimeStats.bucketSums[lbl]?.[timeMetric] || 0) * 100) / 100
                            ),
                            backgroundColor: 'rgba(79, 70, 229, 0.85)',
                            borderRadius: 5,
                          },
                        ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: {
                    y: {
                      beginAtZero: true,
                      ticks: { callback: (v) => (timeMetric === 'all' ? `${v}%` : `${v}`) },
                    },
                  },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>

          {/* Container-Wise Min / Avg / Max Time to Load */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">
              Container-Wise Receipt Load Days: Min, Mean (Avg) &amp; Max Wait
            </h5>
            <div className="h-60">
              <Bar
                data={{
                  labels: displayedContainers.map((c) => c.container),
                  datasets: [
                    {
                      label: 'Min Days',
                      data: displayedContainers.map((c) => c.minDaysToLoad || 0),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                      borderRadius: 4,
                    },
                    {
                      label: 'Mean Days',
                      data: displayedContainers.map((c) => c.avgDaysToLoad || 0),
                      backgroundColor: 'rgba(59, 130, 246, 0.85)',
                      borderRadius: 4,
                    },
                    {
                      label: 'Max Days',
                      data: displayedContainers.map((c) => c.maxDaysToLoad || 0),
                      backgroundColor: 'rgba(245, 158, 11, 0.85)',
                      borderRadius: 4,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: { y: { beginAtZero: true, ticks: { callback: (v) => `${v}d` } } },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 5: MODEL LEARNING CURVE & SUCCESS RATE (ETA + NEW LOAD PLAN ACTUAL VS PREDICTED) */}
      <div
        ref={(el) => {
          sectionRefs.current['model-learning'] = el;
        }}
        className={`bg-white rounded-2xl border p-5 shadow-sm space-y-4 transition ${
          focusSection === 'model-learning' ? 'border-violet-500 ring-2 ring-violet-300' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <Cpu className="w-4 h-4 text-violet-600" />
              <span>5. Model Learning Curves &amp; Success Rate (ETA Prediction + New Load Plan: Actual vs Predicted)</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              Tracks how both models improve over time: ETA snapshot error &amp; accuracy vs New Load Plan match F1, CBM/Weight accuracy, and overall success rate.
            </p>
          </div>
        </div>

        {/* Unified KPIs across ETA + Load Plan Models */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
          {[
            ['ETA ±3d Success Rate', `${etaAnalytics.summary?.within3DaysSuccessPct ?? 0}%`, `${etaAnalytics.summary?.evaluatedDeliveredCount ?? 0} delivered`, 'text-emerald-700'],
            ['ETA ±5d / MAE', `${etaAnalytics.summary?.within5DaysSuccessPct ?? 0}%`, `MAE ${etaAnalytics.summary?.overallMaeDays ?? 0}d (${etaAnalytics.summary?.totalSnapshots ?? 0} snaps)`, 'text-indigo-700'],
            ['Load Plan ROC-AUC', `${lpAnalytics.summary?.selectionRocAucPct ?? 0}%`, `${lpAnalytics.summary?.historicalContainersAnalyzed ?? 0} cont trained`, 'text-violet-700'],
            ['Load Plan Success Rate', `${lpAnalytics.summary?.avgMatchedAccuracyPct ?? lpAnalytics.summary?.selectionAccuracyPct ?? 0}%`, `F1 ${lpAnalytics.summary?.avgMatchedF1Pct ?? 0}% (${lpAnalytics.summary?.confirmedFeedbackCount ?? 0} matches)`, 'text-blue-700'],
            ['Plan CBM Accuracy', `${lpAnalytics.summary?.avgCbmAccuracyPct ?? 0}%`, 'Actual vs Predicted CBM', 'text-amber-700'],
            ['Plan Weight Accuracy', `${lpAnalytics.summary?.avgWeightAccuracyPct ?? 0}%`, `NLP Acc ${lpAnalytics.summary?.nlpAccuracyPct ?? 0}%`, 'text-rose-700'],
          ].map(([lbl, val, sub, cls]) => (
            <div key={String(lbl)} className="bg-slate-50 rounded-xl border border-slate-200 p-3">
              <div className="text-[10px] font-bold uppercase text-slate-500">{lbl}</div>
              <div className={`text-lg font-black font-mono mt-0.5 ${cls}`}>{val}</div>
              <div className="text-[10px] text-slate-500 mt-0.5">{sub}</div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* ETA Learning Curve Over Snapshots */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h5 className="text-xs font-black text-slate-800">A. ETA Model Learning Curve (Daily Accuracy &amp; Error MAE)</h5>
              <span className="text-[10px] font-mono text-slate-500">{etaAnalytics.learningCurve?.length || 0} Snapshot Days</span>
            </div>
            <div className="h-60">
              {etaAnalytics.learningCurve?.length ? (
                <Line
                  data={{
                    labels: etaAnalytics.learningCurve.map((x: any) => x.snapshotDate),
                    datasets: [
                      {
                        label: 'Within ±3d Success (%)',
                        data: etaAnalytics.learningCurve.map((x: any) => x.within3DaysPct),
                        borderColor: 'rgba(16, 185, 129, 0.95)',
                        backgroundColor: 'rgba(16, 185, 129, 0.12)',
                        tension: 0.3,
                        fill: true,
                        yAxisID: 'y',
                      },
                      {
                        label: 'Model Confidence (%)',
                        data: etaAnalytics.learningCurve.map((x: any) => x.avgConfidencePct),
                        borderColor: 'rgba(79, 70, 229, 0.9)',
                        borderDash: [4, 3],
                        tension: 0.3,
                        yAxisID: 'y',
                      },
                      {
                        label: 'ETA MAE Error (Days)',
                        data: etaAnalytics.learningCurve.map((x: any) => x.maeDays),
                        borderColor: 'rgba(225, 29, 72, 0.9)',
                        tension: 0.3,
                        yAxisID: 'y1',
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                      y: { beginAtZero: true, max: 100, position: 'left', ticks: { callback: (v) => `${v}%` } },
                      y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'MAE (Days)' } },
                    },
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                  }}
                />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-500">
                  No ETA training snapshots recorded yet. Run ETA sync to build daily learning curves.
                </div>
              )}
            </div>
          </div>

          {/* ETA Actual vs Predicted Transit Days */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h5 className="text-xs font-black text-slate-800">B. ETA Success Check: Actual vs ML Predicted Transit Days</h5>
              <span className="text-[10px] font-mono text-slate-500">{etaAnalytics.actualVsPredicted?.length || 0} Delivered</span>
            </div>
            <div className="h-60">
              {etaAnalytics.actualVsPredicted?.length ? (
                <Bar
                  data={{
                    labels: etaAnalytics.actualVsPredicted.map((c: any) => c.container),
                    datasets: [
                      {
                        label: 'ML Predicted Days',
                        data: etaAnalytics.actualVsPredicted.map((c: any) => c.predictedDays),
                        backgroundColor: 'rgba(99, 102, 241, 0.85)',
                        borderRadius: 4,
                      },
                      {
                        label: 'Actual Transit Days',
                        data: etaAnalytics.actualVsPredicted.map((c: any) => c.actualDays),
                        backgroundColor: 'rgba(16, 185, 129, 0.85)',
                        borderRadius: 4,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, ticks: { callback: (v) => `${v}d` } } },
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                  }}
                />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-500">
                  No delivered containers with paired ETA dates available yet.
                </div>
              )}
            </div>
          </div>

          {/* New Load Plan Model Learning Curve (Cross-Verified Train vs Val + Matched Plans) */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5 className="text-xs font-black text-slate-800">
                C. Load Plan ML Learning Curve (Cross-Verified CV &amp; Anti-Overfit Gap)
              </h5>
              <div className="flex items-center gap-1.5">
                {!lpAnalytics.learningCurve?.length && (lpAnalytics.summary?.cvLearningCurve?.length ?? 0) > 0 && (
                  <div className="inline-flex rounded-md border border-slate-300 bg-white overflow-hidden text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setLpCurveMode('curve')}
                      className={`px-2 py-0.5 ${lpCurveMode === 'curve' ? 'bg-violet-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                    >
                      CV Curve
                    </button>
                    <button
                      type="button"
                      onClick={() => setLpCurveMode('bars')}
                      className={`px-2 py-0.5 ${lpCurveMode === 'bars' ? 'bg-violet-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                    >
                      Metric Bars
                    </button>
                  </div>
                )}
                <span className="text-[10px] font-mono text-slate-500">
                  {lpAnalytics.learningCurve?.length
                    ? `${lpAnalytics.learningCurve.length} Matched Plans`
                    : `Gap ${lpAnalytics.summary?.groupedCvOverfitGapPct ?? 0}% • Q4 ${lpAnalytics.summary?.walkForwardQ4AccuracyPct ?? 0}%`}
                </span>
              </div>
            </div>
            <div className="h-60">
              {lpAnalytics.learningCurve?.length ? (
                <Line
                  data={{
                    labels: lpAnalytics.learningCurve.map((m: any) => m.label),
                    datasets: [
                      {
                        label: 'Overall Success Rate (%)',
                        data: lpAnalytics.learningCurve.map((m: any) => m.overallAccuracyPct),
                        borderColor: 'rgba(16, 185, 129, 0.95)',
                        backgroundColor: 'rgba(16, 185, 129, 0.14)',
                        fill: true,
                        tension: 0.3,
                      },
                      {
                        label: 'Receipt F1 Match (%)',
                        data: lpAnalytics.learningCurve.map((m: any) => m.f1Pct),
                        borderColor: 'rgba(99, 102, 241, 0.92)',
                        tension: 0.3,
                      },
                      {
                        label: 'CBM Fit Accuracy (%)',
                        data: lpAnalytics.learningCurve.map((m: any) => m.cbmAccuracyPct),
                        borderColor: 'rgba(245, 158, 11, 0.92)',
                        borderDash: [4, 3],
                        tension: 0.3,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, max: 100, ticks: { callback: (v) => `${v}%` } } },
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                  }}
                />
              ) : lpCurveMode === 'curve' && (lpAnalytics.summary?.cvLearningCurve?.length ?? 0) > 0 ? (
                <Line
                  data={{
                    labels: lpAnalytics.summary.cvLearningCurve.map((x: any) => x.stage),
                    datasets: [
                      {
                        label: 'Train CV ROC-AUC (%)',
                        data: lpAnalytics.summary.cvLearningCurve.map((x: any) => x.trainRocAucPct),
                        borderColor: 'rgba(139, 92, 246, 0.92)',
                        borderDash: [5, 3],
                        tension: 0.3,
                      },
                      {
                        label: 'Val CV ROC-AUC (%)',
                        data: lpAnalytics.summary.cvLearningCurve.map((x: any) => x.valRocAucPct),
                        borderColor: 'rgba(59, 130, 246, 0.96)',
                        backgroundColor: 'rgba(59, 130, 246, 0.12)',
                        fill: true,
                        tension: 0.3,
                      },
                      {
                        label: 'Val Selection Acc (%)',
                        data: lpAnalytics.summary.cvLearningCurve.map((x: any) => x.valAccuracyPct),
                        borderColor: 'rgba(16, 185, 129, 0.96)',
                        tension: 0.3,
                      },
                      {
                        label: 'Overfit Gap (%)',
                        data: lpAnalytics.summary.cvLearningCurve.map((x: any) => x.overfitGapPct),
                        borderColor: 'rgba(245, 158, 11, 0.92)',
                        tension: 0.3,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, max: 100, ticks: { callback: (v) => `${v}%` } } },
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                  }}
                />
              ) : (
                <Bar
                  data={{
                    labels: ['ROC-AUC Score', 'Selection Accuracy', 'NLP Classifier Acc', 'Cluster Silhouette'],
                    datasets: [
                      {
                        label: 'Trained Model Validation (%)',
                        data: [
                          lpAnalytics.summary?.selectionRocAucPct || 0,
                          lpAnalytics.summary?.selectionAccuracyPct || 0,
                          lpAnalytics.summary?.nlpAccuracyPct || 0,
                          lpAnalytics.summary?.clusteringSilhouettePct || 0,
                        ],
                        backgroundColor: [
                          'rgba(139, 92, 246, 0.85)',
                          'rgba(16, 185, 129, 0.85)',
                          'rgba(59, 130, 246, 0.85)',
                          'rgba(245, 158, 11, 0.85)',
                        ],
                        borderRadius: 5,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, max: 100, ticks: { callback: (v) => `${v}%` } } },
                    plugins: { legend: { display: false } },
                  }}
                />
              )}
            </div>
          </div>

          {/* New Load Plan Actual vs Predicted CBM & Weight Comparison */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h5 className="text-xs font-black text-slate-800">
                D. Load Plan Actual vs Predicted: CBM &amp; Payload Tons
              </h5>
              <span className="text-[10px] font-mono text-slate-500">Closed-Loop Verification</span>
            </div>
            <div className="h-60">
              {lpAnalytics.learningCurve?.some((m: any) => m.actualCbm > 0 || m.predictedCbm > 0) ? (
                <Bar
                  data={{
                    labels: lpAnalytics.learningCurve.map((m: any) => m.label),
                    datasets: [
                      {
                        label: 'Predicted CBM',
                        data: lpAnalytics.learningCurve.map((m: any) => m.predictedCbm),
                        backgroundColor: 'rgba(99, 102, 241, 0.85)',
                        borderRadius: 4,
                      },
                      {
                        label: 'Actual Loaded CBM',
                        data: lpAnalytics.learningCurve.map((m: any) => m.actualCbm),
                        backgroundColor: 'rgba(16, 185, 129, 0.85)',
                        borderRadius: 4,
                      },
                      {
                        label: 'Predicted Weight (Tons)',
                        data: lpAnalytics.learningCurve.map((m: any) => Math.round((m.predictedWeightKg / 1000) * 10) / 10),
                        backgroundColor: 'rgba(245, 158, 11, 0.78)',
                        borderRadius: 4,
                      },
                      {
                        label: 'Actual Weight (Tons)',
                        data: lpAnalytics.learningCurve.map((m: any) => Math.round((m.actualWeightKg / 1000) * 10) / 10),
                        backgroundColor: 'rgba(225, 29, 72, 0.75)',
                        borderRadius: 4,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true } },
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                  }}
                />
              ) : (
                (() => {
                  const predOnly = allContainers.filter((c) => c.statusBucket === 'Predicted');
                  const actOnly = allContainers.filter((c) => c.statusBucket !== 'Predicted');
                  const pAvgCbm = predOnly.length ? Math.round((predOnly.reduce((s, c) => s + Number(c.totalCbm || 0), 0) / predOnly.length) * 10) / 10 : 0;
                  const pAvgTon = predOnly.length ? Math.round((predOnly.reduce((s, c) => s + Number(c.totalWeightKg || 0), 0) / predOnly.length / 1000) * 10) / 10 : 0;
                  const aAvgCbm = Math.round(Number(lpAnalytics.summary?.learnedAvgCbm || 0) * 10) / 10 || (actOnly.length ? Math.round((actOnly.reduce((s, c) => s + Number(c.totalCbm || 0), 0) / actOnly.length) * 10) / 10 : 0);
                  const aAvgTon = Math.round((Number(lpAnalytics.summary?.learnedAvgPayloadKg || 0) / 1000) * 10) / 10 || (actOnly.length ? Math.round((actOnly.reduce((s, c) => s + Number(c.totalWeightKg || 0), 0) / actOnly.length / 1000) * 10) / 10 : 0);
                  return (
                    <Bar
                      data={{
                        labels: ['Historical DB Loaded Avg', 'ML Predicted Plans Avg', '40ft Physical Target'],
                        datasets: [
                          {
                            label: 'Volume (CBM)',
                            data: [aAvgCbm, pAvgCbm, 68.0],
                            backgroundColor: 'rgba(99, 102, 241, 0.85)',
                            borderRadius: 5,
                          },
                          {
                            label: 'Weight (Tons)',
                            data: [aAvgTon, pAvgTon, 28.0],
                            backgroundColor: 'rgba(16, 185, 129, 0.85)',
                            borderRadius: 5,
                          },
                        ],
                      }}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        scales: { y: { beginAtZero: true } },
                        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                      }}
                    />
                  );
                })()
              )}
            </div>
          </div>
        </div>

        {/* Chart E: 50-Loop Optuna Error Minimization Convergence (ETA MAE + Load Plan Error Loss) */}
        {(lpAnalytics.summary?.optuna50LoopTrace?.length > 0 || etaAnalytics.optuna50Summary?.portToDelivTrace?.length > 0) && (
          <div className="bg-slate-950 text-white rounded-xl border border-slate-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h5 className="text-xs font-black text-emerald-300 uppercase tracking-wider">
                  E. 50-Loop Iterative Optuna Convergence (LightGBM + XGBoost + HistGBM + ExtraTrees + DBSCAN)
                </h5>
                <p className="text-[10px] text-slate-400">
                  Tracks cumulative error minimization across 50 optimization iterations: Load Plan Error Loss &amp; ETA Cross-Validated MAE (Days).
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                <span className="px-2 py-0.5 rounded bg-violet-500/20 text-violet-200 border border-violet-500/40">
                  AUC {lpAnalytics.summary?.selectionRocAucPct ?? 0}% • Acc {lpAnalytics.summary?.selectionAccuracyPct ?? 0}%
                </span>
                <span className="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-200 border border-cyan-500/40">
                  Overfit Gap {lpAnalytics.summary?.groupedCvOverfitGapPct ?? 0}%
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/40">
                  {lpAnalytics.summary?.clusteringAlgorithm || 'DBSCAN+Core'} Sil {lpAnalytics.summary?.clusteringSilhouettePct ?? 0}%
                </span>
                {lpAnalytics.summary?.liveRegulationSignals && (
                  <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-200 border border-rose-500/40">
                    Customs IN {lpAnalytics.summary.liveRegulationSignals.indiaCustomsPressure} • CN {lpAnalytics.summary.liveRegulationSignals.chinaCustomsPressure}
                  </span>
                )}
                {etaAnalytics.optuna50Summary?.portToDelivCvMaeDays && (
                  <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-200 border border-emerald-500/40">
                    Port→Deliv MAE {etaAnalytics.optuna50Summary.portToDelivCvMaeDays}d (≤5d: {etaAnalytics.optuna50Summary.portToDelivWithin5dPct}%)
                  </span>
                )}
              </div>
            </div>
            <div className="h-52 bg-white rounded-lg p-2">
              <Line
                data={{
                  labels: (lpAnalytics.summary?.optuna50LoopTrace?.length
                    ? lpAnalytics.summary.optuna50LoopTrace
                    : etaAnalytics.optuna50Summary?.portToDelivTrace || []
                  ).map((x: any) => `#${x.loop}`),
                  datasets: [
                    ...(lpAnalytics.summary?.optuna50LoopTrace?.length
                      ? [
                          {
                            label: 'Load Plan Error Loss % (1 - Weighted Acc/AUC)',
                            data: lpAnalytics.summary.optuna50LoopTrace.map((x: any) => Math.round(Number(x.bestLoss) * 10000) / 100),
                            borderColor: 'rgba(139, 92, 246, 0.95)',
                            backgroundColor: 'rgba(139, 92, 246, 0.12)',
                            fill: true,
                            tension: 0.25,
                            yAxisID: 'y',
                          },
                        ]
                      : []),
                    ...(etaAnalytics.optuna50Summary?.portToDelivTrace?.length
                      ? [
                          {
                            label: 'ETA Port→Delivery CV MAE (Days)',
                            data: etaAnalytics.optuna50Summary.portToDelivTrace.map((x: any) => Number(x.bestMae)),
                            borderColor: 'rgba(16, 185, 129, 0.95)',
                            tension: 0.25,
                            yAxisID: 'y1',
                          },
                        ]
                      : []),
                    ...(etaAnalytics.optuna50Summary?.loadToDelivTrace?.length
                      ? [
                          {
                            label: 'ETA Load→Delivery CV MAE (Days)',
                            data: etaAnalytics.optuna50Summary.loadToDelivTrace.map((x: any) => Number(x.bestMae)),
                            borderColor: 'rgba(245, 158, 11, 0.92)',
                            borderDash: [4, 3],
                            tension: 0.25,
                            yAxisID: 'y1',
                          },
                        ]
                      : []),
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: {
                    y: { position: 'left', title: { display: true, text: 'LP Error Loss (%)' } },
                    y1: { position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'ETA CV MAE (Days)' } },
                  },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>
        )}

        {/* Chart F: Dec 2, 2026+ Live Success Rate Graph (Predicted Sheet vs Uploaded Actual Loading Sheet) */}
        {(() => {
          const dec2 = lpAnalytics.dec2SuccessTracking || {
            startDate: '2026-12-02',
            predictedCount: 0,
            matchedCount: 0,
            avgSuccessRatePct: 0,
            avgF1Pct: 0,
            avgCbmAccuracyPct: 0,
            dailySeries: [{ date: '2026-12-02', predictedCount: 0, matchedCount: 0, avgSuccessRatePct: null, avgF1Pct: null, avgCbmAccuracyPct: null }],
            matchedEvents: [],
          };
          const events = Array.isArray(dec2.matchedEvents) ? dec2.matchedEvents : [];
          const daily = Array.isArray(dec2.dailySeries) && dec2.dailySeries.length ? dec2.dailySeries : [{ date: '2026-12-02', predictedCount: 0, matchedCount: 0, avgSuccessRatePct: null, avgF1Pct: null, avgCbmAccuracyPct: null }];
          const useEvents = events.length > 0;
          return (
            <div className="bg-emerald-50/60 rounded-xl border border-emerald-200 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h5 className="text-xs font-black text-emerald-950 uppercase tracking-wider">
                    F. Dec 2, 2026+ Live Success Rate Tracker (Predicted vs Uploaded Actual Sheet)
                  </h5>
                  <p className="text-[11px] text-emerald-800/80">
                    Tracks accuracy starting Dec 2, 2026 as you predict/download new sheets and upload actual container sheets for closed-loop retraining.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                  <span className="px-2 py-0.5 rounded bg-white border border-emerald-300 text-emerald-900 font-bold">
                    Predicted (Dec 2+): {dec2.predictedCount}
                  </span>
                  {(dec2.frozenPendingCount ?? 0) > 0 && (
                    <span className="px-2 py-0.5 rounded bg-cyan-600 text-white font-bold">
                      ❄️ Frozen Pending: {dec2.frozenPendingCount}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded bg-white border border-indigo-300 text-indigo-900 font-bold">
                    Actual Matched: {dec2.matchedCount}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold">
                    Avg Success: {dec2.matchedCount ? `${dec2.avgSuccessRatePct}%` : 'Awaiting 1st Upload'}
                  </span>
                  {dec2.matchedCount > 0 && (
                    <span className="px-2 py-0.5 rounded bg-rose-600 text-white font-bold">
                      Failure: {dec2.avgFailureRatePct ?? Math.round((100 - dec2.avgSuccessRatePct) * 10) / 10}%
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(tuningBusy)}
                    onClick={() => triggerManualTune('match_tune')}
                    className="px-2.5 py-1 rounded bg-emerald-700 text-white font-bold hover:bg-emerald-800 disabled:opacity-50"
                  >
                    {tuningBusy === 'match_tune' ? 'Calculating & Tuning...' : 'Calculate Success & Tune'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(tuningBusy)}
                    onClick={() => triggerManualTune('full_tune')}
                    className="px-2.5 py-1 rounded bg-violet-700 text-white font-bold hover:bg-violet-800 disabled:opacity-50"
                  >
                    {tuningBusy === 'full_tune' ? 'Tuning All Params...' : 'Manual Tune All Params'}
                  </button>
                  {onOpenPredictorTab && (
                    <button
                      type="button"
                      onClick={onOpenPredictorTab}
                      className="px-2.5 py-0.5 rounded bg-slate-900 text-white font-bold hover:bg-slate-700"
                    >
                      Open Predictor →
                    </button>
                  )}
                </div>
              </div>
              {tuneResult && (
                <div
                  className={`rounded-lg border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                    tuneResult.success
                      ? 'bg-white border-emerald-300 text-emerald-950'
                      : 'bg-rose-50 border-rose-300 text-rose-900'
                  }`}
                >
                  <span className="font-semibold">{tuneResult.message}</span>
                  {tuneResult.improvementSummary && (
                    <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-bold">
                        Acc: {tuneResult.improvementSummary.beforeSelectionAccPct}% → {tuneResult.improvementSummary.afterSelectionAccPct}% (
                        {tuneResult.improvementSummary.selectionAccGainPct >= 0 ? '+' : ''}
                        {tuneResult.improvementSummary.selectionAccGainPct}%)
                      </span>
                      <span className="px-2 py-0.5 rounded bg-violet-100 text-violet-900 font-bold">
                        AUC: {tuneResult.improvementSummary.beforeRocAucPct}% → {tuneResult.improvementSummary.afterRocAucPct}% (
                        {tuneResult.improvementSummary.rocAucGainPct >= 0 ? '+' : ''}
                        {tuneResult.improvementSummary.rocAucGainPct}%)
                      </span>
                      <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 font-bold">
                        Matched: {tuneResult.improvementSummary.beforeMatchedCount} → {tuneResult.improvementSummary.afterMatchedCount} (Success{' '}
                        {tuneResult.improvementSummary.afterMatchedSuccessPct}%)
                      </span>
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold">
                        Live Rules Synced: +{tuneResult.liveNewsFetched ?? 0}
                      </span>
                    </div>
                  )}
                </div>
              )}
              <div className="h-56 bg-white rounded-lg border border-emerald-100 p-2">
                <Line
                  data={{
                    labels: useEvents ? events.map((e: any) => `${e.date} • ${e.label}`) : daily.map((d: any) => d.date),
                    datasets: [
                      {
                        label: 'Overall Success Rate (%)',
                        data: useEvents
                          ? events.map((e: any) => e.overallAccuracyPct)
                          : daily.map((d: any) => d.avgSuccessRatePct),
                        borderColor: 'rgba(16, 185, 129, 0.96)',
                        backgroundColor: 'rgba(16, 185, 129, 0.16)',
                        fill: true,
                        spanGaps: false,
                        pointRadius: 5,
                        tension: 0.25,
                      },
                      {
                        label: 'Failure Rate (%)',
                        data: useEvents
                          ? events.map((e: any) => e.failureRatePct ?? Math.round((100 - Number(e.overallAccuracyPct || 0)) * 10) / 10)
                          : daily.map((d: any) => d.avgFailureRatePct ?? null),
                        borderColor: 'rgba(225, 29, 72, 0.94)',
                        backgroundColor: 'rgba(225, 29, 72, 0.08)',
                        spanGaps: false,
                        pointRadius: 4,
                        tension: 0.25,
                      },
                      {
                        label: 'Receipt F1 Match (%)',
                        data: useEvents
                          ? events.map((e: any) => e.f1Pct)
                          : daily.map((d: any) => d.avgF1Pct),
                        borderColor: 'rgba(99, 102, 241, 0.94)',
                        spanGaps: false,
                        pointRadius: 4,
                        tension: 0.25,
                      },
                      {
                        label: 'CBM Fit Accuracy (%)',
                        data: useEvents
                          ? events.map((e: any) => e.cbmAccuracyPct)
                          : daily.map((d: any) => d.avgCbmAccuracyPct),
                        borderColor: 'rgba(245, 158, 11, 0.94)',
                        borderDash: [4, 3],
                        spanGaps: false,
                        pointRadius: 4,
                        tension: 0.25,
                      },
                      {
                        label: 'Validated CV Benchmark (%)',
                        data: (useEvents ? events : daily).map(() => lpAnalytics.summary?.selectionAccuracyPct || 0),
                        borderColor: 'rgba(148, 163, 184, 0.85)',
                        borderDash: [6, 4],
                        pointRadius: 0,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, max: 100, ticks: { callback: (v) => `${v}%` } } },
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                  }}
                />
              </div>
            </div>
          );
        })()}
      </div>

      {/* SECTION 6: ALL ADDITIONAL SCENARIOS (FIFO AGING, DENSITY PAIRING & CARGO CATEGORY RISK) */}
      <div
        ref={(el) => {
          sectionRefs.current['scenarios'] = el;
        }}
        className={`bg-white rounded-2xl border p-5 shadow-sm space-y-4 transition ${
          focusSection === 'scenarios' ? 'border-teal-500 ring-2 ring-teal-300' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <Layers className="w-4 h-4 text-teal-600" />
              <span>6. Warehouse, Load Plan &amp; Model Scenarios (FIFO Stock Aging, Density Mix &amp; Risk Categories)</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              Visualizes aging stock backlog, heavy-vs-light density pairing for 68m³/28t balance, and commodity clearance risk concentration.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {(
              [
                ['cbm', 'By CBM'],
                ['weightKg', 'By Weight (kg)'],
                ['cartons', 'By CTN'],
                ['entries', 'By Entries'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setScenarioMetric(k)}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${
                  scenarioMetric === k
                    ? 'bg-teal-600 text-white border-teal-600'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Warehouse FIFO Aging Backlog */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">Warehouse Balance FIFO Aging ({scenarioMetric})</h5>
            <div className="h-56">
              <Bar
                data={{
                  labels: [...AGING_LABELS],
                  datasets: [
                    {
                      label: `Waiting Backlog (${scenarioMetric})`,
                      data: AGING_LABELS.map((lbl) => Math.round((scenarioAgg.aging[lbl]?.[scenarioMetric] || 0) * 100) / 100),
                      backgroundColor: [
                        'rgba(16, 185, 129, 0.85)',
                        'rgba(59, 130, 246, 0.85)',
                        'rgba(245, 158, 11, 0.85)',
                        'rgba(249, 115, 22, 0.85)',
                        'rgba(225, 29, 72, 0.90)',
                      ],
                      borderRadius: 5,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: { y: { beginAtZero: true } },
                  plugins: { legend: { display: false } },
                }}
              />
            </div>
          </div>

          {/* Density Mix Scenario (Light vs Balanced vs Heavy) */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">Cargo Density Pairing Mix ({scenarioMetric})</h5>
            <div className="h-56">
              <Doughnut
                data={{
                  labels: scenarioAgg.densityEntries.map(([k]) => k),
                  datasets: [
                    {
                      data: scenarioAgg.densityEntries.map(([, v]) => Math.round((v?.[scenarioMetric] || 0) * 100) / 100),
                      backgroundColor: [
                        'rgba(14, 165, 233, 0.85)',
                        'rgba(16, 185, 129, 0.85)',
                        'rgba(245, 158, 11, 0.85)',
                        'rgba(139, 92, 246, 0.88)',
                      ],
                    },
                  ],
                }}
                options={pieOptions}
              />
            </div>
          </div>

          {/* Commodity Category Exposure */}
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">Top Commodity Categories &amp; Avg Risk</h5>
            <div className="h-56">
              <Bar
                data={{
                  labels: scenarioAgg.categoryEntries.slice(0, 7).map(([k]) => k),
                  datasets: [
                    {
                      label: scenarioMetric,
                      data: scenarioAgg.categoryEntries
                        .slice(0, 7)
                        .map(([, v]) => Math.round((v?.[scenarioMetric] || 0) * 100) / 100),
                      backgroundColor: 'rgba(99, 102, 241, 0.85)',
                      borderRadius: 4,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  indexAxis: 'y' as const,
                  scales: { x: { beginAtZero: true } },
                  plugins: { legend: { display: false } },
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* G. 15-Minute ML Training, 12 AM Daily Remarks Performance Sheet & Agent Failure Report */}
      {(() => {
        const perf = data?.mlAgentPerformanceAnalytics || {};
        const runs15m: any[] = perf.runs15Min || [];
        const runs12am: any[] = perf.routine12AmRuns || [];
        const providers: any[] = perf.aiProviderStats || [];
        const failedCalls: any[] = perf.failedCallsReport || [];
        const cov = perf.remarksCoverageSheet || {};
        const ok15m = runs15m.filter((r) => r.status === 'success').length;
        const fail15m = runs15m.filter((r) => r.status !== 'success').length;
        const ok15mPct = runs15m.length ? Math.round((ok15m / runs15m.length) * 1000) / 10 : 100;

        return (
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-black text-slate-900">
                  Nightly ML Training Health (10 PM–8 AM / 30m), Sunday Customs Sync &amp; Agent Report
                </h4>
                <p className="text-[11px] text-slate-500">
                  Tracks overnight 30-min ML drift/training runs (10:00 PM – 08:00 AM IST), weekly Sunday warehouse customs rules sync, AI model failover rates, and failure error logs.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                <span className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-900 font-bold">
                  AI Cached Commodities: {cov.aiCachedCommodities ?? 0}
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold">
                  WH Daily Updated: {cov.whAiUpdated ?? 0}/{cov.whTotal ?? 0} (Pending {cov.whPending ?? 0})
                </span>
                <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-900 font-bold">
                  Shipments (Loading Date): {cov.shAiUpdated ?? 0}/{cov.shTotal ?? 0} (Pending {cov.shPending ?? 0})
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-800 text-white font-bold">
                  15m ML Uptime: {ok15mPct}% ({ok15m} OK / {fail15m} Failed)
                </span>
                <span className={`px-2 py-0.5 rounded font-bold ${failedCalls.length > 0 ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'}`}>
                  Total Failed Calls: {failedCalls.length}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Chart 1: 15-Minute ML Training Intervals */}
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-2">
                <h5 className="text-xs font-black text-slate-800">
                  15-Min ML Training Runs — Accuracy (%) &amp; Execution Latency (ms)
                </h5>
                <div className="h-56 bg-white rounded-lg border border-slate-100 p-2">
                  {runs15m.length > 0 ? (
                    <Line
                      data={{
                        labels: runs15m.map((r) => r.label || r.timestamp.slice(11, 16)),
                        datasets: [
                          {
                            label: 'Selection Accuracy (%)',
                            data: runs15m.map((r) => r.accuracyPct),
                            borderColor: 'rgba(16, 185, 129, 0.95)',
                            backgroundColor: 'rgba(16, 185, 129, 0.14)',
                            fill: true,
                            tension: 0.25,
                            pointRadius: 4,
                          },
                          {
                            label: 'ROC-AUC (%)',
                            data: runs15m.map((r) => r.rocAucPct),
                            borderColor: 'rgba(99, 102, 241, 0.95)',
                            borderDash: [4, 3],
                            tension: 0.25,
                            pointRadius: 3,
                          },
                        ],
                      }}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        scales: { y: { min: 40, max: 100 } },
                      }}
                    />
                  ) : (
                    <div className="h-full flex items-center justify-center text-xs text-slate-400">
                      Awaiting next scheduled 15-min ML cron execution log (call /api/cron/ml-retrain to populate immediately).
                    </div>
                  )}
                </div>
              </div>

              {/* Chart 2: AI Provider Failover Performance (Success vs Errors) */}
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-2">
                <h5 className="text-xs font-black text-slate-800">
                  Multi-AI &amp; Agent Provider Performance (Succeeded vs Failed Calls)
                </h5>
                <div className="h-56 bg-white rounded-lg border border-slate-100 p-2">
                  {providers.length > 0 ? (
                    <Bar
                      data={{
                        labels: providers.map((p) => `${p.apiName}:${String(p.model).slice(0, 18)}`),
                        datasets: [
                          {
                            label: 'Success Calls',
                            data: providers.map((p) => p.success),
                            backgroundColor: 'rgba(16, 185, 129, 0.85)',
                            borderRadius: 4,
                          },
                          {
                            label: 'Failed / Rate-Limited (Auto Failover)',
                            data: providers.map((p) => p.error),
                            backgroundColor: 'rgba(225, 29, 72, 0.85)',
                            borderRadius: 4,
                          },
                        ],
                      }}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } },
                      }}
                    />
                  ) : (
                    <div className="h-full flex items-center justify-center text-xs text-slate-400">
                      No AI failover telemetry logged yet.
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 12 AM Daily Remarks Performance Sheet (Kitna Hua, Kitna Nahi Hua) */}
            <div className="space-y-1.5">
              <h5 className="text-xs font-black text-slate-800">
                12:00 AM Daily Remarks Routine &amp; Sync Performance Sheet (Updated vs Pending / Failed)
              </h5>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead className="bg-slate-100 text-slate-700 font-bold">
                    <tr>
                      <th className="py-2 px-2.5 border-b">Timestamp</th>
                      <th className="py-2 px-2.5 border-b">Job / Action</th>
                      <th className="py-2 px-2.5 border-b">Status</th>
                      <th className="py-2 px-2.5 border-b text-right">Processed</th>
                      <th className="py-2 px-2.5 border-b text-right">Updated (Done)</th>
                      <th className="py-2 px-2.5 border-b text-right">Skipped (Loaded Once)</th>
                      <th className="py-2 px-2.5 border-b text-right">Pending / Failed</th>
                      <th className="py-2 px-2.5 border-b text-right">New AI Commodities</th>
                      <th className="py-2 px-2.5 border-b text-right">Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {runs12am.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="py-4 text-center text-slate-400">
                          No 12 AM daily routine or remarks sync runs logged yet.
                        </td>
                      </tr>
                    ) : (
                      runs12am.slice(0, 12).map((r, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="py-1.5 px-2.5 font-mono text-slate-600">{r.timestamp.replace('T', ' ').slice(0, 19)}</td>
                          <td className="py-1.5 px-2.5 font-semibold text-slate-800">{r.action || r.apiName}</td>
                          <td className="py-1.5 px-2.5">
                            <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${r.status === 'success' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
                              {r.status.toUpperCase()}
                            </span>
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono">{r.processedTotal}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold text-emerald-700">{r.updatedTotal}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-blue-700">{r.skippedAlreadyEvaluated}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold text-rose-700">{r.pendingOrFailedCount}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-indigo-700">{r.aiVerifiedNewCount}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-slate-500">{r.durationMs}ms</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Failed AI API & ML Training Calls Report */}
            <div className="space-y-1.5">
              <h5 className="text-xs font-black text-rose-900">
                Agent &amp; ML Training Failure Report (Exact Failed API / Training Calls)
              </h5>
              {failedCalls.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                  Zero failed AI API or ML training calls recorded in recent runs.
                </div>
              ) : (
                <div className="overflow-x-auto border border-rose-200 rounded-xl bg-rose-50/30">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead className="bg-rose-100/80 text-rose-900 font-bold">
                      <tr>
                        <th className="py-2 px-2.5 border-b border-rose-200">Timestamp</th>
                        <th className="py-2 px-2.5 border-b border-rose-200">Agent / API</th>
                        <th className="py-2 px-2.5 border-b border-rose-200">Model</th>
                        <th className="py-2 px-2.5 border-b border-rose-200">Action</th>
                        <th className="py-2 px-2.5 border-b border-rose-200">Error / Failure Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rose-100">
                      {failedCalls.slice(0, 15).map((f, idx) => (
                        <tr key={idx} className="hover:bg-rose-50/70">
                          <td className="py-1.5 px-2.5 font-mono text-slate-600 whitespace-nowrap">{f.timestamp.replace('T', ' ').slice(0, 19)}</td>
                          <td className="py-1.5 px-2.5 font-bold text-rose-900">{f.apiName}</td>
                          <td className="py-1.5 px-2.5 font-mono text-slate-700">{f.model}</td>
                          <td className="py-1.5 px-2.5 text-slate-700">{f.action}</td>
                          <td className="py-1.5 px-2.5 text-rose-800 font-medium">{f.errorMessage}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
