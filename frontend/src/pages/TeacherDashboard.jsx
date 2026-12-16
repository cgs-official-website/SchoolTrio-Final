import React, { useEffect, useState, Suspense } from 'react';
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { LuUsers as Users, LuLogOut as LogOut, LuSquareCheck as CheckSquare, LuGraduationCap as GraduationCap, LuMessageSquare as MessageSquare, LuLock as Lock, LuBell as Bell, LuMenu as Menu, LuX as X, LuFileText as FileText, LuCalendar as Calendar, LuBuilding2 as Building2, LuCalendarDays, LuBookOpen, LuCalendarOff, LuTrendingUp, LuFolderDown, LuCalendarClock, LuBanknote, LuUser as UserIcon, LuBus } from 'react-icons/lu';
import { useAuth } from '../context/AuthContext';
import { getSchoolSettings } from '../api/settings';
import { staffApi } from '../api/staff';
import TopNavbar from '../components/TopNavbar';
import useSchoolBranding from '../hooks/useSchoolBranding';
import { useNotifications } from '../context/NotificationContext';
import usePermissions from '../hooks/usePermissions';
import { computeProfileCompletion } from '../utils/profileValidation';
import { getMySubstitutionClasses } from '../api/substitution';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh';

export default function TeacherDashboard() {
  const { currentUser, userProfile, logoutUser } = useAuth();
  const { unreadCounts, clearBadge } = useNotifications();
  const { canRead, roles: assignedRoles, error: permsError, refreshPermissions, loading: permissionsLoading } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [school, setSchool] = useState(null);
  const [teacherDoc, setTeacherDoc] = useState(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [upcomingSubCount, setUpcomingSubCount] = useState(0);

  // Count of published substitution periods (today onwards) assigned to this teacher.
  // Shown next to "My Substitutions" so the teacher always knows something is waiting.
  const loadUpcomingSubCount = React.useCallback(async () => {
    try {
      const res = await getMySubstitutionClasses({ limit: 1 });
      setUpcomingSubCount(Number(res?.pagination?.total) || 0);
    } catch {
      setUpcomingSubCount(0);
    }
  }, []);

  useEffect(() => {
    if (userProfile?.schoolId) loadUpcomingSubCount();
  }, [userProfile?.schoolId, loadUpcomingSubCount, location.pathname]);

  useLiveDataRefresh(['substitution', 'notifications'], loadUpcomingSubCount);

  // Apply dynamic title and favicon
  useSchoolBranding(school);

  // Fallback check to ensure role is correct
  useEffect(() => {
    if (userProfile && userProfile.role !== 'teacher' && userProfile.role !== 'staff') {
      navigate('/');
    } else if (userProfile?.schoolId) {
      // Fetch school info for branding/name dynamically via REST
      getSchoolSettings().then(res => {
        if (res?.data) setSchool(res.data);
      }).catch(err => {
        console.error("Error fetching school settings for TeacherDashboard:", err);
      });

      // Also fetch teacher doc for profile completion via REST
      if (userProfile.role === 'teacher' || userProfile.role === 'staff') {
        staffApi.getStaffMe()
          .then(res => {
            if (res?.data) {
              setTeacherDoc(res.data);
            }
          })
          .catch(err => {
            console.error("Error fetching teacher profile for TeacherDashboard:", err);
          })
          .finally(() => {
            setLoading(false);
          });
      } else {
        setLoading(false);
      }
    } else {
      setLoading(false);
    }
  }, [userProfile, navigate, currentUser]);

  // Shared with the Profile Setup form so both always agree (only valid, filled fields count)
  const completionPercentage = computeProfileCompletion(teacherDoc);

  // Recalculate the completion banner right after the profile is saved
  useEffect(() => {
    const refreshTeacherDoc = () => {
      staffApi.getStaffMe()
        .then(res => { if (res?.data) setTeacherDoc(res.data); })
        .catch(err => console.error('Error refreshing teacher profile:', err));
    };
    window.addEventListener('staff-profile-updated', refreshTeacherDoc);
    return () => window.removeEventListener('staff-profile-updated', refreshTeacherDoc);
  }, []);

  // Close sidebar on route change for mobile
  useEffect(() => {
    setIsSidebarOpen(false);
  }, [location.pathname]);

  const navItems = [
    { name: 'Dashboard', path: '/teacher', icon: Users, exact: true },
    { name: 'Noticeboard', path: '/teacher/notices', icon: Bell, moduleKey: 'noticeboard' },
    { name: 'Calendar', path: '/teacher/calendar', icon: Calendar, moduleKey: 'calendar' },
    { name: 'Timetable', path: '/teacher/timetable', icon: LuCalendarDays, moduleKey: 'timetables' },
    { name: 'My Substitutions', path: '/teacher/substitutions', icon: LuCalendarClock, moduleKey: 'timetables', badgeKey: 'substitution' },
    { name: 'Lesson Plans', path: '/teacher/lesson-plans', icon: LuBookOpen, moduleKey: 'lesson_plans' },
    { name: 'Resources', path: '/teacher/resources', icon: LuFolderDown, moduleKey: 'resources' },
    { name: 'Attendance', path: '/teacher/attendance', icon: CheckSquare, moduleKey: 'attendance' },
    { name: 'Homework', path: '/teacher/homework', icon: FileText, moduleKey: 'homework' },
    { name: 'Performance', path: '/teacher/performance', icon: LuTrendingUp, moduleKey: 'performance' },
    { name: 'PTM Scheduler', path: '/teacher/ptm', icon: LuCalendarClock, moduleKey: 'ptm' },
    { name: 'Transport', path: '/teacher/transport', icon: LuBus, moduleKey: 'transport' },
    { name: 'Grades & Exams', path: '/teacher/grades', icon: GraduationCap, moduleKey: 'exams' },
    { name: 'Messages', path: '/teacher/chat', icon: MessageSquare, moduleKey: 'chats' },
    { name: 'My Salary', path: '/teacher/salary', icon: LuBanknote, badgeKey: 'salary' },
    { name: 'Leave Requests', path: '/teacher/leaves', icon: Calendar, moduleKey: 'leaves' },
    { name: 'Profile', path: '/teacher/profile', icon: UserIcon },
  ];

  useEffect(() => {
    const matchedItem = navItems.find(item =>
      location.pathname === item.path ||
      (item.path !== '/teacher' && item.path !== '/' && location.pathname.startsWith(item.path))
    );
    const keyToClear = matchedItem?.badgeKey || matchedItem?.moduleKey;
    if (keyToClear) {
      clearBadge(keyToClear);
    }
  }, [location.pathname, clearBadge]);

  const handleLogout = async () => {
    await logoutUser();
    navigate('/login');
  };

  const filteredNavItems = navItems.filter(item => {
    if (!item.moduleKey) return true;
    return canRead(item.moduleKey);
  });

  // Show the RBAC role assigned in Roles & Permissions (e.g. "Finance Department"), not the base account type
  const roleLabel = (assignedRoles || []).map(r => r?.name).filter(Boolean).join(', ') || userProfile?.role || '';

  // No readable module (Dashboard and Profile are personal pages, not modules)
  const hasNoModules = !permsError && !filteredNavItems.some(item => item.moduleKey);
  const showNoAccessOnHome = (hasNoModules || permsError) && location.pathname === '/teacher';

  if (loading || (currentUser && userProfile && userProfile.role !== 'admin' && permissionsLoading)) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-800 flex justify-center items-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  // Removed strict Awaiting Assignment block so Subject Teachers can access their Timetable and other modules.

  return (
    <div className="flex h-screen bg-[#f4f7fe] dark:bg-[#0b0f19] font-sans overflow-hidden p-0 lg:p-4 gap-0 lg:gap-4">
      {/* Mobile Sidebar Overlay */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-40 lg:hidden"
          onClick={() => setIsSidebarOpen(false)}
        ></div>
      )}

      {/* Sidebar */}
      <aside className={`
        fixed inset-y-0 left-0 lg:inset-y-4 lg:left-4 z-50 w-64 bg-white dark:bg-slate-900 rounded-none lg:rounded-[2rem] shadow-[0_8px_30px_rgb(0,0,0,0.04)] flex flex-col transition-transform duration-300 ease-in-out lg:static lg:translate-x-0
        ${isSidebarOpen ? 'translate-x-0' : '-translate-x-[120%]'}
      `}>
        <div className="px-6 pb-6 pt-8 flex justify-between items-start">

          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-slate-50 dark:bg-slate-800 rounded-xl flex items-center justify-center p-1 shrink-0">
              <img src="/logo.png" alt="School" className="w-full h-full object-contain" onError={(e) => { e.target.style.display = 'none'; e.target.nextElementSibling.style.display = 'block'; }} />
              <div style={{ display: 'none' }} className="font-black text-slate-900 dark:text-white text-xl">Z</div>
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-black text-slate-900 dark:text-white leading-tight truncate">Zuna</h2>
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mt-0.5">Teacher Portal</p>
            </div>
          </div>
          <button onClick={() => setIsSidebarOpen(false)} className="lg:hidden text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 p-1">
            <X size={24} />
          </button>
        </div>

        <nav className="flex-1 px-4 py-4 space-y-1 overflow-y-auto custom-scrollbar">
          <p className="px-4 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-2 mt-4">Menu</p>
          {(hasNoModules || permsError) && (
            <div className="mx-1 mb-2 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 p-4 text-center">
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                {permsError ? 'Permissions unavailable' : 'No permissions assigned'}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {permsError ? 'Could not load your access. Please retry.' : 'Ask your administrator to assign modules to your role.'}
              </p>
            </div>
          )}
          {filteredNavItems.map((item) => (
            <NavLink
              key={item.name}
              to={item.path}
              end={item.exact}
              className={({ isActive }) =>
                `relative flex items-center gap-3 px-4 py-3 rounded-2xl transition-all duration-200 font-semibold text-sm ${isActive
                  ? 'bg-primary-50 dark:bg-primary-900/40 text-primary-900 dark:text-primary-100 shadow-md shadow-slate-900/20 dark:shadow-none'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <div className="absolute -left-4 top-1/2 -translate-y-1/2 w-1.5 h-8 bg-primary-500 rounded-r-md"></div>
                  )}
                  <item.icon size={20} className="shrink-0" />
                  <span>{item.name}</span>
                  {item.badgeKey === 'substitution' && upcomingSubCount > 0 && (
                    <span
                      title={`${upcomingSubCount} upcoming substitution period(s)`}
                      className="bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full select-none shrink-0 ml-auto"
                    >
                      {upcomingSubCount > 99 ? '99+' : upcomingSubCount}
                    </span>
                  )}
                  {item.badgeKey !== 'substitution' && (item.badgeKey || item.moduleKey) && unreadCounts[item.badgeKey || item.moduleKey] > 0 && !isActive && (
                    <span className="bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full select-none shrink-0 ml-auto animate-pulse">
                      {item.badgeKey
                        ? (unreadCounts[item.badgeKey] > 99 ? '99+' : unreadCounts[item.badgeKey])
                        : (unreadCounts[item.moduleKey] > 99 ? '99+' : unreadCounts[item.moduleKey])}
                    </span>
                  )}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="p-4 shrink-0 mt-auto">
          <div className="bg-slate-50 dark:bg-slate-800 rounded-2xl p-4 flex items-center justify-between border border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3 overflow-hidden">
              <div className="w-10 h-10 rounded-full bg-primary-100 text-primary-700 flex items-center justify-center font-bold shrink-0">
                {userProfile?.name ? userProfile.name.substring(0, 2).toUpperCase() : userProfile?.email?.substring(0, 2).toUpperCase() || 'TE'}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{userProfile?.name || userProfile?.email?.split('@')[0]}</p>
                <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mt-0.5">{roleLabel}</p>
              </div>
            </div>
            <button
              onClick={handleLogout}
              className="p-2 text-slate-400 dark:text-slate-300 hover:text-red-500 hover:bg-white dark:hover:bg-slate-800 rounded-xl transition-colors shrink-0"
              title="Logout"
            >
              <LogOut size={20} />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area Wrapper */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden gap-4 relative">
        <TopNavbar
          schoolName={school?.name || 'Teacher Portal'}
          schoolLogo={school?.branding?.logoUrl}
          toggleSidebar={() => setIsSidebarOpen(true)}
          navItems={navItems}
        />

        {/* Dashboard Content */}
        <main className="flex-1 overflow-y-auto custom-scrollbar flex flex-col">
          {completionPercentage < 100 && location.pathname !== '/teacher/profile' && (
            <div className="p-4 shrink-0">
              <div onClick={() => navigate('/teacher/profile')} className="cursor-pointer bg-gradient-to-r from-amber-500 to-orange-400 rounded-2xl p-6 text-white shadow-lg hover:shadow-xl transition-all transform hover:-translate-y-1 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-64 h-64 bg-white/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/3"></div>
                <div className="flex justify-between items-center relative z-10">
                  <div>
                    <h3 className="text-xl font-bold flex items-center gap-2">
                      Complete Your Profile
                    </h3>
                    <p className="text-white/90 text-sm mt-1 max-w-lg">You are {completionPercentage}% complete. Click here to add missing details like address, qualifications, and bank info to unlock all dashboard features.</p>
                  </div>
                  <div className="w-16 h-16 rounded-full bg-white/20 flex items-center justify-center font-bold text-xl relative shrink-0 border-4 border-white/30">
                    {completionPercentage}%
                  </div>
                </div>
              </div>
            </div>
          )}
          <div className="flex-1 p-4 pt-0">
            <Suspense fallback={
              <div className="flex-1 flex justify-center items-center h-[50vh]">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
              </div>
            }>
              {showNoAccessOnHome ? (
                <div className="flex flex-col items-center justify-center text-center gap-4 min-h-[50vh] p-6">
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    {permsError ? "Couldn't verify your permissions" : 'No permissions assigned'}
                  </h2>
                  <p className="max-w-md text-sm text-slate-500 dark:text-slate-400">
                    {permsError
                      ? 'We could not reach the server to check your access.'
                      : <>{roleLabel ? <>Your role <strong>{roleLabel}</strong> doesn't have access to any module yet. </> : "You don't have access to any module yet. "}Please ask your school administrator to assign permissions in Roles &amp; Permissions.</>}
                  </p>
                  {permsError && (
                    <button onClick={() => refreshPermissions?.()} className="rounded-xl bg-primary-600 px-4 py-2 text-sm font-semibold text-white hover:bg-primary-700">Retry</button>
                  )}
                </div>
              ) : <Outlet />}
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}
