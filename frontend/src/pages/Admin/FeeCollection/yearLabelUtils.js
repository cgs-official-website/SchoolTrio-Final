/**
 * Derives accurate academic year classification and display labels from real status + dates
 * (never from list order).
 */
export function classifyAcademicYear(year, currentYear = null, todayStr = new Date().toISOString().slice(0, 10)) {
  if (!year) return 'CURRENT';
  if (year.isCurrent) return 'CURRENT';
  if (year.status === 'CLOSED') return 'CLOSED';
  if (year.status === 'UPCOMING') return 'UPCOMING';

  if (currentYear) {
    if (year.startDate && currentYear.startDate && year.startDate !== currentYear.startDate) {
      return year.startDate > currentYear.startDate ? 'UPCOMING' : 'PAST';
    }
    const cmp = String(year.label || '').localeCompare(String(currentYear.label || ''));
    if (cmp !== 0) return cmp > 0 ? 'UPCOMING' : 'PAST';
  }

  if (year.startDate && year.startDate > todayStr) return 'UPCOMING';
  return 'PAST';
}

export function yearStatusLabel(year, currentYear = null) {
  const kind = classifyAcademicYear(year, currentYear);
  if (kind === 'CURRENT') return 'Current';
  if (kind === 'UPCOMING') return 'Upcoming';
  if (kind === 'CLOSED') return 'Closed';
  return 'Past';
}

/**
 * Year-end Dues default pair:
 * From = selectedYear if it is not upcoming, else currentYear.
 * To = next chronological year after From.
 */
export function computeYearEndDefaultPair(years = [], selectedYear = null, currentYear = null) {
  const sortedYears = [...years].sort((a, b) =>
    String(a.startDate || a.label).localeCompare(String(b.startDate || b.label))
  );
  if (sortedYears.length === 0) return { fromId: '', toId: '' };

  const effectiveSelected = selectedYear || currentYear;
  const isSelUpcoming = classifyAcademicYear(effectiveSelected, currentYear) === 'UPCOMING';
  const fromCandidate = !isSelUpcoming ? effectiveSelected : (currentYear || sortedYears[0]);
  const fromIdx = fromCandidate ? sortedYears.findIndex((y) => y.id === fromCandidate.id) : 0;
  const resolvedFromIdx = fromIdx >= 0 ? fromIdx : 0;
  const fromYr = sortedYears[resolvedFromIdx] || null;
  const toYr =
    sortedYears[resolvedFromIdx + 1] ||
    sortedYears.find((y) => y.id !== fromYr?.id && classifyAcademicYear(y, currentYear) === 'UPCOMING') ||
    sortedYears.find((y) => y.id !== fromYr?.id) ||
    null;

  return { fromId: fromYr?.id || '', toId: toYr?.id || '' };
}
