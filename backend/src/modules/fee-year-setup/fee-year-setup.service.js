import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  ConflictError,
  NotFoundError,
  RelationshipConflictError,
  ValidationError
} from '../../utils/app-error.js';
import { assertAcademicYearWritable } from '../academic-years/year-setup.helper.js';
import {
  isCarryForwardStructure,
  nonCarryForwardStructureWhere
} from '../invoices/invoice-year.helper.js';
import {
  yearStructureWhere,
  sourceYearStructureWhere,
  suggestNextYearDate,
  toPaise,
  fromPaise,
  normalizeTargetIds,
  buildTargetSignature,
  normalizeGenderKey
} from '../fees/fee-year.helper.js';

const BILLABLE_ENROLLMENT_STATUSES = ['ACTIVE', 'PROMOTED', 'RETAINED'];

const actorName = (actor) => actor?.email || actor?.name || 'Administrator';
const actorRole = (actor) => actor?.systemRole || actor?.role || null;
const actorId = (actor) => actor?.id || actor?.sub || null;

function sameGender(filter, studentGender) {
  if (!filter || !String(filter).trim()) return true;
  if (!studentGender || !String(studentGender).trim()) return false;
  return String(filter).trim().toLowerCase() === String(studentGender).trim().toLowerCase();
}

function resolveDraftTargetIds(s) {
  if (Array.isArray(s.targetIds) && s.targetIds.length > 0) return s.targetIds;
  if ((s.targetType || 'CLASS') === 'CLASS' && s.classId) return [s.classId];
  return [];
}

/**
 * Evaluates which fee structure rows (draft or published) match one confirmed enrollment.
 * Never reads Student.classId / Student.sectionId; strictly uses enrollment placement.
 */
export function matchStructuresForEnrollment(structures, enrollment, studentGender) {
  const matched = [];
  for (const s of structures) {
    if (!sameGender(s.gender, studentGender)) continue;
    const t = s.targetType || 'CLASS';
    const ids = resolveDraftTargetIds(s);
    if (t === 'ALL_STUDENT') {
      matched.push(s);
    } else if (t === 'CLASS') {
      if (enrollment.classId && ids.includes(enrollment.classId)) matched.push(s);
    } else if (t === 'SECTION') {
      if (enrollment.sectionId && ids.includes(enrollment.sectionId)) matched.push(s);
    } else if (t === 'STUDENT') {
      if (enrollment.studentId && ids.includes(enrollment.studentId)) matched.push(s);
    }
  }
  return matched;
}

function assertDateInYear(yearScope, dateStr, fieldLabel = 'Due date') {
  if (!yearScope?.startDate || !yearScope?.endDate) return;
  if (dateStr < yearScope.startDate || dateStr > yearScope.endDate) {
    throw new ValidationError(
      `${fieldLabel} (${dateStr}) must fall inside academic year ${yearScope.label} (${yearScope.startDate} to ${yearScope.endDate}).`
    );
  }
}

function assertSetupTargetYear(yearScope) {
  if (!yearScope) {
    throw new NotFoundError('Academic year');
  }
  assertAcademicYearWritable(yearScope);
  if (yearScope.isCurrent) {
    throw new ConflictError(
      `Academic year ${yearScope.label} is currently active. Use Fee Master & Fee Transaction directly.`
    );
  }
}

async function lockSetupForUpdate(schoolId, academicYearId, tx) {
  const rows = await tx.$queryRaw`
    SELECT id, school_id AS "schoolId", academic_year_id AS "academicYearId",
           status, source_year_id AS "sourceYearId", no_fee_class_ids AS "noFeeClassIds",
           published_by_id AS "publishedById", published_at AS "publishedAt"
    FROM "fee_year_setups"
    WHERE "school_id" = ${schoolId}::uuid
      AND "academic_year_id" = ${academicYearId}::uuid
    FOR UPDATE
  `;
  return rows[0] || null;
}

async function ensureDraftSetupTx(tx, schoolId, yearScope, userId, sourceYearId = null) {
  let setup = await lockSetupForUpdate(schoolId, yearScope.id, tx);
  if (setup) {
    if (setup.status === 'PUBLISHED') {
      throw new ConflictError(
        `Fee configuration for ${yearScope.label} is already published and locked. Unpublish before year start to edit.`
      );
    }
    return setup;
  }
  return tx.feeYearSetup.create({
    data: {
      schoolId,
      academicYearId: yearScope.id,
      status: 'DRAFT',
      sourceYearId: sourceYearId || null,
      startedById: userId || null
    }
  });
}

async function listCandidateSourceYears(schoolId, targetYear, tx = prisma) {
  const others = await tx.academicYear.findMany({
    where: { schoolId, id: { not: targetYear.id } },
    orderBy: [{ startDate: 'desc' }],
    select: { id: true, label: true, status: true, isCurrent: true, startDate: true, endDate: true }
  });

  const enriched = [];
  for (const yr of others) {
    const srcWhere = sourceYearStructureWhere(yr);
    const [structureCount, periodCount] = await Promise.all([
      tx.feeStructure.count({ where: { AND: [{ schoolId }, srcWhere] } }),
      tx.feeCollectionPeriod.count({ where: { AND: [{ schoolId }, srcWhere] } })
    ]);
    enriched.push({ ...yr, structureCount, periodCount });
  }

  const earlierWithData = enriched.find(
    (y) => y.startDate < targetYear.startDate && (y.structureCount > 0 || y.periodCount > 0)
  );
  const currentWithData = enriched.find((y) => y.isCurrent && (y.structureCount > 0 || y.periodCount > 0));
  const anyEarlier = enriched.find((y) => y.startDate < targetYear.startDate);
  const currentAny = enriched.find((y) => y.isCurrent);
  const defaultSourceYear = earlierWithData || currentWithData || anyEarlier || currentAny || enriched[0] || null;

  return { sourceYears: enriched, defaultSourceYear };
}

/**
 * Evaluates validation blockers, warnings, class statuses and student assignment counts
 * from real database rows for targetYear (using drafts when DRAFT/NOT_STARTED, or published
 * FeeStructures when PUBLISHED/CLOSED/CURRENT).
 */
async function evaluateYearValidation(schoolId, targetYear, tx = prisma) {
  const setup = await tx.feeYearSetup.findFirst({
    where: { schoolId, academicYearId: targetYear.id },
    include: {
      categoryConfigs: {
        include: { feeCategory: true },
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }]
      },
      periodDrafts: { orderBy: [{ displayOrder: 'asc' }, { dueDate: 'asc' }] },
      structureDrafts: {
        include: { feeCategory: true, collectionPeriodDraft: true },
        orderBy: [{ dueDate: 'asc' }, { name: 'asc' }]
      },
      concessionPlans: {
        include: {
          student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true, gender: true } },
          concessionCategory: { select: { id: true, name: true } }
        }
      }
    }
  });

  const isPublishedOrCurrent = Boolean(targetYear.isCurrent || setup?.status === 'PUBLISHED' || targetYear.status === 'CLOSED');
  const strictYearWhere = yearStructureWhere(targetYear, { scopingEnabled: true, rawHeader: targetYear.id });

  const [yearClasses, yearSections, enrollments, publishedPeriods, publishedStructures] = await Promise.all([
    tx.academicYearClass.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: { class: { select: { id: true, name: true, gradeLevel: true } }, category: { select: { id: true, name: true } } },
      orderBy: [{ gradeLevel: 'asc' }, { class: { name: 'asc' } }]
    }),
    tx.academicYearSection.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: { section: { select: { id: true, name: true } } }
    }),
    tx.studentAcademicYearEnrollment.findMany({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        isDraft: false,
        status: { in: BILLABLE_ENROLLMENT_STATUSES }
      },
      include: {
        student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true, gender: true, transportRouteId: true, busStopId: true, travelMode: true } },
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } }
      }
    }),
    isPublishedOrCurrent
      ? tx.feeCollectionPeriod.findMany({
          where: { AND: [{ schoolId }, strictYearWhere] },
          orderBy: [{ displayOrder: 'asc' }, { dueDate: 'asc' }]
        })
      : Promise.resolve([]),
    isPublishedOrCurrent
      ? tx.feeStructure.findMany({
          where: { AND: [{ schoolId }, strictYearWhere, nonCarryForwardStructureWhere()] },
          include: { feeCategory: true, collectionPeriod: true },
          orderBy: [{ dueDate: 'asc' }, { name: 'asc' }]
        })
      : Promise.resolve([])
  ]);

  const activeStructures = isPublishedOrCurrent && !setup
    ? publishedStructures
    : (setup?.status === 'PUBLISHED' ? publishedStructures : (setup?.structureDrafts || []));

  const activePeriods = isPublishedOrCurrent && !setup
    ? publishedPeriods
    : (setup?.status === 'PUBLISHED' ? publishedPeriods : (setup?.periodDrafts || []));

  const sectionToClassMap = new Map(yearSections.map((s) => [s.sectionId, s.classId]));
  const enrollmentToClassMap = new Map(enrollments.map((e) => [e.studentId, e.classId]));
  const noFeeClassSet = new Set(setup?.noFeeClassIds || []);
  const activeCategoryMap = new Map((setup?.categoryConfigs || []).map((c) => [c.feeCategoryId, c]));

  // Map per-class matched structures & annual total (paise-safe)
  const classSummaries = yearClasses.map((yc) => {
    const classStudents = enrollments.filter((e) => e.classId === yc.classId);
    const matching = activeStructures.filter((s) => {
      const t = s.targetType || 'CLASS';
      const ids = resolveDraftTargetIds(s);
      if (t === 'ALL_STUDENT') return true;
      if (t === 'CLASS') return ids.includes(yc.classId);
      if (t === 'SECTION') return ids.some((secId) => sectionToClassMap.get(secId) === yc.classId);
      if (t === 'STUDENT') return ids.some((stuId) => enrollmentToClassMap.get(stuId) === yc.classId);
      return false;
    });
    const totalPaise = matching.reduce((sum, s) => sum + toPaise(s.amount), 0);
    const isNoFeeMarked = noFeeClassSet.has(yc.classId);
    let classStatus = 'MISSING';
    if (matching.length > 0) classStatus = 'CONFIGURED';
    else if (isNoFeeMarked) classStatus = 'NO_FEE';

    return {
      yearClassId: yc.id,
      classId: yc.classId,
      className: yc.name || yc.class?.name || 'Class',
      categoryName: yc.category?.name || null,
      gradeLevel: yc.gradeLevel ?? yc.class?.gradeLevel ?? null,
      confirmedStudentCount: classStudents.length,
      structureCount: matching.length,
      annualTotal: fromPaise(totalPaise),
      isNoFeeMarked,
      status: classStatus
    };
  });

  // Evaluate student assignments against confirmed target-year enrollments
  let assignedStudentCount = 0;
  let unassignedStudentCount = 0;
  for (const enr of enrollments) {
    const matches = matchStructuresForEnrollment(activeStructures, enr, enr.student?.gender);
    if (matches.length > 0) assignedStudentCount += 1;
    else unassignedStudentCount += 1;
  }

  // Blockers & Warnings for Review and Publish
  const blockers = [];
  const warnings = [];

  if (targetYear.status === 'CLOSED') {
    blockers.push({ code: 'YEAR_CLOSED', step: 7, message: `Academic year ${targetYear.label} is closed and read-only.` });
  }
  if (yearClasses.length === 0) {
    blockers.push({
      code: 'NO_CLASSES_CONFIGURED',
      step: 3,
      message: `No classes are configured for ${targetYear.label}. Configure Classes & Sections before publishing fees.`
    });
  }

  const missingClasses = classSummaries.filter((c) => c.status === 'MISSING');
  if (missingClasses.length > 0) {
    blockers.push({
      code: 'CLASSES_WITHOUT_FEES',
      step: 3,
      classIds: missingClasses.map((c) => c.classId),
      message: `${missingClasses.length} class(es) have no fee structure (${missingClasses.map((c) => c.className).join(', ')}). Add a fee structure or mark them as "No Fee".`
    });
  }

  // Validate drafts (amounts, dates, active categories, duplicates)
  const drafts = setup?.structureDrafts || [];
  const periodDrafts = setup?.periodDrafts || [];
  const invalidAmountDrafts = [];
  const invalidDateDrafts = [];
  const inactiveCategoryDrafts = [];
  const sigCount = new Map();

  for (const d of drafts) {
    if (Number(d.amount) <= 0) invalidAmountDrafts.push(d);
    if (d.dueDate < targetYear.startDate || d.dueDate > targetYear.endDate) invalidDateDrafts.push(d);
    const catCfg = activeCategoryMap.get(d.feeCategoryId);
    if (!catCfg || !catCfg.isActive) inactiveCategoryDrafts.push(d);
    const sig = `${d.feeCategoryId}|${d.targetType}|${d.targetSignature}|${d.genderKey}|${d.dueDate}`;
    sigCount.set(sig, (sigCount.get(sig) || 0) + 1);
  }

  const invalidPeriodDates = periodDrafts.filter(
    (p) => p.dueDate < targetYear.startDate || p.dueDate > targetYear.endDate
  );

  if (invalidAmountDrafts.length > 0) {
    blockers.push({ code: 'INVALID_AMOUNTS', step: 3, message: `${invalidAmountDrafts.length} draft(s) have invalid amount (must be greater than 0).` });
  }
  if (invalidDateDrafts.length > 0 || invalidPeriodDates.length > 0) {
    blockers.push({
      code: 'DATES_OUTSIDE_YEAR',
      step: invalidPeriodDates.length > 0 ? 2 : 3,
      message: `All fee and term due dates must fall within ${targetYear.startDate} to ${targetYear.endDate}.`
    });
  }
  if (inactiveCategoryDrafts.length > 0) {
    blockers.push({
      code: 'INACTIVE_CATEGORIES',
      step: 1,
      message: `${inactiveCategoryDrafts.length} draft structure(s) reference an inactive fee category.`
    });
  }
  const dupCount = Array.from(sigCount.values()).filter((c) => c > 1).length;
  if (dupCount > 0) {
    blockers.push({ code: 'DUPLICATE_DRAFTS', step: 3, message: `${dupCount} duplicate fee structure draft(s) detected.` });
  }

  if (enrollments.length === 0) {
    warnings.push({
      code: 'AWAITING_STUDENTS',
      step: 4,
      message: `No confirmed student enrolments exist for ${targetYear.label} yet. You can still prepare and publish class fees; student matching completes after Student Promotion.`
    });
  } else if (unassignedStudentCount > 0) {
    warnings.push({
      code: 'UNASSIGNED_STUDENTS',
      step: 4,
      message: `${unassignedStudentCount} confirmed student(s) currently match no fee structure draft.`
    });
  }

  const totalCategoryCount = await tx.feeCategory.count({ where: { schoolId } });
  const activeCategoryCount = setup
    ? (setup.categoryConfigs || []).filter((c) => c.isActive).length
    : totalCategoryCount;

  // Derived workflow state
  let derivedStatus = 'DRAFT';
  if (targetYear.status === 'CLOSED') {
    derivedStatus = 'CLOSED';
  } else if (!setup && !targetYear.isCurrent) {
    derivedStatus = 'NOT_STARTED';
  } else if (setup?.status === 'PUBLISHED' || targetYear.isCurrent) {
    derivedStatus = 'PUBLISHED';
  } else if (drafts.length > 0 && enrollments.length === 0 && missingClasses.length === 0) {
    derivedStatus = 'AWAITING_STUDENTS';
  } else if (enrollments.length > 0 && unassignedStudentCount > 0) {
    derivedStatus = 'ASSIGNMENT_PENDING';
  } else if (blockers.length === 0) {
    derivedStatus = 'READY_FOR_REVIEW';
  } else {
    derivedStatus = 'DRAFT';
  }

  return {
    setup,
    derivedStatus,
    counts: {
      totalCategories: totalCategoryCount,
      activeCategories: activeCategoryCount,
      periodCount: activePeriods.length,
      structureCount: activeStructures.length,
      totalClasses: yearClasses.length,
      configuredClasses: classSummaries.filter((c) => c.status === 'CONFIGURED').length,
      noFeeClasses: classSummaries.filter((c) => c.status === 'NO_FEE').length,
      missingClasses: missingClasses.length,
      confirmedStudents: enrollments.length,
      assignedStudents: assignedStudentCount,
      unassignedStudents: unassignedStudentCount,
      concessionPlanCount: setup?.concessionPlans?.length || 0,
      pendingConcessionPlanCount: (setup?.concessionPlans || []).filter((p) => p.status === 'DRAFT').length
    },
    classSummaries,
    blockers,
    warnings,
    yearClasses,
    yearSections,
    enrollments,
    activeStructures,
    activePeriods
  };
}

export async function getOverview(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  const [{ sourceYears, defaultSourceYear }, evalResult] = await Promise.all([
    listCandidateSourceYears(schoolId, targetYear),
    evaluateYearValidation(schoolId, targetYear)
  ]);

  return {
    academicYear: targetYear,
    canGenerateInvoices: Boolean(targetYear.isCurrent),
    isReadOnly: targetYear.status === 'CLOSED',
    setup: evalResult.setup
      ? {
          id: evalResult.setup.id,
          status: evalResult.setup.status,
          sourceYearId: evalResult.setup.sourceYearId,
          noFeeClassIds: evalResult.setup.noFeeClassIds,
          publishedAt: evalResult.setup.publishedAt,
          unpublishedAt: evalResult.setup.unpublishedAt
        }
      : null,
    derivedStatus: evalResult.derivedStatus,
    counts: evalResult.counts,
    previousYear: defaultSourceYear,
    sourceYears,
    blockers: evalResult.blockers,
    warnings: evalResult.warnings
  };
}

export async function startSetup(schoolId, targetYear, payload, actor) {
  assertSetupTargetYear(targetYear);
  const { sourceYears, defaultSourceYear } = await listCandidateSourceYears(schoolId, targetYear);
  let resolvedSourceId = payload.mode === 'SCRATCH' ? null : (payload.sourceYearId ?? defaultSourceYear?.id ?? null);
  if (resolvedSourceId && !sourceYears.some((y) => y.id === resolvedSourceId)) {
    throw new RelationshipConflictError('Selected source academic year does not exist in this school');
  }

  let setup = null;
  await prisma.$transaction(async (tx) => {
    const existing = await lockSetupForUpdate(schoolId, targetYear.id, tx);
    if (existing) {
      if (existing.status === 'PUBLISHED') {
        throw new ConflictError(`Fee configuration for ${targetYear.label} is already published.`);
      }
      setup = await tx.feeYearSetup.update({
        where: { schoolId_id: { schoolId, id: existing.id } },
        data: { sourceYearId: resolvedSourceId }
      });
    } else {
      setup = await tx.feeYearSetup.create({
        data: {
          schoolId,
          academicYearId: targetYear.id,
          status: 'DRAFT',
          sourceYearId: resolvedSourceId,
          startedById: actorId(actor)
        }
      });
    }
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearSetup',
    entityId: setup.id,
    actionPerformed: 'START_FEE_YEAR_SETUP',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label, mode: payload.mode, sourceYearId: resolvedSourceId }
  });

  return getOverview(schoolId, targetYear);
}

export async function carryForwardCategoriesAndPeriods(schoolId, targetYear, payload = {}, dryRun = false, actor = null) {
  assertSetupTargetYear(targetYear);
  const { sourceYears, defaultSourceYear } = await listCandidateSourceYears(schoolId, targetYear);
  const existingSetup = await prisma.feeYearSetup.findFirst({ where: { schoolId, academicYearId: targetYear.id } });
  const sourceYearId = payload.sourceYearId || existingSetup?.sourceYearId || defaultSourceYear?.id;
  const sourceYear = sourceYears.find((y) => y.id === sourceYearId) || defaultSourceYear;

  const srcFilter = sourceYear ? sourceYearStructureWhere(sourceYear) : { academicYearId: '__none__' };

  const [allCategories, existingConfigs, sourcePeriods, existingPeriodDrafts, usedSourceCats] = await Promise.all([
    prisma.feeCategory.findMany({ where: { schoolId }, orderBy: [{ paymentOrder: 'asc' }, { name: 'asc' }] }),
    prisma.feeYearCategoryConfig.findMany({ where: { schoolId, academicYearId: targetYear.id } }),
    sourceYear
      ? prisma.feeCollectionPeriod.findMany({
          where: { AND: [{ schoolId }, srcFilter] },
          orderBy: [{ displayOrder: 'asc' }, { dueDate: 'asc' }]
        })
      : Promise.resolve([]),
    prisma.feeYearCollectionPeriodDraft.findMany({ where: { schoolId, academicYearId: targetYear.id } }),
    sourceYear
      ? prisma.feeStructure.findMany({
          where: { AND: [{ schoolId }, srcFilter, { feeCategoryId: { not: null } }] },
          select: { feeCategoryId: true }
        })
      : Promise.resolve([])
  ]);

  const usedCatSet = new Set(usedSourceCats.map((u) => u.feeCategoryId));
  const carriedCatSet = new Set(existingConfigs.map((c) => c.feeCategoryId));
  const requestedCatSet = payload.categoryIds ? new Set(payload.categoryIds) : null;

  const categoriesPreview = allCategories
    .filter((c) => c.categoryType !== 'Arrear' && (!requestedCatSet || requestedCatSet.has(c.id)))
    .map((c) => ({
      feeCategoryId: c.id,
      name: c.name,
      categoryType: c.categoryType,
      paymentOrder: c.paymentOrder,
      usedInSourceYear: usedCatSet.has(c.id),
      alreadyCarried: carriedCatSet.has(c.id)
    }));

  const existingPeriodSourceIds = new Set(existingPeriodDrafts.map((p) => p.sourcePeriodId).filter(Boolean));
  const existingPeriodNames = new Set(existingPeriodDrafts.map((p) => p.name.trim().toLowerCase()));
  const periodOverrideMap = new Map((payload.periods || []).map((p) => [p.sourcePeriodId, p]));

  const periodsPreview = sourcePeriods.map((p) => {
    const override = periodOverrideMap.get(p.id);
    const suggestedDueDate = suggestNextYearDate(p.dueDate, targetYear.startDate, targetYear.endDate);
    const dueDate = override?.dueDate || suggestedDueDate;
    const name = override?.name || p.name;
    const include = override ? override.include !== false : true;
    const alreadyCarried = existingPeriodSourceIds.has(p.id) || existingPeriodNames.has(name.trim().toLowerCase());
    return {
      sourcePeriodId: p.id,
      name,
      sourceDueDate: p.dueDate,
      suggestedDueDate,
      dueDate,
      displayOrder: override?.displayOrder ?? p.displayOrder,
      include,
      alreadyCarried
    };
  });

  const summary = {
    sourceYear,
    categoriesToAdd: categoriesPreview.filter((c) => !c.alreadyCarried).length,
    categoriesAlreadyCarried: categoriesPreview.filter((c) => c.alreadyCarried).length,
    periodsToAdd: periodsPreview.filter((p) => p.include && !p.alreadyCarried).length,
    periodsAlreadyCarried: periodsPreview.filter((p) => p.alreadyCarried).length,
    categories: categoriesPreview,
    periods: periodsPreview
  };

  if (dryRun) return { dryRun: true, ...summary };

  for (const p of periodsPreview) {
    if (p.include && !p.alreadyCarried) {
      assertDateInYear(targetYear, p.dueDate, `Term "${p.name}" due date`);
    }
  }

  let setupId = null;
  let categoriesAdded = 0;
  let periodsAdded = 0;

  await prisma.$transaction(async (tx) => {
    const setup = await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor), sourceYear?.id || null);
    setupId = setup.id;

    for (const c of categoriesPreview) {
      if (c.alreadyCarried) continue;
      await tx.feeYearCategoryConfig.create({
        data: {
          schoolId,
          academicYearId: targetYear.id,
          setupId: setup.id,
          feeCategoryId: c.feeCategoryId,
          isActive: payload.includeInactive === false ? c.usedInSourceYear : true,
          displayOrder: c.paymentOrder,
          carriedFromYearId: sourceYear?.id || null
        }
      });
      categoriesAdded += 1;
    }

    for (const p of periodsPreview) {
      if (!p.include || p.alreadyCarried) continue;
      await tx.feeYearCollectionPeriodDraft.create({
        data: {
          schoolId,
          academicYearId: targetYear.id,
          setupId: setup.id,
          name: p.name,
          dueDate: p.dueDate,
          displayOrder: p.displayOrder,
          sourcePeriodId: p.sourcePeriodId
        }
      });
      periodsAdded += 1;
    }
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearSetup',
    entityId: setupId,
    actionPerformed: 'CARRY_FORWARD_FEE_CATEGORIES_PERIODS',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: {
      targetYear: targetYear.label,
      sourceYear: sourceYear?.label || null,
      categoriesAdded,
      periodsAdded
    }
  });

  return {
    dryRun: false,
    categoriesAdded,
    categoriesAlreadyCarried: summary.categoriesAlreadyCarried,
    periodsAdded,
    periodsAlreadyCarried: summary.periodsAlreadyCarried
  };
}

export async function listCategoryConfigs(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  const [masterCategories, configs] = await Promise.all([
    prisma.feeCategory.findMany({ where: { schoolId }, orderBy: [{ paymentOrder: 'asc' }, { name: 'asc' }] }),
    prisma.feeYearCategoryConfig.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }]
    })
  ]);
  const cfgMap = new Map(configs.map((c) => [c.feeCategoryId, c]));
  return masterCategories.map((cat) => {
    const cfg = cfgMap.get(cat.id) || null;
    return {
      configId: cfg?.id || null,
      feeCategoryId: cat.id,
      name: cat.name,
      categoryType: cat.categoryType,
      shortCode: cat.shortCode,
      defaultOrder: cat.paymentOrder,
      configured: Boolean(cfg),
      isActive: cfg ? cfg.isActive : false,
      displayOrder: cfg ? cfg.displayOrder : cat.paymentOrder,
      carriedFromYearId: cfg?.carriedFromYearId || null
    };
  });
}

export async function upsertCategoryConfig(schoolId, targetYear, payload, actor) {
  assertSetupTargetYear(targetYear);
  const category = await prisma.feeCategory.findFirst({ where: { schoolId, id: payload.feeCategoryId } });
  if (!category) throw new RelationshipConflictError('Fee category does not exist in this school');

  let record = null;
  await prisma.$transaction(async (tx) => {
    const setup = await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    record = await tx.feeYearCategoryConfig.upsert({
      where: {
        schoolId_academicYearId_feeCategoryId: {
          schoolId,
          academicYearId: targetYear.id,
          feeCategoryId: payload.feeCategoryId
        }
      },
      create: {
        schoolId,
        academicYearId: targetYear.id,
        setupId: setup.id,
        feeCategoryId: payload.feeCategoryId,
        isActive: payload.isActive ?? true,
        displayOrder: payload.displayOrder ?? category.paymentOrder
      },
      update: {
        isActive: payload.isActive ?? true,
        displayOrder: payload.displayOrder ?? category.paymentOrder
      },
      include: { feeCategory: true }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearCategoryConfig',
    entityId: record.id,
    actionPerformed: 'UPSERT_FEE_YEAR_CATEGORY_CONFIG',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label, category: category.name, isActive: record.isActive }
  });

  return record;
}

export async function updateCategoryConfig(schoolId, targetYear, id, payload, actor) {
  assertSetupTargetYear(targetYear);
  let updated = null;
  await prisma.$transaction(async (tx) => {
    await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearCategoryConfig.findFirst({
      where: { schoolId, academicYearId: targetYear.id, id }
    });
    if (!existing) throw new NotFoundError('Fee year category configuration');
    updated = await tx.feeYearCategoryConfig.update({
      where: { schoolId_id: { schoolId, id } },
      data: {
        ...(payload.isActive !== undefined && { isActive: payload.isActive }),
        ...(payload.displayOrder !== undefined && { displayOrder: payload.displayOrder })
      },
      include: { feeCategory: true }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearCategoryConfig',
    entityId: id,
    actionPerformed: 'UPDATE_FEE_YEAR_CATEGORY_CONFIG',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: payload
  });

  return updated;
}

export async function listPeriodDrafts(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  return prisma.feeYearCollectionPeriodDraft.findMany({
    where: { schoolId, academicYearId: targetYear.id },
    orderBy: [{ displayOrder: 'asc' }, { dueDate: 'asc' }],
    include: { _count: { select: { structureDrafts: true } } }
  });
}

export async function createPeriodDraft(schoolId, targetYear, payload, actor) {
  assertSetupTargetYear(targetYear);
  assertDateInYear(targetYear, payload.dueDate, 'Period due date');

  let created = null;
  await prisma.$transaction(async (tx) => {
    const setup = await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const dup = await tx.feeYearCollectionPeriodDraft.findFirst({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        name: { equals: payload.name.trim(), mode: 'insensitive' }
      }
    });
    if (dup) throw new ConflictError(`A collection period named "${payload.name}" already exists for ${targetYear.label}.`);
    created = await tx.feeYearCollectionPeriodDraft.create({
      data: {
        schoolId,
        academicYearId: targetYear.id,
        setupId: setup.id,
        name: payload.name.trim(),
        dueDate: payload.dueDate,
        displayOrder: payload.displayOrder ?? 0
      }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearCollectionPeriodDraft',
    entityId: created.id,
    actionPerformed: 'CREATE_FEE_YEAR_PERIOD_DRAFT',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label, name: created.name, dueDate: created.dueDate }
  });

  return created;
}

export async function updatePeriodDraft(schoolId, targetYear, id, payload, actor) {
  assertSetupTargetYear(targetYear);
  if (payload.dueDate !== undefined) assertDateInYear(targetYear, payload.dueDate, 'Period due date');

  let updated = null;
  await prisma.$transaction(async (tx) => {
    await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearCollectionPeriodDraft.findFirst({
      where: { schoolId, academicYearId: targetYear.id, id }
    });
    if (!existing) throw new NotFoundError('Collection period draft');

    if (payload.name && payload.name.trim().toLowerCase() !== existing.name.toLowerCase()) {
      const dup = await tx.feeYearCollectionPeriodDraft.findFirst({
        where: {
          schoolId,
          academicYearId: targetYear.id,
          id: { not: id },
          name: { equals: payload.name.trim(), mode: 'insensitive' }
        }
      });
      if (dup) throw new ConflictError(`A collection period named "${payload.name}" already exists.`);
    }

    updated = await tx.feeYearCollectionPeriodDraft.update({
      where: { schoolId_id: { schoolId, id } },
      data: {
        ...(payload.name !== undefined && { name: payload.name.trim() }),
        ...(payload.dueDate !== undefined && { dueDate: payload.dueDate }),
        ...(payload.displayOrder !== undefined && { displayOrder: payload.displayOrder })
      }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearCollectionPeriodDraft',
    entityId: id,
    actionPerformed: 'UPDATE_FEE_YEAR_PERIOD_DRAFT',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: payload
  });

  return updated;
}

export async function deletePeriodDraft(schoolId, targetYear, id, actor) {
  assertSetupTargetYear(targetYear);
  let snapshot = null;
  await prisma.$transaction(async (tx) => {
    await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearCollectionPeriodDraft.findFirst({
      where: { schoolId, academicYearId: targetYear.id, id }
    });
    if (!existing) throw new NotFoundError('Collection period draft');
    snapshot = existing;
    await tx.feeYearCollectionPeriodDraft.delete({ where: { schoolId_id: { schoolId, id } } });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearCollectionPeriodDraft',
    entityId: id,
    actionPerformed: 'DELETE_FEE_YEAR_PERIOD_DRAFT',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label, name: snapshot.name }
  });

  return { id, deleted: true };
}

export async function carryForwardStructures(schoolId, targetYear, payload = {}, dryRun = false, actor = null) {
  assertSetupTargetYear(targetYear);
  const { sourceYears, defaultSourceYear } = await listCandidateSourceYears(schoolId, targetYear);
  const existingSetup = await prisma.feeYearSetup.findFirst({ where: { schoolId, academicYearId: targetYear.id } });
  const sourceYearId = payload.sourceYearId || existingSetup?.sourceYearId || defaultSourceYear?.id;
  const sourceYear = sourceYears.find((y) => y.id === sourceYearId) || defaultSourceYear;

  if (!sourceYear) {
    return {
      dryRun,
      sourceYear: null,
      structuresToAdd: 0,
      alreadyCarried: 0,
      skipped: 0,
      items: []
    };
  }

  const srcWhere = sourceYearStructureWhere(sourceYear);
  const [rawSourceStructures, allCategories, targetClasses, targetSections, progressions, periodDrafts, existingDrafts, enrollments] = await Promise.all([
    prisma.feeStructure.findMany({
      where: { AND: [{ schoolId }, srcWhere, nonCarryForwardStructureWhere()] },
      include: { feeCategory: true, collectionPeriod: true },
      orderBy: [{ dueDate: 'asc' }, { name: 'asc' }]
    }),
    prisma.feeCategory.findMany({
      where: { schoolId },
      orderBy: [{ paymentOrder: 'asc' }, { name: 'asc' }]
    }),
    prisma.academicYearClass.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: { class: { select: { id: true, name: true } } }
    }),
    prisma.academicYearSection.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: { section: { select: { id: true, name: true } } }
    }),
    prisma.academicYearClassProgression.findMany({
      where: { schoolId, academicYearId: targetYear.id }
    }),
    prisma.feeYearCollectionPeriodDraft.findMany({
      where: { schoolId, academicYearId: targetYear.id }
    }),
    prisma.feeYearStructureDraft.findMany({
      where: { schoolId, academicYearId: targetYear.id }
    }),
    prisma.studentAcademicYearEnrollment.findMany({
      where: { schoolId, academicYearId: targetYear.id, isDraft: false, status: { in: BILLABLE_ENROLLMENT_STATUSES } },
      select: { studentId: true }
    })
  ]);

  const sourceStructures = (rawSourceStructures || []).filter((s) => !isCarryForwardStructure(s));

  const targetClassIds = new Set(targetClasses.map((c) => c.classId));
  const targetSectionIds = new Set(targetSections.map((s) => s.sectionId));
  const enrolledStudentIds = new Set(enrollments.map((e) => e.studentId));
  const progressionSourceToTarget = new Map(
    progressions.filter((p) => p.targetClassId && !p.isTerminal).map((p) => [p.sourceClassId, p.targetClassId])
  );
  const periodBySourceId = new Map(periodDrafts.filter((p) => p.sourcePeriodId).map((p) => [p.sourcePeriodId, p]));
  const alreadyCarriedSourceIds = new Set(existingDrafts.map((d) => d.sourceStructureId).filter(Boolean));
  const existingDedupKeys = new Set(
    existingDrafts.map((d) => `${d.feeCategoryId}|${d.targetType}|${d.targetSignature}|${d.genderKey}|${d.dueDate}`)
  );

  const overrideMap = new Map((payload.overrides || []).map((o) => [o.sourceStructureId, o]));
  const selectedSet = payload.selectedSourceStructureIds ? new Set(payload.selectedSourceStructureIds) : null;
  const classMappings = payload.classMappings || {};

  const categoryById = new Map(allCategories.map((c) => [c.id, c]));
  const defaultNormalCategory = allCategories.find((c) => c.categoryType === 'Normal') || allCategories[0] || null;
  const resolveLegacyCategory = (structure, overrideCatId) => {
    if (overrideCatId && categoryById.has(overrideCatId)) return categoryById.get(overrideCatId);
    if (structure.feeCategoryId && categoryById.has(structure.feeCategoryId)) return categoryById.get(structure.feeCategoryId);
    const sName = (structure.name || '').trim().toLowerCase();
    const exact = allCategories.find((c) => c.name.trim().toLowerCase() === sName);
    if (exact) return exact;
    const words = sName.split(/\s+/).filter((w) => w.length >= 4);
    const partial = words.length > 0
      ? allCategories.find((c) => words.some((w) => c.name.toLowerCase().includes(w)))
      : null;
    return partial || defaultNormalCategory;
  };

  const items = [];
  for (const s of sourceStructures) {
    // Skip Transport auto-generated structures
    if (s.customData?.source === 'TRANSPORT' || s.customData?.busFeeId) continue;
    if (selectedSet && !selectedSet.has(s.id)) continue;

    const override = overrideMap.get(s.id);
    if (override?.include === false) continue;

    const targetType = s.targetType || 'CLASS';
    const rawIds = resolveDraftTargetIds(s);
    let mappedIds = [];
    let mappingNote = null;

    if (override?.targetIds) {
      mappedIds = override.targetIds;
    } else if (targetType === 'CLASS') {
      for (const cid of rawIds) {
        if (Object.prototype.hasOwnProperty.call(classMappings, cid)) {
          if (classMappings[cid]) mappedIds.push(classMappings[cid]);
        } else if (targetClassIds.has(cid)) {
          mappedIds.push(cid);
        } else if (progressionSourceToTarget.has(cid) && targetClassIds.has(progressionSourceToTarget.get(cid))) {
          mappedIds.push(progressionSourceToTarget.get(cid));
          mappingNote = 'Mapped via class progression';
        }
      }
    } else if (targetType === 'SECTION') {
      mappedIds = rawIds.filter((sid) => targetSectionIds.has(sid));
    } else if (targetType === 'STUDENT') {
      mappedIds = rawIds.filter((stId) => enrolledStudentIds.has(stId));
    }

    const resolvedCategory = resolveLegacyCategory(s, override?.feeCategoryId);
    const resolvedFeeCategoryId = resolvedCategory?.id || null;
    if (!s.feeCategoryId && resolvedCategory) {
      mappingNote = mappingNote
        ? `${mappingNote}; matched category "${resolvedCategory.name}"`
        : `Matched category "${resolvedCategory.name}"`;
    }

    const normalizedIds = normalizeTargetIds(targetType, mappedIds);
    const targetSignature = buildTargetSignature(targetType, normalizedIds);
    const genderKey = normalizeGenderKey(s.gender);
    const matchedPeriod = s.collectionPeriodId ? periodBySourceId.get(s.collectionPeriodId) : null;
    const dueDate = override?.dueDate
      || matchedPeriod?.dueDate
      || suggestNextYearDate(s.dueDate, targetYear.startDate, targetYear.endDate);
    const amount = override?.amount ?? Number(s.amount);
    const periodDraftId = override?.collectionPeriodDraftId !== undefined
      ? override.collectionPeriodDraftId
      : (matchedPeriod?.id || null);

    const noTargetForNonSchoolWide = targetType !== 'ALL_STUDENT' && normalizedIds.length === 0;
    const dedupKey = resolvedFeeCategoryId ? `${resolvedFeeCategoryId}|${targetType}|${targetSignature}|${genderKey}|${dueDate}` : null;
    const alreadyCarried = alreadyCarriedSourceIds.has(s.id) || (dedupKey && existingDedupKeys.has(dedupKey));

    items.push({
      sourceStructureId: s.id,
      feeCategoryId: resolvedFeeCategoryId,
      name: s.name || resolvedCategory?.name || 'Fee Structure',
      categoryName: resolvedCategory?.name || s.name,
      targetType,
      sourceTargetIds: rawIds,
      targetIds: normalizedIds,
      targetSignature,
      gender: s.gender || null,
      genderKey,
      amount,
      sourceAmount: Number(s.amount),
      sourceDueDate: s.dueDate,
      dueDate,
      collectionPeriodDraftId: periodDraftId,
      periodName: matchedPeriod?.name || s.collectionPeriod?.name || null,
      mappingNote,
      alreadyCarried,
      skippedReason: !resolvedFeeCategoryId
        ? 'No active fee category exists in school to assign'
        : (noTargetForNonSchoolWide ? 'Target class/section/student does not exist in target year' : null)
    });
  }

  const actionable = items.filter((i) => !i.alreadyCarried && !i.skippedReason);
  if (dryRun) {
    return {
      dryRun: true,
      sourceYear,
      structuresToAdd: actionable.length,
      alreadyCarried: items.filter((i) => i.alreadyCarried).length,
      skipped: items.filter((i) => i.skippedReason && !i.alreadyCarried).length,
      items
    };
  }

  for (const item of actionable) {
    assertDateInYear(targetYear, item.dueDate, `Structure "${item.name}" due date`);
  }

  let setupId = null;
  let createdCount = 0;

  await prisma.$transaction(async (tx) => {
    const setup = await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor), sourceYear.id);
    setupId = setup.id;

    // Ensure every carried category is enabled in FeeYearCategoryConfig without touching master FeeCategory
    const existingCfgCats = new Set(
      (await tx.feeYearCategoryConfig.findMany({ where: { schoolId, academicYearId: targetYear.id }, select: { feeCategoryId: true } }))
        .map((c) => c.feeCategoryId)
    );

    const createdInRun = new Set();
    for (const item of actionable) {
      const runKey = `${item.feeCategoryId}|${item.targetType}|${item.targetSignature}|${item.genderKey}|${item.dueDate}`;
      if (createdInRun.has(runKey)) continue;
      createdInRun.add(runKey);

      if (!existingCfgCats.has(item.feeCategoryId)) {
        await tx.feeYearCategoryConfig.create({
          data: {
            schoolId,
            academicYearId: targetYear.id,
            setupId: setup.id,
            feeCategoryId: item.feeCategoryId,
            isActive: true,
            displayOrder: 0,
            carriedFromYearId: sourceYear.id
          }
        });
        existingCfgCats.add(item.feeCategoryId);
      }

      await tx.feeYearStructureDraft.create({
        data: {
          schoolId,
          academicYearId: targetYear.id,
          setupId: setup.id,
          feeCategoryId: item.feeCategoryId,
          name: item.name,
          targetType: item.targetType,
          targetIds: item.targetIds,
          targetSignature: item.targetSignature,
          gender: item.gender,
          genderKey: item.genderKey,
          amount: item.amount,
          dueDate: item.dueDate,
          collectionPeriodDraftId: item.collectionPeriodDraftId,
          sourceStructureId: item.sourceStructureId,
          sourceTargetClassId: item.targetType === 'CLASS' && item.sourceTargetIds.length === 1 ? item.sourceTargetIds[0] : null,
          status: 'DRAFT'
        }
      });
      createdCount += 1;
    }
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearSetup',
    entityId: setupId,
    actionPerformed: 'CARRY_FORWARD_FEE_STRUCTURES',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: {
      targetYear: targetYear.label,
      sourceYear: sourceYear.label,
      createdCount
    }
  });

  return {
    dryRun: false,
    structuresAdded: createdCount,
    alreadyCarried: items.filter((i) => i.alreadyCarried).length,
    skipped: items.filter((i) => i.skippedReason && !i.alreadyCarried).length
  };
}

export async function listStructureDrafts(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  return prisma.feeYearStructureDraft.findMany({
    where: { schoolId, academicYearId: targetYear.id },
    include: {
      feeCategory: { select: { id: true, name: true, categoryType: true } },
      collectionPeriodDraft: { select: { id: true, name: true, dueDate: true } }
    },
    orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }]
  });
}

async function validateDraftTargets(tx, schoolId, targetYearId, targetType, targetIds) {
  if (targetType === 'ALL_STUDENT') return [];
  const normalized = normalizeTargetIds(targetType, targetIds);
  if (normalized.length === 0) {
    throw new ValidationError('At least one target must be selected.');
  }
  if (targetType === 'CLASS') {
    const count = await tx.academicYearClass.count({
      where: { schoolId, academicYearId: targetYearId, classId: { in: normalized } }
    });
    if (count !== normalized.length) {
      throw new RelationshipConflictError('One or more selected classes are not configured for this academic year.');
    }
  } else if (targetType === 'SECTION') {
    const count = await tx.academicYearSection.count({
      where: { schoolId, academicYearId: targetYearId, sectionId: { in: normalized } }
    });
    if (count !== normalized.length) {
      throw new RelationshipConflictError('One or more selected sections are not configured for this academic year.');
    }
  } else if (targetType === 'STUDENT') {
    const count = await tx.studentAcademicYearEnrollment.count({
      where: {
        schoolId,
        academicYearId: targetYearId,
        isDraft: false,
        status: { in: BILLABLE_ENROLLMENT_STATUSES },
        studentId: { in: normalized }
      }
    });
    if (count !== normalized.length) {
      throw new RelationshipConflictError('One or more selected students do not have a confirmed enrolment in this academic year.');
    }
  }
  return normalized;
}

export async function createStructureDraft(schoolId, targetYear, payload, actor) {
  assertSetupTargetYear(targetYear);
  assertDateInYear(targetYear, payload.dueDate);

  let created = null;
  await prisma.$transaction(async (tx) => {
    const setup = await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const catCfg = await tx.feeYearCategoryConfig.findFirst({
      where: { schoolId, academicYearId: targetYear.id, feeCategoryId: payload.feeCategoryId, isActive: true },
      include: { feeCategory: true }
    });
    if (!catCfg) {
      throw new ValidationError('Selected fee category must be enabled for this academic year first.');
    }

    if (payload.collectionPeriodDraftId) {
      const periodDraft = await tx.feeYearCollectionPeriodDraft.findFirst({
        where: { schoolId, academicYearId: targetYear.id, id: payload.collectionPeriodDraftId }
      });
      if (!periodDraft) {
        throw new RelationshipConflictError('Selected collection period does not belong to this academic year.');
      }
    }

    const normalizedIds = await validateDraftTargets(tx, schoolId, targetYear.id, payload.targetType, payload.targetIds);
    const targetSignature = buildTargetSignature(payload.targetType, normalizedIds);
    const genderKey = normalizeGenderKey(payload.gender);

    const duplicate = await tx.feeYearStructureDraft.findFirst({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        feeCategoryId: payload.feeCategoryId,
        targetType: payload.targetType,
        targetSignature,
        genderKey,
        dueDate: payload.dueDate
      }
    });
    if (duplicate) {
      throw new ConflictError('An identical fee structure draft already exists for this academic year.');
    }

    created = await tx.feeYearStructureDraft.create({
      data: {
        schoolId,
        academicYearId: targetYear.id,
        setupId: setup.id,
        feeCategoryId: payload.feeCategoryId,
        name: payload.name || catCfg.feeCategory.name,
        targetType: payload.targetType,
        targetIds: normalizedIds,
        targetSignature,
        gender: payload.gender ?? null,
        genderKey,
        amount: payload.amount,
        dueDate: payload.dueDate,
        collectionPeriodDraftId: payload.collectionPeriodDraftId || null,
        sourceTargetClassId: payload.sourceTargetClassId || null,
        notes: payload.notes ?? null,
        status: 'DRAFT'
      },
      include: {
        feeCategory: { select: { id: true, name: true, categoryType: true } },
        collectionPeriodDraft: { select: { id: true, name: true, dueDate: true } }
      }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearStructureDraft',
    entityId: created.id,
    actionPerformed: 'CREATE_FEE_YEAR_STRUCTURE_DRAFT',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label, name: created.name, amount: Number(created.amount), dueDate: created.dueDate }
  });

  return created;
}

export async function updateStructureDraft(schoolId, targetYear, id, payload, actor) {
  assertSetupTargetYear(targetYear);
  if (payload.dueDate !== undefined) assertDateInYear(targetYear, payload.dueDate);

  let updated = null;
  await prisma.$transaction(async (tx) => {
    await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearStructureDraft.findFirst({
      where: { schoolId, academicYearId: targetYear.id, id }
    });
    if (!existing) throw new NotFoundError('Fee structure draft');

    const feeCategoryId = payload.feeCategoryId ?? existing.feeCategoryId;
    const catCfg = await tx.feeYearCategoryConfig.findFirst({
      where: { schoolId, academicYearId: targetYear.id, feeCategoryId, isActive: true },
      include: { feeCategory: true }
    });
    if (!catCfg) {
      throw new ValidationError('Selected fee category must be enabled for this academic year.');
    }

    if (payload.collectionPeriodDraftId) {
      const p = await tx.feeYearCollectionPeriodDraft.findFirst({
        where: { schoolId, academicYearId: targetYear.id, id: payload.collectionPeriodDraftId }
      });
      if (!p) throw new RelationshipConflictError('Collection period draft not found in this academic year.');
    }

    const targetType = payload.targetType ?? existing.targetType;
    const rawTargetIds = payload.targetIds !== undefined ? payload.targetIds : existing.targetIds;
    const normalizedIds = await validateDraftTargets(tx, schoolId, targetYear.id, targetType, rawTargetIds);
    const targetSignature = buildTargetSignature(targetType, normalizedIds);
    const gender = payload.gender !== undefined ? payload.gender : existing.gender;
    const genderKey = normalizeGenderKey(gender);
    const dueDate = payload.dueDate ?? existing.dueDate;

    const dup = await tx.feeYearStructureDraft.findFirst({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        id: { not: id },
        feeCategoryId,
        targetType,
        targetSignature,
        genderKey,
        dueDate
      }
    });
    if (dup) throw new ConflictError('Another draft with the same category, target, gender, and due date already exists.');

    updated = await tx.feeYearStructureDraft.update({
      where: { schoolId_id: { schoolId, id } },
      data: {
        feeCategoryId,
        name: payload.name ?? (payload.feeCategoryId ? catCfg.feeCategory.name : existing.name),
        targetType,
        targetIds: normalizedIds,
        targetSignature,
        gender: gender ?? null,
        genderKey,
        ...(payload.amount !== undefined && { amount: payload.amount }),
        dueDate,
        ...(payload.collectionPeriodDraftId !== undefined && { collectionPeriodDraftId: payload.collectionPeriodDraftId }),
        ...(payload.notes !== undefined && { notes: payload.notes })
      },
      include: {
        feeCategory: { select: { id: true, name: true, categoryType: true } },
        collectionPeriodDraft: { select: { id: true, name: true, dueDate: true } }
      }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearStructureDraft',
    entityId: id,
    actionPerformed: 'UPDATE_FEE_YEAR_STRUCTURE_DRAFT',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: payload
  });

  return updated;
}

export async function deleteStructureDraft(schoolId, targetYear, id, actor) {
  assertSetupTargetYear(targetYear);
  let snapshot = null;
  await prisma.$transaction(async (tx) => {
    await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearStructureDraft.findFirst({
      where: { schoolId, academicYearId: targetYear.id, id }
    });
    if (!existing) throw new NotFoundError('Fee structure draft');
    snapshot = existing;
    await tx.feeYearStructureDraft.delete({ where: { schoolId_id: { schoolId, id } } });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearStructureDraft',
    entityId: id,
    actionPerformed: 'DELETE_FEE_YEAR_STRUCTURE_DRAFT',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label, name: snapshot.name }
  });

  return { id, deleted: true };
}

export async function setNoFeeClasses(schoolId, targetYear, classIds, actor) {
  assertSetupTargetYear(targetYear);
  const uniqueIds = Array.from(new Set(classIds || []));
  if (uniqueIds.length > 0) {
    const validCount = await prisma.academicYearClass.count({
      where: { schoolId, academicYearId: targetYear.id, classId: { in: uniqueIds } }
    });
    if (validCount !== uniqueIds.length) {
      throw new RelationshipConflictError('One or more class IDs are not configured for this academic year.');
    }
  }

  let updated = null;
  await prisma.$transaction(async (tx) => {
    const setup = await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    updated = await tx.feeYearSetup.update({
      where: { schoolId_id: { schoolId, id: setup.id } },
      data: { noFeeClassIds: uniqueIds }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearSetup',
    entityId: updated.id,
    actionPerformed: 'SET_FEE_YEAR_NO_FEE_CLASSES',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label, noFeeClassIds: uniqueIds }
  });

  return updated;
}

export async function getClassSummary(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  const { defaultSourceYear } = await listCandidateSourceYears(schoolId, targetYear);
  const [evalResult, progressions, sourceClasses] = await Promise.all([
    evaluateYearValidation(schoolId, targetYear),
    prisma.academicYearClassProgression.findMany({ where: { schoolId, academicYearId: targetYear.id } }),
    defaultSourceYear
      ? prisma.academicYearClass.findMany({
          where: { schoolId, academicYearId: defaultSourceYear.id },
          include: { class: { select: { id: true, name: true } } }
        })
      : Promise.resolve([])
  ]);

  const srcClassIdSet = new Set(sourceClasses.map((c) => c.classId));
  const srcNameMap = new Map(sourceClasses.map((c) => [c.classId, c.name || c.class?.name]));
  const targetToProgSource = new Map(
    progressions.filter((p) => p.targetClassId && !p.isTerminal).map((p) => [p.targetClassId, p.sourceClassId])
  );

  const classes = evalResult.classSummaries.map((c) => {
    const suggestedSourceClassId = srcClassIdSet.has(c.classId)
      ? c.classId
      : (targetToProgSource.get(c.classId) || null);
    return {
      ...c,
      isNewClass: defaultSourceYear ? !srcClassIdSet.has(c.classId) : false,
      suggestedSourceClassId,
      suggestedSourceClassName: suggestedSourceClassId ? srcNameMap.get(suggestedSourceClassId) || null : null
    };
  });

  return {
    academicYear: targetYear,
    sourceYear: defaultSourceYear,
    classes,
    sections: evalResult.yearSections.map((s) => ({
      sectionId: s.sectionId,
      classId: s.classId,
      name: s.name || s.section?.name || 'Section'
    }))
  };
}

export async function listStudentAssignmentReview(schoolId, targetYear, query = {}) {
  if (!targetYear) throw new NotFoundError('Academic year');
  const evalResult = await evaluateYearValidation(schoolId, targetYear);

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
  const search = (query.search || '').trim().toLowerCase();

  let rows = evalResult.enrollments.map((enr) => {
    const matched = matchStructuresForEnrollment(evalResult.activeStructures, enr, enr.student?.gender);
    const totalPaise = matched.reduce((sum, m) => sum + toPaise(m.amount), 0);
    return {
      enrollmentId: enr.id,
      studentId: enr.studentId,
      admissionNumber: enr.student?.admissionNumber || null,
      studentName: enr.student
        ? `${enr.student.firstName}${enr.student.lastName ? ` ${enr.student.lastName}` : ''}`
        : 'Student',
      gender: enr.student?.gender || null,
      classId: enr.classId,
      className: enr.class?.name || null,
      sectionId: enr.sectionId,
      sectionName: enr.section?.name || null,
      rollNumber: enr.rollNumber || null,
      enrollmentStatus: enr.status,
      decision: enr.decision || null,
      matchedStructures: matched.map((m) => ({
        id: m.id,
        name: m.name,
        categoryName: m.feeCategory?.name || m.name,
        amount: Number(m.amount),
        dueDate: m.dueDate
      })),
      totalFee: fromPaise(totalPaise),
      hasNoStructure: matched.length === 0
    };
  });

  if (query.classId) rows = rows.filter((r) => r.classId === query.classId);
  if (query.sectionId) rows = rows.filter((r) => r.sectionId === query.sectionId);
  if (query.unassignedOnly === 'true') rows = rows.filter((r) => r.hasNoStructure);
  if (search) {
    rows = rows.filter(
      (r) =>
        r.studentName.toLowerCase().includes(search) ||
        (r.admissionNumber && r.admissionNumber.toLowerCase().includes(search))
    );
  }

  const total = rows.length;
  const totalPages = Math.ceil(total / limit) || 1;
  const sliced = rows.slice((page - 1) * limit, page * limit);

  return {
    students: sliced,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    },
    summary: {
      confirmedStudents: evalResult.counts.confirmedStudents,
      assignedStudents: evalResult.counts.assignedStudents,
      unassignedStudents: evalResult.counts.unassignedStudents
    }
  };
}

export async function listConcessionPlans(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  const { defaultSourceYear } = await listCandidateSourceYears(schoolId, targetYear);
  const srcFilter = defaultSourceYear ? sourceYearStructureWhere(defaultSourceYear) : { academicYearId: '__none__' };

  const [plans, previousConcessions, evalResult] = await Promise.all([
    prisma.feeYearConcessionPlan.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: {
        student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } },
        concessionCategory: { select: { id: true, name: true } }
      },
      orderBy: [{ createdAt: 'desc' }]
    }),
    defaultSourceYear
      ? prisma.feeConcession.findMany({
          where: {
            schoolId,
            status: 'Active',
            invoice: { status: { not: 'Cancelled' }, feeStructure: srcFilter }
          },
          include: {
            student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } },
            concessionCategory: { select: { id: true, name: true } },
            invoice: { select: { id: true, feeName: true, amount: true } }
          },
          orderBy: [{ createdAt: 'desc' }],
          take: 200
        })
      : Promise.resolve([]),
    evaluateYearValidation(schoolId, targetYear)
  ]);

  const studentFeePaiseMap = new Map();
  for (const enr of evalResult.enrollments) {
    const matched = matchStructuresForEnrollment(evalResult.activeStructures, enr, enr.student?.gender);
    studentFeePaiseMap.set(
      enr.studentId,
      matched.reduce((sum, m) => sum + toPaise(m.amount), 0)
    );
  }

  return {
    plans: plans.map((p) => ({
      ...p,
      value: Number(p.value),
      studentName: p.student ? `${p.student.firstName}${p.student.lastName ? ` ${p.student.lastName}` : ''}` : 'Student',
      admissionNumber: p.student?.admissionNumber || null,
      concessionCategoryName: p.concessionCategory?.name || null,
      matchedTotalFee: fromPaise(studentFeePaiseMap.get(p.studentId) || 0)
    })),
    previousYear: defaultSourceYear,
    previousConcessions: previousConcessions.map((c) => ({
      id: c.id,
      studentId: c.studentId,
      studentName: c.student ? `${c.student.firstName}${c.student.lastName ? ` ${c.student.lastName}` : ''}` : 'Student',
      admissionNumber: c.student?.admissionNumber || null,
      concessionCategoryId: c.concessionCategoryId,
      concessionCategoryName: c.concessionCategory?.name || null,
      concessionType: c.concessionType,
      valueType: c.valueType,
      value: Number(c.value),
      amount: Number(c.amount),
      invoiceFeeName: c.invoice?.feeName || null,
      invoiceAmount: Number(c.invoice?.amount || 0),
      description: c.description || null
    }))
  };
}

export async function createConcessionPlan(schoolId, targetYear, payload, actor) {
  assertSetupTargetYear(targetYear);
  const [student, category, enrollment, draftStructures] = await Promise.all([
    prisma.student.findFirst({ where: { schoolId, id: payload.studentId } }),
    prisma.concessionCategory.findFirst({ where: { schoolId, id: payload.concessionCategoryId } }),
    prisma.studentAcademicYearEnrollment.findFirst({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        studentId: payload.studentId,
        isDraft: false,
        status: { in: BILLABLE_ENROLLMENT_STATUSES }
      }
    }),
    prisma.feeYearStructureDraft.findMany({ where: { schoolId, academicYearId: targetYear.id } })
  ]);

  if (!student) throw new RelationshipConflictError('Student does not exist in this school');
  if (!category) throw new RelationshipConflictError('Concession category does not exist in this school');
  if (!enrollment) {
    throw new ConflictError(`Student does not have a confirmed enrolment in ${targetYear.label}.`);
  }

  if (payload.status !== 'DISCONTINUED' && payload.valueType === 'RUPEES') {
    const matched = matchStructuresForEnrollment(draftStructures, enrollment, student.gender);
    const totalFeePaise = matched.reduce((sum, m) => sum + toPaise(m.amount), 0);
    if (totalFeePaise === 0) {
      throw new ConflictError('Student has no matched draft fee structure to apply a fixed-amount concession against.');
    }
    if (toPaise(payload.value) > totalFeePaise) {
      throw new ValidationError(
        `Concession amount (₹${Number(payload.value).toLocaleString('en-IN')}) cannot exceed total matched fee (₹${fromPaise(totalFeePaise).toLocaleString('en-IN')}).`
      );
    }
  }

  let plan = null;
  await prisma.$transaction(async (tx) => {
    const setup = await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearConcessionPlan.findFirst({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        studentId: payload.studentId,
        concessionCategoryId: payload.concessionCategoryId
      }
    });
    if (existing) {
      throw new ConflictError('A concession plan for this student and category already exists for this academic year.');
    }
    plan = await tx.feeYearConcessionPlan.create({
      data: {
        schoolId,
        academicYearId: targetYear.id,
        setupId: setup.id,
        studentId: payload.studentId,
        concessionCategoryId: payload.concessionCategoryId,
        concessionType: payload.concessionType || 'Normal',
        valueType: payload.valueType,
        value: payload.value,
        reason: payload.reason ?? null,
        sourceConcessionId: payload.sourceConcessionId ?? null,
        status: payload.status || 'DRAFT',
        decidedById: actorId(actor),
        decidedAt: new Date()
      }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearConcessionPlan',
    entityId: plan.id,
    actionPerformed: 'CREATE_FEE_YEAR_CONCESSION_PLAN',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: {
      academicYear: targetYear.label,
      studentId: payload.studentId,
      valueType: payload.valueType,
      value: payload.value,
      reason: payload.reason || null
    }
  });

  return plan;
}

export async function updateConcessionPlan(schoolId, targetYear, id, payload, actor) {
  assertSetupTargetYear(targetYear);
  let updated = null;
  await prisma.$transaction(async (tx) => {
    await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearConcessionPlan.findFirst({
      where: { schoolId, academicYearId: targetYear.id, id },
      include: { student: { select: { gender: true } } }
    });
    if (!existing) throw new NotFoundError('Fee concession plan');

    const nextValueType = payload.valueType ?? existing.valueType;
    const nextValue = payload.value !== undefined ? Number(payload.value) : Number(existing.value);
    const nextStatus = payload.status ?? existing.status;

    if (nextValueType === 'PERCENTAGE' && nextValue > 100) {
      throw new ValidationError('Percentage value cannot exceed 100');
    }

    if (nextStatus !== 'DISCONTINUED' && nextValueType === 'RUPEES') {
      const [enrollment, draftStructures] = await Promise.all([
        tx.studentAcademicYearEnrollment.findFirst({
          where: { schoolId, academicYearId: targetYear.id, studentId: existing.studentId, isDraft: false }
        }),
        tx.feeYearStructureDraft.findMany({ where: { schoolId, academicYearId: targetYear.id } })
      ]);
      const matched = enrollment ? matchStructuresForEnrollment(draftStructures, enrollment, existing.student?.gender) : [];
      const totalFeePaise = matched.reduce((sum, m) => sum + toPaise(m.amount), 0);
      if (totalFeePaise === 0 || toPaise(nextValue) > totalFeePaise) {
        throw new ValidationError('Fixed concession amount exceeds student matched draft fee.');
      }
    }

    updated = await tx.feeYearConcessionPlan.update({
      where: { schoolId_id: { schoolId, id } },
      data: {
        ...(payload.concessionCategoryId !== undefined && { concessionCategoryId: payload.concessionCategoryId }),
        ...(payload.concessionType !== undefined && { concessionType: payload.concessionType }),
        ...(payload.valueType !== undefined && { valueType: payload.valueType }),
        ...(payload.value !== undefined && { value: payload.value }),
        ...(payload.reason !== undefined && { reason: payload.reason }),
        ...(payload.status !== undefined && { status: payload.status }),
        decidedById: actorId(actor),
        decidedAt: new Date()
      }
    });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearConcessionPlan',
    entityId: id,
    actionPerformed: 'UPDATE_FEE_YEAR_CONCESSION_PLAN',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: payload
  });

  return updated;
}

export async function deleteConcessionPlan(schoolId, targetYear, id, actor) {
  assertSetupTargetYear(targetYear);
  await prisma.$transaction(async (tx) => {
    await ensureDraftSetupTx(tx, schoolId, targetYear, actorId(actor));
    const existing = await tx.feeYearConcessionPlan.findFirst({
      where: { schoolId, academicYearId: targetYear.id, id }
    });
    if (!existing) throw new NotFoundError('Fee concession plan');
    await tx.feeYearConcessionPlan.delete({ where: { schoolId_id: { schoolId, id } } });
  });

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearConcessionPlan',
    entityId: id,
    actionPerformed: 'DELETE_FEE_YEAR_CONCESSION_PLAN',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYear: targetYear.label }
  });

  return { id, deleted: true };
}

/**
 * Read-only dependency check against Transport data (zero mutations on Transport).
 */
export async function checkTransportDependencies(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  const [busCategories, busCategoryConfigs, yearBusFees, enrollments] = await Promise.all([
    prisma.feeCategory.findMany({ where: { schoolId, categoryType: 'Bus' } }),
    prisma.feeYearCategoryConfig.findMany({
      where: { schoolId, academicYearId: targetYear.id, isActive: true, feeCategory: { categoryType: 'Bus' } }
    }),
    prisma.busFee.findMany({
      where: { schoolId, dueDate: { gte: targetYear.startDate, lte: targetYear.endDate } }
    }),
    prisma.studentAcademicYearEnrollment.findMany({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        isDraft: false,
        status: { in: BILLABLE_ENROLLMENT_STATUSES }
      },
      include: {
        student: {
          select: { id: true, firstName: true, lastName: true, admissionNumber: true, transportRouteId: true, busStopId: true, travelMode: true }
        },
        class: { select: { name: true } }
      }
    })
  ]);

  const transportStudents = enrollments.filter(
    (e) => e.student?.transportRouteId || e.student?.busStopId || e.student?.travelMode
  );

  const busFeeStructureCount = await prisma.feeYearStructureDraft.count({
    where: { schoolId, academicYearId: targetYear.id, feeCategory: { categoryType: 'Bus' } }
  });

  // Read-only readiness from Transport Academic-Year workflow tables (if available)
  let transportYearReadiness = null;
  if (prisma.transportYearSetup?.findFirst) {
    try {
      const [trSetup, trRoutes, trFeeDrafts, trAssignments] = await Promise.all([
        prisma.transportYearSetup.findFirst({ where: { schoolId, academicYearId: targetYear.id } }),
        prisma.transportYearRoute?.findMany
          ? prisma.transportYearRoute.findMany({ where: { schoolId, academicYearId: targetYear.id }, select: { id: true, isActive: true } })
          : Promise.resolve([]),
        prisma.transportYearBusFeeDraft?.findMany
          ? prisma.transportYearBusFeeDraft.findMany({ where: { schoolId, academicYearId: targetYear.id }, select: { id: true, status: true } })
          : Promise.resolve([]),
        prisma.transportYearAssignment?.findMany
          ? prisma.transportYearAssignment.findMany({ where: { schoolId, academicYearId: targetYear.id }, select: { id: true, status: true } })
          : Promise.resolve([])
      ]);

      const approvedAssignmentsCount = trAssignments.filter((a) => a.status === 'APPROVED').length;
      const proposedAssignmentsCount = trAssignments.filter((a) => a.status === 'PROPOSED').length;
      const readyFeeDraftsCount = trFeeDrafts.filter((f) => f.status === 'READY' || f.status === 'PUBLISHED').length;
      const pendingFeeDraftsCount = trFeeDrafts.length - readyFeeDraftsCount;
      const activeYearRoutesCount = trRoutes.filter((r) => r.isActive).length;

      transportYearReadiness = {
        setupStatus: trSetup?.status || 'NONE',
        approvedAt: trSetup?.approvedAt || null,
        activatedAt: trSetup?.activatedAt || null,
        activeYearRoutesCount,
        feeDraftsTotal: trFeeDrafts.length,
        readyFeeDraftsCount,
        pendingFeeDraftsCount,
        approvedAssignmentsCount,
        proposedAssignmentsCount
      };
    } catch (err) {
      const tableRef = String(err?.meta?.table || err?.message || '').toLowerCase();
      if (err?.code === 'P2021' && tableRef.includes('transport_year_')) {
        console.warn('[FeeYearSetup] Transport year tables not migrated yet (P2021); skipping transportYearReadiness.');
      } else {
        throw err;
      }
    }
  }

  const warnings = [];
  const hasTransportDraftFees = (transportYearReadiness?.readyFeeDraftsCount || 0) > 0;
  if (transportStudents.length > 0 && yearBusFees.length === 0 && busFeeStructureCount === 0 && !hasTransportDraftFees) {
    warnings.push({
      code: 'TRANSPORT_FEES_NOT_CONFIGURED',
      message: `${transportStudents.length} enrolled student(s) use school transport, but no bus fee slabs or transport fee drafts cover ${targetYear.label} (${targetYear.startDate} to ${targetYear.endDate}).`
    });
  }
  if (transportYearReadiness?.setupStatus === 'DRAFT') {
    warnings.push({
      code: 'TRANSPORT_SETUP_STILL_DRAFT',
      message: `Transport setup for ${targetYear.label} is still in DRAFT (${transportYearReadiness.pendingFeeDraftsCount} unconfirmed fee draft(s), ${transportYearReadiness.proposedAssignmentsCount} proposed student assignment(s)).`
    });
  }
  if (busCategories.length > 0 && busCategoryConfigs.length === 0) {
    warnings.push({
      code: 'BUS_CATEGORY_INACTIVE',
      message: `Transport ("Bus") fee category is currently not enabled in ${targetYear.label}.`
    });
  }
  if (enrollments.length === 0) {
    warnings.push({
      code: 'ENROLLMENTS_PENDING_FOR_TRANSPORT',
      message: `No confirmed enrolments exist in ${targetYear.label} yet to verify transport students.`
    });
  }

  return {
    academicYear: targetYear,
    busCategoriesCount: busCategories.length,
    hasBusCategoryActive: busCategoryConfigs.length > 0,
    busFeesInYearCount: yearBusFees.length,
    busFeeDraftsCount: busFeeStructureCount,
    transportStudentsCount: transportStudents.length,
    transportStudentsSample: transportStudents.slice(0, 20).map((e) => ({
      studentId: e.studentId,
      studentName: e.student ? `${e.student.firstName}${e.student.lastName ? ` ${e.student.lastName}` : ''}` : 'Student',
      admissionNumber: e.student?.admissionNumber || null,
      className: e.class?.name || null,
      travelMode: e.student?.travelMode || null
    })),
    transportYearReadiness,
    warnings
  };
}

export async function getReviewReport(schoolId, targetYear) {
  if (!targetYear) throw new NotFoundError('Academic year');
  const [evalResult, transportCheck] = await Promise.all([
    evaluateYearValidation(schoolId, targetYear),
    checkTransportDependencies(schoolId, targetYear)
  ]);

  return {
    academicYear: targetYear,
    setupStatus: evalResult.setup?.status || 'NOT_STARTED',
    derivedStatus: evalResult.derivedStatus,
    counts: evalResult.counts,
    classSummaries: evalResult.classSummaries,
    blockers: evalResult.blockers,
    warnings: [...evalResult.warnings, ...transportCheck.warnings],
    canPublish:
      evalResult.blockers.length === 0 &&
      Boolean(evalResult.setup) &&
      evalResult.setup.status !== 'PUBLISHED' &&
      !targetYear.isCurrent &&
      targetYear.status !== 'CLOSED',
    alreadyPublished: evalResult.setup?.status === 'PUBLISHED',
    canGenerateInvoices: Boolean(targetYear.isCurrent),
    invoiceGenerationMessage: targetYear.isCurrent
      ? 'Invoices can be generated for the current academic year.'
      : `Invoices for ${targetYear.label} can be generated after this year is made current.`
  };
}

export async function publishFeeYearSetup(schoolId, targetYear, actor) {
  assertSetupTargetYear(targetYear);

  let outcome = null;

  await prisma.$transaction(
    async (tx) => {
      const setup = await lockSetupForUpdate(schoolId, targetYear.id, tx);
      if (!setup) {
        throw new ConflictError(`No fee setup draft exists for ${targetYear.label}. Start Fee Setup first.`);
      }
      if (setup.status === 'PUBLISHED') {
        outcome = {
          alreadyPublished: true,
          periodsCreated: 0,
          structuresCreated: 0,
          setup
        };
        return;
      }

      const evalResult = await evaluateYearValidation(schoolId, targetYear, tx);
      if (evalResult.blockers.length > 0) {
        throw new ConflictError(evalResult.blockers[0].message, { blockers: evalResult.blockers });
      }

      const periodDrafts = evalResult.setup?.periodDrafts || [];
      const structureDrafts = evalResult.setup?.structureDrafts || [];
      const periodIdMap = new Map();
      let periodsCreated = 0;

      for (const pd of periodDrafts) {
        if (pd.publishedPeriodId) {
          periodIdMap.set(pd.id, pd.publishedPeriodId);
          continue;
        }
        const createdPeriod = await tx.feeCollectionPeriod.create({
          data: {
            schoolId,
            academicYearId: targetYear.id,
            name: pd.name,
            dueDate: pd.dueDate,
            displayOrder: pd.displayOrder
          }
        });
        await tx.feeYearCollectionPeriodDraft.update({
          where: { schoolId_id: { schoolId, id: pd.id } },
          data: { publishedPeriodId: createdPeriod.id }
        });
        periodIdMap.set(pd.id, createdPeriod.id);
        periodsCreated += 1;
      }

      let structuresCreated = 0;
      for (const sd of structureDrafts) {
        if (sd.publishedStructureId) continue;
        const singleClassId =
          sd.targetType === 'CLASS' && Array.isArray(sd.targetIds) && sd.targetIds.length === 1
            ? sd.targetIds[0]
            : null;
        const createdStructure = await tx.feeStructure.create({
          data: {
            schoolId,
            academicYearId: targetYear.id,
            feeCategoryId: sd.feeCategoryId,
            name: sd.name,
            amount: sd.amount,
            dueDate: sd.dueDate,
            targetType: sd.targetType,
            targetIds: sd.targetIds,
            classId: singleClassId,
            gender: sd.gender,
            collectionPeriodId: sd.collectionPeriodDraftId ? (periodIdMap.get(sd.collectionPeriodDraftId) || null) : null,
            customData: {
              sourceDraftId: sd.id,
              ...(sd.sourceStructureId ? { sourceStructureId: sd.sourceStructureId } : {})
            }
          }
        });
        await tx.feeYearStructureDraft.update({
          where: { schoolId_id: { schoolId, id: sd.id } },
          data: { publishedStructureId: createdStructure.id, status: 'READY' }
        });
        structuresCreated += 1;
      }

      const publishedSetup = await tx.feeYearSetup.update({
        where: { schoolId_id: { schoolId, id: setup.id } },
        data: {
          status: 'PUBLISHED',
          publishedById: actorId(actor),
          publishedAt: new Date()
        }
      });

      outcome = {
        alreadyPublished: false,
        periodsCreated,
        structuresCreated,
        setup: publishedSetup
      };
    },
    { maxWait: 15000, timeout: 60000 }
  );

  if (!outcome.alreadyPublished) {
    await createAuditLog({
      schoolId,
      entityType: 'FeeYearSetup',
      entityId: outcome.setup.id,
      actionPerformed: 'PUBLISH_FEE_YEAR_CONFIGURATION',
      userName: actorName(actor),
      userRole: actorRole(actor),
      modifiedFields: {
        academicYear: targetYear.label,
        periodsCreated: outcome.periodsCreated,
        structuresCreated: outcome.structuresCreated
      }
    });
  }

  return {
    ...outcome,
    message: outcome.alreadyPublished
      ? `Fee configuration for ${targetYear.label} is already published.`
      : `Published fee configuration for ${targetYear.label}. Invoices can be generated after this year is made current.`
  };
}

export async function unpublishFeeYearSetup(schoolId, targetYear, reason, actor) {
  assertSetupTargetYear(targetYear);
  let updated = null;
  let removedStructures = 0;
  let removedPeriods = 0;

  await prisma.$transaction(
    async (tx) => {
      const setup = await lockSetupForUpdate(schoolId, targetYear.id, tx);
      if (!setup) throw new NotFoundError('Fee year setup');
      if (setup.status !== 'PUBLISHED') {
        throw new ConflictError(`Fee configuration for ${targetYear.label} is not currently published.`);
      }

      const invoiceCount = await tx.invoice.count({
        where: { schoolId, feeStructure: { academicYearId: targetYear.id } }
      });
      if (invoiceCount > 0) {
        throw new ConflictError(
          `Cannot unpublish ${targetYear.label} because ${invoiceCount} invoice(s) already exist for this year.`
        );
      }

      const structureDrafts = await tx.feeYearStructureDraft.findMany({
        where: { schoolId, academicYearId: targetYear.id, publishedStructureId: { not: null } },
        select: { id: true, publishedStructureId: true }
      });
      const publishedStructureIds = structureDrafts.map((d) => d.publishedStructureId).filter(Boolean);
      if (publishedStructureIds.length > 0) {
        const delS = await tx.feeStructure.deleteMany({
          where: { schoolId, academicYearId: targetYear.id, id: { in: publishedStructureIds } }
        });
        removedStructures = delS.count;
        await tx.feeYearStructureDraft.updateMany({
          where: { schoolId, academicYearId: targetYear.id },
          data: { publishedStructureId: null, status: 'DRAFT' }
        });
      }

      const periodDrafts = await tx.feeYearCollectionPeriodDraft.findMany({
        where: { schoolId, academicYearId: targetYear.id, publishedPeriodId: { not: null } },
        select: { id: true, publishedPeriodId: true }
      });
      const publishedPeriodIds = periodDrafts.map((d) => d.publishedPeriodId).filter(Boolean);
      if (publishedPeriodIds.length > 0) {
        const delP = await tx.feeCollectionPeriod.deleteMany({
          where: { schoolId, academicYearId: targetYear.id, id: { in: publishedPeriodIds } }
        });
        removedPeriods = delP.count;
        await tx.feeYearCollectionPeriodDraft.updateMany({
          where: { schoolId, academicYearId: targetYear.id },
          data: { publishedPeriodId: null }
        });
      }

      updated = await tx.feeYearSetup.update({
        where: { schoolId_id: { schoolId, id: setup.id } },
        data: {
          status: 'DRAFT',
          unpublishedById: actorId(actor),
          unpublishedAt: new Date(),
          unpublishReason: reason
        }
      });
    },
    { maxWait: 15000, timeout: 60000 }
  );

  await createAuditLog({
    schoolId,
    entityType: 'FeeYearSetup',
    entityId: updated.id,
    actionPerformed: 'UNPUBLISH_FEE_YEAR_CONFIGURATION',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: {
      academicYear: targetYear.label,
      reason,
      removedStructures,
      removedPeriods
    }
  });

  return { setup: updated, removedStructures, removedPeriods };
}
