import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getClassYearSetup,
  carryForwardClasses,
  completeClassYearSetup,
  createClass,
  updateClass,
  deleteClass,
  createSection,
  updateSection
} from './class.service.js';
import {
  carryForwardSubjects,
  completeSubjectYearSetup,
  createSubject,
  updateSubject,
  deleteSubject,
  bulkImportSubjects
} from '../subjects/subject.service.js';
import { prisma } from '../../database/prisma.client.js';
import { ConflictError } from '../../utils/app-error.js';

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    academicYear: { findFirst: vi.fn(), findMany: vi.fn() },
    academicYearClass: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), upsert: vi.fn() },
    academicYearClassTeacher: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), upsert: vi.fn() },
    academicYearSection: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), upsert: vi.fn() },
    academicYearSectionTeacher: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), upsert: vi.fn() },
    academicYearSubject: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn(), update: vi.fn(), delete: vi.fn(), upsert: vi.fn() },
    academicYearSubjectTeacher: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), upsert: vi.fn() },
    academicYearModuleSetup: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    class: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), count: vi.fn() },
    section: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), count: vi.fn() },
    subject: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), count: vi.fn(), $queryRaw: vi.fn() },
    classCategory: { findFirst: vi.fn() },
    staffProfile: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    sectionClassTeacher: { deleteMany: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
    student: { count: vi.fn(), updateMany: vi.fn() },
    attendanceSession: { count: vi.fn(), deleteMany: vi.fn() },
    timetablePeriod: { count: vi.fn(), deleteMany: vi.fn() },
    feeStructure: { count: vi.fn(), deleteMany: vi.fn() },
    assessment: { count: vi.fn(), deleteMany: vi.fn() },
    homeworkAssignment: { count: vi.fn(), deleteMany: vi.fn() },
    lessonPlan: { count: vi.fn() },
    academicResource: { count: vi.fn() },
    $transaction: vi.fn()
  }
}));

vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn(async () => ({}))
}));

vi.mock('../settings/settings.repository.js', () => ({
  findSetting: vi.fn(async () => ({ data: {} })),
  upsertSetting: vi.fn(async () => ({}))
}));

describe('Academic Year Classes, Sections & Subjects Implementation', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const actor = { id: 'admin-1', email: 'admin@school.com', systemRole: 'SCHOOL_ADMIN' };
  const year2026 = {
    id: '22222222-2222-4222-8222-222222222026',
    schoolId,
    label: '2026-2027',
    startDate: '2026-04-01',
    endDate: '2027-03-31',
    status: 'ACTIVE',
    isCurrent: true
  };
  const year2027 = {
    id: '22222222-2222-4222-8222-222222222027',
    schoolId,
    label: '2027-2028',
    startDate: '2027-04-01',
    endDate: '2028-03-31',
    status: 'UPCOMING',
    isCurrent: false
  };
  const year2025Closed = {
    id: '22222222-2222-4222-8222-222222222025',
    schoolId,
    label: '2025-2026',
    startDate: '2025-04-01',
    endDate: '2026-03-31',
    status: 'CLOSED',
    isCurrent: false
  };

  let state;

  beforeEach(() => {
    vi.clearAllMocks();
    let seq = 1;
    const nextUuid = () => `99999999-9999-4999-8999-${String(seq++).padStart(12, '0')}`;

    state = {
      years: [year2027, year2026, year2025Closed],
      staff: [
        { id: 'st-priya', schoolId, name: 'Priya', employeeId: 'EMP01', designation: 'Teacher', status: 'Active', email: 'priya@school.com', phone: '9999999991', customData: { assignments: { assignedSubjectIds: ['sub-math'] } } },
        { id: 'st-kumar', schoolId, name: 'Kumar', employeeId: 'EMP02', designation: 'Teacher', status: 'Active', email: 'kumar@school.com', phone: '9999999992', customData: { assignments: { assignedSubjectIds: [] } } }
      ],
      classes: [{ id: 'cls-1', schoolId, name: 'Class I', categoryId: 'cat-1', gradeLevel: 1, classTeacherId: 'st-priya', _count: { students: 30, sections: 1 } }],
      sections: [{ id: 'sec-1a', schoolId, classId: 'cls-1', name: 'A', classTeacherId: 'st-priya', _count: { students: 30 } }],
      subjects: [{ id: 'sub-math', schoolId, name: 'Mathematics', code: 'MATH101', credits: null, _count: { timetablePeriods: 2, lessonPlans: 0, academicResources: 0, assessments: 1, homeworkAssignments: 0 } }],
      yearClasses: [
        { id: 'yc-2026-1', schoolId, academicYearId: year2026.id, classId: 'cls-1', name: 'Class I', categoryId: 'cat-1', gradeLevel: 1, classTeacherId: 'st-priya', suggestedTeacherIds: [], carriedFromYearId: null, createdAt: new Date(), updatedAt: new Date() }
      ],
      yearClassTeachers: [],
      yearSections: [
        { id: 'ys-2026-1a', schoolId, academicYearId: year2026.id, yearClassId: 'yc-2026-1', classId: 'cls-1', sectionId: 'sec-1a', name: 'A', classTeacherId: 'st-priya', suggestedTeacherIds: [], createdAt: new Date(), updatedAt: new Date() }
      ],
      yearSectionTeachers: [
        { id: 'yst-1', schoolId, academicYearId: year2026.id, yearSectionId: 'ys-2026-1a', sectionId: 'sec-1a', staffId: 'st-priya', createdAt: new Date() }
      ],
      yearSubjects: [
        { id: 'ysub-2026-1', schoolId, academicYearId: year2026.id, subjectId: 'sub-math', name: 'Mathematics', code: 'MATH101', credits: null, suggestedTeacherIds: [], carriedFromYearId: null, createdAt: new Date(), updatedAt: new Date() }
      ],
      yearSubjectTeachers: [
        { id: 'ysubt-1', schoolId, academicYearId: year2026.id, yearSubjectId: 'ysub-2026-1', subjectId: 'sub-math', staffId: 'st-priya', createdAt: new Date() }
      ],
      setups: [
        { id: 'setup-1', schoolId, academicYearId: year2026.id, moduleKey: 'CLASSES', status: 'COMPLETED', completedAt: new Date() },
        { id: 'setup-2', schoolId, academicYearId: year2026.id, moduleKey: 'SUBJECTS', status: 'COMPLETED', completedAt: new Date() }
      ]
    };

    const hydrateYearClass = (yc) => {
      const mc = state.classes.find((c) => c.id === yc.classId);
      const secs = state.yearSections
        .filter((ys) => ys.yearClassId === yc.id)
        .map((ys) => {
          const ms = state.sections.find((s) => s.id === ys.sectionId);
          const links = state.yearSectionTeachers.filter((l) => l.yearSectionId === ys.id);
          return {
            ...ys,
            classTeacher: state.staff.find((st) => st.id === ys.classTeacherId) || null,
            classTeachers: links.map((l) => ({ staff: state.staff.find((st) => st.id === l.staffId) })).filter((x) => x.staff),
            section: ms || null
          };
        });
      return {
        ...yc,
        class: mc || null,
        category: yc.categoryId ? { id: yc.categoryId, name: 'Primary', displayOrder: 1 } : null,
        classTeacher: state.staff.find((st) => st.id === yc.classTeacherId) || null,
        classTeachers: state.yearClassTeachers.filter((l) => l.yearClassId === yc.id).map((l) => ({ staff: state.staff.find((st) => st.id === l.staffId) })),
        sections: secs
      };
    };

    const hydrateYearSubject = (ys) => {
      const m = state.subjects.find((s) => s.id === ys.subjectId);
      const links = state.yearSubjectTeachers.filter((l) => l.yearSubjectId === ys.id);
      return {
        ...ys,
        subject: m || null,
        teachers: links.map((l) => ({ staff: state.staff.find((st) => st.id === l.staffId) })).filter((x) => x.staff)
      };
    };

    prisma.$transaction.mockImplementation(async (cb) => cb(prisma));
    prisma.academicYear.findFirst.mockImplementation(async ({ where } = {}) => state.years.find((y) => (!where?.id || y.id === where.id) && (!where?.isCurrent || y.isCurrent)) || null);
    prisma.academicYear.findMany.mockImplementation(async ({ where } = {}) => state.years.filter((y) => !where?.id?.not || y.id !== where.id.not));

    prisma.academicYearClass.count.mockImplementation(async ({ where } = {}) => state.yearClasses.filter((yc) => {
      if (where?.academicYearId?.not) return yc.academicYearId !== where.academicYearId.not && yc.classId === where.classId;
      return (!where?.academicYearId || yc.academicYearId === where.academicYearId) && (!where?.classId || yc.classId === where.classId);
    }).length);
    prisma.academicYearClass.findMany.mockImplementation(async ({ where } = {}) => state.yearClasses.filter((yc) => !where?.academicYearId || yc.academicYearId === where.academicYearId).map(hydrateYearClass));
    prisma.academicYearClass.findFirst.mockImplementation(async ({ where } = {}) => {
      const found = state.yearClasses.find((yc) => {
        if (where?.academicYearId && yc.academicYearId !== where.academicYearId) return false;
        if (where?.classId && yc.classId !== where.classId) return false;
        if (where?.OR) {
          const nameFilter = where.OR[0]?.name?.equals;
          if (nameFilter) return yc.name?.toLowerCase() === nameFilter.toLowerCase();
        }
        return true;
      });
      return found ? hydrateYearClass(found) : null;
    });
    prisma.academicYearClass.create.mockImplementation(async ({ data }) => {
      const row = { id: nextUuid(), suggestedTeacherIds: [], createdAt: new Date(), updatedAt: new Date(), ...data };
      state.yearClasses.push(row);
      return row;
    });
    prisma.academicYearClass.update.mockImplementation(async ({ where, data }) => {
      const yc = state.yearClasses.find((r) => (where.id ? r.id === where.id : (r.academicYearId === where.schoolId_academicYearId_classId.academicYearId && r.classId === where.schoolId_academicYearId_classId.classId)));
      if (yc) Object.assign(yc, data);
      return yc;
    });
    prisma.academicYearClass.delete.mockImplementation(async ({ where }) => {
      const idx = state.yearClasses.findIndex((r) => r.academicYearId === where.schoolId_academicYearId_classId.academicYearId && r.classId === where.schoolId_academicYearId_classId.classId);
      const [removed] = state.yearClasses.splice(idx, 1);
      state.yearSections = state.yearSections.filter((s) => s.yearClassId !== removed.id);
      return removed;
    });

    prisma.academicYearSection.count.mockImplementation(async ({ where } = {}) => state.yearSections.filter((s) => !where?.academicYearId || s.academicYearId === where.academicYearId).length);
    prisma.academicYearSection.findFirst.mockImplementation(async ({ where } = {}) => {
      const s = state.yearSections.find((item) => {
        if (where?.academicYearId && item.academicYearId !== where.academicYearId) return false;
        if (where?.classId && item.classId !== where.classId) return false;
        if (where?.sectionId && item.sectionId !== where.sectionId) return false;
        if (where?.OR) {
          const nameFilter = where.OR[0]?.name?.equals;
          if (nameFilter) return (item.name || '').toLowerCase() === nameFilter.toLowerCase();
        }
        return true;
      });
      if (!s) return null;
      const masterSec = state.sections.find((sec) => sec.id === s.sectionId) || { _count: { students: 0 } };
      return {
        ...s,
        section: masterSec,
        classTeacher: state.staff.find((st) => st.id === s.classTeacherId) || null,
        classTeachers: state.yearSectionTeachers.filter((l) => l.yearSectionId === s.id).map((l) => ({ staff: state.staff.find((st) => st.id === l.staffId) }))
      };
    });
    prisma.academicYearSection.findMany.mockImplementation(async ({ where } = {}) => state.yearSections.filter((s) => (!where?.academicYearId || s.academicYearId === where.academicYearId) && (!where?.classId || s.classId === where.classId)));
    prisma.academicYearSection.create.mockImplementation(async ({ data }) => {
      const row = { id: nextUuid(), suggestedTeacherIds: [], createdAt: new Date(), updatedAt: new Date(), ...data };
      state.yearSections.push(row);
      return row;
    });
    prisma.academicYearSection.update.mockImplementation(async ({ where, data }) => {
      const ck = where?.schoolId_academicYearId_sectionId;
      const row = ck
        ? state.yearSections.find((s) => s.academicYearId === ck.academicYearId && s.sectionId === ck.sectionId)
        : state.yearSections.find((s) => s.id === where.id);
      if (row) Object.assign(row, data);
      return row;
    });

    prisma.academicYearSectionTeacher.deleteMany.mockImplementation(async ({ where } = {}) => {
      state.yearSectionTeachers = state.yearSectionTeachers.filter((l) => l.yearSectionId !== where.yearSectionId);
    });
    prisma.academicYearSectionTeacher.createMany.mockImplementation(async ({ data }) => {
      data.forEach((d) => state.yearSectionTeachers.push({ id: nextUuid(), ...d, createdAt: new Date() }));
    });
    prisma.academicYearClassTeacher.findMany.mockResolvedValue([]);
    prisma.academicYearClassTeacher.deleteMany.mockResolvedValue({});
    prisma.academicYearClassTeacher.createMany.mockResolvedValue({});

    prisma.academicYearSubject.count.mockImplementation(async ({ where } = {}) => state.yearSubjects.filter((s) => {
      if (where?.academicYearId?.not) return s.academicYearId !== where.academicYearId.not && s.subjectId === where.subjectId;
      return (!where?.academicYearId || s.academicYearId === where.academicYearId);
    }).length);
    prisma.academicYearSubject.findMany.mockImplementation(async ({ where } = {}) => state.yearSubjects.filter((s) => !where?.academicYearId || s.academicYearId === where.academicYearId).map(hydrateYearSubject));
    prisma.academicYearSubject.findFirst.mockImplementation(async ({ where } = {}) => {
      const found = state.yearSubjects.find((s) => {
        if (where?.academicYearId && s.academicYearId !== where.academicYearId) return false;
        if (where?.subjectId && s.subjectId !== where.subjectId) return false;
        if (where?.OR) {
          const eqName = where.OR[0]?.name?.equals;
          const eqCode = where.OR[0]?.code?.equals;
          if (eqName) return s.name?.toLowerCase() === eqName.toLowerCase();
          if (eqCode) return s.code?.toLowerCase() === eqCode.toLowerCase();
        }
        return true;
      });
      return found ? hydrateYearSubject(found) : null;
    });
    prisma.academicYearSubject.create.mockImplementation(async ({ data }) => {
      const row = { id: nextUuid(), suggestedTeacherIds: [], createdAt: new Date(), updatedAt: new Date(), ...data };
      state.yearSubjects.push(row);
      return row;
    });
    prisma.academicYearSubject.createMany.mockImplementation(async ({ data }) => {
      data.forEach((d) => state.yearSubjects.push({ id: nextUuid(), suggestedTeacherIds: [], createdAt: new Date(), updatedAt: new Date(), ...d }));
    });
    prisma.academicYearSubject.update.mockImplementation(async ({ where, data }) => {
      const s = state.yearSubjects.find((item) => (where.id ? item.id === where.id : (item.academicYearId === where.schoolId_academicYearId_subjectId.academicYearId && item.subjectId === where.schoolId_academicYearId_subjectId.subjectId)));
      if (s) Object.assign(s, data);
      return s;
    });
    prisma.academicYearSubject.delete.mockImplementation(async ({ where }) => {
      const idx = state.yearSubjects.findIndex((item) => item.academicYearId === where.schoolId_academicYearId_subjectId.academicYearId && item.subjectId === where.schoolId_academicYearId_subjectId.subjectId);
      const [removed] = state.yearSubjects.splice(idx, 1);
      state.yearSubjectTeachers = state.yearSubjectTeachers.filter((l) => l.yearSubjectId !== removed.id);
      return removed;
    });

    prisma.academicYearSubjectTeacher.findMany.mockImplementation(async ({ where } = {}) => state.yearSubjectTeachers.filter((l) => l.yearSubjectId === where.yearSubjectId));
    prisma.academicYearSubjectTeacher.deleteMany.mockImplementation(async ({ where } = {}) => {
      state.yearSubjectTeachers = state.yearSubjectTeachers.filter((l) => l.yearSubjectId !== where.yearSubjectId);
    });
    prisma.academicYearSubjectTeacher.createMany.mockImplementation(async ({ data }) => {
      data.forEach((d) => state.yearSubjectTeachers.push({ id: nextUuid(), ...d, createdAt: new Date() }));
    });

    prisma.academicYearModuleSetup.findFirst.mockImplementation(async ({ where }) => state.setups.find((s) => s.academicYearId === where.academicYearId && s.moduleKey === where.moduleKey) || null);
    prisma.academicYearModuleSetup.upsert.mockImplementation(async ({ where, create, update }) => {
      let existing = state.setups.find((s) => s.academicYearId === where.schoolId_academicYearId_moduleKey.academicYearId && s.moduleKey === where.schoolId_academicYearId_moduleKey.moduleKey);
      if (existing) Object.assign(existing, update);
      else {
        existing = { id: nextUuid(), ...create };
        state.setups.push(existing);
      }
      return existing;
    });
    prisma.academicYearModuleSetup.update.mockImplementation(async ({ where, data }) => {
      const ck = where.schoolId_academicYearId_moduleKey;
      const existing = ck
        ? state.setups.find((s) => s.academicYearId === ck.academicYearId && s.moduleKey === ck.moduleKey)
        : state.setups.find((s) => s.id === where.id);
      if (existing) Object.assign(existing, data);
      return existing;
    });

    prisma.staffProfile.findMany.mockImplementation(async ({ where } = {}) => state.staff.filter((s) => !where?.id?.in || where.id.in.includes(s.id)));
    prisma.staffProfile.update.mockImplementation(async ({ where, data }) => {
      const s = state.staff.find((item) => item.id === where.id);
      if (s) Object.assign(s, data);
      return s;
    });
    prisma.class.findFirst.mockImplementation(async ({ where } = {}) => {
      const eq = where?.name?.equals;
      return state.classes.find((c) => (!eq || c.name.toLowerCase() === eq.toLowerCase())) || null;
    });
    prisma.class.create.mockImplementation(async ({ data }) => {
      const row = { id: nextUuid(), ...data, _count: { students: 0, sections: 0 }, sections: [] };
      state.classes.push(row);
      return row;
    });
    prisma.section.findFirst.mockImplementation(async ({ where } = {}) => state.sections.find((s) => s.classId === where.classId && s.name.toLowerCase() === where.name.equals.toLowerCase()) || null);
    prisma.section.create.mockImplementation(async ({ data }) => {
      const row = { id: nextUuid(), ...data, _count: { students: 0 } };
      state.sections.push(row);
      return row;
    });
    prisma.section.update = vi.fn().mockImplementation(async ({ where, data }) => {
      const row = state.sections.find((s) => s.id === (where?.schoolId_id?.id || where?.id));
      if (row) Object.assign(row, data);
      return row;
    });
    prisma.subject.findFirst.mockImplementation(async ({ where } = {}) => state.subjects.find((s) => (where.name?.equals && s.name.toLowerCase() === where.name.equals.toLowerCase()) || (where.code?.equals && s.code?.toLowerCase() === where.code.equals.toLowerCase())) || null);
    prisma.subject.findMany.mockImplementation(async () => state.subjects);
    prisma.subject.create.mockImplementation(async ({ data }) => {
      const row = { id: nextUuid(), ...data, _count: { timetablePeriods: 0, lessonPlans: 0, academicResources: 0, assessments: 0, homeworkAssignments: 0 } };
      state.subjects.push(row);
      return row;
    });
    prisma.subject.delete.mockImplementation(async ({ where }) => {
      state.subjects = state.subjects.filter((s) => s.id !== where.schoolId_id.id);
    });
  });

  it('carries forward classes & sections as Pending/Not Assigned without mutating 2026-2027, prevents duplicate carry-forward, and validates completion', async () => {
    const beforeSetup = await getClassYearSetup(schoolId, year2027);
    expect(beforeSetup.setup.status).toBe('SETUP_REQUIRED');
    expect(beforeSetup.setup.sourceYear.label).toBe('2026-2027');

    // Carry forward with optional suggestions
    const afterCarry = await carryForwardClasses(schoolId, { includeTeacherSuggestions: true }, actor, year2027);
    expect(afterCarry.setup.status).toBe('PARTIALLY_CONFIGURED');
    expect(afterCarry.setup.totalClasses).toBe(1);
    expect(afterCarry.setup.unassignedUnits).toBe(1);
    expect(afterCarry.setup.missingAssignments[0].suggestedTeachers.map((t) => t.id)).toEqual(['st-priya']);

    // Duplicate carry-forward must fail with 409 ConflictError
    await expect(carryForwardClasses(schoolId, {}, actor, year2027)).rejects.toThrow(ConflictError);

    // Cannot complete while teacher is missing
    await expect(completeClassYearSetup(schoolId, actor, year2027)).rejects.toThrow(ConflictError);

    // Assign Kumar for 2027-2028; 2026-2027 must still keep Priya untouched
    await updateClass(schoolId, 'cls-1', { sectionId: 'sec-1a', classTeacherIds: ['st-kumar'] }, actor, year2027);
    expect(state.yearSectionTeachers.find((l) => l.academicYearId === year2026.id).staffId).toBe('st-priya');
    expect(state.yearSectionTeachers.find((l) => l.academicYearId === year2027.id).staffId).toBe('st-kumar');
    expect(prisma.sectionClassTeacher.createMany).not.toHaveBeenCalled();

    // Now completion succeeds without activating the year
    const completed = await completeClassYearSetup(schoolId, actor, year2027);
    expect(completed.setup.status).toBe('COMPLETED');
    expect(year2027.isCurrent).toBe(false);
  });

  it('allows adding & excluding classes/subjects in 2027-2028 without affecting 2026-2027 master records or dependencies', async () => {
    await carryForwardClasses(schoolId, {}, actor, year2027);
    await carryForwardSubjects(schoolId, {}, actor, year2027);

    // Add Computer Science only in 2027-2028
    const cs = await createSubject(schoolId, { name: 'Computer Science', code: 'CS101', assignedTeacherIds: ['st-kumar'] }, actor, year2027);
    expect(cs.name).toBe('Computer Science');
    expect(state.yearSubjects.filter((s) => s.academicYearId === year2026.id)).toHaveLength(1);
    expect(state.yearSubjects.filter((s) => s.academicYearId === year2027.id)).toHaveLength(2);

    // Exclude Mathematics (which has assessments in 2026-2027) from 2027-2028 safely
    await deleteSubject(schoolId, 'sub-math', actor, year2027);
    expect(state.yearSubjects.filter((s) => s.academicYearId === year2027.id)).toHaveLength(1);
    expect(state.yearSubjects.filter((s) => s.academicYearId === year2026.id)).toHaveLength(1);
    expect(state.subjects.some((s) => s.id === 'sub-math')).toBe(true);

    // Exclude Class I from 2027-2028 safely without touching 2026-2027
    await deleteClass(schoolId, 'cls-1', actor, year2027);
    expect(state.yearClasses.filter((c) => c.academicYearId === year2027.id)).toHaveLength(0);
    expect(state.yearClasses.filter((c) => c.academicYearId === year2026.id)).toHaveLength(1);

    // Bulk import subjects scoped to 2027-2028 prevents duplicates within 2027-2028
    const imp = await bulkImportSubjects(schoolId, [
      { name: 'Computer Science', code: 'CS101' }, // duplicate in 2027-2028 -> skipped
      { name: 'Mathematics', code: 'MATH101' } // re-added cleanly by reusing master Subject!
    ], actor, year2027);
    expect(imp).toEqual({ addedCount: 1, skippedCount: 1, totalRows: 2 });
  });

  it('blocks all mutations on closed historical academic years', async () => {
    await expect(createClass(schoolId, { name: 'Class X', defaultSection: 'A' }, actor, year2025Closed)).rejects.toThrow(ConflictError);
    await expect(carryForwardClasses(schoolId, {}, actor, year2025Closed)).rejects.toThrow(ConflictError);
    await expect(createSubject(schoolId, { name: 'History', code: 'HIS101' }, actor, year2025Closed)).rejects.toThrow(ConflictError);
    await expect(updateSubject(schoolId, 'sub-math', { name: 'Math Updated' }, actor, year2025Closed)).rejects.toThrow(ConflictError);
    await expect(deleteSubject(schoolId, 'sub-math', actor, year2025Closed)).rejects.toThrow(ConflictError);
    await expect(carryForwardSubjects(schoolId, {}, actor, year2025Closed)).rejects.toThrow(ConflictError);
    await expect(completeSubjectYearSetup(schoolId, actor, year2025Closed)).rejects.toThrow(ConflictError);
  });

  it('creates and updates sections in existing classes with extended transaction timeouts', async () => {
    const createdSec = await createSection(schoolId, 'cls-1', { name: 'C' }, actor, year2026);
    expect(createdSec.name).toBe('C');
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 15000, timeout: 30000 });

    prisma.$transaction.mockClear();
    const updatedSec = await updateSection(schoolId, 'cls-1', createdSec.id, { name: 'D' }, actor, year2026);
    expect(updatedSec.name).toBe('D');
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 15000, timeout: 30000 });
  });
});
