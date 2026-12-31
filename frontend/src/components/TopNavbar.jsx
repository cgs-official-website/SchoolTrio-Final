import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Menu, Search, Bell, RefreshCw, ChevronRight, X, AlertTriangle, ArrowLeft, LifeBuoy } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import RaiseTicketModal from './RaiseTicketModal';
import AcademicYearPicker from './AcademicYearPicker';
import { useNotifications } from '../context/NotificationContext';
import { noticesApi } from '../api/notices';
import { notificationsApi } from '../api/notifications';
import { FiSun, FiMoon } from 'react-icons/fi';
import { notifyDataChanged } from '../utils/liveData';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh';
import toast from 'react-hot-toast';

/**
 * Resolves the display identity for the TopNavbar.
 * In Parent Portal, reflects active child if resolved, or safe loading/fallback.
 * In Admin, Teacher, Super Admin portals, retains existing authenticated identity.
 */
export function resolveTopNavbarIdentity({ userProfile, activeChild = null, activeChildLoading = false, schoolName = '' } = {}) {
  const role = userProfile?.role?.toLowerCase();
  if (role === 'parent') {
    if (activeChildLoading) {
      return {
        isParent: true,
        loading: true,
        displayName: 'Loading...',
        subtitle: 'Loading child...',
        label: 'Active Child',
        avatarInitials: 'PA'
      };
    }
    if (activeChild) {
      const childName = activeChild.name || `${activeChild.firstName || ''} ${activeChild.lastName || ''}`.trim() || 'Student';
      const initials = (childName.replace(/[^a-zA-Z]/g, '').substring(0, 2) || 'ST').toUpperCase();
      return {
        isParent: true,
        loading: false,
        displayName: childName,
        subtitle: `Parent: ${userProfile?.name || userProfile?.email?.split('@')[0] || 'Parent'}`,
        label: 'Active Child',
        avatarInitials: initials
      };
    }
    return {
      isParent: true,
      loading: false,
      displayName: userProfile?.name || userProfile?.email?.split('@')[0] || 'Parent',
      subtitle: 'Parent Portal',
      label: null,
      avatarInitials: ((userProfile?.name || 'PA').substring(0, 2)).toUpperCase()
    };
  }

  const name = userProfile?.name || userProfile?.email?.split('@')[0] || 'User';
  return {
    isParent: false,
    loading: false,
    displayName: name,
    subtitle: schoolName || userProfile?.role || 'Portal',
    label: null,
    avatarInitials: (name.substring(0, 2)).toUpperCase()
  };
}

export function isAdminProfile(userProfile) {
  if (!userProfile) return false;
  const role = String(userProfile?.role || '').toLowerCase();
  const sysRole = String(userProfile?.systemRole || '').toUpperCase();
  if (
    role === 'admin' ||
    role === 'superadmin' ||
    role === 'school_admin' ||
    userProfile?.type === 'admin' ||
    userProfile?.loginPanel === 'admin' ||
    ['SUPER_ADMIN', 'SCHOOL_ADMIN', 'TENANT_ADMIN', 'ADMIN', 'PRINCIPAL'].includes(sysRole)
  ) {
    return true;
  }
  if (
    Array.isArray(userProfile?.roleAssignments) &&
    userProfile.roleAssignments.some((ra) => String(ra?.schoolRole?.loginPanel || '').toLowerCase() === 'admin')
  ) {
    return true;
  }
  return !['teacher', 'parent', 'student'].includes(role);
}

export function isNoticeUnread(notice, currentUserId) {
  return !notice?.viewedBy?.some(
    (v) => v && (v.uid === currentUserId || v.userId === currentUserId || v.parentUserId === currentUserId || v.id === currentUserId)
  );
}

export function isPersonalNotificationUnread(notif) {
  return !notif?.read && !notif?.isRead;
}

export function computeBellUnreadSummary({
  notifications = [],
  notices = [],
  unreadCounts = {},
  currentUserId = null,
  isAdminUser = false
} = {}) {
  const unreadNoticesCount = notices.filter((n) => isNoticeUnread(n, currentUserId)).length;
  const effectiveNotices = Math.max(unreadNoticesCount, unreadCounts?.noticeboard || 0);

  const unreadPersonal = notifications.filter(isPersonalNotificationUnread);
  const unreadLeaveNotifs = unreadPersonal.filter((n) => (n.sourceType || n.type) === 'leave_request').length;
  const unreadComplaintNotifs = unreadPersonal.filter((n) => (n.sourceType || n.type) === 'complaint').length;
  const unreadCanteenNotifs = unreadPersonal.filter((n) => (n.sourceType || n.type) === 'canteen_request').length;
  const unreadOtherNotifs = unreadPersonal.length - unreadLeaveNotifs - unreadComplaintNotifs - unreadCanteenNotifs;

  const extraServerNotifs = Math.max(0, (unreadCounts?.notifications || 0) - unreadPersonal.length);

  const leavesPending = isAdminUser ? (unreadCounts?.leaves || 0) : 0;
  const complaintsPending = isAdminUser ? (unreadCounts?.complaints || 0) : 0;
  const canteenPending = isAdminUser ? (unreadCounts?.canteen || 0) : 0;

  // Deduplicate school-wide workflow Notification rows against pending workflow module counts for admin
  const effectiveLeaves = isAdminUser ? Math.max(unreadLeaveNotifs, leavesPending) : unreadLeaveNotifs;
  const effectiveComplaints = isAdminUser ? Math.max(unreadComplaintNotifs, complaintsPending) : unreadComplaintNotifs;
  const effectiveCanteen = isAdminUser ? Math.max(unreadCanteenNotifs, canteenPending) : unreadCanteenNotifs;
  const effectiveChats = unreadCounts?.chats || 0;

  const totalUnread =
    effectiveNotices +
    unreadOtherNotifs +
    extraServerNotifs +
    effectiveLeaves +
    effectiveComplaints +
    effectiveCanteen +
    effectiveChats;

  return {
    totalUnread,
    hasUnread: totalUnread > 0,
    leavesPending,
    complaintsPending,
    canteenPending
  };
}

export function buildPendingAdminItems({ isAdminUser = false, unreadCounts = {} } = {}) {
  if (!isAdminUser) return [];
  const items = [];
  const leavesCount = unreadCounts?.leaves || 0;
  const canteenCount = unreadCounts?.canteen || 0;
  const complaintsCount = unreadCounts?.complaints || 0;

  if (leavesCount > 0) {
    items.push({
      id: 'pending_leaves',
      type: 'pending_leaves',
      title: 'Pending Leave Requests',
      description: `${leavesCount} pending leave ${leavesCount === 1 ? 'request' : 'requests'} awaiting review.`,
      count: leavesCount,
      path: '/admin/leaves',
      priority: 'high'
    });
  }
  if (canteenCount > 0) {
    items.push({
      id: 'pending_canteen',
      type: 'pending_canteen',
      title: 'Pending Canteen Requests',
      description: `${canteenCount} pending canteen ${canteenCount === 1 ? 'request' : 'requests'} awaiting action.`,
      count: canteenCount,
      path: '/admin/canteen',
      priority: 'normal'
    });
  }
  if (complaintsCount > 0) {
    items.push({
      id: 'pending_complaints',
      type: 'pending_complaints',
      title: 'Pending Complaints',
      description: `${complaintsCount} pending ${complaintsCount === 1 ? 'complaint' : 'complaints'} requiring attention.`,
      count: complaintsCount,
      path: '/admin',
      priority: 'high'
    });
  }
  return items;
}

export function getNotificationTargetPath(notice, userProfile) {
  const isAdmin = isAdminProfile(userProfile);
  const baseRoute = isAdmin ? 'admin' : (userProfile?.role?.toLowerCase() || 'admin');
  const sourceType = notice?.sourceType || notice?.type;

  if (sourceType === 'leave_request') return isAdmin ? '/admin/leaves' : `/${baseRoute}/leaves`;
  if (sourceType === 'canteen_request') return isAdmin ? '/admin/canteen' : `/${baseRoute}/canteen`;
  if (sourceType === 'complaint') return isAdmin ? '/admin' : `/${baseRoute}`;
  if (sourceType === 'admission_application') return '/admin/students';
  if (sourceType === 'transport') return '/parent/transport';
  if (sourceType === 'resource') return `/${baseRoute}/resources`;
  if (sourceType === 'attendance_pending') return `/${baseRoute}/attendance`;
  if (sourceType === 'substitution') return isAdmin ? '/admin/substitution' : '/teacher/substitutions';
  if (notice?.type === 'chat') return isAdmin ? '/admin/chats' : `/${baseRoute}/chat`;
  return null;
}

export default function TopNavbar({
  schoolName,
  schoolLogo,
  toggleSidebar,
  navItems = [],
  activeChild = null,
  activeChildLoading = false
}) {
  const { userProfile } = useAuth();
  const { unreadCounts, clearBadge, decrementBadge } = useNotifications();
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const dropdownRef = useRef(null);
  const [showTicketModal, setShowTicketModal] = useState(false);

  const isAdminUser = isAdminProfile(userProfile);

  const [notices, setNotices] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [badgePulse, setBadgePulse] = useState(false);
  const notifRef = useRef(null);
  const prevTotalUnreadRef = useRef(0);
  const baseTitleRef = useRef(typeof document !== 'undefined' ? document.title.replace(/^\(\d+\)\s*/, '') : 'SchoolTrio');
  // Unread chat count the user has already dismissed with "Mark all read"
  const [dismissedChats, setDismissedChats] = useState(0);
  const rawChatUnread = unreadCounts?.chats || 0;
  useEffect(() => {
    if (rawChatUnread < dismissedChats) setDismissedChats(rawChatUnread);
  }, [rawChatUnread, dismissedChats]);
  const noticeOnlyBell = ['teacher', 'parent'].includes(userProfile?.role?.toLowerCase());
  const chatUnread = noticeOnlyBell ? 0 : (rawChatUnread > dismissedChats ? rawChatUnread : 0);

  // Theme State
  const [isDarkMode, setIsDarkMode] = useState(() => {
    return localStorage.getItem('theme') === 'dark';
  });

  // Apply Theme on load and change
  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDarkMode]);

  const currentUserId = userProfile?.uid || userProfile?.id || userProfile?.userId;

  // Pending admin cards the user cleared with "Mark all read" ({ leaves: 1, ... }), kept across reloads
  const dismissedKey = `bellDismissed_${currentUserId}`;
  const [dismissedPending, setDismissedPending] = useState({});
  useEffect(() => {
    try {
      setDismissedPending(JSON.parse(localStorage.getItem(dismissedKey)) || {});
    } catch {
      setDismissedPending({});
    }
  }, [dismissedKey]);
  const saveDismissedPending = useCallback((next) => {
    setDismissedPending(next);
    try {
      localStorage.setItem(dismissedKey, JSON.stringify(next));
    } catch { }
  }, [dismissedKey]);
  // If some dismissed requests get resolved, lower the mark. Zero is skipped: counts are 0 until loaded.
  useEffect(() => {
    const lowered = { ...dismissedPending };
    let changed = false;
    ['leaves', 'canteen', 'complaints'].forEach((key) => {
      const count = unreadCounts?.[key] || 0;
      if (count > 0 && count < (lowered[key] || 0)) {
        lowered[key] = count;
        changed = true;
      }
    });
    if (changed) saveDismissedPending(lowered);
  }, [unreadCounts?.leaves, unreadCounts?.canteen, unreadCounts?.complaints, dismissedPending, saveDismissedPending]);

  const handleMarkNoticeAsRead = async (noticeId) => {
    if (!noticeId) return;
    const wasUnread = notices.some((n) => n.id === noticeId && isNoticeUnread(n, currentUserId));
    try {
      await noticesApi.markNoticeViewed(noticeId);
    } catch (err) {
      console.error("Error marking notice viewed:", err);
    }
    if (wasUnread && typeof decrementBadge === 'function') {
      decrementBadge('noticeboard', 1);
    }
    setNotices(prev => prev.map(n => {
      if (n.id === noticeId) {
        const viewedBy = Array.isArray(n.viewedBy) ? [...n.viewedBy] : [];
        if (!viewedBy.some(v => v && (v.uid === currentUserId || v.userId === currentUserId || v.parentUserId === currentUserId))) {
          viewedBy.push({ uid: currentUserId, userId: currentUserId, parentUserId: currentUserId, viewedAt: new Date().toISOString() });
        }
        return { ...n, viewedBy };
      }
      return n;
    }));
  };

  const handleMarkPersonalNotificationAsRead = async (notifId) => {
    if (!notifId) return;
    const target = notifications.find((n) => n.id === notifId);
    const wasUnread = target ? isPersonalNotificationUnread(target) : true;
    try {
      await notificationsApi.markNotificationRead(notifId);
    } catch (err) {
      console.error("Error marking personal notification read:", err);
    }
    if (wasUnread && typeof decrementBadge === 'function') {
      decrementBadge('notifications', 1);
      const sType = target?.sourceType || target?.type;
      if (isAdminUser && sType === 'leave_request') decrementBadge('leaves', 1);
      if (isAdminUser && sType === 'complaint') decrementBadge('complaints', 1);
      if (isAdminUser && sType === 'canteen_request') decrementBadge('canteen', 1);
    } else if (!decrementBadge) {
      clearBadge('notifications');
    }
    setNotifications(prev => prev.map(n => n.id === notifId ? { ...n, read: true } : n));
  };

  const handleMarkAllAsRead = async () => {
    setDismissedChats(rawChatUnread);
    clearBadge('notifications');
    clearBadge('noticeboard');
    // Sidebar badges keep showing real pending work; only the bell is cleared
    if (isAdminUser) {
      saveDismissedPending({
        leaves: unreadCounts?.leaves || 0,
        canteen: unreadCounts?.canteen || 0,
        complaints: unreadCounts?.complaints || 0
      });
    }
    const unreadNotices = notices.filter(n => !n.viewedBy?.some(v => v && (v.uid === currentUserId || v.userId === currentUserId || v.parentUserId === currentUserId)));

    // Mark unread notices on server
    unreadNotices.forEach(n => {
      if (n.id) noticesApi.markNoticeViewed(n.id).catch(() => { });
    });

    // Mark all personal & system notifications as read on server
    notificationsApi.markAllNotificationsRead().catch((err) => {
      console.error("Error marking all notifications read:", err);
    });

    // Optimistically update in local state
    setNotices(prev => prev.map(n => {
      const viewedBy = Array.isArray(n.viewedBy) ? [...n.viewedBy] : [];
      if (!viewedBy.some(v => v && (v.uid === currentUserId || v.userId === currentUserId || v.parentUserId === currentUserId))) {
        viewedBy.push({ uid: currentUserId, userId: currentUserId, parentUserId: currentUserId, viewedAt: new Date().toISOString() });
      }
      return { ...n, viewedBy };
    }));

    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  };

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setShowDropdown(false);
      }
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setShowNotifications(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!userProfile?.schoolId) {
      setNotices([]);
      setNotifications([]);
      return;
    }

    let isMounted = true;

    // Fetch authorized notices from REST API
    const fetchNotices = async () => {
      try {
        const res = await noticesApi.listNotices({ limit: 100 });
        if (isMounted) {
          const raw = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
          setNotices(raw);
        }
      } catch (err) {
        console.error("Error loading notices in TopNavbar from REST:", err);
      }
    };

    // Fetch authorized personal & system notifications from REST API
    const fetchNotifications = async () => {
      try {
        const res = await notificationsApi.listNotifications({ unread: true, limit: 100 });
        if (isMounted) {
          const raw = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
          setNotifications(raw);
        }
      } catch (err) {
        console.error("Error loading notifications in TopNavbar from REST:", err);
      }
    };

    fetchNotices();
    fetchNotifications();

    return () => {
      isMounted = false;
    };
  }, [userProfile?.schoolId, userProfile?.role, userProfile?.id, userProfile?.userId, userProfile?.uid, showNotifications, unreadCounts?.notifications, unreadCounts?.noticeboard]);

  const refreshNoticesAndAlerts = useCallback(async () => {
    if (!userProfile?.schoolId) return;
    try {
      const [nRes, alertRes] = await Promise.allSettled([
        noticesApi.listNotices({ limit: 100 }),
        notificationsApi.listNotifications({ unread: true, limit: 100 })
      ]);
      if (nRes.status === 'fulfilled') {
        const raw = Array.isArray(nRes.value?.data) ? nRes.value.data : (Array.isArray(nRes.value) ? nRes.value : []);
        setNotices(raw);
      }
      if (alertRes.status === 'fulfilled') {
        const raw = Array.isArray(alertRes.value?.data) ? alertRes.value.data : (Array.isArray(alertRes.value) ? alertRes.value : []);
        setNotifications(raw);
      }
    } catch { }
  }, [userProfile?.schoolId]);

  useLiveDataRefresh(
    refreshNoticesAndAlerts,
    [refreshNoticesAndAlerts],
    ['notices', 'notifications', 'canteen', 'leaves', 'leave', 'complaints', 'substitution', 'all']
  );

  // Periodic polling for incoming unread notifications / notices
  useEffect(() => {
    if (!userProfile?.schoolId) return;

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshNoticesAndAlerts();
      }
    }, 15000);

    return () => clearInterval(interval);
  }, [userProfile?.schoolId, refreshNoticesAndAlerts]);

  const allNotifications = [
    ...notifications.map(n => ({
      ...n,
      type: 'personal',
      sourceType: n.type,
      title: n.title || (
        n.type === 'transport' ? 'Transport Fee'
          : n.type === 'attendance_pending' ? 'Attendance Alert'
            : n.type === 'leave_request' ? 'Leave Request'
              : n.type === 'complaint' ? 'New Complaint'
                : n.type === 'canteen_request' ? 'Canteen Request'
                  : n.type === 'admission_application' ? 'New Admission Application'
                    : n.type === 'substitution' ? 'Substitution Alert'
                      : (n.type ? n.type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Notification')
      ),
      description: n.description || n.message,
      priority: n.priority || (['attendance_pending', 'leave_request', 'complaint'].includes(n.type) ? 'high' : 'normal'),
      createdAt: n.createdAt || new Date().toISOString()
    })),
    ...notices.map(n => ({ ...n, type: 'notice' }))
  ];

  if (chatUnread > 0) {
    allNotifications.push({
      id: 'unread_chats',
      type: 'chat',
      title: 'New Messages',
      description: `You have ${chatUnread} unread message(s).`,
      createdAt: new Date().toISOString()
    });
  }

  // Only unread items are listed; read ones disappear (e.g. after "Mark all read")
  const isNoticeViewed = n => n.viewedBy?.some(v => v && (v.uid === currentUserId || v.userId === currentUserId || v.parentUserId === currentUserId || v.id === currentUserId));
  // For admins these alerts are represented by the pending cards, so they are never listed twice
  const isAdminWorkflowRow = n => isAdminUser && ['canteen_request', 'leave_request', 'complaint'].includes(n.sourceType);
  for (let i = allNotifications.length - 1; i >= 0; i--) {
    const n = allNotifications[i];
    if ((n.type === 'notice' && isNoticeViewed(n)) || (n.type === 'personal' && (n.read || n.isRead || noticeOnlyBell || isAdminWorkflowRow(n)))) {
      allNotifications.splice(i, 1);
    }
  }

  allNotifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  // A dismissed card returns when the count grows or a new unread alert of that type arrives
  const bellCount = (key, type) => {
    const count = unreadCounts?.[key] || 0;
    const hasNewAlert = notifications.some(n => n.type === type && isPersonalNotificationUnread(n));
    return count > (dismissedPending[key] || 0) || hasNewAlert ? count : 0;
  };
  const bellPending = {
    leaves: bellCount('leaves', 'leave_request'),
    canteen: bellCount('canteen', 'canteen_request'),
    complaints: bellCount('complaints', 'complaint')
  };

  const pendingAdminItems = buildPendingAdminItems({ isAdminUser, unreadCounts: bellPending });

  // Count exactly what the panel lists, so the badge can never show a number with nothing behind it
  const { totalUnread, hasUnread } = computeBellUnreadSummary({
    notifications: allNotifications.filter(n => n.type === 'personal'),
    notices: allNotifications.filter(n => n.type === 'notice'),
    unreadCounts: { ...bellPending, chats: chatUnread },
    currentUserId,
    isAdminUser
  });

  useEffect(() => {
    if (totalUnread > prevTotalUnreadRef.current) {
      setBadgePulse(true);
      const timer = setTimeout(() => setBadgePulse(false), 2500);
      prevTotalUnreadRef.current = totalUnread;
      return () => clearTimeout(timer);
    }
    prevTotalUnreadRef.current = totalUnread;
  }, [totalUnread]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const cleanCurrent = document.title.replace(/^\(\d+\)\s*/, '');
    if (cleanCurrent) {
      baseTitleRef.current = cleanCurrent;
    }
    document.title = totalUnread > 0 ? `(${totalUnread}) ${baseTitleRef.current}` : baseTitleRef.current;
  }, [totalUnread]);

  useEffect(() => {
    return () => {
      if (typeof document !== 'undefined') {
        document.title = baseTitleRef.current;
      }
    };
  }, []);

  const handleRefresh = () => {
    setIsRefreshing(true);
    notifyDataChanged('all');
    setTimeout(() => {
      setIsRefreshing(false);
      toast.success('Live data refreshed seamlessly!');
    }, 400);
  };

  const handleSearch = (e) => {
    e.preventDefault();
    if (filteredNavItems.length > 0) {
      navigate(filteredNavItems[0].path);
      setShowDropdown(false);
      setSearchQuery('');
    }
  };

  const filteredNavItems = navItems.filter(item =>
    item.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const getInitials = (name, email) => {
    if (name) return name.substring(0, 2).toUpperCase();
    if (email) return email.substring(0, 2).toUpperCase();
    return 'U';
  };

  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);

  return (
    <header className="bg-white dark:bg-slate-900 rounded-none lg:rounded-[2rem] shadow-[0_8px_30px_rgb(0,0,0,0.04)] h-16 lg:h-[4.5rem] shrink-0 flex items-center justify-between px-4 lg:px-8 z-30 relative min-w-0">
      {/* Left Group: Menu/Arrow + Search */}
      <div className="flex items-center flex-1 min-w-0 gap-2 lg:gap-4">
        {/* Left section: Mobile menu & Logo (if needed) */}
        <div className={`flex items-center gap-2 sm:gap-4 shrink-0 ${isMobileSearchOpen ? 'hidden md:flex' : 'flex'}`}>
          <button
            onClick={() => navigate(-1)}
            className="p-2 -ml-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center gap-1 transition-colors"
            title="Go Back"
          >
            <ArrowLeft size={20} />
          </button>

          {toggleSidebar && (
            <button
              onClick={toggleSidebar}
              className="lg:hidden p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700"
            >
              <Menu size={24} />
            </button>
          )}
        </div>

        {/* Search Bar Wrapper */}
        <div className={`absolute inset-0 px-4 flex items-center z-40 bg-white dark:bg-slate-900 md:relative md:inset-auto md:px-0 md:bg-transparent md:flex md:w-64 lg:w-80 md:ml-2 lg:ml-4 h-10 md:z-20 ${isMobileSearchOpen ? 'flex' : 'hidden md:flex'}`}>
          <form onSubmit={handleSearch} className="relative w-full h-10 transition-all duration-300 ease-out" ref={dropdownRef}>
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none z-10">
              <Search size={18} className="text-slate-400 dark:text-slate-300" />
            </div>
            <input
              type="text"
              className="block w-full h-full pl-10 pr-10 border border-slate-200 dark:border-slate-700 md:border-transparent rounded-2xl text-sm bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:bg-white focus:border-primary-200 focus:shadow-md transition-all duration-300 ease-out"
              placeholder="Search modules..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setShowDropdown(true);
              }}
              onFocus={() => setShowDropdown(true)}
              autoFocus={isMobileSearchOpen}
            />
            {/* Close Search Mobile / Clear Search Desktop */}
            {(searchQuery.length > 0 || isMobileSearchOpen) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setShowDropdown(false);
                  if (isMobileSearchOpen) setIsMobileSearchOpen(false);
                }}
                className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 transition-colors"
              >
                <X size={16} />
              </button>
            )}

            {/* Search Dropdown */}
            {showDropdown && searchQuery && (
              <div className="absolute top-full left-0 mt-2 w-full min-w-[300px] bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-800 overflow-hidden z-50 max-h-64 overflow-y-auto custom-scrollbar animate-fade-in-up">
                {filteredNavItems.length > 0 ? (
                  <ul className="py-2">
                    {filteredNavItems.map((item, idx) => (
                      <li key={idx}>
                        <button
                          type="button"
                          onClick={() => {
                            navigate(item.path);
                            setShowDropdown(false);
                            setSearchQuery('');
                            setIsMobileSearchOpen(false);
                          }}
                          className="w-full flex items-center justify-between px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800 text-left transition-colors"
                        >
                          <div className="flex items-center gap-3">
                            <div className="text-slate-400 dark:text-slate-300">
                              <item.icon size={18} />
                            </div>
                            <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{item.name}</span>
                          </div>
                          <ChevronRight size={16} className="text-slate-300" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="px-4 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                    No modules found matching "{searchQuery}"
                  </div>
                )}
              </div>
            )}
          </form>
        </div>
      </div>

      {/* Right section: Icons & Profile */}
      <div className={`flex items-center gap-2 sm:gap-4 shrink-0 min-w-0 ${isMobileSearchOpen ? 'hidden md:flex' : 'flex'}`}>

        {/* Mobile Search Icon (Instead of full bar) */}
        <button
          onClick={() => setIsMobileSearchOpen(true)}
          className="md:hidden p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-colors shrink-0"
        >
          <Search size={20} />
        </button>
        {isAdminUser && <AcademicYearPicker />}
        <button
          onClick={handleRefresh}
          className={`p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-all shrink-0 ${isRefreshing ? 'animate-spin text-primary-500' : ''}`}
          title="Refresh"
        >
          <RefreshCw size={20} />
        </button>

        <button
          onClick={() => setIsDarkMode(!isDarkMode)}
          className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-colors shrink-0"
          title="Toggle Theme"
        >
          {isDarkMode ? <FiSun size={20} /> : <FiMoon size={20} />}
        </button>

        <div className="relative shrink-0" ref={notifRef}>
          <button
            type="button"
            onClick={() => setShowNotifications(!showNotifications)}
            className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-colors relative"
            title="Notifications"
            aria-label={hasUnread ? `${totalUnread} new notifications` : 'Notifications'}
            data-testid="notification-bell-button"
          >
            <Bell size={20} />
            {hasUnread && (
              <span
                data-testid="notification-bell-badge"
                aria-label={`${totalUnread} new notifications`}
                className={`absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 bg-red-600 text-white text-[10px] font-bold leading-none rounded-full border-2 border-white dark:border-slate-900 flex items-center justify-center ${badgePulse ? 'animate-pulse' : ''}`}
              >
                {totalUnread > 99 ? '99+' : totalUnread}
              </span>
            )}
          </button>

          {/* Raise Support Ticket Button (Admin Only) */}
          {isAdminUser && (
            <>
              <button
                onClick={() => setShowTicketModal(true)}
                className="p-2 text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 dark:hover:bg-slate-800 rounded-full transition-colors relative"
                title="Raise Support Ticket to Zuna"
              >
                <LifeBuoy size={20} />
              </button>

              <RaiseTicketModal
                isOpen={showTicketModal}
                onClose={() => setShowTicketModal(false)}
              />
            </>
          )}

          {showNotifications && (
            <div className="absolute top-full right-0 sm:right-0 mt-2 w-[calc(100vw-2rem)] sm:w-80 max-w-sm bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-800 overflow-hidden z-50 flex flex-col animate-fade-in-up">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-800/50">
                <h3 className="font-semibold text-slate-900 dark:text-white">Notifications</h3>
                <div className="flex items-center gap-3">
                  {hasUnread && (
                    <button
                      onClick={handleMarkAllAsRead}
                      className="text-xs font-bold text-primary-600 hover:text-primary-700 transition-colors"
                    >
                      Mark all read
                    </button>
                  )}
                  <span data-testid="notification-header-count" className="text-xs font-medium bg-primary-100 text-primary-700 px-2 py-0.5 rounded-full">
                    {totalUnread} new
                  </span>
                </div>
              </div>
              <div className="max-h-[28rem] overflow-y-auto custom-scrollbar">
                {pendingAdminItems.length === 0 && allNotifications.length === 0 ? (
                  <div className="p-8 text-center text-slate-500 dark:text-slate-400">
                    <Bell size={32} className="mx-auto mb-3 text-slate-300" />
                    <p className="text-sm font-medium">No new notifications</p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {pendingAdminItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`pending-item-${item.type}`}
                        onClick={() => {
                          setShowNotifications(false);
                          navigate(item.path);
                        }}
                        className="w-full text-left p-4 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer bg-amber-50/40 dark:bg-amber-950/20 flex items-start gap-3"
                      >
                        <div className={`shrink-0 mt-1 ${item.priority === 'high' ? 'text-red-500' : 'text-primary-500'}`}>
                          {item.priority === 'high' ? <AlertTriangle size={16} /> : <Bell size={16} />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{item.title}</p>
                            <span className="shrink-0 text-[10px] font-bold bg-red-600 text-white px-1.5 py-0.5 rounded-full">
                              {item.count}
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-1 line-clamp-2 leading-relaxed">
                            {item.description}
                          </p>
                        </div>
                      </button>
                    ))}
                    {allNotifications.map((notice) => {
                      const isUnread = notice.type === 'notice'
                        ? isNoticeUnread(notice, currentUserId)
                        : notice.type === 'personal'
                          ? isPersonalNotificationUnread(notice)
                          : true;

                      return (
                        <div
                          key={notice.id}
                          onClick={() => {
                            if (notice.type === 'notice') {
                              handleMarkNoticeAsRead(notice.id);
                            }
                            if (notice.type === 'personal') {
                              handleMarkPersonalNotificationAsRead(notice.id);
                            }
                            const targetPath = getNotificationTargetPath(notice, userProfile);
                            if (targetPath && (notice.type === 'chat' || notice.type === 'personal')) {
                              setShowNotifications(false);
                              navigate(targetPath);
                            }
                          }}
                          className={`p-4 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer ${notice.priority === 'high' || notice.type !== 'notice' ? 'bg-red-50/10' : ''} ${isUnread ? 'bg-primary-50/30' : 'opacity-70'}`}
                        >
                          <div className="flex gap-3">
                            <div className={`shrink-0 mt-1 ${notice.priority === 'high' ? 'text-red-500' : notice.sourceType === 'substitution' ? 'text-emerald-600' : 'text-primary-500'}`}>
                              {notice.priority === 'high' ? <AlertTriangle size={16} /> : notice.sourceType === 'substitution' ? <RefreshCw size={16} /> : <Bell size={16} />}
                            </div>
                            <div>
                              <p className="text-sm font-bold text-slate-900 dark:text-white line-clamp-1">{notice.title}</p>
                              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-1 line-clamp-2 leading-relaxed">{notice.description || notice.message}</p>
                              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-2 font-bold">
                                {new Date(notice.createdAt).toLocaleDateString('en-GB')}
                              </p>
                            </div>
                            {isUnread && (notice.type === 'notice' || notice.type === 'personal') && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (notice.type === 'notice') {
                                    handleMarkNoticeAsRead(notice.id);
                                  } else {
                                    handleMarkPersonalNotificationAsRead(notice.id);
                                  }
                                }}
                                className="ml-auto mt-1 shrink-0 w-2.5 h-2.5 bg-primary-500 rounded-full self-start hover:scale-125 transition-transform"
                                title="Mark as read"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="p-3 border-t border-slate-100 dark:border-slate-800 text-center bg-slate-50/50 dark:bg-slate-800/50">
                <button
                  onClick={() => {
                    setShowNotifications(false);
                    const baseRoute = userProfile?.role?.toLowerCase() || 'admin';
                    // The superadmin module might use a different noticeboard path, or none at all, but we map to /notices safely
                    navigate(`/${baseRoute}/notices`);
                  }}
                  className="text-xs font-semibold text-primary-600 hover:text-primary-700 transition-colors"
                >
                  View All Notices
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="hidden sm:block h-6 w-px bg-slate-200 dark:bg-slate-700 mx-1 shrink-0"></div>

        {/* User / Active Child Profile */}
        <div className="flex items-center gap-3 pl-1 min-w-0 shrink-0">
          {userProfile?.role === 'parent' ? (
            activeChildLoading ? (
              <div
                data-testid="topnavbar-loading-child"
                className="hidden md:flex flex-col text-right min-w-0"
              >
                <p className="text-xs text-slate-400 dark:text-slate-500 animate-pulse font-medium">Loading child...</p>
              </div>
            ) : activeChild ? (
              <div
                data-testid="topnavbar-active-child-container"
                className="hidden md:flex flex-col text-right min-w-0 max-w-xs lg:max-w-sm overflow-hidden group"
              >
                <div className="flex items-center justify-end gap-1.5">
                  <span
                    data-testid="topnavbar-active-child-label"
                    className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-primary-100 dark:bg-primary-900/40 text-primary-700 dark:text-primary-300 shrink-0"
                  >
                    Active Child
                  </span>
                  <p
                    data-testid="topnavbar-active-child-name"
                    className="text-sm font-bold text-slate-900 dark:text-white truncate"
                  >
                    {activeChild.name || `${activeChild.firstName || ''} ${activeChild.lastName || ''}`.trim() || 'Student'}
                  </p>
                </div>
                <p
                  data-testid="topnavbar-parent-identity"
                  className="text-[11px] text-slate-400 dark:text-slate-500 font-medium truncate"
                  title={`Parent Account: ${userProfile?.name || userProfile?.email || 'Parent'}`}
                >
                  Parent: {userProfile?.name || userProfile?.email?.split('@')[0] || 'Parent'}
                </p>
              </div>
            ) : (
              <div
                data-testid="topnavbar-parent-fallback-container"
                className="hidden md:flex flex-col text-right min-w-0 max-w-xs lg:max-w-sm overflow-hidden group"
              >
                <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  {userProfile?.name || userProfile?.email?.split('@')[0] || 'User'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider">
                  Parent Portal
                </p>
              </div>
            )
          ) : (
            <div className="hidden md:flex flex-col text-right min-w-0 max-w-xs lg:max-w-sm overflow-hidden group">
              <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {userProfile?.name || userProfile?.email?.split('@')[0] || 'User'}
              </p>
              <div className="overflow-hidden whitespace-nowrap">
                <p className="text-xs text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider inline-block animate-marquee hover-pause pr-8">
                  {schoolName || userProfile?.role || 'Portal'}
                </p>
              </div>
            </div>
          )}
          <div
            data-testid="topnavbar-avatar"
            className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-sm shrink-0 shadow-sm relative z-10 overflow-hidden ${schoolLogo ? 'bg-white dark:bg-slate-900' : (userProfile?.role === 'parent' && activeChild ? 'bg-primary-600 text-white' : 'bg-emerald-500 text-white')}`}
          >
            {schoolLogo ? (
              <img src={schoolLogo} alt="School Logo" className="w-full h-full object-contain" />
            ) : (
              userProfile?.role === 'parent' && activeChild
                ? getInitials(activeChild.name || activeChild.firstName, null)
                : getInitials(userProfile?.name, userProfile?.email)
            )}
          </div>
        </div>
      </div>

    </header>
  );
}
