import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  LEAVE_REASON_MAX,
  LEAVE_REASON_MIN,
  validateLeaveReason,
  formatDecisionAttribution,
  shouldCollapseReason
} from './leaveReason.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, '..');

function readFrontendSource(relPath) {
  return fs.readFileSync(path.join(srcRoot, relPath), 'utf8');
}

describe('leaveReason validation & formatting helpers', () => {
  it('enforces trimmed 5-500 character reason rules and rejects whitespace-only', () => {
    expect(validateLeaveReason('').valid).toBe(false);
    expect(validateLeaveReason('     ').valid).toBe(false);
    expect(validateLeaveReason('  abcd  ').valid).toBe(false);
    expect(validateLeaveReason('  abcd  ').error).toContain(`at least ${LEAVE_REASON_MIN}`);

    const minValid = validateLeaveReason('  Valid  ');
    expect(minValid.valid).toBe(true);
    expect(minValid.trimmed).toBe('Valid');
    expect(minValid.length).toBe(5);

    const maxValid = validateLeaveReason('x'.repeat(LEAVE_REASON_MAX));
    expect(maxValid.valid).toBe(true);
    expect(maxValid.length).toBe(LEAVE_REASON_MAX);

    const tooLong = validateLeaveReason('x'.repeat(LEAVE_REASON_MAX + 1));
    expect(tooLong.valid).toBe(false);
    expect(tooLong.error).toContain(`${LEAVE_REASON_MAX}`);
  });

  it('formats reviewer/canceller attribution safely across missing and ISO dates', () => {
    expect(formatDecisionAttribution('Principal Kumar', '2026-12-16T10:30:00.000Z')).toBe('Principal Kumar • 16-12-2026');
    expect(formatDecisionAttribution('Lalitha', null)).toBe('Lalitha');
    expect(formatDecisionAttribution(null, '2026-12-16')).toBe('16-12-2026');
    expect(formatDecisionAttribution('', '')).toBe('');
  });
});

describe('Leave reason UI & page integration contracts', () => {
  it('configures RejectLeaveModal and CancelLeaveModal with exact titles, labels, and disabled validation', () => {
    const sharedModalSrc = readFrontendSource('components/LeaveReasonModal.jsx');
    const cancelModalSrc = readFrontendSource('components/CancelLeaveModal.jsx');
    const rejectModalSrc = readFrontendSource('components/RejectLeaveModal.jsx');

    expect(cancelModalSrc).toContain('title="Cancel Approved Leave"');
    expect(cancelModalSrc).toContain('label="Why are you cancelling this leave? (required)"');
    expect(rejectModalSrc).toContain('title="Reject Leave"');
    expect(rejectModalSrc).toContain('label="Why are you rejecting this leave? (required)"');

    expect(sharedModalSrc).toContain('validateLeaveReason(reason)');
    expect(sharedModalSrc).toContain('disabled={submitting || !validation.valid}');
    expect(sharedModalSrc).toContain("event.key === 'Escape'");
  });

  it('wires Admin LeaveManagement with one-click Approve, RejectLeaveModal, CancelLeaveModal, and reason blocks', () => {
    const adminSrc = readFrontendSource('pages/Admin/LeaveManagement.jsx');

    expect(adminSrc).toContain('onClick={() => handleApproveLeave(selectedLeave.id)}');
    expect(adminSrc).toContain('onClick={() => handleOpenRejectModal(selectedLeave)}');
    expect(adminSrc).toContain('remarks: validation.trimmed');
    expect(adminSrc).toContain('cancelReason: trimmedReason');
    expect(adminSrc).toContain('Rejected: {selectedLeave.reviewRemarks');
    expect(adminSrc).toContain('Cancelled: {selectedLeave.cancelReason');
    expect(adminSrc).toContain('<RejectLeaveModal');
    expect(adminSrc).toContain('<CancelLeaveModal');
  });

  it('displays Rejected and Cancelled reasons clearly on Teacher and Parent leave views', () => {
    const teacherSrc = readFrontendSource('pages/Teacher/LeaveRequests.jsx');
    const parentSrc = readFrontendSource('pages/Parent/LeaveRequests.jsx');

    expect(teacherSrc).toContain('Rejected: {leave.reviewRemarks');
    expect(teacherSrc).toContain('Cancelled: {leave.cancelReason');
    expect(teacherSrc).toContain('leave.reviewedByName');
    expect(teacherSrc).toContain('leave.cancelledByName');
    expect(teacherSrc).toContain('<RejectLeaveModal');
    expect(teacherSrc).toContain('remarks: validation.trimmed');

    expect(parentSrc).toContain('Rejected: {leave.reviewRemarks');
    expect(parentSrc).toContain('Cancelled: {leave.cancelReason');
    expect(parentSrc).toContain('leave.reviewedByName');
    expect(parentSrc).toContain('leave.cancelledByName');
  });

  it('collapses 200-char unbroken strings and multi-line reasons while wrapping text safely inside cards and modals', () => {
    expect(shouldCollapseReason('x'.repeat(200))).toBe(true);
    expect(shouldCollapseReason('Short sentence. Second sentence.')).toBe(false);
    expect(shouldCollapseReason('Line 1\nLine 2\nLine 3\nLine 4')).toBe(true);

    const expandableSrc = readFrontendSource('components/ExpandableReasonText.jsx');
    expect(expandableSrc).toContain('whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0 max-w-full');
    expect(expandableSrc).toContain('overflow-hidden');

    for (const relPath of [
      'pages/Teacher/LeaveRequests.jsx',
      'pages/Admin/LeaveManagement.jsx',
      'pages/Parent/LeaveRequests.jsx'
    ]) {
      const src = readFrontendSource(relPath);
      expect(src).toContain('min-w-0 max-w-full overflow-hidden');
      expect(src).toContain('ExpandableReasonText');
      expect(src).toContain('No reason provided');
    }

    const adminSrc = readFrontendSource('pages/Admin/LeaveManagement.jsx');
    expect(adminSrc).toContain('whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0 max-w-full overflow-hidden');

    const subSrc = readFrontendSource('pages/Admin/SubstitutionTimetable.jsx');
    expect(subSrc).toContain('whitespace-pre-wrap break-words [overflow-wrap:anywhere] block');
  });
});
