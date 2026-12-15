import React, { useState } from 'react';
import {
  LuCalendar as Calendar,
  LuCopy as Copy,
  LuCircleCheck as CheckCircle2,
  LuTriangleAlert as AlertTriangle,
  LuLock as Lock,
  LuX as X,
  LuPlus as Plus,
  LuClipboardCheck as ClipboardCheck
} from 'react-icons/lu';
import ConfirmModal from './ConfirmModal';

const STATUS_BADGE = {
  NOT_CONFIGURED: {
    label: 'Not Configured',
    cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
  },
  SETUP_REQUIRED: {
    label: 'Setup Required',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'
  },
  PARTIALLY_CONFIGURED: {
    label: 'Partially Configured',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'
  },
  COMPLETED: {
    label: 'Completed',
    cls: 'bg-primary-50 text-primary-700 border-primary-200 dark:bg-primary-900/30 dark:text-primary-300 dark:border-primary-800'
  }
};

export default function AcademicYearSetupPanel({
  moduleTitle,
  carryForwardLabel,
  unitLabel = 'item',
  academicYear,
  setup,
  hasWritePermission = false,
  showPendingOnly = false,
  onTogglePendingOnly,
  onCarryForward,
  onCompleteSetup,
  onCreateManual,
  busyAction = ''
}) {
  const [includeSuggestions, setIncludeSuggestions] = useState(true);
  const [confirmCarryOpen, setConfirmCarryOpen] = useState(false);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);

  if (!academicYear || !setup) return null;

  const badge = STATUS_BADGE[setup.status] || STATUS_BADGE.NOT_CONFIGURED;
  const isClosed = Boolean(setup.isReadOnly || academicYear.status === 'CLOSED');
  const isClasses = moduleTitle.toLowerCase().includes('class');

  const totalCount = isClasses ? setup.totalUnits : setup.totalSubjects;
  const assignedCount = isClasses ? setup.assignedUnits : setup.assignedSubjects;
  const pendingCount = isClasses ? setup.unassignedUnits : setup.unassignedSubjects;

  const sourceYear = setup.sourceYear;
  const canCarryForward =
    hasWritePermission &&
    !isClosed &&
    setup.status === 'SETUP_REQUIRED' &&
    Boolean(sourceYear);

  const handleConfirmCarryForward = async () => {
    setConfirmCarryOpen(false);
    if (onCarryForward) {
      await onCarryForward({
        sourceAcademicYearId: sourceYear?.id,
        includeTeacherSuggestions: includeSuggestions
      });
    }
  };

  const handleConfirmComplete = async () => {
    setReviewModalOpen(false);
    if (onCompleteSetup) {
      await onCompleteSetup();
    }
  };

  return (
    <div className="space-y-4 mb-6">
      {/* Compact Academic Year & Setup Status Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
            <Calendar size={13} className="text-primary-600" />
            Academic Year: {academicYear.label}
            {academicYear.isCurrent ? ' (Current)' : academicYear.status === 'CLOSED' ? ' (Closed)' : ' (Upcoming)'}
          </span>

          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${badge.cls}`}>
            {setup.status === 'COMPLETED' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
            Setup: {badge.label}
          </span>

          {totalCount > 0 && (
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {assignedCount} of {totalCount} {unitLabel}(s) have confirmed teachers
              {pendingCount > 0 ? ` (${pendingCount} pending)` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {pendingCount > 0 && typeof onTogglePendingOnly === 'function' && (
            <button
              type="button"
              onClick={onTogglePendingOnly}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                showPendingOnly
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'
              }`}
            >
              {showPendingOnly ? `Showing Pending (${pendingCount})` : `Show Pending Only (${pendingCount})`}
            </button>
          )}

          {setup.canComplete && hasWritePermission && !isClosed && (
            <button
              type="button"
              disabled={busyAction === 'complete'}
              onClick={() => setReviewModalOpen(true)}
              className="px-4 py-1.5 rounded-xl text-xs font-bold bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 flex items-center gap-1.5 transition-colors shadow-sm"
            >
              <ClipboardCheck size={15} />
              {busyAction === 'complete' ? 'Completing...' : 'Review & Complete Setup'}
            </button>
          )}
        </div>
      </div>

      {/* Closed / Historical Academic Year Read-Only Notice */}
      {isClosed && (
        <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 flex items-start gap-3">
          <div className="p-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 shrink-0">
            <Lock size={16} />
          </div>
          <div>
            <p className="text-sm font-bold text-slate-900 dark:text-white">
              Historical Academic Year ({academicYear.label}) — Read-Only
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
              Original {moduleTitle.toLowerCase()} and teacher assignments for this closed year are preserved for historical integrity and cannot be modified or deleted.
            </p>
          </div>
        </div>
      )}

      {/* Carry-Forward Setup Hero Card for Unconfigured Upcoming Year */}
      {canCarryForward && (
        <div className="bg-gradient-to-br from-primary-50/80 via-white to-emerald-50/40 dark:from-slate-900 dark:via-slate-900 dark:to-slate-800 border border-primary-200 dark:border-primary-800 rounded-3xl p-6 sm:p-8 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-3 max-w-2xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary-100 dark:bg-primary-900/40 text-primary-700 dark:text-primary-300 text-xs font-bold">
                <Copy size={13} /> Upcoming Academic Year Setup
              </div>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                Configure {moduleTitle} for {academicYear.label}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                No {moduleTitle.toLowerCase()} have been configured for <strong>{academicYear.label}</strong> yet. You can carry forward your structure from{' '}
                <strong>{sourceYear.label}</strong> (
                {isClasses
                  ? `${sourceYear.classCount} classes, ${sourceYear.sectionCount} sections`
                  : `${sourceYear.subjectCount} subjects`}
                ) without modifying {sourceYear.label} or duplicating student allocations.
              </p>

              <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeSuggestions}
                  onChange={(e) => setIncludeSuggestions(e.target.checked)}
                  className="mt-0.5 w-4 h-4 text-primary-600 rounded border-slate-300 dark:border-slate-600 focus:ring-primary-500"
                />
                <span>
                  Suggest previous year&apos;s teachers as optional quick picks{' '}
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    (assignments stay Pending / Not Assigned until you confirm or assign new teachers)
                  </span>
                </span>
              </label>
            </div>

            <div className="flex flex-col sm:flex-row lg:flex-col gap-3 shrink-0">
              <button
                type="button"
                disabled={busyAction === 'carry'}
                onClick={() => setConfirmCarryOpen(true)}
                className="px-6 py-3 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 disabled:opacity-50 shadow-sm flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              >
                <Copy size={18} />
                {busyAction === 'carry' ? 'Carrying Forward...' : carryForwardLabel}
              </button>
              {typeof onCreateManual === 'function' && (
                <button
                  type="button"
                  onClick={onCreateManual}
                  className="px-5 py-2.5 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 flex items-center justify-center gap-2 transition-colors"
                >
                  <Plus size={16} /> Start from Scratch
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Carry Forward Confirmation */}
      <ConfirmModal
        isOpen={confirmCarryOpen}
        onClose={() => setConfirmCarryOpen(false)}
        onConfirm={handleConfirmCarryForward}
        title={carryForwardLabel}
        message={`Copy ${moduleTitle.toLowerCase()} from ${sourceYear?.label || 'previous year'} into ${academicYear.label}? ${sourceYear?.label || 'The source year'} will remain unchanged, student allocations will not be copied, and teacher assignments will start as Pending / Not Assigned.`}
        confirmText="Carry Forward"
        type="info"
      />

      {/* Review & Validate Completion Modal */}
      {reviewModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-700">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-primary-50 text-primary-600 dark:bg-primary-900/30 dark:text-primary-400">
                  <ClipboardCheck size={20} />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Review & Complete Setup</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Academic Year {academicYear.label}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-3 text-sm">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 space-y-2">
                {isClasses ? (
                  <>
                    <div className="flex justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Total Classes Configured</span>
                      <span className="font-bold text-slate-900 dark:text-white">{setup.totalClasses}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Total Sections</span>
                      <span className="font-bold text-slate-900 dark:text-white">{setup.totalSections}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Total Subjects Configured</span>
                    <span className="font-bold text-slate-900 dark:text-white">{setup.totalSubjects}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Confirmed Teacher Assignments</span>
                  <span className="font-bold text-primary-600 dark:text-primary-400">{assignedCount} / {totalCount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Pending Assignments</span>
                  <span className="font-bold text-emerald-600">0</span>
                </div>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Marking this module as <strong>Completed</strong> validates your {academicYear.label} configuration without activating the academic year. You can still activate {academicYear.label} later from Environment Setup.
              </p>
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmComplete}
                className="px-5 py-2 bg-primary-600 text-white rounded-xl text-sm font-bold hover:bg-primary-700 transition-colors"
              >
                Mark Completed
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
