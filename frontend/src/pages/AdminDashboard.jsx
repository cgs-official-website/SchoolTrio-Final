import React, { useEffect, useState, useCallback, Suspense } from 'react';
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { LuBookOpen as BookOpen, LuUsers as Users, LuLogOut as LogOut, LuLayoutDashboard as LayoutDashboard, LuLink as LinkIcon, LuSettings as Settings, LuCreditCard as CreditCard, LuGraduationCap as GraduationCap, LuCalendar as Calendar, LuBus as Bus, LuLibrary as Library, LuFileText as FileText, LuBell as Bell, LuKey as Key, LuMenu as Menu, LuX as X, LuBuilding2 as Building2, LuCheck as CheckSquare, LuHouse as Home, LuPackage as PackageIcon, LuBriefcase as Briefcase, LuChartBar as BarChart2, LuHeartPulse as HeartPulse, LuCircleAlert as AlertCircle, LuFiles as Files, LuChevronDown as ChevronDown, LuChevronRight as ChevronRight, LuShield as Shield, LuLayoutGrid as LayoutGrid, LuMessageSquare as MessageSquare, LuCoffee as Coffee, LuClipboardList as ClipboardList, LuLock as Lock, LuUser as UserIcon, LuBanknote as Banknote } from 'react-icons/lu';
import { useAuth } from '../context/AuthContext';
import { authApi } from '../api/auth';
import usePermissions from '../hooks/usePermissions';
import { getSchoolSettings, getSidebarSettings } from '../api/settings';
import { listCustomModules } from '../api/customModules';
import TopNavbar from '../components/TopNavbar';
import ProfileCompletionBanner from '../components/ProfileCompletionBanner';
import useSchoolBranding from '../hooks/useSchoolBranding';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh';

import { useNotifications } from '../context/NotificationContext';

export const allNavItems = [
  { name: 'Dashboard', path: '/admin', icon: LayoutDashboard, exact: true },
  { name: 'Noticeboard', path: '/admin/notices', icon: Bell, moduleKey: 'noticeboard' },
  { name: 'Canteen Requests', path: '/admin/canteen', icon: Coffee, moduleKey: 'canteen' },
  { name: 'Environment Setup', path: '/admin/setup', icon: Settings },
  { name: 'Staff Directory', path: '/admin/staff', icon: GraduationCap, moduleKey: 'staff' },
  {
    name: 'Classes & Sections',
    path: '/admin/classes',
    icon: BookOpen,
    moduleKey: 'classes',
    subItems: [
      { name: 'Class List', path: '/admin/classes', icon: BookOpen, moduleKey: 'classes' },
      { name: 'Subject Management', path: '/admin/subjects', icon: BookOpen, moduleKey: 'subjects' }
    ]
  },
  { name: 'Student Directory', path: '/admin/students', icon: Users, moduleKey: 'students' },
  { name: 'Attendance', path: '/admin/attendance', icon: CheckSquare, moduleKey: 'attendance' },
  { name: 'HR & Payroll', path: '/admin/hr-payroll', icon: Briefcase, moduleKey: 'hr-payroll' },
  { name: 'Chat Monitor', path: '/admin/chats', icon: MessageSquare, moduleKey: 'chats' },
  {
    name: 'Timetables',
    path: '/admin/timetables',
    icon: Calendar,
    moduleKey: 'timetables',
    subItems: [
      { name: 'Class Timetables', path: '/admin/timetables', icon: Calendar, moduleKey: 'timetables' },
      { name: 'Substitution Timetable', path: '/admin/substitution', icon: Calendar, moduleKey: 'timetables', requireAdminPanel: true }
    ]
  },
  { name: 'Calendar', path: '/admin/calendar', icon: Calendar, moduleKey: 'calendar' },
  { name: 'Exams & Results', path: '/admin/exams', icon: FileText, moduleKey: 'exams' },
  { name: 'Homework', path: '/admin/homework', icon: BookOpen, moduleKey: 'homework' },
  { name: 'Resource Sharing', path: '/admin/resources', icon: Files, moduleKey: 'resources' },
  { name: 'PTM Scheduler', path: '/admin/ptm', icon: Users, moduleKey: 'ptm' },
  {
    name: 'Fees & Payments',
    path: '/admin/fees',
    icon: CreditCard,
    moduleKey: 'fees',
    subItems: [
      { name: 'Fee Management', path: '/admin/fees', icon: CreditCard, moduleKey: 'fees' },
      { name: 'Collection', path: '/admin/fees/collection', icon: Banknote, moduleKey: 'fees' },
      { name: 'Reports', path: '/admin/fees/reports', icon: BarChart2, moduleKey: 'fees' }
    ]
  },
  { name: 'Transport', path: '/admin/transport', icon: Bus, moduleKey: 'transport' },
  { name: 'Library', path: '/admin/library', icon: Library, moduleKey: 'library' },
  { name: 'Inventory & Assets', path: '/admin/inventory', icon: PackageIcon, moduleKey: 'inventory' },
  { name: 'Leave Requests', path: '/admin/leaves', icon: Calendar, moduleKey: 'leaves' },
  { name: 'Reports & Analytics', path: '/admin/reports', icon: BarChart2, moduleKey: 'reports' },
  { name: 'API Integrations', path: '/admin/api', icon: Key, moduleKey: 'api' },
  { name: 'Registration Links', path: '/admin/links', icon: LinkIcon, moduleKey: 'links' },
  { name: 'Leads', path: '/admin/leads', icon: Users, moduleKey: 'leads' },
  { name: 'Billing & Plan', path: '/admin/billing', icon: CreditCard, moduleKey: 'billing' },
  { name: 'Custom Modules', path: '/admin/form-builder', icon: Settings, moduleKey: 'form-builder' },
  { name: 'Roles & Permissions', path: '/admin/roles', icon: Shield, moduleKey: 'roles' },
  { name: 'Audit Logs', path: '/admin/audit-logs', icon: ClipboardList, moduleKey: 'audit' },
];

const profileNavItem = { name: 'Profile', path: '/admin/profile', icon: UserIcon, alwaysShow: true };
const mySalaryNavItem = { name: 'My Salary', path: '/admin/salary', icon: Banknote, alwaysShow: true };

export default function AdminDashboard() {
  const { userProfile, logoutUser, updateProfileData } = useAuth();
  const {
    permissions,
    canRead,
    roles: assignedRoles,
    isUnrestricted,
    isSchoolAdmin,
    loading: permsLoading,
    error: permsError,
    refreshPermissions
  } = usePermissions();
  const { unreadCounts, clearBadge } = useNotifications();
  const navigate = useNavigate();
  const location = useLocation();
  const [schoolData, setSchoolData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [expandedMenus, setExpandedMenus] = useState([]); // Default empty, route-driven
  const [customNavItems, setCustomNavItems] = useState([]);
  const [sidebarOrder, setSidebarOrder] = useState([]);

  // Apply dynamic title and favicon
  useSchoolBranding(schoolData);

  const fetchSchoolData = useCallback(async () => {
    // If auth is still loading or userProfile not yet available, wait
    if (!userProfile) return;

    // Authoritative school status check:
    let schoolStatus = String(userProfile.schoolStatus || '').toLowerCase();
    if (schoolStatus === 'pending') {
      try {
        const meRes = await authApi.getMe();
        const freshData = meRes?.data?.user || meRes?.data;
        const freshSchoolStatus = String(freshData?.school?.status || freshData?.schoolStatus || '').toLowerCase();
        if (freshSchoolStatus === 'approved' || freshSchoolStatus === 'active') {
          schoolStatus = freshSchoolStatus;
          if (updateProfileData) updateProfileData();
        }
      } catch {
        // ignore error
      }
    }

    if (schoolStatus === 'pending') {
      navigate('/admin/pending');
      return;
    }

    try {
      if (userProfile.schoolId) {
        // Parallelize dashboard startup requests (settings, sidebar order, custom modules)
        const [settingsResult, sidebarResult, customModsResult] = await Promise.allSettled([
          getSchoolSettings(),
          getSidebarSettings(),
          listCustomModules()
        ]);

        // Handle School Settings
        if (settingsResult.status === 'fulfilled') {
          const data = settingsResult.value?.data || settingsResult.value;
          if (data && data.status && String(data.status).toLowerCase() === 'pending') {
            navigate('/admin/pending');
            return;
          }
          if (data) {
            setSchoolData(data);
          }
        }

        // Handle Sidebar Order
        if (sidebarResult.status === 'fulfilled') {
          const sidebarData = sidebarResult.value?.data || sidebarResult.value;
          if (sidebarData?.order) {
            setSidebarOrder(sidebarData.order);
          }
        }

        // Handle Custom Modules
        if (customModsResult.status === 'fulfilled') {
          const customModsData = Array.isArray(customModsResult.value?.data) ? customModsResult.value.data : [];
          const customMods = customModsData
            .sort((a, b) => (a.order || 0) - (b.order || 0))
            .map(m => ({
              name: m.name,
              path: `/admin/custom/${m.id}`,
              icon: LayoutGrid,
              moduleKey: m.id, // custom module key
              isCustom: true
            }));
          setCustomNavItems(customMods);
        }
      }
    } catch (error) {
      console.error("Error fetching school data:", error);
      // If the error is an unauthenticated 401 error, do NOT route to /admin/pending
      if (error?.status === 401) {
        navigate('/login');
        return;
      }
      // Fallback for school data to allow UI rendering even if network fails
      setSchoolData(prev => prev || { id: userProfile.schoolId, name: userProfile.schoolName || 'School Admin' });
    } finally {
      setLoading(false);
    }
  }, [userProfile, navigate, updateProfileData]);

  useEffect(() => {
    fetchSchoolData();
  }, [fetchSchoolData]);

  useLiveDataRefresh(fetchSchoolData, [fetchSchoolData], ['settings', 'school', 'branding', 'modules']);

  // Close sidebar on route change for mobile
  useEffect(() => {
    setIsSidebarOpen(false);
  }, [location.pathname]);

  // Route synchronization for submenus (Accordion style)
  useEffect(() => {
    const combined = [...allNavItems, ...customNavItems];
    let activeParentName = null;

    combined.forEach(item => {
      if (item.subItems && item.subItems.length > 0) {
        const matchesSubItem = item.subItems.some(sub => location.pathname === sub.path);
        if (matchesSubItem) {
          activeParentName = item.name;
        }
      }
    });

    if (activeParentName) {
      setExpandedMenus([activeParentName]);
    } else {
      setExpandedMenus([]);
    }
  }, [location.pathname, customNavItems]);

  useEffect(() => {
    const combined = [...allNavItems, ...customNavItems];
    const matchedItem = combined.find(item =>
      location.pathname === item.path ||
      (item.path !== '/admin' && item.path !== '/' && location.pathname.startsWith(item.path)) ||
      item.subItems?.some(sub => location.pathname === sub.path || location.pathname.startsWith(sub.path))
    );
    if (matchedItem && matchedItem.moduleKey && !['canteen', 'leaves', 'complaints'].includes(matchedItem.moduleKey)) {
      clearBadge(matchedItem.moduleKey);
    }
  }, [location.pathname, customNavItems, clearBadge]);

  const handleLogout = async () => {
    await logoutUser();
    navigate('/');
  };

  if (loading || !schoolData) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-800 flex justify-center items-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  const permittedModules = schoolData.permittedModules || [];
  const combinedNavItems = [...allNavItems, ...customNavItems];

  let navItems = combinedNavItems.filter(item => {
    if (!item.moduleKey && item.name === 'Dashboard') return true;
    // Environment Setup has no module key and its route is admin-only, so show it to admins only
    if (!item.moduleKey && item.name === 'Environment Setup') return permissions === 'ALL';

    // Custom modules are only shown when the role grants read access (admins see everything)
    if (item.isCustom) return permissions === 'ALL' || canRead(item.moduleKey);

    // Inventory module bypass check for College panels
    if (item.moduleKey === 'inventory' && schoolData.schoolType === 'College') return true;

    // Core modules bypass school subscription check
    const coreKeys = [
      'classes', 'subjects', 'students', 'staff', 'links', 'roles', 'settings',
      'form-builder', 'api', 'homework', 'leaves', 'leads', 'reports', 'canteen',
      'chats', 'noticeboard', 'attendance', 'calendar', 'timetables', 'exams',
      'fees', 'transport', 'library', 'hr-payroll', 'inventory', 'billing', 'audit',
      'lesson_plans', 'resources', 'performance', 'ptm'
    ];
    if (!coreKeys.includes(item.moduleKey) && !permittedModules.includes(item.moduleKey)) {
      return false;
    }

    // Check RBAC permissions
    if (permissions === 'ALL') {
      return true;
    } else {
      if (item.moduleKey === 'roles' || item.moduleKey === 'audit') return false; // Only school admin or principal can edit roles or view audit logs
      if (item.subItems?.length) {
        // e.g. "Classes & Sections": visible when the role can read classes OR subjects
        return [item.moduleKey, ...item.subItems.map(sub => sub.moduleKey)].filter(Boolean).some(k => canRead(k));
      }
      return canRead(item.moduleKey);
    }
  });

  const hasAdminPanelAccess =
    permissions === 'ALL' ||
    isSchoolAdmin ||
    String(userProfile?.loginPanel || '').toLowerCase() === 'admin' ||
    (Array.isArray(userProfile?.roleAssignments) &&
      userProfile.roleAssignments.some((ra) => String(ra?.schoolRole?.loginPanel || '').toLowerCase() === 'admin'));

  // Keep only the sub-items this role can read (admins keep all). If the parent's own module is not
  // readable (e.g. only "subjects" was granted), point the parent at its first readable sub-item.
  navItems = navItems
    .map((item) => {
      if (!item.subItems?.length) return item;
      const subs = item.subItems.filter((sub) => {
        if (sub.requireAdminPanel && !hasAdminPanelAccess) return false;
        if (permissions === 'ALL') return true;
        return !sub.moduleKey || canRead(sub.moduleKey);
      });
      if (subs.length === 0) return null;
      const parentReadable = permissions === 'ALL' || canRead(item.moduleKey);
      return { ...item, subItems: subs, path: parentReadable ? item.path : subs[0].path };
    })
    .filter(Boolean);

  // Sort navItems based on global sidebarOrder
  if (sidebarOrder.length > 0) {
    navItems.sort((a, b) => {
      // Dashboard always goes first
      if (a.name === 'Dashboard') return -1;
      if (b.name === 'Dashboard') return 1;

      // Use moduleKey or name for sorting lookup. Dashboard doesn't have a moduleKey in allNavItems.
      const keyA = a.moduleKey || a.name.toLowerCase().replace(/\s+/g, '-');
      const keyB = b.moduleKey || b.name.toLowerCase().replace(/\s+/g, '-');
      const indexA = sidebarOrder.indexOf(keyA);
      const indexB = sidebarOrder.indexOf(keyB);

      // If both exist in order array, sort by index
      if (indexA !== -1 && indexB !== -1) return indexA - indexB;
      // If A exists but B doesn't, A goes first
      if (indexA !== -1) return -1;
      // If B exists but A doesn't, B goes first
      if (indexB !== -1) return 1;
      // If neither exists, maintain original order
      return 0;
    });
  }

  // ---- Role label: show the RBAC role assigned in Roles & Permissions (e.g. "Correspondent"),
  // not the base account role ("teacher") stored on the profile.
  const roleLabel = (() => {
    const names = (assignedRoles || []).map(r => r?.name).filter(Boolean);
    if (names.length > 0) return names.join(', ');
    return userProfile?.role || '';
  })();

  // ---- No-permission state: a non-admin whose role has no readable module sees nothing but a message.
  // Never decided while permissions are still loading, or when they could not be fetched (network error).
  const isAdminLike = permissions === 'ALL' || isUnrestricted;
  const visibleModules = navItems.filter(item => item.moduleKey || item.name === 'Environment Setup');
  const permissionsUnverified = Boolean(permsError) || (permissions === null && !permsLoading);
  const hasNoAccess = !isAdminLike && !permsLoading && !permissionsUnverified && visibleModules.length === 0;
  if (permissionsUnverified) {
    navItems = []; // permissions could not be loaded: nothing safe to show
  }
  // A role with no module permissions yet still gets Dashboard, My Salary and Profile (personal pages).

  // Every staff account in this portal (grade co-ordinator, principal, other non-teaching staff) gets a Profile page,
  // always last. The School Administrator account has no staff profile, so it never sees one.
  const showProfile = !isSchoolAdmin;
  if (!permissionsUnverified && showProfile) {
    navItems = [...navItems, mySalaryNavItem, profileNavItem];
  }

  const noAccessMessage = permissionsUnverified ? (
    <div className="flex flex-col items-center justify-center text-center gap-4 h-full min-h-[50vh] p-6">
      <div className="rounded-full bg-amber-100 p-4 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400">
        <AlertCircle size={32} />
      </div>
      <h2 className="text-xl font-bold text-slate-900 dark:text-white">Couldn't verify your permissions</h2>
      <p className="max-w-md text-sm text-slate-500 dark:text-slate-400">
        We couldn't reach the server to check your access. Please try again.
      </p>
      <button
        onClick={() => refreshPermissions?.()}
        className="rounded-xl bg-primary-600 px-4 py-2 text-sm font-semibold text-white hover:bg-primary-700"
      >
        Retry
      </button>
    </div>
  ) : null;

  // Role has no module permissions yet: show a small notice above the personal pages instead of blocking them
  const noModulesNotice = hasNoAccess ? (
    <div className="mx-4 mt-4 shrink-0 flex items-start gap-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4">
      <div className="rounded-full bg-slate-100 p-2 text-slate-500 dark:bg-slate-800 dark:text-slate-300 shrink-0">
        <Lock size={18} />
      </div>
      <div className="min-w-0">
        <p className="text-sm font-bold text-slate-800 dark:text-slate-100">No modules assigned yet</p>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          {roleLabel ? <>Your role <strong>{roleLabel}</strong> has no module permissions yet. </> : null}
          You can use Dashboard, My Salary and Profile. Ask your school administrator to assign modules in Roles &amp; Permissions.
        </p>
      </div>
    </div>
  ) : null;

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
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mt-0.5">Admin Portal</p>
            </div>
          </div>
          <button onClick={() => setIsSidebarOpen(false)} className="lg:hidden text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 p-2 -mr-2">
            <X size={24} />
          </button>
        </div>

        <nav className="flex-1 px-4 py-2 space-y-1 overflow-y-auto custom-scrollbar">
          {permissionsUnverified && (
            <div className="mx-1 mt-2 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 p-4 text-center">
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Permissions unavailable</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Could not load your access. Retry from the main area.</p>
            </div>
          )}
          {navItems.map((item) => {
            const hasSubItems = item.subItems && item.subItems.length > 0;
            const isExpanded = expandedMenus.includes(item.name);

            const toggleMenu = () => {
              if (hasSubItems) {
                setExpandedMenus(prev =>
                  prev.includes(item.name)
                    ? []
                    : [item.name]
                );
              }
            };

            return (
              <div key={item.name} className="space-y-1">
                <NavLink
                  to={item.path}
                  end={item.exact}
                  onClick={hasSubItems ? toggleMenu : undefined}
                  className={({ isActive }) => {
                    const childActive = hasSubItems && item.subItems.some(sub => location.pathname === sub.path);
                    const active = isActive || childActive;
                    return `relative flex items-center justify-between px-4 py-3 rounded-2xl transition-all duration-200 font-semibold text-sm ${active
                      ? 'bg-primary-50 dark:bg-primary-900/40 text-primary-900 dark:text-primary-100 shadow-md shadow-slate-900/20 dark:shadow-none'
                      : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                      }`
                  }}
                >
                  {({ isActive }) => {
                    const childActive = hasSubItems && item.subItems.some(sub => location.pathname === sub.path);
                    const active = isActive || childActive;
                    return (
                      <>
                        {active && (
                          <div className="absolute -left-4 top-1/2 -translate-y-1/2 w-1.5 h-8 bg-primary-500 rounded-r-md"></div>
                        )}
                        <div className="flex items-center gap-3">
                          <item.icon size={20} className="shrink-0" />
                          <span>{item.name}</span>
                        </div>
                        {unreadCounts[item.moduleKey] > 0 && (['canteen', 'leaves'].includes(item.moduleKey) || !active) && (
                          <span className="bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full select-none shrink-0 ml-auto mr-1 animate-pulse">
                            {unreadCounts[item.moduleKey]}
                          </span>
                        )}
                        {hasSubItems && (
                          <div className="text-slate-400 dark:text-slate-300">
                            {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                          </div>
                        )}
                      </>
                    );
                  }}
                </NavLink>

                {/* Sub Items */}
                {hasSubItems && isExpanded && (
                  <div className="pl-11 pr-2 py-1 space-y-1 relative before:absolute before:left-6 before:top-0 before:bottom-2 before:w-[2px] before:bg-slate-100 before:rounded-full">
                    {item.subItems.map(sub => (
                      <NavLink
                        key={sub.name}
                        to={sub.path}
                        end
                        className={({ isActive }) =>
                          `flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors relative whitespace-nowrap ${isActive
                            ? 'text-primary-700 bg-primary-50/50 before:absolute before:-left-5 before:top-1/2 before:-translate-y-1/2 before:w-2 before:h-2 before:rounded-full before:bg-primary-500'
                            : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-slate-800'
                          }`
                        }
                      >
                        {sub.icon && <sub.icon size={16} className="shrink-0" />}
                        {sub.name}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="p-4 shrink-0 mt-auto">
          <div className="bg-slate-50 dark:bg-slate-800 rounded-2xl p-4 flex items-center justify-between border border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3 overflow-hidden">
              <div className="w-10 h-10 rounded-full bg-primary-100 text-primary-700 flex items-center justify-center font-bold shrink-0">
                {userProfile?.name ? userProfile.name.substring(0, 2).toUpperCase() : userProfile?.email?.substring(0, 2).toUpperCase() || 'AD'}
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
          schoolName={schoolData?.name || schoolData?.schoolName || 'Admin Portal'}
          schoolLogo={schoolData?.branding?.logoUrl}
          toggleSidebar={() => setIsSidebarOpen(true)}
          navItems={navItems}
        />

        <main className="flex-1 overflow-y-auto custom-scrollbar">
          {!permissionsUnverified && showProfile && <ProfileCompletionBanner profilePath="/admin/profile" />}
          {!permissionsUnverified && noModulesNotice}
          <Suspense fallback={
            <div className="flex-1 flex justify-center items-center h-[50vh]">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
            </div>
          }>
            {permissionsUnverified ? noAccessMessage : <Outlet />}
          </Suspense>
        </main>
      </div>
    </div>
  );
}