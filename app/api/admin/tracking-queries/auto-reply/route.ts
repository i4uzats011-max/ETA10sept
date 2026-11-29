import { NextRequest, NextResponse } from 'next/server';
import { processPendingCustomerQueries } from '@/lib/queryAutoResponder';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const result = await processPendingCustomerQueries();
    return NextResponse.json({
      success: true,
      message: `Successfully processed ${result.processedCount} pending queries with Dual AI within SLA`,
      ...result,
    });
  } catch (error: any) {
    console.error('Error in auto-reply route:', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Auto-reply failed' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
