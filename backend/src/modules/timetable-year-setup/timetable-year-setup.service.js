import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  ConflictError,
  NotFoundError,
  TenantAccessError,
  ValidationError
} from '../../utils/app-error.js';
import { assertAcademicYearWritable, isStaffExitedForYear } from '../academic-years/year-setup.helper.js';
import * as timetableService from '../timetables/timetable.service.js';
import * as timetableRepository from '../timetables/timetable.repository.js';

const actorName = (actor) => actor?.email || actor?.name || 'Administrator';
const actorRole = (actor) => actor?.systemRole || actor?.role || null;
const actorId = (actor) => actor?.id || actor?.userId || actor?.sub || null;
const TX_OPTIONS = Object.freeze({ maxWait: 15000, timeout: 30000 });

function normName(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

async function lockSetupForUpdate(schoolId, academicYearId, tx) {
  const rows = await tx.$queryRaw`
    SELECT id, school_id AS "schoolId", academic_year_id AS "academicYearId",
           status, source_year_id AS "sourceYearId", no_timetable_class_ids AS "noTimetableClassIds",
           published_by_id AS "publishedById", published_at AS "publishedAt"
    FROM "timetable_year_setups"
    WHERE "school_id" = ${schoolId}::uuid
      AND "academic_year_id" = ${academicYearId}::uuid
    FOR UPDATE
  `;
  return rows[0] || null;
}

async function ensureSetupRowTx(tx, schoolId, academicYearId, userId, sourceYearId = null) {
  const existing = await tx.timetableYearSetup.findUnique({
    where: { schoolId_academicYearId: { schoolId, academicYearId } }
  });
  if (existing) return existing;
  return tx.timetableYearSetup.create({
    data: {
      schoolId,
      academicYearId,
      status: 'DRAFT',
      sourceYearId: sourceYearId || null,
      startedById: userId || null
    }
  });
}

async function loadTargetYearStructure(schoolId, academicYear, tx = prisma) {
  const yearId = academicYear.id;
  if (!academicYear.isCurrent) {
    const [yearClasses, yearSections, yearSubjects, yearStaff] = await Promise.all([
      tx.academicYearClass.findMany({
        where: { schoolId, academicYearId: yearId },
        include: { class: { select: { id: true, name: true, gradeLevel: true } } },
        orderBy: [{ gradeLevel: 'asc' }, { name: 'asc' }]
      }),
      tx.academicYearSection.findMany({
        where: { schoolId, academicYearId: yearId },
        include: { section: { select: { id: true, name: true, classId: true } } },
        orderBy: [{ name: 'asc' }]
      }),
      tx.academicYearSubject.findMany({
        where: { schoolId, academicYearId: yearId },
        select: { subjectId: true, name: true, code: true }
      }),
      tx.staffAcademicYear.findMany({
        where: { schoolId, academicYearId: yearId },
        include: { staffProfile: { include: { user: { select: { isActive: true } } } } }
      })
    ]);

    return {
      isNonCurrent: true,
      classes: yearClasses.map((c) => ({
        id: c.classId,
        name: c.name || c.class?.name || '',
        gradeLevel: c.gradeLevel ?? c.class?.gradeLevel ?? null
      })),
      sections: yearSections.map((s) => ({
        id: s.sectionId,
        classId: s.classId,
        name: s.name || s.section?.name || ''
      })),
      subjects: yearSubjects.map((s) => ({ id: s.subjectId, name: s.name, code: s.code })),
      staff: yearStaff.map((r) => ({
        ...r.staffProfile,
        rosterStatus: r.rosterStatus,
        yearStaffType: r.staffType
      }))
    };
  }

  const [classes, sections, subjects, staff] = await Promise.all([
    tx.class.findMany({ where: { schoolId }, orderBy: [{ gradeLevel: 'asc' }, { name: 'asc' }] }),
    tx.section.findMany({ where: { schoolId }, orderBy: [{ name: 'asc' }] }),
    tx.subject.findMany({ where: { schoolId }, select: { id: true, name: true, code: true } }),
    tx.staffProfile.findMany({
      where: { schoolId },
      include: { user: { select: { isActive: true } } }
    })
  ]);

  return {
    isNonCurrent: false,
    classes: classes.map((c) => ({ id: c.id, name: c.name, gradeLevel: c.gradeLevel })),
    sections: sections.map((s) => ({ id: s.id, classId: s.classId, name: s.name })),
    subjects,
    staff: staff.map((s) => ({ ...s, rosterStatus: 'CONTINUING', yearStaffType: s.staffType }))
  };
}

async function loadSourceSections(schoolId, sourceYear, tx = prisma) {
  const yearRows = await tx.academicYearSection.findMany({
    where: { schoolId, academicYearId: sourceYear.id },
    include: {
      section: { select: { id: true, name: true, classId: true } }
    },
    orderBy: [{ name: 'asc' }]
  });
  if (yearRows.length > 0) {
    return yearRows.map((r) => ({
      id: r.sectionId,
      classId: r.classId,
      name: r.name || r.section?.name || ''
    }));
  }
  const sections = await tx.section.findMany({
    where: { schoolId },
    orderBy: [{ name: 'asc' }]
  });
  return sections.map((s) => ({ id: s.id, classId: s.classId, name: s.name }));
}

function resolveSectionMappingPlan({
  sourceSections,
  targetSections,
  sourcePeriods,
  targetClassesById,
  explicitMapping = {}
}) {
  const targetById = new Map(targetSections.map((s) => [s.id, s]));
  const targetByClass = new Map();
  for (const s of targetSections) {
    if (!targetByClass.has(s.classId)) targetByClass.set(s.classId, []);
    targetByClass.get(s.classId).push(s);
  }

  const periodCountBySourceSec = new Map();
  for (const p of sourcePeriods) {
    const key = p.sectionId || `CLASS_ONLY:${p.classId}`;
    periodCountBySourceSec.set(key, (periodCountBySourceSec.get(key) || 0) + 1);
  }

  const resolvedMap = new Map(); // sourceSectionId -> targetSectionId | null
  const mappingDetails = [];
  const unmappedSourceSections = [];

  for (const src of sourceSections) {
    const count = periodCountBySourceSec.get(src.id) || 0;
    const classTargetSections = targetByClass.get(src.classId) || [];
    const targetClassExists = targetClassesById.has(src.classId);

    if (Object.prototype.hasOwnProperty.call(explicitMapping, src.id)) {
      const chosen = explicitMapping[src.id];
      if (chosen === null) {
        resolvedMap.set(src.id, null);
        mappingDetails.push({
          sourceSectionId: src.id,
          sourceSectionName: src.name,
          classId: src.classId,
          targetSectionId: null,
          targetSectionName: null,
          status: 'SKIPPED',
          periodCount: count
        });
        continue;
      }
      const tgt = targetById.get(chosen);
      if (!tgt || tgt.classId !== src.classId) {
        throw new ValidationError(
          `Mapped target section '${chosen}' does not exist in target year for class`
        );
      }
      resolvedMap.set(src.id, tgt.id);
      mappingDetails.push({
        sourceSectionId: src.id,
        sourceSectionName: src.name,
        classId: src.classId,
        targetSectionId: tgt.id,
        targetSectionName: tgt.name,
        status: 'EXPLICIT',
        periodCount: count
      });
      continue;
    }

    if (!targetClassExists) {
      resolvedMap.set(src.id, null);
      if (count > 0) {
        unmappedSourceSections.push({
          sourceSectionId: src.id,
          sourceSectionName: src.name,
          classId: src.classId,
          reason: 'Class not configured in target year',
          periodCount: count
        });
      }
      continue;
    }

    // Strict check: only auto-match same ID if its name ALSO matches in target year's AcademicYearSection
    const sameId = classTargetSections.find((s) => s.id === src.id);
    if (sameId && normName(sameId.name) === normName(src.name)) {
      resolvedMap.set(src.id, sameId.id);
      mappingDetails.push({
        sourceSectionId: src.id,
        sourceSectionName: src.name,
        classId: src.classId,
        targetSectionId: sameId.id,
        targetSectionName: sameId.name,
        status: 'AUTO_MATCHED',
        periodCount: count
      });
      continue;
    }

    // Unambiguous normalized-name match within target year's AcademicYearSection for this class
    const nameMatches = classTargetSections.filter((s) => normName(s.name) === normName(src.name));
    if (nameMatches.length === 1) {
      resolvedMap.set(src.id, nameMatches[0].id);
      mappingDetails.push({
        sourceSectionId: src.id,
        sourceSectionName: src.name,
        classId: src.classId,
        targetSectionId: nameMatches[0].id,
        targetSectionName: nameMatches[0].name,
        status: 'NAME_MATCHED',
        periodCount: count
      });
      continue;
    }

    // Renamed or removed section: leave unmapped for explicit admin review per Section 12.3
    resolvedMap.set(src.id, null);
    if (count > 0) {
      unmappedSourceSections.push({
        sourceSectionId: src.id,
        sourceSectionName: src.name,
        classId: src.classId,
        reason: 'Section was renamed or removed in target year; select mapping or create new schedule',
        periodCount: count
      });
    }
  }

  const mappedTargetIds = new Set(Array.from(resolvedMap.values()).filter(Boolean));
  const unmappedTargetSections = targetSections
    .filter((s) => !mappedTargetIds.has(s.id))
    .map((s) => ({
      targetSectionId: s.id,
      targetSectionName: s.name,
      classId: s.classId,
      className: targetClassesById.get(s.classId)?.name || null
    }));

  return { resolvedMap, mappingDetails, unmappedSourceSections, unmappedTargetSections };
}

function buildChecklist({ yearScope, setup, periods, structure, template }) {
  const noTimetableSet = new Set(setup?.noTimetableClassIds || []);
  const blockers = [];
  const warnings = [];

  if (!template || (template.slots || []).filter((s) => s.slotType === 'PERIOD').length === 0) {
    blockers.push({
      code: 'NO_TEMPLATE',
      message: 'Configure a period template before publishing.'
    });
  }

  if (periods.length === 0) {
    blockers.push({
      code: 'NO_PERIODS',
      message: 'At least one timetable period is required before publishing.'
    });
  }

  const reviewPeriods = periods.filter((p) => p.needsReview);
  if (reviewPeriods.length > 0) {
    blockers.push({
      code: 'NEEDS_REVIEW',
      count: reviewPeriods.length,
      message: `${reviewPeriods.length} period(s) still require review before publishing.`
    });
  }

  const missingTeacherPeriods = periods.filter((p) => !p.teacherId);
  if (missingTeacherPeriods.length > 0) {
    blockers.push({
      code: 'MISSING_TEACHER',
      count: missingTeacherPeriods.length,
      message: `${missingTeacherPeriods.length} period(s) do not have an assigned teacher.`
    });
  }

  const missingSubjectPeriods = periods.filter((p) => !p.subjectId);
  if (missingSubjectPeriods.length > 0) {
    blockers.push({
      code: 'MISSING_SUBJECT',
      count: missingSubjectPeriods.length,
      message: `${missingSubjectPeriods.length} period(s) do not have a subject.`
    });
  }

  // Check exited / NOT_CONTINUING teachers on periods
  const staffById = new Map(structure.staff.map((s) => [s.id, s]));
  let exitedCount = 0;
  for (const p of periods) {
    if (!p.teacherId) continue;
    const st = staffById.get(p.teacherId);
    if (!st) {
      exitedCount += 1;
      continue;
    }
    if (structure.isNonCurrent && st.rosterStatus === 'NOT_CONTINUING') {
      exitedCount += 1;
      continue;
    }
    if (isStaffExitedForYear(st, yearScope).exited) {
      exitedCount += 1;
    }
  }
  if (exitedCount > 0) {
    blockers.push({
      code: 'EXITED_OR_INVALID_TEACHER',
      count: exitedCount,
      message: `${exitedCount} period(s) assign a teacher who has exited or is not continuing in ${yearScope.label}.`
    });
  }

  // Check classes / sections with 0 periods (unless class is marked noTimetable)
  const sectionsByClass = new Map();
  for (const sec of structure.sections) {
    if (!sectionsByClass.has(sec.classId)) sectionsByClass.set(sec.classId, []);
    sectionsByClass.get(sec.classId).push(sec);
  }

  const emptyUnits = [];
  for (const cls of structure.classes) {
    if (noTimetableSet.has(cls.id)) continue;
    const secs = sectionsByClass.get(cls.id) || [];
    if (secs.length === 0) {
      const cnt = periods.filter((p) => p.classId === cls.id).length;
      if (cnt === 0) {
        emptyUnits.push({ classId: cls.id, className: cls.name, sectionId: null, sectionName: null });
      }
    } else {
      for (const sec of secs) {
        const cnt = periods.filter((p) => p.classId === cls.id && p.sectionId === sec.id).length;
        if (cnt === 0) {
          emptyUnits.push({
            classId: cls.id,
            className: cls.name,
            sectionId: sec.id,
            sectionName: sec.name
          });
        }
      }
    }
  }

  if (emptyUnits.length > 0) {
    blockers.push({
      code: 'EMPTY_CLASSES',
      count: emptyUnits.length,
      units: emptyUnits,
      message: `${emptyUnits.length} class/section unit(s) have 0 periods and are not marked "No Timetable".`
    });
  }

  return {
    canPublish: blockers.length === 0,
    blockers,
    warnings,
    emptyUnits
  };
}

export async function getOverview(schoolId, yearScope, { sourceYearId = null } = {}) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');

  const [allYears, setup, template, periods, structure] = await Promise.all([
    prisma.academicYear.findMany({
      where: { schoolId, id: { not: yearScope.id } },
      orderBy: { startDate: 'desc' },
      select: { id: true, label: true, status: true, isCurrent: true, startDate: true, endDate: true }
    }),
    prisma.timetableYearSetup.findUnique({
      where: { schoolId_academicYearId: { schoolId, academicYearId: yearScope.id } }
    }),
    timetableRepository.findTemplate(schoolId, prisma, yearScope.id),
    prisma.timetablePeriod.findMany({
      where: { schoolId, academicYearId: yearScope.id },
      select: {
        id: true,
        classId: true,
        sectionId: true,
        subjectId: true,
        teacherId: true,
        needsReview: true,
        reviewReason: true
      }
    }),
    loadTargetYearStructure(schoolId, yearScope, prisma)
  ]);

  const previousYears = [];
  for (const y of allYears) {
    const [pCount, tCount] = await Promise.all([
      prisma.timetablePeriod.count({ where: { schoolId, academicYearId: y.id } }),
      prisma.timetableTemplate.count({ where: { schoolId, academicYearId: y.id } })
    ]);
    previousYears.push({ ...y, periodCount: pCount, hasTemplate: tCount > 0 });
  }

  const defaultSourceYearId =
    sourceYearId ||
    setup?.sourceYearId ||
    previousYears.find((y) => y.isCurrent && (y.periodCount > 0 || y.hasTemplate))?.id ||
    previousYears.find((y) => y.periodCount > 0 || y.hasTemplate)?.id ||
    previousYears[0]?.id ||
    null;

  const noTimetableSet = new Set(setup?.noTimetableClassIds || []);
  const sectionsByClass = new Map();
  for (const sec of structure.sections) {
    if (!sectionsByClass.has(sec.classId)) sectionsByClass.set(sec.classId, []);
    sectionsByClass.get(sec.classId).push(sec);
  }

  const classesSummary = structure.classes.map((cls) => {
    const secs = sectionsByClass.get(cls.id) || [];
    const clsPeriods = periods.filter((p) => p.classId === cls.id);
    return {
      classId: cls.id,
      className: cls.name,
      noTimetable: noTimetableSet.has(cls.id),
      periodCount: clsPeriods.length,
      needsReviewCount: clsPeriods.filter((p) => p.needsReview).length,
      sections: secs.map((sec) => {
        const sp = clsPeriods.filter((p) => p.sectionId === sec.id);
        return {
          sectionId: sec.id,
          sectionName: sec.name,
          periodCount: sp.length,
          needsReviewCount: sp.filter((p) => p.needsReview).length
        };
      })
    };
  });

  const checklist = buildChecklist({ yearScope, setup, periods, structure, template });

  return {
    year: yearScope,
    setup: setup || null,
    status: setup?.status || 'NOT_STARTED',
    isLive: Boolean(yearScope.isCurrent && setup?.status === 'PUBLISHED'),
    previousYears,
    defaultSourceYearId,
    template: template ? timetableService.formatTemplate(template, { includeYearMeta: true }) : null,
    prerequisites: {
      classesConfigured: structure.classes.length > 0,
      classCount: structure.classes.length,
      sectionCount: structure.sections.length,
      subjectsConfigured: structure.subjects.length > 0,
      subjectCount: structure.subjects.length,
      staffCount: structure.staff.filter((s) => s.rosterStatus !== 'NOT_CONTINUING').length,
      pendingStaffCount: structure.staff.filter((s) => s.rosterStatus === 'PENDING').length
    },
    stats: {
      totalPeriods: periods.length,
      needsReviewCount: periods.filter((p) => p.needsReview).length,
      missingTeacherCount: periods.filter((p) => !p.teacherId).length,
      emptyUnitsCount: checklist.emptyUnits.length
    },
    checklist,
    classesSummary
  };
}

export async function startSetup(schoolId, yearScope, { mode = 'COPY', sourceYearId = null }, actor = {}) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');
  assertAcademicYearWritable(yearScope);

  if (sourceYearId && sourceYearId === yearScope.id) {
    throw new ValidationError('Source year cannot be the same as the target year');
  }

  const setup = await prisma.$transaction(async (tx) => {
    const existing = await tx.timetableYearSetup.findUnique({
      where: { schoolId_academicYearId: { schoolId, academicYearId: yearScope.id } }
    });
    if (existing) {
      return tx.timetableYearSetup.update({
        where: { id: existing.id },
        data: {
          sourceYearId: mode === 'SCRATCH' ? null : (sourceYearId ?? existing.sourceYearId)
        }
      });
    }
    return tx.timetableYearSetup.create({
      data: {
        schoolId,
        academicYearId: yearScope.id,
        status: yearScope.isCurrent ? 'PUBLISHED' : 'DRAFT',
        sourceYearId: mode === 'SCRATCH' ? null : (sourceYearId || null),
        startedById: actorId(actor),
        ...(yearScope.isCurrent ? { publishedById: actorId(actor), publishedAt: new Date() } : {})
      }
    });
  }, TX_OPTIONS);

  createAuditLog({
    schoolId,
    entityType: 'TimetableYearSetup',
    entityId: setup.id,
    actionPerformed: 'START_TIMETABLE_YEAR_SETUP',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYearId: yearScope.id, mode, sourceYearId }
  }).catch(() => {});

  return getOverview(schoolId, yearScope, { sourceYearId: setup.sourceYearId });
}

export async function copyTemplate(schoolId, yearScope, { sourceYearId, dryRun = false }, actor = {}) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');
  assertAcademicYearWritable(yearScope);

  if (sourceYearId === yearScope.id) {
    throw new ValidationError('Source and target academic year cannot be the same');
  }

  const [sourceYear, sourceTemplate, targetTemplate] = await Promise.all([
    prisma.academicYear.findFirst({ where: { schoolId, id: sourceYearId } }),
    timetableRepository.findTemplate(schoolId, prisma, sourceYearId),
    timetableRepository.findTemplate(schoolId, prisma, yearScope.id)
  ]);

  if (!sourceYear) throw new NotFoundError('Source academic year');
  if (!sourceTemplate || (sourceTemplate.slots || []).length === 0) {
    throw new NotFoundError(`No period template found in source year ${sourceYear.label}`);
  }

  const targetPeriodsCount = targetTemplate
    ? await prisma.timetablePeriod.count({ where: { schoolId, academicYearId: yearScope.id } })
    : 0;

  if (targetPeriodsCount > 0 && !dryRun) {
    throw new ConflictError(
      `Target year ${yearScope.label} already has ${targetPeriodsCount} periods configured. Edit the template directly to preserve linked slots.`
    );
  }

  if (dryRun) {
    return {
      dryRun: true,
      sourceYear: { id: sourceYear.id, label: sourceYear.label },
      sourceTemplate: timetableService.formatTemplate(sourceTemplate, { includeYearMeta: true }),
      targetHasTemplate: Boolean(targetTemplate),
      targetHasPeriods: targetPeriodsCount > 0,
      slotCount: sourceTemplate.slots.length
    };
  }

  const saved = await prisma.$transaction(async (tx) => {
    const template = await timetableRepository.saveTemplate(
      schoolId,
      {
        name: sourceTemplate.name,
        academicYearId: yearScope.id,
        slots: sourceTemplate.slots.map((s) => ({
          slotType: s.slotType,
          label: s.label,
          startTime: s.startTime,
          endTime: s.endTime
        }))
      },
      tx
    );
    await ensureSetupRowTx(tx, schoolId, yearScope.id, actorId(actor), sourceYearId);
    return template;
  }, TX_OPTIONS);

  createAuditLog({
    schoolId,
    entityType: 'TimetableTemplate',
    entityId: saved.id,
    actionPerformed: 'COPY_TIMETABLE_TEMPLATE',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { sourceYearId, targetYearId: yearScope.id, slotCount: saved.slots?.length || 0 }
  }).catch(() => {});

  return {
    dryRun: false,
    template: timetableService.formatTemplate(saved, { includeYearMeta: true }),
    slotCount: saved.slots?.length || 0
  };
}

export async function carryForwardTimetable(
  schoolId,
  yearScope,
  { sourceYearId, sectionMapping = {}, classIds = null, dryRun = false },
  actor = {}
) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');
  assertAcademicYearWritable(yearScope);

  if (sourceYearId === yearScope.id) {
    throw new ValidationError('Source and target academic year cannot be the same');
  }

  const sourceYear = await prisma.academicYear.findFirst({ where: { schoolId, id: sourceYearId } });
  if (!sourceYear) throw new NotFoundError('Source academic year');

  const [sourceTemplate, targetTemplate, sourcePeriods, targetPeriods, structure, sourceSections] =
    await Promise.all([
      timetableRepository.findTemplate(schoolId, prisma, sourceYearId),
      timetableRepository.findTemplate(schoolId, prisma, yearScope.id),
      prisma.timetablePeriod.findMany({
        where: {
          schoolId,
          academicYearId: sourceYearId,
          ...(Array.isArray(classIds) && classIds.length > 0 ? { classId: { in: classIds } } : {})
        },
        include: {
          class: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } },
          subject: { select: { id: true, name: true } },
          teacher: { select: { id: true, name: true } }
        },
        orderBy: [{ dayOfWeek: 'asc' }, { periodNumber: 'asc' }]
      }),
      prisma.timetablePeriod.findMany({
        where: { schoolId, academicYearId: yearScope.id },
        select: {
          id: true,
          classId: true,
          sectionId: true,
          dayOfWeek: true,
          periodNumber: true,
          teacherId: true,
          carriedFromPeriodId: true
        }
      }),
      loadTargetYearStructure(schoolId, yearScope, prisma),
      loadSourceSections(schoolId, sourceYear, prisma)
    ]);

  const targetClassesById = new Map(structure.classes.map((c) => [c.id, c]));
  const targetSectionsByClass = new Map();
  for (const s of structure.sections) {
    if (!targetSectionsByClass.has(s.classId)) targetSectionsByClass.set(s.classId, []);
    targetSectionsByClass.get(s.classId).push(s);
  }
  const targetSubjectsById = new Map(structure.subjects.map((s) => [s.id, s]));
  const targetStaffById = new Map(structure.staff.map((s) => [s.id, s]));

  // Map template slots by periodNumber in target template
  const targetPeriodSlotsByNumber = new Map();
  let pNum = 0;
  for (const slot of targetTemplate?.slots || []) {
    if (slot.slotType === 'PERIOD') {
      pNum += 1;
      targetPeriodSlotsByNumber.set(pNum, slot);
    }
  }

  const mappingPlan = resolveSectionMappingPlan({
    sourceSections,
    targetSections: structure.sections,
    sourcePeriods,
    targetClassesById,
    explicitMapping: sectionMapping
  });

  const existingCarriedIds = new Set(targetPeriods.map((p) => p.carriedFromPeriodId).filter(Boolean));
  const occupiedClassSlots = new Set(
    targetPeriods.map((p) => `${p.classId}:${p.sectionId || 'ALL'}:${p.dayOfWeek}:${p.periodNumber}`)
  );
  const occupiedTeacherSlots = new Set(
    targetPeriods.filter((p) => p.teacherId).map((p) => `${p.teacherId}:${p.dayOfWeek}:${p.periodNumber}`)
  );

  const toCreate = [];
  const skipped = [];
  const flaggedForReview = [];
  let alreadyCarriedCount = 0;

  for (const src of sourcePeriods) {
    if (existingCarriedIds.has(src.id)) {
      alreadyCarriedCount += 1;
      continue;
    }

    if (!targetClassesById.has(src.classId)) {
      skipped.push({ sourcePeriodId: src.id, reason: 'Class not present in target year' });
      continue;
    }

    const classTargetSections = targetSectionsByClass.get(src.classId) || [];
    let targetSectionId = null;

    if (src.sectionId) {
      targetSectionId = mappingPlan.resolvedMap.get(src.sectionId) || null;
      if (!targetSectionId) {
        skipped.push({
          sourcePeriodId: src.id,
          className: src.class?.name || null,
          sectionName: src.section?.name || null,
          reason: 'Source section not mapped in target year'
        });
        continue;
      }
    } else if (classTargetSections.length > 0) {
      skipped.push({
        sourcePeriodId: src.id,
        className: src.class?.name || null,
        reason: 'Source period had no section but target class has sections'
      });
      continue;
    }

    const slotKey = `${src.classId}:${targetSectionId || 'ALL'}:${src.dayOfWeek}:${src.periodNumber}`;
    if (occupiedClassSlots.has(slotKey)) {
      skipped.push({
        sourcePeriodId: src.id,
        reason: 'Target class/section slot already has a period'
      });
      continue;
    }

    const reasons = [];
    let targetSubjectId = src.subjectId || null;
    if (targetSubjectId && !targetSubjectsById.has(targetSubjectId)) {
      targetSubjectId = null;
      reasons.push(`Subject '${src.subject?.name || 'previous'}' not configured in ${yearScope.label}`);
    }
    if (!targetSubjectId) {
      if (reasons.length === 0) reasons.push('Subject needs assignment');
    }

    let targetTeacherId = src.teacherId || null;
    if (targetTeacherId) {
      const staff = targetStaffById.get(targetTeacherId);
      if (!staff) {
        targetTeacherId = null;
        reasons.push(`Teacher '${src.teacher?.name || 'previous'}' not in ${yearScope.label} staff roster`);
      } else if (structure.isNonCurrent && staff.rosterStatus === 'NOT_CONTINUING') {
        targetTeacherId = null;
        reasons.push(`Teacher '${staff.name}' is marked Not Continuing`);
      } else {
        const exitCheck = isStaffExitedForYear(staff, yearScope);
        if (exitCheck.exited) {
          targetTeacherId = null;
          reasons.push(`Teacher '${staff.name}' exited prior to ${yearScope.label}`);
        } else {
          const tKey = `${targetTeacherId}:${src.dayOfWeek}:${src.periodNumber}`;
          if (occupiedTeacherSlots.has(tKey)) {
            targetTeacherId = null;
            reasons.push(`Teacher '${staff.name}' has a conflict on day ${src.dayOfWeek} period ${src.periodNumber}`);
          } else {
            occupiedTeacherSlots.add(tKey);
          }
        }
      }
    } else {
      reasons.push('Teacher not assigned');
    }

    // Link target template slot by period number if available
    const matchedSlot = targetPeriodSlotsByNumber.get(src.periodNumber) || null;
    if (targetTemplate && !matchedSlot) {
      reasons.push(`Template has no Period ${src.periodNumber}`);
    }

    const needsReview = reasons.length > 0;
    const reviewReason = needsReview ? reasons.join('; ').slice(0, 255) : null;

    occupiedClassSlots.add(slotKey);
    const periodRow = {
      schoolId,
      academicYearId: yearScope.id,
      classId: src.classId,
      sectionId: targetSectionId,
      subjectId: targetSubjectId,
      teacherId: targetTeacherId,
      templateSlotId: matchedSlot?.id || null,
      carriedFromPeriodId: src.id,
      dayOfWeek: src.dayOfWeek,
      periodNumber: src.periodNumber,
      startTime: matchedSlot ? matchedSlot.startTime : src.startTime,
      endTime: matchedSlot ? matchedSlot.endTime : src.endTime,
      roomNumber: src.roomNumber || null,
      needsReview,
      reviewReason
    };
    toCreate.push(periodRow);
    if (needsReview) {
      flaggedForReview.push({
        sourcePeriodId: src.id,
        classId: src.classId,
        className: src.class?.name || null,
        sectionId: targetSectionId,
        dayOfWeek: src.dayOfWeek,
        periodNumber: src.periodNumber,
        reviewReason
      });
    }
  }

  const summary = {
    dryRun,
    sourceYear: { id: sourceYear.id, label: sourceYear.label },
    targetYear: { id: yearScope.id, label: yearScope.label },
    hasSourceTemplate: Boolean(sourceTemplate),
    hasTargetTemplate: Boolean(targetTemplate),
    totalSourcePeriods: sourcePeriods.length,
    alreadyCarriedCount,
    willCreateCount: toCreate.length,
    cleanCount: toCreate.filter((r) => !r.needsReview).length,
    needsReviewCount: flaggedForReview.length,
    skippedCount: skipped.length,
    mappingDetails: mappingPlan.mappingDetails,
    unmappedSourceSections: mappingPlan.unmappedSourceSections,
    unmappedTargetSections: mappingPlan.unmappedTargetSections,
    flaggedPreview: flaggedForReview.slice(0, 25),
    skippedPreview: skipped.slice(0, 25)
  };

  if (dryRun) {
    return summary;
  }

  await prisma.$transaction(async (tx) => {
    const setup = await ensureSetupRowTx(tx, schoolId, yearScope.id, actorId(actor), sourceYearId);
    if (toCreate.length > 0) {
      await tx.timetablePeriod.createMany({ data: toCreate });
    }
    // Non-current published setup reverts to DRAFT when new periods are carried in (Section 12.5)
    if (!yearScope.isCurrent && setup.status === 'PUBLISHED' && toCreate.length > 0) {
      await tx.timetableYearSetup.update({
        where: { id: setup.id },
        data: {
          status: 'DRAFT',
          unpublishedById: actorId(actor),
          unpublishedAt: new Date(),
          unpublishReason: 'Carried forward additional periods'
        }
      });
    }
  }, TX_OPTIONS);

  createAuditLog({
    schoolId,
    entityType: 'TimetableYearSetup',
    entityId: yearScope.id,
    actionPerformed: 'CARRY_FORWARD_TIMETABLE',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: {
      sourceYearId,
      targetYearId: yearScope.id,
      created: toCreate.length,
      needsReview: flaggedForReview.length,
      skipped: skipped.length
    }
  }).catch(() => {});

  return {
    ...summary,
    createdCount: toCreate.length
  };
}

export async function toggleNoTimetableClass(schoolId, yearScope, classId, noTimetable, actor = {}) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');
  assertAcademicYearWritable(yearScope);

  const setup = await prisma.$transaction(async (tx) => {
    const row = await ensureSetupRowTx(tx, schoolId, yearScope.id, actorId(actor), null);
    const set = new Set(row.noTimetableClassIds || []);
    if (noTimetable) set.add(classId);
    else set.delete(classId);
    return tx.timetableYearSetup.update({
      where: { id: row.id },
      data: { noTimetableClassIds: Array.from(set) }
    });
  }, TX_OPTIONS);

  return {
    classId,
    noTimetable,
    noTimetableClassIds: setup.noTimetableClassIds
  };
}

export async function getReviewSummary(schoolId, yearScope) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');

  const [setup, template, allPeriods, structure] = await Promise.all([
    prisma.timetableYearSetup.findUnique({
      where: { schoolId_academicYearId: { schoolId, academicYearId: yearScope.id } }
    }),
    timetableRepository.findTemplate(schoolId, prisma, yearScope.id),
    prisma.timetablePeriod.findMany({
      where: { schoolId, academicYearId: yearScope.id },
      include: {
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        subject: { select: { id: true, name: true, code: true } },
        teacher: { select: { id: true, name: true, email: true } }
      },
      orderBy: [{ dayOfWeek: 'asc' }, { periodNumber: 'asc' }]
    }),
    loadTargetYearStructure(schoolId, yearScope, prisma)
  ]);

  const checklist = buildChecklist({ yearScope, setup, periods: allPeriods, structure, template });
  const flaggedPeriods = allPeriods
    .filter((p) => p.needsReview || !p.teacherId || !p.subjectId)
    .map((p) => timetableService.formatPeriod(p, { includeYearMeta: true }));

  return {
    year: yearScope,
    setup: setup || null,
    status: setup?.status || 'NOT_STARTED',
    checklist,
    flaggedPeriods
  };
}

export async function publishYearTimetable(schoolId, yearScope, _payload = {}, actor = {}) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');
  assertAcademicYearWritable(yearScope);

  const publishedSetup = await prisma.$transaction(async (tx) => {
    const setup = await ensureSetupRowTx(tx, schoolId, yearScope.id, actorId(actor), null);
    await lockSetupForUpdate(schoolId, yearScope.id, tx);

    const [template, periods, structure] = await Promise.all([
      timetableRepository.findTemplate(schoolId, tx, yearScope.id),
      tx.timetablePeriod.findMany({
        where: { schoolId, academicYearId: yearScope.id },
        select: {
          id: true,
          classId: true,
          sectionId: true,
          subjectId: true,
          teacherId: true,
          needsReview: true,
          reviewReason: true
        }
      }),
      loadTargetYearStructure(schoolId, yearScope, tx)
    ]);

    const checklist = buildChecklist({ yearScope, setup, periods, structure, template });
    if (!checklist.canPublish) {
      const firstMsg = checklist.blockers.map((b) => b.message).join(' ');
      throw new ConflictError(`Cannot publish timetable for ${yearScope.label}: ${firstMsg}`);
    }

    return tx.timetableYearSetup.update({
      where: { id: setup.id },
      data: {
        status: 'PUBLISHED',
        publishedById: actorId(actor),
        publishedAt: new Date(),
        unpublishReason: null
      }
    });
  }, TX_OPTIONS);

  createAuditLog({
    schoolId,
    entityType: 'TimetableYearSetup',
    entityId: publishedSetup.id,
    actionPerformed: 'PUBLISH_TIMETABLE_YEAR',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYearId: yearScope.id, label: yearScope.label }
  }).catch(() => {});

  return getOverview(schoolId, yearScope);
}

export async function unpublishYearTimetable(schoolId, yearScope, { reason = null } = {}, actor = {}) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  if (!yearScope) throw new NotFoundError('Academic year');
  assertAcademicYearWritable(yearScope);

  if (yearScope.isCurrent) {
    throw new ConflictError(
      `Cannot unpublish ${yearScope.label} because it is the currently active academic year.`
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const setup = await tx.timetableYearSetup.findUnique({
      where: { schoolId_academicYearId: { schoolId, academicYearId: yearScope.id } }
    });
    if (!setup) {
      throw new NotFoundError('Timetable year setup');
    }
    if (setup.status !== 'PUBLISHED') {
      return setup;
    }
    return tx.timetableYearSetup.update({
      where: { id: setup.id },
      data: {
        status: 'DRAFT',
        unpublishedById: actorId(actor),
        unpublishedAt: new Date(),
        unpublishReason: reason || 'Unpublished by administrator'
      }
    });
  }, TX_OPTIONS);

  createAuditLog({
    schoolId,
    entityType: 'TimetableYearSetup',
    entityId: updated.id,
    actionPerformed: 'UNPUBLISH_TIMETABLE_YEAR',
    userName: actorName(actor),
    userRole: actorRole(actor),
    modifiedFields: { academicYearId: yearScope.id, reason: reason || null }
  }).catch(() => {});

  return getOverview(schoolId, yearScope);
}
