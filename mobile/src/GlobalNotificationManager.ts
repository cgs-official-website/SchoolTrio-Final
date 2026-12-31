import { useEffect, useRef } from 'react';
import { AppState, DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiFetch, BASE_URL, toArr } from './api';

const { ZunaNotificationModule } = NativeModules;

const TOKEN_KEY = '@zuna_auth_token';
const POLL_INTERVAL_MS = 5000; // 5 seconds snappy live foreground sync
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
  studentClassId?: string;
  studentSectionId?: string;
  studentIds?: string[];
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
  if (t.includes('resource')) {
    return { title: 'From Teacher • Study Resource', senderLabel: 'Academic Resources', route: 'Resources' };
  }
  if (t.includes('report')) {
    return { title: 'From Admin • Report Card Published', senderLabel: 'Examination Cell', route: 'Report Card' };
  }
  if (t.includes('exam')) {
    return { title: 'From Admin • Exam Published', senderLabel: 'Examination Cell', route: 'Grades & Exams' };
  }
  if (t.includes('grade') || t.includes('assess') || t.includes('performance')) {
    return { title: 'From Teacher • Grade & Performance', senderLabel: 'Academics', route: 'Performance' };
  }
  if (t.includes('attendance')) {
    return { title: 'From Teacher • Attendance', senderLabel: 'School Attendance', route: 'Attendance' };
  }
  if (t.includes('absentee')) {
    return { title: 'From School • Attendance Alert', senderLabel: 'Attendance Monitor', route: 'Attendance' };
  }
  if (t.includes('fee')) {
    return { title: 'From Admin • Fee Reminder', senderLabel: 'Admin Accounts', route: 'Fees & Payments' };
  }
  if (t.includes('ptm') || m.includes('ptm')) {
    if (recipientRole === 'Teacher' || m.includes('parent requested') || m.includes('reschedule request')) {
      return { title: 'From Parent • PTM Reschedule Request', senderLabel: 'PTM Scheduler', route: 'PTM Scheduler' };
    }
    if (m.includes('cancelled')) {
      return { title: 'From Teacher • PTM Cancelled', senderLabel: 'Parent-Teacher Meeting', route: 'PTM Meetings' };
    }
    if (m.includes('confirmed') || m.includes('rescheduled')) {
      return { title: 'From Teacher • PTM Update', senderLabel: 'Parent-Teacher Meeting', route: 'PTM Meetings' };
    }
    return { title: 'From Teacher • PTM Meeting', senderLabel: 'Teacher PTM', route: 'PTM Meetings' };
  }
  if (t.includes('payroll') || t.includes('salary') || t.includes('payslip')) {
    return { title: 'From Admin • Payslip Released', senderLabel: 'Admin Payroll', route: 'My Salary' };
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
  if (t.includes('substitution')) {
    if (recipientRole === 'Admin') {
      return { title: 'From System • Substitution Alert', senderLabel: 'Substitution', route: 'Substitution' };
    }
    return { title: 'From Admin • Substitution Assigned', senderLabel: 'My Substitutions', route: 'My Substitutions' };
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
  studentClassId?: string;
  studentSectionId?: string;
  studentIds?: string[];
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
      studentClassId: params.studentClassId || '',
      studentSectionId: params.studentSectionId || '',
      studentIdsJson: Array.isArray(params.studentIds) ? JSON.stringify(params.studentIds) : '',
      userName: params.userName || '',
      pushEnabled: prefs.push !== false,
      noticesEnabled: prefs.notices !== false && prefs.inApp !== false,
      messagesEnabled: prefs.messages !== false,
      homeworkEnabled: prefs.homework !== false,
      leavesEnabled: prefs.leaves !== false,
      payrollEnabled: prefs.payroll !== false,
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

  const studentIdsKey = Array.isArray(config.studentIds) ? config.studentIds.join(',') : '';
  const prefPush = config.preferences?.push;
  const prefInApp = config.preferences?.inApp;
  const prefNotices = config.preferences?.notices;
  const prefMessages = config.preferences?.messages;
  const prefHomework = config.preferences?.homework;
  const prefLeaves = config.preferences?.leaves;
  const prefPayroll = config.preferences?.payroll;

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
      studentClassId: config.studentClassId,
      studentSectionId: config.studentSectionId,
      studentIds: studentIdsKey ? studentIdsKey.split(',') : undefined,
      preferences: {
        push: prefPush,
        inApp: prefInApp,
        notices: prefNotices,
        messages: prefMessages,
        homework: prefHomework,
        leaves: prefLeaves,
        payroll: prefPayroll,
      },
    });
  }, [
    config.enabled,
    config.userId,
    config.role,
    config.userName,
    config.studentId,
    config.studentClassId,
    config.studentSectionId,
    studentIdsKey,
    prefPush,
    prefInApp,
    prefNotices,
    prefMessages,
    prefHomework,
    prefLeaves,
    prefPayroll,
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
        const seedIdentity = role === 'Student' ? (cfg.studentId ? `${uid}__st_${cfg.studentId}` : '') : uid;
        const seeded: boolean = seedIdentity
          ? await ZunaNotificationModule.isBaselineSeeded(seedIdentity).catch(() => false)
          : false;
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

        const tasks: Array<Promise<void>> = [];

        // 1. Canonical Backend Notifications (/api/v1/notifications?unread=true)
        tasks.push((async () => {
          try {
            const res: any = await apiFetch('/api/v1/notifications?unread=true&limit=25');
            const items = toArr(res);
            for (const n of items) {
              if (!n?.id) continue;
              const rawType = String(n.type || '').toLowerCase();
              if (role === 'Student' && cfg.studentId && rawType.includes('resource')) continue;
              if (rawType.includes('leave') && prefs.leaves === false) continue;
              if (
                role === 'Teacher' &&
                prefs.leaves !== false &&
                rawType === 'leave' &&
                /(leave (approved|rejected)|leave request.*was (approved|rejected))/i.test(String(n.message || ''))
              ) {
                continue;
              }
              if (
                role === 'Teacher' &&
                prefs.payroll !== false &&
                (rawType === 'payslip_released' || rawType.includes('payslip'))
              ) {
                continue;
              }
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
        })());

        // 2. Notices (/api/v1/notices) — stable notice_<id> key so read/view updates never duplicate
        if (prefs.notices !== false && prefs.inApp !== false) {
          tasks.push((async () => {
            try {
              const res: any = await apiFetch('/api/v1/notices?limit=25');
              const items = toArr(res);
              for (const n of items) {
                if (!n?.id) continue;
                if (n.authorId && String(n.authorId) === String(uid)) continue;
                const audience = String(n.audience || 'all').toLowerCase();
                const isClassNotice = n.type === 'class';
                if (role === 'Teacher' && (audience === 'parents' || audience === 'specific_parents')) continue;
                if (role === 'Student') {
                  if (audience === 'teachers') continue;
                  if (audience === 'specific_parents') {
                    const targets = Array.isArray(n.targetStudentIds)
                      ? n.targetStudentIds
                      : Array.isArray(n.attachments?.targetStudentIds)
                        ? n.attachments.targetStudentIds
                        : [];
                    const allowedIds = new Set(
                      [cfg.studentId, ...(Array.isArray(cfg.studentIds) ? cfg.studentIds : [])]
                        .filter(Boolean)
                        .map(String),
                    );
                    if (targets.length === 0 || allowedIds.size === 0 || !targets.some((tid: any) => allowedIds.has(String(tid)))) {
                      continue;
                    }
                  }
                  if (isClassNotice) {
                    if (cfg.studentClassId && n.classId && String(n.classId) !== String(cfg.studentClassId)) continue;
                    if (cfg.studentSectionId && n.sectionId && String(n.sectionId) !== String(cfg.studentSectionId)) continue;
                  }
                }

                const senderRole = isClassNotice ? 'Teacher' : 'Admin';
                const authorName = String(n.authorName || '').trim();
                const showAuthor =
                  authorName &&
                  authorName.toLowerCase() !== 'administrator' &&
                  authorName.toLowerCase() !== 'admin user' &&
                  authorName.toLowerCase() !== senderRole.toLowerCase();
                const fromLabel = showAuthor ? `From ${senderRole} (${authorName})` : `From ${senderRole}`;
                const urgentTag = n.priority === 'high' ? '[URGENT] ' : '';

                await notifyOrSeed(`notice_${n.id}`, n.createdAt || n.updatedAt || '', {
                  title: `${fromLabel} • ${urgentTag}${n.title || 'School Notice'}`,
                  body: String(n.message || n.content || 'Tap to read full notice'),
                  senderLabel: isClassNotice ? `Class Notice${n.className ? ` • ${n.className}` : ''}` : 'School Notice',
                  route: 'Noticeboard',
                  module: 'Noticeboard',
                  noticeId: String(n.id),
                });
              }
            } catch { }
          })());
        }

        // 3. Direct Messages (/api/v1/chats/rooms)
        if (prefs.messages !== false) {
          tasks.push((async () => {
            try {
              const res: any = await apiFetch('/api/v1/chats/rooms?limit=40');
              const rooms = toArr(res);
              for (const room of rooms) {
                if (!room?.id) continue;
                const unread =
                  role === 'Teacher'
                    ? Math.max(Number(room.unreadCountTeacher) || 0, Number(room.unreadCount_teacher) || 0)
                    : role === 'Student'
                      ? Math.max(Number(room.unreadCountParent) || 0, Number(room.unreadCount_parent) || 0)
                      : Math.max(Number(room.unreadCountAdmin) || 0, Number(room.unreadCount_admin) || 0, Number(room.unreadCount) || 0);
                if (unread <= 0) continue;

                // Do not fire banner while user has that exact chat open on screen
                if (cfg.activeChatRoomId && String(cfg.activeChatRoomId) === String(room.id)) continue;

                const lastTime = String(room.lastMessageTime || '').trim();
                const lastText = String(room.lastMessage || '').trim();
                const msgSig = String(room.lastMessageId || `${lastTime}_${lastText.slice(0, 48)}`);
                const key = `dm_${role}_${room.id}_${msgSig}`;
                const senderTitle =
                  role === 'Teacher'
                    ? `From Parent • ${room.parentName || 'Parent'}${room.studentName ? ` (${room.studentName})` : ''}`
                    : role === 'Student'
                      ? `From Teacher • ${room.teacherName || 'Teacher'}`
                      : `New Message • ${room.senderName || room.parentName || room.teacherName || 'School User'}`;

                await notifyOrSeed(
                  key,
                  lastTime || room.updatedAt || '',
                  {
                    title: senderTitle,
                    body: formatChatMessagePreview(lastText, unread),
                    senderLabel: role === 'Teacher' ? 'Parent Message' : role === 'Student' ? 'Teacher Message' : 'Direct Message',
                    route: 'Messages',
                    module: 'Messages',
                    roomId: String(room.id),
                  },
                  { alwaysNotifyIfUnseen: true },
                );
              }
            } catch { }
          })());
        }

        // 4. Broadcast Channels (/api/v1/chats/channels) — parallel top-4 channel post check
        if (prefs.messages !== false && (role === 'Teacher' || role === 'Student')) {
          tasks.push((async () => {
            try {
              const chRes: any = await apiFetch('/api/v1/chats/channels?limit=15');
              const channels = toArr(chRes).slice(0, 4);
              await Promise.allSettled(
                channels.map(async (ch: any) => {
                  if (!ch?.id) return;
                  if (cfg.activeChannelId && String(cfg.activeChannelId) === String(ch.id)) return;
                  const postsRes: any = await apiFetch(`/api/v1/chats/channels/${ch.id}/posts?limit=3`).catch(() => null);
                  const posts = toArr(postsRes);
                  const latest = posts[posts.length - 1] || posts[0];
                  if (!latest?.id) return;
                  if (latest.senderId && String(latest.senderId) === String(uid)) return;
                  if (latest.authorId && String(latest.authorId) === String(uid)) return;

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
                }),
              );
            } catch { }
          })());
        }

        // 5. Role-specific alerts (all fetched in parallel for <1s cycle latency)
        if (role === 'Student' && cfg.studentId) {
          const sid = cfg.studentId;
          if (prefs.homework !== false) {
            tasks.push((async () => {
              try {
                let hwRes: any = await apiFetch(
                  `/api/v1/students/${encodeURIComponent(sid)}/homework?limit=25&sort=createdAt&order=desc`,
                ).catch(() => null);
                if (!hwRes) {
                  hwRes = await apiFetch('/api/v1/homework?limit=25').catch(() => null);
                }
                const hws = toArr(hwRes);
                for (const hw of hws) {
                  if (!hw?.id) continue;
                  const tName = hw.teacherName ? ` (${hw.teacherName})` : '';
                  const subjName = hw.subjectName || hw.subject || '';
                  const subj = subjName ? `${subjName}: ` : '';
                  await notifyOrSeed(`hw_${hw.id}`, hw.createdAt || hw.assignedDate || '', {
                    title: `From Teacher${tName} • Homework`,
                    body: `${subj}${hw.title || hw.description || 'New assignment posted'}`,
                    senderLabel: 'Homework Alert',
                    route: 'Homework',
                    module: 'Homework',
                    refId: String(hw.id),
                  });
                }
              } catch { }
            })());
          }

          // Report Cards Published
          tasks.push((async () => {
            try {
              const rcRes: any = await apiFetch(`/api/v1/report-cards/student/${encodeURIComponent(sid)}?limit=15`);
              const rcs = toArr(rcRes);
              for (const rc of rcs) {
                if (!rc?.id) continue;
                const stamp = rc.publishedAt || rc.updatedAt || rc.createdAt || '';
                const examName = rc.title || rc.examName || rc.examination?.name || 'Exam';
                const grade = rc.grades?.overallGrade || rc.overallGrade || '';
                await notifyOrSeed(`rc_${rc.id}`, stamp, {
                  title: 'From Admin • Report Card Published',
                  body: `${examName} report card is ready to view & download${grade ? ` — Grade ${grade}` : ''}.`,
                  senderLabel: 'Report Card',
                  route: 'Report Card',
                  module: 'Report Card',
                  refId: String(rc.id),
                });
              }
            } catch { }
          })());

          // Academic Resources Shared by Teacher
          tasks.push((async () => {
            try {
              const resRes: any = await apiFetch(`/api/v1/academic-resources/student/${encodeURIComponent(sid)}?page=1&limit=15`);
              const resources = toArr(resRes);
              for (const r of resources) {
                if (!r?.id) continue;
                const subj = r.subjectName || r.subject || '';
                const tName = r.teacherName || r.createdByName || '';
                await notifyOrSeed(`res_${r.id}`, r.createdAt, {
                  title: `From Teacher${tName ? ` (${tName})` : ''} • Study Resource`,
                  body: `${subj ? `${subj}: ` : ''}${r.title || 'New study material shared'}`,
                  senderLabel: 'Resources',
                  route: 'Resources',
                  module: 'Resources',
                  refId: String(r.id),
                });
              }
            } catch { }
          })());

          // Fee Invoices & Payments
          tasks.push((async () => {
            try {
              const invRes: any = await apiFetch(`/api/v1/students/${encodeURIComponent(sid)}/invoices?limit=15`);
              const invs = toArr(invRes);
              for (const inv of invs) {
                if (!inv?.id) continue;
                const status = String(inv.status || 'pending').toLowerCase();
                if (status === 'cancelled') continue;
                const fTitle = inv.title || inv.feeType || inv.category || 'Fee Invoice';
                const prettyStatus = status.charAt(0).toUpperCase() + status.slice(1);
                await notifyOrSeed(`fee_inv_${inv.id}_${status}`, inv.updatedAt || inv.createdAt, {
                  title: status === 'paid' ? 'From Admin • Fee Payment Confirmed' : `From Admin • Fee Invoice (${prettyStatus})`,
                  body: `${fTitle}${inv.amount ? ` (Rs.${inv.amount})` : ''} — ${prettyStatus}`,
                  senderLabel: 'Fees & Payments',
                  route: 'Fees & Payments',
                  module: 'Fees & Payments',
                  refId: String(inv.id),
                });
              }
            } catch { }
          })());

          // Performance Trend Status Updates
          tasks.push((async () => {
            try {
              const chRes: any = await apiFetch('/api/v1/parents/me/children');
              const kids = toArr(chRes);
              const matchKid = kids.find((k: any) => String(k.id || k.studentId || '') === String(sid));
              const perfStatus = String(matchKid?.performanceStatus || matchKid?.customData?.performanceStatus || '').trim();
              const perfRemark = String(matchKid?.customData?.performanceRemark || '').trim();
              const perfUpdatedAt = String(matchKid?.customData?.performanceUpdatedAt || '').trim();
              if (perfStatus) {
                const key = perfUpdatedAt
                  ? `st_perf_${sid}_${perfUpdatedAt}`
                  : `st_perf_${sid}_${perfStatus.toLowerCase()}`;
                const seenPerf = await ZunaNotificationModule.hasSeenKey(uid, key).catch(() => false);
                if (!seenPerf) {
                  if (!seeded) {
                    seedKeys.push(key);
                  } else {
                    const prettyPerf = perfStatus.charAt(0).toUpperCase() + perfStatus.slice(1);
                    const sName = matchKid?.firstName || matchKid?.name || 'Your child';
                    await notifyOrSeed(
                      key,
                      perfUpdatedAt || new Date().toISOString(),
                      {
                        title: 'From Teacher • Performance Trend Updated',
                        body: `${sName}'s performance trend status is now ${prettyPerf}.${perfRemark ? ` Remark: ${perfRemark}` : ''}`,
                        senderLabel: 'Performance',
                        route: 'Performance',
                        module: 'Performance',
                        refId: String(sid),
                      },
                      { alwaysNotifyIfUnseen: true },
                    );
                  }
                }
              }
            } catch { }
          })());

          // Assessments / Grades Updated
          tasks.push((async () => {
            try {
              const clsQ = cfg.studentClassId ? `&classId=${encodeURIComponent(cfg.studentClassId)}` : '';
              const assRes: any = await apiFetch(`/api/v1/assessments?limit=15${clsQ}`);
              const assesses = toArr(assRes);
              for (const a of assesses) {
                if (!a?.id) continue;
                const status = String(a.status || 'open').toLowerCase();
                const aName = a.name || a.title || 'Assessment';
                const subj = a.subject || a.subjectName || '';
                await notifyOrSeed(`assess_${a.id}_${status}`, a.updatedAt || a.createdAt, {
                  title: 'From Teacher • Exam / Grade Update',
                  body: `${subj ? `${subj}: ` : ''}${aName}${a.status ? ` (${a.status})` : ''}`,
                  senderLabel: 'Performance',
                  route: 'Performance',
                  module: 'Performance',
                  refId: String(a.id),
                });
              }
            } catch { }
          })());

          if (prefs.leaves !== false) {
            tasks.push((async () => {
              try {
                const lvRes: any = await apiFetch(`/api/v1/students/${encodeURIComponent(sid)}/leaves`);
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
            })());
          }

          tasks.push((async () => {
            try {
              const ptmRes: any = await apiFetch(`/api/v1/ptm/student/${encodeURIComponent(sid)}`);
              const ptms = toArr(ptmRes);
              for (const ptm of ptms) {
                if (!ptm?.id) continue;
                const ptmStatusLower = String(ptm.status || '').toLowerCase();
                if (ptmStatusLower.includes('reschedule')) continue;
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
          })());
        } else if (role === 'Teacher') {
          if (prefs.leaves !== false) {
            tasks.push((async () => {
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
            })());

            tasks.push((async () => {
              try {
                const myLvRes: any = await apiFetch('/api/v1/staff/me/leaves?limit=30');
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
            })());
          }

          if (prefs.payroll !== false) {
            tasks.push((async () => {
              try {
                const payRes: any = await apiFetch('/api/v1/hr-payroll/my-salary');
                const slips = toArr(payRes);
                for (const slip of slips) {
                  if (!slip?.id) continue;
                  const stamp = slip.paidAt || slip.updatedAt || slip.createdAt || '';
                  const netVal = slip.netPay !== undefined ? slip.netPay : slip.netSalary;
                  const netTxt = netVal ? ` (Net Rs.${Number(netVal).toLocaleString()})` : '';
                  await notifyOrSeed(`t_payslip_${slip.id}`, stamp, {
                    title: 'From Admin • Payslip Released',
                    body: `${slip.month || 'Salary'}${slip.year ? ` ${slip.year}` : ''} payslip is ready${netTxt}.`,
                    senderLabel: 'My Salary',
                    route: 'My Salary',
                    module: 'My Salary',
                    refId: String(slip.id),
                  });
                }
              } catch { }
            })());
          }

          tasks.push((async () => {
            try {
              const subRes: any = await apiFetch('/api/v1/substitution/my-classes?limit=25');
              const subs = toArr(subRes);
              for (const sub of subs) {
                if (!sub?.id || sub.seenAt) continue;
                const clsSec = [sub.className, sub.sectionName].filter(Boolean).join(' - ');
                await notifyOrSeed(
                  `t_sub_${sub.id}`,
                  sub.updatedAt || sub.createdAt || sub.date,
                  {
                    title: 'From Admin • Substitution Assigned',
                    body: `${sub.date || 'Upcoming'} · Period ${sub.periodNumber || ''}${sub.subjectName ? ` · ${sub.subjectName}` : ''}${clsSec ? ` (${clsSec})` : ''}`,
                    senderLabel: 'My Substitutions',
                    route: 'My Substitutions',
                    module: 'My Substitutions',
                    refId: String(sub.id),
                  },
                  { alwaysNotifyIfUnseen: true },
                );
              }
            } catch { }
          })());
        } else if (role === 'Admin') {
          if (prefs.leaves !== false) {
            tasks.push((async () => {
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
            })());
          }

          tasks.push((async () => {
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
          })());

          tasks.push((async () => {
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
          })());
        }

        await Promise.allSettled(tasks);

        if (seedKeys.length > 0) {
          await ZunaNotificationModule.markKeysSeen(uid, seedKeys).catch(() => { });
        }
        if (!seeded && seedIdentity) {
          await ZunaNotificationModule.setBaselineSeeded(seedIdentity, true).catch(() => { });
        }

        // Refresh native token after apiFetch (in case silent JWT refresh occurred)
        await syncNativeNotificationSession({
          userId: uid,
          role,
          userName: cfg.userName,
          studentId: cfg.studentId,
          studentClassId: cfg.studentClassId,
          studentSectionId: cfg.studentSectionId,
          studentIds: cfg.studentIds,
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
  }, [
    config.enabled,
    config.userId,
    config.role,
    config.studentId,
    config.studentClassId,
    config.studentSectionId,
    config.refreshSignal,
  ]);
}
