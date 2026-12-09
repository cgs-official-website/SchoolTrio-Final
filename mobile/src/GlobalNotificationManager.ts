import { useEffect, useRef } from 'react';
import { AppState, DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiFetch, BASE_URL, toArr } from './api';

const { ZunaNotificationModule } = NativeModules;

const TOKEN_KEY = '@zuna_auth_token';
const POLL_INTERVAL_MS = 12000; // 12 seconds live foreground sync
const RECENT_BASELINE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const UNREAD_NOTIF_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours

export type PortalRole = 'Admin' | 'Teacher' | 'Student';

export interface NotificationNavTarget {
  route: string;
  module: string;
  title?: string;
  senderRole?: string;
  roomId?: string;
  noticeId?: string;
  refId?: string;
}

export interface GlobalNotificationPreferences {
  push?: boolean;
  inApp?: boolean;
  notices?: boolean;
  messages?: boolean;
  homework?: boolean;
  leaves?: boolean;
  payroll?: boolean;
}

export interface GlobalNotificationConfig {
  enabled: boolean;
  role: PortalRole;
  userId: string;
  userName?: string;
  studentId?: string;
  preferences?: GlobalNotificationPreferences;
  activeChatRoomId?: string | null;
  activeChannelId?: string | null;
  onNavigateTarget?: (target: NotificationNavTarget) => void;
  refreshSignal?: number;
}

function isWithinWindow(isoOrDate: any, windowMs: number): boolean {
  if (!isoOrDate) return false;
  const ts = new Date(isoOrDate).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const diff = Date.now() - ts;
  return diff >= -60000 && diff <= windowMs;
}

function capitalizeRole(raw: any): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('admin') || s.includes('principal') || s.includes('super')) return 'Admin';
  if (s.includes('teacher') || s.includes('staff') || s.includes('faculty')) return 'Teacher';
  if (s.includes('parent') || s.includes('guardian')) return 'Parent';
  if (s.includes('student')) return 'Student';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatChatMessagePreview(rawText: any, unreadCount: number): string {
  const txt = String(rawText || '').trim();
  let preview = txt;
  if (!preview) {
    preview = 'Sent you a new message';
  } else if (/^\[voice/i.test(preview) || /^audio\b/i.test(preview) || preview.includes('🎤')) {
    preview = 'Sent a voice message';
  } else if (/^\[image|^\[photo/i.test(preview) || preview.includes('📷')) {
    preview = 'Sent a photo';
  }
  return unreadCount > 1 ? `${preview} (${unreadCount} unread)` : preview;
}

function inferBackendNotificationMeta(
  type: string,
  message: string,
  recipientRole: PortalRole,
): { title: string; senderLabel: string; route: string } {
  const t = String(type || '').toLowerCase();
  const m = String(message || '').toLowerCase();

  if (t.includes('homework')) {
    return { title: 'From Teacher • Homework', senderLabel: 'Teacher → Class', route: 'Homework' };
  }
  if (t.includes('attendance')) {
    return { title: 'From Teacher • Attendance', senderLabel: 'School Attendance', route: 'Attendance' };
  }
  if (t.includes('absentee')) {
    return { title: 'From School • Attendance Alert', senderLabel: 'Attendance Monitor', route: 'Attendance' };
  }
  if (t.includes('fee')) {
    return { title: 'From Admin • Fee Reminder', senderLabel: 'Admin Accounts', route: 'Fees' };
  }
  if (t.includes('ptm')) {
    return { title: 'From Teacher • PTM Meeting', senderLabel: 'Teacher PTM', route: 'PTM Meetings' };
  }
  if (t.includes('payroll') || t.includes('salary')) {
    return { title: 'From Admin • Payroll Update', senderLabel: 'Admin Payroll', route: 'Salary' };
  }
  if (t.includes('leave')) {
    if (t.includes('approved') || t.includes('rejected') || m.includes('approved') || m.includes('rejected')) {
      return {
        title: recipientRole === 'Teacher' ? 'From Admin • Leave Update' : 'From Teacher / Admin • Leave Update',
        senderLabel: 'Leave Approval',
        route: 'Leaves',
      };
    }
    if (recipientRole === 'Teacher' || m.includes('student') || m.includes('parent')) {
      return { title: 'From Parent • Leave Request', senderLabel: 'Parent → Teacher', route: 'Leaves' };
    }
    return { title: 'From Teacher / Parent • Leave Request', senderLabel: 'Leave Application', route: 'Leaves' };
  }
  if (t.includes('announcement')) {
    return { title: 'From Admin • Announcement', senderLabel: 'School Noticeboard', route: 'Noticeboard' };
  }
  return { title: 'From Zuna • School Alert', senderLabel: 'Zuna School', route: 'Notifications' };
}

export async function requestGlobalNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android' || !ZunaNotificationModule?.requestPermission) {
    return false;
  }
  try {
    return Boolean(await ZunaNotificationModule.requestPermission());
  } catch {
    return false;
  }
}

export async function syncNativeNotificationSession(params: {
  userId: string;
  role: PortalRole;
  userName?: string;
  studentId?: string;
  preferences?: GlobalNotificationPreferences;
}): Promise<void> {
  if (Platform.OS !== 'android' || !ZunaNotificationModule?.syncSession) return;
  try {
    const token = (await AsyncStorage.getItem(TOKEN_KEY)) || '';
    const prefs = params.preferences || {};
    await ZunaNotificationModule.syncSession({
      baseUrl: BASE_URL,
      token,
      userId: params.userId || '',
      role: params.role,
      studentId: params.studentId || '',
      userName: params.userName || '',
      pushEnabled: prefs.push !== false,
      noticesEnabled: prefs.notices !== false && prefs.inApp !== false,
      messagesEnabled: prefs.messages !== false,
      homeworkEnabled: prefs.homework !== false,
      leavesEnabled: prefs.leaves !== false,
    });
  } catch { }
}

export async function clearNativeNotificationSession(): Promise<void> {
  if (Platform.OS !== 'android' || !ZunaNotificationModule?.clearSession) return;
  try {
    await ZunaNotificationModule.clearSession();
  } catch { }
}

export async function sendTestGlobalNotification(
  role: PortalRole,
  userName?: string,
): Promise<boolean> {
  if (Platform.OS !== 'android' || !ZunaNotificationModule?.showLocalNotification) {
    return false;
  }
  const granted = await requestGlobalNotificationPermission();
  if (!granted) return false;

  const sampleSender =
    role === 'Admin'
      ? 'From Teacher / Parent'
      : role === 'Teacher'
        ? 'From Admin / Parent'
        : 'From Teacher / Admin';
  const portalLabel = role === 'Student' ? 'Parent / Student' : role;

  try {
    return Boolean(
      await ZunaNotificationModule.showLocalNotification({
        userId: 'test',
        uniqueKey: `test_${Date.now()}`,
        title: `${sampleSender} • Zuna Live Alert`,
        body: `Global notifications are active for ${userName || portalLabel} (${portalLabel} Portal). All school alerts, notices, and messages will appear here.`,
        senderLabel: `Zuna • ${portalLabel} Portal`,
        route: 'Notifications',
        module: 'Notifications',
        bypassDedup: true,
      }),
    );
  } catch {
    return false;
  }
}

export function useGlobalNotifications(config: GlobalNotificationConfig) {
  const configRef = useRef(config);
  configRef.current = config;

  const isPollingRef = useRef(false);
  const permissionAskedRef = useRef(false);

  // Listen to notification tap launches (both cold start & warm onNewIntent)
  useEffect(() => {
    if (Platform.OS !== 'android' || !config.enabled || !ZunaNotificationModule) return;

    const deliverTarget = (raw: any) => {
      if (!raw || (!raw.route && !raw.module && !raw.roomId && !raw.noticeId)) return;
      configRef.current.onNavigateTarget?.({
        route: String(raw.route || ''),
        module: String(raw.module || ''),
        title: raw.title ? String(raw.title) : undefined,
        senderRole: raw.senderRole ? String(raw.senderRole) : undefined,
        roomId: raw.roomId ? String(raw.roomId) : undefined,
        noticeId: raw.noticeId ? String(raw.noticeId) : undefined,
        refId: raw.refId ? String(raw.refId) : undefined,
      });
    };

    const checkInitialTarget = () => {
      ZunaNotificationModule.getInitialNotificationTarget?.()
        .then(deliverTarget)
        .catch(() => { });
    };

    checkInitialTarget();
    const eventSub = DeviceEventEmitter.addListener('ZunaNotificationOpened', deliverTarget);
    const appStateSub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        checkInitialTarget();
      }
    });

    return () => {
      eventSub.remove();
      appStateSub.remove();
    };
  }, [config.enabled]);

  // Request permission + keep native background session synced
  useEffect(() => {
    if (Platform.OS !== 'android' || !config.enabled || !config.userId) return;

    if (!permissionAskedRef.current) {
      permissionAskedRef.current = true;
      requestGlobalNotificationPermission().catch(() => { });
    }

    syncNativeNotificationSession({
      userId: config.userId,
      role: config.role,
      userName: config.userName,
      studentId: config.studentId,
      preferences: config.preferences,
    });
  }, [
    config.enabled,
    config.userId,
    config.role,
    config.userName,
    config.studentId,
    config.preferences?.push,
    config.preferences?.inApp,
    config.preferences?.notices,
    config.preferences?.messages,
    config.preferences?.homework,
    config.preferences?.leaves,
  ]);

  // Foreground + app-resume poller across all notification sources
  useEffect(() => {
    if (Platform.OS !== 'android' || !config.enabled || !config.userId || !ZunaNotificationModule) {
      return;
    }

    let cancelled = false;

    const runPollCycle = async () => {
      const cfg = configRef.current;
      if (cancelled || !cfg.enabled || !cfg.userId || isPollingRef.current) return;
      const prefs = cfg.preferences || {};
      if (prefs.push === false) return;

      const token = await AsyncStorage.getItem(TOKEN_KEY).catch(() => null);
      if (!token) return;

      isPollingRef.current = true;
      try {
        const uid = cfg.userId;
        const role = cfg.role;
        const seeded: boolean = await ZunaNotificationModule.isBaselineSeeded(uid).catch(() => false);
        const seedKeys: string[] = [];
        let firedThisCycle = 0;
        const maxInitialBurst = 5;

        const notifyOrSeed = async (
          uniqueKey: string,
          createdAt: any,
          payload: {
            title: string;
            body: string;
            senderLabel: string;
            route: string;
            module: string;
            roomId?: string;
            noticeId?: string;
            refId?: string;
          },
          opts?: { alwaysNotifyIfUnseen?: boolean; windowMs?: number },
        ) => {
          if (cancelled || !uniqueKey) return;
          const already = await ZunaNotificationModule.hasSeenKey(uid, uniqueKey).catch(() => false);
          if (already) return;

          const windowMs = opts?.windowMs ?? RECENT_BASELINE_WINDOW_MS;
          const isRecent = isWithinWindow(createdAt, windowMs);
          if (!seeded && !opts?.alwaysNotifyIfUnseen && !isRecent) {
            seedKeys.push(uniqueKey);
            return;
          }

          if (!seeded && firedThisCycle >= maxInitialBurst) {
            seedKeys.push(uniqueKey);
            return;
          }

          const shown = await ZunaNotificationModule.showLocalNotification({
            userId: uid,
            uniqueKey,
            title: payload.title,
            body: payload.body,
            senderLabel: payload.senderLabel,
            route: payload.route,
            module: payload.module,
            roomId: payload.roomId || '',
            noticeId: payload.noticeId || '',
            refId: payload.refId || '',
          }).catch(() => false);
          if (shown) {
            firedThisCycle += 1;
          }
        };

        // 1. Canonical Backend Notifications (/api/v1/notifications?unread=true)
        try {
          const res: any = await apiFetch('/api/v1/notifications?unread=true&limit=25');
          const items = toArr(res);
          for (const n of items) {
            if (!n?.id) continue;
            const meta = inferBackendNotificationMeta(n.type, n.message, role);
            const classTag = n.className && !String(n.message || '').includes(n.className) ? ` (${n.className})` : '';
            await notifyOrSeed(
              `notif_${n.id}`,
              n.createdAt,
              {
                title: meta.title,
                body: `${n.message || 'New school notification'}${classTag}`,
                senderLabel: meta.senderLabel,
                route: meta.route,
                module: meta.route,
                refId: String(n.id),
              },
              { windowMs: UNREAD_NOTIF_WINDOW_MS },
            );
          }
        } catch { }

        // 2. Notices (/api/v1/notices) — excludes own notices, clarifies Admin vs Teacher sender
        if (prefs.notices !== false && prefs.inApp !== false) {
          try {
            const res: any = await apiFetch('/api/v1/notices?limit=25');
            const items = toArr(res);
            for (const n of items) {
              if (!n?.id) continue;
              if (n.authorId && String(n.authorId) === String(uid)) continue;
              const audience = String(n.audience || 'all').toLowerCase();
              if (role === 'Teacher' && (audience === 'parents' || audience === 'specific_parents')) continue;
              if (role === 'Student' && audience === 'teachers') continue;

              const isClassNotice = n.type === 'class';
              const senderRole = isClassNotice ? 'Teacher' : 'Admin';
              const authorName = String(n.authorName || '').trim();
              const showAuthor =
                authorName &&
                authorName.toLowerCase() !== 'administrator' &&
                authorName.toLowerCase() !== 'admin user' &&
                authorName.toLowerCase() !== senderRole.toLowerCase();
              const fromLabel = showAuthor ? `From ${senderRole} (${authorName})` : `From ${senderRole}`;
              const urgentTag = n.priority === 'high' ? '[URGENT] ' : '';

              const noticeStamp = n.updatedAt || n.createdAt || '';
              const isEditedNotice = !!(n.updatedAt && n.createdAt && String(n.updatedAt) !== String(n.createdAt));
              await notifyOrSeed(`notice_${n.id}_${noticeStamp}`, noticeStamp, {
                title: `${fromLabel} • ${urgentTag}${isEditedNotice ? '(Updated) ' : ''}${n.title || 'School Notice'}`,
                body: String(n.message || n.content || 'Tap to read full notice'),
                senderLabel: isClassNotice ? `Class Notice${n.className ? ` • ${n.className}` : ''}` : 'School Notice',
                route: 'Noticeboard',
                module: 'Noticeboard',
                noticeId: String(n.id),
              });
            }
          } catch { }
        }

        // 3. Direct Messages (/api/v1/chats/rooms) for Teacher & Parent/Student
        if (prefs.messages !== false && (role === 'Teacher' || role === 'Student')) {
          try {
            const res: any = await apiFetch('/api/v1/chats/rooms?limit=40');
            const rooms = toArr(res);
            for (const room of rooms) {
              if (!room?.id) continue;
              const unread =
                role === 'Teacher'
                  ? Math.max(Number(room.unreadCountTeacher) || 0, Number(room.unreadCount_teacher) || 0)
                  : Math.max(Number(room.unreadCountParent) || 0, Number(room.unreadCount_parent) || 0);
              if (unread <= 0) continue;

              // Do not fire banner while user has that exact chat open on screen
              if (cfg.activeChatRoomId && String(cfg.activeChatRoomId) === String(room.id)) continue;

              const stamp = room.lastMessageTime || room.updatedAt || '';
              const key = `dm_${role}_${room.id}_${stamp}_${unread}`;
              const senderTitle =
                role === 'Teacher'
                  ? `From Parent • ${room.parentName || 'Parent'}${room.studentName ? ` (${room.studentName})` : ''}`
                  : `From Teacher • ${room.teacherName || 'Teacher'}`;

              await notifyOrSeed(
                key,
                stamp,
                {
                  title: senderTitle,
                  body: formatChatMessagePreview(room.lastMessage, unread),
                  senderLabel: role === 'Teacher' ? 'Parent Message' : 'Teacher Message',
                  route: 'Messages',
                  module: 'Messages',
                  roomId: String(room.id),
                },
                { alwaysNotifyIfUnseen: true },
              );
            }
          } catch { }
        }

        // 4. Broadcast Channels (/api/v1/chats/channels) for Teacher & Parent/Student
        if (prefs.messages !== false && (role === 'Teacher' || role === 'Student')) {
          try {
            const chRes: any = await apiFetch('/api/v1/chats/channels?limit=15');
            const channels = toArr(chRes).slice(0, 6);
            for (const ch of channels) {
              if (!ch?.id) continue;
              if (cfg.activeChannelId && String(cfg.activeChannelId) === String(ch.id)) continue;
              const postsRes: any = await apiFetch(`/api/v1/chats/channels/${ch.id}/posts?limit=5`).catch(() => null);
              const posts = toArr(postsRes);
              const latest = posts[posts.length - 1] || posts[0];
              if (!latest?.id) continue;
              if (latest.senderId && String(latest.senderId) === String(uid)) continue;
              if (latest.authorId && String(latest.authorId) === String(uid)) continue;

              const senderRole = capitalizeRole(latest.senderRole || latest.authorRole) || 'Teacher / Admin';
              const senderName = String(latest.senderName || latest.authorName || '').trim();
              const who = senderName ? `From ${senderRole} (${senderName})` : `From ${senderRole}`;

              await notifyOrSeed(`chpost_${latest.id}`, latest.createdAt, {
                title: `${who} • #${ch.name || 'Channel'}`,
                body: formatChatMessagePreview(latest.text || latest.message || latest.content, 1),
                senderLabel: 'Broadcast Channel',
                route: 'Messages',
                module: 'Messages',
                refId: String(ch.id),
              });
            }
          } catch { }
        }

        // 5. Role-specific alerts (Homework, Leaves, PTM, Tickets)
        if (role === 'Student') {
          if (prefs.homework !== false) {
            try {
              const hwRes: any = await apiFetch('/api/v1/homework?limit=15');
              const hws = toArr(hwRes);
              for (const hw of hws) {
                if (!hw?.id) continue;
                const tName = hw.teacherName ? ` (${hw.teacherName})` : '';
                const subj = hw.subject ? `${hw.subject}: ` : '';
                await notifyOrSeed(`hw_${hw.id}`, hw.createdAt, {
                  title: `From Teacher${tName} • Homework`,
                  body: `${subj}${hw.title || hw.description || 'New assignment posted'}`,
                  senderLabel: 'Homework Alert',
                  route: 'Homework',
                  module: 'Homework',
                  refId: String(hw.id),
                });
              }
            } catch { }
          }

          if (cfg.studentId && prefs.leaves !== false) {
            try {
              const lvRes: any = await apiFetch(`/api/v1/students/${cfg.studentId}/leaves`);
              const leaves = toArr(lvRes);
              for (const lv of leaves) {
                if (!lv?.id) continue;
                const status = String(lv.status || '').toLowerCase();
                if (status === 'pending' || !status) continue;
                const prettyStatus = status.charAt(0).toUpperCase() + status.slice(1);
                await notifyOrSeed(`st_leave_${lv.id}_${status}`, lv.updatedAt || lv.createdAt, {
                  title: `From Teacher / Admin • Leave ${prettyStatus}`,
                  body: `Leave request (${lv.leaveType || 'Leave'}) has been ${status}.`,
                  senderLabel: 'Leave Status',
                  route: 'Leave Requests',
                  module: 'Leave Requests',
                  refId: String(lv.id),
                });
              }
            } catch { }
          }

          if (cfg.studentId) {
            try {
              const ptmRes: any = await apiFetch(`/api/v1/ptm/student/${cfg.studentId}`);
              const ptms = toArr(ptmRes);
              for (const ptm of ptms) {
                if (!ptm?.id) continue;
                await notifyOrSeed(`st_ptm_${ptm.id}`, ptm.createdAt, {
                  title: `From Teacher • ${ptm.title || 'PTM Scheduled'}`,
                  body: `Meeting on ${ptm.date || 'Upcoming'} ${ptm.time || ptm.timeSlot || ''}`.trim(),
                  senderLabel: 'PTM Meeting',
                  route: 'PTM Meetings',
                  module: 'PTM Meetings',
                  refId: String(ptm.id),
                });
              }
            } catch { }
          }
        } else if (role === 'Teacher' && prefs.leaves !== false) {
          try {
            const clRes: any = await apiFetch('/api/v1/staff/me/class-leaves?limit=20');
            const leaves = toArr(clRes);
            for (const lv of leaves) {
              if (!lv?.id) continue;
              const status = String(lv.status || 'pending').toLowerCase();
              if (status !== 'pending') continue;
              const sName = lv.studentName || 'Student';
              await notifyOrSeed(`t_st_leave_${lv.id}_${status}`, lv.createdAt, {
                title: `From Parent • ${sName}`,
                body: `${lv.leaveType || 'Leave'} Request: ${lv.reason || 'Awaiting your approval'}`,
                senderLabel: 'Student Leave',
                route: 'Leaves',
                module: 'Leaves',
                refId: String(lv.id),
              });
            }
          } catch { }

          try {
            const myLvRes: any = await apiFetch('/api/v1/leaves/my-leaves');
            const myLeaves = toArr(myLvRes);
            for (const lv of myLeaves) {
              if (!lv?.id) continue;
              const status = String(lv.status || '').toLowerCase();
              if (status === 'pending' || !status) continue;
              const prettyStatus = status.charAt(0).toUpperCase() + status.slice(1);
              await notifyOrSeed(`t_mylv_${lv.id}_${status}`, lv.updatedAt || lv.createdAt, {
                title: `From Admin • Leave ${prettyStatus}`,
                body: `Your ${lv.leaveType || 'Leave'} application was ${status}.`,
                senderLabel: 'Leave Decision',
                route: 'Leaves',
                module: 'Leaves',
                refId: String(lv.id),
              });
            }
          } catch { }
        } else if (role === 'Admin') {
          if (prefs.leaves !== false) {
            try {
              const lvRes: any = await apiFetch('/api/v1/leaves?limit=30');
              const leaves = toArr(lvRes);
              for (const lv of leaves) {
                if (!lv?.id) continue;
                const status = String(lv.status || 'pending').toLowerCase();
                if (status !== 'pending') continue;
                if (lv.applicantId && String(lv.applicantId) === String(uid)) continue;
                const applicantType = String(lv.applicantType || '').toLowerCase();
                const isStaff = applicantType.includes('staff') || applicantType.includes('teacher') || Boolean(lv.staffId);
                const fromRole = isStaff ? 'Teacher' : 'Parent';
                const name = lv.applicantName || lv.studentName || fromRole;
                await notifyOrSeed(`adm_leave_${lv.id}_${status}`, lv.createdAt, {
                  title: `From ${fromRole} • ${name}`,
                  body: `Pending ${lv.leaveType || 'Leave'}: ${lv.reason || 'Needs Admin review'}`,
                  senderLabel: 'Leave Approval',
                  route: 'Leaves',
                  module: 'Leave Management',
                  refId: String(lv.id),
                });
              }
            } catch { }
          }

          try {
            const cmpRes: any = await apiFetch('/api/v1/complaints?limit=15');
            const complaints = toArr(cmpRes);
            for (const c of complaints) {
              if (!c?.id) continue;
              const status = String(c.status || 'open').toLowerCase();
              if (status === 'resolved' || status === 'closed') continue;
              const fromRole = capitalizeRole(c.reporterRole || c.submittedByRole) || 'Parent / Teacher';
              const byName = String(c.reporterName || c.submittedBy || '').trim();
              await notifyOrSeed(`adm_cmp_${c.id}`, c.createdAt, {
                title: `From ${fromRole}${byName ? ` (${byName})` : ''} • Complaint`,
                body: String(c.title || c.subject || c.description || 'New feedback/complaint submitted'),
                senderLabel: 'Complaints Desk',
                route: 'Complaints',
                module: 'Complaints',
                refId: String(c.id),
              });
            }
          } catch { }

          try {
            const tkRes: any = await apiFetch('/api/v1/support-tickets?limit=15');
            const tickets = toArr(tkRes);
            for (const tk of tickets) {
              if (!tk?.id) continue;
              const fromRole = capitalizeRole(tk.creatorRole || tk.role) || 'School User';
              await notifyOrSeed(`adm_tk_${tk.id}`, tk.createdAt, {
                title: `From ${fromRole} • Support Ticket`,
                body: String(tk.subject || tk.title || tk.description || 'New support ticket'),
                senderLabel: 'Support Desk',
                route: 'Support',
                module: 'Support Tickets',
                refId: String(tk.id),
              });
            }
          } catch { }
        }

        if (seedKeys.length > 0) {
          await ZunaNotificationModule.markKeysSeen(uid, seedKeys).catch(() => { });
        }
        if (!seeded) {
          await ZunaNotificationModule.setBaselineSeeded(uid, true).catch(() => { });
        }

        // Refresh native token after apiFetch (in case silent JWT refresh occurred)
        await syncNativeNotificationSession({
          userId: uid,
          role,
          userName: cfg.userName,
          studentId: cfg.studentId,
          preferences: cfg.preferences,
        });
      } finally {
        isPollingRef.current = false;
      }
    };

    const initialTimer = setTimeout(runPollCycle, 1200);
    const interval = setInterval(runPollCycle, POLL_INTERVAL_MS);
    const appStateSub = AppState.addEventListener('change', s => {
      if (s === 'active') {
        runPollCycle();
      }
    });

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(interval);
      appStateSub.remove();
    };
  }, [config.enabled, config.userId, config.role, config.studentId, config.refreshSignal]);
}
