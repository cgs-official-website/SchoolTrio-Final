import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { chatsApi } from '../../api/chats';
import { listMyClasses } from '../../api/classes';
import { studentsApi } from '../../api/students';
import { useTeacherScope } from '../../hooks/useTeacherScope';
import { flattenClassesWithSections } from '../../utils/classSorting';
import { LuMessageSquare as MessageSquare, LuFile as FileIcon, LuTrash2 as Trash2, LuPencil as Pencil, LuCheck as Check, LuCheckCheck as CheckCheck, LuDownload as DownloadIcon, LuX as XIcon, LuCopy as Copy, LuForward as Forward, LuBan as Ban } from 'react-icons/lu';
import toast from 'react-hot-toast';
import ChatInput from '../../components/ChatInput';
import usePermissions from '../../hooks/usePermissions';
import CustomAudioPlayer from '../../components/CustomAudioPlayer';
import ConfirmModal from '../../components/ConfirmModal';
import { notifyDataChanged } from '../../utils/liveData';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import * as XLSX from 'xlsx';

const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;

function isWithinEditWindow(createdAt) {
  if (!createdAt) return false;
  return Date.now() - new Date(createdAt).getTime() <= MESSAGE_EDIT_WINDOW_MS;
}

function getPreviewFromMessage(msg) {
  if (!msg) return null;
  if (msg.deleted || msg.isDeletedForEveryone) return 'This message was deleted';
  if (msg.text) return msg.text;
  if (msg.mediaType) return `[${msg.mediaType}]`;
  return '[Attachment]';
}

function areMessagesEqual(prev, next) {
  if (prev === next) return true;
  if (!prev || !next) return false;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.text !== b.text ||
      a.mediaUrl !== b.mediaUrl ||
      a.mediaType !== b.mediaType ||
      a.editedAt !== b.editedAt ||
      a.deleted !== b.deleted ||
      a.isDeletedForEveryone !== b.isDeletedForEveryone ||
      a.readCount !== b.readCount ||
      a.totalRecipients !== b.totalRecipients
    ) {
      return false;
    }
  }
  return true;
}

export default function TeacherChat() {
  const { userProfile, currentUser } = useAuth();
  const { canCreate, canDelete } = usePermissions();
  const hasSendPermission = canCreate('chats'); // send messages / create channels
  const hasDeletePermission = canDelete('chats');
  const isAdmin = ['admin', 'school_admin', 'principal', 'superadmin', 'super_admin']
    .includes(String(userProfile?.role || userProfile?.systemRole || '').toLowerCase());
  const canDeleteChannel = (channel) => Boolean(channel && hasDeletePermission && (isAdmin || channel.classId));
  const schoolId = userProfile?.schoolId;
  // Class + SECTION the teacher is class teacher of (default scope)
  const {
    classId: scopedClassId,
    sectionId: scopedSectionId,
    isClassTeacher: scopeIsClassTeacher,
    loading: scopeLoading
  } = useTeacherScope();
  const [assignedUnits, setAssignedUnits] = useState([]);
  const [loadingAssignedUnits, setLoadingAssignedUnits] = useState(true);
  const [selectedUnitKey, setSelectedUnitKey] = useState('');

  useEffect(() => {
    if (!schoolId) {
      setAssignedUnits([]);
      setLoadingAssignedUnits(false);
      return;
    }
    let isCancelled = false;
    setLoadingAssignedUnits(true);
    listMyClasses()
      .then((res) => {
        if (isCancelled) return;
        const rawClasses = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        const units = flattenClassesWithSections(rawClasses).map((u) => ({
          ...u,
          isClassTeacher: Boolean(u.rawSection ? u.rawSection.isClassTeacher : u.rawClass?.isClassTeacher)
        }));
        setAssignedUnits(units);
        setSelectedUnitKey((prev) => {
          if (prev && units.some((u) => u.key === prev)) return prev;
          const preferred = units.find((u) => u.isClassTeacher) || units[0];
          return preferred?.key || '';
        });
      })
      .catch((err) => {
        console.error('Error fetching assigned classes for messaging:', err);
        if (!isCancelled) setAssignedUnits([]);
      })
      .finally(() => {
        if (!isCancelled) setLoadingAssignedUnits(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [schoolId]);

  const hasClassTeacherAssignment = isAdmin || scopeIsClassTeacher === true || assignedUnits.some((u) => u.isClassTeacher);
  const activeUnit = assignedUnits.find((u) => u.key === selectedUnitKey) || assignedUnits.find((u) => u.isClassTeacher) || assignedUnits[0] || null;
  const isScopeBusy = scopeLoading || loadingAssignedUnits;
  const classId = isScopeBusy ? null : (activeUnit?.classId || scopedClassId || null);
  const sectionId = isScopeBusy ? null : (activeUnit ? (activeUnit.sectionId || null) : scopedSectionId);
  const currentUserId = currentUser?.uid || userProfile?.id || userProfile?.userId;

  const [students, setStudents] = useState([]);
  const [activeStudent, setActiveStudent] = useState(null);

  // Channels State
  const [activeTab, setActiveTab] = useState('dms'); // 'dms' | 'channels'
  const [channels, setChannels] = useState([]);
  const [activeChannel, setActiveChannel] = useState(null);
  const [loadingChannels, setLoadingChannels] = useState(true);
  const [showCreateChannelModal, setShowCreateChannelModal] = useState(false);
  const [deletingChannel, setDeletingChannel] = useState(false);

  const [messages, setMessages] = useState([]);
  const messagesRef = useRef([]);
  const messagesCacheRef = useRef(new Map()); // roomId -> last loaded messages
  messagesRef.current = messages;
  const [parentLinked, setParentLinked] = useState(null);
  const messagesEndRef = useRef(null);
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    onConfirm: null,
    message: '',
    title: 'Confirm Action',
    confirmText: 'Confirm'
  });

  const [linkedParentId, setLinkedParentId] = useState(null);
  const [previewFile, setPreviewFile] = useState(null); // { url, type }
  const [deleteModal, setDeleteModal] = useState({ isOpen: false, msgId: null, isMe: false });
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [editingMessage, setEditingMessage] = useState(null); // { id, text }
  const [savingEdit, setSavingEdit] = useState(false);

  const [roomError, setRoomError] = useState('');
  const [parentName, setParentName] = useState('');
  const [chatRoomData, setChatRoomData] = useState(null);
  const [loadingStudents, setLoadingStudents] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const handleDownload = async (url, customName = 'file') => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;

      let fileName = customName;
      try {
        const decoded = decodeURIComponent(url.split('/').pop().split('?')[0]);
        if (decoded && decoded.includes('.')) {
          fileName = decoded;
        }
      } catch (e) {
        console.warn(e);
      }

      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      console.error("Error downloading file:", err);
      window.open(url, '_blank');
    }
  };

  // Fetch students and rooms via REST API
  const fetchStudentsAndChats = useCallback(async () => {
    if (!schoolId) {
      setLoadingStudents(false);
      return;
    }

    try {
      // 1. Fetch class students if classId exists
      let classStudents = [];
      if (classId) {
        try {
          const studentsRes = await studentsApi.listStudents({ classId, ...(sectionId ? { sectionId } : {}), limit: 100 });
          classStudents = Array.isArray(studentsRes?.data) ? studentsRes.data : [];
        } catch (err) {
          console.error("Error fetching class students:", err);
        }
      }

      // 2. Fetch teacher's chat rooms
      let rooms = [];
      try {
        const roomsRes = await chatsApi.listChatRooms({ limit: 100 });
        rooms = Array.isArray(roomsRes?.data) ? roomsRes.data : [];
      } catch (err) {
        console.error("Error fetching chat rooms:", err);
      }

      const roomsMap = new Map();
      rooms.forEach(r => {
        roomsMap.set(r.studentId, r);
      });

      const allStudentsMap = new Map();

      // Add class students
      classStudents.forEach(s => {
        allStudentsMap.set(s.id, {
          ...s,
          unreadCount: 0,
          lastMessageTime: null
        });
      });

      // Enrich with chat room metadata and add any out-of-class chat students
      rooms.forEach(room => {
        const existing = allStudentsMap.get(room.studentId);
        if (existing) {
          allStudentsMap.set(room.studentId, {
            ...existing,
            unreadCount: room.unreadCountTeacher || room.unreadCount_teacher || 0,
            lastMessageTime: room.lastMessageTime || null,
            roomId: room.id,
            parentName: room.parentName || null,
            parentId: room.parentId || null,
            status: room.status || 'active'
          });
        } else if (!classId || (!sectionId && room.classId === classId)) {
          // Out-of-class/fallback student matching the active class filter
          const fullName = room.studentName || 'Student';
          const nameParts = fullName.split(' ');
          allStudentsMap.set(room.studentId, {
            id: room.studentId,
            firstName: nameParts[0] || 'Student',
            lastName: nameParts.slice(1).join(' ') || '',
            unreadCount: room.unreadCountTeacher || room.unreadCount_teacher || 0,
            lastMessageTime: room.lastMessageTime || null,
            roomId: room.id,
            parentName: room.parentName || null,
            parentId: room.parentId || null,
            status: room.status || 'active'
          });
        }
      });

      const enrichedStudents = Array.from(allStudentsMap.values());

      // Sort by last message time, then name
      enrichedStudents.sort((a, b) => {
        if (a.lastMessageTime && b.lastMessageTime) {
          return new Date(b.lastMessageTime) - new Date(a.lastMessageTime);
        }
        if (a.lastMessageTime) return -1;
        if (b.lastMessageTime) return 1;
        return (a.firstName || '').localeCompare(b.firstName || '');
      });

      setStudents(enrichedStudents);
    } catch (error) {
      console.error("Error fetching students and chats:", error);
    } finally {
      setLoadingStudents(false);
    }
  }, [schoolId, classId, sectionId]);

  useEffect(() => {
    if (isScopeBusy) return;
    fetchStudentsAndChats();
  }, [fetchStudentsAndChats, isScopeBusy]);

  // Fetch Channels via REST API
  const fetchChannels = useCallback(async ({ silent = false } = {}) => {
    if (schoolId) {
      if (!silent) setLoadingChannels(true);
      try {
        const res = await chatsApi.listChatChannels({ limit: 50 });
        const channelsData = Array.isArray(res?.data) ? res.data : [];
        setChannels(channelsData);
      } catch (err) {
        console.error("Error fetching channels:", err);
      } finally {
        setLoadingChannels(false);
      }
    } else {
      setLoadingChannels(false);
    }
  }, [schoolId]);

  useEffect(() => {
    fetchChannels();
  }, [fetchChannels]);

  // Handle Channel Selection & Posts Fetch
  useEffect(() => {
    let isCancelled = false;
    if (activeTab === 'channels' && activeChannel && schoolId) {
      setMessages([]);
      chatsApi.listChannelPosts(activeChannel.id, { limit: 100 })
        .then(res => {
          if (!isCancelled) {
            setMessages(Array.isArray(res?.data) ? res.data : []);
          }
        })
        .catch(err => {
          console.error("Error loading channel posts:", err);
          if (!isCancelled) {
            toast.error(err?.message || "Failed to load channel posts");
          }
        });
    }
    return () => {
      isCancelled = true;
    };
  }, [activeChannel, activeTab, schoolId]);

  // Handle Student Selection & Room Resolution & Messages Fetch
  useEffect(() => {
    let isCancelled = false;

    const setupChat = async () => {
      if (activeStudent && schoolId) {
        setParentName(activeStudent.parentName || 'Parent');
        setLinkedParentId(activeStudent.parentId || null);
        setParentLinked(Boolean(activeStudent.parentId));
        setRoomError('');
        setEditingMessage(null);

        // Show cached messages instantly when re-opening a chat (no spinner)
        const cached = (activeStudent.roomId ? messagesCacheRef.current.get(activeStudent.roomId) : null);
        setMessages(cached || []);
        setLoadingMessages(!cached);

        try {
          // 1. Room: reuse the roomId we already have from the rooms list (skips the slow
          //    resolve call = several DB queries + scope check + upsert + audit log).
          let room;
          if (activeStudent.roomId) {
            room = {
              id: activeStudent.roomId,
              parentName: activeStudent.parentName,
              parentId: activeStudent.parentId,
              status: activeStudent.status || 'active',
              unreadCountTeacher: activeStudent.unreadCount || 0
            };
            setChatRoomData(room);
          } else {
            setChatRoomData(null);
            const roomRes = await chatsApi.resolveChatRoom({ studentId: activeStudent.id });
            room = roomRes?.data || roomRes;
            if (isCancelled) return;
            setChatRoomData(room);
            setParentName(room.parentName || (activeStudent.parentName || 'Parent'));
            setLinkedParentId(room.parentId || activeStudent.parentId || null);
            setParentLinked(Boolean(room.parentId || activeStudent.parentId));
          }

          // 2. Messages + mark-read in parallel (mark-read no longer waits for messages)
          const needsRead = (room.unreadCountTeacher > 0 || activeStudent.unreadCount > 0);
          const readPromise = needsRead
            ? chatsApi.markChatRoomRead(room.id).then(() => {
              notifyDataChanged('chats-read');
              if (!isCancelled) {
                setStudents(prev => prev.map(s => s.id === activeStudent.id ? { ...s, unreadCount: 0 } : s));
                setChatRoomData(prev => prev ? { ...prev, unreadCountTeacher: 0, unreadCount_teacher: 0 } : prev);
              }
            }).catch(err => console.error("Failed to mark chat as read:", err))
            : null;

          const messagesRes = await chatsApi.listChatMessages(room.id, { limit: 100 });
          if (!isCancelled) {
            const msgs = Array.isArray(messagesRes?.data) ? messagesRes.data : [];
            messagesCacheRef.current.set(room.id, msgs);
            setMessages(prev => areMessagesEqual(prev, msgs) ? prev : msgs);
          }
          await readPromise;
        } catch (error) {
          if (!isCancelled) {
            console.error("Error setting up chat room:", error);
            setRoomError(error?.message || 'Failed to load chat conversation.');
            toast.error(error?.message || "Failed to load chat conversation.");
          }
        } finally {
          if (!isCancelled) {
            setLoadingMessages(false);
          }
        }
      }
    };

    setupChat();

    return () => {
      isCancelled = true;
    };
  }, [activeStudent, schoolId]);

  // Auto-refresh via live data broadcast
  useLiveDataRefresh(useCallback(() => {
    fetchStudentsAndChats();
    fetchChannels({ silent: true });
    if (activeTab === 'dms' && chatRoomData?.id) {
      chatsApi.listChatMessages(chatRoomData.id, { limit: 100 })
        .then(res => {
          const newMsgs = Array.isArray(res?.data) ? res.data : [];
          setMessages(prev => areMessagesEqual(prev, newMsgs) ? prev : newMsgs);
        })
        .catch(() => { });
    } else if (activeTab === 'channels' && activeChannel?.id) {
      chatsApi.listChannelPosts(activeChannel.id, { limit: 100 })
        .then(res => {
          const newPosts = Array.isArray(res?.data) ? res.data : [];
          setMessages(prev => areMessagesEqual(prev, newPosts) ? prev : newPosts);
        })
        .catch(() => { });
    }
  }, [fetchStudentsAndChats, fetchChannels, activeTab, chatRoomData?.id, activeChannel?.id]), [fetchStudentsAndChats, fetchChannels, activeTab, chatRoomData?.id, activeChannel?.id], ['chats', 'all']);

  // Periodic message polling for active DM room
  useEffect(() => {
    if (activeTab !== 'dms' || !chatRoomData?.id || !schoolId) return;

    let isCancelled = false;
    let inFlight = false;
    const roomId = chatRoomData.id;
    const pollMessages = async () => {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const messagesRes = await chatsApi.listChatMessages(roomId, { limit: 100 });
        if (isCancelled) return;
        const newMsgs = Array.isArray(messagesRes?.data) ? messagesRes.data : [];
        const prevMsgs = messagesRef.current;
        if (areMessagesEqual(prevMsgs, newMsgs)) return;
        const prevIds = new Set(prevMsgs.map(m => m.id));
        const hasIncoming = newMsgs.some(m => !prevIds.has(m.id) && !(m.senderRole === 'teacher' || m.senderId === currentUserId));
        messagesCacheRef.current.set(roomId, newMsgs);
        setMessages(newMsgs);
        // New message from parent while this chat is open -> mark read immediately
        if (hasIncoming) {
          chatsApi.markChatRoomRead(roomId).then(() => notifyDataChanged('chats-read')).catch(() => { });
          setStudents(prev => prev.map(s => s.roomId === roomId ? { ...s, unreadCount: 0 } : s));
        }
      } catch (err) { /* ignore transient poll errors */ } finally { inFlight = false; }
    };

    // ~2s polling = near real-time (backend has no websocket/SSE)
    const interval = setInterval(pollMessages, 2000);
    return () => {
      isCancelled = true;
      clearInterval(interval);
    };
  }, [activeTab, chatRoomData?.id, schoolId, currentUserId, activeStudent?.id]);

  // Periodic polling for active Channel posts
  useEffect(() => {
    if (activeTab !== 'channels' || !activeChannel?.id || !schoolId) return;

    let isCancelled = false;
    const pollChannelPosts = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await chatsApi.listChannelPosts(activeChannel.id, { limit: 100 });
        if (isCancelled) return;
        const newPosts = Array.isArray(res?.data) ? res.data : [];
        setMessages(prev => areMessagesEqual(prev, newPosts) ? prev : newPosts);
      } catch (err) { }
    };

    const interval = setInterval(pollChannelPosts, 2000);
    return () => {
      isCancelled = true;
      clearInterval(interval);
    };
  }, [activeTab, activeChannel?.id, schoolId]);

  // Periodic polling for student list unread updates
  useEffect(() => {
    if (!schoolId) return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchStudentsAndChats();
      }
    }, 6000);
    return () => clearInterval(interval);
  }, [schoolId, fetchStudentsAndChats]);

  // Auto-scroll to bottom of messages
  const lastMessageId = messages.length ? messages[messages.length - 1]?.id : null;
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lastMessageId, chatRoomData?.id, activeChannel?.id]);

  const handleSendMessage = async (text, mediaUrl, mediaType) => {
    if (!schoolId) return;
    if (!hasSendPermission) {
      toast.error("You don't have permission to send messages.");
      return;
    }

    try {
      if (activeTab === 'channels' && activeChannel) {
        const payload = {
          text: text || null,
          mediaUrl: mediaUrl || null,
          mediaType: mediaType || null
        };
        const res = await chatsApi.createChannelPost(activeChannel.id, payload);
        const createdPost = res?.data || res;
        setMessages(prev => (prev.some(m => m.id === createdPost?.id) ? prev : [...prev, createdPost]));
        notifyDataChanged('chats');
      } else if (activeTab === 'dms' && activeStudent) {
        let roomId = chatRoomData?.id;
        if (!roomId) {
          const roomRes = await chatsApi.resolveChatRoom({ studentId: activeStudent.id });
          const room = roomRes?.data || roomRes;
          roomId = room.id;
          setChatRoomData(room);
        }

        const payload = {
          text: text || null,
          mediaUrl: mediaUrl || null,
          mediaType: mediaType || null
        };
        const res = await chatsApi.sendChatMessage(roomId, payload);
        const createdMsg = res?.data || res;

        setMessages(prev => (prev.some(m => m.id === createdMsg.id) ? prev : [...prev, createdMsg]));
        notifyDataChanged('chats');

        // Update local room metadata & student ordering
        const previewText = text || (mediaType ? `[${mediaType}]` : '[Attachment]');
        const now = createdMsg.createdAt || new Date().toISOString();

        setChatRoomData(prev => prev ? { ...prev, lastMessage: previewText, lastMessageTime: now } : prev);
        setStudents(prev => {
          const updated = prev.map(s => s.id === activeStudent.id ? { ...s, lastMessageTime: now } : s);
          updated.sort((a, b) => {
            if (a.lastMessageTime && b.lastMessageTime) {
              return new Date(b.lastMessageTime) - new Date(a.lastMessageTime);
            }
            if (a.lastMessageTime) return -1;
            if (b.lastMessageTime) return 1;
            return (a.firstName || '').localeCompare(b.firstName || '');
          });
          return updated;
        });
      }
    } catch (error) {
      console.error("Error sending message:", error);
      toast.error(error?.message || "Failed to send message.");
    }
  };

  const handleDeleteAction = async (type) => {
    const targetMsgId = deleteModal.msgId;
    const roomId = chatRoomData?.id;
    if (!targetMsgId || !roomId || deletingMessage) return;

    const scope = type === 'for_everyone' ? 'everyone' : 'me';
    setDeletingMessage(true);
    try {
      const res = await chatsApi.deleteChatMessage(roomId, targetMsgId, scope);
      const data = res?.data || res;

      if (scope === 'everyone') {
        const nextMessages = messagesRef.current.map((m) =>
          m.id === targetMsgId
            ? {
                ...m,
                text: null,
                mediaUrl: null,
                mediaType: null,
                deleted: true,
                isDeletedForEveryone: true,
                deletedAt: data?.deletedAt || new Date().toISOString()
              }
            : m
        );
        messagesCacheRef.current.set(roomId, nextMessages);
        setMessages(nextMessages);
        if (editingMessage?.id === targetMsgId) {
          setEditingMessage(null);
        }
        const latestMsg = nextMessages[nextMessages.length - 1];
        if (latestMsg?.id === targetMsgId) {
          setChatRoomData((prev) => (prev ? { ...prev, lastMessage: 'This message was deleted' } : prev));
        }
        toast.success('Message deleted for everyone');
      } else {
        const nextMessages = messagesRef.current.filter((m) => m.id !== targetMsgId);
        messagesCacheRef.current.set(roomId, nextMessages);
        setMessages(nextMessages);
        if (editingMessage?.id === targetMsgId) {
          setEditingMessage(null);
        }
        const latestMsg = nextMessages[nextMessages.length - 1] || null;
        setChatRoomData((prev) =>
          prev
            ? {
                ...prev,
                lastMessage: getPreviewFromMessage(latestMsg),
                lastMessageTime: latestMsg?.createdAt || null
              }
            : prev
        );
        toast.success('Message removed from your view');
      }

      setDeleteModal({ isOpen: false, msgId: null, isMe: false });
      notifyDataChanged('chats');
    } catch (error) {
      console.error('Error deleting message:', error);
      toast.error(error?.message || 'Failed to delete message');
    } finally {
      setDeletingMessage(false);
    }
  };

  const handleStartEdit = (msg) => {
    const isDeleted = Boolean(msg?.deleted || msg?.isDeletedForEveryone);
    const hasMedia = Boolean(msg?.mediaUrl || msg?.mediaType);
    if (!msg || isDeleted || hasMedia || !isWithinEditWindow(msg.createdAt)) return;
    setEditingMessage({ id: msg.id, text: msg.text || '' });
  };

  const handleCancelEdit = () => {
    if (savingEdit) return;
    setEditingMessage(null);
  };

  const handleSaveEdit = async () => {
    const roomId = chatRoomData?.id;
    if (!editingMessage || !roomId || savingEdit) return;
    const trimmedText = editingMessage.text.trim();
    if (!trimmedText) {
      toast.error('Message text cannot be empty');
      return;
    }

    setSavingEdit(true);
    try {
      const res = await chatsApi.editChatMessage(roomId, editingMessage.id, trimmedText);
      const updated = res?.data || res;

      const nextMessages = messagesRef.current.map((m) =>
        m.id === editingMessage.id ? { ...m, ...updated } : m
      );
      messagesCacheRef.current.set(roomId, nextMessages);
      setMessages(nextMessages);
      const latestMsg = nextMessages[nextMessages.length - 1];
      if (latestMsg?.id === editingMessage.id) {
        setChatRoomData((prev) => (prev ? { ...prev, lastMessage: updated?.text || trimmedText } : prev));
      }
      setEditingMessage(null);
      notifyDataChanged('chats');
      toast.success('Message updated');
    } catch (error) {
      console.error('Error editing message:', error);
      toast.error(error?.message || 'Failed to edit message');
    } finally {
      setSavingEdit(false);
    }
  };

  const promptDeleteChannel = (channel, e) => {
    if (e) e.stopPropagation();
    if (!canDeleteChannel(channel) || deletingChannel) return;

    setConfirmModal({
      isOpen: true,
      title: 'Delete Broadcast Channel',
      confirmText: 'Delete Channel',
      message: `Are you sure you want to delete the broadcast channel "${channel.name}"? All announcements in this channel will be permanently removed.`,
      onConfirm: async () => {
        if (deletingChannel) return;
        setDeletingChannel(true);
        try {
          await chatsApi.deleteChatChannel(channel.id);
          setChannels((prev) => prev.filter((c) => c.id !== channel.id));
          if (activeChannel?.id === channel.id) {
            setActiveChannel(null);
            setMessages([]);
          }
          setConfirmModal((prev) => ({ ...prev, isOpen: false }));
          notifyDataChanged('chats');
          toast.success('Broadcast channel deleted successfully!');
        } catch (err) {
          console.error('Error deleting channel:', err);
          toast.error(err?.message || 'Failed to delete broadcast channel');
        } finally {
          setDeletingChannel(false);
        }
      }
    });
  };

  const handleCopy = (text) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast.success("Message copied");
  };

  const handleForward = (text) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast.success("Message copied to clipboard for forwarding");
  };

  const formatDateSeparator = (dateString) => {
    const date = new Date(dateString);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);

    if (date.toDateString() === today.toDateString()) return 'Today';
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';

    return date.toLocaleDateString('en-GB');
  };

  const renderMessageContent = (msg, isMe) => {
    if (msg.deleted || msg.isDeletedForEveryone) {
      return (
        <p className="text-sm italic flex items-center gap-1 opacity-70">
          <Ban size={14} /> This message was deleted
        </p>
      );
    }

    return (
      <div className="flex flex-col gap-2">
        {msg.mediaUrl && (
          <div className="mb-1">
            {msg.mediaType === 'image' && (
              <button
                onClick={() => setPreviewFile({ url: msg.mediaUrl, type: 'image' })}
                className="focus:outline-none hover:opacity-90 transition-opacity text-left block"
              >
                <img src={msg.mediaUrl} alt="Attachment" className="max-w-full h-auto max-h-48 rounded-lg object-contain bg-black/5 dark:bg-white/5 cursor-zoom-in" />
              </button>
            )}
            {msg.mediaType === 'audio' && (
              <CustomAudioPlayer src={msg.mediaUrl} isMe={isMe} />
            )}
            {msg.mediaType === 'document' && (
              <button
                onClick={() => setPreviewFile({ url: msg.mediaUrl, type: 'document' })}
                className="flex items-center gap-2 p-3 bg-black/5 dark:bg-white/5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition-colors focus:outline-none text-left w-full text-inherit"
              >
                <FileIcon size={20} className="shrink-0" />
                <span className="text-sm font-semibold underline truncate">View Document</span>
              </button>
            )}
          </div>
        )}
        {msg.text && <p className="text-sm whitespace-pre-wrap">{msg.text}</p>}
      </div>
    );
  };

  const handleDownloadExcel = async () => {
    try {
      const toastId = toast.loading('Generating Excel sheet...');
      const roomsRes = await chatsApi.listChatRooms({ limit: 100 });
      const rooms = Array.isArray(roomsRes?.data) ? roomsRes.data : [];
      const roomsMap = new Map();
      rooms.forEach(c => roomsMap.set(c.studentId, c));

      // Construct rows based on roster
      const data = students.map(student => {
        const chatInfo = roomsMap.get(student.id);
        return {
          "Student ID": student.id,
          "Student Name": `${student.firstName} ${student.lastName || ''}`.trim(),
          "Parent Name": chatInfo?.parentName || student.parentName || 'Unknown',
          "Chat Status": chatInfo?.status === 'completed' ? 'Completed' : 'Active',
          "Last Activity": chatInfo?.lastMessageTime ? new Date(chatInfo.lastMessageTime).toLocaleString() : 'N/A'
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(data);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Parent Chat Status");

      // Auto-size columns
      const cols = [{ wch: 15 }, { wch: 25 }, { wch: 25 }, { wch: 15 }, { wch: 20 }];
      worksheet['!cols'] = cols;

      XLSX.writeFile(workbook, `Parent_Chats_Status_${new Date().toISOString().split('T')[0]}.xlsx`);
      toast.dismiss(toastId);
      toast.success('Excel sheet downloaded successfully!');
    } catch (error) {
      console.error("Error generating Excel:", error);
      toast.error('Failed to download Excel sheet');
    }
  };

  const handleClassSelectionChange = (nextKey) => {
    setSelectedUnitKey(nextKey);
    const nextUnit = assignedUnits.find((u) => u.key === nextKey);
    setActiveStudent(null);
    setChatRoomData(null);
    setRoomError('');
    if (activeTab === 'dms') {
      setMessages([]);
    } else if (activeChannel?.classId && nextUnit?.classId && activeChannel.classId !== nextUnit.classId) {
      setActiveChannel(null);
      setMessages([]);
    }
  };

  const visibleChannels = hasClassTeacherAssignment && classId
    ? channels.filter((ch) => !ch.classId || ch.classId === classId)
    : channels;

  const uniqueClassOptions = [];
  assignedUnits.forEach((u) => {
    if (!u.classId) return;
    const rawName = (u.rawClass?.name || u.label.split(' - ')[0] || u.label).trim();
    const classLabel = /^\d+$/.test(rawName) ? `Class ${rawName}` : rawName;
    const existing = uniqueClassOptions.find((c) => c.classId === u.classId);
    if (existing) {
      if (u.isClassTeacher) existing.isClassTeacher = true;
    } else {
      uniqueClassOptions.push({ classId: u.classId, label: classLabel, isClassTeacher: Boolean(u.isClassTeacher) });
    }
  });

  if (loadingStudents) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="p-0 sm:p-4 md:p-8 max-w-7xl mx-auto h-[100dvh] md:h-[calc(100vh-2rem)] flex flex-col bg-slate-50 dark:bg-slate-800 md:bg-transparent">
      <div className="mb-4 md:mb-6 shrink-0 p-4 md:p-0 bg-white dark:bg-slate-900 md:bg-transparent border-b border-slate-200 dark:border-slate-700 md:border-transparent">
        <h1 className="text-2xl md:text-3xl font-bold text-slate-900 dark:text-white">Parent Messaging</h1>
        <p className="text-sm md:text-base text-slate-500 dark:text-slate-400 mt-1">Communicate directly with parents of your students.</p>
      </div>

      <div className="flex flex-col lg:flex-row gap-0 md:gap-6 flex-1 min-h-0 bg-white dark:bg-slate-900 md:bg-transparent">

        {/* Sidebar */}
        <div className={`w-full lg:w-80 flex-col bg-white dark:bg-slate-900 md:border md:border-slate-200 md:rounded-3xl overflow-hidden md:shadow-sm shrink-0 ${activeStudent || activeChannel ? 'hidden lg:flex' : 'flex'
          }`}>
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex flex-col gap-4">
            <div className="flex justify-between items-center">
              <h2 className="font-bold text-slate-700 dark:text-slate-200">Messaging</h2>
              {activeTab === 'dms' && (
                <button
                  onClick={handleDownloadExcel}
                  title="Download Live Sheet"
                  className="p-2 bg-primary-50 text-primary-600 rounded-lg hover:bg-primary-100 dark:hover:bg-slate-700 transition-colors"
                >
                  <DownloadIcon size={18} />
                </button>
              )}
              {activeTab === 'channels' && hasSendPermission && (
                <button
                  onClick={() => setShowCreateChannelModal(true)}
                  title="Create Channel"
                  className="px-3 py-1.5 bg-primary-600 text-white text-xs font-bold rounded-lg hover:bg-primary-700 transition-colors"
                >
                  + Create
                </button>
              )}
            </div>
            {assignedUnits.length > 0 && (
              <div>
                <label
                  htmlFor="teacher-chat-class-select"
                  className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5"
                >
                  Class / Section
                </label>
                <select
                  id="teacher-chat-class-select"
                  aria-label="Select Class for Messaging"
                  value={activeUnit?.key || ''}
                  onChange={(e) => handleClassSelectionChange(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-primary-500 focus:outline-none"
                >
                  {assignedUnits.map((u) => (
                    <option key={u.key} value={u.key}>
                      {u.label}{u.isClassTeacher ? ' (Class Teacher)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex bg-slate-100 dark:bg-slate-700 rounded-xl p-1">
              <button
                onClick={() => { setActiveTab('dms'); setActiveChannel(null); }}
                className={`flex-1 text-sm font-bold py-1.5 rounded-lg transition-colors ${activeTab === 'dms' ? 'bg-white dark:bg-slate-900 shadow-sm text-slate-900 dark:text-white' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
              >
                DMs
              </button>
              <button
                onClick={() => { setActiveTab('channels'); setActiveStudent(null); }}
                className={`flex-1 text-sm font-bold py-1.5 rounded-lg transition-colors ${activeTab === 'channels' ? 'bg-white dark:bg-slate-900 shadow-sm text-slate-900 dark:text-white' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
              >
                Channels
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1 custom-scrollbar">
            {activeTab === 'dms' ? (
              students.length === 0 ? (
                <div className="p-6 text-center text-slate-500 dark:text-slate-400 text-sm">No students in your class.</div>
              ) : (
                students.map(student => (
                  <button
                    key={student.id}
                    onClick={() => setActiveStudent(student)}
                    className={`w-full text-left p-3 rounded-2xl flex items-center gap-3 transition-colors ${activeStudent?.id === student.id
                      ? 'bg-primary-50 dark:bg-slate-800 border-l-4 border-l-primary-600 border-y-transparent border-r-transparent shadow-sm'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800 border-l-4 border-transparent'
                      }`}
                  >
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm ${activeStudent?.id === student.id ? 'bg-primary-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                      }`}>
                      {(student.firstName || 'S').charAt(0)}{(student.lastName || '').charAt(0)}
                    </div>
                    <div className="overflow-hidden flex-1">
                      <div className="font-bold text-slate-900 dark:text-white truncate flex items-center justify-between">
                        <span>{student.firstName} {student.lastName || ''}</span>
                        {student.unreadCount > 0 && (
                          <span className="bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full">
                            {student.unreadCount}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">Parent Chat</div>
                    </div>
                  </button>
                ))
              )
            ) : (
              loadingChannels ? (
                <div className="p-6 text-center text-slate-500 dark:text-slate-400 text-sm">Loading channels...</div>
              ) : visibleChannels.length === 0 ? (
                <div className="p-6 text-center text-slate-500 dark:text-slate-400 text-sm">No channels found.</div>
              ) : (
                visibleChannels.map(channel => (
                  <div
                    key={channel.id}
                    className={`group w-full p-3 rounded-2xl flex items-center gap-3 transition-colors ${activeChannel?.id === channel.id
                      ? 'bg-primary-50 dark:bg-slate-800 border-l-4 border-l-primary-600 border-y-transparent border-r-transparent shadow-sm'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800 border-l-4 border-transparent'
                      }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveChannel(channel)}
                      className="flex items-center gap-3 flex-1 min-w-0 text-left focus:outline-none"
                    >
                      <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-lg shrink-0 ${activeChannel?.id === channel.id ? 'bg-primary-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                        }`}>
                        #
                      </div>
                      <div className="overflow-hidden flex-1">
                        <div className="font-bold text-slate-900 dark:text-white truncate">
                          <span>{channel.name}</span>
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{channel.className ? `Class ${channel.className}` : 'School Channel'}</div>
                      </div>
                    </button>
                    {canDeleteChannel(channel) && (
                      <button
                        type="button"
                        onClick={(e) => promptDeleteChannel(channel, e)}
                        disabled={deletingChannel}
                        title="Delete broadcast channel"
                        aria-label={`Delete broadcast channel ${channel.name}`}
                        className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-xl transition-colors opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100 shrink-0 disabled:opacity-50"
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                ))
              )
            )}
          </div>
        </div>

        {/* Main Chat Area */}
        <div className={`flex-1 bg-white dark:bg-slate-900 md:rounded-3xl md:border border-slate-200 dark:border-slate-700 md:shadow-sm flex-col min-h-0 overflow-hidden relative ${!activeStudent && !activeChannel ? 'hidden lg:flex' : 'flex'
          }`}>
          {activeTab === 'dms' && activeStudent && (
            <>
              {/* Chat Header */}
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-4">
                  <button
                    onClick={() => setActiveStudent(null)}
                    className="lg:hidden p-2 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full"
                  >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
                  </button>
                  <div className="w-12 h-12 rounded-full bg-primary-100 text-primary-700 flex items-center justify-center font-bold text-lg">
                    {(activeStudent.firstName || 'S').charAt(0)}{(activeStudent.lastName || '').charAt(0)}
                  </div>
                  <div>
                    <h2 className="font-bold text-slate-900 dark:text-white text-lg">
                      {parentName ? `Parent: ${parentName}` : `${activeStudent.firstName} ${activeStudent.lastName || ''}`}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      {roomError ? (
                        <><span className="w-2 h-2 rounded-full bg-red-500 inline-block"></span> Chat unavailable: {roomError}</>
                      ) : linkedParentId || parentLinked ? (
                        <><span className="w-2 h-2 rounded-full bg-green-500 inline-block"></span> Student: {activeStudent.firstName} {activeStudent.lastName || ''}</>
                      ) : (
                        <><span className="w-2 h-2 rounded-full bg-amber-500 inline-block"></span> Parent Not Registered</>
                      )}
                    </p>
                  </div>
                </div>
              </div>

              {/* Messages Area */}
              <div className="flex-1 p-4 md:p-6 overflow-y-auto overflow-x-hidden custom-scrollbar bg-[#f0f2f5] dark:bg-slate-900/50 shadow-inner flex flex-col gap-4 relative">
                {loadingMessages ? (
                  <div className="flex-1 flex justify-center items-center">
                    <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-600 border-t-transparent"></div>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-slate-400 dark:text-slate-300 text-center">
                    <MessageSquare size={48} className="mb-4 text-slate-200" />
                    <p>No messages yet.</p>
                    <p className="text-sm">Send a message to start the conversation.</p>
                  </div>
                ) : (
                  (() => {
                    let lastDateString = null;

                    return messages.map(msg => {
                      const isMe = msg.senderRole === 'teacher' || msg.senderId === currentUserId;
                      const isActualSender = msg.senderId ? msg.senderId === currentUserId : isMe;
                      const isDeleted = Boolean(msg.deleted || msg.isDeletedForEveryone);
                      const hasMedia = Boolean(msg.mediaUrl || msg.mediaType);
                      const canEdit = isActualSender && !isDeleted && !hasMedia && isWithinEditWindow(msg.createdAt);
                      const canDeleteEveryone = isActualSender || isAdmin;
                      const isEditingThis = editingMessage?.id === msg.id;
                      const msgDate = new Date(msg.createdAt).toDateString();
                      const showDateSeparator = msgDate !== lastDateString;
                      if (showDateSeparator) {
                        lastDateString = msgDate;
                      }

                      return (
                        <React.Fragment key={msg.id}>
                          {showDateSeparator && (
                            <div className="flex justify-center my-4 z-10">
                              <span className="bg-white/80 dark:bg-slate-800/80 backdrop-blur-md shadow-sm text-slate-500 dark:text-slate-400 text-[11px] font-bold px-4 py-1.5 rounded-full border border-slate-200/50 dark:border-slate-700/50">
                                {formatDateSeparator(msg.createdAt)}
                              </span>
                            </div>
                          )}
                          <div className={`flex ${isMe ? 'justify-end' : 'justify-start'} group items-center gap-2`}>

                            {/* Message Options (Me) */}
                            {isMe && !isDeleted && (
                              <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1 z-10 shrink-0">
                                {msg.text && <button onClick={() => handleCopy(msg.text)} className="p-1.5 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-800 dark:hover:text-slate-100 shadow-sm border border-slate-200 dark:border-slate-700" title="Copy"><Copy size={14} /></button>}
                                {msg.text && <button onClick={() => handleForward(msg.text)} className="p-1.5 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-800 dark:hover:text-slate-100 shadow-sm border border-slate-200 dark:border-slate-700" title="Forward"><Forward size={14} /></button>}
                                {isActualSender && (
                                  <button
                                    type="button"
                                    disabled={!canEdit}
                                    onClick={() => handleStartEdit(msg)}
                                    className="p-1.5 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-primary-600 shadow-sm border border-slate-200 dark:border-slate-700 disabled:opacity-40 disabled:cursor-not-allowed"
                                    title={hasMedia ? 'Media messages cannot be edited' : !isWithinEditWindow(msg.createdAt) ? 'Edit window expired (15 min)' : 'Edit'}
                                  >
                                    <Pencil size={14} />
                                  </button>
                                )}
                                <button onClick={() => setDeleteModal({ isOpen: true, msgId: msg.id, isMe: canDeleteEveryone })} className="p-1.5 bg-white dark:bg-slate-900 text-red-500 rounded-full hover:bg-red-50 dark:hover:bg-slate-800 hover:text-red-700 shadow-sm border border-slate-200 dark:border-slate-700" title="Delete"><Trash2 size={14} /></button>
                              </div>
                            )}

                            <div className={`max-w-[85%] md:max-w-[75%] rounded-2xl p-4 ${isMe
                              ? (isDeleted ? 'bg-primary-500 text-white/80 rounded-tr-sm' : 'bg-gradient-to-br from-primary-500 to-primary-600 text-white rounded-tr-sm shadow-md shadow-primary-500/20')
                              : (isDeleted ? 'bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded-tl-sm shadow-sm' : 'bg-white dark:bg-slate-900 border-0 text-slate-800 dark:text-slate-100 rounded-tl-sm shadow-md shadow-slate-200/50 dark:shadow-none')
                              } relative`}>

                              {isEditingThis ? (
                                <div className="flex flex-col gap-2 min-w-[220px]">
                                  <textarea
                                    rows={2}
                                    value={editingMessage.text}
                                    onChange={(e) => setEditingMessage((prev) => prev ? { ...prev, text: e.target.value } : prev)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' && !e.shiftKey) {
                                        e.preventDefault();
                                        handleSaveEdit();
                                      } else if (e.key === 'Escape') {
                                        handleCancelEdit();
                                      }
                                    }}
                                    className="w-full px-3 py-2 rounded-xl text-sm text-slate-900 dark:text-white bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-primary-400 resize-none"
                                    autoFocus
                                  />
                                  <div className="flex justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={handleCancelEdit}
                                      disabled={savingEdit}
                                      className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-white/20 hover:bg-white/30 text-white disabled:opacity-50"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onClick={handleSaveEdit}
                                      disabled={savingEdit || !editingMessage.text.trim()}
                                      className="px-2.5 py-1 text-xs font-bold rounded-lg bg-white text-primary-600 hover:bg-primary-50 disabled:opacity-50"
                                    >
                                      {savingEdit ? 'Saving...' : 'Save'}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                renderMessageContent(msg, isMe)
                              )}
                              <span className={`text-[10px] mt-1 flex items-center gap-1 ${isMe ? 'text-primary-200 justify-end' : 'text-slate-400 dark:text-slate-300 justify-start'}`}>
                                {msg.editedAt && !isDeleted && <span className="italic opacity-80">edited ·</span>}
                                {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                {isMe && (
                                  <span title="Delivered" className="font-bold ml-1 tracking-tighter">
                                    ✓✓
                                  </span>
                                )}
                              </span>
                            </div>

                            {/* Message Options (Non-Me) */}
                            {!isMe && !isDeleted && (
                              <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1 z-10 shrink-0">
                                {msg.text && <button onClick={() => handleCopy(msg.text)} className="p-1.5 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-800 dark:hover:text-slate-100 shadow-sm border border-slate-200 dark:border-slate-700" title="Copy"><Copy size={14} /></button>}
                                {msg.text && <button onClick={() => handleForward(msg.text)} className="p-1.5 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-800 dark:hover:text-slate-100 shadow-sm border border-slate-200 dark:border-slate-700" title="Forward"><Forward size={14} /></button>}
                                <button onClick={() => setDeleteModal({ isOpen: true, msgId: msg.id, isMe: canDeleteEveryone })} className="p-1.5 bg-white dark:bg-slate-900 text-red-500 rounded-full hover:bg-red-50 dark:hover:bg-slate-800 hover:text-red-700 shadow-sm border border-slate-200 dark:border-slate-700" title="Delete"><Trash2 size={14} /></button>
                              </div>
                            )}
                          </div>
                        </React.Fragment>
                      );
                    });
                  })()
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Input Area */}
              {hasSendPermission ? (
                <ChatInput
                  schoolId={schoolId}
                  chatRoomId={chatRoomData?.id || activeStudent.id}
                  onSendMessage={handleSendMessage}
                />
              ) : (
                <div data-testid="chat-view-only" className="shrink-0 px-4 py-3 text-center text-xs font-semibold text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800">
                  View only - you do not have permission to send messages.
                </div>
              )}
            </>
          )}

          {activeTab === 'dms' && !activeStudent && (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-400 dark:text-slate-300 p-8 text-center bg-slate-50/50 dark:bg-slate-800/50">
              <div className="w-20 h-20 rounded-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center mb-4">
                <MessageSquare size={32} className="text-slate-300" />
              </div>
              <h3 className="text-lg font-bold text-slate-700 dark:text-slate-200 mb-2">Select a student</h3>
              <p className="max-w-xs">Choose a student from the roster to view their parent's chat history or start a new conversation.</p>
            </div>
          )}

          {activeTab === 'channels' && activeChannel && (
            <>
              {/* Channel Header */}
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex items-center justify-between shrink-0 gap-3">
                <div className="flex items-center gap-4 min-w-0">
                  <button
                    onClick={() => setActiveChannel(null)}
                    className="lg:hidden p-2 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full shrink-0"
                  >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
                  </button>
                  <div className="w-12 h-12 rounded-full bg-primary-100 text-primary-700 flex items-center justify-center font-bold text-lg shrink-0">
                    #
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-bold text-slate-900 dark:text-white text-lg truncate">
                      {activeChannel.name}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {activeChannel.className ? `Class ${activeChannel.className}` : 'Group Channel'}
                    </p>
                  </div>
                </div>

                {canDeleteChannel(activeChannel) && (
                  <button
                    type="button"
                    onClick={() => promptDeleteChannel(activeChannel)}
                    disabled={deletingChannel}
                    title="Delete broadcast channel"
                    className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-semibold bg-red-50 text-red-600 hover:bg-red-100 dark:bg-red-950/40 dark:text-red-400 dark:hover:bg-red-950/60 border border-red-200/80 dark:border-red-900/60 transition-colors shrink-0 disabled:opacity-50"
                  >
                    <Trash2 size={16} />
                    <span className="hidden sm:inline">Delete Channel</span>
                  </button>
                )}
              </div>

              {/* Channel Messages */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6 custom-scrollbar bg-slate-50/30 dark:bg-slate-800/30">
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-slate-400 dark:text-slate-300 text-center">
                    <MessageSquare size={48} className="mb-4 text-slate-200" />
                    <p>No messages in this channel yet.</p>
                    <p className="text-sm mt-1">Send the first message!</p>
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isTeacher = msg.senderRole === 'teacher' || msg.senderId === currentUserId;
                    const isOwnPost = Boolean(currentUserId && msg.senderId === currentUserId);
                    const readCount = Number(msg.readCount) || 0;
                    const totalRecipients = Number(msg.totalRecipients) || 0;
                    const allSeen = totalRecipients > 0 && readCount === totalRecipients;
                    const seenTooltip = `Seen by ${readCount} / ${totalRecipients} parents`;
                    return (
                      <div key={msg.id} className={`flex flex-col ${isTeacher ? 'items-end' : 'items-start'}`}>
                        <div className={`text-xs font-semibold mb-1 ${isTeacher ? 'text-primary-600' : 'text-slate-500 dark:text-slate-400'}`}>
                          {msg.senderName || 'Sender'}
                        </div>
                        <div className={`max-w-[85%] sm:max-w-[75%] rounded-2xl p-4 shadow-sm ${isTeacher
                          ? 'bg-gradient-to-br from-primary-600 to-primary-700 text-white rounded-tr-none'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 rounded-tl-none'
                          }`}>
                          {msg.text && <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.text}</p>}
                          {msg.mediaUrl && (
                            <div className="mt-3">
                              {msg.mediaType === 'image' && (
                                <a href={msg.mediaUrl} target="_blank" rel="noreferrer" className="block w-48 h-48 sm:w-64 sm:h-64 rounded-xl overflow-hidden shadow-sm hover:opacity-90 transition-opacity">
                                  <img src={msg.mediaUrl} alt="attachment" className="w-full h-full object-cover" />
                                </a>
                              )}
                              {msg.mediaType === 'audio' && (
                                <div className="min-w-[200px] sm:min-w-[250px]">
                                  <CustomAudioPlayer src={msg.mediaUrl} isMe={isTeacher} />
                                </div>
                              )}
                              {msg.mediaType === 'document' && (
                                <button onClick={() => handleDownload(msg.mediaUrl)} className={`flex items-center gap-3 p-3 rounded-xl transition-colors w-full text-left ${isTeacher ? 'bg-primary-500 hover:bg-primary-400 text-white' : 'bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
                                  }`}>
                                  <div className={`p-2 rounded-lg shrink-0 ${isTeacher ? 'bg-primary-400 text-white' : 'bg-indigo-100 text-indigo-600'}`}>
                                    <FileIcon size={20} />
                                  </div>
                                  <div className="overflow-hidden">
                                    <div className="font-semibold text-sm truncate">Document File</div>
                                    <div className={`text-xs ${isTeacher ? 'text-primary-100' : 'text-slate-500 dark:text-slate-400'}`}>Click to download</div>
                                  </div>
                                </button>
                              )}
                            </div>
                          )}
                          <div className={`text-[10px] mt-2 flex items-center gap-1 ${isTeacher ? 'text-primary-100 justify-end' : 'text-slate-400 dark:text-slate-300'
                            }`}>
                            {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            {isOwnPost && (
                              <span
                                title={seenTooltip}
                                aria-label={seenTooltip}
                                className={`inline-flex items-center ml-0.5 ${allSeen ? 'text-sky-300' : 'text-primary-100/80'}`}
                              >
                                {allSeen ? <CheckCheck size={13} /> : <Check size={13} />}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Channel Message Input */}
              <div className="shrink-0 bg-white dark:bg-slate-900">
                {hasSendPermission ? (
                  <ChatInput onSendMessage={handleSendMessage} />
                ) : (
                  <div data-testid="chat-view-only" className="px-4 py-3 text-center text-xs font-semibold text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800">
                    View only - you do not have permission to post in channels.
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'channels' && !activeChannel && (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-400 dark:text-slate-300 p-8 text-center bg-slate-50/50 dark:bg-slate-800/50">
              <div className="w-20 h-20 rounded-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center mb-4">
                <MessageSquare size={32} className="text-slate-300" />
              </div>
              <h3 className="text-lg font-bold text-slate-700 dark:text-slate-200 mb-2">Select a channel</h3>
              <p className="max-w-xs">Choose a channel to start sending announcements.</p>
            </div>
          )}
        </div>
      </div>
      <ConfirmModal
        isOpen={confirmModal.isOpen}
        onClose={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
        onConfirm={confirmModal.onConfirm}
        message={confirmModal.message}
        title={confirmModal.title || 'Confirm Action'}
        confirmText={confirmModal.confirmText || 'Confirm'}
      />

      {deleteModal.isOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-[90]">
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 w-full max-w-sm shadow-xl">
            <h3 className="text-xl font-bold text-slate-900 dark:text-white mb-2">Delete Message</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">Are you sure you want to delete this message?</p>
            <div className="flex flex-col gap-2">
              {deleteModal.isMe && (
                <button
                  type="button"
                  disabled={deletingMessage}
                  onClick={() => handleDeleteAction('for_everyone')}
                  className="w-full py-3 px-4 bg-red-50 text-red-700 hover:bg-red-100 rounded-xl font-bold transition-colors disabled:opacity-50"
                >
                  Delete for Everyone
                </button>
              )}
              <button
                type="button"
                disabled={deletingMessage}
                onClick={() => handleDeleteAction('for_me')}
                className="w-full py-3 px-4 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl font-bold transition-colors disabled:opacity-50"
              >
                Delete for Me
              </button>
              <button
                type="button"
                disabled={deletingMessage}
                onClick={() => setDeleteModal({ isOpen: false, msgId: null, isMe: false })}
                className="w-full py-3 px-4 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-bold transition-colors mt-2 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {previewFile && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex flex-col items-center justify-center z-[9999] p-4 animate-fade-in">
          <div className="absolute top-4 right-4 flex items-center gap-3">
            <button
              onClick={() => handleDownload(previewFile.url)}
              className="p-3 bg-white/10 hover:bg-white/20 text-white rounded-full transition-colors flex items-center justify-center backdrop-blur-sm"
              title="Download File"
            >
              <DownloadIcon size={22} />
            </button>
            <button
              onClick={() => setPreviewFile(null)}
              className="p-3 bg-white/10 hover:bg-white/20 text-white rounded-full transition-colors flex items-center justify-center backdrop-blur-sm"
              title="Close Preview"
            >
              <XIcon size={22} />
            </button>
          </div>
          <div className="max-w-4xl w-full max-h-[85vh] flex items-center justify-center p-4">
            {previewFile.type === 'image' ? (
              <img
                src={previewFile.url}
                alt="Preview"
                className="max-w-full max-h-[80vh] object-contain rounded-2xl shadow-2xl border border-white/10"
              />
            ) : (
              previewFile.url.toLowerCase().includes('.pdf') || previewFile.url.toLowerCase().includes('/raw/upload') ? (
                <iframe
                  src={previewFile.url}
                  title="Document Preview"
                  className="w-[85vw] md:w-[70vw] h-[75vh] rounded-2xl border border-white/10 bg-white dark:bg-slate-900 shadow-2xl"
                />
              ) : (
                <div className="bg-white dark:bg-slate-900 rounded-3xl p-8 max-w-md w-full shadow-2xl border border-slate-200 dark:border-slate-700 text-center flex flex-col items-center gap-6">
                  <div className="w-20 h-20 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded-3xl flex items-center justify-center shadow-inner">
                    <FileIcon size={40} />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-slate-900 dark:text-white truncate max-w-xs mx-auto">
                      {decodeURIComponent(previewFile.url.split('/').pop().split('?')[0]) || 'Attachment Document'}
                    </h3>
                    <p className="text-sm text-slate-400 dark:text-slate-300 mt-2">Preview is not supported for this file extension.</p>
                  </div>
                  <button
                    onClick={() => handleDownload(previewFile.url)}
                    className="w-full py-3 bg-slate-900 text-white hover:bg-slate-800 rounded-xl font-bold transition-all active:scale-95 flex items-center justify-center gap-2 shadow-lg"
                  >
                    <DownloadIcon size={18} /> Download to View
                  </button>
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* Create Channel Modal */}
      {showCreateChannelModal && (
        <div className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl p-6 relative">
            <button
              onClick={() => setShowCreateChannelModal(false)}
              className="absolute top-4 right-4 p-2 text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors"
            >
              <XIcon size={20} />
            </button>

            <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-6">Create New Channel</h2>

            <form onSubmit={async (e) => {
              e.preventDefault();
              const formData = new FormData(e.target);
              const name = formData.get('name');
              const targetClass = formData.get('targetClass'); // 'all' or classId

              if (!name || !name.trim()) return;

              try {
                const targetClassId = targetClass === 'all' ? null : (targetClass || classId);
                const res = await chatsApi.createChatChannel({
                  name: name.trim(),
                  classId: targetClassId
                });
                const newChannel = res?.data || res;
                setChannels(prev => [newChannel, ...prev]);
                if (targetClassId && targetClassId !== classId) {
                  const matchingUnit = assignedUnits.find((u) => u.classId === targetClassId);
                  if (matchingUnit) setSelectedUnitKey(matchingUnit.key);
                }
                setActiveChannel(newChannel);
                setActiveTab('channels');
                setShowCreateChannelModal(false);
                notifyDataChanged('chats');
                toast.success('Channel created successfully!');
              } catch (err) {
                console.error("Error creating channel:", err);
                toast.error(err?.message || 'Failed to create channel');
              }
            }} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Channel Name</label>
                <input
                  type="text"
                  name="name"
                  required
                  placeholder="e.g. 10A Science Announcements"
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Target Audience</label>
                <select
                  name="targetClass"
                  defaultValue={classId || uniqueClassOptions[0]?.classId || ''}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:outline-none bg-white dark:bg-slate-900"
                >
                  {uniqueClassOptions.length > 0 ? (
                    uniqueClassOptions.map((c) => (
                      <option key={c.classId} value={c.classId}>
                        {c.label}{c.isClassTeacher ? ' (Class Teacher)' : ''}
                      </option>
                    ))
                  ) : (
                    <option value={classId || ''}>My Assigned Class Only</option>
                  )}
                  {isAdmin && <option value="all">Entire School</option>}
                </select>
              </div>
              <button
                type="submit"
                className="w-full mt-4 bg-primary-600 text-white font-bold py-3 rounded-xl hover:bg-primary-700 transition-colors"
              >
                Create Channel
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
