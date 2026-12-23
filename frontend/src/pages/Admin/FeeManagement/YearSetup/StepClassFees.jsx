import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LuPlus as Plus,
  LuCopy as Copy,
  LuTrash2 as Trash,
  LuPencil as Edit2,
  LuX as X,
  LuTriangleAlert as AlertTriangle,
  LuCircleCheck as CheckCircle2
} from 'react-icons/lu';
import { feeYearSetupApi, formatRupees } from '../../../../api/feeYearSetup';
import { FEE_TYPE_LABELS } from '../../../../api/feeEntries';
import { TableSkeleton } from '../../../../components/Skeleton';
import ConfirmModal from '../../../../components/ConfirmModal';
import FeeEntryTargetPicker from '../FeeEntry/FeeEntryTargetPicker';

export default function StepClassFees({ academicYear, sourceYear, isEditable, setup, onDataChanged }) {
  const [classSummary, setClassSummary] = useState([]);
  const [sections, setSections] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [activeCategories, setActiveCategories] = useState([]);
  const [periods, setPeriods] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const [previewData, setPreviewData] = useState(null);
  const [classMappings, setClassMappings] = useState({});
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingDraft, setEditingDraft] = useState(null);
  const [form, setForm] = useState({
    feeCategoryId: '',
    targetType: 'CLASS',
    targetIds: [],
    gender: '',
    amount: '',
    dueDate: academicYear.startDate || '',
    collectionPeriodDraftId: '',
    notes: ''
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [clsRes, draftRes, catRes, periodRes] = await Promise.all([
        feeYearSetupApi.getClasses(),
        feeYearSetupApi.listStructureDrafts(),
        feeYearSetupApi.listCategoryConfigs(),
        feeYearSetupApi.listPeriodDrafts()
      ]);
      setClassSummary(clsRes?.data?.classes || []);
      setSections(clsRes?.data?.sections || []);
      setDrafts(draftRes?.data || []);
      setActiveCategories((catRes?.data || []).filter((c) => c.isActive));
      setPeriods(periodRes?.data || []);
    } catch (err) {
      setError(err.message || 'Failed to load class-wise fee configuration.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openCarryForwardPreview = async (nextMappings = classMappings) => {
    setBusy(true);
    try {
      const res = await feeYearSetupApi.carryForwardStructures(
        { sourceYearId: sourceYear?.id, classMappings: nextMappings },
        { dryRun: true }
      );
      setPreviewData(res?.data || null);
    } catch (err) {
      toast.error(err.message || 'Failed to preview carry forward structures.');
    } finally {
      setBusy(false);
    }
  };

  const applyCarryForward = async () => {
    setBusy(true);
    try {
      const res = await feeYearSetupApi.carryForwardStructures({
        sourceYearId: sourceYear?.id,
        classMappings
      });
      const d = res?.data || {};
      toast.success(
        `Copied ${d.structuresAdded ?? 0} draft(s) (${d.alreadyCarried ?? 0} already present, ${d.skipped ?? 0} skipped).`
      );
      setPreviewData(null);
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to carry forward structures.');
    } finally {
      setBusy(false);
    }
  };

  const toggleNoFeeClass = async (classId) => {
    if (!isEditable) return;
    const current = new Set(setup?.noFeeClassIds || []);
    if (current.has(classId)) current.delete(classId);
    else current.add(classId);
    setBusy(true);
    try {
      await feeYearSetupApi.setNoFeeClasses(Array.from(current));
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to update No-Fee class list.');
    } finally {
      setBusy(false);
    }
  };

  const openCreateForm = (preselectClassId = null) => {
    setEditingDraft(null);
    setForm({
      feeCategoryId: activeCategories[0]?.feeCategoryId || '',
      targetType: 'CLASS',
      targetIds: preselectClassId ? [preselectClassId] : [],
      gender: '',
      amount: '',
      dueDate: periods[0]?.dueDate || academicYear.startDate || '',
      collectionPeriodDraftId: periods[0]?.id || '',
      notes: ''
    });
    setFormOpen(true);
  };

  const openEditForm = (d) => {
    setEditingDraft(d);
    setForm({
      feeCategoryId: d.feeCategoryId,
      targetType: d.targetType,
      targetIds: d.targetIds || [],
      gender: d.gender || '',
      amount: String(d.amount),
      dueDate: d.dueDate,
      collectionPeriodDraftId: d.collectionPeriodDraftId || '',
      notes: d.notes || ''
    });
    setFormOpen(true);
  };

  const handleSaveDraft = async (e) => {
    e.preventDefault();
    if (!isEditable) return;
    setBusy(true);
    try {
      const payload = {
        feeCategoryId: form.feeCategoryId,
        targetType: form.targetType,
        targetIds: form.targetType === 'ALL_STUDENT' ? [] : form.targetIds,
        gender: form.gender || null,
        amount: Number(form.amount),
        dueDate: form.dueDate,
        collectionPeriodDraftId: form.collectionPeriodDraftId || null,
        notes: form.notes.trim() || null
      };
      if (editingDraft) {
        await feeYearSetupApi.updateStructureDraft(editingDraft.id, payload);
        toast.success('Updated fee structure draft.');
      } else {
        await feeYearSetupApi.createStructureDraft(payload);
        toast.success('Created fee structure draft.');
      }
      setFormOpen(false);
      setEditingDraft(null);
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to save fee structure draft.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDraft = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await feeYearSetupApi.deleteStructureDraft(deleteTarget.id);
      toast.success('Fee structure draft removed.');
      setDeleteTarget(null);
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to delete draft.');
    } finally {
      setBusy(false);
    }
  };

  const classesForPicker = classSummary.map((c) => ({ id: c.classId, name: c.className }));
  const sectionsForPicker = sections.map((s) => ({
    id: s.sectionId,
    name: s.name,
    classId: s.classId,
    className: classSummary.find((c) => c.classId === s.classId)?.className || ''
  }));

  if (loading) return <TableSkeleton rows={5} columns={5} />;
  if (error) {
    return (
      <div className="p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-sm text-red-700 dark:text-red-300">
        {error}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Class-wise Fee Structure Drafts for {academicYear.label}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Configure fee drafts per class, section, or student. Editing drafts never alters previous years or creates invoices.
          </p>
        </div>
        {isEditable && (
          <div className="flex flex-wrap gap-2">
            {sourceYear && (
              <button
                type="button"
                disabled={busy}
                onClick={() => openCarryForwardPreview()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 text-sm font-bold hover:bg-emerald-100"
              >
                <Copy size={15} /> Carry Forward from {sourceYear.label}
              </button>
            )}
            <button
              type="button"
              disabled={busy || activeCategories.length === 0 || classSummary.length === 0}
              onClick={() => openCreateForm(null)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white text-sm font-bold"
            >
              <Plus size={16} /> Add Fee Structure Draft
            </button>
          </div>
        )}
      </div>

      {activeCategories.length === 0 && isEditable && (
        <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-sm text-amber-800 dark:text-amber-300">
          Enable at least one fee category in Step 1 before adding new fee structure drafts.
        </div>
      )}

      {previewData && (
        <div className="p-5 rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 dark:text-white">
                Carry Forward Preview from {previewData.sourceYear?.label}
              </h4>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Ready to copy: <strong>{previewData.structuresToAdd}</strong> | Already present: <strong>{previewData.alreadyCarried}</strong> | Skipped: <strong>{previewData.skipped}</strong>
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || previewData.structuresToAdd === 0}
                onClick={applyCarryForward}
                className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold"
              >
                Confirm & Copy ({previewData.structuresToAdd})
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
            <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Optional Class Re-mapping:</span>
            {Array.from(
              new Set(
                (previewData.items || [])
                  .filter((i) => i.targetType === 'CLASS')
                  .flatMap((i) => i.sourceTargetIds || [])
              )
            ).map((srcClassId) => {
              const matchedItem = (previewData.items || []).find(
                (i) => i.targetType === 'CLASS' && (i.sourceTargetIds || []).includes(srcClassId)
              );
              const currentTarget =
                Object.prototype.hasOwnProperty.call(classMappings, srcClassId)
                  ? classMappings[srcClassId] || ''
                  : matchedItem?.targetIds?.[0] || '';
              const srcLabel = classSummary.find((c) => c.classId === srcClassId)?.className || srcClassId.slice(0, 8);
              return (
                <label key={srcClassId} className="inline-flex items-center gap-1.5 text-xs">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">{srcLabel} →</span>
                  <select
                    value={currentTarget}
                    onChange={(e) => {
                      const nextMap = { ...classMappings, [srcClassId]: e.target.value || null };
                      setClassMappings(nextMap);
                      openCarryForwardPreview(nextMap);
                    }}
                    className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="">Skip</option>
                    {classSummary.map((c) => (
                      <option key={c.classId} value={c.classId}>{c.className}</option>
                    ))}
                  </select>
                </label>
              );
            })}
          </div>

          <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 uppercase">
                <tr>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Target</th>
                  <th className="px-3 py-2">Amount</th>
                  <th className="px-3 py-2">Due Date</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(previewData.items || []).map((item) => (
                  <tr key={item.sourceStructureId}>
                    <td className="px-3 py-2 font-semibold">{item.name}</td>
                    <td className="px-3 py-2">{FEE_TYPE_LABELS[item.targetType] || item.targetType}</td>
                    <td className="px-3 py-2">{formatRupees(item.amount)}</td>
                    <td className="px-3 py-2">{item.dueDate}</td>
                    <td className="px-3 py-2">
                      {item.alreadyCarried ? (
                        <span className="text-slate-500">Already carried</span>
                      ) : item.skippedReason ? (
                        <span className="text-amber-700">{item.skippedReason}</span>
                      ) : (
                        <span className="text-emerald-700 font-bold">Ready</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Per-Class Summary Grid */}
      <div>
        <h4 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3">
          Classes Configured for {academicYear.label} ({classSummary.length})
        </h4>
        {classSummary.length === 0 ? (
          <div className="p-6 rounded-2xl border border-red-200 bg-red-50/70 dark:bg-red-950/20 text-sm text-red-700 dark:text-red-300">
            No classes have been configured for {academicYear.label}. Configure Classes & Sections first before defining class fees.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Class</th>
                  <th className="px-4 py-3">Confirmed Students</th>
                  <th className="px-4 py-3">Fee Rules</th>
                  <th className="px-4 py-3">Annual Total</th>
                  <th className="px-4 py-3">Status</th>
                  {isEditable && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {classSummary.map((c) => (
                  <tr key={c.classId}>
                    <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">
                      {c.className}
                      {c.isNewClass && (
                        <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                          New
                        </span>
                      )}
                      {c.categoryName && (
                        <span className="ml-2 text-xs font-normal text-slate-400">{c.categoryName}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">{c.confirmedStudentCount}</td>
                    <td className="px-4 py-3">{c.structureCount}</td>
                    <td className="px-4 py-3 font-semibold">{formatRupees(c.annualTotal)}</td>
                    <td className="px-4 py-3">
                      {c.status === 'CONFIGURED' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 size={12} /> Configured
                        </span>
                      )}
                      {c.status === 'NO_FEE' && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                          Marked No Fee
                        </span>
                      )}
                      {c.status === 'MISSING' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
                          <AlertTriangle size={12} /> Missing Structure
                        </span>
                      )}
                    </td>
                    {isEditable && (
                      <td className="px-4 py-3 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => openCreateForm(c.classId)}
                          className="px-2.5 py-1 rounded-lg text-xs font-bold bg-primary-50 text-primary-700 hover:bg-primary-100"
                        >
                          + Add Fee
                        </button>
                        {c.structureCount === 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => toggleNoFeeClass(c.classId)}
                            className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-slate-300 text-slate-600 hover:bg-slate-100"
                          >
                            {c.isNoFeeMarked ? 'Unmark No Fee' : 'Mark No Fee'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add/Edit Structure Draft Form */}
      {formOpen && isEditable && (
        <form
          onSubmit={handleSaveDraft}
          className="p-5 rounded-2xl border border-primary-200 dark:border-primary-800 bg-white dark:bg-slate-900 shadow-sm space-y-4"
        >
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-slate-900 dark:text-white">
              {editingDraft ? `Edit Draft: ${editingDraft.name}` : `New Fee Structure Draft (${academicYear.label})`}
            </h4>
            <button type="button" onClick={() => setFormOpen(false)} className="text-slate-400 hover:text-slate-600">
              <X size={18} />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Fee Category *</label>
              <select
                required
                value={form.feeCategoryId}
                onChange={(e) => setForm((f) => ({ ...f, feeCategoryId: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              >
                <option value="">Select category...</option>
                {activeCategories.map((c) => (
                  <option key={c.feeCategoryId} value={c.feeCategoryId}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Target Scope *</label>
              <select
                value={form.targetType}
                onChange={(e) => setForm((f) => ({ ...f, targetType: e.target.value, targetIds: [] }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              >
                <option value="CLASS">Specific Classes</option>
                <option value="SECTION">Specific Sections</option>
                <option value="ALL_STUDENT">All Students</option>
                <option value="STUDENT">Specific Students</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Amount (₹) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Term / Period</label>
              <select
                value={form.collectionPeriodDraftId}
                onChange={(e) => {
                  const chosen = periods.find((p) => p.id === e.target.value);
                  setForm((f) => ({
                    ...f,
                    collectionPeriodDraftId: e.target.value,
                    dueDate: chosen ? chosen.dueDate : f.dueDate
                  }));
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              >
                <option value="">Annual / Custom Date</option>
                {periods.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({p.dueDate})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Due Date *</label>
              <input
                type="date"
                required
                min={academicYear.startDate}
                max={academicYear.endDate}
                value={form.dueDate}
                onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Gender Filter</label>
              <select
                value={form.gender}
                disabled={form.targetType === 'STUDENT'}
                onChange={(e) => setForm((f) => ({ ...f, gender: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              >
                <option value="">All Genders</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Notes</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="Optional internal note"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>
          </div>

          <FeeEntryTargetPicker
            feeType={form.targetType}
            selectedIds={form.targetIds}
            onChange={(ids) => setForm((f) => ({ ...f, targetIds: ids }))}
            classes={classesForPicker}
            sections={sectionsForPicker}
          />

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              {editingDraft ? 'Update Draft' : 'Save Draft'}
            </button>
          </div>
        </form>
      )}

      {/* Existing Structure Drafts Table */}
      <div>
        <h4 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3">
          Draft Fee Structures ({drafts.length})
        </h4>
        {drafts.length === 0 ? (
          <div className="p-8 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-sm text-slate-500">
            No fee structure drafts added for {academicYear.label} yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Term</th>
                  <th className="px-4 py-3">Due Date</th>
                  <th className="px-4 py-3">Amount</th>
                  {isEditable && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {drafts.map((d) => {
                  const classNames =
                    d.targetType === 'CLASS'
                      ? (d.targetIds || [])
                          .map((id) => classSummary.find((c) => c.classId === id)?.className || id)
                          .join(', ')
                      : d.targetType === 'SECTION'
                        ? `${(d.targetIds || []).length} section(s)`
                        : d.targetType === 'ALL_STUDENT'
                          ? 'All Students'
                          : `${(d.targetIds || []).length} student(s)`;
                  return (
                    <tr key={d.id}>
                      <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">
                        {d.feeCategory?.name || d.name}
                        {d.gender && (
                          <span className="ml-2 text-xs font-normal text-slate-500">({d.gender})</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{classNames}</td>
                      <td className="px-4 py-3 text-slate-500">{d.collectionPeriodDraft?.name || 'Annual'}</td>
                      <td className="px-4 py-3">{d.dueDate}</td>
                      <td className="px-4 py-3 font-semibold">{formatRupees(d.amount)}</td>
                      {isEditable && (
                        <td className="px-4 py-3 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => openEditForm(d)}
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                            title="Edit draft"
                          >
                            <Edit2 size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(d)}
                            className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                            title="Delete draft"
                          >
                            <Trash size={14} />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteDraft}
        title="Delete Fee Structure Draft"
        message={`Remove "${deleteTarget?.name}" from ${academicYear.label} draft configuration?`}
        confirmText="Delete"
        type="danger"
      />
    </div>
  );
}
