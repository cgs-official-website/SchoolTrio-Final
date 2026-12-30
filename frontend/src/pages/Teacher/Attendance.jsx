import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  listAttendanceSessions,
  getAttendanceSession,
  createAttendanceSession,
  updateAttendanceSession,
  getAttendanceSettings
} from '../../api/attendance';
import { getClass, listClasses } from '../../api/classes';
import { listStudents } from '../../api/students';
import { useAcademicYear } from '../../context/AcademicYearContext';
import {
  LuCalendar as CalendarIcon,
  LuCircleCheck as CheckCircle2,
  LuCircleX as XCircle,
  LuCircleAlert as AlertCircle,
  LuSave as Save,
  LuUsers as Users,
  LuFileDown,
  LuX,
  LuRefreshCw as RefreshCw
} from 'react-icons/lu';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { notifyDataChanged } from '../../utils/liveData';
import { useAuth } from '../../context/AuthContext';
import { useTeacherScope } from '../../hooks/useTeacherScope';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import usePermissions from '../../hooks/usePermissions';

const DAILY_FIELDS_LIST = [
  { key: 'admissionNo', label: 'Admission No' },
  { key: 'studentName', label: 'Student Name' },
  { key: 'status', label: 'Status' },
  { key: 'date', label: 'Date' },
  { key: 'session', label: 'Session' }
];

const REPORT_FIELDS_LIST = [
  { key: 'admissionNo', label: 'Admission No' },
  { key: 'studentName', label: 'Student Name' },
  { key: 'totalClasses', label: 'Total Classes' },
  { key: 'present', label: 'Present' },
  { key: 'absent', label: 'Absent' },
  { key: 'late', label: 'Late' },
  { key: 'percentage', label: 'Attendance %' }
];

// Attendance % for a student. Returns null when no sessions have been recorded (shown as N/A).
const calcPercentage = (stat) =>
  !stat || stat.total === 0 ? null : Math.round(((stat.present + stat.late) / stat.total) * 100);

export default function Attendance() {
  // Class + SECTION the teacher is class teacher of (e.g. V - B). Students, sessions and saves
  // are all scoped to this section so V-A students never appear for the V-B teacher.
  const { userProfile } = useAuth();
  const {
    classId: scopedClassId,
    sectionId,
    label: scopeLabel,
    loading: scopeLoading,
    units,
    unit,
    setUnitKey,
    isClassTeacher,
    // true when the teacher only teaches subjects in the selected class (NOT its class teacher)
    isViewOnly: isScopeViewOnly
  } = useTeacherScope({ includeSubjectClasses: true });
  const classId = scopeLoading ? null : scopedClassId;
  const { canCreate, canEdit, isSuperAdmin, isSchoolAdmin, isUnrestricted, systemRole } = usePermissions();
  const normalizedRole = String(systemRole || userProfile?.systemRole || userProfile?.role || '').toUpperCase();
  const isAdminActor = Boolean(
    isSuperAdmin ||
    isSchoolAdmin ||
    isUnrestricted ||
    ['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'ADMIN'].includes(normalizedRole) ||
    userProfile?.loginPanel === 'admin'
  );
  const unitCanMarkAttendance = unit
    ? (unit.rawSection ? unit.rawSection.canMarkAttendance : unit.rawClass?.canMarkAttendance)
    : undefined;
  // Show Mark Attendance controls only to class teachers (and backend-authorized coordinators/admins).
  // Subject-only teachers (even if unit is null with stale legacy assignedClassId) are always view-only.
  const isSubjectTeacherViewOnly = !isAdminActor && (
    isScopeViewOnly ||
    !unit ||
    (isClassTeacher !== true && unitCanMarkAttendance !== true)
  );

  const today = new Date().toISOString().split('T')[0];
  const [selectedDate, setSelectedDate] = useState(today);
  // Teachers stay inside the academic year the admin has set as current
  const { current: currentYear } = useAcademicYear();
  const minDate = isAdminActor ? undefined : currentYear?.startDate?.slice(0, 10);
  const [selectedSession, setSelectedSession] = useState('FN');

  const [classDetails, setClassDetails] = useState(null);
  const [students, setStudents] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [attendanceRecords, setAttendanceRecords] = useState({}); // { studentId: 'Present' | 'Absent' | 'Late' }
  const [attendanceRemarks, setAttendanceRemarks] = useState({}); // { studentId: string }
  const [existingSessionId, setExistingSessionId] = useState(null);
  const [hasExistingRecord, setHasExistingRecord] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState([]);
  const [daySessionStatus, setDaySessionStatus] = useState({ fn: false, an: false });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');

  const [viewMode, setViewMode] = useState('daily');
  const [historicalSessions, setHistoricalSessions] = useState([]);
  const [reportStats, setReportStats] = useState({});

  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFileName, setExportFileName] = useState('');

  // Cutoff state (Standard SOP default 09:30 AM until loaded from settings)
  const [cutoffTime, setCutoffTime] = useState('09:30');
  const [attendanceTimezone, setAttendanceTimezone] = useState('Asia/Kolkata');
  const [isPastCutoff, setIsPastCutoff] = useState(false);

  const mountedRef = useRef(true);
  const currentClassRef = useRef(classId);
  const currentSectionRef = useRef(sectionId);
  const currentDateRef = useRef(selectedDate);
  const currentSessionRef = useRef(selectedSession);

  // Synchronize ref states
  useEffect(() => {
    currentClassRef.current = classId;
    currentSectionRef.current = sectionId;
    currentDateRef.current = selectedDate;
    currentSessionRef.current = selectedSession;
  });

  // Reset student selection and bound session when date, session, class, or section changes
  useEffect(() => {
    setSelectedStudentIds([]);
    setExistingSessionId(null);
    setHasExistingRecord(false);
  }, [selectedDate, selectedSession, classId, sectionId]);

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
      console.warn('[Teacher Attendance] Using default cutoff 09:30:', err?.message);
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
  // 1. FETCH CLASS DETAILS & STUDENT ROSTER (REST)
  // ============================================================
  const fetchClassAndRoster = useCallback(async (targetClassId) => {
    if (!targetClassId) {
      setClassDetails(null);
      setStudents([]);
      setLoading(false);
      return;
    }

    try {
      // Class details and roster are independent -> fetch in parallel
      const classPromise = getClass(targetClassId)
        .then((r) => r?.data || r)
        .catch(async () => {
          const listRes = await listClasses({ limit: 100 });
          const list = Array.isArray(listRes?.data) ? listRes.data : (Array.isArray(listRes) ? listRes : []);
          return list.find((c) => c.id === targetClassId) || null;
        })
        .catch(() => null);

      const studentsPromise = listStudents({
        classId: targetClassId,
        ...(sectionId ? { sectionId } : {}),
        status: 'Active',
        limit: 100,
        sort: 'firstName',
        order: 'asc'
      });

      const [cls, stuRes] = await Promise.all([classPromise, studentsPromise]);

      if (!mountedRef.current || currentClassRef.current !== targetClassId) return;
      if (cls) setClassDetails(cls);

      const rawStudents = Array.isArray(stuRes?.data) ? stuRes.data : (Array.isArray(stuRes) ? stuRes : []);
      const sortedStudents = [...rawStudents].sort((a, b) =>
        (a.firstName || '').localeCompare(b.firstName || '')
      );
      setStudents(sortedStudents);
      // Nothing to wait for if the roster is empty (the session effect only runs when students exist)
      if (sortedStudents.length === 0) setLoading(false);
    } catch (err) {
      if (mountedRef.current && currentClassRef.current === targetClassId) {
        console.error('[Attendance] Error fetching class & roster:', err);
        toast.error('Failed to load class roster.');
        setLoading(false);
      }
    }
  }, [sectionId]);

  // ============================================================
  // 2. FETCH ATTENDANCE SESSION FOR DATE & SESSION (REST)
  // ============================================================
  const fetchSessionAttendance = useCallback(async (targetClassId, targetDate, targetSession, silent = false) => {
    if (!targetClassId || !targetDate) {
      setAttendanceRecords({});
      setExistingSessionId(null);
      setHasExistingRecord(false);
      setLoading(false);
      return;
    }

    const targetSectionId = sectionId || null;
    if (!silent) setLoading(true);
    try {
      const res = await listAttendanceSessions({
        classId: targetClassId,
        ...(targetSectionId ? { sectionId: targetSectionId } : {}),
        date: targetDate,
        includeRecords: true,
        limit: 20
      });

      if (
        !mountedRef.current ||
        currentClassRef.current !== targetClassId ||
        currentSectionRef.current !== targetSectionId ||
        currentDateRef.current !== targetDate ||
        currentSessionRef.current !== targetSession
      ) {
        return;
      }

      const rawSessions = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      // Strictly isolate sessions for the active section (or class-level when whole-class)
      // Never allow a session from a sibling section (e.g. XI-A) to match when viewing XI-B
      const sessions = rawSessions.filter(s => targetSectionId ? s.sectionId === targetSectionId : !s.sectionId);
      const fnSession = sessions.find(s => s.date === targetDate && (s.session === 'FN' || s.session === 'STANDARD'));
      const anSession = sessions.find(s => s.date === targetDate && s.session === 'AN');

      const fnMarked = !!fnSession && ((fnSession._count?.records || 0) > 0 || (Array.isArray(fnSession.records) && fnSession.records.length > 0));
      const anMarked = !!anSession && ((anSession._count?.records || 0) > 0 || (Array.isArray(anSession.records) && anSession.records.length > 0));
      setDaySessionStatus({ fn: fnMarked, an: anMarked });

      const matchedSession = targetSession === 'AN'
        ? anSession
        : (fnSession || sessions.find(s => s.date === targetDate && (s.session === targetSession || s.session === 'STANDARD' || !s.session)));

      if (matchedSession) {
        // Fetch detailed session with student records if not already populated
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
          currentSectionRef.current !== targetSectionId ||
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

        // Prepopulate saved statuses
        recordsList.forEach(r => {
          if (r.studentId) {
            newRecords[r.studentId] = r.status;
            if (r.remark) newRemarks[r.studentId] = r.remark;
          }
        });

        // Keep unrecorded students empty and reflect marked students
        setAttendanceRecords(newRecords);
        setAttendanceRemarks(newRemarks);
        const markedIds = Object.keys(newRecords).filter((id) => !!newRecords[id]);
        setSelectedStudentIds(markedIds);
      } else {
        // No session exists for this date and session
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
        currentDateRef.current === targetDate &&
        currentSessionRef.current === targetSession
      ) {
        console.error('[Attendance] Error loading session attendance:', err);
        toast.error('Failed to load attendance for selected date.');
      }
    } finally {
      if (
        mountedRef.current &&
        currentClassRef.current === targetClassId &&
        currentDateRef.current === targetDate &&
        currentSessionRef.current === targetSession
      ) {
        if (!silent) setLoading(false);
        setRefreshing(false);
      }
    }
  }, [sectionId]);

  // Initial Class & Roster load
  useEffect(() => {
    mountedRef.current = true;
    if (classId) {
      fetchClassAndRoster(classId);
    } else {
      setLoading(false);
    }
    return () => {
      mountedRef.current = false;
    };
  }, [classId, fetchClassAndRoster]);

  // Fetch session attendance when date, session, or students list updates
  useEffect(() => {
    // Runs in parallel with the roster fetch (no longer waits for students to load)
    if (!classId || viewMode !== 'daily') return;
    fetchSessionAttendance(classId, selectedDate, selectedSession, false);
  }, [classId, selectedDate, selectedSession, viewMode, fetchSessionAttendance]);

  // ============================================================
  // 3. FETCH HISTORICAL SESSIONS FOR REPORTS (REST)
  // ============================================================
  useEffect(() => {
    if (viewMode === 'daily' || !classId) return;

    let isMounted = true;
    setLoading(true);

    const now = new Date();
    let startDate = '';
    const endDate = now.toISOString().split('T')[0];

    if (viewMode === 'weekly') {
      const sevenDaysAgo = new Date();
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
          const res = await listAttendanceSessions({
            classId,
            ...(sectionId ? { sectionId } : {}),
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            page: currentPage,
            includeRecords: true,
            limit: 100
          });

          if (!isMounted) return;

          const pageData = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
          allSessions = allSessions.concat(pageData);

          const pagination = res?.pagination;
          totalPages = pagination?.totalPages || 1;
          currentPage += 1;
        } while (currentPage <= totalPages && isMounted);

        if (!isMounted) return;

        // Records come with the list (includeRecords); only fall back to per-session
        // fetches for any session the server returned without them (older backend).
        const missing = allSessions.filter((s) => !Array.isArray(s.records) && (s._count?.records || 0) > 0);
        let fullSessions = allSessions;
        if (missing.length > 0) {
          const details = await Promise.all(
            missing.map((s) =>
              getAttendanceSession(s.id)
                .then((d) => d?.data || d?.session || d || s)
                .catch(() => s)
            )
          );
          const byId = new Map(details.map((d) => [d.id, d]));
          fullSessions = allSessions.map((s) => byId.get(s.id) || s);
        }

        if (!isMounted) return;
        setHistoricalSessions(fullSessions);
      } catch (err) {
        if (isMounted) {
          console.error('[Attendance] Error fetching historical reports:', err);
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
  }, [viewMode, classId, sectionId]);

  // Aggregate historical stats
  useEffect(() => {
    if (viewMode === 'daily' || students.length === 0) return;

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
  }, [historicalSessions, viewMode, students]);

  // ============================================================
  // 4. STATUS CHANGE & SAVE ACTIONS (REST POST / PATCH)
  // ============================================================
  // Action-level RBAC (Roles & Permissions): a NEW session needs attendance 'create',
  // changing an EXISTING session needs attendance 'edit'. Read-only roles can only view.
  // Subject-only teachers (not the class teacher of this class/section) are always view-only,
  // whatever their role permissions say. The backend enforces the same rule.
  const canMarkAttendance = !isSubjectTeacherViewOnly &&
    (existingSessionId ? canEdit('attendance') : canCreate('attendance'));

  const handleStatusChange = (studentId, status) => {
    if (!canMarkAttendance) return;
    setAttendanceRecords((prev) => ({
      ...prev,
      [studentId]: status
    }));
    setSelectedStudentIds((prev) => (prev.includes(studentId) ? prev : [...prev, studentId]));
  };

  const handleToggleSelectStudent = (studentId) => {
    if (!canMarkAttendance) return;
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

  const handleToggleSelectAll = (filteredStudentsList) => {
    if (!canMarkAttendance) return;
    const list = filteredStudentsList || [];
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
    if (!canMarkAttendance) return;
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
    if (!classId || students.length === 0) return;
    if (!canMarkAttendance) {
      toast.error("You don't have permission to modify attendance.");
      return;
    }

    const markedStudents = students.filter((s) => !!attendanceRecords[s.id]);
    const unmarked = students.filter((s) => !attendanceRecords[s.id]);
    if (unmarked.length > 0) {
      const names = unmarked.slice(0, 3).map((s) => s.name || [s.firstName, s.lastName].filter(Boolean).join(' ')).filter(Boolean).join(', ');
      toast.error(`${unmarked.length} student(s) not marked${names ? `: ${names}` : ''}${unmarked.length > 3 ? ' and others' : ''}. Mark everyone before saving.`);
      return;
    }

    setSaving(true);
    setSuccessMsg('');

    const formattedRecords = markedStudents.map((student) => ({
      studentId: student.id,
      status: attendanceRecords[student.id],
      remark: attendanceRemarks[student.id] || undefined
    }));

    try {
      if (existingSessionId) {
        // Update existing session (PATCH /api/v1/attendance/sessions/:id)
        await updateAttendanceSession(existingSessionId, {
          records: formattedRecords
        });
      } else {
        // Create new session (POST /api/v1/attendance/sessions)
        const payload = {
          classId,
          sectionId: sectionId || undefined,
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
      setSuccessMsg('Attendance saved successfully!');
      toast.success('Attendance saved successfully!');
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (error) {
      console.error('[Attendance] Error saving attendance via REST:', error);
      toast.error(error.message || 'Failed to save attendance.');
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleLiveRefresh = useCallback(() => {
    if (classId && students.length > 0 && viewMode === 'daily') {
      fetchSessionAttendance(classId, selectedDate, selectedSession, true);
    }
  }, [classId, students.length, viewMode, selectedDate, selectedSession, fetchSessionAttendance]);

  // Canonical live-data synchronization for attendance
  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], 'attendance');

  const handleRefresh = () => {
    if (classId) {
      setRefreshing(true);
      fetchSessionAttendance(classId, selectedDate, selectedSession, false);
    }
  };

  // ============================================================
  // 5. EXPORT CONFIGURATION & HANDLER
  // ============================================================
  const availableFieldsList = viewMode === 'daily' ? DAILY_FIELDS_LIST : REPORT_FIELDS_LIST;

  const [selectedFields, setSelectedFields] = useState(() => {
    const init = {};
    DAILY_FIELDS_LIST.forEach((f) => {
      init[f.key] = true;
    });
    return init;
  });

  useEffect(() => {
    const fields = viewMode === 'daily' ? DAILY_FIELDS_LIST : REPORT_FIELDS_LIST;
    const init = {};
    fields.forEach((f) => {
      init[f.key] = true;
    });
    setSelectedFields(init);
  }, [viewMode]);

  const handleFieldToggle = (fieldKey) => {
    setSelectedFields((prev) => ({ ...prev, [fieldKey]: !prev[fieldKey] }));
  };

  const handleSelectAll = (selectVal) => {
    const updated = {};
    availableFieldsList.forEach((field) => {
      updated[field.key] = selectVal;
    });
    setSelectedFields(updated);
  };

  const handleExport = () => {
    const activeFields = Object.keys(selectedFields).filter((k) => selectedFields[k]);
    if (activeFields.length === 0) {
      toast.error('Please select at least one column to export.');
      return;
    }
    try {
      const className = classDetails ? `${classDetails.name || ''}${classDetails.section ? `-${classDetails.section}` : ''}`.trim() : 'Class';
      let wsData = [];
      let fileName = '';

      if (viewMode === 'daily') {
        fileName = `Attendance_${className}_${selectedDate}_${selectedSession}.xlsx`;
        wsData = students.map((student) => {
          const row = {};
          availableFieldsList.forEach((field) => {
            if (!selectedFields[field.key]) return;
            if (field.key === 'admissionNo') row[field.label] = student.admissionNumber || '';
            if (field.key === 'studentName') row[field.label] = `${student.firstName} ${student.lastName || ''}`.trim();
            if (field.key === 'status') row[field.label] = attendanceRecords[student.id] || 'Present';
            if (field.key === 'date') row[field.label] = selectedDate;
            if (field.key === 'session') row[field.label] = selectedSession === 'FN' ? 'Forenoon' : 'Afternoon';
          });
          return row;
        });
      } else {
        const periodLabel = viewMode === 'weekly' ? 'Weekly' : viewMode === 'monthly' ? 'Monthly' : 'Term';
        fileName = `Attendance_${className}_${periodLabel}_Report.xlsx`;
        wsData = students.map((student) => {
          const stat = reportStats[student.id] || { present: 0, absent: 0, late: 0, total: 0 };
          const percentage = calcPercentage(stat);
          const row = {};
          availableFieldsList.forEach((field) => {
            if (!selectedFields[field.key]) return;
            if (field.key === 'admissionNo') row[field.label] = student.admissionNumber || '';
            if (field.key === 'studentName') row[field.label] = `${student.firstName} ${student.lastName || ''}`.trim();
            if (field.key === 'totalClasses') row[field.label] = stat.total;
            if (field.key === 'present') row[field.label] = stat.present;
            if (field.key === 'absent') row[field.label] = stat.absent;
            if (field.key === 'late') row[field.label] = stat.late;
            if (field.key === 'percentage') row[field.label] = percentage === null ? 'N/A' : `${percentage}%`;
          });
          return row;
        });
      }

      if (wsData.length === 0 || Object.keys(wsData[0]).length === 0) {
        toast.error('No data to export.');
        return;
      }

      const ws = XLSX.utils.json_to_sheet(wsData);
      const colWidths = Object.keys(wsData[0]).map((key) => ({
        wch: Math.max(key.length, ...wsData.map((row) => String(row[key] || '').length)) + 2
      }));
      ws['!cols'] = colWidths;

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Attendance');

      const rawName = exportFileName.trim() || fileName.replace(/\.xlsx$/i, '');
      const finalFileName = rawName.toLowerCase().endsWith('.xlsx') ? rawName : `${rawName}.xlsx`;

      XLSX.writeFile(wb, finalFileName);
      setShowExportModal(false);
      toast.success('Attendance exported successfully!');
    } catch (error) {
      console.error('[Attendance] Export error:', error);
      toast.error('Failed to export attendance.');
    }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'Present':
        return 'bg-green-100 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-800';
      case 'Absent':
        return 'bg-red-100 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800';
      case 'Late':
        return 'bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
      default:
        return 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-400 border-slate-200 dark:border-slate-700';
    }
  };

  if (scopeLoading) {
    return (
      <div className="flex justify-center items-center h-[60vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  if (!classId) {
    return (
      <div className="p-8 text-center text-slate-500 dark:text-slate-400">
        You must be assigned to a class to take attendance.
      </div>
    );
  }

  const filteredStudents = students.filter(
    (st) =>
      `${st.firstName || ''} ${st.lastName || ''}`.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (st.admissionNumber && st.admissionNumber.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto h-full flex flex-col min-w-0 w-full animate-fade-in-up pb-24">
      {/* Header Banner */}
      <div className="relative bg-gradient-to-br from-primary-600 to-indigo-700 rounded-3xl p-6 md:p-8 text-white overflow-hidden shadow-lg mb-8 shrink-0">
        <div className="relative z-10 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <div className="flex items-center gap-2 mb-2">
              {units && units.length > 1 ? (
                <select
                  value={unit?.key || ''}
                  onChange={(e) => setUnitKey(e.target.value)}
                  className="px-3 py-1.5 bg-white/20 hover:bg-white/30 backdrop-blur-md rounded-full text-xs font-bold uppercase tracking-wider text-white border border-white/30 cursor-pointer focus:outline-none focus:ring-2 focus:ring-white/50 transition-colors"
                  aria-label="Select Assigned Class"
                >
                  {units.map((u) => (
                    <option key={u.key} value={u.key} className="text-slate-900 bg-white dark:bg-slate-800 dark:text-white">
                      {u.label}
                      {(u.rawSection ? u.rawSection.canMarkAttendance : u.rawClass?.canMarkAttendance) === false ? ' (View only)' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="px-3 py-1 bg-white/20 backdrop-blur-md rounded-full text-xs font-bold uppercase tracking-wider">
                  {scopeLabel || (classDetails ? `${classDetails.name || ''} ${classDetails.section || ''}`.trim() : 'Class Attendance')}
                </span>
              )}
              {viewMode === 'daily' && (
                <>
                  {daySessionStatus.fn && daySessionStatus.an ? (
                    <span className="px-3 py-1 bg-emerald-500/20 text-emerald-200 border border-emerald-400/40 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-sm">
                      <CheckCircle2 size={13} className="text-emerald-300" />
                      FN & AN Marked
                    </span>
                  ) : daySessionStatus.fn ? (
                    <span className="px-3 py-1 bg-sky-500/20 text-sky-200 border border-sky-400/40 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-sm">
                      <CheckCircle2 size={13} className="text-sky-300" />
                      FN Marked {selectedSession === 'AN' && '(AN Pending)'}
                    </span>
                  ) : daySessionStatus.an ? (
                    <span className="px-3 py-1 bg-sky-500/20 text-sky-200 border border-sky-400/40 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-sm">
                      <CheckCircle2 size={13} className="text-sky-300" />
                      AN Marked {selectedSession === 'FN' && '(FN Pending)'}
                    </span>
                  ) : (
                    <span className="px-3 py-1 bg-white/10 text-white/80 border border-white/20 rounded-full text-xs font-bold flex items-center gap-1.5">
                      Not Marked
                    </span>
                  )}
                </>
              )}
            </div>
            <h1 className="text-3xl md:text-4xl font-extrabold tracking-tight">Daily Attendance</h1>
            <p className="text-primary-100 mt-1">
              {(() => {
                const sessionLabel = selectedSession === 'FN' ? 'Forenoon' : 'Afternoon';
                if (daySessionStatus.fn && daySessionStatus.an) {
                  return `Attendance marked for ${selectedDate} (Forenoon & Afternoon)`;
                }
                const selectedMarked = selectedSession === 'FN' ? daySessionStatus.fn : daySessionStatus.an;
                if (isSubjectTeacherViewOnly) {
                  return selectedMarked
                    ? `Attendance marked for ${selectedDate} (${sessionLabel})`
                    : `Viewing student attendance for ${selectedDate} (${sessionLabel})`;
                }
                return selectedMarked
                  ? `Attendance marked for ${selectedDate} (${sessionLabel})`
                  : `Mark student attendance for ${selectedDate} (${sessionLabel})`;
              })()}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleRefresh}
              disabled={refreshing}
              className="px-4 py-2.5 bg-white/10 hover:bg-white/20 text-white rounded-xl font-bold text-sm transition-all flex items-center gap-2"
              title="Refresh attendance data"
            >
              <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              onClick={() => setShowExportModal(true)}
              className="px-4 py-2.5 bg-white text-primary-700 hover:bg-primary-50 rounded-xl font-bold text-sm shadow-sm transition-all flex items-center gap-2"
            >
              <LuFileDown size={18} />
              Export
            </button>
          </div>
        </div>
      </div>

      {/* Control Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm mb-6 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
          {/* View Mode Switcher */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
            {['daily', 'weekly', 'monthly', 'term'].map((mode) => (
              <button
                key={mode}
                onClick={() => setViewMode(mode)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize transition-all ${viewMode === mode
                  ? 'bg-white dark:bg-slate-700 text-primary-600 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                  }`}
              >
                {mode}
              </button>
            ))}
          </div>

          {viewMode === 'daily' && (
            <>
              {/* Date Picker */}
              <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700">
                <CalendarIcon size={16} className="text-slate-500" />
                <input
                  type="date"
                  min={minDate}
                  max={today}
                  value={selectedDate}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (!next || (minDate && next < minDate)) return;
                    setSelectedDate(next);
                  }}
                  className="bg-transparent border-none text-xs font-bold text-slate-700 dark:text-slate-200 focus:outline-none"
                />
              </div>

              {/* Session Switcher */}
              <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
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
            </>
          )}
        </div>

        {/* Search Input */}
        <div className="w-full lg:w-72">
          <input
            type="text"
            placeholder="Search student by name or ADM..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-primary-500 outline-none"
          />
        </div>
      </div>

      {/* View-only notice for subject teachers */}
      {isSubjectTeacherViewOnly && (
        <div className="flex items-center gap-2 p-3 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-sky-800 dark:text-sky-200 rounded-xl mb-6">
          <AlertCircle size={20} className="shrink-0 text-sky-600" />
          <div>
            <p className="font-bold text-sm">View only</p>
            <p className="text-xs text-sky-700 dark:text-sky-300">
              You teach subjects in this class but are not its class teacher. Only the class teacher can mark or edit attendance.
            </p>
          </div>
        </div>
      )}

      {/* Amber Cutoff Warning Banner */}
      {viewMode === 'daily' && selectedSession !== 'AN' && isPastCutoff && !hasExistingRecord && !isSubjectTeacherViewOnly && (
        <div className="flex items-center gap-2 p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 rounded-xl mb-6">
          <AlertCircle size={20} className="shrink-0 text-amber-600" />
          <div>
            <p className="font-bold text-sm">Attendance not marked — past cutoff ({cutoffTime})</p>
            <p className="text-xs text-amber-700 dark:text-amber-300">Unrecorded students will default to Late status unless marked otherwise.</p>
          </div>
        </div>
      )}

      {/* Main Roster / Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden flex-1">
        {loading ? (
          <div className="p-12 text-center text-slate-500 dark:text-slate-400 font-semibold">
            Loading attendance data...
          </div>
        ) : filteredStudents.length === 0 ? (
          <div className="p-12 text-center text-slate-500 dark:text-slate-400">
            <Users size={48} className="mx-auto text-slate-300 dark:text-slate-600 mb-4" />
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">No students found</h3>
            <p className="text-xs text-slate-400 mt-1">No active students registered for this class.</p>
          </div>
        ) : viewMode === 'daily' ? (
          <div>
            {canMarkAttendance && selectedStudentIds.length > 0 && (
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
                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-green-100 hover:bg-green-200 text-green-700 dark:bg-green-950/60 dark:hover:bg-green-900/80 dark:text-green-300 border border-green-200 dark:border-green-800 flex items-center gap-1.5 transition-all shadow-sm"
                  >
                    <CheckCircle2 size={13} />
                    Present
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkStatusChange('Absent')}
                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-red-100 hover:bg-red-200 text-red-700 dark:bg-red-950/60 dark:hover:bg-red-900/80 dark:text-red-300 border border-red-200 dark:border-red-800 flex items-center gap-1.5 transition-all shadow-sm"
                  >
                    <XCircle size={13} />
                    Absent
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkStatusChange('Late')}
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
                    <th className="p-4 pl-6">ADM No</th>
                    <th className="p-4">
                      <div className="flex items-center gap-3">
                        {!isSubjectTeacherViewOnly && (
                          <input
                            type="checkbox"
                            checked={filteredStudents.length > 0 && filteredStudents.every((s) => selectedStudentIds.includes(s.id))}
                            ref={(el) => {
                              if (el) {
                                const isAll = filteredStudents.length > 0 && filteredStudents.every((s) => selectedStudentIds.includes(s.id));
                                const isSome = filteredStudents.some((s) => selectedStudentIds.includes(s.id));
                                el.indeterminate = isSome && !isAll;
                              }
                            }}
                            onChange={() => handleToggleSelectAll(filteredStudents)}
                            disabled={!canMarkAttendance}
                            aria-label="Select all students"
                            className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-primary-600 focus:ring-primary-500 cursor-pointer"
                          />
                        )}
                        <span>Student Name</span>
                      </div>
                    </th>
                    <th className="p-4 text-center">Status</th>
                    {!isSubjectTeacherViewOnly && <th className="p-4 pr-6 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredStudents.map((student) => {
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
                        <td className="p-4 pl-6 text-xs font-bold text-slate-500 dark:text-slate-400">
                          {student.admissionNumber || 'N/A'}
                        </td>
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            {!isSubjectTeacherViewOnly && (
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleSelectStudent(student.id)}
                                disabled={!canMarkAttendance}
                                aria-label={`Select ${student.firstName} ${student.lastName || ''}`}
                                className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-primary-600 focus:ring-primary-500 cursor-pointer"
                              />
                            )}
                            <div>
                              <p className="font-bold text-slate-900 dark:text-white text-sm">
                                {student.firstName} {student.lastName || ''}
                              </p>
                              {student.rollNumber && (
                                <span className="text-xs font-semibold text-slate-400">Roll: {student.rollNumber}</span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="p-4 text-center">
                          <span
                            className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold border ${getStatusColor(
                              currentStatus
                            )}`}
                          >
                            {currentStatus === 'Present' && <CheckCircle2 size={12} />}
                            {currentStatus === 'Absent' && <XCircle size={12} />}
                            {currentStatus === 'Late' && <AlertCircle size={12} />}
                            {currentStatus || 'Unmarked'}
                          </span>
                        </td>
                        {!isSubjectTeacherViewOnly && (
                          <td className="p-4 pr-6 text-right">
                            <div className="inline-flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                              {['Present', 'Absent', 'Late'].map((status) => (
                                <button
                                  key={status}
                                  onClick={() => handleStatusChange(student.id, status)}
                                  disabled={!canMarkAttendance}
                                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${currentStatus === status
                                    ? `${getStatusColor(status)} shadow-sm font-extrabold`
                                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                                    }`}
                                >
                                  {status}
                                </button>
                              ))}
                            </div>
                          </td>
                        )}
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
                <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="p-4 pl-6">ADM No</th>
                  <th className="p-4">Student Name</th>
                  <th className="p-4 text-center">Total Sessions</th>
                  <th className="p-4 text-center text-green-600">Present</th>
                  <th className="p-4 text-center text-red-600">Absent</th>
                  <th className="p-4 text-center text-amber-600">Late</th>
                  <th className="p-4 pr-6 text-right">Attendance %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredStudents.map((student) => {
                  const stat = reportStats[student.id] || { present: 0, absent: 0, late: 0, total: 0 };
                  const percentage = calcPercentage(stat);
                  return (
                    <tr key={student.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/50 transition-colors">
                      <td className="p-4 pl-6 text-xs font-bold text-slate-500 dark:text-slate-400">
                        {student.admissionNumber || 'N/A'}
                      </td>
                      <td className="p-4 font-bold text-slate-900 dark:text-white text-sm">
                        {student.firstName} {student.lastName || ''}
                      </td>
                      <td className="p-4 text-center text-xs font-bold text-slate-700 dark:text-slate-300">{stat.total}</td>
                      <td className="p-4 text-center text-xs font-bold text-green-600">{stat.present}</td>
                      <td className="p-4 text-center text-xs font-bold text-red-600">{stat.absent}</td>
                      <td className="p-4 text-center text-xs font-bold text-amber-600">{stat.late}</td>
                      <td className="p-4 pr-6 text-right">
                        <span className="font-extrabold text-xs px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white">
                          {percentage === null ? 'N/A' : `${percentage}%`}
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

      {/* Spacer so the floating save bar never covers the last student rows */}
      {viewMode === 'daily' && !isSubjectTeacherViewOnly && <div aria-hidden="true" className="h-32 shrink-0" />}

      {/* Floating Save Footer for Daily Mode (hidden for subject teachers: view-only) */}
      {viewMode === 'daily' && !isSubjectTeacherViewOnly && (
        <div className="fixed bottom-6 left-1/2 transform -translate-x-1/2 z-40 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-4 flex items-center gap-4 max-w-xl w-full">
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
              {students.length} Students in Roster ({Object.keys(attendanceRecords).filter(k => !!attendanceRecords[k]).length} Marked)
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {!canMarkAttendance
                ? 'View only - you do not have permission to modify attendance'
                : hasExistingRecord ? 'Editing existing attendance session' : 'Creating new attendance session'}
            </p>
          </div>
          {successMsg && (
            <span className="text-xs font-bold text-emerald-600 animate-fade-in">{successMsg}</span>
          )}
          {canMarkAttendance && (
            <button
              onClick={handleSave}
              disabled={saving || students.length === 0}
              className="px-6 py-2.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white font-bold text-sm rounded-xl transition-all shadow-md flex items-center gap-2 shrink-0"
            >
              <Save size={16} />
              {saving ? 'Saving...' : 'Save Attendance'}
            </button>
          )}
        </div>
      )}

      {/* Export Modal */}
      {showExportModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-lg p-6 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="flex justify-between items-center mb-6">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">Export Attendance Report</h3>
              <button
                onClick={() => setShowExportModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-white transition-colors"
              >
                <LuX size={20} />
              </button>
            </div>

            <div className="space-y-4 mb-6">
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">Custom File Name (Optional)</label>
                <input
                  type="text"
                  placeholder="e.g. Class_5A_Attendance"
                  value={exportFileName}
                  onChange={(e) => setExportFileName(e.target.value)}
                  className="w-full px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold focus:ring-2 focus:ring-primary-500 outline-none"
                />
              </div>

              <div>
                <div className="flex justify-between items-center mb-2">
                  <label className="block text-xs font-bold text-slate-500">Select Columns to Export</label>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleSelectAll(true)}
                      className="text-xs text-primary-600 font-bold hover:underline"
                    >
                      All
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      onClick={() => handleSelectAll(false)}
                      className="text-xs text-slate-400 font-bold hover:underline"
                    >
                      None
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 bg-slate-50 dark:bg-slate-800 p-3 rounded-xl">
                  {availableFieldsList.map((f) => (
                    <label key={f.key} className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!!selectedFields[f.key]}
                        onChange={() => handleFieldToggle(f.key)}
                        className="rounded text-primary-600 focus:ring-primary-500"
                      />
                      <span>{f.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowExportModal(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleExport}
                className="px-5 py-2 text-xs font-bold bg-primary-600 hover:bg-primary-700 text-white rounded-xl shadow-md transition-all flex items-center gap-2"
              >
                <LuFileDown size={16} />
                Download Excel (.xlsx)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}