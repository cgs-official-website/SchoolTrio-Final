import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as notificationsService from './notifications.service.js';
import * as notificationsRepository from './notifications.repository.js';
import * as leaveService from '../leaves/leave.service.js';
import * as leaveRepository from '../leaves/leave.repository.js';
import * as complaintService from '../complaints/complaint.service.js';
import * as complaintRepository from '../complaints/complaint.repository.js';
import * as canteenService from '../canteen/canteen.service.js';
import * as canteenRepository from '../canteen/canteen.repository.js';
import * as admissionsService from '../admissions/admissions.service.js';
import * as admissionsRepository from '../admissions/admissions.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

vi.mock('./notifications.repository.js');
vi.mock('../leaves/leave.repository.js');
vi.mock('../complaints/complaint.repository.js');
vi.mock('../canteen/canteen.repository.js');
vi.mock('../admissions/admissions.repository.js');
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../../services/redis-cache.service.js', () => ({
  RedisCacheService: {
    del: vi.fn().mockResolvedValue(true),
    wrap: vi.fn((_k, _ttl, fn) => fn())
  }
}));
vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    school: { findFirst: vi.fn().mockResolvedValue({ id: '11111111-1111-4111-8111-111111111111', status: 'approved' }) },
    class: { findFirst: vi.fn() }
  },
  basePrisma: {},
  runWithTenantContext: (_ctx, fn) => fn()
}));

describe('Admin Notifications & Role Recipient Filtering', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const adminUserId = '22222222-2222-4222-8222-222222222222';
  const tenantAdminUserId = '33333333-3333-4333-8333-333333333333';
  const teacherUserId = '44444444-4444-4444-8444-444444444444';
  const studentId = '55555555-5555-4555-8555-555555555555';
  const parentUserId = '66666666-6666-4666-8666-666666666666';

  const schoolAdminActor = { id: adminUserId, userId: adminUserId, systemRole: SYSTEM_ROLES.SCHOOL_ADMIN };
  const tenantAdminActor = { id: tenantAdminUserId, userId: tenantAdminUserId, systemRole: 'TENANT_ADMIN' };
  const roleAssignedAdminActor = {
    id: '77777777-7777-4777-8777-777777777777',
    userId: '77777777-7777-4777-8777-777777777777',
    systemRole: SYSTEM_ROLES.STAFF,
    roleAssignments: [{ schoolRole: { id: 'r1', name: 'Director', loginPanel: 'admin' } }]
  };
  const teacherActor = { id: teacherUserId, userId: teacherUserId, systemRole: SYSTEM_ROLES.TEACHER };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('isAdministrativeActor & buildRecipientFilter', () => {
    it('treats SCHOOL_ADMIN, TENANT_ADMIN, PRINCIPAL, SUPER_ADMIN, and admin-panel role assignments as administrative', () => {
      expect(notificationsService.isAdministrativeActor(schoolAdminActor)).toBe(true);
      expect(notificationsService.isAdministrativeActor(tenantAdminActor)).toBe(true);
      expect(notificationsService.isAdministrativeActor(roleAssignedAdminActor)).toBe(true);
      expect(notificationsService.isAdministrativeActor({ hasAdminPanelRole: true })).toBe(true);
      expect(notificationsService.isAdministrativeActor(teacherActor)).toBe(false);
    });

    it('includes userId = null school-wide rows for TENANT_ADMIN and admin-panel roles, and excludes them for teachers', () => {
      expect(notificationsService.buildRecipientFilter(tenantAdminActor)).toEqual({
        OR: [{ userId: tenantAdminUserId }, { userId: null }]
      });
      expect(notificationsService.buildRecipientFilter(roleAssignedAdminActor)).toEqual({
        OR: [{ userId: roleAssignedAdminActor.id }, { userId: null }]
      });
      expect(notificationsService.buildRecipientFilter(teacherActor)).toEqual({
        OR: [{ userId: teacherUserId }]
      });
    });

    it('lists school-wide notifications for TENANT_ADMIN and matches unread-count filter', async () => {
      const schoolWideNotif = {
        id: 'notif-1',
        schoolId,
        userId: null,
        classId: null,
        type: 'leave_request',
        message: 'New leave request from Aarav',
        read: false,
        createdAt: new Date()
      };
      notificationsRepository.findNotifications.mockResolvedValue({
        notifications: [schoolWideNotif],
        total: 1
      });
      notificationsRepository.countUnreadNotifications.mockResolvedValue(1);

      const listRes = await notificationsService.listNotifications(schoolId, { limit: 20 }, tenantAdminActor);
      const unreadRes = await notificationsService.getUnreadCount(schoolId, {}, tenantAdminActor);

      expect(notificationsRepository.findNotifications).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({
          recipientFilter: { OR: [{ userId: tenantAdminUserId }, { userId: null }] }
        }),
        { page: 1, limit: 20 },
        { sort: 'createdAt', order: 'desc' }
      );
      expect(notificationsRepository.countUnreadNotifications).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({
          recipientFilter: { OR: [{ userId: tenantAdminUserId }, { userId: null }] }
        })
      );
      expect(listRes.notifications).toHaveLength(1);
      expect(listRes.notifications[0].type).toBe('leave_request');
      expect(unreadRes.count).toBe(1);
    });

    it('does not allow teachers to see school-wide userId = null rows', async () => {
      notificationsRepository.findNotifications.mockResolvedValue({ notifications: [], total: 0 });
      notificationsRepository.countUnreadNotifications.mockResolvedValue(0);

      await notificationsService.listNotifications(schoolId, { limit: 20 }, teacherActor);
      expect(notificationsRepository.findNotifications).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({
          recipientFilter: { OR: [{ userId: teacherUserId }] }
        }),
        { page: 1, limit: 20 },
        { sort: 'createdAt', order: 'desc' }
      );
    });

    it('allows admin markAsRead and markAllAsRead on school-wide (userId = null) notifications', async () => {
      const schoolWideNotif = {
        id: 'notif-sw-1',
        schoolId,
        userId: null,
        type: 'leave_request',
        message: 'New leave request',
        read: false,
        createdAt: new Date()
      };
      notificationsRepository.findNotificationById.mockResolvedValue(schoolWideNotif);
      notificationsRepository.markNotificationRead.mockResolvedValue({ ...schoolWideNotif, read: true });
      notificationsRepository.markAllNotificationsRead.mockResolvedValue({ count: 3 });

      const singleRes = await notificationsService.markAsRead(schoolId, 'notif-sw-1', tenantAdminActor);
      expect(singleRes.read).toBe(true);

      const allRes = await notificationsService.markAllAsRead(schoolId, {}, tenantAdminActor);
      expect(notificationsRepository.markAllNotificationsRead).toHaveBeenCalledWith(
        schoolId,
        { OR: [{ userId: tenantAdminUserId }, { userId: null }] },
        null
      );
      expect(allRes.count).toBe(3);
    });
  });

  describe('Admin event notification triggers (non-blocking)', () => {
    it('creates a school-wide notification when a student leave request is created', async () => {
      leaveRepository.findStudentInTenant.mockResolvedValue({
        id: studentId,
        schoolId,
        firstName: 'Aarav',
        lastName: 'Rao'
      });
      leaveRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      leaveRepository.createLeave.mockResolvedValue({
        id: 'leave-1',
        applicantId: studentId,
        leaveType: 'Sick Leave',
        startDate: '2026-12-15',
        endDate: '2026-12-16',
        status: 'Pending',
        createdAt: new Date(),
        updatedAt: new Date()
      });
      notificationsRepository.createNotification.mockResolvedValue({ id: 'notif-leave' });

      const parentActor = { id: parentUserId, userId: parentUserId, systemRole: SYSTEM_ROLES.PARENT };
      const res = await leaveService.createStudentLeave(
        schoolId,
        studentId,
        { leaveType: 'Sick Leave', startDate: '2026-12-15', endDate: '2026-12-16', reason: 'Fever' },
        parentActor
      );

      expect(res.id).toBe('leave-1');
      expect(notificationsRepository.createNotification).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({
          userId: null,
          type: 'leave_request',
          message: expect.stringContaining('Aarav Rao')
        })
      );
    });

    it('still succeeds if notification creation fails (non-blocking)', async () => {
      complaintRepository.createComplaint.mockResolvedValue({
        id: 'comp-1',
        schoolId,
        title: 'Bus delay',
        description: 'Morning route late',
        status: 'pending',
        submittedByUserId: parentUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
      notificationsRepository.createNotification.mockRejectedValue(new Error('DB glitch'));

      const parentActor = { id: parentUserId, userId: parentUserId, systemRole: SYSTEM_ROLES.PARENT };
      const res = await complaintService.createComplaint(
        schoolId,
        parentActor,
        { title: 'Bus delay', description: 'Morning route late' }
      );

      expect(res.id).toBe('comp-1');
      expect(notificationsRepository.createNotification).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ userId: null, type: 'complaint' })
      );
    });

    it('creates school-wide notifications for canteen requests and public admissions', async () => {
      canteenRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
      canteenRepository.runTransaction.mockImplementation((fn) => fn({}));
      canteenRepository.findActiveCanteenRequest.mockResolvedValue(null);
      canteenRepository.createCanteenRequest.mockResolvedValue({
        id: 'cant-1',
        schoolId,
        studentId,
        status: 'Pending',
        totalAmount: 50,
        itemDetails: { mealType: 'Lunch', date: '2026-12-15' },
        student: { id: studentId, firstName: 'Diya', lastName: 'K', classId: 'class-1' },
        createdAt: new Date(),
        updatedAt: new Date()
      });
      admissionsRepository.createApplication.mockResolvedValue({
        id: 'adm-1',
        schoolId,
        classId: null,
        studentName: 'Kabir Sharma',
        status: 'Pending',
        submittedAt: new Date()
      });
      notificationsRepository.createNotification.mockResolvedValue({ id: 'notif-x' });

      const parentActor = { id: parentUserId, userId: parentUserId, systemRole: SYSTEM_ROLES.PARENT };
      await canteenService.createCanteenRequest(schoolId, { studentId, mealType: 'Lunch', date: '2026-12-15' }, parentActor);
      expect(notificationsRepository.createNotification).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ userId: null, type: 'canteen_request' })
      );

      await admissionsService.submitPublicAdmission(schoolId, {
        studentName: 'Kabir Sharma',
        parentName: 'Neha Sharma',
        parentPhone: '+919999999999'
      });
      expect(notificationsRepository.createNotification).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ userId: null, type: 'admission_application' })
      );
    });

    it('syncs school-wide canteen_request notifications read when pending canteen count hits 0 on approval', async () => {
      const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      canteenRepository.runTransaction.mockImplementation((fn) =>
        fn({
          canteenRequest: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'cant-2',
              schoolId,
              studentId,
              status: 'Pending',
              itemDetails: { mealType: 'Lunch', date: todayIst }
            })
          }
        })
      );
      canteenRepository.lockCanteenRequestForUpdate.mockResolvedValue({
        id: 'cant-2',
        schoolId,
        studentId,
        status: 'Pending',
        itemDetails: { mealType: 'Lunch', date: todayIst }
      });
      canteenRepository.updateCanteenRequestStatus.mockResolvedValue({
        id: 'cant-2',
        schoolId,
        studentId,
        status: 'Approved',
        totalAmount: 50,
        itemDetails: { mealType: 'Lunch', date: todayIst },
        student: { id: studentId, firstName: 'Diya', lastName: 'K', classId: 'class-1' },
        createdAt: new Date(),
        updatedAt: new Date()
      });
      canteenRepository.countPendingCanteenRequests.mockResolvedValue(0);
      notificationsRepository.syncSchoolPendingNotifications.mockResolvedValue({ count: 1 });
      canteenRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([]);

      await canteenService.updateCanteenRequestStatus(schoolId, 'cant-2', { status: 'Approved' }, schoolAdminActor);

      expect(canteenRepository.countPendingCanteenRequests).toHaveBeenCalledWith(schoolId);
      expect(notificationsRepository.syncSchoolPendingNotifications).toHaveBeenCalledWith(
        schoolId,
        'canteen_request',
        0
      );
    });
  });
});
