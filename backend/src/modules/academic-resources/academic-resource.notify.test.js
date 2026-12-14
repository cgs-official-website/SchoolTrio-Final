import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../../database/prisma.client.js';
import { notifyResourceRecipients, RESOURCE_NOTIFICATION_TYPE } from './academic-resource.notify.js';
import { countUnreadResources } from './academic-resource.service.js';
import { resolveClassTeachersForStudent } from '../classes/teacher-scope.js';
import * as academicResourceRepo from './academic-resource.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    timetablePeriod: { findMany: vi.fn().mockResolvedValue([]) },
    staffProfile: { findMany: vi.fn().mockResolvedValue([]) },
    student: { findMany: vi.fn().mockResolvedValue([]) },
    parentStudentLink: { findMany: vi.fn().mockResolvedValue([]) },
    notification: {
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirst: vi.fn().mockResolvedValue(null)
    },
    academicResource: { findMany: vi.fn().mockResolvedValue([]) }
  }
}));

vi.mock('../classes/teacher-scope.js', () => ({
  resolveClassTeachersForStudent: vi.fn().mockResolvedValue([])
}));

vi.mock('./academic-resource.repository.js');
vi.mock('../../utils/teacher-scope.js', () => ({
  isTeacherActor: vi.fn(() => false),
  getTeacherScope: vi.fn().mockResolvedValue({ sectionIds: [], wholeClassIds: [], subjectIds: [] }),
  getAssessmentAccess: vi.fn().mockResolvedValue({ sectionIds: [], wholeClassIds: [] })
}));

describe('Academic Resources Notifications & Unread Count (Gap 9)', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const classId = '22222222-2222-4222-8222-222222222222';
  const sectionAId = '33333333-3333-4333-8333-333333333333';
  const sectionBId = '44444444-4444-4444-8444-444444444444';
  const subjectId = '55555555-5555-4555-8555-555555555555';
  const uploaderUserId = '66666666-6666-4666-8666-666666666666';
  const classTeacherUserId1 = '77777777-7777-4777-8777-777777777777';
  const classTeacherUserId2 = '88888888-8888-4888-8888-888888888888';
  const subjectTeacherUserId = '99999999-9999-4999-8999-999999999999';
  const parentSectionAUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('notifies all section class teachers, matching subject teacher, and section-filtered parents (excluding uploader)', async () => {
    resolveClassTeachersForStudent.mockResolvedValue(['ct-1', 'ct-2']);
    prisma.timetablePeriod.findMany.mockResolvedValue([
      { classId, sectionId: sectionAId, subjectId, teacherId: 'st-1' },
      { classId, sectionId: sectionBId, subjectId, teacherId: 'st-other' }
    ]);
    prisma.staffProfile.findMany.mockResolvedValue([
      { id: 'ct-1', userId: classTeacherUserId1, assignedClassId: null, customData: {} },
      { id: 'ct-2', userId: classTeacherUserId2, assignedClassId: null, customData: {} },
      { id: 'st-1', userId: subjectTeacherUserId, assignedClassId: null, customData: {} },
      { id: 'uploader-staff', userId: uploaderUserId, assignedClassId: null, customData: {} }
    ]);
    prisma.student.findMany.mockResolvedValue([
      { id: 'stu-a1', classId, sectionId: sectionAId },
      { id: 'stu-a2', classId, sectionId: sectionAId }
    ]);
    prisma.parentStudentLink.findMany.mockResolvedValue([
      { studentId: 'stu-a1', parent: { userId: parentSectionAUserId } },
      { studentId: 'stu-a2', parent: { userId: parentSectionAUserId } }
    ]);

    const sentCount = await notifyResourceRecipients(
      schoolId,
      [{ title: 'Chapter 1 Notes', classId, sectionId: sectionAId, subjectId, audience: 'teachers_students', label: '10-A' }],
      { uploaderId: uploaderUserId, title: 'Chapter 1 Notes' }
    );

    expect(sentCount).toBe(4);
    const createdRows = prisma.notification.createMany.mock.calls[0][0].data;
    expect(createdRows).toHaveLength(4);
    expect(createdRows.map((r) => r.userId)).toEqual(
      expect.arrayContaining([
        classTeacherUserId1,
        classTeacherUserId2,
        subjectTeacherUserId,
        parentSectionAUserId
      ])
    );
    expect(createdRows.map((r) => r.userId)).not.toContain(uploaderUserId);
    expect(createdRows.every((r) => r.type === RESOURCE_NOTIFICATION_TYPE && r.read === false)).toBe(true);
  });

  it('does not notify parents when audience is teachers_only', async () => {
    resolveClassTeachersForStudent.mockResolvedValue(['ct-1']);
    prisma.staffProfile.findMany.mockResolvedValue([
      { id: 'ct-1', userId: classTeacherUserId1, assignedClassId: null, customData: {} }
    ]);

    const sentCount = await notifyResourceRecipients(
      schoolId,
      [{ title: 'Teacher Guide', classId, sectionId: sectionAId, subjectId, audience: 'teachers_only', label: '10-A' }],
      { uploaderId: uploaderUserId, title: 'Teacher Guide' }
    );

    expect(sentCount).toBe(1);
    expect(prisma.student.findMany).not.toHaveBeenCalled();
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ userId: classTeacherUserId1, type: 'resource' })]
    });
  });

  it('countUnreadResources returns visible batches when unread resource alert exists, 0 after cleared, and 0 for admins', async () => {
    const adminRes = await countUnreadResources(schoolId, { id: 'admin-1', systemRole: SYSTEM_ROLES.SCHOOL_ADMIN });
    expect(adminRes).toBe(0);

    prisma.notification.findFirst.mockResolvedValueOnce(null);
    const clearedRes = await countUnreadResources(schoolId, { id: parentSectionAUserId, systemRole: SYSTEM_ROLES.PARENT });
    expect(clearedRes).toBe(0);

    prisma.notification.findFirst.mockResolvedValueOnce({ createdAt: new Date('2026-12-14T10:00:00Z') });
    academicResourceRepo.findAuthorizedStudentIdsForParent.mockResolvedValue(['stu-a1']);
    academicResourceRepo.findStudentPlacement.mockResolvedValue({ classId, sectionId: sectionAId });
    prisma.academicResource.findMany.mockResolvedValue([
      { id: 'res-1', batchId: 'batch-1' },
      { id: 'res-2', batchId: 'batch-1' },
      { id: 'res-3', batchId: null }
    ]);

    const parentRes = await countUnreadResources(schoolId, { id: parentSectionAUserId, systemRole: SYSTEM_ROLES.PARENT });
    expect(parentRes).toBe(2);
  });
});
