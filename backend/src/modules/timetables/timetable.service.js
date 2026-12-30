import * as timetableRepository from './timetable.repository.js';
import { getTeacherAssignments } from '../classes/class.service.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { assertAcademicYearWritable, isStaffExitedForYear } from '../academic-years/year-setup.helper.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { hasAdminPanelScope } from '../../utils/access-scope.js';
import {
  getPublishedOverlayForDate,
  applyOverlayToPeriods,
  buildSubstitutionOverlayPayload
} from '../substitution/substitution-overlay.service.js';
import {
  TenantAccessError,
  NotFoundError,
  ForbiddenError,
  ValidationError,
  ConflictError
} from '../../utils/app-error.js';
import {
  DAY_OF_WEEK_TO_NAME,
  normalizeDayOfWeek,
  isEndTimeAfterStartTime,
  areTimeIntervalsOverlapping,
  timeToMinutes
} from './timetable.schemas.js';

/**
 * Normalizes a raw Prisma TimetablePeriod record into a safe, client-friendly DTO.
 *
 * @param {Object} period - Raw database record with joined relations
 * @returns {Object|null}
 */
export function formatPeriod(period, options = {}) {
  if (!period) return null;

  const dayOfWeek = period.dayOfWeek;
  const day = DAY_OF_WEEK_TO_NAME[dayOfWeek] || 'Monday';

  const dto = {
    id: period.id,
    schoolId: period.schoolId,
    classId: period.classId,
    className: period.class?.name || null,
    sectionId: period.sectionId || null,
    sectionName: period.section?.name || null,
    subjectId: period.subjectId || null,
    subjectName: period.subject?.name || null,
    subjectCode: period.subject?.code || null,
    teacherId: period.teacherId || null,
    teacherName: period.teacher?.name || null,
    teacherEmail: period.teacher?.email || null,
    templateSlotId: period.templateSlotId || null,
    dayOfWeek,
    day,
    periodNumber: period.periodNumber,
    startTime: period.startTime,
    endTime: period.endTime,
    roomNumber: period.roomNumber || null,
    createdAt: period.createdAt,
    updatedAt: period.updatedAt,
    class: period.class
      ? {
        id: period.class.id,
        name: period.class.name
      }
      : null,
    section: period.section
      ? {
        id: period.section.id,
        name: period.section.name
      }
      : null,
    subject: period.subject
      ? {
        id: period.subject.id,
        name: period.subject.name,
        code: period.subject.code || null
      }
      : null,
    teacher: period.teacher
      ? {
        id: period.teacher.id,
        name: period.teacher.name,
        email: period.teacher.email || null,
        phone: period.teacher.phone || null
      }
      : null
  };

  if (options?.includeYearMeta) {
    dto.academicYearId = period.academicYearId ?? null;
    dto.carriedFromPeriodId = period.carriedFromPeriodId ?? null;
    dto.needsReview = Boolean(period.needsReview);
    dto.reviewReason = period.reviewReason ?? null;
  }

  return dto;
}

/**
 * Builds a structured weekly schedule map (Monday..Saturday) from an array of periods.
 *
 * @param {Array<Object>} periods
 * @returns {Record<string, Array<Object>>}
 */
export function buildScheduleGridFromFormatted(formattedPeriods = []) {
  const grid = {
    Monday: [],
    Tuesday: [],
    Wednesday: [],
    Thursday: [],
    Friday: [],
    Saturday: []
  };

  for (const p of formattedPeriods) {
    const dayName = DAY_OF_WEEK_TO_NAME[p.dayOfWeek] || 'Monday';
    if (!grid[dayName]) {
      grid[dayName] = [];
    }
    grid[dayName].push(p);
  }

  for (const day of Object.keys(grid)) {
    grid[day].sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
  }

  return grid;
}

export function formatScheduleGrid(periods = [], options = {}) {
  return buildScheduleGridFromFormatted(periods.map((p) => formatPeriod(p, options)));
}

export function formatTemplate(template, options = {}) {
  if (!template) return null;
  const dto = {
    id: template.id,
    name: template.name,
    slots: (template.slots || []).map((s) => ({
      id: s.id,
      slotOrder: s.slotOrder,
      slotType: s.slotType,
      label: s.label,
      startTime: s.startTime,
      endTime: s.endTime
    }))
  };
  if (options?.includeYearMeta) {
    dto.academicYearId = template.academicYearId ?? null;
  }
  return dto;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Narrows a list of periods to the ones a given section should see.
 *
 * Each section of a class owns its timetable (its own subjects / teachers / periods).
 * For every class in `periods`:
 *   - if the viewer's section(s) have periods of their own -> only those are returned;
 *   - otherwise the legacy shared (section-less) periods are returned as a fallback, so
 *     timetables created before per-section support keep working until they are re-saved.
 *
 * @param {Array<Object>} periods - Raw periods (with classId / sectionId)
 * @param {Array<string>} sectionIds - Section ids of the viewer
 * @returns {Array<Object>}
 */
export function pickSectionPeriods(periods = [], sectionIds = []) {
  const wanted = new Set((sectionIds || []).filter(Boolean));
  const byClass = new Map();
  for (const p of periods) {
    if (!byClass.has(p.classId)) byClass.set(p.classId, []);
    byClass.get(p.classId).push(p);
  }

  const result = [];
  for (const classPeriods of byClass.values()) {
    const own = classPeriods.filter((p) => p.sectionId && wanted.has(p.sectionId));
    if (own.length > 0) {
      result.push(...own);
    } else {
      result.push(...classPeriods.filter((p) => !p.sectionId));
    }
  }
  return result;
}

/**
 * Excludes obsolete section-less (sectionId == null) periods when a class already has sections defined.
 *
 * @param {string} schoolId
 * @param {Array<Object>} periods
 * @returns {Promise<Array<Object>>}
 */
export async function filterValidSectionedPeriods(schoolId, periods = [], yearScope = null) {
  if (!Array.isArray(periods) || periods.length === 0) return [];
  const sectionlessClassIds = Array.from(
    new Set(periods.filter((p) => p && !p.sectionId && p.classId).map((p) => p.classId))
  );
  if (sectionlessClassIds.length === 0) return periods;

  const isNonCurrent = Boolean(yearScope?.academicYearId && !yearScope.isCurrent);
  const splitClassIds = new Set(
    (isNonCurrent
      ? await timetableRepository.findYearClassIdsWithSections?.(schoolId, yearScope.academicYearId, sectionlessClassIds)
      : await timetableRepository.findClassIdsWithSections?.(schoolId, sectionlessClassIds)) || []
  );
  if (splitClassIds.size === 0) return periods;

  return periods.filter((p) => Boolean(p?.sectionId) || !splitClassIds.has(p?.classId));
}

async function resolveScopeSafe(schoolId, options = {}, mode = 'adminRead') {
  const resolved = await timetableRepository.resolveTimetableYearScope?.(schoolId, options, { mode });
  if (resolved) return resolved;
  return {
    where: { schoolId },
    academicYear: null,
    academicYearId: null,
    isCurrent: true,
    empty: false,
    legacyNoYears: true
  };
}

async function validateEntitiesForYear(schoolId, yearScope, { classId, sectionId, subjectId, teacherId }) {
  const isNonCurrent = Boolean(yearScope?.academicYearId && !yearScope.isCurrent);
  const yearId = yearScope?.academicYearId;

  const targetClass = isNonCurrent
    ? await timetableRepository.findYearClassInTenant(schoolId, yearId, classId)
    : await timetableRepository.findClassInTenant(schoolId, classId);
  if (!targetClass) {
    throw new NotFoundError(isNonCurrent ? 'Class not configured for this academic year' : 'Class not found for active school');
  }

  const classSectionIds = isNonCurrent
    ? (await timetableRepository.findYearSectionIdsByClass(schoolId, yearId, classId)) || []
    : (await timetableRepository.findSectionIdsByClass?.(schoolId, classId)) || [];

  let targetSection = null;
  if (sectionId) {
    targetSection = isNonCurrent
      ? await timetableRepository.findYearSectionInTenant(schoolId, yearId, sectionId, classId)
      : await timetableRepository.findSectionInTenant(schoolId, sectionId, classId);
    if (!targetSection) {
      throw new NotFoundError(isNonCurrent ? 'Section not configured for this class in this academic year' : 'Section not found for this class');
    }
  } else if (classSectionIds.length > 0) {
    throw new ValidationError('Section is required because this class has sections');
  }

  if (subjectId) {
    const targetSubject = isNonCurrent
      ? await timetableRepository.findYearSubjectInTenant(schoolId, yearId, subjectId)
      : await timetableRepository.findSubjectInTenant(schoolId, subjectId);
    if (!targetSubject) {
      throw new NotFoundError(isNonCurrent ? 'Subject not configured for this academic year' : 'Subject not found for active school');
    }
  }

  if (teacherId) {
    const targetTeacher = isNonCurrent
      ? await timetableRepository.findYearStaffInTenant(schoolId, yearId, teacherId)
      : await timetableRepository.findTeacherInTenant(schoolId, teacherId);
    if (!targetTeacher) {
      throw new NotFoundError(isNonCurrent ? 'Teacher is not in the staff roster for this academic year' : 'Teacher not found for active school');
    }
    if (isNonCurrent && targetTeacher.rosterStatus === 'NOT_CONTINUING') {
      throw new ValidationError(`${targetTeacher.name} is marked Not Continuing for ${yearScope.academicYear?.label || 'this year'}`);
    }
    if (yearScope?.academicYear) {
      const exitCheck = isStaffExitedForYear(targetTeacher, yearScope.academicYear);
      if (exitCheck.exited) {
        throw new ValidationError(`${targetTeacher.name}: ${exitCheck.reason || 'Staff member has exited before this academic year'}`);
      }
    }
  }

  return { targetClass, targetSection, classSectionIds };
}

/**
 * Deduplicates teacher timetable periods by (dayOfWeek, periodNumber, subject, classId),
 * preferring entries that specify a sectionId over legacy section-less entries.
 *
 * @param {Array<Object>} periods
 * @returns {Array<Object>}
 */
export function dedupeTeacherSubjectPeriods(periods = []) {
  if (!Array.isArray(periods) || periods.length === 0) return [];
  const byKey = new Map();
  for (const p of periods) {
    if (!p) continue;
    const subjectKey =
      p.subjectId ||
      (typeof p.subject === 'object' && p.subject !== null ? p.subject.name || p.subject.code : p.subject) ||
      p.subjectName ||
      '';
    const key = `${p.dayOfWeek}:${p.periodNumber}:${subjectKey}:${p.classId}`;
    const existing = byKey.get(key);
    if (!existing || (!existing.sectionId && p.sectionId)) {
      byKey.set(key, p);
    }
  }
  return Array.from(byKey.values());
}

/**
 * Checks if actor is a Parent.
 */
function isParent(actor) {
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return role === SYSTEM_ROLES.PARENT || role === 'PARENT';
}

/**
 * Checks if actor is a Student.
 */
function isStudent(actor) {
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return role === SYSTEM_ROLES.STUDENT || role === 'STUDENT';
}

const ADMIN_OVERLAY_ROLES = new Set([
  SYSTEM_ROLES.SUPER_ADMIN,
  SYSTEM_ROLES.SCHOOL_ADMIN,
  SYSTEM_ROLES.PRINCIPAL,
  'SUPER_ADMIN',
  'SUPERADMIN',
  'SCHOOL_ADMIN',
  'PRINCIPAL',
  'TENANT_ADMIN',
  'ADMIN'
]);

function isAdminOverlayViewer(actor) {
  if (!actor || isParent(actor) || isStudent(actor)) return false;
  if (hasAdminPanelScope(actor)) return true;
  const sr = String(actor.systemRole || actor.role || '').trim().toUpperCase().replace(/\s+/g, '_');
  if (ADMIN_OVERLAY_ROLES.has(sr)) return true;
  if (Array.isArray(actor.roles)) {
    return actor.roles.some((r) => ADMIN_OVERLAY_ROLES.has(String(r).trim().toUpperCase().replace(/\s+/g, '_')));
  }
  return false;
}

/**
 * Resolves teacher StaffProfile and verifies active status.
 */
export async function resolveTeacherProfile(schoolId, actor, tx) {
  const userId = actor?.id || actor?.userId;
  if (!userId) {
    throw new ForbiddenError('Authenticated user ID missing');
  }

  const profile = await timetableRepository.findStaffProfileByUserId(schoolId, userId, tx);

  if (!profile) {
    throw new ForbiddenError('Staff profile not found for authenticated teacher');
  }

  if (profile.user?.isActive === false || profile.status === 'Inactive') {
    throw new ForbiddenError('Teacher account is deactivated or inactive');
  }

  return profile;
}

/**
 * Lists timetable periods with role and tenant scoping.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [query={}] - Validated query filters
 * @param {Object} [actor={}] - Authenticated actor
 * @returns {Promise<Array<Object>>}
 */
export async function listTimetables(schoolId, query = {}, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list timetables');
  }

  const readMode = isAdminOverlayViewer(actor) ? 'adminRead' : 'liveRead';
  const scope = await resolveScopeSafe(schoolId, options, readMode);
  if (scope.empty) {
    return [];
  }
  const includeYearMeta = Boolean(options.includeYearMeta);

  const filterOptions = {
    classId: query.classId,
    teacherId: query.teacherId,
    subjectId: query.subjectId,
    sectionId: query.sectionId,
    dayOfWeek: query.dayOfWeek,
    ...(query.needsReview !== undefined ? { needsReview: query.needsReview === 'true' || query.needsReview === true } : {}),
    academicYearWhere: scope.where,
    academicYearId: scope.academicYearId,
    isNonCurrentYear: Boolean(scope.academicYearId && !scope.isCurrent)
  };

  let scopedSectionIds = null;

  // 1. Parent Scope Enforcement
  if (isParent(actor)) {
    const userId = actor.id || actor.userId;
    const authorizedClassIds = await timetableRepository.findAuthorizedClassIdsForParent(schoolId, userId);

    if (authorizedClassIds.length === 0) {
      return [];
    }

    if (filterOptions.classId) {
      if (!authorizedClassIds.includes(filterOptions.classId)) {
        return [];
      }
    } else if (authorizedClassIds.length === 1) {
      filterOptions.classId = authorizedClassIds[0];
    }

    // Parents only see the timetable of the section(s) their children attend
    const parentSectionIds = await timetableRepository.findAuthorizedSectionIdsForParent(
      schoolId,
      userId,
      filterOptions.classId || null
    );
    scopedSectionIds = parentSectionIds;
  }

  // 2. Student Scope Enforcement
  if (isStudent(actor)) {
    const userId = actor.id || actor.userId;
    const student = await timetableRepository.findStudentByUserId(schoolId, userId);

    if (!student || !student.classId) {
      return [];
    }

    if (filterOptions.classId && filterOptions.classId !== student.classId) {
      return [];
    }

    filterOptions.classId = student.classId;
    scopedSectionIds = student.sectionId ? [student.sectionId] : [];
  }

  let periods = await timetableRepository.findTimetablePeriods(schoolId, filterOptions);
  periods = await filterValidSectionedPeriods(schoolId, periods, scope);

  // Students / parents: only their own section's timetable (not every section of the class)
  if (scopedSectionIds && !filterOptions.sectionId) {
    periods = pickSectionPeriods(periods, scopedSectionIds);
  }

  const formattedPeriods = periods.map((p) => formatPeriod(p, { includeYearMeta }));
  if (query.date && isAdminOverlayViewer(actor) && scope.isCurrent) {
    const overlay = await getPublishedOverlayForDate({
      schoolId,
      date: query.date,
      classId: filterOptions.classId || null,
      sectionIds: filterOptions.sectionId ? [filterOptions.sectionId] : null,
      teacherId: filterOptions.teacherId || null
    });
    const { periods: overlaidPeriods } = applyOverlayToPeriods({
      periods: formattedPeriods,
      overlay,
      includeUnmatched: false
    });
    return overlaidPeriods;
  }

  return formattedPeriods;
}

/**
 * Gets a structured weekly timetable for a specific class.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [actor={}] - Authenticated actor
 * @returns {Promise<Object>}
 */
export async function getClassTimetable(schoolId, classId, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to get class timetable');
  }

  const readMode = isAdminOverlayViewer(actor) ? 'adminRead' : 'liveRead';
  const scope = await resolveScopeSafe(schoolId, options, readMode);
  const isNonCurrent = Boolean(scope.academicYearId && !scope.isCurrent);
  const includeYearMeta = Boolean(options.includeYearMeta);

  const targetClass = isNonCurrent
    ? await timetableRepository.findYearClassInTenant(schoolId, scope.academicYearId, classId)
    : await timetableRepository.findClassInTenant(schoolId, classId);
  if (!targetClass) {
    throw new NotFoundError('Class not found for active school');
  }

  // Parent Authorization Check
  if (isParent(actor)) {
    const userId = actor.id || actor.userId;
    const authorizedClassIds = await timetableRepository.findAuthorizedClassIdsForParent(schoolId, userId);
    if (!authorizedClassIds.includes(classId)) {
      throw new NotFoundError('Class not found for active school');
    }
  }

  // Resolve which section's timetable is requested
  let scopedSectionIds = null;
  let targetSection = null;

  if (options.sectionId) {
    if (!UUID_RE.test(options.sectionId)) {
      throw new ValidationError('sectionId must be a valid UUID');
    }
    targetSection = isNonCurrent
      ? await timetableRepository.findYearSectionInTenant(schoolId, scope.academicYearId, options.sectionId, classId)
      : await timetableRepository.findSectionInTenant(schoolId, options.sectionId, classId);
    if (!targetSection) {
      throw new NotFoundError('Section not found for this class');
    }
    scopedSectionIds = [targetSection.id];
  }

  // Student Authorization Check (students are always pinned to their own section)
  if (isStudent(actor)) {
    const userId = actor.id || actor.userId;
    const student = await timetableRepository.findStudentByUserId(schoolId, userId);
    if (!student || student.classId !== classId) {
      throw new NotFoundError('Class not found for active school');
    }
    scopedSectionIds = student.sectionId ? [student.sectionId] : [];
  }

  // Parents are limited to the section(s) of their own children
  if (isParent(actor)) {
    const userId = actor.id || actor.userId;
    const childSectionIds = await timetableRepository.findAuthorizedSectionIdsForParent(schoolId, userId, classId);
    scopedSectionIds = scopedSectionIds
      ? scopedSectionIds.filter((id) => childSectionIds.includes(id))
      : childSectionIds;
  }

  let periods = scope.empty
    ? []
    : await timetableRepository.findTimetablePeriods(schoolId, {
      classId,
      academicYearWhere: scope.where,
      academicYearId: scope.academicYearId,
      isNonCurrentYear: isNonCurrent
    });
  periods = await filterValidSectionedPeriods(schoolId, periods, scope);
  if (scopedSectionIds) {
    periods = pickSectionPeriods(periods, scopedSectionIds);
  }
  let formattedPeriods = periods.map((p) => formatPeriod(p, { includeYearMeta }));
  let overlayMeta = null;

  if (options.date && isAdminOverlayViewer(actor) && scope.isCurrent && !scope.empty) {
    const overlay = await getPublishedOverlayForDate({
      schoolId,
      date: options.date,
      classId,
      sectionIds: scopedSectionIds
    });
    const {
      periods: overlaidPeriods,
      matchedCount,
      unmatchedSubstitutions
    } = applyOverlayToPeriods({
      periods: formattedPeriods,
      overlay,
      includeUnmatched: true
    });
    formattedPeriods = overlaidPeriods;
    overlayMeta = {
      overlayDate: options.date,
      overlayApplied: matchedCount > 0 || unmatchedSubstitutions.length > 0,
      unmatchedSubstitutions
    };
  }

  const schedule = buildScheduleGridFromFormatted(formattedPeriods);

  // Class teachers of the requested section (falls back to the class-level teacher)
  const sectionTeachers = targetSection
    ? await (isNonCurrent
      ? timetableRepository.findYearSectionClassTeachers(schoolId, scope.academicYearId, targetSection.id)
      : timetableRepository.findSectionClassTeachers(schoolId, targetSection.id))
    : [];
  const fallbackTeachers = targetClass.classTeacher ? [targetClass.classTeacher] : [];
  const classTeachers = sectionTeachers.length > 0 ? sectionTeachers : fallbackTeachers;

  return {
    classId: targetClass.id,
    className: targetClass.name,
    sectionId: targetSection?.id || null,
    sectionName: targetSection?.name || null,
    classTeachers,
    classTeacherId: classTeachers[0]?.id || targetClass.classTeacherId || null,
    classTeacherName: classTeachers.length > 0
      ? classTeachers.map((t) => t.name).filter(Boolean).join(', ')
      : (targetClass.classTeacher?.name || null),
    schedule,
    periods: formattedPeriods,
    ...(overlayMeta || {})
  };
}

/**
 * Creates a single timetable period.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Period payload
 * @param {Object} [actor={}] - Authenticated actor
 * @returns {Promise<Object>}
 */
export async function createTimetablePeriod(schoolId, data, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create timetable period');
  }

  const normalizedDay = normalizeDayOfWeek(data.dayOfWeek ?? data.day);
  if (!normalizedDay) {
    throw new ValidationError('dayOfWeek (1-6 or valid day name) is required and must be valid');
  }

  const writeScope = await resolveScopeSafe(schoolId, options, 'write');
  const includeYearMeta = Boolean(options.includeYearMeta);
  const yearId = writeScope.academicYearId;

  // 4. Require teacher before entity lookups
  if (!data.teacherId) {
    throw new ValidationError('A teacher must be assigned to the period');
  }

  await validateEntitiesForYear(schoolId, writeScope, {
    classId: data.classId,
    sectionId: data.sectionId || null,
    subjectId: data.subjectId || null,
    teacherId: data.teacherId
  });

  // 5. Conflict Detection: Class/section period overlap or duplicate slot (within same year)
  const existingClassPeriods = await timetableRepository.findTimetablePeriods(schoolId, {
    classId: data.classId,
    ...(data.sectionId ? { sectionId: data.sectionId } : {}),
    dayOfWeek: normalizedDay,
    ...(yearId !== null && yearId !== undefined ? { academicYearId: yearId } : {}),
    isNonCurrentYear: Boolean(yearId && !writeScope.isCurrent)
  });
  for (const existing of existingClassPeriods) {
    if ((existing.sectionId || null) !== (data.sectionId || null)) continue;
    const isOverlap = areTimeIntervalsOverlapping(data.startTime, data.endTime, existing.startTime, existing.endTime);
    const isSamePeriod = data.periodNumber !== undefined && Number(existing.periodNumber) === Number(data.periodNumber);
    if (isOverlap || isSamePeriod) {
      const dayName = DAY_OF_WEEK_TO_NAME[normalizedDay] || 'that day';
      throw new ConflictError(
        `Class schedule conflict: Class already has a period scheduled on ${dayName} from ${existing.startTime} to ${existing.endTime}. Periods within the same class cannot have overlapping time schedules.`
      );
    }
  }

  // 6. Conflict Detection: Teacher schedule overlap or duplicate period across all classes in same year
  if (data.teacherId) {
    const existingTeacherPeriods = await timetableRepository.findTimetablePeriods(schoolId, {
      teacherId: data.teacherId,
      dayOfWeek: normalizedDay,
      ...(yearId !== null && yearId !== undefined ? { academicYearId: yearId } : {}),
      isNonCurrentYear: Boolean(yearId && !writeScope.isCurrent)
    });
    for (const existing of existingTeacherPeriods) {
      const isOverlap = areTimeIntervalsOverlapping(data.startTime, data.endTime, existing.startTime, existing.endTime);
      const isSamePeriod = data.periodNumber !== undefined && Number(existing.periodNumber) === Number(data.periodNumber);
      if (isOverlap || isSamePeriod) {
        const teacherName = existing.teacher?.name || 'The teacher';
        const conflictingClass = existing.class?.name
          ? `${existing.class.name}${existing.section?.name ? ` - Section ${existing.section.name}` : ''}`
          : 'another class';
        const dayName = DAY_OF_WEEK_TO_NAME[normalizedDay] || 'that day';
        throw new ConflictError(
          `Teacher schedule conflict: ${teacherName} is already assigned to ${conflictingClass} on ${dayName} from ${existing.startTime} to ${existing.endTime}. A teacher cannot be assigned to two different classes in the same time slot.`
        );
      }
    }
  }

  const actorUserId = actor?.id || actor?.userId || null;
  let created;
  try {
    const payload = {
      ...data,
      dayOfWeek: normalizedDay,
      ...(yearId ? { academicYearId: yearId } : {}),
      needsReview: false,
      reviewReason: null
    };
    if (writeScope.academicYear && timetableRepository.syncTimetableSetupInTx) {
      created = await timetableRepository.runTransaction(async (tx) => {
        const row = await timetableRepository.createTimetablePeriod(schoolId, payload, tx);
        await timetableRepository.syncTimetableSetupInTx(schoolId, writeScope.academicYear, actorUserId, tx);
        return row;
      });
    } else {
      created = await timetableRepository.createTimetablePeriod(schoolId, payload);
    }
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError('A timetable period already exists for this teacher or class section in that slot.');
    }
    throw err;
  }

  createAuditLog({
    schoolId,
    entityType: 'TimetablePeriod',
    entityId: created.id,
    actionPerformed: 'CREATE_TIMETABLE_PERIOD',
    userName: actor?.name || actor?.email || 'Administrator',
    userRole: actor?.role || actor?.systemRole || null,
    modifiedFields: {
      academicYearId: yearId || null,
      classId: created.classId,
      subjectId: created.subjectId,
      teacherId: created.teacherId,
      dayOfWeek: created.dayOfWeek,
      startTime: created.startTime,
      endTime: created.endTime
    }
  }).catch(() => { });

  return formatPeriod(created, { includeYearMeta });
}

/**
 * Updates a single timetable period.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @param {Object} data - Update payload
 * @param {Object} [actor={}] - Authenticated actor
 * @returns {Promise<Object>}
 */
export async function updateTimetablePeriod(schoolId, id, data, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update timetable period');
  }

  const existing = await timetableRepository.findTimetablePeriodById(schoolId, id);
  if (!existing) {
    throw new NotFoundError('Timetable period not found for active school');
  }

  const periodYearObj = existing.academicYearId
    ? await timetableRepository.findAcademicYearById?.(schoolId, existing.academicYearId)
    : null;
  const writeScope = periodYearObj
    ? (assertAcademicYearWritable(periodYearObj), { academicYear: periodYearObj, academicYearId: periodYearObj.id, isCurrent: Boolean(periodYearObj.isCurrent) })
    : await resolveScopeSafe(schoolId, options, 'write');

  if (options.requestedYearHeader && writeScope.academicYearId && existing.academicYearId && existing.academicYearId !== writeScope.academicYearId) {
    throw new NotFoundError('Timetable period not found for selected academic year');
  }

  const includeYearMeta = Boolean(options.includeYearMeta);
  const yearId = existing.academicYearId ?? writeScope.academicYearId;
  const effectiveClassId = data.classId || existing.classId;
  const effectiveSectionId = data.sectionId !== undefined ? (data.sectionId || null) : (existing.sectionId || null);

  if (data.teacherId !== undefined && !data.teacherId) {
    throw new ValidationError('A teacher must be assigned to the period');
  }

  const effectiveTeacherId = data.teacherId !== undefined ? data.teacherId : existing.teacherId;
  const effectiveSubjectId = data.subjectId !== undefined ? data.subjectId : existing.subjectId;

  await validateEntitiesForYear(schoolId, writeScope, {
    classId: effectiveClassId,
    sectionId: effectiveSectionId,
    subjectId: data.subjectId !== undefined ? data.subjectId : null,
    teacherId: data.teacherId !== undefined ? data.teacherId : null
  });

  // 5. Cross-field time validation if one time is updated
  const effectiveStart = data.startTime || existing.startTime;
  const effectiveEnd = data.endTime || existing.endTime;
  if (!isEndTimeAfterStartTime(effectiveStart, effectiveEnd)) {
    throw new ValidationError('endTime must be later than startTime');
  }

  const effectiveDay = data.dayOfWeek !== undefined ? (normalizeDayOfWeek(data.dayOfWeek) || existing.dayOfWeek) : existing.dayOfWeek;
  const effectivePeriodNumber = data.periodNumber !== undefined ? Number(data.periodNumber) : existing.periodNumber;

  // 6. Conflict Detection: Class/section period overlap (excluding current period) within same year
  const existingClassPeriods = await timetableRepository.findTimetablePeriods(schoolId, {
    classId: effectiveClassId,
    ...(effectiveSectionId ? { sectionId: effectiveSectionId } : {}),
    dayOfWeek: effectiveDay,
    ...(yearId !== null && yearId !== undefined ? { academicYearId: yearId } : {}),
    isNonCurrentYear: Boolean(yearId && !writeScope.isCurrent)
  });
  for (const item of existingClassPeriods) {
    if (item.id === id || (item.sectionId || null) !== effectiveSectionId) continue;
    const isOverlap = areTimeIntervalsOverlapping(effectiveStart, effectiveEnd, item.startTime, item.endTime);
    const isSamePeriod = effectivePeriodNumber !== undefined && Number(item.periodNumber) === Number(effectivePeriodNumber);
    if (isOverlap || isSamePeriod) {
      const dayName = DAY_OF_WEEK_TO_NAME[effectiveDay] || 'that day';
      throw new ConflictError(
        `Class schedule conflict: Class already has a period scheduled on ${dayName} from ${item.startTime} to ${item.endTime}. Periods within the same class cannot have overlapping time schedules.`
      );
    }
  }

  // 7. Conflict Detection: Teacher schedule overlap across all classes in same year (excluding current period)
  if (effectiveTeacherId) {
    const existingTeacherPeriods = await timetableRepository.findTimetablePeriods(schoolId, {
      teacherId: effectiveTeacherId,
      dayOfWeek: effectiveDay,
      ...(yearId !== null && yearId !== undefined ? { academicYearId: yearId } : {}),
      isNonCurrentYear: Boolean(yearId && !writeScope.isCurrent)
    });
    for (const item of existingTeacherPeriods) {
      if (item.id === id) continue;
      const isOverlap = areTimeIntervalsOverlapping(effectiveStart, effectiveEnd, item.startTime, item.endTime);
      const isSamePeriod = effectivePeriodNumber !== undefined && Number(item.periodNumber) === Number(effectivePeriodNumber);
      if (isOverlap || isSamePeriod) {
        const teacherName = item.teacher?.name || 'The teacher';
        const conflictingClass = item.class?.name
          ? `${item.class.name}${item.section?.name ? ` - Section ${item.section.name}` : ''}`
          : 'another class';
        const dayName = DAY_OF_WEEK_TO_NAME[effectiveDay] || 'that day';
        throw new ConflictError(
          `Teacher schedule conflict: ${teacherName} is already assigned to ${conflictingClass} on ${dayName} from ${item.startTime} to ${item.endTime}. A teacher cannot be assigned to two different classes in the same time slot.`
        );
      }
    }
  }

  const updatePayload = { ...data };
  if (existing.needsReview && effectiveTeacherId && effectiveSubjectId) {
    updatePayload.needsReview = false;
    updatePayload.reviewReason = null;
  }

  const actorUserId = actor?.id || actor?.userId || null;
  let updated;
  try {
    if (writeScope.academicYear && timetableRepository.syncTimetableSetupInTx) {
      updated = await timetableRepository.runTransaction(async (tx) => {
        const row = await timetableRepository.updateTimetablePeriod(schoolId, id, updatePayload, tx);
        await timetableRepository.syncTimetableSetupInTx(schoolId, writeScope.academicYear, actorUserId, tx);
        return row;
      });
    } else {
      updated = await timetableRepository.updateTimetablePeriod(schoolId, id, updatePayload);
    }
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError('A timetable period already exists for this teacher or class section in that slot.');
    }
    throw err;
  }

  createAuditLog({
    schoolId,
    entityType: 'TimetablePeriod',
    entityId: updated.id,
    actionPerformed: 'UPDATE_TIMETABLE_PERIOD',
    userName: actor?.name || actor?.email || 'Administrator',
    userRole: actor?.role || actor?.systemRole || null,
    modifiedFields: updatePayload
  }).catch(() => { });

  return formatPeriod(updated, { includeYearMeta });
}

/**
 * Deletes a single timetable period.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @param {Object} [actor={}] - Authenticated actor
 * @returns {Promise<{ message: string, id: string }>}
 */
export async function deleteTimetablePeriod(schoolId, id, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete timetable period');
  }

  const existing = await timetableRepository.findTimetablePeriodById(schoolId, id);
  if (!existing) {
    throw new NotFoundError('Timetable period not found for active school');
  }

  const periodYearObj = existing.academicYearId
    ? await timetableRepository.findAcademicYearById?.(schoolId, existing.academicYearId)
    : null;
  if (periodYearObj) {
    assertAcademicYearWritable(periodYearObj);
  }
  const writeScope = periodYearObj
    ? { academicYear: periodYearObj, academicYearId: periodYearObj.id, isCurrent: Boolean(periodYearObj.isCurrent) }
    : await resolveScopeSafe(schoolId, options, 'write');

  const actorUserId = actor?.id || actor?.userId || null;
  if (writeScope.academicYear && timetableRepository.syncTimetableSetupInTx) {
    await timetableRepository.runTransaction(async (tx) => {
      await timetableRepository.deleteTimetablePeriod(schoolId, id, tx);
      await timetableRepository.syncTimetableSetupInTx(schoolId, writeScope.academicYear, actorUserId, tx);
    });
  } else {
    await timetableRepository.deleteTimetablePeriod(schoolId, id);
  }

  createAuditLog({
    schoolId,
    entityType: 'TimetablePeriod',
    entityId: id,
    actionPerformed: 'DELETE_TIMETABLE_PERIOD',
    userName: actor?.name || actor?.email || 'Administrator',
    userRole: actor?.role || actor?.systemRole || null,
    modifiedFields: {
      deletedPeriod: {
        classId: existing.classId,
        subjectId: existing.subjectId,
        teacherId: existing.teacherId,
        dayOfWeek: existing.dayOfWeek,
        startTime: existing.startTime,
        endTime: existing.endTime
      }
    }
  }).catch(() => { });

  return {
    message: 'Timetable period deleted successfully',
    id
  };
}

/**
 * Replaces the entire weekly timetable for a class atomically in a transaction.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} payload - { schedule: { Monday: [...] }, periods: [...], customData: {} }
 * @param {Object} [actor={}] - Authenticated actor
 * @returns {Promise<Object>} Formatted weekly schedule
 */
export async function replaceClassTimetable(schoolId, classId, payload = {}, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to replace class timetable');
  }

  const writeScope = await resolveScopeSafe(schoolId, options, 'write');
  const yearId = writeScope.academicYearId;
  const isNonCurrent = Boolean(yearId && !writeScope.isCurrent);
  const includeYearMeta = Boolean(options.includeYearMeta);

  // 1. Verify target class and section in scope
  const { targetClass, targetSection } = await validateEntitiesForYear(schoolId, writeScope, {
    classId,
    sectionId: payload.sectionId || null
  });

  // 2. Flatten and normalize incoming slots from schedule map or periods array
  const rawSlots = [];

  if (payload.schedule && typeof payload.schedule === 'object') {
    for (const [dayKey, slots] of Object.entries(payload.schedule)) {
      const normalizedDay = normalizeDayOfWeek(dayKey);
      if (!normalizedDay) continue;

      if (Array.isArray(slots)) {
        slots.forEach((slot, index) => {
          rawSlots.push({
            ...slot,
            dayOfWeek: normalizedDay,
            periodNumber: slot.periodNumber || index + 1
          });
        });
      }
    }
  } else if (Array.isArray(payload.periods)) {
    payload.periods.forEach((slot, index) => {
      const normalizedDay = normalizeDayOfWeek(slot.dayOfWeek || slot.day);
      if (normalizedDay) {
        rawSlots.push({
          ...slot,
          dayOfWeek: normalizedDay,
          periodNumber: slot.periodNumber || index + 1
        });
      }
    });
  }

  // 3. Pre-transaction validation of all referenced entities and times
  const validatedPeriods = [];

  // Template slots: the source of truth for times of linked periods (for this academic year)
  const templateRecord = await timetableRepository.findTemplate(
    schoolId,
    undefined,
    yearId !== null && yearId !== undefined ? yearId : undefined
  );
  const templateSlotMap = new Map();
  let periodNo = 0;
  for (const ts of templateRecord?.slots || []) {
    if (ts.slotType === 'PERIOD') periodNo += 1;
    templateSlotMap.set(ts.id, { ...ts, periodNumber: periodNo });
  }

  const verifiedSectionSet = new Set(targetSection ? [targetSection.id] : []);
  const verifiedSubjectSet = new Set();
  const verifiedTeacherSet = new Set();

  for (let i = 0; i < rawSlots.length; i++) {
    const slot = { ...rawSlots[i] };

    if (slot.templateSlotId) {
      const tSlot = templateSlotMap.get(slot.templateSlotId);
      if (!tSlot) {
        throw new NotFoundError(`Template slot '${slot.templateSlotId}' not found in active school`);
      }
      if (tSlot.slotType !== 'PERIOD') {
        throw new ValidationError(`"${tSlot.label}" is a ${tSlot.slotType.toLowerCase()} and cannot have a subject or teacher`);
      }
      slot.startTime = tSlot.startTime;
      slot.endTime = tSlot.endTime;
      slot.periodNumber = tSlot.periodNumber;
    }

    if (!slot.startTime || !slot.endTime) {
      throw new ValidationError(`Period at index ${i} is missing startTime or endTime`);
    }

    if (!isEndTimeAfterStartTime(slot.startTime, slot.endTime)) {
      throw new ValidationError(`Period at index ${i} has endTime earlier than or equal to startTime (${slot.startTime} - ${slot.endTime})`);
    }

    // A teacher must be assigned to every period
    if (!slot.teacherId) {
      throw new ValidationError(`Period at index ${i} requires a teacher to be assigned`);
    }

    const needSectionCheck = !targetSection && slot.sectionId && !verifiedSectionSet.has(slot.sectionId);
    const needSubjectCheck = slot.subjectId && !verifiedSubjectSet.has(slot.subjectId);
    const needTeacherCheck = slot.teacherId && !verifiedTeacherSet.has(slot.teacherId);

    if (needSectionCheck || needSubjectCheck || needTeacherCheck) {
      await validateEntitiesForYear(schoolId, writeScope, {
        classId,
        sectionId: targetSection ? targetSection.id : (slot.sectionId || null),
        subjectId: needSubjectCheck ? slot.subjectId : null,
        teacherId: needTeacherCheck ? slot.teacherId : null
      });
      if (needSectionCheck) verifiedSectionSet.add(slot.sectionId);
      if (needSubjectCheck) verifiedSubjectSet.add(slot.subjectId);
      if (needTeacherCheck) verifiedTeacherSet.add(slot.teacherId);
    }

    validatedPeriods.push({
      classId,
      sectionId: targetSection ? targetSection.id : (slot.sectionId || null),
      subjectId: slot.subjectId || null,
      teacherId: slot.teacherId || null,
      templateSlotId: slot.templateSlotId || null,
      dayOfWeek: slot.dayOfWeek,
      periodNumber: slot.periodNumber || 1,
      startTime: slot.startTime,
      endTime: slot.endTime,
      roomNumber: slot.roomNumber || null,
      needsReview: false,
      reviewReason: null
    });
  }

  // 3a. Conflict Detection: Overlapping periods within the same class
  for (let i = 0; i < validatedPeriods.length; i++) {
    for (let j = i + 1; j < validatedPeriods.length; j++) {
      const p1 = validatedPeriods[i];
      const p2 = validatedPeriods[j];
      if (p1.dayOfWeek === p2.dayOfWeek) {
        if (areTimeIntervalsOverlapping(p1.startTime, p1.endTime, p2.startTime, p2.endTime)) {
          const dayName = DAY_OF_WEEK_TO_NAME[p1.dayOfWeek] || 'that day';
          throw new ConflictError(
            `Class schedule conflict: Overlapping periods detected on ${dayName} (${p1.startTime}-${p1.endTime} and ${p2.startTime}-${p2.endTime}). Periods within the same class cannot have overlapping time schedules.`
          );
        }
      }
    }
  }

  // 3b. Conflict Detection: Overlapping periods for the same teacher within this schedule
  for (let i = 0; i < validatedPeriods.length; i++) {
    for (let j = i + 1; j < validatedPeriods.length; j++) {
      const p1 = validatedPeriods[i];
      const p2 = validatedPeriods[j];
      if (p1.teacherId && p2.teacherId && p1.teacherId === p2.teacherId && p1.dayOfWeek === p2.dayOfWeek) {
        if (areTimeIntervalsOverlapping(p1.startTime, p1.endTime, p2.startTime, p2.endTime)) {
          const dayName = DAY_OF_WEEK_TO_NAME[p1.dayOfWeek] || 'that day';
          throw new ConflictError(
            `Teacher schedule conflict: Teacher is assigned to overlapping periods on ${dayName} (${p1.startTime}-${p1.endTime} and ${p2.startTime}-${p2.endTime}). A teacher cannot be assigned to overlapping time slots.`
          );
        }
      }
    }
  }

  // 3c. Conflict Detection: Teacher already assigned to another class in overlapping time slot (within same year)
  const teacherIds = Array.from(new Set(validatedPeriods.map(p => p.teacherId).filter(Boolean)));
  let otherClassPeriods = [];
  if (teacherIds.length > 0) {
    const allTeacherPeriods = await timetableRepository.findTimetablePeriods(schoolId, {
      teacherId: teacherIds,
      ...(yearId !== null && yearId !== undefined ? { academicYearId: yearId } : {}),
      isNonCurrentYear: isNonCurrent
    });
    const existingTeacherPeriods = allTeacherPeriods.filter((e) => {
      if (e.classId !== classId) return true;
      if (!targetSection) return false;
      return Boolean(e.sectionId) && e.sectionId !== targetSection.id;
    });
    otherClassPeriods = existingTeacherPeriods;

    for (const p of validatedPeriods) {
      if (!p.teacherId) continue;
      for (const existing of existingTeacherPeriods) {
        if (existing.teacherId === p.teacherId && existing.dayOfWeek === p.dayOfWeek) {
          if (areTimeIntervalsOverlapping(p.startTime, p.endTime, existing.startTime, existing.endTime)) {
            const teacherName = existing.teacher?.name || 'The teacher';
            const conflictingClass = existing.class?.name
              ? `${existing.class.name}${existing.section?.name ? ` - Section ${existing.section.name}` : ''}`
              : 'another class';
            const dayName = DAY_OF_WEEK_TO_NAME[p.dayOfWeek] || 'that day';
            throw new ConflictError(
              `Teacher schedule conflict: ${teacherName} is already assigned to ${conflictingClass} on ${dayName} from ${existing.startTime} to ${existing.endTime}. A teacher cannot be assigned to two different classes in the same time slot.`
            );
          }
        }
      }
    }
  }

  // 4. Execute atomic replacement inside transaction
  const actorUserId = actor?.id || actor?.userId || null;
  let savedPeriods;
  try {
    savedPeriods = await timetableRepository.runTransaction(async (tx) => {
      const rows = await timetableRepository.replaceClassTimetable(schoolId, classId, validatedPeriods, tx, {
        sectionId: targetSection?.id || null,
        ...(yearId !== null && yearId !== undefined ? { academicYearId: yearId } : {})
      });
      if (writeScope.academicYear && timetableRepository.syncTimetableSetupInTx) {
        await timetableRepository.syncTimetableSetupInTx(schoolId, writeScope.academicYear, actorUserId, tx);
      }
      return rows;
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      // Name the entry that blocks the save: same teacher, day and period number (its times may differ)
      for (const p of validatedPeriods) {
        const clash = otherClassPeriods.find(
          (e) => e.teacherId === p.teacherId && e.dayOfWeek === p.dayOfWeek && e.periodNumber === p.periodNumber
        );
        if (!clash) continue;
        const className = clash.class?.name || 'another class';
        const sectionName = clash.section?.name ? ` - Section ${clash.section.name}` : ' (no section)';
        throw new ConflictError(
          `${clash.teacher?.name || 'This teacher'} already has ${className}${sectionName} on ${DAY_OF_WEEK_TO_NAME[p.dayOfWeek] || 'that day'}, period ${p.periodNumber} (${clash.startTime}-${clash.endTime}).`
        );
      }
      throw new ConflictError('A timetable period conflicts with an existing teacher or class section period slot.');
    }
    throw err;
  }

  // Return only what the saved section should see (its own periods, or the shared fallback)
  const visiblePeriods = targetSection ? pickSectionPeriods(savedPeriods, [targetSection.id]) : savedPeriods;

  createAuditLog({
    schoolId,
    entityType: 'ClassTimetable',
    entityId: classId,
    actionPerformed: 'REPLACE_CLASS_TIMETABLE',
    userName: actor?.name || actor?.email || 'Administrator',
    userRole: actor?.role || actor?.systemRole || null,
    modifiedFields: {
      academicYearId: yearId || null,
      classId,
      sectionId: targetSection?.id || null,
      periodCount: validatedPeriods.length
    }
  }).catch(() => { });

  const schedule = formatScheduleGrid(visiblePeriods, { includeYearMeta });

  const sectionTeachers = targetSection
    ? await (isNonCurrent
      ? timetableRepository.findYearSectionClassTeachers(schoolId, yearId, targetSection.id)
      : timetableRepository.findSectionClassTeachers(schoolId, targetSection.id))
    : [];
  const fallbackTeachers = targetClass.classTeacher ? [targetClass.classTeacher] : [];
  const classTeachers = sectionTeachers.length > 0 ? sectionTeachers : fallbackTeachers;

  return {
    classId: targetClass.id,
    className: targetClass.name,
    sectionId: targetSection?.id || null,
    sectionName: targetSection?.name || null,
    classTeachers,
    classTeacherId: classTeachers[0]?.id || targetClass.classTeacherId || null,
    classTeacherName: classTeachers.length > 0
      ? classTeachers.map((t) => t.name).filter(Boolean).join(', ')
      : (targetClass.classTeacher?.name || null),
    schedule,
    periods: visiblePeriods.map((p) => formatPeriod(p, { includeYearMeta }))
  };
}

/**
 * Returns the authenticated teacher's subject schedule and class teacher schedule.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} actor - Authenticated teacher
 * @returns {Promise<Object>}
 */
export async function getMySchedule(schoolId, actor, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to get teacher schedule');
  }

  const readScope = await resolveScopeSafe(schoolId, options, 'liveRead');
  const includeYearMeta = Boolean(options.includeYearMeta);
  const teacherProfile = await resolveTeacherProfile(schoolId, actor);

  // 1. Fetch Subject Teacher Periods (strictly from live/published year per Section 12.1)
  const rawSubjectPeriods = readScope.empty
    ? []
    : await timetableRepository.findTimetablePeriods(schoolId, {
      teacherId: teacherProfile.id,
      academicYearWhere: readScope.where,
      academicYearId: readScope.academicYearId,
      isNonCurrentYear: Boolean(readScope.academicYearId && !readScope.isCurrent)
    });
  const validSubjectPeriods = await filterValidSectionedPeriods(schoolId, rawSubjectPeriods, readScope);
  const subjectPeriods = dedupeTeacherSubjectPeriods(validSubjectPeriods);

  // 2. Fetch Class Teacher Periods. A teacher can be class teacher of SEVERAL sections
  //    (e.g. XI-A + XI-B), so build one "unit" per headed section / class.
  const unitMap = new Map(); // key -> { key, classId, className, sectionId, sectionName }
  const addUnit = (u) => {
    const key = `${u.classId}:${u.sectionId || 'all'}`;
    if (!unitMap.has(key)) unitMap.set(key, { key, ...u });
  };

  // Source of truth: SectionClassTeacher join table via getTeacherAssignments()
  // (covers section-level co-teachers AND class-level unsplit assignments such as "XI - A, XI - B").
  const scope = await getTeacherAssignments(schoolId, actor?.id || actor?.userId);
  const headedSectionIds = Array.from(scope?.classTeacherSectionIds || []);
  const headedSectionRecords = (await timetableRepository.findSectionsByIds(schoolId, headedSectionIds)) || [];
  for (const sec of headedSectionRecords) {
    addUnit({
      classId: sec.classId,
      className: sec.class?.name || null,
      sectionId: sec.id,
      sectionName: sec.name || null
    });
  }

  // Legacy single assignment (kept for data created before multi-section support)
  if (teacherProfile.assignedClassId) {
    const assignedUnitId = teacherProfile.customData?.assignments?.assignedClassId;
    let legacySection = null;
    if (assignedUnitId && assignedUnitId !== teacherProfile.assignedClassId && UUID_RE.test(assignedUnitId)) {
      legacySection = await timetableRepository.findSectionInTenant(
        schoolId,
        assignedUnitId,
        teacherProfile.assignedClassId
      );
    }
    if (legacySection) {
      addUnit({
        classId: teacherProfile.assignedClassId,
        className: teacherProfile.assignedClass?.name || null,
        sectionId: legacySection.id,
        sectionName: legacySection.name || null
      });
    } else if (headedSectionRecords.length === 0) {
      // Class without sections (or legacy whole-class assignment)
      addUnit({
        classId: teacherProfile.assignedClassId,
        className: teacherProfile.assignedClass?.name || null,
        sectionId: null,
        sectionName: null
      });
    }
  }

  const classUnits = Array.from(unitMap.values());

  // Load each class's periods once, then narrow to each unit's own section
  const periodsByClass = new Map();
  for (const classId of new Set(classUnits.map((u) => u.classId))) {
    periodsByClass.set(
      classId,
      readScope.empty
        ? []
        : await timetableRepository.findTimetablePeriods(schoolId, {
          classId,
          academicYearWhere: readScope.where,
          academicYearId: readScope.academicYearId,
          isNonCurrentYear: Boolean(readScope.academicYearId && !readScope.isCurrent)
        })
    );
  }

  const classSchedulesByUnit = {};
  const classPeriodsByUnit = {};
  for (const unit of classUnits) {
    const all = periodsByClass.get(unit.classId) || [];
    const unitPeriods = unit.sectionId ? pickSectionPeriods(all, [unit.sectionId]) : all;
    classSchedulesByUnit[unit.key] = formatScheduleGrid(unitPeriods, { includeYearMeta });
    classPeriodsByUnit[unit.key] = unitPeriods.map((p) => formatPeriod(p, { includeYearMeta }));
  }

  // Primary unit = the section recorded as the teacher's main class (falls back to the first)
  const primaryUnitId = teacherProfile.customData?.assignments?.assignedClassId || null;
  const primaryUnit = classUnits.find((u) => u.sectionId && u.sectionId === primaryUnitId) || classUnits[0] || null;
  const primaryPeriods = primaryUnit
    ? (primaryUnit.sectionId
      ? pickSectionPeriods(periodsByClass.get(primaryUnit.classId) || [], [primaryUnit.sectionId])
      : (periodsByClass.get(primaryUnit.classId) || []))
    : [];

  const formattedSubjectPeriods = subjectPeriods.map((p) => formatPeriod(p, { includeYearMeta }));
  let finalClassSchedule = formatScheduleGrid(primaryPeriods, { includeYearMeta });
  let finalClassPeriods = primaryPeriods.map((p) => formatPeriod(p, { includeYearMeta }));
  let dateView = null;

  if (options?.date) {
    const overlay = await getPublishedOverlayForDate({
      schoolId,
      date: options.date,
      teacherId: teacherProfile.id,
      classUnits
    });

    // Teacher's personal periods for that weekday: mark covered periods + append substitute periods
    const personalRows = overlay.rows.filter(
      (r) => r.absentTeacherId === teacherProfile.id || r.substituteTeacherId === teacherProfile.id
    );
    const absentRows = personalRows.filter((r) => r.absentTeacherId === teacherProfile.id);
    const substituteRows = personalRows.filter((r) => r.substituteTeacherId === teacherProfile.id);

    const regularDayPeriods = overlay.dayOfWeek
      ? formattedSubjectPeriods.filter((p) => Number(p.dayOfWeek) === Number(overlay.dayOfWeek))
      : [];

    const { periods: coveredDayPeriods } = applyOverlayToPeriods({
      periods: regularDayPeriods,
      overlay: { ...overlay, rows: absentRows },
      includeUnmatched: false,
      roleResolver: () => 'ABSENT'
    });

    const extraSubstitutePeriods = overlay.dayOfWeek
      ? substituteRows.map((row) => ({
        id: `sub-${row.id}`,
        substitutionId: row.id,
        seenAt: row.seenAt ? (row.seenAt instanceof Date ? row.seenAt.toISOString() : row.seenAt) : null,
        schoolId,
        classId: row.classId,
        className: row.className,
        sectionId: row.sectionId || null,
        sectionName: row.sectionName || null,
        subjectId: row.subjectId || null,
        subjectName: row.subjectName || null,
        subjectCode: row.subjectCode || null,
        teacherId: teacherProfile.id,
        teacherName: teacherProfile.name,
        dayOfWeek: overlay.dayOfWeek,
        day: DAY_OF_WEEK_TO_NAME[overlay.dayOfWeek] || 'Monday',
        periodNumber: row.periodNumber,
        startTime: row.startTime,
        endTime: row.endTime,
        roomNumber: null,
        class: row.classId ? { id: row.classId, name: row.className } : null,
        section: row.sectionId ? { id: row.sectionId, name: row.sectionName } : null,
        subject: row.subjectId ? { id: row.subjectId, name: row.subjectName, code: row.subjectCode || null } : null,
        teacher: { id: teacherProfile.id, name: teacherProfile.name },
        isSubstitution: true,
        substitution: buildSubstitutionOverlayPayload(row, 'SUBSTITUTE')
      }))
      : [];

    const combinedDatePeriods = [...coveredDayPeriods, ...extraSubstitutePeriods].sort(
      (a, b) =>
        (Number(a.periodNumber) || 0) - (Number(b.periodNumber) || 0) ||
        (a.startTime || '').localeCompare(b.startTime || '')
    );

    dateView = {
      date: options.date,
      dayOfWeek: overlay.dayOfWeek,
      day: overlay.dayOfWeek ? (DAY_OF_WEEK_TO_NAME[overlay.dayOfWeek] || 'Sunday') : 'Sunday',
      overlayApplied: combinedDatePeriods.some((p) => Boolean(p.substitution || p.isSubstitution)),
      periods: combinedDatePeriods
    };

    // Scoped class-teacher unit overlays (only for classes/sections this teacher heads)
    for (const unit of classUnits) {
      const unitOverlayRows = overlay.rows.filter(
        (r) => r.classId === unit.classId && (!unit.sectionId || !r.sectionId || r.sectionId === unit.sectionId)
      );
      const { periods: overlaidUnitPeriods } = applyOverlayToPeriods({
        periods: classPeriodsByUnit[unit.key] || [],
        overlay: { ...overlay, rows: unitOverlayRows },
        includeUnmatched: false
      });
      classPeriodsByUnit[unit.key] = overlaidUnitPeriods;
      classSchedulesByUnit[unit.key] = buildScheduleGridFromFormatted(overlaidUnitPeriods);
    }

    if (primaryUnit) {
      finalClassPeriods = classPeriodsByUnit[primaryUnit.key] || [];
      finalClassSchedule = classSchedulesByUnit[primaryUnit.key] || formatScheduleGrid([]);
    }
  }

  const headedSections = classUnits
    .filter((u) => u.sectionId)
    .map((u) => ({
      sectionId: u.sectionId,
      sectionName: u.sectionName,
      classId: u.classId,
      className: u.className,
      label: u.className ? `${u.className} - Section ${u.sectionName}` : u.sectionName,
      classSchedule: classSchedulesByUnit[u.key],
      classPeriods: classPeriodsByUnit[u.key]
    }));

  return {
    teacherId: teacherProfile.id,
    teacherName: teacherProfile.name,
    isClassTeacher: classUnits.length > 0,
    assignedClassId: primaryUnit?.classId || teacherProfile.assignedClassId || null,
    assignedClassName: primaryUnit?.className || teacherProfile.assignedClass?.name || null,
    headedSections,
    subjectSchedule: buildScheduleGridFromFormatted(formattedSubjectPeriods),
    // Backward compatible: the primary class's timetable
    classSchedule: finalClassSchedule,
    // Multi-class support: every class/section this teacher is class teacher of
    classUnits: classUnits.map((u) => ({
      key: u.key,
      classId: u.classId,
      className: u.className,
      sectionId: u.sectionId,
      sectionName: u.sectionName,
      label: [u.className, u.sectionName].filter(Boolean).join(' - '),
      isPrimary: primaryUnit ? u.key === primaryUnit.key : false
    })),
    classSchedulesByUnit,
    classPeriodsByUnit,
    subjectPeriods: formattedSubjectPeriods,
    classPeriods: finalClassPeriods,
    ...(dateView ? { dateView } : {})
  };
}

/**
 * Returns the period template for the requested academic year (or null when not set up yet).
 */
export async function getTimetableTemplate(schoolId, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to get timetable template');
  }
  const scope = await resolveScopeSafe(schoolId, options, 'adminRead');
  const includeYearMeta = Boolean(options.includeYearMeta);
  const yearId = scope.academicYearId !== null && scope.academicYearId !== undefined ? scope.academicYearId : undefined;
  return formatTemplate(await timetableRepository.findTemplate(schoolId, undefined, yearId), { includeYearMeta });
}

/**
 * Creates / updates the academic-year period template.
 * Linked periods follow the new times automatically; slots that are in use cannot be removed.
 */
export async function saveTimetableTemplate(schoolId, payload = {}, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to save timetable template');
  }

  const writeScope = await resolveScopeSafe(schoolId, options, 'write');
  const yearId = writeScope.academicYearId;
  const includeYearMeta = Boolean(options.includeYearMeta);
  const slots = payload.slots || [];

  // Order + overlap validation (slots must run top to bottom without overlapping)
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!isEndTimeAfterStartTime(s.startTime, s.endTime)) {
      throw new ValidationError(`"${s.label}" must end after it starts`);
    }
    if (i > 0 && timeToMinutes(s.startTime) < timeToMinutes(slots[i - 1].endTime)) {
      throw new ValidationError(`"${s.label}" starts before "${slots[i - 1].label}" ends`);
    }
  }
  if (!slots.some((s) => s.slotType === 'PERIOD')) {
    throw new ValidationError('Add at least one teachable period');
  }

  const templateYearArg = yearId !== null && yearId !== undefined ? yearId : undefined;
  const existing = await timetableRepository.findTemplate(schoolId, undefined, templateYearArg);
  const existingSlots = existing?.slots || [];
  const existingById = new Map(existingSlots.map((s) => [s.id, s]));

  for (const s of slots) {
    if (s.id && !existingById.has(s.id)) {
      throw new ValidationError('Unknown template slot in request');
    }
  }

  // Slots that are removed, or turned from a period into a break/lunch, must not be in use in this year
  const keepIds = new Set(slots.filter((s) => s.id).map((s) => s.id));
  const risky = existingSlots.filter((old) => {
    if (!keepIds.has(old.id)) return true;
    const next = slots.find((s) => s.id === old.id);
    return old.slotType === 'PERIOD' && next.slotType !== 'PERIOD';
  });
  if (risky.length > 0) {
    const usage = await timetableRepository.countPeriodsBySlot(
      schoolId,
      risky.map((s) => s.id),
      undefined,
      templateYearArg
    );
    const inUse = risky.filter((s) => usage[s.id] > 0);
    if (inUse.length > 0) {
      const list = inUse.map((s) => `${s.label} (${usage[s.id]} assigned)`).join(', ');
      throw new ConflictError(
        `Cannot remove or convert: ${list}. Clear these periods from the section timetables first.`
      );
    }
  }

  const actorUserId = actor?.id || actor?.userId || null;
  const saved = await timetableRepository.runTransaction(async (tx) => {
    const row = await timetableRepository.saveTemplate(
      schoolId,
      { name: payload.name, slots, academicYearId: templateYearArg },
      tx
    );
    if (writeScope.academicYear && timetableRepository.syncTimetableSetupInTx) {
      await timetableRepository.syncTimetableSetupInTx(schoolId, writeScope.academicYear, actorUserId, tx);
    }
    return row;
  });

  createAuditLog({
    schoolId,
    entityType: 'TimetableTemplate',
    entityId: saved.id,
    actionPerformed: 'SAVE_TIMETABLE_TEMPLATE',
    userName: actor?.name || actor?.email || 'Administrator',
    userRole: actor?.role || actor?.systemRole || null,
    modifiedFields: { academicYearId: yearId || null, slotCount: slots.length }
  }).catch(() => { });

  return formatTemplate(saved, { includeYearMeta });
}