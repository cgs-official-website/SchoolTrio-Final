import React, { useEffect, useMemo, useState } from 'react';
import { LuSearch as Search, LuLoader as Loader } from 'react-icons/lu';
import { getPreviousDuesStudents } from '../../../api/invoices';
import DuesExportButtons from './DuesExportButtons';

const formatMoney = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const fullName = (s) => [s?.firstName, s?.lastName].filter(Boolean).join(' ').trim();
const fatherName = (s) => {
    const cd = s?.customData && typeof s.customData === 'object' ? s.customData : {};
    return s?.fatherName || cd.fatherName || s?.parentName || cd.parentName || '';
};
const phoneNo = (s) => {
    const cd = s?.customData && typeof s.customData === 'object' ? s.customData : {};
    return s?.parentPhone || cd.parentPhone || cd.fatherPhone || cd.guardianPhone || s?.guardianPhone || '';
};
const classSec = (s) => [s?.class?.name, s?.section?.name].filter(Boolean).join(' - ');

const inputClass =
    'w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500';
const labelClass = 'block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5';
const dueYears = (s) => (s.previousDueYears || []).map((y) => y.replace(' (Opening Balance)', '')).join(', ');
const exportColumns = [
    { key: 'sno', label: 'S.No', value: (_, i) => i + 1 },
    { key: 'adm', label: 'Adm. No', value: (s) => s.admissionNumber || '' },
    { key: 'name', label: 'Student', value: (s) => fullName(s) },
    { key: 'cls', label: 'Class & Sec', value: (s) => classSec(s) },
    { key: 'father', label: 'Father Name', value: (s) => fatherName(s) },
    { key: 'phone', label: 'Phone No', value: (s) => phoneNo(s) },
    { key: 'year', label: 'Due Year', value: (s) => dueYears(s) },
    { key: 'pending', label: 'Pending', value: (s) => Number(s.previousDuesAmount || 0), money: true }
];
const th = 'px-3 py-2.5 text-xs font-bold uppercase tracking-wider text-slate-500 whitespace-nowrap';
const td = 'px-3 py-2.5 whitespace-nowrap';

/** Every student who still owes fees from a year before the selected academic year. */
export default function PreviousDuesList({ academicYearId, yearLabel, classes = [], schoolName = '', onSelect }) {
    const [state, setState] = useState({ yearId: null, students: [], loading: true, error: '' });
    const [classId, setClassId] = useState('');
    const [query, setQuery] = useState('');
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let alive = true;
        setState({ yearId: academicYearId, students: [], loading: true, error: '' });
        (async () => {
            try {
                const all = [];
                let page = 1;
                let totalPages = 1;
                do {
                    const res = await getPreviousDuesStudents({ academicYearId, page, limit: 100 });
                    all.push(...(Array.isArray(res?.data) ? res.data : []));
                    totalPages = res?.pagination?.totalPages || 1;
                    page += 1;
                } while (alive && page <= totalPages);
                if (alive) setState({ yearId: academicYearId, students: all, loading: false, error: '' });
            } catch (err) {
                if (alive) setState({ yearId: academicYearId, students: [], loading: false, error: err?.message || 'Failed to load previous year dues.' });
            }
        })();
        return () => { alive = false; };
    }, [academicYearId, attempt]);

    const loading = state.loading || state.yearId !== academicYearId;

    const rows = useMemo(() => {
        const q = query.trim().toLowerCase();
        return state.students.filter((s) => {
            if (classId && s.class?.id !== classId) return false;
            if (!q) return true;
            return [fullName(s), s.admissionNumber, fatherName(s), phoneNo(s)].join(' ').toLowerCase().includes(q);
        });
    }, [state.students, classId, query]);

    const total = rows.reduce((sum, s) => sum + Number(s.previousDuesAmount || 0), 0);

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-[1fr_2fr_auto_auto] gap-4 items-end">
                <div>
                    <label htmlFor="pd-class" className={labelClass}>Class</label>
                    <select id="pd-class" value={classId} onChange={(e) => setClassId(e.target.value)} className={inputClass}>
                        <option value="">All Classes</option>
                        {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                </div>
                <div>
                    <label htmlFor="pd-search" className={labelClass}>Search</label>
                    <div className="relative">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                        <input id="pd-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, admission no., father, phone…" className={`${inputClass} pl-9`} />
                    </div>
                </div>
                <div>
                    <span className={labelClass}>Students</span>
                    <p className="px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">{loading ? '…' : rows.length}</p>
                </div>
                <div>
                    <span className={labelClass}>Total pending</span>
                    <p className="px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-900/20 text-sm font-bold tabular-nums text-amber-800 dark:text-amber-300">{loading ? '…' : formatMoney(total)}</p>
                </div>
            </div>

            {!loading && !state.error && (
                <div className="flex justify-end">
                    <DuesExportButtons
                        title={`Previous Year Dues - ${yearLabel || ''}`}
                        fileName={`Previous_Year_Dues_${yearLabel || ''}`}
                        schoolName={schoolName}
                        columns={exportColumns}
                        rows={rows}
                    />
                </div>
            )}

            {loading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500"><Loader size={16} className="animate-spin" /> Loading previous year dues…</div>
            ) : state.error ? (
                <div className="flex flex-col items-center gap-3 py-8 text-sm text-rose-600">
                    {state.error}
                    <button type="button" onClick={() => setAttempt((n) => n + 1)} className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold">Retry</button>
                </div>
            ) : rows.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                    {state.students.length ? 'No student matches this search.' : `No pending dues from any year before ${yearLabel || 'the selected year'}.`}
                </p>
            ) : (
                <div className="max-h-[28rem] overflow-auto rounded-2xl border border-slate-200 dark:border-slate-700">
                    <table className="w-full text-sm text-slate-700 dark:text-slate-200">
                        <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800">
                            <tr>
                                <th className={`${th} text-left`}>S.No</th>
                                <th className={`${th} text-left`}>Adm. No</th>
                                <th className={`${th} text-left`}>Student</th>
                                <th className={`${th} text-left`}>Class &amp; Sec</th>
                                <th className={`${th} text-left`}>Father Name</th>
                                <th className={`${th} text-left`}>Phone No</th>
                                <th className={`${th} text-left`}>Due Year</th>
                                <th className={`${th} text-right`}>Pending</th>
                                <th className={`${th} text-right`}>Action</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {rows.map((s, i) => (
                                <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                                    <td className={td}>{i + 1}</td>
                                    <td className={td}>{s.admissionNumber || '—'}</td>
                                    <td className={`${td} font-bold`}>
                                        {fullName(s)}
                                        {s.status && s.status !== 'Active' && <span className="ml-2 text-[10px] font-bold uppercase text-rose-600">{s.status}</span>}
                                    </td>
                                    <td className={td}>{classSec(s) || '—'}</td>
                                    <td className={td}>{fatherName(s) || '—'}</td>
                                    <td className={td}>{phoneNo(s) || '—'}</td>
                                    <td className={td}>{dueYears(s) || '—'}</td>
                                    <td className={`${td} text-right font-bold tabular-nums`}>{formatMoney(s.previousDuesAmount)}</td>
                                    <td className={`${td} text-right`}>
                                        <button type="button" onClick={() => onSelect(s)} className="px-3 py-1.5 rounded-lg bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold">View</button>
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
