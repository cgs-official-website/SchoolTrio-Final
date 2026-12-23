import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  previewYearCarryForward,
  applyYearCarryForward,
  reverseYearCarryForwardBatch,
  listYearCarryForwardBatches,
  getYearCarryForwardReconciliation,
  reverseFeeWriteOff
} from '../../../api/invoices';
import DuesExportButtons from './DuesExportButtons';
import { notifyDataChanged } from '../../../utils/liveData';
import { yearStatusLabel, computeYearEndDefaultPair } from './yearLabelUtils';
import CarryForwardBatchDetailModal, { BatchDetailContent } from './CarryForwardBatchDetail';
import {
  LuArrowRightLeft as ArrowRightLeft,
  LuCheck as Check,
  LuCircleAlert as AlertCircle,
  LuEye as Eye,
  LuLoader as Loader,
  LuRotateCcw as RotateCcw,
  LuSearch as Search,
  LuShieldCheck as ShieldCheck
} from 'react-icons/lu';
import toast from 'react-hot-toast';

const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const todayStr = () => new Date().toISOString().slice(0, 10);

const pendingExportColumns = [
  { key: 'sno', label: 'S.No', value: (_, i) => i + 1 },
  { key: 'adm', label: 'Adm. No', value: (st) => st.admissionNumber || '' },
  { key: 'name', label: 'Student', value: (st) => st.studentName },
  { key: 'cls', label: 'Class & Sec', value: (st) => [st.className, st.sectionName].filter(Boolean).join(' - ') },
  { key: 'fees', label: 'Pending Fees', value: (st) => st.invoices.map((inv) => `${inv.feeName}: ${inv.netBalance} (due ${inv.dueDate})`).join('; ') },
  { key: 'net', label: 'Net Balance', value: (st) => Number(st.netTotal || 0), money: true }
];

export default function YearEndDuesPanel({
  years = [],
  currentYear = null,
  selectedYear = null,
  schoolName = '',
  hasEditPermission = false,
  onOpenInCollection = null
}) {
  const sortedYears = useMemo(
    () => [...years].sort((a, b) => String(a.startDate || a.label).localeCompare(String(b.startDate || b.label))),
    [years]
  );

  // Rule C: From defaults to selectedYear if it is not upcoming, else currentYear; To = next year after From.
  const defaultPair = useMemo(
    () => computeYearEndDefaultPair(sortedYears, selectedYear, currentYear),
    [sortedYears, selectedYear, currentYear]
  );

  const [fromYearId, setFromYearId] = useState(defaultPair.fromId);
  const [toYearId, setToYearId] = useState(defaultPair.toId);
  const [search, setSearch] = useState('');
  const [targetDueDate, setTargetDueDate] = useState(() => todayStr());
  const [includeLateFee, setIncludeLateFee] = useState(false);
  const [notes, setNotes] = useState('');

  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  const [reconciliation, setReconciliation] = useState(null);
  const [batches, setBatches] = useState([]);
  const [writeOffs, setWriteOffs] = useState([]);
  const [batchesLoading, setBatchesLoading] = useState(false);

  // Target-year read-only Opening Balance batches & reconciliation when header selects a target year
  const [targetBatches, setTargetBatches] = useState([]);
  const [targetRecon, setTargetRecon] = useState(null);

  // Batch detail modal state
  const [detailBatchId, setDetailBatchId] = useState(null);
  const [detailRefreshKey, setDetailRefreshKey] = useState(0);

  // Selected students & per-student decisions: Map studentId -> { selected, action, reason }
  const [decisions, setDecisions] = useState({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState(null);

  // Reverse modal state ({ type: 'batch' | 'writeoff', id, label })
  const [reverseTarget, setReverseTarget] = useState(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  // Sync From/To defaults whenever the global header selectedYear or currentYear changes
  const headerSyncKey = `${selectedYear?.id || ''}|${currentYear?.id || ''}`;
  useEffect(() => {
    if (defaultPair.fromId) setFromYearId(defaultPair.fromId);
    if (defaultPair.toId) setToYearId(defaultPair.toId);
    setLastResult(null);
  }, [headerSyncKey, defaultPair.fromId, defaultPair.toId]);

  const selectedYearId = selectedYear?.id || null;
  const loadData = useCallback(async () => {
    if (!fromYearId || !toYearId || fromYearId === toYearId) {
      setPreview(null);
      setReconciliation(null);
      setPreviewError(sortedYears.length < 2 ? 'Configure at least two academic years to run Year-end Dues.' : 'Select distinct Source and Target academic years.');
      return;
    }

    setPreviewLoading(true);
    setBatchesLoading(true);
    setPreviewError('');
    try {
      const [prevRes, reconRes, batchRes, targetBatchRes, targetReconRes] = await Promise.all([
        previewYearCarryForward({ fromYearId, toYearId, search: search.trim() || undefined }),
        getYearCarryForwardReconciliation(fromYearId),
        listYearCarryForwardBatches({ fromYearId }),
        selectedYearId
          ? listYearCarryForwardBatches({ toYearId: selectedYearId }).catch(() => ({ data: [] }))
          : Promise.resolve({ data: [] }),
        selectedYearId && selectedYearId !== fromYearId
          ? getYearCarryForwardReconciliation(selectedYearId).catch(() => ({ data: null }))
          : Promise.resolve({ data: null })
      ]);
      const data = prevRes?.data || null;
      setPreview(data);
      setReconciliation(reconRes?.data || null);
      setBatches(Array.isArray(batchRes?.data) ? batchRes.data : []);
      setWriteOffs(Array.isArray(batchRes?.writeOffs) ? batchRes.writeOffs : []);
      setTargetBatches((Array.isArray(targetBatchRes?.data) ? targetBatchRes.data : []).filter((b) => b.status === 'APPLIED'));
      setTargetRecon(selectedYearId === fromYearId ? (reconRes?.data || null) : (targetReconRes?.data || null));
      setDetailRefreshKey((k) => k + 1);

      // Initialize per-student decisions for newly seen students
      setDecisions((prev) => {
        const next = { ...prev };
        for (const st of data?.students || []) {
          if (!next[st.studentId]) {
            next[st.studentId] = { selected: true, action: 'CARRY_FORWARD', reason: '' };
          }
        }
        return next;
      });
    } catch (err) {
      setPreview(null);
      setPreviewError(err?.message || 'Could not load carry-forward preview.');
    } finally {
      setPreviewLoading(false);
      setBatchesLoading(false);
    }
  }, [fromYearId, toYearId, search, sortedYears.length, selectedYearId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const selectedItems = useMemo(() => {
    const list = [];
    for (const st of preview?.students || []) {
      const d = decisions[st.studentId];
      if (!d?.selected) continue;
      list.push({
        studentId: st.studentId,
        studentName: st.studentName,
        admissionNumber: st.admissionNumber,
        netTotal: st.netTotal,
        invoiceCount: st.invoices.length,
        action: d.action || 'CARRY_FORWARD',
        reason: (d.reason || '').trim()
      });
    }
    return list;
  }, [preview, decisions]);

  const selectionSummary = useMemo(() => {
    const carry = selectedItems.filter((i) => i.action === 'CARRY_FORWARD');
    const wo = selectedItems.filter((i) => i.action === 'WRITE_OFF');
    return {
      carryStudents: carry.length,
      carryInvoices: carry.reduce((s, i) => s + i.invoiceCount, 0),
      carryAmount: carry.reduce((s, i) => s + i.netTotal, 0),
      woStudents: wo.length,
      woInvoices: wo.reduce((s, i) => s + i.invoiceCount, 0),
      woAmount: wo.reduce((s, i) => s + i.netTotal, 0),
      missingReasons: wo.some((i) => !i.reason)
    };
  }, [selectedItems]);

  const setStudentDecision = (studentId, patch) => {
    setDecisions((prev) => ({
      ...prev,
      [studentId]: {
        selected: true,
        action: 'CARRY_FORWARD',
        reason: '',
        ...(prev[studentId] || {}),
        ...patch
      }
    }));
  };

  const selectAllStudents = (checked) => {
    setDecisions((prev) => {
      const next = { ...prev };
      for (const st of preview?.students || []) {
        next[st.studentId] = {
          action: 'CARRY_FORWARD',
          reason: '',
          ...(next[st.studentId] || {}),
          selected: checked
        };
      }
      return next;
    });
  };

  const handleApplyConfirmed = async () => {
    if (submitting || !hasEditPermission) return;
    if (selectionSummary.missingReasons) {
      toast.error('Enter a reason for every student marked as Write Off.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await applyYearCarryForward({
        fromYearId,
        toYearId,
        targetDueDate,
        includeLateFee,
        notes: notes.trim() || undefined,
        items: selectedItems.map((i) => ({
          studentId: i.studentId,
          action: i.action,
          ...(i.action === 'WRITE_OFF' ? { reason: i.reason } : {})
        }))
      });
      const result = res?.data || {};
      setLastResult(result);
      setConfirmOpen(false);
      if (result.alreadyApplied) {
        toast.success(result.message || 'Selected dues were already processed.');
      } else {
        toast.success(
          `Processed ${result.carriedCount || 0} carried (${money(result.carriedTotal)}) and ${result.writtenOffCount || 0} written off (${money(result.writtenOffTotal)}).`
        );
      }
      notifyDataChanged('fees');
      notifyDataChanged('invoices');
      await loadData();
    } catch (err) {
      toast.error(err?.message || 'Failed to apply Year-end Dues.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseConfirmed = async () => {
    if (!reverseTarget || reversing || !reverseReason.trim()) return;
    setReversing(true);
    try {
      if (reverseTarget.type === 'batch') {
        await reverseYearCarryForwardBatch(reverseTarget.id, { reason: reverseReason.trim() });
        toast.success('Carry-forward batch reversed and pending invoices restored.');
      } else {
        await reverseFeeWriteOff(reverseTarget.id, { reason: reverseReason.trim() });
        toast.success('Write-off reversed and invoice restored to Pending.');
      }
      setReverseTarget(null);
      setReverseReason('');
      notifyDataChanged('fees');
      notifyDataChanged('invoices');
      await loadData();
    } catch (err) {
      toast.error(err?.message || 'Reversal failed.');
    } finally {
      setReversing(false);
    }
  };

  const canProceed =
    hasEditPermission &&
    preview?.canApply &&
    reconciliation?.balanced !== false &&
    selectedItems.length > 0 &&
    !selectionSummary.missingReasons &&
    Boolean(targetDueDate);

  return (
    <div className="space-y-6">
      {/* Year & Config Selector */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
              <ArrowRightLeft size={18} className="text-primary-600" />
              Year-end Dues Carry Forward &amp; Write Off
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Optional year-end close: carry pending net balances cleanly as opening dues into the next year, or write off uncollectable dues with audit history.
            </p>
          </div>
          {preview && preview.students?.length === 0 && !search.trim() && batches.some((b) => b.status === 'APPLIED') && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-900 dark:text-emerald-200">
              <span>All dues of {preview.fromYear?.label} have been carried forward.</span>
              <button
                type="button"
                onClick={() => setDetailBatchId(batches.find((b) => b.status === 'APPLIED').id)}
                className="underline font-black text-emerald-700 dark:text-emerald-300 hover:opacity-80"
              >
                View batch details
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
          <div>
            <label htmlFor="ycf-from" className="block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">From Academic Year</label>
            <select
              id="ycf-from"
              value={fromYearId}
              onChange={(e) => { setFromYearId(e.target.value); setLastResult(null); }}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-800 dark:text-slate-100"
            >
              {sortedYears.map((y) => (
                <option key={y.id} value={y.id}>{y.label} ({yearStatusLabel(y, currentYear)})</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ycf-to" className="block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">To Academic Year</label>
            <select
              id="ycf-to"
              value={toYearId}
              onChange={(e) => { setToYearId(e.target.value); setLastResult(null); }}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-800 dark:text-slate-100"
            >
              {sortedYears.map((y) => (
                <option key={y.id} value={y.id}>{y.label} ({yearStatusLabel(y, currentYear)})</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ycf-due" className="block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">Opening Balance Due Date</label>
            <input
              id="ycf-due"
              type="date"
              value={targetDueDate}
              onChange={(e) => setTargetDueDate(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-800 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ycf-search" className="block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">Filter Student / Fee</label>
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="ycf-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name, Adm no, Fee…"
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={includeLateFee}
              onChange={(e) => setIncludeLateFee(e.target.checked)}
              className="rounded accent-primary-600"
            />
            Carry accrued late fee notes on opening balance invoices
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={300}
            placeholder="Optional batch notes (e.g. End of 2025-2026 close)"
            className="flex-1 min-w-[220px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Reconciliation Summary Card */}
      {reconciliation && (
        <div className={`rounded-3xl border p-5 shadow-sm ${reconciliation.balanced
            ? 'bg-emerald-50/50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-800/60'
            : 'bg-red-50 dark:bg-red-900/20 border-red-300 dark:border-red-800'
          }`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <ShieldCheck size={18} className={reconciliation.balanced ? 'text-emerald-600' : 'text-red-600'} />
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                Financial Reconciliation — {reconciliation.academicYear?.label}
              </h3>
            </div>
            <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${reconciliation.balanced
                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
              }`}>
              {reconciliation.balanced ? 'Balanced (0 difference)' : `Unbalanced (${money(reconciliation.difference)})`}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
            <ReconCell label="Expected (Net)" value={money(reconciliation.expected)} />
            <ReconCell label="Collected" value={money(reconciliation.collected)} tone="emerald" />
            <ReconCell label="Carried Forward" value={money(reconciliation.carriedForward)} tone="indigo" />
            <ReconCell label="Pending" value={money(reconciliation.pending)} tone="amber" />
            <ReconCell label="Written Off" value={money(reconciliation.writtenOff)} tone="slate" />
          </div>
          {reconciliation.openingBalance?.expected > 0 && (
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-3">
              Opening balance carried from earlier years into {reconciliation.academicYear?.label}: <b>{money(reconciliation.openingBalance.expected)}</b> (Pending: {money(reconciliation.openingBalance.pending)} · Collected: {money(reconciliation.openingBalance.collected)})
            </p>
          )}
        </div>
      )}

      {lastResult && !lastResult.alreadyApplied && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 dark:bg-emerald-900/20 dark:border-emerald-800 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
          <Check size={18} className="shrink-0 text-emerald-600" />
          <span>
            Year-end batch applied: <b>{lastResult.carriedCount}</b> carried forward ({money(lastResult.carriedTotal)}), <b>{lastResult.writtenOffCount}</b> written off ({money(lastResult.writtenOffTotal)}). All year ledgers remain balanced.
          </span>
        </div>
      )}

      {/* Preview Table */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
        {previewError ? (
          <div className="p-8 text-center text-sm text-red-600 dark:text-red-400 flex flex-col items-center gap-2">
            <AlertCircle size={22} />
            <span>{previewError}</span>
          </div>
        ) : previewLoading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader size={18} className="animate-spin" /> Loading preview…
          </div>
        ) : !preview ? null : (
          <>
            {preview.blockReason && (
              <div className="px-5 py-3 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <AlertCircle size={15} />
                <span>{preview.blockReason}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
              <div className="text-xs text-slate-600 dark:text-slate-300 space-x-3">
                <span><b>{preview.summary?.studentCount || 0}</b> students</span>
                <span><b>{preview.summary?.invoiceCount || 0}</b> pending invoices</span>
                <span>Total Net Due: <b>{money(preview.summary?.totalNetBalance)}</b></span>
                {preview.summary?.withoutToYearEnrollmentCount > 0 && (
                  <span className="text-amber-700 dark:text-amber-300 font-semibold">
                    ({preview.summary.withoutToYearEnrollmentCount} not yet enrolled in {preview.toYear?.label})
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <DuesExportButtons
                  title={`Year-end pending dues - ${preview.fromYear?.label || ''}`}
                  fileName={`Year_End_Pending_${preview.fromYear?.label || ''}`}
                  schoolName={schoolName}
                  columns={pendingExportColumns}
                  rows={preview.students || []}
                />
                <button type="button" onClick={() => selectAllStudents(true)} className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">Select all</button>
                <button type="button" onClick={() => selectAllStudents(false)} className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">Clear</button>
                <button
                  type="button"
                  disabled={!canProceed}
                  onClick={() => setConfirmOpen(true)}
                  className="px-4 py-1.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Apply Selected ({selectedItems.length})
                </button>
              </div>
            </div>

            {preview.students.length === 0 ? (
              (() => {
                const appliedBatch = batches.find((b) => b.status === 'APPLIED');
                if (!search.trim() && appliedBatch) {
                  return (
                    <div className="p-10 text-center space-y-3">
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                        All dues of {preview.fromYear?.label} have been carried forward.
                      </p>
                      <button
                        type="button"
                        onClick={() => setDetailBatchId(appliedBatch.id)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold transition-colors"
                      >
                        <Eye size={14} /> View batch details
                      </button>
                    </div>
                  );
                }
                return (
                  <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                    No pending dues remain in {preview.fromYear?.label}.
                  </div>
                );
              })()
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left border-collapse min-w-max">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/60 text-xs font-bold uppercase tracking-wider text-slate-500">
                      <th className="px-4 py-3 w-10">Pick</th>
                      <th className="px-4 py-3">Student</th>
                      <th className="px-4 py-3">{preview.toYear?.label} Enrollment</th>
                      <th className="px-4 py-3">Pending Fees</th>
                      <th className="px-4 py-3 text-right">Net Balance</th>
                      <th className="px-4 py-3">Action</th>
                      <th className="px-4 py-3">Write-off Reason (if Write Off)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.students.map((st) => {
                      const d = decisions[st.studentId] || { selected: true, action: 'CARRY_FORWARD', reason: '' };
                      return (
                        <tr key={st.studentId} className="border-t border-slate-100 dark:border-slate-800 align-top">
                          <td className="px-4 py-3">
                            <input
                              type="checkbox"
                              checked={Boolean(d.selected)}
                              onChange={(e) => setStudentDecision(st.studentId, { selected: e.target.checked })}
                              className="rounded accent-primary-600 mt-1"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-bold text-slate-900 dark:text-white">{st.studentName}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Adm {st.admissionNumber} · {[st.className, st.sectionName].filter(Boolean).join(' - ') || '—'} · {st.studentStatus}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {st.enrolledInToYear ? (
                              <span className="px-2 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">
                                {st.toYearClassSection || 'Enrolled'} ({st.toYearEnrollmentStatus})
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                                Not enrolled in {preview.toYear?.label}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                            {st.invoices.map((inv) => (
                              <div key={inv.id}>
                                {inv.feeName}: {money(inv.netBalance)} <span className="text-slate-400">(due {inv.dueDate})</span>
                              </div>
                            ))}
                          </td>
                          <td className="px-4 py-3 text-right font-black tabular-nums text-slate-900 dark:text-white">
                            {money(st.netTotal)}
                          </td>
                          <td className="px-4 py-3">
                            <select
                              value={d.action || 'CARRY_FORWARD'}
                              onChange={(e) => setStudentDecision(st.studentId, { action: e.target.value })}
                              disabled={!hasEditPermission || !d.selected}
                              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
                            >
                              <option value="CARRY_FORWARD">Carry forward</option>
                              <option value="WRITE_OFF">Write off</option>
                            </select>
                          </td>
                          <td className="px-4 py-3">
                            {d.action === 'WRITE_OFF' && d.selected ? (
                              <input
                                type="text"
                                value={d.reason || ''}
                                onChange={(e) => setStudentDecision(st.studentId, { reason: e.target.value })}
                                placeholder="Mandatory write-off reason…"
                                maxLength={300}
                                className={`w-56 px-2.5 py-1.5 rounded-xl border text-xs bg-white dark:bg-slate-900 ${!(d.reason || '').trim() ? 'border-red-400' : 'border-slate-200 dark:border-slate-700'
                                  }`}
                              />
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      {/* Batch History & Reversal */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-black text-slate-900 dark:text-white">Carry-Forward Batch History</h3>
          {batchesLoading && <Loader size={15} className="animate-spin text-slate-400" />}
        </div>
        {batches.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">No carry-forward batches recorded yet for this source year.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Route</th>
                  <th className="px-4 py-2.5">Carried Forward</th>
                  <th className="px-4 py-2.5">Written Off</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr
                    key={b.id}
                    onClick={() => setDetailBatchId(b.id)}
                    className="border-t border-slate-100 dark:border-slate-800 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer"
                  >
                    <td className="px-4 py-2.5">{new Date(b.createdAt).toLocaleDateString('en-IN')}</td>
                    <td className="px-4 py-2.5 font-semibold">{b.fromYear?.label} → {b.toYear?.label}</td>
                    <td className="px-4 py-2.5">
                      {b.carriedCount} ({money(b.carriedTotal)})
                      {b.paidCarriedCount > 0 && (
                        <span className="block text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                          {b.paidCarriedCount} paid since
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">{b.writtenOffCount} ({money(b.writtenOffTotal)})</td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded-full font-bold ${b.status === 'APPLIED'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300'
                          : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                        }`}>{b.status}</span>
                    </td>
                    <td className="px-4 py-2.5 text-right space-x-2" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => setDetailBatchId(b.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold"
                      >
                        <Eye size={12} /> View details
                      </button>
                      {b.status === 'APPLIED' && hasEditPermission && (
                        b.canReverse !== false ? (
                          <button
                            type="button"
                            onClick={() => { setReverseTarget({ type: 'batch', id: b.id, label: `${b.fromYear?.label} → ${b.toYear?.label}` }); setReverseReason(''); }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 font-bold"
                          >
                            <RotateCcw size={12} /> Reverse batch
                          </button>
                        ) : (
                          <span
                            title={b.reverseBlockReason || 'Batch reversal is blocked'}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 font-semibold"
                          >
                            {b.reverseBlockReason || 'Reversal locked'}
                          </span>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {writeOffs.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-700 p-4 space-y-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">Write-off Audit Records</h4>
            <div className="space-y-1.5">
              {writeOffs.map((w) => (
                <div key={w.id} className="flex flex-wrap items-center justify-between gap-2 text-xs rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2">
                  <div>
                    <b>{w.studentName}</b> · {w.invoice?.feeName} · <b>{money(w.amount)}</b> · Reason: <i>{w.reason}</i>
                    <span className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-bold ${w.status === 'ACTIVE' ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'}`}>{w.status}</span>
                  </div>
                  {w.status === 'ACTIVE' && hasEditPermission && (
                    <button
                      type="button"
                      onClick={() => { setReverseTarget({ type: 'writeoff', id: w.id, label: `${w.studentName} (${w.invoice?.feeName})` }); setReverseReason(''); }}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 font-bold hover:bg-white dark:hover:bg-slate-700"
                    >
                      Reverse write-off
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Target-year read-only Opening Balance section when header year is target of applied batch(es) */}
      {selectedYear && targetBatches.length > 0 && (
        <div className="space-y-4">
          {targetRecon && (
            <div className="rounded-3xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/50 dark:bg-indigo-900/10 p-4 text-xs text-indigo-950 dark:text-indigo-200 flex flex-wrap items-center justify-between gap-3">
              <span>
                <b>{selectedYear.label}</b> Opening Balance Reconciliation (separate from {selectedYear.label} fee income {money(targetRecon.expected)}):
              </span>
              <span className="font-bold space-x-3 tabular-nums">
                <span>Opening Balance: {money(targetRecon.openingBalance?.expected)}</span>
                <span className="text-emerald-700 dark:text-emerald-300">Collected: {money(targetRecon.openingBalance?.collected)}</span>
                <span className="text-amber-700 dark:text-amber-300">Pending: {money(targetRecon.openingBalance?.pending)}</span>
              </span>
            </div>
          )}
          {targetBatches.map((tb) => (
            <div key={tb.id} className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm p-5">
              <BatchDetailContent
                batchId={tb.id}
                schoolName={schoolName}
                mode="openingBalance"
                hasEditPermission={hasEditPermission}
                onOpenInCollection={onOpenInCollection}
                refreshKey={detailRefreshKey}
              />
            </div>
          ))}
        </div>
      )}

      {/* Batch Detail Drawer / Modal */}
      <CarryForwardBatchDetailModal
        batchId={detailBatchId}
        schoolName={schoolName}
        hasEditPermission={hasEditPermission}
        onOpenInCollection={(item) => {
          setDetailBatchId(null);
          onOpenInCollection?.(item);
        }}
        onRequestReverse={(b) => {
          setDetailBatchId(null);
          setReverseTarget({ type: 'batch', id: b.id, label: `${b.fromYear?.label} → ${b.toYear?.label}` });
          setReverseReason('');
        }}
        onClose={() => setDetailBatchId(null)}
        refreshKey={detailRefreshKey}
      />

      {/* Confirmation Dialog */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-slate-900 dark:text-white">Confirm Year-end Dues</h3>
            <div className="text-sm text-slate-600 dark:text-slate-300 space-y-1.5">
              <p>From <b>{preview?.fromYear?.label}</b> to <b>{preview?.toYear?.label}</b> (due {targetDueDate})</p>
              <p>• Carry Forward: <b>{selectionSummary.carryStudents}</b> students ({selectionSummary.carryInvoices} fees) = <b>{money(selectionSummary.carryAmount)}</b></p>
              <p>• Write Off: <b>{selectionSummary.woStudents}</b> students ({selectionSummary.woInvoices} fees) = <b>{money(selectionSummary.woAmount)}</b></p>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setConfirmOpen(false)} disabled={submitting} className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold">Cancel</button>
              <button type="button" onClick={handleApplyConfirmed} disabled={submitting} className="px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold flex items-center gap-1.5">
                {submitting && <Loader size={13} className="animate-spin" />} Confirm &amp; Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reversal Modal */}
      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-slate-900 dark:text-white">
              Reverse {reverseTarget.type === 'batch' ? 'Carry-Forward Batch' : 'Fee Write-Off'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">{reverseTarget.label}</p>
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Reason (required)</label>
              <input
                type="text"
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="Enter audit reason for reversal…"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setReverseTarget(null)} disabled={reversing} className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold">Cancel</button>
              <button type="button" onClick={handleReverseConfirmed} disabled={reversing || reverseReason.trim().length < 3} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-40 flex items-center gap-1.5">
                {reversing && <Loader size={13} className="animate-spin" />} Confirm Reversal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ReconCell({ label, value, tone = 'slate' }) {
  const tones = {
    emerald: 'text-emerald-700 dark:text-emerald-300',
    indigo: 'text-indigo-700 dark:text-indigo-300',
    amber: 'text-amber-700 dark:text-amber-300',
    slate: 'text-slate-700 dark:text-slate-200'
  };
  return (
    <div className="rounded-2xl bg-white/80 dark:bg-slate-900/70 px-3 py-2 border border-slate-200/70 dark:border-slate-700/60">
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
      <p className={`text-sm font-black tabular-nums mt-0.5 ${tones[tone]}`}>{value}</p>
    </div>
  );
}
