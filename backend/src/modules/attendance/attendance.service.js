import * as attendanceRepository from './attendance.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { getTeacherAssignments } from '../classes/class.service.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  NotFoundError,
  ForbiddenError,
  TenantAccessError,
  ValidationError
} from '../../utils/app-error.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { isTeacherActor } from '../../utils/teacher-scope.js';
import {
  findAttendanceYear,
  validateStudentsForAttendance,
  assertTeacherDateInCurrentYear
} from './attendance-enrollment.js';
import { limitToYear, clampDateToYear, assertDateInOpenYear } from './attendance-year.js';
import {
  normalizeYearLabel,
  findYearForDate,
  ensureCurrentYear,
  fallbackLabelForDate
} from '../academic-years/academic-year.service.js';

/**
 * Attendance & Daily Operations Service Layer
 */


export async function resolveAcademicYear(schoolId, explicitYear = null, dateStr = null) {
  const explicit = normalizeYearLabel(explicitYear);
  if (explicit) return explicit;
  if (explicitYear && typeof explicitYear === 'string' && explicitYear.trim()) {
    return explicitYear.trim();
  }

  if (schoolId) {
    if (dateStr) {
      const byDate = await findYearForDate(schoolId, dateStr);
      if (byDate) return byDate.label;
    } else {
      const current = await ensureCurrentYear(schoolId);
      if (current) return current.label;
    }
  }

  return fallbackLabelForDate(dateStr);
}

/**
 * Resolves the absentee threshold for a school (default: 2).
 */
export async function resolveAbsenteeThreshold(schoolId) {
  if (!schoolId) return 2;
  const setting = await prisma.schoolSetting.findFirst({
    where: {
      schoolId,
      category: 'attendanceSettings'
    }
  });
  const threshold = Number(setting?.data?.absenteeThreshold);
  return Number.isInteger(threshold) && threshold > 0 ? threshold : 2;
}

/**
 * True when the actor holds an ADMIN-PANEL role (e.g. Correspondent, Principal, Grade Co-ordinator)
 * whose attendance permission includes Create or Edit. Such roles may mark attendance for any class.
 * Teacher-panel roles (Staffs, Class Incharge, ...) are NOT affected and stay limited to their own
 * class / section.
 */
async function hasAdminPanelAttendanceAccess(schoolId, actor) {
  const userId = actor.id || actor.userId;
  if (!userId || !prisma.userRoleAssignment?.findMany) return false;

  const assignments = await prisma.userRoleAssignment.findMany({
    where: { schoolId, userId },
    include: {
      schoolRole: {
        include: {
          permissions: { where: { moduleKey: 'attendance' } }
        }
      }
    }
  });

  return assignments.some(
    (ra) =>
      String(ra.schoolRole?.loginPanel || '').toLowerCase() === 'admin' &&
      ra.schoolRole?.permissions?.some((p) => p.canCreate || p.canEdit)
  );
}

const SUBJECT_TEACHER_VIEW_ONLY_MESSAGE =
  'Only the class teacher can mark or edit attendance for this class. Subject teachers have view-only access.';

/**
 * True when the actor holds a Grade Co-ordinator role. Co-ordinators keep their existing
 * category-level attendance access and are not treated as subject-only teachers.
 */
async function isGradeCoordinatorActor(schoolId, actor) {
  const userId = actor?.id || actor?.userId;
  if (!userId || !prisma.userRoleAssignment?.findMany) return false;
  const assignments = await prisma.userRoleAssignment.findMany({
    where: { schoolId, userId },
    include: { schoolRole: true }
  });
  return assignments.some((ra) => {
    const slug = ra.schoolRole?.slug?.toLowerCase() || '';
    const name = ra.schoolRole?.name?.toLowerCase() || '';
    return slug.includes('coordinator') || slug.includes('co-ordinator') ||
      name.includes('coordinator') || name.includes('co-ordinator');
  });
}

/**
 * Verifies whether the requesting actor is authorized to mark or update attendance for a given class.
 *
 * Teacher / Staff rule: ONLY the class teacher (class in-charge) of the class/section may mark or
 * edit attendance. A teacher who merely teaches a subject there (timetable / subject assignment)
 * is view-only. Admin roles, admin-panel roles with attendance create/edit and Grade Co-ordinators
 * are unaffected.
 */
export async function verifyTeacherClassAuthorization(schoolId, classId, actor, sectionId = null) {
  if (!actor) {
    throw new ForbiddenError('Authentication context required');
  }

  const systemRole = actor.systemRole || actor.role;

  // 1. SuperAdmin and SchoolAdmin have full institutional access across all classes
  if (
    systemRole === SYSTEM_ROLES.SUPER_ADMIN ||
    systemRole === SYSTEM_ROLES.SCHOOL_ADMIN ||
    systemRole === 'SUPER_ADMIN' ||
    systemRole === 'ADMIN' ||
    systemRole === 'admin' ||
    systemRole === 'superadmin' ||
    systemRole === 'PRINCIPAL' ||
    systemRole === 'principal'
  ) {
    return true;
  }

  // 2. Check if user holds institutional permissions that grant school-wide attendance management
  const permissions = Array.isArray(actor.permissions) ? actor.permissions : [];
  if (
    permissions.includes('attendance:create') ||
    permissions.includes('attendance:edit') ||
    permissions.includes('attendance:manage') ||
    permissions.includes('attendance.create') ||
    permissions.includes('attendance.edit')
  ) {
    return true;
  }

  // 2b. Admin-panel roles with attendance Create/Edit permission (set in Roles & Permissions)
  // may mark attendance for any class. Must run BEFORE the class-teacher section check below,
  // otherwise those roles are rejected for every section they are not class teacher of.
  if (await hasAdminPanelAttendanceAccess(schoolId, actor)) {
    return true;
  }

  // 3a. SECTION-LEVEL CHECK (source of truth: Section.classTeacherId).
  // A class can have several sections (V-A, V-B), each with its own class teacher. The legacy
  // StaffProfile.assignedClassId only stores the parent CLASS, so it cannot tell V-A from V-B
  // (and may be stale), which caused "You are only authorized to mark attendance for your
  // assigned class" for the genuine class teacher. Mirror exactly what the teacher sees in the
  // UI (GET /classes/my-classes?classTeacherOnly=true).
  if (sectionId) {
    const scope = await getTeacherAssignments(schoolId, actor.id || actor.userId);
    if (scope.staffProfile) {
      // Class teacher of this exact section (or of this whole class when it has no sections).
      // Timetable / subject assignments NEVER grant edit access.
      if (scope.classTeacherSectionIds.has(sectionId) || scope.classTeacherWholeClassIds.has(classId)) {
        return true;
      }
      // Grade Co-ordinators fall through to their category-level check below.
      if (!(await isGradeCoordinatorActor(schoolId, actor))) {
        throw new ForbiddenError(
          scope.classTeacherSectionIds.size > 0
            ? 'You are only authorized to mark attendance for the section you are class teacher of'
            : SUBJECT_TEACHER_VIEW_ONLY_MESSAGE
        );
      }
    }
  }

  // 3. Class Teacher / Staff Check
  const staffProfile = await prisma.staffProfile.findFirst({
    where: {
      schoolId,
      userId: actor.id || actor.userId
    },
    select: {
      id: true,
      assignedClassId: true,
      customData: true,
      headedClasses: {
        select: { id: true }
      },
      headedSections: {
        select: { id: true, classId: true }
      },
      sectionClassTeacherLinks: {
        select: {
          sectionId: true,
          section: { select: { id: true, classId: true } }
        }
      }
    }
  });

  const targetClass = await prisma.class.findFirst({
    where: {
      id: classId,
      schoolId
    },
    select: {
      id: true,
      classTeacherId: true,
      categoryId: true
    }
  });

  if (!targetClass) {
    throw new NotFoundError('Class');
  }

  if (staffProfile) {
    const subjectClassIds = Array.isArray(staffProfile.customData?.assignments?.subjectClassIds)
      ? staffProfile.customData.assignments.subjectClassIds.filter(Boolean)
      : [];

    const isDirectlyAssigned =
      targetClass.classTeacherId === staffProfile.id ||
      targetClass.classTeacherId === (actor.id || actor.userId) ||
      (Array.isArray(staffProfile.headedClasses) && staffProfile.headedClasses.some(c => c.id === classId)) ||
      (Array.isArray(staffProfile.headedSections) && staffProfile.headedSections.some(s => s.classId === classId)) ||
      (Array.isArray(staffProfile.sectionClassTeacherLinks) && staffProfile.sectionClassTeacherLinks.some(l => l.section?.classId === classId));
    // NOTE: subjectClassIds (subject teaching assignments) and stale assignedClassId do NOT grant attendance edit access.

    if (isDirectlyAssigned) {
      return true;
    }

    // Check if actor has Grade Coordinator role (regular Teacher RBAC attendance.create/edit does NOT grant subject-teacher edit access)
    const roleAssignments = prisma.userRoleAssignment?.findMany
      ? await prisma.userRoleAssignment.findMany({
        where: {
          schoolId,
          userId: actor.id || actor.userId
        },
        include: {
          schoolRole: true
        }
      })
      : [];

    const isCoordinator = roleAssignments.some(ra => {
      const slug = ra.schoolRole?.slug?.toLowerCase() || '';
      const name = ra.schoolRole?.name?.toLowerCase() || '';
      return slug.includes('coordinator') || slug.includes('co-ordinator') ||
        name.includes('coordinator') || name.includes('co-ordinator');
    });

    if (isCoordinator) {
      const allAssignedIds = [staffProfile.assignedClassId, ...subjectClassIds].filter(Boolean);
      if (allAssignedIds.length > 0 && prisma.class?.findMany) {
        const assignedClassRecords = await prisma.class.findMany({
          where: {
            schoolId,
            id: { in: allAssignedIds }
          },
          select: { categoryId: true }
        });
        const coordinatedCategories = new Set(assignedClassRecords.map(c => c.categoryId).filter(Boolean));
        if (targetClass.categoryId && coordinatedCategories.has(targetClass.categoryId)) {
          return true;
        }
      }
    }

    if (staffProfile.assignedClassId && !isDirectlyAssigned) {
      // Legacy column may be stale - re-check against section/class-teacher assignments
      const scope = await getTeacherAssignments(schoolId, actor.id || actor.userId);
      if (scope.classTeacherWholeClassIds.has(classId)) {
        return true;
      }
      if (scope.classTeacherSectionIds.size > 0) {
        const sectionsOfClass = await prisma.section.findMany({
          where: { schoolId, classId, id: { in: Array.from(scope.classTeacherSectionIds) } },
          select: { id: true }
        });
        if (sectionsOfClass.length > 0) {
          return true;
        }
      }
      throw new ForbiddenError(SUBJECT_TEACHER_VIEW_ONLY_MESSAGE);
    }
  }

  // No blanket fallback for Teacher / Staff: not being the class teacher means view-only.
  if (
    systemRole === SYSTEM_ROLES.TEACHER ||
    systemRole === SYSTEM_ROLES.STAFF ||
    systemRole === 'TEACHER' ||
    systemRole === 'teacher' ||
    systemRole === 'STAFF' ||
    systemRole === 'staff'
  ) {
    throw new ForbiddenError(SUBJECT_TEACHER_VIEW_ONLY_MESSAGE);
  }

  throw new ForbiddenError('You are only authorized to mark attendance for your school classes');
}

/**
 * Lists paginated attendance sessions for a tenant.
 */
export async function listSessions(schoolId, query = {}, actor = null, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list attendance sessions');
  }

  let scopedSectionIds;
  let orScopes;
  const classTeacherOnly = query.classTeacherOnly === true || query.classTeacherOnly === 'true';

  if (classTeacherOnly && actor && isTeacherActor(actor)) {
    const { staffProfile, classTeacherSectionIds, classTeacherWholeClassIds } =
      await getTeacherAssignments(schoolId, actor.id || actor.userId);
    if (!staffProfile) {
      throw new ForbiddenError('Teachers can only view performance attendance for sections they are class teacher of');
    }

    if (query.sectionId) {
      const allowed =
        classTeacherSectionIds.has(query.sectionId) ||
        Boolean(query.classId && classTeacherWholeClassIds.has(query.classId));
      if (!allowed) {
        throw new ForbiddenError('Teachers can only view performance attendance for sections they are class teacher of');
      }
    } else if (query.classId) {
      if (!classTeacherWholeClassIds.has(query.classId)) {
        const matchingSections = classTeacherSectionIds.size > 0
          ? await prisma.section.findMany({
            where: { schoolId, classId: query.classId, id: { in: Array.from(classTeacherSectionIds) } },
            select: { id: true }
          })
          : [];
        if (matchingSections.length === 0) {
          throw new ForbiddenError('Teachers can only view performance attendance for sections they are class teacher of');
        }
        scopedSectionIds = matchingSections.map((s) => s.id);
      }
    } else {
      if (classTeacherSectionIds.size === 0 && classTeacherWholeClassIds.size === 0) {
        throw new ForbiddenError('Teachers can only view performance attendance for sections they are class teacher of');
      }
      const scopes = [];
      if (classTeacherSectionIds.size > 0) scopes.push({ sectionId: { in: Array.from(classTeacherSectionIds) } });
      if (classTeacherWholeClassIds.size > 0) scopes.push({ classId: { in: Array.from(classTeacherWholeClassIds) } });
      if (scopes.length === 1 && classTeacherSectionIds.size > 0) {
        scopedSectionIds = Array.from(classTeacherSectionIds);
      } else if (scopes.length > 0) {
        orScopes = scopes;
      }
    }
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const win = limitToYear(yearScope, { date: query.date, startDate: query.startDate, endDate: query.endDate });
  if (win.empty) {
    return { sessions: [], pagination: { page, limit, total: 0, totalPages: 1 } };
  }

  const options = {
    classId: query.classId,
    sectionId: query.sectionId,
    sectionIds: scopedSectionIds,
    orScopes,
    date: win.date,
    startDate: win.startDate,
    endDate: win.endDate,
    session: query.session,
    skip,
    take: limit,
    sort: query.sort,
    order: query.order,
    includeRecords: query.includeRecords === true || query.includeRecords === 'true'
  };

  const [sessions, total] = await Promise.all([
    attendanceRepository.findSessions(schoolId, options),
    attendanceRepository.countSessions(schoolId, options)
  ]);

  return {
    sessions,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1
    }
  };
}

/**
 * Retrieves a single attendance session with full student records.
 */
export async function getSessionById(schoolId, id, query = {}, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const session = await attendanceRepository.findSessionById(schoolId, id);
  if (!session) {
    throw new NotFoundError('Attendance session');
  }

  const classTeacherOnly = query?.classTeacherOnly === true || query?.classTeacherOnly === 'true';
  if (classTeacherOnly && actor && isTeacherActor(actor)) {
    const { staffProfile, classTeacherSectionIds, classTeacherWholeClassIds } =
      await getTeacherAssignments(schoolId, actor.id || actor.userId);
    const allowed = Boolean(
      staffProfile && (
        (session.sectionId && classTeacherSectionIds.has(session.sectionId)) ||
        (!session.sectionId && session.classId && classTeacherWholeClassIds.has(session.classId))
      )
    );
    if (!allowed) {
      throw new ForbiddenError('Teachers can only view performance attendance for sections they are class teacher of');
    }
  }

  return session;
}

/**
 * Dispatches in-app & mobile-polled Attendance notifications to linked parents
 * for every student whose Present / Absent / Late attendance was saved.
 * Non-fatal so notification failures never roll back attendance persistence.
 */
async function notifyParentsOfAttendance({
  schoolId,
  classId,
  date,
  session,
  records,
  studentsById,
  actorUserId = null
}) {
  if (
    !schoolId ||
    !Array.isArray(records) ||
    records.length === 0 ||
    typeof prisma.parentStudentLink?.findMany !== 'function' ||
    typeof prisma.notification?.createMany !== 'function'
  ) {
    return;
  }

  const latestByStudent = new Map();
  for (const r of records) {
    if (!r?.studentId || !r?.status) continue;
    latestByStudent.set(r.studentId, String(r.status).trim());
  }
  const markedStudentIds = [...latestByStudent.keys()];
  if (markedStudentIds.length === 0) return;

  const links = await prisma.parentStudentLink.findMany({
    where: {
      schoolId,
      studentId: { in: markedStudentIds }
    },
    select: {
      studentId: true,
      parent: {
        select: { userId: true }
      }
    }
  });
  if (!Array.isArray(links) || links.length === 0) return;

  const sessionLabel =
    session === 'AN'
      ? 'Afternoon'
      : session === 'FN'
        ? 'Forenoon'
        : String(session || 'Daily');

  const excludedActor = actorUserId ? String(actorUserId) : null;
  const seenKeys = new Set();
  const notificationsData = [];
  for (const link of links) {
    const parentUserId = link?.parent?.userId;
    const studentId = link?.studentId;
    if (!parentUserId || !studentId) continue;
    if (link?.parent?.user?.isActive === false) continue;
    if (excludedActor && String(parentUserId) === excludedActor) continue;

    const dedupeKey = `${parentUserId}:${studentId}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const status = latestByStudent.get(studentId);
    if (!status) continue;

    const stu = studentsById?.get(studentId);
    const studentName = stu
      ? `${stu.firstName || ''} ${stu.lastName || ''}`.trim() || 'Student'
      : 'Student';

    notificationsData.push({
      schoolId,
      userId: parentUserId,
      classId: classId || null,
      type: 'attendance',
      message: `Attendance Marked: ${studentName} was marked ${status} on ${date} (${sessionLabel})`,
      date: date || null,
      read: false
    });
  }

  if (notificationsData.length > 0) {
    await prisma.notification.createMany({ data: notificationsData });
  }
}

/**
 * Creates or upserts an attendance session with atomic batch records and recalculates student stats.
 */
/** Rejects marking or editing attendance after "today" in the school's own timezone. */
async function assertNotFutureDate(schoolId, date) {
  const { timezone } = await getAttendanceSettings(schoolId);
  const format = (timeZone) => new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());

  let today;
  try {
    today = format(timezone);
  } catch {
    today = format('Asia/Kolkata'); // the saved timezone name is not a valid one
  }

  if (date > today) {
    throw new ValidationError('Attendance cannot be marked for a future date');
  }
}

export async function submitAttendanceSession(schoolId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to submit attendance');
  }

  const { classId, sectionId, date, session = 'STANDARD', records } = data;

  await assertNotFutureDate(schoolId, date);
  await assertDateInOpenYear(schoolId, date);
  if (actor && isTeacherActor(actor)) await assertTeacherDateInCurrentYear(schoolId, date);

  // 1. Verify Class exists in tenant
  const cls = await prisma.class.findFirst({
    where: { id: classId, schoolId },
    select: { id: true, name: true, classTeacherId: true }
  });
  if (!cls) {
    throw new NotFoundError('Class');
  }

  // 2. Verify Section if provided
  if (sectionId) {
    const sec = await prisma.section.findFirst({
      where: { id: sectionId, classId, schoolId }
    });
    if (!sec) {
      throw new NotFoundError('Section');
    }
  }

  // 3. Verify Teacher Authorization
  await verifyTeacherClassAuthorization(schoolId, classId, actor, sectionId || null);

  // 4. Validate Student IDs against the academic year of the attendance date
  const studentIds = records.map(r => r.studentId);
  const year = await findAttendanceYear(schoolId, date);
  const validStudents = await validateStudentsForAttendance({ schoolId, classId, sectionId, studentIds, year });

  // 5. Resolve Academic Year and Absentee Threshold
  const academicYear = await resolveAcademicYear(schoolId, data.academicYear, date);
  const absenteeThreshold = await resolveAbsenteeThreshold(schoolId);
  const monthStr = date.slice(0, 7); // YYYY-MM
  const markedByUserId = actor?.id || actor?.userId || null;

  let savedSession;
  let isNewSession = false;

  // 6. Transactional Execution
  savedSession = await prisma.$transaction(async (tx) => {
    // Step A: Atomic Session Upsert
    const sessionRow = await attendanceRepository.upsertSession({
      schoolId,
      classId,
      sectionId: sectionId || null,
      date,
      session,
      markedByUserId,
      submittedAt: new Date()
    }, tx);

    const sessionId = sessionRow.id;

    // Step B: Bulk upsert individual student records
    await attendanceRepository.batchUpsertRecords(
      schoolId,
      sessionId,
      records,
      tx
    );

    // Step C: Efficient Batch Recalculate Student Stats & Absentee Flags
    await attendanceRepository.batchRecalculateStudentStats(
      schoolId,
      classId,
      studentIds,
      academicYear,
      monthStr,
      absenteeThreshold,
      tx,
      year
    );

    // Step D: Auto-resolve pending attendance notifications for this class & date
    await attendanceRepository.resolvePendingAttendanceNotifications(schoolId, classId, date, tx);

    return attendanceRepository.findSessionById(schoolId, sessionId, tx);
  }, {
    maxWait: 10000,
    timeout: 60000
  });

  // 7. Canonical Audit Logging
  await createAuditLog({
    schoolId,
    entityType: 'AttendanceSession',
    entityId: savedSession.id,
    actionPerformed: isNewSession
      ? `RECORD_ATTENDANCE: ${cls.name} (${date} - ${session})`
      : `UPDATE_ATTENDANCE: ${cls.name} (${date} - ${session})`,
    userName: actor?.email || actor?.userId || 'Teacher',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      classId: { old: null, new: classId },
      date: { old: null, new: date },
      session: { old: null, new: session },
      recordsCount: { old: null, new: records.length }
    }
  });

  // 8. Notify linked parents of Present/Absent/Late attendance status (non-blocking for save reliability)
  try {
    const studentsById = new Map(validStudents.map(s => [s.id, s]));
    await notifyParentsOfAttendance({
      schoolId,
      classId,
      date,
      session,
      records,
      studentsById,
      actorUserId: actor?.userId || actor?.id || null
    });
  } catch {
    // Non-fatal: attendance records are already persisted
  }

  return savedSession;
}

/**
 * Updates an existing attendance session's student records and recalculates stats.
 */
export async function updateAttendanceSession(schoolId, id, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update attendance');
  }

  const existingSession = await attendanceRepository.findSessionById(schoolId, id);
  if (!existingSession) {
    throw new NotFoundError('Attendance session');
  }

  await assertNotFutureDate(schoolId, existingSession.date);
  await assertDateInOpenYear(schoolId, existingSession.date);

  if (actor && isTeacherActor(actor)) await assertTeacherDateInCurrentYear(schoolId, existingSession.date);

  // 1. Verify Teacher Authorization
  await verifyTeacherClassAuthorization(schoolId, existingSession.classId, actor, existingSession.sectionId || null);

  const { records } = data;

  // 2. Validate Student IDs against the academic year of the session date
  const studentIds = records.map(r => r.studentId);
  const year = await findAttendanceYear(schoolId, existingSession.date);
  const validStudents = await validateStudentsForAttendance({
    schoolId,
    classId: existingSession.classId,
    sectionId: existingSession.sectionId,
    studentIds,
    year
  });

  const academicYear = await resolveAcademicYear(schoolId, null, existingSession.date);
  const absenteeThreshold = await resolveAbsenteeThreshold(schoolId);
  const monthStr = existingSession.date.slice(0, 7);

  let updatedSession;

  // 3. Transactional Execution
  updatedSession = await prisma.$transaction(async (tx) => {
    // Step A: Row lock target session
    await attendanceRepository.lockSessionForUpdate(schoolId, id, tx);

    // Step B: Bulk upsert modified student records
    await attendanceRepository.batchUpsertRecords(
      schoolId,
      id,
      records,
      tx
    );

    // Step C: Efficient Batch Recalculate Student Stats & Absentee Flags
    await attendanceRepository.batchRecalculateStudentStats(
      schoolId,
      existingSession.classId,
      studentIds,
      academicYear,
      monthStr,
      absenteeThreshold,
      tx,
      year
    );

    // Step D: Auto-resolve pending attendance notifications for this class & date
    await attendanceRepository.resolvePendingAttendanceNotifications(schoolId, existingSession.classId, existingSession.date, tx);

    return attendanceRepository.findSessionById(schoolId, id, tx);
  }, {
    maxWait: 10000,
    timeout: 60000
  });

  // 4. Canonical Audit Logging
  await createAuditLog({
    schoolId,
    entityType: 'AttendanceSession',
    entityId: id,
    actionPerformed: `UPDATE_ATTENDANCE: ${existingSession.class?.name || id} (${existingSession.date} - ${existingSession.session})`,
    userName: actor?.email || actor?.userId || 'Teacher',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      recordsUpdated: { old: null, new: records.length }
    }
  });

  try {
    const studentsById = new Map(validStudents.map(s => [s.id, s]));
    await notifyParentsOfAttendance({
      schoolId,
      classId: existingSession.classId,
      date: existingSession.date,
      session: existingSession.session,
      records,
      studentsById,
      actorUserId: actor?.userId || actor?.id || null
    });
  } catch {
    // Non-fatal: updated attendance records are already persisted
  }

  return updatedSession;
}

/**
 * Voids / deletes an attendance session (Admin only) and recalculates affected student stats.
 */
export async function deleteAttendanceSession(schoolId, id, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete attendance session');
  }

  if (actor) {
    const systemRole = actor.systemRole || actor.role;
    if (
      systemRole === SYSTEM_ROLES.TEACHER ||
      systemRole === SYSTEM_ROLES.STAFF ||
      systemRole === SYSTEM_ROLES.PARENT ||
      systemRole === 'teacher' ||
      systemRole === 'staff' ||
      systemRole === 'parent'
    ) {
      throw new ForbiddenError('Teachers and staff are not authorized to delete attendance sessions');
    }
  }

  const existingSession = await attendanceRepository.findSessionById(schoolId, id);
  if (!existingSession) {
    throw new NotFoundError('Attendance session');
  }

  await assertDateInOpenYear(schoolId, existingSession.date);

  const academicYear = await resolveAcademicYear(schoolId, null, existingSession.date);
  const absenteeThreshold = await resolveAbsenteeThreshold(schoolId);
  const monthStr = existingSession.date.slice(0, 7);

  const year = await findAttendanceYear(schoolId, existingSession.date);

  await prisma.$transaction(async (tx) => {
    // Step A: Lock session for update
    await attendanceRepository.lockSessionForUpdate(schoolId, id, tx);

    // Step B: Collect affected student IDs
    const affectedRecords = await attendanceRepository.findRecordsBySessionId(schoolId, id, tx);
    const affectedStudentIds = Array.from(new Set(affectedRecords.map(r => r.studentId))).sort();

    // Step C: Delete session (cascades to attendance_records)
    await attendanceRepository.deleteSession(schoolId, id, tx);

    // Step D: Efficient Batch Recalculate Student Stats & Absentee Flags
    await attendanceRepository.batchRecalculateStudentStats(
      schoolId,
      existingSession.classId,
      affectedStudentIds,
      academicYear,
      monthStr,
      absenteeThreshold,
      tx,
      year
    );
  }, {
    maxWait: 10000,
    timeout: 60000
  });

  // Canonical Audit Logging
  await createAuditLog({
    schoolId,
    entityType: 'AttendanceSession',
    entityId: id,
    actionPerformed: `DELETE_ATTENDANCE_SESSION: ${id}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      id: { old: id, new: null }
    }
  });

  return null;
}

const calcPct = (present, absent, late) => {
  const recorded = present + absent + late;
  return recorded === 0 ? null : Number((((present + late) / recorded) * 100).toFixed(1));
};

export async function getDashboardStats(schoolId, dateStr = null, sessionFilter = 'all', yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  // With year filtering on, the day shown is always inside the selected year
  const targetDate = clampDateToYear(yearScope, dateStr || new Date().toISOString().split('T')[0]);
  const normalizedSession = (sessionFilter || 'ALL').trim().toUpperCase();

  const [allClasses, dailySessions] = await Promise.all([
    attendanceRepository.findClassesForDashboard(schoolId),
    attendanceRepository.findDailySessionsForDashboard(schoolId, targetDate)
  ]);

  const filteredSessions = normalizedSession === 'ALL'
    ? dailySessions
    : dailySessions.filter(s => (s.session || 'STANDARD').toUpperCase() === normalizedSession);

  const sessionsByClass = new Map();
  for (const sess of filteredSessions) {
    if (!sessionsByClass.has(sess.classId)) sessionsByClass.set(sess.classId, []);
    sessionsByClass.get(sess.classId).push(sess);
  }

  const byClass = {};
  const gradeAcc = new Map();
  const pendingClassList = [];
  const pendingSections = [];
  const school = { total: 0, present: 0, absent: 0, late: 0 };
  let sectionsTotal = 0;
  let sectionsMarked = 0;

  for (const cls of allClasses) {
    const gradeLevel = cls.gradeLevel ? String(cls.gradeLevel) : 'General';
    const className = cls.name || 'Class';
    const enrolled = Array.isArray(cls.students) ? cls.students : [];
    const secList = Array.isArray(cls.sections) ? cls.sections : [];
    const classSessions = sessionsByClass.get(cls.id) || [];
    const studentSectionMap = new Map(
      enrolled.filter(s => s.sectionId).map(s => [s.id, s.sectionId])
    );

    const units = secList.length > 0
      ? secList.map(sec => ({
        sectionId: sec.id,
        name: (sec.name || '').trim(),
        strength: enrolled.filter(s => s.sectionId === sec.id).length
      }))
      : [{ sectionId: null, name: '', strength: enrolled.length }];

    const computed = units.map(u => {
      let present = 0;
      let absent = 0;
      let late = 0;

      for (const sess of classSessions) {
        const isOwn = !!u.sectionId && sess.sectionId === u.sectionId;
        if (u.sectionId && sess.sectionId && !isOwn) continue;

        for (const r of sess.records || []) {
          if (u.sectionId && !isOwn) {
            const belongs = studentSectionMap.get(r.studentId) === u.sectionId || secList.length === 1;
            if (!belongs) continue;
          }
          if (r.status === 'Present') present++;
          else if (r.status === 'Absent') absent++;
          else if (r.status === 'Late') late++;
        }
      }

      const recorded = present + absent + late;
      const isUnmarked = recorded === 0;
      const formattedName = u.name ? `${className} - Section ${u.name}` : className;

      return {
        id: u.sectionId ? `${cls.id}_${u.sectionId}` : cls.id,
        key: u.sectionId ? `${cls.id}:${u.sectionId}` : `${cls.id}:all`,
        classId: cls.id,
        sectionId: u.sectionId,
        className,
        sectionName: u.name || null,
        formattedName,
        gradeLevel,
        total: u.strength,
        present,
        absent,
        late,
        percentage: calcPct(present, absent, late),
        isUnmarked
      };
    });

    sectionsTotal += computed.length;
    const markedUnits = computed.filter(u => !u.isUnmarked);
    sectionsMarked += markedUnits.length;
    computed.filter(u => u.isUnmarked).forEach(u => pendingSections.push(u));

    if (markedUnits.length === 0) {
      pendingClassList.push({
        classId: cls.id,
        className,
        gradeLevel,
        total: enrolled.length,
        present: 0,
        absent: 0,
        late: 0,
        percentage: null,
        isUnmarked: true,
        sections: computed
      });
      continue;
    }

    const cPresent = markedUnits.reduce((n, u) => n + u.present, 0);
    const cAbsent = markedUnits.reduce((n, u) => n + u.absent, 0);
    const cLate = markedUnits.reduce((n, u) => n + u.late, 0);
    const cStrength = markedUnits.reduce((n, u) => n + u.total, 0);

    byClass[cls.id] = {
      classId: cls.id,
      className,
      gradeLevel,
      total: enrolled.length,
      present: cPresent,
      absent: cAbsent,
      late: cLate,
      percentage: calcPct(cPresent, cAbsent, cLate),
      sections: computed
    };

    if (!gradeAcc.has(gradeLevel)) {
      gradeAcc.set(gradeLevel, { total: 0, present: 0, absent: 0, late: 0 });
    }
    const g = gradeAcc.get(gradeLevel);
    g.total += cStrength;
    g.present += cPresent;
    g.absent += cAbsent;
    g.late += cLate;

    school.total += cStrength;
    school.present += cPresent;
    school.absent += cAbsent;
    school.late += cLate;
  }

  const byGrade = {};
  for (const [gradeLevel, g] of gradeAcc.entries()) {
    byGrade[gradeLevel] = { ...g, percentage: calcPct(g.present, g.absent, g.late) };
  }

  return {
    date: targetDate,
    session: normalizedSession,
    classesTotal: sectionsTotal,
    classesMarked: sectionsMarked,
    classesPending: pendingSections.length,
    pendingClassList,
    pendingSections,
    schoolWide: { ...school, percentage: calcPct(school.present, school.absent, school.late) },
    byGrade,
    byClass
  };
}

/**
 * Retrieves detailed student attendance timeline and cumulative statistics.
 */
export async function getStudentAttendance(schoolId, studentId, query = {}, requester = null, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const student = await prisma.student.findFirst({
    where: { id: studentId, schoolId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      rollNumber: true,
      classId: true,
      class: {
        select: {
          id: true,
          name: true
        }
      }
    }
  });

  if (!student) {
    throw new NotFoundError('Student');
  }

  // Parent Authorization Check
  if (requester && (requester.systemRole === SYSTEM_ROLES.PARENT || requester.role === 'parent')) {
    const parentProfile = await prisma.parentProfile.findFirst({
      where: {
        schoolId,
        userId: requester.id || requester.userId
      },
      select: { id: true }
    });

    if (!parentProfile) {
      throw new ForbiddenError('Parent profile not found');
    }

    const link = await prisma.parentStudentLink.findFirst({
      where: {
        schoolId,
        parentProfileId: parentProfile.id,
        studentId
      }
    });

    if (!link) {
      throw new ForbiddenError('You are not authorized to view attendance for this student');
    }
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;

  const now = new Date();
  const options = {
    skip,
    take: limit
  };

  if (query.filter === 'weekly') {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(now.getDate() - 7);
    options.startDate = sevenDaysAgo.toISOString().split('T')[0];
    options.endDate = now.toISOString().split('T')[0];
  } else if (query.filter === 'monthly') {
    const monthPrefix = now.toISOString().split('T')[0].slice(0, 7);
    options.startDate = `${monthPrefix}-01`;
    options.endDate = now.toISOString().split('T')[0];
  }

  if (yearScope) {
    const win = limitToYear(yearScope, { startDate: options.startDate, endDate: options.endDate });
    options.startDate = win.startDate;
    options.endDate = win.endDate;
  }

  const academicYear = yearScope?.label || await resolveAcademicYear(schoolId, query.academicYear);

  let [records, total, cumulativeStat] = await Promise.all([
    attendanceRepository.findRecordsByStudent(schoolId, studentId, options),
    attendanceRepository.countRecordsByStudent(schoolId, studentId, options),
    attendanceRepository.findAttendanceStat(schoolId, studentId, academicYear)
  ]);

  if (!cumulativeStat) {
    const dynamicStat = await attendanceRepository.aggregateStudentRecords(schoolId, studentId, yearScope?.startDate || null, yearScope?.endDate || null);
    if (dynamicStat && dynamicStat.totalDays > 0) {
      cumulativeStat = {
        academicYear,
        ...dynamicStat
      };
    }
  }

  return {
    student,
    cumulativeStat: cumulativeStat || {
      academicYear,
      totalDays: 0,
      presentDays: 0,
      absentDays: 0,
      lateDays: 0,
      percentage: 100
    },
    timeline: records,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1
    }
  };
}

/**
 * Lists paginated AbsenteeFlag records.
 */
export async function listAbsenteeFlags(schoolId, query = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const options = {
    classId: query.classId,
    month: query.month,
    isResolved: query.isResolved,
    skip,
    take: limit
  };

  const [flags, total] = await Promise.all([
    attendanceRepository.findAbsenteeFlags(schoolId, options),
    attendanceRepository.countAbsenteeFlags(schoolId, options)
  ]);

  return {
    flags,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1
    }
  };
}

/**
 * Resolves an AbsenteeFlag.
 */
export async function resolveAbsenteeFlag(schoolId, id, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const existingFlag = await attendanceRepository.findAbsenteeFlagById(schoolId, id);
  if (!existingFlag) {
    throw new NotFoundError('Absentee flag');
  }

  const isResolved = data.isResolved !== undefined ? Boolean(data.isResolved) : true;

  const updatedFlag = await attendanceRepository.updateAbsenteeFlag(schoolId, id, {
    isResolved
  });

  await createAuditLog({
    schoolId,
    entityType: 'AbsenteeFlag',
    entityId: id,
    actionPerformed: `RESOLVE_ABSENTEE_FLAG: ${existingFlag.student?.firstName || id} (${existingFlag.monthStr})`,
    userName: actor?.email || actor?.userId || 'Staff',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      isResolved: { old: existingFlag.isResolved, new: isResolved },
      resolutionNotes: data.resolutionNotes || null
    }
  });

  return updatedFlag;
}

/**
 * Retrieves attendance settings for a tenant.
 */
export async function getAttendanceSettings(schoolId) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const [setting, school] = await Promise.all([
    prisma.schoolSetting.findFirst({
      where: {
        schoolId,
        category: 'attendanceSettings'
      }
    }),
    prisma.school.findFirst({
      where: { id: schoolId },
      select: { timezone: true }
    })
  ]);

  const rawData = setting?.data || {};
  return {
    cutoffTime: rawData.cutoffTime || '09:30',
    lateThreshold: rawData.lateThreshold || rawData.cutoffTime || '09:30',
    absenteeThreshold: Number.isInteger(Number(rawData.absenteeThreshold)) && Number(rawData.absenteeThreshold) > 0
      ? Number(rawData.absenteeThreshold)
      : 2,
    workingHoursStart: rawData.workingHoursStart || '09:00',
    workingHoursEnd: rawData.workingHoursEnd || '16:00',
    timezone: rawData.timezone || school?.timezone || 'Asia/Kolkata',
    lastCutoffCheckDate: rawData.lastCutoffCheckDate || null
  };
}

/**
 * Updates attendance settings for a tenant.
 */
export async function updateAttendanceSettings(schoolId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const existingSetting = await prisma.schoolSetting.findFirst({
    where: {
      schoolId,
      category: 'attendanceSettings'
    }
  });

  const mergedData = {
    ...(existingSetting?.data || {}),
    ...(data.cutoffTime !== undefined && { cutoffTime: data.cutoffTime }),
    ...(data.lateThreshold !== undefined && { lateThreshold: data.lateThreshold }),
    ...(data.absenteeThreshold !== undefined && { absenteeThreshold: Number(data.absenteeThreshold) }),
    ...(data.workingHoursStart !== undefined && { workingHoursStart: data.workingHoursStart }),
    ...(data.workingHoursEnd !== undefined && { workingHoursEnd: data.workingHoursEnd }),
    ...(data.timezone !== undefined && { timezone: data.timezone })
  };

  const updatedSetting = await prisma.schoolSetting.upsert({
    where: {
      schoolId_category: {
        schoolId,
        category: 'attendanceSettings'
      }
    },
    create: {
      schoolId,
      category: 'attendanceSettings',
      data: mergedData
    },
    update: {
      data: mergedData
    }
  });

  await createAuditLog({
    schoolId,
    entityType: 'SchoolSetting',
    entityId: updatedSetting.id,
    actionPerformed: 'UPDATE_ATTENDANCE_SETTINGS',
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      attendanceSettings: {
        old: existingSetting?.data || null,
        new: mergedData
      }
    }
  });

  return {
    cutoffTime: mergedData.cutoffTime || '09:30',
    lateThreshold: mergedData.lateThreshold || mergedData.cutoffTime || '09:30',
    absenteeThreshold: mergedData.absenteeThreshold || 2,
    workingHoursStart: mergedData.workingHoursStart || '09:00',
    workingHoursEnd: mergedData.workingHoursEnd || '16:00',
    timezone: mergedData.timezone || 'Asia/Kolkata',
    lastCutoffCheckDate: mergedData.lastCutoffCheckDate || null
  };
}