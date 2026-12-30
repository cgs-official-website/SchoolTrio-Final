import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getLocalIsoDate, deriveTodayAttendanceView } from './AdminOverview.jsx';

const overviewSource = fs.readFileSync(
  path.resolve(__dirname, 'AdminOverview.jsx'),
  'utf8'
);

describe('AdminOverview Today Attendance Widget', () => {
  const today = '2026-12-29';

  it('formats local date as YYYY-MM-DD without UTC toISOString shift', () => {
    const halfPastMidnightLocal = new Date(2026, 11, 29, 0, 30, 0);
    expect(getLocalIsoDate(halfPastMidnightLocal)).toBe('2026-12-29');
  });

  it('shows not-marked state with "0 of Y sections marked" and never 0% when unmarked or null', () => {
    const viewNull = deriveTodayAttendanceView({
      loading: false,
      error: null,
      requestedDate: today,
      data: {
        date: today,
        classesTotal: 6,
        classesMarked: 0,
        schoolWide: { total: 0, present: 0, absent: 0, late: 0, percentage: null }
      }
    });
    expect(viewNull).toEqual({
      status: 'not_marked',
      classesMarked: 0,
      classesTotal: 6,
      sectionsLabel: '0 of 6 sections marked',
      message: 'Attendance not marked yet today'
    });

    const viewZeroMarked = deriveTodayAttendanceView({
      loading: false,
      error: null,
      requestedDate: today,
      data: {
        date: today,
        classesTotal: 4,
        classesMarked: 0,
        schoolWide: { total: 0, present: 0, absent: 0, late: 0, percentage: 0 }
      }
    });
    expect(viewZeroMarked.status).toBe('not_marked');
    expect(viewZeroMarked.sectionsLabel).toBe('0 of 4 sections marked');
  });

  it('shows partly-marked state with real percentage, counts, and marked-sections note', () => {
    const view = deriveTodayAttendanceView({
      loading: false,
      error: null,
      requestedDate: today,
      data: {
        date: today,
        classesTotal: 6,
        classesMarked: 2,
        schoolWide: { total: 50, present: 42, absent: 6, late: 2, percentage: 88 }
      }
    });

    expect(view).toEqual({
      status: 'partly_marked',
      percentage: 88,
      classesMarked: 2,
      classesTotal: 6,
      sectionsLabel: '2 of 6 sections marked',
      partialNote: 'Based on marked sections only',
      present: 42,
      absent: 6,
      late: 2
    });
  });

  it('shows fully-marked state without partial note and supports genuine 0% when all students in marked sections are absent', () => {
    const view = deriveTodayAttendanceView({
      loading: false,
      error: null,
      requestedDate: today,
      data: {
        date: today,
        classesTotal: 6,
        classesMarked: 6,
        schoolWide: { total: 195, present: 180, absent: 10, late: 5, percentage: 95 }
      }
    });

    expect(view).toEqual({
      status: 'fully_marked',
      percentage: 95,
      classesMarked: 6,
      classesTotal: 6,
      sectionsLabel: '6 of 6 sections marked',
      partialNote: null,
      present: 180,
      absent: 10,
      late: 5
    });

    const realZero = deriveTodayAttendanceView({
      loading: false,
      error: null,
      requestedDate: today,
      data: {
        date: today,
        classesTotal: 2,
        classesMarked: 2,
        schoolWide: { total: 20, present: 0, absent: 20, late: 0, percentage: 0 }
      }
    });
    expect(realZero.status).toBe('fully_marked');
    expect(realZero.percentage).toBe(0);
  });

  it('shows loading and request-failed error state cleanly without stale numbers', () => {
    expect(deriveTodayAttendanceView({ loading: true, error: null, data: null })).toEqual({
      status: 'loading'
    });

    expect(
      deriveTodayAttendanceView({
        loading: false,
        error: 'Network Error',
        requestedDate: today,
        data: null
      })
    ).toEqual({
      status: 'error',
      message: 'Unable to load attendance'
    });
  });

  it('detects when returned date differs from requested today (academic year limits)', () => {
    const view = deriveTodayAttendanceView({
      loading: false,
      error: null,
      requestedDate: today,
      data: {
        date: '2026-04-30',
        classesTotal: 5,
        classesMarked: 5,
        schoolWide: { total: 100, present: 95, absent: 5, late: 0, percentage: 95 }
      }
    });

    expect(view).toEqual({
      status: 'out_of_range',
      returnedDate: '2026-04-30',
      requestedDate: today,
      message: 'No attendance is available for today.'
    });
  });

  it('removes all hardcoded percentages/bars and wires API, Retry, Staff Not tracked, and refresh hooks', () => {
    expect(overviewSource).not.toContain('>85%<');
    expect(overviewSource).not.toContain('82% Present');
    expect(overviewSource).not.toContain('96% Present');
    expect(overviewSource).not.toContain('90% Present');
    expect(overviewSource).not.toContain("width: '82%'");
    expect(overviewSource).not.toContain("width: '96%'");
    expect(overviewSource).not.toContain("width: '90%'");

    expect(overviewSource).toContain("getAttendanceDashboardStats({ date: localDate, session: 'all' })");
    expect(overviewSource).toContain("if (!schoolId || !hasModule('attendance')) return;");
    expect(overviewSource).toContain("useLiveDataRefresh(fetchTodayAttendance, [fetchTodayAttendance], 'attendance')");
    expect(overviewSource).toContain('selectedYearId, fetchTodayAttendance');
    expect(overviewSource).toContain('Student Attendance');
    expect(overviewSource).toContain('Teaching Staff');
    expect(overviewSource).toContain('Non-Teaching Staff');
    expect(overviewSource).toContain('Not tracked');
    expect(overviewSource).toContain('Retry');
    expect(overviewSource).toContain('No attendance recorded for {upcomingYear.label} yet.');
  });
});

describe('AdminOverview Teaching Staff Count & Real Trends', () => {
  it('fetches teaching staff count using staffType: "teaching" and refetches on academic year change', () => {
    expect(overviewSource).toContain("listStaff({ limit: 1, staffType: 'teaching' })");
    expect(overviewSource).not.toContain('listStaff({ limit: 1 })');
    expect(overviewSource).toContain('res?.pagination?.total');
    expect(overviewSource).toContain('selectedYearId, fetchStaffCount');
  });

  it('removes hardcoded fake trend texts and renders trend block only when real trend is present', () => {
    expect(overviewSource).not.toContain('+12% from last month');
    expect(overviewSource).not.toContain('+2 new this month');
    expect(overviewSource).not.toContain('new this week');
    expect(overviewSource).toContain('{stat.trend && (');
  });
});
