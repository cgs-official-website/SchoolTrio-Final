import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Admin Homework Overview - Assign & Edit Homework Provision', () => {
  const filePath = path.resolve(__dirname, 'AdminHomework.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('provides an Assign Homework button gated by hasCreatePermission', () => {
    expect(fileContent).toContain('hasCreatePermission');
    expect(fileContent).toContain('onClick={openCreateModal}');
    expect(fileContent).toContain('<span>Assign Homework</span>');
  });

  it('allows selecting any class (All Sections) or specific section and any subject when creating or editing homework', () => {
    expect(fileContent).toContain('listSubjects');
    expect(fileContent).toContain('classSectionOptions');
    expect(fileContent).toContain('All Sections');
    expect(fileContent).toContain('id="admin-homework-class-select"');
    expect(fileContent).toContain('id="admin-homework-subject-select"');
    expect(fileContent).toContain('createHomework({');
    expect(fileContent).toContain('updateHomework(formState.id, {');
  });

  it('uploads attachments immediately without reloading and avoids inline View links', () => {
    expect(fileContent).toContain('uploadFileToCloudinaryOrFirebase');
    expect(fileContent).toContain('onChange={handleAttachmentSelect}');
    expect(fileContent).not.toContain('window.open(');
  });

  it('places the icon-only refresh button before the All Classes dropdown', () => {
    const refreshIdx = fileContent.indexOf('aria-label="Refresh homework"');
    const dropdownIdx = fileContent.indexOf('aria-label="Filter Homework by Class"');
    expect(refreshIdx).toBeGreaterThan(-1);
    expect(dropdownIdx).toBeGreaterThan(refreshIdx);
    expect(fileContent).not.toContain('>Refresh</span>');
  });
});
