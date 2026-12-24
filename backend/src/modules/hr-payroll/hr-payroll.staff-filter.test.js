import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as staffRepository from '../staff/staff.repository.js';
import * as hrPayrollService from './hr-payroll.service.js';
import * as hrPayrollRepository from './hr-payroll.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { ValidationError } from '../../utils/app-error.js';

vi.mock('./hr-payroll.repository.js');
vi.mock('./hr-payroll-year.js', () => ({
  resolveYearForNewPayroll: vi.fn().mockResolvedValue({
    payPeriod: '2026-12',
    year: { id: 'year-1', label: '2026-2027', isCurrent: true, status: 'ACTIVE' }
  }),
  assertPayrollYearWritable: vi.fn()
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    $transaction: vi.fn(async (cb) => cb(prisma)),
    staffProfile: {
      findMany: vi.fn(),
      count: vi.fn()
    }
  }
}));

describe('HR Payroll Staff Role Filtering (Exclude Parents & Non-Staff)', () => {
  const schoolId = '11111111-1111-1111-1111-111111111111';

  beforeEach(() => {
    vi.clearAllMocks();
    hrPayrollRepository.payrollExists.mockResolvedValue(false);
    hrPayrollRepository.createPayroll.mockImplementation(async (data) => ({ id: 'pay-1', ...data }));
  });

  it('identifies parent and student accounts via systemRole, designation, staffType, or roleAssignments', () => {
    expect(staffRepository.isNonStaffProfile({
      id: 's1', status: 'Active', staffType: 'non-teaching', designation: null,
      user: { systemRole: 'PARENT', roleAssignments: [] }
    })).toBe(true);

    expect(staffRepository.isNonStaffProfile({
      id: 's2', status: 'Active', staffType: 'teaching', designation: 'Parent',
      user: { systemRole: 'TEACHER', roleAssignments: [{ schoolRole: { name: 'Staffs', slug: 'staffs' } }] }
    })).toBe(true);

    expect(staffRepository.isNonStaffProfile({
      id: 's3', status: 'Active', staffType: 'non-teaching', designation: null,
      user: { systemRole: 'TENANT_USER', roleAssignments: [{ schoolRole: { name: 'Parent', slug: 'parent' } }] }
    })).toBe(true);

    expect(staffRepository.isNonStaffProfile({
      id: 's4', status: 'Active', staffType: 'teaching', designation: 'Senior Teacher',
      user: { systemRole: 'TEACHER', roleAssignments: [{ schoolRole: { name: 'Teacher', slug: 'teacher' } }] }
    })).toBe(false);
  });

  it('applies excludeNonStaff database filter in findStaff', async () => {
    prisma.staffProfile.findMany.mockResolvedValue([]);
    await staffRepository.findStaff(schoolId, { excludeNonStaff: true, take: 100 });
    expect(prisma.staffProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          schoolId,
          AND: expect.arrayContaining([
            { NOT: { user: { is: { systemRole: { in: ['PARENT', 'STUDENT'] } } } } },
            { NOT: { designation: { contains: 'parent', mode: 'insensitive' } } }
          ])
        })
      })
    );
  });

  it('rejects parent profiles when generating explicit payroll and filters them out of bulk payroll', async () => {
    const parentRow = {
      id: 'parent-staff-1',
      name: 'prabhu',
      baseSalary: 0,
      status: 'Active',
      designation: 'Parent',
      staffType: 'non-teaching',
      user: { systemRole: 'PARENT', roleAssignments: [{ schoolRole: { name: 'Parent', slug: 'parent' } }] }
    };
    const teacherRow = {
      id: 'teacher-1',
      name: 'Savitha C',
      baseSalary: 30000,
      status: 'Active',
      designation: 'Teacher',
      staffType: 'teaching',
      user: { systemRole: 'TEACHER', roleAssignments: [{ schoolRole: { name: 'Teacher', slug: 'teacher' } }] }
    };

    prisma.staffProfile.findMany.mockResolvedValueOnce([parentRow]);
    await expect(
      hrPayrollService.generatePayroll(schoolId, {
        month: 'December 2026',
        records: [{ staffId: 'parent-staff-1', baseSalary: 1000 }]
      }, { id: 'admin-1' })
    ).rejects.toThrow(ValidationError);

    prisma.staffProfile.findMany.mockResolvedValueOnce([parentRow, teacherRow]);
    const bulk = await hrPayrollService.generatePayroll(
      schoolId,
      { month: 'December 2026' },
      { id: 'admin-1' }
    );
    expect(bulk.count).toBe(1);
    expect(bulk.records[0].teacherId).toBe('teacher-1');
  });
});
