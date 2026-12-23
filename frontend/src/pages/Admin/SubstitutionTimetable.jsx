import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Calendar,
  Search,
  RefreshCw,
  ClipboardList,
  CalendarPlus,
  Save,
  Send,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  Users,
  UserCheck,
  Star,
  X,
  RotateCcw,
  Ban,
  Edit3,
  History,
  ListChecks
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { useAcademicYear } from '../../context/AcademicYearContext';
import usePermissions from '../../hooks/usePermissions';
import { listStaff } from '../../api/staff';
import {
  getSubstitutionSummary,
  listAbsences,
  getAbsenceDetail,
  generateSubstitutions,
  getAvailableTeachers,
  suggestSubstitutions,
  assignSubstitutions,
  updateSubstitution,
  publishSubstitutions,
  cancelSubstitution,
  getDailySubstitutions,
  getSubstitutionHistory
} from '../../api/substitution';
import {
  getLocalTodayIso,
  formatIsoDateDisplay,
  formatTime12hr,
  getSubstitutionStatusMeta,
  formatCandidateReason,
  buildAssignPayloadFromDraft,
  getAcademicYearDateWindow,
  getDefaultDailyDateForYear,
  getUpcomingYearSubstitutionMessage,
  shouldApplyYearScopedResponse,
  getDailySubstitutionEmptyState
} from '../../utils/substitutionUi';
import { notifyDataChanged } from '../../utils/liveData';

const SKIP_REASON_LABELS = {
  SUNDAY: 'Sunday (Non-working)',
  HOLIDAY: 'School Holiday',
  NO_PERIODS: 'No Scheduled Periods',
  OUTSIDE_ACADEMIC_YEAR: 'Outside Any Academic Year',
  TIMETABLE_NOT_PUBLISHED: 'Timetable Not Published'
};

const HIDDEN_SUBJECT_WARNING_CODES = new Set(['SUBJECT_MISMATCH', 'SUBJECT_UNKNOWN']);

function addDaysLocalIso(iso, days) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

// Day-by-day rule: a leave date can be handled on that day or the day before.
function getNextAssignableDate(startDate, endDate, todayIso) {
  const tomorrowIso = addDaysLocalIso(todayIso, 1);
  if (!startDate || !endDate || endDate < todayIso) return { date: null, state: 'past' };
  const first = startDate > todayIso ? startDate : todayIso;
  if (first <= tomorrowIso) return { date: first, state: 'open' };
  return { date: first, state: 'upcoming', opensOn: addDaysLocalIso(first, -1) };
}

function filterSubstituteWarnings(warnings) {
  if (!Array.isArray(warnings)) return [];
  return warnings.filter((w) => !HIDDEN_SUBJECT_WARNING_CODES.has(w?.code));
}

function StatusBadge({ status }) {
  const meta = getSubstitutionStatusMeta(status);
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border whitespace-nowrap ${meta.badgeClass}`}>
      {meta.label}
    </span>
  );
}

function CandidateBadges({ metrics }) {
  if (!metrics) return null;
  const isTimetableSameClass = Boolean(metrics.teachesSameClassInTimetable);
  const isAssignedSameClass = Boolean(metrics.assignedToSameClass);
  const isSameClassFallback = Boolean(!isTimetableSameClass && !isAssignedSameClass && (metrics.teachesSameClass || metrics.sameClassHistory));
  const loadToday = metrics.todayPeriodsCount ?? ((metrics.regularPeriodsThatDay ?? 0) + (metrics.substitutionsThatDay ?? 0));

  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {metrics.subjectMatch && (
        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
          Subject Match
        </span>
      )}
      {isTimetableSameClass && (
        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300">
          Class Timetable
        </span>
      )}
      {isAssignedSameClass && (
        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300">
          Assigned Class
        </span>
      )}
      {isSameClassFallback && (
        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300">
          Same Class
        </span>
      )}
      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
        Load Today: {loadToday}
      </span>
    </div>
  );
}

function SubstituteSelector({
  row,
  selectedTeacherId,
  selectedTeacherName,
  isSuggested,
  disabled,
  cacheEntry,
  onOpenRequest,
  onSelectTeacher,
  placeholder = 'Select substitute teacher...'
}) {
  const [open, setOpen] = useState(false);
  const [showBusy, setShowBusy] = useState(true);
  const containerRef = useRef(null);
  const buttonRef = useRef(null);
  const [panelPos, setPanelPos] = useState(null);

  // Position the list with `fixed` so table/card overflow never clips it; flip upward near the bottom.
  const updatePanelPos = useCallback(() => {
    const el = buttonRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - r.bottom - 12;
    const spaceAbove = r.top - 12;
    const openUp = spaceBelow < 260 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(160, Math.min(380, openUp ? spaceAbove : spaceBelow));
    setPanelPos(
      openUp
        ? { left, width, maxHeight, bottom: window.innerHeight - r.top + 6 }
        : { left, width, maxHeight, top: r.bottom + 6 }
    );
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    updatePanelPos();
    window.addEventListener('resize', updatePanelPos);
    window.addEventListener('scroll', updatePanelPos, true);
    return () => {
      window.removeEventListener('resize', updatePanelPos);
      window.removeEventListener('scroll', updatePanelPos, true);
    };
  }, [open, updatePanelPos]);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const handleToggle = () => {
    if (disabled) return;
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      onOpenRequest(row.id);
    }
  };

  const eligible = cacheEntry?.data?.eligible || [];
  const ineligible = cacheEntry?.data?.ineligible || [];
  const maxPeriods = cacheEntry?.data?.maxPeriodsPerDay;
  const isClassStaff = (c) => c.metrics?.teachesSameClass || c.metrics?.sameClassHistory;
  // Class staff = teachers in this class's timetable + teachers ticked for the class in Staff Directory > Assign Class.
  const timetableStaff = eligible.filter((c) => isClassStaff(c) && c.metrics?.teachesSameClassInTimetable);
  const directoryStaff = eligible.filter((c) => isClassStaff(c) && !c.metrics?.teachesSameClassInTimetable);
  const classStaff = [...timetableStaff, ...directoryStaff];
  const otherStaff = eligible.filter((c) => !isClassStaff(c));

  const renderEligibleButton = (c) => {
    const active = selectedTeacherId === c.teacherId;
    const visibleWarnings = filterSubstituteWarnings(c.warnings);
    return (
      <button
        key={c.teacherId}
        type="button"
        onClick={() => {
          onSelectTeacher(row.id, c.teacherId, c.name);
          setOpen(false);
        }}
        className={`w-full text-left px-2.5 py-2 rounded-xl border transition-colors ${active
            ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-300 dark:border-primary-700'
            : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-900 dark:text-white truncate">{c.name}</span>
          {c.employeeId && (
            <span className="text-[10px] font-mono text-slate-400">{c.employeeId}</span>
          )}
        </div>
        <CandidateBadges metrics={c.metrics} />
        {visibleWarnings.length > 0 && (
          <p className="mt-1 text-[11px] font-semibold text-amber-600 dark:text-amber-300 flex items-center gap-1">
            <AlertTriangle size={11} className="shrink-0" />
            {visibleWarnings.map((w) => formatCandidateReason(w)).join(', ')}
          </p>
        )}
      </button>
    );
  };

  const chosenObj =
    eligible.find((c) => c.teacherId === selectedTeacherId) ||
    ineligible.find((c) => c.teacherId === selectedTeacherId) ||
    null;

  const chosenVisibleWarnings = filterSubstituteWarnings(chosenObj?.warnings);
  const displayLabel = chosenObj?.name || selectedTeacherName || placeholder;

  return (
    <div ref={containerRef} className="relative min-w-[230px]">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        aria-expanded={open}
        aria-label={`Select substitute for Period ${row.periodNumber}`}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left text-xs font-semibold transition-all disabled:opacity-50 ${selectedTeacherId
            ? 'bg-white dark:bg-slate-900 border-primary-300 dark:border-primary-700 text-slate-900 dark:text-white'
            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300'
          }`}
      >
        <span className="truncate flex items-center gap-1.5">
          <span className="truncate">{displayLabel}</span>
          {isSuggested && selectedTeacherId && (
            <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300 text-[10px] font-bold">
              <Star size={10} /> Suggested
            </span>
          )}
        </span>
        <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {/* Show soft operational warnings inline if selected teacher carries any */}
      {chosenVisibleWarnings.length > 0 && (
        <div className="mt-1 flex items-start gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
          <AlertTriangle size={12} className="shrink-0 mt-0.5" />
          <span>{chosenVisibleWarnings.map((w) => formatCandidateReason(w)).join(' · ')}</span>
        </div>
      )}

      {open && panelPos && (
        <div
          style={{ position: 'fixed', left: panelPos.left, width: panelPos.width, maxHeight: panelPos.maxHeight, top: panelPos.top, bottom: panelPos.bottom }}
          className="z-[70] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-y-auto p-2 space-y-2">
          {cacheEntry?.loading ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs font-semibold text-slate-500">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary-600 border-t-transparent" />
              Checking teacher availability...
            </div>
          ) : cacheEntry?.error ? (
            <div className="p-3 text-center space-y-2">
              <p className="text-xs font-semibold text-rose-600">{cacheEntry.error}</p>
              <button
                type="button"
                onClick={() => onOpenRequest(row.id, true)}
                className="px-3 py-1 rounded-lg bg-primary-600 text-white text-xs font-bold hover:bg-primary-700"
              >
                Retry
              </button>
            </div>
          ) : (
            <>
              {eligible.length === 0 ? (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs font-semibold flex items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" />
                  No teacher available for this period.
                </div>
              ) : (
                <div className="space-y-2">
                  {classStaff.length > 0 && (
                    <div>
                      <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 flex justify-between">
                        <span>This Class&rsquo;s Staff ({classStaff.length})</span>
                        {maxPeriods ? <span>Max/day: {maxPeriods}</span> : null}
                      </div>
                      <div className="space-y-1">
                        {timetableStaff.length > 0 && directoryStaff.length > 0 && (
                          <p className="px-2 pt-1 text-[10px] font-semibold text-slate-400">In this class&rsquo;s timetable</p>
                        )}
                        {timetableStaff.map(renderEligibleButton)}
                        {directoryStaff.length > 0 && (
                          <p className="px-2 pt-1 text-[10px] font-semibold text-slate-400">Assigned to this class (Staff Directory)</p>
                        )}
                        {directoryStaff.map(renderEligibleButton)}
                      </div>
                    </div>
                  )}

                  {otherStaff.length > 0 && (
                    <div className={classStaff.length > 0 ? 'pt-1 border-t border-slate-100 dark:border-slate-800' : ''}>
                      <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex justify-between">
                        <span>{classStaff.length > 0 ? `Other Available Staff (${otherStaff.length})` : `Eligible Teachers (${otherStaff.length})`}</span>
                        {classStaff.length === 0 && maxPeriods ? <span>Max/day: {maxPeriods}</span> : null}
                      </div>
                      <div className="space-y-1">
                        {otherStaff.map(renderEligibleButton)}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {ineligible.length > 0 && (
                <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                  <div className="px-2 py-1 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Busy / Unavailable ({ineligible.length})
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowBusy((prev) => !prev);
                      }}
                      className="text-[10px] font-bold text-primary-600 dark:text-primary-400 hover:underline"
                    >
                      {showBusy ? 'Hide busy' : 'Show busy'}
                    </button>
                  </div>
                  {showBusy && (
                    <div className="space-y-1">
                      {ineligible.map((c) => (
                        <div
                          key={c.teacherId}
                          aria-disabled="true"
                          className="px-2.5 py-1.5 rounded-xl bg-slate-100/80 dark:bg-slate-800/40 opacity-50 grayscale cursor-not-allowed select-none"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">{c.name}</span>
                            {c.employeeId && (
                              <span className="text-[10px] font-mono text-slate-400">{c.employeeId}</span>
                            )}
                          </div>
                          {c.hardBlocks?.length > 0 && (
                            <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-0.5">
                              {c.hardBlocks.map((hb) => formatCandidateReason(hb)).join(' · ')}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function SubstitutionTimetable() {
  const { userProfile } = useAuth();
  const { selected: selectedYear } = useAcademicYear();
  const isClosedYear = selectedYear?.status === 'CLOSED';
  const isUpcomingYear = selectedYear?.status === 'UPCOMING';
  const isCurrentYear = !selectedYear || Boolean(selectedYear.isCurrent);
  const yearWindow = useMemo(() => getAcademicYearDateWindow(selectedYear), [selectedYear]);
  const { canEdit, canCreate } = usePermissions();
  const isAdmin =
    userProfile?.role?.toLowerCase() === 'admin' ||
    userProfile?.role?.toLowerCase() === 'superadmin';
  const hasWritePermission = !isClosedYear && !isUpcomingYear && (isAdmin || canEdit('timetables') || canCreate('timetables'));

  const activeYearIdRef = useRef(selectedYear?.id || null);
  useEffect(() => {
    activeYearIdRef.current = selectedYear?.id || null;
  }, [selectedYear?.id]);

  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab') || 'leaves';
  const urlLeaveId = searchParams.get('leaveId') || '';
  const activeTab = ['leaves', 'assign', 'daily', 'history'].includes(urlTab) ? urlTab : 'leaves';

  const setTabAndLeave = useCallback(
    (nextTab, nextLeaveId = urlLeaveId) => {
      const next = new URLSearchParams();
      next.set('tab', nextTab);
      if (nextLeaveId && nextTab === 'assign') {
        next.set('leaveId', nextLeaveId);
      }
      setSearchParams(next);
    },
    [setSearchParams, urlLeaveId]
  );

  // --- Summary Cards ---
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const summarySeq = useRef(0);

  const loadSummary = useCallback(async () => {
    const seq = ++summarySeq.current;
    const reqYearId = selectedYear?.id || null;
    setSummaryLoading(true);
    try {
      const res = await getSubstitutionSummary();
      if (seq !== summarySeq.current || activeYearIdRef.current !== reqYearId) return;
      setSummary(res?.data || null);
    } catch {
      if (seq === summarySeq.current && activeYearIdRef.current === reqYearId) setSummary(null);
    } finally {
      if (seq === summarySeq.current && activeYearIdRef.current === reqYearId) setSummaryLoading(false);
    }
  }, [selectedYear?.id]);

  // --- Tab 1: Approved Leaves ---
  const [absences, setAbsences] = useState([]);
  const [absencesPagination, setAbsencesPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [absencesLoading, setAbsencesLoading] = useState(true);
  const [absencesError, setAbsencesError] = useState(null);
  const [absenceSearch, setAbsenceSearch] = useState('');
  const [absenceStatus, setAbsenceStatus] = useState('ALL');
  const [absencePage, setAbsencePage] = useState(1);
  const absenceSeq = useRef(0);

  const loadAbsences = useCallback(async () => {
    const seq = ++absenceSeq.current;
    const reqYearId = selectedYear?.id || null;
    setAbsencesLoading(true);
    setAbsencesError(null);
    try {
      const res = await listAbsences({
        page: absencePage,
        limit: 15,
        status: absenceStatus !== 'ALL' ? absenceStatus : undefined,
        search: absenceSearch.trim() || undefined,
        ...(isCurrentYear ? { dateFrom: getLocalTodayIso() } : {})
      });
      if (seq !== absenceSeq.current || activeYearIdRef.current !== reqYearId) return;
      setAbsences(Array.isArray(res?.data) ? res.data : []);
      setAbsencesPagination(res?.pagination || { page: 1, totalPages: 1, total: 0 });
    } catch (err) {
      if (seq !== absenceSeq.current || activeYearIdRef.current !== reqYearId) return;
      setAbsencesError(err.message || 'Failed to load approved teacher absences');
      setAbsences([]);
    } finally {
      if (seq === absenceSeq.current && activeYearIdRef.current === reqYearId) setAbsencesLoading(false);
    }
  }, [absencePage, absenceStatus, absenceSearch, isCurrentYear, selectedYear?.id]);

  // --- Tab 2: Assign Substitutes ---
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [skippedOpen, setSkippedOpen] = useState(false);
  const [openDateAccordions, setOpenDateAccordions] = useState({});
  const [draftSelections, setDraftSelections] = useState({}); // { [subId]: teacherId }
  const [draftTeacherNames, setDraftTeacherNames] = useState({}); // { [subId]: name }
  const [suggestedMap, setSuggestedMap] = useState({}); // { [subId]: teacherId }
  const [rowErrors, setRowErrors] = useState({}); // { [subId]: { code, message } }
  const [availableCache, setAvailableCache] = useState({}); // { [subId]: { loading, error, data } }
  const [changingPublishedRowId, setChangingPublishedRowId] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [selectedDate, setSelectedDate] = useState('');

  // Modals
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [publishResult, setPublishResult] = useState(null);
  const [publishError, setPublishError] = useState(null);
  const [cancelModal, setCancelModal] = useState({ open: false, row: null, reason: '' });

  const detailSeq = useRef(0);

  const loadAbsenceDetail = useCallback(async (targetLeaveId) => {
    if (!targetLeaveId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    const seq = ++detailSeq.current;
    const reqYearId = selectedYear?.id || null;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await getAbsenceDetail(targetLeaveId);
      if (seq !== detailSeq.current || activeYearIdRef.current !== reqYearId) return;
      const data = res?.data || null;
      setDetail(data);

      // Initialize draft state cleanly from server data and expand all days by default
      const nextDrafts = {};
      const nextNames = {};
      const nextOpen = {};
      (data?.days || []).forEach((d) => {
        nextOpen[d.date] = true;
        (d.periods || []).forEach((p) => {
          if (p.substituteTeacherId) {
            nextDrafts[p.id] = p.substituteTeacherId;
            if (p.substituteTeacherName) nextNames[p.id] = p.substituteTeacherName;
          }
        });
      });
      setSelectedDate((prev) => {
        const dates = data?.leaveDates || [];
        if (prev && dates.some((d) => d.date === prev)) return prev;
        return (dates.find((d) => d.assignable) || dates.find((d) => !d.isPast) || dates[0])?.date || '';
      });
      setDraftSelections(nextDrafts);
      setDraftTeacherNames(nextNames);
      setOpenDateAccordions(nextOpen);
      setSuggestedMap({});
      setRowErrors({});
      setAvailableCache({});
      setChangingPublishedRowId(null);
    } catch (err) {
      if (seq !== detailSeq.current || activeYearIdRef.current !== reqYearId) return;
      setDetailError(err.message || 'Failed to load substitution details');
      setDetail(null);
    } finally {
      if (seq === detailSeq.current && activeYearIdRef.current === reqYearId) setDetailLoading(false);
    }
  }, [selectedYear?.id]);

  useEffect(() => {
    setSelectedDate('');
  }, [urlLeaveId]);

  // Esc key closes modals
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (publishModalOpen && !actionBusy) setPublishModalOpen(false);
      if (cancelModal.open && !actionBusy) setCancelModal({ open: false, row: null, reason: '' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [publishModalOpen, cancelModal.open, actionBusy]);

  const flatRows = useMemo(() => {
    const rows = [];
    (detail?.days || []).forEach((d) => {
      if (selectedDate && d.date !== selectedDate) return;
      (d.periods || []).forEach((p) => {
        rows.push({ ...p, date: d.date });
      });
    });
    return rows;
  }, [detail, selectedDate]);

  const selectedDay = useMemo(
    () => (detail?.leaveDates || []).find((d) => d.date === selectedDate) || null,
    [detail, selectedDate]
  );

  const pendingAssignBatch = useMemo(
    () => buildAssignPayloadFromDraft(flatRows, draftSelections, suggestedMap),
    [flatRows, draftSelections, suggestedMap]
  );

  const handleFetchAvailableTeachers = useCallback(
    async (substitutionId, force = false) => {
      if (!force && (availableCache[substitutionId]?.data || availableCache[substitutionId]?.loading)) {
        return;
      }
      setAvailableCache((prev) => ({
        ...prev,
        [substitutionId]: { loading: true, error: null, data: prev[substitutionId]?.data || null }
      }));
      try {
        const res = await getAvailableTeachers({ substitutionId });
        setAvailableCache((prev) => ({
          ...prev,
          [substitutionId]: { loading: false, error: null, data: res?.data || null }
        }));
      } catch (err) {
        setAvailableCache((prev) => ({
          ...prev,
          [substitutionId]: {
            loading: false,
            error: err.message || 'Failed to load available teachers',
            data: null
          }
        }));
      }
    },
    [availableCache]
  );

  const handleGenerate = async () => {
    if (!urlLeaveId || actionBusy) return;
    setActionBusy(true);
    try {
      const res = await generateSubstitutions(urlLeaveId, selectedDate || undefined);
      const count = res?.data?.created ?? 0;
      toast.success(count > 0 ? `Generated ${count} affected period slot(s)` : 'Affected periods loaded');
      await Promise.all([loadAbsenceDetail(urlLeaveId), loadSummary()]);
    } catch (err) {
      toast.error(err.message || 'Failed to generate substitution slots');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAutoSuggest = async () => {
    if (!urlLeaveId || actionBusy) return;
    setActionBusy(true);
    setRowErrors({});
    try {
      const res = await suggestSubstitutions({
        leaveId: urlLeaveId,
        ...(selectedDate ? { dates: [selectedDate] } : {})
      });
      const suggestions = Array.isArray(res?.data?.suggestions) ? res.data.suggestions : [];
      const nextDrafts = { ...draftSelections };
      const nextNames = { ...draftTeacherNames };
      const nextSuggested = {};
      let prefilledCount = 0;

      for (const s of suggestions) {
        const targetRow = flatRows.find((r) => r.id === s.substitutionId);
        if (!targetRow || targetRow.status === 'PUBLISHED' || targetRow.status === 'CANCELLED') continue;
        if (s.recommendedTeacherId) {
          nextDrafts[s.substitutionId] = s.recommendedTeacherId;
          nextSuggested[s.substitutionId] = s.recommendedTeacherId;
          const topMatch = (s.topCandidates || []).find((c) => c.teacherId === s.recommendedTeacherId);
          if (topMatch?.name) nextNames[s.substitutionId] = topMatch.name;
          prefilledCount += 1;
        }
      }

      setDraftSelections(nextDrafts);
      setDraftTeacherNames(nextNames);
      setSuggestedMap(nextSuggested);
      toast.success(
        prefilledCount > 0
          ? `Suggested substitutes for ${prefilledCount} period(s) (review & Save Assignments)`
          : 'No eligible automatic suggestions found for open periods'
      );
    } catch (err) {
      toast.error(err.message || 'Failed to compute substitute suggestions');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveAssignments = async () => {
    if (actionBusy || pendingAssignBatch.length === 0) return;
    setActionBusy(true);
    setRowErrors({});
    try {
      const res = await assignSubstitutions({ assignments: pendingAssignBatch });
      toast.success(`Saved ${res?.data?.assignedCount || pendingAssignBatch.length} substitute assignment(s)`);
      notifyDataChanged('timetables');
      notifyDataChanged('substitution');
      notifyDataChanged('notifications');
      await Promise.all([loadAbsenceDetail(urlLeaveId), loadSummary()]);
    } catch (err) {
      if (err.rowErrors && Object.keys(err.rowErrors).length > 0) {
        setRowErrors(err.rowErrors);
      } else if (pendingAssignBatch.length === 1) {
        setRowErrors({
          [pendingAssignBatch[0].substitutionId]: { code: err.code, message: err.message }
        });
      }
      toast.error(err.message || 'Could not save substitute assignments');
    } finally {
      setActionBusy(false);
    }
  };

  const handleClearAssignment = async (row) => {
    if (actionBusy) return;
    if (row.status === 'PENDING') {
      setDraftSelections((prev) => {
        const copy = { ...prev };
        delete copy[row.id];
        return copy;
      });
      setRowErrors((prev) => {
        const copy = { ...prev };
        delete copy[row.id];
        return copy;
      });
      return;
    }

    setActionBusy(true);
    setRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[row.id];
      return copy;
    });
    try {
      await updateSubstitution(row.id, { substituteTeacherId: null });
      toast.success(`Cleared substitute for Period ${row.periodNumber}`);
      await Promise.all([loadAbsenceDetail(urlLeaveId), loadSummary()]);
    } catch (err) {
      setRowErrors((prev) => ({ ...prev, [row.id]: { code: err.code, message: err.message } }));
      toast.error(err.message || 'Failed to clear substitute');
    } finally {
      setActionBusy(false);
    }
  };

  const handleChangePublished = async (rowId, newTeacherId) => {
    if (!newTeacherId || actionBusy) return;
    setActionBusy(true);
    setRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[rowId];
      return copy;
    });
    try {
      await updateSubstitution(rowId, { substituteTeacherId: newTeacherId });
      toast.success('Published substitute updated and notification sent to affected teachers');
      setChangingPublishedRowId(null);
      notifyDataChanged('timetables');
      notifyDataChanged('substitution');
      notifyDataChanged('notifications');
      await Promise.all([loadAbsenceDetail(urlLeaveId), loadSummary()]);
    } catch (err) {
      setRowErrors((prev) => ({ ...prev, [rowId]: { code: err.code, message: err.message } }));
      toast.error(err.message || 'Failed to reassign published substitute');
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmCancelSubstitution = async () => {
    const target = cancelModal.row;
    if (!target || actionBusy) return;
    setActionBusy(true);
    try {
      await cancelSubstitution(target.id, { reason: cancelModal.reason.trim() || null });
      toast.success(
        target.status === 'PUBLISHED'
          ? 'Substitution cancelled and substitute teacher notified'
          : 'Substitution slot cancelled'
      );
      setCancelModal({ open: false, row: null, reason: '' });
      notifyDataChanged('timetables');
      notifyDataChanged('substitution');
      notifyDataChanged('notifications');
      await Promise.all([loadAbsenceDetail(urlLeaveId), loadSummary()]);
    } catch (err) {
      toast.error(err.message || 'Failed to cancel substitution');
    } finally {
      setActionBusy(false);
    }
  };

  const handleOpenPublishModal = () => {
    if (pendingAssignBatch.length > 0) {
      toast.error('Please click "Save Assignments" before publishing your unsaved draft changes.');
      return;
    }
    setPublishResult(null);
    setPublishError(null);
    setPublishModalOpen(true);
  };

  const handleConfirmPublish = async () => {
    if (!urlLeaveId || actionBusy) return;
    setActionBusy(true);
    setPublishError(null);
    try {
      const res = await publishSubstitutions({
        leaveId: urlLeaveId,
        substitutionIds: flatRows.filter((r) => r.status === 'ASSIGNED').map((r) => r.id)
      });
      const data = res?.data || {};
      setPublishResult(data);
      const pubCount = data.published?.length || 0;
      const notifiedCount = data.notified || 0;
      toast.success(`Published ${pubCount} slot(s). Notified ${notifiedCount} teacher(s).`);
      notifyDataChanged('timetables');
      notifyDataChanged('substitution');
      notifyDataChanged('notifications');
      await Promise.all([loadAbsenceDetail(urlLeaveId), loadSummary()]);
    } catch (err) {
      setPublishError(err.message || 'Publishing failed. Please resolve highlighted conflicts.');
      if (err.rowErrors && Object.keys(err.rowErrors).length > 0) {
        setRowErrors(err.rowErrors);
      }
      toast.error(err.message || 'Failed to publish substitutions');
    } finally {
      setActionBusy(false);
    }
  };

  // --- Tab 3: Daily Substitution ---
  const [dailyDateState, setDailyDateState] = useState(() => ({
    yearId: selectedYear?.id || null,
    date: getDefaultDailyDateForYear(selectedYear)
  }));
  const dailyDate = dailyDateState.date;
  const activeDailyDateRef = useRef(dailyDate);
  useEffect(() => {
    activeDailyDateRef.current = dailyDate;
  }, [dailyDate]);
  const [dailyStatus, setDailyStatus] = useState('ALL');
  const [dailySearch, setDailySearch] = useState('');
  const [debouncedDailySearch, setDebouncedDailySearch] = useState('');
  const [dailyData, setDailyData] = useState(null);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyError, setDailyError] = useState(null);
  const dailySeq = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedDailySearch(dailySearch);
    }, 250);
    return () => clearTimeout(timer);
  }, [dailySearch]);

  const filteredDailyItems = useMemo(() => {
    const items = dailyData?.items || [];
    const q = debouncedDailySearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (row) =>
        String(row.absentTeacherName || '').toLowerCase().includes(q) ||
        String(row.substituteTeacherName || '').toLowerCase().includes(q)
    );
  }, [dailyData, debouncedDailySearch]);

  const filteredDailyCounts = useMemo(() => {
    if (!dailyData) return null;
    if (!debouncedDailySearch.trim() && dailyData.counts) {
      return dailyData.counts;
    }
    return filteredDailyItems.reduce(
      (acc, row) => {
        const s = String(row.status || '').toUpperCase();
        acc.total += 1;
        if (s === 'PUBLISHED') acc.published += 1;
        else if (s === 'ASSIGNED') acc.assigned += 1;
        else if (s === 'PENDING') acc.pending += 1;
        return acc;
      },
      { total: 0, published: 0, assigned: 0, pending: 0 }
    );
  }, [dailyData, debouncedDailySearch, filteredDailyItems]);

  const dailyEmptyState = useMemo(
    () => getDailySubstitutionEmptyState({ selectedYear, dailyDate, dailyData }),
    [selectedYear, dailyDate, dailyData]
  );

  const loadDaily = useCallback(async () => {
    const reqYearId = selectedYear?.id || null;
    if (!dailyDate || dailyDateState.yearId !== reqYearId) return;
    const seq = ++dailySeq.current;
    const reqDate = dailyDate;
    setDailyLoading(true);
    setDailyError(null);
    try {
      const res = await getDailySubstitutions({
        date: reqDate,
        status: dailyStatus !== 'ALL' ? dailyStatus : undefined
      });
      if (
        !shouldApplyYearScopedResponse({
          reqSeq: seq,
          currentSeq: dailySeq.current,
          reqYearId,
          activeYearId: activeYearIdRef.current,
          reqDate,
          activeDate: activeDailyDateRef.current
        })
      ) {
        return;
      }
      setDailyData(res?.data || null);
    } catch (err) {
      if (
        !shouldApplyYearScopedResponse({
          reqSeq: seq,
          currentSeq: dailySeq.current,
          reqYearId,
          activeYearId: activeYearIdRef.current,
          reqDate,
          activeDate: activeDailyDateRef.current
        })
      ) {
        return;
      }
      setDailyError(err.message || 'Failed to load daily substitutions');
      setDailyData(null);
    } finally {
      if (
        shouldApplyYearScopedResponse({
          reqSeq: seq,
          currentSeq: dailySeq.current,
          reqYearId,
          activeYearId: activeYearIdRef.current,
          reqDate,
          activeDate: activeDailyDateRef.current
        })
      ) {
        setDailyLoading(false);
      }
    }
  }, [dailyDate, dailyDateState.yearId, dailyStatus, selectedYear?.id]);

  // --- Tab 4: History ---
  const [historyItems, setHistoryItems] = useState([]);
  const [historyPagination, setHistoryPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState(null);
  const [historyFilters, setHistoryFilters] = useState({
    dateFrom: '',
    dateTo: '',
    status: 'ALL',
    absentTeacherId: '',
    substituteTeacherId: '',
    page: 1
  });
  const [teacherOptions, setTeacherOptions] = useState([]);
  const historySeq = useRef(0);

  // Reset all tab states, filters, dates, caches, and invalidate in-flight requests when switching academic years
  useEffect(() => {
    const nextYearId = selectedYear?.id || null;
    summarySeq.current += 1;
    absenceSeq.current += 1;
    detailSeq.current += 1;
    dailySeq.current += 1;
    historySeq.current += 1;

    setSummary(null);
    setAbsences([]);
    setAbsencesPagination({ page: 1, totalPages: 1, total: 0 });
    setAbsencesError(null);
    setAbsenceSearch('');
    setAbsenceStatus('ALL');
    setAbsencePage(1);

    setDetail(null);
    setDetailError(null);
    setDraftSelections({});
    setDraftTeacherNames({});
    setSuggestedMap({});
    setRowErrors({});
    setAvailableCache({});
    setChangingPublishedRowId(null);
    setSelectedDate('');
    setPublishModalOpen(false);
    setPublishResult(null);
    setPublishError(null);
    setCancelModal({ open: false, row: null, reason: '' });

    setDailyData(null);
    setDailyError(null);
    setDailyStatus('ALL');
    setDailySearch('');
    setDebouncedDailySearch('');
    setDailyDateState({
      yearId: nextYearId,
      date: getDefaultDailyDateForYear(selectedYear)
    });

    setTeacherOptions([]);
    setHistoryItems([]);
    setHistoryPagination({ page: 1, totalPages: 1, total: 0 });
    setHistoryError(null);
    setHistoryFilters({ dateFrom: '', dateTo: '', status: 'ALL', absentTeacherId: '', substituteTeacherId: '', page: 1 });
  }, [selectedYear?.id, selectedYear?.isCurrent, selectedYear?.startDate, selectedYear?.endDate]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    if (activeTab === 'leaves') {
      loadAbsences();
    }
  }, [activeTab, loadAbsences]);

  useEffect(() => {
    if (activeTab === 'assign' && urlLeaveId) {
      loadAbsenceDetail(urlLeaveId);
    }
  }, [activeTab, urlLeaveId, selectedYear?.id, loadAbsenceDetail]);

  useEffect(() => {
    if (activeTab === 'daily') {
      loadDaily();
    }
  }, [activeTab, loadDaily]);

  useEffect(() => {
    if (activeTab !== 'history' || teacherOptions.length > 0) return;
    const reqYearId = selectedYear?.id || null;
    listStaff({ staffType: 'teaching', limit: 100 })
      .then((res) => {
        if (activeYearIdRef.current !== reqYearId) return;
        const list = Array.isArray(res?.data) ? res.data : [];
        setTeacherOptions(list);
      })
      .catch(() => { });
  }, [activeTab, teacherOptions.length, selectedYear?.id]);

  const loadHistory = useCallback(async () => {
    const seq = ++historySeq.current;
    const reqYearId = selectedYear?.id || null;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await getSubstitutionHistory({
        page: historyFilters.page,
        limit: 20,
        dateFrom: historyFilters.dateFrom || undefined,
        dateTo: historyFilters.dateTo || undefined,
        status: historyFilters.status !== 'ALL' ? historyFilters.status : undefined,
        absentTeacherId: historyFilters.absentTeacherId || undefined,
        substituteTeacherId: historyFilters.substituteTeacherId || undefined
      });
      if (seq !== historySeq.current || activeYearIdRef.current !== reqYearId) return;
      setHistoryItems(Array.isArray(res?.data) ? res.data : []);
      setHistoryPagination(res?.pagination || { page: 1, totalPages: 1, total: 0 });
    } catch (err) {
      if (seq !== historySeq.current || activeYearIdRef.current !== reqYearId) return;
      setHistoryError(err.message || 'Failed to load substitution history');
      setHistoryItems([]);
    } finally {
      if (seq === historySeq.current && activeYearIdRef.current === reqYearId) setHistoryLoading(false);
    }
  }, [historyFilters, selectedYear?.id]);

  useEffect(() => {
    if (activeTab === 'history') {
      loadHistory();
    }
  }, [activeTab, loadHistory]);

  const isAnyLoading = summaryLoading || absencesLoading || detailLoading || dailyLoading || historyLoading || actionBusy;

  const assignableCount = useMemo(
    () => flatRows.filter((r) => r.status === 'ASSIGNED').length,
    [flatRows]
  );

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto pb-24 space-y-6 min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
            <Calendar className="text-primary-600 shrink-0" size={28} />
            Substitution Timetable
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Assign and publish temporary substitute teachers for approved staff absences without modifying the regular weekly timetable.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            loadSummary();
            if (activeTab === 'leaves') loadAbsences();
            if (activeTab === 'assign' && urlLeaveId) loadAbsenceDetail(urlLeaveId);
            if (activeTab === 'daily') loadDaily();
            if (activeTab === 'history') loadHistory();
          }}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-sm font-bold hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <RefreshCw size={15} className={isAnyLoading ? 'animate-spin' : ''} /> {isAnyLoading ? 'Loading...' : 'Refresh'}
        </button>
      </div>

      {isAnyLoading && (
        <div className="h-1 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden" role="progressbar" aria-label="Loading">
          <div className="h-full w-1/3 rounded-full bg-primary-600 animate-[subload_1.1s_ease-in-out_infinite]" />
        </div>
      )}
      <style>{`@keyframes subload { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }`}</style>

      {selectedYear && !selectedYear.isCurrent && (
        <div
          className={`p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${
            isClosedYear
              ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200'
              : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex items-start gap-2.5 text-xs sm:text-sm">
            <AlertTriangle size={17} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                Viewing Academic Year {selectedYear.label} ({isClosedYear ? 'Closed · Read-Only' : 'Upcoming'})
              </p>
              <p className="text-xs opacity-90 mt-0.5">
                {isClosedYear
                  ? 'Historical substitution records are locked against changes.'
                  : 'Upcoming-year leaves are checked against that year’s published timetable for visibility only. Slot generation and substitute assignment unlock once the year becomes current.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-700 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
            <span>Approved Teacher Absences</span>
            <Users size={16} className="text-primary-600" />
          </div>
          <div className="mt-2 text-2xl sm:text-3xl font-black text-slate-900 dark:text-white">
            {summaryLoading ? <span className="inline-block h-8 w-12 rounded-lg bg-slate-200 dark:bg-slate-700 animate-pulse align-middle" aria-label="Loading" /> : (summary?.approvedTeacherAbsences ?? 0)}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-700 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
            <span>Pending Periods</span>
            <Clock size={16} className="text-amber-500" />
          </div>
          <div className="mt-2 text-2xl sm:text-3xl font-black text-amber-600 dark:text-amber-400">
            {summaryLoading ? <span className="inline-block h-8 w-12 rounded-lg bg-slate-200 dark:bg-slate-700 animate-pulse align-middle" aria-label="Loading" /> : (summary?.pending ?? 0)}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-700 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
            <span>Assigned (Draft Ready)</span>
            <ListChecks size={16} className="text-blue-600" />
          </div>
          <div className="mt-2 text-2xl sm:text-3xl font-black text-blue-600 dark:text-blue-400">
            {summaryLoading ? <span className="inline-block h-8 w-12 rounded-lg bg-slate-200 dark:bg-slate-700 animate-pulse align-middle" aria-label="Loading" /> : (summary?.assigned ?? 0)}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-slate-200 dark:border-slate-700 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
            <span>Published</span>
            <CheckCircle2 size={16} className="text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl sm:text-3xl font-black text-emerald-600 dark:text-emerald-400">
            {summaryLoading ? <span className="inline-block h-8 w-12 rounded-lg bg-slate-200 dark:bg-slate-700 animate-pulse align-middle" aria-label="Loading" /> : (summary?.published ?? 0)}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 overflow-x-auto border-b border-slate-200 dark:border-slate-700 pb-3 [scrollbar-width:thin]">
        {[
          { key: 'leaves', label: 'Approved Leaves', icon: Users },
          { key: 'assign', label: 'Assign Substitutes', icon: ClipboardList },
          { key: 'daily', label: 'Daily Substitution', icon: Calendar },
          { key: 'history', label: 'History', icon: History }
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setTabAndLeave(tab.key)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-all whitespace-nowrap shrink-0 ${active
                  ? 'bg-primary-600 text-white shadow-md shadow-primary-600/20'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
            >
              <Icon size={16} />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: APPROVED LEAVES */}
      {activeTab === 'leaves' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row gap-3 justify-between items-stretch sm:items-center bg-slate-50/50 dark:bg-slate-800/50">
            <div className="relative flex-1 max-w-md">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search teacher name or employee ID..."
                value={absenceSearch}
                onChange={(e) => {
                  setAbsenceSearch(e.target.value);
                  setAbsencePage(1);
                }}
                aria-label="Search approved teacher leaves"
                className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>

            <select
              value={absenceStatus}
              onChange={(e) => {
                setAbsenceStatus(e.target.value);
                setAbsencePage(1);
              }}
              aria-label="Filter by substitution status"
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
              <option value="ALL">All Substitution Statuses</option>
              <option value="NOT_GENERATED">Not Generated</option>
              <option value="PENDING">Pending</option>
              <option value="PARTIALLY_ASSIGNED">Partially Assigned</option>
              <option value="ASSIGNED">Assigned</option>
              <option value="PUBLISHED">Published</option>
            </select>
          </div>

          {absencesLoading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ))}
            </div>
          ) : absencesError ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-bold text-rose-600">{absencesError}</p>
              <button
                type="button"
                onClick={loadAbsences}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700"
              >
                <RotateCcw size={14} /> Retry
              </button>
            </div>
          ) : absences.length === 0 ? (
            <div className="p-12 text-center text-slate-400 dark:text-slate-500">
              <Users size={36} className="mx-auto mb-3 opacity-50" />
              <p className="font-bold text-slate-600 dark:text-slate-300">No approved teacher absences found</p>
              <p className="text-xs mt-1">
                {isUpcomingYear
                  ? getUpcomingYearSubstitutionMessage(selectedYear?.label)
                  : 'Approved teaching staff leave applications will appear here automatically.'}
              </p>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {absences.map((item) => {
                  const next = getNextAssignableDate(item.startDate, item.endDate, getLocalTodayIso());
                  return (
                    <li key={item.leaveId} className="p-4 sm:p-5 hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <div className="flex flex-col lg:flex-row lg:items-center gap-4 justify-between">
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900 dark:text-white">{item.teacherName}</span>
                            {item.employeeId && (
                              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                                {item.employeeId}
                              </span>
                            )}
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                              {item.leaveStatus}
                            </span>
                            <StatusBadge status={item.substitutionStatus} />
                          </div>
                          <p className="text-sm text-slate-600 dark:text-slate-300">
                            {item.leaveType} &middot; {formatIsoDateDisplay(item.startDate)}
                            {item.endDate !== item.startDate ? ` \u2192 ${formatIsoDateDisplay(item.endDate)}` : ''}
                            <span className="text-xs text-slate-400 ml-2">
                              {item.leaveDays ?? '\u2014'} day(s)
                              {typeof item.workingDays === 'number' ? ` (${item.workingDays} work)` : ''}
                            </span>
                          </p>
                          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                            {item.counts?.total > 0
                              ? `Periods generated \u00b7 Pending ${item.counts.pending} \u00b7 Assigned ${item.counts.assigned} \u00b7 Published ${item.counts.published}`
                              : 'No periods generated yet'}
                          </p>
                          {Array.isArray(item.yearBreakdown) && item.yearBreakdown.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {item.yearBreakdown.map((yb, yIdx) => (
                                <span
                                  key={`${yb.academicYearId || 'gap'}-${yIdx}`}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                                >
                                  {yb.label} ({yb.dateCount}d){yb.academicYearId && !yb.timetablePublished ? ' · Draft' : ''}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row sm:items-center gap-2 shrink-0">
                          <span
                            className={`text-xs font-semibold ${next.state === 'open'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-500 dark:text-slate-400'
                              }`}
                          >
                            {next.state === 'open'
                              ? `Ready to assign: ${formatIsoDateDisplay(next.date)}`
                              : next.state === 'upcoming'
                                ? `Opens ${formatIsoDateDisplay(next.opensOn)}`
                                : 'Leave period over'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setTabAndLeave('assign', item.leaveId)}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-primary-600 text-white text-xs font-bold hover:bg-primary-700 transition-colors whitespace-nowrap"
                          >
                            Manage Substitution
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {absencesPagination.totalPages > 1 && (
                <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <span>
                    Page {absencesPagination.page} of {absencesPagination.totalPages} ({absencesPagination.total} total)
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={absencePage <= 1}
                      onClick={() => setAbsencePage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={absencePage >= absencesPagination.totalPages}
                      onClick={() => setAbsencePage((p) => p + 1)}
                      className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: ASSIGN SUBSTITUTES */}
      {activeTab === 'assign' && (
        <div className="space-y-4">
          {!urlLeaveId ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-10 text-center space-y-3">
              <ClipboardList size={36} className="mx-auto text-slate-300" />
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">Select an Approved Leave</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {isUpcomingYear
                  ? getUpcomingYearSubstitutionMessage(selectedYear?.label)
                  : 'Choose a teacher absence from the Approved Leaves tab to generate and assign substitute periods.'}
              </p>
              <button
                type="button"
                onClick={() => setTabAndLeave('leaves', '')}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700"
              >
                Go to Approved Leaves
              </button>
            </div>
          ) : detailLoading ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-6 space-y-4">
              <div className="h-10 w-1/2 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
              <div className="h-32 rounded-2xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
            </div>
          ) : detailError ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-10 text-center space-y-3">
              <p className="text-sm font-bold text-rose-600">{detailError}</p>
              <div className="flex justify-center gap-2">
                <button
                  type="button"
                  onClick={() => loadAbsenceDetail(urlLeaveId)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700"
                >
                  <RotateCcw size={14} /> Retry
                </button>
                <button
                  type="button"
                  onClick={() => setTabAndLeave('leaves', '')}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold"
                >
                  Back to Leaves
                </button>
              </div>
            </div>
          ) : detail ? (
            <>
              {/* Leave Header Bar */}
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                      {detail.teacher?.teacherName}
                    </h2>
                    {detail.teacher?.employeeId && (
                      <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {detail.teacher.employeeId}
                      </span>
                    )}
                    <StatusBadge status={detail.substitutionStatus} />
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    {detail.leave?.leaveType} · {formatIsoDateDisplay(detail.leave?.startDate)} to{' '}
                    {formatIsoDateDisplay(detail.leave?.endDate)} ({detail.leave?.workingDays ?? 0} working day(s))
                  </p>
                </div>

                {hasWritePermission && (
                  <div className="flex flex-wrap items-center gap-2">
                    {!selectedDay?.generated ? (
                      <button
                        type="button"
                        disabled={actionBusy || !selectedDay?.assignable}
                        onClick={handleGenerate}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700 disabled:opacity-50"
                      >
                        <CalendarPlus size={15} />
                        Generate Periods{selectedDate ? ` for ${formatIsoDateDisplay(selectedDate)}` : ''}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={actionBusy || flatRows.every((r) => r.status === 'PUBLISHED' || r.status === 'CANCELLED')}
                          onClick={handleAutoSuggest}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-950/40 text-violet-800 dark:text-violet-200 text-sm font-bold hover:bg-violet-100 disabled:opacity-50"
                        >
                          <UserCheck size={15} />
                          Suggest Substitutes
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy || pendingAssignBatch.length === 0}
                          onClick={handleSaveAssignments}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:opacity-50"
                        >
                          <Save size={15} />
                          Save Assignments ({pendingAssignBatch.length})
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy || assignableCount === 0}
                          onClick={handleOpenPublishModal}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <Send size={15} />
                          Review &amp; Publish ({assignableCount})
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Day-by-day selector: one leave date at a time */}
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-4 sm:p-5 space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Calendar size={15} className="text-primary-600" /> Choose the leave date to assign
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Substitutes are assigned one day at a time &mdash; on the leave day itself or the day before.
                  </p>
                </div>
                {(detail.leaveDates || []).length === 0 ? (
                  <p className="text-xs font-semibold text-slate-500">No working periods fall within this leave.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {detail.leaveDates.map((d) => {
                      const active = d.date === selectedDate;
                      const hint = d.isPast
                        ? 'Past'
                        : d.date === detail.today
                          ? 'Today'
                          : d.assignable
                            ? 'Tomorrow'
                            : `Opens ${formatIsoDateDisplay(d.opensOn)}`;
                      return (
                        <button
                          key={d.date}
                          type="button"
                          onClick={() => setSelectedDate(d.date)}
                          className={`text-left px-3.5 py-2 rounded-2xl border transition-all min-w-[140px] ${active
                              ? 'border-primary-500 bg-primary-50 dark:bg-primary-950/40 ring-2 ring-primary-500/30'
                              : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                            } ${d.assignable ? '' : 'opacity-70'}`}
                        >
                          <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2">
                            <span>{formatIsoDateDisplay(d.date)}</span>
                            {d.academicYearLabel && (
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {d.academicYearLabel}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-semibold">
                            <span className={d.assignable ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}>{hint}</span>
                            <span className="text-slate-300">•</span>
                            <span className="text-slate-500 dark:text-slate-400">{d.generated ? getSubstitutionStatusMeta(d.status)?.label || d.status : `${d.periodCount} period(s)`}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
                {selectedDay && !selectedDay.assignable && (
                  <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-800 dark:text-amber-200">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    {selectedDay.nonAssignableReason
                      ? `${selectedDay.nonAssignableReason}${selectedDay.opensOn ? ` (opens ${formatIsoDateDisplay(selectedDay.opensOn)})` : ''}`
                      : selectedDay.isPast
                        ? 'This date has passed, so it can no longer be changed.'
                        : `This date opens for assignment on ${formatIsoDateDisplay(selectedDay.opensOn)} (the day before).`}
                  </div>
                )}
              </div>

              {/* Skipped Dates Collapsible Box */}
              {Array.isArray(detail.skippedDates) && detail.skippedDates.length > 0 && (
                <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setSkippedOpen((prev) => !prev)}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-bold text-amber-900 dark:text-amber-200"
                  >
                    <span className="flex items-center gap-2">
                      <AlertTriangle size={15} />
                      {detail.skippedDates.length} date(s) skipped (Sundays / Holidays / Free days)
                    </span>
                    {skippedOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  {skippedOpen && (
                    <div className="px-4 pb-3 flex flex-wrap gap-2">
                      {detail.skippedDates.map((sd) => (
                        <span
                          key={`${sd.date}-${sd.reason}`}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-800 dark:text-amber-200"
                        >
                          {formatIsoDateDisplay(sd.date)} — {SKIP_REASON_LABELS[sd.reason] || sd.reason}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Empty / Not generated prompt */}
              {!selectedDay ? null : !selectedDay.generated ? (
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-10 text-center space-y-3">
                  <CalendarPlus size={36} className="mx-auto text-primary-500" />
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                    Periods for {formatIsoDateDisplay(selectedDay.date)} not generated yet
                  </h3>
                  <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    {selectedDay.assignable
                      ? 'Generate this day\u2019s affected periods to start choosing substitutes.'
                      : 'This date is not open for assignment yet.'}
                  </p>
                  {hasWritePermission && selectedDay.assignable && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={handleGenerate}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700 disabled:opacity-50"
                    >
                      <CalendarPlus size={16} /> Generate Periods for {formatIsoDateDisplay(selectedDay.date)}
                    </button>
                  )}
                </div>
              ) : (detail.days || []).length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-10 text-center text-slate-500">
                  No active timetable periods fall within the working days of this leave.
                </div>
              ) : (
                <div className="space-y-4">
                  {detail.days.filter((dg) => !selectedDate || dg.date === selectedDate).map((dayGroup) => {
                    const isOpen = openDateAccordions[dayGroup.date] !== false;
                    return (
                      <div
                        key={dayGroup.date}
                        className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-visible"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setOpenDateAccordions((prev) => ({
                              ...prev,
                              [dayGroup.date]: !isOpen
                            }))
                          }
                          className="w-full px-5 py-3.5 bg-slate-50/70 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 rounded-t-3xl flex items-center justify-between text-left"
                        >
                          <div className="flex items-center gap-2.5">
                            <Calendar size={16} className="text-primary-600" />
                            <span className="font-bold text-slate-900 dark:text-white">
                              {formatIsoDateDisplay(dayGroup.date)}
                            </span>
                            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                              ({dayGroup.periods.length} period{dayGroup.periods.length === 1 ? '' : 's'})
                            </span>
                          </div>
                          {isOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                        </button>

                        {isOpen && (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse min-w-[820px]">
                              <thead>
                                <tr className="border-b border-slate-100 dark:border-slate-800 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                  <th className="px-4 py-2.5">Period</th>
                                  <th className="px-4 py-2.5">Time</th>
                                  <th className="px-4 py-2.5">Class - Section</th>
                                  <th className="px-4 py-2.5">Subject</th>
                                  <th className="px-4 py-2.5">Status</th>
                                  <th className="px-4 py-2.5">Substitute Teacher</th>
                                  <th className="px-4 py-2.5 text-right">Actions</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                                {dayGroup.periods.map((row) => {
                                  const rowErr = rowErrors[row.id];
                                  const isPublished = row.status === 'PUBLISHED';
                                  const isCancelled = row.status === 'CANCELLED';
                                  const isChangingPublished = changingPublishedRowId === row.id;
                                  const selectedTeacherId = draftSelections[row.id] || '';
                                  const selectedTeacherName =
                                    draftTeacherNames[row.id] || row.substituteTeacherName || '';
                                  const isSuggested =
                                    Boolean(selectedTeacherId) && suggestedMap[row.id] === selectedTeacherId;

                                  return (
                                    <tr key={row.id} className="align-top">
                                      <td className="px-4 py-3 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                                        Period {row.periodNumber}
                                      </td>
                                      <td className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                        {formatTime12hr(row.startTime)} – {formatTime12hr(row.endTime)}
                                      </td>
                                      <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                        {[row.className, row.sectionName].filter(Boolean).join(' - ') || '—'}
                                      </td>
                                      <td className="px-4 py-3 text-slate-700 dark:text-slate-300">
                                        {row.subjectName || '—'}
                                      </td>
                                      <td className="px-4 py-3">
                                        <StatusBadge status={row.status} />
                                        {row.warnings?.length > 0 && (
                                          <div className="mt-1.5 flex items-start gap-1 text-[11px] font-bold text-rose-600 dark:text-rose-400 max-w-[200px]">
                                            <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                                            <span>{row.warnings.map((w) => w.message).join(' · ')}</span>
                                          </div>
                                        )}
                                      </td>
                                      <td className="px-4 py-3">
                                        {isCancelled ? (
                                          <span className="text-xs italic text-slate-400">Cancelled</span>
                                        ) : isPublished && !isChangingPublished ? (
                                          <div className="space-y-1">
                                            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-800 dark:text-emerald-200">
                                              {row.substituteTeacherName || 'Assigned'}
                                            </div>
                                          </div>
                                        ) : (
                                          <SubstituteSelector
                                            row={row}
                                            selectedTeacherId={isChangingPublished ? '' : selectedTeacherId}
                                            selectedTeacherName={isChangingPublished ? '' : selectedTeacherName}
                                            isSuggested={!isChangingPublished && isSuggested}
                                            disabled={!hasWritePermission || actionBusy || !selectedDay?.assignable}
                                            cacheEntry={availableCache[row.id]}
                                            onOpenRequest={handleFetchAvailableTeachers}
                                            onSelectTeacher={(rId, tId, tName) => {
                                              if (isChangingPublished) {
                                                handleChangePublished(rId, tId);
                                              } else {
                                                setDraftSelections((prev) => ({ ...prev, [rId]: tId }));
                                                setDraftTeacherNames((prev) => ({ ...prev, [rId]: tName }));
                                                setRowErrors((prev) => {
                                                  const copy = { ...prev };
                                                  delete copy[rId];
                                                  return copy;
                                                });
                                              }
                                            }}
                                            placeholder={
                                              isChangingPublished
                                                ? 'Pick replacement teacher...'
                                                : 'Select substitute teacher...'
                                            }
                                          />
                                        )}

                                        {rowErr && (
                                          <div className="mt-1.5 flex items-start gap-1 text-xs font-semibold text-rose-600 dark:text-rose-400 max-w-xs">
                                            <XCircle size={13} className="shrink-0 mt-0.5" />
                                            <span>{rowErr.message}</span>
                                          </div>
                                        )}
                                      </td>
                                      <td className="px-4 py-3 text-right whitespace-nowrap">
                                        {hasWritePermission && !isCancelled && (
                                          <div className="inline-flex items-center gap-1.5">
                                            {isPublished ? (
                                              <>
                                                <button
                                                  type="button"
                                                  disabled={actionBusy}
                                                  onClick={() => {
                                                    const nextId = isChangingPublished ? null : row.id;
                                                    setChangingPublishedRowId(nextId);
                                                    if (nextId) handleFetchAvailableTeachers(row.id);
                                                  }}
                                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                                                >
                                                  <Edit3 size={12} /> {isChangingPublished ? 'Keep Current' : 'Change'}
                                                </button>
                                                <button
                                                  type="button"
                                                  disabled={actionBusy}
                                                  onClick={() => setCancelModal({ open: true, row, reason: '' })}
                                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50"
                                                >
                                                  <Ban size={12} /> Cancel
                                                </button>
                                              </>
                                            ) : (
                                              <>
                                                {(row.status === 'ASSIGNED' || draftSelections[row.id]) && (
                                                  <button
                                                    type="button"
                                                    disabled={actionBusy}
                                                    onClick={() => handleClearAssignment(row)}
                                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                                                  >
                                                    <X size={12} /> Clear
                                                  </button>
                                                )}
                                                <button
                                                  type="button"
                                                  disabled={actionBusy}
                                                  onClick={() => setCancelModal({ open: true, row, reason: '' })}
                                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50"
                                                >
                                                  <Ban size={12} /> Cancel
                                                </button>
                                              </>
                                            )}
                                          </div>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* TAB 3: DAILY SUBSTITUTION */}
      {activeTab === 'daily' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex flex-wrap gap-3 items-center justify-between bg-slate-50/50 dark:bg-slate-800/50">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Date
                <input
                  type="date"
                  value={dailyDate}
                  min={yearWindow?.startDate || undefined}
                  max={yearWindow?.endDate || undefined}
                  onChange={(e) => {
                    setDailyDateState({ yearId: selectedYear?.id || null, date: e.target.value });
                    setDailySearch('');
                    setDebouncedDailySearch('');
                  }}
                  className="ml-2 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-900 dark:text-white"
                />
              </label>

              <select
                value={dailyStatus}
                onChange={(e) => setDailyStatus(e.target.value)}
                aria-label="Filter daily substitutions by status"
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-900 dark:text-white"
              >
                <option value="ALL">All Active Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="ASSIGNED">Assigned</option>
                <option value="PUBLISHED">Published</option>
              </select>

              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={dailySearch}
                  onChange={(e) => setDailySearch(e.target.value)}
                  placeholder="Search teacher name…"
                  aria-label="Search teacher name"
                  className="pl-8 pr-8 py-1.5 w-56 sm:w-64 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:ring-2 focus:ring-primary-500 focus:outline-none"
                />
                {dailySearch && (
                  <button
                    type="button"
                    onClick={() => {
                      setDailySearch('');
                      setDebouncedDailySearch('');
                    }}
                    aria-label="Clear teacher search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>

            {filteredDailyCounts && (
              <div className="text-xs font-bold text-slate-600 dark:text-slate-300">
                Total: {filteredDailyCounts.total} · Published: {filteredDailyCounts.published} · Assigned: {filteredDailyCounts.assigned} · Pending: {filteredDailyCounts.pending}
              </div>
            )}
          </div>

          {dailyLoading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ))}
            </div>
          ) : dailyError ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-bold text-rose-600">{dailyError}</p>
              <button
                type="button"
                onClick={loadDaily}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold"
              >
                <RotateCcw size={14} /> Retry
              </button>
            </div>
          ) : dailyEmptyState.isEmpty ? (
            <div className="p-12 text-center text-slate-400 dark:text-slate-500">
              <Calendar size={36} className="mx-auto mb-3 opacity-50" />
              <p className="font-bold text-slate-600 dark:text-slate-300">
                {dailyEmptyState.title}
              </p>
              <p className="text-xs mt-1">{dailyEmptyState.subtitle}</p>
            </div>
          ) : filteredDailyItems.length === 0 ? (
            <div className="p-12 text-center text-slate-400 dark:text-slate-500 space-y-2">
              <Search size={34} className="mx-auto mb-2 opacity-50" />
              <p className="font-bold text-slate-600 dark:text-slate-300">
                No substitutions match &lsquo;{debouncedDailySearch.trim()}&rsquo;
              </p>
              <button
                type="button"
                onClick={() => {
                  setDailySearch('');
                  setDebouncedDailySearch('');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[780px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                    <th className="px-4 py-3">Period</th>
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3">Class - Section</th>
                    <th className="px-4 py-3">Subject</th>
                    <th className="px-4 py-3">Absent Teacher</th>
                    <th className="px-4 py-3">Substitute</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Warnings</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {filteredDailyItems.map((row) => (
                    <tr key={row.id}>
                      <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">Period {row.periodNumber}</td>
                      <td className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {formatTime12hr(row.startTime)} – {formatTime12hr(row.endTime)}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {[row.className, row.sectionName].filter(Boolean).join(' - ') || '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{row.subjectName || '—'}</td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{row.absentTeacherName || '—'}</td>
                      <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">{row.substituteTeacherName || 'Unassigned'}</td>
                      <td className="px-4 py-3"><StatusBadge status={row.status} /></td>
                      <td className="px-4 py-3">
                        {row.warnings?.length > 0 ? (
                          <div className="flex items-start gap-1 text-xs font-bold text-rose-600 dark:text-rose-400">
                            <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                            <span>{row.warnings.map((w) => w.message).join(' · ')}</span>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: HISTORY */}
      {activeTab === 'history' && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-slate-50/50 dark:bg-slate-800/50">
            <label className="text-xs font-bold text-slate-500 dark:text-slate-400">
              From
              <input
                type="date"
                value={historyFilters.dateFrom}
                min={yearWindow?.startDate || undefined}
                max={yearWindow?.endDate || undefined}
                onChange={(e) => setHistoryFilters((prev) => ({ ...prev, dateFrom: e.target.value, page: 1 }))}
                className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-white"
              />
            </label>
            <label className="text-xs font-bold text-slate-500 dark:text-slate-400">
              To
              <input
                type="date"
                value={historyFilters.dateTo}
                min={yearWindow?.startDate || undefined}
                max={yearWindow?.endDate || undefined}
                onChange={(e) => setHistoryFilters((prev) => ({ ...prev, dateTo: e.target.value, page: 1 }))}
                className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-white"
              />
            </label>
            <label className="text-xs font-bold text-slate-500 dark:text-slate-400">
              Status
              <select
                value={historyFilters.status}
                onChange={(e) => setHistoryFilters((prev) => ({ ...prev, status: e.target.value, page: 1 }))}
                className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="ASSIGNED">Assigned</option>
                <option value="PUBLISHED">Published</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </label>
            <label className="text-xs font-bold text-slate-500 dark:text-slate-400">
              Absent Teacher
              <select
                value={historyFilters.absentTeacherId}
                onChange={(e) => setHistoryFilters((prev) => ({ ...prev, absentTeacherId: e.target.value, page: 1 }))}
                className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-white"
              >
                <option value="">All Teachers</option>
                {teacherOptions.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-bold text-slate-500 dark:text-slate-400">
              Substitute Teacher
              <select
                value={historyFilters.substituteTeacherId}
                onChange={(e) => setHistoryFilters((prev) => ({ ...prev, substituteTeacherId: e.target.value, page: 1 }))}
                className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium text-slate-900 dark:text-white"
              >
                <option value="">All Substitutes</option>
                {teacherOptions.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </label>
          </div>
          {(historyFilters.dateFrom || historyFilters.dateTo || historyFilters.status !== 'ALL' || historyFilters.absentTeacherId || historyFilters.substituteTeacherId || !historyLoading) && (
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 bg-white dark:bg-slate-900">
              <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                {historyLoading ? 'Loading history...' : `${historyPagination.total || historyItems.length || 0} stored record${(historyPagination.total || historyItems.length || 0) === 1 ? '' : 's'}`}
              </span>
              {(historyFilters.dateFrom || historyFilters.dateTo || historyFilters.status !== 'ALL' || historyFilters.absentTeacherId || historyFilters.substituteTeacherId) && (
                <button
                  type="button"
                  onClick={() => setHistoryFilters({ dateFrom: '', dateTo: '', status: 'ALL', absentTeacherId: '', substituteTeacherId: '', page: 1 })}
                  className="text-xs font-bold text-primary-600 hover:text-primary-700 dark:text-primary-400"
                >
                  Clear Filters
                </button>
              )}
            </div>
          )}

          {historyLoading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ))}
            </div>
          ) : historyError ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-bold text-rose-600">{historyError}</p>
              <button
                type="button"
                onClick={loadHistory}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold"
              >
                <RotateCcw size={14} /> Retry
              </button>
            </div>
          ) : historyItems.length === 0 ? (
            <div className="p-12 text-center text-slate-400 dark:text-slate-500">
              <History size={36} className="mx-auto mb-3 opacity-50" />
              <p className="font-bold text-slate-600 dark:text-slate-300">
                {isUpcomingYear
                  ? getUpcomingYearSubstitutionMessage(selectedYear?.label)
                  : 'No substitution history matches these filters'}
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[960px]">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Period</th>
                      <th className="px-4 py-3">Class - Section</th>
                      <th className="px-4 py-3">Subject</th>
                      <th className="px-4 py-3">Absent</th>
                      <th className="px-4 py-3">Substitute</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Assigned By</th>
                      <th className="px-4 py-3">Published By</th>
                      <th className="px-4 py-3">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                    {historyItems.map((row) => (
                      <tr key={row.id}>
                        <td className="px-4 py-3 whitespace-nowrap font-semibold text-slate-900 dark:text-white">
                          {formatIsoDateDisplay(row.date)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                          P{row.periodNumber} ({formatTime12hr(row.startTime)})
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {[row.className, row.sectionName].filter(Boolean).join(' - ') || '—'}
                        </td>
                        <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{row.subjectName || '—'}</td>
                        <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{row.absentTeacherName || '—'}</td>
                        <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">{row.substituteTeacherName || 'Unassigned'}</td>
                        <td className="px-4 py-3"><StatusBadge status={row.status} /></td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">{row.assignedByName || '—'}</td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">{row.publishedByName || '—'}</td>
                        <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 max-w-[200px] min-w-0">
                          {row.status === 'CANCELLED' && row.cancelReason ? (
                            <span className="text-rose-600 dark:text-rose-400 font-semibold whitespace-pre-wrap break-words [overflow-wrap:anywhere] block">{row.cancelReason}</span>
                          ) : row.warnings?.length > 0 ? (
                            <span className="text-amber-700 dark:text-amber-300 font-semibold whitespace-pre-wrap break-words [overflow-wrap:anywhere] block">
                              {row.warnings.map((w) => w.message).join(' · ')}
                            </span>
                          ) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {historyPagination.totalPages > 1 && (
                <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <span>
                    Page {historyPagination.page} of {historyPagination.totalPages} ({historyPagination.total} total)
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={historyFilters.page <= 1}
                      onClick={() => setHistoryFilters((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }))}
                      className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={historyFilters.page >= historyPagination.totalPages}
                      onClick={() => setHistoryFilters((prev) => ({ ...prev, page: prev.page + 1 }))}
                      className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* REVIEW & PUBLISH MODAL */}
      {publishModalOpen && detail && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="publish-modal-title"
        >
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-3xl w-full max-h-[88vh] flex flex-col border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <h3 id="publish-modal-title" className="text-lg font-bold text-slate-900 dark:text-white">
                  Review &amp; Publish Substitution Timetable
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Absent: {detail.teacher?.teacherName} · {formatIsoDateDisplay(detail.leave?.startDate)} to{' '}
                  {formatIsoDateDisplay(detail.leave?.endDate)}
                </p>
              </div>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setPublishModalOpen(false)}
                aria-label="Close publish review modal"
                className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              {publishError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-start gap-2">
                  <XCircle size={15} className="shrink-0 mt-0.5" />
                  <span>{publishError}</span>
                </div>
              )}

              {publishResult && (
                <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs space-y-1.5">
                  <p className="font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                    <CheckCircle2 size={15} /> Published {publishResult.published?.length || 0} slot(s). Notified{' '}
                    {publishResult.notified || 0} teacher(s).
                  </p>
                  {publishResult.skippedPending?.length > 0 && (
                    <p className="text-amber-800 dark:text-amber-300 font-semibold">
                      {publishResult.skippedPending.length} unassigned slot(s) remain Pending and were not published.
                    </p>
                  )}
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-2xl">
                <table className="w-full text-left text-xs border-collapse min-w-[600px]">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 text-slate-500 uppercase font-bold">
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Period</th>
                      <th className="px-3 py-2.5">Class - Section</th>
                      <th className="px-3 py-2.5">Subject</th>
                      <th className="px-3 py-2.5">Substitute</th>
                      <th className="px-3 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {flatRows.map((r) => (
                      <tr key={r.id}>
                        <td className="px-3 py-2 whitespace-nowrap font-semibold text-slate-900 dark:text-white">
                          {formatIsoDateDisplay(r.date)}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">P{r.periodNumber}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {[r.className, r.sectionName].filter(Boolean).join(' - ') || '—'}
                        </td>
                        <td className="px-3 py-2">{r.subjectName || '—'}</td>
                        <td className="px-3 py-2 font-semibold">
                          {r.substituteTeacherName ? (
                            r.substituteTeacherName
                          ) : (
                            <span className="text-amber-700 dark:text-amber-300">Unassigned (will not be published)</span>
                          )}
                        </td>
                        <td className="px-3 py-2"><StatusBadge status={r.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 flex justify-end gap-3">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setPublishModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200"
              >
                {publishResult ? 'Close' : 'Cancel'}
              </button>
              {!publishResult && (
                <button
                  type="button"
                  disabled={actionBusy || assignableCount === 0}
                  onClick={handleConfirmPublish}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Send size={15} />
                  {actionBusy ? 'Publishing...' : 'Publish Substitution Timetable'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CANCEL SUBSTITUTION MODAL */}
      {cancelModal.open && cancelModal.row && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-sub-title"
        >
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-md w-full border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="cancel-sub-title" className="text-lg font-bold text-slate-900 dark:text-white">
                  Cancel Substitution Period
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {formatIsoDateDisplay(cancelModal.row.date)} · Period {cancelModal.row.periodNumber} (
                  {[cancelModal.row.className, cancelModal.row.sectionName].filter(Boolean).join(' - ')})
                </p>
              </div>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setCancelModal({ open: false, row: null, reason: '' })}
                aria-label="Close cancel modal"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X size={18} />
              </button>
            </div>

            {cancelModal.row.status === 'PUBLISHED' && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-800 dark:text-amber-200">
                This period is already Published. Cancelling it will notify {cancelModal.row.substituteTeacherName || 'the assigned substitute'}.
              </div>
            )}

            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
              Reason (optional)
              <textarea
                rows={3}
                value={cancelModal.reason}
                onChange={(e) => setCancelModal((prev) => ({ ...prev, reason: e.target.value }))}
                placeholder="e.g. Class cancelled for assembly, teacher returned early..."
                className="mt-1.5 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setCancelModal({ open: false, row: null, reason: '' })}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200"
              >
                Keep Slot
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleConfirmCancelSubstitution}
                className="px-4 py-2 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700 disabled:opacity-50"
              >
                {actionBusy ? 'Cancelling...' : 'Confirm Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
