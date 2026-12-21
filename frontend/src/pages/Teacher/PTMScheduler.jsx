import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';
import { ptmApi } from '../../api/ptm';
import { listStudents } from '../../api/students';
import { LuCalendarClock, LuPlus, LuCalendarCheck, LuClock, LuUsers, LuCircleCheck, LuVideo, LuMapPin, LuCircleX, LuX, LuTrash2 } from 'react-icons/lu';
import toast from 'react-hot-toast';
import { whatsappService } from '../../services/whatsappService';
import { notifyDataChanged } from '../../utils/liveData';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import usePermissions from '../../hooks/usePermissions';
import ConfirmModal from '../../components/ConfirmModal';
import { listMyClasses } from '../../api/classes';
import { flattenClassesWithSections } from '../../utils/classSorting';

const TimePicker12Hour = ({ value, onChange, required }) => {
  let initialHour12 = '';
  let initialMinute = '';
  let initialPeriod = 'AM';

  if (value) {
    const [h, m] = value.split(':');
    const hour24 = parseInt(h, 10);
    initialPeriod = hour24 >= 12 ? 'PM' : 'AM';
    initialHour12 = (hour24 % 12 || 12).toString().padStart(2, '0');
    initialMinute = m;
  }

  const [hour, setHour] = useState(initialHour12);
  const [minute, setMinute] = useState(initialMinute);
  const [period, setPeriod] = useState(initialPeriod);

  const handleChange = (h, m, p) => {
    setHour(h);
    setMinute(m);
    setPeriod(p);

    if (h && m) {
      let h24 = parseInt(h, 10);
      if (p === 'PM' && h24 !== 12) h24 += 12;
      if (p === 'AM' && h24 === 12) h24 = 0;

      const time24 = `${h24.toString().padStart(2, '0')}:${m}`;
      onChange(time24);
    } else {
      onChange('');
    }
  };

  const hours = Array.from({ length: 12 }, (_, i) => (i + 1).toString().padStart(2, '0'));
  const minutes = Array.from({ length: 12 }, (_, i) => (i * 5).toString().padStart(2, '0'));

  return (
    <div className="flex w-full bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 focus-within:ring-2 focus-within:ring-primary-500 overflow-hidden divide-x divide-slate-200 dark:divide-slate-700">
      <select
        required={required}
        value={hour}
        onChange={(e) => handleChange(e.target.value, minute, period)}
        className="flex-1 px-3 py-2.5 bg-transparent border-none focus:ring-0 text-slate-700 dark:text-slate-200 appearance-none text-center cursor-pointer outline-none"
      >
        <option value="" disabled>HH</option>
        {hours.map(h => <option key={h} value={h}>{h}</option>)}
      </select>
      <select
        required={required}
        value={minute}
        onChange={(e) => handleChange(hour, e.target.value, period)}
        className="flex-1 px-3 py-2.5 bg-transparent border-none focus:ring-0 text-slate-700 dark:text-slate-200 appearance-none text-center cursor-pointer outline-none"
      >
        <option value="" disabled>MM</option>
        {minutes.map(m => <option key={m} value={m}>{m}</option>)}
      </select>
      <select
        value={period}
        onChange={(e) => handleChange(hour, minute, e.target.value)}
        className="flex-1 px-3 py-2.5 bg-transparent border-none focus:ring-0 text-slate-700 dark:text-slate-200 appearance-none text-center cursor-pointer font-bold outline-none"
      >
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
};

export default function PTMScheduler() {
  const { userProfile } = useAuth();
  const { canCreate, canEdit, canDelete } = usePermissions();
  const hasCreatePermission = canCreate('ptm'); // book a meeting
  const hasEditPermission = canEdit('ptm'); // approve / decline / cancel
  const roleName = userProfile?.role?.toLowerCase();
  const hasDeletePermission = roleName === 'admin' || roleName === 'superadmin' || canDelete('ptm'); // delete a meeting
  const schoolId = userProfile?.schoolId;
  // Every class/section the teacher handles (class incharge AND subject-only), from the backend.
  // Each unit carries the backend flag isClassTeacher: true = class incharge, false = subject only.
  const [scopeUnits, setScopeUnits] = useState([]);
  const [scopeLoading, setScopeLoading] = useState(true);
  useEffect(() => {
    if (!schoolId) return undefined;
    let active = true;
    setScopeLoading(true);
    listMyClasses()
      .then((res) => {
        if (!active) return;
        const raw = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        setScopeUnits(flattenClassesWithSections(raw));
      })
      .catch((err) => {
        console.error('[PTMScheduler] Failed to load assigned classes:', err);
        if (active) setScopeUnits([]);
      })
      .finally(() => active && setScopeLoading(false));
    return () => { active = false; };
  }, [schoolId]);

  const isUnitIncharge = (u) => (u.rawSection ? u.rawSection.isClassTeacher : u.rawClass?.isClassTeacher) !== false;
  const inchargeUnits = useMemo(() => scopeUnits.filter(isUnitIncharge), [scopeUnits]);

  // ---- Booking: only classes where the teacher is class incharge ----
  const [selectedUnitKey, setSelectedUnitKey] = useState(null);
  const unit = inchargeUnits.find(u => u.key === selectedUnitKey) || inchargeUnits[0] || null;
  // Legacy fallback only when the backend returned no class/section data at all
  const legacyClassId = scopeUnits.length === 0 ? (userProfile?.assignedClassId || null) : null;
  const classId = unit?.classId || legacyClassId;
  const sectionId = unit?.sectionId || null;
  const setUnitKey = setSelectedUnitKey;
  const hasMultipleClasses = inchargeUnits.length > 1;
  // Subject-only teacher (no class incharge assignment) cannot book PTM meetings
  const canBookMeeting = Boolean(classId);

  // ---- Viewing: any class the teacher handles (incharge or subject) ----
  const [viewKey, setViewKey] = useState('mine'); // 'mine' = my own meetings across all classes
  const viewUnit = viewKey === 'mine' ? null : (scopeUnits.find(u => u.key === viewKey) || null);
  const viewingSubjectOnlyClass = Boolean(viewUnit) && !isUnitIncharge(viewUnit);
  const showViewDropdown = scopeUnits.length > 1 || scopeUnits.some(u => !isUnitIncharge(u));
  const viewClassId = viewUnit?.classId || null;
  const viewSectionId = viewUnit?.sectionId || null;

  const [activeTab, setActiveTab] = useState('upcoming');
  const [meetings, setMeetings] = useState([]);
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);

  // Modal State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [viewingMeeting, setViewingMeeting] = useState(null); // 'View Details' modal
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null); // meeting pending delete confirmation
  const [deleting, setDeleting] = useState(false);
  const [newMeeting, setNewMeeting] = useState({
    studentId: '',
    date: '',
    time: '',
    type: 'online'
  });

  const fetchMeetings = useCallback(async () => {
    try {
      // 'mine' -> own meetings across all classes; a class -> meetings scheduled for that class
      // (by its class incharge). Backend verifies the class is one the teacher handles.
      const res = await ptmApi.getTeacherAppointments(
        viewClassId ? { classId: viewClassId, ...(viewSectionId ? { sectionId: viewSectionId } : {}) } : {}
      );
      const data = res?.data || [];
      data.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      setMeetings(data);
    } catch (err) {
      console.error('Failed to load appointments:', err);
      toast.error('Failed to load appointments');
      setMeetings([]);
    }
  }, [viewClassId, viewSectionId]);

  const fetchStudents = useCallback(async () => {
    if (!classId) {
      setStudents([]);
      return;
    }
    try {
      const res = await listStudents({
        classId,
        ...(sectionId ? { sectionId } : {}),
        limit: 100,
        status: 'Active'
      });
      setStudents(res?.data || []);
    } catch (err) {
      console.error('Failed to load students:', err);
      setStudents([]);
    }
  }, [classId, sectionId]);

  useEffect(() => {
    if (scopeLoading) return undefined;
    let isMounted = true;
    const loadInitialData = async () => {
      await fetchMeetings();
      if (isMounted) setLoading(false);
    };

    loadInitialData();

    return () => {
      isMounted = false;
    };
  }, [fetchMeetings, fetchStudents, scopeLoading]);

  // Reload the student list whenever the selected class changes (no full-page spinner)
  useEffect(() => {
    setNewMeeting(prev => (prev.studentId ? { ...prev, studentId: '' } : prev));
    fetchStudents();
  }, [fetchStudents]);

  // Event-driven live synchronization for PTM appointments and student roster
  useLiveDataRefresh(fetchMeetings, [fetchMeetings], 'ptm');
  useLiveDataRefresh(fetchStudents, [fetchStudents], ['students', 'classes']);

  const handleBookMeeting = async (e) => {
    e.preventDefault();
    if (!newMeeting.studentId || !newMeeting.date || !newMeeting.time) return;

    const student = students.find(s => s.id === newMeeting.studentId);
    if (!student) return;

    setCreating(true);
    try {
      const createPayload = {
        studentId: student.id,
        classId,
        date: newMeeting.date,
        time: newMeeting.time,
        type: newMeeting.type,
        status: 'Confirmed'
      };
      const response = await ptmApi.createAppointment(createPayload);
      const createdAppointment = response?.data || {};
      const ptmId = createdAppointment.id;

      toast.success('Meeting booked successfully!');
      setShowCreateModal(false);
      setNewMeeting({ studentId: '', date: '', time: '', type: 'online' });

      // Live event dispatch & refresh
      notifyDataChanged('ptm');
      await fetchMeetings();

      // Send WhatsApp notification only after successful creation
      const ptmPayload = {
        classId,
        teacherId: userProfile?.uid,
        studentId: student.id,
        studentName: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
        parentName: student.parentName || student.guardianName || 'Parent',
        date: newMeeting.date,
        time: newMeeting.time,
        type: newMeeting.type,
        status: 'confirmed'
      };
      if (schoolId && ptmId) {
        whatsappService.sendPTMNotification(schoolId, ptmId, ptmPayload);
      }
    } catch (error) {
      console.error('Failed to book meeting:', error);
      const msg = error?.message || 'Failed to book meeting';
      toast.error(msg);
    } finally {
      setCreating(false);
    }
  };

  const updateMeetingStatus = async (ptmId, status) => {
    if (!hasEditPermission) return;
    const statusMap = {
      cancelled: 'Cancelled',
      confirmed: 'Confirmed',
      pending: 'Pending',
      completed: 'Completed',
      scheduled: 'Scheduled'
    };
    const normalizedStatus = statusMap[status?.toLowerCase()] || status;
    try {
      await ptmApi.updateAppointmentStatus(ptmId, { status: normalizedStatus });
      toast.success(`Meeting ${status}`);
      notifyDataChanged('ptm');
      await fetchMeetings();
    } catch (error) {
      console.error('Failed to update status:', error);
      const msg = error?.message || 'Failed to update status';
      toast.error(msg);
    }
  };

  const handleDeleteMeeting = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await ptmApi.deleteAppointment(deleteTarget.id);
      toast.success('Meeting deleted');
      setDeleteTarget(null);
      notifyDataChanged('ptm');
      await fetchMeetings();
    } catch (error) {
      console.error('Failed to delete meeting:', error);
      toast.error(error?.message || 'Failed to delete meeting');
    } finally {
      setDeleting(false);
    }
  };

  const getStatusBadge = (status) => {
    const s = status?.toLowerCase();
    switch (s) {
      case 'confirmed': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuCircleCheck size={14} /> Confirmed</span>;
      case 'pending': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuClock size={14} /> Pending</span>;
      case 'reschedule requested': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuCalendarClock size={14} /> Reschedule Requested</span>;
      case 'cancelled': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuCircleX size={14} /> Cancelled</span>;
      default: return null;
    }
  };

  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];

  const displayedMeetings = meetings.filter(m => {
    if (activeTab === 'upcoming') {
      return m.date >= todayStr;
    } else {
      return m.date < todayStr;
    }
  });

  const formatTime12hr = (time24) => {
    if (!time24) return '';
    const [hours, minutes] = time24.split(':');
    const h = parseInt(hours, 10);
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${h12.toString().padStart(2, '0')}:${minutes} ${ampm}`;
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto w-full min-w-0 pb-12 flex flex-col relative">
      <div className="mb-6 shrink-0 flex flex-wrap justify-between items-start lg:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
            <LuCalendarClock className="text-primary-600 shrink-0" /> PTM Scheduler
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Manage Parent-Teacher Meetings and set your availability.</p>
        </div>
        <div className="flex gap-3 flex-wrap items-center shrink-0">
          {showViewDropdown && (
            <select
              value={viewKey}
              onChange={(e) => setViewKey(e.target.value)}
              aria-label="View PTM meetings by class"
              data-testid="ptm-view-class-select"
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-primary-500 focus:outline-none"
            >
              <option value="mine">My Meetings (All Classes)</option>
              {scopeUnits.map(u => (
                <option key={u.key} value={u.key}>
                  {u.label} ({isUnitIncharge(u) ? 'Class Incharge' : 'Subject'})
                </option>
              ))}
            </select>
          )}
          {hasCreatePermission && canBookMeeting && (
            <button
              onClick={() => setShowCreateModal(true)}
              className="px-6 py-2.5 bg-primary-600 text-white font-bold rounded-xl hover:bg-primary-700 transition-colors flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-primary-600">
              <LuPlus size={18} /> Book Meeting
            </button>
          )}
        </div>
      </div>

      {viewingSubjectOnlyClass && (
        <div className="mb-4 px-4 py-2.5 rounded-xl bg-indigo-50 dark:bg-slate-800 border border-indigo-100 dark:border-slate-700 text-sm font-medium text-indigo-700 dark:text-indigo-300 shrink-0">
          Viewing meetings scheduled by the class incharge of {viewUnit?.label} (view only).
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col overflow-hidden">
        <div className="flex border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 px-6 pt-4 shrink-0">
          <button
            onClick={() => setActiveTab('upcoming')}
            className={`px-6 py-3 font-bold text-sm border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'upcoming' ? 'border-primary-600 text-primary-700 bg-white dark:bg-slate-900' : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/50'}`}
          >
            <LuCalendarCheck size={18} /> Upcoming Meetings
          </button>
          <button
            onClick={() => setActiveTab('past')}
            className={`px-6 py-3 font-bold text-sm border-b-2 transition-colors flex items-center gap-2 ${activeTab === 'past' ? 'border-primary-600 text-primary-700 bg-white dark:bg-slate-900' : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/50'}`}
          >
            <LuCalendarClock size={18} /> Past Meetings
          </button>
        </div>

        <div className="p-6">
          <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-6">
            {displayedMeetings.map(meeting => (
              <div key={meeting.id} className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-700 hover:border-primary-300 dark:hover:border-slate-700 hover:shadow-md transition-all flex flex-col min-w-0 overflow-hidden group">
                <div className="flex justify-between items-start gap-2 mb-4 min-w-0">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-11 h-11 rounded-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center text-slate-400 dark:text-slate-300 shrink-0 group-hover:bg-primary-50 group-hover:text-primary-500 transition-colors">
                      <LuUsers size={22} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white leading-tight truncate" title={meeting.parentName}>{meeting.parentName}</h3>
                      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-0.5 truncate" title={meeting.studentName}>Ref: {meeting.studentName}</p>
                    </div>
                  </div>
                  {getStatusBadge(meeting.status)}
                </div>

                <div className="bg-slate-50 dark:bg-slate-800 rounded-xl p-4 mb-3 flex-1">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Date & Time</p>
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{new Date(meeting.date).toLocaleDateString('en-GB')} at {formatTime12hr(meeting.time || meeting.timeSlot)}</p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Meeting Type</p>
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                        {meeting.type === 'online' ? <LuVideo size={14} className="text-blue-500" /> : <LuMapPin size={14} className="text-amber-500" />}
                        <span className="capitalize">{meeting.type}</span>
                      </p>
                    </div>
                  </div>
                </div>

                <div>
                  <span className="inline-block px-2.5 py-1 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold rounded-lg">
                    {meeting.className ? `${meeting.className} PTM` : 'Class PTM'}{meeting.canManage === false && meeting.teacherName ? ` · ${meeting.teacherName}` : ''}
                  </span>
                  {meeting.status?.toLowerCase() === 'reschedule requested' && (
                    <p className="mt-2 text-xs font-medium text-blue-600 dark:text-blue-400">
                      Parent requested a reschedule
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap justify-between items-center gap-2 mt-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                  {hasEditPermission && meeting.canManage !== false && meeting.status?.toLowerCase() === 'pending' ? (
                    <div className="flex gap-2">
                      <button onClick={() => updateMeetingStatus(meeting.id, 'cancelled')} className="px-4 py-1.5 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold rounded-lg hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">Decline</button>
                      <button onClick={() => updateMeetingStatus(meeting.id, 'confirmed')} className="px-4 py-1.5 bg-primary-600 text-white text-xs font-bold rounded-lg hover:bg-primary-700 transition-colors">Approve</button>
                    </div>
                  ) : hasEditPermission && meeting.canManage !== false && meeting.status?.toLowerCase() === 'reschedule requested' ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => updateMeetingStatus(meeting.id, 'confirmed')} className="px-3 py-1.5 bg-primary-600 text-white text-xs font-bold rounded-lg hover:bg-primary-700 transition-colors">Keep Original</button>
                      <button type="button" onClick={() => updateMeetingStatus(meeting.id, 'cancelled')} className="px-3 py-1.5 bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 text-xs font-bold rounded-lg hover:bg-red-100 dark:hover:bg-red-950/60 transition-colors">Cancel Meeting</button>
                      <button type="button" onClick={() => setViewingMeeting(meeting)} className="text-xs font-bold text-primary-600 hover:text-primary-700">View Details &rarr;</button>
                    </div>
                  ) : hasEditPermission && meeting.canManage !== false && meeting.status?.toLowerCase() === 'confirmed' && activeTab === 'upcoming' ? (
                    <button onClick={() => updateMeetingStatus(meeting.id, 'cancelled')} className="text-sm font-bold text-red-600 hover:text-red-700">Cancel</button>
                  ) : (
                    <button type="button" onClick={() => setViewingMeeting(meeting)} className="text-sm font-bold text-primary-600 hover:text-primary-700">View Details &rarr;</button>
                  )}
                  {hasDeletePermission && meeting.canManage !== false && (
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(meeting)}
                      className="flex items-center gap-1.5 text-sm font-bold text-slate-400 dark:text-slate-300 hover:text-red-600 transition-colors"
                      title="Delete Meeting"
                      aria-label="Delete Meeting"
                      data-testid={`delete-ptm-${meeting.id}`}
                    >
                      <LuTrash2 size={16} /> Delete
                    </button>
                  )}
                </div>
              </div>
            ))}
            {displayedMeetings.length === 0 && (
              <div className="col-span-full py-12 text-center text-slate-500 dark:text-slate-400 font-medium">
                No meetings found in this category.
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        onConfirm={handleDeleteMeeting}
        title="Delete Meeting"
        message={deleteTarget ? `Are you sure you want to permanently delete the meeting for ${deleteTarget.studentName || 'this student'}? This cannot be undone.` : ''}
        confirmText={deleting ? 'Deleting...' : 'Delete'}
        type="danger"
      />

      {/* View Details Modal */}
      {viewingMeeting && (() => {
        const m = viewingMeeting;
        const dateObj = m.date ? new Date(m.date) : null;
        const dateLabel = dateObj && !Number.isNaN(dateObj.getTime())
          ? dateObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
          : '-';
        const rows = [
          ['Parent', m.parentName],
          ['Student', m.studentName],
          ['Date', dateLabel],
          ['Time', formatTime12hr(m.time || m.timeSlot) || '-'],
          ['Meeting Type', m.type ? m.type.charAt(0).toUpperCase() + m.type.slice(1) : '-'],
          ['Teacher', m.teacherName],
          ['Class', m.className],
          ['Notes', m.notes || m.agenda || m.remarks],
        ].filter(([, v]) => v);
        return (
          <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setViewingMeeting(null)}>
            <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
              <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <LuCalendarClock className="text-primary-600" /> Meeting Details
                </h2>
                <button onClick={() => setViewingMeeting(null)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                  <LuX size={18} />
                </button>
              </div>
              <div className="p-6 space-y-4">
                <div>{getStatusBadge(m.status)}</div>
                {rows.map(([label, value]) => (
                  <div key={label}>
                    <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">{label}</p>
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{value}</p>
                  </div>
                ))}
              </div>
              <div className="p-4 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end">
                <button onClick={() => setViewingMeeting(null)} className="px-5 py-2 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors">Close</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl overflow-hidden animate-fade-in-up">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">Book Meeting</h2>
              <button onClick={() => setShowCreateModal(false)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                <LuX size={20} />
              </button>
            </div>

            <form onSubmit={handleBookMeeting}>
              <div className="p-6 space-y-4">
                {/* Class dropdown - only for teachers who are class incharge of more than one class/section */}
                {hasMultipleClasses && (
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Select Class</label>
                    <select
                      required
                      value={unit?.key || ''}
                      onChange={(e) => setUnitKey(e.target.value)}
                      data-testid="ptm-class-select"
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    >
                      {inchargeUnits.map(u => (
                        <option key={u.key} value={u.key}>{u.label}</option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Select Student</label>
                  <select
                    required
                    value={newMeeting.studentId}
                    onChange={(e) => setNewMeeting({ ...newMeeting, studentId: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  >
                    <option value="">-- Choose Student --</option>
                    {students.map(s => (
                      <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Date</label>
                    <input
                      type="date" required min={todayStr}
                      value={newMeeting.date}
                      onChange={(e) => setNewMeeting({ ...newMeeting, date: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Time</label>
                    <TimePicker12Hour
                      required
                      value={newMeeting.time}
                      onChange={(val) => setNewMeeting({ ...newMeeting, time: val })}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Meeting Type</label>
                  <select
                    value={newMeeting.type}
                    onChange={(e) => setNewMeeting({ ...newMeeting, type: e.target.value })}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  >
                    <option value="online">Online (Video Call)</option>
                    <option value="in-person">In-Person</option>
                  </select>
                </div>
              </div>

              <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
                <button type="button" onClick={() => setShowCreateModal(false)} className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors">
                  Cancel
                </button>
                <button type="submit" disabled={creating} className="px-6 py-2.5 bg-primary-600 text-white font-bold hover:bg-primary-700 rounded-xl shadow-sm transition-colors">
                  {creating ? 'Booking...' : 'Book Meeting'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

