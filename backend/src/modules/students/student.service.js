import * as studentRepository from './student.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { prisma, basePrisma } from '../../database/prisma.client.js';
import {
  NotFoundError,
  ConflictError,
  ValidationError,
  TenantAccessError,
  ForbiddenError
} from '../../utils/app-error.js';
import { SYSTEM_ROLES, ERROR_CODES } from '../../config/constants.js';
import { parsePagination, buildPaginationMetadata } from '../../utils/pagination.js';
import { verifyTeacherClassAccess, verifyTeacherClassTeacherAccess, getTeacherAssignments } from '../classes/class.service.js';
import { syncStudentClassFeeInvoices } from '../fees/fee.service.js';
import { currentYearBillingWhere, resolveCurrentYear } from '../fees/fee-year.helper.js';
import { hasAdminPanelScope } from '../../utils/access-scope.js';
import { isTeacherActor } from '../../utils/teacher-scope.js';
import { notifyUsers, parentUserIdsForStudent } from '../notifications/notifications.helpers.js';
import {
  assertAcademicYearWritable,
  mapStudentStatusToEnrollmentStatus,
  mapEnrollmentStatusToStudentStatus,
  resolveServiceYearScope,
  syncStudentModuleSetupState
} from '../academic-years/year-setup.helper.js';
import * as studentYearService from './student-year.service.js';

/**
 * Student Business Logic Service Layer
 *
 * Enforces:
 * - Strict multi-tenant boundaries
 * - Unique admissionNumber per institution
 * - Relational integrity for class and section assignments
 * - Concurrency-safe dependency guards (FOR UPDATE row locking + 11 dependency checks)
 * - Canonical non-blocking AuditLog generation for mutations
 */

/**
 * Lists students with pagination, searching, and filtering.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Express request query
 * @returns {Promise<{ students: Array, pagination: Object }>}
 */
export async function listStudents(schoolId, query = {}, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list students');
  }

  // Teachers only see the sections they are assigned to (class teacher of V-B must not see V-A).
  let scopedSectionIds;
  let orScopes;
  const classTeacherOnly = query.classTeacherOnly === true || query.classTeacherOnly === 'true';
  const actorRole = actor?.systemRole || actor?.role;

  if (classTeacherOnly && actor && isTeacherActor(actor)) {
    const access = await verifyTeacherClassTeacherAccess(
      schoolId,
      actor.id || actor.userId,
      query.classId || null,
      query.sectionId || null
    );
    if (!access.allowed) {
      throw new ForbiddenError(
        'Teachers can only access student performance data for sections they are class teacher of',
        ERROR_CODES.FORBIDDEN
      );
    }

    if (!query.sectionId) {
      if (query.classId) {
        if (access.allowedSectionIds && access.allowedSectionIds.size > 0) {
          scopedSectionIds = Array.from(access.allowedSectionIds);
        }
      } else {
        const scopes = [];
        if (access.sectionIds.size > 0) {
          scopes.push({ sectionId: { in: Array.from(access.sectionIds) } });
        }
        if (access.wholeClassIds.size > 0) {
          scopes.push({ classId: { in: Array.from(access.wholeClassIds) } });
        }
        if (scopes.length === 1 && access.sectionIds.size > 0) {
          scopedSectionIds = Array.from(access.sectionIds);
        } else if (scopes.length > 0) {
          orScopes = scopes;
        }
      }
    }
  } else if (actorRole === SYSTEM_ROLES.TEACHER && query.classId) {
    const access = await verifyTeacherClassAccess(schoolId, actor.id || actor.userId, query.classId);
    if (access.allowed && access.allowedSectionIds) {
      if (query.sectionId && !access.allowedSectionIds.has(query.sectionId)) {
        return { students: [], pagination: buildPaginationMetadata(0, 1, query.limit ? Number(query.limit) : 20) };
      }
      scopedSectionIds = Array.from(access.allowedSectionIds);
    }
  }

  const paginationParams = parsePagination(query, {
    defaultSort: 'name',
    defaultOrder: 'asc',
    maxLimit: 1000
  });

  const options = {
    search: query.search ? query.search.trim() : undefined,
    admissionNumber: query.admissionNumber ? query.admissionNumber.trim() : undefined,
    classId: query.classId || undefined,
    sectionId: query.sectionId || undefined,
    sectionIds: scopedSectionIds,
    orScopes,
    status: query.status || undefined,
    gender: query.gender ? query.gender.trim() : undefined,
    bloodGroup: query.bloodGroup || undefined,
    skip: paginationParams.skip,
    take: paginationParams.take,
    sort: paginationParams.sort,
    order: paginationParams.order
  };

  if (explicitYear && prisma.studentAcademicYearEnrollment?.findMany) {
    const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
    if (targetYear) {
      const { students, total } = await studentYearService.listYearScopedStudents(schoolId, query, options, targetYear);
      const pagination = buildPaginationMetadata(total, paginationParams.page, paginationParams.limit);
      return { students, pagination };
    }
  }

  const [students, total] = await Promise.all([
    studentRepository.findStudents(schoolId, options),
    studentRepository.countStudents(schoolId, options)
  ]);

  const pagination = buildPaginationMetadata(total, paginationParams.page, paginationParams.limit);

  return { students, pagination };
}

/**
 * Retrieves a single student by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object|string|null} [explicitYear]
 * @returns {Promise<Object>}
 */
export async function getStudentById(schoolId, studentId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve student');
  }

  const student = await studentRepository.findStudentById(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  if (explicitYear && prisma.studentAcademicYearEnrollment?.findFirst) {
    const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
    if (targetYear) {
      const enrollment = await prisma.studentAcademicYearEnrollment.findFirst({
        where: { schoolId, academicYearId: targetYear.id, studentId },
        include: {
          class: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } }
        }
      });
      if (enrollment) {
        return {
          ...student,
          classId: enrollment.classId,
          sectionId: enrollment.sectionId,
          rollNumber: enrollment.rollNumber,
          class: enrollment.class,
          section: enrollment.section,
          status: mapEnrollmentStatusToStudentStatus(enrollment.status),
          enrollmentId: enrollment.id,
          enrollmentStatus: enrollment.status,
          isDraft: enrollment.isDraft,
          decision: enrollment.decision,
          academicYearId: enrollment.academicYearId,
          yearEnrollment: enrollment
        };
      }
    }
  }

  return student;
}

/**
 * Creates a new student for a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Creation payload
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function createStudent(schoolId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create student');
  }

  const targetYear = explicitYear ? await resolveServiceYearScope(schoolId, explicitYear) : null;
  if (targetYear) {
    assertAcademicYearWritable(targetYear);
  }
  const isCurrentYearTarget = !targetYear || Boolean(targetYear.isCurrent);

  const admissionNumber = data.admissionNumber.trim();

  // 1. Prevent duplicate admission number within tenant (case-insensitive)
  const existingByAdm = await studentRepository.findStudentByAdmissionNumber(schoolId, admissionNumber);
  if (existingByAdm) {
    throw new ConflictError(`Admission number "${admissionNumber}" is already registered in this institution`);
  }

  // 2 & 3. Class and Section validation (year-aware when academicYearContext is present)
  if (targetYear && prisma.academicYearClass?.findFirst) {
    await studentYearService.validateYearPlacement(schoolId, targetYear, data.classId || null, data.sectionId || null);
  } else {
    if (data.classId) {
      const classEntity = await prisma.class.findFirst({
        where: { id: data.classId, schoolId }
      });
      if (!classEntity) {
        throw new ValidationError('Assigned class not found in this institution');
      }
    }
    if (data.sectionId) {
      if (!data.classId) {
        throw new ValidationError('Cannot assign a section without an assigned class');
      }
      const sectionEntity = await prisma.section.findFirst({
        where: { id: data.sectionId, classId: data.classId, schoolId }
      });
      if (!sectionEntity) {
        throw new ValidationError('Selected section does not belong to the assigned class in this institution');
      }
    }
  }

  const actorId = actor?.id || actor?.userId || null;
  const now = new Date();
  const created = await prisma.$transaction(async (tx) => {
    const studentRow = await studentRepository.createStudent({
      schoolId,
      admissionNumber,
      firstName: data.firstName.trim(),
      lastName: data.lastName ? data.lastName.trim() : null,
      dob: data.dob || null,
      gender: data.gender ? data.gender.trim() : null,
      bloodGroup: data.bloodGroup || null,
      aadhaarNumber: data.aadhaarNumber ? data.aadhaarNumber.trim() : null,
      photoUrl: data.photoUrl ? data.photoUrl.trim() : null,
      rollNumber: isCurrentYearTarget ? (data.rollNumber ? data.rollNumber.trim() : null) : null,
      classId: isCurrentYearTarget ? (data.classId || null) : null,
      sectionId: isCurrentYearTarget ? (data.sectionId || null) : null,
      transportRouteId: data.transportRouteId || null,
      pickupStopId: data.pickupStopId || null,
      status: data.status || 'Active',
      customData: data.customData !== undefined ? data.customData : null
    }, tx);

    if (targetYear?.id && tx.studentAcademicYearEnrollment?.upsert) {
      await tx.studentAcademicYearEnrollment.upsert({
        where: {
          schoolId_academicYearId_studentId: {
            schoolId,
            academicYearId: targetYear.id,
            studentId: studentRow.id
          }
        },
        create: {
          schoolId,
          academicYearId: targetYear.id,
          studentId: studentRow.id,
          classId: data.classId || null,
          sectionId: data.sectionId || null,
          rollNumber: data.rollNumber ? data.rollNumber.trim() : null,
          status: mapStudentStatusToEnrollmentStatus(data.status || 'Active'),
          isDraft: false,
          decision: 'NEW_ADMISSION',
          allocationStrategy: 'DIRECT',
          decidedById: actorId,
          decidedAt: now,
          confirmedById: actorId,
          confirmedAt: now
        },
        update: {
          classId: data.classId || null,
          sectionId: data.sectionId || null,
          rollNumber: data.rollNumber ? data.rollNumber.trim() : null,
          status: mapStudentStatusToEnrollmentStatus(data.status || 'Active'),
          isDraft: false
        }
      });
      await syncStudentModuleSetupState(schoolId, targetYear.id, tx);
    }

    return studentRow;
  }, { maxWait: 10000, timeout: 25000 });

  // 4. Canonical AuditLog integration (non-blocking, post-creation)
  await createAuditLog({
    schoolId,
    entityType: 'Student',
    entityId: created.id,
    actionPerformed: `CREATE_STUDENT: ${created.firstName}${created.lastName ? ' ' + created.lastName : ''}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      admissionNumber: created.admissionNumber,
      firstName: created.firstName,
      lastName: created.lastName,
      status: created.status,
      classId: data.classId || null,
      sectionId: data.sectionId || null,
      academicYear: targetYear?.label || null
    }
  });

  // Automatically generate current-year fee invoices only when enrolling in the Current year
  if (isCurrentYearTarget) {
    syncStudentClassFeeInvoices(schoolId, created.id, created.classId).catch(() => { });
    return created;
  }

  return getStudentById(schoolId, created.id, targetYear);
}

/**
 * Updates a student within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} data - Update payload
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function updateStudent(schoolId, studentId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update student');
  }

  const targetYear = explicitYear ? await resolveServiceYearScope(schoolId, explicitYear) : null;
  if (targetYear) {
    assertAcademicYearWritable(targetYear);
  }
  const isCurrentYearTarget = !targetYear || Boolean(targetYear.isCurrent);

  const existingStudent = await studentRepository.findStudentById(schoolId, studentId);
  if (!existingStudent) {
    throw new NotFoundError('Student');
  }

  const existingEnrollment = (targetYear?.id && prisma.studentAcademicYearEnrollment?.findFirst)
    ? await prisma.studentAcademicYearEnrollment.findFirst({
      where: { schoolId, academicYearId: targetYear.id, studentId }
    })
    : null;

  const updatePayload = {};
  const yearEnrollmentPatch = {};
  const modifiedFields = {};

  // 1. Admission number validation & duplicate check
  if (data.admissionNumber !== undefined) {
    const newAdm = data.admissionNumber.trim();
    if (newAdm.toLowerCase() !== existingStudent.admissionNumber.toLowerCase()) {
      const duplicate = await studentRepository.findStudentByAdmissionNumber(schoolId, newAdm);
      if (duplicate && duplicate.id !== studentId) {
        throw new ConflictError(`Admission number "${newAdm}" is already registered in this institution`);
      }
      modifiedFields.admissionNumber = { old: existingStudent.admissionNumber, new: newAdm };
    }
    updatePayload.admissionNumber = newAdm;
  }

  // 2. Class & Section reassignment validation
  const baseClassId = isCurrentYearTarget ? existingStudent.classId : (existingEnrollment?.classId ?? null);
  const baseSectionId = isCurrentYearTarget ? existingStudent.sectionId : (existingEnrollment?.sectionId ?? null);
  const effectiveClassId = data.classId !== undefined ? data.classId : baseClassId;
  const effectiveSectionId = data.sectionId !== undefined ? data.sectionId : baseSectionId;

  if (data.classId !== undefined && data.classId !== baseClassId) {
    modifiedFields.classId = { old: baseClassId, new: data.classId };
  }
  if (data.sectionId !== undefined && data.sectionId !== baseSectionId) {
    modifiedFields.sectionId = { old: baseSectionId, new: data.sectionId };
  }

  if (data.classId !== undefined || data.sectionId !== undefined) {
    if (targetYear && prisma.academicYearClass?.findFirst) {
      await studentYearService.validateYearPlacement(schoolId, targetYear, effectiveClassId, effectiveSectionId);
    } else {
      if (data.classId !== undefined && data.classId !== null) {
        const classEntity = await prisma.class.findFirst({
          where: { id: data.classId, schoolId }
        });
        if (!classEntity) {
          throw new ValidationError('Assigned class not found in this institution');
        }
      }
      if (effectiveSectionId !== null) {
        if (!effectiveClassId) {
          throw new ValidationError('Cannot assign a section without an assigned class');
        }
        const sectionEntity = await prisma.section.findFirst({
          where: { id: effectiveSectionId, classId: effectiveClassId, schoolId }
        });
        if (!sectionEntity) {
          throw new ValidationError('Selected section does not belong to the assigned class in this institution');
        }
      }
    }

    if (isCurrentYearTarget) {
      if (data.classId !== undefined) updatePayload.classId = data.classId;
      if (data.sectionId !== undefined) updatePayload.sectionId = data.sectionId;
    }
    if (data.classId !== undefined) yearEnrollmentPatch.classId = data.classId;
    if (data.sectionId !== undefined) yearEnrollmentPatch.sectionId = data.sectionId;
  }

  // 3. Name fields
  if (data.firstName !== undefined) {
    const newFirst = data.firstName.trim();
    if (newFirst !== existingStudent.firstName) {
      modifiedFields.firstName = { old: existingStudent.firstName, new: newFirst };
    }
    updatePayload.firstName = newFirst;
  }

  if (data.lastName !== undefined) {
    const newLast = data.lastName ? data.lastName.trim() : null;
    if (newLast !== existingStudent.lastName) {
      modifiedFields.lastName = { old: existingStudent.lastName, new: newLast };
    }
    updatePayload.lastName = newLast;
  }

  // 4. Demographic fields
  if (data.dob !== undefined) {
    const newDob = data.dob || null;
    if (newDob !== existingStudent.dob) {
      modifiedFields.dob = { old: existingStudent.dob, new: newDob };
    }
    updatePayload.dob = newDob;
  }

  if (data.gender !== undefined) {
    const newGender = data.gender ? data.gender.trim() : null;
    if (newGender !== existingStudent.gender) {
      modifiedFields.gender = { old: existingStudent.gender, new: newGender };
    }
    updatePayload.gender = newGender;
  }

  if (data.bloodGroup !== undefined) {
    const newBlood = data.bloodGroup || null;
    if (newBlood !== existingStudent.bloodGroup) {
      modifiedFields.bloodGroup = { old: existingStudent.bloodGroup, new: newBlood };
    }
    updatePayload.bloodGroup = newBlood;
  }

  if (data.aadhaarNumber !== undefined) {
    const newAadhaar = data.aadhaarNumber ? data.aadhaarNumber.trim() : null;
    if (newAadhaar !== existingStudent.aadhaarNumber) {
      modifiedFields.aadhaarNumber = { old: existingStudent.aadhaarNumber, new: newAadhaar };
    }
    updatePayload.aadhaarNumber = newAadhaar;
  }

  if (data.photoUrl !== undefined) {
    const newPhoto = data.photoUrl ? data.photoUrl.trim() : null;
    if (newPhoto !== existingStudent.photoUrl) {
      modifiedFields.photoUrl = { old: existingStudent.photoUrl, new: newPhoto };
    }
    updatePayload.photoUrl = newPhoto;
  }

  if (data.rollNumber !== undefined) {
    const newRoll = data.rollNumber ? data.rollNumber.trim() : null;
    const baseRoll = isCurrentYearTarget ? existingStudent.rollNumber : (existingEnrollment?.rollNumber ?? null);
    if (newRoll !== baseRoll) {
      modifiedFields.rollNumber = { old: baseRoll, new: newRoll };
    }
    if (isCurrentYearTarget) updatePayload.rollNumber = newRoll;
    yearEnrollmentPatch.rollNumber = newRoll;
  }

  if (data.status !== undefined) {
    const mappedEnrollStatus = mapStudentStatusToEnrollmentStatus(data.status);
    if (isCurrentYearTarget) {
      if (data.status !== existingStudent.status) {
        modifiedFields.status = { old: existingStudent.status, new: data.status };
      }
      updatePayload.status = data.status;
    } else if (existingEnrollment && mappedEnrollStatus !== existingEnrollment.status) {
      modifiedFields.status = { old: existingEnrollment.status, new: mappedEnrollStatus };
    }
    yearEnrollmentPatch.status = mappedEnrollStatus;
  }

  if (data.transportRouteId !== undefined) {
    if (data.transportRouteId !== existingStudent.transportRouteId) {
      modifiedFields.transportRouteId = { old: existingStudent.transportRouteId, new: data.transportRouteId || null };
    }
    updatePayload.transportRouteId = data.transportRouteId || null;
  }

  if (data.pickupStopId !== undefined) {
    if (data.pickupStopId !== existingStudent.pickupStopId) {
      modifiedFields.pickupStopId = { old: existingStudent.pickupStopId, new: data.pickupStopId || null };
    }
    updatePayload.pickupStopId = data.pickupStopId || null;
  }

  if (data.customData !== undefined) {
    const oldJson = JSON.stringify(existingStudent.customData);
    const newJson = JSON.stringify(data.customData);
    if (oldJson !== newJson) {
      modifiedFields.customData = { old: existingStudent.customData, new: data.customData };
    }
    // A general student edit must not erase the performance history
    const history = existingStudent.customData?.performanceHistory;
    updatePayload.customData = history && data.customData
      ? { ...data.customData, performanceHistory: history }
      : data.customData;
  }

  // 5. No-op check: if no actual field values modified, return current record without DB write or audit log
  if (Object.keys(modifiedFields).length === 0) {
    return isCurrentYearTarget ? existingStudent : getStudentById(schoolId, studentId, targetYear);
  }

  const updated = await prisma.$transaction(async (tx) => {
    const savedMaster = Object.keys(updatePayload).length > 0
      ? await studentRepository.updateStudent(schoolId, studentId, updatePayload, tx)
      : existingStudent;

    if (targetYear?.id && Object.keys(yearEnrollmentPatch).length > 0 && tx.studentAcademicYearEnrollment?.findFirst) {
      if (existingEnrollment) {
        await tx.studentAcademicYearEnrollment.update({
          where: { id: existingEnrollment.id },
          data: {
            ...yearEnrollmentPatch,
            decidedById: actor?.id || actor?.userId || null,
            decidedAt: new Date()
          }
        });
        await syncStudentModuleSetupState(schoolId, targetYear.id, tx);
      } else {
        const now = new Date();
        const actorId = actor?.id || actor?.userId || null;
        await tx.studentAcademicYearEnrollment.create({
          data: {
            schoolId,
            academicYearId: targetYear.id,
            studentId,
            classId: yearEnrollmentPatch.classId !== undefined ? yearEnrollmentPatch.classId : (isCurrentYearTarget ? (savedMaster.classId || null) : null),
            sectionId: yearEnrollmentPatch.sectionId !== undefined ? yearEnrollmentPatch.sectionId : (isCurrentYearTarget ? (savedMaster.sectionId || null) : null),
            rollNumber: yearEnrollmentPatch.rollNumber !== undefined ? yearEnrollmentPatch.rollNumber : (isCurrentYearTarget ? (savedMaster.rollNumber || null) : null),
            status: yearEnrollmentPatch.status || mapStudentStatusToEnrollmentStatus(savedMaster.status || 'Active'),
            isDraft: false,
            decidedById: actorId,
            decidedAt: now,
            confirmedById: actorId,
            confirmedAt: now
          }
        });
        await syncStudentModuleSetupState(schoolId, targetYear.id, tx);
      }
    }

    return savedMaster;
  }, { maxWait: 10000, timeout: 25000 });

  // 6. Canonical AuditLog integration (non-blocking, post-update)
  await createAuditLog({
    schoolId,
    entityType: 'Student',
    entityId: studentId,
    actionPerformed: `UPDATE_STUDENT: ${updated.firstName}${updated.lastName ? ' ' + updated.lastName : ''}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: { ...modifiedFields, ...(targetYear ? { academicYear: targetYear.label } : {}) }
  });

  if (isCurrentYearTarget) {
    // If class, section or gender changed in current year, give the student any fees that now apply
    const placementChanged =
      (data.classId && data.classId !== existingStudent.classId) ||
      (data.sectionId !== undefined && (data.sectionId || null) !== (existingStudent.sectionId || null)) ||
      Boolean(modifiedFields.gender);
    if (placementChanged) {
      syncStudentClassFeeInvoices(schoolId, studentId, data.classId || existingStudent.classId).catch(() => { });
    }
    return updated;
  }

  return getStudentById(schoolId, studentId, targetYear);
}

/**
 * Updates a student's performance status within a tenant.
 *
 * Requirements:
 * - Resolve student within authenticated school tenant.
 * - Verify caller's authority over that student's performance record (teacher assigned class).
 * - Update only customData.performanceStatus while safely preserving unrelated customData keys.
 * - Return updated student data.
 * - Non-blocking canonical audit logging.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {string} status - Performance status ('stable' | 'improving' | 'excellent' | 'warning' | 'critical')
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>}
 */
export async function updateStudentPerformanceStatus(schoolId, studentId, status, actor = null, remark = '') {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update performance status');
  }

  const existingStudent = await studentRepository.findStudentById(schoolId, studentId);
  if (!existingStudent) {
    throw new NotFoundError('Student');
  }

  // Teacher authorization check: verify caller's authority over that student's performance record
  if (actor) {
    const role = (actor.systemRole || actor.role || '').toUpperCase();
    const isAdmin =
      hasAdminPanelScope(actor) ||
      role === SYSTEM_ROLES.SUPER_ADMIN ||
      role === SYSTEM_ROLES.SCHOOL_ADMIN ||
      role === SYSTEM_ROLES.PRINCIPAL ||
      role === 'SUPER_ADMIN' ||
      role === 'SCHOOL_ADMIN' ||
      role === 'ADMIN' ||
      role === 'PRINCIPAL' ||
      actor.roles?.includes(SYSTEM_ROLES.SUPER_ADMIN) ||
      actor.roles?.includes(SYSTEM_ROLES.SCHOOL_ADMIN) ||
      actor.roles?.includes('ADMIN') ||
      actor.roles?.includes('TENANT_ADMIN');

    if (!isAdmin) {
      const isTeacher =
        role === SYSTEM_ROLES.TEACHER ||
        role === 'TEACHER' ||
        actor.roles?.includes('TEACHER') ||
        Boolean(actor.staffProfile);

      if (isTeacher) {
        const userId = actor.id || actor.userId;
        const staffProfile = await prisma.staffProfile.findFirst({
          where: { schoolId, userId },
          include: {
            sectionClassTeacherLinks: { select: { sectionId: true } }
          }
        });

        if (!staffProfile) {
          throw new ForbiddenError('Staff profile not found for authenticated teacher', ERROR_CODES.FORBIDDEN);
        }

        // Same class-teacher rule as attendance and the teacher's student list
        const scope = await getTeacherAssignments(schoolId, userId);
        const isClassTeacher =
          scope.classTeacherSectionIds.has(existingStudent.sectionId) ||
          scope.classTeacherWholeClassIds.has(existingStudent.classId);

        if (!isClassTeacher) {
          throw new ForbiddenError(
            'Only the class teacher of this student\'s section is authorized to update performance status',
            ERROR_CODES.FORBIDDEN
          );
        }
      }
    }
  }

  // Safely clone and preserve existing customData keys
  const currentCustomData = existingStudent.customData && typeof existingStudent.customData === 'object'
    ? { ...existingStudent.customData }
    : {};

  // Keep every change. A status saved before history existed becomes the first entry.
  let history = Array.isArray(currentCustomData.performanceHistory) ? currentCustomData.performanceHistory : [];
  if (history.length === 0 && currentCustomData.performanceStatus) {
    history = [{
      status: currentCustomData.performanceStatus,
      remark: currentCustomData.performanceRemark || null,
      by: currentCustomData.performanceUpdatedBy || null,
      at: currentCustomData.performanceUpdatedAt || null
    }];
  }

  // Parents see this, so use the staff member's name rather than a login email
  let updatedBy = actor?.name || null;
  if (!updatedBy && actor) {
    try {
      const staff = await prisma.staffProfile.findFirst({
        where: { schoolId, userId: actor.id || actor.userId },
        select: { name: true }
      });
      updatedBy = staff?.name || null;
    } catch {
      // The name is optional
    }
  }

  currentCustomData.performanceStatus = status;
  // Always replaced, so an old remark never stays beside a new status
  currentCustomData.performanceRemark = remark || null;
  currentCustomData.performanceUpdatedBy = updatedBy || 'School staff';
  currentCustomData.performanceUpdatedAt = new Date().toISOString();
  currentCustomData.performanceHistory = [...history, {
    status,
    remark: currentCustomData.performanceRemark,
    by: currentCustomData.performanceUpdatedBy,
    at: currentCustomData.performanceUpdatedAt
  }].slice(-50);

  const updated = await studentRepository.updateStudent(schoolId, studentId, {
    customData: currentCustomData
  });

  // Canonical AuditLog integration (non-blocking)
  createAuditLog({
    schoolId,
    entityType: 'Student',
    entityId: studentId,
    actionPerformed: `UPDATE_STUDENT_PERFORMANCE_STATUS: ${updated.firstName}${updated.lastName ? ' ' + updated.lastName : ''} (${status})`,
    userName: actor?.email || actor?.userId || 'Teacher',
    userRole: actor?.systemRole || actor?.role || 'TEACHER',
    modifiedFields: {
      performanceStatus: {
        old: existingStudent.customData?.performanceStatus || 'not set',
        new: status
      },
      ...(remark ? { performanceRemark: remark } : {})
    }
  }).catch(() => { });

  const parentUserIds = await parentUserIdsForStudent(schoolId, studentId);
  if (parentUserIds.length > 0) {
    const studentName = `${updated.firstName || existingStudent.firstName || ''} ${updated.lastName || existingStudent.lastName || ''}`.trim() || 'your child';
    await notifyUsers({
      schoolId,
      userIds: parentUserIds,
      actorUserId: actor?.id || actor?.userId || null,
      type: 'performance',
      classId: updated.classId || existingStudent.classId || null,
      message: `Performance status updated to '${status}' for ${studentName}${remark ? `. Remark: ${remark}` : ''}`
    });
  }

  return updated;
}

/**
 * Deletes a student within a tenant with PostgreSQL transactional concurrency protection.
 *
 * Concurrency & Serialization Model:
 * 1. Executes inside an interactive PostgreSQL transaction (prisma.$transaction).
 * 2. Acquires an exclusive row-level lock on the parent Student row using `SELECT ... FOR UPDATE` (tenant-scoped).
 *    - In PostgreSQL, `FOR UPDATE` is mutually exclusive with `FOR KEY SHARE` locks acquired
 *      during concurrent child record inserts across all relational tables.
 * 3. Authoritatively verifies student existence inside the lock. Throws NotFoundError if missing.
 * 4. Evaluates all 11 protected relational dependencies while holding the exclusive lock.
 * 5. If any dependency exists, transaction aborts immediately with ConflictError, rolling back
 *    and ensuring no accidental cascade deletion occurs.
 * 6. Only when 0 dependencies exist does the Student delete execute.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<void>}
 */
export async function deleteStudent(schoolId, studentId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete student');
  }

  const targetYear = explicitYear ? await resolveServiceYearScope(schoolId, explicitYear) : null;
  if (targetYear) {
    assertAcademicYearWritable(targetYear);
  }

  // Pre-transaction check (fast-path rejection)
  const existingStudent = await studentRepository.findStudentById(schoolId, studentId);
  if (!existingStudent) {
    throw new NotFoundError('Student');
  }

  if (targetYear && !targetYear.isCurrent && prisma.studentAcademicYearEnrollment?.findMany) {
    const allEnrollments = await prisma.studentAcademicYearEnrollment.findMany({
      where: { schoolId, studentId },
      select: { id: true, academicYearId: true, isDraft: true }
    });
    const otherYears = allEnrollments.filter((e) => e.academicYearId !== targetYear.id);
    if (otherYears.length > 0) {
      const targetEnroll = allEnrollments.find((e) => e.academicYearId === targetYear.id);
      if (targetEnroll?.isDraft) {
        await prisma.studentAcademicYearEnrollment.delete({ where: { id: targetEnroll.id } });
        await syncStudentModuleSetupState(schoolId, targetYear.id);
        return;
      }
      throw new ConflictError(
        `Cannot permanently delete student who has enrolment history in another academic year. Change their ${targetYear.label} enrolment decision/status instead.`
      );
    }
  }

  // Execute safe transactional deletion with explicit row-level locking
  const deletedSnapshot = await prisma.$transaction(async (tx) => {
    // 1. Authoritatively lock the student row exclusively within tenant context
    const lockedStudent = await studentRepository.findStudentByIdForUpdate(schoolId, studentId, tx);
    if (!lockedStudent) {
      throw new NotFoundError('Student');
    }

    // 2. Count dependencies while holding the exclusive lock
    const deps = await studentRepository.countStudentDependencies(schoolId, studentId, tx);

    if (deps.invoices > 0) {
      throw new ConflictError('Cannot delete student with associated billing invoices');
    }
    if (deps.attendanceRecords > 0) {
      throw new ConflictError('Cannot delete student with recorded attendance records');
    }
    if (deps.attendanceStats > 0) {
      throw new ConflictError('Cannot delete student with attendance statistics');
    }
    if (deps.absenteeFlags > 0) {
      throw new ConflictError('Cannot delete student with absentee flags');
    }
    if (deps.assessmentGrades > 0) {
      throw new ConflictError('Cannot delete student with examination assessment grades');
    }
    if (deps.reportCards > 0) {
      throw new ConflictError('Cannot delete student with generated report cards');
    }
    if (deps.homeworkSubmissions > 0) {
      throw new ConflictError('Cannot delete student with submitted homework');
    }
    if (deps.bookIssues > 0) {
      throw new ConflictError('Cannot delete student with library book issue records');
    }
    if (deps.chatRooms > 0) {
      throw new ConflictError('Cannot delete student with active chat rooms');
    }
    if (deps.ptmAppointments > 0) {
      throw new ConflictError('Cannot delete student with parent-teacher meeting appointments');
    }
    if (deps.canteenRequests > 0) {
      throw new ConflictError('Cannot delete student with canteen requests');
    }

    // 3. Delete the student row inside transaction
    await studentRepository.deleteStudent(schoolId, studentId, tx);

    return lockedStudent;
  });

  // Canonical AuditLog integration (non-blocking, post-transaction)
  await createAuditLog({
    schoolId,
    entityType: 'Student',
    entityId: studentId,
    actionPerformed: `DELETE_STUDENT: ${deletedSnapshot.firstName}${deletedSnapshot.lastName ? ' ' + deletedSnapshot.lastName : ''}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      deletedStudent: {
        id: deletedSnapshot.id,
        admissionNumber: deletedSnapshot.admissionNumber,
        firstName: deletedSnapshot.firstName,
        lastName: deletedSnapshot.lastName,
        status: deletedSnapshot.status
      }
    }
  });
}

/**
 * High-performance batch bulk import for students.
 * Processes an array of student payloads (up to 100 per call) in an atomic transaction.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Array<Object>} studentsPayload - List of student creation payloads
 * @param {Object} [actor] - Context of requesting user
 * @returns {Promise<Object>} Summary of created, updated, and failed students
 */
export async function bulkImportStudents(schoolId, studentsPayload = [], actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required for bulk import');
  }

  const targetYear = explicitYear ? await resolveServiceYearScope(schoolId, explicitYear) : null;
  if (targetYear) {
    assertAcademicYearWritable(targetYear);
  }
  const isCurrentYearTarget = !targetYear || Boolean(targetYear.isCurrent);

  if (!Array.isArray(studentsPayload) || studentsPayload.length === 0) {
    throw new ValidationError('Bulk import payload must contain at least one student object');
  }

  // 1. Capacity limit check
  const school = await prisma.school.findUnique({
    where: { id: schoolId },
    select: { plan: true, seatLimit: true }
  });

  const planStr = typeof school?.plan === 'string' ? school.plan : (school?.plan?.name || '');
  const effectiveSeatLimit = school?.seatLimit || (
    planStr.toLowerCase() === 'enterprise' ? 2000 :
      planStr.toLowerCase() === 'basic' ? 100 : 500
  );


  const currentCount = await prisma.student.count({
    where: { schoolId }
  });

  if (currentCount >= effectiveSeatLimit) {
    throw new ValidationError(`School student capacity limit of ${effectiveSeatLimit} seats reached`);
  }

  // Preload unique class IDs and matching fee structures for batch
  const uniqueClassIds = Array.from(new Set(studentsPayload.map(s => s.classId).filter(Boolean)));
  const admissionNumbers = studentsPayload.map(s => s.admissionNumber).filter(Boolean);

  const [existingStudents, feeStructures] = await Promise.all([
    prisma.student.findMany({
      where: {
        schoolId,
        admissionNumber: { in: admissionNumbers, mode: 'insensitive' }
      }
    }),
    uniqueClassIds.length > 0 && isCurrentYearTarget
      ? (async () => {
        const currentYear = targetYear || (await resolveCurrentYear(schoolId));
        return prisma.feeStructure.findMany({
          where: {
            AND: [
              { schoolId, classId: { in: uniqueClassIds } },
              currentYearBillingWhere(currentYear?.id)
            ]
          }
        });
      })()
      : Promise.resolve([])
  ]);

  const existingMap = new Map(existingStudents.map(s => [s.admissionNumber.toLowerCase(), s]));

  // In-memory fee structure map: classId -> FeeStructure[]
  const feeStructureMap = new Map();
  for (const fs of feeStructures) {
    if (!feeStructureMap.has(fs.classId)) {
      feeStructureMap.set(fs.classId, []);
    }
    feeStructureMap.get(fs.classId).push(fs);
  }

  const resultStudents = [];
  const newlyCreatedStudents = [];
  const toCreatePayloads = [];
  const toUpdateItems = [];
  let createdCount = 0;
  let updatedCount = 0;
  const errors = [];

  // 2. Perform atomic batch transaction with 30s timeout option
  await basePrisma.$transaction(async (tx) => {
    for (let i = 0; i < studentsPayload.length; i++) {
      const data = studentsPayload[i];
      const admissionNumber = data.admissionNumber?.trim();
      if (!admissionNumber || !data.firstName?.trim()) {
        errors.push({ index: i, admissionNumber, message: 'Missing required admission number or first name' });
        continue;
      }

      const lowerAdm = admissionNumber.toLowerCase();
      const existing = existingMap.get(lowerAdm);

      const studentData = {
        schoolId,
        admissionNumber,
        firstName: data.firstName.trim(),
        lastName: data.lastName ? data.lastName.trim() : (existing?.lastName || null),
        dob: data.dob || (existing?.dob || null),
        gender: data.gender ? data.gender.trim() : (existing?.gender || null),
        bloodGroup: data.bloodGroup || (existing?.bloodGroup || null),
        aadhaarNumber: data.aadhaarNumber ? data.aadhaarNumber.trim() : (existing?.aadhaarNumber || null),
        photoUrl: data.photoUrl ? data.photoUrl.trim() : (existing?.photoUrl || null),
        rollNumber: isCurrentYearTarget ? (data.rollNumber ? data.rollNumber.trim() : (existing?.rollNumber || null)) : null,
        classId: isCurrentYearTarget ? (data.classId || (existing?.classId || null)) : null,
        sectionId: isCurrentYearTarget ? (data.sectionId || (existing?.sectionId || null)) : null,
        transportRouteId: data.transportRouteId || (existing?.transportRouteId || null),
        pickupStopId: data.pickupStopId || (existing?.pickupStopId || null),
        status: data.status || (existing?.status || 'Active'),
        customData: data.customData ? { ...(existing?.customData || {}), ...data.customData } : (existing?.customData || {}),
        _targetClassId: data.classId || null,
        _targetSectionId: data.sectionId || null,
        _targetRollNumber: data.rollNumber ? data.rollNumber.trim() : null
      };

      if (existing) {
        const updateData = {};
        const newFirstName = data.firstName.trim();
        if (newFirstName !== existing.firstName) updateData.firstName = newFirstName;

        const newLastName = data.lastName ? data.lastName.trim() : null;
        if (newLastName !== (existing.lastName || null)) updateData.lastName = newLastName;

        const existingDobStr = existing.dob ? String(existing.dob).trim() : null;
        const newDobStr = data.dob ? String(data.dob).trim() : null;
        if (newDobStr !== existingDobStr) updateData.dob = newDobStr;

        const newGender = data.gender ? data.gender.trim() : null;
        if (newGender !== (existing.gender || null)) updateData.gender = newGender;

        const newBloodGroup = data.bloodGroup || null;
        if (newBloodGroup !== (existing.bloodGroup || null)) updateData.bloodGroup = newBloodGroup;

        const newAadhaar = data.aadhaarNumber ? data.aadhaarNumber.trim() : null;
        if (newAadhaar !== (existing.aadhaarNumber || null)) updateData.aadhaarNumber = newAadhaar;

        const newPhotoUrl = data.photoUrl ? data.photoUrl.trim() : null;
        if (newPhotoUrl !== (existing.photoUrl || null)) updateData.photoUrl = newPhotoUrl;

        const newRollNumber = data.rollNumber ? data.rollNumber.trim() : null;
        if (isCurrentYearTarget && newRollNumber !== (existing.rollNumber || null)) updateData.rollNumber = newRollNumber;

        const newClassId = data.classId || null;
        if (isCurrentYearTarget && newClassId !== (existing.classId || null)) updateData.classId = newClassId;

        const newSectionId = data.sectionId || null;
        if (isCurrentYearTarget && newSectionId !== (existing.sectionId || null)) updateData.sectionId = newSectionId;

        const newTransportRouteId = data.transportRouteId || null;
        if (newTransportRouteId !== (existing.transportRouteId || null)) updateData.transportRouteId = newTransportRouteId;

        const newPickupStopId = data.pickupStopId || null;
        if (newPickupStopId !== (existing.pickupStopId || null)) updateData.pickupStopId = newPickupStopId;

        const newStatus = data.status || 'Active';
        if (isCurrentYearTarget && newStatus !== (existing.status || 'Active')) updateData.status = newStatus;

        if (data.customData) {
          const mergedCustomData = { ...(existing.customData || {}), ...data.customData };
          if (JSON.stringify(mergedCustomData) !== JSON.stringify(existing.customData || {})) {
            updateData.customData = mergedCustomData;
          }
        }

        if (Object.keys(updateData).length > 0) {
          toUpdateItems.push({ id: existing.id, data: updateData });
        } else {
          resultStudents.push(existing);
          updatedCount++;
        }
      } else {
        if ((currentCount + createdCount) >= effectiveSeatLimit) {
          errors.push({ index: i, admissionNumber, message: 'Capacity limit reached' });
          continue;
        }
        toCreatePayloads.push(studentData);
        createdCount++;
      }
    }

    if (toUpdateItems.length > 0) {
      const updatedList = await Promise.all(
        toUpdateItems.map(item => studentRepository.updateStudentForBulk(schoolId, item.id, item.data, tx))
      );
      for (const updated of updatedList) {
        resultStudents.push(updated);
      }
      updatedCount += updatedList.length;
    }

    const bulkPlacementByIdx = toCreatePayloads.map(({ _targetClassId, _targetSectionId, _targetRollNumber }) => ({
      classId: _targetClassId,
      sectionId: _targetSectionId,
      rollNumber: _targetRollNumber
    }));
    const cleanCreatePayloads = toCreatePayloads.map(({ _targetClassId, _targetSectionId, _targetRollNumber, ...rest }) => rest);

    if (cleanCreatePayloads.length > 0) {
      const createdList = await studentRepository.createStudentsInBulk(cleanCreatePayloads, tx);
      for (let k = 0; k < createdList.length; k++) {
        const created = createdList[k];
        resultStudents.push({ ...created, _targetPlacement: bulkPlacementByIdx[k] });
        newlyCreatedStudents.push(created);
      }
    }

    // Record academic-year enrolments for all bulk-processed students in targetYear
    if (targetYear?.id && resultStudents.length > 0 && tx.studentAcademicYearEnrollment?.upsert) {
      const now = new Date();
      const actorId = actor?.id || actor?.userId || null;
      for (const st of resultStudents) {
        const tp = st._targetPlacement || { classId: st.classId, sectionId: st.sectionId, rollNumber: st.rollNumber };
        await tx.studentAcademicYearEnrollment.upsert({
          where: {
            schoolId_academicYearId_studentId: {
              schoolId,
              academicYearId: targetYear.id,
              studentId: st.id
            }
          },
          create: {
            schoolId,
            academicYearId: targetYear.id,
            studentId: st.id,
            classId: tp.classId || null,
            sectionId: tp.sectionId || null,
            rollNumber: tp.rollNumber || null,
            status: mapStudentStatusToEnrollmentStatus(st.status || 'Active'),
            isDraft: false,
            decision: 'NEW_ADMISSION',
            allocationStrategy: 'DIRECT',
            decidedById: actorId,
            decidedAt: now,
            confirmedById: actorId,
            confirmedAt: now
          },
          update: {
            classId: tp.classId || null,
            sectionId: tp.sectionId || null,
            rollNumber: tp.rollNumber || null,
            status: mapStudentStatusToEnrollmentStatus(st.status || 'Active')
          }
        });
      }
      await syncStudentModuleSetupState(schoolId, targetYear.id, tx);
    }

    // Batch Invoice Synchronization for newly created students in the Current academic year only
    if (isCurrentYearTarget && newlyCreatedStudents.length > 0 && feeStructureMap.size > 0) {
      const invoicePayloads = [];
      for (const st of newlyCreatedStudents) {
        if (!st.classId) continue;
        const matchingStructures = feeStructureMap.get(st.classId) || [];
        for (const fs of matchingStructures) {
          invoicePayloads.push({
            schoolId,
            studentId: st.id,
            feeStructureId: fs.id,
            collectionPeriodId: fs.collectionPeriodId || null,
            feeName: fs.name,
            amount: fs.amount,
            dueDate: fs.dueDate,
            status: 'Pending',
            customData: fs.customData ?? null
          });
        }
      }

      if (invoicePayloads.length > 0) {
        await tx.invoice.createMany({
          data: invoicePayloads,
          skipDuplicates: true
        });
      }
    }
  }, { timeout: 30000, maxWait: 10000 });

  // Canonical non-blocking AuditLog
  createAuditLog({
    schoolId,
    entityType: 'Student',
    entityId: schoolId,
    actionPerformed: `BULK_IMPORT_STUDENTS: ${createdCount} created, ${updatedCount} updated`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      createdCount,
      updatedCount,
      failedCount: errors.length
    }
  }).catch(() => { });

  return {
    success: true,
    totalProcessed: resultStudents.length,
    createdCount,
    updatedCount,
    failedCount: errors.length,
    students: resultStudents,
    errors
  };
}