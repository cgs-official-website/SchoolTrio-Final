import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { adminApi } from './adminApi';
import { toArr } from './api';

interface AdminSubstitutionModuleProps {
  showToast?: (msg: string) => void;
  isDarkMode?: boolean;
}

const STATUS_BADGE: Record<string, { bg: string; fg: string; label: string }> = {
  PUBLISHED: { bg: '#D1FAE5', fg: '#065F46', label: 'Published' },
  ASSIGNED: { bg: '#DBEAFE', fg: '#1E40AF', label: 'Assigned' },
  PENDING: { bg: '#FEF3C7', fg: '#92400E', label: 'Pending' },
  CANCELLED: { bg: '#FEE2E2', fg: '#991B1B', label: 'Cancelled' },
};

const getTodayIso = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const AdminSubstitutionModule: React.FC<AdminSubstitutionModuleProps> = ({
  showToast,
  isDarkMode = false,
}) => {
  const [activeTab, setActiveTab] = useState<'history' | 'daily'>('history');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [summary, setSummary] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [sumRes, listRes]: any[] = await Promise.all([
        adminApi.getSubstitutionSummary().catch(() => null),
        activeTab === 'history'
          ? adminApi.getSubstitutionHistory({
              page,
              limit: 20,
              ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
            })
          : adminApi.getDailySubstitutions({ date: getTodayIso() }),
      ]);
      if (sumRes?.data) setSummary(sumRes.data);
      else if (sumRes && typeof sumRes.totalRows === 'number') setSummary(sumRes);

      const list = activeTab === 'history' ? toArr(listRes) : toArr(listRes?.data?.items ? listRes.data : listRes);
      setItems(list);
      const pg = listRes?.pagination;
      setTotalPages(Math.max(1, Number(pg?.totalPages || 1)));
      setTotalCount(Number(pg?.total ?? list.length) || 0);
    } catch (err: any) {
      setError(err?.message || 'Failed to load substitution records.');
      setItems([]);
      if (isRefresh) showToast?.('Failed to refresh substitution history');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [activeTab, page, statusFilter, showToast]);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  const cardBg = isDarkMode ? '#0F172A' : '#FFFFFF';
  const borderCol = isDarkMode ? '#334155' : '#E2E8F0';
  const textMain = isDarkMode ? '#F8FAFC' : '#0F172A';
  const textSub = isDarkMode ? '#94A3B8' : '#64748B';

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => loadData(true)} />}
      showsVerticalScrollIndicator={false}
    >
      <View style={[styles.headerCard, { backgroundColor: cardBg, borderColor: borderCol }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={styles.iconCircle}>
            <Ionicons name="swap-horizontal-outline" size={22} color="#8C5E85" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: textMain }]}>Substitution History</Text>
            <Text style={[styles.subtitle, { color: textSub }]}>
              Stored substitution assignments, published schedules, and cancellations.
            </Text>
          </View>
        </View>

        {summary && (
          <View style={styles.statsRow}>
            <View style={[styles.statChip, { backgroundColor: '#D1FAE5' }]}>
              <Text style={[styles.statVal, { color: '#065F46' }]}>{summary.published ?? 0}</Text>
              <Text style={[styles.statLbl, { color: '#065F46' }]}>Published</Text>
            </View>
            <View style={[styles.statChip, { backgroundColor: '#DBEAFE' }]}>
              <Text style={[styles.statVal, { color: '#1E40AF' }]}>{summary.assigned ?? 0}</Text>
              <Text style={[styles.statLbl, { color: '#1E40AF' }]}>Assigned</Text>
            </View>
            <View style={[styles.statChip, { backgroundColor: '#FEF3C7' }]}>
              <Text style={[styles.statVal, { color: '#92400E' }]}>{summary.pending ?? 0}</Text>
              <Text style={[styles.statLbl, { color: '#92400E' }]}>Pending</Text>
            </View>
            <View style={[styles.statChip, { backgroundColor: '#FEE2E2' }]}>
              <Text style={[styles.statVal, { color: '#991B1B' }]}>{summary.cancelled ?? 0}</Text>
              <Text style={[styles.statLbl, { color: '#991B1B' }]}>Cancelled</Text>
            </View>
          </View>
        )}
      </View>

      {/* Tabs */}
      <View style={[styles.tabRow, { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9', borderColor: borderCol }]}>
        {(['history', 'daily'] as const).map((tab) => {
          const active = activeTab === tab;
          return (
            <TouchableOpacity
              key={tab}
              onPress={() => {
                setActiveTab(tab);
                setPage(1);
              }}
              style={[styles.tabBtn, active && { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
            >
              <Text style={[styles.tabText, { color: active ? '#8C5E85' : textSub }]}>
                {tab === 'history' ? `All History (${totalCount})` : `Today (${getTodayIso()})`}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {activeTab === 'history' && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {['ALL', 'PUBLISHED', 'ASSIGNED', 'PENDING', 'CANCELLED'].map((st) => {
              const active = statusFilter === st;
              return (
                <TouchableOpacity
                  key={st}
                  onPress={() => {
                    setStatusFilter(st);
                    setPage(1);
                  }}
                  style={[
                    styles.filterPill,
                    {
                      backgroundColor: active ? '#8C5E85' : cardBg,
                      borderColor: active ? '#8C5E85' : borderCol,
                    },
                  ]}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: active ? '#FFFFFF' : textSub }}>
                    {st === 'ALL' ? 'All' : STATUS_BADGE[st]?.label || st}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>
      )}

      {loading ? (
        <View style={{ paddingVertical: 40, alignItems: 'center' }}>
          <ActivityIndicator size="large" color="#8C5E85" />
        </View>
      ) : error ? (
        <View style={[styles.emptyCard, { backgroundColor: cardBg, borderColor: borderCol }]}>
          <Text style={{ color: '#E11D48', fontWeight: '700', textAlign: 'center' }}>{error}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={() => loadData(false)}>
            <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 12 }}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : items.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: cardBg, borderColor: borderCol }]}>
          <Ionicons name="time-outline" size={34} color="#94A3B8" />
          <Text style={{ color: textMain, fontWeight: '800', fontSize: 14 }}>No substitution records found</Text>
          <Text style={{ color: textSub, fontSize: 12, textAlign: 'center' }}>
            {activeTab === 'daily'
              ? 'No active substitutions scheduled for today.'
              : 'Assigned and published substitutions will remain stored here.'}
          </Text>
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {items.map((row) => {
            const badge = STATUS_BADGE[row.status] || { bg: '#E2E8F0', fg: '#334155', label: row.status };
            const clsSec = [row.className, row.sectionName].filter(Boolean).join(' - ') || 'Class';
            return (
              <View key={row.id} style={[styles.itemCard, { backgroundColor: cardBg, borderColor: borderCol }]}>
                <View style={styles.itemHeader}>
                  <Text style={[styles.dateText, { color: textMain }]}>
                    {row.date} · P{row.periodNumber} ({row.startTime}–{row.endTime})
                  </Text>
                  <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: badge.fg }}>{badge.label}</Text>
                  </View>
                </View>

                <Text style={[styles.subjectText, { color: textMain }]}>
                  {row.subjectName || 'Subject'} · {clsSec}
                </Text>

                <Text style={{ fontSize: 12, color: textSub }}>
                  Absent: <Text style={{ fontWeight: '700', color: textMain }}>{row.absentTeacherName || '—'}</Text>
                </Text>
                <Text style={{ fontSize: 12, color: textSub }}>
                  Substitute:{' '}
                  <Text style={{ fontWeight: '700', color: '#8C5E85' }}>
                    {row.substituteTeacherName || 'Unassigned'}
                  </Text>
                </Text>

                {row.cancelReason ? (
                  <Text style={{ fontSize: 11, color: '#E11D48', fontWeight: '600' }}>
                    Reason: {row.cancelReason}
                  </Text>
                ) : null}
              </View>
            );
          })}

          {activeTab === 'history' && totalPages > 1 && (
            <View style={styles.paginationRow}>
              <TouchableOpacity
                disabled={page <= 1}
                onPress={() => setPage((p) => Math.max(1, p - 1))}
                style={[styles.pageBtn, { borderColor: borderCol, opacity: page <= 1 ? 0.45 : 1 }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: textMain }}>Prev</Text>
              </TouchableOpacity>
              <Text style={{ fontSize: 12, fontWeight: '700', color: textSub }}>
                Page {page} / {totalPages}
              </Text>
              <TouchableOpacity
                disabled={page >= totalPages}
                onPress={() => setPage((p) => Math.min(totalPages, p + 1))}
                style={[styles.pageBtn, { borderColor: borderCol, opacity: page >= totalPages ? 0.45 : 1 }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: textMain }}>Next</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  headerCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 12,
    gap: 12,
  },
  iconCircle: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#FAEDF7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 17, fontWeight: '800' },
  subtitle: { fontSize: 12, marginTop: 2 },
  statsRow: { flexDirection: 'row', gap: 6 },
  statChip: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  statVal: { fontSize: 15, fontWeight: '900' },
  statLbl: { fontSize: 10, fontWeight: '700', marginTop: 2 },
  tabRow: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: 1,
    padding: 4,
    marginBottom: 12,
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: 'center',
  },
  tabText: { fontSize: 12, fontWeight: '800' },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  retryBtn: {
    backgroundColor: '#8C5E85',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 10,
    marginTop: 4,
  },
  itemCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    gap: 4,
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  dateText: { fontSize: 12, fontWeight: '800', flex: 1 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  subjectText: { fontSize: 14, fontWeight: '800', marginTop: 2 },
  paginationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  pageBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
});

export default AdminSubstitutionModule;
