import React, { useEffect, useRef, useState } from 'react';
import { LuTriangleAlert as AlertTriangle, LuX as X } from 'react-icons/lu';
import { LEAVE_REASON_MAX, LEAVE_REASON_MIN, validateLeaveReason } from '../utils/leaveReason';

function LeaveReasonDialogContent({
  onBack,
  onConfirm,
  reason,
  onReasonChange,
  submitting,
  title,
  label,
  summary,
  placeholder,
  confirmLabel,
  submittingLabel,
  titleId,
  inputId,
  zIndex
}) {
  const [touched, setTouched] = useState(false);
  const textareaRef = useRef(null);

  useEffect(() => {
    const focusTimer = requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });

    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !submitting) {
        onBack?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [submitting, onBack]);

  const validation = validateLeaveReason(reason);
  const showError = (touched || validation.length > 0) && !validation.valid;

  const handleConfirmClick = () => {
    setTouched(true);
    if (!validation.valid || submitting) return;
    onConfirm?.(validation.trimmed);
  };

  return (
    <div
      className={`fixed inset-0 ${zIndex} flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm`}
      onClick={() => { if (!submitting) onBack?.(); }}
    >
      <div
        className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 w-full max-w-md overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6 space-y-4">
          <div className="flex justify-between items-start gap-3">
            <div className="p-3 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300 shrink-0">
              <AlertTriangle size={22} />
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={onBack}
              className="text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 p-2 rounded-full transition-colors disabled:opacity-50"
              aria-label="Back"
            >
              <X size={18} />
            </button>
          </div>

          <div>
            <h3 id={titleId} className="text-lg font-extrabold text-slate-900 dark:text-white">
              {title}
            </h3>
            {summary && (
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                {summary}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor={inputId}
              className="block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-1.5"
            >
              {label}
            </label>
            <textarea
              ref={textareaRef}
              id={inputId}
              rows={3}
              maxLength={LEAVE_REASON_MAX + 50}
              disabled={submitting}
              value={reason}
              onChange={(e) => {
                if (!touched) setTouched(true);
                onReasonChange?.(e.target.value);
              }}
              onBlur={() => setTouched(true)}
              placeholder={placeholder}
              aria-invalid={showError}
              className={`w-full px-3.5 py-2.5 rounded-xl border bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-sm font-medium focus:ring-2 focus:outline-none disabled:opacity-60 ${
                showError
                  ? 'border-red-400 dark:border-red-500 focus:ring-red-500'
                  : 'border-slate-200 dark:border-slate-700 focus:ring-primary-500'
              }`}
            />
            <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
              <span className={showError ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-400 dark:text-slate-500'}>
                {showError ? validation.error : `Minimum ${LEAVE_REASON_MIN} characters required`}
              </span>
              <span className={`font-semibold tabular-nums ${
                validation.length > LEAVE_REASON_MAX
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}>
                {validation.length}/{LEAVE_REASON_MAX}
              </span>
            </div>
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-slate-800/80 px-6 py-4 flex flex-col-reverse sm:flex-row sm:justify-end gap-3 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            disabled={submitting}
            onClick={onBack}
            className="w-full sm:w-auto px-4 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
          >
            Back
          </button>
          <button
            type="button"
            disabled={submitting || !validation.valid}
            onClick={handleConfirmClick}
            className="w-full sm:w-auto px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submitting ? submittingLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function LeaveReasonModal({
  isOpen,
  onBack,
  onConfirm,
  reason,
  onReasonChange,
  submitting = false,
  title,
  label,
  summary = '',
  placeholder = '',
  confirmLabel = 'Confirm',
  submittingLabel = 'Submitting...',
  titleId = 'leave-reason-modal-title',
  inputId = 'leave-reason-input',
  zIndex = 'z-[10000]'
}) {
  if (!isOpen) return null;

  return (
    <LeaveReasonDialogContent
      onBack={onBack}
      onConfirm={onConfirm}
      reason={reason}
      onReasonChange={onReasonChange}
      submitting={submitting}
      title={title}
      label={label}
      summary={summary}
      placeholder={placeholder}
      confirmLabel={confirmLabel}
      submittingLabel={submittingLabel}
      titleId={titleId}
      inputId={inputId}
      zIndex={zIndex}
    />
  );
}
