import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Bill from '@/models/Bill';
import EwayCredential from '@/models/EwayCredential';
import { isAnyAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import {
  getGstinCreditStats,
  validateEwayBillPayload,
  generateEwayBill,
  updateEwayBillVehicle,
  cancelEwayBill,
  updateEwayBillTransporter,
  testEwayCredentials,
  sanitizeVehicleNumber,
} from '@/lib/ewayBillService';
import { recordEditLog } from '@/lib/auditLog';
import { getStateCode } from '@/lib/states';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();

    // 1. Fetch saved credentials profiles
    const credentials = await EwayCredential.find().sort({ isDefault: -1, createdAt: -1 }).lean();

    // 2. Fetch live credit balance
    const stats = await getGstinCreditStats();

    return NextResponse.json({
      success: true,
      stats,
      credentials: credentials.map((c: any) => ({
        id: c._id.toString(),
        label: c.label,
        gstin: c.gstin,
        gstin_username: c.gstin_username,
        hasPassword: Boolean(c.password),
        fromPlace: c.fromPlace,
        fromPincode: c.fromPincode,
        fromStateCode: c.fromStateCode,
        isDefault: c.isDefault,
      })),
    });
  } catch (error: any) {
    console.error('Error fetching E-Way bill settings/stats:', error);
    return NextResponse.json({ error: error?.message || 'Failed to fetch E-Way bill data' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const authUser = getAuthenticatedUser(req);

  try {
    await connectToDatabase();
    const body = await req.json();
    const { action = 'generate' } = body;

    // ----------------------------------------------------
    // Action 1: Save / Update E-Way Credentials Profile
    // ----------------------------------------------------
    if (action === 'save_credential') {
      const { id, label, gstin, gstin_username, password, fromPlace, fromPincode, fromStateCode, fromAddress, isDefault } = body;

      if (!gstin || !gstin_username || !label) {
        return NextResponse.json(
          { error: 'Profile label, GSTIN, and E-Way Bill username are required.' },
          { status: 400 }
        );
      }

      const cleanGstin = String(gstin).trim().toUpperCase();
      const cleanUsername = String(gstin_username).trim();

      if (isDefault) {
        await EwayCredential.updateMany({}, { $set: { isDefault: false } });
      }

      let profile: any;
      if (id) {
        profile = await EwayCredential.findById(id);
        if (profile) {
          profile.label = label.trim();
          profile.gstin = cleanGstin;
          profile.gstin_username = cleanUsername;
          if (password) profile.password = String(password).trim();
          if (fromPlace) profile.fromPlace = String(fromPlace).trim();
          if (fromPincode) profile.fromPincode = String(fromPincode).trim();
          if (fromStateCode) profile.fromStateCode = Number(fromStateCode);
          if (fromAddress) profile.fromAddress = String(fromAddress).trim();
          profile.isDefault = Boolean(isDefault);
          await profile.save();
        }
      }

      if (!profile) {
        profile = await EwayCredential.create({
          label: label.trim(),
          gstin: cleanGstin,
          gstin_username: cleanUsername,
          password: password ? String(password).trim() : '',
          fromPlace: fromPlace ? String(fromPlace).trim() : 'Delhi',
          fromPincode: fromPincode ? String(fromPincode).trim() : '110006',
          fromStateCode: fromStateCode ? Number(fromStateCode) : 7,
          fromAddress: fromAddress ? String(fromAddress).trim() : '',
          isDefault: Boolean(isDefault),
        });
      }

      return NextResponse.json({
        success: true,
        message: 'E-Way Bill credentials profile saved successfully.',
        profile: {
          id: profile._id.toString(),
          label: profile.label,
          gstin: profile.gstin,
          gstin_username: profile.gstin_username,
          hasPassword: Boolean(profile.password),
          fromPlace: profile.fromPlace,
          fromPincode: profile.fromPincode,
          fromStateCode: profile.fromStateCode,
          isDefault: profile.isDefault,
        },
      });
    }

    // ----------------------------------------------------
    // Action 1b: Free Credentials Verification (Zero credits)
    // ----------------------------------------------------
    if (action === 'test_credentials') {
      const { credentialId, gstin: rawGstin, gstin_username: rawUsername, password: rawPassword } = body;
      let gstin = (rawGstin || '').trim().toUpperCase();
      let gstin_username = (rawUsername || '').trim();
      let password = (rawPassword || '').trim();

      if (credentialId) {
        const saved = await EwayCredential.findById(credentialId);
        if (saved) {
          gstin = saved.gstin;
          gstin_username = saved.gstin_username;
          password = saved.password || password;
        }
      }

      const testRes = await testEwayCredentials({ gstin, gstin_username, password });
      return NextResponse.json(testRes, { status: testRes.success ? 200 : 400 });
    }

    // ----------------------------------------------------
    // Action 2: Free Pre-Validation (Zero credits consumed)
    // ----------------------------------------------------
    if (action === 'validate') {
      const { payload } = body;
      if (!payload) {
        return NextResponse.json({ error: 'Payload is required for validation' }, { status: 400 });
      }

      const result = await validateEwayBillPayload(payload);
      return NextResponse.json(result);
    }

    // ----------------------------------------------------
    // Action 3: Generate E-Way Bill (NIC Government Filing)
    // ----------------------------------------------------
    if (action === 'generate') {
      const {
        billId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        test_mode,
        forceRegenerate,
        vehicleNumber: customVehicle,
        transDistance,
      } = body;

      // 1. Resolve Bill
      let billDoc: any = null;
      if (billId) {
        billDoc = await Bill.findById(billId);
        if (!billDoc) {
          return NextResponse.json({ error: 'Bill record not found.' }, { status: 404 });
        }

        // Credit-Saving Check: If E-Way Bill is already generated for this bill, return it!
        if (billDoc.eWayBillNo && !forceRegenerate) {
          return NextResponse.json({
            success: true,
            already_existed: true,
            ewaybill_no: billDoc.eWayBillNo,
            message: `E-Way Bill ${billDoc.eWayBillNo} already generated for this bill. Reusing existing number (0 credits used).`,
            credits_remaining: undefined,
          });
        }
      }

      // 2. Resolve Credentials
      let gstin = (rawGstin || billDoc?.sellerGstin || '').trim().toUpperCase();
      let gstin_username = (rawUsername || '').trim();
      let password = (rawPassword || '').trim();
      let fromPlace = 'Delhi';
      let fromPincode = '110006';
      let fromStateCode = 7;

      if (credentialId) {
        const saved = await EwayCredential.findById(credentialId);
        if (saved) {
          gstin = saved.gstin;
          gstin_username = saved.gstin_username;
          password = saved.password || password;
          fromPlace = saved.fromPlace || fromPlace;
          fromPincode = saved.fromPincode || fromPincode;
          fromStateCode = saved.fromStateCode || fromStateCode;
        }
      } else if (!gstin_username) {
        // Fallback to default saved credential
        const defSaved = await EwayCredential.findOne({ isDefault: true }) || await EwayCredential.findOne();
        if (defSaved) {
          gstin = gstin || defSaved.gstin;
          gstin_username = defSaved.gstin_username;
          password = defSaved.password || password;
          fromPlace = defSaved.fromPlace || fromPlace;
          fromPincode = defSaved.fromPincode || fromPincode;
          fromStateCode = defSaved.fromStateCode || fromStateCode;
        }
      }

      if (!gstin || !gstin_username) {
        return NextResponse.json(
          {
            error:
              'E-Way Bill credentials missing. Please provide your E-Way Bill Portal API Username and GSTIN, or select a saved profile.',
          },
          { status: 400 }
        );
      }

      // 3. Construct Payload if not explicitly passed
      let payload = body.payload;
      if (!payload && billDoc) {
        const docNo = String(billDoc.billNumber || billDoc.receipt || 'INV-001').replace(/[^a-zA-Z0-9\-_/]/g, '').slice(0, 16);
        const todayDate = new Date();
        const formattedDate = `${String(todayDate.getDate()).padStart(2, '0')}/${String(todayDate.getMonth() + 1).padStart(2, '0')}/${todayDate.getFullYear()}`;

        const sellerStateCodeNum = Number(billDoc.sellerStateCode || fromStateCode || 7);
        const buyerStateCodeNum = Number(billDoc.consigneeStateCode || billDoc.buyerStateCode || getStateCode(billDoc.consigneeState || billDoc.buyerState || '07') || 7);

        const isIntraState = sellerStateCodeNum === buyerStateCodeNum;
        const taxableVal = Number(billDoc.taxableValue || 0);
        const cgstVal = isIntraState ? Number(billDoc.cgstAmount || 0) : 0;
        const sgstVal = isIntraState ? Number(billDoc.sgstAmount || 0) : 0;
        const igstVal = !isIntraState ? Number(billDoc.igstAmount || 0) : 0;
        const totalInvVal = Number(billDoc.totalAmount || (taxableVal + cgstVal + sgstVal + igstVal));

        const vehicleToUse = sanitizeVehicleNumber(customVehicle || billDoc.vehicleNumber || 'DL01AB1234');

        const itemsList = Array.isArray(billDoc.items) && billDoc.items.length > 0
          ? billDoc.items.map((it: any) => ({
              productName: it.description || 'Commercial Goods',
              productDesc: it.description || 'Commercial Goods',
              hsnCode: Number(String(it.hsnCode || billDoc.hsnCode || '9997').replace(/\D/g, '')) || 9997,
              quantity: Number(it.quantity || billDoc.quantityPcs || 1),
              qtyUnit: it.unit || 'PCS',
              taxableAmount: Number(it.amount || taxableVal),
              cgstRate: isIntraState ? Number(billDoc.cgst || 9) : 0,
              sgstRate: isIntraState ? Number(billDoc.sgst || 9) : 0,
              igstRate: !isIntraState ? Number(billDoc.igst || 18) : 0,
              cessRate: 0,
            }))
          : [
              {
                productName: billDoc.commodity || 'Commercial Cargo',
                productDesc: billDoc.commodity || 'Commercial Cargo',
                hsnCode: Number(String(billDoc.hsnCode || '9997').replace(/\D/g, '')) || 9997,
                quantity: Number(billDoc.quantityPcs || billDoc.totalCartons || 1),
                qtyUnit: billDoc.billingUnit || 'PCS',
                taxableAmount: taxableVal,
                cgstRate: isIntraState ? Number(billDoc.cgst || 9) : 0,
                sgstRate: isIntraState ? Number(billDoc.sgst || 9) : 0,
                igstRate: !isIntraState ? Number(billDoc.igst || 18) : 0,
                cessRate: 0,
              },
            ];

        // Format to Destination Pincode
        const toPincodeRaw = String(billDoc.consigneeAddress || billDoc.buyerAddress || '').match(/\b\d{6}\b/)?.[0] || '110001';

        payload = {
          supplyType: 'O', // Outward
          subSupplyType: 1, // Supply
          docType: 'INV', // Invoice
          docNo,
          docDate: formattedDate,
          fromGstin: gstin,
          fromTrdName: billDoc.sellerName || 'Consignor Company',
          fromAddr1: billDoc.sellerAddress || 'Warehouse Address',
          fromPlace: billDoc.sellerCity || fromPlace,
          fromPincode: Number(billDoc.sellerPincode || fromPincode) || 110006,
          fromStateCode: sellerStateCodeNum,
          actFromStateCode: sellerStateCodeNum,
          toGstin: (billDoc.consigneeGstin || billDoc.buyerGstin || 'URP').toUpperCase(),
          toTrdName: billDoc.consigneeName || billDoc.buyerName || billDoc.party || 'Consignee Party',
          toAddr1: billDoc.consigneeAddress || billDoc.buyerAddress || 'Destination Address',
          toPlace: billDoc.destination || billDoc.consigneeState || 'Delhi',
          toPincode: Number(toPincodeRaw) || 110001,
          toStateCode: buyerStateCodeNum,
          actToStateCode: buyerStateCodeNum,
          transactionType: 1, // Regular
          transDistance: Number(transDistance || 50),
          totalValue: taxableVal,
          cgstValue: cgstVal,
          sgstValue: sgstVal,
          igstValue: igstVal,
          totInvValue: totalInvVal,
          vehicleNo: vehicleToUse,
          vehicleType: 'R',
          itemList: itemsList,
        };
      }

      if (!payload) {
        return NextResponse.json({ error: 'E-Way Bill payload is missing.' }, { status: 400 });
      }

      // 4. Generate on NIC Network via gstinapi.in
      const genResult = await generateEwayBill({
        gstin,
        gstin_username,
        password,
        payload,
        test_mode: Boolean(test_mode),
      });

      if (!genResult.success) {
        return NextResponse.json(
          {
            success: false,
            error: genResult.error || 'Failed to generate E-Way Bill',
            validationErrors: genResult.validationErrors,
          },
          { status: 400 }
        );
      }

      // 5. Update Bill Document in Database
      if (billDoc && genResult.ewaybill_no) {
        billDoc.eWayBillNo = genResult.ewaybill_no;
        if (payload.vehicleNo && !billDoc.vehicleNumber) {
          billDoc.vehicleNumber = payload.vehicleNo;
        }
        billDoc.lastModifiedBy = authUser.username;
        billDoc.lastModifiedByRole = authUser.role;
        await billDoc.save();

        await recordEditLog(req, {
          action: 'UPDATE',
          entityType: 'Bill',
          entityId: String(billDoc._id),
          description: `Generated E-Way Bill ${genResult.ewaybill_no} (Doc: ${payload.docNo})`,
          details: {
            ewaybill_no: genResult.ewaybill_no,
            billNumber: billDoc.billNumber,
            test_mode: genResult.test_mode,
            credits_remaining: genResult.credits_remaining,
          },
        });
      }

      return NextResponse.json({
        success: true,
        ewaybill_no: genResult.ewaybill_no,
        ewaybill_date: genResult.ewaybill_date,
        valid_upto: genResult.valid_upto,
        doc_no: genResult.doc_no,
        distance_km: genResult.distance_km,
        already_existed: genResult.already_existed,
        credits_remaining: genResult.credits_remaining,
        test_mode: genResult.test_mode,
        message: genResult.message || `E-Way Bill ${genResult.ewaybill_no} successfully generated!`,
      });
    }

    // ----------------------------------------------------
    // Action 4: Delete Credential Profile
    // ----------------------------------------------------
    if (action === 'delete_credential') {
      const { id } = body;
      if (!id) return NextResponse.json({ error: 'Credential ID is required' }, { status: 400 });
      await EwayCredential.findByIdAndDelete(id);
      return NextResponse.json({ success: true, message: 'Profile deleted successfully.' });
    }

    // ----------------------------------------------------
    // Action 5: Update Vehicle Number (Part-B)
    // ----------------------------------------------------
    if (action === 'update_vehicle') {
      const {
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        ewaybill_no,
        vehicle_no,
        from_place,
        from_state,
        reason_code,
        trans_mode,
        trans_doc_no,
        trans_doc_date,
        remarks,
        test_mode,
      } = body;

      let gstin = (rawGstin || '').trim().toUpperCase();
      let gstin_username = (rawUsername || '').trim();
      let password = (rawPassword || '').trim();
      let fromPlace = from_place || 'Delhi';
      let fromState = from_state || 7;

      if (credentialId) {
        const saved = await EwayCredential.findById(credentialId);
        if (saved) {
          gstin = saved.gstin;
          gstin_username = saved.gstin_username;
          password = saved.password || password;
          fromPlace = saved.fromPlace || fromPlace;
          fromState = saved.fromStateCode || fromState;
        }
      } else if (!gstin_username) {
        const defSaved = await EwayCredential.findOne({ isDefault: true }) || await EwayCredential.findOne();
        if (defSaved) {
          gstin = gstin || defSaved.gstin;
          gstin_username = defSaved.gstin_username;
          password = defSaved.password || password;
          fromPlace = fromPlace || defSaved.fromPlace;
          fromState = fromState || defSaved.fromStateCode;
        }
      }

      const updateResult = await updateEwayBillVehicle({
        gstin,
        gstin_username,
        password,
        ewaybill_no,
        vehicle_no,
        from_place: fromPlace,
        from_state: fromState,
        reason_code: reason_code || '2',
        trans_mode,
        trans_doc_no,
        trans_doc_date,
        remarks,
        test_mode: Boolean(test_mode),
      });

      if (!updateResult.success) {
        return NextResponse.json({ success: false, error: updateResult.error }, { status: 400 });
      }

      // If tied to a Bill document, update bill vehicle
      if (ewaybill_no) {
        const cleanVeh = sanitizeVehicleNumber(vehicle_no);
        await Bill.updateMany({ eWayBillNo: ewaybill_no }, { $set: { vehicleNumber: cleanVeh } });
      }

      return NextResponse.json(updateResult);
    }

    // ----------------------------------------------------
    // Action 6: Cancel E-Way Bill (Within 24 Hours)
    // ----------------------------------------------------
    if (action === 'cancel') {
      const {
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        ewaybill_no,
        cancel_reason_code,
        cancel_remarks,
        test_mode,
      } = body;

      let gstin = (rawGstin || '').trim().toUpperCase();
      let gstin_username = (rawUsername || '').trim();
      let password = (rawPassword || '').trim();

      if (credentialId) {
        const saved = await EwayCredential.findById(credentialId);
        if (saved) {
          gstin = saved.gstin;
          gstin_username = saved.gstin_username;
          password = saved.password || password;
        }
      } else if (!gstin_username) {
        const defSaved = await EwayCredential.findOne({ isDefault: true }) || await EwayCredential.findOne();
        if (defSaved) {
          gstin = gstin || defSaved.gstin;
          gstin_username = defSaved.gstin_username;
          password = defSaved.password || password;
        }
      }

      const cancelResult = await cancelEwayBill({
        gstin,
        gstin_username,
        password,
        ewaybill_no,
        cancel_reason_code: cancel_reason_code || 2,
        cancel_remarks: cancel_remarks || 'Order cancelled by customer',
        test_mode: Boolean(test_mode),
      });

      if (!cancelResult.success) {
        return NextResponse.json({ success: false, error: cancelResult.error }, { status: 400 });
      }

      // Remove or flag cancelled eWayBill in bills collection
      if (ewaybill_no) {
        await Bill.updateMany(
          { eWayBillNo: ewaybill_no },
          { $set: { eWayBillNo: `CANCELLED-${ewaybill_no}` } }
        );
      }

      return NextResponse.json(cancelResult);
    }

    // ----------------------------------------------------
    // Action 7: Update Transporter ID
    // ----------------------------------------------------
    if (action === 'update_transporter') {
      const {
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        ewaybill_no,
        transporter_id,
        test_mode,
      } = body;

      let gstin = (rawGstin || '').trim().toUpperCase();
      let gstin_username = (rawUsername || '').trim();
      let password = (rawPassword || '').trim();

      if (credentialId) {
        const saved = await EwayCredential.findById(credentialId);
        if (saved) {
          gstin = saved.gstin;
          gstin_username = saved.gstin_username;
          password = saved.password || password;
        }
      } else if (!gstin_username) {
        const defSaved = await EwayCredential.findOne({ isDefault: true }) || await EwayCredential.findOne();
        if (defSaved) {
          gstin = gstin || defSaved.gstin;
          gstin_username = defSaved.gstin_username;
          password = defSaved.password || password;
        }
      }

      const transResult = await updateEwayBillTransporter({
        gstin,
        gstin_username,
        password,
        ewaybill_no,
        transporter_id,
        test_mode: Boolean(test_mode),
      });

      if (!transResult.success) {
        return NextResponse.json({ success: false, error: transResult.error }, { status: 400 });
      }

      return NextResponse.json(transResult);
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (error: any) {
    console.error('E-Way Bill error:', error);
    return NextResponse.json({ error: error?.message || 'E-Way bill request failed' }, { status: 500 });
  }
}
