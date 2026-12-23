import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { LuPlus as Plus, LuPencil as Pencil, LuX as X, LuLock as Lock, LuLockOpen as Unlock, LuCircleCheck as Check } from 'react-icons/lu';
import {
  listAcademicYears,
  createAcademicYear,
  updateAcademicYear,
  setCurrentAcademicYear,
  closeAcademicYear,
  reopenAcademicYear
} from '../api/academicYears';
import ConfirmModal from './ConfirmModal';
import { notifyDataChanged } from '../utils/liveData';

const inputCls =
  'w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-all';

const fmt = (d) => {
  if (!d) return '';
  const [y, m, day] = d.split('-');
  return `${day}/${m}/${y}`;
};

const statusBadge = (y) => {
  if (y.isCurrent) return { text: 'Current', cls: 'bg-green-100 text-green-700' };
  if (y.status === 'CLOSED') return { text: 'Closed', cls: 'bg-slate-200 text-slate-700' };
  if (y.status === 'UPCOMING') return { text: 'Upcoming', cls: 'bg-blue-100 text-blue-700' };
  return { text: 'Active', cls: 'bg-amber-100 text-amber-700' };
};

export default function AcademicYearsManager({ onCurrentYearChange }) {
  const [years, setYears] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ startDate: '', endDate: '' });
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState({ isOpen: false });

  const load = useCallback(async () => {
    try {
      const res = await listAcademicYears();
      const rows = res?.data || [];
      setYears(rows);
      notifyDataChanged('academic_years');
      const current = rows.find((y) => y.isCurrent);
      if (current && onCurrentYearChange) onCurrentYearChange(current.label);
    } catch (err) {
      toast.error(err.message || 'Failed to load academic years');
    } finally {
      setLoading(false);
    }
  }, [onCurrentYearChange]);

  useEffect(() => {
    load();
  }, []);

  const openCreate = () => {
    const latest = years[0];
    let startDate = '';
    let endDate = '';
    if (latest) {
      const next = (d) => `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`;
      startDate = next(latest.startDate);
      endDate = next(latest.endDate);
    }
    setEditing(null);
    setForm({ startDate, endDate });
    setShowModal(true);
  };

  const openEdit = (y) => {
    setEditing(y);
    setForm({ startDate: y.startDate, endDate: y.endDate });
    setShowModal(true);
  };

  const handleSave = async () => {
    if (!form.startDate || !form.endDate) {
      toast.error('Start and end dates are required');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await updateAcademicYear(editing.id, form);
        toast.success('Academic year updated');
      } else {
        await createAcademicYear(form);
        toast.success('Academic year created');
      }
      setShowModal(false);
      await load();
    } catch (err) {
      toast.error(err.message || 'Could not save academic year');
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (fn, successMsg) => {
    try {
      await fn();
      toast.success(successMsg);
      await load();
    } catch (err) {
      toast.error(err.message || 'Action failed');
    } finally {
      setConfirm({ isOpen: false });
    }
  };

  const askConfirm = (title, message, type, onConfirm) =>
    setConfirm({ isOpen: true, title, message, type, onConfirm });

  if (loading) return <p className="text-sm text-slate-500">Loading academic years...</p>;

  return (
    <div className="md:col-span-2">
      <div className="flex items-center justify-between mb-3">
        <div>
          <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200">Academic Years</label>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-semibold hover:bg-primary-700"
        >
          <Plus size={16} /> Add Year
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
            <tr>
              <th className="text-left px-4 py-3">Year</th>
              <th className="text-left px-4 py-3">Start</th>
              <th className="text-left px-4 py-3">End</th>
              <th className="text-left px-4 py-3">Status</th>
              <th className="text-right px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {years.map((y) => {
              const badge = statusBadge(y);
              return (
                <tr key={y.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">{y.label}</td>
                  <td className="px-4 py-3">{fmt(y.startDate)}</td>
                  <td className="px-4 py-3">{fmt(y.endDate)}</td>
                  <td className="px-4 py-3">
                    <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${badge.cls}`}>{badge.text}</span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-2">
                      {y.status !== 'CLOSED' && (
                        <button type="button" title="Edit dates" onClick={() => openEdit(y)}
                          className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                          <Pencil size={16} />
                        </button>
                      )}
                      {!y.isCurrent && y.status !== 'CLOSED' && (
                        <button type="button"
                          onClick={() => askConfirm(
                            'Make current year',
                            `Make ${y.label} the current academic year? New records will be saved in this year.`,
                            'warning',
                            () => runAction(() => setCurrentAcademicYear(y.id), `${y.label} is now the current year`)
                          )}
                          className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-green-700 bg-green-50 hover:bg-green-100">
                          <Check size={14} /> Set current
                        </button>
                      )}
                      {!y.isCurrent && y.status !== 'CLOSED' && (
                        <button type="button"
                          onClick={() => askConfirm(
                            'Close academic year',
                            `Close ${y.label}? It becomes read-only. You can reopen it later.`,
                            'warning',
                            () => runAction(() => closeAcademicYear(y.id), `${y.label} closed`)
                          )}
                          className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200">
                          <Lock size={14} /> Close
                        </button>
                      )}
                      {y.status === 'CLOSED' && (
                        <button type="button"
                          onClick={() => askConfirm(
                            'Reopen academic year',
                            `Reopen ${y.label}? Records in this year can be changed again. This is recorded in the audit log.`,
                            'warning',
                            () => runAction(() => reopenAcademicYear(y.id), `${y.label} reopened`)
                          )}
                          className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100">
                          <Unlock size={14} /> Reopen
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {years.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">No academic years yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                {editing ? `Edit ${editing.label}` : 'Add Academic Year'}
              </h3>
              <button type="button" onClick={() => setShowModal(false)}><X size={20} /></button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-semibold mb-1">Start date</label>
                <input type="date" className={inputCls} value={form.startDate}
                  onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1">End date</label>
                <input type="date" className={inputCls} value={form.endDate}
                  onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
              </div>
              <p className="text-xs text-slate-500">
                The end date must fall in the calendar year after the start date. The year name is worked out from the dates.
              </p>
            </div>
            <div className="flex justify-end gap-3 mt-6">
              <button type="button" onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold">Cancel</button>
              <button type="button" disabled={saving} onClick={handleSave}
                className="px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-semibold hover:bg-primary-700 disabled:opacity-60">
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={confirm.isOpen}
        title={confirm.title}
        message={confirm.message}
        type={confirm.type || 'warning'}
        onConfirm={confirm.onConfirm}
        onClose={() => setConfirm({ isOpen: false })}
      />
    </div>
  );
}