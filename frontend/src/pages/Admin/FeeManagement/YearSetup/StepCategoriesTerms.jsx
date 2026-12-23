import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LuCheck as Check,
  LuCopy as Copy,
  LuPlus as Plus,
  LuTrash2 as Trash,
  LuPencil as Edit2,
  LuSave as Save,
  LuCalendar as Calendar
} from 'react-icons/lu';
import { feeYearSetupApi } from '../../../../api/feeYearSetup';
import { feeCategoriesApi } from '../../../../api/feeCategories';
import { TableSkeleton } from '../../../../components/Skeleton';
import ConfirmModal from '../../../../components/ConfirmModal';

export function StepCategories({ academicYear, sourceYear, isEditable, onDataChanged }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState('Normal');
  const [categoryTypes, setCategoryTypes] = useState(['Normal', 'Late', 'Bus']);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, typesRes] = await Promise.all([
        feeYearSetupApi.listCategoryConfigs(),
        feeCategoriesApi.listFeeCategoryTypes().catch(() => null)
      ]);
      setRows(cfgRes?.data || []);
      if (Array.isArray(typesRes?.data) && typesRes.data.length > 0) {
        setCategoryTypes(typesRes.data);
      }
    } catch (err) {
      setError(err.message || 'Failed to load fee categories for this year.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleCarryForward = async () => {
    setBusy(true);
    try {
      const res = await feeYearSetupApi.carryForwardCategories({ sourceYearId: sourceYear?.id });
      const d = res?.data || {};
      toast.success(
        `Carried forward ${d.categoriesAdded ?? 0} categories (${d.categoriesAlreadyCarried ?? 0} already configured).`
      );
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to carry forward categories.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (row) => {
    if (!isEditable) return;
    setBusy(true);
    try {
      if (row.configId) {
        await feeYearSetupApi.updateCategoryConfig(row.configId, { isActive: !row.isActive });
      } else {
        await feeYearSetupApi.upsertCategoryConfig({
          feeCategoryId: row.feeCategoryId,
          isActive: true,
          displayOrder: row.displayOrder ?? 0
        });
      }
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to update category.');
    } finally {
      setBusy(false);
    }
  };

  const handleOrderChange = async (row, nextOrder) => {
    if (!isEditable) return;
    const orderNum = Math.max(0, Number(nextOrder) || 0);
    try {
      if (row.configId) {
        await feeYearSetupApi.updateCategoryConfig(row.configId, { displayOrder: orderNum });
      } else {
        await feeYearSetupApi.upsertCategoryConfig({
          feeCategoryId: row.feeCategoryId,
          isActive: true,
          displayOrder: orderNum
        });
      }
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to update display order.');
    }
  };

  const handleCreateNewCategory = async (e) => {
    e.preventDefault();
    if (!isEditable || !newName.trim()) return;
    setCreating(true);
    try {
      const res = await feeCategoriesApi.createFeeCategory({
        name: newName.trim(),
        categoryType: newType || 'Normal',
        paymentOrder: rows.length + 1
      });
      const createdCat = res?.data;
      if (createdCat?.id) {
        await feeYearSetupApi.upsertCategoryConfig({
          feeCategoryId: createdCat.id,
          isActive: true,
          displayOrder: createdCat.paymentOrder ?? rows.length + 1
        });
      }
      toast.success(`Created "${newName.trim()}" and enabled it for ${academicYear.label}.`);
      setNewName('');
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to create category.');
    } finally {
      setCreating(false);
    }
  };

  if (loading) return <TableSkeleton rows={5} columns={5} />;
  if (error) {
    return (
      <div className="p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-sm text-red-700 dark:text-red-300">
        {error}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Fee Categories for {academicYear.label}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Enable or deactivate school fee categories independently for {academicYear.label} without altering previous years.
          </p>
        </div>
        {isEditable && (
          <button
            type="button"
            disabled={busy}
            onClick={handleCarryForward}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold shadow-sm transition-colors"
          >
            <Copy size={16} />
            Carry Forward Categories{sourceYear ? ` from ${sourceYear.label}` : ''}
          </button>
        )}
      </div>

      {isEditable && (
        <form
          onSubmit={handleCreateNewCategory}
          className="flex flex-wrap items-end gap-3 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700"
        >
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Add New Fee Category
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g., Robotics Lab Fee"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div className="w-40">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Type
            </label>
            <select
              value={newType}
              onChange={(e) => setNewType(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
            >
              {categoryTypes.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={creating || !newName.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white text-sm font-bold"
          >
            <Plus size={16} />
            Add & Enable
          </button>
        </form>
      )}

      {rows.length === 0 ? (
        <div className="p-8 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-sm text-slate-500 dark:text-slate-400">
          No master fee categories found in this school yet. Add your first category above.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Display Order</th>
                <th className="px-4 py-3">Status in {academicYear.label}</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r) => (
                <tr key={r.feeCategoryId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                  <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">{r.name}</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{r.categoryType}</td>
                  <td className="px-4 py-3 w-32">
                    <input
                      type="number"
                      min={0}
                      disabled={!isEditable}
                      defaultValue={r.displayOrder}
                      onBlur={(e) => {
                        if (Number(e.target.value) !== r.displayOrder) {
                          handleOrderChange(r, e.target.value);
                        }
                      }}
                      className="w-20 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    />
                  </td>
                  <td className="px-4 py-3">
                    {r.isActive ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800">
                        <Check size={12} /> Active
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700">
                        {r.configured ? 'Inactive' : 'Not Carried'}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {isEditable && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleToggle(r)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold border transition-colors ${
                          r.isActive
                            ? 'border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300'
                            : 'border-emerald-500 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-900/20 dark:text-emerald-300'
                        }`}
                      >
                        {r.isActive ? 'Deactivate' : 'Enable'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function StepTerms({ academicYear, sourceYear, isEditable, onDataChanged }) {
  const [periods, setPeriods] = useState([]);
  const [previewPeriods, setPreviewPeriods] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', dueDate: '', displayOrder: 0 });
  const [newForm, setNewForm] = useState({
    name: '',
    dueDate: academicYear.startDate || '',
    displayOrder: 0
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [draftRes, prevRes] = await Promise.all([
        feeYearSetupApi.listPeriodDrafts(),
        isEditable && sourceYear
          ? feeYearSetupApi.carryForwardCategories({ sourceYearId: sourceYear.id }, { dryRun: true }).catch(() => null)
          : Promise.resolve(null)
      ]);
      setPeriods(draftRes?.data || []);
      const candidates = prevRes?.data?.periods || [];
      setPreviewPeriods(candidates.filter((p) => !p.alreadyCarried));
    } catch (err) {
      setError(err.message || 'Failed to load collection period drafts.');
    } finally {
      setLoading(false);
    }
  }, [isEditable, sourceYear]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCarryPeriods = async () => {
    setBusy(true);
    try {
      const res = await feeYearSetupApi.carryForwardCategories({
        sourceYearId: sourceYear?.id,
        periods: previewPeriods.map((p) => ({
          sourcePeriodId: p.sourcePeriodId,
          name: p.name,
          dueDate: p.dueDate,
          displayOrder: p.displayOrder,
          include: p.include !== false
        }))
      });
      const d = res?.data || {};
      toast.success(`Added ${d.periodsAdded ?? 0} term(s) (${d.periodsAlreadyCarried ?? 0} already present).`);
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to carry forward collection periods.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePeriod = async (e) => {
    e.preventDefault();
    if (!isEditable || !newForm.name.trim()) return;
    setBusy(true);
    try {
      await feeYearSetupApi.createPeriodDraft({
        name: newForm.name.trim(),
        dueDate: newForm.dueDate,
        displayOrder: Number(newForm.displayOrder) || 0
      });
      toast.success(`Added term "${newForm.name.trim()}".`);
      setNewForm({ name: '', dueDate: academicYear.startDate || '', displayOrder: periods.length + 1 });
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to create collection period draft.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (id) => {
    setBusy(true);
    try {
      await feeYearSetupApi.updatePeriodDraft(id, {
        name: editForm.name.trim(),
        dueDate: editForm.dueDate,
        displayOrder: Number(editForm.displayOrder) || 0
      });
      setEditingId(null);
      toast.success('Updated term draft.');
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to update term draft.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await feeYearSetupApi.deletePeriodDraft(deleteTarget.id);
      toast.success('Term draft deleted.');
      setDeleteTarget(null);
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to delete term draft.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <TableSkeleton rows={4} columns={4} />;
  if (error) {
    return (
      <div className="p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-sm text-red-700 dark:text-red-300">
        {error}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-lg font-bold text-slate-900 dark:text-white">
          Terms & Collection Due Dates ({academicYear.startDate} to {academicYear.endDate})
        </h3>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Review suggested +1 year dates or create custom collection terms. All dates must stay within {academicYear.label}.
        </p>
      </div>

      {isEditable && previewPeriods.length > 0 && (
        <div className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
              <Calendar size={16} />
              Confirm Suggested Term Dates from {sourceYear?.label}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleCarryPeriods}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
            >
              <Check size={14} /> Confirm & Carry Terms
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {previewPeriods.map((p, idx) => (
              <div
                key={p.sourcePeriodId}
                className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
              >
                <input
                  type="checkbox"
                  checked={p.include !== false}
                  onChange={(e) => {
                    const next = [...previewPeriods];
                    next[idx] = { ...p, include: e.target.checked };
                    setPreviewPeriods(next);
                  }}
                />
                <div className="flex-1 min-w-[120px]">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">{p.name}</div>
                  <div className="text-[11px] text-slate-500">Previous: {p.sourceDueDate}</div>
                </div>
                <input
                  type="date"
                  min={academicYear.startDate}
                  max={academicYear.endDate}
                  value={p.dueDate}
                  onChange={(e) => {
                    const next = [...previewPeriods];
                    next[idx] = { ...p, dueDate: e.target.value };
                    setPreviewPeriods(next);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {isEditable && (
        <form
          onSubmit={handleCreatePeriod}
          className="flex flex-wrap items-end gap-3 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700"
        >
          <div className="flex-1 min-w-[180px]">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Term Name</label>
            <input
              type="text"
              required
              value={newForm.name}
              onChange={(e) => setNewForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g., Term I"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Due Date</label>
            <input
              type="date"
              required
              min={academicYear.startDate}
              max={academicYear.endDate}
              value={newForm.dueDate}
              onChange={(e) => setNewForm((f) => ({ ...f, dueDate: e.target.value }))}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <div className="w-24">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Order</label>
            <input
              type="number"
              min={0}
              value={newForm.displayOrder}
              onChange={(e) => setNewForm((f) => ({ ...f, displayOrder: e.target.value }))}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !newForm.name.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-bold"
          >
            <Plus size={16} /> Add Term
          </button>
        </form>
      )}

      {periods.length === 0 ? (
        <div className="p-8 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-sm text-slate-500">
          No collection term drafts configured for {academicYear.label} yet.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">Term Name</th>
                <th className="px-4 py-3">Due Date</th>
                <th className="px-4 py-3">Order</th>
                <th className="px-4 py-3">Linked Fee Drafts</th>
                {isEditable && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {periods.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                    {editingId === p.id ? (
                      <input
                        value={editForm.name}
                        onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                        className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      />
                    ) : p.name}
                  </td>
                  <td className="px-4 py-3">
                    {editingId === p.id ? (
                      <input
                        type="date"
                        min={academicYear.startDate}
                        max={academicYear.endDate}
                        value={editForm.dueDate}
                        onChange={(e) => setEditForm((f) => ({ ...f, dueDate: e.target.value }))}
                        className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      />
                    ) : p.dueDate}
                  </td>
                  <td className="px-4 py-3">
                    {editingId === p.id ? (
                      <input
                        type="number"
                        min={0}
                        value={editForm.displayOrder}
                        onChange={(e) => setEditForm((f) => ({ ...f, displayOrder: e.target.value }))}
                        className="w-20 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      />
                    ) : p.displayOrder}
                  </td>
                  <td className="px-4 py-3 text-slate-500">{p._count?.structureDrafts || 0}</td>
                  {isEditable && (
                    <td className="px-4 py-3 text-right space-x-2">
                      {editingId === p.id ? (
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(p.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-bold"
                        >
                          <Save size={13} /> Save
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(p.id);
                            setEditForm({ name: p.name, dueDate: p.dueDate, displayOrder: p.displayOrder });
                          }}
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                          title="Edit term"
                        >
                          <Edit2 size={14} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(p)}
                        className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                        title="Delete term"
                      >
                        <Trash size={14} />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        title="Delete Term Draft"
        message={`Delete "${deleteTarget?.name}" from ${academicYear.label}? Any structure draft linked to it will become unscheduled until reassigned.`}
        confirmText="Delete"
        type="danger"
      />
    </div>
  );
}
