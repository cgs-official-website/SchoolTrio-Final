import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../../database/prisma.client.js';
import * as notificationsService from './notifications.service.js';
import * as notificationsRepository from './notifications.repository.js';
import {
  notifyUsers,
  parentUserIdsForStudent,
  classTeacherUserIdsForSection,
  homeworkTeacherUserIds
} from './notifications.helpers.js';
import { resolveClassTeachersForStudent } from '../classes/teacher-scope.js';
import * as ptmService from '../ptm/ptm.service.js';
import * as ptmRepository from '../ptm/ptm.repository.js';
import * as leaveService from '../leaves/leave.service.js';
import * as leaveRepository from '../leaves/leave.repository.js';
import * as homeworkService from '../homework/homework.service.js';
import * as homeworkRepository from '../homework/homework.repository.js';
import * as attendanceService from '../attendance/attendance.service.js';
import * as attendanceRepository from '../attendance/attendance.repository.js';
import * as studentService from '../students/student.service.js';
import * as studentRepository from '../students/student.repository.js';
import * as canteenService from '../canteen/canteen.service.js';
import * as canteenRepository from '../canteen/canteen.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { PTM_STATUS } from '../ptm/ptm.schema.js';

vi.mock('../../database/prisma.client.js', () => {
  const txMock = {
    __isTx: true,
    canteenRequest: { findFirst: vi.fn().mockResolvedValue(null) }
  };
  return {
    prisma: {
      $transaction: vi.fn(async (cb) => cb(txMock)),
      notification: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        count: vi.fn().mockResolvedValue(0)
      },
      parentStudentLink: {
        findMany: vi.fn().mockResolvedValue([])
      },
      staffProfile: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null)
      },
      timetablePeriod: {
        findMany: vi.fn().mockResolvedValue([])
      },
      student: {
        findMany: vi.fn().mockResolvedValue([])
      },
      schoolSetting: {
        findFirst: vi.fn().mockResolvedValue(null)
      },
      class: {
        findFirst: vi.fn().mockResolvedValue(null)
      },
      section: {
        findFirst: vi.fn().mockResolvedValue(null)
      }
    },
    basePrisma: {},
    runWithTenantContext: (_ctx, fn) => fn()
  };
});

vi.mock('../classes/teacher-scope.js', () => ({
  resolveClassTeachersForStudent: vi.fn().mockResolvedValue([])
}));

vi.mock('./notifications.repository.js');
vi.mock('../ptm/ptm.repository.js');
vi.mock('../leaves/leave.repository.js');
vi.mock('../homework/homework.repository.js');
vi.mock('../attendance/attendance.repository.js');
vi.mock('../students/student.repository.js');
vi.mock('../canteen/canteen.repository.js');
vi.mock('../../services/redis-cache.service.js', () => ({
  RedisCacheService: { del: vi.fn().mockResolvedValue(true) }
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

describe('Sidebar Module Notifications Helpers & Flows', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const parentUserId1 = '22222222-2222-4222-8222-222222222222';
  const parentUserId2 = '33333333-3333-4333-8333-333333333333';
  const teacherUserId1 = '44444444-4444-4444-8444-444444444444';
  const teacherUserId2 = '55555555-5555-4555-8555-555555555555';
  const subjectTeacherUserId = '66666666-6666-4666-8666-666666666666';
  const studentId = '77777777-7777-4777-8777-777777777777';
  const sectionId = '88888888-8888-4888-8888-888888888888';
  const classId = '99999999-9999-4999-8999-999999999999';

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.notification.createMany.mockResolvedValue({ count: 1 });
    prisma.notification.count.mockResolvedValue(0);
    prisma.parentStudentLink.findMany.mockResolvedValue([]);
    prisma.staffProfile.findMany.mockResolvedValue([]);
    prisma.staffProfile.findFirst.mockResolvedValue(null);
    prisma.timetablePeriod.findMany.mockResolvedValue([]);
    prisma.student.findMany.mockResolvedValue([]);
    prisma.section.findFirst.mockResolvedValue(null);
    resolveClassTeachersForStudent.mockResolvedValue([]);
  });

  describe('notifyUsers & recipient resolution invariants', () => {
    it('de-duplicates recipients, excludes actor, filters by schoolId, and never throws on DB failure', async () => {
      await notifyUsers({
        schoolId,
        userIds: [parentUserId1, parentUserId1, parentUserId2, teacherUserId1],
        actorUserId: teacherUserId1,
        type: 'ptm',
        message: 'Meeting scheduled',
        classId,
        date: '2026-12-20'
      });

      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          {
            schoolId,
            userId: parentUserId1,
            classId,
            type: 'ptm',
            message: 'Meeting scheduled',
            date: '2026-12-20',
            read: false
          },
          {
            schoolId,
            userId: parentUserId2,
            classId,
            type: 'ptm',
            message: 'Meeting scheduled',
            date: '2026-12-20',
            read: false
          }
        ]
      });

      prisma.notification.createMany.mockRejectedValueOnce(new Error('DB connection lost'));
      await expect(
        notifyUsers({
          schoolId,
          userIds: [parentUserId1],
          type: 'ptm',
          message: 'Should swallow error'
        })
      ).resolves.toEqual({ count: 0 });
    });

    it('parentUserIdsForStudent resolves only active linked parents of that child within schoolId', async () => {
      prisma.parentStudentLink.findMany.mockResolvedValue([
        { parent: { userId: parentUserId1, user: { isActive: true } } },
        { parent: { userId: 'inactive-parent', user: { isActive: false } } }
      ]);

      const ids = await parentUserIdsForStudent(schoolId, studentId);
      expect(prisma.parentStudentLink.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { schoolId, studentId } })
      );
      expect(ids).toEqual([parentUserId1]);
    });

    it('classTeacherUserIdsForSection resolves ALL class teachers of the section (not only primary)', async () => {
      resolveClassTeachersForStudent.mockResolvedValue(['staff-1', 'staff-2']);
      prisma.staffProfile.findMany.mockResolvedValue([
        { userId: teacherUserId1, user: { isActive: true } },
        { userId: teacherUserId2, user: { isActive: true } }
      ]);

      const ids = await classTeacherUserIdsForSection(schoolId, sectionId, classId);
      expect(resolveClassTeachersForStudent).toHaveBeenCalledWith(schoolId, { sectionId, classId });
      expect(ids).toEqual([teacherUserId1, teacherUserId2]);
    });

    it('homeworkTeacherUserIds includes section class teachers AND subject teachers', async () => {
      resolveClassTeachersForStudent.mockResolvedValue(['staff-1', 'staff-2']);
      prisma.staffProfile.findMany.mockResolvedValue([
        { userId: teacherUserId1, user: { isActive: true } },
        { userId: teacherUserId2, user: { isActive: true } }
      ]);
      prisma.timetablePeriod.findMany.mockResolvedValue([
        { teacher: { userId: subjectTeacherUserId, status: 'Active', user: { isActive: true } } }
      ]);

      const ids = await homeworkTeacherUserIds(schoolId, { classId, sectionId, subjectId: 'sub-1' });
      expect(ids).toEqual([teacherUserId1, teacherUserId2, subjectTeacherUserId]);
    });
  });

  describe('Per-user typed unread-count & mark-all-read isolation', () => {
    it('unread-count?type=X counts only the caller userId rows for teacher/parent', async () => {
      notificationsRepository.countUnreadNotifications.mockResolvedValue(4);
      const teacher = { id: teacherUserId1, userId: teacherUserId1, systemRole: SYSTEM_ROLES.TEACHER };

      const res = await notificationsService.getUnreadCount(schoolId, { type: 'ptm' }, teacher);
      expect(res).toEqual({ count: 4 });
      expect(notificationsRepository.countUnreadNotifications).toHaveBeenCalledWith(schoolId, {
        recipientFilter: { OR: [{ userId: teacherUserId1 }] },
        type: 'ptm'
      });
    });

    it('markAllAsRead with { type } marks only that caller type as read', async () => {
      notificationsRepository.markAllNotificationsRead.mockResolvedValue({ count: 2 });
      const parent = { id: parentUserId1, userId: parentUserId1, systemRole: SYSTEM_ROLES.PARENT };

      const res = await notificationsService.markAllAsRead(schoolId, { type: 'ptm' }, parent);
      expect(res).toEqual({ message: 'All notifications marked as read', count: 2 });
      expect(notificationsRepository.markAllNotificationsRead).toHaveBeenCalledWith(
        schoolId,
        { OR: [{ userId: parentUserId1 }] },
        'ptm'
      );
    });
  });

  describe('PTM, Leave, and Homework notifications end-to-end', () => {
    it('teacher PTM reschedule/status update notifies child parents, and parent reschedule request notifies appointment teacher even if notification fails', async () => {
      const teacherActor = { id: teacherUserId1, systemRole: SYSTEM_ROLES.TEACHER, name: 'Teacher' };
      const parentActor = { id: parentUserId1, systemRole: SYSTEM_ROLES.PARENT, name: 'Parent' };

      ptmRepository.findAppointmentForStatusUpdate.mockResolvedValue({
        id: 'ptm-1',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        status: PTM_STATUS.CONFIRMED,
        notes: null,
        student: { classId, sectionId }
      });
      ptmRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      ptmRepository.findStaffProfileByUserId.mockResolvedValue({
        id: 'staff-1',
        schoolId,
        userId: teacherUserId1,
        status: 'Active',
        assignedClassId: classId,
        user: { isActive: true },
        headedClasses: [],
        headedSections: [],
        sectionClassTeacherLinks: []
      });
      ptmRepository.updateAppointment.mockResolvedValue({
        id: 'ptm-1',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        date: '2026-12-22',
        timeSlot: '11:00',
        status: PTM_STATUS.RESCHEDULE_REQUESTED,
        student: { id: studentId, firstName: 'Aarav', lastName: 'K', parents: [] },
        teacher: { id: 'staff-1', name: 'Teacher' },
        class: { id: classId, name: '10' }
      });
      prisma.staffProfile.findFirst.mockResolvedValue({ userId: teacherUserId1, user: { isActive: true } });

      // Simulate notification failure on parent reschedule: main action still succeeds
      prisma.notification.createMany.mockRejectedValueOnce(new Error('Notify failed'));
      const res = await ptmService.updatePtmStatus(
        schoolId,
        'ptm-1',
        { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'Can we meet at 11 AM on Dec 22?' },
        parentActor
      );
      expect(res.status).toBe(PTM_STATUS.RESCHEDULE_REQUESTED);
      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: teacherUserId1,
            type: 'ptm',
            date: '2026-12-22',
            message: expect.stringContaining('2026-12-22, 11:00')
          })
        ]
      });

      // Teacher updates status back to Confirmed -> notifies parents
      ptmRepository.findAppointmentForStatusUpdate.mockResolvedValue({
        id: 'ptm-1',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        status: PTM_STATUS.RESCHEDULE_REQUESTED,
        notes: null,
        student: { classId, sectionId }
      });
      ptmRepository.updateAppointment.mockResolvedValue({
        id: 'ptm-1',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        date: '2026-12-22',
        timeSlot: '11:00',
        status: PTM_STATUS.CONFIRMED,
        student: { id: studentId, firstName: 'Aarav', lastName: 'K', parents: [] },
        teacher: { id: 'staff-1', name: 'Teacher' },
        class: { id: classId, name: '10' }
      });
      prisma.parentStudentLink.findMany.mockResolvedValue([
        { parent: { userId: parentUserId1, user: { isActive: true } } }
      ]);

      await ptmService.updatePtmStatus(
        schoolId,
        'ptm-1',
        { status: PTM_STATUS.CONFIRMED },
        teacherActor
      );
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: parentUserId1,
            type: 'ptm'
          })
        ]
      });
    });

    it('student leave notifies ALL class teachers of section, scopes teacher pending count, and teacher approval notifies parent', async () => {
      const parentActor = { id: parentUserId1, userId: parentUserId1, systemRole: SYSTEM_ROLES.PARENT };
      const teacherActor = { id: teacherUserId1, userId: teacherUserId1, systemRole: SYSTEM_ROLES.TEACHER };

      leaveRepository.findStudentInTenant.mockResolvedValue({
        id: studentId,
        schoolId,
        firstName: 'Aarav',
        lastName: 'K',
        classId,
        sectionId
      });
      leaveRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      leaveRepository.createLeave.mockResolvedValue({
        id: 'leave-1',
        applicantId: studentId,
        leaveType: 'Sick Leave',
        startDate: '2026-12-16',
        endDate: '2026-12-17',
        status: 'Pending',
        customData: { applicantRole: 'student' }
      });
      resolveClassTeachersForStudent.mockResolvedValue(['staff-1', 'staff-2']);
      prisma.staffProfile.findMany.mockResolvedValue([
        { userId: teacherUserId1, user: { isActive: true } },
        { userId: teacherUserId2, user: { isActive: true } }
      ]);

      await leaveService.createStudentLeave(
        schoolId,
        studentId,
        { leaveType: 'Sick Leave', startDate: '2026-12-16', endDate: '2026-12-17', reason: 'Fever' },
        parentActor
      );

      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ schoolId, userId: teacherUserId1, type: 'leave', classId }),
          expect.objectContaining({ schoolId, userId: teacherUserId2, type: 'leave', classId })
        ]
      });

      // Teacher pending count scopes strictly to teacher's section/class scope
      leaveRepository.findStaffProfileByUserId.mockResolvedValue({ id: 'staff-1', schoolId, userId: teacherUserId1 });
      leaveRepository.findClassTeacherScope.mockResolvedValue({ classIds: [], sectionIds: [sectionId], labels: [] });
      leaveRepository.countPendingLeavesForClassStudents.mockResolvedValue(2);

      const pendingCount = await leaveService.getPendingLeavesCount(schoolId, teacherActor);
      expect(pendingCount).toEqual({ count: 2 });
      expect(leaveRepository.countPendingLeaves).not.toHaveBeenCalled();

      // Teacher approves leave -> notifies student's parents
      leaveRepository.findLeaveById.mockResolvedValue({
        id: 'leave-1',
        applicantId: studentId,
        leaveType: 'Sick Leave',
        startDate: '2026-12-16',
        endDate: '2026-12-17',
        status: 'Approved',
        customData: { applicantRole: 'student' }
      });
      leaveRepository.isStudentInTeacherScope.mockResolvedValue(true);
      leaveRepository.updateLeaveStatus.mockResolvedValue(1);
      leaveRepository.resolveApplicantMap.mockResolvedValue(
        new Map([[studentId, { applicantName: 'Aarav K', applicantRole: 'student' }]])
      );
      prisma.parentStudentLink.findMany.mockResolvedValue([
        { parent: { userId: parentUserId1, user: { isActive: true } } }
      ]);

      await leaveService.updateClassStudentLeaveStatus(schoolId, 'leave-1', 'Approved', teacherActor);
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith({
        data: [expect.objectContaining({ schoolId, userId: parentUserId1, type: 'leave' })]
      });
    });

    it('parent homework status notifies section class teachers & subject teacher, and teacher homework unread counts homework_submission rows only', async () => {
      const parentActor = { id: parentUserId1, systemRole: SYSTEM_ROLES.PARENT };
      const teacherActor = { id: teacherUserId1, systemRole: SYSTEM_ROLES.TEACHER };

      homeworkRepository.findStudentInTenant.mockResolvedValue({
        id: studentId,
        schoolId,
        classId,
        sectionId,
        firstName: 'Aarav',
        lastName: 'K'
      });
      homeworkRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      homeworkRepository.findHomeworkById.mockResolvedValue({
        id: 'hw-1',
        schoolId,
        classId,
        sectionId,
        subjectId: 'sub-1',
        title: 'Algebra Sheet',
        dueDate: '2026-12-18'
      });
      homeworkRepository.upsertSubmission.mockResolvedValue({
        id: 'subm-1',
        homeworkId: 'hw-1',
        studentId,
        status: 'Submitted',
        submittedAt: new Date()
      });
      resolveClassTeachersForStudent.mockResolvedValue(['staff-1']);
      prisma.staffProfile.findMany.mockResolvedValue([{ userId: teacherUserId1, user: { isActive: true } }]);
      prisma.timetablePeriod.findMany.mockResolvedValue([
        { teacher: { userId: subjectTeacherUserId, status: 'Active', user: { isActive: true } } }
      ]);

      await homeworkService.updateStudentHomeworkStatus(
        schoolId,
        studentId,
        'hw-1',
        { status: 'Submitted' },
        parentActor
      );

      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ schoolId, userId: teacherUserId1, type: 'homework_submission' }),
          expect.objectContaining({ schoolId, userId: subjectTeacherUserId, type: 'homework_submission' })
        ]
      });

      prisma.notification.count.mockResolvedValue(3);
      const countRes = await homeworkService.getUnreadHomeworkCount(schoolId, '2026-01-01', teacherActor);
      expect(countRes).toEqual({ count: 3 });
      expect(prisma.notification.count).toHaveBeenCalledWith({
        where: {
          schoolId,
          userId: teacherUserId1,
          type: 'homework_submission',
          read: false
        }
      });
    });

    it('attendance absent/late, performance trend update, and canteen approval notify linked parents only', async () => {
      const adminActor = { id: 'admin-1', userId: 'admin-1', systemRole: SYSTEM_ROLES.SCHOOL_ADMIN };
      prisma.parentStudentLink.findMany.mockResolvedValue([
        { studentId, parent: { userId: parentUserId1, user: { isActive: true } } }
      ]);

      // Attendance Absent/Late
      prisma.class.findFirst.mockResolvedValue({ id: classId, schoolId, name: '10', sections: [] });
      prisma.student.findMany.mockResolvedValue([{ id: studentId, firstName: 'Aarav', lastName: 'K' }]);
      attendanceRepository.upsertSession.mockResolvedValue({ id: 'sess-1' });
      attendanceRepository.findSessionById.mockResolvedValue({ id: 'sess-1', classId, date: '2026-12-14', records: [] });

      await attendanceService.submitAttendanceSession(
        schoolId,
        {
          classId,
          date: '2026-12-14',
          session: 'Morning',
          records: [{ studentId, status: 'Absent' }]
        },
        adminActor
      );
      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: parentUserId1,
            type: 'attendance',
            date: '2026-12-14'
          })
        ]
      });

      // Performance trend status update
      studentRepository.findStudentById.mockResolvedValue({
        id: studentId,
        schoolId,
        classId,
        sectionId,
        firstName: 'Aarav',
        lastName: 'K',
        customData: { performanceStatus: 'stable' }
      });
      studentRepository.updateStudent.mockResolvedValue({
        id: studentId,
        schoolId,
        classId,
        sectionId,
        firstName: 'Aarav',
        lastName: 'K',
        customData: { performanceStatus: 'improving' }
      });

      await studentService.updateStudentPerformanceStatus(schoolId, studentId, 'improving', adminActor);
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: parentUserId1,
            type: 'performance'
          })
        ]
      });

      // Canteen request approval
      canteenRepository.runTransaction.mockImplementation(async (cb) =>
        cb({
          canteenRequest: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'can-1',
              schoolId,
              studentId,
              itemName: 'Veg Meal',
              status: 'Pending',
              itemDetails: {}
            })
          }
        })
      );
      canteenRepository.lockCanteenRequestForUpdate.mockResolvedValue({
        id: 'can-1',
        schoolId,
        studentId,
        itemName: 'Veg Meal',
        status: 'Pending',
        itemDetails: {}
      });
      canteenRepository.updateCanteenRequestStatus.mockResolvedValue({
        id: 'can-1',
        schoolId,
        studentId,
        itemName: 'Veg Meal',
        requestedDate: '2026-12-14',
        status: 'Approved',
        student: { firstName: 'Aarav', lastName: 'K', classId },
        itemDetails: {}
      });

      await canteenService.updateCanteenRequestStatus(schoolId, 'can-1', { status: 'Approved' }, adminActor);
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: parentUserId1,
            type: 'canteen'
          })
        ]
      });
    });

    it('PTM parent reschedule/cancel notifies ALL section class teachers and owner, and deletePtm notifies parents + owner for active meetings only', async () => {
      const parentActor = { id: parentUserId1, systemRole: SYSTEM_ROLES.PARENT, name: 'Parent' };
      const adminActor = { id: 'admin-1', systemRole: SYSTEM_ROLES.SCHOOL_ADMIN, name: 'Admin' };

      ptmRepository.findAppointmentForStatusUpdate.mockResolvedValue({
        id: 'ptm-multi',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        status: PTM_STATUS.CONFIRMED,
        notes: null,
        student: { classId, sectionId }
      });
      ptmRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      ptmRepository.updateAppointment.mockResolvedValue({
        id: 'ptm-multi',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        date: '2026-12-22',
        timeSlot: '11:00',
        status: PTM_STATUS.RESCHEDULE_REQUESTED,
        student: { id: studentId, firstName: 'Aarav', lastName: 'K', parents: [] },
        teacher: { id: 'staff-1', name: 'Teacher 1' },
        class: { id: classId, name: '10' }
      });
      prisma.staffProfile.findFirst.mockResolvedValue({ userId: teacherUserId1, user: { isActive: true } });
      resolveClassTeachersForStudent.mockResolvedValue(['staff-1', 'staff-2']);
      prisma.staffProfile.findMany.mockResolvedValue([
        { userId: teacherUserId1, user: { isActive: true } },
        { userId: teacherUserId2, user: { isActive: true } }
      ]);

      await ptmService.updatePtmStatus(
        schoolId,
        'ptm-multi',
        { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'Need later slot' },
        parentActor
      );

      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ schoolId, userId: teacherUserId1, type: 'ptm' }),
          expect.objectContaining({ schoolId, userId: teacherUserId2, type: 'ptm' })
        ]
      });

      // Non-owner admin updating status notifies BOTH parents and owner teacher
      ptmRepository.findAppointmentForStatusUpdate.mockResolvedValue({
        id: 'ptm-multi',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        status: PTM_STATUS.RESCHEDULE_REQUESTED,
        notes: 'Need later slot',
        student: { classId, sectionId }
      });
      prisma.parentStudentLink.findMany.mockResolvedValue([
        { parent: { userId: parentUserId1, user: { isActive: true } } }
      ]);
      await ptmService.updatePtmStatus(schoolId, 'ptm-multi', { status: PTM_STATUS.CONFIRMED }, adminActor);
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith({
        data: [
          expect.objectContaining({ schoolId, userId: parentUserId1, type: 'ptm' }),
          expect.objectContaining({ schoolId, userId: teacherUserId1, type: 'ptm' })
        ]
      });

      // Admin permanent delete of Confirmed meeting notifies parents + owner teacher
      ptmRepository.findAppointmentById.mockResolvedValue({
        id: 'ptm-multi',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        date: '2026-12-22',
        timeSlot: '11:00',
        status: PTM_STATUS.CONFIRMED,
        student: { id: studentId, firstName: 'Aarav', lastName: 'K' }
      });
      ptmRepository.deleteAppointment.mockResolvedValue({ id: 'ptm-multi' });
      await ptmService.deletePtm(schoolId, 'ptm-multi', adminActor);
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: parentUserId1,
            type: 'ptm',
            message: 'Meeting on 2026-12-22, 11:00 for Aarav K was removed'
          }),
          expect.objectContaining({
            schoolId,
            userId: teacherUserId1,
            type: 'ptm',
            message: 'Meeting on 2026-12-22, 11:00 for Aarav K was removed'
          })
        ]
      });

      // Deleting an already Completed or Cancelled meeting sends no notification
      prisma.notification.createMany.mockClear();
      ptmRepository.findAppointmentById.mockResolvedValue({
        id: 'ptm-done',
        schoolId,
        studentId,
        teacherId: 'staff-1',
        classId,
        date: '2026-12-22',
        timeSlot: '11:00',
        status: PTM_STATUS.COMPLETED,
        student: { id: studentId, firstName: 'Aarav', lastName: 'K' }
      });
      await ptmService.deletePtm(schoolId, 'ptm-done', adminActor);
      expect(prisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('homework create & bulk evaluation deduplicate multi-child parents, creator is notified on submission, and parent unread reads notification table only', async () => {
      const adminActor = { id: 'admin-hw', systemRole: SYSTEM_ROLES.SCHOOL_ADMIN };
      const parentActor = { id: parentUserId1, systemRole: SYSTEM_ROLES.PARENT };
      const student2Id = '77777777-7777-4777-8777-777777777778';

      homeworkRepository.findClassById.mockResolvedValue({ id: classId, name: '10' });
      prisma.section.findFirst.mockResolvedValue({ id: sectionId });
      homeworkRepository.findSubjectById.mockResolvedValue({ id: 'sub-1', name: 'Math' });
      homeworkRepository.createHomework.mockResolvedValue({
        id: 'hw-new',
        schoolId,
        classId,
        sectionId,
        subjectId: 'sub-1',
        createdById: 'admin-hw',
        title: 'Fractions',
        dueDate: '2026-12-20'
      });
      prisma.student.findMany.mockResolvedValue([{ id: studentId }, { id: student2Id }]);
      prisma.parentStudentLink.findMany.mockResolvedValue([
        { studentId, parent: { userId: parentUserId1, user: { isActive: true } } },
        { studentId: student2Id, parent: { userId: parentUserId1, user: { isActive: true } } },
        { studentId: student2Id, parent: { userId: parentUserId2, user: { isActive: true } } }
      ]);

      await homeworkService.createHomework(
        schoolId,
        { title: 'Fractions', classId, sectionId, subjectId: 'sub-1', dueDate: '2026-12-20' },
        adminActor
      );

      expect(prisma.student.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ schoolId, classId, sectionId })
        })
      );
      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ schoolId, userId: parentUserId1, type: 'homework', classId }),
          expect.objectContaining({ schoolId, userId: parentUserId2, type: 'homework', classId })
        ]
      });

      // Bulk evaluation sends 1 notification per unique parent even when both siblings are evaluated
      prisma.notification.createMany.mockClear();
      homeworkRepository.findHomeworkById.mockResolvedValue({
        id: 'hw-new',
        schoolId,
        classId,
        sectionId,
        subjectId: 'sub-1',
        createdById: teacherUserId2,
        title: 'Fractions',
        dueDate: '2026-12-20'
      });
      homeworkRepository.findStudentsInClass.mockResolvedValue([
        { id: studentId, sectionId },
        { id: student2Id, sectionId }
      ]);
      homeworkRepository.upsertSubmission
        .mockResolvedValueOnce({ id: 's1', homeworkId: 'hw-new', studentId, status: 'Submitted', grade: 'A', feedback: null, submittedAt: new Date(), updatedAt: new Date() })
        .mockResolvedValueOnce({ id: 's2', homeworkId: 'hw-new', studentId: student2Id, status: 'Submitted', grade: 'B', feedback: null, submittedAt: new Date(), updatedAt: new Date() });

      await homeworkService.bulkUpdateStaffSubmissions(
        schoolId,
        'hw-new',
        [{ studentId, grade: 'A' }, { studentId: student2Id, grade: 'B' }],
        adminActor
      );

      const bulkNotifiedUsers = prisma.notification.createMany.mock.calls.flatMap((c) =>
        c[0].data.map((d) => d.userId)
      );
      expect(bulkNotifiedUsers).toEqual([parentUserId1, parentUserId2]);

      // Parent status update always includes homework.createdById even if timetable/class teachers return empty
      prisma.notification.createMany.mockClear();
      homeworkRepository.findStudentInTenant.mockResolvedValue({
        id: studentId,
        schoolId,
        classId,
        sectionId,
        firstName: 'Aarav',
        lastName: 'K'
      });
      homeworkRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      resolveClassTeachersForStudent.mockResolvedValue([]);
      prisma.timetablePeriod.findMany.mockResolvedValue([]);
      homeworkRepository.upsertSubmission.mockResolvedValue({
        id: 's1',
        homeworkId: 'hw-new',
        studentId,
        status: 'Completed',
        submittedAt: new Date()
      });

      await homeworkService.updateStudentHomeworkStatus(
        schoolId,
        studentId,
        'hw-new',
        { status: 'Completed' },
        parentActor
      );

      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: teacherUserId2,
            type: 'homework_submission'
          })
        ]
      });

      // Parent unread homework count reads unread 'homework' notification rows only (no countHomeworkSince)
      prisma.notification.count.mockResolvedValue(5);
      const parentCount = await homeworkService.getUnreadHomeworkCount(schoolId, '2026-01-01', parentActor);
      expect(parentCount).toEqual({ count: 5 });
      expect(homeworkRepository.countHomeworkSince).not.toHaveBeenCalled();
      expect(prisma.notification.count).toHaveBeenCalledWith({
        where: { schoolId, userId: parentUserId1, type: 'homework', read: false }
      });
    });

    it('admin approving teacher/staff leave notifies that staff user, and student leave without class teacher still creates admin leave_request', async () => {
      const adminActor = { id: 'admin-1', userId: 'admin-1', systemRole: SYSTEM_ROLES.SCHOOL_ADMIN };
      const parentActor = { id: parentUserId1, userId: parentUserId1, systemRole: SYSTEM_ROLES.PARENT };

      leaveRepository.updateLeaveStatus.mockResolvedValue(1);
      leaveRepository.findLeaveById.mockResolvedValue({
        id: 'leave-staff-1',
        applicantId: 'staff-1',
        leaveType: 'Casual Leave',
        startDate: '2026-12-24',
        endDate: '2026-12-25',
        status: 'Approved',
        customData: { applicantRole: 'teacher' }
      });
      leaveRepository.resolveApplicantMap.mockResolvedValue(
        new Map([['staff-1', { userId: teacherUserId1, applicantName: 'Teacher 1', applicantRole: 'teacher' }]])
      );

      await leaveService.updateLeaveStatus(schoolId, 'leave-staff-1', 'Approved', adminActor);

      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            schoolId,
            userId: teacherUserId1,
            type: 'leave',
            date: '2026-12-24',
            message: 'Your leave request (2026-12-24 to 2026-12-25) was approved'
          })
        ]
      });

      // Student leave with no class teacher still persists school-wide 'leave_request'
      prisma.notification.createMany.mockClear();
      notificationsRepository.createNotification.mockResolvedValue({ id: 'notif-admin-1' });
      leaveRepository.findStudentInTenant.mockResolvedValue({
        id: studentId,
        schoolId,
        firstName: 'Aarav',
        lastName: 'K',
        classId,
        sectionId
      });
      leaveRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      leaveRepository.createLeave.mockResolvedValue({
        id: 'leave-stud-2',
        applicantId: studentId,
        leaveType: 'Sick Leave',
        startDate: '2026-12-28',
        endDate: '2026-12-28',
        status: 'Pending',
        customData: { applicantRole: 'student' }
      });
      resolveClassTeachersForStudent.mockResolvedValue([]);

      await leaveService.createStudentLeave(
        schoolId,
        studentId,
        { leaveType: 'Sick Leave', startDate: '2026-12-28', endDate: '2026-12-28', reason: 'Dental' },
        parentActor
      );

      expect(notificationsRepository.createNotification).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ userId: null, type: 'leave_request', classId })
      );
      expect(prisma.notification.createMany).not.toHaveBeenCalled();
    });
  });
});
