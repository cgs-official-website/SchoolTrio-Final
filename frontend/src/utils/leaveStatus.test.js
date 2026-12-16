import { describe, it, expect } from 'vitest';
import { getLeaveStatusMeta, applyCancelledLeaveUpdate } from './leaveStatus.js';

describe('leaveStatus badge mapping & list state helpers', () => {
  it('maps Approved, Rejected, Pending, and Cancelled explicitly', () => {
    expect(getLeaveStatusMeta('Approved').label).toBe('Approved');
    expect(getLeaveStatusMeta('Approved').badgeClass).toContain('bg-green-100');

    expect(getLeaveStatusMeta('Rejected').label).toBe('Rejected');
    expect(getLeaveStatusMeta('Rejected').badgeClass).toContain('bg-red-100');

    expect(getLeaveStatusMeta('Pending').label).toBe('Pending');
    expect(getLeaveStatusMeta('Pending').badgeClass).toContain('bg-amber-100');

    const cancelled = getLeaveStatusMeta('Cancelled');
    expect(cancelled.key).toBe('cancelled');
    expect(cancelled.label).toBe('Cancelled');
    expect(cancelled.badgeClass).toContain('bg-slate-100');
    expect(cancelled.pillClass).toContain('bg-slate-100');
  });

  it('renders unknown statuses with neutral badge and raw text (never defaults to Approved)', () => {
    const custom = getLeaveStatusMeta('OnHold');
    expect(custom.key).toBe('unknown');
    expect(custom.label).toBe('OnHold');
    expect(custom.label).not.toBe('Approved');
    expect(custom.badgeClass).toContain('bg-slate-100');

    const empty = getLeaveStatusMeta('');
    expect(empty.key).toBe('unknown');
    expect(empty.label).toBe('Unknown');
    expect(empty.label).not.toBe('Approved');
  });

  it('applyCancelledLeaveUpdate immediately transitions target leave to Cancelled in local list state', () => {
    const initial = [
      { id: 'leave-1', status: 'Approved', applicantName: 'Lalitha' },
      { id: 'leave-2', status: 'Approved', applicantName: 'Darun' }
    ];

    const updated = applyCancelledLeaveUpdate(
      initial,
      'leave-1',
      { id: 'leave-1', status: 'Cancelled', cancelReason: 'Cancelled by admin', cancelledAt: '2026-12-16T05:00:00.000Z' }
    );

    expect(updated[0].status).toBe('Cancelled');
    expect(updated[0].cancelReason).toBe('Cancelled by admin');
    expect(updated[1].status).toBe('Approved');
  });
});
