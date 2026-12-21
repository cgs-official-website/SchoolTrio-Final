import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Calendar, Clock, BookOpen, UserCheck, RotateCcw, RefreshCw, History } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationContext';
import { getMySubstitutionClasses, markMySubstitutionsSeen } from '../../api/substitution';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import {
  getLocalTodayIso,
  formatIsoDateDisplay,
  formatTime12hr,
  getSubstitutionStatusMeta
} from '../../utils/substitutionUi';

export default function MySubstitutionClasses() {
  const { userProfile } = useAuth();
  const { setModuleBadgeCount, refreshSubstitutionBadge } = useNotifications() || {};
  const schoolId = userProfile?.schoolId;

  const [scope, setScope] = useState('upcoming');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [items, setItems] = useState([]);
  const [unseenIds, setUnseenIds] = useState(() => new Set());
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const todayIso = getLocalTodayIso();
  const fetchSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchMyClasses = useCallback(async () => {
    if (!schoolId) {
      setItems([]);
      setError('School context is unavailable. Please reload or sign in again.');
      setLoading(false);
      return;
    }
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await getMySubstitutionClasses({
        scope,
        dateFrom: scope === 'history' && dateFrom ? dateFrom : undefined,
        dateTo: scope === 'history' && dateTo ? dateTo : undefined,
        page,
        limit: 20
      });
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      const loadedItems = Array.isArray(res?.data) ? res.data : [];
      setItems(loadedItems);
      setPagination(res?.pagination || { page: 1, totalPages: 1, total: 0 });

      if (scope === 'upcoming') {
        const newlyUnseenIds = loadedItems.filter((r) => r?.id && !r.seenAt).map((r) => r.id);
        setUnseenIds(new Set(newlyUnseenIds));

        if (newlyUnseenIds.length > 0) {
          markMySubstitutionsSeen({ ids: newlyUnseenIds })
            .then((markRes) => {
              if (!mountedRef.current) return;
              if (typeof markRes?.data?.unseenCount === 'number') {
                setModuleBadgeCount?.('substitution', markRes.data.unseenCount);
              } else {
                refreshSubstitutionBadge?.();
              }
            })
            .catch(() => {});
        } else {
          refreshSubstitutionBadge?.();
        }
      } else {
        setUnseenIds(new Set());
      }
    } catch (err) {
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      setError(err.message || 'Failed to load substitution classes.');
      setItems([]);
    } finally {
      if (mountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [schoolId, scope, dateFrom, dateTo, page, setModuleBadgeCount, refreshSubstitutionBadge]);

  useEffect(() => {
    fetchMyClasses();
  }, [fetchMyClasses]);

  useLiveDataRefresh(['substitution', 'timetables'], fetchMyClasses);

  const handleRefresh = () => {
    fetchMyClasses();
    refreshSubstitutionBadge?.();
  };

  const switchScope = (nextScope) => {
    if (nextScope === scope) return;
    setScope(nextScope);
    setPage(1);
  };

  return (
    <div className="p-4 sm:p-8 max-w-6xl mx-auto pb-24 space-y-6 min-w-0 w-full">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
            <UserCheck className="text-primary-600 shrink-0" size={28} />
            My Substitution Classes
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            {scope === 'history'
              ? 'Past published substitution periods assigned to you, ordered newest first.'
              : 'Published substitution periods assigned to you, ordered upcoming first.'}
          </p>
          {!loading && !error && (
            <span className="inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full bg-primary-50 dark:bg-primary-950/40 text-primary-700 dark:text-primary-300 text-xs font-bold">
              {pagination.total || 0} {scope === 'history' ? 'past' : 'upcoming'} period{(pagination.total || 0) === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-sm font-bold hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      {/* Upcoming / History Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={() => switchScope('upcoming')}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold transition-all ${
              scope === 'upcoming'
                ? 'bg-white dark:bg-slate-900 text-primary-700 dark:text-primary-300 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Calendar size={15} /> Upcoming
          </button>
          <button
            type="button"
            onClick={() => switchScope('history')}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold transition-all ${
              scope === 'history'
                ? 'bg-white dark:bg-slate-900 text-primary-700 dark:text-primary-300 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <History size={15} /> History
          </button>
        </div>

        {scope === 'history' && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              max={todayIso}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              aria-label="History From Date"
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date"
              value={dateTo}
              max={todayIso}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              aria-label="History To Date"
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
            />
            {(dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                  setPage(1);
                }}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Clear
              </button>
            )}
          </div>
        )}
      </div>

      {/* Main Content */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-14 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ))}
          </div>
        ) : error ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-bold text-rose-600">{error}</p>
            <button
              type="button"
              onClick={fetchMyClasses}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700"
            >
              <RotateCcw size={14} /> Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center text-slate-400 dark:text-slate-500">
            <Calendar size={40} className="mx-auto mb-3 opacity-50" />
            <p className="font-bold text-slate-700 dark:text-slate-200">
              {scope === 'history' ? 'No past substitution history found' : 'No substitution classes assigned to you'}
            </p>
            <p className="text-xs mt-1">
              {scope === 'history'
                ? 'Your completed past substitution periods will appear here.'
                : 'Published substitution schedules assigned to you will appear here.'}
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((row) => {
                const isToday = row.date === todayIso;
                const isUnseen = unseenIds.has(row.id) || !row.seenAt;
                const meta = getSubstitutionStatusMeta(row.status);
                return (
                  <div
                    key={row.id}
                    className={`p-4 space-y-2 ${isToday ? 'bg-primary-50/40 dark:bg-primary-950/20' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
                        {isUnseen && (
                          <span
                            className="inline-block h-2 w-2 rounded-full bg-red-500 shrink-0"
                            title="New substitution"
                            aria-label="Unseen substitution"
                          />
                        )}
                        <span>{formatIsoDateDisplay(row.date)}</span>
                        {isToday && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-primary-600 text-white">
                            TODAY
                          </span>
                        )}
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                    </div>

                    <div className="text-xs font-semibold text-primary-600 flex items-center gap-1.5">
                      <Clock size={12} />
                      Period {row.periodNumber} · {formatTime12hr(row.startTime)} – {formatTime12hr(row.endTime)}
                    </div>

                    <div className="flex flex-wrap gap-2 text-xs text-slate-700 dark:text-slate-300">
                      <span className="font-bold inline-flex items-center gap-1">
                        <BookOpen size={13} className="text-primary-500" />
                        {row.subjectName || 'Subject'}
                      </span>
                      <span>· {[row.className, row.sectionName].filter(Boolean).join(' - ') || 'Class'}</span>
                    </div>

                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Original Teacher: <span className="font-semibold text-slate-700 dark:text-slate-200">{row.originalTeacherName || '—'}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[780px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Period</th>
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3">Class</th>
                    <th className="px-4 py-3">Section</th>
                    <th className="px-4 py-3">Subject</th>
                    <th className="px-4 py-3">Original Teacher</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {items.map((row) => {
                    const isToday = row.date === todayIso;
                    const isUnseen = unseenIds.has(row.id) || !row.seenAt;
                    const meta = getSubstitutionStatusMeta(row.status);
                    return (
                      <tr
                        key={row.id}
                        className={isToday ? 'bg-primary-50/40 dark:bg-primary-950/20' : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/40'}
                      >
                        <td className="px-4 py-3 whitespace-nowrap font-bold text-slate-900 dark:text-white">
                          <span className="inline-flex items-center gap-2">
                            {isUnseen && (
                              <span
                                className="inline-block h-2 w-2 rounded-full bg-red-500 shrink-0"
                                title="New substitution"
                                aria-label="Unseen substitution"
                              />
                            )}
                            <span>{formatIsoDateDisplay(row.date)}</span>
                          </span>
                          {isToday && (
                            <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-black bg-primary-600 text-white">
                              TODAY
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          Period {row.periodNumber}
                        </td>
                        <td className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatTime12hr(row.startTime)} – {formatTime12hr(row.endTime)}
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-200">{row.className || '—'}</td>
                        <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{row.sectionName || '—'}</td>
                        <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{row.subjectName || '—'}</td>
                        <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{row.originalTeacherName || '—'}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${meta.badgeClass}`}>
                            {meta.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pagination.totalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
                <span>
                  Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= pagination.totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
