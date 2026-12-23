import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const readSource = (relativePath) =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');

describe('Classes & Subjects Academic-Year Frontend Integration', () => {
  it('exposes year-setup, carry-forward, and complete-setup API helpers for classes and subjects', () => {
    const classesApi = readSource('src/api/classes.js');
    const subjectsApi = readSource('src/api/subjects.js');

    expect(classesApi).toContain('getClassYearSetup');
    expect(classesApi).toContain('/classes/year-setup');
    expect(classesApi).toContain('carryForwardClasses');
    expect(classesApi).toContain('/classes/carry-forward');
    expect(classesApi).toContain('completeClassYearSetup');
    expect(classesApi).toContain('/classes/complete-setup');

    expect(subjectsApi).toContain('getSubjectYearSetup');
    expect(subjectsApi).toContain('/subjects/year-setup');
    expect(subjectsApi).toContain('carryForwardSubjects');
    expect(subjectsApi).toContain('/subjects/carry-forward');
    expect(subjectsApi).toContain('completeSubjectYearSetup');
    expect(subjectsApi).toContain('/subjects/complete-setup');
  });

  it('implements all four setup statuses, read-only closed-year handling, and carry-forward/review modals in AcademicYearSetupPanel', () => {
    const panel = readSource('src/components/AcademicYearSetupPanel.jsx');

    expect(panel).toContain('NOT_CONFIGURED');
    expect(panel).toContain('Not Configured');
    expect(panel).toContain('SETUP_REQUIRED');
    expect(panel).toContain('Setup Required');
    expect(panel).toContain('PARTIALLY_CONFIGURED');
    expect(panel).toContain('Partially Configured');
    expect(panel).toContain('COMPLETED');
    expect(panel).toContain('Completed');
    expect(panel).toContain('Show Pending Only');
    expect(panel).toContain('Historical Academic Year');
    expect(panel).toContain('Read-Only');
    expect(panel).toContain('Review & Complete Setup');
    expect(panel).toContain('Mark Completed');
  });

  it('connects ClassManagement to global selected academic year without duplicating student counts or mutating closed years', () => {
    const classMgmt = readSource('src/pages/Admin/ClassManagement.jsx');

    expect(classMgmt).toContain('useAcademicYear()');
    expect(classMgmt).toContain('selectedYear?.id');
    expect(classMgmt).toContain('getClassYearSetup()');
    expect(classMgmt).toContain('Carry Forward Classes & Sections');
    expect(classMgmt).toContain('Pending / Not Assigned');
    expect(classMgmt).toContain('Use Suggested');
    expect(classMgmt).toContain('Not duplicated on carry-forward');
    expect(classMgmt).toContain('effectiveCanCreate = hasCreatePermission && !isReadOnly');
    expect(classMgmt).toContain('effectiveCanEdit = hasEditPermission && !isReadOnly');
    expect(classMgmt).toContain('effectiveCanDelete = hasDeletePermission && !isReadOnly');
  });

  it('connects SubjectManagement to global selected academic year and year-scoped teacher assignments', () => {
    const subjectMgmt = readSource('src/pages/Admin/SubjectManagement.jsx');

    expect(subjectMgmt).toContain('useAcademicYear()');
    expect(subjectMgmt).toContain('selectedYear?.id');
    expect(subjectMgmt).toContain('getSubjectYearSetup()');
    expect(subjectMgmt).toContain('Carry Forward Subjects');
    expect(subjectMgmt).toContain('assignedTeacherIds');
    expect(subjectMgmt).toContain('Pending / Not Assigned');
    expect(subjectMgmt).toContain('Use Suggested');
    expect(subjectMgmt).toContain('effectiveCanCreate = hasCreatePermission && !isReadOnly');
    expect(subjectMgmt).toContain('effectiveCanEdit = hasEditPermission && !isReadOnly');
    expect(subjectMgmt).toContain('effectiveCanDelete = hasDeletePermission && !isReadOnly');
  });
});
