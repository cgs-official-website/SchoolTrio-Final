import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import * as timetableService from './timetable.service.js';
import * as timetableRepository from './timetable.repository.js';
import timetableRoutes from './timetable.routes.js';
import * as classService from '../classes/class.service.js';
import * as substitutionRepository from '../substitution/substitution.repository.js';
import { getPublishedOverlayForDate, applyOverlayToPeriods } from '../substitution/substitution.service.js';
import { prisma } from '../../database/prisma.client.js';
import * as rbacService from '../rbac/rbac.service.js';
import * as accessScope from '../../utils/access-scope.js';

vi.mock('./timetable.repository.js');
vi.mock('../classes/class.service.js', () => ({
  getTeacherAssignments: vi.fn()
}));
vi.mock('../substitution/substitution.repository.js', () => ({
  findPublishedOverlayRows: vi.fn()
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

describe('Phase 5 - Date-based Substitution Overlay on Regular Timetable', () => {
  const schoolA = '11111111-1111-4111-8111-111111111111';
  const schoolB = '99999999-9999-4999-8999-999999999999';
  const classId = '22222222-2222-4222-8222-222222222222';
  const otherClassId = '22222222-2222-4222-8222-222222222299';
  const sectionAId = '33333333-3333-4333-8333-333333333301';
  const subjectMathId = '44444444-4444-4444-8444-444444444401';
  const subjectSciId = '44444444-4444-4444-8444-444444444402';
  const teacherRitaId = '55555555-5555-4555-8555-555555555501';
  const teacherAliceId = '55555555-5555-4555-8555-555555555502';
  const teacherBobId = '55555555-5555-4555-8555-555555555503';
  const period1Id = '66666666-6666-4666-8666-666666666601';
  const period2Id = '66666666-6666-4666-8666-666666666602';
  const period3Id = '66666666-6666-4666-8666-666666666603';
  const subId1 = '77777777-7777-4777-8777-777777777701';
  const subId2 = '77777777-7777-4777-8777-777777777702';

  const mondayDate = '2026-12-14'; // Monday (dayOfWeek = 1)
  const sundayDate = '2026-12-13'; // Sunday (dayOfWeek = 0)

  const adminActor = { id: 'admin-u1', schoolId: schoolA, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', name: 'Principal' };
  const teacherRitaActor = { id: 'user-rita', schoolId: schoolA, systemRole: 'TEACHER', role: 'TEACHER', name: 'Rita' };
  const teacherAliceActor = { id: 'user-alice', schoolId: schoolA, systemRole: 'TEACHER', role: 'TEACHER', name: 'Alice' };
  const parentActor = { id: 'user-parent', schoolId: schoolA, systemRole: 'PARENT', role: 'PARENT', name: 'Parent' };
  const studentActor = { id: 'user-student', schoolId: schoolA, systemRole: 'STUDENT', role: 'STUDENT', name: 'Student' };

  const fixedCreatedAt = new Date('2026-12-01T08:00:00Z');
  const rawPeriod1 = {
    id: period1Id,
    schoolId: schoolA,
    classId,
    class: { id: classId, name: 'Grade 10' },
    sectionId: sectionAId,
    section: { id: sectionAId, name: 'A' },
    subjectId: subjectMathId,
    subject: { id: subjectMathId, name: 'Mathematics', code: 'MATH' },
    teacherId: teacherRitaId,
    teacher: { id: teacherRitaId, name: 'Rita', email: 'rita@school.test', phone: null },
    templateSlotId: null,
    dayOfWeek: 1,
    periodNumber: 1,
    startTime: '09:00',
    endTime: '09:45',
    roomNumber: '101',
    createdAt: fixedCreatedAt,
    updatedAt: fixedCreatedAt
  };
  const rawPeriod2 = {
    ...rawPeriod1,
    id: period2Id,
    subjectId: subjectSciId,
    subject: { id: subjectSciId, name: 'Science', code: 'SCI' },
    teacherId: teacherRitaId,
    teacher: { id: teacherRitaId, name: 'Rita', email: 'rita@school.test', phone: null },
    periodNumber: 2,
    startTime: '09:45',
    endTime: '10:30'
  };
  const rawPeriodTuesday = {
    ...rawPeriod1,
    id: period3Id,
    dayOfWeek: 2,
    periodNumber: 1,
    startTime: '09:00',
    endTime: '09:45'
  };

  function makePublishedRow(overrides = {}) {
    return {
      id: subId1,
      schoolId: schoolA,
      leaveApplicationId: 'leave-1',
      timetablePeriodId: period1Id,
      date: mondayDate,
      classId,
      class: { id: classId, name: 'Grade 10' },
      sectionId: sectionAId,
      section: { id: sectionAId, name: 'A' },
      subjectId: subjectMathId,
      subject: { id: subjectMathId, name: 'Mathematics', code: 'MATH' },
      periodNumber: 1,
      startTime: '09:00',
      endTime: '09:45',
      absentTeacherId: teacherRitaId,
      absentTeacher: { id: teacherRitaId, name: 'Rita', employeeId: 'EMP01' },
      substituteTeacherId: teacherAliceId,
      substituteTeacher: { id: teacherAliceId, name: 'Alice', employeeId: 'EMP02' },
      status: 'PUBLISHED',
      leaveApplication: { id: 'leave-1', status: 'Approved', leaveType: 'Sick Leave', reason: 'Private Medical' },
      ...overrides
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    substitutionRepository.findPublishedOverlayRows.mockResolvedValue([]);
    timetableRepository.findClassInTenant.mockResolvedValue({
      id: classId,
      name: 'Grade 10',
      classTeacherId: teacherRitaId,
      classTeacher: { id: teacherRitaId, name: 'Rita' }
    });
    timetableRepository.findSectionInTenant.mockResolvedValue({ id: sectionAId, name: 'A', classId });
    timetableRepository.findSectionClassTeachers.mockResolvedValue([{ id: teacherRitaId, name: 'Rita' }]);
    timetableRepository.findTimetablePeriods.mockResolvedValue([rawPeriod1, rawPeriod2, rawPeriodTuesday]);
    timetableRepository.findSectionsByIds.mockResolvedValue([]);
    classService.getTeacherAssignments.mockResolvedValue({ classTeacherSectionIds: new Set() });
  });

  describe('Shared getPublishedOverlayForDate & applyOverlayToPeriods', () => {
    it('defensively filters non-PUBLISHED, null-substitute, cancelled-leave, and cross-tenant rows, and never exposes leaveType/reason', async () => {
      substitutionRepository.findPublishedOverlayRows.mockResolvedValueOnce([
        makePublishedRow({ id: subId1, status: 'PUBLISHED' }),
        makePublishedRow({ id: 'bad-pending', status: 'PENDING' }),
        makePublishedRow({ id: 'bad-assigned', status: 'ASSIGNED' }),
        makePublishedRow({ id: 'bad-cancelled', status: 'CANCELLED' }),
        makePublishedRow({ id: 'bad-null-sub', substituteTeacherId: null, substituteTeacher: null }),
        makePublishedRow({ id: 'bad-leave-cancelled', leaveApplication: { id: 'l2', status: 'Cancelled' } }),
        makePublishedRow({ id: 'bad-tenant', schoolId: schoolB })
      ]);

      const overlay = await getPublishedOverlayForDate({ schoolId: schoolA, date: mondayDate, classId });

      expect(substitutionRepository.findPublishedOverlayRows).toHaveBeenCalledTimes(1);
      expect(overlay.dayOfWeek).toBe(1);
      expect(overlay.rows).toHaveLength(1);
      expect(overlay.rows[0].id).toBe(subId1);
      expect(overlay.rows[0]).not.toHaveProperty('reason');
      expect(overlay.rows[0]).not.toHaveProperty('leaveType');
      expect(overlay.rows[0]).not.toHaveProperty('leaveApplication');

      // Sunday returns empty immediately without hitting DB
      vi.clearAllMocks();
      const sundayOverlay = await getPublishedOverlayForDate({ schoolId: schoolA, date: sundayDate, classId });
      expect(sundayOverlay).toEqual({ date: sundayDate, dayOfWeek: 0, rows: [] });
      expect(substitutionRepository.findPublishedOverlayRows).not.toHaveBeenCalled();
    });

    it('matches by timetablePeriodId first, falls back to (classId, sectionId, periodNumber) when timetable was edited, and isolates drifted rows into unmatchedSubstitutions only when includeUnmatched=true', () => {
      const periods = [
        timetableService.formatPeriod(rawPeriod1),
        timetableService.formatPeriod(rawPeriod2)
      ];
      const overlay = {
        date: mondayDate,
        dayOfWeek: 1,
        rows: [
          // Exact timetablePeriodId match on period 1
          makePublishedRow({ id: subId1, timetablePeriodId: period1Id }),
          // Period deleted/re-saved (timetablePeriodId null), matches period 2 via snapshot fallback
          makePublishedRow({
            id: subId2,
            timetablePeriodId: null,
            periodNumber: 2,
            substituteTeacherId: teacherBobId,
            substituteTeacher: { id: teacherBobId, name: 'Bob' }
          }),
          // Drifted row (period 8 does not exist)
          makePublishedRow({
            id: 'sub-drifted',
            timetablePeriodId: null,
            periodNumber: 8
          })
        ]
      };

      const adminApplied = applyOverlayToPeriods({ periods, overlay, includeUnmatched: true });
      expect(adminApplied.matchedCount).toBe(2);
      expect(adminApplied.periods[0].substitution.substituteTeacher.name).toBe('Alice');
      expect(adminApplied.periods[1].substitution.substituteTeacher.name).toBe('Bob');
      expect(adminApplied.unmatchedSubstitutions).toHaveLength(1);
      expect(adminApplied.unmatchedSubstitutions[0].id).toBe('sub-drifted');

      const teacherApplied = applyOverlayToPeriods({ periods, overlay, includeUnmatched: false });
      expect(teacherApplied.unmatchedSubstitutions).toEqual([]);
    });
  });

  describe('Admin Class Timetable & listTimetables with optional date', () => {
    it('regression: getClassTimetable without date is byte-for-byte identical to pre-Phase-5 fixture and runs zero overlay queries', async () => {
      const expectedFixture = {
        classId,
        className: 'Grade 10',
        sectionId: sectionAId,
        sectionName: 'A',
        classTeachers: [{ id: teacherRitaId, name: 'Rita' }],
        classTeacherId: teacherRitaId,
        classTeacherName: 'Rita',
        schedule: timetableService.formatScheduleGrid([rawPeriod1, rawPeriod2, rawPeriodTuesday]),
        periods: [rawPeriod1, rawPeriod2, rawPeriodTuesday].map(timetableService.formatPeriod)
      };

      const res = await timetableService.getClassTimetable(schoolA, classId, adminActor, { sectionId: sectionAId });
      expect(res).toEqual(expectedFixture);
      expect(res).not.toHaveProperty('overlayDate');
      expect(res).not.toHaveProperty('overlayApplied');
      expect(res).not.toHaveProperty('unmatchedSubstitutions');
      expect(substitutionRepository.findPublishedOverlayRows).not.toHaveBeenCalled();
    });

    it('getClassTimetable with date adds substitution badge, preserves original teacher fields, handles Sunday/empty dates, and exposes unmatchedSubstitutions to Admin', async () => {
      substitutionRepository.findPublishedOverlayRows.mockResolvedValueOnce([
        makePublishedRow({ id: subId1, timetablePeriodId: period1Id }),
        makePublishedRow({ id: 'sub-unmatched', timetablePeriodId: null, periodNumber: 9 })
      ]);

      const withSub = await timetableService.getClassTimetable(schoolA, classId, adminActor, {
        sectionId: sectionAId,
        date: mondayDate
      });

      expect(withSub.overlayDate).toBe(mondayDate);
      expect(withSub.overlayApplied).toBe(true);
      expect(withSub.schedule.Monday[0].teacherId).toBe(teacherRitaId); // original teacher preserved
      expect(withSub.schedule.Monday[0].substitution).toEqual({
        id: subId1,
        status: 'PUBLISHED',
        date: mondayDate,
        originalTeacher: { id: teacherRitaId, name: 'Rita', onLeave: true },
        substituteTeacher: { id: teacherAliceId, name: 'Alice' }
      });
      expect(withSub.schedule.Monday[1].substitution).toBeUndefined();
      expect(withSub.schedule.Tuesday[0].substitution).toBeUndefined(); // different weekday untouched
      expect(withSub.unmatchedSubstitutions).toHaveLength(1);
      expect(withSub.unmatchedSubstitutions[0].id).toBe('sub-unmatched');

      // Sunday / holiday / empty date returns normal timetable with overlayApplied: false
      const sundayRes = await timetableService.getClassTimetable(schoolA, classId, adminActor, {
        sectionId: sectionAId,
        date: sundayDate
      });
      expect(sundayRes.overlayDate).toBe(sundayDate);
      expect(sundayRes.overlayApplied).toBe(false);
      expect(sundayRes.unmatchedSubstitutions).toEqual([]);
      expect(sundayRes.schedule.Monday[0].substitution).toBeUndefined();

      // listTimetables with date annotates returned periods array for Admin Master View
      substitutionRepository.findPublishedOverlayRows.mockResolvedValueOnce([
        makePublishedRow({ id: subId1, timetablePeriodId: period1Id })
      ]);
      const listRes = await timetableService.listTimetables(schoolA, { classId, date: mondayDate }, adminActor);
      expect(Array.isArray(listRes)).toBe(true);
      expect(listRes[0].substitution.substituteTeacher.name).toBe('Alice');
    });
  });

  describe('Teacher getMySchedule with optional date & Class-Teacher Scope', () => {
    it('without date matches legacy response; with date builds dateView (ABSENT + extra SUBSTITUTE periods) and annotates only headed class units', async () => {
      const alicePeriod = {
        ...rawPeriod2,
        id: 'alice-p2',
        periodNumber: 2,
        teacherId: teacherAliceId,
        teacher: { id: teacherAliceId, name: 'Alice', email: 'alice@school.test', phone: null }
      };

      // Alice: teaches alicePeriod (covered by Bob -> ABSENT) AND substitutes Rita's period 1 (SUBSTITUTE)
      // Also Alice is class teacher of sectionAId, while school has another class substitution (otherClassId)
      timetableRepository.findStaffProfileByUserId.mockResolvedValue({
        id: teacherAliceId,
        schoolId: schoolA,
        name: 'Alice',
        status: 'Active',
        staffType: 'teaching',
        user: { isActive: true }
      });
      timetableRepository.findTimetablePeriods
        .mockResolvedValueOnce([alicePeriod]) // Alice's subject periods
        .mockResolvedValueOnce([rawPeriod1, rawPeriod2]); // Class 10 periods for headed unit

      classService.getTeacherAssignments.mockResolvedValue({
        classTeacherSectionIds: new Set([sectionAId])
      });
      timetableRepository.findSectionsByIds.mockResolvedValue([
        { id: sectionAId, name: 'A', classId, class: { id: classId, name: 'Grade 10' } }
      ]);

      // Without date -> no dateView
      const baseline = await timetableService.getMySchedule(schoolA, teacherAliceActor);
      expect(baseline).not.toHaveProperty('dateView');
      expect(baseline.subjectSchedule.Monday).toHaveLength(1);

      // Re-setup for date call
      timetableRepository.findTimetablePeriods
        .mockResolvedValueOnce([alicePeriod])
        .mockResolvedValueOnce([rawPeriod1, rawPeriod2]);

      substitutionRepository.findPublishedOverlayRows.mockResolvedValueOnce([
        // Alice substitutes Rita's period 1 in Grade 10-A
        makePublishedRow({ id: subId1, timetablePeriodId: period1Id, periodNumber: 1, startTime: '09:00', endTime: '09:45' }),
        // Alice's period 2 is covered by Bob
        makePublishedRow({
          id: subId2,
          timetablePeriodId: 'alice-p2',
          periodNumber: 2,
          startTime: '09:45',
          endTime: '10:30',
          absentTeacherId: teacherAliceId,
          absentTeacher: { id: teacherAliceId, name: 'Alice', employeeId: 'EMP02' },
          substituteTeacherId: teacherBobId,
          substituteTeacher: { id: teacherBobId, name: 'Bob', employeeId: 'EMP03' }
        }),
        // Unrelated class row that should NEVER leak into dateView or headed section
        makePublishedRow({
          id: 'sub-other-class',
          classId: otherClassId,
          sectionId: 'other-sec',
          timetablePeriodId: 'other-p',
          absentTeacherId: teacherBobId,
          substituteTeacherId: teacherRitaId
        })
      ]);

      const withDate = await timetableService.getMySchedule(schoolA, teacherAliceActor, { date: mondayDate });

      expect(substitutionRepository.findPublishedOverlayRows).toHaveBeenCalledTimes(1);
      // Weekly schedule remains intact
      expect(withDate.subjectSchedule.Monday).toHaveLength(1);
      expect(withDate.subjectSchedule.Monday[0].substitution).toBeUndefined();

      // dateView contains P1 (SUBSTITUTE extra slot) + P2 (ABSENT covered by Bob), sorted by periodNumber
      expect(withDate.dateView.date).toBe(mondayDate);
      expect(withDate.dateView.overlayApplied).toBe(true);
      expect(withDate.dateView.periods).toHaveLength(2);
      expect(withDate.dateView.periods[0]).toMatchObject({
        periodNumber: 1,
        isSubstitution: true,
        className: 'Grade 10',
        sectionName: 'A',
        substitution: {
          role: 'SUBSTITUTE',
          status: 'PUBLISHED',
          originalTeacher: { id: teacherRitaId, name: 'Rita', onLeave: true }
        }
      });
      expect(withDate.dateView.periods[1]).toMatchObject({
        id: 'alice-p2',
        periodNumber: 2,
        substitution: {
          role: 'ABSENT',
          status: 'PUBLISHED',
          substituteTeacher: { id: teacherBobId, name: 'Bob' }
        }
      });

      // Unrelated class never leaked
      expect(JSON.stringify(withDate)).not.toContain('sub-other-class');

      // Headed class unit annotated cleanly without unmatchedSubstitutions
      const unitKey = `${classId}:${sectionAId}`;
      expect(withDate.classSchedulesByUnit[unitKey].Monday[0].substitution.substituteTeacher.name).toBe('Alice');
      expect(withDate).not.toHaveProperty('unmatchedSubstitutions');
    });

    it('absent teacher on approved leave sees covered periods as ABSENT and uncovered periods normally', async () => {
      timetableRepository.findStaffProfileByUserId.mockResolvedValue({
        id: teacherRitaId,
        schoolId: schoolA,
        name: 'Rita',
        status: 'Active',
        staffType: 'teaching',
        user: { isActive: true }
      });
      timetableRepository.findTimetablePeriods.mockResolvedValueOnce([rawPeriod1, rawPeriod2]);
      substitutionRepository.findPublishedOverlayRows.mockResolvedValueOnce([
        // Only period 1 is covered; period 2 has no published substitute
        makePublishedRow({ id: subId1, timetablePeriodId: period1Id })
      ]);

      const res = await timetableService.getMySchedule(schoolA, teacherRitaActor, { date: mondayDate });
      expect(res.dateView.periods).toHaveLength(2);
      expect(res.dateView.periods[0].substitution.role).toBe('ABSENT');
      expect(res.dateView.periods[1].substitution).toBeUndefined();
    });
  });

  describe('Security, Parent/Student Isolation & Route Validation', () => {
    it('ignores date on Parent/Student and non-admin Teacher class endpoints, rejects invalid calendar dates (422), and never writes TimetablePeriod', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/timetables', timetableRoutes);
      app.use((err, _req, res, _next) => {
        res.status(err.statusCode || 500).json({
          success: false,
          error: { code: err.code, message: err.message }
        });
      });

      accessScope.getAccessContext.mockResolvedValue({ hasAnyRole: false, hasAdminPanelRole: false });
      rbacService.getUserEffectivePermissions.mockResolvedValue({});

      // Parent calling /classes/:classId?date=... -> ignores date, zero overlay DB queries
      timetableRepository.findAuthorizedClassIdsForParent.mockResolvedValue([classId]);
      timetableRepository.findAuthorizedSectionIdsForParent.mockResolvedValue([sectionAId]);
      const pRes = await request(app)
        .get(`/api/v1/timetables/classes/${classId}?date=${mondayDate}`)
        .set('x-test-actor', JSON.stringify(parentActor));
      expect(pRes.status).toBe(200);
      expect(pRes.body.data).not.toHaveProperty('overlayDate');
      expect(pRes.body.data).not.toHaveProperty('overlayApplied');
      expect(pRes.body.data.schedule.Monday[0]).not.toHaveProperty('substitution');
      expect(substitutionRepository.findPublishedOverlayRows).not.toHaveBeenCalled();

      // Student calling /timetables?date=... -> ignores date, zero overlay DB queries
      timetableRepository.findStudentByUserId.mockResolvedValue({ id: 'stu-1', classId, sectionId: sectionAId });
      const sRes = await request(app)
        .get(`/api/v1/timetables?date=${mondayDate}`)
        .set('x-test-actor', JSON.stringify(studentActor));
      expect(sRes.status).toBe(200);
      expect(sRes.body.data[0]).not.toHaveProperty('substitution');
      expect(substitutionRepository.findPublishedOverlayRows).not.toHaveBeenCalled();

      // Teacher calling Admin class timetable endpoint with ?date=... -> never leaks school-wide overlay
      const tClassRes = await request(app)
        .get(`/api/v1/timetables/classes/${classId}?sectionId=${sectionAId}&date=${mondayDate}`)
        .set('x-test-actor', JSON.stringify(teacherAliceActor));
      expect(tClassRes.status).toBe(200);
      expect(tClassRes.body.data).not.toHaveProperty('overlayDate');
      expect(substitutionRepository.findPublishedOverlayRows).not.toHaveBeenCalled();

      // Invalid calendar date (Feb 30) rejected with ValidationError (400) on both class endpoint & my-schedule
      const badAdminDate = await request(app)
        .get(`/api/v1/timetables/classes/${classId}?date=2026-02-30`)
        .set('x-test-actor', JSON.stringify(adminActor));
      expect(badAdminDate.status).toBe(400);

      const badMyDate = await request(app)
        .get('/api/v1/timetables/my-schedule?date=not-a-date')
        .set('x-test-actor', JSON.stringify(teacherAliceActor));
      expect(badMyDate.status).toBe(400);

      // Spoofed teacherId on /my-schedule is ignored; resolves authenticated teacher from profile
      timetableRepository.findStaffProfileByUserId.mockResolvedValue({
        id: teacherAliceId,
        schoolId: schoolA,
        name: 'Alice',
        status: 'Active',
        staffType: 'teaching',
        user: { isActive: true }
      });
      timetableRepository.findTimetablePeriods.mockResolvedValueOnce([]);
      const spoofRes = await request(app)
        .get(`/api/v1/timetables/my-schedule?date=${mondayDate}&teacherId=${teacherRitaId}`)
        .set('x-test-actor', JSON.stringify(teacherAliceActor));
      expect(spoofRes.status).toBe(200);
      expect(spoofRes.body.data.teacherId).toBe(teacherAliceId);

      // TimetablePeriod writes never invoked
      expect(prisma.timetablePeriod.create).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.update).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.delete).not.toHaveBeenCalled();
    });
  });

  describe('Duplicate / Null-Section Filtering, Dedupe & Required Section Validation', () => {
    it('excludes null-section periods for classes with sections, dedupes by (day, period, subject, class), and exposes substitutionId/seenAt in dateView', async () => {
      timetableRepository.findStaffProfileByUserId.mockResolvedValue({
        id: teacherAliceId,
        schoolId: schoolA,
        name: 'Alice',
        status: 'Active',
        staffType: 'teaching',
        user: { isActive: true }
      });

      const staleNullSectionPeriod = {
        ...rawPeriod1,
        id: 'stale-null-sec',
        sectionId: null,
        section: null,
        teacherId: teacherAliceId,
        teacher: { id: teacherAliceId, name: 'Alice', email: 'alice@school.test', phone: null }
      };
      const validSectionAPeriod = {
        ...rawPeriod1,
        id: 'valid-sec-a',
        sectionId: sectionAId,
        section: { id: sectionAId, name: 'A' },
        teacherId: teacherAliceId,
        teacher: { id: teacherAliceId, name: 'Alice', email: 'alice@school.test', phone: null }
      };
      const duplicateSameSlot = {
        ...validSectionAPeriod,
        id: 'dup-same-slot'
      };

      timetableRepository.findTimetablePeriods.mockResolvedValueOnce([
        staleNullSectionPeriod,
        validSectionAPeriod,
        duplicateSameSlot
      ]);
      timetableRepository.findClassIdsWithSections.mockResolvedValueOnce([classId]);
      substitutionRepository.findPublishedOverlayRows.mockResolvedValueOnce([
        makePublishedRow({
          id: subId1,
          periodNumber: 3,
          startTime: '10:45',
          endTime: '11:30',
          seenAt: null,
          substituteTeacherId: teacherAliceId,
          substituteTeacher: { id: teacherAliceId, name: 'Alice' }
        })
      ]);

      const res = await timetableService.getMySchedule(schoolA, teacherAliceActor, { date: mondayDate });
      expect(res.subjectSchedule.Monday).toHaveLength(1);
      expect(res.subjectSchedule.Monday[0].id).toBe('valid-sec-a');
      expect(res.subjectSchedule.Monday[0].sectionName).toBe('A');

      const extraSub = res.dateView.periods.find((p) => p.isSubstitution);
      expect(extraSub).toMatchObject({
        substitutionId: subId1,
        seenAt: null
      });
    });

    it('rejects createTimetablePeriod, updateTimetablePeriod, and replaceClassTimetable without sectionId when the class has sections', async () => {
      timetableRepository.findClassInTenant.mockResolvedValue({ id: classId, name: 'Grade 10' });
      timetableRepository.findSubjectInTenant.mockResolvedValue({ id: subjectMathId, name: 'Math' });
      timetableRepository.findTeacherInTenant.mockResolvedValue({ id: teacherAliceId, name: 'Alice' });
      timetableRepository.findSectionIdsByClass.mockResolvedValue([sectionAId]);

      await expect(
        timetableService.createTimetablePeriod(schoolA, {
          classId,
          subjectId: subjectMathId,
          teacherId: teacherAliceId,
          dayOfWeek: 1,
          periodNumber: 1,
          startTime: '09:00',
          endTime: '09:45'
        })
      ).rejects.toThrow('Section is required');

      timetableRepository.findTimetablePeriodById.mockResolvedValueOnce({
        ...rawPeriod1,
        sectionId: sectionAId
      });
      await expect(
        timetableService.updateTimetablePeriod(schoolA, period1Id, { sectionId: null })
      ).rejects.toThrow('Section is required');

      await expect(
        timetableService.replaceClassTimetable(schoolA, classId, {
          schedule: {
            Monday: [
              { periodNumber: 1, startTime: '09:00', endTime: '09:45', subjectId: subjectMathId, teacherId: teacherAliceId }
            ]
          }
        })
      ).rejects.toThrow('Section is required');
    });
  });
});
