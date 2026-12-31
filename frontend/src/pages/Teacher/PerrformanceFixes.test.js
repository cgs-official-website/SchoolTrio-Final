import { describe, it, expect, vi } from 'vitest';
import { calculateStudentGrades, fetchAllAttendanceSessions, suggestStatus } from './PerformanceTracking.jsx';

describe('performance fixes', () => {
    it('combines all subjects of the latest exam and ignores older exams', () => {
        const assessments = [
            { id: 'old', examId: 'e1', totalMarks: 100, date: '2026-09-01' },
            { id: 'maths', examId: 'e2', totalMarks: 100, date: '2026-12-01' },
            { id: 'english', examId: 'e2', totalMarks: 50, date: '2026-12-03' }
        ];
        const grades = { old: { s: 10 }, maths: { s: 80 }, english: { s: 25 } };
        expect(calculateStudentGrades('s', assessments, grades).lastExamScore).toBe('70%');
    });

    it('loads every page of attendance sessions', async () => {
        const fetchFn = vi.fn(async ({ page }) => ({ data: [{ id: page }], pagination: { totalPages: 3 } }));
        const all = await fetchAllAttendanceSessions({ classId: 'c' }, fetchFn);
        expect(all).toHaveLength(3);
    });

    it('suggests a status only when a limit is missed', () => {
        expect(suggestStatus(86, 56)).toBeNull();
        expect(suggestStatus(58, 56).status).toBe('warning');
        expect(suggestStatus(58, 40).status).toBe('critical');
        expect(suggestStatus(null, null)).toBeNull();
    });
});
