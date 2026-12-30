import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LuCalendar as Calendar,
  LuCheck as Check,
  LuCircleAlert as AlertCircle,
  LuCircleCheck as CheckCircle2,
  LuCopy as Copy,
  LuLock as Lock,
  LuPlay as Play,
  LuRotateCcw as RotateCcw,
  LuSettings as Settings,
  LuTriangleAlert as AlertTriangle
} from 'react-icons/lu';
import { timetableYearSetupApi, TIMETABLE_YEAR_STATUS_META } from '../../../api/timetables';

const STEPS = [
  { id: 1, title: '1. Period Template' },
  { id: 2, title: '2. Copy Schedules' },
  { id: 3, title: '3. Edit & Review' },
  { id: 4, title: '4. Publish' }
];

export default function TimetableYearSetupPanel({
  selectedYear,
  overview,
  loadingOverview,
  onReloadAll,
  onOpenTemplateModal,
  onJumpToUnit,
  needsReviewOnly,
  onToggleNeedsReviewOnly,
  canEdit
}) {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [sourceYearId, setSourceYearId] = useState('');
  const [templatePreview, setTemplatePreview] = useState(null);
  const [carryPreview, setCarryPreview] = useState(null);
  const [sectionMapping, setSectionMapping] = useState({});
  const [reviewData, setReviewData] = useState(null);

  const isClosed = selectedYear?.status === 'CLOSED';
  const isCurrent = Boolean(selectedYear?.isCurrent);
  const statusKey = isClosed
    ? 'CLOSED'
    : (overview?.status || 'NOT_STARTED');
  const statusMeta = TIMETABLE_YEAR_STATUS_META[statusKey] || TIMETABLE_YEAR_STATUS_META.NOT_STARTED;

  useEffect(() => {
    setSourceYearId(overview?.defaultSourceYearId || '');
    setTemplatePreview(null);
    setCarryPreview(null);
    setSectionMapping({});
    setReviewData(null);
    if (overview?.status === 'PUBLISHED') {
      setStep(4);
    } else if (overview?.template) {
      setStep(overview?.stats?.totalPeriods > 0 ? 3 : 2);
    } else {
      setStep(1);
    }
  }, [selectedYear?.id, overview?.defaultSourceYearId, overview?.status, Boolean(overview?.template), (overview?.stats?.totalPeriods || 0) > 0]);

  const loadReview = useCallback(async () => {
    try {
      const res = await timetableYearSetupApi.getReview();
      setReviewData(res?.data || null);
    } catch {
      setReviewData(null);
    }
  }, []);

  useEffect(() => {
    if (selectedYear && (step === 3 || step === 4)) {
      loadReview();
    }
  }, [selectedYear?.id, step, overview?.stats?.totalPeriods, overview?.stats?.needsReviewCount, loadReview]);

  if (!selectedYear) return null;

  // On the current year, show only a compact alert banner if unpublished (per Section 12.1)
  if (isCurrent) {
    if (!overview || overview.isLive) return null;
    return (
      <div className="mb-4 p-4 rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-start gap-2.5 text-sm text-amber-900 dark:text-amber-200">
          <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-bold">Timetable for {selectedYear.label} is not published yet</p>
            <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
              Teachers, students, parents, exams, and notifications cannot see this timetable until it is published.
              {overview?.stats?.needsReviewCount > 0 && ` (${overview.stats.needsReviewCount} period(s) need review first.)`}
            </p>
          </div>
        </div>
        {canEdit && (
          <button
            type="button"
            disabled={busy || !overview?.checklist?.canPublish}
            onClick={async () => {
              setBusy(true);
              try {
                await timetableYearSetupApi.publish();
                toast.success(`Timetable published for ${selectedYear.label}`);
                await onReloadAll();
              } catch (err) {
                toast.error(err.message || 'Cannot publish timetable yet.');
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy ? 'Publishing...' : 'Publish Timetable Now'}
          </button>
        )}
      </div>
    );
  }

  if (overview?.migrationPending) {
    return (
      <div className="mb-4 p-4 rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 flex items-start gap-2.5 text-sm text-amber-900 dark:text-amber-200 shrink-0">
        <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
        <div>
          <p className="font-bold">Academic-year timetable setup is pending database migration</p>
          <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
            {overview.message || 'Apply migration 20261224100000_academic_year_timetables and restart the backend to prepare upcoming-year timetables.'}
          </p>
        </div>
      </div>
    );
  }

  const handlePreviewTemplate = async () => {
    if (!sourceYearId) {
      toast.error('Select a source year first.');
      return;
    }
    setBusy(true);
    try {
      const res = await timetableYearSetupApi.copyTemplate({ sourceYearId }, { dryRun: true });
      setTemplatePreview(res?.data || null);
    } catch (err) {
      toast.error(err.message || 'Could not preview template.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyTemplate = async () => {
    if (!sourceYearId) return;
    setBusy(true);
    try {
      const res = await timetableYearSetupApi.copyTemplate({ sourceYearId }, { dryRun: false });
      toast.success(`Copied ${res?.data?.slotCount || 0} template slot(s) into ${selectedYear.label}`);
      setTemplatePreview(null);
      await onReloadAll();
      setStep(2);
    } catch (err) {
      toast.error(err.message || 'Failed to copy period template.');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewCarryForward = async () => {
    if (!sourceYearId) {
      toast.error('Select a source year first.');
      return;
    }
    setBusy(true);
    try {
      const res = await timetableYearSetupApi.carryForward(
        { sourceYearId, sectionMapping },
        { dryRun: true }
      );
      setCarryPreview(res?.data || null);
    } catch (err) {
      toast.error(err.message || 'Failed to preview carry-forward.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyCarryForward = async () => {
    if (!sourceYearId) return;
    setBusy(true);
    try {
      const res = await timetableYearSetupApi.carryForward(
        { sourceYearId, sectionMapping },
        { dryRun: false }
      );
      const d = res?.data || {};
      toast.success(
        `Carried ${d.createdCount || 0} period(s) (${d.needsReviewCount || 0} need review)`
      );
      setCarryPreview(null);
      await onReloadAll();
      setStep(d.needsReviewCount > 0 ? 3 : 4);
    } catch (err) {
      toast.error(err.message || 'Failed to carry forward schedules.');
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    setBusy(true);
    try {
      await timetableYearSetupApi.publish();
      toast.success(
        `Published timetable for ${selectedYear.label}. It will become live automatically when ${selectedYear.label} is activated.`
      );
      await onReloadAll();
    } catch (err) {
      toast.error(err.message || 'Cannot publish timetable yet.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnpublish = async () => {
    setBusy(true);
    try {
      await timetableYearSetupApi.unpublish({ reason: 'Returned to draft by administrator' });
      toast.success(`${selectedYear.label} timetable moved back to Draft.`);
      await onReloadAll();
    } catch (err) {
      toast.error(err.message || 'Could not unpublish timetable.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleNoTimetable = async (classId, nextVal) => {
    setBusy(true);
    try {
      await timetableYearSetupApi.toggleNoTimetableClass(classId, nextVal);
      await onReloadAll();
      await loadReview();
    } catch (err) {
      toast.error(err.message || 'Failed to update class timetable setting.');
    } finally {
      setBusy(false);
    }
  };

  const prevYears = overview?.previousYears || [];

  return (
    <div className="mb-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm shrink-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <Calendar size={18} className="text-primary-600" />
          <span className="font-bold text-slate-900 dark:text-white text-sm">
            Academic Year {selectedYear.label} ({isClosed ? 'Closed' : 'Upcoming'})
          </span>
          <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${statusMeta.badgeClass}`}>
            {statusMeta.label}
          </span>
          {overview && (
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {overview.stats?.totalPeriods || 0} period(s)
              {overview.stats?.needsReviewCount > 0 ? ` · ${overview.stats.needsReviewCount} need review` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(overview?.stats?.needsReviewCount || 0) > 0 && (
            <button
              type="button"
              onClick={() => onToggleNeedsReviewOnly(!needsReviewOnly)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                needsReviewOnly
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800'
              }`}
            >
              {needsReviewOnly
                ? 'Showing Needs Review Only'
                : `Filter Needs Review (${overview.stats.needsReviewCount})`}
            </button>
          )}
          {isClosed && (
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-xl">
              <Lock size={13} /> Read-Only Historical View
            </span>
          )}
        </div>
      </div>

      {!isClosed && overview && !loadingOverview && (
        <>
          {!overview.prerequisites?.classesConfigured && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              Configure Classes &amp; Sections, Subjects, and Staff Roster for {selectedYear.label} first before building schedules.
            </div>
          )}

          {/* Step selector */}
          <div className="flex flex-wrap gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            {STEPS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(s.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                  step === s.id
                    ? 'bg-primary-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {s.title}
              </button>
            ))}
          </div>

          {step === 1 && (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-bold text-slate-800 dark:text-slate-200">
                    Period Template (Bell Schedule) for {selectedYear.label}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    {overview.template
                      ? `Active template: "${overview.template.name}" (${overview.template.slots?.length || 0} slot(s)).`
                      : `No period template configured yet for ${selectedYear.label}. Copy from a previous year or create a custom one.`}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    {prevYears.length > 0 && (
                      <select
                        value={sourceYearId}
                        onChange={(e) => {
                          setSourceYearId(e.target.value);
                          setTemplatePreview(null);
                        }}
                        className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold"
                      >
                        <option value="">Source Year...</option>
                        {prevYears.map((y) => (
                          <option key={y.id} value={y.id}>
                            {y.label} {y.isCurrent ? '(Current)' : ''} · {y.periodCount} periods
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      disabled={busy || !sourceYearId}
                      onClick={handlePreviewTemplate}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      <Copy size={13} /> Preview Copy Template
                    </button>
                    <button
                      type="button"
                      onClick={onOpenTemplateModal}
                      className="px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-700 text-white font-bold hover:bg-slate-800 inline-flex items-center gap-1.5"
                    >
                      <Settings size={13} /> {overview.template ? 'Edit Template' : 'Create from Scratch'}
                    </button>
                  </div>
                )}
              </div>

              {templatePreview && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800 dark:text-slate-100">
                      Preview: {templatePreview.sourceTemplate?.name} ({templatePreview.slotCount} slots from {templatePreview.sourceYear?.label})
                    </span>
                    <button
                      type="button"
                      disabled={busy || templatePreview.targetHasPeriods}
                      onClick={handleCopyTemplate}
                      className="px-3 py-1.5 rounded-xl bg-primary-600 text-white font-bold hover:bg-primary-700 disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      <Check size={13} /> Copy Template to {selectedYear.label}
                    </button>
                  </div>
                  {templatePreview.targetHasPeriods && (
                    <p className="text-rose-600 font-semibold">
                      Target year already has periods assigned; edit the template directly instead of replacing it.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-200">
                    Copy Schedules into {selectedYear.label}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Sections are matched strictly against {selectedYear.label}&apos;s configured sections. Missing subjects or exited teachers are flagged for review instead of copied silently.
                  </p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={sourceYearId}
                      onChange={(e) => {
                        setSourceYearId(e.target.value);
                        setCarryPreview(null);
                      }}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold"
                    >
                      <option value="">Source Year...</option>
                      {prevYears.map((y) => (
                        <option key={y.id} value={y.id}>
                          {y.label} {y.isCurrent ? '(Current)' : ''} · {y.periodCount} periods
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !sourceYearId}
                      onClick={handlePreviewCarryForward}
                      className="px-3 py-1.5 rounded-xl border border-primary-300 bg-primary-50 text-primary-700 dark:bg-primary-950/30 dark:text-primary-300 font-bold hover:bg-primary-100 disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      <Play size={13} /> Preview Copy &amp; Section Mapping
                    </button>
                  </div>
                )}
              </div>

              {carryPreview && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-x-3 font-semibold text-slate-700 dark:text-slate-200">
                      <span>Ready: <strong className="text-emerald-600">{carryPreview.cleanCount}</strong></span>
                      <span>Needs Review: <strong className="text-amber-600">{carryPreview.needsReviewCount}</strong></span>
                      <span>Already Carried: <strong>{carryPreview.alreadyCarriedCount}</strong></span>
                      <span>Skipped: <strong>{carryPreview.skippedCount}</strong></span>
                    </div>
                    <button
                      type="button"
                      disabled={busy || carryPreview.willCreateCount === 0}
                      onClick={handleApplyCarryForward}
                      className="px-4 py-1.5 rounded-xl bg-primary-600 text-white font-bold hover:bg-primary-700 disabled:opacity-50"
                    >
                      {busy ? 'Copying...' : `Carry Forward ${carryPreview.willCreateCount} Period(s)`}
                    </button>
                  </div>

                  {carryPreview.unmappedSourceSections?.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="font-bold text-amber-800 dark:text-amber-300">
                        Unmapped Source Sections (choose a target section or leave empty to build manually):
                      </p>
                      <div className="grid sm:grid-cols-2 gap-2">
                        {carryPreview.unmappedSourceSections.map((u) => {
                          const targetCls = (overview.classesSummary || []).find((c) => c.classId === u.classId);
                          const targetSecs = targetCls?.sections || [];
                          return (
                            <div key={u.sourceSectionId} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800">
                              <span className="truncate font-semibold">
                                {targetCls?.className || 'Class'} - {u.sourceSectionName} ({u.periodCount} periods)
                              </span>
                              <select
                                value={sectionMapping[u.sourceSectionId] || ''}
                                onChange={(e) => {
                                  const nextVal = e.target.value || null;
                                  setSectionMapping((prev) => ({ ...prev, [u.sourceSectionId]: nextVal }));
                                }}
                                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                              >
                                <option value="">Leave Empty</option>
                                {targetSecs.map((ts) => (
                                  <option key={ts.sectionId} value={ts.sectionId}>
                                    → {ts.sectionName}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {carryPreview.flaggedPreview?.length > 0 && (
                    <div className="max-h-32 overflow-y-auto space-y-1">
                      <p className="font-bold text-amber-700 dark:text-amber-300">Flagged Periods Preview:</p>
                      {carryPreview.flaggedPreview.map((fp, idx) => (
                        <div key={idx} className="text-[11px] text-slate-600 dark:text-slate-300">
                          • {fp.className || 'Class'} · Day {fp.dayOfWeek} P{fp.periodNumber}: {fp.reviewReason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-2 text-xs">
              <p className="font-bold text-slate-800 dark:text-slate-200">
                Edit Schedules &amp; Resolve Flagged Periods below
              </p>
              {reviewData?.flaggedPeriods?.length > 0 ? (
                <div className="max-h-36 overflow-y-auto space-y-1.5">
                  {reviewData.flaggedPeriods.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 p-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800"
                    >
                      <span className="text-amber-900 dark:text-amber-200">
                        <strong>{p.className}{p.sectionName ? ` - ${p.sectionName}` : ''}</strong> · {p.day} P{p.periodNumber}:{' '}
                        {p.reviewReason || 'Missing teacher or subject'}
                      </span>
                      <button
                        type="button"
                        onClick={() => onJumpToUnit?.(p.classId, p.sectionId)}
                        className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 font-bold text-amber-800 dark:text-amber-200 shrink-0"
                      >
                        Fix in Grid
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-emerald-700 dark:text-emerald-300 font-semibold flex items-center gap-1.5">
                  <CheckCircle2 size={14} /> No periods are flagged for review. Proceed to Step 4 to review empty classes and publish.
                </p>
              )}
            </div>
          )}

          {step === 4 && (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-200">
                    Review &amp; Publish {selectedYear.label}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Publishing verifies every period has a valid teacher, subject, and no conflicts. A published upcoming timetable activates automatically when {selectedYear.label} becomes the current year.
                  </p>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-2">
                    {overview.status === 'PUBLISHED' ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleUnpublish}
                        className="px-3.5 py-2 rounded-xl border border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-200 font-bold inline-flex items-center gap-1.5"
                      >
                        <RotateCcw size={13} /> Revert to Draft
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy || !overview.checklist?.canPublish}
                        onClick={handlePublish}
                        className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 size={14} /> {busy ? 'Publishing...' : `Publish Timetable for ${selectedYear.label}`}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {overview.checklist?.blockers?.length > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900 space-y-2">
                  <p className="font-bold text-rose-800 dark:text-rose-300">Publish Checklist Blockers:</p>
                  {overview.checklist.blockers.map((b, i) => (
                    <div key={i} className="text-rose-700 dark:text-rose-300 space-y-1">
                      <p>• {b.message}</p>
                      {b.code === 'EMPTY_CLASSES' && Array.isArray(b.units) && (
                        <div className="pl-4 flex flex-wrap gap-1.5">
                          {[...new Map(b.units.map((u) => [u.classId, u])).values()].map((u) => (
                            <span
                              key={u.classId}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800"
                            >
                              <span>{u.className}</span>
                              {canEdit && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleToggleNoTimetable(u.classId, true)}
                                  className="text-[11px] font-bold text-primary-600 hover:underline"
                                >
                                  Mark No Timetable
                                </button>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {(overview.setup?.noTimetableClassIds || []).length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-500 font-semibold">Classes marked &quot;No Timetable&quot;:</span>
                  {(overview.classesSummary || [])
                    .filter((c) => c.noTimetable)
                    .map((c) => (
                      <span
                        key={c.classId}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                      >
                        {c.className}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => handleToggleNoTimetable(c.classId, false)}
                            className="text-rose-500 hover:underline ml-1"
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
