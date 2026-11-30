import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Bill from '@/models/Bill';
import EwayCredential from '@/models/EwayCredential';
import { isAnyAuthenticated } from '@/lib/auth';
import { fetchEwayBillPdf } from '@/lib/ewayBillService';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const { billId, ewaybill_no, credentialId, print_type = 'detailed', test_mode } = body;

    let targetEwbNo = ewaybill_no;
    let targetGstin = body.gstin;
    let targetUsername = body.gstin_username;
    let targetPassword = body.password;

    if (billId) {
      const bill = await Bill.findById(billId);
      if (bill) {
        targetEwbNo = targetEwbNo || bill.eWayBillNo;
        targetGstin = targetGstin || bill.sellerGstin;
      }
    }

    if (!targetEwbNo) {
      return NextResponse.json(
        { error: 'E-Way Bill Number is required to fetch PDF.' },
        { status: 400 }
      );
    }

    if (!targetUsername) {
      const cred = credentialId
        ? await EwayCredential.findById(credentialId)
        : (await EwayCredential.findOne({ isDefault: true })) || (await EwayCredential.findOne());
      if (cred) {
        targetGstin = targetGstin || cred.gstin;
        targetUsername = cred.gstin_username;
        targetPassword = targetPassword || cred.password;
      }
    }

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
