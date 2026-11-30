import { NextRequest, NextResponse } from 'next/server';
import { calculatePinToPinDistance } from '@/lib/pincodeDistanceAgent';
import { isAnyAuthenticated } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const fromPincode = searchParams.get('from') || searchParams.get('from_pincode') || '110006';
  const toPincode = searchParams.get('to') || searchParams.get('to_pincode') || '110006';
  const forceGovernmentApi = searchParams.get('force_api') === 'true';

  try {
    const result = await calculatePinToPinDistance({
      fromPincode,
      toPincode,
      forceGovernmentApi,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error: any) {
    console.error('Distance calculation error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Failed to calculate distance',
        distanceKm: 50,
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { fromPincode, toPincode, forceGovernmentApi } = body;

    const result = await calculatePinToPinDistance({
      fromPincode: fromPincode || '110006',
      toPincode: toPincode || '110006',
      forceGovernmentApi: Boolean(forceGovernmentApi),
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error: any) {
    console.error('Distance calculation error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Failed to calculate distance',
        distanceKm: 50,
      },
      { status: 500 }
    );
  }
}
