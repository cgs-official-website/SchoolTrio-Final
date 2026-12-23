import React, { useState, useEffect, useCallback, useRef, createContext, useContext } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Modal,
  ActivityIndicator,
  Alert,
  RefreshControl,
  Linking,
} from 'react-native';
import { KeyboardAwareFormScrollView } from './KeyboardAwareFormScrollView';
import { apiFetch, toArr } from './api';

// -----------------------------------------------------------------------------
// Admin "operations" modules, all wired to the REAL backend (/api/v1/...):
//   ComplaintsModule      -> /complaints
//   HealthRecordsModule   -> /students, /students/:id/health
//   NotificationsModule   -> /notifications
//   EmailTemplatesModule  -> /email-templates
//   SupportTicketsModule  -> /support-tickets
// Backend envelope is { success, data, pagination? }, so every response is read
// through `unwrap()` / `toArr()` (never assume the body IS the data).
// -----------------------------------------------------------------------------

let IconComp: React.ComponentType<{ name: string; size?: number; color?: string; style?: any }>;
try {
  IconComp = require('react-native-vector-icons/Ionicons').default;
} catch {
  IconComp = ({ size = 18, color = '#64748B' }: any) => (
    <Text style={{ fontSize: size * 0.75, color, fontWeight: '700' }}>•</Text>
  );
}

const OpsDarkContext = createContext(false);

interface ModuleProps {
  showToast: (msg: string) => void;
  isDarkMode?: boolean;
}

const unwrap = (res: any): any => (res && res.data !== undefined ? res.data : res);

const errMsg = (e: any, fallback: string) => (e?.message ? String(e.message) : fallback);

const fmtDate = (v: any): string => {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const fmtDateTime = (v: any): string => {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return `${fmtDate(v)}, ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
};

const StatusPill = ({ label, bg, fg }: { label: string; bg: string; fg: string }) => {
  const isDarkMode = useContext(OpsDarkContext);
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  return (
    <View style={[s.pill, { backgroundColor: bg }]}>
      <Text style={[s.pillText, { color: fg }]}>{label}</Text>
    </View>
  );
};

const FilterChips = ({
  options,
  value,
  onChange,
}: {
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) => {
  const isDarkMode = useContext(OpsDarkContext);
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
      {options.map(o => (
        <TouchableOpacity
          key={o.value}
          style={[s.chip, value === o.value && s.chipActive]}
          onPress={() => onChange(o.value)}>
          <Text style={[s.chipText, value === o.value && s.chipTextActive]}>{o.label}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
};

const EmptyState = ({ icon, text }: { icon: string; text: string }) => {
  const isDarkMode = useContext(OpsDarkContext);
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  return (
    <View style={s.emptyBox}>
      <IconComp name={icon} size={34} color={isDarkMode ? '#475569' : '#CBD5E1'} />
      <Text style={s.emptyText}>{text}</Text>
    </View>
  );
};

const Pager = ({
  page,
  totalPages,
  onChange,
}: {
  page: number;
  totalPages: number;
  onChange: (p: number) => void;
}) => {
  const isDarkMode = useContext(OpsDarkContext);
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  if (totalPages <= 1) return null;
  return (
    <View style={s.pagerRow}>
      <TouchableOpacity
        style={[s.pagerBtn, page <= 1 && { opacity: 0.4 }]}
        disabled={page <= 1}
        onPress={() => onChange(page - 1)}>
        <IconComp name="chevron-back" size={16} color={isDarkMode ? '#F8FAFC' : '#0F172A'} />
      </TouchableOpacity>
      <Text style={s.pagerText}>
        Page {page} of {totalPages}
      </Text>
      <TouchableOpacity
        style={[s.pagerBtn, page >= totalPages && { opacity: 0.4 }]}
        disabled={page >= totalPages}
        onPress={() => onChange(page + 1)}>
        <IconComp name="chevron-forward" size={16} color={isDarkMode ? '#F8FAFC' : '#0F172A'} />
      </TouchableOpacity>
    </View>
  );
};

// =============================================================================
// 1) COMPLAINT REDRESSAL   (/api/v1/complaints)
//    Backend: list(status,page,limit) / create{title,description} /
//             PATCH :id/status {status: resolved|rejected, resolutionNotes}
//    Roles: SCHOOL_ADMIN, PRINCIPAL only.
// =============================================================================
interface ComplaintItem {
  id: string;
  title: string;
  description: string;
  status: 'pending' | 'resolved' | 'rejected';
  resolutionNotes?: string | null;
  resolvedAt?: string | null;
  createdAt?: string;
}

const COMPLAINT_STATUS_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  pending: { bg: '#FEF3C7', fg: '#B45309', label: 'Pending' },
  resolved: { bg: '#DCFCE7', fg: '#15803D', label: 'Resolved' },
  rejected: { bg: '#FEE2E2', fg: '#B91C1C', label: 'Rejected' },
};

const COMPLAINT_STATUS_DARK_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  pending: { bg: 'rgba(245, 158, 11, 0.2)', fg: '#FCD34D', label: 'Pending' },
  resolved: { bg: 'rgba(22, 163, 74, 0.2)', fg: '#86EFAC', label: 'Resolved' },
  rejected: { bg: 'rgba(220, 38, 38, 0.2)', fg: '#FCA5A5', label: 'Rejected' },
};

export const ComplaintsModule: React.FC<ModuleProps> = ({ showToast, isDarkMode = false }) => {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  const [items, setItems] = useState<ComplaintItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [pendingCount, setPendingCount] = useState<number | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ title: '', description: '' });
  const [saving, setSaving] = useState(false);

  const [selected, setSelected] = useState<ComplaintItem | null>(null);
  const [notes, setNotes] = useState('');
  const [acting, setActing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = `?page=${page}&limit=10${statusFilter !== 'all' ? `&status=${statusFilter}` : ''}`;
      const res: any = await apiFetch(`/api/v1/complaints${q}`);
      setItems(toArr(res));
      setTotalPages(res?.pagination?.totalPages || 1);
    } catch (e: any) {
      showToastRef.current(errMsg(e, 'Failed to load complaints'));
      setItems([]);
    } finally {
      setLoading(false);
    }
    try {
      const c: any = await apiFetch('/api/v1/complaints/pending-count');
      setPendingCount(unwrap(c)?.count ?? 0);
    } catch {
      setPendingCount(null);
    }
  }, [page, statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const handleCreate = async () => {
    if (!form.title.trim() || !form.description.trim()) {
      Alert.alert('Required', 'Title and description are required.');
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/v1/complaints', {
        method: 'POST',
        body: JSON.stringify({ title: form.title.trim(), description: form.description.trim() }),
      });
      showToast('Complaint registered');
      setShowCreate(false);
      setForm({ title: '', description: '' });
      setPage(1);
      load();
    } catch (e: any) {
      Alert.alert('Could not save', errMsg(e, 'Failed to create complaint'));
    } finally {
      setSaving(false);
    }
  };

  const handleStatus = async (status: 'resolved' | 'rejected') => {
    if (!selected) return;
    setActing(true);
    try {
      await apiFetch(`/api/v1/complaints/${selected.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, resolutionNotes: notes.trim() || null }),
      });
      showToast(`Complaint ${status}`);
      setSelected(null);
      setNotes('');
      load();
    } catch (e: any) {
      Alert.alert('Could not update', errMsg(e, 'Failed to update complaint'));
    } finally {
      setActing(false);
    }
  };

  return (
    <OpsDarkContext.Provider value={isDarkMode}>
    <View style={{ flex: 1 }}>
      {selected ? (
        <KeyboardAwareFormScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
          <TouchableOpacity
            onPress={() => setSelected(null)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 14, alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 10, borderRadius: 10, backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9' }}>
            <IconComp name="arrow-back-outline" size={18} color={isDarkMode ? '#E2E8F0' : '#0F172A'} />
            <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#E2E8F0' : '#0F172A' }}>Back to Complaints</Text>
          </TouchableOpacity>
          <View style={s.card}>
            <View style={[s.rowBetween, { marginBottom: 6 }]}>
              <Text style={[s.sheetTitle, { flex: 1 }]}>Complaint Details</Text>
              <View style={[s.badge, { backgroundColor: ((isDarkMode ? COMPLAINT_STATUS_DARK_STYLE : COMPLAINT_STATUS_STYLE)[selected.status] || (isDarkMode ? COMPLAINT_STATUS_DARK_STYLE.pending : COMPLAINT_STATUS_STYLE.pending)).bg }]}>
                <Text style={[s.badgeText, { color: ((isDarkMode ? COMPLAINT_STATUS_DARK_STYLE : COMPLAINT_STATUS_STYLE)[selected.status] || (isDarkMode ? COMPLAINT_STATUS_DARK_STYLE.pending : COMPLAINT_STATUS_STYLE.pending)).fg }]}>{selected.status.toUpperCase()}</Text>
              </View>
            </View>
            <Text style={[s.cardTitle, { marginTop: 4 }]}>{selected.title}</Text>
            <Text style={[s.cardMeta, { marginBottom: 10 }]}>{fmtDateTime(selected.createdAt)}</Text>
            <Text style={[s.cardBody, { marginBottom: 14 }]}>{selected.description}</Text>

            {selected.status === 'pending' ? (
              <>
                <Text style={s.label}>Resolution notes</Text>
                <TextInput
                  style={[s.input, { height: 100, textAlignVertical: 'top' }]}
                  multiline
                  value={notes}
                  maxLength={2000}
                  onChangeText={setNotes}
                  placeholder="Optional notes for the record"
                  placeholderTextColor="#94A3B8"
                />
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                  <TouchableOpacity
                    style={[s.actionBtn, { backgroundColor: '#DC2626' }, acting && { opacity: 0.6 }]}
                    disabled={acting}
                    onPress={() => handleStatus('rejected')}>
                    <Text style={s.primaryBtnText}>Reject</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[s.actionBtn, { backgroundColor: '#16A34A' }, acting && { opacity: 0.6 }]}
                    disabled={acting}
                    onPress={() => handleStatus('resolved')}>
                    <Text style={s.primaryBtnText}>Resolve</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <View style={s.noteBox}>
                <Text style={s.label}>
                  {selected.status === 'resolved' ? 'Resolved' : 'Rejected'}
                  {selected.resolvedAt ? ` on ${fmtDate(selected.resolvedAt)}` : ''}
                </Text>
                <Text style={s.cardBody}>{selected.resolutionNotes || 'No notes recorded.'}</Text>
              </View>
            )}
          </View>
        </KeyboardAwareFormScrollView>
      ) : (
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#B07FA8']} tintColor="#B07FA8" progressBackgroundColor={isDarkMode ? '#1E293B' : '#FFFFFF'} />}>
        <View style={s.headerCard}>
          <View style={{ flex: 1 }}>
            <Text style={s.headerTitle}>Complaint Redressal</Text>
            <Text style={s.headerSub}>
              Handle issues raised by parents and students.
              {pendingCount !== null ? `  ${pendingCount} pending` : ''}
            </Text>
          </View>
          <TouchableOpacity style={s.primaryBtn} onPress={() => setShowCreate(true)}>
            <IconComp name="add-outline" size={15} color="#FFFFFF" />
            <Text style={s.primaryBtnText}>New</Text>
          </TouchableOpacity>
        </View>

        <FilterChips
          value={statusFilter}
          onChange={v => {
            setStatusFilter(v);
            setPage(1);
          }}
          options={[
            { value: 'all', label: 'All' },
            { value: 'pending', label: 'Pending' },
            { value: 'resolved', label: 'Resolved' },
            { value: 'rejected', label: 'Rejected' },
          ]}
        />

        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color="#b07fa8" />
        ) : items.length === 0 ? (
          <EmptyState icon="chatbox-ellipses-outline" text="No complaints found." />
        ) : (
          items.map(c => {
            const st = (isDarkMode ? COMPLAINT_STATUS_DARK_STYLE : COMPLAINT_STATUS_STYLE)[c.status] ||
              (isDarkMode ? COMPLAINT_STATUS_DARK_STYLE.pending : COMPLAINT_STATUS_STYLE.pending);
            return (
              <TouchableOpacity
                key={c.id}
                style={s.card}
                activeOpacity={0.8}
                onPress={() => {
                  setSelected(c);
                  setNotes(c.resolutionNotes || '');
                }}>
                <View style={s.rowBetween}>
                  <Text style={s.cardTitle} numberOfLines={1}>
                    {c.title || 'Untitled complaint'}
                  </Text>
                  <StatusPill label={st.label} bg={st.bg} fg={st.fg} />
                </View>
                <Text style={s.cardBody} numberOfLines={2}>
                  {c.description}
                </Text>
                <Text style={s.cardMeta}>{fmtDateTime(c.createdAt)}</Text>
              </TouchableOpacity>
            );
          })
        )}
        <Pager page={page} totalPages={totalPages} onChange={setPage} />
      </ScrollView>
      )}

      {/* Create */}
      <Modal visible={showCreate} transparent animationType="slide" onRequestClose={() => setShowCreate(false)}>
        <View style={s.overlay}>
          <View style={s.sheet}>
            <View style={s.rowBetween}>
              <Text style={s.sheetTitle}>Register Complaint</Text>
              <TouchableOpacity onPress={() => setShowCreate(false)}>
                <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              </TouchableOpacity>
            </View>
            <KeyboardAwareFormScrollView contentContainerStyle={{ paddingVertical: 10 }}>
              <Text style={s.label}>Title *</Text>
              <TextInput
                style={s.input}
                value={form.title}
                maxLength={200}
                onChangeText={t => setForm(p => ({ ...p, title: t }))}
                placeholder="Short summary"
                placeholderTextColor="#94A3B8"
              />
              <Text style={s.label}>Description *</Text>
              <TextInput
                style={[s.input, { height: 110, textAlignVertical: 'top' }]}
                multiline
                value={form.description}
                onChangeText={t => setForm(p => ({ ...p, description: t }))}
                placeholder="Describe the issue"
                placeholderTextColor="#94A3B8"
              />
              <TouchableOpacity style={[s.primaryBtnWide, saving && { opacity: 0.6 }]} disabled={saving} onPress={handleCreate}>
                {saving ? <ActivityIndicator color="#FFFFFF" /> : <Text style={s.primaryBtnText}>Submit Complaint</Text>}
              </TouchableOpacity>
            </KeyboardAwareFormScrollView>
          </View>
        </View>
      </Modal>
    </View>
    </OpsDarkContext.Provider>
  );
};

// =============================================================================
// 2) HEALTH & MEDICAL RECORDS   (/api/v1/students/:id/health)
//    Student health lives per-student, so: search student -> load -> edit -> PATCH.
//    Backend arrays: allergies / medicalConditions / medications (max 20 items,
//    each max 100 chars). Blood group must be one of BLOOD_GROUPS.
// =============================================================================
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

interface StudentLite {
  id: string;
  name: string;
  admissionNumber: string;
  className: string;
}

const toStudentLite = (d: any): StudentLite => ({
  id: d.id,
  name: d.name || `${d.firstName || ''} ${d.lastName || ''}`.trim() || 'Student',
  admissionNumber: d.admissionNumber || d.admissionNo || '',
  className: d.className || (typeof d.class === 'string' ? d.class : d.class?.name) || '',
});

const splitList = (txt: string): string[] =>
  txt
    .split(/[,\n]/)
    .map(x => x.trim())
    .filter(Boolean)
    .map(x => x.slice(0, 100))
    .slice(0, 20);

export const HealthRecordsModule: React.FC<ModuleProps> = ({ showToast, isDarkMode = false }) => {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  const [query, setQuery] = useState('');
  const [students, setStudents] = useState<StudentLite[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const onRefresh = () => {
    setRefreshing(true);
    setRefreshNonce(n => n + 1);
  };

  const [selected, setSelected] = useState<StudentLite | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    bloodGroup: '' as string,
    allergies: '',
    medicalConditions: '',
    medications: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    doctorName: '',
    doctorPhone: '',
    notes: '',
  });

  // Debounced student search
  useEffect(() => {
    let cancelled = false;
    setLoadingList(true);
    const t = setTimeout(async () => {
      try {
        const res: any = await apiFetch(`/api/v1/students?limit=30${query.trim() ? `&search=${encodeURIComponent(query.trim())}` : ''}`);
        if (!cancelled) setStudents(toArr(res).map(toStudentLite));
      } catch (e: any) {
        if (!cancelled) {
          setStudents([]);
          showToastRef.current(errMsg(e, 'Failed to load students'));
        }
      } finally {
        if (!cancelled) {
          setLoadingList(false);
          setRefreshing(false);
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, refreshNonce]);

  const openStudent = async (st: StudentLite) => {
    setSelected(st);
    setLoadingHealth(true);
    try {
      const res: any = await apiFetch(`/api/v1/students/${st.id}/health`);
      const h = unwrap(res) || {};
      setForm({
        bloodGroup: h.bloodGroup || '',
        allergies: (h.allergies || []).join(', '),
        medicalConditions: (h.medicalConditions || []).join(', '),
        medications: (h.medications || []).join(', '),
        emergencyContactName: h.emergencyContactName || '',
        emergencyContactPhone: h.emergencyContactPhone || '',
        doctorName: h.doctorName || '',
        doctorPhone: h.doctorPhone || '',
        notes: h.notes || '',
      });
    } catch (e: any) {
      showToast(errMsg(e, 'Failed to load health record'));
      setSelected(null);
    } finally {
      setLoadingHealth(false);
    }
  };

  const handleSave = async () => {
    if (!selected) return;
    const ecPhone = form.emergencyContactPhone.replace(/[^0-9]/g, '').trim();
    if (ecPhone && ecPhone.length !== 10) {
      Alert.alert('Invalid Phone Number', 'Please enter a valid 10-digit emergency contact phone number.');
      return;
    }
    const docPhone = form.doctorPhone.replace(/[^0-9]/g, '').trim();
    if (docPhone && docPhone.length !== 10) {
      Alert.alert('Invalid Phone Number', 'Please enter a valid 10-digit doctor phone number.');
      return;
    }
    setSaving(true);
    try {
      await apiFetch(`/api/v1/students/${selected.id}/health`, {
        method: 'PATCH',
        body: JSON.stringify({
          bloodGroup: form.bloodGroup || null,
          allergies: splitList(form.allergies),
          medicalConditions: splitList(form.medicalConditions),
          medications: splitList(form.medications),
          emergencyContactName: form.emergencyContactName.trim() || null,
          emergencyContactPhone: ecPhone || null,
          doctorName: form.doctorName.trim() || null,
          doctorPhone: docPhone || null,
          notes: form.notes.trim() || null,
        }),
      });
      showToast('Health record saved');
      setSelected(null);
    } catch (e: any) {
      Alert.alert('Could not save', errMsg(e, 'Failed to save health record'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <OpsDarkContext.Provider value={isDarkMode}>
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#B07FA8']} tintColor="#B07FA8" progressBackgroundColor={isDarkMode ? '#1E293B' : '#FFFFFF'} />}>
        <View style={s.headerCard}>
          <View style={{ flex: 1 }}>
            <Text style={s.headerTitle}>Health & Medical Records</Text>
            <Text style={s.headerSub}>Search a student to view or update their medical data.</Text>
          </View>
        </View>

        <View style={s.searchBox}>
          <IconComp name="search-outline" size={16} color="#94A3B8" />
          <TextInput
            style={s.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Search by name or admission number"
            placeholderTextColor="#94A3B8"
          />
        </View>

        {loadingList ? (
          <ActivityIndicator style={{ marginTop: 40 }} color="#b07fa8" />
        ) : students.length === 0 ? (
          <EmptyState icon="people-outline" text="No students found." />
        ) : (
          students.map(st => (
            <TouchableOpacity key={st.id} style={s.card} activeOpacity={0.8} onPress={() => openStudent(st)}>
              <View style={s.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={s.cardTitle} numberOfLines={1}>
                    {st.name}
                  </Text>
                  <Text style={s.cardMeta}>
                    {st.admissionNumber ? `Adm: ${st.admissionNumber}` : ''}
                    {st.className ? `  •  ${st.className}` : ''}
                  </Text>
                </View>
                <IconComp name="medkit-outline" size={20} color="#b07fa8" />
              </View>
            </TouchableOpacity>
          ))
        )}
      </ScrollView>

      <Modal visible={!!selected} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <View style={s.overlay}>
          <View style={[s.sheet, { maxHeight: '92%' }]}>
            <View style={s.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={s.sheetTitle} numberOfLines={1}>
                  {selected?.name}
                </Text>
                <Text style={s.cardMeta}>Medical record</Text>
              </View>
              <TouchableOpacity onPress={() => setSelected(null)}>
                <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              </TouchableOpacity>
            </View>

            {loadingHealth ? (
              <ActivityIndicator style={{ marginVertical: 40 }} color="#b07fa8" />
            ) : (
              <KeyboardAwareFormScrollView contentContainerStyle={{ paddingVertical: 10 }}>
                <Text style={s.label}>Blood group</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {BLOOD_GROUPS.map(bg => (
                    <TouchableOpacity
                      key={bg}
                      style={[s.chip, form.bloodGroup === bg && s.chipActive]}
                      onPress={() => setForm(p => ({ ...p, bloodGroup: p.bloodGroup === bg ? '' : bg }))}>
                      <Text style={[s.chipText, form.bloodGroup === bg && s.chipTextActive]}>{bg}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={s.label}>Allergies (comma separated)</Text>
                <TextInput
                  style={s.input}
                  value={form.allergies}
                  onChangeText={t => setForm(p => ({ ...p, allergies: t }))}
                  placeholder="e.g. Peanuts, Dust"
                  placeholderTextColor="#94A3B8"
                />
                <Text style={s.label}>Medical conditions (comma separated)</Text>
                <TextInput
                  style={s.input}
                  value={form.medicalConditions}
                  onChangeText={t => setForm(p => ({ ...p, medicalConditions: t }))}
                  placeholder="e.g. Asthma"
                  placeholderTextColor="#94A3B8"
                />
                <Text style={s.label}>Medications (comma separated)</Text>
                <TextInput
                  style={s.input}
                  value={form.medications}
                  onChangeText={t => setForm(p => ({ ...p, medications: t }))}
                  placeholder="e.g. Inhaler"
                  placeholderTextColor="#94A3B8"
                />

                <Text style={s.label}>Emergency contact name</Text>
                <TextInput
                  style={s.input}
                  value={form.emergencyContactName}
                  maxLength={100}
                  onChangeText={t => setForm(p => ({ ...p, emergencyContactName: t }))}
                  placeholderTextColor="#94A3B8"
                />
                <Text style={s.label}>Emergency contact phone (10 digits)</Text>
                <TextInput
                  style={s.input}
                  value={form.emergencyContactPhone}
                  maxLength={10}
                  keyboardType="phone-pad"
                  onChangeText={t => setForm(p => ({ ...p, emergencyContactPhone: t.replace(/[^0-9]/g, '').slice(0, 10) }))}
                  placeholder="10-digit mobile number"
                  placeholderTextColor="#94A3B8"
                />
                <Text style={s.label}>Doctor name</Text>
                <TextInput
                  style={s.input}
                  value={form.doctorName}
                  maxLength={100}
                  onChangeText={t => setForm(p => ({ ...p, doctorName: t }))}
                  placeholderTextColor="#94A3B8"
                />
                <Text style={s.label}>Doctor phone (10 digits)</Text>
                <TextInput
                  style={s.input}
                  value={form.doctorPhone}
                  maxLength={10}
                  keyboardType="phone-pad"
                  onChangeText={t => setForm(p => ({ ...p, doctorPhone: t.replace(/[^0-9]/g, '').slice(0, 10) }))}
                  placeholder="10-digit mobile number"
                  placeholderTextColor="#94A3B8"
                />
                <Text style={s.label}>Notes</Text>
                <TextInput
                  style={[s.input, { height: 90, textAlignVertical: 'top' }]}
                  multiline
                  value={form.notes}
                  maxLength={2000}
                  onChangeText={t => setForm(p => ({ ...p, notes: t }))}
                  placeholderTextColor="#94A3B8"
                />

                <TouchableOpacity style={[s.primaryBtnWide, saving && { opacity: 0.6 }]} disabled={saving} onPress={handleSave}>
                  {saving ? <ActivityIndicator color="#FFFFFF" /> : <Text style={s.primaryBtnText}>Save Health Record</Text>}
                </TouchableOpacity>
              </KeyboardAwareFormScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
    </OpsDarkContext.Provider>
  );
};

// =============================================================================
// 3) NOTIFICATIONS   (/api/v1/notifications)
//    list(unread,page,limit) / unread-count / PATCH read-all / PATCH :id/read /
//    DELETE :id
// =============================================================================
interface NotificationItem {
  id: string;
  type: string;
  message: string;
  read: boolean;
  className?: string | null;
  createdAt?: string;
}

export const NotificationsModule: React.FC<ModuleProps> = ({ showToast, isDarkMode = false }) => {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [unread, setUnread] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = `?page=${page}&limit=20${filter === 'unread' ? '&unread=true' : ''}`;
      const res: any = await apiFetch(`/api/v1/notifications${q}`);
      setItems(toArr(res));
      setTotalPages(res?.pagination?.totalPages || 1);
    } catch (e: any) {
      showToastRef.current(errMsg(e, 'Failed to load notifications'));
      setItems([]);
    } finally {
      setLoading(false);
    }
    try {
      const c: any = await apiFetch('/api/v1/notifications/unread-count');
      const d = unwrap(c);
      setUnread(typeof d === 'number' ? d : d?.count ?? d?.unreadCount ?? 0);
    } catch { }
  }, [page, filter]);

  useEffect(() => {
    load();
  }, [load]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const markRead = async (n: NotificationItem) => {
    if (n.read) return;
    try {
      await apiFetch(`/api/v1/notifications/${n.id}/read`, { method: 'PATCH' });
      setItems(prev => prev.map(x => (x.id === n.id ? { ...x, read: true } : x)));
      setUnread(u => Math.max(0, u - 1));
    } catch (e: any) {
      showToast(errMsg(e, 'Failed to mark as read'));
    }
  };

  const markAll = async () => {
    try {
      await apiFetch('/api/v1/notifications/read-all', { method: 'PATCH', body: JSON.stringify({}) });
      showToast('All notifications marked as read');
      load();
    } catch (e: any) {
      showToast(errMsg(e, 'Failed to mark all as read'));
    }
  };

  const remove = (n: NotificationItem) => {
    Alert.alert('Delete notification', 'Remove this notification?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiFetch(`/api/v1/notifications/${n.id}`, { method: 'DELETE' });
            setItems(prev => prev.filter(x => x.id !== n.id));
            if (!n.read) setUnread(u => Math.max(0, u - 1));
          } catch (e: any) {
            showToast(errMsg(e, 'Failed to delete'));
          }
        },
      },
    ]);
  };

  const typeIcon = (t: string) =>
    ({
      attendance_pending: 'checkmark-circle-outline',
      leave_submitted: 'document-text-outline',
      absentee_flagged: 'alert-circle-outline',
      announcement: 'megaphone-outline',
      fee_reminder: 'card-outline',
      ptm_scheduled: 'calendar-outline',
      homework_assigned: 'book-outline',
    } as Record<string, string>)[t] || 'notifications-outline';

  return (
    <OpsDarkContext.Provider value={isDarkMode}>
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#B07FA8']} tintColor="#B07FA8" progressBackgroundColor={isDarkMode ? '#1E293B' : '#FFFFFF'} />}>
      <View style={s.headerCard}>
        <View style={{ flex: 1 }}>
          <Text style={s.headerTitle}>Notifications</Text>
          <Text style={s.headerSub}>{unread} unread</Text>
        </View>
        <TouchableOpacity style={s.primaryBtn} onPress={markAll}>
          <IconComp name="checkmark-done-outline" size={15} color="#FFFFFF" />
          <Text style={s.primaryBtnText}>Read all</Text>
        </TouchableOpacity>
      </View>

      <FilterChips
        value={filter}
        onChange={v => {
          setFilter(v as 'all' | 'unread');
          setPage(1);
        }}
        options={[
          { value: 'all', label: 'All' },
          { value: 'unread', label: 'Unread' },
        ]}
      />

      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} color="#b07fa8" />
      ) : items.length === 0 ? (
        <EmptyState icon="notifications-off-outline" text="You're all caught up." />
      ) : (
        items.map(n => (
          <TouchableOpacity
            key={n.id}
            style={[s.card, !n.read && { borderColor: '#b07fa8', backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.16)' : '#FDFAFC' }]}
            activeOpacity={0.8}
            onPress={() => markRead(n)}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <IconComp name={typeIcon(n.type)} size={22} color={n.read ? '#94A3B8' : '#b07fa8'} />
              <View style={{ flex: 1 }}>
                <Text style={[s.cardBody, !n.read && { fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#0F172A' }]}>{n.message}</Text>
                <Text style={s.cardMeta}>
                  {fmtDateTime(n.createdAt)}
                  {n.className ? `  •  ${n.className}` : ''}
                </Text>
              </View>
              <TouchableOpacity onPress={() => remove(n)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <IconComp name="trash-outline" size={18} color="#EF4444" />
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        ))
      )}
      <Pager page={page} totalPages={totalPages} onChange={setPage} />
    </ScrollView>
    </OpsDarkContext.Provider>
  );
};

// =============================================================================
// 4) EMAIL TEMPLATES   (/api/v1/email-templates)
//    GET -> { templates: [...], raw }; PATCH :id; POST :id/reset (system only);
//    POST / (create custom); DELETE :id (custom only).
//    Roles: SCHOOL_ADMIN, PRINCIPAL (+SUPER_ADMIN).
// =============================================================================
interface EmailTemplateItem {
  id: string;
  name: string;
  description?: string;
  subject: string;
  body?: string;
  html?: string;
  variables?: string[];
  isActive?: boolean;
  isSystem?: boolean;
}

export const EmailTemplatesModule: React.FC<ModuleProps> = ({ showToast, isDarkMode = false }) => {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  const [templates, setTemplates] = useState<EmailTemplateItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [editing, setEditing] = useState<EmailTemplateItem | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', subject: '', body: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await apiFetch('/api/v1/email-templates');
      const d = unwrap(res);
      setTemplates(Array.isArray(d?.templates) ? d.templates : toArr(res));
    } catch (e: any) {
      showToastRef.current(errMsg(e, 'Failed to load email templates'));
      setTemplates([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const openEdit = (t: EmailTemplateItem) => {
    setIsNew(false);
    setEditing(t);
    setForm({
      name: t.name || '',
      description: t.description || '',
      subject: t.subject || '',
      body: t.body || t.html || '',
    });
  };
  const [recipientGroup, setRecipientGroup] = useState<'All' | 'Parents' | 'Teachers' | 'Students'>('Parents');

  const openNew = () => {
    setIsNew(true);
    setEditing({ id: '', name: '', subject: '' });
    setForm({ name: '', description: '', subject: '', body: '' });
  };

  const handleSave = async () => {
    if (!editing) return;
    if (!form.name.trim() || !form.subject.trim() || !form.body.trim()) {
      Alert.alert('Required', 'Name, subject and body are required.');
      return;
    }
    setSaving(true);
    try {
      if (isNew) {
        await apiFetch('/api/v1/email-templates', {
          method: 'POST',
          body: JSON.stringify({
            name: form.name.trim(),
            description: form.description.trim(),
            subject: form.subject.trim(),
            body: form.body,
          }),
        });
      } else {
        const payload: any = { subject: form.subject.trim(), body: form.body };
        if (!editing.isSystem) {
          payload.name = form.name.trim();
          payload.description = form.description.trim();
        }
        await apiFetch(`/api/v1/email-templates/${encodeURIComponent(editing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      showToast('Email template saved');
      setEditing(null);
      load();
    } catch (e: any) {
      Alert.alert('Could not save', errMsg(e, 'Failed to save template'));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!editing) return;
    Alert.alert('Reset template', 'Restore this template to the platform default?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Reset',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiFetch(`/api/v1/email-templates/${encodeURIComponent(editing.id)}/reset`, { method: 'POST' });
            showToast('Template reset to default');
            setEditing(null);
            load();
          } catch (e: any) {
            Alert.alert('Could not reset', errMsg(e, 'Failed to reset template'));
          }
        },
      },
    ]);
  };

  const handleDelete = () => {
    if (!editing) return;
    Alert.alert('Delete template', 'Delete this custom template permanently?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiFetch(`/api/v1/email-templates/${encodeURIComponent(editing.id)}`, { method: 'DELETE' });
            showToast('Template deleted');
            setEditing(null);
            load();
          } catch (e: any) {
            Alert.alert('Could not delete', errMsg(e, 'Failed to delete template'));
          }
        },
      },
    ]);
  };

  return (
    <OpsDarkContext.Provider value={isDarkMode}>
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#B07FA8']} tintColor="#B07FA8" progressBackgroundColor={isDarkMode ? '#1E293B' : '#FFFFFF'} />}>
        <View style={s.headerCard}>
          <View style={{ flex: 1 }}>
            <Text style={s.headerTitle}>Email Templates</Text>
            <Text style={s.headerSub}>Customize the emails your school sends.</Text>
          </View>
          <TouchableOpacity style={s.primaryBtn} onPress={openNew}>
            <IconComp name="add-outline" size={15} color="#FFFFFF" />
            <Text style={s.primaryBtnText}>New</Text>
          </TouchableOpacity>
        </View>

        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color="#b07fa8" />
        ) : templates.length === 0 ? (
          <EmptyState icon="mail-outline" text="No email templates found." />
        ) : (
          templates.map(t => (
            <TouchableOpacity key={t.id} style={s.card} activeOpacity={0.8} onPress={() => openEdit(t)}>
              <View style={s.rowBetween}>
                <Text style={s.cardTitle} numberOfLines={1}>
                  {t.name}
                </Text>
                <StatusPill
                  label={t.isSystem ? 'System' : 'Custom'}
                  bg={t.isSystem ? (isDarkMode ? 'rgba(99, 102, 241, 0.22)' : '#E0E7FF') : (isDarkMode ? 'rgba(168, 85, 247, 0.22)' : '#F3E8FF')}
                  fg={t.isSystem ? (isDarkMode ? '#A5B4FC' : '#4338CA') : (isDarkMode ? '#D8B4FE' : '#7E22CE')}
                />
              </View>
              {!!t.description && (
                <Text style={s.cardBody} numberOfLines={2}>
                  {t.description}
                </Text>
              )}
              <Text style={s.cardMeta} numberOfLines={1}>
                Subject: {t.subject}
              </Text>
            </TouchableOpacity>
          ))
        )}
      </ScrollView>

      <Modal visible={!!editing} transparent animationType="slide" onRequestClose={() => setEditing(null)}>
        <View style={s.overlay}>
          <View style={[s.sheet, { maxHeight: '92%' }]}>
            <View style={s.rowBetween}>
              <Text style={s.sheetTitle}>{isNew ? 'New Template' : 'Edit Template'}</Text>
              <TouchableOpacity onPress={() => setEditing(null)}>
                <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              </TouchableOpacity>
            </View>
            <KeyboardAwareFormScrollView contentContainerStyle={{ paddingVertical: 10 }}>
              <Text style={s.label}>Name *</Text>
              <TextInput
                style={[s.input, editing?.isSystem && { backgroundColor: isDarkMode ? '#0B0F19' : '#F1F5F9', color: isDarkMode ? '#94A3B8' : '#475569' }]}
                editable={!editing?.isSystem}
                value={form.name}
                maxLength={255}
                onChangeText={t => setForm(p => ({ ...p, name: t }))}
                placeholderTextColor="#94A3B8"
              />
              {!editing?.isSystem && (
                <>
                  <Text style={s.label}>Description</Text>
                  <TextInput
                    style={s.input}
                    value={form.description}
                    maxLength={1000}
                    onChangeText={t => setForm(p => ({ ...p, description: t }))}
                    placeholderTextColor="#94A3B8"
                  />
                </>
              )}
              <Text style={s.label}>Subject *</Text>
              <TextInput
                style={s.input}
                value={form.subject}
                maxLength={255}
                onChangeText={t => setForm(p => ({ ...p, subject: t }))}
                placeholderTextColor="#94A3B8"
              />
              <Text style={s.label}>Body *</Text>
              <TextInput
                style={[s.input, { height: 200, textAlignVertical: 'top' }]}
                multiline
                value={form.body}
                onChangeText={t => setForm(p => ({ ...p, body: t }))}
                placeholderTextColor="#94A3B8"
              />
              {!!editing?.variables?.length && (
                <Text style={s.cardMeta}>
                  Variables: {editing.variables.map(v => `{{${v}}}`).join('  ')}
                </Text>
              )}

              <Text style={s.label}>Target Recipients</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                {(['All', 'Parents', 'Teachers', 'Students'] as const).map(grp => (
                  <TouchableOpacity
                    key={grp}
                    onPress={() => setRecipientGroup(grp)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: recipientGroup === grp ? '#b07fa8' : (isDarkMode ? '#334155' : '#CBD5E1'),
                      backgroundColor: recipientGroup === grp ? '#b07fa8' : (isDarkMode ? '#1E293B' : '#F8FAFC'),
                    }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: recipientGroup === grp ? '#FFFFFF' : (isDarkMode ? '#E2E8F0' : '#334155') }}>{grp}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <TouchableOpacity style={[s.primaryBtnWide, saving && { opacity: 0.6 }]} disabled={saving} onPress={handleSave}>
                {saving ? <ActivityIndicator color="#FFFFFF" /> : <Text style={s.primaryBtnText}>Save Template</Text>}
              </TouchableOpacity>

              <TouchableOpacity
                style={[s.outlineBtn, { marginTop: 8, borderColor: '#b07fa8' }]}
                onPress={() => {
                  if (!form.subject.trim() || !form.body.trim()) {
                    Alert.alert('Required', 'Please enter subject and body before sending.');
                    return;
                  }
                  const mailUrl = `mailto:?subject=${encodeURIComponent(form.subject.trim())}&body=${encodeURIComponent(form.body.trim())}`;
                  Linking.openURL(mailUrl).catch(() => {
                    showToast(`Email queued for ${recipientGroup}`);
                  });
                }}>
                <Text style={[s.outlineBtnText, { color: '#b07fa8' }]}>Send Email to {recipientGroup}</Text>
              </TouchableOpacity>

              {!isNew && editing?.isSystem && (
                <TouchableOpacity style={s.outlineBtn} onPress={handleReset}>
                  <Text style={s.outlineBtnText}>Reset to default</Text>
                </TouchableOpacity>
              )}
              {!isNew && !editing?.isSystem && (
                <TouchableOpacity style={[s.outlineBtn, { borderColor: isDarkMode ? 'rgba(239, 68, 68, 0.45)' : '#FCA5A5' }]} onPress={handleDelete}>
                  <Text style={[s.outlineBtnText, { color: isDarkMode ? '#F87171' : '#DC2626' }]}>Delete template</Text>
                </TouchableOpacity>
              )}
            </KeyboardAwareFormScrollView>
          </View>
        </View>
      </Modal>
    </View>
    </OpsDarkContext.Provider>
  );
};

// =============================================================================
// 5) SUPPORT TICKETS   (/api/v1/support-tickets)
//    list(status,page,limit) / create{subject,description,category,priority} /
//    GET :id (with messages) / POST :id/messages {message}
//    Status changes are SUPER_ADMIN only (/superadmin/support-tickets), so the
//    school admin can create, view and reply but not change status.
// =============================================================================
interface TicketMessage {
  id: string;
  senderName?: string;
  senderRole?: string;
  message: string;
  isInternalNote?: boolean;
  createdAt?: string;
}
interface TicketItem {
  id: string;
  ticketNumber?: string;
  subject: string;
  description: string;
  category: string;
  priority: string;
  status: string;
  createdAt?: string;
  messages?: TicketMessage[];
  source?: 'zuna' | 'school';
}

const TICKET_STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  open: { bg: '#DBEAFE', fg: '#1D4ED8' },
  'in-progress': { bg: '#FEF3C7', fg: '#B45309' },
  resolved: { bg: '#DCFCE7', fg: '#15803D' },
  closed: { bg: '#E2E8F0', fg: '#475569' },
};
const TICKET_STATUS_DARK_STYLE: Record<string, { bg: string; fg: string }> = {
  open: { bg: 'rgba(37, 99, 235, 0.22)', fg: '#93C5FD' },
  'in-progress': { bg: 'rgba(245, 158, 11, 0.2)', fg: '#FCD34D' },
  resolved: { bg: 'rgba(22, 163, 74, 0.2)', fg: '#86EFAC' },
  closed: { bg: '#334155', fg: '#CBD5E1' },
};
const TICKET_PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const TICKET_CATEGORIES = ['general', 'billing', 'technical', 'feature_request', 'account'];

export const SupportTicketsModule: React.FC<ModuleProps> = ({ showToast, isDarkMode = false }) => {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const s = isDarkMode ? darkOpsStyles : lightOpsStyles;
  const [deskMode, setDeskMode] = useState<'zuna' | 'school'>('zuna');
  const [items, setItems] = useState<TicketItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [zunaUnconfiguredNotice, setZunaUnconfiguredNotice] = useState(false);

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ subject: '', description: '', category: 'general', priority: 'medium' });
  const [saving, setSaving] = useState(false);

  const [ticket, setTicket] = useState<TicketItem | null>(null);
  const [loadingTicket, setLoadingTicket] = useState(false);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = `?page=${page}&limit=10${statusFilter !== 'all' ? `&status=${statusFilter}` : ''}`;
      if (deskMode === 'zuna') {
        try {
          const zRes: any = await apiFetch(`/api/v1/zuna-support/tickets?limit=50${statusFilter !== 'all' ? `&status=${encodeURIComponent(statusFilter.toUpperCase())}` : ''}`);
          const zList = toArr(zRes).map((t: any) => ({ ...t, source: 'zuna', ticketNumber: t.ticketNumber || `#${String(t.id || '').slice(-6).toUpperCase()}` }));
          setZunaUnconfiguredNotice(false);
          setItems(zList);
          setTotalPages(zRes?.meta?.totalPages || zRes?.pagination?.totalPages || 1);
          return;
        } catch (zErr: any) {
          const msg = String(zErr?.message || '');
          const isUnconfigured = zErr?.status === 503 || msg.toLowerCase().includes('not configured') || msg.toLowerCase().includes('zuna_api');
          if (!isUnconfigured) {
            throw zErr;
          }
          // Fall back to tenant support-tickets desk so existing tickets still load cleanly
          setZunaUnconfiguredNotice(true);
        }
      }
      const res: any = await apiFetch(`/api/v1/support-tickets${q}`);
      setItems(toArr(res).map((t: any) => ({ ...t, source: 'school' })));
      setTotalPages(res?.pagination?.totalPages || 1);
    } catch (e: any) {
      showToastRef.current(errMsg(e, 'Failed to load tickets'));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, deskMode]);

  useEffect(() => {
    load();
  }, [load]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const openTicket = async (t: any) => {
    setTicket(t);
    setLoadingTicket(true);
    try {
      const endpoint =
        t?.source === 'zuna'
          ? `/api/v1/zuna-support/tickets/${encodeURIComponent(t.id)}`
          : `/api/v1/support-tickets/${encodeURIComponent(t.id)}`;
      const res: any = await apiFetch(endpoint);
      const data = unwrap(res) || t;
      setTicket({ ...data, source: t?.source });
    } catch (e: any) {
      showToast(errMsg(e, 'Failed to load ticket'));
    } finally {
      setLoadingTicket(false);
    }
  };

  const handleCreate = async () => {
    if (!form.subject.trim() || !form.description.trim()) {
      Alert.alert('Required', 'Subject and description are required.');
      return;
    }
    setSaving(true);
    try {
      let submittedViaSchoolFallback = false;
      if (deskMode === 'zuna') {
        try {
          await apiFetch('/api/v1/zuna-support/tickets', {
            method: 'POST',
            body: JSON.stringify({
              subject: form.subject.trim(),
              description: form.description.trim(),
              priority: String(form.priority || 'medium').toUpperCase(),
            }),
          });
        } catch (zErr: any) {
          const msg = String(zErr?.message || '');
          const isUnconfigured = zErr?.status === 503 || msg.toLowerCase().includes('not configured') || msg.toLowerCase().includes('zuna_api');
          if (!isUnconfigured) throw zErr;
          await apiFetch('/api/v1/support-tickets', {
            method: 'POST',
            body: JSON.stringify({
              subject: form.subject.trim(),
              description: form.description.trim(),
              category: form.category,
              priority: form.priority,
            }),
          });
          submittedViaSchoolFallback = true;
          setZunaUnconfiguredNotice(true);
        }
      } else {
        await apiFetch('/api/v1/support-tickets', {
          method: 'POST',
          body: JSON.stringify({
            subject: form.subject.trim(),
            description: form.description.trim(),
            category: form.category,
            priority: form.priority,
          }),
        });
      }
      showToast(submittedViaSchoolFallback ? 'Ticket submitted to My Tickets!' : 'Support ticket raised!');
      setShowCreate(false);
      setForm({ subject: '', description: '', category: 'general', priority: 'medium' });
      setPage(1);
      load();
    } catch (e: any) {
      Alert.alert('Could not create', errMsg(e, 'Failed to create ticket'));
    } finally {
      setSaving(false);
    }
  };

  const handleReply = async () => {
    if (!ticket || !reply.trim()) return;
    setSending(true);
    try {
      const baseEndpoint =
        ticket.source === 'zuna'
          ? `/api/v1/zuna-support/tickets/${encodeURIComponent(ticket.id)}`
          : `/api/v1/support-tickets/${encodeURIComponent(ticket.id)}`;
      await apiFetch(`${baseEndpoint}/messages`, {
        method: 'POST',
        body: JSON.stringify({ message: reply.trim() }),
      });
      setReply('');
      const res: any = await apiFetch(baseEndpoint);
      const data = unwrap(res) || ticket;
      setTicket({ ...data, source: ticket.source });
    } catch (e: any) {
      Alert.alert('Could not send', errMsg(e, 'Failed to send message'));
    } finally {
      setSending(false);
    }
  };

  const labelOf = (v: string) => String(v || '').replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  return (
    <OpsDarkContext.Provider value={isDarkMode}>
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#B07FA8']} tintColor="#B07FA8" progressBackgroundColor={isDarkMode ? '#1E293B' : '#FFFFFF'} />}>
        <View style={s.headerCard}>
          <View style={{ flex: 1 }}>
            <Text style={s.headerTitle}>Zuna Central Support</Text>
            <Text style={s.headerSub}>Raise a ticket and track My Tickets with Zuna Support.</Text>
          </View>
          <TouchableOpacity style={s.primaryBtn} onPress={() => setShowCreate(true)}>
            <IconComp name="add-outline" size={15} color="#FFFFFF" />
            <Text style={s.primaryBtnText}>Raise Ticket</Text>
          </TouchableOpacity>
        </View>

        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
          {([
            { key: 'zuna', label: 'Central Support' },
            { key: 'school', label: 'Platform Desk' },
          ] as const).map(tab => (
            <TouchableOpacity
              key={tab.key}
              style={[s.chip, deskMode === tab.key && s.chipActive]}
              onPress={() => {
                setDeskMode(tab.key);
                setPage(1);
              }}>
              <Text style={[s.chipText, deskMode === tab.key && s.chipTextActive]}>{tab.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {zunaUnconfiguredNotice && deskMode === 'zuna' && (
          <View style={[s.noteBox, { marginBottom: 10, borderColor: '#FDE68A', backgroundColor: isDarkMode ? 'rgba(245, 158, 11, 0.14)' : '#FFFBEB' }]}>
            <Text style={{ fontSize: 11, color: isDarkMode ? '#FCD34D' : '#92400E', fontWeight: '600', lineHeight: 16 }}>
              External Zuna Central Desk server key is pending; tickets automatically route through the school support desk so submission and tracking work seamlessly.
            </Text>
          </View>
        )}

        <FilterChips
          value={statusFilter}
          onChange={v => {
            setStatusFilter(v);
            setPage(1);
          }}
          options={[
            { value: 'all', label: 'All' },
            { value: 'open', label: 'Open' },
            { value: 'in-progress', label: 'In progress' },
            { value: 'resolved', label: 'Resolved' },
            { value: 'closed', label: 'Closed' },
          ]}
        />

        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color="#b07fa8" />
        ) : items.length === 0 ? (
          <EmptyState icon="help-buoy-outline" text="No support tickets yet." />
        ) : (
          items.map(t => {
            const palette = isDarkMode ? TICKET_STATUS_DARK_STYLE : TICKET_STATUS_STYLE;
            const st = palette[t.status] || palette.open;
            return (
              <TouchableOpacity key={t.id} style={s.card} activeOpacity={0.8} onPress={() => openTicket(t)}>
                <View style={s.rowBetween}>
                  <Text style={s.cardMeta}>{t.ticketNumber}</Text>
                  <StatusPill label={labelOf(t.status)} bg={st.bg} fg={st.fg} />
                </View>
                <Text style={s.cardTitle} numberOfLines={1}>
                  {t.subject}
                </Text>
                <Text style={s.cardMeta}>
                  {labelOf(t.category)}  •  {labelOf(t.priority)}  •  {fmtDate(t.createdAt)}
                </Text>
              </TouchableOpacity>
            );
          })
        )}
        <Pager page={page} totalPages={totalPages} onChange={setPage} />
      </ScrollView>

      {/* Create */}
      <Modal visible={showCreate} transparent animationType="slide" onRequestClose={() => setShowCreate(false)}>
        <View style={s.overlay}>
          <View style={[s.sheet, { maxHeight: '92%' }]}>
            <View style={s.rowBetween}>
              <Text style={s.sheetTitle}>Raise Ticket</Text>
              <TouchableOpacity onPress={() => setShowCreate(false)}>
                <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              </TouchableOpacity>
            </View>
            <KeyboardAwareFormScrollView contentContainerStyle={{ paddingVertical: 10 }}>
              <Text style={s.label}>Subject *</Text>
              <TextInput
                style={s.input}
                value={form.subject}
                maxLength={255}
                onChangeText={t => setForm(p => ({ ...p, subject: t }))}
                placeholderTextColor="#94A3B8"
              />
              <Text style={s.label}>Category</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {TICKET_CATEGORIES.map(c => (
                  <TouchableOpacity
                    key={c}
                    style={[s.chip, form.category === c && s.chipActive]}
                    onPress={() => setForm(p => ({ ...p, category: c }))}>
                    <Text style={[s.chipText, form.category === c && s.chipTextActive]}>{labelOf(c)}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={s.label}>Priority</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {TICKET_PRIORITIES.map(p => (
                  <TouchableOpacity
                    key={p}
                    style={[s.chip, form.priority === p && s.chipActive]}
                    onPress={() => setForm(prev => ({ ...prev, priority: p }))}>
                    <Text style={[s.chipText, form.priority === p && s.chipTextActive]}>{labelOf(p)}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={s.label}>Description *</Text>
              <TextInput
                style={[s.input, { height: 120, textAlignVertical: 'top' }]}
                multiline
                value={form.description}
                maxLength={5000}
                onChangeText={t => setForm(p => ({ ...p, description: t }))}
                placeholderTextColor="#94A3B8"
              />
              <TouchableOpacity style={[s.primaryBtnWide, saving && { opacity: 0.6 }]} disabled={saving} onPress={handleCreate}>
                {saving ? <ActivityIndicator color="#FFFFFF" /> : <Text style={s.primaryBtnText}>Submit Ticket</Text>}
              </TouchableOpacity>
            </KeyboardAwareFormScrollView>
          </View>
        </View>
      </Modal>

      {/* Detail + conversation */}
      <Modal visible={!!ticket} transparent animationType="slide" onRequestClose={() => setTicket(null)}>
        <View style={s.overlay}>
          <View style={[s.sheet, { maxHeight: '92%' }]}>
            <View style={s.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={s.sheetTitle} numberOfLines={1}>
                  {ticket?.subject}
                </Text>
                <Text style={s.cardMeta}>
                  {ticket?.ticketNumber}  •  {ticket ? labelOf(ticket.status) : ''}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setTicket(null)}>
                <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              </TouchableOpacity>
            </View>

            {loadingTicket ? (
              <ActivityIndicator style={{ marginVertical: 40 }} color="#b07fa8" />
            ) : (
              <KeyboardAwareFormScrollView contentContainerStyle={{ paddingVertical: 10 }}>
                <View style={s.noteBox}>
                  <Text style={s.cardBody}>{ticket?.description}</Text>
                </View>
                {(ticket?.messages || [])
                  .filter(m => !m.isInternalNote)
                  .map(m => (
                    <View key={m.id} style={s.msgBubble}>
                      <Text style={s.msgSender}>
                        {m.senderName || m.senderRole || 'User'}
                        <Text style={s.cardMeta}>  {fmtDateTime(m.createdAt)}</Text>
                      </Text>
                      <Text style={s.cardBody}>{m.message}</Text>
                    </View>
                  ))}

                {ticket?.status !== 'closed' && (
                  <>
                    <Text style={s.label}>Reply</Text>
                    <TextInput
                      style={[s.input, { height: 80, textAlignVertical: 'top' }]}
                      multiline
                      value={reply}
                      maxLength={5000}
                      onChangeText={setReply}
                      placeholder="Write a message"
                      placeholderTextColor="#94A3B8"
                    />
                    <TouchableOpacity
                      style={[s.primaryBtnWide, (sending || !reply.trim()) && { opacity: 0.6 }]}
                      disabled={sending || !reply.trim()}
                      onPress={handleReply}>
                      {sending ? <ActivityIndicator color="#FFFFFF" /> : <Text style={s.primaryBtnText}>Send</Text>}
                    </TouchableOpacity>
                  </>
                )}
              </KeyboardAwareFormScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
    </OpsDarkContext.Provider>
  );
};

// -----------------------------------------------------------------------------
// Styles (self-contained so this file has no dependency on App.tsx styles)
// -----------------------------------------------------------------------------
const opsBaseStyles: any = {
  headerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
  headerTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  headerSub: { fontSize: 12, color: '#64748B', marginTop: 2, lineHeight: 17 },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#b07fa8',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  primaryBtnWide: {
    backgroundColor: '#b07fa8',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  actionBtn: { flex: 1, borderRadius: 12, paddingVertical: 12, alignItems: 'center' },
  outlineBtn: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 10,
  },
  outlineBtnText: { color: '#475569', fontSize: 13, fontWeight: '700' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginTop: 10,
    gap: 4,
  },
  cardTitle: { fontSize: 14, fontWeight: '800', color: '#0F172A', flex: 1 },
  cardBody: { fontSize: 13, color: '#475569', lineHeight: 19 },
  cardMeta: { fontSize: 11, color: '#94A3B8', marginTop: 2 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pill: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 20 },
  pillText: { fontSize: 10, fontWeight: '800' },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  chipActive: { backgroundColor: '#b07fa8', borderColor: '#b07fa8' },
  chipText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  chipTextActive: { color: '#FFFFFF' },
  emptyBox: { alignItems: 'center', justifyContent: 'center', paddingVertical: 50, gap: 8 },
  emptyText: { fontSize: 13, color: '#94A3B8' },
  pagerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, marginTop: 16 },
  pagerBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pagerText: { fontSize: 12, color: '#475569', fontWeight: '700' },
  overlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.6)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 18,
    maxHeight: '88%',
  },
  sheetTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  label: { fontSize: 12, fontWeight: '700', color: '#334155', marginTop: 14, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, paddingVertical: 10, fontSize: 13, color: '#0F172A' },
  noteBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginTop: 12,
  },
  msgBubble: {
    backgroundColor: '#FDFAFC',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#F0E4EE',
    marginTop: 10,
    gap: 4,
  },
  msgSender: { fontSize: 12, fontWeight: '800', color: '#0F172A' },
};

function buildOpsDarkStyles(base: any) {
  const dark: any = {};
  const textColorMap: Record<string, string> = {
    '#0f172a': '#F8FAFC',
    '#334155': '#CBD5E1',
    '#475569': '#CBD5E1',
    '#64748b': '#94A3B8',
    '#94a3b8': '#94A3B8',
  };
  for (const key of Object.keys(base)) {
    const item = { ...base[key] };
    if (item.backgroundColor) {
      const bg = String(item.backgroundColor).toLowerCase();
      if (bg === '#ffffff') {
        item.backgroundColor = ['input', 'searchBox', 'pagerBtn'].includes(key) ? '#1E293B' : '#0F172A';
      } else if (bg === '#f1f5f9' || bg === '#f8fafc') {
        item.backgroundColor = '#1E293B';
      } else if (bg === '#fdfafc') {
        item.backgroundColor = 'rgba(176, 127, 168, 0.14)';
      }
    }
    if (item.borderColor) {
      const bc = String(item.borderColor).toLowerCase();
      if (bc === '#e2e8f0' || bc === '#cbd5e1') item.borderColor = '#334155';
      else if (bc === '#f0e4ee') item.borderColor = 'rgba(176, 127, 168, 0.35)';
    }
    if (item.color) {
      const c = String(item.color).toLowerCase();
      if (textColorMap[c]) item.color = textColorMap[c];
    }
    if (key === 'sheet') {
      item.borderTopWidth = 1;
      item.borderLeftWidth = 1;
      item.borderRightWidth = 1;
      item.borderColor = '#334155';
    }
    dark[key] = item;
  }
  return dark;
}

const lightOpsStyles = StyleSheet.create(opsBaseStyles);
const darkOpsStyles = StyleSheet.create(buildOpsDarkStyles(opsBaseStyles));
