import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Admin Noticeboard - Class Notices Provision for Every Class', () => {
  const filePath = path.resolve(__dirname, 'Noticeboard.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('provides a Create Class Notice button when viewing the Class Notices tab', () => {
    expect(fileContent).toContain("activeTab === 'class' ? 'Create Class Notice' : 'Create Global Notice'");
    expect(fileContent).toContain("resetModalForm(activeTab === 'class' ? 'class' : 'global')");
    expect(fileContent).toContain("activeTab === 'class'");
  });

  it('supports filtering Class Notices by class or section', () => {
    expect(fileContent).toContain('aria-label="Filter Class Notices"');
    expect(fileContent).toContain('<option value="all">All Classes / Sections</option>');
    expect(fileContent).toContain('if (target?.classId) queryParams.classId = target.classId;');
    expect(fileContent).toContain('if (target?.sectionId) queryParams.sectionId = target.sectionId;');
  });

  it('allows selecting individual classes/sections or every class via Select All Classes', () => {
    expect(fileContent).toContain('handleSelectAllClasses');
    expect(fileContent).toContain('toggleWholeClassTarget');
    expect(fileContent).toContain('toggleSectionTarget');
    expect(fileContent).toContain('Select All Classes');
    expect(fileContent).toContain("type: 'class'");
    expect(fileContent).toContain('classId: target.classId');
    expect(fileContent).toContain('sectionId: target.sectionId || null');
  });

  it('allows editing class/section and specific_parents targeting on class notices', () => {
    expect(fileContent).toContain('id="admin-edit-class-select"');
    expect(fileContent).toContain('<option value="specific_parents">Specific Parents</option>');
    expect(fileContent).toContain('listStudents({');
  });
});
