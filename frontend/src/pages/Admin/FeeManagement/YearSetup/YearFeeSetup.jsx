import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LuCalendar as Calendar,
  LuLock as Lock,
  LuPlay as Play,
  LuSparkles as Sparkles,
  LuCircleCheck as CheckCircle2,
  LuChevronLeft as ChevronLeft,
  LuChevronRight as ChevronRight,
  LuInfo as Info
} from 'react-icons/lu';
import { feeYearSetupApi, FEE_YEAR_STATUS_META } from '../../../../api/feeYearSetup';
import { TableSkeleton } from '../../../../components/Skeleton';
import { StepCategories, StepTerms } from './StepCategoriesTerms';
import StepClassFees from './StepClassFees';
import { StepStudents, StepConcessions, StepTransportCheck } from './StepStudentsAndExtras';
import StepReviewPublish from './StepReviewPublish';

const STEPS = [
  { id: 1, title: 'Categories' },
  { id: 2, title: 'Terms & Due Dates' },
  { id: 3, title: 'Class Fees' },
  { id: 4, title: 'Students' },
  { id: 5, title: 'Concessions' },
  { id: 6, title: 'Transport Check' },
  { id: 7, title: 'Review & Publish' }
];

export default function YearFeeSetup({ selectedYear }) {
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const [sourceYearId, setSourceYearId] = useState('');
  const [stepperOpen, setStepperOpen] = useState(false);
  const [step, setStep] = useState(1);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await feeYearSetupApi.getOverview();
      const d = res?.data || null;
      setOverview(d);
      setSourceYearId((prev) => prev || d?.setup?.sourceYearId || d?.previousYear?.id || '');
      if (d?.setup && d.derivedStatus === 'PUBLISHED') {
        setStep(7);
      }
    } catch (err) {
      setError(err.message || 'Failed to load academic year fee setup.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setStepperOpen(false);
    setStep(1);
    setSourceYearId('');
    loadOverview();
  }, [selectedYear?.id, loadOverview]);

  const handleStartSetup = async (mode) => {
    setBusy(true);
    try {
      const res = await feeYearSetupApi.startSetup({
        sourceYearId: mode === 'SCRATCH' ? null : (sourceYearId || null),
        mode
      });
      setOverview(res?.data || null);
      setStepperOpen(true);
      setStep(1);
      toast.success(`Fee setup draft initialized for ${selectedYear.label}.`);
    } catch (err) {
      toast.error(err.message || 'Failed to initialize fee setup.');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="mb-6">
        <TableSkeleton rows={3} columns={4} />
      </div>
    );
  }

  if (error && !overview) {
    return (
      <div className="mb-6 p-4 rounded-2xl border border-red-200 bg-red-50 dark:bg-red-950/20 text-sm text-red-700 dark:text-red-300">
        {error}
      </div>
    );
  }

  if (!overview) return null;

  const year = overview.academicYear || selectedYear;
  const statusMeta = FEE_YEAR_STATUS_META[overview.derivedStatus] || FEE_YEAR_STATUS_META.NOT_STARTED;
  const counts = overview.counts || {};
  const isClosed = overview.isReadOnly || year?.status === 'CLOSED';
  const isPublished = overview.derivedStatus === 'PUBLISHED';
  const isEditable = !isClosed && !isPublished && !year?.isCurrent;
  const sourceYears = overview.sourceYears || [];
  const chosenSourceYear =
    sourceYears.find((y) => y.id === (overview.setup?.sourceYearId || sourceYearId)) ||
    overview.previousYear ||
    null;

  return (
    <div className="mb-8 space-y-5">
      {/* Closed / Upcoming Invoice Banner */}
      {isClosed ? (
        <div className="flex items-start gap-2.5 p-4 rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/70 text-sm text-slate-700 dark:text-slate-200">
          <Lock size={18} className="shrink-0 mt-0.5" />
          <span>
            Academic year <strong>{year.label}</strong> is closed and read-only. Historical fee structures and receipts cannot be altered.
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2.5 p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/60 dark:bg-emerald-950/20 text-sm text-emerald-900 dark:text-emerald-200">
          <Info size={18} className="shrink-0 mt-0.5" />
          <span>
            Viewing <strong>{year.label}</strong> (Upcoming). Invoices for <strong>{year.label}</strong> can be generated after this year is made current.
          </span>
        </div>
      )}

      {/* Year Fee Setup Landing Card */}
      <div className="p-6 rounded-2xl border border-emerald-200/80 dark:border-slate-700 bg-gradient-to-br from-emerald-50/70 via-white to-primary-50/40 dark:from-slate-900 dark:via-slate-900 dark:to-slate-800 shadow-sm space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200">
                <Calendar size={13} /> Year Fee Setup: {year.label}
              </span>
              <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border ${statusMeta.badgeClass}`}>
                {statusMeta.label}
              </span>
            </div>
            <h2 className="text-xl font-black text-slate-900 dark:text-white pt-1">
              {overview.derivedStatus === 'NOT_STARTED'
                ? `Prepare Fee Configuration for ${year.label}`
                : isPublished
                  ? `Fee Configuration Published for ${year.label}`
                  : isClosed
                    ? `Historical Fee Summary for ${year.label}`
                    : `Draft Fee Configuration for ${year.label}`}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {overview.previousYear
                ? `Source template year: ${chosenSourceYear?.label || overview.previousYear.label}. Changes here remain isolated from ${overview.previousYear.label} until published.`
                : 'Configure categories, terms, and class fee structures for this academic year.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {overview.derivedStatus === 'NOT_STARTED' && !isClosed && (
              <>
                {sourceYears.some((y) => y.structureCount > 0 || y.periodCount > 0) && (
                  <>
                    <select
                      value={sourceYearId}
                      onChange={(e) => setSourceYearId(e.target.value)}
                      aria-label="Source academic year"
                      className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                    >
                      {sourceYears.map((y) => (
                        <option key={y.id} value={y.id}>
                          From {y.label} ({y.structureCount} rules)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleStartSetup('CARRY_FORWARD')}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold shadow-sm transition-colors"
                    >
                      <Play size={16} /> Start Fee Setup
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleStartSetup('SCRATCH')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-800 dark:text-slate-200 text-sm font-bold"
                >
                  <Sparkles size={16} /> Create from Scratch
                </button>
              </>
            )}

            {overview.derivedStatus !== 'NOT_STARTED' && (
              <button
                type="button"
                onClick={() => setStepperOpen((o) => !o)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-sm transition-colors"
              >
                {stepperOpen
                  ? 'Hide Setup Stepper'
                  : isPublished || isClosed
                    ? 'View Fee Configuration'
                    : 'Resume Fee Setup'}
              </button>
            )}
          </div>
        </div>

        {/* Summary Metrics */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
          <div className="p-3.5 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700">
            <div className="text-xs text-slate-500">Configured Categories</div>
            <div className="text-xl font-black text-slate-900 dark:text-white mt-0.5">
              {counts.activeCategories ?? 0} / {counts.totalCategories ?? 0}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700">
            <div className="text-xs text-slate-500">Classes with Fee Rules</div>
            <div className="text-xl font-black text-slate-900 dark:text-white mt-0.5">
              {(counts.configuredClasses ?? 0) + (counts.noFeeClasses ?? 0)} / {counts.totalClasses ?? 0}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700">
            <div className="text-xs text-slate-500">Fee Structures / Drafts</div>
            <div className="text-xl font-black text-slate-900 dark:text-white mt-0.5">{counts.structureCount ?? 0}</div>
          </div>
          <div className="p-3.5 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700">
            <div className="text-xs text-slate-500">Student Assignment</div>
            <div className="text-xl font-black text-slate-900 dark:text-white mt-0.5">
              {counts.assignedStudents ?? 0} / {counts.confirmedStudents ?? 0}
            </div>
          </div>
        </div>
      </div>

      {/* 7-Step Fee Setup Stepper */}
      {(stepperOpen || overview.setup || isClosed) && overview.derivedStatus !== 'NOT_STARTED' && (
        <div className="p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm space-y-6">
          <div className="flex flex-wrap gap-2 pb-4 border-b border-slate-200 dark:border-slate-700">
            {STEPS.map((s) => {
              const active = step === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStep(s.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors ${
                    active
                      ? 'bg-emerald-600 border-emerald-600 text-white shadow-sm'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-emerald-50'
                  }`}
                >
                  <span>{s.id}.</span>
                  <span>{s.title}</span>
                  {s.id === 7 && isPublished && <CheckCircle2 size={13} />}
                </button>
              );
            })}
          </div>

          {step === 1 && (
            <StepCategories
              academicYear={year}
              sourceYear={chosenSourceYear}
              isEditable={isEditable}
              onDataChanged={loadOverview}
            />
          )}
          {step === 2 && (
            <StepTerms
              academicYear={year}
              sourceYear={chosenSourceYear}
              isEditable={isEditable}
              onDataChanged={loadOverview}
            />
          )}
          {step === 3 && (
            <StepClassFees
              academicYear={year}
              sourceYear={chosenSourceYear}
              isEditable={isEditable}
              setup={overview.setup}
              onDataChanged={loadOverview}
            />
          )}
          {step === 4 && <StepStudents academicYear={year} />}
          {step === 5 && (
            <StepConcessions
              academicYear={year}
              isEditable={isEditable}
              onDataChanged={loadOverview}
            />
          )}
          {step === 6 && <StepTransportCheck academicYear={year} />}
          {step === 7 && (
            <StepReviewPublish
              academicYear={year}
              onJumpStep={(targetStep) => setStep(targetStep)}
              onDataChanged={loadOverview}
            />
          )}

          <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-slate-700">
            <button
              type="button"
              disabled={step === 1}
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold disabled:opacity-40"
            >
              <ChevronLeft size={16} /> Previous
            </button>
            <button
              type="button"
              disabled={step === 7}
              onClick={() => setStep((s) => Math.min(7, s + 1))}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-sm font-bold"
            >
              Next <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
