import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Teacher Resources Edit Action & Modal Support', () => {
  const filePath = path.resolve(__dirname, 'ResourceSharing.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('imports updateAcademicResource API and LuPencil icon', () => {
    expect(fileContent).toContain('updateAcademicResource');
    expect(fileContent).toContain('LuPencil');
  });

  it('checks canEdit("resources"), hides Edit in Admin portal, and enables Edit for teacher own uploads in open year', () => {
    expect(fileContent).toContain("const hasEditPermission = canEdit('resources');");
    expect(fileContent).toContain('const canEditThis = !isAdminPortal && hasEditPermission && resource.uploaderId === currentUserId && (!viewYear || viewYear.isCurrent);');
    expect(fileContent).toContain('onClick={() => handleOpenEdit(resource)}');
    expect(fileContent).toContain('title="Edit Resource"');
  });

  it('displays Teacher Only and Parents / Students audience labels on resource cards across portals', () => {
    expect(fileContent).toContain("resource.audience === 'teachers_students' ? 'Parents / Students' : 'Teacher Only'");
  });

  it('supports editing both single and multi-class resources in modal state and submission', () => {
    expect(fileContent).toContain('const [editingResource, setEditingResource] = useState(null);');
    expect(fileContent).toContain("{editingResource ? 'Edit Resource' : 'Add New Resource'}");
    expect(fileContent).toContain('await updateAcademicResource(editingResource.id,');
    expect(fileContent).toContain('Current file kept. Select a new file only if you want to replace it.');
  });
});
