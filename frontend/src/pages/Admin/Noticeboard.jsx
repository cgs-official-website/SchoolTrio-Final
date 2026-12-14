import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useAcademicYear } from '../../context/AcademicYearContext';
import { noticesApi } from '../../api/notices';
import { listClasses, listClassCategories } from '../../api/classes';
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
  LuEye as Eye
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
  const [loading, setLoading] = useState(true);

  const [showCreateModal, setShowCreateModal] = useState(false);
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
        const res = await noticesApi.listNotices({ type: 'class', limit: 100 });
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
  }, [activeTab, markUnreadAsViewed, selectedYearId]);

  // Load Classes from REST API for display mapping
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

  const handleSaveNotice = async (e) => {
    e.preventDefault();
    setCreating(true);
    try {
      if (editingNotice) {
        await noticesApi.updateNotice(editingNotice.id, {
          title: newNotice.title,
          content: newNotice.message,
          audience: newNotice.audience,
          priority: newNotice.priority,
          ...(editingNotice.type !== 'class' && { categoryIds: newNotice.categoryIds }),
          attachments: newNotice.attachments
        });
        const updatedNotice = {
          ...editingNotice,
          title: newNotice.title,
          content: newNotice.message,
          message: newNotice.message,
          audience: newNotice.audience,
          priority: newNotice.priority,
          categoryIds: newNotice.categoryIds,
          attachments: newNotice.attachments,
          categories: categories.filter((c) => newNotice.categoryIds.includes(c.id))
        };
        setGlobalNotices(prev => prev.map(n => n.id === editingNotice.id ? updatedNotice : n));
        setClassNotices(prev => prev.map(n => n.id === editingNotice.id ? updatedNotice : n));
        notifyDataChanged('notices');
        toast.success('Notice updated successfully!');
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
        if (activeTab === 'global') {
          setGlobalNotices(prev => [createdNotice, ...prev]);
        } else {
          setClassNotices(prev => [createdNotice, ...prev]);
        }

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
      setEditingNotice(null);
      setNewNotice({ title: '', message: '', audience: 'all', priority: 'normal', categoryIds: [], attachments: [] });
      fetchNotices({ silent: true });
    } catch (error) {
      console.error('Save notice error:', error);
      toast.error(error.message || `Failed to ${editingNotice ? 'update' : 'create'} notice.`);
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (notice) => {
    setEditingNotice(notice);
    setNewNotice({
      title: notice.title || '',
      message: notice.content || notice.message || '',
      audience: notice.audience || 'all',
      priority: notice.priority || 'normal',
      categoryIds: Array.isArray(notice.categoryIds) ? notice.categoryIds : [],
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
          <p className="text-slate-500 dark:text-slate-400 mt-1">Broadcast global announcements and oversee class notices.</p>
        </div>

        {activeTab === 'global' && hasCreatePermission && (
          <button
            onClick={() => {
              setEditingNotice(null);
              setNewNotice({ title: '', message: '', audience: 'all', priority: 'normal', categoryIds: [], attachments: [] });
              setShowCreateModal(true);
            }}
            className="px-5 py-2.5 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 shadow-sm flex items-center gap-2 transition-colors"
          >
            <Plus size={20} /> Create Global Notice
          </button>
        )}
      </div>

      <div className="flex gap-4 mb-6 border-b border-slate-200 dark:border-slate-700 overflow-x-auto custom-scrollbar w-full">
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
          Class Notices (From Teachers)
        </button>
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
              <p className="text-lg font-medium text-slate-900 dark:text-white">No notices found</p>
              <p>
                {selectedYear
                  ? `No ${activeTab === 'global' ? 'global' : 'class'} notices have been posted for ${String(selectedYear.label).replace('-', '–')} (${fmtYmd(selectedYear.startDate)} to ${fmtYmd(selectedYear.endDate)}).`
                  : (activeTab === 'global' ? 'No global notices have been posted yet.' : 'No class notices have been posted by teachers yet.')}
              </p>
              {activeTab === 'global' && selectedYear?.isCurrent && (
                <p className="mt-1 text-sm">Click 'Create Global Notice' to broadcast an announcement.</p>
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
                <Megaphone className="text-primary-600" /> {editingNotice ? 'Edit Notice' : 'Broadcast Global Notice'}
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

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Target Audience</label>
                    <select
                      value={newNotice.audience}
                      onChange={(e) => setNewNotice({ ...newNotice, audience: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 font-medium"
                    >
                      <option value="all">Everyone (Teachers, Parents)</option>
                      <option value="teachers">Teachers Only</option>
                      <option value="parents">Parents Only</option>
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

                {!(editingNotice && editingNotice.type === 'class') && (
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
