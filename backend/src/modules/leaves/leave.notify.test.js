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
});
