import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { chatsApi } from '../../api/chats';
import { listClasses } from '../../api/classes';
import { sortClassesAscending } from '../../utils/classSorting';
import { LuMessageSquare as MessageSquare, LuFile as FileIcon, LuSearch as Search, LuShieldAlert as ShieldAlert, LuDownload as DownloadIcon, LuX as XIcon, LuBan as Ban } from 'react-icons/lu';
import CustomAudioPlayer from '../../components/CustomAudioPlayer';
import toast from 'react-hot-toast';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';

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
      a.isDeletedForEveryone !== b.isDeletedForEveryone
    ) {
      return false;
    }
  }
  return true;
}

export default function ChatMonitor() {
  const { userProfile } = useAuth();
  const schoolId = userProfile?.schoolId;

  const [threads, setThreads] = useState([]);
  const [activeThread, setActiveThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [classes, setClasses] = useState([]);
  const [classFilterId, setClassFilterId] = useState('');
  const [sectionFilterId, setSectionFilterId] = useState('');
  const [previewFile, setPreviewFile] = useState(null); // { url, type }

  const messagesEndRef = useRef(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0); // ignores responses of outdated filter / search requests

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
  }, [classFilterId, sectionFilterId]);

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
  }, [schoolId]);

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
    if (!roomId || String(roomId).startsWith('pending:')) {
      // Student has no chat with the class incharge yet: nothing to load.
      setMessages([]);
      return;
    }

    setLoadingMessages(true);
    try {
      const res = await chatsApi.listChatMessages(roomId);
      if (!mountedRef.current) return;
      setMessages(Array.isArray(res?.data) ? res.data : []);
    } catch (err) {
      if (mountedRef.current) {
        console.error("Error fetching thread messages:", err);
        toast.error(err?.message || "Failed to load messages");
        setMessages([]);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingMessages(false);
      }
    }
  }, []);

  useEffect(() => {
    if (activeThread?.id) {
      loadThreadMessages(activeThread.id);
    } else {
      setMessages([]);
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
    if (activeThread?.id && activeThread.hasThread !== false) {
      chatsApi.listChatMessages(activeThread.id)
        .then(res => {
          if (!mountedRef.current) return;
          const newMsgs = Array.isArray(res?.data) ? res.data : [];
          setMessages(prev => areMessagesEqual(prev, newMsgs) ? prev : newMsgs);
        })
        .catch(() => { });
    }
  }, [fetchThreads, searchQuery, activeThread?.id]), [fetchThreads, searchQuery, activeThread?.id], ['chats', 'all']);

  // Periodic message polling for active thread
  useEffect(() => {
    if (!activeThread?.id || activeThread.hasThread === false) return;

    let isCancelled = false;
    const pollThreadMessages = async () => {
      if (document.visibilityState !== 'visible' || !mountedRef.current) return;
      try {
        const res = await chatsApi.listChatMessages(activeThread.id);
        if (isCancelled || !mountedRef.current) return;
        const newMsgs = Array.isArray(res?.data) ? res.data : [];
        setMessages(prev => areMessagesEqual(prev, newMsgs) ? prev : newMsgs);
      } catch (err) { }
    };

    const interval = setInterval(pollThreadMessages, 3000);
    return () => {
      isCancelled = true;
      clearInterval(interval);
    };
  }, [activeThread?.id, activeThread?.hasThread]);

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

  // Auto-scroll to bottom of messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const renderMessageContent = (msg, isTeacher) => {
    return (
      <div className="flex flex-col gap-2">
        {msg.isDeletedForEveryone && (
          <div className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-100 text-red-700 text-[10px] font-bold rounded-md self-start">
            <Ban size={12} /> Deleted by Sender
          </div>
        )}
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
                {classFilterId ? 'No students or class incharge found for the selected class/section.' : 'No chat threads found.'}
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
                    <p className="text-xs text-red-600 font-semibold uppercase tracking-wider">
                      Read-Only Audit Mode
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

              {/* Messages Area */}
              <div className="flex-1 p-4 md:p-6 overflow-y-auto custom-scrollbar bg-slate-50/30 flex flex-col gap-4">
                {loadingMessages ? (
                  <div className="flex justify-center items-center h-full">
                    <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-600 border-t-transparent"></div>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-slate-400 dark:text-slate-300 text-center">
                    <MessageSquare size={48} className="mb-4 text-slate-200" />
                    <p>No messages in this thread yet.</p>
                  </div>
                ) : (
                  messages.map(msg => {
                    const isTeacher = msg.senderRole === 'teacher';
                    const senderDisplayName = isTeacher
                      ? (activeThread.teacherName || 'Teacher')
                      : (activeThread.parentName || 'Parent');

                    return (
                      <div key={msg.id} className={`flex ${isTeacher ? 'justify-end' : 'justify-start'} w-full`}>
                        <div className={`max-w-[85%] md:max-w-[75%] flex flex-col ${isTeacher ? 'items-end' : 'items-start'}`}>
                          <span className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1 px-1 tracking-wide">
                            {senderDisplayName} ({msg.senderRole || 'user'})
                          </span>
                          <div className={`rounded-2xl p-4 w-full ${isTeacher
                            ? 'bg-slate-800 text-white rounded-tr-none'
                            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 rounded-tl-none shadow-sm'
                            }`}>
                            {renderMessageContent(msg, isTeacher)}
                            <span className={`text-xs mt-2 block ${isTeacher ? 'text-slate-400 dark:text-slate-300' : 'text-slate-400 dark:text-slate-300'}`}>
                              {new Date(msg.createdAt).toLocaleString()}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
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
