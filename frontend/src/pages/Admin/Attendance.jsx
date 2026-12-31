import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useAcademicYear } from '../../context/AcademicYearContext';
import {
  listAttendanceSessions,
  getAttendanceSession,
  createAttendanceSession,
  updateAttendanceSession,
  getAttendanceDashboardStats,
  listAbsenteeFlags,
  resolveAbsenteeFlag,
  getAttendanceSettings
} from '../../api/attendance';
import { listClasses } from '../../api/classes';
import { listStudents } from '../../api/students';
import {
  LuCalendar as CalendarIcon,
  LuCircleCheck as CheckCircle2,
  LuCircleX as XCircle,
  LuSave as Save,
  LuUsers as Users,
  LuCircleAlert as AlertCircle,
  LuLayoutDashboard as DashboardIcon,
  LuClipboardCheck as ClipboardIcon,
  LuChevronDown as ChevronDown,
  LuChevronUp as ChevronUp,
  LuTrendingUp as TrendIcon,
  LuFileSpreadsheet as ExcelIcon,
  LuRefreshCw as RefreshCw
} from 'react-icons/lu';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { sortClassesAscending, formatClassSection, flattenClassesWithSections } from '../../utils/classSorting';
import { notifyDataChanged } from '../../utils/liveData';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import AttendanceExportModal from './AttendanceExportModal';
import { getTodayDateString } from '../../utils/validationUtils';

export default function Attendance() {
  const { userProfile } = useAuth();
  const { selected: yearSel } = useAcademicYear();

  // Local calendar date. toISOString() is UTC, which is still "yesterday" in India until 05:30.
  const today = getTodayDateString();
  const [selectedDate, setSelectedDate] = useState(today);
  // Attendance can only be viewed or marked up to today
  const maxDate = yearSel?.endDate && yearSel.endDate < today ? yearSel.endDate : today;
  // True only when the selected academic year has not started yet
  const isFutureDate = selectedDate > today;
  const handleDateChange = (value) => {
    if (!value) return;
    if (value > today) {
      toast.error('Attendance cannot be opened or marked for a future date.');
      return;
    }
    setSelectedDate(value);
  };

  // Keep the chosen day inside the selected academic year (today when the year contains it)
  useEffect(() => {
    if (!yearSel?.startDate) return;
    setSelectedDate(today < yearSel.startDate ? yearSel.startDate : today > yearSel.endDate ? yearSel.endDate : today);
  }, [yearSel?.id, yearSel?.startDate, yearSel?.endDate, today]);
  const [selectedSession, setSelectedSession] = useState('FN');
  const [classes, setClasses] = useState([]);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [selectedSectionId, setSelectedSectionId] = useState(null);

  const [students, setStudents] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [attendanceRecords, setAttendanceRecords] = useState({});
  const [attendanceRemarks, setAttendanceRemarks] = useState({});
  const [existingSessionId, setExistingSessionId] = useState(null);
  const [hasExistingRecord, setHasExistingRecord] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState([]);
  const [daySessionStatus, setDaySessionStatus] = useState({ fn: false, an: false });

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);

  const [viewMode, setViewMode] = useState('daily');
  const [historicalSessions, setHistoricalSessions] = useState([]);
  const [reportStats, setReportStats] = useState({});

  // Cutoff state (Standard SOP default 09:30 AM until loaded from settings)
  const [cutoffTime, setCutoffTime] = useState('09:30');
  const [attendanceTimezone, setAttendanceTimezone] = useState('Asia/Kolkata');
  const [isPastCutoff, setIsPastCutoff] = useState(false);

  // Tabs, Dashboard & Analytics States
  const [activeTab, setActiveTab] = useState('dashboard'); // 'dashboard' | 'marking' | 'analytics'
  const [dashboardStats, setDashboardStats] = useState(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [breakdownSession, setBreakdownSession] = useState('all'); // 'all' | 'FN' | 'AN'
  const [expandedGrades, setExpandedGrades] = useState({});

  // Analytics states
  const [monthlySessionsList, setMonthlySessionsList] = useState([]);
  const [loadingMonthly, setLoadingMonthly] = useState(false);
  const [absenteeFlags, setAbsenteeFlags] = useState([]);
  const [loadingFlags, setLoadingFlags] = useState(false);
  const [filterClassId, setFilterClassId] = useState('all');

  // Role details
  const isCoordinator = userProfile?.role === 'coordinator' || userProfile?.role === 'Grade Coordinator';
  const assignedGrades = userProfile?.assignedGrades || []; // e.g. ['5', 'Grade 5']

  // Request race protection refs
  const mountedRef = useRef(true);
  const currentClassRef = useRef(selectedClassId);
  const currentSectionRef = useRef(selectedSectionId);
  const currentDateRef = useRef(selectedDate);
  const currentSessionRef = useRef(selectedSession);
  const currentTabRef = useRef(activeTab);
  const currentBreakdownSessionRef = useRef(breakdownSession);

  useEffect(() => {
    currentClassRef.current = selectedClassId;
    currentSectionRef.current = selectedSectionId;
    currentDateRef.current = selectedDate;
    currentSessionRef.current = selectedSession;
    currentTabRef.current = activeTab;
    currentBreakdownSessionRef.current = breakdownSession;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset student selection when class, section, date, or session changes
  useEffect(() => {
    setSelectedStudentIds([]);
  }, [selectedClassId, selectedSectionId, selectedDate, selectedSession]);

  // Fetch Attendance Settings (REST)
  const fetchAttendanceConfig = useCallback(async () => {
    try {
      const res = await getAttendanceSettings();
      const data = res?.data || res;
      if (data?.cutoffTime && mountedRef.current) {
        setCutoffTime(data.cutoffTime);
      }
      if (data?.timezone && mountedRef.current) {
        setAttendanceTimezone(data.timezone);
      }
    } catch (err) {
      console.warn('[Admin Attendance] Using default cutoff 09:30:', err?.message);
    }
  }, []);

  useEffect(() => {
    fetchAttendanceConfig();
  }, [fetchAttendanceConfig]);

  useLiveDataRefresh('attendance_settings', fetchAttendanceConfig);

  // Check Cutoff interval
  useEffect(() => {
    if (selectedDate !== today) {
      setIsPastCutoff(false);
      return;
    }
    const checkCutoff = () => {
      const now = new Date();
      let currentHour, currentMinute;
      try {
        const timeStr = now.toLocaleTimeString('en-GB', {
          timeZone: attendanceTimezone,
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        });
        const [h, m] = timeStr.split(':').map(Number);
        currentHour = h;
        currentMinute = m;
      } catch {
        currentHour = now.getHours();
        currentMinute = now.getMinutes();
      }
      const [cutoffH, cutoffM] = (cutoffTime || '09:30').split(':').map(Number);
      const nowMinutes = currentHour * 60 + currentMinute;
      const cutoffMinutes = cutoffH * 60 + cutoffM;
      setIsPastCutoff(nowMinutes > cutoffMinutes);
    };
    checkCutoff();
    const interval = setInterval(checkCutoff, 60000);
    return () => clearInterval(interval);
  }, [selectedDate, today, cutoffTime, attendanceTimezone]);

  // ============================================================
  // 1. LOAD ALL CLASSES (REST)
  // ============================================================
  const fetchClasses = useCallback(async () => {
    try {
      const res = await listClasses({ limit: 100 });
      if (!mountedRef.current) return;
      const rawClasses = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      const sortedClasses = sortClassesAscending(rawClasses);
      setClasses(sortedClasses);
      const flattened = flattenClassesWithSections(sortedClasses);
      if (flattened.length > 0 && !selectedClassId) {
        setSelectedClassId(flattened[0].classId);
        setSelectedSectionId(flattened[0].sectionId || null);
      }
    } catch (err) {
      if (mountedRef.current) {
        console.error('[Admin Attendance] Error fetching classes:', err);
        toast.error('Failed to load classes.');
      }
    }
  }, [selectedClassId]);

  useEffect(() => {
    fetchClasses();
  }, [fetchClasses]);

  // ============================================================
  // 2. LOAD STUDENT ROSTER FOR SELECTED CLASS (REST)
  // ============================================================
  const fetchRoster = useCallback(async (targetClassId, targetSectionId) => {
    if (!targetClassId) {
      setStudents([]);
      return;
    }

    try {
      const studentQuery = {
        classId: targetClassId,
        status: 'Active',
        limit: 100,
        sort: 'firstName',
        order: 'asc'
      };
      if (targetSectionId) {
        studentQuery.sectionId = targetSectionId;
      }
      const stuRes = await listStudents(studentQuery);

      if (!mountedRef.current || currentClassRef.current !== targetClassId || currentSectionRef.current !== (targetSectionId || null)) return;
      const rawStudents = Array.isArray(stuRes?.data) ? stuRes.data : (Array.isArray(stuRes) ? stuRes : []);
      const sortedStudents = [...rawStudents].sort((a, b) =>
        (a.firstName || '').localeCompare(b.firstName || '')
      );
      setStudents(sortedStudents);
    } catch (err) {
      if (mountedRef.current && currentClassRef.current === targetClassId) {
        console.error('[Admin Attendance] Error fetching student roster:', err);
        toast.error('Failed to load students.');
      }
    }
  }, []);

  useEffect(() => {
    if (selectedClassId) {
      fetchRoster(selectedClassId, selectedSectionId);
    }
  }, [selectedClassId, selectedSectionId, fetchRoster]);

  // ============================================================
  // 3. LOAD DAILY ATTENDANCE SESSION (REST)
  // ============================================================
  const fetchDailySession = useCallback(async (targetClassId, targetSectionId, targetDate, targetSession, silent = false) => {
    if (!targetClassId || !targetDate) {
      setAttendanceRecords({});
      setExistingSessionId(null);
      setHasExistingRecord(false);
      return;
    }

    if (!silent) setLoading(true);
    try {
      const sessionQuery = {
        classId: targetClassId,
        date: targetDate,
        limit: 20
      };
      if (targetSectionId) {
        sessionQuery.sectionId = targetSectionId;
      }
      const res = await listAttendanceSessions(sessionQuery);

      if (
        !mountedRef.current ||
        currentClassRef.current !== targetClassId ||
        currentSectionRef.current !== (targetSectionId || null) ||
        currentDateRef.current !== targetDate ||
        currentSessionRef.current !== targetSession
      ) {
        return;
      }

      const rawSessions = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      const sessions = rawSessions.filter(s => targetSectionId ? s.sectionId === targetSectionId : !s.sectionId);
      const fnSession = sessions.find(s => s.date === targetDate && (s.session === 'FN' || s.session === 'STANDARD'));
      const anSession = sessions.find(s => s.date === targetDate && s.session === 'AN');

      const fnMarked = !!fnSession && ((fnSession._count?.records || 0) > 0 || (Array.isArray(fnSession.records) && fnSession.records.length > 0));
      const anMarked = !!anSession && ((anSession._count?.records || 0) > 0 || (Array.isArray(anSession.records) && anSession.records.length > 0));
      setDaySessionStatus({ fn: fnMarked, an: anMarked });

      let matchedSession = targetSession === 'AN'
        ? anSession
        : (fnSession || sessions.find(s => s.date === targetDate && (s.session === targetSession || s.session === 'STANDARD' || !s.session)));

      // Fallback query without sectionId constraint if section was specified but session was recorded without it
      if (!matchedSession && targetSectionId) {
        try {
          const fallbackRes = await listAttendanceSessions({
            classId: targetClassId,
            date: targetDate,
            limit: 20
          });
          // Only accept class-wide sessions (no section) or this section's own session.
          // Sessions that belong to a DIFFERENT section of the same class (e.g. X-A while viewing X-B)
          // must never be loaded here, otherwise saving tries to update the other section's session.
          const fallbackSessions = (Array.isArray(fallbackRes?.data) ? fallbackRes.data : (Array.isArray(fallbackRes) ? fallbackRes : []))
            .filter(s => !s.sectionId || s.sectionId === targetSectionId);
          const fallbackFnSession = fallbackSessions.find(s => s.date === targetDate && (s.session === 'FN' || s.session === 'STANDARD'));
          const fallbackAnSession = fallbackSessions.find(s => s.date === targetDate && s.session === 'AN');
          const fallbackFnMarked = !!fallbackFnSession && ((fallbackFnSession._count?.records || 0) > 0 || (Array.isArray(fallbackFnSession.records) && fallbackFnSession.records.length > 0));
          const fallbackAnMarked = !!fallbackAnSession && ((fallbackAnSession._count?.records || 0) > 0 || (Array.isArray(fallbackAnSession.records) && fallbackAnSession.records.length > 0));
          if (fallbackFnMarked || fallbackAnMarked) {
            setDaySessionStatus({ fn: fallbackFnMarked, an: fallbackAnMarked });
          }
          matchedSession = targetSession === 'AN'
            ? fallbackAnSession
            : (fallbackFnSession || fallbackSessions.find(s => s.date === targetDate && (s.session === targetSession || s.session === 'STANDARD' || !s.session)));
        } catch { }
      }

      if (matchedSession) {
        let fullSession = matchedSession;
        if (!matchedSession.records || matchedSession.records.length === 0) {
          try {
            const detailRes = await getAttendanceSession(matchedSession.id);
            fullSession = detailRes?.data || detailRes?.session || detailRes || matchedSession;
          } catch {
            fullSession = matchedSession;
          }
        }

        if (
          !mountedRef.current ||
          currentClassRef.current !== targetClassId ||
          currentSectionRef.current !== (targetSectionId || null) ||
          currentDateRef.current !== targetDate ||
          currentSessionRef.current !== targetSession
        ) {
          return;
        }

        setExistingSessionId(fullSession.id);
        setHasExistingRecord(true);

        const newRecords = {};
        const newRemarks = {};
        const recordsList = Array.isArray(fullSession.records) ? fullSession.records : [];

        recordsList.forEach(r => {
          if (r.studentId) {
            newRecords[r.studentId] = r.status;
            if (r.remark) newRemarks[r.studentId] = r.remark;
          }
        });

        // Reflect marked students and synchronize checkboxes
        setAttendanceRecords(newRecords);
        setAttendanceRemarks(newRemarks);
        const markedIds = Object.keys(newRecords).filter((id) => !!newRecords[id]);
        setSelectedStudentIds(markedIds);
      } else {
        setExistingSessionId(null);
        setHasExistingRecord(false);

        // Do not wipe active in-memory entries on silent background refresh
        if (!silent) {
          setAttendanceRecords({});
          setAttendanceRemarks({});
          setSelectedStudentIds([]);
        }
      }
    } catch (err) {
      if (
        mountedRef.current &&
        currentClassRef.current === targetClassId &&
        currentSectionRef.current === (targetSectionId || null) &&
        currentDateRef.current === targetDate &&
        currentSessionRef.current === targetSession
      ) {
        console.error('[Admin Attendance] Error loading daily attendance:', err);
        toast.error('Failed to load attendance session.');
      }
    } finally {
      if (
        mountedRef.current &&
        currentClassRef.current === targetClassId &&
        currentSectionRef.current === (targetSectionId || null) &&
        currentDateRef.current === targetDate &&
        currentSessionRef.current === targetSession
      ) {
        if (!silent) setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'marking' && viewMode === 'daily' && selectedClassId && students.length > 0) {
      fetchDailySession(selectedClassId, selectedSectionId, selectedDate, selectedSession, false);
    }
  }, [activeTab, viewMode, selectedClassId, selectedSectionId, selectedDate, selectedSession, students, fetchDailySession]);

  // ============================================================
  // 4. LOAD DASHBOARD OVERVIEW METRICS (REST)
  // ============================================================
  const fetchDashboardStats = useCallback(async (targetDate, targetSession = breakdownSession) => {
    if (!targetDate) return;
    setLoadingStats(true);
    try {
      const query = { date: targetDate };
      if (targetSession && targetSession !== 'all') {
        query.session = targetSession;
      } else {
        query.session = 'all';
      }
      const res = await getAttendanceDashboardStats(query);
      if (!mountedRef.current || currentDateRef.current !== targetDate || currentBreakdownSessionRef.current !== targetSession) return;
      setDashboardStats(res?.data || res);
    } catch (err) {
      if (mountedRef.current && currentDateRef.current === targetDate && currentBreakdownSessionRef.current === targetSession) {
        console.error('[Admin Attendance] Error loading dashboard stats:', err);
        toast.error('Failed to load dashboard statistics.');
        setDashboardStats(null);
      }
    } finally {
      if (mountedRef.current && currentDateRef.current === targetDate && currentBreakdownSessionRef.current === targetSession) {
        setLoadingStats(false);
      }
    }
  }, [breakdownSession]);

  useEffect(() => {
    if (activeTab === 'dashboard') {
      fetchDashboardStats(selectedDate, breakdownSession);
    }
  }, [activeTab, selectedDate, breakdownSession, fetchDashboardStats]);

  // ============================================================
  // 5. LOAD ANALYTICS TAB DATA (REST ABSENTEE FLAGS & MONTHLY SESSIONS)
  // ============================================================
  const fetchAnalyticsData = useCallback(async (targetDate) => {
    if (!targetDate) return;
    const monthStr = targetDate.slice(0, 7); // YYYY-MM
    setLoadingFlags(true);
    setLoadingMonthly(true);

    try {
      // 1. Fetch Absentee Flags
      const flagsRes = await listAbsenteeFlags({ month: monthStr, limit: 100 });
      if (mountedRef.current && currentDateRef.current.slice(0, 7) === monthStr) {
        const rawFlags = Array.isArray(flagsRes?.data) ? flagsRes.data : (Array.isArray(flagsRes) ? flagsRes : []);
        const enrichedFlags = rawFlags.map(f => ({
          ...f,
          studentName: f.student ? `${f.student.firstName} ${f.student.lastName || ''}`.trim() : (f.studentName || 'Unknown Student'),
          rollNumber: f.student?.rollNumber || f.rollNumber || '-',
          classId: f.class?.name ? `${f.class.name}${f.class.section ? `-${f.class.section}` : ''}` : (f.classId || '-')
        }));
        enrichedFlags.sort((a, b) => (b.absentCount || 0) - (a.absentCount || 0));
        setAbsenteeFlags(enrichedFlags);
        setLoadingFlags(false);
      }

      // 2. Fetch all month sessions with complete pagination for SVG Trend & Grade Averages
      let allMonthSessions = [];
      let currentPage = 1;
      let totalPages = 1;
      const startDate = `${monthStr}-01`;
      const endDate = targetDate;

      do {
        const sessRes = await listAttendanceSessions({
          startDate,
          endDate,
          page: currentPage,
          limit: 100
        });

        if (!mountedRef.current) return;
        const pageSessions = Array.isArray(sessRes?.data) ? sessRes.data : (Array.isArray(sessRes) ? sessRes : []);
        allMonthSessions = allMonthSessions.concat(pageSessions);
        totalPages = sessRes?.pagination?.totalPages || 1;
        currentPage += 1;
      } while (currentPage <= totalPages && mountedRef.current);

      if (mountedRef.current && currentDateRef.current.slice(0, 7) === monthStr) {
        setMonthlySessionsList(allMonthSessions);
        setLoadingMonthly(false);
      }
    } catch (err) {
      if (mountedRef.current) {
        console.error('[Admin Attendance] Error fetching analytics data:', err);
        setLoadingFlags(false);
        setLoadingMonthly(false);
      }
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'analytics') {
      fetchAnalyticsData(selectedDate);
    }
  }, [activeTab, selectedDate, fetchAnalyticsData]);

  // ============================================================
  // 6. HISTORICAL SESSIONS & REPORTS (MULTI-PAGE PAGINATION)
  // ============================================================
  useEffect(() => {
    if (activeTab !== 'marking' || viewMode === 'daily' || !selectedClassId) return;

    let isMounted = true;
    setLoading(true);

    const now = yearSel && yearSel.endDate < today ? new Date(`${yearSel.endDate}T12:00:00`) : new Date();
    let startDate = '';
    const endDate = now.toISOString().split('T')[0];

    if (viewMode === 'weekly') {
      const sevenDaysAgo = new Date(now);
      sevenDaysAgo.setDate(now.getDate() - 7);
      startDate = sevenDaysAgo.toISOString().split('T')[0];
    } else if (viewMode === 'monthly') {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      startDate = startOfMonth.toISOString().split('T')[0];
    } else if (viewMode === 'term') {
      const month = now.getMonth();
      const termStart = month >= 3 && month <= 8
        ? new Date(now.getFullYear(), 3, 1)
        : new Date(now.getMonth() < 3 ? now.getFullYear() - 1 : now.getFullYear(), 8, 1);
      startDate = termStart.toISOString().split('T')[0];
    }

    const fetchAllHistoricalSessions = async () => {
      try {
        let allSessions = [];
        let currentPage = 1;
        let totalPages = 1;

        do {
          const histQuery = {
            classId: selectedClassId,
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            page: currentPage,
            limit: 100
          };
          if (selectedSectionId) {
            histQuery.sectionId = selectedSectionId;
          }
          const res = await listAttendanceSessions(histQuery);

          if (!isMounted) return;
          const pageData = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
          allSessions = allSessions.concat(pageData);
          totalPages = res?.pagination?.totalPages || 1;
          currentPage += 1;
        } while (currentPage <= totalPages && isMounted);

        if (!isMounted) return;

        // Fetch detailed sessions if records are not already expanded
        const fullSessions = await Promise.all(
          allSessions.map(async (s) => {
            if (s.records && s.records.length > 0) return s;
            try {
              const detail = await getAttendanceSession(s.id);
              return detail?.data || detail?.session || detail || s;
            } catch {
              return s;
            }
          })
        );

        if (!isMounted) return;
        setHistoricalSessions(fullSessions);
      } catch (err) {
        if (isMounted) {
          console.error('[Admin Attendance] Error fetching historical reports:', err);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    fetchAllHistoricalSessions();

    return () => {
      isMounted = false;
    };
  }, [activeTab, viewMode, selectedClassId, selectedSectionId, yearSel?.id, yearSel?.endDate]);

  // Aggregate historical stats
  useEffect(() => {
    if (activeTab !== 'marking' || viewMode === 'daily' || students.length === 0) return;

    const stats = {};
    students.forEach((student) => {
      stats[student.id] = { present: 0, absent: 0, late: 0, total: 0 };
    });

    historicalSessions.forEach((sessionItem) => {
      const records = sessionItem.records || [];
      records.forEach((r) => {
        if (r.studentId && stats[r.studentId]) {
          const status = r.status;
          if (status === 'Present') stats[r.studentId].present++;
          else if (status === 'Absent') stats[r.studentId].absent++;
          else if (status === 'Late') stats[r.studentId].late++;
          stats[r.studentId].total++;
        }
      });
    });

    setReportStats(stats);
  }, [activeTab, historicalSessions, viewMode, students]);

  // ============================================================
  // 7. SAVE / UPDATE ATTENDANCE ACTION (REST POST / PATCH)
  // ============================================================
  const handleStatusChange = (studentId, status) => {
    setAttendanceRecords((prev) => ({
      ...prev,
      [studentId]: status
    }));
    setSelectedStudentIds((prev) => (prev.includes(studentId) ? prev : [...prev, studentId]));
  };

  const handleToggleSelectStudent = (studentId) => {
    setSelectedStudentIds((prev) => {
      const isSelected = prev.includes(studentId);
      if (isSelected) {
        setAttendanceRecords((rec) => {
          const updated = { ...rec };
          delete updated[studentId];
          return updated;
        });
        return prev.filter((id) => id !== studentId);
      } else {
        setAttendanceRecords((rec) => ({
          ...rec,
          [studentId]: rec[studentId] || 'Present'
        }));
        return [...prev, studentId];
      }
    });
  };

  const handleToggleSelectAll = (filteredList) => {
    const list = filteredList || [];
    const isAll = list.length > 0 && list.every((s) => selectedStudentIds.includes(s.id));
    if (isAll) {
      const filteredIdSet = new Set(list.map((s) => s.id));
      setSelectedStudentIds((prev) => prev.filter((id) => !filteredIdSet.has(id)));
      setAttendanceRecords((rec) => {
        const updated = { ...rec };
        list.forEach((s) => {
          delete updated[s.id];
        });
        return updated;
      });
    } else {
      const newIds = list.map((s) => s.id);
      setSelectedStudentIds((prev) => Array.from(new Set([...prev, ...newIds])));
      setAttendanceRecords((rec) => {
        const updated = { ...rec };
        list.forEach((s) => {
          if (!updated[s.id]) updated[s.id] = 'Present';
        });
        return updated;
      });
    }
  };

  const handleBulkStatusChange = (status) => {
    if (selectedStudentIds.length === 0) return;
    setAttendanceRecords((prev) => {
      const updated = { ...prev };
      selectedStudentIds.forEach((id) => {
        updated[id] = status;
      });
      return updated;
    });
    toast.success(`Marked ${selectedStudentIds.length} student${selectedStudentIds.length > 1 ? 's' : ''} as ${status}`);
  };

  const handleClearSelection = () => {
    setAttendanceRecords((rec) => {
      const updated = { ...rec };
      selectedStudentIds.forEach((id) => {
        delete updated[id];
      });
      return updated;
    });
    setSelectedStudentIds([]);
  };

  const handleSave = async () => {
    if (!selectedClassId || students.length === 0) return;
    if (isFutureDate) {
      toast.error('Attendance cannot be marked for a future date.');
      return;
    }

    const markedStudents = students.filter((s) => !!attendanceRecords[s.id]);
    if (markedStudents.length === 0) {
      toast.error('Please mark attendance for at least one student before saving.');
      return;
    }

    setSaving(true);
    const selectedClass = classes.find(c => c.id === selectedClassId);

    const formattedRecords = markedStudents.map((student) => ({
      studentId: student.id,
      status: attendanceRecords[student.id],
      remark: attendanceRemarks[student.id] || undefined
    }));

    try {
      if (existingSessionId) {
        await updateAttendanceSession(existingSessionId, {
          records: formattedRecords
        });
      } else {
        const payload = {
          classId: selectedClassId,
          sectionId: selectedSectionId || selectedClass?.sectionId || undefined,
          date: selectedDate,
          session: selectedSession,
          records: formattedRecords
        };
        const res = await createAttendanceSession(payload);
        const newId = res?.data?.id || res?.id;
        if (newId) {
          setExistingSessionId(newId);
          setHasExistingRecord(true);
        }
      }

      if (selectedSession === 'AN') {
        setDaySessionStatus((prev) => ({ ...prev, an: true }));
      } else {
        setDaySessionStatus((prev) => ({ ...prev, fn: true }));
      }

      notifyDataChanged('attendance');
      toast.success('Attendance saved successfully!');
    } catch (error) {
      console.error('[Admin Attendance] Error saving attendance:', error);
      toast.error(error.message || 'Failed to save attendance.');
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleLiveRefresh = useCallback(() => {
    if (activeTab === 'dashboard') {
      fetchDashboardStats(selectedDate, breakdownSession);
    } else if (activeTab === 'marking' && selectedClassId && students.length > 0) {
      fetchDailySession(selectedClassId, selectedSectionId, selectedDate, selectedSession, true);
    } else if (activeTab === 'analytics') {
      fetchAnalyticsData(selectedDate);
    }
  }, [activeTab, selectedDate, breakdownSession, selectedClassId, selectedSectionId, students.length, selectedSession, fetchDashboardStats, fetchDailySession, fetchAnalyticsData]);

  // Canonical live-data synchronization for attendance
  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], 'attendance');

  const handleRefresh = () => {
    setRefreshing(true);
    if (activeTab === 'dashboard') {
      fetchDashboardStats(selectedDate, breakdownSession);
    } else if (activeTab === 'marking' && selectedClassId) {
      fetchDailySession(selectedClassId, selectedSectionId, selectedDate, selectedSession, false);
    } else if (activeTab === 'analytics') {
      fetchAnalyticsData(selectedDate);
    }
  };

  // ============================================================
  // 8. RESOLVE ABSENTEE FLAG / ALERT
  // ============================================================
  const handleDismissAlert = async (alertId) => {
    try {
      await resolveAbsenteeFlag(alertId, {
        isResolved: true,
        resolutionNotes: 'Dismissed by administrator'
      });
      toast.success('Alert dismissed.');
      fetchAnalyticsData(selectedDate);
    } catch (error) {
      console.error('[Admin Attendance] Error dismissing alert:', error);
      toast.error('Failed to dismiss alert.');
    }
  };

  // ============================================================
  // 9. EXCEL EXPORT FOR REPEATED ABSENTEES
  // ============================================================
  const handleExportExcel = () => {
    try {
      const dataToExport = absenteeFlags
        .filter(f => filterClassId === 'all' || f.classId === filterClassId)
        .map(f => ({
          'Roll No': f.rollNumber || '-',
          'Student Name': f.studentName,
          'Class': f.classId,
          'Month': f.monthStr || f.month || selectedDate.slice(0, 7),
          'Absence Count': f.absentCount,
          'Flagged At': f.createdAt ? new Date(f.createdAt).toLocaleDateString('en-GB') : '-'
        }));

      if (dataToExport.length === 0) {
        toast.error('No absentee records to export.');
        return;
      }

      const worksheet = XLSX.utils.json_to_sheet(dataToExport);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Repeated Absentees');
      XLSX.writeFile(workbook, `repeated_absentees_${selectedDate.slice(0, 7)}.xlsx`);
      toast.success('Excel exported successfully!');
    } catch (e) {
      console.error('[Admin Attendance] Failed to export Excel:', e);
      toast.error('Failed to export Excel.');
    }
  };

  // Compile Grade Averages for Analytics
  const getGradeMonthAverages = () => {
    const gradesMap = {};
    monthlySessionsList.forEach((sess) => {
      const grade = sess.class?.gradeLevel ? String(sess.class.gradeLevel) : (sess.class?.name || 'General');
      if (!gradesMap[grade]) {
        gradesMap[grade] = { presentCount: 0, totalCount: 0 };
      }
      const records = sess.records || [];
      records.forEach((r) => {
        gradesMap[grade].totalCount++;
        if (r.status === 'Present' || r.status === 'Late') {
          gradesMap[grade].presentCount++;
        }
      });
    });

    return Object.entries(gradesMap).map(([gradeId, accum]) => ({
      gradeId,
      average: accum.totalCount === 0
        ? null
        : Number(((accum.presentCount / accum.totalCount) * 100).toFixed(1))
    }));
  };

  const renderTrendSVG = () => {
    if (monthlySessionsList.length === 0) return null;
    const width = 600;
    const height = 150;
    const padding = 30;

    // Group sessions by date
    const dateMap = {};
    monthlySessionsList.forEach((sess) => {
      const d = sess.date;
      if (!dateMap[d]) {
        dateMap[d] = { present: 0, total: 0 };
      }
      const records = sess.records || [];
      records.forEach((r) => {
        dateMap[d].total++;
        if (r.status === 'Present' || r.status === 'Late') {
          dateMap[d].present++;
        }
      });
    });

    const sortedDates = Object.keys(dateMap)
      .filter((d) => dateMap[d].total > 0)
      .sort();

    if (sortedDates.length === 0) return null;

    const points = sortedDates.map((dStr, idx) => {
      const x = padding + (idx / (sortedDates.length - 1 || 1)) * (width - 2 * padding);
      const dayData = dateMap[dStr];
      const percentage = Number(((dayData.present / dayData.total) * 100).toFixed(1));
      const y = height - padding - (percentage / 100) * (height - 2 * padding);
      return { x, y, date: dStr, percentage };
    });

    const pathData = points.reduce((acc, p, idx) => {
      return idx === 0 ? `M ${p.x} ${p.y}` : `${acc} L ${p.x} ${p.y}`;
    }, '');

    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-48 bg-slate-50/50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-800 p-2">
        {[0, 25, 50, 75, 100].map((val) => {
          const y = height - padding - (val / 100) * (height - 2 * padding);
          return (
            <g key={val}>
              <line x1={padding} y1={y} x2={width - padding} y2={y} stroke="#f1f5f9" strokeWidth="1" />
              <text x={padding - 5} y={y + 4} textAnchor="end" className="text-[8px] fill-slate-400 font-bold font-mono">{val}%</text>
            </g>
          );
        })}
        {pathData && <path d={pathData} fill="none" stroke="rgb(79, 70, 229)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />}
        {points.map((p, idx) => (
          <g key={idx} className="group cursor-pointer">
            <circle cx={p.x} cy={p.y} r="4" className="fill-indigo-600 stroke-white stroke-2 hover:r-6 transition-all" />
            <title>{p.date}: {p.percentage}%</title>
          </g>
        ))}
      </svg>
    );
  };

  const toggleGrade = (gradeId) => {
    setExpandedGrades((prev) => ({ ...prev, [gradeId]: !prev[gradeId] }));
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'Present': return 'bg-green-100 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-800';
      case 'Absent': return 'bg-red-100 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800';
      case 'Late': return 'bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
      default: return 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-400 border-slate-200 dark:border-slate-700';
    }
  };

  // Filter scoped statistics for Grade Coordinators
  const getScopedStats = () => {
    if (!dashboardStats) return null;
    if (!isCoordinator || assignedGrades.length === 0) return dashboardStats;

    const inScope = (gradeLevel = '') => {
      const gl = String(gradeLevel).toLowerCase();
      return assignedGrades.some(g => g.toLowerCase() === gl || gl.includes(g.toLowerCase()));
    };

    const filteredByGrade = {};
    Object.entries(dashboardStats.byGrade || {}).forEach(([gradeId, data]) => {
      if (inScope(gradeId)) filteredByGrade[gradeId] = data;
    });

    const filteredByClass = {};
    Object.entries(dashboardStats.byClass || {}).forEach(([classId, data]) => {
      if (inScope(data.gradeLevel)) filteredByClass[classId] = data;
    });

    const filteredPending = (dashboardStats.pendingClassList || []).filter(c => inScope(c.gradeLevel));
    const filteredPendingSections = (dashboardStats.pendingSections || []).filter(s => inScope(s.gradeLevel));

    const schoolWide = { total: 0, present: 0, absent: 0, late: 0, percentage: null };
    Object.values(filteredByGrade).forEach((g) => {
      schoolWide.total += g.total;
      schoolWide.present += g.present;
      schoolWide.absent += g.absent;
      schoolWide.late += g.late;
    });
    const recorded = schoolWide.present + schoolWide.absent + schoolWide.late;
    if (recorded > 0) {
      schoolWide.percentage = Number((((schoolWide.present + schoolWide.late) / recorded) * 100).toFixed(1));
    }

    const sectionsMarked = Object.values(filteredByClass)
      .reduce((n, c) => n + (c.sections || []).filter(s => !s.isUnmarked).length, 0);
    const sectionsTotal = sectionsMarked + filteredPendingSections.length;

    return {
      ...dashboardStats,
      schoolWide,
      byGrade: filteredByGrade,
      byClass: filteredByClass,
      pendingClassList: filteredPending,
      pendingSections: filteredPendingSections,
      classesMarked: sectionsMarked,
      classesTotal: sectionsTotal,
      classesPending: filteredPendingSections.length
    };
  };

  const scopedStats = getScopedStats();

  return (
    <div className="p-8 max-w-7xl mx-auto pb-24">
      <AttendanceExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        classes={classes}
        defaultDate={selectedDate}
        isCoordinator={isCoordinator}
        assignedGrades={assignedGrades}
        generatedBy={userProfile?.name || userProfile?.fullName || userProfile?.email || ''}
      />

      {/* Top Header Row */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white">Attendance Management</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">View analytics, run cutoff audits, and log student attendance records.</p>
        </div>

        <div className="flex items-center gap-3 w-full md:w-auto justify-between md:justify-end">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-2xl font-bold text-sm transition-all flex items-center gap-2 shadow-sm shrink-0"
            title="Refresh attendance data"
          >
            <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            onClick={() => setShowExportModal(true)}
            className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold text-sm transition-all flex items-center gap-2 shadow-sm shrink-0"
            title="Export attendance report to Excel (daily, weekly or monthly)"
          >
            <ExcelIcon size={16} />
            <span className="hidden sm:inline">Export Excel</span>
          </button>

          {/* Tab Selection Wrapper */}
          <div className="overflow-x-auto custom-scrollbar pb-1 -mb-1">
            <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-700 p-1.5 rounded-2xl border border-slate-200/60 shadow-sm min-w-max">
              <button
                onClick={() => setActiveTab('dashboard')}
                className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm transition-all ${activeTab === 'dashboard'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-md'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100'
                  }`}
              >
                <DashboardIcon size={16} /> Dashboard
              </button>
              <button
                onClick={() => setActiveTab('marking')}
                className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm transition-all ${activeTab === 'marking'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-md'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100'
                  }`}
              >
                <ClipboardIcon size={16} /> Daily Marking
              </button>
              <button
                onClick={() => setActiveTab('analytics')}
                className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm transition-all ${activeTab === 'analytics'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-md'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100'
                  }`}
              >
                <TrendIcon size={16} /> Analytics
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* --- DASHBOARD TAB VIEW --- */}
      {activeTab === 'dashboard' && (
        <div className="space-y-8 animate-fade-in">
          {/* Dashboard Filtering Controls */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm p-6 flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <CalendarIcon className="text-primary-600" size={24} />
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">Historical Archives</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Select a calendar date to view the daily attendance snapshot.</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="date"
                min={yearSel?.startDate}
                max={maxDate}
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 outline-none text-slate-700 dark:text-slate-200 font-semibold bg-white dark:bg-slate-900 cursor-pointer shadow-sm text-sm"
              />
              {selectedDate !== today && (
                <button
                  onClick={() => setSelectedDate(today)}
                  className="px-4 py-2.5 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 font-bold rounded-xl text-sm transition-colors shadow-sm"
                >
                  Today
                </button>
              )}
            </div>
          </div>

          {loadingStats ? (
            <div className="p-20 flex justify-center">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
            </div>
          ) : !scopedStats ? (
            <div className="p-16 text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm text-slate-400 dark:text-slate-300">
              <ClipboardIcon className="mx-auto mb-3 opacity-30" size={48} />
              <p className="font-bold text-base text-slate-600 dark:text-slate-300">No Statistics Calculated</p>
              <p className="text-xs mt-1">There are no dashboard records compiled for {selectedDate}. Marks must be saved to compile stats.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
              {/* Left Column: Aggregated Breakdown */}
              <div className="xl:col-span-2 space-y-6">
                {/* Metric Summary Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
                    <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Attendance Rate</p>
                    <p className="text-4xl font-extrabold text-slate-900 dark:text-white mt-2">
                      {scopedStats.schoolWide?.percentage == null ? '—' : `${scopedStats.schoolWide.percentage}%`}
                    </p>
                    <div className="mt-4 h-1.5 w-full bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                      <div className="h-full bg-green-500 rounded-full" style={{ width: `${scopedStats.schoolWide?.percentage ?? 0}%` }}></div>
                    </div>
                    <p className="text-xs text-slate-400 dark:text-slate-300 mt-3">
                      {scopedStats.schoolWide?.percentage == null
                        ? 'No attendance recorded yet'
                        : `${scopedStats.classesMarked} of ${scopedStats.classesTotal} sections marked`}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
                    <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Sections Marked</p>
                    <p className="text-4xl font-extrabold text-slate-900 dark:text-white mt-2">
                      {scopedStats.classesMarked} <span className="text-lg font-medium text-slate-400 dark:text-slate-300">/ {scopedStats.classesTotal}</span>
                    </p>
                    <p className="text-xs text-slate-400 dark:text-slate-300 mt-4">
                      {scopedStats.classesPending ?? Math.max(0, scopedStats.classesTotal - scopedStats.classesMarked)} sections remaining today
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
                    <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Pending Alerts</p>
                    <p className={`text-4xl font-extrabold mt-2 ${(scopedStats.classesPending || 0) > 0 ? 'text-red-600' : 'text-slate-900 dark:text-white'}`}>
                      {scopedStats.classesPending ?? 0}
                    </p>
                    <p className="text-xs text-slate-400 dark:text-slate-300 mt-4">
                      Unrecorded section attendance sessions
                    </p>
                  </div>
                </div>

                {/* Grade and Section Breakdown Table */}
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
                  <div className="p-6 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                    <div>
                      <h3 className="font-bold text-slate-900 dark:text-white text-lg">Grade & Section Breakdown</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Aggregated attendance distribution across grades and classes.</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <label htmlFor="breakdown-session-filter" className="text-xs font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        Session:
                      </label>
                      <select
                        id="breakdown-session-filter"
                        value={breakdownSession}
                        onChange={(e) => setBreakdownSession(e.target.value)}
                        className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 outline-none text-slate-700 dark:text-slate-200 font-semibold bg-white dark:bg-slate-900 cursor-pointer shadow-sm text-xs"
                      >
                        <option value="all">All Sessions</option>
                        <option value="FN">Forenoon (FN)</option>
                        <option value="AN">Afternoon (AN)</option>
                      </select>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(() => {
                      const gradeMap = new Map();
                      Object.entries(scopedStats.byGrade || {}).forEach(([gradeId, data]) => {
                        gradeMap.set(gradeId, { ...data });
                      });
                      (scopedStats.pendingClassList || []).forEach(c => {
                        const gradeId = c.gradeLevel || 'General';
                        if (!gradeMap.has(gradeId)) {
                          gradeMap.set(gradeId, { total: 0, present: 0, absent: 0, late: 0, percentage: null });
                        }
                      });
                      return Array.from(gradeMap.entries()).sort(([gradeA], [gradeB]) =>
                        gradeA.localeCompare(gradeB, undefined, { numeric: true, sensitivity: 'base' })
                      );
                    })().map(([gradeId, gradeData]) => {
                      const isExpanded = !!expandedGrades[gradeId];
                      const markedClasses = Object.values(scopedStats.byClass || {})
                        .filter(s => (s.gradeLevel || 'General') === gradeId || s.className?.startsWith(gradeId));
                      const pendingClasses = (scopedStats.pendingClassList || [])
                        .filter(s => (s.gradeLevel || 'General') === gradeId || s.className?.startsWith(gradeId));
                      const combinedClasses = [...markedClasses, ...pendingClasses];
                      const classSections = combinedClasses
                        .flatMap(c => Array.isArray(c.sections) && c.sections.length > 0 ? c.sections : [c])
                        .sort((a, b) => (a.formattedName || a.className || '').localeCompare(b.formattedName || b.className || '', undefined, { numeric: true, sensitivity: 'base' }));

                      return (
                        <div key={gradeId} className="group">
                          <div
                            onClick={() => toggleGrade(gradeId)}
                            className="flex items-center justify-between px-6 py-4 hover:bg-slate-50/50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                          >
                            <div className="flex items-center gap-3">
                              <span className="font-bold text-slate-800 dark:text-slate-100 text-base">
                                {gradeId === 'General' ? 'All Classes' : (gradeId.toLowerCase().startsWith('grade') ? gradeId : `Grade ${gradeId}`)}
                              </span>
                              <span className="bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                                {classSections.length} {classSections.length === 1 ? 'Class / Section' : 'Classes / Sections'}
                              </span>
                            </div>
                            <div className="flex items-center gap-8">
                              <div className="flex items-center gap-4 text-xs font-semibold text-slate-500 dark:text-slate-400">
                                <span>Present: <b className="text-green-600">{gradeData.present}</b></span>
                                <span>Absent: <b className="text-red-600">{gradeData.absent}</b></span>
                                <span>Late: <b className="text-amber-600">{gradeData.late}</b></span>
                              </div>
                              <span className={`text-sm font-black px-3 py-1 rounded-full border ${gradeData.percentage == null
                                ? 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                                : gradeData.percentage >= 75
                                  ? 'bg-green-50 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-800'
                                  : gradeData.percentage >= 50
                                    ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                                    : 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800'
                                }`}>
                                {gradeData.percentage == null ? '—' : `${gradeData.percentage}%`}
                              </span>
                              {isExpanded ? <ChevronUp className="text-slate-400 dark:text-slate-300" size={18} /> : <ChevronDown className="text-slate-400 dark:text-slate-300" size={18} />}
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="bg-slate-50/40 dark:bg-slate-800/40 px-6 py-2 border-t border-slate-100 dark:border-slate-800">
                              <table className="w-full text-left border-collapse my-2">
                                <thead>
                                  <tr className="text-slate-400 dark:text-slate-300 font-bold text-[10px] uppercase tracking-wider border-b border-slate-100 dark:border-slate-800">
                                    <th className="pb-2">Class / Section</th>
                                    <th className="pb-2">Total Students</th>
                                    <th className="pb-2 text-green-600">Present</th>
                                    <th className="pb-2 text-red-600">Absent</th>
                                    <th className="pb-2 text-amber-600">Late</th>
                                    <th className="pb-2 text-right">Percentage</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {classSections.map((sec, sIdx) => (
                                    <tr key={sec.key || sec.id || sIdx} className="border-b border-slate-100/50 dark:border-slate-800/50 last:border-0 hover:bg-slate-100/40 dark:hover:bg-slate-800/40 text-sm">
                                      <td className="py-2.5 font-bold text-slate-700 dark:text-slate-200">
                                        {sec.formattedName || (sec.sectionName ? `${sec.className} - Section ${sec.sectionName}` : sec.className)}
                                      </td>
                                      <td className="py-2.5 font-medium text-slate-500 dark:text-slate-400">{sec.total}</td>
                                      <td className="py-2.5 font-semibold text-green-600">{sec.present}</td>
                                      <td className="py-2.5 font-semibold text-red-600">{sec.absent}</td>
                                      <td className="py-2.5 font-semibold text-amber-600">{sec.late}</td>
                                      <td className="py-2.5 text-right">
                                        <span className={`inline-block text-xs font-bold px-2 py-0.5 rounded-lg border ${sec.total === 0 || sec.isUnmarked
                                          ? 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                                          : sec.percentage >= 75
                                            ? 'bg-green-50 text-green-600 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-800'
                                            : sec.percentage >= 50
                                              ? 'bg-amber-50 text-amber-600 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                                              : 'bg-red-50 text-red-600 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800'
                                          }`}>
                                          {sec.total === 0 || sec.isUnmarked ? 'Unmarked' : `${sec.percentage}%`}
                                        </span>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Right Column: Pending Alert Panel */}
              <div className="xl:col-span-1">
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-red-200 dark:border-red-900/60 overflow-hidden shadow-sm sticky top-6">
                  {(() => {
                    const pendingClassSections = !isFutureDate && Array.isArray(scopedStats.pendingSections) ? scopedStats.pendingSections : [];
                    const pendingCount = isFutureDate ? 0 : pendingClassSections.length > 0 ? pendingClassSections.length : (scopedStats.classesPending ?? 0);

                    return (
                      <>
                        <div className="border-b border-red-100 dark:border-red-900/40 px-6 py-4 bg-red-50/55 dark:bg-red-950/30 flex items-center justify-between">
                          <h2 className="text-base font-bold text-red-800 dark:text-red-300 flex items-center gap-2">
                            <AlertCircle className="text-red-600 dark:text-red-400" size={20} /> Pending Class Logs
                          </h2>
                          <span className="bg-red-100 dark:bg-red-900/60 text-red-800 dark:text-red-200 text-xs px-2.5 py-0.5 rounded-full font-black">
                            {pendingCount}
                          </span>
                        </div>
                        {pendingCount === 0 ? (
                          <div className="p-8 text-center text-slate-400 dark:text-slate-300">
                            <CheckCircle2 className="mx-auto mb-2 text-green-500" size={28} />
                            <p className="font-bold text-sm text-slate-700 dark:text-slate-200">{isFutureDate ? 'Not Open Yet' : 'All Attendance Logged'}</p>
                            <p className="text-xs mt-0.5">{isFutureDate ? `${selectedDate} is a future date.` : `All class attendance sessions recorded for ${selectedDate}.`}</p>
                          </div>
                        ) : (
                          <div className="p-6 space-y-4 max-h-[480px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                            {pendingClassSections.map((item, pIdx) => (
                              <div key={item.key || item.id || pIdx} className="flex items-start justify-between gap-4 pt-3 first:pt-0">
                                <div>
                                  <p className="font-bold text-slate-800 dark:text-slate-100 text-sm">Attendance Pending</p>
                                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                    Class: {item.formattedName || item.label || (item.sectionName ? `${item.className} - Section ${item.sectionName}` : item.className)}
                                  </p>
                                  <p className="text-[10px] text-slate-400 dark:text-slate-300 mt-0.5">
                                    Date: {selectedDate}
                                  </p>
                                </div>
                                <button
                                  onClick={() => {
                                    setSelectedClassId(item.classId);
                                    setSelectedSectionId(item.sectionId || null);
                                    setActiveTab('marking');
                                  }}
                                  className="text-xs font-bold text-primary-600 hover:text-primary-700 bg-primary-50 dark:bg-primary-950/40 px-3 py-1.5 rounded-xl transition-colors shrink-0"
                                >
                                  Mark Now
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* --- ANALYTICS TAB VIEW --- */}
      {activeTab === 'analytics' && (
        <div className="space-y-8 animate-fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm p-6 flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <TrendIcon className="text-primary-600" size={24} />
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">Historical & Trend Analytics</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Explore monthly statistics, compare grade averages, and track repeated absentees.</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="date"
                min={yearSel?.startDate}
                max={maxDate}
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 outline-none text-slate-700 dark:text-slate-200 font-semibold bg-white dark:bg-slate-900 cursor-pointer shadow-sm text-sm"
              />
              {selectedDate !== today && (
                <button
                  onClick={() => setSelectedDate(today)}
                  className="px-4 py-2.5 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 font-bold rounded-xl text-sm transition-colors shadow-sm"
                >
                  Today
                </button>
              )}
            </div>
          </div>

          {loadingMonthly ? (
            <div className="p-20 flex justify-center">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
            </div>
          ) : monthlySessionsList.length === 0 ? (
            <div className="p-16 text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm text-slate-400 dark:text-slate-300">
              <TrendIcon className="mx-auto mb-3 opacity-30" size={48} />
              <p className="font-bold text-base text-slate-600 dark:text-slate-300">No Monthly Data Available</p>
              <p className="text-xs mt-1">There are no attendance sessions recorded for the month of {selectedDate.slice(0, 7)}.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm space-y-4">
                <div>
                  <h3 className="font-bold text-slate-900 dark:text-white text-lg">School-Wide Monthly Trend</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Daily attendance percentage rate plotted across the month.</p>
                </div>
                <div className="pt-2">
                  {renderTrendSVG()}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm space-y-4">
                <div>
                  <h3 className="font-bold text-slate-900 dark:text-white text-lg">Grade-by-Grade Comparison</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Average monthly attendance rate comparison per grade level.</p>
                </div>
                <div className="space-y-4 overflow-y-auto max-h-[220px] pr-2">
                  {getGradeMonthAverages().map((grade) => (
                    <div key={grade.gradeId} className="space-y-1.5">
                      <div className="flex justify-between text-xs font-bold text-slate-700 dark:text-slate-200">
                        <span>Grade {grade.gradeId}</span>
                        <span>{grade.average == null ? '—' : `${grade.average}%`}</span>
                      </div>
                      <div className="h-2.5 w-full bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-primary-500 to-indigo-600 rounded-full transition-all duration-500"
                          style={{ width: `${grade.average ?? 0}%` }}
                        ></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Repeated Absentees Card */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-slate-50/50 dark:bg-slate-800/50">
              <div>
                <h3 className="font-bold text-slate-900 dark:text-white text-lg">Repeated Absentees Audit</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Students whose monthly absences meet or exceed the school threshold.</p>
              </div>
              <div className="flex items-center gap-3 w-full sm:w-auto shrink-0 justify-end">
                <select
                  value={filterClassId}
                  onChange={(e) => setFilterClassId(e.target.value)}
                  className="border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 font-semibold py-2 px-3 bg-white dark:bg-slate-900 shadow-sm outline-none text-xs"
                >
                  <option value="all">All Classes</option>
                  {flattenClassesWithSections(classes).map(cls => (
                    <option key={cls.key} value={cls.key}>{cls.label}</option>
                  ))}
                </select>
                <button
                  onClick={handleExportExcel}
                  disabled={absenteeFlags.length === 0}
                  className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-sm transition-colors"
                >
                  <ExcelIcon size={14} /> Export Excel
                </button>
              </div>
            </div>

            {loadingFlags ? (
              <div className="p-12 flex justify-center">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-600 border-t-transparent"></div>
              </div>
            ) : absenteeFlags.length === 0 ? (
              <div className="p-12 text-center text-slate-500 dark:text-slate-400 text-sm">
                No repeated absentees flagged for {selectedDate.slice(0, 7)}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 dark:border-slate-800">
                      <th className="p-4 text-xs font-bold text-slate-400 dark:text-slate-300 pl-6">Roll No</th>
                      <th className="p-4 text-xs font-bold text-slate-400 dark:text-slate-300">Student Name</th>
                      <th className="p-4 text-xs font-bold text-slate-400 dark:text-slate-300">Class</th>
                      <th className="p-4 text-xs font-bold text-slate-400 dark:text-slate-300">Month</th>
                      <th className="p-4 text-xs font-bold text-slate-400 dark:text-slate-300 text-center">Monthly Absences</th>
                      <th className="p-4 text-xs font-bold text-slate-400 dark:text-slate-300 text-right pr-6">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {absenteeFlags
                      .filter(f => {
                        if (filterClassId === 'all') return true;
                        const opt = flattenClassesWithSections(classes).find(o => o.key === filterClassId);
                        if (!opt) return f.classId === filterClassId;
                        return f.classId === opt.classId && (!opt.sectionId || f.sectionId === opt.sectionId);
                      })
                      .map((flag) => (
                        <tr key={flag.id} className="border-b border-slate-50 dark:border-slate-800/50 hover:bg-slate-50/50 dark:hover:bg-slate-800/50">
                          <td className="p-4 text-slate-600 dark:text-slate-300 font-medium pl-6">{flag.rollNumber || '-'}</td>
                          <td className="p-4 font-bold text-slate-900 dark:text-white">{flag.studentName}</td>
                          <td className="p-4 font-semibold text-slate-600 dark:text-slate-300">{flag.classId}</td>
                          <td className="p-4 font-semibold text-slate-500 dark:text-slate-400">{flag.monthStr || flag.month || selectedDate.slice(0, 7)}</td>
                          <td className="p-4 text-center font-black text-red-600 text-sm">{flag.absentCount}</td>
                          <td className="p-4 text-right pr-6">
                            <button
                              onClick={() => handleDismissAlert(flag.id)}
                              className="text-xs font-bold text-slate-500 dark:text-slate-400 hover:text-red-600 hover:bg-red-50/80 dark:hover:bg-red-950/40 px-2.5 py-1 rounded-lg transition-colors"
                            >
                              Resolve
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* --- DAILY MARKING TAB VIEW --- */}
      {activeTab === 'marking' && (
        <div className="space-y-8 animate-fade-in">
          {/* Class, Session & Date selectors */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm p-6 flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4 w-full md:w-auto">
              <select
                value={selectedSectionId ? `${selectedClassId}:${selectedSectionId}` : (selectedClassId ? `${selectedClassId}:all` : '')}
                onChange={(e) => {
                  const opt = flattenClassesWithSections(classes).find(c => c.key === e.target.value || c.id === e.target.value);
                  if (opt) {
                    setSelectedClassId(opt.classId);
                    setSelectedSectionId(opt.sectionId || null);
                  }
                }}
                className="border-slate-200 dark:border-slate-700 rounded-xl focus:ring-primary-500 text-slate-700 dark:text-slate-200 font-semibold py-2.5 pl-4 pr-10 bg-white dark:bg-slate-900 shadow-sm outline-none text-sm w-full sm:w-auto"
              >
                <option value="" disabled>Select Class</option>
                {flattenClassesWithSections(classes).map(cls => (
                  <option key={cls.key} value={cls.key}>{cls.label}</option>
                ))}
              </select>
              <select
                value={viewMode}
                onChange={(e) => setViewMode(e.target.value)}
                className="border-slate-200 dark:border-slate-700 rounded-xl focus:ring-primary-500 text-slate-700 dark:text-slate-200 font-semibold py-2.5 pl-4 pr-10 bg-white dark:bg-slate-900 shadow-sm outline-none text-sm w-full sm:w-auto"
              >
                <option value="daily">Daily Marking</option>
                <option value="weekly">This Week Report</option>
                <option value="monthly">This Month Report</option>
                <option value="term">This Term Report</option>
              </select>
            </div>

            {viewMode === 'daily' && (
              <div className="flex flex-wrap items-center gap-3 shrink-0 w-full md:w-auto justify-end">
                <div className="flex items-center gap-2 bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
                  <CalendarIcon size={18} className="text-slate-400 dark:text-slate-300 ml-1" />
                  <input
                    type="date"
                    min={yearSel?.startDate}
                    max={maxDate}
                    value={selectedDate}
                    onChange={(e) => handleDateChange(e.target.value)}
                    className="border-none focus:ring-0 text-slate-700 dark:text-slate-200 font-semibold text-sm py-0 pr-1 bg-transparent cursor-pointer outline-none"
                  />
                </div>
                {/* Session Switcher with Marked Badges */}
                <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={() => setSelectedSession('FN')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${selectedSession === 'FN'
                      ? 'bg-white dark:bg-slate-700 text-primary-600 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300'
                      }`}
                  >
                    {daySessionStatus.fn && <CheckCircle2 size={13} className="text-emerald-500" />}
                    <span>FN</span>
                    {daySessionStatus.fn && (
                      <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded-md">
                        Marked
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedSession('AN')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${selectedSession === 'AN'
                      ? 'bg-white dark:bg-slate-700 text-primary-600 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300'
                      }`}
                  >
                    {daySessionStatus.an && <CheckCircle2 size={13} className="text-emerald-500" />}
                    <span>AN</span>
                    {daySessionStatus.an && (
                      <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded-md">
                        Marked
                      </span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {viewMode === 'daily' && isPastCutoff && !hasExistingRecord && (
            <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-300 rounded-2xl flex items-start gap-3 animate-fade-in-down">
              <AlertCircle size={20} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-sm">Attendance not marked — past cutoff ({cutoffTime})</p>
                <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">New marks will default to Late. Staff can still mark attendance manually.</p>
              </div>
            </div>
          )}

          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/50 flex flex-wrap justify-between items-center gap-3">
              <div className="flex flex-wrap items-center gap-3 text-sm font-semibold text-slate-600 dark:text-slate-300 pl-2">
                <div className="flex items-center gap-2">
                  <Users size={18} />
                  <span>{students.length} Students ({Object.keys(attendanceRecords).filter(k => !!attendanceRecords[k]).length} Marked)</span>
                </div>
                {viewMode === 'daily' && (
                  <>
                    {daySessionStatus.fn && daySessionStatus.an ? (
                      <span className="px-3 py-1 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-sm">
                        <CheckCircle2 size={13} className="text-emerald-500" />
                        FN & AN Marked
                      </span>
                    ) : daySessionStatus.fn ? (
                      <span className="px-3 py-1 bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/30 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-sm">
                        <CheckCircle2 size={13} className="text-sky-500" />
                        FN Marked {selectedSession === 'AN' && '(AN Pending)'}
                      </span>
                    ) : daySessionStatus.an ? (
                      <span className="px-3 py-1 bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/30 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-sm">
                        <CheckCircle2 size={13} className="text-sky-500" />
                        AN Marked {selectedSession === 'FN' && '(FN Pending)'}
                      </span>
                    ) : (
                      <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700 rounded-full text-xs font-bold flex items-center gap-1.5">
                        Not Marked
                      </span>
                    )}
                  </>
                )}
              </div>
              {viewMode === 'daily' && (
                <button
                  onClick={handleSave}
                  disabled={saving || loading || students.length === 0 || isFutureDate}
                  className="px-6 py-2 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 disabled:opacity-50 transition-colors flex items-center gap-2 shadow-sm"
                >
                  {saving ? <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"></div> : <Save size={18} />}
                  {saving ? 'Saving...' : 'Save Attendance'}
                </button>
              )}
            </div>

            <div className="p-4 border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
              <input
                type="text"
                placeholder="Search student by name..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full md:w-1/3 px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none transition-shadow text-sm"
              />
            </div>

            {loading ? (
              <div className="p-20 flex justify-center">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
              </div>
            ) : students.length === 0 ? (
              <div className="p-12 text-center text-slate-500 dark:text-slate-400">No students found in this class.</div>
            ) : viewMode === 'daily' ? (
              <div>
                {selectedStudentIds.length > 0 && (
                  <div className="bg-primary-50 dark:bg-primary-950/40 border-b border-primary-100 dark:border-primary-900/50 px-6 py-3 flex flex-wrap items-center justify-between gap-3 animate-fade-in">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-bold text-primary-900 dark:text-primary-200">
                        {selectedStudentIds.length} {selectedStudentIds.length === 1 ? 'student' : 'students'} selected
                      </span>
                      <button
                        type="button"
                        onClick={handleClearSelection}
                        className="text-xs text-primary-600 dark:text-primary-400 hover:underline font-semibold"
                      >
                        Clear selection
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-slate-500 dark:text-slate-400 font-semibold mr-1">Mark selected:</span>
                      <button
                        type="button"
                        onClick={() => handleBulkStatusChange('Present')}
                        disabled={isFutureDate}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-green-100 hover:bg-green-200 text-green-700 dark:bg-green-950/60 dark:hover:bg-green-900/80 dark:text-green-300 border border-green-200 dark:border-green-800 flex items-center gap-1.5 transition-all shadow-sm"
                      >
                        <CheckCircle2 size={13} />
                        Present
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkStatusChange('Absent')}
                        disabled={isFutureDate}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-red-100 hover:bg-red-200 text-red-700 dark:bg-red-950/60 dark:hover:bg-red-900/80 dark:text-red-300 border border-red-200 dark:border-red-800 flex items-center gap-1.5 transition-all shadow-sm"
                      >
                        <XCircle size={13} />
                        Absent
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkStatusChange('Late')}
                        disabled={isFutureDate}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-100 hover:bg-amber-200 text-amber-700 dark:bg-amber-950/60 dark:hover:bg-amber-900/80 dark:text-amber-300 border border-amber-200 dark:border-amber-800 flex items-center gap-1.5 transition-all shadow-sm"
                      >
                        <AlertCircle size={13} />
                        Late
                      </button>
                    </div>
                  </div>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                        <th className="p-4 text-xs font-bold text-slate-500 dark:text-slate-400 pl-6">Roll No</th>
                        <th className="p-4 text-xs font-bold text-slate-500 dark:text-slate-400">
                          <div className="flex items-center gap-3">
                            <input
                              type="checkbox"
                              checked={
                                students.filter(s => `${s.firstName} ${s.lastName || ''}`.toLowerCase().includes(searchQuery.toLowerCase())).length > 0 &&
                                students.filter(s => `${s.firstName} ${s.lastName || ''}`.toLowerCase().includes(searchQuery.toLowerCase())).every(s => selectedStudentIds.includes(s.id))
                              }
                              ref={(el) => {
                                if (el) {
                                  const filteredList = students.filter(s => `${s.firstName} ${s.lastName || ''}`.toLowerCase().includes(searchQuery.toLowerCase()));
                                  const isAll = filteredList.length > 0 && filteredList.every(s => selectedStudentIds.includes(s.id));
                                  const isSome = filteredList.some(s => selectedStudentIds.includes(s.id));
                                  el.indeterminate = isSome && !isAll;
                                }
                              }}
                              onChange={() => {
                                const filteredList = students.filter(s => `${s.firstName} ${s.lastName || ''}`.toLowerCase().includes(searchQuery.toLowerCase()));
                                handleToggleSelectAll(filteredList);
                              }}
                              aria-label="Select all students"
                              className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-primary-600 focus:ring-primary-500 cursor-pointer"
                            />
                            <span>Student Name</span>
                          </div>
                        </th>
                        <th className="p-4 text-xs font-bold text-slate-500 dark:text-slate-400">Status</th>
                        <th className="p-4 text-xs font-bold text-slate-500 dark:text-slate-400 text-right pr-6">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {students
                        .filter(s => `${s.firstName} ${s.lastName || ''}`.toLowerCase().includes(searchQuery.toLowerCase()))
                        .map((student) => {
                          const currentStatus = attendanceRecords[student.id];
                          const isSelected = selectedStudentIds.includes(student.id);
                          return (
                            <tr
                              key={student.id}
                              className={`transition-colors ${isSelected
                                ? 'bg-primary-50/40 dark:bg-primary-950/20 hover:bg-primary-50/60 dark:hover:bg-primary-950/30'
                                : 'hover:bg-slate-50/50 dark:hover:bg-slate-800/50'
                                }`}
                            >
                              <td className="p-4 text-slate-600 dark:text-slate-300 font-medium pl-6">{student.rollNumber || '-'}</td>
                              <td className="p-4">
                                <div className="flex items-center gap-3">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => handleToggleSelectStudent(student.id)}
                                    aria-label={`Select ${student.firstName} ${student.lastName || ''}`}
                                    className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-primary-600 focus:ring-primary-500 cursor-pointer"
                                  />
                                  <p className="font-bold text-slate-900 dark:text-white">
                                    {student.firstName} {student.lastName || ''}
                                  </p>
                                </div>
                              </td>
                              <td className="p-4">
                                <span className={`px-3 py-1 text-xs font-bold uppercase tracking-wider rounded-full border ${getStatusColor(currentStatus)}`}>
                                  {currentStatus || 'Unmarked'}
                                </span>
                              </td>
                              <td className="p-4 text-right pr-6">
                                <div className="flex justify-end gap-2">
                                  {['Present', 'Absent', 'Late'].map(status => (
                                    <button
                                      key={status}
                                      type="button"
                                      onClick={() => handleStatusChange(student.id, status)}
                                      disabled={isFutureDate}
                                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${currentStatus === status
                                        ? `${getStatusColor(status)} font-black shadow-sm`
                                        : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                                        }`}
                                    >
                                      {status}
                                    </button>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider font-semibold">
                      <th className="p-4 pl-6">Roll No</th>
                      <th className="p-4">Student Name</th>
                      <th className="p-4">Total Classes</th>
                      <th className="p-4 text-green-600">Present</th>
                      <th className="p-4 text-red-600">Absent</th>
                      <th className="p-4 text-amber-600">Late</th>
                      <th className="p-4 pr-6 text-right">Percentage</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                    {students
                      .filter(s => `${s.firstName} ${s.lastName || ''}`.toLowerCase().includes(searchQuery.toLowerCase()))
                      .map(student => {
                        const stat = reportStats[student.id] || { present: 0, absent: 0, late: 0, total: 0 };
                        const percentage = stat.total === 0 ? null : Math.round(((stat.present + stat.late) / stat.total) * 100);

                        return (
                          <tr key={student.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/50 transition-colors">
                            <td className="p-4 pl-6 text-slate-600 dark:text-slate-300 font-medium">{student.rollNumber || '-'}</td>
                            <td className="p-4">
                              <div className="font-bold text-slate-900 dark:text-white">{student.firstName} {student.lastName || ''}</div>
                            </td>
                            <td className="p-4 font-semibold text-slate-600 dark:text-slate-300">{stat.total}</td>
                            <td className="p-4 font-semibold text-green-600">{stat.present}</td>
                            <td className="p-4 font-semibold text-red-600">{stat.absent}</td>
                            <td className="p-4 font-semibold text-amber-600">{stat.late}</td>
                            <td className="p-4 pr-6 text-right">
                              <span className={`inline-flex items-center justify-center px-3 py-1 text-xs font-bold rounded-full border ${percentage == null
                                ? 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                                : percentage >= 75
                                  ? 'bg-green-50 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-800'
                                  : percentage >= 50
                                    ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                                    : 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800'
                                }`}>
                                {percentage == null ? '—' : `${percentage}%`}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}