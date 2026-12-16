import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { listHomework, getHomework, createHomework, updateHomework, deleteHomework } from '../../api/homework';
import { listClasses } from '../../api/classes';
import { listSubjects } from '../../api/subjects';
import { uploadFileToCloudinaryOrFirebase } from '../../utils/cloudinary';
import {
  LuFileText as FileText,
  LuPlus as Plus,
  LuUpload as Upload,
  LuPencil as Pencil,
  LuX as X,
  LuCircleCheck as CheckCircle,
  LuBookOpen as BookOpen,
  LuRefreshCw as RefreshCw,
  LuAward as Award,
  LuPaperclip as Paperclip,
  LuMessageSquare as MessageSquare,
  LuTrash2 as Trash2
} from 'react-icons/lu';
import { TableSkeleton } from '../../components/Skeleton';
import ConfirmModal from '../../components/ConfirmModal';
import { useAuth } from '../../context/AuthContext';
import usePermissions from '../../hooks/usePermissions';
import { sortClassesAscending, sortSectionsAscending } from '../../utils/classSorting';
import { notifyDataChanged } from '../../utils/liveData';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import toast from 'react-hot-toast';

const HOMEWORK_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt';
const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain'
];

function validateHomeworkFile(file) {
  if (!file) return true;
  if (file.size > 3 * 1024 * 1024) {
    toast.error('File size must not exceed 3 MB.');
    return false;
  }
  const extensionMatches = file.name.match(/\.(pdf|jpg|jpeg|png|webp|doc|docx|xls|xlsx|ppt|pptx|txt)$/i);
  if (!ALLOWED_MIME_TYPES.includes(file.type) && !extensionMatches) {
    toast.error('Only PDF, JPG, PNG, WEBP, DOC, DOCX, XLS, XLSX, PPT, PPTX, and TXT files are allowed.');
    return false;
  }
  return true;
}

const EMPTY_FORM = {
  id: null,
  title: '',
  description: '',
  targetKey: '',
  originalTargetKey: '',
  subjectId: '',
  dueDate: '',
  remarks: '',
  maxMarks: 100,
  attachments: [],
  attachmentUrl: '',
  attachment: null
};

export default function AdminHomework() {
  const { userProfile } = useAuth();
  const schoolId = userProfile?.schoolId;
  const { canCreate, canEdit, canDelete } = usePermissions();
  const roleLower = (userProfile?.role || userProfile?.systemRole || '').toLowerCase();
  const isAdminActor = ['admin', 'school_admin', 'principal', 'superadmin', 'super_admin'].includes(roleLower);
  const hasCreatePermission = isAdminActor || canCreate('homework');
  const hasEditPermission = isAdminActor || canEdit('homework');
  const hasDeletePermission = isAdminActor || canDelete('homework') || canEdit('homework') || canCreate('homework');

  const [classes, setClasses] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [selectedFilterKey, setSelectedFilterKey] = useState('');
  const [homeworks, setHomeworks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [showFormModal, setShowFormModal] = useState(false);
  const [formState, setFormState] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);

  const [showTrackingModal, setShowTrackingModal] = useState(false);
  const [selectedHomework, setSelectedHomework] = useState(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const mountedRef = useRef(true);
  const currentFilterRef = useRef(selectedFilterKey);

  const classSectionOptions = useMemo(() => {
    const opts = [];
    classes.forEach((c) => {
      const secs = Array.isArray(c.sections) ? sortSectionsAscending(c.sections) : [];
      opts.push({
        key: `${c.id}:all`,
        classId: c.id,
        sectionId: null,
        label: secs.length > 0 ? `${c.name} (All Sections)` : c.name
      });
      secs.forEach((s) => {
        if (s?.id) {
          opts.push({
            key: `${c.id}:${s.id}`,
            classId: c.id,
            sectionId: s.id,
            label: `${c.name} - ${s.name}`
          });
        }
      });
    });
    return opts;
  }, [classes]);

  const resolveOption = useCallback(
    (key) => classSectionOptions.find((o) => o.key === key) || null,
    [classSectionOptions]
  );

  // ============================================================
  // 1. FETCH CLASSES & SUBJECTS METADATA
  // ============================================================
  const fetchMetadata = useCallback(async () => {
    try {
      const [classesRes, subjectsRes] = await Promise.all([
        listClasses({ limit: 100 }),
        listSubjects({ limit: 100 })
      ]);
      if (!mountedRef.current) return;
      const rawClasses = Array.isArray(classesRes?.data) ? classesRes.data : (Array.isArray(classesRes) ? classesRes : []);
      setClasses(sortClassesAscending(rawClasses));
      const rawSubjects = Array.isArray(subjectsRes?.data) ? subjectsRes.data : (Array.isArray(subjectsRes) ? subjectsRes : []);
      setSubjects(rawSubjects);
    } catch (error) {
      if (mountedRef.current) {
        console.error('[AdminHomework] Error loading classes/subjects:', error);
        toast.error('Failed to load classes and subjects.');
      }
    }
  }, []);

  // ============================================================
  // 2. FETCH HOMEWORK ASSIGNMENTS (GET /api/v1/homework)
  // ============================================================
  const fetchHomeworkList = useCallback(async (filterKey, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const query = { limit: 100 };
      if (filterKey) {
        const opt = resolveOption(filterKey);
        if (opt?.classId) query.classId = opt.classId;
        if (opt?.sectionId) query.sectionId = opt.sectionId;
      }

      const res = await listHomework(query);
      if (!mountedRef.current || currentFilterRef.current !== filterKey) return;

      const rawList = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      setHomeworks(rawList);
    } catch (error) {
      if (mountedRef.current && currentFilterRef.current === filterKey) {
        console.error('[AdminHomework] Error loading homework assignments:', error);
        toast.error(error.message || 'Failed to load homework assignments.');
        setHomeworks([]);
      }
    } finally {
      if (mountedRef.current && currentFilterRef.current === filterKey) {
        if (!silent) setLoading(false);
        setRefreshing(false);
      }
    }
  }, [resolveOption]);

  // Initial load
  useEffect(() => {
    mountedRef.current = true;
    fetchMetadata();
    return () => {
      mountedRef.current = false;
    };
  }, [fetchMetadata]);

  // Handle class/section selection & race condition safety
  useEffect(() => {
    mountedRef.current = true;
    currentFilterRef.current = selectedFilterKey;
    fetchHomeworkList(selectedFilterKey, false);
  }, [selectedFilterKey, fetchHomeworkList]);

  // Live data synchronization for homework (must stay silent so file picker focus never clears modals)
  const handleLiveRefresh = useCallback(() => {
    fetchHomeworkList(selectedFilterKey, true);
    if (showTrackingModal && selectedHomework?.id) {
      getHomework(selectedHomework.id)
        .then((res) => {
          if (mountedRef.current && (res?.data || res?.id)) {
            setSelectedHomework(res?.data || res);
          }
        })
        .catch((err) => console.error('[AdminHomework] Live refresh tracking modal error:', err));
    }
  }, [fetchHomeworkList, selectedFilterKey, showTrackingModal, selectedHomework?.id]);

  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], 'homework');

  // ============================================================
  // 3. ASSIGN / EDIT HOMEWORK HANDLERS
  // ============================================================
  const openCreateModal = () => {
    setFormState({
      ...EMPTY_FORM,
      targetKey: selectedFilterKey || ''
    });
    setShowFormModal(true);
  };

  const openEditModal = (hw) => {
    const existingAttachments = Array.isArray(hw.attachments) ? hw.attachments : [];
    const targetKey = hw.classId ? `${hw.classId}:${hw.sectionId || 'all'}` : '';
    setFormState({
      id: hw.id,
      title: hw.title || '',
      description: hw.description || '',
      targetKey,
      originalTargetKey: targetKey,
      subjectId: hw.subjectId || '',
      dueDate: hw.dueDate || '',
      remarks: hw.remarks || '',
      maxMarks: hw.maxMarks ?? 100,
      attachments: existingAttachments,
      attachmentUrl: existingAttachments[0]?.url || hw.attachmentUrl || '',
      attachment: null
    });
    setShowFormModal(true);
  };

  const handleAttachmentSelect = async (e) => {
    const inputEl = e.target;
    const file = inputEl?.files?.[0];
    if (!file) {
      if (inputEl) inputEl.value = '';
      return;
    }
    if (!validateHomeworkFile(file)) {
      if (inputEl) inputEl.value = '';
      return;
    }

    setUploadingFile(true);
    try {
      const safeFileName = file.name.replace(/[^a-z0-9.]/gi, '_');
      const fallbackPath = `HomeworkAttachments/${schoolId}/${Date.now()}_${safeFileName}`;
      const attachmentUrl = await uploadFileToCloudinaryOrFirebase(file, schoolId, fallbackPath);
      if (!attachmentUrl) {
        throw new Error('Failed to upload attachment.');
      }
      const uploadedMeta = {
        name: file.name,
        url: attachmentUrl,
        size: file.size,
        ...(file.type ? { type: file.type } : {})
      };
      setFormState((prev) => ({
        ...prev,
        attachment: uploadedMeta,
        attachmentUrl,
        attachments: [uploadedMeta]
      }));
      toast.success(`"${file.name}" uploaded successfully!`);
    } catch (err) {
      console.error('[AdminHomework] Attachment upload failed:', err);
      toast.error(err?.message || 'Failed to upload attachment.');
    } finally {
      if (inputEl) inputEl.value = '';
      setUploadingFile(false);
    }
  };

  const handleSaveHomework = async (e) => {
    e.preventDefault();
    const isEdit = Boolean(formState.id);
    if (!formState.title.trim()) {
      toast.error('Please enter a homework title.');
      return;
    }
    const target = resolveOption(formState.targetKey);
    if (!target) {
      toast.error('Please select a class or section.');
      return;
    }
    if (!formState.subjectId) {
      toast.error('Please select a subject.');
      return;
    }
    if (!formState.dueDate) {
      toast.error('Please specify a valid due date.');
      return;
    }
    if (uploadingFile) {
      toast.error('Please wait for the file upload to finish.');
      return;
    }

    setSaving(true);
    try {
      let attachments = [...(formState.attachments || [])];
      if (formState.attachment?.url) {
        attachments = [{
          name: formState.attachment.name,
          url: formState.attachment.url,
          size: formState.attachment.size,
          ...(formState.attachment.type ? { type: formState.attachment.type } : {})
        }];
      } else if (isEdit && !formState.attachmentUrl) {
        attachments = [];
      }

      if (isEdit) {
        await updateHomework(formState.id, {
          title: formState.title.trim(),
          description: formState.description?.trim() || null,
          ...(formState.targetKey !== formState.originalTargetKey
            ? { classId: target.classId, sectionId: target.sectionId || null }
            : {}),
          subjectId: formState.subjectId,
          dueDate: formState.dueDate,
          remarks: formState.remarks?.trim() || '',
          maxMarks: Number(formState.maxMarks) || 0,
          attachments
        });
        toast.success('Homework assignment updated successfully!');
      } else {
        await createHomework({
          title: formState.title.trim(),
          description: formState.description?.trim() || null,
          classId: target.classId,
          sectionId: target.sectionId || null,
          subjectId: formState.subjectId,
          dueDate: formState.dueDate,
          remarks: formState.remarks?.trim() || '',
          maxMarks: Number(formState.maxMarks) || 0,
          attachments
        });
        toast.success('Homework assigned successfully!');
      }

      notifyDataChanged('homework');
      setShowFormModal(false);
      setFormState(EMPTY_FORM);
      await fetchHomeworkList(selectedFilterKey, true);
    } catch (err) {
      console.error('[AdminHomework] Save homework error:', err);
      toast.error(err?.message || `Failed to ${isEdit ? 'update' : 'assign'} homework.`);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  // ============================================================
  // 3. TRACKING MODAL (GET /api/v1/homework/:id)
  // ============================================================
  const openTracking = async (hw) => {
    setSelectedHomework(hw);
    setShowTrackingModal(true);
    setTrackingLoading(true);

    try {
      const res = await getHomework(hw.id);
      if (mountedRef.current && (res?.data || res?.id)) {
        setSelectedHomework(res?.data || res);
      }
    } catch (error) {
      console.error('[AdminHomework] Error loading homework details and roster:', error);
      toast.error('Failed to load student progress details.');
    } finally {
      if (mountedRef.current) {
        setTrackingLoading(false);
      }
    }
  };

  const handleRefresh = () => {
    setRefreshing(true);
    fetchHomeworkList(selectedFilterKey, false);
  };

  const confirmDelete = (hwId) => {
    setDeletingId(hwId);
    setShowDeleteModal(true);
  };

  const handleDelete = async () => {
    if (!deletingId) return;
    setDeleting(true);
    try {
      await deleteHomework(deletingId);
      setHomeworks((prev) => prev.filter((h) => h.id !== deletingId));
      if (selectedHomework?.id === deletingId) {
        setShowTrackingModal(false);
        setSelectedHomework(null);
      }
      notifyDataChanged('homework');
      toast.success('Homework assignment deleted successfully!');
      setShowDeleteModal(false);
      setDeletingId(null);
    } catch (error) {
      console.error('[AdminHomework] Error deleting homework:', error);
      toast.error(error?.message || 'Failed to delete homework assignment.');
    } finally {
      if (mountedRef.current) {
        setDeleting(false);
      }
    }
  };

  if (loading && homeworks.length === 0) {
    return (
      <div className="p-8 max-w-7xl mx-auto animate-fade-in-up">
        <TableSkeleton rows={5} columns={4} />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto animate-fade-in-up pb-24">
      {/* Header & Controls */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8 gap-4">
        <div>
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Homework Overview
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">
            View class-wise homework and student submissions across the institution.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            aria-label="Refresh homework"
            className="p-2.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl transition-colors flex items-center justify-center shrink-0"
            title="Refresh homework"
          >
            <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} />
          </button>

          <div className="w-full sm:w-72">
            <select
              aria-label="Filter Homework by Class"
              value={selectedFilterKey}
              onChange={(e) => setSelectedFilterKey(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 outline-none"
            >
              <option value="">All Classes</option>
              {classSectionOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {hasCreatePermission && (
            <button
              type="button"
              onClick={openCreateModal}
              className="px-4 py-2.5 bg-primary-600 hover:bg-primary-700 text-white rounded-xl font-bold shadow-sm flex items-center gap-2 transition-colors shrink-0"
            >
              <Plus size={18} />
              <span>Assign Homework</span>
            </button>
          )}
        </div>
      </div>

      {/* Homework Cards Grid */}
      <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
        {homeworks.length === 0 ? (
          <div className="col-span-full p-12 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm">
            <BookOpen size={48} className="mx-auto text-slate-300 dark:text-slate-600 mb-4" />
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">No homework found</h3>
            <p className="text-slate-500 dark:text-slate-400 mt-1">
              {selectedFilterKey
                ? 'No homework has been assigned to this class yet.'
                : 'No homework has been assigned in the school.'}
            </p>
          </div>
        ) : (
          homeworks.map((hw) => {
            const dueDateObj = hw.dueDate ? new Date(hw.dueDate) : null;
            const subjectLabel = hw.subjectName || hw.subjectCode || 'General';
            const classLabel = hw.className
              ? `${hw.className}${hw.sectionName ? ` - ${hw.sectionName}` : ''}`
              : 'Unknown Class';
            return (
              <div
                key={hw.id}
                onClick={() => openTracking(hw)}
                className="bg-white dark:bg-slate-900 rounded-2xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm hover:shadow-md transition-shadow relative overflow-hidden group cursor-pointer"
              >
                <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity pointer-events-none">
                  <FileText size={64} className="text-primary-600 transform rotate-12" />
                </div>
                <div className="relative z-10">
                  <div className="flex justify-between items-start mb-4 gap-2">
                    <span className="px-3 py-1 bg-primary-50 text-primary-700 dark:bg-primary-950/50 dark:text-primary-300 rounded-full text-xs font-bold truncate max-w-[200px]">
                      {classLabel} • {subjectLabel}
                    </span>
                    <span className="text-xs font-semibold text-slate-400 dark:text-slate-300 shrink-0">
                      Due: {dueDateObj ? dueDateObj.toLocaleDateString('en-GB') : 'No date'}
                    </span>
                  </div>

                  <h3 className="text-xl font-bold text-slate-900 dark:text-white mb-2 truncate">
                    {hw.title}
                  </h3>

                  {hw.description && (
                    <p className="text-sm text-slate-600 dark:text-slate-300 mb-2 line-clamp-2">
                      {hw.description}
                    </p>
                  )}

                  {hw.remarks && (
                    <p className="text-xs italic text-slate-500 dark:text-slate-400 mb-3 truncate">
                      Remarks: "{hw.remarks}"
                    </p>
                  )}

                  {/* Submission counters */}
                  <div className="flex items-center gap-2 mb-4 text-xs font-semibold text-slate-500 dark:text-slate-400 flex-wrap">
                    {hw.maxMarks > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        <Award size={12} /> {hw.maxMarks} Marks
                      </span>
                    )}
                    {hw.attachmentCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        <Paperclip size={12} /> {hw.attachmentCount} Attachment{hw.attachmentCount > 1 ? 's' : ''}
                      </span>
                    )}
                    {hw.submittedCount !== undefined && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                        {hw.submittedCount} Submitted
                      </span>
                    )}
                    {hw.completedCount !== undefined && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300">
                        {hw.completedCount} Completed
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
                    <span className="text-sm font-medium text-emerald-600 flex items-center gap-1">
                      <CheckCircle size={16} /> Active
                    </span>
                    <div className="flex items-center gap-3">
                      {hasEditPermission && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditModal(hw);
                          }}
                          className="text-xs font-bold text-slate-500 hover:text-primary-600 flex items-center gap-1"
                          title="Edit homework assignment"
                        >
                          <Pencil size={13} /> Edit
                        </button>
                      )}
                      {hasDeletePermission && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            confirmDelete(hw.id);
                          }}
                          className="text-xs font-bold text-red-500 hover:text-red-700 flex items-center gap-1"
                          title="Delete homework assignment"
                        >
                          <Trash2 size={13} /> Delete
                        </button>
                      )}
                      <span className="text-xs font-bold text-primary-600 dark:text-primary-400 group-hover:underline">
                        View Tracking &rarr;
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Tracking Modal */}
      {showTrackingModal && selectedHomework && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6 z-50">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-3xl flex flex-col max-h-[90vh] overflow-hidden shadow-2xl animate-fade-in-up">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0 gap-4">
              <div className="min-w-0">
                <h2 className="text-xl font-bold text-slate-900 dark:text-white truncate">
                  {selectedHomework.title}
                </h2>
                <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">
                  Student Progress Tracking • {selectedHomework.className || 'Class'}{selectedHomework.sectionName ? ` - ${selectedHomework.sectionName}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {hasDeletePermission && (
                  <button
                    type="button"
                    onClick={() => confirmDelete(selectedHomework.id)}
                    className="px-3 py-1.5 text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 dark:bg-red-950/50 dark:hover:bg-red-950 rounded-xl border border-red-200 dark:border-red-800 flex items-center gap-1.5 transition-colors"
                    title="Delete homework assignment"
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                )}
                <button
                  onClick={() => setShowTrackingModal(false)}
                  className="text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-white transition-colors"
                >
                  <X size={24} />
                </button>
              </div>
            </div>

            {/* Modal Content / Student Roster */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-6">
              {/* Stat Counters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 text-center">
                  <span className="text-xs font-bold text-slate-500 dark:text-slate-400 block">Total Students</span>
                  <span className="text-lg font-extrabold text-slate-900 dark:text-white">
                    {selectedHomework.totalStudents || selectedHomework.roster?.length || 0}
                  </span>
                </div>
                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 rounded-2xl border border-emerald-100 dark:border-emerald-800 text-center">
                  <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 block">Submitted</span>
                  <span className="text-lg font-extrabold text-emerald-700 dark:text-emerald-300">
                    {selectedHomework.submittedCount || 0}
                  </span>
                </div>
                <div className="p-3 bg-blue-50 dark:bg-blue-950/40 rounded-2xl border border-blue-100 dark:border-blue-800 text-center">
                  <span className="text-xs font-bold text-blue-600 dark:text-blue-400 block">Completed</span>
                  <span className="text-lg font-extrabold text-blue-700 dark:text-blue-300">
                    {selectedHomework.completedCount || 0}
                  </span>
                </div>
                <div className="p-3 bg-amber-50 dark:bg-amber-950/40 rounded-2xl border border-amber-100 dark:border-amber-800 text-center">
                  <span className="text-xs font-bold text-amber-600 dark:text-amber-400 block">In Progress</span>
                  <span className="text-lg font-extrabold text-amber-700 dark:text-amber-300">
                    {selectedHomework.inProgressCount || 0}
                  </span>
                </div>
              </div>

              {trackingLoading ? (
                <div className="p-8 text-center text-slate-500 dark:text-slate-400 font-semibold">
                  <TableSkeleton rows={4} columns={3} />
                </div>
              ) : !selectedHomework.roster || selectedHomework.roster.length === 0 ? (
                <p className="text-center text-slate-500 dark:text-slate-400 italic py-8">
                  No enrolled students found for this class.
                </p>
              ) : (
                <div className="space-y-3">
                  {selectedHomework.roster.map((student) => {
                    const status = student.status || 'Not Started';
                    const lastUpdated = student.submittedAt || student.updatedAt
                      ? new Date(student.submittedAt || student.updatedAt).toLocaleString('en-GB')
                      : 'N/A';

                    let statusColor = 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300';
                    if (status === 'In Progress') statusColor = 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300';
                    if (status === 'Completed') statusColor = 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300';
                    if (status === 'Submitted') statusColor = 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300';

                    return (
                      <div
                        key={student.studentId}
                        className="flex flex-col sm:flex-row sm:items-center justify-between p-4 border border-slate-200 dark:border-slate-700 rounded-2xl hover:border-primary-300 dark:hover:border-slate-600 transition-colors gap-4 bg-white dark:bg-slate-900"
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 dark:text-white truncate">
                            {student.studentName}
                          </p>
                          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                            ADM: {student.admissionNumber || 'N/A'}
                            {student.rollNumber ? ` | Roll: ${student.rollNumber}` : ''}
                            {' | '}
                            Last Updated: {lastUpdated}
                          </p>

                          {/* Evaluation details when available */}
                          {(student.grade || student.feedback) && (
                            <div className="mt-2 text-xs font-semibold flex items-center gap-2 flex-wrap">
                              {student.grade && (
                                <span className="text-emerald-700 dark:text-emerald-400 font-bold flex items-center gap-1">
                                  <Award size={12} /> Grade: {student.grade}
                                </span>
                              )}
                              {student.feedback && (
                                <span className="text-slate-600 dark:text-slate-300 flex items-center gap-1">
                                  <MessageSquare size={12} /> {student.feedback}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-3 shrink-0 self-start sm:self-auto">
                          <div className={`px-4 py-1.5 rounded-full text-xs font-bold whitespace-nowrap ${statusColor}`}>
                            {status}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Assign / Edit Homework Modal */}
      {showFormModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6 z-50">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-lg overflow-hidden shadow-2xl animate-fade-in-up">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                {formState.id ? 'Edit Homework Assignment' : 'New Homework Assignment'}
              </h2>
              <button
                type="button"
                onClick={() => setShowFormModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
              >
                <X size={24} />
              </button>
            </div>
            <form onSubmit={handleSaveHomework}>
              <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto custom-scrollbar">
                <div className="space-y-1">
                  <label className="text-sm font-bold text-slate-700 dark:text-slate-200">Homework Title *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Algebra Chapter 4 Exercise 2"
                    value={formState.title}
                    onChange={(e) => setFormState({ ...formState, title: e.target.value })}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 text-sm font-semibold"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-sm font-bold text-slate-700 dark:text-slate-200">Description</label>
                  <textarea
                    rows="3"
                    placeholder="Provide detailed instructions or problem numbers..."
                    value={formState.description}
                    onChange={(e) => setFormState({ ...formState, description: e.target.value })}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 text-sm font-semibold"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="admin-homework-class-select" className="text-sm font-bold text-slate-700 dark:text-slate-200">Class *</label>
                    <select
                      id="admin-homework-class-select"
                      required
                      value={formState.targetKey}
                      onChange={(e) => setFormState({ ...formState, targetKey: e.target.value })}
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none bg-white dark:bg-slate-800 text-sm font-semibold text-slate-800 dark:text-slate-100"
                    >
                      <option value="">Select a Class</option>
                      {classSectionOptions.map((opt) => (
                        <option key={opt.key} value={opt.key}>{opt.label}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="admin-homework-subject-select" className="text-sm font-bold text-slate-700 dark:text-slate-200">Subject *</label>
                    <select
                      id="admin-homework-subject-select"
                      required
                      value={formState.subjectId}
                      onChange={(e) => setFormState({ ...formState, subjectId: e.target.value })}
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none bg-white dark:bg-slate-800 text-sm font-semibold text-slate-800 dark:text-slate-100"
                    >
                      <option value="">Select a Subject</option>
                      {subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}{s.code ? ` (${s.code})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-sm font-bold text-slate-700 dark:text-slate-200">Due Date *</label>
                    <input
                      type="date"
                      required
                      value={formState.dueDate}
                      onChange={(e) => setFormState({ ...formState, dueDate: e.target.value })}
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 text-sm font-semibold"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-bold text-slate-700 dark:text-slate-200">Max Marks</label>
                    <input
                      type="number"
                      min="0"
                      value={formState.maxMarks}
                      onChange={(e) => setFormState({ ...formState, maxMarks: parseInt(e.target.value, 10) || 0 })}
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 text-sm font-semibold"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-sm font-bold text-slate-700 dark:text-slate-200">Remarks / Instructions</label>
                  <input
                    type="text"
                    placeholder="e.g. Bring notebooks on Monday"
                    value={formState.remarks}
                    onChange={(e) => setFormState({ ...formState, remarks: e.target.value })}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 text-sm font-semibold"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-sm font-bold text-slate-700 dark:text-slate-200">Attachment (Optional)</label>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                    Max size: 3MB. Allowed: PDF, JPG, PNG, WEBP, DOC, DOCX, XLS, XLSX, PPT, PPTX, TXT.
                  </p>

                  {formState.id && formState.attachmentUrl && !formState.attachment && (
                    <div className="flex items-center gap-2 mb-3 bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
                      <Paperclip size={16} className="text-primary-500" />
                      <a href={formState.attachmentUrl} target="_blank" rel="noreferrer" className="text-sm text-primary-600 font-bold hover:underline truncate flex-1">
                        {formState.attachments?.[0]?.name || 'Current Attachment'}
                      </a>
                      <button
                        type="button"
                        onClick={() => setFormState({ ...formState, attachmentUrl: '', attachments: [] })}
                        className="text-xs font-bold text-red-500 hover:underline px-2 py-1"
                      >
                        Remove
                      </button>
                    </div>
                  )}

                  <div className="flex items-center gap-3 flex-wrap">
                    <label className={`px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold flex items-center gap-2 ${uploadingFile ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}>
                      <Upload size={16} />
                      {uploadingFile ? 'Uploading...' : (formState.id ? 'Choose New File' : 'Choose File')}
                      <input
                        type="file"
                        className="hidden"
                        disabled={uploadingFile}
                        accept={HOMEWORK_ACCEPT}
                        onChange={handleAttachmentSelect}
                      />
                    </label>
                    <span className="text-sm text-slate-600 dark:text-slate-300 font-medium truncate max-w-[200px]">
                      {uploadingFile ? 'Uploading file...' : (formState.attachment ? formState.attachment.name : 'No file chosen')}
                    </span>
                    {formState.attachment && !uploadingFile && (
                      <button
                        type="button"
                        onClick={() => setFormState({ ...formState, attachment: null, attachmentUrl: '', attachments: [] })}
                        className="p-1 hover:bg-red-50 text-red-500 rounded-lg transition-colors"
                        aria-label="Remove attachment"
                      >
                        <X size={16} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="p-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="px-5 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || uploadingFile}
                  className="px-5 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-xl font-bold shadow-md shadow-primary-600/10 transition-colors disabled:opacity-50"
                >
                  {uploadingFile ? 'Uploading File...' : saving ? 'Saving...' : (formState.id ? 'Save Changes' : 'Create Assignment')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={showDeleteModal}
        onClose={() => {
          if (!deleting) {
            setShowDeleteModal(false);
            setDeletingId(null);
          }
        }}
        onConfirm={handleDelete}
        title="Delete Homework"
        message="Are you sure you want to delete this homework assignment? All associated student submission records will be permanently removed."
        confirmText={deleting ? 'Deleting...' : 'Delete Assignment'}
        type="danger"
      />
    </div>
  );
}
