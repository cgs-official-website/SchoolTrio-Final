import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { getInvoiceStats } from '../../api/invoices';
import { notificationsApi } from '../../api/notifications';
import { calendarApi } from '../../api/calendar';
import { getSchoolSettings, updateSchoolSettings } from '../../api/settings';
import { listStudents } from '../../api/students';
import { listStaff } from '../../api/staff';
import { listClasses } from '../../api/classes';
import { listNotices } from '../../api/notices';
import { listPayroll } from '../../api/hr-payroll';
import usePermissions from '../../hooks/usePermissions';
import { useAcademicYear } from '../../context/AcademicYearContext';
import { getUpcomingYearSummary } from '../../api/dashboard';

import ConfirmModal from '../../components/ConfirmModal';
import TodayAttendanceCard from './TodayAttendanceCard';
import toast from 'react-hot-toast';
import {
  LuUsers as Users,
  LuGraduationCap as GraduationCap,
  LuBookOpen as BookOpen,
  LuBell as Bell,
  LuTrendingUp as TrendingUp,
  LuWallet as Wallet,
  LuCalendarDays as Calendar,
  LuZap as Zap,
  LuBriefcase as Briefcase,
  LuUser as User,
  LuCheck as Check,
  LuCopy as Copy,
  LuTrash2 as Trash2,
  LuCircleAlert as AlertCircle
} from 'react-icons/lu';
import {
  FiSettings as Settings,
  FiX as X,
  FiSave as Save,
  FiLink as LinkIcon,
  FiBarChart2 as BarChart2,
  FiUserPlus as UserPlus,
  FiEdit as FileEdit,
  FiCheckSquare as ClipboardCheck
} from 'react-icons/fi';

export default function AdminOverview() {
  const { userProfile } = useAuth();
  const navigate = useNavigate();
  const schoolId = userProfile?.schoolId;

  const { canRead, isUnrestricted, loading: permissionsLoading } = usePermissions();

  const hasModule = useCallback((moduleKey) => {
    const roleLower = String(userProfile?.role || '').toLowerCase();
    const systemRoleLower = String(userProfile?.systemRole || '').toLowerCase();
    if (
      roleLower === 'superadmin' ||
      roleLower === 'admin' ||
      roleLower === 'school_admin' ||
      systemRoleLower === 'school_admin' ||
      systemRoleLower === 'admin' ||
      isUnrestricted
    ) {
      return true;
    }
    return Boolean(canRead(moduleKey));
  }, [userProfile?.role, userProfile?.systemRole, isUnrestricted, canRead]);

  const [stats, setStats] = useState({
    students: 0,
    staff: 0,
    classes: 0,
    notices: 0
  });

  const [systemStatus, setSystemStatus] = useState({
    feeCollectedPct: 0,
    feesActive: false,
    payrollProcessed: false,
    payrollActive: false,
    activeEvents: 0
  });

  const [recentNotices, setRecentNotices] = useState([]);
  const [loading, setLoading] = useState(true);

  const [pendingAttendanceAlerts, setPendingAttendanceAlerts] = useState([]);
  const [isInviteDropdownOpen, setIsInviteDropdownOpen] = useState(false);
  const [copiedRole, setCopiedRole] = useState(null);
  const dropdownRef = useRef(null);
  const [isCleaningAudio, setIsCleaningAudio] = useState(false);
  const [confirmModal, setConfirmModal] = useState({ isOpen: false, onConfirm: null, message: '', title: '' });

  // Upcoming academic year: all numbers come from that year's own records.
  // For the current (and past) years `upcomingYear` is null and nothing below changes.
  const { selected: selectedYear, current: currentYear } = useAcademicYear();
  const upcomingYear = selectedYear && currentYear && selectedYear.startDate > currenhhtYear.startDate ? selectedYear : null;
  const upcomingYearId = upcomingYear?.id || null;
  const [yearSummary, setYearSummary] = useState({ yearId: null, data: null });

  // Customization State
  const defaultConfig = {
    metrics: { students: true, staff: true, classes: true, notices: true, fees: true, payroll: true, calendar: true },
    widgets: { recentNotices: true, systemStatus: true, quickActions: true, attendanceSummary: true }
  };
  const [config, setConfig] = useState(defaultConfig);
  const [isConfigModalOpen, setIsConfigModalOpen] = useState(false);
  const [tempConfig, setTempConfig] = useState(defaultConfig);
  const [savingConfig, setSavingConfig] = useState(false);

  useEffect(() => {
    function handleClickOutside(event) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsInviteDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleCopyLink = (role) => {
    const link = `${window.location.origin}/register/${role}/${schoolId}`;
    navigator.clipboard.writeText(link);
    setCopiedRole(role);
    setTimeout(() => {
      setCopiedRole(null);
      setIsInviteDropdownOpen(false);
    }, 2000);
  };

  // Fetch dashboard config
  useEffect(() => {
    const fetchConfig = async () => {
      if (userProfile?.schoolId || userProfile?.uid) {
        try {
          const res = await getSchoolSettings();
          const savedConfig = res?.data?.customData?.dashboardConfig || res?.customData?.dashboardConfig;
          if (savedConfig) {
            // Merge with default config to ensure new keys aren't missing
            const mergedConfig = {
              metrics: { ...defaultConfig.metrics, ...(savedConfig.metrics || {}) },
              widgets: { ...defaultConfig.widgets, ...(savedConfig.widgets || {}) }
            };
            setConfig(mergedConfig);
            setTempConfig(mergedConfig);
          }
        } catch (error) {
          console.error("Error fetching config:", error);
        }
      }
    };
    fetchConfig();
  }, [userProfile]);

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      await updateSchoolSettings({
        customData: {
          dashboardConfig: tempConfig
        }
      });
      setConfig(tempConfig);
      setIsConfigModalOpen(false);
    } catch (error) {
      console.error("Error saving config:", error);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDismissAlert = async (alertId) => {
    try {
      await notificationsApi.markNotificationRead(alertId);
      setPendingAttendanceAlerts(prev => prev.filter(a => a.id !== alertId));
      toast.success("Alert dismissed successfully");
    } catch (error) {
      console.error("Error dismissing alert:", error);
      toast.error("Failed to dismiss alert");
    }
  };

  // Targeted Fetch Callbacks for Live Synchronization
  const fetchStudentsCount = useCallback(async () => {
    if (!schoolId || !hasModule('students')) return;
    try {
      const res = await listStudents({ limit: 1 });
      const count = Number(res?.pagination?.total ?? (Array.isArray(res?.data) ? res.data.length : 0));
      setStats(prev => ({ ...prev, students: count }));
    } catch (err) {
      console.error('[AdminOverview] Error fetching students count:', err);
    }
  }, [schoolId, hasModule]);

  const fetchStaffCount = useCallback(async () => {
    if (!schoolId || !hasModule('staff')) return;
    try {
      const res = await listStaff({ limit: 1 });
      const count = Number(res?.pagination?.total ?? (Array.isArray(res?.data) ? res.data.length : 0));
      setStats(prev => ({ ...prev, staff: count }));
    } catch (err) {
      console.error('[AdminOverview] Error fetching staff count:', err);
    }
  }, [schoolId, hasModule]);

  const fetchClassesCount = useCallback(async () => {
    if (!schoolId || !hasModule('classes')) return;
    try {
      const res = await listClasses({ limit: 100 });
      const classesData = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      const totalActiveClasses = classesData.reduce((acc, c) => {
        if (Array.isArray(c.sections) && c.sections.length > 0) {
          return acc + c.sections.length;
        }
        return acc + 1;
      }, 0);
      setStats(prev => ({ ...prev, classes: totalActiveClasses }));
    } catch (err) {
      console.error('[AdminOverview] Error fetching classes count:', err);
    }
  }, [schoolId, hasModule]);

  const fetchNoticesData = useCallback(async () => {
    if (!schoolId || !hasModule('noticeboard')) return;
    try {
      const res = await listNotices({ limit: 10 });
      const noticesData = Array.isArray(res?.data) ? res.data : [];
      setStats(prev => ({ ...prev, notices: noticesData.length }));
      setRecentNotices(noticesData.slice(0, 3));
    } catch (err) {
      console.error('[AdminOverview] Error fetching notices data:', err);
    }
  }, [schoolId, hasModule]);

  const fetchPayrollStats = useCallback(async () => {
    if (!schoolId || !hasModule('hr-payroll')) return;
    try {
      const res = await listPayroll({ limit: 50 });
      const payrollData = Array.isArray(res?.data) ? res.data : [];
      const currentMonth = new Date().toLocaleString('default', { month: 'long', year: 'numeric' });
      const isProcessed = payrollData.some(p => p.month === currentMonth || p.period === currentMonth);
      setSystemStatus(prev => ({
        ...prev,
        payrollProcessed: isProcessed,
        payrollActive: payrollData.length > 0
      }));
    } catch (err) {
      console.error('[AdminOverview] Error fetching payroll stats:', err);
    }
  }, [schoolId, hasModule]);

  const fetchInvoiceStats = useCallback(async () => {
    if (!schoolId || !hasModule('fees')) return;
    try {
      const res = await getInvoiceStats();
      const statsData = res?.data || res || {};
      const expected = Number(statsData.totalExpected ?? statsData.expected ?? 0);
      const collected = Number(statsData.collectedAmount ?? statsData.collected ?? 0);
      const outstanding = Number(statsData.outstandingAmount ?? statsData.outstanding ?? 0);
      const pct = Number(statsData.collectionPercentage ?? statsData.feeCollectedPct) || (expected > 0 ? Math.round((collected / expected) * 100) : 0);
      const hasFees = expected > 0 || collected > 0 || outstanding > 0;
      setSystemStatus(prev => ({ ...prev, feeCollectedPct: pct, feesActive: hasFees }));
    } catch (err) {
      console.error('[AdminOverview] Error fetching invoice stats:', err);
    }
  }, [schoolId, hasModule]);

  const fetchAttendanceAlerts = useCallback(async () => {
    if (!schoolId || !hasModule('attendance')) return;
    try {
      const res = await notificationsApi.listNotifications({
        type: 'attendance_pending',
        unread: true,
        limit: 50
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      list.sort((a, b) => {
        const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return dateB - dateA;
      });
      setPendingAttendanceAlerts(list);
    } catch (error) {
      console.error('[AdminOverview] Error fetching pending attendance alerts from REST:', error);
    }
  }, [schoolId, hasModule]);

  const fetchCalendarEvents = useCallback(async () => {
    if (!schoolId || !hasModule('calendar')) return;
    try {
      const todayStr = new Date().toISOString().split('T')[0];
      const res = await calendarApi.listEvents({ startDate: todayStr });
      const list = Array.isArray(res?.data) ? res.data : [];
      setSystemStatus(prev => ({ ...prev, activeEvents: list.length }));
    } catch (error) {
      console.error('[AdminOverview] Error fetching calendar events from REST:', error);
    }
  }, [schoolId, hasModule]);

  // Initial load - scoped strictly to permitted modules
  useEffect(() => {
    if (!schoolId || permissionsLoading) return;

    let isMounted = true;
    setLoading(true);

    const tasks = [];
    if (hasModule('students')) tasks.push(fetchStudentsCount());
    if (hasModule('staff')) tasks.push(fetchStaffCount());
    if (hasModule('classes')) tasks.push(fetchClassesCount());
    if (hasModule('noticeboard')) tasks.push(fetchNoticesData());
    if (hasModule('hr-payroll')) tasks.push(fetchPayrollStats());
    if (hasModule('fees')) tasks.push(fetchInvoiceStats());
    if (hasModule('attendance')) tasks.push(fetchAttendanceAlerts());
    if (hasModule('calendar')) tasks.push(fetchCalendarEvents());

    Promise.allSettled(tasks).finally(() => {
      if (isMounted) {
        setLoading(false);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [
    schoolId,
    permissionsLoading,
    hasModule,
    fetchStudentsCount,
    fetchStaffCount,
    fetchClassesCount,
    fetchNoticesData,
    fetchPayrollStats,
    fetchInvoiceStats,
    fetchAttendanceAlerts,
    fetchCalendarEvents
  ]);

  useLiveDataRefresh(fetchStudentsCount, [fetchStudentsCount], 'students');
  useLiveDataRefresh(fetchStaffCount, [fetchStaffCount], 'staff');
  useLiveDataRefresh(fetchClassesCount, [fetchClassesCount], 'classes');
  useLiveDataRefresh(fetchNoticesData, [fetchNoticesData], 'notices');
  useLiveDataRefresh(fetchCalendarEvents, [fetchCalendarEvents], 'calendar');
  useLiveDataRefresh(fetchInvoiceStats, [fetchInvoiceStats], ['fees', 'invoices']);
  useLiveDataRefresh(fetchAttendanceAlerts, [fetchAttendanceAlerts], 'attendance');
  useLiveDataRefresh(fetchPayrollStats, [fetchPayrollStats], 'payroll');

  const fetchUpcomingSummary = useCallback(async () => {
    if (!schoolId || !upcomingYearId) return;
    try {
      const res = await getUpcomingYearSummary(upcomingYearId);
      setYearSummary({ yearId: upcomingYearId, data: res?.data || null });
    } catch (err) {
      console.error('[AdminOverview] Error fetching upcoming year summary:', err);
      toast.error(err?.message || 'Failed to load upcoming year details');
      setYearSummary({ yearId: upcomingYearId, data: null });
    }
  }, [schoolId, upcomingYearId]);

  useEffect(() => {
    fetchUpcomingSummary();
  }, [fetchUpcomingSummary]);

  useLiveDataRefresh(fetchUpcomingSummary, [fetchUpcomingSummary]);

  if (loading || (upcomingYearId && yearSummary.yearId !== upcomingYearId)) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-amber-500 border-t-transparent"></div>
      </div>
    );
  }

  const summary = upcomingYear ? yearSummary.data : null;
  const viewStatus = upcomingYear
    ? {
      feeCollectedPct: Math.round(summary?.fees?.collectionPercentage || 0),
      feesActive: (summary?.fees?.totalExpected || 0) > 0,
      payrollProcessed: (summary?.payroll?.months?.length || 0) > 0,
      payrollActive: (summary?.payroll?.months?.length || 0) > 0,
      activeEvents: summary?.calendar?.total || 0
    }
    : systemStatus;
  const viewNotices = upcomingYear ? summary?.notices?.recent || [] : recentNotices;
  const viewAlerts = upcomingYear ? [] : pendingAttendanceAlerts;

  const allStatCards = [
    {
      id: 'students',
      moduleKey: 'students',
      title: "Total Students",
      value: stats.students,
      icon: <GraduationCap className="h-6 w-6 text-blue-600" />,
      bg: "bg-blue-50",
      trend: "+12% from last month"
    },
    {
      id: 'staff',
      moduleKey: 'staff',
      title: "Teaching Staff",
      value: stats.staff,
      icon: <Users className="h-6 w-6 text-purple-600" />,
      bg: "bg-purple-50",
      trend: "+2 new this month"
    },
    {
      id: 'classes',
      moduleKey: 'classes',
      title: "Active Classes",
      value: stats.classes,
      icon: <BookOpen className="h-6 w-6 text-green-600" />,
      bg: "bg-green-50",
      trend: "Across all sections"
    },
    {
      id: 'notices',
      moduleKey: 'noticeboard',
      title: "School Notices",
      value: stats.notices,
      icon: <Bell className="h-6 w-6 text-amber-600" />,
      bg: "bg-amber-50",
      trend: `${recentNotices.length} new this week`
    },
    {
      id: 'fees',
      moduleKey: 'fees',
      title: "Fee Collection",
      value: `${viewStatus.feeCollectedPct}%`,
      icon: <Wallet className="h-6 w-6 text-emerald-600" />,
      bg: "bg-emerald-50",
      trend: viewStatus.feesActive ? 'Active invoices' : 'No invoices'
    },
    {
      id: 'payroll',
      moduleKey: 'hr-payroll',
      title: "Payroll Status",
      value: viewStatus.payrollProcessed ? 'Processed' : 'Pending',
      icon: <Briefcase className="h-6 w-6 text-indigo-600" />,
      bg: "bg-indigo-50",
      trend: viewStatus.payrollActive ? 'Payroll active' : 'No records'
    },
    {
      id: 'calendar',
      moduleKey: 'calendar',
      title: "Upcoming Events",
      value: viewStatus.activeEvents,
      icon: <Calendar className="h-6 w-6 text-cyan-600" />,
      bg: "bg-cyan-50",
      trend: `${viewStatus.activeEvents} scheduled event${viewStatus.activeEvents !== 1 ? 's' : ''}`
    }
  ];

  // Same cards, filled with the upcoming year's real values.
  const upcomingCardData = summary && {
    students: summary.students && {
      value: summary.students.total,
      trend: summary.students.awaitingConfirmation > 0
        ? `${summary.students.awaitingConfirmation} awaiting promotion confirmation`
        : `Enrolled for ${upcomingYear.label}`
    },
    staff: summary.staff && {
      value: summary.staff.total,
      trend: summary.staff.awaitingDecision > 0
        ? `${summary.staff.awaitingDecision} awaiting year decision`
        : `Confirmed for ${upcomingYear.label}`
    },
    classes: summary.classes && { value: summary.classes.total, trend: 'Across all sections' },
    notices: summary.notices && { value: summary.notices.total, trend: `Posted in ${upcomingYear.label}` }
  };
  const cardsForYear = upcomingYear
    ? allStatCards.map(card => ({
      ...card,
      ...(summary ? upcomingCardData[card.id] : { value: '-', trend: 'Could not load' })
    }))
    : allStatCards;

  const visibleStatCards = cardsForYear.filter(card => {
    if (!hasModule(card.moduleKey)) return false;
    return config.metrics[card.id] !== false;
  });

  return (
    <div className="p-8 max-w-7xl mx-auto pb-24">
      <div className="space-y-6 animate-fade-in-up">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-slate-900 dark:text-white">Dashboard Overview</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{upcomingYear ? `Showing information for academic year ${upcomingYear.label}.` : "Welcome back, here's what's happening at your school today."}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">

            <button
              onClick={() => setIsConfigModalOpen(true)}
              className="flex items-center gap-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 px-5 py-2.5 rounded-xl shadow-sm font-semibold transition-all active:scale-[0.98]"
            >
              <Settings size={18} />
              Customize
            </button>

            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setIsInviteDropdownOpen(!isInviteDropdownOpen)}
                className="flex items-center gap-2 bg-primary-600 hover:bg-primary-700 text-white px-5 py-2.5 rounded-xl shadow-sm font-semibold transition-all active:scale-[0.98]"
              >
                <Zap size={18} />
                Generate Invite Links
              </button>

              {isInviteDropdownOpen && (
                <div className="absolute right-0 mt-2 w-56 bg-white dark:bg-slate-900 rounded-xl shadow-lg border border-slate-100 dark:border-slate-800 p-2 z-50">
                  <div className="flex flex-col space-y-1">
                    <button onClick={() => handleCopyLink('teacher')} className="flex items-center justify-between w-full px-3 py-2.5 text-left text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-cyan-600 rounded-lg transition-colors group">
                      <div className="flex items-center gap-3">
                        <Users size={18} className="text-cyan-600 group-hover:scale-110 transition-transform" />
                        Teacher Link
                      </div>
                      {copiedRole === 'teacher' ? <Check size={16} className="text-primary-500" /> : <Copy size={16} className="text-slate-300 opacity-0 group-hover:opacity-100 transition-opacity" />}
                    </button>
                    <button onClick={() => handleCopyLink('parent')} className="flex items-center justify-between w-full px-3 py-2.5 text-left text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-amber-600 rounded-lg transition-colors group">
                      <div className="flex items-center gap-3">
                        <User size={18} className="text-amber-600 group-hover:scale-110 transition-transform" />
                        Parent Link
                      </div>
                      {copiedRole === 'parent' ? <Check size={16} className="text-primary-500" /> : <Copy size={16} className="text-slate-300 opacity-0 group-hover:opacity-100 transition-opacity" />}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="hidden sm:flex items-center gap-2 rounded-lg bg-white dark:bg-slate-900 px-4 py-2.5 shadow-sm border border-slate-200 dark:border-slate-700">
              <Calendar className="h-5 w-5 text-slate-400 dark:text-slate-300" />
              <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                {new Date().toLocaleDateString('en-GB')}
              </span>
            </div>
          </div>
        </div>

        {/* Metrics Grid */}
        {visibleStatCards.length > 0 && (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {visibleStatCards.map((stat, idx) => (
              <div key={idx} className="overflow-hidden rounded-xl bg-white dark:bg-slate-900 p-6 shadow-sm border border-slate-200 dark:border-slate-700 transition-all hover:shadow-md hover:-translate-y-1">
                <div className="flex items-center gap-4">
                  <div className={`flex h-12 w-12 items-center justify-center rounded-lg ${stat.bg}`}>
                    {stat.icon}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-slate-500 dark:text-slate-400">{stat.title}</p>
                    <p className="text-2xl font-bold text-slate-900 dark:text-white">{stat.value}</p>
                  </div>
                </div>
                <div className="mt-4 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-500" />
                  <span>{stat.trend}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
          {/* Pending Attendance Alerts */}
          {viewAlerts.length > 0 && hasModule('attendance') && (
            <div className="col-span-1 rounded-xl bg-white dark:bg-slate-900 shadow-sm border border-red-200 overflow-hidden">
              <div className="border-b border-red-100 px-6 py-4 bg-red-50/55 flex items-center justify-between">
                <h2 className="text-base font-bold text-red-800 flex items-center gap-2">
                  <AlertCircle className="text-red-600" size={20} /> Pending Attendance
                </h2>
                <span className="bg-red-100 text-red-800 text-xs px-2.5 py-0.5 rounded-full font-black">
                  {viewAlerts.length}
                </span>
              </div>
              <div className="p-6 space-y-4 max-h-[380px] overflow-y-auto divide-y divide-slate-50">
                {viewAlerts.map((alert) => (
                  <div key={alert.id} className="flex items-start justify-between gap-4 pt-3 first:pt-0">
                    <div>
                      <p className="font-bold text-slate-800 dark:text-slate-100 text-sm">{alert.message}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        Cutoff Date: <span className="font-semibold text-slate-700 dark:text-slate-200">{alert.date}</span>
                      </p>
                    </div>
                    <button
                      onClick={() => handleDismissAlert(alert.id)}
                      className="text-xs font-bold text-slate-500 dark:text-slate-400 hover:text-red-600 hover:bg-red-50/80 px-2 py-1 rounded-lg transition-colors shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recent Notices */}
          {config.widgets.recentNotices !== false && hasModule('noticeboard') && (
            <div className="col-span-1 rounded-xl bg-white dark:bg-slate-900 shadow-sm border border-slate-200 dark:border-slate-700">
              <div className="border-b border-slate-100 dark:border-slate-800 px-6 py-4">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">Recent Notices</h2>
              </div>
              <div className="p-6">
                {viewNotices.length > 0 ? (
                  <div className="space-y-4">
                    {viewNotices.map((notice) => (
                      <div key={notice.id} className="group relative flex gap-4 rounded-xl border border-slate-100 dark:border-slate-800 p-4 transition-all hover:bg-slate-50 dark:hover:bg-slate-800">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                          <Bell className="h-5 w-5" />
                        </div>
                        <div>
                          <h3 className="font-medium text-slate-900 dark:text-white">{notice.title}</h3>
                          <p className="mt-1 line-clamp-2 text-sm text-slate-500 dark:text-slate-400">{notice.content}</p>
                          <p className="mt-2 text-xs font-medium text-slate-400 dark:text-slate-300">
                            {(() => {
                              const d = new Date(notice.createdAt || notice.date);
                              return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
                            })()} • {(() => {
                              const aud = String(notice.audience || notice.targetAudience || 'all').replace('_', ' & ');
                              return aud.charAt(0).toUpperCase() + aud.slice(1);
                            })()}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center py-8 text-center">
                    <div className="mb-3 rounded-full bg-slate-50 dark:bg-slate-800 p-3">
                      <Bell className="h-6 w-6 text-slate-400 dark:text-slate-300" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 dark:text-white">{upcomingYear ? `No notices for ${upcomingYear.label} yet` : 'No notices yet'}</h3>
                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Create a notice to keep everyone informed.</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quick Actions / Status */}
          {config.widgets.systemStatus !== false && (
            <div className="col-span-1 rounded-xl bg-gradient-to-br from-slate-900 to-slate-800 p-6 text-white shadow-md">
              <h2 className="text-lg font-semibold text-white">System Status</h2>
              <p className="mt-1 text-sm text-slate-300">All modules running smoothly</p>

              <div className="mt-8 space-y-4">
                {hasModule('fees') && (
                  <div className="rounded-lg bg-white/10 p-4 backdrop-blur-sm">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <Wallet className="h-5 w-5 text-amber-400" />
                        <span className="font-medium">Fee Collection</span>
                      </div>
                      <span className={`rounded-full px-2 py-1 text-xs font-medium ${viewStatus.feesActive ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-500/20 text-slate-300'}`}>
                        {viewStatus.feesActive ? 'Active' : 'No Invoices'}
                      </span>
                    </div>
                    <div className="mt-3 h-1.5 w-full rounded-full bg-white/10">
                      <div className="h-1.5 rounded-full bg-amber-400 transition-all duration-1000" style={{ width: `${viewStatus.feeCollectedPct}%` }}></div>
                    </div>
                    <div className="mt-2 text-right text-xs text-slate-300">{viewStatus.feeCollectedPct}% Collected</div>
                  </div>
                )}

                {hasModule('calendar') && (
                  <div className="rounded-lg bg-white/10 p-4 backdrop-blur-sm">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <Calendar className="h-5 w-5 text-blue-400" />
                        <span className="font-medium">Academic Calendar</span>
                      </div>
                      <span className="text-xs font-medium text-slate-300">Events</span>
                    </div>
                    <div className="mt-3 h-1.5 w-full rounded-full bg-white/10">
                      <div className="h-1.5 rounded-full bg-blue-400 transition-all duration-1000" style={{ width: `${Math.min(viewStatus.activeEvents * 10, 100)}%` }}></div>
                    </div>
                    <div className="mt-2 text-right text-xs text-slate-300">{viewStatus.activeEvents} Upcoming Event{viewStatus.activeEvents !== 1 && 's'}</div>
                  </div>
                )}

                {hasModule('hr-payroll') && (
                  <div className="rounded-lg bg-white/10 p-4 backdrop-blur-sm">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <Briefcase className="h-5 w-5 text-purple-400" />
                        <span className="font-medium">HR & Payroll</span>
                      </div>
                      <span className={`rounded-full px-2 py-1 text-xs font-medium ${viewStatus.payrollProcessed ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>
                        {viewStatus.payrollProcessed ? 'Processed' : 'Pending'}
                      </span>
                    </div>
                    <div className="mt-3 h-1.5 w-full rounded-full bg-white/10">
                      <div className="h-1.5 rounded-full bg-purple-400 transition-all duration-1000" style={{ width: viewStatus.payrollProcessed ? '100%' : '25%' }}></div>
                    </div>
                    <div className="mt-2 text-right text-xs text-slate-300">
                      {viewStatus.payrollProcessed ? 'Payroll Processed' : 'Payroll Pending'}
                    </div>
                  </div>
                )}

                {!hasModule('fees') && !hasModule('calendar') && !hasModule('hr-payroll') && (
                  <div className="text-center text-sm text-slate-400 dark:text-slate-300 py-6">
                    No system status widgets available for your active modules.
                  </div>
                )}
              </div>

              <div className="mt-8 pt-6 border-t border-white/10">
                <button onClick={() => navigate('/admin/setup')} className="w-full rounded-lg bg-white/10 hover:bg-white/20 px-4 py-2.5 text-sm font-semibold text-white transition-colors">
                  Configure Environment
                </button>
              </div>
            </div>
          )}

          {/* Quick Actions */}
          {config.widgets.quickActions !== false && (
            <div className="col-span-1 rounded-xl bg-white dark:bg-slate-900 shadow-sm border border-slate-200 dark:border-slate-700 flex flex-col">
              <div className="border-b border-slate-100 dark:border-slate-800 px-6 py-4 shrink-0">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Zap className="text-primary-500" size={20} /> Quick Actions
                </h2>
              </div>
              <div className="p-6 flex-1 flex flex-col justify-center">
                <div className="grid grid-cols-2 gap-4 h-full">
                  {hasModule('students') && (
                    <button onClick={() => navigate('/admin/students')} className="flex flex-col items-center justify-center p-4 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-primary-200 dark:hover:border-slate-700 hover:bg-primary-50 dark:hover:bg-slate-800 transition-colors group">
                      <div className="w-10 h-10 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mb-2 group-hover:scale-110 transition-transform">
                        <UserPlus size={20} />
                      </div>
                      <span className="text-sm font-semibold text-slate-700 dark:text-slate-200 text-center">Add Student</span>
                    </button>
                  )}
                  {hasModule('staff') && (
                    <button onClick={() => navigate('/admin/staff')} className="flex flex-col items-center justify-center p-4 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-primary-200 dark:hover:border-slate-700 hover:bg-primary-50 dark:hover:bg-slate-800 transition-colors group">
                      <div className="w-10 h-10 rounded-full bg-purple-100 text-purple-600 flex items-center justify-center mb-2 group-hover:scale-110 transition-transform">
                        <Users size={20} />
                      </div>
                      <span className="text-sm font-semibold text-slate-700 dark:text-slate-200 text-center">Add Staff</span>
                    </button>
                  )}
                  {hasModule('attendance') && (
                    <button onClick={() => navigate('/admin/attendance')} className="flex flex-col items-center justify-center p-4 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-primary-200 dark:hover:border-slate-700 hover:bg-primary-50 dark:hover:bg-slate-800 transition-colors group">
                      <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mb-2 group-hover:scale-110 transition-transform">
                        <ClipboardCheck size={20} />
                      </div>
                      <span className="text-sm font-semibold text-slate-700 dark:text-slate-200 text-center">Mark Attendance</span>
                    </button>
                  )}
                  {hasModule('noticeboard') && (
                    <button onClick={() => navigate('/admin/notices')} className="flex flex-col items-center justify-center p-4 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-primary-200 dark:hover:border-slate-700 hover:bg-primary-50 dark:hover:bg-slate-800 transition-colors group">
                      <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center mb-2 group-hover:scale-110 transition-transform">
                        <FileEdit size={20} />
                      </div>
                      <span className="text-sm font-semibold text-slate-700 dark:text-slate-200 text-center">Create Notice</span>
                    </button>
                  )}
                  {isUnrestricted && (
                    <button
                      onClick={() => {
                        setConfirmModal({
                          isOpen: true,
                          title: "Cleanup Audio Files",
                          message: "Are you sure you want to delete all chat audio messages older than 7 days? This action cannot be undone.",
                          onConfirm: async () => {
                            setConfirmModal({ ...confirmModal, isOpen: false });
                            setIsCleaningAudio(true);
                            try {
                              const count = await cleanupOldChatAudio(schoolId);
                              toast.success(`Cleaned up ${count} old audio message${count !== 1 ? 's' : ''}`);
                            } catch (err) {
                              toast.error("Failed to clean up audio");
                            } finally {
                              setIsCleaningAudio(false);
                            }
                          }
                        });
                      }}
                      disabled={isCleaningAudio}
                      className="flex flex-col items-center justify-center p-4 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-red-200 dark:hover:border-slate-700 hover:bg-red-50 dark:hover:bg-slate-800 transition-colors group col-span-2 sm:col-span-1"
                    >
                      <div className={`w-10 h-10 rounded-full bg-red-100 text-red-600 flex items-center justify-center mb-2 transition-transform ${isCleaningAudio ? 'animate-spin' : 'group-hover:scale-110'}`}>
                        <Trash2 size={20} />
                      </div>
                      <span className="text-sm font-semibold text-slate-700 dark:text-slate-200 text-center">{isCleaningAudio ? 'Cleaning...' : 'Cleanup DB Space'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Attendance Summary */}
          {config.widgets.attendanceSummary !== false && hasModule('attendance') && (
            <TodayAttendanceCard />
            <div className="col-span-1 rounded-xl bg-white dark:bg-slate-900 shadow-sm border border-slate-200 dark:border-slate-700 flex flex-col">
              <div className="border-b border-slate-100 dark:border-slate-800 px-6 py-4 shrink-0">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <BarChart2 className="text-primary-500" size={20} /> Today's Attendance
                </h2>
              </div>
              {upcomingYear ? (
                <div className="p-6 flex flex-col items-center justify-center flex-1 text-center text-sm text-slate-500 dark:text-slate-400">
                  No attendance recorded for {upcomingYear.label} yet.
                </div>
              ) : (
                <div className="p-6 flex flex-col justify-center flex-1">
                  <div className="text-center mb-6">
                    <div className="text-4xl font-black text-slate-800 dark:text-slate-100">85%</div>
                    <div className="text-sm font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mt-1">School Average</div>
                  </div>
                  <div className="space-y-4 w-full max-w-sm mx-auto">
                    <div>
                      <div className="flex justify-between text-xs font-semibold mb-1">
                        <span className="text-slate-600 dark:text-slate-300">Students</span>
                        <span className="text-emerald-600">82% Present</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden">
                        <div className="h-full bg-emerald-500 rounded-full" style={{ width: '82%' }}></div>
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between text-xs font-semibold mb-1">
                        <span className="text-slate-600 dark:text-slate-300">Teaching Staff</span>
                        <span className="text-emerald-600">96% Present</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden">
                        <div className="h-full bg-emerald-500 rounded-full" style={{ width: '96%' }}></div>
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between text-xs font-semibold mb-1">
                        <span className="text-slate-600 dark:text-slate-300">Non-Teaching Staff</span>
                        <span className="text-emerald-600">90% Present</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden">
                        <div className="h-full bg-emerald-500 rounded-full" style={{ width: '90%' }}></div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Settings Modal */}
      {isConfigModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-lg overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Settings className="text-primary-600" />
                Customize Dashboard
              </h2>
              <button onClick={() => setIsConfigModalOpen(false)} className="text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300">
                <X size={24} />
              </button>
            </div>

            <div className="p-6 space-y-8 overflow-y-auto">
              {/* Metrics */}
              <div>
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 uppercase tracking-wider mb-4 border-b border-slate-100 dark:border-slate-800 pb-2">Metrics</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {['students', 'staff', 'classes', 'notices'].map(metric => (
                    <label key={metric} className="flex items-center gap-3 cursor-pointer group p-3 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-primary-200 dark:hover:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                      <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${tempConfig.metrics[metric] !== false ? 'bg-primary-100 text-primary-600' : 'bg-slate-100 dark:bg-slate-700 text-slate-400 dark:text-slate-300'}`}>
                        {metric === 'students' && <GraduationCap size={20} />}
                        {metric === 'staff' && <Users size={20} />}
                        {metric === 'classes' && <BookOpen size={20} />}
                        {metric === 'notices' && <Bell size={20} />}
                      </div>
                      <div className="flex-1 font-semibold text-slate-700 dark:text-slate-200 capitalize text-sm">{metric}</div>
                      <input
                        type="checkbox"
                        checked={tempConfig.metrics[metric] !== false}
                        onChange={(e) => setTempConfig({ ...tempConfig, metrics: { ...tempConfig.metrics, [metric]: e.target.checked } })}
                        className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500 border-slate-300 dark:border-slate-600"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Widgets */}
              <div>
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 uppercase tracking-wider mb-4 border-b border-slate-100 dark:border-slate-800 pb-2">Widgets</h3>
                <div className="grid grid-cols-1 gap-4">
                  {[
                    { id: 'recentNotices', name: 'Recent Notices', icon: <Bell size={20} /> },
                    { id: 'systemStatus', name: 'System Status', icon: <Zap size={20} /> },
                    { id: 'quickActions', name: 'Quick Actions', icon: <LinkIcon size={20} /> },
                    { id: 'attendanceSummary', name: 'Attendance Summary', icon: <BarChart2 size={20} /> }
                  ].map(widget => (
                    <label key={widget.id} className="flex items-center justify-between cursor-pointer group p-3 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-primary-200 dark:hover:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                      <div className="flex items-center gap-3">
                        <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${tempConfig.widgets[widget.id] !== false ? 'bg-primary-100 text-primary-600' : 'bg-slate-100 dark:bg-slate-700 text-slate-400 dark:text-slate-300'}`}>
                          {widget.icon}
                        </div>
                        <div className="font-semibold text-slate-700 dark:text-slate-200 text-sm">{widget.name}</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={tempConfig.widgets[widget.id] !== false}
                        onChange={(e) => setTempConfig({ ...tempConfig, widgets: { ...tempConfig.widgets, [widget.id]: e.target.checked } })}
                        className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500 border-slate-300 dark:border-slate-600"
                      />
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="p-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex justify-end gap-3 shrink-0">
              <button
                onClick={() => setIsConfigModalOpen(false)}
                className="px-6 py-2.5 rounded-xl font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveConfig}
                disabled={savingConfig}
                className="px-6 py-2.5 rounded-xl font-bold text-white bg-primary-600 hover:bg-primary-700 shadow-sm transition-colors disabled:opacity-50 flex items-center gap-2"
              >
                {savingConfig ? <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"></div> : <Save size={18} />}
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
      <ConfirmModal
        isOpen={confirmModal.isOpen}
        onClose={() => setConfirmModal({ ...confirmModal, isOpen: false })}
        onConfirm={confirmModal.onConfirm}
        message={confirmModal.message}
        title={confirmModal.title}
      />
    </div>
  );
}