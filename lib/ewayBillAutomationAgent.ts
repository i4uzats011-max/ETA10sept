import { connectToDatabase } from '@/lib/mongodb';
import Bill from '@/models/Bill';
import { cancelEwayBill, extendEwayBillValidity, resolveEwayCredentials } from '@/lib/ewayBillService';

export interface IScheduleCancelParams {
  billId: string;
  cancelAt: Date | string;
  reasonCode?: string;
  remarks?: string;
}

export interface IScheduleExtendParams {
  billId: string;
  extendAt: Date | string;
  remainingDistance?: number;
  reasonCode?: number;
  remarks?: string;
  vehicleNo?: string;
}

/**
 * AI Agent Background Runner:
 * Checks and executes any due automated E-Way Bill Cancellations and Validity Extensions.
 */
export async function runPendingEwayAutomations(): Promise<{
  cancelledCount: number;
  extendedCount: number;
  results: Array<{ ewbNo: string; action: string; success: boolean; message?: string }>;
}> {
  await connectToDatabase();
  const now = new Date();
  const results: Array<{ ewbNo: string; action: string; success: boolean; message?: string }> = [];
  let cancelledCount = 0;
  let extendedCount = 0;

  try {
    // -------------------------------------------------------------
    // 1. Process Due Auto-Cancellations
    // -------------------------------------------------------------
    const billsToCancel = await Bill.find({
      autoCancelScheduledAt: { $lte: now },
      autoCancelExecuted: { $ne: true },
      eWayBillNo: { $exists: true, $ne: '' },
      eWayBillStatus: { $ne: 'CANCELLED' },
    });

    for (const bill of billsToCancel) {
      try {
        const creds = await resolveEwayCredentials({
          sellerId: bill.sellerId,
          gstin: bill.sellerGstin,
        });

        if (!creds.gstin_username || !creds.password) {
          bill.autoCancelExecuted = true;
          (bill as any).autoCancelError = 'Portal credentials missing for auto-cancel';
          await bill.save();
          results.push({
            ewbNo: bill.eWayBillNo!,
            action: 'auto_cancel',
            success: false,
            message: 'Credentials missing for automated cancellation',
          });
          continue;
        }

        const res = await cancelEwayBill({
          gstin: creds.gstin,
          gstin_username: creds.gstin_username,
          password: creds.password,
          ewaybill_no: bill.eWayBillNo!,
          cancel_reason_code: Number(bill.autoCancelReasonCode) || 2,
          cancel_remarks: bill.autoCancelRemarks || 'Automated cancellation executed by agent on schedule',
        });

        if (res.success) {
          bill.autoCancelExecuted = true;
          bill.eWayBillStatus = 'CANCELLED';
          bill.eWayBillCancelDate = res.cancel_date || now.toISOString();
          bill.isCancelled = true;
          bill.cancelledAt = now;
          bill.cancelReason = bill.autoCancelRemarks || 'Auto-cancelled by AI Agent timer';
          bill.lastModifiedBy = 'E-Way Bill Auto Agent';
          bill.lastModifiedByRole = 'agent';
          await bill.save();
          cancelledCount++;
          results.push({
            ewbNo: bill.eWayBillNo!,
            action: 'auto_cancel',
            success: true,
            message: `Automated cancellation executed on ${res.cancel_date || now.toISOString()}`,
          });
        } else {
          // If already cancelled or government reports already cancelled
          const isAlreadyCancelled = Boolean(res.error?.toLowerCase().includes('already') || res.error?.toLowerCase().includes('cancelled'));
          if (isAlreadyCancelled) {
            bill.autoCancelExecuted = true;
            bill.eWayBillStatus = 'CANCELLED';
            await bill.save();
            cancelledCount++;
          }
          results.push({
            ewbNo: bill.eWayBillNo!,
            action: 'auto_cancel',
            success: isAlreadyCancelled,
            message: res.error || 'Failed to auto-cancel',
          });
        }
      } catch (err: any) {
        results.push({
          ewbNo: bill.eWayBillNo!,
          action: 'auto_cancel',
          success: false,
          message: err?.message || 'Error executing auto-cancel',
        });
      }
    }

    // -------------------------------------------------------------
    // 2. Process Due Auto-Extensions
    // -------------------------------------------------------------
    const billsToExtend = await Bill.find({
      autoExtendScheduledAt: { $lte: now },
      autoExtendExecuted: { $ne: true },
      eWayBillNo: { $exists: true, $ne: '' },
      eWayBillStatus: 'ACTIVE',
    });

    for (const bill of billsToExtend) {
      try {
        const creds = await resolveEwayCredentials({
          sellerId: bill.sellerId,
          gstin: bill.sellerGstin,
        });

        if (!creds.gstin_username || !creds.password) {
          bill.autoExtendExecuted = true;
          (bill as any).autoExtendError = 'Portal credentials missing for auto-extend';
          await bill.save();
          results.push({
            ewbNo: bill.eWayBillNo!,
            action: 'auto_extend',
            success: false,
            message: 'Credentials missing for automated validity extension',
          });
          continue;
        }

        const fromPincode = bill.sellerPincode || creds.fromPincode || '110006';
        const fromPlace = bill.sellerCity || creds.fromPlace || 'Delhi';
        const fromState = Number(bill.sellerStateCode || creds.fromStateCode || 7);

        const res = await extendEwayBillValidity({
          gstin: creds.gstin,
          gstin_username: creds.gstin_username,
          password: creds.password,
          ewaybill_no: bill.eWayBillNo!,
          from_place: fromPlace,
          from_state: fromState,
          from_pincode: fromPincode,
          remaining_distance: Math.max(
            10,
            Number(bill.autoExtendRemainingDistance) || Math.max(10, Math.round((bill.distance || 100) * 0.7))
          ),
          extension_reason_code: Number(bill.autoExtendReasonCode || 4),
          extension_remark: bill.autoExtendRemarks || 'Validity auto-extended by AI Agent timer due to transit progress',
          consignment_status: 'M',
          vehicle_no: bill.vehicleNumber || 'DL01AB1234',
        });

        if (res.success) {
          bill.autoExtendExecuted = true;
          if (res.valid_upto) {
            bill.eWayBillValidUpto = res.valid_upto;
          }
          bill.lastModifiedBy = 'E-Way Bill Auto Agent';
          bill.lastModifiedByRole = 'agent';
          await bill.save();
          extendedCount++;
          results.push({
            ewbNo: bill.eWayBillNo!,
            action: 'auto_extend',
            success: true,
            message: `Validity extended until ${res.valid_upto || 'extended date'}`,
          });
        } else {
          results.push({
            ewbNo: bill.eWayBillNo!,
            action: 'auto_extend',
            success: false,
            message: res.error || 'Failed to auto-extend validity',
          });
        }
      } catch (err: any) {
        results.push({
          ewbNo: bill.eWayBillNo!,
          action: 'auto_extend',
          success: false,
          message: err?.message || 'Error executing auto-extend',
        });
      }
    }
  } catch (err) {
    console.error('[EWayBillAutoAgent] Execution error:', err);
  }

  return { cancelledCount, extendedCount, results };
}

/**
 * Schedule automated cancellation for a bill's E-Way Bill
 */
export async function scheduleAutoCancel(params: IScheduleCancelParams) {
  await connectToDatabase();
  const cancelDate = new Date(params.cancelAt);
  if (isNaN(cancelDate.getTime())) {
    throw new Error('Invalid cancellation time provided.');
  }

  const bill = await Bill.findById(params.billId);
  if (!bill) throw new Error('Bill not found.');

  bill.autoCancelScheduledAt = cancelDate;
  bill.autoCancelReasonCode = String(params.reasonCode || '2');
  bill.autoCancelRemarks = (params.remarks || 'Automated cancellation scheduled by user').trim();
  bill.autoCancelExecuted = false;
  await bill.save();

  return {
    success: true,
    scheduledAt: cancelDate.toISOString(),
    message: `🤖 Auto-cancellation scheduled for ${cancelDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} on ${cancelDate.toLocaleDateString('en-IN')}`,
  };
}

/**
 * Schedule automated validity extension for a bill's E-Way Bill
 */
export async function scheduleAutoExtend(params: IScheduleExtendParams) {
  await connectToDatabase();
  const extendDate = new Date(params.extendAt);
  if (isNaN(extendDate.getTime())) {
    throw new Error('Invalid validity extension time provided.');
  }

  const bill = await Bill.findById(params.billId);
  if (!bill) throw new Error('Bill not found.');

  bill.autoExtendScheduledAt = extendDate;
  bill.autoExtendRemainingDistance = Math.max(
    10,
    Number(params.remainingDistance) || Math.max(10, Math.round((bill.distance || 100) * 0.7))
  );
  bill.autoExtendReasonCode = Number(params.reasonCode || 4);
  bill.autoExtendRemarks = (params.remarks || 'Validity auto-extension scheduled by user').trim();
  bill.autoExtendExecuted = false;
  if (params.vehicleNo) bill.vehicleNumber = params.vehicleNo;
  await bill.save();

  return {
    success: true,
    scheduledAt: extendDate.toISOString(),
    message: `🤖 Auto-extension scheduled for ${extendDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} on ${extendDate.toLocaleDateString('en-IN')}`,
  };
}

/**
 * Ensures an active in-memory background interval is running in Node.js
 * to process any scheduled auto-cancellations or auto-extensions every 20 seconds.
 */
export function ensureAutomationTimerRunning() {
  if (typeof global !== 'undefined' && !(global as any).__ewayAutomationInterval) {
    (global as any).__ewayAutomationInterval = setInterval(async () => {
      try {
        await runPendingEwayAutomations();
      } catch (err) {
        console.error('[EWayAutomationTimer] Error running scheduled automation:', err);
      }
    }, 20000); // 20-second interval
  }
}

