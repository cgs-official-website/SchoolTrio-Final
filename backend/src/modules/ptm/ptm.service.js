import { getTeacherScope } from '../classes/teacher-scope.js';
import { prisma } from '../../database/prisma.client.js';
import * as ptmRepository from './ptm.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import {
  ValidationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  TenantAccessError
} from '../../utils/app-error.js';
import { PTM_STATUS, PTM_TYPES } from './ptm.schema.js';
import { hasAdminPanelScope } from '../../utils/access-scope.js';
import { resolveClassTeacherForStudent } from '../classes/teacher-scope.js';
import { ptmYearWhere, assertPtmDateOpen } from './ptm.year.js';
import { logger } from '../../utils/logger.js';
import {
  notifyUsers,
  parentUserIdsForStudent,
  teacherUserIdForStaffProfile,
  classTeacherUserIdsForSection
} from '../notifications/notifications.helpers.js';

function getTeacherHeadedScope(teacherProfile) {
  const sectionIds = new Set();
  const classIds = new Set();

  for (const link of (teacherProfile?.sectionClassTeacherLinks || [])) {
    if (link?.sectionId) sectionIds.add(link.sectionId);
    if (link?.section?.classId) classIds.add(link.section.classId);
  }
  for (const sec of (teacherProfile?.headedSections || [])) {
    if (sec?.id) sectionIds.add(sec.id);
    if (sec?.classId) classIds.add(sec.classId);
  }
  for (const cls of (teacherProfile?.headedClasses || [])) {
    if (cls?.id) classIds.add(cls.id);
  }
  if (sectionIds.size === 0 && teacherProfile?.assignedClassId) {
    classIds.add(teacherProfile.assignedClassId);
  }
  return { sectionIds, classIds };
}

function isStudentInTeacherHeadedScope(teacherProfile, student) {
  if (!teacherProfile || !student) return false;
  const { sectionIds, classIds } = getTeacherHeadedScope(teacherProfile);
  if (student.sectionId && sectionIds.has(student.sectionId)) return true;
  if (sectionIds.size === 0 && student.classId && classIds.has(student.classId)) return true;
  if (teacherProfile.headedClasses?.some((c) => c.id === student.classId) && sectionIds.size === 0) return true;
  return false;
}

/**
 * Normalizes and formats a raw PtmAppointment record into a safe, rich client DTO.
 *
 * @param {Object} ptm - Raw Prisma PtmAppointment entity with relations
 * @returns {Object} Safe DTO
 */
export function formatPtm(ptm) {
  if (!ptm) return null;

  const studentName = ptm.student
    ? `${ptm.student.firstName} ${ptm.student.lastName || ''}`.trim()
    : 'Unknown Student';

  const parent = ptm.student?.parents?.[0]?.parent;
  const parentName = parent?.name || 'Parent';
  const parentPhone = parent?.phone || null;

  const teacherName = ptm.teacher?.name || 'Class Teacher';
  const className = ptm.class?.name || null;

  return {
    id: ptm.id,
    schoolId: ptm.schoolId,
    studentId: ptm.studentId,
    studentName,
    studentAdmissionNumber: ptm.student?.admissionNumber || null,
    teacherId: ptm.teacherId,
    teacherName,
    teacherEmail: ptm.teacher?.email || null,
    teacherPhone: ptm.teacher?.phone || null,
    parentName,
    parentPhone,
    classId: ptm.classId,
    className,
    date: ptm.date,
    timeSlot: ptm.timeSlot,
    time: ptm.timeSlot, // Frontend compatibility alias
    type: ptm.type || PTM_TYPES.IN_PERSON,
    status: ptm.status,
    notes: ptm.notes || null,
    createdAt: ptm.createdAt,
    updatedAt: ptm.updatedAt
  };
}

/**
 * Validates whether an actor role is an Administrative role.
 */
function isAdministrator(actor) {
  // Admin-panel roles (set in Roles & Permissions) see school-wide PTMs like an administrator
  if (hasAdminPanelScope(actor)) return true;
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return (
    role === SYSTEM_ROLES.SUPER_ADMIN ||
    role === SYSTEM_ROLES.SCHOOL_ADMIN ||
    role === SYSTEM_ROLES.ADMIN ||
    role === 'SUPER_ADMIN' ||
    role === 'SCHOOL_ADMIN' ||
    role === 'ADMIN'
  );
}

/**
 * Validates whether an actor role is a Parent role.
 */
function isParent(actor) {
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return role === SYSTEM_ROLES.PARENT || role === 'PARENT';
}

/**
 * Resolves teacher StaffProfile and verifies active status.
 */
async function resolveTeacherProfile(schoolId, actor, tx = prisma) {
  const userId = actor.id || actor.userId;
  const profile = await ptmRepository.findStaffProfileByUserId(schoolId, userId, tx);

  if (!profile) {
    throw new ForbiddenError('Staff profile not found for authenticated teacher');
  }

  if (profile.user?.isActive === false || profile.status !== 'Active') {
    throw new ForbiddenError('Teacher account is deactivated or inactive');
  }

  return profile;
}

/**
 * Lists PTM appointments for the authenticated teacher's assigned class / schedule.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Validated query parameters
 * @param {Object} actor - Authenticated teacher context
 * @returns {Promise<{ data: Array, pagination: Object }>}
 */
export async function listTeacherPtms(schoolId, query = {}, actor, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const isAdmin = isAdministrator(actor);
  let teacherId = null;
  let selfId = null;
  let classTeacherClassIds = new Set();
  const targetClassId = query.classId || null;
  const targetClassIds = null;
  const targetSectionId = query.sectionId || null;

  if (!isAdmin) {
    const teacherProfile = await resolveTeacherProfile(schoolId, actor);
    selfId = teacherProfile.id;

    const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    const headed = getTeacherHeadedScope(teacherProfile);
    classTeacherClassIds = new Set([
      ...scope.classTeacherClassIds,
      ...headed.classIds
    ]);

    if (targetClassId) {
      // Viewing one class: allowed for the class incharge AND for subject teachers of that
      // class (view only). Shows the meetings scheduled by that class's incharge.
      const inScope =
        scope.classIds.has(targetClassId) ||
        classTeacherClassIds.has(targetClassId) ||
        teacherProfile.assignedClassId === targetClassId;
      if (!inScope) {
        throw new ForbiddenError('You can only view PTM meetings of classes you handle');
      }
      if (targetSectionId) {
        const sectionOk =
          scope.sectionIds.has(targetSectionId) ||
          scope.wholeClassIds.has(targetClassId) ||
          scope.classTeacherSectionIds.has(targetSectionId) ||
          headed.sectionIds.has(targetSectionId) ||
          teacherProfile.assignedClassId === targetClassId;
        if (!sectionOk) {
          throw new ForbiddenError('You can only view PTM meetings of sections you handle');
        }
      }
      teacherId = null; // class-wide view
    } else {
      // No class chosen: the teacher's own meetings across every class
      teacherId = selfId;
    }
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const skip = (page - 1) * limit;

  const todayStr = new Date().toISOString().split('T')[0];

  const filterOptions = {
    yearWhere: await ptmYearWhere(schoolId, yearScope, todayStr),
    teacherId,
    classId: targetClassId,
    sectionId: targetSectionId,
    tab: query.tab,
    date: query.date,
    status: query.status,
    todayStr,
    skip,
    limit,
    sort: query.sort || 'date',
    order: query.order || 'asc'
  };

  const [appointments, total] = await Promise.all([
    ptmRepository.findTeacherAppointments(schoolId, filterOptions),
    ptmRepository.countTeacherAppointments(schoolId, filterOptions)
  ]);

  const totalPages = Math.ceil(total / limit) || 1;

  return {
    data: appointments.map((a) => ({
      ...formatPtm(a),
      // Only the meeting owner / class incharge may approve, decline or cancel. Others are view only.
      canManage: isAdmin || a.teacherId === selfId || (a.classId ? classTeacherClassIds.has(a.classId) : false)
    })),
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
 * Lists PTM appointments for a specific student (Parent custody verified).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} query - Validated query parameters
 * @param {Object} actor - Authenticated parent/staff context
 * @returns {Promise<{ data: Array, pagination: Object }>}
 */
export async function listStudentPtms(schoolId, studentId, query = {}, actor, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  // 1. Verify student exists in tenant
  const student = await ptmRepository.findStudentById(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  // 2. Parent Custody Check
  if (isParent(actor)) {
    const userId = actor.id || actor.userId;
    const authorizedStudentIds = await ptmRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (!authorizedStudentIds.includes(studentId)) {
      throw new NotFoundError('Student');
    }
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const skip = (page - 1) * limit;

  const todayStr = new Date().toISOString().split('T')[0];

  const filterOptions = {
    yearWhere: await ptmYearWhere(schoolId, yearScope, todayStr),
    studentId,
    tab: query.tab,
    status: query.status,
    todayStr,
    skip,
    limit,
    sort: query.sort || 'date',
    order: query.order || 'asc'
  };

  const [appointments, total] = await Promise.all([
    ptmRepository.findStudentAppointments(schoolId, filterOptions),
    ptmRepository.countStudentAppointments(schoolId, filterOptions)
  ]);

  const totalPages = Math.ceil(total / limit) || 1;

  return {
    data: appointments.map(formatPtm),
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
 * Retrieves a single PTM appointment by ID with role-based ownership checks.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Appointment UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>} Formatted PTM DTO
 */
export async function getPtmById(schoolId, id, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const appointment = await ptmRepository.findAppointmentById(schoolId, id);
  if (!appointment) {
    throw new NotFoundError('PTM Appointment');
  }

  // Ownership verification
  if (isParent(actor)) {
    const userId = actor.id || actor.userId;
    const authorizedStudentIds = await ptmRepository.findAuthorizedStudentIdsForParent(schoolId, userId);
    if (!authorizedStudentIds.includes(appointment.studentId)) {
      throw new NotFoundError('PTM Appointment');
    }
  } else if (!isAdministrator(actor)) {
    const teacherProfile = await resolveTeacherProfile(schoolId, actor);
    const matchesScope = isStudentInTeacherHeadedScope(teacherProfile, appointment.student);
    if (appointment.teacherId !== teacherProfile.id && !matchesScope && appointment.classId !== teacherProfile.assignedClassId) {
      throw new ForbiddenError('You are not authorized to view this appointment');
    }
  }

  return formatPtm(appointment);
}

/**
 * Creates a new PTM appointment with transactional conflict & double-booking prevention.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} inputData - Validated appointment creation data
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>} Created PTM DTO
 */
export async function createPtm(schoolId, inputData, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const startedAt = Date.now();
  const isAdmin = isAdministrator(actor);
  const timeSlot = inputData.timeSlot || inputData.time;
  const actorUserId = actor?.id || actor?.userId || null;
  const actorRole = actor?.systemRole || actor?.role || null;
  let teacherId = inputData.teacherId;
  let classId = inputData.classId || null;

  try {
    await assertPtmDateOpen(schoolId, inputData.date);

    // 1. Verify student & authorize actor BEFORE opening an interactive transaction
    //    so read-only queries do not hold transaction locks/connections across remote DB round-trips.
    let student = null;

    if (!isAdmin) {
      const [studentRes, teacherRes] = await Promise.allSettled([
        ptmRepository.findStudentScopeById(schoolId, inputData.studentId),
        resolveTeacherProfile(schoolId, actor)
      ]);

      if (studentRes.status === 'rejected') throw studentRes.reason;
      student = studentRes.value;
      if (!student) {
        throw new NotFoundError('Student');
      }

      if (teacherRes.status === 'rejected') throw teacherRes.reason;
      const teacherProfile = teacherRes.value;
      teacherId = teacherProfile.id;

      // Ensure student belongs to one of the teacher's headed sections or classes
      if (!isStudentInTeacherHeadedScope(teacherProfile, student)) {
        throw new ForbiddenError('Teachers are only authorized to book meetings for students in their assigned class/section');
      }

      classId = student.classId;
    } else {
      const [foundStudent, prefetchedTeacher] = await Promise.all([
        ptmRepository.findStudentScopeById(schoolId, inputData.studentId),
        teacherId ? ptmRepository.findStaffProfileById(schoolId, teacherId) : Promise.resolve(null)
      ]);
      student = foundStudent;
      if (!student) {
        throw new NotFoundError('Student');
      }

      classId = inputData.classId || student.classId;

      if (!teacherId) {
        // Fallback to student's section/class teacher (from SectionClassTeacher join table / legacy)
        teacherId = await resolveClassTeacherForStudent(schoolId, student);
      }

      if (!teacherId) {
        throw new ValidationError('teacherId is required when creating an appointment as administrator');
      }

      const teacherStaff = prefetchedTeacher || await ptmRepository.findStaffProfileById(schoolId, teacherId);
      if (!teacherStaff || teacherStaff.status !== 'Active') {
        throw new ValidationError('Specified teacher profile is invalid or inactive');
      }
    }

    // 2. Execute ONLY lock + conflict verification + insert inside the transaction
    const created = await prisma.$transaction(
      async (tx) => {
        await ptmRepository.lockTeacherAndStudentForBooking(schoolId, teacherId, student.id, tx);

        const conflicts = await ptmRepository.checkAppointmentConflicts(
          schoolId,
          {
            teacherId,
            studentId: student.id,
            date: inputData.date,
            timeSlot
          },
          tx
        );

        if (conflicts.teacherConflict) {
          throw new ConflictError('Teacher is already booked for an appointment at this date and time slot');
        }

        if (conflicts.studentConflict) {
          throw new ConflictError('Student already has an appointment scheduled at this date and time slot');
        }

        return ptmRepository.createAppointment(
          {
            schoolId,
            studentId: student.id,
            teacherId,
            classId,
            date: inputData.date,
            timeSlot,
            type: inputData.type || PTM_TYPES.IN_PERSON,
            status: inputData.status || PTM_STATUS.CONFIRMED,
            notes: inputData.notes || null
          },
          tx
        );
      },
      { maxWait: 5000, timeout: 15000 }
    );

    logger.info({
      msg: '[PTM CREATE] Created PTM appointment',
      schoolId,
      appointmentId: created.id,
      studentId: created.studentId,
      teacherId: created.teacherId,
      actorUserId,
      actorRole,
      durationMs: Date.now() - startedAt
    });

    // Non-blocking Audit Log
    createAuditLog({
      schoolId,
      entityType: 'PtmAppointment',
      entityId: created.id,
      actionPerformed: `CREATE_PTM: ${created.date} ${created.timeSlot}`,
      userName: actor.name || actor.email || 'Teacher',
      userRole: actor.systemRole || actor.role,
      modifiedFields: {
        studentId: created.studentId,
        teacherId: created.teacherId,
        classId: created.classId,
        date: created.date,
        timeSlot: created.timeSlot,
        type: created.type,
        status: created.status
      }
    });

    const studentName = created.student
      ? `${created.student.firstName || ''} ${created.student.lastName || ''}`.trim() || 'your child'
      : 'your child';
    const parentUserIds = await parentUserIdsForStudent(schoolId, created.studentId);
    await notifyUsers({
      schoolId,
      userIds: parentUserIds,
      actorUserId,
      type: 'ptm',
      classId: created.classId || null,
      date: created.date || null,
      message: `New PTM scheduled on ${created.date}, ${created.timeSlot} for ${studentName}`
    });

    return formatPtm(created);
  } catch (error) {
    if (
      error instanceof TenantAccessError ||
      error instanceof NotFoundError ||
      error instanceof ForbiddenError ||
      error instanceof ValidationError ||
      error instanceof ConflictError
    ) {
      logger.warn({
        msg: '[PTM CREATE] Rejected appointment creation',
        schoolId,
        studentId: inputData.studentId,
        teacherId,
        actorUserId,
        actorRole,
        reason: error.message,
        durationMs: Date.now() - startedAt
      });
      throw error;
    }

    logger.error({
      msg: '[PTM CREATE] Unexpected database or transaction error',
      schoolId,
      studentId: inputData.studentId,
      teacherId,
      actorUserId,
      actorRole,
      errorCode: error?.code,
      errorMessage: error?.message,
      durationMs: Date.now() - startedAt
    });
    throw error;
  }
}

/**
 * Allowed status state machine transitions
 */
const ALLOWED_STATUS_TRANSITIONS = {
  [PTM_STATUS.PENDING]: [PTM_STATUS.CONFIRMED, PTM_STATUS.CANCELLED, PTM_STATUS.RESCHEDULE_REQUESTED],
  [PTM_STATUS.SCHEDULED]: [PTM_STATUS.CONFIRMED, PTM_STATUS.CANCELLED, PTM_STATUS.COMPLETED, PTM_STATUS.RESCHEDULE_REQUESTED],
  [PTM_STATUS.CONFIRMED]: [PTM_STATUS.CANCELLED, PTM_STATUS.COMPLETED, PTM_STATUS.RESCHEDULE_REQUESTED],
  [PTM_STATUS.RESCHEDULE_REQUESTED]: [PTM_STATUS.CONFIRMED, PTM_STATUS.CANCELLED, PTM_STATUS.COMPLETED],
  [PTM_STATUS.COMPLETED]: [], // Terminal
  [PTM_STATUS.CANCELLED]: []  // Terminal
};

/**
 * Updates the status of an existing PTM appointment with state machine & custody checks.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Appointment UUID
 * @param {Object} inputData - { status, notes }
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>} Updated PTM DTO
 */
export async function updatePtmStatus(schoolId, id, inputData, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const startedAt = Date.now();
  const newStatus = inputData.status;
  const actorUserId = actor?.id || actor?.userId || null;
  const actorRole = actor?.systemRole || actor?.role || null;
  let currentStatus = null;

  try {
    // 1. Fetch appointment & role scope outside an interactive transaction so slow/remote
    //    DB round-trips do not hold a pool slot or hit Prisma's 5s P2028 transaction timeout.
    let appointment = null;

    if (isParent(actor)) {
      const [foundAppointment, authorizedStudentIds] = await Promise.all([
        ptmRepository.findAppointmentForStatusUpdate(schoolId, id),
        ptmRepository.findAuthorizedStudentIdsForParent(schoolId, actorUserId)
      ]);
      appointment = foundAppointment;
      if (!appointment) {
        throw new NotFoundError('PTM Appointment');
      }
      if (!authorizedStudentIds.includes(appointment.studentId)) {
        throw new NotFoundError('PTM Appointment');
      }

      // Parents can only request a reschedule
      if (newStatus !== PTM_STATUS.RESCHEDULE_REQUESTED) {
        throw new ForbiddenError('Parents can only request a reschedule');
      }
      const trimmedReason = typeof inputData.notes === 'string' ? inputData.notes.trim() : '';
      if (trimmedReason.length < 3) {
        throw new ValidationError('Please enter a reason for the reschedule request');
      }
    } else {
      if (newStatus === PTM_STATUS.RESCHEDULE_REQUESTED) {
        throw new ForbiddenError('Only a parent can request a reschedule');
      }

      if (!isAdministrator(actor)) {
        const [apptRes, teacherRes] = await Promise.allSettled([
          ptmRepository.findAppointmentForStatusUpdate(schoolId, id),
          resolveTeacherProfile(schoolId, actor)
        ]);
        if (apptRes.status === 'rejected') throw apptRes.reason;
        appointment = apptRes.value;
        if (!appointment) {
          throw new NotFoundError('PTM Appointment');
        }
        if (teacherRes.status === 'rejected') throw teacherRes.reason;
        const teacherProfile = teacherRes.value;
        const matchesScope = isStudentInTeacherHeadedScope(teacherProfile, appointment.student);
        if (appointment.teacherId !== teacherProfile.id && !matchesScope && appointment.classId !== teacherProfile.assignedClassId) {
          throw new ForbiddenError('You are not authorized to update this appointment');
        }
      } else {
        appointment = await ptmRepository.findAppointmentForStatusUpdate(schoolId, id);
        if (!appointment) {
          throw new NotFoundError('PTM Appointment');
        }
      }
    }

    await assertPtmDateOpen(schoolId, appointment.date);
    currentStatus = appointment.status;

    // 2. Status Transition Validation
    if (currentStatus === newStatus) {
      // No-op status change
      const existingFull = await ptmRepository.findAppointmentById(schoolId, id);
      return formatPtm(existingFull || appointment);
    }

    const allowedNext = ALLOWED_STATUS_TRANSITIONS[currentStatus] || [];
    if (!allowedNext.includes(newStatus)) {
      throw new ValidationError(
        `Cannot change appointment status from '${currentStatus}' to '${newStatus}'`
      );
    }

    // 3. Execute Single Atomic Update (optimistic status guard preserves concurrency safety without $transaction)
    const nextNotes =
      isParent(actor) && newStatus === PTM_STATUS.RESCHEDULE_REQUESTED
        ? appointment.notes
          ? `${appointment.notes}\nParent reschedule request: ${inputData.notes.trim()}`
          : `Parent reschedule request: ${inputData.notes.trim()}`
        : inputData.notes !== undefined
          ? inputData.notes
          : appointment.notes;

    const updated = await ptmRepository.updateAppointment(schoolId, id, {
      status: newStatus,
      notes: nextNotes,
      expectedStatus: currentStatus
    });

    logger.info({
      msg: '[PTM STATUS UPDATE] Updated appointment status',
      schoolId,
      appointmentId: id,
      actorUserId,
      actorRole,
      fromStatus: currentStatus,
      toStatus: updated.status,
      durationMs: Date.now() - startedAt
    });

    // Non-blocking Audit Log
    createAuditLog({
      schoolId,
      entityType: 'PtmAppointment',
      entityId: updated.id,
      actionPerformed: `UPDATE_PTM_STATUS: ${updated.status}`,
      userName: actor.name || actor.email || 'User',
      userRole: actor.systemRole || actor.role,
      modifiedFields: {
        status: { old: currentStatus, new: newStatus },
        notes: nextNotes
      }
    });

    const studentName = updated.student
      ? `${updated.student.firstName || ''} ${updated.student.lastName || ''}`.trim() || 'Student'
      : 'Student';

    if (isParent(actor)) {
      const [teacherUserId, sectionClassTeacherIds] = await Promise.all([
        teacherUserIdForStaffProfile(schoolId, updated.teacherId),
        classTeacherUserIdsForSection(
          schoolId,
          appointment.student?.sectionId || null,
          appointment.student?.classId || updated.classId || null
        )
      ]);
      const targetTeacherIds = [
        ...(teacherUserId ? [teacherUserId] : []),
        ...sectionClassTeacherIds
      ];
      if (targetTeacherIds.length > 0) {
        const msg =
          newStatus === PTM_STATUS.RESCHEDULE_REQUESTED
            ? `Parent requested reschedule for ${studentName} (${updated.date}, ${updated.timeSlot}): ${inputData.notes.trim()}`
            : newStatus === PTM_STATUS.CANCELLED
              ? `Parent cancelled the meeting for ${studentName} (${updated.date}, ${updated.timeSlot})`
              : `Parent updated meeting status to ${updated.status} for ${studentName} (${updated.date}, ${updated.timeSlot})`;
        await notifyUsers({
          schoolId,
          userIds: targetTeacherIds,
          actorUserId,
          type: 'ptm',
          classId: updated.classId || null,
          date: updated.date || null,
          message: msg
        });
      }
    } else {
      const [parentUserIds, ownerTeacherUserId] = await Promise.all([
        parentUserIdsForStudent(schoolId, updated.studentId),
        teacherUserIdForStaffProfile(schoolId, updated.teacherId)
      ]);
      const msg =
        updated.status === PTM_STATUS.CANCELLED
          ? `Meeting cancelled for ${studentName} (${updated.date}, ${updated.timeSlot})`
          : updated.status === PTM_STATUS.CONFIRMED && currentStatus === PTM_STATUS.RESCHEDULE_REQUESTED
            ? `Meeting confirmed on ${updated.date}, ${updated.timeSlot} for ${studentName}`
            : `PTM status updated to ${updated.status} (${updated.date}, ${updated.timeSlot}) for ${studentName}`;
      const recipientIds = [
        ...parentUserIds,
        ...(ownerTeacherUserId ? [ownerTeacherUserId] : [])
      ];
      if (recipientIds.length > 0) {
        await notifyUsers({
          schoolId,
          userIds: recipientIds,
          actorUserId,
          type: 'ptm',
          classId: updated.classId || null,
          date: updated.date || null,
          message: msg
        });
      }
    }

    return formatPtm(updated);
  } catch (error) {
    if (error?.code === 'P2025') {
      logger.warn({
        msg: '[PTM STATUS UPDATE] Concurrent status update detected',
        schoolId,
        appointmentId: id,
        actorUserId,
        expectedStatus: currentStatus,
        toStatus: newStatus,
        durationMs: Date.now() - startedAt
      });
      throw new ConflictError('Appointment status was updated by another user. Please refresh and retry.');
    }

    if (
      error instanceof TenantAccessError ||
      error instanceof NotFoundError ||
      error instanceof ForbiddenError ||
      error instanceof ValidationError ||
      error instanceof ConflictError
    ) {
      logger.warn({
        msg: '[PTM STATUS UPDATE] Rejected status update',
        schoolId,
        appointmentId: id,
        actorUserId,
        actorRole,
        toStatus: newStatus,
        reason: error.message,
        durationMs: Date.now() - startedAt
      });
      throw error;
    }

    logger.error({
      msg: '[PTM STATUS UPDATE] Unexpected database or runtime error',
      schoolId,
      appointmentId: id,
      actorUserId,
      actorRole,
      fromStatus: currentStatus,
      toStatus: newStatus,
      errorCode: error?.code,
      errorMessage: error?.message,
      durationMs: Date.now() - startedAt
    });
    throw error;
  }
}

/**
 * Cancels a PTM appointment (soft-cancel: sets status to 'Cancelled').
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Appointment UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ message: string, id: string, status: string }>}
 */
export async function cancelPtm(schoolId, id, actor) {
  const updated = await updatePtmStatus(
    schoolId,
    id,
    { status: PTM_STATUS.CANCELLED },
    actor
  );

  return {
    message: 'PTM appointment successfully cancelled',
    id: updated.id,
    status: updated.status
  };
}
/**
 * Permanently deletes a PTM appointment.
 * Admins may delete any appointment. A teacher may delete only meetings they own or meetings of
 * a class they are class incharge of. Parents can never hard-delete (they cancel instead).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Appointment UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ message: string, id: string }>}
 */
export async function deletePtm(schoolId, id, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }
  if (isParent(actor)) {
    throw new ForbiddenError('Parents can only cancel appointments');
  }

  const appointment = await ptmRepository.findAppointmentById(schoolId, id);
  if (!appointment) {
    throw new NotFoundError('PTM Appointment');
  }

  if (!isAdministrator(actor)) {
    const teacherProfile = await resolveTeacherProfile(schoolId, actor);
    const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    const isOwner = appointment.teacherId === teacherProfile.id;
    const isClassIncharge = appointment.classId
      ? scope.classTeacherClassIds.has(appointment.classId) ||
      (teacherProfile.headedClasses || []).some((c) => c.id === appointment.classId)
      : false;
    if (!isOwner && !isClassIncharge) {
      throw new ForbiddenError('You are not authorized to delete this appointment');
    }
  }

  await assertPtmDateOpen(schoolId, appointment.date);

  const deleted = await ptmRepository.deleteAppointment(schoolId, id);
  if (!deleted) {
    throw new NotFoundError('PTM Appointment');
  }

  createAuditLog({
    schoolId,
    entityType: 'PtmAppointment',
    entityId: id,
    actionPerformed: 'DELETE_PTM',
    userName: actor.name || actor.email || 'User',
    userRole: actor.systemRole || actor.role,
    modifiedFields: {
      status: { old: appointment.status, new: null },
      date: { old: appointment.date, new: null }
    }
  });

  if (
    appointment.status !== PTM_STATUS.COMPLETED &&
    appointment.status !== PTM_STATUS.CANCELLED
  ) {
    const actorUserId = actor?.id || actor?.userId || null;
    const [parentUserIds, ownerTeacherUserId] = await Promise.all([
      parentUserIdsForStudent(schoolId, appointment.studentId),
      teacherUserIdForStaffProfile(schoolId, appointment.teacherId)
    ]);
    const studentName = appointment.student
      ? `${appointment.student.firstName || ''} ${appointment.student.lastName || ''}`.trim() || 'Student'
      : 'Student';
    const recipients = [
      ...parentUserIds,
      ...(ownerTeacherUserId ? [ownerTeacherUserId] : [])
    ];
    if (recipients.length > 0) {
      await notifyUsers({
        schoolId,
        userIds: recipients,
        actorUserId,
        type: 'ptm',
        classId: appointment.classId || null,
        date: appointment.date || null,
        message: `Meeting on ${appointment.date}, ${appointment.timeSlot} for ${studentName} was removed`
      });
    }
  }

  return { message: 'PTM appointment deleted successfully', id };
}
