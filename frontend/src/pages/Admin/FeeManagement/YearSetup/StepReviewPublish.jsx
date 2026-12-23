import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LuCircleCheck as CheckCircle2,
  LuTriangleAlert as AlertTriangle,
  LuShieldCheck as ShieldCheck,
  LuRotateCcw as RotateCcw,
  LuInfo as Info
} from 'react-icons/lu';
import { feeYearSetupApi } from '../../../../api/feeYearSetup';
import { TableSkeleton } from '../../../../components/Skeleton';
import ConfirmModal from '../../../../components/ConfirmModal';

export default function StepReviewPublish({ academicYear, onJumpStep, onDataChanged }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [unpublishOpen, setUnpublishOpen] = useState(false);
  const [unpublishReason, setUnpublishReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await feeYearSetupApi.getReview();
      setReport(res?.data || null);
    } catch (err) {
      setError(err.message || 'Failed to load publish review report.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handlePublish = async () => {
    setBusy(true);
    try {
      const res = await feeYearSetupApi.publish();
      toast.success(res?.data?.message || `Published fee configuration for ${academicYear.label}.`);
      setConfirmPublish(false);
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to publish fee configuration.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnpublish = async (e) => {
    e.preventDefault();
    if (unpublishReason.trim().length < 3) {
      toast.error('Please enter a brief reason to unpublish.');
      return;
    }
    setBusy(true);
    try {
      await feeYearSetupApi.unpublish(unpublishReason.trim());
      toast.success(`Returned ${academicYear.label} fee configuration to editable Draft.`);
      setUnpublishOpen(false);
      setUnpublishReason('');
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to unpublish configuration.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <TableSkeleton rows={4} columns={3} />;
  if (error) return <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>;

  const counts = report?.counts || {};
  const blockers = report?.blockers || [];
  const warnings = report?.warnings || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Review & Publish Fee Configuration for {academicYear.label}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Publishing locks drafts into live {academicYear.label} fee structures without generating invoices or changing the current year.
          </p>
        </div>

        {report?.alreadyPublished && academicYear.status !== 'CLOSED' && !academicYear.isCurrent && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setUnpublishOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100 text-sm font-bold"
          >
            <RotateCcw size={15} /> Unpublish back to Draft
          </button>
        )}
      </div>

      {/* Invoice notice */}
      <div className="flex items-start gap-2.5 p-4 rounded-xl bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800/50 text-sm text-blue-900 dark:text-blue-200">
        <Info size={18} className="shrink-0 mt-0.5" />
        <span>
          {report?.invoiceGenerationMessage ||
            `Invoices for ${academicYear.label} can be generated after this year is made current.`}
        </span>
      </div>

      {/* Counts Grid */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Active Categories</div>
          <div className="text-2xl font-black mt-1">{counts.activeCategories ?? 0}</div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Collection Terms</div>
          <div className="text-2xl font-black mt-1">{counts.periodCount ?? 0}</div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Classes Covered</div>
          <div className="text-2xl font-black mt-1">
            {(counts.configuredClasses ?? 0) + (counts.noFeeClasses ?? 0)} / {counts.totalClasses ?? 0}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Confirmed Students</div>
          <div className="text-2xl font-black mt-1">{counts.confirmedStudents ?? 0}</div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Matched / Unassigned</div>
          <div className="text-xl font-black mt-1">
            {counts.assignedStudents ?? 0} / <span className="text-amber-600">{counts.unassignedStudents ?? 0}</span>
          </div>
        </div>
      </div>

      {/* Blockers */}
      {blockers.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-bold text-red-700 dark:text-red-400">
            Publish Blockers ({blockers.length})
          </h4>
          {blockers.map((b) => (
            <div
              key={b.code}
              className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-300"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                <span>{b.message}</span>
              </div>
              {b.step && b.step < 7 && (
                <button
                  type="button"
                  onClick={() => onJumpStep?.(b.step)}
                  className="px-3 py-1 rounded-lg bg-white dark:bg-slate-900 border border-red-300 text-xs font-bold text-red-700 hover:bg-red-100"
                >
                  Fix in Step {b.step}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Warnings */}
      {warnings.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-bold text-amber-800 dark:text-amber-300">
            Non-Blocking Warnings ({warnings.length})
          </h4>
          {warnings.map((w) => (
            <div
              key={w.code}
              className="flex items-start gap-2 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 text-sm text-amber-800 dark:text-amber-300"
            >
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              <span>{w.message}</span>
            </div>
          ))}
        </div>
      )}

      {report?.alreadyPublished ? (
        <div className="flex items-center gap-3 p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200">
          <CheckCircle2 size={22} className="shrink-0 text-emerald-600" />
          <div>
            <div className="font-bold">Fee Configuration Published for {academicYear.label}</div>
            <div className="text-xs text-emerald-700 dark:text-emerald-300 mt-0.5">
              Invoices for {academicYear.label} can be generated after this year is made current in Environment Setup.
            </div>
          </div>
        </div>
      ) : (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy || !report?.canPublish}
            onClick={() => setConfirmPublish(true)}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold shadow-sm transition-colors"
          >
            <ShieldCheck size={18} />
            Publish Fee Configuration for {academicYear.label}
          </button>
        </div>
      )}

      {unpublishOpen && (
        <form
          onSubmit={handleUnpublish}
          className="p-4 rounded-2xl border border-amber-300 bg-amber-50/60 dark:bg-amber-950/20 space-y-3"
        >
          <div className="text-sm font-bold text-slate-900 dark:text-white">
            Unpublish {academicYear.label} Fee Configuration
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Allowed only while 0 invoices exist for {academicYear.label}. Removes published unbilled structures/periods for {academicYear.label} and reopens drafts for editing.
          </p>
          <input
            type="text"
            required
            minLength={3}
            value={unpublishReason}
            onChange={(e) => setUnpublishReason(e.target.value)}
            placeholder="Reason for unpublishing (required for audit log)"
            className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setUnpublishOpen(false)}
              className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
            >
              Confirm Unpublish
            </button>
          </div>
        </form>
      )}

      <ConfirmModal
        isOpen={confirmPublish}
        onClose={() => setConfirmPublish(false)}
        onConfirm={handlePublish}
        title={`Publish Fee Configuration for ${academicYear.label}`}
        message={`Finalise ${counts.periodCount ?? 0} term(s) and ${counts.structureCount ?? 0} fee structure(s) covering ${(counts.configuredClasses ?? 0)} class(es) and ${counts.confirmedStudents ?? 0} confirmed student(s)? No invoices will be generated until ${academicYear.label} is made current.`}
        confirmText="Publish Configuration"
        type="success"
      />
    </div>
  );
}
