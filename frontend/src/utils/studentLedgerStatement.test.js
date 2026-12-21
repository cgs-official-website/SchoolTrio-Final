import { describe, it, expect } from 'vitest';
import { buildLedgerStatement, buildLedgerHtml } from './studentLedgerStatement.js';

describe('studentLedgerStatement (Phase 2 year-wise ledger)', () => {
  it('groups fees by academic year, calculates Previous Balance & Grand Total Outstanding, and renders CarriedForward/WrittenOff visibly', () => {
    const model = buildLedgerStatement({
      schoolName: 'SchoolTrio Demo',
      schoolAddress: '123 Main St',
      student: {
        firstName: 'Aarav',
        lastName: 'K',
        admissionNumber: 'ADM-101',
        class: { name: 'V' },
        section: { name: 'A' }
      },
      invoices: [
        {
          id: 'i1',
          feeName: 'Tuition Fee',
          amount: 5000,
          concessionAmount: 0,
          netAmount: 5000,
          dueDate: '2025-09-10',
          status: 'Pending',
          isPreviousDue: true,
          academicYearName: '2025-2026',
          academicYearStartDate: '2025-06-01'
        },
        {
          id: 'i2',
          feeName: 'Library Fee',
          amount: 1000,
          concessionAmount: 0,
          netAmount: 1000,
          dueDate: '2025-07-10',
          status: 'CarriedForward',
          isPreviousDue: false,
          academicYearName: '2025-2026',
          academicYearStartDate: '2025-06-01'
        },
        {
          id: 'i3',
          feeName: 'Lab Fee',
          amount: 500,
          concessionAmount: 0,
          netAmount: 500,
          dueDate: '2025-07-20',
          status: 'WrittenOff',
          isPreviousDue: false,
          academicYearName: '2025-2026',
          academicYearStartDate: '2025-06-01'
        },
        {
          id: 'i4',
          feeName: 'Tuition Fee',
          amount: 6000,
          concessionAmount: 500,
          netAmount: 5500,
          dueDate: '2026-09-10',
          status: 'Pending',
          isPreviousDue: false,
          academicYearName: '2026-2027',
          academicYearStartDate: '2026-06-01'
        }
      ],
      now: new Date('2026-12-15T10:00:00Z')
    });

    expect(model.yearGroups).toHaveLength(2);
    expect(model.yearGroups[0].academicYear).toBe('2025-2026');
    expect(model.yearGroups[0].carriedForward).toBe(1000);
    expect(model.yearGroups[0].writtenOff).toBe(500);
    expect(model.yearGroups[0].pending).toBe(5000);
    expect(model.totals.previousBalance).toBe(5000);
    expect(model.totals.grandTotalOutstanding).toBe(10500);
    expect(model.totals.balance).toBe(10500);

    const html = buildLedgerHtml(model);
    expect(html).toContain('Academic Year');
    expect(html).toContain('2025-2026');
    expect(html).toContain('2026-2027');
    expect(html).toContain('Carried Forward');
    expect(html).toContain('Written Off');
    expect(html).toContain('Previous Balance (Arrears)');
    expect(html).toContain('Grand Total Outstanding');
  });
});
