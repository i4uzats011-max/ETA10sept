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
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  AlertCircle,
  ExternalLink,
  Lock,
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
  shippingLine: string;
  myPortDate: string;
  agentPortDate: string;
  manualEta: string;
  varianceDays: number;
  remarksTimeline: IRemarkItem[];
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  isConfirmed?: boolean;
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
  const [data, setData] = useState<IComparisonRow[]>([]);
  const [failures, setFailures] = useState<IFailureItem[]>([]);
  const [runInfo, setRunInfo] = useState<{ runAt: string; window: string } | null>(null);
  const [showFailureModal, setShowFailureModal] = useState(false);
  const [expandedRemarks, setExpandedRemarks] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');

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
        }),
      });
      const json = await res.json();
      if (json.success) {
        setData((prev) =>
          prev.map((item) =>
            item.containerId === row.containerId
              ? { ...item, isConfirmed: true, myPortDate: row.agentPortDate }
              : item
          )
        );
      } else {
        alert(json.error || 'Failed to save Port Date');
      }
    } catch (err) {
      console.error('Confirmation error:', err);
    } finally {
      setConfirmingId(null);
    }
  };

  const toggleRemarks = (id: string) => {
    setExpandedRemarks((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filtered = data.filter((row) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      row.internalContainer.toLowerCase().includes(q) ||
      row.actualContainerNumber.toLowerCase().includes(q) ||
      row.blNumber.toLowerCase().includes(q) ||
      row.shippingLine.toLowerCase().includes(q)
    );
  });

  const confirmedCount = data.filter((r) => r.isConfirmed).length;

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 text-white shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5">
            <div className="p-2 bg-blue-600/20 text-blue-400 rounded-xl border border-blue-500/30">
              <Ship className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base sm:text-lg tracking-wide flex items-center gap-2">
                Container Tracking Agent vs Port Date Comparison
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-full">
                  Overnight Safe Mode
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                Tracking window: <strong>10:00 PM – 10:00 AM IST</strong> with anti-block jitter (8-15s). Manual ETA is 100% untouched.
              </p>
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Download 10 AM Excel Button */}
          <a
            href="/api/admin/tracking-agent?action=export-excel"
            download
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-md transition cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Download Excel (10 AM Review)</span>
          </a>

          {/* Test Run Agent Now */}
          <button
            onClick={handleRunAgentNow}
            disabled={runningAgent || loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-xl shadow-md transition disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${runningAgent ? 'animate-spin' : ''}`} />
            <span>{runningAgent ? 'Tracking Active Containers...' : 'Run Test Agent Now'}</span>
          </button>
        </div>
      </div>

      {/* Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Active</span>
          <div className="text-xl font-black text-slate-900 dark:text-white mt-1">{data.length} Containers</div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <span className="text-[11px] font-semibold text-emerald-600 uppercase tracking-wider">Confirmed &amp; Saved</span>
          <div className="text-xl font-black text-emerald-600 mt-1">{confirmedCount} Port Dates</div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <span className="text-[11px] font-semibold text-amber-500 uppercase tracking-wider">Pending Confirmation</span>
          <div className="text-xl font-black text-amber-500 mt-1">{data.length - confirmedCount}</div>
        </div>
        <div
          onClick={() => setShowFailureModal(true)}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 cursor-pointer hover:border-rose-400 transition"
        >
          <span className="text-[11px] font-semibold text-rose-500 uppercase tracking-wider flex items-center justify-between">
            <span>Failure List</span>
            <span className="underline text-[10px]">View</span>
          </span>
          <div className="text-xl font-black text-rose-600 mt-1">{failures.length} Issues</div>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by Container Alias, Physical Number, B/L, or Shipping Line..."
          className="flex-1 text-xs px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
        <button
          onClick={() => fetchComparisonData(false)}
          disabled={loading}
          className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg transition"
          title="Refresh Table"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Main Comparison Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200 dark:border-slate-700">
              <tr>
                <th className="py-3 px-3.5">Internal Container</th>
                <th className="py-3 px-3.5">Actual Container #</th>
                <th className="py-3 px-3.5">B/L Number</th>
                <th className="py-3 px-3.5">Line</th>
                <th className="py-3 px-3.5 bg-blue-50/50 dark:bg-blue-950/20 text-blue-700 dark:text-blue-300">
                  Agent Port Date (Scraped)
                </th>
                <th className="py-3 px-3.5 bg-amber-50/50 dark:bg-amber-950/20 text-amber-700 dark:text-amber-300">
                  My Port Date (Current DB)
                </th>
                <th className="py-3 px-3.5 text-slate-500">
                  Manual ETA <Lock className="w-2.5 h-2.5 inline text-slate-400" />
                </th>
                <th className="py-3 px-3.5">Remarks Timeline</th>
                <th className="py-3 px-3.5 text-center">Confirm Port Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-medium">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-slate-400 text-xs">
                    No active in-transit containers found matching your search.
                  </td>
                </tr>
              ) : (
                filtered.map((row) => {
                  const isExpanded = Boolean(expandedRemarks[row.containerId]);
                  const isMatching = row.myPortDate === row.agentPortDate;

                  return (
                    <React.Fragment key={row.containerId}>
                      <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
                        <td className="py-3 px-3.5 font-bold text-slate-900 dark:text-white">
                          {row.internalContainer}
                        </td>
                        <td className="py-3 px-3.5 font-mono text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold">
                          {row.actualContainerNumber}
                        </td>
                        <td className="py-3 px-3.5 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                          {row.blNumber}
                        </td>
                        <td className="py-3 px-3.5">
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {row.shippingLine}
                          </span>
                        </td>

                        {/* Agent Port Date (Scraped) */}
                        <td className="py-3 px-3.5 font-bold text-blue-600 dark:text-blue-400 bg-blue-50/30 dark:bg-blue-950/10">
                          <div className="flex items-center gap-1.5">
                            <Calendar className="w-3.5 h-3.5 text-blue-500" />
                            <span>{row.agentPortDate || 'Pending'}</span>
                          </div>
                        </td>

                        {/* My Port Date (Current in DB) */}
                        <td className="py-3 px-3.5 font-bold text-slate-700 dark:text-slate-300 bg-amber-50/30 dark:bg-amber-950/10">
                          <div className="flex items-center gap-1.5">
                            <span>{row.myPortDate || 'Not set'}</span>
                            {isMatching && row.myPortDate !== 'Pending' && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" title="Matched" />
                            )}
                          </div>
                        </td>

                        {/* Manual ETA (Strictly Untouched) */}
                        <td className="py-3 px-3.5 text-slate-500 dark:text-slate-400 text-xs">
                          <span className="font-medium">{row.manualEta}</span>
                        </td>

                        {/* Remarks Timeline Dropdown Trigger */}
                        <td className="py-3 px-3.5">
                          <button
                            type="button"
                            onClick={() => toggleRemarks(row.containerId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded text-[11px] transition cursor-pointer"
                          >
                            <span>{row.remarksTimeline?.length || 0} Event(s)</span>
                            {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          </button>
                        </td>

                        {/* 1-Click Confirmation Checkbox / Button */}
                        <td className="py-3 px-3.5 text-center">
                          {row.isConfirmed ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 rounded-lg text-xs font-bold border border-emerald-300 dark:border-emerald-800">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Saved in DB
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleConfirmPortDate(row)}
                              disabled={confirmingId === row.containerId}
                              className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs transition disabled:opacity-50 cursor-pointer"
                            >
                              {confirmingId === row.containerId ? (
                                <RefreshCw className="w-3 h-3 animate-spin" />
                              ) : (
                                <span>✓ Confirm &amp; Save</span>
                              )}
                            </button>
                          )}
                        </td>
                      </tr>

                      {/* Expandable Remarks Timeline Row */}
                      {isExpanded && (
                        <tr className="bg-slate-50/80 dark:bg-slate-950/40">
                          <td colSpan={10} className="p-3 pl-8">
                            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
                              <h5 className="font-bold text-xs text-slate-800 dark:text-slate-200 mb-2 flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 text-blue-500" />
                                Date-Wise Event Remarks (Saved with Original Milestone Dates):
                              </h5>
                              <div className="space-y-1.5">
                                {row.remarksTimeline.map((m, i) => (
                                  <div key={i} className="flex items-start gap-2 text-xs">
                                    <span className="font-mono text-indigo-600 dark:text-indigo-400 font-semibold shrink-0">
                                      {m.date}:
                                    </span>
                                    <span className="text-slate-700 dark:text-slate-300">{m.remark}</span>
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
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-xl p-5 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2 text-rose-600">
                <AlertCircle className="w-5 h-5" />
                <h4 className="font-bold text-sm">Tracking Agent Failure List</h4>
              </div>
              <button
                onClick={() => setShowFailureModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="py-4 space-y-2 max-h-80 overflow-y-auto">
              {failures.length === 0 ? (
                <p className="text-xs text-center text-slate-400 py-6">
                  ✓ Zero failures recorded! All container queries completed without issues.
                </p>
              ) : (
                failures.map((f, i) => (
                  <div
                    key={i}
                    className="p-2.5 bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/40 rounded-xl text-xs flex items-center justify-between"
                  >
                    <div>
                      <span className="font-bold text-rose-900 dark:text-rose-200">
                        {f.internalContainer} ({f.containerNumber})
                      </span>
                      <p className="text-[11px] text-rose-700 dark:text-rose-400 mt-0.5">{f.reason}</p>
                    </div>
                    <span className="text-[10px] text-slate-400 shrink-0">
                      {new Date(f.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                onClick={() => setShowFailureModal(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold rounded-xl transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
