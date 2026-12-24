import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { chatsApi } from '../../api/chats';
import { listClasses } from '../../api/classes';
import { sortClassesAscending } from '../../utils/classSorting';
import { LuMessageSquare as MessageSquare, LuFile as FileIcon, LuSearch as Search, LuShieldAlert as ShieldAlert, LuDownload as DownloadIcon, LuX as XIcon, LuBan as Ban, LuRefreshCw as RefreshCw } from 'react-icons/lu';
import CustomAudioPlayer from '../../components/CustomAudioPlayer';
import toast from 'react-hot-toast';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { useAcademicYear } from '../../context/AcademicYearContext';

export const ADMIN_MESSAGES_PAGE_LIMIT = 100;

export function isDeletedMessage(msg) {
  return Boolean(msg?.deleted || msg?.isDeletedForEveryone);
}

export function areMessagesEqual(prev, next) {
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
      a.deletedAt !== b.deletedAt ||
      Boolean(a.deleted) !== Boolean(b.deleted) ||
      Boolean(a.isDeletedForEveryone) !== Boolean(b.isDeletedForEveryone)
    ) {
      return false;
    }
  }
  return true;
}

export function prependOlderMessages(prev = [], olderBatch = []) {
  if (!Array.isArray(olderBatch) || olderBatch.length === 0) return prev;
  if (!Array.isArray(prev) || prev.length === 0) return olderBatch;
  const prevIds = new Set(prev.map((m) => m.id));
  const uniqueOlder = olderBatch.filter((m) => !prevIds.has(m.id));
  if (uniqueOlder.length === 0) return prev;
  return [...uniqueOlder, ...prev];
}

export function mergeLatestMessages(prev = [], latestBatch = []) {
  if (!Array.isArray(latestBatch) || latestBatch.length === 0) {
    return Array.isArray(prev) && prev.length === 0 ? prev : [];
  }
  if (!Array.isArray(prev) || prev.length === 0) return latestBatch;

  const latestById = new Map(latestBatch.map((m) => [m.id, m]));
  const firstLatestTime = new Date(latestBatch[0].createdAt).getTime();
  const preservedOlder = prev.filter(
    (m) => !latestById.has(m.id) && new Date(m.createdAt).getTime() < firstLatestTime
  );
  const merged = [...preservedOlder, ...latestBatch];
  return areMessagesEqual(prev, merged) ? prev : merged;
}

export function getMessagesViewState({ loadingMessages, messagesError, messages }) {
  if (loadingMessages) return 'loading';
  if (messagesError) return 'error';
  if (!Array.isArray(messages) || messages.length === 0) return 'empty';
  return 'messages';
}

export function getMessageDateKey(dateValue) {
  if (!dateValue) return '';
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatMessageDateLabel(dateValue) {
  const key = getMessageDateKey(dateValue);
  if (!key) return '';
  const now = new Date();
  if (key === getMessageDateKey(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === getMessageDateKey(yesterday)) return 'Yesterday';
  return new Date(dateValue).toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

export function formatSenderRoleLabel(senderRole) {
  if (!senderRole) return 'User';
  const normalized = String(senderRole).toLowerCase();
  if (normalized === 'teacher') return 'Teacher';
  if (normalized === 'parent') return 'Parent';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

// Upcoming-year view: hide messages that belong to earlier years. `since` is null otherwise.
export function limitToYear(res, since) {
  const data = Array.isArray(res?.data) ? res.data : [];
  if (!since) return res;
  const from = new Date(`${since}T00:00:00`).getTime();
  const inYear = data.filter((m) => new Date(m.createdAt).getTime() >= from);
  return {
    ...res,
    data: inYear,
    pagination: {
      ...res?.pagination,
      hasNextPage: inYear.length === data.length && Boolean(res?.pagination?.hasNextPage)
    }
  };
}

export default function ChatMonitor() {
  const { userProfile } = useAuth();
  const schoolId = userProfile?.schoolId;

  // Only an upcoming year changes what this page loads; current / past years are unaffected.
  const { selected: selectedYear } = useAcademicYear();
  const upcomingYear = selectedYear && !selectedYear.isCurrent && selectedYear.status === 'UPCOMING' ? selectedYear : null;
  const upcomingYearId = upcomingYear?.id || null;
  const upcomingSince = upcomingYear?.startDate || null;
  const noUpcomingText = upcomingYear ? `No teacher or student conversation found for ${upcomingYear.label}.` : null;

  const upcomingSinceRef = useRef(upcomingSince);
  upcomingSinceRef.current = upcomingSince;

  const [threads, setThreads] = useState([]);
  const [activeThread, setActiveThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesError, setMessagesError] = useState(null);
  const [messagesPage, setMessagesPage] = useState(1);
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [classes, setClasses] = useState([]);
  const [classFilterId, setClassFilterId] = useState('');
  const [sectionFilterId, setSectionFilterId] = useState('');
  const [previewFile, setPreviewFile] = useState(null); // { url, type }

  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const scrollRestoreRef = useRef(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0); // ignores responses of outdated filter / search requests
  const messagesRequestSeqRef = useRef(0);
  const activeThreadIdRef = useRef(null);
  const shouldAutoScrollRef = useRef(true);

  // Open view of one student + one class incharge (a student row can hold several incharges).
  const buildActiveThread = (row, teacher) => ({
    ...row,
    id: teacher.roomId || `pending:${row.studentId}:${teacher.teacherId}`,
    hasThread: teacher.hasThread,
    teacherId: teacher.teacherId,
    teacherName: teacher.teacherName
  });

  const selectThread = (row) => {
    if (Array.isArray(row.teachers) && row.teachers.length > 0) {
      const latest = [...row.teachers].sort(
        (a, b) => (b.lastMessageTime ? new Date(b.lastMessageTime).getTime() : 0) - (a.lastMessageTime ? new Date(a.lastMessageTime).getTime() : 0)
      )[0];
      setActiveThread(buildActiveThread(row, latest));
    } else {
      setActiveThread(row);
    }
  };

  const isThreadActive = (row) => {
    if (!activeThread) return false;
    return Array.isArray(row.teachers) ? activeThread.studentId === row.studentId : activeThread.id === row.id;
  };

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

  // Fetch all chat threads for administrative monitoring
  const fetchThreads = useCallback(async (search = '') => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const queryParams = { limit: 100 };
      if (upcomingYearId) queryParams.academicYearId = upcomingYearId;
      if (search && search.trim()) {
        queryParams.search = search.trim();
      }
      if (classFilterId) queryParams.classId = classFilterId;
      if (classFilterId && sectionFilterId) queryParams.sectionId = sectionFilterId;
      const res = await chatsApi.listAdminChatThreads(queryParams);
      if (!mountedRef.current || seq !== requestSeqRef.current) return;

      const data = Array.isArray(res?.data) ? res.data : [];
      setThreads(data);
    } catch (err) {
      if (mountedRef.current && seq === requestSeqRef.current) {
        console.error("Error fetching monitor chat threads:", err);
        toast.error(err?.message || "Failed to load chat threads");
        setThreads([]);
      }
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [classFilterId, sectionFilterId, upcomingYearId]);

  // Moving into or out of an upcoming year starts from a clean view.
  const previousUpcomingRef = useRef(upcomingYearId);
  useEffect(() => {
    if (previousUpcomingRef.current === upcomingYearId) return;
    previousUpcomingRef.current = upcomingYearId;
    setThreads([]);
    setActiveThread(null);
    setClassFilterId('');
    setSectionFilterId('');
    setLoading(true);
  }, [upcomingYearId]);

  // Load real classes (with sections) for the class / section filter
  useEffect(() => {
    let cancelled = false;
    listClasses({ limit: 100 })
      .then(res => {
        if (cancelled) return;
        const raw = Array.isArray(res?.data) ? res.data : (res?.data?.classes || res?.data?.data || []);
        setClasses(sortClassesAscending(raw));
      })
      .catch(err => {
        if (!cancelled) console.error('Error loading classes for chat filter:', err);
      });
    return () => { cancelled = true; };
  }, [schoolId, upcomingYearId]);

  const selectedClass = classes.find(c => c.id === classFilterId) || null;
  const sectionOptions = Array.isArray(selectedClass?.sections) ? selectedClass.sections : [];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Changing the class / section shows a clean loading state instead of the previous list.
  useEffect(() => {
    setThreads([]);
    setLoading(true);
  }, [classFilterId, sectionFilterId]);

  // One request per change: instant for filters, debounced only while typing a search.
  useEffect(() => {
    const timer = setTimeout(() => {
      fetchThreads(searchQuery);
    }, searchQuery ? 300 : 0);

    return () => clearTimeout(timer);
  }, [schoolId, searchQuery, fetchThreads]);

  // Load messages when a thread is selected for monitoring
  const loadThreadMessages = useCallback(async (roomId) => {
    const seq = ++messagesRequestSeqRef.current;
    if (!roomId || String(roomId).startsWith('pending:')) {
      // Student has no chat with the class incharge yet: nothing to load.
      setMessages([]);
      setMessagesError(null);
      setMessagesPage(1);
      setHasOlderMessages(false);
      setLoadingMessages(false);
      return;
    }

    setLoadingMessages(true);
    setMessagesError(null);
    shouldAutoScrollRef.current = true;
    try {
      const res = limitToYear(await chatsApi.listChatMessages(roomId, {
        page: 1,
        limit: ADMIN_MESSAGES_PAGE_LIMIT
      }), upcomingSinceRef.current);
      if (!mountedRef.current || seq !== messagesRequestSeqRef.current) return;
      setMessages(Array.isArray(res?.data) ? res.data : []);
      setMessagesError(null);
      setMessagesPage(1);
      setHasOlderMessages(Boolean(res?.pagination?.hasNextPage));
    } catch (err) {
      if (mountedRef.current && seq === messagesRequestSeqRef.current) {
        console.error("Error fetching thread messages:", err);
        const errMsg = err?.message || "Failed to load messages";
        setMessagesError(errMsg);
        toast.error(errMsg);
      }
    } finally {
      if (mountedRef.current && seq === messagesRequestSeqRef.current) {
        setLoadingMessages(false);
      }
    }
  }, []);

  const handleLoadOlderMessages = async () => {
    const roomId = activeThread?.id;
    if (!roomId || String(roomId).startsWith('pending:') || loadingOlderMessages || !hasOlderMessages) {
      return;
    }

    const nextPage = messagesPage + 1;
    const container = messagesContainerRef.current;
    const prevScrollHeight = container ? container.scrollHeight : 0;
    const prevScrollTop = container ? container.scrollTop : 0;

    setLoadingOlderMessages(true);
    shouldAutoScrollRef.current = false;
    try {
      const res = limitToYear(await chatsApi.listChatMessages(roomId, {
        page: nextPage,
        limit: ADMIN_MESSAGES_PAGE_LIMIT
      }), upcomingSince);
      if (!mountedRef.current || activeThreadIdRef.current !== roomId) return;
      const olderBatch = Array.isArray(res?.data) ? res.data : [];
      if (container && olderBatch.length > 0) {
        scrollRestoreRef.current = { prevScrollHeight, prevScrollTop };
      }
      setMessages(prev => prependOlderMessages(prev, olderBatch));
      setMessagesPage(nextPage);
      setHasOlderMessages(Boolean(res?.pagination?.hasNextPage));
    } catch (err) {
      if (mountedRef.current && activeThreadIdRef.current === roomId) {
        console.error("Error loading older thread messages:", err);
        toast.error(err?.message || "Failed to load older messages");
      }
    } finally {
      if (mountedRef.current) {
        setLoadingOlderMessages(false);
      }
    }
  };

  useEffect(() => {
    activeThreadIdRef.current = activeThread?.id || null;
    setMessages([]);
    setMessagesError(null);
    setMessagesPage(1);
    setHasOlderMessages(false);
    if (activeThread?.id) {
      loadThreadMessages(activeThread.id);
    }
  }, [activeThread?.id, loadThreadMessages]);

  // Keep the open view in sync (e.g. a placeholder student starts chatting -> real thread).
  useEffect(() => {
    if (!activeThread || !Array.isArray(activeThread.teachers)) return;
    const fresh = threads.find(t => Array.isArray(t.teachers) && t.studentId === activeThread.studentId);
    const teacher = fresh?.teachers.find(t => t.teacherId === activeThread.teacherId);
    if (!fresh || !teacher) return;
    const roomId = teacher.roomId || `pending:${fresh.studentId}:${teacher.teacherId}`;
    if (roomId !== activeThread.id || teacher.hasThread !== activeThread.hasThread) {
      setActiveThread(buildActiveThread(fresh, teacher));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, activeThread]);

  // Auto-refresh via live data broadcast
  useLiveDataRefresh(useCallback(() => {
    fetchThreads(searchQuery);
    const roomId = activeThread?.id;
    if (roomId && !String(roomId).startsWith('pending:') && activeThread.hasThread !== false) {
      chatsApi.listChatMessages(roomId, { page: 1, limit: ADMIN_MESSAGES_PAGE_LIMIT })
        .then(raw => {
          const res = limitToYear(raw, upcomingSince);
          if (!mountedRef.current || activeThreadIdRef.current !== roomId) return;
          const newMsgs = Array.isArray(res?.data) ? res.data : [];
          shouldAutoScrollRef.current = true;
          setMessages(prev => mergeLatestMessages(prev, newMsgs));
          setMessagesError(null);
          if (res?.pagination && typeof res.pagination.hasNextPage === 'boolean') {
            setHasOlderMessages(prevHas => prevHas || res.pagination.hasNextPage);
          }
        })
        .catch(() => { });
    }
  }, [fetchThreads, searchQuery, activeThread?.id, activeThread?.hasThread, upcomingSince]), [fetchThreads, searchQuery, activeThread?.id, activeThread?.hasThread, upcomingSince], ['chats', 'all']);

  // Periodic message polling for active thread
  useEffect(() => {
    const roomId = activeThread?.id;
    if (!roomId || String(roomId).startsWith('pending:') || activeThread.hasThread === false) return;

    let isCancelled = false;
    const pollThreadMessages = async () => {
      if (document.visibilityState !== 'visible' || !mountedRef.current) return;
      try {
        const res = limitToYear(await chatsApi.listChatMessages(roomId, { page: 1, limit: ADMIN_MESSAGES_PAGE_LIMIT }), upcomingSince);
        if (isCancelled || !mountedRef.current || activeThreadIdRef.current !== roomId) return;
        const newMsgs = Array.isArray(res?.data) ? res.data : [];
        setMessages(prev => {
          const next = mergeLatestMessages(prev, newMsgs);
          if (next !== prev) {
            shouldAutoScrollRef.current = true;
          }
          return next;
        });
        setMessagesError(null);
        if (res?.pagination && typeof res.pagination.hasNextPage === 'boolean') {
          setHasOlderMessages(prevHas => prevHas || res.pagination.hasNextPage);
        }
      } catch (_err) {
        // Keep previously loaded messages visible during transient polling errors.
      }
    };

    const interval = setInterval(pollThreadMessages, 3000);
    return () => {
      isCancelled = true;
      clearInterval(interval);
    };
  }, [activeThread?.id, activeThread?.hasThread, upcomingSince]);

  // Periodic polling for threads list
  useEffect(() => {
    if (!schoolId) return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && mountedRef.current) {
        fetchThreads(searchQuery);
      }
    }, 8000);
    return () => clearInterval(interval);
  }, [schoolId, searchQuery, fetchThreads]);

  // Preserve scroll position when prepending older messages; auto-scroll on open/new messages.
  useLayoutEffect(() => {
    if (scrollRestoreRef.current && messagesContainerRef.current) {
      const { prevScrollHeight, prevScrollTop } = scrollRestoreRef.current;
      const container = messagesContainerRef.current;
      container.scrollTop = prevScrollTop + (container.scrollHeight - prevScrollHeight);
      scrollRestoreRef.current = null;
      return;
    }
    if (shouldAutoScrollRef.current && messages.length > 0) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const renderMessageContent = (msg, isTeacher) => {
    if (isDeletedMessage(msg)) {
      return (
        <div className="flex flex-col gap-1.5">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 text-xs font-semibold rounded-md self-start">
            <Ban size={12} /> Message deleted by sender
          </div>
          {msg.deletedAt && (
            <span className="text-[11px] opacity-80 italic">
              Deleted {new Date(msg.deletedAt).toLocaleString()}
            </span>
          )}
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-2">
        {msg.mediaUrl && (
          <div className="mb-1 opacity-80">
            {msg.mediaType === 'image' && (
              <button
                onClick={() => setPreviewFile({ url: msg.mediaUrl, type: 'image' })}
                className="focus:outline-none hover:opacity-90 transition-opacity text-left block"
              >
                <img src={msg.mediaUrl} alt="Attachment" className="max-w-full h-auto max-h-48 rounded-lg object-contain bg-black/5 cursor-zoom-in" />
              </button>
            )}
            {msg.mediaType === 'audio' && (
              <CustomAudioPlayer src={msg.mediaUrl} isMe={isTeacher} />
            )}
            {msg.mediaType === 'document' && (
              <button
                onClick={() => setPreviewFile({ url: msg.mediaUrl, type: 'document' })}
                className="flex items-center gap-2 p-3 bg-black/5 rounded-lg hover:bg-black/10 transition-colors focus:outline-none text-left w-full text-inherit"
              >
                <FileIcon size={20} className="shrink-0" />
                <span className="text-sm font-semibold underline truncate">View Document</span>
              </button>
            )}
          </div>
        )}
        {msg.text && <p className={`text-sm whitespace-pre-wrap ${msg.isDeletedForEveryone ? 'text-slate-500 dark:text-slate-400 italic' : ''}`}>{msg.text}</p>}
      </div>
    );
  };

  if (loading && threads.length === 0 && !classFilterId) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto h-[calc(100vh-2rem)] flex flex-col">
      <div className="mb-6 shrink-0 flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
            <ShieldAlert className="text-red-500" />
            Chat Monitor
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Audit and monitor all communications between parents and staff.</p>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-6 flex-1 min-h-0">

        {/* Sidebar - Threads List */}
        <div className="w-full lg:w-96 flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl overflow-hidden shadow-sm shrink-0">
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 space-y-3">
            <div className="flex gap-2">
              <select
                value={classFilterId}
                onChange={(e) => { setClassFilterId(e.target.value); setSectionFilterId(''); setActiveThread(null); }}
                aria-label="Filter chats by class"
                data-testid="chat-class-filter"
                className="flex-1 min-w-0 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-primary-500 focus:outline-none"
              >
                <option value="">All Classes</option>
                {classes.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              {classFilterId && sectionOptions.length > 0 && (
                <select
                  value={sectionFilterId}
                  onChange={(e) => { setSectionFilterId(e.target.value); setActiveThread(null); }}
                  aria-label="Filter chats by section"
                  data-testid="chat-section-filter"
                  className="flex-1 min-w-0 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-primary-500 focus:outline-none"
                >
                  <option value="">All Sections</option>
                  {sectionOptions.map(sec => (
                    <option key={sec.id} value={sec.id}>Section {typeof sec === 'object' ? sec.name : sec}</option>
                  ))}
                </select>
              )}
            </div>
            {classFilterId && (
              <div className="flex items-center justify-between text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                <span>
                  {selectedClass?.name}
                  {sectionFilterId ? ` - Section ${sectionOptions.find(sec => sec.id === sectionFilterId)?.name || ''}` : ''}
                  {' '}({threads.length} {threads.length === 1 ? 'student' : 'students'})
                </span>
                <button
                  type="button"
                  onClick={() => { setClassFilterId(''); setSectionFilterId(''); setActiveThread(null); }}
                  className="text-slate-500 hover:text-slate-800 underline"
                >
                  Clear
                </button>
              </div>
            )}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300" size={18} />
              <input
                type="text"
                placeholder="Search threads..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500 transition-all"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1 custom-scrollbar">
            {loading && threads.length === 0 ? (
              <div className="flex justify-center items-center p-10">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-600 border-t-transparent"></div>
              </div>
            ) : threads.length === 0 ? (
              <div className="p-6 text-center text-slate-500 dark:text-slate-400 text-sm">
                {noUpcomingText || (classFilterId ? 'No students or class incharge found for the selected class/section.' : 'No chat threads found.')}
              </div>
            ) : (
              threads.map(thread => (
                <button
                  key={Array.isArray(thread.teachers) ? `s:${thread.studentId}` : thread.id}
                  onClick={() => selectThread(thread)}
                  className={`w-full text-left p-3 rounded-2xl flex items-start gap-3 transition-colors ${isThreadActive(thread)
                    ? 'bg-red-50 dark:bg-slate-800 border border-red-200 dark:border-slate-700'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800 border border-transparent'
                    }`}
                >
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm shrink-0 ${isThreadActive(thread) ? 'bg-red-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                    }`}>
                    {(thread.teacherName || 'T').substring(0, 2).toUpperCase()}
                  </div>
                  <div className="overflow-hidden flex-1">
                    <div className="font-bold text-slate-900 dark:text-white truncate text-sm">
                      Student: {thread.studentName || 'Student'} {thread.className ? `(${thread.className}${thread.sectionName ? ` - ${thread.sectionName}` : ''})` : ''}
                    </div>
                    <div className="text-xs text-slate-700 dark:text-slate-200 truncate font-medium">
                      Parent: {thread.parentName || 'Parent'}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {Array.isArray(thread.teachers) && thread.teachers.length > 1 ? 'Class Incharges' : 'Staff'}: {thread.teacherName || 'Teacher'}
                    </div>
                    <div className="text-xs text-slate-400 dark:text-slate-300 truncate mt-1">
                      {thread.lastMessage || (thread.hasThread === false ? 'No chat started yet' : 'No recent messages')}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Main Chat Viewer Area */}
        <div className="flex-1 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col min-h-0 overflow-hidden relative">
          {activeThread ? (
            <>
              {/* Chat Header */}
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-red-50 dark:bg-slate-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 rounded-full bg-red-100 text-red-700 flex items-center justify-center font-bold text-lg">
                    <ShieldAlert size={20} />
                  </div>
                  <div>
                    <h2 className="font-bold text-slate-900 dark:text-white text-lg">
                      Monitoring: {activeThread.studentName} & {activeThread.teacherName}
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-300 font-medium">
                      Parent: {activeThread.parentName || 'Parent'}
                    </p>
                  </div>
                </div>
                {Array.isArray(activeThread.teachers) && activeThread.teachers.length > 1 && (
                  <div className="flex flex-wrap gap-1.5 mx-4" role="tablist" aria-label="Class incharge conversations">
                    {activeThread.teachers.map(t => (
                      <button
                        key={t.teacherId}
                        type="button"
                        role="tab"
                        aria-selected={t.teacherId === activeThread.teacherId}
                        onClick={() => setActiveThread(buildActiveThread(activeThread, t))}
                        className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${t.teacherId === activeThread.teacherId
                          ? 'bg-red-600 text-white border-red-600'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'}`}
                      >
                        {t.teacherName}{t.hasThread ? '' : ' (no chat)'}
                      </button>
                    ))}
                  </div>
                )}
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {activeThread.className ? `Class: ${activeThread.className}${activeThread.sectionName ? ` - ${activeThread.sectionName}` : ''}` : ''}
                </div>
              </div>

              {/* Read-Only Audit Mode Banner */}
              <div
                role="status"
                data-testid="readonly-audit-banner"
                className="px-4 py-2 border-b border-amber-200 dark:border-amber-900/50 bg-amber-50/90 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 text-xs font-semibold flex items-center gap-2 shrink-0"
              >
                <ShieldAlert size={14} className="shrink-0" />
                <span>Read-Only Audit Mode — Administrators can inspect complete conversation history, edits, and deletions, and cannot send, edit, or delete messages.</span>
              </div>

              {/* Messages Area */}
              <div ref={messagesContainerRef} className="flex-1 p-4 md:p-6 overflow-y-auto custom-scrollbar bg-slate-50/30 flex flex-col gap-4">
                {(() => {
                  const viewState = getMessagesViewState({ loadingMessages, messagesError, messages });
                  if (viewState === 'loading') {
                    return (
                      <div className="flex justify-center items-center h-full">
                        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-600 border-t-transparent"></div>
                      </div>
                    );
                  }
                  if (viewState === 'error') {
                    return (
                      <div className="flex-1 flex flex-col items-center justify-center text-center px-6" role="alert" data-testid="messages-error-state">
                        <ShieldAlert size={44} className="mb-3 text-red-400" />
                        <p className="text-base font-bold text-slate-800 dark:text-white">Could not load messages</p>
                        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-md">{messagesError}</p>
                        <button
                          type="button"
                          onClick={() => loadThreadMessages(activeThread.id)}
                          className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold transition-colors"
                        >
                          <RefreshCw size={15} /> Retry
                        </button>
                      </div>
                    );
                  }
                  if (viewState === 'empty') {
                    return (
                      <div className="flex-1 flex flex-col items-center justify-center text-slate-400 dark:text-slate-300 text-center" data-testid="messages-empty-state">
                        <MessageSquare size={48} className="mb-4 text-slate-200" />
                        <p>{noUpcomingText || 'No messages in this thread yet.'}</p>
                      </div>
                    );
                  }
                  return (
                    <>
                      {hasOlderMessages && (
                        <div className="flex justify-center">
                          <button
                            type="button"
                            onClick={handleLoadOlderMessages}
                            disabled={loadingOlderMessages}
                            className="px-4 py-1.5 rounded-full text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors"
                          >
                            {loadingOlderMessages ? 'Loading older messages...' : 'Load older messages'}
                          </button>
                        </div>
                      )}
                      {messages.map((msg, idx) => {
                        const isTeacher = msg.senderRole === 'teacher';
                        const deleted = isDeletedMessage(msg);
                        const senderDisplayName = isTeacher
                          ? (activeThread.teacherName || 'Teacher')
                          : (activeThread.parentName || 'Parent');
                        const dateKey = getMessageDateKey(msg.createdAt);
                        const prevDateKey = idx > 0 ? getMessageDateKey(messages[idx - 1].createdAt) : '';
                        const showDateSeparator = Boolean(dateKey && dateKey !== prevDateKey);

                        return (
                          <React.Fragment key={msg.id}>
                            {showDateSeparator && (
                              <div className="flex justify-center my-1" data-testid="date-separator">
                                <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                  {formatMessageDateLabel(msg.createdAt)}
                                </span>
                              </div>
                            )}
                            <div className={`flex ${isTeacher ? 'justify-end' : 'justify-start'} w-full`}>
                              <div className={`max-w-[85%] md:max-w-[75%] flex flex-col ${isTeacher ? 'items-end' : 'items-start'}`}>
                                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1 px-1 tracking-wide">
                                  {senderDisplayName} ({formatSenderRoleLabel(msg.senderRole)})
                                </span>
                                <div className={`rounded-2xl p-4 w-full ${isTeacher
                                  ? 'bg-slate-800 text-white rounded-tr-none'
                                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 rounded-tl-none shadow-sm'
                                  }`}>
                                  {renderMessageContent(msg, isTeacher)}
                                  <span className={`text-xs mt-2 block ${isTeacher ? 'text-slate-400 dark:text-slate-300' : 'text-slate-400 dark:text-slate-300'}`}>
                                    {!deleted && msg.editedAt && (
                                      <span className="italic mr-1.5" data-testid="edited-label">edited ·</span>
                                    )}
                                    {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </React.Fragment>
                        );
                      })}
                    </>
                  );
                })()}
                <div ref={messagesEndRef} />
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-slate-400 dark:text-slate-300 text-center p-8 bg-slate-50/50 dark:bg-slate-800/50">
              <div>
                <ShieldAlert size={48} className="mx-auto mb-4 text-slate-300" />
                <p className="text-lg font-medium text-slate-600 dark:text-slate-300">Select a thread to monitor</p>
                <p className="text-sm mt-1">Audit logs are read-only and confidential.</p>
              </div>
            </div>
          )}
        </div>
      </div>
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
    </div>
  );
}
