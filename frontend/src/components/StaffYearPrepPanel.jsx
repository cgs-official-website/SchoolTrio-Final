import React, { useState, useMemo, useEffect } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  LuCalendar as Calendar,
  LuUsers as Users,
  LuCircleCheck as CheckCircle2,
  LuTriangleAlert as AlertTriangle,
  LuLock as Lock,
  LuUserPlus as UserPlus,
  LuUserCheck as UserCheck,
  LuUserX as UserX,
  LuClipboardCheck as ClipboardCheck,
  LuSparkles as Sparkles,
  LuExternalLink as ExternalLink,
  LuX as X,
  LuChevronDown as ChevronDown,
  LuChevronUp as ChevronUp
} from 'react-icons/lu';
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
    label: 'Partially Configured',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'
  },
  COMPLETED: {
    label: 'Completed',
    cls: 'bg-primary-50 text-primary-700 border-primary-200 dark:bg-primary-900/30 dark:text-primary-300 dark:border-primary-800'
  }
};

export const ROSTER_BADGE = {
  PENDING: {
    label: 'Pending',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700'
  },
  CONTINUING: {
    label: 'Continuing',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700'
  },
  NEW: {
    label: 'New',
    cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-900/30 dark:text-sky-300 dark:border-sky-700'
  },
  NOT_CONTINUING: {
    label: 'Not Continuing',
    cls: 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-600'
  }
};

export default function StaffYearPrepPanel({
  academicYear,
  setup,
  staffList = [],
  hasWritePermission = false,
  suggestPrevAssign = false,
  onToggleSuggestPrevAssign,
  onPrepareRoster,
  onBulkRosterUpdate,
  onSingleRosterUpdate,
  onOpenAddNewStaff,
  onCompleteSetup,
  busyAction = ''
}) {
  const [selectedIds, setSelectedIds] = useState([]);
  // Default to the "To Decide" queue (PENDING). Once a staff member is confirmed
  // (Continuing / Not Continuing) they leave this queue and live under their own filter.
  const [rosterFilter, setRosterFilter] = useState('PENDING');
  const [workspaceOpen, setWorkspaceOpen] = useState(true);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [confirmNotContinuingOpen, setConfirmNotContinuingOpen] = useState(false);
  const [showMissingList, setShowMissingList] = useState(false);

  const isClosed = Boolean(setup?.isReadOnly || academicYear?.status === 'CLOSED');
  const isCurrent = Boolean(academicYear?.isCurrent);
  const isUpcomingUnprepared = !isCurrent && !isClosed && setup?.status === 'SETUP_REQUIRED';
  const showPrepWorkspace = !isCurrent && !isClosed && (setup?.total || 0) > 0 && (setup?.status !== 'COMPLETED' || workspaceOpen);

  const effectiveFilter = rosterFilter;

  const filteredStaff = useMemo(() => {
    const list = Array.isArray(staffList) ? staffList : [];
    if (effectiveFilter === 'all') return list;
    if (effectiveFilter === 'missing_assignments') {
      return list.filter((s) => {
        const rs = s.rosterStatus;
        if (rs !== 'CONTINUING' && rs !== 'NEW') return false;
        if (s.staffType !== 'teaching' || s.isExitedForYear) return false;
        const ya = s.yearAssignments || {};
        return (ya.classTeacherUnits?.length || 0) === 0 && (ya.subjects?.length || 0) === 0;
      });
    }
    return list.filter((s) => s.rosterStatus === effectiveFilter);
  }, [staffList, effectiveFilter]);

  // Keep the selection in sync with what is actually visible: when a filter changes or
  // staff get confirmed and disappear from the list, drop them from the selection.
  useEffect(() => {
    const visibleIds = new Set(filteredStaff.map((s) => s.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => visibleIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [filteredStaff]);

  if (!academicYear || !setup) return null;

  const badge = STATUS_BADGE[setup.status] || STATUS_BADGE.NOT_CONFIGURED;
  const selectableVisible = filteredStaff.filter((s) => !s.isExitedForYear);
  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((s) => selectedIds.includes(s.id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(selectableVisible.map((s) => s.id));
    }
  };

  const toggleSelectOne = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runBulkAction = async (rosterStatus) => {
    if (selectedIds.length === 0 || !onBulkRosterUpdate) return;
    // Only send staff whose decision actually changes (never re-submit already confirmed ones).
    const byId = new Map((Array.isArray(staffList) ? staffList : []).map((s) => [s.id, s]));
    const idsToUpdate = selectedIds.filter((id) => byId.get(id)?.rosterStatus !== rosterStatus);
    if (idsToUpdate.length === 0) {
      toast(`Selected staff are already marked ${rosterStatus === 'CONTINUING' ? 'Continuing' : 'Not Continuing'}.`);
      setSelectedIds([]);
      return;
    }
    await onBulkRosterUpdate({ staffIds: idsToUpdate, rosterStatus });
    setSelectedIds([]);
  };

  return (
    <div className="space-y-4 mb-6">
      {/* Compact Academic Year & Staff Roster Setup Bar */}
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

          {(setup.total || 0) > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 font-semibold">
                {setup.continuing || 0} Continuing
              </span>
              {(setup.newStaff || 0) > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300 font-semibold">
                  {setup.newStaff} New
                </span>
              )}
              {(setup.notContinuing || 0) > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 font-semibold">
                  {setup.notContinuing} Not Continuing
                </span>
              )}
              {(setup.pending || 0) > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 font-semibold">
                  {setup.pending} Pending
                </span>
              )}
              {(setup.missingAssignmentsCount || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setShowMissingList((v) => !v)}
                  title="Click to see which staff have no class/subject assignment"
                  className="px-2 py-0.5 rounded-full bg-orange-50 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300 font-semibold hover:bg-orange-100 underline decoration-dotted underline-offset-2 inline-flex items-center gap-1"
                >
                  {setup.missingAssignmentsCount} Without Assignments
                  {showMissingList ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isCurrent && !isClosed && (setup.total || 0) > 0 && setup.status === 'COMPLETED' && (
            <button
              type="button"
              onClick={() => setWorkspaceOpen((v) => !v)}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 flex items-center gap-1.5"
            >
              {workspaceOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {workspaceOpen ? 'Hide Preparation Table' : 'Review Roster & Assignments'}
            </button>
          )}

          {setup.canComplete && hasWritePermission && !isClosed && (
            <button
              type="button"
              disabled={busyAction === 'complete'}
              onClick={() => setReviewModalOpen(true)}
              className="px-4 py-1.5 rounded-xl text-xs font-bold bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 flex items-center gap-1.5 transition-colors shadow-sm"
            >
              <ClipboardCheck size={15} />
              {busyAction === 'complete' ? 'Completing...' : 'Complete Staff Preparation'}
            </button>
          )}
        </div>
      </div>

      {/* Staff Without Assignments (click the orange chip above) */}
      {showMissingList && (setup.missingAssignmentsCount || 0) > 0 && (
        <div className="bg-orange-50/80 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-800 rounded-2xl p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-orange-900 dark:text-orange-200">
                Teaching staff without class / subject assignment — {academicYear.label}
              </p>
              <p className="text-xs text-orange-800/90 dark:text-orange-300/90 mt-0.5">
                Assign them in Class List (class teacher) or Subject Management (subject teacher).
              </p>
            </div>
            <button type="button" onClick={() => setShowMissingList(false)} className="p-1 text-orange-700 hover:text-orange-900" aria-label="Close">
              <X size={16} />
            </button>
          </div>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {(setup.missingAssignments || []).map((m) => (
              <li key={m.staffId} className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-orange-200 dark:border-orange-800 text-xs">
                <div className="font-bold text-slate-900 dark:text-white">{m.name}</div>
                <div className="text-slate-500 dark:text-slate-400">
                  {m.designation || 'Teaching staff'} · {ROSTER_BADGE[m.rosterStatus]?.label || m.rosterStatus}
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex gap-2">
            <Link to="/admin/classes" className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-orange-300 text-xs font-bold text-orange-900 dark:text-orange-200 inline-flex items-center gap-1">
              Class List <ExternalLink size={12} />
            </Link>
            <Link to="/admin/subjects" className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-orange-300 text-xs font-bold text-orange-900 dark:text-orange-200 inline-flex items-center gap-1">
              Subjects <ExternalLink size={12} />
            </Link>
          </div>
        </div>
      )}

      {/* Historical Read-Only Notice */}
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
              Staff roster decisions and year-specific teaching assignments for {academicYear.label} are locked for historical integrity and cannot be altered.
            </p>
          </div>
        </div>
      )}

      {/* Prerequisite Links Notice for Upcoming Year */}
      {!isCurrent && !isClosed && (!setup.prereqs?.hasClassesConfigured || !setup.prereqs?.hasSubjectsConfigured) && (
        <div className="bg-amber-50/80 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600" />
            <div>
              <p className="font-bold">Classes, Sections, or Subjects for {academicYear.label} are not configured yet</p>
              <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/90">
                Class List and Subject Management are the authoritative places for teacher assignments. Configure upcoming classes and subjects first so assignments display here cleanly.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!setup.prereqs?.hasClassesConfigured && (
              <Link
                to="/admin/classes"
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-xs font-bold text-amber-900 dark:text-amber-200 hover:bg-amber-100/60 inline-flex items-center gap-1"
              >
                Class List <ExternalLink size={12} />
              </Link>
            )}
            {!setup.prereqs?.hasSubjectsConfigured && (
              <Link
                to="/admin/subjects"
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-xs font-bold text-amber-900 dark:text-amber-200 hover:bg-amber-100/60 inline-flex items-center gap-1"
              >
                Subject Management <ExternalLink size={12} />
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Unconfigured Upcoming Year Setup Hero Card */}
      {isUpcomingUnprepared && (
        <div className="bg-gradient-to-br from-primary-50/80 via-white to-emerald-50/40 dark:from-slate-900 dark:via-slate-900 dark:to-slate-800 border border-primary-200 dark:border-primary-800 rounded-3xl p-6 sm:p-8 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2.5 max-w-2xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary-100 dark:bg-primary-900/40 text-primary-700 dark:text-primary-300 text-xs font-bold">
                <Users size={13} /> Upcoming Academic Year Staff Preparation
              </div>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                Prepare Staff for {academicYear.label}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                No staff roster has been prepared for <strong>{academicYear.label}</strong> yet. Load the real roster from{' '}
                <strong>{setup.sourceYear?.label || 'the previous year'}</strong> as <strong>Pending</strong> so you can confirm who continues, mark exits as Not Continuing, or add new staff without modifying previous-year records.
              </p>
              <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={suggestPrevAssign}
                  onChange={(e) => onToggleSuggestPrevAssign?.(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                <span>
                  Suggest previous assignments for review (read-only preview; never auto-confirms class or subject teachers)
                </span>
              </label>
            </div>

            {hasWritePermission && (
              <div className="flex flex-col sm:flex-row lg:flex-col gap-3 shrink-0">
                <button
                  type="button"
                  disabled={busyAction === 'prepare'}
                  onClick={() => onPrepareRoster?.({ sourceAcademicYearId: setup.sourceYear?.id || null })}
                  className="px-5 py-3 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-bold text-sm shadow-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                >
                  <UserCheck size={17} />
                  {busyAction === 'prepare' ? 'Loading Previous Roster...' : `Load Staff Roster for ${academicYear.label}`}
                </button>
                <button
                  type="button"
                  onClick={onOpenAddNewStaff}
                  className="px-5 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-sm hover:bg-slate-50 flex items-center justify-center gap-2 transition-colors"
                >
                  <UserPlus size={16} /> Add New Staff Directly
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Interactive Roster Preparation Workspace */}
      {showPrepWorkspace && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/50">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Users size={18} className="text-primary-600" />
                Prepare Staff Roster — {academicYear.label}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Confirm Continuing vs Not Continuing decisions. Class/subject teachers are managed authoritatively in Class List & Subject Management.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={suggestPrevAssign}
                  onChange={(e) => onToggleSuggestPrevAssign?.(e.target.checked)}
                  className="rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                <Sparkles size={13} className="text-primary-600" />
                Suggest Previous Assignments
              </label>

              <select
                value={effectiveFilter}
                onChange={(e) => {
                  setRosterFilter(e.target.value);
                  setSelectedIds([]);
                }}
                className="text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-slate-700 dark:text-slate-200"
              >
                <option value="PENDING">To Decide / Pending ({setup.pending || 0})</option>
                <option value="CONTINUING">Continuing ({setup.continuing || 0})</option>
                <option value="NEW">New ({setup.newStaff || 0})</option>
                <option value="NOT_CONTINUING">Not Continuing ({setup.notContinuing || 0})</option>
                <option value="missing_assignments">Missing Teaching Assignments ({setup.missingAssignmentsCount || 0})</option>
                <option value="all">All Staff ({staffList.length})</option>
              </select>
            </div>
          </div>

          {/* Bulk Action Bar */}
          {hasWritePermission && (
            <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {selectedIds.length} selected
                </span>
                <button
                  type="button"
                  disabled={selectedIds.length === 0 || busyAction === 'bulk'}
                  onClick={() => runBulkAction('CONTINUING')}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40 inline-flex items-center gap-1.5 transition-colors"
                >
                  <UserCheck size={14} /> Continue for Next Year
                </button>
                <button
                  type="button"
                  disabled={selectedIds.length === 0 || busyAction === 'bulk'}
                  onClick={() => setConfirmNotContinuingOpen(true)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center gap-1.5 transition-colors"
                >
                  <UserX size={14} /> Mark as Not Continuing
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenAddNewStaff}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-primary-50 text-primary-700 hover:bg-primary-100 border border-primary-200 dark:bg-primary-900/30 dark:text-primary-300 dark:border-primary-800 inline-flex items-center gap-1.5"
                >
                  <UserPlus size={14} /> Add New Staff
                </button>
                <Link
                  to="/admin/classes"
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-primary-600 border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1"
                >
                  Class List <ExternalLink size={12} />
                </Link>
                <Link
                  to="/admin/subjects"
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-primary-600 border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1"
                >
                  Subjects <ExternalLink size={12} />
                </Link>
              </div>
            </div>
          )}

          {/* Prep Table */}
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 uppercase font-bold sticky top-0 z-10">
                <tr>
                  <th className="p-3 w-9">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                      aria-label="Select all eligible staff"
                      className="rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                    />
                  </th>
                  <th className="p-3">Staff Member</th>
                  <th className="p-3">Lifecycle / Previous Status</th>
                  <th className="p-3">{academicYear.label} Status</th>
                  <th className="p-3">Assignments Summary ({academicYear.label})</th>
                  {hasWritePermission && <th className="p-3 text-right">Decision</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredStaff.map((member) => {
                  const rBadge = ROSTER_BADGE[member.rosterStatus] || ROSTER_BADGE.PENDING;
                  const ya = member.yearAssignments || {};
                  const sa = member.suggestedAssignments || null;
                  const units = ya.classTeacherUnits || [];
                  const subs = ya.subjects || [];
                  const isExited = Boolean(member.isExitedForYear);

                  return (
                    <tr key={member.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="p-3">
                        <input
                          type="checkbox"
                          disabled={isExited}
                          checked={selectedIds.includes(member.id)}
                          onChange={() => toggleSelectOne(member.id)}
                          title={isExited ? member.exitBlockReason : 'Select staff member'}
                          className="rounded border-slate-300 text-primary-600 focus:ring-primary-500 disabled:opacity-40"
                        />
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-slate-900 dark:text-white">{member.name}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {member.employeeId || 'No ID'} · {member.designation || member.staffType}
                        </div>
                      </td>
                      <td className="p-3">
                        <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {member.status}
                        </span>
                        {member.employmentEndDate && (
                          <div className="text-[11px] text-rose-600 dark:text-rose-400 mt-0.5">
                            Ended: {member.employmentEndDate}
                          </div>
                        )}
                      </td>
                      <td className="p-3">
                        <span className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${rBadge.cls}`}>
                          {rBadge.label}
                        </span>
                        {isExited && (
                          <p className="text-[10px] text-rose-600 dark:text-rose-400 mt-1 max-w-xs" title={member.exitBlockReason}>
                            Blocked from continuing: permanent exit recorded.
                          </p>
                        )}
                      </td>
                      <td className="p-3">
                        {member.staffType !== 'teaching' ? (
                          <span className="text-slate-500 dark:text-slate-400">Non-Teaching Staff</span>
                        ) : (
                          <div className="space-y-1">
                            {units.length === 0 && subs.length === 0 ? (
                              <span className="inline-flex px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 font-medium">
                                Pending / No {academicYear.label} assignments yet
                              </span>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                {units.map((u, idx) => (
                                  <span key={`u-${idx}`} className="px-2 py-0.5 rounded-md bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-300 font-semibold">
                                    CT: {u.label}
                                  </span>
                                ))}
                                {subs.map((sub) => (
                                  <span key={sub.id} className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                    {sub.name}
                                  </span>
                                ))}
                              </div>
                            )}

                            {suggestPrevAssign && sa && (sa.classTeacherUnits?.length > 0 || sa.subjects?.length > 0) && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-1 items-center">
                                <span className="font-semibold text-amber-700 dark:text-amber-400">Suggested (Prev Year):</span>
                                {(sa.classTeacherUnits || []).map((u, idx) => (
                                  <span key={`su-${idx}`} className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800">
                                    CT: {u.label}
                                  </span>
                                ))}
                                {(sa.subjects || []).map((sub) => (
                                  <span key={`ss-${sub.id}`} className="px-1.5 py-0.5 rounded bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                                    {sub.name}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      {hasWritePermission && (
                        <td className="p-3 text-right whitespace-nowrap">
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              disabled={isExited || busyAction === 'bulk' || member.rosterStatus === 'CONTINUING'}
                              onClick={() => onSingleRosterUpdate?.(member.id, 'CONTINUING')}
                              title={isExited ? member.exitBlockReason : 'Confirm continuing'}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-40"
                            >
                              Continue
                            </button>
                            <button
                              type="button"
                              disabled={busyAction === 'bulk' || member.rosterStatus === 'NOT_CONTINUING'}
                              onClick={() => onSingleRosterUpdate?.(member.id, 'NOT_CONTINUING')}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200 disabled:opacity-40"
                            >
                              Not Continuing
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
                {filteredStaff.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-slate-500">
                      {effectiveFilter === 'PENDING'
                        ? (setup.pending || 0) === 0
                          ? 'All staff have been confirmed for this year. Use the filter above to review Continuing / Not Continuing staff.'
                          : 'No pending staff.'
                        : 'No staff records match this preparation filter.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Confirm Bulk Not Continuing */}
      <ConfirmModal
        isOpen={confirmNotContinuingOpen}
        onClose={() => setConfirmNotContinuingOpen(false)}
        onConfirm={() => {
          setConfirmNotContinuingOpen(false);
          runBulkAction('NOT_CONTINUING');
        }}
        title="Mark Selected Staff as Not Continuing"
        message={`Mark ${selectedIds.length} selected staff member(s) as Not Continuing for ${academicYear.label}? This only records the decision for ${academicYear.label} and leaves their permanent profile and previous years intact.`}
        confirmText="Mark Not Continuing"
      />

      {/* Completion Review Modal */}
      {reviewModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-700">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-primary-50 text-primary-600 dark:bg-primary-900/30 dark:text-primary-400">
                  <ClipboardCheck size={20} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">Complete Staff Preparation</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Academic Year {academicYear.label}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 space-y-3 text-sm">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Continuing</span>
                  <span className="font-bold text-emerald-600">{setup.continuing || 0}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">New Staff</span>
                  <span className="font-bold text-sky-600">{setup.newStaff || 0}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Not Continuing</span>
                  <span className="font-bold text-slate-600 dark:text-slate-300">{setup.notContinuing || 0}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Pending Confirmation</span>
                  <span className="font-bold text-slate-900 dark:text-white">{setup.pending || 0}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-700">
                  <span className="text-slate-500 dark:text-slate-400">Teaching Staff Missing Assignments</span>
                  <span className={`font-bold ${(setup.missingAssignmentsCount || 0) > 0 ? 'text-amber-600' : 'text-primary-600'}`}>
                    {setup.missingAssignmentsCount || 0}
                  </span>
                </div>
              </div>

              {(setup.missingAssignmentsCount || 0) > 0 && (
                <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 p-3 rounded-xl border border-amber-200 dark:border-amber-800">
                  Note: {setup.missingAssignmentsCount} continuing teaching staff member(s) do not have class/subject assignments yet in Class List or Subject Management for {academicYear.label}.
                </p>
              )}

              <p className="text-xs text-slate-500 dark:text-slate-400">
                Marking staff preparation <strong>Completed</strong> finalizes your roster review for {academicYear.label} without activating the academic year yet.
              </p>
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setReviewModalOpen(false);
                  await onCompleteSetup?.();
                }}
                className="px-5 py-2 rounded-xl bg-primary-600 text-white text-xs font-bold hover:bg-primary-700"
              >
                Confirm & Complete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
