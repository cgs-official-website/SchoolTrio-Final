import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import * as substitutionService from './substitution.service.js';
import * as substitutionRepository from './substitution.repository.js';
import substitutionRoutes from './substitution.routes.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { prisma } from '../../database/prisma.client.js';
import * as rbacService from '../rbac/rbac.service.js';
import * as accessScope from '../../utils/access-scope.js';
import { ConflictError, NotFoundError } from '../../utils/app-error.js';

vi.mock('./substitution.repository.js');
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

// Bypass JWT network/DB verification in route authorization tests while exercising full RBAC + admin scope gates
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

describe('Substitution Module (Phase 2) - Service, Idempotent Generation & Authorization', () => {
  const schoolA = '11111111-1111-4111-8111-111111111111';
  const schoolB = '99999999-9999-4999-8999-999999999999';
  const leaveId = '22222222-2222-4222-8222-222222222222';
  const teacherId = '33333333-3333-4333-8333-333333333333';
  const nonTeachingId = '44444444-4444-4444-8444-444444444444';
  const classId = '55555555-5555-4555-8555-555555555555';
  const sectionId = '66666666-6666-4666-8666-666666666666';
  const subjectId = '77777777-7777-4777-8777-777777777777';
  const adminActor = { id: 'admin-1', schoolId: schoolA, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', name: 'Principal' };

  const baseTeacher = {
    id: teacherId,
    userId: 'user-t1',
    employeeId: 'EMP101',
    name: 'Lalitha',
    designation: 'PGT Math',
    department: 'Mathematics'
  };

  // Monday 2026-12-14 .. Sunday 2026-12-20
  const baseLeave = {
    id: leaveId,
    schoolId: schoolA,
    applicantId: teacherId,
    leaveType: 'Casual Leave',
    startDate: '2026-12-14',
    endDate: '2026-12-20',
    reason: 'Personal',
    status: 'Approved'
  };

  const weeklyPeriods = [
    // Monday (1): Period 1 (with section) & Period 3 (whole class / sectionId null)
    { id: 'tp-mon-1', classId, sectionId, subjectId, teacherId, dayOfWeek: 1, periodNumber: 1, startTime: '09:00', endTime: '09:45' },
    { id: 'tp-mon-3', classId, sectionId: null, subjectId, teacherId, dayOfWeek: 1, periodNumber: 3, startTime: '10:30', endTime: '11:15' },
    // Tuesday (2): Period 2
    { id: 'tp-tue-2', classId, sectionId, subjectId, teacherId, dayOfWeek: 2, periodNumber: 2, startTime: '09:45', endTime: '10:30' },
    // Friday (5): Period 4
    { id: 'tp-fri-4', classId, sectionId, subjectId, teacherId, dayOfWeek: 5, periodNumber: 4, startTime: '11:30', endTime: '12:15' }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    substitutionRepository.runTransaction.mockImplementation(async (cb) => cb({ __isTx: true }));
    substitutionRepository.findLeaveById.mockResolvedValue(baseLeave);
    substitutionRepository.findTeachingStaffById.mockResolvedValue(baseTeacher);
    substitutionRepository.findTeachingStaffByIds.mockResolvedValue([baseTeacher]);
    substitutionRepository.findTeacherTimetablePeriods.mockResolvedValue(weeklyPeriods);
    substitutionRepository.findHolidaysInRange.mockResolvedValue([]);
    substitutionRepository.aggregateCountsByLeaveIds.mockResolvedValue([]);
    substitutionRepository.findAssignmentsByLeaveId.mockResolvedValue([]);
    substitutionRepository.countAssignmentsByLeaveId.mockResolvedValue(0);
    substitutionRepository.createSubstitutionSlotsIdempotent.mockResolvedValue({ count: 0 });
  });

  describe('deriveSubstitutionStatus', () => {
    it('derives all 5 workflow states accurately and ignores CANCELLED rows unless none active', () => {
      expect(substitutionService.deriveSubstitutionStatus({ total: 0, pending: 0, assigned: 0, published: 0, cancelled: 0 })).toBe('NOT_GENERATED');
      expect(substitutionService.deriveSubstitutionStatus({ total: 2, pending: 0, assigned: 0, published: 0, cancelled: 2 })).toBe('NOT_GENERATED');
      expect(substitutionService.deriveSubstitutionStatus({ total: 4, pending: 3, assigned: 0, published: 0, cancelled: 1 })).toBe('PENDING');
      expect(substitutionService.deriveSubstitutionStatus({ total: 4, pending: 1, assigned: 2, published: 0, cancelled: 1 })).toBe('PARTIALLY_ASSIGNED');
      expect(substitutionService.deriveSubstitutionStatus({ total: 4, pending: 1, assigned: 0, published: 2, cancelled: 1 })).toBe('PARTIALLY_ASSIGNED');
      expect(substitutionService.deriveSubstitutionStatus({ total: 4, pending: 0, assigned: 2, published: 1, cancelled: 1 })).toBe('ASSIGNED');
      expect(substitutionService.deriveSubstitutionStatus({ total: 4, pending: 0, assigned: 0, published: 3, cancelled: 1 })).toBe('PUBLISHED');
    });
  });

  describe('generateSubstitutions', () => {
    // School "today" is Monday 2026-12-14; the day-by-day window is 14th (today) and 15th (tomorrow).
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-14T06:00:00Z'));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('generates slots for a single-day leave using matching weekday timetable', async () => {
      const mondayLeave = { ...baseLeave, startDate: '2026-12-14', endDate: '2026-12-14' };
      substitutionRepository.findLeaveById.mockResolvedValueOnce(mondayLeave);
      substitutionRepository.createSubstitutionSlotsIdempotent.mockImplementationOnce(async (rows) => ({ count: rows.length }));
      substitutionRepository.countAssignmentsByLeaveId.mockResolvedValueOnce(2);

      const res = await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date: '2026-12-14' });

      expect(res).toEqual({
        leaveId,
        date: '2026-12-14',
        created: 2,
        alreadyExisted: 0,
        skippedDates: [],
        totalRows: 2
      });
      const inserted = substitutionRepository.createSubstitutionSlotsIdempotent.mock.calls[0][0];
      expect(inserted).toEqual([
        expect.objectContaining({
          schoolId: schoolA,
          leaveApplicationId: leaveId,
          timetablePeriodId: 'tp-mon-1',
          date: '2026-12-14',
          absentTeacherId: teacherId,
          substituteTeacherId: null,
          classId,
          sectionId,
          subjectId,
          periodNumber: 1,
          startTime: '09:00',
          endTime: '09:45',
          status: 'PENDING'
        }),
        expect.objectContaining({
          timetablePeriodId: 'tp-mon-3',
          date: '2026-12-14',
          sectionId: null,
          periodNumber: 3,
          status: 'PENDING'
        })
      ]);
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ actionPerformed: 'GENERATE_SUBSTITUTION_ROWS', entityId: leaveId })
      );
      expect(prisma.timetablePeriod.create).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.update).not.toHaveBeenCalled();
      expect(prisma.timetablePeriod.delete).not.toHaveBeenCalled();
    });

    it('multi-day leave: generates only the chosen date, never the whole range', async () => {
      // Leave 14..20 Dec; only Monday 14 Dec (2 periods) must be created.
      substitutionRepository.createSubstitutionSlotsIdempotent.mockImplementationOnce(async (rows) => ({ count: rows.length }));
      substitutionRepository.countAssignmentsByLeaveId.mockResolvedValueOnce(2);

      const res = await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date: '2026-12-14' });

      expect(res.date).toBe('2026-12-14');
      expect(res.created).toBe(2);
      const inserted = substitutionRepository.createSubstitutionSlotsIdempotent.mock.calls[0][0];
      expect(inserted.every((r) => r.date === '2026-12-14')).toBe(true);
    });

    it("allows tomorrow (the day before the leave day) and reports a holiday as skipped", async () => {
      substitutionRepository.findHolidaysInRange.mockResolvedValueOnce([
        { id: 'h1', title: 'Founder Day', date: '2026-12-15', endDate: null, audience: 'all' }
      ]);
      substitutionRepository.createSubstitutionSlotsIdempotent.mockImplementationOnce(async (rows) => ({ count: rows.length }));

      const res = await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date: '2026-12-15' });

      expect(res.created).toBe(0);
      expect(res.skippedDates).toEqual([{ date: '2026-12-15', reason: 'HOLIDAY' }]);
    });

    it('defaults to the first assignable leave date when no date is supplied', async () => {
      substitutionRepository.createSubstitutionSlotsIdempotent.mockImplementationOnce(async (rows) => ({ count: rows.length }));
      const res = await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor);
      expect(res.date).toBe('2026-12-14');
    });

    it('rejects dates beyond tomorrow, past dates, and dates outside the leave with DATE_NOT_ASSIGNABLE', async () => {
      for (const date of ['2026-12-16', '2026-12-13', '2026-12-25']) {
        await expect(
          substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date })
        ).rejects.toMatchObject({ statusCode: 409, code: 'DATE_NOT_ASSIGNABLE' });
      }
      expect(substitutionRepository.createSubstitutionSlotsIdempotent).not.toHaveBeenCalled();
    });

    it('is idempotent on repeated calls and never modifies ASSIGNED, PUBLISHED, or CANCELLED rows', async () => {
      // Stateful in-memory DB enforcing the nullable-safe expression unique key
      const store = [];
      const slotKey = (r) =>
        `${r.schoolId}|${r.leaveApplicationId}|${r.date}|${r.periodNumber}|${r.classId}|${r.sectionId || '00000000-0000-0000-0000-000000000000'}`;

      substitutionRepository.findLeaveById.mockResolvedValue({
        ...baseLeave,
        startDate: '2026-12-14',
        endDate: '2026-12-15'
      });
      substitutionRepository.createSubstitutionSlotsIdempotent.mockImplementation(async (rows) => {
        let count = 0;
        const existingKeys = new Set(store.map(slotKey));
        for (const r of rows) {
          const k = slotKey(r);
          if (!existingKeys.has(k)) {
            existingKeys.add(k);
            store.push({ id: `row-${store.length + 1}`, ...r });
            count += 1;
          }
        }
        return { count };
      });
      substitutionRepository.countAssignmentsByLeaveId.mockImplementation(async () => store.length);

      // Run 1: Monday only (2 periods, including null sectionId) => 2 rows; Tuesday run adds 1 more
      const run1a = await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date: '2026-12-14' });
      expect(run1a.created).toBe(2);
      const run1 = await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date: '2026-12-15' });
      expect(run1).toEqual({
        leaveId,
        date: '2026-12-15',
        created: 1,
        alreadyExisted: 0,
        skippedDates: [],
        totalRows: 3
      });

      // Simulate Admin workflow progression & cancellation on those rows
      store[0].status = 'ASSIGNED';
      store[0].substituteTeacherId = 'sub-t1';
      store[1].status = 'PUBLISHED'; // sectionId was null here
      store[1].substituteTeacherId = 'sub-t2';
      store[2].status = 'CANCELLED';

      // Run 2: Idempotent, creates 0, leaves ASSIGNED / PUBLISHED / CANCELLED intact
      await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date: '2026-12-15' });
      const run2 = await substitutionService.generateSubstitutions(schoolA, leaveId, adminActor, { date: '2026-12-14' });
      expect(run2).toEqual({
        leaveId,
        date: '2026-12-14',
        created: 0,
        alreadyExisted: 2,
        skippedDates: [],
        totalRows: 3
      });
      expect(store.map((r) => r.status)).toEqual(['ASSIGNED', 'PUBLISHED', 'CANCELLED']);
      expect(store[0].substituteTeacherId).toBe('sub-t1');
      expect(store[1].substituteTeacherId).toBe('sub-t2');
    });

    it('rejects Pending, Rejected, and Cancelled leaves with 409 ConflictError', async () => {
      for (const badStatus of ['Pending', 'Rejected', 'Cancelled']) {
        substitutionRepository.findLeaveById.mockResolvedValueOnce({ ...baseLeave, status: badStatus });
        await expect(substitutionService.generateSubstitutions(schoolA, leaveId, adminActor)).rejects.toThrow(ConflictError);
      }
      expect(substitutionRepository.createSubstitutionSlotsIdempotent).not.toHaveBeenCalled();
    });

    it('rejects non-teaching staff or student leaves with 409 ConflictError', async () => {
      substitutionRepository.findTeachingStaffById.mockResolvedValueOnce(null);
      await expect(substitutionService.generateSubstitutions(schoolA, leaveId, adminActor)).rejects.toThrow(ConflictError);
      expect(substitutionRepository.createSubstitutionSlotsIdempotent).not.toHaveBeenCalled();
    });

    it('rejects reversed or >90-day leave date ranges with 422 before creating any rows', async () => {
      substitutionRepository.findLeaveById.mockResolvedValueOnce({
        ...baseLeave,
        startDate: '2026-12-20',
        endDate: '2026-12-18'
      });
      await expect(substitutionService.generateSubstitutions(schoolA, leaveId, adminActor)).rejects.toMatchObject({
        statusCode: 422
      });

      substitutionRepository.findLeaveById.mockResolvedValueOnce({
        ...baseLeave,
        startDate: '2026-01-01',
        endDate: '2026-04-02' // 92 days
      });
      await expect(substitutionService.generateSubstitutions(schoolA, leaveId, adminActor)).rejects.toMatchObject({
        statusCode: 422
      });
      expect(substitutionRepository.createSubstitutionSlotsIdempotent).not.toHaveBeenCalled();
    });
  });

  describe('listAbsences & getAbsenceDetail', () => {
    it('lists only Approved teaching staff leaves within tenant and derives counts, workingDays, and status', async () => {
      const leavePendingOrNonTeaching = { ...baseLeave, id: 'l-nonteaching', applicantId: nonTeachingId };
      substitutionRepository.findApprovedLeaves.mockResolvedValueOnce([
        baseLeave,
        leavePendingOrNonTeaching
      ]);
      // Only teaching staff returned -> non-teaching / student filtered out automatically
      substitutionRepository.findTeachingStaffByIds.mockResolvedValueOnce([baseTeacher]);
      substitutionRepository.aggregateCountsByLeaveIds.mockResolvedValueOnce([
        { leaveApplicationId: leaveId, status: 'PENDING', _count: { _all: 1 } },
        { leaveApplicationId: leaveId, status: 'ASSIGNED', _count: { _all: 2 } },
        { leaveApplicationId: leaveId, status: 'CANCELLED', _count: { _all: 1 } }
      ]);

      const result = await substitutionService.listAbsences(schoolA, { page: 1, limit: 20 });

      expect(substitutionRepository.findApprovedLeaves).toHaveBeenCalledWith(schoolA, {
        dateFrom: undefined,
        dateTo: undefined
      });
      expect(result.absences).toHaveLength(1);
      expect(result.absences[0]).toEqual({
        leaveId,
        teacherId,
        teacherName: 'Lalitha',
        employeeId: 'EMP101',
        leaveType: 'Casual Leave',
        startDate: '2026-12-14',
        endDate: '2026-12-20',
        leaveDays: 7,
        workingDays: 3, // Mon (1), Tue (2), Fri (5) have periods; Wed/Thu/Sat = NO_PERIODS; Sun = SUNDAY
        leaveStatus: 'Approved',
        substitutionStatus: 'PARTIALLY_ASSIGNED',
        counts: {
          total: 4,
          pending: 1,
          assigned: 2,
          published: 0,
          cancelled: 1
        }
      });
    });

    it('supports search by teacher name/employeeId and filtering by substitutionStatus', async () => {
      const leave2Id = '22222222-2222-4222-8222-222222222299';
      const teacher2 = { id: 't2', employeeId: 'EMP202', name: 'Darun', designation: 'TGT', department: 'Science' };
      substitutionRepository.findApprovedLeaves.mockResolvedValueOnce([
        baseLeave,
        { ...baseLeave, id: leave2Id, applicantId: 't2' }
      ]);
      substitutionRepository.findTeachingStaffByIds.mockResolvedValueOnce([baseTeacher, teacher2]);
      substitutionRepository.aggregateCountsByLeaveIds.mockResolvedValueOnce([
        { leaveApplicationId: leaveId, status: 'PUBLISHED', _count: { _all: 2 } }
      ]);

      const publishedOnly = await substitutionService.listAbsences(schoolA, { status: 'PUBLISHED' });
      expect(publishedOnly.absences.map((a) => a.leaveId)).toEqual([leaveId]);

      // Reset mocks for search query
      substitutionRepository.findApprovedLeaves.mockResolvedValueOnce([
        baseLeave,
        { ...baseLeave, id: leave2Id, applicantId: 't2' }
      ]);
      substitutionRepository.findTeachingStaffByIds.mockResolvedValueOnce([baseTeacher, teacher2]);
      substitutionRepository.aggregateCountsByLeaveIds.mockResolvedValueOnce([]);
      const searchEmp = await substitutionService.listAbsences(schoolA, { search: 'emp202' });
      expect(searchEmp.absences).toHaveLength(1);
      expect(searchEmp.absences[0].teacherName).toBe('Darun');
    });

    it('returns generated: false and empty days on getAbsenceDetail without auto-generating', async () => {
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValueOnce([]);
      const detail = await substitutionService.getAbsenceDetail(schoolA, leaveId);

      expect(detail.generated).toBe(false);
      expect(detail.days).toEqual([]);
      expect(detail.substitutionStatus).toBe('NOT_GENERATED');
      expect(detail.skippedDates.length).toBeGreaterThan(0);
      expect(substitutionRepository.createSubstitutionSlotsIdempotent).not.toHaveBeenCalled();
    });

    it('returns grouped days ordered by date and periodNumber when generated rows exist', async () => {
      substitutionRepository.findAssignmentsByLeaveId.mockResolvedValueOnce([
        {
          id: 'sa-1',
          timetablePeriodId: 'tp-mon-1',
          date: '2026-12-14',
          classId,
          sectionId,
          subjectId,
          periodNumber: 1,
          startTime: '09:00',
          endTime: '09:45',
          status: 'ASSIGNED',
          assignmentType: 'MANUAL',
          substituteTeacherId: 'sub-1',
          class: { id: classId, name: '10' },
          section: { id: sectionId, name: 'A' },
          subject: { id: subjectId, name: 'Mathematics', code: 'MATH' },
          substituteTeacher: { id: 'sub-1', name: 'Darun', employeeId: 'EMP202' }
        },
        {
          id: 'sa-2',
          timetablePeriodId: 'tp-tue-2',
          date: '2026-12-15',
          classId,
          sectionId: null,
          subjectId,
          periodNumber: 2,
          startTime: '09:45',
          endTime: '10:30',
          status: 'PENDING',
          assignmentType: null,
          substituteTeacherId: null,
          class: { id: classId, name: '10' },
          section: null,
          subject: { id: subjectId, name: 'Mathematics', code: 'MATH' },
          substituteTeacher: null
        }
      ]);

      const detail = await substitutionService.getAbsenceDetail(schoolA, leaveId);
      expect(detail.generated).toBe(true);
      expect(detail.substitutionStatus).toBe('PARTIALLY_ASSIGNED');
      expect(detail.days).toHaveLength(2);
      expect(detail.days[0].date).toBe('2026-12-14');
      expect(detail.days[0].periods[0]).toMatchObject({
        className: '10',
        sectionName: 'A',
        subjectName: 'Mathematics',
        substituteTeacherName: 'Darun'
      });
      expect(detail.days[1].date).toBe('2026-12-15');
      expect(detail.days[1].periods[0].sectionName).toBeNull();
    });

    it('returns 404 on getAbsenceDetail for non-Approved, non-teaching, or cross-tenant leave', async () => {
      // Cross-tenant (not found)
      substitutionRepository.findLeaveById.mockResolvedValueOnce(null);
      await expect(substitutionService.getAbsenceDetail(schoolB, leaveId)).rejects.toThrow(NotFoundError);

      // Cancelled leave
      substitutionRepository.findLeaveById.mockResolvedValueOnce({ ...baseLeave, status: 'Cancelled' });
      await expect(substitutionService.getAbsenceDetail(schoolA, leaveId)).rejects.toThrow(NotFoundError);

      // Non-teaching staff
      substitutionRepository.findLeaveById.mockResolvedValueOnce(baseLeave);
      substitutionRepository.findTeachingStaffById.mockResolvedValueOnce(null);
      await expect(substitutionService.getAbsenceDetail(schoolA, leaveId)).rejects.toThrow(NotFoundError);
    });
  });

  describe('Route RBAC & Admin-Panel Scope Enforcement', () => {
    function createTestApp() {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/substitution', substitutionRoutes);
      app.use((err, _req, res, _next) => {
        const status = err.statusCode || 500;
        res.status(status).json({
          success: false,
          error: { message: err.message, code: err.code }
        });
      });
      return app;
    }

    it('blocks TEACHER-role users (403) on every admin substitution endpoint while allowing ADMIN (200)', async () => {
      const app = createTestApp();
      const teacherActor = {
        id: 'user-teacher-1',
        schoolId: schoolA,
        systemRole: 'TEACHER',
        role: 'TEACHER',
        staffProfile: { id: teacherId, staffType: 'teaching' }
      };

      // Teacher with default fallback (timetables.read = true, loginPanel !== 'admin') -> 403 on all 3 endpoints
      accessScope.getAccessContext.mockResolvedValue({ hasAnyRole: false, hasAdminPanelRole: false });
      rbacService.getUserEffectivePermissions.mockResolvedValue({});

      const tGetList = await request(app)
        .get('/api/v1/substitution/absences')
        .set('x-test-actor', JSON.stringify(teacherActor));
      expect(tGetList.status).toBe(403);

      const tGetDetail = await request(app)
        .get(`/api/v1/substitution/absences/${leaveId}`)
        .set('x-test-actor', JSON.stringify(teacherActor));
      expect(tGetDetail.status).toBe(403);

      const tPostGen = await request(app)
        .post(`/api/v1/substitution/absences/${leaveId}/generate`)
        .set('x-test-actor', JSON.stringify(teacherActor));
      expect(tPostGen.status).toBe(403);

      // Custom teacher-panel role that even has timetables edit granted -> still 403 because hasAdminPanelRole is false
      accessScope.getAccessContext.mockResolvedValue({ hasAnyRole: true, hasAdminPanelRole: false });
      rbacService.getUserEffectivePermissions.mockResolvedValue({
        timetables: { canRead: true, canCreate: true, canEdit: true, canDelete: false }
      });
      const customTeacherGen = await request(app)
        .post(`/api/v1/substitution/absences/${leaveId}/generate`)
        .set('x-test-actor', JSON.stringify(teacherActor));
      expect(customTeacherGen.status).toBe(403);

      // Built-in SCHOOL_ADMIN -> 200 on all three endpoints
      substitutionRepository.findApprovedLeaves.mockResolvedValue([baseLeave]);
      const aGetList = await request(app)
        .get('/api/v1/substitution/absences')
        .set('x-test-actor', JSON.stringify({ ...adminActor, schoolId: schoolA }));
      expect(aGetList.status).toBe(200);

      const aGetDetail = await request(app)
        .get(`/api/v1/substitution/absences/${leaveId}`)
        .set('x-test-actor', JSON.stringify({ ...adminActor, schoolId: schoolA }));
      expect(aGetDetail.status).toBe(200);

      const aPostGen = await request(app)
        .post(`/api/v1/substitution/absences/${leaveId}/generate`)
        .set('x-test-actor', JSON.stringify({ ...adminActor, schoolId: schoolA }));
      expect(aPostGen.status).toBe(200);
    });
  });
});
