/**
 * Shared string-safe date helpers, status badge mappings, and error normalization
 * for the Substitution Timetable frontend views.
 * Never converts YYYY-MM-DD calendar strings via Date.toISOString() so dates never shift across timezones.
 */

export const SUBSTITUTION_STATUS_META = Object.freeze({
  NOT_GENERATED: {
    label: 'Not Generated',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
  },
  PENDING: {
    label: 'Pending',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
  },
  PARTIALLY_ASSIGNED: {
    label: 'Partially Assigned',
    badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800'
  },
  ASSIGNED: {
    label: 'Assigned',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800'
  },
  PUBLISHED: {
    label: 'Published',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
  },
  CANCELLED: {
    label: 'Cancelled',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
  }
});

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Returns local calendar today as "YYYY-MM-DD" without UTC conversion.
 */
export function getLocalTodayIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses a "YYYY-MM-DD" string safely using calendar parts only (no timezone offset drift).
 * Returns day-of-week label and formatted label like "Mon, 14 Dec 2026".
 */
export function formatIsoDateDisplay(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '-';
  const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  // Use Date.UTC solely to derive weekday of exact calendar tuple cleanly
  const utcDay = new Date(Date.UTC(year, monthIdx, day)).getUTCDay();
  const weekday = WEEKDAY_SHORT[utcDay] || '';
  const month = MONTH_SHORT[monthIdx] || match[2];
  return `${weekday}, ${String(day).padStart(2, '0')} ${month} ${year}`;
}

/**
 * Formats HH:mm 24-hour string into readable 12-hour format (e.g. "09:00 AM").
 */
export function formatTime12hr(time24) {
  if (!time24 || typeof time24 !== 'string') return '';
  const parts = time24.split(':');
  if (parts.length < 2) return time24;
  const hourNum = parseInt(parts[0], 10);
  if (Number.isNaN(hourNum)) return time24;
  const suffix = hourNum >= 12 ? 'PM' : 'AM';
  const hour12 = hourNum % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${parts[1]} ${suffix}`;
}

/**
 * Returns status badge metadata cleanly for any workflow status.
 */
export function getSubstitutionStatusMeta(status) {
  const key = String(status || '').trim().toUpperCase();
  return SUBSTITUTION_STATUS_META[key] || {
    label: status || 'Unknown',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
  };
}

const FRIENDLY_ERROR_MESSAGES = Object.freeze({
  REGULAR_CLASS_CONFLICT: 'Teacher already has a regular scheduled class in this slot.',
  SUBSTITUTION_CONFLICT: 'Teacher is already substituting another class in this slot.',
  SUBSTITUTE_ALREADY_BOOKED: 'This substitute teacher is already booked for this period.',
  WORKLOAD_EXCEEDED: 'Assigning this period would exceed the teacher’s maximum daily workload.',
  ON_APPROVED_LEAVE: 'Teacher is on an approved leave for this date.',
  IS_ABSENT_TEACHER: 'Cannot assign the absent teacher as their own substitute.',
  INACTIVE: 'Selected teacher account is inactive.',
  NOT_TEACHING: 'Selected staff member is not a teaching staff member.',
  NOT_IN_SCHOOL: 'Teacher record was not found in this school.',
  ROW_NOT_EDITABLE: 'This substitution row can no longer be edited in its current status.',
  LEAVE_NOT_APPROVED: 'Parent leave is not in Approved status.',
  DATE_IN_PAST: 'Cannot publish substitutions for dates in the past.',
  NO_SUBSTITUTE_ASSIGNED: 'Cannot publish a period without an assigned substitute.',
  OUTSIDE_ACADEMIC_YEAR: 'Outside any configured academic year calendar range.',
  TIMETABLE_NOT_PUBLISHED: 'Timetable has not been published for this academic year.',
  DATE_OUTSIDE_SELECTED_YEAR: 'Selected date falls outside the selected academic year.'
});

/**
 * Returns valid YYYY-MM-DD bounds for an AcademicYear object, or null when missing.
 */
export function getAcademicYearDateWindow(selectedYear) {
  if (!selectedYear || !selectedYear.startDate || !selectedYear.endDate) return null;
  const startDate = String(selectedYear.startDate).slice(0, 10);
  const endDate = String(selectedYear.endDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return null;
  return { startDate, endDate };
}

/**
 * Returns the default Daily Substitution date for the selected academic year:
 * - Current (or null): local today
 * - Non-current (Upcoming / Closed): the selected year's startDate (never defaults to today)
 */
export function getDefaultDailyDateForYear(selectedYear, todayIso = getLocalTodayIso()) {
  if (selectedYear && !selectedYear.isCurrent) {
    return getAcademicYearDateWindow(selectedYear)?.startDate || '';
  }
  return todayIso;
}

/**
 * Returns true if dateStr lies within [selectedYear.startDate, selectedYear.endDate], or when bounds are absent.
 */
export function isDateWithinYearWindow(dateStr, selectedYear) {
  const win = getAcademicYearDateWindow(selectedYear);
  if (!win || !dateStr) return true;
  return dateStr >= win.startDate && dateStr <= win.endDate;
}

export function getUpcomingYearSubstitutionMessage(yearLabel) {
  return `Substitutions can be assigned only after ${yearLabel || 'this academic year'} starts and its timetable is published`;
}

export function getOutOfWindowDateMessage(yearLabel) {
  return `No substitution data for ${yearLabel || 'selected academic year'}. Substitution starts once the year begins.`;
}

/**
 * Race-condition guard used by SubstitutionTimetable to ignore late responses
 * from an earlier request sequence, academic year, or daily date filter.
 */
export function shouldApplyYearScopedResponse({
  reqSeq,
  currentSeq,
  reqYearId = null,
  activeYearId = null,
  reqDate = undefined,
  activeDate = undefined
}) {
  if (reqSeq !== currentSeq) return false;
  if ((reqYearId || null) !== (activeYearId || null)) return false;
  if (reqDate !== undefined && reqDate !== activeDate) return false;
  return true;
}

/**
 * Resolves the Daily Substitution empty state strictly from selected year, chosen date, and backend payload.
 */
export function getDailySubstitutionEmptyState({ selectedYear = null, dailyDate = '', dailyData = null } = {}) {
  const outsideWindow =
    dailyData?.reason === 'DATE_OUTSIDE_SELECTED_YEAR' ||
    Boolean(dailyDate && !isDateWithinYearWindow(dailyDate, selectedYear));
  if (outsideWindow) {
    return {
      isEmpty: true,
      outsideWindow: true,
      title: getOutOfWindowDateMessage(selectedYear?.label),
      subtitle: formatIsoDateDisplay(dailyDate)
    };
  }
  if (!(dailyData?.items?.length)) {
    return {
      isEmpty: true,
      outsideWindow: false,
      title: selectedYear?.status === 'UPCOMING'
        ? getUpcomingYearSubstitutionMessage(selectedYear?.label)
        : 'No substitutions for this date',
      subtitle: formatIsoDateDisplay(dailyDate)
    };
  }
  return { isEmpty: false, outsideWindow: false, title: '', subtitle: '' };
}

/**
 * Maps a substitution error code + fallback message to a concise human-readable explanation.
 */
export function mapSubstitutionErrorCode(code, fallbackMessage = '') {
  if (code && FRIENDLY_ERROR_MESSAGES[code]) {
    return FRIENDLY_ERROR_MESSAGES[code];
  }
  return fallbackMessage || 'Unable to complete substitution action.';
}

/**
 * Normalizes an API/client error from substitution endpoints so components can consistently read:
 * - code: string
 * - message: string
 * - rowErrors: Record<substitutionId, { code, message }>
 */
export function normalizeSubstitutionError(err) {
  const code = err?.code || 'REQUEST_FAILED';
  const message = mapSubstitutionErrorCode(code, err?.message);
  const rowErrors = {};

  if (Array.isArray(err?.details)) {
    for (const item of err.details) {
      if (item?.substitutionId) {
        rowErrors[item.substitutionId] = {
          code: item.code || code,
          message: mapSubstitutionErrorCode(item.code || code, item.message)
        };
      }
    }
  }

  return {
    status: err?.status || 500,
    code,
    message,
    rowErrors
  };
}

/**
 * Converts available-teachers candidate hardBlock/warning codes into readable labels.
 */
export function formatCandidateReason(item) {
  if (!item) return '';
  if (item.message) return item.message;
  return mapSubstitutionErrorCode(item.code, item.code || '');
}

/**
 * Builds only changed/assigned draft entries for batch `POST /substitution/assign`.
 */
export function buildAssignPayloadFromDraft(rows = [], draftMap = {}, suggestedMap = {}) {
  const assignments = [];
  for (const row of rows) {
    if (!row?.id || row.status === 'PUBLISHED' || row.status === 'CANCELLED') continue;
    const draftTeacherId = draftMap[row.id];
    if (!draftTeacherId) continue;
    if (draftTeacherId === row.substituteTeacherId && row.status === 'ASSIGNED') continue;

    assignments.push({
      substitutionId: row.id,
      substituteTeacherId: draftTeacherId,
      useSuggestion: suggestedMap[row.id] === draftTeacherId
    });
  }
  return assignments;
}
