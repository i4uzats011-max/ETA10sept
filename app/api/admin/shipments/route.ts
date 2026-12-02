import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/lib/mongodb';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { isStaffOrAdminAuthenticated, isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import { translateToEnglish, hasChineseCharacters } from '@/lib/translate';
import { computeContainerStatus } from '@/lib/containerStatus';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Lean field projection for fast admin/staff list views (excludes large nested payloads like jsonCargoData)
const SHIPMENT_LIST_PROJECTION = {
  receipt: 1,
  container: 1,
  containerNumber: 1,
  blNumber: 1,
  shippingLine: 1,
  stockstatus: 1,
  warehouse: 1,
  date: 1,
  warehouseEntry: 1,
  quantity: 1,
  weight: 1,
  volume: 1,
  commodity: 1,
  chinese: 1,
  english: 1,
  packaging: 1,
  subMarka: 1,
  mainMarka: 1,
  eta: 1,
  previousEta: 1,
  etaChangeMessage: 1,
  status: 1,
  shippedFrom: 1,
  shippedTo: 1,
  currentLocation: 1,
  startDate: 1,
  destinationDate: 1,
  vesselName: 1,
  voyageNumber: 1,
  lastApiSync: 1,
  etaUpdatedAt: 1,
  deliveryDate: 1,
  daysToDeliver: 1,
  isDelivered: 1,
  party: 1,
  loadingDate: 1,
  receiptId: 1,
  originalTotalQuantity: 1,
  isSplit: 1,
  splitIndex: 1,
  rawEta: 1,
  portDate: 1,
  etaBufferDays: 1,
  lastModifiedBy: 1,
  lastModifiedByRole: 1,
  rate: 1,
  'Overall / Receipt Freight Rate': 1,
  rateFixed: 1,
  remarks: 1,
  messageSent: 1,
  messageSentAt: 1,
  messageSentDate: 1,
  uploadBatchId: 1,
  uploadedAt: 1,
  createdAt: 1,
};

// Minimal projection specifically for /admin/view Cargo Master Table
const COMPACT_VIEW_PROJECTION = {
  receipt: 1,
  container: 1,
  containerNumber: 1,
  blNumber: 1,
  shippingLine: 1,
  stockstatus: 1,
  warehouse: 1,
  date: 1,
  warehouseEntry: 1,
  quantity: 1,
  weight: 1,
  volume: 1,
  commodity: 1,
  english: 1,
  subMarka: 1,
  mainMarka: 1,
  eta: 1,
  status: 1,
  shippedFrom: 1,
  shippedTo: 1,
  startDate: 1,
  destinationDate: 1,
  deliveryDate: 1,
  isDelivered: 1,
  party: 1,
  receiptId: 1,
  rawEta: 1,
  portDate: 1,
  uploadedAt: 1,
};

// Short-TTL in-memory cache for Container lookup (avoids re-reading 181 containers on every chunk)
let cachedContainers: { data: any[]; expiresAt: number } | null = null;
const CONTAINER_CACHE_TTL_MS = 30_000;

async function getContainersForEnrichment(bypassCache = false): Promise<any[]> {
  const now = Date.now();
  if (!bypassCache && cachedContainers && cachedContainers.expiresAt > now) {
    return cachedContainers.data;
  }
  const data = await Container.find({})
    .select('container containerNumber isDelivered deliveryDate status destinationDate eta rawEta portDate shippedTo remarks')
    .lean();
  cachedContainers = { data, expiresAt: now + CONTAINER_CACHE_TTL_MS };
  return data;
}

function buildContainerMap(containers: any[]) {
  const cMap = new Map<string, any>();
  for (const c of containers as any[]) {
    cMap.set(String(c.container || '').toUpperCase().trim(), c);
  }
  return cMap;
}

function applyContainerEnrichment(shipments: any[], cMap: Map<string, any>) {
  if (!Array.isArray(shipments) || shipments.length === 0) return shipments;
  return shipments.map((s: any) => {
    const obj = typeof s.toObject === 'function' ? s.toObject() : { ...s };
    const cDoc = cMap.get(String(obj.container || '').toUpperCase().trim());
    const computed = computeContainerStatus({
      container: obj.container || cDoc?.container,
      containerNumber: obj.containerNumber || cDoc?.containerNumber,
      isDelivered: Boolean(obj.isDelivered || cDoc?.isDelivered),
      deliveryDate: obj.deliveryDate || cDoc?.deliveryDate,
      status: obj.status || cDoc?.status,
      destinationDate: obj.destinationDate || cDoc?.destinationDate,
      eta: obj.eta || cDoc?.eta,
      rawEta: obj.rawEta || cDoc?.rawEta,
      portDate: obj.portDate || cDoc?.portDate,
      shippedTo: obj.shippedTo || cDoc?.shippedTo,
      remarks: cDoc?.remarks || obj.containerRemarks,
    });
    obj.status = computed.status;
    return obj;
  });
}

async function enrichShipmentsWithContainerStatus(shipments: any[], preloadedContainers?: any[]) {
  if (!Array.isArray(shipments) || shipments.length === 0) return shipments;
  if (preloadedContainers) {
    return applyContainerEnrichment(shipments, buildContainerMap(preloadedContainers));
  }
  const aliases = Array.from(
    new Set(shipments.map((s) => String(s.container || '').trim()).filter(Boolean))
  );
  const containers = aliases.length
    ? await Container.find({ container: { $in: aliases } })
        .select('container containerNumber isDelivered deliveryDate status destinationDate eta rawEta portDate shippedTo remarks')
        .lean()
    : [];
  return applyContainerEnrichment(shipments, buildContainerMap(containers));
}

// GET: Returns data for Admin 1 and Admin 2 (Staff)
export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const searchQuery = searchParams.get('search')?.trim();
  const fetchAll = searchParams.get('all') === 'true';
  const limitParam = searchParams.get('limit');
  const pageParam = searchParams.get('page');
  const skipParam = searchParams.get('skip');
  const beforeIdParam = searchParams.get('beforeId')?.trim();
  const skipCount = searchParams.get('skipCount') === '1';
  const fresh = searchParams.get('fresh') === '1';
  const isCompact = searchParams.get('compact') === 'true';
  const includeFull = searchParams.get('full') === 'true';

  const projection = includeFull
    ? undefined
    : isCompact
    ? COMPACT_VIEW_PROJECTION
    : SHIPMENT_LIST_PROJECTION;

  try {
    await connectToDatabase();

    if (fetchAll) {
      const parsedLimit = limitParam ? parseInt(limitParam, 10) : 25000;
      const limit = Math.max(1, Math.min(Number.isFinite(parsedLimit) ? parsedLimit : 25000, 100000));
      const parsedPage = pageParam ? parseInt(pageParam, 10) : null;
      const parsedSkip = skipParam ? parseInt(skipParam, 10) : null;
      const validBeforeId =
        beforeIdParam && mongoose.Types.ObjectId.isValid(beforeIdParam)
          ? new mongoose.Types.ObjectId(beforeIdParam)
          : null;

      const hasPagination = Boolean(
        validBeforeId ||
        (parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1) ||
        (parsedSkip !== null && Number.isFinite(parsedSkip) && parsedSkip >= 0)
      );
      const skip = validBeforeId
        ? 0
        : parsedSkip !== null && Number.isFinite(parsedSkip) && parsedSkip >= 0
        ? parsedSkip
        : parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1
        ? (parsedPage - 1) * limit
        : 0;
      const page = parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1
        ? parsedPage
        : Math.floor(skip / limit) + 1;

      const filter: Record<string, any> = validBeforeId ? { _id: { $lt: validBeforeId } } : {};

      // Run shipments fetch, optional total count, and container status lookup in parallel
      const shipmentQuery = Shipment.find(filter, projection)
        .sort({ _id: -1 })
        .skip(skip)
        .limit(limit)
        .batchSize(Math.min(limit, 5000))
        .lean();

      const [rawShipments, total, allContainers] = await Promise.all([
        shipmentQuery,
        hasPagination && !skipCount ? Shipment.countDocuments({}) : Promise.resolve(null),
        getContainersForEnrichment(fresh),
      ]);

      const shipments = await enrichShipmentsWithContainerStatus(rawShipments, allContainers);
      const effectiveTotal = total ?? shipments.length;
      const nextBeforeId =
        shipments.length > 0 ? String(shipments[shipments.length - 1]._id) : null;
      const hasMore = hasPagination
        ? validBeforeId
          ? shipments.length === limit
          : skip + shipments.length < effectiveTotal
        : false;

      return NextResponse.json({
        shipments,
        count: shipments.length,
        total: total ?? undefined,
        page,
        skip,
        limit,
        nextBeforeId,
        totalPages: total !== null ? Math.max(1, Math.ceil(total / limit)) : undefined,
        hasMore,
      });
    }

    // If search query is missing and not fetching all, return empty array for search-first admin mode
    if (!searchQuery) {
      return NextResponse.json({ shipments: [], count: 0, message: 'Search query or all=true required' });
    }

    const regex = new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const searchLimit = limitParam ? Math.min(parseInt(limitParam, 10), 100000) : 5000;

    const [rawShipments, allContainers] = await Promise.all([
      Shipment.find(
        {
          $or: [
            { receipt: regex },
            { container: regex },
            { containerNumber: regex },
            { blNumber: regex },
            { shippingLine: regex },
            { commodity: regex },
            { english: regex },
            { status: regex },
            { warehouseEntry: regex },
            { stockstatus: regex },
            { warehouse: regex },
            { mainMarka: regex },
            { subMarka: regex },
            { date: regex },
          ],
        },
        projection
      )
        .sort({ _id: -1 })
        .limit(searchLimit)
        .lean(),
      Container.find({})
        .select('container containerNumber isDelivered deliveryDate status destinationDate eta rawEta portDate shippedTo remarks')
        .lean(),
    ]);

    const shipments = await enrichShipmentsWithContainerStatus(rawShipments, allContainers);
    return NextResponse.json({ shipments, count: shipments.length });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch shipments' }, { status: 500 });
  }
}

// Single-row edit (PUT) - SUPER ADMIN ONLY (Direct DB update, Zero API calls)
export async function PUT(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { id, ...updateFields } = body;

    if (!id) {
      return NextResponse.json({ error: 'Shipment ID is required for editing' }, { status: 400 });
    }

    await connectToDatabase();

    const existing = await Shipment.findById(id);
    if (!existing) {
      return NextResponse.json({ error: 'Shipment not found' }, { status: 404 });
    }

    if (updateFields.eta !== undefined && updateFields.eta !== existing.eta) {
      updateFields.etaUpdatedAt = new Date();
    }

    // Auto-translate Chinese commodity name if provided or updated
    const rawCn = updateFields.chinese || (hasChineseCharacters(updateFields.commodity) ? updateFields.commodity : '');
    if (rawCn && hasChineseCharacters(rawCn)) {
      if (!updateFields.english || updateFields.english === 'General Merchandise' || hasChineseCharacters(updateFields.english)) {
        updateFields.english = translateToEnglish(rawCn);
      }
      if (!updateFields.chinese) {
        updateFields.chinese = rawCn;
      }
    }

    const authUser = getAuthenticatedUser(req);
    updateFields.lastModifiedBy = authUser.username;
    updateFields.lastModifiedByRole = authUser.role;

    if (updateFields.rate !== undefined) {
      updateFields['Overall / Receipt Freight Rate'] = String(updateFields.rate).trim();
    }

    // Direct database update: Zero external API calls during user edits
    const updated = await Shipment.findByIdAndUpdate(id, { $set: updateFields }, { new: true });

    if (updateFields.blNumber !== undefined && updated?.container) {
      await Container.findOneAndUpdate(
        { container: updated.container },
        { $set: { blNumber: updateFields.blNumber } }
      ).catch(() => {});
    }

    // Sync "Overall / Receipt Freight Rate" receipt no. wise to WarehouseReceipt if updated
    if (updateFields.rate !== undefined && updated?.receipt) {
      const cleanRate = String(updateFields.rate).trim();
      await WarehouseReceipt.updateMany(
        { $or: [{ receipt: String(updated.receipt).trim() }, { receiptNumber: String(updated.receipt).trim() }] },
        { $set: { rate: cleanRate, 'Overall / Receipt Freight Rate': cleanRate } }
      );
    }

    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'Shipment',
      entityId: String(id),
      description: `Updated cargo shipment ${updated?.receipt || id} (Container: ${updated?.container || 'N/A'})`,
      details: { id, receipt: updated?.receipt, container: updated?.container, updatedFields: Object.keys(updateFields) },
    });

    return NextResponse.json({ success: true, shipment: updated });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to update shipment' }, { status: 500 });
  }
}

// Single-row or batch delete (DELETE) - SUPER ADMIN ONLY
export async function DELETE(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const idFromQuery = searchParams.get('id');

    let idToDelete = idFromQuery;

    if (!idToDelete) {
      try {
        const body = await req.json();
        idToDelete = body.id;
      } catch {
        // Body reading optional
      }
    }

    if (!idToDelete) {
      return NextResponse.json({ error: 'Shipment ID is required' }, { status: 400 });
    }

    await connectToDatabase();

    const existingShipment = await Shipment.findById(idToDelete);
    if (!existingShipment) {
      return NextResponse.json({ error: 'Shipment record not found' }, { status: 404 });
    }

    const qtyToRestore = parseInt(String(existingShipment.quantity || 0), 10) || 0;
    if (existingShipment.receipt) {
      let whReceipt: any = null;
      if (existingShipment.receiptId) {
        whReceipt = await WarehouseReceipt.findById(existingShipment.receiptId);
      }
      if (!whReceipt) {
        const whFilter: any = {
          receipt: new RegExp(`^${existingShipment.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (existingShipment.warehouse) {
          whFilter.warehouse = new RegExp(`^${existingShipment.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        whReceipt = await WarehouseReceipt.findOne(whFilter);
      }
      if (!whReceipt) {
        whReceipt = await WarehouseReceipt.findOne({
          receipt: new RegExp(`^${existingShipment.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
      }
      if (whReceipt) {
        whReceipt.loadedQuantity = Math.max(0, (whReceipt.loadedQuantity || 0) - qtyToRestore);
        whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
        if (whReceipt.loadedQuantity <= 0) {
          whReceipt.status = 'Received in Warehouse';
          whReceipt.stockstatus = 'In Stock';
        } else {
          whReceipt.status = 'Partially Loaded';
          whReceipt.stockstatus = 'Partially Dispatched';
        }
        await whReceipt.save();
      }
    }

    if (existingShipment.container) {
      await Container.findOneAndUpdate(
        { container: existingShipment.container },
        {
          $inc: {
            shipmentCount: -1,
            totalQuantity: -qtyToRestore,
          },
        }
      );
    }

    const deleted = await Shipment.findByIdAndDelete(idToDelete);

    await recordEditLog(req, {
      action: 'DELETE',
      entityType: 'Shipment',
      entityId: String(idToDelete),
      description: `Deleted cargo shipment ${existingShipment.receipt} from container ${existingShipment.container || 'N/A'} (Restored ${qtyToRestore} ctns to warehouse)`,
      details: { id: idToDelete, receipt: existingShipment.receipt, container: existingShipment.container, quantity: qtyToRestore },
    });

    return NextResponse.json({ success: true, message: 'Shipment deleted successfully and warehouse stock restored.' });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to delete shipment' }, { status: 500 });
  }
}

// Bulk Actions (POST) - SUPER ADMIN ONLY
export async function POST(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { action, ids, updateData } = body;

    if (action === 'create') {
      const createData = body.shipment || body.data;
      if (!createData || !createData.container || !createData.receipt) {
        return NextResponse.json({ error: 'Receipt and Container are required for creating a shipment' }, { status: 400 });
      }

      const authUser = getAuthenticatedUser(req);
      const hasValidEta = createData.eta && createData.eta !== 'N/A' && createData.eta !== 'Pending';
      const created = await Shipment.create({
        ...createData,
        uploadedAt: new Date(),
        lastModifiedBy: authUser.username,
        lastModifiedByRole: authUser.role,
        eta: createData.eta || 'N/A',
        ...(hasValidEta ? { etaUpdatedAt: new Date() } : {}),
        status: createData.status || 'Pending',
      });

      if (createData.rate && created.receipt) {
        const cleanRate = String(createData.rate).trim();
        await WarehouseReceipt.updateMany(
          { $or: [{ receipt: String(created.receipt).trim() }, { receiptNumber: String(created.receipt).trim() }] },
          { $set: { rate: cleanRate, 'Overall / Receipt Freight Rate': cleanRate } }
        );
        await Shipment.findByIdAndUpdate(created._id, {
          $set: { 'Overall / Receipt Freight Rate': cleanRate },
        });
      }

      if (createData.blNumber && created.container) {
        await Container.findOneAndUpdate(
          { container: String(created.container).trim() },
          { $set: { blNumber: String(createData.blNumber).trim() } }
        ).catch(() => {});
      }

      await recordEditLog(req, {
        action: 'CREATE',
        entityType: 'Shipment',
        entityId: String(created._id),
        description: `Created shipment for receipt ${created.receipt} in container ${created.container}`,
        details: { receipt: created.receipt, container: created.container, quantity: created.quantity },
      });

      return NextResponse.json({
        success: true,
        message: 'Shipment created successfully',
        shipment: created,
      });
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'No item IDs provided for bulk action' }, { status: 400 });
    }

    await connectToDatabase();

    if (action === 'bulk-delete') {
      const matchingShipments = await Shipment.find({ _id: { $in: ids } });

      // Restore stock in warehouse receipts and update container counts for each deleted shipment
      for (const s of matchingShipments) {
        const qtyToRestore = parseInt(String(s.quantity || 0), 10) || 0;
        if (s.receipt) {
          let whReceipt: any = null;
          if (s.receiptId) {
            whReceipt = await WarehouseReceipt.findById(s.receiptId);
          }
          if (!whReceipt) {
            const whFilter: any = {
              receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            };
            if (s.warehouse) {
              whFilter.warehouse = new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
            }
            whReceipt = await WarehouseReceipt.findOne(whFilter);
          }
          if (!whReceipt) {
            whReceipt = await WarehouseReceipt.findOne({
              receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            });
          }
          if (whReceipt) {
            whReceipt.loadedQuantity = Math.max(0, (whReceipt.loadedQuantity || 0) - qtyToRestore);
            whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
            if (whReceipt.loadedQuantity <= 0) {
              whReceipt.status = 'Received in Warehouse';
              whReceipt.stockstatus = 'In Stock';
            } else {
              whReceipt.status = 'Partially Loaded';
              whReceipt.stockstatus = 'Partially Dispatched';
            }
            await whReceipt.save();
          }
        }

        if (s.container) {
          await Container.findOneAndUpdate(
            { container: s.container },
            {
              $inc: {
                shipmentCount: -1,
                totalQuantity: -qtyToRestore,
              },
            }
          );
        }
      }

      const result = await Shipment.deleteMany({ _id: { $in: ids } });

      await recordEditLog(req, {
        action: 'DELETE',
        entityType: 'Shipment',
        entityId: ids.slice(0, 10).join(', '),
        description: `Bulk deleted ${result.deletedCount} cargo shipment records and restored warehouse inventory`,
        details: { count: result.deletedCount, ids: ids.slice(0, 50) },
      });

      return NextResponse.json({
        success: true,
        message: `Successfully deleted ${result.deletedCount} record(s) and restored warehouse inventory stock`,
        count: result.deletedCount,
      });
    } else if (action === 'bulk-edit') {
      if (!updateData || typeof updateData !== 'object') {
        return NextResponse.json({ error: 'Missing updateData object for bulk edit' }, { status: 400 });
      }

      // Filter out empty string fields
      const cleanedUpdateData: Record<string, any> = {};
      Object.keys(updateData).forEach((key) => {
        if (updateData[key] !== undefined && updateData[key] !== null && updateData[key] !== '') {
          cleanedUpdateData[key] = updateData[key];
        }
      });

      if (cleanedUpdateData.eta !== undefined) {
        cleanedUpdateData.etaUpdatedAt = new Date();
      }

      const authUser = getAuthenticatedUser(req);
      cleanedUpdateData.lastModifiedBy = authUser.username;
      cleanedUpdateData.lastModifiedByRole = authUser.role;

      // Direct database update: Zero external API calls during bulk edits
      const result = await Shipment.updateMany(
        { _id: { $in: ids } },
        { $set: cleanedUpdateData }
      );

      if (cleanedUpdateData.blNumber) {
        const matchingForContainers = await Shipment.find({ _id: { $in: ids } }).select({ container: 1 }).lean();
        const containersToUpdate = Array.from(new Set(matchingForContainers.map((s: any) => s.container).filter(Boolean)));
        if (containersToUpdate.length > 0) {
          await Container.updateMany(
            { container: { $in: containersToUpdate } },
            { $set: { blNumber: cleanedUpdateData.blNumber } }
          ).catch(() => {});
        }
      }

      await recordEditLog(req, {
        action: 'UPDATE',
        entityType: 'Shipment',
        entityId: ids.slice(0, 10).join(', '),
        description: `Bulk updated ${result.modifiedCount} cargo shipments (${Object.keys(cleanedUpdateData).filter(k => !k.startsWith('lastModified')).join(', ')})`,
        details: { count: result.modifiedCount, updatedFields: Object.keys(cleanedUpdateData) },
      });

      return NextResponse.json({
        success: true,
        message: `Successfully updated ${result.modifiedCount} record(s)`,
        count: result.modifiedCount,
      });
    } else {
      return NextResponse.json({ error: "Invalid action. Expected 'create', 'bulk-delete', or 'bulk-edit'" }, { status: 400 });
    }
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Bulk operation failed' }, { status: 500 });
  }
}
