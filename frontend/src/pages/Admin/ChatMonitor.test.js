import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_MESSAGES_PAGE_LIMIT,
  isDeletedMessage,
  areMessagesEqual,
  prependOlderMessages,
  mergeLatestMessages,
  getMessagesViewState,
  getMessageDateKey,
  formatMessageDateLabel,
  formatSenderRoleLabel
} from './ChatMonitor.jsx';

const monitorSource = fs.readFileSync(
  path.resolve(__dirname, 'ChatMonitor.jsx'),
  'utf8'
);

describe('ChatMonitor Admin Read-Only Audit View', () => {
  describe('View state & error vs empty state separation', () => {
    it('shows error state instead of empty state when message loading fails', () => {
      expect(
        getMessagesViewState({
          loadingMessages: false,
          messagesError: '403 Forbidden',
          messages: []
        })
      ).toBe('error');
    });

    it('shows empty state ONLY when loading succeeded with zero messages and no error', () => {
      expect(
        getMessagesViewState({
          loadingMessages: false,
          messagesError: null,
          messages: []
        })
      ).toBe('empty');
    });

    it('shows loading state while fetching and messages state when messages exist', () => {
      expect(
        getMessagesViewState({
          loadingMessages: true,
          messagesError: 'previous error',
          messages: []
        })
      ).toBe('loading');

      expect(
        getMessagesViewState({
          loadingMessages: false,
          messagesError: null,
          messages: [{ id: 'm1', text: 'Hello' }]
        })
      ).toBe('messages');
    });
  });

  describe('Deleted, edited & pagination helpers', () => {
    it('detects deleted-for-everyone messages via deleted or isDeletedForEveryone flags', () => {
      expect(isDeletedMessage({ id: '1', deleted: true })).toBe(true);
      expect(isDeletedMessage({ id: '2', isDeletedForEveryone: true })).toBe(true);
      expect(isDeletedMessage({ id: '3', deleted: false })).toBe(false);
    });

    it('detects edits and deletions when comparing message arrays', () => {
      const a = [{ id: '1', text: 'Hi', editedAt: null, deletedAt: null }];
      const b = [{ id: '1', text: 'Hi', editedAt: '2026-12-14T06:00:00Z', deletedAt: null }];
      const c = [{ id: '1', text: 'Hi', editedAt: null, deletedAt: '2026-12-14T06:05:00Z', deleted: true }];
      expect(areMessagesEqual(a, b)).toBe(false);
      expect(areMessagesEqual(a, c)).toBe(false);
    });

    it('prepends older message pages chronologically without duplicates', () => {
      const older = [
        { id: 'm1', text: 'First', createdAt: '2026-12-14T01:00:00Z' },
        { id: 'm2', text: 'Second', createdAt: '2026-12-14T02:00:00Z' }
      ];
      const current = [
        { id: 'm2', text: 'Second', createdAt: '2026-12-14T02:00:00Z' },
        { id: 'm3', text: 'Third', createdAt: '2026-12-14T03:00:00Z' }
      ];
      const merged = prependOlderMessages(current, older);
      expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    });

    it('preserves already-loaded older messages when polling refreshes the latest page', () => {
      const prev = [
        { id: 'm1', text: 'Old 1', createdAt: '2026-12-14T01:00:00Z' },
        { id: 'm2', text: 'Recent 2', createdAt: '2026-12-14T02:00:00Z' }
      ];
      const latestPoll = [
        { id: 'm2', text: 'Recent 2 edited', editedAt: '2026-12-14T02:05:00Z', createdAt: '2026-12-14T02:00:00Z' },
        { id: 'm3', text: 'Newest 3', createdAt: '2026-12-14T03:00:00Z' }
      ];
      const merged = mergeLatestMessages(prev, latestPoll);
      expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
      expect(merged[1].text).toBe('Recent 2 edited');
    });

    it('formats date keys, Today/Yesterday date labels, and Teacher/Parent role labels', () => {
      const now = new Date();
      const yesterday = new Date(now);
      yesterday.setDate(now.getDate() - 1);

      expect(formatMessageDateLabel(now.toISOString())).toBe('Today');
      expect(formatMessageDateLabel(yesterday.toISOString())).toBe('Yesterday');
      expect(getMessageDateKey('2026-12-10T10:00:00Z')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(formatSenderRoleLabel('teacher')).toBe('Teacher');
      expect(formatSenderRoleLabel('parent')).toBe('Parent');
    });
  });

  describe('Component error handling & audit UI invariants', () => {
    it('loads newest page with limit 100 and does not clear messages inside catch blocks', () => {
      expect(ADMIN_MESSAGES_PAGE_LIMIT).toBe(100);
      expect(monitorSource).toContain('limit: ADMIN_MESSAGES_PAGE_LIMIT');

      const loadBlockMatch = monitorSource.match(/const loadThreadMessages = useCallback\([\s\S]*?\n  \}, \[\]\);/);
      expect(loadBlockMatch).not.toBeNull();
      const loadCatch = loadBlockMatch[0].split('} catch (err) {')[1];
      expect(loadCatch).toContain('setMessagesError(errMsg)');
      expect(loadCatch).not.toContain('setMessages([])');

      const pollBlockMatch = monitorSource.match(/const pollThreadMessages = async \(\) => \{[\s\S]*?\n    \};/);
      expect(pollBlockMatch).not.toBeNull();
      const pollCatch = pollBlockMatch[0].split('} catch (_err) {')[1];
      expect(pollCatch).not.toContain('setMessages(');
    });

    it('renders explicit error UI with Retry, empty state, deleted masking, edited label, and read-only banner without any message input', () => {
      expect(monitorSource).toContain('Could not load messages');
      expect(monitorSource).toContain('Retry');
      expect(monitorSource).toContain('No messages in this thread yet.');
      expect(monitorSource).toContain('Message deleted by sender');
      expect(monitorSource).toContain('Load older messages');
      expect(monitorSource).toContain('scrollRestoreRef');
      expect(monitorSource).toContain('data-testid="date-separator"');
      expect(monitorSource).toContain('Parent: {activeThread.parentName');
      expect(monitorSource).toContain('data-testid="edited-label"');
      expect(monitorSource).toContain('data-testid="readonly-audit-banner"');
      expect(monitorSource).toContain('Read-Only Audit Mode');
      expect(monitorSource).not.toContain('sendChatMessage');
      expect(monitorSource).not.toContain('editChatMessage');
      expect(monitorSource).not.toContain('deleteChatMessage');
    });
  });
});
