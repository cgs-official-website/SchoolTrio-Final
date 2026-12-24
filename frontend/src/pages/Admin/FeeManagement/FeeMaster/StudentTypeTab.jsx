import React from 'react';
import { studentTypesApi as api } from '../../../../api/studentTypes';
import NameMasterTab from './NameMasterTab';

export default function StudentTypeTab() {
  return (
    <NameMasterTab
      label="Student Type"
      fetcher={api.listStudentTypes}
      create={api.createStudentType}
      update={api.updateStudentType}
      remove={api.deleteStudentType}
    />
  );
}