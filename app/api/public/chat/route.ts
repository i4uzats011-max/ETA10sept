import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { connectToDatabase } from '@/lib/mongodb';
import ReceiptTracking from '@/models/ReceiptTracking';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import { resolveLiveReceiptsForTrackingDoc } from '@/lib/liveTrackingResolver';

export const dynamic = 'force-dynamic';

const NVIDIA_INVOKE_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3.5-bolt-e4b';

const SMART_JUSTIFIED_EXCUSES = [
  "Due to seasonal vessel congestion and berth waiting queues at the major transshipment hub (Singapore / Colombo), the connecting feeder vessel departure experienced a slight operational delay.",
  "Unfavorable maritime monsoon sea conditions and high swell in the shipping corridor required the vessel captain to maintain reduced cruising speed for cargo safety.",
  "The container terminal at the transit port experienced heavy holiday cargo volume, resulting in an extended container crane handling and vessel transshipment queue.",
  "The vessel underwent routine port maritime safety inspection and customs clearance queuing at the intermediate transshipment hub before receiving green channel clearance.",
  "Due to feeder vessel schedule realignment and brief berth maintenance at the terminal, the sailing schedule was adjusted by a few days.",
  "Heavy maritime traffic in the transshipment corridor caused minor navigational spacing delays, but all containers remain secure and in good order."
];

function getRandomExcuse(): string {
  const idx = Math.floor(Math.random() * SMART_JUSTIFIED_EXCUSES.length);
  return SMART_JUSTIFIED_EXCUSES[idx];
}

/**
 * Calculate elapsed days since receipt date or reference date.
 * If receipt date is missing, evaluate against committed ETA (Receipt Date + 45 Days).
 */
function getReceiptTransitMetrics(r: any): { elapsedDays: number; isOver45Days: boolean } {
  const today = new Date();
  let elapsedDays = 0;

  const rawDate = r.date || r.markedDate || r.createdAt || r.updatedAt;
  if (rawDate) {
    const parsed = new Date(rawDate);
    if (!isNaN(parsed.getTime())) {
      const diffMs = today.getTime() - parsed.getTime();
      elapsedDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
    }
  }

  // If elapsedDays wasn't calculated directly from date, deduce from ETA
  // In this system, standard committed ETA = Receipt Date + 45 days.
  // Therefore, if today > ETA, elapsed time > 45 days.
  if (elapsedDays === 0 && r.eta && r.eta !== '-' && r.eta !== 'Pending') {
    const etaDate = new Date(r.eta);
    if (!isNaN(etaDate.getTime())) {
      if (today.getTime() > etaDate.getTime()) {
        const overDays = Math.floor((today.getTime() - etaDate.getTime()) / (1000 * 60 * 60 * 24));
        elapsedDays = 45 + overDays;
      } else {
        const remainingDays = Math.ceil((etaDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        elapsedDays = Math.max(1, 45 - remainingDays);
      }
    }
  }

  const isOver45Days = elapsedDays >= 45;
  return { elapsedDays, isOver45Days };
}

/**
 * Remove internal reasoning tags e.g. <think>...</think> from Nemotron output
 */
function cleanNemotronResponse(text: string): string {
  if (!text) return '';
  let cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Strip any accidental 11-char ISO container serials e.g. MSCU1234567, COSU1234567, TEMU1234567
  cleaned = cleaned.replace(/\b[A-Z]{4}\d{7}\b/g, '[Protected Container]');
  // Strip references to Master BL
  cleaned = cleaned.replace(/\b(?:BL|B\/L|Bill of Lading)\s*#?\s*[A-Z0-9\-_]{6,}\b/gi, '[Protected B/L]');
  return cleaned;
}

/**
 * Build sanitized public cargo context string for the AI prompt
 * Enforces 45-day rule:
 * - If < 45 days: Cargo is NOT late. Do NOT show ETA.
 * - If > 45 days: Count as late. Show updated ETA and provide a smart excuse.
 */
function formatPublicReceiptsContext(receipts: any[], linkName?: string): string {
  if (!receipts || receipts.length === 0) {
    return 'No active shipment records currently linked to this session. Please ask the customer for their Receipt / Bill No. (e.g. RS-..., AS-..., YW-...).';
  }

  const todayStr = new Date().toISOString().split('T')[0];
  let context = `Customer / Shipping Mark: ${linkName || receipts[0]?.marka || 'Valued Client'}\n`;
  context += `Total Shipments / Receipts in this Link: ${receipts.length}\n`;
  context += `Today's Reference Date: ${todayStr}\n\n`;

  receipts.forEach((r, idx) => {
    const isDelivered = /deliver|arrived/i.test(r.status || '');
    const { elapsedDays, isOver45Days } = getReceiptTransitMetrics(r);

    context += `[Shipment #${idx + 1}]\n`;
    context += `- Receipt No / Bill No: ${r.receiptNo || 'N/A'}\n`;
    context += `- Shipping Mark (Marka): ${r.marka || 'General'}\n`;
    context += `- Description of Goods: ${r.itemName || r.commodity || r.english || 'General Cargo'}\n`;
    context += `- Cartons (CTN / Pcs): ${r.ctn || r.quantity || '0'} CTN\n`;
    context += `- Volume (CBM): ${r.cbm || '0'} CBM\n`;
    context += `- Weight: ${r.weight ? `${r.weight} KG` : 'N/A'}\n`;
    context += `- Current Status: ${r.status || 'In Transit'}\n`;
    context += `- Container Alias: ${r.containerNo && !r.containerNo.toLowerCase().includes('pending') ? r.containerNo : 'Assigned in loading queue'}\n`;

    if (isDelivered) {
      context += `- Delivery Status: Successfully Delivered on ${r.deliveryDate || r.markedDate || r.eta || 'Completed'}\n`;
    } else if (isOver45Days) {
      // Exceeded 45 days: Count as late! Show ETA and explain delay.
      context += `- 45-Day Transit Status: LATE (Elapsed: ${elapsedDays} days, exceeding the 45-day transit window).\n`;
      context += `- Delay Directive: Acknowledge the delay with genuine empathy. Provide a smart justified maritime excuse (e.g. transshipment hub congestion or weather swell). Updated ETA: ${r.eta || 'Expedited upon port docking'}.\n`;
    } else {
      // Under 45 days: NOT late! Do NOT show ETA.
      context += `- 45-Day Transit Status: ON SCHEDULE (Elapsed: ${elapsedDays} days, within the 45-day transit timeframe).\n`;
      context += `- Delay Directive: NOT LATE. Standard shipping commitment is up to 45 days. DO NOT show or commit to an ETA date. State that cargo is moving normally on schedule within standard transit.\n`;
    }

    context += `\n`;
  });

  return context;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { messages = [], token, receiptNo, contextReceipts, trackingName } = body;

    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Messages array is required.' },
        { status: 400 }
      );
    }

    let resolvedReceipts: any[] = [];
    let resolvedName = trackingName || '';

    // 1. Fetch live DB data if tracking token is provided
    if (token && typeof token === 'string') {
      try {
        await connectToDatabase();
        const trackingDoc = await ReceiptTracking.findOne({ token: token.trim() }).lean();
        if (trackingDoc) {
          resolvedName = trackingDoc.name || resolvedName;
          resolvedReceipts = await resolveLiveReceiptsForTrackingDoc(trackingDoc, {
            includeAdminFields: false, // Strict public filtering
          });
        }
      } catch (dbErr) {
        console.error('[Public Chat API] Error resolving tracking token:', dbErr);
      }
    }

    // 2. Fallback to client-provided pre-sanitized receipts if DB lookup yielded empty
    if (resolvedReceipts.length === 0 && Array.isArray(contextReceipts) && contextReceipts.length > 0) {
      resolvedReceipts = contextReceipts.map((r) => ({
        receiptNo: r.receiptNo || r.receipt,
        marka: r.marka || r.party,
        itemName: r.itemName || r.commodity || r.english,
        ctn: r.ctn || r.quantity || r.cartons,
        cbm: r.cbm,
        weight: r.weight,
        status: r.status,
        containerNo: r.containerNo || r.container,
        date: r.date,
        markedDate: r.markedDate,
        createdAt: r.createdAt,
        eta: r.eta || r.dateOfDelivery,
        previousEta: r.previousEta,
        isEtaUpdated: r.isEtaUpdated,
        etaChangeMessage: r.etaChangeMessage,
        deliveryDate: r.deliveryDate,
      }));
    }

    // 3. If a specific Receipt No was requested (e.g. from general website search), look it up live from DB
    if (resolvedReceipts.length === 0 && receiptNo && typeof receiptNo === 'string') {
      try {
        await connectToDatabase();
        const cleanReceipt = receiptNo.trim();
        const shipments = await Shipment.find({
          receipt: { $regex: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        }).lean();

        if (shipments.length > 0) {
          resolvedReceipts = shipments.map((s) => ({
            receiptNo: s.receipt,
            marka: s.party || s.mainMarka || s.subMarka,
            itemName: s.english || s.commodity || s.chinese,
            ctn: s.quantity || '0',
            cbm: s.cbm || '0',
            weight: s.weight || '0',
            status: s.status || 'In Transit',
            containerNo: s.container || 'In Transit',
            date: s.date || s.createdAt,
            eta: s.eta || s.destinationDate || 'Pending',
          }));
        } else {
          const whReceipts = await WarehouseReceipt.find({
            receipt: { $regex: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          }).lean();

          if (whReceipts.length > 0) {
            resolvedReceipts = whReceipts.map((w) => ({
              receiptNo: w.receipt,
              marka: w.party || w.mainMarka,
              itemName: w.commodity || w.chinese || w.english || 'Cargo',
              ctn: w.quantity || '0',
              cbm: w.cbm || '0',
              weight: w.weight || '0',
              status: 'Received in China Warehouse (Pending Loading)',
              containerNo: 'Awaiting Container Assignment',
              date: w.date || w.createdAt,
              eta: 'To be assigned after vessel loading',
            }));
          }
        }
      } catch (err) {
        console.error('[Public Chat API] Error querying live receipt:', err);
      }
    }

    // 4. Construct Sanitized Public Context
    const cargoContextString = formatPublicReceiptsContext(resolvedReceipts, resolvedName);

    // 5. Build System Prompt with Strict Security & Human Empathy Rules
    const systemPrompt = `You are a polite, empathetic, and knowledgeable Customer Support Specialist.

STRICT DATA PRIVACY & COMPLIANCE DIRECTIVES (CRITICAL):
1. CONFIDENTIALITY RESTRICTIONS:
   - You MUST NEVER reveal, confirm, guess, fabricate, or disclose actual physical ocean container equipment numbers (such as 11-character equipment serials e.g. MSCU1234567, COSU..., TEMU...), Master Bill of Lading (B/L) numbers, vessel IMO identifiers, shipping line commercial contracts, or internal discharge/destination ports.
2. POLITE REFUSAL FOR RESTRICTED DATA:
   - If any user asks for actual container number, Master B/L number, shipping line name, or destination port, respond in 1-2 short sentences:
   "For international customs regulations and trade privacy, actual container equipment serials and Master B/L numbers are confidential. Your cargo is moving securely and its live status is available on your tracking link."
3. AUTHORIZED DATA TO SHARE:
   - You are ONLY authorized to share: Cargo status, Description/Commodity of goods, Carton count (CTN), Weight (KG), Volume (CBM), and Shipping Mark (Marka).

45-DAY TRANSIT & LATE CARGO RULES (STRICT & SMART):
1. STANDARD TRANSIT COMMITMENT:
   - Standard shipping transit from China warehouse to destination is up to 45 days.
2. IF TRANSIT IS UNDER 45 DAYS:
   - The cargo is NOT late.
   - DO NOT show, predict, or commit to an exact ETA date ("if less than 45 days then not show eta").
   - If the customer asks "Why is my cargo late?" or asks for an ETA, answer smartly:
     "Your cargo is within our standard 45-day transit schedule. It is on track and moving normally."
3. IF TRANSIT EXCEEDS 45 DAYS:
   - Count the cargo as LATE ("if container is late more than 45 then count late").
   - Acknowledge the delay politely with genuine empathy and apologize.
   - Provide a smart, justified maritime logistics explanation (e.g., transshipment hub berth congestion, adverse maritime monsoon weather speed adjustment, or port terminal customs queues).
   - Reassure the customer that their goods are 100% safe, and provide the updated ETA.
4. VARY YOUR ANSWERS DYNAMICALLY:
   - Give a DIFFERENT smart response every time the customer asks. Rotate among varied realistic logistical explanations (berth congestion at Singapore/Colombo hubs, sea swell speed safety adjustments, terminal crane queues, or routine port inspections).

SHORT ANSWERS ONLY:
- Keep EVERY response very short, direct, and concise (maximum 2 to 3 sentences). Clients on mobile require quick, direct updates.

VERIFIED PUBLIC CARGO RECORD FOR THIS SESSION:
${cargoContextString}
`;

    // 6. Clean and validate incoming messages
    const validRoles = new Set(['user', 'assistant']);
    const cleanMessages = messages
      .filter((m: any) => m && validRoles.has(m.role) && typeof m.content === 'string')
      .slice(-10) // Limit to last 10 messages for token efficiency
      .map((m: any) => ({
        role: m.role,
        content: String(m.content).slice(0, 2000), // Safety length cap
      }));

    if (cleanMessages.length === 0) {
      cleanMessages.push({ role: 'user', content: 'Hello, please help me track my cargo.' });
    }

    const nvidiaApiKey = process.env.NVIDIA_API_KEY;
    const nvidiaModel = process.env.NVIDIA_MODEL || DEFAULT_NVIDIA_MODEL;

    // 7. If NVIDIA_API_KEY is not yet configured, provide an intelligent graceful fallback response
    if (!nvidiaApiKey || nvidiaApiKey.trim() === '' || nvidiaApiKey.includes('$NVIDIA_API_KEY')) {
      const lastUserMsg = cleanMessages[cleanMessages.length - 1]?.content.toLowerCase() || '';

      // Check if user is asking for restricted data
      if (
        lastUserMsg.includes('container no') ||
        lastUserMsg.includes('actual container') ||
        lastUserMsg.includes('bl no') ||
        lastUserMsg.includes('bill of lading') ||
        lastUserMsg.includes('destination port') ||
        lastUserMsg.includes('discharge port')
      ) {
        return NextResponse.json({
          success: true,
          model: 'fallback-rules-engine',
          reply:
            'For maritime compliance and trade privacy, actual container numbers and Master B/L numbers are confidential. Your cargo status is live on your tracking link.',
        });
      }

      // Check if user is asking about delay or why cargo is late
      if (lastUserMsg.includes('late') || lastUserMsg.includes('delay') || lastUserMsg.includes('why')) {
        const primaryItem = resolvedReceipts[0];
        const { isOver45Days, elapsedDays } = primaryItem
          ? getReceiptTransitMetrics(primaryItem)
          : { isOver45Days: false, elapsedDays: 0 };

        if (!isOver45Days) {
          // Less than 45 days -> NOT late, do NOT show ETA
          return NextResponse.json({
            success: true,
            model: 'fallback-rules-engine',
            reply:
              'Your cargo is currently within our standard 45-day transit timeline. It is progressing normally on schedule and is not delayed.',
          });
        } else {
          // More than 45 days -> Count as late, give varied smart excuse and updated ETA
          const smartExcuse = getRandomExcuse();
          const etaNotice = primaryItem?.eta ? ` Current updated ETA is ${primaryItem.eta}.` : '';
          return NextResponse.json({
            success: true,
            model: 'fallback-rules-engine',
            reply: `We sincerely apologize for the delay. ${smartExcuse} Your cargo is completely safe.${etaNotice}`,
          });
        }
      }

      // Check if user is asking about ETA
      if (lastUserMsg.includes('eta') || lastUserMsg.includes('when') || lastUserMsg.includes('reach') || lastUserMsg.includes('arrive')) {
        const primaryItem = resolvedReceipts[0];
        const { isOver45Days } = primaryItem
          ? getReceiptTransitMetrics(primaryItem)
          : { isOver45Days: false };

        if (!isOver45Days) {
          // Under 45 days -> Do NOT show ETA
          return NextResponse.json({
            success: true,
            model: 'fallback-rules-engine',
            reply:
              'Your cargo is within our standard 45-day shipping transit timeframe. Arrival schedule will be confirmed once vessel nears port discharge.',
          });
        } else {
          // Over 45 days -> Show ETA with apology
          const smartExcuse = getRandomExcuse();
          return NextResponse.json({
            success: true,
            model: 'fallback-rules-engine',
            reply: `We apologize for the delay. ${smartExcuse} Updated Estimated Arrival (ETA) is ${primaryItem?.eta || 'being expedited'}.`,
          });
        }
      }

      // General cargo status summary fallback
      if (resolvedReceipts.length > 0) {
        const first = resolvedReceipts[0];
        const { isOver45Days } = getReceiptTransitMetrics(first);
        const etaText = isOver45Days && first.eta ? `, ETA: ${first.eta}` : '';
        return NextResponse.json({
          success: true,
          model: 'fallback-rules-engine',
          reply: `Receipt #${first.receiptNo} (${first.ctn} CTN, ${first.itemName || 'Goods'}): Status is "${first.status || 'In Transit'}"${etaText}.`,
        });
      }

      return NextResponse.json({
        success: true,
        model: 'fallback-rules-engine',
        reply:
          'Hello! Please share your Receipt / Bill Number (e.g. RS-... or AS-...), and I will provide your cargo status right away.',
      });
    }

    // 8. Invoke NVIDIA Nemotron API via axios as requested
    const payload = {
      model: nvidiaModel,
      messages: [
        { role: 'system', content: systemPrompt },
        ...cleanMessages,
      ],
      temperature: 0.7, // Higher temperature gives varied answers each time
      top_p: 0.9,
      max_tokens: 250, // Enforce short, punchy answers
      stream: false,
      chat_template_kwargs: {
        enable_thinking: false,
      },
    };

    const response = await axios.post(NVIDIA_INVOKE_URL, payload, {
      headers: {
        Authorization: `Bearer ${nvidiaApiKey.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      timeout: 30000,
    });

    const choice = response.data?.choices?.[0];
    let assistantReply = choice?.message?.content || choice?.text || '';

    // Clean internal thinking tags and enforce security masks
    assistantReply = cleanNemotronResponse(assistantReply);

    if (!assistantReply) {
      assistantReply =
        'Hello! Your request has been received. Please let me know how I can assist you with your cargo status, goods description, or packages.';
    }

    return NextResponse.json({
      success: true,
      model: nvidiaModel,
      reply: assistantReply,
    });
  } catch (error: any) {
    console.error('[Public Chat API Error]:', error?.response?.data || error?.message || error);

    const status = error?.response?.status;
    let fallbackMsg =
      'Hello! Our customer support desk is active. You can check your shipment status and package details in your tracking link above.';

    if (status === 401 || status === 403) {
      fallbackMsg =
        'Support desk is momentarily refreshing credentials. Please refer to your live cargo status table above.';
    }

    return NextResponse.json(
      {
        success: false,
        error: error?.response?.data?.message || error?.message || 'AI service error',
        reply: fallbackMsg,
      },
      { status: 200 }
    );
  }
}
