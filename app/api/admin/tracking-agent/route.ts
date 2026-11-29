import { NextRequest, NextResponse } from 'next/server';
import { isAdminAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import {
  getStagedComparison,
  runContainerTrackingAgent,
  confirmAgentPortDate,
  trackSingleContainer,
} from '@/lib/containerTrackingAgent';
import ExcelJS from 'exceljs';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action');

  // Excel Export at 10:00 AM for user review
  if (action === 'export-excel') {
    try {
      const summary = await getStagedComparison();
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Cargo Logistics Tracking Agent';
      workbook.created = new Date();

      const worksheet = workbook.addWorksheet('Port Date Comparison');
      worksheet.columns = [
        { header: 'Internal Container', key: 'internalContainer', width: 18 },
        { header: 'Actual Container No', key: 'actualContainerNumber', width: 22 },
        { header: 'B/L Number', key: 'blNumber', width: 20 },
        { header: 'Shipping Line', key: 'shippingLine', width: 15 },
        { header: 'Port Date (DB)', key: 'myPortDate', width: 20 },
        { header: 'Agent Port Date', key: 'agentPortDate', width: 20 },
        { header: 'Destination Port (DB)', key: 'dbDestinationPort', width: 24 },
        { header: 'Destination Port (Agent)', key: 'agentDestinationPort', width: 24 },
        { header: 'Indian Railway LDB Track', key: 'ldbLocation', width: 35 },
        { header: 'Manual ETA (+10d)', key: 'manualEta', width: 18 },
        { header: 'Variance (Days)', key: 'varianceDays', width: 15 },
        { header: 'Date-wise Timeline / Remarks', key: 'remarks', width: 55 },
        { header: 'Status / Failure', key: 'status', width: 22 },
      ];

      // Style header
      const headerRow = worksheet.getRow(1);
      headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1E293B' },
      };

      summary.results.forEach((r) => {
        const remarksSummary = r.remarksTimeline
          .map((m) => `[${m.date}] ${m.remark}`)
          .join('\n');

        worksheet.addRow({
          internalContainer: r.internalContainer,
          actualContainerNumber: r.actualContainerNumber,
          blNumber: r.blNumber,
          shippingLine: `${r.dbShippingLine} ➔ ${r.agentShippingLine}`,
          myPortDate: r.dbPortDate,
          agentPortDate: r.agentPortDate,
          dbDestinationPort: r.dbDestinationPort,
          agentDestinationPort: r.agentDestinationPort,
          ldbLocation: r.ldbLocation || (r.ldbStatus === 'SEA_PORT' ? 'At Sea Port' : 'LDB Pending'),
          manualEta: r.suggestedEta,
          varianceDays: r.varianceDays,
          remarks: remarksSummary,
          status: r.status === 'FAILED' ? `FAILED: ${r.failureReason || 'Error'}` : (r.isConfirmed ? 'CONFIRMED' : 'AUTO-SYNCED'),
        });
      });

      const buffer = await workbook.xlsx.writeBuffer();
      return new NextResponse(buffer, {
        status: 200,
        headers: {
          'Content-Type':
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="Container_Port_Date_Comparison_${new Date().toISOString().slice(0, 10)}.xlsx"`,
        },
      });
    } catch (err: any) {
      console.error('[Tracking Agent Export Error]:', err);
      return NextResponse.json({ error: 'Failed to generate Excel' }, { status: 500 });
    }
  }

  try {
    const force = searchParams.get('force') === 'true';
    const summary = force
      ? await runContainerTrackingAgent({ forceRun: true })
      : await getStagedComparison();

    return NextResponse.json({ success: true, ...summary });
  } catch (err: any) {
    console.error('[Tracking Agent GET Error]:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { action, containerId, portDate, remarks } = body;

    if (action === 'confirm-port-date') {
      if (!containerId || !portDate) {
        return NextResponse.json(
          { error: 'containerId and portDate are required' },
          { status: 400 }
        );
      }
      const { updates } = body;
      const res = await confirmAgentPortDate(containerId, portDate, remarks || [], updates);
      return NextResponse.json(res);
    }

    if (action === 'run-now') {
      const summary = await runContainerTrackingAgent({ forceRun: true });
      return NextResponse.json({ success: true, ...summary });
    }

    if (action === 'retry-single' || action === 'track-single') {
      const target = body.containerNumber || body.internalContainer || containerId;
      if (!target) {
        return NextResponse.json({ error: 'Container number or ID is required for single tracking' }, { status: 400 });
      }
      const trackResult = await trackSingleContainer(target);
      const summary = await getStagedComparison();
      return NextResponse.json({ success: true, result: trackResult, ...summary });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (err: any) {
    console.error('[Tracking Agent POST Error]:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
