import React from 'react';
import LeaveReasonModal from './LeaveReasonModal';

export default function CancelLeaveModal({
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
      title="Cancel Approved Leave"
      label="Why are you cancelling this leave? (required)"
      summary={summary || 'Cancelling this approved leave will also cancel any linked substitution assignments.'}
      placeholder="Explain why this approved leave is being cancelled (min 5 characters)..."
      confirmLabel="Confirm"
      submittingLabel="Cancelling..."
      titleId="cancel-leave-modal-title"
      inputId="cancel-leave-reason-input"
      zIndex={zIndex}
    />
  );
}
