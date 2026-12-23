import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LuUsers as Users,
  LuSearch as Search,
  LuTriangleAlert as AlertTriangle,
  LuBus as Bus,
  LuPlus as Plus,
  LuTrash2 as Trash
} from 'react-icons/lu';
import { feeYearSetupApi, formatRupees } from '../../../../api/feeYearSetup';
import { concessionCategoriesApi } from '../../../../api/concessionCategories';
import { TableSkeleton } from '../../../../components/Skeleton';
import ConfirmModal from '../../../../components/ConfirmModal';

export function StepStudents({ academicYear }) {
  const [students, setStudents] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, totalPages: 1 });
  const [summary, setSummary] = useState({ confirmedStudents: 0, assignedStudents: 0, unassignedStudents: 0 });
  const [classes, setClasses] = useState([]);
  const [sections, setSections] = useState([]);
  const [classId, setClassId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [stuRes, clsRes] = await Promise.all([
        feeYearSetupApi.getStudents({
          page,
          limit: 25,
          classId,
          sectionId,
          unassignedOnly: unassignedOnly ? 'true' : undefined,
          search: search.trim() || undefined
        }),
        feeYearSetupApi.getClasses()
      ]);
      setStudents(stuRes?.data || []);
      setPagination(stuRes?.pagination || { page: 1, limit: 25, total: 0, totalPages: 1 });
      setSummary(stuRes?.summary || { confirmedStudents: 0, assignedStudents: 0, unassignedStudents: 0 });
      setClasses(clsRes?.data?.classes || []);
      setSections(clsRes?.data?.sections || []);
    } catch (err) {
      setError(err.message || 'Failed to load student assignment review.');
    } finally {
      setLoading(false);
    }
  }, [page, classId, sectionId, unassignedOnly, search]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredSections = classId ? sections.filter((s) => s.classId === classId) : sections;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Confirmed Student Fee Matching ({academicYear.label})
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Matches confirmed enrolments (promoted, retained, new admissions) against draft fee rules. No invoices are created yet.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs font-bold">
          <span className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
            Confirmed: {summary.confirmedStudents}
          </span>
          <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200">
            Matched: {summary.assignedStudents}
          </span>
          <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200">
            Unassigned: {summary.unassignedStudents}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
        <div className="relative flex-1 min-w-[180px]">
          <Search size={15} className="absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search student or admission number..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
          />
        </div>
        <select
          value={classId}
          onChange={(e) => { setClassId(e.target.value); setSectionId(''); setPage(1); }}
          className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
        >
          <option value="">All Classes</option>
          {classes.map((c) => (
            <option key={c.classId} value={c.classId}>{c.className}</option>
          ))}
        </select>
        <select
          value={sectionId}
          onChange={(e) => { setSectionId(e.target.value); setPage(1); }}
          className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
        >
          <option value="">All Sections</option>
          {filteredSections.map((s) => (
            <option key={s.sectionId} value={s.sectionId}>{s.name}</option>
          ))}
        </select>
        <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={unassignedOnly}
            onChange={(e) => { setUnassignedOnly(e.target.checked); setPage(1); }}
          />
          Unassigned only
        </label>
      </div>

      {loading ? (
        <TableSkeleton rows={5} columns={6} />
      ) : error ? (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>
      ) : students.length === 0 ? (
        <div className="p-8 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-sm text-slate-500">
          <Users size={24} className="mx-auto mb-2 text-slate-400" />
          {summary.confirmedStudents === 0
            ? `No confirmed student enrolments exist for ${academicYear.label} yet. Complete Student Promotion or Admissions to assign fees to enrolled students.`
            : 'No students match the selected filters.'}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Admission #</th>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Class / Section</th>
                  <th className="px-4 py-3">Matched Fee Rules</th>
                  <th className="px-4 py-3 text-right">Total Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {students.map((st) => (
                  <tr key={st.enrollmentId}>
                    <td className="px-4 py-3 font-mono text-xs">{st.admissionNumber || '-'}</td>
                    <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">
                      {st.studentName}
                      {st.rollNumber && <span className="ml-2 text-xs text-slate-400">Roll {st.rollNumber}</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      {st.className || '-'}{st.sectionName ? ` - ${st.sectionName}` : ''}
                    </td>
                    <td className="px-4 py-3">
                      {st.hasNoStructure ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
                          <AlertTriangle size={12} /> No fee structure
                        </span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {st.matchedStructures.map((ms) => (
                            <span
                              key={ms.id}
                              className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 text-xs font-medium border border-emerald-200 dark:border-emerald-800/50"
                            >
                              {ms.categoryName}: {formatRupees(ms.amount)}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-bold">{formatRupees(st.totalFee)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pagination.totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Page {pagination.page} of {pagination.totalPages} ({pagination.total} students)</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!pagination.hasPrevPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded-lg border border-slate-200 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!pagination.hasNextPage}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1 rounded-lg border border-slate-200 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function StepConcessions({ academicYear, isEditable, onDataChanged }) {
  const [plans, setPlans] = useState([]);
  const [prevConcessions, setPrevConcessions] = useState([]);
  const [prevYear, setPrevYear] = useState(null);
  const [categories, setCategories] = useState([]);
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    studentId: '',
    concessionCategoryId: '',
    valueType: 'PERCENTAGE',
    value: '',
    reason: ''
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [planRes, catRes, stuRes] = await Promise.all([
        feeYearSetupApi.listConcessionPlans(),
        concessionCategoriesApi.listConcessionCategories({ limit: 100 }),
        feeYearSetupApi.getStudents({ limit: 100 })
      ]);
      const d = planRes?.data || {};
      setPlans(d.plans || []);
      setPrevConcessions(d.previousConcessions || []);
      setPrevYear(d.previousYear || null);
      const cats = catRes?.data || [];
      setCategories(cats);
      const stuList = stuRes?.data || [];
      setStudents(stuList);
      setForm((f) => ({
        ...f,
        concessionCategoryId: f.concessionCategoryId || cats[0]?.id || '',
        studentId: f.studentId || stuList[0]?.studentId || ''
      }));
    } catch (err) {
      setError(err.message || 'Failed to load concession plans.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleAddPlan = async (e) => {
    e.preventDefault();
    if (!isEditable) return;
    setBusy(true);
    try {
      await feeYearSetupApi.createConcessionPlan({
        studentId: form.studentId,
        concessionCategoryId: form.concessionCategoryId,
        valueType: form.valueType,
        value: Number(form.value),
        reason: form.reason.trim() || null
      });
      toast.success('Concession plan saved for review.');
      setForm((f) => ({ ...f, value: '', reason: '' }));
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to create concession plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleDiscontinue = async (plan) => {
    setBusy(true);
    try {
      await feeYearSetupApi.updateConcessionPlan(plan.id, {
        status: plan.status === 'DISCONTINUED' ? 'DRAFT' : 'DISCONTINUED'
      });
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to update concession plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await feeYearSetupApi.deleteConcessionPlan(deleteTarget.id);
      toast.success('Concession plan deleted.');
      setDeleteTarget(null);
      await load();
      onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Failed to delete plan.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <TableSkeleton rows={4} columns={5} />;
  if (error) return <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>;

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-bold text-slate-900 dark:text-white">
          Concession Plans for {academicYear.label} (Optional)
        </h3>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Previous-year concessions are shown strictly for reference and never auto-renew. Planned concessions are applied once invoices exist in the active year.
        </p>
      </div>

      {isEditable && students.length > 0 && categories.length > 0 && (
        <form
          onSubmit={handleAddPlan}
          className="grid grid-cols-1 md:grid-cols-5 gap-3 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700"
        >
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Student</label>
            <select
              required
              value={form.studentId}
              onChange={(e) => setForm((f) => ({ ...f, studentId: e.target.value }))}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            >
              {students.map((s) => (
                <option key={s.studentId} value={s.studentId}>
                  {s.studentName} ({s.admissionNumber || s.className})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Category</label>
            <select
              required
              value={form.concessionCategoryId}
              onChange={(e) => setForm((f) => ({ ...f, concessionCategoryId: e.target.value }))}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Type & Value</label>
            <div className="flex gap-1.5">
              <select
                value={form.valueType}
                onChange={(e) => setForm((f) => ({ ...f, valueType: e.target.value }))}
                className="w-24 px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              >
                <option value="PERCENTAGE">%</option>
                <option value="RUPEES">₹</option>
              </select>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={form.value}
                onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))}
                className="flex-1 min-w-0 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Reason</label>
            <input
              type="text"
              value={form.reason}
              onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
              placeholder="e.g., Sibling / Merit"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-bold"
            >
              <Plus size={16} /> Add Plan
            </button>
          </div>
        </form>
      )}

      {/* Planned Concessions */}
      <div>
        <h4 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">
          Planned Concessions for {academicYear.label} ({plans.length})
        </h4>
        {plans.length === 0 ? (
          <div className="p-6 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-sm text-slate-500">
            No concession plans created for {academicYear.label} yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Concession</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Status</th>
                  {isEditable && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {plans.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-bold">{p.studentName}</td>
                    <td className="px-4 py-3">{p.concessionCategoryName}</td>
                    <td className="px-4 py-3 font-semibold">
                      {p.valueType === 'PERCENTAGE' ? `${p.value}%` : formatRupees(p.value)}
                    </td>
                    <td className="px-4 py-3 text-slate-500">{p.reason || '-'}</td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-800">
                        {p.status}
                      </span>
                    </td>
                    {isEditable && (
                      <td className="px-4 py-3 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => handleDiscontinue(p)}
                          className="text-xs font-semibold text-amber-700 hover:underline"
                        >
                          {p.status === 'DISCONTINUED' ? 'Restore' : 'Discontinue'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(p)}
                          className="p-1 text-red-500 hover:bg-red-50 rounded"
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
      </div>

      {/* Reference-only Previous Concessions */}
      {prevYear && (
        <div>
          <h4 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">
            Previous Year Reference ({prevYear.label} — {prevConcessions.length} records, read-only)
          </h4>
          {prevConcessions.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 text-xs text-slate-500">
              No active concessions recorded in {prevYear.label}.
            </div>
          ) : (
            <div className="max-h-60 overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-700">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/70 uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Student</th>
                    <th className="px-3 py-2">Category</th>
                    <th className="px-3 py-2">Fee</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {prevConcessions.map((c) => (
                    <tr key={c.id}>
                      <td className="px-3 py-2 font-semibold">{c.studentName}</td>
                      <td className="px-3 py-2">{c.concessionCategoryName}</td>
                      <td className="px-3 py-2">{c.invoiceFeeName}</td>
                      <td className="px-3 py-2">{formatRupees(c.amount)}</td>
                      <td className="px-3 py-2 text-slate-500">{c.description || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete Concession Plan"
        message={`Remove concession plan for ${deleteTarget?.studentName}?`}
        confirmText="Delete"
        type="danger"
      />
    </div>
  );
}

export function StepTransportCheck({ academicYear }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      try {
        const res = await feeYearSetupApi.getTransportCheck();
        if (active) setData(res?.data || null);
      } catch (err) {
        if (active) setError(err.message || 'Failed to run transport dependency check.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [academicYear.id]);

  if (loading) return <TableSkeleton rows={3} columns={3} />;
  if (error) return <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300">
          <Bus size={22} />
        </div>
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Transport Fee Dependency Check ({academicYear.label})
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Read-only verification of confirmed transport students and {academicYear.label} bus-fee schedules. Non-blocking for academic/tuition fee publishing.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Transport Students</div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">{data?.transportStudentsCount ?? 0}</div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Bus Slabs in Year</div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">{data?.busFeesInYearCount ?? 0}</div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Bus Category Active</div>
          <div className="text-lg font-bold text-slate-900 dark:text-white mt-1">{data?.hasBusCategoryActive ? 'Yes' : 'No'}</div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Bus Fee Drafts</div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">{data?.busFeeDraftsCount ?? 0}</div>
        </div>
      </div>

      {(data?.warnings || []).length === 0 ? (
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-sm text-emerald-800 dark:text-emerald-300">
          No transport fee warnings detected for {academicYear.label}.
        </div>
      ) : (
        <div className="space-y-2">
          {data.warnings.map((w) => (
            <div
              key={w.code}
              className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 text-sm text-amber-800 dark:text-amber-300"
            >
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <span>{w.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
