import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { noticesApi } from '../api/notices';
import { chatsApi } from '../api/chats';
import { notificationsApi } from '../api/notifications';
import { getUnreadResourceCount } from '../api/academic-resources';
import { homeworkApi } from '../api/homework';
import { leavesApi } from '../api/leaves';
import { canteenApi } from '../api/canteen';
import { complaintsApi } from '../api/complaints';
import { LIVE_DATA_EVENT, LIVE_DATA_CHANNEL, LIVE_DATA_STORAGE_KEY, notifyDataChanged } from '../utils/liveData';

// Same type string the backend stores for "new resource shared" alerts (academic-resource.notify.js)
const RESOURCE_NOTIFICATION_TYPE = 'resource';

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

  const [unreadCounts, setUnreadCounts] = useState({
    noticeboard: 0,
    homework: 0,
    complaints: 0,
    leaves: 0,
    canteen: 0,
    chats: 0,
    notifications: 0,
    resources: 0,
    transport: 0
  });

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
    }

    // Opening Resources = the user has seen the new resources: mark those alerts read (per user, server side)
    if (moduleKey === 'resources') {
      notificationsApi
        .markAllNotificationsRead({ type: RESOURCE_NOTIFICATION_TYPE })
        .then(() => notifyDataChanged('notifications'))
        .catch(() => { });
    }

    // Opening Transport = the parent has seen the new transport fee alerts
    if (moduleKey === 'transport') {
      notificationsApi
        .markAllNotificationsRead({ type: 'transport' })
        .then(() => notifyDataChanged('notifications'))
        .catch(() => { });
    }

    // Auto-mark personal notifications as read when notifications panel is opened
    if (moduleKey === 'notifications') {
      notificationsApi.markAllNotificationsRead().catch(() => { });
    }
  }, [userProfile?.id, userProfile?.userId, userProfile?.uid, currentUser?.uid]);

  useEffect(() => {
    if (!schoolId || !currentUser) {
      setUnreadCounts({
        noticeboard: 0,
        homework: 0,
        complaints: 0,
        leaves: 0,
        canteen: 0,
        chats: 0,
        notifications: 0,
        resources: 0,
        transport: 0
      });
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

    fetchNoticeUnread();

    // 2. Chats Unread Fetch (REST API)
    const fetchChatUnread = async () => {
      if (role !== 'parent' && role !== 'teacher') return;
      try {
        const res = await chatsApi.getUnreadChatCount();
        if (!isMounted) return;
        const count = typeof res?.count === 'number' ? res.count : 0;
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, chats: count }));
      } catch (err) {
        console.error("Error fetching chat unread count from REST:", err);
      }
    };

    fetchChatUnread();

    // 3. Personal / System Notifications Unread Fetch (REST API)
    const fetchNotificationUnread = async () => {
      try {
        const res = await notificationsApi.getUnreadNotificationCount();
        if (!isMounted) return;
        const count = typeof res?.data?.count === 'number' ? res.data.count : (typeof res?.count === 'number' ? res.count : 0);
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, notifications: count }));
      } catch (err) {
        console.error("Error fetching personal notifications unread count from REST:", err);
      }
    };

    fetchNotificationUnread();

    // 4. Homework Unread Fetch (REST API — Parents and Teachers only, matching legacy role gate)
    const fetchHomeworkUnread = async () => {
      if (role !== 'parent' && role !== 'teacher') return;
      try {
        const since = lastViewed.homework;
        const res = await homeworkApi.getUnreadHomeworkCount({ since });
        if (!isMounted) return;
        const count = typeof res?.data?.count === 'number' ? res.data.count : (typeof res?.count === 'number' ? res.count : 0);
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, homework: count }));
      } catch (err) {
        console.error("Error fetching homework unread count from REST:", err);
      }
    };

    fetchHomeworkUnread();

    // 5. Leaves Pending Fetch (REST API — Admin only)
    const fetchLeavesPending = async () => {
      if (!isAdminAccount) return;
      try {
        const res = await leavesApi.getPendingLeavesCount();
        if (!isMounted) return;
        const count = typeof res?.data?.count === 'number' ? res.data.count : (typeof res?.count === 'number' ? res.count : 0);
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, leaves: count }));
      } catch (err) {
        console.error("Error fetching pending leaves count from REST:", err);
      }
    };

    fetchLeavesPending();

    // 6. Canteen Pending Fetch (REST API — Admin, Staff, and Teacher only)
    const fetchCanteenPending = async () => {
      if (!isAdminAccount && role !== 'staff' && role !== 'teacher') return;
      try {
        const res = await canteenApi.getPendingCanteenCount();
        if (!isMounted) return;
        const count = typeof res?.data?.count === 'number' ? res.data.count : (typeof res?.count === 'number' ? res.count : 0);
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, canteen: count }));
      } catch (err) {
        console.error("Error fetching pending canteen count from REST:", err);
      }
    };

    fetchCanteenPending();

    // 7. Complaints Pending Fetch (REST API — Admin only)
    const fetchComplaintsPending = async () => {
      if (!isAdminAccount) return;
      try {
        const res = await complaintsApi.getPendingComplaintsCount();
        if (!isMounted) return;
        const count = typeof res?.data?.count === 'number' ? res.data.count : (typeof res?.count === 'number' ? res.count : 0);
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, complaints: count }));
      } catch (err) {
        console.error("Error fetching pending complaints count from REST:", err);
      }
    };

    fetchComplaintsPending();

    // 8. Resources Unread Fetch (REST API: resources still visible to this user and shared since they last opened Resources)
    const fetchResourceUnread = async () => {
      if (role !== 'parent' && role !== 'teacher' && role !== 'staff') return;
      try {
        const res = await getUnreadResourceCount();
        if (!isMounted) return;
        const count = typeof res?.data?.count === 'number' ? res.data.count : (typeof res?.count === 'number' ? res.count : 0);
        if (!isMounted) return;
        setUnreadCounts(prev => ({ ...prev, resources: count }));
      } catch (err) {
        console.error("Error fetching resources unread count from REST:", err);
      }
    };

    fetchResourceUnread();

    // 9. Transport fee alerts (parents): unread notifications of type 'transport'
    const fetchTransportUnread = async () => {
      if (role !== 'parent') return;
      try {
        const res = await notificationsApi.getUnreadNotificationCount({ type: 'transport' });
        if (!isMounted) return;
        const count = typeof res?.data?.count === 'number' ? res.data.count : (typeof res?.count === 'number' ? res.count : 0);
        setUnreadCounts(prev => ({ ...prev, transport: count }));
      } catch (err) {
        console.error("Error fetching transport unread count from REST:", err);
      }
    };

    fetchTransportUnread();

    const handleLiveDataUpdate = (entity) => {
      if (!isMounted) return;
      if (entity === 'notices' || entity === 'all') fetchNoticeUnread();
      if (entity === 'homework' || entity === 'all') fetchHomeworkUnread();
      if (entity === 'leaves' || entity === 'leave' || entity === 'all') fetchLeavesPending();
      if (entity === 'canteen' || entity === 'all') fetchCanteenPending();
      if (entity === 'complaints' || entity === 'all') fetchComplaintsPending();
      if (entity === 'chats' || entity === 'all') fetchChatUnread();
      if (entity === 'notifications' || entity === 'all') fetchNotificationUnread();
      if (entity === 'resources' || entity === 'notifications' || entity === 'all') fetchResourceUnread();
      if (entity === 'transport' || entity === 'notifications' || entity === 'all') fetchTransportUnread();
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
        fetchNoticeUnread();
        fetchChatUnread();
        fetchNotificationUnread();
        fetchHomeworkUnread();
        fetchLeavesPending();
        fetchCanteenPending();
        fetchComplaintsPending();
        fetchResourceUnread();
        fetchTransportUnread();
      }
    };

    window.addEventListener('visibilitychange', handleFocus);
    window.addEventListener('focus', handleFocus);

    const pollInterval = setInterval(() => {
      if (isMounted && document.visibilityState === 'visible') {
        fetchNoticeUnread();
        fetchChatUnread();
        fetchNotificationUnread();
        fetchHomeworkUnread();
        fetchLeavesPending();
        fetchCanteenPending();
        fetchComplaintsPending();
        fetchResourceUnread();
        fetchTransportUnread();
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
  }, [schoolId, role, isAdminAccount, currentUser, userProfile?.id, userProfile?.uid, userProfile?.userId]);

  return (
    <NotificationContext.Provider value={{ unreadCounts, clearBadge, decrementBadge, lastViewed }}>
      {children}
    </NotificationContext.Provider>
  );
};
