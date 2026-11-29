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
  dbDestinationPort: string;
  agentDestinationPort: string;
  manualEta: string;
  varianceDays: number;
  remarksTimeline: IRemarkItem[];
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  failureReason?: string;
  remarksAutoSynced?: boolean;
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
      row.shippingLine.toLowerCase().includes(q) ||
      (row.dbDestinationPort && row.dbDestinationPort.toLowerCase().includes(q)) ||
      (row.agentDestinationPort && row.agentDestinationPort.toLowerCase().includes(q))
    );
  });

  const failureRows = data.filter((r) => r.status === 'FAILED');

  return (
    <div className="space-y-5 animate-fadeIn">
      {/* Header Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 text-white shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5">
            <div className="p-2 bg-blue-600/20 text-blue-400 rounded-xl border border-blue-500/30">
              <Ship className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base sm:text-lg tracking-wide flex items-center gap-2">
                <span>Agent vs Actual Port Date &amp; Destination Comparison</span>
                <span className="text-[10px] font-mono px-2 py-0.5 bg-blue-500/20 text-blue-300 rounded-full border border-blue-400/30">
                  Zero Manual Approval for Remarks
                </span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Compares Internal Container, Actual Container, DB Port Date, Agent Port Date, and Destination Ports. Container timelines are automatically auto-synced to remarks.
              </p>
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <a
            href="/api/admin/tracking-agent?action=export-excel"
            download
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition shadow-xs"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Comparison (Excel)</span>
          </a>

          <button
            type="button"
            onClick={handleRunAgentNow}
            disabled={runningAgent}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningAgent ? 'animate-spin' : ''}`} />
            <span>{runningAgent ? 'Scraping Carriers...' : 'Run Agent Now'}</span>
          </button>
        </div>
      </div>

      {/* KPI Cards / Failure Status */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Tracked</span>
          <div className="text-xl font-black text-slate-900 mt-1">{data.length} Containers</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
          <span className="text-[11px] font-semibold text-emerald-600 uppercase tracking-wider">Remarks Auto-Synced</span>
          <div className="text-xl font-black text-emerald-600 mt-1">
            {data.filter((r) => r.status === 'SUCCESS').length} Containers
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
          <span className="text-[11px] font-semibold text-blue-600 uppercase tracking-wider">Confirmed Port Dates</span>
          <div className="text-xl font-black text-blue-600 mt-1">{data.filter((r) => r.isConfirmed).length}</div>
        </div>
        <div
          onClick={() => setShowFailureModal(true)}
          className={`border rounded-xl p-3.5 cursor-pointer transition shadow-2xs ${
            failureRows.length > 0 || failures.length > 0
              ? 'bg-rose-50/50 border-rose-200 hover:border-rose-400'
              : 'bg-white border-slate-200'
          }`}
        >
          <span className="text-[11px] font-semibold text-rose-600 uppercase tracking-wider flex items-center justify-between">
            <span>Agent Failure Report</span>
            <span className="underline text-[10px] font-bold">View Report</span>
          </span>
          <div className="text-xl font-black text-rose-600 mt-1">
            {Math.max(failureRows.length, failures.length)} Failed
          </div>
        </div>
      </div>

      {/* Inline Agent Failure Report Notice (If any failures exist) */}
      {(failureRows.length > 0 || failures.length > 0) && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 text-xs text-rose-900 space-y-2">
          <div className="flex items-center justify-between font-bold text-rose-800">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>Agent Failure Report — {Math.max(failureRows.length, failures.length)} container(s) encountered tracking issues</span>
            </div>
            <button
              onClick={() => setShowFailureModal(true)}
              className="px-2.5 py-1 bg-rose-600 text-white rounded-lg font-bold text-[11px] hover:bg-rose-700 transition"
            >
              Open Full Failure Log
            </button>
          </div>
          <p className="text-[11px] text-rose-700">
            Carrier portal response timed out or returned missing events for these containers. Review the table rows below marked with &ldquo;FAILED&rdquo;.
          </p>
        </div>
      )}

      {/* Filter & Search Toolbar */}
      <div className="flex items-center justify-between gap-3 bg-white p-3 rounded-xl border border-slate-200 shadow-2xs">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by Container Alias, Actual Number, B/L, Line, or Destination Port..."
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

      {/* Main Comparison Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200">
              <tr>
                <th className="py-3 px-3">Internal Container</th>
                <th className="py-3 px-3">Actual Container #</th>
                <th className="py-3 px-3">B/L No &amp; Line</th>
                <th className="py-3 px-3 bg-amber-50/70 text-amber-900">Port Date (DB)</th>
                <th className="py-3 px-3 bg-blue-50/70 text-blue-900">Agent Port Date</th>
                <th className="py-3 px-3 bg-slate-50 text-slate-800">Destination (DB)</th>
                <th className="py-3 px-3 bg-teal-50/70 text-teal-900">Destination (Agent)</th>
                <th className="py-3 px-3">Timeline Remarks (Auto-Synced)</th>
                <th className="py-3 px-3 text-center">Status / Failure</th>
                <th className="py-3 px-3 text-center">Confirm Port Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-slate-400 text-xs">
                    No active in-transit containers found.
                  </td>
                </tr>
              ) : (
                filtered.map((row) => {
                  const isExpanded = Boolean(expandedRemarks[row.containerId]);
                  const isFailed = row.status === 'FAILED';

                  return (
                    <React.Fragment key={row.containerId}>
                      <tr className={`hover:bg-slate-50 transition ${isFailed ? 'bg-rose-50/30' : ''}`}>
                        {/* 1. Internal Container Number */}
                        <td className="py-3 px-3 font-bold text-slate-900">
                          {row.internalContainer}
                        </td>

                        {/* 2. Actual Container Number */}
                        <td className="py-3 px-3 font-mono text-[11px] text-indigo-700 font-bold">
                          {row.actualContainerNumber}
                        </td>

                        {/* 3. B/L & Line */}
                        <td className="py-3 px-3">
                          <div className="font-mono text-[11px] text-slate-700">{row.blNumber}</div>
                          <span className="text-[10px] px-1.5 py-0.2 rounded font-bold bg-slate-100 text-slate-600">
                            {row.shippingLine}
                          </span>
                        </td>

                        {/* 4. Port Date (DB) */}
                        <td className="py-3 px-3 font-bold text-slate-800 bg-amber-50/30">
                          {row.myPortDate || '—'}
                        </td>

                        {/* 5. Agent Port Date */}
                        <td className="py-3 px-3 font-bold text-blue-700 bg-blue-50/30">
                          <div className="flex items-center gap-1">
                            <Calendar className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                            <span>{row.agentPortDate}</span>
                          </div>
                        </td>

                        {/* 6. Destination Port as per DB */}
                        <td className="py-3 px-3 text-slate-700 bg-slate-50/40">
                          <div className="flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                            <span>{row.dbDestinationPort || '—'}</span>
                          </div>
                        </td>

                        {/* 7. Destination Port as per Agent */}
                        <td className="py-3 px-3 font-semibold text-teal-800 bg-teal-50/30">
                          <div className="flex items-center gap-1">
                            <Ship className="w-3 h-3 text-teal-600 shrink-0" />
                            <span>{row.agentDestinationPort || '—'}</span>
                          </div>
                        </td>

                        {/* 8. Timeline Remarks (Automatically Saved) */}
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
                              <span>{row.remarksTimeline?.length || 0} Events</span>
                              {isExpanded ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                            </button>
                          </div>
                        </td>

                        {/* 9. Container-wise Failure / Status */}
                        <td className="py-3 px-3 text-center">
                          {isFailed ? (
                            <div className="inline-block text-left">
                              <span className="px-2 py-0.5 rounded font-bold text-[10px] bg-rose-100 text-rose-800 border border-rose-300">
                                FAILED
                              </span>
                              {row.failureReason && (
                                <p className="text-[10px] text-rose-600 max-w-[140px] truncate" title={row.failureReason}>
                                  {row.failureReason}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="px-2 py-0.5 rounded font-bold text-[10px] bg-emerald-100 text-emerald-800 border border-emerald-300">
                              SUCCESS
                            </span>
                          )}
                        </td>

                        {/* 10. Confirm Port Date Action */}
                        <td className="py-3 px-3 text-center">
                          {row.isConfirmed ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded text-[11px] font-bold border border-emerald-200">
                              <CheckCircle2 className="w-3 h-3" />
                              Saved in DB
                            </span>
                          ) : isFailed ? (
                            <span className="text-[11px] text-slate-400">—</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleConfirmPortDate(row)}
                              disabled={confirmingId === row.containerId}
                              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition disabled:opacity-50 cursor-pointer"
                            >
                              {confirmingId === row.containerId ? 'Saving...' : '✓ Confirm'}
                            </button>
                          )}
                        </td>
                      </tr>

                      {/* Expandable Remarks Timeline View */}
                      {isExpanded && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={10} className="p-3 pl-6">
                            <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-2xs space-y-2">
                              <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                                <h5 className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                                  <Clock className="w-3.5 h-3.5 text-blue-600" />
                                  <span>Automated Timeline of Container &ldquo;{row.internalContainer}&rdquo;</span>
                                </h5>
                                <span className="text-[10px] text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                  ✓ Auto-Pushed directly to Container Remarks (No manual approval needed)
                                </span>
                              </div>
                              <div className="space-y-1.5 pt-1">
                                {row.remarksTimeline.length === 0 ? (
                                  <p className="text-[11px] text-slate-400">No milestone events recorded yet.</p>
                                ) : (
                                  row.remarksTimeline.map((m, i) => (
                                    <div key={i} className="flex items-start gap-2 text-xs">
                                      <span className="font-mono text-indigo-700 font-bold shrink-0">
                                        [{m.date}]:
                                      </span>
                                      <span className="text-slate-700">{m.remark}</span>
                                    </div>
                                  ))
                                )}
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

      {/* Failure List Modal / Detailed Report */}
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
                (failures.length > 0 ? failures : failureRows.map(r => ({
                  containerNumber: r.actualContainerNumber,
                  internalContainer: r.internalContainer,
                  reason: r.failureReason || 'Carrier portal timeout',
                  timestamp: new Date().toISOString(),
                }))).map((f, i) => (
                  <div
                    key={i}
                    className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs flex items-center justify-between"
                  >
                    <div>
                      <span className="font-bold text-rose-900">
                        {f.internalContainer} ({f.containerNumber})
                      </span>
                      <p className="text-[11px] text-rose-700 mt-0.5">{f.reason}</p>
                    </div>
                    <span className="text-[10px] text-slate-500 shrink-0">
                      {new Date(f.timestamp).toLocaleTimeString()}
                    </span>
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
