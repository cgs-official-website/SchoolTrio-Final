import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useAcademicYear } from '../../context/AcademicYearContext';
import { noticesApi } from '../../api/notices';
import { listClasses, listClassCategories } from '../../api/classes';
import { listStudents } from '../../api/students';
import { sortClassesAscending, sortSectionsAscending } from '../../utils/classSorting';
import CategoryMultiSelect from '../../components/CategoryMultiSelect';
import NoticeAttachmentPicker from '../../components/NoticeAttachmentPicker';
import { NoticeCategoryBadges, NoticeAttachments, NoticeClassSectionBadge } from '../../components/NoticeMeta';
import {
  LuBell as Bell,
  LuMegaphone as Megaphone,
  LuPlus as Plus,
  LuX as X,
  LuTrash2 as Trash2,
  LuUsers as Users,
  LuGraduationCap as GraduationCap,
  LuTriangleAlert as AlertTriangle,
  LuSend as Send,
  LuPencil as Edit,
  LuEye as Eye,
  LuCheck as Check
} from 'react-icons/lu';
import { whatsappService } from '../../services/whatsappService';
import toast from 'react-hot-toast';
import ConfirmModal from '../../components/ConfirmModal';
import usePermissions from '../../hooks/usePermissions';
import { notifyDataChanged } from '../../utils/liveData.js';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';

const fmtYmd = (v) => {
  const [y, m, d] = String(v || '').slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : String(v || '');
};

export default function Noticeboard() {
  const { userProfile, currentUser } = useAuth();
  const currentUserId = userProfile?.id || userProfile?.userId || currentUser?.uid;
  const schoolId = userProfile?.schoolId;
  const { selected: selectedYear } = useAcademicYear();
  const selectedYearId = selectedYear?.id;
  const { canCreate, canEdit, canDelete } = usePermissions();
  const hasCreatePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canCreate('noticeboard');
  const hasEditPermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canEdit('noticeboard');
  const hasDeletePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canDelete('noticeboard');

  const [activeTab, setActiveTab] = useState('global');
  const [globalNotices, setGlobalNotices] = useState([]);
  const [classNotices, setClassNotices] = useState([]);
  const [classesMap, setClassesMap] = useState({});
  const [sectionsMap, setSectionsMap] = useState({});
  const [classCatalog, setClassCatalog] = useState([]);
  const [classFilterKey, setClassFilterKey] = useState('all');
  const [loading, setLoading] = useState(true);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [modalNoticeType, setModalNoticeType] = useState('global');
  const [selectedTargetKeys, setSelectedTargetKeys] = useState([]);
  const [editTargetKey, setEditTargetKey] = useState('');
  const [targetClassError, setTargetClassError] = useState('');
  const [modalStudents, setModalStudents] = useState([]);
  const [showViewersModal, setShowViewersModal] = useState(false);
  const [selectedViewers, setSelectedViewers] = useState([]);
  const [creating, setCreating] = useState(false);
  const [editingNotice, setEditingNotice] = useState(null);

  const [confirmModalState, setConfirmModalState] = useState({ isOpen: false, noticeId: null });

  const [newNotice, setNewNotice] = useState({
    title: '',
    message: '',
    audience: 'all',
    priority: 'normal',
    categoryIds: [],
    targetStudentIds: [],
    attachments: []
  });
  const [categories, setCategories] = useState([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);

  const markUnreadAsViewed = useCallback((noticesList) => {
    if (!currentUserId || !noticesList || !Array.isArray(noticesList)) return;
    noticesList.forEach((notice) => {
      const alreadyViewed = notice.viewedBy?.some((v) => v.uid === currentUserId || v.userId === currentUserId);
      if (!alreadyViewed && notice.id) {
        noticesApi.markNoticeViewed(notice.id).catch(() => { });
      }
    });
  }, [currentUserId]);

  const classFilterOptions = React.useMemo(() => {
    const options = [];
    classCatalog.forEach((cls) => {
      options.push({
        key: `${cls.id}:all`,
        classId: cls.id,
        sectionId: null,
        label: cls.sections.length > 0 ? `${cls.displayName} (All Sections)` : cls.displayName,
        isWholeClass: true
      });
      cls.sections.forEach((sec) => {
        options.push({
          key: `${cls.id}:${sec.id}`,
          classId: cls.id,
          sectionId: sec.id,
          label: `${cls.displayName} - ${sec.cleanName}`,
          isWholeClass: false
        });
      });
    });
    return options;
  }, [classCatalog]);

  const resolveTargetFromKey = useCallback(
    (key) => classFilterOptions.find((o) => o.key === key) || null,
    [classFilterOptions]
  );

  const activeSingleClassTarget = React.useMemo(() => {
    if (modalNoticeType !== 'class') return null;
    if (editingNotice) return resolveTargetFromKey(editTargetKey);
    return selectedTargetKeys.length === 1 ? resolveTargetFromKey(selectedTargetKeys[0]) : null;
  }, [modalNoticeType, editingNotice, editTargetKey, selectedTargetKeys, resolveTargetFromKey]);

  const fetchNotices = useCallback(async (opts = {}) => {
    if (!opts?.silent) {
      setLoading(true);
    }
    try {
      if (activeTab === 'global') {
        const res = await noticesApi.listNotices({ type: 'global', limit: 100 });
        const list = res.data || [];
        setGlobalNotices(list);
        markUnreadAsViewed(list);
      } else if (activeTab === 'class') {
        const queryParams = { type: 'class', limit: 100 };
        if (classFilterKey !== 'all') {
          const target = resolveTargetFromKey(classFilterKey);
          if (target?.classId) queryParams.classId = target.classId;
          if (target?.sectionId) queryParams.sectionId = target.sectionId;
        }
        const res = await noticesApi.listNotices(queryParams);
        const list = res.data || [];
        setClassNotices(list);
        markUnreadAsViewed(list);
      }
    } catch (err) {
      console.error('Failed to load notices:', err);
      toast.error('Failed to load notices from server.');
    } finally {
      if (!opts?.silent) {
        setLoading(false);
      }
    }
    // selectedYearId: refetch whenever the navbar academic-year dropdown changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, classFilterKey, resolveTargetFromKey, markUnreadAsViewed, selectedYearId]);

  // Load Classes from REST API for display mapping and class-notice targeting
  useEffect(() => {
    let isMounted = true;
    async function loadClasses() {
      try {
        const res = await listClasses({ limit: 100 });
        if (isMounted && res.data) {
          const sorted = sortClassesAscending(res.data);
          const cmap = {};
          const smap = {};
          const catalog = [];
          sorted.forEach((c) => {
            const rawName = (c.name || c.className || c.id).trim();
            const cName = /^\d+$/.test(rawName) ? `Class ${rawName}` : rawName;
            cmap[c.id] = cName;
            const secs = [];
            if (Array.isArray(c.sections)) {
              sortSectionsAscending(c.sections).forEach((s) => {
                if (s.id) {
                  const sName = (s.name || '').trim().replace(/^(section|sec)\s+/i, '');
                  smap[s.id] = sName;
                  cmap[`${c.id}:${s.id}`] = `${cName}-${sName}`;
                  secs.push({ id: s.id, name: s.name || sName, cleanName: sName });
                }
              });
            }
            catalog.push({ id: c.id, name: rawName, displayName: cName, sections: secs });
          });
          setClassesMap(cmap);
          setSectionsMap(smap);
          setClassCatalog(catalog);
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

  // Load students when a single class/section target is active in the Class Notice modal
  useEffect(() => {
    let isMounted = true;
    async function loadStudentsForTarget() {
      if (!showCreateModal || modalNoticeType !== 'class' || !activeSingleClassTarget?.classId) {
        setModalStudents([]);
        return;
      }
      try {
        const res = await listStudents({
          classId: activeSingleClassTarget.classId,
          ...(activeSingleClassTarget.sectionId ? { sectionId: activeSingleClassTarget.sectionId } : {}),
          limit: 100
        });
        if (isMounted) {
          const list = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
          const filtered = activeSingleClassTarget.sectionId
            ? list.filter((s) => !s.sectionId || s.sectionId === activeSingleClassTarget.sectionId)
            : list;
          setModalStudents(filtered);
        }
      } catch (err) {
        console.error('Failed to load students for class notice:', err);
        if (isMounted) setModalStudents([]);
      }
    }
    loadStudentsForTarget();
    return () => {
      isMounted = false;
    };
  }, [showCreateModal, modalNoticeType, activeSingleClassTarget]);

  // Load the categories created in Classes & Sections > Manage Categories
  useEffect(() => {
    let isMounted = true;
    listClassCategories()
      .then((res) => {
        const list = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        if (isMounted) setCategories(list.map((c) => ({ id: c.id, name: c.name })));
      })
      .catch((err) => console.error('Failed to load categories for notices:', err));
    return () => { isMounted = false; };
  }, []);

  // Fetch notices when active tab changes
  useEffect(() => {
    fetchNotices();
  }, [fetchNotices]);

  // Canonical live-data synchronization for notices
  const handleLiveRefresh = useCallback(() => {
    fetchNotices({ silent: true });
  }, [fetchNotices]);
  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], 'notices');

  const resetModalForm = (type = 'global') => {
    setEditingNotice(null);
    setModalNoticeType(type);
    setTargetClassError('');
    setSelectedTargetKeys(
      type === 'class' && classFilterKey !== 'all' ? [classFilterKey] : []
    );
    setEditTargetKey('');
    setNewNotice({
      title: '',
      message: '',
      audience: type === 'class' ? 'parents' : 'all',
      priority: 'normal',
      categoryIds: [],
      targetStudentIds: [],
      attachments: []
    });
  };

  const toggleWholeClassTarget = (cls) => {
    const wholeKey = `${cls.id}:all`;
    setTargetClassError('');
    setNewNotice((prev) => ({ ...prev, targetStudentIds: [] }));
    setSelectedTargetKeys((prev) => {
      if (prev.includes(wholeKey)) {
        return prev.filter((k) => k !== wholeKey);
      }
      const next = prev.filter((k) => !k.startsWith(`${cls.id}:`));
      const updated = [...next, wholeKey];
      if (updated.length !== 1) {
        setNewNotice((p) => (p.audience === 'specific_parents' ? { ...p, audience: 'parents' } : p));
      }
      return updated;
    });
  };

  const toggleSectionTarget = (cls, sec) => {
    const wholeKey = `${cls.id}:all`;
    const secKey = `${cls.id}:${sec.id}`;
    setTargetClassError('');
    setNewNotice((prev) => ({ ...prev, targetStudentIds: [] }));
    setSelectedTargetKeys((prev) => {
      const withoutWhole = prev.filter((k) => k !== wholeKey);
      const updated = withoutWhole.includes(secKey)
        ? withoutWhole.filter((k) => k !== secKey)
        : [...withoutWhole, secKey];
      if (updated.length !== 1) {
        setNewNotice((p) => (p.audience === 'specific_parents' ? { ...p, audience: 'parents' } : p));
      }
      return updated;
    });
  };

  const handleSelectAllClasses = () => {
    const allWholeKeys = classCatalog.map((cls) => `${cls.id}:all`);
    const everyClassSelected = allWholeKeys.length > 0 && allWholeKeys.every((k) => selectedTargetKeys.includes(k));
    setTargetClassError('');
    setNewNotice((prev) => ({
      ...prev,
      targetStudentIds: [],
      audience: !everyClassSelected && allWholeKeys.length !== 1 && prev.audience === 'specific_parents' ? 'parents' : prev.audience
    }));
    setSelectedTargetKeys(everyClassSelected ? [] : allWholeKeys);
  };

  const handleSaveNotice = async (e) => {
    e.preventDefault();
    const isClassMode = modalNoticeType === 'class';

    if (editingNotice) {
      const editTarget = isClassMode ? resolveTargetFromKey(editTargetKey) : null;
      if (isClassMode && !editTarget?.classId) {
        setTargetClassError('Please select a class or section.');
        return;
      }
      if (isClassMode && newNotice.audience === 'specific_parents' && (!newNotice.targetStudentIds || newNotice.targetStudentIds.length === 0)) {
        toast.error('Please select at least one student.');
        return;
      }
    } else if (isClassMode) {
      const targets = selectedTargetKeys.map(resolveTargetFromKey).filter(Boolean);
      if (targets.length === 0) {
        setTargetClassError('Please select at least one class or section.');
        return;
      }
      if (newNotice.audience === 'specific_parents' && targets.length === 1 && (!newNotice.targetStudentIds || newNotice.targetStudentIds.length === 0)) {
        toast.error('Please select at least one student.');
        return;
      }
    }

    setCreating(true);
    try {
      if (editingNotice) {
        const editTarget = isClassMode ? resolveTargetFromKey(editTargetKey) : null;
        const updatePayload = {
          title: newNotice.title,
          content: newNotice.message,
          audience: newNotice.audience,
          priority: newNotice.priority,
          attachments: newNotice.attachments,
          ...(isClassMode
            ? {
                type: 'class',
                classId: editTarget.classId,
                sectionId: editTarget.sectionId || null,
                targetStudentIds: newNotice.audience === 'specific_parents' ? newNotice.targetStudentIds : []
              }
            : { categoryIds: newNotice.categoryIds })
        };
        await noticesApi.updateNotice(editingNotice.id, updatePayload);
        const updatedNotice = {
          ...editingNotice,
          title: newNotice.title,
          content: newNotice.message,
          message: newNotice.message,
          audience: newNotice.audience,
          priority: newNotice.priority,
          ...(isClassMode
            ? {
                classId: editTarget.classId,
                sectionId: editTarget.sectionId || null,
                targetStudentIds: newNotice.audience === 'specific_parents' ? newNotice.targetStudentIds : []
              }
            : {
                categoryIds: newNotice.categoryIds,
                categories: categories.filter((c) => newNotice.categoryIds.includes(c.id))
              }),
          attachments: newNotice.attachments
        };
        setGlobalNotices(prev => prev.map(n => n.id === editingNotice.id ? updatedNotice : n));
        setClassNotices(prev => prev.map(n => n.id === editingNotice.id ? updatedNotice : n));
        notifyDataChanged('notices');
        toast.success('Notice updated successfully!');
      } else if (isClassMode) {
        const targets = selectedTargetKeys.map(resolveTargetFromKey).filter(Boolean);
        const createdList = await Promise.all(
          targets.map((target) =>
            noticesApi.createNotice({
              title: newNotice.title,
              content: newNotice.message,
              type: 'class',
              classId: target.classId,
              sectionId: target.sectionId || null,
              audience: newNotice.audience,
              priority: newNotice.priority,
              targetStudentIds: newNotice.audience === 'specific_parents' && targets.length === 1
                ? newNotice.targetStudentIds
                : [],
              attachments: newNotice.attachments
            }).then((res) => res?.data || {
              id: `temp_${Date.now()}_${target.key}`,
              title: newNotice.title,
              content: newNotice.message,
              message: newNotice.message,
              type: 'class',
              classId: target.classId,
              sectionId: target.sectionId || null,
              audience: newNotice.audience,
              priority: newNotice.priority,
              attachments: newNotice.attachments,
              createdAt: new Date().toISOString()
            })
          )
        );

        setClassNotices(prev => [...createdList, ...prev]);
        notifyDataChanged('notices');
        toast.success(
          createdList.length === 1
            ? 'Class notice published successfully!'
            : `Class notice published to ${createdList.length} classes/sections!`
        );

        if (schoolId && newNotice.audience !== 'teachers') {
          createdList.forEach((createdItem, idx) => {
            const target = targets[idx];
            if (createdItem?.id && target?.classId) {
              whatsappService.sendNoticeNotification(schoolId, createdItem.id, {
                title: newNotice.title,
                content: newNotice.message,
                type: 'class',
                audience: 'Specific Class',
                targetClasses: [target.classId],
                ...(target.sectionId ? { targetSections: [target.sectionId] } : {})
              }).catch(() => { });
            }
          });
        }
      } else {
        const noticePayload = {
          title: newNotice.title,
          content: newNotice.message,
          type: 'global',
          audience: newNotice.audience,
          priority: newNotice.priority,
          categoryIds: newNotice.categoryIds,
          attachments: newNotice.attachments
        };
        const res = await noticesApi.createNotice(noticePayload);
        const createdNotice = res?.data || { ...noticePayload, id: 'temp_' + Date.now(), createdAt: new Date().toISOString() };
        setGlobalNotices(prev => [createdNotice, ...prev]);

        notifyDataChanged('notices');
        toast.success('Notice published successfully! WhatsApp messages queued.');

        // Non-blocking WhatsApp side effect
        if (createdNotice?.id && schoolId) {
          // When categories are chosen, restrict the WhatsApp broadcast to classes of those categories
          const waData = { ...noticePayload };
          if (newNotice.categoryIds.length > 0) {
            listClasses({ limit: 100 })
              .then((r) => {
                const ids = (r?.data || []).filter((c) => newNotice.categoryIds.includes(c.categoryId || c.category?.id)).map((c) => c.id);
                return whatsappService.sendNoticeNotification(schoolId, createdNotice.id, { ...waData, audience: 'Specific Class', targetClasses: ids });
              })
              .catch(() => { });
          } else {
            whatsappService.sendNoticeNotification(schoolId, createdNotice.id, waData);
          }
        }
      }

      setShowCreateModal(false);
      resetModalForm('global');
      fetchNotices({ silent: true });
    } catch (error) {
      console.error('Save notice error:', error);
      toast.error(error.message || `Failed to ${editingNotice ? 'update' : 'create'} notice.`);
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (notice) => {
    const isClassNotice = notice.type === 'class';
    setEditingNotice(notice);
    setModalNoticeType(isClassNotice ? 'class' : 'global');
    setTargetClassError('');
    setSelectedTargetKeys([]);
    setEditTargetKey(
      isClassNotice && notice.classId
        ? `${notice.classId}:${notice.sectionId || 'all'}`
        : ''
    );
    setNewNotice({
      title: notice.title || '',
      message: notice.content || notice.message || '',
      audience: notice.audience || 'all',
      priority: notice.priority || 'normal',
      categoryIds: Array.isArray(notice.categoryIds) ? notice.categoryIds : [],
      targetStudentIds: Array.isArray(notice.targetStudentIds) ? notice.targetStudentIds : [],
      attachments: Array.isArray(notice.attachments) ? notice.attachments : []
    });
    setShowCreateModal(true);
  };

  const executeDeleteNotice = async () => {
    const noticeId = confirmModalState.noticeId;
    if (!noticeId) return;
    setConfirmModalState({ isOpen: false, noticeId: null });
    setGlobalNotices(prev => prev.filter(n => n.id !== noticeId));
    setClassNotices(prev => prev.filter(n => n.id !== noticeId));
    try {
      await noticesApi.deleteNotice(noticeId);
      notifyDataChanged('notices');
      toast.success('Notice deleted.');
      fetchNotices({ silent: true });
    } catch (error) {
      console.error('Delete notice error:', error);
      toast.error(error.message || 'Failed to delete notice.');
      fetchNotices({ silent: true });
    }
  };

  const openViewersModal = (viewers) => {
    setSelectedViewers(viewers || []);
    setShowViewersModal(true);
  };

  const displayedNotices = activeTab === 'global' ? globalNotices : classNotices;

  return (
    <div className="p-8 max-w-5xl mx-auto pb-24">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
            <Megaphone className="text-primary-600" />
            Noticeboard
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Broadcast global announcements and manage notices for every class.</p>
        </div>

        {hasCreatePermission && (
          <button
            onClick={() => {
              resetModalForm(activeTab === 'class' ? 'class' : 'global');
              setShowCreateModal(true);
            }}
            className="px-5 py-2.5 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 shadow-sm flex items-center gap-2 transition-colors"
          >
            <Plus size={20} /> {activeTab === 'class' ? 'Create Class Notice' : 'Create Global Notice'}
          </button>
        )}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 border-b border-slate-200 dark:border-slate-700">
        <div className="flex gap-4 overflow-x-auto custom-scrollbar">
          <button
            onClick={() => setActiveTab('global')}
            className={`pb-3 px-4 font-bold transition-colors whitespace-nowrap ${activeTab === 'global' ? 'text-primary-600 border-b-2 border-primary-600' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
          >
            Global Notices
          </button>
          <button
            onClick={() => setActiveTab('class')}
            className={`pb-3 px-4 font-bold transition-colors whitespace-nowrap ${activeTab === 'class' ? 'text-primary-600 border-b-2 border-primary-600' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
          >
            Class Notices
          </button>
        </div>

        {activeTab === 'class' && classFilterOptions.length > 0 && (
          <div className="pb-2 shrink-0">
            <select
              aria-label="Filter Class Notices"
              value={classFilterKey}
              onChange={(e) => setClassFilterKey(e.target.value)}
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-primary-500"
            >
              <option value="all">All Classes / Sections</option>
              {classFilterOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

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
                {selectedYear
                  ? `No ${activeTab === 'global' ? 'global' : 'class'} notices have been posted for ${String(selectedYear.label).replace('-', '–')} (${fmtYmd(selectedYear.startDate)} to ${fmtYmd(selectedYear.endDate)}).`
                  : (activeTab === 'global'
                    ? "Click 'Create Global Notice' to broadcast an announcement."
                    : "No class notices yet. Click 'Create Class Notice' to send a notice to any class.")}
              </p>
              {selectedYear && selectedYear?.isCurrent !== false && (
                <p className="mt-1 text-sm">
                  {activeTab === 'global'
                    ? "Click 'Create Global Notice' to broadcast an announcement."
                    : "Click 'Create Class Notice' to send a notice to any class."}
                </p>
              )}
            </div>
          ) : (
            displayedNotices.map((notice) => {
              const isHighPriority = notice.priority === 'high';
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
                        <span className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold uppercase tracking-wider
                          ${notice.audience === 'all' ? 'bg-purple-100 text-purple-700' :
                            notice.audience === 'teachers' ? 'bg-blue-100 text-blue-700' :
                              notice.audience === 'students' ? 'bg-orange-100 text-orange-700' :
                                notice.audience === 'students_parents' ? 'bg-teal-100 text-teal-700' :
                                  'bg-green-100 text-green-700'}
                        `}>
                          {(notice.audience === 'all' || notice.audience === 'parents' || notice.audience === 'students_parents' || notice.audience === 'students') && <Users size={14} />}
                          {notice.audience === 'teachers' && <GraduationCap size={14} />}
                          To: {(notice.audience || 'all').replace('_', ' & ')}
                        </span>
                        <NoticeClassSectionBadge notice={notice} classesMap={classesMap} sectionsMap={sectionsMap} />
                        <NoticeCategoryBadges notice={notice} />
                        <span className="text-sm font-medium text-slate-400 dark:text-slate-300">
                          {notice.createdAt ? new Date(notice.createdAt).toLocaleString(undefined, {
                            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                          }) : ''}
                        </span>

                        <button
                          onClick={() => openViewersModal(notice.viewedBy)}
                          className="ml-auto flex items-center gap-1.5 px-3 py-1 bg-primary-50 text-primary-700 hover:bg-primary-100 dark:hover:bg-slate-700 rounded-lg text-xs font-bold cursor-pointer transition-colors border border-primary-200"
                        >
                          <Eye size={14} /> {viewsCount} {viewsCount === 1 ? 'View' : 'Views'}
                        </button>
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
                      Posted by: {notice.authorName || 'Administrator'}
                    </div>
                  </div>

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
                <Megaphone className="text-primary-600" />
                {editingNotice
                  ? (modalNoticeType === 'class' ? 'Edit Class Notice' : 'Edit Global Notice')
                  : (modalNoticeType === 'class' ? 'Broadcast Class Notice' : 'Broadcast Global Notice')}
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
                    placeholder="e.g. School closed tomorrow"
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

                {modalNoticeType === 'class' && (
                  editingNotice ? (
                    <div>
                      <label htmlFor="admin-edit-class-select" className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">
                        Class / Section *
                      </label>
                      <select
                        id="admin-edit-class-select"
                        value={editTargetKey}
                        onChange={(e) => {
                          setEditTargetKey(e.target.value);
                          setTargetClassError('');
                          setNewNotice((prev) => ({ ...prev, targetStudentIds: [] }));
                        }}
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-medium"
                      >
                        <option value="">-- Select Class / Section --</option>
                        {classFilterOptions.map((opt) => (
                          <option key={opt.key} value={opt.key}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      {targetClassError && <p className="text-xs font-medium text-red-600 mt-1">{targetClassError}</p>}
                    </div>
                  ) : (
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200">
                          Target Classes / Sections *
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleSelectAllClasses}
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-primary-300 text-primary-700 dark:text-primary-300 bg-primary-50 dark:bg-primary-950/40 hover:bg-primary-100 transition-colors"
                          >
                            <Check size={13} />
                            {classCatalog.length > 0 && classCatalog.every((c) => selectedTargetKeys.includes(`${c.id}:all`))
                              ? 'Deselect All Classes'
                              : 'Select All Classes'}
                          </button>
                          {selectedTargetKeys.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedTargetKeys([]);
                                setTargetClassError('');
                                setNewNotice((prev) => ({
                                  ...prev,
                                  targetStudentIds: [],
                                  audience: prev.audience === 'specific_parents' ? 'parents' : prev.audience
                                }));
                              }}
                              className="text-xs font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="max-h-56 overflow-y-auto custom-scrollbar rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-2">
                        {classCatalog.length === 0 ? (
                          <p className="text-sm text-slate-500 dark:text-slate-400 p-2">No classes found.</p>
                        ) : (
                          classCatalog.map((cls) => {
                            const wholeKey = `${cls.id}:all`;
                            const wholeSelected = selectedTargetKeys.includes(wholeKey);
                            return (
                              <div key={cls.id} className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200/80 dark:border-slate-700 p-2.5 flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => toggleWholeClassTarget(cls)}
                                  aria-pressed={wholeSelected}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                                    wholeSelected
                                      ? 'bg-primary-600 text-white border-primary-600 shadow-sm'
                                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-primary-400'
                                  }`}
                                >
                                  {wholeSelected && <Check size={13} />}
                                  {cls.sections.length > 0 ? `${cls.displayName} (All Sections)` : cls.displayName}
                                </button>

                                {cls.sections.map((sec) => {
                                  const secKey = `${cls.id}:${sec.id}`;
                                  const secSelected = selectedTargetKeys.includes(secKey);
                                  return (
                                    <button
                                      key={sec.id}
                                      type="button"
                                      onClick={() => toggleSectionTarget(cls, sec)}
                                      aria-pressed={secSelected}
                                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                                        secSelected
                                          ? 'bg-primary-600 text-white border-primary-600 shadow-sm'
                                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-primary-400'
                                      }`}
                                    >
                                      {secSelected && <Check size={12} />}
                                      Sec {sec.cleanName}
                                    </button>
                                  );
                                })}
                              </div>
                            );
                          })
                        )}
                      </div>
                      {targetClassError && <p className="text-xs font-medium text-red-600 mt-1.5">{targetClassError}</p>}
                      {selectedTargetKeys.length > 0 && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
                          Selected ({selectedTargetKeys.length}): {selectedTargetKeys.map((k) => resolveTargetFromKey(k)?.label).filter(Boolean).join(', ')}
                        </p>
                      )}
                    </div>
                  )
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Target Audience</label>
                    <select
                      value={newNotice.audience}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewNotice({
                          ...newNotice,
                          audience: val,
                          targetStudentIds: val === 'specific_parents' ? newNotice.targetStudentIds : []
                        });
                      }}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 font-medium"
                    >
                      <option value="all">Everyone (Teachers, Parents)</option>
                      <option value="parents">Parents Only</option>
                      <option value="teachers">Teachers Only</option>
                      {modalNoticeType === 'class' && activeSingleClassTarget && (
                        <option value="specific_parents">Specific Parents</option>
                      )}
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

                {modalNoticeType === 'class' && newNotice.audience === 'specific_parents' && activeSingleClassTarget && (
                  <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">
                      Select Students (Parents of these students will receive the notice)
                    </label>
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
                          <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                            {student.firstName} {student.lastName}
                          </span>
                        </label>
                      ))}
                      {modalStudents.length === 0 && (
                        <p className="text-sm text-slate-500 dark:text-slate-400 p-2">No students found in this class/section.</p>
                      )}
                    </div>
                  </div>
                )}

                {modalNoticeType !== 'class' && (
                  <CategoryMultiSelect
                    categories={categories}
                    value={newNotice.categoryIds}
                    onChange={(ids) => setNewNotice({ ...newNotice, categoryIds: ids })}
                  />
                )}

                <NoticeAttachmentPicker
                  files={newNotice.attachments}
                  schoolId={schoolId}
                  onChange={(files) => setNewNotice((prev) => ({ ...prev, attachments: files }))}
                  onBusyChange={setUploadingFiles}
                />
              </div>

              <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3 shrink-0">
                <button type="button" onClick={() => setShowCreateModal(false)} className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors">
                  Cancel
                </button>
                <button type="submit" disabled={creating || uploadingFiles} className="w-full sm:w-auto px-4 py-2 bg-primary-600 text-white text-sm font-semibold hover:bg-primary-700 rounded-xl shadow-sm flex justify-center items-center gap-2 transition-colors">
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
