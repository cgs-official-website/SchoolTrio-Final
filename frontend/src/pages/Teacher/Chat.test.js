import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Teacher Chat - Delete Broadcast Channel Option', () => {
  const chatPath = path.resolve(__dirname, 'Chat.jsx');
  const chatApiPath = path.resolve(__dirname, '../../api/chats.js');
  const chatContent = fs.readFileSync(chatPath, 'utf-8');
  const chatApiContent = fs.readFileSync(chatApiPath, 'utf-8');

  it('exposes deleteChatChannel in chats API client', () => {
    expect(chatApiContent).toContain('export async function deleteChatChannel(channelId)');
    expect(chatApiContent).toContain("method: 'DELETE'");
    expect(chatApiContent).toContain('/api/v1/chats/channels/${encodeURIComponent(channelId)}');
  });

  it('checks chats delete permission and restricts teacher deletions to class channels', () => {
    expect(chatContent).toContain("const { canCreate, canDelete } = usePermissions();");
    expect(chatContent).toContain("const hasDeletePermission = canDelete('chats');");
    expect(chatContent).toContain('const canDeleteChannel = (channel) => Boolean(channel && hasDeletePermission && (isAdmin || channel.classId));');
  });

  it('renders delete channel controls with confirmation modal and live refresh notification', () => {
    expect(chatContent).toContain('promptDeleteChannel');
    expect(chatContent).toContain('chatsApi.deleteChatChannel(channel.id)');
    expect(chatContent).toContain('Delete Broadcast Channel');
    expect(chatContent).toContain('Delete Channel');
    expect(chatContent).toContain("notifyDataChanged('chats');");
  });

  it('loads all teacher-assigned classes and provides a class selector for class teachers in messaging and channel creation', () => {
    expect(chatContent).toContain("import { listMyClasses } from '../../api/classes';");
    expect(chatContent).toContain("import { flattenClassesWithSections } from '../../utils/classSorting';");
    expect(chatContent).toContain('const hasClassTeacherAssignment = isAdmin || scopeIsClassTeacher === true || assignedUnits.some((u) => u.isClassTeacher);');
    expect(chatContent).toContain('aria-label="Select Class for Messaging"');
    expect(chatContent).toContain('handleClassSelectionChange');
    expect(chatContent).toContain('visibleChannels');
    expect(chatContent).toContain('uniqueClassOptions.map((c) => (');
    expect(chatContent).toContain('{isAdmin && <option value="all">Entire School</option>}');
  });
});

describe('Teacher & Parent Chat - Message Edit & Delete', () => {
  const teacherChatContent = fs.readFileSync(path.resolve(__dirname, 'Chat.jsx'), 'utf-8');
  const parentChatContent = fs.readFileSync(path.resolve(__dirname, '../Parent/Chat.jsx'), 'utf-8');
  const chatApiContent = fs.readFileSync(path.resolve(__dirname, '../../api/chats.js'), 'utf-8');

  it('exposes editChatMessage and deleteChatMessage in chats API client', () => {
    expect(chatApiContent).toContain('export async function editChatMessage(roomId, messageId, text)');
    expect(chatApiContent).toContain("method: 'PATCH'");
    expect(chatApiContent).toContain('export async function deleteChatMessage(roomId, messageId, scope');
  });

  it('wires Delete for Everyone / Delete for Me modal and inline Edit UI in Teacher Chat', () => {
    expect(teacherChatContent).toContain('chatsApi.deleteChatMessage(roomId, targetMsgId, scope)');
    expect(teacherChatContent).toContain('chatsApi.editChatMessage(roomId, editingMessage.id, trimmedText)');
    expect(teacherChatContent).toContain('This message was deleted');
    expect(teacherChatContent).toContain('edited ·');
    expect(teacherChatContent).toContain('MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000');
  });

  it('wires Delete for Everyone / Delete for Me modal and inline Edit UI in Parent Chat', () => {
    expect(parentChatContent).toContain('chatsApi.deleteChatMessage(roomId, targetMsgId, scope)');
    expect(parentChatContent).toContain('chatsApi.editChatMessage(roomId, editingMessage.id, trimmedText)');
    expect(parentChatContent).toContain('Delete for Everyone');
    expect(parentChatContent).toContain('Delete for Me');
    expect(parentChatContent).toContain('This message was deleted');
    expect(parentChatContent).toContain('edited ·');
  });

  it('shows WhatsApp-style read ticks on Teacher channel posts and keeps Parent channels/posts synced & marked read', () => {
    expect(teacherChatContent).not.toContain('<Clock size={10} />');
    expect(teacherChatContent).toContain('<CheckCheck size={13} />');
    expect(teacherChatContent).toContain('<Check size={13} />');
    expect(teacherChatContent).toContain('Seen by ${readCount} / ${totalRecipients} parents');
    expect(teacherChatContent).toContain('a.readCount !== b.readCount');
    expect(teacherChatContent).toContain('a.totalRecipients !== b.totalRecipients');
    expect(chatApiContent).toContain('export async function markChannelRead(channelId)');
    expect(teacherChatContent).toContain('chatsApi.listChannelPosts(activeChannel.id, { limit: 100 })');
    expect(parentChatContent).toContain('chatsApi.listChannelPosts(channelId, { limit: 100 })');
    expect(parentChatContent).toContain('chatsApi.listChannelPosts(activeChannel.id, { limit: 100 })');
    expect(parentChatContent).toContain('chatsApi.markChannelRead(activeChannelId)');
    expect(parentChatContent).toContain("activeTab === 'channels' && activeChannel?.id");
  });
});
