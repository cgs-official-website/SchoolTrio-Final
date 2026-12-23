import { describe, it, expect, vi, beforeEach } from 'vitest';

const SCHOOL_A = '11111111-1111-1111-1111-111111111111';
const YEAR_2526 = '20250000-0000-0000-0000-000000000001';
const YEAR_2627 = '20260000-0000-0000-0000-000000000002';
const YEAR_2728 = '20270000-0000-0000-0000-000000000003';
const STU_ACTIVE = 'aaaaaaaa-0000-0000-0000-000000000001';
const STU_LEFT = 'aaaaaaaa-0000-0000-0000-000000000002';
const FS_2526 = 'bbbbbbbb-0000-0000-0000-000000000001';
const FS_2627 = 'bbbbbbbb-0000-0000-0000-000000000002';
const FS_2728 = 'bbbbbbbb-0000-0000-0000-000000000003';
const FS_TRANS_NULL = 'bbbbbbbb-0000-0000-0000-000000000004';

const { state, mockPrisma } = vi.hoisted(() => {
  const s = {
    years: [],
    students: [],
    feeStructures: [],
    invoices: [],
    concessions: [],
    parentLinks: [],
    auditLogs: [],
    enrollments: []
  };
  return { state: s, mockPrisma: {} };
});

function resetState() {
  state.years = [
    { id: YEAR_2526, schoolId: SCHOOL_A, label: '2025-2026', startDate: '2025-06-01', endDate: '2026-04-30', status: 'CLOSED', isCurrent: false },
    { id: YEAR_2627, schoolId: SCHOOL_A, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', status: 'ACTIVE', isCurrent: true },
    { id: YEAR_2728, schoolId: SCHOOL_A, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-04-30', status: 'UPCOMING', isCurrent: false }
  ];
  state.students = [
    {
      id: STU_ACTIVE,
      schoolId: SCHOOL_A,
      admissionNumber: 'ADM001',
      firstName: 'Aarav',
      lastName: 'K',
      status: 'Active',
      classId: 'c1',
      sectionId: 's1',
      class: { id: 'c1', name: 'Grade 5' },
      section: { id: 's1', name: 'A' },
      customData: {}
    },
    {
      id: STU_LEFT,
      schoolId: SCHOOL_A,
      admissionNumber: 'ADM002',
      firstName: 'Meera',
      lastName: 'R',
      status: 'Transferred',
      classId: 'c0',
      sectionId: 's0',
      class: { id: 'c0', name: 'Grade 4' },
      section: { id: 's0', name: 'B' },
      customData: {}
    }
  ];
  state.feeStructures = [
    { id: FS_2526, schoolId: SCHOOL_A, name: 'Tuition 25-26', academicYearId: YEAR_2526, academicYear: state.years[0], feeCategoryId: 'cat1', feeCategory: { id: 'cat1', name: 'Tuition', categoryType: 'Normal' }, amount: 5000, dueDate: '2025-09-10', classId: 'c0' },
    { id: FS_2627, schoolId: SCHOOL_A, name: 'Tuition 26-27', academicYearId: YEAR_2627, academicYear: state.years[1], feeCategoryId: 'cat1', feeCategory: { id: 'cat1', name: 'Tuition', categoryType: 'Normal' }, amount: 6000, dueDate: '2026-09-10', classId: 'c1' },
    { id: FS_2728, schoolId: SCHOOL_A, name: 'Tuition 27-28', academicYearId: YEAR_2728, academicYear: state.years[2], feeCategoryId: 'cat1', feeCategory: { id: 'cat1', name: 'Tuition', categoryType: 'Normal' }, amount: 7000, dueDate: '2027-09-10', classId: 'c1' },
    { id: FS_TRANS_NULL, schoolId: SCHOOL_A, name: 'Bus Fee', academicYearId: YEAR_2526, academicYear: state.years[0], feeCategoryId: 'cat2', feeCategory: { id: 'cat2', name: 'Bus', categoryType: 'Bus' }, amount: 2000, dueDate: '2025-10-10', classId: null }
  ];
  state.invoices = [
    {
      id: 'inv-2526-pend',
      schoolId: SCHOOL_A,
      studentId: STU_ACTIVE,
      feeStructureId: FS_2526,
      academicYearId: YEAR_2526,
      feeName: 'Tuition 25-26',
      amount: 5000,
      dueDate: '2025-09-10',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-08-01'),
      updatedAt: new Date('2025-08-01')
    },
    {
      id: 'inv-2526-trans-null',
      schoolId: SCHOOL_A,
      studentId: STU_ACTIVE,
      feeStructureId: FS_TRANS_NULL,
      academicYearId: null, // Transport/admission style NULL invoice column; relies on feeStructure.academicYearId fallback!
      feeName: 'Bus Fee',
      amount: 2000,
      dueDate: '2025-10-10',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-09-01'),
      updatedAt: new Date('2025-09-01')
    },
    {
      id: 'inv-2627-curr',
      schoolId: SCHOOL_A,
      studentId: STU_ACTIVE,
      feeStructureId: FS_2627,
      academicYearId: YEAR_2627,
      feeName: 'Tuition 26-27',
      amount: 6000,
      dueDate: '2026-09-10',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2026-08-01'),
      updatedAt: new Date('2026-08-01')
    },
    {
      id: 'inv-2526-cf',
      schoolId: SCHOOL_A,
      studentId: STU_ACTIVE,
      feeStructureId: FS_2526,
      academicYearId: YEAR_2526,
      feeName: 'Library 25-26',
      amount: 1000,
      dueDate: '2025-07-10',
      status: 'CarriedForward',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-07-01'),
      updatedAt: new Date('2025-07-01')
    },
    {
      id: 'inv-2526-wo',
      schoolId: SCHOOL_A,
      studentId: STU_ACTIVE,
      feeStructureId: FS_2526,
      academicYearId: YEAR_2526,
      feeName: 'Lab 25-26',
      amount: 500,
      dueDate: '2025-07-15',
      status: 'WrittenOff',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-07-01'),
      updatedAt: new Date('2025-07-01')
    },
    {
      id: 'inv-left-2526',
      schoolId: SCHOOL_A,
      studentId: STU_LEFT,
      feeStructureId: FS_2526,
      academicYearId: YEAR_2526,
      feeName: 'Tuition 25-26',
      amount: 5000,
      dueDate: '2025-09-10',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-08-01'),
      updatedAt: new Date('2025-08-01')
    },
    {
      id: 'inv-2728-upcoming',
      schoolId: SCHOOL_A,
      studentId: STU_ACTIVE,
      feeStructureId: FS_2728,
      academicYearId: YEAR_2728,
      feeName: 'Tuition 27-28',
      amount: 7000,
      dueDate: '2027-09-10',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2027-08-01'),
      updatedAt: new Date('2027-08-01')
    }
  ];
  state.concessions = [
    { id: 'c1', schoolId: SCHOOL_A, invoiceId: 'inv-left-2526', studentId: STU_LEFT, status: 'Active', amount: 1000, valueType: 'RUPEES', value: 1000 }
  ];
  state.enrollments = [
    {
      schoolId: SCHOOL_A,
      studentId: STU_LEFT,
      academicYearId: YEAR_2526,
      status: 'TRANSFERRED',
      isDraft: false,
      class: { id: 'c0', name: 'Grade 4' },
      section: { id: 's0', name: 'B' },
      academicYear: state.years[0]
    }
  ];
  state.parentLinks = [];
  state.auditLogs = [];
}

function hydrateInvoice(inv) {
  const fs = state.feeStructures.find((f) => f.id === inv.feeStructureId) || null;
  const yr = state.years.find((y) => y.id === inv.academicYearId) || null;
  const st = state.students.find((s) => s.id === inv.studentId) || null;
  const concs = state.concessions.filter((c) => c.invoiceId === inv.id && c.status === 'Active');
  return {
    ...inv,
    academicYear: yr,
    feeStructure: fs ? { ...fs, academicYear: state.years.find((y) => y.id === fs.academicYearId) || null } : null,
    student: st,
    collectionPeriod: null,
    concessions: concs
  };
}

function matchesWhere(inv, where = {}) {
  const h = hydrateInvoice(inv);
  for (const [k, v] of Object.entries(where)) {
    if (k === 'AND') {
      if (!v.every((sub) => matchesWhere(inv, sub))) return false;
    } else if (k === 'OR') {
      if (!v.some((sub) => matchesWhere(inv, sub))) return false;
    } else if (k === 'feeStructure') {
      const fs = h.feeStructure || {};
      if (!Object.entries(v).every(([fk, fv]) => {
        if (fv && typeof fv === 'object' && fv.in) return fv.in.includes(fs[fk]);
        return fs[fk] === fv;
      })) return false;
    } else if (v && typeof v === 'object') {
      if ('in' in v && !v.in.includes(h[k])) return false;
      if ('not' in v && (h[k] ?? null) === v.not) return false;
      if ('lt' in v && !(h[k] < v.lt)) return false;
      if ('gte' in v && !(h[k] >= v.gte)) return false;
      if ('path' in v && 'equals' in v) {
        let cur = h[k];
        for (const key of v.path) {
          cur = cur && typeof cur === 'object' ? cur[key] : undefined;
        }
        if (cur !== v.equals) return false;
      }
    } else if (h[k] !== v) {
      return false;
    }
  }
  return true;
}

Object.assign(mockPrisma, {
  parentStudentLink: {
    findMany: vi.fn(async ({ where }) =>
      state.parentLinks.filter((l) => l.schoolId === where.schoolId && l.parentProfileId === where.parentProfileId)
    )
  },
  parentProfile: {
    findFirst: vi.fn(async ({ where }) =>
      state.parentLinks.some((l) => l.schoolId === where.schoolId && l.userId === where.userId)
        ? { id: 'pp-1', user: { isActive: true } }
        : null
    )
  },
  school: {
    findFirst: vi.fn(async () => ({ name: 'Greenwood School', address: 'Chennai', phone: '9999999999', timezone: 'Asia/Kolkata' }))
  },
  academicYear: {
    findMany: vi.fn(async ({ where }) => state.years.filter((y) => y.schoolId === where.schoolId)),
    findFirst: vi.fn(async ({ where }) =>
      state.years.find((y) => y.schoolId === where.schoolId && (where.id ? y.id === where.id : y.isCurrent === where.isCurrent)) || null
    )
  },
  feeStructure: {
    findFirst: vi.fn(async ({ where }) => state.feeStructures.find((f) => f.schoolId === where.schoolId && f.id === where.id) || null)
  },
  student: {
    findFirst: vi.fn(async ({ where }) => state.students.find((s) => s.schoolId === where.schoolId && s.id === where.id) || null),
    count: vi.fn(async ({ where }) => {
      return mockPrisma.student.findMany({ where }).then((r) => r.length);
    }),
    findMany: vi.fn(async ({ where }) => {
      return state.students
        .filter((s) => {
          const conds = where.AND || [where];
          return conds.every((c) => {
            if (c.schoolId && s.schoolId !== c.schoolId) return false;
            if (c.status && s.status !== c.status) return false;
            if (c.invoices?.some) {
              return state.invoices.some((i) => i.studentId === s.id && matchesWhere(i, c.invoices.some));
            }
            if (c.OR) {
              return c.OR.some((o) => {
                const term = (o.firstName?.contains || o.lastName?.contains || o.admissionNumber?.contains || '').toLowerCase();
                return s.firstName.toLowerCase().includes(term) || s.admissionNumber.toLowerCase().includes(term);
              });
            }
            return true;
          });
        })
        .map((s) => ({
          ...s,
          academicYearEnrollments: state.enrollments.filter((e) => e.studentId === s.id),
          invoices: state.invoices.filter((i) => i.studentId === s.id && i.status === 'Pending' && matchesWhere(i, where.AND?.find((x) => x.invoices?.some)?.invoices.some || {})).map(hydrateInvoice)
        }));
    })
  },
  invoice: {
    count: vi.fn(async ({ where }) => state.invoices.filter((i) => matchesWhere(i, where)).length),
    findMany: vi.fn(async ({ where }) => state.invoices.filter((i) => matchesWhere(i, where)).map(hydrateInvoice)),
    findFirst: vi.fn(async ({ where }) => {
      const found = state.invoices.find((i) => i.schoolId === where.schoolId && i.id === where.id);
      return found ? hydrateInvoice(found) : null;
    }),
    update: vi.fn(async ({ where, data }) => {
      const idx = state.invoices.findIndex((i) => i.id === where.schoolId_id.id && i.schoolId === where.schoolId_id.schoolId);
      state.invoices[idx] = { ...state.invoices[idx], ...data };
      return hydrateInvoice(state.invoices[idx]);
    })
  },
  feeConcession: {
    aggregate: vi.fn(async ({ where }) => {
      const sum = state.concessions
        .filter((c) => c.schoolId === where.schoolId && c.invoiceId === where.invoiceId && c.status === 'Active')
        .reduce((s, c) => s + Number(c.amount), 0);
      return { _sum: { amount: sum } };
    })
  },
  $queryRaw: vi.fn(async (strings, ...vals) => {
    const sql = strings.join('?');
    if (sql.includes('FOR UPDATE')) {
      const [schoolId, id] = vals;
      const found = state.invoices.find((i) => i.schoolId === schoolId && i.id === id);
      return found ? [found] : [];
    }
    if (sql.includes('WITH given AS')) {
      const schoolId = vals[0];
      const studentId = vals[1];
      const list = state.invoices.filter((i) => i.schoolId === schoolId && i.studentId === studentId && i.status !== 'Cancelled');
      const sumNet = (fn) =>
        list
          .filter(fn)
          .reduce((s, i) => {
            const conc = state.concessions.filter((c) => c.invoiceId === i.id && c.status === 'Active').reduce((a, b) => a + b.amount, 0);
            return s + Math.max(i.amount - conc, 0);
          }, 0);
      return [{
        totalInvoiced: String(list.filter((i) => i.status !== 'CarriedForward' && i.status !== 'WrittenOff').reduce((s, i) => s + i.amount, 0)),
        concessionAmount: '0',
        paidAmount: String(sumNet((i) => i.status === 'Paid')),
        outstandingAmount: String(sumNet((i) => i.status === 'Pending')),
        overdueAmount: String(sumNet((i) => i.status === 'Pending')),
        overdueCount: list.filter((i) => i.status === 'Pending').length,
        unpaidCount: list.filter((i) => i.status === 'Pending').length,
        previousDuesAmount: '0',
        previousDuesCount: 0,
        carriedForwardAmount: String(sumNet((i) => i.status === 'CarriedForward')),
        writtenOffAmount: String(sumNet((i) => i.status === 'WrittenOff'))
      }];
    }
    return [];
  }),
  $transaction: vi.fn(async (cb) => cb(mockPrisma))
});

vi.mock('../../database/prisma.client.js', () => ({ prisma: mockPrisma }));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn(async (entry) => {
    state.auditLogs.push(entry);
    return entry;
  })
}));
vi.mock('../fee-reports/fee-report.service.js', () => ({ getStudentLedger: vi.fn() }));

import {
  invoiceYearWhere,
  resolveEffectiveInvoiceYear,
  earlierYearsWhere,
  classifyAcademicYear
} from './invoice-year.helper.js';
import * as invoiceService from './invoice.service.js';

describe('Phase 1 — Academic-Year-wise Fee Collection', () => {
  beforeEach(() => {
    resetState();
    vi.clearAllMocks();
  });

  it('effective-year helper uses Invoice.academicYearId first, else FeeStructure.academicYearId, and never treats unresolved as all years', () => {
    const byId = new Map(state.years.map((y) => [y.id, y]));
    const currentYear = state.years[1];
    const meta = { byId, currentYear };

    const fromInvoice = resolveEffectiveInvoiceYear({ academicYearId: YEAR_2526, feeStructure: { academicYearId: YEAR_2627 } }, meta, currentYear);
    expect(fromInvoice.academicYearId).toBe(YEAR_2526);
    expect(fromInvoice.yearResolution).toBe('EXPLICIT');

    const fromStructure = resolveEffectiveInvoiceYear({ academicYearId: null, feeStructure: { academicYearId: YEAR_2526 }, status: 'Pending' }, meta, currentYear);
    expect(fromStructure.academicYearId).toBe(YEAR_2526);
    expect(fromStructure.yearResolution).toBe('STRUCTURE');
    expect(fromStructure.isPreviousDue).toBe(true);

    const unresolved = resolveEffectiveInvoiceYear({ academicYearId: null, feeStructure: { academicYearId: null } }, meta, currentYear);
    expect(unresolved.academicYearId).toBe(YEAR_2627);
    expect(unresolved.yearResolution).toBe('UNRESOLVED_CURRENT');

    const nonCurrentFilter = invoiceYearWhere(state.years[0]);
    expect(JSON.stringify(nonCurrentFilter)).not.toContain('"academicYearId":null,"feeStructure":{"academicYearId":null}');
    expect(invoiceYearWhere(currentYear).OR.length).toBe(3);
    expect(earlierYearsWhere([])).toEqual({ id: '00000000-0000-0000-0000-000000000000' });
  });

  it('current year student invoices include previous dues labelled by year + Transport NULL-invoice-year fallback, and CarriedForward has 0 balance', async () => {
    const res = await invoiceService.getStudentInvoices(
      SCHOOL_A,
      STU_ACTIVE,
      {},
      { systemRole: 'SCHOOL_ADMIN' },
      { yearScope: state.years[1], scopingEnabled: true }
    );

    const byId = Object.fromEntries(res.invoices.map((i) => [i.id, i]));
    expect(byId['inv-2627-curr'].isPreviousDue).toBe(false);
    expect(byId['inv-2526-pend'].isPreviousDue).toBe(true);
    expect(byId['inv-2526-pend'].academicYearName).toBe('2025-2026');
    // Transport invoice with NULL Invoice.academicYearId resolved cleanly via FeeStructure fallback
    expect(byId['inv-2526-trans-null'].academicYearId).toBe(YEAR_2526);
    expect(byId['inv-2526-trans-null'].isPreviousDue).toBe(true);
    // CarriedForward & WrittenOff from 2025-2026 are NOT pulled into 2026-2027 arrears
    expect(byId['inv-2526-cf']).toBeUndefined();
    expect(byId['inv-2526-wo']).toBeUndefined();
    // Upcoming year invoice never leaks into current year view
    expect(byId['inv-2728-upcoming']).toBeUndefined();

    // Viewing past year 2025-2026 shows CarriedForward & WrittenOff with zero balance and never overdue
    const pastRes = await invoiceService.getStudentInvoices(
      SCHOOL_A,
      STU_ACTIVE,
      {},
      { systemRole: 'SCHOOL_ADMIN' },
      { yearScope: state.years[0], scopingEnabled: true, rawHeader: YEAR_2526 }
    );
    const pastById = Object.fromEntries(pastRes.invoices.map((i) => [i.id, i]));
    expect(pastRes.meta.isPastReadOnly).toBe(true);
    expect(pastById['inv-2526-cf'].balance).toBe(0);
    expect(pastById['inv-2526-cf'].isOverdue).toBe(false);
    expect(pastById['inv-2526-wo'].balance).toBe(0);
    expect(pastById['inv-2526-wo'].isOverdue).toBe(false);
  });

  it('upcoming year view returns read-only state and rejects payInvoice with clear error', async () => {
    const view = await invoiceService.getStudentInvoices(
      SCHOOL_A,
      STU_ACTIVE,
      {},
      { systemRole: 'SCHOOL_ADMIN' },
      { yearScope: state.years[2], scopingEnabled: true, rawHeader: YEAR_2728 }
    );
    expect(view.meta.isUpcomingReadOnly).toBe(true);

    await expect(
      invoiceService.payInvoice(SCHOOL_A, 'inv-2728-upcoming', { paymentMode: 'Cash' }, { id: 'u1', email: 'admin@test' })
    ).rejects.toThrow(/generated after this year becomes current/i);
  });

  it('arrears payment settles the same Pending closed-year invoice, keeps original year & structure, creates no new invoice, and writes audited RECORD_PAYMENT', async () => {
    const beforeCount = state.invoices.length;
    const paid = await invoiceService.payInvoice(
      SCHOOL_A,
      'inv-2526-pend',
      { paymentMode: 'Cash', amount: 5000 },
      { id: 'u1', email: 'clerk@school.test', systemRole: 'SCHOOL_ADMIN' },
      { yearScope: state.years[1], scopingEnabled: true }
    );

    expect(state.invoices.length).toBe(beforeCount);
    expect(paid.status).toBe('Paid');
    expect(paid.academicYearId).toBe(YEAR_2526);
    expect(paid.academicYearName).toBe('2025-2026');
    expect(paid.feeStructureId).toBe(FS_2526);
    expect(paid.dueDate).toBe('2025-09-10');
    expect(state.auditLogs.at(-1).actionPerformed).toBe('RECORD_PAYMENT');
    expect(state.auditLogs.at(-1).modifiedFields.isArrearsPayment).toBe(true);
    expect(state.auditLogs.at(-1).modifiedFields.academicYearLabel).toBe('2025-2026');

    // Other writes (cancelInvoice) to closed year are rejected
    await expect(
      invoiceService.cancelInvoice(SCHOOL_A, 'inv-2526-trans-null', { reason: 'test' }, { id: 'u1' })
    ).rejects.toThrow(/closed/i);

    // CarriedForward and WrittenOff cannot be paid
    await expect(
      invoiceService.payInvoice(SCHOOL_A, 'inv-2526-cf', { paymentMode: 'Cash' }, { id: 'u1' })
    ).rejects.toThrow(/carried forward/i);
    await expect(
      invoiceService.payInvoice(SCHOOL_A, 'inv-2526-wo', { paymentMode: 'Cash' }, { id: 'u1' })
    ).rejects.toThrow(/written off/i);
  });

  it('previous-dues student search finds Transferred/left students with net dues and blocks parents', async () => {
    const res = await invoiceService.getPreviousDuesStudents(
      SCHOOL_A,
      {},
      { systemRole: 'SCHOOL_ADMIN' },
      { yearScope: state.years[1], scopingEnabled: true }
    );
    const left = res.students.find((s) => s.id === STU_LEFT);
    expect(left).toBeDefined();
    expect(left.status).toBe('Transferred');
    expect(left.previousDuesAmount).toBe(4000); // 5000 - 1000 concession
    expect(left.previousDueYears).toEqual(['2025-2026']);
    expect(left.lastEnrollment.className).toBe('Grade 4');

    await expect(
      invoiceService.getPreviousDuesStudents(SCHOOL_A, {}, { systemRole: 'PARENT', id: 'p1' })
    ).rejects.toThrow(/Only institutional staff/i);
  });

  it('Phase 2: getStudentFeeLedger groups by academic year, keeps CarriedForward & WrittenOff visible with 0 balance, computes Previous balance and Grand total outstanding', async () => {
    const ledger = await invoiceService.getStudentFeeLedger(
      SCHOOL_A,
      STU_ACTIVE,
      { asOn: '2026-12-15' },
      { systemRole: 'SCHOOL_ADMIN' },
      { yearScope: state.years[1], scopingEnabled: true }
    );

    expect(ledger.yearGroups.length).toBe(3); // 2025-2026, 2026-2027, 2027-2028 in mock state
    const yr25 = ledger.yearGroups.find((g) => g.academicYearId === YEAR_2526);
    const yr26 = ledger.yearGroups.find((g) => g.academicYearId === YEAR_2627);
    expect(yr25).toBeDefined();
    expect(yr25.isEarlier).toBe(true);
    // Pending 25-26: 5000 + 2000 = 7000; CarriedForward = 1000; WrittenOff = 500
    expect(yr25.subtotals.balance).toBe(7000);
    expect(yr25.subtotals.carriedForward).toBe(1000);
    expect(yr25.subtotals.writtenOff).toBe(500);
    expect(yr25.dues.some((d) => d.status === 'CarriedForward')).toBe(true);
    expect(yr25.dues.some((d) => d.status === 'WrittenOff')).toBe(true);

    expect(yr26.subtotals.balance).toBe(6000);
    expect(ledger.totals.previousBalance).toBe(7000);
    expect(ledger.totals.grandTotalOutstanding).toBe(20000); // 7000 (25-26) + 6000 (26-27) + 7000 (27-28 if exists)
    expect(ledger.totals.balance).toBe(ledger.totals.grandTotalOutstanding);
  });

  it('Phase 4: parent invoices return previous dues labelled by year, preserve all legacy fields, and strictly scope to linked children', async () => {
    state.parentLinks = [
      { id: 'pl-1', schoolId: SCHOOL_A, parentProfileId: 'pp-1', userId: 'parent-user-1', studentId: STU_ACTIVE }
    ];
    const parentActor = { userId: 'parent-user-1', systemRole: 'PARENT' };

    const res = await invoiceService.getStudentInvoices(
      SCHOOL_A,
      STU_ACTIVE,
      {},
      parentActor,
      { yearScope: state.years[1], scopingEnabled: true }
    );

    const inv = res.invoices[0];
    // Backward-compatible existing keys remain present
    for (const k of ['id', 'schoolId', 'studentId', 'feeStructureId', 'feeName', 'feeCategory', 'amount', 'concessionAmount', 'netAmount', 'balance', 'paidAmount', 'lateFee', 'concessions', 'dueDate', 'status', 'isOverdue', 'student', 'feeStructure']) {
      expect(k in inv).toBe(true);
    }
    const prevInv = res.invoices.find((i) => i.isPreviousDue);
    expect(prevInv).toBeDefined();
    expect(prevInv.academicYearName).toBe('2025-2026');

    // Other student blocked cleanly
    await expect(
      invoiceService.getStudentInvoices(SCHOOL_A, STU_LEFT, {}, parentActor, { yearScope: state.years[1], scopingEnabled: true })
    ).rejects.toThrow(/Student/i);
  });

  it('carried invoice in an upcoming year (including ACTIVE upcoming) is payable, is an Opening balance only in the later year, and a normal fee in the year it came from', async () => {
    // Simulate 2027-2028 having status='ACTIVE' in DB while 2026-2027 is current
    state.years[2].status = 'ACTIVE';
    expect(classifyAcademicYear(state.years[2], state.years[1])).toBe('UPCOMING');

    const STU_CF_ONLY = 'aaaaaaaa-0000-0000-0000-000000000003';
    state.students.push({
      id: STU_CF_ONLY,
      schoolId: SCHOOL_A,
      admissionNumber: 'ADM003',
      firstName: 'Kavya',
      lastName: 'N',
      status: 'Active',
      classId: 'c1',
      sectionId: 's1',
      class: { id: 'c1', name: 'Grade 5' },
      section: { id: 's1', name: 'A' },
      customData: {}
    });
    state.invoices.push({
      id: 'inv-2728-carried',
      schoolId: SCHOOL_A,
      studentId: STU_CF_ONLY,
      feeStructureId: FS_2728,
      academicYearId: YEAR_2728,
      carriedFromInvoiceId: 'inv-orig-2627',
      carryForwardBatchId: 'batch-1',
      feeName: 'Previous Dues - 2026-2027 - Tuition 26-27',
      amount: 12000,
      dueDate: '2027-07-01',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: {
        source: 'CARRY_FORWARD',
        carriedFromYearId: YEAR_2627,
        carriedFromYearLabel: '2026-2027',
        originalFeeName: 'Tuition 26-27'
      },
      createdAt: new Date('2026-12-16'),
      updatedAt: new Date('2026-12-16')
    });

    const search = (scope) => invoiceService.getPreviousDuesStudents(
      SCHOOL_A,
      { search: 'Kavya', academicYearId: scope.id },
      { systemRole: 'SCHOOL_ADMIN' },
      { yearScope: scope, scopingEnabled: true }
    );

    // 1. In the year the fee came from it is not a previous due; in the later year it is
    expect((await search(state.years[1])).students.find((s) => s.id === STU_CF_ONLY)).toBeUndefined();
    const foundStudent = (await search(state.years[2])).students.find((s) => s.id === STU_CF_ONLY);
    expect(foundStudent.previousDuesAmount).toBe(12000);
    expect(foundStudent.previousDueYears).toContain('2026-2027 (Opening Balance)');

    // 2. The carried invoice stays collectible in both views, labelled according to the viewed year
    for (const [scope, isPrevious, feeName] of [
      [state.years[1], false, 'Tuition 26-27'],
      [state.years[2], true, 'Previous Dues - 2026-2027 - Tuition 26-27']
    ]) {
      const list = await invoiceService.getStudentInvoices(
        SCHOOL_A,
        STU_CF_ONLY,
        {},
        { systemRole: 'SCHOOL_ADMIN' },
        { yearScope: scope, scopingEnabled: true, rawHeader: scope.id }
      );
      const item = list.invoices.find((i) => i.id === 'inv-2728-carried');
      expect(item.isCarryForward).toBe(true);
      expect(item.isPreviousDue).toBe(isPrevious);
      expect(item.isPreviousYearFee).toBe(isPrevious);
      expect(item.feeName).toBe(feeName);
      expect(item.carriedFromYearLabel).toBe('2026-2027');
    }

    // 3. Parent child-scoped view also returns carried invoice for linked child
    state.parentLinks = [
      { id: 'pl-cf', schoolId: SCHOOL_A, parentProfileId: 'pp-1', userId: 'parent-user-cf', studentId: STU_CF_ONLY }
    ];
    const parentList = await invoiceService.getStudentInvoices(
      SCHOOL_A,
      STU_CF_ONLY,
      {},
      { userId: 'parent-user-cf', systemRole: 'PARENT' },
      { yearScope: state.years[1], scopingEnabled: true }
    );
    expect(parentList.invoices.some((i) => i.id === 'inv-2728-carried')).toBe(true);

    // 4. Ordinary upcoming invoice still CANNOT be paid, even when status='ACTIVE' and startDate > current
    await expect(
      invoiceService.payInvoice(
        SCHOOL_A,
        'inv-2728-upcoming',
        { paymentMode: 'Cash', amount: 7000 },
        { id: 'u1', email: 'admin@test', systemRole: 'SCHOOL_ADMIN' },
        { yearScope: state.years[2], scopingEnabled: true, rawHeader: YEAR_2728 }
      )
    ).rejects.toThrow(/generated after this year becomes current/i);

    // 5. Carried invoice CAN be paid even while 2027-2028 (upcoming) is selected: settles same invoice, keeps YEAR_2728, creates no new invoice
    const beforeCount = state.invoices.length;
    const paidCF = await invoiceService.payInvoice(
      SCHOOL_A,
      'inv-2728-carried',
      { paymentMode: 'Cash', amount: 12000 },
      { id: 'u1', email: 'clerk@test', systemRole: 'SCHOOL_ADMIN' },
      { yearScope: state.years[2], scopingEnabled: true, rawHeader: YEAR_2728 }
    );
    expect(state.invoices.length).toBe(beforeCount);
    expect(paidCF.status).toBe('Paid');
    expect(paidCF.academicYearId).toBe(YEAR_2728);
    expect(paidCF.dueDate).toBe('2027-07-01');
    expect(state.auditLogs.at(-1).actionPerformed).toBe('RECORD_PAYMENT');
    expect(state.auditLogs.at(-1).modifiedFields.isCarryForward).toBe(true);
  });
});
