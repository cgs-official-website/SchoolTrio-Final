import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { LuLock as Lock } from 'react-icons/lu';
import { useAcademicYear } from '../../../context/AcademicYearContext';
import FeeEntryTab from './FeeEntry/FeeEntryTab';
import FeeConcessionTab from './FeeConcession/FeeConcessionTab';
import FeeCancellationTab from './FeeCancellation/FeeCancellationTab';
import FeeDeletionTab from './FeeDeletion/FeeDeletionTab';

const SUB_TABS = [
  { key: 'structure', label: 'Structure', Component: FeeEntryTab },
  { key: 'concession', label: 'Concession', Component: FeeConcessionTab },
  { key: 'cancellation', label: 'Cancellation', Component: FeeCancellationTab },
   { key: 'delete', label: 'Delete Student Fee', Component: FeeDeletionTab }
];

export default function FeeTransactionTabs() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { selected } = useAcademicYear();
  const nonCurrent = Boolean(selected && !selected.isCurrent);
  const requested = searchParams.get('sub');
  const active = SUB_TABS.find((t) => t.key === requested) || SUB_TABS[0];
  const ActiveComponent = active.Component;

  const selectSub = (key) => {
    const next = new URLSearchParams(searchParams);
    next.set('sub', key);
    setSearchParams(next, { replace: true });
  };

  return (
    <div>
      {nonCurrent && (
        <div className="mb-4 flex items-center gap-2.5 p-3.5 rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/20 text-xs font-semibold text-amber-900 dark:text-amber-200">
          <Lock size={15} className="shrink-0" />
          {selected.status === 'CLOSED'
            ? `Academic year ${selected.label} is closed (read-only).`
            : `Invoices for ${selected.label} can be generated and modified only after ${selected.label} is made the current academic year. Use Year Fee Setup above to configure drafts and publish.`}
        </div>
      )}
      <div className="flex flex-wrap gap-2 p-3 mb-6 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/50">
        {SUB_TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => selectSub(key)}
            aria-current={active.key === key ? 'page' : undefined}
            className={`px-4 py-2 rounded-xl text-sm font-bold border transition-colors ${
              active.key === key
                ? 'bg-primary-600 border-primary-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-primary-50 dark:hover:bg-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <ActiveComponent key={active.key} />
    </div>
  );
}