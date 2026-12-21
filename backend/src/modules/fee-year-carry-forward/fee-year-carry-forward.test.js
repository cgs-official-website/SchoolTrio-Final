import { describe, it, expect, vi, beforeEach } from 'vitest';

const SCHOOL_A = '11111111-1111-1111-1111-111111111111';
const SCHOOL_B = '99999999-9999-9999-9999-999999999999';
const YEAR_2526 = '20250000-0000-0000-0000-000000000001';
const YEAR_2627 = '20260000-0000-0000-0000-000000000002';
const STU_1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const STU_2 = 'aaaaaaaa-0000-0000-0000-000000000002';
const CAT_TUITION = 'cccccccc-0000-0000-0000-000000000001';
const FS_2526 = 'bbbbbbbb-0000-0000-0000-000000000001';

const { state, mockPrisma } = vi.hoisted(() => ({
  state: {
    years: [],
    categories: [],
    feeStructures: [],
    invoices: [],
    concessions: [],
    enrollments: [],
    students: [],
    batches: [],
    writeOffs: [],
    auditLogs: []
  },
  mockPrisma: {}
}));

let seq = 1;
const uid = (prefix) => `${prefix}-0000-0000-0000-${String(seq++).padStart(12, '0')}`;

function resetState() {
  seq = 1;
  state.years = [
    { id: YEAR_2526, schoolId: SCHOOL_A, label: '2025-2026', startDate: '2025-06-01', endDate: '2026-04-30', status: 'ACTIVE', isCurrent: false },
    { id: YEAR_2627, schoolId: SCHOOL_A, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', status: 'ACTIVE', isCurrent: true }
  ];
  state.categories = [
    { id: CAT_TUITION, schoolId: SCHOOL_A, name: 'Tuition Fee', categoryType: 'Normal', paymentOrder: 1 }
  ];
  state.feeStructures = [
    { id: FS_2526, schoolId: SCHOOL_A, academicYearId: YEAR_2526, feeCategoryId: CAT_TUITION, name: 'Tuition 25-26', amount: 5000, dueDate: '2025-09-10', targetType: 'CLASS', targetIds: [], customData: null }
  ];
  state.students = [
    { id: STU_1, schoolId: SCHOOL_A, admissionNumber: 'A001', firstName: 'Riya', lastName: 'S', status: 'Active', class: { id: 'c1', name: 'V' }, section: { id: 's1', name: 'A' } },
    { id: STU_2, schoolId: SCHOOL_A, admissionNumber: 'A002', firstName: 'Karan', lastName: 'M', status: 'Transferred', class: { id: 'c0', name: 'IV' }, section: { id: 's0', name: 'B' } }
  ];
  state.enrollments = [
    { schoolId: SCHOOL_A, academicYearId: YEAR_2627, studentId: STU_1, isDraft: false, status: 'PROMOTED', class: { name: 'V' }, section: { name: 'A' } }
  ];
  state.invoices = [
    { id: '10000000-0000-0000-0000-000000000001', schoolId: SCHOOL_A, studentId: STU_1, feeStructureId: FS_2526, academicYearId: YEAR_2526, carriedFromInvoiceId: null, carryForwardBatchId: null, feeName: 'Term I', amount: 5000, dueDate: '2025-09-10', status: 'Paid', paidAt: new Date(), customData: null },
    { id: '10000000-0000-0000-0000-000000000002', schoolId: SCHOOL_A, studentId: STU_1, feeStructureId: FS_2526, academicYearId: YEAR_2526, carriedFromInvoiceId: null, carryForwardBatchId: null, feeName: 'Term II', amount: 5000, dueDate: '2025-12-10', status: 'Pending', paidAt: null, customData: null },
    { id: '10000000-0000-0000-0000-000000000003', schoolId: SCHOOL_A, studentId: STU_2, feeStructureId: FS_2526, academicYearId: YEAR_2526, carriedFromInvoiceId: null, carryForwardBatchId: null, feeName: 'Term II', amount: 4000, dueDate: '2025-12-10', status: 'Pending', paidAt: null, customData: null }
  ];
  state.concessions = [
    { id: 'conc-1', schoolId: SCHOOL_A, invoiceId: '10000000-0000-0000-0000-000000000002', studentId: STU_1, amount: 1000, status: 'Active' }
  ];
  state.batches = [];
  state.writeOffs = [];
  state.auditLogs = [];
}

function hydrateInv(inv) {
  const fs = state.feeStructures.find((f) => f.id === inv.feeStructureId) || null;
  const cat = fs ? state.categories.find((c) => c.id === fs.feeCategoryId) || null : null;
  const st = state.students.find((s) => s.id === inv.studentId) || null;
  const yr = state.years.find((y) => y.id === inv.academicYearId) || null;
  const origRaw = inv.carriedFromInvoiceId ? state.invoices.find((x) => x.id === inv.carriedFromInvoiceId) || null : null;
  const origFs = origRaw ? state.feeStructures.find((f) => f.id === origRaw.feeStructureId) || null : null;
  const origCat = origFs ? state.categories.find((c) => c.id === origFs.feeCategoryId) || null : null;
  const origYr = origRaw ? state.years.find((y) => y.id === origRaw.academicYearId) || null : null;
  return {
    ...inv,
    academicYear: yr,
    student: st
      ? {
          ...st,
          academicYearEnrollments: state.enrollments.filter((e) => e.schoolId === st.schoolId && e.studentId === st.id)
        }
      : null,
    feeStructure: fs
      ? { ...fs, feeCategory: cat, academicYear: state.years.find((y) => y.id === fs.academicYearId) || null }
      : null,
    carriedFromInvoice: origRaw
      ? {
          ...origRaw,
          academicYear: origYr,
          feeStructure: origFs
            ? { ...origFs, feeCategory: origCat, academicYear: state.years.find((y) => y.id === origFs.academicYearId) || null }
            : null,
          concessions: state.concessions.filter((c) => c.invoiceId === origRaw.id && c.status === 'Active')
        }
      : null,
    carriedToInvoices: state.invoices.filter((x) => x.carriedFromInvoiceId === inv.id),
    concessions: state.concessions.filter((c) => c.invoiceId === inv.id && c.status === 'Active')
  };
}

function matchInv(inv, where = {}) {
  const h = hydrateInv(inv);
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR') {
      if (!v.some((sub) => matchInv(inv, sub))) return false;
    } else if (k === 'feeStructure') {
      if (!Object.entries(v).every(([fk, fv]) => h.feeStructure?.[fk] === fv)) return false;
    } else if (v && typeof v === 'object') {
      if ('in' in v && !v.in.includes(h[k])) return false;
      if ('not' in v && h[k] === v.not) return false;
    } else if (h[k] !== v) return false;
  }
  return true;
}

Object.assign(mockPrisma, {
  academicYear: {
    findMany: vi.fn(async ({ where }) => state.years.filter((y) => y.schoolId === where.schoolId)),
    findFirst: vi.fn(async ({ where }) => state.years.find((y) => y.schoolId === where.schoolId && y.id === where.id) || null)
  },
  feeCategory: {
    findFirst: vi.fn(async ({ where }) => state.categories.find((c) => c.schoolId === where.schoolId && c.name === where.name) || null),
    create: vi.fn(async ({ data }) => {
      const row = { id: uid('feecat00'), ...data };
      state.categories.push(row);
      return row;
    }),
    update: vi.fn(async ({ where, data }) => {
      const idx = state.categories.findIndex((c) => c.id === where.schoolId_id.id);
      state.categories[idx] = { ...state.categories[idx], ...data };
      return state.categories[idx];
    })
  },
  feeStructure: {
    findFirst: vi.fn(async ({ where }) =>
      state.feeStructures.find((f) => Object.entries(where).every(([k, v]) => {
        if (v && typeof v === 'object' && 'has' in v) return Array.isArray(f[k]) && f[k].includes(v.has);
        return f[k] === v;
      })) || null
    ),
    create: vi.fn(async ({ data }) => {
      const row = { id: uid('feestr00'), ...data };
      state.feeStructures.push(row);
      return row;
    })
  },
  studentAcademicYearEnrollment: {
    findMany: vi.fn(async ({ where }) =>
      state.enrollments.filter((e) => e.schoolId === where.schoolId && e.academicYearId === where.academicYearId && where.studentId.in.includes(e.studentId))
    )
  },
  feeConcession: {
    count: vi.fn(async ({ where }) =>
      state.concessions.filter((c) => c.schoolId === where.schoolId && c.status === where.status && where.invoiceId.in.includes(c.invoiceId)).length
    ),
    findMany: vi.fn(async ({ where }) =>
      state.concessions.filter((c) => c.schoolId === where.schoolId && c.status === where.status && where.invoiceId.in.includes(c.invoiceId))
    )
  },
  invoice: {
    findMany: vi.fn(async ({ where }) => state.invoices.filter((i) => matchInv(i, where)).map(hydrateInv)),
    findFirst: vi.fn(async ({ where }) => state.invoices.find((i) => i.schoolId === where.schoolId && i.id === where.id) || null),
    create: vi.fn(async ({ data }) => {
      if (data.carriedFromInvoiceId && state.invoices.some((i) => i.schoolId === data.schoolId && i.carriedFromInvoiceId === data.carriedFromInvoiceId)) {
        throw new Error('Unique violation on carriedFromInvoiceId');
      }
      const row = { id: uid('inv00000'), createdAt: new Date(), updatedAt: new Date(), ...data };
      state.invoices.push(row);
      return row;
    }),
    update: vi.fn(async ({ where, data }) => {
      const idx = state.invoices.findIndex((i) => i.id === where.schoolId_id.id && i.schoolId === where.schoolId_id.schoolId);
      state.invoices[idx] = { ...state.invoices[idx], ...data };
      return state.invoices[idx];
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (let i = 0; i < state.invoices.length; i++) {
        if (matchInv(state.invoices[i], where)) {
          state.invoices[i] = { ...state.invoices[i], ...data };
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async ({ where }) => {
      const before = state.invoices.length;
      state.invoices = state.invoices.filter((i) => !(i.schoolId === where.schoolId && where.id.in.includes(i.id)));
      return { count: before - state.invoices.length };
    })
  },
  feeYearCarryForward: {
    create: vi.fn(async ({ data }) => {
      const row = { id: uid('batch000'), createdAt: new Date(), updatedAt: new Date(), ...data };
      state.batches.push(row);
      return row;
    }),
    findFirst: vi.fn(async ({ where }) => {
      const b = state.batches.find((x) => x.schoolId === where.schoolId && x.id === where.id);
      if (!b) return null;
      return {
        ...b,
        fromYear: state.years.find((y) => y.id === b.fromYearId) || null,
        toYear: state.years.find((y) => y.id === b.toYearId) || null
      };
    }),
    update: vi.fn(async ({ where, data }) => {
      const idx = state.batches.findIndex((b) => b.id === where.schoolId_id.id && b.schoolId === where.schoolId_id.schoolId);
      state.batches[idx] = { ...state.batches[idx], ...data };
      return state.batches[idx];
    }),
    count: vi.fn(async ({ where }) => state.batches.filter((b) => b.schoolId === where.schoolId).length),
    findMany: vi.fn(async ({ where }) =>
      state.batches.filter((b) => b.schoolId === where.schoolId).map((b) => ({
        ...b,
        fromYear: state.years.find((y) => y.id === b.fromYearId),
        toYear: state.years.find((y) => y.id === b.toYearId)
      }))
    )
  },
  feeWriteOff: {
    create: vi.fn(async ({ data }) => {
      const row = { id: uid('writeoff'), createdAt: new Date(), updatedAt: new Date(), ...data };
      state.writeOffs.push(row);
      return row;
    }),
    findFirst: vi.fn(async ({ where }) => state.writeOffs.find((w) => w.schoolId === where.schoolId && w.id === where.id) || null),
    update: vi.fn(async ({ where, data }) => {
      const idx = state.writeOffs.findIndex((w) => w.id === where.schoolId_id.id && w.schoolId === where.schoolId_id.schoolId);
      state.writeOffs[idx] = { ...state.writeOffs[idx], ...data };
      return state.writeOffs[idx];
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      for (const w of state.writeOffs) {
        if (w.schoolId === where.schoolId && w.batchId === where.batchId && w.status === where.status) {
          Object.assign(w, data);
        }
      }
      return { count: 1 };
    }),
    findMany: vi.fn(async ({ where }) =>
      state.writeOffs
        .filter((w) => w.schoolId === where.schoolId && (!where.batchId || w.batchId === where.batchId))
        .map((w) => {
          const st = state.students.find((s) => s.id === w.studentId);
          const orig = state.invoices.find((i) => i.id === w.invoiceId);
          return {
            ...w,
            student: st
              ? {
                  ...st,
                  academicYearEnrollments: state.enrollments.filter((e) => e.schoolId === st.schoolId && e.studentId === st.id)
                }
              : null,
            invoice: orig ? hydrateInv(orig) : null,
            academicYear: state.years.find((y) => y.id === w.academicYearId)
          };
        })
    )
  },
  $queryRaw: vi.fn(async (_strings, schoolId, id) => {
    const found = state.invoices.find((i) => i.schoolId === schoolId && i.id === id);
    return found ? [found] : [];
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

import * as cfService from './fee-year-carry-forward.service.js';

describe('Phase 3 — Year-end Dues Carry Forward, Write-Off & Financial Reconciliation', () => {
  beforeEach(() => {
    resetState();
    vi.clearAllMocks();
  });

  const admin = { id: 'adm-1', email: 'admin@school.test', systemRole: 'SCHOOL_ADMIN' };

  it('preview nets concessions accurately, flags unenrolled target students, and enforces tenant isolation + parent block', async () => {
    const prev = await cfService.previewCarryForward(SCHOOL_A, { fromYearId: YEAR_2526, toYearId: YEAR_2627 }, admin);
    // Term II (Riya): 5000 - 1000 conc = 4000; Term II (Karan): 4000 -> total 8000
    expect(prev.summary.studentCount).toBe(2);
    expect(prev.summary.invoiceCount).toBe(2);
    expect(prev.summary.withoutToYearEnrollmentCount).toBe(1); // Karan is Transferred
    expect(prev.summary.totalNetBalance).toBe(8000);
    expect(prev.reconciliation.fromYear.balanced).toBe(true);
    expect(prev.reconciliation.fromYear.expected).toBe(13000); // 5000 Paid + 4000 Pending + 4000 Pending

    // Tenant B cannot see School A years
    await expect(cfService.previewCarryForward(SCHOOL_B, { fromYearId: YEAR_2526, toYearId: YEAR_2627 }, admin)).rejects.toThrow(/NotFound|AcademicYear/i);
    // Parents blocked
    await expect(cfService.previewCarryForward(SCHOOL_A, { fromYearId: YEAR_2526, toYearId: YEAR_2627 }, { systemRole: 'PARENT' })).rejects.toThrow(/cannot access/i);
  });

  it('apply creates Carry Forward + Write Off atomically, keeps reconciliation balanced, and double apply is idempotent', async () => {
    // Write off without reason fails
    await expect(
      cfService.applyCarryForward(
        SCHOOL_A,
        {
          fromYearId: YEAR_2526,
          toYearId: YEAR_2627,
          targetDueDate: '2026-07-01',
          items: [{ studentId: STU_2, action: 'WRITE_OFF', reason: '  ' }]
        },
        admin
      )
    ).rejects.toThrow(/reason is required/i);

    // Apply: STU_1 -> CARRY_FORWARD (4000 net), STU_2 -> WRITE_OFF (4000 net)
    const applied = await cfService.applyCarryForward(
      SCHOOL_A,
      {
        fromYearId: YEAR_2526,
        toYearId: YEAR_2627,
        targetDueDate: '2026-07-01',
        items: [
          { studentId: STU_1, action: 'CARRY_FORWARD' },
          { studentId: STU_2, action: 'WRITE_OFF', reason: 'Transferred with waiver' }
        ]
      },
      admin
    );

    expect(applied.alreadyApplied).toBe(false);
    expect(applied.carriedCount).toBe(1);
    expect(applied.carriedTotal).toBe(4000);
    expect(applied.writtenOffCount).toBe(1);
    expect(applied.writtenOffTotal).toBe(4000);

    // Old invoices updated properly
    expect(state.invoices.find((i) => i.id === '10000000-0000-0000-0000-000000000002').status).toBe('CarriedForward');
    expect(state.invoices.find((i) => i.id === '10000000-0000-0000-0000-000000000003').status).toBe('WrittenOff');
    expect(state.writeOffs).toHaveLength(1);
    expect(state.writeOffs[0].status).toBe('ACTIVE');

    // New opening-balance invoice in 2026-2027 carries reserved source marker + CARRY_FORWARD targetType
    const carriedNew = state.invoices.find((i) => i.carriedFromInvoiceId === '10000000-0000-0000-0000-000000000002');
    expect(carriedNew).toBeDefined();
    expect(carriedNew.amount).toBe(4000);
    expect(carriedNew.academicYearId).toBe(YEAR_2627);
    expect(carriedNew.status).toBe('Pending');
    expect(state.feeStructures.find((f) => f.id === carriedNew.feeStructureId).targetIds).toContain('00000000-0000-0000-0000-000000000000');
    expect(state.feeStructures.find((f) => f.id === carriedNew.feeStructureId).customData?.source).toBe('CARRY_FORWARD');

    // Reconciliation check: Expected = Collected (5000) + CarriedForward (4000) + Pending (0) + WrittenOff (4000) = 13000
    const reconFrom = await cfService.getYearReconciliation(SCHOOL_A, YEAR_2526, admin);
    expect(reconFrom.balanced).toBe(true);
    expect(reconFrom.expected).toBe(13000);
    expect(reconFrom.collected).toBe(5000);
    expect(reconFrom.carriedForward).toBe(4000);
    expect(reconFrom.pending).toBe(0);
    expect(reconFrom.writtenOff).toBe(4000);

    // Target year reconciliation keeps opening balance separated from 2026-2027 expected fee income
    const reconTo = await cfService.getYearReconciliation(SCHOOL_A, YEAR_2627, admin);
    expect(reconTo.balanced).toBe(true);
    expect(reconTo.expected).toBe(0);
    expect(reconTo.openingBalance.expected).toBe(4000);
    expect(reconTo.openingBalance.pending).toBe(4000);
    expect(reconTo.totalOutstanding).toBe(4000);

    // Double apply creates ZERO new invoices
    const doubleApplied = await cfService.applyCarryForward(
      SCHOOL_A,
      {
        fromYearId: YEAR_2526,
        toYearId: YEAR_2627,
        targetDueDate: '2026-07-01',
        items: [{ studentId: STU_1, action: 'CARRY_FORWARD' }]
      },
      admin
    );
    expect(doubleApplied.alreadyApplied).toBe(true);
    expect(state.invoices).toHaveLength(4);
  });

  it('batch reversal is blocked if new invoice is Paid or has Active concession, succeeds when untouched, and write-off reversal restores Pending', async () => {
    const applied = await cfService.applyCarryForward(
      SCHOOL_A,
      {
        fromYearId: YEAR_2526,
        toYearId: YEAR_2627,
        targetDueDate: '2026-07-01',
        items: [
          { studentId: STU_1, action: 'CARRY_FORWARD' },
          { studentId: STU_2, action: 'WRITE_OFF', reason: 'Test write off' }
        ]
      },
      admin
    );

    const carriedNew = state.invoices.find((i) => i.carriedFromInvoiceId === '10000000-0000-0000-0000-000000000002');
    // Simulate concession on carried invoice -> reversal blocked
    state.concessions.push({ id: 'c-new', schoolId: SCHOOL_A, invoiceId: carriedNew.id, studentId: STU_1, amount: 200, status: 'Active' });
    await expect(
      cfService.reverseCarryForwardBatch(SCHOOL_A, applied.batch.id, { reason: 'Undo attempt' }, admin)
    ).rejects.toThrow(/active concession/i);
    state.concessions.pop();

    // Reverse standalone write-off first
    const woRev = await cfService.reverseWriteOff(SCHOOL_A, state.writeOffs[0].id, { reason: 'Student returned' }, admin);
    expect(woRev.writeOff.status).toBe('REVERSED');
    expect(state.invoices.find((i) => i.id === '10000000-0000-0000-0000-000000000003').status).toBe('Pending');
    expect(woRev.reconciliation.balanced).toBe(true);

    // Reverse batch
    const rev = await cfService.reverseCarryForwardBatch(SCHOOL_A, applied.batch.id, { reason: 'Mistaken batch' }, admin);
    expect(rev.batch.status).toBe('REVERSED');
    expect(state.invoices.find((i) => i.id === '10000000-0000-0000-0000-000000000002').status).toBe('Pending');
    expect(state.invoices.find((i) => i.carriedFromInvoiceId === '10000000-0000-0000-0000-000000000002')).toBeUndefined();
    expect(rev.reconciliation.fromYear.balanced).toBe(true);
    expect(rev.reconciliation.fromYear.pending).toBe(8000);
  });

  it('rejects apply when fromYear is CLOSED or reconciliation is unbalanced', async () => {
    state.years[0].status = 'CLOSED';
    await expect(
      cfService.applyCarryForward(
        SCHOOL_A,
        {
          fromYearId: YEAR_2526,
          toYearId: YEAR_2627,
          targetDueDate: '2026-07-01',
          items: [{ studentId: STU_1, action: 'CARRY_FORWARD' }]
        },
        admin
      )
    ).rejects.toThrow(/CLOSED/i);

    // Unbalanced pre-check (unexpected invalid invoice status)
    state.years[0].status = 'ACTIVE';
    state.invoices.push({
      id: 'bad-inv',
      schoolId: SCHOOL_A,
      studentId: STU_1,
      feeStructureId: FS_2526,
      academicYearId: YEAR_2526,
      carriedFromInvoiceId: null,
      feeName: 'Corrupt',
      amount: 999,
      dueDate: '2025-09-10',
      status: 'CorruptStatus',
      customData: null
    });
    const badRecon = await cfService.getYearReconciliation(SCHOOL_A, YEAR_2526, admin);
    expect(badRecon.balanced).toBe(false);
    await expect(
      cfService.applyCarryForward(
        SCHOOL_A,
        {
          fromYearId: YEAR_2526,
          toYearId: YEAR_2627,
          targetDueDate: '2026-07-01',
          items: [{ studentId: STU_1, action: 'CARRY_FORWARD' }]
        },
        admin
      )
    ).rejects.toThrow(/reconciliation/i);
  });

  it('batch detail returns carried & written-off students/invoices, enforces tenant isolation & parent denial, and blocks reverse once a carried invoice is paid', async () => {
    const applied = await cfService.applyCarryForward(
      SCHOOL_A,
      {
        fromYearId: YEAR_2526,
        toYearId: YEAR_2627,
        targetDueDate: '2026-07-01',
        items: [
          { studentId: STU_1, action: 'CARRY_FORWARD' },
          { studentId: STU_2, action: 'WRITE_OFF', reason: 'Left school permanently' }
        ]
      },
      admin
    );

    const detail = await cfService.getCarryForwardBatchDetail(SCHOOL_A, applied.batch.id, {}, admin);
    expect(detail.batch.canReverse).toBe(true);
    expect(detail.reconciliation.totalCarriedExpected).toBe(4000);
    expect(detail.reconciliation.totalPending).toBe(4000);
    expect(detail.reconciliation.totalCollected).toBe(0);
    expect(detail.reconciliation.totalWrittenOff).toBe(4000);
    expect(detail.items).toHaveLength(2);

    const carriedRow = detail.items.find((i) => i.entryType === 'CARRIED_FORWARD');
    expect(carriedRow.studentName).toBe('Riya S');
    expect(carriedRow.admissionNumber).toBe('A001');
    expect(carriedRow.classSection).toBe('V - A');
    expect(carriedRow.originalInvoice.feeName).toBe('Term II');
    expect(carriedRow.originalInvoice.netAmount).toBe(4000);
    expect(carriedRow.carriedInvoice.status).toBe('Pending');
    expect(carriedRow.carriedInvoice.dueDate).toBe('2026-07-01');

    const woRow = detail.items.find((i) => i.entryType === 'WRITE_OFF');
    expect(woRow.studentName).toBe('Karan M');
    expect(woRow.writeOff.reason).toBe('Left school permanently');

    // Filter & search
    const paidFiltered = await cfService.getCarryForwardBatchDetail(SCHOOL_A, applied.batch.id, { filter: 'PAID' }, admin);
    expect(paidFiltered.items).toHaveLength(0);
    const searchFiltered = await cfService.getCarryForwardBatchDetail(SCHOOL_A, applied.batch.id, { search: 'Riya' }, admin);
    expect(searchFiltered.items).toHaveLength(1);

    // Tenant isolation & parent denial
    await expect(
      cfService.getCarryForwardBatchDetail(SCHOOL_B, applied.batch.id, {}, admin)
    ).rejects.toThrow(/not found/i);
    await expect(
      cfService.getCarryForwardBatchDetail(SCHOOL_A, applied.batch.id, {}, { id: 'p1', systemRole: 'PARENT' })
    ).rejects.toThrow(/cannot access/i);

    // Simulate paying the carried invoice -> batch detail + list show Paid, reversal is blocked, reconciliation stays balanced
    const carriedInv = state.invoices.find((i) => i.carriedFromInvoiceId === '10000000-0000-0000-0000-000000000002');
    carriedInv.status = 'Paid';
    carriedInv.paidAt = new Date('2026-07-05T10:00:00Z');
    carriedInv.receiptNumber = 'REC-CF-01';

    const detailAfterPay = await cfService.getCarryForwardBatchDetail(SCHOOL_A, applied.batch.id, {}, admin);
    expect(detailAfterPay.reconciliation.totalCollected).toBe(4000);
    expect(detailAfterPay.reconciliation.totalPending).toBe(0);
    expect(detailAfterPay.batch.canReverse).toBe(false);
    expect(detailAfterPay.batch.reverseBlockReason).toMatch(/already been paid/i);

    const batchList = await cfService.listCarryForwardBatches(SCHOOL_A, { fromYearId: YEAR_2526 }, admin);
    expect(batchList.batches[0].canReverse).toBe(false);
    expect(batchList.batches[0].paidCarriedCount).toBe(1);

    await expect(
      cfService.reverseCarryForwardBatch(SCHOOL_A, applied.batch.id, { reason: 'Undo after payment' }, admin)
    ).rejects.toThrow(/already been paid/i);

    const reconTo = await cfService.getYearReconciliation(SCHOOL_A, YEAR_2627, admin);
    expect(reconTo.balanced).toBe(true);
    expect(reconTo.expected).toBe(0); // Opening balance excluded from target year's own fee income
    expect(reconTo.openingBalance.expected).toBe(4000);
    expect(reconTo.openingBalance.collected).toBe(4000);
    expect(reconTo.openingBalance.pending).toBe(0);
  });
});
