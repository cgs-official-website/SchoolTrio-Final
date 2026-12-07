import { describe, it, expect, vi, beforeEach } from 'vitest';
import { deleteChannelSchema } from './chats.schema.js';
import * as chatsService from './chats.service.js';
import * as chatsRepository from './chats.repository.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { getTeacherScope } from '../classes/teacher-scope.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { ForbiddenError, NotFoundError, TenantAccessError } from '../../utils/app-error.js';

vi.mock('./chats.repository.js');
vi.mock('../../database/prisma.client.js', () => ({
  prisma: {},
  basePrisma: {}
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../classes/teacher-scope.js', () => ({
  getTeacherScope: vi.fn(),
  isStudentInScope: vi.fn(),
  resolveClassTeacherForStudent: vi.fn()
}));
vi.mock('../rbac/rbac.service.js', () => ({
  isModuleApprovedForSchool: vi.fn().mockResolvedValue(true),
  getUserEffectivePermissions: vi.fn().mockResolvedValue({})
}));
vi.mock('../../utils/access-scope.js', () => ({
  getAccessContext: vi.fn().mockResolvedValue({ hasAnyRole: false }),
  applyAccessContext: vi.fn()
}));

describe('Broadcast Channel Deletion (Teacher & Admin)', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const classId = '22222222-2222-4222-8222-222222222222';
  const otherClassId = '33333333-3333-4333-8333-333333333333';
  const channelId = '44444444-4444-4444-8444-444444444444';
  const teacherUserId = '55555555-5555-4555-8555-555555555555';
  const adminUserId = '66666666-6666-4666-8666-666666666666';
  const parentUserId = '77777777-7777-4777-8777-777777777777';

  const teacherActor = {
    id: teacherUserId,
    userId: teacherUserId,
    systemRole: SYSTEM_ROLES.TEACHER,
    role: 'TEACHER',
    name: 'Ms. Priya'
  };

  const adminActor = {
    id: adminUserId,
    userId: adminUserId,
    systemRole: SYSTEM_ROLES.SCHOOL_ADMIN,
    role: 'SCHOOL_ADMIN',
    name: 'Principal'
  };

  const parentActor = {
    id: parentUserId,
    userId: parentUserId,
    systemRole: SYSTEM_ROLES.PARENT,
    role: 'PARENT',
    name: 'Parent'
  };

  beforeEach(() => {
    vi.clearAllMocks();
    chatsRepository.findStaffProfileByUserId.mockResolvedValue({
      id: 'staff-uuid-1',
      schoolId,
      userId: teacherUserId,
      name: 'Ms. Priya',
      status: 'Active',
      user: { isActive: true }
    });
    getTeacherScope.mockResolvedValue({
      classIds: new Set([classId])
    });
  });

  describe('Schema Validation', () => {
    it('accepts valid UUID channelId param and rejects invalid UUIDs', () => {
      expect(deleteChannelSchema.params.safeParse({ channelId }).success).toBe(true);
      expect(deleteChannelSchema.params.safeParse({ channelId: 'not-a-uuid' }).success).toBe(false);
    });
  });

  describe('RBAC Middleware Authorization', () => {
    it('grants a teacher access to "chats: delete" via DEFAULT_TEACHER_MODULES fallback', async () => {
      const middleware = requirePermission('chats', 'delete');
      const req = {
        auth: teacherActor,
        user: teacherActor,
        tenant: { schoolId },
        body: {},
        query: {},
        params: { channelId }
      };

      let nextCalled = false;
      let nextError;
      await middleware(req, {}, (err) => {
        nextCalled = true;
        nextError = err;
      });

      expect(nextCalled).toBe(true);
      expect(nextError).toBeUndefined();
    });
  });

  describe('Service Authorization & Deletion', () => {
    it('rejects missing schoolId with TenantAccessError', async () => {
      await expect(chatsService.deleteChannel(null, channelId, teacherActor)).rejects.toThrow(TenantAccessError);
    });

    it('blocks parents from deleting broadcast channels', async () => {
      await expect(chatsService.deleteChannel(schoolId, channelId, parentActor)).rejects.toThrow(ForbiddenError);
      expect(chatsRepository.deleteBroadcastChannel).not.toHaveBeenCalled();
    });

    it('throws NotFoundError when channel does not exist in school', async () => {
      chatsRepository.findBroadcastChannelById.mockResolvedValue(null);
      await expect(chatsService.deleteChannel(schoolId, channelId, teacherActor)).rejects.toThrow(NotFoundError);
    });

    it('blocks teachers from deleting school-wide broadcast channels (classId = null)', async () => {
      chatsRepository.findBroadcastChannelById.mockResolvedValue({
        id: channelId,
        schoolId,
        name: 'School Announcements',
        classId: null,
        createdBy: adminUserId
      });

      await expect(chatsService.deleteChannel(schoolId, channelId, teacherActor)).rejects.toThrow(
        'Teachers cannot delete school-wide broadcast channels'
      );
      expect(chatsRepository.deleteBroadcastChannel).not.toHaveBeenCalled();
    });

    it('blocks teachers from deleting channels outside their assigned class', async () => {
      chatsRepository.findBroadcastChannelById.mockResolvedValue({
        id: channelId,
        schoolId,
        name: 'Other Class Channel',
        classId: otherClassId,
        createdBy: 'other-teacher-id'
      });

      await expect(chatsService.deleteChannel(schoolId, channelId, teacherActor)).rejects.toThrow(
        'You can only delete broadcast channels for your assigned class'
      );
      expect(chatsRepository.deleteBroadcastChannel).not.toHaveBeenCalled();
    });

    it('allows a teacher to delete a broadcast channel for their assigned class', async () => {
      chatsRepository.findBroadcastChannelById.mockResolvedValue({
        id: channelId,
        schoolId,
        name: 'Class 10A Updates',
        classId,
        createdBy: teacherUserId
      });
      chatsRepository.deleteBroadcastChannel.mockResolvedValue({ id: channelId });

      const result = await chatsService.deleteChannel(schoolId, channelId, teacherActor);

      expect(chatsRepository.deleteBroadcastChannel).toHaveBeenCalledWith(schoolId, channelId);
      expect(result).toEqual({
        id: channelId,
        message: 'Broadcast channel deleted successfully'
      });
    });

    it('allows an administrator to delete any broadcast channel including school-wide ones', async () => {
      chatsRepository.findBroadcastChannelById.mockResolvedValue({
        id: channelId,
        schoolId,
        name: 'School Announcements',
        classId: null,
        createdBy: adminUserId
      });
      chatsRepository.deleteBroadcastChannel.mockResolvedValue({ id: channelId });

      const result = await chatsService.deleteChannel(schoolId, channelId, adminActor);

      expect(chatsRepository.deleteBroadcastChannel).toHaveBeenCalledWith(schoolId, channelId);
      expect(result.id).toBe(channelId);
    });
  });
});
