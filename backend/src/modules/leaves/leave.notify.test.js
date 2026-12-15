import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as leaveService from './leave.service.js';
import * as leaveRepository from './leave.repository.js';
import { prisma } from '../../database/prisma.client.js';

vi.mock('./leave.repository.js');
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn()
}));
vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    staffProfile: {
      findFirst: vi.fn()
    },
    parentStudentLink: {
      findMany: vi.fn()
    },
    notification: {
      createMany: vi.fn()
    }
  }
}));

describe('Leave Status Decision Notifications', () => {
  const schoolId = '11111111-1111-1111-1111-111111111111';
  const leaveId = '22222222-2222-2222-2222-222222222222';
  const staffProfileId = '33333333-3333-3333-3333-333333333333';
  const teacherUserId = '44444444-4444-4444-4444-444444444444';
  const adminActor = { id: 'admin-1', systemRole: 'SCHOOL_ADMIN', email: 'admin@school.org' };

  beforeEach(() => {
    vi.clearAllMocks();
    leaveRepository.updateLeaveStatus.mockResolvedValue(1);
    leaveRepository.resolveApplicantMap.mockResolvedValue(
      new Map([[staffProfileId, { applicantName: 'Savitha C', applicantRole: 'teacher' }]])
    );
    prisma.staffProfile.findFirst.mockResolvedValue({ userId: teacherUserId });
    prisma.notification.createMany.mockResolvedValue({ count: 1 });
  });

  it('creates a Notification for the teacher when admin approves their leave', async () => {
    leaveRepository.findLeaveById.mockResolvedValue({
      id: leaveId,
      schoolId,
      applicantId: staffProfileId,
      applicantType: 'staff',
      leaveType: 'Casual Leave',
      startDate: '2026-12-15',
      endDate: '2026-12-16',
      reason: 'Family function',
      status: 'Approved',
      customData: { applicantRole: 'teacher' },
      submittedAt: new Date(),
      reviewedBy: 'admin-1',
      reviewedAt: new Date()
    });

    await leaveService.updateLeaveStatus(schoolId, leaveId, 'Approved', adminActor);

    expect(prisma.staffProfile.findFirst).toHaveBeenCalledWith({
      where: { id: staffProfileId, schoolId },
      select: { userId: true }
    });

    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [
        {
          schoolId,
          userId: teacherUserId,
          classId: null,
          type: 'leave',
          message: 'Your leave request (2026-12-15 to 2026-12-16) was approved',
          date: '2026-12-15',
          read: false
        }
      ]
    });
  });

  it('creates a Notification for the teacher when admin rejects their leave', async () => {
    leaveRepository.findLeaveById.mockResolvedValue({
      id: leaveId,
      schoolId,
      applicantId: staffProfileId,
      applicantType: 'staff',
      leaveType: 'Sick Leave',
      startDate: '2026-12-15',
      endDate: '2026-12-15',
      reason: 'Fever',
      status: 'Rejected',
      customData: { applicantRole: 'teacher' },
      submittedAt: new Date(),
      reviewedBy: 'admin-1',
      reviewedAt: new Date()
    });

    await leaveService.updateLeaveStatus(schoolId, leaveId, 'Rejected', adminActor);

    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [
        {
          schoolId,
          userId: teacherUserId,
          classId: null,
          type: 'leave',
          message: 'Your leave request (2026-12-15 to 2026-12-15) was rejected',
          date: '2026-12-15',
          read: false
        }
      ]
    });
  });

  it('allows an authorized parent to edit a Pending student leave and blocks non-Pending edits', async () => {
    const studentId = '55555555-5555-5555-5555-555555555555';
    const parentActor = { id: 'parent-user-1', userId: 'parent-user-1', systemRole: 'PARENT', role: 'PARENT', email: 'parent@school.org' };

    leaveRepository.findStudentInTenant.mockResolvedValue({ id: studentId, schoolId, firstName: 'Aarav', lastName: 'K' });
    leaveRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
    leaveRepository.findLeaveById.mockResolvedValue({
      id: leaveId,
      schoolId,
      applicantId: studentId,
      leaveType: 'Sick Leave',
      startDate: '2026-12-15',
      endDate: '2026-12-15',
      reason: 'Fever',
      status: 'Pending',
      customData: { applicantRole: 'student' }
    });
    leaveRepository.updateStudentLeave.mockResolvedValue({
      id: leaveId,
      schoolId,
      applicantId: studentId,
      leaveType: 'Casual Leave',
      startDate: '2026-12-15',
      endDate: '2026-12-16',
      reason: 'Family trip',
      status: 'Pending',
      customData: { applicantRole: 'student' },
      createdAt: new Date(),
      updatedAt: new Date()
    });

    const updated = await leaveService.updateStudentLeave(
      schoolId,
      studentId,
      leaveId,
      { leaveType: 'Casual Leave', startDate: '2026-12-15', endDate: '2026-12-16', reason: 'Family trip' },
      parentActor
    );
    expect(updated.leaveType).toBe('Casual Leave');
    expect(updated.reason).toBe('Family trip');

    leaveRepository.findLeaveById.mockResolvedValue({
      id: leaveId,
      schoolId,
      applicantId: studentId,
      status: 'Approved'
    });
    await expect(
      leaveService.updateStudentLeave(
        schoolId,
        studentId,
        leaveId,
        { leaveType: 'Casual Leave', startDate: '2026-12-15', endDate: '2026-12-16', reason: 'Family trip' },
        parentActor
      )
    ).rejects.toThrow(/Only pending leave requests can be edited/);
  });
});
