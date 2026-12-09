import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTeacherAssignments, getMyTeacherClasses } from './class.service.js';
import { prisma } from '../../database/prisma.client.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    staffProfile: { findFirst: vi.fn(), findMany: vi.fn() },
    sectionClassTeacher: { findMany: vi.fn() },
    section: { findMany: vi.fn(), groupBy: vi.fn() },
    class: { findMany: vi.fn() },
    timetablePeriod: { findMany: vi.fn() },
    userRoleAssignment: { findMany: vi.fn() }
  }
}));

vi.mock('../../utils/access-scope.js', () => ({
  hasAdminPanelScope: vi.fn(() => false)
}));

vi.mock('./class.repository.js', () => ({
  formatSectionTeachers: (sec) => ({
    ...sec,
    classTeachers: Array.isArray(sec.classTeachers) ? sec.classTeachers.map((ct) => ct?.staff || ct).filter(Boolean) : [],
    classTeacher: sec.classTeacher || null
  })
}));

vi.mock('../../utils/access-scope.js', () => ({
  hasAdminPanelScope: vi.fn(() => false)
}));

describe('class.service - getTeacherAssignments & getMyTeacherClasses (multi-section class teachers)', () => {
  const schoolId = 'school-1';
  const userId = 'user-lalitha';
  const staffId = 'staff-lalitha';
  const class9Id = 'class-9';
  const class11Id = 'class-11';
  const sec9AId = 'sec-9a';
  const sec11AId = 'sec-11a';
  const sec11BId = 'sec-11b';

  const actor = {
    id: userId,
    userId,
    systemRole: SYSTEM_ROLES.TEACHER,
    hasAdminPanelRole: false
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.staffProfile.findMany.mockResolvedValue([]);
    prisma.timetablePeriod.findMany.mockResolvedValue([]);
    prisma.userRoleAssignment.findMany.mockResolvedValue([]);
    prisma.section.groupBy.mockResolvedValue([]);
    prisma.section.findMany.mockResolvedValue([]);
    prisma.class.findMany.mockResolvedValue([]);
    prisma.sectionClassTeacher.findMany.mockResolvedValue([]);
  });

  it('sets isClassTeacher=true on every section in SectionClassTeacher and false on subject-only sections', async () => {
    prisma.staffProfile.findFirst.mockResolvedValue({
      id: staffId,
      schoolId,
      userId,
      assignedClassId: class11Id,
      customData: { assignments: { assignedClassId: class11Id, subjectClassIds: [class9Id, class11Id] } },
      headedClasses: [{ id: class11Id }]
    });

    prisma.sectionClassTeacher.findMany.mockResolvedValue([
      { sectionId: sec11AId, section: { id: sec11AId, classId: class11Id } },
      { sectionId: sec11BId, section: { id: sec11BId, classId: class11Id } }
    ]);

    prisma.section.groupBy.mockResolvedValue([{ classId: class11Id, _count: { _all: 2 } }]);

    // Raw unit resolution for class9Id (subject-only) & class11Id
    prisma.section.findMany
      .mockResolvedValueOnce([]) // legacySections (Section.classTeacherId)
      .mockResolvedValueOnce([{ id: sec11AId, classId: class11Id }, { id: sec11BId, classId: class11Id }]) // getTeacherAssignments sectionRecords -> not called unless needed; check mock order carefully!
      .mockResolvedValue([]);

    // Make findMany smart by args so call count order never breaks test
    prisma.section.findMany.mockImplementation(async ({ where } = {}) => {
      if (where?.classTeacherId === staffId) return [];
      if (where?.classId?.in) {
        const res = [];
        if (where.classId.in.includes(class9Id)) res.push({ id: sec9AId, classId: class9Id });
        if (where.classId.in.includes(class11Id)) res.push({ id: sec11AId, classId: class11Id }, { id: sec11BId, classId: class11Id });
        return res;
      }
      if (where?.id?.in) {
        const res = [];
        if (where.id.in.includes(sec11AId)) res.push({ id: sec11AId, classId: class11Id });
        if (where.id.in.includes(sec11BId)) res.push({ id: sec11BId, classId: class11Id });
        return res;
      }
      return [];
    });

    prisma.class.findMany.mockImplementation(async ({ where, include } = {}) => {
      const allWithSections = [
        {
          id: class9Id,
          name: 'IX',
          sections: [{ id: sec9AId, name: 'A', classTeacherId: 'other-staff', classTeachers: [] }]
        },
        {
          id: class11Id,
          name: 'XI',
          sections: [
            { id: sec11AId, name: 'A', classTeacherId: staffId, classTeachers: [{ staff: { id: staffId, name: 'Lalitha' } }] },
            { id: sec11BId, name: 'B', classTeacherId: staffId, classTeachers: [{ staff: { id: staffId, name: 'Lalitha' } }] }
          ]
        }
      ];
      const filterIds = where?.id?.in;
      const matched = Array.isArray(filterIds)
        ? allWithSections.filter((c) => filterIds.includes(c.id))
        : allWithSections;
      if (include?.sections) {
        return matched.map((c) => ({ ...c, sections: [...c.sections] }));
      }
      return matched.map((c) => ({ id: c.id }));
    });

    const assignments = await getTeacherAssignments(schoolId, userId);
    expect(Array.from(assignments.classTeacherSectionIds)).toEqual([sec11AId, sec11BId]);

    const myClasses = await getMyTeacherClasses(schoolId, actor);
    const cls9 = myClasses.find((c) => c.id === class9Id);
    const cls11 = myClasses.find((c) => c.id === class11Id);
    expect(cls9.isClassTeacher).toBe(false);
    expect(cls9.sections.map((s) => ({ id: s.id, isClassTeacher: s.isClassTeacher }))).toEqual([
      { id: sec9AId, isClassTeacher: false }
    ]);
    expect(cls11.isClassTeacher).toBe(true);
    expect(cls11.sections.map((s) => ({ id: s.id, isClassTeacher: s.isClassTeacher }))).toEqual([
      { id: sec11AId, isClassTeacher: true },
      { id: sec11BId, isClassTeacher: true }
    ]);

    // classTeacherOnly=true preserves both 11-A and 11-B and excludes subject-only IX-A
    const ctOnlyClasses = await getMyTeacherClasses(schoolId, actor, { classTeacherOnly: 'true' });
    expect(ctOnlyClasses.find((c) => c.id === class9Id)).toBeUndefined();
    expect(ctOnlyClasses.find((c) => c.id === class11Id).sections.map((s) => s.id)).toEqual([sec11AId, sec11BId]);
  });

  it('resolves unsplit sections when Class.classTeacherId / StaffProfile.assignedClassId points to a sectioned class without SectionClassTeacher rows yet', async () => {
    prisma.staffProfile.findFirst.mockResolvedValue({
      id: staffId,
      schoolId,
      userId,
      assignedClassId: class11Id,
      customData: { assignments: { assignedClassId: class11Id, subjectClassIds: [class9Id, class11Id] } },
      headedClasses: [{ id: class11Id }]
    });

    prisma.sectionClassTeacher.findMany.mockResolvedValue([]);
    prisma.section.groupBy.mockResolvedValue([{ classId: class11Id, _count: { _all: 2 } }]);
    prisma.section.findMany.mockImplementation(async ({ where } = {}) => {
      if (where?.classTeacherId === staffId) return [];
      if (where?.classId?.in) {
        const res = [];
        if (where.classId.in.includes(class9Id) && where.classTeacherId === undefined) res.push({ id: sec9AId, classId: class9Id });
        if (where.classId.in.includes(class11Id)) res.push({ id: sec11AId, classId: class11Id }, { id: sec11BId, classId: class11Id });
        return res;
      }
      return [];
    });
    prisma.class.findMany.mockResolvedValue([{ id: class9Id }, { id: class11Id }]);

    const assignments = await getTeacherAssignments(schoolId, userId);
    expect(Array.from(assignments.classTeacherSectionIds)).toEqual([sec11AId, sec11BId]);
    // Subject-only class 9 must NOT be promoted to class teacher
    expect(assignments.classTeacherSectionIds.has(sec9AId)).toBe(false);
    expect(assignments.classTeacherWholeClassIds.has(class9Id)).toBe(false);
  });
});

describe('Teacher Multi-Class Scope - Section Class Teacher with Sibling Subject Class Assignment', () => {
  const schoolId = 'school-1';
  const userId = 'user-kanimozhi';
  const staffId = 'staff-kanimozhi';
  const classNnlp3Id = 'class-nnlp3';
  const secAId = 'sec-nnlp3-a';
  const secBId = 'sec-nnlp3-b';

  beforeEach(() => {
    vi.clearAllMocks();

    prisma.staffProfile.findFirst.mockResolvedValue({
      id: staffId,
      schoolId,
      userId,
      name: 'Kanimozhi P',
      assignedClassId: classNnlp3Id,
      headedClasses: [],
      customData: {
        assignments: {
          assignedClassId: secBId,
          subjectClassIds: [classNnlp3Id]
        }
      }
    });
    prisma.staffProfile.findMany.mockResolvedValue([]);
    prisma.timetablePeriod.findMany.mockResolvedValue([]);
    prisma.userRoleAssignment.findMany.mockResolvedValue([]);
    prisma.section.groupBy.mockResolvedValue([]);
    prisma.class.findMany.mockImplementation(async ({ where }) => {
      if (where?.id?.in?.includes(classNnlp3Id)) {
        return [
          {
            id: classNnlp3Id,
            name: 'NNLP 3',
            classTeacherId: 'staff-other',
            sections: [
              { id: secAId, name: 'A', classTeacherId: 'staff-other', classTeacher: { id: 'staff-other', name: 'Shihana Sajin' } },
              { id: secBId, name: 'B', classTeacherId: staffId, classTeacher: { id: staffId, name: 'Kanimozhi P' } }
            ]
          }
        ];
      }
      return [];
    });
    prisma.section.findMany.mockImplementation(async ({ where }) => {
      if (where?.classTeacherId === staffId) {
        return [{ id: secBId, classId: classNnlp3Id }];
      }
      if (where?.classId?.in) {
        return [
          { id: secAId, classId: classNnlp3Id, classTeacherId: 'staff-other' },
          { id: secBId, classId: classNnlp3Id, classTeacherId: staffId }
        ];
      }
      if (where?.id?.in) {
        return [
          { id: secAId, classId: classNnlp3Id },
          { id: secBId, classId: classNnlp3Id }
        ].filter((s) => where.id.in.includes(s.id));
      }
      return [];
    });
  });

  it('includes parent class in wholeClassIds when explicitly in subjectClassIds even if teacher heads one of its sections', async () => {
    const assignments = await getTeacherAssignments(schoolId, userId);

    expect(assignments.classTeacherSectionIds.has(secBId)).toBe(true);
    expect(assignments.classTeacherSectionIds.has(secAId)).toBe(false);
    expect(assignments.wholeClassIds.has(classNnlp3Id)).toBe(true);
    expect(assignments.classTeacherWholeClassIds.has(classNnlp3Id)).toBe(false);
  });

  it('returns both NNLP 3-A (view-only subject) and NNLP 3-B (class teacher) in getMyTeacherClasses()', async () => {
    const classes = await getMyTeacherClasses(schoolId, { id: userId, systemRole: 'TEACHER', schoolId }, {});

    expect(classes).toHaveLength(1);
    const secMap = Object.fromEntries(classes[0].sections.map((s) => [s.name, s]));
    expect(Object.keys(secMap)).toEqual(['A', 'B']);
    expect(secMap.A.isClassTeacher).toBe(false);
    expect(secMap.A.canMarkAttendance).toBe(false);
    expect(secMap.B.isClassTeacher).toBe(true);
    expect(secMap.B.canMarkAttendance).toBe(true);
  });

  it('still scopes classTeacherOnly=true strictly to NNLP 3-B only', async () => {
    const classes = await getMyTeacherClasses(
      schoolId,
      { id: userId, systemRole: 'TEACHER', schoolId },
      { classTeacherOnly: 'true' }
    );

    expect(classes).toHaveLength(1);
    expect(classes[0].sections.map((s) => s.name)).toEqual(['B']);
  });
});
