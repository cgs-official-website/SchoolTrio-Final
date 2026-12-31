import * as leaveRepository from './leave.repository.js';
import * as notificationsRepository from '../notifications/notifications.repository.js';
import { prisma } from '../../database/prisma.client.js';
import {
  notifyUsers,
  parentUserIdsForStudent,
  classTeacherUserIdsForSection,
  adminUserIdsForSchool,
  teacherUserIdForStaffProfile
} from '../notifications/notifications.helpers.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { hasAdminPanelScope } from '../../utils/access-scope.js';
import {
  AppError,
  TenantAccessError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
  ValidationError
} from '../../utils/app-error.js';
import { getYearWindow, assertLeaveDateWritable } from './leave-year.js';

function truncateReason(reason, max = 180) {
  if (typeof reason !== 'string') return '';
  const trimmed = reason.trim();
  if (!trimmed) return '';
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 3).trimEnd()}...`;
}

function resolveActorDisplayName(actor) {
  if (!actor) return null;
  return actor.staffProfile?.name || actor.name || actor.email || null;
}

async function safeResolveActorNameMap(schoolId, leaves) {
  if (typeof leaveRepository.resolveActorNameMap !== 'function') {
    return new Map();
  }
  try {
    return (await leaveRepository.resolveActorNameMap(schoolId, leaves)) || new Map();
  } catch {
    return new Map();
  }
}

/**
 * Serializes raw LeaveApplication database entity for safe student/parent client response.
 *
 * @param {Object} leave - Raw Prisma LeaveApplication record
 * @param {Map<string, string>} [actorNameMap=new Map()]
 * @returns {Object} Safe DTO
 */
export function formatLeave(leave, actorNameMap = new Map()) {
  if (!leave) return null;

  const customData = leave.customData && typeof leave.customData === 'object' ? leave.customData : {};
  const reviewedByName =
    (leave.reviewedBy && actorNameMap?.get?.(leave.reviewedBy)) ||
    customData.reviewedByName ||
    null;
  const cancelledByName =
    (customData.cancelledBy && actorNameMap?.get?.(customData.cancelledBy)) ||
    customData.cancelledByName ||
    null;

  return {
    id: leave.id,
    studentId: leave.applicantId,
    leaveType: leave.leaveType,
    startDate: leave.startDate,
    endDate: leave.endDate,
    reason: leave.reason || null,
    status: leave.status,
    reviewedBy: leave.reviewedBy || null,
    reviewedByName,
    reviewedAt: customData.reviewedAt || null,
    reviewRemarks: customData.reviewRemarks || null,
    supportingDoc: customData.supportingDoc || null,
    cancelReason: customData.cancelReason || null,
    cancelledAt: customData.cancelledAt || null,
    cancelledBy: customData.cancelledBy || null,
    cancelledByName,
    createdAt: leave.createdAt,
    updatedAt: leave.updatedAt
  };
}

/**
 * Serializes raw LeaveApplication entity enriched with resolved applicant metadata for Admin/Staff responses.
 *
 * @param {Object} leave - Raw Prisma LeaveApplication record
 * @param {Map<string, { applicantName: string, applicantRole: string }>} [applicantMap=new Map()]
 * @param {Map<string, string>} [actorNameMap=new Map()]
 * @returns {Object} Enriched DTO
 */
export function formatTenantLeave(leave, applicantMap = new Map(), actorNameMap = new Map()) {
  if (!leave) return null;

  const customData = leave.customData && typeof leave.customData === 'object' ? leave.customData : {};
  const resolved = applicantMap.get(leave.applicantId) || {};

  const applicantName = resolved.applicantName || customData.applicantName || 'Applicant';
  const applicantRole = resolved.applicantRole || customData.applicantRole || 'student';
  const reviewedByName =
    (leave.reviewedBy && actorNameMap?.get?.(leave.reviewedBy)) ||
    customData.reviewedByName ||
    null;
  const cancelledByName =
    (customData.cancelledBy && actorNameMap?.get?.(customData.cancelledBy)) ||
    customData.cancelledByName ||
    null;

  return {
    id: leave.id,
    applicantId: leave.applicantId,
    applicantName,
    applicantRole,
    leaveType: leave.leaveType,
    startDate: leave.startDate,
    endDate: leave.endDate,
    reason: leave.reason || null,
    status: leave.status,
    reviewedBy: leave.reviewedBy || null,
    reviewedByName,
    reviewedAt: customData.reviewedAt || null,
    reviewRemarks: customData.reviewRemarks || null,
    supportingDoc: customData.supportingDoc || null,
    cancelReason: customData.cancelReason || null,
    cancelledAt: customData.cancelledAt || null,
    cancelledBy: customData.cancelledBy || null,
    cancelledByName,
    submittedAt: leave.createdAt,
    createdAt: leave.createdAt,
    updatedAt: leave.updatedAt
  };
}

/**
 * Retrieves student leave applications for authenticated parent or authorized staff.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [query={}] - Query parameters (page, limit, status, order)
 * @param {Object} [requester=null] - Authenticated user context
 * @returns {Promise<{ leaves: Array, pagination: Object }>}
 */
export async function getStudentLeaves(schoolId, studentId, query = {}, requester = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve student leaves');
  }

  // 1. Verify student exists in tenant
  const student = await leaveRepository.findStudentInTenant(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  // 2. Check parent authorization
  const isParent = requester?.systemRole === SYSTEM_ROLES.PARENT || requester?.role === SYSTEM_ROLES.PARENT;
  if (isParent) {
    const userId = requester.userId || requester.id;
    const authorizedStudentIds = await leaveRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (!authorizedStudentIds.includes(studentId)) {
      throw new NotFoundError('Student');
    }
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));

  const options = {
    page,
    limit,
    status: query.status,
    order: query.order || 'desc'
  };

  const { leaves, total } = await leaveRepository.findStudentLeaves(schoolId, studentId, options);
  const actorNameMap = await safeResolveActorNameMap(schoolId, leaves);
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    leaves: leaves.map(l => formatLeave(l, actorNameMap)),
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
 * Creates a student leave application for an authenticated parent or authorized staff.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} data - Validated leave data ({ leaveType, startDate, endDate, reason, supportingDoc })
 * @param {Object} [requester=null] - Authenticated user context
 * @returns {Promise<Object>} Created leave DTO
 */
async function assertNotPastStartDate(schoolId, startDate) {
  if (!startDate) return;
  const timezone = await leaveRepository.findSchoolTimezone(schoolId);
  if (startDate < getTodayInTimezone(timezone || DEFAULT_SCHOOL_TIMEZONE)) {
    throw new ValidationError('Leave cannot be applied for a past date');
  }
}

export async function createStudentLeave(schoolId, studentId, data, requester = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create leave application');
  }

  await assertLeaveDateWritable(schoolId, data.startDate);

  // 1. Verify student exists in tenant
  const student = await leaveRepository.findStudentInTenant(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  // 2. Check parent authorization
  const isParent = requester?.systemRole === SYSTEM_ROLES.PARENT || requester?.role === SYSTEM_ROLES.PARENT;
  if (isParent) {
    const userId = requester.userId || requester.id;
    const authorizedStudentIds = await leaveRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (!authorizedStudentIds.includes(studentId)) {
      throw new NotFoundError('Student');
    }
    await assertNotPastStartDate(schoolId, data.startDate);
  }

  // 3. Create leave record with strictly enforced status: 'Pending'
  const createdLeave = await withLeaveTransaction(async (tx) => {
    await assertNoOverlappingLeave(schoolId, studentId, data.startDate, data.endDate, null, tx);

    return leaveRepository.createLeave(schoolId, studentId, {
      leaveType: data.leaveType,
      startDate: data.startDate,
      endDate: data.endDate,
      reason: data.reason,
      supportingDoc: data.supportingDoc || null
    }, tx);
  });

  // 4. Non-blocking post-commit audit logging & school-wide admin notification
  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: createdLeave.id,
    actionPerformed: 'CREATE_LEAVE_APPLICATION',
    userName: requester?.name || requester?.email || 'Parent',
    userRole: requester?.systemRole || requester?.role || 'PARENT',
    modifiedFields: {
      studentId,
      leaveType: createdLeave.leaveType,
      startDate: createdLeave.startDate,
      endDate: createdLeave.endDate
    }
  });

  try {
    const studentName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || 'Student';
    const message = `New leave request from ${studentName} (${createdLeave.leaveType}: ${createdLeave.startDate} to ${createdLeave.endDate})`;
    await notificationsRepository.createNotification(schoolId, {
      userId: null,
      classId: student.classId || null,
      type: 'leave_request',
      message,
      date: createdLeave.startDate || null
    });

    const teacherUserIds = await classTeacherUserIdsForSection(
      schoolId,
      student.sectionId || null,
      student.classId || null
    );
    await notifyUsers({
      schoolId,
      userIds: teacherUserIds,
      actorUserId: requester?.userId || requester?.id || null,
      type: 'leave',
      classId: student.classId || null,
      date: createdLeave.startDate || null,
      message
    });
  } catch {
    // Non-blocking: notification failure must not break leave submission
  }

  return formatLeave(createdLeave);
}

/**
 * Edits a PENDING student leave application on behalf of an authenticated parent or authorized staff.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {Object} data - Validated leave details
 * @param {Object} [requester=null] - Authenticated user context
 * @returns {Promise<Object>} Updated leave DTO
 */
export async function updateStudentLeave(schoolId, studentId, leaveId, data, requester = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update leave application');
  }

  const student = await leaveRepository.findStudentInTenant(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  const isParent = requester?.systemRole === SYSTEM_ROLES.PARENT || requester?.role === SYSTEM_ROLES.PARENT;
  if (isParent) {
    const userId = requester.userId || requester.id;
    const authorizedStudentIds = await leaveRepository.findAuthorizedStudentIdsForParent(schoolId, userId);
    if (!authorizedStudentIds.includes(studentId)) {
      throw new NotFoundError('Student');
    }
  }

  const existing = await leaveRepository.findLeaveById(schoolId, leaveId);
  if (!existing || existing.applicantId !== studentId) {
    throw new NotFoundError('Leave application');
  }
  if (existing.status !== 'Pending') {
    throw new ConflictError(`Only pending leave requests can be edited (current status: ${existing.status})`);
  }

  // An edit may keep its original start date, but cannot move it into the past
  if (isParent && data.startDate !== String(existing.startDate || '').slice(0, 10)) {
    await assertNotPastStartDate(schoolId, data.startDate);
  }

  const updated = await withLeaveTransaction(async (tx) => {
    await assertNoOverlappingLeave(schoolId, studentId, data.startDate, data.endDate, leaveId, tx);

    return leaveRepository.updateStudentLeave(schoolId, studentId, leaveId, {
      leaveType: data.leaveType,
      startDate: data.startDate,
      endDate: data.endDate,
      reason: data.reason,
      supportingDoc: data.supportingDoc
    }, existing, tx);
  });
  if (!updated) {
    throw new ConflictError('This leave request has already been reviewed and can no longer be edited');
  }

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: 'UPDATE_STUDENT_LEAVE',
    userName: requester?.name || requester?.email || 'Parent',
    userRole: requester?.systemRole || requester?.role || 'PARENT',
    modifiedFields: {
      studentId,
      leaveType: updated.leaveType,
      startDate: updated.startDate,
      endDate: updated.endDate
    }
  });

  return formatLeave(updated);
}

/**
 * Retrieves the count of pending leave applications within a tenant.
 * Administrators receive the school-wide pending count; teachers receive only
 * the pending student leaves for their own headed sections/classes.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<{ count: number }>}
 */
export async function getPendingLeavesCount(schoolId, actor = null, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve pending leave count');
  }

  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  const isAdmin =
    !actor ||
    hasAdminPanelScope(actor) ||
    [
      SYSTEM_ROLES.SUPER_ADMIN,
      SYSTEM_ROLES.SCHOOL_ADMIN,
      SYSTEM_ROLES.ADMIN,
      'SUPER_ADMIN',
      'SCHOOL_ADMIN',
      'TENANT_ADMIN',
      'ADMIN',
      'PRINCIPAL'
    ].includes(role);

  if (isAdmin) {
    const yearWindow = await getYearWindow(schoolId, yearScope);
    const count = await leaveRepository.countPendingStaffLeaves(schoolId, yearWindow);
    return { count };
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = userId ? await leaveRepository.findStaffProfileByUserId(schoolId, userId) : null;
  if (!staffProfile) {
    return { count: 0 };
  }
  const scope = await leaveRepository.findClassTeacherScope(schoolId, staffProfile);
  const count = await leaveRepository.countPendingLeavesForClassStudents(schoolId, scope);
  return { count };
}

/**
 * Lists all leave applications across a tenant for administrative review.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [query={}] - Query filters (page, limit, status, applicantRole, search, order)
 * @param {Object} [_actor=null] - Authenticated user context
 * @returns {Promise<{ leaves: Array, pagination: Object }>}
 */
export async function listTenantLeaves(schoolId, query = {}, _actor = null, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list leaves');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));

  const yearWindow = await getYearWindow(schoolId, yearScope);

  const options = {
    page,
    limit,
    status: query.status,
    applicantRole: query.applicantRole,
    search: query.search,
    order: query.order || 'desc',
    yearWindow
  };

  const { leaves, total } = await leaveRepository.findTenantLeaves(schoolId, options);
  const [applicantMap, actorNameMap] = await Promise.all([
    leaveRepository.resolveApplicantMap(schoolId, leaves),
    safeResolveActorNameMap(schoolId, leaves)
  ]);

  let formatted = leaves.map(l => formatTenantLeave(l, applicantMap, actorNameMap));

  if (options.applicantRole && options.applicantRole !== 'all') {
    formatted = formatted.filter(l => l.applicantRole === options.applicantRole);
  }

  const totalPages = Math.ceil(total / limit) || 1;

  return {
    leaves: formatted,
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
 * Retrieves a single leave application by ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {Object} [_actor=null]
 * @returns {Promise<Object>}
 */
export async function getLeaveById(schoolId, leaveId, _actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve leave application');
  }

  const leave = await leaveRepository.findLeaveById(schoolId, leaveId);
  if (!leave) {
    throw new NotFoundError('Leave application');
  }

  const [applicantMap, actorNameMap] = await Promise.all([
    leaveRepository.resolveApplicantMap(schoolId, [leave]),
    safeResolveActorNameMap(schoolId, [leave])
  ]);
  return formatTenantLeave(leave, applicantMap, actorNameMap);
}

/**
 * Executes a callback inside a Prisma transaction when available, otherwise using the root prisma client.
 */
async function withLeaveTransaction(callback) {
  if (typeof prisma?.$transaction === 'function') {
    return prisma.$transaction(async (tx) => callback(tx), { maxWait: 10000, timeout: 30000 });
  }
  return callback(prisma);
}

async function assertNoOverlappingLeave(schoolId, studentId, startDate, endDate, excludeLeaveId, tx) {
  const clash = await leaveRepository.findOverlappingStudentLeave(
    schoolId, studentId, startDate, endDate, excludeLeaveId, tx
  );
  if (clash) {
    throw new ConflictError(
      `A ${clash.status.toLowerCase()} leave request already exists from ${String(clash.startDate).slice(0, 10)} to ${String(clash.endDate).slice(0, 10)}`
    );
  }
}

// Fallback timezone when School.timezone is unavailable; matches Schema default on School.timezone
export const DEFAULT_SCHOOL_TIMEZONE = 'Asia/Kolkata';

/**
 * Formats the current calendar date as YYYY-MM-DD in the school's local IANA timezone.
 */
export function getTodayInTimezone(timeZone = DEFAULT_SCHOOL_TIMEZONE, now = new Date()) {
  const tz = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : DEFAULT_SCHOOL_TIMEZONE;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: DEFAULT_SCHOOL_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now);
  }
}

/**
 * Updates the status of a pending leave application ('Approved' | 'Rejected') with concurrency conflict safety,
 * or cancels an 'Approved' leave when newStatus is 'Cancelled'.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {string} newStatus - 'Approved' | 'Rejected' | 'Cancelled'
 * @param {Object} actor - Authenticated reviewer context
 * @param {Object} [options={}] - Optional { cancelReason }
 * @returns {Promise<Object>} Updated leave DTO
 */
export async function updateLeaveStatus(schoolId, leaveId, newStatus, actor, options = {}) {
  if (newStatus === 'Cancelled') {
    return cancelLeave(schoolId, leaveId, actor, options.cancelReason || options.remarks || null);
  }

  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update leave status');
  }

  const rawRemarks = options?.remarks;
  const trimmedRemarks = typeof rawRemarks === 'string' && rawRemarks.trim() ? rawRemarks.trim() : null;
  if (rawRemarks !== undefined && rawRemarks !== null) {
    const t = typeof rawRemarks === 'string' ? rawRemarks.trim() : '';
    if (newStatus === 'Rejected' && (t.length < 5 || t.length > 500)) {
      throw new ValidationError('Rejection reason must be between 5 and 500 characters');
    }
    if (t.length > 500) {
      throw new ValidationError('Remarks cannot exceed 500 characters');
    }
  }

  const reviewerId = actor?.id || actor?.userId;
  const reviewedByName = resolveActorDisplayName(actor);

  const updateCount = await leaveRepository.updateLeaveStatus(schoolId, leaveId, newStatus, reviewerId, {
    reviewRemarks: trimmedRemarks,
    reviewedByName,
    reviewedAt: new Date().toISOString()
  });
  if (updateCount === 0) {
    const existing = await leaveRepository.findLeaveById(schoolId, leaveId);
    if (!existing) {
      throw new NotFoundError('Leave application');
    }
    throw new ConflictError(`Leave request has already been reviewed (current status: ${existing.status})`);
  }

  const updatedLeave = await leaveRepository.findLeaveById(schoolId, leaveId);
  const [applicantMap, actorNameMap] = await Promise.all([
    leaveRepository.resolveApplicantMap(schoolId, [updatedLeave]),
    safeResolveActorNameMap(schoolId, [updatedLeave])
  ]);
  if (reviewerId && reviewedByName && !actorNameMap.has(reviewerId)) {
    actorNameMap.set(reviewerId, reviewedByName);
  }

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: newStatus === 'Approved' ? 'APPROVE_LEAVE' : 'REJECT_LEAVE',
    userName: actor?.name || actor?.email || 'Admin',
    userRole: actor?.systemRole || actor?.role || 'ADMIN',
    modifiedFields: {
      status: newStatus,
      reviewedBy: reviewerId,
      ...(trimmedRemarks ? { remarks: trimmedRemarks } : {})
    }
  });

  const formatted = formatTenantLeave(updatedLeave, applicantMap, actorNameMap);
  try {
    const remainingPending = await leaveRepository.countPendingLeaves?.(schoolId);
    if (remainingPending !== undefined) {
      await notificationsRepository.syncSchoolPendingNotifications?.(schoolId, 'leave_request', remainingPending);
    }
  } catch {
    // Non-blocking: notification sync failure must not fail status update
  }
  const reasonSuffix = newStatus === 'Rejected' && trimmedRemarks
    ? `. Reason: ${truncateReason(trimmedRemarks)}`
    : '';

  if (String(formatted?.applicantRole || '').toLowerCase() === 'student') {
    try {
      const parentUserIds = await parentUserIdsForStudent(schoolId, updatedLeave.applicantId);
      await notifyUsers({
        schoolId,
        userIds: parentUserIds,
        actorUserId: reviewerId,
        type: 'leave',
        date: updatedLeave.startDate || null,
        message: `Leave request for ${formatted.applicantName} (${updatedLeave.startDate} to ${updatedLeave.endDate}) was ${newStatus.toLowerCase()}${reasonSuffix}`
      });
    } catch {
      // Non-blocking: notification failure must never fail status update
    }
  } else {
    try {
      const applicantInfo = applicantMap.get(updatedLeave.applicantId);
      let staffUserId = applicantInfo?.userId || null;
      if (!staffUserId && prisma.staffProfile?.findFirst) {
        const sp = await prisma.staffProfile.findFirst({
          where: { schoolId, id: updatedLeave.applicantId },
          select: { userId: true }
        });
        staffUserId = sp?.userId || null;
      }
      if (staffUserId) {
        await notifyUsers({
          schoolId,
          userIds: [staffUserId],
          actorUserId: reviewerId,
          type: 'leave',
          date: updatedLeave.startDate || null,
          message: `Your leave request (${updatedLeave.startDate} to ${updatedLeave.endDate}) was ${newStatus.toLowerCase()}${reasonSuffix}`
        });
      }
    } catch {
      // Non-blocking: notification failure must never fail status update
    }

    if (newStatus === 'Approved') {
      try {
        const hasSubTable = typeof leaveRepository.hasSubstitutionAssignmentsTable === 'function'
          ? await leaveRepository.hasSubstitutionAssignmentsTable()
          : false;
        if (hasSubTable && prisma.substitutionAssignment?.findMany) {
          const overlappingSubs = await prisma.substitutionAssignment.findMany({
            where: {
              schoolId,
              substituteTeacherId: updatedLeave.applicantId,
              status: { in: ['ASSIGNED', 'PUBLISHED'] },
              date: {
                gte: updatedLeave.startDate,
                lte: updatedLeave.endDate
              }
            },
            select: {
              id: true,
              date: true,
              periodNumber: true,
              status: true
            }
          });
          if (overlappingSubs.length > 0) {
            const adminUserIds = await adminUserIdsForSchool(schoolId);
            if (adminUserIds.length > 0) {
              await notifyUsers({
                schoolId,
                userIds: adminUserIds,
                actorUserId: reviewerId,
                type: 'substitution',
                date: updatedLeave.startDate || null,
                message: `${formatted.applicantName} has ${overlappingSubs.length} active substitution assignment(s) overlapping approved leave (${updatedLeave.startDate} to ${updatedLeave.endDate})`
              });
            }
          }
        }
      } catch {
        // Non-blocking: admin substitution conflict alert must never fail leave approval
      }
    }
  }

  return formatted;
}

/**
 * Shared atomic cancellation helper used by both cancelLeave (Admin) and cancelStaffLeave (Staff).
 * Checks substitution_assignments table existence OUTSIDE the transaction so Postgres never hits an
 * aborted-transaction rollback on P2021, propagates any real DB error inside the transaction,
 * and re-reads post-commit to confirm status === 'Cancelled'.
 */
async function notifyCancelledPublishedSubstitutions({
  schoolId,
  cancelledSubRows = [],
  actorId = null,
  absentTeacherName = 'Staff member',
  leaveStartDate = '',
  leaveEndDate = ''
}) {
  const publishedRows = (cancelledSubRows || []).filter(
    (r) => r?.status === 'PUBLISHED' && r?.substituteTeacherId
  );
  if (publishedRows.length === 0) {
    return;
  }

  const bySubstitute = new Map();
  for (const row of publishedRows) {
    if (!bySubstitute.has(row.substituteTeacherId)) {
      bySubstitute.set(row.substituteTeacherId, []);
    }
    bySubstitute.get(row.substituteTeacherId).push(row);
  }

  for (const [subStaffId, rows] of bySubstitute.entries()) {
    try {
      const subUserId = await teacherUserIdForStaffProfile(schoolId, subStaffId);
      if (!subUserId || (actorId && String(subUserId) === String(actorId))) {
        continue;
      }

      const sorted = [...rows].sort(
        (a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.periodNumber) - Number(b.periodNumber)
      );
      const slotList = sorted
        .slice(0, 4)
        .map((r) => `${r.date} P${r.periodNumber}`)
        .join(', ');
      const suffix = sorted.length > 4 ? ` +${sorted.length - 4} more` : '';
      const rangeStr = leaveStartDate && leaveEndDate ? ` (${leaveStartDate} to ${leaveEndDate})` : '';
      const message = sorted.length === 1
        ? `Substitution cancelled (${slotList}) because approved leave for ${absentTeacherName}${rangeStr} was cancelled`
        : `${sorted.length} substitution assignments cancelled (${slotList}${suffix}) because approved leave for ${absentTeacherName}${rangeStr} was cancelled`;

      await notifyUsers({
        schoolId,
        userIds: [subUserId],
        actorUserId: actorId,
        type: 'substitution',
        date: sorted[0]?.date || null,
        message
      });
    } catch {
      // Non-blocking: substitute notification failure must never fail leave cancellation
    }
  }
}

async function executeApprovedLeaveCancellation({
  schoolId,
  leaveId,
  actorId,
  cancelledByName = null,
  applicantId = null,
  cancelReason = null,
  existingCustomData = null,
  defaultSubCancelReason,
  reloadFn
}) {
  if (cancelReason !== undefined && cancelReason !== null) {
    const t = typeof cancelReason === 'string' ? cancelReason.trim() : '';
    if (t.length < 5 || t.length > 500) {
      throw new ValidationError('Cancellation reason must be between 5 and 500 characters');
    }
  }

  const trimmedReason = typeof cancelReason === 'string' && cancelReason.trim() ? cancelReason.trim() : null;
  const hasSubTable = await leaveRepository.hasSubstitutionAssignmentsTable();
  let cancelledSubRows = [];

  await withLeaveTransaction(async (tx) => {
    const updateCount = await leaveRepository.cancelApprovedLeave(
      schoolId,
      leaveId,
      actorId,
      { applicantId, cancelReason: trimmedReason, cancelledByName, existingCustomData },
      tx
    );
    if (!updateCount || updateCount < 1) {
      throw new ConflictError('Leave request status changed concurrently and could not be cancelled');
    }

    if (hasSubTable) {
      const subResult = await leaveRepository.cancelSubstitutionsForLeave(
        schoolId,
        leaveId,
        { cancelReason: trimmedReason || defaultSubCancelReason },
        tx
      );
      cancelledSubRows = Array.isArray(subResult?.affectedRows) ? subResult.affectedRows : [];
    }
  });

  const updatedLeave = await reloadFn();
  if (!updatedLeave || updatedLeave.status !== 'Cancelled') {
    throw new AppError('Failed to persist leave cancellation: leave status remained unchanged', 500);
  }

  return { updatedLeave, trimmedReason, cancelledSubRows };
}

/**
 * Cancels an already-approved leave application (Admin / Principal action).
 * Atomically transitions Approved -> Cancelled and cancels any non-cancelled substitution assignments.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {Object} actor - Authenticated admin/reviewer context
 * @param {string|null} [cancelReason=null] - Optional reason for cancellation
 * @returns {Promise<Object>} Updated leave DTO
 */
export async function cancelLeave(schoolId, leaveId, actor, cancelReason = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to cancel leave application');
  }

  const existing = await leaveRepository.findLeaveById(schoolId, leaveId);
  if (!existing) {
    throw new NotFoundError('Leave application');
  }
  if (existing.status !== 'Approved') {
    throw new ConflictError(`Only approved leave requests can be cancelled (current status: ${existing.status})`);
  }

  const actorId = actor?.id || actor?.userId || null;
  const cancelledByName = resolveActorDisplayName(actor);
  const { updatedLeave, trimmedReason, cancelledSubRows } = await executeApprovedLeaveCancellation({
    schoolId,
    leaveId,
    actorId,
    cancelledByName,
    cancelReason,
    existingCustomData: existing.customData,
    defaultSubCancelReason: 'Approved leave cancelled by admin',
    reloadFn: () => leaveRepository.findLeaveById(schoolId, leaveId)
  });

  const [applicantMap, actorNameMap] = await Promise.all([
    leaveRepository.resolveApplicantMap(schoolId, [updatedLeave]),
    safeResolveActorNameMap(schoolId, [updatedLeave])
  ]);
  if (actorId && cancelledByName && !actorNameMap.has(actorId)) {
    actorNameMap.set(actorId, cancelledByName);
  }

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: 'CANCEL_LEAVE',
    userName: actor?.name || actor?.email || 'Admin',
    userRole: actor?.systemRole || actor?.role || 'ADMIN',
    modifiedFields: {
      previousStatus: existing.status,
      status: 'Cancelled',
      cancelledBy: actorId,
      ...(trimmedReason ? { cancelReason: trimmedReason } : {})
    }
  });

  const formatted = formatTenantLeave(updatedLeave, applicantMap, actorNameMap);
  const cancelSuffix = trimmedReason ? `. Reason: ${truncateReason(trimmedReason)}` : '';
  try {
    if (String(formatted?.applicantRole || '').toLowerCase() === 'student') {
      const parentUserIds = await parentUserIdsForStudent(schoolId, updatedLeave.applicantId);
      await notifyUsers({
        schoolId,
        userIds: parentUserIds,
        actorUserId: actorId,
        type: 'leave',
        date: updatedLeave.startDate || null,
        message: `Approved leave for ${formatted.applicantName} (${updatedLeave.startDate} to ${updatedLeave.endDate}) was cancelled${cancelSuffix}`
      });
    } else {
      const applicantInfo = applicantMap.get(updatedLeave.applicantId);
      let staffUserId = applicantInfo?.userId || null;
      if (!staffUserId && prisma.staffProfile?.findFirst) {
        const sp = await prisma.staffProfile.findFirst({
          where: { schoolId, id: updatedLeave.applicantId },
          select: { userId: true }
        });
        staffUserId = sp?.userId || null;
      }
      if (staffUserId) {
        await notifyUsers({
          schoolId,
          userIds: [staffUserId],
          actorUserId: actorId,
          type: 'leave',
          date: updatedLeave.startDate || null,
          message: `Your approved leave (${updatedLeave.startDate} to ${updatedLeave.endDate}) was cancelled${cancelSuffix}`
        });
      }
    }
  } catch {
    // Non-blocking: notification failure must never fail or roll back an already-committed leave cancellation
  }

  await notifyCancelledPublishedSubstitutions({
    schoolId,
    cancelledSubRows,
    actorId,
    absentTeacherName: formatted.applicantName,
    leaveStartDate: updatedLeave.startDate,
    leaveEndDate: updatedLeave.endDate
  });

  try {
    const remainingPending = await leaveRepository.countPendingLeaves?.(schoolId);
    if (remainingPending !== undefined) {
      await notificationsRepository.syncSchoolPendingNotifications?.(schoolId, 'leave_request', remainingPending);
    }
  } catch {
    // Non-blocking
  }

  return formatted;
}

/**
 * Cancels the authenticated staff member's own APPROVED leave application.
 * Atomically transitions Approved -> Cancelled and cancels any linked substitution assignments.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {Object} actor - Authenticated staff user
 * @param {string|null} [cancelReason=null] - Optional reason for cancellation
 * @returns {Promise<Object>} Updated leave DTO
 */
export async function cancelStaffLeave(schoolId, leaveId, actor, cancelReason = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to cancel staff leave');
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = await leaveRepository.findStaffProfileByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new ForbiddenError('Staff profile not found for this user in current tenant');
  }

  const existing = await leaveRepository.findStaffLeaveById(schoolId, staffProfile.id, leaveId);
  if (!existing) {
    throw new NotFoundError('Leave application');
  }
  if (existing.status !== 'Approved') {
    throw new ConflictError(`Only approved leave requests can be cancelled (current status: ${existing.status})`);
  }

  const schoolTimezone = await leaveRepository.findSchoolTimezone(schoolId);
  const todayStr = getTodayInTimezone(schoolTimezone || DEFAULT_SCHOOL_TIMEZONE);
  const startDateStr = String(existing.startDate || '').slice(0, 10);
  if (!startDateStr || startDateStr <= todayStr) {
    throw new ConflictError(
      'This leave has already started or is today. Please contact the administrator to cancel it.'
    );
  }

  const cancelledByName = staffProfile.name || resolveActorDisplayName(actor);
  const { updatedLeave, trimmedReason, cancelledSubRows } = await executeApprovedLeaveCancellation({
    schoolId,
    leaveId,
    actorId: userId,
    cancelledByName,
    applicantId: staffProfile.id,
    cancelReason,
    existingCustomData: existing.customData,
    defaultSubCancelReason: 'Approved leave cancelled by staff applicant',
    reloadFn: () => leaveRepository.findStaffLeaveById(schoolId, staffProfile.id, leaveId)
  });

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: 'CANCEL_STAFF_LEAVE',
    userName: staffProfile.name || actor?.name || actor?.email || 'Staff',
    userRole: actor?.systemRole || actor?.role || 'TEACHER',
    modifiedFields: {
      staffProfileId: staffProfile.id,
      previousStatus: existing.status,
      status: 'Cancelled',
      ...(trimmedReason ? { cancelReason: trimmedReason } : {})
    }
  });

  try {
    const staffName = staffProfile.name || actor?.name || 'Staff Member';
    const staffCancelSuffix = trimmedReason ? `. Reason: ${truncateReason(trimmedReason)}` : '';
    await notificationsRepository.createNotification(schoolId, {
      userId: null,
      type: 'leave_request',
      message: `${staffName} cancelled their approved leave (${existing.startDate} to ${existing.endDate})${staffCancelSuffix}`,
      date: existing.startDate || null
    });
  } catch {
    // Non-blocking: notification failure must not break staff leave cancellation
  }

  const applicantMap = new Map();
  applicantMap.set(staffProfile.id, {
    userId: staffProfile.userId || userId,
    applicantName: staffProfile.name || 'Staff Member',
    applicantRole: staffProfile.staffType === 'teaching' ? 'teacher' : 'staff'
  });

  const actorNameMap = new Map();
  if (userId && cancelledByName) actorNameMap.set(userId, cancelledByName);

  await notifyCancelledPublishedSubstitutions({
    schoolId,
    cancelledSubRows,
    actorId: userId,
    absentTeacherName: staffProfile.name || 'Staff Member',
    leaveStartDate: updatedLeave.startDate,
    leaveEndDate: updatedLeave.endDate
  });

  return formatTenantLeave(updatedLeave, applicantMap, actorNameMap);
}

/**
 * Deletes a leave application within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ success: boolean, message: string }>}
 */
export async function deleteLeave(schoolId, leaveId, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete leave application');
  }

  const hasSubTable = await leaveRepository.hasSubstitutionAssignmentsTable();

  const existing = await withLeaveTransaction(async (tx) => {
    const leave = await leaveRepository.findLeaveById(schoolId, leaveId, tx);
    if (!leave) {
      throw new NotFoundError('Leave application');
    }
    await assertLeaveDateWritable(schoolId, leave.startDate, tx);

    await assertLeaveDateWritable(schoolId, leave.startDate, tx);

    if (leave.status === 'Approved' && hasSubTable) {
      const activeCount = await leaveRepository.countActiveSubstitutionsForLeave(schoolId, leaveId, tx);
      if (activeCount > 0) {
        throw new ConflictError('Cancel the leave first. Active substitution assignments exist for this leave.');
      }
    }

    await leaveRepository.deleteLeave(schoolId, leaveId, tx);
    return leave;
  });

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: 'DELETE_LEAVE',
    userName: actor?.name || actor?.email || 'Admin',
    userRole: actor?.systemRole || actor?.role || 'ADMIN',
    modifiedFields: {
      deletedLeaveId: leaveId,
      leaveType: existing.leaveType,
      status: existing.status
    }
  });

  try {
    const remainingPending = await leaveRepository.countPendingLeaves?.(schoolId);
    if (remainingPending !== undefined) {
      await notificationsRepository.syncSchoolPendingNotifications?.(schoolId, 'leave_request', remainingPending);
    }
  } catch {
    // Non-blocking
  }

  return { success: true, message: 'Leave application deleted successfully' };
}

/**
 * Lists leave applications for the authenticated staff member.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} actor - Authenticated staff user
 * @param {Object} [query={}] - Query filters
 * @returns {Promise<{ leaves: Array, pagination: Object }>}
 */
export async function getStaffLeaves(schoolId, actor, query = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list staff leaves');
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = await leaveRepository.findStaffProfileByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new ForbiddenError('Staff profile not found for this user in current tenant');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));

  const options = {
    page,
    limit,
    status: query.status,
    order: query.order || 'desc'
  };

  const { leaves, total } = await leaveRepository.findStaffLeaves(schoolId, staffProfile.id, options);
  const actorNameMap = await safeResolveActorNameMap(schoolId, leaves);
  const totalPages = Math.ceil(total / limit) || 1;

  const applicantMap = new Map();
  applicantMap.set(staffProfile.id, {
    applicantName: staffProfile.name || 'Staff Member',
    applicantRole: staffProfile.staffType === 'teaching' ? 'teacher' : 'staff'
  });

  return {
    leaves: leaves.map(l => formatTenantLeave(l, applicantMap, actorNameMap)),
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
 * Submits a new staff leave application for the authenticated staff member.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} actor - Authenticated staff user
 * @param {Object} data - Validated staff leave details
 * @returns {Promise<Object>} Created staff leave DTO
 */
export async function createStaffLeave(schoolId, actor, data) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create staff leave');
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = await leaveRepository.findStaffProfileByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new ForbiddenError('Staff profile not found for this user in current tenant');
  }
  await assertNotPastStartDate(schoolId, data.startDate);
  await assertLeaveDateWritable(schoolId, data.startDate);

  const createdLeave = await leaveRepository.createStaffLeave(schoolId, staffProfile.id, {
    leaveType: data.leaveType,
    startDate: data.startDate,
    endDate: data.endDate,
    reason: data.reason,
    applicantRole: staffProfile.staffType === 'teaching' ? 'teacher' : 'staff',
    applicantName: staffProfile.name || actor.name || 'Staff Member',
    supportingDoc: data.supportingDoc || null
  });

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: createdLeave.id,
    actionPerformed: 'CREATE_STAFF_LEAVE',
    userName: staffProfile.name || actor?.name || actor?.email || 'Staff',
    userRole: actor?.systemRole || actor?.role || 'TEACHER',
    modifiedFields: {
      staffProfileId: staffProfile.id,
      leaveType: createdLeave.leaveType,
      startDate: createdLeave.startDate,
      endDate: createdLeave.endDate
    }
  });

  try {
    const staffName = staffProfile.name || actor?.name || 'Staff Member';
    await notificationsRepository.createNotification(schoolId, {
      userId: null,
      type: 'leave_request',
      message: `New staff leave request from ${staffName} (${createdLeave.leaveType}: ${createdLeave.startDate} to ${createdLeave.endDate})`,
      date: createdLeave.startDate || null
    });
  } catch {
    // Non-blocking: notification failure must not break staff leave submission
  }

  const applicantMap = new Map();
  applicantMap.set(staffProfile.id, {
    applicantName: staffProfile.name || 'Staff Member',
    applicantRole: staffProfile.staffType === 'teaching' ? 'teacher' : 'staff'
  });

  return formatTenantLeave(createdLeave, applicantMap);
}

/**
 * Edits the authenticated staff member's own leave application.
 * Allowed only while the request is still Pending (not yet approved / rejected).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {Object} actor - Authenticated staff user
 * @param {Object} data - Validated leave details
 * @returns {Promise<Object>} Updated leave DTO
 */
export async function updateStaffLeave(schoolId, leaveId, actor, data) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update staff leave');
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = await leaveRepository.findStaffProfileByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new ForbiddenError('Staff profile not found for this user in current tenant');
  }

  const existing = await leaveRepository.findStaffLeaveById(schoolId, staffProfile.id, leaveId);
  if (!existing) {
    throw new NotFoundError('Leave application');
  }
  if (existing.status !== 'Pending') {
    throw new ConflictError(`Only pending leave requests can be edited (current status: ${existing.status})`);
  }
  await assertLeaveDateWritable(schoolId, existing.startDate);
  // An edit may keep its original start date, but cannot move it into the past
  if (data.startDate !== String(existing.startDate || '').slice(0, 10)) {
    await assertNotPastStartDate(schoolId, data.startDate);
  }
  if (data.startDate) await assertLeaveDateWritable(schoolId, data.startDate);

  const updated = await leaveRepository.updateStaffLeave(
    schoolId,
    staffProfile.id,
    leaveId,
    {
      leaveType: data.leaveType,
      startDate: data.startDate,
      endDate: data.endDate,
      reason: data.reason,
      supportingDoc: data.supportingDoc
    },
    existing
  );
  if (!updated) {
    throw new ConflictError('This leave request has already been reviewed and can no longer be edited');
  }

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: 'UPDATE_STAFF_LEAVE',
    userName: staffProfile.name || actor?.name || actor?.email || 'Staff',
    userRole: actor?.systemRole || actor?.role || 'TEACHER',
    modifiedFields: {
      staffProfileId: staffProfile.id,
      leaveType: updated.leaveType,
      startDate: updated.startDate,
      endDate: updated.endDate
    }
  });

  const applicantMap = new Map();
  applicantMap.set(staffProfile.id, {
    applicantName: staffProfile.name || 'Staff Member',
    applicantRole: staffProfile.staffType === 'teaching' ? 'teacher' : 'staff'
  });

  return formatTenantLeave(updated, applicantMap);
}

/**
 * Deletes (withdraws) the authenticated staff member's own leave application.
 * Allowed only while the request is still Pending.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {Object} actor - Authenticated staff user
 * @returns {Promise<{ success: boolean, message: string }>}
 */
export async function deleteStaffLeave(schoolId, leaveId, actor) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete staff leave');
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = await leaveRepository.findStaffProfileByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new ForbiddenError('Staff profile not found for this user in current tenant');
  }

  const existing = await leaveRepository.findStaffLeaveById(schoolId, staffProfile.id, leaveId);
  if (!existing) {
    throw new NotFoundError('Leave application');
  }
  if (existing.status !== 'Pending') {
    throw new ConflictError(`Only pending leave requests can be deleted (current status: ${existing.status})`);
  }
  await assertLeaveDateWritable(schoolId, existing.startDate);

  const count = await leaveRepository.deleteStaffLeave(schoolId, staffProfile.id, leaveId);
  if (count === 0) {
    throw new ConflictError('This leave request has already been reviewed and can no longer be deleted');
  }

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: 'DELETE_STAFF_LEAVE',
    userName: staffProfile.name || actor?.name || actor?.email || 'Staff',
    userRole: actor?.systemRole || actor?.role || 'TEACHER',
    modifiedFields: {
      staffProfileId: staffProfile.id,
      deletedLeaveId: leaveId,
      leaveType: existing.leaveType
    }
  });

  return { success: true, message: 'Leave request deleted successfully' };
}

/**
 * Lists student leave applications for the class/section the authenticated teacher is class teacher of.
 * Read-only view: scoped strictly to students of the teacher's own assigned section (or class).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} actor - Authenticated teacher user
 * @param {Object} [query={}] - Query filters (page, limit, status, order)
 * @returns {Promise<{ leaves: Array, pagination: Object, classes: Array }>}
 */
export async function getClassStudentLeaves(schoolId, actor, query = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list class student leaves');
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = await leaveRepository.findStaffProfileByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new ForbiddenError('Staff profile not found for this user in current tenant');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));

  const scope = await leaveRepository.findClassTeacherScope(schoolId, staffProfile);
  if (scope.classIds.length === 0 && scope.sectionIds.length === 0) {
    return {
      leaves: [],
      classes: [],
      pagination: { page, limit, total: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false }
    };
  }

  const { leaves, total, students } = await leaveRepository.findLeavesForClassStudents(
    schoolId,
    scope,
    { page, limit, status: query.status, order: query.order || 'desc' }
  );
  const actorNameMap = await safeResolveActorNameMap(schoolId, leaves);

  const studentMap = new Map(students.map(s => [s.id, s]));
  const applicantMap = new Map();
  students.forEach(s => {
    applicantMap.set(s.id, {
      applicantName: [s.firstName, s.lastName].filter(Boolean).join(' ') || 'Student',
      applicantRole: 'student'
    });
  });

  const totalPages = Math.ceil(total / limit) || 1;

  return {
    leaves: leaves.map(l => {
      const student = studentMap.get(l.applicantId);
      return {
        ...formatTenantLeave(l, applicantMap, actorNameMap),
        admissionNumber: student?.admissionNumber || null,
        classId: student?.classId || null,
        sectionId: student?.sectionId || null,
        className: student?.class?.name || null,
        sectionName: student?.section?.name || null
      };
    }),
    classes: scope.labels,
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
 * Lets a class teacher approve/reject a pending leave of a student in their own section/class.
 * Uses the same atomic "Pending -> Approved/Rejected" update as the admin flow, so whoever acts
 * first (teacher or admin) decides, and the shared record shows the result to everyone
 * (admin, teacher, parent/student). A later attempt by the other party gets a conflict error.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} leaveId - LeaveApplication UUID
 * @param {string} newStatus - 'Approved' | 'Rejected'
 * @param {Object} actor - Authenticated teacher user
 * @returns {Promise<Object>} Updated leave DTO
 */
export async function updateClassStudentLeaveStatus(schoolId, leaveId, newStatus, actor, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update leave status');
  }

  if (newStatus === 'Cancelled') {
    throw new ValidationError('Class teachers can only approve or reject pending student leaves');
  }

  const rawRemarks = options?.remarks;
  const trimmedRemarks = typeof rawRemarks === 'string' && rawRemarks.trim() ? rawRemarks.trim() : null;
  if (newStatus === 'Rejected') {
    if (!trimmedRemarks || trimmedRemarks.length < 5 || trimmedRemarks.length > 500) {
      throw new ValidationError('Rejection reason must be between 5 and 500 characters');
    }
  } else if (trimmedRemarks && trimmedRemarks.length > 500) {
    throw new ValidationError('Remarks cannot exceed 500 characters');
  }

  const userId = actor?.id || actor?.userId;
  const staffProfile = await leaveRepository.findStaffProfileByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new ForbiddenError('Staff profile not found for this user in current tenant');
  }

  const leave = await leaveRepository.findLeaveById(schoolId, leaveId);
  if (!leave) {
    throw new NotFoundError('Leave application');
  }

  // Only leaves of students in this teacher's own section/class can be reviewed
  const scope = await leaveRepository.findClassTeacherScope(schoolId, staffProfile);
  const inScope = await leaveRepository.isStudentInTeacherScope(schoolId, leave.applicantId, scope);
  if (!inScope) {
    throw new NotFoundError('Leave application');
  }

  const reviewedByName = staffProfile.name || resolveActorDisplayName(actor);
  const updateCount = await leaveRepository.updateLeaveStatus(schoolId, leaveId, newStatus, userId, {
    existingCustomData: leave.customData,
    reviewRemarks: trimmedRemarks,
    reviewedByName,
    reviewedAt: new Date().toISOString()
  });
  if (updateCount === 0) {
    const existing = await leaveRepository.findLeaveById(schoolId, leaveId);
    throw new ConflictError(
      `Leave request has already been reviewed (current status: ${existing?.status})`
    );
  }

  const updatedLeave = await leaveRepository.findLeaveById(schoolId, leaveId);
  const [applicantMap, actorNameMap] = await Promise.all([
    leaveRepository.resolveApplicantMap(schoolId, [updatedLeave]),
    safeResolveActorNameMap(schoolId, [updatedLeave])
  ]);
  if (userId && reviewedByName && !actorNameMap.has(userId)) {
    actorNameMap.set(userId, reviewedByName);
  }

  createAuditLog({
    schoolId,
    entityType: 'LeaveApplication',
    entityId: leaveId,
    actionPerformed: newStatus === 'Approved' ? 'APPROVE_LEAVE' : 'REJECT_LEAVE',
    userName: staffProfile.name || actor?.name || actor?.email || 'Teacher',
    userRole: actor?.systemRole || actor?.role || 'TEACHER',
    modifiedFields: {
      status: newStatus,
      reviewedBy: userId,
      reviewedByRole: 'TEACHER',
      ...(trimmedRemarks ? { remarks: trimmedRemarks } : {})
    }
  });

  const formatted = formatTenantLeave(updatedLeave, applicantMap, actorNameMap);
  try {
    const remainingPending = await leaveRepository.countPendingLeaves?.(schoolId);
    if (remainingPending !== undefined) {
      await notificationsRepository.syncSchoolPendingNotifications?.(schoolId, 'leave_request', remainingPending);
    }
  } catch {
    // Non-blocking: notification sync failure must not fail status update
  }
  const reasonSuffix = newStatus === 'Rejected' && trimmedRemarks
    ? `. Reason: ${truncateReason(trimmedRemarks)}`
    : '';
  if (String(formatted?.applicantRole || '').toLowerCase() === 'student') {
    try {
      const parentUserIds = await parentUserIdsForStudent(schoolId, updatedLeave.applicantId);
      await notifyUsers({
        schoolId,
        userIds: parentUserIds,
        actorUserId: userId,
        type: 'leave',
        date: updatedLeave.startDate || null,
        message: `Leave request for ${formatted.applicantName} (${updatedLeave.startDate} to ${updatedLeave.endDate}) was ${newStatus.toLowerCase()}${reasonSuffix}`
      });
    } catch {
      // Non-blocking: notification failure must never fail status update
    }
  }

  return formatted;
}

// ============================================================
// LEAVE APPROVAL RULES SERVICE METHODS
// ============================================================

/**
 * Formats a raw LeaveApprovalRule database record into a clean DTO.
 *
 * @param {Object} rule - Raw Prisma LeaveApprovalRule record
 * @returns {Object|null}
 */
export function formatLeaveApprovalRule(rule) {
  if (!rule) return null;

  return {
    id: rule.id,
    schoolId: rule.schoolId,
    roleId: rule.roleId,
    minDays: rule.minDays,
    maxDays: rule.maxDays,
    order: rule.order,
    role: rule.role
      ? {
        id: rule.role.id,
        name: rule.role.name,
        slug: rule.role.slug
      }
      : null,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt
  };
}

/**
 * Lists all leave approval rules for the active tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @returns {Promise<Array>}
 */
export async function listLeaveApprovalRules(schoolId) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list leave approval rules');
  }

  const rules = await leaveRepository.findLeaveApprovalRules(schoolId);
  return rules.map(formatLeaveApprovalRule);
}

/**
 * Creates a new leave approval rule within the tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Validated rule payload { minDays, maxDays, roleId, order }
 * @param {Object} [actor=null] - Requesting user context
 * @returns {Promise<Object>}
 */
export async function createLeaveApprovalRule(schoolId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create leave approval rule');
  }

  // Verify role exists in the active tenant
  const role = await leaveRepository.findSchoolRoleInTenant(schoolId, data.roleId);
  if (!role) {
    throw new NotFoundError('Role not found for active school');
  }

  const rule = await leaveRepository.createLeaveApprovalRule(schoolId, data);

  // Non-blocking Audit Logging
  createAuditLog({
    schoolId,
    entityType: 'LeaveApprovalRule',
    entityId: rule.id,
    actionPerformed: 'CREATE_LEAVE_APPROVAL_RULE',
    userName: actor?.name || actor?.email || 'Admin User',
    userRole: actor?.systemRole || actor?.role || 'SCHOOL_ADMIN',
    modifiedFields: {
      ruleId: rule.id,
      roleId: data.roleId,
      roleName: role.name,
      minDays: data.minDays,
      maxDays: data.maxDays ?? null,
      order: data.order ?? 1
    }
  });

  return formatLeaveApprovalRule(rule);
}

/**
 * Updates an existing leave approval rule.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} ruleId - Rule UUID
 * @param {Object} data - Update payload
 * @param {Object} [actor=null] - Requesting user context
 * @returns {Promise<Object>}
 */
export async function updateLeaveApprovalRule(schoolId, ruleId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update leave approval rule');
  }

  const existing = await leaveRepository.findLeaveApprovalRuleById(schoolId, ruleId);
  if (!existing) {
    throw new NotFoundError('Leave approval rule');
  }

  // If roleId is being changed, verify the new role belongs to the active tenant
  if (data.roleId && data.roleId !== existing.roleId) {
    const role = await leaveRepository.findSchoolRoleInTenant(schoolId, data.roleId);
    if (!role) {
      throw new NotFoundError('Role not found for active school');
    }
  }

  // Cross-field min/max validation for partial updates
  const effectiveMin = data.minDays !== undefined ? data.minDays : existing.minDays;
  const effectiveMax = data.maxDays !== undefined ? data.maxDays : existing.maxDays;

  if (effectiveMax !== null && effectiveMax !== undefined && effectiveMax < effectiveMin) {
    throw new ValidationError('maxDays cannot be less than minDays');
  }

  const updated = await leaveRepository.updateLeaveApprovalRule(schoolId, ruleId, data);

  // Non-blocking Audit Logging
  createAuditLog({
    schoolId,
    entityType: 'LeaveApprovalRule',
    entityId: ruleId,
    actionPerformed: 'UPDATE_LEAVE_APPROVAL_RULE',
    userName: actor?.name || actor?.email || 'Admin User',
    userRole: actor?.systemRole || actor?.role || 'SCHOOL_ADMIN',
    modifiedFields: {
      ruleId,
      previous: {
        roleId: existing.roleId,
        minDays: existing.minDays,
        maxDays: existing.maxDays,
        order: existing.order
      },
      updated: {
        roleId: updated.roleId,
        minDays: updated.minDays,
        maxDays: updated.maxDays,
        order: updated.order
      }
    }
  });

  return formatLeaveApprovalRule(updated);
}

/**
 * Deletes an existing leave approval rule.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} ruleId - Rule UUID
 * @param {Object} [actor=null] - Requesting user context
 * @returns {Promise<{ success: boolean, message: string }>}
 */
export async function deleteLeaveApprovalRule(schoolId, ruleId, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete leave approval rule');
  }

  const existing = await leaveRepository.findLeaveApprovalRuleById(schoolId, ruleId);
  if (!existing) {
    throw new NotFoundError('Leave approval rule');
  }

  await leaveRepository.deleteLeaveApprovalRule(schoolId, ruleId);

  // Non-blocking Audit Logging
  createAuditLog({
    schoolId,
    entityType: 'LeaveApprovalRule',
    entityId: ruleId,
    actionPerformed: 'DELETE_LEAVE_APPROVAL_RULE',
    userName: actor?.name || actor?.email || 'Admin User',
    userRole: actor?.systemRole || actor?.role || 'SCHOOL_ADMIN',
    modifiedFields: {
      ruleId,
      deletedRule: {
        roleId: existing.roleId,
        minDays: existing.minDays,
        maxDays: existing.maxDays,
        order: existing.order
      }
    }
  });

  return { success: true, message: 'Leave approval rule deleted successfully' };
}

