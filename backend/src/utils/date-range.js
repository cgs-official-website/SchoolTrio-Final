import { AppError } from './app-error.js';

export const MAX_SUBSTITUTION_RANGE_DAYS = 90;
const MS_PER_DAY = 86400000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses and validates a strict calendar "YYYY-MM-DD" string in UTC.
 * Rejects impossible calendar dates such as 2026-02-29 or 2026-04-31.
 *
 * @param {string} dateStr
 * @returns {{ year: number, month: number, day: number, utcMs: number } | null}
 */
export function parseIsoDateParts(dateStr) {
  if (typeof dateStr !== 'string' || !ISO_DATE_RE.test(dateStr)) {
    return null;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const utcMs = Date.UTC(year, month - 1, day);
  const dt = new Date(utcMs);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, utcMs };
}

/**
 * @param {string} dateStr
 * @returns {boolean}
 */
export function isValidIsoDate(dateStr) {
  return parseIsoDateParts(dateStr) !== null;
}

/**
 * Adds a signed integer number of calendar days to a "YYYY-MM-DD" string using pure UTC arithmetic.
 *
 * @param {string} dateStr
 * @param {number} days
 * @returns {string}
 */
export function addDaysIso(dateStr, days) {
  const parsed = parseIsoDateParts(dateStr);
  if (!parsed) {
    throw new AppError(`Invalid calendar date: '${dateStr}'`, 422, 'VALIDATION_ERROR');
  }
  const next = new Date(parsed.utcMs + days * MS_PER_DAY);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, '0');
  const d = String(next.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the day of week for a "YYYY-MM-DD" string using pure UTC date math:
 * 0 = Sunday, 1 = Monday, ..., 6 = Saturday (matching TimetablePeriod.dayOfWeek 1..6).
 *
 * @param {string} dateStr
 * @returns {number}
 */
export function getDayOfWeekIso(dateStr) {
  const parsed = parseIsoDateParts(dateStr);
  if (!parsed) {
    throw new AppError(`Invalid calendar date: '${dateStr}'`, 422, 'VALIDATION_ERROR');
  }
  return new Date(parsed.utcMs).getUTCDay();
}

/**
 * @param {string} dateStr
 * @returns {boolean}
 */
export function isSundayIso(dateStr) {
  return getDayOfWeekIso(dateStr) === 0;
}

/**
 * Returns the Monday..Saturday inclusive week bounds ("YYYY-MM-DD") containing `dateStr`.
 * Consistent with TimetablePeriod.dayOfWeek (1=Mon..6=Sat).
 *
 * @param {string} dateStr
 * @returns {{ weekStart: string, weekEnd: string }}
 */
export function getWeekBoundsMonToSat(dateStr) {
  const dow = getDayOfWeekIso(dateStr);
  const offsetToMonday = dow === 0 ? -6 : 1 - dow;
  const weekStart = addDaysIso(dateStr, offsetToMonday);
  const weekEnd = addDaysIso(weekStart, 5);
  return { weekStart, weekEnd };
}

/**
 * Returns inclusive calendar day count between startDate and endDate ("YYYY-MM-DD").
 *
 * @param {string} startDate
 * @param {string} endDate
 * @returns {number}
 */
export function countCalendarDaysInclusive(startDate, endDate) {
  const start = parseIsoDateParts(startDate);
  const end = parseIsoDateParts(endDate);
  if (!start || !end) {
    throw new AppError('Leave dates must be valid YYYY-MM-DD calendar dates', 422, 'VALIDATION_ERROR');
  }
  return Math.round((end.utcMs - start.utcMs) / MS_PER_DAY) + 1;
}

/**
 * Expands an inclusive [startDate, endDate] range of "YYYY-MM-DD" strings, enforcing validity,
 * startDate <= endDate, and the configured maximum range cap (default 90 days).
 *
 * @param {string} startDate
 * @param {string} endDate
 * @param {number} [maxDays=MAX_SUBSTITUTION_RANGE_DAYS]
 * @returns {string[]}
 */
export function expandIsoDateRange(startDate, endDate, maxDays = MAX_SUBSTITUTION_RANGE_DAYS) {
  const start = parseIsoDateParts(startDate);
  const end = parseIsoDateParts(endDate);
  if (!start || !end) {
    throw new AppError('Leave startDate and endDate must be valid YYYY-MM-DD calendar dates', 422, 'VALIDATION_ERROR');
  }
  if (end.utcMs < start.utcMs) {
    throw new AppError('Leave endDate cannot be earlier than startDate', 422, 'VALIDATION_ERROR');
  }

  const totalDays = Math.round((end.utcMs - start.utcMs) / MS_PER_DAY) + 1;
  if (totalDays > maxDays) {
    throw new AppError(
      `Leave date range exceeds maximum supported length of ${maxDays} days (got ${totalDays} days)`,
      422,
      'VALIDATION_ERROR'
    );
  }

  const dates = [];
  for (let i = 0; i < totalDays; i += 1) {
    const dt = new Date(start.utcMs + i * MS_PER_DAY);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
  }
  return dates;
}
