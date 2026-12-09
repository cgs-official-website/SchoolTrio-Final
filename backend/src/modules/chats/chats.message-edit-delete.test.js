import { describe, it, expect, vi, beforeEach } from 'vitest';
import { editMessageSchema, deleteMessageSchema } from './chats.schema.js';
import * as chatsService from './chats.service.js';
import * as chatsRepository from './chats.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { ForbiddenError, ValidationError } from '../../utils/app-error.js';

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

describe('Chat Message Edit & Delete (Backend Service & Schema)', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const roomId = '22222222-2222-4222-8222-222222222222';
  const messageId = '33333333-3333-4333-8333-333333333333';
  const studentId = '44444444-4444-4444-8444-444444444444';
  const teacherStaffId = '55555555-5555-4555-8555-555555555555';
  const teacherUserId = '66666666-6666-4666-8666-666666666666';
  const parentUserId = '77777777-7777-4777-8777-777777777777';
  const adminUserId = '88888888-8888-4888-8888-888888888888';

  const teacherActor = {
    id: teacherUserId,
    userId: teacherUserId,
    systemRole: SYSTEM_ROLES.TEACHER,
    role: 'TEACHER',
    name: 'Ms. Lalitha'
  };

  const parentActor = {
    id: parentUserId,
    userId: parentUserId,
    systemRole: SYSTEM_ROLES.PARENT,
    role: 'PARENT',
    name: 'Mr. Rao'
  };

  const adminActor = {
    id: adminUserId,
    userId: adminUserId,
    systemRole: SYSTEM_ROLES.SCHOOL_ADMIN,
    role: 'SCHOOL_ADMIN',
    name: 'Principal'
  };

  const mockRoom = {
    id: roomId,
    schoolId,
    studentId,
    teacherId: teacherStaffId,
    status: 'active',
    lastMessage: 'Hello',
    lastMessageTime: new Date(),
    unreadCountParent: 1,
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
    chatsRepository.findStaffProfileByUserId.mockResolvedValue({
      id: teacherStaffId,
      userId: teacherUserId,
      status: 'Active',
      user: { id: teacherUserId, isActive: true }
    });
    chatsRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
  });

  describe('Zod Schemas', () => {
    it('validates editMessageSchema text body and rejects empty string', () => {
      const ok = editMessageSchema.body.safeParse({ text: 'Updated text' });
      expect(ok.success).toBe(true);
      expect(ok.data.text).toBe('Updated text');

      const empty = editMessageSchema.body.safeParse({ text: '   ' });
      expect(empty.success).toBe(false);
    });

    it('validates deleteMessageSchema scope=everyone|me and rejects unknown scope', () => {
      expect(deleteMessageSchema.query.safeParse({ scope: 'everyone' }).success).toBe(true);
      expect(deleteMessageSchema.query.safeParse({ scope: 'me' }).success).toBe(true);
      expect(deleteMessageSchema.query.safeParse({}).data.scope).toBe('me');
      expect(deleteMessageSchema.query.safeParse({ scope: 'all' }).success).toBe(false);
    });
  });

  describe('editMessage', () => {
    it('allows sender to edit own text message within 15 minutes and sets editedAt', async () => {
      const createdAt = new Date(Date.now() - 5 * 60 * 1000);
      const editedAt = new Date();

      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Hello',
        mediaUrl: null,
        mediaType: null,
        deletedAt: null,
        createdAt
      });
      chatsRepository.updateChatMessageText.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Hello updated',
        mediaUrl: null,
        mediaType: null,
        editedAt,
        deletedAt: null,
        createdAt
      });
      chatsRepository.findLatestMessageInRoom.mockResolvedValue({ id: messageId });
      chatsRepository.updateRoomPreview.mockResolvedValue(mockRoom);

      const res = await chatsService.editMessage(schoolId, roomId, messageId, { text: 'Hello updated' }, teacherActor);

      expect(chatsRepository.updateChatMessageText).toHaveBeenCalledWith(
        schoolId,
        messageId,
        expect.objectContaining({ text: 'Hello updated', editedAt: expect.any(Date) })
      );
      expect(chatsRepository.updateRoomPreview).toHaveBeenCalledWith(
        schoolId,
        roomId,
        { lastMessage: 'Hello updated' }
      );
      expect(res.text).toBe('Hello updated');
      expect(res.editedAt).toEqual(editedAt);
    });

    it('rejects editing a message after 15 minutes', async () => {
      const oldCreatedAt = new Date(Date.now() - chatsService.MESSAGE_EDIT_WINDOW_MS - 1000);
      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Old msg',
        mediaUrl: null,
        mediaType: null,
        deletedAt: null,
        createdAt: oldCreatedAt
      });

      await expect(
        chatsService.editMessage(schoolId, roomId, messageId, { text: 'Too late' }, teacherActor)
      ).rejects.toThrow(ValidationError);
      expect(chatsRepository.updateChatMessageText).not.toHaveBeenCalled();
    });

    it('rejects editing a media message', async () => {
      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Caption',
        mediaUrl: 'https://cdn.example.com/img.png',
        mediaType: 'image',
        deletedAt: null,
        createdAt: new Date()
      });

      await expect(
        chatsService.editMessage(schoolId, roomId, messageId, { text: 'New caption' }, teacherActor)
      ).rejects.toThrow(ValidationError);
      expect(chatsRepository.updateChatMessageText).not.toHaveBeenCalled();
    });

    it('returns 403 ForbiddenError when non-sender tries to edit', async () => {
      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Teacher msg',
        mediaUrl: null,
        mediaType: null,
        deletedAt: null,
        createdAt: new Date()
      });

      await expect(
        chatsService.editMessage(schoolId, roomId, messageId, { text: 'Hacked' }, parentActor)
      ).rejects.toThrow(ForbiddenError);
      expect(chatsRepository.updateChatMessageText).not.toHaveBeenCalled();
    });
  });

  describe('deleteMessage', () => {
    it('allows sender to delete for everyone (soft delete + audit log + room preview update)', async () => {
      const createdAt = new Date();
      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Mistake',
        mediaUrl: null,
        mediaType: null,
        deletedAt: null,
        createdAt
      });
      chatsRepository.softDeleteChatMessage.mockImplementation(async (_sId, id, deletedAt) => ({
        id,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: null,
        mediaUrl: null,
        mediaType: null,
        deletedAt,
        createdAt
      }));
      chatsRepository.findLatestMessageInRoom.mockResolvedValue({ id: messageId });
      chatsRepository.updateRoomPreview.mockResolvedValue(mockRoom);

      const res = await chatsService.deleteMessage(schoolId, roomId, messageId, 'everyone', teacherActor);

      expect(chatsRepository.softDeleteChatMessage).toHaveBeenCalledWith(schoolId, messageId, expect.any(Date));
      expect(chatsRepository.updateRoomPreview).toHaveBeenCalledWith(
        schoolId,
        roomId,
        { lastMessage: 'This message was deleted' }
      );
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          schoolId,
          entityType: 'ChatMessage',
          entityId: messageId,
          actionPerformed: expect.stringContaining('DELETE_MESSAGE_FOR_EVERYONE')
        })
      );
      expect(res.deleted).toBe(true);
    });

    it('allows admin to delete any message in their school for everyone', async () => {
      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: parentUserId,
        senderRole: 'parent',
        text: 'Parent msg',
        deletedAt: null,
        createdAt: new Date()
      });
      chatsRepository.softDeleteChatMessage.mockResolvedValue({
        id: messageId,
        deletedAt: new Date()
      });
      chatsRepository.findLatestMessageInRoom.mockResolvedValue({ id: 'other-newer-msg' });

      const res = await chatsService.deleteMessage(schoolId, roomId, messageId, 'everyone', adminActor);
      expect(res.deleted).toBe(true);
      expect(chatsRepository.softDeleteChatMessage).toHaveBeenCalledTimes(1);
    });

    it('returns 403 ForbiddenError when non-sender participant tries delete for everyone', async () => {
      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Teacher msg',
        deletedAt: null,
        createdAt: new Date()
      });

      await expect(
        chatsService.deleteMessage(schoolId, roomId, messageId, 'everyone', parentActor)
      ).rejects.toThrow(ForbiddenError);
      expect(chatsRepository.softDeleteChatMessage).not.toHaveBeenCalled();
    });

    it('allows any participant to delete for me (creates ChatMessageHidden only for caller)', async () => {
      chatsRepository.findMessageByIdInRoom.mockResolvedValue({
        id: messageId,
        schoolId,
        chatRoomId: roomId,
        senderId: teacherUserId,
        senderRole: 'teacher',
        text: 'Teacher msg',
        deletedAt: null,
        createdAt: new Date()
      });
      chatsRepository.hideMessageForUser.mockResolvedValue({
        id: 'hidden-1',
        schoolId,
        messageId,
        userId: parentUserId
      });

      const res = await chatsService.deleteMessage(schoolId, roomId, messageId, 'me', parentActor);

      expect(chatsRepository.hideMessageForUser).toHaveBeenCalledWith(schoolId, messageId, parentUserId);
      expect(chatsRepository.softDeleteChatMessage).not.toHaveBeenCalled();
      expect(res).toMatchObject({ id: messageId, scope: 'me', hidden: true });
    });
  });

  describe('listMessages, listRooms & getUnreadCount masking / hiding', () => {
    it('passes hiddenForUserId and masks deleted messages with no text/media while preserving editedAt', async () => {
      const now = new Date();
      chatsRepository.findMessagesByRoom.mockResolvedValue([
        {
          id: 'm-edited',
          schoolId,
          chatRoomId: roomId,
          senderId: teacherUserId,
          senderRole: 'teacher',
          text: 'Edited body',
          mediaUrl: null,
          mediaType: null,
          editedAt: now,
          deletedAt: null,
          createdAt: now
        },
        {
          id: 'm-deleted',
          schoolId,
          chatRoomId: roomId,
          senderId: parentUserId,
          senderRole: 'parent',
          text: 'Should not appear',
          mediaUrl: 'https://secret.example.com/file.png',
          mediaType: 'image',
          editedAt: null,
          deletedAt: now,
          createdAt: now
        }
      ]);
      chatsRepository.countMessagesByRoom.mockResolvedValue(2);

      const res = await chatsService.listMessages(schoolId, roomId, {}, parentActor);

      expect(chatsRepository.findMessagesByRoom).toHaveBeenCalledWith(
        schoolId,
        roomId,
        expect.objectContaining({ hiddenForUserId: parentUserId })
      );
      expect(chatsRepository.countMessagesByRoom).toHaveBeenCalledWith(
        schoolId,
        roomId,
        expect.objectContaining({ hiddenForUserId: parentUserId })
      );

      expect(res.data[0]).toMatchObject({
        id: 'm-edited',
        text: 'Edited body',
        editedAt: now,
        deleted: false
      });

      expect(res.data[1]).toEqual({
        id: 'm-deleted',
        chatRoomId: roomId,
        senderId: parentUserId,
        senderRole: 'parent',
        deleted: true,
        isDeletedForEveryone: true,
        deletedAt: now,
        createdAt: now
      });
      expect(res.data[1]).not.toHaveProperty('text');
      expect(res.data[1]).not.toHaveProperty('mediaUrl');
      expect(res.data[1]).not.toHaveProperty('mediaType');
    });

    it('adjusts room preview and unread counts to ignore hidden messages and show deleted placeholder', async () => {
      const deletedMsgTime = new Date('2026-12-09T10:00:00Z');
      chatsRepository.findParentRooms.mockResolvedValue([
        {
          ...mockRoom,
          lastMessage: 'Secret hidden message',
          unreadCountParent: 2
        }
      ]);
      chatsRepository.countParentRooms.mockResolvedValue(1);
      chatsRepository.findHiddenAdjustmentsForUserRooms.mockResolvedValue({
        hiddenMsgIdsByRoom: new Map([[roomId, new Set(['msg-hidden'])]]),
        latestVisibleByRoom: new Map([
          [
            roomId,
            {
              id: 'msg-prev-deleted',
              chatRoomId: roomId,
              text: null,
              mediaType: null,
              deletedAt: deletedMsgTime,
              createdAt: deletedMsgTime
            }
          ]
        ]),
        incomingMessagesByRoom: new Map([[roomId, ['msg-hidden', 'msg-prev-deleted']]])
      });

      const listRes = await chatsService.listRooms(schoolId, {}, parentActor);

      expect(listRes.data[0].lastMessage).toBe('This message was deleted');
      expect(listRes.data[0].lastMessageTime).toEqual(deletedMsgTime);
      expect(listRes.data[0].unreadCountParent).toBe(1);

      chatsRepository.getUnreadCountForParent.mockResolvedValue(2);
      chatsRepository.countHiddenUnreadForUser.mockResolvedValue(1);
      const unreadRes = await chatsService.getUnreadCount(schoolId, parentActor);
      expect(unreadRes.count).toBe(1);
    });
  });
});
