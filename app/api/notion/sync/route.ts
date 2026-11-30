import { NextRequest, NextResponse } from 'next/server';
import { isAnyAuthenticated } from '@/lib/auth';
import { testNotionConnection, searchNotionResources } from '@/lib/notion';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const result = await testNotionConnection();
  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { action = 'test' } = body;

    if (action === 'test') {
      const conn = await testNotionConnection();
      return NextResponse.json(conn);
    }

    if (action === 'search') {
      const searchRes = await searchNotionResources(body.query || '');
      return NextResponse.json(searchRes);
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Notion request failed' }, { status: 500 });
  }
}
