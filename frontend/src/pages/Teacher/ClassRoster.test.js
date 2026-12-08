import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Teacher Class Dashboard (ClassRoster) - Multi-Class Selection & Student Excel Export', () => {
  const filePath = path.resolve(__dirname, 'ClassRoster.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('lists only class-teacher sections via listMyClasses({ classTeacherOnly: true }) and inChargeClasses filtering', () => {
    expect(fileContent).toContain('listMyClasses({ classTeacherOnly: true })');
    expect(fileContent).toContain('const isInCharge = (u) => {');
    expect(fileContent).toContain('inChargeUnits');
    expect(fileContent).toContain('setClassList(inChargeClasses)');
    expect(fileContent).toContain('{flattenedClassOptions.length > 1 && (');
    expect(fileContent).toContain("{c.label}{isCt ? ' (Class Teacher)' : ''}");
  });

  it('extracts customData and linked-parent fallbacks in Excel export for address, guardian/parent info, contact, email, rollNumber, dob, and bloodGroup', () => {
    expect(fileContent).toContain('const getStudentExportValue = (student, fieldKey) => {');
    expect(fileContent).toContain('row[field.label] = getStudentExportValue(student, field.key);');
    expect(fileContent).toContain('cd.homeAddress');
    expect(fileContent).toContain('cd.parentName');
    expect(fileContent).toContain('cd.parentPhone');
    expect(fileContent).toContain('cd.parentEmail');
    expect(fileContent).toContain('cd.guardianName');
    expect(fileContent).toContain('cd.guardianPhone');
    expect(fileContent).toContain('cd.emergencyContact');
    expect(fileContent).toContain('cd.rollNo');
    expect(fileContent).toContain('cd.bloodGroup');
    expect(fileContent).toContain('linkedParent?.name');
  });

  it('names the exported Excel file using the active section rather than concatenating all sections', () => {
    expect(fileContent).toContain('const activeSectionName = sectionId');
    expect(fileContent).toContain('classDetails?.sections?.find((s) => s.id === sectionId)?.name');
  });

  it('displays all co-class-teachers comma-separated for the active section', () => {
    expect(fileContent).toContain('classTeachers');
    expect(fileContent).toContain(".join(', ')");
  });
});
