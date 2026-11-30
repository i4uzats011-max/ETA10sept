import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import ReceiptTracking from '@/models/ReceiptTracking';
import { isOperationsHeadAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import { computeContainerStatus } from '@/lib/containerStatus';
import { formatGlobalDate, parseReceiptDate } from '@/lib/dateUtils';
import { callGeminiForChat } from '@/lib/geminiChatFallback';
import { parseMetricNumber } from '@/lib/metricUtils';

export const dynamic = 'force-dynamic';

type QuerySearchType = 'container' | 'receipt' | 'marka' | 'general';

interface ExtractedIntent {
  searchType: QuerySearchType;
  searchValue: string;
  wantsLink: boolean;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function computeRemainDays(etaStr?: string | null): number | null {
  if (!etaStr || /^(—|-|n\/a|pending)$/i.test(etaStr.trim())) return null;
  const parsed = parseReceiptDate(etaStr);
  if (!parsed || isNaN(parsed.getTime())) return null;
  const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
  const todayUtc = Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate());
  const etaUtc = Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate());
  return Math.round((etaUtc - todayUtc) / 86400000);
}

function computeTakingDays(loadStr?: string | null, etaStr?: string | null): number | null {
  if (!loadStr || !etaStr) return null;
  const l = parseReceiptDate(loadStr);
  const e = parseReceiptDate(etaStr);
  if (!l || !e) return null;
  const lUtc = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate());
  const eUtc = Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate());
  return Math.round((eUtc - lUtc) / 86400000);
}

/**
 * Deterministic fast intent parser + optional AI extraction for natural language queries.
 */
async function extractQueryIntent(userText: string): Promise<ExtractedIntent> {
  const clean = userText.trim();
  const lower = clean.toLowerCase();
  const wantsLink = /\b(link|url|public\s*link|track\s*link|share|लिंक)\b/i.test(clean);

  // 1. Direct ISO carrier container number (e.g. MSCU1234567) or internal container alias (e.g. USSI-322, USI-01)
  const isoContainerMatch = clean.match(/\b([A-Z]{4}\d{7})\b/i);
  if (isoContainerMatch) {
    return { searchType: 'container', searchValue: isoContainerMatch[1].toUpperCase(), wantsLink };
  }

  const aliasMatch = clean.match(/\b((?:USSI|USI)[-_ ]*\d{1,4})\b/i);
  if (aliasMatch) {
    return { searchType: 'container', searchValue: aliasMatch[1].toUpperCase().replace(/\s+/g, '-'), wantsLink };
  }

  // 2. Explicit keyword prefixes
  const explicitContainer = clean.match(/(?:container|cont|कंटेनर)\s*(?:no\.?|number|#|:|-|का|के)?\s*([A-Za-z0-9_-]{2,20})/i);
  if (explicitContainer && /\d/.test(explicitContainer[1])) {
    const val = explicitContainer[1].trim();
    return {
      searchType: 'container',
      searchValue: /^\d{2,4}$/.test(val) ? `USSI-${val}` : val.toUpperCase(),
      wantsLink,
    };
  }

  const explicitReceipt = clean.match(/(?:receipt|rcpt|rec|रिसीट|रसीद)\s*(?:no\.?|number|#|:|-|का|के)?\s*([A-Za-z0-9_-]{4,20})/i);
  if (explicitReceipt) {
    return { searchType: 'receipt', searchValue: explicitReceipt[1].trim(), wantsLink };
  }

  const explicitMarka = clean.match(/(?:marka|mark|मार्का|मार्क|party)\s*(?:name|#|:|-|का|के)?\s*([A-Za-z0-9_.\-/ ]{2,40})/i);
  if (explicitMarka) {
    const cleanedMarka = explicitMarka[1]
      .replace(/\b(ka|ke|ki|eta|status|link|public|do|batao|btayiye|chahiye|details|check|find)\b/gi, '')
      .trim();
    if (cleanedMarka) {
      return { searchType: 'marka', searchValue: cleanedMarka, wantsLink };
    }
  }

  // 3. Standalone numeric receipt (6+ digits) vs short 3-digit container shorthand
  const longDigitMatch = clean.match(/\b(\d{6,14})\b/);
  if (longDigitMatch) {
    return { searchType: 'receipt', searchValue: longDigitMatch[1], wantsLink };
  }

  // 4. Ask Gemini to classify natural-language intent if ambiguous
  try {
    const aiRaw = await callGeminiForChat(
      `Extract the logistics lookup target from the user query. Reply ONLY with compact JSON: {"searchType":"marka"|"receipt"|"container"|"general","searchValue":"string","wantsLink":boolean}. Strip filler words like eta, link, batao, do, ka, status.`,
      [{ role: 'user', content: clean }]
    );
    if (aiRaw) {
      const jsonMatch = aiRaw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed.searchValue && ['marka', 'receipt', 'container', 'general'].includes(parsed.searchType)) {
          return {
            searchType: parsed.searchType,
            searchValue: String(parsed.searchValue).trim(),
            wantsLink: Boolean(parsed.wantsLink || wantsLink),
          };
        }
      }
    }
  } catch {}

  // 5. Fallback: treat stripped query text as Marka / general search
  const stripped = clean
    .replace(/\b(eta|status|public|tracking|link|url|ka|ke|ki|ko|se|me|do|batao|chahiye|find|search|check|show|give|please|for|the|of|and|with|by)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    searchType: stripped ? 'marka' : 'general',
    searchValue: stripped || clean,
    wantsLink,
  };
}

export async function POST(req: NextRequest) {
  if (!isOperationsHeadAuthenticated(req) && !isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = Array.isArray(body.messages)
      ? body.messages
      : [];
    const rawQuery = String(body.query || messages[messages.length - 1]?.content || '').trim();

    if (!rawQuery) {
      return NextResponse.json({ error: 'Query message is required' }, { status: 400 });
    }

    const intent = await extractQueryIntent(rawQuery);
    const val = intent.searchValue;
    const escapedVal = escapeRegex(val);
    const exactRegex = new RegExp(`^${escapedVal}$`, 'i');
    const partialRegex = new RegExp(escapedVal, 'i');

    let matchedShipments: any[] = [];
    let matchedWhReceipts: any[] = [];
    let matchedContainers: any[] = [];

    if (intent.searchType === 'container') {
      const fuzzyPattern = escapedVal.replace(/[-_\s]+/g, '[-_\\s]*');
      const contRegex = new RegExp(`^${fuzzyPattern}$`, 'i');
      matchedContainers = await Container.find({
        $or: [
          { container: contRegex },
          { containerNumber: contRegex },
          { container: partialRegex },
          { containerNumber: partialRegex },
        ],
      })
        .limit(10)
        .lean();

      const contAliases = matchedContainers.map((c: any) => c.container).filter(Boolean);
      matchedShipments = await Shipment.find({
        $or: [
          ...(contAliases.length > 0 ? [{ container: { $in: contAliases } }] : []),
          { container: contRegex },
          { containerNumber: contRegex },
        ],
      })
        .sort({ receipt: 1 })
        .limit(150)
        .lean();
    } else if (intent.searchType === 'receipt') {
      const [ships, whs] = await Promise.all([
        Shipment.find({ receipt: exactRegex }).sort({ uploadedAt: -1 }).limit(50).lean(),
        WarehouseReceipt.find({ receipt: exactRegex }).sort({ uploadedAt: -1 }).limit(20).lean(),
      ]);
      matchedShipments = ships;
      matchedWhReceipts = whs;

      // Fallback partial match if exact didn't hit
      if (matchedShipments.length === 0 && matchedWhReceipts.length === 0) {
        const [pShips, pWhs] = await Promise.all([
          Shipment.find({ receipt: partialRegex }).limit(50).lean(),
          WarehouseReceipt.find({ receipt: partialRegex }).limit(20).lean(),
        ]);
        matchedShipments = pShips;
        matchedWhReceipts = pWhs;
      }
    } else {
      // Marka / Party search (also check if user actually typed a receipt or container)
      const [ships, whs] = await Promise.all([
        Shipment.find({
          $or: [
            { mainMarka: partialRegex },
            { subMarka: partialRegex },
            { party: partialRegex },
            { receipt: exactRegex },
          ],
        })
          .sort({ uploadedAt: -1 })
          .limit(120)
          .lean(),
        WarehouseReceipt.find({
          $or: [
            { mainMarka: partialRegex },
            { subMarka: partialRegex },
            { party: partialRegex },
            { receipt: exactRegex },
          ],
        })
          .sort({ uploadedAt: -1 })
          .limit(120)
          .lean(),
      ]);
      matchedShipments = ships;
      matchedWhReceipts = whs;
    }

    // Load container metadata for all referenced containers
    const referencedContainers = Array.from(
      new Set([
        ...matchedContainers.map((c: any) => c.container).filter(Boolean),
        ...matchedShipments.map((s: any) => s.container).filter(Boolean),
      ])
    );

    const containerDocs =
      referencedContainers.length > 0
        ? await Container.find({ container: { $in: referencedContainers } }).lean()
        : matchedContainers;

    const containerMap = new Map<string, any>();
    for (const c of containerDocs) {
      if (c.container) containerMap.set(String(c.container).toUpperCase().trim(), c);
    }

    // Also fetch WarehouseReceipt info for matchedShipments for fallback commodity/marka
    const shipReceiptNos = Array.from(new Set(matchedShipments.map((s: any) => s.receipt).filter(Boolean)));
    const extraWh =
      shipReceiptNos.length > 0
        ? await WarehouseReceipt.find({ receipt: { $in: shipReceiptNos } })
            .select('receipt warehouse mainMarka subMarka party commodity english quantity weight volume date')
            .lean()
        : [];
    const whByReceipt = new Map<string, any>();
    for (const w of [...matchedWhReceipts, ...extraWh]) {
      if (w.receipt) {
        whByReceipt.set(String(w.receipt).toUpperCase().trim(), w);
      }
    }

    // Build standardized Public-Link-Compatible rows
    const items: any[] = [];
    const seenKeys = new Set<string>();

    for (const s of matchedShipments) {
      const cAlias = String(s.container || '').trim();
      const cDoc = containerMap.get(cAlias.toUpperCase());
      const wh = whByReceipt.get(String(s.receipt || '').toUpperCase().trim());

      const effectiveEta =
        (cDoc?.eta && !/^(pending|n\/a|—)$/i.test(cDoc.eta) ? cDoc.eta : null) ||
        (cDoc?.destinationDate && !/^(pending|n\/a|—)$/i.test(cDoc.destinationDate) ? cDoc.destinationDate : null) ||
        (s.eta && !/^(pending|n\/a|—)$/i.test(s.eta) ? s.eta : null) ||
        (s.destinationDate && !/^(pending|n\/a|—)$/i.test(s.destinationDate) ? s.destinationDate : null) ||
        null;

      const statusRes = computeContainerStatus({
        container: cAlias || s.container,
        containerNumber: cDoc?.containerNumber ?? s.containerNumber,
        isDelivered: Boolean(s.isDelivered || cDoc?.isDelivered),
        deliveryDate: s.deliveryDate || cDoc?.deliveryDate,
        status: s.status || cDoc?.status,
        destinationDate: cDoc?.destinationDate || s.destinationDate,
        eta: effectiveEta,
        rawEta: cDoc?.rawEta || s.rawEta,
        portDate: cDoc?.portDate,
        shippedTo: cDoc?.shippedTo || s.shippedTo,
        remarks: cDoc?.remarks,
      });

      const loadDate = cDoc?.loadingDate || cDoc?.startDate || s.loadingDate || s.startDate || '';
      const totalTakingDays = computeTakingDays(loadDate, effectiveEta);
      const remainDays = computeRemainDays(effectiveEta);

      const rowKey = `${String(s.receipt || '').toUpperCase()}___${cAlias.toUpperCase()}`;
      if (seenKeys.has(rowKey)) continue;
      seenKeys.add(rowKey);

      items.push({
        receiptNo: s.receipt || '-',
        warehouse: s.warehouse || wh?.warehouse || '',
        marka: s.mainMarka || s.subMarka || wh?.mainMarka || wh?.subMarka || s.party || '-',
        containerNo: cAlias || '-',
        itemName: s.english || s.commodity || wh?.english || wh?.commodity || 'Commercial Cargo',
        status: statusRes.status,
        eta: effectiveEta,
        etaDisplay: effectiveEta ? formatGlobalDate(effectiveEta) : 'Pending Schedule',
        deliveryDate: s.deliveryDate || cDoc?.deliveryDate || null,
        markedDate: cDoc?.loadingDate || s.loadingDate || null,
        loadingDate: loadDate ? formatGlobalDate(loadDate) : '—',
        totalTakingDays,
        remainDays,
        cbm: s.volume ? String(Number(parseMetricNumber(s.volume).toFixed(2))) : '-',
        weight: s.weight ? `${Number(parseMetricNumber(s.weight).toFixed(1))} KG` : '-',
        ctn: s.quantity ? String(s.quantity) : '-',
      });
    }

    // Add unloaded WarehouseReceipts (not in any shipment) when searching by Receipt or Marka
    if (intent.searchType !== 'container') {
      for (const w of matchedWhReceipts) {
        const rUpper = String(w.receipt || '').toUpperCase().trim();
        const alreadyInItems = Array.from(seenKeys).some((k) => k.startsWith(`${rUpper}___`));
        if (alreadyInItems) continue;

        items.push({
          receiptNo: w.receipt || '-',
          warehouse: w.warehouse || '',
          marka: w.mainMarka || w.subMarka || w.party || '-',
          containerNo: '-',
          itemName: w.english || w.commodity || 'Warehouse Cargo',
          status: w.isDelivered ? 'Delivered' : 'Received in Warehouse',
          eta: null,
          etaDisplay: 'Pending Allocation',
          deliveryDate: w.deliveryDate || null,
          markedDate: w.date || null,
          loadingDate: '—',
          totalTakingDays: null,
          remainDays: null,
          cbm: w.volume ? String(Number(parseMetricNumber(w.volume).toFixed(2))) : '-',
          weight: w.weight ? `${Number(parseMetricNumber(w.weight).toFixed(1))} KG` : '-',
          ctn: w.quantity ? String(w.quantity) : '-',
        });
      }
    }

    // PUBLIC TRACKING LINK LOOKUP:
    // STRICT RULE: ONLY return pre-generated public links when searched by Marka or Receipt Number.
    // NEVER return public links when searched by Container Number (multiple parties share one container).
    let publicLinks: Array<{ token: string; name: string; url: string; matchedCount: number }> = [];
    if (intent.searchType === 'receipt' || intent.searchType === 'marka') {
      const receiptSet = Array.from(
        new Set(items.map((i) => i.receiptNo).filter((r) => r && r !== '-'))
      );

      const linkOrFilters: any[] = [];
      if (intent.searchType === 'receipt') {
        linkOrFilters.push({ 'receipts.receiptNo': exactRegex });
        if (receiptSet.length > 0) {
          linkOrFilters.push({ 'receipts.receiptNo': { $in: receiptSet } });
        }
      } else {
        linkOrFilters.push({ name: partialRegex });
        linkOrFilters.push({ 'receipts.marka': partialRegex });
        if (receiptSet.length > 0) {
          linkOrFilters.push({ 'receipts.receiptNo': { $in: receiptSet } });
        }
      }

      if (linkOrFilters.length > 0) {
        const trackingDocs = await ReceiptTracking.find({ $or: linkOrFilters })
          .select('token name receipts')
          .sort({ updatedAt: -1 })
          .limit(10)
          .lean();

        publicLinks = trackingDocs.map((t: any) => ({
          token: t.token,
          name: t.name || 'Tracking Link',
          url: `/track/${t.token}`,
          matchedCount: Array.isArray(t.receipts) ? t.receipts.length : 0,
        }));
      }
    }

    // Build concise summary reply (via Gemini if available, with deterministic fallback)
    const linkNotice =
      intent.searchType === 'container'
        ? 'Note: Public tracking links are NOT shared for container-level queries because one container holds multiple parties; use Marka or Receipt Number for a public link.'
        : publicLinks.length > 0
        ? `Pre-generated Public Tracking Link(s) found: ${publicLinks.map((l) => `${l.name} (${l.url})`).join(', ')}`
        : 'No pre-generated public tracking link exists in DB for this query yet.';

    let reply = '';
    if (items.length === 0 && matchedContainers.length === 0) {
      reply = `No shipment, receipt, or container records found matching "${val}" (${intent.searchType}). Please verify the Marka name, Receipt No., or Container No.`;
    } else {
      const summaryLines = items.slice(0, 12).map(
        (it, idx) =>
          `${idx + 1}. Receipt ${it.receiptNo} | Marka: ${it.marka} | Container: ${it.containerNo} | Status: ${it.status} | ETA: ${it.etaDisplay}${it.totalTakingDays !== null ? ` | Total Taking Time: ${it.totalTakingDays} Days` : ''} | ${it.ctn} CTN, ${it.cbm} CBM, ${it.weight}`
      );

      const contextPrompt = `User Query: ${rawQuery}
Search Mode: ${intent.searchType.toUpperCase()} ("${val}")
Matched Records (${items.length}):
${summaryLines.join('\n')}
${linkNotice}

Reply briefly and clearly to the Operations Head in the same language they used (Hindi/Hinglish/English). Highlight ETA, Status, Loading-to-ETA Taking Time, and mention that they can download JPG/PDF or open the public link below if available.`;

      const aiReply = await callGeminiForChat(
        'You are the Operations Head AI ETA Assistant for US International Logistics. Be concise, accurate, never invent dates or links not provided in context.',
        [{ role: 'user', content: contextPrompt }]
      );

      if (aiReply) {
        reply = aiReply;
      } else {
        const first = items[0];
        if (intent.searchType === 'container') {
          reply = `Container **${first?.containerNo || val}** (${items.length} shipment${items.length > 1 ? 's' : ''}): Status **${first?.status || 'In Transit'}**, ETA **${first?.etaDisplay || 'Pending'}**${first?.totalTakingDays !== null ? ` (Total Taking Time: ${first.totalTakingDays} Days)` : ''}. Public tracking links are restricted to Marka or Receipt Number queries.`;
        } else {
          reply = `Found **${items.length}** record${items.length > 1 ? 's' : ''} for **${val}** (${intent.searchType.toUpperCase()}). Latest ETA: **${first?.etaDisplay || 'Pending'}** (${first?.status || 'In Transit'}).${publicLinks.length > 0 ? ` ${publicLinks.length} public tracking link(s) attached below.` : ''}`;
        }
      }
    }

    return NextResponse.json({
      success: true,
      reply,
      searchType: intent.searchType,
      searchValue: val,
      wantsLink: intent.wantsLink,
      items,
      publicLinks,
    });
  } catch (error: any) {
    console.error('[Operations AI Chat Error]:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to process ETA chatbot query' },
      { status: 500 }
    );
  }
}
