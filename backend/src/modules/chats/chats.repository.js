import { prisma } from '../../database/prisma.client.js';

/**
 * Chat Data Access Repository Layer
 *
 * Strict Architectural Invariants:
 * 1. schoolId is mandatory on every query and mutation to enforce tenant isolation.
 * 2. Cross-tenant reads and writes are strictly prevented.
 * 3. Supports transaction propagation via optional `tx` parameter.
 */

// ============================================================
// IDENTITY & PROFILE RESOLUTION
// ============================================================

/**
 * Finds a StaffProfile by User ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findStaffProfileByUserId(schoolId, userId, tx = prisma) {
  return tx.staffProfile.findFirst({
    where: {
      schoolId,
      userId
    },
    include: {
      user: {
        select: {
          id: true,
          isActive: true
        }
      },
      assignedClass: {
        select: {
          id: true,
          name: true
        }
      },
      headedClasses: {
        select: {
          id: true,
          name: true
        }
      }
    }
  });
}

/**
 * Finds a StaffProfile by ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} staffProfileId - StaffProfile UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findStaffProfileById(schoolId, staffProfileId, tx = prisma) {
  return tx.staffProfile.findFirst({
    where: {
      id: staffProfileId,
      schoolId
    },
    include: {
      user: {
        select: {
          id: true,
          isActive: true
        }
      },
      assignedClass: {
        select: {
          id: true,
          name: true
        }
      },
      headedClasses: {
        select: {
          id: true,
          name: true
        }
      }
    }
  });
}

/**
 * Finds a ParentProfile by User ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - Parent User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findParentProfileByUserId(schoolId, userId, tx = prisma) {
  return tx.parentProfile.findFirst({
    where: {
      schoolId,
      userId
    },
    include: {
      user: {
        select: {
          id: true,
          isActive: true
        }
      },
      children: {
        select: {
          studentId: true
        }
      }
    }
  });
}

/**
 * Derives authorized student IDs for an authenticated parent user within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - Parent User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<string>>}
 */
export async function findAuthorizedStudentIdsForParent(schoolId, userId, tx = prisma) {
  const profile = await findParentProfileByUserId(schoolId, userId, tx);
  if (!profile || profile.user?.isActive === false) {
    return [];
  }
  return profile.children.map((c) => c.studentId);
}

/**
 * Finds a Student by ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findStudentById(schoolId, studentId, tx = prisma) {
  return tx.student.findFirst({
    where: {
      id: studentId,
      schoolId
    },
    include: {
      class: {
        select: {
          id: true,
          name: true
        }
      },
      section: {
        select: {
          id: true,
          name: true
        }
      },
      parents: {
        include: {
          parent: {
            select: {
              id: true,
              userId: true,
              name: true,
              phone: true,
              email: true
            }
          }
        }
      }
    }
  });
}

// ============================================================
// CHAT ROOMS
// ============================================================

const ROOM_INCLUDE = {
  student: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      rollNumber: true,
      classId: true,
      sectionId: true,
      class: {
        select: {
          id: true,
          name: true
        }
      },
      section: {
        select: {
          id: true,
          name: true
        }
      },
      parents: {
        include: {
          parent: {
            select: {
              id: true,
              userId: true,
              name: true,
              phone: true,
              email: true
            }
          }
        }
      }
    }
  },
  teacher: {
    select: {
      id: true,
      userId: true,
      name: true,
      email: true,
      phone: true,
      designation: true,
      assignedClassId: true,
      assignedClass: {
        select: {
          id: true,
          name: true
        }
      }
    }
  }
};

/**
 * Retrieves a single ChatRoom by ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} roomId - ChatRoom UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findChatRoomById(schoolId, roomId, tx = prisma) {
  return tx.chatRoom.findFirst({
    where: {
      id: roomId,
      schoolId
    },
    include: ROOM_INCLUDE
  });
}

/**
 * Finds a ChatRoom by exact participant pair (schoolId, studentId, teacherId).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {string} teacherId - Teacher StaffProfile UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findChatRoomByParticipants(schoolId, studentId, teacherId, tx = prisma) {
  return tx.chatRoom.findUnique({
    where: {
      schoolId_studentId_teacherId: {
        schoolId,
        studentId,
        teacherId
      }
    },
    include: ROOM_INCLUDE
  });
}

/**
 * Upserts a ChatRoom for (schoolId, studentId, teacherId) idempotently.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - { studentId, teacherId }
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function upsertChatRoom(schoolId, { studentId, teacherId }, tx = prisma) {
  return tx.chatRoom.upsert({
    where: {
      schoolId_studentId_teacherId: {
        schoolId,
        studentId,
        teacherId
      }
    },
    create: {
      schoolId,
      studentId,
      teacherId,
      status: 'active',
      unreadCountParent: 0,
      unreadCountTeacher: 0
    },
    update: {},
    include: ROOM_INCLUDE
  });
}

/**
 * Finds all ChatRooms for a specific teacher.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} teacherId - StaffProfile UUID
 * @param {Object} options - Pagination and sorting options
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function findTeacherRooms(schoolId, teacherId, options = {}, tx = prisma) {
  const { status, skip = 0, limit = 50, sort = 'lastMessageTime', order = 'desc' } = options;
  const where = {
    schoolId,
    teacherId,
    ...(status ? { status } : {})
  };

  const orderBy = [];
  if (sort === 'lastMessageTime') {
    orderBy.push({ lastMessageTime: { sort: order, nulls: 'last' } });
  }
  orderBy.push({ createdAt: 'desc' });

  return tx.chatRoom.findMany({
    where,
    include: ROOM_INCLUDE,
    orderBy,
    skip,
    take: limit
  });
}

/**
 * Counts all ChatRooms for a specific teacher.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} teacherId - StaffProfile UUID
 * @param {Object} options
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function countTeacherRooms(schoolId, teacherId, options = {}, tx = prisma) {
  const { status } = options;
  return tx.chatRoom.count({
    where: {
      schoolId,
      teacherId,
      ...(status ? { status } : {})
    }
  });
}

/**
 * Finds all ChatRooms for a parent's authorized student IDs.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Array<string>} studentIds - Authorized Student UUIDs
 * @param {Object} options
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function findParentRooms(schoolId, studentIds, options = {}, tx = prisma) {
  if (!studentIds || studentIds.length === 0) return [];
  const { status, skip = 0, limit = 50, sort = 'lastMessageTime', order = 'desc' } = options;

  const where = {
    schoolId,
    studentId: { in: studentIds },
    ...(status ? { status } : {})
  };

  const orderBy = [];
  if (sort === 'lastMessageTime') {
    orderBy.push({ lastMessageTime: { sort: order, nulls: 'last' } });
  }
  orderBy.push({ createdAt: 'desc' });

  return tx.chatRoom.findMany({
    where,
    include: ROOM_INCLUDE,
    orderBy,
    skip,
    take: limit
  });
}

/**
 * Counts all ChatRooms for a parent's authorized student IDs.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Array<string>} studentIds
 * @param {Object} options
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function countParentRooms(schoolId, studentIds, options = {}, tx = prisma) {
  if (!studentIds || studentIds.length === 0) return 0;
  const { status } = options;
  return tx.chatRoom.count({
    where: {
      schoolId,
      studentId: { in: studentIds },
      ...(status ? { status } : {})
    }
  });
}

/**
 * Resolves the class incharge (class teacher) staff ids for a class / section filter.
 * Source of truth is the same as the Classes & Sections module:
 *   section_class_teachers links -> sections.class_teacher_id -> classes.class_teacher_id.
 *
 * @param {string|null} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {string} [sectionId] - Section UUID (omit for the whole class)
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<{ sectionId: string|null, teacherIds: string[] }>>}
 *          One entry per section (or one with sectionId null for students without a section).
 */
async function resolveClassInchargeScopes(schoolId, classId, sectionId, tx = prisma) {
  const schoolFilter = schoolId ? { schoolId } : {};
  const [cls, sections] = await Promise.all([
    tx.class.findFirst({
      where: { id: classId, ...schoolFilter },
      select: { id: true, classTeacherId: true }
    }),
    tx.section.findMany({
      where: { classId, ...schoolFilter, ...(sectionId ? { id: sectionId } : {}) },
      select: {
        id: true,
        classTeacherId: true,
        classTeachers: { select: { staffId: true } }
      }
    })
  ]);
  if (!cls) return [];

  const scopes = sections.map((sec) => {
    const ids = new Set((sec.classTeachers || []).map((ct) => ct.staffId).filter(Boolean));
    if (ids.size === 0 && sec.classTeacherId) ids.add(sec.classTeacherId);
    if (ids.size === 0 && cls.classTeacherId) ids.add(cls.classTeacherId);
    return { sectionId: sec.id, teacherIds: [...ids] };
  });

  // Students of this class that have no section are handled by the class-level teacher.
  if (!sectionId) {
    scopes.push({ sectionId: null, teacherIds: cls.classTeacherId ? [cls.classTeacherId] : [] });
  }
  return scopes;
}

/**
 * Builds the Prisma `where` for admin chat monitoring.
 * When a class / section filter is applied, only chats between the students of that
 * class / section and their class incharge are returned.
 */
async function buildAdminRoomsWhere(schoolId, options = {}, tx = prisma) {
  const { teacherId, studentId, classId, sectionId, search, status, includeEmpty = false } = options;
  const targetSchoolId = schoolId || options.schoolId || null;

  const and = [];

  if (!includeEmpty) {
    and.push({
      OR: [
        { lastMessageTime: { not: null } },
        { messages: { some: {} } }
      ]
    });
  }

  // Academic year of the Chat Monitor: the room must have a message inside that year.
  if (options.window) {
    and.push({ messages: { some: { createdAt: { gte: options.window.from, lt: options.window.to } } } });
  }

  if (classId) {
    const scopes = await resolveClassInchargeScopes(targetSchoolId, classId, sectionId, tx);
    const conditions = scopes
      .filter((sc) => sc.teacherIds.length > 0)
      .map((sc) => ({
        student: { classId, sectionId: sc.sectionId },
        teacherId: { in: sc.teacherIds }
      }));
    // No class incharge assigned -> nothing to monitor for this selection.
    and.push({ OR: conditions.length > 0 ? conditions : [{ id: { in: [] } }] });
  } else if (sectionId) {
    const sec = await tx.section.findFirst({
      where: { id: sectionId, ...(targetSchoolId ? { schoolId: targetSchoolId } : {}) },
      select: { classId: true }
    });
    if (!sec) {
      and.push({ id: { in: [] } });
    } else {
      const scopes = await resolveClassInchargeScopes(targetSchoolId, sec.classId, sectionId, tx);
      const conditions = scopes
        .filter((sc) => sc.teacherIds.length > 0)
        .map((sc) => ({
          student: { classId: sec.classId, sectionId: sc.sectionId },
          teacherId: { in: sc.teacherIds }
        }));
      and.push({ OR: conditions.length > 0 ? conditions : [{ id: { in: [] } }] });
    }
  }

  if (search) {
    and.push({
      OR: [
        { lastMessage: { contains: search, mode: 'insensitive' } },
        { student: { firstName: { contains: search, mode: 'insensitive' } } },
        { student: { lastName: { contains: search, mode: 'insensitive' } } },
        { teacher: { name: { contains: search, mode: 'insensitive' } } }
      ]
    });
  }

  return {
    ...(targetSchoolId ? { schoolId: targetSchoolId } : {}),
    ...(teacherId ? { teacherId } : {}),
    ...(studentId ? { studentId } : {}),
    ...(status ? { status } : {}),
    ...(and.length > 0 ? { AND: and } : {})
  };
}

/**
 * Builds the full monitoring roster for a class / section filter: every student of the
 * class / section paired with the class incharge. If the pair already has a ChatRoom the
 * real room is used, otherwise a read-only placeholder (id prefixed "pending:") is
 * returned so the admin still sees the student. Sorted alphabetically by student name.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options - { classId, sectionId, search, status, teacherId, studentId }
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>} room-like objects (room.hasThread tells real vs placeholder)
 */
export async function findAdminMonitorRoster(schoolId, options = {}, tx = prisma) {
  const { classId, sectionId, search, status, teacherId, studentId } = options;
  const targetSchoolId = schoolId || options.schoolId || null;
  const schoolFilter = targetSchoolId ? { schoolId: targetSchoolId } : {};

  let effectiveClassId = classId;
  if (!effectiveClassId && sectionId) {
    const sec = await tx.section.findFirst({ where: { id: sectionId, ...schoolFilter }, select: { classId: true } });
    effectiveClassId = sec?.classId;
  }
  if (!effectiveClassId) return [];

  const scopes = (await resolveClassInchargeScopes(targetSchoolId, effectiveClassId, sectionId, tx))
    .filter((sc) => sc.teacherIds.length > 0);
  if (scopes.length === 0) return [];

  const teacherIds = [...new Set(scopes.flatMap((sc) => sc.teacherIds))];

  const [students, teachers] = await Promise.all([
    tx.student.findMany({
      where: {
        ...schoolFilter,
        ...(studentId ? { id: studentId } : {}),
        OR: scopes.map((sc) => ({ classId: effectiveClassId, sectionId: sc.sectionId }))
      },
      select: ROOM_INCLUDE.student.select
    }),
    tx.staffProfile.findMany({
      where: { ...schoolFilter, id: { in: teacherIds } },
      select: ROOM_INCLUDE.teacher.select
    })
  ]);

  const teacherById = new Map(teachers.map((t) => [t.id, t]));
  const studentById = new Map(students.map((st) => [st.id, st]));
  // Rooms only need their own columns here: student / teacher details are already loaded.
  const rawRooms = students.length === 0 ? [] : await tx.chatRoom.findMany({
    where: {
      ...schoolFilter,
      studentId: { in: students.map((st) => st.id) },
      teacherId: { in: teacherIds },
      ...(status ? { status } : {}),
      ...(options.window
        ? { messages: { some: { createdAt: { gte: options.window.from, lt: options.window.to } } } }
        : {})
    }
  });
  const roomByPair = new Map(rawRooms.map((r) => [`${r.studentId}|${r.teacherId}`, r]));
  const scopeBySection = new Map(scopes.map((sc) => [sc.sectionId, sc]));

  const time = (e) => (e.lastMessageTime ? new Date(e.lastMessageTime).getTime() : 0);
  const byTeacherName = (a, b) => (a.teacher.name || '').localeCompare(b.teacher.name || '', undefined, { sensitivity: 'base' });

  // One row per student; every class incharge of that student's section is attached.
  let rows = [];
  for (const student of students) {
    const scope = scopeBySection.get(student.sectionId || null);
    if (!scope) continue;
    const entries = [];
    for (const tId of scope.teacherIds) {
      if (teacherId && tId !== teacherId) continue;
      const teacher = teacherById.get(tId);
      if (!teacher) continue;
      const existing = roomByPair.get(`${student.id}|${tId}`);
      if (existing) {
        entries.push({ ...existing, student: studentById.get(student.id), teacher, hasThread: true });
      } else if (!status || status === 'active') {
        entries.push({
          id: `pending:${student.id}:${tId}`,
          schoolId: targetSchoolId,
          studentId: student.id,
          teacherId: tId,
          status: 'active',
          lastMessage: null,
          lastMessageTime: null,
          unreadCountParent: 0,
          unreadCountTeacher: 0,
          createdAt: null,
          updatedAt: null,
          student,
          teacher,
          hasThread: false
        });
      }
    }
    if (entries.length === 0) continue;
    entries.sort(byTeacherName);
    // Default thread = the incharge with the most recent chat, else the first one.
    const primary = [...entries].sort((a, b) => time(b) - time(a))[0];
    rows.push({ ...primary, entries });
  }

  if (search) {
    const q = String(search).trim().toLowerCase();
    rows = rows.filter((row) =>
      `${row.student.firstName} ${row.student.lastName || ''}`.toLowerCase().includes(q) ||
      row.entries.some((e) => (e.teacher.name || '').toLowerCase().includes(q) || (e.lastMessage || '').toLowerCase().includes(q))
    );
  }

  const nameOf = (r) => `${r.student.firstName || ''} ${r.student.lastName || ''}`.trim();
  rows.sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' }));
  return rows;
}

/**
 * Finds all ChatRooms for admin monitoring within tenant context.
 * With a class / section filter only the class incharge's chats with that
 * class / section's students are returned.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function findAdminRooms(schoolId, options = {}, tx = prisma) {
  const { skip = 0, limit = 50, sort = 'lastMessageTime', order = 'desc' } = options;
  const where = await buildAdminRoomsWhere(schoolId, options, tx);

  const orderBy = [];
  if (sort === 'lastMessageTime') {
    orderBy.push({ lastMessageTime: { sort: order, nulls: 'last' } });
  }
  orderBy.push({ createdAt: 'desc' });

  return tx.chatRoom.findMany({
    where,
    include: ROOM_INCLUDE,
    orderBy,
    skip,
    take: limit
  });
}

/**
 * Counts all ChatRooms for admin monitoring (same filters as findAdminRooms).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function countAdminRooms(schoolId, options = {}, tx = prisma) {
  const where = await buildAdminRoomsWhere(schoolId, options, tx);
  return tx.chatRoom.count({ where });
}

// ============================================================
// CHAT MESSAGES
// ============================================================

/**
 * Creates a new ChatMessage record.
 *
 * @param {Object} messageData
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function createChatMessage(messageData, tx = prisma) {
  return tx.chatMessage.create({
    data: {
      schoolId: messageData.schoolId,
      chatRoomId: messageData.chatRoomId,
      senderId: messageData.senderId,
      senderRole: messageData.senderRole,
      text: messageData.text || null,
      mediaUrl: messageData.mediaUrl || null,
      mediaType: messageData.mediaType || null,
      createdAt: messageData.createdAt || new Date()
    }
  });
}

/**
 * Finds messages for a ChatRoom ordered chronologically with pagination.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} chatRoomId - ChatRoom UUID
 * @param {Object} options
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function findMessagesByRoom(schoolId, chatRoomId, options = {}, tx = prisma) {
  const { skip = 0, limit = 50, sort = 'createdAt', order = 'asc', hiddenForUserId = null, createdWithin = {} } = options;

  return tx.chatMessage.findMany({
    where: {
      schoolId,
      chatRoomId,
      ...createdWithin,
      ...(hiddenForUserId ? { hiddenBy: { none: { userId: hiddenForUserId } } } : {})
    },
    orderBy: [
      { [sort]: order },
      { id: order }
    ],
    skip,
    take: limit
  });
}

/**
 * Counts total messages in a ChatRoom.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} chatRoomId - ChatRoom UUID
 * @param {Object} [options={}]
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function countMessagesByRoom(schoolId, chatRoomId, options = {}, tx = prisma) {
  const hiddenForUserId = typeof options === 'object' && options ? options.hiddenForUserId : null;
  const client = options && typeof options === 'object' && '$queryRaw' in options ? options : tx;
  return client.chatMessage.count({
    where: {
      schoolId,
      chatRoomId,
      ...(options?.createdWithin || {}),
      ...(hiddenForUserId ? { hiddenBy: { none: { userId: hiddenForUserId } } } : {})
    }
  });
}

/**
 * Finds a single ChatMessage within a room and tenant.
 */
export async function findMessageByIdInRoom(schoolId, chatRoomId, messageId, tx = prisma) {
  return tx.chatMessage.findFirst({
    where: {
      id: messageId,
      schoolId,
      chatRoomId
    }
  });
}

/**
 * Updates text and editedAt on a ChatMessage within a tenant.
 */
export async function updateChatMessageText(schoolId, messageId, { text, editedAt }, tx = prisma) {
  return tx.chatMessage.update({
    where: {
      schoolId_id: {
        schoolId,
        id: messageId
      }
    },
    data: {
      text,
      editedAt
    }
  });
}

/**
 * Soft-deletes a ChatMessage (preserves row, clears text & media, sets deletedAt).
 */
export async function softDeleteChatMessage(schoolId, messageId, deletedAt, tx = prisma) {
  return tx.chatMessage.update({
    where: {
      schoolId_id: {
        schoolId,
        id: messageId
      }
    },
    data: {
      deletedAt,
      text: null,
      mediaUrl: null,
      mediaType: null
    }
  });
}

/**
 * Hides a ChatMessage for a specific user (idempotent).
 */
export async function hideMessageForUser(schoolId, messageId, userId, tx = prisma) {
  return tx.chatMessageHidden.upsert({
    where: {
      messageId_userId: {
        messageId,
        userId
      }
    },
    create: {
      schoolId,
      messageId,
      userId
    },
    update: {}
  });
}

/**
 * Updates ChatRoom lastMessage preview metadata without altering unread counters.
 */
export async function updateRoomPreview(schoolId, chatRoomId, { lastMessage, lastMessageTime }, tx = prisma) {
  return tx.chatRoom.update({
    where: {
      schoolId_id: {
        schoolId,
        id: chatRoomId
      }
    },
    data: {
      lastMessage,
      ...(lastMessageTime !== undefined ? { lastMessageTime } : {})
    },
    include: ROOM_INCLUDE
  });
}

/**
 * Finds the latest message in a room (optionally excluding messages hidden for userId).
 */
export async function findLatestMessageInRoom(schoolId, chatRoomId, hiddenForUserId = null, tx = prisma) {
  return tx.chatMessage.findFirst({
    where: {
      schoolId,
      chatRoomId,
      ...(hiddenForUserId ? { hiddenBy: { none: { userId: hiddenForUserId } } } : {})
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
  });
}

/**
 * Returns per-room hidden-message adjustments (latest visible message + hidden message IDs)
 * for a set of rooms and a requesting user.
 */
export async function findHiddenAdjustmentsForUserRooms(schoolId, roomIds = [], userId, tx = prisma) {
  const result = {
    hiddenMsgIdsByRoom: new Map(),
    latestVisibleByRoom: new Map(),
    incomingMessagesByRoom: new Map()
  };

  if (!schoolId || !userId || !Array.isArray(roomIds) || roomIds.length === 0 || !tx.chatMessageHidden?.findMany) {
    return result;
  }

  const hiddenRows = await tx.chatMessageHidden.findMany({
    where: {
      schoolId,
      userId,
      message: {
        schoolId,
        chatRoomId: { in: roomIds }
      }
    },
    select: {
      messageId: true,
      message: {
        select: {
          chatRoomId: true
        }
      }
    }
  });

  if (hiddenRows.length === 0) {
    return result;
  }

  const affectedRoomIds = new Set();
  for (const row of hiddenRows) {
    const rId = row.message?.chatRoomId;
    if (!rId) continue;
    affectedRoomIds.add(rId);
    if (!result.hiddenMsgIdsByRoom.has(rId)) {
      result.hiddenMsgIdsByRoom.set(rId, new Set());
    }
    result.hiddenMsgIdsByRoom.get(rId).add(row.messageId);
  }

  const affectedList = Array.from(affectedRoomIds);
  if (affectedList.length === 0) {
    return result;
  }

  const [latestVisibleList, incomingMsgs] = await Promise.all([
    tx.chatMessage.findMany({
      where: {
        schoolId,
        chatRoomId: { in: affectedList },
        hiddenBy: { none: { userId } }
      },
      distinct: ['chatRoomId'],
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        chatRoomId: true,
        text: true,
        mediaType: true,
        deletedAt: true,
        createdAt: true
      }
    }),
    tx.chatMessage.findMany({
      where: {
        schoolId,
        chatRoomId: { in: affectedList },
        senderId: { not: userId }
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        chatRoomId: true
      }
    })
  ]);

  for (const m of latestVisibleList) {
    result.latestVisibleByRoom.set(m.chatRoomId, m);
  }

  for (const m of incomingMsgs) {
    if (!result.incomingMessagesByRoom.has(m.chatRoomId)) {
      result.incomingMessagesByRoom.set(m.chatRoomId, []);
    }
    result.incomingMessagesByRoom.get(m.chatRoomId).push(m.id);
  }

  return result;
}

/**
 * Updates ChatRoom last message metadata and atomically increments recipient unread count.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} chatRoomId - ChatRoom UUID
 * @param {Object} updateData
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function updateRoomAfterMessage(schoolId, chatRoomId, updateData, tx = prisma) {
  const { lastMessage, lastMessageTime = new Date(), recipientRole } = updateData;

  const data = {
    lastMessage,
    lastMessageTime
  };

  if (recipientRole === 'parent') {
    data.unreadCountParent = { increment: 1 };
  } else if (recipientRole === 'teacher') {
    data.unreadCountTeacher = { increment: 1 };
  }

  return tx.chatRoom.update({
    where: {
      schoolId_id: {
        schoolId,
        id: chatRoomId
      }
    },
    data,
    include: ROOM_INCLUDE
  });
}

/**
 * Resets a participant's unread counter to 0.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} chatRoomId - ChatRoom UUID
 * @param {string} participantRole - 'teacher' | 'parent'
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function resetRoomUnreadCount(schoolId, chatRoomId, participantRole, tx = prisma) {
  const data = {};
  if (participantRole === 'teacher') {
    data.unreadCountTeacher = 0;
  } else if (participantRole === 'parent') {
    data.unreadCountParent = 0;
  }

  return tx.chatRoom.update({
    where: {
      schoolId_id: {
        schoolId,
        id: chatRoomId
      }
    },
    data,
    include: ROOM_INCLUDE
  });
}

/**
 * Sums all unread messages for a teacher across all rooms.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} teacherId - StaffProfile UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function getUnreadCountForTeacher(schoolId, teacherId, tx = prisma) {
  const aggregate = await tx.chatRoom.aggregate({
    where: {
      schoolId,
      teacherId
    },
    _sum: {
      unreadCountTeacher: true
    }
  });
  return aggregate._sum.unreadCountTeacher || 0;
}

/**
 * Sums all unread messages for a parent across all authorized student rooms.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Array<string>} studentIds - Authorized Student UUIDs
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function getUnreadCountForParent(schoolId, studentIds, tx = prisma) {
  if (!studentIds || studentIds.length === 0) return 0;
  const aggregate = await tx.chatRoom.aggregate({
    where: {
      schoolId,
      studentId: { in: studentIds }
    },
    _sum: {
      unreadCountParent: true
    }
  });
  return aggregate._sum.unreadCountParent || 0;
}

/**
 * Counts how many currently-unread incoming messages in the user's rooms are hidden for `userId`.
 */
export async function countHiddenUnreadForUser(schoolId, userId, role, { studentIds = [], teacherId = null } = {}, tx = prisma) {
  if (!schoolId || !userId || !tx.chatMessageHidden?.findMany) return 0;

  const isParentRole = role === 'parent';
  const roomWhere = isParentRole
    ? { schoolId, studentId: { in: studentIds }, unreadCountParent: { gt: 0 } }
    : { schoolId, teacherId, unreadCountTeacher: { gt: 0 } };

  if (isParentRole && studentIds.length === 0) return 0;
  if (!isParentRole && !teacherId) return 0;

  const rooms = await tx.chatRoom.findMany({
    where: roomWhere,
    select: {
      id: true,
      unreadCountParent: true,
      unreadCountTeacher: true
    }
  });
  if (rooms.length === 0) return 0;

  const roomIds = rooms.map((r) => r.id);
  const adjustments = await findHiddenAdjustmentsForUserRooms(schoolId, roomIds, userId, tx);
  if (adjustments.hiddenMsgIdsByRoom.size === 0) return 0;

  let hiddenUnreadTotal = 0;
  for (const r of rooms) {
    const stored = isParentRole ? (r.unreadCountParent || 0) : (r.unreadCountTeacher || 0);
    if (stored <= 0) continue;
    const hiddenSet = adjustments.hiddenMsgIdsByRoom.get(r.id);
    if (!hiddenSet) continue;
    const incoming = adjustments.incomingMessagesByRoom.get(r.id) || [];
    const hiddenInWindow = incoming.slice(0, stored).filter((id) => hiddenSet.has(id)).length;
    hiddenUnreadTotal += hiddenInWindow;
  }

  return hiddenUnreadTotal;
}

// ============================================================
// BROADCAST CHANNELS & POSTS
// ============================================================

/**
 * Finds BroadcastChannels matching filter within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} filter - Query criteria (e.g. classId in list or null)
 * @param {Object} options - Pagination options
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function findBroadcastChannels(schoolId, filter = {}, options = {}, tx = prisma) {
  const { skip = 0, limit = 50 } = options;

  const where = {
    schoolId,
    ...filter
  };

  return tx.broadcastChannel.findMany({
    where,
    include: {
      class: {
        select: {
          id: true,
          name: true
        }
      }
    },
    orderBy: {
      createdAt: 'desc'
    },
    skip,
    take: limit
  });
}

/**
 * Counts BroadcastChannels matching filter.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} filter
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function countBroadcastChannels(schoolId, filter = {}, tx = prisma) {
  return tx.broadcastChannel.count({
    where: {
      schoolId,
      ...filter
    }
  });
}

/**
 * Finds a BroadcastChannel by ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findBroadcastChannelById(schoolId, channelId, tx = prisma) {
  return tx.broadcastChannel.findFirst({
    where: {
      id: channelId,
      schoolId
    },
    include: {
      class: {
        select: {
          id: true,
          name: true
        }
      }
    }
  });
}

/**
 * Creates a new BroadcastChannel record.
 *
 * @param {Object} channelData
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function createBroadcastChannel(channelData, tx = prisma) {
  return tx.broadcastChannel.create({
    data: {
      schoolId: channelData.schoolId,
      name: channelData.name,
      classId: channelData.classId || null,
      createdBy: channelData.createdBy
    },
    include: {
      class: {
        select: {
          id: true,
          name: true
        }
      }
    }
  });
}

/**
 * Deletes a BroadcastChannel record (cascades to ChannelPost records).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function deleteBroadcastChannel(schoolId, channelId, tx = prisma) {
  return tx.broadcastChannel.delete({
    where: {
      schoolId_id: {
        schoolId,
        id: channelId
      }
    }
  });
}

/**
 * Finds ChannelPosts for a BroadcastChannel ordered chronologically with pagination.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} options
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function findChannelPosts(schoolId, channelId, options = {}, tx = prisma) {
  const { skip = 0, limit = 50, sort = 'createdAt', order = 'asc' } = options;

  return tx.channelPost.findMany({
    where: {
      schoolId,
      channelId
    },
    orderBy: [
      { [sort]: order },
      { id: order }
    ],
    skip,
    take: limit
  });
}

/**
 * Counts ChannelPosts for a BroadcastChannel.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function countChannelPosts(schoolId, channelId, tx = prisma) {
  return tx.channelPost.count({
    where: {
      schoolId,
      channelId
    }
  });
}

/**
 * Creates a new ChannelPost record.
 *
 * @param {Object} postData
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function createChannelPost(postData, tx = prisma) {
  return tx.channelPost.create({
    data: {
      schoolId: postData.schoolId,
      channelId: postData.channelId,
      senderId: postData.senderId,
      senderName: postData.senderName,
      text: postData.text || null,
      mediaUrl: postData.mediaUrl || null,
      mediaType: postData.mediaType || null,
      createdAt: postData.createdAt || new Date()
    }
  });
}

/**
 * Finds distinct active parent userIds in a broadcast channel's audience within tenant context.
 * - classId set: active parents linked to any student in that class.
 * - classId null (school-wide): active parents linked to at least one student in the school.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string|null} [classId=null] - Optional Class UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<string>>} Distinct parent userIds
 */
export async function findChannelAudienceUserIds(schoolId, classId = null, tx = prisma) {
  const links = await tx.parentStudentLink.findMany({
    where: {
      schoolId,
      parent: {
        user: {
          isActive: true
        }
      },
      ...(classId ? { student: { classId } } : {})
    },
    select: {
      parent: {
        select: {
          userId: true
        }
      }
    }
  });

  const userIds = new Set();
  for (const link of links) {
    const uid = link?.parent?.userId;
    if (uid) {
      userIds.add(uid);
    }
  }
  return Array.from(userIds);
}

function isMissingChannelPostReadsTable(err) {
  return err?.code === 'P2021' || /channel_post_reads/i.test(err?.message || '');
}

/**
 * Counts distinct audience parent reads per ChannelPost ID.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Array<string>} postIds - ChannelPost UUIDs
 * @param {Array<string>} audienceUserIds - Distinct active parent userIds in channel audience
 * @param {Object} [tx=prisma]
 * @returns {Promise<Map<string, number>>} Map of postId -> read count
 */
export async function countReadsByPost(schoolId, postIds = [], audienceUserIds = [], tx = prisma) {
  const counts = new Map();
  if (!Array.isArray(postIds) || postIds.length === 0) return counts;
  if (!Array.isArray(audienceUserIds) || audienceUserIds.length === 0) return counts;
  if (!tx.channelPostRead?.findMany) return counts;

  let reads;
  try {
    reads = await tx.channelPostRead.findMany({
      where: {
        schoolId,
        postId: { in: postIds },
        readerUserId: { in: audienceUserIds }
      },
      select: {
        postId: true,
        readerUserId: true
      }
    });
  } catch (err) {
    if (isMissingChannelPostReadsTable(err)) return counts;
    throw err;
  }

  const seenByPost = new Map();
  for (const read of reads) {
    if (!read?.postId || !read?.readerUserId) continue;
    if (!seenByPost.has(read.postId)) {
      seenByPost.set(read.postId, new Set());
    }
    seenByPost.get(read.postId).add(read.readerUserId);
  }
  for (const [pid, readers] of seenByPost.entries()) {
    counts.set(pid, readers.size);
  }
  return counts;
}

/**
 * Marks all unread ChannelPosts in a channel as read for the calling parent user.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} channelId - BroadcastChannel UUID
 * @param {string} userId - Reader User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>} Number of newly marked posts
 */
export async function markUnreadPostsRead(schoolId, channelId, userId, tx = prisma) {
  if (!schoolId || !channelId || !userId || !tx.channelPostRead?.createMany) {
    return 0;
  }

  try {
    const unreadPosts = await tx.channelPost.findMany({
      where: {
        schoolId,
        channelId,
        reads: {
          none: {
            readerUserId: userId
          }
        }
      },
      select: {
        id: true
      }
    });

    if (unreadPosts.length === 0) {
      return 0;
    }

    const res = await tx.channelPostRead.createMany({
      data: unreadPosts.map((p) => ({
        schoolId,
        postId: p.id,
        readerUserId: userId
      })),
      skipDuplicates: true
    });

    return res?.count ?? unreadPosts.length;
  } catch (err) {
    if (isMissingChannelPostReadsTable(err)) return 0;
    throw err;
  }
}
