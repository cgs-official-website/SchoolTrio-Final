import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  isAdminProfile,
  computeBellUnreadSummary,
  buildPendingAdminItems,
  getNotificationTargetPath
} from './TopNavbar.jsx';

const topNavbarSource = fs.readFileSync(
  path.resolve(__dirname, 'TopNavbar.jsx'),
  'utf8'
);

const contextSource = fs.readFileSync(
  path.resolve(__dirname, '../context/NotificationContext.jsx'),
  'utf8'
);

describe('TopNavbar Admin Notification Bell & Pending Alerts', () => {
  describe('computeBellUnreadSummary & deduplication', () => {
    it('includes admin pending leaves, canteen, and complaints in totalUnread', () => {
      const summary = computeBellUnreadSummary({
        notifications: [],
        notices: [],
        unreadCounts: { leaves: 3, complaints: 2, canteen: 1, notifications: 0, noticeboard: 0, chats: 0 },
        currentUserId: 'admin-1',
        isAdminUser: true
      });

      expect(summary.totalUnread).toBe(6);
      expect(summary.hasUnread).toBe(true);
    });

    it('returns zero totalUnread and hasUnread=false when all counts are 0', () => {
      const summary = computeBellUnreadSummary({
        notifications: [],
        notices: [{ id: 'n1', viewedBy: [{ userId: 'admin-1' }] }],
        unreadCounts: { leaves: 0, complaints: 0, canteen: 0, notifications: 0, noticeboard: 0, chats: 0 },
        currentUserId: 'admin-1',
        isAdminUser: true
      });

      expect(summary.totalUnread).toBe(0);
      expect(summary.hasUnread).toBe(false);
    });

    it('avoids double counting between school-wide notifications and pending workflow counts, and between notices and noticeboard badge', () => {
      const summary = computeBellUnreadSummary({
        notifications: [
          { id: 'n-leave', type: 'leave_request', read: false },
          { id: 'n-adm', type: 'admission_application', read: false }
        ],
        notices: [
          { id: 'notice-1', viewedBy: [] }
        ],
        unreadCounts: {
          leaves: 1,
          complaints: 0,
          canteen: 0,
          notifications: 2,
          noticeboard: 1,
          chats: 0
        },
        currentUserId: 'admin-1',
        isAdminUser: true
      });

      // 1 notice + 1 admission_application + 1 deduplicated leave = 3 (not 6)
      expect(summary.totalUnread).toBe(3);
      expect(summary.hasUnread).toBe(true);
    });

    it('ignores admin-only pending badges for non-admin users', () => {
      const summary = computeBellUnreadSummary({
        notifications: [],
        notices: [],
        unreadCounts: { leaves: 4, complaints: 2, canteen: 1, chats: 2 },
        currentUserId: 'teacher-1',
        isAdminUser: false
      });

      expect(summary.totalUnread).toBe(2);
    });
  });

  describe('buildPendingAdminItems & navigation routes', () => {
    it('builds clickable admin pending items only for non-zero counts with real app routes', () => {
      const items = buildPendingAdminItems({
        isAdminUser: true,
        unreadCounts: { leaves: 2, canteen: 0, complaints: 3 }
      });

      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({
        title: 'Pending Leave Requests',
        path: '/admin/leaves',
        count: 2
      });
      expect(items[0].description).toContain('2 pending leave requests');
      expect(items[1]).toMatchObject({
        title: 'Pending Complaints',
        path: '/admin',
        count: 3
      });

      const zeroItems = buildPendingAdminItems({
        isAdminUser: true,
        unreadCounts: { leaves: 0, canteen: 0, complaints: 0 }
      });
      expect(zeroItems).toHaveLength(0);
    });

    it('resolves navigation paths for new admin and teacher notification types including substitution', () => {
      const admin = { role: 'admin', systemRole: 'SCHOOL_ADMIN' };
      const teacher = { role: 'teacher', systemRole: 'TEACHER', loginPanel: 'teacher' };
      expect(isAdminProfile(admin)).toBe(true);
      expect(getNotificationTargetPath({ type: 'personal', sourceType: 'leave_request' }, admin)).toBe('/admin/leaves');
      expect(getNotificationTargetPath({ type: 'personal', sourceType: 'canteen_request' }, admin)).toBe('/admin/canteen');
      expect(getNotificationTargetPath({ type: 'personal', sourceType: 'admission_application' }, admin)).toBe('/admin/students');
      expect(getNotificationTargetPath({ type: 'personal', sourceType: 'complaint' }, admin)).toBe('/admin');
      expect(getNotificationTargetPath({ type: 'personal', sourceType: 'substitution' }, admin)).toBe('/admin/substitution');
      expect(getNotificationTargetPath({ type: 'personal', sourceType: 'substitution' }, teacher)).toBe('/teacher/substitutions');
    });
  });

  describe('Bell UI & NotificationContext invariants', () => {
    it('renders visible >=18px red count badge with 99+ cap, aria-label, pending items click-to-navigate, and immediate Mark all read', () => {
      expect(topNavbarSource).toContain('min-w-[18px] h-[18px]');
      expect(topNavbarSource).toContain('bg-red-600 text-white');
      expect(topNavbarSource).toContain("totalUnread > 99 ? '99+' : totalUnread");
      expect(topNavbarSource).toContain('aria-label={`${totalUnread} new notifications`}');
      expect(topNavbarSource).toContain('{totalUnread} new');
      expect(topNavbarSource).toMatch(/setShowNotifications\(false\);\s*navigate\(item\.path\)/);
      expect(topNavbarSource).toContain('No new notifications');
      expect(topNavbarSource).toContain("clearBadge('leaves')");
      expect(topNavbarSource).toContain("clearBadge('complaints')");
      expect(topNavbarSource).toContain("clearBadge('canteen')");
      expect(topNavbarSource).toContain('animate-pulse');
    });

    it('updates NotificationContext to support loginPanel=admin accounts and single-badge decrement', () => {
      expect(contextSource).toContain("userProfile?.loginPanel === 'admin'");
      expect(contextSource).toContain('if (!isAdminAccount) return;');
      expect(contextSource).toContain('decrementBadge');
      expect(contextSource).toContain('refreshModuleBadge');
      expect(contextSource).toContain('15000');
      expect(contextSource).toContain('visibilitychange');
      expect(topNavbarSource).toContain("'canteen'");
      expect(topNavbarSource).toContain("'leaves'");
      expect(topNavbarSource).toContain("'substitution'");
    });
  });
});
