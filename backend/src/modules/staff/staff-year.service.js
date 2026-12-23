import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import * as staffRepository from './staff.repository.js';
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
  assertStaffEligibleForAcademicYear,
  isStaffExitedForYear,
  resolveServiceYearScope,
  ensureCurrentYearStaffInitialized,
  ensureCurrentYearClassesInitialized,
  ensureCurrentYearSubjectsInitialized,
  findSourceYearForModule,
  syncStaffModuleSetupState,
  mapStaffStatusToRosterStatus
} from '../academic-years/year-setup.helper.js';

export const ROSTER_STATUSES = ['PENDING', 'CONTINUING', 'NEW', 'NOT_CONTINUING'];

/**
 * Loads all academic-year-specific Class Teacher, Section Teacher, and Subject Teacher assignments
 * for a given (schoolId, academicYearId) indexed by staffProfileId.
 */
export async function loadYearStaffAssignmentsMap(schoolId, academicYearId, tx = prisma) {
  if (!tx.academicYearClass?.findMany || !tx.academicYearSubject?.findMany) {
    return { byStaffId: new Map(), hasClassesConfigured: false, hasSubjectsConfigured: false };
  }

  const [yearClasses, yearSections, yearSubjects] = await Promise.all([
    tx.academicYearClass.findMany({
      where: { schoolId, academicYearId },
      include: {
        class: { select: { id: true, name: true } },
        classTeachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
      }
    }),
    tx.academicYearSection.findMany({
      where: { schoolId, academicYearId },
      include: {
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        classTeachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
      }
    }),
    tx.academicYearSubject.findMany({
      where: { schoolId, academicYearId },
      include: {
        subject: { select: { id: true, name: true, code: true } },
        teachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
      }
    })
  ]);

  const byStaffId = new Map();
  const ensureEntry = (staffId) => {
    if (!byStaffId.has(staffId)) {
      byStaffId.set(staffId, {
        classTeacherUnits: [],
        subjects: [],
        classIds: new Set(),
        sectionIds: new Set(),
        subjectIds: new Set(),
        headedClasses: [],
        headedSections: []
      });
    }
    return byStaffId.get(staffId);
  };

  for (const yc of yearClasses) {
    const className = yc.name || yc.class?.name || '';
    const teacherIds = new Set((yc.classTeachers || []).map((t) => t.staffId));
    if (yc.classTeacherId) teacherIds.add(yc.classTeacherId);

    for (const staffId of teacherIds) {
      const entry = ensureEntry(staffId);
      entry.classIds.add(yc.classId);
      entry.headedClasses.push({ id: yc.classId, name: className });
      entry.classTeacherUnits.push({
        type: 'CLASS',
        classId: yc.classId,
        className,
        sectionId: null,
        sectionName: null,
        label: className
      });
    }
  }

  for (const ys of yearSections) {
    const className = ys.class?.name || '';
    const sectionName = ys.name || ys.section?.name || '';
    const teacherIds = new Set((ys.classTeachers || []).map((t) => t.staffId));
    if (ys.classTeacherId) teacherIds.add(ys.classTeacherId);

    for (const staffId of teacherIds) {
      const entry = ensureEntry(staffId);
      entry.classIds.add(ys.classId);
      entry.sectionIds.add(ys.sectionId);
      entry.headedSections.push({
        id: ys.sectionId,
        name: sectionName,
        classId: ys.classId,
        class: { id: ys.classId, name: className }
      });
      entry.classTeacherUnits.push({
        type: 'SECTION',
        classId: ys.classId,
        className,
        sectionId: ys.sectionId,
        sectionName,
        label: sectionName ? `${className} - ${sectionName}` : className
      });
    }
  }

  // If a staff member is assigned to section(s) of a class (e.g. "XI - A"), omit the redundant
  // parent class-level entry ("XI") so only the class+section badges are shown.
  for (const entry of byStaffId.values()) {
    const sectionClassIds = new Set(
      entry.classTeacherUnits
        .filter((u) => u.type === 'SECTION' && u.classId)
        .map((u) => u.classId)
    );
    if (sectionClassIds.size > 0) {
      entry.classTeacherUnits = entry.classTeacherUnits.filter(
        (u) => !(u.type === 'CLASS' && sectionClassIds.has(u.classId))
      );
    }
  }

  for (const ySub of yearSubjects) {
    const subName = ySub.name || ySub.subject?.name || '';
    const subCode = ySub.code ?? ySub.subject?.code ?? null;
    for (const t of (ySub.teachers || [])) {
      const entry = ensureEntry(t.staffId);
      entry.subjectIds.add(ySub.subjectId);
      entry.subjects.push({
        id: ySub.subjectId,
        yearSubjectId: ySub.id,
        name: subName,
        code: subCode
      });
    }
  }

  return {
    byStaffId,
    hasClassesConfigured: yearClasses.length > 0,
    hasSubjectsConfigured: yearSubjects.length > 0
  };
}

/**
 * Returns setup status, roster counts, prerequisite readiness, and previous-year source info
 * for Staff Directory in the selected academic year.
 */
export async function getStaffYearSetup(schoolId, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required for staff year setup');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');

  if (targetYear.isCurrent) {
    await ensureCurrentYearStaffInitialized(schoolId, targetYear);
    await ensureCurrentYearClassesInitialized(schoolId, targetYear);
    await ensureCurrentYearSubjectsInitialized(schoolId, targetYear);
  }

  const [rosterRows, setupRow, classCount, subjectCount, masterStaffCount] = await Promise.all([
    prisma.staffAcademicYear.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      include: {
        staffProfile: {
          select: { id: true, name: true, staffType: true, status: true, employmentEndDate: true, designation: true }
        }
      }
    }),
    prisma.academicYearModuleSetup.findFirst({
      where: { schoolId, academicYearId: targetYear.id, moduleKey: MODULE_KEYS.STAFF }
    }),
    prisma.academicYearClass.count({ where: { schoolId, academicYearId: targetYear.id } }),
    prisma.academicYearSubject.count({ where: { schoolId, academicYearId: targetYear.id } }),
    prisma.staffProfile.count({ where: { schoolId } })
  ]);

  const assignmentsData = rosterRows.length > 0
    ? await loadYearStaffAssignmentsMap(schoolId, targetYear.id)
    : { byStaffId: new Map(), hasClassesConfigured: classCount > 0, hasSubjectsConfigured: subjectCount > 0 };

  let sourceYear = await findSourceYearForModule(schoolId, targetYear, MODULE_KEYS.STAFF);
  if (!sourceYear && !targetYear.isCurrent) {
    const priorYear = await prisma.academicYear.findFirst({
      where: {
        schoolId,
        id: { not: targetYear.id },
        startDate: { lt: targetYear.startDate }
      },
      orderBy: { startDate: 'desc' }
    });
    if (priorYear && masterStaffCount > 0) {
      sourceYear = { id: priorYear.id, label: priorYear.label, startDate: priorYear.startDate, endDate: priorYear.endDate };
    }
  }

  const counts = {
    total: rosterRows.length,
    pending: 0,
    continuing: 0,
    newStaff: 0,
    notContinuing: 0,
    exitedCount: 0,
    missingAssignmentsCount: 0
  };
  const missingAssignments = [];

  for (const row of rosterRows) {
    if (row.rosterStatus === 'PENDING') counts.pending++;
    else if (row.rosterStatus === 'CONTINUING') counts.continuing++;
    else if (row.rosterStatus === 'NEW') counts.newStaff++;
    else if (row.rosterStatus === 'NOT_CONTINUING') counts.notContinuing++;

    const exitCheck = isStaffExitedForYear(row.staffProfile, targetYear);
    if (exitCheck.exited) counts.exitedCount++;

    if (
      (row.rosterStatus === 'CONTINUING' || row.rosterStatus === 'NEW') &&
      row.staffProfile?.staffType === 'teaching' &&
      !exitCheck.exited
    ) {
      const assignEntry = assignmentsData.byStaffId.get(row.staffProfileId);
      const hasAny = assignEntry && (assignEntry.classTeacherUnits.length > 0 || assignEntry.subjects.length > 0);
      if (!hasAny) {
        counts.missingAssignmentsCount++;
        missingAssignments.push({
          staffId: row.staffProfileId,
          name: row.staffProfile.name,
          designation: row.designation || row.staffProfile.designation || null,
          rosterStatus: row.rosterStatus
        });
      }
    }
  }

  let status = SETUP_STATES.NOT_CONFIGURED;
  if (rosterRows.length === 0) {
    status = sourceYear || (!targetYear.isCurrent && masterStaffCount > 0)
      ? SETUP_STATES.SETUP_REQUIRED
      : SETUP_STATES.NOT_CONFIGURED;
  } else if (counts.pending > 0) {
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
      missingAssignments,
      totalUnits: counts.total,
      assignedUnits: counts.continuing + counts.newStaff + counts.notContinuing,
      unassignedUnits: counts.pending,
      sourceYear,
      carriedFromYearId: setupRow?.carriedFromYearId || null,
      carriedAt: setupRow?.carriedAt || null,
      completedAt: status === SETUP_STATES.COMPLETED ? (setupRow?.completedAt || null) : null,
      canComplete: targetYear.status !== 'CLOSED' && rosterRows.length > 0 && counts.pending === 0 && status !== SETUP_STATES.COMPLETED,
      isReadOnly: targetYear.status === 'CLOSED',
      prereqs: {
        hasClassesConfigured: classCount > 0,
        hasSubjectsConfigured: subjectCount > 0,
        classCount,
        subjectCount
      }
    }
  };
}

/**
 * Loads the previous year's real roster into an upcoming year as PENDING decisions
 * (automatically marking relieved/resigned/terminated staff whose employment ended as NOT_CONTINUING).
 * Never duplicates StaffProfile or overwrites already decided rows in targetYear.
 */
export async function prepareStaffRosterForYear(schoolId, data = {}, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  if (targetYear.isCurrent) {
    throw new ValidationError('Current academic year staff roster is already active.');
  }

  const sourceYear = await findSourceYearForModule(schoolId, targetYear, MODULE_KEYS.STAFF, data.sourceAcademicYearId || null);

  return prisma.$transaction(async (tx) => {
    const existingRows = await tx.staffAcademicYear.findMany({
      where: { schoolId, academicYearId: targetYear.id },
      select: { staffProfileId: true }
    });
    const existingSet = new Set(existingRows.map((r) => r.staffProfileId));

    let sourceRoster = [];
    if (sourceYear) {
      sourceRoster = await tx.staffAcademicYear.findMany({
        where: { schoolId, academicYearId: sourceYear.id },
        include: {
          staffProfile: {
            select: {
              id: true, name: true, staffType: true, designation: true, status: true, employmentEndDate: true,
              user: { select: { roleAssignments: { select: { schoolRole: { select: { name: true } } }, take: 1 } } }
            }
          }
        }
      });
    }

    let createdCount = 0;
    let autoNotContinuingCount = 0;
    const now = new Date();

    if (sourceRoster.length > 0) {
      const toCreate = [];
      for (const prev of sourceRoster) {
        if (!prev.staffProfile || existingSet.has(prev.staffProfileId)) continue;
        // Skip staff who already left in an earlier non-active state only if permanently exited, OR include them as NOT_CONTINUING so history is clear
        const exitCheck = isStaffExitedForYear(prev.staffProfile, targetYear);
        const initialStatus = exitCheck.exited ? 'NOT_CONTINUING' : 'PENDING';
        if (exitCheck.exited) autoNotContinuingCount++;

        toCreate.push({
          schoolId,
          academicYearId: targetYear.id,
          staffProfileId: prev.staffProfileId,
          rosterStatus: initialStatus,
          designation: prev.designation || prev.staffProfile.designation || null,
          roleName: prev.roleName || prev.staffProfile.user?.roleAssignments?.[0]?.schoolRole?.name || null,
          staffType: prev.staffType || prev.staffProfile.staffType || 'teaching',
          notes: exitCheck.exited ? exitCheck.reason : null,
          carriedFromYearId: sourceYear?.id || null,
          ...(exitCheck.exited ? { decidedAt: now, confirmedAt: now, decidedById: actor?.id || actor?.userId || null } : {})
        });
      }

      if (toCreate.length > 0) {
        const created = await tx.staffAcademicYear.createMany({ data: toCreate, skipDuplicates: true });
        createdCount = created.count || toCreate.length;
      }
    } else {
      const masterStaff = await tx.staffProfile.findMany({
        where: { schoolId },
        include: {
          user: { select: { roleAssignments: { select: { schoolRole: { select: { name: true } } }, take: 1 } } }
        }
      });
      const toCreate = [];
      for (const sp of masterStaff) {
        if (existingSet.has(sp.id)) continue;
        const exitCheck = isStaffExitedForYear(sp, targetYear);
        const initialStatus = exitCheck.exited ? 'NOT_CONTINUING' : 'PENDING';
        if (exitCheck.exited) autoNotContinuingCount++;
        toCreate.push({
          schoolId,
          academicYearId: targetYear.id,
          staffProfileId: sp.id,
          rosterStatus: initialStatus,
          designation: sp.designation || null,
          roleName: sp.user?.roleAssignments?.[0]?.schoolRole?.name || null,
          staffType: sp.staffType || 'teaching',
          notes: exitCheck.exited ? exitCheck.reason : null,
          carriedFromYearId: sourceYear?.id || null,
          ...(exitCheck.exited ? { decidedAt: now, confirmedAt: now, decidedById: actor?.id || actor?.userId || null } : {})
        });
      }
      if (toCreate.length > 0) {
        const created = await tx.staffAcademicYear.createMany({ data: toCreate, skipDuplicates: true });
        createdCount = created.count || toCreate.length;
      }
    }

    await tx.academicYearModuleSetup.upsert({
      where: {
        schoolId_academicYearId_moduleKey: {
          schoolId,
          academicYearId: targetYear.id,
          moduleKey: MODULE_KEYS.STAFF
        }
      },
      create: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.STAFF,
        status: SETUP_STATES.PARTIALLY_CONFIGURED,
        carriedFromYearId: sourceYear?.id || null,
        carriedAt: now
      },
      update: {
        ...(sourceYear?.id ? { carriedFromYearId: sourceYear.id } : {}),
        carriedAt: now
      }
    });

    await syncStaffModuleSetupState(schoolId, targetYear.id, tx);

    await createAuditLog({
      schoolId,
      entityType: 'StaffAcademicYear',
      entityId: targetYear.id,
      actionPerformed: `PREPARE_STAFF_ROSTER: Prepared ${createdCount} staff rows for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        academicYear: targetYear.label,
        sourceYear: sourceYear?.label || null,
        createdCount,
        autoNotContinuingCount
      }
    }, tx);

    return {
      preparedCount: createdCount,
      autoNotContinuingCount,
      sourceYear,
      setup: await getStaffYearSetup(schoolId, targetYear)
    };
  }, { maxWait: 10000, timeout: 30000 });
}

/**
 * Bulk or single-row update of staff roster status / designation / notes for a specific academic year.
 * Rejects setting Relieved/Resigned/Terminated staff (whose exit precedes targetYear) to CONTINUING.
 */
export async function bulkUpdateStaffRoster(schoolId, payload = {}, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  const items = Array.isArray(payload.updates)
    ? payload.updates
    : (Array.isArray(payload.staffIds)
      ? payload.staffIds.map((staffId) => ({
        staffId,
        rosterStatus: payload.rosterStatus,
        notes: payload.notes,
        designation: payload.designation,
        roleName: payload.roleName
      }))
      : []);

  if (items.length === 0) {
    throw new ValidationError('At least one staff member update is required');
  }

  const targetIds = Array.from(new Set(items.map((i) => i.staffId).filter(Boolean)));
  const profiles = await prisma.staffProfile.findMany({
    where: { schoolId, id: { in: targetIds } },
    select: {
      id: true, name: true, designation: true, staffType: true, status: true, employmentEndDate: true,
      user: { select: { roleAssignments: { select: { schoolRole: { select: { name: true } } }, take: 1 } } }
    }
  });
  const profileMap = new Map(profiles.map((p) => [p.id, p]));

  for (const id of targetIds) {
    if (!profileMap.has(id)) {
      throw new NotFoundError('Staff profile');
    }
  }

  for (const item of items) {
    const profile = profileMap.get(item.staffId);
    if (item.rosterStatus === 'CONTINUING' || item.rosterStatus === 'NEW') {
      assertStaffEligibleForAcademicYear(profile, targetYear);
    }
  }

  const actorId = actor?.id || actor?.userId || null;
  const now = new Date();

  for (const item of items) {
    if (item.rosterStatus && !ROSTER_STATUSES.includes(item.rosterStatus)) {
      throw new ValidationError(`Invalid roster status: ${item.rosterStatus}`);
    }
  }

  // Fast path: every item gets the same status and no per-item extras (the normal
  // "select staff -> Continue / Not Continuing" bulk action). Uses 3 queries instead of
  // 2 queries per staff member, which previously caused "Transaction timed out or failed".
  const bulkStatus = items[0]?.rosterStatus;
  const isUniformBulk = Boolean(bulkStatus) && items.every((i) =>
    i.rosterStatus === bulkStatus &&
    i.designation === undefined && i.roleName === undefined && i.notes === undefined
  );

  const updatedRows = await prisma.$transaction(async (tx) => {
    let results = [];

    if (isUniformBulk) {
      const confirmedAt = bulkStatus !== 'PENDING' ? now : null;
      const existingRows = await tx.staffAcademicYear.findMany({
        where: { schoolId, academicYearId: targetYear.id, staffProfileId: { in: targetIds } },
        select: { staffProfileId: true }
      });
      const existingIds = new Set(existingRows.map((r) => r.staffProfileId));
      const missingIds = targetIds.filter((id) => !existingIds.has(id));

      if (existingIds.size > 0) {
        await tx.staffAcademicYear.updateMany({
          where: { schoolId, academicYearId: targetYear.id, staffProfileId: { in: Array.from(existingIds) } },
          data: { rosterStatus: bulkStatus, decidedById: actorId, decidedAt: now, confirmedAt }
        });
      }
      if (missingIds.length > 0) {
        await tx.staffAcademicYear.createMany({
          data: missingIds.map((id) => {
            const profile = profileMap.get(id);
            return {
              schoolId,
              academicYearId: targetYear.id,
              staffProfileId: id,
              rosterStatus: bulkStatus,
              designation: profile.designation,
              roleName: profile.user?.roleAssignments?.[0]?.schoolRole?.name || null,
              staffType: profile.staffType || 'teaching',
              notes: null,
              decidedById: actorId,
              decidedAt: now,
              confirmedAt
            };
          }),
          skipDuplicates: true
        });
      }
      results = await tx.staffAcademicYear.findMany({
        where: { schoolId, academicYearId: targetYear.id, staffProfileId: { in: targetIds } }
      });
    } else {
      for (const item of items) {
        const profile = profileMap.get(item.staffId);
        const nextStatus = item.rosterStatus;

        const existing = await tx.staffAcademicYear.findFirst({
          where: { schoolId, academicYearId: targetYear.id, staffProfileId: item.staffId }
        });

        const resolvedStatus = nextStatus || existing?.rosterStatus || mapStaffStatusToRosterStatus(profile.status);
        const row = await tx.staffAcademicYear.upsert({
          where: {
            schoolId_academicYearId_staffProfileId: {
              schoolId,
              academicYearId: targetYear.id,
              staffProfileId: item.staffId
            }
          },
          create: {
            schoolId,
            academicYearId: targetYear.id,
            staffProfileId: item.staffId,
            rosterStatus: resolvedStatus,
            designation: item.designation !== undefined ? item.designation : profile.designation,
            roleName: item.roleName !== undefined ? item.roleName : (profile.user?.roleAssignments?.[0]?.schoolRole?.name || null),
            staffType: profile.staffType || 'teaching',
            notes: item.notes !== undefined ? item.notes : null,
            decidedById: actorId,
            decidedAt: now,
            confirmedAt: resolvedStatus !== 'PENDING' ? now : null
          },
          update: {
            ...(nextStatus !== undefined ? { rosterStatus: nextStatus } : {}),
            ...(item.designation !== undefined ? { designation: item.designation } : {}),
            ...(item.roleName !== undefined ? { roleName: item.roleName } : {}),
            ...(item.notes !== undefined ? { notes: item.notes } : {}),
            decidedById: actorId,
            decidedAt: now,
            ...(nextStatus !== undefined ? { confirmedAt: nextStatus !== 'PENDING' ? now : null } : {})
          }
        });
        results.push(row);
      }
    }

    await syncStaffModuleSetupState(schoolId, targetYear.id, tx, { preserveCompleted: false });

    await createAuditLog({
      schoolId,
      entityType: 'StaffAcademicYear',
      entityId: targetYear.id,
      actionPerformed: `UPDATE_STAFF_ROSTER: Updated ${results.length} staff roster decision(s) for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        academicYear: targetYear.label,
        count: results.length,
        decisions: items.slice(0, 25).map((i) => ({ staffId: i.staffId, rosterStatus: i.rosterStatus }))
      }
    }, tx);

    return results;
  }, { maxWait: 10000, timeout: 30000 });

  return {
    updatedCount: updatedRows.length,
    rows: updatedRows
  };
}

/**
 * Validates all staff roster decisions are non-pending and marks STAFF preparation COMPLETED
 * for the selected academic year without activating the year.
 */
export async function completeStaffYearSetup(schoolId, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  if (!targetYear) throw new NotFoundError('AcademicYear');
  assertAcademicYearWritable(targetYear);

  return prisma.$transaction(async (tx) => {
    const rows = await tx.staffAcademicYear.findMany({
      where: { schoolId, academicYearId: targetYear.id }
    });
    if (rows.length === 0) {
      throw new ValidationError(`No staff roster entries exist for ${targetYear.label}. Prepare the staff roster first.`);
    }

    const pendingCount = rows.filter((r) => r.rosterStatus === 'PENDING').length;
    if (pendingCount > 0) {
      throw new ConflictError(`${pendingCount} staff member(s) are still Pending confirmation. Decide Continuing or Not Continuing for everyone before completing setup.`);
    }

    const now = new Date();
    const actorId = actor?.id || actor?.userId || null;

    await tx.staffAcademicYear.updateMany({
      where: { schoolId, academicYearId: targetYear.id, confirmedAt: null },
      data: { confirmedAt: now }
    });

    await tx.academicYearModuleSetup.upsert({
      where: {
        schoolId_academicYearId_moduleKey: {
          schoolId,
          academicYearId: targetYear.id,
          moduleKey: MODULE_KEYS.STAFF
        }
      },
      create: {
        schoolId,
        academicYearId: targetYear.id,
        moduleKey: MODULE_KEYS.STAFF,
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
      entityType: 'AcademicYearModuleSetup',
      entityId: targetYear.id,
      actionPerformed: `COMPLETE_STAFF_YEAR_SETUP: Completed staff roster preparation for ${targetYear.label}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: { academicYear: targetYear.label, totalStaff: rows.length }
    }, tx);

    return getStaffYearSetup(schoolId, targetYear);
  }, { maxWait: 10000, timeout: 25000 });
}

/**
 * Resolves academic-year-specific enrichments (roster record, class/section/subject assignments,
 * optional previous-year suggestions, exit eligibility) and merges them cleanly with serialized StaffProfile DTOs.
 */
export async function buildYearStaffEnrichmentMap(schoolId, targetYear, staffIds = [], includeSuggested = false) {
  if (!targetYear || !staffIds.length) {
    return { rosterMap: new Map(), assignmentsMap: new Map(), suggestionsMap: new Map() };
  }

  const [rosterRows, assignmentsData] = await Promise.all([
    prisma.staffAcademicYear.findMany({
      where: { schoolId, academicYearId: targetYear.id, staffProfileId: { in: staffIds } }
    }),
    loadYearStaffAssignmentsMap(schoolId, targetYear.id)
  ]);

  const rosterMap = new Map(rosterRows.map((r) => [r.staffProfileId, r]));

  let suggestionsMap = new Map();
  if (includeSuggested) {
    const sourceYear = await findSourceYearForModule(schoolId, targetYear, MODULE_KEYS.CLASSES)
      || await findSourceYearForModule(schoolId, targetYear, MODULE_KEYS.STAFF);
    if (sourceYear) {
      const prevAssignments = await loadYearStaffAssignmentsMap(schoolId, sourceYear.id);
      suggestionsMap = prevAssignments.byStaffId;
    }
  }

  return {
    rosterMap,
    assignmentsMap: assignmentsData.byStaffId,
    suggestionsMap
  };
}

export function applyYearEnrichmentToStaffDto(dto, { targetYear, rosterRow, yearAssign, suggestedAssign }) {
  if (!dto) return dto;

  const exitCheck = isStaffExitedForYear(dto, targetYear);
  const yearClassIds = yearAssign ? Array.from(yearAssign.classIds) : [];
  const yearSectionIds = yearAssign ? Array.from(yearAssign.sectionIds) : [];
  const yearSubjectIds = yearAssign ? Array.from(yearAssign.subjectIds) : [];

  const enriched = {
    ...dto,
    academicYearId: targetYear?.id || null,
    academicYearLabel: targetYear?.label || null,
    rosterStatus: rosterRow?.rosterStatus || (targetYear?.isCurrent ? mapStaffStatusToRosterStatus(dto.status) : null),
    yearRoster: rosterRow || null,
    designation: rosterRow?.designation ?? dto.designation,
    isExitedForYear: exitCheck.exited,
    exitBlockReason: exitCheck.reason,
    yearAssignments: yearAssign ? {
      classTeacherUnits: yearAssign.classTeacherUnits,
      subjects: yearAssign.subjects,
      assignedClassIds: yearClassIds,
      assignedSectionIds: yearSectionIds,
      assignedSubjectIds: yearSubjectIds
    } : {
      classTeacherUnits: [],
      subjects: [],
      assignedClassIds: [],
      assignedSectionIds: [],
      assignedSubjectIds: []
    },
    suggestedAssignments: suggestedAssign ? {
      classTeacherUnits: suggestedAssign.classTeacherUnits,
      subjects: suggestedAssign.subjects,
      assignedClassIds: Array.from(suggestedAssign.classIds),
      assignedSectionIds: Array.from(suggestedAssign.sectionIds),
      assignedSubjectIds: Array.from(suggestedAssign.subjectIds)
    } : null
  };

  // For non-current academic years, reflect THAT year's authoritative Class List & Subject Management assignments
  // instead of leaking the currently running year's legacy fields.
  if (targetYear && !targetYear.isCurrent) {
    enriched.assignedClassId = yearSectionIds[0] || yearClassIds[0] || null;
    enriched.assignedSectionIds = yearSectionIds;
    enriched.headedClasses = yearAssign?.headedClasses || [];
    enriched.headedSections = yearAssign?.headedSections || [];
    enriched.assignedClass = enriched.headedClasses[0] || enriched.headedSections[0]?.class || null;
    enriched.assignments = {
      assignedClassId: yearSectionIds[0] || yearClassIds[0] || null,
      assignedSectionIds: yearSectionIds,
      assignedSubjectIds: yearSubjectIds,
      subjectClassIds: []
    };
  }

  return enriched;
}

/**
 * Lists year-scoped staff members cleanly when academic year scoping applies, filtering against
 * `StaffAcademicYear` for non-current years (and returning real empty list if upcoming year has no roster).
 */
export async function listYearScopedStaff(schoolId, query = {}, _requester = null, targetYear, baseSerializer) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(1000, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  if (targetYear.isCurrent) {
    await ensureCurrentYearStaffInitialized(schoolId, targetYear);
    const { staff, pagination } = await (async () => {
      const options = {
        search: query.search?.trim(),
        phone: query.phone?.trim(),
        email: query.email?.trim()?.toLowerCase(),
        staffType: query.staffType,
        status: query.status,
        roleId: query.roleId,
        classId: query.classId,
        rosterStatus: query.rosterStatus,
        excludeNonStaff: query.excludeNonStaff === true || query.excludeNonStaff === 'true',
        skip,
        take: limit,
        sort: query.sort,
        order: query.order
      };

      const rosterFilterIds = query.rosterStatus
        ? (await prisma.staffAcademicYear.findMany({
          where: { schoolId, academicYearId: targetYear.id, rosterStatus: query.rosterStatus },
          select: { staffProfileId: true }
        })).map((r) => r.staffProfileId)
        : null;

      if (rosterFilterIds && rosterFilterIds.length === 0) {
        return {
          staff: [],
          pagination: { page, limit, total: 0, totalPages: 1 }
        };
      }

      const [staffList, total] = await Promise.all([
        staffRepository.findStaff(schoolId, { ...options, staffIds: rosterFilterIds }),
        staffRepository.countStaff(schoolId, { ...options, staffIds: rosterFilterIds })
      ]);
      return {
        staff: staffList.map((s) => baseSerializer(s)),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 }
      };
    })();

    const includeSuggested = query.suggestPreviousAssignments === true || query.suggestPreviousAssignments === 'true';
    const { rosterMap, assignmentsMap, suggestionsMap } = await buildYearStaffEnrichmentMap(
      schoolId,
      targetYear,
      staff.map((s) => s.id),
      includeSuggested
    );

    return {
      staff: staff.map((s) =>
        applyYearEnrichmentToStaffDto(s, {
          targetYear,
          rosterRow: rosterMap.get(s.id) || null,
          yearAssign: assignmentsMap.get(s.id) || null,
          suggestedAssign: suggestionsMap.get(s.id) || null
        })
      ),
      pagination
    };
  }

  // Non-current (upcoming or historical closed) year: read strictly from StaffAcademicYear!
  const rosterWhere = { schoolId, academicYearId: targetYear.id };
  if (query.rosterStatus && query.rosterStatus !== 'all') {
    rosterWhere.rosterStatus = query.rosterStatus;
  }

  const allRosterForYear = await prisma.staffAcademicYear.findMany({
    where: rosterWhere,
    select: { staffProfileId: true }
  });

  if (allRosterForYear.length === 0) {
    return {
      staff: [],
      pagination: { page, limit, total: 0, totalPages: 1 }
    };
  }

  let candidateIds = allRosterForYear.map((r) => r.staffProfileId);

  if (query.classId) {
    const assignData = await loadYearStaffAssignmentsMap(schoolId, targetYear.id);
    candidateIds = candidateIds.filter((id) => assignData.byStaffId.get(id)?.classIds?.has(query.classId));
    if (candidateIds.length === 0) {
      return {
        staff: [],
        pagination: { page, limit, total: 0, totalPages: 1 }
      };
    }
  }

  const options = {
    search: query.search?.trim(),
    phone: query.phone?.trim(),
    email: query.email?.trim()?.toLowerCase(),
    staffType: query.staffType,
    status: query.status,
    roleId: query.roleId,
    excludeNonStaff: query.excludeNonStaff === true || query.excludeNonStaff === 'true',
    staffIds: candidateIds,
    skip,
    take: limit,
    sort: query.sort,
    order: query.order
  };

  const [staffList, total] = await Promise.all([
    staffRepository.findStaff(schoolId, options),
    staffRepository.countStaff(schoolId, options)
  ]);

  const includeSuggested = query.suggestPreviousAssignments === true || query.suggestPreviousAssignments === 'true';
  const serialized = staffList.map((s) => baseSerializer(s));
  const { rosterMap, assignmentsMap, suggestionsMap } = await buildYearStaffEnrichmentMap(
    schoolId,
    targetYear,
    serialized.map((s) => s.id),
    includeSuggested
  );

  return {
    staff: serialized.map((s) =>
      applyYearEnrichmentToStaffDto(s, {
        targetYear,
        rosterRow: rosterMap.get(s.id) || null,
        yearAssign: assignmentsMap.get(s.id) || null,
        suggestedAssign: suggestionsMap.get(s.id) || null
      })
    ),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 }
  };
}
