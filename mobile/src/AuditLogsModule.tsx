import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Modal,
  ActivityIndicator,
  RefreshControl,
  Share,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { apiFetch, toArr } from './api';

interface AuditLogsModuleProps {
  showToast: (msg: string) => void;
  isDarkMode?: boolean;
}

const ENTITY_TYPES = [
  'All',
  'Student',
  'Staff',
  'Attendance',
  'Class',
  'Subject',
  'Fee',
  'Examination',
  'Role',
  'Settings',
  'Transport',
  'Library',
  'Notice',
];

const MODULE_ENTITY_GROUPS: Record<string, string[]> = {
  Student: ['Student'],
  Staff: ['Staff', 'StaffProfile'],
  Attendance: ['Attendance', 'AttendanceSession', 'AbsenteeFlag'],
  Class: ['Class', 'Section', 'ClassCategory'],
  Subject: ['Subject'],
  Fee: [
    'Fee',
    'FeeCategory',
    'FeeStructure',
    'Invoice',
    'Payment',
    'FeeCollectionPeriod',
    'FeeYearSetup',
    'FeeYearCategoryConfig',
    'FeeYearCollectionPeriodDraft',
    'FeeYearStructureDraft',
    'FeeYearConcessionPlan',
    'FeeYearCarryForward',
    'FeeWriteOff',
  ],
  Examination: ['Examination', 'Exam', 'Assessment', 'AssessmentGrade', 'ReportCard', 'ReportCardTemplate'],
  Role: ['Role', 'SchoolRole', 'UserRoleAssignment'],
  Settings: ['Settings', 'SchoolSetting', 'School', 'AcademicYear', 'TimetableTemplate', 'CustomModule', 'FormSchema'],
  Transport: ['Transport', 'TransportVehicle', 'TransportRoute', 'RouteStop', 'StudentTransportAssignment'],
  Library: ['Library', 'LibraryCategory', 'LibraryBook', 'LibraryBookIssue'],
  Notice: ['Notice'],
};

const MODULE_MATCHERS: Record<string, (et: string) => boolean> = {
  Attendance: (et) => et.includes('attendance') || et.includes('absentee'),
  Fee: (et) => et.includes('fee') || et.includes('invoice') || et.includes('payment') || et.includes('concession'),
  Examination: (et) => et.includes('exam') || et.includes('assessment') || et.includes('reportcard'),
  Settings: (et) => et.includes('setting') || et === 'school' || et.includes('academicyear') || et.includes('timetabletemplate') || et.includes('custommodule') || et.includes('formschema'),
  Transport: (et) => et.includes('transport') || et.includes('vehicle') || et.includes('route'),
  Library: (et) => et.includes('library') || et.includes('book'),
};

const ACTION_TYPES = [
  'All',
  'CREATE',
  'UPDATE',
  'DELETE',
  'SUBMIT',
  'ASSIGN',
  'DEACTIVATE',
  'REACTIVATE',
  'WAIVE',
];

const ACTION_COLORS: Record<string, { bg: string; fg: string }> = {
  CREATE: { bg: '#DCFCE7', fg: '#166534' },
  UPDATE: { bg: '#DBEAFE', fg: '#1E40AF' },
  DELETE: { bg: '#FEE2E2', fg: '#991B1B' },
  SUBMIT: { bg: '#E0E7FF', fg: '#3730A3' },
  ASSIGN: { bg: '#F3E8FF', fg: '#6B21A8' },
  DEACTIVATE: { bg: '#FFEDD5', fg: '#9A3412' },
  REACTIVATE: { bg: '#D1FAE5', fg: '#065F46' },
  WAIVE: { bg: '#FEF3C7', fg: '#92400E' },
};

const fmtDateTime = (v: any): string => {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const AuditLogsModule: React.FC<AuditLogsModuleProps> = ({ showToast, isDarkMode = false }) => {
  const [logs, setLogs] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const limit = 15;

  const [search, setSearch] = useState('');
  const [entityType, setEntityType] = useState('All');
  const [action, setAction] = useState('All');
  const [actor, setActor] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [showFilters, setShowFilters] = useState(false);

  const [selectedLog, setSelectedLog] = useState<any>(null);

  const bg = isDarkMode ? '#0F172A' : '#F8FAFC';
  const cardBg = isDarkMode ? '#1E293B' : '#FFFFFF';
  const border = isDarkMode ? '#334155' : '#E2E8F0';
  const textPrimary = isDarkMode ? '#F8FAFC' : '#0F172A';
  const textSecondary = isDarkMode ? '#94A3B8' : '#64748B';
  const inputBg = isDarkMode ? '#0F172A' : '#F1F5F9';

  const fetchLogs = useCallback(
    async (targetPage = page, isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const buildBaseParams = (p: number, lim: number, exactEntity?: string) => {
          const params = new URLSearchParams();
          params.set('page', String(p));
          params.set('limit', String(lim));
          params.set('includeSummary', 'true');
          if (search.trim()) params.set('search', search.trim());
          if (exactEntity) params.set('entityType', exactEntity);
          if (action !== 'All') params.set('action', action);
          if (actor.trim()) params.set('actor', actor.trim());
          if (startDate.trim()) params.set('startDate', startDate.trim());
          if (endDate.trim()) params.set('endDate', endDate.trim());
          return params;
        };

        if (entityType === 'All') {
          const res = await apiFetch(`/api/v1/audit?${buildBaseParams(targetPage, limit).toString()}`);
          const payload = res?.data && !Array.isArray(res.data) ? res.data : res;
          const list = toArr(payload?.logs ?? payload?.data ?? res?.logs ?? res);
          setLogs(list);
          const pagTotal = payload?.pagination?.total ?? res?.pagination?.total ?? list.length;
          setTotal(Number(pagTotal) || list.length);
          const sum = res?.summary ?? payload?.summary ?? null;
          if (sum) setSummary(sum);
        } else {
          // Resolve all real backend entityType strings belonging to this module
          const candidateSet = new Set<string>(MODULE_ENTITY_GROUPS[entityType] || [entityType]);
          const matcher = MODULE_MATCHERS[entityType];
          if (Array.isArray(summary?.topEntityTypes)) {
            const topTypes = summary.topEntityTypes.map((g: any) => String(g?.entityType || '').trim()).filter(Boolean);
            const activeInSummary = topTypes.filter((et: string) =>
              candidateSet.has(et) || (matcher ? matcher(et.toLowerCase()) : et.toLowerCase() === entityType.toLowerCase())
            );
            activeInSummary.forEach((et: string) => candidateSet.add(et));
          }
          const targetTypes = Array.from(candidateSet);
          if (targetTypes.length <= 1) {
            const res = await apiFetch(`/api/v1/audit?${buildBaseParams(targetPage, limit, targetTypes[0] || entityType).toString()}`);
            const payload = res?.data && !Array.isArray(res.data) ? res.data : res;
            const list = toArr(payload?.logs ?? payload?.data ?? res?.logs ?? res);
            setLogs(list);
            const pagTotal = payload?.pagination?.total ?? res?.pagination?.total ?? list.length;
            setTotal(Number(pagTotal) || list.length);
          } else {
            const settled = await Promise.allSettled(
              targetTypes.map((et) =>
                apiFetch(`/api/v1/audit?${buildBaseParams(1, 50, et).toString()}`)
              )
            );
            const mergedMap = new Map<string, any>();
            let sumTotal = 0;
            settled.forEach((r) => {
              if (r.status !== 'fulfilled') return;
              const res = r.value;
              const payload = res?.data && !Array.isArray(res.data) ? res.data : res;
              const rows = toArr(payload?.logs ?? payload?.data ?? res?.logs ?? res);
              const pagTotal = Number(payload?.pagination?.total ?? res?.pagination?.total ?? rows.length) || 0;
              sumTotal += pagTotal;
              rows.forEach((row: any, idx: number) => {
                const key = String(row?.id || `${row?.entityType || ''}_${row?.timestamp || row?.createdAt || idx}`);
                if (!mergedMap.has(key)) mergedMap.set(key, row);
              });
            });
            const sortedAll = Array.from(mergedMap.values()).sort(
              (a, b) =>
                new Date(b.createdAt || b.timestamp || 0).getTime() -
                new Date(a.createdAt || a.timestamp || 0).getTime()
            );
            const startIdx = (targetPage - 1) * limit;
            setLogs(sortedAll.slice(startIdx, startIdx + limit));
            setTotal(Math.max(sortedAll.length, sumTotal));
          }
        }
      } catch (e: any) {
        showToast(e?.message || 'Failed to load audit logs');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [page, search, entityType, action, actor, startDate, endDate, showToast, summary?.topEntityTypes]
  );

  useEffect(() => {
    fetchLogs(page);
  }, [fetchLogs, page]);

  const clearFilters = () => {
    setSearch('');
    setEntityType('All');
    setAction('All');
    setActor('');
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  const handleExportCsv = async () => {
    if (logs.length === 0) {
      showToast('No audit logs to export');
      return;
    }
    const header = ['Timestamp', 'Actor', 'Role', 'Module', 'Action', 'Entity ID', 'Details'];
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = logs.map((l) => [
      esc(fmtDateTime(l.createdAt || l.timestamp)),
      esc(l.userName || l.actorName || 'System'),
      esc(l.userRole || l.actorRole || ''),
      esc(l.entityType || ''),
      esc(l.actionPerformed || l.action || ''),
      esc(l.entityId || ''),
      esc(l.description || ''),
    ].join(','));
    const csv = [header.join(','), ...rows].join('\n');
    try {
      await Share.share({
        title: 'Audit Logs Export',
        message: csv,
      });
    } catch {
      showToast('Could not open share dialog');
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / limit));
  const topModule = summary?.topEntityTypes?.[0];

  const renderModifiedFields = (mf: any) => {
    if (!mf || typeof mf !== 'object') {
      return <Text style={{ color: textSecondary, fontSize: 12 }}>No field changes recorded.</Text>;
    }
    const entries = Object.entries(mf);
    if (entries.length === 0) {
      return <Text style={{ color: textSecondary, fontSize: 12 }}>No field changes recorded.</Text>;
    }
    const hasBeforeAfter = entries.some(
      ([, val]: [string, any]) =>
        val && typeof val === 'object' && ('before' in val || 'after' in val)
    );
    if (hasBeforeAfter) {
      return (
        <View style={{ gap: 8 }}>
          {entries.map(([field, val]: [string, any]) => (
            <View
              key={field}
              style={{
                padding: 10,
                borderRadius: 8,
                backgroundColor: inputBg,
                borderWidth: 1,
                borderColor: border,
              }}
            >
              <Text style={{ fontWeight: '700', color: textPrimary, fontSize: 12, marginBottom: 4 }}>
                {field}
              </Text>
              {val && typeof val === 'object' && ('before' in val || 'after' in val) ? (
                <View style={{ gap: 2 }}>
                  <Text style={{ fontSize: 11, color: '#EF4444' }}>
                    Before: {typeof val.before === 'object' ? JSON.stringify(val.before) : String(val.before ?? '-')}
                  </Text>
                  <Text style={{ fontSize: 11, color: '#10B981' }}>
                    After: {typeof val.after === 'object' ? JSON.stringify(val.after) : String(val.after ?? '-')}
                  </Text>
                </View>
              ) : (
                <Text style={{ fontSize: 11, color: textSecondary }}>
                  {JSON.stringify(val)}
                </Text>
              )}
            </View>
          ))}
        </View>
      );
    }
    return (
      <View style={{ padding: 10, borderRadius: 8, backgroundColor: inputBg, borderWidth: 1, borderColor: border }}>
        <Text style={{ fontSize: 11, color: textPrimary, fontFamily: 'monospace' }}>
          {JSON.stringify(mf, null, 2)}
        </Text>
      </View>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: bg }}>
      <ScrollView
        contentContainerStyle={{ padding: 14, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => fetchLogs(page, true)} />
        }
      >
        {/* Header Actions */}
        <View style={styles.topRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.heading, { color: textPrimary }]}>System Audit Logs</Text>
            <Text style={{ color: textSecondary, fontSize: 12 }}>
              Track admin, staff & system actions across modules
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.iconBtn, { backgroundColor: cardBg, borderColor: border }]}
            onPress={() => fetchLogs(page, true)}
          >
            <Ionicons name="refresh" size={18} color="#2563EB" />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.iconBtn, { backgroundColor: '#2563EB', borderColor: '#2563EB' }]}
            onPress={handleExportCsv}
          >
            <Ionicons name="download-outline" size={18} color="#FFF" />
          </TouchableOpacity>
        </View>

        {/* Summary Cards */}
        <View style={styles.summaryGrid}>
          <View style={[styles.summaryCard, { backgroundColor: cardBg, borderColor: border }]}>
            <Text style={{ fontSize: 11, color: textSecondary }}>Filtered Events</Text>
            <Text style={{ fontSize: 20, fontWeight: '800', color: '#2563EB', marginTop: 2 }}>
              {total}
            </Text>
          </View>
          <View style={[styles.summaryCard, { backgroundColor: cardBg, borderColor: border }]}>
            <Text style={{ fontSize: 11, color: textSecondary }}>Active Actors</Text>
            <Text style={{ fontSize: 20, fontWeight: '800', color: '#7C3AED', marginTop: 2 }}>
              {summary?.distinctActors ?? '-'}
            </Text>
          </View>
          <View style={[styles.summaryCard, { backgroundColor: cardBg, borderColor: border }]}>
            <Text style={{ fontSize: 11, color: textSecondary }}>Today's Events</Text>
            <Text style={{ fontSize: 20, fontWeight: '800', color: '#10B981', marginTop: 2 }}>
              {summary?.todayEvents ?? '-'}
            </Text>
          </View>
          <View style={[styles.summaryCard, { backgroundColor: cardBg, borderColor: border }]}>
            <Text style={{ fontSize: 11, color: textSecondary }}>Top Module</Text>
            <Text
              numberOfLines={1}
              style={{ fontSize: 15, fontWeight: '800', color: '#F59E0B', marginTop: 4 }}
            >
              {topModule ? `${topModule.entityType} (${topModule.count})` : '-'}
            </Text>
          </View>
        </View>

        {/* Search & Filter Toggle */}
        <View style={[styles.searchRow, { backgroundColor: cardBg, borderColor: border }]}>
          <Ionicons name="search" size={16} color={textSecondary} />
          <TextInput
            style={[styles.searchInput, { color: textPrimary }]}
            placeholder="Search keyword, entity ID, description..."
            placeholderTextColor={textSecondary}
            value={search}
            onChangeText={(v) => {
              setSearch(v);
              setPage(1);
            }}
          />
          <TouchableOpacity
            onPress={() => setShowFilters(!showFilters)}
            style={[
              styles.filterToggle,
              { backgroundColor: showFilters ? '#2563EB' : inputBg },
            ]}
          >
            <Ionicons name="options-outline" size={16} color={showFilters ? '#FFF' : textPrimary} />
            <Text style={{ fontSize: 11, fontWeight: '700', color: showFilters ? '#FFF' : textPrimary }}>
              Filters
            </Text>
          </TouchableOpacity>
        </View>

        {showFilters && (
          <View style={[styles.filterBox, { backgroundColor: cardBg, borderColor: border }]}>
            <Text style={[styles.filterLabel, { color: textSecondary }]}>Module</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {ENTITY_TYPES.map((et) => (
                  <TouchableOpacity
                    key={et}
                    onPress={() => {
                      setEntityType(et);
                      setPage(1);
                    }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: entityType === et ? '#2563EB' : inputBg,
                        borderColor: entityType === et ? '#2563EB' : border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: '700',
                        color: entityType === et ? '#FFF' : textPrimary,
                      }}
                    >
                      {et}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>

            <Text style={[styles.filterLabel, { color: textSecondary }]}>Action</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {ACTION_TYPES.map((ac) => (
                  <TouchableOpacity
                    key={ac}
                    onPress={() => {
                      setAction(ac);
                      setPage(1);
                    }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: action === ac ? '#7C3AED' : inputBg,
                        borderColor: action === ac ? '#7C3AED' : border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: '700',
                        color: action === ac ? '#FFF' : textPrimary,
                      }}
                    >
                      {ac}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>

            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
              <TextInput
                style={[styles.smallInput, { flex: 1, backgroundColor: inputBg, color: textPrimary, borderColor: border }]}
                placeholder="Actor name/email"
                placeholderTextColor={textSecondary}
                value={actor}
                onChangeText={(v) => {
                  setActor(v);
                  setPage(1);
                }}
              />
            </View>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
              <TextInput
                style={[styles.smallInput, { flex: 1, backgroundColor: inputBg, color: textPrimary, borderColor: border }]}
                placeholder="From (YYYY-MM-DD)"
                placeholderTextColor={textSecondary}
                value={startDate}
                onChangeText={(v) => {
                  setStartDate(v);
                  setPage(1);
                }}
              />
              <TextInput
                style={[styles.smallInput, { flex: 1, backgroundColor: inputBg, color: textPrimary, borderColor: border }]}
                placeholder="To (YYYY-MM-DD)"
                placeholderTextColor={textSecondary}
                value={endDate}
                onChangeText={(v) => {
                  setEndDate(v);
                  setPage(1);
                }}
              />
            </View>

            <TouchableOpacity onPress={clearFilters} style={styles.clearBtn}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>
                Clear All Filters
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Logs List */}
        {loading ? (
          <View style={{ paddingVertical: 40, alignItems: 'center' }}>
            <ActivityIndicator size="large" color="#2563EB" />
            <Text style={{ color: textSecondary, marginTop: 8, fontSize: 12 }}>
              Loading audit logs...
            </Text>
          </View>
        ) : logs.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: cardBg, borderColor: border }]}>
            <Ionicons name="shield-checkmark-outline" size={34} color={textSecondary} />
            <Text style={{ color: textPrimary, fontWeight: '700', marginTop: 8 }}>
              No Audit Logs Found
            </Text>
            <Text style={{ color: textSecondary, fontSize: 12, marginTop: 4 }}>
              Try adjusting your search or date filters.
            </Text>
          </View>
        ) : (
          logs.map((log, idx) => {
            const act = String(log.actionPerformed || log.action || 'EVENT').toUpperCase();
            const actColors = ACTION_COLORS[act] || { bg: '#E2E8F0', fg: '#334155' };
            return (
              <TouchableOpacity
                key={log.id || idx}
                activeOpacity={0.85}
                onPress={() => setSelectedLog(log)}
                style={[styles.logCard, { backgroundColor: cardBg, borderColor: border }]}
              >
                <View style={styles.logHeader}>
                  <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flex: 1 }}>
                    <View style={[styles.badge, { backgroundColor: actColors.bg }]}>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: actColors.fg }}>
                        {act}
                      </Text>
                    </View>
                    {!!log.entityType && (
                      <View style={[styles.badge, { backgroundColor: inputBg }]}>
                        <Text style={{ fontSize: 10, fontWeight: '700', color: textPrimary }}>
                          {log.entityType}
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text style={{ fontSize: 10, color: textSecondary }}>
                    {fmtDateTime(log.createdAt || log.timestamp)}
                  </Text>
                </View>

                <Text style={{ color: textPrimary, fontWeight: '700', fontSize: 13, marginTop: 6 }}>
                  {log.userName || log.actorName || 'System'}{' '}
                  {log.userRole ? (
                    <Text style={{ color: textSecondary, fontWeight: '500', fontSize: 11 }}>
                      ({log.userRole})
                    </Text>
                  ) : null}
                </Text>

                {!!log.description && (
                  <Text numberOfLines={2} style={{ color: textSecondary, fontSize: 12, marginTop: 3 }}>
                    {log.description}
                  </Text>
                )}

                <View style={styles.logFooter}>
                  <Text style={{ fontSize: 11, color: textSecondary }}>
                    ID: {log.entityId || '-'}
                  </Text>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#2563EB' }}>
                    View Details ›
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })
        )}

        {/* Pagination */}
        {total > limit && (
          <View style={styles.paginationRow}>
            <TouchableOpacity
              disabled={page <= 1}
              onPress={() => setPage((p) => Math.max(1, p - 1))}
              style={[styles.pageBtn, { backgroundColor: cardBg, borderColor: border, opacity: page <= 1 ? 0.4 : 1 }]}
            >
              <Text style={{ color: textPrimary, fontWeight: '700', fontSize: 12 }}>‹ Prev</Text>
            </TouchableOpacity>
            <Text style={{ color: textSecondary, fontSize: 12, fontWeight: '600' }}>
              Page {page} of {totalPages}
            </Text>
            <TouchableOpacity
              disabled={page >= totalPages}
              onPress={() => setPage((p) => Math.min(totalPages, p + 1))}
              style={[styles.pageBtn, { backgroundColor: cardBg, borderColor: border, opacity: page >= totalPages ? 0.4 : 1 }]}
            >
              <Text style={{ color: textPrimary, fontWeight: '700', fontSize: 12 }}>Next ›</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>

      {/* Details Modal */}
      <Modal
        visible={!!selectedLog}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedLog(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: cardBg, borderColor: border }]}>
            <View style={styles.modalHeader}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: textPrimary }}>
                Audit Log Details
              </Text>
              <TouchableOpacity onPress={() => setSelectedLog(null)}>
                <Ionicons name="close" size={22} color={textSecondary} />
              </TouchableOpacity>
            </View>
            {selectedLog && (
              <ScrollView style={{ maxHeight: 460 }}>
                <View style={{ gap: 6, marginBottom: 14 }}>
                  <Text style={{ fontSize: 12, color: textSecondary }}>
                    Timestamp: <Text style={{ color: textPrimary, fontWeight: '600' }}>{fmtDateTime(selectedLog.createdAt || selectedLog.timestamp)}</Text>
                  </Text>
                  <Text style={{ fontSize: 12, color: textSecondary }}>
                    Actor: <Text style={{ color: textPrimary, fontWeight: '600' }}>{selectedLog.userName || selectedLog.actorName || 'System'} ({selectedLog.userRole || 'N/A'})</Text>
                  </Text>
                  <Text style={{ fontSize: 12, color: textSecondary }}>
                    Module: <Text style={{ color: textPrimary, fontWeight: '600' }}>{selectedLog.entityType || '-'}</Text>
                  </Text>
                  <Text style={{ fontSize: 12, color: textSecondary }}>
                    Action: <Text style={{ color: textPrimary, fontWeight: '600' }}>{selectedLog.actionPerformed || selectedLog.action || '-'}</Text>
                  </Text>
                  <Text style={{ fontSize: 12, color: textSecondary }}>
                    Entity ID: <Text style={{ color: textPrimary, fontWeight: '600' }}>{selectedLog.entityId || '-'}</Text>
                  </Text>
                  {!!selectedLog.description && (
                    <Text style={{ fontSize: 12, color: textSecondary }}>
                      Description: <Text style={{ color: textPrimary }}>{selectedLog.description}</Text>
                    </Text>
                  )}
                </View>

                <Text style={{ fontSize: 13, fontWeight: '700', color: textPrimary, marginBottom: 8 }}>
                  Modified Fields
                </Text>
                {renderModifiedFields(selectedLog.modifiedFields || selectedLog.changes || selectedLog.metadata)}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  heading: { fontSize: 18, fontWeight: '800' },
  iconBtn: { width: 38, height: 38, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  summaryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  summaryCard: { width: '48.5%', padding: 12, borderRadius: 12, borderWidth: 1 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1, marginBottom: 10 },
  searchInput: { flex: 1, fontSize: 13, paddingVertical: 4 },
  filterToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  filterBox: { padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 12 },
  filterLabel: { fontSize: 11, fontWeight: '700', marginBottom: 6, textTransform: 'uppercase' },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1 },
  smallInput: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12 },
  clearBtn: { alignSelf: 'flex-end', paddingVertical: 4 },
  emptyCard: { padding: 28, borderRadius: 14, borderWidth: 1, alignItems: 'center' },
  logCard: { padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 10 },
  logHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  logFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, paddingTop: 8, borderTopWidth: 0.5, borderTopColor: 'rgba(148,163,184,0.25)' },
  paginationRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 },
  pageBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, borderWidth: 1 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 16 },
  modalCard: { borderRadius: 16, borderWidth: 1, padding: 16 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
});

export default AuditLogsModule;
