/**
 * Shared leave status badge metadata & list state helpers.
 * Unknown statuses always render a neutral badge with the raw status text (never defaulting to Approved/Rejected/Pending).
 */
export function getLeaveStatusMeta(status) {
  switch (status) {
    case 'Approved':
      return {
        key: 'approved',
        label: 'Approved',
        badgeClass: 'bg-green-100 text-green-700',
        pillClass: 'bg-green-50 text-green-700'
      };
    case 'Rejected':
      return {
        key: 'rejected',
        label: 'Rejected',
        badgeClass: 'bg-red-100 text-red-700',
        pillClass: 'bg-red-50 text-red-700'
      };
    case 'Cancelled':
      return {
        key: 'cancelled',
        label: 'Cancelled',
        badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300',
        pillClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
      };
    case 'Pending':
      return {
        key: 'pending',
        label: 'Pending',
        badgeClass: 'bg-amber-100 text-amber-700',
        pillClass: 'bg-amber-50 text-amber-700 animate-pulse'
      };
    default:
      return {
        key: 'unknown',
        label: status ? String(status) : 'Unknown',
        badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300',
        pillClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
      };
  }
}

/**
 * Merges a cancelled leave response into an existing leaves array so local UI state reflects 'Cancelled' immediately.
 */
export function applyCancelledLeaveUpdate(leaves, leaveId, updatedDto = null, cancelReason = null) {
  if (!Array.isArray(leaves)) return [];
  return leaves.map((item) => {
    if (item?.id !== leaveId) return item;
    if (updatedDto && typeof updatedDto === 'object') {
      return { ...item, ...updatedDto, status: updatedDto.status || 'Cancelled' };
    }
    return {
      ...item,
      status: 'Cancelled',
      ...(cancelReason ? { cancelReason } : {}),
      cancelledAt: item.cancelledAt || new Date().toISOString()
    };
  });
}
