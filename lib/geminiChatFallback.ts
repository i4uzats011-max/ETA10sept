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
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  maxTokens: number = 500
): Promise<string | null> {
  const startTime = Date.now();

  // 1. Try Gemini models that are active on v1beta (gemini-1.5-flash is deprecated/404)
  const quota = await getGeminiChatbotQuota();
  if (quota.allowed && GEMINI_API_KEY) {
    const candidateModels = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-flash-latest'];
    const contents = messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    for (const model of candidateModels) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
      const payload = {
        system_instruction: {
          parts: [{ text: systemInstruction }],
        },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: maxTokens,
        },
      };

      try {
        const res = await axios.post(url, payload, {
          headers: { 'Content-Type': 'application/json' },
          timeout: 15000,
        });

        const candidate = res.data?.candidates?.[0];
        const text = candidate?.content?.parts?.[0]?.text?.trim() || '';
        if (text) {
          try {
            await ApiUsageLog.create({
              apiName: 'gemini',
              action: 'chatbot_completion',
              endpoint: `v1beta/models/${model}:generateContent`,
              model,
              status: 'success',
              itemCount: 1,
              tokensPrompt: res.data?.usageMetadata?.promptTokenCount || 0,
              tokensResponse: res.data?.usageMetadata?.candidatesTokenCount || 0,
              tokensTotal: res.data?.usageMetadata?.totalTokenCount || 0,
              latencyMs: Date.now() - startTime,
              metadata: {
                remainingChatbotQuota: Math.max(0, quota.remainingForChatbot - 1),
              },
            });
          } catch (_) {}
          return text;
        }
      } catch (err: any) {
        console.warn(`[Gemini Chatbot] ${model} failed:`, err?.response?.data?.error?.message || err?.message);
      }
    }
  }

  // 2. Fallback to Groq AI so Operations & Public chatbots never go dark
  const groqKey = CONFIG.GROQ_API_KEY;
  if (groqKey && !groqKey.includes('$GROQ')) {
    try {
      const groqModel = CONFIG.GROQ_MODEL || 'openai/gpt-oss-120b';
      const groqRes = await axios.post(
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model: groqModel,
          messages: [
            { role: 'system', content: systemInstruction },
            ...messages.map((m) => ({ role: m.role, content: m.content })),
          ],
          temperature: 0.4,
          max_tokens: maxTokens,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqKey}`,
          },
          timeout: 10000,
        }
      );

      const content = groqRes.data?.choices?.[0]?.message?.content?.trim() || '';
      if (content) {
        try {
          await ApiUsageLog.create({
            apiName: 'groq_ai',
            action: 'chatbot_completion',
            endpoint: groqModel,
            model: groqModel,
            status: 'success',
            itemCount: 1,
            latencyMs: Date.now() - startTime,
          });
        } catch (_) {}
        return content;
      }
    } catch (err: any) {
      console.error('[Groq Chatbot Fallback Error]:', err?.response?.data || err?.message || err);
    }
  }

  try {
    await ApiUsageLog.create({
      apiName: 'gemini',
      action: 'chatbot_completion',
      endpoint: 'all_chat_models_failed',
      model: 'gemini-3.5-flash-lite',
      status: 'error',
      itemCount: 0,
      latencyMs: Date.now() - startTime,
      errorMessage: 'All Gemini and Groq chat completions failed',
    });
  } catch (_) {}
  return null;
}
