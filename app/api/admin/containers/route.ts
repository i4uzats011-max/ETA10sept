import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Shipment from '@/models/Shipment';
import { isAdminAuthenticated } from '@/lib/auth';

export const dynamic = 'force-dynamic';

let distinctContainersCache: { containers: string[]; cachedAt: number } | null = null;
const CONTAINERS_CACHE_TTL_MS = 30_000;

export async function GET(req: NextRequest) {
  if (!isAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    if (distinctContainersCache && Date.now() - distinctContainersCache.cachedAt < CONTAINERS_CACHE_TTL_MS) {
      return NextResponse.json({ containers: distinctContainersCache.containers });
    }
    await connectToDatabase();
    const distinctContainers = await Shipment.distinct('container');
    distinctContainers.sort();
    distinctContainersCache = { containers: distinctContainers, cachedAt: Date.now() };

    return NextResponse.json({ containers: distinctContainers });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch distinct containers' }, { status: 500 });
  }
}
