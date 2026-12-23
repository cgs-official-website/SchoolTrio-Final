import React from 'react';
import { studentCategoriesApi as api } from '../../../../api/studentCategories';
import NameMasterTab from './NameMasterTab';

export default function StudentCategoryTab() {
  return (
    <NameMasterTab
      label="Student Category"
      fetcher={api.listStudentCategories}
      create={api.createStudentCategory}
      update={api.updateStudentCategory}
      remove={api.deleteStudentCategory}
    />
  );
}