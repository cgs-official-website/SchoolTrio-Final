import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeAuthUser } from '../utils/userAdapter';

vi.mock('../api/notices', () => ({ noticesApi: {} }));
vi.mock('../api/chats', () => ({ chatsApi: {} }));
vi.mock('../api/notifications', () => ({ notificationsApi: {} }));
vi.mock('../api/academic-resources', () => ({ getUnreadResourceCount: vi.fn() }));
vi.mock('../api/homework', () => ({ homeworkApi: {} }));
vi.mock('../api/leaves', () => ({ leavesApi: {} }));
vi.mock('../api/canteen', () => ({ canteenApi: {} }));
vi.mock('../api/complaints', () => ({ complaintsApi: {} }));
vi.mock('../api/substitution', () => ({ getMyUnseenSubstitutionCount: vi.fn() }));

// Provide minimal browser globals for module import in Node vitest environment
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
}

const { readCount, resolveNotificationTypeForModule } = await import('./NotificationContext.jsx');

const contextSource = fs.readFileSync(path.resolve(__dirname, 'NotificationContext.jsx'), 'utf-8');
const parentDashSource = fs.readFileSync(path.resolve(__dirname, '../pages/ParentDashboard.jsx'), 'utf-8');
const teacherDashSource = fs.readFileSync(path.resolve(__dirname, '../pages/TeacherDashboard.jsx'), 'utf-8');

describe('NotificationContext & Sidebar Module Badges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('readCount extracts counts from { data: { unseenCount } }, { data: { count } }, and { count } shapes safely', () => {
    expect(readCount({ success: true, data: { unseenCount: 3 } })).toBe(3);
    expect(readCount({ success: true, data: { count: 7 } })).toBe(7);
    expect(readCount({ count: 4 })).toBe(4);
    expect(readCount({ data: { count: 0 } })).toBe(0);
    expect(readCount({})).toBe(0);
    expect(readCount(null)).toBe(0);
    expect(readCount(undefined)).toBe(0);
  });

  it('userAdapter normalizes TENANT_USER/STAFF teachers (loginPanel teacher or teaching staffType) to role "teacher"', () => {
    const tenantUserTeacher = normalizeAuthUser({
      id: 'u-1',
      email: 't1@school.test',
      systemRole: 'TENANT_USER',
      roleAssignments: [{ schoolRole: { name: 'Subject Teacher', loginPanel: 'teacher' } }],
      staffProfile: { name: 'Ms. Priya', staffType: 'non-teaching' }
    });
    expect(tenantUserTeacher.role).toBe('teacher');
    expect(tenantUserTeacher.loginPanel).toBe('teacher');

    const staffTeachingUser = normalizeAuthUser({
      id: 'u-2',
      email: 't2@school.test',
      systemRole: 'STAFF',
      staffProfile: { name: 'Mr. Raj', staffType: 'Teaching' }
    });
    expect(staffTeachingUser.role).toBe('teacher');
  });

  it('maps sidebar moduleKeys to backend Notification.type strings for clearBadge and polling', () => {
    expect(resolveNotificationTypeForModule('ptm', false)).toBe('ptm');
    expect(resolveNotificationTypeForModule('ptm', true)).toBe('ptm');
    expect(resolveNotificationTypeForModule('leaves', true)).toBe('leave');
    expect(resolveNotificationTypeForModule('leaves', false)).toBe('leave');
    expect(resolveNotificationTypeForModule('attendance', false)).toBe('attendance');
    expect(resolveNotificationTypeForModule('performance', false)).toBe('performance');
    expect(resolveNotificationTypeForModule('report_card', false)).toBe('report_card');
    expect(resolveNotificationTypeForModule('canteen', false)).toBe('canteen');
    expect(resolveNotificationTypeForModule('resources', false)).toBe('resource');
    expect(resolveNotificationTypeForModule('transport', false)).toBe('transport');
    expect(resolveNotificationTypeForModule('homework', true)).toBe('homework_submission');
    expect(resolveNotificationTypeForModule('homework', false)).toBe('homework');
    expect(resolveNotificationTypeForModule('substitution', true)).toBe('substitution');
  });

  it('fetches parent homework count via notifications type=homework without homeworkApi/since, calls fetchComplaintsPending on mount, and clears typed notifications', () => {
    expect(contextSource).not.toContain('homeworkApi');
    expect(contextSource).toContain("const type = isTeacherPortalUser ? 'homework_submission' : 'homework';");
    expect(contextSource).toContain('fetchComplaintsPending();');
    expect(contextSource).toMatch(/notificationsApi\s*\.markAllNotificationsRead\(\{\s*type:\s*notifType\s*\}\)/);
    expect(contextSource).toContain('isTeacherPortalUser');
    expect(contextSource).toContain("if (entity === 'ptm' || entity === 'notifications' || entity === 'all') fetchPtmUnread();");
    expect(contextSource).toContain('setInterval');
    expect(contextSource).toContain('15000');
  });

  it('configures all Parent & Teacher sidebar moduleKeys and caps badge numbers at 99+ when not active', () => {
    for (const key of ['performance', 'ptm', 'attendance', 'canteen', 'homework', 'resources', 'report_card', 'leaves', 'chats', 'transport', 'noticeboard']) {
      expect(parentDashSource).toContain(`moduleKey: '${key}'`);
    }
    for (const key of ['ptm', 'leaves', 'homework', 'chats', 'resources', 'noticeboard']) {
      expect(teacherDashSource).toContain(`moduleKey: '${key}'`);
    }
    expect(parentDashSource).toContain("unreadCounts[item.moduleKey] > 99 ? '99+' : unreadCounts[item.moduleKey]");
    expect(teacherDashSource).toContain("unreadCounts[item.moduleKey] > 99 ? '99+' : unreadCounts[item.moduleKey]");
    expect(teacherDashSource).toContain("badgeKey: 'substitution'");
    expect(teacherDashSource).not.toContain('upcomingSubCount');
    expect(teacherDashSource).not.toContain('getMySubstitutionClasses');
    expect(contextSource).toContain("substitution: 'substitution'");
    expect(contextSource).toContain('getMyUnseenSubstitutionCount');
    expect(contextSource).toContain('setModuleBadgeCount');
    expect(contextSource).toContain('refreshSubstitutionBadge');
  });

  it('TeacherTimetable substitution slots carry substitutionId and seenAt and call markMySubstitutionsSeen', () => {
    const teacherTimetableSource = fs.readFileSync(
      path.resolve(__dirname, '../pages/Teacher/TeacherTimetable.jsx'),
      'utf-8'
    );
    expect(teacherTimetableSource).toContain('substitutionId: sub.id');
    expect(teacherTimetableSource).toContain('seenAt: sub.seenAt ?? null');
    expect(teacherTimetableSource).toContain('markMySubstitutionsSeen');
    expect(teacherTimetableSource).toContain("setModuleBadgeCount?.('substitution'");
  });
});
