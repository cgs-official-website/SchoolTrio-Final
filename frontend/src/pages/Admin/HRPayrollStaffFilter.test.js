import { describe, it, expect } from 'vitest';
import { isEligiblePayrollStaff } from './HRPayrollManagement.jsx';

describe('HR & Payroll Staff Member Dropdown Filtering', () => {
  it('excludes parent, student, and inactive profiles from Select Staff Member dropdown', () => {
    expect(isEligiblePayrollStaff({
      id: '1', name: 'prabhu', status: 'Active', staffType: 'non-teaching', designation: null,
      user: { systemRole: 'PARENT', roleAssignments: [{ schoolRole: { name: 'Parent', slug: 'parent' } }] }
    })).toBe(false);

    expect(isEligiblePayrollStaff({
      id: '2', name: 'John Does', status: 'Active', staffType: 'teaching', designation: 'Parent',
      user: { systemRole: 'TEACHER', roleAssignments: [{ schoolRole: { name: 'Staffs', slug: 'staffs' } }] }
    })).toBe(false);

    expect(isEligiblePayrollStaff({
      id: '3', name: 'Student User', status: 'Active', staffType: 'non-teaching', designation: null,
      user: { systemRole: 'STUDENT', roleAssignments: [] }
    })).toBe(false);

    expect(isEligiblePayrollStaff({
      id: '4', name: 'Former Teacher', status: 'Inactive', staffType: 'teaching', designation: 'Teacher',
      user: { systemRole: 'TEACHER', roleAssignments: [] }
    })).toBe(false);
  });

  it('keeps active teaching and non-teaching staff members', () => {
    expect(isEligiblePayrollStaff({
      id: '5', name: 'Savitha C', status: 'Active', staffType: 'teaching', designation: 'Teacher',
      user: { systemRole: 'TEACHER', roleAssignments: [{ schoolRole: { name: 'Teacher', slug: 'teacher' } }] }
    })).toBe(true);

    expect(isEligiblePayrollStaff({
      id: '6', name: 'Ramesh', status: 'Active', staffType: 'non-teaching', designation: 'Accountant',
      user: { systemRole: 'STAFF', roleAssignments: [{ schoolRole: { name: 'Accountant', slug: 'accountant' } }] }
    })).toBe(true);
  });
});
