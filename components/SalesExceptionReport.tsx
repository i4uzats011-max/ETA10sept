'use client';

import React, { useState, useEffect, useMemo } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  RefreshCw,
  Download,
  Search,
  Filter,
  CheckCircle2,
  Boxes,
  Maximize2,
  Scale,
  Layers,
  ArrowUpDown,
  TrendingUp,
  TrendingDown,
  Info,
  Calendar,
  Warehouse,
  Ship,
  Sparkles,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Edit3,
  Save,
  X,
  ShieldAlert,
  Check,
  Brain,
  Trophy,
  Package,
  Eye,
  Flame,
  Cpu,
} from 'lucide-react';

interface SalesExceptionReportProps {
  currentUser?: {
    username: string;
    role: string;
    name?: string;
  } | null;
}

export default function SalesExceptionReport({ currentUser }: SalesExceptionReportProps) {
  // Top-level two-part mode:
  // 'STANDARD' = Existing formula (b = r - l) optimized + click breakdown
  // 'ML' = Machine Learning UI (Container-wise + Customer Marka Leaderboard + Record-level Trace, Sunday tuned)
  const [activeTab, setActiveTab] = useState<'STANDARD' | 'ML'>('STANDARD');
  const [mlSubView, setMlSubView] = useState<'ALL' | 'CONTAINERS' | 'MARKAS' | 'RECORDS'>('ALL');
  const [expandedMlContainer, setExpandedMlContainer] = useState<string | null>(null);
  const [mlFilterTrace, setMlFilterTrace] = useState<string>('ALL');

  // Filters & State (supports selecting ONE OR MORE parameters simultaneously)
  const [selectedContainer, setSelectedContainer] = useState('ALL');
  const [selectedWarehouse, setSelectedWarehouse] = useState('ALL');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');

  const toggleCategory = (cat: string) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  // Data State
  const [loading, setLoading] = useState(true);
  const [reportData, setReportData] = useState<{
    summary: any;
    mlSummary?: any;
    mlModelMeta?: any;
    containerSummaries: any[];
    items: any[];
    mlItems?: any[];
    markaRankings?: any[];
    containerMlRankings?: any[];
    availableContainers: any[];
    availableWarehouses: string[];
  }>({
    summary: {
      totalContainers: 0,
      containersWithMismatches: 0,
      totalMismatches: 0,
      filteredMismatches: 0,
      totalMatched: 0,
      overallLoadedCartons: 0,
      overallReceivedCartons: 0,
      netCartonDiff: 0,
      overallLoadedCbm: 0,
      overallReceivedCbm: 0,
      netCbmDiff: 0,
      overallLoadedWeight: 0,
      overallReceivedWeight: 0,
      netWeightDiff: 0,
      excessCartons: 0,
      shortageCartons: 0,
      excessCbm: 0,
      shortageCbm: 0,
      excessWeight: 0,
      shortageWeight: 0,
      categoryCounts: {},
    },
    mlSummary: {
      totalMlFlagged: 0,
      mlInjectedOnlyCount: 0,
      overclaimSuspectCount: 0,
      criticalPriorityCount: 0,
      highRiskMarkasCount: 0,
      flaggedMarkasTotal: 0,
    },
    mlModelMeta: {
      version: 'ml-exc-v1.0',
      trainedAt: null,
      trainedSource: 'sunday_weekly_cron',
      sampleCount: 0,
      tuneSchedule: 'Weekly (Every Sunday IST)',
    },
    containerSummaries: [],
    items: [],
    mlItems: [],
    markaRankings: [],
    containerMlRankings: [],
    availableContainers: [],
    availableWarehouses: [],
  });

  const [expandedContainerSummary, setExpandedContainerSummary] = useState(true);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Container-wise Loading & Warehouse Balance Breakdown Modal
  const [breakdownItem, setBreakdownItem] = useState<any | null>(null);

  const isSalesHeadOrDev = currentUser?.role === 'sales_head' || currentUser?.role === 'developer';

  // Correction Modal State (Sales Head only)
  const [correctModalItem, setCorrectModalItem] = useState<any | null>(null);
  const [alterTarget, setAlterTarget] = useState<'WAREHOUSE' | 'LOADING_PLAN'>('WAREHOUSE');
  const [editCtn, setEditCtn] = useState<number | string>(0);
  const [editCbm, setEditCbm] = useState<number | string>(0);
  const [editWeight, setEditWeight] = useState<number | string>(0);
  const [editNotes, setEditNotes] = useState<string>('');
  const [savingCorrection, setSavingCorrection] = useState<boolean>(false);
  const [correctionError, setCorrectionError] = useState<string | null>(null);
  const [correctionSuccessMsg, setCorrectionSuccessMsg] = useState<string | null>(null);

  const openCorrectionModal = (item: any, defaultTarget: 'WAREHOUSE' | 'LOADING_PLAN' = 'WAREHOUSE', useMlSuggested = false) => {
    setCorrectModalItem(item);
    setAlterTarget(defaultTarget);
    if (useMlSuggested && defaultTarget === 'WAREHOUSE' && item.mlInsight?.mlSuggestedWh) {
      setEditCtn(item.mlInsight.mlSuggestedWh.ctn);
      setEditCbm(item.mlInsight.mlSuggestedWh.cbm);
      setEditWeight(item.mlInsight.mlSuggestedWh.weight);
      setEditNotes(`ML Audit Suggestion applied (${item.mlInsight.mlTraceType})`);
    } else if (defaultTarget === 'WAREHOUSE') {
      setEditCtn(item.receivedCartons);
      setEditCbm(item.receivedCbm);
      setEditWeight(item.receivedWeight);
      setEditNotes('');
    } else {
      setEditCtn(item.loadedCartons);
      setEditCbm(item.loadedCbm);
      setEditWeight(item.loadedWeight);
      setEditNotes('');
    }
    setCorrectionError(null);
    setCorrectionSuccessMsg(null);
  };

  const handleTargetChange = (newTarget: 'WAREHOUSE' | 'LOADING_PLAN') => {
    setAlterTarget(newTarget);
    if (!correctModalItem) return;
    if (newTarget === 'WAREHOUSE') {
      setEditCtn(correctModalItem.receivedCartons);
      setEditCbm(correctModalItem.receivedCbm);
      setEditWeight(correctModalItem.receivedWeight);
    } else {
      setEditCtn(correctModalItem.loadedCartons);
      setEditCbm(correctModalItem.loadedCbm);
      setEditWeight(correctModalItem.loadedWeight);
    }
    setCorrectionError(null);
  };

  // Form zero-exception validation according to user rules (all 6 permutations):
  // Valid: All 3 zero (0,0,0) OR All 3 non-zero (>0,>0,>0)
  // Exception: Any 1 or 2 parameters are zero while the remaining 1 or 2 are non-zero
  const parsedFormCtn = Math.max(0, parseInt(String(editCtn || 0), 10) || 0);
  const parsedFormCbm = Math.max(0, parseFloat(String(editCbm || 0)) || 0);
  const parsedFormWeight = Math.max(0, parseFloat(String(editWeight || 0)) || 0);
  const isFormCtnZ = parsedFormCtn <= 0;
  const isFormCbmZ = parsedFormCbm <= 0.0001;
  const isFormWtZ = parsedFormWeight <= 0.001;
  const formZeroCount = (isFormCtnZ ? 1 : 0) + (isFormCbmZ ? 1 : 0) + (isFormWtZ ? 1 : 0);
  const hasFormZeroException = formZeroCount === 1 || formZeroCount === 2;

  const handleSaveCorrection = async () => {
    if (!correctModalItem) return;
    if (hasFormZeroException) {
      setCorrectionError('Exception rule violation: Any mix of zero and non-zero values across CTN, CBM, and Weight is an exception. Enter all 3 values or all 0.');
      return;
    }

    setSavingCorrection(true);
    setCorrectionError(null);
    setCorrectionSuccessMsg(null);

    try {
      const res = await fetch('/api/sales/exception-report/correct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: alterTarget,
          receipt: correctModalItem.receipt,
          container: correctModalItem.primaryContainer || correctModalItem.container,
          warehouse: correctModalItem.warehouse,
          quantity: parsedFormCtn,
          cbm: parsedFormCbm,
          weight: parsedFormWeight,
          notes: editNotes.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update entry');
      }

      setCorrectionSuccessMsg(data.message || 'Entry successfully updated!');
      setTimeout(() => {
        setCorrectModalItem(null);
        fetchReport();
      }, 1000);
    } catch (err: any) {
      setCorrectionError(err.message || 'Failed to update entry');
    } finally {
      setSavingCorrection(false);
    }
  };

  // Fetch Report Data from API (only re-fetches on Container / Warehouse change for instant UX)
  const fetchReport = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedContainer !== 'ALL') params.set('container', selectedContainer);
      if (selectedWarehouse !== 'ALL') params.set('warehouse', selectedWarehouse);

      const res = await fetch(`/api/sales/exception-report?${params.toString()}`);
      if (!res.ok) throw new Error('Failed to fetch exception report');
      const data = await res.json();
      if (data.success) {
        setReportData(data);
      }
    } catch (err) {
      console.error('Error fetching exception report:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchReport();
  }, [selectedContainer, selectedWarehouse]);

  // Safe string search matcher (handles numeric fields without crashing)
  const matchesSafeQuery = (i: any, q: string) => {
    if (!q) return true;
    return (
      String(i.receipt ?? '').toLowerCase().includes(q) ||
      String(i.container ?? '').toLowerCase().includes(q) ||
      String(i.containerNumber ?? '').toLowerCase().includes(q) ||
      String(i.warehouse ?? '').toLowerCase().includes(q) ||
      String(i.shippingLine ?? '').toLowerCase().includes(q) ||
      String(i.party ?? '').toLowerCase().includes(q) ||
      String(i.mainMarka ?? '').toLowerCase().includes(q) ||
      String(i.subMarka ?? '').toLowerCase().includes(q) ||
      String(i.commodity ?? '').toLowerCase().includes(q) ||
      String(i.salesPerson ?? '').toLowerCase().includes(q) ||
      String(i.categoryLabel ?? '').toLowerCase().includes(q)
    );
  };

  // Instant in-memory filtering for Category pills and Search query (0ms latency)
  const displayItems = useMemo(() => {
    let items = reportData.items || [];

    if (selectedCategories.length > 0) {
      const selectedSet = new Set(selectedCategories);
      items = items.filter(
        (i: any) => selectedSet.has(i.categoryGroup) || selectedSet.has(i.category)
      );
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      items = items.filter((i: any) => matchesSafeQuery(i, q));
    }

    return items;
  }, [reportData.items, selectedCategories, searchQuery]);

  // Filtered ML Intelligence Feed & Customer Marka Leaderboard
  const displayMlItems = useMemo(() => {
    let items = reportData.mlItems || [];
    if (mlFilterTrace !== 'ALL') {
      items = items.filter((i: any) => i.mlInsight?.mlTraceType === mlFilterTrace);
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      items = items.filter((i: any) => matchesSafeQuery(i, q));
    }
    return items;
  }, [reportData.mlItems, mlFilterTrace, searchQuery]);

  const displayMarkaRankings = useMemo(() => {
    let list = reportData.markaRankings || [];
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (m: any) =>
          String(m.marka ?? '').toLowerCase().includes(q) ||
          (Array.isArray(m.subMarkas) && m.subMarkas.some((sm: string) => String(sm).toLowerCase().includes(q))) ||
          (Array.isArray(m.partyNames) && m.partyNames.some((p: string) => String(p).toLowerCase().includes(q))) ||
          (Array.isArray(m.sampleReceipts) && m.sampleReceipts.some((sr: any) => String(sr.receipt ?? '').toLowerCase().includes(q)))
      );
    }
    return list;
  }, [reportData.markaRankings, searchQuery]);

  const displayContainerMlRankings = useMemo(() => {
    let list = reportData.containerMlRankings || [];
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (c: any) =>
          String(c.container ?? '').toLowerCase().includes(q) ||
          String(c.containerNumber ?? '').toLowerCase().includes(q) ||
          String(c.warehouse ?? '').toLowerCase().includes(q) ||
          (Array.isArray(c.markasAffected) && c.markasAffected.some((mk: string) => String(mk).toLowerCase().includes(q))) ||
          (Array.isArray(c.anomalies) && c.anomalies.some((a: any) => String(a.receipt ?? '').toLowerCase().includes(q)))
      );
    }
    return list;
  }, [reportData.containerMlRankings, searchQuery]);

  const summary = reportData.summary || {};
  const mlSummary = reportData.mlSummary || {};
  const mlModelMeta = reportData.mlModelMeta || {};

  // Export to Excel Handler
  const handleExportExcel = () => {
    const activeRows = activeTab === 'ML' ? displayMlItems : displayItems;
    if (activeRows.length === 0) {
      alert('No data available to export in current view.');
      return;
    }

    setExportingExcel(true);
    try {
      const exportRows = activeRows.map((item, idx) => ({
        'S.No': idx + 1,
        'Container': item.container,
        'Actual Container No': item.containerNumber || '—',
        'Carrier / Shipping Line': item.shippingLine,
        'Loading Date': item.loadingDate || '—',
        'Receipt No': item.receipt,
        'Party Name': item.party || '—',
        'Main Marka': item.mainMarka || '—',
        'Sub Marka': item.subMarka || '—',
        'Warehouse': item.warehouse,
        'Commodity': item.commodity,
        // Discrepancy: received - loaded - remaining
        'r-ctn (Receive CTN)': item.rCtn ?? item.receivedCartons,
        'ctn (Load CTN)': item.lCtn ?? item.loadedCartons,
        'Remaining CTN': item.whRemaining?.qty ?? 0,
        'CTN Discrepancy': item.bCtn ?? item.cartonDiff,
        'r-cbm (Receive CBM)': item.rCbm ?? item.receivedCbm,
        'lcbm (Load CBM)': item.lCbm ?? item.loadedCbm,
        'Remaining CBM': item.whRemaining?.cbm ?? 0,
        'CBM Discrepancy': item.bCbm ?? item.cbmDiff,
        'r-weight (Receive Weight)': item.rWeight ?? item.receivedWeight,
        'weight (Load Weight)': item.lWeight ?? item.loadedWeight,
        'Remaining Weight': item.whRemaining?.weight ?? 0,
        'Weight Discrepancy': item.bWeight ?? item.weightDiff,
        'ML Priority': item.mlInsight?.mlPriority || '—',
        'ML Score': item.mlInsight?.mlSeverityScore || 0,
        'ML Diagnosis': item.mlInsight?.mlProbableCause || '—',
        // Category
        'Exception Filter Rule': item.categoryLabel,
        'Exception Category Key': item.category,
        'Summary': item.summary,
        'Sales Rate': item.salesRate || '—',
        'Sales Remarks': item.salesRemarks || '—',
      }));

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(exportRows);

      // Auto width calculation
      const colWidths = [
        { wch: 6 },  // S.No
        { wch: 18 }, // Container
        { wch: 18 }, // Actual Container No
        { wch: 12 }, // Shipping Line
        { wch: 14 }, // Loading Date
        { wch: 15 }, // Receipt No
        { wch: 20 }, // Party Name
        { wch: 14 }, // Main Marka
        { wch: 12 }, // Sub Marka
        { wch: 15 }, // Warehouse
        { wch: 22 }, // Commodity
        { wch: 14 }, // r-ctn
        { wch: 12 }, // ctn
        { wch: 14 }, // b ctn
        { wch: 14 }, // r-cbm
        { wch: 12 }, // lcbm
        { wch: 14 }, // b cbm
        { wch: 14 }, // r-weight
        { wch: 12 }, // weight
        { wch: 14 }, // b weight
        { wch: 14 }, // WH rem ctn
        { wch: 14 }, // WH rem cbm
        { wch: 14 }, // WH rem wt
        { wch: 12 }, // ML Priority
        { wch: 10 }, // ML Score
        { wch: 45 }, // ML Diagnosis
        { wch: 30 }, // Exception Filter Rule
        { wch: 24 }, // Exception Category Key
        { wch: 40 }, // Summary
      ];
      ws['!cols'] = colWidths;

      XLSX.utils.book_append_sheet(wb, ws, activeTab === 'ML' ? 'ML Exception Audit' : 'Exception Report');

      if (activeTab === 'ML' && displayMarkaRankings.length > 0) {
        const markaRows = displayMarkaRankings.map((m: any, idx: number) => ({
          'Rank': idx + 1,
          'Customer Marka': m.marka,
          'Risk Tier': m.riskTier,
          'Risk Score': m.riskScore,
          'Exception Receipts': m.exceptionCount,
          'Total Receipts': m.totalReceipts,
          'Anomaly Rate %': m.anomalyRatePct,
          'Over-Claim Suspects': m.overclaimCount,
          'Zero Exceptions': m.zeroExceptionCount,
          'CTN Gap': m.totalCtnGap,
          'CBM Gap': m.totalCbmGap,
          'Weight Gap (kg)': m.totalWtGap,
          'Sub-Markas': (m.subMarkas || []).join(', '),
          'Party Names': (m.partyNames || []).join(', '),
        }));
        const wsMarka = XLSX.utils.json_to_sheet(markaRows);
        XLSX.utils.book_append_sheet(wb, wsMarka, 'Marka Anomaly Ranking');
      }

      const filename = `SalesHead_${activeTab === 'ML' ? 'ML_Exception_Audit' : 'Exception_Report'}_${selectedContainer}_${new Date().toISOString().split('T')[0]}.xlsx`;
      XLSX.writeFile(wb, filename);
    } catch (err) {
      console.error('Error exporting excel:', err);
      alert('Error downloading Excel file.');
    } finally {
      setExportingExcel(false);
    }
  };

  // Helper for the received - loaded - remaining discrepancy badge
  const renderBalanceBadge = (label: string, balance: number, unit: string, decimals: number = 0) => {
    const isZero = Math.abs(balance) < 0.001;
    if (isZero) {
      return (
        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
          {label}: 0 {unit}
        </span>
      );
    }
    const formatted = decimals > 0 ? (balance > 0 ? `${balance.toFixed(decimals)}` : balance.toFixed(decimals)) : `${balance}`;
    return (
      <span className={`inline-flex items-center space-x-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold border ${
        balance > 0
          ? 'bg-amber-100 text-amber-900 border-amber-300'
          : 'bg-purple-100 text-purple-900 border-purple-300'
      }`}>
        <span>{label}: {balance > 0 ? `+${formatted}` : formatted} {unit}</span>
      </span>
    );
  };

  // Category Color Badge Helper
  const renderCategoryBadge = (group: string, label: string) => {
    let colorClasses = 'bg-slate-100 text-slate-800 border-slate-300';
    if (group.includes('Zero') || label.includes('Zero')) {
      colorClasses = 'bg-amber-100 text-amber-950 border-amber-400 font-bold';
    } else if (group.includes('Carton Matched') || group.includes('Carton & Weight Matched') || group.includes('Carton & CBM Matched')) {
      colorClasses = 'bg-indigo-50 text-indigo-800 border-indigo-200';
    } else if (group.includes('CBM Matched') || group.includes('CBM & Weight Matched')) {
      colorClasses = 'bg-purple-50 text-purple-800 border-purple-200';
    } else if (group.includes('Weight Matched')) {
      colorClasses = 'bg-teal-50 text-teal-800 border-teal-200';
    } else if (group.includes('Multi-Metric')) {
      colorClasses = 'bg-rose-50 text-rose-800 border-rose-200';
    } else if (group.includes('Excess')) {
      colorClasses = 'bg-amber-50 text-amber-800 border-amber-200';
    } else if (group.includes('Shortage')) {
      colorClasses = 'bg-red-50 text-red-800 border-red-200';
    }

    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${colorClasses}`}>
        <AlertTriangle className="w-3 h-3 mr-1 shrink-0 opacity-80" />
        <span className="truncate max-w-[280px]" title={label}>{label}</span>
      </span>
    );
  };

  // Categories count map from summary
  const categoryCounts = summary.categoryCounts || {};

  return (
    <div className="space-y-4 text-slate-800">
      {/* ─── 1. TOP HEADER BANNER ─── */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white rounded-2xl p-5 shadow-lg border border-slate-700">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center space-x-2">
              <div className="p-2 bg-amber-500/20 border border-amber-500/40 rounded-xl">
                <AlertTriangle className="w-6 h-6 text-amber-400" />
              </div>
              <div>
                <h1 className="text-lg md:text-xl font-black tracking-tight text-white flex items-center space-x-2">
                  <span>Sales Head Exception Report</span>
                  <span className="text-xs px-2 py-0.5 bg-amber-500/20 text-amber-300 border border-amber-400/30 rounded-full font-mono font-normal">
                    Mismatch Tab
                  </span>
                </h1>
                <p className="text-xs text-slate-300">
                  Compares <strong className="text-white">Warehouse Received Stock</strong> minus <strong className="text-white">Container Loaded Stock</strong> to flag entries where one or two balance metrics drop to zero while others remain.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={fetchReport}
              disabled={loading}
              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-xl text-xs font-semibold text-white transition flex items-center space-x-1.5 shadow-xs disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              onClick={handleExportExcel}
              disabled={exportingExcel || (activeTab === 'ML' ? displayMlItems.length === 0 : displayItems.length === 0)}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shadow-md disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingExcel ? 'Exporting...' : 'Download Excel (.xlsx)'}</span>
            </button>
          </div>
        </div>

        {/* ─── 1B. TWO-PART REPORT MODE SWITCHER (EXISTING FORMULA VS ML INTELLIGENCE) ─── */}
        <div className="mt-4 pt-3 border-t border-slate-700/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="inline-flex p-1 bg-slate-950/70 border border-slate-700 rounded-xl gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('STANDARD')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition flex items-center space-x-2 ${
                activeTab === 'STANDARD'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>1. Standard Exception Report</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${activeTab === 'STANDARD' ? 'bg-slate-950/20 text-slate-950' : 'bg-slate-800 text-amber-300'}`}>
                {summary.totalMismatches || 0}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ML')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition flex items-center space-x-2 ${
                activeTab === 'ML'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
              }`}
            >
              <Brain className="w-3.5 h-3.5" />
              <span>2. ML Anomaly &amp; Marka Audit</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${activeTab === 'ML' ? 'bg-white/25 text-white' : 'bg-indigo-950 text-indigo-300'}`}>
                {mlSummary.totalMlFlagged || 0}
              </span>
            </button>
          </div>

          <div className="flex items-center space-x-2 text-[11px] text-slate-300 bg-slate-800/70 border border-slate-700 rounded-xl px-3 py-1.5">
            <Cpu className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              <strong className="text-emerald-300">{mlModelMeta.version || 'ml-exc-v2.1'}</strong>
              {' '}• <strong className="text-white">{mlModelMeta.cumulativeIterations || mlModelMeta.iterationsCompleted || 20} CV Runs</strong>
              {mlModelMeta.learningCurveImprovementPct ? ` • +${mlModelMeta.learningCurveImprovementPct}% Learning Curve` : ''}
              {mlModelMeta.overfitGapPct !== undefined ? ` • Overfit ${mlModelMeta.overfitGapPct}%` : ''}
              {' '}• <strong className="text-amber-300">Sunday IST Auto-Tune</strong>
            </span>
          </div>
        </div>

        {/* ─── 2. KPI METRIC SUMMARY CARDS ─── */}
        {activeTab === 'STANDARD' ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-700/80">
          {/* Card 1: Total Mismatches */}
          <div className="bg-slate-800/80 border border-slate-700 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Total Mismatched Receipts</span>
              <AlertTriangle className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-xl font-black text-amber-400">
              {summary.totalMismatches || 0}
              <span className="text-[11px] font-normal text-slate-400 ml-1.5">
                ({summary.totalMatched || 0} matched excluded)
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1 flex items-center space-x-2">
              <span className="text-amber-300">Containers: {summary.containersWithMismatches || 0}</span>
              <span>/ Total: {summary.totalContainers || 0}</span>
            </div>
          </div>

          {/* Card 2: Balance CTN */}
          <div className="bg-slate-800/80 border border-slate-700 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Balance Cartons (b ctn)</span>
              <Boxes className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="text-xl font-black">
              {summary.netCartonDiff > 0 ? (
                <span className="text-amber-400">b ctn: {summary.netCartonDiff}</span>
              ) : summary.netCartonDiff < 0 ? (
                <span className="text-rose-400">b ctn: {summary.netCartonDiff}</span>
              ) : (
                <span className="text-emerald-400">b ctn: 0</span>
              )}
            </div>
            <div className="text-[11px] text-slate-400 mt-1 flex justify-between">
              <span className="text-emerald-300 font-mono" title="Received Cartons in Warehouse">r-ctn: {summary.overallReceivedCartons || 0}</span>
              <span className="text-indigo-300 font-mono" title="Loaded Cartons in Container">ctn: {summary.overallLoadedCartons || 0}</span>
            </div>
          </div>

          {/* Card 3: Balance CBM */}
          <div className="bg-slate-800/80 border border-slate-700 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Balance CBM (b cbm)</span>
              <Maximize2 className="w-4 h-4 text-purple-400" />
            </div>
            <div className="text-xl font-black">
              {summary.netCbmDiff > 0 ? (
                <span className="text-amber-400">b cbm: {summary.netCbmDiff}</span>
              ) : summary.netCbmDiff < 0 ? (
                <span className="text-rose-400">b cbm: {summary.netCbmDiff}</span>
              ) : (
                <span className="text-emerald-400">b cbm: 0</span>
              )}
            </div>
            <div className="text-[11px] text-slate-400 mt-1 flex justify-between">
              <span className="text-emerald-300 font-mono" title="Received CBM in Warehouse">r-cbm: {Number((summary.overallReceivedCbm || 0).toFixed(2))}</span>
              <span className="text-purple-300 font-mono" title="Loaded CBM in Container">lcbm: {Number((summary.overallLoadedCbm || 0).toFixed(2))}</span>
            </div>
          </div>

          {/* Card 4: Balance Weight */}
          <div className="bg-slate-800/80 border border-slate-700 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Balance Weight (b weight)</span>
              <Scale className="w-4 h-4 text-teal-400" />
            </div>
            <div className="text-xl font-black">
              {summary.netWeightDiff > 0 ? (
                <span className="text-amber-400">b weight: {summary.netWeightDiff}</span>
              ) : summary.netWeightDiff < 0 ? (
                <span className="text-rose-400">b weight: {summary.netWeightDiff}</span>
              ) : (
                <span className="text-emerald-400">b weight: 0</span>
              )}
            </div>
            <div className="text-[11px] text-slate-400 mt-1 flex justify-between">
              <span className="text-emerald-300 font-mono" title="Received Weight in Warehouse">r-weight: {Number((summary.overallReceivedWeight || 0).toFixed(1))}</span>
              <span className="text-teal-300 font-mono" title="Loaded Weight in Container">weight: {Number((summary.overallLoadedWeight || 0).toFixed(1))}</span>
            </div>
          </div>
        </div>
        ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-700/80">
          <div className="bg-slate-800/80 border border-indigo-500/40 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>Total ML Audited Signals</span>
              <Brain className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="text-xl font-black text-indigo-300">
              {mlSummary.totalMlFlagged || 0}
              <span className="text-[11px] font-normal text-slate-400 ml-1.5">
                (+{mlSummary.mlInjectedOnlyCount || 0} ML injected)
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              Standard Zero + ML Claim Anomalies
            </div>
          </div>

          <div className="bg-slate-800/80 border border-rose-500/40 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>Customer Over-Claim Alerts</span>
              <Flame className="w-4 h-4 text-rose-400" />
            </div>
            <div className="text-xl font-black text-rose-400">
              {mlSummary.overclaimSuspectCount || 0}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              Claimed vs Loaded + WH Stock &gt;25%
            </div>
          </div>

          <div className="bg-slate-800/80 border border-amber-500/40 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>High-Risk Markas Flagged</span>
              <Trophy className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-xl font-black text-amber-400">
              {mlSummary.highRiskMarkasCount || 0}
              <span className="text-[11px] font-normal text-slate-400 ml-1.5">
                / {mlSummary.flaggedMarkasTotal || 0} markas
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              Customer identified by Marka
            </div>
          </div>

          <div className="bg-slate-800/80 border border-emerald-500/40 rounded-xl p-3">
            <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
              <span>CRITICAL ML Priority</span>
              <ShieldAlert className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-xl font-black text-emerald-400">
              {mlSummary.criticalPriorityCount || 0}
            </div>
            <div className="text-[11px] text-slate-400 mt-1 font-mono">
              Baseline: {Math.round(mlModelMeta.globalMedianKgPerCbm || 280)} kg/m³
            </div>
          </div>
        </div>
        )}
      </div>

      {/* ─── 2B. METRIC DEFINITIONS & HOW BALANCE EXCEPTION WORKS (STANDARD TAB) ─── */}
      {activeTab === 'STANDARD' && (
      <>
      <div className="bg-gradient-to-r from-indigo-50/90 via-white to-slate-50 p-4 rounded-2xl border border-indigo-200/80 shadow-xs space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
          <div className="flex items-center space-x-2 text-xs font-extrabold text-indigo-950">
            <Info className="w-4 h-4 text-indigo-600 shrink-0" />
            <span>Definitions &amp; Exception Logic (Receive minus Load = Balance)</span>
          </div>
          <span className="text-[11px] text-slate-600">
            An entry is flagged as an exception when 1 or 2 balance values become zero while another balance value still remains.
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]">
          <div className="bg-white rounded-xl p-2.5 border border-indigo-100 space-y-1">
            <div className="font-bold text-indigo-900 flex items-center space-x-1.5">
              <Boxes className="w-3.5 h-3.5 text-indigo-600" />
              <span>Cartons (CTN): Received minus Loaded = Balance</span>
            </div>
            <div className="text-slate-600 leading-relaxed">
              <strong className="text-slate-900 font-mono">r-ctn</strong> = Received in Warehouse &nbsp;•&nbsp;{' '}
              <strong className="text-indigo-700 font-mono">ctn</strong> = Loaded in Container &nbsp;•&nbsp;{' '}
              <strong className="text-amber-800 font-mono">b ctn</strong> = Balance Cartons remaining
            </div>
          </div>

          <div className="bg-white rounded-xl p-2.5 border border-purple-100 space-y-1">
            <div className="font-bold text-purple-900 flex items-center space-x-1.5">
              <Maximize2 className="w-3.5 h-3.5 text-purple-600" />
              <span>Volume (CBM): Received minus Loaded = Balance</span>
            </div>
            <div className="text-slate-600 leading-relaxed">
              <strong className="text-slate-900 font-mono">r-cbm</strong> = Received CBM in Warehouse &nbsp;•&nbsp;{' '}
              <strong className="text-purple-700 font-mono">lcbm</strong> = Loaded CBM in Container &nbsp;•&nbsp;{' '}
              <strong className="text-amber-800 font-mono">b cbm</strong> = Balance CBM remaining
            </div>
          </div>

          <div className="bg-white rounded-xl p-2.5 border border-teal-100 space-y-1">
            <div className="font-bold text-teal-900 flex items-center space-x-1.5">
              <Scale className="w-3.5 h-3.5 text-teal-600" />
              <span>Weight (KG): Received minus Loaded = Balance</span>
            </div>
            <div className="text-slate-600 leading-relaxed">
              <strong className="text-slate-900 font-mono">r-weight</strong> = Received Weight in Warehouse &nbsp;•&nbsp;{' '}
              <strong className="text-teal-700 font-mono">weight</strong> = Loaded Weight in Container &nbsp;•&nbsp;{' '}
              <strong className="text-amber-800 font-mono">b weight</strong> = Balance Weight remaining
            </div>
          </div>
        </div>
      </div>

      {/* ─── 3. CATEGORY FILTER PILLS (Multi-Select across ALL 6 Parameter Permutations) ─── */}
      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs space-y-2.5">
        <div className="text-xs font-bold text-slate-700 flex items-center justify-between flex-wrap gap-2">
          <span className="flex items-center space-x-1.5">
            <Filter className="w-3.5 h-3.5 text-indigo-600" />
            <span>Exception Parameter Filters (Select 1 or More):</span>
            {selectedCategories.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedCategories([])}
                className="ml-2 px-2 py-0.5 text-[10px] font-bold bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-full transition"
              >
                Clear ({selectedCategories.length})
              </button>
            )}
          </span>
          <span className="text-[11px] text-slate-500 font-normal">
            {displayItems.length} mismatches shown
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setSelectedCategories([])}
            className={`px-3 py-1 rounded-xl font-semibold transition flex items-center space-x-1.5 ${
              selectedCategories.length === 0
                ? 'bg-slate-900 text-white shadow-xs'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200'
            }`}
          >
            <span>All Mismatches</span>
            <span className="ml-1 px-1.5 py-0.2 bg-white/20 rounded-full text-[10px]">
              {summary.totalMismatches || 0}
            </span>
          </button>

          {[
            {
              key: 'ZERO_CTN_EXCEPTION',
              label: 'b ctn is Zero, while b cbm & b weight remain',
              active: 'bg-orange-600 text-white border-orange-600 shadow-xs',
              idle: 'bg-orange-50 hover:bg-orange-100 text-orange-900 border-orange-200',
              badge: 'bg-orange-200/70 text-orange-950',
            },
            {
              key: 'ZERO_WEIGHT_EXCEPTION',
              label: 'b weight is Zero, while b cbm & b ctn remain',
              active: 'bg-rose-600 text-white border-rose-600 shadow-xs',
              idle: 'bg-rose-50 hover:bg-rose-100 text-rose-900 border-rose-200',
              badge: 'bg-rose-200/70 text-rose-950',
            },
            {
              key: 'ZERO_CBM_EXCEPTION',
              label: 'b cbm is Zero, while b weight & b ctn remain',
              active: 'bg-cyan-600 text-white border-cyan-600 shadow-xs',
              idle: 'bg-cyan-50 hover:bg-cyan-100 text-cyan-900 border-cyan-200',
              badge: 'bg-cyan-200/70 text-cyan-950',
            },
            {
              key: 'ZERO_CBM_WEIGHT_EXCEPTION',
              label: 'b cbm & b weight are Zero, only b ctn remains',
              active: 'bg-amber-600 text-white border-amber-600 shadow-xs',
              idle: 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300',
              badge: 'bg-amber-200/70 text-amber-950',
            },
            {
              key: 'ZERO_CTN_CBM_EXCEPTION',
              label: 'b cbm & b ctn are Zero, only b weight remains',
              active: 'bg-teal-600 text-white border-teal-600 shadow-xs',
              idle: 'bg-teal-50 hover:bg-teal-100 text-teal-900 border-teal-200',
              badge: 'bg-teal-200/70 text-teal-950',
            },
            {
              key: 'ZERO_CTN_WEIGHT_EXCEPTION',
              label: 'b ctn & b weight are Zero, only b cbm remains',
              active: 'bg-purple-600 text-white border-purple-600 shadow-xs',
              idle: 'bg-purple-50 hover:bg-purple-100 text-purple-900 border-purple-200',
              badge: 'bg-purple-200/70 text-purple-950',
            },
          ].map((pill) => {
            const isSelected = selectedCategories.includes(pill.key);
            const count = categoryCounts[pill.key] ?? 0;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => toggleCategory(pill.key)}
                className={`px-3 py-1 rounded-xl font-semibold transition flex items-center space-x-1.5 border ${
                  isSelected ? pill.active : pill.idle
                }`}
                title="Click to toggle filter (select one or more)"
              >
                <span
                  className={`w-3.5 h-3.5 rounded flex items-center justify-center text-[10px] font-bold border ${
                    isSelected
                      ? 'bg-white text-slate-900 border-white'
                      : 'bg-white/80 text-transparent border-slate-400'
                  }`}
                >
                  ✓
                </span>
                <span>{pill.label}</span>
                <span
                  className={`ml-1 px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                    isSelected ? 'bg-white/25 text-white' : pill.badge
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}

          {/* Conditional legacy mismatch categories (if any exist) */}
          {(categoryCounts['Carton Matched, CBM/Weight Mismatch'] ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => toggleCategory('Carton Matched, CBM/Weight Mismatch')}
              className={`px-3 py-1 rounded-xl font-semibold transition flex items-center space-x-1.5 ${
                selectedCategories.includes('Carton Matched, CBM/Weight Mismatch')
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200'
              }`}
            >
              <span>CTN Matched, CBM/Wt Mismatch</span>
              <span className="ml-1 px-1.5 py-0.2 bg-indigo-200/60 rounded-full text-[10px]">
                {categoryCounts['Carton Matched, CBM/Weight Mismatch']}
              </span>
            </button>
          )}

          {(categoryCounts['Carton & Weight Matched, CBM Mismatch'] ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => toggleCategory('Carton & Weight Matched, CBM Mismatch')}
              className={`px-3 py-1 rounded-xl font-semibold transition flex items-center space-x-1.5 ${
                selectedCategories.includes('Carton & Weight Matched, CBM Mismatch')
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200'
              }`}
            >
              <span>CTN &amp; Wt Matched, CBM Mismatch</span>
              <span className="ml-1 px-1.5 py-0.2 bg-blue-200/60 rounded-full text-[10px]">
                {categoryCounts['Carton & Weight Matched, CBM Mismatch']}
              </span>
            </button>
          )}

          {(categoryCounts['Carton & CBM Matched, Weight Mismatch'] ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => toggleCategory('Carton & CBM Matched, Weight Mismatch')}
              className={`px-3 py-1 rounded-xl font-semibold transition flex items-center space-x-1.5 ${
                selectedCategories.includes('Carton & CBM Matched, Weight Mismatch')
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200'
              }`}
            >
              <span>CTN &amp; CBM Matched, Wt Mismatch</span>
              <span className="ml-1 px-1.5 py-0.2 bg-sky-200/60 rounded-full text-[10px]">
                {categoryCounts['Carton & CBM Matched, Weight Mismatch']}
              </span>
            </button>
          )}
        </div>
      </div>
      </>
      )}

      {/* ─── 4. SEARCH & SELECTION CONTROLS ─── */}
      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          {/* Container Selector */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
              Select Container
            </label>
            <select
              value={selectedContainer}
              onChange={(e) => setSelectedContainer(e.target.value)}
              className="w-full text-xs font-semibold bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="ALL">All Containers ({reportData.availableContainers.length})</option>
              {reportData.availableContainers.map((c) => (
                <option key={c.container} value={c.container}>
                  {c.container} {c.containerNumber ? `(${c.containerNumber})` : ''} — {c.mismatchCount} mismatches
                </option>
              ))}
            </select>
          </div>

          {/* Warehouse Selector */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
              Origin Warehouse
            </label>
            <select
              value={selectedWarehouse}
              onChange={(e) => setSelectedWarehouse(e.target.value)}
              className="w-full text-xs font-semibold bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="ALL">All Warehouses</option>
              {reportData.availableWarehouses.map((w) => (
                <option key={w} value={w}>{w}</option>
              ))}
            </select>
          </div>

          {/* Search Query */}
          <div className="md:col-span-2">
            <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
              Search (Receipt, Party, Marka, Container)
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by receipt no., container, party, or marka..."
                className="w-full text-xs bg-slate-50 border border-slate-300 rounded-xl pl-9 pr-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 text-xs font-bold"
                >
                  ✕
                </button>
              )}
            </div>
            {activeTab === 'STANDARD' && searchQuery && selectedCategories.length > 0 && (
              <div className="mt-1 text-[10px] text-amber-700 flex items-center justify-between">
                <span>Filtered inside {selectedCategories.length} selected category pill(s).</span>
                <button type="button" onClick={() => setSelectedCategories([])} className="underline font-bold">
                  Show All Categories
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ─── 5. CONTAINER SUMMARIES COLLAPSIBLE SECTION (STANDARD TAB) ─── */}
      {activeTab === 'STANDARD' && reportData.containerSummaries.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <button
            type="button"
            onClick={() => setExpandedContainerSummary(!expandedContainerSummary)}
            className="w-full px-4 py-2.5 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-bold text-slate-800 border-b border-slate-200 transition"
          >
            <div className="flex items-center space-x-2">
              <Ship className="w-4 h-4 text-indigo-600" />
              <span>Container Mismatch Summary ({reportData.containerSummaries.length} Containers Analyzed)</span>
            </div>
            <div className="flex items-center space-x-1 text-slate-500">
              <span>{expandedContainerSummary ? 'Hide' : 'Show'}</span>
              <ChevronDown className={`w-4 h-4 transition-transform ${expandedContainerSummary ? 'rotate-180' : ''}`} />
            </div>
          </button>

          {expandedContainerSummary && (
            <div className="p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto">
              {reportData.containerSummaries.map((cs) => {
                const isSelected = selectedContainer === cs.container;
                return (
                  <div
                    key={cs.container}
                    onClick={() => setSelectedContainer(isSelected ? 'ALL' : cs.container)}
                    className={`p-2.5 rounded-xl border text-xs cursor-pointer transition ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-50/70 shadow-xs ring-1 ring-indigo-400'
                        : cs.mismatchCount > 0
                        ? 'border-amber-200 bg-amber-50/30 hover:bg-amber-50/60'
                        : 'border-slate-200 bg-slate-50/50 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center justify-between font-bold text-slate-900 mb-1">
                      <span className="font-mono text-indigo-700">{cs.container}</span>
                      <span className="text-[10px] px-1.5 py-0.2 bg-slate-200 rounded text-slate-700 font-mono">
                        {cs.containerNumber || 'No Carrier #'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-600 mb-1.5">
                      <span>{cs.warehouse} • {cs.loadingDate || 'No Date'}</span>
                      <span className={`font-bold px-1.5 py-0.2 rounded text-[10px] ${
                        cs.mismatchCount > 0 ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
                      }`}>
                        {cs.mismatchCount} mismatches
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1 text-[10px] font-mono pt-1 border-t border-slate-200/60 text-slate-700">
                      <div>
                        <span className="text-slate-400 block">b ctn</span>
                        <span className={cs.netCartonDiff !== 0 ? 'text-amber-700 font-bold' : 'text-slate-600'}>
                          {cs.netCartonDiff}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">b cbm</span>
                        <span className={cs.netCbmDiff !== 0 ? 'text-purple-700 font-bold' : 'text-slate-600'}>
                          {cs.netCbmDiff}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">b weight</span>
                        <span className={cs.netWeightDiff !== 0 ? 'text-teal-700 font-bold' : 'text-slate-600'}>
                          {cs.netWeightDiff}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ─── 6. MISMATCH DETAILED TABLE (STANDARD TAB) ─── */}
      {activeTab === 'STANDARD' && (
      <div className="bg-white rounded-2xl border border-slate-200 shadow-md overflow-hidden">
        <div className="px-4 py-3 bg-slate-900 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-amber-400" />
            <h2 className="text-xs sm:text-sm font-bold tracking-wide">
              Exception Report Data Table (Only Mismatches — Fully Matched Excluded)
            </h2>
          </div>
          <div className="text-xs text-slate-300 font-mono">
            {displayItems.length} records displayed
          </div>
        </div>

        {loading ? (
          <div className="p-12 text-center text-slate-500 space-y-2">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto text-indigo-600" />
            <p className="text-xs font-semibold">Loading Exception Report...</p>
          </div>
        ) : displayItems.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <div className="w-12 h-12 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-bold text-slate-900">No Mismatches Found!</h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              All containers and receipts under selected filters are fully matched across Cartons, CBM, and Weight.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-100 text-slate-700 sticky top-0 z-10 text-[11px] uppercase tracking-wider font-bold border-b border-slate-300">
                <tr>
                  <th className="py-2.5 px-3">#</th>
                  <th className="py-2.5 px-3">Container</th>
                  <th className="py-2.5 px-3">Receipt No.</th>
                  <th className="py-2.5 px-3">Party & Marka</th>
                  <th className="py-2.5 px-3">Warehouse & Date</th>
                  <th className="py-2.5 px-3">
                    <span className="text-indigo-900 block font-bold">Cartons (CTN)</span>
                    <span className="text-[10px] text-slate-500 font-normal">Received − Loaded − Remaining = Discrepancy</span>
                  </th>
                  <th className="py-2.5 px-3">
                    <span className="text-purple-900 block font-bold">Volume (CBM)</span>
                    <span className="text-[10px] text-slate-500 font-normal">Received − Loaded − Remaining = Discrepancy</span>
                  </th>
                  <th className="py-2.5 px-3">
                    <span className="text-teal-900 block font-bold">Weight (KG)</span>
                    <span className="text-[10px] text-slate-500 font-normal">Received − Loaded − Remaining = Discrepancy</span>
                  </th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Discrepancy Summary</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {displayItems.map((item, idx) => (
                  <tr key={item.id || idx} className="hover:bg-slate-50/80 transition group">
                    {/* Index */}
                    <td className="py-2.5 px-3 text-slate-400 font-mono text-[11px]">
                      {idx + 1}
                    </td>

                    {/* Container */}
                    <td className="py-2.5 px-3 font-semibold text-slate-900">
                      <button
                        type="button"
                        onClick={() => setBreakdownItem(item)}
                        className="text-left group/btn hover:opacity-85 transition"
                        title="Click to inspect container-wise loading split & warehouse remaining balance"
                      >
                        <div className="font-mono font-bold text-indigo-700 underline decoration-indigo-300 underline-offset-2 flex items-center space-x-1">
                          <span>{item.container}</span>
                          <Eye className="w-3 h-3 text-indigo-500 shrink-0" />
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {item.containerNumber || '—'}
                        </div>
                      </button>
                    </td>

                    {/* Receipt */}
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setBreakdownItem(item)}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 text-slate-900 hover:text-indigo-800 transition flex items-center space-x-1.5"
                        title="Click to see Container Splits + Warehouse Remaining Balance"
                      >
                        <span>{item.receipt}</span>
                        <span className="text-[9px] px-1 py-0.2 rounded bg-white border border-slate-300 text-slate-600 font-sans">
                          {item.allocations?.length || 0}C
                        </span>
                      </button>
                      {item.whRemaining?.qty > 0 && (
                        <div className="text-[9px] text-amber-700 font-sans mt-0.5">
                          +WH Rem: {item.whRemaining.qty} CTN
                        </div>
                      )}
                    </td>

                    {/* Party & Marka */}
                    <td className="py-2.5 px-3 max-w-[160px]">
                      <div className="font-medium text-slate-900 truncate" title={item.party}>
                        {item.party || 'General Party'}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate" title={`${item.mainMarka} / ${item.subMarka}`}>
                        Marka: {item.mainMarka || '—'} {item.subMarka && item.subMarka !== '—' ? `(${item.subMarka})` : ''}
                      </div>
                    </td>

                    {/* Warehouse & Date */}
                    <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 text-[11px]">
                      <div>{item.warehouse}</div>
                      <div className="text-[10px] text-slate-400 font-mono">{item.loadingDate || '—'}</div>
                    </td>

                    {/* CTN received, loaded, remaining, and discrepancy */}
                    <td className="py-2.5 px-3 font-mono">
                      <div className="text-slate-800 text-[11px]">
                        <span className="text-slate-500">r-ctn:</span> <strong className="text-slate-900">{item.rCtn ?? item.receivedCartons}</strong>
                        <span className="mx-1 text-slate-300">|</span>
                        <span className="text-indigo-600">ctn:</span> <strong className="text-indigo-900">{item.lCtn ?? item.loadedCartons}</strong>
                      </div>
                      <div className="text-[10px] text-emerald-700">Remaining: {item.whRemaining?.qty ?? 0}</div>
                      <div className="mt-0.5">
                        {renderBalanceBadge('Diff CTN', item.bCtn ?? item.cartonDiff, '', 0)}
                      </div>
                    </td>

                    {/* CBM received, loaded, remaining, and discrepancy */}
                    <td className="py-2.5 px-3 font-mono">
                      <div className="text-slate-800 text-[11px]">
                        <span className="text-slate-500">r-cbm:</span> <strong className="text-slate-900">{Number((item.rCbm ?? item.receivedCbm).toFixed(2))}</strong>
                        <span className="mx-1 text-slate-300">|</span>
                        <span className="text-purple-600">lcbm:</span> <strong className="text-purple-900">{Number((item.lCbm ?? item.loadedCbm).toFixed(2))}</strong>
                      </div>
                      <div className="text-[10px] text-emerald-700">Remaining: {Number(item.whRemaining?.cbm ?? 0).toFixed(3)}</div>
                      <div className="mt-0.5">
                        {renderBalanceBadge('Diff CBM', item.bCbm ?? item.cbmDiff, '', 3)}
                      </div>
                    </td>

                    {/* Weight received, loaded, remaining, and discrepancy */}
                    <td className="py-2.5 px-3 font-mono">
                      <div className="text-slate-800 text-[11px]">
                        <span className="text-slate-500">r-weight:</span> <strong className="text-slate-900">{Number((item.rWeight ?? item.receivedWeight).toFixed(1))}</strong>
                        <span className="mx-1 text-slate-300">|</span>
                        <span className="text-teal-600">weight:</span> <strong className="text-teal-900">{Number((item.lWeight ?? item.loadedWeight).toFixed(1))}</strong>
                      </div>
                      <div className="text-[10px] text-emerald-700">Remaining: {Number(item.whRemaining?.weight ?? 0).toFixed(2)}</div>
                      <div className="mt-0.5">
                        {renderBalanceBadge('Diff WT', item.bWeight ?? item.weightDiff, 'kg', 2)}
                      </div>
                    </td>

                    {/* Category Badge */}
                    <td className="py-2.5 px-3">
                      <div>
                        {renderCategoryBadge(item.categoryGroup, item.categoryLabel)}
                        {(item.hasZeroException || item.hasOverloadException) && (
                          <div className={`mt-1 inline-flex items-center space-x-1 px-1.5 py-0.5 rounded text-[10px] font-bold border ${item.hasOverloadException ? 'bg-rose-100 text-rose-900 border-rose-300' : 'bg-amber-100 text-amber-900 border-amber-300'}`}>
                            <span>{item.hasOverloadException ? 'Overloaded' : 'Zero Mismatch'}</span>
                          </div>
                        )}
                      </div>
                    </td>

                    {/* Summary */}
                    <td className="py-2.5 px-3 text-slate-700 text-[11px] min-w-[230px] max-w-[290px]">
                      <div className="whitespace-normal leading-relaxed">
                        {item.summary}
                      </div>
                    </td>

                    {/* Action Column */}
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center space-x-1.5">
                        <button
                          type="button"
                          onClick={() => setBreakdownItem(item)}
                          className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-[11px] font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 transition"
                          title="Inspect container-by-container loading split & warehouse balance"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Split</span>
                        </button>
                        {isSalesHeadOrDev ? (
                          <button
                            onClick={() =>
                              openCorrectionModal(
                                item,
                                item.hasZeroException && item.zeroExceptionDetails?.side === 'LOADING_PLAN'
                                  ? 'LOADING_PLAN'
                                  : 'WAREHOUSE'
                              )
                            }
                            className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition transform active:scale-95"
                            title="Sales Head: Alter Warehouse or Loading Plan Entry to resolve exception"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Alter Entry</span>
                          </button>
                        ) : (
                          <span className="text-[10px] text-slate-400 italic font-mono">
                            Sales Head Only
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {/* ─── 6B. ML INTELLIGENCE, CONTAINER & MARKA AUDIT UI (REDESIGNED PART 2 TAB) ─── */}
      {activeTab === 'ML' && (
        <div className="space-y-4">
          {/* ML MODEL CONVERGENCE & SUB-VIEW NAVIGATION BAR */}
          <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 rounded-2xl p-3.5 text-white border border-indigo-500/30 shadow-md flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {[
                { key: 'ALL', label: 'All ML Views', count: null },
                { key: 'CONTAINERS', label: 'Container-Wise Anomalies', count: displayContainerMlRankings.length },
                { key: 'MARKAS', label: 'Marka Customer Risk', count: displayMarkaRankings.length },
                { key: 'RECORDS', label: 'Record-Level Receipt Feed', count: displayMlItems.length },
              ].map((v) => (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => setMlSubView(v.key as any)}
                  className={`px-3 py-1.5 rounded-xl font-bold transition flex items-center space-x-1.5 ${
                    mlSubView === v.key
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white border border-slate-700'
                  }`}
                >
                  <span>{v.label}</span>
                  {v.count !== null && (
                    <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${mlSubView === v.key ? 'bg-slate-950/20 text-slate-950' : 'bg-slate-900 text-amber-300'}`}>
                      {v.count}
                    </span>
                  )}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono bg-slate-950/60 px-3 py-1.5 rounded-xl border border-indigo-500/30">
              <span className="text-emerald-300">
                Learning Curve: <strong>+{mlModelMeta.learningCurveImprovementPct || 0}%</strong>
              </span>
              <span className="text-slate-600">|</span>
              <span className="text-indigo-200">
                Val MAE: <strong>{mlModelMeta.validationMaePct || 0}%</strong>
              </span>
              <span className="text-slate-600">|</span>
              <span className="text-cyan-300">
                Overfit Gap: <strong>{mlModelMeta.overfitGapPct || 0}%</strong>
              </span>
              <span className="text-slate-600">|</span>
              <span className="text-amber-300">
                Clusters: <strong>{mlModelMeta.commodityClusterCount || 0}</strong> / Markas: <strong>{mlModelMeta.markaBaselineCount || 0}</strong>
              </span>
            </div>
          </div>

          {/* 0. CONTAINER-WISE ML ANOMALY TRACKER */}
          {(mlSubView === 'ALL' || mlSubView === 'CONTAINERS') && (
            <div className="bg-white rounded-2xl border border-cyan-200 shadow-md overflow-hidden">
              <div className="px-4 py-3 bg-gradient-to-r from-slate-900 via-cyan-950 to-slate-900 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center space-x-2">
                  <Ship className="w-4 h-4 text-cyan-400" />
                  <div>
                    <h2 className="text-xs sm:text-sm font-bold tracking-wide">
                      Container-Wise ML Anomaly Analysis ({displayContainerMlRankings.length} Containers Flagged)
                    </h2>
                    <p className="text-[11px] text-slate-300">
                      Click any container to inspect exact anomalies inside it, or filter receipts &amp; Markas for that container.
                    </p>
                  </div>
                </div>
                {selectedContainer !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setSelectedContainer('ALL')}
                    className="px-3 py-1 rounded-lg bg-cyan-500 text-slate-950 font-bold text-xs"
                  >
                    Showing {selectedContainer} (Clear Filter)
                  </button>
                )}
              </div>

              {displayContainerMlRankings.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">No container-level ML anomalies match current filters.</div>
              ) : (
                <div className="p-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[420px] overflow-y-auto bg-slate-50/70">
                  {displayContainerMlRankings.map((cm: any) => {
                    const isExp = expandedMlContainer === cm.container;
                    return (
                      <div
                        key={cm.container}
                        className={`rounded-xl border bg-white p-3 shadow-xs transition flex flex-col justify-between ${
                          cm.riskTier === 'HIGH_RISK'
                            ? 'border-rose-300 ring-1 ring-rose-100'
                            : cm.riskTier === 'WATCHLIST'
                            ? 'border-amber-300'
                            : 'border-slate-200'
                        }`}
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-mono font-black text-sm text-indigo-900 flex items-center space-x-1.5">
                                <span>{cm.container}</span>
                                <span className="text-[10px] font-normal px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                  {cm.warehouse}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 font-mono">
                                {cm.containerNumber || 'Pending Carrier #'} • {cm.loadingDate || 'No Date'}
                              </div>
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border shrink-0 ${
                              cm.riskTier === 'HIGH_RISK'
                                ? 'bg-rose-100 text-rose-800 border-rose-300'
                                : cm.riskTier === 'WATCHLIST'
                                ? 'bg-amber-100 text-amber-800 border-amber-300'
                                : 'bg-slate-100 text-slate-700 border-slate-300'
                            }`}>
                              {cm.riskTier === 'HIGH_RISK' ? 'HIGH RISK' : cm.riskTier} ({cm.riskScore})
                            </span>
                          </div>

                          <div className="grid grid-cols-4 gap-1.5 text-center font-mono text-[10px] bg-slate-50 p-1.5 rounded-lg border border-slate-200/80">
                            <div>
                              <div className="text-slate-400">Anom.</div>
                              <div className="font-black text-slate-900">{cm.totalAnomalyReceipts}</div>
                            </div>
                            <div>
                              <div className="text-slate-400">OverClm</div>
                              <div className={`font-black ${cm.overclaimCount > 0 ? 'text-rose-600' : 'text-slate-500'}`}>{cm.overclaimCount}</div>
                            </div>
                            <div>
                              <div className="text-slate-400">Zero</div>
                              <div className="font-black text-amber-700">{cm.zeroExceptionCount}</div>
                            </div>
                            <div>
                              <div className="text-slate-400">Crit.</div>
                              <div className={`font-black ${cm.criticalCount > 0 ? 'text-rose-700' : 'text-slate-500'}`}>{cm.criticalCount}</div>
                            </div>
                          </div>

                          <div className="text-[10px] text-slate-600">
                            <span className="font-bold text-slate-700">Markas ({cm.markasCount}): </span>
                            <span className="text-indigo-700 font-medium">{(cm.markasAffected || []).join(', ') || '—'}</span>
                          </div>

                          {isExp && Array.isArray(cm.anomalies) && cm.anomalies.length > 0 && (
                            <div className="mt-2 pt-2 border-t border-slate-200 space-y-1.5 max-h-40 overflow-y-auto">
                              {cm.anomalies.map((an: any, aIdx: number) => (
                                <div key={aIdx} className="p-1.5 rounded-lg bg-slate-50 border border-slate-200 text-[10px]">
                                  <div className="flex items-center justify-between font-mono font-bold">
                                    <span className="text-indigo-800">#{an.receipt} ({an.marka})</span>
                                    <span className={an.mlPriority === 'CRITICAL' ? 'text-rose-700' : 'text-amber-700'}>
                                      {an.mlPriority} • {an.mlSeverityScore}
                                    </span>
                                  </div>
                                  <div className="text-slate-600 mt-0.5 line-clamp-2">{an.mlProbableCause}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="mt-2.5 pt-2 border-t border-slate-200 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setExpandedMlContainer(isExp ? null : cm.container)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold transition"
                          >
                            {isExp ? 'Hide Anomalies' : `View ${cm.anomalies?.length || 0} Anomalies`}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedContainer(cm.container === 'IN WAREHOUSE' ? 'ALL' : cm.container);
                              setMlSubView('RECORDS');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold transition"
                          >
                            Inspect Records
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* A. CUSTOMER DISCREPANCY RANKING BY MARKA */}
          {(mlSubView === 'ALL' || mlSubView === 'MARKAS') && (
          <div className="bg-white rounded-2xl border border-indigo-200 shadow-md overflow-hidden">
            <div className="px-4 py-3 bg-gradient-to-r from-indigo-950 via-slate-900 to-rose-950 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <Trophy className="w-4 h-4 text-amber-400" />
                <div>
                  <h2 className="text-xs sm:text-sm font-bold tracking-wide">
                    High-Discrepancy Customers Ranked by Marka (ML Risk Scoring)
                  </h2>
                  <p className="text-[11px] text-slate-300">
                    Customers are identified &amp; tracked by <strong className="text-amber-300">Marka</strong> — flags repeated over-claims &amp; zero/balance mismatches.
                  </p>
                </div>
              </div>
              <div className="text-xs font-mono text-amber-300">
                {displayMarkaRankings.length} Markas Flagged
              </div>
            </div>

            {displayMarkaRankings.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No Marka anomalies match your current container/warehouse/search filters.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[360px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 z-10 text-[11px] uppercase font-bold border-b border-slate-300">
                    <tr>
                      <th className="py-2 px-3">Rank</th>
                      <th className="py-2 px-3">Customer Marka</th>
                      <th className="py-2 px-3">Risk Tier &amp; Score</th>
                      <th className="py-2 px-3">Exceptions / Receipts</th>
                      <th className="py-2 px-3">Over-Claims</th>
                      <th className="py-2 px-3">Cumulative Metric Gaps</th>
                      <th className="py-2 px-3">Sample Receipts</th>
                      <th className="py-2 px-3 text-right">Audit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {displayMarkaRankings.map((m: any, idx: number) => (
                      <tr key={m.marka} className="hover:bg-indigo-50/40 transition">
                        <td className="py-2 px-3 font-mono font-bold text-slate-500">#{idx + 1}</td>
                        <td className="py-2 px-3">
                          <div className="font-black text-slate-900 text-xs">{m.marka}</div>
                          {m.partyNames?.length > 0 && (
                            <div className="text-[10px] text-slate-500 truncate max-w-[180px]" title={m.partyNames.join(', ')}>
                              {m.partyNames.join(', ')}
                            </div>
                          )}
                          {m.subMarkas?.length > 0 && (
                            <div className="text-[10px] text-indigo-600 font-mono truncate max-w-[180px]">
                              Sub: {m.subMarkas.join(', ')}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black border ${
                            m.riskTier === 'HIGH_RISK'
                              ? 'bg-rose-100 text-rose-800 border-rose-300'
                              : m.riskTier === 'WATCHLIST'
                              ? 'bg-amber-100 text-amber-800 border-amber-300'
                              : 'bg-slate-100 text-slate-700 border-slate-300'
                          }`}>
                            {m.riskTier === 'HIGH_RISK' ? 'HIGH RISK' : m.riskTier}
                          </span>
                          <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                            Risk Score: <strong className="text-slate-800">{m.riskScore}</strong>
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono">
                          <span className="font-bold text-rose-700">{m.exceptionCount}</span>
                          <span className="text-slate-400"> / {m.totalReceipts}</span>
                          <div className="text-[10px] text-slate-500">{m.anomalyRatePct}% rate</div>
                        </td>
                        <td className="py-2 px-3 font-mono">
                          {m.overclaimCount > 0 ? (
                            <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-bold text-[10px]">
                              {m.overclaimCount} over-claim
                            </span>
                          ) : (
                            <span className="text-slate-400 text-[10px]">0</span>
                          )}
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            {m.zeroExceptionCount} zero-metric
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px]">
                          <div>CTN: <strong>{m.totalCtnGap}</strong></div>
                          <div>CBM: <strong>{Number(m.totalCbmGap || 0).toFixed(2)}</strong> • WT: <strong>{Number(m.totalWtGap || 0).toFixed(0)} kg</strong></div>
                        </td>
                        <td className="py-2 px-3">
                          <div className="flex flex-wrap gap-1 max-w-[200px]">
                            {(m.sampleReceipts || []).slice(0, 4).map((sr: any) => (
                              <button
                                key={sr.receipt}
                                type="button"
                                onClick={() => setSearchQuery(sr.receipt)}
                                className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-indigo-100 text-[10px] font-mono text-indigo-700 border border-slate-300"
                              >
                                {sr.receipt}
                              </button>
                            ))}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => setSearchQuery(m.marka)}
                            className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold transition"
                          >
                            Filter Marka
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          )}

          {/* B. ML OVER-CLAIM & ANOMALY PRIORITY FEED */}
          {(mlSubView === 'ALL' || mlSubView === 'RECORDS') && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-md overflow-hidden">
            <div className="px-4 py-3 bg-slate-900 text-white flex flex-col md:flex-row md:items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <Brain className="w-4 h-4 text-indigo-400" />
                <div>
                  <h2 className="text-xs sm:text-sm font-bold tracking-wide">
                    ML Anomaly Trace Feed (Customer Over-Claims + Balance Exceptions)
                  </h2>
                  <p className="text-[11px] text-slate-300">
                    Prioritized by ML Severity Score — detects discrepancies between WH Entry vs (Loaded + WH Remaining Stock)
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-1 text-[10px]">
                {[
                  { key: 'ALL', label: 'All Signals' },
                  { key: 'SUPPLIER_OVERCLAIM_SUSPECT', label: 'Over-Claim Suspects' },
                  { key: 'ZERO_PARAMETER_EXCEPTION', label: 'Zero Metric' },
                  { key: 'OVER_ALLOCATED_PARTIAL_LOAD', label: 'Partial Load Drift' },
                  { key: 'DENSITY_RATIO_ANOMALY', label: 'Density Anomaly' },
                ].map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setMlFilterTrace(f.key)}
                    className={`px-2.5 py-1 rounded-lg font-bold transition ${
                      mlFilterTrace === f.key
                        ? 'bg-indigo-500 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="p-10 text-center text-slate-500 text-xs">Loading ML analysis...</div>
            ) : displayMlItems.length === 0 ? (
              <div className="p-10 text-center text-slate-500 text-xs">No ML alerts match your current filters.</div>
            ) : (
              <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 z-10 text-[11px] uppercase font-bold border-b border-slate-300">
                    <tr>
                      <th className="py-2.5 px-3">ML Score</th>
                      <th className="py-2.5 px-3">Marka &amp; Receipt</th>
                      <th className="py-2.5 px-3">Containers</th>
                      <th className="py-2.5 px-3">Formula (b = r − l) &amp; WH Stock</th>
                      <th className="py-2.5 px-3">ML Diagnosis</th>
                      <th className="py-2.5 px-3">ML Suggested Fix</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {displayMlItems.map((item: any, idx: number) => {
                      const ml = item.mlInsight || {};
                      return (
                        <tr key={`ml-${item.id || idx}`} className="hover:bg-indigo-50/30 transition">
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black border ${
                              ml.mlPriority === 'CRITICAL'
                                ? 'bg-rose-100 text-rose-800 border-rose-300'
                                : ml.mlPriority === 'HIGH'
                                ? 'bg-amber-100 text-amber-800 border-amber-300'
                                : 'bg-indigo-100 text-indigo-800 border-indigo-300'
                            }`}>
                              {ml.mlPriority || 'HIGH'} • {ml.mlSeverityScore || 0}
                            </span>
                            <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                              {ml.mlConfidencePct || 85}% conf
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-black text-indigo-900">{item.mainMarka || item.party}</div>
                            <button
                              type="button"
                              onClick={() => setBreakdownItem(item)}
                              className="mt-0.5 px-2 py-0.5 rounded bg-slate-100 hover:bg-indigo-100 border border-slate-300 font-mono font-bold text-slate-900 text-[11px] inline-flex items-center space-x-1"
                            >
                              <span>{item.receipt}</span>
                              <Eye className="w-3 h-3 text-indigo-600" />
                            </button>
                            <div className="text-[10px] text-slate-500 mt-0.5">{item.warehouse}</div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px]">
                            <div className="font-bold text-indigo-700">{item.container}</div>
                            <div className="text-[10px] text-slate-500">
                              {item.loadState === 'PARTLY_LOADED' ? 'Partly Loaded' : item.loadState === 'FULLY_LOADED' ? 'Fully Loaded' : 'In WH'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[10px] space-y-0.5 min-w-[210px]">
                            <div>CTN: {item.rCtn} − {item.lCtn} = <strong className={item.bCtn < 0 ? 'text-rose-600' : 'text-amber-700'}>{item.bCtn}</strong></div>
                            <div>CBM: {Number(item.rCbm).toFixed(2)} − {Number(item.lCbm).toFixed(2)} = <strong className={item.bCbm < 0 ? 'text-rose-600' : 'text-amber-700'}>{Number(item.bCbm).toFixed(2)}</strong></div>
                            <div>WT: {Number(item.rWeight).toFixed(1)} − {Number(item.lWeight).toFixed(1)} = <strong className={item.bWeight < 0 ? 'text-rose-600' : 'text-amber-700'}>{Number(item.bWeight).toFixed(1)}</strong></div>
                            {item.whRemaining?.qty > 0 && (
                              <div className="text-emerald-700 font-sans">
                                WH Rem: {item.whRemaining.qty} CTN / {Number(item.whRemaining.cbm).toFixed(2)} CBM
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-700 min-w-[230px] max-w-[300px]">
                            <div className="font-bold text-[10px] text-indigo-700 uppercase mb-0.5">
                              {ml.mlTraceType?.replace(/_/g, ' ')}
                            </div>
                            <div className="leading-relaxed">{ml.mlProbableCause}</div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                            {ml.mlSuggestedWh ? (
                              <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-2 py-1 text-emerald-900">
                                <div>CTN: <strong>{ml.mlSuggestedWh.ctn}</strong></div>
                                <div>CBM: <strong>{ml.mlSuggestedWh.cbm}</strong></div>
                                <div>WT: <strong>{ml.mlSuggestedWh.weight}</strong></div>
                              </div>
                            ) : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex flex-col sm:flex-row gap-1">
                              <button
                                type="button"
                                onClick={() => setBreakdownItem(item)}
                                className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold border border-slate-300"
                              >
                                Split
                              </button>
                              {isSalesHeadOrDev && (
                                <button
                                  type="button"
                                  onClick={() => openCorrectionModal(item, 'WAREHOUSE', true)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition"
                                >
                                  Apply ML Fix
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          )}
        </div>
      )}

      {/* ─── 6C. CONTAINER-WISE LOADING & BALANCE BREAKDOWN MODAL ─── */}
      {breakdownItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
            <div className="px-5 py-3.5 bg-gradient-to-r from-slate-900 to-indigo-950 text-white flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">
                  Receipt Loading &amp; Warehouse Balance Breakdown — #{breakdownItem.receipt}
                </h3>
                <p className="text-[11px] text-slate-300">
                  Marka: <strong className="text-amber-300">{breakdownItem.mainMarka || '—'}</strong> • Warehouse: <strong className="text-white">{breakdownItem.warehouse}</strong> • Party: {breakdownItem.party}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBreakdownItem(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto text-xs">
              {/* Actual received, loaded, and remaining values plus calculated discrepancy */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-[10px] font-bold uppercase text-slate-500">1. Warehouse Entry (r)</div>
                  <div className="mt-1 font-mono space-y-0.5 text-slate-900">
                    <div>CTN: <strong>{breakdownItem.rCtn}</strong></div>
                    <div>CBM: <strong>{Number(breakdownItem.rCbm).toFixed(3)} m³</strong></div>
                    <div>Weight: <strong>{Number(breakdownItem.rWeight).toFixed(2)} kg</strong></div>
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                  <div className="text-[10px] font-bold uppercase text-indigo-700">2. Total Loaded (l)</div>
                  <div className="mt-1 font-mono space-y-0.5 text-indigo-950">
                    <div>CTN: <strong>{breakdownItem.lCtn}</strong></div>
                    <div>CBM: <strong>{Number(breakdownItem.lCbm).toFixed(3)} m³</strong></div>
                    <div>Weight: <strong>{Number(breakdownItem.lWeight).toFixed(2)} kg</strong></div>
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                  <div className="text-[10px] font-bold uppercase text-amber-800">3. Remaining &amp; Discrepancy</div>
                  <div className="mt-1 font-mono space-y-0.5 text-amber-950">
                    <div>CTN: <strong>{breakdownItem.whRemaining?.qty ?? 0}</strong> remaining / {breakdownItem.bCtn} diff</div>
                    <div>CBM: <strong>{Number(breakdownItem.whRemaining?.cbm ?? 0).toFixed(3)} m³</strong> remaining / {Number(breakdownItem.bCbm).toFixed(3)} diff</div>
                    <div>Weight: <strong>{Number(breakdownItem.whRemaining?.weight ?? 0).toFixed(2)} kg</strong> remaining / {Number(breakdownItem.bWeight).toFixed(2)} diff</div>
                  </div>
                </div>
              </div>

              {/* Per-container loading plan table */}
              <div>
                <div className="font-bold text-slate-800 mb-2 flex items-center justify-between">
                  <span>Container-by-Container Loading Split ({breakdownItem.allocations?.length || 0} entries)</span>
                  <span className="text-[11px] font-mono text-slate-500">Status: {breakdownItem.loadState || '—'}</span>
                </div>
                {Array.isArray(breakdownItem.allocations) && breakdownItem.allocations.length > 0 ? (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-100 text-slate-700 text-[10px] uppercase">
                        <tr>
                          <th className="py-2 px-3">Container</th>
                          <th className="py-2 px-3">Carrier #</th>
                          <th className="py-2 px-3">Loading Date</th>
                          <th className="py-2 px-3">CTN</th>
                          <th className="py-2 px-3">CBM</th>
                          <th className="py-2 px-3">Weight (KG)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 font-mono">
                        {breakdownItem.allocations.map((al: any, i: number) => (
                          <tr key={i} className="hover:bg-slate-50">
                            <td className="py-2 px-3 font-bold text-indigo-700">{al.container}</td>
                            <td className="py-2 px-3 text-slate-600">{al.containerNumber || '—'}</td>
                            <td className="py-2 px-3 text-slate-600">{al.loadingDate || '—'}</td>
                            <td className="py-2 px-3 font-bold">{al.qty}</td>
                            <td className="py-2 px-3">{Number(al.cbm).toFixed(3)}</td>
                            <td className="py-2 px-3">{Number(al.weight).toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-500">
                    No container loading plan lines yet — receipt is currently only in Warehouse ({breakdownItem.warehouse}).
                  </div>
                )}
              </div>

              {breakdownItem.mlInsight && (
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-950 space-y-1">
                  <div className="font-bold flex items-center justify-between text-[11px]">
                    <span className="flex items-center space-x-1.5">
                      <Brain className="w-3.5 h-3.5 text-indigo-600" />
                      <span>ML Audit Formula &amp; Diagnosis</span>
                    </span>
                    <span className="font-mono text-indigo-700">{breakdownItem.mlInsight.mlPriority} ({breakdownItem.mlInsight.mlSeverityScore}/100)</span>
                  </div>
                  <p className="text-[11px]">{breakdownItem.mlInsight.mlProbableCause}</p>
                  <div className="text-[10px] font-mono text-indigo-700">{breakdownItem.mlInsight.mlFormulaBreakdown}</div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setBreakdownItem(null)}
                className="px-4 py-1.5 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-200"
              >
                Close
              </button>
              {isSalesHeadOrDev && (
                <button
                  type="button"
                  onClick={() => {
                    const target = breakdownItem;
                    setBreakdownItem(null);
                    openCorrectionModal(target, 'WAREHOUSE');
                  }}
                  className="px-4 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white flex items-center space-x-1.5"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Alter Entry</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ─── 7. SALES HEAD CORRECTION MODAL ─── */}
      {correctModalItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150 my-auto">
            {/* Modal Header */}
            <div className="px-5 py-3.5 bg-gradient-to-r from-slate-900 to-indigo-950 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="p-1.5 bg-indigo-500/20 rounded-lg border border-indigo-400/30">
                  <Edit3 className="w-4 h-4 text-indigo-300" />
                </div>
                <div>
                  <h3 className="text-sm font-bold tracking-wide">
                    Resolve Exception / Alter Entry
                  </h3>
                  <p className="text-[11px] text-slate-300 font-mono">
                    Receipt: <strong className="text-white">{correctModalItem.receipt}</strong> • Container: <strong className="text-indigo-300">{correctModalItem.container}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCorrectModalItem(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              {/* Zero Exception Alert if present */}
              {correctModalItem.hasZeroException && (
                <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-amber-900 text-xs flex items-start space-x-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                  <div>
                    <span className="font-bold">Zero-Discrepancy Exception: </span>
                    <span>{correctModalItem.zeroExceptionDetails?.description || correctModalItem.categoryLabel}</span>
                  </div>
                </div>
              )}

              {/* ML Suggested Values Shortcut */}
              {correctModalItem.mlInsight?.mlSuggestedWh && alterTarget === 'WAREHOUSE' && (
                <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-indigo-950 text-xs flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold flex items-center space-x-1 text-[11px] text-indigo-800">
                      <Brain className="w-3.5 h-3.5" />
                      <span>ML Recommended WH Values ({correctModalItem.mlInsight.mlConfidencePct}% confidence):</span>
                    </div>
                    <div className="font-mono text-[11px] mt-0.5">
                      CTN: <strong>{correctModalItem.mlInsight.mlSuggestedWh.ctn}</strong> • CBM: <strong>{correctModalItem.mlInsight.mlSuggestedWh.cbm}</strong> • WT: <strong>{correctModalItem.mlInsight.mlSuggestedWh.weight} kg</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEditCtn(correctModalItem.mlInsight.mlSuggestedWh.ctn);
                      setEditCbm(correctModalItem.mlInsight.mlSuggestedWh.cbm);
                      setEditWeight(correctModalItem.mlInsight.mlSuggestedWh.weight);
                      setEditNotes(`Applied ML Suggested Values (${correctModalItem.mlInsight.mlTraceType})`);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] shrink-0"
                  >
                    Fill ML Suggestion
                  </button>
                </div>
              )}

              {/* Target Selector (Warehouse vs Loading Plan) */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Choose Entry to Alter:
                </label>
                <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl border border-slate-200 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => handleTargetChange('WAREHOUSE')}
                    className={`py-2 px-3 rounded-lg transition flex items-center justify-center space-x-1.5 ${
                      alterTarget === 'WAREHOUSE'
                        ? 'bg-white text-indigo-700 shadow-xs border border-indigo-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Warehouse className="w-3.5 h-3.5" />
                    <span>Warehouse Entry (Received)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTargetChange('LOADING_PLAN')}
                    className={`py-2 px-3 rounded-lg transition flex items-center justify-center space-x-1.5 ${
                      alterTarget === 'LOADING_PLAN'
                        ? 'bg-white text-indigo-700 shadow-xs border border-indigo-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Ship className="w-3.5 h-3.5" />
                    <span>Loading Plan Entry (Loaded)</span>
                  </button>
                </div>
              </div>

              {/* Current Context Card */}
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs">
                <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                  Current Database Values:
                </div>
                <div className="grid grid-cols-2 gap-3 text-[11px]">
                  <div className={`p-2.5 rounded-lg border ${alterTarget === 'WAREHOUSE' ? 'bg-indigo-50/50 border-indigo-200 ring-1 ring-indigo-300' : 'bg-white border-slate-200'}`}>
                    <div className="font-bold text-slate-800 flex items-center space-x-1">
                      <Warehouse className="w-3 h-3 text-slate-500" />
                      <span>Warehouse (Received):</span>
                    </div>
                    <div className="font-mono text-slate-700 mt-1.5 space-y-0.5">
                      <div>
                        CTN: <strong className={correctModalItem.receivedCartons === 0 && (correctModalItem.receivedCbm > 0 || correctModalItem.receivedWeight > 0) ? 'text-rose-600 font-bold' : 'text-slate-900'}>{correctModalItem.receivedCartons}</strong>
                      </div>
                      <div>
                        CBM: <strong className={correctModalItem.receivedCbm === 0 && (correctModalItem.receivedCartons > 0 || correctModalItem.receivedWeight > 0) ? 'text-rose-600 font-bold' : 'text-slate-900'}>{Number(correctModalItem.receivedCbm.toFixed(2))} m³</strong>
                      </div>
                      <div>
                        Weight: <strong className={correctModalItem.receivedWeight === 0 && (correctModalItem.receivedCartons > 0 || correctModalItem.receivedCbm > 0) ? 'text-rose-600 font-bold' : 'text-slate-900'}>{Number(correctModalItem.receivedWeight.toFixed(1))} kg</strong>
                      </div>
                    </div>
                  </div>

                  <div className={`p-2.5 rounded-lg border ${alterTarget === 'LOADING_PLAN' ? 'bg-indigo-50/50 border-indigo-200 ring-1 ring-indigo-300' : 'bg-white border-slate-200'}`}>
                    <div className="font-bold text-slate-800 flex items-center space-x-1">
                      <Ship className="w-3 h-3 text-slate-500" />
                      <span>Loading Plan (Loaded):</span>
                    </div>
                    <div className="font-mono text-slate-700 mt-1.5 space-y-0.5">
                      <div>
                        CTN: <strong className={correctModalItem.loadedCartons === 0 && (correctModalItem.loadedCbm > 0 || correctModalItem.loadedWeight > 0) ? 'text-rose-600 font-bold' : 'text-slate-900'}>{correctModalItem.loadedCartons}</strong>
                      </div>
                      <div>
                        CBM: <strong className={correctModalItem.loadedCbm === 0 && (correctModalItem.loadedCartons > 0 || correctModalItem.loadedWeight > 0) ? 'text-rose-600 font-bold' : 'text-slate-900'}>{Number(correctModalItem.loadedCbm.toFixed(2))} m³</strong>
                      </div>
                      <div>
                        Weight: <strong className={correctModalItem.loadedWeight === 0 && (correctModalItem.loadedCartons > 0 || correctModalItem.loadedCbm > 0) ? 'text-rose-600 font-bold' : 'text-slate-900'}>{Number(correctModalItem.loadedWeight.toFixed(1))} kg</strong>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Input Fields */}
              <div className="space-y-3">
                <div className="text-xs font-bold text-slate-800 flex items-center justify-between">
                  <span>Enter Corrected Values for {alterTarget === 'WAREHOUSE' ? 'Warehouse Entry' : 'Loading Plan Entry'}:</span>
                  <span className="text-[10px] text-indigo-600 font-normal">All 3 must be 0 OR all 3 positive</span>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {/* Cartons */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Cartons (CTN) *
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={editCtn}
                      onChange={(e) => setEditCtn(e.target.value)}
                      className={`w-full text-xs font-mono font-bold bg-white border rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 ${
                        isFormCtnZ && (!isFormCbmZ || !isFormWtZ)
                          ? 'border-rose-400 bg-rose-50/30 focus:ring-rose-500'
                          : 'border-slate-300 focus:ring-indigo-500'
                      }`}
                    />
                  </div>

                  {/* CBM */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      CBM (Volume m³) *
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={editCbm}
                      onChange={(e) => setEditCbm(e.target.value)}
                      className={`w-full text-xs font-mono font-bold bg-white border rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 ${
                        isFormCbmZ && (!isFormCtnZ || !isFormWtZ)
                          ? 'border-rose-400 bg-rose-50/30 focus:ring-rose-500'
                          : 'border-slate-300 focus:ring-indigo-500'
                      }`}
                    />
                  </div>

                  {/* Weight */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Gross Weight (KG) *
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={editWeight}
                      onChange={(e) => setEditWeight(e.target.value)}
                      className={`w-full text-xs font-mono font-bold bg-white border rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 ${
                        isFormWtZ && (!isFormCtnZ || !isFormCbmZ)
                          ? 'border-rose-400 bg-rose-50/30 focus:ring-rose-500'
                          : 'border-slate-300 focus:ring-indigo-500'
                      }`}
                    />
                  </div>
                </div>

                {/* Live Form Zero Discrepancy Alert */}
                {hasFormZeroException && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-start space-x-2 animate-in fade-in duration-100">
                    <AlertTriangle className="w-4 h-4 text-rose-600 mt-0.5 shrink-0" />
                    <div>
                      <span className="font-bold">Zero-Value Rule Violation: </span>
                      <span>
                        {isFormCtnZ && !isFormCbmZ && !isFormWtZ && "CTN is 0, but CBM and Weight are entered."}
                        {!isFormCtnZ && isFormCbmZ && !isFormWtZ && "CBM is 0, but CTN and Weight are entered."}
                        {!isFormCtnZ && !isFormCbmZ && isFormWtZ && "Weight is 0, but CTN and CBM are entered."}
                        {isFormCtnZ && !isFormCbmZ && isFormWtZ && "Only CBM is entered; CTN and Weight are 0."}
                        {isFormCtnZ && isFormCbmZ && !isFormWtZ && "Only Weight is entered; CTN and CBM are 0."}
                        {!isFormCtnZ && isFormCbmZ && isFormWtZ && "Only CTN is entered; CBM and Weight are 0."}
                        {" "}Please enter positive values for all three fields (or all 0 if void).
                      </span>
                    </div>
                  </div>
                )}

                {/* Remarks / Notes */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Sales Head Notes / Reason (Optional)
                  </label>
                  <input
                    type="text"
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="e.g. Corrected weight after physical re-measurement in warehouse"
                    className="w-full text-xs bg-white border border-slate-300 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              {/* Error Message */}
              {correctionError && (
                <div className="p-3 bg-red-50 border border-red-300 rounded-xl text-red-900 text-xs flex items-start space-x-2">
                  <ShieldAlert className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                  <span>{correctionError}</span>
                </div>
              )}

              {/* Success Message */}
              {correctionSuccessMsg && (
                <div className="p-3 bg-emerald-50 border border-emerald-300 rounded-xl text-emerald-900 text-xs flex items-center space-x-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-bold">{correctionSuccessMsg}</span>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end space-x-2.5">
              <button
                type="button"
                onClick={() => setCorrectModalItem(null)}
                disabled={savingCorrection}
                className="px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200 rounded-xl transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCorrection}
                disabled={savingCorrection || hasFormZeroException}
                className="px-4 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl shadow-md transition flex items-center space-x-1.5"
              >
                {savingCorrection ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    <span>Save & Alter Entry</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
