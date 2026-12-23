import { prisma } from '../../database/prisma.client.js';
import { logger } from '../../utils/logger.js';
import { resolveClassTeachersForStudent } from '../classes/teacher-scope.js';
import { liveTimetableWhere } from '../timetables/timetable-year.helper.js';

/**
 * Bulk-creates per-user Notification rows non-blockingly.
 * - Strictly tenant-scoped (schoolId)
 * - De-duplicates recipient userIds
 * - Never notifies the actor who triggered the event
 * - Never throws or fails the main operation
 *
 * @param {Object} params
 * @param {string} params.schoolId
 * @param {Array<string>} params.userIds
 * @param {string|null} [params.actorUserId=null]
 * @param {string} params.type
 * @param {string} params.message
 * @param {string|null} [params.classId=null]
 * @param {string|null} [params.date=null]
 * @returns {Promise<{ count: number }>}
 */
export async function notifyUsers({
  schoolId,
  userIds = [],
  actorUserId = null,
  type,
  message,
  classId = null,
  date = null
}) {
  if (!schoolId || !type || !message || !Array.isArray(userIds) || userIds.length === 0) {
    return { count: 0 };
  }

  const excludedActor = actorUserId ? String(actorUserId) : null;
  const uniqueUserIds = Array.from(
    new Set(
      userIds
        .filter((id) => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim())
        .filter((id) => !excludedActor || id !== excludedActor)
    )
  );

  if (uniqueUserIds.length === 0) {
    return { count: 0 };
  }

  try {
    const result = await prisma.notification.createMany({
      data: uniqueUserIds.map((userId) => ({
        schoolId,
        userId,
        classId: classId || null,
        type,
        message,
        date: date || null,
        read: false
      }))
    });
    return { count: result?.count ?? uniqueUserIds.length };
  } catch (err) {
    logger.warn({
      msg: '[NOTIFICATIONS] Non-blocking notifyUsers failed',
      schoolId,
      type,
      recipientCount: uniqueUserIds.length,
      error: err?.message
    });
    return { count: 0 };
  }
}

/**
 * Resolves active parent userIds linked to one student within a school.
 *
 * @param {string} schoolId
 * @param {string} studentId
 * @returns {Promise<Array<string>>}
 */
export async function parentUserIdsForStudent(schoolId, studentId) {
  if (!schoolId || !studentId || !prisma.parentStudentLink?.findMany) {
    return [];
  }

  try {
    const links = await prisma.parentStudentLink.findMany({
      where: { schoolId, studentId },
      select: {
        parent: {
          select: {
            userId: true,
            user: { select: { isActive: true } }
          }
        }
      }
    });

    const ids = new Set();
    for (const link of links) {
      const uid = link?.parent?.userId;
      if (uid && link.parent.user?.isActive !== false) {
        ids.add(uid);
      }
    }
    return Array.from(ids);
  } catch (err) {
    logger.warn({
      msg: '[NOTIFICATIONS] Failed to resolve parent userIds for student',
      schoolId,
      studentId,
      error: err?.message
    });
    return [];
  }
}

/**
 * Batch-resolves active parent userIds linked to multiple students within a school.
 *
 * @param {string} schoolId
 * @param {Array<string>} studentIds
 * @returns {Promise<{ byStudent: Map<string, Array<string>>, allUserIds: Array<string> }>}
 */
export async function parentUserIdsForStudents(schoolId, studentIds = []) {
  const byStudent = new Map();
  const uniqueStudents = Array.from(new Set((studentIds || []).filter(Boolean)));

  if (!schoolId || uniqueStudents.length === 0 || !prisma.parentStudentLink?.findMany) {
    return { byStudent, allUserIds: [] };
  }

  try {
    const links = await prisma.parentStudentLink.findMany({
      where: {
        schoolId,
        studentId: { in: uniqueStudents }
      },
      select: {
        studentId: true,
        parent: {
          select: {
            userId: true,
            user: { select: { isActive: true } }
          }
        }
      }
    });

    const allSet = new Set();
    for (const link of links) {
      const uid = link?.parent?.userId;
      if (!uid || link.parent.user?.isActive === false) continue;
      allSet.add(uid);
      if (!byStudent.has(link.studentId)) {
        byStudent.set(link.studentId, []);
      }
      const list = byStudent.get(link.studentId);
      if (!list.includes(uid)) {
        list.push(uid);
      }
    }
    return { byStudent, allUserIds: Array.from(allSet) };
  } catch (err) {
    logger.warn({
      msg: '[NOTIFICATIONS] Failed to batch resolve parent userIds',
      schoolId,
      studentCount: uniqueStudents.length,
      error: err?.message
    });
    return { byStudent, allUserIds: [] };
  }
}

/**
 * Resolves active userIds for ALL class teachers of a section (via SectionClassTeacher join table + legacy fallback).
 *
 * @param {string} schoolId
 * @param {string|null} [sectionId=null]
 * @param {string|null} [classId=null]
 * @returns {Promise<Array<string>>}
 */
export async function classTeacherUserIdsForSection(schoolId, sectionId = null, classId = null) {
  if (!schoolId || (!sectionId && !classId)) {
    return [];
  }

  try {
    const staffIds = await resolveClassTeachersForStudent(schoolId, { sectionId, classId });
    if (!Array.isArray(staffIds) || staffIds.length === 0 || !prisma.staffProfile?.findMany) {
      return [];
    }

    const profiles = await prisma.staffProfile.findMany({
      where: {
        schoolId,
        id: { in: staffIds },
        status: { not: 'Inactive' }
      },
      select: {
        userId: true,
        user: { select: { isActive: true } }
      }
    });

    const ids = new Set();
    for (const p of profiles) {
      if (p?.userId && p.user?.isActive !== false) {
        ids.add(p.userId);
      }
    }
    return Array.from(ids);
  } catch (err) {
    logger.warn({
      msg: '[NOTIFICATIONS] Failed to resolve class teacher userIds',
      schoolId,
      sectionId,
      classId,
      error: err?.message
    });
    return [];
  }
}

/**
 * Resolves the active userId for a StaffProfile ID.
 *
 * @param {string} schoolId
 * @param {string} staffProfileId
 * @returns {Promise<string|null>}
 */
export async function teacherUserIdForStaffProfile(schoolId, staffProfileId) {
  if (!schoolId || !staffProfileId || !prisma.staffProfile?.findFirst) {
    return null;
  }

  try {
    const profile = await prisma.staffProfile.findFirst({
      where: {
        schoolId,
        id: staffProfileId,
        status: { not: 'Inactive' }
      },
      select: {
        userId: true,
        user: { select: { isActive: true } }
      }
    });
    if (!profile?.userId || profile.user?.isActive === false) {
      return null;
    }
    return profile.userId;
  } catch (err) {
    logger.warn({
      msg: '[NOTIFICATIONS] Failed to resolve teacher userId',
      schoolId,
      staffProfileId,
      error: err?.message
    });
    return null;
  }
}

/**
 * Resolves all teacher userIds concerned with a homework assignment:
 * - All class teachers of the student's section (SectionClassTeacher + fallback)
 * - Subject teachers teaching (classId, sectionId, subjectId) via timetable or staff directory
 *
 * @param {string} schoolId
 * @param {Object} params
 * @param {string|null} [params.classId]
 * @param {string|null} [params.sectionId]
 * @param {string|null} [params.subjectId]
 * @returns {Promise<Array<string>>}
 */
export async function homeworkTeacherUserIds(schoolId, { classId = null, sectionId = null, subjectId = null } = {}) {
  if (!schoolId) return [];

  const userIds = new Set();

  const classTeachers = await classTeacherUserIdsForSection(schoolId, sectionId, classId);
  for (const uid of classTeachers) userIds.add(uid);

  if (classId && prisma.timetablePeriod?.findMany) {
    try {
      const liveTtWhere = await liveTimetableWhere(schoolId);
      const periods = await prisma.timetablePeriod.findMany({
        where: {
          ...liveTtWhere,
          classId,
          ...(subjectId ? { subjectId } : {}),
          ...(sectionId ? { OR: [{ sectionId }, { sectionId: null }] } : {}),
          teacherId: { not: null }
        },
        select: {
          teacher: {
            select: {
              userId: true,
              status: true,
              user: { select: { isActive: true } }
            }
          }
        }
      });

      for (const p of periods) {
        if (
          p?.teacher?.userId &&
          p.teacher.status !== 'Inactive' &&
          p.teacher.user?.isActive !== false
        ) {
          userIds.add(p.teacher.userId);
        }
      }
    } catch (err) {
      logger.warn({
        msg: '[NOTIFICATIONS] Failed to resolve subject teachers from timetable',
        schoolId,
        classId,
        sectionId,
        subjectId,
        error: err?.message
      });
    }
  }

  return Array.from(userIds);
}

/**
 * Resolves all active administrative User IDs in a school (built-in admin/principal systemRoles
 * and active custom roles with loginPanel === 'admin').
 *
 * @param {string} schoolId
 * @returns {Promise<Array<string>>}
 */
export async function adminUserIdsForSchool(schoolId) {
  if (!schoolId || !prisma.user?.findMany) return [];

  try {
    const users = await prisma.user.findMany({
      where: {
        schoolId,
        isActive: true,
        OR: [
          {
            systemRole: {
              in: ['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'SUPERADMIN', 'ADMIN', 'TENANT_ADMIN']
            }
          },
          {
            roleAssignments: {
              some: {
                schoolRole: {
                  loginPanel: {
                    equals: 'admin',
                    mode: 'insensitive'
                  }
                }
              }
            }
          }
        ]
      },
      select: { id: true }
    });

    return Array.from(new Set(users.map((u) => u?.id).filter(Boolean)));
  } catch (err) {
    logger.warn({
      msg: '[NOTIFICATIONS] Failed to resolve admin userIds for school',
      schoolId,
      error: err?.message
    });
    return [];
  }
}

