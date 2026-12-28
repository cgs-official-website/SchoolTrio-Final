import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma.client.js';
import { NotFoundError } from '../../utils/app-error.js';
import { assertAcademicYearWritable } from '../academic-years/year-setup.helper.js';
import {
  liveTimetableWhere,
  timetableYearWhere,
  resolveTimetableYearByIdOrLabel,
  hasAnyAcademicYear,
  getCurrentAcademicYear,
  syncTimetableSetupOnEdit,
  hasTimetableYearSchema
} from './timetable-year.helper.js';

const PERIOD_INCLUDES = Object.freeze({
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
  subject: {
    select: {
      id: true,
      name: true,
      code: true
    }
  },
  teacher: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      designation: true
    }
  }
});

const LEGACY_PERIOD_SELECT = Object.freeze({
  id: true,
  schoolId: true,
  classId: true,
  sectionId: true,
  subjectId: true,
  teacherId: true,
  templateSlotId: true,
  dayOfWeek: true,
  periodNumber: true,
  startTime: true,
  endTime: true,
  roomNumber: true,
  createdAt: true,
  updatedAt: true,
  ...PERIOD_INCLUDES
});

const LEGACY_TEMPLATE_SELECT = Object.freeze({
  id: true,
  schoolId: true,
  name: true,
  createdAt: true,
  updatedAt: true,
  slots: {
    orderBy: { slotOrder: 'asc' },
    select: {
      id: true,
      schoolId: true,
      templateId: true,
      slotOrder: true,
      slotType: true,
      label: true,
      startTime: true,
      endTime: true,
      createdAt: true,
      updatedAt: true
    }
  }
});

/**
 * Executes an atomic transaction.
 * @param {Function} callback
 * @returns {Promise<any>}
 */
export async function runTransaction(callback) {
  return prisma.$transaction(
    async (tx) => callback(tx),
    { maxWait: 15000, timeout: 30000 }
  );
}

/**
 * Finds timetable periods matching criteria within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [filterOptions={}]
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array>}
 */
export async function findTimetablePeriods(schoolId, filterOptions = {}, tx = prisma) {
  const schemaReady = await hasTimetableYearSchema(tx);
  if (!schemaReady && filterOptions.isNonCurrentYear) {
    return [];
  }

  const baseWhere = filterOptions.academicYearWhere
    ? { ...filterOptions.academicYearWhere, schoolId }
    : { schoolId };

  const where = { ...baseWhere };

  if (schemaReady) {
    if (filterOptions.academicYearId !== undefined && !filterOptions.academicYearWhere) {
      where.academicYearId = filterOptions.academicYearId;
    }
    if (filterOptions.needsReview !== undefined) {
      where.needsReview = filterOptions.needsReview;
    }
  } else {
    delete where.academicYearId;
    delete where.needsReview;
  }
  if (filterOptions.classId) where.classId = filterOptions.classId;
  if (filterOptions.excludeClassId) where.classId = { not: filterOptions.excludeClassId };
  if (filterOptions.teacherId) {
    if (Array.isArray(filterOptions.teacherId)) {
      where.teacherId = { in: filterOptions.teacherId };
    } else {
      where.teacherId = filterOptions.teacherId;
    }
  }
  if (filterOptions.subjectId) where.subjectId = filterOptions.subjectId;
  if (filterOptions.sectionId) where.sectionId = filterOptions.sectionId;
  if (filterOptions.dayOfWeek !== undefined && filterOptions.dayOfWeek !== null) {
    where.dayOfWeek = filterOptions.dayOfWeek;
  }
  if (!filterOptions.includeObsoleteSectionless && !filterOptions.sectionId) {
    if (schemaReady && filterOptions.isNonCurrentYear && (filterOptions.academicYearId || where.academicYearId)) {
      const targetYearId = filterOptions.academicYearId || where.academicYearId;
      where.OR = [
        { sectionId: { not: null } },
        { class: { academicYearSections: { none: { schoolId, academicYearId: targetYearId } } } }
      ];
    } else {
      where.OR = [
        { sectionId: { not: null } },
        { class: { sections: { none: {} } } }
      ];
    }
  }

  return tx.timetablePeriod.findMany({
    where,
    ...(schemaReady ? { include: PERIOD_INCLUDES } : { select: LEGACY_PERIOD_SELECT }),
    orderBy: [
      { dayOfWeek: 'asc' },
      { startTime: 'asc' },
      { periodNumber: 'asc' }
    ]
  });
}

/**
 * Finds a single timetable period by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findTimetablePeriodById(schoolId, id, tx = prisma) {
  const schemaReady = await hasTimetableYearSchema(tx);
  return tx.timetablePeriod.findFirst({
    where: {
      id,
      schoolId
    },
    ...(schemaReady ? { include: PERIOD_INCLUDES } : { select: LEGACY_PERIOD_SELECT })
  });
}

/**
 * Finds a class by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findClassInTenant(schoolId, classId, tx = prisma) {
  return tx.class.findFirst({
    where: {
      id: classId,
      schoolId
    },
    include: {
      classTeacher: {
        select: {
          id: true,
          name: true
        }
      }
    }
  });
}

/**
 * Finds a section by ID within a tenant and optionally verifies class ownership.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} sectionId - Section UUID
 * @param {string|null} [classId=null] - Optional class UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findSectionInTenant(schoolId, sectionId, classId = null, tx = prisma) {
  const where = {
    id: sectionId,
    schoolId
  };
  if (classId) {
    where.classId = classId;
  }
  return tx.section.findFirst({
    where
  });
}

/**
 * Finds sections by id (with their class) within a tenant.
 */
export async function findSectionsByIds(schoolId, sectionIds = [], tx = prisma) {
  if (!Array.isArray(sectionIds) || sectionIds.length === 0) return [];
  return tx.section.findMany({
    where: { schoolId, id: { in: sectionIds } },
    select: {
      id: true,
      name: true,
      classId: true,
      class: { select: { id: true, name: true, gradeLevel: true } }
    },
    orderBy: [{ classId: 'asc' }, { name: 'asc' }]
  });
}

/**
 * Finds every section a staff member is CLASS TEACHER of (join table + legacy Section.classTeacherId fallback).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} staffId - StaffProfile UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<{id: string, name: string, classId: string, class: {id: string, name: string}}>>}
 */
export async function findSectionsHeadedByStaff(schoolId, staffId, tx = prisma) {
  const joinLinks = tx.sectionClassTeacher?.findMany
    ? await tx.sectionClassTeacher.findMany({
      where: { schoolId, staffId },
      select: {
        section: {
          select: {
            id: true,
            name: true,
            classId: true,
            class: { select: { id: true, name: true, gradeLevel: true } }
          }
        }
      }
    })
    : [];
  const legacy = await tx.section.findMany({
    where: { schoolId, classTeacherId: staffId },
    select: {
      id: true,
      name: true,
      classId: true,
      class: { select: { id: true, name: true, gradeLevel: true } }
    },
    orderBy: [{ classId: 'asc' }, { name: 'asc' }]
  });
  const byId = new Map();
  for (const s of [...joinLinks.map((l) => l.section).filter(Boolean), ...legacy]) {
    if (!byId.has(s.id)) byId.set(s.id, s);
  }
  return Array.from(byId.values());
}

/**
 * Finds ALL class teachers of a section (ordered by assignment time).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<{id: string, name: string}>>}
 */
export async function findSectionClassTeachers(schoolId, sectionId, tx = prisma) {
  const section = await tx.section.findFirst({
    where: { id: sectionId, schoolId },
    select: {
      classTeacher: { select: { id: true, name: true } },
      classTeachers: {
        select: { staff: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'asc' }
      }
    }
  });
  if (!section) return [];
  const list = Array.isArray(section.classTeachers)
    ? section.classTeachers.map((ct) => ct?.staff).filter(Boolean)
    : [];
  if (list.length > 0) return list;
  return section.classTeacher ? [section.classTeacher] : [];
}

/**
 * Finds the primary class teacher of a section.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<{id: string, name: string}|null>}
 */
export async function findSectionClassTeacher(schoolId, sectionId, tx = prisma) {
  const list = await findSectionClassTeachers(schoolId, sectionId, tx);
  return list[0] || null;
}

/**
 * Finds a subject by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} subjectId - Subject UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findSubjectInTenant(schoolId, subjectId, tx = prisma) {
  return tx.subject.findFirst({
    where: {
      id: subjectId,
      schoolId
    }
  });
}

/**
 * Finds a staff profile by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} teacherId - StaffProfile UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findTeacherInTenant(schoolId, teacherId, tx = prisma) {
  return tx.staffProfile.findFirst({
    where: {
      id: teacherId,
      schoolId
    },
    include: {
      user: {
        select: {
          isActive: true
        }
      }
    }
  });
}

/**
 * Finds a staff profile by User ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findStaffProfileByUserId(schoolId, userId, tx = prisma) {
  return tx.staffProfile.findFirst({
    where: {
      userId,
      schoolId
    },
    include: {
      user: {
        select: {
          isActive: true
        }
      },
      assignedClass: {
        select: {
          id: true,
          name: true
        }
      },
      sectionClassTeacherLinks: {
        select: {
          sectionId: true,
          section: {
            select: {
              id: true,
              name: true,
              classId: true,
              class: {
                select: {
                  id: true,
                  name: true
                }
              }
            }
          }
        },
        orderBy: {
          createdAt: 'asc'
        }
      }
    }
  });
}

/**
 * Finds a student profile by User ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findStudentByUserId(schoolId, userId, tx = prisma) {
  return tx.student.findFirst({
    where: {
      userId,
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
 * Finds all student class IDs linked to a parent's User ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - Parent User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<string>>} List of authorized class IDs
 */
export async function findAuthorizedClassIdsForParent(schoolId, userId, tx = prisma) {
  const parentProfile = await tx.parentProfile.findFirst({
    where: {
      userId,
      schoolId
    },
    select: {
      id: true
    }
  });

  if (!parentProfile) {
    return [];
  }

  const links = await tx.parentStudentLink.findMany({
    where: {
      parentProfileId: parentProfile.id,
      schoolId
    },
    select: {
      student: {
        select: {
          classId: true
        }
      }
    }
  });

  const classIds = new Set();
  for (const link of links) {
    if (link.student?.classId) {
      classIds.add(link.student.classId);
    }
  }

  return Array.from(classIds);
}

/**
 * Creates a single timetable period.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Field data
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function createTimetablePeriod(schoolId, data, tx = prisma) {
  const schemaReady = await hasTimetableYearSchema(tx);
  if (!schemaReady && typeof tx?.$executeRaw === 'function') {
    // Legacy pre-migration DB lacks needs_review column which Prisma injects automatically via @default(false)
    const id = randomUUID();
    const now = new Date();
    await tx.$executeRaw`
      INSERT INTO "timetable_periods" (
        "id", "school_id", "class_id", "section_id", "subject_id", "teacher_id",
        "template_slot_id", "day_of_week", "period_number", "start_time", "end_time",
        "room_number", "created_at", "updated_at"
      )
      VALUES (
        ${id}::uuid,
        ${schoolId}::uuid,
        ${data.classId}::uuid,
        ${data.sectionId || null}::uuid,
        ${data.subjectId || null}::uuid,
        ${data.teacherId || null}::uuid,
        ${data.templateSlotId || null}::uuid,
        ${data.dayOfWeek},
        ${data.periodNumber || 1},
        ${data.startTime},
        ${data.endTime},
        ${data.roomNumber || null},
        ${now},
        ${now}
      )
    `;
    return tx.timetablePeriod.findFirst({
      where: { id, schoolId },
      select: LEGACY_PERIOD_SELECT
    });
  }
  return tx.timetablePeriod.create({
    data: {
      schoolId,
      ...(schemaReady && data.academicYearId !== undefined ? { academicYearId: data.academicYearId || null } : {}),
      ...(schemaReady && data.carriedFromPeriodId !== undefined ? { carriedFromPeriodId: data.carriedFromPeriodId || null } : {}),
      classId: data.classId,
      sectionId: data.sectionId || null,
      subjectId: data.subjectId || null,
      teacherId: data.teacherId || null,
      templateSlotId: data.templateSlotId || null,
      dayOfWeek: data.dayOfWeek,
      periodNumber: data.periodNumber || 1,
      startTime: data.startTime,
      endTime: data.endTime,
      roomNumber: data.roomNumber || null,
      ...(schemaReady ? { needsReview: Boolean(data.needsReview), reviewReason: data.reviewReason ?? null } : {})
    },
    ...(schemaReady ? { include: PERIOD_INCLUDES } : { select: LEGACY_PERIOD_SELECT })
  });
}

/**
 * Updates a single timetable period.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @param {Object} data - Update fields
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function updateTimetablePeriod(schoolId, id, data, tx = prisma) {
  const schemaReady = await hasTimetableYearSchema(tx);
  return tx.timetablePeriod.update({
    where: {
      schoolId_id: {
        schoolId,
        id
      }
    },
    data: {
      ...(data.classId !== undefined ? { classId: data.classId } : {}),
      ...(data.sectionId !== undefined ? { sectionId: data.sectionId || null } : {}),
      ...(data.subjectId !== undefined ? { subjectId: data.subjectId || null } : {}),
      ...(data.teacherId !== undefined ? { teacherId: data.teacherId || null } : {}),
      ...(data.templateSlotId !== undefined ? { templateSlotId: data.templateSlotId || null } : {}),
      ...(data.dayOfWeek !== undefined ? { dayOfWeek: data.dayOfWeek } : {}),
      ...(data.periodNumber !== undefined ? { periodNumber: data.periodNumber } : {}),
      ...(data.startTime !== undefined ? { startTime: data.startTime } : {}),
      ...(data.endTime !== undefined ? { endTime: data.endTime } : {}),
      ...(data.roomNumber !== undefined ? { roomNumber: data.roomNumber || null } : {}),
      ...(schemaReady && data.needsReview !== undefined ? { needsReview: Boolean(data.needsReview) } : {}),
      ...(schemaReady && data.reviewReason !== undefined ? { reviewReason: data.reviewReason } : {})
    },
    ...(schemaReady ? { include: PERIOD_INCLUDES } : { select: LEGACY_PERIOD_SELECT })
  });
}

/**
 * Deletes a single timetable period.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function deleteTimetablePeriod(schoolId, id, tx = prisma) {
  return tx.timetablePeriod.delete({
    where: {
      schoolId_id: {
        schoolId,
        id
      }
    },
    select: { id: true }
  });
}

/**
 * Finds the ids of the sections the parent's children attend (optionally within one class).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - Parent User UUID
 * @param {string|null} [classId=null]
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<string>>}
 */
export async function findAuthorizedSectionIdsForParent(schoolId, userId, classId = null, tx = prisma) {
  const parentProfile = await tx.parentProfile.findFirst({
    where: { userId, schoolId },
    select: { id: true }
  });
  if (!parentProfile) return [];

  const links = await tx.parentStudentLink.findMany({
    where: { parentProfileId: parentProfile.id, schoolId },
    select: { student: { select: { classId: true, sectionId: true } } }
  });

  const ids = new Set();
  for (const link of links) {
    const st = link.student;
    if (!st?.sectionId) continue;
    if (classId && st.classId !== classId) continue;
    ids.add(st.sectionId);
  }
  return Array.from(ids);
}

/**
 * Lists the section ids of a class (used to detect when every section has its own timetable).
 */
export async function findSectionIdsByClass(schoolId, classId, tx = prisma) {
  const rows = await tx.section.findMany({
    where: { schoolId, classId },
    select: { id: true }
  });
  return rows.map((r) => r.id);
}

/**
 * Returns the subset of `classIds` that have at least one Section defined in the tenant.
 */
export async function findClassIdsWithSections(schoolId, classIds = [], tx = prisma) {
  const uniqueIds = Array.from(new Set((classIds || []).filter(Boolean)));
  if (uniqueIds.length === 0) return [];
  const rows = await tx.section.findMany({
    where: {
      schoolId,
      classId: { in: uniqueIds }
    },
    select: { classId: true },
    distinct: ['classId']
  });
  return rows.map((r) => r.classId);
}

/**
 * Atomically replaces the timetable of a class.
 *
 * - With `sectionId`: ONLY that section's periods are replaced. Sibling sections are untouched,
 *   so V-A and V-B each keep their own timetable.
 * - Without `sectionId`: legacy behaviour, every period of the class is replaced.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Array<Object>} periodsData - Array of validated period objects
 * @param {Object} tx - Transaction client (required)
 * @param {Object} [options]
 * @param {string|null} [options.sectionId]
 * @returns {Promise<Array<Object>>} All saved periods (of the section, or of the class)
 */
export async function replaceClassTimetable(schoolId, classId, periodsData, tx, options = {}) {
  const schemaReady = await hasTimetableYearSchema(tx);
  const sectionId = options.sectionId || null;
  const academicYearId = options.academicYearId !== undefined ? (options.academicYearId || null) : undefined;
  const yearFilter = schemaReady && academicYearId !== undefined ? { academicYearId } : {};

  // 1. Delete existing timetable periods in scope (strictly within the target academic year!)
  await tx.timetablePeriod.deleteMany({
    where: {
      schoolId,
      classId,
      ...yearFilter,
      ...(sectionId ? { sectionId } : {})
    }
  });

  // 1b. Once a class is saved with a section, obsolete class-wide (section-less) periods
  //     within this academic year must never linger and leak into teacher or section views.
  //     Removed before inserting, because they would clash with the new periods.
  if (sectionId) {
    await tx.timetablePeriod.deleteMany({
      where: { schoolId, classId, sectionId: null, ...yearFilter }
    });
  }

  // 2. Insert validated periods
  if (periodsData.length > 0) {
    if (!schemaReady && typeof tx?.$executeRaw === 'function') {
      // Legacy pre-migration DB lacks needs_review column which Prisma createMany sends automatically
      const now = new Date();
      const valueRows = periodsData.map((p) => Prisma.sql`(
        ${randomUUID()}::uuid,
        ${schoolId}::uuid,
        ${classId}::uuid,
        ${sectionId || p.sectionId || null}::uuid,
        ${p.subjectId || null}::uuid,
        ${p.teacherId || null}::uuid,
        ${p.templateSlotId || null}::uuid,
        ${p.dayOfWeek},
        ${p.periodNumber || 1},
        ${p.startTime},
        ${p.endTime},
        ${p.roomNumber || null},
        ${now},
        ${now}
      )`);
      await tx.$executeRaw`
        INSERT INTO "timetable_periods" (
          "id", "school_id", "class_id", "section_id", "subject_id", "teacher_id",
          "template_slot_id", "day_of_week", "period_number", "start_time", "end_time",
          "room_number", "created_at", "updated_at"
        )
        VALUES ${Prisma.join(valueRows)}
      `;
    } else {
      await tx.timetablePeriod.createMany({
        data: periodsData.map((p) => ({
          schoolId,
          ...(schemaReady && academicYearId !== undefined ? { academicYearId } : {}),
          classId,
          sectionId: sectionId || p.sectionId || null,
          subjectId: p.subjectId || null,
          teacherId: p.teacherId || null,
          templateSlotId: p.templateSlotId || null,
          dayOfWeek: p.dayOfWeek,
          periodNumber: p.periodNumber || 1,
          startTime: p.startTime,
          endTime: p.endTime,
          roomNumber: p.roomNumber || null,
          ...(schemaReady ? { needsReview: Boolean(p.needsReview), reviewReason: p.reviewReason ?? null } : {})
        }))
      });
    }
  }

  // 3. Return fresh structured periods
  return tx.timetablePeriod.findMany({
    where: {
      schoolId,
      classId,
      ...yearFilter,
      ...(sectionId ? { OR: [{ sectionId }, { sectionId: null }] } : {})
    },
    ...(schemaReady ? { include: PERIOD_INCLUDES } : { select: LEGACY_PERIOD_SELECT }),
    orderBy: [
      { dayOfWeek: 'asc' },
      { startTime: 'asc' },
      { periodNumber: 'asc' }
    ]
  });
}

/**
 * Finds the period template (with ordered slots) for the target academic year (or legacy null-year).
 */
export async function findTemplate(schoolId, tx = prisma, academicYearId = undefined) {
  const schemaReady = await hasTimetableYearSchema(tx);
  if (!schemaReady) {
    if (academicYearId) {
      const currentYear = await getCurrentAcademicYear(schoolId, tx);
      if (currentYear && currentYear.id !== academicYearId) return null;
    }
    return tx.timetableTemplate.findFirst({
      where: { schoolId },
      select: LEGACY_TEMPLATE_SELECT
    });
  }

  let targetYearId = academicYearId;
  if (targetYearId === undefined) {
    const yearWhere = await timetableYearWhere(schoolId, null, tx);
    if (yearWhere?.id?.in && yearWhere.id.in.length === 0) return null;
    targetYearId = yearWhere.academicYearId !== undefined ? yearWhere.academicYearId : null;
  }

  return tx.timetableTemplate.findFirst({
    where: { schoolId, academicYearId: targetYearId ?? null },
    include: { slots: { orderBy: { slotOrder: 'asc' } } }
  });
}

/**
 * Returns { [slotId]: count } of timetable periods that use the given template slots.
 */
export async function countPeriodsBySlot(schoolId, slotIds, tx = prisma, academicYearId = undefined) {
  if (!slotIds || slotIds.length === 0) return {};
  const schemaReady = await hasTimetableYearSchema(tx);
  const rows = await tx.timetablePeriod.groupBy({
    by: ['templateSlotId'],
    where: {
      schoolId,
      templateSlotId: { in: slotIds },
      ...(schemaReady && academicYearId !== undefined ? { academicYearId } : {})
    },
    _count: { _all: true }
  });
  return Object.fromEntries(rows.map((r) => [r.templateSlotId, r._count._all]));
}

/**
 * Upserts the school template for the given academic year and syncs its slots.
 * - Slots with an id are updated, and the times of every linked period in that year are updated too (Option A).
 * - Slots without an id are created.
 * - Existing slots missing from the payload are deleted (service has already verified they are unused).
 */
export async function saveTemplate(schoolId, { name, slots, academicYearId = undefined }, tx) {
  const schemaReady = await hasTimetableYearSchema(tx);
  let targetYearId = academicYearId;
  if (schemaReady && targetYearId === undefined) {
    const yearWhere = await timetableYearWhere(schoolId, null, tx);
    targetYearId = yearWhere.academicYearId !== undefined ? yearWhere.academicYearId : null;
  }

  const existingTemplate = schemaReady
    ? await tx.timetableTemplate.findFirst({
      where: { schoolId, academicYearId: targetYearId ?? null },
      select: { id: true }
    })
    : await tx.timetableTemplate.findFirst({
      where: { schoolId },
      select: { id: true }
    });

  const template = existingTemplate
    ? await tx.timetableTemplate.update({
      where: { id: existingTemplate.id },
      data: name ? { name } : {},
      select: { id: true }
    })
    : await tx.timetableTemplate.create({
      data: {
        schoolId,
        ...(schemaReady ? { academicYearId: targetYearId ?? null } : {}),
        name: name || 'Default Schedule'
      },
      select: { id: true }
    });

  const existing = await tx.timetableTemplateSlot.findMany({
    where: { schoolId, templateId: template.id },
    select: { id: true }
  });
  const keepIds = new Set(slots.filter((s) => s.id).map((s) => s.id));
  const removeIds = existing.map((e) => e.id).filter((id) => !keepIds.has(id));
  if (removeIds.length > 0) {
    await tx.timetableTemplateSlot.deleteMany({ where: { schoolId, id: { in: removeIds } } });
  }

  let periodCounter = 0;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s.slotType === 'PERIOD') periodCounter += 1;
    const data = {
      slotOrder: i + 1,
      slotType: s.slotType,
      label: s.label,
      startTime: s.startTime,
      endTime: s.endTime
    };
    if (s.id) {
      await tx.timetableTemplateSlot.update({
        where: { schoolId_id: { schoolId, id: s.id } },
        data
      });
      // Option A: keep every linked period in this year in sync with the template
      await tx.timetablePeriod.updateMany({
        where: {
          schoolId,
          templateSlotId: s.id,
          ...(schemaReady && targetYearId !== undefined ? { academicYearId: targetYearId } : {})
        },
        data: { startTime: s.startTime, endTime: s.endTime, periodNumber: periodCounter }
      });
    } else {
      await tx.timetableTemplateSlot.create({
        data: { schoolId, templateId: template.id, ...data }
      });
    }
  }

  return findTemplate(schoolId, tx, targetYearId ?? null);
}

/**
 * Resolves the effective academic year scope for timetable reads and writes.
 * Modes: 'adminRead' | 'liveRead' | 'write'.
 */
export async function resolveTimetableYearScope(
  schoolId,
  options = {},
  { mode = 'adminRead' } = {},
  tx = prisma
) {
  const hasYears = await hasAnyAcademicYear(schoolId, tx);
  if (hasYears === null || hasYears === false) {
    return {
      where: { schoolId },
      academicYear: null,
      academicYearId: null,
      isCurrent: true,
      empty: false,
      legacyNoYears: true
    };
  }

  if (mode === 'liveRead') {
    const requestedHeader = options.requestedYearHeader;
    if (requestedHeader && options.academicYear && !options.academicYear.isCurrent) {
      // Non-current explicit viewer reads (e.g. teacher past history): never upcoming, must be PUBLISHED
      if (options.academicYear.status === 'UPCOMING') {
        return {
          where: { schoolId, id: { in: [] } },
          academicYear: options.academicYear,
          academicYearId: options.academicYear.id,
          isCurrent: false,
          empty: true
        };
      }
      const schemaReady = await hasTimetableYearSchema(tx);
      if (!schemaReady) {
        return {
          where: { schoolId, id: { in: [] } },
          academicYear: options.academicYear,
          academicYearId: options.academicYear.id,
          isCurrent: false,
          empty: true
        };
      }
      if (typeof tx?.timetableYearSetup?.findFirst === 'function') {
        const setup = await tx.timetableYearSetup.findFirst({
          where: { schoolId, academicYearId: options.academicYear.id },
          select: { status: true }
        });
        if (!setup || setup.status !== 'PUBLISHED') {
          return {
            where: { schoolId, id: { in: [] } },
            academicYear: options.academicYear,
            academicYearId: options.academicYear.id,
            isCurrent: false,
            empty: true
          };
        }
      }
      return {
        where: { schoolId, academicYearId: options.academicYear.id, needsReview: false },
        academicYear: options.academicYear,
        academicYearId: options.academicYear.id,
        isCurrent: false,
        empty: false
      };
    }

    const where = await liveTimetableWhere(schoolId, tx);
    const currentYear = await getCurrentAcademicYear(schoolId, tx);
    const empty = Boolean(where?.id?.in && where.id.in.length === 0);
    return {
      where,
      academicYear: currentYear,
      academicYearId: currentYear?.id ?? null,
      isCurrent: true,
      empty
    };
  }

  // adminRead or write
  let targetYear = options.academicYear || null;
  if (!targetYear && options.requestedYearHeader) {
    targetYear = await resolveTimetableYearByIdOrLabel(schoolId, options.requestedYearHeader, tx);
    if (!targetYear) {
      throw new NotFoundError('Academic year');
    }
  }
  if (!targetYear) {
    targetYear = await getCurrentAcademicYear(schoolId, tx);
  }
  if (!targetYear) {
    return {
      where: { schoolId, id: { in: [] } },
      academicYear: null,
      academicYearId: null,
      isCurrent: false,
      empty: true
    };
  }

  if (mode === 'write') {
    assertAcademicYearWritable(targetYear);
  }

  return {
    where: { schoolId, academicYearId: targetYear.id },
    academicYear: targetYear,
    academicYearId: targetYear.id,
    isCurrent: Boolean(targetYear.isCurrent),
    empty: false
  };
}

export async function findAcademicYearById(schoolId, academicYearId, tx = prisma) {
  if (!schoolId || !academicYearId || typeof tx?.academicYear?.findFirst !== 'function') return null;
  return tx.academicYear.findFirst({
    where: { schoolId, id: academicYearId },
    select: { id: true, schoolId: true, label: true, startDate: true, endDate: true, status: true, isCurrent: true }
  });
}

export async function syncTimetableSetupInTx(schoolId, yearScope, actorUserId = null, tx = prisma) {
  return syncTimetableSetupOnEdit(schoolId, yearScope, actorUserId, tx);
}

export async function findYearClassInTenant(schoolId, academicYearId, classId, tx = prisma) {
  const row = await tx.academicYearClass.findFirst({
    where: { schoolId, academicYearId, classId },
    include: {
      class: { select: { id: true, name: true, gradeLevel: true } },
      classTeacher: { select: { id: true, name: true } },
      classTeachers: { include: { staff: { select: { id: true, name: true } } } }
    }
  });
  if (!row) return null;
  return {
    id: row.classId,
    name: row.name || row.class?.name || null,
    gradeLevel: row.gradeLevel ?? row.class?.gradeLevel ?? null,
    classTeacherId: row.classTeacherId || null,
    classTeacher: row.classTeacher || null,
    classTeachers: row.classTeachers?.map((t) => t.staff).filter(Boolean) || []
  };
}

export async function findYearSectionInTenant(schoolId, academicYearId, sectionId, classId = null, tx = prisma) {
  const where = { schoolId, academicYearId, sectionId };
  if (classId) where.classId = classId;
  const row = await tx.academicYearSection.findFirst({
    where,
    include: {
      section: { select: { id: true, name: true, classId: true } },
      classTeacher: { select: { id: true, name: true } },
      classTeachers: { include: { staff: { select: { id: true, name: true } } } }
    }
  });
  if (!row) return null;
  return {
    id: row.sectionId,
    name: row.name || row.section?.name || null,
    classId: row.classId,
    classTeacher: row.classTeacher || null,
    sectionTeachers: row.classTeachers?.map((t) => t.staff).filter(Boolean) || []
  };
}

export async function findYearSectionIdsByClass(schoolId, academicYearId, classId, tx = prisma) {
  const rows = await tx.academicYearSection.findMany({
    where: { schoolId, academicYearId, classId },
    select: { sectionId: true }
  });
  return rows.map((r) => r.sectionId);
}

export async function findYearClassIdsWithSections(schoolId, academicYearId, classIds = [], tx = prisma) {
  const uniqueIds = Array.from(new Set((classIds || []).filter(Boolean)));
  if (uniqueIds.length === 0) return [];
  const rows = await tx.academicYearSection.findMany({
    where: { schoolId, academicYearId, classId: { in: uniqueIds } },
    select: { classId: true },
    distinct: ['classId']
  });
  return rows.map((r) => r.classId);
}

export async function findYearSectionClassTeachers(schoolId, academicYearId, sectionId, tx = prisma) {
  const row = await tx.academicYearSection.findFirst({
    where: { schoolId, academicYearId, sectionId },
    select: {
      classTeacher: { select: { id: true, name: true } },
      classTeachers: {
        select: { staff: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'asc' }
      }
    }
  });
  if (!row) return [];
  const list = Array.isArray(row.classTeachers)
    ? row.classTeachers.map((st) => st?.staff).filter(Boolean)
    : [];
  if (list.length > 0) return list;
  return row.classTeacher ? [row.classTeacher] : [];
}

export async function findYearSubjectInTenant(schoolId, academicYearId, subjectId, tx = prisma) {
  const row = await tx.academicYearSubject.findFirst({
    where: { schoolId, academicYearId, subjectId },
    include: { subject: { select: { id: true, name: true, code: true } } }
  });
  if (!row) return null;
  return {
    id: row.subjectId,
    name: row.name || row.subject?.name || null,
    code: row.code ?? row.subject?.code ?? null
  };
}

export async function findYearStaffInTenant(schoolId, academicYearId, staffProfileId, tx = prisma) {
  const row = await tx.staffAcademicYear.findFirst({
    where: { schoolId, academicYearId, staffProfileId },
    include: {
      staffProfile: {
        include: { user: { select: { isActive: true } } }
      }
    }
  });
  if (!row) return null;
  return {
    ...row.staffProfile,
    rosterStatus: row.rosterStatus,
    yearStaffType: row.staffType
  };
}