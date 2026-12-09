import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { formatNoticeClassSectionLabel } from '../../components/NoticeMeta';
import { flattenClassesWithSections } from '../../utils/classSorting';

describe('TeacherNoticeboard Class Noticeboard Access, Multi-Section & Scoping', () => {
  const filePath = path.resolve(__dirname, 'TeacherNoticeboard.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('loads all handled classes/sections via listMyClasses() and flattenClassesWithSections()', () => {
    expect(fileContent).toContain('listMyClasses()');
    expect(fileContent).toContain('flattenClassesWithSections(rawClasses)');
    expect(fileContent).not.toContain('const classId = userProfile?.assignedClassId;');
  });

  it('gates Create Class Notice button by activeUnit.isClassTeacher for specific units and classTeacherUnits for all', () => {
    expect(fileContent).toContain('const classTeacherUnits = assignedUnits.filter((u) => u.isClassTeacher === true);');
    expect(fileContent).toContain("selectedUnitKey === 'all'");
    expect(fileContent).toContain('Boolean(activeUnit?.isClassTeacher)');
    expect(fileContent).toContain("activeTab === 'class' && hasCreatePermission && canManageClassNotice");
  });

  it('preserves rawSection.isClassTeacher across all sections when flattened via flattenClassesWithSections', () => {
    const units = flattenClassesWithSections([
      {
        id: 'class-11',
        name: '11',
        sections: [
          { id: 'sec-11a', name: 'A', isClassTeacher: true },
          { id: 'sec-11b', name: 'B', isClassTeacher: true }
        ]
      },
      {
        id: 'class-9',
        name: '9',
        sections: [
          { id: 'sec-9a', name: 'A', isClassTeacher: false }
        ]
      }
    ]);

    expect(units.map((u) => ({ key: u.key, isClassTeacher: Boolean(u.rawSection?.isClassTeacher) }))).toEqual([
      { key: 'class-9:sec-9a', isClassTeacher: false },
      { key: 'class-11:sec-11a', isClassTeacher: true },
      { key: 'class-11:sec-11b', isClassTeacher: true }
    ]);
  });

  it('shows Class / Section selector in both create and edit modes without defaulting multi-section teachers', () => {
    expect(fileContent).toContain('id="modal-notice-class-select"');
    expect(fileContent).toContain('const defaultUnit = modalClassUnits.length === 1 ? modalClassUnits[0] : null;');
    expect(fileContent).toContain('disabled={modalClassUnits.length === 1 && !isAdminActor}');
    expect(fileContent).toContain("toast.error('Please select a class / section.')");
    expect(fileContent).toContain('classId: selectedModalUnit.classId');
    expect(fileContent).toContain('sectionId: selectedModalUnit.sectionId || null');
  });

  it('resets targetStudentIds on section change and reloads modalStudents for the chosen section in create & edit modes', () => {
    expect(fileContent).toContain("setNewNotice((prev) => ({ ...prev, targetStudentIds: [] }));");
    expect(fileContent).toContain('if (!showCreateModal || !modalUnitClassId)');
    expect(fileContent).toContain('modalStudents.map((student) =>');
  });

  it('supports filtering Class Noticeboard by All Classes / Sections or an individual section and renders NoticeClassSectionBadge', () => {
    expect(fileContent).toContain('<option value="all">All Classes / Sections</option>');
    expect(fileContent).toContain('<NoticeClassSectionBadge notice={notice} classesMap={classesMap} sectionsMap={sectionsMap} />');
    expect(fileContent).toContain('queryParams.sectionId = sectionId;');
    expect(fileContent).toContain('...(modalUnitSectionId ? { sectionId: modalUnitSectionId } : {}),');
  });

  it('formats class and section badges consistently as "Class - Section" across noticeboards', () => {
    expect(formatNoticeClassSectionLabel({ classId: 'c1', className: '11', sectionId: 's1', sectionName: 'A' })).toBe('11 - A');
    expect(formatNoticeClassSectionLabel({ classId: 'c1', className: 'Class 11', sectionId: 's2', sectionName: 'Section B' })).toBe('Class 11 - B');
    expect(formatNoticeClassSectionLabel({ classId: 'c1', className: 'Class 11', sectionId: null })).toBe('Class 11');
  });

  it('recognizes whole-class class teachers in useTeacherScope and exposes a class switcher when managing multiple class-teacher units', () => {
    const scopePath = path.resolve(__dirname, '../../hooks/useTeacherScope.js');
    const scopeContent = fs.readFileSync(scopePath, 'utf-8');
    expect(scopeContent).toContain('units.find((u) => u.rawSection?.isClassTeacher || u.rawClass?.isClassTeacher)');
    expect(fileContent).toContain('classTeacherUnits.length > 1');
    expect(fileContent).toContain('aria-label="Select Assigned Class"');
  });

  it('omits Everyone in Class from Broadcast Class Notice Target Audience and defaults to All Parents', () => {
    expect(fileContent).not.toContain('Everyone in Class');
    expect(fileContent).toContain('<option value="parents">All Parents</option>');
    expect(fileContent).toContain('<option value="specific_parents">Specific Parents</option>');
    expect(fileContent).toContain("audience: 'parents'");
  });
});
