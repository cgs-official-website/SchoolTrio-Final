import * as substitutionRepository from './substitution.repository.js';
import { getDayOfWeekIso, isValidIsoDate } from '../../utils/date-range.js';

function formatOverlayRowDto(row) {
  return {
    id: row.id,
    date: row.date,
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
    status: 'PUBLISHED',
    seenAt: row.seenAt ? (row.seenAt instanceof Date ? row.seenAt.toISOString() : row.seenAt) : null,
    absentTeacherId: row.absentTeacherId,
    absentTeacherName: row.absentTeacher?.name || null,
    substituteTeacherId: row.substituteTeacherId,
    substituteTeacherName: row.substituteTeacher?.name || null
  };
}

/**
 * Fetches all valid PUBLISHED substitution overlay rows for one calendar date in a single batched query.
 * Enforces: status = PUBLISHED, matching schoolId & date, non-null substituteTeacherId,
 * and linked leaveApplication still in 'Approved' status. Never leaks leave reason/type.
 *
 * @param {Object} params
 * @param {string} params.schoolId
 * @param {string} params.date - YYYY-MM-DD
 * @param {string|null} [params.classId]
 * @param {Array<string>|null} [params.sectionIds]
 * @param {string|null} [params.teacherId]
 * @param {Array<{ classId: string, sectionId?: string|null }>|null} [params.classUnits]
 * @returns {Promise<{ date: string|null, dayOfWeek: number|null, rows: Array<Object> }>}
 */
export async function getPublishedOverlayForDate({
  schoolId,
  date,
  classId = null,
  sectionIds = null,
  teacherId = null,
  classUnits = null
}) {
  if (!schoolId || !date || !isValidIsoDate(date)) {
    return { date: date || null, dayOfWeek: null, rows: [] };
  }

  const dayOfWeek = getDayOfWeekIso(date);
  if (dayOfWeek === 0) {
    return { date, dayOfWeek: 0, rows: [] };
  }

  const rawRows = (await substitutionRepository.findPublishedOverlayRows({
    schoolId,
    date,
    classId,
    sectionIds,
    teacherId,
    classUnits
  })) || [];

  const validRows = rawRows
    .filter(
      (row) =>
        row &&
        row.status === 'PUBLISHED' &&
        row.schoolId === schoolId &&
        row.date === date &&
        Boolean(row.substituteTeacherId) &&
        row.leaveApplication?.status === 'Approved'
    )
    .map(formatOverlayRowDto);

  return {
    date,
    dayOfWeek,
    rows: validRows
  };
}

/**
 * Builds the sanitized substitution badge payload attached to a matched timetable period.
 */
export function buildSubstitutionOverlayPayload(row, role = null) {
  return {
    id: row.id,
    ...(role ? { role } : {}),
    status: 'PUBLISHED',
    date: row.date,
    originalTeacher: {
      id: row.absentTeacherId,
      name: row.absentTeacherName ?? row.absentTeacher?.name ?? null,
      onLeave: true
    },
    substituteTeacher: {
      id: row.substituteTeacherId,
      name: row.substituteTeacherName ?? row.substituteTeacher?.name ?? null
    }
  };
}

/**
 * Matches overlay rows to existing TimetablePeriod DTOs for `overlay.dayOfWeek`:
 *   1. Exact `timetablePeriodId` match first
 *   2. Snapshot fallback `(classId, sectionId || null, periodNumber)`
 * Never mutates input periods or persists anything. Only returns `unmatchedSubstitutions` when
 * `includeUnmatched` is explicitly enabled (Admin endpoints only).
 */
export function applyOverlayToPeriods({
  periods = [],
  overlay,
  includeUnmatched = false,
  roleResolver = null
}) {
  const cloned = periods.map((p) => ({ ...p }));

  if (!overlay || !overlay.dayOfWeek || !Array.isArray(overlay.rows) || overlay.rows.length === 0) {
    return {
      periods: cloned,
      matchedCount: 0,
      unmatchedSubstitutions: []
    };
  }

  const matchedPeriodIndices = new Set();
  const matchedRowIds = new Set();

  // Pass 1: exact timetablePeriodId match on the matching weekday
  for (const row of overlay.rows) {
    if (!row.timetablePeriodId) continue;
    const periodIdx = cloned.findIndex(
      (p, idx) =>
        !matchedPeriodIndices.has(idx) &&
        Number(p.dayOfWeek) === Number(overlay.dayOfWeek) &&
        p.id === row.timetablePeriodId
    );
    if (periodIdx !== -1) {
      matchedPeriodIndices.add(periodIdx);
      matchedRowIds.add(row.id);
      const role = typeof roleResolver === 'function' ? roleResolver(row, cloned[periodIdx]) : null;
      cloned[periodIdx].substitution = buildSubstitutionOverlayPayload(row, role);
    }
  }

  // Pass 2: snapshot fallback (classId, sectionId || null, periodNumber) on the matching weekday
  for (const row of overlay.rows) {
    if (matchedRowIds.has(row.id)) continue;
    const rowSectionId = row.sectionId || null;
    const periodIdx = cloned.findIndex(
      (p, idx) =>
        !matchedPeriodIndices.has(idx) &&
        Number(p.dayOfWeek) === Number(overlay.dayOfWeek) &&
        p.classId === row.classId &&
        (p.sectionId || null) === rowSectionId &&
        Number(p.periodNumber) === Number(row.periodNumber)
    );
    if (periodIdx !== -1) {
      matchedPeriodIndices.add(periodIdx);
      matchedRowIds.add(row.id);
      const role = typeof roleResolver === 'function' ? roleResolver(row, cloned[periodIdx]) : null;
      cloned[periodIdx].substitution = buildSubstitutionOverlayPayload(row, role);
    }
  }

  const unmatchedSubstitutions = includeUnmatched
    ? overlay.rows
        .filter((row) => !matchedRowIds.has(row.id))
        .map((row) => ({
          id: row.id,
          timetablePeriodId: row.timetablePeriodId || null,
          date: row.date,
          classId: row.classId,
          className: row.className || null,
          sectionId: row.sectionId || null,
          sectionName: row.sectionName || null,
          subjectId: row.subjectId || null,
          subjectName: row.subjectName || null,
          subjectCode: row.subjectCode || null,
          periodNumber: row.periodNumber,
          startTime: row.startTime,
          endTime: row.endTime,
          status: 'PUBLISHED',
          originalTeacher: {
            id: row.absentTeacherId,
            name: row.absentTeacherName ?? row.absentTeacher?.name ?? null,
            onLeave: true
          },
          substituteTeacher: {
            id: row.substituteTeacherId,
            name: row.substituteTeacherName ?? row.substituteTeacher?.name ?? null
          }
        }))
    : [];

  return {
    periods: cloned,
    matchedCount: matchedRowIds.size,
    unmatchedSubstitutions
  };
}
