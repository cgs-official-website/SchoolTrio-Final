export const MONTHS = ['April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December', 'January', 'February', 'March'];

// April to March, e.g. "2026-27"
export function academicYearOf(dateStr) {
  const d = dateStr ? new Date(dateStr) : new Date();
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${start}-${String(start + 1).slice(2)}`;
}

export function isSameFee(a, b) {
  if (a.month && b.month) return a.month === b.month && a.academicYear === b.academicYear;
  return (a.dueDate || '') === (b.dueDate || '');
}

export const periodOf = (customData, dueDate) => ({ ...(customData || {}), dueDate });