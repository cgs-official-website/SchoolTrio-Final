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
});
