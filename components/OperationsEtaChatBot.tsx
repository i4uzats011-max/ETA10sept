'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Bot,
  Send,
  X,
  Minus,
  Sparkles,
  Download,
  FileText,
  Share2,
  Link2,
  Copy,
  Check,
  ExternalLink,
  Search,
  RefreshCw,
} from 'lucide-react';
import { toJpeg, toPng } from 'html-to-image';
import { parseMetricNumber } from '@/lib/metricUtils';
import { formatGlobalDate } from '@/lib/dateUtils';

interface EtaQueryRow {
  receiptNo: string;
  warehouse?: string;
  marka: string;
  containerNo: string;
  itemName: string;
  status: string;
  eta: string | null;
  etaDisplay?: string;
  deliveryDate?: string | null;
  markedDate?: string | null;
  loadingDate?: string;
  totalTakingDays?: number | null;
  remainDays: number | null;
  cbm: string;
  weight: string;
  ctn: string;
}

interface PublicLinkHit {
  token: string;
  name: string;
  url: string;
  matchedCount?: number;
}

interface ChatEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  searchType?: 'marka' | 'receipt' | 'container' | 'general';
  searchValue?: string;
  items?: EtaQueryRow[];
  publicLinks?: PublicLinkHit[];
}

function cleanStatusText(status?: string): string {
  if (!status) return 'In Transit';
  return String(status).replace(/\s*\([^)]*\)/g, '').trim() || 'In Transit';
}

function computeTotals(rows: EtaQueryRow[]) {
  let cbm = 0;
  let wt = 0;
  let ctn = 0;
  for (const r of rows) {
    cbm += parseMetricNumber(r.cbm);
    wt += parseMetricNumber(r.weight);
    ctn += parseInt(String(r.ctn || 0), 10) || 0;
  }
  return {
    cbm: cbm > 0 ? Number(cbm.toFixed(2)).toString() : '-',
    weight: wt > 0 ? `${Number(wt.toFixed(1))} KG` : '-',
    ctn: ctn > 0 ? String(ctn) : '-',
  };
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderFormattedContent(text: string) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-extrabold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="px-1 py-0.5 rounded bg-black/10 font-mono text-[11px]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function formatRemainDaysLabel(remainDays: number | null | undefined): string {
  if (remainDays === null || remainDays === undefined) return 'Pending Schedule';
  if (remainDays < 0) return `Arrived / Due (${Math.abs(remainDays)}d ago)`;
  if (remainDays === 0) return 'Arriving Today';
  if (remainDays === 1) return '1 day to come';
  return `${remainDays} days to come`;
}

export default function OperationsEtaChatBot() {
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [busyExportId, setBusyExportId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatEntry[]>([
    {
      id: 'ops-welcome',
      role: 'assistant',
      content:
        'Hello Operations Head! Query any ETA by **Marka**, **Receipt No.**, or **Container No.** You can download results in Public Link **JPG** / **PDF** format and retrieve existing **Public Tracking Links** for Marka or Receipt queries.',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    },
  ]);

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen && !isMinimized) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
      setTimeout(() => inputRef.current?.focus(), 120);
    }
  }, [messages, isOpen, isMinimized, loading]);

  const handleSend = async (customText?: string) => {
    const q = (customText ?? input).trim();
    if (!q || loading) return;

    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const userMsg: ChatEntry = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: q,
      timestamp: nowTime,
    };

    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    if (!customText) setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/operations/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q,
          messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to query ETA');
      }

      const assistantMsg: ChatEntry = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: data.reply || 'Here are the matching ETA details.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        searchType: data.searchType,
        searchValue: data.searchValue,
        items: Array.isArray(data.items) ? data.items : [],
        publicLinks: Array.isArray(data.publicLinks) ? data.publicLinks : [],
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: `Error: ${err?.message || 'Unable to process request right now.'}`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  /**
   * Generate Public-Link-format PDF (Landscape A4, Navy #0f172a Banner, 9 Columns + Summary Footer)
   */
  const generatePublicStylePdf = async (entry: ChatEntry, returnFile = false): Promise<File | null> => {
    const rows = entry.items || [];
    if (rows.length === 0) return null;

    setBusyExportId(`${entry.id}-pdf`);
    try {
      const { default: jsPDF } = await import('jspdf');
      const { default: autoTable } = await import('jspdf-autotable');

      const doc = new jsPDF({
        orientation: 'landscape',
        unit: 'pt',
        format: 'a4',
      });

      const pageWidth = doc.internal.pageSize.getWidth();
      const headerTitle = entry.searchValue || 'Cargo Tracking';
      const totals = computeTotals(rows);

      // Header Banner (exact Public Link layout)
      doc.setFillColor(15, 23, 42);
      doc.rect(0, 0, pageWidth, 58, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(15);
      doc.setTextColor(255, 255, 255);
      doc.text('US INTERNATIONAL LOGISTICS', 30, 26);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(203, 213, 225);
      doc.text('Cargo Master Status Table • Live Shipment Tracking', 30, 42);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(56, 189, 248);
      doc.text(
        `${entry.searchType === 'container' ? 'Container' : entry.searchType === 'receipt' ? 'Receipt' : 'Marka'}: ${headerTitle}`,
        pageWidth - 30,
        26,
        { align: 'right' }
      );

      doc.setFontSize(8.5);
      doc.setTextColor(52, 211, 153);
      doc.text('24 hrs Live Tracking Link', pageWidth - 30, 42, { align: 'right' });

      const tableHeaders = [
        'Receipt No.',
        'Marka',
        'Container No.',
        'Item Name',
        'Status',
        'ETA & Days to Come',
        'CBM',
        'Weight',
        'CTN',
      ];

      const tableRows = rows.map((r) => {
        const isDeliv = /deliver/i.test(r.status || '');
        const effDate = isDeliv ? r.deliveryDate || r.markedDate || r.eta : r.eta;
        const dateText = effDate ? formatGlobalDate(effDate) : 'Pending Schedule';
        const cleanStat = cleanStatusText(r.status);
        const daysText = isDeliv ? 'Completed' : formatRemainDaysLabel(r.remainDays);

        return [
          r.receiptNo ? (r.warehouse ? `${r.receiptNo} (${r.warehouse} WH)` : r.receiptNo) : '-',
          r.marka || headerTitle || '-',
          r.containerNo && r.containerNo !== '-' ? r.containerNo : '-',
          r.itemName || '-',
          isDeliv ? 'Delivered' : cleanStat,
          isDeliv ? `Delivered: ${dateText}` : `${dateText} (${daysText})`,
          r.cbm && r.cbm !== '-' ? `${r.cbm} m³` : '-',
          r.weight || '-',
          r.ctn && r.ctn !== '-' ? `${r.ctn} ctn` : '-',
        ];
      });

      autoTable(doc, {
        head: [tableHeaders],
        body: tableRows,
        startY: 70,
        margin: { left: 26, right: 26 },
        styles: {
          fontSize: 8,
          cellPadding: 5.5,
          valign: 'middle',
        },
        headStyles: {
          fillColor: [30, 41, 59],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          halign: 'left',
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
        columnStyles: {
          0: { fontStyle: 'bold', textColor: [29, 78, 216] },
          1: { fontStyle: 'bold' },
          2: { fontStyle: 'bold', textColor: [51, 65, 85] },
          3: { cellWidth: 130 },
          4: { fontStyle: 'bold', cellWidth: 90 },
          5: { cellWidth: 160 },
          6: { halign: 'center', fontStyle: 'bold' },
          7: { halign: 'center' },
          8: { halign: 'center', fontStyle: 'bold' },
        },
        foot: [
          [
            `Summary (${rows.length} Receipts)`,
            '',
            '',
            '',
            '',
            '',
            `${totals.cbm}${totals.cbm !== '-' ? ' m³' : ''}`,
            `${totals.weight}`,
            `${totals.ctn}${totals.ctn !== '-' ? ' ctn' : ''}`,
          ],
        ],
        footStyles: {
          fillColor: [226, 232, 240],
          textColor: [15, 23, 42],
          fontStyle: 'bold',
        },
      });

      const filename = `${headerTitle.replace(/[^a-zA-Z0-9_-]/g, '_')}_ETA_${new Date().toISOString().slice(0, 10)}.pdf`;
      const pdfBlob = doc.output('blob');
      const file = new File([pdfBlob], filename, { type: 'application/pdf' });

      if (!returnFile) {
        doc.save(filename);
      }
      return file;
    } catch (err) {
      console.error('PDF generation failed:', err);
      alert('Unable to generate PDF. Please try again.');
      return null;
    } finally {
      setBusyExportId(null);
    }
  };

  /**
   * Generate Public-Link-format JPG (Offscreen 1450px sandbox, exact Public Link Cargo Master Status Table)
   */
  const generatePublicStyleJpg = async (entry: ChatEntry, returnFile = false): Promise<File | null> => {
    const rows = entry.items || [];
    if (rows.length === 0) return null;

    setBusyExportId(`${entry.id}-jpg`);
    let sandbox: HTMLElement | null = null;
    try {
      const exportWidth = 1450;
      const headerTitle = entry.searchValue || 'Cargo Tracking';
      const totals = computeTotals(rows);

      sandbox = document.createElement('div');
      sandbox.style.position = 'fixed';
      sandbox.style.top = '0';
      sandbox.style.left = '0';
      sandbox.style.width = `${exportWidth}px`;
      sandbox.style.zIndex = '-99999';
      sandbox.style.pointerEvents = 'none';
      sandbox.style.backgroundColor = '#ffffff';

      const card = document.createElement('div');
      card.style.width = `${exportWidth}px`;
      card.style.backgroundColor = '#ffffff';
      card.style.border = '1px solid #cbd5e1';
      card.style.borderRadius = '16px';
      card.style.overflow = 'hidden';
      card.style.fontFamily = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';

      const rowsHtml = rows
        .map((r, idx) => {
          const isDeliv = /deliver/i.test(r.status || '');
          const effDate = isDeliv ? r.deliveryDate || r.markedDate || r.eta : r.eta;
          const dateText = effDate ? formatGlobalDate(effDate) : 'Pending Schedule';
          const cleanStat = cleanStatusText(r.status);
          const daysText = isDeliv ? 'Completed' : formatRemainDaysLabel(r.remainDays);
          const bg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
          const statusBg = isDeliv
            ? 'background:#dcfce7;color:#166534;border:1px solid #86efac;'
            : cleanStat.toLowerCase().includes('arrived')
            ? 'background:#dbeafe;color:#1e40af;border:1px solid #93c5fd;'
            : cleanStat.toLowerCase().includes('clearance')
            ? 'background:#f3e8ff;color:#6b21a8;border:1px solid #d8b4fe;'
            : 'background:#fef3c7;color:#92400e;border:1px solid #fcd34d;';

          return `
            <tr style="background:${bg};border-bottom:1px solid #e2e8f0;">
              <td style="padding:12px 14px;font-weight:700;color:#1d4ed8;font-family:monospace;font-size:12px;">
                ${escapeHtml(r.receiptNo)}${r.warehouse ? `<div style="font-size:10px;color:#64748b;font-weight:600;">${escapeHtml(r.warehouse)} WH</div>` : ''}
              </td>
              <td style="padding:12px 14px;font-weight:700;color:#0f172a;font-size:12px;">${escapeHtml(r.marka || '-')}</td>
              <td style="padding:12px 14px;font-weight:700;color:#334155;font-family:monospace;font-size:12px;">${escapeHtml(r.containerNo || '-')}</td>
              <td style="padding:12px 14px;color:#1e293b;font-size:12px;">${escapeHtml(r.itemName || '-')}</td>
              <td style="padding:12px 14px;">
                <span style="display:inline-block;padding:4px 10px;border-radius:9999px;font-size:11px;font-weight:800;${statusBg}">
                  ${escapeHtml(isDeliv ? 'Delivered' : cleanStat)}
                </span>
              </td>
              <td style="padding:12px 14px;font-size:12px;">
                <div style="font-weight:800;color:#0f172a;">${escapeHtml(isDeliv ? `Delivered: ${dateText}` : dateText)}</div>
                <div style="font-size:11px;color:#2563eb;font-weight:700;">${escapeHtml(daysText)}</div>
              </td>
              <td style="padding:12px 14px;text-align:center;font-weight:800;color:#0f172a;font-size:12px;">${escapeHtml(r.cbm && r.cbm !== '-' ? `${r.cbm} m³` : '-')}</td>
              <td style="padding:12px 14px;text-align:center;font-weight:700;color:#334155;font-size:12px;">${escapeHtml(r.weight || '-')}</td>
              <td style="padding:12px 14px;text-align:center;font-weight:800;color:#0f172a;font-size:12px;">${escapeHtml(r.ctn && r.ctn !== '-' ? `${r.ctn} ctn` : '-')}</td>
            </tr>
          `;
        })
        .join('');

      card.innerHTML = `
        <div style="padding:20px 24px;background:linear-gradient(90deg,#0f172a,#172554,#0f172a);color:#ffffff;display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:18px;font-weight:900;letter-spacing:0.5px;text-transform:uppercase;">US INTERNATIONAL LOGISTICS</div>
            <div style="font-size:12px;color:#cbd5e1;margin-top:3px;">Cargo Master Status Table • Live Shipment Tracking</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <span style="background:rgba(37,99,235,0.65);border:1px solid rgba(96,165,250,0.5);color:#ffffff;font-weight:700;font-size:12px;padding:6px 14px;border-radius:9999px;">
              ${entry.searchType === 'container' ? 'Container' : entry.searchType === 'receipt' ? 'Receipt' : 'Marka'}: ${escapeHtml(headerTitle)}
            </span>
            <span style="background:rgba(16,185,129,0.2);border:1px solid rgba(52,211,153,0.45);color:#6ee7b7;font-weight:700;font-size:12px;padding:6px 14px;border-radius:9999px;">
              24 hrs Live Tracking
            </span>
          </div>
        </div>
        <table style="width:100%;border-collapse:collapse;table-layout:fixed;">
          <thead>
            <tr style="background:#0f172a;color:#ffffff;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.04em;">
              <th style="width:13%;padding:12px 14px;text-align:left;">Receipt No.</th>
              <th style="width:10%;padding:12px 14px;text-align:left;">Marka</th>
              <th style="width:11%;padding:12px 14px;text-align:left;">Container No.</th>
              <th style="width:23%;padding:12px 14px;text-align:left;">Item Name</th>
              <th style="width:11%;padding:12px 14px;text-align:left;">Status</th>
              <th style="width:18%;padding:12px 14px;text-align:left;">ETA &amp; Days to Come</th>
              <th style="width:5%;padding:12px 14px;text-align:center;">CBM</th>
              <th style="width:4.5%;padding:12px 14px;text-align:center;">Weight</th>
              <th style="width:4.5%;padding:12px 14px;text-align:center;">CTN</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
          <tfoot>
            <tr style="background:#e2e8f0;color:#0f172a;font-weight:800;font-size:12px;">
              <td colspan="6" style="padding:12px 14px;">Summary (${rows.length} Receipts)</td>
              <td style="padding:12px 14px;text-align:center;">${escapeHtml(totals.cbm)}${totals.cbm !== '-' ? ' m³' : ''}</td>
              <td style="padding:12px 14px;text-align:center;">${escapeHtml(totals.weight)}</td>
              <td style="padding:12px 14px;text-align:center;">${escapeHtml(totals.ctn)}${totals.ctn !== '-' ? ' ctn' : ''}</td>
            </tr>
          </tfoot>
        </table>
      `;

      sandbox.appendChild(card);
      document.body.appendChild(sandbox);
      await new Promise((r) => setTimeout(r, 100));

      const targetHeight = Math.max(card.offsetHeight, card.scrollHeight, 300);
      let dataUrl = '';
      try {
        dataUrl = await toJpeg(card, {
          quality: 0.96,
          pixelRatio: 2,
          backgroundColor: '#ffffff',
          skipFonts: true,
          width: exportWidth,
          height: targetHeight,
        });
      } catch {
        dataUrl = await toPng(card, {
          pixelRatio: 2,
          backgroundColor: '#ffffff',
          skipFonts: true,
          width: exportWidth,
          height: targetHeight,
        });
      }

      const filename = `${headerTitle.replace(/[^a-zA-Z0-9_-]/g, '_')}_ETA_${new Date().toISOString().slice(0, 10)}.jpg`;
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      const file = new File([blob], filename, { type: 'image/jpeg' });

      if (!returnFile) {
        const a = document.createElement('a');
        a.download = filename;
        a.href = dataUrl;
        a.click();
      }
      return file;
    } catch (err) {
      console.error('JPG generation failed:', err);
      alert('Unable to generate JPG image. Please try again.');
      return null;
    } finally {
      if (sandbox && sandbox.parentNode) {
        sandbox.parentNode.removeChild(sandbox);
      }
      setBusyExportId(null);
    }
  };

  const handleShareResult = async (entry: ChatEntry, mode: 'jpg' | 'pdf') => {
    const file = mode === 'jpg' ? await generatePublicStyleJpg(entry, true) : await generatePublicStylePdf(entry, true);
    if (!file) return;

    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const linkText =
      entry.publicLinks && entry.publicLinks.length > 0
        ? `\nLive Tracking Link: ${origin}${entry.publicLinks[0].url}`
        : '';

    if (typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          title: `US International Logistics - ETA Report (${entry.searchValue || 'Cargo'})`,
          text: `Cargo ETA Update for ${entry.searchValue || 'Shipment'}${linkText}`,
          files: [file],
        });
        return;
      } catch {}
    }

    // Fallback: download file + open WhatsApp text summary
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(url);

    const summaryText = `US INTERNATIONAL LOGISTICS\nETA Report (${entry.searchValue || 'Cargo'}): ${entry.items?.length || 0} receipt(s)${linkText}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(summaryText)}`, '_blank');
  };

  const copyLink = (relativeUrl: string) => {
    const full = typeof window !== 'undefined' ? `${window.location.origin}${relativeUrl}` : relativeUrl;
    navigator.clipboard.writeText(full);
    setCopiedUrl(relativeUrl);
    setTimeout(() => setCopiedUrl(null), 2000);
  };

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="fixed bottom-5 right-5 z-50 flex items-center space-x-2.5 px-4 py-3 rounded-2xl bg-gradient-to-r from-orange-600 via-amber-600 to-orange-700 hover:from-orange-500 hover:to-amber-500 text-white font-black text-xs shadow-2xl border border-orange-300/40 transition transform hover:scale-105 cursor-pointer"
      >
        <div className="p-1.5 bg-white/20 rounded-xl">
          <Bot className="w-4 h-4" />
        </div>
        <div className="text-left">
          <div className="leading-tight">AI ETA Assistant</div>
          <div className="text-[10px] font-medium text-orange-100">Marka • Receipt • Container</div>
        </div>
        <Sparkles className="w-3.5 h-3.5 text-yellow-200 animate-pulse" />
      </button>
    );
  }

  return (
    <div
      className={`fixed bottom-4 right-4 z-50 w-[94vw] sm:w-[440px] bg-white rounded-2xl shadow-2xl border border-slate-300 overflow-hidden flex flex-col transition-all ${
        isMinimized ? 'h-14' : 'h-[80vh] max-h-[650px]'
      }`}
    >
      {/* Header */}
      <div className="px-4 py-3 bg-gradient-to-r from-slate-900 via-orange-950 to-slate-900 text-white flex items-center justify-between shrink-0">
        <div className="flex items-center space-x-2.5">
          <div className="p-1.5 bg-orange-500/20 border border-orange-400/40 rounded-xl">
            <Bot className="w-4 h-4 text-orange-300" />
          </div>
          <div>
            <h3 className="text-xs font-black tracking-wide flex items-center space-x-1.5">
              <span>Operations AI ETA Chatbot</span>
              <Sparkles className="w-3 h-3 text-amber-300" />
            </h3>
            <p className="text-[10px] text-slate-300">
              Search ETA by Marka, Receipt or Container • JPG &amp; PDF Export
            </p>
          </div>
        </div>
        <div className="flex items-center space-x-1">
          <button
            type="button"
            onClick={() => setIsMinimized(!isMinimized)}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer"
            title={isMinimized ? 'Expand' : 'Minimize'}
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {!isMinimized && (
        <>
          {/* Quick Query Chips */}
          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-1.5 overflow-x-auto text-[10px] shrink-0">
            <span className="font-bold text-slate-500 shrink-0 flex items-center gap-1">
              <Search className="w-3 h-3" /> Try:
            </span>
            <button
              type="button"
              onClick={() => setInput('Marka ')}
              className="px-2 py-1 rounded-lg bg-white border border-slate-300 hover:border-orange-400 text-slate-700 font-semibold shrink-0 cursor-pointer"
            >
              By Marka + Link
            </button>
            <button
              type="button"
              onClick={() => setInput('Receipt ')}
              className="px-2 py-1 rounded-lg bg-white border border-slate-300 hover:border-orange-400 text-slate-700 font-semibold shrink-0 cursor-pointer"
            >
              By Receipt No. + Link
            </button>
            <button
              type="button"
              onClick={() => setInput('Container USSI-')}
              className="px-2 py-1 rounded-lg bg-white border border-slate-300 hover:border-orange-400 text-slate-700 font-semibold shrink-0 cursor-pointer"
            >
              By Container No.
            </button>
            <button
              type="button"
              onClick={() => handleSend('In Transit Containers')}
              className="px-2 py-1 rounded-lg bg-white border border-slate-300 hover:border-orange-400 text-slate-700 font-semibold shrink-0 cursor-pointer"
            >
              In Transit Fleet
            </button>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 bg-slate-100/60">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs shadow-2xs space-y-2 ${
                    m.role === 'user'
                      ? 'bg-orange-600 text-white rounded-br-xs'
                      : 'bg-white text-slate-800 border border-slate-200 rounded-bl-xs'
                  }`}
                >
                  <div className="whitespace-pre-wrap leading-relaxed">{renderFormattedContent(m.content)}</div>

                  {/* Matched Public Tracking Links (ONLY for Marka / Receipt queries) */}
                  {m.publicLinks && m.publicLinks.length > 0 && (
                    <div className="pt-2 border-t border-slate-200 space-y-1.5">
                      <div className="text-[10px] font-black uppercase tracking-wider text-emerald-800 flex items-center gap-1">
                        <Link2 className="w-3 h-3" />
                        <span>Existing Public Tracking Link(s)</span>
                      </div>
                      {m.publicLinks.map((lnk) => (
                        <div
                          key={lnk.token}
                          className="flex items-center justify-between gap-2 bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5 text-[11px]"
                        >
                          <a
                            href={lnk.url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-bold text-emerald-900 hover:underline flex items-center gap-1 truncate"
                          >
                            <ExternalLink className="w-3 h-3 shrink-0" />
                            <span className="truncate">{lnk.name} ({lnk.url})</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => copyLink(lnk.url)}
                            className="px-2 py-0.5 bg-white border border-emerald-300 rounded-lg text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 shrink-0 cursor-pointer flex items-center gap-1"
                          >
                            {copiedUrl === lnk.url ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedUrl === lnk.url ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Preview + JPG / PDF Download & Share Buttons (Public Link Format) */}
                  {m.items && m.items.length > 0 && (
                    <div className="pt-2 border-t border-slate-200 space-y-2">
                      <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                        {m.items.slice(0, 8).map((it, idx) => (
                          <div
                            key={`${it.receiptNo}-${idx}`}
                            className="p-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px] space-y-0.5"
                          >
                            <div className="flex items-center justify-between font-bold">
                              <span className="font-mono text-blue-700">#{it.receiptNo}</span>
                              <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 text-[10px]">
                                {it.status}
                              </span>
                            </div>
                            <div className="text-slate-700 flex items-center justify-between">
                              <span>Marka: <strong>{it.marka}</strong></span>
                              <span className="font-mono">{it.containerNo}</span>
                            </div>
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="font-bold text-orange-800">ETA: {it.etaDisplay}</span>
                              {it.totalTakingDays !== null && it.totalTakingDays !== undefined && (
                                <span className="text-indigo-700 font-bold">
                                  Taking Time: {it.totalTakingDays}d
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                        {m.items.length > 8 && (
                          <div className="text-[10px] text-slate-500 text-center font-semibold">
                            +{m.items.length - 8} more rows included in JPG &amp; PDF download
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => generatePublicStyleJpg(m, false)}
                          disabled={busyExportId === `${m.id}-jpg`}
                          className="flex-1 min-w-[90px] px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{busyExportId === `${m.id}-jpg` ? 'JPG...' : 'Download JPG'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => generatePublicStylePdf(m, false)}
                          disabled={busyExportId === `${m.id}-pdf`}
                          className="flex-1 min-w-[90px] px-2.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>{busyExportId === `${m.id}-pdf` ? 'PDF...' : 'Download PDF'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleShareResult(m, 'jpg')}
                          className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer"
                          title="Share JPG / Link via WhatsApp or Share Sheet"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>Share</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <span className="text-[9.5px] text-slate-400 mt-0.5 px-1">{m.timestamp}</span>
              </div>
            ))}

            {loading && (
              <div className="flex items-center space-x-2 text-xs text-slate-600 bg-white border border-slate-200 rounded-2xl px-3.5 py-2.5 w-fit shadow-2xs">
                <RefreshCw className="w-3.5 h-3.5 text-orange-600 animate-spin" />
                <span>Searching ETA &amp; links...</span>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="p-2.5 bg-white border-t border-slate-200 flex items-center space-x-2 shrink-0"
          >
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask ETA by Marka, Receipt No., or Container..."
              className="flex-1 text-xs px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="p-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white transition cursor-pointer"
              title="Send Query"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </>
      )}
    </div>
  );
}
