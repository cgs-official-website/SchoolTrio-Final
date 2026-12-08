import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTeacherAssignments, getMyTeacherClasses } from './class.service.js';
import { prisma } from '../../database/prisma.client.js';

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    staffProfile: { findFirst: vi.fn(), findMany: vi.fn() },
    section: { findMany: vi.fn(), groupBy: vi.fn() },
    class: { findMany: vi.fn() },
    timetablePeriod: { findMany: vi.fn() },
    userRoleAssignment: { findMany: vi.fn() }
  }
}));

vi.mock('../../utils/access-scope.js', () => ({
  hasAdminPanelScope: vi.fn(() => false)
}));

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
