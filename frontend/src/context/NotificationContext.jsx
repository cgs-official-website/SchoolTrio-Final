import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { noticesApi } from '../api/notices';
import { chatsApi } from '../api/chats';
import { notificationsApi } from '../api/notifications';
import { getUnreadResourceCount } from '../api/academic-resources';
import { leavesApi } from '../api/leaves';
import { canteenApi } from '../api/canteen';
import { complaintsApi } from '../api/complaints';
import { getMyUnseenSubstitutionCount } from '../api/substitution';
import { LIVE_DATA_EVENT, LIVE_DATA_CHANNEL, LIVE_DATA_STORAGE_KEY, notifyDataChanged } from '../utils/liveData';

// Same type strings the backend stores for module-specific notification alerts
const RESOURCE_NOTIFICATION_TYPE = 'resource';
const EXAM_PUBLISHED_NOTIFICATION_TYPE = 'exam_published';
const PAYSLIP_RELEASED_NOTIFICATION_TYPE = 'payslip_released';

const EMPTY_UNREAD_COUNTS = {
  noticeboard: 0,
  homework: 0,
  complaints: 0,
  leaves: 0,
  canteen: 0,
  chats: 0,
  notifications: 0,
  resources: 0,
  transport: 0,
  ptm: 0,
  attendance: 0,
  performance: 0,
  report_card: 0,
  exams: 0,
  salary: 0,
  substitution: 0
};

/**
 * Shared response count extractor supporting wrapped `{ data: { count } }` and raw `{ count }`.
 */
export function readCount(res) {
  return res?.data?.unseenCount ?? res?.data?.count ?? res?.count ?? 0;
}

/**
 * Maps sidebar moduleKey to backend Notification.type string.
 */
export const MODULE_NOTIFICATION_TYPES = {
  resources: RESOURCE_NOTIFICATION_TYPE,
  transport: 'transport',
  ptm: 'ptm',
  attendance: 'attendance',
  performance: 'performance',
  report_card: 'report_card',
  canteen: 'canteen',
  leaves: 'leave',
  substitution: 'substitution'
};

export function resolveNotificationTypeForModule(moduleKey, isTeacherPortalUser = false) {
  if (moduleKey === 'homework') {
    return isTeacherPortalUser ? 'homework_submission' : 'homework';
  }
  return MODULE_NOTIFICATION_TYPES[moduleKey] || null;
}

const NotificationContext = createContext();

export const useNotifications = () => useContext(NotificationContext);

export const NotificationProvider = ({ children }) => {
  const { userProfile, currentUser } = useAuth();
  const schoolId = userProfile?.schoolId;
  const role = userProfile?.role?.toLowerCase();
  const isAdminAccount =
    role === 'admin' ||
    role === 'superadmin' ||
    role === 'school_admin' ||
    userProfile?.loginPanel === 'admin' ||
    (Array.isArray(userProfile?.roleAssignments) &&
      userProfile.roleAssignments.some((ra) => String(ra?.schoolRole?.loginPanel || '').toLowerCase() === 'admin'));
  const isParentUser = role === 'parent';
  const isTeacherPortalUser =
    !isAdminAccount &&
    !isParentUser &&
    role !== 'student' &&
    (role === 'teacher' ||
      String(userProfile?.loginPanel || '').toLowerCase() === 'teacher' ||
      String(userProfile?.staffProfile?.staffType || '').toLowerCase() === 'teaching');

  const [unreadCounts, setUnreadCounts] = useState(EMPTY_UNREAD_COUNTS);

  const [lastViewed, setLastViewed] = useState({
    noticeboard: localStorage.getItem('lastViewed_noticeboard') || '1970-01-01T00:00:00.000Z',
    homework: localStorage.getItem('lastViewed_homework') || '1970-01-01T00:00:00.000Z',
    notifications: localStorage.getItem('lastViewed_notifications') || '1970-01-01T00:00:00.000Z'
  });

  const decrementBadge = useCallback((moduleKey, amount = 1) => {
    if (!moduleKey) return;
    setUnreadCounts((prev) => ({
      ...prev,
      [moduleKey]: Math.max(0, (prev[moduleKey] || 0) - amount)
    }));
  }, []);

  const setModuleBadgeCount = useCallback((moduleKey, nextCount) => {
    if (!moduleKey) return;
    const safeCount = Math.max(0, Number(nextCount) || 0);
    setUnreadCounts((prev) => ({
      ...prev,
      [moduleKey]: safeCount
    }));
  }, []);

  const refreshSubstitutionBadge = useCallback(async () => {
    if (!schoolId || !currentUser || !isTeacherPortalUser) return;
    try {
      const res = await getMyUnseenSubstitutionCount();
      setUnreadCounts((prev) => ({
        ...prev,
        substitution: Math.max(0, Number(readCount(res)) || 0)
      }));
    } catch (err) {
      console.error('Error fetching substitution unseen count:', err);
    }
  }, [schoolId, currentUser, isTeacherPortalUser]);

  const refreshModuleBadge = useCallback(async (moduleKey) => {
    if (!schoolId || !currentUser || !moduleKey) return;
    try {
      if (moduleKey === 'canteen') {
        const [res, notifRes] = await Promise.allSettled([
          isParentUser
            ? notificationsApi.getUnreadNotificationCount({ type: 'canteen' })
            : (isAdminAccount || role === 'staff' ? canteenApi.getPendingCanteenCount() : Promise.resolve(null)),
          notificationsApi.getUnreadNotificationCount()
        ]);
        setUnreadCounts((prev) => ({
          ...prev,
          ...(res.status === 'fulfilled' && res.value !== null ? { canteen: readCount(res.value) } : {}),
          ...(notifRes.status === 'fulfilled' ? { notifications: readCount(notifRes.value) } : {})
        }));
      } else if (moduleKey === 'leaves' || moduleKey === 'leave') {
        const [res, notifRes] = await Promise.allSettled([
          isAdminAccount
            ? leavesApi.getPendingLeavesCount()
            : (isTeacherPortalUser || isParentUser
              ? notificationsApi.getUnreadNotificationCount({ type: 'leave' })
              : Promise.resolve(null)),
          notificationsApi.getUnreadNotificationCount()
        ]);
        setUnreadCounts((prev) => ({
          ...prev,
          ...(res.status === 'fulfilled' && res.value !== null ? { leaves: readCount(res.value) } : {}),
          ...(notifRes.status === 'fulfilled' ? { notifications: readCount(notifRes.value) } : {})
        }));
      } else if (moduleKey === 'complaints') {
        if (!isAdminAccount) return;
        const [res, notifRes] = await Promise.allSettled([
          complaintsApi.getPendingComplaintsCount(),
          notificationsApi.getUnreadNotificationCount()
        ]);
        setUnreadCounts((prev) => ({
          ...prev,
          ...(res.status === 'fulfilled' ? { complaints: readCount(res.value) } : {}),
          ...(notifRes.status === 'fulfilled' ? { notifications: readCount(notifRes.value) } : {})
        }));
      } else if (moduleKey === 'substitution') {
        await refreshSubstitutionBadge();
      } else if (moduleKey === 'notifications') {
        const res = await notificationsApi.getUnreadNotificationCount();
        setUnreadCounts((prev) => ({ ...prev, notifications: readCount(res) }));
      }
    } catch (err) {
      console.error(`Error refreshing ${moduleKey} badge count:`, err);
    }
  }, [schoolId, currentUser, isParentUser, isAdminAccount, isTeacherPortalUser, role, refreshSubstitutionBadge]);

  const clearBadge = useCallback((moduleKey) => {
    if (!moduleKey) return;
    const now = new Date().toISOString();
    localStorage.setItem(`lastViewed_${moduleKey}`, now);
    setLastViewed(prev => ({ ...prev, [moduleKey]: now }));
    setUnreadCounts(prev => ({ ...prev, [moduleKey]: 0 }));

    const currentUserId = userProfile?.id || userProfile?.userId || userProfile?.uid || currentUser?.uid;

    // Auto-mark unread notices as viewed for current user when noticeboard is opened
    if (moduleKey === 'noticeboard' && currentUserId) {
      noticesApi.listNotices({ limit: 100 }).then(res => {
        const notices = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        notices.forEach(n => {
          const alreadyViewed = n.viewedBy?.some(v => v && (v.uid === currentUserId || v.userId === currentUserId || v.parentUserId === currentUserId));
          if (!alreadyViewed && n.id) {
            noticesApi.markNoticeViewed(n.id).catch(() => { });
          }
        });
      }).catch(() => { });
      return;
    }

    // Opening Grades & Exams = teacher has seen newly published exams
    if (moduleKey === 'exams') {
      notificationsApi
        .markAllNotificationsRead({ type: EXAM_PUBLISHED_NOTIFICATION_TYPE })
        .then(() => notifyDataChanged('notifications'))
        .catch(() => { });
    }

    // Opening My Salary = staff member has seen newly released payslip alerts
    if (moduleKey === 'salary') {
      notificationsApi
        .markAllNotificationsRead({ type: PAYSLIP_RELEASED_NOTIFICATION_TYPE })
        .then(() => notifyDataChanged('notifications'))
        .catch(() => { });
    }

    // Auto-mark personal notifications as read when notifications panel is opened
    if (moduleKey === 'notifications') {
      notificationsApi.markAllNotificationsRead().catch(() => { });
      return;
    }

    // Admin leaves/canteen badges track pending backlogs, not personal Notification rows
    if (isAdminAccount && (moduleKey === 'leaves' || moduleKey === 'canteen')) {
      return;
    }
    if (role === 'staff' && !isTeacherPortalUser && moduleKey === 'canteen') {
      return;
    }

    const notifType = resolveNotificationTypeForModule(moduleKey, isTeacherPortalUser);
    if (notifType) {
      notificationsApi
        .markAllNotificationsRead({ type: notifType })
        .then(() => notifyDataChanged('notifications'))
        .catch(() => { });
    }
  }, [userProfile?.id, userProfile?.userId, userProfile?.uid, currentUser?.uid, isAdminAccount, isTeacherPortalUser, role]);

  useEffect(() => {
    if (!schoolId || !currentUser) {
      setUnreadCounts(EMPTY_UNREAD_COUNTS);
      return;
    }

    let isMounted = true;

    // 1. Noticeboard Unread Fetch (REST API using authoritative PostgreSQL viewedBy)
    const currentUserId = userProfile?.id || userProfile?.userId || userProfile?.uid || currentUser?.uid;

    const fetchNoticeUnread = async () => {
      try {
        const res = await noticesApi.listNotices({ limit: 100 });
        if (!isMounted) return;
        const notices = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        const lastViewedNotice = localStorage.getItem('lastViewed_noticeboard') || lastViewed.noticeboard;
        const count = notices.filter((n) => {
          const isViewed = n.viewedBy?.some((v) => v && (v.uid === currentUserId || v.userId === currentUserId || v.parentUserId === currentUserId));
          const isOlderThanViewed = lastViewedNotice && new Date(n.createdAt) <= new Date(lastViewedNotice);
          return !isViewed && !isOlderThanViewed;
        }).length;
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, noticeboard: count }));
      } catch (err) {
        console.error("Error fetching notice unread count from REST:", err);
      }
    };

    // 2. Chats Unread Fetch (REST API)
    const fetchChatUnread = async () => {
      if (!isParentUser && !isTeacherPortalUser) return;
      try {
        const res = await chatsApi.getUnreadChatCount();
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, chats: readCount(res) }));
      } catch (err) {
        console.error("Error fetching chat unread count from REST:", err);
      }
    };

    // 3. Personal / System Notifications Unread Fetch (REST API)
    const fetchNotificationUnread = async () => {
      try {
        const res = await notificationsApi.getUnreadNotificationCount();
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, notifications: readCount(res) }));
      } catch (err) {
        console.error("Error fetching personal notifications unread count from REST:", err);
      }
    };

    // 4. Homework Unread Fetch (Teacher: submission alerts; Parent: unread homework alerts)
    const fetchHomeworkUnread = async () => {
      if (!isParentUser && !isTeacherPortalUser) return;
      try {
        const type = isTeacherPortalUser ? 'homework_submission' : 'homework';
        const res = await notificationsApi.getUnreadNotificationCount({ type });
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, homework: readCount(res) }));
      } catch (err) {
        console.error("Error fetching homework unread count from REST:", err);
      }
    };

    // 5. Leaves Unread/Pending Fetch (Admin: school pending; Teacher/Parent: unread 'leave' alerts)
    const fetchLeavesPending = async () => {
      if (!isAdminAccount && !isTeacherPortalUser && !isParentUser) return;
      try {
        const res = isAdminAccount
          ? await leavesApi.getPendingLeavesCount()
          : await notificationsApi.getUnreadNotificationCount({ type: 'leave' });
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, leaves: readCount(res) }));
      } catch (err) {
        console.error("Error fetching leaves badge count from REST:", err);
      }
    };

    // 6. Canteen Fetch (Admin/Staff: pending backlog; Parent: unread 'canteen' alerts)
    const fetchCanteenPending = async () => {
      if (!isAdminAccount && role !== 'staff' && !isParentUser) return;
      try {
        const res = isParentUser
          ? await notificationsApi.getUnreadNotificationCount({ type: 'canteen' })
          : await canteenApi.getPendingCanteenCount();
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, canteen: readCount(res) }));
      } catch (err) {
        console.error("Error fetching canteen badge count from REST:", err);
      }
    };

    // 7. Complaints Pending Fetch (REST API — Admin only)
    const fetchComplaintsPending = async () => {
      if (!isAdminAccount) return;
      try {
        const res = await complaintsApi.getPendingComplaintsCount();
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, complaints: readCount(res) }));
      } catch (err) {
        console.error("Error fetching pending complaints count from REST:", err);
      }
    };

    // 8. Resources Unread Fetch (REST API)
    const fetchResourceUnread = async () => {
      if (!isParentUser && !isTeacherPortalUser && role !== 'staff') return;
      try {
        const res = await getUnreadResourceCount();
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, resources: readCount(res) }));
      } catch (err) {
        console.error("Error fetching resources unread count from REST:", err);
      }
    };

    const fetchTypedNotification = async (moduleKey, type, allowed) => {
      if (!allowed) return;
      try {
        const res = await notificationsApi.getUnreadNotificationCount({ type });
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, [moduleKey]: readCount(res) }));
      } catch (err) {
        console.error(`Error fetching ${moduleKey} unread count from REST:`, err);
      }
    };

    const fetchTransportUnread = () => fetchTypedNotification('transport', 'transport', isParentUser);
    const fetchPtmUnread = () => fetchTypedNotification('ptm', 'ptm', isParentUser || isTeacherPortalUser);
    const fetchAttendanceUnread = () => fetchTypedNotification('attendance', 'attendance', isParentUser);
    const fetchPerformanceUnread = () => fetchTypedNotification('performance', 'performance', isParentUser);
    const fetchReportCardUnread = () => fetchTypedNotification('report_card', 'report_card', isParentUser);
    const fetchSubstitutionUnread = async () => {
      if (!isTeacherPortalUser) return;
      try {
        const res = await getMyUnseenSubstitutionCount();
        if (!isMounted) return;
        setUnreadCounts((prev) => ({ ...prev, substitution: readCount(res) }));
      } catch (err) {
        console.error('Error fetching substitution unseen count from REST:', err);
      }
    };

    // 10. Exam published alerts (teachers/staff): unread notifications of type 'exam_published'
    const fetchExamUnread = async () => {
      if (isAdminAccount || isParentUser || (!isTeacherPortalUser && role !== 'teacher' && role !== 'staff')) return;
      try {
        const res = await notificationsApi.getUnreadNotificationCount({ type: EXAM_PUBLISHED_NOTIFICATION_TYPE });
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, exams: readCount(res) }));
      } catch (err) {
        console.error("Error fetching exam unread count from REST:", err);
      }
    };

    // 11. Payslip released alerts (teachers/staff): unread notifications of type 'payslip_released'
    const fetchSalaryUnread = async () => {
      if (isAdminAccount || isParentUser || (!isTeacherPortalUser && role !== 'teacher' && role !== 'staff')) return;
      try {
        const res = await notificationsApi.getUnreadNotificationCount({ type: PAYSLIP_RELEASED_NOTIFICATION_TYPE });
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, salary: readCount(res) }));
      } catch (err) {
        console.error("Error fetching salary unread count from REST:", err);
      }
    };

    const refreshAll = () => {
      fetchNoticeUnread();
      fetchChatUnread();
      fetchNotificationUnread();
      fetchHomeworkUnread();
      fetchLeavesPending();
      fetchCanteenPending();
      fetchComplaintsPending();
      fetchResourceUnread();
      fetchTransportUnread();
      fetchPtmUnread();
      fetchAttendanceUnread();
      fetchPerformanceUnread();
      fetchReportCardUnread();
      fetchExamUnread();
      fetchSalaryUnread();
      fetchSubstitutionUnread();
    };

    refreshAll();

    const handleLiveDataUpdate = (entity) => {
      if (!isMounted) return;
      if (entity === 'notices' || entity === 'all') fetchNoticeUnread();
      if (entity === 'homework' || entity === 'notifications' || entity === 'all') fetchHomeworkUnread();
      if (entity === 'leaves' || entity === 'leave' || entity === 'notifications' || entity === 'all') {
        fetchLeavesPending();
        fetchNotificationUnread();
      }
      if (entity === 'canteen' || entity === 'notifications' || entity === 'all') {
        fetchCanteenPending();
        fetchNotificationUnread();
      }
      if (entity === 'complaints' || entity === 'all') {
        fetchComplaintsPending();
        fetchNotificationUnread();
      }
      if (entity === 'chats' || entity === 'chats-read' || entity === 'all') fetchChatUnread();
      if (entity === 'notifications' || entity === 'all') fetchNotificationUnread();
      if (entity === 'resources' || entity === 'notifications' || entity === 'all') fetchResourceUnread();
      if (entity === 'transport' || entity === 'notifications' || entity === 'all') fetchTransportUnread();
      if (entity === 'ptm' || entity === 'notifications' || entity === 'all') fetchPtmUnread();
      if (entity === 'attendance' || entity === 'notifications' || entity === 'all') fetchAttendanceUnread();
      if (entity === 'performance' || entity === 'notifications' || entity === 'all') fetchPerformanceUnread();
      if (entity === 'exams' || entity === 'marks' || entity === 'report_card' || entity === 'notifications' || entity === 'all') {
        fetchReportCardUnread();
        fetchExamUnread();
      }
      if (entity === 'payroll' || entity === 'salary' || entity === 'notifications' || entity === 'all') fetchSalaryUnread();
      if (entity === 'substitution' || entity === 'notifications' || entity === 'all') {
        fetchSubstitutionUnread();
        fetchNotificationUnread();
      }
    };

    const handleCustomEvent = (event) => {
      const updatedEntity = event.detail?.entity || 'all';
      handleLiveDataUpdate(updatedEntity);
    };
    window.addEventListener(LIVE_DATA_EVENT, handleCustomEvent);

    let bc = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel(LIVE_DATA_CHANNEL);
        bc.onmessage = (msgEvent) => {
          const updatedEntity = msgEvent.data?.entity || 'all';
          handleLiveDataUpdate(updatedEntity);
        };
      } catch { }
    }

    const handleStorage = (storageEvent) => {
      if (storageEvent.key === LIVE_DATA_STORAGE_KEY && storageEvent.newValue) {
        try {
          const data = JSON.parse(storageEvent.newValue);
          const updatedEntity = data?.entity || 'all';
          handleLiveDataUpdate(updatedEntity);
        } catch { }
      }
    };
    window.addEventListener('storage', handleStorage);

    const handleFocus = () => {
      if (!isMounted) return;
      if (document.visibilityState === 'visible') {
        refreshAll();
      }
    };

    window.addEventListener('visibilitychange', handleFocus);
    window.addEventListener('focus', handleFocus);

    const pollInterval = setInterval(() => {
      if (isMounted && document.visibilityState === 'visible') {
        refreshAll();
      }
    }, 15000);

    return () => {
      isMounted = false;
      clearInterval(pollInterval);
      window.removeEventListener(LIVE_DATA_EVENT, handleCustomEvent);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('visibilitychange', handleFocus);
      window.removeEventListener('focus', handleFocus);
      if (bc) {
        try {
          bc.close();
        } catch { }
      }
    };
  }, [schoolId, role, isAdminAccount, isParentUser, isTeacherPortalUser, currentUser, userProfile?.id, userProfile?.uid, userProfile?.userId]);

  return (
    <NotificationContext.Provider value={{ unreadCounts, clearBadge, decrementBadge, setModuleBadgeCount, refreshSubstitutionBadge, refreshModuleBadge, lastViewed }}>
      {children}
    </NotificationContext.Provider>
  );
};
