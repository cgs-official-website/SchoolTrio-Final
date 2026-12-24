import { prisma } from '../../database/prisma.client.js';
import * as chatsRepository from './chats.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import {
  ValidationError,
  ForbiddenError,
  NotFoundError,
  TenantAccessError
} from '../../utils/app-error.js';
import { SENDER_ROLES } from './chats.schema.js';
import {
  resolveMonitorYear,
  applyYearPreview,
  createdWithin
} from './chats.year-scope.js';
import { findYearMonitorRoster } from './chats.upcoming-year.js';
import { getTeacherScope, isStudentInScope, resolveClassTeacherForStudent, resolveClassTeachersForStudent } from '../classes/teacher-scope.js';

export const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;
export const DELETED_MESSAGE_PREVIEW = 'This message was deleted';

export function formatMessagePreview(msg) {
  if (!msg) return null;
  if (msg.deletedAt) return DELETED_MESSAGE_PREVIEW;
  if (msg.text) return msg.text;
  if (msg.mediaType) return `[${msg.mediaType}]`;
  return '[Attachment]';
}

async function applyHiddenRoomAdjustments(schoolId, rawRooms = [], actor = null) {
  const formatted = rawRooms.map(formatChatRoom);
  const actorId = actor?.id || actor?.userId;
  if (!actorId || formatted.length === 0 || typeof chatsRepository.findHiddenAdjustmentsForUserRooms !== 'function') {
    return formatted;
  }

  const adjustments = await chatsRepository.findHiddenAdjustmentsForUserRooms(
    schoolId,
    formatted.map((r) => r.id),
    actorId
  );
  if (!adjustments || adjustments.hiddenMsgIdsByRoom.size === 0) {
    return formatted;
  }

  const parentActor = isParent(actor);
  const teacherActor = isTeacher(actor);

  return formatted.map((room) => {
    if (!adjustments.hiddenMsgIdsByRoom.has(room.id)) return room;

    const updated = { ...room };
    const latestVisible = adjustments.latestVisibleByRoom.get(room.id) || null;
    updated.lastMessage = latestVisible ? formatMessagePreview(latestVisible) : null;
    updated.lastMessageTime = latestVisible ? latestVisible.createdAt : null;

    const hiddenSet = adjustments.hiddenMsgIdsByRoom.get(room.id);
    const incoming = adjustments.incomingMessagesByRoom.get(room.id) || [];

    if (parentActor) {
      const stored = updated.unreadCountParent || 0;
      const visibleUnread = stored > 0
        ? incoming.slice(0, stored).filter((id) => !hiddenSet.has(id)).length
        : 0;
      updated.unreadCountParent = visibleUnread;
      updated.unreadCount_parent = visibleUnread;
    } else if (teacherActor) {
      const stored = updated.unreadCountTeacher || 0;
      const visibleUnread = stored > 0
        ? incoming.slice(0, stored).filter((id) => !hiddenSet.has(id)).length
        : 0;
      updated.unreadCountTeacher = visibleUnread;
      updated.unreadCount_teacher = visibleUnread;
    }

    return updated;
  });
}

// ============================================================
// DTO FORMATTERS
// ============================================================

/**
 * Formats a raw ChatRoom database record into a clean DTO.
 *
 * @param {Object} room - Prisma ChatRoom entity
 * @returns {Object|null}
 */
export function formatChatRoom(room) {
  if (!room) return null;

  const student = room.student;
  const studentName = student
    ? `${student.firstName} ${student.lastName || ''}`.trim()
    : 'Unknown Student';

  const parent = (student?.parents || []).map((l) => l?.parent).find(Boolean);
  const parentName = parent?.name || 'Parent';
  const parentPhone = parent?.phone || null;
  const parentEmail = parent?.email || null;

  const teacher = room.teacher;
  const teacherName = teacher?.name || 'Teacher';
  const teacherEmail = teacher?.email || null;
  const teacherPhone = teacher?.phone || null;

  return {
    id: room.id,
    schoolId: room.schoolId,
    studentId: room.studentId,
    studentName,
    studentAdmissionNumber: student?.admissionNumber || null,
    studentRollNumber: student?.rollNumber || null,
    classId: student?.classId || null,
    className: student?.class?.name || null,
    sectionId: student?.sectionId || null,
    sectionName: student?.section?.name || null,
    teacherId: room.teacherId,
    teacherName,
    teacherEmail,
    teacherPhone,
    parentId: parent?.id || null,
    parentName,
    parentPhone,
    parentEmail,
    status: room.status || 'active',
    lastMessage: room.lastMessage || null,
    lastMessageTime: room.lastMessageTime || null,
    unreadCountParent: room.unreadCountParent || 0,
    unreadCountTeacher: room.unreadCountTeacher || 0,
    // Frontend compatibility aliases
    unreadCount_parent: room.unreadCountParent || 0,
    unreadCount_teacher: room.unreadCountTeacher || 0,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt
  };
}

/**
 * Formats one monitoring roster row (a student plus all of their class incharges).
 * `teachers` lists every class incharge with that incharge's own thread (roomId is null
 * when no chat has been started yet); top-level fields describe the default thread.
 */
export function formatMonitorRosterRow(row) {
  const base = formatChatRoom(row);
  const entries = Array.isArray(row.entries) && row.entries.length > 0 ? row.entries : [row];
  const teachers = entries.map((e) => ({
    teacherId: e.teacherId,
    teacherName: e.teacher?.name || 'Teacher',
    roomId: e.hasThread === false ? null : e.id,
    hasThread: e.hasThread !== false,
    lastMessage: e.lastMessage || null,
    lastMessageTime: e.lastMessageTime || null
  }));
  const latest = [...teachers].sort(
    (a, b) => (b.lastMessageTime ? new Date(b.lastMessageTime).getTime() : 0) - (a.lastMessageTime ? new Date(a.lastMessageTime).getTime() : 0)
  )[0];
  return {
    ...base,
    teacherName: teachers.map((t) => t.teacherName).join(', '),
    teachers,
    hasThread: teachers.some((t) => t.hasThread),
    lastMessage: latest?.lastMessage || null,
    lastMessageTime: latest?.lastMessageTime || null
  };
}

/**
 * Formats a raw ChatMessage record into a clean DTO.
 *
 * @param {Object} msg - Prisma ChatMessage entity
 * @returns {Object|null}
 */
export function formatChatMessage(msg) {
  if (!msg) return null;
  if (msg.deletedAt) {
    return {
      id: msg.id,
      chatRoomId: msg.chatRoomId,
      senderId: msg.senderId,
      senderRole: msg.senderRole,
      deleted: true,
      isDeletedForEveryone: true,
      deletedAt: msg.deletedAt,
      createdAt: msg.createdAt
    };
  }
  return {
    id: msg.id,
    schoolId: msg.schoolId,
    chatRoomId: msg.chatRoomId,
    senderId: msg.senderId,
    senderRole: msg.senderRole,
    text: msg.text || null,
    mediaUrl: msg.mediaUrl || null,
    mediaType: msg.mediaType || null,
    editedAt: msg.editedAt || null,
    deleted: false,
    createdAt: msg.createdAt
  };
}

/**
 * Formats a raw BroadcastChannel record into a clean DTO.
 *
 * @param {Object} ch - Prisma BroadcastChannel entity
 * @returns {Object|null}
 */
export function formatBroadcastChannel(ch) {
  if (!ch) return null;
  return {
    id: ch.id,
    schoolId: ch.schoolId,
    name: ch.name,
    classId: ch.classId || null,
    className: ch.class?.name || null,
    createdBy: ch.createdBy,
    createdAt: ch.createdAt,
    updatedAt: ch.updatedAt
  };
}

/**
 * Formats a raw ChannelPost record into a clean DTO.
 *
 * @param {Object} post - Prisma ChannelPost entity
 * @param {{ readCount: number, totalRecipients: number }|null} [readStats=null] - Optional read-receipt counts (non-parents only)
 * @returns {Object|null}
 */
export function formatChannelPost(post, readStats = null) {
  if (!post) return null;
  const formatted = {
    id: post.id,
    schoolId: post.schoolId,
    channelId: post.channelId,
    senderId: post.senderId,
    senderName: post.senderName,
    text: post.text || null,
    mediaUrl: post.mediaUrl || null,
    mediaType: post.mediaType || null,
    createdAt: post.createdAt
  };
  if (readStats && typeof readStats.readCount === 'number' && typeof readStats.totalRecipients === 'number') {
    formatted.readCount = readStats.readCount;
    formatted.totalRecipients = readStats.totalRecipients;
  }
  return formatted;
}

// ============================================================
// ROLE & ACCESS HELPERS
// ============================================================

/**
 * Checks if the actor has an administrative role.
 */
export function isAdministrator(actor) {
  if (!actor) return false;

  if (actor.hasAdminPanelRole === true) return true;

  if (
    Array.isArray(actor.roleAssignments) &&
    actor.roleAssignments.some((a) => String(a?.schoolRole?.loginPanel || '').toLowerCase() === 'admin')
  ) {
    return true;
  }

  const role = (actor.systemRole || actor.role || '').toUpperCase();
  const roles = Array.isArray(actor.roles) ? actor.roles.map((r) => String(r).toUpperCase()) : [];

  const ADMIN_ROLES = new Set([
    SYSTEM_ROLES.SUPER_ADMIN,
    SYSTEM_ROLES.SCHOOL_ADMIN,
    SYSTEM_ROLES.PRINCIPAL,
    'SUPER_ADMIN',
    'SCHOOL_ADMIN',
    'TENANT_ADMIN',
    'ADMIN',
    'PRINCIPAL'
  ]);

  if (ADMIN_ROLES.has(role)) return true;
  if (roles.some((r) => ADMIN_ROLES.has(r))) return true;

  return false;
}

/**
 * Checks if the actor is a parent.
 */
export function isParent(actor) {
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return role === SYSTEM_ROLES.PARENT || role === 'PARENT';
}

/**
 * Checks if the actor is a teacher / faculty staff.
 */
export function isTeacher(actor) {
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  if (
    role === SYSTEM_ROLES.TEACHER ||
    role === 'TEACHER' ||
    role === SYSTEM_ROLES.STAFF ||
    role === 'STAFF' ||
    role === 'TENANT_USER'
  ) {
    return true;
  }
  return (
    Array.isArray(actor?.roleAssignments) &&
    actor.roleAssignments.some((a) => String(a?.schoolRole?.loginPanel || '').toLowerCase() === 'teacher')
  );
}

/**
 * Resolves teacher's StaffProfile and verifies active status.
 */
export async function resolveTeacherStaffProfile(schoolId, actor, tx = prisma) {
  const userId = actor.id || actor.userId;
  const profile = await chatsRepository.findStaffProfileByUserId(schoolId, userId, tx);

  if (!profile) {
    throw new ForbiddenError('Staff profile not found for authenticated teacher');
  }

  if (profile.user?.isActive === false || profile.status === 'Inactive') {
    throw new ForbiddenError('Teacher account is inactive or disabled');
  }

  return profile;
}

/**
 * Resolves parent's authorized student IDs.
 */
export async function resolveParentAuthorizedStudents(schoolId, actor, tx = prisma) {
  const userId = actor.id || actor.userId;
  const authorizedIds = await chatsRepository.findAuthorizedStudentIdsForParent(schoolId, userId, tx);
  return authorizedIds;
}

/**
 * Verifies room existence and participant authorization.
 * Returns { room, actorRole } where actorRole is 'admin' | 'teacher' | 'parent'.
 */
export async function verifyRoomAccess(schoolId, roomId, actor, tx = prisma) {
  const room = await chatsRepository.findChatRoomById(schoolId, roomId, tx);
  if (!room) {
    throw new NotFoundError('Chat Room');
  }

  if (isAdministrator(actor)) {
    return { room, actorRole: SENDER_ROLES.ADMIN };
  }

  if (isParent(actor)) {
    const authorizedStudentIds = await resolveParentAuthorizedStudents(schoolId, actor, tx);
    if (!authorizedStudentIds.includes(room.studentId)) {
      throw new NotFoundError('Chat Room');
    }
    return { room, actorRole: SENDER_ROLES.PARENT };
  }

  // Teacher authorization (section-aware)
  const teacherProfile = await resolveTeacherStaffProfile(schoolId, actor, tx);
  const isDirectTeacher = room.teacherId === teacherProfile.id;

  if (!isDirectTeacher) {
    const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    if (!isStudentInScope(scope, room.student)) {
      throw new ForbiddenError('You are not authorized to access this chat room');
    }
  }

  return { room, actorRole: SENDER_ROLES.TEACHER, teacherProfile };
}

// ============================================================
// DIRECT MESSAGING SERVICES
// ============================================================

/**
 * Resolves or creates a ChatRoom for (schoolId, studentId, teacherId).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} input - { studentId, teacherId }
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>} Formatted ChatRoom DTO
 */
export async function resolveRoom(schoolId, input, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const { studentId } = input;
  let teacherId = input.teacherId;

  // NOTE: no interactive transaction here. This is a few reads + one idempotent upsert; wrapping
  // it in $transaction held a connection while helpers queried on other connections, which
  // exhausted the pool and surfaced as "Transaction timed out or failed".
  const result = await (async (tx) => {
    // 1. Verify student exists in tenant
    const student = await chatsRepository.findStudentById(schoolId, studentId, tx);
    if (!student) {
      throw new NotFoundError('Student');
    }

    // 2. Authorize actor & resolve teacherId
    if (isAdministrator(actor)) {
      if (!teacherId) {
        // Fallback to the student's section class teacher
        teacherId = await resolveClassTeacherForStudent(schoolId, student, tx);
      }
      if (!teacherId) {
        throw new ValidationError('teacherId is required when resolving room as administrator');
      }
      const teacherStaff = await chatsRepository.findStaffProfileById(schoolId, teacherId, tx);
      if (!teacherStaff) {
        throw new NotFoundError('Teacher');
      }
    } else if (isParent(actor)) {
      const authorizedStudentIds = await resolveParentAuthorizedStudents(schoolId, actor, tx);
      if (!authorizedStudentIds.includes(studentId)) {
        throw new NotFoundError('Student');
      }

      if (!teacherId) {
        // Parent can reach any class teacher of the child's SECTION (defaults to primary if multiple)
        const classTeachers = typeof resolveClassTeachersForStudent === 'function'
          ? await resolveClassTeachersForStudent(schoolId, student, tx)
          : [];
        teacherId = classTeachers[0] || await resolveClassTeacherForStudent(schoolId, student, tx);
      }
      if (!teacherId) {
        throw new ValidationError('Teacher could not be resolved for student');
      }
      const teacherStaff = await chatsRepository.findStaffProfileById(schoolId, teacherId, tx);
      if (!teacherStaff) {
        throw new NotFoundError('Teacher');
      }
    } else {
      // Teacher calling
      const teacherProfile = await resolveTeacherStaffProfile(schoolId, actor, tx);
      teacherId = teacherProfile.id;

      const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
      const hasAnyScope = scope.sectionIds.size > 0 || scope.wholeClassIds.size > 0;
      if (hasAnyScope && !isStudentInScope(scope, student)) {
        throw new ForbiddenError('Teachers can only chat with parents of students in their assigned class/section');
      }
    }

    // 3. Upsert ChatRoom
    return chatsRepository.upsertChatRoom(schoolId, { studentId, teacherId }, tx);
  })(prisma);

  // Non-blocking audit log
  createAuditLog({
    schoolId,
    entityType: 'ChatRoom',
    entityId: result.id,
    actionPerformed: `RESOLVE_CHAT_ROOM: student=${result.studentId} teacher=${result.teacherId}`,
    userName: actor.name || actor.email || 'User',
    userRole: actor.systemRole || actor.role
  });

  return formatChatRoom(result);
}

/**
 * Lists ChatRooms for the authenticated user.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Query options
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ data: Array, pagination: Object }>}
 */
export async function listRooms(schoolId, query = {}, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const skip = (page - 1) * limit;

  const options = {
    status: query.status,
    skip,
    limit,
    sort: query.sort || 'lastMessageTime',
    order: query.order || 'desc'
  };

  let rooms = [];
  let total = 0;

  if (isAdministrator(actor)) {
    const adminOptions = { ...options, includeEmpty: true };
    [rooms, total] = await Promise.all([
      chatsRepository.findAdminRooms(schoolId, adminOptions),
      chatsRepository.countAdminRooms(schoolId, adminOptions)
    ]);
  } else if (isParent(actor)) {
    const studentIds = await resolveParentAuthorizedStudents(schoolId, actor);
    [rooms, total] = await Promise.all([
      chatsRepository.findParentRooms(schoolId, studentIds, options),
      chatsRepository.countParentRooms(schoolId, studentIds, options)
    ]);
  } else {
    // Teacher
    const teacherProfile = await resolveTeacherStaffProfile(schoolId, actor);
    [rooms, total] = await Promise.all([
      chatsRepository.findTeacherRooms(schoolId, teacherProfile.id, options),
      chatsRepository.countTeacherRooms(schoolId, teacherProfile.id, options)
    ]);
  }

  const totalPages = Math.ceil(total / limit) || 1;
  const adjustedRooms = isAdministrator(actor)
    ? rooms.map(formatChatRoom)
    : await applyHiddenRoomAdjustments(schoolId, rooms, actor);

  return {
    data: adjustedRooms,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/**
 * Retrieves a single ChatRoom by ID.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} roomId - ChatRoom UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function getRoomById(schoolId, roomId, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const { room } = await verifyRoomAccess(schoolId, roomId, actor);
  if (isAdministrator(actor)) {
    return formatChatRoom(room);
  }
  const [adjusted] = await applyHiddenRoomAdjustments(schoolId, [room], actor);
  return adjusted;
}

/**
 * Lists messages in a ChatRoom with pagination.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} roomId - ChatRoom UUID
 * @param {Object} query - Pagination options
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ data: Array, pagination: Object }>}
 */
export async function listMessages(schoolId, roomId, query = {}, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  await verifyRoomAccess(schoolId, roomId, actor);

  const isAdmin = isAdministrator(actor);
  const actorId = actor?.id || actor?.userId || null;
  const page = Math.max(1, Number(query.page) || 1);
  const defaultLimit = isAdmin ? 100 : 50;
  const limit = Math.min(100, Math.max(1, Number(query.limit) || defaultLimit));
  const skip = (page - 1) * limit;

  // Admin monitoring fetches newest messages first per page and reverses them into chronological order
  // unless the caller explicitly specifies sort order.
  const useLatestWindowAsc = isAdmin && !query.order;
  const fetchOrder = useLatestWindowAsc ? 'desc' : (query.order || 'asc');
  const hiddenFilter = !isAdmin && actorId ? { hiddenForUserId: actorId } : {};

  // Chat Monitor sends the selected academic year: keep to that year's messages.
  const monitorYear = isAdmin ? await resolveMonitorYear(schoolId, query.academicYearId) : null;
  const yearFilter = monitorYear ? { createdWithin: createdWithin(monitorYear.window) } : {};

  const options = {
    skip,
    limit,
    sort: query.sort || 'createdAt',
    order: fetchOrder,
    ...hiddenFilter,
    ...yearFilter
  };

  const [messages, total] = await Promise.all([
    chatsRepository.findMessagesByRoom(schoolId, roomId, options),
    chatsRepository.countMessagesByRoom(schoolId, roomId, { ...hiddenFilter, ...yearFilter })
  ]);

  const orderedMessages = useLatestWindowAsc ? [...messages].reverse() : messages;
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    data: orderedMessages.map(formatChatMessage),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/**
 * Sends a message in a ChatRoom.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} roomId - ChatRoom UUID
 * @param {Object} input - { text, mediaUrl, mediaType }
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>} Formatted ChatMessage DTO
 */
export async function sendMessage(schoolId, roomId, input, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const { actorRole } = await verifyRoomAccess(schoolId, roomId, actor);

  if (actorRole === SENDER_ROLES.ADMIN || isAdministrator(actor)) {
    throw new ForbiddenError('Administrators have read-only audit access and cannot send messages');
  }

  const senderId = actor.id || actor.userId;
  const senderRole = actorRole;

  let recipientRole = 'parent';
  if (actorRole === SENDER_ROLES.PARENT) {
    recipientRole = 'teacher';
  } else if (actorRole === SENDER_ROLES.TEACHER) {
    recipientRole = 'parent';
  }

  const now = new Date();
  const previewText = input.text || (input.mediaType ? `[${input.mediaType}]` : '[Attachment]');

  const createdMessage = await prisma.$transaction(async (tx) => {
    // 1. Create message
    const msg = await chatsRepository.createChatMessage(
      {
        schoolId,
        chatRoomId: roomId,
        senderId,
        senderRole,
        text: input.text || null,
        mediaUrl: input.mediaUrl || null,
        mediaType: input.mediaType || null,
        createdAt: now
      },
      tx
    );

    // 2. Update room lastMessage and atomically increment recipient unread count
    await chatsRepository.updateRoomAfterMessage(
      schoolId,
      roomId,
      {
        lastMessage: previewText,
        lastMessageTime: now,
        recipientRole
      },
      tx
    );

    return msg;
  }, { maxWait: 15000, timeout: 30000 }); // default 5s is too short on a remote DB

  // Non-blocking audit log
  createAuditLog({
    schoolId,
    entityType: 'ChatMessage',
    entityId: createdMessage.id,
    actionPerformed: `SEND_MESSAGE: room=${roomId} sender=${senderRole}`,
    userName: actor.name || actor.email || 'User',
    userRole: actor.systemRole || actor.role
  });

  return formatChatMessage(createdMessage);
}

/**
 * Edits a text ChatMessage (sender only, non-deleted, no media, within 15 minutes).
 */
export async function editMessage(schoolId, roomId, messageId, input = {}, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const { actorRole } = await verifyRoomAccess(schoolId, roomId, actor);

  if (actorRole === SENDER_ROLES.ADMIN || isAdministrator(actor)) {
    throw new ForbiddenError('Administrators have read-only audit access and cannot edit messages');
  }

  const message = await chatsRepository.findMessageByIdInRoom(schoolId, roomId, messageId);
  if (!message) {
    throw new NotFoundError('Chat Message');
  }

  const actorId = actor?.id || actor?.userId;
  if (!actorId || message.senderId !== actorId) {
    throw new ForbiddenError('Only the sender can edit this message');
  }

  if (message.deletedAt) {
    throw new ValidationError('Deleted messages cannot be edited');
  }

  if (message.mediaUrl || message.mediaType) {
    throw new ValidationError('Media messages cannot be edited');
  }

  const ageMs = Date.now() - new Date(message.createdAt).getTime();
  if (ageMs > MESSAGE_EDIT_WINDOW_MS) {
    throw new ValidationError('Messages can only be edited within 15 minutes of sending');
  }

  const nextText = typeof input.text === 'string' ? input.text.trim() : '';
  if (!nextText) {
    throw new ValidationError('Message text cannot be empty');
  }

  const now = new Date();
  const updated = await chatsRepository.updateChatMessageText(schoolId, messageId, {
    text: nextText,
    editedAt: now
  });

  if (typeof chatsRepository.findLatestMessageInRoom === 'function' && typeof chatsRepository.updateRoomPreview === 'function') {
    const latest = await chatsRepository.findLatestMessageInRoom(schoolId, roomId);
    if (latest && latest.id === messageId) {
      await chatsRepository.updateRoomPreview(schoolId, roomId, { lastMessage: nextText });
    }
  }

  createAuditLog({
    schoolId,
    entityType: 'ChatMessage',
    entityId: messageId,
    actionPerformed: `EDIT_MESSAGE: room=${roomId}`,
    userName: actor.name || actor.email || 'User',
    userRole: actor.systemRole || actor.role
  });

  return formatChatMessage(updated);
}

/**
 * Deletes a ChatMessage either for everyone (soft delete) or for the requesting participant only.
 */
export async function deleteMessage(schoolId, roomId, messageId, scope = 'me', actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  if (scope !== 'everyone' && scope !== 'me') {
    throw new ValidationError("Delete scope must be 'everyone' or 'me'");
  }

  const { actorRole } = await verifyRoomAccess(schoolId, roomId, actor);

  if (actorRole === SENDER_ROLES.ADMIN || isAdministrator(actor)) {
    throw new ForbiddenError('Administrators have read-only audit access and cannot delete messages');
  }

  const message = await chatsRepository.findMessageByIdInRoom(schoolId, roomId, messageId);
  if (!message) {
    throw new NotFoundError('Chat Message');
  }

  const actorId = actor?.id || actor?.userId;

  if (scope === 'everyone') {
    const canDeleteEveryone = Boolean(actorId && message.senderId === actorId) || isAdministrator(actor);
    if (!canDeleteEveryone) {
      throw new ForbiddenError('Only the sender or an administrator can delete this message for everyone');
    }

    const now = message.deletedAt || new Date();
    const updated = message.deletedAt
      ? message
      : await chatsRepository.softDeleteChatMessage(schoolId, messageId, now);

    if (typeof chatsRepository.findLatestMessageInRoom === 'function' && typeof chatsRepository.updateRoomPreview === 'function') {
      const latest = await chatsRepository.findLatestMessageInRoom(schoolId, roomId);
      if (latest && latest.id === messageId) {
        await chatsRepository.updateRoomPreview(schoolId, roomId, { lastMessage: DELETED_MESSAGE_PREVIEW });
      }
    }

    createAuditLog({
      schoolId,
      entityType: 'ChatMessage',
      entityId: messageId,
      actionPerformed: `DELETE_MESSAGE_FOR_EVERYONE: room=${roomId}`,
      userName: actor.name || actor.email || 'User',
      userRole: actor.systemRole || actor.role,
      modifiedFields: {
        deletedAt: { old: message.deletedAt || null, new: now }
      }
    });

    return {
      id: updated.id,
      chatRoomId: roomId,
      scope: 'everyone',
      deleted: true,
      deletedAt: updated.deletedAt
    };
  }

  if (!actorId) {
    throw new ForbiddenError('Authenticated user required');
  }

  await chatsRepository.hideMessageForUser(schoolId, messageId, actorId);

  return {
    id: messageId,
    chatRoomId: roomId,
    scope: 'me',
    hidden: true
  };
}

/**
 * Marks a ChatRoom as read for the authenticated actor.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} roomId - ChatRoom UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function markRoomRead(schoolId, roomId, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const { actorRole } = await verifyRoomAccess(schoolId, roomId, actor);

  let updatedRoom;
  if (actorRole === SENDER_ROLES.TEACHER) {
    updatedRoom = await chatsRepository.resetRoomUnreadCount(schoolId, roomId, 'teacher');
  } else if (actorRole === SENDER_ROLES.PARENT) {
    updatedRoom = await chatsRepository.resetRoomUnreadCount(schoolId, roomId, 'parent');
  } else {
    // Admin reading does not affect participant unread counters
    updatedRoom = await chatsRepository.findChatRoomById(schoolId, roomId);
  }

  return {
    success: true,
    roomId,
    unreadCountParent: updatedRoom?.unreadCountParent || 0,
    unreadCountTeacher: updatedRoom?.unreadCountTeacher || 0,
    unreadCount_parent: updatedRoom?.unreadCountParent || 0,
    unreadCount_teacher: updatedRoom?.unreadCountTeacher || 0
  };
}

/**
 * Gets the total unread chat messages count for the authenticated actor.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ count: number }>}
 */
export async function getUnreadCount(schoolId, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  if (isAdministrator(actor)) {
    return { count: 0 };
  }

  if (isParent(actor)) {
    const actorId = actor.id || actor.userId;
    const studentIds = await resolveParentAuthorizedStudents(schoolId, actor);
    const rawCount = await chatsRepository.getUnreadCountForParent(schoolId, studentIds);
    if (rawCount <= 0 || typeof chatsRepository.countHiddenUnreadForUser !== 'function') {
      return { count: rawCount };
    }
    const hiddenUnread = await chatsRepository.countHiddenUnreadForUser(schoolId, actorId, 'parent', { studentIds });
    return { count: Math.max(0, rawCount - hiddenUnread) };
  }

  if (isTeacher(actor)) {
    const actorId = actor.id || actor.userId;
    const teacherProfile = await resolveTeacherStaffProfile(schoolId, actor);
    const rawCount = await chatsRepository.getUnreadCountForTeacher(schoolId, teacherProfile.id);
    if (rawCount <= 0 || typeof chatsRepository.countHiddenUnreadForUser !== 'function') {
      return { count: rawCount };
    }
    const hiddenUnread = await chatsRepository.countHiddenUnreadForUser(schoolId, actorId, 'teacher', {
      teacherId: teacherProfile.id
    });
    return { count: Math.max(0, rawCount - hiddenUnread) };
  }

  return { count: 0 };
}

// ============================================================
// ADMIN MONITORING
// ============================================================

/**
 * Lists all chat threads for Admin monitoring with filters and search.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Filter & pagination options
 * @param {Object} actor - Authenticated admin context
 * @returns {Promise<{ data: Array, pagination: Object }>}
 */
export async function adminListThreads(schoolId, query = {}, actor) {
  if (!isAdministrator(actor)) {
    throw new ForbiddenError('Administrative privileges required');
  }

  const targetSchoolId = schoolId || query.schoolId || null;

  if (!targetSchoolId && !isAdministrator(actor)) {
    throw new TenantAccessError('Tenant context required');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const skip = (page - 1) * limit;

  const options = {
    schoolId: targetSchoolId,
    teacherId: query.teacherId,
    studentId: query.studentId,
    classId: query.classId,
    sectionId: query.sectionId,
    search: query.search,
    status: query.status,
    includeEmpty: query.includeEmpty === true || query.includeEmpty === 'true',
    skip,
    limit,
    sort: query.sort || 'lastMessageTime',
    order: query.order || 'desc'
  };

  // Selected academic year: only conversations inside that year's start and end dates.
  const monitorYear = await resolveMonitorYear(targetSchoolId, query.academicYearId);
  // Upcoming or past year: every student of that year. Returned in one page, because the
  // monitor screen does not page through threads.
  if (monitorYear && monitorYear.phase !== 'current') {
    const roster = await findYearMonitorRoster(targetSchoolId, monitorYear, options);
    return {
      data: roster.map(formatMonitorRosterRow),
      pagination: {
        page: 1,
        limit: roster.length,
        total: roster.length,
        totalPages: 1,
        hasNextPage: false,
        hasPrevPage: false
      }
    };
  }

  if (monitorYear) options.window = monitorYear.window;

  // Class / section filter: list every student of that class / section with the class
  // incharge (alphabetical), including students who have not started a chat yet.
  if (query.classId || query.sectionId) {
    let roster = await chatsRepository.findAdminMonitorRoster(targetSchoolId, options);
    if (options.window) {
      roster = await Promise.all(roster.map(async (row) => {
        const entries = await applyYearPreview(targetSchoolId, row.entries, options.window);
        const latest = [...entries].sort((x, y) => new Date(y.lastMessageTime || 0) - new Date(x.lastMessageTime || 0))[0];
        return { ...row, ...latest, entries };
      }));
    }
    const rosterTotal = roster.length;
    const pageItems = roster.slice(skip, skip + limit);
    return {
      data: pageItems.map(formatMonitorRosterRow),
      pagination: {
        page,
        limit,
        total: rosterTotal,
        totalPages: Math.ceil(rosterTotal / limit) || 1,
        hasNextPage: page * limit < rosterTotal,
        hasPrevPage: page > 1
      }
    };
  }

  const [rooms, total] = await Promise.all([
    chatsRepository.findAdminRooms(targetSchoolId, options),
    chatsRepository.countAdminRooms(targetSchoolId, options)
  ]);

  const totalPages = Math.ceil(total / limit) || 1;

  const shownRooms = options.window
    ? await applyYearPreview(targetSchoolId, rooms, options.window)
    : rooms;

  return {
    data: shownRooms.map((room) => ({ ...formatChatRoom(room), hasThread: true })),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

// ============================================================
// BROADCAST CHANNELS & POSTS
// ============================================================

/**
 * Lists BroadcastChannels accessible to the authenticated actor.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Filter & pagination options
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ data: Array, pagination: Object }>}
 */
export async function listChannels(schoolId, query = {}, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const skip = (page - 1) * limit;

  let filter = {};

  if (isAdministrator(actor)) {
    if (query.classId) {
      filter = { classId: query.classId };
    }
  } else if (isParent(actor)) {
    const studentIds = await resolveParentAuthorizedStudents(schoolId, actor);
    const students = await prisma.student.findMany({
      where: {
        schoolId,
        id: { in: studentIds }
      },
      select: { classId: true }
    });
    const classIds = students.map((s) => s.classId).filter(Boolean);

    filter = {
      OR: [
        { classId: null },
        { classId: { in: classIds } }
      ]
    };
  } else {
    // Teacher
    await resolveTeacherStaffProfile(schoolId, actor);
    const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    const teacherClassIds = Array.from(scope.classIds);

    filter = {
      OR: [
        { classId: null },
        { classId: { in: teacherClassIds } }
      ]
    };
  }

  const options = { skip, limit };
  const [channels, total] = await Promise.all([
    chatsRepository.findBroadcastChannels(schoolId, filter, options),
    chatsRepository.countBroadcastChannels(schoolId, filter)
  ]);

  const totalPages = Math.ceil(total / limit) || 1;

  return {
    data: channels.map(formatBroadcastChannel),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/**
 * Creates a new BroadcastChannel.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} input - { name, classId }
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>} Formatted BroadcastChannel DTO
 */
export async function createChannel(schoolId, input, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const userId = actor.id || actor.userId;

  if (isParent(actor)) {
    throw new ForbiddenError('Parents cannot create broadcast channels');
  }

  if (!isAdministrator(actor)) {
    // Teacher creating channel: must be for teacher's assigned/headed class
    if (!input.classId) {
      throw new ForbiddenError('Teachers cannot create school-wide broadcast channels');
    }
    await resolveTeacherStaffProfile(schoolId, actor);
    const scope = await getTeacherScope(schoolId, actor.id || actor.userId);

    if (!scope.classIds.has(input.classId)) {
      throw new ForbiddenError('You can only create channels for your assigned class');
    }
  }

  if (input.classId) {
    const classEntity = await prisma.class.findFirst({
      where: {
        id: input.classId,
        schoolId
      }
    });
    if (!classEntity) {
      throw new NotFoundError('Class');
    }
  }

  const channel = await chatsRepository.createBroadcastChannel({
    schoolId,
    name: input.name,
    classId: input.classId || null,
    createdBy: userId
  });

  createAuditLog({
    schoolId,
    entityType: 'BroadcastChannel',
    entityId: channel.id,
    actionPerformed: `CREATE_BROADCAST_CHANNEL: ${channel.name}`,
    userName: actor.name || actor.email || 'User',
    userRole: actor.systemRole || actor.role
  });

  return formatBroadcastChannel(channel);
}

/**
 * Deletes a BroadcastChannel (and cascades to its posts).
 * Administrators may delete any channel in their school; teachers may delete
 * class-scoped broadcast channels belonging to their assigned class(es).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ id: string, message: string }>}
 */
export async function deleteChannel(schoolId, channelId, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  if (isParent(actor)) {
    throw new ForbiddenError('Parents cannot delete broadcast channels');
  }

  const channel = await chatsRepository.findBroadcastChannelById(schoolId, channelId);
  if (!channel) {
    throw new NotFoundError('Broadcast Channel');
  }

  if (!isAdministrator(actor)) {
    await resolveTeacherStaffProfile(schoolId, actor);

    if (!channel.classId) {
      throw new ForbiddenError('Teachers cannot delete school-wide broadcast channels');
    }

    const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    if (!scope.classIds.has(channel.classId)) {
      throw new ForbiddenError('You can only delete broadcast channels for your assigned class');
    }
  }

  await chatsRepository.deleteBroadcastChannel(schoolId, channelId);

  createAuditLog({
    schoolId,
    entityType: 'BroadcastChannel',
    entityId: channelId,
    actionPerformed: `DELETE_BROADCAST_CHANNEL: ${channel.name}`,
    userName: actor.name || actor.email || 'User',
    userRole: actor.systemRole || actor.role
  });

  return {
    id: channelId,
    message: 'Broadcast channel deleted successfully'
  };
}

async function verifyChannelAccess(schoolId, channelId, actor) {
  const channel = await chatsRepository.findBroadcastChannelById(schoolId, channelId);
  if (!channel) {
    throw new NotFoundError('Broadcast Channel');
  }

  if (!isAdministrator(actor)) {
    if (channel.classId) {
      if (isParent(actor)) {
        const studentIds = await resolveParentAuthorizedStudents(schoolId, actor);
        const hasChildInClass = await prisma.student.findFirst({
          where: {
            schoolId,
            id: { in: studentIds },
            classId: channel.classId
          }
        });
        if (!hasChildInClass) {
          throw new NotFoundError('Broadcast Channel');
        }
      } else {
        // Teacher
        await resolveTeacherStaffProfile(schoolId, actor);
        const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
        if (!scope.classIds.has(channel.classId)) {
          throw new ForbiddenError('You do not have access to this broadcast channel');
        }
      }
    }
  }

  return channel;
}

/**
 * Lists posts in a BroadcastChannel.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} query - Pagination options
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ data: Array, pagination: Object }>}
 */
export async function listChannelPosts(schoolId, channelId, query = {}, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const channel = await verifyChannelAccess(schoolId, channelId, actor);

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 100));
  const skip = (page - 1) * limit;
  const useLatestWindowAsc = !query.order;
  const fetchOrder = useLatestWindowAsc ? 'desc' : query.order;

  const options = {
    skip,
    limit,
    sort: query.sort || 'createdAt',
    order: fetchOrder
  };

  const [posts, total] = await Promise.all([
    chatsRepository.findChannelPosts(schoolId, channelId, options),
    chatsRepository.countChannelPosts(schoolId, channelId)
  ]);

  const orderedPosts = useLatestWindowAsc ? [...posts].reverse() : posts;
  const totalPages = Math.ceil(total / limit) || 1;

  let data;
  if (!isParent(actor) && orderedPosts.length > 0 && typeof chatsRepository.findChannelAudienceUserIds === 'function') {
    const audienceUserIds = await chatsRepository.findChannelAudienceUserIds(schoolId, channel.classId || null);
    const totalRecipients = audienceUserIds.length;
    const countsByPost =
      typeof chatsRepository.countReadsByPost === 'function'
        ? await chatsRepository.countReadsByPost(
          schoolId,
          orderedPosts.map((p) => p.id),
          audienceUserIds
        )
        : new Map();
    data = orderedPosts.map((post) =>
      formatChannelPost(post, {
        readCount: countsByPost.get(post.id) || 0,
        totalRecipients
      })
    );
  } else {
    data = orderedPosts.map((post) => formatChannelPost(post));
  }

  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/**
 * Marks all unread posts in a BroadcastChannel as read for an authorized parent user.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} actor - Authenticated parent user context
 * @returns {Promise<{ marked: number }>}
 */
export async function markChannelRead(schoolId, channelId, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }
  if (!isParent(actor)) {
    throw new ForbiddenError('Only parents can mark broadcast channel posts as read');
  }

  await verifyChannelAccess(schoolId, channelId, actor);

  const userId = actor?.id || actor?.userId;
  const marked = await chatsRepository.markUnreadPostsRead(schoolId, channelId, userId);
  return { marked };
}

/**
 * Creates a post in a BroadcastChannel.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} input - { text, mediaUrl, mediaType }
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>} Formatted ChannelPost DTO
 */
export async function createChannelPost(schoolId, channelId, input, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const channel = await chatsRepository.findBroadcastChannelById(schoolId, channelId);
  if (!channel) {
    throw new NotFoundError('Broadcast Channel');
  }

  if (isParent(actor)) {
    throw new ForbiddenError('Parents cannot post to broadcast channels');
  }

  let senderName = actor.name || actor.email || 'Teacher';

  if (!isAdministrator(actor)) {
    const teacherProfile = await resolveTeacherStaffProfile(schoolId, actor);
    senderName = teacherProfile.name || senderName;

    if (channel.classId) {
      const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
      if (!scope.classIds.has(channel.classId)) {
        throw new ForbiddenError('You can only post to broadcast channels for your assigned class');
      }
    }
  }

  const userId = actor.id || actor.userId;

  const post = await chatsRepository.createChannelPost({
    schoolId,
    channelId,
    senderId: userId,
    senderName,
    text: input.text || null,
    mediaUrl: input.mediaUrl || null,
    mediaType: input.mediaType || null,
    createdAt: new Date()
  });

  createAuditLog({
    schoolId,
    entityType: 'ChannelPost',
    entityId: post.id,
    actionPerformed: `CREATE_CHANNEL_POST: channel=${channelId}`,
    userName: senderName,
    userRole: actor.systemRole || actor.role
  });

  let readStats = null;
  if (typeof chatsRepository.findChannelAudienceUserIds === 'function') {
    const audienceUserIds = await chatsRepository.findChannelAudienceUserIds(schoolId, channel.classId || null);
    readStats = { readCount: 0, totalRecipients: audienceUserIds.length };
  }

  return formatChannelPost(post, readStats);
}
