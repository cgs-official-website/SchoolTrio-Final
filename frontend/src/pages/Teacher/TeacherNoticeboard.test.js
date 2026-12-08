import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('TeacherNoticeboard Class Noticeboard Access & Scoping', () => {
  const filePath = path.resolve(__dirname, 'TeacherNoticeboard.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('uses useTeacherScope instead of trusting raw userProfile.assignedClassId', () => {
    expect(fileContent).toContain("import { useTeacherScope } from '../../hooks/useTeacherScope';");
    expect(fileContent).toContain('useTeacherScope()');
    expect(fileContent).not.toContain('const classId = userProfile?.assignedClassId;');
  });

  it('gates Create Class Notice button and form submission by canManageClassNotice (class teacher or admin)', () => {
    expect(fileContent).toContain("const canManageClassNotice = isAdminActor || (isClassTeacher === true && Boolean(activeScopeUnit));");
    expect(fileContent).toContain('{activeTab === \'class\' && hasCreatePermission && canManageClassNotice && (');
    expect(fileContent).toContain('if (!canManageClassNotice) {');
  });

  it('prevents subject teachers from fetching or viewing other classes notices in the Class Noticeboard tab', () => {
    expect(fileContent).toContain("if (activeTab === 'class' && (!canManageClassNotice || (!isAdminActor && !classId))) {");
    expect(fileContent).toContain('setClassNotices([]);');
    expect(fileContent).toContain('Class notices are only available to the assigned class teacher.');
  });

  it('scopes Specific Parents student loading to both classId and sectionId for class teachers', () => {
    expect(fileContent).toContain('...(sectionId ? { sectionId } : {}),');
  });
});
