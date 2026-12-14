import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  areTeacherIdListsEqual,
  buildClassEditFormData,
  buildUpdateClassPayload
} from './ClassManagement.jsx';

describe('Admin ClassManagement - Edit Scroll, Action Visibility & Update Payload', () => {
  const filePath = path.resolve(__dirname, 'ClassManagement.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('uses formRef.current?.scrollIntoView via requestAnimationFrame and removes window.scrollTo', () => {
    expect(fileContent).toContain('formRef.current?.scrollIntoView({ behavior: \'smooth\', block: \'start\' })');
    expect(fileContent).toContain('firstInputRef.current?.focus({ preventScroll: true })');
    expect(fileContent).not.toContain('window.scrollTo');
  });

  it('renders edit mode title, highlighted border, Cancel reset, and always-visible >=36px Edit/Delete buttons', () => {
    expect(fileContent).toContain('Edit Class — ${editingItem.name}');
    expect(fileContent).toContain('border-2 border-primary-500 ring-2 ring-primary-500/20');
    expect(fileContent).toContain('min-w-[36px] min-h-[36px]');
    expect(fileContent).toContain('aria-label="Edit class"');
    expect(fileContent).toContain('aria-label="Delete class"');
    expect(fileContent).not.toContain('opacity-0 group-hover:opacity-100');
  });

  it('hydrates multiple class teachers in buildClassEditFormData', () => {
    const hydrated = buildClassEditFormData({
      id: 'cls_sec',
      classId: 'class-11',
      sectionId: 'sec-11a',
      name: 'Class 11',
      section: 'A',
      categoryId: 'cat-hs',
      classTeacherId: 't-lalitha',
      classTeacherIds: ['t-lalitha', 't-darun']
    });

    expect(hydrated).toEqual({
      name: 'Class 11',
      section: 'A',
      categoryId: 'cat-hs',
      classTeacherIds: ['t-lalitha', 't-darun'],
      classTeacherId: 't-lalitha'
    });
  });

  it('does not overwrite classTeacherIds when only class name or section is edited', () => {
    const editingItem = {
      classId: 'class-11',
      sectionId: 'sec-11a',
      name: 'Class 11',
      section: 'A',
      categoryId: 'cat-hs',
      classTeacherId: 't-lalitha',
      classTeacherIds: ['t-lalitha', 't-darun']
    };

    const payload = buildUpdateClassPayload(editingItem, {
      name: 'Class XI',
      section: 'B',
      categoryId: 'cat-hs',
      classTeacherIds: ['t-darun', 't-lalitha']
    });

    expect(payload).toEqual({
      name: 'Class XI',
      categoryId: 'cat-hs'
    });
    expect(payload).not.toHaveProperty('classTeacherIds');
    expect(payload).not.toHaveProperty('classTeacherId');
  });

  it('includes sectionId and classTeacherIds when teachers are changed in edit mode', () => {
    const editingItem = {
      classId: 'class-11',
      sectionId: 'sec-11a',
      name: 'Class 11',
      section: 'A',
      categoryId: 'cat-hs',
      classTeacherId: 't-lalitha',
      classTeacherIds: ['t-lalitha', 't-darun']
    };

    const payload = buildUpdateClassPayload(editingItem, {
      name: 'Class 11',
      section: 'A',
      categoryId: 'cat-hs',
      classTeacherIds: ['t-lalitha']
    });

    expect(payload).toEqual({
      name: 'Class 11',
      categoryId: 'cat-hs',
      sectionId: 'sec-11a',
      classTeacherIds: ['t-lalitha']
    });
  });

  it('compares teacher lists order-independently and wires updateClass + updateSection', () => {
    expect(areTeacherIdListsEqual(['t1', 't2'], ['t2', 't1'])).toBe(true);
    expect(areTeacherIdListsEqual(['t1'], ['t1', 't2'])).toBe(false);
    expect(fileContent).toContain('await updateClass(editingItem.classId, buildUpdateClassPayload(editingItem, formData));');
    expect(fileContent).toContain('await updateSection(editingItem.classId, editingItem.sectionId, {');
    expect(fileContent).toContain('handleCancelForm');
  });
});
