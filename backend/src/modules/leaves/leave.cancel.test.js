import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as leaveService from './leave.service.js';
import * as leaveRepository from './leave.repository.js';
import * as leaveSchemas from './leave.schemas.js';
import * as notificationsHelpers from '../notifications/notifications.helpers.js';
import * as notificationsRepository from '../notifications/notifications.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { AppError, ConflictError, NotFoundError } from '../../utils/app-error.js';

vi.mock('./leave.repository.js', async () => {
  const actual = await vi.importActual('./leave.repository.js');
  return {
    ...actual,
    hasSubstitutionAssignmentsTable: vi.fn(),
    findLeaveById: vi.fn(),
    findTenantLeaves: vi.fn(),
    findStaffProfileByUserId: vi.fn(),
    findStaffLeaveById: vi.fn(),
    findSchoolTimezone: vi.fn(),
    resolveApplicantMap: vi.fn(),
    cancelApprovedLeave: vi.fn(),
    cancelSubstitutionsForLeave: vi.fn(),
    countActiveSubstitutionsForLeave: vi.fn(),
    deleteLeave: vi.fn(),
    updateLeaveStatus: vi.fn()
  };
});

vi.mock('../../database/prisma.client.js', () => {
  const txMock = {
    __isTx: true,
    academicYear: { findFirst: vi.fn().mockResolvedValue(null) },
    schoolSetting: { findFirst: vi.fn().mockResolvedValue(null) }
  };
  return {
    prisma: {
      $transaction: vi.fn(async (cb) => cb(txMock)),
      staffProfile: { findFirst: vi.fn() },
      substitutionAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      academicYear: { findFirst: vi.fn().mockResolvedValue(null) },
      schoolSetting: { findFirst: vi.fn().mockResolvedValue(null) }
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
  teacherUserIdForStaffProfile: vi.fn().mockResolvedValue(null)
}));

vi.mock('../notifications/notifications.repository.js', () => ({
  createNotification: vi.fn().mockResolvedValue({})
}));

function shiftYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

describe('Leave Cancelled status, date restrictions & substitution guards', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const leaveId = '22222222-2222-4222-8222-222222222222';
  const staffProfileId = '33333333-3333-4333-8333-333333333333';
  const staffUserId = '44444444-4444-4444-8444-444444444444';
  const adminUserId = '55555555-5555-4555-8555-555555555555';

  const adminActor = { id: adminUserId, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', name: 'Admin' };
  const staffActor = { id: staffUserId, systemRole: 'TEACHER', role: 'TEACHER', name: 'Lalitha' };

  const todayIst = leaveService.getTodayInTimezone('Asia/Kolkata');
  const futureDate = shiftYmd(todayIst, 3);
  const futureEndDate = shiftYmd(todayIst, 4);
  const pastDate = shiftYmd(todayIst, -3);

  const approvedStaffLeave = {
    id: leaveId,
    schoolId,
    applicantId: staffProfileId,
    leaveType: 'Sick Leave',
    startDate: futureDate,
    endDate: futureEndDate,
    reason: 'Fever',
    status: 'Approved',
    reviewedBy: adminUserId,
    customData: { applicantRole: 'teacher', applicantName: 'Lalitha' },
    createdAt: new Date('2026-12-15T10:00:00Z'),
    updatedAt: new Date('2026-12-15T11:00:00Z')
  };

  beforeEach(() => {
    vi.clearAllMocks();
    leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValue(true);
    leaveRepository.findLeaveById.mockResolvedValue(approvedStaffLeave);
    leaveRepository.findStaffProfileByUserId.mockResolvedValue({
      id: staffProfileId,
      schoolId,
      userId: staffUserId,
      name: 'Lalitha',
      staffType: 'teaching'
    });
    leaveRepository.findStaffLeaveById.mockResolvedValue(approvedStaffLeave);
    leaveRepository.findSchoolTimezone.mockResolvedValue('Asia/Kolkata');
    leaveRepository.cancelApprovedLeave.mockResolvedValue(1);
    leaveRepository.cancelSubstitutionsForLeave.mockResolvedValue({ count: 2, affectedRows: [] });
    leaveRepository.countActiveSubstitutionsForLeave.mockResolvedValue(0);
    leaveRepository.deleteLeave.mockResolvedValue(1);
    leaveRepository.resolveApplicantMap.mockResolvedValue(
      new Map([[staffProfileId, { userId: staffUserId, applicantName: 'Lalitha', applicantRole: 'teacher' }]])
    );
  });

  it('validates Cancelled status across leave Zod schemas', () => {
    expect(
      leaveSchemas.updateLeaveStatusSchema.body.safeParse({ status: 'Cancelled', cancelReason: 'Plans changed' }).success
    ).toBe(true);
    expect(
      leaveSchemas.listLeavesSchema.query.safeParse({ status: 'Cancelled' }).success
    ).toBe(true);
    expect(
      leaveSchemas.listStaffLeavesSchema.query.safeParse({ status: 'Cancelled' }).success
    ).toBe(true);
  });

  it('allows Admin to cancel an Approved leave via updateLeaveStatus and cancels substitutions', async () => {
    const cancelledRecord = {
      ...approvedStaffLeave,
      status: 'Cancelled',
      customData: { ...approvedStaffLeave.customData, cancelReason: 'Mistake' }
    };
    leaveRepository.findLeaveById
      .mockResolvedValueOnce(approvedStaffLeave)
      .mockResolvedValueOnce(cancelledRecord);

    const res = await leaveService.updateLeaveStatus(schoolId, leaveId, 'Cancelled', adminActor, {
      cancelReason: 'Mistake'
    });

    expect(res.status).toBe('Cancelled');
    expect(res.cancelReason).toBe('Mistake');
    expect(leaveRepository.cancelApprovedLeave).toHaveBeenCalledWith(
      schoolId,
      leaveId,
      adminUserId,
      expect.objectContaining({ cancelReason: 'Mistake' }),
      expect.any(Object)
    );
    expect(leaveRepository.cancelSubstitutionsForLeave).toHaveBeenCalledWith(
      schoolId,
      leaveId,
      expect.objectContaining({ cancelReason: 'Mistake' }),
      expect.any(Object)
    );
    expect(notificationsHelpers.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({ schoolId, userIds: [staffUserId], type: 'leave' })
    );
  });

  it('allows staff member to self-cancel a future Approved leave and notifies school/admins', async () => {
    const cancelledRecord = {
      ...approvedStaffLeave,
      status: 'Cancelled',
      customData: { ...approvedStaffLeave.customData, cancelReason: 'Recovered early' }
    };
    leaveRepository.findStaffLeaveById
      .mockResolvedValueOnce(approvedStaffLeave)
      .mockResolvedValueOnce(cancelledRecord);

    const res = await leaveService.cancelStaffLeave(schoolId, leaveId, staffActor, 'Recovered early');

    expect(res.status).toBe('Cancelled');
    expect(res.cancelReason).toBe('Recovered early');
    expect(leaveRepository.cancelApprovedLeave).toHaveBeenCalledWith(
      schoolId,
      leaveId,
      staffUserId,
      expect.objectContaining({ applicantId: staffProfileId, cancelReason: 'Recovered early' }),
      expect.any(Object)
    );
    expect(leaveRepository.cancelSubstitutionsForLeave).toHaveBeenCalledTimes(1);
    expect(notificationsRepository.createNotification).toHaveBeenCalledWith(
      schoolId,
      expect.objectContaining({ userId: null, type: 'leave_request' })
    );
  });

  it('rejects staff self-cancel when leave starts today (409 ConflictError)', async () => {
    leaveRepository.findStaffLeaveById.mockResolvedValueOnce({
      ...approvedStaffLeave,
      startDate: todayIst,
      endDate: todayIst
    });

    await expect(leaveService.cancelStaffLeave(schoolId, leaveId, staffActor)).rejects.toThrow(
      'This leave has already started or is today. Please contact the administrator to cancel it.'
    );
    expect(leaveRepository.cancelApprovedLeave).not.toHaveBeenCalled();
  });

  it('rejects staff self-cancel when leave started in the past (409 ConflictError)', async () => {
    leaveRepository.findStaffLeaveById.mockResolvedValueOnce({
      ...approvedStaffLeave,
      startDate: pastDate,
      endDate: todayIst
    });

    await expect(leaveService.cancelStaffLeave(schoolId, leaveId, staffActor)).rejects.toThrow(ConflictError);
    expect(leaveRepository.cancelApprovedLeave).not.toHaveBeenCalled();
  });

  it('allows Admin cancel of an Approved leave starting today or in the past', async () => {
    const todayLeave = { ...approvedStaffLeave, startDate: todayIst, endDate: todayIst };
    leaveRepository.findLeaveById
      .mockResolvedValueOnce(todayLeave)
      .mockResolvedValueOnce({ ...todayLeave, status: 'Cancelled' });

    const resToday = await leaveService.cancelLeave(schoolId, leaveId, adminActor);
    expect(resToday.status).toBe('Cancelled');

    const pastLeave = { ...approvedStaffLeave, startDate: pastDate, endDate: pastDate };
    leaveRepository.findLeaveById
      .mockResolvedValueOnce(pastLeave)
      .mockResolvedValueOnce({ ...pastLeave, status: 'Cancelled' });

    const resPast = await leaveService.cancelLeave(schoolId, leaveId, adminActor);
    expect(resPast.status).toBe('Cancelled');
  });

  it('rejects cancelling a Pending or Rejected leave with ConflictError', async () => {
    leaveRepository.findLeaveById.mockResolvedValueOnce({ ...approvedStaffLeave, status: 'Pending' });
    await expect(leaveService.cancelLeave(schoolId, leaveId, adminActor)).rejects.toThrow(ConflictError);

    leaveRepository.findStaffLeaveById.mockResolvedValueOnce({ ...approvedStaffLeave, status: 'Rejected' });
    await expect(leaveService.cancelStaffLeave(schoolId, leaveId, staffActor)).rejects.toThrow(ConflictError);
  });

  it('enforces tenant and ownership isolation with NotFoundError', async () => {
    leaveRepository.findLeaveById.mockResolvedValueOnce(null);
    await expect(leaveService.cancelLeave(schoolId, leaveId, adminActor)).rejects.toThrow(NotFoundError);

    leaveRepository.findStaffLeaveById.mockResolvedValueOnce(null);
    await expect(leaveService.cancelStaffLeave(schoolId, leaveId, staffActor)).rejects.toThrow(NotFoundError);
  });

  it('blocks Admin deleteLeave with 409 when Approved leave has active substitutions', async () => {
    leaveRepository.findLeaveById.mockResolvedValueOnce(approvedStaffLeave);
    leaveRepository.countActiveSubstitutionsForLeave.mockResolvedValueOnce(2);

    await expect(leaveService.deleteLeave(schoolId, leaveId, adminActor)).rejects.toThrow(
      'Cancel the leave first. Active substitution assignments exist for this leave.'
    );
    expect(leaveRepository.deleteLeave).not.toHaveBeenCalled();
  });

  it('allows Admin deleteLeave when Approved leave has only CANCELLED substitutions (count 0)', async () => {
    leaveRepository.findLeaveById.mockResolvedValueOnce(approvedStaffLeave);
    leaveRepository.countActiveSubstitutionsForLeave.mockResolvedValueOnce(0);

    const res = await leaveService.deleteLeave(schoolId, leaveId, adminActor);
    expect(res.success).toBe(true);
    expect(leaveRepository.deleteLeave).toHaveBeenCalledWith(schoolId, leaveId, expect.any(Object));
  });

  it('allows Admin deleteLeave on Pending leave without active substitution check', async () => {
    leaveRepository.findLeaveById.mockResolvedValueOnce({ ...approvedStaffLeave, status: 'Pending' });

    const res = await leaveService.deleteLeave(schoolId, leaveId, adminActor);
    expect(res.success).toBe(true);
    expect(leaveRepository.countActiveSubstitutionsForLeave).not.toHaveBeenCalled();
    expect(leaveRepository.deleteLeave).toHaveBeenCalledWith(schoolId, leaveId, expect.any(Object));
  });

  it('hasSubstitutionAssignmentsTable checks outside tx, caches only true, and never caches missing', async () => {
    const actualRepo = await vi.importActual('./leave.repository.js');
    actualRepo.resetSubstitutionTableCacheForTest();

    const fakeClientMissing = {
      substitutionAssignment: { findMany: vi.fn(), count: vi.fn() },
      $queryRaw: vi.fn().mockResolvedValue([{ regclass: null }])
    };
    expect(await actualRepo.hasSubstitutionAssignmentsTable(fakeClientMissing)).toBe(false);
    // Must re-query when still false (never caches missing)
    expect(await actualRepo.hasSubstitutionAssignmentsTable(fakeClientMissing)).toBe(false);
    expect(fakeClientMissing.$queryRaw).toHaveBeenCalledTimes(2);

    const fakeClientPresent = {
      substitutionAssignment: { findMany: vi.fn(), count: vi.fn() },
      $queryRaw: vi.fn().mockResolvedValue([{ regclass: 'substitution_assignments' }])
    };
    expect(await actualRepo.hasSubstitutionAssignmentsTable(fakeClientPresent)).toBe(true);
    // Cached once true -> subsequent calls do not re-query DB
    expect(await actualRepo.hasSubstitutionAssignmentsTable(fakeClientPresent)).toBe(true);
    expect(fakeClientPresent.$queryRaw).toHaveBeenCalledTimes(1);

    actualRepo.resetSubstitutionTableCacheForTest();
  });

  it('table missing: leave cancels cleanly and persists with zero substitution queries inside transaction', async () => {
    const actualRepo = await vi.importActual('./leave.repository.js');
    let committedLeave = { ...approvedStaffLeave };
    const subFindManySpy = vi.fn();
    const subUpdateSpy = vi.fn();

    prisma.$transaction.mockImplementationOnce(async (cb) => {
      let draftLeave = { ...committedLeave };
      let txAborted = false;
      const tx = {
        leaveApplication: {
          updateMany: vi.fn(async ({ where, data }) => {
            if (where.id === draftLeave.id && where.schoolId === draftLeave.schoolId && where.status === draftLeave.status) {
              draftLeave = { ...draftLeave, ...data };
              return { count: 1 };
            }
            return { count: 0 };
          })
        },
        substitutionAssignment: {
          findMany: async (...args) => { txAborted = true; return subFindManySpy(...args); },
          updateMany: async (...args) => { txAborted = true; return subUpdateSpy(...args); }
        }
      };
      await cb(tx);
      if (!txAborted) {
        committedLeave = draftLeave;
      }
    });

    leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValueOnce(false);
    leaveRepository.findLeaveById.mockImplementation(async () => committedLeave);
    leaveRepository.cancelApprovedLeave.mockImplementation((sId, lId, cBy, opts, tx) =>
      actualRepo.cancelApprovedLeave(sId, lId, cBy, opts, tx)
    );
    leaveRepository.cancelSubstitutionsForLeave.mockImplementation((sId, lId, opts, tx) =>
      actualRepo.cancelSubstitutionsForLeave(sId, lId, opts, tx)
    );

    const res = await leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Before migration');
    expect(res.status).toBe('Cancelled');
    expect(committedLeave.status).toBe('Cancelled');
    expect(subFindManySpy).not.toHaveBeenCalled();
    expect(subUpdateSpy).not.toHaveBeenCalled();
  });

  it('table present with active rows: cancels leave and all non-CANCELLED substitutions in the same transaction', async () => {
    const actualRepo = await vi.importActual('./leave.repository.js');
    let committedLeave = { ...approvedStaffLeave };
    let committedSubs = [
      { id: 'sub-1', schoolId, leaveApplicationId: leaveId, status: 'PENDING', substituteTeacherId: null, date: futureDate, periodNumber: 1 },
      { id: 'sub-2', schoolId, leaveApplicationId: leaveId, status: 'PUBLISHED', substituteTeacherId: 'st-2', date: futureDate, periodNumber: 2 },
      { id: 'sub-3', schoolId, leaveApplicationId: leaveId, status: 'CANCELLED', substituteTeacherId: 'st-3', date: futureDate, periodNumber: 3 }
    ];

    prisma.$transaction.mockImplementationOnce(async (cb) => {
      let draftLeave = { ...committedLeave };
      let draftSubs = committedSubs.map((s) => ({ ...s }));
      const tx = {
        leaveApplication: {
          updateMany: vi.fn(async ({ where, data }) => {
            if (where.id === draftLeave.id && where.schoolId === draftLeave.schoolId && where.status === draftLeave.status) {
              draftLeave = { ...draftLeave, ...data };
              return { count: 1 };
            }
            return { count: 0 };
          })
        },
        substitutionAssignment: {
          findMany: vi.fn(async ({ where }) =>
            draftSubs.filter((s) => s.schoolId === where.schoolId && s.leaveApplicationId === where.leaveApplicationId && s.status !== where.status.not)
          ),
          updateMany: vi.fn(async ({ where, data }) => {
            let count = 0;
            draftSubs = draftSubs.map((s) => {
              if (s.schoolId === where.schoolId && s.leaveApplicationId === where.leaveApplicationId && s.status !== where.status.not) {
                count += 1;
                return { ...s, ...data };
              }
              return s;
            });
            return { count };
          })
        }
      };
      await cb(tx);
      committedLeave = draftLeave;
      committedSubs = draftSubs;
    });

    leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValueOnce(true);
    leaveRepository.findLeaveById.mockImplementation(async () => committedLeave);
    leaveRepository.cancelApprovedLeave.mockImplementation((sId, lId, cBy, opts, tx) =>
      actualRepo.cancelApprovedLeave(sId, lId, cBy, opts, tx)
    );
    leaveRepository.cancelSubstitutionsForLeave.mockImplementation((sId, lId, opts, tx) =>
      actualRepo.cancelSubstitutionsForLeave(sId, lId, opts, tx)
    );

    // Notification failure must NOT fail or roll back the committed cancel
    notificationsHelpers.notifyUsers.mockRejectedValueOnce(new Error('Push service unavailable'));

    const res = await leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Class rescheduled');
    expect(res.status).toBe('Cancelled');
    expect(committedLeave.status).toBe('Cancelled');
    expect(committedSubs.every((s) => s.status === 'CANCELLED')).toBe(true);
    expect(committedSubs[0].cancelReason).toBe('Class rescheduled');
    expect(createAuditLog).toHaveBeenCalledTimes(1);
  });

  it('DB error during substitution cascade propagates, rolls back transaction, and keeps leave Approved', async () => {
    const actualRepo = await vi.importActual('./leave.repository.js');
    let committedLeave = { ...approvedStaffLeave };

    prisma.$transaction.mockImplementationOnce(async (cb) => {
      let draftLeave = { ...committedLeave };
      const tx = {
        leaveApplication: {
          updateMany: vi.fn(async ({ where, data }) => {
            if (where.id === draftLeave.id && where.schoolId === draftLeave.schoolId && where.status === draftLeave.status) {
              draftLeave = { ...draftLeave, ...data };
              return { count: 1 };
            }
            return { count: 0 };
          })
        },
        substitutionAssignment: {
          findMany: vi.fn().mockRejectedValue(Object.assign(new Error('DB connection lost'), { code: 'P1001' })),
          updateMany: vi.fn()
        }
      };
      await cb(tx);
      committedLeave = draftLeave;
    });

    leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValueOnce(true);
    leaveRepository.findLeaveById.mockImplementation(async () => committedLeave);
    leaveRepository.cancelApprovedLeave.mockImplementation((sId, lId, cBy, opts, tx) =>
      actualRepo.cancelApprovedLeave(sId, lId, cBy, opts, tx)
    );
    leaveRepository.cancelSubstitutionsForLeave.mockImplementation((sId, lId, opts, tx) =>
      actualRepo.cancelSubstitutionsForLeave(sId, lId, opts, tx)
    );

    await expect(leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Reason')).rejects.toThrow('DB connection lost');
    expect(committedLeave.status).toBe('Approved');
    expect(createAuditLog).not.toHaveBeenCalled();
    expect(notificationsHelpers.notifyUsers).not.toHaveBeenCalled();
  });

  it('reproduces & rejects silent tx rollback (swallowed abort) with 500 AppError if DB status stays Approved', async () => {
    // Simulates PostgreSQL silently turning COMMIT of an aborted tx into ROLLBACK
    leaveRepository.findLeaveById
      .mockResolvedValueOnce(approvedStaffLeave)
      .mockResolvedValueOnce(approvedStaffLeave);

    await expect(leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Reason')).rejects.toMatchObject({
      statusCode: 500,
      message: expect.stringContaining('Failed to persist leave cancellation')
    });
    expect(createAuditLog).not.toHaveBeenCalled();
    expect(notificationsHelpers.notifyUsers).not.toHaveBeenCalled();
  });

  it('deleteLeave skips substitution count when table is missing, and blocks when table is present with active rows', async () => {
    leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValueOnce(false);
    leaveRepository.findLeaveById.mockResolvedValueOnce(approvedStaffLeave);
    const delMissingTableRes = await leaveService.deleteLeave(schoolId, leaveId, adminActor);
    expect(delMissingTableRes.success).toBe(true);
    expect(leaveRepository.countActiveSubstitutionsForLeave).not.toHaveBeenCalled();

    leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValueOnce(true);
    leaveRepository.findLeaveById.mockResolvedValueOnce(approvedStaffLeave);
    leaveRepository.countActiveSubstitutionsForLeave.mockResolvedValueOnce(1);
    await expect(leaveService.deleteLeave(schoolId, leaveId, adminActor)).rejects.toThrow(ConflictError);

    expect(leaveRepository.deleteLeave).toHaveBeenCalledTimes(1);
    expect(AppError).toBeDefined();
  });

  it('throws ConflictError and never returns success when zero rows are updated on cancel', async () => {
    leaveRepository.cancelApprovedLeave.mockResolvedValueOnce(0);
    await expect(leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Reason')).rejects.toThrow(ConflictError);

    leaveRepository.cancelApprovedLeave.mockResolvedValueOnce(0);
    await expect(leaveService.cancelStaffLeave(schoolId, leaveId, staffActor, 'Reason')).rejects.toThrow(ConflictError);
  });

  it('after cancelLeave, listTenantLeaves with status=all and status=Cancelled returns that leave as Cancelled', async () => {
    const actualRepo = await vi.importActual('./leave.repository.js');
    let storedLeave = { ...approvedStaffLeave };
    const statefulTx = {
      leaveApplication: {
        updateMany: vi.fn(async ({ where, data }) => {
          if (where.id === storedLeave.id && where.schoolId === storedLeave.schoolId && where.status === storedLeave.status) {
            storedLeave = { ...storedLeave, ...data };
            return { count: 1 };
          }
          return { count: 0 };
        }),
        count: vi.fn(async ({ where }) => {
          const matchesStatus = !where.status || where.status === storedLeave.status;
          return where.schoolId === storedLeave.schoolId && matchesStatus ? 1 : 0;
        }),
        findMany: vi.fn(async ({ where }) => {
          const matchesStatus = !where.status || where.status === storedLeave.status;
          return where.schoolId === storedLeave.schoolId && matchesStatus ? [storedLeave] : [];
        })
      },
      substitutionAssignment: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 })
      }
    };

    leaveRepository.findLeaveById.mockImplementation(async () => storedLeave);
    leaveRepository.cancelApprovedLeave.mockImplementation((sId, lId, cBy, opts) =>
      actualRepo.cancelApprovedLeave(sId, lId, cBy, opts, statefulTx)
    );
    leaveRepository.findTenantLeaves.mockImplementation((sId, opts) =>
      actualRepo.findTenantLeaves(sId, opts, statefulTx)
    );

    const cancelResult = await leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Schedule revised');
    expect(cancelResult.status).toBe('Cancelled');
    expect(cancelResult.cancelReason).toBe('Schedule revised');

    const allRes = await leaveService.listTenantLeaves(schoolId, { status: 'all' });
    expect(allRes.leaves).toHaveLength(1);
    expect(allRes.leaves[0].id).toBe(leaveId);
    expect(allRes.leaves[0].status).toBe('Cancelled');
    expect(allRes.leaves[0].cancelReason).toBe('Schedule revised');

    const cancelledOnlyRes = await leaveService.listTenantLeaves(schoolId, { status: 'Cancelled' });
    expect(cancelledOnlyRes.leaves).toHaveLength(1);
    expect(cancelledOnlyRes.leaves[0].id).toBe(leaveId);
    expect(cancelledOnlyRes.leaves[0].status).toBe('Cancelled');
  });

  describe('Phase 4 substitution hooks on leave approve and cancel', () => {
    it('notifies school admins when an approved staff leave overlaps active ASSIGNED/PUBLISHED substitutions (non-blocking)', async () => {
      leaveRepository.updateLeaveStatus.mockResolvedValueOnce(1);
      leaveRepository.findLeaveById.mockResolvedValueOnce({ ...approvedStaffLeave, status: 'Approved' });
      leaveRepository.resolveApplicantMap.mockResolvedValueOnce(
        new Map([[staffProfileId, { userId: staffUserId, applicantName: 'Lalitha', applicantRole: 'teacher' }]])
      );
      prisma.substitutionAssignment.findMany.mockResolvedValueOnce([
        { id: 'sub-overlap-1', date: futureDate, periodNumber: 2, status: 'PUBLISHED' }
      ]);
      notificationsHelpers.adminUserIdsForSchool.mockResolvedValueOnce(['admin-1', adminUserId]);

      const res = await leaveService.updateLeaveStatus(schoolId, leaveId, 'Approved', adminActor);
      expect(res.status).toBe('Approved');
      expect(notificationsHelpers.notifyUsers).toHaveBeenCalledWith(
        expect.objectContaining({
          schoolId,
          userIds: ['admin-1', adminUserId],
          actorUserId: adminUserId,
          type: 'substitution',
          message: expect.stringContaining('overlapping approved leave')
        })
      );

      // Notification failure does not fail leave approval
      leaveRepository.updateLeaveStatus.mockResolvedValueOnce(1);
      leaveRepository.findLeaveById.mockResolvedValueOnce({ ...approvedStaffLeave, status: 'Approved' });
      leaveRepository.resolveApplicantMap.mockResolvedValueOnce(
        new Map([[staffProfileId, { userId: staffUserId, applicantName: 'Lalitha', applicantRole: 'teacher' }]])
      );
      prisma.substitutionAssignment.findMany.mockResolvedValueOnce([
        { id: 'sub-overlap-2', date: futureDate, periodNumber: 3, status: 'ASSIGNED' }
      ]);
      notificationsHelpers.notifyUsers
        .mockResolvedValueOnce({ count: 1 }) // leave notification to teacher succeeds
        .mockRejectedValueOnce(new Error('Notify outage')); // admin substitution alert throws

      const resilientRes = await leaveService.updateLeaveStatus(schoolId, leaveId, 'Approved', adminActor);
      expect(resilientRes.status).toBe('Approved');
    });

    it('sends ONE grouped notification per affected PUBLISHED substitute on cancelLeave/cancelStaffLeave and stays non-blocking', async () => {
      const subA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
      const subB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

      leaveRepository.findLeaveById
        .mockResolvedValueOnce(approvedStaffLeave)
        .mockResolvedValueOnce({ ...approvedStaffLeave, status: 'Cancelled' });
      leaveRepository.cancelApprovedLeave.mockResolvedValueOnce(1);
      leaveRepository.cancelSubstitutionsForLeave.mockResolvedValueOnce({
        count: 4,
        affectedRows: [
          { id: 'r1', status: 'PUBLISHED', substituteTeacherId: subA, date: futureDate, periodNumber: 1 },
          { id: 'r2', status: 'PUBLISHED', substituteTeacherId: subA, date: futureEndDate, periodNumber: 3 },
          { id: 'r3', status: 'ASSIGNED', substituteTeacherId: subB, date: futureDate, periodNumber: 2 },
          { id: 'r4', status: 'PENDING', substituteTeacherId: null, date: futureDate, periodNumber: 4 }
        ]
      });
      notificationsHelpers.teacherUserIdForStaffProfile.mockImplementation(async (_sid, id) => {
        if (id === subA) return 'user-sub-a';
        if (id === subB) return 'user-sub-b';
        return null;
      });

      const res = await leaveService.cancelLeave(schoolId, leaveId, adminActor, 'Trip cancelled');
      expect(res.status).toBe('Cancelled');

      const subNotifs = notificationsHelpers.notifyUsers.mock.calls.filter(
        (c) => c[0]?.type === 'substitution'
      );
      expect(subNotifs).toHaveLength(1); // grouped into 1 for subA; ASSIGNED subB and PENDING r4 ignored
      expect(subNotifs[0][0].userIds).toEqual(['user-sub-a']);
      expect(subNotifs[0][0].message).toContain('2 substitution assignments cancelled');

      // Also works on cancelStaffLeave and survives notifyUsers rejection
      vi.clearAllMocks();
      leaveRepository.hasSubstitutionAssignmentsTable.mockResolvedValue(true);
      leaveRepository.findStaffProfileByUserId.mockResolvedValue({
        id: staffProfileId,
        schoolId,
        userId: staffUserId,
        name: 'Lalitha',
        staffType: 'teaching'
      });
      leaveRepository.findStaffLeaveById
        .mockResolvedValueOnce(approvedStaffLeave)
        .mockResolvedValueOnce({ ...approvedStaffLeave, status: 'Cancelled' });
      leaveRepository.findSchoolTimezone.mockResolvedValue('Asia/Kolkata');
      leaveRepository.cancelApprovedLeave.mockResolvedValue(1);
      leaveRepository.cancelSubstitutionsForLeave.mockResolvedValueOnce({
        count: 1,
        affectedRows: [
          { id: 'r5', status: 'PUBLISHED', substituteTeacherId: subA, date: futureDate, periodNumber: 5 }
        ]
      });
      notificationsHelpers.teacherUserIdForStaffProfile.mockResolvedValueOnce('user-sub-a');
      notificationsHelpers.notifyUsers.mockRejectedValueOnce(new Error('Notification write failed'));

      const staffRes = await leaveService.cancelStaffLeave(schoolId, leaveId, staffActor, 'Plans changed');
      expect(staffRes.status).toBe('Cancelled');
    });
  });
});
