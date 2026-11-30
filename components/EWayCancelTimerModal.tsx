'use client';

import React, { useState, useEffect } from 'react';
import { Clock, Timer, CheckCircle2, AlertCircle, X, ShieldAlert, Sparkles } from 'lucide-react';

interface EWayCancelTimerModalProps {
  isOpen: boolean;
  onClose: () => void;
  bill: any | null;
  onSuccess?: (billId: string, scheduledAt: string | null) => void;
}

export default function EWayCancelTimerModal({
  isOpen,
  onClose,
  bill,
  onSuccess,
}: EWayCancelTimerModalProps) {
  const [cancelDateTime, setCancelDateTime] = useState<string>('');
  const [reasonCode, setReasonCode] = useState<string>('2');
  const [remarks, setRemarks] = useState<string>('Order cancelled by customer before dispatch');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Initialize with current bill data or default 2-hour preset
  useEffect(() => {
    if (!isOpen || !bill) return;

    setErrorMsg(null);
    setSuccessMsg(null);

    if (bill.autoCancelScheduledAt) {
      const dt = new Date(bill.autoCancelScheduledAt);
      if (!isNaN(dt.getTime())) {
        // Format to YYYY-MM-DDTHH:mm
        const tzOffset = dt.getTimezoneOffset() * 60000;
        const localISOTime = new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16);
        setCancelDateTime(localISOTime);
      }
      setReasonCode(bill.autoCancelReasonCode || '2');
      setRemarks(bill.autoCancelRemarks || 'Order cancelled by customer before dispatch');
    } else {
      // Default to +2 hours from now
      applyPresetHours(2);
    }
  }, [isOpen, bill]);

  const applyPresetHours = (hours: number) => {
    const target = new Date(Date.now() + hours * 3600 * 1000);
    const tzOffset = target.getTimezoneOffset() * 60000;
    const localISOTime = new Date(target.getTime() - tzOffset).toISOString().slice(0, 16);
    setCancelDateTime(localISOTime);
  };

  const handleSetTimer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bill?._id) return;

    if (!cancelDateTime) {
      setErrorMsg('Please select a cancellation date and time.');
      return;
    }

    const scheduledDate = new Date(cancelDateTime);
    if (isNaN(scheduledDate.getTime())) {
      setErrorMsg('Invalid date/time format.');
      return;
    }

    if (scheduledDate.getTime() <= Date.now()) {
      setErrorMsg('Please choose a future date/time for the cancellation limit.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'schedule_cancel',
          billId: bill._id,
          cancelAt: scheduledDate.toISOString(),
          reasonCode,
          remarks: remarks.trim() || 'Auto-cancelled per user cancellation time limit',
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to set cancellation timer');
      }

      setSuccessMsg(
        `✓ Cancellation limit scheduled for ${scheduledDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} on ${scheduledDate.toLocaleDateString('en-IN')}! AI Agent will auto-cancel via NIC API.`
      );

      if (onSuccess) {
        onSuccess(bill._id, scheduledDate.toISOString());
      }

      setTimeout(() => {
        onClose();
      }, 1400);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to set cancellation timer');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRemoveTimer = async () => {
    if (!bill?._id) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel_schedule',
          billId: bill._id,
          scheduleType: 'cancel',
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to remove cancellation timer');
      }

      setSuccessMsg('✓ Cancellation timer removed. This bill will NOT be cancelled automatically.');
      setCancelDateTime('');

      if (onSuccess) {
        onSuccess(bill._id, null);
      }

      setTimeout(() => {
        onClose();
      }, 1000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to remove cancellation timer');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen || !bill) return null;

  const isCurrentlyScheduled = Boolean(bill.autoCancelScheduledAt);

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-slate-900 border-2 border-amber-500/70 rounded-3xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col my-auto max-h-[92vh]">
        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-800 bg-slate-950 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-gradient-to-br from-amber-500 to-orange-600 rounded-2xl text-slate-950 font-black shadow-lg shadow-amber-500/30">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm sm:text-base font-black text-white flex items-center gap-1.5">
                <span>E-Way Bill Cancellation Time Limit</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30">
                  AI Agent Auto-Cancel
                </span>
              </h4>
              <p className="text-[11px] text-slate-400">
                Set a time limit. When the timer arrives, the AI agent auto-cancels the E-Way bill on NIC portal.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleSetTimer} className="p-4 sm:p-6 overflow-y-auto space-y-4 text-xs">
          {/* Bill Snapshot Banner */}
          <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-2xl flex items-center justify-between gap-3">
            <div>
              <span className="text-[10px] text-slate-400 block">Target Invoice &amp; E-Way Bill:</span>
              <span className="text-xs font-bold text-white">
                Inv: {bill.billNumber || bill.receipt || 'BILL'}
              </span>
              {bill.eWayBillNo && (
                <span className="ml-2 font-mono text-[11px] font-bold text-amber-300">
                  EWB: {bill.eWayBillNo}
                </span>
              )}
            </div>
            <div className="text-right">
              <span className="text-[10px] text-slate-400 block">Party / Destination:</span>
              <span className="text-xs font-semibold text-slate-200">
                {bill.party || bill.purchaserName || bill.destination || 'Consignee'}
              </span>
            </div>
          </div>

          {/* Active Timer Alert */}
          {isCurrentlyScheduled && (
            <div className="p-3.5 bg-amber-950/70 border border-amber-500/60 rounded-2xl flex items-center justify-between gap-3 shadow-lg">
              <div className="flex items-center space-x-2">
                <Timer className="w-5 h-5 text-amber-400 animate-pulse shrink-0" />
                <div>
                  <span className="text-xs font-black text-white block">Active Timer Scheduled:</span>
                  <span className="text-[11px] text-amber-300">
                    Auto-cancels at {new Date(bill.autoCancelScheduledAt).toLocaleString('en-IN')}.
                  </span>
                </div>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleRemoveTimer}
                className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white rounded-xl text-[10px] font-black transition whitespace-nowrap shadow"
              >
                {isSubmitting ? 'Removing...' : 'Cancel Timer'}
              </button>
            </div>
          )}

          {/* Success / Error Messages */}
          {successMsg && (
            <div className="p-3 bg-emerald-950/70 border border-emerald-500/50 rounded-xl text-emerald-300 text-xs flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}
          {errorMsg && (
            <div className="p-3 bg-red-950/70 border border-red-500/50 rounded-xl text-red-300 text-xs flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Quick Preset Buttons */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-slate-300 flex items-center space-x-1">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>Select Time Limit (Quick Presets):</span>
            </label>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
              {[
                { label: '+1 Hour', h: 1 },
                { label: '+2 Hours', h: 2 },
                { label: '+4 Hours', h: 4 },
                { label: '+6 Hours', h: 6 },
                { label: '+12 Hours', h: 12 },
                { label: '+24 Hours', h: 24 },
              ].map((preset) => (
                <button
                  key={preset.h}
                  type="button"
                  onClick={() => applyPresetHours(preset.h)}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-amber-500/20 hover:text-amber-300 hover:border-amber-500/40 border border-slate-700 rounded-xl text-[11px] font-bold text-slate-200 transition text-center"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Exact Date & Time Selector */}
          <div>
            <label className="text-[11px] font-bold text-slate-300 block mb-1">
              Exact Cancellation Date &amp; Time Limit *
            </label>
            <input
              type="datetime-local"
              value={cancelDateTime}
              onChange={(e) => setCancelDateTime(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-xs text-white font-mono font-bold outline-none"
              required
            />
            <span className="text-[10px] text-slate-400 mt-1 block">
              Government rule: E-Way Bills can be cancelled within 24 hours of generation.
            </span>
          </div>

          {/* Reason Code */}
          <div>
            <label className="text-[11px] font-bold text-slate-300 block mb-1">
              Government Cancellation Reason *
            </label>
            <select
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value)}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-xs text-white font-bold outline-none"
            >
              <option value="2">2: Order Cancelled (ऑर्डर रद्द हुआ)</option>
              <option value="1">1: Duplicate (डुप्लिकेट बिल)</option>
              <option value="3">3: Data Entry Error (डाटा एंट्री त्रुटि)</option>
              <option value="4">4: Others (अन्य कारण)</option>
            </select>
          </div>

          {/* Remarks */}
          <div>
            <label className="text-[11px] font-bold text-slate-300 block mb-1">
              Cancellation Remarks *
            </label>
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="e.g. Order cancelled by buyer"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-xs text-white outline-none"
              required
            />
          </div>

          {/* Form Actions */}
          <div className="pt-2 flex items-center justify-end space-x-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 text-slate-950 rounded-xl text-xs font-black transition flex items-center space-x-1.5 shadow-lg shadow-amber-500/20 disabled:opacity-50"
            >
              <Clock className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Saving Limit...' : isCurrentlyScheduled ? 'Update Time Limit' : 'Set Cancellation Limit'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
