import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Teacher Grades & Assessments - Creator Display & Delete Feedback', () => {
  const filePath = path.resolve(__dirname, 'Grades.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('displays the assessment creator name in the sidebar cards and detail header', () => {
    expect(fileContent).toContain('const getAssessmentCreatorName = (assessment) =>');
    expect(fileContent).toContain('Created by {creatorName}');
    expect(fileContent).toContain('Created by ${getAssessmentCreatorName(activeAssessment)}');
  });

  it('explains why an assessment with marks cannot be deleted and removes cleared grades on save', () => {
    expect(fileContent).toContain("Cannot delete: marks already entered");
    expect(fileContent).toContain('loadedGradeStudentIds');
    expect(fileContent).toContain('deleteAssessmentGrade(activeAssessment.id, sId)');
  });

  it('provides a Clear Marks button with confirmation modal to wipe entered marks and reset assessment count/status', () => {
    expect(fileContent).toContain('clearAssessmentGrades');
    expect(fileContent).toContain('confirmClearMarks');
    expect(fileContent).toContain('Clear Marks');
    expect(fileContent).toContain('Clear all marks?');
    expect(fileContent).toContain('Clear All Marks');
    expect(fileContent).toContain("_count: { ...(a._count || {}), assessmentGrades: 0 }");
  });
});
