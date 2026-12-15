import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clearAssessmentGrades, deleteAssessmentGrade, listStudentAssessmentGrades } from './assessment-grade.service.js';
import * as assessmentGradeRepository from './assessment-grade.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { realtimeService } from '../../services/realtime.service.js';
import { ForbiddenError } from '../../utils/app-error.js';
import { getTeacherScope, getAssessmentAccess } from '../../utils/teacher-scope.js';
import { findParentByUserId, findParentStudentLink } from '../parents/parent.repository.js';

vi.mock('./assessment-grade.repository.js', () => ({
  findAssessmentForGradeOperation: vi.fn(),
  findGrade: vi.fn(),
  findGradesByStudent: vi.fn(),
  deleteGrade: vi.fn(),
  countGradesForAssessment: vi.fn(),
  deleteAllGradesForAssessment: vi.fn(),
  updateAssessmentStatus: vi.fn(),
  executeInTransaction: vi.fn(async (cb) => cb({}))
}));

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    examination: { findFirst: vi.fn() }
  }
}));

vi.mock('../../services/realtime.service.js', () => ({
  realtimeService: { emitToSchool: vi.fn() }
}));

vi.mock('../parents/parent.repository.js', () => ({
  findParentByUserId: vi.fn(),
  findParentStudentLink: vi.fn()
}));

vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn()
}));

vi.mock('../../utils/teacher-scope.js', () => ({
  isTeacherActor: vi.fn(() => true),
  getTeacherScope: vi.fn(),
  getAssessmentAccess: vi.fn()
}));

describe('Assessment Grade Service - Clear All Marks & Status Reset', () => {
  const schoolId = 'school-1';
  const assessmentId = 'assess-1';
  const teacherActor = {
    id: 'user-mahima',
    email: 'mahimajovitha.s@springmount.co.in',
    systemRole: 'TEACHER',
    staffProfile: { id: 'staff-mahima', name: 'Mahima Jovitha' }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.examination.findFirst.mockResolvedValue(null);
    getTeacherScope.mockResolvedValue({
      headedUnits: [],
      teachingUnits: [{ classId: 'class-1', sectionId: 'sec-a', subjectId: 'sub-eng' }]
    });
    getAssessmentAccess.mockReturnValue({ isClassTeacher: false, canEdit: true, canView: true });
    assessmentGradeRepository.executeInTransaction.mockImplementation(async (cb) => cb({}));
    createAuditLog.mockResolvedValue({ id: 'audit-1' });
  });

  it('clears all recorded grades, resets status to PENDING, emits marks:updated, and logs audit', async () => {
    assessmentGradeRepository.findAssessmentForGradeOperation.mockResolvedValue({
      id: assessmentId,
      schoolId,
      classId: 'class-1',
      sectionId: 'sec-a',
      subjectId: 'sub-eng',
      examId: null,
      status: 'IN_PROGRESS'
    });
    assessmentGradeRepository.deleteAllGradesForAssessment.mockResolvedValue({ count: 5 });

    const res = await clearAssessmentGrades(schoolId, assessmentId, teacherActor);

    expect(assessmentGradeRepository.deleteAllGradesForAssessment).toHaveBeenCalledWith(
      schoolId,
      assessmentId,
      expect.any(Object)
    );
    expect(assessmentGradeRepository.updateAssessmentStatus).toHaveBeenCalledWith(
      schoolId,
      assessmentId,
      'PENDING',
      expect.any(Object)
    );
    expect(realtimeService.emitToSchool).toHaveBeenCalledWith(
      schoolId,
      'marks:updated',
      expect.objectContaining({ assessmentId, count: 0, status: 'PENDING' })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        schoolId,
        entityType: 'AssessmentGrade',
        entityId: assessmentId,
        actionPerformed: 'CLEAR_ASSESSMENT_GRADES',
        userName: 'Mahima Jovitha'
      })
    );
    expect(res).toEqual({
      message: 'All assessment marks cleared successfully',
      assessmentId,
      deletedCount: 5,
      status: 'PENDING'
    });
  });

  it('blocks teachers from clearing marks on LOCKED assessments or FINALIZED exams', async () => {
    assessmentGradeRepository.findAssessmentForGradeOperation.mockResolvedValue({
      id: assessmentId,
      schoolId,
      classId: 'class-1',
      sectionId: 'sec-a',
      subjectId: 'sub-eng',
      examId: 'exam-1',
      status: 'LOCKED'
    });
    prisma.examination.findFirst.mockResolvedValue({ id: 'exam-1', status: 'FINALIZED' });

    await expect(clearAssessmentGrades(schoolId, assessmentId, teacherActor)).rejects.toThrow(ForbiddenError);
    expect(assessmentGradeRepository.deleteAllGradesForAssessment).not.toHaveBeenCalled();
  });

  it('blocks unauthorized teachers (e.g. non-subject class teacher) from clearing marks', async () => {
    assessmentGradeRepository.findAssessmentForGradeOperation.mockResolvedValue({
      id: assessmentId,
      schoolId,
      classId: 'class-1',
      sectionId: 'sec-a',
      subjectId: 'sub-math',
      examId: null,
      status: 'IN_PROGRESS'
    });
    getAssessmentAccess.mockReturnValue({ isClassTeacher: true, canEdit: false, canView: true });

    await expect(clearAssessmentGrades(schoolId, assessmentId, teacherActor)).rejects.toThrow(ForbiddenError);
    expect(assessmentGradeRepository.deleteAllGradesForAssessment).not.toHaveBeenCalled();
  });

  it('resets status to PENDING when deleteAssessmentGrade removes the last remaining grade', async () => {
    assessmentGradeRepository.findAssessmentForGradeOperation.mockResolvedValue({
      id: assessmentId,
      schoolId,
      classId: 'class-1',
      sectionId: 'sec-a',
      subjectId: 'sub-eng',
      examId: null,
      status: 'IN_PROGRESS'
    });
    assessmentGradeRepository.findGrade.mockResolvedValue({
      id: 'grade-1',
      marksObtained: 95
    });
    assessmentGradeRepository.countGradesForAssessment.mockResolvedValue(0);

    const res = await deleteAssessmentGrade(schoolId, assessmentId, 'student-1', teacherActor);

    expect(assessmentGradeRepository.deleteGrade).toHaveBeenCalledWith(
      schoolId,
      assessmentId,
      'student-1',
      expect.any(Object)
    );
    expect(assessmentGradeRepository.updateAssessmentStatus).toHaveBeenCalledWith(
      schoolId,
      assessmentId,
      'PENDING',
      expect.any(Object)
    );
    expect(res.status).toBe('PENDING');
  });

  it('lists student assessment grades in one batch for an authorized parent and filters published exams', async () => {
    const parentActor = { id: 'user-parent-1', systemRole: 'PARENT' };
    findParentByUserId.mockResolvedValue({ id: 'parent-1' });
    findParentStudentLink.mockResolvedValue({ id: 'link-1' });
    assessmentGradeRepository.findGradesByStudent.mockResolvedValue([
      {
        id: 'grade-1',
        schoolId,
        assessmentId,
        studentId: 'student-1',
        marksObtained: 88,
        isAbsent: false,
        isExempt: false,
        remarks: null,
        grade: 'A',
        createdAt: new Date('2026-12-01'),
        updatedAt: new Date('2026-12-01'),
        assessment: {
          id: assessmentId,
          title: 'Unit Test 1',
          totalMarks: 100,
          passingMarks: 35,
          date: '2026-12-01',
          createdAt: new Date('2026-12-01'),
          classId: 'class-1',
          sectionId: 'sec-a',
          subjectId: 'sub-eng',
          examId: null
        }
      }
    ]);

    const res = await listStudentAssessmentGrades(schoolId, 'student-1', { classId: 'class-1', limit: 100 }, parentActor);

    expect(findParentStudentLink).toHaveBeenCalledWith(schoolId, 'student-1', 'parent-1');
    expect(assessmentGradeRepository.findGradesByStudent).toHaveBeenCalledWith(schoolId, 'student-1', {
      classId: 'class-1',
      publishedExamsOnly: true,
      limit: 100
    });
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      assessmentId,
      studentId: 'student-1',
      marksObtained: 88,
      assessment: expect.objectContaining({ id: assessmentId, title: 'Unit Test 1', totalMarks: 100 })
    });
  });

  it('rejects parent access to unlinked student grades in listStudentAssessmentGrades', async () => {
    const parentActor = { id: 'user-parent-1', systemRole: 'PARENT' };
    findParentByUserId.mockResolvedValue({ id: 'parent-1' });
    findParentStudentLink.mockResolvedValue(null);

    await expect(
      listStudentAssessmentGrades(schoolId, 'student-other', {}, parentActor)
    ).rejects.toThrow(ForbiddenError);
    expect(assessmentGradeRepository.findGradesByStudent).not.toHaveBeenCalled();
  });
});
