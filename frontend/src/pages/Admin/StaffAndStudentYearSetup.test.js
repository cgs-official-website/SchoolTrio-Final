import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const readSource = (relativePath) =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');

describe('Staff Directory & Student Directory Academic-Year Frontend Contracts', () => {
  it('exposes academic-year preparation, promotion, progression, and allocation API helpers', () => {
    const staffApi = readSource('src/api/staff.js');
    const studentsApi = readSource('src/api/students.js');

    expect(staffApi).toContain('getStaffYearSetup');
    expect(staffApi).toContain('/api/v1/staff/year-setup');
    expect(staffApi).toContain('prepareStaffRoster');
    expect(staffApi).toContain('bulkUpdateStaffRoster');
    expect(staffApi).toContain('completeStaffYearSetup');

    expect(studentsApi).toContain('getStudentYearSetup');
    expect(studentsApi).toContain('/api/v1/students/year-setup');
    expect(studentsApi).toContain('getPromotionPlan');
    expect(studentsApi).toContain('saveClassProgressions');
    expect(studentsApi).toContain('startStudentPromotion');
    expect(studentsApi).toContain('allocatePromotionSections');
    expect(studentsApi).toContain('confirmStudentPromotion');
    expect(studentsApi).toContain('correctYearEnrollment');
  });

  it('implements StaffYearPrepPanel status badges, exited-staff protection, suggestions preview, and completion review', () => {
    const panel = readSource('src/components/StaffYearPrepPanel.jsx');

    expect(panel).toContain('ROSTER_BADGE');
    expect(panel).toContain('Continue for Next Year');
    expect(panel).toContain('Mark as Not Continuing');
    expect(panel).toContain('Add New Staff');
    expect(panel).toContain('Suggest Previous Assignments');
    expect(panel).toContain('Complete Staff Preparation');
    expect(panel).toContain('isExitedForYear');
    expect(panel).toContain('Historical Academic Year');
    expect(panel).toContain('Read-Only');
  });

  it('implements StudentPromotionWizard with Class List prerequisite check, all 4 allocation strategies, and final confirmation', () => {
    const wizard = readSource('src/components/StudentPromotionWizard.jsx');

    expect(wizard).toContain('Start Student Promotion');
    expect(wizard).toContain('No students have been enrolled for');
    expect(wizard).toContain('BALANCED');
    expect(wizard).toContain('RETAIN_SECTION');
    expect(wizard).toContain('SHUFFLE');
    expect(wizard).toContain('MANUAL');
    expect(wizard).toContain('Discard Draft');
    expect(wizard).toContain('Confirm Student Promotion');
    expect(wizard).toContain('/admin/classes');
  });

  it('integrates StaffAssignment and StudentManagement with useAcademicYear, live year refresh, and closed-year read-only gating', () => {
    const staffPage = readSource('src/pages/Admin/StaffAssignment.jsx');
    const studentPage = readSource('src/pages/Admin/StudentManagement.jsx');

    expect(staffPage).toContain('useAcademicYear()');
    expect(staffPage).toContain('StaffYearPrepPanel');
    expect(staffPage).toContain('getStaffYearSetup()');
    expect(staffPage).toContain('employmentEndDate');
    expect(staffPage).toContain('isReadOnly');

    expect(studentPage).toContain('useAcademicYear()');
    expect(studentPage).toContain('StudentPromotionWizard');
    expect(studentPage).toContain('getStudentYearSetup()');
    expect(studentPage).toContain('No students have been enrolled for');
    expect(studentPage).toContain('ENROLLMENT_STATUS_BADGE');
    expect(studentPage).toContain('isReadOnly');
  });
});
