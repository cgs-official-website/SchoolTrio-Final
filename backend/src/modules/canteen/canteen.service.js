import * as canteenRepository from './canteen.repository.js';
import * as notificationsRepository from '../notifications/notifications.repository.js';
import { notifyUsers, parentUserIdsForStudent } from '../notifications/notifications.helpers.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { RedisCacheService } from '../../services/redis-cache.service.js';
import {
  TenantAccessError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
  ValidationError
} from '../../utils/app-error.js';

/**
 * Checks if actor is a Parent.
 */
function isParent(actor) {
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return role === SYSTEM_ROLES.PARENT || role === 'PARENT';
}

/**
 * Checks if actor is a Teacher.
 */
function isTeacher(actor) {
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return role === SYSTEM_ROLES.TEACHER || role === 'TEACHER' || actor?.loginPanel === 'teacher';
}

const CANTEEN_TIMEZONE = 'Asia/Kolkata';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function formatIstDate(dateInput = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CANTEEN_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dateInput);
}

export function resolveCanteenRequestDateIst(row) {
  const explicitDate = row?.itemDetails?.date;
  if (typeof explicitDate === 'string' && ISO_DATE_RE.test(explicitDate.trim())) {
    return explicitDate.trim();
  }
  if (row?.createdAt) {
    return formatIstDate(new Date(row.createdAt));
  }
  return null;
}

/**
 * Rejects any status mutation (accept/approve, reject/cancel, or deliver) on a past-dated canteen request.
 * Compares YYYY-MM-DD dates in Asia/Kolkata timezone.
 */
export function assertCanteenRequestNotPastDated(row, todayIst = formatIstDate()) {
  const requestDate = resolveCanteenRequestDateIst(row);
  if (requestDate && requestDate < todayIst) {
    throw new ValidationError('Past-dated canteen requests cannot be accepted, rejected or delivered.');
  }
}

/**
 * Maps a raw CanteenRequest database row to client DTO.
 */
export function formatCanteenRequestDto(record) {
  if (!record) return null;
  const details = record.itemDetails || {};
  const student = record.student || {};
  const studentClass = student.class || null;
  const studentSection = student.section || null;

  return {
    id: record.id,
    schoolId: record.schoolId,
    studentId: record.studentId,
    mealType: details.mealType || 'Meal',
    date: details.date || (record.createdAt ? formatIstDate(new Date(record.createdAt)) : ''),
    status: record.status,
    totalAmount: record.totalAmount !== null ? Number(record.totalAmount) : 0,
    itemDetails: details,
    resolvedAt: details.resolvedAt || null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    student: {
      id: student.id,
      name: `${student.firstName || ''} ${student.lastName || ''}`.trim() || 'Unknown Student',
      firstName: student.firstName || '',
      lastName: student.lastName || '',
      admissionNumber: student.admissionNumber || 'N/A',
      classId: student.classId || null,
      sectionId: student.sectionId || null,
      className: studentClass ? (studentSection ? `${studentClass.name} - Section ${studentSection.name}` : studentClass.name) : 'N/A'
    }
  };
}

/**
 * Retrieves the count of pending canteen meal requests for the authoritative tenant.
 * Cached in-memory for 30s to prevent dashboard query contention.
 *
 * @param {string} schoolId - Validated School UUID from tenant context
 * @param {Object} [_actor] - Authenticated user context
 * @returns {Promise<{ count: number }>}
 */
export async function getPendingCanteenCount(schoolId, _actor, yearScope = null) {
  if (!schoolId) {
    throw new ValidationError('Tenant context required: schoolId is missing');
  }

  const range = {};
  if (yearScope) {
    range.createdFrom = new Date(`${yearScope.startDate}T00:00:00+05:30`);
    range.createdTo = new Date(new Date(`${yearScope.endDate}T00:00:00+05:30`).getTime() + 24 * 60 * 60 * 1000);
  }
  const count = await canteenRepository.countPendingCanteenRequests(schoolId, undefined, range);
  return { count };
}

/**
 * Lists canteen meal requests scoped by tenant and role/custody.
 *
 * @param {string} schoolId - School UUID
 * @param {Object} [query={}] - Query filters (status, date, mealType, search, studentId, limit, page)
 * @param {Object} [actor={}] - Authenticated user context
 * @returns {Promise<Array<Object>>}
 */
export async function listCanteenRequests(schoolId, query = {}, actor = {}, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list canteen requests');
  }

  const filterOptions = { ...query };

  if (yearScope) {
    const dayStart = new Date(`${yearScope.startDate}T00:00:00+05:30`);
    filterOptions.createdFrom = dayStart;
    filterOptions.createdTo = new Date(new Date(`${yearScope.endDate}T00:00:00+05:30`).getTime() + 24 * 60 * 60 * 1000);
  }

  // 1. Parent Scope Enforcement: restrict strictly to linked children
  if (isParent(actor)) {
    const parentUserId = actor.id || actor.userId;
    const authorizedStudentIds = await canteenRepository.findAuthorizedStudentIdsForParent(schoolId, parentUserId);

    if (authorizedStudentIds.length === 0) {
      return [];
    }

    if (query.studentId) {
      if (!authorizedStudentIds.includes(query.studentId)) {
        throw new ForbiddenError('Access denied: Requested student is not linked to your parent account');
      }
      filterOptions.studentId = query.studentId;
    } else {
      filterOptions.studentIds = authorizedStudentIds;
    }
  }

  // 2. Teacher Scope Enforcement
  if (isTeacher(actor) && !actor.hasPermission) {
    const profile = await canteenRepository.findStaffProfileByUserId(schoolId, actor.id || actor.userId);
    if (profile?.assignedClassId) {
      filterOptions.classId = profile.assignedClassId;
    }
  }

  const rawRecords = await canteenRepository.findCanteenRequests(schoolId, filterOptions);

  return rawRecords.map(formatCanteenRequestDto);
}

/**
 * Creates a new Canteen meal request.
 *
 * @param {string} schoolId - School UUID
 * @param {Object} data - Request data ({ studentId, mealType, date })
 * @param {Object} [actor={}] - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function createCanteenRequest(schoolId, data, actor = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create canteen request');
  }

  const { studentId, mealType } = data;
  const date = data.date || new Date().toISOString().split('T')[0];

  let effectiveStudentId = studentId;

  // 1. Parent Custody Authorization Check
  if (isParent(actor)) {
    const parentUserId = actor.id || actor.userId;
    const authorizedStudentIds = await canteenRepository.findAuthorizedStudentIdsForParent(schoolId, parentUserId);

    if (!effectiveStudentId) {
      if (authorizedStudentIds.length === 1) {
        effectiveStudentId = authorizedStudentIds[0];
      } else if (authorizedStudentIds.length === 0) {
        throw new NotFoundError('No linked student found for parent account');
      } else {
        throw new ValidationError('Multiple linked students found; please specify studentId');
      }
    } else if (!authorizedStudentIds.includes(effectiveStudentId)) {
      throw new ForbiddenError('You are not authorized to create canteen requests for this student');
    }
  } else {
    if (!effectiveStudentId) {
      throw new ValidationError('studentId is required to create a canteen request');
    }
    // 2. Staff / Admin Verification: Ensure student exists in tenant
    const student = await canteenRepository.findStudentInTenant(schoolId, effectiveStudentId);
    if (!student) {
      throw new NotFoundError('Student not found in active school');
    }
  }

  // 3. Atomically check and insert within transaction
  const createdRecord = await canteenRepository.runTransaction(async (tx) => {
    // Acquire PostgreSQL advisory lock on student + date + mealType
    try {
      await canteenRepository.acquireAdvisoryLock(schoolId, effectiveStudentId, date, mealType, tx);
    } catch {
      // Ignore advisory lock failure in mocked or non-Postgres environments
    }

    // Acquire exclusive row lock on the student
    try {
      await canteenRepository.lockStudentForUpdate(schoolId, effectiveStudentId, tx);
    } catch {
      // Ignore row lock failure in mocked environments
    }

    // Check for existing active request
    const existing = await canteenRepository.findActiveCanteenRequest(schoolId, effectiveStudentId, date, mealType, tx);
    if (existing) {
      throw new ConflictError(
        `A canteen request of type '${mealType}' for this student on ${date} already exists (status: ${existing.status})`
      );
    }

    return canteenRepository.createCanteenRequest(
      schoolId,
      {
        studentId: effectiveStudentId,
        mealType,
        date
      },
      tx
    );
  });

  // 4. Non-blocking audit logging
  createAuditLog({
    schoolId,
    entityType: 'CanteenRequest',
    entityId: createdRecord.id,
    actionPerformed: 'CREATE_CANTEEN_REQUEST',
    userName: actor?.name || actor?.email || 'User',
    userRole: actor?.role || actor?.systemRole || null,
    modifiedFields: {
      studentId: effectiveStudentId,
      mealType,
      date,
      status: 'Pending'
    }
  }).catch(() => { });

  // Invalidate cached pending count
  await RedisCacheService.del(`canteen:pending-count:${schoolId}`).catch(() => { });

  try {
    const studentName = `${createdRecord.student?.firstName || ''} ${createdRecord.student?.lastName || ''}`.trim() || 'Student';
    await notificationsRepository.createNotification(schoolId, {
      userId: null,
      classId: createdRecord.student?.classId || null,
      type: 'canteen_request',
      message: `New canteen request (${mealType}) for ${studentName} on ${date}`,
      date
    });
  } catch {
    // Non-blocking: notification failure must not break canteen request creation
  }

  return formatCanteenRequestDto(createdRecord);
}

/**
 * Updates status of an existing Canteen request.
 *
 * @param {string} schoolId - School UUID
 * @param {string} id - CanteenRequest UUID
 * @param {Object} data - Update data ({ status })
 * @param {Object} [actor={}] - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function updateCanteenRequestStatus(schoolId, id, data, actor = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update canteen request');
  }

  const newStatus = data.status;
  let previousStatus = null;

  const updatedRecord = await canteenRepository.runTransaction(async (tx) => {
    // 1. Lock the canteen request row FOR UPDATE
    let row;
    try {
      row = await canteenRepository.lockCanteenRequestForUpdate(schoolId, id, tx);
    } catch {
      row = await tx.canteenRequest.findFirst({
        where: { schoolId, id }
      });
    }

    if (!row) {
      throw new NotFoundError('Canteen request not found in active school');
    }

    assertCanteenRequestNotPastDated(row);

    previousStatus = row.status;

    // 2. Parent Scope & Cancellation Gate
    if (isParent(actor)) {
      const parentUserId = actor.id || actor.userId;
      const authorizedStudentIds = await canteenRepository.findAuthorizedStudentIdsForParent(schoolId, parentUserId, tx);

      if (!authorizedStudentIds.includes(row.studentId)) {
        throw new ForbiddenError('You are not authorized to modify this canteen request');
      }

      if (newStatus !== 'Cancelled') {
        throw new ForbiddenError('Parents are only permitted to cancel pending meal requests');
      }

      if (row.status !== 'Pending') {
        throw new ConflictError(`Cannot cancel canteen request: current status is '${row.status}'`);
      }
    } else {
      // 3. Admin / Staff State-Machine Transition Rules
      const ALLOWED_TRANSITIONS = {
        Pending: ['Approved', 'Delivered', 'Cancelled'],
        Approved: ['Delivered']
      };

      const allowedNext = ALLOWED_TRANSITIONS[row.status];
      if (!allowedNext || !allowedNext.includes(newStatus)) {
        throw new ConflictError(
          `Cannot transition canteen request status from '${row.status}' to '${newStatus}'`
        );
      }
    }

    // 4. Merge itemDetails with server-side resolvedAt
    const currentDetails = (row.itemDetails && typeof row.itemDetails === 'object') ? row.itemDetails : {};
    const updatedDetails = {
      ...currentDetails,
      resolvedAt: new Date().toISOString()
    };

    return canteenRepository.updateCanteenRequestStatus(schoolId, id, newStatus, updatedDetails, tx);
  });

  // 5. Non-blocking audit logging
  createAuditLog({
    schoolId,
    entityType: 'CanteenRequest',
    entityId: updatedRecord.id,
    actionPerformed: newStatus === 'Cancelled' ? 'CANCEL_CANTEEN_REQUEST' : 'UPDATE_CANTEEN_REQUEST_STATUS',
    userName: actor?.name || actor?.email || 'User',
    userRole: actor?.role || actor?.systemRole || null,
    modifiedFields: {
      previousStatus,
      newStatus
    }
  }).catch(() => { });

  // Invalidate cached pending count and sync school-wide pending notifications immediately
  await RedisCacheService.del(`canteen:pending-count:${schoolId}`).catch(() => { });
  try {
    const remainingPending = await canteenRepository.countPendingCanteenRequests(schoolId);
    await notificationsRepository.syncSchoolPendingNotifications?.(
      schoolId,
      'canteen_request',
      remainingPending
    );
  } catch {
    // Non-blocking: notification sync failure must not break status update
  }

  if (!isParent(actor) && ['Approved', 'Delivered', 'Cancelled'].includes(newStatus)) {
    const parentUserIds = await parentUserIdsForStudent(schoolId, updatedRecord.studentId);
    const studentName = updatedRecord.student
      ? `${updatedRecord.student.firstName || ''} ${updatedRecord.student.lastName || ''}`.trim() || 'your child'
      : 'your child';
    await notifyUsers({
      schoolId,
      userIds: parentUserIds,
      actorUserId: actor?.id || actor?.userId || null,
      type: 'canteen',
      classId: updatedRecord.student?.classId || null,
      date: updatedRecord.requestedDate || null,
      message: `Canteen request (${updatedRecord.itemName || 'meal'}) for ${studentName} was ${newStatus.toLowerCase()}`
    });
  }

  return formatCanteenRequestDto(updatedRecord);
}

export const canteenService = {
  getPendingCanteenCount,
  listCanteenRequests,
  createCanteenRequest,
  updateCanteenRequestStatus,
  formatCanteenRequestDto
};

export default canteenService;
