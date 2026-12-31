import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

export interface PerformanceHistoryEntry {
  status?: string | null;
  remark?: string | null;
  by?: string | null;
  at?: string | null;
}

export const ATTENDANCE_LIMIT = 75;
export const SCORE_LIMIT = 50;

export const PERFORMANCE_SEVERITY: Record<string, number> = {
  excellent: 0,
  improving: 0,
  stable: 0,
  warning: 1,
  critical: 2,
};

function resolveAssessmentTimestamp(assessment: any): number | null {
  const raw = assessment?.date || assessment?.assessmentDate || assessment?.exam?.startDate || assessment?.createdAt;
  if (!raw) return null;
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Computes a student's overall grade/percentage and latest exam score.
 * Matches web PerformanceTracking.jsx:
 * - Last exam combines every subject sharing the latest examId, or without an examId,
 *   every assessment on the latest day.
 */
export function calculateStudentGrades(
  studentId: string,
  assessmentsData: any[],
  gradesMap: Record<string, Record<string, any>>
): { avgGrade: string; avgPerc: number | null; lastExamScore: string } {
  let totalObtained = 0;
  let totalMax = 0;
  let lastExamScore: string = '-';
  const scored: Array<{ assessment: any; time: number; marks: number; max: number }> = [];

  if (!Array.isArray(assessmentsData) || !gradesMap || typeof gradesMap !== 'object') {
    return { avgGrade: '-', avgPerc: null, lastExamScore: '-' };
  }

  assessmentsData.forEach((assessment) => {
    if (!assessment || !assessment.id) return;
    const assessmentGrades = gradesMap[assessment.id];
    if (!assessmentGrades || !Object.prototype.hasOwnProperty.call(assessmentGrades, studentId)) return;

    const rawEntry = assessmentGrades[studentId];
    if (rawEntry === null || rawEntry === undefined || rawEntry === '') return;

    const isObj = typeof rawEntry === 'object';
    if (isObj && (rawEntry.isAbsent || rawEntry.isExempt)) return;

    const numGrade = Number(isObj ? rawEntry.marksObtained : rawEntry);
    const numTotal = Number(assessment.totalMarks || assessment.maxMarks || 100);
    if (!Number.isFinite(numGrade) || !Number.isFinite(numTotal) || numTotal <= 0) return;

    totalObtained += numGrade;
    totalMax += numTotal;
    scored.push({
      assessment,
      time: resolveAssessmentTimestamp(assessment) || 0,
      marks: numGrade,
      max: numTotal,
    });
  });

  if (scored.length > 0) {
    const latest = scored.reduce((best, x) =>
      x.time > best.time ||
      (x.time === best.time && String(x.assessment.id).localeCompare(String(best.assessment.id)) > 0)
        ? x
        : best
    );
    const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
    const sameExam = scored.filter((x) =>
      latest.assessment.examId
        ? x.assessment.examId === latest.assessment.examId
        : !x.assessment.examId && dayOf(x.time) === dayOf(latest.time)
    );
    const marks = sameExam.reduce((sum, x) => sum + x.marks, 0);
    const max = sameExam.reduce((sum, x) => sum + x.max, 0);
    if (max > 0) {
      lastExamScore = `${Math.round((marks / max) * 100)}%`;
    }
  }

  const avgPerc = totalMax > 0 ? (totalObtained / totalMax) * 100 : null;
  let avgGrade = '-';
  if (avgPerc !== null) {
    if (avgPerc >= 90) avgGrade = 'A+';
    else if (avgPerc >= 80) avgGrade = 'A';
    else if (avgPerc >= 70) avgGrade = 'B';
    else if (avgPerc >= 60) avgGrade = 'C';
    else if (avgPerc >= 50) avgGrade = 'D';
    else avgGrade = 'F';
  }

  return { avgGrade, avgPerc, lastExamScore };
}

/**
 * Suggests a status from attendance and overall score: one limit missed = warning, both = critical.
 * Returns null when nothing is low. The teacher always makes the final choice.
 */
export function suggestStatus(
  attendancePerc: number | null,
  avgPerc: number | null
): { status: 'warning' | 'critical'; reason: string } | null {
  const reasons: string[] = [];
  if (attendancePerc !== null && attendancePerc < ATTENDANCE_LIMIT) {
    reasons.push(`Attendance ${attendancePerc}% (below ${ATTENDANCE_LIMIT}%)`);
  }
  if (avgPerc !== null && avgPerc < SCORE_LIMIT) {
    reasons.push(`Overall score ${Math.floor(avgPerc * 10) / 10}% (below ${SCORE_LIMIT}%)`);
  }
  if (reasons.length === 0) return null;
  return { status: reasons.length === 2 ? 'critical' : 'warning', reason: reasons.join(', ') };
}

export function canShowSuggestedStatus(
  currentStatus: string | null | undefined,
  hint: { status: 'warning' | 'critical'; reason: string } | null
): boolean {
  if (!hint) return false;
  const key = String(currentStatus || '').toLowerCase();
  return (PERFORMANCE_SEVERITY[key] ?? 0) < PERFORMANCE_SEVERITY[hint.status];
}

/**
 * Loads every page of attendance sessions, so a full year is counted and not just the latest 100.
 */
export async function fetchAllAttendanceSessions(
  query: Record<string, any>,
  fetchPage: (params: Record<string, any>) => Promise<any>
): Promise<any[]> {
  let all: any[] = [];
  const limit = 100;
  for (let page = 1; page <= 50; page++) {
    const res = await fetchPage({ ...query, page, limit });
    const items = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    all = all.concat(items);
    const totalPages = res?.pagination?.totalPages;
    if (typeof totalPages === 'number' ? page >= totalPages : items.length < limit) break;
  }
  return all;
}

export function formatPerformanceDate(raw?: string | null): string {
  if (!raw) return 'Earlier';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? 'Earlier' : d.toLocaleDateString('en-GB');
}

export function formatPerformanceMeta(entry?: { by?: string | null; at?: string | null }): string {
  return [entry?.by, formatPerformanceDate(entry?.at)].filter(Boolean).join(', ');
}

interface PerformanceHistoryProps {
  history?: PerformanceHistoryEntry[] | null;
  isDarkMode?: boolean;
  compact?: boolean;
}

/** Newest-first list of a student's status changes, shared by teacher and parent screens. */
export function PerformanceHistory({
  history = [],
  isDarkMode = false,
  compact = false,
}: PerformanceHistoryProps) {
  if (!Array.isArray(history) || history.length === 0) return null;

  const entries = [...history].reverse();

  return (
    <View style={[styles.list, compact && styles.listCompact]}>
      {entries.map((entry, index) => {
        const statusLabel = String(entry?.status || 'Updated');
        const prettyStatus = statusLabel.charAt(0).toUpperCase() + statusLabel.slice(1);
        const remarkText = entry?.remark ? String(entry.remark).trim() : '';

        return (
          <View
            key={`${entry?.at || 'earlier'}-${index}`}
            style={[
              styles.item,
              { borderLeftColor: isDarkMode ? '#334155' : '#E2E8F0' },
            ]}>
            <Text style={[styles.status, isDarkMode && styles.statusDark]}>
              {prettyStatus}
            </Text>
            {remarkText ? (
              <Text style={[styles.remark, isDarkMode && styles.remarkDark]}>
                {remarkText}
              </Text>
            ) : null}
            <Text style={[styles.meta, isDarkMode && styles.metaDark]}>
              {formatPerformanceMeta(entry)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 10,
  },
  listCompact: {
    gap: 8,
  },
  item: {
    borderLeftWidth: 2,
    paddingLeft: 10,
  },
  status: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0F172A',
  },
  statusDark: {
    color: '#FFFFFF',
  },
  remark: {
    fontSize: 12,
    color: '#475569',
    marginTop: 2,
    lineHeight: 17,
  },
  remarkDark: {
    color: '#CBD5E1',
  },
  meta: {
    fontSize: 10,
    color: '#94A3B8',
    marginTop: 2,
  },
  metaDark: {
    color: '#64748B',
  },
});

export default PerformanceHistory;
