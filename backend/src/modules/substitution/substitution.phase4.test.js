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
import * as notificationsHelpers from '../notifications/notifications.helpers.js';
import * as timetableService from '../timetables/timetable.service.js';

vi.mock('./substitution.repository.js');
vi.mock('../settings/settings.service.js', () => ({
  getSubstitutionMaxPeriodsPerDay: vi.fn().mockResolvedValue(7)
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../notifications/notifications.helpers.js', () => ({
  notifyUsers: vi.fn().mockResolvedValue({ count: 1 }),
  teacherUserIdForStaffProfile: vi.fn()
}));
vi.mock('../timetables/timetable.service.js', () => ({
  resolveTeacherProfile: vi.fn()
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

describe('Substitution Module (Phase 4) - Publish, My Classes, Cancel, Edit Published & Reporting', () => {
  const schoolA = '11111111-1111-4111-8111-111111111111';
  const schoolB = '99999999-9999-4999-8999-999999999999';
  const leaveId = '22222222-2222-4222-8222-222222222222';
  const absentTeacherId = '33333333-3333-4333-8333-333333333301';
  const teacherAId = '33333333-3333-4333-8333-333333333302';
  const teacherBId = '33333333-3333-4333-8333-333333333303';
  const adminUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const classId = '55555555-5555-4555-8555-555555555555';
  const sectionId = '66666666-6666-4666-8666-666666666666';
  const subjectMath = '77777777-7777-4777-8777-777777777701';
  const subRow1Id = '88888888-8888-4888-8888-888888888801';
  const subRow2Id = '88888888-8888-4888-8888-888888888802';
  const subRow3Id = '88888888-8888-4888-8888-888888888803';
  const subRow4Id = '88888888-8888-4888-8888-888888888804';
  const adminActor = { id: adminUserId, schoolId: schoolA, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', name: 'Principal' };

  const futureMonday = '2099-12-14'; // Monday (dayOfWeek = 1)
  const futureTuesday = '2099-12-15'; // Tuesday (dayOfWeek = 2)
  const pastMonday = '2020-01-06';

  function makeTeacher(id, name, { employeeId = 'EMP', staffType = 'teaching', status = 'Active', isActive = true } = {}) {
    return {
      id,
      schoolId: schoolA,
      userId: `user-${id}`,
      employeeId,
      name,
      staffType,
      status,
      designation: 'Teacher',
      customData: { assignments: { assignedSubjectIds: [subjectMath] } },
      user: { isActive }
    };
  }

  function makeRow(id, overrides = {}) {
    return {
      id,
      schoolId: schoolA,
      leaveApplicationId: leaveId,
      timetablePeriodId: `tp-${id}`,
      date: futureMonday,
      absentTeacherId,
      absentTeacher: { id: absentTeacherId, name: 'Rita', employeeId: 'EMP01' },
      substituteTeacherId: null,
      substituteTeacher: null,
      classId,
      class: { id: classId, name: 'Grade 10' },
      sectionId,
      section: { id: sectionId, name: 'A' },
      subjectId: subjectMath,
      subject: { id: subjectMath, name: 'Math', code: 'MATH' },
      periodNumber: 1,
      startTime: '09:00',
      endTime: '09:45',
      status: 'PENDING',
      assignmentType: null,
      assignedBy: null,
      assignedAt: null,
      publishedBy: null,
      publishedAt: null,
      cancelledAt: null,
      cancelReason: null,
      leaveApplication: {
        id: leaveId,
        leaveType: 'Sick Leave',
        status: 'Approved',
        startDate: futureMonday,
        endDate: futureTuesday
      },
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    settingsService.getSubstitutionMaxPeriodsPerDay.mockResolvedValue(7);
    substitutionRepository.runTransaction.mockImplementation(async (cb) => cb({ __isTx: true }));
    substitutionRepository.lockSubstitutionRowsAndLeaves.mockResolvedValue();
    substitutionRepository.acquireSubstituteAdvisoryLocks.mockResolvedValue();
    substitutionRepository.findSchoolTimezone.mockResolvedValue('Asia/Kolkata');
    substitutionRepository.findLeaveById.mockResolvedValue({
      id: leaveId,
      schoolId: schoolA,
      applicantId: absentTeacherId,
      status: 'Approved',
      startDate: futureMonday,
      endDate: futureTuesday
    });
    substitutionRepository.findTeachingStaffById.mockResolvedValue(makeTeacher(absentTeacherId, 'Rita'));
    substitutionRepository.findStaffCandidates.mockResolvedValue([
      makeTeacher(teacherAId, 'Alice'),
      makeTeacher(teacherBId, 'Bob')
    ]);
    substitutionRepository.findSchoolTimetablePeriods.mockResolvedValue([]);
    substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValue([]);
    substitutionRepository.findApprovedLeavesOverlappingRange.mockResolvedValue([]);
    notificationsHelpers.notifyUsers.mockResolvedValue({ count: 1 });
    notificationsHelpers.teacherUserIdForStaffProfile.mockImplementation(async (_sid, staffId) => `user-${staffId}`);
  });

  describe('publishSubstitutions', () => {
    it('publishes only ASSIGNED rows, keeps PENDING as skippedPending with warning, ignores PUBLISHED/CANCELLED, and sends 1 grouped notification per substitute', async () => {
      const rows = [
        makeRow(subRow1Id, { status: 'ASSIGNED', substituteTeacherId: teacherAId, substituteTeacher: { id: teacherAId, name: 'Alice' }, periodNumber: 1 }),
        makeRow(subRow2Id, { status: 'ASSIGNED', substituteTeacherId: teacherAId, substituteTeacher: { id: teacherAId, name: 'Alice' }, date: futureTuesday, periodNumber: 2 }),
        makeRow(subRow3Id, { status: 'PENDING', periodNumber: 3 }),
        makeRow(subRow4Id, { status: 'CANCELLED', periodNumber: 4 })
      ];
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValue(rows);
      substitutionRepository.updateSubstitutionAssignment.mockImplementation(async (_sid, id, data) => {
        const base = rows.find((r) => r.id === id);
        return { ...base, ...data };
      });

      const res = await substitutionService.publishSubstitutions(schoolA, { leaveId }, adminActor);

      expect(res.published).toHaveLength(2);
      expect(res.published.every((r) => r.status === 'PUBLISHED')).toBe(true);
      expect(res.skippedPending).toHaveLength(1);
      expect(res.skippedPending[0].id).toBe(subRow3Id);
      expect(res.ignored).toHaveLength(1);
      expect(res.ignored[0].id).toBe(subRow4Id);
      expect(res.warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'UNASSIGNED_PERIODS_REMAIN' })])
      );
      expect(res.notified).toBe(1);
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledTimes(1);
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          schoolId: schoolA,
          userIds: [`user-${teacherAId}`],
          actorUserId: adminUserId,
          type: 'substitution',
          message: expect.stringContaining('2 substitution assignments published')
        })
      );
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ actionPerformed: 'PUBLISH_SUBSTITUTIONS', entityId: leaveId })
      );
    });

    it('is atomic on conflict (rolls back all rows), blocks past dates and non-Approved leaves, and handles repeated idempotent calls cleanly', async () => {
      // Conflict rollback on second row
      const row1 = makeRow(subRow1Id, { status: 'ASSIGNED', substituteTeacherId: teacherAId, periodNumber: 1 });
      const row2 = makeRow(subRow2Id, { status: 'ASSIGNED', substituteTeacherId: teacherBId, periodNumber: 2 });
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValueOnce([row1, row2]).mockResolvedValueOnce([row1, row2]);
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([
        { teacherId: teacherBId, dayOfWeek: 1, periodNumber: 2, startTime: '09:45', endTime: '10:30' }
      ]);

      await expect(
        substitutionService.publishSubstitutions(schoolA, { leaveId }, adminActor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'REGULAR_CLASS_CONFLICT' });
      expect(substitutionRepository.updateSubstitutionAssignment).not.toHaveBeenCalled();

      // Past date rejection
      const pastRow = makeRow(subRow1Id, { status: 'ASSIGNED', substituteTeacherId: teacherAId, date: pastMonday });
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValue([pastRow]);
      await expect(
        substitutionService.publishSubstitutions(schoolA, { leaveId }, adminActor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'DATE_IN_PAST' });

      // Non-Approved leave
      substitutionRepository.findLeaveById.mockResolvedValueOnce({ id: leaveId, schoolId: schoolA, applicantId: absentTeacherId, status: 'Cancelled' });
      await expect(
        substitutionService.publishSubstitutions(schoolA, { leaveId }, adminActor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'LEAVE_NOT_APPROVED' });

      // Idempotent second publish when rows are already PUBLISHED
      substitutionRepository.findLeaveById.mockResolvedValue({ id: leaveId, schoolId: schoolA, applicantId: absentTeacherId, status: 'Approved' });
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValue([
        makeRow(subRow1Id, { status: 'PUBLISHED', substituteTeacherId: teacherAId })
      ]);
      const idempRes = await substitutionService.publishSubstitutions(schoolA, { leaveId }, adminActor);
      expect(idempRes.published).toHaveLength(0);
      expect(idempRes.ignored).toHaveLength(1);
      expect(idempRes.notified).toBe(0);
      expect(notificationsHelpers.notifyUsers).not.toHaveBeenCalled();
    });

    it('supports partial substitutionIds publish, excludes actorUserId from self-notification, and survives notification failure', async () => {
      const r1 = makeRow(subRow1Id, { status: 'ASSIGNED', substituteTeacherId: teacherAId, periodNumber: 1 });
      const r2 = makeRow(subRow2Id, { status: 'ASSIGNED', substituteTeacherId: teacherBId, periodNumber: 2 });
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValue([r1, r2]);
      substitutionRepository.updateSubstitutionAssignment.mockImplementation(async (_sid, id, data) => ({
        ...(id === subRow1Id ? r1 : r2),
        ...data
      }));
      // Pretend teacherAId is the acting admin user AND notification service fails
      notificationsHelpers.teacherUserIdForStaffProfile.mockResolvedValueOnce(adminUserId);

      const res = await substitutionService.publishSubstitutions(
        schoolA,
        { leaveId, substitutionIds: [subRow1Id] },
        adminActor
      );
      expect(res.published).toHaveLength(1);
      expect(res.published[0].id).toBe(subRow1Id);
      expect(notificationsHelpers.notifyUsers).not.toHaveBeenCalled();

      // Rejection inside notifyUsers never fails publish
      notificationsHelpers.teacherUserIdForStaffProfile.mockResolvedValueOnce(`user-${teacherAId}`);
      notificationsHelpers.notifyUsers.mockRejectedValueOnce(new Error('Notification outage'));
      const res2 = await substitutionService.publishSubstitutions(
        schoolA,
        { leaveId, substitutionIds: [subRow1Id] },
        adminActor
      );
      expect(res2.published).toHaveLength(1);
    });
  });

  describe('getMyClasses', () => {
    it('returns strictly PUBLISHED classes for authenticated teaching staff with no leave reasons or spoofed overrides', async () => {
      timetableService.resolveTeacherProfile.mockResolvedValue({
        id: teacherAId,
        schoolId: schoolA,
        staffType: 'teaching',
        status: 'Active'
      });
      substitutionRepository.findMyPublishedSubstitutions.mockResolvedValue({
        total: 1,
        items: [
          {
            id: subRow1Id,
            date: futureMonday,
            periodNumber: 2,
            startTime: '09:45',
            endTime: '10:30',
            status: 'PUBLISHED',
            class: { id: classId, name: 'Grade 10' },
            section: { id: sectionId, name: 'A' },
            subject: { id: subjectMath, name: 'Math', code: 'MATH' },
            absentTeacher: { id: absentTeacherId, name: 'Rita' }
          }
        ]
      });

      const res = await substitutionService.getMyClasses(
        schoolA,
        { id: 'user-t1', schoolId: schoolA, systemRole: 'TEACHER' },
        { teacherId: 'spoofed-id', substituteTeacherId: 'spoofed-id', status: 'PENDING', schoolId: schoolB }
      );

      expect(substitutionRepository.findMyPublishedSubstitutions).toHaveBeenCalledWith(
        schoolA,
        expect.objectContaining({ substituteTeacherId: teacherAId })
      );
      expect(res.items).toHaveLength(1);
      expect(res.items[0]).toEqual({
        id: subRow1Id,
        date: futureMonday,
        periodNumber: 2,
        startTime: '09:45',
        endTime: '10:30',
        className: 'Grade 10',
        sectionName: 'A',
        subjectName: 'Math',
        subjectCode: 'MATH',
        originalTeacherName: 'Rita',
        status: 'PUBLISHED',
        seenAt: null
      });
      expect(res.items[0]).not.toHaveProperty('reason');
      expect(res.items[0]).not.toHaveProperty('leaveType');
    });

    it('supports scope=history returning past published classes newest-first with accurate pagination', async () => {
      timetableService.resolveTeacherProfile.mockResolvedValue({
        id: teacherAId,
        schoolId: schoolA,
        staffType: 'teaching',
        status: 'Active'
      });
      substitutionRepository.findMyPublishedSubstitutions.mockResolvedValue({
        total: 9,
        items: [
          {
            id: subRow1Id,
            date: '2026-12-17',
            periodNumber: 2,
            startTime: '09:45',
            endTime: '10:30',
            status: 'PUBLISHED',
            class: { id: classId, name: 'Grade 10' },
            section: { id: sectionId, name: 'A' },
            subject: { id: subjectMath, name: 'Math', code: 'MATH' },
            absentTeacher: { id: absentTeacherId, name: 'Rita' }
          }
        ]
      });

      const res = await substitutionService.getMyClasses(
        schoolA,
        { id: 'user-t1', schoolId: schoolA, systemRole: 'TEACHER' },
        { scope: 'history', page: 1, limit: 20 }
      );

      expect(substitutionRepository.findMyPublishedSubstitutions).toHaveBeenCalledWith(
        schoolA,
        expect.objectContaining({
          substituteTeacherId: teacherAId,
          dateFrom: null,
          dateTo: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          sortOrder: 'desc'
        })
      );
      expect(res.pagination).toEqual(
        expect.objectContaining({
          total: 9,
          page: 1,
          limit: 20,
          totalPages: 1
        })
      );
    });
  });

  describe('cancelSubstitution & updateSubstitution on PUBLISHED', () => {
    it('cancels PUBLISHED (notifying substitute) and PENDING/ASSIGNED silently, rejecting double cancel with 409', async () => {
      const pubRow = makeRow(subRow1Id, { status: 'PUBLISHED', substituteTeacherId: teacherAId });
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(pubRow);
      substitutionRepository.updateSubstitutionAssignment.mockResolvedValueOnce({
        ...pubRow,
        status: 'CANCELLED',
        cancelReason: 'Teacher returned early'
      });

      const cancelledPub = await substitutionService.cancelSubstitution(
        schoolA,
        subRow1Id,
        { reason: 'Teacher returned early' },
        adminActor
      );
      expect(cancelledPub.status).toBe('CANCELLED');
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledTimes(1);
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledWith(
        expect.objectContaining({ userIds: [`user-${teacherAId}`], type: 'substitution' })
      );

      vi.clearAllMocks();
      const pendRow = makeRow(subRow2Id, { status: 'PENDING', substituteTeacherId: null });
      substitutionRepository.runTransaction.mockImplementation(async (cb) => cb({ __isTx: true }));
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(pendRow);
      substitutionRepository.updateSubstitutionAssignment.mockResolvedValueOnce({ ...pendRow, status: 'CANCELLED' });

      const cancelledPend = await substitutionService.cancelSubstitution(schoolA, subRow2Id, {}, adminActor);
      expect(cancelledPend.status).toBe('CANCELLED');
      expect(notificationsHelpers.notifyUsers).not.toHaveBeenCalled();

      substitutionRepository.findSubstitutionById.mockResolvedValueOnce({ ...pendRow, status: 'CANCELLED' });
      await expect(
        substitutionService.cancelSubstitution(schoolA, subRow2Id, {}, adminActor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'ROW_NOT_EDITABLE' });
    });

    it('allows reassigning a PUBLISHED row (notifying both new & old), preserves PUBLISHED status, treats same teacher as no-op, and rejects null', async () => {
      const originalPublishedAt = new Date('2026-12-10T08:00:00Z');
      const pubRow = makeRow(subRow1Id, {
        status: 'PUBLISHED',
        substituteTeacherId: teacherAId,
        publishedBy: adminUserId,
        publishedAt: originalPublishedAt
      });

      // Null on PUBLISHED -> 409
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(pubRow);
      await expect(
        substitutionService.updateSubstitution(schoolA, subRow1Id, { substituteTeacherId: null }, adminActor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'ROW_NOT_EDITABLE' });

      // Same teacher -> 200 no-op, no notification
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(pubRow);
      const sameRes = await substitutionService.updateSubstitution(schoolA, subRow1Id, { substituteTeacherId: teacherAId }, adminActor);
      expect(sameRes.status).toBe('PUBLISHED');
      expect(substitutionRepository.updateSubstitutionAssignment).not.toHaveBeenCalled();
      expect(notificationsHelpers.notifyUsers).not.toHaveBeenCalled();

      // Reassign teacherA -> teacherB
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(pubRow);
      substitutionRepository.updateSubstitutionAssignment.mockResolvedValueOnce({
        ...pubRow,
        substituteTeacherId: teacherBId,
        substituteTeacher: { id: teacherBId, name: 'Bob' }
      });

      const reassigned = await substitutionService.updateSubstitution(
        schoolA,
        subRow1Id,
        { substituteTeacherId: teacherBId },
        adminActor
      );
      expect(reassigned.status).toBe('PUBLISHED');
      expect(reassigned.substituteTeacherId).toBe(teacherBId);
      expect(substitutionRepository.updateSubstitutionAssignment).toHaveBeenCalledWith(
        schoolA,
        subRow1Id,
        expect.not.objectContaining({ publishedAt: expect.anything(), publishedBy: expect.anything() }),
        expect.anything()
      );
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledTimes(2);
    });
  });

  describe('daily, history, summary & SUBSTITUTE_ON_LEAVE flag', () => {
    it('flags SUBSTITUTE_ON_LEAVE on daily, history & absenceDetail and resolves history actor names & summary stats', async () => {
      const assignedRow = makeRow(subRow1Id, {
        status: 'PUBLISHED',
        substituteTeacherId: teacherAId,
        substituteTeacher: { id: teacherAId, name: 'Alice' },
        assignedBy: adminUserId,
        publishedBy: adminUserId
      });
      substitutionRepository.findApprovedLeavesOverlappingRange.mockResolvedValue([
        { id: 'other-leave', applicantId: teacherAId, startDate: futureMonday, endDate: futureMonday, status: 'Approved' }
      ]);

      // Daily
      substitutionRepository.findDailySubstitutions.mockResolvedValueOnce([assignedRow]);
      const daily = await substitutionService.getDailySubstitutions(schoolA, { date: futureMonday });
      expect(daily.items[0].warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'SUBSTITUTE_ON_LEAVE' })])
      );

      // History
      substitutionRepository.findSubstitutionHistory.mockResolvedValueOnce({
        total: 25,
        items: [assignedRow]
      });
      substitutionRepository.findUsersByIds.mockResolvedValueOnce([
        { id: adminUserId, email: 'principal@school.test', staffProfile: { name: 'Principal' } }
      ]);
      const history = await substitutionService.getSubstitutionHistory(schoolA, { status: 'PUBLISHED', page: 1, limit: 20 });
      expect(history.items[0].assignedByName).toBe('Principal');
      expect(history.items[0].publishedByName).toBe('Principal');
      expect(history.items[0].warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'SUBSTITUTE_ON_LEAVE' })])
      );
      expect(history.pagination).toEqual(
        expect.objectContaining({
          total: 25,
          page: 1,
          limit: 20,
          totalPages: 2,
          hasNextPage: true
        })
      );

      // Absence Detail
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValueOnce([assignedRow]);
      substitutionRepository.findTeacherTimetablePeriods.mockResolvedValueOnce([]);
      substitutionRepository.findHolidaysInRange.mockResolvedValueOnce([]);
      const detail = await substitutionService.getAbsenceDetail(schoolA, leaveId);
      expect(detail.days[0].periods[0].warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'SUBSTITUTE_ON_LEAVE' })])
      );

      // Summary
      substitutionRepository.findSubstitutionSummaryData.mockResolvedValueOnce({
        approvedTeacherAbsences: 4,
        statusBuckets: [
          { status: 'PENDING', _count: { _all: 3 } },
          { status: 'ASSIGNED', _count: { _all: 2 } },
          { status: 'PUBLISHED', _count: { _all: 5 } },
          { status: 'CANCELLED', _count: { _all: 1 } }
        ],
        absencesWithUnassignedPeriods: 2
      });
      const summary = await substitutionService.getSubstitutionSummary(schoolA, {});
      expect(summary).toEqual({
        dateFrom: null,
        dateTo: null,
        approvedTeacherAbsences: 4,
        totalRows: 11,
        pending: 3,
        assigned: 2,
        published: 5,
        cancelled: 1,
        absencesWithUnassignedPeriods: 2
      });
    });
  });

  describe('Route Authorization & Non-destructive TimetablePeriod Guarantee', () => {
    it('allows teachers on GET /my-classes (200) while returning 403 on all admin Phase 4 routes and 403 for profile-less admin on /my-classes', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/substitution', substitutionRoutes);
      app.use((err, _req, res, _next) => {
        res.status(err.statusCode || 500).json({
          success: false,
          error: { code: err.code, message: err.message }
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

      // Teacher allowed on /my-classes
      timetableService.resolveTeacherProfile.mockResolvedValueOnce({ id: teacherAId, staffType: 'teaching' });
      substitutionRepository.findMyPublishedSubstitutions.mockResolvedValueOnce({ total: 0, items: [] });
      const tMy = await request(app)
        .get('/api/v1/substitution/my-classes')
        .set('x-test-actor', JSON.stringify(teacherActor));
      expect(tMy.status).toBe(200);

      // Admin without StaffProfile rejected 403 on /my-classes
      const { ForbiddenError } = await import('../../utils/app-error.js');
      timetableService.resolveTeacherProfile.mockRejectedValueOnce(new ForbiddenError('No staff profile'));
      const aMy = await request(app)
        .get('/api/v1/substitution/my-classes')
        .set('x-test-actor', JSON.stringify(adminActor));
      expect(aMy.status).toBe(403);

      // Teacher blocked (403) on every admin Phase 4 route
      const adminOnlyChecks = await Promise.all([
        request(app).post('/api/v1/substitution/publish').set('x-test-actor', JSON.stringify(teacherActor)).send({ leaveId }),
        request(app).post(`/api/v1/substitution/${subRow1Id}/cancel`).set('x-test-actor', JSON.stringify(teacherActor)).send({}),
        request(app).get(`/api/v1/substitution/daily?date=${futureMonday}`).set('x-test-actor', JSON.stringify(teacherActor)),
        request(app).get('/api/v1/substitution/history').set('x-test-actor', JSON.stringify(teacherActor)),
        request(app).get('/api/v1/substitution/summary').set('x-test-actor', JSON.stringify(teacherActor))
      ]);
      for (const res of adminOnlyChecks) {
        expect(res.status).toBe(403);
      }

      // TimetablePeriod table must NEVER be written
      expect(prisma.timetablePeriod.create).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.update).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.delete).not.toHaveBeenCalled();
    });

    it('supports GET /my-classes/unseen-count, PATCH /my-classes/mark-seen ({ ids } and { date }), and resets seenAt=null on publish/reassign', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/substitution', substitutionRoutes);
      app.use((err, _req, res, _next) => {
        res.status(err.statusCode || 500).json({
          success: false,
          error: { code: err.code, message: err.message }
        });
      });

      const teacherActor = {
        id: 'user-t1',
        schoolId: schoolA,
        systemRole: 'TEACHER',
        role: 'TEACHER',
        staffProfile: { id: teacherAId, staffType: 'teaching' }
      };

      timetableService.resolveTeacherProfile.mockResolvedValue({ id: teacherAId, staffType: 'teaching' });
      substitutionRepository.findSchoolTimezone.mockResolvedValue('Asia/Kolkata');
      substitutionRepository.countMyUnseenSubstitutions.mockResolvedValueOnce(2);

      const countRes = await request(app)
        .get('/api/v1/substitution/my-classes/unseen-count')
        .set('x-test-actor', JSON.stringify(teacherActor));
      expect(countRes.status).toBe(200);
      expect(countRes.body.data).toEqual({ unseenCount: 2 });

      // Mark seen by ids returns updated unseenCount
      substitutionRepository.markMySubstitutionsSeen.mockResolvedValueOnce({ count: 1 });
      substitutionRepository.countMyUnseenSubstitutions.mockResolvedValueOnce(1);
      const markIdsRes = await request(app)
        .patch('/api/v1/substitution/my-classes/mark-seen')
        .set('x-test-actor', JSON.stringify(teacherActor))
        .send({ ids: [subRow1Id] });
      expect(markIdsRes.status).toBe(200);
      expect(markIdsRes.body.data).toEqual({ markedCount: 1, unseenCount: 1 });
      expect(substitutionRepository.markMySubstitutionsSeen).toHaveBeenCalledWith(
        schoolA,
        expect.objectContaining({
          substituteTeacherId: teacherAId,
          minDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          ids: [subRow1Id]
        })
      );

      // Mark seen by date clears remaining
      substitutionRepository.markMySubstitutionsSeen.mockResolvedValueOnce({ count: 1 });
      substitutionRepository.countMyUnseenSubstitutions.mockResolvedValueOnce(0);
      const markDateRes = await request(app)
        .patch('/api/v1/substitution/my-classes/mark-seen')
        .set('x-test-actor', JSON.stringify(teacherActor))
        .send({ date: futureMonday });
      expect(markDateRes.status).toBe(200);
      expect(markDateRes.body.data).toEqual({ markedCount: 1, unseenCount: 0 });
      expect(substitutionRepository.markMySubstitutionsSeen).toHaveBeenLastCalledWith(
        schoolA,
        expect.objectContaining({
          substituteTeacherId: teacherAId,
          minDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          date: futureMonday
        })
      );

      // Profile-less admin receives safe 0 unseenCount
      const { ForbiddenError } = await import('../../utils/app-error.js');
      timetableService.resolveTeacherProfile.mockRejectedValueOnce(new ForbiddenError('No staff profile'));
      const adminCount = await request(app)
        .get('/api/v1/substitution/my-classes/unseen-count')
        .set('x-test-actor', JSON.stringify(adminActor));
      expect(adminCount.status).toBe(200);
      expect(adminCount.body.data).toEqual({ unseenCount: 0 });

      // Reassigning a published row to a different teacher resets seenAt: null
      const publishedRow = {
        id: subRow1Id,
        schoolId: schoolA,
        leaveApplicationId: leaveId,
        date: futureMonday,
        absentTeacherId,
        substituteTeacherId: teacherAId,
        classId,
        sectionId,
        subjectId: subjectMath,
        periodNumber: 1,
        startTime: '09:00',
        endTime: '09:45',
        status: 'PUBLISHED',
        leaveApplication: { id: leaveId, status: 'Approved' }
      };
      substitutionRepository.findSubstitutionById.mockResolvedValueOnce(publishedRow);
      substitutionRepository.findStaffCandidates.mockResolvedValueOnce([makeTeacher(teacherBId, 'Teacher B')]);
      substitutionRepository.findSchoolTimetablePeriods.mockResolvedValueOnce([]);
      substitutionRepository.findActiveSubstitutionsInDateRange.mockResolvedValueOnce([]);
      substitutionRepository.findApprovedLeavesOverlappingRange.mockResolvedValueOnce([]);
      substitutionRepository.updateSubstitutionAssignment.mockResolvedValueOnce({
        ...publishedRow,
        substituteTeacherId: teacherBId,
        seenAt: null
      });

      await substitutionService.updateSubstitution(
        schoolA,
        subRow1Id,
        { substituteTeacherId: teacherBId },
        adminActor
      );
      expect(substitutionRepository.updateSubstitutionAssignment).toHaveBeenCalledWith(
        schoolA,
        subRow1Id,
        expect.objectContaining({
          substituteTeacherId: teacherBId,
          seenAt: null
        }),
        expect.anything()
      );
    });

    it('gracefully skips seenAt select/write/count/mark when DB column seen_at does not exist yet', async () => {
      const actualRepo = await vi.importActual('./substitution.repository.js');
      const prevQueryRaw = prisma.$queryRaw;
      prisma.$queryRaw = vi.fn().mockResolvedValue([{ exists: false }]);

      const fakeTx = {
        substitutionAssignment: {
          count: vi.fn().mockResolvedValue(1),
          findMany: vi.fn().mockResolvedValue([{ id: subRow1Id, date: futureMonday, periodNumber: 1 }]),
          updateMany: vi.fn(),
          update: vi.fn().mockResolvedValue({ id: subRow1Id, substituteTeacherId: teacherBId })
        }
      };

      try {
        const listRes = await actualRepo.findMyPublishedSubstitutions(
          schoolA,
          { substituteTeacherId: teacherAId, dateFrom: futureMonday },
          fakeTx
        );
        expect(listRes.total).toBe(1);
        expect(listRes.items).toHaveLength(1);
        const selectArg = fakeTx.substitutionAssignment.findMany.mock.calls[0][0].select;
        expect(selectArg.seenAt).toBeUndefined();

        const unseenCount = await actualRepo.countMyUnseenSubstitutions(
          schoolA,
          { substituteTeacherId: teacherAId, minDate: futureMonday },
          fakeTx
        );
        expect(unseenCount).toBe(0);
        expect(fakeTx.substitutionAssignment.count).toHaveBeenCalledTimes(1); // Only from findMyPublishedSubstitutions

        const marked = await actualRepo.markMySubstitutionsSeen(
          schoolA,
          { substituteTeacherId: teacherAId, ids: [subRow1Id] },
          fakeTx
        );
        expect(marked).toEqual({ count: 0 });
        expect(fakeTx.substitutionAssignment.updateMany).not.toHaveBeenCalled();

        await actualRepo.updateSubstitutionAssignment(
          schoolA,
          subRow1Id,
          { substituteTeacherId: teacherBId, seenAt: null },
          fakeTx
        );
        const updateData = fakeTx.substitutionAssignment.update.mock.calls[0][0].data;
        expect(updateData).toEqual({ substituteTeacherId: teacherBId });
        expect(Object.prototype.hasOwnProperty.call(updateData, 'seenAt')).toBe(false);
        const updateSelect = fakeTx.substitutionAssignment.update.mock.calls[0][0].select;
        expect(updateSelect.seenAt).toBeUndefined();

        await actualRepo.findAssignmentsByLeaveId(schoolA, leaveId, fakeTx);
        const leaveAssignmentsSelect = fakeTx.substitutionAssignment.findMany.mock.calls[1][0].select;
        expect(leaveAssignmentsSelect.seenAt).toBeUndefined();
      } finally {
        if (prevQueryRaw === undefined) {
          delete prisma.$queryRaw;
        } else {
          prisma.$queryRaw = prevQueryRaw;
        }
      }
    });
  });
});
