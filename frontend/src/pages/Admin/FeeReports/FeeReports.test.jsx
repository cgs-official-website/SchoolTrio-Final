import { describe, it, expect } from 'vitest';
import { buildLedgerStatement, buildLedgerHtml } from '../../../utils/studentLedgerStatement.js';
import { REPORTS } from './StudentCategoryWise/studentCategoryReports.jsx';

describe('Fee Reports Year-Wise Frontend Unit Suite (Phase 9)', () => {
  it('enforces Section 5 Ledger rules in studentLedgerStatement (excludes pre-year paid by default, includes when checked, tracks arrears & previous pending)', () => {
    const selectedYear = {
      id: 'y-2627',
      label: '2026-2027',
      isCurrent: true,
      startDate: '2026-06-01',
      endDate: '2027-04-30'
    };
    const student = {
      firstName: 'Ananya',
      lastName: 'R',
      admissionNumber: 'ADM-201',
      class: { name: 'VI' },
      section: { name: 'A' }
    };
    const invoices = [
      {
        id: 'inv-prior-paid',
        feeName: '2025 Term I Fee',
        amount: 4000,
        concessionAmount: 0,
        netAmount: 4000,
        dueDate: '2025-07-10',
        paidAt: '2025-08-05T10:00:00Z',
        paymentMode: 'Cash',
        receiptNumber: 'R-25-1',
        status: 'Paid',
        isPreviousDue: true,
        academicYearId: 'y-2526',
        academicYearName: '2025-2026',
        academicYearStartDate: '2025-06-01'
      },
      {
        id: 'inv-arrears-paid-now',
        feeName: '2025 Term II Arrears',
        amount: 2000,
        concessionAmount: 0,
        netAmount: 2000,
        dueDate: '2025-11-10',
        paidAt: '2026-10-12T10:00:00Z',
        paymentMode: 'UPI',
        receiptNumber: 'R-26-ARREARS',
        status: 'Paid',
        isPreviousDue: true,
        academicYearId: 'y-2526',
        academicYearName: '2025-2026',
        academicYearStartDate: '2025-06-01'
      },
      {
        id: 'inv-prev-pending',
        feeName: '2025 Library Due',
        amount: 500,
        concessionAmount: 0,
        netAmount: 500,
        dueDate: '2025-12-01',
        status: 'Pending',
        isPreviousDue: true,
        academicYearId: 'y-2526',
        academicYearName: '2025-2026',
        academicYearStartDate: '2025-06-01'
      },
      {
        id: 'inv-curr-pending',
        feeName: '2026 Tuition',
        amount: 6000,
        concessionAmount: 500,
        netAmount: 5500,
        dueDate: '2026-08-01',
        status: 'Pending',
        isPreviousDue: false,
        academicYearId: 'y-2627',
        academicYearName: '2026-2027',
        academicYearStartDate: '2026-06-01'
      }
    ];

    const defaultModel = buildLedgerStatement({
      schoolName: 'CGS Test',
      student,
      invoices,
      now: new Date('2026-11-20T10:00:00Z'),
      academicYear: selectedYear,
      includePreviousPaid: false
    });

    expect(defaultModel.title).toContain('2026-2027');
    expect(defaultModel.receivedRows.some((r) => r.amount === 4000)).toBe(false);
    expect(defaultModel.receivedRows.some((r) => r.amount === 2000)).toBe(true);
    expect(defaultModel.totals.previousBalance).toBe(500);
    expect(defaultModel.totals.grandTotalOutstanding).toBe(6000);

    const historyModel = buildLedgerStatement({
      schoolName: 'CGS Test',
      student,
      invoices,
      now: new Date('2026-11-20T10:00:00Z'),
      academicYear: selectedYear,
      includePreviousPaid: true
    });
    expect(historyModel.receivedRows.some((r) => r.amount === 4000)).toBe(true);
    expect(buildLedgerHtml(historyModel)).toContain('2026-2027');
  });

  it('Student & Category Wise reports include Opening balance labels and left students in Student Defaulters', () => {
    const invoiceReport = REPORTS.find((r) => r.key === 'invoice');
    const defaultersReport = REPORTS.find((r) => r.key === 'defaulters');

    const rows = [
      {
        id: 'i-cf',
        feeName: 'Opening Balance - Tuition',
        amount: 3000,
        concessionAmount: 0,
        netAmount: 3000,
        dueDate: '2025-10-15',
        status: 'Pending',
        isCarryForward: true,
        isPreviousDue: true,
        carriedFromYearLabel: '2025-2026',
        academicYearName: '2026-2027',
        student: {
          id: 's-left',
          admissionNumber: 'ADM-LEFT-1',
          firstName: 'Vikram',
          lastName: 'S',
          status: 'Transferred',
          class: { id: 'c5', name: 'V' },
          section: { id: 'sA', name: 'A' }
        }
      }
    ];

    const builtInvoice = invoiceReport.build(rows, {});
    expect(builtInvoice.rows[0].feeYear).toBe('Opening balance from 2025-2026');
    expect(builtInvoice.rows[0].name).toContain('Transferred');

    const builtDefaulters = defaultersReport.build(rows, { asOn: '2026-12-01' });
    expect(builtDefaulters.rows).toHaveLength(1);
    expect(builtDefaulters.rows[0].feeYears).toBe('Opening balance from 2025-2026');
    expect(builtDefaulters.rows[0].prevDue).toBe(3000);
    expect(builtDefaulters.rows[0].amount).toBe(3000);
  });
});
