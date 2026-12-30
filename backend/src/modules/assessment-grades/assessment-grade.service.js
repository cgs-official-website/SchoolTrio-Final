import * as assessmentGradeRepository from './assessment-grade.repository.js';
import { getClassTeacherUnits } from '../classes/class.service.js';
import { prisma } from '../../database/prisma.client.js';
import { realtimeService } from '../../services/realtime.service.js';
import { findParentByUserId, findParentStudentLink } from '../parents/parent.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import {
  NotFoundError,
  ValidationError,
  ConflictError,
  ForbiddenError,
  TenantAccessError
} from '../../utils/app-error.js';
import { parsePagination, buildPaginationMetadata } from '../../utils/pagination.js';
import { logger } from '../../utils/logger.js';
import { isTeacherActor, getTeacherScope, getAssessmentAccess } from '../../utils/teacher-scope.js';
import { assertAssessmentWritable, findYearForDate, ensureCurrentYear } from '../academic-years/academic-year.service.js';
import {
  notifyUsers,
  parentUserIdsForStudent,
  parentUserIdsForStudents
} from '../notifications/notifications.helpers.js';

/**
 * Assessment Grade Service
 * Core business domain logic for recording, updating, bulk-saving, and clearing student marks.
 */

/**
 * Returns the IDs of students who belong to the assessment's class. Membership is either the
 * student profile's classId or a confirmed enrollment in that class for the assessment's
 * academic year (the source the class roster is built from).
 */
async function findAssessmentClassMemberIds(schoolId, assessment, students, tx = prisma) {
  const memberIds = new Set(students.filter((s) => s.classId === assessment.classId).map((s) => s.id));
  const otherIds = students.filter((s) => !memberIds.has(s.id)).map((s) => s.id);
  if (otherIds.length === 0 || !tx.studentAcademicYearEnrollment?.findMany) return memberIds;

  const exam = assessment.examId
    ? await tx.examination.findFirst({
      where: { id: assessment.examId, schoolId },
      select: { academicYearId: true }
    })
    : null;
  const yearId = exam?.academicYearId
    || (assessment.date ? (await findYearForDate(schoolId, assessment.date, tx))?.id : null)
    || (await ensureCurrentYear(schoolId, tx))?.id;
  if (!yearId) return memberIds;

  const enrollments = await tx.studentAcademicYearEnrollment.findMany({
    where: {
      schoolId,
      academicYearId: yearId,
      classId: assessment.classId,
      studentId: { in: otherIds },
      isDraft: false
    },
    select: { studentId: true }
  });
  enrollments.forEach((e) => memberIds.add(e.studentId));
  return memberIds;
}

/**
 * Helper to serialize Decimal and numerical values cleanly.
 *
 * @param {Object} grade - AssessmentGrade database record
 * @returns {Object}
 */
export function serializeGrade(grade) {
  if (!grade) return null;
  let componentMarks = null;
  let cleanRemarks = grade.remarks || null;

  if (grade.remarks && typeof grade.remarks === 'string' && grade.remarks.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(grade.remarks);
      if (parsed && typeof parsed === 'object') {
        if (parsed.componentMarks && typeof parsed.componentMarks === 'object') {
          componentMarks = parsed.componentMarks;
        }
        cleanRemarks = parsed.note !== undefined ? parsed.note : null;
      }
    } catch (_e) {
      // plain text fallback
    }
  }

  return {
    id: grade.id,
    schoolId: grade.schoolId,
    assessmentId: grade.assessmentId,
    studentId: grade.studentId,
    marksObtained: grade.marksObtained !== null && grade.marksObtained !== undefined ? Number(grade.marksObtained) : 0,
    componentMarks,
    isAbsent: Boolean(grade.isAbsent),
    isExempt: Boolean(grade.isExempt),
    grade: grade.grade || null,
    remarks: cleanRemarks,
    enteredById: grade.enteredById || null,
    enteredByName: grade.enteredByName || null,
    createdAt: grade.createdAt,
    updatedAt: grade.updatedAt,
    student: grade.student
      ? {
        id: grade.student.id,
        firstName: grade.student.firstName,
        lastName: grade.student.lastName || null,
        admissionNumber: grade.student.admissionNumber,
        rollNumber: grade.student.rollNumber || null
      }
      : undefined
  };
}

/**
 * Helper to get assigned subject IDs for a teacher profile.
 */
export function getTeacherAssignedSubjectIds(profile) {
  if (!profile) return [];
  const custom = profile.customData || {};
  const assignments = custom.assignments || {};
  const list = [
    ...(Array.isArray(assignments.assignedSubjectIds) ? assignments.assignedSubjectIds : []),
    ...(Array.isArray(custom.assignedSubjectIds) ? custom.assignedSubjectIds : []),
    ...(Array.isArray(profile.assignedSubjectIds) ? profile.assignedSubjectIds : [])
  ];
  return [...new Set(list.filter(Boolean))];
}

/**
 * Helper to get assigned class IDs for a teacher profile.
 */
export function getTeacherAssignedClassIds(profile) {
  if (!profile) return [];
  const custom = profile.customData || {};
  const assignments = custom.assignments || {};
  const list = [
    profile.assignedClassId,
    assignments.assignedClassId,
    ...(Array.isArray(assignments.subjectClassIds) ? assignments.subjectClassIds : []),
    ...(Array.isArray(custom.subjectClassIds) ? custom.subjectClassIds : []),
    ...(Array.isArray(profile.subjectClassIds) ? profile.subjectClassIds : [])
  ];
  return [...new Set(list.filter(Boolean))];
}

/**
 * Checks whether a teacher is the class teacher for a specific class.
 */
export function isClassTeacherOf(profile, classId) {
  if (!profile || !classId) return false;
  if (profile.assignedClassId === classId) return true;
  if (profile.customData?.assignments?.assignedClassId === classId) return true;
  if (Array.isArray(profile.headedClasses) && profile.headedClasses.some(c => c.id === classId)) return true;
  return false;
}

/**
 * Resolves who is saving marks, for the "entered by" record.
 */
async function resolveEnteredBy(schoolId, actor) {
  const userId = actor ? (actor.id || actor.userId) : null;
  if (!userId) return { enteredById: null, enteredByName: null };
  let name = actor.staffProfile?.name || null;
  if (!name) {
    const profile = await assessmentGradeRepository.findStaffProfileByUserId(schoolId, userId);
    name = profile?.name || null;
  }
  return {
    enteredById: userId,
    enteredByName: (name || actor.email || null)?.slice(0, 200) || null
  };
}

/**
 * Verifies that the authenticated teacher is authorized to READ/VIEW marks for an assessment.
 * - Class teacher: can view all marks/subjects of their class students.
 * - Subject teacher: can view marks for their assigned subject.
 */
async function authorizeTeacherGradeReadAccess(
  schoolId,
  classId,
  subjectId,
  sectionId,
  actor,
  { classTeacherOnly = false, targetSectionId = null } = {}
) {
  if (!isTeacherActor(actor)) return null;
  const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
  if (!scope) throw new ForbiddenError('Staff profile not found for authenticated teacher');
  if (classTeacherOnly) {
    const effectiveSectionId = targetSectionId || sectionId || null;
    const headedUnits = await getClassTeacherUnits(schoolId, actor.id || actor.userId);
    const isClassTeacher = headedUnits.some(
      (u) => u.classId === classId && (!u.sectionId || !effectiveSectionId || u.sectionId === effectiveSectionId)
    );
    if (!isClassTeacher) {
      throw new ForbiddenError('Teachers can only view performance grades for sections they are class teacher of');
    }
    return { ...scope, headedUnits };
  }
  if (!getAssessmentAccess(scope, { classId, sectionId, subjectId }).canView) {
    throw new ForbiddenError('You are only authorized to view marks for classes you teach or lead');
  }
  return scope;
}

/**
 * Verifies that the authenticated teacher is authorized to UPDATE/MUTATE marks for an assessment.
 * - Subject teacher: can update marks for their assigned subject.
 * - Class teacher: can update marks for every subject in the class/section they head.
 */
async function authorizeTeacherGradeMutationAccess(schoolId, classId, subjectId, sectionId, actor) {
  if (!isTeacherActor(actor)) return;
  const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
  if (!scope) throw new ForbiddenError('Staff profile not found for authenticated teacher');
  const access = getAssessmentAccess(scope, { classId, sectionId, subjectId });
  if (!access.canEdit && !access.isClassTeacher) {
    throw new ForbiddenError('You are only authorized to enter marks for subjects and classes assigned to you');
  }
}

/**
 * Lists all student grades recorded for an assessment.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {Object} [query={}] - Query filters and pagination
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<{ grades: Array<Object>, pagination: Object }>}
 */
export async function listAssessmentGrades(schoolId, assessmentId, query = {}, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list grades');
  }

  const assessment = await assessmentGradeRepository.findAssessmentForGradeOperation(schoolId, assessmentId);
  if (!assessment) {
    throw new NotFoundError(`Assessment with ID '${assessmentId}' not found`);
  }

  const classTeacherOnly = query.classTeacherOnly === true || query.classTeacherOnly === 'true';
  const scope = await authorizeTeacherGradeReadAccess(
    schoolId,
    assessment.classId,
    assessment.subjectId,
    assessment.sectionId,
    actor,
    { classTeacherOnly, targetSectionId: query.sectionId || null }
  );

  let scopedSectionIds;
  if (classTeacherOnly && scope && !query.sectionId && !assessment.sectionId) {
    const matching = (scope.headedUnits || []).filter((u) => u.classId === assessment.classId);
    const hasWholeClass = matching.some((u) => !u.sectionId);
    if (!hasWholeClass) {
      scopedSectionIds = matching.map((u) => u.sectionId).filter(Boolean);
    }
  }

  const paginationParams = parsePagination(query, {
    defaultSort: 'createdAt',
    defaultOrder: 'asc'
  });

  const options = {
    search: query.search ? query.search.trim() : undefined,
    sectionId: query.sectionId || undefined,
    sectionIds: scopedSectionIds,
    page: paginationParams.page,
    limit: paginationParams.limit,
    skip: paginationParams.skip,
    sort: paginationParams.sort,
    order: paginationParams.order
  };

  const result = await assessmentGradeRepository.findGradesByAssessment(schoolId, assessmentId, options);
  const pagination = buildPaginationMetadata(result.total, paginationParams.page, paginationParams.limit);

  return {
    grades: result.items.map(serializeGrade),
    pagination
  };
}

/**
 * Retrieves a single student's recorded grade for an assessment.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<Object>}
 */
export async function getAssessmentGrade(schoolId, assessmentId, studentId, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to get grade');
  }

  const assessment = await assessmentGradeRepository.findAssessmentForGradeOperation(schoolId, assessmentId);
  if (!assessment) {
    throw new NotFoundError(`Assessment with ID '${assessmentId}' not found`);
  }

  if (actor) {
    const role = (actor.systemRole || actor.role || '').toUpperCase();

    // Teacher authorization: Must be assigned to assessment subject or be class teacher for the class
    if (role === SYSTEM_ROLES.TEACHER || role === 'TEACHER') {
      await authorizeTeacherGradeReadAccess(schoolId, assessment.classId, assessment.subjectId, assessment.sectionId, actor);
    }

    // Parent authorization: Must have active ParentStudentLink to student, and student must be in assessment class
    if (role === SYSTEM_ROLES.PARENT || role === 'PARENT') {
      const userId = actor.id || actor.userId;
      const parentProfile = await findParentByUserId(userId);
      if (!parentProfile) {
        throw new ForbiddenError('Parent profile not found');
      }

      const link = await findParentStudentLink(schoolId, studentId, parentProfile.id);
      if (!link) {
        throw new ForbiddenError('Access denied: You are not linked to this student');
      }

      const student = await assessmentGradeRepository.findStudentForGradeOperation(schoolId, studentId);
      if (!student || !(await findAssessmentClassMemberIds(schoolId, assessment, [student])).has(student.id)) {
        throw new ForbiddenError('Access denied: Assessment does not belong to the student\'s class');
      }
    }

    // Student authorization: Must be own studentId
    if (role === SYSTEM_ROLES.STUDENT || role === 'STUDENT') {
      const actorStudentId = actor.studentId || actor.id;
      if (actorStudentId !== studentId) {
        throw new ForbiddenError('Access denied: Students can only view their own grades');
      }
    }

    // Exam publication status check for parents and students
    if ((role === SYSTEM_ROLES.PARENT || role === 'PARENT' || role === SYSTEM_ROLES.STUDENT || role === 'STUDENT') && assessment.examId) {
      const exam = await prisma.examination.findFirst({
        where: { id: assessment.examId, schoolId },
        select: { status: true }
      });
      if (exam && exam.status === 'DRAFT') {
        throw new ForbiddenError('Results for this examination have not yet been published');
      }
    }
  }

  const grade = await assessmentGradeRepository.findGrade(schoolId, assessmentId, studentId);
  if (!grade) {
    throw new NotFoundError(`Grade record not found for student '${studentId}' on assessment '${assessmentId}'`);
  }

  return serializeGrade(grade);
}

/**
 * Retrieves all recorded assessment grades for a student in a single batch query.
 * Enforces the same parent, student, teacher, and exam publication rules as getAssessmentGrade.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [query={}] - Optional filters ({ classId, limit })
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<Array<Object>>}
 */
export async function listStudentAssessmentGrades(schoolId, studentId, query = {}, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list student grades');
  }

  const role = actor ? (actor.systemRole || actor.role || '').toUpperCase() : '';
  const isParent = role === SYSTEM_ROLES.PARENT || role === 'PARENT';
  const isStudent = role === SYSTEM_ROLES.STUDENT || role === 'STUDENT';

  if (isParent) {
    const userId = actor.id || actor.userId;
    const parentProfile = await findParentByUserId(userId);
    if (!parentProfile) {
      throw new ForbiddenError('Parent profile not found');
    }

    const link = await findParentStudentLink(schoolId, studentId, parentProfile.id);
    if (!link) {
      throw new ForbiddenError('Access denied: You are not linked to this student');
    }
  }

  if (isStudent) {
    const actorStudentId = actor.studentId || actor.id;
    if (actorStudentId !== studentId) {
      throw new ForbiddenError('Access denied: Students can only view their own grades');
    }
  }

  let teacherScope = null;
  if (isTeacherActor(actor)) {
    teacherScope = await getTeacherScope(schoolId, actor.id || actor.userId);
    if (!teacherScope) {
      throw new ForbiddenError('Staff profile not found for authenticated teacher');
    }
  }

  const records = await assessmentGradeRepository.findGradesByStudent(schoolId, studentId, {
    classId: query.classId,
    publishedExamsOnly: isParent || isStudent,
    limit: query.limit || 100
  });

  const visibleRecords = teacherScope
    ? records.filter((g) => g.assessment && getAssessmentAccess(teacherScope, g.assessment).canView)
    : records;

  return visibleRecords.map((g) => ({
    ...serializeGrade(g),
    assessment: g.assessment
      ? {
        id: g.assessment.id,
        title: g.assessment.title,
        totalMarks: Number(g.assessment.totalMarks),
        passingMarks: g.assessment.passingMarks !== null && g.assessment.passingMarks !== undefined
          ? Number(g.assessment.passingMarks)
          : null,
        date: g.assessment.date,
        createdAt: g.assessment.createdAt,
        classId: g.assessment.classId,
        sectionId: g.assessment.sectionId,
        subjectId: g.assessment.subjectId,
        examId: g.assessment.examId
      }
      : null
  }));
}

/**
 * Creates or updates a single student's mark for an assessment.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {string} studentId - Student UUID
 * @param {Object} data - Grade attributes ({ marksObtained, remarks })
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<Object>}
 */
export async function upsertSingleGrade(schoolId, assessmentId, studentId, data, actor = null) {
  await assertAssessmentWritable(schoolId, assessmentId);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to upsert grade');
  }

  // 1. Resolve Assessment
  const assessment = await assessmentGradeRepository.findAssessmentForGradeOperation(schoolId, assessmentId);
  if (!assessment) {
    throw new NotFoundError(`Assessment with ID '${assessmentId}' not found`);
  }

  // Check lock status
  const exam = assessment.examId ? await prisma.examination.findFirst({
    where: { id: assessment.examId, schoolId }
  }) : null;

  const isLocked = assessment.status === 'LOCKED' || exam?.status === 'FINALIZED';
  const role = actor ? (actor.systemRole || actor.role || '').toUpperCase() : '';
  const isAdmin = role === SYSTEM_ROLES.SUPER_ADMIN || role === SYSTEM_ROLES.SCHOOL_ADMIN || role === 'SUPER_ADMIN' || role === 'SCHOOL_ADMIN' || role === 'ADMIN';

  if (isLocked && !isAdmin) {
    throw new ForbiddenError('Marks for this assessment/exam are locked and finalized. Only an administrator can override marks.');
  }

  if (isLocked && isAdmin && (!data.overrideReason || !data.overrideReason.trim())) {
    throw new ValidationError('An override reason is required to modify marks for a finalized/locked assessment or exam.');
  }

  // 2. Authorize Teacher class/subject mutation access (subject teacher only or authorized class teacher who is also subject teacher)
  await authorizeTeacherGradeMutationAccess(schoolId, assessment.classId, assessment.subjectId, assessment.sectionId, actor);

  // 3. Resolve Student and verify class membership
  const student = await assessmentGradeRepository.findStudentForGradeOperation(schoolId, studentId);
  if (!student) {
    throw new NotFoundError(`Student with ID '${studentId}' not found`);
  }

  if (!(await findAssessmentClassMemberIds(schoolId, assessment, [student])).has(student.id)) {
    const studentName = `${student.firstName} ${student.lastName || ''}`.trim();
    throw new ConflictError(
      `Student '${studentName}' (ID: '${studentId}') is enrolled in class '${student.classId}', not assessment class '${assessment.classId}'`
    );
  }

  // 4. Validate marks against assessment totalMarks using integer cents comparison for Decimal safety
  const isAbsent = Boolean(data.isAbsent);
  const isExempt = Boolean(data.isExempt);
  let numericMarks = isAbsent || isExempt ? 0 : Number(data.marksObtained ?? 0);
  const maxMarks = Number(assessment.totalMarks);

  // If component marks provided, validate and compute total if not explicitly provided
  if (!isAbsent && !isExempt && data.componentMarks && typeof data.componentMarks === 'object') {
    let compSum = 0;
    let hasComponents = false;
    for (const [cKey, cVal] of Object.entries(data.componentMarks)) {
      if (cVal !== null && cVal !== undefined && cVal !== '') {
        const num = Number(cVal);
        if (isNaN(num) || num < 0) {
          throw new ValidationError(`Mark for component '${cKey}' cannot be negative`);
        }
        compSum += num;
        hasComponents = true;
      }
    }
    if (hasComponents && (data.marksObtained === undefined || data.marksObtained === null || data.marksObtained === '')) {
      numericMarks = compSum;
    }
  }

  if (numericMarks < 0) {
    throw new ValidationError('Marks obtained cannot be negative');
  }

  if (Math.round(numericMarks * 100) > Math.round(maxMarks * 100)) {
    throw new ValidationError(
      `Marks obtained (${numericMarks}) exceeds assessment total marks (${maxMarks})`
    );
  }

  // Format remarks to preserve componentMarks payload
  let remarksPayload = data.remarks !== undefined ? (data.remarks && data.remarks.trim() ? data.remarks.trim() : null) : undefined;
  if (data.componentMarks && typeof data.componentMarks === 'object') {
    remarksPayload = JSON.stringify({
      componentMarks: data.componentMarks,
      note: data.remarks || null
    });
  }

  // 5. Execute atomic upsert
  const entered = await resolveEnteredBy(schoolId, actor);
  const savedGrade = await assessmentGradeRepository.upsertGrade(schoolId, assessmentId, studentId, {
    marksObtained: numericMarks,
    isAbsent,
    isExempt,
    remarks: remarksPayload,
    ...entered
  });

  // 6. Update assessment status if needed
  if (assessment.status === 'PENDING') {
    await prisma.assessment.update({
      where: { id: assessmentId },
      data: { status: 'IN_PROGRESS' }
    });
  }

  // 7. Emit real-time update to tenant school
  try {
    realtimeService.emitToSchool(schoolId, 'marks:updated', {
      assessmentId,
      examId: assessment.examId,
      classId: assessment.classId,
      studentId,
      marksObtained: numericMarks
    });
  } catch (err) {
    logger.warn({ msg: '[REALTIME EVENT WARNING] Failed to emit marks:updated', error: err.message });
  }

  // 8. Non-blocking Audit Logging
  try {
    const userId = actor ? (actor.id || actor.userId) : null;
    if (userId) {
      await createAuditLog({
        schoolId,
        userId,
        action: isLocked ? 'OVERRIDE_ASSESSMENT_GRADE' : 'UPDATE_ASSESSMENT_GRADE',
        resource: 'AssessmentGrade',
        resourceId: savedGrade.id,
        details: {
          assessmentId,
          studentId,
          marksObtained: numericMarks,
          isAbsent,
          isExempt,
          overrideReason: data.overrideReason || null,
          totalMarks: maxMarks
        }
      });
    }
  } catch (auditErr) {
    logger.warn({ msg: '[AUDIT LOG WARNING] Failed to record grade update audit log', error: auditErr.message });
  }

  if (isLocked || assessment.exam?.status === 'PUBLISHED' || !assessment.examId) {
    const parentUserIds = await parentUserIdsForStudent(schoolId, studentId);
    await notifyUsers({
      schoolId,
      userIds: parentUserIds,
      actorUserId: actor ? (actor.id || actor.userId || null) : null,
      type: 'report_card',
      classId: assessment.classId || null,
      message: `Grades updated for ${assessment.name || 'assessment'}`
    });
  }

  return serializeGrade(savedGrade);
}

/**
 * Atomically upserts an array of student marks for an assessment inside a single database transaction.
 * Partial batches are allowed. Omitted students are NEVER deleted.
 * If any single student validation fails, the entire transaction rolls back.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {Object} data - Bulk payload ({ grades: Array<{ studentId, marksObtained, remarks }>, isDraft, overrideReason })
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<{ count: number, grades: Array<Object> }>}
 */
export async function bulkUpsertGrades(schoolId, assessmentId, data, actor = null) {
  await assertAssessmentWritable(schoolId, assessmentId);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to bulk upsert grades');
  }

  if (!data || !Array.isArray(data.grades) || data.grades.length === 0) {
    throw new ValidationError('Grades array is required and must contain at least one grade entry');
  }

  // 1. Resolve Assessment
  const assessment = await assessmentGradeRepository.findAssessmentForGradeOperation(schoolId, assessmentId);
  if (!assessment) {
    throw new NotFoundError(`Assessment with ID '${assessmentId}' not found`);
  }

  // Check lock status
  const exam = assessment.examId ? await prisma.examination.findFirst({
    where: { id: assessment.examId, schoolId }
  }) : null;

  const isLocked = assessment.status === 'LOCKED' || exam?.status === 'FINALIZED';
  const role = actor ? (actor.systemRole || actor.role || '').toUpperCase() : '';
  const isAdmin = role === SYSTEM_ROLES.SUPER_ADMIN || role === SYSTEM_ROLES.SCHOOL_ADMIN || role === 'SUPER_ADMIN' || role === 'SCHOOL_ADMIN' || role === 'ADMIN';

  if (isLocked && !isAdmin) {
    throw new ForbiddenError('Marks for this assessment/exam are locked and finalized. Only an administrator can override marks.');
  }

  if (isLocked && isAdmin && (!data.overrideReason || !data.overrideReason.trim())) {
    throw new ValidationError('An override reason is required to modify marks for a finalized/locked assessment or exam.');
  }

  // 2. Authorize Teacher class/subject mutation access (subject teacher only or authorized class teacher who is also subject teacher)
  await authorizeTeacherGradeMutationAccess(schoolId, assessment.classId, assessment.subjectId, assessment.sectionId, actor);
  const entered = await resolveEnteredBy(schoolId, actor);
  const maxMarks = Number(assessment.totalMarks);

  // Check for duplicate student IDs in the same request payload to prevent accidental overwrites
  const seenStudentIds = new Set();
  for (const item of data.grades) {
    if (seenStudentIds.has(item.studentId)) {
      throw new ValidationError(`Duplicate student ID '${item.studentId}' found in bulk grades payload`);
    }
    seenStudentIds.add(item.studentId);
  }
  const studentIds = Array.from(seenStudentIds);

  // Lookups run before the transaction so they do not count against its time limit
  const students = await assessmentGradeRepository.findStudentsByIdsForGradeOperation(schoolId, studentIds);
  const memberIds = await findAssessmentClassMemberIds(schoolId, assessment, students);

  // 3. Execute atomic batch inside transaction
  const savedRecords = await assessmentGradeRepository.executeInTransaction(async (tx) => {
    // 3a. Index the referenced students
    const loadedStudentMap = new Map(students.map((s) => [s.id, s]));

    // 3b. Validate each item before writing
    for (const item of data.grades) {
      const student = loadedStudentMap.get(item.studentId);
      if (!student) {
        throw new NotFoundError(`Student with ID '${item.studentId}' not found`);
      }

      if (!memberIds.has(student.id)) {
        const studentName = `${student.firstName} ${student.lastName || ''}`.trim();
        throw new ConflictError(
          `Student '${studentName}' (ID: '${item.studentId}') does not belong to Assessment class '${assessment.classId}'`
        );
      }

      const isAbsent = Boolean(item.isAbsent);
      const isExempt = Boolean(item.isExempt);
      let numericMarks = isAbsent || isExempt ? 0 : Number(item.marksObtained ?? 0);

      // Validate componentMarks if provided
      if (!isAbsent && !isExempt && item.componentMarks && typeof item.componentMarks === 'object') {
        let compSum = 0;
        let hasComponents = false;
        for (const [cKey, cVal] of Object.entries(item.componentMarks)) {
          if (cVal !== null && cVal !== undefined && cVal !== '') {
            const num = Number(cVal);
            if (isNaN(num) || num < 0) {
              throw new ValidationError(`Mark for component '${cKey}' for student '${item.studentId}' cannot be negative`);
            }
            compSum += num;
            hasComponents = true;
          }
        }
        if (hasComponents && (item.marksObtained === undefined || item.marksObtained === null || item.marksObtained === '')) {
          numericMarks = compSum;
        }
      }

      if (numericMarks < 0) {
        throw new ValidationError(`Marks obtained for student '${item.studentId}' cannot be negative`);
      }

      if (Math.round(numericMarks * 100) > Math.round(maxMarks * 100)) {
        throw new ValidationError(
          `Marks obtained (${numericMarks}) for student '${item.studentId}' exceeds assessment total marks (${maxMarks})`
        );
      }
    }

    // 3c. Perform atomic upserts
    const results = [];
    for (const item of data.grades) {
      const isAbsent = Boolean(item.isAbsent);
      const isExempt = Boolean(item.isExempt);
      let numericMarks = isAbsent || isExempt ? 0 : Number(item.marksObtained ?? 0);

      if (!isAbsent && !isExempt && item.componentMarks && typeof item.componentMarks === 'object') {
        let compSum = 0;
        let hasComponents = false;
        for (const [, cVal] of Object.entries(item.componentMarks)) {
          if (cVal !== null && cVal !== undefined && cVal !== '') {
            const num = Number(cVal);
            if (!isNaN(num) && num >= 0) {
              compSum += num;
              hasComponents = true;
            }
          }
        }
        if (hasComponents && (item.marksObtained === undefined || item.marksObtained === null || item.marksObtained === '')) {
          numericMarks = compSum;
        }
      }

      let remarksPayload = item.remarks !== undefined ? (item.remarks && item.remarks.trim() ? item.remarks.trim() : null) : undefined;
      if (item.componentMarks && typeof item.componentMarks === 'object') {
        remarksPayload = JSON.stringify({
          componentMarks: item.componentMarks,
          note: item.remarks || null
        });
      }

      const saved = await assessmentGradeRepository.upsertGrade(
        schoolId,
        assessmentId,
        item.studentId,
        {
          marksObtained: numericMarks,
          isAbsent,
          isExempt,
          remarks: remarksPayload,
          ...entered
        },
        tx
      );
      results.push(saved);
    }

    return results;
  });

  // 4. Update assessment task status based on draft vs submit
  const newAssessmentStatus = isLocked
    ? 'LOCKED'
    : (data.isDraft ? 'IN_PROGRESS' : 'SUBMITTED');

  if (assessmentGradeRepository.updateAssessmentStatus) {
    await assessmentGradeRepository.updateAssessmentStatus(schoolId, assessmentId, newAssessmentStatus);
  }

  // 5. Emit real-time event to school
  try {
    realtimeService.emitToSchool(schoolId, 'marks:updated', {
      assessmentId,
      examId: assessment.examId,
      classId: assessment.classId,
      count: savedRecords.length,
      status: newAssessmentStatus
    });
  } catch (err) {
    logger.warn({ msg: '[REALTIME EVENT WARNING] Failed to emit marks:updated', error: err.message });
  }

  // 6. Non-blocking Audit Logging
  try {
    const userId = actor ? (actor.id || actor.userId) : null;
    if (userId) {
      await createAuditLog({
        schoolId,
        userId,
        action: isLocked ? 'OVERRIDE_ASSESSMENT_GRADES_BULK' : 'RECORD_ASSESSMENT_GRADES_BULK',
        resource: 'AssessmentGrade',
        resourceId: assessmentId,
        details: {
          assessmentId,
          gradesCount: savedRecords.length,
          totalMarks: maxMarks,
          isDraft: Boolean(data.isDraft),
          overrideReason: data.overrideReason || null
        }
      });
    }
  } catch (auditErr) {
    logger.warn({ msg: '[AUDIT LOG WARNING] Failed to record bulk grades audit log', error: auditErr.message });
  }

  if (!data.isDraft && savedRecords.length > 0) {
    const { allUserIds } = await parentUserIdsForStudents(
      schoolId,
      savedRecords.map((r) => r.studentId)
    );
    await notifyUsers({
      schoolId,
      userIds: allUserIds,
      actorUserId: actor ? (actor.id || actor?.userId || null) : null,
      type: 'report_card',
      classId: assessment.classId || null,
      message: `Assessment grades submitted for ${assessment.name || 'assessment'}`
    });
  }

  return {
    count: savedRecords.length,
    grades: savedRecords.map(serializeGrade)
  };
}

function isAdminActor(actor) {
  const role = actor ? (actor.systemRole || actor.role || '').toUpperCase() : '';
  return (
    role === SYSTEM_ROLES.SUPER_ADMIN ||
    role === SYSTEM_ROLES.SCHOOL_ADMIN ||
    role === 'SUPER_ADMIN' ||
    role === 'SCHOOL_ADMIN' ||
    role === 'ADMIN'
  );
}

async function ensureAssessmentMutableForClear(schoolId, assessment, actor) {
  const exam = assessment.examId
    ? await prisma.examination.findFirst({ where: { id: assessment.examId, schoolId } })
    : null;

  const isLocked = assessment.status === 'LOCKED' || exam?.status === 'FINALIZED';
  if (isLocked && !isAdminActor(actor)) {
    throw new ForbiddenError('Marks for this assessment/exam are locked and finalized. Only an administrator can clear marks.');
  }

  await authorizeTeacherGradeMutationAccess(
    schoolId,
    assessment.classId,
    assessment.subjectId,
    assessment.sectionId,
    actor
  );

  return { isLocked };
}

async function logGradeMutationAudit(schoolId, actor, actionPerformed, entityId, modifiedFields) {
  try {
    const userId = actor ? (actor.id || actor.userId) : null;
    const userName = actor?.staffProfile?.name || actor?.email || null;
    if (!userId && !userName) return;
    await createAuditLog({
      schoolId,
      entityType: 'AssessmentGrade',
      entityId,
      actionPerformed,
      userName: userName || 'System',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields
    });
  } catch (auditErr) {
    logger.warn({ msg: '[AUDIT LOG WARNING] Failed to record grade deletion audit log', error: auditErr.message });
  }
}

/**
 * Clears/deletes a single student's recorded grade for an assessment.
 * Resets assessment status to PENDING when no grades remain (unless locked).
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<{ message: string, assessmentId: string, studentId: string, status: string }>}
 */
export async function deleteAssessmentGrade(schoolId, assessmentId, studentId, actor = null) {
  await assertAssessmentWritable(schoolId, assessmentId);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete grade');
  }

  const assessment = await assessmentGradeRepository.findAssessmentForGradeOperation(schoolId, assessmentId);
  if (!assessment) {
    throw new NotFoundError(`Assessment with ID '${assessmentId}' not found`);
  }

  const { isLocked } = await ensureAssessmentMutableForClear(schoolId, assessment, actor);

  const existingGrade = await assessmentGradeRepository.findGrade(schoolId, assessmentId, studentId);
  if (!existingGrade) {
    throw new NotFoundError(`Grade record not found for student '${studentId}' on assessment '${assessmentId}'`);
  }

  const { remainingCount, nextStatus } = await assessmentGradeRepository.executeInTransaction(async (tx) => {
    await assessmentGradeRepository.deleteGrade(schoolId, assessmentId, studentId, tx);
    const remaining = await assessmentGradeRepository.countGradesForAssessment(schoolId, assessmentId, tx);
    let updatedStatus = assessment.status;
    if (remaining === 0 && !isLocked && assessment.status !== 'PENDING') {
      await assessmentGradeRepository.updateAssessmentStatus(schoolId, assessmentId, 'PENDING', tx);
      updatedStatus = 'PENDING';
    }
    return { remainingCount: remaining, nextStatus: updatedStatus };
  });

  try {
    realtimeService.emitToSchool(schoolId, 'marks:updated', {
      assessmentId,
      examId: assessment.examId,
      classId: assessment.classId,
      count: remainingCount,
      status: nextStatus
    });
  } catch (err) {
    logger.warn({ msg: '[REALTIME EVENT WARNING] Failed to emit marks:updated', error: err.message });
  }

  await logGradeMutationAudit(schoolId, actor, 'DELETE_ASSESSMENT_GRADE', existingGrade.id, {
    assessmentId,
    studentId,
    previousMarks: Number(existingGrade.marksObtained),
    status: nextStatus
  });

  return {
    message: 'Assessment grade cleared successfully',
    assessmentId,
    studentId,
    status: nextStatus
  };
}

/**
 * Clears/deletes all recorded student grades for an assessment and resets its status to PENDING.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<{ message: string, assessmentId: string, deletedCount: number, status: string }>}
 */
export async function clearAssessmentGrades(schoolId, assessmentId, actor = null) {
  await assertAssessmentWritable(schoolId, assessmentId);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to clear assessment marks');
  }

  const assessment = await assessmentGradeRepository.findAssessmentForGradeOperation(schoolId, assessmentId);
  if (!assessment) {
    throw new NotFoundError(`Assessment with ID '${assessmentId}' not found`);
  }

  const { isLocked } = await ensureAssessmentMutableForClear(schoolId, assessment, actor);

  const { deletedCount, nextStatus } = await assessmentGradeRepository.executeInTransaction(async (tx) => {
    const res = await assessmentGradeRepository.deleteAllGradesForAssessment(schoolId, assessmentId, tx);
    const updatedStatus = isLocked ? assessment.status : 'PENDING';
    if (!isLocked && assessment.status !== 'PENDING') {
      await assessmentGradeRepository.updateAssessmentStatus(schoolId, assessmentId, 'PENDING', tx);
    }
    return { deletedCount: res?.count || 0, nextStatus: updatedStatus };
  });

  try {
    realtimeService.emitToSchool(schoolId, 'marks:updated', {
      assessmentId,
      examId: assessment.examId,
      classId: assessment.classId,
      count: 0,
      status: nextStatus
    });
  } catch (err) {
    logger.warn({ msg: '[REALTIME EVENT WARNING] Failed to emit marks:updated', error: err.message });
  }

  await logGradeMutationAudit(schoolId, actor, 'CLEAR_ASSESSMENT_GRADES', assessmentId, {
    assessmentId,
    deletedCount,
    status: nextStatus
  });

  return {
    message: 'All assessment marks cleared successfully',
    assessmentId,
    deletedCount,
    status: nextStatus
  };
}
