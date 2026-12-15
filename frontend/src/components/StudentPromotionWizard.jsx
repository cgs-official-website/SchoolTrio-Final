import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  LuCalendar as Calendar,
  LuGraduationCap as GraduationCap,
  LuCircleCheck as CheckCircle2,
  LuTriangleAlert as AlertTriangle,
  LuLock as Lock,
  LuArrowRight as ArrowRight,
  LuShuffle as Shuffle,
  LuLayers as Layers,
  LuClipboardCheck as ClipboardCheck,
  LuExternalLink as ExternalLink,
  LuTrash2 as Trash2,
  LuX as X,
  LuChevronUp as ChevronUp,
  LuSave as Save
} from 'react-icons/lu';
import toast from 'react-hot-toast';
import { studentsApi } from '../api/students';
import ConfirmModal from './ConfirmModal';

const STATUS_BADGE = {
  NOT_CONFIGURED: {
    label: 'Not Configured',
    cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
  },
  SETUP_REQUIRED: {
    label: 'Setup Required',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'
  },
  PARTIALLY_CONFIGURED: {
    label: 'Draft in Progress',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'
  },
  COMPLETED: {
    label: 'Completed',
    cls: 'bg-primary-50 text-primary-700 border-primary-200 dark:bg-primary-900/30 dark:text-primary-300 dark:border-primary-800'
  }
};

export const ENROLLMENT_STATUS_BADGE = {
  ACTIVE: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300',
  PROMOTED: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300',
  RETAINED: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-900/30 dark:text-sky-300',
  DRAFT: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300',
  TRANSFERRED: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300',
  WITHDRAWN: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-900/30 dark:text-rose-300',
  GRADUATED: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-900/30 dark:text-purple-300'
};

export default function StudentPromotionWizard({
  academicYear,
  setup,
  hasWritePermission = false,
  onCompletedOrChanged
}) {
  const [wizardOpen, setWizardOpen] = useState(false);
  const [activeStep, setActiveStep] = useState(1);
  const [plan, setPlan] = useState(null);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [busy, setBusy] = useState('');

  const [progressionsDraft, setProgressionsDraft] = useState([]);
  const [sourceClassFilter, setSourceClassFilter] = useState('all');
  const [selectedDraftIds, setSelectedDraftIds] = useState([]);
  const [bulkDecision, setBulkDecision] = useState('PROMOTE');
  const [bulkTargetClassId, setBulkTargetClassId] = useState('');

  const [allocClassId, setAllocClassId] = useState('');
  const [allocStrategy, setAllocStrategy] = useState('BALANCED');
  const [allocMaxPerSec, setAllocMaxPerSec] = useState('');
  const [allocSecCount, setAllocSecCount] = useState('');
  const [allocWarnings, setAllocWarnings] = useState([]);

  const [confirmFinalOpen, setConfirmFinalOpen] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const isClosed = Boolean(setup?.isReadOnly || academicYear?.status === 'CLOSED');
  const isCurrent = Boolean(academicYear?.isCurrent);
  const hasPrereqs = Boolean(setup?.prereqs?.hasClassesConfigured);

  useEffect(() => {
    setWizardOpen(false);
    setPlan(null);
    setProgressionsDraft([]);
    setSelectedDraftIds([]);
    setAllocWarnings([]);
  }, [academicYear?.id]);

  const loadPlan = useCallback(async () => {
    try {
      setLoadingPlan(true);
      const res = await studentsApi.getPromotionPlan();
      const p = res?.data || null;
      setPlan(p);
      setProgressionsDraft(p?.progressions || []);
      const drafts = (p?.targetEnrollments || []).filter((e) => e.isDraft);
      if (drafts.length > 0 && activeStep === 1) {
        setActiveStep(2);
      }
      if (!allocClassId && p?.targetClasses?.length > 0) {
        setAllocClassId(p.targetClasses[0].id);
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to load student promotion plan');
    } finally {
      setLoadingPlan(false);
    }
  }, [activeStep, allocClassId]);

  const openWizard = async (step = 1) => {
    setActiveStep(step);
    setWizardOpen(true);
    await loadPlan();
  };

  const draftEnrollments = useMemo(
    () => (plan?.targetEnrollments || []).filter((e) => e.isDraft),
    [plan]
  );

  const finalizedEnrollments = useMemo(
    () => (plan?.targetEnrollments || []).filter((e) => !e.isDraft),
    [plan]
  );

  const targetClassMap = useMemo(
    () => new Map((plan?.targetClasses || []).map((c) => [c.id, c])),
    [plan]
  );

  const sourceClassNameMap = useMemo(
    () => new Map((plan?.sourceClasses || []).map((c) => [c.classId, c.name])),
    [plan]
  );

  const filteredDrafts = useMemo(() => {
    if (sourceClassFilter === 'all') return draftEnrollments;
    if (sourceClassFilter === 'exceptions') return draftEnrollments.filter((d) => d.exceptionFlag);
    if (sourceClassFilter === 'unallocated') {
      return draftEnrollments.filter((d) => (d.decision === 'PROMOTE' || d.decision === 'RETAIN') && !d.sectionId);
    }
    return draftEnrollments.filter((d) => d.sourceClassId === sourceClassFilter);
  }, [draftEnrollments, sourceClassFilter]);

  const reviewStats = useMemo(() => {
    const stats = {
      eligible: plan?.eligibleStudents?.length || setup?.eligibleCount || 0,
      promoted: 0,
      retained: 0,
      transferred: 0,
      withdrawn: 0,
      graduated: 0,
      newAdmissions: finalizedEnrollments.filter((e) => e.decision === 'NEW_ADMISSION').length,
      awaitingSection: 0,
      missingClass: 0,
      exceptions: 0
    };
    for (const d of draftEnrollments) {
      if (d.decision === 'PROMOTE') stats.promoted++;
      else if (d.decision === 'RETAIN') stats.retained++;
      else if (d.decision === 'TRANSFER') stats.transferred++;
      else if (d.decision === 'WITHDRAW') stats.withdrawn++;
      else if (d.decision === 'GRADUATE') stats.graduated++;

      if (d.exceptionFlag) stats.exceptions++;
      if (d.decision === 'PROMOTE' || d.decision === 'RETAIN') {
        if (!d.classId) stats.missingClass++;
        else {
          const tc = targetClassMap.get(d.classId);
          if ((tc?.sections?.length || 0) > 0 && !d.sectionId) stats.awaitingSection++;
        }
      }
    }
    return stats;
  }, [draftEnrollments, finalizedEnrollments, plan, setup, targetClassMap]);

  if (!academicYear || !setup) return null;

  const badge = STATUS_BADGE[setup.status] || STATUS_BADGE.NOT_CONFIGURED;
  const isUpcomingSetup = !isCurrent && !isClosed && setup.status === 'SETUP_REQUIRED';
  const hasDraftsInProgress = !isCurrent && !isClosed && (setup.draftCount || 0) > 0;

  const handleSaveProgressions = async () => {
    try {
      setBusy('progressions');
      await studentsApi.saveClassProgressions(progressionsDraft);
      toast.success('Class progression mapping saved');
      await loadPlan();
    } catch (err) {
      toast.error(err?.message || 'Failed to save class progression rules');
    } finally {
      setBusy('');
    }
  };

  const handleStartPromotion = async () => {
    try {
      setBusy('start');
      const res = await studentsApi.startStudentPromotion({ progressions: progressionsDraft });
      toast.success(
        res?.data?.draftsCreated > 0
          ? `Created ${res.data.draftsCreated} promotion draft(s)`
          : 'Promotion draft loaded'
      );
      if (res?.data?.plan) setPlan(res.data.plan);
      else await loadPlan();
      setActiveStep(2);
      await onCompletedOrChanged?.();
    } catch (err) {
      toast.error(err?.message || 'Failed to start student promotion');
    } finally {
      setBusy('');
    }
  };

  const handleUpdateDrafts = async (updates) => {
    try {
      setBusy('drafts');
      await studentsApi.updatePromotionDrafts(updates);
      await loadPlan();
      await onCompletedOrChanged?.();
    } catch (err) {
      toast.error(err?.message || 'Failed to update promotion draft');
    } finally {
      setBusy('');
    }
  };

  const handleApplyBulkDecision = async () => {
    if (selectedDraftIds.length === 0) return;
    const updates = selectedDraftIds.map((enrollmentId) => ({
      enrollmentId,
      decision: bulkDecision,
      ...(bulkDecision === 'PROMOTE' && bulkTargetClassId ? { classId: bulkTargetClassId, sectionId: null } : {}),
      ...(bulkDecision === 'RETAIN' ? { sectionId: null } : {}),
      exceptionConfirmed: true
    }));
    await handleUpdateDrafts(updates);
    setSelectedDraftIds([]);
    toast.success(`Updated ${updates.length} student draft(s)`);
  };

  const handleRunAllocation = async () => {
    if (!allocClassId) {
      toast.error('Select a destination class for section allocation');
      return;
    }
    try {
      setBusy('allocate');
      const res = await studentsApi.allocatePromotionSections({
        strategy: allocStrategy,
        classId: allocClassId,
        maxPerSection: allocMaxPerSec ? Number(allocMaxPerSec) : null,
        sectionCount: allocSecCount ? Number(allocSecCount) : null
      });
      setAllocWarnings(res?.data?.warnings || []);
      toast.success(
        `Applied ${allocStrategy} allocation (${res?.data?.allocatedCount || 0} allocated to sections)`
      );
      await loadPlan();
      await onCompletedOrChanged?.();
    } catch (err) {
      toast.error(err?.message || 'Failed to allocate sections');
    } finally {
      setBusy('');
    }
  };

  const handleDiscardDrafts = async () => {
    setConfirmDiscardOpen(false);
    try {
      setBusy('discard');
      await studentsApi.discardPromotionDrafts();
      toast.success('Unconfirmed promotion drafts discarded');
      setWizardOpen(false);
      setPlan(null);
      await onCompletedOrChanged?.();
    } catch (err) {
      toast.error(err?.message || 'Failed to discard drafts');
    } finally {
      setBusy('');
    }
  };

  const handleConfirmFinalPromotion = async () => {
    setConfirmFinalOpen(false);
    try {
      setBusy('confirm');
      const res = await studentsApi.confirmStudentPromotion({ allowCapacityOverride: false });
      toast.success(
        `Confirmed ${res?.data?.confirmedCount || 0} student enrolment(s) for ${academicYear.label}`
      );
      setWizardOpen(false);
      await onCompletedOrChanged?.();
    } catch (err) {
      toast.error(err?.message || 'Confirmation blocked — check review warnings');
    } finally {
      setBusy('');
    }
  };

  const allFilteredSelected =
    filteredDrafts.length > 0 && filteredDrafts.every((d) => selectedDraftIds.includes(d.id));

  const selectedAllocClass = allocClassId ? targetClassMap.get(allocClassId) : null;

  return (
    <div className="space-y-4 mb-6">
      {/* Compact Academic Year & Student Enrollment Setup Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
            <Calendar size={13} className="text-primary-600" />
            Academic Year: {academicYear.label}
            {isCurrent ? ' (Current)' : isClosed ? ' (Closed)' : ' (Upcoming)'}
          </span>

          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${badge.cls}`}>
            {setup.status === 'COMPLETED' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
            Setup: {badge.label}
          </span>

          {(setup.totalEnrollments || 0) > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-semibold">
                {setup.totalEnrollments} Enrolled
              </span>
              {(setup.draftCount || 0) > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 font-semibold">
                  {setup.draftCount} Drafts Pending Confirm
                </span>
              )}
              {(setup.awaitingSection || 0) > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-orange-50 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300 font-semibold">
                  {setup.awaitingSection} Awaiting Section
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isCurrent && !isClosed && (hasDraftsInProgress || (setup.eligibleCount || 0) > 0) && setup.status !== 'COMPLETED' && hasWritePermission && (
            <button
              type="button"
              onClick={() => (wizardOpen ? setWizardOpen(false) : openWizard(hasDraftsInProgress ? 2 : 1))}
              className="px-4 py-1.5 rounded-xl text-xs font-bold bg-primary-600 text-white hover:bg-primary-700 inline-flex items-center gap-1.5 shadow-sm transition-colors"
            >
              {wizardOpen ? <ChevronUp size={15} /> : <GraduationCap size={15} />}
              {wizardOpen
                ? 'Hide Promotion Workspace'
                : hasDraftsInProgress
                  ? `Resume Promotion Draft (${setup.draftCount})`
                  : 'Start Student Promotion'}
            </button>
          )}
        </div>
      </div>

      {/* Closed Year Read-Only Notice */}
      {isClosed && (
        <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 flex items-start gap-3">
          <div className="p-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 shrink-0">
            <Lock size={16} />
          </div>
          <div>
            <p className="text-sm font-bold text-slate-900 dark:text-white">
              Historical Academic Year ({academicYear.label}) — Read-Only
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
              Original class/section placements, roll numbers, and enrolment statuses for {academicYear.label} are preserved read-only.
            </p>
          </div>
        </div>
      )}

      {/* Prerequisite Blocker: Classes & Sections Must Exist First */}
      {!isCurrent && !isClosed && !hasPrereqs && (
        <div className="bg-rose-50/80 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-rose-900 dark:text-rose-200">
            <AlertTriangle size={16} className="shrink-0 mt-0.5 text-rose-600" />
            <div>
              <p className="font-bold">Prerequisites Missing: Configure Classes & Sections for {academicYear.label}</p>
              <p className="mt-0.5">
                Student promotion and section allocation require {academicYear.label}&apos;s classes and sections to exist first. Configure them in Classes &amp; Sections before promoting students.
              </p>
            </div>
          </div>
          <Link
            to="/admin/classes"
            className="px-4 py-2 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 text-xs font-bold text-rose-800 dark:text-rose-200 hover:bg-rose-50 inline-flex items-center gap-1.5 shrink-0"
          >
            Go to Classes & Sections <ExternalLink size={13} />
          </Link>
        </div>
      )}

      {/* Natural Unconfigured Hero Card for Upcoming Year */}
      {isUpcomingSetup && !wizardOpen && (
        <div className="bg-gradient-to-br from-primary-50/80 via-white to-emerald-50/40 dark:from-slate-900 dark:via-slate-900 dark:to-slate-800 border border-primary-200 dark:border-primary-800 rounded-3xl p-6 sm:p-8 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2.5 max-w-2xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary-100 dark:bg-primary-900/40 text-primary-700 dark:text-primary-300 text-xs font-bold">
                <GraduationCap size={13} /> Student Promotion & Allocation
              </div>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                No students have been enrolled for {academicYear.label} yet.
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Start Student Promotion from <strong>{setup.sourceYear?.label || 'the previous year'}</strong> ({setup.eligibleCount || 0} eligible students). All decisions and section allocations remain a safe <strong>DRAFT</strong> until you confirm, and current-year student records stay untouched until {academicYear.label} is activated.
              </p>
            </div>

            {hasWritePermission && (
              <button
                type="button"
                disabled={!hasPrereqs}
                onClick={() => openWizard(1)}
                title={!hasPrereqs ? `Configure Classes & Sections for ${academicYear.label} first` : 'Start Student Promotion'}
                className="px-6 py-3 rounded-xl bg-primary-600 hover:bg-primary-700 disabled:opacity-45 text-white font-bold text-sm shadow-sm inline-flex items-center gap-2 shrink-0 transition-colors"
              >
                <GraduationCap size={18} />
                Start Student Promotion
              </button>
            )}
          </div>
        </div>
      )}

      {/* Multi-Step Promotion & Section Allocation Workspace */}
      {wizardOpen && !isCurrent && !isClosed && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-sm overflow-hidden">
          {/* Header & Stepper */}
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <GraduationCap size={18} className="text-primary-600" />
                Student Promotion & Allocation — {academicYear.label}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                All edits stay in DRAFT until Final Confirmation. Previous year enrolments are never altered.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 1, label: '1. Class Progression' },
                { id: 2, label: `2. Promotion Decisions (${draftEnrollments.length})` },
                { id: 3, label: '3. Section Allocation' },
                { id: 4, label: '4. Review & Confirm' }
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setActiveStep(st.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                    activeStep === st.id
                      ? 'bg-primary-600 text-white shadow-sm'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {st.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setWizardOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg ml-1"
                title="Collapse workspace"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {loadingPlan ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Loading promotion plan from database...
            </div>
          ) : !plan ? (
            <div className="p-8 text-center text-sm text-rose-600">
              Unable to load promotion plan. Check server connection and retry.
            </div>
          ) : (
            <div className="p-5 space-y-5">
              {/* STEP 1: Dynamic Class Progression Mapping */}
              {activeStep === 1 && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                        School Class Progression Map ({plan.sourceYear?.label} → {academicYear.label})
                      </h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Derived from your school&apos;s configured classes for {academicYear.label}. Customize where each class promotes or mark graduating/terminal classes before generating drafts.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy === 'progressions'}
                        onClick={handleSaveProgressions}
                        className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 inline-flex items-center gap-1.5"
                      >
                        <Save size={14} /> {busy === 'progressions' ? 'Saving...' : 'Save Mapping'}
                      </button>
                      <button
                        type="button"
                        disabled={!hasPrereqs || busy === 'start' || (plan.eligibleStudents?.length || 0) === 0}
                        onClick={handleStartPromotion}
                        className="px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold disabled:opacity-45 inline-flex items-center gap-1.5 shadow-sm"
                      >
                        {draftEnrollments.length > 0 ? 'Add Missing & Open Drafts' : 'Generate Promotion Draft'}
                        <ArrowRight size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 uppercase font-bold">
                        <tr>
                          <th className="p-3">Previous Class ({plan.sourceYear?.label})</th>
                          <th className="p-3">Eligible Students</th>
                          <th className="p-3">Destination Class ({academicYear.label})</th>
                          <th className="p-3">Graduating / Terminal?</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {progressionsDraft.map((row) => (
                          <tr key={row.sourceClassId}>
                            <td className="p-3 font-bold text-slate-900 dark:text-white">{row.sourceClassName}</td>
                            <td className="p-3">
                              <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-semibold">
                                {row.eligibleCount}
                              </span>
                            </td>
                            <td className="p-3">
                              <select
                                disabled={row.isTerminal}
                                value={row.targetClassId || ''}
                                onChange={(e) => {
                                  const val = e.target.value || null;
                                  setProgressionsDraft((prev) =>
                                    prev.map((p) =>
                                      p.sourceClassId === row.sourceClassId
                                        ? { ...p, targetClassId: val, isTerminal: !val }
                                        : p
                                    )
                                  );
                                }}
                                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs disabled:opacity-40"
                              >
                                <option value="">-- Graduating / No Destination Class --</option>
                                {(plan.targetClasses || []).map((tc) => (
                                  <option key={tc.id} value={tc.id}>
                                    {tc.name} ({tc.sections?.length || 0} section{tc.sections?.length === 1 ? '' : 's'})
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="p-3">
                              <label className="inline-flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(row.isTerminal)}
                                  onChange={(e) => {
                                    const isTerm = e.target.checked;
                                    setProgressionsDraft((prev) =>
                                      prev.map((p) =>
                                        p.sourceClassId === row.sourceClassId
                                          ? { ...p, isTerminal: isTerm, ...(isTerm ? { targetClassId: null } : {}) }
                                          : p
                                      )
                                    );
                                  }}
                                  className="rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                                />
                                <span className="text-slate-600 dark:text-slate-300">Mark as Graduating</span>
                              </label>
                            </td>
                          </tr>
                        ))}
                        {progressionsDraft.length === 0 && (
                          <tr>
                            <td colSpan={4} className="p-6 text-center text-slate-500">
                              No source classes with eligible students found in the previous academic year.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* STEP 2: Class-wise & Individual Promotion Decisions */}
              {activeStep === 2 && (
                <div className="space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={sourceClassFilter}
                        onChange={(e) => {
                          setSourceClassFilter(e.target.value);
                          setSelectedDraftIds([]);
                        }}
                        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold"
                      >
                        <option value="all">All Drafts ({draftEnrollments.length})</option>
                        <option value="exceptions">Exceptions / Review ({reviewStats.exceptions})</option>
                        <option value="unallocated">Awaiting Section ({reviewStats.awaitingSection})</option>
                        {(plan.sourceClasses || []).map((sc) => (
                          <option key={sc.classId} value={sc.classId}>
                            From {sc.name} ({sc.eligibleCount})
                          </option>
                        ))}
                      </select>

                      {selectedDraftIds.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 bg-primary-50 dark:bg-primary-900/20 border border-primary-200 dark:border-primary-800 px-3 py-1.5 rounded-xl">
                          <span className="text-xs font-bold text-primary-800 dark:text-primary-200">
                            {selectedDraftIds.length} selected →
                          </span>
                          <select
                            value={bulkDecision}
                            onChange={(e) => setBulkDecision(e.target.value)}
                            className="rounded-lg border border-primary-200 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
                          >
                            <option value="PROMOTE">Promote</option>
                            <option value="RETAIN">Retain in Same Class</option>
                            <option value="TRANSFER">Transferred</option>
                            <option value="WITHDRAW">Withdrawn</option>
                            <option value="GRADUATE">Graduated</option>
                          </select>
                          {bulkDecision === 'PROMOTE' && (
                            <select
                              value={bulkTargetClassId}
                              onChange={(e) => setBulkTargetClassId(e.target.value)}
                              className="rounded-lg border border-primary-200 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
                            >
                              <option value="">-- Target Class --</option>
                              {(plan.targetClasses || []).map((tc) => (
                                <option key={tc.id} value={tc.id}>{tc.name}</option>
                              ))}
                            </select>
                          )}
                          <button
                            type="button"
                            disabled={busy === 'drafts'}
                            onClick={handleApplyBulkDecision}
                            className="px-3 py-1 rounded-lg bg-primary-600 text-white text-xs font-bold hover:bg-primary-700"
                          >
                            Apply Decision
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setActiveStep(3)}
                      className="px-4 py-1.5 rounded-xl bg-primary-600 text-white text-xs font-bold hover:bg-primary-700 inline-flex items-center gap-1.5 self-start lg:self-auto"
                    >
                      Next: Section Allocation <ArrowRight size={14} />
                    </button>
                  </div>

                  <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-x-auto max-h-96">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 uppercase font-bold sticky top-0 z-10">
                        <tr>
                          <th className="p-3 w-9">
                            <input
                              type="checkbox"
                              checked={allFilteredSelected}
                              onChange={() =>
                                setSelectedDraftIds(allFilteredSelected ? [] : filteredDrafts.map((d) => d.id))
                              }
                              className="rounded border-slate-300 text-primary-600"
                            />
                          </th>
                          <th className="p-3">Student</th>
                          <th className="p-3">Previous Class</th>
                          <th className="p-3">Decision (Draft)</th>
                          <th className="p-3">Destination Class ({academicYear.label})</th>
                          <th className="p-3">Section (Draft)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {filteredDrafts.map((draft) => {
                          const targetCls = draft.classId ? targetClassMap.get(draft.classId) : null;
                          const isInactiveOutcome =
                            draft.decision === 'TRANSFER' || draft.decision === 'WITHDRAW' || draft.decision === 'GRADUATE';
                          return (
                            <tr key={draft.id} className={draft.exceptionFlag ? 'bg-amber-50/40 dark:bg-amber-900/10' : ''}>
                              <td className="p-3">
                                <input
                                  type="checkbox"
                                  checked={selectedDraftIds.includes(draft.id)}
                                  onChange={() =>
                                    setSelectedDraftIds((prev) =>
                                      prev.includes(draft.id) ? prev.filter((x) => x !== draft.id) : [...prev, draft.id]
                                    )
                                  }
                                  className="rounded border-slate-300 text-primary-600"
                                />
                              </td>
                              <td className="p-3">
                                <div className="font-bold text-slate-900 dark:text-white">{draft.studentName}</div>
                                <div className="text-[11px] text-slate-500">{draft.student?.admissionNumber}</div>
                                {draft.exceptionFlag && (
                                  <div className="mt-1 flex items-center gap-2 text-[11px] text-amber-700 dark:text-amber-300">
                                    <span>⚠ {draft.exceptionReason}</span>
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateDrafts([{ enrollmentId: draft.id, exceptionConfirmed: true }])}
                                      className="underline font-bold"
                                    >
                                      Confirm Review
                                    </button>
                                  </div>
                                )}
                              </td>
                              <td className="p-3 text-slate-600 dark:text-slate-300">
                                {sourceClassNameMap.get(draft.sourceClassId) || 'Unassigned'}
                              </td>
                              <td className="p-3">
                                <select
                                  value={draft.decision || 'PROMOTE'}
                                  onChange={(e) =>
                                    handleUpdateDrafts([{
                                      enrollmentId: draft.id,
                                      decision: e.target.value,
                                      exceptionConfirmed: true
                                    }])
                                  }
                                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-semibold"
                                >
                                  <option value="PROMOTE">Promote</option>
                                  <option value="RETAIN">Retain</option>
                                  <option value="TRANSFER">Transferred</option>
                                  <option value="WITHDRAW">Withdrawn</option>
                                  <option value="GRADUATE">Graduated</option>
                                </select>
                              </td>
                              <td className="p-3">
                                {isInactiveOutcome ? (
                                  <span className="text-slate-400 italic">Not Enrolled</span>
                                ) : (
                                  <select
                                    value={draft.classId || ''}
                                    onChange={(e) =>
                                      handleUpdateDrafts([{
                                        enrollmentId: draft.id,
                                        classId: e.target.value || null,
                                        sectionId: null,
                                        exceptionConfirmed: true
                                      }])
                                    }
                                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                                  >
                                    <option value="">-- Select Class --</option>
                                    {(plan.targetClasses || []).map((tc) => (
                                      <option key={tc.id} value={tc.id}>{tc.name}</option>
                                    ))}
                                  </select>
                                )}
                              </td>
                              <td className="p-3">
                                {isInactiveOutcome || !targetCls ? (
                                  <span className="text-slate-400">—</span>
                                ) : (targetCls.sections || []).length === 0 ? (
                                  <span className="text-[11px] text-slate-500">No sections configured</span>
                                ) : (
                                  <select
                                    value={draft.sectionId || ''}
                                    onChange={(e) =>
                                      handleUpdateDrafts([{
                                        enrollmentId: draft.id,
                                        sectionId: e.target.value || null,
                                        allocationStrategy: 'MANUAL'
                                      }])
                                    }
                                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                                  >
                                    <option value="">Pending Section</option>
                                    {targetCls.sections.map((sec) => (
                                      <option key={sec.id} value={sec.id}>
                                        Section {sec.name} ({sec.currentCount}{sec.capacity ? `/${sec.capacity}` : ''})
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {filteredDrafts.length === 0 && (
                          <tr>
                            <td colSpan={6} className="p-6 text-center text-slate-500">
                              No draft records in this view. Generate promotion drafts in Step 1 first.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* STEP 3: Section Allocation Strategies & Class Teachers Preview */}
              {activeStep === 3 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="lg:col-span-2 p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40 space-y-3">
                      <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <Layers size={16} className="text-primary-600" />
                        Section Allocation Strategy (Saved as Draft Preview)
                      </h4>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div>
                          <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Destination Class
                          </label>
                          <select
                            value={allocClassId}
                            onChange={(e) => setAllocClassId(e.target.value)}
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-semibold"
                          >
                            <option value="">-- Select Class --</option>
                            {(plan.targetClasses || []).map((tc) => (
                              <option key={tc.id} value={tc.id}>{tc.name}</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Allocation Method
                          </label>
                          <select
                            value={allocStrategy}
                            onChange={(e) => setAllocStrategy(e.target.value)}
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-semibold"
                          >
                            <option value="BALANCED">Balanced Automatic (Default)</option>
                            <option value="RETAIN_SECTION">Retain Previous Section Grouping (e.g. A → A)</option>
                            <option value="SHUFFLE">Shuffle Across Sections</option>
                          </select>
                        </div>

                        {(allocStrategy === 'BALANCED' || allocStrategy === 'SHUFFLE') && (
                          <>
                            <div>
                              <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                Max Students per Section (Optional)
                              </label>
                              <input
                                type="number"
                                min={1}
                                placeholder="Use section default capacity"
                                value={allocMaxPerSec}
                                onChange={(e) => setAllocMaxPerSec(e.target.value)}
                                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                              />
                            </div>
                            <div>
                              <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                Number of Sections to Use (Optional)
                              </label>
                              <input
                                type="number"
                                min={1}
                                placeholder={`All (${selectedAllocClass?.sections?.length || 0})`}
                                value={allocSecCount}
                                onChange={(e) => setAllocSecCount(e.target.value)}
                                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                              />
                            </div>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <p className="text-[11px] text-slate-500">
                          You can adjust any individual student manually in Step 2 after running an allocation strategy.
                        </p>
                        <button
                          type="button"
                          disabled={busy === 'allocate' || !allocClassId}
                          onClick={handleRunAllocation}
                          className="px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-45"
                        >
                          <Shuffle size={14} />
                          {busy === 'allocate' ? 'Allocating...' : 'Run Allocation Preview'}
                        </button>
                      </div>

                      {allocWarnings.length > 0 && (
                        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 space-y-1">
                          {allocWarnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
                        </div>
                      )}
                    </div>

                    {/* Destination Sections & Class Teachers Read-Only Card */}
                    <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold uppercase text-slate-500">
                          Sections & Teachers ({academicYear.label})
                        </h4>
                        <Link
                          to="/admin/classes"
                          className="text-[11px] font-bold text-primary-600 hover:underline inline-flex items-center gap-1"
                        >
                          Edit in Class List <ExternalLink size={11} />
                        </Link>
                      </div>
                      {!selectedAllocClass ? (
                        <p className="text-xs text-slate-500">Select a class to inspect sections and assigned class teachers.</p>
                      ) : (selectedAllocClass.sections || []).length === 0 ? (
                        <div className="text-xs text-slate-500 space-y-1">
                          <p>Whole class (no sections configured)</p>
                          <p className="text-[11px]">
                            Teachers:{' '}
                            {selectedAllocClass.classTeachers?.length > 0
                              ? selectedAllocClass.classTeachers.map((t) => t.name).join(', ')
                              : 'Pending / Not Assigned'}
                          </p>
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-52 overflow-y-auto">
                          {selectedAllocClass.sections.map((sec) => (
                            <div key={sec.id} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
                              <div className="flex justify-between font-bold text-slate-900 dark:text-white">
                                <span>Section {sec.name}</span>
                                <span>{sec.currentCount}{sec.capacity ? ` / ${sec.capacity}` : ' students'}</span>
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                Class Teacher:{' '}
                                {sec.classTeachers?.length > 0
                                  ? sec.classTeachers.map((t) => t.name).join(', ')
                                  : 'Pending / Not Assigned'}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setActiveStep(4)}
                      className="px-4 py-2 rounded-xl bg-primary-600 text-white text-xs font-bold hover:bg-primary-700 inline-flex items-center gap-1.5"
                    >
                      Next: Final Review & Confirm <ArrowRight size={14} />
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 4: Final Review & Atomic Confirmation */}
              {activeStep === 4 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {[
                      { label: 'Eligible Students', val: reviewStats.eligible, cls: 'bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white' },
                      { label: 'Promoted', val: reviewStats.promoted, cls: 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300' },
                      { label: 'Retained', val: reviewStats.retained, cls: 'bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300' },
                      { label: 'Transferred / Withdrawn', val: reviewStats.transferred + reviewStats.withdrawn, cls: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300' },
                      { label: 'Graduated', val: reviewStats.graduated, cls: 'bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-300' }
                    ].map((card) => (
                      <div key={card.label} className={`p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 ${card.cls}`}>
                        <div className="text-[11px] font-semibold opacity-80">{card.label}</div>
                        <div className="text-xl font-extrabold mt-0.5">{card.val}</div>
                      </div>
                    ))}
                  </div>

                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <span className="text-slate-500">New Admissions ({academicYear.label}): </span>
                      <strong className="text-slate-900 dark:text-white">{reviewStats.newAdmissions}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Missing Destination Class: </span>
                      <strong className={reviewStats.missingClass > 0 ? 'text-rose-600' : 'text-emerald-600'}>
                        {reviewStats.missingClass}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Awaiting Section Allocation: </span>
                      <strong className={reviewStats.awaitingSection > 0 ? 'text-rose-600' : 'text-emerald-600'}>
                        {reviewStats.awaitingSection}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Unresolved Exceptions: </span>
                      <strong className={reviewStats.exceptions > 0 ? 'text-rose-600' : 'text-emerald-600'}>
                        {reviewStats.exceptions}
                      </strong>
                    </div>
                  </div>

                  {(reviewStats.missingClass > 0 || reviewStats.awaitingSection > 0 || reviewStats.exceptions > 0) && (
                    <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                      <AlertTriangle size={16} className="shrink-0" />
                      <span>
                        Resolve missing classes, awaiting section allocations, or unconfirmed exceptions before confirming promotion.
                      </span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={draftEnrollments.length === 0 || busy === 'discard'}
                      onClick={() => setConfirmDiscardOpen(true)}
                      className="px-4 py-2 rounded-xl border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold hover:bg-rose-50 inline-flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <Trash2 size={14} /> Discard Draft
                    </button>

                    <button
                      type="button"
                      disabled={
                        draftEnrollments.length === 0 ||
                        busy === 'confirm' ||
                        reviewStats.missingClass > 0 ||
                        reviewStats.awaitingSection > 0 ||
                        reviewStats.exceptions > 0
                      }
                      onClick={() => setConfirmFinalOpen(true)}
                      className="px-6 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm disabled:opacity-45"
                    >
                      <ClipboardCheck size={16} />
                      {busy === 'confirm' ? 'Confirming...' : `Confirm Promotion for ${academicYear.label}`}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modals */}
      <ConfirmModal
        isOpen={confirmDiscardOpen}
        onClose={() => setConfirmDiscardOpen(false)}
        onConfirm={handleDiscardDrafts}
        title="Discard Promotion Draft"
        message={`Discard all unconfirmed draft promotion records for ${academicYear.label}? Previous-year enrolments and new admissions in ${academicYear.label} will not be affected.`}
        confirmText="Discard Drafts"
        type="danger"
      />

      <ConfirmModal
        isOpen={confirmFinalOpen}
        onClose={() => setConfirmFinalOpen(false)}
        onConfirm={handleConfirmFinalPromotion}
        title="Confirm Student Promotion & Allocation"
        message={`Finalize ${draftEnrollments.length} student enrolment record(s) for ${academicYear.label}? Current-year student records remain unchanged until you activate ${academicYear.label} in Academic Years setup.`}
        confirmText="Confirm Final Promotion"
      />
    </div>
  );
}
