import { findYearForDate, getYearPolicy } from '../academic-years/academic-year.service.js';
import { ConflictError, ValidationError } from '../../utils/app-error.js';

/**
 * Limits a date filter to the selected academic year.
 * yearScope is { startDate, endDate } as 'YYYY-MM-DD', or null when year filtering is off.
 * Returns { date, startDate, endDate, empty }. empty = nothing can match inside the year.
 */
export function limitToYear(yearScope, { date, startDate, endDate } = {}) {
  if (!yearScope) return { date, startDate, endDate, empty: false };
  const yearStart = yearScope.startDate;
  const yearEnd = yearScope.endDate;
  if (date) {
    return { date, startDate: undefined, endDate: undefined, empty: date < yearStart || date > yearEnd };
  }
  const start = startDate && startDate > yearStart ? startDate : yearStart;
  const end = endDate && endDate < yearEnd ? endDate : yearEnd;
  return { date: undefined, startDate: start, endDate: end, empty: start > end };
}

/** Moves a date inside the year (used for the dashboard day). */
export function clampDateToYear(yearScope, dateStr) {
  if (!yearScope) return dateStr;
  if (dateStr < yearScope.startDate) return yearScope.startDate;
  if (dateStr > yearScope.endDate) return yearScope.endDate;
  return dateStr;
}

/**
 * Marking, editing or deleting attendance needs a date that falls in an existing, open year.
 * Does nothing when "Filter Records by Academic Year" is off.
 */
export async function assertDateInOpenYear(schoolId, date) {
  const policy = await getYearPolicy(schoolId);
  if (!policy.scopingEnabled) return;
  const year = await findYearForDate(schoolId, date);
  if (!year) {
    throw new ValidationError(`No academic year covers ${date}. Create that academic year in Environment Setup first.`);
  }
  if (year.status === 'CLOSED') {
    throw new ConflictError(`Academic year ${year.label} is closed. Reopen it to make changes.`);
  }
}