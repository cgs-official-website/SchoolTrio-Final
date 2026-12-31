import { describe, it, expect, vi } from 'vitest';
import { countPendingStaffLeaves } from './leave.repository.js';

describe('countPendingStaffLeaves', () => {
    it('counts only staff applicants inside the selected academic year', async () => {
        const tx = {
            staffProfile: { findMany: vi.fn().mockResolvedValue([{ id: 'staff-1' }]) },
            leaveApplication: { count: vi.fn().mockResolvedValue(0) }
        };
        await countPendingStaffLeaves('school-1', { startDate: '2026-06-01', endDate: '2027-05-31' }, tx);

        expect(tx.leaveApplication.count).toHaveBeenCalledWith({
            where: {
                schoolId: 'school-1',
                status: 'Pending',
                applicantId: { in: ['staff-1'] },
                startDate: { gte: '2026-06-01', lte: '2027-05-31' }
            }
        });
    });
});
