import { describe, it, expect, vi, beforeEach } from 'vitest';

const SCHOOL_A = '11111111-1111-1111-1111-111111111111';
const YEAR_2627 = '20260000-0000-0000-0000-000000000002';
const STU_1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const CAT_TUITION = 'cccccccc-0000-0000-0000-000000000001';
const CAT_ARREAR = 'cccccccc-0000-0000-0000-000000000002';

const { state, mockPrisma } = vi.hoisted(() => ({
  state: {
    years: [],
    students: [],
    feeStructures: [],
    invoices: []
  },
  mockPrisma: {}
}));

function resetState() {
  state.years = [
    { id: YEAR_2627, schoolId: SCHOOL_A, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', status: 'ACTIVE', isCurrent: true }
  ];
  state.students = [
    { id: STU_1, schoolId: SCHOOL_A, classId: 'c1', sectionId: 's1', gender: 'Female', status: 'Active' }
  ];
  state.feeStructures = [
    {
      id: 'fs-cf',
      schoolId: SCHOOL_A,
      academicYearId: YEAR_2627,
      feeCategoryId: CAT_ARREAR,
      feeCategory: { id: CAT_ARREAR, name: 'Previous Year Dues', categoryType: 'Arrear' },
      name: 'Opening Balance (2026-2027)',
      amount: 0,
      dueDate: '2026-07-01',
      targetType: 'CLASS',
      targetIds: ['00000000-0000-0000-0000-000000000000'],
      classId: null,
      customData: { source: 'CARRY_FORWARD' }
    },
    {
      id: 'fs-tuition',
      schoolId: SCHOOL_A,
      academicYearId: YEAR_2627,
      feeCategoryId: CAT_TUITION,
      feeCategory: { id: CAT_TUITION, name: 'Tuition Fee', categoryType: 'Normal' },
      name: 'Tuition 2026-27',
      amount: 6000,
      dueDate: '2026-07-01',
      targetType: 'CLASS',
      targetIds: ['c1'],
      classId: 'c1',
      customData: null
    }
  ];
  state.invoices = [];
}

Object.assign(mockPrisma, {
  academicYear: {
    findFirst: vi.fn(async ({ where }) => state.years.find((y) => y.schoolId === where.schoolId && y.isCurrent) || null)
  },
  student: {
    findFirst: vi.fn(async ({ where }) => state.students.find((s) => s.schoolId === where.schoolId && s.id === where.id) || null),
    findMany: vi.fn(async () => state.students)
  },
  feeStructure: {
    findMany: vi.fn(async ({ where }) => {
      const conds = where?.AND || [];
      const excludeArrear = conds.some((c) => Array.isArray(c?.OR) && c.OR.some((o) => o?.feeCategory?.is?.categoryType?.not === 'Arrear'));
      return state.feeStructures.filter((fs) => (excludeArrear ? fs.feeCategory?.categoryType !== 'Arrear' : true));
    })
  },
  invoice: {
    findMany: vi.fn(async ({ where }) => {
      return state.invoices.filter((inv) => {
        if (inv.schoolId !== where.schoolId) return false;
        if (where.feeStructureId && typeof where.feeStructureId === 'string' && inv.feeStructureId !== where.feeStructureId) return false;
        if (where.carriedFromInvoiceId === null && inv.carriedFromInvoiceId !== null) return false;
        if (where.status?.notIn && where.status.notIn.includes(inv.status)) return false;
        return true;
      });
    }),
    findFirst: vi.fn(async ({ where }) => {
      return state.invoices.find((inv) => {
        if (inv.schoolId !== where.schoolId || inv.studentId !== where.studentId) return false;
        if (where.feeStructureId && inv.feeStructureId !== where.feeStructureId) return false;
        if (where.carriedFromInvoiceId === null && inv.carriedFromInvoiceId !== null) return false;
        if (where.dueDate && inv.dueDate !== where.dueDate) return false;
        if (where.status?.notIn && where.status.notIn.includes(inv.status)) return false;
        if (where.feeStructure) {
          const fs = state.feeStructures.find((f) => f.id === inv.feeStructureId);
          if (where.feeStructure.feeCategoryId && fs?.feeCategoryId !== where.feeStructure.feeCategoryId) return false;
          if (where.feeStructure.targetType?.not && fs?.targetType === where.feeStructure.targetType.not) return false;
        }
        return true;
      }) || null;
    }),
    createMany: vi.fn(async ({ data }) => {
      state.invoices.push(...data.map((d, idx) => ({ id: `inv-cm-${idx}`, ...d })));
      return { count: data.length };
    }),
    create: vi.fn(async ({ data }) => {
      const row = { id: `inv-${state.invoices.length + 1}`, ...data };
      state.invoices.push(row);
      return row;
    })
  }
});

vi.mock('../../database/prisma.client.js', () => ({ prisma: mockPrisma }));

import {
  findMatchingStudents,
  generateInvoicesForStructure,
  syncStudentFeeInvoices
} from './fee-entry.matcher.js';

describe('Phase 4 — Carry-forward structure & invoice exclusion from Sync / Fee Entry / Duplicate checks', () => {
  beforeEach(() => {
    resetState();
    vi.clearAllMocks();
  });

  it('findMatchingStudents and generateInvoicesForStructure ignore CARRY_FORWARD structures even with ALL_STUDENT-like payloads', async () => {
    const cf = state.feeStructures[0];
    expect(await findMatchingStudents(SCHOOL_A, cf)).toEqual([]);
    expect(await findMatchingStudents(SCHOOL_A, { ...cf, targetType: 'ALL_STUDENT' })).toEqual([]);
    expect(await generateInvoicesForStructure(SCHOOL_A, cf)).toEqual({ matched: 0, generated: 0, skipped: 0 });
    expect(state.invoices).toHaveLength(0);
  });

  it('syncStudentFeeInvoices ignores CARRY_FORWARD structures, bills normal fees without colliding, and never regenerates CarriedForward or WrittenOff invoices', async () => {
    // Student already carries an opening-balance invoice on the same due date
    state.invoices.push({
      id: 'inv-carried-open',
      schoolId: SCHOOL_A,
      studentId: STU_1,
      feeStructureId: 'fs-cf',
      dueDate: '2026-07-01',
      status: 'Pending',
      carriedFromInvoiceId: 'old-inv-1',
      customData: { source: 'CARRY_FORWARD' }
    });

    const createdFirst = await syncStudentFeeInvoices(SCHOOL_A, STU_1);
    expect(createdFirst).toBe(1); // Created fs-tuition only, skipped fs-cf
    expect(state.invoices.filter((i) => i.feeStructureId === 'fs-tuition')).toHaveLength(1);
    expect(state.invoices.filter((i) => i.feeStructureId === 'fs-cf')).toHaveLength(1);

    // Suppose that tuition invoice is later marked CarriedForward -> Sync NEVER creates a second invoice
    state.invoices[1].status = 'CarriedForward';
    const createdAfterCF = await syncStudentFeeInvoices(SCHOOL_A, STU_1);
    expect(createdAfterCF).toBe(0);
    expect(state.invoices.filter((i) => i.feeStructureId === 'fs-tuition')).toHaveLength(1);

    // Same when WrittenOff -> generateInvoicesForStructure & Sync NEVER regenerate it
    state.invoices[1].status = 'WrittenOff';
    expect(await syncStudentFeeInvoices(SCHOOL_A, STU_1)).toBe(0);
    const genRes = await generateInvoicesForStructure(SCHOOL_A, state.feeStructures[1]);
    expect(genRes.generated).toBe(0);
  });
});
