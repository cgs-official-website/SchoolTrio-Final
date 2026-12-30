import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { LuPlus, LuCalendar, LuClock, LuCircleCheck, LuCircleX, LuFolderDown, LuX, LuDownload, LuUser, LuUsers, LuFilter, LuPencil, LuTrash2 } from 'react-icons/lu';
import { useAuth } from '../../context/AuthContext';
import { leavesApi } from '../../api/leaves';
import { uploadFileToCloudinaryOrFirebase } from '../../utils/cloudinary';
import toast from 'react-hot-toast';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { notifyDataChanged } from '../../utils/liveData';
import usePermissions from '../../hooks/usePermissions';
import CancelLeaveModal from '../../components/CancelLeaveModal';
import RejectLeaveModal from '../../components/RejectLeaveModal';
import ExpandableReasonText from '../../components/ExpandableReasonText';
import { getLeaveStatusMeta, applyCancelledLeaveUpdate } from '../../utils/leaveStatus';
import { formatDate } from '../../utils/dateUtils';
import { formatDecisionAttribution, validateLeaveReason } from '../../utils/leaveReason';
import { downloadAttachment } from '../../utils/fileDownload';

export default function LeaveRequests() {
  const { userProfile, currentUser } = useAuth();
  const schoolId = userProfile?.schoolId;
  const { canCreate, canEdit, canDelete } = usePermissions();
  const hasCreatePermission = canCreate('leaves'); // apply for own leave
  const hasEditPermission = canEdit('leaves'); // approve / reject student leave + edit own pending leave
  const hasDeletePermission = canDelete('leaves'); // delete own pending leave

  const [leaves, setLeaves] = useState([]);
  const [classLeaves, setClassLeaves] = useState([]);
  const [classInfo, setClassInfo] = useState([]);
  const [reviewingId, setReviewingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('my');
  // Class filter for teachers who are class teacher of more than one class/section ('all' | class/section id)
  const [classFilter, setClassFilter] = useState('all');
  const [showModal, setShowModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [editingLeave, setEditingLeave] = useState(null); // leave being edited (null = creating new)
  const [deletingId, setDeletingId] = useState(null);
  const [cancelModal, setCancelModal] = useState({
    isOpen: false,
    leave: null,
    reason: '',
    submitting: false
  });
  const [rejectModal, setRejectModal] = useState({
    isOpen: false,
    leave: null,
    reason: '',
    submitting: false
  });

  // Form Fields
  const [selectedFile, setSelectedFile] = useState(null);
  const [formData, setFormData] = useState({
    leaveType: 'annual',
    customType: '',
    startDate: '',
    endDate: '',
    reason: ''
  });

  const fetchSeqRef = useRef(0);

  const fetchMyLeaves = useCallback(async () => {
    if (!schoolId) return;
    const seq = ++fetchSeqRef.current;
    try {
      setLoading(true);
      const res = await leavesApi.getMyLeaves({ limit: 100 });
      if (seq !== fetchSeqRef.current) return;
      if (res && res.success && Array.isArray(res.data)) {
        setLeaves(res.data);
      } else {
        setLeaves([]);
      }
    } catch (error) {
      if (seq !== fetchSeqRef.current) return;
      console.error('Failed to load leave requests:', error);
      toast.error('Failed to load leave requests.');
      setLeaves([]);
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [schoolId]);

  // Student leave requests of the class this teacher is class teacher of (read-only)
  const fetchClassLeaves = useCallback(async () => {
    if (!schoolId) return;
    try {
      const res = await leavesApi.getMyClassStudentLeaves({ limit: 500 });
      if (res && res.success && Array.isArray(res.data)) {
        setClassLeaves(res.data);
        setClassInfo(Array.isArray(res.classes) ? res.classes : []);
      } else {
        setClassLeaves([]);
        setClassInfo([]);
      }
    } catch (error) {
      console.error('Failed to load class student leave requests:', error);
      setClassLeaves([]);
      setClassInfo([]);
    }
  }, [schoolId]);

  useEffect(() => {
    fetchMyLeaves();
  }, [fetchMyLeaves]);

  useEffect(() => {
    fetchClassLeaves();
  }, [fetchClassLeaves]);

  // Live data synchronization for staff leave requests
  useLiveDataRefresh(fetchMyLeaves, [fetchMyLeaves], ['leaves', 'leave']);
  useLiveDataRefresh(fetchClassLeaves, [fetchClassLeaves], ['leaves', 'leave']);

  // Filtered student leaves for the selected class / section
  const filteredClassLeaves = useMemo(() => {
    if (classFilter === 'all') return classLeaves;
    const target = classInfo.find(c => c.id === classFilter);
    if (!target) return classLeaves;
    return classLeaves.filter(l => (
      target.sectionId
        ? l.sectionId === target.sectionId
        : l.classId === (target.classId || target.id)
    ));
  }, [classLeaves, classInfo, classFilter]);

  // Reset the filter if the selected class disappears after a refresh
  useEffect(() => {
    if (classFilter !== 'all' && !classInfo.some(c => c.id === classFilter)) {
      setClassFilter('all');
    }
  }, [classInfo, classFilter]);

  const PRETTY_LEAVE_TYPES = {
    annual: 'Annual Leave',
    sick: 'Sick Leave',
    maternity: 'Maternity Leave',
    paternity: 'Paternity Leave'
  };

  // Open the same modal pre-filled with an existing PENDING leave
  const handleOpenEdit = (leave) => {
    if (!hasEditPermission || leave.status !== 'Pending') return;
    const key = Object.keys(PRETTY_LEAVE_TYPES).find(k => PRETTY_LEAVE_TYPES[k] === leave.leaveType);
    setEditingLeave(leave);
    setFormData({
      leaveType: key || 'others',
      customType: key ? '' : (leave.leaveType || ''),
      startDate: String(leave.startDate || '').slice(0, 10),
      endDate: String(leave.endDate || '').slice(0, 10),
      reason: leave.reason || ''
    });
    setSelectedFile(null);
    setShowModal(true);
  };

  const handleDeleteLeave = async (leave) => {
    if (!hasDeletePermission || leave.status !== 'Pending') return;
    if (!window.confirm('Delete this leave request? This cannot be undone.')) return;
    setDeletingId(leave.id);
    try {
      await leavesApi.deleteMyLeave(leave.id);
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      toast.success('Leave request deleted successfully!');
      await fetchMyLeaves();
    } catch (error) {
      console.error(error);
      toast.error(error?.message || 'Failed to delete leave request.');
      await fetchMyLeaves();
    } finally {
      setDeletingId(null);
    }
  };

  const todayDateStr = useMemo(() => {
    const timeZone = userProfile?.schoolTimezone || 'Asia/Kolkata';
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    } catch {
      return new Intl.DateTimeFormat('en-CA', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    }
  }, [userProfile?.schoolTimezone]);

  const handleOpenCancelModal = (leave) => {
    setCancelModal({
      isOpen: true,
      leave,
      reason: '',
      submitting: false
    });
  };

  const handleConfirmCancel = async (validatedReason) => {
    if (!cancelModal.leave || cancelModal.submitting) return;
    const validation = validateLeaveReason(validatedReason ?? cancelModal.reason);
    if (!validation.valid) {
      toast.error(validation.error);
      return;
    }
    const targetLeave = cancelModal.leave;
    const trimmedReason = validation.trimmed;

    setCancelModal(prev => ({ ...prev, submitting: true }));
    try {
      const res = await leavesApi.cancelMyLeave(targetLeave.id, { cancelReason: trimmedReason });
      setLeaves(prev => applyCancelledLeaveUpdate(prev, targetLeave.id, res?.data, trimmedReason));
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      toast.success('Leave request cancelled successfully!');
      setCancelModal({ isOpen: false, leave: null, reason: '', submitting: false });
      await fetchMyLeaves();
    } catch (error) {
      console.error(error);
      const message = error?.data?.message || error?.message || 'Failed to cancel leave request.';
      toast.error(message);
      setCancelModal(prev => ({ ...prev, submitting: false }));
      await fetchMyLeaves();
    }
  };

  const handleOpenModal = () => {
    if (!hasCreatePermission) return;
    setEditingLeave(null);
    setFormData({
      leaveType: 'annual',
      customType: '',
      startDate: '',
      endDate: '',
      reason: ''
    });
    setSelectedFile(null);
    setShowModal(true);
  };

  // Past dates are blocked; an edit may keep its original start date
  const originalStartDate = String(editingLeave?.startDate || '').slice(0, 10);
  const minStartDate = originalStartDate && originalStartDate < todayDateStr ? originalStartDate : todayDateStr;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.startDate || !formData.endDate || !formData.reason) {
      toast.error("Please fill in all required fields.");
      return;
    }

    if (formData.startDate < minStartDate) {
      toast.error('Leave cannot be applied for a past date.');
      return;
    }

    if (formData.endDate < formData.startDate) {
      toast.error('Start date cannot be after end date.');
      return;
    }

    if (formData.leaveType === 'others' && !formData.customType) {
      toast.error("Please specify your custom leave type.");
      return;
    }

    setSubmitting(true);
    try {
      let finalLeaveType = formData.leaveType;
      if (formData.leaveType === 'others') {
        finalLeaveType = formData.customType;
      } else {
        // Pretty capitalize the type
        const prettyTypes = {
          annual: 'Annual Leave',
          sick: 'Sick Leave',
          maternity: 'Maternity Leave',
          paternity: 'Paternity Leave'
        };
        finalLeaveType = prettyTypes[formData.leaveType] || formData.leaveType;
      }

      let docInfo = null;
      if (selectedFile) {
        const storagePath = `schools/${schoolId}/leaves/${currentUser?.uid || 'staff'}_${Date.now()}_${selectedFile.name}`;
        const uploadUrl = await uploadFileToCloudinaryOrFirebase(selectedFile, schoolId, storagePath);
        docInfo = {
          name: selectedFile.name,
          size: selectedFile.size > 1024 * 1024 ? (selectedFile.size / (1024 * 1024)).toFixed(1) + ' MB' : (selectedFile.size / 1024).toFixed(0) + ' KB',
          url: uploadUrl
        };
      }

      const payload = {
        leaveType: finalLeaveType,
        customLeaveType: formData.leaveType === 'others' ? formData.customType : undefined,
        startDate: formData.startDate,
        endDate: formData.endDate,
        reason: formData.reason,
        supportingDoc: docInfo
      };

      if (editingLeave) {
        // Keep the existing attachment unless a new file was chosen
        if (!docInfo) delete payload.supportingDoc;
        await leavesApi.updateMyLeave(editingLeave.id, payload);
      } else {
        await leavesApi.createMyLeave(payload);
      }
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      toast.success(editingLeave ? "Leave request updated successfully!" : "Leave request submitted successfully!");
      setEditingLeave(null);
      setShowModal(false);
      await fetchMyLeaves();
    } catch (error) {
      console.error(error);
      const message = error?.message || 'Failed to submit leave request.';
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  // Approve / Reject a student's leave (first reviewer - teacher or admin - decides for everyone)
  const handleReviewStudentLeave = async (leaveId, newStatus, remarks = null) => {
    if (!hasEditPermission) return;
    setReviewingId(leaveId);
    try {
      await leavesApi.updateClassStudentLeaveStatus(leaveId, {
        status: newStatus,
        ...(remarks ? { remarks } : {})
      });
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      toast.success(`Leave request ${newStatus.toLowerCase()} successfully!`);
    } catch (error) {
      console.error(error);
      const message = error?.data?.message || error?.message || `Failed to ${newStatus.toLowerCase()} leave request.`;
      toast.error(message);
    } finally {
      setReviewingId(null);
      await fetchClassLeaves();
    }
  };

  const handleOpenStudentRejectModal = (leave) => {
    if (!hasEditPermission) return;
    setRejectModal({
      isOpen: true,
      leave,
      reason: '',
      submitting: false
    });
  };

  const handleConfirmStudentReject = async (validatedReason) => {
    if (!rejectModal.leave || rejectModal.submitting) return;
    const validation = validateLeaveReason(validatedReason ?? rejectModal.reason);
    if (!validation.valid) {
      toast.error(validation.error);
      return;
    }
    const targetLeave = rejectModal.leave;
    setRejectModal(prev => ({ ...prev, submitting: true }));
    setReviewingId(targetLeave.id);
    try {
      await leavesApi.updateClassStudentLeaveStatus(targetLeave.id, {
        status: 'Rejected',
        remarks: validation.trimmed
      });
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      toast.success('Leave request rejected successfully!');
      setRejectModal({ isOpen: false, leave: null, reason: '', submitting: false });
      await fetchClassLeaves();
    } catch (error) {
      console.error(error);
      const message = error?.data?.message || error?.message || 'Failed to reject leave request.';
      toast.error(message);
      setRejectModal(prev => ({ ...prev, submitting: false }));
      await fetchClassLeaves();
    } finally {
      setReviewingId(null);
    }
  };

  const getStatusBadge = (status) => {
    const meta = getLeaveStatusMeta(status);
    const icon = meta.key === 'approved'
      ? <LuCircleCheck size={14} />
      : meta.key === 'pending'
        ? <LuClock size={14} />
        : <LuCircleX size={14} />;
    return (
      <span className={`flex items-center gap-1.5 px-3 py-1 ${meta.pillClass} rounded-full text-xs font-bold`}>
        {icon} {meta.label}
      </span>
    );
  };

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto h-full flex flex-col min-w-0 w-full">
      {/* Header */}
      <div className="mb-8 shrink-0 flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 min-w-0">
        <div className="min-w-0">
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">Leave Requests</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Apply for leaves and track your approval status.</p>
        </div>
        {hasCreatePermission && (
          <button
            onClick={handleOpenModal}
            className="px-6 py-2.5 bg-primary-600 text-white font-bold rounded-xl hover:bg-primary-700 transition-colors flex items-center gap-2 shrink-0"
          >
            <LuPlus size={18} /> Request Leave
          </button>
        )}
      </div>

      {/* Unified Leave Requests Card with Tabs */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col flex-1 min-h-[320px] min-w-0 overflow-hidden">
        <div className="flex items-end justify-between border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 px-6 pt-4 shrink-0 overflow-x-auto min-w-0">
          <div className="flex">
            <button
              type="button"
              onClick={() => setActiveTab('my')}
              className={`px-6 py-3 font-bold text-sm border-b-2 transition-colors flex items-center gap-2 whitespace-nowrap ${activeTab === 'my' ? 'border-primary-600 text-primary-700 bg-white dark:bg-slate-900' : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/50'}`}
            >
              <LuUser size={18} /> My Leave Request
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('class')}
              className={`px-6 py-3 font-bold text-sm border-b-2 transition-colors flex items-center gap-2 whitespace-nowrap ${activeTab === 'class' ? 'border-primary-600 text-primary-700 bg-white dark:bg-slate-900' : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/50'}`}
            >
              <LuUsers size={18} /> My Class Student Leave Requests
            </button>
          </div>
          <span className="hidden sm:block pb-3 text-xs text-slate-400 dark:text-slate-300 font-semibold whitespace-nowrap">
            {activeTab === 'my' ? leaves.length : filteredClassLeaves.length} Applications
          </span>
        </div>

        <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-6">
          {activeTab === 'class' && classInfo.length > 1 && (
            <div className="flex flex-wrap items-center gap-3 mb-4">
              <div className="relative">
                <LuFilter size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300 pointer-events-none" />
                <select
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                  aria-label="Filter by class"
                  className="pl-8 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-primary-500 focus:outline-none cursor-pointer"
                >
                  <option value="all">All My Classes ({classLeaves.length})</option>
                  {classInfo.map(c => {
                    const count = classLeaves.filter(l => (c.sectionId ? l.sectionId === c.sectionId : l.classId === (c.classId || c.id))).length;
                    return <option key={c.id} value={c.id}>{c.name} ({count})</option>;
                  })}
                </select>
              </div>
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                {classFilter === 'all' ? `Students of ${classInfo.length} classes` : `Students of ${classInfo.find(c => c.id === classFilter)?.name || ''}`}
              </p>
            </div>
          )}
          {activeTab === 'class' && classInfo.length === 1 && (
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-4">
              Students of {classInfo[0].name}
            </p>
          )}
          {activeTab === 'my' ? (
            loading ? (
              <div className="flex justify-center items-center py-12">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 min-w-0">
                {leaves.map(leave => (
                  <div key={leave.id} className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-700 hover:border-primary-350 hover:shadow-md transition-all flex flex-col justify-between min-w-0 max-w-full overflow-hidden">
                    <div className="min-w-0">
                      <div className="flex flex-wrap justify-between items-start mb-4 gap-2 min-w-0">
                        <span className="px-3 py-1 bg-primary-50 text-primary-700 rounded-lg text-xs font-extrabold uppercase tracking-wide max-w-full truncate">
                          {leave.leaveType}
                        </span>
                        {getStatusBadge(leave.status)}
                      </div>

                      <div className="space-y-2 mb-4 min-w-0">
                        <p className="text-xs font-bold text-slate-400 dark:text-slate-300 flex items-center gap-2">
                          <LuCalendar size={14} className="text-slate-400 dark:text-slate-300 shrink-0" />
                          {new Date(leave.startDate).toLocaleDateString('en-GB')} — {new Date(leave.endDate).toLocaleDateString('en-GB')}
                        </p>
                        <ExpandableReasonText
                          rawText={leave.reason || ''}
                          clampClass="line-clamp-3"
                          className="text-sm font-semibold text-slate-800 dark:text-slate-100 leading-relaxed"
                          toggleClass="text-xs font-bold text-primary-600 dark:text-primary-400 underline underline-offset-2 mt-1"
                        >
                          "{leave.reason}"
                        </ExpandableReasonText>
                      </div>
                    </div>

                    {leave.supportingDoc && (
                      <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
                        <div className="flex items-center gap-1 overflow-hidden mr-2">
                          <span className="truncate max-w-[120px]">{leave.supportingDoc.name}</span>
                          <span className="text-slate-400 dark:text-slate-300 shrink-0">({leave.supportingDoc.size})</span>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await downloadAttachment(leave.supportingDoc);
                            } catch (err) {
                              toast.error(err?.message || 'Document URL is invalid or not available.');
                            }
                          }}
                          className="text-primary-600 hover:text-primary-800 font-bold hover:underline flex items-center gap-0.5 shrink-0 cursor-pointer"
                        >
                          <LuDownload size={12} />
                          Download
                        </button>
                      </div>
                    )}

                    {leave.status === 'Pending' && (hasEditPermission || hasDeletePermission) && (
                      <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                        {hasEditPermission && (
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(leave)}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-primary-700 bg-primary-50 hover:bg-primary-100 transition-colors"
                          >
                            <LuPencil size={13} /> Edit
                          </button>
                        )}
                        {hasDeletePermission && (
                          <button
                            type="button"
                            onClick={() => handleDeleteLeave(leave)}
                            disabled={deletingId === leave.id}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 transition-colors disabled:opacity-60"
                          >
                            <LuTrash2 size={13} /> {deletingId === leave.id ? 'Deleting...' : 'Delete'}
                          </button>
                        )}
                      </div>
                    )}

                    {leave.status === 'Approved' && (
                      <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
                        {String(leave.startDate || '').slice(0, 10) > todayDateStr && hasEditPermission ? (
                          <button
                            type="button"
                            onClick={() => handleOpenCancelModal(leave)}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 transition-colors"
                          >
                            <LuCircleX size={13} /> Cancel Leave
                          </button>
                        ) : (
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            Contact admin to cancel this leave.
                          </p>
                        )}
                      </div>
                    )}

                    {leave.status === 'Rejected' && (
                      <div className="pt-3 mt-3 border-t border-red-100 dark:border-red-900/40 bg-red-50/70 dark:bg-red-900/20 rounded-xl p-3 space-y-1 min-w-0 max-w-full overflow-hidden">
                        <ExpandableReasonText
                          rawText={leave.reviewRemarks || ''}
                          clampClass="line-clamp-4"
                          className="text-xs font-bold text-red-800 dark:text-red-200 leading-relaxed"
                          toggleClass="text-[11px] font-bold text-red-700 dark:text-red-300 underline underline-offset-2 mt-1"
                        >
                          Rejected: {leave.reviewRemarks || 'No reason provided'}
                        </ExpandableReasonText>
                        {formatDecisionAttribution(leave.reviewedByName, leave.reviewedAt) && (
                          <p className="text-[11px] font-medium text-red-700 dark:text-red-300 break-words min-w-0">
                            By {formatDecisionAttribution(leave.reviewedByName, leave.reviewedAt)}
                          </p>
                        )}
                      </div>
                    )}

                    {leave.status === 'Cancelled' && (
                      <div className="pt-3 mt-3 border-t border-amber-100 dark:border-amber-900/40 bg-amber-50/70 dark:bg-amber-900/20 rounded-xl p-3 space-y-1 min-w-0 max-w-full overflow-hidden">
                        <ExpandableReasonText
                          rawText={leave.cancelReason || ''}
                          clampClass="line-clamp-4"
                          className="text-xs font-bold text-amber-900 dark:text-amber-200 leading-relaxed"
                          toggleClass="text-[11px] font-bold text-amber-800 dark:text-amber-300 underline underline-offset-2 mt-1"
                        >
                          Cancelled: {leave.cancelReason || 'No reason provided'}
                        </ExpandableReasonText>
                        {formatDecisionAttribution(leave.cancelledByName, leave.cancelledAt) && (
                          <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300 break-words min-w-0">
                            By {formatDecisionAttribution(leave.cancelledByName, leave.cancelledAt)}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {leaves.length === 0 && (
                  <div className="col-span-full text-center py-12 text-slate-500 dark:text-slate-400">
                    <LuCalendar size={48} className="mx-auto mb-4 text-slate-300" />
                    <p className="text-lg font-medium text-slate-700 dark:text-slate-200">No leave requests submitted yet.</p>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 min-w-0">
              {filteredClassLeaves.map(leave => (
                <div key={leave.id} className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-700 hover:border-primary-350 hover:shadow-md transition-all flex flex-col justify-between min-w-0 max-w-full overflow-hidden">
                  <div className="min-w-0">
                    <div className="flex flex-wrap justify-between items-start mb-3 gap-2 min-w-0">
                      <span className="px-3 py-1 bg-primary-50 text-primary-700 rounded-lg text-xs font-extrabold uppercase tracking-wide max-w-full truncate">
                        {leave.leaveType}
                      </span>
                      {getStatusBadge(leave.status)}
                    </div>

                    <div className="mb-3 min-w-0">
                      <p className="text-sm font-extrabold text-slate-900 dark:text-white break-words">{leave.applicantName}</p>
                      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 break-words">
                        {[leave.className && (leave.sectionName ? `${leave.className} - ${leave.sectionName}` : leave.className), leave.admissionNumber].filter(Boolean).join(' • ')}
                      </p>
                    </div>

                    <div className="space-y-2 mb-4 min-w-0">
                      <p className="text-xs font-bold text-slate-400 dark:text-slate-300 flex items-center gap-2">
                        <LuCalendar size={14} className="text-slate-400 dark:text-slate-300 shrink-0" />
                        {new Date(leave.startDate).toLocaleDateString('en-GB')} — {new Date(leave.endDate).toLocaleDateString('en-GB')}
                      </p>
                      <ExpandableReasonText
                        rawText={leave.reason || ''}
                        clampClass="line-clamp-3"
                        className="text-sm font-semibold text-slate-800 dark:text-slate-100 leading-relaxed"
                        toggleClass="text-xs font-bold text-primary-600 dark:text-primary-400 underline underline-offset-2 mt-1"
                      >
                        "{leave.reason}"
                      </ExpandableReasonText>
                    </div>
                  </div>

                  {hasEditPermission && leave.status === 'Pending' && (
                    <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center gap-3 mb-1">
                      <button
                        type="button"
                        disabled={reviewingId === leave.id}
                        onClick={() => handleReviewStudentLeave(leave.id, 'Approved')}
                        className="flex-1 px-3 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={reviewingId === leave.id}
                        onClick={() => handleOpenStudentRejectModal(leave)}
                        className="flex-1 px-3 py-2 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </div>
                  )}

                  {leave.status === 'Rejected' && (
                    <div className="pt-3 mt-3 border-t border-red-100 dark:border-red-900/40 bg-red-50/70 dark:bg-red-900/20 rounded-xl p-3 space-y-1 mb-2 min-w-0 max-w-full overflow-hidden">
                      <ExpandableReasonText
                        rawText={leave.reviewRemarks || ''}
                        clampClass="line-clamp-4"
                        className="text-xs font-bold text-red-800 dark:text-red-200 leading-relaxed"
                        toggleClass="text-[11px] font-bold text-red-700 dark:text-red-300 underline underline-offset-2 mt-1"
                      >
                        Rejected: {leave.reviewRemarks || 'No reason provided'}
                      </ExpandableReasonText>
                      {formatDecisionAttribution(leave.reviewedByName, leave.reviewedAt) && (
                        <p className="text-[11px] font-medium text-red-700 dark:text-red-300 break-words min-w-0">
                          By {formatDecisionAttribution(leave.reviewedByName, leave.reviewedAt)}
                        </p>
                      )}
                    </div>
                  )}

                  {leave.status === 'Cancelled' && (
                    <div className="pt-3 mt-3 border-t border-amber-100 dark:border-amber-900/40 bg-amber-50/70 dark:bg-amber-900/20 rounded-xl p-3 space-y-1 mb-2 min-w-0 max-w-full overflow-hidden">
                      <ExpandableReasonText
                        rawText={leave.cancelReason || ''}
                        clampClass="line-clamp-4"
                        className="text-xs font-bold text-amber-900 dark:text-amber-200 leading-relaxed"
                        toggleClass="text-[11px] font-bold text-amber-800 dark:text-amber-300 underline underline-offset-2 mt-1"
                      >
                        Cancelled: {leave.cancelReason || 'No reason provided'}
                      </ExpandableReasonText>
                      {formatDecisionAttribution(leave.cancelledByName, leave.cancelledAt) && (
                        <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300 break-words min-w-0">
                          By {formatDecisionAttribution(leave.cancelledByName, leave.cancelledAt)}
                        </p>
                      )}
                    </div>
                  )}

                  {leave.supportingDoc && leave.supportingDoc.url && (
                    <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
                      <span className="truncate max-w-[120px] mr-2">{leave.supportingDoc.name}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await downloadAttachment(leave.supportingDoc);
                          } catch (err) {
                            toast.error(err?.message || 'Document URL is invalid or not available.');
                          }
                        }}
                        className="text-primary-600 hover:text-primary-800 font-bold hover:underline flex items-center gap-0.5 shrink-0 cursor-pointer"
                      >
                        <LuDownload size={12} />
                        Download
                      </button>
                    </div>
                  )}
                </div>
              ))}


              {filteredClassLeaves.length === 0 && (
                <div className="col-span-full text-center py-12 text-slate-500 dark:text-slate-400">
                  <LuUsers size={48} className="mx-auto mb-4 text-slate-300" />
                  <p className="text-lg font-medium text-slate-700 dark:text-slate-200">
                    {classInfo.length === 0 ? 'You are not assigned as a class teacher.' : (classFilter === 'all' ? 'No student leave requests for your class yet.' : 'No student leave requests for this class yet.')}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Request Leave Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[999] flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmit}
            className="bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full shadow-2xl border border-slate-100 dark:border-slate-800 overflow-hidden transform transition-all flex flex-col max-h-[90vh]"
          >
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">{editingLeave ? 'Edit Leave Request' : 'Request Leave'}</h3>
              <button
                type="button"
                onClick={() => { setShowModal(false); setEditingLeave(null); }}
                className="p-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 rounded-xl transition-colors"
              >
                <LuX size={20} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto custom-scrollbar flex-1 space-y-4">
              <div>
                <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">Leave Type</label>
                <select
                  value={formData.leaveType}
                  onChange={(e) => setFormData({ ...formData, leaveType: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:outline-none text-sm font-medium"
                >
                  <option value="annual" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Annual Leave</option>
                  <option value="sick" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Sick Leave</option>
                  <option value="maternity" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Maternity Leave</option>
                  <option value="paternity" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Paternity Leave</option>
                  <option value="others" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Others</option>
                </select>
              </div>

              {formData.leaveType === 'others' && (
                <div>
                  <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">Specify Leave Type</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Training / Bereavement"
                    value={formData.customType}
                    onChange={(e) => setFormData({ ...formData, customType: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-primary-500 focus:outline-none text-sm font-medium"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">Start Date</label>
                  <input
                    type="date"
                    required
                    min={minStartDate}
                    value={formData.startDate}
                    onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:outline-none text-sm font-medium"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">End Date</label>
                  <input
                    type="date"
                    required
                    min={formData.startDate || minStartDate}
                    value={formData.endDate}
                    onChange={(e) => setFormData({ ...formData, endDate: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:outline-none text-sm font-medium"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">Reason for Leave</label>
                <textarea
                  required
                  rows="3"
                  placeholder="Explain why you are requesting leave..."
                  value={formData.reason}
                  onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-primary-500 focus:outline-none text-sm font-medium"
                />
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">Supporting Document (Optional)</label>
                <div className="mt-1 flex justify-center px-6 pt-5 pb-6 border-2 border-slate-200 dark:border-slate-700 border-dashed rounded-2xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer relative group">
                  <div className="space-y-1 text-center">
                    <LuFolderDown className="mx-auto h-12 w-12 text-slate-400 dark:text-slate-300 group-hover:text-primary-500 transition-colors" />
                    <div className="flex text-sm text-slate-600 dark:text-slate-300 justify-center">
                      <label className="relative cursor-pointer bg-white dark:bg-slate-900 rounded-md font-bold text-primary-600 hover:text-primary-700 focus-within:outline-none">
                        <span>{selectedFile ? 'Change file' : 'Select a file'}</span>
                        <input
                          type="file"
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files[0];
                            if (file) {
                              if (file.size > 3145728 && !file.type.startsWith('audio/')) {
                                toast.error(`File "${file.name}" exceeds the 3MB size limit.`);
                                e.target.value = '';
                                return;
                              }
                              setSelectedFile(file);
                            }
                          }}
                        />
                      </label>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">PDF, PNG, JPG up to 3MB</p>
                    {editingLeave?.supportingDoc && !selectedFile && (
                      <p className="mt-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Current attachment: {editingLeave.supportingDoc.name} (choose a file to replace it)
                      </p>
                    )}
                    {selectedFile && (
                      <div className="mt-2 p-2 bg-slate-100/80 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-between gap-3">
                        <span className="truncate max-w-[200px]">{selectedFile.name}</span>
                        <span className="text-slate-500 dark:text-slate-400 shrink-0">({selectedFile.size > 1024 * 1024 ? (selectedFile.size / (1024 * 1024)).toFixed(1) + ' MB' : (selectedFile.size / 1024).toFixed(0) + ' KB'})</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="p-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex items-center justify-end gap-3 shrink-0">
              <button
                type="button"
                onClick={() => { setShowModal(false); setEditingLeave(null); }}
                className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 rounded-xl text-sm font-bold text-slate-700 dark:text-slate-200 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-sm font-bold shadow-sm transition-colors disabled:opacity-50"
              >
                {submitting ? (editingLeave ? 'Saving...' : 'Submitting...') : (editingLeave ? 'Save Changes' : 'Submit Request')}
              </button>
            </div>
          </form>
        </div>
      )}

      <CancelLeaveModal
        isOpen={cancelModal.isOpen}
        onBack={() => {
          if (!cancelModal.submitting) {
            setCancelModal({ isOpen: false, leave: null, reason: '', submitting: false });
          }
        }}
        onConfirm={handleConfirmCancel}
        reason={cancelModal.reason}
        onReasonChange={(val) => setCancelModal(prev => ({ ...prev, reason: val }))}
        submitting={cancelModal.submitting}
        summary={cancelModal.leave ? `Cancel your approved leave (${formatDate(cancelModal.leave.startDate)} — ${formatDate(cancelModal.leave.endDate)})? Any linked substitution assignments will also be cancelled.` : ''}
      />
      <RejectLeaveModal
        isOpen={rejectModal.isOpen}
        onBack={() => {
          if (!rejectModal.submitting) {
            setRejectModal({ isOpen: false, leave: null, reason: '', submitting: false });
          }
        }}
        onConfirm={handleConfirmStudentReject}
        reason={rejectModal.reason}
        onReasonChange={(val) => setRejectModal(prev => ({ ...prev, reason: val }))}
        submitting={rejectModal.submitting}
        summary={rejectModal.leave ? `Reject leave request from ${rejectModal.leave.applicantName} (${formatDate(rejectModal.leave.startDate)} — ${formatDate(rejectModal.leave.endDate)})?` : ''}
      />
    </div>
  );
}
