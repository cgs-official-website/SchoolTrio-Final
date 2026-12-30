import * as assessmentRepository from './assessment.repository.js';
import { getClassTeacherUnits } from '../classes/class.service.js';
import { findChildrenByParentUserId } from '../parents/parent.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  NotFoundError,
  ConflictError,
  ForbiddenError,
  TenantAccessError
} from '../../utils/app-error.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { parsePagination, buildPaginationMetadata } from '../../utils/pagination.js';
import { logger } from '../../utils/logger.js';
import { prisma } from '../../database/prisma.client.js';
import {
  isTeacherActor, getTeacherScope, getAssessmentAccess, buildScopeFilter, summarizeClasses
} from '../../utils/teacher-scope.js';
import { assertAssessmentWritable, assertAssessmentInputWritable } from '../academic-years/academic-year.service.js';

/**
 * Assessment Service
 * Business logic for formative, continuous, and exam-linked assessments,
 * including class-based teacher authorization, deletion safety, and audit tracking.
 */

function withCreatorMeta(assessment) {
  if (!assessment) return assessment;
  const createdByName =
    assessment.createdBy?.staffProfile?.name ||
    assessment.createdBy?.email ||
    null;
  return { ...assessment, createdByName };
}

// Class teachers get full control inside the class/section they head
const withClassTeacherEdit = (access) => ({
  ...access,
  canEdit: Boolean(access.canEdit || access.isClassTeacher)
});

const isAssessmentCreator = (assessment, actor) => {
  const uid = actor ? (actor.id || actor.userId) : null;
  return Boolean(uid && assessment?.createdById === uid);
};

const canDeleteAssessment = (assessment, actor) =>
  assessment?.createdById
    ? isAssessmentCreator(assessment, actor)
    : !isTeacherActor(actor);

async function logAssessmentAudit(schoolId, actor, actionPerformed, entityId, modifiedFields) {
  try {
    const userId = actor ? (actor.id || actor.userId) : null;
    const userName = actor?.staffProfile?.name || actor?.email || null;
    if (!userId && !userName) return;
    await createAuditLog({
      schoolId,
      entityType: 'Assessment',
      entityId,
      actionPerformed,
      userName: userName || 'System',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields
    });
  } catch (auditErr) {
    logger.warn({ msg: '[AUDIT LOG WARNING] Failed to record assessment audit log', error: auditErr.message });
  }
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
  const joinedClassIds = Array.isArray(profile.sectionClassTeacherLinks)
    ? profile.sectionClassTeacherLinks.map(l => l.section?.classId).filter(Boolean)
    : [];
  const list = [
    profile.assignedClassId,
    assignments.assignedClassId,
    ...joinedClassIds,
    ...(Array.isArray(assignments.assignedSectionIds) ? assignments.assignedSectionIds : []),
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
  if (Array.isArray(profile.customData?.assignments?.assignedSectionIds) && profile.customData.assignments.assignedSectionIds.includes(classId)) return true;
  if (Array.isArray(profile.headedClasses) && profile.headedClasses.some(c => c.id === classId)) return true;
  if (Array.isArray(profile.sectionClassTeacherLinks) && profile.sectionClassTeacherLinks.some(l => l.section?.classId === classId || l.sectionId === classId)) return true;
  return false;
}

/**
 * Verifies whether an authenticated user is authorized to manage assessments for a specific class/subject.
 * Teachers are restricted strictly to their assigned class or subjects.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} classId - Class UUID
 * @param {Object} actor - Authenticated user identity ({ id, userId, systemRole, role })
 * @param {string|null} [subjectId=null] - Optional subject UUID
 */
async function authorizeTeacherEdit(schoolId, { classId, sectionId = null, subjectId = null }, actor) {
  if (!isTeacherActor(actor)) return;
  const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
  if (!scope) throw new ForbiddenError('Staff profile not found for authenticated teacher');
  const access = getAssessmentAccess(scope, { classId, sectionId, subjectId });
  if (!access.canEdit && !access.isClassTeacher) {
    throw new ForbiddenError('You can only manage assessments for the classes and subjects you teach or lead.');
  }
}

/**
 * Lists assessments with pagination, search, and filtering.
 * Enforces subject teacher vs class teacher visibility rules:
 * - Subject teacher only: only their assigned subjects are visible; other subjects are hidden.
 * - Class teacher: can view all assessments/subjects of their class students.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {Object} query - Query parameters (classId, examId, subjectId, search, date, page, limit, sort, order)
 * @param {Object} actor - Authenticated user identity
 * @returns {Promise<{ assessments: Array<Object>, pagination: Object }>}
 */
export async function listAssessments(schoolId, query = {}, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list assessments');
  }

  // If teacher, enforce assigned class filter & subject visibility
  const role = actor ? (actor.systemRole || actor.role || '').toUpperCase() : '';
  let effectiveClassId = query.classId;
  let effectiveSubjectId = query.subjectId;

  let scope = null;
  let scopeFilter = null;
  const classTeacherOnly = query.classTeacherOnly === true || query.classTeacherOnly === 'true';
  if (isTeacherActor(actor)) {
    scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    if (classTeacherOnly) {
      const headedUnits = await getClassTeacherUnits(schoolId, actor.id || actor.userId);
      if (headedUnits.length === 0) {
        throw new ForbiddenError('Teachers can only access performance assessments for sections they are class teacher of');
      }
      if (query.classId || query.sectionId) {
        const matchesHeadedTarget = headedUnits.some(
          (u) =>
            (!query.classId || u.classId === query.classId) &&
            (!query.sectionId || !u.sectionId || u.sectionId === query.sectionId)
        );
        if (!matchesHeadedTarget) {
          throw new ForbiddenError('Teachers can only access performance assessments for sections they are class teacher of');
        }
      }
      scopeFilter = buildScopeFilter({ headedUnits, teachingUnits: [] });
    } else {
      scopeFilter = scope ? buildScopeFilter(scope) : null;
      if (!scopeFilter) {
        return { assessments: [], pagination: buildPaginationMetadata(0, 1, 20) };
      }
      if (query.classId && !getAssessmentAccess(scope, { classId: query.classId }).canView) {
        throw new ForbiddenError('Teachers can only access assessments for classes assigned to them');
      }
    }
  }

  // If parent, restrict to classes where parent has an active linked child
  if (role === SYSTEM_ROLES.PARENT || role === 'PARENT') {
    const userId = actor.id || actor.userId;
    const childrenLinks = await findChildrenByParentUserId(userId, schoolId);
    if (!childrenLinks || childrenLinks.length === 0) {
      return {
        assessments: [],
        pagination: buildPaginationMetadata(0, 1, 20)
      };
    }

    const linkedClassIds = [...new Set(childrenLinks.map(c => c.student?.classId).filter(Boolean))];
    if (linkedClassIds.length === 0) {
      return {
        assessments: [],
        pagination: buildPaginationMetadata(0, 1, 20)
      };
    }

    if (query.classId) {
      if (!linkedClassIds.includes(query.classId)) {
        throw new ForbiddenError('Access denied: You do not have a linked student in this class');
      }
      effectiveClassId = query.classId;
    } else {
      effectiveClassId = { in: linkedClassIds };
    }
  }

  const paginationParams = parsePagination(query, {
    defaultSort: 'createdAt',
    defaultOrder: 'desc'
  });

  const isStudentOrParent = role === SYSTEM_ROLES.PARENT || role === 'PARENT' || role === SYSTEM_ROLES.STUDENT || role === 'STUDENT';
  if (isStudentOrParent && query.examId) {
    const exam = await prisma.examination.findFirst({
      where: {
        id: query.examId,
        schoolId,
        status: { in: ['PUBLISHED', 'FINALIZED'] }
      }
    });
    if (!exam) {
      return {
        assessments: [],
        pagination: buildPaginationMetadata(0, paginationParams.page, paginationParams.limit)
      };
    }
  }

  const filterOptions = {
    classId: effectiveClassId,
    sectionId: query.sectionId,
    examId: query.examId,
    subjectId: effectiveSubjectId,
    search: query.search ? query.search.trim() : undefined,
    date: query.date,
    publishedExamsOnly: isStudentOrParent || isTeacherActor(actor),
    scopeFilter,
    yearScope: query.yearScope || null
  };

  const paginationOptions = {
    page: paginationParams.page,
    limit: paginationParams.limit,
    skip: paginationParams.skip,
    sort: paginationParams.sort,
    order: paginationParams.order
  };

  const result = await assessmentRepository.findAssessments(schoolId, filterOptions, paginationOptions);
  const pagination = buildPaginationMetadata(result.total, paginationParams.page, paginationParams.limit);

  const items = result.items.map((a) => ({
    ...withCreatorMeta(a),
    access: {
      ...(scope
        ? withClassTeacherEdit(getAssessmentAccess(scope, a))
        : { canEdit: !isStudentOrParent, isClassTeacher: false, canView: true }),
      canDelete: !isStudentOrParent && canDeleteAssessment(a, actor)
    }
  }));
  return { assessments: items, pagination };
}
/**
 * Retrieves a single assessment record by ID.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} id - Assessment UUID
 * @param {Object} actor - Authenticated user identity
 * @returns {Promise<Object>}
 */
export async function getAssessmentById(schoolId, id, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to get assessment');
  }

  const assessment = await assessmentRepository.findAssessmentById(schoolId, id);
  if (!assessment) {
    throw new NotFoundError(`Assessment with ID '${id}' not found`);
  }

  if (actor) {
    const role = (actor.systemRole || actor.role || '').toUpperCase();
    if (role === SYSTEM_ROLES.TEACHER || role === 'TEACHER') {
      if (isTeacherActor(actor)) {
        const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
        if (!scope || !getAssessmentAccess(scope, assessment).canView) {
          throw new ForbiddenError('You are not authorized to view this assessment');
        }
      }
    }
    if (role === SYSTEM_ROLES.PARENT || role === 'PARENT') {
      const userId = actor.id || actor.userId;
      const childrenLinks = await findChildrenByParentUserId(userId, schoolId);
      const linkedClassIds = (childrenLinks || []).map(c => c.student?.classId).filter(Boolean);
      if (!linkedClassIds.includes(assessment.classId)) {
        throw new ForbiddenError('Access denied: You do not have a linked student in this assessment\'s class');
      }
    }
  }

  return withCreatorMeta(assessment);
}

/**
 * Creates a new assessment record.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {Object} data - Assessment data (title, classId, totalMarks, passingMarks, date, examId, subjectId)
 * @param {Object} actor - Authenticated user identity for authorization and audit
 * @returns {Promise<Object>}
 */
export async function createAssessment(schoolId, data, actor = null) {
  await assertAssessmentInputWritable(schoolId, data);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create assessment');
  }

  // 1. Authorize class access for teachers
  await authorizeTeacherEdit(
    schoolId,
    { classId: data.classId, sectionId: data.sectionId || null, subjectId: data.subjectId || null },
    actor
  );
  // 2. Verify Class exists and belongs to school
  const classObj = await assessmentRepository.verifyClassExists(schoolId, data.classId);
  if (!classObj) {
    throw new NotFoundError(`Class with ID '${data.classId}' not found`);
  }

  if (data.sectionId) {
    const sectionObj = await assessmentRepository.verifySectionExists(schoolId, data.classId, data.sectionId);
    if (!sectionObj) {
      throw new NotFoundError(`Section with ID '${data.sectionId}' not found in this class`);
    }
  }

  // 3. Verify Examination exists if examId is supplied
  if (data.examId) {
    const examObj = await assessmentRepository.verifyExamExists(schoolId, data.examId);
    if (!examObj) {
      throw new NotFoundError(`Examination with ID '${data.examId}' not found`);
    }
    if (examObj.classId && examObj.classId !== data.classId) {
      throw new ConflictError('This exam belongs to a different class');
    }
    if (examObj.sectionId && examObj.sectionId !== (data.sectionId || null)) {
      throw new ConflictError('This exam belongs to a different section');
    }
  }

  // 4. Verify Subject exists if subjectId is supplied
  if (data.subjectId) {
    const subjectObj = await assessmentRepository.verifySubjectExists(schoolId, data.subjectId);
    if (!subjectObj) {
      throw new NotFoundError(`Subject with ID '${data.subjectId}' not found`);
    }
  }

  // 5. Create Assessment
  const createdById = actor ? (actor.id || actor.userId || null) : null;
  const assessment = await assessmentRepository.createAssessment(schoolId, {
    title: data.title.trim(),
    classId: data.classId,
    sectionId: data.sectionId || null,
    totalMarks: data.totalMarks,
    passingMarks: data.passingMarks !== undefined ? data.passingMarks : null,
    date: data.date || null,
    examId: data.examId || null,
    subjectId: data.subjectId || null,
    createdById
  });

  // 6. Non-blocking Audit Logging
  await logAssessmentAudit(schoolId, actor, 'CREATE_ASSESSMENT', assessment.id, {
    title: assessment.title,
    classId: assessment.classId,
    totalMarks: assessment.totalMarks,
    examId: assessment.examId,
    subjectId: assessment.subjectId
  });

  return withCreatorMeta(assessment);
}

/**
 * Updates an existing assessment record.
 * Protects historical marks by preventing mutation of totalMarks or references if grades are recorded.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} id - Assessment UUID
 * @param {Object} data - Partial assessment attributes to update
 * @param {Object} actor - Authenticated user identity
 * @returns {Promise<Object>}
 */
export async function updateAssessment(schoolId, id, data, actor = null) {
  await assertAssessmentWritable(schoolId, id);
  if (data.examId || data.date) await assertAssessmentInputWritable(schoolId, data);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update assessment');
  }

  const existing = await assessmentRepository.findAssessmentById(schoolId, id);
  if (!existing) {
    throw new NotFoundError(`Assessment with ID '${id}' not found`);
  }

  // Authorize teacher access
  await authorizeTeacherEdit(schoolId, existing, actor);
  if (data.subjectId) {
    await authorizeTeacherEdit(
      schoolId,
      { classId: existing.classId, sectionId: existing.sectionId, subjectId: data.subjectId },
      actor
    );
  }

  // Safety check: if grades exist, block changes to totalMarks, examId, subjectId
  const gradesCount = await assessmentRepository.countAssessmentGrades(schoolId, id);
  if (gradesCount > 0) {
    if (data.totalMarks !== undefined && Number(data.totalMarks) !== Number(existing.totalMarks)) {
      throw new ConflictError(
        `Cannot modify totalMarks for assessment '${existing.title}': ${gradesCount} student mark(s) already recorded`
      );
    }
    if (data.examId !== undefined && data.examId !== existing.examId) {
      throw new ConflictError(
        `Cannot reassign examination link for assessment '${existing.title}': grades already recorded`
      );
    }
    if (data.subjectId !== undefined && data.subjectId !== existing.subjectId) {
      throw new ConflictError(
        `Cannot reassign subject link for assessment '${existing.title}': grades already recorded`
      );
    }
  }

  // Verify Exam if updated
  if (data.examId && data.examId !== existing.examId) {
    const examObj = await assessmentRepository.verifyExamExists(schoolId, data.examId);
    if (!examObj) {
      throw new NotFoundError(`Examination with ID '${data.examId}' not found`);
    }
  }

  // Verify Subject if updated
  if (data.subjectId && data.subjectId !== existing.subjectId) {
    const subjectObj = await assessmentRepository.verifySubjectExists(schoolId, data.subjectId);
    if (!subjectObj) {
      throw new NotFoundError(`Subject with ID '${data.subjectId}' not found`);
    }
  }

  const updatePayload = {};
  if (data.title !== undefined) updatePayload.title = data.title.trim();
  if (data.totalMarks !== undefined) updatePayload.totalMarks = data.totalMarks;
  if (data.passingMarks !== undefined) updatePayload.passingMarks = data.passingMarks;
  if (data.date !== undefined) updatePayload.date = data.date;
  if (data.examId !== undefined) updatePayload.examId = data.examId;
  if (data.subjectId !== undefined) updatePayload.subjectId = data.subjectId;

  const updatedAssessment = await assessmentRepository.updateAssessment(schoolId, id, updatePayload);

  // Non-blocking Audit Logging
  await logAssessmentAudit(schoolId, actor, 'UPDATE_ASSESSMENT', updatedAssessment.id, {
    updatedFields: Object.keys(updatePayload),
    title: updatedAssessment.title
  });

  return withCreatorMeta(updatedAssessment);
}

/**
 * Deletes an assessment record safely.
 * Blocks deletion with 409 Conflict if any student grades are recorded.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} id - Assessment UUID
 * @param {Object} actor - Authenticated user identity
 * @returns {Promise<{ message: string, id: string }>}
 */
export async function deleteAssessment(schoolId, id, actor = null) {
  await assertAssessmentWritable(schoolId, id);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete assessment');
  }

  const existing = await assessmentRepository.findAssessmentById(schoolId, id);
  if (!existing) {
    throw new NotFoundError(`Assessment with ID '${id}' not found`);
  }

  // Authorize teacher access
  await authorizeTeacherEdit(schoolId, existing, actor);
  if (!canDeleteAssessment(existing, actor)) {
    throw new ForbiddenError('Only the person who created this assessment can delete it.');
  }
  // Safety check: ensure no student grades are recorded
  const gradesCount = await assessmentRepository.countAssessmentGrades(schoolId, id);
  if (gradesCount > 0) {
    throw new ConflictError(
      `Cannot delete assessment '${existing.title}': ${gradesCount} student mark(s) are recorded for this assessment`
    );
  }

  await assessmentRepository.deleteAssessment(schoolId, id);

  // Non-blocking Audit Logging
  await logAssessmentAudit(schoolId, actor, 'DELETE_ASSESSMENT', id, {
    title: existing.title,
    classId: existing.classId,
    totalMarks: existing.totalMarks
  });

  return {
    message: 'Assessment deleted successfully',
    id
  };
}

export async function getMyAssessmentScope(schoolId, actor = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const classSelect = {
    id: true,
    name: true,
    gradeLevel: true,
    sections: { select: { id: true, name: true }, orderBy: { name: 'asc' } }
  };
  const orderBy = [{ gradeLevel: 'asc' }, { name: 'asc' }];
  const matches = (u, classId, sectionId) =>
    u.classId === classId && (!u.sectionId || !sectionId || u.sectionId === sectionId);

  let classes;
  let scope = null;

  if (!isTeacherActor(actor)) {
    classes = await prisma.class.findMany({ where: { schoolId }, select: classSelect, orderBy });
  } else {
    scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    if (!scope) return { scoped: true, units: [] };
    const classIds = [...new Set([
      ...scope.headedUnits.map((u) => u.classId),
      ...scope.teachingUnits.map((u) => u.classId)
    ])];
    classes = await prisma.class.findMany({
      where: { schoolId, id: { in: classIds } }, select: classSelect, orderBy
    });
  }

  const units = [];
  for (const c of classes) {
    const sections = c.sections.length ? c.sections : [{ id: null, name: null }];
    for (const s of sections) {
      const sectionId = s.id;
      let isClassTeacher = false;
      let canEnterMarks = true;
      let teachingSubjectIds = null;

      if (scope) {
        const headed = scope.headedUnits.some((u) => matches(u, c.id, sectionId));
        const teaching = scope.teachingUnits.filter((u) => matches(u, c.id, sectionId));
        if (!headed && teaching.length === 0) continue;
        isClassTeacher = headed;
        canEnterMarks = headed || teaching.length > 0;
        teachingSubjectIds = headed || teaching.some((u) => !u.subjectId)
          ? null
          : [...new Set(teaching.map((u) => u.subjectId))];
      }

      units.push({
        id: `${c.id}:${sectionId || 'all'}`,
        classId: c.id,
        sectionId,
        className: c.name,
        sectionName: s.name,
        gradeLevel: c.gradeLevel,
        isClassTeacher,
        canEnterMarks,
        teachingSubjectIds
      });
    }
  }

  return { scoped: Boolean(scope), units };
}
