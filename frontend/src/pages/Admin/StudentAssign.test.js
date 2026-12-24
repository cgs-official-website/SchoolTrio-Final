import { describe, it, expect, beforeEach } from 'vitest';
import {
  resolveAssignOptionKey,
  resolveAssignPayload
} from './StudentManagement.jsx';
import {
  readStoredAcademicYear,
  writeStoredAcademicYear
} from '../../utils/academicYearHeader.js';

describe('Student Directory Assign & Year Persistence Helpers', () => {
  const CLASS_1 = '11111111-1111-4111-8111-111111111111';
  const SEC_1A = '22222222-2222-4222-8222-222222222222';
  const CLASS_LEGACY = '33333333-3333-4333-8333-333333333333';
  const CLASS_PLAIN = '44444444-4444-4444-8444-444444444444';

  const options = [
    { key: `${CLASS_1}:${SEC_1A}`, classId: CLASS_1, sectionId: SEC_1A, label: 'Class I - A' },
    { key: `${CLASS_LEGACY}:A`, classId: CLASS_LEGACY, sectionId: null, label: 'Class II - A' },
    { key: CLASS_PLAIN, classId: CLASS_PLAIN, sectionId: null, label: 'Class III' }
  ];

  it('pre-selects matching classId:sectionId key for sectioned classes and empty string for unassigned', () => {
    expect(resolveAssignOptionKey({ classId: null, sectionId: null }, options)).toBe('');
    expect(resolveAssignOptionKey({ classId: CLASS_1, sectionId: SEC_1A }, options)).toBe(`${CLASS_1}:${SEC_1A}`);
    expect(resolveAssignOptionKey({ classId: CLASS_LEGACY, sectionId: null }, options)).toBe(`${CLASS_LEGACY}:A`);
    expect(resolveAssignOptionKey({ classId: CLASS_PLAIN, sectionId: null }, options)).toBe(CLASS_PLAIN);
  });

  it('resolves exact classId and sectionId payload without sending non-UUID legacy section names', () => {
    expect(resolveAssignPayload('', options)).toEqual({ classId: null, sectionId: null });
    expect(resolveAssignPayload(`${CLASS_1}:${SEC_1A}`, options)).toEqual({ classId: CLASS_1, sectionId: SEC_1A });
    expect(resolveAssignPayload(`${CLASS_LEGACY}:A`, options)).toEqual({ classId: CLASS_LEGACY, sectionId: null });
    expect(resolveAssignPayload(CLASS_PLAIN, options)).toEqual({ classId: CLASS_PLAIN, sectionId: null });
  });

  it('persists and clears non-current selected academic year in sessionStorage per school', () => {
    const store = {};
    globalThis.window = {
      sessionStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; }
      }
    };

    writeStoredAcademicYear('school-1', 'year-2027');
    expect(readStoredAcademicYear('school-1')).toBe('year-2027');
    expect(readStoredAcademicYear('school-2')).toBeNull();

    writeStoredAcademicYear('school-1', null);
    expect(readStoredAcademicYear('school-1')).toBeNull();
  });
});
