import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  ConflictError,
  NotFoundError,
  TenantAccessError,
  ValidationError
} from '../../utils/app-error.js';
import {
  MODULE_KEYS,
  SETUP_STATES,
  assertAcademicYearWritable,
  resolveServiceYearScope,
  ensureCurrentYearClassesInitialized,
  ensureCurrentYearStudentsInitialized,
  findSourceYearForModule,
  syncStudentModuleSetupState,
  mapEnrollmentStatusToStudentStatus
} from '../academic-years/year-setup.helper.js';

export const ELIGIBLE_PROMOTION_STATUSES = ['ACTIVE', 'PROMOTED', 'RETAINED'];
export const PROMOTION_DECISIONS = ['PROMOTE', 'RETAIN', 'TRANSFER', 'WITHDRAW', 'GRADUATE'];
export const ALLOCATION_STRATEGIES = ['BALANCED', 'MANUAL', 'RETAIN_SECTION', 'SHUFFLE', 'DIRECT'];

function decisionToEnrollmentStatus(decision) {
  switch (decision) {
    case 'RETAIN':
      return 'RETAINED';
    case 'TRANSFER':
      return 'TRANSFERRED';
    case 'WITHDRAW':
      return 'WITHDRAWN';
    case 'GRADUATE':
      return 'GRADUATED';
    case 'PROMOTE':
    default:
      return 'PROMOTED';
  }
}

/**
 * Validates that a classId and optional sectionId exist cleanly in the specified academic year.
 */
export async function validateYearPlacement(schoolId, targetYear, classId, sectionId = null, tx = prisma) {
  if (!classId) {
    if (sectionId) throw new ValidationError('Cannot assign a section without an assigned class');
    return { classRow: null, sectionRow: null };
  }

  let classRow = null;
  if (tx.academicYearClass?.findFirst) {
    classRow = await tx.academicYearClass.findFirst({
      where: { schoolId, academicYearId: targetYear.id, classId },
      include: { class: { select: { id: true, name: true, gradeLevel: true } } }
    });
  }
  if (!classRow && targetYear.isCurrent) {
    const masterClass = await tx.class.findFirst({
      where: { schoolId, id: classId },
      select: { id: true, name: true, gradeLevel: true }
    });
    if (masterClass) {
      classRow = { classId: masterClass.id, name: masterClass.name, class: masterClass };
    }
  }
  if (!classRow) {
    throw new ValidationError(`Selected class is not configured for academic year ${targetYear.label}`);
  }

  let sectionRow = null;
  if (sectionId) {
    if (tx.academicYearSection?.findFirst) {
      sectionRow = await tx.academicYearSection.findFirst({
        where: { schoolId, academicYearId: targetYear.id, classId, sectionId },
        include: { section: { select: { id: true, name: true, capacity: true } } }
      });
    }
    if (!sectionRow && targetYear.isCurrent) {
      const masterSec = await tx.section.findFirst({
        where: { schoolId, classId, id: sectionId },
        select: { id: true, name: true, capacity: true }
      });
      if (masterSec) {
        sectionRow = { sectionId: masterSec.id, name: masterSec.name, capacity: masterSec.capacity, section: masterSec };
      }
    }
    if (!sectionRow) {
      throw new ValidationError(`Selected section is not configured under that class in academic year ${targetYear.label}`);
    }
  }

  return { classRow, sectionRow };
}

/**
 * Finds the previous configured source year for student promotion into targetYear.
 */
async function resolvePromotionSourceYear(schoolId, targetYear, tx = prisma) {
  const byModule = await findSourceYearForModule(schoolId, targetYear, MODULE_KEYS.STUDENTS, null, tx);
  if (byModule) return byModule;

  if (!targetYear.isCurrent) {
    const prior = await tx.academicYear.findFirst({
      where: {
        schoolId,
        id: { not: targetYear.id },
        startDate: { lt: targetYear.startDate }
      },
      orderBy: { startDate: 'desc' }
    });
    if (prior) {
      const count = await tx.studentAcademicYearEnrollment.count({
        where: { schoolId, academicYearId: prior.id }
      });
      if (count > 0) {
        return { id: prior.id, label: prior.label, startDate: prior.startDate, endDate: prior.endDate };
      }
    }
  }
  return null;
}

/**
 * Returns real setup state, counts, and Class List prerequisite status for Student Directory.
 */
export async function getStudentYearSetup(schoolId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required for student year setup');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');

  if (targetYear.isCurrent) {
    await ensureCurrentYearClassesInitialized(schoolId, targetYear);
    await ensureCurrentYearStudentsInitialized(schoolId, targetYear);
  }

  const [enrollments, setupRow, upcomingClassCount, upcomingSectionCount, sourceYear, masterStudentCount] = await Promise.all([
    prisma.studentAcademicYearEnrollment.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      select: {
        id: true,
        classId: true,
        sectionId: true,
        status: true,
        decision: true,
        isDraft: true,
        exceptionFlag: true
      }
    }),
    prisma.academicYearModuleSetup.findFirst({
      where: { schoolId, academicYearId: targetYear.id, moduleKey: MODULE_KEYS.STUDENTS }
    }),
    prisma.academicYearClass.count({ where: { schoolId, academicYearId: targetYear.id } }),
    prisma.academicYearSection.count({ where: { schoolId, academicYearId: targetYear.id } }),
    resolvePromotionSourceYear(schoolId, targetYear),
    prisma.student.count({ where: { schoolId } })
  ]);

  let eligibleCount = 0;
  if (sourceYear) {
    eligibleCount = await prisma.studentAcademicYearEnrollment.count({
      where: {
        schoolId,
        academicYearId: sourceYear.id,
        isDraft: false,
        status: { in: ELIGIBLE_PROMOTION_STATUSES }
      }
    });
  } else if (!targetYear.isCurrent) {
    eligibleCount = masterStudentCount;
  }

  const counts = {
    totalEnrollments: enrollments.length,
    draftCount: 0,
    finalizedCount: 0,
    activeCount: 0,
    promotedCount: 0,
    retainedCount: 0,
    transferredCount: 0,
    withdrawnCount: 0,
    graduatedCount: 0,
    newAdmissionCount: 0,
    awaitingSection: 0,
    missingClassCount: 0,
    exceptionCount: 0,
    eligibleCount
  };

  for (const row of enrollments) {
    if (row.isDraft) counts.draftCount++;
    else counts.finalizedCount++;

    if (row.status === 'ACTIVE') counts.activeCount++;
    if (row.status === 'PROMOTED' || (row.isDraft && row.decision === 'PROMOTE')) counts.promotedCount++;
    if (row.status === 'RETAINED' || (row.isDraft && row.decision === 'RETAIN')) counts.retainedCount++;
    if (row.status === 'TRANSFERRED' || (row.isDraft && row.decision === 'TRANSFER')) counts.transferredCount++;
    if (row.status === 'WITHDRAWN' || (row.isDraft && row.decision === 'WITHDRAW')) counts.withdrawnCount++;
    if (row.status === 'GRADUATED' || (row.isDraft && row.decision === 'GRADUATE')) counts.graduatedCount++;
    if (row.decision === 'NEW_ADMISSION') counts.newAdmissionCount++;

    if (row.exceptionFlag) counts.exceptionCount++;

    const expectsPlacement = row.isDraft
      ? (row.decision === 'PROMOTE' || row.decision === 'RETAIN')
      : (row.status === 'ACTIVE' || row.status === 'PROMOTED' || row.status === 'RETAINED');

    if (expectsPlacement) {
      if (!row.classId) counts.missingClassCount++;
      if (!row.sectionId) counts.awaitingSection++;
    }
  }

  let status = SETUP_STATES.NOT_CONFIGURED;
  if (enrollments.length === 0) {
    status = sourceYear || (!targetYear.isCurrent && masterStudentCount > 0)
      ? SETUP_STATES.SETUP_REQUIRED
      : SETUP_STATES.NOT_CONFIGURED;
  } else if (counts.draftCount > 0) {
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
      ...counts,
      totalUnits: enrollments.length,
      assignedUnits: counts.finalizedCount,
      unassignedUnits: counts.draftCount,
      sourceYear,
      carriedFromYearId: setupRow?.carriedFromYearId || null,
      carriedAt: setupRow?.carriedAt || null,
      completedAt: status === SETUP_STATES.COMPLETED ? (setupRow?.completedAt || null) : null,
      canComplete: targetYear.status !== 'CLOSED' && counts.draftCount > 0,
      isReadOnly: targetYear.status === 'CLOSED',
      prereqs: {
        hasClassesConfigured: upcomingClassCount > 0,
        upcomingClassCount,
        upcomingSectionCount
      }
    }
  };
}

function buildDynamicClassSuggestions(sourceClasses, targetClasses) {
  const orderedSource = [...sourceClasses].sort((a, b) => {
    const ga = a.gradeLevel ?? Number.MAX_SAFE_INTEGER;
    const gb = b.gradeLevel ?? Number.MAX_SAFE_INTEGER;
    if (ga !== gb) return ga - gb;
    return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
  });
  const orderedTarget = [...targetClasses].sort((a, b) => {
    const ga = a.gradeLevel ?? Number.MAX_SAFE_INTEGER;
    const gb = b.gradeLevel ?? Number.MAX_SAFE_INTEGER;
    if (ga !== gb) return ga - gb;
    return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
  });

  const targetByGrade = new Map();
  const targetByIndex = new Map();
  orderedTarget.forEach((tc, idx) => {
    targetByIndex.set(idx, tc);
    if (tc.gradeLevel !== null && tc.gradeLevel !== undefined && !targetByGrade.has(tc.gradeLevel)) {
      targetByGrade.set(tc.gradeLevel, tc);
    }
  });

  const suggestions = new Map();
  orderedSource.forEach((sc, idx) => {
    let nextClass = null;
    if (sc.gradeLevel !== null && sc.gradeLevel !== undefined) {
      nextClass = targetByGrade.get(sc.gradeLevel + 1) || null;
    }
    if (!nextClass) {
      const sameIdxInTarget = orderedTarget.findIndex((t) => t.classId === sc.classId);
      if (sameIdxInTarget >= 0 && sameIdxInTarget + 1 < orderedTarget.length) {
        nextClass = orderedTarget[sameIdxInTarget + 1];
      } else if (idx + 1 < orderedTarget.length) {
        nextClass = orderedTarget[idx + 1];
      }
    }
    suggestions.set(sc.classId, {
      sourceClassId: sc.classId,
      targetClassId: nextClass?.classId || null,
      isTerminal: !nextClass
    });
  });

  return suggestions;
}

/**
 * Loads full real promotion & section allocation planning workspace data for the selected academic year.
 */
export async function getPromotionPlan(schoolId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');

  const sourceYear = await resolvePromotionSourceYear(schoolId, targetYear);

  const [upcomingYearClasses, savedProgressions, existingTargetEnrollments] = await Promise.all([
    prisma.academicYearClass.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: {
        class: { select: { id: true, name: true, gradeLevel: true } },
        classTeacher: { select: { id: true, name: true, status: true } },
        classTeachers: { include: { staff: { select: { id: true, name: true, status: true } } } },
        sections: {
          include: {
            section: { select: { id: true, name: true, capacity: true } },
            classTeacher: { select: { id: true, name: true, status: true } },
            classTeachers: { include: { staff: { select: { id: true, name: true, status: true } } } }
          },
          orderBy: { name: 'asc' }
        }
      },
      orderBy: [{ gradeLevel: 'asc' }, { name: 'asc' }]
    }),
    prisma.academicYearClassProgression.findMany({
      where: { schoolId, academicYearId: targetYear.id }
    }),
    prisma.studentAcademicYearEnrollment.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: {
        student: {
          select: {
            id: true,
            admissionNumber: true,
            firstName: true,
            lastName: true,
            gender: true,
            dob: true,
            photoUrl: true,
            status: true
          }
        },
        class: { select: { id: true, name: true, gradeLevel: true } },
        section: { select: { id: true, name: true, capacity: true } }
      },
      orderBy: [{ isDraft: 'desc' }, { student: { firstName: 'asc' } }]
    })
  ]);

  const targetClassesFormatted = upcomingYearClasses.map((yc) => ({
    id: yc.classId,
    yearClassId: yc.id,
    name: yc.name || yc.class?.name || '',
    gradeLevel: yc.gradeLevel ?? yc.class?.gradeLevel ?? null,
    classTeachers: (yc.classTeachers || []).map((t) => t.staff).filter(Boolean),
    sections: (yc.sections || []).map((ys) => ({
      id: ys.sectionId,
      yearSectionId: ys.id,
      classId: yc.classId,
      name: ys.name || ys.section?.name || '',
      capacity: ys.capacity ?? ys.section?.capacity ?? null,
      classTeachers: (ys.classTeachers || []).map((t) => t.staff).filter(Boolean)
    }))
  }));

  let sourceClassesFormatted = [];
  let sourceEnrollments = [];

  if (sourceYear) {
    const [srcYearClasses, srcEnrollRows] = await Promise.all([
      prisma.academicYearClass.findMany({
        where: { schoolId, academicYearId: sourceYear.id },
        include: {
          class: { select: { id: true, name: true, gradeLevel: true } },
          sections: { include: { section: { select: { id: true, name: true } } } }
        },
        orderBy: [{ gradeLevel: 'asc' }, { name: 'asc' }]
      }),
      prisma.studentAcademicYearEnrollment.findMany({
        where: {
          schoolId,
          academicYearId: sourceYear.id,
          isDraft: false,
          status: { in: ELIGIBLE_PROMOTION_STATUSES }
        },
        include: {
          student: {
            select: {
              id: true,
              admissionNumber: true,
              firstName: true,
              lastName: true,
              gender: true,
              status: true
            }
          },
          class: { select: { id: true, name: true, gradeLevel: true } },
          section: { select: { id: true, name: true } }
        },
        orderBy: [{ class: { name: 'asc' } }, { student: { firstName: 'asc' } }]
      })
    ]);

    sourceEnrollments = srcEnrollRows;

    const countByClassId = new Map();
    for (const se of srcEnrollRows) {
      const k = se.classId || 'UNASSIGNED';
      countByClassId.set(k, (countByClassId.get(k) || 0) + 1);
    }

    sourceClassesFormatted = srcYearClasses.map((sc) => ({
      id: sc.classId,
      classId: sc.classId,
      name: sc.name || sc.class?.name || '',
      gradeLevel: sc.gradeLevel ?? sc.class?.gradeLevel ?? null,
      eligibleCount: countByClassId.get(sc.classId) || 0,
      sections: (sc.sections || []).map((ss) => ({
        id: ss.sectionId,
        name: ss.name || ss.section?.name || ''
      }))
    }));
  }

  // Merge saved progressions with dynamically derived ordered suggestions
  const savedMap = new Map(savedProgressions.map((p) => [p.sourceClassId, p]));
  const dynamicSuggestions = buildDynamicClassSuggestions(
    sourceClassesFormatted.map((c) => ({ classId: c.classId, name: c.name, gradeLevel: c.gradeLevel })),
    targetClassesFormatted.map((c) => ({ classId: c.id, name: c.name, gradeLevel: c.gradeLevel }))
  );

  const targetClassIdSet = new Set(targetClassesFormatted.map((c) => c.id));
  const progressions = sourceClassesFormatted.map((sc) => {
    const saved = savedMap.get(sc.classId);
    const dynamic = dynamicSuggestions.get(sc.classId);
    const resolvedTarget = saved
      ? (saved.targetClassId && targetClassIdSet.has(saved.targetClassId) ? saved.targetClassId : null)
      : (dynamic?.targetClassId || null);

    return {
      sourceClassId: sc.classId,
      sourceClassName: sc.name,
      eligibleCount: sc.eligibleCount,
      targetClassId: resolvedTarget,
      isTerminal: saved ? saved.isTerminal : Boolean(dynamic?.isTerminal),
      isSaved: Boolean(saved)
    };
  });

  // Count section occupancy from finalized enrollments + drafts
  const sectionCounts = new Map();
  for (const row of existingTargetEnrollments) {
    if (row.sectionId && (row.isDraft ? (row.decision === 'PROMOTE' || row.decision === 'RETAIN') : ['ACTIVE', 'PROMOTED', 'RETAINED'].includes(row.status))) {
      sectionCounts.set(row.sectionId, (sectionCounts.get(row.sectionId) || 0) + 1);
    }
  }

  return {
    academicYear: targetYear,
    sourceYear,
    prereqBlocked: targetClassesFormatted.length === 0,
    targetClasses: targetClassesFormatted.map((tc) => ({
      ...tc,
      sections: tc.sections.map((sec) => ({
        ...sec,
        currentCount: sectionCounts.get(sec.id) || 0
      }))
    })),
    sourceClasses: sourceClassesFormatted,
    progressions,
    eligibleStudents: sourceEnrollments.map((se) => ({
      previousEnrollmentId: se.id,
      studentId: se.studentId,
      admissionNumber: se.student?.admissionNumber,
      firstName: se.student?.firstName,
      lastName: se.student?.lastName,
      gender: se.student?.gender,
      studentMasterStatus: se.student?.status,
      sourceClassId: se.classId,
      sourceClassName: se.class?.name || null,
      sourceSectionId: se.sectionId,
      sourceSectionName: se.section?.name || null,
      sourceRollNumber: se.rollNumber || null,
      sourceStatus: se.status
    })),
    targetEnrollments: existingTargetEnrollments.map((e) => ({
      ...e,
      studentName: `${e.student?.firstName || ''} ${e.student?.lastName || ''}`.trim()
    }))
  };
}

/**
 * Persists school-defined class progression mappings (sourceClassId -> targetClassId | terminal).
 */
export async function saveClassProgressions(schoolId, progressions = [], actor = null, explicitYear = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  const sourceYear = await resolvePromotionSourceYear(schoolId, targetYear);
  if (!sourceYear) {
    throw new ValidationError('No source academic year with student enrolments found.');
  }

  const upcomingClasses = await prisma.academicYearClass.findMany({
    where: { schoolId, academicYearId: targetYear.id },
    select: { classId: true }
  });
  const validTargetSet = new Set(upcomingClasses.map((c) => c.classId));

  for (const item of progressions) {
    if (item.targetClassId && !validTargetSet.has(item.targetClassId)) {
      throw new ValidationError(`Destination class ${item.targetClassId} is not configured in ${targetYear.label}`);
    }
  }

  const actorId = actor?.id || actor?.userId || null;

  return prisma.$transaction(async (tx) => {
    const saved = [];
    for (const item of progressions) {
      const targetId = item.isTerminal ? null : (item.targetClassId || null);
      const row = await tx.academicYearClassProgression.upsert({
        where: {
          schoolId_academicYearId_sourceClassId: {
            schoolId,
            academicYearId: targetYear.id,
            sourceClassId: item.sourceClassId
          }
        },
        create: {
          schoolId,
          academicYearId: targetYear.id,
          sourceYearId: sourceYear.id,
          sourceClassId: item.sourceClassId,
          targetClassId: targetId,
          isTerminal: Boolean(item.isTerminal || !targetId),
          updatedById: actorId
        },
        update: {
          sourceYearId: sourceYear.id,
          targetClassId: targetId,
          isTerminal: Boolean(item.isTerminal || !targetId),
          updatedById: actorId
        }
      });
      saved.push(row);
    }

    await createAuditLog({
      schoolId,
      entityType: 'AcademicYearClassProgression',
      entityId: targetYear.id,
      actionPerformed: `SAVE_CLASS_PROGRESSIONS: Saved ${saved.length} class progression rules for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: { academicYear: targetYear.label, count: saved.length }
    }, tx);

    return saved;
  }, { maxWait: 10000, timeout: 25000 });
}

/**
 * Starts or refreshes a DRAFT student promotion batch for an upcoming academic year from the previous year's real enrolments.
 * Everything remains a DRAFT until explicit confirmation. Never modifies previous-year enrolments.
 */
export async function startStudentPromotion(schoolId, data = {}, actor = null, explicitYear = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  if (targetYear.isCurrent) {
    throw new ValidationError('Current academic year student enrolments are already active.');
  }

  const plan = await getPromotionPlan(schoolId, targetYear);
  if (plan.prereqBlocked) {
    throw new ConflictError(`Configure Classes & Sections for ${targetYear.label} before starting student promotion.`);
  }
  if (!plan.sourceYear || plan.eligibleStudents.length === 0) {
    throw new ValidationError(`No eligible students found in the previous academic year to promote into ${targetYear.label}.`);
  }

  const setupRow = await prisma.academicYearModuleSetup.findFirst({
    where: { schoolId, academicYearId: targetYear.id, moduleKey: MODULE_KEYS.STUDENTS }
  });
  const finalizedNonNew = await prisma.studentAcademicYearEnrollment.count({
    where: {
      schoolId,
      academicYearId: targetYear.id,
      isDraft: false,
      decision: { not: 'NEW_ADMISSION' }
    }
  });
  if (setupRow?.status === SETUP_STATES.COMPLETED && finalizedNonNew > 0) {
    throw new ConflictError(`Student promotion for ${targetYear.label} is already confirmed. Use audited enrolment adjustments for post-confirmation corrections.`);
  }

  // Allow inline progression overrides on start
  if (Array.isArray(data.progressions) && data.progressions.length > 0) {
    await saveClassProgressions(schoolId, data.progressions, actor, targetYear);
  }

  const freshPlan = await getPromotionPlan(schoolId, targetYear);
  const progressionBySourceClass = new Map(freshPlan.progressions.map((p) => [p.sourceClassId, p]));
  const existingByStudentId = new Map(freshPlan.targetEnrollments.map((e) => [e.studentId, e]));
  const validTargetClassSet = new Set(freshPlan.targetClasses.map((c) => c.id));
  const actorId = actor?.id || actor?.userId || null;
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    const toCreate = [];

    for (const eligible of freshPlan.eligibleStudents) {
      if (existingByStudentId.has(eligible.studentId)) {
        continue; // Preserve existing finalized new admissions or in-progress drafts without overwriting!
      }

      const prog = eligible.sourceClassId ? progressionBySourceClass.get(eligible.sourceClassId) : null;
      let defaultDecision = 'PROMOTE';
      let defaultTargetClassId = prog?.targetClassId || null;
      let exceptionFlag = false;
      let exceptionReason = null;

      if (!eligible.sourceClassId) {
        defaultDecision = 'RETAIN';
        defaultTargetClassId = null;
        exceptionFlag = true;
        exceptionReason = 'Student has incomplete previous-year class record; select destination class manually.';
      } else if (prog?.isTerminal || !prog?.targetClassId) {
        defaultDecision = 'GRADUATE';
        defaultTargetClassId = null;
        if (!prog?.isTerminal) {
          exceptionFlag = true;
          exceptionReason = 'No destination class mapped in upcoming year; confirm Graduation, Retain, or destination class.';
        }
      } else if (!validTargetClassSet.has(defaultTargetClassId)) {
        defaultDecision = 'PROMOTE';
        defaultTargetClassId = null;
        exceptionFlag = true;
        exceptionReason = 'Mapped destination class is missing from upcoming year configuration.';
      }

      if (eligible.studentMasterStatus && eligible.studentMasterStatus !== 'Active') {
        exceptionFlag = true;
        exceptionReason = `Student master status is "${eligible.studentMasterStatus}"; verify before confirming.`;
      }

      toCreate.push({
        schoolId,
        academicYearId: targetYear.id,
        studentId: eligible.studentId,
        classId: defaultTargetClassId,
        sectionId: null, // Explicitly unallocated until section allocation strategy / manual pick runs
        rollNumber: eligible.sourceRollNumber || null,
        status: 'DRAFT',
        isDraft: true,
        previousEnrollmentId: eligible.previousEnrollmentId,
        sourceClassId: eligible.sourceClassId || null,
        sourceSectionId: eligible.sourceSectionId || null,
        decision: defaultDecision,
        exceptionFlag,
        exceptionReason,
        decidedById: actorId,
        decidedAt: now
      });
    }

    let createdCount = 0;
    if (toCreate.length > 0) {
      const created = await tx.studentAcademicYearEnrollment.createMany({
        data: toCreate,
        skipDuplicates: true
      });
      createdCount = created.count || toCreate.length;
    }

    await tx.academicYearModuleSetup.upsert({
      where: {
        schoolId_academicYearId_moduleKey: {
          schoolId,
          academicYearId: targetYear.id,
          moduleKey: MODULE_KEYS.STUDENTS
        }
      },
      create: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.STUDENTS,
        status: SETUP_STATES.PARTIALLY_CONFIGURED,
        carriedFromYearId: freshPlan.sourceYear.id,
        carriedAt: now
      },
      update: {
        status: SETUP_STATES.PARTIALLY_CONFIGURED,
        carriedFromYearId: freshPlan.sourceYear.id,
        carriedAt: now,
        completedAt: null,
        completedById: null
      }
    });

    await createAuditLog({
      schoolId,
      entityType: 'StudentAcademicYearEnrollment',
      entityId: targetYear.id,
      actionPerformed: `START_STUDENT_PROMOTION: Created ${createdCount} draft promotion row(s) for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        academicYear: targetYear.label,
        sourceYear: freshPlan.sourceYear.label,
        draftsCreated: createdCount
      }
    }, tx);

    return {
      draftsCreated: createdCount,
      plan: await getPromotionPlan(schoolId, targetYear)
    };
  }, { maxWait: 10000, timeout: 45000 });
}

/**
 * Updates class-wise or individual decisions/class/section on unconfirmed DRAFT enrolment rows.
 */
export async function updatePromotionDrafts(schoolId, updates = [], actor = null, explicitYear = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  if (!Array.isArray(updates) || updates.length === 0) {
    throw new ValidationError('At least one draft update is required');
  }

  const enrollmentIds = updates.map((u) => u.enrollmentId).filter(Boolean);
  const existingDrafts = await prisma.studentAcademicYearEnrollment.findMany({
    where: { schoolId, academicYearId: targetYear.id, id: { in: enrollmentIds } }
  });
  const draftMap = new Map(existingDrafts.map((d) => [d.id, d]));

  for (const id of enrollmentIds) {
    const row = draftMap.get(id);
    if (!row) throw new NotFoundError('Promotion draft enrollment');
    if (!row.isDraft) {
      throw new ConflictError('Cannot edit an already finalized enrollment via the draft endpoint.');
    }
  }

  // Preload upcoming year classes & sections for fast validation
  const [yearClasses, yearSections] = await Promise.all([
    prisma.academicYearClass.findMany({ where: { schoolId, academicYearId: targetYear.id }, select: { classId: true } }),
    prisma.academicYearSection.findMany({ where: { schoolId, academicYearId: targetYear.id }, select: { classId: true, sectionId: true } })
  ]);
  const validClassSet = new Set(yearClasses.map((c) => c.classId));
  const sectionClassMap = new Map(yearSections.map((s) => [s.sectionId, s.classId]));

  const actorId = actor?.id || actor?.userId || null;
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    const updatedRows = [];
    for (const item of updates) {
      const prev = draftMap.get(item.enrollmentId);
      const nextDecision = item.decision !== undefined ? item.decision : prev.decision;
      if (nextDecision && !PROMOTION_DECISIONS.includes(nextDecision)) {
        throw new ValidationError(`Invalid promotion decision: ${nextDecision}`);
      }

      const clearsPlacement = nextDecision === 'TRANSFER' || nextDecision === 'WITHDRAW' || nextDecision === 'GRADUATE';
      let nextClassId = clearsPlacement ? null : (item.classId !== undefined ? item.classId : prev.classId);
      let nextSectionId = clearsPlacement ? null : (item.sectionId !== undefined ? item.sectionId : prev.sectionId);

      if (nextDecision === 'RETAIN' && !nextClassId && prev.sourceClassId && validClassSet.has(prev.sourceClassId)) {
        nextClassId = prev.sourceClassId;
      }

      if (nextClassId && !validClassSet.has(nextClassId)) {
        throw new ValidationError(`Destination class ${nextClassId} is not configured in ${targetYear.label}`);
      }
      if (nextSectionId) {
        const secClass = sectionClassMap.get(nextSectionId);
        if (!secClass || secClass !== nextClassId) {
          throw new ValidationError(`Selected section does not belong to destination class in ${targetYear.label}`);
        }
      }

      const patch = {
        decision: nextDecision,
        classId: nextClassId,
        sectionId: nextSectionId,
        ...(item.rollNumber !== undefined ? { rollNumber: item.rollNumber ? item.rollNumber.trim() : null } : {}),
        ...(item.decisionNotes !== undefined ? { decisionNotes: item.decisionNotes } : {}),
        ...(item.allocationStrategy !== undefined ? { allocationStrategy: item.allocationStrategy } : {}),
        ...(item.exceptionConfirmed ? { exceptionFlag: false } : {}),
        decidedById: actorId,
        decidedAt: now
      };

      const row = await tx.studentAcademicYearEnrollment.update({
        where: { id: prev.id },
        data: patch
      });
      updatedRows.push(row);
    }

    await createAuditLog({
      schoolId,
      entityType: 'StudentAcademicYearEnrollment',
      entityId: targetYear.id,
      actionPerformed: `UPDATE_PROMOTION_DRAFTS: Updated ${updatedRows.length} student draft decision(s) for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: { academicYear: targetYear.label, count: updatedRows.length }
    }, tx);

    return updatedRows;
  }, { maxWait: 10000, timeout: 30000 });
}

/**
 * Applies a section allocation strategy (BALANCED | RETAIN_SECTION | SHUFFLE | MANUAL)
 * ONLY onto unconfirmed DRAFT rows in targetYear. Admin reviews and edits before Confirm.
 */
export async function allocatePromotionSections(schoolId, payload = {}, actor = null, explicitYear = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  const strategy = payload.strategy || 'BALANCED';
  if (!ALLOCATION_STRATEGIES.includes(strategy)) {
    throw new ValidationError(`Unsupported allocation strategy: ${strategy}`);
  }

  if (strategy === 'MANUAL') {
    const manualUpdates = (payload.allocations || []).map((a) => ({
      enrollmentId: a.enrollmentId,
      sectionId: a.sectionId || null,
      allocationStrategy: 'MANUAL'
    }));
    const rows = await updatePromotionDrafts(schoolId, manualUpdates, actor, targetYear);
    return { strategy: 'MANUAL', updatedCount: rows.length, warnings: [] };
  }

  const classId = payload.classId;
  if (!classId) {
    throw new ValidationError('classId is required for section allocation');
  }

  const [yearSections, draftRows, finalizedOccupied] = await Promise.all([
    prisma.academicYearSection.findMany({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        classId,
        ...(Array.isArray(payload.sectionIds) && payload.sectionIds.length > 0
          ? { sectionId: { in: payload.sectionIds } }
          : {})
      },
      include: { section: { select: { id: true, name: true, capacity: true } } },
      orderBy: { name: 'asc' }
    }),
    prisma.studentAcademicYearEnrollment.findMany({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        isDraft: true,
        classId,
        decision: { in: ['PROMOTE', 'RETAIN'] },
        ...(Array.isArray(payload.enrollmentIds) && payload.enrollmentIds.length > 0
          ? { id: { in: payload.enrollmentIds } }
          : {})
      },
      include: {
        student: { select: { id: true, firstName: true, lastName: true } }
      },
      orderBy: [{ student: { firstName: 'asc' } }, { student: { lastName: 'asc' } }]
    }),
    prisma.studentAcademicYearEnrollment.findMany({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        isDraft: false,
        classId,
        sectionId: { not: null },
        status: { in: ELIGIBLE_PROMOTION_STATUSES }
      },
      select: { sectionId: true }
    })
  ]);

  if (yearSections.length === 0) {
    throw new ConflictError('No sections are configured for the destination class in this academic year. Add sections in Class List first.');
  }

  const sourceSectionIds = Array.from(new Set(draftRows.map((d) => d.sourceSectionId).filter(Boolean)));
  const sourceSectionRows = sourceSectionIds.length > 0
    ? await prisma.section.findMany({
      where: { schoolId, id: { in: sourceSectionIds } },
      select: { id: true, name: true }
    })
    : [];
  const sourceSecNameMap = new Map(sourceSectionRows.map((s) => [s.id, s.name]));

  const occupiedCounts = new Map();
  for (const s of yearSections) occupiedCounts.set(s.sectionId, 0);
  for (const occ of finalizedOccupied) {
    if (occupiedCounts.has(occ.sectionId)) {
      occupiedCounts.set(occ.sectionId, occupiedCounts.get(occ.sectionId) + 1);
    }
  }

  const maxPerSecOverride = payload.maxPerSection ? Number(payload.maxPerSection) : null;
  const maxSectionsToUse = payload.sectionCount ? Math.max(1, Number(payload.sectionCount)) : yearSections.length;
  const activeSections = yearSections.slice(0, maxSectionsToUse).map((s) => ({
    sectionId: s.sectionId,
    name: s.name || s.section?.name || '',
    capacity: maxPerSecOverride || s.capacity || s.section?.capacity || null,
    count: occupiedCounts.get(s.sectionId) || 0
  }));

  const warnings = [];
  const assignments = [];

  if (strategy === 'RETAIN_SECTION') {
    const byLowerName = new Map(activeSections.map((s) => [s.name.trim().toLowerCase(), s]));
    for (const draft of draftRows) {
      const prevName = (sourceSecNameMap.get(draft.sourceSectionId) || '').trim().toLowerCase();
      const matched = prevName ? byLowerName.get(prevName) : null;
      if (matched) {
        if (matched.capacity !== null && matched.count >= matched.capacity) {
          warnings.push(`Section "${matched.name}" reached capacity (${matched.capacity}); ${draft.student?.firstName} left unallocated.`);
          assignments.push({ id: draft.id, sectionId: null });
        } else {
          matched.count += 1;
          assignments.push({ id: draft.id, sectionId: matched.sectionId });
        }
      } else {
        warnings.push(`No matching section "${sourceSecNameMap.get(draft.sourceSectionId) || 'None'}" in destination class for ${draft.student?.firstName}.`);
        assignments.push({ id: draft.id, sectionId: null });
      }
    }
  } else {
    // BALANCED or SHUFFLE
    const list = [...draftRows];
    if (strategy === 'SHUFFLE') {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    }

    for (const draft of list) {
      // Pick section with smallest current count that still has room
      const eligible = activeSections
        .filter((s) => s.capacity === null || s.count < s.capacity)
        .sort((a, b) => a.count - b.count);

      if (eligible.length === 0) {
        warnings.push(`All selected sections reached capacity; ${draft.student?.firstName} remains unallocated.`);
        assignments.push({ id: draft.id, sectionId: null });
      } else {
        const chosen = eligible[0];
        chosen.count += 1;
        assignments.push({ id: draft.id, sectionId: chosen.sectionId });
      }
    }
  }

  const actorId = actor?.id || actor?.userId || null;
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    for (const a of assignments) {
      await tx.studentAcademicYearEnrollment.update({
        where: { id: a.id },
        data: {
          sectionId: a.sectionId,
          allocationStrategy: strategy,
          decidedById: actorId,
          decidedAt: now
        }
      });
    }

    await createAuditLog({
      schoolId,
      entityType: 'StudentAcademicYearEnrollment',
      entityId: targetYear.id,
      actionPerformed: `ALLOCATE_PROMOTION_SECTIONS (${strategy}): Allocated ${assignments.filter((a) => a.sectionId).length}/${assignments.length} draft(s)`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: { academicYear: targetYear.label, classId, strategy, total: assignments.length }
    }, tx);
  }, { maxWait: 10000, timeout: 30000 });

  return {
    strategy,
    updatedCount: assignments.length,
    allocatedCount: assignments.filter((a) => Boolean(a.sectionId)).length,
    unallocatedCount: assignments.filter((a) => !a.sectionId).length,
    sectionCounts: activeSections.map((s) => ({ sectionId: s.sectionId, name: s.name, count: s.count, capacity: s.capacity })),
    warnings
  };
}

/**
 * Discards all unconfirmed DRAFT promotion enrollments for targetYear without touching confirmed admissions or prior years.
 */
export async function discardPromotionDrafts(schoolId, actor = null, explicitYear = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  return prisma.$transaction(async (tx) => {
    const deleted = await tx.studentAcademicYearEnrollment.deleteMany({
      where: { schoolId, academicYearId: targetYear.id, isDraft: true }
    });
    await syncStudentModuleSetupState(schoolId, targetYear.id, tx);

    await createAuditLog({
      schoolId,
      entityType: 'StudentAcademicYearEnrollment',
      entityId: targetYear.id,
      actionPerformed: `DISCARD_PROMOTION_DRAFTS: Discarded ${deleted.count} draft row(s) for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: { academicYear: targetYear.label, discardedCount: deleted.count }
    }, tx);

    return { discardedCount: deleted.count };
  }, { maxWait: 10000, timeout: 25000 });
}

/**
 * Atomically confirms all DRAFT promotion/allocation rows for targetYear.
 * Idempotent: rejects duplicate confirmation. Does NOT update Student.classId/sectionId when targetYear.isCurrent === false.
 */
export async function confirmStudentPromotion(schoolId, payload = {}, actor = null, explicitYear = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  if (targetYear.isCurrent) {
    throw new ValidationError('Promotion confirmation applies to upcoming academic years before activation.');
  }

  return prisma.$transaction(async (tx) => {
    const setupRow = await tx.academicYearModuleSetup.findFirst({
      where: { schoolId, academicYearId: targetYear.id, moduleKey: MODULE_KEYS.STUDENTS }
    });
    const draftRows = await tx.studentAcademicYearEnrollment.findMany({
      where: { schoolId, academicYearId: targetYear.id, isDraft: true },
      include: { student: { select: { firstName: true, lastName: true, admissionNumber: true } } }
    });

    if (draftRows.length === 0) {
      if (setupRow?.status === SETUP_STATES.COMPLETED) {
        throw new ConflictError(`Student promotion for ${targetYear.label} has already been confirmed.`);
      }
      throw new ValidationError(`No draft promotion rows found for ${targetYear.label}. Start promotion first.`);
    }

    // Load target year classes and sections for final integrity validation
    const targetClasses = await tx.academicYearClass.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: {
        sections: {
          include: { section: { select: { id: true, name: true, capacity: true } } }
        }
      }
    });
    const classMap = new Map(targetClasses.map((c) => [c.classId, c]));
    const sectionMap = new Map();
    for (const tc of targetClasses) {
      for (const sec of (tc.sections || [])) {
        sectionMap.set(sec.sectionId, { ...sec, parentClassId: tc.classId, effectiveCapacity: sec.capacity ?? sec.section?.capacity ?? null });
      }
    }

    const errors = [];
    const rollTracker = new Set();
    const sectionOccupancy = new Map();

    // Seed occupancy with any already finalized new-admission students in targetYear
    const existingFinalized = await tx.studentAcademicYearEnrollment.findMany({
      where: { schoolId, academicYearId: targetYear.id, isDraft: false },
      select: { classId: true, sectionId: true, rollNumber: true, status: true }
    });
    for (const f of existingFinalized) {
      if (f.sectionId && ELIGIBLE_PROMOTION_STATUSES.includes(f.status)) {
        sectionOccupancy.set(f.sectionId, (sectionOccupancy.get(f.sectionId) || 0) + 1);
      }
      if (f.classId && f.rollNumber && ELIGIBLE_PROMOTION_STATUSES.includes(f.status)) {
        rollTracker.add(`${f.classId}:${f.sectionId || 'NONE'}:${String(f.rollNumber).trim().toLowerCase()}`);
      }
    }

    for (const row of draftRows) {
      const label = `${row.student?.firstName || ''} ${row.student?.lastName || ''} (${row.student?.admissionNumber || row.studentId})`.trim();
      if (row.exceptionFlag) {
        errors.push(`${label}: Unresolved exception requires confirmation before finalizing (${row.exceptionReason || 'review required'}).`);
        continue;
      }

      if (row.decision === 'PROMOTE' || row.decision === 'RETAIN') {
        if (!row.classId || !classMap.has(row.classId)) {
          errors.push(`${label}: Destination class is missing or invalid for ${targetYear.label}.`);
          continue;
        }
        const targetClass = classMap.get(row.classId);
        const classHasSections = (targetClass.sections || []).length > 0;
        if (classHasSections && !row.sectionId) {
          errors.push(`${label}: Awaiting section allocation in destination class.`);
          continue;
        }
        if (row.sectionId) {
          const secInfo = sectionMap.get(row.sectionId);
          if (!secInfo || secInfo.parentClassId !== row.classId) {
            errors.push(`${label}: Assigned section does not belong to destination class.`);
            continue;
          }
          const nextOcc = (sectionOccupancy.get(row.sectionId) || 0) + 1;
          sectionOccupancy.set(row.sectionId, nextOcc);
          if (!payload.allowCapacityOverride && secInfo.effectiveCapacity && nextOcc > secInfo.effectiveCapacity) {
            errors.push(`Section "${secInfo.name || secInfo.section?.name}" exceeds configured capacity (${secInfo.effectiveCapacity}).`);
          }
        }
        if (row.rollNumber) {
          const rKey = `${row.classId}:${row.sectionId || 'NONE'}:${String(row.rollNumber).trim().toLowerCase()}`;
          if (rollTracker.has(rKey)) {
            errors.push(`${label}: Duplicate roll number "${row.rollNumber}" within same class/section.`);
          } else {
            rollTracker.add(rKey);
          }
        }
      }
    }

    if (errors.length > 0) {
      throw new ValidationError(`Cannot confirm promotion: ${errors.slice(0, 5).join(' ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`);
    }

    const now = new Date();
    const actorId = actor?.id || actor?.userId || null;
    const summaryCounts = { PROMOTED: 0, RETAINED: 0, TRANSFERRED: 0, WITHDRAWN: 0, GRADUATED: 0 };

    for (const row of draftRows) {
      const finalStatus = decisionToEnrollmentStatus(row.decision);
      summaryCounts[finalStatus] = (summaryCounts[finalStatus] || 0) + 1;
      const isActivePlacement = row.decision === 'PROMOTE' || row.decision === 'RETAIN';

      await tx.studentAcademicYearEnrollment.update({
        where: { id: row.id },
        data: {
          status: finalStatus,
          isDraft: false,
          confirmedAt: now,
          confirmedById: actorId,
          ...(isActivePlacement ? {} : { classId: null, sectionId: null, rollNumber: null })
        }
      });
    }

    await tx.academicYearModuleSetup.upsert({
      where: {
        schoolId_academicYearId_moduleKey: {
          schoolId,
          academicYearId: targetYear.id,
          moduleKey: MODULE_KEYS.STUDENTS
        }
      },
      create: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.STUDENTS,
        status: SETUP_STATES.COMPLETED,
        completedAt: now,
        completedById: actorId
      },
      update: {
        status: SETUP_STATES.COMPLETED,
        completedAt: now,
        completedById: actorId
      }
    });

    await createAuditLog({
      schoolId,
      entityType: 'StudentAcademicYearEnrollment',
      entityId: targetYear.id,
      actionPerformed: `CONFIRM_STUDENT_PROMOTION: Confirmed ${draftRows.length} student enrolments for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: { academicYear: targetYear.label, totalConfirmed: draftRows.length, summaryCounts }
    }, tx);

    // Note: Master Student.classId/sectionId is intentionally NOT changed here;
    // it mirrors automatically when targetYear is activated via Academic Year -> Make Current.
    return {
      confirmedCount: draftRows.length,
      summaryCounts,
      setup: await getStudentYearSetup(schoolId, targetYear)
    };
  }, { maxWait: 10000, timeout: 45000 });
}

/**
 * Controlled audited post-confirmation adjustment to a student's academic-year enrolment.
 * Mirrors to master Student ONLY if targetYear is the Current year. Rejects CLOSED years.
 */
export async function correctConfirmedEnrollment(schoolId, studentId, payload = {}, actor = null, explicitYear = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  if (!payload.reason || !String(payload.reason).trim()) {
    throw new ValidationError('Audit reason is required for post-confirmation enrolment corrections');
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.studentAcademicYearEnrollment.findFirst({
      where: { schoolId, academicYearId: targetYear.id, studentId }
    });
    if (!existing) {
      throw new NotFoundError('Student academic-year enrollment');
    }

    const nextStatus = payload.status !== undefined ? payload.status : existing.status;
    const isPlacementActive = ['ACTIVE', 'PROMOTED', 'RETAINED'].includes(nextStatus);
    const nextClassId = isPlacementActive ? (payload.classId !== undefined ? payload.classId : existing.classId) : null;
    const nextSectionId = isPlacementActive ? (payload.sectionId !== undefined ? payload.sectionId : existing.sectionId) : null;
    const nextRollNumber = isPlacementActive ? (payload.rollNumber !== undefined ? payload.rollNumber : existing.rollNumber) : null;

    if (isPlacementActive && nextClassId) {
      await validateYearPlacement(schoolId, targetYear, nextClassId, nextSectionId, tx);
    }

    const actorId = actor?.id || actor?.userId || null;
    const updated = await tx.studentAcademicYearEnrollment.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        classId: nextClassId,
        sectionId: nextSectionId,
        rollNumber: nextRollNumber,
        decisionNotes: String(payload.reason).trim(),
        decidedById: actorId,
        decidedAt: new Date()
      },
      include: {
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } }
      }
    });

    if (targetYear.isCurrent) {
      await tx.student.update({
        where: { id: studentId },
        data: {
          classId: nextClassId,
          sectionId: nextSectionId,
          rollNumber: nextRollNumber,
          status: mapEnrollmentStatusToStudentStatus(nextStatus)
        }
      });
    }

    await createAuditLog({
      schoolId,
      entityType: 'StudentAcademicYearEnrollment',
      entityId: existing.id,
      actionPerformed: `CORRECT_YEAR_ENROLLMENT (${targetYear.label}): ${String(payload.reason).trim()}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        academicYear: targetYear.label,
        reason: String(payload.reason).trim(),
        classId: { old: existing.classId, new: nextClassId },
        sectionId: { old: existing.sectionId, new: nextSectionId },
        rollNumber: { old: existing.rollNumber, new: nextRollNumber },
        status: { old: existing.status, new: nextStatus }
      }
    }, tx);

    return updated;
  }, { maxWait: 10000, timeout: 30000 });
}

/**
 * Lists students strictly enrolled in `targetYear` via `StudentAcademicYearEnrollment`,
 * preserving exact DTO fields expected by Student Directory & dependent callers.
 */
export async function listYearScopedStudents(schoolId, query = {}, options = {}, targetYear) {
  if (targetYear.isCurrent) {
    await ensureCurrentYearStudentsInitialized(schoolId, targetYear);
  }

  const where = {
    schoolId,
    academicYearId: targetYear.id
  };

  if (options.classId) {
    where.classId = options.classId;
  }

  if (options.sectionId) {
    where.sectionId = options.sectionId;
  } else if (Array.isArray(options.sectionIds) && options.sectionIds.length > 0) {
    where.sectionId = { in: options.sectionIds };
  }

  if (Array.isArray(options.orScopes) && options.orScopes.length > 0) {
    where.AND = [...(where.AND || []), { OR: options.orScopes }];
  }

  if (query.enrollmentStatus && query.enrollmentStatus !== 'all') {
    where.status = query.enrollmentStatus;
  } else if (options.status) {
    const mapped = {
      Active: ['ACTIVE', 'PROMOTED', 'RETAINED'],
      Transferred: ['TRANSFERRED'],
      Graduated: ['GRADUATED'],
      Alumni: ['GRADUATED'],
      Inactive: ['WITHDRAWN']
    };
    const allowed = mapped[options.status] || [options.status.toUpperCase()];
    where.status = { in: allowed };
  }

  // Draft rows are unapproved promotion proposals; callers like Fee Reports ask to hide them
  if (query.excludeDrafts === true || query.excludeDrafts === 'true') {
    where.isDraft = false;
  }

  const studentWhere = {};
  if (options.admissionNumber) {
    studentWhere.admissionNumber = { equals: options.admissionNumber, mode: 'insensitive' };
  }
  if (options.gender) {
    studentWhere.gender = { equals: options.gender, mode: 'insensitive' };
  }
  if (options.bloodGroup) {
    studentWhere.bloodGroup = options.bloodGroup;
  }
  if (options.search) {
    where.AND = [
      ...(where.AND || []),
      {
        OR: [
          { rollNumber: { contains: options.search, mode: 'insensitive' } },
          { student: { firstName: { contains: options.search, mode: 'insensitive' } } },
          { student: { lastName: { contains: options.search, mode: 'insensitive' } } },
          { student: { admissionNumber: { contains: options.search, mode: 'insensitive' } } }
        ]
      }
    ];
  }
  if (Object.keys(studentWhere).length > 0) {
    where.student = studentWhere;
  }

  let orderBy = [{ student: { firstName: options.order || 'asc' } }, { student: { lastName: options.order || 'asc' } }];
  if (options.sort === 'admissionNumber') {
    orderBy = [{ student: { admissionNumber: options.order || 'asc' } }];
  } else if (options.sort === 'rollNumber') {
    orderBy = [{ rollNumber: options.order || 'asc' }];
  } else if (options.sort === 'status') {
    orderBy = [{ status: options.order || 'asc' }, { student: { firstName: 'asc' } }];
  } else if (options.sort === 'createdAt') {
    orderBy = [{ createdAt: options.order || 'desc' }];
  }

  const [rows, total] = await Promise.all([
    prisma.studentAcademicYearEnrollment.findMany({
      where,
      include: {
        student: {
          include: {
            _count: {
              select: {
                parents: true,
                attendanceRecords: true,
                invoices: true,
                assessmentGrades: true
              }
            }
          }
        },
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } }
      },
      skip: options.skip,
      take: options.take,
      orderBy
    }),
    prisma.studentAcademicYearEnrollment.count({ where })
  ]);

  // Also check year-specific class/section names from AcademicYearClass / AcademicYearSection
  const [ayClasses, aySections] = await Promise.all([
    prisma.academicYearClass.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      select: { classId: true, name: true }
    }),
    prisma.academicYearSection.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      select: { sectionId: true, name: true }
    })
  ]);
  const ayClassNameMap = new Map(ayClasses.filter((c) => c.name).map((c) => [c.classId, c.name]));
  const aySectionNameMap = new Map(aySections.filter((s) => s.name).map((s) => [s.sectionId, s.name]));

  const students = rows.map((row) => {
    const st = row.student;
    const resolvedClassName = (row.classId && ayClassNameMap.get(row.classId)) || row.class?.name || null;
    const resolvedSectionName = (row.sectionId && aySectionNameMap.get(row.sectionId)) || row.section?.name || null;
    return {
      ...st,
      classId: row.classId,
      sectionId: row.sectionId,
      rollNumber: row.rollNumber,
      class: row.classId ? { id: row.classId, name: resolvedClassName } : null,
      section: row.sectionId ? { id: row.sectionId, name: resolvedSectionName } : null,
      status: mapEnrollmentStatusToStudentStatus(row.status),
      enrollmentId: row.id,
      enrollmentStatus: row.status,
      isDraft: row.isDraft,
      decision: row.decision,
      academicYearId: row.academicYearId,
      yearEnrollment: {
        id: row.id,
        academicYearId: row.academicYearId,
        classId: row.classId,
        sectionId: row.sectionId,
        rollNumber: row.rollNumber,
        status: row.status,
        isDraft: row.isDraft,
        decision: row.decision,
        previousEnrollmentId: row.previousEnrollmentId,
        allocationStrategy: row.allocationStrategy,
        confirmedAt: row.confirmedAt
      }
    };
  });

  return { students, total };
}
