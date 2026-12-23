import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { leaveRoutes, staffLeaveRoutes } from './leave.routes.js';
import * as leaveService from './leave.service.js';
import * as leaveRepository from './leave.repository.js';
import * as notificationsHelpers from '../notifications/notifications.helpers.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { errorMiddleware } from '../../middleware/error.middleware.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

const { mockActors } = vi.hoisted(() => ({
  mockActors: {
    current: null
  }
}));

vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    const actor = mockActors.current;
    req.auth = actor;
    req.user = actor;
    next();
  }
}));

vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    req.tenantId = mockActors.current?.schoolId;
    next();
  }
}));

vi.mock('../../middleware/rbac.middleware.js', () => ({
  requirePermission: () => (_req, _res, next) => next(),
  requireRole: () => (_req, _res, next) => next()
}));

vi.mock('./leave.repository.js', async () => {
  const actual = await vi.importActual('./leave.repository.js');
  return {
    ...actual,
    hasSubstitutionAssignmentsTable: vi.fn(),
    findLeaveById: vi.fn(),
    findTenantLeaves: vi.fn(),
    findStaffProfileByUserId: vi.fn(),
    findStaffLeaves: vi.fn(),
    findStaffLeaveById: vi.fn(),
    findClassTeacherScope: vi.fn(),
    isStudentInTeacherScope: vi.fn(),
    findSchoolTimezone: vi.fn(),
    resolveApplicantMap: vi.fn(),
    resolveActorNameMap: vi.fn(),
    cancelApprovedLeave: vi.fn(),
    cancelSubstitutionsForLeave: vi.fn(),
    countActiveSubstitutionsForLeave: vi.fn(),
    updateLeaveStatus: vi.fn()
  };
});

vi.mock('../../database/prisma.client.js', () => {
  const txMock = { __isTx: true };
  return {
    prisma: {
      $transaction: vi.fn(async (cb) => cb(txMock)),
      leaveApplication: { updateMany: vi.fn() },
      user: { findMany: vi.fn() },
      staffProfile: { findFirst: vi.fn() },
      substitutionAssignment: { findMany: vi.fn().mockResolvedValue([]) }
    }
  };
});

vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));

vi.mock('../notifications/notifications.helpers.js', () => ({
  notifyUsers: vi.fn().mockResolvedValue({ count: 1 }),
  parentUserIdsForStudent: vi.fn().mockResolvedValue([]),
  classTeacherUserIdsForSection: vi.fn().mockResolvedValue([]),
  adminUserIdsForSchool: vi.fn().mockResolvedValue(['admin-notif-1']),
  teacherUserIdForStaffProfile: vi.fn().mockResolvedValue('teacher-user-1')
}));

vi.mock('../notifications/notifications.repository.js', () => ({
  createNotification: vi.fn().mockResolvedValue({})
}));

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/leaves', leaveRoutes);
  app.use('/api/v1/staff', staffLeaveRoutes);
  app.use(errorMiddleware);
  return app;
}

function futureDateStr(daysAhead) {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return d.toISOString().slice(0, 10);
}

describe('Leave mandatory reject & cancel reasons (routes, service, repository)', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const leaveId = '22222222-2222-4222-8222-222222222222';
  const adminUserId = '33333333-3333-4333-8333-333333333333';
  const teacherUserId = '44444444-4444-4444-8444-444444444444';
  const staffProfileId = '55555555-5555-4555-8555-555555555555';
  const studentId = '66666666-6666-4666-8666-666666666666';
  const classId = '77777777-7777-4777-8777-777777777777';
  const sectionId = '88888888-8888-4888-8888-888888888888';

  const adminActor = {
    userId: adminUserId,
    schoolId,
    name: 'Principal Kumar',
    role: SYSTEM_ROLES.SCHOOL_ADMIN,
    systemRole: SYSTEM_ROLES.SCHOOL_ADMIN
  };

  const teacherActor = {
    userId: teacherUserId,
    schoolId,
    name: 'Lalitha',
    role: SYSTEM_ROLES.TEACHER,
    systemRole: SYSTEM_ROLES.TEACHER
  };

  const startDate = futureDateStr(5);
  const endDate = futureDateStr(6);

  const pendingStaffLeave = {
    id: leaveId,
    schoolId,
    applicantId: staffProfileId,
    applicantRole: 'teacher',
    leaveType: 'Casual',
    startDate,
    endDate,
    reason: 'Family event out of town',
    status: 'Pending',
    reviewedBy: null,
    createdAt: new Date('2026-12-10T09:00:00.000Z'),
    customData: {
      leaveSubType: 'Casual',
      supportingDoc: { name: 'doc.pdf', url: 'https://example.com/doc.pdf' }
    }
  };

  const approvedStaffLeave = {
    ...pendingStaffLeave,
    status: 'Approved',
    reviewedBy: adminUserId
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockActors.current = adminActor;
    leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValue(true);
    leaveRepository.findSchoolTimezone.mockResolvedValue('Asia/Kolkata');
    leaveRepository.cancelSubstitutionsForLeave.mockResolvedValue({ count: 0, affectedRows: [] });
    leaveRepository.resolveApplicantMap.mockResolvedValue(
      new Map([[staffProfileId, { applicantName: 'Lalitha', applicantRole: 'teacher', userId: teacherUserId }]])
    );
    leaveRepository.resolveActorNameMap.mockResolvedValue(
      new Map([
        [adminUserId, 'Principal Kumar'],
        [teacherUserId, 'Lalitha']
      ])
    );
    notificationsHelpers.teacherUserIdForStaffProfile.mockResolvedValue(teacherUserId);
    notificationsHelpers.notifyUsers.mockResolvedValue({ count: 1 });
  });

  describe('HTTP route validation (Express + Zod + errorMiddleware)', () => {
    it('returns 400 when Reject has no remarks, whitespace-only, 4 chars, or 501 chars', async () => {
      const app = buildApp();

      const cases = [
        { status: 'Rejected' },
        { status: 'Rejected', remarks: '    ' },
        { status: 'Rejected', remarks: 'abcd' },
        { status: 'Rejected', remarks: 'a'.repeat(501) }
      ];

      for (const body of cases) {
        const res = await request(app)
          .patch(`/api/v1/leaves/${leaveId}/status`)
          .send(body);
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      }
      expect(leaveRepository.updateLeaveStatus).not.toHaveBeenCalled();
    });

    it('returns 200 on Reject with trimmed valid remarks and includes reviewRemarks + reviewedByName + reviewedAt', async () => {
      const app = buildApp();
      const updatedRow = {
        ...pendingStaffLeave,
        status: 'Rejected',
        reviewedBy: adminUserId,
        customData: {
          ...pendingStaffLeave.customData,
          reviewRemarks: 'Exams scheduled that week',
          reviewedAt: '2026-12-16T10:00:00.000Z',
          reviewedByName: 'Principal Kumar'
        }
      };

      leaveRepository.findLeaveById.mockResolvedValueOnce(updatedRow);
      leaveRepository.updateLeaveStatus.mockResolvedValueOnce(1);

      const res = await request(app)
        .patch(`/api/v1/leaves/${leaveId}/status`)
        .send({ status: 'Rejected', remarks: '  Exams scheduled that week  ' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('Rejected');
      expect(res.body.data.reviewRemarks).toBe('Exams scheduled that week');
      expect(res.body.data.reviewedByName).toBe('Principal Kumar');
      expect(res.body.data.reviewedAt).toBe('2026-12-16T10:00:00.000Z');
      expect(leaveRepository.updateLeaveStatus).toHaveBeenCalledWith(
        schoolId,
        leaveId,
        'Rejected',
        adminUserId,
        expect.objectContaining({ reviewRemarks: 'Exams scheduled that week' })
      );
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          actionPerformed: 'REJECT_LEAVE',
          modifiedFields: expect.objectContaining({ remarks: 'Exams scheduled that week' })
        })
      );
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          userIds: [teacherUserId],
          type: 'leave',
          message: expect.stringContaining('Reason: Exams scheduled that week')
        })
      );
    });

    it('returns 200 on Approve with NO remarks', async () => {
      const app = buildApp();
      leaveRepository.findLeaveById.mockResolvedValueOnce({
        ...pendingStaffLeave,
        status: 'Approved',
        reviewedBy: adminUserId
      });
      leaveRepository.updateLeaveStatus.mockResolvedValueOnce(1);

      const res = await request(app)
        .patch(`/api/v1/leaves/${leaveId}/status`)
        .send({ status: 'Approved' });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('Approved');
    });

    it('returns 400 on admin Cancel and staff Cancel with missing, blank, 4-char, or 501-char cancelReason', async () => {
      const app = buildApp();
      const invalidPayloads = [
        {},
        { cancelReason: '    ' },
        { cancelReason: 'no..' },
        { cancelReason: 'x'.repeat(501) }
      ];

      for (const body of invalidPayloads) {
        const adminRes = await request(app)
          .post(`/api/v1/leaves/${leaveId}/cancel`)
          .send(body);
        expect(adminRes.status).toBe(400);

        mockActors.current = teacherActor;
        const staffRes = await request(app)
          .post(`/api/v1/staff/me/leaves/${leaveId}/cancel`)
          .send(body);
        expect(staffRes.status).toBe(400);
        mockActors.current = adminActor;
      }
      expect(leaveRepository.cancelApprovedLeave).not.toHaveBeenCalled();
    });

    it('returns 200 on admin Cancel with valid cancelReason and returns cancelledByName + cancelReason + cancelledAt', async () => {
      const app = buildApp();
      const cancelledRow = {
        ...approvedStaffLeave,
        status: 'Cancelled',
        customData: {
          ...approvedStaffLeave.customData,
          cancelReason: 'Inspection visit announced',
          cancelledAt: '2026-12-16T11:00:00.000Z',
          cancelledBy: adminUserId,
          cancelledByName: 'Principal Kumar'
        }
      };

      leaveRepository.findLeaveById
        .mockResolvedValueOnce(approvedStaffLeave)
        .mockResolvedValueOnce(cancelledRow);
      leaveRepository.cancelApprovedLeave.mockResolvedValueOnce(1);

      const res = await request(app)
        .post(`/api/v1/leaves/${leaveId}/cancel`)
        .send({ cancelReason: '  Inspection visit announced  ' });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('Cancelled');
      expect(res.body.data.cancelReason).toBe('Inspection visit announced');
      expect(res.body.data.cancelledByName).toBe('Principal Kumar');
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          userIds: [teacherUserId],
          message: expect.stringContaining('Reason: Inspection visit announced')
        })
      );
    });

    it('requires mandatory remarks when class teacher rejects a student leave on PATCH /staff/me/class-leaves/:id/status', async () => {
      const app = buildApp();
      mockActors.current = teacherActor;

      const badRes = await request(app)
        .patch(`/api/v1/staff/me/class-leaves/${leaveId}/status`)
        .send({ status: 'Rejected' });
      expect(badRes.status).toBe(400);

      const pendingStudentLeave = {
        id: leaveId,
        schoolId,
        applicantId: studentId,
        applicantRole: 'student',
        leaveType: 'Sick',
        startDate,
        endDate,
        reason: 'Fever',
        status: 'Pending',
        createdAt: new Date('2026-12-10T09:00:00.000Z'),
        customData: null
      };
      const rejectedStudentLeave = {
        ...pendingStudentLeave,
        status: 'Rejected',
        reviewedBy: teacherUserId,
        customData: {
          reviewRemarks: 'Medical certificate required',
          reviewedAt: '2026-12-16T11:30:00.000Z',
          reviewedByName: 'Lalitha'
        }
      };

      leaveRepository.findStaffProfileByUserId.mockResolvedValueOnce({
        id: staffProfileId,
        schoolId,
        userId: teacherUserId,
        name: 'Lalitha'
      });
      leaveRepository.findClassTeacherScope.mockResolvedValueOnce({
        sectionIds: [sectionId],
        wholeClassIds: []
      });
      leaveRepository.isStudentInTeacherScope.mockResolvedValueOnce(true);
      leaveRepository.findLeaveById
        .mockResolvedValueOnce(pendingStudentLeave)
        .mockResolvedValueOnce(rejectedStudentLeave);
      leaveRepository.resolveApplicantMap.mockResolvedValueOnce(
        new Map([[studentId, { applicantName: 'Ananya', applicantRole: 'student', classId, sectionId }]])
      );
      leaveRepository.resolveActorNameMap.mockResolvedValueOnce(
        new Map([[teacherUserId, 'Lalitha']])
      );
      leaveRepository.updateLeaveStatus.mockResolvedValueOnce(1);
      notificationsHelpers.parentUserIdsForStudent.mockResolvedValueOnce(['parent-user-1']);

      const goodRes = await request(app)
        .patch(`/api/v1/staff/me/class-leaves/${leaveId}/status`)
        .send({ status: 'Rejected', remarks: 'Medical certificate required' });

      expect(goodRes.status).toBe(200);
      expect(goodRes.body.data.reviewRemarks).toBe('Medical certificate required');
      expect(goodRes.body.data.reviewedByName).toBe('Lalitha');
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          userIds: ['parent-user-1'],
          message: expect.stringContaining('Reason: Medical certificate required')
        })
      );
    });
  });

  describe('Repository customData merge, teacher isolation, legacy null rows & resilience', () => {
    it('merges reviewRemarks/cancelled metadata cleanly into existing customData and handles legacy customData: null', async () => {
      const actualRepo = await vi.importActual('./leave.repository.js');
      const existingCustomData = {
        supportingDoc: { name: 'medical.pdf', url: 'https://cdn/doc.pdf' },
        leaveSubType: 'Medical'
      };
      const fakeTx = {
        leaveApplication: {
          findFirst: vi.fn().mockResolvedValue({ customData: existingCustomData }),
          updateMany: vi.fn().mockResolvedValue({ count: 1 })
        }
      };

      await actualRepo.updateLeaveStatus(
        schoolId,
        leaveId,
        'Rejected',
        adminUserId,
        {
          reviewRemarks: 'Need prior approval',
          reviewedAt: '2026-12-16T09:00:00.000Z',
          reviewedByName: 'Principal Kumar'
        },
        fakeTx
      );

      expect(fakeTx.leaveApplication.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Rejected',
            reviewedBy: adminUserId,
            customData: {
              supportingDoc: { name: 'medical.pdf', url: 'https://cdn/doc.pdf' },
              leaveSubType: 'Medical',
              reviewRemarks: 'Need prior approval',
              reviewedAt: '2026-12-16T09:00:00.000Z',
              reviewedByName: 'Principal Kumar'
            }
          })
        })
      );

      // Legacy null customData row safely merges cancel fields without throwing
      await actualRepo.cancelApprovedLeave(
        schoolId,
        leaveId,
        adminUserId,
        {
          cancelReason: 'Event postponed',
          cancelledByName: 'Principal Kumar',
          existingCustomData: null
        },
        fakeTx
      );
      expect(fakeTx.leaveApplication.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Cancelled',
            customData: expect.objectContaining({
              cancelReason: 'Event postponed',
              cancelledBy: adminUserId,
              cancelledByName: 'Principal Kumar'
            })
          })
        })
      );
    });

    it('scopes getStaffLeaves strictly to caller staffProfile.id and formats null customData rows safely', async () => {
      leaveRepository.findStaffProfileByUserId.mockResolvedValueOnce({
        id: staffProfileId,
        schoolId,
        userId: teacherUserId,
        name: 'Lalitha'
      });
      leaveRepository.findStaffLeaves.mockResolvedValueOnce({
        total: 2,
        leaves: [
          {
            ...pendingStaffLeave,
            status: 'Rejected',
            reviewedBy: adminUserId,
            customData: {
              reviewRemarks: 'Shortage of invigilators',
              reviewedAt: '2026-12-16T10:15:00.000Z'
            }
          },
          {
            id: '99999999-9999-4999-8999-999999999999',
            schoolId,
            applicantId: staffProfileId,
            applicantRole: 'teacher',
            leaveType: 'Earned',
            startDate,
            endDate,
            reason: 'Legacy leave row',
            status: 'Rejected',
            reviewedBy: null,
            createdAt: new Date('2026-12-01T08:00:00.000Z'),
            customData: null
          }
        ]
      });

      const res = await leaveService.getStaffLeaves(schoolId, teacherActor, {});
      expect(leaveRepository.findStaffLeaves).toHaveBeenCalledWith(schoolId, staffProfileId, expect.any(Object));
      expect(res.leaves[0].reviewRemarks).toBe('Shortage of invigilators');
      expect(res.leaves[0].reviewedByName).toBe('Principal Kumar');
      expect(res.leaves[1].reviewRemarks).toBeNull();
      expect(res.leaves[1].cancelReason).toBeNull();
    });

    it('does not roll back Reject or Cancel if notifyUsers rejects, and truncates long notification reasons', async () => {
      const longReason = 'R'.repeat(300);
      leaveRepository.findLeaveById.mockResolvedValueOnce({
        ...pendingStaffLeave,
        status: 'Rejected',
        reviewedBy: adminUserId,
        customData: { reviewRemarks: longReason }
      });
      leaveRepository.updateLeaveStatus.mockResolvedValueOnce(1);
      notificationsHelpers.notifyUsers.mockRejectedValueOnce(new Error('Notification outage'));

      const rejected = await leaveService.updateLeaveStatus(schoolId, leaveId, 'Rejected', adminActor, {
        remarks: longReason
      });
      expect(rejected.status).toBe('Rejected');
      expect(rejected.reviewRemarks).toBe(longReason);
      const sentMsg = notificationsHelpers.notifyUsers.mock.calls[0][0].message;
      expect(sentMsg.length).toBeLessThan(320);
      expect(sentMsg).toContain('...');

      notificationsHelpers.notifyUsers.mockRejectedValueOnce(new Error('Notification outage'));
      leaveRepository.findLeaveById
        .mockResolvedValueOnce(approvedStaffLeave)
        .mockResolvedValueOnce({
          ...approvedStaffLeave,
          status: 'Cancelled',
          customData: { cancelReason: 'Emergency duty assigned' }
        });
      leaveRepository.cancelApprovedLeave.mockResolvedValueOnce(1);

      const cancelled = await leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Emergency duty assigned');
      expect(cancelled.status).toBe('Cancelled');
      expect(cancelled.cancelReason).toBe('Emergency duty assigned');
    });
  });
});
