import * as substitutionRepository from './substitution.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { isStaffExitedForYear } from '../academic-years/year-setup.helper.js';
import { getSubstitutionMaxPeriodsPerDay } from '../settings/settings.service.js';
import { areTimeIntervalsOverlapping } from '../timetables/timetable.schemas.js';
import { resolveTeacherProfile } from '../timetables/timetable.service.js';
import { DEFAULT_SCHOOL_TIMEZONE, getTodayInTimezone } from '../leaves/leave.service.js';
import {
  notifyUsers,
  teacherUserIdForStaffProfile
} from '../notifications/notifications.helpers.js';
import { buildPaginationMetadata } from '../../utils/pagination.js';
import {
  MAX_SUBSTITUTION_RANGE_DAYS,
  addDaysIso,
  countCalendarDaysInclusive,
  expandIsoDateRange,
  getDayOfWeekIso,
  getWeekBoundsMonToSat,
  isValidIsoDate
} from '../../utils/date-range.js';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TenantAccessError
} from '../../utils/app-error.js';

export { MAX_SUBSTITUTION_RANGE_DAYS };
export {
  getPublishedOverlayForDate,
  applyOverlayToPeriods,
  buildSubstitutionOverlayPayload
} from './substitution-overlay.service.js';

export const SUBSTITUTION_ERROR_CODES = Object.freeze({
  DATE_NOT_ASSIGNABLE: 'DATE_NOT_ASSIGNABLE',
  NOT_IN_SCHOOL: 'NOT_IN_SCHOOL',
  NOT_TEACHING: 'NOT_TEACHING',
  INACTIVE: 'INACTIVE',
  IS_ABSENT_TEACHER: 'IS_ABSENT_TEACHER',
  ON_APPROVED_LEAVE: 'ON_APPROVED_LEAVE',
  REGULAR_CLASS_CONFLICT: 'REGULAR_CLASS_CONFLICT',
  SUBSTITUTION_CONFLICT: 'SUBSTITUTION_CONFLICT',
  WORKLOAD_EXCEEDED: 'WORKLOAD_EXCEEDED',
  NOT_FOUND: 'NOT_FOUND',
  ROW_NOT_EDITABLE: 'ROW_NOT_EDITABLE',
  LEAVE_NOT_APPROVED: 'LEAVE_NOT_APPROVED',
  SUBSTITUTE_ALREADY_BOOKED: 'SUBSTITUTE_ALREADY_BOOKED',
  DATE_IN_PAST: 'DATE_IN_PAST',
  NO_SUBSTITUTE_ASSIGNED: 'NO_SUBSTITUTE_ASSIGNED'
});

/**
 * Normalizes aggregate row counts into { total, pending, assigned, published, cancelled }.
 */
export function buildEmptyCounts() {
  return {
    total: 0,
    pending: 0,
    assigned: 0,
    published: 0,
    cancelled: 0
  };
}

/**
 * Builds a status-count summary object from a list of { status, _count } groupBy buckets or assignment rows.
 */
export function summarizeCountsFromRows(rows = []) {
  const counts = buildEmptyCounts();
  for (const row of rows) {
    const qty = typeof row?._count?._all === 'number' ? row._count._all : 1;
    const status = String(row?.status || '').toUpperCase();
    counts.total += qty;
    if (status === 'PENDING') counts.pending += qty;
    else if (status === 'ASSIGNED') counts.assigned += qty;
    else if (status === 'PUBLISHED') counts.published += qty;
    else if (status === 'CANCELLED') counts.cancelled += qty;
  }
  return counts;
}

/**
 * Derives high-level substitution workflow status strictly from DB row counts.
 * Rows with status CANCELLED are ignored in workflow progression unless all rows are non-active.
 *
 * Returns: 'NOT_GENERATED' | 'PENDING' | 'PARTIALLY_ASSIGNED' | 'ASSIGNED' | 'PUBLISHED'
 */
export function deriveSubstitutionStatus(counts) {
  if (!counts || counts.total === 0) {
    return 'NOT_GENERATED';
  }
  const active = counts.pending + counts.assigned + counts.published;
  if (active === 0) {
    return 'NOT_GENERATED';
  }
  if (counts.published === active) {
    return 'PUBLISHED';
  }
  if (counts.pending === active) {
    return 'PENDING';
  }
  if (counts.pending === 0) {
    return 'ASSIGNED';
  }
  return 'PARTIALLY_ASSIGNED';
}

/**
 * Checks whether an ISO date falls within any holiday interval [h.date, h.endDate || h.date].
 */
export function isHolidayDate(dateStr, holidays = []) {
  for (const h of holidays) {
    const hStart = h?.date;
    const hEnd = h?.endDate || h?.date;
    if (hStart && hEnd && dateStr >= hStart && dateStr <= hEnd) {
      return true;
    }
  }
  return false;
}

/**
 * Groups an array of TimetablePeriod records by numeric dayOfWeek (1..6).
 */
export function groupPeriodsByDay(periods = []) {
  const byDay = new Map();
  for (const period of periods) {
    const day = Number(period.dayOfWeek);
    if (!byDay.has(day)) {
      byDay.set(day, []);
    }
    byDay.get(day).push(period);
  }
  return byDay;
}

async function resolveDateYearMap(schoolId, dates = [], tx = undefined) {
  const uniqueDates = [...new Set((dates || []).filter(isValidIsoDate))];
  const map = new Map();
  if (typeof substitutionRepository.resolveDateYearInfo !== 'function') {
    for (const d of uniqueDates) {
      map.set(d, { academicYear: null, outOfRange: false, isPublished: true, setupStatus: 'PUBLISHED', legacyNoYears: true });
    }
    return map;
  }
  await Promise.all(
    uniqueDates.map(async (d) => {
      const info = await substitutionRepository.resolveDateYearInfo(schoolId, d, tx);
      map.set(d, info || { academicYear: null, outOfRange: false, isPublished: true, setupStatus: 'PUBLISHED', legacyNoYears: true });
    })
  );
  return map;
}

export function isDateWithinWindow(dateStr, window) {
  if (!window) return true;
  if (!dateStr) return false;
  if (window.startDate && dateStr < window.startDate) return false;
  if (window.endDate && dateStr > window.endDate) return false;
  return true;
}

export function intersectRangeWithWindow(startDate, endDate, window) {
  if (!startDate || !endDate) {
    return { startDate, endDate, empty: true };
  }
  if (!window) {
    return { startDate, endDate, empty: endDate < startDate };
  }
  const effStart = window.startDate && window.startDate > startDate ? window.startDate : startDate;
  const effEnd = window.endDate && window.endDate < endDate ? window.endDate : endDate;
  return {
    startDate: effStart,
    endDate: effEnd,
    empty: Boolean(effStart > effEnd)
  };
}

async function getSelectedYearScope(schoolId, yearOptions = {}, tx = undefined) {
  if (typeof substitutionRepository.resolveSubstitutionYearScope !== 'function') {
    return { year: null, window: null, includeYearContext: false, legacyNoYears: true };
  }
  return (
    (await substitutionRepository.resolveSubstitutionYearScope(schoolId, yearOptions, tx)) || {
      year: null,
      window: null,
      includeYearContext: false,
      legacyNoYears: true
    }
  );
}

function assertSelectedYearWritable(yearScope) {
  if (!yearScope?.year || yearScope.legacyNoYears) return;
  if (!yearScope.year.isCurrent) {
    throw new AppError(
      `Academic year ${yearScope.year.label} is ${yearScope.year.status === 'CLOSED' ? 'closed' : 'not currently active'}; substitutions cannot be modified`,
      409,
      SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE
    );
  }
}

const EVAL_RANGE_CAP_DAYS = 370;

function clampDateRange(dateFrom, dateTo, window) {
  if (!window) return { dateFrom, dateTo, empty: false };
  const effectiveFrom = dateFrom && dateFrom > window.startDate ? dateFrom : window.startDate;
  const effectiveTo = dateTo && dateTo < window.endDate ? dateTo : window.endDate;
  return {
    dateFrom: effectiveFrom,
    dateTo: effectiveTo,
    empty: Boolean(effectiveFrom && effectiveTo && effectiveFrom > effectiveTo)
  };
}

function isYearWriteBlockedError(yearInfo) {
  if (!yearInfo || yearInfo.legacyNoYears) return null;
  if (yearInfo.outOfRange) {
    return 'This date falls outside any configured academic year';
  }
  if (yearInfo.academicYear?.status === 'CLOSED') {
    return `Academic year ${yearInfo.academicYear.label} is closed; substitutions are read-only`;
  }
  if (!yearInfo.academicYear?.isCurrent) {
    return `Academic year ${yearInfo.academicYear?.label || ''} is not currently active; substitutions can only be assigned once it becomes current`;
  }
  if (!yearInfo.isPublished) {
    return `Timetable for ${yearInfo.academicYear?.label || 'this year'} is not published yet`;
  }
  return null;
}

/**
 * Evaluates each date in an expanded date list against academic-year boundaries, Sundays,
 * holidays, and teacher periods. Supports both flat legacy period arrays and year-mapped period maps.
 */
export function evaluateScheduleDates(allDates, periods = [], holidays = [], options = {}) {
  const dateYearMap = options?.dateYearMap || null;
  const periodsByYearMap = options?.periodsByYearMap || null;
  const periodsByDay = groupPeriodsByDay(periods);
  const periodsByDayAndYear = new Map();
  if (periodsByYearMap instanceof Map) {
    for (const [yId, yPeriods] of periodsByYearMap.entries()) {
      periodsByDayAndYear.set(yId, groupPeriodsByDay(yPeriods));
    }
  }

  const skippedDates = [];
  const plannedSlots = [];
  let workingDays = 0;

  for (const date of allDates) {
    const dayOfWeek = getDayOfWeekIso(date);
    if (dayOfWeek === 0) {
      skippedDates.push({ date, reason: 'SUNDAY' });
      continue;
    }
    if (isHolidayDate(date, holidays)) {
      skippedDates.push({ date, reason: 'HOLIDAY' });
      continue;
    }

    let dayPeriods;
    if (dateYearMap) {
      const yInfo = dateYearMap.get(date);
      if (yInfo?.outOfRange) {
        skippedDates.push({ date, reason: 'OUTSIDE_ACADEMIC_YEAR' });
        continue;
      }
      if (yInfo && !yInfo.legacyNoYears && yInfo.academicYear?.id) {
        if (!yInfo.isPublished) {
          skippedDates.push({
            date,
            reason: 'TIMETABLE_NOT_PUBLISHED',
            academicYearId: yInfo.academicYear.id,
            academicYearLabel: yInfo.academicYear.label
          });
          continue;
        }
        const yByDay = periodsByDayAndYear.get(yInfo.academicYear.id) || groupPeriodsByDay(
          (periods || []).filter((p) => !p.academicYearId || p.academicYearId === yInfo.academicYear.id)
        );
        dayPeriods = yByDay.get(dayOfWeek) || [];
      } else {
        dayPeriods = periodsByDay.get(dayOfWeek) || [];
      }
    } else {
      dayPeriods = periodsByDay.get(dayOfWeek) || [];
    }

    if (dayPeriods.length === 0) {
      skippedDates.push({ date, reason: 'NO_PERIODS' });
      continue;
    }

    workingDays += 1;
    for (const period of dayPeriods) {
      plannedSlots.push({ date, period });
    }
  }

  return { skippedDates, workingDays, plannedSlots };
}

/**
 * Lists Approved leaves for teaching staff with derived DB substitution status and counts.
 */
export async function listAbsences(schoolId, query = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list teacher absences');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const statusFilter = query.status && String(query.status).toUpperCase() !== 'ALL'
    ? String(query.status).toUpperCase()
    : null;
  const search = typeof query.search === 'string' && query.search.trim()
    ? query.search.trim().toLowerCase()
    : null;

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);

  const ranged = clampDateRange(query.dateFrom, query.dateTo, yearScope.window);
  if (ranged.empty) {
    return {
      absences: [],
      pagination: buildPaginationMetadata(0, page, limit),
      ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
    };
  }

  // 1. Query Approved leaves for this tenant
  const approvedLeaves = await substitutionRepository.findApprovedLeaves(schoolId, {
    dateFrom: ranged.dateFrom,
    dateTo: ranged.dateTo
  });

  if (approvedLeaves.length === 0) {
    return {
      absences: [],
      pagination: buildPaginationMetadata(0, page, limit),
      ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
    };
  }

  // 2. Batch-resolve teaching StaffProfiles (filters out students and non-teaching staff in one query)
  const applicantIds = [...new Set(approvedLeaves.map((l) => l.applicantId).filter(Boolean))];
  const teachers = await substitutionRepository.findTeachingStaffByIds(schoolId, applicantIds);
  const teacherMap = new Map(teachers.map((t) => [t.id, t]));

  const teacherLeaves = approvedLeaves.filter((leave) => {
    const teacher = teacherMap.get(leave.applicantId);
    if (!teacher) return false;
    if (!search) return true;
    const nameMatch = String(teacher.name || '').toLowerCase().includes(search);
    const empMatch = String(teacher.employeeId || '').toLowerCase().includes(search);
    return nameMatch || empMatch;
  });

  if (teacherLeaves.length === 0) {
    return {
      absences: [],
      pagination: buildPaginationMetadata(0, page, limit),
      ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
    };
  }

  const matchedLeaveIds = teacherLeaves.map((l) => l.id);
  const matchedTeacherIds = [...new Set(teacherLeaves.map((l) => l.applicantId))];

  // Determine overall valid date envelope and distinct dates strictly within selected year window
  let minStart = null;
  let maxEnd = null;
  const allLeafDates = [];
  const leafWindowDatesMap = new Map();
  const maxEvalDays = yearScope.window ? EVAL_RANGE_CAP_DAYS : MAX_SUBSTITUTION_RANGE_DAYS;
  for (const leave of teacherLeaves) {
    if (isValidIsoDate(leave.startDate) && isValidIsoDate(leave.endDate) && leave.startDate <= leave.endDate) {
      const eff = intersectRangeWithWindow(leave.startDate, leave.endDate, yearScope.window);
      if (!eff.empty) {
        if (!minStart || eff.startDate < minStart) minStart = eff.startDate;
        if (!maxEnd || eff.endDate > maxEnd) maxEnd = eff.endDate;
        const cnt = countCalendarDaysInclusive(eff.startDate, eff.endDate);
        if (cnt <= maxEvalDays) {
          const expanded = expandIsoDateRange(eff.startDate, eff.endDate, maxEvalDays);
          leafWindowDatesMap.set(leave.id, expanded);
          allLeafDates.push(...expanded);
        }
      }
    }
  }

  const dateYearMap = await resolveDateYearMap(schoolId, allLeafDates);
  const yearIdsNeeded = [...new Set(
    [...dateYearMap.values()].map((y) => y.academicYear?.id).filter(Boolean)
  )];

  // 3. Batch aggregate substitution counts (scoped to selected year window), teacher timetable periods, and holidays
  const [groupByRows, allPeriods, allHolidays] = await Promise.all([
    substitutionRepository.aggregateCountsByLeaveIds(
      schoolId,
      matchedLeaveIds,
      undefined,
      yearScope.window ? { dateFrom: yearScope.window.startDate, dateTo: yearScope.window.endDate } : {}
    ),
    substitutionRepository.findTeacherTimetablePeriods(
      schoolId,
      matchedTeacherIds,
      undefined,
      yearIdsNeeded.length > 0 ? { academicYearWhere: { academicYearId: { in: yearIdsNeeded }, needsReview: false } } : {}
    ),
    minStart && maxEnd && minStart <= maxEnd
      ? substitutionRepository.findHolidaysInRange(schoolId, minStart, maxEnd)
      : Promise.resolve([])
  ]);

  const countsByLeaveId = new Map();
  for (const bucket of groupByRows) {
    if (!countsByLeaveId.has(bucket.leaveApplicationId)) {
      countsByLeaveId.set(bucket.leaveApplicationId, []);
    }
    countsByLeaveId.get(bucket.leaveApplicationId).push(bucket);
  }

  const periodsByTeacherId = new Map();
  for (const period of allPeriods) {
    if (!periodsByTeacherId.has(period.teacherId)) {
      periodsByTeacherId.set(period.teacherId, []);
    }
    periodsByTeacherId.get(period.teacherId).push(period);
  }

  // 4. Assemble items and apply optional substitutionStatus filter
  const items = [];
  for (const leave of teacherLeaves) {
    const teacher = teacherMap.get(leave.applicantId);
    const counts = summarizeCountsFromRows(countsByLeaveId.get(leave.id) || []);
    const substitutionStatus = deriveSubstitutionStatus(counts);

    if (statusFilter && substitutionStatus !== statusFilter) {
      continue;
    }

    const validRange = isValidIsoDate(leave.startDate) && isValidIsoDate(leave.endDate) && leave.startDate <= leave.endDate;
    const leaveDays = validRange ? countCalendarDaysInclusive(leave.startDate, leave.endDate) : null;

    let workingDays = null;
    let yearBreakdown = null;
    const dates = leafWindowDatesMap.get(leave.id) || null;
    if (dates) {
      const teacherPeriods = periodsByTeacherId.get(teacher.id) || [];
      const evalRes = evaluateScheduleDates(dates, teacherPeriods, allHolidays, { dateYearMap });
      workingDays = evalRes.workingDays;

      const byYr = new Map();
      let hasSpecial = false;
      for (const d of dates) {
        const yInfo = dateYearMap.get(d);
        if (!yInfo || yInfo.legacyNoYears) continue;
        if (yInfo.outOfRange || !yInfo.academicYear?.isCurrent || !yInfo.isPublished) {
          hasSpecial = true;
        }
        const key = yInfo.academicYear?.id || 'GAP';
        if (!byYr.has(key)) {
          byYr.set(key, {
            academicYearId: yInfo.academicYear?.id || null,
            label: yInfo.academicYear?.label || 'Outside Academic Year',
            status: yInfo.academicYear?.status || 'OUT_OF_RANGE',
            isCurrent: Boolean(yInfo.academicYear?.isCurrent),
            timetablePublished: Boolean(yInfo.isPublished),
            dateCount: 0
          });
        }
        byYr.get(key).dateCount += 1;
      }
      if (byYr.size > 1 || hasSpecial || yearScope.includeYearContext) {
        yearBreakdown = Array.from(byYr.values());
      }
    }

    items.push({
      leaveId: leave.id,
      teacherId: teacher.id,
      teacherName: teacher.name,
      employeeId: teacher.employeeId || null,
      leaveType: leave.leaveType,
      startDate: leave.startDate,
      endDate: leave.endDate,
      leaveDays: dates ? dates.length : leaveDays,
      workingDays,
      leaveStatus: leave.status,
      substitutionStatus,
      counts,
      ...(yearBreakdown ? { yearBreakdown } : {})
    });
  }

  const total = items.length;
  const startIdx = (page - 1) * limit;
  const paged = items.slice(startIdx, startIdx + limit);

  return {
    absences: paged,
    pagination: buildPaginationMetadata(total, page, limit),
    ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
  };
}

/**
 * Loads full details and existing substitution rows (grouped by date) for one Approved teaching leave.
 * Does NOT auto-generate slots on read.
 */
/**
 * Day-by-day flow: a leave date can only be worked on when it is the school's "today"
 * or the very next day (i.e. the admin handles leave day D on day D-1 or on day D).
 */
export function computeAssignableWindow(today) {
  return { from: today, to: addDaysIso(today, 1) };
}

export function isDateAssignable(date, today) {
  const { from, to } = computeAssignableWindow(today);
  return date >= from && date <= to;
}

export async function getAbsenceDetail(schoolId, leaveId, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to fetch absence detail');
  }

  const leave = await substitutionRepository.findLeaveById(schoolId, leaveId);
  if (!leave || leave.status !== 'Approved') {
    throw new NotFoundError('Approved teaching staff leave');
  }

  const teacher = await substitutionRepository.findTeachingStaffById(schoolId, leave.applicantId);
  if (!teacher) {
    throw new NotFoundError('Approved teaching staff leave');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  const eff = intersectRangeWithWindow(leave.startDate, leave.endDate, yearScope.window);
  const today = await getSchoolToday(schoolId);

  if (eff.empty) {
    return {
      generated: false,
      substitutionStatus: 'NOT_GENERATED',
      counts: buildEmptyCounts(),
      leave: {
        leaveId: leave.id,
        leaveType: leave.leaveType,
        startDate: leave.startDate,
        endDate: leave.endDate,
        leaveDays: countCalendarDaysInclusive(leave.startDate, leave.endDate),
        workingDays: 0,
        reason: leave.reason || null,
        status: leave.status
      },
      teacher: {
        teacherId: teacher.id,
        teacherName: teacher.name,
        employeeId: teacher.employeeId || null,
        designation: teacher.designation || null,
        department: teacher.customData?.department || null
      },
      skippedDates: [],
      today,
      leaveDates: [],
      days: [],
      reason: 'DATE_OUTSIDE_SELECTED_YEAR',
      window: yearScope.window,
      ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
    };
  }

  const allDates = expandIsoDateRange(
    eff.startDate,
    eff.endDate,
    yearScope.window ? EVAL_RANGE_CAP_DAYS : MAX_SUBSTITUTION_RANGE_DAYS
  );
  const dateYearMap = await resolveDateYearMap(schoolId, allDates);
  const yearIdsNeeded = [...new Set(
    [...dateYearMap.values()].map((y) => y.academicYear?.id).filter(Boolean)
  )];

  const [allAssignments, periods, holidays] = await Promise.all([
    substitutionRepository.findAssignmentsByLeaveId(schoolId, leave.id),
    substitutionRepository.findTeacherTimetablePeriods(
      schoolId,
      teacher.id,
      undefined,
      yearIdsNeeded.length > 0 ? { academicYearWhere: { academicYearId: { in: yearIdsNeeded }, needsReview: false } } : {}
    ),
    substitutionRepository.findHolidaysInRange(schoolId, eff.startDate, eff.endDate)
  ]);

  const assignments = yearScope.window
    ? allAssignments.filter((row) => isDateWithinWindow(row.date, yearScope.window))
    : allAssignments;

  const { skippedDates, workingDays, plannedSlots } = evaluateScheduleDates(allDates, periods, holidays, { dateYearMap });
  const counts = summarizeCountsFromRows(assignments);
  const substitutionStatus = deriveSubstitutionStatus(counts);
  const warningMap = await attachSubstituteOnLeaveWarnings(schoolId, assignments);

  const includeYearExtras = Boolean(
    yearOptions?.requestedYearHeader ||
    yearOptions?.yearScopingEnabled ||
    yearIdsNeeded.length > 1 ||
    [...dateYearMap.values()].some((y) => !y.legacyNoYears && (y.outOfRange || !y.academicYear?.isCurrent || !y.isPublished))
  );

  const selectedYearReadOnly = Boolean(yearScope.year && !yearScope.year.isCurrent);

  // One entry per working leave date (days with periods), with per-day state.
  const plannedByDate = new Map();
  for (const { date } of plannedSlots) {
    plannedByDate.set(date, (plannedByDate.get(date) || 0) + 1);
  }
  const rowsByDate = new Map();
  for (const row of assignments) {
    if (!rowsByDate.has(row.date)) rowsByDate.set(row.date, []);
    rowsByDate.get(row.date).push(row);
  }
  const leaveDates = [...plannedByDate.keys()].sort().map((date) => {
    const dayRows = rowsByDate.get(date) || [];
    const dayCounts = summarizeCountsFromRows(dayRows);
    const yInfo = dateYearMap.get(date);
    const blockedMsg = selectedYearReadOnly
      ? `Academic year ${yearScope.year.label} is ${yearScope.year.status === 'CLOSED' ? 'closed' : 'not currently active'}; substitutions are read-only`
      : isYearWriteBlockedError(yInfo);
    const assignable = blockedMsg ? false : isDateAssignable(date, today);

    const baseEntry = {
      date,
      periodCount: plannedByDate.get(date),
      generated: dayRows.length > 0,
      counts: dayCounts,
      status: deriveSubstitutionStatus(dayCounts),
      assignable,
      isPast: date < today,
      opensOn: date > computeAssignableWindow(today).to ? addDaysIso(date, -1) : null
    };

    if (includeYearExtras && yInfo && !yInfo.legacyNoYears) {
      baseEntry.academicYearId = yInfo.academicYear?.id || null;
      baseEntry.academicYearLabel = yInfo.academicYear?.label || null;
      baseEntry.yearStatus = yInfo.academicYear?.status || null;
      baseEntry.isCurrentYear = Boolean(yInfo.academicYear?.isCurrent);
      baseEntry.timetablePublished = Boolean(yInfo.isPublished);
      if (blockedMsg) {
        baseEntry.nonAssignableReason = blockedMsg;
      }
    }

    return baseEntry;
  });

  const daysMap = new Map();
  for (const row of assignments) {
    if (!daysMap.has(row.date)) {
      daysMap.set(row.date, {
        date: row.date,
        dayOfWeek: getDayOfWeekIso(row.date),
        periods: []
      });
    }
    daysMap.get(row.date).periods.push({
      id: row.id,
      timetablePeriodId: row.timetablePeriodId || null,
      classId: row.classId,
      className: row.class?.name || null,
      sectionId: row.sectionId || null,
      sectionName: row.section?.name || null,
      subjectId: row.subjectId || null,
      subjectName: row.subject?.name || null,
      subjectCode: row.subject?.code || null,
      periodNumber: row.periodNumber,
      startTime: row.startTime,
      endTime: row.endTime,
      status: row.status,
      assignmentType: row.assignmentType || null,
      substituteTeacherId: row.substituteTeacherId || null,
      substituteTeacherName: row.substituteTeacher?.name || null,
      warnings: warningMap.get(row.id) || []
    });
  }

  return {
    generated: assignments.length > 0,
    substitutionStatus,
    counts,
    leave: {
      leaveId: leave.id,
      leaveType: leave.leaveType,
      startDate: leave.startDate,
      endDate: leave.endDate,
      leaveDays: allDates.length,
      workingDays,
      reason: leave.reason || null,
      status: leave.status
    },
    teacher: {
      teacherId: teacher.id,
      teacherName: teacher.name,
      employeeId: teacher.employeeId || null,
      designation: teacher.designation || null,
      department: teacher.customData?.department || null
    },
    skippedDates,
    today,
    leaveDates,
    days: Array.from(daysMap.values()).sort((a, b) => a.date.localeCompare(b.date))
  };
}

/**
 * Idempotently generates PENDING SubstitutionAssignment rows for every working (date, period)
 * of an Approved teaching staff leave without touching existing ASSIGNED / PUBLISHED / CANCELLED rows.
 */
export async function generateSubstitutions(schoolId, leaveId, actor = {}, options = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to generate substitution slots');
  }

  const yearScope = await getSelectedYearScope(schoolId, options?.yearOptions || {});
  assertSelectedYearWritable(yearScope);

  const leave = await substitutionRepository.findLeaveById(schoolId, leaveId);
  if (!leave) {
    throw new NotFoundError('Leave application');
  }
  if (leave.status !== 'Approved') {
    throw new ConflictError(
      `Substitutions can only be generated for Approved leave requests (current status: ${leave.status})`
    );
  }

  const teacher = await substitutionRepository.findTeachingStaffById(schoolId, leave.applicantId);
  if (!teacher) {
    throw new ConflictError('Substitutions can only be generated for teaching staff leaves');
  }

  const leaveDates = expandIsoDateRange(leave.startDate, leave.endDate, MAX_SUBSTITUTION_RANGE_DAYS);

  // Day-by-day flow: slots are generated for ONE leave date, and only for today or tomorrow.
  const today = await getSchoolToday(schoolId);
  let targetDate = options?.date || null;
  if (!targetDate) {
    targetDate = leaveDates.find((d) => isDateAssignable(d, today)) || null;
  }
  if (!targetDate || !leaveDates.includes(targetDate)) {
    throw new AppError(
      'Choose a date that falls within this leave.',
      409,
      SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE
    );
  }
  if (!isDateAssignable(targetDate, today)) {
    throw new AppError(
      targetDate < today
        ? 'This date has already passed, so substitutes can no longer be assigned for it.'
        : `Substitutes for ${targetDate} can be assigned from ${addDaysIso(targetDate, -1)} (the day before) or on the day itself.`,
      409,
      SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE
    );
  }
  const allDates = [targetDate];
  const dateYearMap = await resolveDateYearMap(schoolId, allDates);
  const targetYearInfo = dateYearMap.get(targetDate);
  const writeBlock = isYearWriteBlockedError(targetYearInfo);
  if (writeBlock) {
    throw new AppError(writeBlock, 409, SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE);
  }
  if (typeof substitutionRepository.assertSubstitutionDateWritable === 'function') {
    await substitutionRepository.assertSubstitutionDateWritable(schoolId, targetDate);
  }

  const targetYearId = targetYearInfo?.academicYear?.id || null;
  const [periods, holidays] = await Promise.all([
    substitutionRepository.findTeacherTimetablePeriods(
      schoolId,
      teacher.id,
      undefined,
      targetYearId ? { academicYearId: targetYearId } : {}
    ),
    substitutionRepository.findHolidaysInRange(schoolId, targetDate, targetDate)
  ]);

  const { skippedDates, plannedSlots } = evaluateScheduleDates(allDates, periods, holidays, { dateYearMap });

  const candidateRows = plannedSlots.map(({ date, period }) => ({
    schoolId,
    leaveApplicationId: leave.id,
    timetablePeriodId: period.id,
    date,
    absentTeacherId: teacher.id,
    substituteTeacherId: null,
    classId: period.classId,
    sectionId: period.sectionId || null,
    subjectId: period.subjectId || null,
    periodNumber: period.periodNumber,
    startTime: period.startTime,
    endTime: period.endTime,
    status: 'PENDING'
  }));

  const { created, totalRows } = await substitutionRepository.runTransaction(async (tx) => {
    const insertResult = await substitutionRepository.createSubstitutionSlotsIdempotent(candidateRows, tx);
    const persistedTotal = await substitutionRepository.countAssignmentsByLeaveId(schoolId, leave.id, tx);
    return {
      created: Number(insertResult?.count) || 0,
      totalRows: persistedTotal
    };
  });

  const alreadyExisted = Math.max(0, candidateRows.length - created);

  createAuditLog({
    schoolId,
    entityType: 'SubstitutionAssignment',
    entityId: leave.id,
    actionPerformed: 'GENERATE_SUBSTITUTION_ROWS',
    userName: actor?.name || actor?.email || 'Admin',
    userRole: actor?.systemRole || actor?.role || 'ADMIN',
    modifiedFields: {
      leaveId: leave.id,
      absentTeacherId: teacher.id,
      created,
      alreadyExisted,
      totalRows,
      skippedDatesCount: skippedDates.length
    }
  });

  return {
    leaveId: leave.id,
    date: targetDate,
    created,
    alreadyExisted,
    skippedDates,
    totalRows
  };
}

// ============================================================
// PHASE 3: AVAILABILITY ENGINE, RANKING, SUGGEST, ASSIGN & UPDATE
// ============================================================

const idList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);

/**
 * Extracts teacher assigned subject UUIDs from StaffProfile.customData (matching utils/teacher-scope.js).
 */
export function extractAssignedSubjectIds(staffProfile) {
  const custom = staffProfile?.customData && typeof staffProfile.customData === 'object'
    ? staffProfile.customData
    : {};
  const assignments = custom.assignments && typeof custom.assignments === 'object'
    ? custom.assignments
    : {};
  return [...new Set([...idList(assignments.assignedSubjectIds), ...idList(custom.assignedSubjectIds)])];
}

/**
 * Extracts class/section UUIDs assigned to a teacher in Staff Directory -> Assign Class
 * (Subject Teacher Assignments + Class Teacher Assignments).
 */
export function extractAssignedClassUnitIds(staffProfile) {
  const custom = staffProfile?.customData && typeof staffProfile.customData === 'object'
    ? staffProfile.customData
    : {};
  const assignments = custom.assignments && typeof custom.assignments === 'object'
    ? custom.assignments
    : {};

  const subjectClassIds = [
    ...new Set([...idList(assignments.subjectClassIds), ...idList(custom.subjectClassIds)])
  ];

  const sectionLinkIds = Array.isArray(staffProfile?.sectionClassTeacherLinks)
    ? staffProfile.sectionClassTeacherLinks
      .flatMap((link) => [link?.sectionId, link?.section?.id])
      .filter((id) => typeof id === 'string' && id)
    : [];
  const headedClassIds = Array.isArray(staffProfile?.headedClasses)
    ? staffProfile.headedClasses.map((c) => c?.id).filter((id) => typeof id === 'string' && id)
    : [];
  const fallbackAssignedIds = [
    ...idList(assignments.assignedSectionIds),
    ...(typeof assignments.assignedClassId === 'string' && assignments.assignedClassId
      ? [assignments.assignedClassId]
      : [])
  ];

  const classTeacherUnitIds = [
    ...new Set([...sectionLinkIds, ...headedClassIds, ...fallbackAssignedIds])
  ];

  return { subjectClassIds, classTeacherUnitIds };
}

function slotMatchesAssignedUnitIds(slot, unitIds) {
  if (!slot?.classId || !Array.isArray(unitIds) || unitIds.length === 0) {
    return false;
  }
  const set = new Set(unitIds);
  if (slot.sectionId) {
    return set.has(slot.sectionId) || set.has(slot.classId);
  }
  return set.has(slot.classId);
}

/**
 * Checks whether a slot conflicts with another period/assignment by periodNumber OR start/end time overlap.
 */
export function doSlotPeriodsOverlap(slot, other) {
  if (
    slot?.periodNumber !== undefined &&
    slot?.periodNumber !== null &&
    other?.periodNumber !== undefined &&
    other?.periodNumber !== null &&
    Number(slot.periodNumber) === Number(other.periodNumber)
  ) {
    return true;
  }
  if (slot?.startTime && slot?.endTime && other?.startTime && other?.endTime) {
    return areTimeIntervalsOverlapping(slot.startTime, slot.endTime, other.startTime, other.endTime);
  }
  return false;
}

function isDbUniqueViolation(err) {
  if (err?.code === 'P2002') return true;
  if (err?.code === '23505') return true;
  if (err?.meta?.code === '23505') return true;
  return false;
}

function formatSubstitutionRowDto(row) {
  return {
    id: row.id,
    schoolId: row.schoolId,
    leaveApplicationId: row.leaveApplicationId,
    timetablePeriodId: row.timetablePeriodId || null,
    date: row.date,
    absentTeacherId: row.absentTeacherId,
    substituteTeacherId: row.substituteTeacherId || null,
    substituteTeacherName: row.substituteTeacher?.name || null,
    substituteEmployeeId: row.substituteTeacher?.employeeId || null,
    classId: row.classId,
    className: row.class?.name || null,
    sectionId: row.sectionId || null,
    sectionName: row.section?.name || null,
    subjectId: row.subjectId || null,
    subjectName: row.subject?.name || null,
    subjectCode: row.subject?.code || null,
    periodNumber: row.periodNumber,
    startTime: row.startTime,
    endTime: row.endTime,
    status: row.status,
    assignmentType: row.assignmentType || null,
    assignedBy: row.assignedBy || null,
    assignedAt: row.assignedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/**
 * Loads batched availability data for a set of dates (and optional candidateIds) to avoid per-slot queries.
 */
async function buildEvaluationContext(
  schoolId,
  { dates, staffType = null, candidateIds = null, tx = undefined }
) {
  const validDates = [...new Set((dates || []).filter(isValidIsoDate))].sort();
  let minDate = validDates[0];
  let maxDate = validDates[validDates.length - 1];
  let minWeekStart = minDate;
  let maxWeekEnd = maxDate;

  for (const d of validDates) {
    const { weekStart, weekEnd } = getWeekBoundsMonToSat(d);
    if (!minWeekStart || weekStart < minWeekStart) minWeekStart = weekStart;
    if (!maxWeekEnd || weekEnd > maxWeekEnd) maxWeekEnd = weekEnd;
  }

  const dateYearMap = await resolveDateYearMap(schoolId, validDates, tx);
  const yearIds = [...new Set([...dateYearMap.values()].map((y) => y.academicYear?.id).filter(Boolean))];

  const [candidates, periods, activeSubstitutions, approvedLeaves, maxPeriodsPerDay, rosterRows] = await Promise.all([
    substitutionRepository.findStaffCandidates(schoolId, { staffType, candidateIds }, tx),
    substitutionRepository.findSchoolTimetablePeriods(
      schoolId,
      {
        teacherIds: candidateIds || null,
        ...(yearIds.length > 0 ? { academicYearIds: yearIds } : {})
      },
      tx
    ),
    minWeekStart && maxWeekEnd
      ? substitutionRepository.findActiveSubstitutionsInDateRange(
        schoolId,
        minWeekStart,
        maxWeekEnd,
        { teacherIds: candidateIds || null },
        tx
      )
      : Promise.resolve([]),
    minDate && maxDate
      ? substitutionRepository.findApprovedLeavesOverlappingRange(
        schoolId,
        minDate,
        maxDate,
        { applicantIds: candidateIds || null },
        tx
      )
      : Promise.resolve([]),
    getSubstitutionMaxPeriodsPerDay(schoolId),
    typeof substitutionRepository.findStaffRosterStatusesForYears === 'function' && yearIds.length > 0
      ? substitutionRepository.findStaffRosterStatusesForYears(schoolId, yearIds, tx)
      : Promise.resolve([])
  ]);

  const candidateMap = new Map(candidates.map((c) => [c.id, c]));
  const periodsByTeacherId = new Map();
  const periodsByYearAndTeacher = new Map();
  for (const p of periods) {
    if (!periodsByTeacherId.has(p.teacherId)) periodsByTeacherId.set(p.teacherId, []);
    periodsByTeacherId.get(p.teacherId).push(p);
    if (p.academicYearId) {
      const yKey = `${p.academicYearId}:${p.teacherId}`;
      if (!periodsByYearAndTeacher.has(yKey)) periodsByYearAndTeacher.set(yKey, []);
      periodsByYearAndTeacher.get(yKey).push(p);
    }
  }

  const rosterStatusByYearAndStaff = new Map();
  const yearsWithRoster = new Set();
  for (const r of rosterRows || []) {
    yearsWithRoster.add(r.academicYearId);
    rosterStatusByYearAndStaff.set(`${r.academicYearId}:${r.staffProfileId}`, r.rosterStatus);
  }

  const substitutionsByTeacherId = new Map();
  for (const s of activeSubstitutions) {
    if (!s.substituteTeacherId) continue;
    if (!substitutionsByTeacherId.has(s.substituteTeacherId)) {
      substitutionsByTeacherId.set(s.substituteTeacherId, []);
    }
    substitutionsByTeacherId.get(s.substituteTeacherId).push(s);
  }

  const approvedLeavesByApplicantId = new Map();
  for (const l of approvedLeaves) {
    if (!approvedLeavesByApplicantId.has(l.applicantId)) {
      approvedLeavesByApplicantId.set(l.applicantId, []);
    }
    approvedLeavesByApplicantId.get(l.applicantId).push(l);
  }

  return {
    candidates,
    candidateMap,
    periodsByTeacherId,
    periodsByYearAndTeacher,
    dateYearMap,
    rosterStatusByYearAndStaff,
    yearsWithRoster,
    substitutionsByTeacherId,
    approvedLeavesByApplicantId,
    maxPeriodsPerDay
  };
}

/**
 * Single source of truth for substitute teacher eligibility, conflicts, workload, and metrics.
 * Can operate either from a batched in-memory `context` or by loading focused data via `tx`.
 */
export async function evaluateCandidate({
  schoolId,
  candidateId,
  date,
  slot,
  absentTeacherId = null,
  excludeSubstitutionId = null,
  excludeSubstitutionIds = null,
  pendingBatchAllocations = [],
  context = null,
  tx = undefined
}) {
  const effectiveContext = context || await buildEvaluationContext(schoolId, {
    dates: [date],
    candidateIds: [candidateId],
    tx
  });

  const candidate = effectiveContext.candidateMap.get(candidateId) || null;
  if (!candidate) {
    return {
      eligible: false,
      hardBlocks: [
        {
          code: SUBSTITUTION_ERROR_CODES.NOT_IN_SCHOOL,
          message: 'Candidate teacher was not found in this school'
        }
      ],
      warnings: [],
      metrics: null
    };
  }

  const hardBlocks = [];
  const warnings = [];

  if (candidate.staffType !== 'teaching') {
    hardBlocks.push({
      code: SUBSTITUTION_ERROR_CODES.NOT_TEACHING,
      message: `${candidate.name} is not teaching staff`
    });
  }

  if (
    String(candidate.status || '').toLowerCase() === 'inactive' ||
    candidate.user?.isActive === false
  ) {
    hardBlocks.push({
      code: SUBSTITUTION_ERROR_CODES.INACTIVE,
      message: `${candidate.name} is inactive`
    });
  }

  if (absentTeacherId && candidate.id === absentTeacherId) {
    hardBlocks.push({
      code: SUBSTITUTION_ERROR_CODES.IS_ABSENT_TEACHER,
      message: `${candidate.name} is the absent teacher for this leave`
    });
  }

  const candidateLeaves = effectiveContext.approvedLeavesByApplicantId.get(candidate.id) || [];
  const onLeave = candidateLeaves.some(
    (l) => l.status === 'Approved' && l.startDate <= date && date <= l.endDate
  );
  if (onLeave) {
    hardBlocks.push({
      code: SUBSTITUTION_ERROR_CODES.ON_APPROVED_LEAVE,
      message: `${candidate.name} is on approved leave on ${date}`
    });
  }

  const dateYearInfo = effectiveContext.dateYearMap?.get(date);
  if (dateYearInfo && !dateYearInfo.legacyNoYears && dateYearInfo.academicYear) {
    const exitCheck = isStaffExitedForYear(candidate, dateYearInfo.academicYear);
    if (exitCheck.exited) {
      hardBlocks.push({
        code: SUBSTITUTION_ERROR_CODES.INACTIVE,
        message: exitCheck.reason || `${candidate.name} exited prior to ${dateYearInfo.academicYear.label}`
      });
    } else if (effectiveContext.yearsWithRoster?.has(dateYearInfo.academicYear.id)) {
      const rStatus = effectiveContext.rosterStatusByYearAndStaff?.get(`${dateYearInfo.academicYear.id}:${candidate.id}`);
      if (!rStatus || rStatus === 'NOT_CONTINUING') {
        hardBlocks.push({
          code: SUBSTITUTION_ERROR_CODES.INACTIVE,
          message: `${candidate.name} is not active in the ${dateYearInfo.academicYear.label} staff roster`
        });
      }
    }
  }

  const targetDayOfWeek = getDayOfWeekIso(date);
  const allCandidatePeriods =
    dateYearInfo && !dateYearInfo.legacyNoYears && dateYearInfo.academicYear?.id && effectiveContext.periodsByYearAndTeacher
      ? (effectiveContext.periodsByYearAndTeacher.get(`${dateYearInfo.academicYear.id}:${candidate.id}`) || [])
      : (effectiveContext.periodsByTeacherId.get(candidate.id) || []);
  const dayPeriods = allCandidatePeriods.filter((p) => Number(p.dayOfWeek) === targetDayOfWeek);

  const regularConflict = dayPeriods.find((p) => doSlotPeriodsOverlap(slot, p));
  if (regularConflict) {
    hardBlocks.push({
      code: SUBSTITUTION_ERROR_CODES.REGULAR_CLASS_CONFLICT,
      message: `${candidate.name} already has a regular class on period ${regularConflict.periodNumber} (${regularConflict.startTime}-${regularConflict.endTime})`
    });
  }

  const excludedSet = new Set(excludeSubstitutionIds ? [...excludeSubstitutionIds] : []);
  if (excludeSubstitutionId) excludedSet.add(excludeSubstitutionId);

  const dbSubs = (effectiveContext.substitutionsByTeacherId.get(candidate.id) || []).filter(
    (s) => s.status !== 'CANCELLED' && !excludedSet.has(s.id)
  );
  const batchSubs = (pendingBatchAllocations || []).filter(
    (b) => b.substituteTeacherId === candidate.id
  );
  const combinedSubs = [...dbSubs, ...batchSubs];

  const subsThatDayList = combinedSubs.filter((s) => s.date === date);
  const subConflict = subsThatDayList.find((s) => doSlotPeriodsOverlap(slot, s));
  if (subConflict) {
    hardBlocks.push({
      code: SUBSTITUTION_ERROR_CODES.SUBSTITUTION_CONFLICT,
      message: `${candidate.name} already has a substitution assignment on ${date} (period ${subConflict.periodNumber})`
    });
  }

  const { weekStart, weekEnd } = getWeekBoundsMonToSat(date);
  const substitutionsThisWeek = combinedSubs.filter(
    (s) => s.date >= weekStart && s.date <= weekEnd
  ).length;

  const regularPeriodsThatDay = dayPeriods.length;
  const substitutionsThatDay = subsThatDayList.length;
  const maxPeriodsPerDay = effectiveContext.maxPeriodsPerDay ?? 7;
  const projectedWorkload = regularPeriodsThatDay + substitutionsThatDay + 1;

  if (projectedWorkload > maxPeriodsPerDay) {
    hardBlocks.push({
      code: SUBSTITUTION_ERROR_CODES.WORKLOAD_EXCEEDED,
      message: `${candidate.name} would exceed the daily limit (${projectedWorkload} > ${maxPeriodsPerDay} periods)`
    });
  } else if (projectedWorkload >= Math.max(1, maxPeriodsPerDay - 1)) {
    warnings.push({
      code: 'HIGH_WORKLOAD',
      message: `${candidate.name} will have ${projectedWorkload} of ${maxPeriodsPerDay} periods on ${date}`
    });
  }

  const assignedSubjectIds = extractAssignedSubjectIds(candidate);
  let subjectMatch = null;
  if (!slot?.subjectId || assignedSubjectIds.length === 0) {
    subjectMatch = null;
    warnings.push({
      code: 'SUBJECT_UNKNOWN',
      message: slot?.subjectId
        ? `${candidate.name} has no assigned subjects recorded`
        : 'Slot has no subject assigned'
    });
  } else if (assignedSubjectIds.includes(slot.subjectId)) {
    subjectMatch = true;
  } else {
    subjectMatch = false;
    warnings.push({
      code: 'SUBJECT_MISMATCH',
      message: `${candidate.name} does not teach this subject`
    });
  }

  const teachesSameClassInTimetable = allCandidatePeriods.some(
    (p) =>
      p.classId === slot?.classId &&
      (!slot?.sectionId || !p.sectionId || p.sectionId === slot.sectionId)
  );
  const { subjectClassIds, classTeacherUnitIds } = extractAssignedClassUnitIds(candidate);
  const assignedToSameClass =
    slotMatchesAssignedUnitIds(slot, subjectClassIds) ||
    slotMatchesAssignedUnitIds(slot, classTeacherUnitIds);
  const teachesSameClass = teachesSameClassInTimetable || assignedToSameClass;

  return {
    eligible: hardBlocks.length === 0,
    hardBlocks,
    warnings,
    metrics: {
      regularPeriodsThatDay,
      substitutionsThatDay,
      substitutionsThisWeek,
      subjectMatch,
      teachesSameClass,
      teachesSameClassInTimetable,
      assignedToSameClass
    }
  };
}

function subjectPriorityScore(subjectMatch) {
  if (subjectMatch === true) return 2;
  if (subjectMatch === null) return 1;
  return 0;
}

/**
 * Class affinity tier: 2 = teaches this class in the timetable, 1 = ticked for this class in
 * Staff Directory > Assign Class (or same-class fallback), 0 = everyone else.
 */
function classAffinityScore(metrics) {
  if (metrics?.teachesSameClassInTimetable) return 2;
  if (metrics?.assignedToSameClass || metrics?.teachesSameClass || metrics?.sameClassHistory) return 1;
  return 0;
}

/**
 * Pure ranking comparator for eligible candidate entries.
 * Priority: (1) this class's staff (timetable first, then Assign Class ticks), (2) subject match,
 * (3) lower daily workload (+ optional batch load-balancing penalty), (4) fewer weekly substitutions,
 * (5) name then id.
 */
export function rankEligibleCandidates(candidates = [], { batchPickCounts = null } = {}) {
  return [...candidates].sort((a, b) => {
    const classDiff = classAffinityScore(b.metrics) - classAffinityScore(a.metrics);
    if (classDiff !== 0) return classDiff;

    const subjDiff =
      subjectPriorityScore(b.metrics?.subjectMatch) - subjectPriorityScore(a.metrics?.subjectMatch);
    if (subjDiff !== 0) return subjDiff;

    const penaltyA = batchPickCounts ? (batchPickCounts.get(a.teacherId) || 0) : (a.batchPenalty || 0);
    const penaltyB = batchPickCounts ? (batchPickCounts.get(b.teacherId) || 0) : (b.batchPenalty || 0);
    const loadA = (a.metrics?.regularPeriodsThatDay || 0) + (a.metrics?.substitutionsThatDay || 0) + penaltyA;
    const loadB = (b.metrics?.regularPeriodsThatDay || 0) + (b.metrics?.substitutionsThatDay || 0) + penaltyB;
    if (loadA !== loadB) return loadA - loadB;

    const weekDiff = (a.metrics?.substitutionsThisWeek || 0) - (b.metrics?.substitutionsThisWeek || 0);
    if (weekDiff !== 0) return weekDiff;

    const nameDiff = String(a.name || '').localeCompare(String(b.name || ''));
    if (nameDiff !== 0) return nameDiff;

    return String(a.teacherId || '').localeCompare(String(b.teacherId || ''));
  });
}

async function resolveSlotFromAvailableQuery(schoolId, query) {
  if (query.substitutionId) {
    const row = await substitutionRepository.findSubstitutionById(schoolId, query.substitutionId);
    if (!row) {
      throw new NotFoundError('Substitution assignment');
    }
    return {
      substitutionId: row.id,
      leaveId: row.leaveApplicationId,
      absentTeacherId: row.absentTeacherId,
      date: row.date,
      slot: {
        classId: row.classId,
        sectionId: row.sectionId || null,
        subjectId: row.subjectId || null,
        periodNumber: row.periodNumber,
        startTime: row.startTime,
        endTime: row.endTime
      }
    };
  }

  let absentTeacherId = null;
  let startTime = query.startTime || null;
  let endTime = query.endTime || null;

  if (query.leaveId) {
    const leave = await substitutionRepository.findLeaveById(schoolId, query.leaveId);
    if (!leave) {
      throw new NotFoundError('Leave application');
    }
    absentTeacherId = leave.applicantId;
  }

  const queryDateYearMap = await resolveDateYearMap(schoolId, [query.date]);
  const queryYearInfo = queryDateYearMap.get(query.date);
  const queryYearId = queryYearInfo?.academicYear?.id || null;

  if ((!startTime || !endTime) && absentTeacherId) {
    const targetDow = getDayOfWeekIso(query.date);
    const absentPeriods = await substitutionRepository.findTeacherTimetablePeriods(
      schoolId,
      absentTeacherId,
      undefined,
      queryYearId ? { academicYearId: queryYearId } : {}
    );
    const matched = absentPeriods.find(
      (p) =>
        Number(p.dayOfWeek) === targetDow &&
        Number(p.periodNumber) === Number(query.periodNumber) &&
        p.classId === query.classId
    );
    if (matched) {
      startTime = startTime || matched.startTime;
      endTime = endTime || matched.endTime;
    }
  }

  if (!startTime || !endTime) {
    const templateSlot = await substitutionRepository.findTemplatePeriodTiming(
      schoolId,
      Number(query.periodNumber),
      undefined,
      queryYearId || undefined
    );
    if (templateSlot) {
      startTime = startTime || templateSlot.startTime;
      endTime = endTime || templateSlot.endTime;
    }
  }

  return {
    substitutionId: null,
    leaveId: query.leaveId || null,
    absentTeacherId,
    date: query.date,
    slot: {
      classId: query.classId,
      sectionId: query.sectionId || null,
      subjectId: query.subjectId || null,
      periodNumber: Number(query.periodNumber),
      startTime,
      endTime
    }
  };
}

/**
 * Lists every teaching candidate in the school for a slot, split into `eligible` (ranked)
 * and `ineligible` (with hardBlock reasons). Returns HTTP 200 with NO_TEACHER_AVAILABLE warning if empty.
 */
export async function getAvailableTeachers(schoolId, query = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to query available teachers');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  if (query.date && yearScope.window && !isDateWithinWindow(query.date, yearScope.window)) {
    return {
      slot: {
        substitutionId: query.substitutionId || null,
        leaveId: query.leaveId || null,
        date: query.date,
        classId: query.classId || null,
        sectionId: query.sectionId || null,
        subjectId: query.subjectId || null,
        periodNumber: query.periodNumber !== undefined ? Number(query.periodNumber) : null,
        startTime: query.startTime || null,
        endTime: query.endTime || null
      },
      maxPeriodsPerDay: null,
      eligible: [],
      ineligible: [],
      warnings: [
        {
          code: 'DATE_OUTSIDE_SELECTED_YEAR',
          message: 'Selected date falls outside the selected academic year window'
        }
      ],
      reason: 'DATE_OUTSIDE_SELECTED_YEAR',
      window: yearScope.window
    };
  }

  const resolved = await resolveSlotFromAvailableQuery(schoolId, query);
  if (yearScope.window && !isDateWithinWindow(resolved.date, yearScope.window)) {
    return {
      slot: {
        substitutionId: resolved.substitutionId,
        leaveId: resolved.leaveId,
        date: resolved.date,
        ...resolved.slot
      },
      maxPeriodsPerDay: null,
      eligible: [],
      ineligible: [],
      warnings: [
        {
          code: 'DATE_OUTSIDE_SELECTED_YEAR',
          message: 'Selected date falls outside the selected academic year window'
        }
      ],
      reason: 'DATE_OUTSIDE_SELECTED_YEAR',
      window: yearScope.window
    };
  }
  const context = await buildEvaluationContext(schoolId, {
    dates: [resolved.date],
    staffType: 'teaching'
  });

  const eligibleRaw = [];
  const ineligible = [];

  for (const candidate of context.candidates) {
    const evalRes = await evaluateCandidate({
      schoolId,
      candidateId: candidate.id,
      date: resolved.date,
      slot: resolved.slot,
      absentTeacherId: resolved.absentTeacherId,
      excludeSubstitutionId: resolved.substitutionId,
      context
    });

    const baseItem = {
      teacherId: candidate.id,
      name: candidate.name,
      employeeId: candidate.employeeId || null,
      designation: candidate.designation || null,
      warnings: evalRes.warnings,
      metrics: evalRes.metrics
    };

    if (evalRes.eligible) {
      eligibleRaw.push(baseItem);
    } else {
      ineligible.push({
        ...baseItem,
        hardBlocks: evalRes.hardBlocks
      });
    }
  }

  const eligible = rankEligibleCandidates(eligibleRaw).map((item, idx) => ({
    rank: idx + 1,
    ...item
  }));

  const warnings = eligible.length === 0
    ? [
      {
        code: 'NO_TEACHER_AVAILABLE',
        message: 'No eligible substitute teacher is available for this slot'
      }
    ]
    : [];

  return {
    slot: {
      substitutionId: resolved.substitutionId,
      leaveId: resolved.leaveId,
      date: resolved.date,
      ...resolved.slot
    },
    maxPeriodsPerDay: context.maxPeriodsPerDay,
    eligible,
    ineligible,
    warnings
  };
}

/**
 * Computes greedy, conflict-free top-5 suggestions across PENDING/ASSIGNED slots of an Approved leave.
 * Does NOT persist anything.
 */
export async function suggestSubstitutions(schoolId, payload = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to suggest substitutes');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  const { leaveId, dates, substitutionIds } = payload;
  if (yearScope.year && !yearScope.year.isCurrent) {
    return {
      leaveId,
      suggestions: [],
      reason: 'DATE_OUTSIDE_SELECTED_YEAR',
      window: yearScope.window
    };
  }
  const leave = await substitutionRepository.findLeaveById(schoolId, leaveId);
  if (!leave) {
    throw new NotFoundError('Leave application');
  }
  if (leave.status !== 'Approved') {
    throw new AppError(
      `Suggestions are only available for Approved leaves (current status: ${leave.status})`,
      409,
      SUBSTITUTION_ERROR_CODES.LEAVE_NOT_APPROVED
    );
  }

  const teacher = await substitutionRepository.findTeachingStaffById(schoolId, leave.applicantId);
  if (!teacher) {
    throw new ConflictError('Substitutions are only supported for teaching staff leaves');
  }

  const allRows = await substitutionRepository.findAssignmentsByLeaveId(schoolId, leaveId);
  const dateFilterSet = Array.isArray(dates) && dates.length > 0 ? new Set(dates) : null;
  const idFilterSet = Array.isArray(substitutionIds) && substitutionIds.length > 0 ? new Set(substitutionIds) : null;

  const targetRows = allRows
    .filter((row) => row.status === 'PENDING' || row.status === 'ASSIGNED')
    .filter((row) => isDateWithinWindow(row.date, yearScope.window))
    .filter((row) => (!dateFilterSet || dateFilterSet.has(row.date)))
    .filter((row) => (!idFilterSet || idFilterSet.has(row.id)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.periodNumber - b.periodNumber || a.id.localeCompare(b.id));

  if (targetRows.length === 0) {
    return {
      leaveId,
      suggestions: []
    };
  }

  const context = await buildEvaluationContext(schoolId, {
    dates: targetRows.map((r) => r.date),
    staffType: 'teaching'
  });

  const tentativeBatchAllocations = [];
  const batchPickCounts = new Map();
  const targetRowIdSet = new Set(targetRows.map((r) => r.id));
  const suggestions = [];

  for (const row of targetRows) {
    const slot = {
      classId: row.classId,
      sectionId: row.sectionId || null,
      subjectId: row.subjectId || null,
      periodNumber: row.periodNumber,
      startTime: row.startTime,
      endTime: row.endTime
    };

    const eligibleRaw = [];
    for (const candidate of context.candidates) {
      const evalRes = await evaluateCandidate({
        schoolId,
        candidateId: candidate.id,
        date: row.date,
        slot,
        absentTeacherId: row.absentTeacherId,
        excludeSubstitutionIds: targetRowIdSet,
        pendingBatchAllocations: tentativeBatchAllocations,
        context
      });
      if (evalRes.eligible) {
        eligibleRaw.push({
          teacherId: candidate.id,
          name: candidate.name,
          employeeId: candidate.employeeId || null,
          designation: candidate.designation || null,
          warnings: evalRes.warnings,
          metrics: evalRes.metrics
        });
      }
    }

    const ranked = rankEligibleCandidates(eligibleRaw, { batchPickCounts }).slice(0, 5).map((item, idx) => ({
      rank: idx + 1,
      ...item
    }));

    const recommendedTeacherId = ranked[0]?.teacherId || null;
    if (recommendedTeacherId) {
      tentativeBatchAllocations.push({
        substituteTeacherId: recommendedTeacherId,
        date: row.date,
        periodNumber: row.periodNumber,
        startTime: row.startTime,
        endTime: row.endTime
      });
      batchPickCounts.set(recommendedTeacherId, (batchPickCounts.get(recommendedTeacherId) || 0) + 1);
    }

    suggestions.push({
      substitutionId: row.id,
      date: row.date,
      periodNumber: row.periodNumber,
      startTime: row.startTime,
      endTime: row.endTime,
      classId: row.classId,
      className: row.class?.name || null,
      sectionId: row.sectionId || null,
      sectionName: row.section?.name || null,
      subjectId: row.subjectId || null,
      subjectName: row.subject?.name || null,
      status: row.status,
      currentSubstituteTeacherId: row.substituteTeacherId || null,
      recommendedTeacherId,
      topCandidates: ranked,
      warnings: recommendedTeacherId
        ? []
        : [
          {
            code: 'NO_TEACHER_AVAILABLE',
            message: 'No eligible substitute teacher is available for this slot'
          }
        ]
    });
  }

  return {
    leaveId,
    suggestions
  };
}

/**
 * Atomically assigns substitute teachers to a batch of PENDING or ASSIGNED slots (all-or-nothing)
 * with row locking, deterministic advisory locking, server-side assignmentType verification, and P2002 translation.
 */
export async function assignSubstitutions(schoolId, payload = {}, actor = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to assign substitutions');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  assertSelectedYearWritable(yearScope);

  const items = Array.isArray(payload.assignments) ? payload.assignments : [];
  const actorId = actor?.id || actor?.userId || null;

  const { updatedRows, auditDetails } = await substitutionRepository.runTransaction(async (tx) => {
    const requestedIds = items.map((i) => i.substitutionId);
    await substitutionRepository.lockSubstitutionRowsAndLeaves(schoolId, requestedIds, [], tx);

    const lockedRows = await substitutionRepository.findSubstitutionsByIds(schoolId, requestedIds, tx);
    const rowById = new Map(lockedRows.map((r) => [r.id, r]));

    const leaveIds = [...new Set(lockedRows.map((r) => r.leaveApplicationId).filter(Boolean))];
    if (leaveIds.length > 0) {
      await substitutionRepository.lockSubstitutionRowsAndLeaves(schoolId, [], leaveIds, tx);
    }

    const preErrors = [];
    for (const item of items) {
      const row = rowById.get(item.substitutionId);
      if (!row) {
        preErrors.push({
          substitutionId: item.substitutionId,
          code: SUBSTITUTION_ERROR_CODES.NOT_FOUND,
          message: 'Substitution assignment was not found in this school'
        });
        continue;
      }
      if (row.leaveApplication?.status !== 'Approved') {
        preErrors.push({
          substitutionId: item.substitutionId,
          code: SUBSTITUTION_ERROR_CODES.LEAVE_NOT_APPROVED,
          message: `Cannot assign substitute because parent leave status is '${row.leaveApplication?.status || 'Unknown'}'`
        });
        continue;
      }
      if (row.status !== 'PENDING' && row.status !== 'ASSIGNED') {
        preErrors.push({
          substitutionId: item.substitutionId,
          code: SUBSTITUTION_ERROR_CODES.ROW_NOT_EDITABLE,
          message:
            row.status === 'PUBLISHED'
              ? 'Published assignments are changed in a later phase'
              : `Substitution row in status '${row.status}' cannot be assigned`
        });
      }
    }

    if (preErrors.length > 0) {
      const allNotFound = preErrors.every((e) => e.code === SUBSTITUTION_ERROR_CODES.NOT_FOUND);
      throw new AppError(
        preErrors[0].message,
        allNotFound ? 404 : 409,
        preErrors[0].code,
        preErrors
      );
    }

    const rowDateMap = await resolveDateYearMap(schoolId, lockedRows.map((r) => r.date), tx);
    for (const r of lockedRows) {
      const blockMsg = isYearWriteBlockedError(rowDateMap.get(r.date));
      if (blockMsg) {
        throw new AppError(blockMsg, 409, SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE);
      }
      if (typeof substitutionRepository.assertSubstitutionDateWritable === 'function') {
        await substitutionRepository.assertSubstitutionDateWritable(schoolId, r.date, tx);
      }
    }

    // Acquire advisory locks per (schoolId, substituteTeacherId, date) in sorted order to prevent deadlocks
    const advisoryPairs = items.map((item) => ({
      substituteTeacherId: item.substituteTeacherId,
      date: rowById.get(item.substitutionId).date
    }));
    await substitutionRepository.acquireSubstituteAdvisoryLocks(schoolId, advisoryPairs, tx);

    const anyUseSuggestion = items.some((i) => i.useSuggestion === true);
    const requestedTeacherIds = [...new Set(items.map((i) => i.substituteTeacherId))];
    const dates = [...new Set(lockedRows.map((r) => r.date))];

    // When any item claims useSuggestion=true, load all teaching staff too so we can compute server top-5 suggestions;
    // still evaluate arbitrary candidateIds (e.g. non-teaching/inactive) cleanly via candidateIds load if needed.
    const context = await buildEvaluationContext(schoolId, {
      dates,
      candidateIds: anyUseSuggestion ? null : requestedTeacherIds,
      tx
    });

    const orderedPairs = items
      .map((item) => ({ item, row: rowById.get(item.substitutionId) }))
      .sort(
        (a, b) =>
          a.row.date.localeCompare(b.row.date) ||
          a.row.periodNumber - b.row.periodNumber ||
          a.row.id.localeCompare(b.row.id)
      );

    const excludeSet = new Set(requestedIds);
    const pendingBatchAllocations = [];
    const batchPickCounts = new Map();
    const itemErrors = [];
    const preparedWrites = [];

    for (const { item, row } of orderedPairs) {
      const slot = {
        classId: row.classId,
        sectionId: row.sectionId || null,
        subjectId: row.subjectId || null,
        periodNumber: row.periodNumber,
        startTime: row.startTime,
        endTime: row.endTime
      };

      const evalRes = await evaluateCandidate({
        schoolId,
        candidateId: item.substituteTeacherId,
        date: row.date,
        slot,
        absentTeacherId: row.absentTeacherId,
        excludeSubstitutionIds: excludeSet,
        pendingBatchAllocations,
        context,
        tx
      });

      if (!evalRes.eligible) {
        for (const block of evalRes.hardBlocks) {
          itemErrors.push({
            substitutionId: row.id,
            code: block.code,
            message: block.message
          });
        }
        continue;
      }

      // Server-side assignmentType decision: AUTO_SUGGESTED only if useSuggestion=true AND within top-5 server suggestions
      let assignmentType = 'MANUAL';
      if (item.useSuggestion === true) {
        const teachingCandidates = context.candidates.filter((c) => c.staffType === 'teaching');
        const eligibleForRow = [];
        for (const c of teachingCandidates) {
          const cEval = await evaluateCandidate({
            schoolId,
            candidateId: c.id,
            date: row.date,
            slot,
            absentTeacherId: row.absentTeacherId,
            excludeSubstitutionIds: excludeSet,
            pendingBatchAllocations,
            context,
            tx
          });
          if (cEval.eligible) {
            eligibleForRow.push({
              teacherId: c.id,
              name: c.name,
              warnings: cEval.warnings,
              metrics: cEval.metrics
            });
          }
        }
        const top5Ids = new Set(
          rankEligibleCandidates(eligibleForRow, { batchPickCounts })
            .slice(0, 5)
            .map((x) => x.teacherId)
        );
        if (top5Ids.has(item.substituteTeacherId)) {
          assignmentType = 'AUTO_SUGGESTED';
        }
      }

      pendingBatchAllocations.push({
        substituteTeacherId: item.substituteTeacherId,
        date: row.date,
        periodNumber: row.periodNumber,
        startTime: row.startTime,
        endTime: row.endTime
      });
      batchPickCounts.set(
        item.substituteTeacherId,
        (batchPickCounts.get(item.substituteTeacherId) || 0) + 1
      );

      preparedWrites.push({
        row,
        substituteTeacherId: item.substituteTeacherId,
        assignmentType
      });
    }

    if (itemErrors.length > 0) {
      throw new AppError(
        itemErrors[0].message,
        409,
        itemErrors[0].code,
        itemErrors
      );
    }

    const now = new Date();
    const persisted = [];
    const audits = [];

    try {
      for (const w of preparedWrites) {
        const updated = await substitutionRepository.updateSubstitutionAssignment(
          schoolId,
          w.row.id,
          {
            substituteTeacherId: w.substituteTeacherId,
            status: 'ASSIGNED',
            assignmentType: w.assignmentType,
            assignedBy: actorId,
            assignedAt: now,
            seenAt: null
          },
          tx
        );
        persisted.push(updated);
        audits.push({
          substitutionId: w.row.id,
          oldSubstituteTeacherId: w.row.substituteTeacherId || null,
          newSubstituteTeacherId: w.substituteTeacherId,
          assignmentType: w.assignmentType
        });
      }
    } catch (err) {
      if (isDbUniqueViolation(err)) {
        throw new AppError(
          'Substitute teacher is already booked for this date and period',
          409,
          SUBSTITUTION_ERROR_CODES.SUBSTITUTE_ALREADY_BOOKED
        );
      }
      throw err;
    }

    return { updatedRows: persisted, auditDetails: audits };
  });

  createAuditLog({
    schoolId,
    entityType: 'SubstitutionAssignment',
    entityId: updatedRows[0]?.leaveApplicationId || schoolId,
    actionPerformed: 'ASSIGN_SUBSTITUTE',
    userName: actor?.name || actor?.email || 'Admin',
    userRole: actor?.systemRole || actor?.role || 'ADMIN',
    modifiedFields: {
      count: auditDetails.length,
      assignments: auditDetails
    }
  });

  return {
    assignedCount: updatedRows.length,
    assignments: updatedRows.map(formatSubstitutionRowDto)
  };
}

/**
 * Updates a single PENDING/ASSIGNED substitution row (change teacher or pass null to clear back to PENDING).
 * PUBLISHED and CANCELLED rows are rejected with 409.
 */
export async function updateSubstitution(schoolId, id, payload = {}, actor = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update substitution');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  assertSelectedYearWritable(yearScope);

  const { substituteTeacherId } = payload;
  const actorId = actor?.id || actor?.userId || null;

  const { updatedRow, oldTeacherId, wasPublished, changed } = await substitutionRepository.runTransaction(async (tx) => {
    await substitutionRepository.lockSubstitutionRowsAndLeaves(schoolId, [id], [], tx);

    const row = await substitutionRepository.findSubstitutionById(schoolId, id, tx);
    if (!row) {
      throw new AppError('Substitution assignment not found', 404, SUBSTITUTION_ERROR_CODES.NOT_FOUND);
    }

    await substitutionRepository.lockSubstitutionRowsAndLeaves(schoolId, [], [row.leaveApplicationId], tx);

    if (row.leaveApplication?.status !== 'Approved') {
      throw new AppError(
        `Cannot update substitution because parent leave status is '${row.leaveApplication?.status || 'Unknown'}'`,
        409,
        SUBSTITUTION_ERROR_CODES.LEAVE_NOT_APPROVED
      );
    }

    if (row.status !== 'PENDING' && row.status !== 'ASSIGNED' && row.status !== 'PUBLISHED') {
      throw new AppError(
        `Substitution row in status '${row.status}' cannot be modified`,
        409,
        SUBSTITUTION_ERROR_CODES.ROW_NOT_EDITABLE
      );
    }

    const dateYMap = await resolveDateYearMap(schoolId, [row.date], tx);
    const blockMsg = isYearWriteBlockedError(dateYMap.get(row.date));
    if (blockMsg) {
      throw new AppError(blockMsg, 409, SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE);
    }
    if (typeof substitutionRepository.assertSubstitutionDateWritable === 'function') {
      await substitutionRepository.assertSubstitutionDateWritable(schoolId, row.date, tx);
    }

    const rowWasPublished = row.status === 'PUBLISHED';
    const oldTeacher = row.substituteTeacherId || null;

    if (substituteTeacherId === null) {
      if (rowWasPublished) {
        throw new AppError(
          'Cannot clear substitute teacher from a published substitution; cancel or reassign instead',
          409,
          SUBSTITUTION_ERROR_CODES.ROW_NOT_EDITABLE
        );
      }
      const cleared = await substitutionRepository.updateSubstitutionAssignment(
        schoolId,
        row.id,
        {
          substituteTeacherId: null,
          status: 'PENDING',
          assignmentType: null,
          assignedBy: null,
          assignedAt: null,
          seenAt: null
        },
        tx
      );
      return { updatedRow: cleared, oldTeacherId: oldTeacher, wasPublished: false, changed: oldTeacher !== null };
    }

    if (rowWasPublished && oldTeacher === substituteTeacherId) {
      return { updatedRow: row, oldTeacherId: oldTeacher, wasPublished: true, changed: false };
    }

    await substitutionRepository.acquireSubstituteAdvisoryLocks(
      schoolId,
      [{ substituteTeacherId, date: row.date }],
      tx
    );

    const evalRes = await evaluateCandidate({
      schoolId,
      candidateId: substituteTeacherId,
      date: row.date,
      slot: {
        classId: row.classId,
        sectionId: row.sectionId || null,
        subjectId: row.subjectId || null,
        periodNumber: row.periodNumber,
        startTime: row.startTime,
        endTime: row.endTime
      },
      absentTeacherId: row.absentTeacherId,
      excludeSubstitutionId: row.id,
      tx
    });

    if (!evalRes.eligible) {
      const primary = evalRes.hardBlocks[0];
      throw new AppError(
        primary.message,
        primary.code === SUBSTITUTION_ERROR_CODES.NOT_IN_SCHOOL ? 404 : 409,
        primary.code,
        evalRes.hardBlocks
      );
    }

    try {
      const updated = await substitutionRepository.updateSubstitutionAssignment(
        schoolId,
        row.id,
        {
          substituteTeacherId,
          status: rowWasPublished ? 'PUBLISHED' : 'ASSIGNED',
          assignmentType: 'MANUAL',
          assignedBy: actorId,
          assignedAt: new Date(),
          ...(oldTeacher !== substituteTeacherId ? { seenAt: null } : {})
        },
        tx
      );
      return { updatedRow: updated, oldTeacherId: oldTeacher, wasPublished: rowWasPublished, changed: true };
    } catch (err) {
      if (isDbUniqueViolation(err)) {
        throw new AppError(
          'Substitute teacher is already booked for this date and period',
          409,
          SUBSTITUTION_ERROR_CODES.SUBSTITUTE_ALREADY_BOOKED
        );
      }
      throw err;
    }
  });

  if (!changed) {
    return formatSubstitutionRowDto(updatedRow);
  }

  createAuditLog({
    schoolId,
    entityType: 'SubstitutionAssignment',
    entityId: updatedRow.id,
    actionPerformed: 'UPDATE_SUBSTITUTE',
    userName: actor?.name || actor?.email || 'Admin',
    userRole: actor?.systemRole || actor?.role || 'ADMIN',
    modifiedFields: {
      substitutionId: updatedRow.id,
      oldSubstituteTeacherId: oldTeacherId,
      newSubstituteTeacherId: updatedRow.substituteTeacherId || null,
      status: updatedRow.status,
      assignmentType: updatedRow.assignmentType || null,
      wasPublished
    }
  });

  if (wasPublished && oldTeacherId !== updatedRow.substituteTeacherId) {
    const classLabel = updatedRow.class?.name
      ? ` (${updatedRow.class.name}${updatedRow.section?.name ? ` - ${updatedRow.section.name}` : ''})`
      : '';
    if (updatedRow.substituteTeacherId) {
      await sendGroupedSubstituteNotifications({
        schoolId,
        rows: [updatedRow],
        actorUserId: actorId,
        mode: 'assigned'
      });
    }
    if (oldTeacherId) {
      try {
        const oldUserId = await teacherUserIdForStaffProfile(schoolId, oldTeacherId);
        if (oldUserId && (!actorId || String(oldUserId) !== String(actorId))) {
          await notifyUsers({
            schoolId,
            userIds: [oldUserId],
            actorUserId: actorId,
            type: 'substitution',
            classId: updatedRow.classId || null,
            date: updatedRow.date,
            message: `Your published substitution on ${updatedRow.date}, Period ${updatedRow.periodNumber}${classLabel} has been reassigned`
          });
        }
      } catch {
        // Non-blocking: notification failure must not roll back reassignment
      }
    }
  }

  return formatSubstitutionRowDto(updatedRow);
}

/**
 * Resolves the tenant school's current YYYY-MM-DD local date.
 */
async function getSchoolToday(schoolId, tx) {
  const tz = await substitutionRepository.findSchoolTimezone(schoolId, tx);
  return getTodayInTimezone(tz || DEFAULT_SCHOOL_TIMEZONE);
}

/**
 * Computes non-blocking SUBSTITUTE_ON_LEAVE warnings for any ASSIGNED/PUBLISHED rows
 * whose assigned substitute teacher also has an Approved leave covering that date.
 */
async function attachSubstituteOnLeaveWarnings(schoolId, rows = []) {
  const warningMap = new Map();
  const activeRows = rows.filter(
    (r) => (r.status === 'ASSIGNED' || r.status === 'PUBLISHED') && r.substituteTeacherId && r.date
  );
  if (activeRows.length === 0) {
    return warningMap;
  }

  const subIds = [...new Set(activeRows.map((r) => r.substituteTeacherId))];
  const dates = activeRows.map((r) => r.date).sort();
  const approvedLeaves = (await substitutionRepository.findApprovedLeavesOverlappingRange(
    schoolId,
    dates[0],
    dates[dates.length - 1],
    { applicantIds: subIds }
  )) || [];

  for (const row of activeRows) {
    const overlapping = approvedLeaves.some(
      (l) => l.applicantId === row.substituteTeacherId && l.startDate <= row.date && row.date <= l.endDate
    );
    if (overlapping) {
      warningMap.set(row.id, [
        {
          code: 'SUBSTITUTE_ON_LEAVE',
          message: 'Assigned substitute teacher has an overlapping approved leave on this date'
        }
      ]);
    }
  }

  return warningMap;
}

/**
 * Formats a concise grouped notification message per substitute teacher and sends it non-blockingly.
 * Never notifies the actor who triggered the change.
 */
async function sendGroupedSubstituteNotifications({
  schoolId,
  rows = [],
  actorUserId = null,
  mode = 'assigned',
  reason = null
}) {
  if (!schoolId || !Array.isArray(rows) || rows.length === 0) {
    return 0;
  }

  const bySubstitute = new Map();
  for (const row of rows) {
    if (!row?.substituteTeacherId) continue;
    if (!bySubstitute.has(row.substituteTeacherId)) {
      bySubstitute.set(row.substituteTeacherId, []);
    }
    bySubstitute.get(row.substituteTeacherId).push(row);
  }

  let notified = 0;
  for (const [subStaffId, teacherRows] of bySubstitute.entries()) {
    try {
      const userId = await teacherUserIdForStaffProfile(schoolId, subStaffId);
      if (!userId || (actorUserId && String(userId) === String(actorUserId))) {
        continue;
      }

      const sorted = [...teacherRows].sort(
        (a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.periodNumber) - Number(b.periodNumber)
      );
      const summaryItems = sorted.slice(0, 4).map((r) => {
        const cls = r.class?.name ? `${r.class.name}${r.section?.name ? `-${r.section.name}` : ''}` : 'Class';
        return `${r.date} P${r.periodNumber} (${cls})`;
      });
      const suffix = sorted.length > 4 ? ` +${sorted.length - 4} more` : '';

      let message;
      if (mode === 'cancelled') {
        const reasonPart = reason ? ` (${reason})` : '';
        message = sorted.length === 1
          ? `Substitution cancelled for ${summaryItems[0]}${reasonPart}`
          : `${sorted.length} substitution assignments were cancelled: ${summaryItems.join(', ')}${suffix}${reasonPart}`;
      } else {
        message = sorted.length === 1
          ? `New substitution published: ${summaryItems[0]}`
          : `${sorted.length} substitution assignments published: ${summaryItems.join(', ')}${suffix}`;
      }

      const res = await notifyUsers({
        schoolId,
        userIds: [userId],
        actorUserId,
        type: 'substitution',
        classId: sorted.length === 1 ? sorted[0]?.classId || null : null,
        date: sorted[0]?.date || null,
        message
      });
      if (res?.count > 0) {
        notified += res.count;
      }
    } catch {
      // Non-blocking: notification failure must never abort substitution workflow
    }
  }

  return notified;
}

function formatSubstitutionDetailDto(row, extra = {}) {
  return {
    ...formatSubstitutionRowDto(row),
    absentTeacherName: row.absentTeacher?.name || null,
    absentEmployeeId: row.absentTeacher?.employeeId || null,
    leaveType: row.leaveApplication?.leaveType || null,
    leaveStatus: row.leaveApplication?.status || null,
    publishedBy: row.publishedBy || null,
    publishedAt: row.publishedAt || null,
    cancelledAt: row.cancelledAt || null,
    cancelReason: row.cancelReason || null,
    ...extra
  };
}

/**
 * Atomically publishes ASSIGNED substitution rows of an Approved teaching staff leave.
 * Re-validates every row inside a locked transaction, leaves PENDING untouched, ignores PUBLISHED/CANCELLED,
 * writes PUBLISH_SUBSTITUTIONS audit log, and dispatches grouped non-blocking notifications post-commit.
 */
export async function publishSubstitutions(schoolId, payload = {}, actor = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to publish substitutions');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  assertSelectedYearWritable(yearScope);

  const { leaveId, substitutionIds } = payload;
  const actorId = actor?.id || actor?.userId || null;

  const {
    publishedRows,
    skippedPending,
    ignoredRows,
    warnings
  } = await substitutionRepository.runTransaction(async (tx) => {
    await substitutionRepository.lockSubstitutionRowsAndLeaves(schoolId, [], [leaveId], tx);

    const leave = await substitutionRepository.findLeaveById(schoolId, leaveId, tx);
    if (!leave) {
      throw new NotFoundError('Leave application');
    }
    if (leave.status !== 'Approved') {
      throw new AppError(
        `Cannot publish substitutions because leave status is '${leave.status}'`,
        409,
        SUBSTITUTION_ERROR_CODES.LEAVE_NOT_APPROVED
      );
    }

    const teacher = await substitutionRepository.findTeachingStaffById(schoolId, leave.applicantId, tx);
    if (!teacher) {
      throw new ConflictError('Substitutions are only supported for teaching staff leaves');
    }

    let allRows = await substitutionRepository.findAssignmentsByLeaveId(schoolId, leaveId, tx);
    const filterSet = Array.isArray(substitutionIds) && substitutionIds.length > 0
      ? new Set(substitutionIds)
      : null;

    if (filterSet) {
      const existingIds = new Set(allRows.map((r) => r.id));
      for (const reqId of filterSet) {
        if (!existingIds.has(reqId)) {
          throw new AppError(
            'One or more substitution assignments were not found for this leave',
            404,
            SUBSTITUTION_ERROR_CODES.NOT_FOUND
          );
        }
      }
      await substitutionRepository.lockSubstitutionRowsAndLeaves(schoolId, [...filterSet], [], tx);
      allRows = await substitutionRepository.findAssignmentsByLeaveId(schoolId, leaveId, tx);
    } else if (allRows.length > 0) {
      await substitutionRepository.lockSubstitutionRowsAndLeaves(
        schoolId,
        allRows.map((r) => r.id),
        [],
        tx
      );
      allRows = await substitutionRepository.findAssignmentsByLeaveId(schoolId, leaveId, tx);
    }

    const scopedRows = filterSet ? allRows.filter((r) => filterSet.has(r.id)) : allRows;
    const allPendingOnLeave = allRows.filter((r) => r.status === 'PENDING');
    const assignedToPublish = scopedRows.filter((r) => r.status === 'ASSIGNED');
    const ignored = scopedRows.filter((r) => r.status === 'PUBLISHED' || r.status === 'CANCELLED');
    const pendingInScope = filterSet ? scopedRows.filter((r) => r.status === 'PENDING') : allPendingOnLeave;

    const warningsList = [];
    if (allPendingOnLeave.length > 0) {
      warningsList.push({
        code: 'UNASSIGNED_PERIODS_REMAIN',
        message: `${allPendingOnLeave.length} unassigned period(s) remain in PENDING status`
      });
    }

    if (assignedToPublish.length === 0) {
      return {
        publishedRows: [],
        skippedPending: pendingInScope,
        ignoredRows: ignored,
        warnings: warningsList
      };
    }

    const schoolToday = await getSchoolToday(schoolId, tx);
    const pubDateMap = await resolveDateYearMap(schoolId, assignedToPublish.map((r) => r.date), tx);
    for (const row of assignedToPublish) {
      const blockMsg = isYearWriteBlockedError(pubDateMap.get(row.date));
      if (blockMsg) {
        throw new AppError(blockMsg, 409, SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE);
      }
      if (typeof substitutionRepository.assertSubstitutionDateWritable === 'function') {
        await substitutionRepository.assertSubstitutionDateWritable(schoolId, row.date, tx);
      }
      if (row.date < schoolToday) {
        throw new AppError(
          `Cannot publish substitution for past date ${row.date}`,
          409,
          SUBSTITUTION_ERROR_CODES.DATE_IN_PAST
        );
      }
      if (!row.substituteTeacherId) {
        throw new AppError(
          `Substitution on ${row.date} period ${row.periodNumber} has no substitute teacher assigned`,
          409,
          SUBSTITUTION_ERROR_CODES.NO_SUBSTITUTE_ASSIGNED
        );
      }
    }

    await substitutionRepository.acquireSubstituteAdvisoryLocks(
      schoolId,
      assignedToPublish.map((r) => ({ substituteTeacherId: r.substituteTeacherId, date: r.date })),
      tx
    );

    const context = await buildEvaluationContext(schoolId, {
      dates: assignedToPublish.map((r) => r.date),
      staffType: 'teaching',
      candidateIds: [...new Set(assignedToPublish.map((r) => r.substituteTeacherId))],
      tx
    });

    for (const row of assignedToPublish) {
      const evalRes = await evaluateCandidate({
        schoolId,
        candidateId: row.substituteTeacherId,
        date: row.date,
        slot: {
          classId: row.classId,
          sectionId: row.sectionId || null,
          subjectId: row.subjectId || null,
          periodNumber: row.periodNumber,
          startTime: row.startTime,
          endTime: row.endTime
        },
        absentTeacherId: row.absentTeacherId,
        excludeSubstitutionId: row.id,
        context,
        tx
      });

      if (!evalRes.eligible) {
        const primary = evalRes.hardBlocks[0];
        throw new AppError(
          primary.message,
          primary.code === SUBSTITUTION_ERROR_CODES.NOT_IN_SCHOOL ? 404 : 409,
          primary.code,
          evalRes.hardBlocks
        );
      }
    }

    const publishedAt = new Date();
    const persisted = [];
    for (const row of assignedToPublish) {
      const updated = await substitutionRepository.updateSubstitutionAssignment(
        schoolId,
        row.id,
        {
          status: 'PUBLISHED',
          publishedAt,
          publishedBy: actorId,
          seenAt: null
        },
        tx
      );
      persisted.push(updated);
    }

    return {
      publishedRows: persisted,
      skippedPending: pendingInScope,
      ignoredRows: ignored,
      warnings: warningsList
    };
  });

  let notified = 0;
  if (publishedRows.length > 0) {
    createAuditLog({
      schoolId,
      entityType: 'SubstitutionAssignment',
      entityId: leaveId,
      actionPerformed: 'PUBLISH_SUBSTITUTIONS',
      userName: actor?.name || actor?.email || 'Admin',
      userRole: actor?.systemRole || actor?.role || 'ADMIN',
      modifiedFields: {
        leaveId,
        publishedCount: publishedRows.length,
        substitutionIds: publishedRows.map((r) => r.id)
      }
    });

    notified = await sendGroupedSubstituteNotifications({
      schoolId,
      rows: publishedRows,
      actorUserId: actorId,
      mode: 'assigned'
    });
  }

  return {
    published: publishedRows.map((r) => formatSubstitutionDetailDto(r)),
    skippedPending: skippedPending.map((r) => formatSubstitutionRowDto(r)),
    ignored: ignoredRows.map((r) => formatSubstitutionRowDto(r)),
    notified,
    warnings
  };
}

/**
 * Lists strictly PUBLISHED substitution assignments assigned to the authenticated teaching staff member.
 * Ignores client-supplied teacherId/status/schoolId and never returns leave reasons or admin metrics.
 */
export async function getMyClasses(schoolId, actor = {}, query = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to fetch substitution schedule');
  }

  const profile = await resolveTeacherProfile(schoolId, actor);
  if (profile.staffType && profile.staffType !== 'teaching') {
    throw new ForbiddenError('Only active teaching staff members can view substitution classes');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const skip = (page - 1) * limit;
  const scope = query.scope ? String(query.scope).toLowerCase() : 'upcoming';
  const schoolToday = await getSchoolToday(schoolId);

  let dateFrom = query.dateFrom || null;
  let dateTo = query.dateTo || null;
  let sortOrder = 'asc';

  if (scope === 'history') {
    const yesterday = addDaysIso(schoolToday, -1);
    dateTo = dateTo && dateTo < yesterday ? dateTo : yesterday;
    sortOrder = 'desc';
  } else if (scope === 'all') {
    sortOrder = 'desc';
  } else {
    dateFrom = dateFrom || schoolToday;
  }

  const { total, items } = await substitutionRepository.findMyPublishedSubstitutions(schoolId, {
    substituteTeacherId: profile.id,
    dateFrom,
    dateTo,
    skip,
    take: limit,
    sortOrder
  });

  return {
    items: items.map((row) => ({
      id: row.id,
      date: row.date,
      periodNumber: row.periodNumber,
      startTime: row.startTime,
      endTime: row.endTime,
      className: row.class?.name || null,
      sectionName: row.section?.name || null,
      subjectName: row.subject?.name || null,
      subjectCode: row.subject?.code || null,
      originalTeacherName: row.absentTeacher?.name || null,
      status: row.status,
      seenAt: row.seenAt ? row.seenAt.toISOString() : null
    })),
    pagination: buildPaginationMetadata(total, page, limit)
  };
}

/**
 * Returns the count of upcoming PUBLISHED substitutions not yet seen by the authenticated teacher.
 */
export async function getMyUnseenCount(schoolId, actor = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to fetch substitution unseen count');
  }

  let profile = null;
  try {
    profile = await resolveTeacherProfile(schoolId, actor);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return { unseenCount: 0 };
    }
    throw err;
  }

  if (profile.staffType && profile.staffType !== 'teaching') {
    return { unseenCount: 0 };
  }

  const schoolToday = await getSchoolToday(schoolId);
  const unseenCount = await substitutionRepository.countMyUnseenSubstitutions(schoolId, {
    substituteTeacherId: profile.id,
    minDate: schoolToday
  });

  return { unseenCount };
}

/**
 * Marks the logged-in teacher's unseen PUBLISHED substitutions (filtered by optional ids or date) as seen,
 * and returns the updated unseenCount.
 */
export async function markMySubstitutionsSeen(schoolId, actor = {}, payload = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to mark substitutions seen');
  }

  const profile = await resolveTeacherProfile(schoolId, actor);
  if (profile.staffType && profile.staffType !== 'teaching') {
    throw new ForbiddenError('Only active teaching staff members can update substitution classes');
  }

  const ids = Array.isArray(payload?.ids) && payload.ids.length > 0 ? payload.ids : null;
  const date = payload?.date || null;
  const schoolToday = await getSchoolToday(schoolId);

  const result = await substitutionRepository.markMySubstitutionsSeen(schoolId, {
    substituteTeacherId: profile.id,
    minDate: schoolToday,
    ids,
    date,
    seenAt: new Date()
  });

  const unseenCount = await substitutionRepository.countMyUnseenSubstitutions(schoolId, {
    substituteTeacherId: profile.id,
    minDate: schoolToday
  });

  return {
    markedCount: result?.count ?? 0,
    unseenCount
  };
}

/**
 * Cancels a PENDING, ASSIGNED, or PUBLISHED substitution slot. Already-CANCELLED rows return 409.
 * Notifies the substitute teacher post-commit when cancelling a PUBLISHED slot.
 */
export async function cancelSubstitution(schoolId, id, payload = {}, actor = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to cancel substitution');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  assertSelectedYearWritable(yearScope);

  const actorId = actor?.id || actor?.userId || null;
  const trimmedReason = typeof payload.reason === 'string' && payload.reason.trim()
    ? payload.reason.trim()
    : null;

  const { updatedRow, wasPublished, oldSubstituteTeacherId } = await substitutionRepository.runTransaction(async (tx) => {
    await substitutionRepository.lockSubstitutionRowsAndLeaves(schoolId, [id], [], tx);

    const row = await substitutionRepository.findSubstitutionById(schoolId, id, tx);
    if (!row) {
      throw new AppError('Substitution assignment not found', 404, SUBSTITUTION_ERROR_CODES.NOT_FOUND);
    }
    if (row.status === 'CANCELLED') {
      throw new AppError(
        'Substitution assignment is already cancelled',
        409,
        SUBSTITUTION_ERROR_CODES.ROW_NOT_EDITABLE
      );
    }

    const cancelDateMap = await resolveDateYearMap(schoolId, [row.date], tx);
    const blockMsg = isYearWriteBlockedError(cancelDateMap.get(row.date));
    if (blockMsg) {
      throw new AppError(blockMsg, 409, SUBSTITUTION_ERROR_CODES.DATE_NOT_ASSIGNABLE);
    }
    if (typeof substitutionRepository.assertSubstitutionDateWritable === 'function') {
      await substitutionRepository.assertSubstitutionDateWritable(schoolId, row.date, tx);
    }

    const updated = await substitutionRepository.updateSubstitutionAssignment(
      schoolId,
      row.id,
      {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelReason: trimmedReason || 'Cancelled by admin'
      },
      tx
    );

    return {
      updatedRow: updated,
      wasPublished: row.status === 'PUBLISHED',
      oldSubstituteTeacherId: row.substituteTeacherId || null
    };
  });

  createAuditLog({
    schoolId,
    entityType: 'SubstitutionAssignment',
    entityId: updatedRow.id,
    actionPerformed: 'CANCEL_SUBSTITUTION',
    userName: actor?.name || actor?.email || 'Admin',
    userRole: actor?.systemRole || actor?.role || 'ADMIN',
    modifiedFields: {
      substitutionId: updatedRow.id,
      previousStatus: wasPublished ? 'PUBLISHED' : 'PENDING_OR_ASSIGNED',
      status: 'CANCELLED',
      cancelReason: updatedRow.cancelReason || null
    }
  });

  if (wasPublished && oldSubstituteTeacherId) {
    await sendGroupedSubstituteNotifications({
      schoolId,
      rows: [{ ...updatedRow, substituteTeacherId: oldSubstituteTeacherId }],
      actorUserId: actorId,
      mode: 'cancelled',
      reason: trimmedReason
    });
  }

  return formatSubstitutionDetailDto(updatedRow);
}

/**
 * Lists daily substitutions (non-CANCELLED by default) with computed SUBSTITUTE_ON_LEAVE warnings.
 */
export async function getDailySubstitutions(schoolId, query = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to fetch daily substitutions');
  }

  const date = query.date || (await getSchoolToday(schoolId));
  const rawStatus = query.status ? String(query.status).toUpperCase() : null;
  const status = rawStatus && rawStatus !== 'ALL' ? rawStatus : null;

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  if (yearScope.window && !isDateWithinWindow(date, yearScope.window)) {
    return {
      date,
      counts: buildEmptyCounts(),
      items: [],
      warnings: [],
      reason: 'DATE_OUTSIDE_SELECTED_YEAR',
      window: yearScope.window,
      ...(yearScope.includeYearContext ? { yearContext: yearScope.year, dateYear: null } : {})
    };
  }

  const rows = await substitutionRepository.findDailySubstitutions(schoolId, { date, status });
  const warningMap = await attachSubstituteOnLeaveWarnings(schoolId, rows);
  const counts = summarizeCountsFromRows(rows);

  const items = rows.map((row) =>
    formatSubstitutionDetailDto(row, {
      warnings: warningMap.get(row.id) || []
    })
  );

  const topWarnings = [];
  for (const row of rows) {
    const rw = warningMap.get(row.id) || [];
    for (const w of rw) {
      topWarnings.push({
        ...w,
        substitutionId: row.id,
        substituteTeacherId: row.substituteTeacherId,
        periodNumber: row.periodNumber
      });
    }
  }

  const dateYearMap = yearScope.includeYearContext ? await resolveDateYearMap(schoolId, [date]) : null;
  const dateYear = dateYearMap?.get(date) || null;

  return {
    date,
    counts,
    items,
    warnings: topWarnings,
    ...(yearScope.includeYearContext ? { yearContext: yearScope.year, dateYear } : {})
  };
}

/**
 * Lists paginated historical substitution records (including CANCELLED) with batch-resolved actor names.
 */
export async function getSubstitutionHistory(schoolId, query = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to fetch substitution history');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const rawStatus = query.status ? String(query.status).toUpperCase() : null;
  const statusFilter = rawStatus && rawStatus !== 'ALL' ? rawStatus : null;

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  const ranged = clampDateRange(query.dateFrom, query.dateTo, yearScope.window);

  if (ranged.empty) {
    return {
      items: [],
      pagination: buildPaginationMetadata(0, page, limit),
      reason: 'DATE_OUTSIDE_SELECTED_YEAR',
      window: yearScope.window,
      ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
    };
  }

  const { total, items } = await substitutionRepository.findSubstitutionHistory(schoolId, {
    dateFrom: ranged.dateFrom || null,
    dateTo: ranged.dateTo || null,
    status: statusFilter,
    absentTeacherId: query.absentTeacherId || null,
    substituteTeacherId: query.substituteTeacherId || null,
    leaveId: query.leaveId || null,
    skip,
    take: limit
  });

  const actorUserIds = [];
  for (const row of items) {
    if (row.assignedBy) actorUserIds.push(row.assignedBy);
    if (row.publishedBy) actorUserIds.push(row.publishedBy);
  }

  const [users, warningMap] = await Promise.all([
    substitutionRepository.findUsersByIds(schoolId, actorUserIds),
    attachSubstituteOnLeaveWarnings(schoolId, items)
  ]);

  const userNameMap = new Map();
  for (const u of users) {
    userNameMap.set(u.id, u.staffProfile?.name || u.email || null);
  }

  return {
    items: items.map((row) =>
      formatSubstitutionDetailDto(row, {
        assignedByName: row.assignedBy ? userNameMap.get(row.assignedBy) || null : null,
        publishedByName: row.publishedBy ? userNameMap.get(row.publishedBy) || null : null,
        warnings: warningMap.get(row.id) || []
      })
    ),
    pagination: buildPaginationMetadata(total, page, limit)
  };
}

/**
 * Returns DB-computed aggregate counts for the school's substitution workflow.
 */
export async function getSubstitutionSummary(schoolId, query = {}, yearOptions = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to fetch substitution summary');
  }

  const yearScope = await getSelectedYearScope(schoolId, yearOptions);
  const ranged = clampDateRange(query.dateFrom, query.dateTo, yearScope.window);

  if (ranged.empty) {
    return {
      dateFrom: ranged.dateFrom || null,
      dateTo: ranged.dateTo || null,
      approvedTeacherAbsences: 0,
      totalRows: 0,
      pending: 0,
      assigned: 0,
      published: 0,
      cancelled: 0,
      absencesWithUnassignedPeriods: 0,
      ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
    };
  }

  const {
    approvedTeacherAbsences,
    statusBuckets,
    absencesWithUnassignedPeriods
  } = await substitutionRepository.findSubstitutionSummaryData(schoolId, {
    dateFrom: ranged.dateFrom || null,
    dateTo: ranged.dateTo || null
  });

  const counts = summarizeCountsFromRows(statusBuckets);

  return {
    dateFrom: ranged.dateFrom || null,
    dateTo: ranged.dateTo || null,
    approvedTeacherAbsences,
    totalRows: counts.total,
    pending: counts.pending,
    assigned: counts.assigned,
    published: counts.published,
    cancelled: counts.cancelled,
    absencesWithUnassignedPeriods,
    ...(yearScope.includeYearContext ? { yearContext: yearScope.year } : {})
  };
}

