import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ptmApi } from '../../api/ptm';
import { LuCalendarClock, LuCalendarCheck, LuCircleCheck, LuClock, LuVideo, LuMapPin, LuCircleX, LuUsers, LuX } from 'react-icons/lu';
import toast from 'react-hot-toast';
import { notifyDataChanged } from '../../utils/liveData';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';

export default function PTM() {
  const { userProfile } = useAuth();
  const outletContext = useOutletContext();
  const activeStudentIdFromContext = outletContext?.activeStudentId;
  const studentId = activeStudentIdFromContext || userProfile?.linkedStudentId;

  const [meetings, setMeetings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [rescheduleModal, setRescheduleModal] = useState({ isOpen: false, meetingId: null });
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [submittingReschedule, setSubmittingReschedule] = useState(false);

  const mountedRef = useRef(true);
  const currentStudentRef = useRef(studentId);

  const fetchMeetings = useCallback(async (targetStudentId) => {
    if (!targetStudentId) {
      setMeetings([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const res = await ptmApi.getStudentAppointments(targetStudentId);
      if (!mountedRef.current || currentStudentRef.current !== targetStudentId) return;

      const data = Array.isArray(res?.data) ? res.data : [];
      data.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      setMeetings(data);
    } catch (error) {
      if (mountedRef.current && currentStudentRef.current === targetStudentId) {
        console.error('Failed to load appointments:', error);
        toast.error(error?.message || 'Failed to load appointments');
        setMeetings([]);
      }
    } finally {
      if (mountedRef.current && currentStudentRef.current === targetStudentId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    currentStudentRef.current = studentId;

    fetchMeetings(studentId);

    return () => {
      mountedRef.current = false;
    };
  }, [studentId, fetchMeetings]);

  // Event-driven live synchronization for PTM appointments across parent/teacher portals
  useLiveDataRefresh(() => {
    if (studentId) {
      fetchMeetings(studentId);
    }
  }, [studentId, fetchMeetings], 'ptm');

  const getStatusBadge = (status) => {
    const s = status?.toLowerCase();
    switch(s) {
      case 'confirmed': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuCircleCheck size={14} /> Confirmed</span>;
      case 'pending': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuClock size={14} /> Pending</span>;
      case 'reschedule requested': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuCalendarClock size={14} /> Reschedule Requested</span>;
      case 'cancelled': return <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300 rounded-lg text-xs font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"><LuCircleX size={14} /> Cancelled</span>;
      default: return null;
    }
  };

  const openRescheduleModal = (meetingId) => {
    setRescheduleReason('');
    setRescheduleModal({ isOpen: true, meetingId });
  };

  const closeRescheduleModal = () => {
    if (submittingReschedule) return;
    setRescheduleModal({ isOpen: false, meetingId: null });
    setRescheduleReason('');
  };

  const handleSubmitReschedule = async (e) => {
    e.preventDefault();
    const { meetingId } = rescheduleModal;
    const reason = rescheduleReason.trim();
    if (!meetingId || !reason) return;

    setSubmittingReschedule(true);
    try {
      await ptmApi.updateAppointmentStatus(meetingId, {
        status: 'Reschedule Requested',
        notes: reason
      });
      toast.success('Reschedule request sent to the teacher');
      setRescheduleModal({ isOpen: false, meetingId: null });
      setRescheduleReason('');
      notifyDataChanged('ptm');
      if (studentId) {
        await fetchMeetings(studentId);
      }
    } catch (error) {
      console.error('Failed to send reschedule request:', error);
      toast.error(error?.message || 'Failed to send reschedule request');
    } finally {
      setSubmittingReschedule(false);
    }
  };

  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];
  
  const upcomingMeetings = meetings.filter(m => m.date >= todayStr);
  const pastMeetings = meetings.filter(m => m.date < todayStr);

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
    <div className="p-4 md:p-8 max-w-7xl mx-auto pb-24 h-full flex flex-col min-w-0 w-full">
      <div className="mb-8 shrink-0 min-w-0 w-full">
        <h1 className="text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3 truncate">
          <LuCalendarClock className="text-primary-600 shrink-0" /> Parent-Teacher Meetings
        </h1>
        <p className="text-slate-500 dark:text-slate-400 mt-1">View your scheduled meetings with teachers.</p>
      </div>

      <div className="space-y-8">
        <section>
          <div className="flex items-center gap-3 mb-4">
            <LuCalendarCheck className="text-primary-600" size={24} />
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">Upcoming Meetings</h2>
          </div>
          
          <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-6">
            {upcomingMeetings.map(meeting => (
              <div key={meeting.id} className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-700 hover:border-primary-300 dark:hover:border-slate-700 hover:shadow-md transition-all flex flex-col min-w-0 overflow-hidden group">
                <div className="flex justify-between items-start gap-2 mb-4 min-w-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center text-slate-400 dark:text-slate-300 shrink-0">
                      <LuUsers size={24} />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white leading-tight truncate">{meeting.teacherName || 'Class Teacher'}</h3>
                      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-0.5 truncate">Ref: {meeting.studentName}</p>
                    </div>
                  </div>
                  {getStatusBadge(meeting.status)}
                </div>
                
                <div className="bg-slate-50 dark:bg-slate-800 rounded-xl p-4 mb-4 flex-1">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Date & Time</p>
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{new Date(meeting.date).toLocaleDateString('en-GB')} at {formatTime12hr(meeting.time || meeting.timeSlot)}</p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Type</p>
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                        {meeting.type === 'online' ? <LuVideo size={14} className="text-blue-500" /> : <LuMapPin size={14} className="text-amber-500" />}
                        <span className="capitalize">{meeting.type}</span>
                      </p>
                    </div>
                  </div>
                </div>
                
                <div className="flex justify-between items-center pt-2">
                  <span className="px-2.5 py-1 bg-primary-50 text-primary-700 text-xs font-bold rounded-lg">Upcoming</span>

                  {(() => {
                    const statusLower = meeting.status?.toLowerCase();
                    if (statusLower === 'reschedule requested') {
                      return <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Request sent to the teacher</span>;
                    }
                    if (statusLower !== 'cancelled' && statusLower !== 'completed') {
                      return (
                        <button
                          type="button"
                          onClick={() => openRescheduleModal(meeting.id)}
                          className="text-sm font-bold text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300"
                        >
                          Request Reschedule
                        </button>
                      );
                    }
                    return null;
                  })()}
                </div>
              </div>
            ))}
            {upcomingMeetings.length === 0 && (
              <div className="col-span-full py-8 text-center text-slate-500 dark:text-slate-400 font-medium bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700">
                You have no upcoming meetings scheduled.
              </div>
            )}
          </div>
        </section>

        {pastMeetings.length > 0 && (
          <section>
            <div className="flex items-center gap-3 mb-4">
              <LuCalendarClock className="text-slate-400 dark:text-slate-300" size={24} />
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">Past Meetings</h2>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-6 opacity-75 hover:opacity-100 transition-opacity">
              {pastMeetings.map(meeting => (
                <div key={meeting.id} className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-700 flex flex-col min-w-0 overflow-hidden group">
                  <div className="flex justify-between items-start gap-2 mb-4 min-w-0">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-12 h-12 rounded-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center text-slate-400 dark:text-slate-300 shrink-0">
                        <LuUsers size={24} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white leading-tight truncate">{meeting.teacherName || 'Class Teacher'}</h3>
                        <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-0.5 truncate">Ref: {meeting.studentName}</p>
                      </div>
                    </div>
                    {getStatusBadge(meeting.status)}
                  </div>
                  
                  <div className="bg-slate-50 dark:bg-slate-800 rounded-xl p-4 flex-1">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Date & Time</p>
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{new Date(meeting.date).toLocaleDateString('en-GB')} at {formatTime12hr(meeting.time || meeting.timeSlot)}</p>
                      </div>
                      <div>
                        <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Type</p>
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                          {meeting.type === 'online' ? <LuVideo size={14} className="text-blue-500" /> : <LuMapPin size={14} className="text-amber-500" />}
                          <span className="capitalize">{meeting.type}</span>
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      {/* Request Reschedule Modal */}
      {rescheduleModal.isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm"
          onClick={closeRescheduleModal}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200 dark:border-slate-700"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <LuCalendarClock className="text-primary-600" /> Request Reschedule
              </h3>
              <button
                type="button"
                onClick={closeRescheduleModal}
                disabled={submittingReschedule}
                className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors"
                aria-label="Close"
              >
                <LuX size={18} />
              </button>
            </div>
            <form onSubmit={handleSubmitReschedule}>
              <div className="p-6 space-y-3">
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Reason for reschedule <span className="text-red-500">*</span>
                </label>
                <textarea
                  required
                  rows={4}
                  value={rescheduleReason}
                  onChange={(e) => setRescheduleReason(e.target.value)}
                  placeholder="Share why you need to reschedule and any preferred date or time..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                />
              </div>
              <div className="bg-slate-50 dark:bg-slate-800 px-6 py-4 flex justify-end gap-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={closeRescheduleModal}
                  disabled={submittingReschedule}
                  className="px-4 py-2 rounded-xl bg-white dark:bg-slate-900 text-sm font-semibold text-slate-700 dark:text-slate-200 ring-1 ring-inset ring-slate-300 dark:ring-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  Go Back
                </button>
                <button
                  type="submit"
                  disabled={submittingReschedule || !rescheduleReason.trim()}
                  className="px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-sm font-semibold text-white shadow-sm disabled:opacity-50 transition-colors"
                >
                  {submittingReschedule ? 'Sending...' : 'Send Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
