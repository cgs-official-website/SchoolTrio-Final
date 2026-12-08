import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAssessment, listAssessments, deleteAssessment } from './assessment.service.js';
import * as assessmentRepository from './assessment.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { ConflictError } from '../../utils/app-error.js';

vi.mock('./assessment.repository.js', () => ({
  findAssessments: vi.fn(),
  findAssessmentById: vi.fn(),
  createAssessment: vi.fn(),
  updateAssessment: vi.fn(),
  deleteAssessment: vi.fn(),
  countAssessmentGrades: vi.fn(),
  verifyClassExists: vi.fn(),
  verifySectionExists: vi.fn(),
  verifyExamExists: vi.fn(),
  verifySubjectExists: vi.fn()
}));

vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn()
}));

vi.mock('../parents/parent.repository.js', () => ({
  findChildrenByParentUserId: vi.fn()
}));

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    examination: { findFirst: vi.fn() },
    class: { findMany: vi.fn() }
  }
}));

vi.mock('../../utils/teacher-scope.js', () => ({
  isTeacherActor: vi.fn(() => true),
  getTeacherScope: vi.fn(),
  getAssessmentAccess: vi.fn(),
  buildScopeFilter: vi.fn(() => [{ classId: 'class-1' }]),
  summarizeClasses: vi.fn()
}));

import { getTeacherScope, getAssessmentAccess } from '../../utils/teacher-scope.js';

describe('Assessment Service - Creator Attribution & Audit Logging', () => {
  const schoolId = 'school-1';
  const actor = {
    id: 'user-mahima',
    email: 'mahimajovitha.s@springmount.co.in',
    systemRole: 'TEACHER',
    staffProfile: { id: 'staff-mahima', name: 'Mahima Jovitha' }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getTeacherScope.mockResolvedValue({
      headedUnits: [],
      teachingUnits: [{ classId: 'class-1', sectionId: 'sec-a', subjectId: 'sub-eng' }]
    });
    getAssessmentAccess.mockReturnValue({ isClassTeacher: false, canEdit: true, canView: true });
    assessmentRepository.verifyClassExists.mockResolvedValue({ id: 'class-1', name: 'I' });
    assessmentRepository.verifySectionExists.mockResolvedValue({ id: 'sec-a', name: 'A' });
    assessmentRepository.verifySubjectExists.mockResolvedValue({ id: 'sub-eng', name: 'English' });
    createAuditLog.mockResolvedValue({ id: 'audit-1' });
  });

  it('persists createdById, writes canonical AuditLog fields, and returns createdByName on create', async () => {
    assessmentRepository.createAssessment.mockResolvedValue({
      id: 'assess-1',
      schoolId,
      title: 'chapter 3',
      classId: 'class-1',
      sectionId: 'sec-a',
      subjectId: 'sub-eng',
      totalMarks: 100,
      createdById: actor.id,
      createdBy: {
        id: actor.id,
        email: actor.email,
        systemRole: 'TEACHER',
        staffProfile: { id: 'staff-mahima', name: 'Mahima Jovitha' }
      },
      _count: { assessmentGrades: 0 }
    });

    const result = await createAssessment(
      schoolId,
      { title: 'chapter 3', classId: 'class-1', sectionId: 'sec-a', subjectId: 'sub-eng', totalMarks: 100 },
      actor
    );

    expect(assessmentRepository.createAssessment).toHaveBeenCalledWith(
      schoolId,
      expect.objectContaining({ createdById: actor.id })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        schoolId,
        entityType: 'Assessment',
        entityId: 'assess-1',
        actionPerformed: 'CREATE_ASSESSMENT',
        userName: 'Mahima Jovitha',
        userRole: 'TEACHER'
      })
    );
    expect(result.createdByName).toBe('Mahima Jovitha');
  });

  it('attaches createdByName in listAssessments from staffProfile.name or email fallback', async () => {
    assessmentRepository.findAssessments.mockResolvedValue({
      items: [
        {
          id: 'a-1',
          classId: 'class-1',
          createdBy: { id: 'u1', email: 'mahima@school.in', staffProfile: { name: 'Mahima Jovitha' } },
          _count: { assessmentGrades: 1 }
        },
        {
          id: 'a-2',
          classId: 'class-1',
          createdBy: { id: 'u2', email: 'admin@school.in', staffProfile: null },
          _count: { assessmentGrades: 0 }
        },
        {
          id: 'a-3',
          classId: 'class-1',
          createdBy: null,
          _count: { assessmentGrades: 0 }
        }
      ],
      total: 3,
      page: 1,
      limit: 20,
      totalPages: 1
    });

    const { assessments } = await listAssessments(schoolId, {}, actor);

    expect(assessments.map((a) => a.createdByName)).toEqual([
      'Mahima Jovitha',
      'admin@school.in',
      null
    ]);
  });

  it('rejects deleting an assessment that already has grades recorded and logs audit on clean delete', async () => {
    assessmentRepository.findAssessmentById.mockResolvedValue({
      id: 'assess-1',
      title: 'chapter 3',
      classId: 'class-1',
      sectionId: 'sec-a',
      subjectId: 'sub-eng',
      totalMarks: 100
    });
    assessmentRepository.countAssessmentGrades.mockResolvedValueOnce(1);

    await expect(deleteAssessment(schoolId, 'assess-1', actor)).rejects.toThrow(ConflictError);
    expect(assessmentRepository.deleteAssessment).not.toHaveBeenCalled();

    assessmentRepository.countAssessmentGrades.mockResolvedValueOnce(0);
    assessmentRepository.deleteAssessment.mockResolvedValue({ id: 'assess-1' });

    await deleteAssessment(schoolId, 'assess-1', actor);

    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        schoolId,
        entityType: 'Assessment',
        entityId: 'assess-1',
        actionPerformed: 'DELETE_ASSESSMENT',
        userName: 'Mahima Jovitha'
      })
    );
  });
});
