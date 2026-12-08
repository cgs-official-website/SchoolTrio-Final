import React, { useState, useEffect, useCallback } from 'react';
import { NoticeCategoryBadges, NoticeAttachments, NoticeClassSectionBadge } from '../../components/NoticeMeta';
import { useAuth } from '../../context/AuthContext';
import { noticesApi } from '../../api/notices';
import { listClasses, listMyClasses } from '../../api/classes';
import { listStudents } from '../../api/students';
import {
  LuBell as Bell,
  LuMegaphone as Megaphone,
  LuPlus as Plus,
  LuX as X,
  LuTrash2 as Trash2,
  LuUsers as Users,
  LuTriangleAlert as AlertTriangle,
  LuSend as Send,
  LuPencil as Edit,
  LuEye as Eye
} from 'react-icons/lu';
import toast from 'react-hot-toast';
import ConfirmModal from '../../components/ConfirmModal';
import { notifyDataChanged } from '../../utils/liveData.js';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import usePermissions from '../../hooks/usePermissions';
import { flattenClassesWithSections } from '../../utils/classSorting';

function formatUnitDisplay(unit) {
  if (!unit) return '';
  const className = (unit.className || unit.name || '').toString().trim();
  const secName = (unit.sectionName || unit.section || '').toString().replace(/^(section|sec)\s+/i, '').trim();
  if (className && secName) {
    return `${className} - ${secName}`;
  }
  return unit.label || className;
}

export default function TeacherNoticeboard() {
  const { userProfile, currentUser } = useAuth();
  const {
    canCreate,
    canEdit,
    canDelete,
    isSuperAdmin,
    isSchoolAdmin,
    isUnrestricted,
    systemRole
  } = usePermissions();
  const hasCreatePermission = canCreate('noticeboard');
  const hasEditPermission = canEdit('noticeboard');
  const hasDeletePermission = canDelete('noticeboard');
  const normalizedRole = String(systemRole || userProfile?.systemRole || userProfile?.role || '').toUpperCase();
  const isAdminActor = Boolean(
    isSuperAdmin ||
    isSchoolAdmin ||
    isUnrestricted ||
    ['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'ADMIN'].includes(normalizedRole) ||
    userProfile?.loginPanel === 'admin'
  );
  const schoolId = userProfile?.schoolId;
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
          if (prev === 'all' && units.length > 1) return 'all';
          if (prev && units.some((u) => u.key === prev)) return prev;
          if (units.length > 1) return 'all';
          return units[0]?.key || '';
        });
      })
      .catch((err) => {
        console.error('Error fetching assigned classes for notices:', err);
        if (!isCancelled) setAssignedUnits([]);
      })
      .finally(() => {
        if (!isCancelled) setLoadingAssignedUnits(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [schoolId]);

  const activeUnit = selectedUnitKey === 'all'
    ? null
    : (assignedUnits.find((u) => u.key === selectedUnitKey) || assignedUnits.find((u) => u.isClassTeacher) || assignedUnits[0] || null);
  const classTeacherUnits = assignedUnits.filter((u) => u.isClassTeacher === true);
  const modalClassUnits = isAdminActor && classTeacherUnits.length === 0 ? assignedUnits : classTeacherUnits;
  const canManageClassNotice = isAdminActor || (
    selectedUnitKey === 'all'
      ? classTeacherUnits.length > 0
      : Boolean(activeUnit?.isClassTeacher)
  );
  const classId = loadingAssignedUnits || selectedUnitKey === 'all' ? null : (activeUnit?.classId || null);
  const sectionId = loadingAssignedUnits || selectedUnitKey === 'all' ? null : (activeUnit?.sectionId || null);

  const [activeTab, setActiveTab] = useState('global');
  const [globalNotices, setGlobalNotices] = useState([]);
  const [classNotices, setClassNotices] = useState([]);
  const [classesMap, setClassesMap] = useState({});
  const [sectionsMap, setSectionsMap] = useState({});
  const [loading, setLoading] = useState(true);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [noticeUnitKey, setNoticeUnitKey] = useState('');
  const [modalClassError, setModalClassError] = useState('');
  const [modalStudents, setModalStudents] = useState([]);
  const [showViewersModal, setShowViewersModal] = useState(false);
  const [selectedViewers, setSelectedViewers] = useState([]);
  const [creating, setCreating] = useState(false);
  const [editingNotice, setEditingNotice] = useState(null);

  const [confirmModalState, setConfirmModalState] = useState({ isOpen: false, noticeId: null });

  const [newNotice, setNewNotice] = useState({
    title: '',
    message: '',
    audience: 'parents',
    priority: 'normal',
    targetStudentIds: []
  });

  const currentUserId = userProfile?.id || userProfile?.userId || currentUser?.uid;

  // Automatically mark unread notices as viewed via REST API
  const markUnreadAsViewed = useCallback((noticesList) => {
    if (!currentUserId || !noticesList || !Array.isArray(noticesList)) return;
    noticesList.forEach((notice) => {
      const alreadyViewed = notice.viewedBy?.some((v) => v.uid === currentUserId || v.userId === currentUserId);
      if (!alreadyViewed && notice.id) {
        noticesApi.markNoticeViewed(notice.id).catch(() => { });
      }
    });
  }, [currentUserId]);

  // Fetch notices from REST API
  const fetchNotices = useCallback(async () => {
    if (activeTab === 'class' && loadingAssignedUnits) {
      return;
    }
    if (activeTab === 'class' && !isAdminActor && assignedUnits.length === 0) {
      setClassNotices([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      if (activeTab === 'global') {
        const res = await noticesApi.listNotices({ type: 'global', limit: 100 });
        const notices = res.data || [];
        setGlobalNotices(notices);
        markUnreadAsViewed(notices);
      } else if (activeTab === 'class') {
        const queryParams = { type: 'class', limit: 100 };
        if (classId) {
          queryParams.classId = classId;
        }
        if (sectionId) {
          queryParams.sectionId = sectionId;
        }
        const res = await noticesApi.listNotices(queryParams);
        const notices = res.data || [];
        setClassNotices(notices);
        markUnreadAsViewed(notices);
      }
    } catch (err) {
      console.error('Failed to load notices from server:', err);
      toast.error('Failed to load notices from server.');
    } finally {
      setLoading(false);
    }
  }, [activeTab, loadingAssignedUnits, isAdminActor, assignedUnits.length, classId, sectionId, markUnreadAsViewed]);

  // Load classes from REST API for ID-to-name lookup
  useEffect(() => {
    let isMounted = true;
    async function loadClasses() {
      try {
        const res = await listClasses({ limit: 100 });
        if (isMounted && res.data) {
          const cmap = {};
          const smap = {};
          res.data.forEach((c) => {
            const rawName = (c.name || c.className || c.id).trim();
            const cName = /^\d+$/.test(rawName) ? `Class ${rawName}` : rawName;
            cmap[c.id] = cName;
            if (Array.isArray(c.sections)) {
              c.sections.forEach((s) => {
                if (s.id) {
                  const sName = (s.name || '').trim().replace(/^(section|sec)\s+/i, '');
                  smap[s.id] = sName;
                  cmap[`${c.id}:${s.id}`] = `${cName}-${sName}`;
                }
              });
            }
          });
          setClassesMap(cmap);
          setSectionsMap(smap);
        }
      } catch (err) {
        console.error('Failed to load classes for notices:', err);
      }
    }
    loadClasses();
    return () => {
      isMounted = false;
    };
  }, []);

  const selectedModalUnit = modalClassUnits.find((u) => u.key === noticeUnitKey) || null;
  const modalUnitClassId = selectedModalUnit?.classId || null;
  const modalUnitSectionId = selectedModalUnit?.sectionId || null;

  // Load students for the class/section selected inside the Create / Edit Class Notice modal
  useEffect(() => {
    let isMounted = true;
    async function loadModalStudents() {
      if (!showCreateModal || !modalUnitClassId) {
        setModalStudents([]);
        return;
      }
      try {
        const res = await listStudents({
          classId: modalUnitClassId,
          ...(modalUnitSectionId ? { sectionId: modalUnitSectionId } : {}),
          limit: 100
        });
        if (isMounted) {
          const list = Array.isArray(res?.data) ? res.data : [];
          const sorted = [...list].sort((a, b) => (a.firstName || '').localeCompare(b.firstName || ''));
          setModalStudents(sorted);
        }
      } catch (err) {
        console.error('Failed to load students for modal class/section:', err);
        if (isMounted) setModalStudents([]);
      }
    }
    loadModalStudents();
    return () => {
      isMounted = false;
    };
  }, [showCreateModal, modalUnitClassId, modalUnitSectionId]);

  // Refetch notices on tab or class changes
  useEffect(() => {
    fetchNotices();
  }, [fetchNotices]);

  // Canonical live-data synchronization for notices
  useLiveDataRefresh(fetchNotices, [fetchNotices], 'notices');

  const handleSaveNotice = async (e) => {
    e.preventDefault();
    if (editingNotice ? !hasEditPermission : !hasCreatePermission) {
      toast.error("You don't have permission to do this.");
      return;
    }
    if (!canManageClassNotice) {
      toast.error('Only class teachers can create or edit class notices.');
      return;
    }
    if (!selectedModalUnit || !selectedModalUnit.classId) {
      setModalClassError('Please select a class / section.');
      toast.error('Please select a class / section.');
      return;
    }
    setModalClassError('');

    setCreating(true);
    try {
      if (editingNotice) {
        const updatePayload = {
          title: newNotice.title,
          content: newNotice.message,
          type: 'class',
          classId: selectedModalUnit.classId,
          sectionId: selectedModalUnit.sectionId || null,
          audience: newNotice.audience,
          priority: newNotice.priority,
          targetStudentIds: newNotice.audience === 'specific_parents' ? newNotice.targetStudentIds : []
        };
        await noticesApi.updateNotice(editingNotice.id, updatePayload);
        notifyDataChanged('notices');
        toast.success('Notice updated successfully!');
      } else {
        const createPayload = {
          title: newNotice.title,
          content: newNotice.message,
          type: 'class',
          classId: selectedModalUnit.classId,
          sectionId: selectedModalUnit.sectionId || null,
          audience: newNotice.audience,
          priority: newNotice.priority,
          targetStudentIds: newNotice.audience === 'specific_parents' ? newNotice.targetStudentIds : []
        };
        await noticesApi.createNotice(createPayload);
        notifyDataChanged('notices');
        toast.success('Notice published successfully!');
      }

      setShowCreateModal(false);
      setEditingNotice(null);
      setNewNotice({ title: '', message: '', audience: 'parents', priority: 'normal', targetStudentIds: [] });
      await fetchNotices();
    } catch (error) {
      console.error('Error saving notice:', error);
      toast.error(error.message || `Failed to ${editingNotice ? 'update' : 'create'} notice.`);
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (notice) => {
    setEditingNotice(notice);
    setModalClassError('');
    const matched = modalClassUnits.find(
      (u) => u.classId === notice.classId && (u.sectionId || null) === (notice.sectionId || null)
    ) || (modalClassUnits.length === 1 ? modalClassUnits[0] : null);
    setNoticeUnitKey(matched?.key || '');
    setNewNotice({
      title: notice.title || '',
      message: notice.content || notice.message || '',
      audience: notice.audience === 'specific_parents' ? 'specific_parents' : 'parents',
      priority: notice.priority || 'normal',
      targetStudentIds: notice.targetStudentIds || []
    });
    setShowCreateModal(true);
  };

  const executeDeleteNotice = async () => {
    const noticeId = confirmModalState.noticeId;
    if (!noticeId || !hasDeletePermission) return;
    try {
      await noticesApi.deleteNotice(noticeId);
      notifyDataChanged('notices');
      toast.success('Notice deleted.');
      await fetchNotices();
    } catch (error) {
      console.error('Delete notice error:', error);
      toast.error(error.message || 'Failed to delete notice.');
    } finally {
      setConfirmModalState({ isOpen: false, noticeId: null });
    }
  };

  const openViewersModal = (viewers) => {
    setSelectedViewers(viewers || []);
    setShowViewersModal(true);
  };

  const displayedNotices = activeTab === 'global' ? globalNotices : classNotices;

  return (
    <div className="p-4 sm:p-8 max-w-5xl mx-auto pb-24 min-w-0 w-full">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4 w-full shrink-0">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3 truncate">
            <Megaphone className="text-primary-600 shrink-0" />
            Noticeboard
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">View official announcements and broadcast messages to your class.</p>
        </div>

        {activeTab === 'class' && hasCreatePermission && canManageClassNotice && (
          <button
            onClick={() => {
              setEditingNotice(null);
              setModalClassError('');
              setNewNotice({ title: '', message: '', audience: 'parents', priority: 'normal', targetStudentIds: [] });
              const defaultUnit = modalClassUnits.length === 1 ? modalClassUnits[0] : null;
              setNoticeUnitKey(defaultUnit?.key || '');
              setShowCreateModal(true);
            }}
            className="w-full sm:w-auto justify-center px-5 py-2.5 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 shadow-sm flex items-center gap-2 transition-colors"
          >
            <Plus size={20} /> Create Class Notice
          </button>
        )}
      </div>

      <div className="flex gap-4 mb-6 border-b border-slate-200 dark:border-slate-700 overflow-x-auto w-full custom-scrollbar shrink-0">
        <button
          onClick={() => setActiveTab('global')}
          className={`pb-3 px-4 font-bold whitespace-nowrap transition-colors ${activeTab === 'global' ? 'text-primary-600 border-b-2 border-primary-600' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
        >
          Global Notices
        </button>
        <button
          onClick={() => setActiveTab('class')}
          className={`pb-3 px-4 font-bold whitespace-nowrap transition-colors ${activeTab === 'class' ? 'text-primary-600 border-b-2 border-primary-600' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
        >
          Class Noticeboard
        </button>
      </div>

      {activeTab === 'class' && assignedUnits.length > 0 && (
        <div className="mb-6 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
          <label
            htmlFor="teacher-notice-class-select"
            className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 shrink-0"
          >
            Class / Section
          </label>
          <select
            id="teacher-notice-class-select"
            value={selectedUnitKey === 'all' ? 'all' : (activeUnit?.key || '')}
            onChange={(e) => setSelectedUnitKey(e.target.value)}
            className="w-full sm:w-72 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 focus:outline-none text-sm font-medium bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          >
            {assignedUnits.length > 1 && (
              <option value="all">All Classes / Sections</option>
            )}
            {assignedUnits.map((u) => (
              <option key={u.key} value={u.key}>
                {formatUnitDisplay(u)}{u.isClassTeacher ? ' (Class Teacher)' : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center items-center h-48">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
        </div>
      ) : (
        <div className="space-y-4">
          {displayedNotices.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 p-12 text-center text-slate-500 dark:text-slate-400">
              <Bell size={48} className="mx-auto mb-4 text-slate-300" />
              <p className="text-lg font-medium text-slate-900 dark:text-white">No active notices</p>
              <p>
                {activeTab === 'global'
                  ? "You're all caught up!"
                  : canManageClassNotice
                    ? 'Create your first notice for your class.'
                    : 'No notices for this class yet.'}
              </p>
            </div>
          ) : (
            displayedNotices.map((notice) => {
              const isHighPriority = notice.priority === 'high';
              const isAuthor = notice.authorId === currentUser?.uid || notice.authorId === userProfile?.id;
              const viewsCount = notice.viewedBy?.length || 0;

              return (
                <div
                  key={notice.id}
                  className={`bg-white dark:bg-slate-900 rounded-3xl border p-6 flex flex-col md:flex-row gap-6 shadow-sm transition-all hover:shadow-md
                    ${isHighPriority ? 'border-red-200 bg-red-50/10' : 'border-slate-200 dark:border-slate-700'}
                  `}
                >
                  <div className="flex-1 space-y-4">
                    <div>
                      <div className="flex items-center gap-3 mb-2 flex-wrap">
                        {isHighPriority && (
                          <span className="flex items-center gap-1.5 px-2.5 py-1 bg-red-100 text-red-700 rounded-lg text-xs font-bold uppercase tracking-wider">
                            <AlertTriangle size={14} /> High Priority
                          </span>
                        )}
                        <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold uppercase tracking-wider bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                          <Users size={14} /> To: {notice.audience === 'specific_parents' ? `Selected Parents (${notice.targetStudentIds?.length || 0})` : (notice.audience || 'all').replace('_', ' & ')}
                        </span>
                        <NoticeClassSectionBadge notice={notice} classesMap={classesMap} sectionsMap={sectionsMap} />
                        <NoticeCategoryBadges notice={notice} />
                        <span className="text-sm font-medium text-slate-400 dark:text-slate-300">
                          {notice.createdAt ? new Date(notice.createdAt).toLocaleString(undefined, {
                            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                          }) : ''}
                        </span>

                        {(isAuthor || activeTab === 'global') && (
                          <button
                            onClick={() => openViewersModal(notice.viewedBy)}
                            className="ml-auto flex items-center gap-1.5 px-3 py-1 bg-primary-50 text-primary-700 hover:bg-primary-100 dark:hover:bg-slate-700 rounded-lg text-xs font-bold cursor-pointer transition-colors border border-primary-200"
                          >
                            <Eye size={14} /> {viewsCount} {viewsCount === 1 ? 'View' : 'Views'}
                          </button>
                        )}
                      </div>
                      <h3 className="text-xl font-bold text-slate-900 dark:text-white mt-2">{notice.title}</h3>
                    </div>

                    <div className="text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-wrap font-medium">
                      {notice.content || notice.message}
                    </div>

                    <NoticeAttachments notice={notice} />

                    <div className="text-sm font-medium text-slate-400 dark:text-slate-300 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
                      <div className="w-6 h-6 rounded-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center border border-slate-200 dark:border-slate-700">
                        <Users size={12} className="text-slate-500 dark:text-slate-400" />
                      </div>
                      Posted by: {notice.authorName || 'Teacher'}
                    </div>
                  </div>

                  {isAuthor && activeTab === 'class' && (hasEditPermission || hasDeletePermission) && (
                    <div className="shrink-0 flex items-start md:items-center gap-2">
                      {hasEditPermission && (
                        <button
                          onClick={() => openEditModal(notice)}
                          className="p-3 text-slate-400 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl transition-colors tooltip-trigger"
                          title="Edit Notice"
                        >
                          <Edit size={20} />
                        </button>
                      )}
                      {hasDeletePermission && (
                        <button
                          onClick={() => setConfirmModalState({ isOpen: true, noticeId: notice.id })}
                          className="p-3 text-red-400 hover:bg-red-50 dark:hover:bg-slate-800 hover:text-red-600 rounded-xl transition-colors tooltip-trigger"
                          title="Delete Notice"
                        >
                          <Trash2 size={20} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Create / Edit Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4 sm:p-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Megaphone className="text-primary-600" /> {editingNotice ? 'Edit Class Notice' : 'Broadcast Class Notice'}
              </h2>
              <button onClick={() => setShowCreateModal(false)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveNotice} className="flex-1 overflow-y-auto custom-scrollbar flex flex-col">
              <div className="p-6 space-y-6 flex-1">
                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Notice Title</label>
                  <input
                    type="text"
                    required
                    value={newNotice.title}
                    onChange={(e) => setNewNotice({ ...newNotice, title: e.target.value })}
                    placeholder="e.g. Bring your textbooks tomorrow"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 font-medium"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Message</label>
                  <textarea
                    required
                    rows="4"
                    value={newNotice.message}
                    onChange={(e) => setNewNotice({ ...newNotice, message: e.target.value })}
                    placeholder="Type the full announcement here..."
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 font-medium resize-none"
                  ></textarea>
                </div>

                <div>
                  <label
                    htmlFor="modal-notice-class-select"
                    className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1"
                  >
                    Class / Section *
                  </label>
                  <select
                    id="modal-notice-class-select"
                    value={noticeUnitKey}
                    disabled={modalClassUnits.length === 1 && !isAdminActor}
                    onChange={(e) => {
                      setNoticeUnitKey(e.target.value);
                      setModalClassError('');
                      setNewNotice((prev) => ({ ...prev, targetStudentIds: [] }));
                    }}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-medium disabled:opacity-75"
                  >
                    {(modalClassUnits.length === 0 || modalClassUnits.length > 1 || (editingNotice && !noticeUnitKey)) && (
                      <option value="">-- Select Class / Section --</option>
                    )}
                    {modalClassUnits.map((u) => (
                      <option key={u.key} value={u.key}>
                        {formatUnitDisplay(u)}
                      </option>
                    ))}
                  </select>
                  {modalClassError && (
                    <p className="text-xs font-medium text-red-600 mt-1">{modalClassError}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Target Audience</label>
                    <select
                      value={newNotice.audience}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewNotice({ ...newNotice, audience: val, targetStudentIds: val === 'specific_parents' ? [] : newNotice.targetStudentIds });
                      }}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 font-medium"
                    >
                      <option value="parents">All Parents</option>
                      <option value="specific_parents">Specific Parents</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Priority</label>
                    <select
                      value={newNotice.priority}
                      onChange={(e) => setNewNotice({ ...newNotice, priority: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 font-medium"
                    >
                      <option value="normal">Normal</option>
                      <option value="high">High (Urgent)</option>
                    </select>
                  </div>
                </div>

                {newNotice.audience === 'specific_parents' && (
                  <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Select Students (Parents of these students will receive the notice)</label>
                    <div className="max-h-48 overflow-y-auto custom-scrollbar bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 p-2 space-y-1">
                      {modalStudents.map((student) => (
                        <label key={student.id} className="flex items-center gap-3 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer transition-colors">
                          <input
                            type="checkbox"
                            checked={newNotice.targetStudentIds.includes(student.id)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setNewNotice({ ...newNotice, targetStudentIds: [...newNotice.targetStudentIds, student.id] });
                              } else {
                                setNewNotice({ ...newNotice, targetStudentIds: newNotice.targetStudentIds.filter((id) => id !== student.id) });
                              }
                            }}
                            className="w-4 h-4 text-primary-600 border-slate-300 dark:border-slate-600 rounded focus:ring-primary-500"
                          />
                          <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{student.firstName} {student.lastName}</span>
                        </label>
                      ))}
                      {modalStudents.length === 0 && <p className="text-sm text-slate-500 dark:text-slate-400 p-2">No students found in this section.</p>}
                    </div>
                  </div>
                )}
              </div>

              <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3 shrink-0">
                <button type="button" onClick={() => setShowCreateModal(false)} className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors">
                  Cancel
                </button>
                <button type="submit" disabled={creating} className="px-6 py-2.5 bg-primary-600 text-white font-bold hover:bg-primary-700 rounded-xl shadow-sm flex items-center gap-2 transition-colors">
                  {creating ? 'Saving...' : <><Send size={18} /> {editingNotice ? 'Update' : 'Broadcast'}</>}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Viewers Modal */}
      {showViewersModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-[60] p-4 sm:p-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[80vh]">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Eye className="text-primary-600" /> Read Receipts ({selectedViewers.length})
              </h2>
              <button onClick={() => setShowViewersModal(false)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                <X size={20} />
              </button>
            </div>
            <div className="p-2 flex-1 overflow-y-auto custom-scrollbar">
              {selectedViewers.length === 0 ? (
                <div className="p-8 text-center text-slate-500 dark:text-slate-400">
                  <p>No one has viewed this notice yet.</p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {selectedViewers.map((viewer, index) => {
                    const displayName = viewer.studentName || (viewer.role?.toLowerCase() === 'parent' && viewer.name?.match(/\(([^)]+)\)$/)?.[1]?.trim()) || viewer.name || viewer.userName || 'Staff Member';
                    const className = (viewer.className || classesMap[viewer.classId] || '').trim();
                    const sectionName = (viewer.sectionName || (viewer.sectionId ? sectionsMap[viewer.sectionId] : '') || '').trim();
                    let classLabel = '';
                    if (className && sectionName) {
                      const cleanSec = sectionName.replace(/^(section|sec)\s+/i, '').trim();
                      const formattedClass = /^\d+$/.test(className) ? `Class ${className}` : className;
                      const secRegex = new RegExp(`[-–—\\s]+${cleanSec}$`, 'i');
                      classLabel = secRegex.test(formattedClass) ? formattedClass : `${formattedClass}-${cleanSec}`;
                    } else if (viewer.classId && viewer.sectionId && classesMap[`${viewer.classId}:${viewer.sectionId}`]) {
                      const rawLabel = classesMap[`${viewer.classId}:${viewer.sectionId}`].trim();
                      classLabel = /^\d+-/.test(rawLabel) ? `Class ${rawLabel}` : rawLabel;
                    } else if (className) {
                      classLabel = /^\d+$/.test(className) ? `Class ${className}` : className;
                    } else if (viewer.classId && classesMap[viewer.classId]) {
                      const cName = classesMap[viewer.classId].trim();
                      classLabel = /^\d+$/.test(cName) ? `Class ${cName}` : cName;
                    } else if (viewer.classId) {
                      classLabel = viewer.classId;
                    }

                    return (
                      <div key={index} className="p-3 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl transition-colors">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">{displayName}</div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 capitalize">{viewer.role || 'Member'} {classLabel ? `- ${classLabel.startsWith('Class') || classLabel.startsWith('Grade') ? classLabel : `Class: ${classLabel}`}` : ''}</div>
                        </div>
                        {viewer.viewedAt && (
                          <div className="text-xs text-slate-400 dark:text-slate-500 text-right">
                            <span>Viewed</span>
                            <div className="font-medium text-slate-600 dark:text-slate-300">
                              {new Date(viewer.viewedAt).toLocaleDateString()} {new Date(viewer.viewedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmModalState.isOpen}
        onClose={() => setConfirmModalState({ isOpen: false, noticeId: null })}
        onConfirm={executeDeleteNotice}
        title="Delete Notice"
        message="Are you sure you want to delete this notice? It will be removed immediately."
        confirmText="Delete"
        type="danger"
      />
    </div>
  );
}
