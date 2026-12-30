import * as classRepository from './class.repository.js';
import { findCategories as findCategoriesRepo, createCategory as createCategoryRepo } from '../class-categories/category.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { liveTimetableWhere } from '../timetables/timetable-year.helper.js';
import {
  setSectionClassTeachers,
  setSectionClassTeacher,
  syncStaffLegacyAssignments
} from './section-teacher.js';
import {
  validateActiveYearStaffIds,
  setYearSectionClassTeachers,
  setYearClassTeachers
} from './year-class.helper.js';
import {
  MODULE_KEYS,
  SETUP_STATES,
  assertAcademicYearWritable,
  resolveServiceYearScope,
  ensureCurrentYearClassesInitialized,
  findSourceYearForModule,
  syncClassModuleSetupState
} from '../academic-years/year-setup.helper.js';
import {
  NotFoundError,
  ConflictError,
  RelationshipConflictError,
  TenantAccessError,
  ForbiddenError,
  ValidationError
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
 * Class-teacher assignments of the CURRENT academic year (the same tables the web Staff Directory shows).
 * Returns null when the current year has no class teachers configured at all, so that the
 * operational tables are still used for schools without year-wise data.
 */
async function getCurrentYearClassTeacherScope(schoolId, staffId) {
  if (!prisma.academicYear?.findFirst || !prisma.academicYearSection?.findMany || !prisma.academicYearClass?.findMany) {
    return null;
  }
  const year = await prisma.academicYear.findFirst({
    where: { schoolId, isCurrent: true },
    select: { id: true }
  });
  if (!year) return null;

  const args = {
    where: { schoolId, academicYearId: year.id },
    select: { classId: true, classTeacherId: true, classTeachers: { select: { staffId: true } } }
  };
  const [yearSections, yearClasses] = await Promise.all([
    prisma.academicYearSection.findMany({ ...args, select: { ...args.select, sectionId: true } }),
    prisma.academicYearClass.findMany(args)
  ]);

  const teachersOf = (row) => [row.classTeacherId, ...(row.classTeachers || []).map((t) => t.staffId)].filter(Boolean);
  if (![...(yearSections || []), ...(yearClasses || [])].some((row) => teachersOf(row).length > 0)) return null;

  const sections = new Map(); // sectionId -> classId
  const wholeClassIds = new Set();
  for (const sec of yearSections || []) {
    if (teachersOf(sec).includes(staffId)) sections.set(sec.sectionId, sec.classId);
  }
  for (const cls of yearClasses || []) {
    if (!teachersOf(cls).includes(staffId)) continue;
    const secs = (yearSections || []).filter((sec) => sec.classId === cls.classId);
    if (secs.length === 0) {
      wholeClassIds.add(cls.classId);
    } else if (!secs.some((sec) => teachersOf(sec).includes(staffId))) {
      // Class-level assignment: covers the sections that have no class teacher of their own
      for (const sec of secs) {
        if (teachersOf(sec).length === 0) sections.set(sec.sectionId, sec.classId);
      }
    }
  }
  return { sections, wholeClassIds };
}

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

  // When the current year has class teachers configured, it alone decides who is class teacher.
  // Older operational links (SectionClassTeacher, Section/Class.classTeacherId, assignedClassId) are ignored.
  const yearScope = await getCurrentYearClassTeacherScope(schoolId, staffProfile.id);

  // Source of truth for "class teacher of section X": SectionClassTeacher join table
  // (falls back to legacy Section.classTeacherId if join table is absent/empty in mocks).
  const joinLinks = !yearScope && prisma.sectionClassTeacher?.findMany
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
  const legacySections = !yearScope && prisma.section?.findMany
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
  const headedClassIds = !yearScope && Array.isArray(staffProfile.headedClasses)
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
  if (!yearScope && legacyClassLevelIds.size > 0) {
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
  const primaryAssignedUnitId = yearScope
    ? null
    : staffProfile.customData?.assignments?.assignedClassId || staffProfile.assignedClassId;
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

  // 4. Timetable periods for this staff profile (live published current year only)
  const liveTtWhere = await liveTimetableWhere(schoolId);
  const timetablePeriods = await prisma.timetablePeriod.findMany({
    where: { ...liveTtWhere, teacherId: staffProfile.id },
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

  if (yearScope) {
    for (const [sectionId, classId] of yearScope.sections) {
      sectionIds.add(sectionId);
      classTeacherSectionIds.add(sectionId);
      classTeacherClassIds.add(classId);
    }
    for (const classId of yearScope.wholeClassIds) {
      wholeClassIds.add(classId);
      classTeacherWholeClassIds.add(classId);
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
    classTeacherWholeClassIds,
    fromYearTables: Boolean(yearScope)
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
export async function getMyTeacherClasses(schoolId, actor, query = {}, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve classes');
  }

  // Admin-panel roles see all classes, like an administrator
  const isTeacher =
    (actor?.systemRole === SYSTEM_ROLES.TEACHER || actor?.systemRole === SYSTEM_ROLES.STAFF) &&
    !hasAdminPanelScope(actor);

  // Non-teachers (e.g. Admins, SuperAdmins, Principals) see all classes
  if (!isTeacher) {
    const { classes } = await listClasses(schoolId, query, explicitYear);
    return classes;
  }

  // When called for a non-current year via academic-year selector, use year-scoped teacher links
  if (explicitYear?.id && !explicitYear.isCurrent && prisma.academicYearClass?.findMany) {
    const actorUserId = actor?.id || actor?.userId;
    const staffProfile = await prisma.staffProfile.findFirst({
      where: { schoolId, userId: actorUserId },
      select: { id: true }
    });
    if (!staffProfile) return [];

    const [secLinks, clsLinks] = await Promise.all([
      prisma.academicYearSectionTeacher.findMany({
        where: { schoolId, academicYearId: explicitYear.id, staffId: staffProfile.id },
        select: { sectionId: true, yearSection: { select: { classId: true } } }
      }),
      prisma.academicYearClassTeacher.findMany({
        where: { schoolId, academicYearId: explicitYear.id, staffId: staffProfile.id },
        select: { classId: true }
      })
    ]);

    const mySecIds = new Set(secLinks.map((l) => l.sectionId));
    const myWholeClassIds = new Set(clsLinks.map((l) => l.classId));
    const myClassIds = Array.from(new Set([...myWholeClassIds, ...secLinks.map((l) => l.yearSection?.classId).filter(Boolean)]));
    if (myClassIds.length === 0) return [];

    const yearClasses = await classRepository.findYearClasses(
      schoolId,
      explicitYear.id,
      {
        search: query.search ? query.search.trim() : undefined,
        categoryId: query.categoryId ? query.categoryId.trim() : undefined
      },
      false
    );

    return yearClasses
      .filter((c) => myClassIds.includes(c.id))
      .map((c) => {
        const isWhole = myWholeClassIds.has(c.id);
        const sections = (c.sections || [])
          .filter((s) => isWhole || mySecIds.has(s.id))
          .map((s) => ({
            ...s,
            isClassTeacher: isWhole || mySecIds.has(s.id),
            canMarkAttendance: false // past/upcoming non-current years are view-only for attendance
          }));
        return {
          ...c,
          sections,
          _count: { ...(c._count || {}), sections: sections.length },
          isClassTeacher: isWhole || sections.some((s) => s.isClassTeacher),
          canMarkAttendance: false
        };
      });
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

  // Filter classes to those enabled in current academic year when year tables exist
  if (explicitYear?.id && prisma.academicYearClass?.findMany) {
    await ensureCurrentYearClassesInitialized(schoolId, explicitYear);
    const yearClasses = await classRepository.findYearClasses(
      schoolId,
      explicitYear.id,
      {
        search: query.search ? query.search.trim() : undefined,
        categoryId: query.categoryId ? query.categoryId.trim() : undefined
      },
      true
    );
    const yearMap = new Map(yearClasses.map((yc) => [yc.id, yc]));
    const scoped = [];
    for (const cls of classes) {
      const yc = yearMap.get(cls.id);
      if (!yc) continue;
      const yearSecMap = new Map((yc.sections || []).map((ys) => [ys.id, ys]));
      cls.name = yc.name;
      cls.categoryId = yc.categoryId;
      cls.category = yc.category;
      cls.sections = (cls.sections || [])
        .filter((s) => yearSecMap.has(s.id))
        .map((s) => {
          const ys = yearSecMap.get(s.id);
          return {
            ...s,
            name: ys.name,
            classTeachers: ys.classTeachers?.length
              ? ys.classTeachers
              : (assignments.fromYearTables ? (yc.classTeachers || []) : s.classTeachers),
            classTeacher: assignments.fromYearTables
              ? (ys.classTeacher || yc.classTeachers?.[0] || null)
              : (ys.classTeacher || s.classTeacher)
          };
        });
      if (cls._count) cls._count.sections = cls.sections.length;
      scoped.push(cls);
    }
    return scoped;
  }

  return classes;
}

/**
 * Computes academic-year setup state, missing teacher counts, and carry-forward readiness for Class List.
 */
export async function getClassYearSetup(schoolId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve class setup status');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) {
    throw new NotFoundError('AcademicYear');
  }

  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  const [yearClasses, setupRow, sourceYear] = await Promise.all([
    classRepository.findYearClasses(schoolId, targetYear.id, { take: 1000 }, Boolean(targetYear.isCurrent)),
    prisma.academicYearModuleSetup.findFirst({
      where: { schoolId, academicYearId: targetYear.id, moduleKey: MODULE_KEYS.CLASSES }
    }),
    findSourceYearForModule(schoolId, targetYear, MODULE_KEYS.CLASSES)
  ]);

  let totalUnits = 0;
  let assignedUnits = 0;
  let totalSections = 0;
  const missingAssignments = [];

  for (const cls of yearClasses) {
    const secs = cls.sections || [];
    if (secs.length > 0) {
      totalSections += secs.length;
      for (const sec of secs) {
        totalUnits++;
        const hasTeacher = (sec.classTeachers && sec.classTeachers.length > 0) || Boolean(sec.classTeacherId);
        if (hasTeacher) {
          assignedUnits++;
        } else {
          missingAssignments.push({
            classId: cls.id,
            className: cls.name,
            sectionId: sec.id,
            sectionName: sec.name,
            suggestedTeacherIds: sec.suggestedTeacherIds || [],
            suggestedTeachers: sec.suggestedTeachers || []
          });
        }
      }
    } else {
      totalUnits++;
      const hasTeacher = (cls.classTeachers && cls.classTeachers.length > 0) || Boolean(cls.classTeacherId);
      if (hasTeacher) {
        assignedUnits++;
      } else {
        missingAssignments.push({
          classId: cls.id,
          className: cls.name,
          sectionId: null,
          sectionName: null,
          suggestedTeacherIds: cls.suggestedTeacherIds || [],
          suggestedTeachers: cls.suggestedTeachers || []
        });
      }
    }
  }

  const totalClasses = yearClasses.length;
  const unassignedUnits = Math.max(totalUnits - assignedUnits, 0);

  let status = SETUP_STATES.NOT_CONFIGURED;
  if (totalClasses === 0) {
    status = sourceYear ? SETUP_STATES.SETUP_REQUIRED : SETUP_STATES.NOT_CONFIGURED;
  } else if (unassignedUnits > 0) {
    status = SETUP_STATES.PARTIALLY_CONFIGURED;
  } else if (setupRow?.status === SETUP_STATES.COMPLETED || targetYear.isCurrent) {
    status = SETUP_STATES.COMPLETED;
  } else {
    status = SETUP_STATES.PARTIALLY_CONFIGURED;
  }

  return {
    academicYear: targetYear,
    setup: {
      status,
      totalClasses,
      totalSections,
      totalUnits,
      assignedUnits,
      unassignedUnits,
      missingAssignments,
      sourceYear,
      carriedFromYearId: setupRow?.carriedFromYearId || null,
      carriedAt: setupRow?.carriedAt || null,
      completedAt: status === SETUP_STATES.COMPLETED ? (setupRow?.completedAt || null) : null,
      canComplete: targetYear.status !== 'CLOSED' && totalClasses > 0 && unassignedUnits === 0 && status !== SETUP_STATES.COMPLETED,
      isReadOnly: targetYear.status === 'CLOSED'
    }
  };
}

/**
 * Carries forward Classes, Sections, and Categories from a previous/source academic year
 * into an unconfigured target academic year without copying students or confirming teachers.
 */
export async function carryForwardClasses(schoolId, data = {}, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to carry forward classes');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  const includeSuggestions = data?.includeTeacherSuggestions !== false;

  const summary = await prisma.$transaction(async (tx) => {
    const existingCount = await tx.academicYearClass.count({
      where: { schoolId, academicYearId: targetYear.id }
    });
    if (existingCount > 0) {
      throw new ConflictError(`Classes and sections are already configured for academic year ${targetYear.label}`);
    }

    const sourceYear = await findSourceYearForModule(
      schoolId,
      targetYear,
      MODULE_KEYS.CLASSES,
      data?.sourceAcademicYearId || null,
      tx
    );
    if (!sourceYear) {
      throw new ValidationError('No source academic year with configured classes was found to carry forward');
    }

    const [sourceClasses, activeStaff] = await Promise.all([
      tx.academicYearClass.findMany({
        where: { schoolId, academicYearId: sourceYear.id },
        include: {
          class: { select: { id: true, name: true, gradeLevel: true } },
          classTeachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } },
          sections: {
            include: {
              section: { select: { id: true, name: true } },
              classTeachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
            }
          }
        }
      }),
      tx.staffProfile.findMany({
        where: { schoolId, status: { equals: 'Active', mode: 'insensitive' } },
        select: { id: true }
      })
    ]);

    const activeStaffSet = new Set(activeStaff.map((s) => s.id));

    for (const srcCls of sourceClasses) {
      const clsSuggestions = includeSuggestions && srcCls.sections.length === 0
        ? Array.from(new Set([
          ...srcCls.classTeachers.map((t) => t.staffId),
          ...(srcCls.classTeacherId ? [srcCls.classTeacherId] : [])
        ])).filter((id) => activeStaffSet.has(id))
        : [];

      const createdYearClass = await tx.academicYearClass.create({
        data: {
          schoolId,
          academicYearId: targetYear.id,
          classId: srcCls.classId,
          name: srcCls.name || srcCls.class?.name || null,
          categoryId: srcCls.categoryId || null,
          gradeLevel: srcCls.gradeLevel ?? srcCls.class?.gradeLevel ?? null,
          classTeacherId: null,
          suggestedTeacherIds: clsSuggestions,
          carriedFromYearId: sourceYear.id
        }
      });

      for (const srcSec of srcCls.sections) {
        const secSuggestions = includeSuggestions
          ? Array.from(new Set([
            ...srcSec.classTeachers.map((t) => t.staffId),
            ...(srcSec.classTeacherId ? [srcSec.classTeacherId] : [])
          ])).filter((id) => activeStaffSet.has(id))
          : [];

        await tx.academicYearSection.create({
          data: {
            schoolId,
            academicYearId: targetYear.id,
            yearClassId: createdYearClass.id,
            classId: srcCls.classId,
            sectionId: srcSec.sectionId,
            name: srcSec.name || srcSec.section?.name || null,
            classTeacherId: null,
            suggestedTeacherIds: secSuggestions
          }
        });
      }
    }

    await tx.academicYearModuleSetup.upsert({
      where: {
        schoolId_academicYearId_moduleKey: {
          schoolId,
          academicYearId: targetYear.id,
          moduleKey: MODULE_KEYS.CLASSES
        }
      },
      create: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.CLASSES,
        status: SETUP_STATES.PARTIALLY_CONFIGURED,
        carriedFromYearId: sourceYear.id,
        carriedAt: new Date()
      },
      update: {
        status: SETUP_STATES.PARTIALLY_CONFIGURED,
        carriedFromYearId: sourceYear.id,
        carriedAt: new Date(),
        completedAt: null,
        completedById: null
      }
    });

    return {
      sourceYear,
      carriedClasses: sourceClasses.length,
      carriedSections: sourceClasses.reduce((sum, c) => sum + c.sections.length, 0)
    };
  }, { maxWait: 15000, timeout: 30000 });

  await createAuditLog({
    schoolId,
    entityType: 'AcademicYear',
    entityId: targetYear.id,
    actionPerformed: `CARRY_FORWARD_CLASSES: ${summary.sourceYear.label} -> ${targetYear.label}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      sourceYearId: summary.sourceYear.id,
      sourceYearLabel: summary.sourceYear.label,
      targetYearId: targetYear.id,
      targetYearLabel: targetYear.label,
      carriedClasses: summary.carriedClasses,
      carriedSections: summary.carriedSections
    }
  });

  return getClassYearSetup(schoolId, targetYear);
}

/**
 * Marks Class List setup for the selected academic year as COMPLETED after validation.
 * Never activates the academic year automatically.
 */
export async function completeClassYearSetup(schoolId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to complete class setup');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  const currentSummary = await getClassYearSetup(schoolId, targetYear);
  const { totalClasses, unassignedUnits } = currentSummary.setup;

  if (totalClasses === 0) {
    throw new ValidationError('Add or carry forward at least one class before marking setup as completed.');
  }
  if (unassignedUnits > 0) {
    throw new ConflictError(`Cannot mark Class List setup as completed while ${unassignedUnits} class/section(s) still need teacher assignments.`);
  }

  await prisma.academicYearModuleSetup.upsert({
    where: {
      schoolId_academicYearId_moduleKey: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.CLASSES
      }
    },
    create: {
      schoolId,
      academicYearId: targetYear.id,
      moduleKey: MODULE_KEYS.CLASSES,
      status: SETUP_STATES.COMPLETED,
      completedAt: new Date(),
      completedById: actor?.id || actor?.userId || null
    },
    update: {
      status: SETUP_STATES.COMPLETED,
      completedAt: new Date(),
      completedById: actor?.id || actor?.userId || null
    }
  });

  await createAuditLog({
    schoolId,
    entityType: 'AcademicYear',
    entityId: targetYear.id,
    actionPerformed: `COMPLETE_CLASS_YEAR_SETUP: ${targetYear.label}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      label: targetYear.label,
      totalClasses,
      totalSections: currentSummary.setup.totalSections
    }
  });

  return getClassYearSetup(schoolId, targetYear);
}

/**
 * Lists classes with pagination, searching, and filtering for the selected academic year.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Express request query
 * @param {Object|null} [explicitYear] - Resolved academic year scope
 * @returns {Promise<{ classes: Array, pagination: Object }>}
 */
export async function listClasses(schoolId, query = {}, explicitYear = null) {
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

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (targetYear?.id && prisma.academicYearClass?.findMany) {
    await ensureCurrentYearClassesInitialized(schoolId, targetYear);
    const isCurrentYear = Boolean(targetYear.isCurrent);
    const [classes, total] = await Promise.all([
      classRepository.findYearClasses(schoolId, targetYear.id, options, isCurrentYear),
      classRepository.countYearClasses(schoolId, targetYear.id, options)
    ]);
    const pagination = buildPaginationMetadata(total, paginationParams.page, paginationParams.limit);
    return { classes, pagination };
  }

  const [classes, total] = await Promise.all([
    classRepository.findClasses(schoolId, options),
    classRepository.countClasses(schoolId, options)
  ]);

  const pagination = buildPaginationMetadata(total, paginationParams.page, paginationParams.limit);

  return { classes, pagination };
}

/**
 * Retrieves a single class by ID within a tenant and selected academic year.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [actor] - Context of requesting user
 * @param {Object|null} [explicitYear] - Resolved academic year scope
 * @returns {Promise<Object>}
 */
export async function getClassById(schoolId, classId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve class');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  let classRecord = null;
  if (targetYear?.id && prisma.academicYearClass?.findFirst) {
    await ensureCurrentYearClassesInitialized(schoolId, targetYear);
    classRecord = await classRepository.findYearClassById(
      schoolId,
      targetYear.id,
      classId,
      Boolean(targetYear.isCurrent)
    );
  } else {
    classRecord = await classRepository.findClassById(schoolId, classId);
  }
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
export async function createClass(schoolId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create class');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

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

  await validateActiveYearStaffIds(prisma, schoolId, requestedTeacherIds);

  // 3. Prevent duplicate class name within the selected academic year
  const existingInYear = await classRepository.findYearClassByName(schoolId, targetYear.id, className);
  if (existingInYear) {
    throw new ConflictError(`Class "${className}" already exists in academic year ${targetYear.label}`);
  }

  // 4. Atomic creation/reuse of master Class/Section + year-scoped configuration
  const hasDefaultSection = Boolean(data.defaultSection && data.defaultSection.trim());
  const normalizedSection = hasDefaultSection ? data.defaultSection.trim().toUpperCase() : null;
  const primaryTeacherId = requestedTeacherIds[0] || null;
  const isCurrentYear = Boolean(targetYear.isCurrent);

  const created = await prisma.$transaction(async (tx) => {
    let masterClass = await classRepository.findClassByName(schoolId, className, tx);
    if (!masterClass) {
      masterClass = await classRepository.createClass(
        {
          schoolId,
          name: className,
          categoryId: data.categoryId || null,
          gradeLevel: data.gradeLevel !== undefined ? data.gradeLevel : null,
          classTeacherId: isCurrentYear && !hasDefaultSection ? primaryTeacherId : null
        },
        tx
      );
    } else if (isCurrentYear) {
      await classRepository.updateClass(
        schoolId,
        masterClass.id,
        {
          ...(data.categoryId !== undefined ? { categoryId: data.categoryId || null } : {}),
          ...(data.gradeLevel !== undefined ? { gradeLevel: data.gradeLevel } : {})
        },
        tx
      );
    }

    const yearClass = await tx.academicYearClass.create({
      data: {
        schoolId,
        academicYearId: targetYear.id,
        classId: masterClass.id,
        name: className,
        categoryId: data.categoryId || null,
        gradeLevel: data.gradeLevel !== undefined ? data.gradeLevel : null,
        classTeacherId: !hasDefaultSection ? primaryTeacherId : null
      }
    });

    if (hasDefaultSection && normalizedSection) {
      let masterSection = await classRepository.findSectionByName(schoolId, masterClass.id, normalizedSection, tx);
      if (!masterSection) {
        masterSection = await classRepository.createSection(
          {
            schoolId,
            classId: masterClass.id,
            name: normalizedSection
          },
          tx
        );
      }

      const yearSection = await tx.academicYearSection.create({
        data: {
          schoolId,
          academicYearId: targetYear.id,
          yearClassId: yearClass.id,
          classId: masterClass.id,
          sectionId: masterSection.id,
          name: normalizedSection,
          classTeacherId: primaryTeacherId
        }
      });

      if (requestedTeacherIds.length > 0) {
        await setYearSectionClassTeachers(
          tx,
          schoolId,
          targetYear.id,
          yearSection.id,
          masterSection.id,
          masterClass.id,
          requestedTeacherIds,
          isCurrentYear
        );
      }
    } else if (requestedTeacherIds.length > 0) {
      await setYearClassTeachers(
        tx,
        schoolId,
        targetYear.id,
        yearClass.id,
        masterClass.id,
        requestedTeacherIds,
        isCurrentYear
      );
    }

    await syncClassModuleSetupState(schoolId, targetYear.id, tx);
    return classRepository.findYearClassById(schoolId, targetYear.id, masterClass.id, isCurrentYear, tx);
  }, { maxWait: 15000, timeout: 30000 });

  // 5. Canonical AuditLog integration (non-blocking, post-transaction)
  await createAuditLog({
    schoolId,
    entityType: 'Class',
    entityId: created.id,
    actionPerformed: `CREATE_CLASS: ${created.name} (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      name: created.name,
      categoryId: created.categoryId || null,
      gradeLevel: created.gradeLevel !== null && created.gradeLevel !== undefined ? created.gradeLevel : null,
      classTeacherId: created.classTeacherId || null,
      defaultSection: normalizedSection
    }
  });

  return created;
}

/**
 * Updates a class within a tenant and selected academic year, synchronizing teacher assignments.
 */
export async function updateClass(schoolId, classId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update class');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  const isCurrentYear = Boolean(targetYear.isCurrent);
  const existingClass = await classRepository.findYearClassById(schoolId, targetYear.id, classId, isCurrentYear);
  if (!existingClass) {
    throw new NotFoundError('Class');
  }

  const yearUpdatePayload = {};
  const masterUpdatePayload = {};
  const modifiedFields = {};

  // 1. Name validation & duplicate check within selected academic year
  if (data.name !== undefined) {
    const newName = data.name.trim();
    if (newName.toLowerCase() !== existingClass.name.toLowerCase()) {
      const duplicate = await classRepository.findYearClassByName(schoolId, targetYear.id, newName);
      if (duplicate && duplicate.id !== classId) {
        throw new ConflictError(`Class "${newName}" already exists in academic year ${targetYear.label}`);
      }
      modifiedFields.name = { old: existingClass.name, new: newName };
    }
    yearUpdatePayload.name = newName;
    if (isCurrentYear) {
      const masterDup = await classRepository.findClassByName(schoolId, newName);
      if (!masterDup || masterDup.id === classId) {
        masterUpdatePayload.name = newName;
      }
    }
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
      yearUpdatePayload.categoryId = data.categoryId;
      if (isCurrentYear) masterUpdatePayload.categoryId = data.categoryId;
    } else {
      if (existingClass.categoryId !== null) {
        modifiedFields.categoryId = { old: existingClass.categoryId, new: null };
      }
      yearUpdatePayload.categoryId = null;
      if (isCurrentYear) masterUpdatePayload.categoryId = null;
    }
  }

  // 3. Grade Level
  if (data.gradeLevel !== undefined) {
    if (data.gradeLevel !== existingClass.gradeLevel) {
      modifiedFields.gradeLevel = { old: existingClass.gradeLevel, new: data.gradeLevel };
    }
    yearUpdatePayload.gradeLevel = data.gradeLevel;
    if (isCurrentYear) masterUpdatePayload.gradeLevel = data.gradeLevel;
  }

  // 4. Class Teacher validation (per-section or sectionless class)
  let targetSection = null;
  if (data.sectionId) {
    targetSection = await classRepository.findYearSectionById(
      schoolId,
      targetYear.id,
      classId,
      data.sectionId,
      isCurrentYear
    );
    if (!targetSection) {
      throw new NotFoundError('Section');
    }
  }

  const hasTeacherUpdate = data.classTeacherIds !== undefined || data.classTeacherId !== undefined;
  const isSectionTeacherUpdate = Boolean(targetSection) && hasTeacherUpdate;
  const requestedTeacherIds = data.classTeacherIds !== undefined
    ? Array.from(new Set((data.classTeacherIds || []).filter(Boolean)))
    : (data.classTeacherId !== undefined ? (data.classTeacherId ? [data.classTeacherId] : []) : null);

  if (hasTeacherUpdate && requestedTeacherIds !== null) {
    await validateActiveYearStaffIds(prisma, schoolId, requestedTeacherIds);
    const oldIds = isSectionTeacherUpdate
      ? (targetSection.classTeachers || []).map((t) => t.id)
      : (existingClass.classTeachers || []).map((t) => t.id);
    const added = requestedTeacherIds.filter((tid) => !oldIds.includes(tid));
    const removed = oldIds.filter((tid) => !requestedTeacherIds.includes(tid));
    if (added.length > 0 || removed.length > 0) {
      modifiedFields.classTeacherIds = { old: oldIds, new: requestedTeacherIds, added, removed };
      modifiedFields.teacherAction = added.length && removed.length ? 'REASSIGNED' : (added.length ? 'ASSIGNED' : 'REMOVED');
    }
  }

  // 5. Execute transactional update with year-isolated or current-year synchronization
  const updated = await prisma.$transaction(async (tx) => {
    if (isSectionTeacherUpdate) {
      if (data.classTeacherIds !== undefined) {
        await setYearSectionClassTeachers(
          tx,
          schoolId,
          targetYear.id,
          targetSection.yearSectionId,
          targetSection.id,
          classId,
          requestedTeacherIds,
          isCurrentYear
        );
      } else if (data.classTeacherId) {
        const currentIds = (targetSection.classTeachers || []).map((t) => t.id);
        await setYearSectionClassTeachers(
          tx,
          schoolId,
          targetYear.id,
          targetSection.yearSectionId,
          targetSection.id,
          classId,
          Array.from(new Set([...currentIds, data.classTeacherId])),
          isCurrentYear
        );
      } else {
        await setYearSectionClassTeachers(
          tx,
          schoolId,
          targetYear.id,
          targetSection.yearSectionId,
          targetSection.id,
          classId,
          [],
          isCurrentYear
        );
      }
    } else if (hasTeacherUpdate && existingClass.sections.length === 0) {
      await setYearClassTeachers(
        tx,
        schoolId,
        targetYear.id,
        existingClass.yearClassId,
        classId,
        requestedTeacherIds || [],
        isCurrentYear
      );
    }

    if (Object.keys(yearUpdatePayload).length > 0) {
      await tx.academicYearClass.update({
        where: { schoolId_academicYearId_classId: { schoolId, academicYearId: targetYear.id, classId } },
        data: yearUpdatePayload
      });
    }

    if (isCurrentYear && Object.keys(masterUpdatePayload).length > 0) {
      await classRepository.updateClass(schoolId, classId, masterUpdatePayload, tx);
    }

    await syncClassModuleSetupState(schoolId, targetYear.id, tx);
    return classRepository.findYearClassById(schoolId, targetYear.id, classId, isCurrentYear, tx);
  }, { maxWait: 15000, timeout: 30000 });

  // 6. Canonical AuditLog integration
  if (Object.keys(modifiedFields).length > 0) {
    await createAuditLog({
      schoolId,
      entityType: 'Class',
      entityId: classId,
      actionPerformed: `UPDATE_CLASS: ${updated.name} (${targetYear.label})`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        academicYearId: targetYear.id,
        academicYearLabel: targetYear.label,
        ...modifiedFields
      }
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
export async function deleteClass(schoolId, classId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete class');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  const isCurrentYear = Boolean(targetYear.isCurrent);
  const existingClass = await classRepository.findYearClassById(schoolId, targetYear.id, classId, isCurrentYear);
  if (!existingClass) {
    throw new NotFoundError('Class');
  }

  const otherYearCount = await prisma.academicYearClass.count({
    where: { schoolId, classId, academicYearId: { not: targetYear.id } }
  });

  // Safe transactional deletion:
  // If non-current year or referenced by other academic years, ONLY exclude from targetYear (preserving historical master & records).
  try {
    await prisma.$transaction(async (tx) => {
      await tx.academicYearClass.delete({
        where: { schoolId_academicYearId_classId: { schoolId, academicYearId: targetYear.id, classId } }
      });

      const deps = otherYearCount === 0
        ? await classRepository.countClassDependencies(schoolId, classId, tx)
        : null;
      const hasAnyMasterDeps = deps && Object.values(deps).some((n) => n > 0);

      if (otherYearCount === 0 && (isCurrentYear || !hasAnyMasterDeps)) {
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

        // 3. Clean up exam assessment grades & assessments for this class
        if (tx.assessmentGrade?.deleteMany) {
          await tx.assessmentGrade.deleteMany({
            where: { schoolId, assessment: { classId } }
          });
        }
        if (tx.assessment?.deleteMany) {
          await tx.assessment.deleteMany({ where: { schoolId, classId } });
        }

        // 4. Clean up attendance records & attendance sessions for this class
        if (tx.attendanceRecord?.deleteMany) {
          await tx.attendanceRecord.deleteMany({
            where: { schoolId, session: { classId } }
          });
        }
        if (tx.attendanceSession?.deleteMany) {
          await tx.attendanceSession.deleteMany({ where: { schoolId, classId } });
        }

        // 5. Clean up absentee flags, homework, timetable, lesson plans, academic resources
        if (tx.absenteeFlag?.deleteMany) {
          await tx.absenteeFlag.deleteMany({ where: { schoolId, classId } });
        }
        if (tx.homeworkSubmission?.deleteMany) {
          await tx.homeworkSubmission.deleteMany({ where: { schoolId, homework: { classId } } });
        }
        if (tx.homeworkAssignment?.deleteMany) {
          await tx.homeworkAssignment.deleteMany({ where: { schoolId, classId } });
        }
        if (tx.timetablePeriod?.deleteMany) {
          await tx.timetablePeriod.deleteMany({ where: { schoolId, classId } });
        }
        if (tx.lessonPlan?.deleteMany) {
          await tx.lessonPlan.deleteMany({ where: { schoolId, classId } });
        }
        if (tx.academicResource?.deleteMany) {
          await tx.academicResource.deleteMany({ where: { schoolId, classId } });
        }

        // 6. Clean up invoices referencing fee structures for this class, then fee structures
        if (tx.invoice?.deleteMany) {
          await tx.invoice.deleteMany({ where: { schoolId, feeStructure: { classId } } });
        }
        if (tx.feeStructure?.deleteMany) {
          await tx.feeStructure.deleteMany({ where: { schoolId, classId } });
        }

        // 7. Delete child sections
        await classRepository.deleteSectionsByClassId(schoolId, classId, tx);

        for (const sid of affectedStaffIds) {
          await syncStaffLegacyAssignments(tx, schoolId, sid);
        }

        // 8. Delete master class
        await classRepository.deleteClass(schoolId, classId, tx);
      }

      await syncClassModuleSetupState(schoolId, targetYear.id, tx);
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
    actionPerformed: `DELETE_CLASS: ${existingClass.name} (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      excludedOnlyFromYear: !isCurrentYear || otherYearCount > 0,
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
 * Lists all sections for a class in the selected academic year.
 */
export async function listSections(schoolId, classId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list sections');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  const classRecord = await classRepository.findYearClassById(
    schoolId,
    targetYear.id,
    classId,
    Boolean(targetYear.isCurrent)
  );
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  return classRepository.findYearSectionsByClassId(
    schoolId,
    targetYear.id,
    classId,
    Boolean(targetYear.isCurrent)
  );
}

/**
 * Creates a section within a class for the selected academic year.
 */
export async function createSection(schoolId, classId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create section');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  const isCurrentYear = Boolean(targetYear.isCurrent);
  const classRecord = await classRepository.findYearClassById(schoolId, targetYear.id, classId, isCurrentYear);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  const sectionName = data.name.trim().toUpperCase();

  const existingInYear = await classRepository.findYearSectionByName(schoolId, targetYear.id, classId, sectionName);
  if (existingInYear) {
    throw new ConflictError(`Section "${sectionName}" already exists in ${classRecord.name} for ${targetYear.label}`);
  }

  const createdSection = await prisma.$transaction(async (tx) => {
    let masterSection = await classRepository.findSectionByName(schoolId, classId, sectionName, tx);
    if (!masterSection) {
      masterSection = await classRepository.createSection(
        {
          schoolId,
          classId,
          name: sectionName
        },
        tx
      );
    }

    await tx.academicYearSection.create({
      data: {
        schoolId,
        academicYearId: targetYear.id,
        yearClassId: classRecord.yearClassId,
        classId,
        sectionId: masterSection.id,
        name: sectionName
      }
    });

    await syncClassModuleSetupState(schoolId, targetYear.id, tx);
    return classRepository.findYearSectionById(schoolId, targetYear.id, classId, masterSection.id, isCurrentYear, tx);
  }, { maxWait: 15000, timeout: 30000 });

  // Canonical AuditLog integration (non-blocking, post-mutation)
  await createAuditLog({
    schoolId,
    entityType: 'Section',
    entityId: createdSection.id,
    actionPerformed: `CREATE_SECTION: ${classRecord.name} - Section ${createdSection.name} (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      classId,
      className: classRecord.name,
      name: createdSection.name
    }
  });

  return createdSection;
}

/**
 * Updates a section within a class for the selected academic year.
 */
export async function updateSection(schoolId, classId, sectionId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update section');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  const isCurrentYear = Boolean(targetYear.isCurrent);
  const classRecord = await classRepository.findYearClassById(schoolId, targetYear.id, classId, isCurrentYear);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  const section = await classRepository.findYearSectionById(schoolId, targetYear.id, classId, sectionId, isCurrentYear);
  if (!section) {
    throw new NotFoundError('Section');
  }

  const newName = data.name.trim().toUpperCase();
  let nameChanged = false;
  if (newName !== section.name) {
    const duplicate = await classRepository.findYearSectionByName(schoolId, targetYear.id, classId, newName);
    if (duplicate && duplicate.sectionId !== sectionId) {
      throw new ConflictError(`Section "${newName}" already exists in ${classRecord.name} for ${targetYear.label}`);
    }
    nameChanged = true;
  }

  const updatedSection = await prisma.$transaction(async (tx) => {
    await tx.academicYearSection.update({
      where: { schoolId_academicYearId_sectionId: { schoolId, academicYearId: targetYear.id, sectionId } },
      data: { name: newName }
    });
    if (isCurrentYear) {
      const masterDup = await classRepository.findSectionByName(schoolId, classId, newName, tx);
      if (!masterDup || masterDup.id === sectionId) {
        await classRepository.updateSection(schoolId, sectionId, { name: newName }, tx);
      }
    }
    return classRepository.findYearSectionById(schoolId, targetYear.id, classId, sectionId, isCurrentYear, tx);
  }, { maxWait: 15000, timeout: 30000 });

  if (nameChanged) {
    await createAuditLog({
      schoolId,
      entityType: 'Section',
      entityId: sectionId,
      actionPerformed: `UPDATE_SECTION: ${classRecord.name} - Section ${newName} (${targetYear.label})`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        academicYearId: targetYear.id,
        academicYearLabel: targetYear.label,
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
 * Deletes a section within a class for the selected academic year.
 */
export async function deleteSection(schoolId, classId, sectionId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete section');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  const isCurrentYear = Boolean(targetYear.isCurrent);
  const classRecord = await classRepository.findYearClassById(schoolId, targetYear.id, classId, isCurrentYear);
  if (!classRecord) {
    throw new NotFoundError('Class');
  }

  const section = await classRepository.findYearSectionById(schoolId, targetYear.id, classId, sectionId, isCurrentYear);
  if (!section) {
    throw new NotFoundError('Section');
  }

  const otherYearCount = await prisma.academicYearSection.count({
    where: { schoolId, sectionId, academicYearId: { not: targetYear.id } }
  });

  try {
    await prisma.$transaction(async (tx) => {
      await tx.academicYearSection.delete({
        where: { schoolId_academicYearId_sectionId: { schoolId, academicYearId: targetYear.id, sectionId } }
      });

      const deps = otherYearCount === 0
        ? await classRepository.countSectionDependencies(schoolId, sectionId, tx)
        : null;
      const hasAnyMasterDeps = deps && Object.values(deps).some((n) => n > 0);

      if (otherYearCount === 0 && (isCurrentYear || !hasAnyMasterDeps)) {
        if (tx.student?.updateMany) {
          await tx.student.updateMany({
            where: { schoolId, sectionId },
            data: { sectionId: null }
          });
        }
        if (tx.assessmentGrade?.deleteMany) {
          await tx.assessmentGrade.deleteMany({ where: { schoolId, assessment: { sectionId } } });
        }
        if (tx.assessment?.deleteMany) {
          await tx.assessment.deleteMany({ where: { schoolId, sectionId } });
        }
        if (tx.attendanceRecord?.deleteMany) {
          await tx.attendanceRecord.deleteMany({ where: { schoolId, session: { sectionId } } });
        }
        if (tx.attendanceSession?.deleteMany) {
          await tx.attendanceSession.deleteMany({ where: { schoolId, sectionId } });
        }
        if (tx.timetablePeriod?.deleteMany) {
          await tx.timetablePeriod.deleteMany({ where: { schoolId, sectionId } });
        }

        const hasSectionLinks = Boolean(
          section.classTeacherId || (Array.isArray(section.classTeachers) && section.classTeachers.length > 0)
        );
        if (hasSectionLinks && tx.sectionClassTeacher?.findMany) {
          await setSectionClassTeachers(tx, schoolId, sectionId, []);
        } else if (section.classTeacherId && tx.section?.findFirst) {
          await setSectionClassTeacher(tx, schoolId, sectionId, null);
        }

        await classRepository.deleteSection(schoolId, sectionId, tx);
      }

      await syncClassModuleSetupState(schoolId, targetYear.id, tx);
    }, { maxWait: 15000, timeout: 30000 });
  } catch (error) {
    if (error.code === 'P2003') {
      throw new ConflictError('Cannot delete section because related records depend on it');
    }
    throw error;
  }

  // Canonical AuditLog integration
  await createAuditLog({
    schoolId,
    entityType: 'Section',
    entityId: sectionId,
    actionPerformed: `DELETE_SECTION: ${classRecord.name} - Section ${section.name} (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      excludedOnlyFromYear: !isCurrentYear || otherYearCount > 0,
      deletedSection: {
        id: section.id,
        classId: classRecord.id,
        name: section.name
      }
    }
  });
}

/**
 * High-performance bulk import for classes, sections, and categories scoped to selected academic year.
 */
export async function bulkImportClasses(schoolId, rows = [], actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required for bulk import');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearClassesInitialized(schoolId, targetYear);

  let addedCount = 0;
  let skippedCount = 0;
  let categoryCreationCount = 0;
  const failedCount = 0;
  const errors = [];
  const isCurrentYear = Boolean(targetYear.isCurrent);

  await prisma.$transaction(
    async (tx) => {
      // 1. Existing categories
      const existingCategories = await findCategoriesRepo(schoolId, tx);
      const categoryMap = new Map(existingCategories.map((c) => [c.name.trim().toLowerCase(), c.id]));

      // 2. Master classes/sections (for cross-year ID reuse)
      const masterClasses = await classRepository.findClasses(schoolId, { take: 1000 }, tx);
      const masterClassMap = new Map();
      for (const mc of masterClasses) {
        const secMap = new Map((mc.sections || []).map((s) => [s.name.trim().toUpperCase(), s.id]));
        masterClassMap.set(mc.name.trim().toLowerCase(), { id: mc.id, sections: secMap });
      }

      // 3. Year-scoped classes/sections already configured in targetYear
      const yearClasses = await classRepository.findYearClasses(schoolId, targetYear.id, { take: 1000 }, isCurrentYear, tx);
      const yearClassMap = new Map();
      for (const yc of yearClasses) {
        yearClassMap.set(yc.name.trim().toLowerCase(), {
          id: yc.id,
          yearClassId: yc.yearClassId,
          sections: new Set((yc.sections || []).map((s) => s.name.trim().toUpperCase()))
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
        let masterInfo = masterClassMap.get(classKey);
        if (!masterInfo) {
          const newMasterClass = await classRepository.createClass({
            schoolId,
            name: className,
            categoryId
          }, tx);
          masterInfo = { id: newMasterClass.id, sections: new Map() };
          masterClassMap.set(classKey, masterInfo);
        }

        let yearInfo = yearClassMap.get(classKey);
        if (!yearInfo) {
          const newYearClass = await tx.academicYearClass.create({
            data: {
              schoolId,
              academicYearId: targetYear.id,
              classId: masterInfo.id,
              name: className,
              categoryId
            }
          });
          yearInfo = { id: masterInfo.id, yearClassId: newYearClass.id, sections: new Set() };
          yearClassMap.set(classKey, yearInfo);
        }

        if (yearInfo.sections.has(sectionName)) {
          skippedCount++;
          continue;
        }

        let masterSectionId = masterInfo.sections.get(sectionName);
        if (!masterSectionId) {
          const newMasterSection = await classRepository.createSection({
            schoolId,
            classId: masterInfo.id,
            name: sectionName
          }, tx);
          masterSectionId = newMasterSection.id;
          masterInfo.sections.set(sectionName, masterSectionId);
        }

        await tx.academicYearSection.create({
          data: {
            schoolId,
            academicYearId: targetYear.id,
            yearClassId: yearInfo.yearClassId,
            classId: masterInfo.id,
            sectionId: masterSectionId,
            name: sectionName
          }
        });
        yearInfo.sections.add(sectionName);
        addedCount++;
      }

      await syncClassModuleSetupState(schoolId, targetYear.id, tx);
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
    actionPerformed: `BULK_IMPORT_CLASSES: Imported ${addedCount} classes/sections (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      addedCount,
      skippedCount,
      categoryCreationCount,
      totalRows: rows.length
    }
  }).catch((err) => console.warn('AuditLog failed during class bulk import:', err));

  return {
    addedCount,
    skippedCount,
    categoryCreationCount,
    failedCount,
    errors
  };
}
/** Class/section units the user is class teacher of, by the same rule as the teacher's student list. */
export async function getClassTeacherUnits(schoolId, userId) {
  const { classTeacherSectionIds, classTeacherWholeClassIds } = await getTeacherAssignments(schoolId, userId);
  const sections = classTeacherSectionIds.size > 0
    ? await prisma.section.findMany({
      where: { schoolId, id: { in: Array.from(classTeacherSectionIds) } },
      select: { id: true, classId: true }
    })
    : [];
  return [
    ...sections.map((s) => ({ classId: s.classId, sectionId: s.id })),
    ...Array.from(classTeacherWholeClassIds, (classId) => ({ classId, sectionId: null }))
  ];
}
