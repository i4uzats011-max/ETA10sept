'use client';

import React, { useState, useEffect } from 'react';
import {
  Ship,
  Calendar,
  CheckCircle2,
  AlertTriangle,
  Download,
  RefreshCw,
  Clock,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  AlertCircle,
  ExternalLink,
  MapPin,
  Check,
  Truck,
  Anchor,
  Box,
} from 'lucide-react';

interface IRemarkItem {
  date: string;
  remark: string;
}

interface IComparisonRow {
  containerId: string;
  internalContainer: string;
  actualContainerNumber: string;
  blNumber: string;
  dbLoadingDate: string;
  agentLoadingDate: string;
  dbShippingLine: string;
  agentShippingLine: string;
  dbPortDate: string;
  agentPortDate: string;
  dbDestinationPort: string;
  agentDestinationPort: string;
  seaPortName: string;
  dryPortName: string;
  ldbFound?: boolean;
  ldbLocation?: string;
  ldbStatus?: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' | 'NOT_FOUND';
  ldbMessage?: string;
  dbEta: string;
  suggestedEta: string;
  varianceDays: number;
  remarksTimeline: IRemarkItem[];
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  failureReason?: string;
  remarksAutoSynced?: boolean;
  isConfirmed?: boolean;
  mlPredictedPortDate?: string;
  mlPredictedEta?: string;
  mlConfidence?: number;
  mlNewsRiskScore?: number;
  mlMethod?: string;
}

interface IFailureItem {
  containerNumber: string;
  internalContainer: string;
  reason: string;
  timestamp: string;
}

export default function ContainerTrackingAgentComparison() {
  const [loading, setLoading] = useState(false);
  const [runningAgent, setRunningAgent] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [retryingContainer, setRetryingContainer] = useState<string | null>(null);
  const [data, setData] = useState<IComparisonRow[]>([]);
  const [failures, setFailures] = useState<IFailureItem[]>([]);
  const [runInfo, setRunInfo] = useState<{ runAt: string; window: string } | null>(null);
  const [showFailureModal, setShowFailureModal] = useState(false);
  const [expandedRemarks, setExpandedRemarks] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
  const [copiedContainer, setCopiedContainer] = useState<string | null>(null);

  const handleOpenLdb = (cntrNo: string) => {
    if (cntrNo && typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(cntrNo);
      setCopiedContainer(cntrNo);
      setTimeout(() => setCopiedContainer(null), 3000);
    }
    window.open('https://ldb.co.in/ldb/containersearch', '_blank', 'noopener,noreferrer');
  };

  const fetchComparisonData = async (force = false) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/tracking-agent${force ? '?force=true' : ''}`);
      const json = await res.json();
      if (json.success) {
        setData(json.results || []);
        setFailures(json.failureList || []);
        setRunInfo({ runAt: json.runAt, window: json.window });
      }
    } catch (err) {
      console.error('Error loading comparison data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchComparisonData();
  }, []);

  const handleRunAgentNow = async () => {
    setRunningAgent(true);
    try {
      const res = await fetch('/api/admin/tracking-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run-now' }),
      });
      const json = await res.json();
      if (json.success) {
        setData(json.results || []);
        setFailures(json.failureList || []);
        setRunInfo({ runAt: json.runAt, window: json.window });
      }
    } catch (err) {
      console.error('Error running tracking agent:', err);
    } finally {
      setRunningAgent(false);
    }
  };

  const handleConfirmPortDate = async (row: IComparisonRow) => {
    setConfirmingId(row.containerId);
    try {
      const res = await fetch('/api/admin/tracking-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm-port-date',
          containerId: row.containerId,
          portDate: row.agentPortDate,
          remarks: row.remarksTimeline,
          updates: {
            loadingDate: row.agentLoadingDate,
            shippingLine: row.agentShippingLine,
            destinationPort: row.agentDestinationPort,
          },
        }),
      });
      const json = await res.json();
      if (json.success) {
        setData((prev) =>
          prev.map((item) =>
            item.containerId === row.containerId
              ? {
                  ...item,
                  isConfirmed: true,
                  dbPortDate: row.agentPortDate,
                  dbEta: json.newEta || row.suggestedEta,
                }
              : item
          )
        );
      } else {
        alert(json.error || 'Failed to save Port Date & ETA');
      }
    } catch (err) {
      console.error('Confirmation error:', err);
    } finally {
      setConfirmingId(null);
    }
  };

  const handleRetrySingle = async (containerIdent: string) => {
    setRetryingContainer(containerIdent);
    try {
      const res = await fetch('/api/admin/tracking-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retry-single', containerNumber: containerIdent }),
      });
      const json = await res.json();
      if (json.success) {
        setData(json.results || []);
        setFailures(json.failureList || []);
      } else {
        alert(json.error || 'Failed to re-track container');
      }
    } catch (err: any) {
      console.error('Error retrying container tracking:', err);
      alert('Network or server error while retrying container');
    } finally {
      setRetryingContainer(null);
    }
  };

  const toggleRemarks = (id: string) => {
    setExpandedRemarks((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  // Helper to determine if dates match between DB and Agent
  const isRowDateMatched = (row: IComparisonRow) => {
    if (row.isConfirmed) return true;
    const db = (row.dbPortDate || '').trim();
    const agent = (row.agentPortDate || '').trim();
    if (!db || db === '—' || db === 'Pending') return false;
    if (!agent || agent === '—' || agent === 'Pending' || agent === 'FAILED') return false;
    return db === agent || row.varianceDays === 0;
  };

  const filtered = data.filter((row) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (row.internalContainer && row.internalContainer.toLowerCase().includes(q)) ||
      (row.actualContainerNumber && row.actualContainerNumber.toLowerCase().includes(q)) ||
      (row.blNumber && row.blNumber.toLowerCase().includes(q)) ||
      (row.dbShippingLine && row.dbShippingLine.toLowerCase().includes(q)) ||
      (row.agentShippingLine && row.agentShippingLine.toLowerCase().includes(q)) ||
      (row.dryPortName && row.dryPortName.toLowerCase().includes(q)) ||
      (row.seaPortName && row.seaPortName.toLowerCase().includes(q))
    );
  });

  // Sort: Mismatches at the TOP with Confirm button; Matched at the BOTTOM (auto-green, no confirm button)
  const sortedRows = [...filtered].sort((a, b) => {
    const aMatched = isRowDateMatched(a);
    const bMatched = isRowDateMatched(b);

    // 1. Mismatched rows (needs review) stay at the top
    if (!aMatched && bMatched) return -1;
    if (aMatched && !bMatched) return 1;

    // 2. Failed rows at the very bottom
    if (a.status === 'FAILED' && b.status !== 'FAILED') return 1;
    if (a.status !== 'FAILED' && b.status === 'FAILED') return -1;

    // 3. Keep consistent container ordering
    return (a.internalContainer || '').localeCompare(b.internalContainer || '', undefined, { numeric: true });
  });

  const failureRows = data.filter((r) => r.status === 'FAILED');

  return (
    <div className="space-y-4 animate-fadeIn">
      {/* Header Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 text-white shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5">
            <div className="p-2 bg-blue-600/20 text-blue-400 rounded-xl border border-blue-500/30">
              <Ship className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base sm:text-lg tracking-wide flex items-center gap-2">
                <span>Container Tracking Agent &amp; Comparison Hub</span>
                <span className="text-[10px] font-mono px-2 py-0.5 bg-emerald-500/20 text-emerald-300 rounded-full border border-emerald-400/30">
                  ETA = Port Date + 10 Days
                </span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                4-Point Comparison: Loading Date • Shipping Line • Destination Port Date • Dry Port Clearance. All milestones auto-synced to remarks.
              </p>
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="https://ldb.co.in/ldb/containersearch"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-xl transition border border-slate-700 shadow-xs"
            title="Open Indian Railway Logistics Data Bank (LDB) Portal"
          >
            <span>🚆 Indian Railway (LDB)</span>
            <ExternalLink className="w-3 h-3 text-slate-400" />
          </a>

          <a
            href="/api/admin/tracking-agent?action=export-excel"
            download
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition shadow-xs"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Excel Export</span>
          </a>

          <button
            type="button"
            onClick={handleRunAgentNow}
            disabled={runningAgent}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningAgent ? 'animate-spin' : ''}`} />
            <span>{runningAgent ? 'Scraping...' : 'Run Agent Now'}</span>
          </button>
        </div>
      </div>

      {/* KPI Cards / Failure Status */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Active</span>
          <div className="text-xl font-black text-slate-900 mt-1">{data.length} Containers</div>
        </div>
        <div className="bg-white border border-amber-200 rounded-xl p-3.5 shadow-2xs bg-amber-50/30">
          <span className="text-[11px] font-semibold text-amber-700 uppercase tracking-wider flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
            <span>Mismatches (Top)</span>
          </span>
          <div className="text-xl font-black text-amber-700 mt-1">
            {data.filter((r) => !isRowDateMatched(r) && r.status !== 'FAILED').length} Needs Review
          </div>
        </div>
        <div className="bg-white border border-emerald-200 rounded-xl p-3.5 shadow-2xs bg-emerald-50/30">
          <span className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wider flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            <span>Matched (Auto-Green)</span>
          </span>
          <div className="text-xl font-black text-emerald-700 mt-1">
            {data.filter((r) => isRowDateMatched(r)).length} Containers
          </div>
        </div>
        <div
          onClick={() => setShowFailureModal(true)}
          className={`border rounded-xl p-3.5 cursor-pointer transition shadow-2xs ${
            failureRows.length > 0 || failures.length > 0
              ? 'bg-rose-50/60 border-rose-200 hover:border-rose-400'
              : 'bg-white border-slate-200'
          }`}
        >
          <span className="text-[11px] font-semibold text-rose-600 uppercase tracking-wider flex items-center justify-between">
            <span>Agent Failure Report</span>
            <span className="underline text-[10px] font-bold">View</span>
          </span>
          <div className="text-xl font-black text-rose-600 mt-1">
            {Math.max(failureRows.length, failures.length)} Failed
          </div>
        </div>
      </div>

      {/* Inline Agent Failure Report Notice */}
      {(failureRows.length > 0 || failures.length > 0) && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3.5 text-xs text-rose-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>
              <strong>Agent Failure Report:</strong> {Math.max(failureRows.length, failures.length)} container(s) encountered portal timeouts or missing tracking milestones.
            </span>
          </div>
          <button
            onClick={() => setShowFailureModal(true)}
            className="px-2.5 py-1 bg-rose-600 text-white rounded-lg font-bold text-[11px] hover:bg-rose-700 transition shrink-0"
          >
            Open Failure Report
          </button>
        </div>
      )}

      {/* Filter & Search Toolbar */}
      <div className="flex items-center justify-between gap-3 bg-white p-3 rounded-xl border border-slate-200 shadow-2xs">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by Container Alias, Actual No, Line, Sea Port, or Dry Port..."
          className="flex-1 text-xs px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          onClick={() => fetchComparisonData(false)}
          disabled={loading}
          className="p-2 text-slate-500 hover:text-slate-900 rounded-lg transition"
          title="Refresh Table"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Main 4-Parameter Comparison Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200">
              <tr>
                <th className="py-3 px-3">Container Info</th>
                <th className="py-3 px-3 bg-slate-50">1. Loading Date (DB vs Agent)</th>
                <th className="py-3 px-3">2. Shipping Line (DB vs Agent)</th>
                <th className="py-3 px-3 bg-amber-50/70 text-amber-900">3. Dest. Port Date (DB vs Agent)</th>
                <th className="py-3 px-3 bg-teal-50/70 text-teal-900">4. Dest. Port Name (Sea ➔ Dry Port)</th>
                <th className="py-3 px-3 bg-blue-50/70 text-blue-900">ETA (+10d Buffer)</th>
                <th className="py-3 px-3">Milestone Timeline</th>
                <th className="py-3 px-3 text-center">Status</th>
                <th className="py-3 px-3 text-center">Confirm &amp; Save</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {sortedRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400 text-xs">
                    No active in-transit containers found.
                  </td>
                </tr>
              ) : (
                sortedRows.map((row) => {
                  const isExpanded = Boolean(expandedRemarks[row.containerId]);
                  const isFailed = row.status === 'FAILED';
                  const isMatched = isRowDateMatched(row);

                  return (
                    <React.Fragment key={row.containerId}>
                      <tr className={`hover:bg-slate-50 transition ${isFailed ? 'bg-rose-50/30' : !isMatched ? 'bg-amber-50/20' : ''}`}>
                        {/* Container Info */}
                        <td className="py-3 px-3">
                          <div className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                            <span>{row.internalContainer}</span>
                            {!isMatched && !isFailed && (
                              <span className="text-[9px] px-1 py-0.2 bg-amber-100 text-amber-900 font-bold rounded border border-amber-300">
                                Review
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-indigo-700 font-semibold">{row.actualContainerNumber}</div>
                          <div className="font-mono text-[10px] text-slate-400">{row.blNumber}</div>
                          {row.actualContainerNumber && (
                            <div className="mt-1">
                              <button
                                type="button"
                                onClick={() => handleOpenLdb(row.actualContainerNumber)}
                                className="text-[10px] font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded px-1.5 py-0.5 inline-flex items-center gap-1 cursor-pointer transition shadow-2xs"
                                title="Copy container number and open Indian Railway LDB (ldb.co.in)"
                              >
                                <span>🚆 LDB Search</span>
                                <ExternalLink className="w-2.5 h-2.5 text-emerald-600" />
                              </button>
                              {copiedContainer === row.actualContainerNumber && (
                                <span className="text-[9px] text-emerald-600 font-semibold block animate-pulse">Copied!</span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* 1. Loading Date: DB vs Agent */}
                        <td className="py-3 px-3 bg-slate-50/50">
                          <div className="text-[11px] text-slate-500 font-mono">DB: {row.dbLoadingDate || '—'}</div>
                          <div className="text-xs font-bold text-slate-800 font-mono flex items-center gap-1">
                            <Clock className="w-3 h-3 text-indigo-500" />
                            <span>Agent: {row.agentLoadingDate || '—'}</span>
                          </div>
                        </td>

                        {/* 2. Shipping Line: DB vs Agent */}
                        <td className="py-3 px-3">
                          <div className="text-[10px] text-slate-500">DB: {row.dbShippingLine || '—'}</div>
                          <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 inline-block mt-0.5">
                            {row.agentShippingLine}
                          </span>
                        </td>

                        {/* 3. Destination Port Date: DB vs Agent */}
                        <td className={`py-3 px-3 ${isMatched ? 'bg-emerald-50/40' : 'bg-amber-50/40'}`}>
                          <div className={`text-[11px] font-mono ${isMatched ? 'text-emerald-700 font-semibold' : 'text-slate-600'}`}>
                            DB: {row.dbPortDate || '—'}
                          </div>
                          <div className={`text-xs font-bold font-mono flex items-center gap-1 ${isMatched ? 'text-emerald-800' : 'text-amber-800'}`}>
                            {isMatched ? (
                              <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                            ) : (
                              <Calendar className="w-3 h-3 text-amber-600 shrink-0" />
                            )}
                            <span>Agent: {row.agentPortDate}</span>
                            {isMatched ? (
                              <span className="text-[9px] px-1.5 py-0.2 bg-emerald-100 text-emerald-800 rounded font-bold border border-emerald-300">
                                Matched
                              </span>
                            ) : row.varianceDays !== 0 ? (
                              <span className="text-[9px] px-1.5 py-0.2 bg-amber-100 text-amber-900 rounded font-bold border border-amber-300">
                                {row.varianceDays > 0 ? `+${row.varianceDays}d` : `${row.varianceDays}d`}
                              </span>
                            ) : null}
                          </div>
                          {row.mlPredictedPortDate && row.mlPredictedPortDate !== 'Pending' && (
                            <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-50 border border-red-300 text-[10px] font-black font-mono text-red-600">
                              <span>ML Port:</span>
                              <span>{row.mlPredictedPortDate}</span>
                            </div>
                          )}
                        </td>

                        {/* 4. Destination Port Name: Sea Port + Final Dry Port */}
                        <td className="py-3 px-3 bg-teal-50/20">
                          <div className="text-[11px] text-slate-700 flex items-center gap-1 font-semibold">
                            <Anchor className="w-3 h-3 text-slate-500 shrink-0" />
                            <span>{row.seaPortName}</span>
                          </div>
                          <div className="text-xs font-bold text-teal-800 flex items-center gap-1 mt-0.5">
                            <Truck className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                            <span>{row.dryPortName} (Clearance)</span>
                          </div>
                          {row.ldbLocation && (
                            <div className="mt-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-900 border border-amber-200 inline-flex items-center gap-1 max-w-full">
                              <span className="shrink-0">{row.ldbStatus === 'RAIL_OUT' ? '🚆 Rail:' : '⚓ Port:'}</span>
                              <span className="truncate max-w-[200px]" title={row.ldbLocation}>{row.ldbLocation}</span>
                            </div>
                          )}
                        </td>

                        {/* ETA: Port Date + Buffer + ML Estimate */}
                        <td className="py-3 px-3 bg-blue-50/30">
                          <div className="text-[10px] text-slate-500 font-mono">Current: {row.dbEta}</div>
                          <div className="text-xs font-bold text-blue-700 font-mono flex items-center gap-1 mt-0.5">
                            <span>ETA:</span>
                            <span className="bg-blue-100 px-1.5 py-0.5 rounded text-blue-900 border border-blue-200">
                              {row.suggestedEta}
                            </span>
                          </div>
                          {row.mlPredictedEta && row.mlPredictedEta !== 'Pending' && (
                            <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-50 border border-red-300 text-[10px] font-black font-mono text-red-600">
                              <span>ML ETA:</span>
                              <span>{row.mlPredictedEta}</span>
                            </div>
                          )}
                        </td>

                        {/* Milestone Timeline Remarks */}
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                              <Check className="w-3 h-3" />
                              Auto-Synced
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleRemarks(row.containerId)}
                              className="px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[10px] font-semibold inline-flex items-center gap-0.5 cursor-pointer"
                            >
                              <span>{row.remarksTimeline?.length || 0} Milestones</span>
                              {isExpanded ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                            </button>
                          </div>
                        </td>

                        {/* Status / Failure */}
                        <td className="py-3 px-3 text-center">
                          {isFailed ? (
                            <div className="inline-block text-left">
                              <span className="px-2 py-0.5 rounded font-bold text-[10px] bg-rose-100 text-rose-800 border border-rose-300">
                                FAILED
                              </span>
                              {row.failureReason && (
                                <p className="text-[10px] text-rose-600 max-w-[120px] truncate" title={row.failureReason}>
                                  {row.failureReason}
                                </p>
                              )}
                            </div>
                          ) : isMatched ? (
                            <span className="px-2 py-0.5 rounded font-bold text-[10px] bg-emerald-100 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1">
                              <Check className="w-2.5 h-2.5" />
                              MATCHED
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded font-bold text-[10px] bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1">
                              <AlertTriangle className="w-2.5 h-2.5 text-amber-700" />
                              MISMATCH
                            </span>
                          )}
                        </td>

                        {/* Confirm & Save */}
                        <td className="py-3 px-3 text-center">
                          {isMatched ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-100 text-emerald-800 rounded-lg text-xs font-bold border border-emerald-300">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              Auto Matched
                            </span>
                          ) : row.isConfirmed ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-100 text-emerald-700 rounded-lg text-xs font-bold border border-emerald-200">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Saved in DB
                            </span>
                          ) : isFailed ? (
                            <button
                              type="button"
                              onClick={() => handleRetrySingle(row.actualContainerNumber || row.internalContainer)}
                              disabled={retryingContainer === (row.actualContainerNumber || row.internalContainer)}
                              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition shadow-xs disabled:opacity-50"
                              title="Fetch data for this single container without re-syncing the entire batch"
                            >
                              <RefreshCw className={`w-3 h-3 ${retryingContainer === (row.actualContainerNumber || row.internalContainer) ? 'animate-spin' : ''}`} />
                              <span>{retryingContainer === (row.actualContainerNumber || row.internalContainer) ? 'Retrying...' : 'Retry'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleConfirmPortDate(row)}
                              disabled={confirmingId === row.containerId}
                              className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold transition shadow-xs disabled:opacity-50 cursor-pointer inline-flex items-center gap-1"
                              title="Date mismatch: click to confirm and sync Agent Port Date to DB"
                            >
                              <Check className="w-3 h-3" />
                              <span>{confirmingId === row.containerId ? 'Saving...' : 'Confirm'}</span>
                            </button>
                          )}
                        </td>
                      </tr>

                      {/* Expandable Remarks View */}
                      {isExpanded && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={9} className="p-3 pl-6">
                            <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-2xs space-y-2">
                              <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                                <h5 className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                                  <Clock className="w-3.5 h-3.5 text-blue-600" />
                                  <span>Automated Timeline for {row.internalContainer} ({row.actualContainerNumber})</span>
                                </h5>
                                <span className="text-[10px] text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                  ✓ Date-wise events auto-pushed directly to Container Remarks in MongoDB
                                </span>
                              </div>
                              <div className="space-y-1.5 pt-1">
                                {row.remarksTimeline.map((m, i) => (
                                  <div key={i} className="flex items-start gap-2 text-xs">
                                    <span className="font-mono text-indigo-700 font-bold shrink-0">
                                      [{m.date}]:
                                    </span>
                                    <span className="text-slate-700">{m.remark}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Failure List Modal */}
      {showFailureModal && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl p-5 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2 text-rose-600">
                <AlertCircle className="w-5 h-5" />
                <h4 className="font-bold text-sm">Agent Failure Report</h4>
              </div>
              <button
                onClick={() => setShowFailureModal(false)}
                className="text-slate-400 hover:text-slate-600 font-bold"
              >
                ✕
              </button>
            </div>

            <div className="py-4 space-y-2 max-h-80 overflow-y-auto">
              {failures.length === 0 && failureRows.length === 0 ? (
                <p className="text-xs text-center text-slate-400 py-6">
                  ✓ Zero failures recorded! All containers tracked successfully.
                </p>
              ) : (
                (failures.length > 0 ? failures : failureRows.map((r) => ({
                  containerNumber: r.actualContainerNumber,
                  internalContainer: r.internalContainer,
                  reason: r.failureReason || 'Carrier portal timeout',
                  timestamp: new Date().toISOString(),
                }))).map((f, i) => (
                  <div
                    key={i}
                    className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs flex items-center justify-between gap-3"
                  >
                    <div>
                      <span className="font-bold text-rose-900">
                        {f.internalContainer} ({f.containerNumber})
                      </span>
                      <p className="text-[11px] text-rose-700 mt-0.5">{f.reason}</p>
                      <span className="text-[10px] text-slate-500 block mt-1">
                        {new Date(f.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleRetrySingle(f.containerNumber || f.internalContainer)}
                        disabled={retryingContainer === (f.containerNumber || f.internalContainer)}
                        className="px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition shadow-xs disabled:opacity-50"
                        title="Fetch data for this single container without re-syncing the entire batch"
                      >
                        <RefreshCw className={`w-3 h-3 ${retryingContainer === (f.containerNumber || f.internalContainer) ? 'animate-spin' : ''}`} />
                        <span>{retryingContainer === (f.containerNumber || f.internalContainer) ? 'Fetching...' : 'Retry 1-by-1'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenLdb(f.containerNumber)}
                        className="text-[10px] font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-xl px-2 py-1.5 inline-flex items-center gap-1 cursor-pointer transition"
                        title="Open Indian Railway LDB"
                      >
                        <span>🚆 LDB</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 flex justify-end">
              <button
                onClick={() => setShowFailureModal(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold rounded-xl transition"
              >
                Close Report
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
