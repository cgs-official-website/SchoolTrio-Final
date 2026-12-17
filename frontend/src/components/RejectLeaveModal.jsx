import React from 'react';
import LeaveReasonModal from './LeaveReasonModal';

export default function RejectLeaveModal({
  isOpen,
  onBack,
  onConfirm,
  reason,
  onReasonChange,
  submitting = false,
  summary = '',
  zIndex = 'z-[10000]'
}) {
  return (
    <LeaveReasonModal
      isOpen={isOpen}
      onBack={onBack}
      onConfirm={onConfirm}
      reason={reason}
      onReasonChange={onReasonChange}
      submitting={submitting}
      title="Reject Leave"
      label="Why are you rejecting this leave? (required)"
      summary={summary || 'Please provide a clear reason so the applicant can see why this request was rejected.'}
      placeholder="Explain why this leave request is being rejected (min 5 characters)..."
      confirmLabel="Confirm"
      submittingLabel="Rejecting..."
      titleId="reject-leave-modal-title"
      inputId="reject-leave-reason-input"
      zIndex={zIndex}
    />
  );
}
