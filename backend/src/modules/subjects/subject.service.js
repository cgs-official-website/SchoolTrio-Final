import * as subjectRepository from './subject.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { prisma } from '../../database/prisma.client.js';
import {
  NotFoundError,
  ConflictError,
  RelationshipConflictError,
  TenantAccessError,
  ValidationError
} from '../../utils/app-error.js';
import { parsePagination, buildPaginationMetadata } from '../../utils/pagination.js';
import {
  MODULE_KEYS,
  SETUP_STATES,
  assertAcademicYearWritable,
  isStaffExitedForYear,
  resolveServiceYearScope,
  ensureCurrentYearSubjectsInitialized,
  findSourceYearForModule,
  syncSubjectModuleSetupState
} from '../academic-years/year-setup.helper.js';

/**
 * Subject Business Logic Service Layer
 *
 * Enforces:
 * - Strict tenant boundaries & academic-year isolation
 * - Unique subject name and code constraints per academic year
 * - Concurrency-safe dependency guards & safe non-destructive year exclusion
 * - Academic-year-specific handling teacher assignments
 * - Canonical non-blocking AuditLog generation for mutations
 */

async function validateActiveSubjectTeachers(tx, schoolId, staffIds = [], academicYear = null) {
  const uniqueIds = Array.from(new Set((staffIds || []).filter((id) => typeof id === 'string' && id)));
  if (uniqueIds.length === 0) return [];

  const staffRows = await tx.staffProfile.findMany({
    where: { schoolId, id: { in: uniqueIds } },
    select: { id: true, name: true, status: true, employmentEndDate: true }
  });
  if (staffRows.length !== uniqueIds.length) {
    throw new RelationshipConflictError('One or more referenced staff profiles do not exist in this institution');
  }
  const inactive = staffRows.find((s) => s.status && s.status.toLowerCase() !== 'active');
  if (inactive) {
    throw new ConflictError(`Cannot assign an inactive or exited staff member (${inactive.status}) to a subject`);
  }
  if (academicYear) {
    for (const s of staffRows) {
      const check = isStaffExitedForYear(s, academicYear);
      if (check.exited) {
        throw new ConflictError(check.reason);
      }
    }
  }
  return uniqueIds;
}

/**
 * Replaces handling teachers for an AcademicYearSubject.
 * Syncs StaffProfile.customData.assignments.assignedSubjectIds ONLY when isCurrentYear === true.
 */
async function syncYearSubjectTeachers(
  tx,
  schoolId,
  academicYearId,
  yearSubjectId,
  subjectId,
  teacherIds = [],
  isCurrentYear = false
) {
  const uniqueIds = await validateActiveSubjectTeachers(tx, schoolId, teacherIds);

  const prevLinks = await tx.academicYearSubjectTeacher.findMany({
    where: { schoolId, yearSubjectId },
    select: { staffId: true }
  });
  const prevSet = new Set(prevLinks.map((l) => l.staffId));
  const nextSet = new Set(uniqueIds);

  await tx.academicYearSubjectTeacher.deleteMany({
    where: { schoolId, yearSubjectId }
  });

  if (uniqueIds.length > 0) {
    await tx.academicYearSubjectTeacher.createMany({
      data: uniqueIds.map((staffId) => ({
        schoolId,
        academicYearId,
        yearSubjectId,
        subjectId,
        staffId
      })),
      skipDuplicates: true
    });
    await tx.academicYearSubject.update({
      where: { id: yearSubjectId },
      data: { suggestedTeacherIds: [] }
    });
  }

  if (isCurrentYear) {
    const affectedIds = Array.from(new Set([...prevSet, ...nextSet]));
    if (affectedIds.length > 0) {
      const profiles = await tx.staffProfile.findMany({
        where: { schoolId, id: { in: affectedIds } },
        select: { id: true, customData: true }
      });
      for (const st of profiles) {
        const custom = (st.customData && typeof st.customData === 'object') ? st.customData : {};
        const assignments = (custom.assignments && typeof custom.assignments === 'object') ? custom.assignments : {};
        const currentSubIds = Array.isArray(assignments.assignedSubjectIds) ? assignments.assignedSubjectIds : [];
        let updatedSubIds;
        if (nextSet.has(st.id)) {
          updatedSubIds = Array.from(new Set([...currentSubIds, subjectId]));
        } else {
          updatedSubIds = currentSubIds.filter((id) => id !== subjectId);
        }
        await tx.staffProfile.update({
          where: { id: st.id },
          data: {
            customData: {
              ...custom,
              assignments: {
                ...assignments,
                assignedSubjectIds: updatedSubIds
              }
            }
          }
        });
      }
    }
  }

  return uniqueIds;
}

/**
 * Computes academic-year setup state, missing handling teachers, and carry-forward readiness for Subject Management.
 */
export async function getSubjectYearSetup(schoolId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve subject setup status');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');

  await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);

  const [yearSubjects, setupRow, sourceYear] = await Promise.all([
    subjectRepository.findYearSubjects(schoolId, targetYear.id, { take: 500 }, Boolean(targetYear.isCurrent)),
    prisma.academicYearModuleSetup.findFirst({
      where: { schoolId, academicYearId: targetYear.id, moduleKey: MODULE_KEYS.SUBJECTS }
    }),
    findSourceYearForModule(schoolId, targetYear, MODULE_KEYS.SUBJECTS)
  ]);

  const totalSubjects = yearSubjects.length;
  const missingAssignments = [];
  let assignedSubjects = 0;

  for (const sub of yearSubjects) {
    if ((sub.assignedTeachers && sub.assignedTeachers.length > 0) || (sub.assignedTeacherIds && sub.assignedTeacherIds.length > 0)) {
      assignedSubjects++;
    } else {
      missingAssignments.push({
        subjectId: sub.id,
        subjectName: sub.name,
        code: sub.code,
        suggestedTeacherIds: sub.suggestedTeacherIds || [],
        suggestedTeachers: sub.suggestedTeachers || []
      });
    }
  }

  const unassignedSubjects = Math.max(totalSubjects - assignedSubjects, 0);

  let status = SETUP_STATES.NOT_CONFIGURED;
  if (totalSubjects === 0) {
    status = sourceYear ? SETUP_STATES.SETUP_REQUIRED : SETUP_STATES.NOT_CONFIGURED;
  } else if (unassignedSubjects > 0) {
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
      totalSubjects,
      assignedSubjects,
      unassignedSubjects,
      missingAssignments,
      sourceYear,
      carriedFromYearId: setupRow?.carriedFromYearId || null,
      carriedAt: setupRow?.carriedAt || null,
      completedAt: status === SETUP_STATES.COMPLETED ? (setupRow?.completedAt || null) : null,
      canComplete: targetYear.status !== 'CLOSED' && totalSubjects > 0 && unassignedSubjects === 0 && status !== SETUP_STATES.COMPLETED,
      isReadOnly: targetYear.status === 'CLOSED'
    }
  };
}

/**
 * Carries forward Subjects from a previous/source academic year into an unconfigured target year,
 * keeping handling teachers unassigned (Pending / Not Assigned) with optional suggestions.
 */
export async function carryForwardSubjects(schoolId, data = {}, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to carry forward subjects');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  const includeSuggestions = data?.includeTeacherSuggestions !== false;

  const summary = await prisma.$transaction(async (tx) => {
    const existingCount = await tx.academicYearSubject.count({
      where: { schoolId, academicYearId: targetYear.id }
    });
    if (existingCount > 0) {
      throw new ConflictError(`Subjects are already configured for academic year ${targetYear.label}`);
    }

    const sourceYear = await findSourceYearForModule(
      schoolId,
      targetYear,
      MODULE_KEYS.SUBJECTS,
      data?.sourceAcademicYearId || null,
      tx
    );
    if (!sourceYear) {
      throw new ValidationError('No source academic year with configured subjects was found to carry forward');
    }

    const [sourceSubjects, activeStaff] = await Promise.all([
      tx.academicYearSubject.findMany({
        where: { schoolId, academicYearId: sourceYear.id },
        include: {
          subject: { select: { id: true, name: true, code: true, credits: true } },
          teachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
        }
      }),
      tx.staffProfile.findMany({
        where: { schoolId, status: { equals: 'Active', mode: 'insensitive' } },
        select: { id: true }
      })
    ]);

    const activeStaffSet = new Set(activeStaff.map((s) => s.id));

    for (const srcSub of sourceSubjects) {
      const suggestions = includeSuggestions
        ? Array.from(new Set(srcSub.teachers.map((t) => t.staffId))).filter((id) => activeStaffSet.has(id))
        : [];

      await tx.academicYearSubject.create({
        data: {
          schoolId,
          academicYearId: targetYear.id,
          subjectId: srcSub.subjectId,
          name: srcSub.name || srcSub.subject?.name || null,
          code: srcSub.code !== undefined ? srcSub.code : (srcSub.subject?.code ?? null),
          credits: srcSub.credits !== undefined ? srcSub.credits : (srcSub.subject?.credits ?? null),
          suggestedTeacherIds: suggestions,
          carriedFromYearId: sourceYear.id
        }
      });
    }

    await tx.academicYearModuleSetup.upsert({
      where: {
        schoolId_academicYearId_moduleKey: {
          schoolId,
          academicYearId: targetYear.id,
          moduleKey: MODULE_KEYS.SUBJECTS
        }
      },
      create: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.SUBJECTS,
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
      carriedSubjects: sourceSubjects.length
    };
  }, { maxWait: 15000, timeout: 30000 });

  await createAuditLog({
    schoolId,
    entityType: 'AcademicYear',
    entityId: targetYear.id,
    actionPerformed: `CARRY_FORWARD_SUBJECTS: ${summary.sourceYear.label} -> ${targetYear.label}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      sourceYearId: summary.sourceYear.id,
      sourceYearLabel: summary.sourceYear.label,
      targetYearId: targetYear.id,
      targetYearLabel: targetYear.label,
      carriedSubjects: summary.carriedSubjects
    }
  });

  return getSubjectYearSetup(schoolId, targetYear);
}

/**
 * Marks Subject Management setup for the selected academic year as COMPLETED after validation.
 */
export async function completeSubjectYearSetup(schoolId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to complete subject setup');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  const summary = await getSubjectYearSetup(schoolId, targetYear);
  const { totalSubjects, unassignedSubjects } = summary.setup;

  if (totalSubjects === 0) {
    throw new ValidationError('Add or carry forward at least one subject before marking setup as completed.');
  }
  if (unassignedSubjects > 0) {
    throw new ConflictError(`Cannot mark Subject Management setup as completed while ${unassignedSubjects} subject(s) still need handling teachers.`);
  }

  await prisma.academicYearModuleSetup.upsert({
    where: {
      schoolId_academicYearId_moduleKey: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.SUBJECTS
      }
    },
    create: {
      schoolId,
      academicYearId: targetYear.id,
      moduleKey: MODULE_KEYS.SUBJECTS,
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
    actionPerformed: `COMPLETE_SUBJECT_YEAR_SETUP: ${targetYear.label}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      label: targetYear.label,
      totalSubjects
    }
  });

  return getSubjectYearSetup(schoolId, targetYear);
}

/**
 * Lists subjects with pagination, searching, and filtering for the selected academic year.
 */
export async function listSubjects(schoolId, query = {}, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list subjects');
  }

  const paginationParams = parsePagination(query, {
    defaultSort: 'name',
    defaultOrder: 'asc'
  });

  const options = {
    search: query.search ? query.search.trim() : undefined,
    code: query.code ? query.code.trim() : undefined,
    teacherId: query.teacherId ? query.teacherId.trim() : undefined,
    unassigned: query.unassigned !== undefined ? query.unassigned === 'true' : undefined,
    skip: paginationParams.skip,
    take: paginationParams.take,
    sort: paginationParams.sort,
    order: paginationParams.order
  };

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (targetYear?.id && prisma.academicYearSubject?.findMany) {
    await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);
    const isCurrentYear = Boolean(targetYear.isCurrent);
    const [subjects, total] = await Promise.all([
      subjectRepository.findYearSubjects(schoolId, targetYear.id, options, isCurrentYear),
      subjectRepository.countYearSubjects(schoolId, targetYear.id, options)
    ]);
    const pagination = buildPaginationMetadata(total, paginationParams.page, paginationParams.limit);
    return { subjects, pagination };
  }

  const [subjects, total] = await Promise.all([
    subjectRepository.findSubjects(schoolId, options),
    subjectRepository.countSubjects(schoolId, options)
  ]);

  const pagination = buildPaginationMetadata(total, paginationParams.page, paginationParams.limit);

  return { subjects, pagination };
}

/**
 * Retrieves a single subject by ID within the selected academic year.
 */
export async function getSubjectById(schoolId, subjectId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve subject');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  let subject = null;
  if (targetYear?.id && prisma.academicYearSubject?.findFirst) {
    await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);
    subject = await subjectRepository.findYearSubjectById(
      schoolId,
      targetYear.id,
      subjectId,
      Boolean(targetYear.isCurrent)
    );
  } else {
    subject = await subjectRepository.findSubjectById(schoolId, subjectId);
  }
  if (!subject) {
    throw new NotFoundError('Subject');
  }

  return subject;
}

/**
 * Creates a new subject for the selected academic year (reusing master Subject when applicable).
 */
export async function createSubject(schoolId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create subject');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);

  const subjectName = data.name.trim();
  const subjectCode = data.code ? data.code.trim() : null;
  const creditsVal = data.credits !== undefined ? data.credits : null;
  const isCurrentYear = Boolean(targetYear.isCurrent);
  const teacherIds = Array.isArray(data.assignedTeacherIds) ? data.assignedTeacherIds : [];

  // 1. Prevent duplicates within the selected academic year
  const existingByName = await subjectRepository.findYearSubjectByName(schoolId, targetYear.id, subjectName);
  if (existingByName) {
    throw new ConflictError(`Subject "${subjectName}" already exists in academic year ${targetYear.label}`);
  }
  if (subjectCode) {
    const existingByCode = await subjectRepository.findYearSubjectByCode(schoolId, targetYear.id, subjectCode);
    if (existingByCode) {
      throw new ConflictError(`Subject code "${subjectCode}" is already in use in academic year ${targetYear.label}`);
    }
  }

  const created = await prisma.$transaction(async (tx) => {
    let masterSubject = null;
    if (subjectCode) {
      masterSubject = await subjectRepository.findSubjectByCode(schoolId, subjectCode, tx);
    }
    if (!masterSubject) {
      masterSubject = await subjectRepository.findSubjectByName(schoolId, subjectName, tx);
    }

    if (!masterSubject) {
      masterSubject = await subjectRepository.createSubject({
        schoolId,
        name: subjectName,
        code: subjectCode,
        credits: creditsVal
      }, tx);
    }

    const yearSubject = await tx.academicYearSubject.create({
      data: {
        schoolId,
        academicYearId: targetYear.id,
        subjectId: masterSubject.id,
        name: subjectName,
        code: subjectCode,
        credits: creditsVal
      }
    });

    if (teacherIds.length > 0) {
      await syncYearSubjectTeachers(
        tx,
        schoolId,
        targetYear.id,
        yearSubject.id,
        masterSubject.id,
        teacherIds,
        isCurrentYear
      );
    }

    await syncSubjectModuleSetupState(schoolId, targetYear.id, tx);
    return subjectRepository.findYearSubjectById(schoolId, targetYear.id, masterSubject.id, isCurrentYear, tx);
  }, { maxWait: 15000, timeout: 30000 });

  await createAuditLog({
    schoolId,
    entityType: 'Subject',
    entityId: created.id,
    actionPerformed: `CREATE_SUBJECT: ${created.name} (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      name: created.name,
      code: created.code,
      credits: created.credits !== null && created.credits !== undefined ? Number(created.credits) : null,
      assignedTeacherIds: created.assignedTeacherIds || []
    }
  });

  return created;
}

/**
 * Updates a subject and/or its handling teachers within the selected academic year.
 */
export async function updateSubject(schoolId, subjectId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update subject');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);

  const isCurrentYear = Boolean(targetYear.isCurrent);
  const existingSubject = await subjectRepository.findYearSubjectById(schoolId, targetYear.id, subjectId, isCurrentYear);
  if (!existingSubject) {
    throw new NotFoundError('Subject');
  }

  const yearUpdatePayload = {};
  const masterUpdatePayload = {};
  const modifiedFields = {};

  if (data.name !== undefined) {
    const newName = data.name.trim();
    if (newName.toLowerCase() !== existingSubject.name.toLowerCase()) {
      const duplicate = await subjectRepository.findYearSubjectByName(schoolId, targetYear.id, newName);
      if (duplicate && duplicate.id !== subjectId) {
        throw new ConflictError(`Subject "${newName}" already exists in academic year ${targetYear.label}`);
      }
      modifiedFields.name = { old: existingSubject.name, new: newName };
    }
    yearUpdatePayload.name = newName;
    if (isCurrentYear) {
      const masterDup = await subjectRepository.findSubjectByName(schoolId, newName);
      if (!masterDup || masterDup.id === subjectId) masterUpdatePayload.name = newName;
    }
  }

  if (data.code !== undefined) {
    const newCode = data.code ? data.code.trim() : null;
    if (newCode !== existingSubject.code) {
      if (newCode) {
        const duplicate = await subjectRepository.findYearSubjectByCode(schoolId, targetYear.id, newCode);
        if (duplicate && duplicate.id !== subjectId) {
          throw new ConflictError(`Subject code "${newCode}" is already in use in academic year ${targetYear.label}`);
        }
      }
      modifiedFields.code = { old: existingSubject.code, new: newCode };
    }
    yearUpdatePayload.code = newCode;
    if (isCurrentYear) {
      const masterDup = newCode ? await subjectRepository.findSubjectByCode(schoolId, newCode) : null;
      if (!masterDup || masterDup.id === subjectId) masterUpdatePayload.code = newCode;
    }
  }

  if (data.credits !== undefined) {
    const existingCreditsNum = existingSubject.credits !== null && existingSubject.credits !== undefined
      ? Number(existingSubject.credits)
      : null;
    const newCreditsNum = data.credits !== null && data.credits !== undefined
      ? Number(data.credits)
      : null;
    if (existingCreditsNum !== newCreditsNum) {
      modifiedFields.credits = { old: existingCreditsNum, new: newCreditsNum };
    }
    yearUpdatePayload.credits = data.credits;
    if (isCurrentYear) masterUpdatePayload.credits = data.credits;
  }

  if (data.assignedTeacherIds !== undefined) {
    const oldTeachers = existingSubject.assignedTeacherIds || [];
    const newTeachers = Array.from(new Set((data.assignedTeacherIds || []).filter(Boolean)));
    if (JSON.stringify([...oldTeachers].sort()) !== JSON.stringify([...newTeachers].sort())) {
      modifiedFields.assignedTeacherIds = { old: oldTeachers, new: newTeachers };
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (Object.keys(yearUpdatePayload).length > 0) {
      await tx.academicYearSubject.update({
        where: { schoolId_academicYearId_subjectId: { schoolId, academicYearId: targetYear.id, subjectId } },
        data: yearUpdatePayload
      });
    }

    if (isCurrentYear && Object.keys(masterUpdatePayload).length > 0) {
      await subjectRepository.updateSubject(schoolId, subjectId, masterUpdatePayload, tx);
    }

    if (data.assignedTeacherIds !== undefined) {
      await syncYearSubjectTeachers(
        tx,
        schoolId,
        targetYear.id,
        existingSubject.yearSubjectId,
        subjectId,
        data.assignedTeacherIds,
        isCurrentYear
      );
    }

    await syncSubjectModuleSetupState(schoolId, targetYear.id, tx);
    return subjectRepository.findYearSubjectById(schoolId, targetYear.id, subjectId, isCurrentYear, tx);
  }, { maxWait: 15000, timeout: 30000 });

  if (Object.keys(modifiedFields).length > 0) {
    await createAuditLog({
      schoolId,
      entityType: 'Subject',
      entityId: subjectId,
      actionPerformed: `UPDATE_SUBJECT: ${updated.name} (${targetYear.label})`,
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
 * Deletes or excludes a subject from the selected academic year.
 */
export async function deleteSubject(schoolId, subjectId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete subject');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);

  const isCurrentYear = Boolean(targetYear.isCurrent);
  const existingSubject = await subjectRepository.findYearSubjectById(schoolId, targetYear.id, subjectId, isCurrentYear);
  if (!existingSubject) {
    throw new NotFoundError('Subject');
  }

  const otherYearCount = await prisma.academicYearSubject.count({
    where: { schoolId, subjectId, academicYearId: { not: targetYear.id } }
  });

  await prisma.$transaction(async (tx) => {
    if (otherYearCount === 0 && isCurrentYear) {
      const lockedSubject = await subjectRepository.findSubjectByIdForUpdate(schoolId, subjectId, tx);
      if (!lockedSubject) {
        throw new NotFoundError('Subject');
      }

      const deps = await subjectRepository.countSubjectDependencies(schoolId, subjectId, tx);
      if (deps.assessments > 0) {
        throw new ConflictError('Cannot delete subject with existing examination assessments');
      }
      if (deps.homeworkAssignments > 0) {
        throw new ConflictError('Cannot delete subject with active homework assignments');
      }
      if (deps.lessonPlans > 0) {
        throw new ConflictError('Cannot delete subject with associated lesson plans');
      }
      if (deps.timetablePeriods > 0) {
        throw new ConflictError('Cannot delete subject with active timetable periods');
      }
      if (deps.academicResources > 0) {
        throw new ConflictError('Cannot delete subject with linked academic resources');
      }

      await syncYearSubjectTeachers(
        tx,
        schoolId,
        targetYear.id,
        existingSubject.yearSubjectId,
        subjectId,
        [],
        true
      );
      await tx.academicYearSubject.delete({
        where: { schoolId_academicYearId_subjectId: { schoolId, academicYearId: targetYear.id, subjectId } }
      });
      await subjectRepository.deleteSubject(schoolId, subjectId, tx);
    } else {
      // Non-current year or subject exists in other academic years: exclude from targetYear only
      if (isCurrentYear) {
        await syncYearSubjectTeachers(
          tx,
          schoolId,
          targetYear.id,
          existingSubject.yearSubjectId,
          subjectId,
          [],
          true
        );
      }
      await tx.academicYearSubject.delete({
        where: { schoolId_academicYearId_subjectId: { schoolId, academicYearId: targetYear.id, subjectId } }
      });

      if (otherYearCount === 0) {
        const deps = await subjectRepository.countSubjectDependencies(schoolId, subjectId, tx);
        const hasDeps = Object.values(deps).some((n) => n > 0);
        if (!hasDeps) {
          await subjectRepository.deleteSubject(schoolId, subjectId, tx);
        }
      }
    }

    await syncSubjectModuleSetupState(schoolId, targetYear.id, tx);
  });

  await createAuditLog({
    schoolId,
    entityType: 'Subject',
    entityId: subjectId,
    actionPerformed: `DELETE_SUBJECT: ${existingSubject.name} (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      excludedOnlyFromYear: !isCurrentYear || otherYearCount > 0,
      deletedSubject: {
        id: existingSubject.id,
        name: existingSubject.name,
        code: existingSubject.code,
        credits: existingSubject.credits !== null && existingSubject.credits !== undefined ? Number(existingSubject.credits) : null
      }
    }
  });
}

/**
 * Bulk imports subjects scoped cleanly to the selected academic year.
 */
export async function bulkImportSubjects(schoolId, rows = [], actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required for bulk import');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);
  await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);

  if (!Array.isArray(rows) || rows.length === 0) {
    return { addedCount: 0, skippedCount: 0, totalRows: 0 };
  }

  let addedCount = 0;
  let skippedCount = 0;

  await prisma.$transaction(async (tx) => {
    const [masterSubjects, yearSubjects] = await Promise.all([
      tx.subject.findMany({
        where: { schoolId },
        select: { id: true, name: true, code: true }
      }),
      tx.academicYearSubject.findMany({
        where: { schoolId, academicYearId: targetYear.id },
        select: { subjectId: true, name: true, code: true }
      })
    ]);

    const masterByCode = new Map();
    const masterByName = new Map();
    for (const ms of masterSubjects) {
      if (ms.code && String(ms.code).trim()) masterByCode.set(String(ms.code).trim().toLowerCase(), ms);
      if (ms.name && String(ms.name).trim()) masterByName.set(String(ms.name).trim().toLowerCase(), ms);
    }

    const yearNames = new Set(yearSubjects.filter((s) => s.name).map((s) => String(s.name).trim().toLowerCase()));
    const yearCodes = new Set(
      yearSubjects
        .filter((s) => s.code && String(s.code).trim())
        .map((s) => String(s.code).trim().toLowerCase())
    );
    const yearSubjectIds = new Set(yearSubjects.map((s) => s.subjectId));

    const newYearRows = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      let name = String(row?.name || '').trim();
      const codeRaw = row?.code !== undefined && row?.code !== null ? String(row.code).trim() : '';
      let code = codeRaw.length > 0 ? codeRaw : null;

      if (!name) {
        skippedCount++;
        continue;
      }

      if (name.length > 100) name = name.slice(0, 100).trim();
      if (code && code.length > 50) code = code.slice(0, 50).trim();

      const nameLower = name.toLowerCase();
      const codeLower = code ? code.toLowerCase() : null;

      if (yearNames.has(nameLower) || (codeLower && yearCodes.has(codeLower))) {
        skippedCount++;
        continue;
      }

      let master = (codeLower && masterByCode.get(codeLower)) || masterByName.get(nameLower) || null;
      if (master && yearSubjectIds.has(master.id)) {
        skippedCount++;
        continue;
      }

      if (!master) {
        master = await tx.subject.create({
          data: { schoolId, name, code }
        });
        masterByName.set(nameLower, master);
        if (codeLower) masterByCode.set(codeLower, master);
      }

      newYearRows.push({
        schoolId,
        academicYearId: targetYear.id,
        subjectId: master.id,
        name,
        code
      });

      yearNames.add(nameLower);
      if (codeLower) yearCodes.add(codeLower);
      yearSubjectIds.add(master.id);
      addedCount++;
    }

    if (newYearRows.length > 0) {
      await tx.academicYearSubject.createMany({ data: newYearRows, skipDuplicates: true });
    }

    await syncSubjectModuleSetupState(schoolId, targetYear.id, tx);
  }, {
    timeout: 30000,
    maxWait: 10000
  });

  await createAuditLog({
    schoolId,
    entityType: 'Subject',
    entityId: schoolId,
    actionPerformed: `BULK_IMPORT_SUBJECTS: Imported ${addedCount} subjects (${targetYear.label})`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      academicYearId: targetYear.id,
      academicYearLabel: targetYear.label,
      addedCount,
      skippedCount,
      totalRows: rows.length
    }
  }).catch((err) => console.warn('AuditLog failed during subject bulk import:', err));

  return {
    addedCount,
    skippedCount,
    totalRows: rows.length
  };
}

