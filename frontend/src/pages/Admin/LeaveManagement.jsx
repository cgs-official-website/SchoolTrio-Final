import React, { useState, useEffect, useCallback, useRef } from 'react';
import { LuCheck, LuX, LuCalendar, LuUser, LuClock, LuDownload, LuFileText, LuInbox, LuTrash2, LuUsers } from 'react-icons/lu';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationContext';
import { leavesApi } from '../../api/leaves';
import toast from 'react-hot-toast';
import usePermissions from '../../hooks/usePermissions';
import ConfirmModal from '../../components/ConfirmModal';
import CancelLeaveModal from '../../components/CancelLeaveModal';
import RejectLeaveModal from '../../components/RejectLeaveModal';
import ExpandableReasonText from '../../components/ExpandableReasonText';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { notifyDataChanged } from '../../utils/liveData';
import { getLeaveStatusMeta, applyCancelledLeaveUpdate } from '../../utils/leaveStatus';
import { formatDate } from '../../utils/dateUtils';
import { formatDecisionAttribution, validateLeaveReason } from '../../utils/leaveReason';

export default function LeaveManagement() {
  const { userProfile } = useAuth();
  const schoolId = userProfile?.schoolId;
  const { refreshModuleBadge } = useNotifications() || {};
  const { canEdit, canDelete } = usePermissions();
  const hasEditPermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canEdit('leaves');
  const hasDeletePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canDelete('leaves');

  const [leaves, setLeaves] = useState([]);
  const [loading, setLoading] = useState(true);
  const [applicantTab, setApplicantTab] = useState('teacher');
  const [activeTab, setActiveTab] = useState('pending');
  const [historyStatusFilter, setHistoryStatusFilter] = useState('all');
  const [selectedLeave, setSelectedLeave] = useState(null);
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    leaveId: null,
    actionType: 'status',
    newStatus: '',
    title: '',
    message: ''
  });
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
  const [approvingId, setApprovingId] = useState(null);

  const fetchSeqRef = useRef(0);

  const fetchLeaves = useCallback(async (opts = {}) => {
    if (!schoolId) return;
    const seq = ++fetchSeqRef.current;
    try {
      if (!opts?.silent) {
        setLoading(true);
      }
      const res = await leavesApi.listLeaves({ limit: 500 });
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
      if (seq === fetchSeqRef.current && !opts?.silent) {
        setLoading(false);
      }
    }
  }, [schoolId]);

  useEffect(() => {
    fetchLeaves();
  }, [fetchLeaves]);

  // Live data synchronization for leave applications and approvals
  const handleLiveRefresh = useCallback(() => {
    fetchLeaves({ silent: true });
  }, [fetchLeaves]);
  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], ['leaves', 'leave']);

  const handleApproveLeave = async (leaveId) => {
    if (!hasEditPermission) {
      toast.error("You do not have permission to approve/reject leave requests.");
      return;
    }
    if (!leaveId || approvingId) return;
    setApprovingId(leaveId);
    try {
      const res = await leavesApi.updateLeaveStatus(leaveId, { status: 'Approved' });
      const updated = res?.data;
      setLeaves(prev => prev.map(l => l.id === leaveId ? { ...l, ...(updated || {}), status: 'Approved' } : l));
      await refreshModuleBadge?.('leaves');
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      notifyDataChanged('notifications');
      toast.success('Leave request approved successfully!');
      setSelectedLeave(null);
      await fetchLeaves({ silent: true });
    } catch (error) {
      console.error(error);
      const message = error?.data?.message || error?.message || 'Failed to approve leave request.';
      toast.error(message);
      await fetchLeaves({ silent: true });
    } finally {
      setApprovingId(null);
    }
  };

  const handleOpenRejectModal = (leave) => {
    if (!hasEditPermission) {
      toast.error("You do not have permission to approve/reject leave requests.");
      return;
    }
    setRejectModal({
      isOpen: true,
      leave,
      reason: '',
      submitting: false
    });
  };

  const handleConfirmReject = async (validatedReason) => {
    if (!rejectModal.leave || rejectModal.submitting) return;
    const validation = validateLeaveReason(validatedReason ?? rejectModal.reason);
    if (!validation.valid) {
      toast.error(validation.error);
      return;
    }

    const targetLeave = rejectModal.leave;
    setRejectModal(prev => ({ ...prev, submitting: true }));
    try {
      const res = await leavesApi.updateLeaveStatus(targetLeave.id, {
        status: 'Rejected',
        remarks: validation.trimmed
      });
      const updated = res?.data;
      setLeaves(prev => prev.map(l => (
        l.id === targetLeave.id
          ? { ...l, ...(updated || {}), status: 'Rejected', reviewRemarks: updated?.reviewRemarks || validation.trimmed }
          : l
      )));
      await refreshModuleBadge?.('leaves');
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      notifyDataChanged('notifications');
      toast.success('Leave request rejected successfully!');
      setRejectModal({ isOpen: false, leave: null, reason: '', submitting: false });
      setSelectedLeave(null);
      await fetchLeaves({ silent: true });
    } catch (error) {
      console.error(error);
      const message = error?.data?.message || error?.message || 'Failed to reject leave request.';
      toast.error(message);
      setRejectModal(prev => ({ ...prev, submitting: false }));
      await fetchLeaves({ silent: true });
    }
  };

  const handleDeleteClick = (leaveId) => {
    if (!hasDeletePermission) {
      toast.error("You do not have permission to delete leave requests.");
      return;
    }
    setConfirmModal({
      isOpen: true,
      leaveId,
      actionType: 'delete',
      newStatus: '',
      title: 'Delete Leave Request',
      message: 'Are you sure you want to permanently delete this leave request? This action cannot be undone.'
    });
  };

  const handleOpenCancelModal = (leave) => {
    if (!hasEditPermission) {
      toast.error("You do not have permission to cancel leave requests.");
      return;
    }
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
      const res = await leavesApi.cancelLeave(targetLeave.id, { cancelReason: trimmedReason });
      setLeaves(prev => applyCancelledLeaveUpdate(prev, targetLeave.id, res?.data, trimmedReason));
      await refreshModuleBadge?.('leaves');
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      notifyDataChanged('notifications');
      toast.success("Leave request cancelled successfully!");
      setCancelModal({ isOpen: false, leave: null, reason: '', submitting: false });
      setSelectedLeave(null);
      await fetchLeaves({ silent: true });
    } catch (error) {
      console.error(error);
      const message = error?.data?.message || error?.message || 'Failed to cancel leave request.';
      toast.error(message);
      setCancelModal(prev => ({ ...prev, submitting: false }));
      await fetchLeaves({ silent: true });
    }
  };

  const handleConfirmAction = async () => {
    const { leaveId, actionType, newStatus } = confirmModal;
    if (!leaveId) return;

    setConfirmModal({ isOpen: false, leaveId: null, actionType: 'status', newStatus: '', title: '', message: '' });

    try {
      if (actionType === 'delete') {
        await leavesApi.deleteLeave(leaveId);
        setLeaves(prev => prev.filter(l => l.id !== leaveId));
        await refreshModuleBadge?.('leaves');
        notifyDataChanged('leaves');
        notifyDataChanged('leave');
        notifyDataChanged('notifications');
        toast.success("Leave request deleted successfully!");
      } else {
        await leavesApi.updateLeaveStatus(leaveId, { status: newStatus });
        setLeaves(prev => prev.map(l => l.id === leaveId ? { ...l, status: newStatus } : l));
        await refreshModuleBadge?.('leaves');
        notifyDataChanged('leaves');
        notifyDataChanged('leave');
        notifyDataChanged('notifications');
        toast.success(`Leave request ${newStatus.toLowerCase()} successfully!`);
      }
      setSelectedLeave(null);
      fetchLeaves({ silent: true });
    } catch (error) {
      console.error(error);
      const message = error?.data?.message || error?.message || 'Failed to process request.';
      toast.error(message);
      fetchLeaves({ silent: true });
    }
  };

  // Teacher tab also holds non-teaching staff, since the admin reviews those too.
  // Student leaves are view-only here: the class teacher approves or rejects them.
  const isStaffLeave = (leave) => leave.applicantRole === 'teacher' || leave.applicantRole === 'staff';
  const teacherLeaves = leaves.filter(isStaffLeave);
  const studentLeaves = leaves.filter(l => !isStaffLeave(l));
  const pendingLeaves = teacherLeaves.filter(l => l.status === 'Pending');
  const pastLeaves = teacherLeaves.filter(l => l.status !== 'Pending');
  const filteredPastLeaves = historyStatusFilter === 'all'
    ? pastLeaves
    : pastLeaves.filter(l => l.status === historyStatusFilter);

  const isStudentTab = applicantTab === 'student';
  const isPendingView = !isStudentTab && activeTab === 'pending';
  const isHistoryView = !isStudentTab && activeTab === 'history';
  const visibleLeaves = isStudentTab ? studentLeaves : (isPendingView ? pendingLeaves : filteredPastLeaves);
  const EmptyIcon = isPendingView ? LuInbox : LuFileText;
  const emptyMessage = isStudentTab
    ? 'No student leave requests.'
    : (isPendingView ? 'No pending leave requests.' : 'No leave request history available.');

  const tabClass = (isActive) => `px-6 py-3 font-bold text-sm border-b-2 whitespace-nowrap transition-colors flex items-center gap-2 ${isActive ? 'border-primary-600 text-primary-700 bg-white dark:bg-slate-900' : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/50'}`;

  const getRoleBadge = (role) => {
    if (role === 'teacher') {
      return <span className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded text-[11px] font-bold uppercase tracking-wider">Teacher</span>;
    }
    if (role === 'staff') {
      return <span className="px-2 py-0.5 bg-amber-50 text-amber-700 rounded text-[11px] font-bold uppercase tracking-wider">Non-Teaching</span>;
    }
    return <span className="px-2 py-0.5 bg-purple-50 text-purple-700 rounded text-[11px] font-bold uppercase tracking-wider">Student</span>;
  };

  const getStatusBadge = (status) => {
    const meta = getLeaveStatusMeta(status);
    return (
      <span className={`px-2.5 py-1 ${meta.badgeClass} rounded-lg text-xs font-bold uppercase tracking-wider`}>
        {meta.label}
      </span>
    );
  };

  const subTabClass = (isActive) => `px-4 py-2 rounded-xl text-sm font-bold whitespace-nowrap transition-colors flex items-center gap-2 ${isActive ? 'bg-primary-50 text-primary-700' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'}`;

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto h-full flex flex-col animate-fade-in-up min-w-0 w-full">
      {/* Header */}
      <div className="mb-8 shrink-0">
        <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">Leave Management</h1>
        <p className="text-slate-500 dark:text-slate-400 mt-1">Approve or reject teacher leave requests, and view student leave requests.</p>
      </div>

      {/* Main Container */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden">
        {/* Applicant Tabs */}
        <div className="flex border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 px-6 pt-4 shrink-0 overflow-x-auto w-full custom-scrollbar">
          <button type="button" onClick={() => setApplicantTab('teacher')} className={tabClass(!isStudentTab)}>
            <LuUser size={18} /> Teacher Leave Requests ({teacherLeaves.length})
          </button>
          <button type="button" onClick={() => setApplicantTab('student')} className={tabClass(isStudentTab)}>
            <LuUsers size={18} /> Student Leave Requests ({studentLeaves.length})
          </button>
        </div>

        {/* Teacher sub-tabs */}
        {!isStudentTab && (
          <div className="flex gap-2 px-6 pt-4 shrink-0 overflow-x-auto">
            <button type="button" onClick={() => setActiveTab('pending')} className={subTabClass(activeTab === 'pending')}>
              <LuClock size={16} /> Pending Requests ({pendingLeaves.length})
            </button>
            <button type="button" onClick={() => setActiveTab('history')} className={subTabClass(activeTab === 'history')}>
              <LuFileText size={16} /> History ({pastLeaves.length})
            </button>
          </div>
        )}

        {/* List Content */}
        <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-6">
          {loading ? (
            <div className="flex justify-center items-center py-12">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
            </div>
          ) : (
            <div className="space-y-4">
              {isHistoryView && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <label htmlFor="admin-leave-status-filter" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Status
                    </label>
                    <select
                      id="admin-leave-status-filter"
                      aria-label="Filter leave history by status"
                      value={historyStatusFilter}
                      onChange={(e) => setHistoryStatusFilter(e.target.value)}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold focus:ring-2 focus:ring-primary-500 focus:outline-none cursor-pointer"
                    >
                      <option value="all" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white">All ({pastLeaves.length})</option>
                      <option value="Approved" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white">Approved</option>
                      <option value="Rejected" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white">Rejected</option>
                      <option value="Cancelled" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white">Cancelled</option>
                    </select>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 min-w-0">
                {visibleLeaves.map(leave => (
                  <div
                    key={leave.id}
                    onClick={() => setSelectedLeave(leave)}
                    className={`bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-700 hover:border-primary-350 hover:shadow-md hover:scale-[1.01] transition-all flex flex-col justify-between cursor-pointer min-w-0 max-w-full overflow-hidden ${isHistoryView ? 'opacity-90' : ''}`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap justify-between items-start gap-2 mb-4 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <LuUser className="text-slate-400 dark:text-slate-300 shrink-0" size={16} />
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 dark:text-white leading-none truncate">{leave.applicantName}</p>
                            <p className="text-[10px] text-slate-400 dark:text-slate-300 mt-1 font-semibold">Submitted: {leave.submittedAt ? formatDate(leave.submittedAt) : 'N/A'}</p>
                          </div>
                        </div>
                        {isPendingView ? getRoleBadge(leave.applicantRole) : getStatusBadge(leave.status)}
                      </div>

                      <div className="space-y-3 min-w-0">
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-300">
                          <LuCalendar size={14} className="shrink-0" />
                          {formatDate(leave.startDate)} — {formatDate(leave.endDate)}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          {!isPendingView && getRoleBadge(leave.applicantRole)}
                          <span className="text-xs font-bold text-primary-600 uppercase tracking-wider truncate">{leave.leaveType}</span>
                        </div>
                        <ExpandableReasonText
                          rawText={leave.reason || ''}
                          clampClass="line-clamp-3"
                          className="text-sm font-semibold text-slate-700 dark:text-slate-200 leading-relaxed italic"
                          toggleClass="text-xs font-bold text-primary-600 dark:text-primary-400 underline underline-offset-2 mt-1"
                        >
                          "{leave.reason}"
                        </ExpandableReasonText>
                        {leave.status === 'Rejected' && (
                          <div className="bg-red-50/80 dark:bg-red-900/20 border border-red-200/80 dark:border-red-800/60 rounded-xl p-2.5 min-w-0 max-w-full overflow-hidden">
                            <p className="text-xs font-bold text-red-800 dark:text-red-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] line-clamp-2 min-w-0">
                              Rejected: {leave.reviewRemarks || 'No reason provided'}
                            </p>
                          </div>
                        )}
                        {leave.status === 'Cancelled' && (
                          <div className="bg-amber-50/80 dark:bg-amber-900/20 border border-amber-200/80 dark:border-amber-800/60 rounded-xl p-2.5 min-w-0 max-w-full overflow-hidden">
                            <p className="text-xs font-bold text-amber-900 dark:text-amber-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] line-clamp-2 min-w-0">
                              Cancelled: {leave.cancelReason || 'No reason provided'}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between mt-6 text-xs text-slate-400 dark:text-slate-300 font-bold">
                      <span>Click to view details</span>
                      {leave.supportingDoc && (
                        <span className="bg-primary-50 text-primary-700 px-2 py-0.5 rounded text-[10px]">Has Document</span>
                      )}
                    </div>
                  </div>
                ))}

                {visibleLeaves.length === 0 && (
                  <div className="col-span-full text-center py-12 text-slate-500 dark:text-slate-400">
                    <EmptyIcon size={48} className="mx-auto mb-4 text-slate-300" />
                    <p className="text-lg font-medium text-slate-700 dark:text-slate-200">{emptyMessage}</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Details Dialog Popup */}
      {selectedLeave && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[999] flex items-center justify-center p-4 animate-fade-in-up">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-xl w-full min-w-0 shadow-2xl border border-slate-100 dark:border-slate-800 overflow-hidden transform transition-all flex flex-col max-h-[85vh]">
            {/* Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-800/50">
              <div>
                <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">Leave Details</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-semibold">Submitted by {selectedLeave.applicantName} ({selectedLeave.applicantRole})</p>
              </div>
              <button
                onClick={() => setSelectedLeave(null)}
                className="p-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 rounded-xl transition-colors"
              >
                <LuX size={22} />
              </button>
            </div>

            {/* Body */}
            <div className="p-6 overflow-y-auto overflow-x-hidden custom-scrollbar flex-1 min-w-0 space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 min-w-0">
                <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
                  <span className="text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">Leave Type</span>
                  <p className="text-sm font-bold text-primary-700 mt-0.5">{selectedLeave.leaveType}</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
                  <span className="text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">Submission Date</span>
                  <p className="text-sm font-bold text-slate-700 dark:text-slate-200 mt-0.5">{selectedLeave.submittedAt ? formatDate(selectedLeave.submittedAt) : 'N/A'}</p>
                </div>
              </div>

              <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">Duration Range</span>
                <p className="text-sm font-bold text-slate-800 dark:text-slate-100 mt-0.5 flex items-center gap-1.5">
                  <LuCalendar size={16} className="text-primary-500" />
                  {formatDate(selectedLeave.startDate)} — {formatDate(selectedLeave.endDate)}
                </p>
              </div>

              <div className="min-w-0 max-w-full overflow-hidden">
                <span className="text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">Reason for Request</span>
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 leading-relaxed mt-1.5 border border-slate-100 dark:border-slate-800 p-4 rounded-2xl bg-slate-50/30 italic whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0 max-w-full overflow-hidden">
                  "{selectedLeave.reason}"
                </p>
              </div>

              {selectedLeave.status === 'Rejected' && (
                <div className="bg-red-50 dark:bg-red-900/20 p-4 rounded-2xl border border-red-200 dark:border-red-800/60 space-y-1.5 min-w-0 max-w-full overflow-hidden">
                  <span className="text-[10px] uppercase font-bold text-red-600 dark:text-red-300">Rejection Details</span>
                  <p className="text-sm font-semibold text-red-900 dark:text-red-100 whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0 max-w-full">
                    Rejected: {selectedLeave.reviewRemarks || 'No reason provided'}
                  </p>
                  {formatDecisionAttribution(selectedLeave.reviewedByName, selectedLeave.reviewedAt) && (
                    <p className="text-xs font-medium text-red-700 dark:text-red-300 break-words min-w-0">
                      By {formatDecisionAttribution(selectedLeave.reviewedByName, selectedLeave.reviewedAt)}
                    </p>
                  )}
                </div>
              )}

              {selectedLeave.status === 'Cancelled' && (
                <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-1.5 min-w-0 max-w-full overflow-hidden">
                  <span className="text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">Cancellation Details</span>
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0 max-w-full">
                    Cancelled: {selectedLeave.cancelReason || 'No reason provided'}
                  </p>
                  {formatDecisionAttribution(selectedLeave.cancelledByName, selectedLeave.cancelledAt) && (
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 break-words min-w-0">
                      By {formatDecisionAttribution(selectedLeave.cancelledByName, selectedLeave.cancelledAt)}
                    </p>
                  )}
                </div>
              )}

              {selectedLeave.supportingDoc && (
                <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <LuFileText size={20} className="text-slate-400 dark:text-slate-300" />
                    <div>
                      <p className="text-xs font-bold text-slate-700 dark:text-slate-200">{selectedLeave.supportingDoc.name}</p>
                      <p className="text-[10px] text-slate-400 dark:text-slate-300 mt-0.5 font-bold">{selectedLeave.supportingDoc.size}</p>
                    </div>
                  </div>
                  <a
                    href={selectedLeave.supportingDoc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      if (!selectedLeave.supportingDoc.url || selectedLeave.supportingDoc.url === '#') {
                        e.preventDefault();
                        toast.error("Document URL is invalid or not available.");
                      }
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors"
                  >
                    <LuDownload size={14} />
                    Download Doc
                  </a>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 shrink-0">
              <div className="w-full sm:w-auto flex justify-center">
                {hasDeletePermission && isStaffLeave(selectedLeave) && (
                  <button
                    type="button"
                    onClick={() => handleDeleteClick(selectedLeave.id)}
                    className="w-full sm:w-auto justify-center px-4 py-2 bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 rounded-xl text-sm font-bold transition-colors flex items-center gap-1.5"
                  >
                    <LuTrash2 size={16} />
                    Delete Request
                  </button>
                )}
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full sm:w-auto">
                {selectedLeave.status === 'Pending' && isStaffLeave(selectedLeave) ? (
                  <>
                    {hasEditPermission && (
                      <button
                        type="button"
                        disabled={approvingId === selectedLeave.id}
                        onClick={() => handleOpenRejectModal(selectedLeave)}
                        className="w-full sm:w-auto justify-center px-5 py-2.5 bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 rounded-xl text-sm font-bold transition-colors flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <LuX size={18} />
                        Reject Leave
                      </button>
                    )}
                    {hasEditPermission && (
                      <button
                        type="button"
                        disabled={approvingId === selectedLeave.id}
                        onClick={() => handleApproveLeave(selectedLeave.id)}
                        className="w-full sm:w-auto justify-center px-5 py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-bold shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <LuCheck size={18} />
                        {approvingId === selectedLeave.id ? 'Approving...' : 'Approve Leave'}
                      </button>
                    )}
                    {!hasEditPermission && (
                      <p className="text-slate-500 dark:text-slate-400 font-semibold text-sm italic text-center w-full">View only access</p>
                    )}
                  </>
                ) : (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full sm:w-auto">
                    <div className="flex items-center justify-center gap-2">
                      <span className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase">Status:</span>
                      {getStatusBadge(selectedLeave.status)}
                    </div>
                    {hasEditPermission &&
                      selectedLeave.status === 'Approved' &&
                      ['teacher', 'staff'].includes(String(selectedLeave.applicantRole || '').toLowerCase()) && (
                      <button
                        type="button"
                        onClick={() => handleOpenCancelModal(selectedLeave)}
                        className="w-full sm:w-auto justify-center px-4 py-2 bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 rounded-xl text-sm font-bold transition-colors"
                      >
                        Cancel Leave
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedLeave(null)}
                      className="w-full sm:w-auto justify-center px-5 py-2 border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 rounded-xl text-sm font-bold text-slate-700 dark:text-slate-200 transition-colors"
                    >
                      Close Details
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Confirm Status / Delete Modal */}
      <ConfirmModal
        isOpen={confirmModal.isOpen}
        onClose={() => setConfirmModal({ isOpen: false, leaveId: null, actionType: 'status', newStatus: '', title: '', message: '' })}
        onConfirm={handleConfirmAction}
        title={confirmModal.title || "Confirm Action"}
        message={confirmModal.message || `Are you sure you want to process this leave request?`}
        confirmText={confirmModal.actionType === 'delete' ? "Delete" : "Confirm"}
        cancelText="Cancel"
        type={confirmModal.actionType === 'delete' ? 'danger' : (confirmModal.newStatus === 'Approved' ? 'success' : 'danger')}
        zIndex="z-[10000]"
      />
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
        summary={cancelModal.leave ? `Cancel approved leave for ${cancelModal.leave.applicantName} (${formatDate(cancelModal.leave.startDate)} — ${formatDate(cancelModal.leave.endDate)})? Any linked substitution assignments will also be cancelled.` : ''}
      />
      <RejectLeaveModal
        isOpen={rejectModal.isOpen}
        onBack={() => {
          if (!rejectModal.submitting) {
            setRejectModal({ isOpen: false, leave: null, reason: '', submitting: false });
          }
        }}
        onConfirm={handleConfirmReject}
        reason={rejectModal.reason}
        onReasonChange={(val) => setRejectModal(prev => ({ ...prev, reason: val }))}
        submitting={rejectModal.submitting}
        summary={rejectModal.leave ? `Reject leave request from ${rejectModal.leave.applicantName} (${formatDate(rejectModal.leave.startDate)} — ${formatDate(rejectModal.leave.endDate)})?` : ''}
      />
    </div>
  );
}
