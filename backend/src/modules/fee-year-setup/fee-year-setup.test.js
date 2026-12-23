import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const SCHOOL_A = '11111111-1111-4111-8111-111111111111';
const SCHOOL_B = '22222222-2222-4222-8222-222222222222';
const USER_ADMIN_A = '33333333-3333-4333-8333-333333333331';
const CLASS_1_A = '44444444-4444-4444-8444-444444444441';
const CLASS_2_A = '44444444-4444-4444-8444-444444444442';
const CAT_TUITION_A = '55555555-5555-4555-8555-555555555551';
const CAT_BUS_A = '55555555-5555-4555-8555-555555555552';
const CONC_CAT_A = '66666666-6666-4666-8666-666666666661';
const PERIOD_NULL_A = '77777777-7777-4777-8777-777777777771';
const PERIOD_NULL_B = '77777777-7777-4777-8777-777777777772';
const STRUCT_NULL_A = '88888888-8888-4888-8888-888888888881';
const STRUCT_NULL_B = '88888888-8888-4888-8888-888888888882';
const YEAR_CLOSED_A = '99999999-9999-4999-8999-999999999990';
const YEAR_CURR_A = '99999999-9999-4999-8999-999999999991';
const YEAR_UPCOMING_A = '99999999-9999-4999-8999-999999999992';
const STUDENT_1_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const INV_NULL_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

function makeUuid(n) {
  return `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
}

const mockPrisma = vi.hoisted(() => {
  const s = {
    seq: 1,
    yearScopingEnabled: true,
    activeSchoolId: '11111111-1111-4111-8111-111111111111',
    academicYears: [],
    schools: [],
    classes: [],
    feeCategories: [],
    concessionCategories: [],
    feeCollectionPeriods: [],
    feeStructures: [],
    invoices: [],
    feeConcessions: [],
    academicYearClasses: [],
    academicYearSections: [],
    academicYearClassProgressions: [],
    academicYearClassTeachers: [],
    academicYearSectionTeachers: [],
    academicYearSubjectTeachers: [],
    academicYearModuleSetups: [],
    sectionClassTeachers: [],
    staffAcademicYears: [],
    staffProfiles: [],
    students: [],
    studentAcademicYearEnrollments: [],
    busFees: [],
    feeYearSetups: [],
    feeYearCategoryConfigs: [],
    feeYearCollectionPeriodDrafts: [],
    feeYearStructureDrafts: [],
    feeYearConcessionPlans: [],
    auditLogs: []
  };

  function makeUuidInner(n) {
    return `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
  }

  function matchWhere(row, where) {
    if (!where) return true;
    if (where.AND) return where.AND.every((sub) => matchWhere(row, sub));
    if (where.OR) return where.OR.some((sub) => matchWhere(row, sub));
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (v === null) {
        if (row[k] !== null && row[k] !== undefined) return false;
      } else if (typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if ('in' in v) {
          if (!v.in.includes(row[k])) return false;
        } else if ('not' in v) {
          if (v.not === null ? row[k] === null : row[k] === v.not) return false;
        } else if ('has' in v) {
          if (!Array.isArray(row[k]) || !row[k].includes(v.has)) return false;
        } else if ('isEmpty' in v) {
          const empty = !Array.isArray(row[k]) || row[k].length === 0;
          if (empty !== v.isEmpty) return false;
        } else if ('equals' in v) {
          const a = String(row[k] ?? '');
          const b = String(v.equals ?? '');
          if (v.mode === 'insensitive' ? a.toLowerCase() !== b.toLowerCase() : a !== b) return false;
        } else if ('gte' in v || 'lte' in v) {
          if (v.gte && row[k] < v.gte) return false;
          if (v.lte && row[k] > v.lte) return false;
        } else if (k === 'feeStructure') {
          const fs = s.feeStructures.find((f) => f.id === row.feeStructureId);
          if (!fs || !matchWhere(fs, v)) return false;
        } else if (k === 'feeCategory') {
          const fc = s.feeCategories.find((c) => c.id === row.feeCategoryId);
          if (!fc || !matchWhere(fc, v)) return false;
        } else if (k === 'student') {
          const st = s.students.find((x) => x.id === row.studentId);
          if (!st || !matchWhere(st, v)) return false;
        }
      } else if (row[k] !== v) {
        return false;
      }
    }
    return true;
  }

  function hydrateStruct(st) {
    return {
      ...st,
      feeCategory: s.feeCategories.find((c) => c.id === st.feeCategoryId) || null,
      collectionPeriod: s.feeCollectionPeriods.find((p) => p.id === st.collectionPeriodId) || null,
      _count: { invoices: s.invoices.filter((i) => i.feeStructureId === st.id).length }
    };
  }

  function makeDel(key, { hydrate } = {}) {
    return {
      findMany: async ({ where, skip = 0, take } = {}) => {
        let res = s[key].filter((r) => matchWhere(r, where));
        if (skip) res = res.slice(skip);
        if (take !== undefined) res = res.slice(0, take);
        return hydrate ? res.map(hydrate) : res.map((r) => ({ ...r }));
      },
      findFirst: async ({ where } = {}) => {
        const found = s[key].find((r) => matchWhere(r, where));
        return found ? (hydrate ? hydrate(found) : { ...found }) : null;
      },
      count: async ({ where } = {}) => s[key].filter((r) => matchWhere(r, where)).length,
      create: async ({ data }) => {
        const row = { id: data.id || makeUuidInner(++s.seq), createdAt: new Date(), updatedAt: new Date(), ...data };
        s[key].push(row);
        return hydrate ? hydrate(row) : { ...row };
      },
      createMany: async ({ data }) => {
        for (const d of data) {
          s[key].push({ id: makeUuidInner(++s.seq), createdAt: new Date(), updatedAt: new Date(), ...d });
        }
        return { count: data.length };
      },
      createManyAndReturn: async ({ data }) => {
        const out = [];
        for (const d of data) {
          const row = { id: makeUuidInner(++s.seq), createdAt: new Date(), updatedAt: new Date(), ...d };
          s[key].push(row);
          out.push(hydrate ? hydrate(row) : { ...row });
        }
        return out;
      },
      update: async ({ where, data }) => {
        const id = where.schoolId_id ? where.schoolId_id.id : where.id;
        const idx = s[key].findIndex((r) => r.id === id);
        if (idx === -1) throw new Error('Not found in mock: ' + key);
        s[key][idx] = { ...s[key][idx], ...data, updatedAt: new Date() };
        return hydrate ? hydrate(s[key][idx]) : { ...s[key][idx] };
      },
      upsert: async ({ where, create, update }) => {
        let existing = null;
        if (where.schoolId_academicYearId_feeCategoryId) {
          const w = where.schoolId_academicYearId_feeCategoryId;
          existing = s[key].find(
            (r) => r.schoolId === w.schoolId && r.academicYearId === w.academicYearId && r.feeCategoryId === w.feeCategoryId
          );
        }
        if (existing) {
          Object.assign(existing, update);
          return hydrate ? hydrate(existing) : { ...existing };
        }
        const row = { id: makeUuidInner(++s.seq), ...create };
        s[key].push(row);
        return hydrate ? hydrate(row) : { ...row };
      },
      delete: async ({ where }) => {
        const id = where.schoolId_id ? where.schoolId_id.id : where.id;
        const idx = s[key].findIndex((r) => r.id === id);
        const [removed] = s[key].splice(idx, 1);
        return removed;
      },
      deleteMany: async ({ where }) => {
        const before = s[key].length;
        s[key] = s[key].filter((r) => !matchWhere(r, where));
        return { count: before - s[key].length };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const r of s[key]) {
          if (matchWhere(r, where)) {
            Object.assign(r, data);
            count += 1;
          }
        }
        return { count };
      }
    };
  }

  const mp = {
    __state: s,
    academicYear: makeDel('academicYears'),
    school: {
      findFirst: async ({ where } = {}) => s.schools.find((x) => !where?.id || x.id === where.id) || { id: s.activeSchoolId, timezone: 'Asia/Kolkata', seatLimit: 500 },
      findUnique: async ({ where } = {}) => s.schools.find((x) => !where?.id || x.id === where.id) || { id: s.activeSchoolId, timezone: 'Asia/Kolkata', seatLimit: 500 }
    },
    class: makeDel('classes'),
    schoolSetting: {
      findFirst: async () => ({ data: { yearScopingEnabled: s.yearScopingEnabled, teachersCanViewPastYears: false } }),
      upsert: async () => ({})
    },
    feeCategory: makeDel('feeCategories'),
    concessionCategory: makeDel('concessionCategories'),
    feeCollectionPeriod: makeDel('feeCollectionPeriods', {
      hydrate: (p) => ({
        ...p,
        _count: {
          feeStructures: s.feeStructures.filter((f) => f.collectionPeriodId === p.id).length,
          invoices: s.invoices.filter((i) => i.collectionPeriodId === p.id).length
        }
      })
    }),
    feeStructure: makeDel('feeStructures', { hydrate: hydrateStruct }),
    invoice: {
      ...makeDel('invoices'),
      findMany: async ({ where } = {}) =>
        s.invoices
          .filter((i) => matchWhere(i, where))
          .map((i) => ({
            ...i,
            student: s.students.find((x) => x.id === i.studentId) || null,
            feeStructure: hydrateStruct(s.feeStructures.find((f) => f.id === i.feeStructureId) || {}),
            concessions: []
          }))
    },
    feeConcession: makeDel('feeConcessions'),
    academicYearClass: makeDel('academicYearClasses'),
    academicYearSection: makeDel('academicYearSections'),
    academicYearClassProgression: makeDel('academicYearClassProgressions'),
    academicYearClassTeacher: makeDel('academicYearClassTeachers'),
    academicYearSectionTeacher: makeDel('academicYearSectionTeachers'),
    academicYearSubjectTeacher: makeDel('academicYearSubjectTeachers'),
    academicYearModuleSetup: makeDel('academicYearModuleSetups'),
    sectionClassTeacher: makeDel('sectionClassTeachers'),
    staffAcademicYear: makeDel('staffAcademicYears'),
    staffProfile: makeDel('staffProfiles'),
    student: makeDel('students'),
    studentAcademicYearEnrollment: makeDel('studentAcademicYearEnrollments'),
    busFee: makeDel('busFees'),
    feeYearSetup: makeDel('feeYearSetups', {
      hydrate: (setup) => ({
        ...setup,
        categoryConfigs: s.feeYearCategoryConfigs
          .filter((c) => c.setupId === setup.id)
          .map((c) => ({ ...c, feeCategory: s.feeCategories.find((fc) => fc.id === c.feeCategoryId) || null })),
        periodDrafts: s.feeYearCollectionPeriodDrafts.filter((p) => p.setupId === setup.id),
        structureDrafts: s.feeYearStructureDrafts
          .filter((d) => d.setupId === setup.id)
          .map((d) => ({
            ...d,
            feeCategory: s.feeCategories.find((c) => c.id === d.feeCategoryId) || null,
            collectionPeriodDraft: s.feeYearCollectionPeriodDrafts.find((p) => p.id === d.collectionPeriodDraftId) || null
          })),
        concessionPlans: s.feeYearConcessionPlans.filter((cp) => cp.setupId === setup.id)
      })
    }),
    feeYearCategoryConfig: makeDel('feeYearCategoryConfigs', {
      hydrate: (c) => ({ ...c, feeCategory: s.feeCategories.find((fc) => fc.id === c.feeCategoryId) || null })
    }),
    feeYearCollectionPeriodDraft: makeDel('feeYearCollectionPeriodDrafts', {
      hydrate: (p) => ({
        ...p,
        _count: { structureDrafts: s.feeYearStructureDrafts.filter((d) => d.collectionPeriodDraftId === p.id).length }
      })
    }),
    feeYearStructureDraft: makeDel('feeYearStructureDrafts', {
      hydrate: (d) => ({
        ...d,
        feeCategory: s.feeCategories.find((c) => c.id === d.feeCategoryId) || null,
        collectionPeriodDraft: s.feeYearCollectionPeriodDrafts.find((p) => p.id === d.collectionPeriodDraftId) || null
      })
    }),
    feeYearConcessionPlan: makeDel('feeYearConcessionPlans'),
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join('?');
      if (sql.includes('FROM "fee_year_setups"')) {
        const [schoolId, academicYearId] = values;
        return s.feeYearSetups.filter((x) => x.schoolId === schoolId && x.academicYearId === academicYearId);
      }
      if (sql.includes('FROM "fee_structures"')) {
        const [schoolId, id] = values;
        return s.feeStructures.filter((x) => x.schoolId === schoolId && x.id === id);
      }
      if (sql.includes('FROM "fee_collection_periods"')) {
        const [schoolId, id] = values;
        return s.feeCollectionPeriods.filter((p) => p.schoolId === schoolId && p.id === id);
      }
      return [];
    },
    $transaction: async (cb) => cb(mp)
  };
  return mp;
});

const state = mockPrisma.__state;

function resetState() {
  state.seq = 1;
  state.yearScopingEnabled = true;
  state.activeSchoolId = SCHOOL_A;
  state.academicYears = [
    {
      id: YEAR_CLOSED_A,
      schoolId: SCHOOL_A,
      label: '2025-2026',
      startDate: '2025-06-01',
      endDate: '2026-04-30',
      status: 'CLOSED',
      isCurrent: false
    },
    {
      id: YEAR_CURR_A,
      schoolId: SCHOOL_A,
      label: '2026-2027',
      startDate: '2026-06-01',
      endDate: '2027-04-30',
      status: 'ACTIVE',
      isCurrent: true
    },
    {
      id: YEAR_UPCOMING_A,
      schoolId: SCHOOL_A,
      label: '2027-2028',
      startDate: '2027-06-01',
      endDate: '2028-04-30',
      status: 'UPCOMING',
      isCurrent: false
    }
  ];
  state.schools = [{ id: SCHOOL_A, name: 'CGS', timezone: 'Asia/Kolkata', seatLimit: 500 }];
  state.classes = [
    { id: CLASS_1_A, schoolId: SCHOOL_A, name: 'Class I' },
    { id: CLASS_2_A, schoolId: SCHOOL_A, name: 'Class II' }
  ];
  state.feeCategories = [
    { id: CAT_TUITION_A, schoolId: SCHOOL_A, name: 'Tuition Fee', categoryType: 'Normal', paymentOrder: 1, shortCode: 'TUI' },
    { id: CAT_BUS_A, schoolId: SCHOOL_A, name: 'Bus Fee', categoryType: 'Bus', paymentOrder: 2, shortCode: 'BUS' }
  ];
  state.concessionCategories = [{ id: CONC_CAT_A, schoolId: SCHOOL_A, name: 'Merit' }];
  state.feeCollectionPeriods = [
    { id: PERIOD_NULL_A, schoolId: SCHOOL_A, academicYearId: null, name: 'Legacy Term I', dueDate: '2026-06-15', displayOrder: 1 },
    { id: PERIOD_NULL_B, schoolId: SCHOOL_B, academicYearId: null, name: 'Other School Term', dueDate: '2026-06-15', displayOrder: 1 }
  ];
  state.feeStructures = [
    {
      id: STRUCT_NULL_A,
      schoolId: SCHOOL_A,
      academicYearId: null,
      feeCategoryId: CAT_TUITION_A,
      name: 'Legacy Class I Tuition',
      amount: 12000,
      dueDate: '2026-07-10',
      targetType: 'CLASS',
      targetIds: [CLASS_1_A],
      classId: CLASS_1_A,
      gender: null,
      collectionPeriodId: PERIOD_NULL_A,
      customData: null
    },
    {
      id: STRUCT_NULL_B,
      schoolId: SCHOOL_B,
      academicYearId: null,
      feeCategoryId: null,
      name: 'School B Legacy Fee',
      amount: 5000,
      dueDate: '2026-07-10',
      targetType: 'ALL_STUDENT',
      targetIds: [],
      classId: null,
      gender: null,
      collectionPeriodId: PERIOD_NULL_B,
      customData: null
    }
  ];
  state.students = [
    {
      id: STUDENT_1_A,
      schoolId: SCHOOL_A,
      admissionNumber: 'CGS-001',
      firstName: 'Aarav',
      lastName: 'K',
      gender: 'Male',
      status: 'Active',
      classId: CLASS_1_A,
      sectionId: null,
      transportRouteId: null,
      busStopId: null,
      travelMode: null
    }
  ];
  state.invoices = [
    {
      id: INV_NULL_A,
      schoolId: SCHOOL_A,
      studentId: STUDENT_1_A,
      feeStructureId: STRUCT_NULL_A,
      collectionPeriodId: PERIOD_NULL_A,
      feeName: 'Legacy Class I Tuition',
      amount: 12000,
      dueDate: '2026-07-10',
      status: 'Pending'
    }
  ];
  state.feeConcessions = [];
  state.academicYearClasses = [
    {
      id: makeUuid(101),
      schoolId: SCHOOL_A,
      academicYearId: YEAR_UPCOMING_A,
      classId: CLASS_1_A,
      name: 'Class I',
      gradeLevel: 1,
      class: { id: CLASS_1_A, name: 'Class I', gradeLevel: 1 },
      category: null
    },
    {
      id: makeUuid(102),
      schoolId: SCHOOL_A,
      academicYearId: YEAR_UPCOMING_A,
      classId: CLASS_2_A,
      name: 'Class II',
      gradeLevel: 2,
      class: { id: CLASS_2_A, name: 'Class II', gradeLevel: 2 },
      category: null
    }
  ];
  state.academicYearSections = [];
  state.academicYearClassProgressions = [
    {
      id: makeUuid(150),
      schoolId: SCHOOL_A,
      academicYearId: YEAR_UPCOMING_A,
      sourceYearId: YEAR_CURR_A,
      sourceClassId: CLASS_1_A,
      targetClassId: CLASS_2_A,
      isTerminal: false
    }
  ];
  // Aarav is promoted to CLASS_2_A for 2027-2028 while Student.classId stays CLASS_1_A!
  state.studentAcademicYearEnrollments = [
    {
      id: makeUuid(201),
      schoolId: SCHOOL_A,
      academicYearId: YEAR_UPCOMING_A,
      studentId: STUDENT_1_A,
      classId: CLASS_2_A,
      sectionId: null,
      rollNumber: '1',
      status: 'PROMOTED',
      decision: 'PROMOTE',
      isDraft: false,
      student: state.students[0],
      class: { id: CLASS_2_A, name: 'Class II' },
      section: null
    }
  ];
  state.busFees = [];
  state.academicYearClassTeachers = [];
  state.academicYearSectionTeachers = [];
  state.academicYearSubjectTeachers = [];
  state.academicYearModuleSetups = [];
  state.sectionClassTeachers = [];
  state.staffAcademicYears = [];
  state.staffProfiles = [];
  state.feeYearSetups = [];
  state.feeYearCategoryConfigs = [];
  state.feeYearCollectionPeriodDrafts = [];
  state.feeYearStructureDrafts = [];
  state.feeYearConcessionPlans = [];
  state.auditLogs = [];
}

vi.mock('../../database/prisma.client.js', () => ({ prisma: mockPrisma, basePrisma: mockPrisma }));
vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    req.user = { id: USER_ADMIN_A, systemRole: 'SCHOOL_ADMIN', email: 'admin@cgs.edu', schoolId: state.activeSchoolId };
    req.auth = req.user;
    next();
  }
}));
vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    req.tenant = { schoolId: state.activeSchoolId };
    next();
  }
}));
vi.mock('../../middleware/rbac.middleware.js', () => ({
  requirePermission: () => (_req, _res, next) => next()
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn(async (entry) => {
    state.auditLogs.push(entry);
    return entry;
  })
}));

import { feeCollectionPeriodRoutes, feeStructureRoutes } from '../fees/fee.routes.js';
import feeEntryRoutes from '../fee-entries/fee-entry.routes.js';
import feeYearSetupRoutes from './fee-year-setup.routes.js';
import { yearStructureWhere } from '../fees/fee-year.helper.js';
import { generateInvoicesForStructure, syncStudentFeeInvoices } from '../fee-entries/fee-entry.matcher.js';
import * as feeService from '../fees/fee.service.js';
import * as feeEntryService from '../fee-entries/fee-entry.service.js';
import { setCurrentYear } from '../academic-years/academic-year.service.js';
import { bulkImportStudents } from '../students/student.service.js';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/fee-collection-periods', feeCollectionPeriodRoutes);
  app.use('/api/v1/fee-structures', feeStructureRoutes);
  app.use('/api/v1/fee-entries', feeEntryRoutes);
  app.use('/api/v1/fee-year-setup', feeYearSetupRoutes);
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  });
  return app;
}

describe('Academic-Year-wise Fee Management & NULL-Year Isolation Suite', () => {
  beforeEach(() => {
    resetState();
  });

  it('unit: yearStructureWhere isolates NULL-year rows strictly to current year', () => {
    expect(yearStructureWhere({ id: YEAR_CURR_A, isCurrent: true })).toEqual({
      OR: [{ academicYearId: YEAR_CURR_A }, { academicYearId: null }]
    });
    expect(yearStructureWhere({ id: YEAR_UPCOMING_A, isCurrent: false })).toEqual({
      academicYearId: YEAR_UPCOMING_A
    });
    expect(yearStructureWhere({ id: YEAR_CLOSED_A, isCurrent: false, status: 'CLOSED' })).toEqual({
      academicYearId: YEAR_CLOSED_A
    });
    expect(yearStructureWhere({ id: YEAR_CURR_A, isCurrent: true }, { scopingEnabled: false })).toEqual({});
  });

  it('1a: NULL-year isolation across /fee-structures, /fee-collection-periods, /fee-entries, and cross-tenant boundaries', async () => {
    const app = createTestApp();

    // Seed published 2027-2028 structure (with zero NULL leakage)
    state.feeStructures.push({
      id: makeUuid(301),
      schoolId: SCHOOL_A,
      academicYearId: YEAR_UPCOMING_A,
      feeCategoryId: CAT_TUITION_A,
      name: '2027-28 Tuition',
      amount: 14000,
      dueDate: '2027-07-10',
      targetType: 'CLASS',
      targetIds: [CLASS_2_A],
      classId: CLASS_2_A,
      gender: null,
      collectionPeriodId: null,
      customData: null
    });

    // Current year: legacy NULL-year rows ARE returned
    const currStructs = await request(app).get('/api/v1/fee-structures');
    expect(currStructs.status).toBe(200);
    expect(currStructs.body.data.map((s) => s.id)).toEqual([STRUCT_NULL_A]);

    const currPeriods = await request(app).get('/api/v1/fee-collection-periods');
    expect(currPeriods.status).toBe(200);
    expect(currPeriods.body.data.map((p) => p.id)).toEqual([PERIOD_NULL_A]);

    const currEntries = await request(app).get('/api/v1/fee-entries');
    expect(currEntries.status).toBe(200);
    expect(currEntries.body.data.length).toBe(1);

    // Upcoming year (2027-2028): ZERO NULL-year rows returned
    const upStructs = await request(app).get('/api/v1/fee-structures').set('X-Academic-Year', YEAR_UPCOMING_A);
    expect(upStructs.status).toBe(200);
    expect(upStructs.body.data.map((s) => s.id)).toEqual([makeUuid(301)]);
    expect(upStructs.body.data.some((s) => s.academicYearId === null)).toBe(false);

    const upPeriods = await request(app).get('/api/v1/fee-collection-periods').set('X-Academic-Year', YEAR_UPCOMING_A);
    expect(upPeriods.status).toBe(200);
    expect(upPeriods.body.data).toEqual([]);

    const upEntries = await request(app).get('/api/v1/fee-entries').set('X-Academic-Year', YEAR_UPCOMING_A);
    expect(upEntries.status).toBe(200);
    expect(upEntries.body.data).toEqual([]);

    // Closed year (2025-2026): ZERO NULL-year rows returned and writes rejected
    const closedStructs = await request(app).get('/api/v1/fee-structures').set('X-Academic-Year', YEAR_CLOSED_A);
    expect(closedStructs.status).toBe(200);
    expect(closedStructs.body.data).toEqual([]);

    const closedWrite = await request(app)
      .post('/api/v1/fee-year-setup/start')
      .set('X-Academic-Year', YEAR_CLOSED_A)
      .send({ mode: 'SCRATCH' });
    expect(closedWrite.status).toBe(409);

    // Scoping disabled on current year returns legacy current/NULL rows cleanly
    state.yearScopingEnabled = false;
    const unscopedRes = await request(app).get('/api/v1/fee-structures');
    expect(unscopedRes.status).toBe(200);
    expect(unscopedRes.body.data.some((s) => s.id === STRUCT_NULL_A)).toBe(true);
    // Cross-tenant isolation: School B NULL-year structure never appears for School A
    expect(unscopedRes.body.data.some((s) => s.id === STRUCT_NULL_B)).toBe(false);
  });

  it('carry forward dryRun & idempotent apply leaves NULL-year rows untouched and uses class progression for upcoming student matching', async () => {
    const app = createTestApp();

    // Start setup
    const startRes = await request(app)
      .post('/api/v1/fee-year-setup/start')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ sourceYearId: YEAR_CURR_A, mode: 'CARRY_FORWARD' });
    expect(startRes.status).toBe(201);

    // Dry-run categories/periods preview reads current-year NULL rows as source template
    const dryCat = await request(app)
      .post('/api/v1/fee-year-setup/carry-forward/categories?dryRun=true')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ sourceYearId: YEAR_CURR_A });
    expect(dryCat.status).toBe(200);
    expect(dryCat.body.data.periodsToAdd).toBe(1);
    expect(dryCat.body.data.periods[0].suggestedDueDate).toBe('2027-06-15');
    // Still 0 drafts created by dryRun
    expect(state.feeYearCollectionPeriodDrafts.length).toBe(0);

    // Apply categories/periods twice (idempotent)
    const applyCat1 = await request(app)
      .post('/api/v1/fee-year-setup/carry-forward/categories')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ sourceYearId: YEAR_CURR_A });
    expect(applyCat1.status).toBe(200);
    expect(applyCat1.body.data.periodsAdded).toBe(1);

    const applyCat2 = await request(app)
      .post('/api/v1/fee-year-setup/carry-forward/categories')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ sourceYearId: YEAR_CURR_A });
    expect(applyCat2.body.data.periodsAdded).toBe(0);
    expect(applyCat2.body.data.periodsAlreadyCarried).toBe(1);

    // NULL-year source row stays NULL!
    expect(state.feeCollectionPeriods.find((p) => p.id === PERIOD_NULL_A).academicYearId).toBeNull();

    // Carry forward structure twice (progresses Class I -> Class II only via fallback when Class I absent; when both exist, keeps Class I and lets admin add/map Class II)
    const applyStr = await request(app)
      .post('/api/v1/fee-year-setup/carry-forward/structures')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({
        sourceYearId: YEAR_CURR_A,
        classMappings: { [CLASS_1_A]: CLASS_2_A }
      });
    expect(applyStr.status).toBe(200);
    expect(applyStr.body.data.structuresAdded).toBe(1);

    // Student Aarav has Student.classId=CLASS_1_A, but confirmed 2027-28 enrollment classId=CLASS_2_A -> matches CLASS_2_A draft!
    const stuRes = await request(app)
      .get('/api/v1/fee-year-setup/students')
      .set('X-Academic-Year', YEAR_UPCOMING_A);
    expect(stuRes.status).toBe(200);
    expect(stuRes.body.data.length).toBe(1);
    expect(stuRes.body.data[0].classId).toBe(CLASS_2_A);
    expect(stuRes.body.data[0].matchedStructures.length).toBe(1);
    expect(stuRes.body.data[0].totalFee).toBe(12000);
  });

  it('publish validates blockers, materializes 2027-2028 structures with 0 invoices, blocks sync for non-current year, and protects current-year student sync', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/v1/fee-year-setup/start')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ sourceYearId: YEAR_CURR_A, mode: 'CARRY_FORWARD' });
    await request(app)
      .post('/api/v1/fee-year-setup/carry-forward/categories')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ sourceYearId: YEAR_CURR_A });
    await request(app)
      .post('/api/v1/fee-year-setup/carry-forward/structures')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ sourceYearId: YEAR_CURR_A, classMappings: { [CLASS_1_A]: CLASS_2_A } });

    // Review shows CLASS_1_A is missing fee -> blocker!
    const blockedPub = await request(app)
      .post('/api/v1/fee-year-setup/publish')
      .set('X-Academic-Year', YEAR_UPCOMING_A);
    expect(blockedPub.status).toBe(409);

    // Mark CLASS_1_A explicitly as No Fee
    const noFeeRes = await request(app)
      .put('/api/v1/fee-year-setup/no-fee-classes')
      .set('X-Academic-Year', YEAR_UPCOMING_A)
      .send({ noFeeClassIds: [CLASS_1_A] });
    expect(noFeeRes.status).toBe(200);

    // Publish succeeds, creates FeeStructure stamped with YEAR_UPCOMING_A, 0 new invoices, NULL-year row stays NULL
    const pubRes1 = await request(app)
      .post('/api/v1/fee-year-setup/publish')
      .set('X-Academic-Year', YEAR_UPCOMING_A);
    expect(pubRes1.status).toBe(200);
    expect(pubRes1.body.data.alreadyPublished).toBe(false);
    expect(pubRes1.body.data.structuresCreated).toBe(1);
    expect(state.invoices.length).toBe(1); // ZERO upcoming invoices generated!
    expect(state.feeStructures.find((s) => s.id === STRUCT_NULL_A).academicYearId).toBeNull();

    // Idempotent second publish is a clean no-op
    const pubRes2 = await request(app)
      .post('/api/v1/fee-year-setup/publish')
      .set('X-Academic-Year', YEAR_UPCOMING_A);
    expect(pubRes2.status).toBe(200);
    expect(pubRes2.body.data.alreadyPublished).toBe(true);
    expect(pubRes2.body.data.structuresCreated).toBe(0);

    // Direct invoice generation on the newly published 2027-2028 structure refuses
    const publishedStruct = state.feeStructures.find((s) => s.academicYearId === YEAR_UPCOMING_A);
    await expect(generateInvoicesForStructure(SCHOOL_A, publishedStruct, mockPrisma)).rejects.toThrow(
      'Invoices for 2027-2028 can be generated after this year is made current.'
    );

    // Adding a brand-new current-year student in CLASS_2_A triggers syncStudentFeeInvoices:
    // MUST NEVER pick up published 2027-2028 structure for CLASS_2_A!
    const newStudentId = makeUuid(999);
    state.students.push({
      id: newStudentId,
      schoolId: SCHOOL_A,
      admissionNumber: 'CGS-999',
      firstName: 'Diya',
      lastName: 'R',
      gender: 'Female',
      status: 'Active',
      classId: CLASS_2_A,
      sectionId: null
    });
    const createdInvoices = await syncStudentFeeInvoices(SCHOOL_A, newStudentId, mockPrisma);
    expect(createdInvoices).toBe(0);
    expect(state.invoices.some((i) => i.studentId === newStudentId)).toBe(false);
  });

  it('Fix 1 & Fix 3: all Fee Management create paths stamp academicYearId, setCurrentYear isolates prior year billing, and bulkImportStudents skips future year structures', async () => {
    const actor = { id: USER_ADMIN_A, email: 'admin@cgs.edu', systemRole: 'SCHOOL_ADMIN' };
    const futureDate = '2099-07-15';

    // 1. All direct Fee Management creation paths stamp current year academicYearId even without yearOptions
    const period = await feeService.createCollectionPeriod(
      SCHOOL_A,
      { name: 'Auto-Stamped Term', dueDate: futureDate, displayOrder: 2 },
      actor
    );
    expect(period.academicYearId).toBe(YEAR_CURR_A);

    const directStruct = await feeService.createFeeStructure(
      SCHOOL_A,
      { name: '2026-27 Class I Fee', amount: 3000, dueDate: futureDate, classId: CLASS_1_A, collectionPeriodId: period.id },
      actor
    );
    expect(directStruct.academicYearId).toBe(YEAR_CURR_A);

    const entryRes = await feeEntryService.createFeeEntry(
      SCHOOL_A,
      { feeType: 'CLASS', targetIds: [CLASS_1_A], feeCategoryId: CAT_TUITION_A, gender: null, amount: 1500, dueDate: futureDate },
      actor
    );
    const entryStruct = state.feeStructures.find((f) => f.id === entryRes.feeStructureId);
    expect(entryStruct.academicYearId).toBe(YEAR_CURR_A);

    // 2. Seed an upcoming 2027-2028 structure for CLASS_1_A; bulkImportStudents in current year must NOT bill it!
    state.feeStructures.push({
      id: makeUuid(800),
      schoolId: SCHOOL_A,
      academicYearId: YEAR_UPCOMING_A,
      feeCategoryId: CAT_TUITION_A,
      name: '2027-28 Advance Fee',
      amount: 9999,
      dueDate: '2027-07-01',
      targetType: 'CLASS',
      targetIds: [CLASS_1_A],
      classId: CLASS_1_A,
      gender: null,
      collectionPeriodId: null,
      customData: null
    });

    await bulkImportStudents(
      SCHOOL_A,
      [{ admissionNumber: 'IMP-101', firstName: 'Maya', classId: CLASS_1_A, status: 'Active' }],
      actor
    );
    const maya = state.students.find((x) => x.admissionNumber === 'IMP-101');
    const mayaInvoices = state.invoices.filter((i) => i.studentId === maya.id);
    expect(mayaInvoices.some((i) => i.feeStructureId === makeUuid(800))).toBe(false);
    expect(mayaInvoices.some((i) => i.feeStructureId === directStruct.id)).toBe(true);

    // 3. After legacy NULL row is stamped with 2026-2027 (Fix 1 migration), switching current year to 2027-2028
    // via setCurrentYear guarantees 2026-2027 structures NEVER bill 2027-2028 students!
    state.feeStructures.find((f) => f.id === STRUCT_NULL_A).academicYearId = YEAR_CURR_A;
    await setCurrentYear(SCHOOL_A, YEAR_UPCOMING_A, actor);

    const newYearStudentId = makeUuid(801);
    state.students.push({
      id: newYearStudentId,
      schoolId: SCHOOL_A,
      admissionNumber: 'CGS-2027-1',
      firstName: 'Kabir',
      lastName: 'M',
      gender: 'Male',
      status: 'Active',
      classId: CLASS_1_A,
      sectionId: null
    });

    const syncedCount = await syncStudentFeeInvoices(SCHOOL_A, newYearStudentId, mockPrisma);
    // Only the 2027-28 structure (makeUuid(800)) may bill Kabir; ZERO 2026-2027 structures!
    expect(syncedCount).toBe(1);
    const kabirInvs = state.invoices.filter((i) => i.studentId === newYearStudentId);
    expect(kabirInvs.map((i) => i.feeStructureId)).toEqual([makeUuid(800)]);

    // Explicitly running generateInvoicesForStructure on old 2026-2027 structure must reject cleanly
    await expect(generateInvoicesForStructure(SCHOOL_A, directStruct, mockPrisma)).rejects.toThrow(
      'Invoices for 2026-2027 can be generated after this year is made current.'
    );
  });
});
