import axios from 'axios';
import ApiUsageLog from '@/models/ApiUsageLog';

const NVIDIA_INVOKE_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_NVIDIA_MODEL = process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-bolt-e4b';

// Rolling 1-minute rate limiter for NVIDIA (Strictly 4 requests per minute limit)
const nvidiaMinuteWindow: number[] = [];

function checkNvidiaRateLimit(): boolean {
  const now = Date.now();
  while (nvidiaMinuteWindow.length > 0 && now - nvidiaMinuteWindow[0] > 60000) {
    nvidiaMinuteWindow.shift();
  }
  if (nvidiaMinuteWindow.length >= 4) {
    return false; // Limit reached -> Route to Gemini
  }
  nvidiaMinuteWindow.push(now);
  return true;
}

const GROQ_INVOKE_URL = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b';
const GROQ_FAILOVER_MODELS = Array.from(
  new Set([DEFAULT_GROQ_MODEL, 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'].filter(Boolean))
);

/**
 * Universal Multi-Engine Caller:
 * Priority 1: Groq AI (Rotates across all working models on 429/limit/error)
 * Priority 2: NVIDIA Nemotron AI (Fast, high-reasoning, low latency)
 * Priority 3: Google Gemini AI (High token quota, deep context)
 * Logs every call (success + error + exact model + errorMessage) to ApiUsageLog.
 */
export async function executeDualAiCompletion(params: {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  actionContext?: string;
}): Promise<{ text: string; provider: 'groq' | 'nvidia' | 'gemini' | 'none' }> {
  const { systemPrompt, userPrompt, temperature = 0.3, maxTokens = 900, actionContext = 'general' } = params;
  const startTime = Date.now();

  // 1. Try Groq AI Engine with automatic model rotation on limit/failure
  const groqKey =
    process.env.GROQ_API_KEY ||
    (typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GROQ_API_KEY : '');

  if (groqKey && !groqKey.includes('$GROQ')) {
    for (const groqModel of GROQ_FAILOVER_MODELS) {
      const attemptStart = Date.now();
      try {
        const response = await axios.post(
          GROQ_INVOKE_URL,
          {
            model: groqModel,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature,
            max_tokens: maxTokens,
          },
          {
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${groqKey}`,
            },
            timeout: 12000,
          }
        );

        const content = response.data?.choices?.[0]?.message?.content?.trim() || '';
        if (content) {
          const latency = Date.now() - attemptStart;
          ApiUsageLog.create({
            apiName: 'groq_ai',
            action: actionContext,
            endpoint: `${groqModel} (${actionContext})`,
            model: groqModel,
            status: 'success',
            itemCount: 1,
            latencyMs: latency,
            responseSummary: content.slice(0, 100),
          }).catch(() => {});

          return { text: content, provider: 'groq' };
        }
        ApiUsageLog.create({
          apiName: 'groq_ai',
          action: actionContext,
          endpoint: `${groqModel} (${actionContext})`,
          model: groqModel,
          status: 'error',
          latencyMs: Date.now() - attemptStart,
          errorMessage: 'Empty completion returned (reasoning/token budget)',
        }).catch(() => {});
      } catch (err: any) {
        const st = err.response?.status || 500;
        const apiErr = err.response?.data?.error?.message || err.message || 'Groq call failed';
        console.warn(`[MultiAI] Groq (${groqModel}) failed (${actionContext}) [${st}]:`, apiErr);
        ApiUsageLog.create({
          apiName: 'groq_ai',
          action: actionContext,
          endpoint: `${groqModel} (${actionContext})`,
          model: groqModel,
          status: 'error',
          latencyMs: Date.now() - attemptStart,
          errorMessage: `HTTP ${st}: ${apiErr}`.slice(0, 300),
          metadata: { statusCode: st, failoverNext: true },
        }).catch(() => {});
      }
    }
  }

  // 2. Try NVIDIA AI Nemotron
  const nvidiaKey = process.env.NVIDIA_API_KEY;
  if (nvidiaKey && checkNvidiaRateLimit()) {
    const attemptStart = Date.now();
    try {
      const response = await axios.post(
        NVIDIA_INVOKE_URL,
        {
          model: DEFAULT_NVIDIA_MODEL,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature,
          max_tokens: maxTokens,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${nvidiaKey}`,
          },
          timeout: 8000,
        }
      );

      const content = response.data?.choices?.[0]?.message?.content?.trim() || '';
      if (content) {
        const latency = Date.now() - attemptStart;
        ApiUsageLog.create({
          apiName: 'nvidia_nemotron',
          action: actionContext,
          endpoint: `/v1/chat/completions (${actionContext})`,
          model: DEFAULT_NVIDIA_MODEL,
          status: 'success',
          itemCount: 1,
          latencyMs: latency,
          responseSummary: content.slice(0, 100),
        }).catch(() => {});

        return { text: content, provider: 'nvidia' };
      }
    } catch (err: any) {
      const st = err.response?.status || 500;
      const apiErr = err.response?.data?.error?.message || err.message || 'NVIDIA request failed';
      console.warn(`[MultiAI] NVIDIA call failed (${actionContext}) [${st}], falling back to Gemini:`, apiErr);
      ApiUsageLog.create({
        apiName: 'nvidia_nemotron',
        action: actionContext,
        endpoint: `/v1/chat/completions (${actionContext})`,
        model: DEFAULT_NVIDIA_MODEL,
        status: 'error',
        latencyMs: Date.now() - attemptStart,
        errorMessage: `HTTP ${st}: ${apiErr}`.slice(0, 300),
      }).catch(() => {});
    }
  }

  // 3. Try Gemini AI Fallback
  const geminiKey = process.env.GEMINI_API_KEY || (typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GEMINI_API_KEY : '');
  if (geminiKey) {
    const candidateModels = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-flash-latest'];
    for (const geminiModel of candidateModels) {
      const attemptStart = Date.now();
      try {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${geminiKey}`;
        const geminiRes = await axios.post(
          geminiUrl,
          {
            contents: [
              {
                parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
              },
            ],
            generationConfig: {
              temperature,
              maxOutputTokens: maxTokens,
            },
          },
          {
            headers: { 'Content-Type': 'application/json' },
            timeout: 15000,
          }
        );

        const text = geminiRes.data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          const latency = Date.now() - startTime;
          ApiUsageLog.create({
            apiName: 'gemini_ai',
            action: actionContext,
            endpoint: `${geminiModel} (${actionContext})`,
            model: geminiModel,
            status: 'success',
            itemCount: 1,
            latencyMs: latency,
            responseSummary: text.slice(0, 100),
          }).catch(() => {});

          return { text, provider: 'gemini' };
        }
      } catch (err: any) {
        const st = err.response?.status || 500;
        const apiErr = err.response?.data?.error?.message || err.message || 'Gemini request failed';
        console.warn(`[MultiAI] Gemini call failed for model ${geminiModel} (${actionContext}) [${st}]:`, apiErr);
        ApiUsageLog.create({
          apiName: 'gemini_ai',
          action: actionContext,
          endpoint: `${geminiModel} (${actionContext})`,
          model: geminiModel,
          status: 'error',
          latencyMs: Date.now() - attemptStart,
          errorMessage: `HTTP ${st}: ${apiErr}`.slice(0, 300),
        }).catch(() => {});
      }
    }
  }

  return { text: '', provider: 'none' };
}

export interface IShipmentDetailItem {
  receipt: string;
  container: string;
  commodity: string;
  status: string;
  isDelivered?: boolean;
  deliveryDate?: string;
  portDate?: string;
  rawEta?: string;
  eta?: string;
}

/**
 * Human-sounding, empathetic customer query answer generator
 * Strictly verifies current status against database records, compares with today's date,
 * and provides factual, warm replies (e.g. clearly stating delivered shipments if already completed).
 */
export async function generateHumanCustomerReply(params: {
  customerName?: string;
  receiptNo: string;
  marka?: string;
  customerMessage: string;
  todayDate?: string;
  shipmentDetails?: IShipmentDetailItem[];
  smartExcuse?: string;
  newsContext?: string;
  commodity?: string;
  containerNo?: string;
  portDate?: string;
  eta?: string;
  status?: string;
}): Promise<string> {
  const {
    customerName,
    receiptNo,
    marka,
    customerMessage,
    todayDate = new Date().toISOString().slice(0, 10),
    shipmentDetails = [],
    smartExcuse,
    newsContext,
    commodity,
    containerNo,
    portDate,
    eta,
    status = 'In Transit',
  } = params;

  // Detect language of customerMessage for strict mirroring
  const isDevanagari = /[\u0900-\u097F]/.test(customerMessage);
  const isHinglish = !isDevanagari && /\b(mera|meri|maal|mala|kitna|kitana|kab|kahan|kya|kiya|hai|aayega|aayegi|bhai|sir|nahi|ho|gaya|milega|batao|dena|karo|bhej)\b/i.test(customerMessage);
  const detectedLang = isDevanagari ? 'Hindi (Devanagari)' : (isHinglish ? 'Hinglish (Roman Hindi)' : 'English');

  const greeting = isDevanagari
    ? (customerName ? `नमस्ते ${customerName} जी,` : 'नमस्ते,')
    : (isHinglish
      ? (customerName ? `Namaste ${customerName} ji,` : 'Namaste ji,')
      : (customerName ? `Dear ${customerName},` : 'Hello,'));

  // Format verified shipment items
  let shipmentsSummaryText = '';
  if (shipmentDetails.length > 0) {
    shipmentsSummaryText = shipmentDetails
      .map(
        (s, i) =>
          `${i + 1}. Receipt #${s.receipt} (Container: ${s.container}, Commodity: ${s.commodity}) -> Current Status: ${s.status}${
            s.isDelivered || s.deliveryDate
              ? ` [ALREADY DELIVERED on ${s.deliveryDate || 'recorded date'}]`
              : ` [ETA: ${s.eta || 'Pending'}, Port Date: ${s.portDate || 'En route'}]`
          }`
      )
      .join('\n');
  } else {
    shipmentsSummaryText = `Receipt #${receiptNo} (Container: ${containerNo || 'Scheduled'}, Commodity: ${commodity || 'General Cargo'}) -> Current Status: ${status} [ETA: ${eta || 'Under tracking'}, Port: ${portDate || 'En route'}]`;
  }

  const allDelivered =
    shipmentDetails.length > 0
      ? shipmentDetails.every((s) => s.isDelivered || s.status.toLowerCase().includes('deliver'))
      : status.toLowerCase().includes('deliver');

  const systemPrompt = `You are an experienced, empathetic Senior Operations Support Specialist at US International Logistics (China-to-India Freight).
You are answering a customer tracking query, matching our official customer chat policy.

CRITICAL INSTRUCTIONS & CHAT POLICY:
1. TODAY'S EXACT DATE IS: ${todayDate}. Compare all timestamps strictly against today.
2. VERIFIED STATUS RULES:
   - IF ALL SHIPMENTS ARE ALREADY DELIVERED: Confirm warmly that the shipments have already been safely delivered, mentioning their exact recorded delivery dates. NEVER say they will arrive today or in the future if they were delivered earlier.
   - IF SHIPMENTS ARE IN TRANSIT OR DELAYED: Give a genuine, reassuring explanation like we do in our customer chat, citing real maritime / customs reasons (e.g. Indian Customs RMS random verification, ICEGATE queue sync, port gantry berth bunching, or transshipment queues).
${smartExcuse ? `   - Suggested Logistics Context / Smart Reason: "${smartExcuse}"` : ''}
${newsContext ? `   - Current Maritime / Trade Environment: "${newsContext}"` : ''}
3. STRICT LANGUAGE MIRRORING (CRITICAL MANDATORY USER RULE):
   - The customer wrote in: ${detectedLang}.
   - You MUST reply in the EXACT SAME language (${detectedLang}) as the customer:
     * If customer wrote in English -> Reply ONLY in polished, empathetic English.
     * If customer wrote in Hindi (Devanagari script) -> Reply ONLY in polite Hindi (Devanagari).
     * If customer wrote in Hinglish (Roman Hindi) -> Reply ONLY in natural, reassuring Hinglish (Roman script).
     * NEVER reply in Hindi/Hinglish to an English inquiry!
     * NEVER reply in English to a Hindi or Hinglish inquiry!
4. REASSURANCE & TIMING POLICY:
   - STRICTLY FORBIDDEN: NEVER mention "45 days standard time" or rigid day counts.
   - Reassure the customer that their goods are 100% safe and intact, giving a realistic ETA window in relative terms (e.g. "अगले हफ्ते के बुध को", "next week Wednesday").
   - Keep the reply between 2 to 4 concise, polite sentences.`;

  const userPrompt = `Customer Inquiry: "${customerMessage}"
Customer Name / Marka: ${customerName || marka || 'Valued Client'}
Detected Customer Language: ${detectedLang}
Today's Date: ${todayDate}
Are All Shipments Already Delivered?: ${allDelivered ? 'YES' : 'NO'}

Shipment Status from Database:
${shipmentsSummaryText}

Please write the chat-style response strictly in ${detectedLang} following all rules above.`;

  const { text } = await executeDualAiCompletion({
    systemPrompt,
    userPrompt,
    temperature: 0.35,
    maxTokens: 400,
    actionContext: 'customer_query_reply',
  });

  if (text) return text;

  // Verified deterministic fallback if AI is offline
  if (detectedLang === 'English') {
    if (allDelivered) {
      return `${greeting} according to verified tracking records, your shipments (${receiptNo}) have been safely delivered to your registered destination. Thank you for choosing US International Logistics!`;
    }
    return `${greeting} regarding receipt #${receiptNo}${marka ? ` (${marka})` : ''}: your cargo is safely in transit. Due to current port terminal sequencing, active delivery planning is underway and expected in the coming days. All goods are 100% safe. Thank you!`;
  }

  if (detectedLang === 'Hinglish (Roman Hindi)') {
    if (allDelivered) {
      return `${greeting} aapke shipments (${receiptNo}) ka status verified records ke mutabik successfully deliver ho chuka hai. Saara maal surakshit deliver ho gaya hai. Dhanyawad!`;
    }
    return `${greeting} aapki receipt #${receiptNo}${marka ? ` (${marka})` : ''} ke sambhandh me: aapka maal bilkul surakshit hai aur in-transit hai. Terminal port sequencing ke kaaran thoda samay lag raha hai, delivery ki planning active hai aur jald pahunch jayega. Dhanyawad!`;
  }

  if (allDelivered) {
    return `${greeting} आपके शिपमेंट्स (${receiptNo}) का स्टेटस रिकॉर्ड्स के अनुसार सफलतापूर्वक डिलीवर हो चुका है। सभी कंटेनर्स आपके दिए गए पते पर सुरक्षित पहुंचाए जा चुके हैं। किसी भी अन्य दस्तावेज या सहायता के लिए आप हमसे संपर्क कर सकते हैं। धन्यवाद!`;
  }

  return `${greeting} आपकी रसीद #${receiptNo}${marka ? ` (${marka})` : ''} के संबंध में: वर्तमान में पोर्ट कस्टम्स एवं टर्मिनल कंजेशन की वजह से कंटेनर क्लीयरेंस में थोड़ा अतिरिक्त समय लग रहा है। आपका माल पूरी तरह सुरक्षित है और ऑपरेशन्स टीम प्राथमिकता के आधार पर इसे मॉनिटर कर रही है। अपेक्षित डिलीवरी जल्द ही पूरी कर दी जाएगी। धन्यवाद!`;
}

/**
 * High-accuracy translation using Dual AI (NVIDIA + Gemini) for Chinese cargo descriptions
 */
export async function translateTextWithDualAi(
  text: string,
  from: string = 'zh-CN',
  to: string = 'en'
): Promise<{ translated: string; provider: string }> {
  const clean = text.trim();
  if (!clean) return { translated: '', provider: 'none' };

  const systemPrompt = `You are a professional logistics and customs translation engine for China-to-India international freight.
Translate the input accurately from ${from} to ${to}.
Provide only the exact translated English cargo description. No explanations or extra text.`;

  const { text: translated, provider } = await executeDualAiCompletion({
    systemPrompt,
    userPrompt: clean,
    temperature: 0.1,
    maxTokens: 100,
    actionContext: 'dual_ai_translation',
  });

  if (translated) {
    return { translated, provider: provider === 'nvidia' ? 'NVIDIA AI Nemotron' : 'Google Gemini AI' };
  }

  return { translated: clean, provider: 'fallback' };
}
