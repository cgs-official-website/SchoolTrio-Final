import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import * as substitutionService from './substitution.service.js';
import * as substitutionRepository from './substitution.repository.js';
import substitutionRoutes from './substitution.routes.js';
import * as settingsService from '../settings/settings.service.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { prisma } from '../../database/prisma.client.js';
import * as rbacService from '../rbac/rbac.service.js';
import * as accessScope from '../../utils/access-scope.js';

vi.mock('./substitution.repository.js');
vi.mock('../settings/settings.service.js', () => ({
  getSubstitutionMaxPeriodsPerDay: vi.fn().mockResolvedValue(7)
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../rbac/rbac.service.js', () => ({
  isModuleApprovedForSchool: vi.fn().mockResolvedValue(true),
  getUserEffectivePermissions: vi.fn().mockResolvedValue({})
}));
vi.mock('../../utils/access-scope.js', async () => {
  const actual = await vi.importActual('../../utils/access-scope.js');
  return {
    ...actual,
    getAccessContext: vi.fn().mockResolvedValue({ hasAnyRole: false, hasAdminPanelRole: false })
  };
});
vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    timetablePeriod: {
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn()
    }
  }
}));
vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    const rawActor = req.headers['x-test-actor'] ? JSON.parse(req.headers['x-test-actor']) : null;
    req.auth = rawActor;
    req.user = rawActor;
    next();
  }
}));
vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    const actor = req.auth || req.user;
    req.tenant = { schoolId: actor?.schoolId };
    next();
  }
}));

describe('Substitution Module (Phase 3) - Availability, Suggest, Assign, Update & Concurrency', () => {
  const schoolA = '11111111-1111-4111-8111-111111111111';
  const schoolB = '99999999-9999-4999-8999-999999999999';
  const leaveId = '22222222-2222-4222-8222-222222222222';
  const absentTeacherId = '33333333-3333-4333-8333-333333333301';
  const teacherAId = '33333333-3333-4333-8333-333333333302';
  const teacherBId = '33333333-3333-4333-8333-333333333303';
  const classId = '55555555-5555-4555-8555-555555555555';
  const sectionId = '66666666-6666-4666-8666-666666666666';
  const subjectMath = '77777777-7777-4777-8777-777777777701';
  const subjectSci = '77777777-7777-4777-8777-777777777702';
  const subRow1Id = '88888888-8888-4888-8888-888888888801';
  const subRow2Id = '88888888-8888-4888-8888-888888888802';
  const subRow3Id = '88888888-8888-4888-8888-888888888803';
  const adminActor = { id: 'admin-user-1', schoolId: schoolA, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', name: 'Principal' };

  const targetDate = '2026-12-14'; // Monday (dayOfWeek = 1)
  const slot1 = {
    classId,
    sectionId,
    subjectId: subjectMath,
    periodNumber: 1,
    startTime: '09:00',
    endTime: '09:45'
  };

  function makeTeacher(id, name, { employeeId = 'EMP', staffType = 'teaching', status = 'Active', isActive = true, subjectIds = [subjectMath] } = {}) {
    return {
      id,
      schoolId: schoolA,
      userId: `user-${id}`,
      employeeId,
      name,
      staffType,
      status,
      designation: 'Teacher',
      customData: { assignments: { assignedSubjectIds: subjectIds } },
      user: { isActive }
    };
  }

  function makeSubRow(id, overrides = {}) {
    return {
      id,
      schoolId: schoolA,
      leaveApplicationId: leaveId,
      timetablePeriodId: 'tp-1',
      date: targetDate,
      absentTeacherId,
      substituteTeacherId: null,
      classId,
      sectionId,
      subjectId: subjectMath,
      periodNumber: 1,
      startTime: '09:00',
      endTime: '09:45',
      status: 'PENDING',
      assignmentType: null,
      assignedBy: null,
      assignedAt: null,
      leaveApplication: { id: leaveId, schoolId: schoolA, applicantId: absentTeacherId, status: 'Approved' },
      class: { id: classId, name: '10' },
      section: { id: sectionId, name: 'A' },
      subject: { id: subjectMath, name: 'Mathematics', code: 'MATH' },
      substituteTeacher: null,
      ...overrides
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    settingsService.getSubstitutionMaxPeriodsPerDay.mockResolvedValue(7);
    substitutionRepository.runTransaction.mockImplementation(async (cb) => cb({ __isTx: true }));
    substitutionRepository.lockSubstitutionRowsAndLeaves.mockResolvedValue();
    substitutionRepository.acquireSubstituteAdvisoryLocks.mockResolvedValue();
    substitutionRepository.findStaffCandidates.mockResolvedValue([
      makeTeacher(teacherAId, 'Anita', { employeeId: 'E02' }),
      makeTeacher(teacherBId, 'Bala', { employeeId: 'E03' }),
      makeTeacher(absentTeacherId, 'Absent Teacher', { employeeId: 'E01' })
    ]);
    substitutionRepository.findSchoolTimetablePeriods.mockResolvedValue([]);
    substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValue([]);
    substitutionRepository.findApprovedLeavesOverlappingRange.mockResolvedValue([]);
    substitutionRepository.findTemplatePeriodTiming.mockResolvedValue(null);
    substitutionRepository.findTeacherTimetablePeriods.mockResolvedValue([]);
  });

  describe('Pure Ranking & Greedy Batch Suggestion', () => {
    it('rankEligibleCandidates follows strict priority: class staff > subjectMatch > dailyWorkload > weeklySubs > name/id', () => {
      const candidates = [
        {
          teacherId: 't-mismatch',
          name: 'Aaron',
          metrics: { subjectMatch: false, teachesSameClass: true, regularPeriodsThatDay: 0, substitutionsThatDay: 0, substitutionsThisWeek: 0 }
        },
        {
          teacherId: 't-heavy-load',
          name: 'Beta',
          metrics: { subjectMatch: true, teachesSameClass: true, regularPeriodsThatDay: 4, substitutionsThatDay: 1, substitutionsThisWeek: 0 }
        },
        {
          teacherId: 't-week-more',
          name: 'Cathy',
          metrics: { subjectMatch: true, teachesSameClass: true, regularPeriodsThatDay: 2, substitutionsThatDay: 0, substitutionsThisWeek: 3 }
        },
        {
          teacherId: 't-best-z',
          name: 'Zara',
          metrics: { subjectMatch: true, teachesSameClass: true, regularPeriodsThatDay: 2, substitutionsThatDay: 0, substitutionsThisWeek: 1 }
        },
        {
          teacherId: 't-best-a',
          name: 'Asha',
          metrics: { subjectMatch: true, teachesSameClass: true, regularPeriodsThatDay: 2, substitutionsThatDay: 0, substitutionsThisWeek: 1 }
        },
        {
          teacherId: 't-subj-no-class',
          name: 'Deepa',
          metrics: { subjectMatch: true, teachesSameClass: false, regularPeriodsThatDay: 0, substitutionsThatDay: 0, substitutionsThisWeek: 0 }
        }
      ];

      const ranked = substitutionService.rankEligibleCandidates(candidates);
      expect(ranked.map((c) => c.teacherId)).toEqual([
        't-best-a',
        't-best-z',
        't-week-more',
        't-heavy-load',
        't-mismatch',
        't-subj-no-class'
      ]);
    });

    it('greedy suggestSubstitutions prevents overlapping recommendations, spreads batch load, ignores PUBLISHED/CANCELLED, and never persists', async () => {
      substitutionRepository.findLeaveById.mockResolvedValueOnce({
        id: leaveId,
        schoolId: schoolA,
        applicantId: absentTeacherId,
        status: 'Approved'
      });
      substitutionRepository.findTeachingStaffById.mockResolvedValueOnce({
        id: absentTeacherId,
        name: 'Absent'
      });
      // Row 1 & Row 2 overlap on Period 1; Row 3 is Period 2; Row 4 is PUBLISHED (ignored); Row 5 is CANCELLED (ignored)
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValueOnce([
        makeSubRow(subRow1Id, { periodNumber: 1, startTime: '09:00', endTime: '09:45', status: 'PENDING' }),
        makeSubRow(subRow2Id, { periodNumber: 1, startTime: '09:15', endTime: '10:00', status: 'ASSIGNED' }),
        makeSubRow(subRow3Id, { periodNumber: 2, startTime: '10:30', endTime: '11:15', status: 'PENDING' }),
        makeSubRow('88888888-8888-4888-8888-888888888804', { periodNumber: 3, status: 'PUBLISHED' }),
        makeSubRow('88888888-8888-4888-8888-888888888805', { periodNumber: 4, status: 'CANCELLED' })
      ]);
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([
        makeTeacher(teacherAId, 'Anita', { subjectIds: [subjectMath] }),
        makeTeacher(teacherBId, 'Bala', { subjectIds: [subjectMath] })
      ]);

      const res = await substitutionService.suggestSubstitutions(schoolA, { leaveId });

      expect(res.suggestions).toHaveLength(3);
      // Row 1 (P1) recommends Anita; Row 2 overlaps P1 so Anita MUST NOT be recommended -> Bala!
      expect(res.suggestions[0].recommendedTeacherId).toBe(teacherAId);
      expect(res.suggestions[1].recommendedTeacherId).toBe(teacherBId);
      // Both have been picked 1 time now; stable tie-break picks Anita for Row 3 (not blindly same teacher for overlapping P1!)
      expect(res.suggestions[2].recommendedTeacherId).toBe(teacherAId);
      expect(substitutionRepository.updateSubstitutionAssignment).not.toHaveBeenCalled();
    });
  });

  describe('evaluateCandidate Single Source of Truth (One Test Per Rule)', () => {
    it('hard-blocks IS_ABSENT_TEACHER', async () => {
      const res = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: absentTeacherId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(res.eligible).toBe(false);
      expect(res.hardBlocks.map((b) => b.code)).toContain('IS_ABSENT_TEACHER');
    });

    it('hard-blocks NOT_TEACHING for non-teaching staff', async () => {
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([
        makeTeacher(teacherAId, 'Clerk', { staffType: 'non-teaching' })
      ]);
      const res = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(res.eligible).toBe(false);
      expect(res.hardBlocks.map((b) => b.code)).toContain('NOT_TEACHING');
    });

    it('hard-blocks INACTIVE for StaffProfile.status=Inactive or User.isActive=false', async () => {
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([
        makeTeacher(teacherAId, 'Retired', { status: 'Inactive', isActive: true })
      ]);
      const res1 = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(res1.eligible).toBe(false);
      expect(res1.hardBlocks.map((b) => b.code)).toContain('INACTIVE');

      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([
        makeTeacher(teacherAId, 'DisabledUser', { status: 'Active', isActive: false })
      ]);
      const res2 = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(res2.eligible).toBe(false);
      expect(res2.hardBlocks.map((b) => b.code)).toContain('INACTIVE');
    });

    it('hard-blocks ON_APPROVED_LEAVE only for Approved leaves (Pending/Rejected/Cancelled returned leaves do not block)', async () => {
      // Pending/Rejected/Cancelled do not appear in Approved query or don't block
      substitutionRepository.findStaffCandidates.mockResolvedValue([makeTeacher(teacherAId, 'Anita')]);
      substitutionRepository.findApprovedLeavesOverlappingRange.mockResolvedValueOnce([
        { id: 'l-pen', applicantId: teacherAId, startDate: targetDate, endDate: targetDate, status: 'Pending' },
        { id: 'l-rej', applicantId: teacherAId, startDate: targetDate, endDate: targetDate, status: 'Rejected' },
        { id: 'l-can', applicantId: teacherAId, startDate: targetDate, endDate: targetDate, status: 'Cancelled' }
      ]);
      const allowed = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(allowed.eligible).toBe(true);

      substitutionRepository.findApprovedLeavesOverlappingRange.mockResolvedValueOnce([
        { id: 'l-app', applicantId: teacherAId, startDate: '2026-12-13', endDate: '2026-12-15', status: 'Approved' }
      ]);
      const blocked = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(blocked.eligible).toBe(false);
      expect(blocked.hardBlocks.map((b) => b.code)).toContain('ON_APPROVED_LEAVE');
    });

    it('hard-blocks REGULAR_CLASS_CONFLICT on same periodNumber', async () => {
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([makeTeacher(teacherAId, 'Anita')]);
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([
        { id: 'tp-1', teacherId: teacherAId, classId: 'c-other', sectionId: null, dayOfWeek: 1, periodNumber: 1, startTime: '09:00', endTime: '09:45' }
      ]);
      const res = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(res.eligible).toBe(false);
      expect(res.hardBlocks.map((b) => b.code)).toContain('REGULAR_CLASS_CONFLICT');
    });

    it('hard-blocks REGULAR_CLASS_CONFLICT on time overlap with a DIFFERENT periodNumber, allows back-to-back', async () => {
      substitutionRepository.findStaffCandidates.mockResolvedValue([makeTeacher(teacherAId, 'Anita')]);
      // Slot is Period 1 (09:00-09:45). Teacher has Period 2 at 09:30-10:15 -> overlapping!
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([
        { id: 'tp-2', teacherId: teacherAId, classId: 'c-other', sectionId: null, dayOfWeek: 1, periodNumber: 2, startTime: '09:30', endTime: '10:15' }
      ]);
      const overlapRes = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(overlapRes.eligible).toBe(false);
      expect(overlapRes.hardBlocks.map((b) => b.code)).toContain('REGULAR_CLASS_CONFLICT');

      // Back-to-back Period 2 at 09:45-10:30 -> NOT conflicting!
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([
        { id: 'tp-2', teacherId: teacherAId, classId, sectionId, dayOfWeek: 1, periodNumber: 2, startTime: '09:45', endTime: '10:30' }
      ]);
      const b2bRes = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(b2bRes.eligible).toBe(true);
      expect(b2bRes.metrics.teachesSameClass).toBe(true);
    });

    it('hard-blocks SUBSTITUTION_CONFLICT on active substitution while CANCELLED does not block', async () => {
      substitutionRepository.findStaffCandidates.mockResolvedValue([makeTeacher(teacherAId, 'Anita')]);
      substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValueOnce([
        { id: 'sub-can', date: targetDate, substituteTeacherId: teacherAId, periodNumber: 1, startTime: '09:00', endTime: '09:45', status: 'CANCELLED' }
      ]);
      const canRes = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(canRes.eligible).toBe(true);

      substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValueOnce([
        { id: 'sub-act', date: targetDate, substituteTeacherId: teacherAId, periodNumber: 1, startTime: '09:00', endTime: '09:45', status: 'ASSIGNED' }
      ]);
      const actRes = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(actRes.eligible).toBe(false);
      expect(actRes.hardBlocks.map((b) => b.code)).toContain('SUBSTITUTION_CONFLICT');
    });

    it('enforces WORKLOAD_EXCEEDED using custom setting maxPeriodsPerDay and emits HIGH_WORKLOAD warning at max-1', async () => {
      settingsService.getSubstitutionMaxPeriodsPerDay.mockResolvedValue(3);
      substitutionRepository.findStaffCandidates.mockResolvedValue([makeTeacher(teacherAId, 'Anita')]);

      // 1 regular + 1 active sub + 1 new = 3 (<= 3 allowed, >= 2 triggers HIGH_WORKLOAD)
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([
        { id: 'tp-5', teacherId: teacherAId, classId: 'c1', dayOfWeek: 1, periodNumber: 5, startTime: '13:00', endTime: '13:45' }
      ]);
      substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValueOnce([
        { id: 'sub-6', date: targetDate, substituteTeacherId: teacherAId, periodNumber: 6, startTime: '14:00', endTime: '14:45', status: 'PUBLISHED' }
      ]);
      const atCap = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(atCap.eligible).toBe(true);
      expect(atCap.warnings.map((w) => w.code)).toContain('HIGH_WORKLOAD');

      // 2 regular + 1 active sub + 1 new = 4 (> 3 -> WORKLOAD_EXCEEDED)
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([
        { id: 'tp-5', teacherId: teacherAId, classId: 'c1', dayOfWeek: 1, periodNumber: 5, startTime: '13:00', endTime: '13:45' },
        { id: 'tp-7', teacherId: teacherAId, classId: 'c1', dayOfWeek: 1, periodNumber: 7, startTime: '15:00', endTime: '15:45' }
      ]);
      substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValueOnce([
        { id: 'sub-6', date: targetDate, substituteTeacherId: teacherAId, periodNumber: 6, startTime: '14:00', endTime: '14:45', status: 'PUBLISHED' }
      ]);
      const overCap = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(overCap.eligible).toBe(false);
      expect(overCap.hardBlocks.map((b) => b.code)).toContain('WORKLOAD_EXCEEDED');
    });

    it('emits SUBJECT_MISMATCH as soft warning only (still eligible) and NOT_IN_SCHOOL for cross-tenant teacher', async () => {
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([
        makeTeacher(teacherAId, 'ScienceTeacher', { subjectIds: [subjectSci] })
      ]);
      const mismatchRes = await substitutionService.evaluateCandidate({
        schoolId: schoolA,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(mismatchRes.eligible).toBe(true);
      expect(mismatchRes.metrics.subjectMatch).toBe(false);
      expect(mismatchRes.warnings.map((w) => w.code)).toContain('SUBJECT_MISMATCH');

      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([]);
      const crossTenant = await substitutionService.evaluateCandidate({
        schoolId: schoolB,
        candidateId: teacherAId,
        date: targetDate,
        slot: slot1,
        absentTeacherId
      });
      expect(crossTenant.eligible).toBe(false);
      expect(crossTenant.hardBlocks[0].code).toBe('NOT_IN_SCHOOL');
    });
  });

  describe('Endpoints: available-teachers, assign, update, concurrency & RBAC', () => {
    it('available-teachers returns split ranked eligible & ineligible with reasons, plus NO_TEACHER_AVAILABLE warning when empty', async () => {
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(makeSubRow(subRow1Id));
      const res = await substitutionService.getAvailableTeachers(schoolA, { substitutionId: subRow1Id });
      expect(res.eligible.map((t) => t.teacherId)).toEqual([teacherAId, teacherBId]);
      expect(res.ineligible.map((t) => t.teacherId)).toEqual([absentTeacherId]);
      expect(res.ineligible[0].hardBlocks[0].code).toBe('IS_ABSENT_TEACHER');
      expect(res.warnings).toEqual([]);

      // When only absent teacher exists -> eligible empty, HTTP 200 payload includes NO_TEACHER_AVAILABLE
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(makeSubRow(subRow1Id));
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([
        makeTeacher(absentTeacherId, 'Absent Teacher')
      ]);
      const emptyRes = await substitutionService.getAvailableTeachers(schoolA, { substitutionId: subRow1Id });
      expect(emptyRes.eligible).toEqual([]);
      expect(emptyRes.warnings).toEqual([
        expect.objectContaining({ code: 'NO_TEACHER_AVAILABLE' })
      ]);
    });

    it('assignSubstitutions enforces server-decided assignmentType, atomic batch rollback, and status/leave guards', async () => {
      const row1 = makeSubRow(subRow1Id, { periodNumber: 1, startTime: '09:00', endTime: '09:45' });
      const row2 = makeSubRow(subRow2Id, { periodNumber: 2, startTime: '10:30', endTime: '11:15' });
      substitutionRepository.findSubstitutionsByIds.mockResolvedValue([row1, row2]);

      // Build 7 candidates where candidate 'teacher-rank6' ranks #6 (workload higher than top 5) -> client lies useSuggestion=true -> server forces MANUAL!
      const manyTeachers = [
        makeTeacher('33333333-3333-4333-8333-333333333311', 'T1', { subjectIds: [subjectMath] }),
        makeTeacher('33333333-3333-4333-8333-333333333312', 'T2', { subjectIds: [subjectMath] }),
        makeTeacher('33333333-3333-4333-8333-333333333313', 'T3', { subjectIds: [subjectMath] }),
        makeTeacher('33333333-3333-4333-8333-333333333314', 'T4', { subjectIds: [subjectMath] }),
        makeTeacher('33333333-3333-4333-8333-333333333315', 'T5', { subjectIds: [subjectMath] }),
        makeTeacher('33333333-3333-4333-8333-333333333316', 'T6-NotMatch', { subjectIds: [subjectSci] })
      ];
      substitutionRepository.findStaffCandidates.mockResolvedValue(manyTeachers);
      substitutionRepository.updateSubstitutionAssignment.mockImplementation(async (_sId, id, data) =>
        makeSubRow(id, { ...data, substituteTeacher: { id: data.substituteTeacherId, name: 'Mock', employeeId: 'E' } })
      );

      const assignRes = await substitutionService.assignSubstitutions(
        schoolA,
        {
          assignments: [
            { substitutionId: subRow1Id, substituteTeacherId: manyTeachers[0].id, useSuggestion: true }, // genuinely top 5 -> AUTO_SUGGESTED
            { substitutionId: subRow2Id, substituteTeacherId: manyTeachers[5].id, useSuggestion: true }  // lied (#6 mismatch) -> MANUAL
          ]
        },
        adminActor
      );

      expect(assignRes.assignedCount).toBe(2);
      expect(assignRes.assignments[0].assignmentType).toBe('AUTO_SUGGESTED');
      expect(assignRes.assignments[0].status).toBe('ASSIGNED');
      expect(assignRes.assignments[0].assignedBy).toBe(adminActor.id);
      expect(assignRes.assignments[1].assignmentType).toBe('MANUAL');
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ actionPerformed: 'ASSIGN_SUBSTITUTE' })
      );

      // Atomic batch failure: same teacher in two overlapping slots in one batch -> nothing saved!
      vi.clearAllMocks();
      const overlapRow2 = makeSubRow(subRow2Id, { periodNumber: 1, startTime: '09:15', endTime: '10:00' });
      substitutionRepository.runTransaction.mockImplementation(async (cb) => cb({ __isTx: true }));
      substitutionRepository.findSubstitutionsByIds.mockResolvedValueOnce([row1, overlapRow2]);
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([manyTeachers[0]]);

      await expect(
        substitutionService.assignSubstitutions(
          schoolA,
          {
            assignments: [
              { substitutionId: subRow1Id, substituteTeacherId: manyTeachers[0].id },
              { substitutionId: subRow2Id, substituteTeacherId: manyTeachers[0].id }
            ]
          },
          adminActor
        )
      ).rejects.toMatchObject({ statusCode: 409, code: 'SUBSTITUTION_CONFLICT' });
      expect(substitutionRepository.updateSubstitutionAssignment).not.toHaveBeenCalled();

      // Rejects Pending/Rejected/Cancelled leave and PUBLISHED/CANCELLED rows with 409
      substitutionRepository.findSubstitutionsByIds.mockResolvedValueOnce([
        makeSubRow(subRow1Id, { leaveApplication: { id: leaveId, status: 'Cancelled' } })
      ]);
      await expect(
        substitutionService.assignSubstitutions(
          schoolA,
          { assignments: [{ substitutionId: subRow1Id, substituteTeacherId: manyTeachers[0].id }] },
          adminActor
        )
      ).rejects.toMatchObject({ statusCode: 409, code: 'LEAVE_NOT_APPROVED' });

      substitutionRepository.findSubstitutionsByIds.mockResolvedValueOnce([
        makeSubRow(subRow1Id, { status: 'PUBLISHED' })
      ]);
      await expect(
        substitutionService.assignSubstitutions(
          schoolA,
          { assignments: [{ substitutionId: subRow1Id, substituteTeacherId: manyTeachers[0].id }] },
          adminActor
        )
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'ROW_NOT_EDITABLE',
        message: 'Published assignments are changed in a later phase'
      });
    });

    it('concurrent assigns of same teacher/slot: one wins, second receives 409 SUBSTITUTE_ALREADY_BOOKED', async () => {
      const row1 = makeSubRow(subRow1Id, { periodNumber: 1 });
      const row2 = makeSubRow(subRow2Id, { periodNumber: 1 });
      substitutionRepository.findSubstitutionsByIds
        .mockResolvedValueOnce([row1])
        .mockResolvedValueOnce([row2]);
      substitutionRepository.findStaffCandidates.mockResolvedValue([makeTeacher(teacherAId, 'Anita')]);

      let uniqueSlotTaken = false;
      substitutionRepository.updateSubstitutionAssignment.mockImplementation(async (_sId, id, data) => {
        if (uniqueSlotTaken) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        uniqueSlotTaken = true;
        return makeSubRow(id, data);
      });

      const [r1, r2] = await Promise.allSettled([
        substitutionService.assignSubstitutions(
          schoolA,
          { assignments: [{ substitutionId: subRow1Id, substituteTeacherId: teacherAId }] },
          adminActor
        ),
        substitutionService.assignSubstitutions(
          schoolA,
          { assignments: [{ substitutionId: subRow2Id, substituteTeacherId: teacherAId }] },
          adminActor
        )
      ]);

      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toMatchObject({
        statusCode: 409,
        code: 'SUBSTITUTE_ALREADY_BOOKED'
      });
    });

    it('updateSubstitution supports changing substitute and clearing with null back to PENDING; blocks PUBLISHED/CANCELLED', async () => {
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(makeSubRow(subRow1Id, { status: 'PENDING' }));
      substitutionRepository.updateSubstitutionAssignment.mockResolvedValueOnce(
        makeSubRow(subRow1Id, { status: 'ASSIGNED', substituteTeacherId: teacherBId, assignmentType: 'MANUAL' })
      );

      const changed = await substitutionService.updateSubstitution(
        schoolA,
        subRow1Id,
        { substituteTeacherId: teacherBId },
        adminActor
      );
      expect(changed.status).toBe('ASSIGNED');
      expect(changed.substituteTeacherId).toBe(teacherBId);
      expect(changed.assignmentType).toBe('MANUAL');

      // Clear with null -> returns to PENDING
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(
        makeSubRow(subRow1Id, { status: 'ASSIGNED', substituteTeacherId: teacherBId })
      );
      substitutionRepository.updateSubstitutionAssignment.mockResolvedValueOnce(
        makeSubRow(subRow1Id, { status: 'PENDING', substituteTeacherId: null, assignmentType: null, assignedBy: null, assignedAt: null })
      );
      const cleared = await substitutionService.updateSubstitution(
        schoolA,
        subRow1Id,
        { substituteTeacherId: null },
        adminActor
      );
      expect(cleared.status).toBe('PENDING');
      expect(cleared.substituteTeacherId).toBeNull();
      expect(cleared.assignmentType).toBeNull();
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ actionPerformed: 'UPDATE_SUBSTITUTE' })
      );

      // PUBLISHED row -> 409
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(makeSubRow(subRow1Id, { status: 'PUBLISHED' }));
      await expect(
        substitutionService.updateSubstitution(schoolA, subRow1Id, { substituteTeacherId: null }, adminActor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'ROW_NOT_EDITABLE' });

      // CANCELLED row -> 409
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(makeSubRow(subRow1Id, { status: 'CANCELLED' }));
      await expect(
        substitutionService.updateSubstitution(schoolA, subRow1Id, { substituteTeacherId: teacherAId }, adminActor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'ROW_NOT_EDITABLE' });

      expect(prisma.timetablePeriod.create).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.update).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.delete).not.toHaveBeenCalled();
    });

    it('blocks TEACHER-role user (403) on every Phase 3 endpoint while allowing SCHOOL_ADMIN (200)', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/substitution', substitutionRoutes);
      app.use((err, _req, res, _next) => {
        res.status(err.statusCode || 500).json({
          success: false,
          error: { code: err.code, message: err.message, details: err.details || null }
        });
      });

      const teacherActor = {
        id: 'user-t1',
        schoolId: schoolA,
        systemRole: 'TEACHER',
        role: 'TEACHER',
        staffProfile: { id: teacherAId, staffType: 'teaching' }
      };

      accessScope.getAccessContext.mockResolvedValue({ hasAnyRole: false, hasAdminPanelRole: false });
      rbacService.getUserEffectivePermissions.mockResolvedValue({});

      const tAvail = await request(app)
        .get(`/api/v1/substitution/available-teachers?substitutionId=${subRow1Id}`)
        .set('x-test-actor', JSON.stringify(teacherActor));
      expect(tAvail.status).toBe(403);

      const tSuggest = await request(app)
        .post('/api/v1/substitution/suggest')
        .set('x-test-actor', JSON.stringify(teacherActor))
        .send({ leaveId });
      expect(tSuggest.status).toBe(403);

      const tAssign = await request(app)
        .post('/api/v1/substitution/assign')
        .set('x-test-actor', JSON.stringify(teacherActor))
        .send({ assignments: [{ substitutionId: subRow1Id, substituteTeacherId: teacherAId }] });
      expect(tAssign.status).toBe(403);

      const tPut = await request(app)
        .put(`/api/v1/substitution/${subRow1Id}`)
        .set('x-test-actor', JSON.stringify(teacherActor))
        .send({ substituteTeacherId: null });
      expect(tPut.status).toBe(403);

      // SCHOOL_ADMIN passes
      substitutionRepository.findSubstitutionById.mockResolvedValue(makeSubRow(subRow1Id));
      substitutionRepository.findLeaveById.mockResolvedValue({ id: leaveId, schoolId: schoolA, applicantId: absentTeacherId, status: 'Approved' });
      substitutionRepository.findTeachingStaffById.mockResolvedValue({ id: absentTeacherId, name: 'Absent' });
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValue([]);
      substitutionRepository.findSubstitutionsByIds.mockResolvedValue([makeSubRow(subRow1Id)]);
      substitutionRepository.updateSubstitutionAssignment.mockResolvedValue(makeSubRow(subRow1Id, { status: 'ASSIGNED', substituteTeacherId: teacherAId }));

      const aAvail = await request(app)
        .get(`/api/v1/substitution/available-teachers?substitutionId=${subRow1Id}`)
        .set('x-test-actor', JSON.stringify(adminActor));
      expect(aAvail.status).toBe(200);

      const aSuggest = await request(app)
        .post('/api/v1/substitution/suggest')
        .set('x-test-actor', JSON.stringify(adminActor))
        .send({ leaveId });
      expect(aSuggest.status).toBe(200);

      const aAssign = await request(app)
        .post('/api/v1/substitution/assign')
        .set('x-test-actor', JSON.stringify(adminActor))
        .send({ assignments: [{ substitutionId: subRow1Id, substituteTeacherId: teacherAId }] });
      expect(aAssign.status).toBe(200);

      const aPut = await request(app)
        .put(`/api/v1/substitution/${subRow1Id}`)
        .set('x-test-actor', JSON.stringify(adminActor))
        .send({ substituteTeacherId: null });
      expect(aPut.status).toBe(200);
    });

    it('includes staff ticked in Subject Teacher Assignments (subjectClassIds) and Class Teacher Assignments for the section, and separates busy period-conflict staff into ineligible', async () => {
      const thursdayDate = '2099-12-17'; // Thursday (dayOfWeek = 4)
      const otherSectionId = '66666666-6666-4666-8666-666666666699';
      const tickedSubjectTeacher = {
        ...makeTeacher('33333333-3333-4333-8333-333333333311', 'Monipriya', { subjectIds: [] }),
        customData: { assignments: { subjectClassIds: [sectionId], assignedSubjectIds: [] } }
      };
      const siblingSectionTeacher = {
        ...makeTeacher('33333333-3333-4333-8333-333333333312', 'OtherSectionStaff', { subjectIds: [] }),
        customData: { assignments: { subjectClassIds: [otherSectionId], assignedSubjectIds: [] } }
      };
      const busyTimetableTeacher = makeTeacher('33333333-3333-4333-8333-333333333313', 'Ravina', {
        subjectIds: [subjectMath]
      });

      substitutionRepository.findSubstitutionById.mockResolvedValueOnce({
        ...makeSubRow(subRow1Id),
        date: thursdayDate,
        periodNumber: 2
      });
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([
        tickedSubjectTeacher,
        siblingSectionTeacher,
        busyTimetableTeacher
      ]);
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([
        {
          id: 'p-busy',
          teacherId: busyTimetableTeacher.id,
          classId,
          sectionId,
          subjectId: subjectMath,
          dayOfWeek: 4,
          periodNumber: 2,
          startTime: '09:45',
          endTime: '10:30'
        }
      ]);
      substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValueOnce([]);
      substitutionRepository.findApprovedLeavesOverlappingRange.mockResolvedValueOnce([]);

      const res = await substitutionService.getAvailableTeachers(schoolA, { substitutionId: subRow1Id });

      const eligibleIds = res.eligible.map((e) => e.teacherId);
      expect(eligibleIds).toEqual([tickedSubjectTeacher.id, siblingSectionTeacher.id]);
      expect(res.eligible[0].metrics.assignedToSameClass).toBe(true);
      expect(res.eligible[0].metrics.teachesSameClass).toBe(true);
      expect(res.eligible[0].metrics.teachesSameClassInTimetable).toBe(false);
      expect(res.eligible[1].metrics.assignedToSameClass).toBe(false);

      expect(res.ineligible).toHaveLength(1);
      expect(res.ineligible[0].teacherId).toBe(busyTimetableTeacher.id);
      expect(res.ineligible[0].hardBlocks.map((b) => b.code)).toContain('REGULAR_CLASS_CONFLICT');
    });

    it('acquireSubstituteAdvisoryLocks executes via $executeRaw (never void-returning $queryRaw)', async () => {
      const actualRepo = await vi.importActual('./substitution.repository.js');
      const fakeTx = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi.fn()
      };

      await actualRepo.acquireSubstituteAdvisoryLocks(
        schoolA,
        [
          { substituteTeacherId: teacherAId, date: targetDate },
          { substituteTeacherId: teacherAId, date: targetDate }
        ],
        fakeTx
      );

      expect(fakeTx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(fakeTx.$queryRaw).not.toHaveBeenCalled();
    });
  });
});
