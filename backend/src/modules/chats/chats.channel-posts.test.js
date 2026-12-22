import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createChannelPostSchema,
  listChannelPostsSchema,
  markChannelReadSchema,
  sendMessageSchema
} from './chats.schema.js';
import * as chatsService from './chats.service.js';
import * as chatsRepository from './chats.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { getTeacherScope } from '../classes/teacher-scope.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { ForbiddenError, NotFoundError } from '../../utils/app-error.js';

vi.mock('./chats.repository.js');
vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    student: {
      findFirst: vi.fn(),
      findMany: vi.fn()
    }
  },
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

describe('Broadcast Channel Posting, Read Receipts & Parent Visibility', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const classId = '22222222-2222-4222-8222-222222222222';
  const channelId = '44444444-4444-4444-8444-444444444444';
  const teacherUserId = '55555555-5555-4555-8555-555555555555';
  const parentUserId = '77777777-7777-4777-8777-777777777777';
  const parentUserId2 = '77777777-7777-4777-8777-777777777778';
  const studentId = '88888888-8888-4888-8888-888888888888';

  const teacherActor = {
    id: teacherUserId,
    userId: teacherUserId,
    systemRole: SYSTEM_ROLES.TEACHER,
    role: 'TEACHER',
    name: 'Savitha C'
  };

  const parentActor = {
    id: parentUserId,
    userId: parentUserId,
    systemRole: SYSTEM_ROLES.PARENT,
    role: 'PARENT',
    name: 'Angamuthu'
  };

  beforeEach(() => {
    vi.clearAllMocks();
    chatsRepository.findStaffProfileByUserId.mockResolvedValue({
      id: 'staff-1',
      schoolId,
      userId: teacherUserId,
      name: 'Savitha C',
      status: 'Active',
      user: { isActive: true }
    });
    getTeacherScope.mockResolvedValue({
      classIds: new Set([classId]),
      sectionIds: new Set(),
      wholeClassIds: new Set([classId])
    });
  });

  it('schemas accept large base64 attachments up to 5MB, default limit 100, and validate channelId for /read', () => {
    const bigBase64 = 'data:image/png;base64,' + 'A'.repeat(3_500_000);
    expect(
      createChannelPostSchema.body.safeParse({ text: null, mediaUrl: bigBase64, mediaType: 'image' }).success
    ).toBe(true);
    expect(
      sendMessageSchema.body.safeParse({ text: null, mediaUrl: bigBase64, mediaType: 'image' }).success
    ).toBe(true);
    const parsedQuery = listChannelPostsSchema.query.parse({});
    expect(parsedQuery.limit).toBe(100);
    expect(parsedQuery.order).toBeUndefined();
    expect(markChannelReadSchema.params.safeParse({ channelId }).success).toBe(true);
    expect(markChannelReadSchema.params.safeParse({ channelId: 'bad-id' }).success).toBe(false);
  });

  it('repository audience, read count, and markUnreadPostsRead handle multi-child deduplication, class vs school-wide, and idempotency', async () => {
    const actualRepo = await vi.importActual('./chats.repository.js');
    const tx = {
      parentStudentLink: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            { parent: { userId: parentUserId } },
            { parent: { userId: parentUserId } },
            { parent: { userId: parentUserId2 } }
          ])
          .mockResolvedValueOnce([{ parent: { userId: parentUserId } }])
      },
      channelPostRead: {
        findMany: vi.fn().mockResolvedValue([
          { postId: 'p1', readerUserId: parentUserId },
          { postId: 'p1', readerUserId: parentUserId }
        ]),
        createMany: vi.fn().mockResolvedValue({ count: 2 })
      },
      channelPost: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'p1' }, { id: 'p2' }])
          .mockResolvedValueOnce([])
      }
    };

    const classAudience = await actualRepo.findChannelAudienceUserIds(schoolId, classId, tx);
    expect(classAudience).toEqual([parentUserId, parentUserId2]);
    expect(tx.parentStudentLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          schoolId,
          parent: { user: { isActive: true } },
          student: { classId }
        }
      })
    );

    const schoolAudience = await actualRepo.findChannelAudienceUserIds(schoolId, null, tx);
    expect(schoolAudience).toEqual([parentUserId]);
    expect(tx.parentStudentLink.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          schoolId,
          parent: { user: { isActive: true } }
        }
      })
    );

    const counts = await actualRepo.countReadsByPost(schoolId, ['p1', 'p2'], [parentUserId, parentUserId2], tx);
    expect(counts.get('p1')).toBe(1);
    expect(counts.get('p2')).toBeUndefined();

    const firstMark = await actualRepo.markUnreadPostsRead(schoolId, channelId, parentUserId, tx);
    expect(firstMark).toBe(2);
    expect(tx.channelPostRead.createMany).toHaveBeenCalledWith({
      data: [
        { schoolId, postId: 'p1', readerUserId: parentUserId },
        { schoolId, postId: 'p2', readerUserId: parentUserId }
      ],
      skipDuplicates: true
    });

    const secondMark = await actualRepo.markUnreadPostsRead(schoolId, channelId, parentUserId, tx);
    expect(secondMark).toBe(0);

    // P2021 fallback when channel_post_reads table is not yet migrated
    const p2021Err = Object.assign(new Error('The table `public.channel_post_reads` does not exist'), { code: 'P2021' });
    tx.channelPostRead.findMany.mockRejectedValueOnce(p2021Err);
    tx.channelPost.findMany.mockRejectedValueOnce(p2021Err);
    const emptyCounts = await actualRepo.countReadsByPost(schoolId, ['p1'], [parentUserId], tx);
    expect(emptyCounts.size).toBe(0);
    expect(await actualRepo.markUnreadPostsRead(schoolId, channelId, parentUserId, tx)).toBe(0);
  });

  it('teacher create/list include readCount & totalRecipients while parent list hides counts', async () => {
    chatsRepository.findBroadcastChannelById.mockResolvedValue({
      id: channelId,
      schoolId,
      name: 'science',
      classId,
      createdBy: teacherUserId
    });
    chatsRepository.findChannelAudienceUserIds.mockResolvedValue([parentUserId, parentUserId2]);
    chatsRepository.createChannelPost.mockResolvedValue({
      id: 'post-1',
      schoolId,
      channelId,
      senderId: teacherUserId,
      senderName: 'Savitha C',
      text: 'hi parentss',
      mediaUrl: null,
      mediaType: null,
      createdAt: new Date('2026-12-15T05:54:06.793Z')
    });

    const created = await chatsService.createChannelPost(schoolId, channelId, { text: 'hi parentss' }, teacherActor);
    expect(created).toEqual(
      expect.objectContaining({
        id: 'post-1',
        text: 'hi parentss',
        readCount: 0,
        totalRecipients: 2
      })
    );

    chatsRepository.findChannelPosts.mockResolvedValue([
      {
        id: 'post-2',
        schoolId,
        channelId,
        senderId: teacherUserId,
        senderName: 'Savitha C',
        text: 'second',
        createdAt: new Date('2026-12-15T06:00:00Z')
      },
      {
        id: 'post-1',
        schoolId,
        channelId,
        senderId: teacherUserId,
        senderName: 'Savitha C',
        text: 'hi parentss',
        createdAt: new Date('2026-12-15T05:54:06.793Z')
      }
    ]);
    chatsRepository.countChannelPosts.mockResolvedValue(2);
    chatsRepository.countReadsByPost.mockResolvedValue(new Map([['post-1', 2], ['post-2', 1]]));

    const teacherPosts = await chatsService.listChannelPosts(schoolId, channelId, {}, teacherActor);
    expect(teacherPosts.data.map((p) => p.text)).toEqual(['hi parentss', 'second']);
    expect(teacherPosts.data[0]).toEqual(expect.objectContaining({ readCount: 2, totalRecipients: 2 }));
    expect(teacherPosts.data[1]).toEqual(expect.objectContaining({ readCount: 1, totalRecipients: 2 }));

    // Parent gets channels & posts without readCount or totalRecipients
    chatsRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
    prisma.student.findMany.mockResolvedValue([{ classId }]);
    chatsRepository.findBroadcastChannels.mockResolvedValue([
      { id: channelId, schoolId, name: 'science', classId, class: { id: classId, name: 'X' } }
    ]);
    chatsRepository.countBroadcastChannels.mockResolvedValue(1);

    const parentChannels = await chatsService.listChannels(schoolId, {}, parentActor);
    expect(parentChannels.data).toHaveLength(1);

    prisma.student.findFirst.mockResolvedValue({ id: studentId });
    const parentPosts = await chatsService.listChannelPosts(schoolId, channelId, {}, parentActor);
    expect(parentPosts.data[0].readCount).toBeUndefined();
    expect(parentPosts.data[0].totalRecipients).toBeUndefined();
  });

  it('markChannelRead enforces parent role and class membership, and rejects non-parents & other-class parents', async () => {
    await expect(chatsService.markChannelRead(schoolId, channelId, teacherActor)).rejects.toThrow(ForbiddenError);

    chatsRepository.findBroadcastChannelById.mockResolvedValue({
      id: channelId,
      schoolId,
      name: 'science',
      classId
    });
    chatsRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
    prisma.student.findFirst.mockResolvedValue(null);

    await expect(chatsService.markChannelRead(schoolId, channelId, parentActor)).rejects.toThrow(NotFoundError);

    prisma.student.findFirst.mockResolvedValue({ id: studentId });
    chatsRepository.markUnreadPostsRead.mockResolvedValueOnce(3).mockResolvedValueOnce(0);

    expect(await chatsService.markChannelRead(schoolId, channelId, parentActor)).toEqual({ marked: 3 });
    expect(await chatsService.markChannelRead(schoolId, channelId, parentActor)).toEqual({ marked: 0 });
  });

  it('blocks parents from posting to broadcast channels', async () => {
    chatsRepository.findBroadcastChannelById.mockResolvedValue({
      id: channelId,
      schoolId,
      name: 'science',
      classId
    });
    await expect(chatsService.createChannelPost(schoolId, channelId, { text: 'hello' }, parentActor)).rejects.toThrow(
      ForbiddenError
    );
  });
});
