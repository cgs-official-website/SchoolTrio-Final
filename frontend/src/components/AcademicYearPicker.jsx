import React from 'react';
import { useAcademicYear } from '../context/AcademicYearContext';

export default function AcademicYearPicker() {
  const { years, selected, selectYear } = useAcademicYear();
  if (!years || years.length < 2 || !selected) return null;
  const closed = selected.status === 'CLOSED';
  return (
    <div className="flex items-center gap-2 shrink-0">
      {!selected.isCurrent && (
        <span className={`hidden md:inline text-xs font-semibold px-2.5 py-1 rounded-full ${closed ? 'bg-slate-200 text-slate-700' : 'bg-amber-100 text-amber-700'}`}>
          {selected.label}{closed ? ' (Read-Only)' : ''}
        </span>
      )}
      <select
        value={selected.id}
        onChange={(e) => selectYear(e.target.value)}
        title="Academic year"
        className="text-sm font-semibold px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
      >
        {years.map((y) => (
          <option key={y.id} value={y.id}>{y.label}{y.isCurrent ? ' (Current)' : ''}</option>
        ))}
      </select>
    </div>
  );
}