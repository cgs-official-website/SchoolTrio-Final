import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminListThreadsSchema, listMessagesSchema } from './chats.schema.js';
import * as chatsService from './chats.service.js';
import * as chatsRepository from './chats.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { ForbiddenError } from '../../utils/app-error.js';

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
  resolveClassTeacherForStudent: vi.fn(),
  resolveClassTeachersForStudent: vi.fn()
}));

describe('Admin Chat Monitoring (Service, Schema & Repository)', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const roomId = '22222222-2222-4222-8222-222222222222';
  const studentId = '44444444-4444-4444-8444-444444444444';
  const teacherStaffId = '55555555-5555-4555-8555-555555555555';
  const teacherUserId = '66666666-6666-4666-8666-666666666666';
  const parentUserId = '77777777-7777-4777-8777-777777777777';
  const adminUserId = '88888888-8888-4888-8888-888888888888';

  const schoolAdminActor = {
    id: adminUserId,
    userId: adminUserId,
    systemRole: SYSTEM_ROLES.SCHOOL_ADMIN,
    role: 'SCHOOL_ADMIN',
    name: 'School Admin'
  };

  const adminPanelRoleActor = {
    id: '99999999-9999-4999-8999-999999999999',
    userId: '99999999-9999-4999-8999-999999999999',
    systemRole: SYSTEM_ROLES.TEACHER,
    role: 'TEACHER',
    roleAssignments: [{ schoolRole: { id: 'role-1', name: 'Vice Principal', loginPanel: 'admin' } }]
  };

  const regularTeacherActor = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    systemRole: SYSTEM_ROLES.TEACHER,
    role: 'TEACHER'
  };

  const mockRoom = {
    id: roomId,
    schoolId,
    studentId,
    teacherId: teacherStaffId,
    status: 'active',
    lastMessage: 'Latest message',
    lastMessageTime: new Date('2026-12-14T06:00:00Z'),
    unreadCountParent: 0,
    unreadCountTeacher: 0,
    student: {
      id: studentId,
      firstName: 'Aarav',
      lastName: 'Rao',
      classId: 'class-1',
      sectionId: 'sec-1',
      parents: []
    },
    teacher: {
      id: teacherStaffId,
      userId: teacherUserId,
      name: 'Ms. Lalitha'
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    chatsRepository.findChatRoomById.mockResolvedValue(mockRoom);
  });

  describe('Schemas', () => {
    it('allows optional limit and order in listMessagesSchema so service can default by role', () => {
      const parsed = listMessagesSchema.query.safeParse({});
      expect(parsed.success).toBe(true);
      expect(parsed.data.page).toBe(1);
      expect(parsed.data.limit).toBeUndefined();
      expect(parsed.data.order).toBeUndefined();
    });

    it('parses includeEmpty flag in adminListThreadsSchema', () => {
      expect(adminListThreadsSchema.query.safeParse({}).data.includeEmpty).toBeUndefined();
      expect(adminListThreadsSchema.query.safeParse({ includeEmpty: 'true' }).data.includeEmpty).toBe(true);
      expect(adminListThreadsSchema.query.safeParse({ includeEmpty: 'false' }).data.includeEmpty).toBe(false);
    });
  });

  describe('isAdministrator & non-participant admin access', () => {
    it('recognizes SCHOOL_ADMIN and admin-panel custom role actors, while rejecting regular teachers', () => {
      expect(chatsService.isAdministrator(schoolAdminActor)).toBe(true);
      expect(chatsService.isAdministrator(adminPanelRoleActor)).toBe(true);
      expect(chatsService.isAdministrator({ hasAdminPanelRole: true })).toBe(true);
      expect(chatsService.isAdministrator(regularTeacherActor)).toBe(false);
    });

    it('allows an admin who is not a participant of the room to list messages without hiddenBy filtering', async () => {
      const olderTime = new Date('2026-12-14T05:00:00Z');
      const newerTime = new Date('2026-12-14T06:00:00Z');
      const deletedAt = new Date('2026-12-14T06:05:00Z');

      // Repository returns DESC order (newest first); service reverses into chronological ASC
      chatsRepository.findMessagesByRoom.mockResolvedValue([
        {
          id: 'm-2-deleted',
          schoolId,
          chatRoomId: roomId,
          senderId: parentUserId,
          senderRole: 'parent',
          text: 'Secret original text that must be masked',
          mediaUrl: 'https://example.com/private.png',
          mediaType: 'image',
          editedAt: null,
          deletedAt,
          createdAt: newerTime
        },
        {
          id: 'm-1-hidden-edited',
          schoolId,
          chatRoomId: roomId,
          senderId: teacherUserId,
          senderRole: 'teacher',
          text: 'Visible to admin even if hidden by participant',
          mediaUrl: null,
          mediaType: null,
          editedAt: newerTime,
          deletedAt: null,
          createdAt: olderTime
        }
      ]);
      chatsRepository.countMessagesByRoom.mockResolvedValue(150);

      const res = await chatsService.listMessages(schoolId, roomId, {}, schoolAdminActor);

      // Must NOT resolve teacher/parent participant profiles for admin
      expect(chatsRepository.findStaffProfileByUserId).not.toHaveBeenCalled();
      expect(chatsRepository.findAuthorizedStudentIdsForParent).not.toHaveBeenCalled();

      // Must NOT apply hiddenForUserId and must default to limit=100, order='desc'
      const [calledSchoolId, calledRoomId, calledOptions] = chatsRepository.findMessagesByRoom.mock.calls[0];
      expect(calledSchoolId).toBe(schoolId);
      expect(calledRoomId).toBe(roomId);
      expect(calledOptions).toEqual({
        skip: 0,
        limit: 100,
        sort: 'createdAt',
        order: 'desc'
      });
      expect(calledOptions).not.toHaveProperty('hiddenForUserId');

      const [, , countOptions] = chatsRepository.countMessagesByRoom.mock.calls[0];
      expect(countOptions).toEqual({});

      // Returned chronological ASC (m-1 first, m-2 second)
      expect(res.data).toHaveLength(2);
      expect(res.data[0]).toMatchObject({
        id: 'm-1-hidden-edited',
        text: 'Visible to admin even if hidden by participant',
        editedAt: newerTime,
        deleted: false
      });

      // Deleted message is masked without exposing original text/media
      expect(res.data[1]).toEqual({
        id: 'm-2-deleted',
        chatRoomId: roomId,
        senderId: parentUserId,
        senderRole: 'parent',
        deleted: true,
        isDeletedForEveryone: true,
        deletedAt,
        createdAt: newerTime
      });
      expect(res.data[1]).not.toHaveProperty('text');
      expect(res.data[1]).not.toHaveProperty('mediaUrl');
      expect(res.pagination).toMatchObject({
        page: 1,
        limit: 100,
        total: 150,
        hasNextPage: true
      });
    });

    it('allows admin-panel custom role user (e.g. Vice Principal) to audit messages', async () => {
      chatsRepository.findMessagesByRoom.mockResolvedValue([
        {
          id: 'm-1',
          schoolId,
          chatRoomId: roomId,
          senderId: teacherUserId,
          senderRole: 'teacher',
          text: 'Hello parent',
          createdAt: new Date()
        }
      ]);
      chatsRepository.countMessagesByRoom.mockResolvedValue(1);

      const res = await chatsService.listMessages(schoolId, roomId, {}, adminPanelRoleActor);
      expect(res.data).toHaveLength(1);
      expect(chatsRepository.findStaffProfileByUserId).not.toHaveBeenCalled();
    });

    it('supports loading older messages (page 2) in chronological order for admin', async () => {
      const mOldest = { id: 'm-oldest', schoolId, chatRoomId: roomId, senderId: teacherUserId, senderRole: 'teacher', text: 'First', createdAt: new Date('2026-12-01T09:00:00Z') };
      const mOlder = { id: 'm-older', schoolId, chatRoomId: roomId, senderId: parentUserId, senderRole: 'parent', text: 'Second', createdAt: new Date('2026-12-01T09:05:00Z') };
      chatsRepository.findMessagesByRoom.mockResolvedValue([mOlder, mOldest]);
      chatsRepository.countMessagesByRoom.mockResolvedValue(102);

      const res = await chatsService.listMessages(schoolId, roomId, { page: 2, limit: 100 }, schoolAdminActor);
      expect(chatsRepository.findMessagesByRoom).toHaveBeenCalledWith(
        schoolId,
        roomId,
        expect.objectContaining({ skip: 100, limit: 100, order: 'desc' })
      );
      expect(res.data.map((m) => m.id)).toEqual(['m-oldest', 'm-older']);
      expect(res.pagination.hasNextPage).toBe(false);
    });
  });

  describe('adminListThreads excluding empty rooms by default', () => {
    it('rejects non-administrators with 403', async () => {
      await expect(chatsService.adminListThreads(schoolId, {}, regularTeacherActor)).rejects.toThrow(ForbiddenError);
    });

    it('defaults includeEmpty to false and passes includeEmpty=true when requested', async () => {
      chatsRepository.findAdminRooms.mockResolvedValue([mockRoom]);
      chatsRepository.countAdminRooms.mockResolvedValue(1);

      await chatsService.adminListThreads(schoolId, {}, schoolAdminActor);
      expect(chatsRepository.findAdminRooms).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ includeEmpty: false })
      );
      expect(chatsRepository.countAdminRooms).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ includeEmpty: false })
      );

      vi.clearAllMocks();
      chatsRepository.findAdminRooms.mockResolvedValue([mockRoom]);
      chatsRepository.countAdminRooms.mockResolvedValue(1);

      await chatsService.adminListThreads(schoolId, { includeEmpty: true }, schoolAdminActor);
      expect(chatsRepository.findAdminRooms).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ includeEmpty: true })
      );
    });

    it('repository findAdminRooms builds non-empty filter unless includeEmpty is true', async () => {
      const actualRepo = await vi.importActual('./chats.repository.js');
      const mockTx = {
        chatRoom: {
          findMany: vi.fn().mockResolvedValue([]),
          count: vi.fn().mockResolvedValue(0)
        }
      };

      await actualRepo.findAdminRooms(schoolId, { includeEmpty: false }, mockTx);
      const defaultWhere = mockTx.chatRoom.findMany.mock.calls[0][0].where;
      expect(defaultWhere.AND).toEqual(
        expect.arrayContaining([
          {
            OR: [{ lastMessageTime: { not: null } }, { messages: { some: {} } }]
          }
        ])
      );

      mockTx.chatRoom.findMany.mockClear();
      await actualRepo.findAdminRooms(schoolId, { includeEmpty: true }, mockTx);
      const includeAllWhere = mockTx.chatRoom.findMany.mock.calls[0][0].where;
      expect(includeAllWhere.AND).toBeUndefined();
    });

    it('returns studentName, teacherName, and parentName in adminListThreads responses', async () => {
      chatsRepository.findAdminRooms.mockResolvedValue([
        {
          ...mockRoom,
          student: {
            ...mockRoom.student,
            parents: [{ parent: { id: 'p-1', name: 'Mrs. Kavitha Rao', phone: '9999999999', email: 'parent@example.com' } }]
          }
        }
      ]);
      chatsRepository.countAdminRooms.mockResolvedValue(1);

      const res = await chatsService.adminListThreads(schoolId, {}, schoolAdminActor);
      expect(res.data[0]).toMatchObject({
        studentName: 'Aarav Rao',
        teacherName: 'Ms. Lalitha',
        parentName: 'Mrs. Kavitha Rao'
      });
    });
  });

  describe('Read-only admin protection (no send/edit/delete & no unread reset)', () => {
    it('rejects admin sendMessage, editMessage, and deleteMessage with 403 ForbiddenError', async () => {
      await expect(
        chatsService.sendMessage(schoolId, roomId, { text: 'Admin intrusion' }, schoolAdminActor)
      ).rejects.toThrow(ForbiddenError);
      expect(chatsRepository.createChatMessage).not.toHaveBeenCalled();

      await expect(
        chatsService.editMessage(schoolId, roomId, 'msg-1', { text: 'Admin edit' }, schoolAdminActor)
      ).rejects.toThrow(ForbiddenError);
      expect(chatsRepository.updateChatMessageText).not.toHaveBeenCalled();

      await expect(
        chatsService.deleteMessage(schoolId, roomId, 'msg-1', 'everyone', schoolAdminActor)
      ).rejects.toThrow(ForbiddenError);
      await expect(
        chatsService.deleteMessage(schoolId, roomId, 'msg-1', 'me', schoolAdminActor)
      ).rejects.toThrow(ForbiddenError);
      expect(chatsRepository.softDeleteChatMessage).not.toHaveBeenCalled();
      expect(chatsRepository.hideMessageForUser).not.toHaveBeenCalled();
    });

    it('does not reset teacher or parent unread counters when admin calls markRoomRead', async () => {
      chatsRepository.findChatRoomById.mockResolvedValue({
        ...mockRoom,
        unreadCountParent: 4,
        unreadCountTeacher: 2
      });

      const res = await chatsService.markRoomRead(schoolId, roomId, schoolAdminActor);
      expect(chatsRepository.resetRoomUnreadCount).not.toHaveBeenCalled();
      expect(res.unreadCountParent).toBe(4);
      expect(res.unreadCountTeacher).toBe(2);
    });
  });
});
