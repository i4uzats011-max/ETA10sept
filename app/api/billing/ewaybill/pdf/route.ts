import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Bill from '@/models/Bill';
import { isAnyAuthenticated } from '@/lib/auth';
import { fetchEwayBillPdf, resolveEwayCredentials } from '@/lib/ewayBillService';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const { billId, ewaybill_no, credentialId, sellerId, print_type = 'detailed', test_mode } = body;

    let targetEwbNo = ewaybill_no ? String(ewaybill_no).trim() : '';
    let targetGstin = body.gstin ? String(body.gstin).trim() : '';
    let targetUsername = body.gstin_username ? String(body.gstin_username).trim() : '';
    let targetPassword = body.password ? String(body.password).trim() : '';

    let bill: any = null;
    if (billId) {
      bill = await Bill.findById(billId);
    } else if (targetEwbNo) {
      bill = await Bill.findOne({ eWayBillNo: targetEwbNo });
    }

    if (bill) {
      targetEwbNo = targetEwbNo || bill.eWayBillNo;
      targetGstin = targetGstin || bill.sellerGstin;
    }

    if (!targetEwbNo) {
      return NextResponse.json(
        { error: 'E-Way Bill Number is required to fetch PDF.' },
        { status: 400 }
      );
    }

    // Always resolve credentials from bill sellerId, credentialId, or active default seller
    const creds = await resolveEwayCredentials({
      sellerId: sellerId || bill?.sellerId,
      credentialId,
      gstin: targetGstin,
      gstin_username: targetUsername,
      password: targetPassword,
    });

    targetGstin = creds.gstin || targetGstin;
    targetUsername = creds.gstin_username || targetUsername;
    targetPassword = creds.password || targetPassword;

    const pdfResult = await fetchEwayBillPdf({
      gstin: targetGstin || '',
      gstin_username: targetUsername || '',
      password: targetPassword || '',
      ewaybill_no: targetEwbNo,
      print_type,
      test_mode: Boolean(test_mode),
    });

    if (!pdfResult.success || !pdfResult.pdf_base64) {
      return NextResponse.json(
        { error: pdfResult.error || 'Failed to fetch E-Way Bill PDF' },
        { status: 400 }
      );
    }

    // Check if client wants raw PDF binary download
    const url = new URL(req.url);
    if (url.searchParams.get('download') === 'true') {
      const pdfBuffer = Buffer.from(pdfResult.pdf_base64, 'base64');
      return new NextResponse(pdfBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="EWayBill_${targetEwbNo}.pdf"`,
        },
      });
    }

    return NextResponse.json({
      success: true,
      ewaybill_no: targetEwbNo,
      pdf_base64: pdfResult.pdf_base64,
    });
  } catch (error: any) {
    console.error('Error fetching E-Way Bill PDF:', error);
    return NextResponse.json({ error: error?.message || 'Failed to download PDF' }, { status: 500 });
  }
}
