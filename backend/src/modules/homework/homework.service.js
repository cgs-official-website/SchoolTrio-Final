import * as homeworkRepository from './homework.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import {
  TenantAccessError,
  NotFoundError,
  ForbiddenError,
  ValidationError
} from '../../utils/app-error.js';
import {
  isTeacherActor,
  getTeacherScope,
  getAssessmentAccess,
  buildScopeFilter
} from '../../utils/teacher-scope.js';
import { getMyAssessmentScope } from '../assessments/assessment.service.js';
import { assertDateWritable } from '../academic-years/academic-year.service.js';
import {
  notifyUsers,
  parentUserIdsForStudent,
  parentUserIdsForStudents,
  homeworkTeacherUserIds
} from '../notifications/notifications.helpers.js';

/**
 * Normalizes input attachments, remarks, and maxMarks into standard JSON storage object.
 *
 * @param {Array|Object|null} attachmentsInput - Raw attachments payload
 * @param {string|null} [remarksInput] - Explicit remarks string
 * @param {number|null} [maxMarksInput] - Explicit maxMarks number
 * @returns {Object} Structured JSON object for HomeworkAssignment.attachments
 */
export function normalizeAttachments(attachmentsInput, remarksInput, maxMarksInput) {
  let files = [];
  let remarks = remarksInput !== undefined && remarksInput !== null ? String(remarksInput).trim() : '';
  let maxMarks = maxMarksInput !== undefined && maxMarksInput !== null ? Number(maxMarksInput) : 0;

  if (attachmentsInput && typeof attachmentsInput === 'object') {
    if (Array.isArray(attachmentsInput)) {
      files = attachmentsInput;
    } else {
      if (Array.isArray(attachmentsInput.files)) {
        files = attachmentsInput.files;
      }
      if (remarksInput === undefined && attachmentsInput.remarks !== undefined) {
        remarks = String(attachmentsInput.remarks || '').trim();
      }
      if (maxMarksInput === undefined && attachmentsInput.maxMarks !== undefined) {
        maxMarks = Number(attachmentsInput.maxMarks) || 0;
      }
    }
  }

  return {
    files,
    remarks,
    maxMarks: Math.max(0, maxMarks)
  };
}

/**
 * Safely extracts files array, remarks string, and maxMarks from attachments JSON column.
 *
 * @param {Object|Array|null} attachmentsJson - Raw JSON from database
 * @returns {{ files: Array, remarks: string, maxMarks: number }}
 */
export function extractAttachmentDetails(attachmentsJson) {
  if (!attachmentsJson) {
    return { files: [], remarks: '', maxMarks: 0 };
  }

  if (Array.isArray(attachmentsJson)) {
    return { files: attachmentsJson, remarks: '', maxMarks: 0 };
  }

  if (typeof attachmentsJson === 'object') {
    return {
      files: Array.isArray(attachmentsJson.files) ? attachmentsJson.files : [],
      remarks: typeof attachmentsJson.remarks === 'string' ? attachmentsJson.remarks : '',
      maxMarks: Number(attachmentsJson.maxMarks) || 0
    };
  }

  return { files: [], remarks: '', maxMarks: 0 };
}

const withManageAccess = (access) => ({
  ...access,
  canEdit: Boolean(access.canEdit || access.isClassTeacher)
});

/**
 * Teacher authorization on class + section + subject.
 * mode 'view': class teacher (any subject) or subject teacher (own subject).
 * mode 'edit': subject teacher for that class-section-subject only.
 */
async function authorizeTeacherHomework(schoolId, { classId, sectionId = null, subjectId = null }, actor, mode = 'edit') {
  if (!actor || !isTeacherActor(actor)) return;

  const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
  if (!scope) {
    throw new ForbiddenError('Staff profile not found for authenticated teacher');
  }

  const access = getAssessmentAccess(scope, { classId, sectionId, subjectId });
  const allowed = mode === 'view' ? access.canView : (access.canEdit || access.isClassTeacher);
  if (!allowed) {
    throw new ForbiddenError(
      mode === 'view'
        ? 'You are not assigned to this class, section or subject'
        : 'You can only manage homework for the class, section and subject you teach'
    );
  }
}

/**
 * Formats a homework assignment for parent/student response with merged submission data.
 *
 * @param {Object} assignment - Raw HomeworkAssignment entity
 * @param {Object|null} submission - Raw HomeworkSubmission entity (or null if missing)
 * @returns {Object} Formatted Parent Homework DTO
 */
export function formatParentHomework(assignment, submission) {
  const { files, remarks, maxMarks } = extractAttachmentDetails(assignment.attachments);
  const todayStr = new Date().toISOString().split('T')[0];

  const subDto = submission
    ? {
        id: submission.id,
        status: submission.status,
        submittedAt: submission.status === 'Submitted' ? submission.submittedAt : null,
        grade: submission.grade || null,
        feedback: submission.feedback || null,
        updatedAt: submission.updatedAt
      }
    : {
        id: null,
        status: 'Not Started',
        submittedAt: null,
        grade: null,
        feedback: null,
        updatedAt: null
      };

  const isOverdue =
    assignment.dueDate < todayStr && subDto.status !== 'Completed' && subDto.status !== 'Submitted';

  const assignedDate = assignment.createdAt
    ? new Date(assignment.createdAt).toISOString().split('T')[0]
    : todayStr;

  return {
    id: assignment.id,
    title: assignment.title,
    description: assignment.description || null,
    subjectId: assignment.subjectId,
    subjectName: assignment.subject?.name || null,
    subjectCode: assignment.subject?.code || null,
    classId: assignment.classId,
    className: assignment.class?.name || null,
    dueDate: assignment.dueDate,
    assignedDate,
    remarks,
    maxMarks,
    attachments: files,
    submission: subDto,
    isOverdue
  };
}

/**
 * Formats a homework assignment for staff/teacher list summary response.
 *
 * @param {Object} assignment - Raw HomeworkAssignment entity
 * @returns {Object} Formatted Homework Summary DTO
/**
 * Normalizes homework submission status string to canonical value.
 *
 * @param {string|null|undefined} rawStatus - Raw status string
 * @returns {'Not Started' | 'In Progress' | 'Completed' | 'Submitted'}
 */
export function normalizeHomeworkStatus(rawStatus) {
  if (!rawStatus) return 'Not Started';
  const s = String(rawStatus).trim().toLowerCase();
  if (s === 'submitted') return 'Submitted';
  if (s === 'completed') return 'Completed';
  if (s === 'in progress' || s === 'in_progress' || s === 'inprogress') return 'In Progress';
  return 'Not Started';
}

/**
 * Formats a single homework assignment summary entity.
 *
 * @param {Object} assignment - Raw HomeworkAssignment entity
 * @returns {Object} Formatted Homework Summary DTO
 */
export function formatHomeworkSummary(assignment) {
  const { files, remarks, maxMarks } = extractAttachmentDetails(assignment.attachments);
  const submissions = assignment.submissions || [];

  let submittedCount = 0;
  let completedCount = 0;
  let inProgressCount = 0;

  for (const s of submissions) {
    const status = normalizeHomeworkStatus(s.status);
    if (status === 'Submitted') submittedCount++;
    else if (status === 'Completed') completedCount++;
    else if (status === 'In Progress') inProgressCount++;
  }

  return {
    id: assignment.id,
    title: assignment.title,
    description: assignment.description || null,
    classId: assignment.classId,
    className: assignment.class?.name || null,
    subjectId: assignment.subjectId,
    sectionId: assignment.sectionId || null,
    sectionName: assignment.section?.name || null,
    subjectName: assignment.subject?.name || null,
    subjectCode: assignment.subject?.code || null,
    dueDate: assignment.dueDate,
    remarks,
    maxMarks,
    attachmentCount: files.length,
    attachments: files,
    submittedCount,
    completedCount,
    inProgressCount,
    totalSubmissionsRecorded: submissions.length,
    createdAt: assignment.createdAt,
    updatedAt: assignment.updatedAt
  };
}

/**
 * Formats a homework assignment with complete class student submission roster.
 *
 * @param {Object} assignment - Raw HomeworkAssignment entity with class students and submissions
 * @returns {Object} Formatted Homework Detail Roster DTO
 */
export function formatHomeworkDetailWithRoster(assignment) {
  const { files, remarks, maxMarks } = extractAttachmentDetails(assignment.attachments);
  const students = (assignment.class?.students || []).filter(
    (s) => !assignment.sectionId || s.sectionId === assignment.sectionId
  );
  const submissionsMap = new Map();

  for (const sub of assignment.submissions || []) {
    submissionsMap.set(sub.studentId, sub);
  }

  let submittedCount = 0;
  let completedCount = 0;
  let inProgressCount = 0;
  let notStartedCount = 0;

  const roster = students.map((student) => {
    const sub = submissionsMap.get(student.id);
    const status = normalizeHomeworkStatus(sub?.status);

    if (status === 'Submitted') submittedCount++;
    else if (status === 'Completed') completedCount++;
    else if (status === 'In Progress') inProgressCount++;
    else notStartedCount++;

    const rawRoll =
      student.rollNumber ??
      student.customData?.rollNumber ??
      student.customData?.rollNo ??
      student.customData?.roll_number ??
      student.customData?.['Roll Number'] ??
      null;
    const resolvedRollNumber =
      rawRoll !== null && rawRoll !== undefined && String(rawRoll).trim() !== ''
        ? String(rawRoll).trim()
        : null;

    return {
      studentId: student.id,
      studentName: `${student.firstName} ${student.lastName || ''}`.trim(),
      admissionNumber: student.admissionNumber || '',
      rollNumber: resolvedRollNumber,
      status,
      submittedAt: status === 'Submitted' && sub?.submittedAt ? sub.submittedAt : (sub?.submittedAt || null),
      grade: sub?.grade || null,
      feedback: sub?.feedback || null,
      updatedAt: sub?.updatedAt || null
    };
  });

  return {
    id: assignment.id,
    title: assignment.title,
    description: assignment.description || null,
    classId: assignment.classId,
    className: assignment.class?.name || null,
    sectionId: assignment.sectionId || null,
    sectionName: assignment.section?.name || null,
    subjectId: assignment.subjectId,
    subjectName: assignment.subject?.name || null,
    subjectCode: assignment.subject?.code || null,
    dueDate: assignment.dueDate,
    remarks,
    maxMarks,
    attachments: files,
    totalStudents: students.length,
    submittedCount,
    completedCount,
    inProgressCount,
    notStartedCount,
    roster,
    createdAt: assignment.createdAt,
    updatedAt: assignment.updatedAt
  };
}

// ============================================================
// STAFF SERVICE METHODS
// ============================================================

/**
 * Lists homework assignments with filtering and pagination for staff/admin.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Query parameters
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<{ homeworks: Array, pagination: Object }>}
 */
export async function listHomework(schoolId, query = {}, actor = null, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list homework');
  }

  let scope = null;
  let scopeFilter = null;

  if (isTeacherActor(actor)) {
    scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    scopeFilter = scope ? buildScopeFilter(scope) : null;
    if (!scopeFilter) {
      return {
        homeworks: [],
        pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false }
      };
    }
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));

  const options = {
    classId: query.classId,
    sectionId: query.sectionId,
    subjectId: query.subjectId,
    startDate: query.startDate,
    endDate: query.endDate,
    search: query.search,
    scopeFilter,
    yearScope,
    page,
    limit,
    sort: query.sort,
    order: query.order
  };

  const { homeworks, total } = await homeworkRepository.findHomeworkList(schoolId, options);
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    homeworks: homeworks.map((hw) => ({
      ...formatHomeworkSummary(hw),
      access: scope
        ? withManageAccess(getAssessmentAccess(scope, { classId: hw.classId, sectionId: hw.sectionId, subjectId: hw.subjectId }))
        : { isClassTeacher: false, canEdit: true, canView: true }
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
 * Retrieves a single homework assignment with full student submission roster.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} homeworkId - Homework UUID
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<Object>} Formatted Homework Detail Roster DTO
 */
export async function getHomeworkById(schoolId, homeworkId, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve homework');
  }

  const assignment = await homeworkRepository.findHomeworkWithRoster(schoolId, homeworkId);
  if (!assignment) {
    throw new NotFoundError('Homework assignment');
  }

  await authorizeTeacherHomework(schoolId, assignment, actor, 'view');

  let access = { isClassTeacher: false, canEdit: true, canView: true };
  if (actor && isTeacherActor(actor)) {
    const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
    if (scope) {
        access = withManageAccess(getAssessmentAccess(scope, {
        classId: assignment.classId,
        sectionId: assignment.sectionId,
        subjectId: assignment.subjectId
      }));
    }
  }

  return {
    ...formatHomeworkDetailWithRoster(assignment),
    access
  };
}

/**
 * Creates a new homework assignment.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Assignment payload
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<Object>} Created Homework DTO
 */
export async function createHomework(schoolId, data, actor = null) {
  await assertDateWritable(schoolId, data.dueDate);
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create homework');
  }

  const sectionId = data.sectionId || null;

  const targetClass = await homeworkRepository.findClassById(schoolId, data.classId);
  if (!targetClass) throw new NotFoundError('Class');

  if (sectionId) {
    const sec = await prisma.section.findFirst({
      where: { id: sectionId, schoolId, classId: data.classId },
      select: { id: true }
    });
    if (!sec) throw new NotFoundError('Section');
  }

  const targetSubject = await homeworkRepository.findSubjectById(schoolId, data.subjectId);
  if (!targetSubject) throw new NotFoundError('Subject');

  await authorizeTeacherHomework(
    schoolId,
    { classId: data.classId, sectionId, subjectId: data.subjectId },
    actor,
    'edit'
  );

  // 4. Normalize attachments, remarks, maxMarks
  const structuredAttachments = normalizeAttachments(data.attachments, data.remarks, data.maxMarks);
  const creatorId = actor?.id || actor?.userId || null;
  const attachmentsWithCreator = creatorId
    ? { ...structuredAttachments, createdById: String(creatorId) }
    : structuredAttachments;

  // 5. Create assignment
  const actorUserId = actor?.id || actor?.userId || null;
  const created = await homeworkRepository.createHomework(schoolId, {
    title: data.title,
    description: data.description,
    classId: data.classId,
    sectionId,
    subjectId: data.subjectId,
    createdById: actorUserId,
    dueDate: data.dueDate,
    attachments: attachmentsWithCreator
  });

  // 6. Audit log (non-blocking)
  createAuditLog({
    schoolId,
    action: 'homework.assignment.create',
    entityType: 'HomeworkAssignment',
    entityId: created.id,
    userId: actorUserId,
    metadata: {
      title: created.title,
      classId: created.classId,
      sectionId,
      subjectId: created.subjectId,
      dueDate: created.dueDate
    }
  }).catch(() => {});

  if (prisma.student?.findMany) {
    try {
      const targetStudents = await prisma.student.findMany({
        where: {
          schoolId,
          classId: created.classId,
          ...(sectionId ? { sectionId } : {}),
          status: { in: ['Active', 'active', 'ACTIVE'] }
        },
        select: { id: true }
      });
      const targetStudentIds = (targetStudents || []).map((s) => s.id).filter(Boolean);
      if (targetStudentIds.length > 0) {
        const { allUserIds } = await parentUserIdsForStudents(schoolId, targetStudentIds);
        if (allUserIds.length > 0) {
          const dueLabel = created.dueDate ? ` (Due: ${created.dueDate})` : '';
          await notifyUsers({
            schoolId,
            userIds: allUserIds,
            actorUserId,
            type: 'homework',
            classId: created.classId || null,
            date: created.dueDate || null,
            message: `New homework '${created.title}'${dueLabel}`
          });
        }
      }
    } catch {
      // Non-blocking notification failure must not break homework creation
    }
  }

  return formatHomeworkSummary(created);
}

/**
 * Updates an existing homework assignment.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} homeworkId - Homework UUID
 * @param {Object} data - Update fields
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<Object>} Updated Homework DTO
 */
export async function updateHomework(schoolId, homeworkId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update homework');
  }

  const existing = await homeworkRepository.findHomeworkById(schoolId, homeworkId);
  if (!existing) {
    throw new NotFoundError('Homework assignment');
  }

  await assertDateWritable(schoolId, existing.dueDate);
  if (data.dueDate !== undefined) await assertDateWritable(schoolId, data.dueDate);
  await authorizeTeacherHomework(schoolId, existing, actor, 'edit');

  const updatePayload = {};
  if (data.title !== undefined) updatePayload.title = data.title;
  if (data.description !== undefined) updatePayload.description = data.description;
  if (data.dueDate !== undefined) updatePayload.dueDate = data.dueDate;

  const newClassId = data.classId ?? existing.classId;
  const newSectionId =
    data.sectionId !== undefined
      ? (data.sectionId || null)
      : (data.classId && data.classId !== existing.classId ? null : existing.sectionId);
  const newSubjectId = data.subjectId ?? existing.subjectId;
  const placementChanged = newClassId !== existing.classId || newSectionId !== existing.sectionId;

  if (placementChanged) {
    const submissionCount = await homeworkRepository.countSubmissionsByHomeworkId(schoolId, homeworkId);
    if (submissionCount > 0) {
      throw new ValidationError('Cannot change class or section for a homework assignment with existing student submissions');
    }
    const newClass = await homeworkRepository.findClassById(schoolId, newClassId);
    if (!newClass) throw new NotFoundError('Class');
    if (newSectionId) {
      const sec = await prisma.section.findFirst({
        where: { id: newSectionId, schoolId, classId: newClassId },
        select: { id: true }
      });
      if (!sec) throw new NotFoundError('Section');
    }
    updatePayload.classId = newClassId;
    updatePayload.sectionId = newSectionId;
  }

  if (data.subjectId !== undefined) {
    const newSubject = await homeworkRepository.findSubjectById(schoolId, data.subjectId);
    if (!newSubject) throw new NotFoundError('Subject');
    updatePayload.subjectId = data.subjectId;
  }

  if (placementChanged || newSubjectId !== existing.subjectId) {
    await authorizeTeacherHomework(
      schoolId,
      { classId: newClassId, sectionId: newSectionId, subjectId: newSubjectId },
      actor,
      'edit'
    );
  }

  // Attachments / remarks / maxMarks preservation
  if (data.attachments !== undefined || data.remarks !== undefined || data.maxMarks !== undefined) {
    const existingExtracted = extractAttachmentDetails(existing.attachments);
    const attachmentsToUse = data.attachments !== undefined ? data.attachments : existingExtracted.files;
    const remarksToUse = data.remarks !== undefined ? data.remarks : existingExtracted.remarks;
    const maxMarksToUse = data.maxMarks !== undefined ? data.maxMarks : existingExtracted.maxMarks;

    updatePayload.attachments = normalizeAttachments(attachmentsToUse, remarksToUse, maxMarksToUse);
  }

  const updated = await homeworkRepository.updateHomework(schoolId, homeworkId, updatePayload);

  createAuditLog({
    schoolId,
    action: 'homework.assignment.update',
    entityType: 'HomeworkAssignment',
    entityId: updated.id,
    userId: actor?.id || actor?.userId || null,
    metadata: {
      changedFields: Object.keys(updatePayload)
    }
  }).catch(() => {});

  return formatHomeworkSummary(updated);
}

/**
 * Deletes a homework assignment and its cascading submissions.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} homeworkId - Homework UUID
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<{ success: boolean, message: string }>}
 */
export async function deleteHomework(schoolId, homeworkId, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete homework');
  }

  const existing = await homeworkRepository.findHomeworkById(schoolId, homeworkId);
  if (!existing) {
    throw new NotFoundError('Homework assignment');
  }
  await assertDateWritable(schoolId, existing.dueDate);

  await authorizeTeacherHomework(schoolId, existing, actor, 'edit');


  await homeworkRepository.deleteHomework(schoolId, homeworkId);

  createAuditLog({
    schoolId,
    action: 'homework.assignment.delete',
    entityType: 'HomeworkAssignment',
    entityId: homeworkId,
    userId: actor?.id || actor?.userId || null,
    metadata: {
      title: existing.title,
      classId: existing.classId
    }
  }).catch(() => {});

  return { success: true, message: 'Homework assignment deleted successfully' };
}

/**
 * Staff updates or grades a student's submission.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} homeworkId - Homework UUID
 * @param {string} studentId - Student UUID
 * @param {Object} data - Update fields ({ status, grade, feedback })
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<Object>} Updated submission DTO
 */
export async function updateStaffSubmission(schoolId, homeworkId, studentId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to evaluate submission');
  }

  const assignment = await homeworkRepository.findHomeworkById(schoolId, homeworkId);
  if (!assignment) {
    throw new NotFoundError('Homework assignment');
  }
  await assertDateWritable(schoolId, assignment.dueDate);
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  if (data.status !== undefined && (role === SYSTEM_ROLES.TEACHER || role === 'TEACHER')) {
    throw new ForbiddenError('Teachers are not authorized to manually change student homework status');
  }

  await authorizeTeacherHomework(schoolId, assignment, actor, 'edit');

  const student = await homeworkRepository.findStudentInTenant(schoolId, studentId);
  if (
    !student ||
    student.classId !== assignment.classId ||
    (assignment.sectionId && student.sectionId !== assignment.sectionId)
  ) {
    throw new NotFoundError('Student in assignment class');
  }

  const submissionPayload = {};
  if (data.status !== undefined) submissionPayload.status = data.status;
  if (data.grade !== undefined) submissionPayload.grade = data.grade;
  if (data.feedback !== undefined) submissionPayload.feedback = data.feedback;

  if (data.status === 'Submitted') {
    submissionPayload.submittedAt = new Date();
  }

  const upserted = await homeworkRepository.upsertSubmission(
    schoolId,
    homeworkId,
    studentId,
    submissionPayload
  );

  const auditAction =
    data.grade !== undefined || data.feedback !== undefined
      ? 'homework.submission.grade'
      : 'homework.submission.status_update';

  createAuditLog({
    schoolId,
    action: auditAction,
    entityType: 'HomeworkSubmission',
    entityId: upserted.id,
    userId: actor?.id || actor?.userId || null,
    metadata: {
      homeworkId,
      studentId,
      status: upserted.status,
      grade: upserted.grade
    }
  }).catch(() => {});

  const parentUserIds = await parentUserIdsForStudent(schoolId, studentId);
  if (parentUserIds.length > 0) {
    const studentName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || 'your child';
    const gradeSuffix = upserted.grade ? ` (Grade: ${upserted.grade})` : '';
    await notifyUsers({
      schoolId,
      userIds: parentUserIds,
      actorUserId: actor?.id || actor?.userId || null,
      type: 'homework',
      classId: assignment.classId || null,
      date: assignment.dueDate || null,
      message: `Homework '${assignment.title}' feedback updated for ${studentName}${gradeSuffix}`
    });
  }

  return {
    id: upserted.id,
    homeworkId: upserted.homeworkId,
    studentId: upserted.studentId,
    status: upserted.status,
    grade: upserted.grade,
    feedback: upserted.feedback,
    submittedAt: upserted.status === 'Submitted' ? upserted.submittedAt : null,
    updatedAt: upserted.updatedAt
  };
}

/**
 * Staff updates or grades multiple student submissions in a single atomic transaction.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} homeworkId - Homework UUID
 * @param {Array<{ studentId: string, status?: string, grade?: string, feedback?: string }>} submissions - Batch of submission records
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<{ success: boolean, updatedCount: number, submissions: Array<Object> }>}
 */
export async function bulkUpdateStaffSubmissions(schoolId, homeworkId, submissions, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to evaluate submissions');
  }
  
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new ValidationError('Submissions array must contain at least one item');
  }

  const assignment = await homeworkRepository.findHomeworkById(schoolId, homeworkId);
  if (!assignment) {
    throw new NotFoundError('Homework assignment');
  }
  await assertDateWritable(schoolId, assignment.dueDate);

  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  if ((role === SYSTEM_ROLES.TEACHER || role === 'TEACHER') && submissions.some((s) => s.status !== undefined)) {
    throw new ForbiddenError('Teachers are not authorized to manually change student homework status');
  }

  await authorizeTeacherHomework(schoolId, assignment, actor, 'edit');

  const studentIds = submissions.map(s => s.studentId);
  const validStudents = await homeworkRepository.findStudentsInClass(schoolId, assignment.classId, studentIds);
  const validStudentIdSet = new Set(
    validStudents
      .filter((s) => !assignment.sectionId || s.sectionId === assignment.sectionId)
      .map((s) => s.id)
  );
  for (const sub of submissions) {
    if (!validStudentIdSet.has(sub.studentId)) {
      throw new ValidationError(`Student ${sub.studentId} does not belong to the assigned class or tenant`);
    }
  }

  const results = await prisma.$transaction(async (tx) => {
    const updated = [];
    for (const sub of submissions) {
      const payload = {};
      if (sub.status !== undefined) payload.status = sub.status;
      if (sub.grade !== undefined) payload.grade = sub.grade;
      if (sub.feedback !== undefined) payload.feedback = sub.feedback;
      if (sub.status === 'Submitted') {
        payload.submittedAt = new Date();
      }

      const upserted = await homeworkRepository.upsertSubmission(
        schoolId,
        homeworkId,
        sub.studentId,
        payload,
        tx
      );

      updated.push({
        id: upserted.id,
        homeworkId: upserted.homeworkId,
        studentId: upserted.studentId,
        status: upserted.status,
        grade: upserted.grade,
        feedback: upserted.feedback,
        submittedAt: upserted.status === 'Submitted' ? upserted.submittedAt : null,
        updatedAt: upserted.updatedAt
      });
    }
    return updated;
  });

  createAuditLog({
    schoolId,
    action: 'homework.submission.bulk_grade',
    entityType: 'HomeworkAssignment',
    entityId: homeworkId,
    userId: actor?.id || actor?.userId || null,
    metadata: {
      homeworkId,
      updatedCount: results.length,
      studentIds
    }
  }).catch(() => {});

  const { byStudent } = await parentUserIdsForStudents(schoolId, studentIds);
  const actorUserId = actor?.id || actor?.userId || null;
  const perParentSubmissions = new Map();
  for (const sub of results) {
    const pUserIds = byStudent.get(sub.studentId) || [];
    for (const pUserId of pUserIds) {
      if (!perParentSubmissions.has(pUserId)) {
        perParentSubmissions.set(pUserId, []);
      }
      perParentSubmissions.get(pUserId).push(sub);
    }
  }
  for (const [pUserId, subs] of perParentSubmissions.entries()) {
    const gradeSuffix = subs.length === 1 && subs[0]?.grade ? ` (Grade: ${subs[0].grade})` : '';
    await notifyUsers({
      schoolId,
      userIds: [pUserId],
      actorUserId,
      type: 'homework',
      classId: assignment.classId || null,
      date: assignment.dueDate || null,
      message: `Homework '${assignment.title}' evaluated${gradeSuffix}`
    });
  }

  return {
    success: true,
    updatedCount: results.length,
    submissions: results
  };
}

// ============================================================
// PARENT / STUDENT SERVICE METHODS
// ============================================================

/**
 * Retrieves student-scoped homework assignments for student's class with merged submission data.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [query={}] - Query parameters
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<{ homeworks: Array, pagination: Object }>}
 */
export async function getStudentHomework(schoolId, studentId, query = {}, actor = null, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve student homework');
  }

  // 1. Verify student exists in tenant
  const student = await homeworkRepository.findStudentInTenant(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  // 2. Check authorization
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  if (role === SYSTEM_ROLES.PARENT || role === 'PARENT') {
    const userId = actor.id || actor.userId;
    const authorizedStudentIds = await homeworkRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (!authorizedStudentIds.includes(studentId)) {
      throw new NotFoundError('Student');
    }
  } else if (role === SYSTEM_ROLES.STUDENT || role === 'STUDENT') {
    const actorStudentId = actor.studentId || actor.id;
    if (actorStudentId !== studentId) {
      throw new ForbiddenError('Students can only view their own homework assignments');
    }
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));

  const options = {
    sectionId: student.sectionId || null,
    subjectId: query.subjectId,
    yearScope,
    search: query.search,
    page,
    limit,
    sort: query.sort,
    order: query.order
  };

  const { homeworks, total } = await homeworkRepository.findStudentHomeworkList(
    schoolId,
    student.classId,
    studentId,
    options
  );

  let formattedList = homeworks.map((hw) => {
    const submission = hw.submissions && hw.submissions.length > 0 ? hw.submissions[0] : null;
    return formatParentHomework(hw, submission);
  });

  // In-memory status filter if query.status is specified (since missing submissions synthesize 'Not Started')
  if (query.status) {
    formattedList = formattedList.filter((item) => item.submission.status === query.status);
  }

  const totalPages = Math.ceil(total / limit) || 1;

  return {
    homeworks: formattedList,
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
 * Parent updates student homework status via self-service.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {string} homeworkId - Homework UUID
 * @param {Object} data - Payload ({ status })
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<Object>} Updated submission status DTO
 */
export async function updateStudentHomeworkStatus(schoolId, studentId, homeworkId, data, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update homework status');
  }

  // 1. Verify student exists in tenant
  const student = await homeworkRepository.findStudentInTenant(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  // 2. Check authorization
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  if (role === SYSTEM_ROLES.TEACHER || role === 'TEACHER') {
    throw new ForbiddenError('Teachers are not authorized to manually change student homework status');
  }

  if (role === SYSTEM_ROLES.PARENT || role === 'PARENT') {
    const userId = actor.id || actor.userId;
    const authorizedStudentIds = await homeworkRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (!authorizedStudentIds.includes(studentId)) {
      throw new NotFoundError('Student');
    }
  } else if (role === SYSTEM_ROLES.STUDENT || role === 'STUDENT') {
    const actorStudentId = actor.studentId || actor.id;
    if (actorStudentId !== studentId) {
      throw new ForbiddenError('Students can only update their own homework status');
    }
  }

  // 3. Verify homework exists in student's class and tenant
  const assignment = await homeworkRepository.findHomeworkById(schoolId, homeworkId);
  if (!assignment || assignment.classId !== student.classId) {
    throw new NotFoundError('Homework assignment for student class');
  }
  await assertDateWritable(schoolId, assignment.dueDate);

  if (assignment.sectionId && student.sectionId && assignment.sectionId !== student.sectionId) {
    throw new NotFoundError('Homework assignment for student class');
  }

  // 4. Atomic upsert submission status
  const submissionPayload = {
    status: data.status
  };
  if (data.status === 'Submitted') {
    submissionPayload.submittedAt = new Date();
  }

  const upserted = await homeworkRepository.upsertSubmission(
    schoolId,
    homeworkId,
    studentId,
    submissionPayload
  );

  createAuditLog({
    schoolId,
    action: 'homework.submission.status_update',
    entityType: 'HomeworkSubmission',
    entityId: upserted.id,
    userId: actor?.id || actor?.userId || null,
    metadata: {
      homeworkId,
      studentId,
      status: upserted.status
    }
  }).catch(() => {});

  const teacherUserIds = await homeworkTeacherUserIds(schoolId, {
    classId: assignment.classId,
    sectionId: student.sectionId || assignment.sectionId || null,
    subjectId: assignment.subjectId || null
  });
  const recipientTeacherIds = [
    ...teacherUserIds,
    ...(assignment.createdById ? [assignment.createdById] : [])
  ];
  if (recipientTeacherIds.length > 0) {
    const studentName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || 'Student';
    await notifyUsers({
      schoolId,
      userIds: recipientTeacherIds,
      actorUserId: actor?.id || actor?.userId || null,
      type: 'homework_submission',
      classId: student.classId || assignment.classId || null,
      date: assignment.dueDate || null,
      message: `${studentName} marked homework '${assignment.title}' as ${upserted.status}`
    });
  }

  return {
    id: upserted.id,
    homeworkId: upserted.homeworkId,
    studentId: upserted.studentId,
    status: upserted.status,
    submittedAt: upserted.status === 'Submitted' ? upserted.submittedAt : null,
    grade: upserted.grade || null,
    feedback: upserted.feedback || null,
    updatedAt: upserted.updatedAt
  };
}

/**
 * Computes unread/new homework count for the authenticated actor.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string|null} since - ISO timestamp representing lastViewed cutoff
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<{ count: number }>}
 */
export async function getUnreadHomeworkCount(schoolId, since = null, actor = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve unread homework count');
  }

  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  let sinceDate = null;
  if (since) {
    const parsed = new Date(since);
    if (!isNaN(parsed.getTime())) {
      sinceDate = parsed;
    }
  }

  let count = 0;
  
  if (
    isTeacherActor(actor) ||
    (!['PARENT', 'STUDENT', SYSTEM_ROLES.PARENT, SYSTEM_ROLES.STUDENT, SYSTEM_ROLES.SUPER_ADMIN, SYSTEM_ROLES.ADMIN, SYSTEM_ROLES.SCHOOL_ADMIN, 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN'].includes(role) &&
      (role === SYSTEM_ROLES.STAFF || role === 'STAFF' || role === 'TENANT_USER' || Boolean(actor?.id || actor?.userId)))
  ) {
    const actorUserId = actor?.id || actor?.userId;
    if (actorUserId && prisma.notification?.count) {
      count = await prisma.notification.count({
        where: {
          schoolId,
          userId: actorUserId,
          type: 'homework_submission',
          read: false
        }
      });
    } else if (isTeacherActor(actor)) {
      const scope = await getTeacherScope(schoolId, actorUserId);
      const scopeFilter = scope ? buildScopeFilter(scope) : null;
      if (scopeFilter) {
        count = await homeworkRepository.countHomeworkSince(schoolId, {
          scopeFilter,
          sinceDate,
          excludeCreatorId: actorUserId || null
        });
      }
    }
  } else if (role === SYSTEM_ROLES.PARENT || role === 'PARENT') {
    const userId = actor?.id || actor?.userId;
    if (userId && prisma.notification?.count) {
      count = await prisma.notification.count({
        where: {
          schoolId,
          userId,
          type: 'homework',
          read: false
        }
      });
    }
  } else if (
    role === SYSTEM_ROLES.SUPER_ADMIN ||
    role === SYSTEM_ROLES.ADMIN ||
    role === SYSTEM_ROLES.SCHOOL_ADMIN ||
    role === 'SUPER_ADMIN' ||
    role === 'ADMIN' ||
    role === 'SCHOOL_ADMIN'
  ) {
    count = await homeworkRepository.countHomeworkSince(schoolId, { sinceDate });
  }

  return { count };
}

export async function getMyHomeworkScope(schoolId, actor = null) {
  const data = await getMyAssessmentScope(schoolId, actor);
  if (!isTeacherActor(actor)) return data;

  const scope = await getTeacherScope(schoolId, actor.id || actor.userId);
  if (!scope) return { ...data, units: [] };

  const subjects = await prisma.subject.findMany({
    where: { schoolId },
    select: { id: true }
  });
  
    const allSubjectIds = subjects.map((s) => s.id);

    const units = (data.units || []).map((unit) => {
    const ownSubjectIds = allSubjectIds.filter((subjectId) =>
      getAssessmentAccess(scope, {
        classId: unit.classId,
        sectionId: unit.sectionId || null,
        subjectId
      }).canEdit
    );
    const teachingSubjectIds = unit.isClassTeacher ? allSubjectIds : ownSubjectIds;

    return {
      ...unit,
      teachingSubjectIds,
      isSubjectTeacher: ownSubjectIds.length > 0,
      canEnterMarks: teachingSubjectIds.length > 0
    };
  });

  return { ...data, units };
}
