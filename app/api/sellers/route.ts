import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Seller from '@/models/Seller';
import { isAnyAuthenticated } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    let sellers = await Seller.find().sort({ isDefault: -1, createdAt: -1 }).lean();

    // Ensure NORDEX INTERNATIONAL exists as default seller option with tested credentials
    const nordexIndex = sellers.findIndex((s) => s.name.toUpperCase().includes('NORDEX'));
    if (nordexIndex === -1) {
      const nordex = await Seller.create({
        name: 'NORDEX INTERNATIONAL',
        gstin: '07AAIHH1727F1ZH',
        pan: 'AAIHH1727F',
        address: 'ground floor, house no. 371 plot no. 319, Badli Road, Badli Sub Post Office, Badli',
        city: 'New Delhi, North West Delhi',
        state: 'Delhi',
        stateCode: '07',
        pincode: '110042',
        phone: '+91 9810000000',
        email: 'NEWNORDEXINTERNATIONAL2025@GMAIL.COM',
        isDefault: true,
        ewayApiUsername: 'Himanshuu__API_ch',
        ewayApiPassword: 'Itr@9298',
        dispatchAddress: 'ground floor, house no. 371 plot no. 319, Badli Road, Badli Sub Post Office, Badli',
        dispatchCity: 'Delhi',
        dispatchPincode: '110042',
        dispatchStateCode: '07',
      });
      sellers = [nordex.toObject() as any, ...sellers];
    } else {
      // Keep NORDEX synced with accurate reference details & verified API credentials
      const existing = sellers[nordexIndex];
      const needsUpdate =
        existing.gstin !== '07AAIHH1727F1ZH' ||
        existing.email !== 'NEWNORDEXINTERNATIONAL2025@GMAIL.COM' ||
        !existing.ewayApiUsername ||
        existing.ewayApiUsername !== 'Himanshuu__API_ch';

      if (needsUpdate) {
        await Seller.findByIdAndUpdate(existing._id, {
          gstin: '07AAIHH1727F1ZH',
          pan: 'AAIHH1727F',
          address: 'ground floor, house no. 371 plot no. 319, Badli Road, Badli Sub Post Office, Badli',
          city: 'New Delhi, North West Delhi',
          state: 'Delhi',
          stateCode: '07',
          pincode: '110042',
          email: 'NEWNORDEXINTERNATIONAL2025@GMAIL.COM',
          ewayApiUsername: 'Himanshuu__API_ch',
          ewayApiPassword: 'Itr@9298',
          dispatchAddress: existing.dispatchAddress || 'ground floor, house no. 371 plot no. 319, Badli Road, Badli Sub Post Office, Badli',
          dispatchCity: existing.dispatchCity || 'Delhi',
          dispatchPincode: existing.dispatchPincode || '110042',
          dispatchStateCode: existing.dispatchStateCode || '07',
        });
        existing.gstin = '07AAIHH1727F1ZH';
        existing.address = 'ground floor, house no. 371 plot no. 319, Badli Road, Badli Sub Post Office, Badli';
        existing.city = 'New Delhi, North West Delhi';
        existing.pincode = '110042';
        existing.email = 'NEWNORDEXINTERNATIONAL2025@GMAIL.COM';
        existing.ewayApiUsername = 'Himanshuu__API_ch';
        existing.ewayApiPassword = 'Itr@9298';
        existing.dispatchAddress = existing.dispatchAddress || 'ground floor, house no. 371 plot no. 319, Badli Road, Badli Sub Post Office, Badli';
        existing.dispatchCity = existing.dispatchCity || 'Delhi';
        existing.dispatchPincode = existing.dispatchPincode || '110042';
        existing.dispatchStateCode = existing.dispatchStateCode || '07';
      }
    }

    // Mask passwords for security in client payload, while indicating credential readiness
    const safeSellers = sellers.map((s) => ({
      ...s,
      hasEwayCredentials: Boolean(s.ewayApiUsername && s.ewayApiPassword),
      hasEwayPassword: Boolean(s.ewayApiPassword),
      ewayApiPassword: s.ewayApiPassword ? '••••••••' : '',
    }));

    return NextResponse.json({ success: true, sellers: safeSellers });
  } catch (error: any) {
    console.error('Error fetching sellers:', error);
    return NextResponse.json({ error: error?.message || 'Failed to fetch sellers' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const {
      _id,
      name,
      gstin,
      pan,
      address,
      city,
      state,
      stateCode,
      pincode,
      phone,
      email,
      isDefault,
      ewayApiUsername,
      ewayApiPassword,
      ewayGspName,
      dispatchAddress,
      dispatchCity,
      dispatchPincode,
      dispatchStateCode,
    } = body;

    if (!name || !address) {
      return NextResponse.json({ error: 'Seller company name and address are required' }, { status: 400 });
    }

    if (isDefault) {
      await Seller.updateMany({}, { $set: { isDefault: false } });
    }

    const sellerFields: any = {
      name: name.trim(),
      gstin: (gstin || '').trim().toUpperCase(),
      pan: (pan || '').trim().toUpperCase(),
      address: address.trim(),
      city: (city || '').trim(),
      state: (state || 'Delhi').trim(),
      stateCode: (stateCode || '07').trim(),
      pincode: (pincode || '').trim(),
      phone: (phone || '').trim(),
      email: (email || '').trim(),
      isDefault: Boolean(isDefault),
      ewayApiUsername: (ewayApiUsername || '').trim(),
      ewayGspName: (ewayGspName || 'Chartered Information Systems Private Limited').trim(),
      dispatchAddress: (dispatchAddress || address || '').trim(),
      dispatchCity: (dispatchCity || city || 'Delhi').trim(),
      dispatchPincode: (dispatchPincode || pincode || '').trim(),
      dispatchStateCode: (dispatchStateCode || stateCode || '07').trim(),
    };

    if (ewayApiPassword && ewayApiPassword.trim() && ewayApiPassword !== '••••••••') {
      sellerFields.ewayApiPassword = ewayApiPassword.trim();
    }

    let seller;
    if (_id) {
      seller = await Seller.findByIdAndUpdate(
        _id,
        {
          $set: sellerFields,
        },
        { new: true }
      );
    } else {
      seller = await Seller.create(sellerFields);
    }

    await recordEditLog(req, {
      action: _id ? 'UPDATE' : 'CREATE',
      entityType: 'Seller',
      entityId: String(seller?._id || _id),
      description: `${_id ? 'Updated' : 'Created'} seller company '${name.trim()}' (GST: ${gstin || 'N/A'})`,
      details: { id: seller?._id, name: name.trim(), gstin, state, isDefault },
    });

    return NextResponse.json({ success: true, seller });
  } catch (error: any) {
    console.error('Error saving seller:', error);
    return NextResponse.json({ error: error?.message || 'Failed to save seller' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Seller ID is required' }, { status: 400 });
    }

    const count = await Seller.countDocuments();
    if (count <= 1) {
      return NextResponse.json({ error: 'At least one Seller party must remain in the system.' }, { status: 400 });
    }

    const deletedSeller = await Seller.findByIdAndDelete(id);

    await recordEditLog(req, {
      action: 'DELETE',
      entityType: 'Seller',
      entityId: String(id),
      description: `Deleted seller company '${deletedSeller?.name || id}'`,
      details: { id, name: deletedSeller?.name },
    });

    return NextResponse.json({ success: true, message: 'Seller deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting seller:', error);
    return NextResponse.json({ error: error?.message || 'Failed to delete seller' }, { status: 500 });
  }
}
