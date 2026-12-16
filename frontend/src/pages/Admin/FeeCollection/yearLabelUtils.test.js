import { describe, it, expect } from 'vitest';
import { classifyAcademicYear, yearStatusLabel, computeYearEndDefaultPair } from './yearLabelUtils';

const y2526 = { id: 'y25', label: '2025-2026', startDate: '2025-06-01', endDate: '2026-04-30', status: 'CLOSED', isCurrent: false };
const y2627 = { id: 'y26', label: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', status: 'ACTIVE', isCurrent: true };
const y2728Active = { id: 'y27', label: '2027-2028', startDate: '2027-06-01', endDate: '2028-04-30', status: 'ACTIVE', isCurrent: false };
const y2728Upcoming = { id: 'y27u', label: '2027-2028', startDate: '2027-06-01', endDate: '2028-04-30', status: 'UPCOMING', isCurrent: false };
const y2526OpenPast = { id: 'y25o', label: '2025-2026', startDate: '2025-06-01', endDate: '2026-04-30', status: 'ACTIVE', isCurrent: false };

describe('Collection academic year labels & classification', () => {
  it('classifies Current, Upcoming (even if DB status is ACTIVE), Closed, and Past from real status and dates', () => {
    expect(classifyAcademicYear(y2627, y2627)).toBe('CURRENT');
    expect(yearStatusLabel(y2627, y2627)).toBe('Current');

    expect(classifyAcademicYear(y2728Active, y2627)).toBe('UPCOMING');
    expect(yearStatusLabel(y2728Active, y2627)).toBe('Upcoming');

    expect(classifyAcademicYear(y2728Upcoming, y2627)).toBe('UPCOMING');
    expect(yearStatusLabel(y2728Upcoming, y2627)).toBe('Upcoming');

    expect(classifyAcademicYear(y2526, y2627)).toBe('CLOSED');
    expect(yearStatusLabel(y2526, y2627)).toBe('Closed');

    expect(classifyAcademicYear(y2526OpenPast, y2627)).toBe('PAST');
    expect(yearStatusLabel(y2526OpenPast, y2627)).toBe('Past');
  });

  it('never depends on list order when resolving year labels', () => {
    const reversedList = [y2728Active, y2627, y2526];
    const labels = reversedList.map((y) => `${y.label} (${yearStatusLabel(y, y2627)})`);
    expect(labels).toEqual([
      '2027-2028 (Upcoming)',
      '2026-2027 (Current)',
      '2025-2026 (Closed)'
    ]);
  });

  it('Year-end Dues defaults follow header selectedYear: selected if not upcoming else currentYear, To = next year', () => {
    const allYears = [y2728Active, y2526, y2627];
    // Header selected 2027-2028 (upcoming) -> From defaults to 2026-2027 (current), To = 2027-2028
    expect(computeYearEndDefaultPair(allYears, y2728Active, y2627)).toEqual({
      fromId: y2627.id,
      toId: y2728Active.id
    });
    // Header selected 2026-2027 (current) -> From = 2026-2027, To = 2027-2028
    expect(computeYearEndDefaultPair(allYears, y2627, y2627)).toEqual({
      fromId: y2627.id,
      toId: y2728Active.id
    });
    // Header selected 2025-2026 (closed/past, not upcoming) -> From = 2025-2026, To = 2026-2027
    expect(computeYearEndDefaultPair(allYears, y2526, y2627)).toEqual({
      fromId: y2526.id,
      toId: y2627.id
    });
  });
});
