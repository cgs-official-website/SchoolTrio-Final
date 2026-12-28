import React, { useState, useEffect, useRef } from 'react';
import { useOutletContext } from 'react-router-dom';
import { LuPlus, LuCalendar, LuClock, LuCircleCheck, LuCircleX, LuFolderDown, LuX, LuDownload, LuPencil } from 'react-icons/lu';
import { useAuth } from '../../context/AuthContext';
import { getStudentLeaves, createStudentLeave, updateStudentLeave } from '../../api/leaves';
import { uploadFileToCloudinaryOrFirebase } from '../../utils/cloudinary';
import toast from 'react-hot-toast';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { notifyDataChanged } from '../../utils/liveData';
import { getLeaveStatusMeta } from '../../utils/leaveStatus';
import { formatDate } from '../../utils/dateUtils';
import { formatDecisionAttribution } from '../../utils/leaveReason';
import ExpandableReasonText from '../../components/ExpandableReasonText';
import { downloadAttachment } from '../../utils/fileDownload';

export default function LeaveRequests() {
  const { userProfile } = useAuth();
  const outletContext = useOutletContext();
  const activeStudentId = outletContext?.activeStudentId;
  const activeChild = outletContext?.activeChild;

  const schoolId = userProfile?.schoolId;
  const studentId = activeStudentId || userProfile?.linkedStudentId;

  const resolvedStudentName = activeChild?.name ||
    (activeChild?.firstName ? `${activeChild.firstName} ${activeChild.lastName || ''}`.trim() : null) ||
    'Student';

  const [leaves, setLeaves] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [editingLeave, setEditingLeave] = useState(null);

  // Form Fields
  const [selectedFile, setSelectedFile] = useState(null);
  const [formData, setFormData] = useState({
    leaveType: 'sick',
    customType: '',
    startDate: '',
    endDate: '',
    reason: ''
  });

  const mountedRef = useRef(true);
  const currentStudentRef = useRef(studentId);

  // Fetch student leave applications from REST API
  const fetchLeaves = async (targetStudentId) => {
    if (!targetStudentId) {
      setLeaves([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const res = await getStudentLeaves(targetStudentId, { limit: 100, order: 'desc' });
      if (!mountedRef.current || currentStudentRef.current !== targetStudentId) return;

      const rawLeaves = Array.isArray(res?.data) ? res.data : [];
      setLeaves(rawLeaves);
    } catch (error) {
      if (mountedRef.current && currentStudentRef.current === targetStudentId) {
        console.error('[LeaveRequests] Error loading student leaves:', error);
        toast.error(error.message || 'Failed to load leave requests.');
        setLeaves([]);
      }
    } finally {
      if (mountedRef.current && currentStudentRef.current === targetStudentId) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    currentStudentRef.current = studentId;

    fetchLeaves(studentId);

    return () => {
      mountedRef.current = false;
    };
  }, [studentId]);

  // Live data synchronization for parent/student leave requests
  useLiveDataRefresh(() => fetchLeaves(studentId), [studentId], ['leaves', 'leave']);

  const handleOpenModal = () => {
    setEditingLeave(null);
    setFormData({
      leaveType: 'sick',
      customType: '',
      startDate: '',
      endDate: '',
      reason: ''
    });
    setSelectedFile(null);
    setShowModal(true);
  };

  const handleOpenEdit = (leave) => {
    if (!leave || String(leave.status || 'Pending').toLowerCase() !== 'pending') return;
    const rawType = String(leave.leaveType || '').trim();
    const isSick = rawType.toLowerCase() === 'sick leave' || rawType.toLowerCase() === 'sick';
    setEditingLeave(leave);
    setFormData({
      leaveType: isSick ? 'sick' : 'others',
      customType: isSick ? '' : rawType,
      startDate: String(leave.startDate || '').slice(0, 10),
      endDate: String(leave.endDate || '').slice(0, 10),
      reason: leave.reason || ''
    });
    setSelectedFile(null);
    setShowModal(true);
  };

  // Today as YYYY-MM-DD in the school's timezone
  const todayDateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: userProfile?.schoolTimezone || 'Asia/Kolkata'
  }).format(new Date());

  // Past dates are blocked; an edit may keep its original start date
  const originalStartDate = String(editingLeave?.startDate || '').slice(0, 10);
  const minStartDate = originalStartDate && originalStartDate < todayDateStr ? originalStartDate : todayDateStr;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!studentId) {
      toast.error('No active student selected.');
      return;
    }

    if (!formData.startDate || !formData.endDate || !formData.reason.trim()) {
      toast.error('Please fill in all required fields.');
      return;
    }

    if (formData.startDate < minStartDate) {
      toast.error('Leave cannot be applied for a past date.');
      return;
    }

    if (formData.startDate > formData.endDate) {
      toast.error('Start date cannot be after end date.');
      return;
    }

    if (formData.leaveType === 'others' && !formData.customType.trim()) {
      toast.error('Please specify custom leave type.');
      return;
    }

    const clash = leaves.find((leave) => {
      const status = String(leave.status || 'Pending').toLowerCase();
      if (!['pending', 'approved'].includes(status)) return false;
      if (leave.id === editingLeave?.id) return false; // ignore the one being edited

      const start = String(leave.startDate || '').slice(0, 10);
      const end = String(leave.endDate || '').slice(0, 10);
      return formData.startDate <= end && formData.endDate >= start;
    });

    if (clash) {
      toast.error(
        `A ${String(clash.status || 'Pending').toLowerCase()} leave request already exists from ${formatDate(clash.startDate)} to ${formatDate(clash.endDate)}.`
      );
      return;
    }

    setSubmitting(true);
    try {
      let finalLeaveType = formData.leaveType;
      if (formData.leaveType === 'others') {
        finalLeaveType = formData.customType.trim();
      } else {
        finalLeaveType = 'Sick Leave';
      }

      let docInfo = null;
      if (selectedFile) {
        const storagePath = `schools/${schoolId || 'leaves'}/leaves/${studentId}_${Date.now()}_${selectedFile.name}`;
        const uploadUrl = await uploadFileToCloudinaryOrFirebase(selectedFile, schoolId, storagePath);
        docInfo = {
          name: selectedFile.name,
          size: selectedFile.size > 1024 * 1024 ? (selectedFile.size / (1024 * 1024)).toFixed(1) + ' MB' : (selectedFile.size / 1024).toFixed(0) + ' KB',
          url: uploadUrl
        };
      }

      const payload = {
        leaveType: finalLeaveType,
        startDate: formData.startDate,
        endDate: formData.endDate,
        reason: formData.reason.trim(),
        supportingDoc: docInfo
      };

      if (editingLeave?.id) {
        if (!docInfo) delete payload.supportingDoc;
        await updateStudentLeave(studentId, editingLeave.id, payload);
      } else {
        await createStudentLeave(studentId, payload);
      }
      notifyDataChanged('leaves');
      notifyDataChanged('leave');
      toast.success(editingLeave ? 'Leave request updated successfully!' : 'Leave request submitted successfully!');
      setEditingLeave(null);
      setShowModal(false);
      await fetchLeaves(studentId);
    } catch (error) {
      console.error('[LeaveRequests] Error submitting leave:', error);
      toast.error(error.message || 'Failed to submit leave request.');
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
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
    <div className="p-4 md:p-8 max-w-7xl mx-auto h-full flex flex-col animate-fade-in-up min-w-0 w-full">
      {/* Header */}
      <div className="mb-8 shrink-0 flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 min-w-0 w-full">
        <div className="min-w-0 w-full">
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight truncate">Student Leave Requests</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Submit leaves on behalf of {resolvedStudentName} and track approval status.</p>
        </div>
        <button
          onClick={handleOpenModal}
          className="px-6 py-2.5 bg-primary-600 text-white font-bold rounded-xl hover:bg-primary-700 transition-colors flex items-center gap-2"
        >
          <LuPlus size={18} /> Submit Student Leave
        </button>
      </div>

      {/* Main Request History Box */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col flex-1 min-h-0 overflow-hidden min-w-0 w-full">
        <div className="p-6 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 dark:text-white text-lg">Leave History</h3>
          <span className="text-xs text-slate-400 dark:text-slate-300 font-semibold">{leaves.length} Applications</span>
        </div>

        <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-6">
          {loading ? (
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
                        {formatDate(leave.startDate)} — {formatDate(leave.endDate)}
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

                    {leave.status === 'Rejected' && (
                      <div className="mb-4 bg-red-50/80 dark:bg-red-900/20 border border-red-200/80 dark:border-red-800/60 rounded-xl p-3 space-y-1 min-w-0 max-w-full overflow-hidden">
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
                      <div className="mb-4 bg-amber-50/80 dark:bg-amber-900/20 border border-amber-200/80 dark:border-amber-800/60 rounded-xl p-3 space-y-1 min-w-0 max-w-full overflow-hidden">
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

                  {String(leave.status || 'Pending').toLowerCase() === 'pending' && (
                    <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(leave)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-primary-700 bg-primary-50 hover:bg-primary-100 transition-colors"
                      >
                        <LuPencil size={13} /> Edit
                      </button>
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
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                {editingLeave ? 'Edit Student Leave Request' : 'Request Leave on Behalf of Student'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowModal(false);
                  setEditingLeave(null);
                }}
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
                  <option value="sick" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Sick Leave</option>
                  <option value="others" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Others</option>
                </select>
              </div>

              {formData.leaveType === 'others' && (
                <div>
                  <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">Specify Leave Type</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Travel / Family Function"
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
                  placeholder="Explain why the student requires leave..."
                  value={formData.reason}
                  onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-primary-500 focus:outline-none text-sm font-medium"
                />
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">Supporting Document (Optional)</label>
                {editingLeave?.supportingDoc && !selectedFile && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                    Current attachment: {editingLeave.supportingDoc.name || 'Uploaded document'} (upload a new file to replace)
                  </p>
                )}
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
                onClick={() => {
                  setShowModal(false);
                  setEditingLeave(null);
                }}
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
    </div>
  );
}
