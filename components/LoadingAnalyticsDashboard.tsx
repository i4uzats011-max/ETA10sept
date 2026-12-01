'use client';

import React, { useEffect, useMemo, useState } from 'react';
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
} from 'chart.js';
import { Bar, Doughnut, Pie } from 'react-chartjs-2';
import {
  BarChart3,
  Clock,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  Warehouse,
  Boxes,
  Activity,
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
  Legend
);

type StatusFilter = 'ALL' | 'Loading' | 'In Transit' | 'Predicted' | 'Delivered';
type BasisFilter = 'cbm' | 'cartons' | 'weight';

interface LoadingAnalyticsDashboardProps {
  onOpenPredictorTab?: () => void;
}

export default function LoadingAnalyticsDashboard({ onOpenPredictorTab }: LoadingAnalyticsDashboardProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<any>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [basis, setBasis] = useState<BasisFilter>('cbm');

  const fetchAnalytics = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/ml/loading-plan?analytics=1');
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to load analytics');
      setData(json);
    } catch (err: any) {
      setError(err?.message || 'Failed to load analytics data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAnalytics();
  }, []);

  const whOverall = data?.warehouseRiskAnalysis?.overall;
  const byWarehouse: any[] = Array.isArray(data?.warehouseRiskAnalysis?.byWarehouse)
    ? data.warehouseRiskAnalysis.byWarehouse
    : [];
  const warehouseMovement: any[] = Array.isArray(data?.warehouseMovement) ? data.warehouseMovement : [];
  const allContainers: any[] = Array.isArray(data?.containersByStatus) ? data.containersByStatus : [];
  const statusCounts = data?.statusCounts || {};
  const lt = data?.loadingTimeStats || {};

  const filteredContainers = useMemo(() => {
    const list =
      statusFilter === 'ALL'
        ? allContainers
        : allContainers.filter((c) => c.statusBucket === statusFilter);
    return list.slice(0, 16);
  }, [allContainers, statusFilter]);

  const containerAggregatePies = useMemo(() => {
    const sumTier = (key: 'cbm' | 'cartons' | 'weight') => {
      let vr = 0, rk = 0, nm = 0, sf = 0;
      for (const c of filteredContainers) {
        const b = c.riskAnalysis?.[key];
        if (!b) continue;
        vr += Number(b.veryRisky || 0);
        rk += Number(b.risky || 0);
        nm += Number(b.normal || 0);
        sf += Number(b.safe || 0);
      }
      const tot = Math.max(0.0001, vr + rk + nm + sf);
      const pct = (x: number) => Math.round((x / tot) * 1000) / 10;
      return {
        veryRiskyPct: pct(vr),
        riskyPct: pct(rk),
        normalPct: pct(nm),
        safePct: pct(sf),
      };
    };
    const cbm = sumTier('cbm');
    const cartons = sumTier('cartons');
    const weight = sumTier('weight');
    const avg = (a: number, b: number, c: number) => Math.round(((a + b + c) / 3) * 10) / 10;
    const allMix = {
      veryRiskyPct: avg(cbm.veryRiskyPct, cartons.veryRiskyPct, weight.veryRiskyPct),
      riskyPct: avg(cbm.riskyPct, cartons.riskyPct, weight.riskyPct),
      normalPct: avg(cbm.normalPct, cartons.normalPct, weight.normalPct),
      safePct: avg(cbm.safePct, cartons.safePct, weight.safePct),
    };
    return { cbm, cartons, weight, allMix };
  }, [filteredContainers]);

  const whAllMixPie = useMemo(() => {
    const c = whOverall?.cbm || {};
    const t = whOverall?.cartons || {};
    const w = whOverall?.weight || {};
    const avg = (a: number, b: number, d: number) => Math.round((((a || 0) + (b || 0) + (d || 0)) / 3) * 10) / 10;
    return {
      veryRiskyPct: avg(c.veryRiskyPct, t.veryRiskyPct, w.veryRiskyPct),
      riskyPct: avg(c.riskyPct, t.riskyPct, w.riskyPct),
      normalPct: avg(c.normalPct, t.normalPct, w.normalPct),
      safePct: avg(c.safePct, t.safePct, w.safePct),
    };
  }, [whOverall]);

  const renderRiskPieCard = (
    title: string,
    slice: { veryRiskyPct?: number; riskyPct?: number; normalPct?: number; safePct?: number }
  ) => (
    <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs space-y-2">
      <h5 className="text-[11px] font-black text-slate-800 text-center">{title}</h5>
      <div className="h-52">
        <Pie
          data={{
            labels: [
              `Very Risky (${slice.veryRiskyPct ?? 0}%)`,
              `Risky (${slice.riskyPct ?? 0}%)`,
              `Normal (${slice.normalPct ?? 0}%)`,
              `Safe (${slice.safePct ?? 0}%)`,
            ],
            datasets: [
              {
                data: [
                  slice.veryRiskyPct ?? 0,
                  slice.riskyPct ?? 0,
                  slice.normalPct ?? 0,
                  slice.safePct ?? 0,
                ],
                backgroundColor: [
                  'rgba(225, 29, 72, 0.90)',
                  'rgba(249, 115, 22, 0.88)',
                  'rgba(234, 179, 8, 0.85)',
                  'rgba(16, 185, 129, 0.88)',
                ],
                borderWidth: 2,
              },
            ],
          }}
          options={{
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 9 } } } },
          }}
        />
      </div>
    </div>
  );

  const basisLabel = basis === 'cbm' ? 'CBM %' : basis === 'cartons' ? 'Carton %' : 'Weight (KG) %';

  if (loading && !data) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-sm">
        <RefreshCw className="w-8 h-8 animate-spin text-indigo-600 mx-auto mb-3" />
        <p className="text-sm font-bold text-slate-700">
          Analyzing Warehouse Risk Tiers, Container Statuses &amp; Loading Elapsed Time Statistics...
        </p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-2xl p-6 text-center space-y-3">
        <p className="text-sm font-bold text-rose-900">{error}</p>
        <button
          type="button"
          onClick={fetchAnalytics}
          className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold"
        >
          Retry
        </button>
      </div>
    );
  }

  const ovBasis = whOverall?.[basis] || {};

  return (
    <div className="space-y-6">
      {/* Header Control Bar */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl p-5 shadow-lg border border-indigo-800/40 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="w-11 h-11 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center shrink-0">
              <BarChart3 className="w-6 h-6 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-base font-black tracking-tight">
                Warehouse, Container Risk &amp; Business Performance Charts Dashboard
              </h3>
              <p className="text-xs text-slate-300 mt-0.5">
                4 Risk Tiers (<strong>Very Risky</strong> &bull; <strong>Risky</strong> &bull; <strong>Normal</strong> &bull; <strong>Safe</strong>) across CBM, Cartons &amp; Weight, all Container Statuses, and Statistical Loading Time (Mean / Min / Max / StdDev &amp; Std Error).
              </p>
            </div>
          </div>

          <div className="flex items-center flex-wrap gap-2">
            {onOpenPredictorTab && (
              <button
                type="button"
                onClick={onOpenPredictorTab}
                className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold shadow transition"
              >
                Open Make New Loading Plan
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={fetchAnalytics}
              className="flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh Charts</span>
            </button>
          </div>
        </div>

        {/* Filter Controls: Container Status + Risk Basis (CBM / Carton / Weight) */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-white/10">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 font-bold mr-1">
              Container Status:
            </span>
            {([
              { key: 'ALL', label: `All (${allContainers.length})` },
              { key: 'Loading', label: `In Loading (${statusCounts.Loading || 0})` },
              { key: 'In Transit', label: `In Transit (${statusCounts['In Transit'] || 0})` },
              { key: 'Predicted', label: `Predicted (${statusCounts.Predicted || 0})` },
              { key: 'Delivered', label: `Delivered (${statusCounts.Delivered || 0})` },
            ] as Array<{ key: StatusFilter; label: string }>).map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setStatusFilter(s.key)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  statusFilter === s.key
                    ? 'bg-emerald-500 text-slate-950 shadow'
                    : 'bg-white/10 text-slate-200 hover:bg-white/20'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 font-bold mr-1">
              Risk Metric Basis:
            </span>
            {([
              { key: 'cbm', label: 'CBM Basis (m³)' },
              { key: 'cartons', label: 'Carton Basis (CTN)' },
              { key: 'weight', label: 'Weight Basis (KG)' },
            ] as Array<{ key: BasisFilter; label: string }>).map((b) => (
              <button
                key={b.key}
                type="button"
                onClick={() => setBasis(b.key)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                  basis === b.key
                    ? 'bg-indigo-500 text-white shadow'
                    : 'bg-white/10 text-slate-200 hover:bg-white/20'
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* SECTION 1: Warehouse Space Utilization & 4-Tier Risk Breakdown Across CBM, Cartons & Weight */}
      <div className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs">
            <div className="text-[10px] font-black uppercase text-slate-400">WH Balance Space</div>
            <div className="text-xl font-black text-indigo-700 font-mono">{whOverall?.totalCbm || 0} m³</div>
            <div className="text-[10px] text-slate-500 font-semibold">
              ~{whOverall?.containersNeededBy68Cbm || 0} x 40ft (68 CBM)
            </div>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs">
            <div className="text-[10px] font-black uppercase text-slate-400">WH Balance Weight</div>
            <div className="text-xl font-black text-emerald-700 font-mono">
              {((whOverall?.totalWeightKg || 0) / 1000).toFixed(1)}t
            </div>
            <div className="text-[10px] text-slate-500 font-semibold">
              ~{whOverall?.containersNeededBy28Ton || 0} x 40ft (28t) • {whOverall?.totalCartons?.toLocaleString() || 0} CTN
            </div>
          </div>
          <div className="bg-rose-50 rounded-2xl border border-rose-200 p-3.5 shadow-xs">
            <div className="text-[10px] font-black uppercase text-rose-700">Very Risky ({basisLabel})</div>
            <div className="text-xl font-black text-rose-900 font-mono">{ovBasis.veryRiskyPct ?? 0}%</div>
            <div className="text-[10px] text-rose-700 font-semibold">
              CBM {whOverall?.cbm?.veryRiskyPct ?? 0}% • CTN {whOverall?.cartons?.veryRiskyPct ?? 0}% • WT {whOverall?.weight?.veryRiskyPct ?? 0}%
            </div>
          </div>
          <div className="bg-orange-50 rounded-2xl border border-orange-200 p-3.5 shadow-xs">
            <div className="text-[10px] font-black uppercase text-orange-700">Risky ({basisLabel})</div>
            <div className="text-xl font-black text-orange-900 font-mono">{ovBasis.riskyPct ?? 0}%</div>
            <div className="text-[10px] text-orange-700 font-semibold">
              CBM {whOverall?.cbm?.riskyPct ?? 0}% • CTN {whOverall?.cartons?.riskyPct ?? 0}% • WT {whOverall?.weight?.riskyPct ?? 0}%
            </div>
          </div>
          <div className="bg-amber-50 rounded-2xl border border-amber-200 p-3.5 shadow-xs">
            <div className="text-[10px] font-black uppercase text-amber-700">Normal Goods ({basisLabel})</div>
            <div className="text-xl font-black text-amber-900 font-mono">{ovBasis.normalPct ?? 0}%</div>
            <div className="text-[10px] text-amber-700 font-semibold">
              CBM {whOverall?.cbm?.normalPct ?? 0}% • CTN {whOverall?.cartons?.normalPct ?? 0}% • WT {whOverall?.weight?.normalPct ?? 0}%
            </div>
          </div>
          <div className="bg-emerald-50 rounded-2xl border border-emerald-200 p-3.5 shadow-xs">
            <div className="text-[10px] font-black uppercase text-emerald-700">Safe Goods ({basisLabel})</div>
            <div className="text-xl font-black text-emerald-900 font-mono">{ovBasis.safePct ?? 0}%</div>
            <div className="text-[10px] text-emerald-700 font-semibold">
              CBM {whOverall?.cbm?.safePct ?? 0}% • CTN {whOverall?.cartons?.safePct ?? 0}% • WT {whOverall?.weight?.safePct ?? 0}%
            </div>
          </div>
        </div>

        {/* 4 Warehouse Risk Pie Charts: CBM %, Carton %, Weight %, and All Mix % */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {renderRiskPieCard('Warehouse Pie: CBM Basis (%)', whOverall?.cbm || {})}
          {renderRiskPieCard('Warehouse Pie: Carton (CTN) Basis (%)', whOverall?.cartons || {})}
          {renderRiskPieCard('Warehouse Pie: Weight (KG) Basis (%)', whOverall?.weight || {})}
          {renderRiskPieCard('Warehouse Pie: All Mix Avg (%)', whAllMixPie)}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Warehouse Chart: Weight (Tons) vs Volume (CBM) Dual Axis */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2">
            <h4 className="text-xs font-black text-slate-900 flex items-center space-x-1.5">
              <Warehouse className="w-4 h-4 text-indigo-600" />
              <span>Warehouse Weight (Tons) vs Space Volume (CBM)</span>
            </h4>
            <div className="h-64">
              <Bar
                data={{
                  labels: byWarehouse.map((w) => w.warehouse),
                  datasets: [
                    {
                      label: 'Balance Space Volume (CBM)',
                      data: byWarehouse.map((w) => w.totalCbm),
                      backgroundColor: 'rgba(79, 70, 229, 0.85)',
                      borderRadius: 5,
                      yAxisID: 'y',
                    },
                    {
                      label: 'Balance Weight (Tons)',
                      data: byWarehouse.map((w) => Math.round((w.totalWeightKg / 1000) * 100) / 100),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                      borderRadius: 5,
                      yAxisID: 'y1',
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: {
                    y: { type: 'linear', position: 'left', beginAtZero: true, title: { display: true, text: 'CBM (m³)' } },
                    y1: { type: 'linear', position: 'right', beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: 'Weight (Tons)' } },
                  },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>

          {/* Warehouse Movement Chart: How many days goods take to load per warehouse */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2">
            <h4 className="text-xs font-black text-slate-900 flex items-center space-x-1.5">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <span>Warehouse Movement: Days Taken to Load Goods &amp; Wait Age</span>
            </h4>
            <div className="h-64">
              <Bar
                data={{
                  labels: warehouseMovement.map((m) => `${m.warehouse} (${m.loadedSamplesCount} ld / ${m.waitingCount} bal)`),
                  datasets: [
                    {
                      label: 'Min Days to Load',
                      data: warehouseMovement.map((m) => m.minDaysToLoad),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                    },
                    {
                      label: 'Avg Days to Load',
                      data: warehouseMovement.map((m) => m.avgDaysToLoad),
                      backgroundColor: 'rgba(59, 130, 246, 0.85)',
                    },
                    {
                      label: 'Max Days to Load',
                      data: warehouseMovement.map((m) => m.maxDaysToLoad),
                      backgroundColor: 'rgba(245, 158, 11, 0.85)',
                    },
                    {
                      label: 'Current Balance Wait Avg Days',
                      data: warehouseMovement.map((m) => m.waitingAvgDays),
                      backgroundColor: 'rgba(139, 92, 246, 0.82)',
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

      {/* SECTION 2: Container-Wise Pie Charts + Weight vs CBM + Risk Analysis Across ALL Statuses */}
      <div className="space-y-4">
        {/* 4 Container Pie Charts: CBM %, Carton %, Weight %, and All Mix % */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {renderRiskPieCard(`Containers [${statusFilter}] Pie: CBM %`, containerAggregatePies.cbm)}
          {renderRiskPieCard(`Containers [${statusFilter}] Pie: Carton %`, containerAggregatePies.cartons)}
          {renderRiskPieCard(`Containers [${statusFilter}] Pie: Weight %`, containerAggregatePies.weight)}
          {renderRiskPieCard(`Containers [${statusFilter}] Pie: All Mix %`, containerAggregatePies.allMix)}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Container Actual Weight (Tons) vs Volume (CBM) Dual-Axis */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-900">
                Container Weight (Tons) vs Space Volume (CBM) [{statusFilter}]
              </h4>
              <span className="text-[10px] font-mono text-slate-500">Target: 68 CBM / 28t</span>
            </div>
            <div className="h-64">
              <Bar
                data={{
                  labels: filteredContainers.map((c) => c.container),
                  datasets: [
                    {
                      label: 'Volume (CBM)',
                      data: filteredContainers.map((c) => c.riskAnalysis?.totalCbm || 0),
                      backgroundColor: 'rgba(79, 70, 229, 0.85)',
                      borderRadius: 4,
                      yAxisID: 'y',
                    },
                    {
                      label: 'Weight (Tons)',
                      data: filteredContainers.map((c) => Math.round(((c.riskAnalysis?.totalWeightKg || 0) / 1000) * 100) / 100),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                      borderRadius: 4,
                      yAxisID: 'y1',
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: {
                    y: { type: 'linear', position: 'left', beginAtZero: true, title: { display: true, text: 'CBM (m³)' } },
                    y1: { type: 'linear', position: 'right', beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: 'Weight (Tons)' } },
                  },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>

          {/* Space % vs Weight % Utilization */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-900">
                Container Space (% of 68 CBM) vs Weight (% of 28 Ton) [{statusFilter}]
              </h4>
              <span className="text-[10px] font-mono text-slate-500">{filteredContainers.length} containers</span>
            </div>
            <div className="h-64">
              <Bar
                data={{
                  labels: filteredContainers.map((c) => `${c.container} [${c.statusBucket === 'In Transit' ? 'TR' : c.statusBucket === 'Loading' ? 'LD' : c.statusBucket === 'Predicted' ? 'PR' : 'DL'}]`),
                  datasets: [
                    {
                      label: 'Space Utilization (% of 68 CBM)',
                      data: filteredContainers.map((c) => c.spaceUtilPct),
                      backgroundColor: 'rgba(79, 70, 229, 0.85)',
                      borderRadius: 4,
                    },
                    {
                      label: 'Weight Utilization (% of 28 Ton)',
                      data: filteredContainers.map((c) => c.weightUtilPct),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                      borderRadius: 4,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: { y: { beginAtZero: true, max: 115, ticks: { callback: (v) => `${v}%` } } },
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 2B: Container-by-Container 4-Tier Risk Stacked Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-1 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-black text-slate-900">
              Every Container: Very Risky, Risky, Normal &amp; Safe ({basisLabel})
            </h4>
            <span className="text-[10px] font-mono text-slate-500">100% Stacked</span>
          </div>
          <div className="h-72">
            <Bar
              data={{
                labels: filteredContainers.map((c) => `${c.container} [${c.statusBucket === 'In Transit' ? 'TR' : c.statusBucket === 'Loading' ? 'LD' : c.statusBucket === 'Predicted' ? 'PR' : 'DL'}]`),
                datasets: [
                  {
                    label: 'Safe Goods %',
                    data: filteredContainers.map((c) => c.riskAnalysis?.[basis]?.safePct ?? 0),
                    backgroundColor: 'rgba(16, 185, 129, 0.88)',
                  },
                  {
                    label: 'Normal Goods %',
                    data: filteredContainers.map((c) => c.riskAnalysis?.[basis]?.normalPct ?? 0),
                    backgroundColor: 'rgba(234, 179, 8, 0.88)',
                  },
                  {
                    label: 'Risky Goods %',
                    data: filteredContainers.map((c) => c.riskAnalysis?.[basis]?.riskyPct ?? 0),
                    backgroundColor: 'rgba(249, 115, 22, 0.88)',
                  },
                  {
                    label: 'Very Risky Goods %',
                    data: filteredContainers.map((c) => c.riskAnalysis?.[basis]?.veryRiskyPct ?? 0),
                    backgroundColor: 'rgba(225, 29, 72, 0.92)',
                  },
                ],
              }}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                  x: { stacked: true },
                  y: { stacked: true, beginAtZero: true, max: 100, ticks: { callback: (v) => `${v}%` } },
                },
                plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 10 } } } },
              }}
            />
          </div>
        </div>
      </div>

      {/* Chart 6: Combined Container Risk % & Avg Risk Score */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-black text-slate-900">
            6. Total Risky Share (Very Risky + Risky {basisLabel}) &amp; Customs Risk Score per Container
          </h4>
          <span className="text-[10px] font-mono text-rose-700">Includes In Loading, In Transit &amp; Predicted</span>
        </div>
        <div className="h-64">
          <Bar
            data={{
              labels: filteredContainers.map((c) => `${c.container} (${c.statusBucket})`),
              datasets: [
                {
                  label: `Combined Risk % (${basisLabel})`,
                  data: filteredContainers.map((c) => c.riskAnalysis?.[basis]?.combinedRiskPct ?? 0),
                  backgroundColor: filteredContainers.map((c) => {
                    const v = c.riskAnalysis?.[basis]?.combinedRiskPct ?? 0;
                    return v >= 45 ? 'rgba(225, 29, 72, 0.88)' : v >= 25 ? 'rgba(249, 115, 22, 0.85)' : 'rgba(16, 185, 129, 0.85)';
                  }),
                  borderRadius: 5,
                },
                {
                  label: 'Avg Container Risk Score (0-100)',
                  data: filteredContainers.map((c) => c.avgRiskScore || 0),
                  backgroundColor: 'rgba(99, 102, 241, 0.72)',
                  borderRadius: 5,
                },
              ],
            }}
            options={{
              responsive: true,
              maintainAspectRatio: false,
              scales: { y: { beginAtZero: true, max: 100, ticks: { callback: (v) => `${v}%` } } },
              plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 10 } } } },
            }}
          />
        </div>
      </div>

      {/* SECTION 3: Loading Elapsed Time Business Performance (Mean, Min, Max, StdDev & StdDev Error Receipt Counts) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <Clock className="w-4 h-4 text-indigo-600" />
              <span>Loading Elapsed Time Performance &amp; Statistical Deviation Analysis</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              Receipt-level loading turnaround from warehouse receipt date to container loading date across{' '}
              <strong>{lt.totalSampleReceipts || 0}</strong> loaded receipts + current balance stock wait age.
            </p>
          </div>
          <div className="text-[11px] font-mono font-bold text-slate-600 bg-slate-100 px-3 py-1.5 rounded-xl">
            Waiting WH Stock: Avg {lt.waitingStockAge?.avgDays ?? 0}d • Min {lt.waitingStockAge?.minDays ?? 0}d • Max {lt.waitingStockAge?.maxDays ?? 0}d (±{lt.waitingStockAge?.stdDevDays ?? 0}d)
          </div>
        </div>

        {/* Statistical KPI Cards (Mean, Min, Max, StdDev, Std Error Outliers + Receipt Counts) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-indigo-50 rounded-xl p-3 border border-indigo-200">
            <div className="text-[10px] font-black uppercase text-indigo-700">Average Load Time (μ)</div>
            <div className="text-xl font-black text-indigo-950 font-mono">{lt.avgDays ?? 0} d</div>
            <div className="text-[10px] text-indigo-800 font-semibold">
              {lt.avgNearBandReceiptCount || 0} receipts within μ±3d
            </div>
          </div>
          <div className="bg-emerald-50 rounded-xl p-3 border border-emerald-200">
            <div className="text-[10px] font-black uppercase text-emerald-700">Minimum Time</div>
            <div className="text-xl font-black text-emerald-950 font-mono">{lt.minDays ?? 0} d</div>
            <div className="text-[10px] text-emerald-800 font-semibold">
              {lt.minExactReceiptCount || 0} exact • {lt.minNearBandReceiptCount || 0} in 0–{Number(lt.minDays ?? 0) + 2}d
            </div>
          </div>
          <div className="bg-amber-50 rounded-xl p-3 border border-amber-200">
            <div className="text-[10px] font-black uppercase text-amber-700">Maximum Time</div>
            <div className="text-xl font-black text-amber-950 font-mono">{lt.maxDays ?? 0} d</div>
            <div className="text-[10px] text-amber-800 font-semibold">
              {lt.maxExactReceiptCount || 0} exact • {lt.maxOutlierReceiptCount || 0} &gt;μ+1σ
            </div>
          </div>
          <div className="bg-violet-50 rounded-xl p-3 border border-violet-200">
            <div className="text-[10px] font-black uppercase text-violet-700">Std Deviation (σ)</div>
            <div className="text-xl font-black text-violet-950 font-mono">±{lt.stdDevDays ?? 0} d</div>
            <div className="text-[10px] text-violet-800 font-semibold">
              Std Error: ±{lt.stdErrorDays ?? 0} d
            </div>
          </div>
          <div className="bg-cyan-50 rounded-xl p-3 border border-cyan-200">
            <div className="text-[10px] font-black uppercase text-cyan-700">Within ±1σ Normal</div>
            <div className="text-xl font-black text-cyan-950 font-mono">{lt.withinOneSigmaCount || 0} rcpts</div>
            <div className="text-[10px] text-cyan-800 font-semibold">
              {lt.withinOneSigmaPct ?? 0}% of all loaded receipts
            </div>
          </div>
          <div className="bg-rose-50 rounded-xl p-3 border border-rose-200">
            <div className="text-[10px] font-black uppercase text-rose-700">StdDev Error (&gt;μ+1σ)</div>
            <div className="text-xl font-black text-rose-950 font-mono">{lt.aboveOneSigmaErrorCount || 0} rcpts</div>
            <div className="text-[10px] text-rose-800 font-semibold">
              {lt.stdDevErrorOutlierCount || 0} critical (&gt;μ+2σ) • {lt.aboveOneSigmaErrorPct ?? 0}%
            </div>
          </div>
        </div>

        {/* Loading Time Charts (7: Histogram + 8: Per-Container Min/Avg/Max/StdDev + 9: StdDev Error Bands) */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">
              7. Receipt Count Distribution by Loading Days
            </h5>
            <div className="h-60">
              <Bar
                data={{
                  labels: (lt.histogram || []).map((h: any) => h.label),
                  datasets: [
                    {
                      label: 'No. of Receipts Loaded',
                      data: (lt.histogram || []).map((h: any) => h.receiptCount),
                      backgroundColor: 'rgba(79, 70, 229, 0.85)',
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
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">
              8. Std Deviation (σ) Error Receipt Bands
            </h5>
            <div className="h-60">
              <Doughnut
                data={{
                  labels: [
                    `Fast Early (< μ-1σ): ${lt.earlyFastCount || 0}`,
                    `Normal Band (μ±1σ): ${lt.withinOneSigmaCount || 0}`,
                    `Slow (+1σ..+2σ): ${lt.elevatedSlowCount || 0}`,
                    `StdDev Outlier (>μ+2σ): ${lt.stdDevErrorOutlierCount || 0}`,
                  ],
                  datasets: [
                    {
                      data: [
                        lt.earlyFastCount || 0,
                        lt.withinOneSigmaCount || 0,
                        lt.elevatedSlowCount || 0,
                        lt.stdDevErrorOutlierCount || 0,
                      ],
                      backgroundColor: [
                        'rgba(16, 185, 129, 0.88)',
                        'rgba(59, 130, 246, 0.85)',
                        'rgba(245, 158, 11, 0.88)',
                        'rgba(225, 29, 72, 0.92)',
                      ],
                      borderWidth: 2,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
                }}
              />
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
            <h5 className="text-xs font-black text-slate-800">
              9. Container-Wise Min / Avg / Max Days &amp; StdDev (σ)
            </h5>
            <div className="h-60">
              <Bar
                data={{
                  labels: filteredContainers.map((c) => c.container),
                  datasets: [
                    {
                      label: 'Min Days',
                      data: filteredContainers.map((c) => c.minDaysToLoad || 0),
                      backgroundColor: 'rgba(16, 185, 129, 0.85)',
                    },
                    {
                      label: 'Avg Days',
                      data: filteredContainers.map((c) => c.avgDaysToLoad || 0),
                      backgroundColor: 'rgba(59, 130, 246, 0.85)',
                    },
                    {
                      label: 'Max Days',
                      data: filteredContainers.map((c) => c.maxDaysToLoad || 0),
                      backgroundColor: 'rgba(245, 158, 11, 0.85)',
                    },
                    {
                      label: 'StdDev (σ)',
                      data: filteredContainers.map((c) => c.stdDevDays || 0),
                      backgroundColor: 'rgba(139, 92, 246, 0.85)',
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
    </div>
  );
}
