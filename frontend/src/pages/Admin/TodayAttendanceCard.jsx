import React, { useState, useEffect, useCallback, useRef } from 'react';
import { FiBarChart2 as BarChart2 } from 'react-icons/fi';
import { getAttendanceDashboardStats } from '../../api/attendance';
import { useAcademicYear } from '../../context/AcademicYearContext';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { getLocalTodayIso, isDateWithinYearWindow } from '../../utils/substitutionUi';

function AttendanceBody({ yearLabel, inYear, today }) {
  const [state, setState] = useState({ loading: inYear, stats: null, error: false });
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    // "Today" cannot have attendance in a year that does not contain today
    if (!inYear) return;
    const requestId = ++requestRef.current;
    try {
      const res = await getAttendanceDashboardStats({ date: today, session: 'all' });
      if (requestId !== requestRef.current) return;
      const data = res?.data || res;
      // The server moves out-of-year dates into the selected year, so only accept today's data
      setState({ loading: false, stats: data?.date === today ? data : null, error: false });
    } catch (err) {
      if (requestId !== requestRef.current) return;
      console.error('[AdminOverview] Error fetching today\'s attendance:', err);
      setState({ loading: false, stats: null, error: true });
    }
  }, [inYear, today]);

  useEffect(() => { load(); }, [load]);
  useLiveDataRefresh(load, [load], 'attendance');

  const message = (text) => (
    <p className="text-center text-sm font-semibold text-slate-500 dark:text-slate-400">{text}</p>
  );

  if (!inYear) return message(`No attendance for today in academic year ${yearLabel}.`);
  if (state.loading) return message('Loading attendance...');
  if (state.error) return message('Unable to load attendance.');

  const school = state.stats?.schoolWide;
  if (!school || school.percentage === null || school.percentage === undefined) {
    return message('No attendance has been marked today.');
  }

  return (
    <>
      <div className="text-center mb-6">
        <div className="text-4xl font-black text-slate-800 dark:text-slate-100">{school.percentage}%</div>
        <div className="text-sm font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mt-1">Students Present</div>
      </div>
      <div className="w-full max-w-sm mx-auto space-y-4">
        <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden">
          <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${school.percentage}%` }}></div>
        </div>
        <div className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
          <span>Present: {school.present}</span>
          <span>Late: {school.late}</span>
          <span>Absent: {school.absent}</span>
        </div>
        {message(`${state.stats.classesMarked} of ${state.stats.classesTotal} sections marked`)}
      </div>
    </>
  );
}

export default function TodayAttendanceCard() {
  const { selected } = useAcademicYear();
  const today = getLocalTodayIso();

  return (
    <div className="col-span-1 rounded-xl bg-white dark:bg-slate-900 shadow-sm border border-slate-200 dark:border-slate-700 flex flex-col">
      <div className="border-b border-slate-100 dark:border-slate-800 px-6 py-4 shrink-0">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
          <BarChart2 className="text-primary-500" size={20} /> Today's Attendance
        </h2>
      </div>
      <div className="p-6 flex flex-col justify-center flex-1">
        {/* key remounts on year change so the previous year's figures are never shown */}
        <AttendanceBody
          key={selected?.id || 'current'}
          yearLabel={selected?.label}
          inYear={isDateWithinYearWindow(today, selected)}
          today={today}
        />
      </div>
    </div>
  );
}