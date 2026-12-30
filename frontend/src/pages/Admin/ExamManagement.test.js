import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  fetchAllClasses,
  buildExamClassSectionOptions,
  filterExamsByClassUnit,
  getExamsForReportUnit,
  getExamClassSectionLabel
} from './ExamManagement.jsx';

const examManagementSource = fs.readFileSync(
  path.resolve(__dirname, 'ExamManagement.jsx'),
  'utf8'
);

describe('ExamManagement Class Dropdowns, Filtering & Pagination', () => {
  const sampleClasses = [
    {
      id: 'cls-4',
      name: 'IV',
      sections: [
        { id: 'sec-4a', name: 'A' },
        { id: 'sec-4b', name: 'B' }
      ]
    },
    {
      id: 'cls-ukg',
      name: 'UKG',
      sections: []
    }
  ];

  const flattened = buildExamClassSectionOptions(sampleClasses);

  it('calls listClasses({ limit: 100 }) and loads subsequent pages when pagination indicates more', async () => {
    const fetchPage = vi.fn(async (query) => {
      if (!query.page || query.page === 1) {
        return {
          data: [{ id: 'cls-4', name: 'IV', sections: [{ id: 'sec-4a', name: 'A' }] }],
          pagination: { page: 1, limit: 100, total: 2, totalPages: 2, hasNextPage: true }
        };
      }
      return {
        data: [{ id: 'cls-1', name: 'I', sections: [] }],
        pagination: { page: 2, limit: 100, total: 2, totalPages: 2, hasNextPage: false }
      };
    });

    const result = await fetchAllClasses(fetchPage);

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage).toHaveBeenNthCalledWith(1, { limit: 100 });
    expect(fetchPage).toHaveBeenNthCalledWith(2, { page: 2, limit: 100 });
    expect(result.map((c) => c.name)).toEqual(['I', 'IV']);
  });

  it('builds options with flattenClassesWithSections using Student Directory order and "IV - A" label format', () => {
    expect(flattened.map((u) => u.label)).toEqual([
      'UKG',
      'IV - A',
      'IV - B'
    ]);
  });

  it('filters Manage Exams to selected section, whole-class, and school-wide exams only', () => {
    const exams = [
      { id: 'ex-4a', name: 'Term 1 (4A)', classId: 'cls-4', sectionId: 'sec-4a' },
      { id: 'ex-4b', name: 'Term 1 (4B)', classId: 'cls-4', sectionId: 'sec-4b' },
      { id: 'ex-4-all', name: 'Olympiad (All IV)', classId: 'cls-4', sectionId: null },
      { id: 'ex-school', name: 'Annual Assembly', classId: null, sectionId: null },
      { id: 'ex-ukg', name: 'UKG Assessment', classId: 'cls-ukg', sectionId: null }
    ];

    const unit4A = flattened.find((u) => u.label === 'IV - A');
    const filtered4A = filterExamsByClassUnit(exams, unit4A.id, flattened);
    expect(filtered4A.map((e) => e.id)).toEqual(['ex-4a', 'ex-4-all', 'ex-school']);

    const unitUkg = flattened.find((u) => u.label === 'UKG');
    const filteredUkg = filterExamsByClassUnit(exams, unitUkg.id, flattened);
    expect(filteredUkg.map((e) => e.id)).toEqual(['ex-school', 'ex-ukg']);

    expect(filterExamsByClassUnit(exams, '', flattened)).toHaveLength(5);
  });

  it('lists only applicable exams in Report Cards for selected class and section unit', () => {
    const unit4A = flattened.find((u) => u.label === 'IV - A');
    const exams = [
      { id: 'ex-4a', name: 'Mid Term', academicYear: '2026-2027', term: 'Term 1', classId: 'cls-4', sectionId: 'sec-4a' },
      { id: 'ex-4-whole', name: 'Mid Term', academicYear: '2026-2027', term: 'Term 1', classId: 'cls-4', sectionId: null },
      { id: 'ex-4b', name: 'Unit Test', academicYear: '2026-2027', term: 'Term 1', classId: 'cls-4', sectionId: 'sec-4b' },
      { id: 'ex-ukg', name: 'UKG Test', academicYear: '2026-2027', term: 'Term 1', classId: 'cls-ukg', sectionId: null }
    ];

    const applicable = getExamsForReportUnit(exams, unit4A);
    expect(applicable.map((e) => e.id)).toEqual(['ex-4a']);
  });

  it('formats exam card class labels from loaded classes', () => {
    expect(getExamClassSectionLabel({ classId: 'cls-4', sectionId: 'sec-4a' }, sampleClasses)).toBe('IV - Section A');
    expect(getExamClassSectionLabel({ classId: 'cls-4', sectionId: null }, sampleClasses)).toBe('IV - All Sections');
    expect(getExamClassSectionLabel({ classId: null, sectionId: null }, sampleClasses)).toBe('All Classes');
  });

  it('wires academic year refetch, live classes refresh, sectionId report generation, and loading/empty/Retry UI states', () => {
    expect(examManagementSource).toContain('useAcademicYear');
    expect(examManagementSource).toContain("useLiveDataRefresh(fetchClasses, [fetchClasses], 'classes')");
    expect(examManagementSource).toContain('flattenedClassOptions');
    expect(examManagementSource).toContain('Loading classes');
    expect(examManagementSource).toContain('No classes found');
    expect(examManagementSource).toContain('No exams found');
    expect(examManagementSource).toContain('Retry');
    expect(examManagementSource).toContain('...(sectionId ? { sectionId } : {})');
  });

  it('uses Student Directory light/dark dropdown styling without overriding option colors', () => {
    expect(examManagementSource).not.toContain('text-black');
    expect(examManagementSource).not.toContain('border-slate-200!');
    expect(examManagementSource).not.toContain('bg-white!');
    expect(examManagementSource).toContain('bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200');
    expect(examManagementSource).toContain('dark:disabled:bg-slate-800 dark:disabled:text-slate-400');
  });
});
