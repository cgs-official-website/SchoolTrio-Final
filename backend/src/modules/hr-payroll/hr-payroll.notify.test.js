import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as hrPayrollService from './hr-payroll.service.js';
import * as hrPayrollRepository from './hr-payroll.repository.js';
import { prisma } from '../../database/prisma.client.js';

vi.mock('./hr-payroll.repository.js');
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    $transaction: vi.fn(async (cb) => cb(prisma)),
    staffProfile: {
      findFirst: vi.fn()
    },
    notification: {
      create: vi.fn()
    }
  }
}));

describe('HR Payroll Payslip Release Notifications', () => {
  const schoolId = '11111111-1111-1111-1111-111111111111';
  const payrollId = '22222222-2222-2222-2222-222222222222';
  const staffProfileId = '33333333-3333-3333-3333-333333333333';
  const staffUserId = '44444444-4444-4444-4444-444444444444';

  beforeEach(() => {
    vi.clearAllMocks();
    hrPayrollRepository.findPayrollByIdForUpdate.mockResolvedValue({
      id: payrollId,
      school_id: schoolId,
      teacher_id: staffProfileId,
      month: 'December 2026',
      base_salary: 10000,
      deductions: 1275,
      net_pay: 8725,
      status: 'Pending',
      paid_at: null
    });
    hrPayrollRepository.updatePayroll.mockResolvedValue({
      id: payrollId,
      teacherId: staffProfileId,
      month: 'December 2026',
      netPay: 8725,
      status: 'Payslip Released'
    });
    prisma.staffProfile.findFirst.mockResolvedValue({ userId: staffUserId });
    prisma.notification.create.mockResolvedValue({ id: 'notif-1' });
  });

  it('creates a payslip_released notification for the specific staff member when status changes to Payslip Released', async () => {
    await hrPayrollService.updatePayroll(
      schoolId,
      payrollId,
      { status: 'Payslip Released' },
      { id: 'admin-1', email: 'admin@school.org' }
    );

    expect(prisma.staffProfile.findFirst).toHaveBeenCalledWith({
      where: { schoolId, id: staffProfileId },
      select: { userId: true }
    });
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        schoolId,
        userId: staffUserId,
        type: 'payslip_released',
        read: false
      })
    });
  });

  it('does not create a payslip_released notification when status is Paid or already Payslip Released', async () => {
    hrPayrollRepository.findPayrollByIdForUpdate.mockResolvedValue({
      id: payrollId,
      school_id: schoolId,
      teacher_id: staffProfileId,
      month: 'December 2026',
      status: 'Payslip Released'
    });

    await hrPayrollService.updatePayroll(schoolId, payrollId, { status: 'Payslip Released' }, { id: 'admin-1' });
    expect(prisma.notification.create).not.toHaveBeenCalled();

    await hrPayrollService.updatePayroll(schoolId, payrollId, { status: 'Paid' }, { id: 'admin-1' });
    expect(prisma.notification.create).not.toHaveBeenCalled();
  });
});
