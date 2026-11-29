import axios from 'axios';
import { CONFIG } from '@/lib/config';
import { connectToDatabase } from '@/lib/mongodb';
import ApiUsageLog from '@/models/ApiUsageLog';

const GEMINI_API_KEY = CONFIG.GEMINI_API_KEY;
const DAILY_GEMINI_LIMIT = 1500; // Free tier standard daily limit

/**
 * Check today's Gemini usage:
 * - Computes how many calls were made today for Chinese translation (action: 'batch_translate')
 * - Remaining unused quota = DAILY_GEMINI_LIMIT - translationCallsToday
 * - Chatbot is permitted to use up to 95% of that unused portion.
 */
export async function getGeminiChatbotQuota(): Promise<{
  allowed: boolean;
  translationCallsToday: number;
  chatbotCallsToday: number;
  remainingForChatbot: number;
  maxChatbotQuota: number;
}> {
  try {
    await connectToDatabase();
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const translationLogsCount = await ApiUsageLog.countDocuments({
      apiName: 'gemini',
      action: { $in: ['batch_translate', 'translate_commodity'] },
      createdAt: { $gte: startOfDay },
    });

    const chatbotLogsCount = await ApiUsageLog.countDocuments({
      apiName: 'gemini',
      action: 'chatbot_completion',
      createdAt: { $gte: startOfDay },
    });

    const unusedQuota = Math.max(0, DAILY_GEMINI_LIMIT - translationLogsCount);
    // 95% of unused quota allocated for chatbot
    const maxChatbotQuota = Math.floor(unusedQuota * 0.95);
    const remainingForChatbot = Math.max(0, maxChatbotQuota - chatbotLogsCount);

    return {
      allowed: remainingForChatbot > 0,
      translationCallsToday: translationLogsCount,
      chatbotCallsToday: chatbotLogsCount,
      remainingForChatbot,
      maxChatbotQuota,
    };
  } catch (err) {
    console.warn('[Gemini Quota Check Error]:', err);
    return {
      allowed: true,
      translationCallsToday: 0,
      chatbotCallsToday: 0,
      remainingForChatbot: 1000,
      maxChatbotQuota: 1400,
    };
  }
}

/**
 * Invoke Gemini API for Chatbot response with full China-India trade policy directives
 */
export async function callGeminiForChat(
  systemInstruction: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
): Promise<string | null> {
  const quota = await getGeminiChatbotQuota();
  if (!quota.allowed) {
    console.warn(
      `[Gemini Chatbot] 95% unused daily quota reached. (Used: ${quota.chatbotCallsToday}/${quota.maxChatbotQuota}, Translations: ${quota.translationCallsToday})`
    );
    return null;
  }

  const model = 'gemini-1.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const payload = {
    system_instruction: {
      parts: [{ text: systemInstruction }],
    },
    contents,
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 280,
    },
  };

  const startTime = Date.now();
  try {
    const res = await axios.post(url, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 25000,
    });

    const candidate = res.data?.candidates?.[0];
    const text = candidate?.content?.parts?.[0]?.text?.trim() || '';

    // Log API usage in ApiUsageLog
    try {
      await ApiUsageLog.create({
        apiName: 'gemini',
        action: 'chatbot_completion',
        endpoint: url,
        model,
        status: 'success',
        itemCount: 1,
        tokensPrompt: res.data?.usageMetadata?.promptTokenCount || 0,
        tokensResponse: res.data?.usageMetadata?.candidatesTokenCount || 0,
        tokensTotal: res.data?.usageMetadata?.totalTokenCount || 0,
        latencyMs: Date.now() - startTime,
        metadata: {
          remainingChatbotQuota: quota.remainingForChatbot - 1,
        },
      });
    } catch (_) {}

    return text;
  } catch (err: any) {
    console.error('[Gemini Chatbot Invocation Error]:', err?.response?.data || err?.message || err);
    try {
      await ApiUsageLog.create({
        apiName: 'gemini',
        action: 'chatbot_completion',
        endpoint: url,
        model,
        status: 'error',
        itemCount: 0,
        latencyMs: Date.now() - startTime,
        errorMessage: err?.response?.data?.error?.message || err?.message || 'Gemini error',
      });
    } catch (_) {}
    return null;
  }
}
