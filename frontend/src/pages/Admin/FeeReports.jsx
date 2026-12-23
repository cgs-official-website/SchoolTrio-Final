import React from 'react';
import { useSearchParams } from 'react-router-dom';
import {
    LuCalendarDays as CalendarDays,
    LuUsers as Users,
    LuTicketPercent as Concession,
    LuBus as Bus,
    LuChartColumn as Analysis
} from 'react-icons/lu';
import DailyCollectionTab from './FeeReports/DailyCollection/DailyCollectionTab';
import StudentCategoryWiseTab from './FeeReports/StudentCategoryWise/StudentCategoryWiseTab';
import ConcessionCancellationTab from './FeeReports/ConcessionCancellation/ConcessionCancellationTab';
import TransportReportTab from './FeeReports/TransportReport/TransportReportTab';
import FeeAnalysisTab from './FeeReports/FeeAnalysis/FeeAnalysisTab';
import { useAcademicYear } from '../../context/AcademicYearContext';
import { classifyAcademicYear, yearStatusLabel } from './FeeCollection/yearLabelUtils';

const TABS = [
    { key: 'daily', label: 'Daily Collection', icon: CalendarDays, Component: DailyCollectionTab },
    { key: 'student', label: 'Student & Category Wise', icon: Users, Component: StudentCategoryWiseTab },
    { key: 'concession', label: 'Concession & Cancellation', icon: Concession, Component: ConcessionCancellationTab },
    { key: 'transport', label: 'Transport Report', icon: Bus, Component: TransportReportTab },
    { key: 'analysis', label: 'Fee Analysis', icon: Analysis, Component: FeeAnalysisTab }
];

export default function FeeReports() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { current: currentYear, selected } = useAcademicYear();
    const active = TABS.find((t) => t.key === searchParams.get('tab')) || TABS[0];
    const ActiveComponent = active.Component;

    const yearClass = classifyAcademicYear(selected, currentYear);
    const statusText = selected ? yearStatusLabel(selected, currentYear) : '';

    const selectTab = (key) => {
        const next = new URLSearchParams(searchParams);
        next.set('tab', key);
        setSearchParams(next, { replace: true });
    };

    return (
        <div className="p-4 sm:p-8 max-w-7xl mx-auto pb-24">
            <div className="mb-6 flex flex-wrap items-start justify-between gap-3 min-w-0">
                <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h1 className="text-3xl font-bold text-slate-900 dark:text-white truncate">Fee Reports</h1>
                        {selected?.label && (
                            <span
                                className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border ${
                                    yearClass === 'CURRENT'
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                                        : yearClass === 'UPCOMING'
                                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800'
                                            : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                                }`}
                            >
                                {selected.label} · {statusText}
                            </span>
                        )}
                    </div>
                    <p className="text-slate-500 dark:text-slate-400 mt-1">Collection, concession, transport and analysis reports for fees.</p>
                </div>
            </div>

            {selected && !selected.isCurrent && (
                <div
                    className={`mb-5 px-4 py-3 rounded-xl border text-xs font-medium ${
                        yearClass === 'UPCOMING'
                            ? 'bg-indigo-50/70 border-indigo-200 text-indigo-900 dark:bg-indigo-950/30 dark:border-indigo-900 dark:text-indigo-200'
                            : 'bg-amber-50/70 border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-900 dark:text-amber-200'
                    }`}
                >
                    {yearClass === 'UPCOMING'
                        ? `Viewing Upcoming Academic Year (${selected.label}) — Invoices are not generated until this year becomes current. Fee Analysis shows projected fee structure figures and any carried-forward opening balances.`
                        : `Viewing Historical Academic Year (${selected.label} · ${statusText}) — Read-only historical records using ${selected.label} student enrolments and fee placements.`}
                </div>
            )}

            <div className="flex border-b border-slate-200 dark:border-slate-700 mb-6 gap-6 overflow-x-auto">
                {TABS.map(({ key, label, icon: Icon }) => (
                    <button
                        key={key}
                        type="button"
                        onClick={() => selectTab(key)}
                        className={`pb-3 font-bold text-sm transition-all border-b-2 flex items-center gap-2 whitespace-nowrap ${active.key === key
                                ? 'border-primary-600 text-primary-600 dark:text-primary-400'
                                : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400'
                            }`}
                    >
                        <Icon size={18} />
                        {label}
                    </button>
                ))}
            </div>

            <ActiveComponent key={`${active.key}:${selected?.id || 'default'}`} />
        </div>
    );
}
