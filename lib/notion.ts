/**
 * Notion API Integration Service
 * Uses official Notion REST API with NOTION_API_KEY
 */

import ApiUsageLog from '@/models/ApiUsageLog';

const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';

export function getNotionApiKey(): string {
  return process.env.NOTION_API_KEY || '';
}

/**
 * Test Notion API connection and return authenticated bot & workspace details
 */
export async function testNotionConnection(): Promise<{
  success: boolean;
  botName?: string;
  workspaceName?: string;
  workspaceId?: string;
  error?: string;
}> {
  const startTime = Date.now();
  const apiKey = getNotionApiKey();

  if (!apiKey) {
    return { success: false, error: 'NOTION_API_KEY is not configured.' };
  }

  try {
    const res = await fetch(`${NOTION_API_BASE}/users/me`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Notion-Version': NOTION_VERSION,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
    });

    const latency = Date.now() - startTime;
    const data = await res.json();

    if (!res.ok) {
      await ApiUsageLog.create({
        apiName: 'notion',
        action: 'test_connection',
        endpoint: '/users/me',
        status: 'error',
        latencyMs: latency,
        errorMessage: data.message || `HTTP ${res.status}`,
      }).catch(() => {});

      return {
        success: false,
        error: data.message || `Notion API returned HTTP ${res.status}`,
      };
    }

    await ApiUsageLog.create({
      apiName: 'notion',
      action: 'test_connection',
      endpoint: '/users/me',
      status: 'success',
      latencyMs: latency,
      metadata: { botId: data.id, workspace: data.bot?.workspace_name },
    }).catch(() => {});

    return {
      success: true,
      botName: data.name || data.bot?.owner?.user?.name || 'Cargo Tracker Notion Bot',
      workspaceName: data.bot?.workspace_name || 'Notion Workspace',
      workspaceId: data.bot?.workspace_id,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to connect to Notion API' };
  }
}

/**
 * Search databases or pages shared with this Notion bot
 */
export async function searchNotionResources(query: string = ''): Promise<{
  success: boolean;
  results?: any[];
  error?: string;
}> {
  const startTime = Date.now();
  const apiKey = getNotionApiKey();

  try {
    const res = await fetch(`${NOTION_API_BASE}/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Notion-Version': NOTION_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        page_size: 20,
      }),
      cache: 'no-store',
    });

    const latency = Date.now() - startTime;
    const data = await res.json();

    if (!res.ok) {
      return { success: false, error: data.message || `HTTP ${res.status}` };
    }

    await ApiUsageLog.create({
      apiName: 'notion',
      action: 'search',
      endpoint: '/search',
      status: 'success',
      itemCount: data.results?.length || 0,
      latencyMs: latency,
    }).catch(() => {});

    return {
      success: true,
      results: data.results || [],
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Search failed' };
  }
}
