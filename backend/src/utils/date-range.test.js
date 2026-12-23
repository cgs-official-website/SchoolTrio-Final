import { describe, it, expect } from 'vitest';
import {
  MAX_SUBSTITUTION_RANGE_DAYS,
  addDaysIso,
  countCalendarDaysInclusive,
  expandIsoDateRange,
  getDayOfWeekIso,
  getWeekBoundsMonToSat,
  isSundayIso,
  isValidIsoDate
} from './date-range.js';

describe('date-range pure UTC utilities', () => {
  it('validates strict calendar dates including leap days and rejects impossible dates', () => {
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-04-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('not-a-date')).toBe(false);
  });

  it('maps weekdays accurately (Mon=1..Sat=6, Sun=0) with zero timezone drift', () => {
    // 2026-12-14 is Monday .. 2026-12-20 is Sunday
    expect(getDayOfWeekIso('2026-12-14')).toBe(1);
    expect(getDayOfWeekIso('2026-12-15')).toBe(2);
    expect(getDayOfWeekIso('2026-12-16')).toBe(3);
    expect(getDayOfWeekIso('2026-12-17')).toBe(4);
    expect(getDayOfWeekIso('2026-12-18')).toBe(5);
    expect(getDayOfWeekIso('2026-12-19')).toBe(6);
    expect(getDayOfWeekIso('2026-12-20')).toBe(0);
    expect(isSundayIso('2026-12-20')).toBe(true);
    expect(isSundayIso('2026-12-19')).toBe(false);
  });

  it('handles month, year, and leap-day boundaries cleanly', () => {
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(expandIsoDateRange('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02'
    ]);
    expect(expandIsoDateRange('2024-02-28', '2024-03-01')).toEqual([
      '2024-02-28',
      '2024-02-29',
      '2024-03-01'
    ]);
    expect(countCalendarDaysInclusive('2024-02-28', '2024-03-01')).toBe(3);
  });

  it('rejects reversed ranges and enforces the 90-day range cap', () => {
    expect(() => expandIsoDateRange('2026-12-20', '2026-12-18')).toThrow(
      'endDate cannot be earlier than startDate'
    );

    // Exactly 90 days succeeds
    const day90 = addDaysIso('2026-01-01', MAX_SUBSTITUTION_RANGE_DAYS - 1);
    expect(expandIsoDateRange('2026-01-01', day90)).toHaveLength(MAX_SUBSTITUTION_RANGE_DAYS);

    // 91 days fails
    const day91 = addDaysIso('2026-01-01', MAX_SUBSTITUTION_RANGE_DAYS);
    expect(() => expandIsoDateRange('2026-01-01', day91)).toThrow(
      `maximum supported length of ${MAX_SUBSTITUTION_RANGE_DAYS} days`
    );
  });

  it('computes Monday..Saturday week bounds for any day of week', () => {
    // Week 2026-12-14 (Mon) .. 2026-12-19 (Sat), Sunday 2026-12-20
    expect(getWeekBoundsMonToSat('2026-12-14')).toEqual({ weekStart: '2026-12-14', weekEnd: '2026-12-19' });
    expect(getWeekBoundsMonToSat('2026-12-16')).toEqual({ weekStart: '2026-12-14', weekEnd: '2026-12-19' });
    expect(getWeekBoundsMonToSat('2026-12-19')).toEqual({ weekStart: '2026-12-14', weekEnd: '2026-12-19' });
    expect(getWeekBoundsMonToSat('2026-12-20')).toEqual({ weekStart: '2026-12-14', weekEnd: '2026-12-19' });
  });
});
