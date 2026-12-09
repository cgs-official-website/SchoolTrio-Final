import * as classRepository from './class.repository.js';
import { findCategories as findCategoriesRepo, createCategory as createCategoryRepo } from '../class-categories/category.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { prisma } from '../../database/prisma.client.js';
import {
  addSectionClassTeacher,
  setSectionClassTeachers,
  setSectionClassTeacher,
  syncStaffLegacyAssignments
} from './section-teacher.js';
import {
  NotFoundError,
  ConflictError,
  RelationshipConflictError,
  TenantAccessError,
  ForbiddenError
} from '../../utils/app-error.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { parsePagination, buildPaginationMetadata } from '../../utils/pagination.js';
import { hasAdminPanelScope } from '../../utils/access-scope.js';

/**
 * Class and Section Business Logic Service Layer
 *
 * Enforces:
 * - Strict tenant boundaries
 * - Unique naming constraints
 * - Relational integrity verification (Category, StaffProfile)
 * - Safe atomic transactions for Class + Section creation
 * - Safe dependency guards for Class and Section deletion
 * - Bi-directional atomic Class Teacher synchronization
 * - Non-blocking canonical AuditLog generation for mutations
 */

/**
 * Resolves all class and section assignments for a given teacher/staff member.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - User UUID
 * @returns {Promise<{ staffProfile: Object|null, wholeClassIds: Set<string>, sectionIds: Set<string> }>}
 */
export async function getTeacherAssignments(schoolId, userId) {
  if (!schoolId || !userId) {
    return {
      staffProfile: null,
      wholeClassIds: new Set(),
      sectionIds: new Set(),
      classTeacherSectionIds: new Set(),
      classTeacherWholeClassIds: new Set()
    };
  }

  const staffProfile = await prisma.staffProfile.findFirst({
    where: { schoolId, userId },
    include: {
      headedClasses: {
        select: { id: true }
      }
    }
  });

  if (!staffProfile) {
    return {
      staffProfile: null,
      wholeClassIds: new Set(),
      sectionIds: new Set(),
      classTeacherSectionIds: new Set(),
      classTeacherWholeClassIds: new Set()
    };
  }

  const wholeClassIds = new Set();
  const sectionIds = new Set();
  const rawUnitIds = new Set();

  // Source of truth for "class teacher of section X": SectionClassTeacher join table
  // (falls back to legacy Section.classTeacherId if join table is absent/empty in mocks).
  const joinLinks = prisma.sectionClassTeacher?.findMany
    ? await prisma.sectionClassTeacher.findMany({
      where: { schoolId, staffId: staffProfile.id },
      select: {
        sectionId: true,
        section: {
          select: { id: true, classId: true }
        }
      }
    })
    : [];
  const legacySections = prisma.section?.findMany
    ? await prisma.section.findMany({
      where: { schoolId, classTeacherId: staffProfile.id },
      select: { id: true, classId: true }
    })
    : [];
  const joinSections = joinLinks.map(l => l.section).filter(Boolean);
  const headedSectionsMap = new Map();
  for (const s of [...joinSections, ...legacySections]) {
    if (s?.id && !headedSectionsMap.has(s.id)) headedSectionsMap.set(s.id, s);
  }
  const headedSections = Array.from(headedSectionsMap.values());
  const classTeacherSectionIds = new Set(headedSections.map(s => s.id));
  const classTeacherClassIds = new Set(headedSections.map(s => s.classId));
  for (const id of classTeacherSectionIds) sectionIds.add(id);

  // Classes WITHOUT sections that this teacher is class teacher of (whole-class in-charge).
  // Used to tell a real class in-charge apart from a subject-only teacher.
  const classTeacherWholeClassIds = new Set();
  const legacyClassTeacherClassIds = new Set();

  // 1. Headed classes (Class.classTeacherId) grant whole-class in-charge scope when the class
  //    has no sections or no section defines a per-section teacher yet; when sections define
  //    SectionClassTeacher / Section.classTeacherId, Class.classTeacherId must not leak siblings.
  const headedClassIds = Array.isArray(staffProfile.headedClasses)
    ? staffProfile.headedClasses.map(hc => hc.id).filter(Boolean)
    : [];
  if (headedClassIds.length > 0) {
    const sectionClassTeacherCounts = await prisma.section.groupBy({
      by: ['classId'],
      where: { schoolId, classId: { in: headedClassIds }, classTeacherId: { not: null } },
      _count: { _all: true }
    });
    const classesWithSectionClassTeachers = new Set(sectionClassTeacherCounts.map(r => r.classId));
    for (const id of headedClassIds) {
      if (!classesWithSectionClassTeachers.has(id)) {
        wholeClassIds.add(id);
        classTeacherWholeClassIds.add(id);
      } else if (!classTeacherClassIds.has(id)) {
        legacyClassTeacherClassIds.add(id);
      }
    }
  }

  // 1b. CLASS-LEVEL class teacher of a class that has sections (e.g. "XI - A, XI - B (CLASS)" in the
  //     Staff Directory). Nobody was picked per section, so the teacher is the class teacher of every
  //     section of that class that has no section-level class teacher of its own.
  //     If any section of the class already names this teacher, Class.classTeacherId is just the
  //     "head" pointer of that section-level assignment and gives no access to sibling sections.
  const legacyClassLevelIds = new Set(headedClassIds);
  const legacyPrimary = staffProfile.customData?.assignments?.assignedClassId || staffProfile.assignedClassId;
  if (legacyPrimary && typeof legacyPrimary === 'string') legacyClassLevelIds.add(legacyPrimary);
  if (staffProfile.assignedClassId) legacyClassLevelIds.add(staffProfile.assignedClassId);
  if (legacyClassLevelIds.size > 0) {
    const candidateClasses = await prisma.class.findMany({
      where: { schoolId, id: { in: Array.from(legacyClassLevelIds) } },
      select: { id: true, classTeacherId: true }
    });
    if (candidateClasses.length > 0) {
      const candidateSections = await prisma.section.findMany({
        where: { schoolId, classId: { in: candidateClasses.map(c => c.id) } },
        select: { id: true, classId: true, classTeacherId: true }
      });
      for (const cls of candidateClasses) {
        // Several teachers may share a class-level assignment (e.g. LALITHA + DARUN for XI). Class.classTeacherId
        // can only hold one of them, so the teacher's own primary assignment also counts.
        if (cls.classTeacherId !== staffProfile.id && cls.id !== legacyPrimary && cls.id !== staffProfile.assignedClassId) continue;
        const secs = candidateSections.filter(sec => sec.classId === cls.id);
        if (secs.length === 0) continue;
        if (secs.some(sec => sec.classTeacherId === staffProfile.id)) continue;
        for (const sec of secs) {
          if (sec.classTeacherId) continue; // that section has its own class teacher
          classTeacherSectionIds.add(sec.id);
          classTeacherClassIds.add(cls.id);
          sectionIds.add(sec.id);
        }
      }
    }
  }

  // 2. assignedClassId in customData or direct column
  const primaryAssignedUnitId = staffProfile.customData?.assignments?.assignedClassId || staffProfile.assignedClassId;
  if (primaryAssignedUnitId && typeof primaryAssignedUnitId === 'string') {
    rawUnitIds.add(primaryAssignedUnitId);
  }

  // 3. subjectClassIds in customData
  const subjectClassIds = staffProfile.customData?.assignments?.subjectClassIds;
  const subjectClassIdSet = new Set();
  if (Array.isArray(subjectClassIds)) {
    for (const id of subjectClassIds) {
      if (id && typeof id === 'string') {
        rawUnitIds.add(id);
        subjectClassIdSet.add(id);
      }
    }
  }

  // 4. Timetable periods for this staff profile
  const timetablePeriods = await prisma.timetablePeriod.findMany({
    where: { schoolId, teacherId: staffProfile.id },
    select: { classId: true, sectionId: true }
  });

  for (const tp of timetablePeriods) {
    if (tp.sectionId) {
      sectionIds.add(tp.sectionId);
    } else if (tp.classId) {
      wholeClassIds.add(tp.classId);
    }
  }

  // Resolve rawUnitIds against Section and Class in a single batch
  if (rawUnitIds.size > 0) {
    const rawIdsArr = Array.from(rawUnitIds);
    const [matchingSections, matchingClasses] = await Promise.all([
      prisma.section.findMany({
        where: { schoolId, id: { in: rawIdsArr } },
        select: { id: true, classId: true }
      }),
      prisma.class.findMany({
        where: { schoolId, id: { in: rawIdsArr } },
        select: { id: true }
      })
    ]);

    for (const s of matchingSections) {
      sectionIds.add(s.id);
    }

    // A raw id that is a CLASS id: whole-class access when the class has no sections,
    // or when it was explicitly given as a subject class (even if the teacher is also
    // class teacher of one of its sections — section-level classTeacherSectionIds still
    // protects sibling sections for attendance/noticeboard, while legacy assignedClassId
    // alone does not grant sibling-section access).
    const classIdsWithSections = matchingClasses.length > 0
      ? new Set((await prisma.section.findMany({
        where: { schoolId, classId: { in: matchingClasses.map(c => c.id) } },
        select: { classId: true }
      })).map(r => r.classId))
      : new Set();
    for (const c of matchingClasses) {
      if (classIdsWithSections.has(c.id)) {
        if (c.id === primaryAssignedUnitId && !classTeacherClassIds.has(c.id)) {
          legacyClassTeacherClassIds.add(c.id);
        }
        if (subjectClassIdSet.has(c.id)) {
          wholeClassIds.add(c.id);
        }
      } else {
        wholeClassIds.add(c.id);
        // The teacher's own primary assignment is a class without sections -> class in-charge.
        // (Classes that only came from subjectClassIds / timetable are NOT in-charge.)
        if (c.id === primaryAssignedUnitId) classTeacherWholeClassIds.add(c.id);
      }
    }
  }

  // Legacy class-level class-teacher assignment for a sectioned class whose sections have
  // no per-section teacher assigned yet (Section.classTeacherId IS NULL & no SectionClassTeacher rows)
  if (legacyClassTeacherClassIds.size > 0 && prisma.section?.findMany) {
    const candidateSections = await prisma.section.findMany({
      where: {
        schoolId,
        classId: { in: Array.from(legacyClassTeacherClassIds) },
        classTeacherId: null
      },
      select: { id: true, classId: true }
    });
    const candidateIds = candidateSections.map(s => s.id);
    const existingSectionLinks = candidateIds.length > 0 && prisma.sectionClassTeacher?.findMany
      ? await prisma.sectionClassTeacher.findMany({
        where: { schoolId, sectionId: { in: candidateIds } },
        select: { sectionId: true }
      })
      : [];
    const sectionsWithJoinRows = new Set(existingSectionLinks.map(l => l.sectionId));
    for (const sec of candidateSections) {
      if (!sectionsWithJoinRows.has(sec.id)) {
        classTeacherSectionIds.add(sec.id);
        classTeacherClassIds.add(sec.classId);
        sectionIds.add(sec.id);
      }
    }
  }

  // Never let whole-class access override a section-level class-teacher scope
  for (const classId of classTeacherClassIds) {
    if (!subjectClassIdSet.has(classId)) wholeClassIds.delete(classId);
  }

  return {
    staffProfile,
    wholeClassIds,
    sectionIds,
    classTeacherSectionIds,
    classTeacherWholeClassIds
  };
}

/**
 * Verifies if a teacher has access to a specific class.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - User UUID
 * @param {string} classId - Class UUID
 * @returns {Promise<{ allowed: boolean, allowedSectionIds: Set<string>|null }>}
 */
export async function verifyTeacherClassAccess(schoolId, userId, classId) {
  const { staffProfile, wholeClassIds, sectionIds } = await getTeacherAssignments(schoolId, userId);
  if (!staffProfile) {
    return { allowed: false, allowedSectionIds: null };
  }

  if (wholeClassIds.has(classId)) {
    return { allowed: true, allowedSectionIds: null };
  }

  if (sectionIds.size > 0) {
    const matchingSections = await prisma.section.findMany({
      where: { schoolId, classId, id: { in: Array.from(sectionIds) } },
      select: { id: true }
    });
    if (matchingSections.length > 0) {
      return {
        allowed: true,
        allowedSectionIds: new Set(matchingSections.map(s => s.id))
      };
    }
  }

  return { allowed: false, allowedSectionIds: null };
}

/**
 * Verifies whether a teacher is a CLASS TEACHER for the target class/section.
 * Subject-only assignments never grant access here.
 *
 * @param {string} schoolId
 * @param {string} userId
 * @param {string|null} [classId=null]
 * @param {string|null} [sectionId=null]
 * @returns {Promise<{ allowed: boolean, sectionIds: Set<string>, wholeClassIds: Set<string>, allowedSectionIds: Set<string>|null }>}
 */
export async function verifyTeacherClassTeacherAccess(schoolId, userId, classId = null, sectionId = null) {
  const { staffProfile, classTeacherSectionIds, classTeacherWholeClassIds } = await getTeacherAssignments(schoolId, userId);
  if (!staffProfile) {
    return {
      allowed: false,
      sectionIds: new Set(),
      wholeClassIds: new Set(),
      allowedSectionIds: new Set()
    };
  }

  if (sectionId) {
    let sectionAllowed =
      classTeacherSectionIds.has(sectionId) ||
      Boolean(classId && classTeacherWholeClassIds.has(classId));

    if (sectionAllowed && classId && prisma.section?.findFirst) {
      const sec = await prisma.section.findFirst({
        where: { id: sectionId, classId, schoolId },
        select: { id: true }
      });
      if (!sec) sectionAllowed = false;
    }

    return {
      allowed: sectionAllowed,
      sectionIds: classTeacherSectionIds,
      wholeClassIds: classTeacherWholeClassIds,
      allowedSectionIds: sectionAllowed ? new Set([sectionId]) : new Set()
    };
  }

  if (classId) {
    if (classTeacherWholeClassIds.has(classId)) {
      return {
        allowed: true,
        sectionIds: classTeacherSectionIds,
        wholeClassIds: classTeacherWholeClassIds,
        allowedSectionIds: null
      };
    }

    if (classTeacherSectionIds.size > 0) {
      const matchingSections = await prisma.section.findMany({
        where: { schoolId, classId, id: { in: Array.from(classTeacherSectionIds) } },
        select: { id: true }
      });
      if (matchingSections.length > 0) {
        return {
          allowed: true,
          sectionIds: classTeacherSectionIds,
          wholeClassIds: classTeacherWholeClassIds,
          allowedSectionIds: new Set(matchingSections.map(s => s.id))
        };
      }
    }

    return {
      allowed: false,
      sectionIds: classTeacherSectionIds,
      wholeClassIds: classTeacherWholeClassIds,
      allowedSectionIds: new Set()
    };
  }

  const hasAny = classTeacherSectionIds.size > 0 || classTeacherWholeClassIds.size > 0;
  return {
    allowed: hasAny,
    sectionIds: classTeacherSectionIds,
    wholeClassIds: classTeacherWholeClassIds,
    allowedSectionIds: classTeacherSectionIds
  };
}

/**
 * Finds the class-level class teachers of the given classes: staff whose primary assignment
 * (customData.assignments.assignedClassId) is the CLASS itself, i.e. "XI - A, XI - B (CLASS)".
 * Teachers who head a single section (their customData points at a section id) are not included.
 *
 * @returns {Promise<{ byClass: Map<string, Array<{id: string, name: string}>>, sectionOwned: Set<string> }>}
 */
async function findClassLevelTeachers(schoolId, classes = []) {
  const byClass = new Map();
  const sectionOwned = new Set();
  const classIds = (classes || []).map((c) => c.id).filter(Boolean);
  if (classIds.length === 0 || !prisma.staffProfile?.findMany) return { byClass, sectionOwned };

  // Sections that have their own class teacher are not shared class-level sections
  const allSections = prisma.section?.findMany
    ? await prisma.section.findMany({
      where: { schoolId, classId: { in: classIds } },
      select: { id: true, classId: true, classTeacherId: true }
    })
    : [];
  for (const sec of allSections) {
    if (sec.classTeacherId) sectionOwned.add(sec.id);
  }

  const staff = await prisma.staffProfile.findMany({
    where: {
      schoolId,
      OR: classIds.map((id) => ({
        customData: { path: ['assignments', 'assignedClassId'], equals: id }
      }))
    },
    select: { id: true, name: true, status: true, customData: true }
  });

  for (const st of (staff || [])) {
    if (st.status && String(st.status).toLowerCase() === 'inactive') continue;
    const classId = st.customData?.assignments?.assignedClassId;
    if (!classId) continue;
    if (!byClass.has(classId)) byClass.set(classId, []);
    byClass.get(classId).push({ id: st.id, name: st.name });
  }
  for (const list of byClass.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return { byClass, sectionOwned };
}

/**
 * Retrieves classes and sections assigned to the logged-in teacher.
 * If the user is an admin/superadmin, returns all classes for the tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} actor - Authenticated user context ({ id, systemRole, schoolId })
 * @param {Object} [query={}] - Optional query filters
 * @returns {Promise<Array>}
 */
export async function getMyTeacherClasses(schoolId, actor, query = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve classes');
  }

  // Admin-panel roles see all classes, like an administrator
  const isTeacher =
    (actor?.systemRole === SYSTEM_ROLES.TEACHER || actor?.systemRole === SYSTEM_ROLES.STAFF) &&
    !hasAdminPanelScope(actor);

  // Non-teachers (e.g. Admins, SuperAdmins, Principals) see all classes
  if (!isTeacher) {
    const { classes } = await listClasses(schoolId, query);
    return classes;
  }

  const actorUserId = actor?.id || actor?.userId;
  const assignments = await getTeacherAssignments(schoolId, actorUserId);
  const { staffProfile, classTeacherSectionIds, classTeacherWholeClassIds } = assignments;
  let { wholeClassIds, sectionIds } = assignments;

  // Check if teacher is a coordinator (coordinators manage all classes assigned under them)
  const userRoleAssignments = prisma.userRoleAssignment?.findMany
    ? await prisma.userRoleAssignment.findMany({
      where: { schoolId, userId: actorUserId },
      include: { schoolRole: true }
    })
    : [];
  const isCoordinator = userRoleAssignments.some(ra => {
    const slug = ra.schoolRole?.slug?.toLowerCase() || '';
    const name = ra.schoolRole?.name?.toLowerCase() || '';
    return slug.includes('coordinator') || slug.includes('co-ordinator') ||
      name.includes('coordinator') || name.includes('co-ordinator');
  });

  // classTeacherOnly=true -> only the class/section(s) this teacher is CLASS TEACHER of
  // (Class Dashboard / Attendance / Grades / Noticeboard). Falls back to the normal scope when the
  // teacher is not the class teacher of any class/section.
  // Exception: Grade Coordinators manage all classes assigned under them!
  if (
    String(query.classTeacherOnly) === 'true' &&
    (classTeacherSectionIds.size > 0 || classTeacherWholeClassIds.size > 0) &&
    !isCoordinator
  ) {
    wholeClassIds = new Set(classTeacherWholeClassIds);
    sectionIds = new Set(classTeacherSectionIds);
  }

  if (!staffProfile || (wholeClassIds.size === 0 && sectionIds.size === 0)) {
    return [];
  }

  // Find parent classes for any section-level assignments
  let sectionClassIds = new Set();
  if (sectionIds.size > 0) {
    const sectionRecords = await prisma.section.findMany({
      where: { schoolId, id: { in: Array.from(sectionIds) } },
      select: { id: true, classId: true }
    });
    sectionClassIds = new Set(sectionRecords.map(s => s.classId));
  }

  const targetClassIds = Array.from(new Set([...wholeClassIds, ...sectionClassIds]));
  if (targetClassIds.length === 0) {
    return [];
  }

  const classes = await prisma.class.findMany({
    where: {
      schoolId,
      id: { in: targetClassIds },
      ...(query.search ? { name: { contains: query.search.trim(), mode: 'insensitive' } } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId.trim() } : {})
    },
    include: {
      category: {
        select: { id: true, name: true, displayOrder: true }
      },
      classTeacher: {
        select: {
          id: true,
          name: true,
          employeeId: true,
          designation: true,
          staffType: true,
          email: true,
          phone: true
        }
      },
      sections: {
        select: {
          id: true,
          name: true,
          classTeacherId: true,
          classTeacher: {
            select: { id: true, name: true, employeeId: true, designation: true, email: true, phone: true }
          },
          classTeachers: {
            select: {
              staff: {
                select: { id: true, name: true, employeeId: true, designation: true, email: true, phone: true }
              }
            },
            orderBy: { createdAt: 'asc' }
          },
          createdAt: true,
          updatedAt: true,
          _count: {
            select: { students: true }
          }
        },
        orderBy: { name: 'asc' }
      },
      _count: {
        select: { students: true, sections: true }
      }
    },
    orderBy: [
      { gradeLevel: 'asc' },
      { name: 'asc' }
    ]
  });

  // Class-level class teachers (several teachers can share one class, e.g. LALITHA R + DARUN C K for XI)
  const classLevelTeachersByClass = await findClassLevelTeachers(schoolId, classes);

  // Filter sections for each class according to teacher's explicit assignment scope
  for (const classRecord of classes) {
    if (!wholeClassIds.has(classRecord.id)) {
      // Teacher only has section-specific assignment for this class
      classRecord.sections = (classRecord.sections || []).filter(sec => sectionIds.has(sec.id));
      if (classRecord._count) {
        classRecord._count.sections = classRecord.sections.length;
      }
    }
    const classIsWholeTeacher = classTeacherWholeClassIds.has(classRecord.id);
    classRecord.sections = (classRecord.sections || []).map((sec) => {
      const formatted = classRepository.formatSectionTeachers(sec);
      formatted.isClassTeacher = classTeacherSectionIds.has(formatted.id) || classIsWholeTeacher;
      // Only the class teacher (or a Grade Coordinator) may mark / edit attendance.
      // Subject-only teachers get view-only access.
      formatted.canMarkAttendance = formatted.isClassTeacher || isCoordinator;

      // Merge any legacy class-level shared teachers when section has no explicit teachers yet
      if (formatted.classTeachers.length === 0 && !classLevelTeachersByClass.sectionOwned.has(formatted.id)) {
        const shared = [];
        for (const t of (classLevelTeachersByClass.byClass.get(classRecord.id) || [])) {
          if (t?.name && !shared.some((n) => n.id === t.id || n.name === t.name)) {
            shared.push({ id: t.id, name: t.name });
          }
        }
        if (shared.length > 0) {
          formatted.classTeachers = shared;
          formatted.classTeacher = formatted.classTeacher || shared[0];
        }
      }
      return formatted;
    });
    classRecord.isClassTeacher =
      classIsWholeTeacher ||
      (classRecord.sections || []).some((sec) => sec.isClassTeacher);
    classRecord.canMarkAttendance = classRecord.isClassTeacher || isCoordinator;
  }

  return classes;
}

/**
 * Lists classes with pagination, searching, and filtering.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Express request query
 * @returns {Promise<{ classes: Array, pagination: Object }>}
 */
export async function listClasses(schoolId, query = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list classes');
  }

  const paginationParams = parsePagination(query, {
    defaultSort: 'name',
    defaultOrder: 'asc'
  });

  const options = {
    search: query.search ? query.search.trim() : undefined,
    categoryId: query.categoryId ? query.categoryId.trim() : undefined,
    hasTeacher: query.hasTeacher !== undefined ? query.hasTeacher === 'true' : undefined,
    skip: paginationParams.skip,
    take: paginationParams.take,
    sort: paginationParams.sort,
    order: paginationParams.order
  };

  const [classes, total] = await Promise.all([
    classRepository.findClasses(schoolId, options),
    classRepository.countClasses(schoolId, options)
  ]);

  const pagination = buildPaginationMetadata(total, paginationParams.page, paginationParams.limit);

  return { classes, pagination };
}

/**
 * Retrieves a single class by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function getClassById(schoolId, classId, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve class');
  }

  const classRecord = await classRepository.findClassById(schoolId, classId);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  if (actor && actor.systemRole === SYSTEM_ROLES.TEACHER && !hasAdminPanelScope(actor)) {
    const authResult = await verifyTeacherClassAccess(schoolId, actor.id, classId);
    if (!authResult.allowed) {
      throw new ForbiddenError('You are not authorized to access this class');
    }
    if (authResult.allowedSectionIds && classRecord.sections) {
      classRecord.sections = classRecord.sections.filter(s => authResult.allowedSectionIds.has(s.id));
      if (classRecord._count) {
        classRecord._count.sections = classRecord.sections.length;
      }
    }
  }

  return classRecord;
}

/**
 * Creates a new class with optional default section and class teacher assignment.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Class creation payload
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function createClass(schoolId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create class');
  }

  const className = data.name.trim();

  // 1. Verify Category ownership if provided
  if (data.categoryId) {
    const category = await classRepository.findCategoryById(schoolId, data.categoryId);
    if (!category) {
      throw new RelationshipConflictError('Referenced class category does not exist in this institution');
    }
  }

  // 2. Verify StaffProfile ownership & active status if provided
  const requestedTeacherIds = Array.isArray(data.classTeacherIds)
    ? Array.from(new Set(data.classTeacherIds.filter(Boolean)))
    : (data.classTeacherId ? [data.classTeacherId] : []);

  for (const teacherId of requestedTeacherIds) {
    const staff = await classRepository.findStaffProfileById(schoolId, teacherId);
    if (!staff) {
      throw new RelationshipConflictError('Referenced staff profile does not exist in this institution');
    }
    if (staff.status && staff.status.toLowerCase() !== 'active') {
      throw new ConflictError('Cannot assign an inactive staff member as class teacher');
    }
  }

  // 3. Prevent duplicate class name within tenant
  const existingClass = await classRepository.findClassByName(schoolId, className);
  if (existingClass) {
    throw new ConflictError(`Class "${className}" already exists in this institution`);
  }

  // 4. Atomic creation with optional default section and class teacher sync
  const hasDefaultSection = Boolean(data.defaultSection && data.defaultSection.trim());
  const primaryTeacherId = requestedTeacherIds[0] || null;
  const created = await prisma.$transaction(async (tx) => {
    const createdClass = await classRepository.createClass(
      {
        schoolId,
        name: className,
        categoryId: data.categoryId || null,
        gradeLevel: data.gradeLevel !== undefined ? data.gradeLevel : null,
        classTeacherId: hasDefaultSection ? null : primaryTeacherId
      },
      tx
    );

    if (hasDefaultSection) {
      const normalizedSection = data.defaultSection.trim().toUpperCase();
      const createdSection = await classRepository.createSection(
        {
          schoolId,
          classId: createdClass.id,
          name: normalizedSection
        },
        tx
      );

      if (requestedTeacherIds.length > 0) {
        await setSectionClassTeachers(tx, schoolId, createdSection.id, requestedTeacherIds);
      }
    } else if (primaryTeacherId) {
      await classRepository.updateStaffAssignedClass(schoolId, primaryTeacherId, createdClass.id, tx);
    }

    return classRepository.findClassById(schoolId, createdClass.id, tx);
  }, { maxWait: 15000, timeout: 30000 });

  // 5. Canonical AuditLog integration (non-blocking, post-transaction)
  await createAuditLog({
    schoolId,
    entityType: 'Class',
    entityId: created.id,
    actionPerformed: `CREATE_CLASS: ${created.name}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      name: created.name,
      categoryId: created.categoryId || null,
      gradeLevel: created.gradeLevel !== null && created.gradeLevel !== undefined ? created.gradeLevel : null,
      classTeacherId: created.classTeacherId || null,
      defaultSection: data.defaultSection ? data.defaultSection.trim().toUpperCase() : null
    }
  });

  return created;
}

/**
 * Updates a class within a tenant and synchronizes class teacher assignments.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} data - Update payload
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function updateClass(schoolId, classId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update class');
  }

  const existingClass = await classRepository.findClassById(schoolId, classId);
  if (!existingClass) {
    throw new NotFoundError('Class');
  }

  const updatePayload = {};
  const modifiedFields = {};

  // 1. Name validation & duplicate check
  if (data.name !== undefined) {
    const newName = data.name.trim();
    if (newName.toLowerCase() !== existingClass.name.toLowerCase()) {
      const duplicate = await classRepository.findClassByName(schoolId, newName);
      if (duplicate && duplicate.id !== classId) {
        throw new ConflictError(`Class "${newName}" already exists in this institution`);
      }
      modifiedFields.name = { old: existingClass.name, new: newName };
    }
    updatePayload.name = newName;
  }

  // 2. Category validation
  if (data.categoryId !== undefined) {
    if (data.categoryId !== null) {
      const category = await classRepository.findCategoryById(schoolId, data.categoryId);
      if (!category) {
        throw new RelationshipConflictError('Referenced class category does not exist in this institution');
      }
      if (data.categoryId !== existingClass.categoryId) {
        modifiedFields.categoryId = { old: existingClass.categoryId, new: data.categoryId };
      }
      updatePayload.categoryId = data.categoryId;
    } else {
      if (existingClass.categoryId !== null) {
        modifiedFields.categoryId = { old: existingClass.categoryId, new: null };
      }
      updatePayload.categoryId = null;
    }
  }

  // 3. Grade Level
  if (data.gradeLevel !== undefined) {
    if (data.gradeLevel !== existingClass.gradeLevel) {
      modifiedFields.gradeLevel = { old: existingClass.gradeLevel, new: data.gradeLevel };
    }
    updatePayload.gradeLevel = data.gradeLevel;
  }

  // 4. Class Teacher validation
  //    When `sectionId` is supplied the teacher(s) are class teachers of THAT SECTION only
  //    (V-A and V-B each have their own, and multiple teachers can share a section).
  //    Without `sectionId`, the legacy whole-class assignment applies.
  let targetSection = null;
  if (data.sectionId) {
    targetSection = await classRepository.findSectionById(schoolId, classId, data.sectionId);
    if (!targetSection) {
      throw new NotFoundError('Section');
    }
  }
  const hasTeacherUpdate = data.classTeacherIds !== undefined || data.classTeacherId !== undefined;
  const isSectionTeacherUpdate = Boolean(targetSection) && hasTeacherUpdate;
  const requestedSectionTeacherIds = data.classTeacherIds !== undefined
    ? Array.from(new Set((data.classTeacherIds || []).filter(Boolean)))
    : null;

  if (isSectionTeacherUpdate && requestedSectionTeacherIds !== null) {
    for (const teacherId of requestedSectionTeacherIds) {
      const staff = await classRepository.findStaffProfileById(schoolId, teacherId);
      if (!staff) {
        throw new RelationshipConflictError('Referenced staff profile does not exist in this institution');
      }
      if (staff.status && staff.status.toLowerCase() !== 'active') {
        throw new ConflictError('Cannot assign an inactive staff member as class teacher');
      }
    }

    const oldIds = Array.isArray(targetSection.classTeachers) && targetSection.classTeachers.length > 0
      ? targetSection.classTeachers.map((t) => t.id)
      : (targetSection.classTeacherId ? [targetSection.classTeacherId] : []);
    const added = requestedSectionTeacherIds.filter((tid) => !oldIds.includes(tid));
    const removed = oldIds.filter((tid) => !requestedSectionTeacherIds.includes(tid));
    if (added.length > 0 || removed.length > 0) {
      modifiedFields.classTeacherIds = { old: oldIds, new: requestedSectionTeacherIds, added, removed };
      modifiedFields.teacherAction = added.length && removed.length ? 'REASSIGNED' : (added.length ? 'ASSIGNED' : 'REMOVED');
    }
  } else if (data.classTeacherId !== undefined) {
    if (data.classTeacherId !== null) {
      const staff = await classRepository.findStaffProfileById(schoolId, data.classTeacherId);
      if (!staff) {
        throw new RelationshipConflictError('Referenced staff profile does not exist in this institution');
      }
      if (staff.status && staff.status.toLowerCase() !== 'active') {
        throw new ConflictError('Cannot assign an inactive staff member as class teacher');
      }
      if (!isSectionTeacherUpdate) updatePayload.classTeacherId = data.classTeacherId;
    } else if (!isSectionTeacherUpdate) {
      updatePayload.classTeacherId = null;
    }

    // Determine teacher audit diff
    const oldTeacherId = isSectionTeacherUpdate ? (targetSection.classTeacherId || null) : existingClass.classTeacherId;
    const newTeacherId = data.classTeacherId;
    if (newTeacherId && !oldTeacherId) {
      modifiedFields.classTeacherId = { old: null, new: newTeacherId };
      modifiedFields.teacherAction = 'ASSIGNED';
    } else if (!newTeacherId && oldTeacherId) {
      modifiedFields.classTeacherId = { old: oldTeacherId, new: null };
      modifiedFields.teacherAction = 'REMOVED';
    } else if (newTeacherId && oldTeacherId && newTeacherId !== oldTeacherId) {
      modifiedFields.classTeacherId = { old: oldTeacherId, new: newTeacherId };
      modifiedFields.teacherAction = 'REASSIGNED';
    }
  }

  // 5. Execute transactional update with teacher synchronization
  const updated = await prisma.$transaction(async (tx) => {
    if (isSectionTeacherUpdate) {
      if (requestedSectionTeacherIds !== null) {
        await setSectionClassTeachers(tx, schoolId, targetSection.id, requestedSectionTeacherIds);
      } else if (data.classTeacherId) {
        await addSectionClassTeacher(tx, schoolId, targetSection.id, data.classTeacherId);
      } else {
        await setSectionClassTeacher(tx, schoolId, targetSection.id, null);
      }
    } else if (data.classTeacherId !== undefined) {
      const oldTeacherId = existingClass.classTeacherId;
      const newTeacherId = data.classTeacherId;

      if (newTeacherId && newTeacherId !== oldTeacherId) {
        // 1. Fetch current staff state inside transaction (with lock)
        const staff = await classRepository.findStaffProfileById(schoolId, newTeacherId, tx);

        // 2. If staff was assigned to another class (via assignedClassId), clear that class
        if (staff?.assignedClassId && staff.assignedClassId !== classId) {
          await classRepository.clearClassTeacherOnClass(schoolId, staff.assignedClassId, tx);
        }

        // 3. Clear any other class that had this new teacher assigned via classTeacherId
        const prevClassForNewTeacher = await classRepository.findClassByClassTeacherId(schoolId, newTeacherId, tx);
        if (prevClassForNewTeacher && prevClassForNewTeacher.id !== classId) {
          await classRepository.clearClassTeacherOnClass(schoolId, prevClassForNewTeacher.id, tx);
        }

        // 4. Clear previous teacher's assignedClassId if exists
        if (oldTeacherId) {
          await classRepository.updateStaffAssignedClass(schoolId, oldTeacherId, null, tx);
        }

        // 5. Assign new teacher
        await classRepository.updateStaffAssignedClass(schoolId, newTeacherId, classId, tx);
      } else if (newTeacherId === null && oldTeacherId) {
        // Teacher unassignment
        await classRepository.updateStaffAssignedClass(schoolId, oldTeacherId, null, tx);
      }
    }

    await classRepository.updateClass(schoolId, classId, updatePayload, tx);

    return classRepository.findClassById(schoolId, classId, tx);
  }, { maxWait: 15000, timeout: 30000 });

  // 6. Canonical AuditLog integration (non-blocking, post-transaction)
  if (Object.keys(modifiedFields).length > 0) {
    await createAuditLog({
      schoolId,
      entityType: 'Class',
      entityId: classId,
      actionPerformed: `UPDATE_CLASS: ${updated.name}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields
    });
  }

  return updated;
}

/**
 * Deletes a class within a tenant after verifying all blocking dependencies.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<void>}
 */
export async function deleteClass(schoolId, classId, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete class');
  }

  const existingClass = await classRepository.findClassById(schoolId, classId);
  if (!existingClass) {
    throw new NotFoundError('Class');
  }

  // Safe transactional deletion with student unassignment and cascade cleanup
  try {
    await prisma.$transaction(async (tx) => {
      // 1. Unassign all students currently assigned to this class
      if (tx.student?.updateMany) {
        await tx.student.updateMany({
          where: { schoolId, classId },
          data: { classId: null, sectionId: null }
        });
      }

      // 2. Clear class teacher links on StaffProfile & SectionClassTeacher if any
      const classSectionLinks = tx.sectionClassTeacher?.findMany
        ? await tx.sectionClassTeacher.findMany({
          where: { schoolId, section: { classId } },
          select: { staffId: true }
        })
        : [];
      const affectedStaffIds = Array.from(new Set(classSectionLinks.map((l) => l.staffId).filter(Boolean)));
      if (tx.sectionClassTeacher?.deleteMany && affectedStaffIds.length > 0) {
        await tx.sectionClassTeacher.deleteMany({
          where: { schoolId, section: { classId } }
        });
      }

      if (tx.staffProfile?.updateMany) {
        await tx.staffProfile.updateMany({
          where: { schoolId, assignedClassId: classId },
          data: { assignedClassId: null }
        });
      }

      if (existingClass.classTeacherId) {
        await classRepository.updateStaffAssignedClass(schoolId, existingClass.classTeacherId, null, tx);
      }

      // 7. Delete child sections (will happen below), first note affectedStaffIds to re-sync after sections are gone
      // Re-sync affected staff after deleting sections below

      // 3. Clean up exam assessment grades & assessments for this class
      if (tx.assessmentGrade?.deleteMany) {
        await tx.assessmentGrade.deleteMany({
          where: {
            schoolId,
            assessment: { classId }
          }
        });
      }
      if (tx.assessment?.deleteMany) {
        await tx.assessment.deleteMany({
          where: { schoolId, classId }
        });
      }

      // 4. Clean up attendance records & attendance sessions for this class
      if (tx.attendanceRecord?.deleteMany) {
        await tx.attendanceRecord.deleteMany({
          where: {
            schoolId,
            session: { classId }
          }
        });
      }
      if (tx.attendanceSession?.deleteMany) {
        await tx.attendanceSession.deleteMany({
          where: { schoolId, classId }
        });
      }

      // 5. Clean up absentee flags, homework, timetable, lesson plans, academic resources
      if (tx.absenteeFlag?.deleteMany) {
        await tx.absenteeFlag.deleteMany({
          where: { schoolId, classId }
        });
      }

      if (tx.homeworkSubmission?.deleteMany) {
        await tx.homeworkSubmission.deleteMany({
          where: {
            schoolId,
            homework: { classId }
          }
        });
      }
      if (tx.homeworkAssignment?.deleteMany) {
        await tx.homeworkAssignment.deleteMany({
          where: { schoolId, classId }
        });
      }

      if (tx.timetablePeriod?.deleteMany) {
        await tx.timetablePeriod.deleteMany({
          where: { schoolId, classId }
        });
      }

      if (tx.lessonPlan?.deleteMany) {
        await tx.lessonPlan.deleteMany({
          where: { schoolId, classId }
        });
      }

      if (tx.academicResource?.deleteMany) {
        await tx.academicResource.deleteMany({
          where: { schoolId, classId }
        });
      }

      // 6. Clean up invoices referencing fee structures for this class, then fee structures
      if (tx.invoice?.deleteMany) {
        await tx.invoice.deleteMany({
          where: {
            schoolId,
            feeStructure: { classId }
          }
        });
      }
      if (tx.feeStructure?.deleteMany) {
        await tx.feeStructure.deleteMany({
          where: { schoolId, classId }
        });
      }

      // 7. Delete child sections
      await classRepository.deleteSectionsByClassId(schoolId, classId, tx);

      for (const sid of affectedStaffIds) {
        await syncStaffLegacyAssignments(tx, schoolId, sid);
      }

      // 8. Delete the class
      await classRepository.deleteClass(schoolId, classId, tx);
    }, { maxWait: 15000, timeout: 30000 });
  } catch (error) {
    if (error.code === 'P2003') {
      throw new ConflictError('Cannot delete class because related records depend on it');
    }
    throw error;
  }

  // Canonical AuditLog integration (non-blocking, post-transaction)
  await createAuditLog({
    schoolId,
    entityType: 'Class',
    entityId: classId,
    actionPerformed: `DELETE_CLASS: ${existingClass.name}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      deletedClass: {
        id: existingClass.id,
        name: existingClass.name,
        gradeLevel: existingClass.gradeLevel,
        categoryId: existingClass.categoryId
      },
      deletedSectionsCount: existingClass.sections ? existingClass.sections.length : 0,
      unlinkedTeacherId: existingClass.classTeacherId || null
    }
  });
}

/**
 * Lists all sections for a class.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @returns {Promise<Array>}
 */
export async function listSections(schoolId, classId) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list sections');
  }

  const classRecord = await classRepository.findClassById(schoolId, classId);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  return classRepository.findSectionsByClassId(schoolId, classId);
}

/**
 * Creates a section within a class.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} data - Section creation payload
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function createSection(schoolId, classId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create section');
  }

  const classRecord = await classRepository.findClassById(schoolId, classId);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  const sectionName = data.name.trim().toUpperCase();

  const existingSection = await classRepository.findSectionByName(schoolId, classId, sectionName);
  if (existingSection) {
    throw new ConflictError(`Section "${sectionName}" already exists in this class`);
  }

  const createdSection = await classRepository.createSection({
    schoolId,
    classId,
    name: sectionName
  });

  // Canonical AuditLog integration (non-blocking, post-mutation)
  await createAuditLog({
    schoolId,
    entityType: 'Section',
    entityId: createdSection.id,
    actionPerformed: `CREATE_SECTION: ${classRecord.name} - Section ${createdSection.name}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      classId,
      className: classRecord.name,
      name: createdSection.name
    }
  });

  return createdSection;
}

/**
 * Updates a section within a class.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} data - Update payload
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function updateSection(schoolId, classId, sectionId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update section');
  }

  const classRecord = await classRepository.findClassById(schoolId, classId);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  const section = await classRepository.findSectionById(schoolId, classId, sectionId);
  if (!section) {
    throw new NotFoundError('Section');
  }

  const newName = data.name.trim().toUpperCase();
  let nameChanged = false;
  if (newName !== section.name) {
    const duplicate = await classRepository.findSectionByName(schoolId, classId, newName);
    if (duplicate && duplicate.id !== sectionId) {
      throw new ConflictError(`Section "${newName}" already exists in this class`);
    }
    nameChanged = true;
  }

  const updatedSection = await classRepository.updateSection(schoolId, sectionId, { name: newName });

  if (nameChanged) {
    await createAuditLog({
      schoolId,
      entityType: 'Section',
      entityId: sectionId,
      actionPerformed: `UPDATE_SECTION: ${classRecord.name} - Section ${newName}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        classId,
        className: classRecord.name,
        name: {
          old: section.name,
          new: newName
        }
      }
    });
  }

  return updatedSection;
}

/**
 * Deletes a section within a class after verifying all blocking dependencies.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<void>}
 */
export async function deleteSection(schoolId, classId, sectionId, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete section');
  }

  const classRecord = await classRepository.findClassById(schoolId, classId);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  const section = await classRepository.findSectionById(schoolId, classId, sectionId);
  if (!section) {
    throw new NotFoundError('Section');
  }

  try {
    await prisma.$transaction(async (tx) => {
      // 1. Unassign students from this section (retaining their classId)
      if (tx.student?.updateMany) {
        await tx.student.updateMany({
          where: { schoolId, sectionId },
          data: { sectionId: null }
        });
      }

      // 2. Clean up assessment grades & assessments for this section
      if (tx.assessmentGrade?.deleteMany) {
        await tx.assessmentGrade.deleteMany({
          where: {
            schoolId,
            assessment: { sectionId }
          }
        });
      }
      if (tx.assessment?.deleteMany) {
        await tx.assessment.deleteMany({
          where: { schoolId, sectionId }
        });
      }

      // 3. Clean up attendance records & attendance sessions for this section
      if (tx.attendanceRecord?.deleteMany) {
        await tx.attendanceRecord.deleteMany({
          where: {
            schoolId,
            session: { sectionId }
          }
        });
      }
      if (tx.attendanceSession?.deleteMany) {
        await tx.attendanceSession.deleteMany({
          where: { schoolId, sectionId }
        });
      }

      // 4. Clean up timetable periods for this section
      if (tx.timetablePeriod?.deleteMany) {
        await tx.timetablePeriod.deleteMany({
          where: { schoolId, sectionId }
        });
      }

      // 5. Release all of the section's class teachers (re-syncs their legacy assignments + class head teacher)
      const hasSectionLinks = Boolean(
        section.classTeacherId || (Array.isArray(section.classTeachers) && section.classTeachers.length > 0)
      );
      if (hasSectionLinks && tx.sectionClassTeacher?.findMany) {
        await setSectionClassTeachers(tx, schoolId, sectionId, []);
      } else if (section.classTeacherId && tx.section?.findFirst) {
        await setSectionClassTeacher(tx, schoolId, sectionId, null);
      }

      // 6. Delete the section
      await classRepository.deleteSection(schoolId, sectionId, tx);
    }, { maxWait: 15000, timeout: 30000 });
  } catch (error) {
    if (error.code === 'P2003') {
      throw new ConflictError('Cannot delete section because related records depend on it');
    }
    throw error;
  }

  // Canonical AuditLog integration (non-blocking, post-mutation)
  await createAuditLog({
    schoolId,
    entityType: 'Section',
    entityId: sectionId,
    actionPerformed: `DELETE_SECTION: ${classRecord.name} - Section ${section.name}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      deletedSection: {
        id: section.id,
        classId: classRecord.id,
        name: section.name
      }
    }
  });
}

/**
 * High-performance bulk import for classes, sections, and categories.
 * Executes all lookups and creations inside a single database transaction.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Array<{ className: string, section: string, category?: string }>} rows
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<{ addedCount: number, skippedCount: number, categoryCreationCount: number, failedCount: number, errors: Array }>}
 */
export async function bulkImportClasses(schoolId, rows = [], actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required for bulk import');
  }

  let addedCount = 0;
  let skippedCount = 0;
  let categoryCreationCount = 0;
  let failedCount = 0;
  const errors = [];

  await prisma.$transaction(
    async (tx) => {
      // 1. Fetch existing categories
      const existingCategories = await findCategoriesRepo(schoolId, tx);
      const categoryMap = new Map(existingCategories.map(c => [c.name.trim().toLowerCase(), c.id]));

      // 2. Fetch existing classes with sections for tenant
      const existingClasses = await classRepository.findClasses(schoolId, { take: 1000 }, tx);
      const classMap = new Map();
      for (const cls of existingClasses) {
        classMap.set(cls.name.trim().toLowerCase(), {
          id: cls.id,
          name: cls.name,
          categoryId: cls.categoryId,
          sections: cls.sections ? cls.sections.map(s => s.name.trim().toUpperCase()) : []
        });
      }

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const className = String(row.className || '').trim();
        const sectionName = String(row.section || '').trim().toUpperCase();
        const categoryName = String(row.category || '').trim();

        if (!className || !sectionName) {
          skippedCount++;
          continue;
        }

        let categoryId = null;
        if (categoryName) {
          const catKey = categoryName.toLowerCase();
          if (categoryMap.has(catKey)) {
            categoryId = categoryMap.get(catKey);
          } else {
            const newCat = await createCategoryRepo({ schoolId, name: categoryName }, tx);
            categoryId = newCat.id;
            categoryMap.set(catKey, categoryId);
            categoryCreationCount++;
          }
        }

        const classKey = className.toLowerCase();
        if (classMap.has(classKey)) {
          const existingClass = classMap.get(classKey);
          const secExists = existingClass.sections.includes(sectionName);
          if (secExists) {
            skippedCount++;
          } else {
            await classRepository.createSection({
              schoolId,
              classId: existingClass.id,
              name: sectionName
            }, tx);
            existingClass.sections.push(sectionName);
            addedCount++;
          }
        } else {
          const newClass = await classRepository.createClass({
            schoolId,
            name: className,
            categoryId
          }, tx);
          await classRepository.createSection({
            schoolId,
            classId: newClass.id,
            name: sectionName
          }, tx);
          classMap.set(classKey, {
            id: newClass.id,
            name: className,
            categoryId,
            sections: [sectionName]
          });
          addedCount++;
        }
      }
    },
    {
      maxWait: 10000,
      timeout: 60000
    }
  );

  await createAuditLog({
    schoolId,
    entityType: 'Class',
    entityId: schoolId,
    actionPerformed: `BULK_IMPORT_CLASSES: Imported ${addedCount} classes/sections`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      addedCount,
      skippedCount,
      categoryCreationCount,
      totalRows: rows.length
    }
  }).catch(err => console.warn('AuditLog failed during class bulk import:', err));

  return {
    addedCount,
    skippedCount,
    categoryCreationCount,
    failedCount,
    errors
  };
}