import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  getLocalTodayIso,
  formatIsoDateDisplay,
  formatTime12hr,
  getSubstitutionStatusMeta,
  normalizeSubstitutionError,
  buildAssignPayloadFromDraft,
  getAcademicYearDateWindow,
  getDefaultDailyDateForYear,
  isDateWithinYearWindow,
  shouldApplyYearScopedResponse,
  getDailySubstitutionEmptyState
} from './substitutionUi.js';
import * as substitutionApi from '../api/substitution.js';
import * as timetablesApi from '../api/timetables.js';
import { apiClient, ApiError } from '../api/client.js';

vi.mock('../api/client.js', async () => {
  const actual = await vi.importActual('../api/client.js');
  return {
    ...actual,
    apiClient: vi.fn()
  };
});

describe('Phase 6 Substitution Frontend Utilities, API & Contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('String-safe date & status helpers', () => {
    it('formats YYYY-MM-DD calendar strings without timezone day shift', () => {
      expect(formatIsoDateDisplay('2026-12-14')).toBe('Mon, 14 Dec 2026');
      expect(formatIsoDateDisplay('2024-02-29')).toBe('Thu, 29 Feb 2024');
      expect(formatIsoDateDisplay('2026-01-01')).toBe('Thu, 01 Jan 2026');
      expect(formatIsoDateDisplay('')).toBe('-');

      const sampleLocal = new Date(2026, 11, 5, 23, 55, 0); // Local Dec 5
      expect(getLocalTodayIso(sampleLocal)).toBe('2026-12-05');
    });

    it('formats 24h times and maps all substitution workflow statuses', () => {
      expect(formatTime12hr('09:05')).toBe('09:05 AM');
      expect(formatTime12hr('14:30')).toBe('02:30 PM');

      expect(getSubstitutionStatusMeta('NOT_GENERATED').label).toBe('Not Generated');
      expect(getSubstitutionStatusMeta('PENDING').label).toBe('Pending');
      expect(getSubstitutionStatusMeta('PARTIALLY_ASSIGNED').label).toBe('Partially Assigned');
      expect(getSubstitutionStatusMeta('ASSIGNED').label).toBe('Assigned');
      expect(getSubstitutionStatusMeta('PUBLISHED').label).toBe('Published');
      expect(getSubstitutionStatusMeta('CANCELLED').label).toBe('Cancelled');
    });
  });

  describe('normalizeSubstitutionError & buildAssignPayloadFromDraft', () => {
    it('normalizes 409 error codes and extracts per-row details cleanly', () => {
      const apiErr = new ApiError('Conflict', 409, 'REGULAR_CLASS_CONFLICT', [
        { substitutionId: 'sub-1', code: 'REGULAR_CLASS_CONFLICT', message: 'Class overlap' },
        { substitutionId: 'sub-2', code: 'ON_APPROVED_LEAVE', message: 'On leave' }
      ]);

      const normalized = normalizeSubstitutionError(apiErr);
      expect(normalized.code).toBe('REGULAR_CLASS_CONFLICT');
      expect(normalized.rowErrors['sub-1'].code).toBe('REGULAR_CLASS_CONFLICT');
      expect(normalized.rowErrors['sub-2'].code).toBe('ON_APPROVED_LEAVE');
      expect(normalized.rowErrors['sub-2'].message).toContain('approved leave');
    });

    it('builds batch assign payload with only changed/assigned rows and accurate useSuggestion flag', () => {
      const rows = [
        { id: 'r1', status: 'PENDING', substituteTeacherId: null },
        { id: 'r2', status: 'ASSIGNED', substituteTeacherId: 't-same' },
        { id: 'r3', status: 'ASSIGNED', substituteTeacherId: 't-old' },
        { id: 'r4', status: 'PUBLISHED', substituteTeacherId: 't-pub' },
        { id: 'r5', status: 'PENDING', substituteTeacherId: null }
      ];
      const draftMap = {
        r1: 't-sug',
        r2: 't-same', // unchanged
        r3: 't-manual', // changed manually
        r4: 't-other' // published, ignored
      };
      const suggestedMap = {
        r1: 't-sug',
        r3: 't-sug-other'
      };

      const batch = buildAssignPayloadFromDraft(rows, draftMap, suggestedMap);
      expect(batch).toEqual([
        { substitutionId: 'r1', substituteTeacherId: 't-sug', useSuggestion: true },
        { substitutionId: 'r3', substituteTeacherId: 't-manual', useSuggestion: false }
      ]);
    });
  });

  describe('API wrappers (substitution.js & timetables.js)', () => {
    it('never sends teacherId or schoolId on getMySubstitutionClasses and passes date cleanly on timetables APIs', async () => {
      apiClient.mockResolvedValue({ success: true, data: [] });

      await substitutionApi.getMySubstitutionClasses({
        teacherId: 'spoof-id',
        schoolId: 'spoof-school',
        dateFrom: '2026-12-16',
        page: 1,
        limit: 20
      });
      expect(apiClient).toHaveBeenCalledWith(
        '/api/v1/substitution/my-classes?dateFrom=2026-12-16&page=1&limit=20',
        { method: 'GET' }
      );

      await timetablesApi.getClassTimetable('cls-1', { sectionId: 'sec-1', date: '2026-12-16' });
      expect(apiClient).toHaveBeenCalledWith(
        '/api/v1/timetables/classes/cls-1?sectionId=sec-1&date=2026-12-16',
        { method: 'GET' }
      );

      await timetablesApi.getClassTimetable('cls-1', { sectionId: 'sec-1' });
      expect(apiClient).toHaveBeenCalledWith(
        '/api/v1/timetables/classes/cls-1?sectionId=sec-1',
        { method: 'GET' }
      );

      await timetablesApi.getMyTimetable({ date: '2026-12-16' });
      expect(apiClient).toHaveBeenCalledWith('/api/v1/timetables/my-schedule?date=2026-12-16', { method: 'GET' });

      await timetablesApi.getMyTimetable();
      expect(apiClient).toHaveBeenCalledWith('/api/v1/timetables/my-schedule', { method: 'GET' });
    });

    it('throws normalized error with rowErrors when assignSubstitutions fails with 409', async () => {
      apiClient.mockRejectedValueOnce(
        new ApiError('Teacher busy', 409, 'WORKLOAD_EXCEEDED', [
          { substitutionId: 'sub-9', code: 'WORKLOAD_EXCEEDED', message: 'Limit reached' }
        ])
      );

      await expect(
        substitutionApi.assignSubstitutions({ assignments: [{ substitutionId: 'sub-9', substituteTeacherId: 't1' }] })
      ).rejects.toMatchObject({
        code: 'WORKLOAD_EXCEEDED',
        rowErrors: {
          'sub-9': expect.objectContaining({ code: 'WORKLOAD_EXCEEDED' })
        }
      });
    });
  });

  describe('Routing, security & UX safety invariants', () => {
    it('gates /admin/substitution behind requireAdminPanel + moduleKey timetables, exposes teacher route /teacher/substitutions, and avoids window dialogs/localStorage', () => {
      const appSrc = fs.readFileSync(path.resolve(__dirname, '../App.jsx'), 'utf8');
      const adminDashSrc = fs.readFileSync(path.resolve(__dirname, '../pages/AdminDashboard.jsx'), 'utf8');
      const teacherDashSrc = fs.readFileSync(path.resolve(__dirname, '../pages/TeacherDashboard.jsx'), 'utf8');
      const adminSubSrc = fs.readFileSync(path.resolve(__dirname, '../pages/Admin/SubstitutionTimetable.jsx'), 'utf8');
      const teacherSubSrc = fs.readFileSync(path.resolve(__dirname, '../pages/Teacher/MySubstitutionClasses.jsx'), 'utf8');

      expect(appSrc).toContain('path="substitution"');
      expect(appSrc).toContain('moduleKey="timetables" requireAdminPanel');
      expect(appSrc).toContain('path="substitutions"');
      expect(adminDashSrc).toContain("path: '/admin/substitution'");
      expect(adminDashSrc).toContain('requireAdminPanel: true');
      expect(teacherDashSrc).toContain("path: '/teacher/substitutions'");

      // No browser alert/confirm/prompt or localStorage business persistence
      expect(adminSubSrc).not.toMatch(/window\.(alert|confirm|prompt)\(/);
      expect(teacherSubSrc).not.toMatch(/window\.(alert|confirm|prompt)\(/);
      expect(adminSubSrc).not.toContain('localStorage');
      expect(teacherSubSrc).not.toContain('localStorage');

      expect(adminSubSrc).toContain('Assigned to this class (Staff Directory)');
      expect(adminSubSrc).toContain('Assigned Class');
      expect(adminSubSrc).toContain('Class Timetable');
      expect(adminSubSrc).toContain('Busy / Unavailable');
      expect(adminSubSrc).toContain('Hide busy');
      expect(adminSubSrc).toContain("notifyDataChanged('substitution')");
      expect(adminSubSrc).toContain("'SUBJECT_MISMATCH'");
      expect(adminSubSrc).toContain('filterSubstituteWarnings');
      expect(teacherSubSrc).toContain('useLiveDataRefresh');

      // Issue 1: TeacherTimetable fixed-height CSS grid & compact substitution card
      const teacherTtSrc = fs.readFileSync(path.resolve(__dirname, '../pages/Teacher/TeacherTimetable.jsx'), 'utf8');
      expect(teacherTtSrc).toContain('h-[104px] overflow-hidden');
      expect(teacherTtSrc).toContain('SUB · P');
      expect(teacherTtSrc).toContain('Original:');
      expect(teacherTtSrc).toContain('col-span-full');
      expect(teacherTtSrc).toContain('overflow-x-hidden');
      expect(teacherTtSrc).toContain('markMySubstitutionsSeen');

      // Issue 2: Admin Daily Substitution teacher name search & filtered counts
      expect(adminSubSrc).toContain('Search teacher name…');
      expect(adminSubSrc).toContain('debouncedDailySearch');
      expect(adminSubSrc).toContain('absentTeacherName');
      expect(adminSubSrc).toContain('substituteTeacherName');
      expect(adminSubSrc).toContain('No substitutions match');
      expect(adminSubSrc).toContain('filteredDailyCounts');

      // Issue 3: MySubstitutionClasses unseen dot, mark-seen & non-hanging loading guard
      expect(teacherSubSrc).toContain('markMySubstitutionsSeen');
      expect(teacherSubSrc).toContain('setModuleBadgeCount');
      expect(teacherSubSrc).toContain('refreshSubstitutionBadge');
      expect(teacherSubSrc).toContain('Unseen substitution');
      expect(teacherSubSrc).toContain('setLoading(false)');
    });
  });

  describe('Academic-Year Date Window, Reset & Stale Response Guards', () => {
    const currentYear = { id: 'yr-2627', label: '2026-2027', status: 'ACTIVE', isCurrent: true, startDate: '2026-06-01', endDate: '2027-04-30' };
    const upcomingYear = { id: 'yr-2728', label: '2027-2028', status: 'UPCOMING', isCurrent: false, startDate: '2027-06-01', endDate: '2028-04-30' };

    it('sets upcoming default date to year startDate (never today) and derives min/max window bounds', () => {
      expect(getAcademicYearDateWindow(upcomingYear)).toEqual({ startDate: '2027-06-01', endDate: '2028-04-30' });
      expect(getDefaultDailyDateForYear(upcomingYear, '2026-12-22')).toBe('2027-06-01');
      expect(getDefaultDailyDateForYear(currentYear, '2026-12-22')).toBe('2026-12-22');

      expect(isDateWithinYearWindow('2026-12-22', upcomingYear)).toBe(false);
      expect(isDateWithinYearWindow('2027-06-01', upcomingYear)).toBe(true);
      expect(isDateWithinYearWindow('2025-12-01', currentYear)).toBe(false);
    });

    it('ignores late in-flight responses from the previous academic year or stale date', () => {
      // Request fired on 2026-2027 resolves after switching to 2027-2028 -> rejected
      expect(
        shouldApplyYearScopedResponse({
          reqSeq: 1,
          currentSeq: 2,
          reqYearId: 'yr-2627',
          activeYearId: 'yr-2728',
          reqDate: '2026-12-22',
          activeDate: '2027-06-01'
        })
      ).toBe(false);

      // Even if seq happened to match, mismatched activeYearId or activeDate is ignored
      expect(
        shouldApplyYearScopedResponse({
          reqSeq: 2,
          currentSeq: 2,
          reqYearId: 'yr-2627',
          activeYearId: 'yr-2728',
          reqDate: '2026-12-22',
          activeDate: '2026-12-22'
        })
      ).toBe(false);

      // Matching current seq + activeYearId + activeDate is applied
      expect(
        shouldApplyYearScopedResponse({
          reqSeq: 2,
          currentSeq: 2,
          reqYearId: 'yr-2728',
          activeYearId: 'yr-2728',
          reqDate: '2027-06-01',
          activeDate: '2027-06-01'
        })
      ).toBe(true);
    });

    it('produces exact empty-state messages for upcoming year and out-of-window dates and wires min/max + year reset in SubstitutionTimetable.jsx', () => {
      const outMsg = getDailySubstitutionEmptyState({
        selectedYear: upcomingYear,
        dailyDate: '2026-12-22',
        dailyData: { reason: 'DATE_OUTSIDE_SELECTED_YEAR', items: [] }
      });
      expect(outMsg.isEmpty).toBe(true);
      expect(outMsg.outsideWindow).toBe(true);
      expect(outMsg.title).toBe('No substitution data for 2027-2028. Substitution starts once the year begins.');

      const upcomingMsg = getDailySubstitutionEmptyState({
        selectedYear: upcomingYear,
        dailyDate: '2027-06-01',
        dailyData: { items: [] }
      });
      expect(upcomingMsg.isEmpty).toBe(true);
      expect(upcomingMsg.outsideWindow).toBe(false);
      expect(upcomingMsg.title).toBe('Substitutions can be assigned only after 2027-2028 starts and its timetable is published');

      const adminSubSrc = fs.readFileSync(path.resolve(__dirname, '../pages/Admin/SubstitutionTimetable.jsx'), 'utf8');
      expect(adminSubSrc).toContain('min={yearWindow?.startDate || undefined}');
      expect(adminSubSrc).toContain('max={yearWindow?.endDate || undefined}');
      expect(adminSubSrc).toContain('getDefaultDailyDateForYear(selectedYear)');
      expect(adminSubSrc).toContain('shouldApplyYearScopedResponse');
      expect(adminSubSrc).toContain('getDailySubstitutionEmptyState');
      expect(adminSubSrc).toContain('getUpcomingYearSubstitutionMessage(selectedYear?.label)');
    });
  });
});
