import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import {
  PerformanceHistory,
  calculateStudentGrades,
  canShowSuggestedStatus,
  fetchAllAttendanceSessions,
  formatPerformanceDate,
  suggestStatus,
} from '../src/components/PerformanceHistory';

describe('PerformanceHistory helpers and component', () => {
  it('combines all subjects of the latest exam and ignores older exams', () => {
    const assessments = [
      { id: 'old', examId: 'e1', totalMarks: 100, date: '2026-09-01' },
      { id: 'maths', examId: 'e2', totalMarks: 100, date: '2026-12-01' },
      { id: 'english', examId: 'e2', totalMarks: 50, date: '2026-12-03' },
    ];
    const grades = { old: { s: 10 }, maths: { s: 80 }, english: { s: 25 } };
    expect(calculateStudentGrades('s', assessments, grades).lastExamScore).toBe('70%');
  });

  it('averages all assessments of the latest day regardless of array order', () => {
    const assessments = [
      { id: 'assessment-alpha', totalMarks: 100, date: '2026-03-15' },
      { id: 'assessment-zeta', totalMarks: 100, date: '2026-03-15' },
    ];
    const grades = {
      'assessment-alpha': { s: 70 },
      'assessment-zeta': { s: 90 },
    };
    expect(calculateStudentGrades('s', assessments, grades).lastExamScore).toBe('80%');
    expect(calculateStudentGrades('s', [...assessments].reverse(), grades).lastExamScore).toBe('80%');
  });

  it('handles object grade entries, absent/exempt, and legitimate zero scores', () => {
    const assessments = [
      { id: 'a1', totalMarks: 100, date: '2026-05-01' },
      { id: 'a2', totalMarks: 100, date: '2026-05-02' },
      { id: 'a3', totalMarks: 100, date: '2026-05-03' },
    ];
    const grades = {
      a1: { s: { isAbsent: false, isExempt: false, marksObtained: 0 } },
      a2: { s: { isAbsent: true, isExempt: false, marksObtained: null } },
      a3: { s: { isAbsent: false, isExempt: true, marksObtained: null } },
    };
    const res = calculateStudentGrades('s', assessments, grades);
    expect(res.avgPerc).toBe(0);
    expect(res.avgGrade).toBe('F');
    expect(res.lastExamScore).toBe('0%');
  });

  it('loads every page of attendance sessions', async () => {
    const fetchPage = jest.fn(async ({ page }: Record<string, any>) => ({
      data: [{ id: page }],
      pagination: { totalPages: 3 },
    }));
    const all = await fetchAllAttendanceSessions({ classId: 'c1' }, fetchPage);
    expect(all).toHaveLength(3);
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it('stops paginating when a partial page is returned without pagination metadata', async () => {
    const fetchPage = jest
      .fn()
      .mockResolvedValueOnce({ data: Array.from({ length: 100 }, (_, i) => ({ id: i })) })
      .mockResolvedValueOnce({ data: [{ id: 101 }] });
    const all = await fetchAllAttendanceSessions({ classId: 'c1' }, fetchPage);
    expect(all).toHaveLength(101);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('suggests warning or critical only when limits are missed', () => {
    expect(suggestStatus(86, 56)).toBeNull();
    expect(suggestStatus(58, 56)).toEqual({
      status: 'warning',
      reason: 'Attendance 58% (below 75%)',
    });
    expect(suggestStatus(58, 40.98)).toEqual({
      status: 'critical',
      reason: 'Attendance 58% (below 75%), Overall score 40.9% (below 50%)',
    });
    expect(suggestStatus(null, null)).toBeNull();
  });

  it('only shows suggestion when current status severity is lower than suggested', () => {
    const warning = suggestStatus(60, 80);
    const critical = suggestStatus(60, 40);
    expect(canShowSuggestedStatus('', warning)).toBe(true);
    expect(canShowSuggestedStatus('stable', warning)).toBe(true);
    expect(canShowSuggestedStatus('warning', warning)).toBe(false);
    expect(canShowSuggestedStatus('critical', warning)).toBe(false);
    expect(canShowSuggestedStatus('warning', critical)).toBe(true);
    expect(canShowSuggestedStatus('critical', critical)).toBe(false);
  });

  it('renders PerformanceHistory newest-first with remark and fallback date', () => {
    const history = [
      { status: 'stable', remark: null, by: 'Ms. Rao', at: null },
      { status: 'warning', remark: 'Low attendance', by: 'Mr. Das', at: '2026-12-30T10:00:00.000Z' },
    ];
    let tree!: ReactTestRenderer.ReactTestRenderer;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(<PerformanceHistory history={history} />);
    });
    const textValues = tree.root
      .findAll((node) => String(node.type) === 'Text' && typeof node.props.children === 'string')
      .map((node) => node.props.children);
    expect(textValues).toEqual([
      'Warning',
      'Low attendance',
      `Mr. Das, ${formatPerformanceDate('2026-12-30T10:00:00.000Z')}`,
      'Stable',
      'Ms. Rao, Earlier',
    ]);
  });
});
