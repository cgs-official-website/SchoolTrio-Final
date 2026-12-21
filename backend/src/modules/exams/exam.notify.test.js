import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as examService from './exam.service.js';
import * as examRepository from './exam.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { resolveClassTeachersForStudent } from '../classes/teacher-scope.js';

vi.mock('./exam.repository.js');
vi.mock('../classes/teacher-scope.js', () => ({
  resolveClassTeachersForStudent: vi.fn()
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../../database/prisma.client.js', () => ({
  runWithTenantContext: vi.fn(async (_ctx, fn) => fn()),
  prisma: {
    assessment: {
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      findMany: vi.fn()
    },
    staffProfile: {
      findMany: vi.fn()
    },
    timetablePeriod: {
      findMany: vi.fn()
    },
    class: {
      findMany: vi.fn()
    },
    section: {
      findMany: vi.fn()
    },
    notification: {
      createMany: vi.fn()
    }
  }
}));

describe('Exam Publish Notifications', () => {
  const schoolId = '11111111-1111-1111-1111-111111111111';
  const examId = '22222222-2222-2222-2222-222222222222';
  const classId = '33333333-3333-3333-3333-333333333333';
  const sectionId = '44444444-4444-4444-4444-444444444444';
  const tamilSubjectId = '55555555-5555-5555-5555-555555555551';
  const mathSubjectId = '55555555-5555-5555-5555-555555555552';
  const scienceSubjectId = '55555555-5555-5555-5555-555555555553';

  beforeEach(() => {
    vi.clearAllMocks();

    examRepository.findExamById.mockResolvedValue({
      id: examId,
      schoolId,
      name: 'Mid Term Exam',
      status: 'DRAFT',
      classId,
      sectionId,
      subjectsConfig: [
        { subjectId: tamilSubjectId, subjectName: 'Tamil', maxMarks: 100, passMarks: 35 },
        { subjectId: mathSubjectId, subjectName: 'Mathematics', maxMarks: 100, passMarks: 35 }
      ]
    });
    examRepository.updateExam.mockResolvedValue({
      id: examId,
      schoolId,
      name: 'Mid Term Exam',
      status: 'PUBLISHED',
      classId,
      sectionId,
      subjectsConfig: [
        { subjectId: tamilSubjectId, subjectName: 'Tamil', maxMarks: 100, passMarks: 35 },
        { subjectId: mathSubjectId, subjectName: 'Mathematics', maxMarks: 100, passMarks: 35 }
      ]
    });

    prisma.assessment.findMany.mockResolvedValue([
      { classId, sectionId, subjectId: tamilSubjectId },
      { classId, sectionId, subjectId: mathSubjectId }
    ]);
    resolveClassTeachersForStudent.mockResolvedValue(['staff-class-incharge']);
    prisma.staffProfile.findMany.mockResolvedValue([
      { id: 'staff-class-incharge', userId: 'user-class-incharge', assignedClassId: classId, customData: {} },
      { id: 'staff-tamil', userId: 'user-tamil', assignedClassId: null, customData: {} },
      { id: 'staff-math', userId: 'user-math', assignedClassId: null, customData: { assignments: { assignedSubjectIds: [mathSubjectId], subjectClassIds: [sectionId] } } },
      { id: 'staff-science-unrelated', userId: 'user-science', assignedClassId: null, customData: {} }
    ]);
    prisma.timetablePeriod.findMany.mockResolvedValue([
      { classId, sectionId, subjectId: tamilSubjectId, teacherId: 'staff-tamil' },
      { classId, sectionId, subjectId: scienceSubjectId, teacherId: 'staff-science-unrelated' }
    ]);
    prisma.class.findMany.mockResolvedValue([{ id: classId, name: 'X' }]);
    prisma.section.findMany.mockResolvedValue([{ id: sectionId, name: 'Section A' }]);
    prisma.notification.createMany.mockResolvedValue({ count: 3 });
  });

  it('notifies class incharge and matching subject teachers when exam is published for staff entry', async () => {
    await examService.updateExamStatus(schoolId, examId, 'PUBLISHED', 'admin-user-1');

    expect(prisma.notification.createMany).toHaveBeenCalledTimes(1);
    const callData = prisma.notification.createMany.mock.calls[0][0].data;
    const recipientIds = callData.map((d) => d.userId).sort();

    expect(recipientIds).toEqual(['user-class-incharge', 'user-math', 'user-tamil']);
    expect(callData.every((d) => d.type === 'exam_published' && d.read === false)).toBe(true);
    expect(callData[0].message).toContain('Mid Term Exam');
    expect(callData[0].message).toContain('X - Section A');
  });

  it('does not notify teachers when exam is reverted to DRAFT', async () => {
    examRepository.findExamById.mockResolvedValue({
      id: examId,
      schoolId,
      name: 'Mid Term Exam',
      status: 'PUBLISHED',
      classId,
      sectionId
    });
    examRepository.updateExam.mockResolvedValue({
      id: examId,
      schoolId,
      name: 'Mid Term Exam',
      status: 'DRAFT',
      classId,
      sectionId
    });

    await examService.updateExamStatus(schoolId, examId, 'DRAFT', 'admin-user-1');

    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });
});
