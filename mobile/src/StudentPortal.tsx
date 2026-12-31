import React, { useState, useEffect, useMemo, useCallback, forwardRef, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput as RNTextInput,
  TextInputProps,
  Modal,
  Alert,
  ActivityIndicator,
  Platform,
  Image,
  Dimensions,
  KeyboardAvoidingView,
  Keyboard,
  BackHandler,
  NativeModules,
  DeviceEventEmitter,
  PermissionsAndroid,
  Linking,
  AppState,
  RefreshControl,
  StatusBar,
  Switch,
  Appearance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const StudentThemeContext = React.createContext<{ isDark: boolean }>({ isDark: false });

const AppStatusBar: React.ComponentType<any> = StatusBar as any;
import Ionicons from 'react-native-vector-icons/Ionicons';
import { KeyboardAwareFormScrollView, KeyboardSafeView, useAndroidKeyboardOverlap } from './KeyboardAwareFormScrollView';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiFetch, toArr, uploadFile, BASE_URL, MARK_CUBAN_SIGNATURE_DATA_URI } from './api';
import {
  buildInvoicePdfString,
  buildLedgerPdfString,
  getInvoiceConcession,
  getInvoiceBalance,
} from './utils/feeInvoicePdf';
import { FitMediaImage, MediaImagePreviewModal } from './ChatMediaViewer';
import { resolveColumns, resolveTotalConfig } from './utils/columnRoles';
import { PerformanceHistory, formatPerformanceMeta } from './components/PerformanceHistory';
import { useGlobalNotifications, sendTestGlobalNotification, NotificationNavTarget } from './GlobalNotificationManager';
import {
  ProfileAvatar,
  loadSavedAvatar,
  pickAndPersistAvatar,
  removeAvatarLocally,
  normalizeAvatarUri,
} from './ProfileAvatar';

const isUuidSP = (v: any): boolean =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// ---------------------------------------------------------------------------
// Shared helpers (added for bug fixes)
// ---------------------------------------------------------------------------

// Device-local YYYY-MM-DD. new Date().toISOString() returns the UTC date, which is still
// "yesterday" in India between 00:00 and 05:30 IST - requests were being filed for the wrong day.
const localDateStr = (d: Date = new Date()): string => {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

// First 10 chars of an ISO date / datetime (YYYY-MM-DD).
const ymd = (v: any): string => String(v || '').slice(0, 10);

// Tolerant list extractor: accepts [..], {data:[..]}, {data:{items:[..]}}, {items:[..]}, etc.
const extractRows = (res: any, depth: number = 0): any[] => {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== 'object' || depth > 3) return [];
  const keys = ['data', 'reportCards', 'items', 'rows', 'results', 'records', 'list'];
  for (const k of keys) {
    const v = res[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      const inner = extractRows(v, depth + 1);
      if (inner.length > 0) return inner;
    }
  }
  return [];
};

const HOMEWORK_STATUS_OPTIONS = ['Not Started', 'In Progress', 'Completed', 'Submitted'] as const;

const getHomeworkStatus = (hw: any, studentId?: string): string => {
  const raw =
    hw?.submission?.status ??
    (studentId && hw?.submissions?.[studentId]?.status) ??
    hw?.studentStatus ??
    hw?.myStatus ??
    'Not Started';
  const matched = HOMEWORK_STATUS_OPTIONS.find(o => o.toLowerCase() === String(raw).toLowerCase());
  return matched || (raw ? String(raw) : 'Not Started');
};

// A homework item counts as done when this student's submission is Completed / Submitted.
const isHomeworkDone = (hw: any, studentId?: string): boolean => {
  const s = getHomeworkStatus(hw, studentId).toLowerCase();
  return s === 'completed' || s === 'submitted';
};

// ----- Minimal dependency-free PDF writer (used for the report card download) -----
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const asciiToBase64 = (str: string): string => {
  let out = '';
  for (let i = 0; i < str.length; i += 3) {
    const a = str.charCodeAt(i);
    const hasB = i + 1 < str.length;
    const hasC = i + 2 < str.length;
    const b = hasB ? str.charCodeAt(i + 1) : 0;
    const c = hasC ? str.charCodeAt(i + 2) : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(n >> 18) & 63] + B64_CHARS[(n >> 12) & 63];
    out += hasB ? B64_CHARS[(n >> 6) & 63] : '=';
    out += hasC ? B64_CHARS[n & 63] : '=';
  }
  return out;
};

// Standard PDF fonts only cover Latin-1, so anything else is replaced with '?'.
const pdfSafe = (s: any): string =>
  String(s ?? '')
    .replace(/\u20B9/g, 'Rs.')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');

// ----- Report Card Normalization & Unified Document Builder (Web ReportCardView.jsx + reportCardAdapter.js parity) -----
const lcStr = (s: any): string => String(s || '').toLowerCase();
const normAlphaNum = (s: any): string => lcStr(s).replace(/[^a-z0-9]/g, '');
const isTotalReportColName = (l: string): boolean =>
  l.startsWith('total') || l.includes('total/') || l.includes('/total') || l.includes('aggregate');
const isHighestReportCol = (c: any): boolean =>
  c?.type === 'highest' || /highest|top\s*(mark|score)/i.test(c?.label || c?.text || '');

const labelForReportEntry = (m: any, examName: string): string => {
  const title = String(m?.title || '');
  const prefix = examName ? `${examName} - ` : '';
  const isExamRow = Boolean(prefix && title.startsWith(prefix));
  const rest = isExamRow ? title.slice(prefix.length) : title;
  const subName = String(m?.subjectName || m?.subject?.name || (typeof m?.subject === 'string' ? m.subject : '') || '').trim();
  if (subName) {
    return !rest || isExamRow || lcStr(rest) === lcStr(subName) ? subName : `${subName} (${rest})`;
  }
  return String(rest || m?.name || 'Assessment');
};

const lookupComponentMark = (compMarks: any, col: any) => {
  if (!compMarks || typeof compMarks !== 'object') return undefined;
  const key = String(col?.key || '');
  if (key && compMarks[key] !== undefined) return compMarks[key];
  const label = String(col?.label || '');
  const colText = String(col?.text || '');
  const candidates = [key, label, colText, colText.split('/')[0], label.split('/')[0]]
    .map(v => String(v || '').trim())
    .filter(Boolean);
  for (const [k, v] of Object.entries(compMarks)) {
    const kl = lcStr(k);
    const kn = normAlphaNum(k);
    for (const c of candidates) {
      if (kl === lcStr(c) || (kn && kn === normAlphaNum(c))) return v;
    }
  }
  return undefined;
};

const normalizeReportTemplateConfig = (config: any) => {
  const c = config && typeof config === 'object' ? config : {};
  const rawTheme = String(c.themeColor || '#c99bc1').trim();
  const themeColor = /^#[0-9a-f]{6}$/i.test(rawTheme) ? rawTheme : '#B07FA8';
  return {
    tableLayout: c.tableLayout || null,
    themeColor,
    rawHtmlTemplate: c.rawHtmlTemplate || null,
    originalDocxName: c.originalDocxName || null,
    assessmentComponents: Array.isArray(c.assessmentComponents) ? c.assessmentComponents : [],
    subjects: Array.isArray(c.subjects) ? c.subjects : [],
    sections: Array.isArray(c.sections) ? c.sections : [],
    structureMetadata: c.structureMetadata || null,
    header: {
      schoolName: c.header?.schoolName || '',
      logoUrl: c.header?.logoUrl || '',
      showLogo: c.header?.showLogo ?? true,
      showAddress: c.header?.showAddress ?? true,
      showPhone: c.header?.showPhone ?? true,
      showEmail: c.header?.showEmail ?? true,
      title: c.header?.title || 'PROGRESS REPORT',
      subtitle: c.header?.subtitle || 'Academic Performance Record',
    },
    studentFields: {
      admissionNo: c.studentFields?.admissionNo ?? true,
      dob: c.studentFields?.dob ?? true,
      fatherName: c.studentFields?.fatherName ?? true,
      motherName: c.studentFields?.motherName ?? true,
      attendance: c.studentFields?.attendance ?? true,
    },
    grading: {
      style: c.grading?.style || 'marks_and_grades',
      columns: Array.isArray(c.grading?.columns) && c.grading.columns.length > 0 ? [...c.grading.columns] : null,
      showTotal: c.grading?.showTotal ?? true,
      showPercentage: c.grading?.showPercentage ?? true,
      showRank: c.grading?.showRank ?? false,
    },
    footer: {
      signatures:
        Array.isArray(c.footer?.signatures) && c.footer.signatures.length > 0
          ? [...c.footer.signatures]
          : ['Class Teacher', 'Principal', 'Parent'],
      gradingScaleText: c.footer?.gradingScaleText ?? '',
      remarks: c.footer?.remarks ?? true,
    },
  };
};

const reportColValue = (entry: any, colName: string, template: any): any => {
  const lower = lcStr(colName);
  if (lower.includes('max')) return entry?.maxMarks ?? entry?.totalMarks ?? entry?.max ?? '-';
  if (lower.includes('grade')) return entry?.grade && entry.grade !== '-' ? entry.grade : (entry?.overallGrade || '-');
  if (entry?.isAbsent) return 'AB';
  if (entry?.isExempt) return 'EX';
  if (!isTotalReportColName(lower) && entry?.componentMarks && typeof entry.componentMarks === 'object') {
    const comp = (template?.assessmentComponents || []).find((c: any) => {
      const k = lcStr(c?.key);
      const l = lcStr(c?.label);
      if (k.includes('total') || k.includes('grade') || l.includes('total') || l.includes('grade')) return false;
      return (l && lower.includes(l)) || (k && lower.includes(k));
    });
    if (comp && entry.componentMarks[comp.key] !== undefined) return entry.componentMarks[comp.key];
    const clean = lower.split('/')[0].trim().replace(/[^a-z0-9]/g, '_');
    if (clean) {
      for (const [k, v] of Object.entries(entry.componentMarks)) {
        const kl = lcStr(k);
        if (kl === clean || kl.startsWith(clean)) return v;
      }
    }
  }
  return entry?.marksObtained ?? entry?.obtained ?? entry?.total ?? entry?.score ?? '-';
};

interface ReportTableCol {
  key: string;
  label: string;
  align: 'left' | 'center';
}

interface ReportTableCell {
  text: string;
  align: 'left' | 'center' | 'right';
  isAbsent?: boolean;
  bold?: boolean;
  accent?: boolean;
  colSpan?: number;
}

type ReportTableRow =
  | { kind: 'data'; cells: ReportTableCell[] }
  | { kind: 'span'; label: string; value: string }
  | { kind: 'heading'; label: string }
  | { kind: 'summaryRow'; leadLabel: string; leadSpan: number; tailCells: ReportTableCell[] };

interface ReportCardDocument {
  themeColor: string;
  logoUrl: string;
  schoolTitle: string;
  schoolAddress: string;
  schoolPhone: string;
  schoolEmail: string;
  title: string;
  subtitle: string;
  examName: string;
  studentFields: Array<{ label: string; value: string }>;
  columns: ReportTableCol[];
  rows: ReportTableRow[];
  totalObtained: any;
  totalMax: any;
  percentage: any;
  overallGrade: string;
  showPercentage: boolean;
  remarks: string;
  showRemarks: boolean;
  signatures: string[];
  gradingScaleText: string;
}

const buildReportCardDocument = (
  rc: any,
  fallbackTemplate: any,
  schoolProfile: { name?: string; address?: string; phone?: string; email?: string; logoUrl?: string },
  liveAttendance?: { total?: number; present?: number; absent?: number; late?: number; percentage?: number } | null
): ReportCardDocument => {
  const t = normalizeReportTemplateConfig(rc?.reportTemplate || fallbackTemplate || null);
  const themeColor = t.themeColor;
  const rawLogo = String(t.header?.logoUrl || schoolProfile?.logoUrl || '').trim();
  const logoUrl = rawLogo.startsWith('/') ? `${BASE_URL}${rawLogo}` : rawLogo;
  const examName = String(rc?.examName || rc?.title || 'Term Report Card');

  const rawAtt = rc?.attendanceSummary || null;
  const rawTotal = Number(rawAtt?.totalSessions ?? rawAtt?.totalDays ?? 0);
  const liveTotal = Number(liveAttendance?.total ?? 0);
  const attendanceSummary =
    rawTotal > 0
      ? rawAtt
      : liveTotal > 0
        ? {
          present: Number(liveAttendance?.present ?? 0) + Number(liveAttendance?.late ?? 0),
          totalSessions: liveTotal,
          percentage: Number(liveAttendance?.percentage ?? 0),
        }
        : rawAtt;
  const attendanceText = attendanceSummary
    ? `${attendanceSummary.present ?? 0} / ${attendanceSummary.totalSessions ?? attendanceSummary.totalDays ?? 0}`
    : '- / -';

  const formatDobShort = (v: any): string => {
    if (!v) return '-';
    const s = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    return s;
  };

  const studentFields: Array<{ label: string; value: string }> = [
    { label: 'Student Name', value: String(rc?.studentName || '-') },
    { label: 'Class & Section', value: String(rc?.className || '-') },
  ];
  if (t.studentFields.admissionNo) {
    studentFields.push({ label: 'Admission No', value: String(rc?.admissionNumber || '-') });
  }
  if (t.studentFields.dob) {
    studentFields.push({ label: 'Date of Birth', value: formatDobShort(rc?.dateOfBirth) });
  }
  if (t.studentFields.fatherName) {
    studentFields.push({ label: 'Parent Name', value: String(rc?.parentName || '-') });
  }
  if (t.studentFields.attendance) {
    studentFields.push({ label: 'Attendance', value: attendanceText });
  }

  let entries: any[] = [];
  if (Array.isArray(rc?.marksBreakdown) && rc.marksBreakdown.length > 0) {
    entries = rc.marksBreakdown.map((m: any, idx: number) => ({
      id: m?.id || m?.subjectId || String(idx),
      ...(m && typeof m === 'object' ? m : { obtained: m }),
      label: labelForReportEntry(m, examName),
    }));
  } else if (Array.isArray(rc?.marks)) {
    entries = rc.marks.map((m: any, idx: number) => ({
      id: m?.id || m?.subjectId || String(idx),
      ...(m && typeof m === 'object' ? m : { obtained: m }),
      label: labelForReportEntry(m, examName),
    }));
  } else if (rc?.marks && typeof rc.marks === 'object') {
    entries = Object.entries(rc.marks).map(([id, m]: [string, any]) => ({
      id,
      ...(m && typeof m === 'object' ? m : { obtained: m }),
      label: labelForReportEntry(m && typeof m === 'object' ? m : { subjectName: id, obtained: m }, examName),
    }));
  }

  const totalObtained = rc?.totalObtained ?? 0;
  const totalMax = rc?.totalMax ?? 0;
  const percentage = rc?.percentage ?? 0;
  const overallGrade = String(rc?.overallGrade || '-');

  const layout = t.tableLayout;
  let columns: ReportTableCol[] = [];
  const rows: ReportTableRow[] = [];

  if (layout && Array.isArray(layout.columns) && Array.isArray(layout.rows)) {
    let cols: any[] = [];
    let totalKey: string | null = null;
    try {
      cols = resolveColumns(layout.columns);
      const cfg = cols.length > 0 ? resolveTotalConfig(cols, layout.totalConfig) : null;
      const totalCol = cols.find((c: any) => c.type === 'total');
      totalKey = totalCol
        ? totalCol.key
        : (cfg && cfg.method === 'tick' && cfg.sources.length === 1 ? cfg.sources[0] : null);
    } catch {
      cols = Array.isArray(layout.columns) ? layout.columns : [];
      totalKey = null;
    }

    const isSummaryCol = (c: any) => c.type === 'total' || c.type === 'grade' || c.key === totalKey;
    const firstSummary = cols.findIndex(isSummaryCol);
    const lead = firstSummary < 0 ? cols.length + 1 : 1 + firstSummary;

    const claimed = new Set(
      layout.rows
        .filter((r: any) => (r.type === 'subject' || r.type === 'text') && r.subjectId)
        .map((r: any) => String(r.subjectId))
    );

    const entryFor = (r: any) => {
      if (r.subjectId) {
        const byId = entries.find((e: any) => String(e.subjectId || '') === String(r.subjectId));
        if (byId) return byId;
      }
      if (r.label) {
        const targetNorm = normAlphaNum(r.label);
        if (targetNorm) {
          return entries.find((e: any) => {
            const subNorm = normAlphaNum(e.subjectName || e.label);
            return subNorm && subNorm === targetNorm;
          }) || null;
        }
      }
      return null;
    };

    const matchedIds = new Set<any>();
    let body: any[] = [];
    const mappedEntries = layout.rows.map((r: any) => {
      if (r.type === 'subject' || r.type === 'text') {
        const entry = entryFor(r);
        if (entry) matchedIds.add(entry.id);
        return { ...r, entry };
      }
      return r;
    });
    const extras = entries
      .filter((e: any) => (!e.subjectId || !claimed.has(String(e.subjectId))) && !matchedIds.has(e.id))
      .map((e: any) => ({ type: 'subject', label: e.label, entry: e }));

    let extrasDone = false;
    mappedEntries.forEach((r: any) => {
      if (r.type !== 'subject' && !extrasDone) {
        body.push(...extras);
        extrasDone = true;
      }
      if (r.type === 'subject' || r.type === 'text') {
        if (r.entry) body.push(r);
      } else {
        body.push(r);
      }
    });
    if (!extrasDone) body.push(...extras);

    body = body.filter((r: any) => !(r.type === 'attendance' && t.studentFields.attendance === false));
    body = body.filter(
      (r: any, i: number) =>
        r.type !== 'heading' || body.slice(i + 1).some((x: any) => x.type === 'text' || x.type === 'attendance')
    );

    columns = [
      { key: '__subject__', label: String(layout.subjectHeader || 'SUBJECTS'), align: 'left' },
      ...cols.map((c: any) => ({
        key: String(c.key),
        label: String(c.text || c.label || c.key || ''),
        align: 'center' as const,
      })),
    ];

    const markCell = (e: any, c: any): string => {
      const compVal = lookupComponentMark(e?.componentMarks, c);
      if (isHighestReportCol(c)) return compVal !== undefined ? String(compVal) : '';
      if (c.type === 'mark') {
        if (e?.isAbsent) return 'AB';
        if (e?.isExempt) return 'EX';
        return compVal !== undefined ? String(compVal) : '';
      }
      if (c.type === 'total') {
        if (e?.isAbsent) return 'AB';
        if (e?.isExempt) return 'EX';
        if (typeof e?.obtained === 'number') return String(e.obtained);
        if (compVal !== undefined) return String(compVal);
        return e?.obtained !== undefined && e?.obtained !== '-' ? String(e.obtained) : '';
      }
      return e?.grade && e.grade !== '-' ? String(e.grade) : '';
    };

    body.forEach((r: any) => {
      if (r.type === 'subject') {
        const e = r.entry;
        const subjectTitle = String(r.label || '').trim() || String(e?.subjectName || e?.label || '');
        rows.push({
          kind: 'data',
          cells: [
            { text: subjectTitle, align: 'left', bold: true },
            ...cols.map((c: any) => {
              const v = markCell(e, c);
              return { text: v, align: 'center' as const, isAbsent: v === 'AB', bold: true };
            }),
          ],
        });
      } else if (r.type === 'text') {
        const e = r.entry;
        const v = e?.isAbsent ? 'AB' : e?.isExempt ? 'EX' : String(e?.remarks ?? '');
        rows.push({ kind: 'span', label: String(r.label || ''), value: v });
      } else if (r.type === 'attendance') {
        rows.push({ kind: 'span', label: String(r.label || 'ATTENDANCE'), value: attendanceText });
      } else if (r.type === 'heading') {
        rows.push({ kind: 'heading', label: String(r.label || '') });
      } else if (r.type === 'grandTotal') {
        rows.push({
          kind: 'summaryRow',
          leadLabel: String(r.label || 'TOTAL'),
          leadSpan: lead,
          tailCells:
            firstSummary >= 0
              ? cols.slice(firstSummary).map((c: any) => ({
                text:
                  c.key === totalKey
                    ? String(totalObtained)
                    : c.type === 'grade'
                      ? overallGrade || '-'
                      : '',
                align: 'center' as const,
                accent: true,
                bold: true,
              }))
              : [],
        });
      }
    });
  } else {
    const style = t.grading.style || 'marks_and_grades';
    const defCols: string[] =
      Array.isArray(t.grading.columns) && t.grading.columns.length > 0
        ? t.grading.columns
        : [
          'Subject',
          'Max Marks',
          ...(['marks', 'marks_and_grades'].includes(style) ? ['Marks Obtained'] : []),
          ...(['grades', 'marks_and_grades'].includes(style) ? ['Grade'] : []),
        ];

    columns = defCols.map((c: string, i: number) => ({
      key: `col_${i}`,
      label: String(c),
      align: i === 0 ? ('left' as const) : ('center' as const),
    }));

    entries.forEach((e: any) => {
      rows.push({
        kind: 'data',
        cells: defCols.map((c: string, ci: number) => {
          if (ci === 0) return { text: String(e.label || ''), align: 'left' as const, bold: true };
          const v = String(reportColValue(e, c, t));
          return { text: v, align: 'center' as const, isAbsent: v === 'AB', bold: true };
        }),
      });
    });

    if (entries.length > 0 && (t.grading.showTotal || t.grading.showPercentage)) {
      const hasTotalCol = defCols.some((c, i) => i > 0 && isTotalReportColName(lcStr(c)));
      rows.push({
        kind: 'summaryRow',
        leadLabel: 'TOTAL',
        leadSpan: 1,
        tailCells: defCols.slice(1).map((c: string) => {
          const l = lcStr(c);
          if (l.includes('grade')) {
            return { text: overallGrade || '-', align: 'center' as const, accent: true, bold: true };
          }
          if (l.includes('max')) {
            return { text: String(totalMax), align: 'center' as const, bold: true };
          }
          if (isTotalReportColName(l) || !hasTotalCol) {
            return { text: String(totalObtained), align: 'center' as const, accent: true, bold: true };
          }
          let sum = 0;
          let has = false;
          entries.forEach((e: any) => {
            const v = reportColValue(e, c, t);
            if (v !== '-' && v !== '' && !isNaN(Number(v))) {
              sum += Number(v);
              has = true;
            }
          });
          return { text: has ? String(sum) : '-', align: 'center' as const, accent: true, bold: true };
        }),
      });
    }
  }

  const sigs: string[] =
    Array.isArray(layout?.signatures) && layout.signatures.length > 0
      ? layout.signatures.map((s: any) => String(s))
      : t.footer.signatures;

  return {
    themeColor,
    logoUrl,
    schoolTitle: String(t.header.schoolName || schoolProfile?.name || 'YOUR SCHOOL NAME'),
    schoolAddress: t.header.showAddress ? String(schoolProfile?.address || '') : '',
    schoolPhone: t.header.showPhone ? String(schoolProfile?.phone || '') : '',
    schoolEmail: t.header.showEmail ? String(schoolProfile?.email || '') : '',
    title: String(t.header.title || 'PROGRESS REPORT'),
    subtitle: String(t.header.subtitle || examName || 'Academic Record'),
    examName,
    studentFields,
    columns,
    rows,
    totalObtained,
    totalMax,
    percentage,
    overallGrade,
    showPercentage: t.grading.showPercentage !== false,
    remarks: String(rc?.remarks || '').trim(),
    showRemarks: t.footer.remarks !== false,
    signatures: sigs.length > 0 ? sigs : ['Class Teacher', 'Principal', 'Parent'],
    gradingScaleText: String(t.footer.gradingScaleText || ''),
  };
};

const hexToPdfRgb = (hex: string): [number, number, number] => {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return [0.69, 0.5, 0.66];
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
};

const buildReportCardPdfBase64 = (doc: ReportCardDocument): string => {
  const W = 595;
  const H = 842;
  const M = 36;
  const TW = W - 2 * M;
  const [tr, tg, tb] = hexToPdfRgb(doc.themeColor);
  const pages: string[] = [];
  let ops: string[] = [];
  let y = M;

  const text = (x: number, yTop: number, size: number, s: string, bold: boolean = false, rgb: [number, number, number] = [0.06, 0.09, 0.16]) => {
    ops.push(
      `${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(1)} ${(H - yTop).toFixed(1)} Td (${pdfSafe(s)}) Tj ET 0 0 0 rg`
    );
  };
  const fitText = (s: any, maxW: number, fontSize: number): string => {
    const str = String(s ?? '');
    const maxChars = Math.max(3, Math.floor((maxW - 6) / (fontSize * 0.54)));
    return str.length > maxChars ? str.slice(0, Math.max(1, maxChars - 1)) + '.' : str;
  };
  const centered = (yTop: number, size: number, s: string, bold: boolean = false, rgb?: [number, number, number]) => {
    const approxW = String(s).length * size * (bold ? 0.56 : 0.5);
    text(Math.max(M, (W - approxW) / 2), yTop, size, s, bold, rgb);
  };
  const line = (x0: number, y0: number, x1: number, y1: number, width: number = 0.6, rgb: [number, number, number] = [0.58, 0.64, 0.72]) => {
    ops.push(`${width} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x0.toFixed(1)} ${(H - y0).toFixed(1)} m ${x1.toFixed(1)} ${(H - y1).toFixed(1)} l S 0 0 0 RG`);
  };
  const rectFill = (x: number, yTop: number, w: number, h: number, rgb: [number, number, number]) => {
    ops.push(`${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ${x.toFixed(1)} ${(H - yTop - h).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f 0 0 0 rg`);
  };
  const rectStroke = (x: number, yTop: number, w: number, h: number, width: number = 0.5, rgb: [number, number, number] = [0.58, 0.64, 0.72]) => {
    ops.push(`${width} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x.toFixed(1)} ${(H - yTop - h).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S 0 0 0 RG`);
  };
  const newPage = () => {
    pages.push(ops.join('\n'));
    ops = [];
    y = M;
  };

  // School Header
  centered(y + 16, 18, doc.schoolTitle.toUpperCase(), true, [tr, tg, tb]);
  y += 26;
  if (doc.schoolAddress) {
    centered(y + 10, 9.5, doc.schoolAddress, false, [0.28, 0.33, 0.41]);
    y += 14;
  }
  const contactParts: string[] = [];
  if (doc.schoolPhone) contactParts.push(`Contact Number: ${doc.schoolPhone}`);
  if (doc.schoolEmail) contactParts.push(`Email: ${doc.schoolEmail}`);
  if (contactParts.length > 0) {
    centered(y + 10, 9, contactParts.join(' | '), false, [0.28, 0.33, 0.41]);
    y += 14;
  }
  y += 4;
  line(M, y, W - M, y, 2, [tr, tg, tb]);
  y += 22;

  // Report Title
  centered(y, 14, doc.title.toUpperCase(), true, [0.06, 0.09, 0.16]);
  const titleW = Math.min(TW - 40, Math.max(100, doc.title.length * 8.2));
  line((W - titleW) / 2, y + 4, (W + titleW) / 2, y + 4, 1.4, [tr, tg, tb]);
  y += 18;
  centered(y, 10, doc.subtitle || doc.examName, false, [0.39, 0.45, 0.55]);
  y += 18;

  // Student Details 2-Column Card
  const fieldRows = Math.ceil(doc.studentFields.length / 2);
  const infoBoxH = Math.max(28, fieldRows * 20 + 12);
  rectFill(M, y, TW, infoBoxH, [0.97, 0.98, 0.99]);
  rectStroke(M, y, TW, infoBoxH, 0.6, [0.8, 0.84, 0.88]);
  const colHalf = (TW - 24) / 2;
  doc.studentFields.forEach((f, idx) => {
    const colIdx = idx % 2;
    const rowIdx = Math.floor(idx / 2);
    const fx = M + 10 + colIdx * (colHalf + 8);
    const fy = y + 16 + rowIdx * 20;
    text(fx, fy, 8.5, `${f.label}:`, true, [0.28, 0.33, 0.41]);
    const valStr = fitText(f.value || '-', colHalf - 86, 8.5);
    const approxValW = valStr.length * 8.5 * 0.52;
    text(Math.max(fx + 76, fx + colHalf - approxValW - 4), fy, 8.5, valStr, true, [0.06, 0.09, 0.16]);
    line(fx, fy + 4, fx + colHalf - 4, fy + 4, 0.3, [0.89, 0.91, 0.94]);
  });
  y += infoBoxH + 14;

  // Compute proportional column widths for marks table
  const cols = doc.columns.length > 0 ? doc.columns : [{ key: 'sub', label: 'SUBJECT', align: 'left' as const }];
  const nCols = cols.length;
  const subW = nCols === 1 ? TW : nCols <= 4 ? 190 : nCols <= 7 ? 128 : 98;
  const otherW = nCols > 1 ? (TW - subW) / (nCols - 1) : 0;
  const colWidths = cols.map((_, i) => (i === 0 ? subW : otherW));
  const cellFontSize = nCols <= 5 ? 8.5 : nCols <= 8 ? 7.5 : 6.8;
  const headerFontSize = nCols <= 5 ? 8.5 : nCols <= 8 ? 7.2 : 6.5;

  const drawTableHeader = () => {
    const rowH = 22;
    rectFill(M, y, TW, rowH, [tr, tg, tb]);
    rectStroke(M, y, TW, rowH, 0.5, [0.58, 0.64, 0.72]);
    let cx = M;
    cols.forEach((c, idx) => {
      const cw = colWidths[idx];
      if (idx > 0) line(cx, y, cx, y + rowH, 0.4, [0.85, 0.9, 0.96]);
      const label = fitText(c.label.toUpperCase(), cw, headerFontSize);
      if (c.align === 'left') {
        text(cx + 5, y + 14, headerFontSize, label, true, [1, 1, 1]);
      } else {
        const approx = label.length * headerFontSize * 0.54;
        text(Math.max(cx + 2, cx + (cw - approx) / 2), y + 14, headerFontSize, label, true, [1, 1, 1]);
      }
      cx += cw;
    });
    y += rowH;
  };

  drawTableHeader();
  if (doc.rows.length === 0) {
    rectStroke(M, y, TW, 24, 0.4, [0.58, 0.64, 0.72]);
    centered(y + 15, 9, 'No marks recorded for this examination yet.', false, [0.39, 0.45, 0.55]);
    y += 24;
  } else {
    doc.rows.forEach((row, rIdx) => {
      const rowH = 20;
      if (y > H - 140) {
        newPage();
        drawTableHeader();
      }
      if (row.kind === 'heading') {
        rectFill(M, y, TW, rowH, [0.95, 0.96, 0.98]);
        rectStroke(M, y, TW, rowH, 0.4, [0.58, 0.64, 0.72]);
        centered(y + 13.5, 8.5, row.label.toUpperCase(), true, [0.06, 0.09, 0.16]);
      } else if (row.kind === 'span') {
        rectStroke(M, y, TW, rowH, 0.4, [0.58, 0.64, 0.72]);
        line(M + colWidths[0], y, M + colWidths[0], y + rowH, 0.4, [0.58, 0.64, 0.72]);
        text(M + 5, y + 13.5, cellFontSize, fitText(row.label, colWidths[0], cellFontSize), false, [0.06, 0.09, 0.16]);
        text(M + colWidths[0] + 6, y + 13.5, cellFontSize, fitText(row.value, TW - colWidths[0], cellFontSize), true, [0.06, 0.09, 0.16]);
      } else if (row.kind === 'summaryRow') {
        rectFill(M, y, TW, rowH, [0.95, 0.96, 0.98]);
        rectStroke(M, y, TW, rowH, 0.4, [0.58, 0.64, 0.72]);
        const leadW = colWidths.slice(0, row.leadSpan).reduce((a, b) => a + b, 0);
        const leadTxt = fitText(row.leadLabel.toUpperCase(), leadW, cellFontSize);
        const approxLeadW = leadTxt.length * cellFontSize * 0.55;
        text(Math.max(M + 4, M + leadW - approxLeadW - 6), y + 13.5, cellFontSize, leadTxt, true, [0.06, 0.09, 0.16]);
        let cx = M + leadW;
        row.tailCells.forEach((cell, cIdx) => {
          const cw = colWidths[row.leadSpan + cIdx] || otherW;
          line(cx, y, cx, y + rowH, 0.4, [0.58, 0.64, 0.72]);
          const val = fitText(cell.text, cw, cellFontSize);
          const approx = val.length * cellFontSize * 0.54;
          text(Math.max(cx + 2, cx + (cw - approx) / 2), y + 13.5, cellFontSize, val, true, cell.accent ? [tr, tg, tb] : [0.06, 0.09, 0.16]);
          cx += cw;
        });
      } else {
        if (rIdx % 2 === 1) rectFill(M, y, TW, rowH, [0.97, 0.98, 0.99]);
        rectStroke(M, y, TW, rowH, 0.4, [0.58, 0.64, 0.72]);
        let cx = M;
        row.cells.forEach((cell, cIdx) => {
          const cw = colWidths[cIdx] || otherW;
          if (cIdx > 0) line(cx, y, cx, y + rowH, 0.4, [0.58, 0.64, 0.72]);
          const val = fitText(cell.text, cw, cellFontSize);
          const rgb: [number, number, number] = cell.isAbsent ? [0.86, 0.15, 0.15] : [0.06, 0.09, 0.16];
          if (cell.align === 'left') {
            text(cx + 5, y + 13.5, cellFontSize, val, Boolean(cell.bold), rgb);
          } else {
            const approx = val.length * cellFontSize * 0.54;
            text(Math.max(cx + 2, cx + (cw - approx) / 2), y + 13.5, cellFontSize, val, Boolean(cell.bold), rgb);
          }
          cx += cw;
        });
      }
      y += rowH;
    });
  }
  y += 14;

  // Bottom Summary Box
  if (y > H - 150) newPage();
  const sumH = 38;
  rectFill(M, y, TW, sumH, [0.97, 0.98, 0.99]);
  rectStroke(M, y, TW, sumH, 0.6, [0.8, 0.84, 0.88]);
  text(M + 12, y + 13, 7.5, 'TOTAL MARKS:', true, [0.39, 0.45, 0.55]);
  text(M + 12, y + 29, 12, `${doc.totalObtained} / ${doc.totalMax}`, true, [0.06, 0.09, 0.16]);
  line(M + 135, y + 7, M + 135, y + sumH - 7, 0.5, [0.8, 0.84, 0.88]);
  text(M + 150, y + 13, 7.5, 'GRADE:', true, [0.39, 0.45, 0.55]);
  text(M + 150, y + 29, 12, doc.overallGrade || '-', true, [tr, tg, tb]);
  if (doc.showPercentage) {
    text(W - M - 88, y + 13, 7.5, 'PERCENTAGE:', true, [0.39, 0.45, 0.55]);
    text(W - M - 80, y + 29, 14, `${doc.percentage}%`, true, [tr, tg, tb]);
  }
  y += sumH + 14;

  // Remarks
  if (doc.showRemarks && doc.remarks) {
    if (y > H - 140) newPage();
    text(M, y + 10, 9, "Class Teacher's Remarks:", true, [0.2, 0.25, 0.33]);
    y += 16;
    const words = doc.remarks.split(/\s+/).filter(Boolean);
    let cur = '';
    const flush = () => {
      if (cur) {
        text(M + 6, y + 8, 9, cur, false, [0.28, 0.33, 0.41]);
        y += 13;
        cur = '';
      }
    };
    words.forEach(w => {
      if ((cur + ' ' + w).trim().length > 92) flush();
      cur = (cur + ' ' + w).trim();
    });
    flush();
  }

  // Signatures + Grading Scale near bottom
  if (y > H - 95) newPage();
  const sigY = H - (doc.gradingScaleText ? 82 : 60);
  const sigs = doc.signatures.length > 0 ? doc.signatures : ['Class Teacher', 'Principal', 'Parent'];
  const slot = TW / sigs.length;
  sigs.forEach((s, i) => {
    const x0 = M + i * slot + slot * 0.1;
    const x1 = M + (i + 1) * slot - slot * 0.1;
    line(x0, sigY, x1, sigY, 0.8, [0.06, 0.09, 0.16]);
    const label = fitText(s.toUpperCase(), x1 - x0, 7.5);
    const approxW = label.length * 7.5 * 0.54;
    text(Math.max(x0, (x0 + x1) / 2 - approxW / 2), sigY + 12, 7.5, label, true, [0.28, 0.33, 0.41]);
  });

  if (doc.gradingScaleText) {
    line(M, H - 50, W - M, H - 50, 0.4, [0.8, 0.84, 0.88]);
    centered(H - 38, 7.5, 'GRADING SCALE', true, [0.39, 0.45, 0.55]);
    centered(H - 26, 7.5, fitText(doc.gradingScaleText, TW, 7.5), false, [0.28, 0.33, 0.41]);
  }

  pages.push(ops.join('\n'));

  const objs: string[] = [];
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((content, i) => {
    const pageNum = 5 + i * 2;
    objs[pageNum] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageNum + 1} 0 R >>`;
    objs[pageNum + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = pdf.length;
    pdf += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return asciiToBase64(pdf);
};

const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;
const isWithinEditWindow = (createdAt: any): boolean => {
  if (!createdAt) return false;
  const ageMs = Date.now() - new Date(createdAt).getTime();
  return !Number.isNaN(ageMs) && ageMs <= MESSAGE_EDIT_WINDOW_MS;
};
const getPreviewFromMessage = (msg: any): string | null => {
  if (!msg) return null;
  if (msg.deleted || msg.isDeletedForEveryone) return 'This message was deleted';
  if (msg.text) return msg.text;
  if (msg.mediaType) return `[${msg.mediaType}]`;
  return '[Attachment]';
};
const mapChatMessageRow = (m: any) => {
  const isDeleted = Boolean(m?.deleted || m?.isDeletedForEveryone);
  const rawUrl = isDeleted ? null : (m?.mediaUrl || null);
  let inferredType = isDeleted ? null : (m?.mediaType || null);
  if (!isDeleted && !inferredType && rawUrl) {
    const lowerUrl = String(rawUrl).toLowerCase();
    if (/\.(m4a|mp3|wav|aac|ogg|webm)(\?|$)/i.test(lowerUrl) || lowerUrl.includes('voice') || lowerUrl.includes('audio')) {
      inferredType = 'audio';
    } else if (/\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(lowerUrl) || lowerUrl.startsWith('data:image')) {
      inferredType = 'image';
    } else {
      inferredType = 'document';
    }
  }
  let inferredName = m?.mediaName || m?.fileName || null;
  if (!inferredName && rawUrl && !String(rawUrl).startsWith('data:')) {
    try {
      inferredName = decodeURIComponent(String(rawUrl).split('?')[0].split('/').pop() || '') || null;
    } catch { }
  }
  return {
    ...m,
    senderId: m?.senderId || null,
    sender: m?.senderRole === 'parent' ? 'Parent' : 'Teacher',
    text: isDeleted ? null : (m?.text ?? m?.content ?? null),
    mediaUrl: rawUrl,
    mediaType: inferredType,
    mediaName: isDeleted ? null : inferredName,
    mediaDuration: m?.mediaDuration || m?.duration || null,
    editedAt: m?.editedAt || null,
    deleted: isDeleted,
    isDeletedForEveryone: Boolean(m?.isDeletedForEveryone || m?.deleted),
    time: m?.createdAt ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '',
  };
};

const { ZunaFilePicker } = NativeModules;

// Icon Helper Component
const IconComp = ({ name, size = 20, color = '#64748B', style }: { name: string; size?: number; color?: string; style?: any }) => {
  try {
    return <Ionicons name={name || 'square-outline'} size={size} color={color || '#64748B'} style={style} />;
  } catch (e) {
    return <Text style={[{ fontSize: size * 0.7, color: color || '#64748B' }, style]}>●</Text>;
  }
};

// Custom Focus-Aware TextInput enforcing #B07FA8 focused border
const FocusTextInput = forwardRef<any, TextInputProps>((props, ref) => {
  const [isFocused, setIsFocused] = useState(false);
  const { style, onFocus, onBlur, ...rest } = props;
  return (
    <RNTextInput
      ref={ref}
      style={[
        style,
        isFocused && { borderColor: '#B07FA8', borderWidth: 1.5 },
      ]}
      onFocus={(e: any) => {
        setIsFocused(true);
        if (onFocus) onFocus(e);
      }}
      onBlur={(e: any) => {
        setIsFocused(false);
        if (onBlur) onBlur(e);
      }}
      {...rest}
    />
  );
});

// Search Input Component
const SearchInputBox = ({
  wrapperStyle,
  style,
  placeholder,
  value,
  onChangeText,
  onClear,
}: any) => {
  const [isFocused, setIsFocused] = useState(false);
  const { isDark } = React.useContext(StudentThemeContext);
  return (
    <View style={[wrapperStyle, isFocused && { borderColor: '#B07FA8', borderWidth: 1.5 }]}>
      <IconComp name="search-outline" size={16} color={isFocused ? '#B07FA8' : '#94A3B8'} />
      <RNTextInput
        style={[{ flex: 1, fontSize: 13, color: isDark ? '#F8FAFC' : '#0F172A', paddingVertical: 4, paddingHorizontal: 6 }, style]}
        placeholder={placeholder}
        placeholderTextColor={isDark ? '#64748B' : '#94A3B8'}
        value={value}
        onChangeText={onChangeText}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
      />
      {!!value && (
        <TouchableOpacity onPress={onClear ? onClear : () => onChangeText('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <IconComp name="close-circle-outline" size={16} color="#94A3B8" />
        </TouchableOpacity>
      )}
    </View>
  );
};

// Reusable School Logo
const SchoolLogo = ({ size = 28 }: { size?: number }) => {
  try {
    return (
      <Image
        source={require('../assets/logo.png')}
        style={{ width: size, height: size, resizeMode: 'contain' }}
      />
    );
  } catch (e) {
    return <IconComp name="school-outline" size={size} color="#B07FA8" />;
  }
};

// =========================================================================
// STYLES (MATCHING TEACHER PORTAL DESIGN LANGUAGE & #B07FA8 THEME)
// =========================================================================
const baseStyles: any = { feeAlertBannerCard: { backgroundColor: '#FFFBEB', borderColor: '#FDE68A', borderWidth: 1, borderRadius: 20, padding: 16, marginBottom: 16, elevation: 2, shadowColor: '#D97706', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .08, shadowRadius: 6 }, feeAlertBannerCardOverdue: { backgroundColor: '#FEF2F2', borderColor: '#FECACA', shadowColor: '#DC2626' }, feeAlertBannerCardDark: { backgroundColor: '#1E1B13', borderColor: '#78350F' }, feeAlertBannerCardOverdueDark: { backgroundColor: '#271418', borderColor: '#7F1D1D' }, feeAlertTopContentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 }, feeAlertIconSquare: { width: 42, height: 42, borderRadius: 14, backgroundColor: '#F59E0B', justifyContent: 'center', alignItems: 'center', elevation: 2 }, feeAlertIconSquareOverdue: { backgroundColor: '#EF4444' }, feeAlertBadgePill: { backgroundColor: '#FDE68A', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 }, feeAlertBadgePillOverdue: { backgroundColor: '#FECACA' }, feeAlertBadgeText: { fontSize: 10, fontWeight: '900', color: '#78350F', letterSpacing: .5 }, feeAlertBadgeTextOverdue: { color: '#7F1D1D' }, feeOverdueCountPill: { backgroundColor: 'rgba(239, 68, 68, 0.15)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(239, 68, 68, 0.3)' }, feeOverdueCountPillText: { fontSize: 10, fontWeight: '800', color: '#DC2626' }, feeAlertAmountTitle: { fontSize: 18, fontWeight: '900', color: '#0F172A', marginBottom: 4 }, feeAlertDescription: { fontSize: 12, color: '#475569', lineHeight: 18 }, feeAlertActionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#D97706', borderRadius: 14, paddingVertical: 10, paddingHorizontal: 16, marginTop: 14, elevation: 2 }, feeAlertActionBtnOverdue: { backgroundColor: '#DC2626' }, feeAlertActionBtnText: { fontSize: 13, fontWeight: '800', color: '#FFFFFF' }, aiAssistantCard: { backgroundColor: '#FFFFFF', borderRadius: 20, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: '#E2E8F0', elevation: 2, shadowColor: '#64748B', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .05, shadowRadius: 6 }, aiAssistantCardDark: { backgroundColor: '#0F172A', borderColor: '#1E293B', shadowColor: '#000' }, aiAssistantTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }, aiBadgePill: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FAEDF7', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 }, aiBadgePillDark: { backgroundColor: 'rgba(176, 127, 168, 0.2)' }, aiBadgeText: { fontSize: 10, fontWeight: '800', color: '#8C5E85', letterSpacing: .5 }, aiBadgeTextDark: { color: '#D8B4D2' }, aiStaffBadgePill: { backgroundColor: '#F1F5F9', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: '#E2E8F0' }, aiStaffBadgePillDark: { backgroundColor: '#1E293B', borderColor: '#334155' }, aiStaffBadgeText: { fontSize: 10, fontWeight: '700', color: '#475569' }, aiStaffBadgeTextDark: { color: '#94A3B8' }, aiModelTagText: { fontSize: 11, color: '#64748B', fontWeight: '600' }, aiModelTagTextDark: { color: '#94A3B8' }, aiRefreshBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }, aiRefreshBtnDark: { backgroundColor: '#1E293B', borderColor: '#334155' }, aiRefreshBtnText: { fontSize: 11, color: '#475569', fontWeight: '600' }, aiRefreshBtnTextDark: { color: '#CBD5E1' }, aiGreetingTitle: { fontSize: 18, fontWeight: '900', color: '#0F172A', marginBottom: 2 }, aiFocusSubtitle: { fontSize: 12, fontWeight: '600', color: '#64748B', marginBottom: 12 }, aiFocusCardsRow: { gap: 8, marginBottom: 14 }, aiFocusCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F8FAFC', borderRadius: 12, padding: 10, borderWidth: 1, borderColor: '#F1F5F9', gap: 10 }, aiFocusCardDark: { backgroundColor: '#131B2E', borderColor: '#1E293B' }, aiFocusCheckCircle: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#FAEDF7', justifyContent: 'center', alignItems: 'center' }, aiFocusCardText: { flex: 1, fontSize: 12, color: '#334155', lineHeight: 17, fontWeight: '500' }, aiSuggestedStepsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#F1F5F9' }, aiSuggestedLabel: { fontSize: 12, fontWeight: '700', color: '#334155' }, aiActionPrimaryBtn: { backgroundColor: '#B07FA8', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10 }, aiActionPrimaryBtnText: { fontSize: 12, fontWeight: '800', color: '#FFFFFF' }, headerIconCircleBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', justifyContent: 'center', alignItems: 'center' }, headerIconCircleBtnDark: { backgroundColor: '#1E293B', borderColor: '#334155' }, logoutCircleBtnDark: { backgroundColor: '#1E293B', borderColor: '#334155' }, topHeaderBarDark: { backgroundColor: '#0B0F19', borderBottomColor: '#1E293B' }, headerLogoBadgeDark: { backgroundColor: '#0F172A', borderColor: '#1E293B' }, viewingCardWrapperDark: { backgroundColor: '#0F172A', borderColor: '#1E293B' }, viewingCardTouchableDark: { backgroundColor: '#0F172A' }, viewingDropdownPopupDark: { backgroundColor: '#0F172A', borderColor: '#1E293B' }, childDropdownItemActiveDark: { backgroundColor: 'rgba(176, 127, 168, 0.2)' }, darkHeroBannerCardDark: { backgroundColor: '#0B132B', borderColor: '#1E293B', borderWidth: 1 }, darkHeroIdBadge: { backgroundColor: 'rgba(30, 41, 59, 0.85)', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.1)' }, overviewSectionCardDark: { backgroundColor: '#0F172A', borderColor: '#1E293B' }, attendanceDonutRingDark: { backgroundColor: '#0B0F19' }, attSummaryWarningBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', borderRadius: 12, padding: 10, marginTop: 12 }, attSummaryWarningBannerDark: { backgroundColor: 'rgba(239, 68, 68, 0.15)', borderColor: 'rgba(239, 68, 68, 0.3)' }, attSummaryWarningBannerText: { fontSize: 12, fontWeight: '700', color: '#DC2626', flex: 1 }, assessmentRowItemDark: { backgroundColor: '#131B2E', borderColor: '#1E293B' }, assessmentMarksText: { fontSize: 13, fontWeight: '800', color: '#0F172A' }, quickAccessCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#E2E8F0', elevation: 2, shadowColor: '#64748B', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .05, shadowRadius: 4 }, quickAccessCardDark: { backgroundColor: '#0F172A', borderColor: '#1E293B', shadowColor: '#000' }, quickAccessTitle: { fontSize: 13, fontWeight: '800', color: '#0F172A', marginBottom: 12 }, quickAccessItemBtn: { flex: 1, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 2, borderRadius: 12, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#F1F5F9' }, quickAccessItemBtnDark: { backgroundColor: '#131B2E', borderColor: '#1E293B' }, quickAccessIconCircle: { width: 38, height: 38, borderRadius: 12, justifyContent: 'center', alignItems: 'center', marginBottom: 6 }, quickAccessItemLabel: { fontSize: 11, fontWeight: '700', color: '#1E293B', textAlign: 'center' }, textWhite: { color: '#F8FAFC' }, textMutedDark: { color: '#94A3B8' }, container: { flex: 1, backgroundColor: '#F8FAFC' }, tabScrollContentWithFloatingNav: { padding: 16, paddingBottom: 110 }, topHeaderBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }, headerLogoBadge: { width: 40, height: 40, borderRadius: 10, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', justifyContent: 'center', alignItems: 'center', marginRight: 10 }, schoolBrandDetails: { flex: 1, justifyContent: 'center' }, headerBrandTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, schoolSubRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }, dotSeparator: { fontSize: 12, color: '#CBD5E1' }, headerBrandSub: { fontSize: 11, color: '#64748B', fontWeight: '600' }, officialBadgeInline: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, borderWidth: 1 }, officialBadgeText: { fontSize: 10, fontWeight: '700' }, headerRightProfile: { flexDirection: 'row', alignItems: 'center', gap: 8 }, logoutCircleBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' }, viewingCardWrapper: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 14, zIndex: 20 }, viewingCardTouchable: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14 }, viewingCardHeaderLabel: { fontSize: 10, fontWeight: '800', color: '#64748B', letterSpacing: .6, marginBottom: 2 }, viewingCardChildName: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, viewingDropdownPopup: { borderTopWidth: 1, borderColor: '#E2E8F0', paddingVertical: 6, paddingHorizontal: 10, borderBottomLeftRadius: 14, borderBottomRightRadius: 14 }, chatBubbleRow: { flexDirection: 'row', marginBottom: 8, paddingHorizontal: 4 }, chatBubble: { maxWidth: '82%', borderRadius: 16, padding: 12 }, chatBubbleMe: { backgroundColor: '#B07FA8', borderBottomRightRadius: 4, shadowColor: '#B07FA8', shadowOpacity: .15, shadowRadius: 3, elevation: 1 }, chatBubbleTeacher: { backgroundColor: '#FFFFFF', borderBottomLeftRadius: 4, borderWidth: 1, borderColor: '#F1F5F9', shadowColor: '#64748B', shadowOpacity: .06, shadowRadius: 2, elevation: 1 }, chatBubbleAuthor: { fontSize: 10, fontWeight: '700', color: '#64748B', marginBottom: 2 }, chatBubbleText: { fontSize: 13, color: '#0F172A', lineHeight: 18 }, chatBubbleTime: { fontSize: 10, color: '#94A3B8', marginTop: 4 }, chatBubbleTimeMe: { color: 'rgba(255, 255, 255, 0.75)' }, chatBubbleTimeTeacher: { color: '#94A3B8' }, chatCheckmarksMe: { fontSize: 10, fontWeight: '800', color: 'rgba(255, 255, 255, 0.85)' }, chatComposerRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#F1F5F9', backgroundColor: '#FFFFFF', gap: 8 }, chatComposerInput: { flex: 1, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, fontSize: 13, color: '#0F172A' }, chatSendBtn: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#B07FA8', justifyContent: 'center', alignItems: 'center' }, chatMicBtn: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#F1F5F9', justifyContent: 'center', alignItems: 'center' }, chatAttachBtn: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center' }, chatReplyPreviewBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderLeftWidth: 4, borderLeftColor: '#B07FA8', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginHorizontal: 12, marginBottom: 6, gap: 8 }, chatReplyPreviewContent: { flex: 1 }, chatReplyPreviewHeader: { fontSize: 12, fontWeight: '700', color: '#B07FA8' }, chatReplyPreviewSnippet: { fontSize: 12, color: '#64748B', marginTop: 2 }, chatReplyPreviewCloseBtn: { padding: 4 }, chatQuotedReplyBox: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, marginBottom: 6, gap: 6 }, chatQuotedReplyBoxMe: { backgroundColor: 'rgba(255, 255, 255, 0.2)' }, chatQuotedReplyBoxTeacher: { backgroundColor: '#F1F5F9' }, chatQuotedReplyBar: { width: 3, height: '100%', minHeight: 24, borderRadius: 2 }, chatQuotedReplyBarMe: { backgroundColor: '#FFFFFF' }, chatQuotedReplyBarTeacher: { backgroundColor: '#B07FA8' }, chatQuotedReplySender: { fontSize: 11, fontWeight: '700' }, chatQuotedReplySenderMe: { color: '#FFFFFF' }, chatQuotedReplySenderTeacher: { color: '#B07FA8' }, chatQuotedReplyText: { fontSize: 12, marginTop: 1 }, chatQuotedReplyTextMe: { color: 'rgba(255, 255, 255, 0.9)' }, chatQuotedReplyTextTeacher: { color: '#64748B' }, voicePlayBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }, voicePlayBtnMe: { backgroundColor: 'rgba(255, 255, 255, 0.25)' }, voicePlayBtnTeacher: { backgroundColor: '#faedf7' }, chatVoiceRecordingBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FEE2E2', borderRadius: 24, paddingHorizontal: 16, paddingVertical: 8, marginHorizontal: 12, marginVertical: 6 }, voiceRecordingDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#EF4444' }, voiceRecordingText: { fontSize: 13, fontWeight: '700', color: '#DC2626' }, voiceStopBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: '#EF4444', alignItems: 'center', justifyContent: 'center' }, voiceCancelBtn: { paddingHorizontal: 8, paddingVertical: 4 }, voiceCancelText: { fontSize: 12, color: '#64748B', fontWeight: '600' }, chatPendingMediaBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginHorizontal: 12, marginBottom: 6 }, chatPendingMediaIconCircle: { width: 30, height: 30, borderRadius: 8, backgroundColor: '#faedf7', alignItems: 'center', justifyContent: 'center' }, chatPendingMediaName: { fontSize: 12, fontWeight: '700', color: '#0F172A' }, chatPendingMediaSub: { fontSize: 10, color: '#64748B' }, chatPendingMediaCloseBtn: { padding: 4 }, chatImageAttachment: { width: 200, height: 130, borderRadius: 12 }, chatDocAttachmentCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.05)' }, chatDocName: { fontSize: 12, fontWeight: '700' }, chatMsgActionsWrapper: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6 }, chatMsgActionBtn: { width: 28, height: 28, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: .04, shadowRadius: 1, elevation: 1 }, msgRosterCard: { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#F1F5F9', marginBottom: 8, gap: 12 }, msgRosterCardActive: { backgroundColor: '#faedf7', borderColor: '#B07FA8', borderLeftWidth: 4, borderLeftColor: '#B07FA8' }, msgAvatarCircle: { width: 42, height: 42, borderRadius: 21, justifyContent: 'center', alignItems: 'center' }, msgAvatarText: { fontSize: 15, fontWeight: '800' }, msgUnreadBadgePill: { backgroundColor: '#EF4444', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10, minWidth: 20, alignItems: 'center', justifyContent: 'center' }, msgUnreadBadgeText: { fontSize: 10, fontWeight: '900', color: '#FFFFFF' }, dateSeparatorContainer: { alignItems: 'center', marginVertical: 12 }, dateSeparatorPill: { backgroundColor: '#FFFFFF', paddingHorizontal: 14, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOpacity: .03, shadowRadius: 2, elevation: 1 }, dateSeparatorText: { fontSize: 11, fontWeight: '700', color: '#64748B' }, screenHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }, screenTitleText: { fontSize: 18, fontWeight: '800', color: '#0F172A' }, allModulesGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 16 }, allModuleGridCard: { width: '48%', backgroundColor: '#FFFFFF', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: '#E2E8F0' }, allModuleIconBox: { width: 36, height: 36, borderRadius: 10, justifyContent: 'center', alignItems: 'center' }, allModuleNameText: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, allModuleDescText: { fontSize: 10, color: '#64748B', marginTop: 3, lineHeight: 14 }, moduleHeroHeaderCard: { backgroundColor: '#b07fa8', borderRadius: 12, paddingVertical: 16, paddingHorizontal: 18, marginBottom: 16 }, headerCardTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }, headerCardTitleWrapper: { flexDirection: 'row', alignItems: 'center', flex: 1, minWidth: 160 }, headerCardIcon: { marginRight: 8 }, moduleHeroTitle: { fontSize: 18, fontWeight: '700', color: '#FFFFFF', flexShrink: 1 }, moduleHeroSub: { fontSize: 13, color: 'rgba(255, 255, 255, 0.85)', marginTop: 9, lineHeight: 18 }, headerCardBadge: { backgroundColor: 'rgba(255, 255, 255, 0.18)', borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.4)', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 }, headerCardBadgeText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' }, headerCardPrimaryBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 }, headerCardPrimaryBtnText: { fontSize: 12, fontWeight: '700', color: '#B07FA8' }, searchFilterBoxContainer: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }, searchInputWrapper: { flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingHorizontal: 12, height: 44 }, searchTextInput: { flex: 1, fontSize: 13, color: '#0F172A', paddingVertical: 0 }, modulesGridContainer: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 16 }, moduleGridCard: { width: '48%', backgroundColor: '#FFFFFF', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: '#E2E8F0' }, moduleCardTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }, moduleIconBoxCircle: { width: 36, height: 36, borderRadius: 10, justifyContent: 'center', alignItems: 'center' }, moduleGridTitleText: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, emptyModuleCardContainer: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 24, alignItems: 'center', borderWidth: 1, borderColor: '#E2E8F0', marginVertical: 12 }, paginationWrapper: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingVertical: 8 }, paginationInfoText: { fontSize: 12, color: '#64748B' }, paginationBoldText: { fontWeight: '700', color: '#0F172A' }, paginationControlsRightRow: { flexDirection: 'row', alignItems: 'center', gap: 6 }, arrowIconButton: { width: 28, height: 28, borderRadius: 6, justifyContent: 'center', alignItems: 'center', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0' }, arrowIconButtonDisabled: { backgroundColor: '#F1F5F9', borderColor: '#E2E8F0' }, paginationEllipsisText: { fontSize: 12, color: '#94A3B8', marginHorizontal: 2 }, pageSquarePill: { width: 28, height: 28, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', justifyContent: 'center', alignItems: 'center' }, pageSquarePillActive: { backgroundColor: '#B07FA8', borderColor: '#B07FA8' }, pageSquareText: { fontSize: 12, fontWeight: '700', color: '#334155' }, pageSquareTextActive: { color: '#FFFFFF', fontWeight: '800' }, subModuleNavHeader: { height: 46, backgroundColor: '#FFFFFF', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: '#F1F5F9', gap: 10 }, subModuleBackBtn: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#FAEDF7', borderWidth: 1, borderColor: '#E5C9E0', justifyContent: 'center', alignItems: 'center' }, subModuleNavTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' }, modalOverlayDark: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.65)', justifyContent: 'center', alignItems: 'center', padding: 16 }, modalCardContainer: { backgroundColor: '#FFFFFF', borderRadius: 24, width: '100%', maxWidth: 440, padding: 22, shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: .25, shadowRadius: 20, elevation: 10 }, toastBannerBox: { position: 'absolute', top: 60, left: 20, right: 20, backgroundColor: '#0F172A', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8, zIndex: 9999, elevation: 10, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: .2, shadowRadius: 8 }, toastBannerText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' }, inputLabelText: { fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 }, formTextInput: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: '#0F172A', marginBottom: 10 }, primaryActionBtn: { backgroundColor: '#B07FA8', borderRadius: 12, paddingVertical: 11, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, shadowColor: '#B07FA8', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .2, shadowRadius: 4, elevation: 3 }, primaryActionBtnText: { fontSize: 13, fontWeight: '700', color: '#FFFFFF' }, myChildrenHeaderSection: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 18 }, myChildrenTitleText: { fontSize: 22, fontWeight: '900', color: '#0F172A', letterSpacing: -.5 }, childCountPillBadge: { backgroundColor: '#FAEDF7', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, borderWidth: 1, borderColor: '#E5C9E0' }, childCountPillText: { fontSize: 11, fontWeight: '800', color: '#B07FA8' }, myChildrenSubtitleText: { fontSize: 12, color: '#64748B', marginTop: 4, lineHeight: 18 }, linkAddChildMainBtn: { backgroundColor: '#B07FA8', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 6, shadowColor: '#B07FA8', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .25, shadowRadius: 4, elevation: 3 }, linkAddChildMainBtnText: { fontSize: 12, fontWeight: '800', color: '#FFFFFF' }, myChildrenKpiGrid: { gap: 10, marginBottom: 24 }, myChildrenKpiRowTop: { flexDirection: 'row', gap: 10 }, myChildrenKpiCardHalf: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#E2E8F0', flexDirection: 'row', alignItems: 'center', gap: 10, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 3, elevation: 1 }, myChildrenKpiIconBox: { width: 42, height: 42, borderRadius: 12, justifyContent: 'center', alignItems: 'center' }, myChildrenKpiLabel: { fontSize: 10, fontWeight: '800', color: '#94A3B8', letterSpacing: .5 }, myChildrenKpiValue: { fontSize: 20, fontWeight: '900', color: '#0F172A', marginTop: 2 }, myChildrenKpiViewingCard: { width: '100%', backgroundColor: '#B07FA8', borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12, shadowColor: '#B07FA8', shadowOffset: { width: 0, height: 3 }, shadowOpacity: .25, shadowRadius: 6, elevation: 3 }, myChildrenViewingIconCircle: { width: 42, height: 42, borderRadius: 12, backgroundColor: 'rgba(255, 255, 255, 0.2)', justifyContent: 'center', alignItems: 'center' }, myChildrenViewingLabel: { fontSize: 10, fontWeight: '800', color: 'rgba(255, 255, 255, 0.85)', letterSpacing: .5 }, myChildrenViewingValue: { fontSize: 15, fontWeight: '900', color: '#FFFFFF', marginTop: 2 }, myChildrenSectionTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' }, myChildrenSectionSub: { fontSize: 12, color: '#64748B', marginTop: 2 }, myChildrenEmptyCard: { backgroundColor: '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0', padding: 24, alignItems: 'center' }, enrolledStudentCardBox: { backgroundColor: '#FFFFFF', borderRadius: 22, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .05, shadowRadius: 5, elevation: 2 }, enrolledStudentCardBoxActive: { borderColor: '#B07FA8', borderWidth: 1.5 }, enrolledStudentActiveBar: { height: 4, width: '100%', backgroundColor: '#B07FA8' }, enrolledStudentAvatarBox: { width: 48, height: 48, borderRadius: 14, backgroundColor: '#B07FA8', justifyContent: 'center', alignItems: 'center' }, enrolledStudentAvatarText: { fontSize: 18, fontWeight: '900', color: '#FFFFFF' }, enrolledStudentNameText: { fontSize: 16, fontWeight: '800', color: '#0F172A' }, enrolledStudentClassText: { fontSize: 12, fontWeight: '700', color: '#B07FA8' }, calTodayButton: { backgroundColor: '#FDF4FF', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 8 }, calTodayButtonDark: { backgroundColor: '#241624' }, calTodayButtonText: { fontSize: 12, fontWeight: '800', color: '#B07FA8' }, calGridTable: { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 14, overflow: 'hidden' }, calGridTableDark: { borderColor: '#1E293B' }, calWeekHeaderRow: { flexDirection: 'row', backgroundColor: '#F8FAFC', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }, calWeekHeaderRowDark: { backgroundColor: '#1E293B', borderBottomColor: '#334155' }, calCellHeader: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRightWidth: 1, borderRightColor: '#E2E8F0' }, calCellHeaderDark: { borderRightColor: '#334155' }, calDayLabelText: { fontSize: 10, fontWeight: '800', color: '#475569' }, calWeekRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }, calWeekRowDark: { borderBottomColor: '#1E293B' }, calDayCell: { flex: 1, minHeight: 74, paddingHorizontal: 2, paddingVertical: 3, borderRightWidth: 1, borderRightColor: '#E2E8F0', backgroundColor: '#FFFFFF', justifyContent: 'flex-start' }, calDayCellDark: { backgroundColor: '#0F172A', borderRightColor: '#1E293B' }, calCellTopRow: { width: '100%', alignItems: 'flex-end', paddingRight: 3, marginBottom: 2 }, calCellDayNumber: { fontSize: 11, fontWeight: '700', color: '#334155' }, calCellEventsList: { width: '100%', gap: 2 }, calEventPill: { borderRadius: 4, paddingHorizontal: 3, paddingVertical: 1.5, width: '100%', alignItems: 'center', justifyContent: 'center', minHeight: 14 }, calEventPillText: { fontSize: 7.5, fontWeight: '800', color: '#FFFFFF', textAlign: 'center' }, calMultiDayStart: { borderTopRightRadius: 0, borderBottomRightRadius: 0, marginRight: -3 }, calMultiDayMiddle: { borderRadius: 0, marginHorizontal: -3 }, calMultiDayEnd: { borderTopLeftRadius: 0, borderBottomLeftRadius: 0, marginLeft: -3 }, calMoreEventsIndicator: { fontSize: 7, fontWeight: '800', color: '#64748B', textAlign: 'center', marginTop: 1 }, sundayHolidayPill: { backgroundColor: '#EF4444', borderRadius: 4, paddingHorizontal: 3, paddingVertical: 1.5, width: '100%', alignItems: 'center' }, sundayHolidayPillText: { fontSize: 7.5, fontWeight: '800', color: '#FFFFFF' }, calSelectedSection: { marginTop: 18, paddingTop: 16, borderTopWidth: 1, borderTopColor: '#F1F5F9' }, calSelectedSectionDark: { borderTopColor: '#1E293B' }, calSelectedHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }, calSelectedTitle: { fontSize: 14, fontWeight: '800', color: '#0F172A' }, calSelectedBadge: { backgroundColor: '#F1F5F9', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 }, calSelectedBadgeText: { fontSize: 11, fontWeight: '700', color: '#475569' }, calNoEventsBox: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, backgroundColor: '#F8FAFC', borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', marginTop: 6 }, calNoEventsText: { fontSize: 12, fontWeight: '600', color: '#64748B' }, calDetailCard: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 3, elevation: 1 }, calDetailCardDark: { backgroundColor: '#1E293B', borderColor: '#334155' }, calDetailTypeTag: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, borderWidth: 1 }, calDetailTypeDot: { width: 6, height: 6, borderRadius: 3 }, calDetailTypeText: { fontSize: 10, fontWeight: '800', letterSpacing: .4 }, calDetailDateRange: { fontSize: 11, fontWeight: '600', color: '#64748B' }, calDetailTitle: { fontSize: 14, fontWeight: '800', color: '#0F172A' }, calDetailDesc: { fontSize: 12, color: '#64748B', marginTop: 4, lineHeight: 16 }, canteenMealCard: { backgroundColor: '#FFFFFF', borderRadius: 24, borderWidth: 1, borderColor: '#E2E8F0', padding: 20, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1 }, canteenMealIconBox: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginBottom: 14 }, canteenMealTitle: { fontSize: 20, fontWeight: '800', color: '#0F172A', marginBottom: 4 }, canteenMealDesc: { fontSize: 13, color: '#64748B', lineHeight: 18, marginBottom: 16 }, canteenRequestedBadge: { width: '100%', paddingVertical: 12, backgroundColor: '#F0FDF4', borderWidth: 1, borderColor: '#BBF7D0', borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }, canteenRequestedBadgeText: { fontSize: 14, fontWeight: '800', color: '#15803D' }, canteenRequestBtn: { width: '100%', paddingVertical: 13, backgroundColor: '#0F172A', borderRadius: 14, alignItems: 'center', justifyContent: 'center' }, canteenRequestBtnText: { fontSize: 14, fontWeight: '800', color: '#FFFFFF' }, canteenHistoryCard: { backgroundColor: '#FFFFFF', borderRadius: 24, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1, marginBottom: 20 }, canteenTableHeaderRow: { flexDirection: 'row', backgroundColor: '#F8FAFC', borderBottomWidth: 1, borderBottomColor: '#E2E8F0', paddingVertical: 12, paddingHorizontal: 16 }, canteenTableHeaderText: { fontSize: 11, fontWeight: '800', color: '#64748B', letterSpacing: .5 }, canteenTableRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }, canteenCellDateText: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, canteenCellMealText: { fontSize: 13, fontWeight: '600', color: '#475569' }, canteenStatusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, borderWidth: 1 }, canteenStatusBadgeText: { fontSize: 11, fontWeight: '800' }, canteenActiveStudentPill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, backgroundColor: '#FAEDF7', borderWidth: 1, borderColor: '#E5C9E0', marginTop: 8 }, canteenActiveStudentPillText: { fontSize: 12, color: '#8C5E85' }, webHomeworkEmptyCard: { backgroundColor: '#FFFFFF', borderRadius: 24, borderWidth: 1, borderColor: '#E2E8F0', paddingVertical: 48, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1 }, webHomeworkEmptyTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A', marginTop: 14 }, webHomeworkEmptySubtitle: { fontSize: 13, color: '#64748B', marginTop: 4, textAlign: 'center' }, reportCardAwardIconBox: { width: 46, height: 46, borderRadius: 14, backgroundColor: '#FAEDF7', borderWidth: 1, borderColor: '#E5C9E0', alignItems: 'center', justifyContent: 'center' }, reportCardEmptyBox: { backgroundColor: '#FFFFFF', borderRadius: 24, borderWidth: 1, borderColor: '#E2E8F0', paddingVertical: 48, paddingHorizontal: 24, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1 }, reportCardEmptyTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A', marginTop: 14 }, reportCardEmptySub: { fontSize: 13, color: '#64748B', marginTop: 6, textAlign: 'center', lineHeight: 18, maxWidth: 280 }, feeStatCard: { backgroundColor: '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1, position: 'relative' }, feeStatAccentLine: { position: 'absolute', top: 0, left: 0, width: 4, height: '100%' }, feeStatContent: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, paddingLeft: 18 }, feeStatIconBox: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' }, feeStatLabel: { fontSize: 9, fontWeight: '800', color: '#94A3B8', letterSpacing: .5 }, feeStatValue: { fontSize: 18, fontWeight: '900', color: '#0F172A', marginTop: 2 }, invoiceLogContainerCard: { backgroundColor: '#FFFFFF', borderRadius: 24, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1, marginBottom: 20 }, invoiceLogHeaderBar: { backgroundColor: '#FAFAFA', borderBottomWidth: 1, borderBottomColor: '#F1F5F9', paddingHorizontal: 18, paddingVertical: 14 }, invoiceLogHeaderTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' }, invoiceLogEmptyBox: { paddingVertical: 48, alignItems: 'center', justifyContent: 'center' }, invoiceLogEmptyText: { fontSize: 13, fontWeight: '500', color: '#94A3B8', marginTop: 10 }, feesDuesBanner: { backgroundColor: '#FFFBEB', borderColor: '#FEF3C7', borderWidth: 1, borderRadius: 20, padding: 16, marginBottom: 16 }, feesDuesBannerDark: { backgroundColor: '#1E1B13', borderColor: '#78350F' }, feesDuesBannerOverdue: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }, feesDuesBannerOverdueDark: { backgroundColor: '#2A1215', borderColor: '#991B1B' }, feesDuesIconBox: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' }, feesDuesBadge: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12 }, feesDuesBadgeText: { fontSize: 10, fontWeight: '900', letterSpacing: .5, textTransform: 'uppercase' }, feesDuesTitle: { fontSize: 14, fontWeight: '800', color: '#0F172A', marginTop: 2 }, feesDuesSubtitle: { fontSize: 12, color: '#64748B', marginTop: 2, lineHeight: 17 }, feeInvoiceRowCard: { backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E2E8F0', padding: 14, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .02, shadowRadius: 3, elevation: 1 }, feeInvoiceRowCardOverdue: { borderColor: '#FECACA', backgroundColor: '#FFFDFD' }, feeInvoiceRowCardOverdueDark: { borderColor: '#7F1D1D', backgroundColor: '#1C1517' }, feeInvoiceTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, feeInvoiceSubtitle: { fontSize: 12, color: '#64748B', marginTop: 2 }, feePaidBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0' }, feePaidBadgeText: { fontSize: 11, fontWeight: '800', color: '#059669' }, feeOverdueBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' }, feeOverdueBadgeText: { fontSize: 11, fontWeight: '800', color: '#DC2626' }, feePendingBadge: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FDE68A' }, feePendingBadgeText: { fontSize: 11, fontWeight: '800', color: '#D97706' }, feeColLabel: { fontSize: 9, fontWeight: '800', color: '#94A3B8', letterSpacing: .5, textTransform: 'uppercase' }, feeDueDateValue: { fontSize: 13, fontWeight: '600', color: '#334155' }, feeOverdueTagPill: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 8, backgroundColor: '#FEE2E2', borderWidth: 1, borderColor: '#FECACA' }, feeOverdueTagPillText: { fontSize: 9, fontWeight: '900', color: '#DC2626', textTransform: 'uppercase' }, feeAmountValue: { fontSize: 16, fontWeight: '900', color: '#0F172A', marginTop: 2 }, feeCancelledText: { fontSize: 12, fontStyle: 'italic', color: '#94A3B8' }, feeReceiptText: { fontSize: 11, color: '#64748B' }, feeDownloadInvoiceBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#059669', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, shadowColor: '#059669', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .2, shadowRadius: 2, elevation: 2 }, feeDownloadInvoiceBtnText: { fontSize: 12, fontWeight: '800', color: '#FFFFFF' }, feeOverdueOfficeText: { fontSize: 11, fontWeight: '700', color: '#DC2626' }, feePendingOfficeText: { fontSize: 11, fontWeight: '600', color: '#B45309' }, feeDownloadLedgerBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, paddingHorizontal: 11, paddingVertical: 8, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 2, elevation: 1 }, feeDownloadLedgerBtnDark: { backgroundColor: '#1E293B', borderColor: '#475569' }, feeDownloadLedgerBtnText: { fontSize: 12, fontWeight: '700', color: '#1E293B' }, feeFiltersBar: { marginTop: 12, gap: 8 }, feeStatusPillsRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }, feeFilterPillBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0' }, feeFilterPillBtnDark: { backgroundColor: '#0F172A', borderColor: '#334155' }, feeFilterPillBtnActive: { backgroundColor: '#B07FA8', borderColor: '#B07FA8' }, feeFilterPillText: { fontSize: 12, fontWeight: '700', color: '#475569' }, feeFilterPillTextActive: { color: '#FFFFFF', fontWeight: '800' }, feeCategoryDropdownTrigger: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, alignSelf: 'flex-start', minWidth: 155, maxWidth: '100%' }, feeCategoryDropdownTriggerDark: { backgroundColor: '#0F172A', borderColor: '#334155' }, feeCategoryDropdownTriggerText: { fontSize: 12, fontWeight: '700', color: '#334155', flexShrink: 1 }, feeBalanceValue: { fontSize: 15, fontWeight: '900', color: '#0F172A', marginTop: 2 }, feeResetFiltersBtn: { marginTop: 12, backgroundColor: '#B07FA8', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 }, feeResetFiltersBtnText: { fontSize: 12, fontWeight: '800', color: '#FFFFFF' }, headerLeftBrand: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 10 }, headerBackBtn: { width: 32, height: 32, borderRadius: 8, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center', marginRight: 4 }, headerBackBtnDark: { backgroundColor: '#1E293B' }, teacherAvatarBadge: { width: 38, height: 38, borderRadius: 19, overflow: 'hidden', justifyContent: 'center', alignItems: 'center', backgroundColor: '#10B981', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .12, shadowRadius: 2.5, elevation: 2.5 }, teacherAvatarBadgeDark: { borderColor: '#334155', borderWidth: 1 }, teacherAvatarImg: { width: 38, height: 38, borderRadius: 19 }, teacherAvatarGreenCircle: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#10B981', justifyContent: 'center', alignItems: 'center' }, teacherAvatarInitialsText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', letterSpacing: .5 }, teacherBadgePill: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FAEDF7', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 }, teacherBadgePillDark: { backgroundColor: 'rgba(176, 127, 168, 0.2)' }, teacherBadgeText: { fontSize: 10, fontWeight: '800', color: '#B07FA8' }, headerNotifCircleBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center', position: 'relative' }, headerNotifCircleBtnDark: { backgroundColor: '#1E293B', borderWidth: 1, borderColor: '#334155' }, headerNotifBadge: { position: 'absolute', top: -2, right: -2, backgroundColor: '#EF4444', borderRadius: 9, minWidth: 16, height: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3, borderWidth: 1.5, borderColor: '#FFFFFF' }, headerNotifBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800' }, notifBackdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.45)', justifyContent: 'flex-start', paddingTop: 60, paddingHorizontal: 16 }, notifModalCard: { backgroundColor: '#FFFFFF', borderRadius: 20, padding: 18, elevation: 8, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: .15, shadowRadius: 12, borderWidth: 1, borderColor: '#E2E8F0' }, notifModalCardDark: { backgroundColor: '#0F172A', borderColor: '#1E293B' }, notifModalHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }, notifBellIconBox: { width: 36, height: 36, borderRadius: 10, backgroundColor: '#FAEDF7', alignItems: 'center', justifyContent: 'center' }, notifModalTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' }, notifModalSubtitle: { fontSize: 11, color: '#64748B', fontWeight: '600' }, notifMarkAllBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: '#F1F5F9' }, notifMarkAllText: { fontSize: 11, fontWeight: '700', color: '#B07FA8' }, notifCloseCircleBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' }, notifEmptyBox: { alignItems: 'center', paddingVertical: 36, gap: 8 }, notifEmptyTitle: { fontSize: 15, fontWeight: '700', color: '#1E293B' }, notifEmptySubtitle: { fontSize: 12, color: '#94A3B8', textAlign: 'center' }, notifItemRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#F8FAFC' }, notifItemRowUnread: { backgroundColor: '#FAEDF7', marginHorizontal: -8, paddingHorizontal: 8, borderRadius: 10 }, notifItemRowDark: { borderBottomColor: '#1E293B' }, notifDot: { width: 8, height: 8, borderRadius: 4, marginTop: 5 }, notifDotUnread: { backgroundColor: '#B07FA8' }, notifDotRead: { backgroundColor: '#CBD5E1' }, notifModalItemTitle: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, notifItemDate: { fontSize: 10, color: '#94A3B8', fontWeight: '600' }, notifItemMessage: { fontSize: 12, color: '#64748B', marginTop: 2, lineHeight: 16 }, notifFooterBtn: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#F1F5F9', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }, notifFooterBtnText: { fontSize: 12, fontWeight: '700', color: '#B07FA8' }, settingsContainer: { gap: 14, paddingBottom: 20 }, settingsHeaderCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .04, shadowRadius: 6, elevation: 2, marginBottom: 2 }, settingsHeaderIconRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 }, settingsHeaderIconBadge: { width: 44, height: 44, borderRadius: 12, backgroundColor: '#FAEDF7', alignItems: 'center', justifyContent: 'center' }, settingsHeaderTitle: { fontSize: 17, fontWeight: '800', color: '#0F172A' }, settingsHeaderSubtitle: { fontSize: 12, color: '#64748B', marginTop: 2 }, settingsSegmentedBar: { flexDirection: 'row', backgroundColor: '#F1F5F9', borderRadius: 12, padding: 3, gap: 4 }, settingsSegmentedBarDark: { backgroundColor: '#1E293B' }, settingsSegmentBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 9, paddingHorizontal: 8, borderRadius: 9, gap: 6 }, settingsSegmentBtnActive: { backgroundColor: '#FFFFFF', shadowColor: '#000000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .08, shadowRadius: 2, elevation: 2 }, settingsSegmentBtnActiveDark: { backgroundColor: '#0F172A' }, settingsSegmentBtnText: { fontSize: 12, fontWeight: '700', color: '#64748B' }, settingsSegmentBtnTextActive: { color: '#B07FA8', fontWeight: '800' }, settingsBadgeCounter: { backgroundColor: '#EF4444', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 10, marginLeft: 2 }, settingsBadgeCounterText: { fontSize: 10, fontWeight: '800', color: '#FFFFFF' }, settingsCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .04, shadowRadius: 6, elevation: 2 }, settingsCardDark: { backgroundColor: '#0F172A', borderColor: '#1E293B' }, settingsCardHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 }, settingsCardIconBadge: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }, settingsCardTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, settingsCardSub: { fontSize: 12, color: '#64748B', marginTop: 2 }, settingsSectionSubHeader: { fontSize: 14, fontWeight: '800', color: '#0F172A', marginBottom: 10 }, themeCardsRow: { flexDirection: 'row', gap: 12, marginBottom: 16 }, themeOptionCard: { flex: 1, backgroundColor: '#F8FAFC', borderRadius: 16, borderWidth: 2, borderColor: '#E2E8F0', padding: 14, alignItems: 'center', justifyContent: 'center' }, themeOptionCardActive: { borderColor: '#B07FA8', backgroundColor: '#FAEDF7' }, themeOptionCardActiveDark: { borderColor: '#D8B4D2', backgroundColor: '#241624' }, themeOptionIconCircle: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', marginBottom: 8 }, themeOptionTitle: { fontSize: 14, fontWeight: '800', color: '#0F172A', marginBottom: 2 }, themeOptionSub: { fontSize: 11, color: '#64748B', textAlign: 'center', marginBottom: 10, lineHeight: 14 }, themeSelectRadio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center' }, themeSelectRadioActive: { borderColor: '#B07FA8' }, themeSelectRadioActiveDark: { borderColor: '#D8B4D2' }, themeSelectRadioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#B07FA8' }, themeSwitchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 14, borderTopWidth: 1, borderTopColor: '#F1F5F9' }, themeSwitchLabel: { fontSize: 13, fontWeight: '800', color: '#0F172A' }, themeSwitchSub: { fontSize: 11, color: '#64748B', marginTop: 2 }, themePreviewBox: { borderRadius: 14, padding: 14, borderWidth: 1 }, themePreviewBoxLight: { backgroundColor: '#F8FAFC', borderColor: '#E2E8F0' }, themePreviewBoxDark: { backgroundColor: '#1E293B', borderColor: '#334155' }, previewBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: '#FAEDF7' }, settingsInfoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }, settingsInfoLabel: { fontSize: 12, fontWeight: '600', color: '#64748B' }, settingsInfoValue: { fontSize: 12, fontWeight: '700', color: '#0F172A' }, webPageHeaderBox: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, webPageHeaderTitle: { fontSize: 19, fontWeight: '800', color: '#0F172A', letterSpacing: -.3 }, webPageHeaderSubtitle: { fontSize: 12, color: '#64748B', marginTop: 4, fontWeight: '500', lineHeight: 17 }, webSelectDropdownTrigger: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 }, webSelectDropdownTriggerText: { fontSize: 12, fontWeight: '700', color: '#334155' }, attKpiRow: { flexDirection: 'row', alignItems: 'stretch', width: '100%', gap: 8, marginBottom: 14 }, attKpiTile: { flex: 1, flexBasis: 0, minWidth: 0, borderRadius: 14, borderWidth: 1, paddingVertical: 12, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' }, attKpiTileVal: { fontSize: 18, fontWeight: '900', marginBottom: 2, textAlign: 'center' }, attKpiTileLabel: { fontSize: 9, fontWeight: '800', letterSpacing: .2, color: '#64748B', textTransform: 'uppercase', textAlign: 'center' }, webAttendanceCardSection: { backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden', marginBottom: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, webEmptyStateCard: { paddingVertical: 44, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' }, webEmptyStateTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A', marginTop: 12 }, webEmptyStateSub: { fontSize: 13, color: '#64748B', marginTop: 4, textAlign: 'center' }, webAttRecordRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, paddingHorizontal: 14, backgroundColor: '#FFFFFF' }, webAttRecordRowBorder: { borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }, webAttCalendarIconBox: { width: 38, height: 38, borderRadius: 11, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' }, webAttRecordDateText: { fontSize: 14, fontWeight: '800', color: '#0F172A' }, webAttSessionBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' }, webAttSessionBadgeText: { fontSize: 10, fontWeight: '700', color: '#475569' }, webAttRemarkText: { fontSize: 12, color: '#64748B', marginTop: 4 }, webAttStatusPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1 }, webAttStatusPillPresent: { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0' }, webAttStatusPillAbsent: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }, webAttStatusPillLate: { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }, webAttStatusPillText: { fontSize: 11, fontWeight: '800' }, libraryHeaderCard: { backgroundColor: '#FFFFFF', borderRadius: 20, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, libraryHeaderIconBox: { width: 46, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' }, libraryHeaderTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A', letterSpacing: -.2 }, libraryHeaderSubtitle: { fontSize: 12, color: '#64748B', marginTop: 2, lineHeight: 16 }, libraryRefreshBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }, libraryRefreshBtnText: { fontSize: 12, fontWeight: '700', color: '#475569' }, libraryKpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14 }, libraryKpiCard: { width: '48.2%', flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 12, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 3, elevation: 2 }, libraryKpiIconBox: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center' }, libraryKpiLabel: { fontSize: 10, fontWeight: '800', color: '#64748B', letterSpacing: .4, textTransform: 'uppercase' }, libraryKpiValue: { fontSize: 18, fontWeight: '900', color: '#0F172A', marginTop: 2 }, librarySearchBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E2E8F0', paddingHorizontal: 12, height: 44, gap: 8, marginBottom: 12 }, librarySearchInput: { flex: 1, fontSize: 13, color: '#0F172A', paddingVertical: 0 }, libraryFilterTabsRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 14 }, libraryFilterTabBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10, borderWidth: 1 }, libraryFilterTabBtnActive: { backgroundColor: '#9D6E97', borderColor: '#9D6E97' }, libraryFilterTabBtnInactive: { backgroundColor: '#FFFFFF', borderColor: '#E2E8F0' }, libraryFilterTabBtnText: { fontSize: 12, fontWeight: '700', color: '#64748B' }, libraryFilterTabBtnTextActive: { color: '#FFFFFF', fontWeight: '800' }, libraryBookCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, libraryBookTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' }, libraryBookAuthor: { fontSize: 12, fontWeight: '500', color: '#64748B', marginTop: 2 }, libraryStatusBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1 }, libraryStatusBadgeText: { fontSize: 11, fontWeight: '800' }, libraryCategoryTag: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 }, libraryCategoryTagText: { fontSize: 11, fontWeight: '700', color: '#475569' }, libraryIsbnText: { fontSize: 11, color: '#64748B', fontWeight: '600' }, libraryDetailsSubCard: { marginTop: 12, borderRadius: 12, borderWidth: 1, padding: 12 }, libraryDetailsGridRow: { flexDirection: 'row', gap: 12 }, libraryDetailLabel: { fontSize: 10, fontWeight: '800', color: '#94A3B8', letterSpacing: .4, textTransform: 'uppercase' }, libraryDetailVal: { fontSize: 12, fontWeight: '700', color: '#334155' }, libraryReturnDateRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#E2E8F0' }, libraryReturnDateVal: { fontSize: 12, fontWeight: '800' }, libraryEmptyCard: { backgroundColor: '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0', paddingVertical: 44, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' }, libraryEmptyIconBox: { width: 60, height: 60, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginBottom: 14 }, libraryEmptyTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A', textAlign: 'center' }, libraryEmptySubtitle: { fontSize: 13, color: '#64748B', textAlign: 'center', marginTop: 6, lineHeight: 19 }, transportMainCard: { backgroundColor: '#FFFFFF', borderRadius: 22, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .05, shadowRadius: 6, elevation: 2 }, transportCardHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderBottomColor: '#F1F5F9', gap: 12 }, transportBusLabel: { fontSize: 10, fontWeight: '800', color: '#94A3B8', letterSpacing: .6, textTransform: 'uppercase' }, transportBusNumber: { fontSize: 20, fontWeight: '900', color: '#0F172A', marginTop: 2, letterSpacing: .4 }, transportBusModel: { fontSize: 12, fontWeight: '600', color: '#64748B', marginTop: 2 }, transportActiveBadge: { backgroundColor: '#DCFCE7', borderWidth: 1, borderColor: '#BBF7D0', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }, transportActiveBadgeText: { fontSize: 11, fontWeight: '800', color: '#15803D' }, transportTilesGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10, padding: 16 }, transportTile: { width: '48.2%', flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#F8FAFC', borderRadius: 14, borderWidth: 1, borderColor: '#E2E8F0', padding: 12 }, transportTileIconBox: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }, transportTileLabel: { fontSize: 9, fontWeight: '800', color: '#94A3B8', letterSpacing: .5, textTransform: 'uppercase' }, transportTileValue: { fontSize: 13, fontWeight: '700', color: '#0F172A', marginTop: 2 }, transportCallBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#B07FA8', paddingHorizontal: 18, paddingVertical: 11, borderRadius: 12, alignSelf: 'flex-start', shadowColor: '#B07FA8', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .25, shadowRadius: 4, elevation: 2 }, transportCallBtnText: { fontSize: 13, fontWeight: '800', color: '#FFFFFF' }, transportFeeSection: { padding: 16, borderTopWidth: 1, borderTopColor: '#F1F5F9' }, transportFeeTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, transportFeeTableCard: { backgroundColor: '#F8FAFC', borderRadius: 14, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden' }, transportFeeTableHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, backgroundColor: '#F1F5F9', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }, transportFeeHeaderCell: { fontSize: 10, fontWeight: '800', color: '#94A3B8', letterSpacing: .5, textTransform: 'uppercase' }, transportFeeTableRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 12 }, transportFeeDateText: { fontSize: 12, fontWeight: '600', color: '#475569' }, transportFeeNameText: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, transportFeeYearText: { fontSize: 11, color: '#94A3B8', marginTop: 2 }, transportFeeAmountText: { fontSize: 13, fontWeight: '800', color: '#0F172A', textAlign: 'right' }, childDropdownItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 8, borderRadius: 8, gap: 10 }, childDropdownItemActive: { backgroundColor: '#FAEDF7' }, childDropdownAvatar: { width: 30, height: 30, borderRadius: 15, backgroundColor: '#faedf7', justifyContent: 'center', alignItems: 'center' }, childDropdownAvatarText: { fontSize: 12, fontWeight: '800', color: '#B07FA8' }, childDropdownName: { fontSize: 14, fontWeight: '700', color: '#0F172A', flex: 1 }, childDropdownDivider: { height: 1, backgroundColor: '#E5C9E0', marginVertical: 6 }, linkAnotherChildBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 8, gap: 6 }, linkAnotherChildBtnText: { fontSize: 13, fontWeight: '800', color: '#B07FA8' }, darkHeroBannerCard: { backgroundColor: '#1E293B', borderRadius: 18, padding: 18, flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 }, darkHeroAvatarCircle: { width: 54, height: 54, borderRadius: 27, backgroundColor: '#faedf7', justifyContent: 'center', alignItems: 'center' }, darkHeroAvatarText: { fontSize: 20, fontWeight: '800', color: '#1E293B' }, darkHeroStudentName: { fontSize: 18, fontWeight: '800', color: '#FFFFFF' }, darkHeroSubRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, flexWrap: 'wrap' }, darkHeroClassText: { fontSize: 12, fontWeight: '600', color: '#94A3B8' }, darkHeroBullet: { fontSize: 12, color: '#64748B' }, darkHeroIdText: { fontSize: 12, fontWeight: '600', color: '#94A3B8' }, overviewSectionCard: { backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: '#E2E8F0', padding: 16, marginBottom: 16 }, overviewSectionHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }, overviewSectionTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, attendanceDonutWrapper: { alignItems: 'center', justifyContent: 'center', paddingVertical: 8 }, attendanceDonutRing: { width: 88, height: 88, borderRadius: 44, borderWidth: 6, borderColor: '#E2E8F0', justifyContent: 'center', alignItems: 'center', backgroundColor: '#FFFFFF' }, attendanceDonutText: { fontSize: 22, fontWeight: '900', color: '#0F172A' }, attSummaryTripleRow: { flexDirection: 'row', gap: 8, marginTop: 14 }, attSummaryBox: { flex: 1, flexBasis: 0, minWidth: 0, borderWidth: 1, borderRadius: 12, paddingVertical: 8, alignItems: 'center' }, attSummaryBoxNumber: { fontSize: 18, fontWeight: '800' }, attSummaryBoxLabel: { fontSize: 10, fontWeight: '800', marginTop: 2, letterSpacing: .5 }, attSummaryStatusBanner: { backgroundColor: '#F8FAFC', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', paddingVertical: 10, marginTop: 12, alignItems: 'center' }, attSummaryStatusBannerText: { fontSize: 11, fontWeight: '700', color: '#64748B', letterSpacing: .5 }, assessmentsEmptyContainer: { alignItems: 'center', justifyContent: 'center', paddingVertical: 20 }, assessmentsEmptyIconCircle: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#F8FAFC', justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#E2E8F0' }, assessmentsEmptyTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A', marginTop: 10 }, assessmentsEmptySub: { fontSize: 12, color: '#64748B', textAlign: 'center', marginTop: 4, paddingHorizontal: 16, lineHeight: 17 }, assessmentRowItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }, assessmentRowTitle: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, assessmentRowDate: { fontSize: 11, color: '#64748B', marginTop: 2 }, assessmentGradePill: { backgroundColor: '#FAEDF7', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }, assessmentGradePillText: { fontSize: 12, fontWeight: '800', color: '#B07FA8' }, homeworkCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, subjectTagBox: { backgroundColor: '#faedf7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }, subjectTagText: { fontSize: 10, fontWeight: '800', color: '#B07FA8' }, homeworkTitleText: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, hwStatusPill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 }, hwStatusPillText: { fontSize: 11, fontWeight: '700' }, homeworkDescText: { fontSize: 12, color: '#475569', marginTop: 6, lineHeight: 18 }, homeworkMetaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#F1F5F9' }, hwDateLabel: { fontSize: 11, color: '#64748B' }, hwActionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#B07FA8', borderRadius: 10, paddingVertical: 8, marginTop: 12 }, hwActionBtnUndo: { backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#CBD5E1' }, hwActionBtnText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' }, unlinkStudentBtnBox: { width: 32, height: 32, borderRadius: 8, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', justifyContent: 'center', alignItems: 'center' }, webNoticeTabsRow: { flexDirection: 'row', gap: 16, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', marginBottom: 16 }, webNoticeTabBtn: { paddingBottom: 10, paddingHorizontal: 4 }, webNoticeTabBtnActive: { borderBottomWidth: 2.5, borderBottomColor: '#B07FA8' }, webNoticeTabBtnText: { fontSize: 14, fontWeight: '700', color: '#64748B' }, webNoticeTabBtnTextActive: { color: '#B07FA8', fontWeight: '800' }, noticeEmptyCard: { backgroundColor: '#FFFFFF', borderRadius: 24, borderWidth: 1, borderColor: '#E2E8F0', paddingVertical: 48, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1 }, noticeItemCard: { backgroundColor: '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0', padding: 18, marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .03, shadowRadius: 4, elevation: 1 }, noticeImageWrapper: { marginTop: 10, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' }, noticeCardImage: { width: '100%', height: 200, backgroundColor: '#F1F5F9' }, noticeImageNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderTopColor: '#E2E8F0' }, noticeImageNameText: { flex: 1, fontSize: 11, fontWeight: '600', color: '#475569' }, calendarContainerCard: { backgroundColor: '#FFFFFF', borderRadius: 24, borderWidth: 1, borderColor: '#E2E8F0', padding: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .03, shadowRadius: 6, elevation: 1, marginBottom: 20 }, calendarContainerCardDark: { backgroundColor: '#0F172A', borderColor: '#1E293B' }, calMainHeaderTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A' }, calendarToolbarRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 14 }, calNavArrowBtn: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center', backgroundColor: '#F8FAFC' }, calNavArrowBtnDark: { backgroundColor: '#1E293B', borderColor: '#334155' }, calMonthYearText: { fontSize: 15, fontWeight: '800', color: '#0F172A', minWidth: 110, textAlign: 'center' }, calLegendChipText: { fontSize: 10, fontWeight: '800', color: '#64748B', letterSpacing: .5 }, cardContainer: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, percentageBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }, percentageBadgeText: { fontSize: 11, fontWeight: '800' }, floatingNavWrapper: { position: 'absolute', bottom: 16, left: 16, right: 16 }, floatingNavPillContainer: { flexDirection: 'row', backgroundColor: '#FFFFFF', borderRadius: 30, paddingVertical: 6, paddingHorizontal: 8, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: .12, shadowRadius: 12, elevation: 8, borderWidth: 1, borderColor: '#E2E8F0' }, floatingTabItemBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 6, borderRadius: 20 }, floatingTabItemBtnActive: { backgroundColor: '#faedf7' }, floatingTabLabelText: { fontSize: 9, fontWeight: '600', color: '#64748B', marginTop: 2 }, floatingTabLabelTextActive: { color: '#B07FA8', fontWeight: '800' }, calendarPickerTriggerBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 }, filterChipBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' }, filterChipBtnActive: { backgroundColor: '#faedf7', borderColor: '#B07FA8' }, filterChipText: { fontSize: 11, fontWeight: '600', color: '#64748B' }, filterChipTextActive: { color: '#B07FA8', fontWeight: '800' }, linkModalHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }, linkModalTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A' }, linkErrorBannerBox: { backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 16 }, linkErrorBannerText: { color: '#DC2626', fontSize: 12.5, fontWeight: '500', lineHeight: 18 }, linkFieldLabel: { fontSize: 13, fontWeight: '700', color: '#334155', marginBottom: 6 }, linkDobInputRow: { height: 44, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF' }, linkDobCalendarIconBtn: { padding: 4 }, linkModalButtonsRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 22 }, linkCancelBtn: { paddingVertical: 10, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' }, linkCancelBtnText: { fontSize: 13, fontWeight: '700', color: '#334155' }, linkSubmitBtn: { paddingVertical: 10, paddingHorizontal: 20, borderRadius: 10, backgroundColor: '#B07FA8' }, linkSubmitBtnText: { fontSize: 13, fontWeight: '700', color: '#FFFFFF' }, activeChildBadgePill: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#DCFCE7', borderWidth: 1, borderColor: '#BBF7D0', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }, activeChildGreenDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#16A34A' }, activeChildBadgeText: { fontSize: 11, fontWeight: '800', color: '#15803D' }, makeActiveChildBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }, makeActiveChildBtnText: { fontSize: 11, fontWeight: '700', color: '#64748B' }, admissionNumberBadgePill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }, admissionNumberBadgeText: { fontSize: 11, fontWeight: '800' }, enrolledStudentDivider: { height: 1, backgroundColor: '#F1F5F9', marginVertical: 12 }, enrolledStudentMetaTable: { gap: 8 }, enrolledStudentMetaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 3 }, enrolledStudentMetaLabel: { fontSize: 12, fontWeight: '600', color: '#64748B' }, enrolledStudentMetaVal: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, enrolledStudentFooterRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderTopColor: '#F1F5F9' }, enrolledOverviewBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#B07FA8', paddingVertical: 10, borderRadius: 12 }, enrolledOverviewBtnText: { fontSize: 13, fontWeight: '800', color: '#FFFFFF' }, enrolledReportCardBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', paddingVertical: 10, borderRadius: 12 }, enrolledReportCardBtnText: { fontSize: 13, fontWeight: '700', color: '#0F172A' }, setAsActiveFullBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#FFFFFF', borderWidth: 1.5, borderColor: '#B07FA8', paddingVertical: 10, borderRadius: 12 }, setAsActiveFullBtnText: { fontSize: 13, fontWeight: '800', color: '#B07FA8' }, addSiblingTextBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, alignSelf: 'flex-start', marginTop: 8 }, addSiblingTextBtnLabel: { fontSize: 12, fontWeight: '800' }, otherSiblingsEmptyBox: { backgroundColor: '#F8FAFC', borderRadius: 16, borderWidth: 1, borderColor: '#E2E8F0', padding: 20, alignItems: 'center' }, otherSiblingsEmptyText: { fontSize: 12, color: '#64748B', textAlign: 'center', lineHeight: 18 }, siblingRecordCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, siblingAvatarBox: { width: 44, height: 44, borderRadius: 12, backgroundColor: '#FAEDF7', alignItems: 'center', justifyContent: 'center' }, siblingAvatarText: { fontSize: 15, fontWeight: '800', color: '#B07FA8' }, siblingRelBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }, siblingRelBadgeText: { fontSize: 11, fontWeight: '700', color: '#475569' }, siblingActionIconBtn: { padding: 6 }, siblingMetaContainer: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#F1F5F9', gap: 6 }, siblingVerifyLinkBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 12, paddingVertical: 10, borderRadius: 12 }, siblingVerifyLinkBtnText: { fontSize: 12, fontWeight: '800', color: '#B07FA8' }, perfCardsCol: { gap: 12, marginBottom: 16 }, perfStatusCard: { backgroundColor: '#B07FA8', borderRadius: 20, padding: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', shadowColor: '#B07FA8', shadowOffset: { width: 0, height: 3 }, shadowOpacity: .25, shadowRadius: 6, elevation: 3 }, perfStatusLabel: { fontSize: 14, fontWeight: '800', color: '#FFFFFF' }, perfStatusBadge: { backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999 }, perfStatusBadgeText: { fontSize: 11, fontWeight: '900', letterSpacing: .5 }, perfMetricCard: { backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E2E8F0', flexDirection: 'row', alignItems: 'center', gap: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, perfAwardIconBox: { backgroundColor: '#DCFCE7', alignItems: 'center', justifyContent: 'center' }, perfMetricLabel: { fontSize: 11, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }, perfMetricVal: { fontSize: 24, fontWeight: '900', color: '#0F172A' }, webContentContainerCard: { backgroundColor: '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden', marginBottom: 16 }, webContentHeaderBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 14, backgroundColor: '#F8FAFC', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }, webContentHeaderTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' }, assessmentListItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }, ptmCardBox: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .04, shadowRadius: 4, elevation: 2 }, ptmAvatarCircle: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }, ptmStatusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }, ptmStatusBadgeText: { fontSize: 11, fontWeight: '800' }, ptmDetailsSubCard: { flexDirection: 'row', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#E2E8F0' }, ptmUpcomingPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }, ptmUpcomingPillText: { fontSize: 11, fontWeight: '800', color: '#B07FA8' }, ptmCancelActionBtnText: { fontSize: 12, fontWeight: '800', color: '#EF4444' }, ptmEmptyCard: { backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E2E8F0', padding: 28, alignItems: 'center', justifyContent: 'center' }, attDropdownOptionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, paddingHorizontal: 14, borderRadius: 10, marginBottom: 4 }, attDropdownOptionRowSelected: { backgroundColor: '#FAEDF7' }, attDropdownOptionText: { fontSize: 14, fontWeight: '600', color: '#334155' }, attDropdownOptionTextSelected: { fontWeight: '800', color: '#B07FA8' }, addOrLinkTabsWrapper: { flexDirection: 'row', backgroundColor: '#F1F5F9', borderRadius: 12, padding: 4, marginBottom: 8 }, addOrLinkTabBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 9, borderRadius: 9 }, addOrLinkTabBtnActive: { backgroundColor: '#FFFFFF', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: .08, shadowRadius: 2, elevation: 2 }, addOrLinkTabBtnText: { fontSize: 12, fontWeight: '700', color: '#64748B' }, linkNoticeBannerBox: { backgroundColor: '#FAEDF7', borderWidth: 1, borderColor: '#EEC9DB', borderRadius: 12, padding: 12, marginBottom: 12 }, linkNoticeBannerText: { fontSize: 12, color: '#8C5E85', lineHeight: 18 }, modalFieldLabel: { fontSize: 11, fontWeight: '800', color: '#64748B', letterSpacing: .5, marginBottom: 6 }, modalDobInputBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingRight: 10 }, modalActionButtonsRow: { flexDirection: 'row', gap: 10, marginTop: 18 }, modalCancelBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' }, modalCancelBtnText: { fontSize: 13, fontWeight: '700', color: '#475569' }, modalVerifyLinkBtn: { flex: 1.4, alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 12, backgroundColor: '#B07FA8' }, modalVerifyLinkBtnText: { fontSize: 13, fontWeight: '800', color: '#FFFFFF' }, modalFieldTextInput: { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#0F172A', backgroundColor: '#FFFFFF' }, modalAddSiblingBtn: { flex: 1.3, alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 12, backgroundColor: '#B07FA8' }, modalAddSiblingBtnText: { fontSize: 13, fontWeight: '800', color: '#FFFFFF' }, unlinkModalCircleIconBox: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FEE2E2', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }, unlinkModalTitleText: { fontSize: 18, fontWeight: '800', color: '#0F172A', marginBottom: 6 }, unlinkModalMessageText: { fontSize: 13, color: '#64748B', textAlign: 'center', lineHeight: 19 }, unlinkModalCancelBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 12, backgroundColor: '#F1F5F9' }, unlinkModalCancelBtnText: { fontSize: 13, fontWeight: '700', color: '#475569' }, unlinkModalConfirmBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 12, backgroundColor: '#DC2626' }, unlinkModalConfirmBtnText: { fontSize: 13, fontWeight: '800', color: '#FFFFFF' } };
const lightStyles = StyleSheet.create(baseStyles);
const darkStyles = StyleSheet.create((function (e: any) { const t: any = {}, r = new Set(['container', 'tabScrollContent', 'tabScrollContentWithFloatingNav', 'topHeaderBar']); for (const [a, n] of Object.entries<any>(e)) { if (n && 'object' == typeof n && !Array.isArray(n)) { var l = { ...n }, s = l.backgroundColor ? String(l.backgroundColor).toLowerCase() : ''; s && ('#ffffff' === s || '#fff' === s ? l.backgroundColor = r.has(a) ? '#0B0F19' : '#0F172A' : '#f8fafc' === s || '#fafafa' === s || '#f9fafb' === s ? l.backgroundColor = r.has(a) ? '#0B0F19' : '#1E293B' : '#f1f5f9' === s || '#f3f4f6' === s || '#e2e8f0' === s ? l.backgroundColor = '#1E293B' : '#faedf7' === s || '#fdf2f8' === s || '#f5eff4' === s || '#fdf4ff' === s || '#FAEDF7' === s || '#FAEDF7' === s || '#f5eff4' === s ? l.backgroundColor = 'rgba(176, 127, 168, 0.2)' : '#fef3c7' === s || '#fffbeb' === s || '#fefce8' === s ? l.backgroundColor = 'rgba(245, 158, 11, 0.18)' : '#dcfce7' === s || '#ecfdf5' === s || '#f0fdf4' === s ? l.backgroundColor = 'rgba(16, 185, 129, 0.18)' : '#fee2e2' !== s && '#fef2f2' !== s && '#fff1f2' !== s || (l.backgroundColor = 'rgba(239, 68, 68, 0.18)')); var d = (e: any) => { var t = String(e).toLowerCase(); return '#e2e8f0' === t || '#cbd5e1' === t ? '#334155' : '#f1f5f9' === t || '#f8fafc' === t ? '#1E293B' : '#eec9db' === t || '#e5c9e0' === t || '#b07fa8' === t ? 'rgba(176, 127, 168, 0.45)' : '#fecaca' === t || '#fca5a5' === t || '#fecdd3' === t ? 'rgba(248, 113, 113, 0.35)' : '#bbf7d0' === t || '#a7f3d0' === t ? 'rgba(52, 211, 153, 0.35)' : '#fde68a' === t ? 'rgba(251, 191, 36, 0.35)' : '#E5C9E0' === t || '#E5C9E0' === t ? 'rgba(176, 127, 168, 0.4)' : e }; if (l.borderColor && (l.borderColor = d(l.borderColor)), l.borderTopColor && (l.borderTopColor = d(l.borderTopColor)), l.borderBottomColor && (l.borderBottomColor = d(l.borderBottomColor)), l.borderLeftColor && (l.borderLeftColor = d(l.borderLeftColor)), l.borderRightColor && (l.borderRightColor = d(l.borderRightColor)), l.color) { var h = String(l.color).toLowerCase(); '#0f172a' === h || '#1e293b' === h || '#111827' === h || '#000000' === h || '#000' === h ? l.color = '#F8FAFC' : '#334155' === h ? l.color = '#E2E8F0' : '#475569' === h ? l.color = '#CBD5E1' : '#64748b' === h ? l.color = '#94A3B8' : '#15803d' === h || '#166534' === h || '#059669' === h ? l.color = '#4ADE80' : '#78350f' === h || '#92400e' === h || '#b45309' === h ? l.color = '#FBBF24' : '#7f1d1d' === h || '#991b1b' === h || '#b91c1c' === h || '#dc2626' === h ? l.color = '#F87171' : '#8c5e85' !== h && '#8C5E85' !== h && '#8C5E85' !== h || (l.color = '#D8B4D2') } t[a] = l } else t[a] = n } return t.container = { ...t.container, backgroundColor: '#0B0F19' }, t.topHeaderBar = { ...t.topHeaderBar, backgroundColor: '#0B0F19', borderBottomColor: '#1E293B' }, t.modalCardContainer = { ...t.modalCardContainer, backgroundColor: '#0F172A', borderColor: '#334155', borderWidth: 1 }, t.settingsInfoRow = { ...t.settingsInfoRow, borderBottomColor: '#1E293B' }, t.webPageHeaderBox = { ...t.webPageHeaderBox, backgroundColor: '#0F172A', borderColor: '#1E293B' }, t.perfStatusCard = { ...t.perfStatusCard, backgroundColor: '#7e5176' }, t.perfStatusBadge = { ...t.perfStatusBadge, backgroundColor: '#0F172A' }, t.libraryFilterTabBtnActive = { ...t.libraryFilterTabBtnActive, backgroundColor: '#B07FA8', borderColor: '#B07FA8' }, t.libraryFilterTabBtnTextActive = { ...t.libraryFilterTabBtnTextActive, color: '#FFFFFF' }, t.feeFilterPillBtnActive = { ...t.feeFilterPillBtnActive, backgroundColor: '#B07FA8', borderColor: '#B07FA8' }, t.feeFilterPillTextActive = { ...t.feeFilterPillTextActive, color: '#FFFFFF' }, t.feeResetFiltersBtn = { ...t.feeResetFiltersBtn, backgroundColor: '#B07FA8' }, t.feeCategoryDropdownTriggerDark = { ...t.feeCategoryDropdownTriggerDark, borderColor: '#334155' }, t.attDropdownOptionRowSelected = { ...t.attDropdownOptionRowSelected, backgroundColor: 'rgba(176, 127, 168, 0.2)' }, t.attDropdownOptionTextSelected = { ...t.attDropdownOptionTextSelected, color: '#D8B4D2' }, t.pageSquarePill = { ...t.pageSquarePill, backgroundColor: '#1E293B', borderColor: '#334155' }, t.pageSquareText = { ...t.pageSquareText, color: '#FFFFFF' }, t.pageSquarePillActive = { ...t.pageSquarePillActive, backgroundColor: '#B07FA8', borderColor: '#B07FA8' }, t.pageSquareTextActive = { ...t.pageSquareTextActive, color: '#FFFFFF' }, t.arrowIconButton = { ...t.arrowIconButton, backgroundColor: '#1E293B', borderColor: '#334155' }, t.arrowIconButtonDisabled = { ...t.arrowIconButtonDisabled, backgroundColor: '#0F172A', borderColor: '#1E293B' }, t.paginationEllipsisText = { ...t.paginationEllipsisText, color: '#CBD5E1' }, t.chatBubbleMe = { ...t.chatBubbleMe, backgroundColor: '#9D6E97' }, t.chatBubbleTeacher = { ...t.chatBubbleTeacher, backgroundColor: '#1E293B', borderColor: '#334155' }, t })(baseStyles));

// Standardized Module Header Card Component (Matching Admin Parity)
const ModuleHeaderCard = ({
  icon,
  title,
  subtitle,
  badgeText,
  rightAction,
}: {
  icon?: string;
  title: string;
  subtitle?: string;
  badgeText?: string;
  rightAction?: { label: string; icon?: string; onPress: () => void };
}) => {
  const { isDark } = React.useContext(StudentThemeContext);
  const styles = isDark ? darkStyles : lightStyles;
  return (
    <View style={styles.moduleHeroHeaderCard}>
      <View style={styles.headerCardTopRow}>
        <View style={styles.headerCardTitleWrapper}>
          {icon ? <IconComp name={icon} size={22} color="#FFFFFF" style={styles.headerCardIcon} /> : null}
          <Text style={styles.moduleHeroTitle} numberOfLines={2}>
            {title}
          </Text>
        </View>

        {badgeText ? (
          <View style={styles.headerCardBadge}>
            <Text style={styles.headerCardBadgeText}>{badgeText}</Text>
          </View>
        ) : rightAction ? (
          <TouchableOpacity
            style={styles.headerCardPrimaryBtn}
            onPress={rightAction.onPress}
            activeOpacity={0.8}>
            {rightAction.icon && <IconComp name={rightAction.icon} size={14} color="#B07FA8" style={{ marginRight: 6 }} />}
            <Text style={styles.headerCardPrimaryBtnText}>{rightAction.label}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {subtitle ? (
        <Text style={styles.moduleHeroSub}>{subtitle}</Text>
      ) : null}
    </View>
  );
};

// --- Reusable Professional Pagination Component (Matching Admin Exactly) ---
interface PaginationProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
}

const getVisiblePages = (current: number, total: number) => {
  if (total <= 5) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  if (current <= 3) {
    return [1, 2, 3, '...', total];
  }
  if (current >= total - 2) {
    return [1, '...', total - 2, total - 1, total];
  }
  return [1, '...', current, '...', total];
};

const PaginationControls = ({ currentPage, totalPages, totalItems, pageSize, onPageChange }: PaginationProps) => {
  const { isDark } = React.useContext(StudentThemeContext);
  const styles = isDark ? darkStyles : lightStyles;
  if (totalItems === 0 || totalPages <= 1) return null;

  const startItem = (currentPage - 1) * pageSize + 1;
  const endItem = Math.min(currentPage * pageSize, totalItems);
  const visiblePages = getVisiblePages(currentPage, totalPages);

  return (
    <View style={styles.paginationWrapper}>
      <Text style={styles.paginationInfoText}>
        Showing <Text style={styles.paginationBoldText}>{startItem}–{endItem}</Text> of{' '}
        <Text style={styles.paginationBoldText}>{totalItems}</Text>
      </Text>

      <View style={styles.paginationControlsRightRow}>
        <TouchableOpacity
          style={[styles.arrowIconButton, currentPage === 1 && styles.arrowIconButtonDisabled]}
          onPress={() => onPageChange(currentPage - 1)}
          disabled={currentPage === 1}
          activeOpacity={0.7}>
          <IconComp name="chevron-back-outline" size={14} color={currentPage === 1 ? (isDark ? '#475569' : '#CBD5E1') : (isDark ? '#E2E8F0' : '#334155')} />
        </TouchableOpacity>

        {visiblePages.map((p, idx) => {
          if (p === '...') {
            return (
              <Text key={`dots-${idx}`} style={[styles.paginationEllipsisText, isDark && { color: '#CBD5E1' }]}>...</Text>
            );
          }
          const pageNum = p as number;
          const isActive = pageNum === currentPage;
          return (
            <TouchableOpacity
              key={pageNum}
              style={[
                styles.pageSquarePill,
                isDark && { backgroundColor: '#1E293B', borderColor: '#334155' },
                isActive && styles.pageSquarePillActive,
              ]}
              onPress={() => onPageChange(pageNum)}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.pageSquareText,
                  isDark && { color: '#FFFFFF' },
                  isActive && styles.pageSquareTextActive,
                ]}>
                {pageNum}
              </Text>
            </TouchableOpacity>
          );
        })}

        <TouchableOpacity
          style={[styles.arrowIconButton, currentPage === totalPages && styles.arrowIconButtonDisabled]}
          onPress={() => onPageChange(currentPage + 1)}
          disabled={currentPage === totalPages}
          activeOpacity={0.7}>
          <IconComp name="chevron-forward-outline" size={14} color={currentPage === totalPages ? (isDark ? '#475569' : '#CBD5E1') : (isDark ? '#E2E8F0' : '#334155')} />
        </TouchableOpacity>
      </View>
    </View>
  );
};

// =========================================================================
// REUSABLE CALENDAR DATE PICKER MODAL (Requirement: No manual date typing)
// =========================================================================
interface CalendarDatePickerModalProps {
  visible: boolean;
  title?: string;
  currentDateStr?: string; // YYYY-MM-DD
  minDate?: string; // YYYY-MM-DD, earlier days are disabled
  onSelectDate: (dateStr: string) => void;
  onClose: () => void;
}

const CalendarDatePickerModal: React.FC<CalendarDatePickerModalProps> = ({
  visible,
  title = 'Select Date',
  currentDateStr,
  minDate,
  onSelectDate,
  onClose,
}) => {
  const { isDark } = React.useContext(StudentThemeContext);
  const styles = isDark ? darkStyles : lightStyles;
  const [viewYear, setViewYear] = useState<number>(new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(new Date().getMonth());
  const [selectedDay, setSelectedDay] = useState<number>(new Date().getDate());
  const [pickerViewMode, setPickerViewMode] = useState<'day' | 'month' | 'year'>('day');

  useEffect(() => {
    if (currentDateStr) {
      const parts = currentDateStr.split('-');
      if (parts.length === 3) {
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10) - 1;
        const d = parseInt(parts[2], 10);
        if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
          setViewYear(y);
          setViewMonth(m);
          setSelectedDay(d);
          setPickerViewMode('day');
          return;
        }
      }
    }
    const today = new Date();
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
    setSelectedDay(today.getDate());
    setPickerViewMode('day');
  }, [visible, currentDateStr]);

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear(prev => prev - 1);
    } else {
      setViewMonth(prev => prev - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear(prev => prev + 1);
    } else {
      setViewMonth(prev => prev + 1);
    }
  };

  const handleSelectDay = (day: number) => {
    setSelectedDay(day);
    const mStr = String(viewMonth + 1).padStart(2, '0');
    const dStr = String(day).padStart(2, '0');
    const finalDateStr = `${viewYear}-${mStr}-${dStr}`;
    onSelectDate(finalDateStr);
    onClose();
  };

  const handleSelectToday = () => {
    const today = new Date();
    const y = today.getFullYear();
    const m = today.getMonth();
    const d = today.getDate();
    setViewYear(y);
    setViewMonth(m);
    setSelectedDay(d);
    const mStr = String(m + 1).padStart(2, '0');
    const dStr = String(d).padStart(2, '0');
    onSelectDate(`${y}-${mStr}-${dStr}`);
    onClose();
  };

  if (!visible) return null;

  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const firstDayIndex = new Date(viewYear, viewMonth, 1).getDay();

  const cells = [];
  for (let i = 0; i < firstDayIndex; i++) {
    cells.push(<View key={`empty-${i}`} style={{ width: '14.28%', height: 40 }} />);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const cellIso = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const isDisabled = Boolean(minDate && cellIso < minDate);
    const isSelected = !isDisabled && selectedDay === day;
    cells.push(
      <TouchableOpacity
        key={`day-${day}`}
        disabled={isDisabled}
        onPress={() => handleSelectDay(day)}
        style={{
          width: '14.28%',
          height: 40,
          justifyContent: 'center',
          alignItems: 'center',
          opacity: isDisabled ? 0.3 : 1,
        }}>
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            backgroundColor: isSelected ? '#B07FA8' : 'transparent',
            justifyContent: 'center',
            alignItems: 'center',
          }}>
          <Text
            style={{
              fontSize: 13,
              fontWeight: isSelected ? '800' : '600',
              color: isSelected ? '#FFFFFF' : (isDark ? '#F8FAFC' : '#0F172A'),
            }}>
            {day}
          </Text>
        </View>
      </TouchableOpacity>
    );
  }

  // Years range: 1995 to 2030
  const yearsList = [];
  for (let yr = 2030; yr >= 1995; yr--) {
    yearsList.push(yr);
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlayDark}>
        <View style={[styles.modalCardContainer, { maxWidth: 360 }]}>
          {/* Header */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <IconComp name="calendar" size={20} color="#B07FA8" />
              <Text style={{ fontSize: 16, fontWeight: '800', color: isDark ? '#F8FAFC' : '#0F172A' }}>{title}</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <IconComp name="close-outline" size={20} color="#94A3B8" />
            </TouchableOpacity>
          </View>

          {/* Month / Year Navigator Buttons */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: isDark ? '#1E293B' : '#F8FAFC', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, marginBottom: 12 }}>
            <TouchableOpacity onPress={handlePrevMonth} style={{ padding: 6 }}>
              <IconComp name="chevron-back" size={18} color={isDark ? '#F8FAFC' : '#0F172A'} />
            </TouchableOpacity>

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {/* Month Selector Button */}
              <TouchableOpacity
                onPress={() => setPickerViewMode(prev => prev === 'month' ? 'day' : 'month')}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: pickerViewMode === 'month' ? (isDark ? 'rgba(176, 127, 168, 0.25)' : '#faedf7') : 'transparent',
                }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: pickerViewMode === 'month' ? '#B07FA8' : (isDark ? '#F8FAFC' : '#0F172A') }}>
                  {monthNames[viewMonth]} ▾
                </Text>
              </TouchableOpacity>

              {/* Year Selector Button */}
              <TouchableOpacity
                onPress={() => setPickerViewMode(prev => prev === 'year' ? 'day' : 'year')}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: pickerViewMode === 'year' ? (isDark ? 'rgba(176, 127, 168, 0.25)' : '#faedf7') : 'transparent',
                }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: pickerViewMode === 'year' ? '#B07FA8' : (isDark ? '#F8FAFC' : '#0F172A') }}>
                  {viewYear} ▾
                </Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity onPress={handleNextMonth} style={{ padding: 6 }}>
              <IconComp name="chevron-forward" size={18} color={isDark ? '#F8FAFC' : '#0F172A'} />
            </TouchableOpacity>
          </View>

          {/* Body: Month Picker Mode */}
          {pickerViewMode === 'month' && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 8, justifyContent: 'center' }}>
              {monthNames.map((mName, idx) => (
                <TouchableOpacity
                  key={mName}
                  style={{
                    width: '30%',
                    paddingVertical: 10,
                    borderRadius: 8,
                    backgroundColor: viewMonth === idx ? '#B07FA8' : (isDark ? '#1E293B' : '#F1F5F9'),
                    alignItems: 'center',
                  }}
                  onPress={() => {
                    setViewMonth(idx);
                    setPickerViewMode('day');
                  }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: viewMonth === idx ? '#FFFFFF' : (isDark ? '#F8FAFC' : '#0F172A') }}>
                    {mName.slice(0, 3)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          {/* Body: Year Picker Mode */}
          {pickerViewMode === 'year' && (
            <ScrollView style={{ maxHeight: 220 }} showsVerticalScrollIndicator={true}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 8, justifyContent: 'center' }}>
                {yearsList.map(yr => (
                  <TouchableOpacity
                    key={yr}
                    style={{
                      width: '30%',
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor: viewYear === yr ? '#B07FA8' : (isDark ? '#1E293B' : '#F1F5F9'),
                      alignItems: 'center',
                    }}
                    onPress={() => {
                      setViewYear(yr);
                      setPickerViewMode('day');
                    }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: viewYear === yr ? '#FFFFFF' : (isDark ? '#F8FAFC' : '#0F172A') }}>
                      {yr}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>
          )}

          {/* Body: Standard Day Calendar Mode */}
          {pickerViewMode === 'day' && (
            <>
              {/* Weekday Row */}
              <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginBottom: 6 }}>
                {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d, i) => (
                  <Text
                    key={i}
                    style={{
                      width: '14.28%',
                      textAlign: 'center',
                      fontSize: 11,
                      fontWeight: '700',
                      color: i === 0 ? '#EF4444' : (isDark ? '#94A3B8' : '#64748B'),
                    }}>
                    {d}
                  </Text>
                ))}
              </View>

              {/* Days Grid */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{cells}</View>
            </>
          )}

          {/* Footer Actions */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingTop: 10, borderTopWidth: 1, borderTopColor: isDark ? '#334155' : '#F1F5F9' }}>
            <TouchableOpacity onPress={handleSelectToday} style={{ paddingVertical: 6, paddingHorizontal: 14, backgroundColor: isDark ? 'rgba(176, 127, 168, 0.2)' : '#faedf7', borderRadius: 8 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#B07FA8' }}>Today</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onClose} style={{ paddingVertical: 6, paddingHorizontal: 14 }}>
              <Text style={{ fontSize: 12, fontWeight: '600', color: isDark ? '#94A3B8' : '#64748B' }}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

// =========================================================================
// TYPES FOR STUDENT PORTAL
// =========================================================================
type BottomTab = 'Dashboard' | 'Attendance' | 'Homework' | 'Messages' | 'All';

type AllModuleType =
  | 'My Children'
  | 'Performance'
  | 'PTM Meetings'
  | 'Library'
  | 'Noticeboard'
  | 'Calendar'
  | 'Canteen'
  | 'Report Card'
  | 'Fees & Payments'
  | 'Leave Requests'
  | 'Timetable'
  | 'Resources'
  | 'Transport'
  | 'Settings';

interface StudentPortalProps {
  currentUser?: any;
  userEmail?: string;
  userId?: string;
  onLogout: () => void;
  schoolId?: string;
  schoolName?: string;
  schoolBrandLogo?: string | null;
  showToast?: (msg: string) => void;
}


// ---- Timetable Period Template helpers (period times + breaks, same as website "Period Template") ----
const normalizePeriodTemplate = (raw: any): any[] => {
  if (!Array.isArray(raw)) return [];
  const out = raw
    .map((x: any, i: number) => {
      if (!x || typeof x !== 'object') return null;
      const start = x.startTime ?? x.start ?? x.from ?? x.fromTime ?? '';
      const end = x.endTime ?? x.end ?? x.to ?? x.toTime ?? '';
      const name = x.name ?? x.label ?? x.title ?? x.period ?? x.periodName ?? '';
      const slotType = String(x.slotType ?? x.type ?? x.kind ?? '').toUpperCase();
      const isBreak = Boolean(
        x.isBreak ||
        x.break ||
        slotType === 'BREAK' ||
        slotType === 'LUNCH' ||
        /break|lunch|recess/i.test(String(name))
      );
      if (!start && !end) return null;
      return {
        id: x.id ? String(x.id) : `slot_${i}`,
        slotType: slotType || (isBreak ? 'BREAK' : 'PERIOD'),
        name: String(name || (isBreak ? 'Break' : `Period ${i + 1}`)),
        start: String(start),
        end: String(end),
        isBreak,
      };
    })
    .filter(Boolean);
  return out as any[];
};
const findPeriodTemplate = (obj: any, depth = 0): any[] => {
  if (!obj || typeof obj !== 'object' || depth > 3) return [];
  for (const k of Object.keys(obj)) {
    if (k === 'schedule') continue;
    if (/template|periods|periodConfig|periodSlots|timeSlots|slots/i.test(k)) {
      const v = obj[k];
      const n = normalizePeriodTemplate(Array.isArray(v) ? v : v?.periods || v?.slots);
      if (n.length) return n;
    }
  }
  for (const k of Object.keys(obj)) {
    if (k === 'schedule') continue;
    const n = findPeriodTemplate(obj[k], depth + 1);
    if (n.length) return n;
  }
  return [];
};

// Reads one student's result for an assessment: handles Absent / Exempt / marks (so Absent never shows as 0%)
const getStudentGradeInfo = (item: any, studentId: any) => {
  const out: { absent: boolean; exempt: boolean; score: any } = { absent: false, exempt: false, score: undefined };
  if (!item || !studentId) return out;
  if (item.absent?.[studentId] || item.absentMap?.[studentId]) out.absent = true;
  if (item.exempt?.[studentId] || item.exemptMap?.[studentId]) out.exempt = true;
  let raw: any = item.grades?.[studentId] ?? item.marks?.[studentId];
  if (raw === undefined && item.grades === undefined && item.marks === undefined) raw = item.grade;
  if (raw !== null && typeof raw === 'object') {
    if (raw.isAbsent) out.absent = true;
    if (raw.isExempt) out.exempt = true;
    raw = raw.marksObtained ?? raw.marks ?? raw.score;
  }
  if (typeof raw === 'string' && /^\s*(ab|abs|absent)\s*$/i.test(raw)) out.absent = true;
  if (!out.absent && !out.exempt && raw !== undefined && raw !== null && raw !== '') out.score = raw;
  return out;
};

// =========================================================================
// MAIN STUDENT / PARENT PORTAL COMPONENT
// =========================================================================
export const StudentPortal: React.FC<StudentPortalProps> = ({
  currentUser,
  userEmail = '',
  userId = '',
  onLogout,
  schoolId: propSchoolId,
  schoolName: propSchoolName,
  schoolBrandLogo,
  showToast: propShowToast,
}) => {
  const schoolId = propSchoolId || 'school1';
  const currentUserId = userId || '';

  // Theme & Settings State (Dark / Light Mode matching Teacher & Admin Portals)
  const [isDarkMode, setIsDarkMode] = useState<boolean>(false);
  const styles = isDarkMode ? darkStyles : lightStyles;
  const [settingsActiveTab, setSettingsActiveTab] = useState<'Appearance' | 'Notifications'>('Appearance');
  const [showNotificationCenterModal, setShowNotificationCenterModal] = useState<boolean>(false);
  const [readNoticeIds, setReadNoticeIds] = useState<string[]>([]);
  const [notifReadAllAt, setNotifReadAllAt] = useState<number>(0);
  const [backendNotifs, setBackendNotifs] = useState<any[]>([]);
  const [moduleSeenAt, setModuleSeenAt] = useState<Record<string, number>>({});
  const [notifPreferences, setNotifPreferences] = useState({
    push: true,
    email: true,
    sms: false,
    inApp: true,
  });

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem('@zuna_theme_mode'),
      AsyncStorage.getItem('@theme_mode'),
      AsyncStorage.getItem('@zuna_student_notif_preferences'),
    ])
      .then(([zunaVal, legacyVal, notifPrefStr]) => {
        const val = zunaVal || legacyVal;
        if (val === 'dark') setIsDarkMode(true);
        else if (val === 'light') setIsDarkMode(false);
        else setIsDarkMode(Appearance.getColorScheme() === 'dark');
        if (notifPrefStr) {
          try {
            const parsed = JSON.parse(notifPrefStr);
            if (parsed && typeof parsed === 'object') {
              setNotifPreferences(prev => ({ ...prev, ...parsed }));
            }
          } catch { }
        }
      })
      .catch(() => { });
  }, []);

  const updateStudentNotifPref = (key: keyof typeof notifPreferences, val: boolean) => {
    setNotifPreferences(p => {
      const next = { ...p, [key]: val };
      AsyncStorage.setItem('@zuna_student_notif_preferences', JSON.stringify(next)).catch(() => { });
      return next;
    });
  };

  const toggleDarkMode = async (enableDark?: boolean) => {
    const nextVal = typeof enableDark === 'boolean' ? enableDark : !isDarkMode;
    setIsDarkMode(nextVal);
    try {
      const modeStr = nextVal ? 'dark' : 'light';
      await Promise.all([
        AsyncStorage.setItem('@zuna_theme_mode', modeStr),
        AsyncStorage.setItem('@theme_mode', modeStr),
      ]);
    } catch (e) { }
  };

  const toggleThemeMode = () => toggleDarkMode();

  const notifUserKey = String(currentUserId || currentUser?.email || userEmail || 'default').trim();
  const readStorageKey = `@zuna_student_read_notices_${notifUserKey}`;
  const readAtStorageKey = `@zuna_student_notif_read_at_${notifUserKey}`;

  useEffect(() => {
    let alive = true;
    Promise.all([
      AsyncStorage.getItem(readStorageKey),
      AsyncStorage.getItem(readAtStorageKey),
    ])
      .then(([idsVal, atVal]) => {
        if (!alive) return;
        if (idsVal) {
          try {
            const parsed = JSON.parse(idsVal);
            if (Array.isArray(parsed)) {
              setReadNoticeIds(prev => Array.from(new Set([...prev, ...parsed])));
            }
          } catch { }
        }
        if (atVal) {
          const parsedAt = Number(atVal);
          if (Number.isFinite(parsedAt) && parsedAt > 0) {
            setNotifReadAllAt(prev => Math.max(prev, parsedAt));
          }
        }
      })
      .catch(() => { });
    return () => { alive = false; };
  }, [readStorageKey, readAtStorageKey]);

  const fetchBackendNotifications = useCallback(async () => {
    try {
      const res: any = await apiFetch('/api/v1/notifications?unread=true&limit=40');
      const rows = toArr(res);
      setBackendNotifs(rows);
    } catch { }
  }, []);

  const markNoticeAsRead = (id: string, isDbNotif = false) => {
    if (id) {
      setReadNoticeIds(prev => {
        if (prev.includes(id)) return prev;
        const next = [...prev, id];
        AsyncStorage.setItem(readStorageKey, JSON.stringify(next)).catch(() => { });
        return next;
      });
    }
    if (isDbNotif && id) {
      setBackendNotifs(prev => prev.filter((n: any) => String(n.id) !== String(id)));
      apiFetch(`/api/v1/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' }).catch(() => { });
    } else if (id) {
      apiFetch(`/api/v1/notices/${encodeURIComponent(id)}/view`, { method: 'POST' }).catch(() => { });
    }
  };

  // Two-Step Authentication & Verification State
  const [userProfile, setUserProfile] = useState<any>(null);
  const [schoolMeta, setSchoolMeta] = useState<{
    name?: string;
    address?: string;
    phone?: string;
    email?: string;
    logoUrl?: string;
  }>({});
  const resolvedSchoolName =
    String(
      schoolMeta.name ||
      userProfile?.school?.name ||
      (propSchoolName && !/^(school portal|academic portal)$/i.test(propSchoolName.trim()) ? propSchoolName : '') ||
      propSchoolName ||
      'School'
    ).trim();
  const [customStudentAvatarUri, setCustomStudentAvatarUri] = useState<string | null>(null);

  const parentDisplayName =
    currentUser?.name ||
    userProfile?.name ||
    (userEmail ? userEmail.split('@')[0] : 'Parent');
  const [isDobVerified, setIsDobVerified] = useState<boolean>(false);
  const [isParentAccount, setIsParentAccount] = useState<boolean>(true);
  const [step2Dob, setStep2Dob] = useState<string>('');
  // Auto-refresh: reload server data when the app comes back to the foreground and every minute
  const [refreshTick, setRefreshTick] = useState<number>(0);
  const lastRefreshAtRef = useRef<number>(Date.now());
  useEffect(() => {
    const bump = () => {
      if (Date.now() - lastRefreshAtRef.current < 15000) return;
      lastRefreshAtRef.current = Date.now();
      setRefreshTick(n => n + 1);
    };
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') bump();
    });
    const timer = setInterval(bump, 60000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, []);

  // Pull-to-refresh (green spinner): bumps refreshTick so every data effect reloads
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const onPullRefresh = () => {
    setRefreshing(true);
    lastRefreshAtRef.current = Date.now();
    setRefreshTick(n => n + 1);
    setTimeout(() => setRefreshing(false), 1200);
  };
  const pullRefresh = (
    <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} colors={['#B07FA8']} tintColor="#B07FA8" progressBackgroundColor={isDarkMode ? '#1E293B' : '#FFFFFF'} />
  );
  const [step2Error, setStep2Error] = useState<string>('');
  const [isVerifyingStep2, setIsVerifyingStep2] = useState<boolean>(false);
  const [showStep2DatePicker, setShowStep2DatePicker] = useState<boolean>(false);

  // Dynamic Academic Year (e.g. 2026-27)
  const dynamicAcademicYear = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    return m >= 5 ? `${y}-${(y + 1).toString().slice(-2)}` : `${y - 1}-${y.toString().slice(-2)}`;
  }, []);

  // Navigation State
  const [activeBottomTab, setActiveBottomTab] = useState<BottomTab>('Dashboard');
  const [activeAllModule, setActiveAllModule] = useState<AllModuleType | null>(null);
  const [dynamicTimetables, setDynamicTimetables] = useState<Record<string, any>>({});
  const [timetableLoading, setTimetableLoading] = useState<boolean>(false);
  // Period Template (period names + start/end times + breaks) configured by admin on the website
  const [timetableTemplates, setTimetableTemplates] = useState<Record<string, any[]>>({});
  const transportReqSeqRef = useRef<number>(0);
  const transportHasItemsRef = useRef<boolean>(false);

  // All Modules Tab State (Matching Admin Standard)
  const [moduleSearchQuery, setModuleSearchQuery] = useState<string>('');
  const [modulePage, setModulePage] = useState<number>(1);
  const MODULE_PAGE_SIZE = 10;

  // Student & Child Profile State (Pure Real-Time Firestore Data)
  const [children, setChildren] = useState<any[]>([]);
  const [selectedChildIndex, setSelectedChildIndex] = useState<number>(0);
  const [classDetails, setClassDetails] = useState<any>(null);
  const [loadingInitial, setLoadingInitial] = useState<boolean>(true);

  // Attendance State
  const [attendanceRecords, setAttendanceRecords] = useState<any[]>([]);
  const [attendanceCumulativeStat, setAttendanceCumulativeStat] = useState<any>(null);
  const [attTimeFilter, setAttTimeFilter] = useState<'All Time' | 'This Week' | 'This Month' | 'This Term'>('All Time');
  const [showAttDropdown, setShowAttDropdown] = useState<boolean>(false);
  const [attendanceDateFilter, setAttendanceDateFilter] = useState<string>('');
  const [showAttDatePicker, setShowAttDatePicker] = useState<boolean>(false);

  // Homework State
  const [homeworkList, setHomeworkList] = useState<any[]>([]);
  const [homeworkFilter, setHomeworkFilter] = useState<'all' | 'pending' | 'completed'>('all');
  const [homeworkSearch, setHomeworkSearch] = useState<string>('');
  const [homeworkLoading, setHomeworkLoading] = useState<boolean>(false);
  const [homeworkRefreshing, setHomeworkRefreshing] = useState<boolean>(false);
  const homeworkReqSeqRef = useRef<number>(0);
  const [updatingHwId, setUpdatingHwId] = useState<string | null>(null);
  const [openHwDropdownId, setOpenHwDropdownId] = useState<string | null>(null);

  // Messages / Chat State (Web Parity with src/pages/Parent/Chat.jsx)
  const [conversations, setConversations] = useState<any[]>([]);
  const [activeConversation, setActiveConversation] = useState<any | null>(null);
  const [loadingConversations, setLoadingConversations] = useState<boolean>(false);
  const [channels, setChannels] = useState<any[]>([]);
  const [activeChannel, setActiveChannel] = useState<any | null>(null);
  const [loadingChannels, setLoadingChannels] = useState<boolean>(false);
  const [channelPosts, setChannelPosts] = useState<any[]>([]);
  const [chatSearchText, setChatSearchText] = useState<string>('');
  const [loadingMessages, setLoadingMessages] = useState<boolean>(false);
  const [messagesRefreshing, setMessagesRefreshing] = useState<boolean>(false);

  // Chat facilities from TeacherPortal (Voice note, file attachment, reply, delete, copy, media modal)
  const [isVoiceRecording, setIsVoiceRecording] = useState<boolean>(false);
  const [recordingSeconds, setRecordingSeconds] = useState<number>(0);
  const [recordingIntervalId, setRecordingIntervalId] = useState<any>(null);
  const [pendingMedia, setPendingMedia] = useState<any | null>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [audioDurationsMap, setAudioDurationsMap] = useState<Record<string, string>>({});
  const [activeActionMsgId, setActiveActionMsgId] = useState<string | number | null>(null);
  const [replyingToMessage, setReplyingToMessage] = useState<{
    id: string | number;
    sender: string;
    text: string;
    mediaType?: string;
  } | null>(null);
  const [previewMediaModal, setPreviewMediaModal] = useState<{ url: string; type: string; title?: string } | null>(null);
  const [editingMessage, setEditingMessage] = useState<{ id: string | number; text: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState<boolean>(false);
  const [deleteModal, setDeleteModal] = useState<{ isOpen: boolean; msg: any | null; isMe: boolean }>({
    isOpen: false,
    msg: null,
    isMe: false,
  });
  const [deletingMessage, setDeletingMessage] = useState<boolean>(false);

  const isActualParentSender = (msg: any): boolean => {
    const isMe = msg?.sender === 'Parent' || msg?.senderRole === 'parent' || msg?.sender === 'parent';
    return msg?.senderId ? msg.senderId === currentUserId : isMe;
  };
  const canEditParentMessage = (msg: any): boolean => {
    if (!msg) return false;
    if (msg.deleted || msg.isDeletedForEveryone) return false;
    if (!isActualParentSender(msg)) return false;
    if (msg.mediaUrl || msg.mediaType) return false;
    if (!String(msg.text || '').trim()) return false;
    if (!msg.id || String(msg.id).startsWith('msg_')) return false;
    return isWithinEditWindow(msg.createdAt);
  };

  const [chats, setChats] = useState<any[]>([]);
  const [activeChat, setActiveChat] = useState<any | null>(null);
  const [chatMessages, setChatMessages] = useState<any[]>([]);
  const [chatMessageText, setChatMessageText] = useState<string>('');
  const [sendingMsg, setSendingMsg] = useState<boolean>(false);
  const [chatSubTab, setChatSubTab] = useState<'dms' | 'channels'>('dms');
  const { isKeyboardVisible, overlap: androidKbOverlap, onOuterLayout: onRootKeyboardLayout } = useAndroidKeyboardOverlap(true);
  const messagesScrollRef = useRef<any>(null);
  const [teachersList, setTeachersList] = useState<any[]>([]);
  const [selectedTeacher, setSelectedTeacher] = useState<{ id: string; name: string; role: string; avatar: string; color: string } | null>(null);

  // Auto-scroll active Messages thread when keyboard opens
  useEffect(() => {
    if (isKeyboardVisible) {
      const t = setTimeout(() => {
        messagesScrollRef.current?.scrollToEnd({ animated: true });
      }, 140);
      return () => clearTimeout(t);
    }
  }, [isKeyboardVisible]);

  // Listen for native MediaPlayer playback completion / error events
  useEffect(() => {
    const endSub = DeviceEventEmitter.addListener('ZunaAudioEnded', (ev: any) => {
      setPlayingAudioId(curr => (!ev?.msgId || curr === ev.msgId ? null : curr));
    });
    const errSub = DeviceEventEmitter.addListener('ZunaAudioError', (ev: any) => {
      setPlayingAudioId(curr => (!ev?.msgId || curr === ev.msgId ? null : curr));
    });
    return () => {
      endSub.remove();
      errSub.remove();
      ZunaFilePicker?.stopAudio?.().catch(() => { });
      ZunaFilePicker?.cancelAudioRecording?.().catch(() => { });
    };
  }, []);

  // Leaves State (Screenshots 1, 2 & 3)
  const [leavesList, setLeavesList] = useState<any[]>([]);
  const [showApplyLeaveModal, setShowApplyLeaveModal] = useState<boolean>(false);
  const [editingLeave, setEditingLeave] = useState<any | null>(null);
  // Leave cannot start in the past; an edit may keep its original start date
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const originalLeaveStart = String(editingLeave?.startDate || '').slice(0, 10);
  const leaveMinDate = originalLeaveStart && originalLeaveStart < todayIso ? originalLeaveStart : todayIso;
  const [showLeaveTypeDropdown, setShowLeaveTypeDropdown] = useState<boolean>(false);
  const [leaveSelectedFile, setLeaveSelectedFile] = useState<{ name: string; size: string; url?: string; uri?: string } | null>(null);
  const [leaveForm, setLeaveForm] = useState({
    leaveType: 'Sick Leave',
    customType: '',
    startDate: '',
    endDate: '',
    reason: '',
  });
  const [datePickerTarget, setDatePickerTarget] = useState<'leaveStart' | 'leaveEnd' | 'ptm' | 'canteen' | null>(null);
  const [isSubmittingLeave, setIsSubmittingLeave] = useState<boolean>(false);

  // PTM Meetings State
  const [ptmList, setPtmList] = useState<any[]>([]);
  const [showBookPtmModal, setShowBookPtmModal] = useState<boolean>(false);
  const [ptmForm, setPtmForm] = useState({
    teacherName: 'Class Teacher',
    date: '',
    time: '10:00 AM',
    notes: '',
  });
  const [isSubmittingPtm, setIsSubmittingPtm] = useState<boolean>(false);
  const [rescheduleModal, setRescheduleModal] = useState<{ isOpen: boolean; meetingId: string | null }>({
    isOpen: false,
    meetingId: null,
  });
  const [rescheduleReason, setRescheduleReason] = useState<string>('');
  const [isSubmittingReschedule, setIsSubmittingReschedule] = useState<boolean>(false);

  // Library State (Web Source of Truth: src/pages/Parent/ParentLibrary.jsx)
  const [libraryIssues, setLibraryIssues] = useState<any[]>([]);
  const [libraryLoading, setLibraryLoading] = useState<boolean>(true);
  const [libraryRefreshing, setLibraryRefreshing] = useState<boolean>(false);
  const [librarySearch, setLibrarySearch] = useState<string>('');
  const [libraryFilter, setLibraryFilter] = useState<'ALL' | 'ISSUED' | 'RETURNED' | 'OVERDUE'>('ALL');

  // Transport State (Web Source of Truth: src/pages/Parent/ParentTransport.jsx & Screenshot)
  const [transportItems, setTransportItems] = useState<any[]>([]);
  const [transportLoading, setTransportLoading] = useState<boolean>(true);
  const [transportRefreshing, setTransportRefreshing] = useState<boolean>(false);
  const [transportError, setTransportError] = useState<string | null>(null);

  // Noticeboard State
  const [noticesList, setNoticesList] = useState<any[]>([]);
  const [noticeSearch, setNoticeSearch] = useState<string>('');
  const [noticeTab, setNoticeTab] = useState<'global' | 'class'>('global');
  const [studentNoticeImageErrors, setStudentNoticeImageErrors] = useState<Record<string, boolean>>({});

  const myViewerIds = useMemo(
    () =>
      [currentUserId, (currentUser as any)?.id, (currentUser as any)?.userId, (currentUser as any)?.uid, userProfile?.id, userProfile?.userId]
        .filter(Boolean)
        .map(v => String(v)),
    [currentUserId, currentUser, userProfile]
  );

  const isAlertAlreadyRead = useCallback(
    (item: any) => {
      const id = String(item?.id || item?._id || '');
      if (!id) return true;
      if (readNoticeIds.includes(id)) return true;
      if (item?._source !== 'notification' && Array.isArray(item?.viewedBy)) {
        const viewed = item.viewedBy.some((v: any) => {
          const vid = String(v?.uid || v?.userId || v?.id || v || '');
          return vid && myViewerIds.includes(vid);
        });
        if (viewed) return true;
      }
      const rawTs = item?.updatedAt || item?.createdAt || item?.timestamp || item?.date;
      const ts = rawTs ? new Date(rawTs).getTime() : 0;
      if (notifReadAllAt > 0 && (!ts || ts <= notifReadAllAt)) {
        return true;
      }
      return false;
    },
    [readNoticeIds, myViewerIds, notifReadAllAt]
  );

  const unreadNoticesOnlyCount = useMemo(
    () =>
      noticesList.filter((n: any) => {
        if (!n?.id && !n?._id) return false;
        const aud = String(n.audience || 'all').toLowerCase();
        if (aud === 'teachers') return false;
        return !isAlertAlreadyRead(n);
      }).length,
    [noticesList, isAlertAlreadyRead]
  );

  // Invoices & Fees State
  const [invoicesList, setInvoicesList] = useState<any[]>([]);
  const [selectedInvoiceToPay, setSelectedInvoiceToPay] = useState<any | null>(null);
  const [isPayingInvoice, setIsPayingInvoice] = useState<boolean>(false);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);
  const [downloadingLedger, setDownloadingLedger] = useState<boolean>(false);
  const [feeStatusFilter, setFeeStatusFilter] = useState<'All' | 'Pending' | 'Overdue' | 'Paid'>('All');
  const [feeCategoryFilter, setFeeCategoryFilter] = useState<string>('All categories');
  const [showFeeCategoryDropdown, setShowFeeCategoryDropdown] = useState<boolean>(false);

  // Canteen State
  const [canteenRequests, setCanteenRequests] = useState<any[]>([]);
  const [canteenLoading, setCanteenLoading] = useState<boolean>(false);
  const [canteenRefreshing, setCanteenRefreshing] = useState<boolean>(false);
  const [canteenError, setCanteenError] = useState<string | null>(null);
  const canteenReqSeqRef = useRef<number>(0);
  const [canteenDate, setCanteenDate] = useState<string>(localDateStr());
  const [isRequestingMeal, setIsRequestingMeal] = useState<boolean>(false);

  // Assessments / Performance State
  const [assessmentsList, setAssessmentsList] = useState<any[]>([]);

  // Interactive Calendar Module State
  const [calendarMonthOffset, setCalendarMonthOffset] = useState<number>(0);
  const [showAllCalendarEventsModal, setShowAllCalendarEventsModal] = useState<boolean>(false);
  const [allEventsFilterType, setAllEventsFilterType] = useState<'all' | 'event' | 'holiday' | 'exam'>('all');
  const [calendarSelectedDateStr, setCalendarSelectedDateStr] = useState<string>(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });
  const [calendarEvents, setCalendarEvents] = useState<any[]>([]);

  // Normalized Calendar Events with Start / End ISO dates & Virtual Sundays (Matches Web AcademicCalendar.jsx)
  const normalizedCalendarEvents = useMemo(() => {
    const list: any[] = [];

    (calendarEvents || []).forEach((ev: any) => {
      const rawStart = ev.date || ev.startDate || ev.start || '';
      const rawEnd = ev.endDate || ev.end || rawStart;
      const startIso = typeof rawStart === 'string' ? rawStart.split('T')[0] : '';
      const endIso = typeof rawEnd === 'string' ? rawEnd.split('T')[0] : startIso;
      if (!startIso) return;

      const isHol = ev.type === 'holiday' || ev.isHoliday || String(ev.title || '').toLowerCase().includes('holiday');
      const isEx = ev.type === 'exam' || String(ev.title || '').toLowerCase().includes('exam');
      const evType = isHol ? 'holiday' : isEx ? 'exam' : (ev.type || 'event');

      list.push({
        id: ev.id || `${startIso}-${ev.title}`,
        title: ev.title || 'Event',
        startDate: startIso,
        endDate: endIso,
        type: evType,
        description: ev.description || '',
        isVirtual: false,
      });
    });

    // Inject Virtual Sundays for +/- 2 years (Matching web AcademicCalendar.jsx)
    const currentYear = new Date().getFullYear();
    for (let y = currentYear - 1; y <= currentYear + 2; y++) {
      for (let m = 0; m < 12; m++) {
        const daysInMonth = new Date(y, m + 1, 0).getDate();
        for (let d = 1; d <= daysInMonth; d++) {
          const date = new Date(y, m, d);
          if (date.getDay() === 0) {
            const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const exists = list.some(e => e.startDate === dateStr && e.title?.toLowerCase().includes('sunday'));
            if (!exists) {
              list.push({
                id: `virtual-sunday-${dateStr}`,
                title: 'Sunday (Holiday)',
                startDate: dateStr,
                endDate: dateStr,
                type: 'holiday',
                isVirtual: true,
                description: 'Weekly Holiday',
              });
            }
          }
        }
      }
    }

    return list;
  }, [calendarEvents]);

  const formatCalendarDisplayDate = useCallback((dateStr: string) => {
    if (!dateStr) return '';
    try {
      const [y, m, d] = dateStr.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);
      const monthNames = [
        'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December',
      ];
      return `${monthNames[dateObj.getMonth()]} ${d}, ${y}`;
    } catch {
      return dateStr;
    }
  }, []);

  const selectedDayEvents = useMemo(() => {
    if (!calendarSelectedDateStr) return [];
    return normalizedCalendarEvents.filter(ev => {
      return calendarSelectedDateStr >= ev.startDate && calendarSelectedDateStr <= ev.endDate;
    });
  }, [calendarSelectedDateStr, normalizedCalendarEvents]);

  const allScheduledEvents = useMemo(() => {
    return normalizedCalendarEvents
      .filter(ev => !ev.isVirtual)
      .slice()
      .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
  }, [normalizedCalendarEvents]);

  // Resources State (Sync with /api/v1/academic-resources/student/:studentId)
  const [studentResources, setStudentResources] = useState<any[]>([]);
  const [studentResourcesLoading, setStudentResourcesLoading] = useState<boolean>(false);
  const [studentResourcesRefreshing, setStudentResourcesRefreshing] = useState<boolean>(false);
  const resourcesReqSeqRef = useRef<number>(0);
  const [studentResourcesError, setStudentResourcesError] = useState<string | null>(null);
  const [studentResourceSearch, setStudentResourceSearch] = useState<string>('');
  const [studentResourceType, setStudentResourceType] = useState<string>('All');
  const [studentResourceSubject, setStudentResourceSubject] = useState<string>('All');

  // Active student reference
  const activeStudent = useMemo(() => {
    if (!children || children.length === 0) return null;
    return children[selectedChildIndex] || children[0];
  }, [children, selectedChildIndex]);

  // Class In-charge teachers: use authoritative API array from /parents/me/children,
  // or fall back to section/class teachers from classDetails (for student login) without leaking sibling sections.
  const resolvedClassTeachers = useMemo(() => {
    if (Array.isArray(activeStudent?.classTeachers)) {
      return activeStudent.classTeachers.filter((t: any) => t && t.name);
    }
    if (!classDetails) return [];
    const sections: any[] = Array.isArray(classDetails.sections) ? classDetails.sections : [];
    const secId = activeStudent?.sectionId || activeStudent?.section?.id;
    const secMatch = secId ? sections.find((s: any) => String(s?.id) === String(secId)) : null;
    const extractSectionTeachers = (sec: any): any[] => {
      if (!sec) return [];
      const list = Array.isArray(sec.classTeachers)
        ? sec.classTeachers.map((ct: any) => ct?.staff || ct).filter((t: any) => t && t.name)
        : [];
      if (list.length > 0) return list;
      return sec.classTeacher?.name ? [sec.classTeacher] : [];
    };
    if (secMatch) {
      const own = extractSectionTeachers(secMatch);
      if (own.length > 0) return own;
    }
    const siblingHasTeacher = sections.some((s: any) => extractSectionTeachers(s).length > 0);
    if (siblingHasTeacher) return [];
    return classDetails.classTeacher?.name ? [classDetails.classTeacher] : [];
  }, [activeStudent, classDetails]);

  // Persistent Student / Parent Avatar Loader
  useEffect(() => {
    let alive = true;
    loadSavedAvatar('Student', currentUserId, activeStudent?.id).then(saved => {
      if (alive) setCustomStudentAvatarUri(saved || null);
    }).catch(() => { });
    return () => { alive = false; };
  }, [currentUserId, activeStudent?.id]);

  const studentPortalAvatarUri = useMemo(() => {
    const resolveAvatarCandidate = (raw: any): string | null => {
      if (typeof raw !== 'string') return null;
      const s = raw.trim();
      if (!s) return null;
      const abs = s.startsWith('/') ? `${BASE_URL}${s}` : s;
      return normalizeAvatarUri(abs);
    };
    return (
      normalizeAvatarUri(customStudentAvatarUri) ||
      resolveAvatarCandidate(activeStudent?.avatar) ||
      resolveAvatarCandidate(activeStudent?.photoUrl) ||
      resolveAvatarCandidate(userProfile?.avatar) ||
      resolveAvatarCandidate(userProfile?.photoUrl) ||
      null
    );
  }, [customStudentAvatarUri, activeStudent, userProfile]);

  const handlePickStudentAvatar = async (targetChildId?: string) => {
    try {
      const subId = targetChildId || activeStudent?.id || undefined;
      const uri = await pickAndPersistAvatar('Student', currentUserId, subId);
      if (uri) {
        setCustomStudentAvatarUri(uri);
        showToast('Profile photo saved!');
        return;
      }
      Alert.alert('Upload Photo', 'Please choose a valid photo from your gallery or storage.');
    } catch (err: any) {
      if (err?.code === 'CANCELLED') return;
      console.warn('handlePickStudentAvatar error:', err);
    }
  };

  const handleRemoveStudentAvatar = async (targetChildId?: string) => {
    const subId = targetChildId || activeStudent?.id || undefined;
    setCustomStudentAvatarUri(null);
    await removeAvatarLocally('Student', currentUserId, subId);
    showToast('Profile photo removed');
  };

  // All Modules List & Transport Eligibility (Pure In-Memory Evaluation)
  const isTransportEligible = useMemo(() => {
    if (!activeStudent) return false;
    return Boolean(
      activeStudent.transportRouteId ||
      activeStudent.busRoute ||
      activeStudent.transportOpted === true ||
      activeStudent.transport === 'Yes' ||
      activeStudent.transport === 'Bus' ||
      activeStudent.isTransportUser === true ||
      activeStudent.assignedRouteId ||
      activeStudent.busNumber
    );
  }, [activeStudent]);

  const allModulesList: { name: AllModuleType; icon: string; color: string; desc: string }[] = useMemo(() => {
    const list: { name: AllModuleType; icon: string; color: string; desc: string }[] = [
      { name: 'My Children', icon: 'people-outline', color: '#B07FA8', desc: 'Child profile, ID & switch child' },
      { name: 'Performance', icon: 'trending-up-outline', color: '#B07FA8', desc: 'Marks breakdown & class rank' },
      { name: 'PTM Meetings', icon: 'calendar-number-outline', color: '#EC4899', desc: 'Parent-Teacher conference schedule' },
      { name: 'Noticeboard', icon: 'notifications-outline', color: '#F59E0B', desc: 'Official school broadcasts' },
      { name: 'Calendar', icon: 'today-outline', color: '#10B981', desc: 'Interactive academic calendar' },
      { name: 'Timetable', icon: 'time-outline', color: '#B07FA8', desc: 'Daily period-wise class schedule' },
      { name: 'Library', icon: 'book-outline', color: '#B07FA8', desc: 'Issued books, due dates & library records' },
      { name: 'Transport', icon: 'bus-outline', color: '#B07FA8', desc: 'School bus details, stops & fees' },
      { name: 'Canteen', icon: 'fast-food-outline', color: '#F97316', desc: 'Meal requests & canteen orders' },
      { name: 'Resources', icon: 'folder-open-outline', color: '#B07FA8', desc: 'Study materials, worksheets & syllabus' },
      { name: 'Report Card', icon: 'document-text-outline', color: '#B07FA8', desc: 'Official term report cards' },
      { name: 'Fees & Payments', icon: 'card-outline', color: '#B07FA8', desc: 'Invoices, receipts & pay online' },
      { name: 'Leave Requests', icon: 'time-outline', color: '#EF4444', desc: 'Apply student leave & track status' },
      { name: 'Settings', icon: 'settings-outline', color: '#B07FA8', desc: 'Theme, dark & light mode, notification preferences & alerts' },
    ];
    return list;
  }, []);

  const filteredModules = useMemo(() => {
    const q = (moduleSearchQuery || '').toLowerCase().trim();
    if (!q) return allModulesList;
    const prefixStarts = allModulesList.filter(m => m.name.toLowerCase().startsWith(q));
    const wordStarts = allModulesList.filter(
      m =>
        !m.name.toLowerCase().startsWith(q) &&
        m.name
          .toLowerCase()
          .split(/[\s&/]+/)
          .some(w => w.startsWith(q))
    );
    const wordMatches = [...prefixStarts, ...wordStarts];
    if (wordMatches.length > 0) return wordMatches;
    const nameContains = allModulesList.filter(m => m.name.toLowerCase().includes(q));
    if (nameContains.length > 0) return nameContains;
    return allModulesList.filter(m => m.desc.toLowerCase().includes(q));
  }, [allModulesList, moduleSearchQuery]);

  const totalModulePages = Math.ceil(filteredModules.length / MODULE_PAGE_SIZE);
  const paginatedModules = useMemo(() => {
    const start = (modulePage - 1) * MODULE_PAGE_SIZE;
    return filteredModules.slice(start, start + MODULE_PAGE_SIZE);
  }, [filteredModules, modulePage]);

  // Viewing & Link Another Child State (Screenshots 2, 3, 4, 5)
  const [isChildDropdownOpen, setIsChildDropdownOpen] = useState<boolean>(false);
  const [isLinkAnotherModalOpen, setIsLinkAnotherModalOpen] = useState<boolean>(false);
  const [linkChildAdmission, setLinkChildAdmission] = useState<string>('');
  const [linkChildDob, setLinkChildDob] = useState<string>('');
  const [linkChildRelationship, setLinkChildRelationship] = useState<string>('Father');
  const [linkChildError, setLinkChildError] = useState<string>('');
  const [isLinkingChild, setIsLinkingChild] = useState<boolean>(false);
  const [showLinkDatePicker, setShowLinkDatePicker] = useState<boolean>(false);

  // My Children Specific State (Screenshots 1, 2, 3, 4, 5)
  const [manualSiblings, setManualSiblings] = useState<any[]>([]);
  const [isAddOrLinkModalOpen, setIsAddOrLinkModalOpen] = useState<boolean>(false);
  const [addOrLinkTab, setAddOrLinkTab] = useState<'link_enrolled' | 'manual_sibling'>('link_enrolled');
  const [unlinkingStudent, setUnlinkingStudent] = useState<any | null>(null);

  // Sibling Form State (Screenshot 3)
  const [editingSiblingId, setEditingSiblingId] = useState<string | null>(null);
  const [siblingForm, setSiblingForm] = useState({
    name: '',
    dob: '',
    gender: '',
    relationship: '',
    bloodGroup: '',
    schoolName: '',
  });
  const [showSiblingDatePicker, setShowSiblingDatePicker] = useState<boolean>(false);
  const [showGenderDropdown, setShowGenderDropdown] = useState<boolean>(false);
  const [showRelationshipDropdown, setShowRelationshipDropdown] = useState<boolean>(false);
  const [showBloodGroupDropdown, setShowBloodGroupDropdown] = useState<boolean>(false);
  const siblingScrollRef = React.useRef<any>(null);

  const [selectedReportCard, setSelectedReportCard] = useState<any | null>(null);

  // Android Hardware Back Button: step out of modals, modules, chat threads & non-home tabs instead of exiting app
  const backStateRef = useRef({
    showGenderDropdown: false,
    showRelationshipDropdown: false,
    showBloodGroupDropdown: false,
    showSiblingDatePicker: false,
    showLinkDatePicker: false,
    showStep2DatePicker: false,
    showAttDatePicker: false,
    showAttDropdown: false,
    showFeeCategoryDropdown: false,
    showLeaveTypeDropdown: false,
    showNotificationCenterModal: false,
    showApplyLeaveModal: false,
    showBookPtmModal: false,
    hasRescheduleModal: false,
    isLinkAnotherModalOpen: false,
    isAddOrLinkModalOpen: false,
    hasDatePickerTarget: false,
    hasUnlinkingStudent: false,
    hasSelectedInvoiceToPay: false,
    hasPreviewMediaModal: false,
    hasSelectedReportCard: false,
    hasOpenHwDropdown: false,
    hasActiveAllModule: false,
    activeBottomTab: 'Dashboard' as BottomTab,
    hasActiveChatThread: false,
  });
  backStateRef.current = {
    showGenderDropdown,
    showRelationshipDropdown,
    showBloodGroupDropdown,
    showSiblingDatePicker,
    showLinkDatePicker,
    showStep2DatePicker,
    showAttDatePicker,
    showAttDropdown,
    showFeeCategoryDropdown,
    showLeaveTypeDropdown,
    showNotificationCenterModal,
    showApplyLeaveModal,
    showBookPtmModal,
    hasRescheduleModal: rescheduleModal.isOpen,
    isLinkAnotherModalOpen,
    isAddOrLinkModalOpen,
    hasDatePickerTarget: !!datePickerTarget,
    hasUnlinkingStudent: !!unlinkingStudent,
    hasSelectedInvoiceToPay: !!selectedInvoiceToPay,
    hasPreviewMediaModal: !!previewMediaModal,
    hasSelectedReportCard: !!selectedReportCard,
    hasOpenHwDropdown: !!openHwDropdownId,
    hasActiveAllModule: !!activeAllModule,
    activeBottomTab,
    hasActiveChatThread: !!(activeConversation || activeChannel),
  };

  useEffect(() => {
    const onHardwareBack = () => {
      const s = backStateRef.current;
      if (s.hasPreviewMediaModal) { setPreviewMediaModal(null); return true; }
      if (s.hasSelectedReportCard) { setSelectedReportCard(null); return true; }
      if (s.hasOpenHwDropdown) { setOpenHwDropdownId(null); return true; }
      if (s.showGenderDropdown) { setShowGenderDropdown(false); return true; }
      if (s.showRelationshipDropdown) { setShowRelationshipDropdown(false); return true; }
      if (s.showBloodGroupDropdown) { setShowBloodGroupDropdown(false); return true; }
      if (s.showSiblingDatePicker) { setShowSiblingDatePicker(false); return true; }
      if (s.showLinkDatePicker) { setShowLinkDatePicker(false); return true; }
      if (s.showStep2DatePicker) { setShowStep2DatePicker(false); return true; }
      if (s.hasDatePickerTarget) { setDatePickerTarget(null); return true; }
      if (s.showAttDatePicker) { setShowAttDatePicker(false); return true; }
      if (s.showAttDropdown) { setShowAttDropdown(false); return true; }
      if (s.showFeeCategoryDropdown) { setShowFeeCategoryDropdown(false); return true; }
      if (s.showLeaveTypeDropdown) { setShowLeaveTypeDropdown(false); return true; }
      if (s.showNotificationCenterModal) { setShowNotificationCenterModal(false); return true; }
      if (s.showApplyLeaveModal) { setShowApplyLeaveModal(false); return true; }
      if (s.showBookPtmModal) { setShowBookPtmModal(false); return true; }
      if (s.hasRescheduleModal) { setRescheduleModal({ isOpen: false, meetingId: null }); setRescheduleReason(''); return true; }
      if (s.hasSelectedInvoiceToPay) { setSelectedInvoiceToPay(null); return true; }
      if (s.isLinkAnotherModalOpen) { setIsLinkAnotherModalOpen(false); setLinkChildError(''); return true; }
      if (s.isAddOrLinkModalOpen) { setIsAddOrLinkModalOpen(false); setLinkChildError(''); setEditingSiblingId(null); return true; }
      if (s.hasUnlinkingStudent) { setUnlinkingStudent(null); return true; }
      if (s.hasActiveAllModule) {
        Keyboard.dismiss();
        setActiveAllModule(null);
        return true;
      }
      if (s.activeBottomTab === 'Messages' && s.hasActiveChatThread) {
        Keyboard.dismiss();
        ZunaFilePicker?.stopAudio?.().catch(() => { });
        setPlayingAudioId(null);
        setActiveConversation(null);
        setActiveChannel(null);
        setActiveChat(null);
        setSelectedTeacher(null);
        setReplyingToMessage(null);
        setActiveActionMsgId(null);
        return true;
      }
      if (s.activeBottomTab !== 'Dashboard') {
        Keyboard.dismiss();
        setActiveBottomTab('Dashboard');
        return true;
      }
      return false;
    };
    const sub = BackHandler.addEventListener('hardwareBackPress', onHardwareBack);
    return () => sub.remove();
  }, []);

  // Global Phone Status-Bar / Heads-Up Notifications (Admin, Teacher -> Parent/Student)
  useGlobalNotifications({
    enabled: Boolean(currentUserId),
    role: 'Student',
    userId: currentUserId,
    userName: parentDisplayName,
    studentId: activeStudent?.id || '',
    studentClassId: String(activeStudent?.classId || activeStudent?.class?.id || ''),
    studentSectionId: String(activeStudent?.sectionId || activeStudent?.section?.id || ''),
    studentIds: children.map((c: any) => String(c?.id || c?.studentId || '')).filter(Boolean),
    preferences: notifPreferences,
    activeChatRoomId: activeBottomTab === 'Messages' && !activeAllModule ? (activeConversation?.roomId || null) : null,
    activeChannelId: activeBottomTab === 'Messages' && !activeAllModule ? (activeChannel?.id || null) : null,
    refreshSignal: refreshTick,
    onNavigateTarget: (target: NotificationNavTarget) => {
      const r = (target.route || target.module || '').toLowerCase();
      setRefreshTick(n => n + 1);
      if (r.includes('message') || target.roomId) {
        setActiveAllModule(null);
        setActiveBottomTab('Messages');
        if (target.roomId) {
          setChatSubTab('dms');
          setActiveChannel(null);
          const matchRoom = conversations.find((c: any) => String(c?.roomId || c?.id || '') === String(target.roomId));
          if (matchRoom) {
            handleSelectConversation(matchRoom);
          } else {
            setActiveConversation({
              id: target.roomId,
              roomId: target.roomId,
              teacherName: target.title || 'Teacher',
            });
          }
        } else if (target.refId) {
          const matchCh = channels.find((ch: any) => String(ch?.id || '') === String(target.refId));
          if (matchCh) {
            setChatSubTab('channels');
            setActiveConversation(null);
            setActiveChannel(matchCh);
          }
        }
      } else if (r.includes('homework')) {
        setActiveAllModule(null);
        setActiveBottomTab('Homework');
      } else if (r.includes('attendance')) {
        setActiveAllModule(null);
        setActiveBottomTab('Attendance');
      } else if (r.includes('report')) {
        setActiveAllModule('Report Card');
      } else if (r.includes('resource')) {
        setActiveAllModule('Resources');
      } else if (r.includes('performance') || r.includes('grade') || r.includes('assess')) {
        setActiveAllModule('Performance');
      } else if (r.includes('notice')) {
        setActiveAllModule('Noticeboard');
      } else if (r.includes('leave')) {
        setActiveAllModule('Leave Requests');
      } else if (r.includes('ptm')) {
        setActiveAllModule('PTM Meetings');
      } else if (r.includes('fee')) {
        setActiveAllModule('Fees & Payments');
      } else {
        setShowNotificationCenterModal(true);
      }
    },
  });

  // Helper: Format Date String to DD-MM-YYYY for UI display (Screenshots 1 & 2)
  const formatDisplayDob = (dStr: any): string => {
    if (!dStr) return 'N/A';
    try {
      if (typeof dStr === 'object' && typeof dStr.toDate === 'function') {
        const d = dStr.toDate();
        return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
      }
      const parts = String(dStr).split(/[-/.]/);
      if (parts.length === 3) {
        if (parts[0].length === 4) {
          return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
        }
        if (parts[2].length === 4) {
          return `${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[2]}`;
        }
      }
    } catch (e) { }
    return String(dStr);
  };

  // Helper: Normalize Date String to YYYY-MM-DD for reliable comparison
  const normalizeDateStr = (dStr: any): string => {
    if (!dStr) return '';
    if (typeof dStr === 'object' && typeof dStr.toDate === 'function') {
      const d = dStr.toDate();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    if (dStr instanceof Date) {
      return `${dStr.getFullYear()}-${String(dStr.getMonth() + 1).padStart(2, '0')}-${String(dStr.getDate()).padStart(2, '0')}`;
    }
    if (typeof dStr === 'string') {
      const s = dStr.trim();
      const parts = s.split(/[-/.]/);
      if (parts.length === 3) {
        if (parts[0].length === 4) {
          return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
        }
        if (parts[2].length === 4) {
          return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        }
      }
    }
    return String(dStr).trim();
  };

  // Handler: Step 2 verification. The server checks admission number + date of birth and links the child.
  const handleVerifyStep2Dob = async () => {
    const admissionNumber = linkChildAdmission.trim();
    const dob = normalizeDateStr(step2Dob.trim());
    if (!admissionNumber) {
      setStep2Error("Please enter your child's Admission Number.");
      return;
    }
    if (!step2Dob.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      setStep2Error("Please select your child's Date of Birth.");
      return;
    }
    setStep2Error('');
    setIsVerifyingStep2(true);
    try {
      let alreadyLinked = false;
      try {
        await apiFetch('/api/v1/parents/me/link-child', {
          method: 'POST',
          body: JSON.stringify({ admissionNumber, dob, relationship: (linkChildRelationship || 'Parent').trim() }),
        });
      } catch (e: any) {
        if (/already linked/i.test(String(e?.message || ''))) alreadyLinked = true;
        else throw e;
      }
      await reloadMyChildren();
      setSelectedChildIndex(0);
      try {
        await AsyncStorage.setItem(`@zuna_parent_verified_${currentUserId || 'me'}`, 'true');
      } catch (e) { }
      setIsDobVerified(true);
      showToast(alreadyLinked ? 'Child already linked. Welcome back!' : 'Child verified and linked successfully!');
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (/not found/i.test(msg)) setStep2Error('No student found with this Admission Number and Date of Birth.');
      else setStep2Error(msg || 'Could not verify. Please try again.');
    } finally {
      setIsVerifyingStep2(false);
    }
  };

  // Handler: Link Another Child with DOB ONLY (Requirement: No admission number)
  const handleLinkChildSubmit = async () => {
    const admissionNumber = linkChildAdmission.trim();
    const dob = normalizeDateStr(linkChildDob.trim());
    if (!admissionNumber) {
      setLinkChildError("Please enter your child's Admission Number.");
      return;
    }
    if (!linkChildDob.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      setLinkChildError("Please select your child's Date of Birth.");
      return;
    }
    setLinkChildError('');
    setIsLinkingChild(true);

    try {
      // Backend verifies admission number + DOB and creates the parent-student link.
      await apiFetch('/api/v1/parents/me/link-child', {
        method: 'POST',
        body: JSON.stringify({
          admissionNumber,
          dob,
          relationship: (linkChildRelationship || 'Parent').trim(),
        }),
      });
      const list = await reloadMyChildren();
      if (list.length > 0) setSelectedChildIndex(list.length - 1);
      showToast('Child linked successfully!');
      setIsLinkAnotherModalOpen(false);
      setIsAddOrLinkModalOpen(false);
      setLinkChildAdmission('');
      setLinkChildDob('');
      setLinkChildError('');
    } catch (e: any) {
      const msg = String(e?.message || '');
      if (/not found/i.test(msg)) setLinkChildError('No student found with this Admission Number and Date of Birth.');
      else if (/already linked/i.test(msg)) setLinkChildError('This child is already linked to your account.');
      else setLinkChildError(msg || 'Could not link child. Please try again.');
    } finally {
      setIsLinkingChild(false);
    }
  };

  // Handler: Confirm Unlink Student (Screenshot 5)
  const handleConfirmUnlinkStudent = async () => {
    if (!unlinkingStudent) return;
    const studentToUnlink = unlinkingStudent;
    const studentName = `${studentToUnlink.firstName || ''} ${studentToUnlink.lastName || studentToUnlink.name || 'Student'}`.trim();

    try {
      // Server first; only update the screen after the backend confirms.
      await apiFetch(`/api/v1/parents/me/children/${studentToUnlink.id}`, { method: 'DELETE' });
      const updatedChildren = children.filter(c => c.id !== studentToUnlink.id);
      setChildren(updatedChildren);
      if (selectedChildIndex >= updatedChildren.length) {
        setSelectedChildIndex(Math.max(0, updatedChildren.length - 1));
      }
      showToast(`Unlinked ${studentName} from account.`);
      setUnlinkingStudent(null);
    } catch (err: any) {
      Alert.alert('Could not unlink', err?.message || 'Failed to unlink student. Please try again.');
    }
  };

  // Handler: Add or Edit Manual Sibling (Screenshot 3)
  const handleAddSiblingSubmit = async () => {
    if (!siblingForm.name.trim() || !siblingForm.dob) {
      Alert.alert('Required Fields', 'Please provide Full Name and Date of Birth for the sibling.');
      return;
    }

    let updated: any[] = [];
    if (editingSiblingId) {
      updated = manualSiblings.map(s => s.id === editingSiblingId ? {
        ...s,
        name: siblingForm.name.trim(),
        dob: siblingForm.dob,
        gender: siblingForm.gender || 'Male',
        relationship: siblingForm.relationship || 'Sibling',
        bloodGroup: siblingForm.bloodGroup || '',
        schoolName: siblingForm.schoolName.trim() || '',
      } : s);
      setManualSiblings(updated);
      showToast(`Updated ${siblingForm.name.trim()}!`);
    } else {
      const newSibling = {
        id: Date.now().toString(),
        name: siblingForm.name.trim(),
        dob: siblingForm.dob,
        gender: siblingForm.gender || 'Male',
        relationship: siblingForm.relationship || 'Sibling',
        bloodGroup: siblingForm.bloodGroup || '',
        schoolName: siblingForm.schoolName.trim() || '',
      };
      updated = [...manualSiblings, newSibling];
      setManualSiblings(updated);
      showToast(`Added ${newSibling.name} as ${newSibling.relationship}!`);
    }

    if (currentUserId) {
      try {
        await AsyncStorage.setItem(`@zuna_siblings_${currentUserId}`, JSON.stringify(updated));
      } catch (e) {
        console.warn('Could not save sibling on device:', e);
      }
    }

    setIsAddOrLinkModalOpen(false);
    setEditingSiblingId(null);
    setSiblingForm({
      name: '',
      dob: '',
      gender: '',
      relationship: '',
      bloodGroup: '',
      schoolName: '',
    });
  };

  // Handler: Delete Manual Sibling
  const handleDeleteManualSibling = (siblingId: string) => {
    Alert.alert(
      'Remove Sibling',
      'Are you sure you want to remove this sibling record?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            const updated = manualSiblings.filter(s => s.id !== siblingId);
            setManualSiblings(updated);
            if (currentUserId) {
              try {
                await AsyncStorage.setItem(`@zuna_siblings_${currentUserId}`, JSON.stringify(updated));
              } catch (e) {
                console.warn('Could not update siblings on device:', e);
              }
            }
            showToast('Sibling record removed.');
          },
        },
      ]
    );
  };

  // Toast Notification
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  }, []);

  // =========================================================================
  // 1. REAL-TIME FIRESTORE DATA HOOKS
  // =========================================================================

  // Hook 0a: User Profile & Auth status (connected to backend)
  // A parent who already linked a child (or verified earlier) is NOT asked for the child's DOB again.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res: any = await apiFetch('/api/v1/auth/me');
        const uData = res?.data || res || {};
        if (cancelled) return;
        setUserProfile(uData);

        const sysRole = String(uData.systemRole || uData.role || '').toLowerCase();
        const loginPanel = String(uData.loginPanel || '').toLowerCase();
        const isParent = sysRole === 'parent' || loginPanel === 'parent' || (!sysRole && !loginPanel);
        setIsParentAccount(isParent);

        let verified = !isParent || uData.isDobVerified === true;
        const flagKey = `@zuna_parent_verified_${currentUserId || uData.id || 'me'}`;
        if (!verified) {
          try {
            verified = (await AsyncStorage.getItem(flagKey)) === 'true';
          } catch (e) { }
        }
        if (!verified) {
          try {
            const kids: any = await apiFetch('/api/v1/parents/me/children');
            const n = Array.isArray(kids?.data) ? kids.data.length : Array.isArray(kids) ? kids.length : 0;
            if (n > 0) {
              verified = true;
              AsyncStorage.setItem(flagKey, 'true').catch(() => { });
            }
          } catch (e) { }
        }
        if (cancelled) return;
        setIsDobVerified(Boolean(verified));
        setLoadingInitial(false);
      } catch (err) {
        console.warn('Auth profile fetch error, defaulting to verified:', err);
        if (!cancelled) {
          setIsDobVerified(true);
          setLoadingInitial(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentUserId]);

  // Hook 0a-2: School Settings & Branding (used for Report Card header parity)
  useEffect(() => {
    let alive = true;
    apiFetch('/api/v1/settings/school')
      .then((res: any) => {
        if (!alive) return;
        const d = res?.data || res || {};
        if (d && typeof d === 'object') {
          setSchoolMeta({
            name: d.name || d.schoolName || '',
            address: d.address || d.location || '',
            phone: d.phone || d.contactPhone || '',
            email: d.email || '',
            logoUrl: d.branding?.logoUrl || d.logoUrl || '',
          });
        }
      })
      .catch(() => { });
    return () => { alive = false; };
  }, [schoolId, refreshTick]);

  // Hook 0b: Teachers List (connected to backend)
  useEffect(() => {
    apiFetch('/api/v1/staff?limit=100')
      .then((res: any) => {
        const rows = res?.data || (Array.isArray(res) ? res : []);
        const list = rows.map((d: any) => ({
          id: d.id,
          name: d.name || `${d.firstName || ''} ${d.lastName || ''}`.trim() || 'Teacher',
          role: d.role || d.designation || 'Teacher',
          avatar: (d.name || d.firstName || 'T').charAt(0).toUpperCase(),
          color: '#B07FA8',
          ...d,
        }));
        setTeachersList(prev => [...prev.filter((p: any) => !list.some((l: any) => l.id === p.id)), ...list]);
      })
      .catch((err: any) => console.warn('Teachers fetch error:', err));
  }, [schoolId, refreshTick]);

  // Hook 1: Fetch Students for this authenticated account (Pure Real-time Firestore)
  // Hook 1: Fetch My Children (connected to backend)
  const flattenChildRows = (res: any): any[] => {
    const rows: any[] = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    return rows
      .map((r: any) => {
        const s = r?.student;
        if (!s) return r;
        const full = `${s.firstName || ''} ${s.lastName || ''}`.trim();
        return {
          ...s,
          name: full || s.name || 'Student',
          gradeClass: s.class?.name ? `${s.class.name}${s.section?.name ? ' - ' + s.section.name : ''}` : s.gradeClass || '',
          relationship: r.relationship,
          linkId: r.id,
        };
      })
      .filter((c: any) => !!c && !!c.id);
  };
  const reloadMyChildren = async () => {
    const res: any = await apiFetch('/api/v1/parents/me/children');
    const list = flattenChildRows(res);
    setChildren(list);
    return list;
  };

  useEffect(() => {
    let alive = true;
    reloadMyChildren()
      .catch(async (err: any) => {
        // Student logins cannot access /parents/me/children; hydrate self-student profile if linked
        const sid =
          userProfile?.studentProfile?.id ||
          userProfile?.linkedStudentId ||
          userProfile?.studentId ||
          (currentUser as any)?.studentProfile?.id ||
          (currentUser as any)?.linkedStudentId ||
          (currentUser as any)?.studentId ||
          '';
        if (sid && alive) {
          try {
            const sRes: any = await apiFetch(`/api/v1/students/${encodeURIComponent(String(sid))}`);
            const s = sRes?.data || sRes;
            if (s?.id && alive) {
              const full = `${s.firstName || ''} ${s.lastName || ''}`.trim();
              setChildren([{
                ...s,
                name: full || s.name || 'Student',
                gradeClass: s.class?.name ? `${s.class.name}${s.section?.name ? ' - ' + s.section.name : ''}` : s.gradeClass || '',
              }]);
              return;
            }
          } catch { }
        }
        console.warn('Could not load linked children:', err);
      })
      .finally(() => {
        if (alive) setLoadingInitial(false);
      });
    return () => { alive = false; };
  }, [schoolId, refreshTick, userProfile?.linkedStudentId, userProfile?.studentId, userProfile?.studentProfile?.id]);

  // Siblings in other institutions: the backend has no endpoint for these yet, so they are kept on this device only.
  useEffect(() => {
    if (!currentUserId) return;
    AsyncStorage.getItem(`@zuna_siblings_${currentUserId}`)
      .then(v => {
        if (v) {
          try {
            const arr = JSON.parse(v);
            if (Array.isArray(arr)) setManualSiblings(arr);
          } catch (e) { }
        }
      })
      .catch(() => { });
  }, [currentUserId]);

  // Hook 2: Fetch Class Details for Active Student (connected to backend)
  useEffect(() => {
    if (!activeStudent?.classId) return;
    apiFetch(`/api/v1/classes/${activeStudent.classId}`)
      .then((res: any) => {
        const data = res?.data || res;
        if (data) setClassDetails(data);
      })
      .catch((err: any) => console.warn('Class details fetch error:', err));
  }, [activeStudent?.classId, refreshTick]);

  // Hook 3: Fetch Attendance for Student (Authoritative REST backend)
  useEffect(() => {
    if (!activeStudent?.id) return;
    const studentIdToFetch = activeStudent.studentId || activeStudent.id;
    apiFetch(`/api/v1/attendance/students/${encodeURIComponent(studentIdToFetch)}?filter=all&limit=100`)
      .then((res: any) => {
        const payload = res?.data || res;
        const stat = payload?.cumulativeStat || res?.cumulativeStat;
        if (stat) {
          const totalDays = Number(stat.totalDays) || 0;
          const presentDays = Number(stat.presentDays) || 0;
          const absentDays = Number(stat.absentDays) || 0;
          const lateDays = Number(stat.lateDays) || 0;
          const pct = totalDays > 0 ? Math.round(((presentDays + lateDays) / totalDays) * 100) : (stat.percentage !== undefined ? Number(stat.percentage) : 0);
          setAttendanceCumulativeStat({
            total: totalDays,
            present: presentDays,
            absent: absentDays,
            late: lateDays,
            percentage: pct,
          });
        }

        const rawTimeline = Array.isArray(payload?.timeline)
          ? payload.timeline
          : Array.isArray(res?.timeline)
            ? res.timeline
            : Array.isArray(payload)
              ? payload
              : Array.isArray(res)
                ? res
                : [];

        const attList: any[] = rawTimeline.map((item: any) => {
          const rawStatus = String(item.status || item.records?.[studentIdToFetch] || 'PRESENT').toUpperCase();
          const normalizedStatus =
            rawStatus === 'PRESENT' ? 'Present' :
              rawStatus === 'ABSENT' ? 'Absent' :
                rawStatus === 'LATE' ? 'Late' :
                  (item.status || 'Present');

          const rawDate = item.session?.date || item.date || item.createdAt || '';
          const dateStr = rawDate ? String(rawDate).split('T')[0] : '';

          return {
            id: item.id || `${dateStr}_${Math.random()}`,
            date: dateStr,
            status: normalizedStatus,
            remark: item.remark || '',
            session: item.session?.session || item.session || 'STANDARD',
            className: item.session?.class?.name || activeStudent?.gradeClass || '',
          };
        });

        attList.sort((a, b) => (b.date > a.date ? 1 : -1));
        setAttendanceRecords(attList);
      })
      .catch((err: any) => {
        console.warn('Attendance fetch error:', err);
      });
  }, [activeStudent?.id, activeStudent?.studentId, refreshTick]);

  // Hook 4: Fetch Homework for Student's Class (connected to backend)
  const fetchHomeworkList = useCallback(async (isManualRefresh = false) => {
    const rawSid = activeStudent?.id || activeStudent?.studentId;
    if (!rawSid) return;
    const reqSeq = ++homeworkReqSeqRef.current;
    const sid = String(rawSid);
    const cid = String(activeStudent?.classId || activeStudent?.class?.id || '');
    const secId = String(activeStudent?.sectionId || activeStudent?.section?.id || '');
    const gradeClass = String(activeStudent?.gradeClass || '');
    const clsQ = cid ? `&classId=${encodeURIComponent(cid)}` : '';
    const bust = isManualRefresh ? `&_t=${Date.now()}` : '';
    const same = (a: any, b: any) => String(a) === String(b);
    const idList = (v: any): any[] => (Array.isArray(v) ? v : []);

    const belongsToStudent = (d: any): boolean => {
      const dCls = d.classId ?? d.class?.id;
      const dClsList = idList(d.classIds);
      if (!dCls && dClsList.length === 0) return true;
      const classMatches = !!cid && ((dCls && same(dCls, cid)) || dClsList.some((x: any) => same(x, cid)));
      if (classMatches) {
        const dSec = d.sectionId ?? d.section?.id;
        const dSecList = idList(d.sectionIds);
        if (secId && (dSec || dSecList.length > 0)) {
          const secMatches = (dSec && same(dSec, secId)) || dSecList.some((x: any) => same(x, secId));
          if (!secMatches) return false;
        }
        return true;
      }
      if (d.className && gradeClass && String(d.className).toLowerCase().includes(gradeClass.toLowerCase())) {
        return true;
      }
      return false;
    };

    const withTimeout = (url: string) =>
      Promise.race([
        apiFetch(url),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Homework request timed out.')), 20000)),
      ]);

    if (isManualRefresh) {
      setHomeworkRefreshing(true);
    } else {
      setHomeworkLoading(true);
    }

    let list: any[] = [];
    let fetchedFromStudentEndpoint = false;
    let lastError: any = null;
    try {
      const res: any = await withTimeout(`/api/v1/students/${encodeURIComponent(sid)}/homework?limit=50&sort=dueDate&order=asc${bust}`);
      list = extractRows(res);
      fetchedFromStudentEndpoint = true;
    } catch (err: any) {
      lastError = err;
      console.warn('Homework (student endpoint) fetch error:', err?.message || err);
    }
    if (!fetchedFromStudentEndpoint) {
      try {
        const res2: any = await withTimeout(`/api/v1/homework?limit=100${clsQ}${bust}`);
        list = extractRows(res2).filter(belongsToStudent);
        lastError = null;
      } catch (err: any) {
        lastError = err;
        console.warn('Homework fallback fetch error:', err);
      }
    }
    if (!fetchedFromStudentEndpoint) {
      list = [...list].sort((a: any, b: any) => {
        const dA = String(a.dueDate || a.assignedDate || a.createdAt || '');
        const dB = String(b.dueDate || b.assignedDate || b.createdAt || '');
        return dA.localeCompare(dB);
      });
    }
    if (reqSeq !== homeworkReqSeqRef.current) return;
    if (!lastError || fetchedFromStudentEndpoint || list.length > 0) {
      setHomeworkList(list);
      if (isManualRefresh) {
        showToastRef.current?.('Homework updated');
      }
    } else if (isManualRefresh) {
      showToastRef.current?.(lastError?.message || 'Failed to refresh homework.');
    }
    setHomeworkLoading(false);
    setHomeworkRefreshing(false);
  }, [
    activeStudent?.id,
    activeStudent?.studentId,
    activeStudent?.classId,
    activeStudent?.class?.id,
    activeStudent?.sectionId,
    activeStudent?.section?.id,
    activeStudent?.gradeClass,
  ]);

  useEffect(() => {
    fetchHomeworkList(false);
  }, [fetchHomeworkList, refreshTick, activeBottomTab, activeAllModule]);

  // Hook 5: Fetch Leaves for Student (connected to backend)
  const fetchLeaves = useCallback(async () => {
    const sid = activeStudent?.studentId || activeStudent?.id;
    if (!sid) return;
    try {
      const res: any = await apiFetch(`/api/v1/students/${encodeURIComponent(String(sid))}/leaves`);
      const rows = [...extractRows(res)];
      rows.sort(
        (a: any, b: any) =>
          new Date(b.submittedAt || b.createdAt || 0).getTime() - new Date(a.submittedAt || a.createdAt || 0).getTime(),
      );
      setLeavesList(rows);
    } catch (err: any) {
      console.warn('StudentPortal leaves fetch err:', err);
    }
  }, [activeStudent?.id, activeStudent?.studentId]);

  useEffect(() => {
    fetchLeaves();
  }, [fetchLeaves, refreshTick, activeAllModule]);

  // Hook 6: Fetch Notices (connected to backend)
  // apiFetch() auto-refreshes the 15-minute access token; failures are surfaced (not silent).
  const [noticesError, setNoticesError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const loadNotices = async () => {
      try {
        let page = 1;
        let totalPages = 1;
        const rows: any[] = [];
        do {
          const res: any = await apiFetch(`/api/v1/notices?limit=100&page=${page}`);
          rows.push(...toArr(res));
          totalPages = Number(res?.pagination?.totalPages) || 1;
          page += 1;
        } while (page <= totalPages && page <= 5);
        if (!alive) return;

        const seen = new Set<string>();
        const list = rows
          .filter((d: any) => d?.id && !seen.has(d.id) && !!seen.add(d.id))
          .map((d: any) => ({
            ...d,
            id: d.id,
            title: d.title || '',
            message: d.message || d.content || '',
            audience: d.audience || 'all',
            priority: d.priority === 'high' ? 'high' : 'normal',
            type: d.type === 'class' ? 'class' : 'global',
            createdAt: d.createdAt || null,
          }));
        list.sort((a: any, b: any) => {
          const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          return tB - tA;
        });
        setNoticesList(list);
        setNoticesError(null);
      } catch (err: any) {
        if (!alive) return;
        console.warn('Backend StudentPortal notices error:', err);
        setNoticesError(err?.message || 'Could not load notices');
      }
    };
    loadNotices();
    const timer = activeAllModule === 'Noticeboard' ? setInterval(loadNotices, 10000) : null;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [refreshTick, activeAllModule, activeBottomTab, activeStudent?.id]);

  // Read receipt (web shows "N Views"): once per notice per session while the Noticeboard is open. Server is idempotent.
  const viewedNoticeIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (activeAllModule !== 'Noticeboard') return;
    const newlyViewedIds: string[] = [];
    noticesList.slice(0, 30).forEach((n: any) => {
      if (!n?.id || viewedNoticeIdsRef.current.has(n.id)) return;
      viewedNoticeIdsRef.current.add(n.id);
      newlyViewedIds.push(String(n.id));
      apiFetch(`/api/v1/notices/${n.id}/view`, { method: 'POST' }).catch(() => {
        viewedNoticeIdsRef.current.delete(n.id);
      });
    });
    if (newlyViewedIds.length > 0) {
      setReadNoticeIds(prev => {
        const next = Array.from(new Set([...prev, ...newlyViewedIds]));
        if (next.length === prev.length) return prev;
        AsyncStorage.setItem(readStorageKey, JSON.stringify(next)).catch(() => { });
        return next;
      });
    }
  }, [activeAllModule, noticesList, readStorageKey]);

  // Hook 7: Fetch PTM Meetings (connected to backend matching web PTM.jsx)
  useEffect(() => {
    let unsub = () => { };
    if (!activeStudent?.id) {
      setPtmList([]);
      return;
    }
    let cancelled = false;
    const sid = activeStudent.id;
    const cid = activeStudent?.classId || activeStudent?.class?.id;
    const secId = activeStudent?.sectionId || activeStudent?.section?.id;
    const toRows = (res: any): any[] => {
      const d = res?.data ?? res;
      if (Array.isArray(d)) return d;
      if (Array.isArray(d?.items)) return d.items;
      if (Array.isArray(d?.meetings)) return d.meetings;
      return [];
    };
    // Meetings scheduled by the teacher may not come back from the student endpoint alone,
    // so also read the general PTM list and keep only the ones that belong to this student / class.
    const belongsToStudent = (m: any) => {
      if (!m) return false;
      const mStu = m.studentId || m.student?.id;
      if (mStu) return mStu === sid;
      if (Array.isArray(m.studentIds) && m.studentIds.length > 0) return m.studentIds.includes(sid);
      const mCls = m.classId || m.class?.id;
      const mSec = m.sectionId || m.section?.id;
      if (mCls && cid && mCls !== cid) return false;
      if (mSec && secId && mSec !== secId) return false;
      return Boolean(mCls || mSec);
    };
    Promise.all([
      apiFetch(`/api/v1/ptm/student/${sid}`).then(toRows).catch(() => [] as any[]),
      apiFetch(`/api/v1/ptm?limit=100&studentId=${sid}`).then(toRows).catch(() => [] as any[]),
      apiFetch('/api/v1/ptm?limit=100').then(toRows).catch(() => [] as any[]),
    ]).then(([a, b, c]) => {
      if (cancelled) return;
      const byId = new Map<string, any>();
      [...a, ...b.filter(belongsToStudent), ...c.filter(belongsToStudent)].forEach((m: any, i: number) => {
        const key = String(m?.id || `${m?.date}_${m?.time}_${i}`);
        if (!byId.has(key)) byId.set(key, m);
      });
      const rows = Array.from(byId.values());
      rows.sort((x: any, y: any) => (String(y.date || '') > String(x.date || '') ? 1 : -1));
      setPtmList(rows);
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [activeStudent?.id, refreshTick]);

  // Hook for Library Issued Books (Web Source of Truth: src/pages/Parent/ParentLibrary.jsx)
  const fetchLibraryIssues = useCallback(async (isManualRefresh = false) => {
    const targetStudentId = activeStudent?.id || activeStudent?.studentId;
    if (isManualRefresh) {
      setLibraryRefreshing(true);
    } else {
      setLibraryLoading(true);
    }
    try {
      const endpoint = targetStudentId
        ? `/api/v1/library/my-issued-books?studentId=${targetStudentId}&limit=100`
        : `/api/v1/library/my-issued-books?limit=100`;
      const res: any = await apiFetch(endpoint);
      const rows = Array.isArray(res?.data)
        ? res.data
        : Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res)
            ? res
            : [];
      setLibraryIssues(rows);
      if (isManualRefresh && showToast) {
        showToast('Library records updated');
      }
    } catch (err: any) {
      console.warn('StudentPortal Library fetch err:', err);
      setLibraryIssues([]);
    } finally {
      setLibraryLoading(false);
      setLibraryRefreshing(false);
    }
  }, [activeStudent?.id, activeStudent?.studentId, showToast]);

  useEffect(() => {
    fetchLibraryIssues();
  }, [fetchLibraryIssues, refreshTick, activeAllModule]);

  // Reset fee filters when switching active student
  useEffect(() => {
    setFeeStatusFilter('All');
    setFeeCategoryFilter('All categories');
    setShowFeeCategoryDropdown(false);
  }, [activeStudent?.id]);

  // Hook 8: Fetch Invoices & Fees (connected to backend matching web Fees.jsx)
  useEffect(() => {
    let unsub = () => { };
    if (!activeStudent?.id) return;
    apiFetch(`/api/v1/students/${activeStudent.id}/invoices?limit=100`)
      .then((res: any) => {
        const rows = res?.data || (Array.isArray(res) ? res : []);
        rows.sort((a: any, b: any) => new Date(b.dueDate || 0).getTime() - new Date(a.dueDate || 0).getTime());
        setInvoicesList(rows);
      })
      .catch((err: any) => console.warn('StudentPortal invoices fetch err:', err));

    return () => unsub();
  }, [activeStudent?.id, refreshTick]);

  // Hook 9: Fetch Canteen Requests (connected to backend matching web Canteen.jsx)
  const fetchCanteenRequests = useCallback(async (isManualRefresh = false) => {
    const reqSeq = ++canteenReqSeqRef.current;
    const rawId1 = activeStudent?.id ? String(activeStudent.id).trim() : '';
    const rawId2 = activeStudent?.studentId ? String(activeStudent.studentId).trim() : '';
    const candidateIds = Array.from(new Set([rawId1, rawId2].filter(Boolean)));
    const validUuidTarget = candidateIds.find(id => isUuidSP(id)) || '';

    if (isManualRefresh) {
      setCanteenRefreshing(true);
    } else {
      setCanteenLoading(true);
    }
    setCanteenError(null);

    const fetchWithTimeout = (url: string) =>
      Promise.race([
        apiFetch(url),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Canteen request timed out.')), 20000)),
      ]);

    const bustQ = isManualRefresh ? `&_t=${Date.now()}` : '';
    try {
      let res: any;
      if (validUuidTarget) {
        try {
          res = await fetchWithTimeout(
            `/api/v1/canteen/requests?limit=100&studentId=${encodeURIComponent(validUuidTarget)}${bustQ}`
          );
        } catch (scopedErr: any) {
          if (scopedErr?.status >= 500) {
            res = await fetchWithTimeout(
              `/api/v1/canteen/requests?studentId=${encodeURIComponent(validUuidTarget)}${bustQ}`
            );
          } else if (scopedErr?.status === 400 || scopedErr?.status === 403 || scopedErr?.status === 404) {
            res = await fetchWithTimeout(`/api/v1/canteen/requests${isManualRefresh ? `?_t=${Date.now()}` : ''}`);
          } else {
            throw scopedErr;
          }
        }
      } else {
        try {
          res = await fetchWithTimeout(`/api/v1/canteen/requests?limit=100${bustQ}`);
        } catch (listErr: any) {
          if (listErr?.status >= 500) {
            res = await fetchWithTimeout(`/api/v1/canteen/requests${isManualRefresh ? `?_t=${Date.now()}` : ''}`);
          } else {
            throw listErr;
          }
        }
      }

      if (reqSeq !== canteenReqSeqRef.current) return;
      const rows = extractRows(res);
      const filtered = candidateIds.length > 0
        ? rows.filter((d: any) => {
          const sid = d.studentId ?? d.student?.id;
          return sid === undefined || sid === null || candidateIds.includes(String(sid));
        })
        : [...rows];
      // If activeStudent ID mismatch filtered out valid server-scoped rows, fall back to server rows so parent always sees history
      const list = filtered.length > 0 ? filtered : (rows.length > 0 && validUuidTarget ? [...rows] : filtered);
      list.sort((a: any, b: any) => new Date(b.createdAt || b.timestamp || b.date || 0).getTime() - new Date(a.createdAt || a.timestamp || a.date || 0).getTime());
      setCanteenRequests(list);
      if (isManualRefresh) {
        showToastRef.current?.('Canteen history updated');
      }
    } catch (err: any) {
      if (reqSeq !== canteenReqSeqRef.current) return;
      console.warn('StudentPortal canteen requests err:', err);
      const msg = err?.message || 'Failed to load canteen requests.';
      setCanteenError(msg);
      if (isManualRefresh) {
        showToastRef.current?.(msg);
      }
    } finally {
      if (reqSeq === canteenReqSeqRef.current) {
        setCanteenLoading(false);
        setCanteenRefreshing(false);
      }
    }
  }, [activeStudent?.id, activeStudent?.studentId]);

  useEffect(() => {
    setCanteenRequests([]);
  }, [activeStudent?.id, activeStudent?.studentId]);

  useEffect(() => {
    fetchCanteenRequests(false);
    if (activeAllModule === 'Canteen') {
      const t = setInterval(() => fetchCanteenRequests(false), 10000);
      return () => clearInterval(t);
    }
  }, [fetchCanteenRequests, refreshTick, activeAllModule]);

  // Hook 10: Fetch Assessments / Grades (connected to backend matching web Performance.jsx)
  useEffect(() => {
    const classId = activeStudent?.classId || activeStudent?.class?.id;
    const studentId = activeStudent?.id;
    if (!studentId && !classId) return;

    apiFetch(`/api/v1/assessments?limit=100${classId ? `&classId=${classId}` : ''}`)
      .then(async (res: any) => {
        const rows = res?.data || (Array.isArray(res) ? res : []);
        const list = rows.filter((d: any) => !classId || d.classId === classId || !d.classId);

        // Fetch student-specific grade from /api/v1/assessments/:id/grades/:studentId if available
        const withGrades = await Promise.all(
          list.map(async (a: any) => {
            if (studentId && (a.grades?.[studentId] !== undefined || a.marks?.[studentId] !== undefined)) {
              return a;
            }
            if (studentId && a.id) {
              try {
                const gRes: any = await apiFetch(`/api/v1/assessments/${a.id}/grades/${studentId}`);
                const gData = gRes?.data ?? gRes;
                if (gData && (gData.isAbsent || gData.isExempt)) {
                  return {
                    ...a,
                    absent: { ...(a.absent || {}), [studentId]: Boolean(gData.isAbsent) },
                    exempt: { ...(a.exempt || {}), [studentId]: Boolean(gData.isExempt) },
                  };
                }
                if (gData && gData.marksObtained !== undefined && gData.marksObtained !== null && gData.marksObtained !== '') {
                  return {
                    ...a,
                    grades: { ...(a.grades || {}), [studentId]: gData.marksObtained },
                    marks: { ...(a.marks || {}), [studentId]: gData.marksObtained },
                  };
                }
              } catch (e) { }
            }
            return a;
          })
        );
        withGrades.sort((a: any, b: any) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
        setAssessmentsList(withGrades);
      })
      .catch((err: any) => {
        console.warn('Assessments fetch error:', err);
        setAssessmentsList([]);
      });
    if (activeStudent?.id && (activeAllModule === 'Performance' || activeBottomTab === 'Dashboard')) {
      apiFetch('/api/v1/parents/me/children')
        .then((res: any) => {
          const list = flattenChildRows(res);
          if (list.length > 0) setChildren(list);
        })
        .catch(() => {
          apiFetch(`/api/v1/students/${activeStudent.id}`)
            .then((sRes: any) => {
              const updated = sRes?.data ?? sRes;
              if (updated?.id) {
                setChildren(prev => prev.map(c => (c.id === updated.id ? { ...c, ...updated } : c)));
              }
            })
            .catch(() => { });
        });
    }
  }, [activeStudent?.id, activeStudent?.classId, activeStudent?.class?.id, refreshTick, activeAllModule, activeBottomTab]);

  // Hook 10b: Fetch Published Report Cards (connected to backend matching web Parent/Grades.jsx)
  const reportStudentId =
    activeStudent?.id ||
    activeStudent?.studentId ||
    userProfile?.studentProfile?.id ||
    userProfile?.linkedStudentId ||
    userProfile?.studentId ||
    (currentUser as any)?.studentProfile?.id ||
    (currentUser as any)?.linkedStudentId ||
    (currentUser as any)?.studentId ||
    '';
  const [reportCards, setReportCards] = useState<any[]>([]);
  const [reportCardsLoading, setReportCardsLoading] = useState<boolean>(false);
  const [reportCardsError, setReportCardsError] = useState<string | null>(null);
  const [availableReportExams, setAvailableReportExams] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedReportExamId, setSelectedReportExamId] = useState<string>('');
  const [defaultReportTemplate, setDefaultReportTemplate] = useState<any | null>(null);
  const [downloadingReportId, setDownloadingReportId] = useState<string | null>(null);

  useEffect(() => {
    apiFetch('/api/v1/report-card-templates/report_card')
      .then((res: any) => {
        const cfg = res?.data?.config || res?.data;
        if (cfg) setDefaultReportTemplate(cfg);
      })
      .catch(() => { });
  }, [refreshTick]);

  useEffect(() => {
    setAvailableReportExams([]);
  }, [reportStudentId]);

  useEffect(() => {
    setSelectedReportCard(null);
    setSelectedReportExamId('');
  }, [reportStudentId, activeAllModule]);

  useEffect(() => {
    if (!reportStudentId) {
      setReportCards([]);
      setAvailableReportExams([]);
      setReportCardsLoading(false);
      setReportCardsError(null);
      return;
    }
    let cancelled = false;
    setReportCardsLoading(true);
    setReportCardsError(null);
    const examParam = selectedReportExamId ? `&examId=${encodeURIComponent(selectedReportExamId)}` : '';
    apiFetch(`/api/v1/report-cards/student/${encodeURIComponent(String(reportStudentId))}?limit=50${examParam}`)
      .then((res: any) => {
        if (cancelled) return;
        const rawList = Array.isArray(res?.data)
          ? res.data
          : Array.isArray(res?.data?.reportCards)
            ? res.data.reportCards
            : extractRows(res);
        const adapted = rawList.map((dto: any) => {
          const studentFull = dto.student ? `${dto.student.firstName || ''} ${dto.student.lastName || ''}`.trim() : '';
          return {
            ...dto,
            id: dto.id,
            studentName: studentFull || dto.marksData?.studentName || dto.studentName || activeStudent?.name || '',
            className: dto.className || dto.marksData?.className || dto.student?.className || activeStudent?.gradeClass || '',
            examId: dto.examId || dto.examination?.id || dto.marksData?.examId || '',
            examName: dto.title || dto.examName || dto.examination?.name || dto.marksData?.examName || 'Term Report Card',
            marks: dto.marksData?.marks || dto.marks || {},
            marksBreakdown: dto.marksData?.marksBreakdown || dto.marksBreakdown || [],
            totalObtained: dto.grades?.totalObtained ?? dto.marksData?.totalObtained ?? dto.totalObtained ?? 0,
            totalMax: dto.grades?.totalMax ?? dto.grades?.totalMaxMarks ?? dto.marksData?.totalMax ?? dto.totalMax ?? 0,
            percentage: dto.grades?.percentage ?? dto.marksData?.percentage ?? dto.percentage ?? 0,
            overallGrade: dto.grades?.overallGrade || dto.marksData?.overallGrade || dto.overallGrade || null,
            publishedAt: dto.publishedAt || null,
            publishedBy: dto.marksData?.publishedBy || dto.publishedBy || '',
            reportTemplate: dto.templateConfigSnapshot || dto.marksData?.reportTemplate || dto.reportTemplate || null,
            attendanceSummary: dto.attendanceSummary || null,
            admissionNumber:
              dto.student?.admissionNumber ||
              dto.marksData?.admissionNumber ||
              dto.admissionNumber ||
              activeStudent?.admissionNumber ||
              activeStudent?.admissionNo ||
              '',
            dateOfBirth:
              dto.dateOfBirth ||
              dto.marksData?.dateOfBirth ||
              dto.student?.dateOfBirth ||
              dto.student?.dob ||
              activeStudent?.dob ||
              '',
            parentName:
              dto.parentName ||
              dto.marksData?.parentName ||
              dto.student?.parentName ||
              activeStudent?.parentName ||
              userProfile?.parentProfile?.name ||
              userProfile?.name ||
              '',
            academicYear: dto.marksData?.academicYear || dto.academicYear || '',
            remarks: String(dto.remarks || dto.teacherRemarks || dto.classTeacherRemarks || dto.marksData?.remarks || dto.marksData?.teacherRemarks || '').trim(),
          };
        });
        adapted.sort((a: any, b: any) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime());
        setReportCards(adapted);
        if (!selectedReportExamId) {
          const examsMap = new Map<string, string>();
          adapted.forEach((r: any) => {
            if (r.examId && r.examName) {
              examsMap.set(String(r.examId), String(r.examName));
            }
          });
          setAvailableReportExams(Array.from(examsMap.entries()).map(([id, name]) => ({ id, name })));
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          console.warn('Report cards fetch error:', err);
          setReportCardsError(err?.message || 'Failed to load published report cards.');
        }
      })
      .finally(() => {
        if (!cancelled) setReportCardsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reportStudentId, selectedReportExamId, refreshTick, activeAllModule]);

  // Hook 11: Messages / Chats (Full Web Parity with src/pages/Parent/Chat.jsx)
  const teachersListRef = useRef<any[]>([]);
  teachersListRef.current = teachersList;
  const conversationsCountRef = useRef<number>(0);
  conversationsCountRef.current = conversations.length;
  const channelsCountRef = useRef<number>(0);
  channelsCountRef.current = channels.length;

  const fetchConversations = useCallback(async (targetStudentId: string, opts?: { silent?: boolean }) => {
    const silent = Boolean(opts?.silent);
    if (!targetStudentId) {
      if (!silent) {
        setConversations([]);
        setActiveConversation(null);
        setLoadingConversations(false);
      }
      return;
    }

    if (!silent) setLoadingConversations(true);
    try {
      const res: any = await apiFetch('/api/v1/chats/rooms?limit=100');
      const allRooms = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      let studentRooms = allRooms.filter((r: any) => r.studentId === targetStudentId);

      // If no room exists yet, attempt auto-resolution with class teacher
      if (studentRooms.length === 0) {
        try {
          const resolvedRes: any = await apiFetch('/api/v1/chats/rooms/resolve', {
            method: 'POST',
            body: JSON.stringify({ studentId: targetStudentId }),
          });
          const resolved = resolvedRes?.data || resolvedRes;
          if (resolved?.id) {
            studentRooms = [resolved];
          }
        } catch { }
      }

      const formatted = studentRooms.map((room: any) => ({
        id: room.id,
        roomId: room.id,
        teacherId: room.teacherId,
        teacherName: room.teacherName || 'Teacher',
        teacherEmail: room.teacherEmail,
        teacherPhone: room.teacherPhone,
        role: 'Teacher',
        unreadCount: room.unreadCountParent ?? room.unreadCount_parent ?? 0,
        otherUnreadCount: room.unreadCountTeacher ?? room.unreadCount_teacher ?? 0,
        lastMessage: room.lastMessage,
        lastMessageTime: room.lastMessageTime,
        studentId: room.studentId,
        studentName: room.studentName,
        rawRoom: room,
        avatar: (room.teacherName || 'T').charAt(0).toUpperCase(),
        color: '#B07FA8',
      }));

      // Append any teacher from teachersList who doesn't have a room yet
      teachersListRef.current.forEach((t: any) => {
        if (t.id && !formatted.some((c: any) => c.teacherId === t.id)) {
          formatted.push({
            id: `temp_${t.id}`,
            roomId: null,
            teacherId: t.id,
            teacherName: t.name || 'Teacher',
            role: t.role || 'Teacher',
            unreadCount: 0,
            otherUnreadCount: 0,
            lastMessage: null,
            lastMessageTime: null,
            studentId: targetStudentId,
            studentName: activeStudent?.name,
            avatar: (t.name || 'T').charAt(0).toUpperCase(),
            color: t.color || '#B07FA8',
          });
        }
      });

      // Sort by lastMessageTime descending, then by name
      formatted.sort((a: any, b: any) => {
        if (a.lastMessageTime && b.lastMessageTime) {
          return new Date(b.lastMessageTime).getTime() - new Date(a.lastMessageTime).getTime();
        }
        if (a.lastMessageTime) return -1;
        if (b.lastMessageTime) return 1;
        return (a.teacherName || '').localeCompare(b.teacherName || '');
      });

      setConversations(formatted);
      setChats(studentRooms);

      setActiveConversation((prev: any) => {
        if (!prev) return null;
        const match = formatted.find((c: any) => (c.roomId && c.roomId === prev.roomId) || (c.teacherId && c.teacherId === prev.teacherId));
        if (!match) return null;
        return match.roomId === prev.roomId && match.lastMessage === prev.lastMessage && match.unreadCount === prev.unreadCount
          ? prev
          : match;
      });
    } catch (err: any) {
      if (!silent) {
        console.warn('Error fetching conversations:', err);
        setConversations([]);
        setActiveConversation(null);
      }
    } finally {
      if (!silent) setLoadingConversations(false);
    }
  }, [activeStudent?.name]);

  const fetchChannels = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = Boolean(opts?.silent);
    if (!silent) setLoadingChannels(true);
    try {
      const res: any = await apiFetch('/api/v1/chats/channels?limit=50');
      const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      setChannels(list);
    } catch (err: any) {
      if (!silent) {
        console.warn('Error fetching channels:', err);
        setChannels([]);
      }
    } finally {
      if (!silent) setLoadingChannels(false);
    }
  }, []);

  const roomMessagesCacheRef = useRef<Record<string, any[]>>({});
  const loadRoomMessages = useCallback(async (roomId: string, opts?: { silent?: boolean }) => {
    const silent = Boolean(opts?.silent);
    if (!silent) {
      setEditingMessage(null);
      setDeleteModal({ isOpen: false, msg: null, isMe: false });
      setActiveActionMsgId(null);
    }
    if (!roomId) {
      if (!silent) setChatMessages([]);
      return;
    }
    const cached = roomMessagesCacheRef.current[roomId];
    if (!silent) {
      if (cached && cached.length > 0) {
        setChatMessages(cached);
      } else {
        setLoadingMessages(true);
      }
    }
    try {
      const res: any = await apiFetch(`/api/v1/chats/rooms/${roomId}/messages?limit=50&sort=createdAt&order=desc`);
      const msgs = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      const mapped = msgs
        .map(mapChatMessageRow)
        .sort((a: any, b: any) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
      roomMessagesCacheRef.current[roomId] = mapped;
      setChatMessages(prev => {
        if (
          prev.length === mapped.length &&
          prev[prev.length - 1]?.id === mapped[mapped.length - 1]?.id &&
          prev[prev.length - 1]?.text === mapped[mapped.length - 1]?.text &&
          prev[prev.length - 1]?.editedAt === mapped[mapped.length - 1]?.editedAt
        ) {
          return prev;
        }
        return mapped;
      });

      // Mark room read (backend uses PATCH /read)
      setConversations(prev => prev.map(c => c.roomId === roomId ? { ...c, unreadCount: 0 } : c));
      apiFetch(`/api/v1/chats/rooms/${roomId}/read`, { method: 'PATCH' }).catch(() => { });
    } catch (err: any) {
      if (!silent) {
        console.warn('Error loading chat messages:', err);
        setChatMessages([]);
      }
    } finally {
      if (!silent) {
        setLoadingMessages(false);
        setTimeout(() => {
          messagesScrollRef.current?.scrollToEnd({ animated: true });
        }, 100);
      }
    }
  }, []);

  const loadChannelPosts = useCallback(async (channelId: string, opts?: { silent?: boolean }) => {
    const silent = Boolean(opts?.silent);
    if (!channelId) {
      if (!silent) setChannelPosts([]);
      return;
    }
    if (!silent) setLoadingMessages(true);
    try {
      const res: any = await apiFetch(`/api/v1/chats/channels/${channelId}/posts?limit=100`);
      const posts = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      setChannelPosts(prev => {
        if (silent && prev.length === posts.length && prev[prev.length - 1]?.id === posts[posts.length - 1]?.id) {
          return prev;
        }
        return posts;
      });
    } catch (err: any) {
      if (!silent) {
        console.warn('Error loading channel posts:', err);
        setChannelPosts([]);
      }
    } finally {
      if (!silent) {
        setLoadingMessages(false);
        setTimeout(() => {
          messagesScrollRef.current?.scrollToEnd({ animated: true });
        }, 100);
      }
    }
  }, []);

  // Sync Student Lifecycle + refresh when Messages tab opens
  const handleRefreshMessages = useCallback(async () => {
    if (messagesRefreshing) return;
    const sid = activeStudent?.studentId || activeStudent?.id;
    setMessagesRefreshing(true);
    try {
      const tasks: Promise<any>[] = [];
      if (sid) tasks.push(fetchConversations(sid, { silent: true }));
      tasks.push(fetchChannels({ silent: true }));
      if (chatSubTab === 'dms' && activeConversation?.roomId) {
        tasks.push(loadRoomMessages(activeConversation.roomId, { silent: true }));
      } else if (chatSubTab === 'channels' && activeChannel?.id) {
        tasks.push(loadChannelPosts(activeChannel.id, { silent: true }));
      }
      await Promise.all(tasks);
    } finally {
      setMessagesRefreshing(false);
    }
  }, [
    messagesRefreshing,
    activeStudent?.studentId,
    activeStudent?.id,
    fetchConversations,
    fetchChannels,
    chatSubTab,
    activeConversation?.roomId,
    activeChannel?.id,
    loadRoomMessages,
    loadChannelPosts,
  ]);

  useEffect(() => {
    const sid = activeStudent?.studentId || activeStudent?.id;
    if (!sid) return;
    fetchConversations(sid, { silent: conversationsCountRef.current > 0 && activeBottomTab === 'Messages' });
    fetchChannels({ silent: channelsCountRef.current > 0 && activeBottomTab === 'Messages' });
  }, [activeStudent?.id, activeStudent?.studentId, fetchConversations, fetchChannels, refreshTick, activeBottomTab]);

  // Sync Active Chat selection
  useEffect(() => {
    if (chatSubTab === 'dms') {
      if (activeConversation?.roomId) {
        setActiveChat(activeConversation.rawRoom || { id: activeConversation.roomId });
        loadRoomMessages(activeConversation.roomId);
      } else {
        setChatMessages([]);
      }
    } else if (chatSubTab === 'channels') {
      if (activeChannel?.id) {
        loadChannelPosts(activeChannel.id);
      } else {
        setChannelPosts([]);
      }
    }
  }, [chatSubTab, activeConversation?.roomId, activeChannel?.id, loadRoomMessages, loadChannelPosts]);

  // Live polling for Messages tab (1:1 parity with Web Chat.jsx)
  useEffect(() => {
    if (activeBottomTab !== 'Messages' || activeAllModule) return;
    const sid = activeStudent?.studentId || activeStudent?.id;
    const msgTimer = setInterval(() => {
      if (chatSubTab === 'dms' && activeConversation?.roomId) {
        loadRoomMessages(activeConversation.roomId, { silent: true });
      } else if (chatSubTab === 'channels' && activeChannel?.id) {
        loadChannelPosts(activeChannel.id, { silent: true });
      }
    }, 3000);
    const listTimer = sid
      ? setInterval(() => {
        fetchConversations(sid, { silent: true });
        fetchChannels({ silent: true });
      }, 6000)
      : null;
    return () => {
      clearInterval(msgTimer);
      if (listTimer) clearInterval(listTimer);
    };
  }, [activeBottomTab, activeAllModule, chatSubTab, activeConversation?.roomId, activeChannel?.id, activeStudent?.id, activeStudent?.studentId, loadRoomMessages, loadChannelPosts, fetchConversations, fetchChannels]);

  // Hook 12: Fetch Calendar Events (connected to backend)
  useEffect(() => {
    let unsub = () => { };
    apiFetch('/api/v1/calendar/events?limit=500')
      .then((res: any) => {
        const rows = toArr(res);
        setCalendarEvents(rows);
      })
      .catch((err: any) => console.warn('Backend StudentPortal calendar err:', err));

    return () => unsub();
  }, [schoolId, refreshTick]);

  // =========================================================================
  // CALCULATED METRICS
  // =========================================================================
  const attendanceStats = useMemo(() => {
    if (attendanceCumulativeStat && attendanceCumulativeStat.total > 0) {
      const { total, present, absent, late } = attendanceCumulativeStat;
      const percentage =
        attendanceCumulativeStat.percentage !== undefined
          ? attendanceCumulativeStat.percentage
          : (total > 0 ? Math.round(((present + late) / total) * 100) : 0);
      return { total, present, absent, late, percentage };
    }

    let present = 0;
    let absent = 0;
    let late = 0;
    attendanceRecords.forEach(rec => {
      const s = String(rec.status || '').toLowerCase();
      if (s === 'present') present++;
      else if (s === 'absent') absent++;
      else if (s === 'late') late++;
    });
    const total = present + absent + late;
    const percentage = total > 0 ? Math.round(((present + late) / total) * 100) : 0;
    return { total, present, absent, late, percentage };
  }, [attendanceCumulativeStat, attendanceRecords]);

  // Hook 11: Fetch Digital Resources (1:1 Web ParentResources.jsx via /student/:studentId)
  const fetchStudentResourcesList = useCallback(async (targetId: string, isManualRefresh = false) => {
    const cleanTarget = String(targetId || '').trim();
    if (!cleanTarget) {
      setStudentResources([]);
      setStudentResourcesLoading(false);
      setStudentResourcesRefreshing(false);
      setStudentResourcesError(null);
      return;
    }
    const reqSeq = ++resourcesReqSeqRef.current;
    if (isManualRefresh) {
      setStudentResourcesRefreshing(true);
    } else {
      setStudentResourcesLoading(true);
    }
    setStudentResourcesError(null);
    const bust = isManualRefresh ? `&_t=${Date.now()}` : '';
    try {
      let all: any[] = [];
      let page = 1;
      let totalPages = 1;
      do {
        const res: any = await Promise.race([
          apiFetch(
            `/api/v1/academic-resources/student/${encodeURIComponent(cleanTarget)}?page=${page}&limit=100${bust}`
          ),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Resources request timed out.')), 20000)),
        ]);
        const rows = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        all = all.concat(rows);
        totalPages = Number(res?.pagination?.totalPages || 1);
        page += 1;
      } while (page <= totalPages && page <= 20);
      if (reqSeq !== resourcesReqSeqRef.current) return;
      all.sort((a: any, b: any) => {
        const ta = new Date(a?.createdAt || a?.date || 0).getTime() || 0;
        const tb = new Date(b?.createdAt || b?.date || 0).getTime() || 0;
        return tb - ta;
      });
      setStudentResources(all);
      if (isManualRefresh) {
        showToastRef.current?.('Resources updated');
      }
    } catch (err: any) {
      if (reqSeq !== resourcesReqSeqRef.current) return;
      console.warn('StudentPortal resources fetch err:', err);
      const msg = err?.message || 'Failed to load resources.';
      setStudentResourcesError(msg);
      if (!isManualRefresh) setStudentResources([]);
      if (isManualRefresh) {
        showToastRef.current?.(msg);
      }
    } finally {
      if (reqSeq === resourcesReqSeqRef.current) {
        setStudentResourcesLoading(false);
        setStudentResourcesRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const targetSid = String(reportStudentId || activeStudent?.id || activeStudent?.studentId || '').trim();
    if (!targetSid) {
      setStudentResources([]);
      setStudentResourcesLoading(false);
      setStudentResourcesRefreshing(false);
      setStudentResourcesError(null);
      return;
    }
    fetchStudentResourcesList(targetSid, false);
  }, [reportStudentId, activeStudent?.id, activeStudent?.studentId, schoolId, refreshTick, activeAllModule, fetchStudentResourcesList]);

  // Hook 13: Fetch Timetables & School Period Template (1:1 Web ParentTimetable.jsx with sectionId)
  useEffect(() => {
    let cancelled = false;
    const cid = activeStudent?.classId || activeStudent?.class?.id || '';
    const secId = activeStudent?.sectionId || activeStudent?.section?.id || '';
    const ttKey = cid ? (secId ? `${cid}__${secId}` : String(cid)) : '';

    const loadTimetable = async () => {
      if (cid) setTimetableLoading(true);
      try {
        const classUrl = cid
          ? `/api/v1/timetables/classes/${encodeURIComponent(String(cid))}${secId ? `?sectionId=${encodeURIComponent(String(secId))}` : ''}`
          : null;
        const [ttRes, tplRes]: any[] = await Promise.all([
          classUrl ? apiFetch(classUrl).catch(() => null) : Promise.resolve(null),
          apiFetch('/api/v1/timetables/template').catch(() => null),
        ]);
        if (cancelled) return;

        if (ttRes?.data?.schedule && ttKey) {
          setDynamicTimetables(prev => ({ ...prev, [ttKey]: ttRes.data.schedule }));
          // Only read explicit template object if backend included one; never treat ttRes.data.periods as the period template.
          const rawExplicitTpl = ttRes.data?.template?.slots || ttRes.data?.template;
          if (rawExplicitTpl) {
            const explicitTpl = normalizePeriodTemplate(Array.isArray(rawExplicitTpl) ? rawExplicitTpl : rawExplicitTpl?.slots);
            if (explicitTpl.length) {
              setTimetableTemplates(prev => ({ ...prev, [ttKey]: explicitTpl }));
            }
          }
        }

        const tplData = tplRes?.data?.data ?? tplRes?.data ?? tplRes;
        const normalizedTpl = normalizePeriodTemplate(
          Array.isArray(tplData) ? tplData : tplData?.slots || tplData?.periods || tplData?.template
        );
        const foundTpl = normalizedTpl.length ? normalizedTpl : findPeriodTemplate(tplData);
        if (foundTpl.length) {
          setTimetableTemplates(prev => ({ ...prev, __global: foundTpl }));
        }
      } catch (err: any) {
        if (!cancelled) console.warn('StudentPortal timetable load err:', err);
      } finally {
        if (!cancelled) setTimetableLoading(false);
      }
    };

    loadTimetable();
    return () => { cancelled = true; };
  }, [schoolId, activeStudent?.classId, activeStudent?.class?.id, activeStudent?.sectionId, activeStudent?.section?.id, refreshTick, activeAllModule]);

  // Hook 14: Fetch Student Transport (Web Source of Truth: src/pages/Parent/ParentTransport.jsx & Screenshot)
  // keep showToast in a ref: it is a prop (new identity on re-render) and must not retrigger the fetch effect
  const showToastRef = useRef(showToast);
  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);
  const fetchMyTransport = useCallback(async (isManualRefresh = false) => {
    const reqSeq = ++transportReqSeqRef.current;
    const rawTargetId = activeStudent?.id || activeStudent?.studentId || reportStudentId;
    const validUuidTarget = isUuidSP(rawTargetId) ? String(rawTargetId) : '';
    if (isManualRefresh) {
      setTransportRefreshing(true);
    } else if (!transportHasItemsRef.current) {
      setTransportLoading(true);
    }
    setTransportError(null);
    try {
      const fetchWithTimeout = (url: string) =>
        Promise.race([
          apiFetch(url),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Transport request timed out. Please try again.')), 20000)),
        ]);

      const bustQ = isManualRefresh ? `_t=${Date.now()}` : '';
      let res: any;
      if (validUuidTarget) {
        try {
          const sep = bustQ ? `&${bustQ}` : '';
          res = await fetchWithTimeout(`/api/v1/transport/my-transport?studentId=${encodeURIComponent(validUuidTarget)}${sep}`);
        } catch (scopedErr: any) {
          // If scoped studentId was rejected (e.g. parent/student mismatch or stale ID), retry unscoped self-service endpoint
          if (scopedErr?.status === 400 || scopedErr?.status === 403 || scopedErr?.status === 404) {
            res = await fetchWithTimeout(bustQ ? `/api/v1/transport/my-transport?${bustQ}` : '/api/v1/transport/my-transport');
          } else {
            throw scopedErr;
          }
        }
      } else {
        res = await fetchWithTimeout(bustQ ? `/api/v1/transport/my-transport?${bustQ}` : '/api/v1/transport/my-transport');
      }

      if (reqSeq !== transportReqSeqRef.current) return;
      const payload = res?.data ?? res;
      const rows = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.items)
          ? payload.items
          : Array.isArray(payload?.records)
            ? payload.records
            : Array.isArray(payload?.transport)
              ? payload.transport
              : payload && typeof payload === 'object' && (payload.studentId || payload.routeName || payload.busNumber || payload.assigned !== undefined)
                ? [payload]
                : [];
      transportHasItemsRef.current = rows.length > 0;
      setTransportItems(rows);
      if (isManualRefresh) {
        showToastRef.current?.('Transport details updated');
      }
    } catch (err: any) {
      if (reqSeq !== transportReqSeqRef.current) return;
      console.warn('StudentPortal transport fetch err:', err);
      const msg = err?.message || 'Failed to load transport details.';
      setTransportError(msg);
      if (!transportHasItemsRef.current) setTransportItems([]);
      if (isManualRefresh) {
        showToastRef.current?.(msg);
      }
    } finally {
      if (reqSeq === transportReqSeqRef.current) {
        setTransportLoading(false);
        setTransportRefreshing(false);
      }
    }
  }, [activeStudent?.id, activeStudent?.studentId, reportStudentId]);

  useEffect(() => {
    fetchMyTransport();
  }, [fetchMyTransport, refreshTick, activeAllModule]);

  const feeStats = useMemo(() => {
    const live = invoicesList.filter(i => String(i.status || '').toLowerCase() !== 'cancelled');
    const today = new Date().toISOString().slice(0, 10);
    const isPaid = (i: any) => String(i.status || '').toLowerCase() === 'paid';
    const unpaid = live.filter(i => !isPaid(i));
    const overdue = unpaid.filter(
      i => Boolean(i.isOverdue) || (i.dueDate && String(i.dueDate).slice(0, 10) < today)
    );

    const totalInvoiced = live.reduce((t, i) => t + (Number(i.amount) || 0), 0);
    const totalConcession = live.reduce((t, i) => t + getInvoiceConcession(i), 0);
    const paid = live.reduce((t, i) => {
      if (isPaid(i)) {
        const net = Math.max(0, (Number(i.amount) || 0) - getInvoiceConcession(i));
        return t + net;
      }
      const partialPaid = Number(i.paidAmount ?? i.customData?.paidAmount ?? 0) || 0;
      return t + partialPaid;
    }, 0);
    const pending = unpaid.reduce((t, i) => t + getInvoiceBalance(i), 0);
    const unpaidCount = unpaid.length;
    const overdueCount = overdue.length;
    const overdueAmount = overdue.reduce((t, i) => t + getInvoiceBalance(i), 0);

    let earliestDueDate: string | null = null;
    let earliestDueObj: Date | null = null;
    unpaid.forEach(inv => {
      const rawDue = inv.dueDate;
      if (rawDue) {
        const due = new Date(rawDue.includes('T') ? rawDue : `${rawDue}T23:59:59`);
        if (!isNaN(due.getTime())) {
          if (!earliestDueObj || due < earliestDueObj) {
            earliestDueObj = due;
          }
        }
      }
    });

    if (earliestDueObj) {
      const d = (earliestDueObj as Date).getDate().toString().padStart(2, '0');
      const m = ((earliestDueObj as Date).getMonth() + 1).toString().padStart(2, '0');
      const y = (earliestDueObj as Date).getFullYear();
      earliestDueDate = `${d}/${m}/${y}`;
    }

    return { totalInvoiced, totalConcession, paid, pending, unpaidCount, overdueCount, overdueAmount, earliestDueDate };
  }, [invoicesList]);

  // Helper: Check whether an invoice matches the selected category filter
  const matchesFeeCategory = useCallback((inv: any, selectedCategory: string): boolean => {
    if (!selectedCategory || selectedCategory === 'All categories') return true;
    const target = selectedCategory.trim().toLowerCase();
    const targetBase = target.replace(/\s+fees?$/i, '').trim();

    const rawCandidates = [
      inv?.category,
      inv?.feeCategory,
      inv?.customData?.category,
      inv?.customData?.feeCategory,
      inv?.feeStructure?.category,
      inv?.feeStructure?.customData?.category,
      inv?.collectionPeriod?.name,
      inv?.feeName,
      inv?.name,
      inv?.feeStructure?.name,
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map(v => v.trim().toLowerCase());

    if (rawCandidates.length === 0) return false;

    // Exact Roman-numeral term checks so 'Term I' never falsely matches 'Term II' or 'Term III'
    if (target === 'term i') {
      return rawCandidates.some(
        c => /\bterm[\s\-_]*(i|1)\b/i.test(c) && !/\bterm[\s\-_]*(ii|iii|2|3)\b/i.test(c)
      );
    }
    if (target === 'term ii') {
      return rawCandidates.some(
        c => /\bterm[\s\-_]*(ii|2)\b/i.test(c) && !/\bterm[\s\-_]*(iii|3)\b/i.test(c)
      );
    }
    if (target === 'term iii') {
      return rawCandidates.some(c => /\bterm[\s\-_]*(iii|3)\b/i.test(c));
    }

    const escapedBase = targetBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundaryRe = targetBase.length >= 3 ? new RegExp(`\\b${escapedBase}s?\\b`, 'i') : null;

    return rawCandidates.some(c => {
      const cBase = c.replace(/\s+fees?$/i, '').trim();
      if (c === target || cBase === targetBase) return true;
      if (boundaryRe && boundaryRe.test(c)) return true;
      return false;
    });
  }, []);

  // Category dropdown options matching Web Portal + any additional dynamic categories
  const feeCategoryOptions = useMemo(() => {
    const baseOptions = ['All categories', 'Book Fee', 'Hostel', 'Transport', 'Term I', 'Term II', 'Term III'];
    const extras: string[] = [];
    const seenLower = new Set(baseOptions.map(o => o.toLowerCase()));

    invoicesList.forEach(inv => {
      const matchesExistingBase = baseOptions.slice(1).some(opt => matchesFeeCategory(inv, opt));
      if (!matchesExistingBase) {
        const label = String(
          inv?.category ||
          inv?.feeCategory ||
          inv?.customData?.category ||
          inv?.collectionPeriod?.name ||
          inv?.feeName ||
          inv?.name ||
          ''
        ).trim();
        if (label && !seenLower.has(label.toLowerCase())) {
          seenLower.add(label.toLowerCase());
          extras.push(label);
        }
      }
    });

    return [...baseOptions, ...extras];
  }, [invoicesList, matchesFeeCategory]);

  // Filtered invoices for Invoice Log (All / Pending / Overdue / Paid + Category)
  const filteredInvoices = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return invoicesList.filter(inv => {
      const statusLower = String(inv?.status || '').toLowerCase();
      const isPaid = statusLower === 'paid';
      const isCancelled = statusLower === 'cancelled';
      const isOverdue =
        !isPaid &&
        !isCancelled &&
        (Boolean(inv?.isOverdue) || (Boolean(inv?.dueDate) && String(inv.dueDate).slice(0, 10) < today));

      if (feeStatusFilter === 'Paid' && !isPaid) return false;
      if (feeStatusFilter === 'Overdue' && !isOverdue) return false;
      if (feeStatusFilter === 'Pending' && (isPaid || isCancelled || isOverdue)) return false;

      if (!matchesFeeCategory(inv, feeCategoryFilter)) return false;
      return true;
    });
  }, [invoicesList, feeStatusFilter, feeCategoryFilter, matchesFeeCategory]);

  // Days between today and a due date (matching web Fees.jsx)
  const daysBetween = (dueDateStr?: string) => {
    if (!dueDateStr) return 0;
    const cleanDate = dueDateStr.split('T')[0];
    const parts = cleanDate.split('-');
    if (parts.length === 3) {
      const target = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    }
    return 0;
  };

  // Shared helper to save generated PDFs (invoice / ledger / report card) to the device Downloads folder.
  // It only saves: no share sheet and no auto-opened viewer. The user can tap "Open" afterwards.
  const saveAndOpenPdfFile = async (fileName: string, base64: string, label: string) => {
    if (Platform.OS !== 'android' || !ZunaFilePicker) {
      showToast(`Saving ${label} to the device is not supported here yet`);
      return;
    }
    if (Number(Platform.Version) < 29 && PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE) {
      try {
        const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE);
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          Alert.alert('Permission Required', 'Storage permission is required to download PDFs to your Downloads folder.');
          return;
        }
      } catch {
        Alert.alert('Permission Required', 'Could not request storage permission for Downloads.');
        return;
      }
    }

    if (typeof ZunaFilePicker.downloadFile !== 'function') {
      Alert.alert(
        'Rebuild Required',
        'Direct PDF download to Downloads requires reinstalling the latest Android app build.'
      );
      return;
    }

    await ZunaFilePicker.downloadFile(fileName, 'application/pdf', base64);
    showToast(`${label} saved to Downloads: ${fileName}`);
    Alert.alert(`${label} Downloaded`, `Saved directly to your phone's Downloads folder as ${fileName}.`, [
      { text: 'Done', style: 'cancel' },
      {
        text: 'Open PDF',
        onPress: () => {
          if (typeof ZunaFilePicker.openFile === 'function') {
            Promise.resolve(ZunaFilePicker.openFile(fileName, 'application/pdf')).catch(() => {
              showToast('Saved to Downloads folder. Open it from your Files or PDF viewer app.');
            });
          }
        },
      },
    ]);
  };

  const buildActiveStudentPdfMeta = () => ({
    name: activeStudent?.name || (userProfile?.role === 'Student' ? userProfile?.name : 'Student'),
    admissionNumber: activeStudent?.admissionNumber || activeStudent?.admissionNo || '-',
    className: activeStudent?.className || (activeStudent?.class ? String(activeStudent.class) : ''),
    sectionName: activeStudent?.sectionName || (activeStudent?.section ? String(activeStudent.section) : ''),
  });

  // 1:1 Web Parity Fee Invoice PDF Generator & Downloader
  const handleDownloadInvoice = async (invoice: any) => {
    try {
      setDownloadingInvoiceId(invoice.id);
      showToast('Generating invoice PDF...');

      const { fileName, base64 } = buildInvoicePdfString({
        schoolName: resolvedSchoolName || 'School',
        student: buildActiveStudentPdfMeta(),
        invoice,
      });

      await saveAndOpenPdfFile(fileName, base64, 'Invoice');
    } catch (err: any) {
      console.error('Error downloading invoice:', err);
      showToast(err?.message || 'Failed to download invoice PDF');
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  // 1:1 Web Parity Fee Ledger PDF Generator & Downloader
  const handleDownloadLedger = async () => {
    if (downloadingLedger) return;
    if (invoicesList.length === 0) {
      showToast('No fee invoices available to download ledger.');
      return;
    }
    try {
      setDownloadingLedger(true);
      showToast('Generating fee ledger PDF...');

      const { fileName, base64 } = buildLedgerPdfString({
        schoolName: resolvedSchoolName || 'School',
        student: buildActiveStudentPdfMeta(),
        invoices: invoicesList,
        summary: {
          totalInvoiced: feeStats.totalInvoiced,
          paid: feeStats.paid,
          pending: feeStats.pending,
          totalConcession: feeStats.totalConcession,
        },
      });

      await saveAndOpenPdfFile(fileName, base64, 'Fee Ledger');
    } catch (err: any) {
      console.error('Error downloading fee ledger:', err);
      showToast(err?.message || 'Failed to download fee ledger PDF');
    } finally {
      setDownloadingLedger(false);
    }
  };

  // Report card: unified Web-parity builder shared by the details modal and the PDF download
  const getReportCardDoc = (rc: any): ReportCardDocument => {
    const profileMeta = {
      name: resolvedSchoolName || 'School',
      address: schoolMeta.address || userProfile?.school?.address || '',
      phone: schoolMeta.phone || userProfile?.school?.phone || '',
      email: schoolMeta.email || userProfile?.school?.email || '',
      logoUrl: schoolMeta.logoUrl || userProfile?.school?.logoUrl || schoolBrandLogo || '',
    };
    return buildReportCardDocument(rc, defaultReportTemplate, profileMeta, attendanceStats);
  };

  const handleDownloadReportCard = async (rc: any) => {
    if (!rc || downloadingReportId) return;
    try {
      setDownloadingReportId(String(rc.id));
      showToast('Generating report card PDF...');
      const doc = getReportCardDoc(rc);
      const base64 = buildReportCardPdfBase64(doc);
      const safe = (v: any) => String(v || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const fileName = `${safe(rc.studentName) || 'Student'}_${safe(rc.examName) || 'ReportCard'}_report_card.pdf`;
      await saveAndOpenPdfFile(fileName, base64, 'Report card');
    } catch (err: any) {
      console.error('Error downloading report card:', err);
      showToast(err?.message || 'Failed to download report card');
    } finally {
      setDownloadingReportId(null);
    }
  };

  // =========================================================================
  // USER ACTIONS WITH REAL FIRESTORE PERSISTENCE
  // =========================================================================

  // Action: Pick Supporting Document for Leave
  const handlePickLeaveDoc = async () => {
    if (Platform.OS === 'android' && ZunaFilePicker && typeof ZunaFilePicker.pickFile === 'function') {
      try {
        const res = await ZunaFilePicker.pickFile({ type: 'all' });
        if (res && res.name) {
          const sizeNum = Number(res.size);
          const sizeLabel = res.size && !Number.isNaN(sizeNum) && sizeNum > 0
            ? (sizeNum >= 1048576 ? `${(sizeNum / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(sizeNum / 1024))} KB`)
            : String(res.size || '');
          setLeaveSelectedFile({
            name: String(res.name),
            size: sizeLabel,
            url: res.url || undefined,
            uri: res.uri || res.path || undefined,
            type: res.mimeType || res.type || undefined,
          } as any);
          return;
        }
      } catch (err) { }
      return;
    }
    Alert.alert('Attachment unavailable', 'File selection is not available on this device.');
  };

  const STUDENT_LEAVE_OPTIONS = ['Sick Leave', 'Casual Leave', 'Medical Leave'];

  const handleOpenEditLeave = (leave: any) => {
    if (!leave || String(leave.status || 'Pending').toLowerCase() !== 'pending') return;
    const rawType = String(leave.leaveType || '').trim();
    const matched = STUDENT_LEAVE_OPTIONS.find(opt => opt.toLowerCase() === rawType.toLowerCase());
    setEditingLeave(leave);
    setLeaveForm({
      leaveType: matched || 'Others',
      customType: matched ? '' : rawType,
      startDate: String(leave.startDate || '').slice(0, 10),
      endDate: String(leave.endDate || '').slice(0, 10),
      reason: String(leave.reason || ''),
    });
    setLeaveSelectedFile(null);
    setShowApplyLeaveModal(true);
  };

  // Action: Apply For Leave
  const handleApplyLeaveSubmit = async () => {
    if (isSubmittingLeave) return;
    const sid = String(activeStudent?.studentId || activeStudent?.id || '');
    if (!sid) {
      Alert.alert('No Student Linked', 'Please link a student to your account first.');
      return;
    }
    if (!leaveForm.startDate || !leaveForm.endDate || !leaveForm.reason.trim()) {
      Alert.alert('Required Fields', 'Please select a Start Date, End Date, and provide a Reason.');
      return;
    }
    if (leaveForm.leaveType === 'Others' && !leaveForm.customType.trim()) {
      Alert.alert('Specify Leave Type', 'Please specify your custom leave type.');
      return;
    }

    const normIso = (dStr: string) => {
      const s = (dStr || '').trim().split('T')[0];
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
      return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
    };
    const startIso = normIso(leaveForm.startDate);
    const endIso = normIso(leaveForm.endDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) {
      Alert.alert('Invalid Date', 'Please select valid Start and End dates (YYYY-MM-DD).');
      return;
    }
    if (startIso < leaveMinDate) {
      Alert.alert('Invalid Date', 'Leave cannot be applied for a past date.');
      return;
    }
    if (startIso > endIso) {
      Alert.alert('Invalid Date Range', 'Start date cannot be after End date.');
      return;
    }

    setIsSubmittingLeave(true);
    try {
      let realDocUrl = leaveSelectedFile?.url && /^https?:\/\//i.test(leaveSelectedFile.url) ? leaveSelectedFile.url : '';
      if (!realDocUrl && leaveSelectedFile?.uri) {
        const uploaded = await uploadFile({
          uri: leaveSelectedFile.uri,
          name: leaveSelectedFile.name || 'supporting-document',
          type: (leaveSelectedFile as any).type,
        });
        realDocUrl = uploaded?.url || '';
      }

      const finalLeaveType =
        leaveForm.leaveType === 'Others'
          ? leaveForm.customType.trim() || 'Others'
          : leaveForm.leaveType;

      const leaveData: any = {
        leaveType: finalLeaveType,
        startDate: startIso,
        endDate: endIso,
        reason: leaveForm.reason.trim(),
        ...(realDocUrl && leaveSelectedFile ? {
          supportingDoc: {
            name: String(leaveSelectedFile.name || 'document').slice(0, 255),
            size: String(leaveSelectedFile.size || '').slice(0, 50),
            url: realDocUrl,
          },
        } : {}),
      };

      // connected to backend - Student leave request
      if (editingLeave?.id) {
        const res: any = await apiFetch(
          `/api/v1/students/${encodeURIComponent(sid)}/leaves/${encodeURIComponent(String(editingLeave.id))}`,
          {
            method: 'PATCH',
            body: JSON.stringify(leaveData),
          },
        );
        const updated = res?.data || res;
        if (updated?.id) {
          setLeavesList(prev => prev.map(p => (p.id === updated.id ? updated : p)));
        }
        setShowApplyLeaveModal(false);
        setEditingLeave(null);
        setLeaveSelectedFile(null);
        setLeaveForm({
          leaveType: 'Sick Leave',
          customType: '',
          startDate: '',
          endDate: '',
          reason: '',
        });
        fetchLeaves().catch(() => { });
        Alert.alert('Success', 'Leave request updated successfully!');
      } else {
        const res: any = await apiFetch(`/api/v1/students/${encodeURIComponent(sid)}/leaves`, {
          method: 'POST',
          body: JSON.stringify(leaveData),
        });
        const created = res?.data || res;
        if (created?.id) {
          setLeavesList(prev => (prev.some(p => p.id === created.id) ? prev : [created, ...prev]));
        }
        setShowApplyLeaveModal(false);
        setLeaveSelectedFile(null);
        setLeaveForm({
          leaveType: 'Sick Leave',
          customType: '',
          startDate: '',
          endDate: '',
          reason: '',
        });
        fetchLeaves().catch(() => { });
        Alert.alert('Success', 'Leave request submitted successfully!');
      }
    } catch (e: any) {
      const detailMsg = Array.isArray(e?.details)
        ? e.details.map((d: any) => d?.message).filter(Boolean).join('\n')
        : '';
      Alert.alert('Submission Error', detailMsg || e?.message || 'Could not save leave request.');
    } finally {
      setIsSubmittingLeave(false);
    }
  };

  // Action: Request Canteen Meal (Web Source: src/pages/Parent/Canteen.jsx)
  const handleRequestMealSubmit = async (mealType: 'Breakfast' | 'Lunch' | 'Snacks') => {
    const canteenStudentId =
      [activeStudent?.id, activeStudent?.studentId]
        .filter(Boolean)
        .map(v => String(v).trim())
        .find(id => isUuidSP(id)) || activeStudent?.id;
    if (!canteenStudentId) {
      Alert.alert('No Student Linked', 'Please link a student to your account first.');
      return;
    }
    if (isRequestingMeal) return;
    const todayStr = localDateStr();
    const alreadyRequested = canteenRequests.some(
      r => {
        const st = String(r.status || '').trim().toLowerCase();
        return (
          ymd(r.date || r.requestDate) === todayStr &&
          String(r.mealType || '').toLowerCase() === mealType.toLowerCase() &&
          st !== 'cancelled' &&
          st !== 'rejected'
        );
      },
    );
    if (alreadyRequested) {
      showToast(`${mealType} is already requested for today`);
      return;
    }

    setIsRequestingMeal(true);
    try {
      const res: any = await apiFetch('/api/v1/canteen/requests', {
        method: 'POST',
        body: JSON.stringify({
          studentId: canteenStudentId,
          mealType,
          date: todayStr,
        }),
      });
      showToast(`${mealType} requested for today!`);
      await fetchCanteenRequests();
      // Only ever show what the server actually created (no fake local rows).
      const created = res?.data && typeof res.data === 'object' && !Array.isArray(res.data) ? res.data : res;
      if (created && created.id) {
        setCanteenRequests(prev =>
          prev.some(p => p.id === created.id)
            ? prev
            : [{ status: 'Pending', studentId: activeStudent.id, mealType, date: todayStr, ...created }, ...prev],
        );
      }
    } catch (e: any) {
      console.warn('Failed to persist meal request in backend:', e);
      const detailMsg = Array.isArray(e?.details)
        ? e.details.map((d: any) => d?.message).filter(Boolean).join('\n')
        : '';
      Alert.alert('Request Failed', detailMsg || e?.message || 'Failed to request meal.');
    } finally {
      setIsRequestingMeal(false);
    }
  };

  // Action: Book / Schedule PTM
  const handleBookPtmSubmit = async () => {
    if (!ptmForm.date || !ptmForm.notes.trim()) {
      Alert.alert('Required Fields', 'Please pick a Meeting Date and write a Topic/Note.');
      return;
    }
    setIsSubmittingPtm(true);
    try {
      if (activeStudent) {
        const ptmData = {
          studentId: activeStudent.id,
          studentName: `${activeStudent.firstName || ''} ${activeStudent.lastName || activeStudent.name || ''}`.trim(),
          teacherName: ptmForm.teacherName,
          date: ptmForm.date,
          time: ptmForm.time,
          notes: ptmForm.notes.trim(),
          status: 'pending',
          createdAt: new Date().toISOString(),
        };
        // connected to backend - Book PTM
        await apiFetch('/api/v1/ptm', {
          method: 'POST',
          body: JSON.stringify(ptmData),
        });
        showToast('PTM meeting requested!');
        setShowBookPtmModal(false);
        setPtmForm({
          teacherName: 'Class Teacher',
          date: '',
          time: '10:00 AM',
          notes: '',
        });
      }
    } catch (e: any) {
      Alert.alert('Booking Error', 'Could not schedule meeting.');
    } finally {
      setIsSubmittingPtm(false);
    }
  };

  // Action: Update Homework Status via 4-state Web Dropdown ('Not Started' | 'In Progress' | 'Completed' | 'Submitted')
  const handleUpdateHomeworkStatus = async (hw: any, newStatus: string) => {
    const sid = String(activeStudent?.id || reportStudentId || '');
    if (!sid || !hw?.id || updatingHwId) return;
    const prevList = homeworkList;
    setOpenHwDropdownId(null);

    setHomeworkList(prev =>
      prev.map(h =>
        h.id === hw.id
          ? {
            ...h,
            submission: {
              ...(h.submission || {}),
              status: newStatus,
              submittedAt: newStatus === 'Submitted' ? new Date().toISOString() : h.submission?.submittedAt,
            },
            submissions: {
              ...(h.submissions || {}),
              [sid]: { ...(h.submissions?.[sid] || {}), status: newStatus },
            },
          }
          : h,
      ),
    );

    setUpdatingHwId(String(hw.id));
    try {
      const res: any = await apiFetch(`/api/v1/students/${encodeURIComponent(sid)}/homework/${encodeURIComponent(String(hw.id))}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: newStatus }),
      });
      if (res?.data) {
        setHomeworkList(prev =>
          prev.map(h =>
            h.id === hw.id
              ? {
                ...h,
                submission: {
                  ...(h.submission || {}),
                  status: res.data.status || newStatus,
                  submittedAt: res.data.submittedAt ?? h.submission?.submittedAt,
                  grade: res.data.grade ?? h.submission?.grade,
                  feedback: res.data.feedback ?? h.submission?.feedback,
                  updatedAt: res.data.updatedAt,
                },
              }
              : h,
          ),
        );
      }
      showToast('Status updated!');
    } catch (e: any) {
      setHomeworkList(prevList);
      Alert.alert('Update Error', e?.message || 'Could not update homework status.');
    } finally {
      setUpdatingHwId(null);
    }
  };

  // Action: Pay Invoice Fee (connected to backend)
  const handlePayInvoice = async () => {
    if (!selectedInvoiceToPay) return;
    setIsPayingInvoice(true);
    try {
      await apiFetch(`/api/v1/invoices/${selectedInvoiceToPay.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          paymentMode: 'Online',
          transactionReference: `PAY_${Date.now()}`,
        }),
      });
      showToast(`Payment of ₹${selectedInvoiceToPay.amount} recorded!`);
      setSelectedInvoiceToPay(null);
    } catch (e: any) {
      Alert.alert('Payment Error', 'Could not process fee payment.');
    } finally {
      setIsPayingInvoice(false);
    }
  };

  // =========================================================================
  // CHAT / MESSAGING UTILITIES & HANDLERS (Parity with TeacherPortal & Web Chat.jsx)
  // =========================================================================
  const formatDateSeparator = (dateStr?: string) => {
    if (!dateStr) return 'Today';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);

    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';

    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  };

  const handleSelectConversation = async (conv: any) => {
    setSelectedTeacher(conv.teacherId ? {
      id: conv.teacherId,
      name: conv.teacherName,
      role: conv.role || 'Teacher',
      avatar: conv.avatar || 'T',
      color: conv.color || '#B07FA8',
    } : null);

    if (conv.roomId) {
      setActiveConversation(conv);
      setActiveChat(conv.rawRoom || { id: conv.roomId });
    } else {
      // Auto-resolve room with this teacher
      setLoadingMessages(true);
      try {
        const sid = activeStudent?.studentId || activeStudent?.id;
        const body: any = { studentId: sid, ...(conv.teacherId ? { teacherId: conv.teacherId } : {}) };
        const resRoom: any = await apiFetch('/api/v1/chats/rooms/resolve', { method: 'POST', body: JSON.stringify(body) });
        const room = resRoom?.data || resRoom;
        if (room?.id) {
          const updatedConv = {
            ...conv,
            id: room.id,
            roomId: room.id,
            rawRoom: room,
          };
          setActiveConversation(updatedConv);
          setActiveChat(room);
          setConversations(prev => prev.map(c => c.teacherId === conv.teacherId ? updatedConv : c));
        } else {
          setLoadingMessages(false);
          showToast('Could not open conversation with this teacher.');
        }
      } catch (err: any) {
        setLoadingMessages(false);
        showToast(err?.message || 'Could not open conversation with this teacher.');
      }
    }
  };

  const handleExitConversation = useCallback(() => {
    Keyboard.dismiss();
    ZunaFilePicker?.stopAudio?.().catch(() => { });
    setPlayingAudioId(null);
    setActiveConversation(null);
    setActiveChannel(null);
    setActiveChat(null);
    setSelectedTeacher(null);
    setReplyingToMessage(null);
    setActiveActionMsgId(null);
  }, []);

  const startVoiceRecording = async () => {
    try {
      ZunaFilePicker?.stopAudio?.().catch(() => { });
      setPlayingAudioId(null);

      if (Platform.OS === 'android') {
        const perm = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          {
            title: 'Microphone Permission',
            message: 'Allow microphone access to record voice messages for teachers.',
            buttonPositive: 'Allow',
            buttonNegative: 'Cancel',
          }
        );
        if (perm !== PermissionsAndroid.RESULTS.GRANTED) {
          showToast('Microphone permission is required to record audio.');
          return;
        }
      }

      if (!ZunaFilePicker || typeof ZunaFilePicker.startAudioRecording !== 'function') {
        showToast('Audio recording is not supported on this device.');
        return;
      }

      await ZunaFilePicker.startAudioRecording();
      setIsVoiceRecording(true);
      setRecordingSeconds(0);
      if (recordingIntervalId) clearInterval(recordingIntervalId);
      const timer = setInterval(() => {
        setRecordingSeconds(sec => sec + 1);
      }, 1000);
      setRecordingIntervalId(timer);
    } catch (err: any) {
      setIsVoiceRecording(false);
      showToast(err?.message || 'Could not start voice recording.');
    }
  };

  const stopVoiceRecording = async () => {
    if (recordingIntervalId) {
      clearInterval(recordingIntervalId);
      setRecordingIntervalId(null);
    }
    const fallbackSecs = Math.max(recordingSeconds, 1);
    setIsVoiceRecording(false);
    try {
      if (ZunaFilePicker && typeof ZunaFilePicker.stopAudioRecording === 'function') {
        const rec: any = await ZunaFilePicker.stopAudioRecording();
        if (rec && (rec.filePath || rec.uri || rec.base64)) {
          const safeAudioUri = rec.filePath
            ? (String(rec.filePath).startsWith('file://') ? rec.filePath : `file://${rec.filePath}`)
            : rec.uri;
          setPendingMedia({
            type: 'audio',
            name: rec.name || `voice_message_${Date.now()}.m4a`,
            mimeType: rec.type || 'audio/mp4',
            duration: rec.duration || `${Math.floor(fallbackSecs / 60)}:${String(fallbackSecs % 60).padStart(2, '0')}`,
            seconds: rec.seconds || fallbackSecs,
            uri: safeAudioUri || rec.base64,
            localUri: safeAudioUri || rec.uri,
            size: rec.size,
          });
        }
      }
    } catch (err: any) {
      if (err?.code === 'RECORDING_TOO_SHORT') {
        showToast('Hold or record for at least 1 second.');
      } else {
        showToast(err?.message || 'Could not save voice recording.');
      }
    }
  };

  const cancelVoiceRecording = async () => {
    if (recordingIntervalId) {
      clearInterval(recordingIntervalId);
      setRecordingIntervalId(null);
    }
    setIsVoiceRecording(false);
    setRecordingSeconds(0);
    try {
      await ZunaFilePicker?.cancelAudioRecording?.();
    } catch { }
  };

  const togglePlayVoice = async (msgId: string, mediaUrl?: string | null, durationSec = 4, fallbackUrl?: string | null) => {
    try {
      if (playingAudioId === msgId) {
        await ZunaFilePicker?.stopAudio?.().catch(() => { });
        setPlayingAudioId(null);
        return;
      }

      let playableSource = typeof mediaUrl === 'string' && mediaUrl.trim() ? mediaUrl.trim() : (typeof fallbackUrl === 'string' ? fallbackUrl.trim() : '');
      if (playableSource && playableSource.startsWith('/')) {
        playableSource = `${BASE_URL}${playableSource}`;
      }

      if (!playableSource) {
        showToast('No playable audio attached to this note. Record a new voice note to play.');
        return;
      }

      if (!ZunaFilePicker || typeof ZunaFilePicker.playAudio !== 'function') {
        showToast('Native audio player is unavailable on this device.');
        return;
      }

      setPlayingAudioId(msgId);
      let res: any;
      try {
        res = await ZunaFilePicker.playAudio(playableSource, msgId);
      } catch (playErr: any) {
        if (fallbackUrl && fallbackUrl.trim() && fallbackUrl.trim() !== playableSource) {
          let altSource = fallbackUrl.trim();
          if (altSource.startsWith('/')) altSource = `${BASE_URL}${altSource}`;
          res = await ZunaFilePicker.playAudio(altSource, msgId);
        } else {
          throw playErr;
        }
      }

      if (res?.durationMs && res.durationMs > 0) {
        const totalSecs = Math.max(1, Math.round(res.durationMs / 1000));
        const fmt = `${Math.floor(totalSecs / 60)}:${String(totalSecs % 60).padStart(2, '0')}`;
        setAudioDurationsMap(prev => ({ ...prev, [msgId]: fmt }));
      }
    } catch (err: any) {
      setPlayingAudioId(null);
      showToast(err?.message || 'Unable to play this voice message.');
    }
  };

  const handlePickAttachment = async () => {
    try {
      if (ZunaFilePicker && typeof ZunaFilePicker.pickFile === 'function') {
        const file: any = await ZunaFilePicker.pickFile({ type: '*/*' });
        if (file && file.name) {
          let mediaType = 'document';
          if (file.type?.includes('audio') || /\.(m4a|mp3|wav|aac|ogg|webm)$/i.test(file.name)) {
            mediaType = 'audio';
          } else if (file.type?.includes('image') || /\.(jpg|jpeg|png|webp|gif)$/i.test(file.name)) {
            mediaType = 'image';
          }
          const safeUri = file.filePath
            ? (String(file.filePath).startsWith('file://') ? file.filePath : `file://${file.filePath}`)
            : file.uri;
          setPendingMedia({
            type: mediaType,
            name: file.name,
            mimeType: file.type || 'application/octet-stream',
            size: file.size,
            uri: safeUri,
            localUri: safeUri,
          });
        }
      } else {
        Alert.alert('File Picker', 'Native file picker not available on this device.');
      }
    } catch (err: any) {
      if (err?.message !== 'User cancelled file selection' && err?.code !== 'CANCELLED') {
        console.warn('File pick error:', err);
      }
    }
  };

  const handleCopyMessage = async (text: string) => {
    if (!text) return;
    try {
      if (ZunaFilePicker && typeof ZunaFilePicker.copyToClipboard === 'function') {
        await ZunaFilePicker.copyToClipboard(text);
      }
    } catch { }
    showToast('Message copied');
    setActiveActionMsgId(null);
  };

  const handleReplyMessage = (msg: any) => {
    const textSnippet = msg.text || (msg.mediaType === 'audio' ? 'Voice message' : msg.mediaType === 'image' ? 'Photo' : 'Document');
    setReplyingToMessage({
      id: msg.id,
      sender: msg.sender || msg.senderName || 'Sender',
      text: textSnippet,
      mediaType: msg.mediaType,
    });
    setActiveActionMsgId(null);
  };

  const handleDeleteMessage = (msgOrId: any) => {
    const msgObj =
      msgOrId && typeof msgOrId === 'object'
        ? msgOrId
        : chatMessages.find((m: any, idx: number) => (m.id || idx) === msgOrId) || { id: msgOrId };
    setDeleteModal({
      isOpen: true,
      msg: msgObj,
      isMe: isActualParentSender(msgObj),
    });
  };

  const handleDeleteAction = async (type: 'for_everyone' | 'for_me') => {
    const targetMsg = deleteModal.msg;
    const targetMsgId = targetMsg?.id;
    const roomId = activeConversation?.roomId;
    if (!targetMsg || deletingMessage) return;

    if (!roomId || !targetMsgId || String(targetMsgId).startsWith('msg_')) {
      setChatMessages(prev => prev.filter((m: any, idx: number) => (m.id || idx) !== targetMsgId));
      setDeleteModal({ isOpen: false, msg: null, isMe: false });
      setActiveActionMsgId(null);
      showToast('Message removed');
      return;
    }

    const scope = type === 'for_everyone' ? 'everyone' : 'me';
    setDeletingMessage(true);
    try {
      const res: any = await apiFetch(
        `/api/v1/chats/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(String(targetMsgId))}?scope=${scope}`,
        { method: 'DELETE' }
      );
      const data = res?.data || res;

      if (scope === 'everyone') {
        const nextMessages = chatMessages.map((m: any) =>
          m.id === targetMsgId
            ? {
              ...m,
              text: null,
              mediaUrl: null,
              mediaType: null,
              deleted: true,
              isDeletedForEveryone: true,
              deletedAt: data?.deletedAt || new Date().toISOString(),
            }
            : m
        );
        setChatMessages(nextMessages);
        if (editingMessage?.id === targetMsgId) {
          setEditingMessage(null);
        }
        const latestMsg = nextMessages[nextMessages.length - 1];
        if (latestMsg?.id === targetMsgId) {
          setConversations(prev =>
            prev.map(c => (c.roomId === roomId ? { ...c, lastMessage: 'This message was deleted' } : c))
          );
        }
        showToast('Message deleted for everyone');
      } else {
        const nextMessages = chatMessages.filter((m: any) => m.id !== targetMsgId);
        setChatMessages(nextMessages);
        if (editingMessage?.id === targetMsgId) {
          setEditingMessage(null);
        }
        const latestMsg = nextMessages[nextMessages.length - 1] || null;
        setConversations(prev =>
          prev.map(c =>
            c.roomId === roomId
              ? {
                ...c,
                lastMessage: getPreviewFromMessage(latestMsg),
                lastMessageTime: latestMsg?.createdAt || null,
              }
              : c
          )
        );
        showToast('Message removed from your view');
      }

      setDeleteModal({ isOpen: false, msg: null, isMe: false });
      setActiveActionMsgId(null);
    } catch (err: any) {
      console.warn('Delete message error:', err);
      Alert.alert('Delete Failed', err?.message || 'Failed to delete message.');
    } finally {
      setDeletingMessage(false);
    }
  };

  const handleStartEditMessage = (msg: any) => {
    if (!canEditParentMessage(msg)) return;
    setEditingMessage({ id: msg.id, text: msg.text || '' });
    setActiveActionMsgId(null);
  };

  const handleCancelEditMessage = () => {
    if (savingEdit) return;
    setEditingMessage(null);
  };

  const handleSaveEditMessage = async () => {
    const roomId = activeConversation?.roomId;
    if (!editingMessage || !roomId || savingEdit) return;
    const trimmedText = String(editingMessage.text || '').trim();
    if (!trimmedText) {
      Alert.alert('Required', 'Message text cannot be empty.');
      return;
    }
    const existing = chatMessages.find((m: any) => m.id === editingMessage.id);
    if (existing && trimmedText === String(existing.text || '').trim()) {
      setEditingMessage(null);
      return;
    }

    setSavingEdit(true);
    try {
      const res: any = await apiFetch(
        `/api/v1/chats/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(String(editingMessage.id))}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ text: trimmedText }),
        }
      );
      const updated = res?.data || res;
      const nextMessages = chatMessages.map((m: any) =>
        m.id === editingMessage.id
          ? {
            ...m,
            ...updated,
            text: updated?.text || trimmedText,
            editedAt: updated?.editedAt || new Date().toISOString(),
          }
          : m
      );
      setChatMessages(nextMessages);
      const latestMsg = nextMessages[nextMessages.length - 1];
      if (latestMsg?.id === editingMessage.id) {
        setConversations(prev =>
          prev.map(c => (c.roomId === roomId ? { ...c, lastMessage: updated?.text || trimmedText } : c))
        );
      }
      setEditingMessage(null);
      setActiveActionMsgId(null);
      showToast('Message updated');
    } catch (err: any) {
      console.warn('Edit message error:', err);
      Alert.alert('Edit Failed', err?.message || 'Failed to edit message.');
    } finally {
      setSavingEdit(false);
    }
  };

  const resolveDocumentTargetUrl = (rawUrl: string): string => {
    let target = String(rawUrl || '').trim();
    if (!target) return '';
    if (target.startsWith('data:')) return target;
    // Rewrite local/emulator dev origins containing /uploads/ to the active API BASE_URL
    const localUploadMatch = target.match(/^https?:\/\/(?:localhost|127\.0\.0\.1|10\.0\.2\.2)(?::\d+)?(\/.*)$/i);
    if (localUploadMatch) {
      target = `${BASE_URL}${localUploadMatch[1]}`;
    } else if (/^\/?api\/v1\/uploads\//i.test(target)) {
      const stripped = target.replace(/^\/?api\/v1/i, '');
      target = `${BASE_URL}${stripped}`;
    } else if (target.startsWith(`${BASE_URL}/api/v1/uploads/`)) {
      target = target.replace(`${BASE_URL}/api/v1/uploads/`, `${BASE_URL}/uploads/`);
    } else if (target.startsWith('/')) {
      target = `${BASE_URL}${target}`;
    } else if (!/^https?:\/\//i.test(target)) {
      target = target.startsWith('uploads/') ? `${BASE_URL}/${target}` : `${BASE_URL}/uploads/${target}`;
    }
    try {
      target = encodeURI(decodeURI(target));
    } catch {
      target = target.replace(/ /g, '%20');
    }
    return target;
  };

  const handleOpenDocument = async (url: string, fileName?: string) => {
    try {
      const target = resolveDocumentTargetUrl(url);
      if (!target) return;
      if (target.startsWith('data:')) {
        const commaIdx = target.indexOf(',');
        const header = commaIdx > -1 ? target.slice(5, commaIdx) : '';
        const mimeType = (header.split(';')[0] || 'application/octet-stream').trim();
        const b64 = commaIdx > -1 ? target.slice(commaIdx + 1) : '';
        const ext = mimeType.includes('pdf') ? 'pdf' : (mimeType.split('/')[1] || 'bin');
        const safeBase = String(fileName || 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_');
        const fname = safeBase.includes('.') ? safeBase : `${safeBase}.${ext}`;
        if (Platform.OS === 'android' && ZunaFilePicker && typeof ZunaFilePicker.downloadFile === 'function' && b64) {
          await ZunaFilePicker.downloadFile(fname, mimeType, b64);
          showToast(`Saved to Downloads: ${fname}`);
          return;
        }
      }
      if (target.startsWith(`${BASE_URL}/`)) {
        try {
          const probe = await fetch(target, { method: 'HEAD' });
          if (probe.status === 404) {
            Alert.alert(
              'Document Not Found',
              'This attachment is no longer available on the server. Please ask the teacher to re-upload the document.'
            );
            return;
          }
        } catch {
          // Proceed to open externally if HEAD is blocked or times out
        }
      }
      if (ZunaFilePicker && typeof ZunaFilePicker.openUrl === 'function') {
        await ZunaFilePicker.openUrl(target);
      } else if (Linking && typeof Linking.openURL === 'function') {
        await Linking.openURL(target);
      }
    } catch {
      showToast('Could not open document.');
    }
  };

  // Action: Send Message in Chat
  const handleSendMessage = async (customText?: string, customMediaType?: string, customMediaUrl?: string, customDuration?: string) => {
    const text = customText !== undefined ? customText : chatMessageText.trim();
    const mediaType = customMediaType || (pendingMedia ? pendingMedia.type : null);
    const mediaUrl = customMediaUrl || (pendingMedia ? (pendingMedia.localUri || pendingMedia.uri) : null);
    const localMediaUri = pendingMedia?.localUri || null;
    const mediaMimeType = pendingMedia?.mimeType || (mediaType === 'audio' ? 'audio/mp4' : undefined);
    const duration = customDuration || (pendingMedia ? pendingMedia.duration : null);
    const mediaName = pendingMedia ? pendingMedia.name : null;
    const currentReply = replyingToMessage ? {
      id: replyingToMessage.id,
      sender: replyingToMessage.sender,
      text: replyingToMessage.text,
    } : null;

    if (!text && !mediaType && !mediaUrl) return;
    if (sendingMsg) return;

    if (chatSubTab === 'channels') {
      showToast('Channels are read-only for students & parents.');
      return;
    }

    if (!activeConversation) {
      showToast('Please select a teacher to message.');
      return;
    }

    setSendingMsg(true);
    setChatMessageText('');
    setPendingMedia(null);
    setReplyingToMessage(null);
    setActiveActionMsgId(null);

    const now = new Date();
    const localId = `msg_${Date.now()}`;
    const optimisticMsg: any = {
      id: localId,
      senderId: currentUserId || null,
      sender: 'Parent',
      senderRole: 'parent',
      senderName: activeStudent?.parentName || 'Parent',
      text: text || null,
      mediaUrl: mediaUrl || null,
      localUri: localMediaUri,
      mediaType: mediaType || null,
      mediaName: mediaName || null,
      mediaDuration: duration || null,
      replyTo: currentReply,
      createdAt: now.toISOString(),
      time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setChatMessages(prev => [...prev, optimisticMsg]);

    try {
      let roomId = activeConversation.roomId;
      if (!roomId) {
        const sid = activeStudent?.studentId || activeStudent?.id;
        const body: any = { studentId: sid, ...(activeConversation.teacherId ? { teacherId: activeConversation.teacherId } : {}) };
        const resRoom: any = await apiFetch('/api/v1/chats/rooms/resolve', { method: 'POST', body: JSON.stringify(body) });
        const resolved = resRoom?.data || resRoom;
        roomId = resolved?.id;
        if (roomId) {
          setActiveConversation((prev: any) => prev ? { ...prev, id: roomId, roomId, rawRoom: resolved } : prev);
          setConversations(prev => prev.map(c => (c.teacherId && c.teacherId === activeConversation.teacherId) ? { ...c, id: roomId, roomId, rawRoom: resolved } : c));
        }
      }

      if (!roomId) throw new Error('Chat room could not be resolved.');

      let finalMediaUrl = mediaUrl || null;
      if (finalMediaUrl && !/^https?:\/\//i.test(finalMediaUrl)) {
        const uploadUri = localMediaUri || finalMediaUrl;
        const uploaded = await uploadFile({
          uri: uploadUri,
          name: mediaName || (mediaType === 'audio' ? `voice_${Date.now()}.m4a` : `attachment_${Date.now()}`),
          type: mediaMimeType,
        });
        finalMediaUrl = uploaded?.url || finalMediaUrl;
      }

      const payload: any = {
        text: text || null,
        mediaUrl: finalMediaUrl,
        mediaType: mediaType || null,
      };

      const res: any = await apiFetch(`/api/v1/chats/rooms/${roomId}/messages`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      const serverMsg = res?.data || res;
      if (serverMsg?.id) {
        setChatMessages(prev =>
          prev.map(m =>
            m.id === localId
              ? mapChatMessageRow({
                ...optimisticMsg,
                ...serverMsg,
                mediaUrl: serverMsg.mediaUrl || optimisticMsg.mediaUrl,
                localUri: optimisticMsg.localUri,
                mediaDuration: optimisticMsg.mediaDuration,
              })
              : m
          )
        );
      }

      // Update last message in conversations
      const snippet = text || (mediaType ? `[${mediaType}]` : '[Attachment]');
      setConversations(prev => prev.map(c => c.roomId === roomId ? { ...c, lastMessage: snippet, lastMessageTime: serverMsg?.createdAt || now.toISOString() } : c));
    } catch (e: any) {
      console.warn('Send message error:', e);
      setChatMessages(prev => prev.filter(m => m.id !== localId));
      setChatMessageText(text);
      Alert.alert('Message NOT sent', e?.message || 'Could not send the message. Please try again.');
    } finally {
      setSendingMsg(false);
      setTimeout(() => {
        messagesScrollRef.current?.scrollToEnd({ animated: true });
      }, 100);
    }
  };

  useEffect(() => {
    fetchBackendNotifications();
    const timer = setInterval(fetchBackendNotifications, 20000);
    return () => clearInterval(timer);
  }, [fetchBackendNotifications, refreshTick]);

  const modSeenStorageKey = `@zuna_student_mod_seen_${notifUserKey}_${String(activeStudent?.id || activeStudent?.studentId || 'all')}`;

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(modSeenStorageKey)
      .then(val => {
        if (!alive) return;
        if (val) {
          try {
            const parsed = JSON.parse(val);
            if (parsed && typeof parsed === 'object') {
              setModuleSeenAt(parsed);
              return;
            }
          } catch { }
        }
        setModuleSeenAt({});
      })
      .catch(() => { });
    return () => { alive = false; };
  }, [modSeenStorageKey]);

  const mapNotifTypeToParentModule = useCallback((rawType: any, msg: any): string => {
    const t = String(rawType || '').toLowerCase();
    const m = String(msg || '').toLowerCase();
    if (t.includes('homework') || m.includes('homework')) return 'Homework';
    if (t.includes('attendance') || m.includes('attendance')) return 'Attendance';
    if (t.includes('ptm') || m.includes('ptm')) return 'PTM Meetings';
    if (t.includes('leave') || m.includes('leave')) return 'Leave Requests';
    if (t.includes('fee') || t.includes('invoice') || t.includes('payment')) return 'Fees & Payments';
    if (t.includes('report') || m.includes('report card')) return 'Report Card';
    if (t.includes('resource') || t.includes('academic')) return 'Resources';
    if (t.includes('library') || m.includes('library')) return 'Library';
    if (t.includes('transport') || m.includes('bus') || m.includes('transport')) return 'Transport';
    if (t.includes('canteen') || m.includes('canteen')) return 'Canteen';
    if (t.includes('calendar') || t.includes('event')) return 'Calendar';
    if (t.includes('timetable') || t.includes('schedule')) return 'Timetable';
    if (t.includes('assess') || t.includes('exam') || t.includes('grade') || t.includes('perf')) return 'Performance';
    if (t.includes('chat') || t.includes('message')) return 'Messages';
    return 'Noticeboard';
  }, []);

  const markModuleSeen = useCallback(
    (modName: string) => {
      if (!modName) return;
      const now = Date.now();
      setModuleSeenAt(prev => {
        const next = { ...prev, [modName]: now };
        AsyncStorage.setItem(modSeenStorageKey, JSON.stringify(next)).catch(() => { });
        return next;
      });
      const matchingNotifs = backendNotifs.filter(
        (n: any) => n?.id && mapNotifTypeToParentModule(n.type, n.message) === modName
      );
      if (matchingNotifs.length > 0) {
        const ids = matchingNotifs.map((n: any) => String(n.id));
        setBackendNotifs(prev => prev.filter((n: any) => !ids.includes(String(n.id))));
        setReadNoticeIds(prev => {
          const next = Array.from(new Set([...prev, ...ids]));
          AsyncStorage.setItem(readStorageKey, JSON.stringify(next)).catch(() => { });
          return next;
        });
        matchingNotifs.forEach((n: any) => {
          apiFetch(`/api/v1/notifications/${encodeURIComponent(String(n.id))}/read`, { method: 'PATCH' }).catch(() => { });
        });
      }
    },
    [modSeenStorageKey, backendNotifs, mapNotifTypeToParentModule, readStorageKey]
  );

  useEffect(() => {
    if (activeAllModule) {
      markModuleSeen(activeAllModule);
    } else if (activeBottomTab === 'Attendance' || activeBottomTab === 'Homework' || activeBottomTab === 'Messages') {
      markModuleSeen(activeBottomTab);
    }
  }, [activeAllModule, activeBottomTab, markModuleSeen]);

  const parentBellItems = useMemo(() => {
    const noticeRows = noticesList
      .filter((n: any) => {
        const aud = String(n.audience || 'all').toLowerCase();
        return aud !== 'teachers';
      })
      .map((n: any) => ({ ...n, _source: 'notice', _targetModule: 'Noticeboard' }));

    const dbRows = backendNotifs
      .filter((n: any) => {
        const t = String(n?.type || '').toLowerCase();
        return !t.includes('notice') && !t.includes('announcement');
      })
      .map((n: any) => {
        const targetMod = mapNotifTypeToParentModule(n.type, n.message);
        const title =
          targetMod === 'Attendance'
            ? 'Attendance Update'
            : targetMod === 'Homework'
              ? 'Homework Update'
              : targetMod === 'Leave Requests'
                ? 'Leave Update'
                : `${targetMod} Alert`;
        return {
          ...n,
          _source: 'notification',
          _targetModule: targetMod,
          title,
          content: n.message || 'New school alert',
        };
      });

    const dmRoomAlerts = conversations
      .filter((c: any) => Number(c.unreadCount) > 0 && c.roomId)
      .map((c: any) => ({
        id: `dm_room_${c.roomId}_${c.lastMessageTime || c.unreadCount}`,
        _source: 'dm',
        _targetModule: 'Messages',
        title: `New Message • ${c.teacherName || c.name || 'Teacher'}`,
        content: `${c.lastMessage || 'Unread message'} (${c.unreadCount} unread)`,
        createdAt: c.lastMessageTime || new Date().toISOString(),
      }));

    const combined = [...dbRows, ...dmRoomAlerts, ...noticeRows];
    combined.sort((a: any, b: any) => {
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return tb - ta;
    });
    return combined;
  }, [noticesList, backendNotifs, conversations, mapNotifTypeToParentModule]);

  const unreadNoticesCount = useMemo(
    () => parentBellItems.filter((item: any) => !isAlertAlreadyRead(item)).length,
    [parentBellItems, isAlertAlreadyRead]
  );

  const markAllNoticesAsRead = () => {
    const allIds = parentBellItems.map((n: any) => String(n.id || n._id || '')).filter(Boolean);
    const merged = Array.from(new Set([...readNoticeIds, ...allIds]));
    const now = Date.now();
    setReadNoticeIds(merged);
    setNotifReadAllAt(now);
    setBackendNotifs([]);
    AsyncStorage.setItem(readStorageKey, JSON.stringify(merged)).catch(() => { });
    AsyncStorage.setItem(readAtStorageKey, String(now)).catch(() => { });
    apiFetch('/api/v1/notifications/read-all', { method: 'PATCH' }).catch(() => { });
    parentBellItems
      .filter((n: any) => n._source === 'notice' && !isAlertAlreadyRead(n))
      .slice(0, 20)
      .forEach((n: any) => {
        const nid = String(n.id || n._id || '');
        if (nid) apiFetch(`/api/v1/notices/${encodeURIComponent(nid)}/view`, { method: 'POST' }).catch(() => { });
      });
    showToast('All notifications marked as read');
  };

  const parentModuleBadges = useMemo(() => {
    const defaultWindowStart = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const cutoffOf = (mod: string) => (moduleSeenAt[mod] > 0 ? moduleSeenAt[mod] : defaultWindowStart);
    const itemTs = (raw: any) => {
      if (!raw) return 0;
      const ms = new Date(raw).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    const dbCountFor = (mod: string) =>
      backendNotifs.filter(
        (n: any) => !isAlertAlreadyRead({ ...n, _source: 'notification' }) && mapNotifTypeToParentModule(n.type, n.message) === mod
      ).length;

    const unreadDmTotal = conversations.reduce((sum: number, c: any) => sum + (Number(c.unreadCount) || 0), 0);
    const unseenHw = homeworkList.filter((hw: any) => {
      const hwStatus = String(hw?.submission?.status || hw?.status || 'Not Started').trim().toLowerCase();
      return itemTs(hw.createdAt || hw.assignedDate) > cutoffOf('Homework') && (hwStatus === 'not started' || !hwStatus);
    }).length;
    const unseenPerf = assessmentsList.filter(
      (a: any) => itemTs(a.updatedAt || a.createdAt) > cutoffOf('Performance')
    ).length;
    const unseenPtm = ptmList.filter(
      (p: any) => itemTs(p.updatedAt || p.createdAt) > cutoffOf('PTM Meetings')
    ).length;
    const unseenCal = calendarEvents.filter(
      (ev: any) => itemTs(ev.createdAt || ev.updatedAt) > cutoffOf('Calendar')
    ).length;
    const unseenLib = libraryIssues.filter(
      (b: any) => itemTs(b.updatedAt || b.createdAt || b.issueDate) > cutoffOf('Library')
    ).length;
    const unseenCanteen = canteenRequests.filter(
      (r: any) => String(r.status || '').toLowerCase() !== 'pending' && itemTs(r.updatedAt || r.createdAt) > cutoffOf('Canteen')
    ).length;
    const unseenResources = studentResources.filter(
      (r: any) => itemTs(r.createdAt || r.updatedAt) > cutoffOf('Resources')
    ).length;
    const unseenReportCards = reportCards.filter(
      (rc: any) => itemTs(rc.publishedAt || rc.updatedAt || rc.createdAt) > cutoffOf('Report Card')
    ).length;
    const unseenFees = invoicesList.filter((inv: any) => {
      const st = String(inv.status || '').toLowerCase();
      return st !== 'paid' && st !== 'cancelled' && itemTs(inv.updatedAt || inv.createdAt) > cutoffOf('Fees & Payments');
    }).length;
    const unseenLeaves = leavesList.filter(
      (lv: any) => String(lv.status || '').toLowerCase() !== 'pending' && itemTs(lv.updatedAt || lv.createdAt) > cutoffOf('Leave Requests')
    ).length;

    return {
      'My Children': dbCountFor('My Children'),
      Performance: Math.max(dbCountFor('Performance'), unseenPerf),
      'PTM Meetings': Math.max(dbCountFor('PTM Meetings'), unseenPtm),
      Noticeboard: Math.max(dbCountFor('Noticeboard'), unreadNoticesOnlyCount),
      Calendar: Math.max(dbCountFor('Calendar'), unseenCal),
      Timetable: dbCountFor('Timetable'),
      Library: Math.max(dbCountFor('Library'), unseenLib),
      Transport: dbCountFor('Transport'),
      Canteen: Math.max(dbCountFor('Canteen'), unseenCanteen),
      Resources: Math.max(dbCountFor('Resources'), unseenResources),
      'Report Card': Math.max(dbCountFor('Report Card'), unseenReportCards),
      'Fees & Payments': Math.max(dbCountFor('Fees & Payments'), unseenFees),
      'Leave Requests': Math.max(dbCountFor('Leave Requests'), unseenLeaves),
      Settings: 0,
      Attendance: dbCountFor('Attendance'),
      Homework: Math.max(dbCountFor('Homework'), unseenHw),
      Messages: unreadDmTotal,
    } as Record<string, number>;
  }, [
    moduleSeenAt,
    backendNotifs,
    isAlertAlreadyRead,
    mapNotifTypeToParentModule,
    conversations,
    homeworkList,
    assessmentsList,
    ptmList,
    calendarEvents,
    libraryIssues,
    canteenRequests,
    studentResources,
    reportCards,
    invoicesList,
    leavesList,
    unreadNoticesOnlyCount,
  ]);

  const allTabBadgeCount = useMemo(
    () => allModulesList.reduce((sum, mod) => sum + (parentModuleBadges[mod.name] || 0), 0),
    [allModulesList, parentModuleBadges]
  );

  // =========================================================================
  // RENDER: LOADING STATE
  // =========================================================================
  if (loadingInitial) {
    return (
      <StudentThemeContext.Provider value={{ isDark: isDarkMode }}>
        <View style={[styles.container, { justifyContent: 'center', alignItems: 'center', backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC' }]}>
          <AppStatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} backgroundColor={isDarkMode ? '#0B0F19' : '#F8FAFC'} translucent={false} />
          <ActivityIndicator size="large" color="#B07FA8" />
          <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 14 }}>
            Loading Student Portal...
          </Text>
        </View>
      </StudentThemeContext.Provider>
    );
  }

  // =========================================================================
  // RENDER: TOP HEADER BAR (EXACT MATCH TO TEACHER PORTAL TOP NAV)
  // Back btn, Avatar (green circle / photo), Name, Role badge, Marquee, Notifications bell, Logout
  // =========================================================================
  const renderTopHeader = () => {
    const studentInitials =
      (parentDisplayName || activeStudent?.name || 'PR')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((p: string) => p[0])
        .join('')
        .slice(0, 2)
        .toUpperCase() || 'PR';

    const avatarUri = studentPortalAvatarUri;

    return (
      <>
        <View style={[styles.topHeaderBar, isDarkMode && styles.topHeaderBarDark]}>
          <View style={styles.headerLeftBrand}>
            {activeBottomTab !== 'Dashboard' && activeBottomTab !== 'All' && (
              <TouchableOpacity
                style={[styles.headerBackBtn, isDarkMode && styles.headerBackBtnDark]}
                onPress={() => {
                  if (activeBottomTab === 'Messages' && (activeConversation || activeChannel)) {
                    handleExitConversation();
                    return;
                  }
                  setActiveBottomTab('Dashboard');
                  setActiveAllModule(null);
                }}
                activeOpacity={0.7}>
                <IconComp name="arrow-back" size={18} color={isDarkMode ? '#F8FAFC' : '#1E293B'} />
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={[styles.teacherAvatarBadge, isDarkMode && styles.teacherAvatarBadgeDark]}
              activeOpacity={0.8}
              onPress={() => {
                setActiveBottomTab('All');
                setActiveAllModule('My Children');
              }}>
              <ProfileAvatar
                uri={avatarUri}
                initials={studentInitials}
                size={38}
                borderRadius={19}
                backgroundColor="#10B981"
                textStyle={styles.teacherAvatarInitialsText}
              />
            </TouchableOpacity>

            <View style={styles.schoolBrandDetails}>
              <Text style={[styles.headerBrandTitle, isDarkMode && { color: '#F8FAFC' }]} numberOfLines={1}>
                {parentDisplayName || activeStudent?.name || 'Parent'}
              </Text>
              <View style={styles.schoolSubRow}>
                <View style={[styles.teacherBadgePill, isDarkMode && styles.teacherBadgePillDark]}>
                  <IconComp name="checkmark-circle-outline" size={11} color="#B07FA8" />
                  <Text style={styles.teacherBadgeText}>{isParentAccount ? 'Parent' : 'Student'}</Text>
                </View>
                <Text style={styles.dotSeparator}>•</Text>
                <Text
                  style={[styles.headerBrandSub, isDarkMode && { color: '#94A3B8' }, { flex: 1 }]}
                  numberOfLines={1}
                  ellipsizeMode="tail">
                  {resolvedSchoolName}
                </Text>
              </View>
            </View>
          </View>

          <View style={styles.headerRightProfile}>
            <TouchableOpacity
              style={[styles.headerNotifCircleBtn, isDarkMode && styles.headerNotifCircleBtnDark]}
              onPress={() => setShowNotificationCenterModal(true)}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <IconComp name="notifications-outline" size={18} color={isDarkMode ? '#E2E8F0' : '#475569'} />
              {unreadNoticesCount > 0 && (
                <View style={styles.headerNotifBadge}>
                  <Text style={styles.headerNotifBadgeText}>
                    {unreadNoticesCount > 9 ? '9+' : unreadNoticesCount}
                  </Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.logoutCircleBtn}
              onPress={onLogout}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <IconComp name="log-out-outline" size={18} color="#EF4444" />
            </TouchableOpacity>
          </View>
        </View>

        {/* --- Header Notification Center Modal (Exact Match to Teacher Portal) --- */}
        <Modal
          visible={showNotificationCenterModal}
          transparent
          animationType="fade"
          onRequestClose={() => setShowNotificationCenterModal(false)}>
          <TouchableOpacity
            style={styles.notifBackdrop}
            activeOpacity={1}
            onPress={() => setShowNotificationCenterModal(false)}>
            <View
              style={[styles.notifModalCard, isDarkMode && styles.notifModalCardDark]}
              onStartShouldSetResponder={() => true}>
              {/* Modal Header */}
              <View style={styles.notifModalHeaderRow}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={styles.notifBellIconBox}>
                    <IconComp name="notifications" size={18} color="#B07FA8" />
                  </View>
                  <View>
                    <Text style={[styles.notifModalTitle, isDarkMode && styles.textWhite]}>
                      Notifications
                    </Text>
                    <Text style={[styles.notifModalSubtitle, isDarkMode && { color: '#94A3B8' }]}>
                      {unreadNoticesCount} unread alert{unreadNoticesCount === 1 ? '' : 's'}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  {unreadNoticesCount > 0 && (
                    <TouchableOpacity
                      style={styles.notifMarkAllBtn}
                      onPress={markAllNoticesAsRead}>
                      <Text style={styles.notifMarkAllText}>Mark read</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={styles.notifCloseCircleBtn}
                    onPress={() => setShowNotificationCenterModal(false)}>
                    <IconComp name="close" size={18} color="#64748B" />
                  </TouchableOpacity>
                </View>
              </View>

              {/* Notifications List */}
              <ScrollView style={{ maxHeight: 380 }} showsVerticalScrollIndicator={false}>
                {(() => {
                  const unreadBellItems = parentBellItems.filter((item: any) => !isAlertAlreadyRead(item));
                  if (unreadBellItems.length === 0) {
                    return (
                      <View style={styles.notifEmptyBox}>
                        <IconComp name="notifications-off-outline" size={38} color="#94A3B8" />
                        <Text style={[styles.notifEmptyTitle, isDarkMode && styles.textWhite]}>No new messages</Text>
                        <Text style={styles.notifEmptySubtitle}>You're all caught up with school updates.</Text>
                      </View>
                    );
                  }
                  return unreadBellItems.slice(0, 20).map((item: any, idx: number) => {
                    const id = item.id || item._id;
                    const isUnread = !isAlertAlreadyRead(item);
                    const dateStr = item.createdAt
                      ? new Date(item.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
                      : 'Recent';

                    return (
                      <TouchableOpacity
                        key={id || idx}
                        style={[
                          styles.notifItemRow,
                          isUnread && styles.notifItemRowUnread,
                          isDarkMode && styles.notifItemRowDark,
                        ]}
                        activeOpacity={0.7}
                        onPress={() => {
                          if (id) markNoticeAsRead(String(id), item._source === 'notification');
                          setShowNotificationCenterModal(false);
                          const targetMod = item._targetModule || 'Noticeboard';
                          if (targetMod === 'Messages' || targetMod === 'Attendance' || targetMod === 'Homework') {
                            setActiveAllModule(null);
                            setActiveBottomTab(targetMod as BottomTab);
                          } else {
                            setActiveBottomTab('All');
                            setActiveAllModule(targetMod as AllModuleType);
                          }
                        }}>
                        <View style={[styles.notifDot, isUnread ? styles.notifDotUnread : styles.notifDotRead]} />
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text
                              style={[styles.notifModalItemTitle, isDarkMode && styles.textWhite, isUnread && { fontWeight: '800' }]}
                              numberOfLines={1}>
                              {item.title}
                            </Text>
                            <Text style={styles.notifItemDate}>{dateStr}</Text>
                          </View>
                          <Text
                            style={[styles.notifItemMessage, isDarkMode && { color: '#94A3B8' }]}
                            numberOfLines={2}>
                            {item.content || item.message || 'New school notice'}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    );
                  });
                })()}
              </ScrollView>

              {/* Modal Footer Link */}
              <TouchableOpacity
                style={styles.notifFooterBtn}
                onPress={() => {
                  setShowNotificationCenterModal(false);
                  setActiveBottomTab('All');
                  setActiveAllModule('Noticeboard');
                }}>
                <Text style={styles.notifFooterBtnText}>View All Notices on Noticeboard</Text>
                <IconComp name="chevron-forward" size={14} color="#B07FA8" />
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </Modal>
      </>
    );
  };

  // =========================================================================
  // RENDER: TAB 1 — STUDENT OVERVIEW (EXACT WEB PARENT PORTAL PARITY)
  // 1. VIEWING dropdown card with + Link Another Child
  // 3. Dark Hero Student banner (Initials circle, Name, Class/Section, ID badge)
  // 4. Pending / Overdue Fee Dues Alert Banner (⚠️ icon, 💳 PENDING FEE DUES, ₹ Amount, Due date notice, Pay Fees Now button)
  // 5. Quick Access (Attendance, Fees, Homework, Timetable)
  // 6. Attendance Summary card (Donut ring, 3 Present/Late/Absent tiles, dropped below 80% warning)
  // 7. Recent Assessments card (No Grades Yet / published grades with marks and percentage)
  // =========================================================================
  const renderDashboard = () => (
    <ScrollView contentContainerStyle={[styles.tabScrollContentWithFloatingNav, isDarkMode && { backgroundColor: '#0B0F19' }]} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
      {/* 1. VIEWING Child Dropdown Card (Matches Web Header/Dropdown) */}
      <View style={[styles.viewingCardWrapper, isDarkMode && styles.viewingCardWrapperDark]}>
        <TouchableOpacity
          style={[styles.viewingCardTouchable, isDarkMode && styles.viewingCardTouchableDark]}
          onPress={() => setIsChildDropdownOpen(!isChildDropdownOpen)}
          activeOpacity={0.8}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.viewingCardHeaderLabel, isDarkMode && styles.textMutedDark]}>VIEWING</Text>
            <Text style={[styles.viewingCardChildName, isDarkMode && styles.textWhite]} numberOfLines={1}>
              {`${activeStudent?.firstName || activeStudent?.name || 'Student'} ${activeStudent?.lastName || ''}`.trim()}
            </Text>
          </View>
          <IconComp
            name={isChildDropdownOpen ? 'chevron-up' : 'chevron-down'}
            size={18}
            color={isDarkMode ? '#D8B4D2' : '#B07FA8'}
          />
        </TouchableOpacity>

        {isChildDropdownOpen && (
          <View style={[styles.viewingDropdownPopup, isDarkMode && styles.viewingDropdownPopupDark]}>
            <ScrollView style={{ maxHeight: 180 }} nestedScrollEnabled showsVerticalScrollIndicator={false}>
              {children.map((child, idx) => {
                const isSelected = selectedChildIndex === idx;
                const childInitials = child.firstName
                  ? `${child.firstName[0]}${child.lastName ? child.lastName[0] : (child.firstName.length > 1 ? child.firstName[1] : '')}`
                  : (child.name ? child.name.slice(0, 2) : 'ST');
                const fullName = `${child.firstName || ''} ${child.lastName || child.name || 'Student'}`.trim();
                return (
                  <TouchableOpacity
                    key={child.id || idx}
                    style={[
                      styles.childDropdownItem,
                      isSelected && (isDarkMode ? styles.childDropdownItemActiveDark : styles.childDropdownItemActive),
                    ]}
                    onPress={() => {
                      setSelectedChildIndex(idx);
                      setIsChildDropdownOpen(false);
                      showToast(`Viewing ${fullName}`);
                    }}
                    activeOpacity={0.75}>
                    <View style={[styles.childDropdownAvatar, isDarkMode && { backgroundColor: 'rgba(176, 127, 168, 0.25)' }]}>
                      <Text style={[styles.childDropdownAvatarText, isDarkMode && { color: '#D8B4D2' }]}>{childInitials}</Text>
                    </View>
                    <Text style={[styles.childDropdownName, isDarkMode && styles.textWhite]} numberOfLines={1}>{fullName}</Text>
                    {isSelected && (
                      <IconComp name="checkmark-outline" size={16} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} style={{ marginLeft: 'auto' }} />
                    )}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={[styles.childDropdownDivider, isDarkMode && { backgroundColor: '#334155' }]} />

            <TouchableOpacity
              style={styles.linkAnotherChildBtn}
              onPress={() => {
                setIsChildDropdownOpen(false);
                setLinkChildError('');
                setLinkChildAdmission('');
                setLinkChildDob('');
                setIsLinkAnotherModalOpen(true);
              }}
              activeOpacity={0.8}>
              <IconComp name="add-outline" size={18} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
              <Text style={[styles.linkAnotherChildBtnText, isDarkMode && { color: '#D8B4D2' }]}>Link Another Child</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* 3. Dark Hero Student Banner Card (Matches Web - Image 1) */}
      <View style={[styles.darkHeroBannerCard, isDarkMode && styles.darkHeroBannerCardDark]}>
        <ProfileAvatar
          uri={studentPortalAvatarUri}
          initials={
            String(activeStudent?.firstName || '').trim()
              ? `${String(activeStudent.firstName).trim()[0]}${String(activeStudent?.lastName || '').trim() ? String(activeStudent.lastName).trim()[0] : (String(activeStudent?.name || '').trim().length > 1 ? String(activeStudent.name).trim()[1] : '')}`.toUpperCase()
              : (String(activeStudent?.name || '').trim() ? String(activeStudent.name).trim().slice(0, 2).toUpperCase() : 'ST')
          }
          size={50}
          borderRadius={16}
          backgroundColor="#B07FA8"
          containerStyle={styles.darkHeroAvatarCircle}
          textStyle={styles.darkHeroAvatarText}
        />
        <View style={{ flex: 1 }}>
          <Text style={styles.darkHeroStudentName} numberOfLines={1}>
            {`${activeStudent?.firstName || ''} ${activeStudent?.lastName || activeStudent?.name || 'Student'}`.trim()}
          </Text>
          <View style={styles.darkHeroSubRow}>
            <IconComp name="school-outline" size={14} color="#94A3B8" />
            <Text style={styles.darkHeroClassText}>
              {classDetails ? [classDetails.name, classDetails.section].filter(Boolean).join(' - ') : (activeStudent?.gradeClass || 'Class')}
            </Text>
            <Text style={styles.darkHeroBullet}>•</Text>
            <View style={styles.darkHeroIdBadge}>
              <Text style={styles.darkHeroIdText}>
                ID: {activeStudent?.admissionNumber || activeStudent?.rollNo || activeStudent?.id || 'ADM--001'}
              </Text>
            </View>
          </View>
          {Boolean(activeStudent) && (
            <View style={[styles.darkHeroSubRow, { alignItems: 'flex-start', flexWrap: 'nowrap', marginTop: 6 }]}>
              <View style={{ marginTop: 2 }}>
                <IconComp name="person-outline" size={14} color="#94A3B8" />
              </View>
              <Text style={[styles.darkHeroClassText, { flex: 1 }]}>
                Class In-charge:{' '}
                <Text style={{ color: '#FFFFFF', fontWeight: '800' }}>
                  {resolvedClassTeachers.length > 0
                    ? resolvedClassTeachers.map((t: any) => t.name).join(', ')
                    : 'Not assigned yet'}
                </Text>
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* 4. Outstanding / Overdue Fee Alert Banner (Web Parity with StudentOverview.jsx - Image 1 & 2) */}
      {(feeStats.unpaidCount > 0 || feeStats.pending > 0) && (
        <View
          style={[
            styles.feeAlertBannerCard,
            feeStats.overdueCount > 0 && styles.feeAlertBannerCardOverdue,
            isDarkMode && (feeStats.overdueCount > 0 ? styles.feeAlertBannerCardOverdueDark : styles.feeAlertBannerCardDark),
          ]}>
          <View style={styles.feeAlertTopContentRow}>
            <View
              style={[
                styles.feeAlertIconSquare,
                feeStats.overdueCount > 0 && styles.feeAlertIconSquareOverdue,
              ]}>
              <IconComp name="warning" size={20} color="#FFFFFF" />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                <View
                  style={[
                    styles.feeAlertBadgePill,
                    feeStats.overdueCount > 0 && styles.feeAlertBadgePillOverdue,
                  ]}>
                  <Text
                    style={[
                      styles.feeAlertBadgeText,
                      feeStats.overdueCount > 0 && styles.feeAlertBadgeTextOverdue,
                    ]}>
                    {feeStats.overdueCount > 0 ? '⚠️ ACTION REQUIRED: OVERDUE FEES' : '💳 PENDING FEE DUES'}
                  </Text>
                </View>
                {feeStats.overdueCount > 0 && (
                  <View style={styles.feeOverdueCountPill}>
                    <Text style={styles.feeOverdueCountPillText}>{feeStats.overdueCount} Overdue</Text>
                  </View>
                )}
              </View>

              <Text
                style={[
                  styles.feeAlertAmountTitle,
                  isDarkMode && styles.textWhite,
                ]}>
                ₹{feeStats.pending.toLocaleString()} {feeStats.overdueCount > 0 ? 'Outstanding Fee Balance' : 'Pending Fee Dues'}
              </Text>

              <Text
                style={[
                  styles.feeAlertDescription,
                  isDarkMode && styles.textMutedDark,
                ]}>
                {feeStats.overdueCount > 0
                  ? `There are ${feeStats.unpaidCount} unpaid fee invoice(s) for your child (${feeStats.overdueCount} past the due date). Please settle immediately.`
                  : `You have ${feeStats.unpaidCount} unpaid invoice(s) due by ${feeStats.earliestDueDate || 'the upcoming due date'}. Please complete payment.`}
              </Text>
            </View>
          </View>

          <TouchableOpacity
            style={[
              styles.feeAlertActionBtn,
              feeStats.overdueCount > 0 && styles.feeAlertActionBtnOverdue,
            ]}
            onPress={() => {
              setActiveAllModule('Fees & Payments');
              showToast('Viewing Fees & Invoices');
            }}
            activeOpacity={0.85}>
            <IconComp name="card-outline" size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
            <Text style={styles.feeAlertActionBtnText}>Pay Fees Now</Text>
            <IconComp name="arrow-forward" size={14} color="#FFFFFF" style={{ marginLeft: 6 }} />
          </TouchableOpacity>
        </View>
      )}

      {/* 5. Quick Access — 4 Core Items in Clean Single Row */}
      <View style={[
        styles.quickAccessCard,
        isDarkMode && styles.quickAccessCardDark,
      ]}>
        <Text style={[styles.quickAccessTitle, isDarkMode && styles.textWhite]}>
          Quick Access
        </Text>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
          {[
            {
              label: 'Attendance',
              icon: 'calendar-outline',
              color: '#059669',
              bg: isDarkMode ? 'rgba(16, 185, 129, 0.15)' : '#ECFDF5',
              onPress: () => {
                setActiveAllModule(null);
                setActiveBottomTab('Attendance');
                showToast('Viewing Attendance');
              },
            },
            {
              label: 'Fees',
              icon: 'card-outline',
              color: '#B07FA8',
              bg: isDarkMode ? 'rgba(176, 127, 168, 0.18)' : '#FAEDF7',
              onPress: () => {
                setActiveAllModule('Fees & Payments');
                showToast('Viewing Fees & Payments');
              },
            },
            {
              label: 'Homework',
              icon: 'book-outline',
              color: '#B07FA8',

              bg: isDarkMode ? 'rgba(176, 127, 168, 0.15)' : '#FAEDF7',
              onPress: () => {
                setActiveAllModule(null);
                setActiveBottomTab('Homework');
                showToast('Viewing Homework');
              },
            },
            {
              label: 'Timetable',
              icon: 'time-outline',
              color: '#B07FA8',
              bg: isDarkMode ? 'rgba(176, 127, 168, 0.15)' : '#FAEDF7',
              onPress: () => {
                setActiveAllModule('Timetable');
                showToast('Viewing Timetable');
              },
            },
          ].map((item, idx) => (
            <TouchableOpacity
              key={idx}
              style={[
                styles.quickAccessItemBtn,
                isDarkMode && styles.quickAccessItemBtnDark,
              ]}
              onPress={item.onPress}
              activeOpacity={0.75}>
              <View
                style={[
                  styles.quickAccessIconCircle,
                  { backgroundColor: item.bg },
                ]}>
                <IconComp name={item.icon} size={19} color={item.color} />
              </View>
              <Text
                style={[
                  styles.quickAccessItemLabel,
                  isDarkMode && styles.textWhite,
                ]}
                numberOfLines={1}>
                {item.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* 6. Attendance Summary Card (Matches Web - Image 2) */}
      <View style={[styles.overviewSectionCard, isDarkMode && styles.overviewSectionCardDark]}>
        <View style={styles.overviewSectionHeaderRow}>
          <IconComp name="calendar-outline" size={18} color="#EC4899" />
          <Text style={[styles.overviewSectionTitle, isDarkMode && styles.textWhite]}>Attendance Summary</Text>
        </View>

        {/* Circular Donut Indicator (Proportional Arc matching Web) */}
        <View style={styles.attendanceDonutWrapper}>
          {(() => {
            const pct = attendanceStats.total === 0
              ? 0
              : Math.max(0, Math.min(100, Number(attendanceStats.percentage) || 0));
            const ringColor = attendanceStats.total === 0
              ? (isDarkMode ? '#334155' : '#E2E8F0')
              : pct >= 90
                ? '#16A34A'
                : pct >= 75
                  ? '#CA8A04'
                  : '#DC2626';
            const trackColor = isDarkMode ? '#1E293B' : '#E2E8F0';
            const innerBg = isDarkMode ? '#0F172A' : '#FFFFFF';
            const rightDeg = -135 + (Math.min(pct, 50) / 50) * 180;
            const leftDeg = -135 + (Math.max(0, pct - 50) / 50) * 180;
            return (
              <View style={{ width: 96, height: 96, justifyContent: 'center', alignItems: 'center', position: 'relative' }}>
                {/* Track Ring */}
                <View style={{ position: 'absolute', width: 96, height: 96, borderRadius: 48, borderWidth: 9, borderColor: trackColor }} />
                {pct >= 100 ? (
                  <View style={{ position: 'absolute', width: 96, height: 96, borderRadius: 48, borderWidth: 9, borderColor: ringColor }} />
                ) : (
                  <>
                    {/* Right 0-50% Half */}
                    <View style={{ position: 'absolute', top: 0, right: 0, width: 48, height: 96, overflow: 'hidden' }}>
                      <View
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: -48,
                          width: 96,
                          height: 96,
                          borderRadius: 48,
                          borderWidth: 9,
                          borderColor: 'transparent',
                          borderTopColor: ringColor,
                          borderRightColor: ringColor,
                          transform: [{ rotate: `${rightDeg}deg` }],
                        }}
                      />
                    </View>
                    {/* Left 50-100% Half */}
                    {pct > 50 && (
                      <View style={{ position: 'absolute', top: 0, left: 0, width: 48, height: 96, overflow: 'hidden' }}>
                        <View
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: 96,
                            height: 96,
                            borderRadius: 48,
                            borderWidth: 9,
                            borderColor: 'transparent',
                            borderBottomColor: ringColor,
                            borderLeftColor: ringColor,
                            transform: [{ rotate: `${leftDeg}deg` }],
                          }}
                        />
                      </View>
                    )}
                  </>
                )}
                {/* Inner Cutout */}
                <View
                  style={{
                    width: 78,
                    height: 78,
                    borderRadius: 39,
                    backgroundColor: innerBg,
                    justifyContent: 'center',
                    alignItems: 'center',
                  }}>
                  <Text
                    style={[
                      styles.attendanceDonutText,
                      isDarkMode && styles.textWhite,
                      attendanceStats.total > 0 && {
                        color:
                          pct >= 90
                            ? isDarkMode ? '#4ADE80' : '#16A34A'
                            : pct >= 75
                              ? isDarkMode ? '#FACC15' : '#CA8A04'
                              : isDarkMode ? '#F87171' : '#DC2626',
                      },
                    ]}>
                    {attendanceStats.total === 0 ? '--' : `${attendanceStats.percentage}%`}
                  </Text>
                </View>
              </View>
            );
          })()}
        </View>

        {/* Triple Count Boxes: Present, Late, Absent */}
        <View style={styles.attSummaryTripleRow}>
          <View style={[styles.attSummaryBox, { backgroundColor: isDarkMode ? 'rgba(16, 185, 129, 0.12)' : '#F0FDF4', borderColor: isDarkMode ? 'rgba(16, 185, 129, 0.25)' : '#DCFCE7' }]}>
            <Text style={[styles.attSummaryBoxNumber, { color: isDarkMode ? '#4ADE80' : '#16A34A' }]}>{attendanceStats.present}</Text>
            <Text style={[styles.attSummaryBoxLabel, { color: isDarkMode ? '#4ADE80' : '#16A34A' }]}>PRESENT</Text>
          </View>
          <View style={[styles.attSummaryBox, { backgroundColor: isDarkMode ? 'rgba(234, 179, 8, 0.12)' : '#FEFCE8', borderColor: isDarkMode ? 'rgba(234, 179, 8, 0.25)' : '#FEF08A' }]}>
            <Text style={[styles.attSummaryBoxNumber, { color: isDarkMode ? '#FACC15' : '#CA8A04' }]}>{attendanceStats.late}</Text>
            <Text style={[styles.attSummaryBoxLabel, { color: isDarkMode ? '#FACC15' : '#CA8A04' }]}>LATE</Text>
          </View>
          <View style={[styles.attSummaryBox, { backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.12)' : '#FEF2F2', borderColor: isDarkMode ? 'rgba(239, 68, 68, 0.25)' : '#FEE2E2' }]}>
            <Text style={[styles.attSummaryBoxNumber, { color: isDarkMode ? '#F87171' : '#DC2626' }]}>{attendanceStats.absent}</Text>
            <Text style={[styles.attSummaryBoxLabel, { color: isDarkMode ? '#F87171' : '#DC2626' }]}>ABSENT</Text>
          </View>
        </View>

        {/* Bottom Banner Status matching Web Screenshot 2 */}
        {attendanceStats.total === 0 ? (
          <View style={[styles.attSummaryStatusBanner, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
            <Text style={[styles.attSummaryStatusBannerText, isDarkMode && styles.textMutedDark]}>
              NO ATTENDANCE RECORDED YET
            </Text>
          </View>
        ) : attendanceStats.percentage < 80 ? (
          <View style={[styles.attSummaryWarningBanner, isDarkMode && styles.attSummaryWarningBannerDark]}>
            <IconComp name="alert-circle" size={16} color={isDarkMode ? '#F87171' : '#DC2626'} style={{ marginRight: 6 }} />
            <Text style={[styles.attSummaryWarningBannerText, isDarkMode && { color: '#FCA5A5' }]}>
              Attendance has dropped below 80%. Please monitor.
            </Text>
          </View>
        ) : (
          <View style={[styles.attSummaryStatusBanner, { backgroundColor: isDarkMode ? 'rgba(16, 185, 129, 0.12)' : '#F0FDF4', borderColor: isDarkMode ? 'rgba(16, 185, 129, 0.25)' : '#DCFCE7' }]}>
            <IconComp name="checkmark-circle" size={14} color={isDarkMode ? '#4ADE80' : '#16A34A'} style={{ marginRight: 6 }} />
            <Text style={[styles.attSummaryStatusBannerText, { color: isDarkMode ? '#4ADE80' : '#16A34A' }]}>
              ATTENDANCE ON TRACK
            </Text>
          </View>
        )}
      </View>

      {/* 7. Recent Assessments Card (Matches Web - Image 2) */}
      <View style={[styles.overviewSectionCard, isDarkMode && styles.overviewSectionCardDark]}>
        <View style={styles.overviewSectionHeaderRow}>
          <IconComp name="trending-up-outline" size={18} color="#B07FA8" />
          <Text style={[styles.overviewSectionTitle, isDarkMode && styles.textWhite]}>Recent Assessments</Text>
        </View>

        {assessmentsList.length === 0 ? (
          <View style={styles.assessmentsEmptyContainer}>
            <View style={[styles.assessmentsEmptyIconCircle, isDarkMode && { backgroundColor: '#1E293B' }]}>
              <IconComp name="checkmark-circle-outline" size={32} color={isDarkMode ? '#64748B' : '#94A3B8'} />
            </View>
            <Text style={[styles.assessmentsEmptyTitle, isDarkMode && styles.textWhite]}>No Grades Yet</Text>
            <Text style={[styles.assessmentsEmptySub, isDarkMode && styles.textMutedDark]}>
              Assessments and grades will appear here once published by the teacher.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 8, marginTop: 4 }}>
            {assessmentsList.slice(0, 5).map((item, idx) => {
              const gInfo = getStudentGradeInfo(item, activeStudent?.id);
              const myGrade = gInfo.score;
              const maxMarks = Number(item.totalMarks || 100);
              const percentage = myGrade !== undefined ? Math.round((Number(myGrade) / maxMarks) * 100) : null;
              return (
                <View key={item.id || idx} style={[styles.assessmentRowItem, isDarkMode && styles.assessmentRowItemDark]}>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text style={[styles.assessmentRowTitle, isDarkMode && styles.textWhite]} numberOfLines={1}>
                      {item.title || item.name || 'Assessment'}
                    </Text>
                    <Text style={[styles.assessmentRowDate, isDarkMode && styles.textMutedDark]}>
                      {item.date || item.subject || 'Published'}
                    </Text>
                  </View>
                  {gInfo.absent ? (
                    <View
                      style={[
                        styles.assessmentGradePill,
                        { backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.15)' : '#FEF2F2', borderColor: isDarkMode ? 'rgba(239, 68, 68, 0.3)' : '#FECACA' },
                      ]}>
                      <Text style={[styles.assessmentGradePillText, { color: isDarkMode ? '#F87171' : '#DC2626' }]}>Absent</Text>
                    </View>
                  ) : myGrade !== undefined && percentage !== null ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={[styles.assessmentMarksText, isDarkMode && styles.textWhite]}>
                          {myGrade} <Text style={{ color: isDarkMode ? '#64748B' : '#94A3B8', fontSize: 11 }}>/ {maxMarks}</Text>
                        </Text>
                        <Text style={{ fontSize: 10, color: isDarkMode ? '#94A3B8' : '#64748B', fontWeight: '600' }}>Marks</Text>
                      </View>
                      <View
                        style={[
                          styles.assessmentGradePill,
                          percentage >= 80
                            ? { backgroundColor: isDarkMode ? 'rgba(16, 185, 129, 0.15)' : '#F0FDF4', borderColor: isDarkMode ? 'rgba(16, 185, 129, 0.3)' : '#BBF7D0' }
                            : percentage >= 50
                              ? { backgroundColor: isDarkMode ? 'rgba(234, 179, 8, 0.15)' : '#FEFCE8', borderColor: isDarkMode ? 'rgba(234, 179, 8, 0.3)' : '#FEF08A' }
                              : { backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.15)' : '#FEF2F2', borderColor: isDarkMode ? 'rgba(239, 68, 68, 0.3)' : '#FECACA' },
                        ]}>
                        <Text
                          style={[
                            styles.assessmentGradePillText,
                            {
                              color:
                                percentage >= 80
                                  ? (isDarkMode ? '#4ADE80' : '#16A34A')
                                  : percentage >= 50
                                    ? (isDarkMode ? '#FACC15' : '#CA8A04')
                                    : (isDarkMode ? '#F87171' : '#DC2626'),
                            },
                          ]}>
                          {percentage}%
                        </Text>
                      </View>
                    </View>
                  ) : (
                    <Text style={{ fontSize: 12, color: isDarkMode ? '#64748B' : '#94A3B8', fontWeight: '600' }}>Graded</Text>
                  )}
                </View>
              );
            })}
          </View>
        )}
      </View>
    </ScrollView>
  );

  // =========================================================================
  // RENDER: TAB 2 — ATTENDANCE (Web Source of Truth: src/pages/Parent/Attendance.jsx)
  // =========================================================================
  const formatSessionLabel = (session?: string) => {
    if (!session || typeof session !== 'string') return 'Full Day';
    const s = session.trim().toUpperCase();
    if (s === 'FN' || s === 'FORENOON' || s === 'FORENOON (FN)') return 'Forenoon (FN)';
    if (s === 'AN' || s === 'AFTERNOON' || s === 'AFTERNOON (AN)') return 'Afternoon (AN)';
    if (s === 'STANDARD' || s === 'FULL DAY') return 'Full Day';
    return 'Full Day';
  };

  const formatAttendanceDisplayDate = (dateString?: string) => {
    if (!dateString) return 'N/A';
    const clean = String(dateString).split('T')[0].split('_')[0];
    const parts = clean.split('-');
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const monthIndex = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const d = new Date(year, monthIndex, day);
      if (!isNaN(d.getTime())) {
        return `${days[d.getDay()]}, ${day} ${months[monthIndex]} ${year}`;
      }
    }
    return clean;
  };

  const renderAttendance = () => {
    // 1. Timeframe Filter Calculation (Matching web Attendance.jsx)
    const now = new Date();
    const recordsToFilter = attendanceRecords || [];

    const filteredRecords = recordsToFilter.filter((record: any) => {
      if (attTimeFilter === 'All Time') return true;
      const rawDate = record.date ? String(record.date).split('_')[0] : '';
      const recordDate = new Date(rawDate);
      if (isNaN(recordDate.getTime())) return true;

      if (attTimeFilter === 'This Week') {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(now.getDate() - 7);
        return recordDate >= sevenDaysAgo && recordDate <= now;
      }
      if (attTimeFilter === 'This Month') {
        return recordDate.getMonth() === now.getMonth() && recordDate.getFullYear() === now.getFullYear();
      }
      if (attTimeFilter === 'This Term') {
        const recordMonth = recordDate.getMonth();
        const nowMonth = now.getMonth();
        const recordTerm = recordMonth >= 3 && recordMonth <= 8 ? 1 : 2;
        const nowTerm = nowMonth >= 3 && nowMonth <= 8 ? 1 : 2;
        let recordAcademicYear = recordDate.getFullYear();
        if (recordMonth < 3) recordAcademicYear -= 1;
        let nowAcademicYear = now.getFullYear();
        if (nowMonth < 3) nowAcademicYear -= 1;
        return recordTerm === nowTerm && recordAcademicYear === nowAcademicYear;
      }
      return true;
    });

    // 2. Metrics calculation (Web Attendance.jsx: percentage is 100 when totalCount === 0)
    const presentCount = filteredRecords.filter((r: any) => String(r.status || '').toLowerCase() === 'present').length;
    const absentCount = filteredRecords.filter((r: any) => String(r.status || '').toLowerCase() === 'absent').length;
    const lateCount = filteredRecords.filter((r: any) => String(r.status || '').toLowerCase() === 'late').length;
    const totalCount = filteredRecords.length;
    const percentage = totalCount === 0
      ? (attTimeFilter === 'All Time' && attendanceStats.total > 0 ? attendanceStats.percentage : 100)
      : Math.round(((presentCount + lateCount) / totalCount) * 100);

    // Deterministic sort: Newest date first, FN before AN for same date (Matching web sortAttendanceRecords)
    const sessionPriority: Record<string, number> = { FN: 1, AN: 2, STANDARD: 3 };
    const sortedRecords = [...filteredRecords].sort((a: any, b: any) => {
      const dateA = a.date || '';
      const dateB = b.date || '';
      if (dateA !== dateB) return dateB.localeCompare(dateA);

      const priorityA = sessionPriority[String(a.session || '').toUpperCase()] || 4;
      const priorityB = sessionPriority[String(b.session || '').toUpperCase()] || 4;
      if (priorityA !== priorityB) return priorityA - priorityB;

      return String(a.id || '').localeCompare(String(b.id || ''));
    });

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Header Banner & Dropdown Row (Source of Truth: Screenshot 5 / Web Attendance.jsx) */}
        <View style={styles.webPageHeaderBox}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={styles.webPageHeaderTitle}>Detailed Attendance</Text>
              <Text style={styles.webPageHeaderSubtitle}>View your child's daily attendance records.</Text>
            </View>

            {/* Proper Mobile Dropdown Trigger (Source of Truth: Screenshot 5) */}
            <TouchableOpacity
              style={styles.webSelectDropdownTrigger}
              onPress={() => setShowAttDropdown(true)}
              activeOpacity={0.8}
              accessibilityLabel="Attendance Timeframe Dropdown">
              <Text style={styles.webSelectDropdownTriggerText}>{attTimeFilter}</Text>
              <IconComp name="chevron-down" size={16} color="#64748B" />
            </TouchableOpacity>
          </View>
        </View>

        {/* 4 Summary Metric Cards (Fixed equal widths across tab transitions) */}
        <View style={styles.attKpiRow}>
          <View style={[styles.attKpiTile, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDarkMode ? '#334155' : '#E2E8F0' }]}>
            <Text style={[styles.attKpiTileVal, { color: isDarkMode ? '#FFFFFF' : '#0F172A' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{percentage}%</Text>
            <Text style={styles.attKpiTileLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>OVERALL</Text>
          </View>
          <View style={[styles.attKpiTile, { backgroundColor: isDarkMode ? 'rgba(34, 197, 94, 0.12)' : '#F0FDF4', borderColor: isDarkMode ? 'rgba(34, 197, 94, 0.25)' : '#DCFCE7' }]}>
            <Text style={[styles.attKpiTileVal, { color: '#16A34A' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{presentCount}</Text>
            <Text style={[styles.attKpiTileLabel, { color: isDarkMode ? '#4ADE80' : '#166534' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>PRESENT</Text>
          </View>
          <View style={[styles.attKpiTile, { backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.12)' : '#FEF2F2', borderColor: isDarkMode ? 'rgba(239, 68, 68, 0.25)' : '#FEE2E2' }]}>
            <Text style={[styles.attKpiTileVal, { color: '#DC2626' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{absentCount}</Text>
            <Text style={[styles.attKpiTileLabel, { color: isDarkMode ? '#F87171' : '#991B1B' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>ABSENT</Text>
          </View>
          <View style={[styles.attKpiTile, { backgroundColor: isDarkMode ? 'rgba(245, 158, 11, 0.12)' : '#FFFBEB', borderColor: isDarkMode ? 'rgba(245, 158, 11, 0.25)' : '#FEF3C7' }]}>
            <Text style={[styles.attKpiTileVal, { color: '#D97706' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{lateCount}</Text>
            <Text style={[styles.attKpiTileLabel, { color: isDarkMode ? '#FBBF24' : '#92400E' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>LATE</Text>
          </View>
        </View>

        {/* Records Area (Source of Truth: Web Attendance.jsx) */}
        <View style={[styles.webAttendanceCardSection, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
          {sortedRecords.length === 0 ? (
            <View style={styles.webEmptyStateCard}>
              <IconComp name="calendar-outline" size={48} color={isDarkMode ? '#475569' : '#CBD5E1'} />
              <Text style={[styles.webEmptyStateTitle, isDarkMode && styles.textWhite]}>No Records Found</Text>
              <Text style={[styles.webEmptyStateSub, isDarkMode && styles.textMutedDark]}>No attendance records found for this period.</Text>
            </View>
          ) : (
            <View>
              {sortedRecords.map((rec: any, index: number) => {
                const s = String(rec.status || '').toUpperCase();
                const displayStatus = s === 'PRESENT' ? 'Present' : s === 'ABSENT' ? 'Absent' : s === 'LATE' ? 'Late' : (rec.status || 'Present');
                const isPresent = displayStatus === 'Present';
                const isAbsent = displayStatus === 'Absent';
                const isLate = displayStatus === 'Late';

                return (
                  <View
                    key={rec.id || `att_${index}`}
                    style={[
                      styles.webAttRecordRow,
                      isDarkMode && { backgroundColor: '#1E293B' },
                      index !== sortedRecords.length - 1 && [styles.webAttRecordRowBorder, isDarkMode && { borderBottomColor: '#334155' }],
                    ]}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, marginRight: 8 }}>
                      <View style={[styles.webAttCalendarIconBox, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
                        <IconComp name="calendar-outline" size={20} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={[styles.webAttRecordDateText, isDarkMode && styles.textWhite]}>
                            {formatAttendanceDisplayDate(rec.date)}
                          </Text>
                          <View style={[styles.webAttSessionBadge, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
                            <Text style={[styles.webAttSessionBadgeText, isDarkMode && { color: '#94A3B8' }]}>
                              {formatSessionLabel(rec.session)}
                            </Text>
                          </View>
                        </View>
                        {Boolean(rec.remark) && (
                          <Text style={[styles.webAttRemarkText, isDarkMode && { color: '#94A3B8' }]}>{rec.remark}</Text>
                        )}
                      </View>
                    </View>

                    <View
                      style={[
                        styles.webAttStatusPill,
                        isPresent && styles.webAttStatusPillPresent,
                        isAbsent && styles.webAttStatusPillAbsent,
                        isLate && styles.webAttStatusPillLate,
                        isDarkMode && {
                          backgroundColor: isPresent ? 'rgba(34, 197, 94, 0.15)' : isAbsent ? 'rgba(239, 68, 68, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                          borderColor: isPresent ? 'rgba(34, 197, 94, 0.3)' : isAbsent ? 'rgba(239, 68, 68, 0.3)' : 'rgba(245, 158, 11, 0.3)',
                        }
                      ]}>
                      <IconComp
                        name={
                          isPresent
                            ? 'checkmark-circle-outline'
                            : isAbsent
                              ? 'close-circle-outline'
                              : 'alert-circle-outline'
                        }
                        size={15}
                        color={
                          isPresent
                            ? '#16A34A'
                            : isAbsent
                              ? '#DC2626'
                              : '#D97706'
                        }
                      />
                      <Text
                        style={[
                          styles.webAttStatusPillText,
                          isPresent && { color: '#15803D' },
                          isAbsent && { color: '#B91C1C' },
                          isLate && { color: '#B45309' },
                          isDarkMode && {
                            color: isPresent ? '#4ADE80' : isAbsent ? '#F87171' : '#FBBF24',
                          }
                        ]}>
                        {displayStatus}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: TAB 3 — HOMEWORK (1:1 Web HomeworkOverview.jsx Parity with Status Dropdown)
  // =========================================================================
  const renderHomework = () => {
    const sid = String(activeStudent?.id || reportStudentId || '');
    const filtered = homeworkList.filter(hw => {
      const subText = String(hw.subjectName || hw.subjectCode || hw.subject || '').toLowerCase();
      const matchSearch =
        !homeworkSearch ||
        String(hw.title || '').toLowerCase().includes(homeworkSearch.toLowerCase()) ||
        subText.includes(homeworkSearch.toLowerCase());
      const isDone = isHomeworkDone(hw, sid);
      if (homeworkFilter === 'pending') return matchSearch && !isDone;
      if (homeworkFilter === 'completed') return matchSearch && isDone;
      return matchSearch;
    });

    const todayStr = new Date().toISOString().split('T')[0];
    const fmtGbDate = (v: any): string => {
      if (!v) return '';
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toLocaleDateString('en-GB');
    };
    const childDisplayName =
      activeStudent?.name ||
      (activeStudent?.firstName ? `${activeStudent.firstName} ${activeStudent.lastName || ''}`.trim() : null) ||
      'your child';

    const getStatusBadgeStyle = (st: string) => {
      if (st === 'In Progress') {
        return {
          bg: isDarkMode ? 'rgba(245, 158, 11, 0.18)' : '#FFFBEB',
          border: isDarkMode ? 'rgba(251, 191, 36, 0.4)' : '#FDE68A',
          text: isDarkMode ? '#FBBF24' : '#B45309',
        };
      }
      if (st === 'Completed') {
        return {
          bg: isDarkMode ? 'rgba(59, 130, 246, 0.18)' : '#EFF6FF',
          border: isDarkMode ? 'rgba(96, 165, 250, 0.4)' : '#BFDBFE',
          text: isDarkMode ? '#60A5FA' : '#1D4ED8',
        };
      }
      if (st === 'Submitted') {
        return {
          bg: isDarkMode ? 'rgba(16, 185, 129, 0.18)' : '#ECFDF5',
          border: isDarkMode ? 'rgba(52, 211, 153, 0.4)' : '#A7F3D0',
          text: isDarkMode ? '#4ADE80' : '#15803D',
        };
      }
      return {
        bg: isDarkMode ? '#1E293B' : '#F1F5F9',
        border: isDarkMode ? '#334155' : '#CBD5E1',
        text: isDarkMode ? '#E2E8F0' : '#334155',
      };
    };

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Header matching Web HomeworkOverview.jsx */}
        <View style={styles.webPageHeaderBox}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={styles.webPageHeaderTitle}>Homework & Assignments</Text>
              <Text style={styles.webPageHeaderSubtitle}>
                Track upcoming tasks and evaluations for {childDisplayName}.
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => fetchHomeworkList(true)}
              disabled={homeworkRefreshing}
              activeOpacity={0.8}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 10,
                backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                borderWidth: 1,
                borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                opacity: homeworkRefreshing ? 0.7 : 1,
              }}>
              {homeworkRefreshing ? (
                <ActivityIndicator size="small" color={isDarkMode ? '#CBD5E1' : '#475569'} />
              ) : (
                <IconComp name="refresh-outline" size={14} color={isDarkMode ? '#CBD5E1' : '#475569'} />
              )}
              <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>
                {homeworkRefreshing ? 'Refreshing...' : 'Refresh'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Homework List or Loading/Empty State */}
        <View style={{ marginTop: 4 }}>
          {homeworkLoading && homeworkList.length === 0 ? (
            <View style={styles.webHomeworkEmptyCard}>
              <ActivityIndicator size="large" color="#B07FA8" />
              <Text style={{ fontSize: 13, color: '#64748B', marginTop: 12, fontWeight: '600' }}>
                Loading assignments...
              </Text>
            </View>
          ) : filtered.length === 0 ? (
            <View style={styles.webHomeworkEmptyCard}>
              <IconComp name="checkmark-circle" size={52} color="#10B981" />
              <Text style={styles.webHomeworkEmptyTitle}>All caught up!</Text>
              <Text style={styles.webHomeworkEmptySubtitle}>
                No pending homework assignments found for this class.
              </Text>
            </View>
          ) : (
            filtered.map(hw => {
              const currentStatus = getHomeworkStatus(hw, sid);
              const statusPalette = getStatusBadgeStyle(currentStatus);
              const isOverdue = Boolean(
                hw.isOverdue ||
                (hw.dueDate && String(hw.dueDate).slice(0, 10) < todayStr && currentStatus !== 'Completed' && currentStatus !== 'Submitted')
              );
              const subjectLabel = hw.subjectName || hw.subjectCode || hw.subject || 'General';
              const rawAttList = Array.isArray(hw.attachments)
                ? hw.attachments
                : Array.isArray(hw.attachments?.files)
                  ? hw.attachments.files
                  : hw.attachmentUrl
                    ? [{ name: hw.attachmentName || 'Attachment', url: hw.attachmentUrl }]
                    : [];
              const attachments = rawAttList
                .map((att: any) => {
                  if (typeof att === 'string') {
                    return { name: att.split('/').pop() || 'Attachment', url: att };
                  }
                  const u = att?.url || att?.fileUrl || att?.uri || '';
                  return u ? { ...att, url: u, name: att?.name || att?.fileName || att?.originalName || 'Attachment' } : null;
                })
                .filter(Boolean);
              const isDropdownOpen = openHwDropdownId === String(hw.id);
              const isUpdating = updatingHwId === String(hw.id);

              return (
                <View key={hw.id} style={styles.homeworkCard}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                    <View
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: 12,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: isOverdue
                          ? (isDarkMode ? 'rgba(239, 68, 68, 0.18)' : '#FEF2F2')
                          : (isDarkMode ? 'rgba(176, 127, 168, 0.18)' : '#FAEDF7'),
                      }}>
                      <IconComp name="document-text-outline" size={20} color={isOverdue ? '#EF4444' : '#B07FA8'} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <Text style={styles.homeworkTitleText}>{hw.title}</Text>
                        {Number(hw.maxMarks) > 0 && (
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 4,
                              paddingHorizontal: 8,
                              paddingVertical: 2,
                              borderRadius: 999,
                              backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                            }}>
                            <IconComp name="ribbon-outline" size={11} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                            <Text style={{ fontSize: 10, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>
                              {hw.maxMarks} Marks
                            </Text>
                          </View>
                        )}
                      </View>

                      {!!hw.description && (
                        <Text style={[styles.homeworkDescText, { marginTop: 4 }]}>
                          {hw.description}
                        </Text>
                      )}
                    </View>
                  </View>

                  {!!hw.remarks && (
                    <View
                      style={{
                        marginTop: 10,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderRadius: 10,
                        backgroundColor: isDarkMode ? '#131B2E' : '#F8FAFC',
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                      }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#B07FA8', marginBottom: 2 }}>
                        Teacher's Remarks:
                      </Text>
                      <Text style={{ fontSize: 12, fontStyle: 'italic', color: isDarkMode ? '#CBD5E1' : '#334155' }}>
                        "{hw.remarks}"
                      </Text>
                    </View>
                  )}

                  {(hw.submission?.grade || hw.submission?.feedback) && (
                    <View
                      style={{
                        marginTop: 10,
                        padding: 10,
                        borderRadius: 10,
                        backgroundColor: isDarkMode ? 'rgba(16, 185, 129, 0.14)' : '#F0FDF4',
                        borderWidth: 1,
                        borderColor: isDarkMode ? 'rgba(52, 211, 153, 0.35)' : '#BBF7D0',
                      }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: isDarkMode ? '#4ADE80' : '#15803D', marginBottom: 2 }}>
                        Teacher Evaluation:
                      </Text>
                      {!!hw.submission?.grade && (
                        <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#4ADE80' : '#15803D' }}>
                          Grade / Marks: {hw.submission.grade}
                        </Text>
                      )}
                      {!!hw.submission?.feedback && (
                        <Text style={{ fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#334155', marginTop: 2 }}>
                          {hw.submission.feedback}
                        </Text>
                      )}
                    </View>
                  )}

                  {/* Meta badges + Attachments */}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                    <View style={styles.subjectTagBox}>
                      <Text style={styles.subjectTagText}>{subjectLabel}</Text>
                    </View>
                    {!!hw.className && (
                      <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0' }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>{hw.className}</Text>
                      </View>
                    )}
                    {!!hw.assignedDate && (
                      <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0' }}>
                        <Text style={{ fontSize: 11, fontWeight: '600', color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                          Assigned: {fmtGbDate(hw.assignedDate)}
                        </Text>
                      </View>
                    )}
                    {attachments.map((att: any, idx: number) => (
                      <TouchableOpacity
                        key={idx}
                        onPress={() => att?.url && handleOpenDocument(att.url, att.name || 'Attachment')}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                          backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.18)' : '#FAEDF7',
                          borderWidth: 1,
                          borderColor: isDarkMode ? 'rgba(176, 127, 168, 0.4)' : '#E5C9E0',
                        }}>
                        <IconComp name="attach-outline" size={12} color="#B07FA8" />
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#B07FA8' }}>{att?.name || 'Attachment'}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  {/* Due Date & Status Dropdown Selector (matching Web Image 2) */}
                  <View
                    style={{
                      marginTop: 12,
                      paddingTop: 12,
                      borderTopWidth: 1,
                      borderTopColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                    }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <IconComp name="time-outline" size={15} color={isOverdue ? '#EF4444' : (isDarkMode ? '#94A3B8' : '#475569')} />
                        <Text style={{ fontSize: 12, fontWeight: '700', color: isOverdue ? '#EF4444' : (isDarkMode ? '#CBD5E1' : '#334155') }}>
                          Due: {hw.dueDate ? fmtGbDate(hw.dueDate) : 'No date'}
                        </Text>
                      </View>

                      <TouchableOpacity
                        disabled={isUpdating}
                        activeOpacity={0.8}
                        onPress={() => setOpenHwDropdownId(isDropdownOpen ? null : String(hw.id))}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          minWidth: 146,
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderRadius: 10,
                          backgroundColor: statusPalette.bg,
                          borderWidth: 1,
                          borderColor: statusPalette.border,
                          opacity: isUpdating ? 0.6 : 1,
                        }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: statusPalette.text }}>
                          {currentStatus}
                        </Text>
                        {isUpdating ? (
                          <ActivityIndicator size="small" color={statusPalette.text} />
                        ) : (
                          <IconComp name={isDropdownOpen ? 'chevron-up' : 'chevron-down'} size={15} color={statusPalette.text} />
                        )}
                      </TouchableOpacity>
                    </View>

                    {isDropdownOpen && (
                      <View
                        style={{
                          marginTop: 8,
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                          overflow: 'hidden',
                        }}>
                        {HOMEWORK_STATUS_OPTIONS.map((option, optIdx) => {
                          const isSelected = option === currentStatus;
                          return (
                            <TouchableOpacity
                              key={option}
                              activeOpacity={0.8}
                              onPress={() => handleUpdateHomeworkStatus(hw, option)}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                paddingHorizontal: 14,
                                paddingVertical: 10,
                                backgroundColor: isSelected ? '#B07FA8' : 'transparent',
                                borderBottomWidth: optIdx === HOMEWORK_STATUS_OPTIONS.length - 1 ? 0 : 1,
                                borderBottomColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                              }}>
                              <Text
                                style={{
                                  fontSize: 13,
                                  fontWeight: isSelected ? '800' : '600',
                                  color: isSelected ? '#FFFFFF' : (isDarkMode ? '#E2E8F0' : '#1E293B'),
                                }}>
                                {option}
                              </Text>
                              {isSelected && <IconComp name="checkmark" size={16} color="#FFFFFF" />}
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                  </View>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: TAB 4 — MESSAGES / STAFF CHAT (1:1 Web Parity with src/pages/Parent/Chat.jsx)
  // =========================================================================
  const renderMessages = () => {
    const rawList = conversations.length > 0 ? conversations : teachersList.map((t: any) => ({
      id: t.id,
      teacherId: t.id,
      teacherName: t.name || `${t.firstName || ''} ${t.lastName || ''}`.trim() || 'Teacher',
      role: t.role || t.designation || 'Teacher',
      unreadCount: 0,
      lastMessage: null,
      lastMessageTime: null,
      studentId: activeStudent?.id,
      studentName: activeStudent?.name,
      avatar: (t.name || t.firstName || 'T').charAt(0).toUpperCase(),
      color: t.color || '#B07FA8',
      roomId: null,
      rawRoom: null,
    }));

    const filteredConversations = rawList.filter((c: any) => {
      if (!chatSearchText.trim()) return true;
      const q = chatSearchText.toLowerCase();
      return (
        (c.teacherName && c.teacherName.toLowerCase().includes(q)) ||
        (c.role && c.role.toLowerCase().includes(q)) ||
        (c.lastMessage && c.lastMessage.toLowerCase().includes(q))
      );
    });

    const filteredChannels = channels.filter((ch: any) => {
      if (!chatSearchText.trim()) return true;
      const q = chatSearchText.toLowerCase();
      return (
        (ch.name && ch.name.toLowerCase().includes(q)) ||
        (ch.className && ch.className.toLowerCase().includes(q)) ||
        (ch.description && ch.description.toLowerCase().includes(q))
      );
    });

    const currentTeacherName = activeConversation?.teacherName || selectedTeacher?.name || 'Teacher';
    const currentTeacherAvatar = (currentTeacherName || 'T').charAt(0).toUpperCase();

    // 1. MASTER ROSTER VIEW (Visible when no chat or channel is currently open)
    if (!activeConversation && !activeChannel) {
      return (
        <View style={{ flex: 1, backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 85 }}>
          {/* Header: Staff Chat matching Screenshot */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12, marginTop: 4 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 22, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', letterSpacing: -0.4 }}>
                Staff Chat
              </Text>
              <Text style={{ fontSize: 13, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 2 }}>
                Communicate directly with teachers.
              </Text>
            </View>
            <TouchableOpacity
              onPress={handleRefreshMessages}
              disabled={messagesRefreshing}
              activeOpacity={0.8}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 10,
                backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                borderWidth: 1,
                borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                opacity: messagesRefreshing ? 0.7 : 1,
              }}>
              {messagesRefreshing ? (
                <ActivityIndicator size="small" color={isDarkMode ? '#CBD5E1' : '#475569'} />
              ) : (
                <IconComp name="refresh-outline" size={14} color={isDarkMode ? '#CBD5E1' : '#475569'} />
              )}
              <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>
                {messagesRefreshing ? 'Refreshing...' : 'Refresh'}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Messaging Main Container Card */}
          <View style={{ flex: 1, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#F1F5F9', elevation: 1, shadowColor: isDarkMode ? '#000' : '#64748B', shadowOpacity: 0.04, shadowRadius: 3 }}>
            {/* Top Bar: Title & Sub-tabs */}
            <View style={{ padding: 14, borderBottomWidth: 1, borderBottomColor: isDarkMode ? '#1E293B' : '#F1F5F9' }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', marginBottom: 10 }}>
                Messaging
              </Text>

              {/* Segmented Sub-tabs Row */}
              <View style={{ flexDirection: 'row', backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', borderRadius: 10, padding: 3, marginBottom: 10 }}>
                <TouchableOpacity
                  style={[
                    { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 8 },
                    chatSubTab === 'dms' && { backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 2, elevation: 1 },
                  ]}
                  onPress={() => {
                    setChatSubTab('dms');
                    setActiveChannel(null);
                  }}
                  activeOpacity={0.8}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: chatSubTab === 'dms' ? (isDarkMode ? '#F8FAFC' : '#0F172A') : (isDarkMode ? '#94A3B8' : '#64748B') }}>
                    Staff DMs
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 8 },
                    chatSubTab === 'channels' && { backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 2, elevation: 1 },
                  ]}
                  onPress={() => {
                    setChatSubTab('channels');
                    setActiveConversation(null);
                  }}
                  activeOpacity={0.8}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: chatSubTab === 'channels' ? (isDarkMode ? '#F8FAFC' : '#0F172A') : (isDarkMode ? '#94A3B8' : '#64748B') }}>
                    Channels
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Search Input Box */}
              <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderRadius: 10, borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0', paddingHorizontal: 10, height: 38 }}>
                <IconComp name="search-outline" size={16} color="#94A3B8" />
                <RNTextInput
                  style={{ flex: 1, fontSize: 12, color: isDarkMode ? '#F8FAFC' : '#0F172A', marginLeft: 8, paddingVertical: 0 }}
                  placeholder={chatSubTab === 'dms' ? 'Search teachers...' : 'Search channels...'}
                  placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                  value={chatSearchText}
                  onChangeText={setChatSearchText}
                />
                {chatSearchText ? (
                  <TouchableOpacity onPress={() => setChatSearchText('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <IconComp name="close-circle" size={16} color="#94A3B8" />
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>

            {/* SUB-TAB 1: STAFF DMS LIST */}
            {chatSubTab === 'dms' ? (
              <ScrollView style={{ flex: 1, padding: 12 }} showsVerticalScrollIndicator={false}>
                {loadingConversations && rawList.length === 0 ? (
                  <View style={{ padding: 30, alignItems: 'center' }}>
                    <ActivityIndicator size="small" color="#B07FA8" />
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 8 }}>Loading teachers...</Text>
                  </View>
                ) : filteredConversations.length === 0 ? (
                  <View style={{ padding: 40, alignItems: 'center' }}>
                    <IconComp name="chatbubbles-outline" size={40} color={isDarkMode ? '#475569' : '#CBD5E1'} />
                    <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B', marginTop: 10 }}>No teachers found</Text>
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 4, textAlign: 'center' }}>
                      {chatSearchText ? 'Try a different search term.' : 'Assigned teachers will appear here.'}
                    </Text>
                  </View>
                ) : (
                  filteredConversations.map((conv: any) => {
                    const initial = (conv.teacherName || 'T').charAt(0).toUpperCase();
                    return (
                      <TouchableOpacity
                        key={conv.roomId || conv.teacherId || conv.id}
                        style={[
                          styles.msgRosterCard,
                          activeConversation?.roomId === conv.roomId && styles.msgRosterCardActive,
                        ]}
                        onPress={() => handleSelectConversation(conv)}
                        activeOpacity={0.75}>
                        <View style={[styles.msgAvatarCircle, { backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#faedf7' }]}>
                          <Text style={[styles.msgAvatarText, { color: isDarkMode ? '#D8B4D2' : '#B07FA8' }]}>{initial}</Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }} numberOfLines={1}>
                              {conv.teacherName}
                            </Text>
                            {conv.unreadCount > 0 && (
                              <View style={styles.msgUnreadBadgePill}>
                                <Text style={styles.msgUnreadBadgeText}>{conv.unreadCount}</Text>
                              </View>
                            )}
                          </View>
                          <Text style={{ fontSize: 11, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 2 }}>{conv.role || 'Teacher'}</Text>
                          {conv.lastMessage ? (
                            <Text style={{ fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#94A3B8', marginTop: 3 }} numberOfLines={1}>
                              {conv.lastMessage}
                            </Text>
                          ) : null}
                        </View>
                        <IconComp name="chevron-forward-outline" size={16} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
                      </TouchableOpacity>
                    );
                  })
                )}
              </ScrollView>
            ) : (
              /* SUB-TAB 2: CHANNELS LIST */
              <ScrollView style={{ flex: 1, padding: 12 }} showsVerticalScrollIndicator={false}>
                {loadingChannels ? (
                  <View style={{ padding: 30, alignItems: 'center' }}>
                    <ActivityIndicator size="small" color="#B07FA8" />
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 8 }}>Loading broadcast channels...</Text>
                  </View>
                ) : filteredChannels.length === 0 ? (
                  <View style={{ padding: 40, alignItems: 'center' }}>
                    <IconComp name="megaphone-outline" size={40} color={isDarkMode ? '#475569' : '#CBD5E1'} />
                    <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B', marginTop: 10 }}>No channels available</Text>
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 4, textAlign: 'center' }}>
                      Broadcast announcements will appear when published.
                    </Text>
                  </View>
                ) : (
                  filteredChannels.map((ch: any) => (
                    <TouchableOpacity
                      key={ch.id}
                      style={[
                        styles.msgRosterCard,
                        activeChannel?.id === ch.id && styles.msgRosterCardActive,
                      ]}
                      onPress={() => {
                        setActiveChannel(ch);
                        loadChannelPosts(ch.id);
                      }}
                      activeOpacity={0.75}>
                      <View style={[styles.msgAvatarCircle, { backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#faedf7' }]}>
                        <Text style={[styles.msgAvatarText, { color: isDarkMode ? '#D8B4D2' : '#B07FA8' }]}>#</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }} numberOfLines={1}>
                          {ch.name}
                        </Text>
                        <Text style={{ fontSize: 11, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 2 }}>
                          {ch.className ? `Class: ${ch.className}` : 'School Broadcast Channel'}
                        </Text>
                        {ch.description ? (
                          <Text style={{ fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#94A3B8', marginTop: 3 }} numberOfLines={1}>
                            {ch.description}
                          </Text>
                        ) : null}
                      </View>
                      <IconComp name="chevron-forward-outline" size={16} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
                    </TouchableOpacity>
                  ))
                )}
              </ScrollView>
            )}
          </View>
        </View>
      );
    }

    return (
      <View style={{ flex: 1, backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC' }}>
        <View style={{ flex: 1, paddingHorizontal: 16, paddingTop: 10, paddingBottom: isKeyboardVisible ? 8 : 85 }}>
          {activeConversation ? (
            /* DETAIL CHAT VIEW: STAFF DM CONVERSATION (1:1 with Web Right Pane) */
            <View style={{ flex: 1, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#F1F5F9', elevation: 1, shadowColor: isDarkMode ? '#000' : '#64748B', shadowOpacity: 0.04, shadowRadius: 3 }}>
              {/* Chat Top Header: [< Back] [Avatar] [Teacher Name] ● Staff */}
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: isDarkMode ? '#1E293B' : '#F1F5F9', backgroundColor: isDarkMode ? '#131B2E' : '#FAFAFA', borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
                <TouchableOpacity
                  style={{ padding: 6, marginRight: 6 }}
                  onPress={handleExitConversation}
                  activeOpacity={0.7}>
                  <IconComp name="arrow-back" size={22} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                </TouchableOpacity>

                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#faedf7', justifyContent: 'center', alignItems: 'center', marginRight: 10 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#D8B4D2' : '#B07FA8' }}>{currentTeacherAvatar}</Text>
                </View>

                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }} numberOfLines={1}>
                    {currentTeacherName}
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#16A34A' }} />
                    <Text style={{ fontSize: 11, color: isDarkMode ? '#94A3B8' : '#64748B', fontWeight: '600' }}>Staff</Text>
                  </View>
                </View>

                <TouchableOpacity
                  onPress={handleRefreshMessages}
                  disabled={messagesRefreshing}
                  activeOpacity={0.75}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={{
                    padding: 7,
                    borderRadius: 10,
                    backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    marginLeft: 8,
                    opacity: messagesRefreshing ? 0.7 : 1,
                  }}>
                  {messagesRefreshing ? (
                    <ActivityIndicator size="small" color={isDarkMode ? '#CBD5E1' : '#475569'} />
                  ) : (
                    <IconComp name="refresh-outline" size={17} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                  )}
                </TouchableOpacity>
              </View>

              {/* Quick Teacher Switcher Strip (Allows instant toggle between teachers e.g. anu vs Savitha C) */}
              {conversations.length > 1 && (
                <View style={{ borderBottomWidth: 1, borderBottomColor: isDarkMode ? '#1E293B' : '#F1F5F9', backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', paddingVertical: 6, paddingHorizontal: 10 }}>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                    {conversations.map((c: any) => {
                      const isCurrent = (activeConversation?.roomId && activeConversation.roomId === c.roomId) || (activeConversation?.teacherId && activeConversation.teacherId === c.teacherId);
                      const init = (c.teacherName || 'T').charAt(0).toUpperCase();
                      return (
                        <TouchableOpacity
                          key={c.roomId || c.teacherId || c.id}
                          style={[
                            { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 16, backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0', gap: 6 },
                            isCurrent && { backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.22)' : '#faedf7', borderColor: '#B07FA8' },
                          ]}
                          onPress={() => handleSelectConversation(c)}
                          activeOpacity={0.75}>
                          <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: isCurrent ? '#B07FA8' : (isDarkMode ? '#475569' : '#CBD5E1'), justifyContent: 'center', alignItems: 'center' }}>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: '#FFFFFF' }}>{init}</Text>
                          </View>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: isCurrent ? (isDarkMode ? '#D8B4D2' : '#B07FA8') : (isDarkMode ? '#CBD5E1' : '#64748B') }}>
                            {c.teacherName}
                          </Text>
                          {c.unreadCount > 0 && (
                            <View style={{ backgroundColor: '#EF4444', borderRadius: 8, paddingHorizontal: 4, paddingVertical: 1 }}>
                              <Text style={{ fontSize: 9, fontWeight: '800', color: '#FFFFFF' }}>{c.unreadCount}</Text>
                            </View>
                          )}
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>
              )}

              {/* Messages Stream ScrollView */}
              <ScrollView
                ref={messagesScrollRef}
                style={{ flex: 1, backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC' }}
                contentContainerStyle={{
                  padding: 14,
                  flexGrow: 1,
                  justifyContent: chatMessages.length === 0 ? 'center' : 'flex-start',
                }}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                onContentSizeChange={() => {
                  messagesScrollRef.current?.scrollToEnd({ animated: false });
                }}>
                {loadingMessages ? (
                  <View style={{ alignItems: 'center', paddingVertical: 30 }}>
                    <ActivityIndicator size="small" color="#B07FA8" />
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 8 }}>Loading messages...</Text>
                  </View>
                ) : chatMessages.length === 0 ? (
                  <View style={{ alignItems: 'center', paddingVertical: 30 }}>
                    <IconComp name="chatbubble-outline" size={40} color={isDarkMode ? '#475569' : '#CBD5E1'} />
                    <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B', marginTop: 10 }}>
                      No messages yet.
                    </Text>
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 4 }}>
                      Say hello to start the conversation.
                    </Text>
                  </View>
                ) : (
                  (() => {
                    let lastDateStr: string | null = null;
                    return chatMessages.map((msg: any, idx: number) => {
                      const isMe = msg.sender === 'Parent' || msg.senderRole === 'parent' || msg.sender === 'parent';
                      const isDeleted = Boolean(msg.deleted || msg.isDeletedForEveryone);
                      const isEditingThis = Boolean(editingMessage && editingMessage.id === (msg.id || idx));
                      const canEditThis = !isDeleted && canEditParentMessage(msg);
                      const msgDate = msg.createdAt ? new Date(msg.createdAt).toDateString() : '';
                      const showSeparator = msgDate && msgDate !== lastDateStr;
                      if (showSeparator) {
                        lastDateStr = msgDate;
                      }

                      return (
                        <React.Fragment key={msg.id || idx}>
                          {showSeparator && (
                            <View style={styles.dateSeparatorContainer}>
                              <View style={styles.dateSeparatorPill}>
                                <Text style={styles.dateSeparatorText}>{formatDateSeparator(msg.createdAt)}</Text>
                              </View>
                            </View>
                          )}

                          <View
                            style={[
                              styles.chatBubbleRow,
                              isMe ? { justifyContent: 'flex-end' } : { justifyContent: 'flex-start' },
                            ]}>
                            {/* Action buttons (Me) */}
                            {isMe && !isDeleted && activeActionMsgId === (msg.id || idx) && (
                              <View style={styles.chatMsgActionsWrapper}>
                                {msg.text ? (
                                  <TouchableOpacity
                                    style={styles.chatMsgActionBtn}
                                    onPress={() => handleCopyMessage(msg.text || '')}
                                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                    <IconComp name="copy-outline" size={13} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                                  </TouchableOpacity>
                                ) : null}
                                <TouchableOpacity
                                  style={styles.chatMsgActionBtn}
                                  onPress={() => handleReplyMessage(msg)}
                                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                  <IconComp name="arrow-undo-outline" size={13} color="#B07FA8" />
                                </TouchableOpacity>
                                {canEditThis && (
                                  <TouchableOpacity
                                    style={styles.chatMsgActionBtn}
                                    onPress={() => handleStartEditMessage(msg)}
                                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                    <IconComp name="create-outline" size={13} color="#B07FA8" />
                                  </TouchableOpacity>
                                )}
                                <TouchableOpacity
                                  style={[styles.chatMsgActionBtn, { borderColor: isDarkMode ? '#7F1D1D' : '#FEE2E2' }]}
                                  onPress={() => handleDeleteMessage(msg)}
                                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                  <IconComp name="trash-outline" size={13} color="#EF4444" />
                                </TouchableOpacity>
                              </View>
                            )}

                            <TouchableOpacity
                              activeOpacity={0.9}
                              onPress={() => {
                                if (!isEditingThis) {
                                  setActiveActionMsgId(prev => (prev === (msg.id || idx) ? null : (msg.id || idx)));
                                }
                              }}
                              style={[
                                styles.chatBubble,
                                isMe ? styles.chatBubbleMe : styles.chatBubbleTeacher,
                              ]}>
                              {isDeleted ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, opacity: 0.78 }}>
                                  <IconComp name="ban-outline" size={14} color={isMe ? '#FFFFFF' : '#64748B'} />
                                  <Text style={[styles.chatBubbleText, { fontStyle: 'italic' }, isMe && { color: '#FFFFFF' }]}>
                                    This message was deleted
                                  </Text>
                                </View>
                              ) : isEditingThis ? (
                                <View style={{ minWidth: 200, gap: 8 }}>
                                  <RNTextInput
                                    style={{
                                      borderRadius: 10,
                                      paddingHorizontal: 10,
                                      paddingVertical: 7,
                                      fontSize: 13,
                                      backgroundColor: 'rgba(255,255,255,0.94)',
                                      color: '#0F172A',
                                      minHeight: 38,
                                    }}
                                    multiline
                                    autoFocus
                                    value={editingMessage?.text || ''}
                                    onChangeText={txt => setEditingMessage(prev => (prev ? { ...prev, text: txt } : prev))}
                                  />
                                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                                    <TouchableOpacity
                                      onPress={handleCancelEditMessage}
                                      disabled={savingEdit}
                                      style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 8,
                                        backgroundColor: 'rgba(15, 23, 42, 0.22)',
                                      }}>
                                      <Text style={{ fontSize: 11, fontWeight: '600', color: '#FFFFFF' }}>Cancel</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                      onPress={() => { void handleSaveEditMessage(); }}
                                      disabled={savingEdit || !String(editingMessage?.text || '').trim()}
                                      style={{
                                        paddingHorizontal: 12,
                                        paddingVertical: 5,
                                        borderRadius: 8,
                                        backgroundColor: '#FFFFFF',
                                        opacity: savingEdit || !String(editingMessage?.text || '').trim() ? 0.6 : 1,
                                      }}>
                                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#8C5E85' }}>
                                        {savingEdit ? 'Saving...' : 'Save'}
                                      </Text>
                                    </TouchableOpacity>
                                  </View>
                                </View>
                              ) : (
                                <>
                                  {/* Quoted Reply Snippet */}
                                  {msg.replyTo && (
                                    <View style={[styles.chatQuotedReplyBox, isMe ? styles.chatQuotedReplyBoxMe : styles.chatQuotedReplyBoxTeacher]}>
                                      <View style={[styles.chatQuotedReplyBar, isMe ? styles.chatQuotedReplyBarMe : styles.chatQuotedReplyBarTeacher]} />
                                      <View style={{ flex: 1 }}>
                                        <Text style={[styles.chatQuotedReplySender, isMe ? styles.chatQuotedReplySenderMe : styles.chatQuotedReplySenderTeacher]}>
                                          {msg.replyTo.sender || 'Reply'}
                                        </Text>
                                        <Text style={[styles.chatQuotedReplyText, isMe ? styles.chatQuotedReplyTextMe : styles.chatQuotedReplyTextTeacher]} numberOfLines={1}>
                                          {msg.replyTo.text}
                                        </Text>
                                      </View>
                                    </View>
                                  )}

                                  {/* Media Attachment: Image */}
                                  {msg.mediaType === 'image' && msg.mediaUrl && (
                                    <TouchableOpacity
                                      style={{ marginBottom: 6 }}
                                      activeOpacity={0.9}
                                      onPress={() => setPreviewMediaModal({ url: msg.mediaUrl, type: 'image', title: msg.mediaName || 'Photo' })}>
                                      <FitMediaImage uri={msg.mediaUrl} maxWidth={214} maxHeight={250} />
                                    </TouchableOpacity>
                                  )}

                                  {/* Media Attachment: Audio / Voice Note */}
                                  {msg.mediaType === 'audio' && (
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 2, width: 214, maxWidth: '100%', overflow: 'hidden' }}>
                                      <TouchableOpacity
                                        style={[styles.voicePlayBtn, isMe ? styles.voicePlayBtnMe : styles.voicePlayBtnTeacher]}
                                        onPress={() => togglePlayVoice(msg.id || String(idx), msg.mediaUrl, msg.seconds || 4, msg.localUri)}
                                        activeOpacity={0.8}>
                                        <IconComp
                                          name={playingAudioId === (msg.id || String(idx)) ? 'pause' : 'play'}
                                          size={16}
                                          color={isMe ? '#FFFFFF' : '#B07FA8'}
                                          style={playingAudioId === (msg.id || String(idx)) ? undefined : { marginLeft: 2 }}
                                        />
                                      </TouchableOpacity>
                                      <View style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 22 }}>
                                          {[8, 14, 18, 12, 16, 20, 10, 15, 21, 13, 17, 11, 16, 9].map((h, i) => (
                                            <View
                                              key={i}
                                              style={{
                                                width: 3,
                                                height: playingAudioId === (msg.id || String(idx)) ? Math.max(6, Math.round(h * (i % 2 === 0 ? 1.15 : 0.75))) : h,
                                                borderRadius: 2,
                                                backgroundColor: isMe
                                                  ? (playingAudioId === (msg.id || String(idx)) && i < 8 ? '#FFFFFF' : 'rgba(255,255,255,0.72)')
                                                  : (playingAudioId === (msg.id || String(idx)) && i < 8 ? '#B07FA8' : (isDarkMode ? '#CBD5E1' : '#B07FA8')),
                                              }}
                                            />
                                          ))}
                                        </View>
                                        <Text style={{ fontSize: 10, fontWeight: '600', color: isMe ? 'rgba(255,255,255,0.88)' : (isDarkMode ? '#94A3B8' : '#64748B'), marginTop: 3 }}>
                                          {playingAudioId === (msg.id || String(idx))
                                            ? 'Playing...'
                                            : (audioDurationsMap[msg.id || String(idx)] || msg.mediaDuration || 'Voice note')}
                                        </Text>
                                      </View>
                                    </View>
                                  )}

                                  {/* Media Attachment: Document */}
                                  {msg.mediaType === 'document' && msg.mediaUrl && (
                                    <TouchableOpacity
                                      style={styles.chatDocAttachmentCard}
                                      onPress={() => handleOpenDocument(msg.mediaUrl, msg.mediaName || 'Document')}>
                                      <IconComp name="document-text-outline" size={20} color={isMe ? '#FFFFFF' : '#B07FA8'} />
                                      <View style={{ flex: 1 }}>
                                        <Text style={[styles.chatDocName, isMe && { color: '#FFFFFF' }]} numberOfLines={1}>
                                          {msg.mediaName || 'Document'}
                                        </Text>
                                        <Text style={{ fontSize: 10, color: isMe ? 'rgba(255,255,255,0.7)' : (isDarkMode ? '#94A3B8' : '#64748B') }}>Tap to view / download</Text>
                                      </View>
                                    </TouchableOpacity>
                                  )}

                                  {/* Text message */}
                                  {msg.text ? (
                                    <Text style={[styles.chatBubbleText, isMe && { color: '#FFFFFF' }]}>
                                      {msg.text}
                                    </Text>
                                  ) : null}
                                </>
                              )}

                              {/* Message Footer: Edited + Time + Seen Ticks */}
                              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: isMe ? 'flex-end' : 'flex-start', marginTop: 4 }}>
                                <Text style={[styles.chatBubbleTime, isMe ? styles.chatBubbleTimeMe : styles.chatBubbleTimeTeacher]}>
                                  {msg.editedAt && !isDeleted ? 'edited · ' : ''}
                                  {msg.time || (msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')}
                                </Text>
                                {isMe && (
                                  <Text style={styles.chatCheckmarksMe}> ✓✓</Text>
                                )}
                              </View>
                            </TouchableOpacity>

                            {/* Action buttons (Teacher / Non-Me) */}
                            {!isMe && !isDeleted && activeActionMsgId === (msg.id || idx) && (
                              <View style={styles.chatMsgActionsWrapper}>
                                {msg.text ? (
                                  <TouchableOpacity
                                    style={styles.chatMsgActionBtn}
                                    onPress={() => handleCopyMessage(msg.text || '')}
                                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                    <IconComp name="copy-outline" size={13} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                                  </TouchableOpacity>
                                ) : null}
                                <TouchableOpacity
                                  style={styles.chatMsgActionBtn}
                                  onPress={() => handleReplyMessage(msg)}
                                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                  <IconComp name="arrow-undo-outline" size={13} color="#B07FA8" />
                                </TouchableOpacity>
                                <TouchableOpacity
                                  style={[styles.chatMsgActionBtn, { borderColor: isDarkMode ? '#7F1D1D' : '#FEE2E2' }]}
                                  onPress={() => handleDeleteMessage(msg)}
                                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                  <IconComp name="trash-outline" size={13} color="#EF4444" />
                                </TouchableOpacity>
                              </View>
                            )}
                          </View>
                        </React.Fragment>
                      );
                    });
                  })()
                )}
              </ScrollView>

              {/* WhatsApp-Style Reply Preview Banner */}
              {replyingToMessage && (
                <View style={styles.chatReplyPreviewBanner}>
                  <View style={styles.chatReplyPreviewContent}>
                    <Text style={styles.chatReplyPreviewHeader} numberOfLines={1}>
                      Replying to {replyingToMessage.sender}
                    </Text>
                    <Text style={styles.chatReplyPreviewSnippet} numberOfLines={1}>
                      {replyingToMessage.text}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.chatReplyPreviewCloseBtn}
                    onPress={() => setReplyingToMessage(null)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <IconComp name="close" size={16} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                  </TouchableOpacity>
                </View>
              )}

              {/* Pending Media Preview Bar */}
              {pendingMedia && (
                <View style={styles.chatPendingMediaBar}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                    <View style={styles.chatPendingMediaIconCircle}>
                      <IconComp
                        name={pendingMedia.type === 'audio' ? 'mic' : pendingMedia.type === 'image' ? 'image-outline' : 'document-outline'}
                        size={16}
                        color="#B07FA8"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.chatPendingMediaName} numberOfLines={1}>{pendingMedia.name}</Text>
                      <Text style={styles.chatPendingMediaSub}>
                        {pendingMedia.type === 'audio' ? `Voice recording (${pendingMedia.duration || '0:04'})` : `${((pendingMedia.size || 0) / 1024).toFixed(1)} KB`}
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity
                    onPress={() => setPendingMedia(null)}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    style={styles.chatPendingMediaCloseBtn}>
                    <IconComp name="close" size={16} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                  </TouchableOpacity>
                </View>
              )}

              {/* Docked Composer Input Area */}
              {isVoiceRecording ? (
                <View style={styles.chatVoiceRecordingBar}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={styles.voiceRecordingDot} />
                    <Text style={styles.voiceRecordingText}>
                      Recording... {`${Math.floor(recordingSeconds / 60)}:${String(recordingSeconds % 60).padStart(2, '0')}`}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <TouchableOpacity
                      style={styles.voiceCancelBtn}
                      onPress={cancelVoiceRecording}>
                      <Text style={styles.voiceCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.voiceStopBtn}
                      onPress={stopVoiceRecording}>
                      <IconComp name="stop" size={14} color="#FFFFFF" />
                    </TouchableOpacity>
                  </View>
                </View>
              ) : (
                <View style={styles.chatComposerRow}>
                  {/* Attachment Icon */}
                  <TouchableOpacity
                    style={styles.chatAttachBtn}
                    onPress={handlePickAttachment}
                    activeOpacity={0.7}>
                    <IconComp name="attach-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                  </TouchableOpacity>

                  {/* Text Input */}
                  <FocusTextInput
                    style={styles.chatComposerInput}
                    placeholder="Type a message..."
                    placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                    value={chatMessageText}
                    onChangeText={setChatMessageText}
                    onFocus={() => {
                      setTimeout(() => messagesScrollRef.current?.scrollToEnd({ animated: true }), 160);
                    }}
                  />

                  {/* Mic or Send button depending on content */}
                  {chatMessageText.trim() || pendingMedia ? (
                    <TouchableOpacity
                      style={[styles.chatSendBtn, sendingMsg && { opacity: 0.6 }]}
                      disabled={sendingMsg}
                      onPress={() => handleSendMessage()}
                      activeOpacity={0.8}>
                      {sendingMsg ? (
                        <ActivityIndicator size="small" color="#FFFFFF" />
                      ) : (
                        <IconComp name="send" size={16} color="#FFFFFF" />
                      )}
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={styles.chatMicBtn}
                      onPress={startVoiceRecording}
                      activeOpacity={0.8}>
                      <IconComp name="mic" size={19} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </View>
          ) : activeChannel ? (
            /* DETAIL CHAT VIEW: BROADCAST CHANNEL VIEW (1:1 with Web Channels Pane) */
            <View style={{ flex: 1, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#F1F5F9', elevation: 1, shadowColor: isDarkMode ? '#000' : '#64748B', shadowOpacity: 0.04, shadowRadius: 3 }}>
              {/* Channel Top Header: [< Back] [#] [Channel Name] */}
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: isDarkMode ? '#1E293B' : '#F1F5F9', backgroundColor: isDarkMode ? '#131B2E' : '#FAFAFA', borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
                <TouchableOpacity
                  style={{ padding: 6, marginRight: 6 }}
                  onPress={handleExitConversation}
                  activeOpacity={0.7}>
                  <IconComp name="arrow-back" size={22} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                </TouchableOpacity>

                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#faedf7', justifyContent: 'center', alignItems: 'center', marginRight: 10 }}>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: isDarkMode ? '#D8B4D2' : '#B07FA8' }}>#</Text>
                </View>

                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }} numberOfLines={1}>
                    {activeChannel.name}
                  </Text>
                  <Text style={{ fontSize: 11, color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                    {activeChannel.className ? `Class: ${activeChannel.className}` : 'School Broadcast Channel'}
                  </Text>
                </View>

                <TouchableOpacity
                  onPress={handleRefreshMessages}
                  disabled={messagesRefreshing}
                  activeOpacity={0.75}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={{
                    padding: 7,
                    borderRadius: 10,
                    backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    marginLeft: 8,
                    opacity: messagesRefreshing ? 0.7 : 1,
                  }}>
                  {messagesRefreshing ? (
                    <ActivityIndicator size="small" color={isDarkMode ? '#CBD5E1' : '#475569'} />
                  ) : (
                    <IconComp name="refresh-outline" size={17} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                  )}
                </TouchableOpacity>
              </View>

              {/* Channel Announcements Feed */}
              <ScrollView
                style={{ flex: 1, backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC' }}
                contentContainerStyle={{
                  padding: 14,
                  flexGrow: 1,
                  justifyContent: channelPosts.length === 0 ? 'center' : 'flex-start',
                }}
                showsVerticalScrollIndicator={false}>
                {loadingMessages ? (
                  <View style={{ alignItems: 'center', paddingVertical: 30 }}>
                    <ActivityIndicator size="small" color="#B07FA8" />
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 8 }}>Loading announcements...</Text>
                  </View>
                ) : channelPosts.length === 0 ? (
                  <View style={{ alignItems: 'center', paddingVertical: 30 }}>
                    <IconComp name="megaphone-outline" size={40} color={isDarkMode ? '#475569' : '#CBD5E1'} />
                    <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B', marginTop: 10 }}>
                      No announcements yet.
                    </Text>
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 4 }}>
                      Important notices posted to this channel will appear here.
                    </Text>
                  </View>
                ) : (
                  channelPosts.map((post: any, idx: number) => (
                    <View key={post.id || idx} style={{ marginBottom: 12 }}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#B07FA8', marginBottom: 2 }}>
                        {post.senderName || 'School Staff'}
                      </Text>
                      <View style={[styles.chatBubble, styles.chatBubbleTeacher, { maxWidth: '90%' }]}>
                        <Text style={styles.chatBubbleText}>{post.text}</Text>
                        <Text style={styles.chatBubbleTime}>
                          {post.time || (post.createdAt ? new Date(post.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')}
                        </Text>
                      </View>
                    </View>
                  ))
                )}
              </ScrollView>

              {/* Read-Only Notice (Matching Web Line 672) */}
              <View style={{ padding: 12, backgroundColor: isDarkMode ? '#131B2E' : '#F8FAFC', borderTopWidth: 1, borderTopColor: isDarkMode ? '#1E293B' : '#E2E8F0', alignItems: 'center', borderBottomLeftRadius: 16, borderBottomRightRadius: 16 }}>
                <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B', fontWeight: '600' }}>
                  Channels are read-only. Announcements appear here.
                </Text>
              </View>
            </View>
          ) : null}

        </View>
      </View>
    );
  };

  // =========================================================================
  // RENDER: TAB 5 — ALL MODULES (Admin Parity Design: 2-Column Grid, Search, Pagination)
  // =========================================================================
  const renderAllModules = () => (
    <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
      <ModuleHeaderCard
        icon="apps-outline"
        title="All Modules"
        badgeText={moduleSearchQuery.trim() ? `${filteredModules.length} Found` : `${allModulesList.length} Available`}
        subtitle="Browse and access all specialized student & parent services."
      />

      {/* Module Search Bar (Matching Admin Exactly) */}
      <View style={styles.searchFilterBoxContainer}>
        <SearchInputBox
          wrapperStyle={styles.searchInputWrapper}
          style={styles.searchTextInput}
          placeholder="Search modules..."
          value={moduleSearchQuery}
          onChangeText={(txt: string) => {
            setModuleSearchQuery(txt);
            setModulePage(1);
          }}
          onClear={() => {
            setModuleSearchQuery('');
            setModulePage(1);
          }}
        />
      </View>

      {/* 2-Column Responsive Grid matching Admin Exactly */}
      {paginatedModules.length > 0 ? (
        <View style={styles.modulesGridContainer}>
          {paginatedModules.map(mod => {
            const modCount = parentModuleBadges[mod.name] || 0;
            return (
              <TouchableOpacity
                key={mod.name}
                style={styles.moduleGridCard}
                onPress={() => {
                  markModuleSeen(mod.name);
                  setActiveAllModule(mod.name);
                }}
                activeOpacity={0.75}>
                <View style={styles.moduleCardTopRow}>
                  <View style={[styles.moduleIconBoxCircle, { backgroundColor: isDarkMode ? `${mod.color}25` : `${mod.color}15` }]}>
                    <IconComp name={mod.icon} size={20} color={mod.color} />
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {modCount > 0 && (
                      <View
                        style={{
                          minWidth: 20,
                          height: 20,
                          paddingHorizontal: 6,
                          borderRadius: 10,
                          backgroundColor: '#EF4444',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}>
                        <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '800' }}>
                          {modCount > 99 ? '99+' : modCount}
                        </Text>
                      </View>
                    )}
                    <IconComp name="chevron-forward-outline" size={14} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
                  </View>
                </View>
                <Text style={styles.moduleGridTitleText} numberOfLines={2}>
                  {mod.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : (
        <View style={styles.emptyModuleCardContainer}>
          <IconComp name="search-outline" size={32} color="#94A3B8" />
          <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#334155', marginTop: 10 }}>
            No modules found
          </Text>
          <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 4, textAlign: 'center' }}>
            No services match "{moduleSearchQuery}". Tap below to clear search.
          </Text>
          <TouchableOpacity
            style={{ marginTop: 12, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#faedf7', borderRadius: 8 }}
            onPress={() => {
              setModuleSearchQuery('');
              setModulePage(1);
            }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#B07FA8' }}>Clear Search</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Pagination Controls */}
      <PaginationControls
        currentPage={modulePage}
        totalPages={totalModulePages}
        totalItems={filteredModules.length}
        pageSize={MODULE_PAGE_SIZE}
        onPageChange={setModulePage}
      />
    </ScrollView>
  );

  // =========================================================================
  // RENDER: MODULE — TRANSPORT (Web Source of Truth: src/pages/Parent/ParentTransport.jsx & Screenshot)
  // =========================================================================
  const renderTransportModule = () => {
    const resolvedChildName =
      activeStudent?.name ||
      (activeStudent?.firstName ? `${activeStudent.firstName} ${activeStudent.lastName || ''}`.trim() : null) ||
      'Student';

    const formatDisplayDate = (dateString: any): string => {
      if (!dateString) return '—';
      try {
        const parts = String(dateString).split('T')[0].split('-');
        if (parts.length === 3) {
          const year = parseInt(parts[0], 10);
          const month = parseInt(parts[1], 10);
          const day = parseInt(parts[2], 10);
          if (!isNaN(day) && !isNaN(month) && !isNaN(year)) {
            return `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${year}`;
          }
        }
        const d = new Date(dateString);
        if (!isNaN(d.getTime())) {
          return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
        }
        return String(dateString);
      } catch {
        return String(dateString);
      }
    };

    const targetStudentId = activeStudent?.id || activeStudent?.studentId;
    const matchingItem =
      transportItems.find((i: any) => i.studentId === targetStudentId) ||
      (transportItems.length > 0 ? transportItems[0] : null);

    return (
      <ScrollView
        contentContainerStyle={styles.tabScrollContentWithFloatingNav}
        showsVerticalScrollIndicator={false}
        refreshControl={pullRefresh}>
        {/* Header Section matching Web ParentTransport.jsx & Screenshot */}
        <View
          style={[
            styles.libraryHeaderCard,
            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
          ]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
              <View
                style={[
                  styles.libraryHeaderIconBox,
                  isDarkMode
                    ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' }
                    : { backgroundColor: '#faedf7' },
                ]}>
                <IconComp name="bus-outline" size={24} color="#B07FA8" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.libraryHeaderTitle, isDarkMode && styles.textWhite]}>
                  Transport
                </Text>
                <Text
                  style={[styles.libraryHeaderSubtitle, isDarkMode && { color: '#94A3B8' }]}
                  numberOfLines={2}>
                  School bus details for{' '}
                  <Text style={[{ fontWeight: '700', color: '#334155' }, isDarkMode && { color: '#CBD5E1' }]}>
                    {resolvedChildName}
                  </Text>
                </Text>
              </View>
            </View>

            <TouchableOpacity
              style={[
                styles.libraryRefreshBtn,
                isDarkMode && { backgroundColor: '#334155', borderColor: '#475569' },
                transportRefreshing && { opacity: 0.7 },
              ]}
              onPress={() => fetchMyTransport(true)}
              disabled={transportRefreshing}
              activeOpacity={0.7}>
              {transportRefreshing ? (
                <ActivityIndicator size="small" color={isDarkMode ? '#CBD5E1' : '#475569'} />
              ) : (
                <IconComp name="reload-outline" size={14} color={isDarkMode ? '#CBD5E1' : '#475569'} />
              )}
              <Text style={[styles.libraryRefreshBtnText, isDarkMode && { color: '#CBD5E1' }]}>
                {transportRefreshing ? 'Refreshing...' : 'Refresh'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Content Loading State */}
        {transportLoading && !transportRefreshing ? (
          <View
            style={[
              styles.libraryEmptyCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <ActivityIndicator size="large" color="#B07FA8" style={{ marginBottom: 12 }} />
            <Text style={[{ fontSize: 14, color: '#64748B' }, isDarkMode && { color: '#94A3B8' }]}>
              Loading transport details...
            </Text>
          </View>
        ) : transportError ? (
          <View
            style={[
              styles.libraryEmptyCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.libraryEmptyIconBox,
                { backgroundColor: isDarkMode ? '#450a0a' : '#FEF2F2' },
              ]}>
              <IconComp name="alert-circle-outline" size={28} color="#DC2626" />
            </View>
            <Text style={[styles.libraryEmptyTitle, { color: '#DC2626' }]}>
              Failed to Load Transport
            </Text>
            <Text style={[styles.libraryEmptySubtitle, isDarkMode && { color: '#94A3B8' }]}>
              {transportError}
            </Text>
            <TouchableOpacity
              style={[styles.libraryRefreshBtn, { marginTop: 14, backgroundColor: '#B07FA8', borderColor: '#B07FA8' }]}
              onPress={() => fetchMyTransport(true)}>
              <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : !matchingItem || !matchingItem.assigned ? (
          <View
            style={[
              styles.libraryEmptyCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.libraryEmptyIconBox,
                isDarkMode ? { backgroundColor: '#334155' } : { backgroundColor: '#F1F5F9' },
              ]}>
              <IconComp name="bus-outline" size={32} color="#94A3B8" />
            </View>
            <Text style={[styles.libraryEmptyTitle, isDarkMode && styles.textWhite]}>
              {resolvedChildName} is not using school transport
            </Text>
            <Text style={[styles.libraryEmptySubtitle, isDarkMode && { color: '#94A3B8' }]}>
              If you need a bus, please contact the school office. Once a bus is assigned, the details will appear here.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 16, marginBottom: 24 }}>
            {/* Main Bus Details Card */}
            <View
              style={[
                styles.transportMainCard,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              {/* Bus Header: Bus Number & Active Badge */}
              <View style={[styles.transportCardHeader, isDarkMode && { borderBottomColor: '#334155' }]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.transportBusLabel}>BUS NUMBER</Text>
                  <Text
                    style={[
                      styles.transportBusNumber,
                      isDarkMode && styles.textWhite,
                    ]}>
                    {matchingItem.busNumber || 'Not assigned'}
                  </Text>
                  {matchingItem.busModel ? (
                    <Text style={[styles.transportBusModel, isDarkMode && { color: '#94A3B8' }]}>
                      {matchingItem.busModel}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.transportActiveBadge}>
                  <Text style={styles.transportActiveBadgeText}>Active</Text>
                </View>
              </View>

              {/* 6 Info Tiles Grid */}
              <View style={styles.transportTilesGrid}>
                {/* 1. Bus Route */}
                <View
                  style={[
                    styles.transportTile,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}>
                  <View
                    style={[
                      styles.transportTileIconBox,
                      isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#faedf7' },
                    ]}>
                    <IconComp name="git-branch-outline" size={18} color="#B07FA8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.transportTileLabel}>BUS ROUTE</Text>
                    <Text
                      style={[styles.transportTileValue, isDarkMode && styles.textWhite]}
                      numberOfLines={2}>
                      {matchingItem.routeName || '—'}
                    </Text>
                  </View>
                </View>

                {/* 2. Bus Stop */}
                <View
                  style={[
                    styles.transportTile,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}>
                  <View
                    style={[
                      styles.transportTileIconBox,
                      isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#faedf7' },
                    ]}>
                    <IconComp name="location-outline" size={18} color="#B07FA8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.transportTileLabel}>BUS STOP</Text>
                    <Text
                      style={[styles.transportTileValue, isDarkMode && styles.textWhite]}
                      numberOfLines={2}>
                      {matchingItem.stopName || '—'}
                    </Text>
                  </View>
                </View>

                {/* 3. Distance */}
                <View
                  style={[
                    styles.transportTile,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}>
                  <View
                    style={[
                      styles.transportTileIconBox,
                      isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#faedf7' },
                    ]}>
                    <IconComp name="speedometer-outline" size={18} color="#B07FA8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.transportTileLabel}>DISTANCE</Text>
                    <Text
                      style={[styles.transportTileValue, isDarkMode && styles.textWhite]}
                      numberOfLines={1}>
                      {matchingItem.distanceLabel || (matchingItem.distanceKm ? `${matchingItem.distanceKm} KM` : '—')}
                    </Text>
                  </View>
                </View>

                {/* 4. Travel Mode */}
                <View
                  style={[
                    styles.transportTile,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}>
                  <View
                    style={[
                      styles.transportTileIconBox,
                      isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#faedf7' },
                    ]}>
                    <IconComp name="swap-horizontal-outline" size={18} color="#B07FA8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.transportTileLabel}>TRAVEL MODE</Text>
                    <Text
                      style={[styles.transportTileValue, isDarkMode && styles.textWhite]}
                      numberOfLines={1}>
                      {matchingItem.travelMode || '—'}
                    </Text>
                  </View>
                </View>

                {/* 5. Effective From */}
                <View
                  style={[
                    styles.transportTile,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}>
                  <View
                    style={[
                      styles.transportTileIconBox,
                      isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#faedf7' },
                    ]}>
                    <IconComp name="calendar-outline" size={18} color="#B07FA8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.transportTileLabel}>EFFECTIVE FROM</Text>
                    <Text
                      style={[styles.transportTileValue, isDarkMode && styles.textWhite]}
                      numberOfLines={1}>
                      {formatDisplayDate(matchingItem.effectFrom)}
                    </Text>
                  </View>
                </View>

                {/* 6. Driver */}
                <View
                  style={[
                    styles.transportTile,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}>
                  <View
                    style={[
                      styles.transportTileIconBox,
                      isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#faedf7' },
                    ]}>
                    <IconComp name="person-outline" size={18} color="#B07FA8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.transportTileLabel}>DRIVER</Text>
                    <Text
                      style={[styles.transportTileValue, isDarkMode && styles.textWhite]}
                      numberOfLines={1}>
                      {matchingItem.driverName || '—'}
                    </Text>
                  </View>
                </View>
              </View>

              {/* Call Driver Button */}
              {matchingItem.driverPhone ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
                  <TouchableOpacity
                    style={styles.transportCallBtn}
                    onPress={() => {
                      const phone = String(matchingItem.driverPhone || '').replace(/\D/g, '');
                      if (phone) Linking.openURL(`tel:${phone}`);
                    }}
                    activeOpacity={0.8}>
                    <IconComp name="call" size={16} color="#FFFFFF" />
                    <Text style={styles.transportCallBtnText}>
                      Call driver ({matchingItem.driverPhone})
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {/* Transport Fee Section */}
              <View
                style={[
                  styles.transportFeeSection,
                  isDarkMode && { borderTopColor: '#334155' },
                ]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 }}>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: '#B07FA8' }}>₹</Text>
                  <Text
                    style={[
                      styles.transportFeeTitle,
                      isDarkMode && styles.textWhite,
                    ]}>
                    Transport Fee
                  </Text>
                </View>

                {!matchingItem.fees || matchingItem.fees.length === 0 ? (
                  <Text style={[{ fontSize: 13, color: '#64748B' }, isDarkMode && { color: '#94A3B8' }]}>
                    The school has not set a transport fee for this bus stop yet.
                  </Text>
                ) : (
                  <View
                    style={[
                      styles.transportFeeTableCard,
                      isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                    ]}>
                    {/* Table Header */}
                    <View
                      style={[
                        styles.transportFeeTableHeader,
                        isDarkMode && { backgroundColor: '#1E293B', borderBottomColor: '#334155' },
                      ]}>
                      <Text style={[styles.transportFeeHeaderCell, { flex: 0.35 }]}>DUE DATE</Text>
                      <Text style={[styles.transportFeeHeaderCell, { flex: 0.4 }]}>FEE</Text>
                      <Text style={[styles.transportFeeHeaderCell, { flex: 0.25, textAlign: 'right' }]}>AMOUNT</Text>
                    </View>

                    {/* Fee Rows */}
                    {matchingItem.fees.map((fee: any, idx: number) => (
                      <View
                        key={idx}
                        style={[
                          styles.transportFeeTableRow,
                          idx > 0 && { borderTopWidth: 1, borderTopColor: isDarkMode ? '#1E293B' : '#F1F5F9' },
                        ]}>
                        <View style={{ flex: 0.35 }}>
                          <Text style={[styles.transportFeeDateText, isDarkMode && { color: '#CBD5E1' }]}>
                            {formatDisplayDate(fee.dueDate)}
                          </Text>
                        </View>
                        <View style={{ flex: 0.4 }}>
                          <Text style={[styles.transportFeeNameText, isDarkMode && styles.textWhite]}>
                            {fee.name || 'Transport Fee'}
                          </Text>
                          {fee.academicYear ? (
                            <Text style={styles.transportFeeYearText}>
                              {fee.academicYear}
                            </Text>
                          ) : null}
                        </View>
                        <View style={{ flex: 0.25 }}>
                          <Text
                            style={[
                              styles.transportFeeAmountText,
                              isDarkMode && styles.textWhite,
                            ]}>
                            ₹{(fee.amount || 0).toLocaleString('en-IN')}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            </View>
          </View>
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 1 — MY CHILDREN (Matching Website & User Screenshots 1 - 2)
  // =========================================================================
  const renderMyChildrenModule = () => {
    const effectiveChildren = children || [];
    const totalChildrenCount = effectiveChildren.length + manualSiblings.length;
    const activeStudentName = activeStudent
      ? `${activeStudent.firstName || ''} ${activeStudent.lastName || activeStudent.name || ''}`.trim()
      : 'Student';

    return (
      <ScrollView
        contentContainerStyle={styles.tabScrollContentWithFloatingNav}
        showsVerticalScrollIndicator={false}
        refreshControl={pullRefresh}>
        {/* Top Header Section (Web Responsive Conversion) */}
        <View style={styles.myChildrenHeaderSection}>
          <View style={{ width: '100%', marginBottom: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text style={[styles.myChildrenTitleText, isDarkMode && styles.textWhite]}>My Children</Text>
              <View
                style={[
                  styles.childCountPillBadge,
                  isDarkMode
                    ? { backgroundColor: 'rgba(176, 127, 168, 0.2)', borderColor: 'rgba(176, 127, 168, 0.4)' }
                    : { backgroundColor: '#faedf7', borderColor: '#eec9db' },
                ]}>
                <Text style={[styles.childCountPillText, isDarkMode && { color: '#eec9db' }]}>
                  {totalChildrenCount} {totalChildrenCount === 1 ? 'Child' : 'Children'} Linked
                </Text>
              </View>
            </View>
            <Text style={[styles.myChildrenSubtitleText, isDarkMode && { color: '#94A3B8' }]}>
              Manage your enrolled students and siblings. Switch active profile to view specific academic reports.
            </Text>
          </View>

          {/* + Link / Add Child Button */}
          <TouchableOpacity
            style={styles.linkAddChildMainBtn}
            onPress={() => {
              setEditingSiblingId(null);
              setLinkChildAdmission('');
              setLinkChildDob('');
              setAddOrLinkTab('link_enrolled');
              setLinkChildError('');
              setIsAddOrLinkModalOpen(true);
            }}
            activeOpacity={0.85}>
            <IconComp name="add-outline" size={18} color="#FFFFFF" />
            <Text style={styles.linkAddChildMainBtnText}>Link / Add Child</Text>
          </TouchableOpacity>
        </View>

        {/* 3 Summary KPI Cards (Web Responsive 2-Row Layout) */}
        <View style={styles.myChildrenKpiGrid}>
          <View style={styles.myChildrenKpiRowTop}>
            {/* Card 1: Enrolled in School */}
            <View
              style={[
                styles.myChildrenKpiCardHalf,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              <View
                style={[
                  styles.myChildrenKpiIconBox,
                  isDarkMode ? { backgroundColor: 'rgba(22, 163, 74, 0.2)' } : { backgroundColor: '#DCFCE7' },
                ]}>
                <IconComp name="school-outline" size={22} color={isDarkMode ? '#4ADE80' : '#16A34A'} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.myChildrenKpiLabel}>ENROLLED IN SCHOOL</Text>
                <Text style={[styles.myChildrenKpiValue, isDarkMode && styles.textWhite]}>
                  {effectiveChildren.length}
                </Text>
              </View>
            </View>

            {/* Card 2: Other Siblings */}
            <View
              style={[
                styles.myChildrenKpiCardHalf,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              <View
                style={[
                  styles.myChildrenKpiIconBox,
                  isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#FAEDF7' },
                ]}>
                <IconComp name="people-outline" size={22} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.myChildrenKpiLabel}>OTHER SIBLINGS</Text>
                <Text style={[styles.myChildrenKpiValue, isDarkMode && styles.textWhite]}>
                  {manualSiblings.length}
                </Text>
              </View>
            </View>
          </View>

          {/* Card 3: Currently Viewing */}
          <View style={[styles.myChildrenKpiViewingCard, { backgroundColor: '#B07FA8' }]}>
            <View style={styles.myChildrenViewingIconCircle}>
              <IconComp name="sparkles" size={20} color="#FFFFFF" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.myChildrenViewingLabel}>CURRENTLY VIEWING</Text>
              <Text style={styles.myChildrenViewingValue} numberOfLines={1}>
                {activeStudentName}
              </Text>
            </View>
          </View>
        </View>

        {/* SECTION 1: Enrolled Students */}
        <View style={{ marginBottom: 28 }}>
          <View style={{ marginBottom: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <IconComp name="school-outline" size={18} color="#B07FA8" />
              <Text style={[styles.myChildrenSectionTitle, isDarkMode && styles.textWhite]}>
                Enrolled Students
              </Text>
            </View>
            <Text style={[styles.myChildrenSectionSub, isDarkMode && { color: '#94A3B8' }]}>
              Active student profiles with synchronized attendance, homework, report cards, and fee records.
            </Text>
          </View>

          {/* Enrolled Students Card List */}
          {effectiveChildren.length === 0 ? (
            <View
              style={[
                styles.myChildrenEmptyCard,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              <IconComp name="people-outline" size={40} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
              <Text
                style={[
                  { fontSize: 15, fontWeight: '700', color: '#64748B', marginTop: 10 },
                  isDarkMode && styles.textWhite,
                ]}>
                No Children Linked Yet
              </Text>
              <Text style={{ fontSize: 12, color: '#94A3B8', textAlign: 'center', marginTop: 4 }}>
                Tap "+ Link / Add Child" above to link your student using their Date of Birth.
              </Text>
            </View>
          ) : (
            <View style={{ gap: 16 }}>
              {effectiveChildren.map((child, idx) => {
                const isActive = selectedChildIndex === idx;
                const fullName = `${child.firstName || ''} ${child.lastName || child.name || 'Student'}`.trim();
                const initials = (child.firstName || child.name || 'ST').substring(0, 2).toUpperCase();
                const className = child.gradeClass || child.className || classDetails?.name || 'Class N/A';
                const admNumber = child.admissionNumber || child.rollNo || child.id || 'N/A';
                const rollNumber = child.rollNumber || child.rollNo || 'N/A';
                const dobFormatted = child.dob || child.dateOfBirth || child.birthDate ? formatDisplayDob(child.dob || child.dateOfBirth || child.birthDate) : 'N/A';
                const genderBlood = `${child.gender || 'Not specified'}${child.bloodGroup ? ` • ${child.bloodGroup}` : ''}`;

                return (
                  <View
                    key={child.id || idx}
                    style={[
                      styles.enrolledStudentCardBox,
                      isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                      isActive && styles.enrolledStudentCardBoxActive,
                    ]}>
                    {/* Top glowing accent bar for active child */}
                    {isActive && <View style={styles.enrolledStudentActiveBar} />}

                    <View style={{ padding: 18 }}>
                      {/* Header Row: Avatar, Name/Class, Unlink Icon (Matching Web Screenshot 1) */}
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center', flex: 1 }}>
                          <TouchableOpacity
                            activeOpacity={0.8}
                            onPress={() => isActive && handlePickStudentAvatar(child.id)}>
                            <ProfileAvatar
                              uri={isActive ? studentPortalAvatarUri : normalizeAvatarUri(child.photoUrl || child.avatar)}
                              initials={initials}
                              size={46}
                              borderRadius={14}
                              backgroundColor="#B07FA8"
                              containerStyle={styles.enrolledStudentAvatarBox}
                              textStyle={styles.enrolledStudentAvatarText}
                            />
                          </TouchableOpacity>
                          <View style={{ flex: 1 }}>
                            <Text
                              style={[styles.enrolledStudentNameText, isDarkMode && styles.textWhite]}
                              numberOfLines={1}>
                              {fullName}
                            </Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 }}>
                              <IconComp name="business-outline" size={13} color="#B07FA8" />
                              <Text style={styles.enrolledStudentClassText} numberOfLines={1}>
                                {className}
                              </Text>
                            </View>
                            {isActive && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 }}>
                                <TouchableOpacity
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    backgroundColor: isDarkMode ? 'rgba(176,127,168,0.2)' : '#FAEDF7',
                                    borderWidth: 1,
                                    borderColor: '#B07FA8',
                                  }}
                                  onPress={() => handlePickStudentAvatar(child.id)}
                                  activeOpacity={0.8}>
                                  <IconComp name="camera-outline" size={12} color="#B07FA8" />
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#B07FA8' }}>
                                    {studentPortalAvatarUri ? 'Change Photo' : 'Add Photo'}
                                  </Text>
                                </TouchableOpacity>
                                {Boolean(studentPortalAvatarUri) && (
                                  <TouchableOpacity
                                    style={{
                                      flexDirection: 'row',
                                      alignItems: 'center',
                                      gap: 3,
                                      paddingHorizontal: 7,
                                      paddingVertical: 4,
                                      borderRadius: 8,
                                      backgroundColor: isDarkMode ? 'rgba(239,68,68,0.16)' : '#FEF2F2',
                                    }}
                                    onPress={() => handleRemoveStudentAvatar(child.id)}
                                    activeOpacity={0.8}>
                                    <IconComp name="trash-outline" size={12} color="#EF4444" />
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#EF4444' }}>Remove</Text>
                                  </TouchableOpacity>
                                )}
                              </View>
                            )}
                          </View>
                        </View>

                        {/* Unlink Student Button */}
                        <TouchableOpacity
                          style={[
                            styles.unlinkStudentBtnBox,
                            isDarkMode && { backgroundColor: 'rgba(239, 68, 68, 0.15)', borderColor: 'rgba(239, 68, 68, 0.3)' },
                          ]}
                          onPress={() => setUnlinkingStudent(child)}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          accessibilityLabel="Unlink student"
                          activeOpacity={0.75}>
                          <IconComp name="unlink-outline" size={17} color="#EF4444" />
                        </TouchableOpacity>
                      </View>

                      {/* Badges Row: Active Child & Admission Number */}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, marginBottom: 12 }}>
                        {isActive ? (
                          <View
                            style={[
                              styles.activeChildBadgePill,
                              isDarkMode && { backgroundColor: 'rgba(16, 185, 129, 0.15)', borderColor: 'rgba(16, 185, 129, 0.3)' },
                            ]}>
                            <View style={styles.activeChildGreenDot} />
                            <Text style={[styles.activeChildBadgeText, isDarkMode && { color: '#34D399' }]}>
                              Active Child
                            </Text>
                          </View>
                        ) : (
                          <View
                            style={[
                              styles.makeActiveChildBtn,
                              isDarkMode ? { backgroundColor: '#334155' } : { backgroundColor: '#F1F5F9' },
                            ]}>
                            <Text style={[styles.makeActiveChildBtnText, isDarkMode && { color: '#94A3B8' }]}>
                              {child.relationship || 'Enrolled Sibling'}
                            </Text>
                          </View>
                        )}

                        <View
                          style={[
                            styles.admissionNumberBadgePill,
                            isDarkMode
                              ? { backgroundColor: 'rgba(176, 127, 168, 0.2)', borderColor: 'rgba(176, 127, 168, 0.4)' }
                              : { backgroundColor: '#faedf7', borderColor: '#eec9db' },
                          ]}>
                          <IconComp name="card-outline" size={12} color="#B07FA8" />
                          <Text style={[styles.admissionNumberBadgeText, { color: '#B07FA8' }]}>
                            {admNumber}
                          </Text>
                        </View>
                      </View>

                      {/* Divider */}
                      <View
                        style={[
                          styles.enrolledStudentDivider,
                          isDarkMode && { backgroundColor: '#334155' },
                        ]}
                      />

                      {/* Metadata Table (Matching Web Screenshot 1) */}
                      <View style={styles.enrolledStudentMetaTable}>
                        <View style={styles.enrolledStudentMetaRow}>
                          <Text style={[styles.enrolledStudentMetaLabel, isDarkMode && { color: '#94A3B8' }]}>
                            Roll Number
                          </Text>
                          <Text style={[styles.enrolledStudentMetaVal, isDarkMode && styles.textWhite]}>
                            {rollNumber}
                          </Text>
                        </View>
                        <View style={styles.enrolledStudentMetaRow}>
                          <Text style={[styles.enrolledStudentMetaLabel, isDarkMode && { color: '#94A3B8' }]}>
                            Date of Birth
                          </Text>
                          <Text style={[styles.enrolledStudentMetaVal, isDarkMode && styles.textWhite]}>
                            {dobFormatted}
                          </Text>
                        </View>
                        <View style={styles.enrolledStudentMetaRow}>
                          <Text style={[styles.enrolledStudentMetaLabel, isDarkMode && { color: '#94A3B8' }]}>
                            Gender / Blood
                          </Text>
                          <Text style={[styles.enrolledStudentMetaVal, isDarkMode && styles.textWhite]}>
                            {genderBlood}
                          </Text>
                        </View>
                      </View>
                    </View>

                    {/* Card Actions Footer: Matching Web Screenshot 1 */}
                    <View
                      style={[
                        styles.enrolledStudentFooterRow,
                        isDarkMode && { backgroundColor: '#0F172A', borderTopColor: '#334155' },
                      ]}>
                      {isActive ? (
                        <>
                          <TouchableOpacity
                            style={styles.enrolledOverviewBtn}
                            onPress={() => {
                              setSelectedChildIndex(idx);
                              setActiveBottomTab('Dashboard');
                              setActiveAllModule(null);
                            }}
                            activeOpacity={0.85}>
                            <Text style={styles.enrolledOverviewBtnText}>Overview</Text>
                            <IconComp
                              name="arrow-up-outline"
                              size={14}
                              color="#FFFFFF"
                              style={{ transform: [{ rotate: '45deg' }] }}
                            />
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={[
                              styles.enrolledReportCardBtn,
                              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#475569' },
                            ]}
                            onPress={() => {
                              setSelectedChildIndex(idx);
                              setActiveAllModule('Report Card');
                            }}
                            activeOpacity={0.85}>
                            <Text
                              style={[
                                styles.enrolledReportCardBtnText,
                                isDarkMode && styles.textWhite,
                              ]}>
                              Report Card
                            </Text>
                          </TouchableOpacity>
                        </>
                      ) : (
                        <TouchableOpacity
                          style={[
                            styles.setAsActiveFullBtn,
                            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#B07FA8' },
                          ]}
                          onPress={() => {
                            setSelectedChildIndex(idx);
                            showToast(`Switched active view to ${fullName}`);
                          }}
                          activeOpacity={0.85}>
                          <IconComp name="checkmark-outline" size={16} color="#B07FA8" />
                          <Text style={styles.setAsActiveFullBtnText}>Set as Active Child</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* SECTION 2: Other Siblings & Dependents (Matching Web Screenshot 2) */}
        <View style={{ marginBottom: 36 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <IconComp name="people-circle-outline" size={18} color="#B07FA8" />
                <Text style={[styles.myChildrenSectionTitle, isDarkMode && styles.textWhite]}>
                  Other Siblings & Dependents
                </Text>
              </View>
              <Text style={[styles.myChildrenSectionSub, isDarkMode && { color: '#94A3B8' }]}>
                Family members attending other schools or not yet enrolled. You can link them anytime.
              </Text>
            </View>

            {/* + Add Sibling Record button */}
            <TouchableOpacity
              style={[
                styles.addSiblingTextBtn,
                isDarkMode
                  ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' }
                  : { backgroundColor: '#faedf7' },
              ]}
              onPress={() => {
                setEditingSiblingId(null);
                setSiblingForm({
                  name: '',
                  dob: '',
                  gender: '',
                  relationship: '',
                  bloodGroup: '',
                  schoolName: '',
                });
                setAddOrLinkTab('manual_sibling');
                setIsAddOrLinkModalOpen(true);
              }}>
              <IconComp name="add" size={14} color="#B07FA8" />
              <Text style={[styles.addSiblingTextBtnLabel, { color: '#B07FA8' }]}>Add Sibling Record</Text>
            </TouchableOpacity>
          </View>

          {manualSiblings.length === 0 ? (
            <View
              style={[
                styles.otherSiblingsEmptyBox,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              <Text style={[styles.otherSiblingsEmptyText, isDarkMode && { color: '#94A3B8' }]}>
                No extra sibling profiles registered. Click "Add Sibling Record" if you wish to record siblings in other institutions.
              </Text>
            </View>
          ) : (
            <View style={{ gap: 14 }}>
              {manualSiblings.map((sibling, index) => (
                <View
                  key={sibling.id || index}
                  style={[
                    styles.siblingRecordCard,
                    isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                  ]}>
                  {/* Sibling Header Row with Edit & Delete */}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                      <View
                        style={[
                          styles.siblingAvatarBox,
                          isDarkMode && { backgroundColor: 'rgba(176, 127, 168, 0.2)' },
                        ]}>
                        <Text style={[styles.siblingAvatarText, isDarkMode && { color: '#D8B4D2' }]}>
                          {sibling.name ? sibling.name.slice(0, 2).toUpperCase() : 'SB'}
                        </Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[{ fontSize: 15, fontWeight: '800', color: '#0F172A' }, isDarkMode && styles.textWhite]}>
                          {sibling.name}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 }}>
                          <View
                            style={[
                              styles.siblingRelBadge,
                              isDarkMode ? { backgroundColor: '#334155' } : { backgroundColor: '#F1F5F9' },
                            ]}>
                            <Text style={[styles.siblingRelBadgeText, isDarkMode && { color: '#94A3B8' }]}>
                              {sibling.relationship || 'Sibling'}
                            </Text>
                          </View>
                        </View>
                      </View>
                    </View>

                    {/* Edit & Delete Action Buttons */}
                    <View style={{ flexDirection: 'row', gap: 4 }}>
                      <TouchableOpacity
                        onPress={() => {
                          setEditingSiblingId(sibling.id);
                          setSiblingForm({
                            name: sibling.name || '',
                            dob: sibling.dob || '',
                            gender: sibling.gender || '',
                            relationship: sibling.relationship || '',
                            bloodGroup: sibling.bloodGroup || '',
                            schoolName: sibling.schoolName || '',
                          });
                          setAddOrLinkTab('manual_sibling');
                          setIsAddOrLinkModalOpen(true);
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        style={styles.siblingActionIconBtn}>
                        <IconComp name="pencil-outline" size={16} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                      </TouchableOpacity>

                      <TouchableOpacity
                        onPress={() => handleDeleteManualSibling(sibling.id)}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        style={styles.siblingActionIconBtn}>
                        <IconComp name="trash-outline" size={16} color="#EF4444" />
                      </TouchableOpacity>
                    </View>
                  </View>

                  {/* Sibling Metadata Details (Matching Web Screenshot 2) */}
                  <View
                    style={[
                      styles.siblingMetaContainer,
                      isDarkMode && { borderTopColor: '#334155' },
                    ]}>
                    <View style={styles.enrolledStudentMetaRow}>
                      <Text style={[styles.enrolledStudentMetaLabel, isDarkMode && { color: '#94A3B8' }]}>
                        Date of Birth
                      </Text>
                      <Text style={[styles.enrolledStudentMetaVal, isDarkMode && styles.textWhite]}>
                        {formatDisplayDob(sibling.dob)}
                      </Text>
                    </View>
                    <View style={styles.enrolledStudentMetaRow}>
                      <Text style={[styles.enrolledStudentMetaLabel, isDarkMode && { color: '#94A3B8' }]}>
                        Gender
                      </Text>
                      <Text style={[styles.enrolledStudentMetaVal, isDarkMode && styles.textWhite]}>
                        {sibling.gender || 'Not specified'}
                      </Text>
                    </View>
                    {!!sibling.schoolName && (
                      <View style={styles.enrolledStudentMetaRow}>
                        <Text style={[styles.enrolledStudentMetaLabel, isDarkMode && { color: '#94A3B8' }]}>
                          Other School
                        </Text>
                        <Text
                          style={[styles.enrolledStudentMetaVal, isDarkMode && styles.textWhite]}
                          numberOfLines={1}>
                          {sibling.schoolName}
                        </Text>
                      </View>
                    )}
                  </View>

                  {/* Quick Verify & Link to this School (Matching Web Screenshot 2) */}
                  <TouchableOpacity
                    style={[
                      styles.siblingVerifyLinkBtn,
                      isDarkMode
                        ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' }
                        : { backgroundColor: '#faedf7' },
                    ]}
                    onPress={() => {
                      setLinkChildAdmission('');
                      setLinkChildDob(normalizeDateStr(sibling.dob));
                      setLinkChildRelationship(sibling.relationship || 'Child');
                      setLinkChildError('');
                      setAddOrLinkTab('link_enrolled');
                      setIsAddOrLinkModalOpen(true);
                    }}
                    activeOpacity={0.85}>
                    <IconComp name="link-outline" size={15} color="#B07FA8" />
                    <Text style={styles.siblingVerifyLinkBtnText}>Verify & Link to this School</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 2 — PERFORMANCE (Web Source of Truth: src/pages/Parent/Performance.jsx & Screenshot 1)
  // =========================================================================
  const renderPerformanceModule = () => {
    // 1. Calculate Metrics matching web Performance.jsx
    let present = 0;
    let totalDays = 0;
    attendanceRecords.forEach((day: any) => {
      totalDays++;
      if (day.status === 'Present' || day.status === 'Late') {
        present++;
      }
    });
    const fallbackAttPerc = totalDays > 0 ? Math.round((present / totalDays) * 100) : 0;
    // Authoritative attendance percentage: uses attendanceStats from backend cumulativeStat (e.g. 67%)
    const attendancePerc = attendanceStats.total > 0 ? attendanceStats.percentage : fallbackAttPerc;

    let totalObtained = 0;
    let totalMax = 0;
    const recentAssessments: any[] = [];
    assessmentsList.forEach((assessment: any) => {
      const gInfo = getStudentGradeInfo(assessment, activeStudent?.id);
      const grade = gInfo.score;
      if (gInfo.absent) {
        // Absent: show "Absent" (not 0%) and keep it out of the average
        recentAssessments.push({ ...assessment, absent: true, score: null, totalMarks: Number(assessment.totalMarks || 100), perc: null });
      } else if (grade !== undefined && grade !== null && grade !== '') {
        const scoreNum = Number(grade);
        const maxNum = Number(assessment.totalMarks || 100);
        totalObtained += scoreNum;
        totalMax += maxNum;
        recentAssessments.push({
          ...assessment,
          score: grade,
          totalMarks: maxNum,
          perc: maxNum > 0 ? Math.round((scoreNum / maxNum) * 100) : 0,
        });
      }
    });
    recentAssessments.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

    const avgPerc = totalMax > 0 ? (totalObtained / totalMax) * 100 : 0;
    let avgGrade = '-';
    if (avgPerc > 0) {
      if (avgPerc >= 90) avgGrade = 'A+';
      else if (avgPerc >= 80) avgGrade = 'A';
      else if (avgPerc >= 70) avgGrade = 'B';
      else if (avgPerc >= 60) avgGrade = 'C';
      else if (avgPerc >= 50) avgGrade = 'D';
      else avgGrade = 'F';
    }

    const hasAttendance = attendanceStats.total > 0 || totalDays > 0;
    const rawStatus = activeStudent?.performanceStatus || activeStudent?.customData?.performanceStatus;
    const trendStatus =
      typeof rawStatus === 'string' && rawStatus.trim() ? rawStatus.trim().toLowerCase() : null;
    const perfRemark = activeStudent?.customData?.performanceRemark
      ? String(activeStudent.customData.performanceRemark).trim()
      : '';
    const perfUpdatedAt = activeStudent?.customData?.performanceUpdatedAt || null;
    const perfUpdatedBy = activeStudent?.customData?.performanceUpdatedBy || null;
    const perfHistory = Array.isArray(activeStudent?.customData?.performanceHistory)
      ? activeStudent.customData.performanceHistory
      : [];

    const getPerfStatusColor = (status: string | null) => {
      switch (status?.toLowerCase()) {
        case 'excellent': return '#B07FA8';
        case 'improving': return '#16A34A';
        case 'stable': return '#8C5E85';
        case 'warning': return '#D97706';
        case 'critical': return '#DC2626';
        default: return isDarkMode ? '#CBD5E1' : '#64748B';
      }
    };

    return (
      <ScrollView
        contentContainerStyle={styles.tabScrollContentWithFloatingNav}
        showsVerticalScrollIndicator={false}
        refreshControl={pullRefresh}>
        {/* Web Title Header matching Screenshot 1 */}
        <View style={styles.webPageHeaderBox}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <IconComp name="trending-up" size={24} color="#B07FA8" />
            <Text style={[styles.webPageHeaderTitle, isDarkMode && styles.textWhite]}>
              Academic Performance
            </Text>
          </View>
          <Text style={[styles.webPageHeaderSubtitle, isDarkMode && { color: '#94A3B8' }]}>
            Review your child's academic progress and teacher feedback.
          </Text>
        </View>

        {/* 3 Summary KPI Cards: Matching Web Screenshot 1 */}
        <View style={styles.perfCardsCol}>
          {/* Card 1: Teacher's Status */}
          <View style={[styles.perfStatusCard, isDarkMode && { backgroundColor: '#7e5176' }]}>
            <Text style={styles.perfStatusLabel}>Teacher's Status</Text>
            <View style={[styles.perfStatusBadge, isDarkMode && { backgroundColor: '#0F172A' }]}>
              <Text style={[styles.perfStatusBadgeText, { color: getPerfStatusColor(trendStatus) }]}>
                {trendStatus ? trendStatus.toUpperCase() : 'NOT RATED YET'}
              </Text>
            </View>
            <Text style={{ fontSize: 12, color: 'rgba(255,255,255,0.88)', marginTop: 8, fontWeight: '500' }}>
              {trendStatus
                ? "Set by your child's teacher."
                : "Your child's teacher has not added a status yet."}
            </Text>
            {perfRemark ? (
              <Text style={{ fontSize: 13, color: '#FFFFFF', marginTop: 6, fontWeight: '600', lineHeight: 18 }}>
                Remark: {perfRemark}
              </Text>
            ) : null}
            {perfUpdatedAt ? (
              <Text style={{ fontSize: 11, color: 'rgba(255,255,255,0.75)', marginTop: 4 }}>
                {formatPerformanceMeta({ by: perfUpdatedBy, at: perfUpdatedAt })}
              </Text>
            ) : null}
          </View>

          {/* Row 2: 2-Column Responsive Grid (Overall Grade & Attendance) */}
          <View style={{ flexDirection: 'row', gap: 12 }}>
            {/* Card 2: Overall Grade (White card with green ribbon/award icon) */}
            <View
              style={[
                styles.perfMetricCard,
                { flex: 1, padding: 16 },
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              <View
                style={[
                  styles.perfAwardIconBox,
                  { width: 48, height: 48, borderRadius: 14 },
                  isDarkMode && { backgroundColor: 'rgba(22, 163, 74, 0.2)' },
                ]}>
                <IconComp name="ribbon-outline" size={26} color={isDarkMode ? '#4ADE80' : '#16A34A'} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.perfMetricLabel, isDarkMode && { color: '#94A3B8' }]}>
                  Overall Grade
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4, marginTop: 2 }}>
                  <Text style={[styles.perfMetricVal, isDarkMode && styles.textWhite]}>
                    {avgGrade}
                  </Text>
                  {avgPerc > 0 && (
                    <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                      {avgPerc.toFixed(1)}%
                    </Text>
                  )}
                </View>
              </View>
            </View>

            {/* Card 3: Attendance (White card with 67% in red when < 75%) */}
            <View
              style={[
                styles.perfMetricCard,
                { flex: 1, padding: 16 },
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.perfMetricLabel, isDarkMode && { color: '#94A3B8' }]}>
                  Attendance
                </Text>
                <Text
                  style={[
                    styles.perfMetricVal,
                    {
                      fontSize: 28,
                      color:
                        hasAttendance && attendancePerc < 75
                          ? isDarkMode ? '#F87171' : '#DC2626'
                          : isDarkMode ? '#FFFFFF' : '#0F172A',
                      marginTop: 2,
                    },
                  ]}>
                  {hasAttendance ? `${attendancePerc}%` : '—'}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {/* Recent Assessments Section matching Web Screenshot 1 */}
        <View
          style={[
            styles.webContentContainerCard,
            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
          ]}>
          <View
            style={[
              styles.webContentHeaderBar,
              isDarkMode && { backgroundColor: '#0F172A', borderBottomColor: '#334155' },
            ]}>
            <IconComp name="book-outline" size={22} color="#B07FA8" />
            <Text style={[styles.webContentHeaderTitle, isDarkMode && styles.textWhite]}>
              Recent Assessments
            </Text>
          </View>
          <View style={{ padding: 20 }}>
            {recentAssessments.length === 0 ? (
              <View style={{ paddingVertical: 40, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={[{ fontSize: 14, fontWeight: '500', color: '#64748B' }, isDarkMode && { color: '#94A3B8' }]}>
                  No assessments recorded yet.
                </Text>
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                {recentAssessments.map((asm: any) => (
                  <View
                    key={asm.id}
                    style={[
                      styles.assessmentListItem,
                      isDarkMode && { borderBottomColor: '#334155' },
                    ]}>
                    <View style={{ flex: 1, paddingRight: 10 }}>
                      <Text
                        style={[{ fontSize: 14, fontWeight: '800', color: '#0F172A' }, isDarkMode && styles.textWhite]}
                        numberOfLines={1}>
                        {asm.title || asm.name}
                      </Text>
                      <Text style={[{ fontSize: 12, color: '#64748B', marginTop: 3 }, isDarkMode && { color: '#94A3B8' }]}>
                        {asm.date ? new Date(asm.date).toLocaleDateString('en-GB') : 'Term 1'}
                      </Text>
                    </View>
                    {asm.absent ? (
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 14, fontWeight: '900', color: isDarkMode ? '#F87171' : '#DC2626' }}>Absent</Text>
                      </View>
                    ) : (
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={[{ fontSize: 15, fontWeight: '900', color: '#0F172A' }, isDarkMode && styles.textWhite]}>
                          {asm.score}{' '}
                          <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#64748B' : '#94A3B8' }}>
                            / {asm.totalMarks}
                          </Text>
                        </Text>
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#B07FA8', marginTop: 2 }}>
                          {asm.perc}%
                        </Text>
                      </View>
                    )}
                  </View>
                ))}
              </View>
            )}
          </View>
        </View>

        {perfHistory.length > 0 && (
          <View
            style={[
              styles.webContentContainerCard,
              { marginTop: 16 },
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.webContentHeaderBar,
                isDarkMode && { backgroundColor: '#0F172A', borderBottomColor: '#334155' },
              ]}>
              <IconComp name="time-outline" size={20} color="#B07FA8" />
              <Text style={[styles.webContentHeaderTitle, isDarkMode && styles.textWhite]}>
                Status History
              </Text>
            </View>
            <View style={{ padding: 16 }}>
              <PerformanceHistory history={perfHistory} isDarkMode={isDarkMode} />
            </View>
          </View>
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 3 — PTM MEETINGS (Web Source of Truth: src/pages/Parent/PTM.jsx & Screenshot 2)
  // =========================================================================
  const renderPtmModule = () => {
    const _now = new Date();
    const todayStr = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
    const meetingDay = (m: any) => (m?.date ? String(m.date).split('T')[0] : '');
    const upcomingMeetings = ptmList.filter((m: any) => !m.date || meetingDay(m) >= todayStr);
    const pastMeetings = ptmList.filter((m: any) => m.date && meetingDay(m) < todayStr);

    const formatTime12hr = (time24: any): string => {
      if (!time24) return '10:00 AM';
      const parts = String(time24).split(':');
      if (parts.length < 2) return String(time24);
      const h = parseInt(parts[0], 10);
      if (isNaN(h)) return String(time24);
      const ampm = h >= 12 ? 'PM' : 'AM';
      const h12 = h % 12 || 12;
      return `${String(h12).padStart(2, '0')}:${parts[1].slice(0, 2)} ${ampm}`;
    };

    const formatDisplayDate = (dStr: any): string => {
      if (!dStr) return '';
      try {
        const d = new Date(dStr);
        if (!isNaN(d.getTime())) {
          return d.toLocaleDateString('en-GB'); // DD/MM/YYYY
        }
      } catch (e) { }
      return String(dStr);
    };

    const openRescheduleModal = (meetingId: string) => {
      setRescheduleReason('');
      setRescheduleModal({ isOpen: true, meetingId });
    };

    const renderMeetingCard = (m: any, isPast: boolean = false) => {
      const s = String(m.status || 'pending').toLowerCase();
      const isCancelled = s === 'cancelled';
      const isConfirmed = s === 'confirmed';
      const isCompleted = s === 'completed';
      const isRescheduleRequested = s === 'reschedule requested' || s === 'reschedule_requested';

      return (
        <View
          key={m.id}
          style={[
            styles.ptmCardBox,
            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            isPast && { opacity: 0.8 },
          ]}>
          {/* Top Row: Teacher Avatar, Teacher Name, Ref Student, Status Badge */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
              <View
                style={[
                  styles.ptmAvatarCircle,
                  isDarkMode ? { backgroundColor: '#334155' } : { backgroundColor: '#F1F5F9' },
                ]}>
                <IconComp name="people-outline" size={22} color={isDarkMode ? '#CBD5E1' : '#64748B'} />
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={[{ fontSize: 15, fontWeight: '800', color: '#0F172A' }, isDarkMode && styles.textWhite]}
                  numberOfLines={1}>
                  {m.teacherName || 'Class Teacher'}
                </Text>
                <Text style={[{ fontSize: 12, color: '#64748B', marginTop: 2 }, isDarkMode && { color: '#94A3B8' }]}>
                  Ref: {m.studentName || activeStudent?.name || 'Student'}
                </Text>
              </View>
            </View>

            {/* Status Badge */}
            <View
              style={[
                styles.ptmStatusBadge,
                isConfirmed
                  ? (isDarkMode ? { backgroundColor: 'rgba(22, 163, 74, 0.2)' } : { backgroundColor: '#DCFCE7' })
                  : isRescheduleRequested
                    ? (isDarkMode ? { backgroundColor: 'rgba(59, 130, 246, 0.2)' } : { backgroundColor: '#DBEAFE' })
                    : isCancelled
                      ? (isDarkMode ? { backgroundColor: 'rgba(220, 38, 38, 0.2)' } : { backgroundColor: '#FEE2E2' })
                      : (isDarkMode ? { backgroundColor: 'rgba(217, 119, 6, 0.2)' } : { backgroundColor: '#FEF3C7' }),
              ]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <IconComp
                  name={
                    isConfirmed
                      ? 'checkmark-circle-outline'
                      : isRescheduleRequested
                        ? 'calendar-outline'
                        : isCancelled
                          ? 'close-circle-outline'
                          : 'time-outline'
                  }
                  size={12}
                  color={
                    isConfirmed
                      ? (isDarkMode ? '#4ADE80' : '#15803D')
                      : isRescheduleRequested
                        ? (isDarkMode ? '#93C5FD' : '#1D4ED8')
                        : isCancelled
                          ? (isDarkMode ? '#F87171' : '#DC2626')
                          : (isDarkMode ? '#FBBF24' : '#B45309')
                  }
                />
                <Text
                  style={[
                    styles.ptmStatusBadgeText,
                    {
                      color: isConfirmed
                        ? (isDarkMode ? '#4ADE80' : '#15803D')
                        : isRescheduleRequested
                          ? (isDarkMode ? '#93C5FD' : '#1D4ED8')
                          : isCancelled
                            ? (isDarkMode ? '#F87171' : '#DC2626')
                            : (isDarkMode ? '#FBBF24' : '#B45309'),
                    },
                  ]}>
                  {isRescheduleRequested ? 'RESCHEDULE REQUESTED' : String(m.status || 'pending').toUpperCase()}
                </Text>
              </View>
            </View>
          </View>

          {/* Details Subcard (Date & Time, Type) */}
          <View
            style={[
              styles.ptmDetailsSubCard,
              isDarkMode ? { backgroundColor: '#0F172A' } : { backgroundColor: '#F8FAFC' },
            ]}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={{ fontSize: 10, fontWeight: '800', color: '#94A3B8', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                DATE & TIME
              </Text>
              <Text style={[{ fontSize: 13, fontWeight: '700', color: '#334155', marginTop: 3 }, isDarkMode && { color: '#F1F5F9' }]}>
                {formatDisplayDate(m.date)} at {formatTime12hr(m.time || m.timeSlot)}
              </Text>
            </View>
            <View style={{ minWidth: 80 }}>
              <Text style={{ fontSize: 10, fontWeight: '800', color: '#94A3B8', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                TYPE
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 }}>
                <IconComp
                  name={m.type === 'online' ? 'videocam-outline' : 'location-outline'}
                  size={15}
                  color={m.type === 'online' ? '#B07FA8' : '#F59E0B'}
                />
                <Text style={[{ fontSize: 13, fontWeight: '700', color: '#334155', textTransform: 'capitalize' }, isDarkMode && { color: '#F1F5F9' }]}>
                  {m.type || 'in-person'}
                </Text>
              </View>
            </View>
          </View>

          {/* Card Footer: Upcoming pill + Request Reschedule / Request sent status (Matching Web PTM.jsx) */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: isDarkMode ? '#334155' : '#F1F5F9', gap: 8 }}>
            <View
              style={[
                styles.ptmUpcomingPill,
                isDarkMode
                  ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' }
                  : { backgroundColor: '#faedf7' },
              ]}>
              <Text style={[styles.ptmUpcomingPillText, isDarkMode && { color: '#eec9db' }]}>
                {isPast ? 'Past' : 'Upcoming'}
              </Text>
            </View>

            {!isPast && isRescheduleRequested ? (
              <Text style={{ fontSize: 12, fontWeight: '600', color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                Request sent to the teacher
              </Text>
            ) : !isPast && !isCancelled && !isCompleted ? (
              <TouchableOpacity
                onPress={() => openRescheduleModal(m.id)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: isDarkMode ? '#D8B4D2' : '#9C5C93' }}>
                  Request Reschedule
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      );
    };

    return (
      <ScrollView
        contentContainerStyle={styles.tabScrollContentWithFloatingNav}
        showsVerticalScrollIndicator={false}
        refreshControl={pullRefresh}>
        {/* Header matching Screenshot 2 */}
        <View style={styles.webPageHeaderBox}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <IconComp name="calendar" size={24} color="#B07FA8" />
            <Text style={[styles.webPageHeaderTitle, isDarkMode && styles.textWhite]}>
              Parent-Teacher Meetings
            </Text>
          </View>
          <Text style={[styles.webPageHeaderSubtitle, isDarkMode && { color: '#94A3B8' }]}>
            View your scheduled meetings with teachers.
          </Text>
        </View>

        {/* Section 1: Upcoming Meetings */}
        <View style={{ marginBottom: 24 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 }}>
            <IconComp name="checkbox-outline" size={20} color="#B07FA8" />
            <Text style={[{ fontSize: 18, fontWeight: '800', color: '#0F172A' }, isDarkMode && styles.textWhite]}>
              Upcoming Meetings
            </Text>
          </View>

          {/* Empty state or list matching Web Screenshot 2 */}
          {upcomingMeetings.length === 0 ? (
            <View
              style={[
                styles.ptmEmptyCard,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}>
              <Text
                style={[
                  { fontSize: 14, fontWeight: '500', color: '#64748B', textAlign: 'center' },
                  isDarkMode && { color: '#94A3B8' },
                ]}>
                You have no upcoming meetings scheduled.
              </Text>
            </View>
          ) : (
            upcomingMeetings.map((m: any) => renderMeetingCard(m, false))
          )}
        </View>

        {/* Section 2: Past Meetings (if any exist) */}
        {pastMeetings.length > 0 && (
          <View style={{ marginBottom: 28 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 }}>
              <IconComp name="time-outline" size={20} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              <Text style={[{ fontSize: 18, fontWeight: '800', color: '#0F172A' }, isDarkMode && styles.textWhite]}>
                Past Meetings
              </Text>
            </View>

            {pastMeetings.map((m: any) => renderMeetingCard(m, true))}
          </View>
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE — LIBRARY & ISSUED BOOKS (Web Source of Truth: src/pages/Parent/ParentLibrary.jsx & Screenshot)
  // =========================================================================
  const renderLibraryModule = () => {
    const formatDisplayDate = (dateString: any): string => {
      if (!dateString) return '—';
      try {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const parts = String(dateString).split('T')[0].split('-');
        if (parts.length === 3) {
          const year = parseInt(parts[0], 10);
          const month = parseInt(parts[1], 10) - 1;
          const day = parseInt(parts[2], 10);
          if (!isNaN(day) && month >= 0 && month < 12 && !isNaN(year)) {
            return `${day} ${months[month]} ${year}`;
          }
        }
        const d = new Date(dateString);
        if (!isNaN(d.getTime())) {
          return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
        }
        return String(dateString);
      } catch {
        return String(dateString);
      }
    };

    const totalIssued = libraryIssues.length;
    const currentlyActive = libraryIssues.filter(
      (i: any) => (i.status || '').toLowerCase() === 'issued'
    ).length;
    const returnedCount = libraryIssues.filter(
      (i: any) => (i.status || '').toLowerCase() === 'returned'
    ).length;
    const overdueCount = libraryIssues.filter(
      (i: any) => (i.status || '').toLowerCase() === 'issued' && i.isOverdue
    ).length;

    const filteredIssues = libraryIssues.filter((item: any) => {
      const bookTitle = (item.book?.title || item.bookName || '').toLowerCase();
      const bookAuthor = (item.book?.author || '').toLowerCase();
      const bookIsbn = (item.book?.isbn || item.bookId || '').toLowerCase();
      const query = (librarySearch || '').toLowerCase().trim();

      const matchesSearch =
        !query ||
        bookTitle.includes(query) ||
        bookAuthor.includes(query) ||
        bookIsbn.includes(query);

      const isReturned = (item.status || '').toLowerCase() === 'returned';
      const isIssued = (item.status || '').toLowerCase() === 'issued';
      const isOverdue = isIssued && item.isOverdue;

      let matchesStatus = true;
      if (libraryFilter === 'ISSUED') {
        matchesStatus = isIssued && !isOverdue;
      } else if (libraryFilter === 'RETURNED') {
        matchesStatus = isReturned;
      } else if (libraryFilter === 'OVERDUE') {
        matchesStatus = isOverdue;
      }

      return matchesSearch && matchesStatus;
    });

    const resolvedChildName =
      activeStudent?.name ||
      (activeStudent?.firstName ? `${activeStudent.firstName} ${activeStudent.lastName || ''}`.trim() : null) ||
      'Student';

    return (
      <ScrollView
        contentContainerStyle={styles.tabScrollContentWithFloatingNav}
        showsVerticalScrollIndicator={false}
        refreshControl={pullRefresh}>
        {/* Header Section matching Web ParentLibrary.jsx & Screenshot */}
        <View
          style={[
            styles.libraryHeaderCard,
            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
          ]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
              <View
                style={[
                  styles.libraryHeaderIconBox,
                  isDarkMode
                    ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' }
                    : { backgroundColor: '#faedf7' },
                ]}>
                <IconComp name="book-outline" size={24} color="#B07FA8" />
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={[styles.libraryHeaderTitle, isDarkMode && styles.textWhite]}>
                  Library & Issued Books
                </Text>
                <Text
                  style={[styles.libraryHeaderSubtitle, isDarkMode && { color: '#94A3B8' }]}
                  numberOfLines={2}>
                  Viewing library records for{' '}
                  <Text style={[{ fontWeight: '700', color: '#334155' }, isDarkMode && { color: '#CBD5E1' }]}>
                    {resolvedChildName}
                  </Text>
                </Text>
              </View>
            </View>

            <TouchableOpacity
              style={[
                styles.libraryRefreshBtn,
                isDarkMode && { backgroundColor: '#334155', borderColor: '#475569' },
              ]}
              onPress={() => fetchLibraryIssues(true)}
              disabled={libraryLoading || libraryRefreshing}
              activeOpacity={0.7}>
              {libraryRefreshing ? (
                <ActivityIndicator size="small" color={isDarkMode ? '#CBD5E1' : '#475569'} />
              ) : (
                <IconComp name="reload-outline" size={14} color={isDarkMode ? '#CBD5E1' : '#475569'} />
              )}
              <Text style={[styles.libraryRefreshBtnText, isDarkMode && { color: '#CBD5E1' }]}>
                Refresh
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* KPI Summary Cards (2x2 Grid) */}
        <View style={styles.libraryKpiGrid}>
          {/* Card 1: Total Issued */}
          <View
            style={[
              styles.libraryKpiCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.libraryKpiIconBox,
                isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)' } : { backgroundColor: '#FAEDF7' },
              ]}>
              <IconComp name="bookmark-outline" size={20} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.libraryKpiLabel}>TOTAL ISSUED</Text>
              <Text style={[styles.libraryKpiValue, isDarkMode && styles.textWhite]}>
                {libraryLoading ? '—' : totalIssued}
              </Text>
            </View>
          </View>

          {/* Card 2: Currently Holding */}
          <View
            style={[
              styles.libraryKpiCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.libraryKpiIconBox,
                isDarkMode ? { backgroundColor: 'rgba(245, 158, 11, 0.2)' } : { backgroundColor: '#FFFBEB' },
              ]}>
              <IconComp name="time-outline" size={20} color={isDarkMode ? '#FBBF24' : '#D97706'} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.libraryKpiLabel}>CURRENTLY HOLDING</Text>
              <Text style={[styles.libraryKpiValue, { color: isDarkMode ? '#FBBF24' : '#D97706' }]}>
                {libraryLoading ? '—' : currentlyActive}
              </Text>
            </View>
          </View>

          {/* Card 3: Returned */}
          <View
            style={[
              styles.libraryKpiCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.libraryKpiIconBox,
                isDarkMode ? { backgroundColor: 'rgba(16, 185, 129, 0.2)' } : { backgroundColor: '#ECFDF5' },
              ]}>
              <IconComp name="checkmark-circle-outline" size={20} color={isDarkMode ? '#34D399' : '#16A34A'} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.libraryKpiLabel}>RETURNED</Text>
              <Text style={[styles.libraryKpiValue, { color: isDarkMode ? '#34D399' : '#16A34A' }]}>
                {libraryLoading ? '—' : returnedCount}
              </Text>
            </View>
          </View>

          {/* Card 4: Overdue */}
          <View
            style={[
              styles.libraryKpiCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.libraryKpiIconBox,
                isDarkMode ? { backgroundColor: 'rgba(239, 68, 68, 0.2)' } : { backgroundColor: '#FFF1F2' },
              ]}>
              <IconComp name="alert-circle-outline" size={20} color={isDarkMode ? '#F87171' : '#DC2626'} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.libraryKpiLabel}>OVERDUE</Text>
              <Text style={[styles.libraryKpiValue, { color: isDarkMode ? '#F87171' : '#DC2626' }]}>
                {libraryLoading ? '—' : overdueCount}
              </Text>
            </View>
          </View>
        </View>

        {/* Filter & Search Bar */}
        <View
          style={[
            styles.librarySearchBox,
            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
          ]}>
          <IconComp name="search-outline" size={18} color="#94A3B8" />
          <RNTextInput
            style={[styles.librarySearchInput, isDarkMode && { color: '#F8FAFC' }]}
            placeholder="Search by book, author, ISBN..."
            placeholderTextColor="#94A3B8"
            value={librarySearch}
            onChangeText={setLibrarySearch}
          />
          {librarySearch.length > 0 && (
            <TouchableOpacity onPress={() => setLibrarySearch('')}>
              <IconComp name="close-circle" size={16} color="#94A3B8" />
            </TouchableOpacity>
          )}
        </View>

        {/* Horizontal Filter Tabs */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.libraryFilterTabsRow}>
          {[
            { id: 'ALL', label: 'All Records' },
            { id: 'ISSUED', label: 'Issued' },
            { id: 'RETURNED', label: 'Returned' },
            { id: 'OVERDUE', label: 'Overdue' },
          ].map(tab => {
            const isActive = libraryFilter === tab.id;
            return (
              <TouchableOpacity
                key={tab.id}
                style={[
                  styles.libraryFilterTabBtn,
                  isActive
                    ? styles.libraryFilterTabBtnActive
                    : isDarkMode
                      ? { backgroundColor: '#1E293B', borderColor: '#334155' }
                      : styles.libraryFilterTabBtnInactive,
                ]}
                onPress={() => setLibraryFilter(tab.id as any)}>
                <Text
                  style={[
                    styles.libraryFilterTabBtnText,
                    isActive
                      ? styles.libraryFilterTabBtnTextActive
                      : isDarkMode
                        ? { color: '#94A3B8' }
                        : { color: '#64748B' },
                  ]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Main Content Area */}
        {libraryLoading && !libraryRefreshing ? (
          <View
            style={[
              styles.libraryEmptyCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <ActivityIndicator size="large" color="#B07FA8" style={{ marginBottom: 12 }} />
            <Text style={[{ fontSize: 14, color: '#64748B' }, isDarkMode && { color: '#94A3B8' }]}>
              Loading issued books...
            </Text>
          </View>
        ) : filteredIssues.length === 0 ? (
          <View
            style={[
              styles.libraryEmptyCard,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}>
            <View
              style={[
                styles.libraryEmptyIconBox,
                isDarkMode ? { backgroundColor: '#334155' } : { backgroundColor: '#F1F5F9' },
              ]}>
              <IconComp name="book-outline" size={28} color="#94A3B8" />
            </View>
            <Text style={[styles.libraryEmptyTitle, isDarkMode && styles.textWhite]}>
              No Books Found
            </Text>
            <Text style={[styles.libraryEmptySubtitle, isDarkMode && { color: '#94A3B8' }]}>
              {librarySearch || libraryFilter !== 'ALL'
                ? 'No issued books match your active filter criteria.'
                : 'No books have been issued.'}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 12, marginBottom: 24 }}>
            {filteredIssues.map((issue: any) => {
              const isReturned = (issue.status || '').toLowerCase() === 'returned';
              const isOverdue = !isReturned && issue.isOverdue;
              const bookTitle = issue.book?.title || issue.bookName || 'Untitled Book';
              const author = issue.book?.author;
              const category = issue.book?.category || 'General';
              const isbn = issue.book?.isbn;

              return (
                <View
                  key={issue.id}
                  style={[
                    styles.libraryBookCard,
                    isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                  ]}>
                  {/* Book Header Row: Title & Author (Left) + Return Status Badge (Right) */}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text
                        style={[styles.libraryBookTitle, isDarkMode && styles.textWhite]}
                        numberOfLines={2}>
                        {bookTitle}
                      </Text>
                      {author ? (
                        <Text style={[styles.libraryBookAuthor, isDarkMode && { color: '#94A3B8' }]}>
                          by {author}
                        </Text>
                      ) : null}
                    </View>

                    {/* Status Badge */}
                    {isReturned ? (
                      <View
                        style={[
                          styles.libraryStatusBadge,
                          isDarkMode
                            ? { backgroundColor: 'rgba(16, 185, 129, 0.15)', borderColor: 'rgba(16, 185, 129, 0.4)' }
                            : { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
                        ]}>
                        <IconComp name="checkmark-circle" size={13} color={isDarkMode ? '#34D399' : '#059669'} />
                        <Text style={[styles.libraryStatusBadgeText, { color: isDarkMode ? '#34D399' : '#059669' }]}>
                          Returned
                        </Text>
                      </View>
                    ) : isOverdue ? (
                      <View
                        style={[
                          styles.libraryStatusBadge,
                          isDarkMode
                            ? { backgroundColor: 'rgba(239, 68, 68, 0.15)', borderColor: 'rgba(239, 68, 68, 0.4)' }
                            : { backgroundColor: '#FFF1F2', borderColor: '#FECDD3' },
                        ]}>
                        <IconComp name="alert-circle" size={13} color={isDarkMode ? '#F87171' : '#DC2626'} />
                        <Text style={[styles.libraryStatusBadgeText, { color: isDarkMode ? '#F87171' : '#DC2626' }]}>
                          Overdue
                        </Text>
                      </View>
                    ) : (
                      <View
                        style={[
                          styles.libraryStatusBadge,
                          isDarkMode
                            ? { backgroundColor: 'rgba(176, 127, 168, 0.15)', borderColor: 'rgba(176, 127, 168, 0.4)' }
                            : { backgroundColor: '#FAEDF7', borderColor: '#E5C9E0' },
                        ]}>
                        <IconComp name="time-outline" size={13} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
                        <Text style={[styles.libraryStatusBadgeText, { color: isDarkMode ? '#D8B4D2' : '#B07FA8' }]}>
                          Issued
                        </Text>
                      </View>
                    )}
                  </View>

                  {/* Category Pill & ISBN Row */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                    <View
                      style={[
                        styles.libraryCategoryTag,
                        isDarkMode && { backgroundColor: '#334155', borderColor: '#475569' },
                      ]}>
                      <IconComp name="pricetag-outline" size={11} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                      <Text style={[styles.libraryCategoryTagText, isDarkMode && { color: '#E2E8F0' }]}>
                        {category}
                      </Text>
                    </View>
                    {isbn ? (
                      <Text style={[styles.libraryIsbnText, isDarkMode && { color: '#94A3B8' }]}>
                        ISBN: <Text style={{ fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>{isbn}</Text>
                      </Text>
                    ) : null}
                  </View>

                  {/* Dates Subcard with Issue Date, Due Date, and Return Date */}
                  <View
                    style={[
                      styles.libraryDetailsSubCard,
                      isDarkMode ? { backgroundColor: '#0F172A', borderColor: '#334155' } : { backgroundColor: '#F8FAFC', borderColor: '#E2E8F0' },
                    ]}>
                    <View style={styles.libraryDetailsGridRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.libraryDetailLabel}>ISSUE DATE</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 }}>
                          <IconComp name="calendar-outline" size={13} color="#94A3B8" />
                          <Text style={[styles.libraryDetailVal, isDarkMode && { color: '#F1F5F9' }]}>
                            {formatDisplayDate(issue.issuedAt)}
                          </Text>
                        </View>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.libraryDetailLabel}>DUE DATE</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 }}>
                          <IconComp name="calendar-outline" size={13} color={isOverdue ? '#DC2626' : '#94A3B8'} />
                          <Text
                            style={[
                              styles.libraryDetailVal,
                              isOverdue ? { color: '#DC2626', fontWeight: '800' } : isDarkMode ? { color: '#F1F5F9' } : { color: '#334155' },
                            ]}>
                            {formatDisplayDate(issue.dueDate)}
                          </Text>
                        </View>
                      </View>
                    </View>

                    {isReturned && (
                      <View style={[styles.libraryReturnDateRow, isDarkMode && { borderTopColor: '#1E293B' }]}>
                        <Text style={styles.libraryDetailLabel}>RETURN DATE</Text>
                        <Text style={[styles.libraryReturnDateVal, { color: isDarkMode ? '#34D399' : '#059669' }]}>
                          {issue.returnedAt ? formatDisplayDate(issue.returnedAt) : 'Returned'}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 4 — NOTICEBOARD (Web Source of Truth: src/pages/Parent/ParentNoticeboard.jsx & Screenshot 3)
  // =========================================================================
  const renderNoticeboardModule = () => {
    const getNoticeImages = (notice: any): { url: string; name?: string }[] => {
      if (!notice) return [];
      const images: { url: string; name?: string }[] = [];

      const isImgExt = (str: string) => {
        if (!str || typeof str !== 'string') return false;
        const s = str.toLowerCase().split('?')[0];
        return s.endsWith('.png') || s.endsWith('.jpg') || s.endsWith('.jpeg') || s.endsWith('.webp') || s.endsWith('.gif') || s.endsWith('.svg');
      };

      const formatUrl = (u: string, name?: string) => {
        if (!u || typeof u !== 'string') return '';
        const trimmed = u.trim();
        if (
          trimmed.includes('mark-cuban-signature-signaturely-image') ||
          trimmed.includes('mark-cuban') ||
          (name && name.toLowerCase().includes('mark-cuban'))
        ) {
          return MARK_CUBAN_SIGNATURE_DATA_URI;
        }
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:')) {
          return trimmed;
        }
        if (trimmed.startsWith('/')) {
          return `${BASE_URL}${trimmed}`;
        }
        return `${BASE_URL}/uploads/${trimmed}`;
      };

      const attList = Array.isArray(notice.attachments)
        ? notice.attachments
        : (notice.attachments?.files || (notice.attachments ? [notice.attachments] : []));

      attList.forEach((att: any) => {
        if (typeof att === 'string') {
          const attName = att.split('/').pop() || 'Attachment';
          if (isImgExt(att) || att.toLowerCase().includes('image') || att.toLowerCase().includes('mark-cuban')) {
            images.push({ url: formatUrl(att, attName), name: attName });
          }
        } else if (att && typeof att === 'object') {
          const rawUrl = att.url || att.fileUrl || att.uri || att.path || att.downloadUrl || att.src;
          const name = att.name || att.fileName || att.originalName || (typeof rawUrl === 'string' ? rawUrl.split('/').pop() : 'Attachment');
          const type = (att.type || att.mimeType || att.fileType || '').toLowerCase();
          if (
            type.includes('image') ||
            isImgExt(rawUrl || '') ||
            isImgExt(name || '') ||
            (name && name.toLowerCase().includes('mark-cuban')) ||
            (rawUrl && typeof rawUrl === 'string' && rawUrl.toLowerCase().includes('mark-cuban'))
          ) {
            const finalUrl = formatUrl(rawUrl || name, name);
            if (finalUrl) {
              images.push({ url: finalUrl, name: name || 'Notice Image' });
            }
          }
        }
      });

      ['imageUrl', 'image', 'photoUrl', 'attachmentUrl', 'fileUrl', 'mediaUrl'].forEach(key => {
        if (notice[key] && typeof notice[key] === 'string') {
          const u = notice[key];
          const uName = u.split('/').pop() || 'Notice Image';
          if (isImgExt(u) || u.startsWith('http') || u.toLowerCase().includes('image') || u.toLowerCase().includes('mark-cuban')) {
            const formatted = formatUrl(u, uName);
            if (!images.some(img => img.url === formatted)) {
              images.push({ url: formatted, name: uName });
            }
          }
        }
      });

      const contentStr = notice.content || notice.message || '';
      if (typeof contentStr === 'string' && contentStr.length > 0) {
        const mdRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
        let match;
        while ((match = mdRegex.exec(contentStr)) !== null) {
          const formatted = formatUrl(match[2], match[1]);
          if (formatted && !images.some(img => img.url === formatted)) {
            images.push({ url: formatted, name: match[1] || 'Notice Image' });
          }
        }
        const htmlImgRegex = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
        while ((match = htmlImgRegex.exec(contentStr)) !== null) {
          const formatted = formatUrl(match[1]);
          if (formatted && !images.some(img => img.url === formatted)) {
            images.push({ url: formatted, name: 'Notice Image' });
          }
        }
        if (contentStr.toLowerCase().includes('mark-cuban') && !images.some(img => img.url.includes('mark-cuban') || img.name?.toLowerCase().includes('mark-cuban'))) {
          images.push({
            url: MARK_CUBAN_SIGNATURE_DATA_URI,
            name: 'mark-cuban-signature-signaturely-image.png'
          });
        }
      }

      return images;
    };

    // Format class/section label matching web NoticeMeta.jsx (Dec 8 parity)
    const formatNoticeClassSectionLabel = (notice: any): string => {
      if (!notice?.classId && !notice?.className && !notice?.class?.name) return '';
      const rawClass = String(notice.className || notice.class?.name || '').trim();
      const rawSection = String(notice.sectionName || notice.section?.name || '').trim();
      const cleanSection = rawSection.replace(/^(section|sec)\s+/i, '').trim();
      if (rawClass && cleanSection) {
        const cleanClassLower = rawClass.toLowerCase();
        const secLower = cleanSection.toLowerCase();
        if (
          cleanClassLower.endsWith(`- ${secLower}`) ||
          cleanClassLower.endsWith(`-${secLower}`) ||
          cleanClassLower.endsWith(`section ${secLower}`)
        ) {
          return rawClass;
        }
        return `${rawClass} - ${cleanSection}`;
      }
      return rawClass || String(notice.classId || '');
    };

    // Filter notices strictly for active child's class, section & specific_parents target on both Global and Class tabs (ParentNoticeboard.jsx parity)
    const activeStudentIds = [activeStudent?.id, activeStudent?.studentId].filter(Boolean).map(String);
    const activeSectionId = activeStudent?.sectionId || activeStudent?.section?.id || null;
    const isTargetedParentNoticeVisible = (n: any): boolean => {
      if (n.audience !== 'specific_parents') return true;
      const targets = Array.isArray(n.targetStudentIds)
        ? n.targetStudentIds
        : (Array.isArray(n.attachments?.targetStudentIds) ? n.attachments.targetStudentIds : []);
      if (targets.length === 0 || activeStudentIds.length === 0) return false;
      return targets.some((tid: any) => activeStudentIds.includes(String(tid)));
    };
    const displayedNotices = noticesList.filter((n: any) => {
      if (!isTargetedParentNoticeVisible(n)) return false;
      if (noticeTab === 'class') {
        if (n.type !== 'class') return false;
        if (activeStudent?.classId && n.classId && n.classId !== activeStudent.classId) return false;
        if (activeSectionId && n.sectionId && n.sectionId !== activeSectionId) return false;
        return true;
      }
      return n.type !== 'class';
    });

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Header matching Screenshot 3 */}
        <View style={styles.webPageHeaderBox}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <IconComp name="megaphone-outline" size={24} color="#B07FA8" />
            <Text style={styles.webPageHeaderTitle}>Noticeboard</Text>
          </View>
          <Text style={styles.webPageHeaderSubtitle}>
            View official announcements from the school and your child's class teacher.
          </Text>
        </View>

        {/* 2 Tabs matching Screenshot 3 */}
        {(() => {
          const visibleGlobalCount = noticesList.filter((n: any) => isTargetedParentNoticeVisible(n) && n.type !== 'class').length;
          const visibleClassCount = noticesList.filter((n: any) => {
            if (!isTargetedParentNoticeVisible(n) || n.type !== 'class') return false;
            if (activeStudent?.classId && n.classId && n.classId !== activeStudent.classId) return false;
            if (activeSectionId && n.sectionId && n.sectionId !== activeSectionId) return false;
            return true;
          }).length;
          return (
            <View style={styles.webNoticeTabsRow}>
              <TouchableOpacity
                onPress={() => setNoticeTab('global')}
                style={[styles.webNoticeTabBtn, noticeTab === 'global' && styles.webNoticeTabBtnActive]}>
                <Text style={[styles.webNoticeTabBtnText, noticeTab === 'global' && styles.webNoticeTabBtnTextActive]}>
                  {visibleGlobalCount > 0 ? `Global Notices (${visibleGlobalCount})` : 'Global Notices'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setNoticeTab('class')}
                style={[styles.webNoticeTabBtn, noticeTab === 'class' && styles.webNoticeTabBtnActive]}>
                <Text style={[styles.webNoticeTabBtnText, noticeTab === 'class' && styles.webNoticeTabBtnTextActive]}>
                  {visibleClassCount > 0 ? `Class Noticeboard (${visibleClassCount})` : 'Class Noticeboard'}
                </Text>
              </TouchableOpacity>
            </View>
          );
        })()}

        {noticesError ? (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setRefreshTick(n => n + 1)}
            style={{ backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.18)' : '#FEF2F2', borderWidth: 1, borderColor: isDarkMode ? 'rgba(248, 113, 113, 0.4)' : '#FECACA', borderRadius: 12, padding: 12, marginBottom: 12 }}>
            <Text style={{ fontSize: 12, color: isDarkMode ? '#FCA5A5' : '#B91C1C', fontWeight: '600' }}>{noticesError} — tap to retry</Text>
          </TouchableOpacity>
        ) : null}

        {/* Content / Empty state matching Screenshot 3 */}
        {displayedNotices.length === 0 ? (
          <View style={styles.noticeEmptyCard}>
            <IconComp name="notifications-outline" size={48} color={isDarkMode ? '#475569' : '#CBD5E1'} />
            <Text style={{ fontSize: 18, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#0F172A', marginTop: 14 }}>
              No active notices
            </Text>
            <Text style={{ fontSize: 14, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 4 }}>
              You're all caught up!
            </Text>
          </View>
        ) : (
          displayedNotices.map((notice: any) => {
            const classSecLabel = formatNoticeClassSectionLabel(notice);
            return (
              <View key={notice.id} style={styles.noticeItemCard}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Text style={{ fontSize: 15, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', flex: 1, paddingRight: 8 }}>
                    {notice.title}
                  </Text>
                  {notice.priority === 'high' && (
                    <View style={{ backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.2)' : '#FEE2E2', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: isDarkMode ? '#F87171' : '#DC2626' }}>HIGH</Text>
                    </View>
                  )}
                </View>
                {classSecLabel ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 8,
                        backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.18)' : '#FAEDF7',
                        borderWidth: 1,
                        borderColor: isDarkMode ? 'rgba(176, 127, 168, 0.35)' : '#E5C9E0',
                      }}>
                      <IconComp name="school-outline" size={12} color={isDarkMode ? '#D8B4D2' : '#8C5E85'} />
                      <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#D8B4D2' : '#8C5E85' }}>
                        {classSecLabel}
                      </Text>
                    </View>
                  </View>
                ) : null}
                <Text style={{ fontSize: 13, color: isDarkMode ? '#CBD5E1' : '#475569', marginTop: 8, lineHeight: 19 }}>
                  {notice.content || notice.message}
                </Text>

                {/* Notice Images / Picture Attachments */}
                {getNoticeImages(notice).map((img, imgIdx) => {
                  const isCuban = (img.name && img.name.toLowerCase().includes('mark-cuban')) || img.url.toLowerCase().includes('mark-cuban');
                  const targetUri = (studentNoticeImageErrors[img.url] && isCuban) ? MARK_CUBAN_SIGNATURE_DATA_URI : img.url;

                  return (
                    <TouchableOpacity
                      key={imgIdx}
                      style={styles.noticeImageWrapper}
                      activeOpacity={0.9}
                      onPress={() => setPreviewMediaModal({ url: targetUri, type: 'image', title: img.name || 'Notice Photo' })}>
                      <Image
                        source={{ uri: targetUri }}
                        style={styles.noticeCardImage}
                        resizeMode="contain"
                        onError={() => {
                          setStudentNoticeImageErrors(prev => ({ ...prev, [img.url]: true }));
                        }}
                      />
                      {img.name ? (
                        <View style={styles.noticeImageNameRow}>
                          <IconComp name="image-outline" size={13} color="#64748B" />
                          <Text style={styles.noticeImageNameText} numberOfLines={1}>{img.name}</Text>
                        </View>
                      ) : null}
                    </TouchableOpacity>
                  );
                })}
                <Text style={{ fontSize: 11, color: '#94A3B8', marginTop: 12 }}>
                  {notice.authorName ? `Posted by ${notice.authorName} · ` : ''}
                  {notice.createdAt && !isNaN(new Date(notice.createdAt).getTime())
                    ? new Date(notice.createdAt).toLocaleDateString('en-GB')
                    : 'Recent'}
                </Text>
              </View>
            );
          })
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 5 — INTERACTIVE CALENDAR (Web Source of Truth: src/components/AcademicCalendar.jsx & Screenshot 4)
  // =========================================================================
  const renderCalendarModule = () => {
    const today = new Date();
    const viewDate = new Date(today.getFullYear(), today.getMonth() + calendarMonthOffset, 1);
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();
    const firstDay = new Date(year, month, 1).getDay(); // 0 = Sunday
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();

    // Generate grid items (rows of 7 days)
    const weeks: any[] = [];
    let currentWeek: any[] = [];

    // Prev month padding
    for (let i = firstDay - 1; i >= 0; i--) {
      const prevDay = prevMonthDays - i;
      const prevMonthDate = new Date(year, month - 1, prevDay);
      const prevDateStr = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}-${String(prevDay).padStart(2, '0')}`;
      currentWeek.push({
        day: prevDay,
        dateStr: prevDateStr,
        isCurrentMonth: false,
        isSunday: currentWeek.length === 0,
        isToday: false,
      });
    }

    // Current month days
    for (let d = 1; d <= daysInMonth; d++) {
      const isSunday = currentWeek.length === 0;
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const isToday = today.getFullYear() === year && today.getMonth() === month && today.getDate() === d;
      currentWeek.push({
        day: d,
        dateStr,
        isCurrentMonth: true,
        isSunday,
        isToday,
      });
      if (currentWeek.length === 7) {
        weeks.push(currentWeek);
        currentWeek = [];
      }
    }

    // Next month padding
    if (currentWeek.length > 0) {
      let nextDay = 1;
      while (currentWeek.length < 7) {
        const nextMonthDate = new Date(year, month + 1, nextDay);
        const nextDateStr = `${nextMonthDate.getFullYear()}-${String(nextMonthDate.getMonth() + 1).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`;
        currentWeek.push({
          day: nextDay++,
          dateStr: nextDateStr,
          isCurrentMonth: false,
          isSunday: false,
          isToday: false,
        });
      }
      weeks.push(currentWeek);
    }

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Main Card Container matching Screenshot 4 */}
        <View style={[styles.calendarContainerCard, isDarkMode && styles.calendarContainerCardDark]}>
          {/* Calendar Title Header */}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <IconComp name="calendar-outline" size={20} color="#B07FA8" />
              <Text style={[styles.calMainHeaderTitle, isDarkMode && styles.textWhite]}>Academic Calendar</Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                setAllEventsFilterType('all');
                setShowAllCalendarEventsModal(true);
              }}
              activeOpacity={0.8}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 10,
                backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.22)' : '#FAEDF7',
                borderWidth: 1,
                borderColor: isDarkMode ? 'rgba(176, 127, 168, 0.45)' : '#E5C9E0',
              }}>
              <IconComp name="list-outline" size={15} color={isDarkMode ? '#D8B4D2' : '#8C5E85'} />
              <Text style={{ fontSize: 12, fontWeight: '800', color: isDarkMode ? '#D8B4D2' : '#8C5E85' }}>
                View All Events ({allScheduledEvents.length})
              </Text>
            </TouchableOpacity>
          </View>

          {/* Subheader Toolbar matching Screenshot 4 */}
          <View style={styles.calendarToolbarRow}>
            {/* Left: < Month Year > */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TouchableOpacity
                onPress={() => setCalendarMonthOffset(prev => prev - 1)}
                style={[styles.calNavArrowBtn, isDarkMode && styles.calNavArrowBtnDark]}
                activeOpacity={0.7}>
                <IconComp name="chevron-back" size={16} color={isDarkMode ? '#CBD5E1' : '#475569'} />
              </TouchableOpacity>
              <Text style={[styles.calMonthYearText, isDarkMode && styles.textWhite]}>
                {monthNames[month]} {year}
              </Text>
              <TouchableOpacity
                onPress={() => setCalendarMonthOffset(prev => prev + 1)}
                style={[styles.calNavArrowBtn, isDarkMode && styles.calNavArrowBtnDark]}
                activeOpacity={0.7}>
                <IconComp name="chevron-forward" size={16} color={isDarkMode ? '#CBD5E1' : '#475569'} />
              </TouchableOpacity>
            </View>

            {/* Right: Legend Chips & Today Button */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#c99bc1' }} />
                <Text style={styles.calLegendChipText}>EVENT</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#EF4444' }} />
                <Text style={styles.calLegendChipText}>HOLIDAY</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#F59E0B' }} />
                <Text style={styles.calLegendChipText}>EXAM</Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  setCalendarMonthOffset(0);
                  const d = new Date();
                  const y = d.getFullYear();
                  const m = String(d.getMonth() + 1).padStart(2, '0');
                  const day = String(d.getDate()).padStart(2, '0');
                  setCalendarSelectedDateStr(`${y}-${m}-${day}`);
                }}
                style={[styles.calTodayButton, isDarkMode && styles.calTodayButtonDark]}
                activeOpacity={0.8}>
                <Text style={styles.calTodayButtonText}>Today</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Calendar Grid matching Screenshot 4 */}
          <View style={[styles.calGridTable, isDarkMode && styles.calGridTableDark]}>
            {/* Weekday Label Row */}
            <View style={[styles.calWeekHeaderRow, isDarkMode && styles.calWeekHeaderRowDark]}>
              {['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((dayName, idx) => (
                <View key={dayName} style={[styles.calCellHeader, idx === 6 && { borderRightWidth: 0 }, isDarkMode && styles.calCellHeaderDark]}>
                  <Text style={[styles.calDayLabelText, dayName === 'SUN' && { color: '#EF4444' }]}>{dayName}</Text>
                </View>
              ))}
            </View>

            {/* Week Rows */}
            {weeks.map((week, wIdx) => (
              <View key={`week-${wIdx}`} style={[styles.calWeekRow, isDarkMode && styles.calWeekRowDark]}>
                {week.map((cell: any, cIdx: number) => {
                  const dayEvents = cell.dateStr ? normalizedCalendarEvents.filter((ev: any) => {
                    return cell.dateStr >= ev.startDate && cell.dateStr <= ev.endDate;
                  }) : [];

                  const isSelected = cell.dateStr === calendarSelectedDateStr;

                  return (
                    <TouchableOpacity
                      key={`cell-${wIdx}-${cIdx}`}
                      activeOpacity={0.7}
                      onPress={() => {
                        if (cell.dateStr) {
                          setCalendarSelectedDateStr(cell.dateStr);
                        }
                      }}
                      style={[
                        styles.calDayCell,
                        isDarkMode && styles.calDayCellDark,
                        !cell.isCurrentMonth && (isDarkMode ? { backgroundColor: '#0B0F19' } : { backgroundColor: '#F8FAFC' }),
                        cell.isToday && { backgroundColor: isDarkMode ? '#1E293B' : '#FAEDF7', borderColor: '#B07FA8', borderWidth: 1.5 },
                        isSelected && !cell.isToday && { borderColor: '#B07FA8', borderWidth: 1.5 },
                        cIdx === 6 && { borderRightWidth: 0 },
                      ]}>
                      {/* Day Number Row aligned to right */}
                      <View style={styles.calCellTopRow}>
                        <Text
                          style={[
                            styles.calCellDayNumber,
                            !cell.isCurrentMonth && { color: isDarkMode ? '#475569' : '#94A3B8' },
                            cell.isToday && { color: '#B07FA8', fontWeight: '900' },
                            cell.isSunday && cell.isCurrentMonth && !cell.isToday && { color: '#EF4444' },
                            isSelected && { fontWeight: '900' },
                          ]}>
                          {String(cell.day).padStart(2, '0')}
                        </Text>
                      </View>

                      {/* Events Container */}
                      <View style={styles.calCellEventsList}>
                        {dayEvents.slice(0, 3).map((ev: any, evIdx: number) => {
                          const isMulti = ev.startDate !== ev.endDate;
                          const isStart = cell.dateStr === ev.startDate;
                          const isEnd = cell.dateStr === ev.endDate;
                          const isMiddle = isMulti && !isStart && !isEnd;

                          let bgColor = '#c99bc1'; // primary/event
                          if (ev.type === 'holiday') bgColor = '#EF4444';
                          else if (ev.type === 'exam') bgColor = '#F59E0B';

                          const showTitle = !isMulti || isStart || (isMiddle && cIdx === 0);

                          return (
                            <View
                              key={`ev-${ev.id || evIdx}`}
                              style={[
                                styles.calEventPill,
                                { backgroundColor: bgColor },
                                isMulti && isStart && styles.calMultiDayStart,
                                isMulti && isMiddle && styles.calMultiDayMiddle,
                                isMulti && isEnd && styles.calMultiDayEnd,
                              ]}>
                              <Text
                                style={styles.calEventPillText}
                                numberOfLines={1}
                                ellipsizeMode="tail">
                                {showTitle ? ev.title : ''}
                              </Text>
                            </View>
                          );
                        })}
                        {dayEvents.length > 3 && (
                          <Text style={styles.calMoreEventsIndicator}>
                            +{dayEvents.length - 3}
                          </Text>
                        )}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
          </View>

          {/* Selected Date Detail Card */}
          <View style={[styles.calSelectedSection, isDarkMode && styles.calSelectedSectionDark]}>
            <View style={styles.calSelectedHeaderRow}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <IconComp name="calendar" size={17} color="#B07FA8" />
                <Text style={[styles.calSelectedTitle, isDarkMode && styles.textWhite]}>
                  Events for {formatCalendarDisplayDate(calendarSelectedDateStr)}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={styles.calSelectedBadge}>
                  <Text style={styles.calSelectedBadgeText}>
                    {selectedDayEvents.length} {selectedDayEvents.length === 1 ? 'Event' : 'Events'}
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    setAllEventsFilterType('all');
                    setShowAllCalendarEventsModal(true);
                  }}
                  activeOpacity={0.8}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 10,
                    backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#FAEDF7',
                  }}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: isDarkMode ? '#D8B4D2' : '#8C5E85' }}>
                    All Events
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {selectedDayEvents.length === 0 ? (
              <View style={styles.calNoEventsBox}>
                <IconComp name="checkmark-circle-outline" size={20} color="#10B981" />
                <Text style={styles.calNoEventsText}>No events or holidays on this date.</Text>
              </View>
            ) : (
              <View style={{ gap: 8, marginTop: 8 }}>
                {selectedDayEvents.map((ev: any, idx: number) => {
                  const isHol = ev.type === 'holiday';
                  const isEx = ev.type === 'exam';
                  const badgeColor = isHol ? '#EF4444' : isEx ? '#F59E0B' : '#B07FA8';
                  const badgeBg = isHol
                    ? (isDarkMode ? '#450A0A' : '#FEF2F2')
                    : isEx
                      ? (isDarkMode ? '#451A03' : '#FFFBEB')
                      : (isDarkMode ? '#241624' : '#FAEDF7');
                  const typeLabel = isHol ? 'HOLIDAY' : isEx ? 'EXAM' : 'EVENT';
                  const isMulti = ev.startDate !== ev.endDate;

                  return (
                    <View key={ev.id || idx} style={[styles.calDetailCard, isDarkMode && styles.calDetailCardDark]}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <View style={[styles.calDetailTypeTag, { backgroundColor: badgeBg, borderColor: badgeColor }]}>
                          <View style={[styles.calDetailTypeDot, { backgroundColor: badgeColor }]} />
                          <Text style={[styles.calDetailTypeText, { color: badgeColor }]}>{typeLabel}</Text>
                        </View>
                        <Text style={styles.calDetailDateRange}>
                          {isMulti ? `${ev.startDate} to ${ev.endDate}` : ev.startDate}
                        </Text>
                      </View>
                      <Text style={[styles.calDetailTitle, isDarkMode && styles.textWhite]}>{ev.title}</Text>
                      {Boolean(ev.description) && (
                        <Text style={styles.calDetailDesc}>{ev.description}</Text>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </View>
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 6 — CANTEEN (Web Source of Truth: src/pages/Parent/Canteen.jsx & Screenshot)
  // =========================================================================
  const renderCanteenModule = () => {
    const todayStr = localDateStr();
    const hasMealRequest = (meal: string) =>
      canteenRequests.some(
        r => {
          const st = String(r.status || '').trim().toLowerCase();
          return (
            ymd(r.date || r.requestDate) === todayStr &&
            String(r.mealType || '').trim().toLowerCase() === meal.toLowerCase() &&
            st !== 'cancelled' &&
            st !== 'rejected'
          );
        },
      );
    const requestedBreakfast = hasMealRequest('Breakfast');
    const requestedLunch = hasMealRequest('Lunch');

    const resolvedStudentName =
      activeStudent?.name ||
      (activeStudent?.firstName ? `${activeStudent.firstName} ${activeStudent.lastName || ''}`.trim() : null) ||
      'Student';

    return (
      <ScrollView
        contentContainerStyle={styles.tabScrollContentWithFloatingNav}
        showsVerticalScrollIndicator={false}
        refreshControl={pullRefresh}>
        {/* Header matching Screenshot & Web Canteen.jsx */}
        <View style={[styles.webPageHeaderBox, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.webPageHeaderTitle, isDarkMode && styles.textWhite]}>
                Emergency Canteen Requests
              </Text>
              <Text style={[styles.webPageHeaderSubtitle, isDarkMode && { color: '#94A3B8' }]}>
                If your child forgot their meal, you can request a meal from the school canteen for today.
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => fetchCanteenRequests(true)}
              disabled={canteenRefreshing}
              activeOpacity={0.8}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 10,
                backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9',
                borderWidth: 1,
                borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                opacity: canteenRefreshing ? 0.7 : 1,
              }}>
              {canteenRefreshing ? (
                <ActivityIndicator size="small" color={isDarkMode ? '#CBD5E1' : '#475569'} />
              ) : (
                <IconComp name="refresh-outline" size={14} color={isDarkMode ? '#CBD5E1' : '#475569'} />
              )}
              <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>
                {canteenRefreshing ? 'Refreshing...' : 'Refresh'}
              </Text>
            </TouchableOpacity>
          </View>

          {activeStudent?.id && (
            <View
              style={[
                styles.canteenActiveStudentPill,
                isDarkMode && { backgroundColor: 'rgba(176, 127, 168, 0.2)', borderColor: 'rgba(176, 127, 168, 0.4)' },
              ]}>
              <IconComp name="person-outline" size={13} color={isDarkMode ? '#D8B4D2' : '#8C5E85'} />
              <Text style={[styles.canteenActiveStudentPillText, isDarkMode && { color: '#D8B4D2' }]}>
                Active Student: <Text style={{ fontWeight: '800' }}>{resolvedStudentName}</Text>
              </Text>
            </View>
          )}
        </View>

        {/* 2 Meal Option Cards (Breakfast & Lunch) */}
        <View style={{ gap: 14, marginBottom: 24 }}>
          {/* Breakfast Card */}
          <View style={[styles.canteenMealCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
            <View
              style={[
                styles.canteenMealIconBox,
                isDarkMode ? { backgroundColor: 'rgba(245, 158, 11, 0.2)' } : { backgroundColor: '#FFFBEB' },
              ]}>
              <IconComp name="cafe-outline" size={28} color={isDarkMode ? '#FBBF24' : '#D97706'} />
            </View>
            <Text style={[styles.canteenMealTitle, isDarkMode && styles.textWhite]}>Breakfast</Text>
            <Text style={[styles.canteenMealDesc, isDarkMode && { color: '#94A3B8' }]}>
              Request breakfast for today. Meal will be provided during morning break.
            </Text>

            {requestedBreakfast ? (
              <View
                style={[
                  styles.canteenRequestedBadge,
                  isDarkMode && { backgroundColor: 'rgba(22, 163, 74, 0.15)', borderColor: 'rgba(34, 197, 94, 0.4)' },
                ]}>
                <IconComp name="checkmark-circle-outline" size={18} color={isDarkMode ? '#4ADE80' : '#15803D'} />
                <Text style={[styles.canteenRequestedBadgeText, isDarkMode && { color: '#4ADE80' }]}>
                  Requested for Today
                </Text>
              </View>
            ) : (
              <TouchableOpacity
                style={[styles.canteenRequestBtn, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', borderWidth: 1 }]}
                onPress={() => handleRequestMealSubmit('Breakfast')}
                disabled={isRequestingMeal}
                activeOpacity={0.8}>
                {isRequestingMeal ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.canteenRequestBtnText}>Request Breakfast</Text>
                )}
              </TouchableOpacity>
            )}
          </View>

          {/* Lunch Card */}
          <View style={[styles.canteenMealCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
            <View
              style={[
                styles.canteenMealIconBox,
                isDarkMode ? { backgroundColor: 'rgba(225, 29, 72, 0.2)' } : { backgroundColor: '#FFF1F2' },
              ]}>
              <IconComp name="restaurant-outline" size={28} color={isDarkMode ? '#FB7185' : '#E11D48'} />
            </View>
            <Text style={[styles.canteenMealTitle, isDarkMode && styles.textWhite]}>Lunch</Text>
            <Text style={[styles.canteenMealDesc, isDarkMode && { color: '#94A3B8' }]}>
              Request lunch for today. Meal will be provided during lunch break.
            </Text>

            {requestedLunch ? (
              <View
                style={[
                  styles.canteenRequestedBadge,
                  isDarkMode && { backgroundColor: 'rgba(22, 163, 74, 0.15)', borderColor: 'rgba(34, 197, 94, 0.4)' },
                ]}>
                <IconComp name="checkmark-circle-outline" size={18} color={isDarkMode ? '#4ADE80' : '#15803D'} />
                <Text style={[styles.canteenRequestedBadgeText, isDarkMode && { color: '#4ADE80' }]}>
                  Requested for Today
                </Text>
              </View>
            ) : (
              <TouchableOpacity
                style={[styles.canteenRequestBtn, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', borderWidth: 1 }]}
                onPress={() => handleRequestMealSubmit('Lunch')}
                disabled={isRequestingMeal}
                activeOpacity={0.8}>
                {isRequestingMeal ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.canteenRequestBtnText}>Request Lunch</Text>
                )}
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Request History Section matching Screenshot */}
        <Text style={[{ fontSize: 18, fontWeight: '800', color: '#0F172A', marginBottom: 12 }, isDarkMode && styles.textWhite]}>
          Request History
        </Text>

        <View style={[styles.canteenHistoryCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
          {canteenLoading && canteenRequests.length === 0 ? (
            <View style={{ paddingVertical: 40, alignItems: 'center', gap: 10 }}>
              <ActivityIndicator size="small" color="#B07FA8" />
              <Text style={[{ fontSize: 13, fontWeight: '500', color: '#64748B' }, isDarkMode && { color: '#94A3B8' }]}>
                Loading canteen request history...
              </Text>
            </View>
          ) : canteenError && canteenRequests.length === 0 ? (
            <View style={{ paddingVertical: 32, paddingHorizontal: 16, alignItems: 'center', gap: 10 }}>
              <Text style={{ fontSize: 13, fontWeight: '600', color: '#EF4444', textAlign: 'center' }}>
                {canteenError}
              </Text>
              <TouchableOpacity
                onPress={() => fetchCanteenRequests(true)}
                style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10, backgroundColor: '#B07FA8' }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>Try Again</Text>
              </TouchableOpacity>
            </View>
          ) : canteenRequests.length === 0 ? (
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <Text style={[{ fontSize: 13, fontWeight: '500', color: '#64748B' }, isDarkMode && { color: '#94A3B8' }]}>
                No past canteen requests found.
              </Text>
            </View>
          ) : (
            <View>
              {/* Table Header Row */}
              <View style={[styles.canteenTableHeaderRow, isDarkMode && { backgroundColor: '#0F172A', borderBottomColor: '#334155' }]}>
                <Text style={[styles.canteenTableHeaderText, isDarkMode && { color: '#94A3B8' }, { flex: 1.2 }]}>DATE</Text>
                <Text style={[styles.canteenTableHeaderText, isDarkMode && { color: '#94A3B8' }, { flex: 1.2 }]}>MEAL TYPE</Text>
                <Text style={[styles.canteenTableHeaderText, isDarkMode && { color: '#94A3B8' }, { flex: 1, textAlign: 'right' }]}>STATUS</Text>
              </View>

              {/* Table Data Rows */}
              {canteenRequests.map(req => {
                const rawStatus = String(req.status || 'Pending').trim();
                const sNorm = rawStatus.toLowerCase();
                const displayStatus = rawStatus ? rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1) : 'Pending';
                const isApproved = sNorm === 'approved';
                const isDelivered = sNorm === 'delivered' || sNorm === 'completed' || sNorm === 'served';
                const isRed = sNorm === 'cancelled' || sNorm === 'rejected' || sNorm === 'declined';
                return (
                  <View key={req.id} style={[styles.canteenTableRow, isDarkMode && { borderBottomColor: '#334155' }]}>
                    <Text style={[styles.canteenCellDateText, isDarkMode && styles.textWhite, { flex: 1.2 }]}>
                      {ymd(req.date || req.requestDate)}
                    </Text>
                    <Text style={[styles.canteenCellMealText, isDarkMode && { color: '#CBD5E1' }, { flex: 1.2 }]}>
                      {req.mealType}
                    </Text>
                    <View style={{ flex: 1, alignItems: 'flex-end' }}>
                      <View
                        style={[
                          styles.canteenStatusBadge,
                          isApproved
                            ? (isDarkMode ? { backgroundColor: 'rgba(59, 130, 246, 0.2)', borderColor: 'rgba(96, 165, 250, 0.4)' } : { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' })
                            : isDelivered
                              ? (isDarkMode ? { backgroundColor: 'rgba(22, 163, 74, 0.2)', borderColor: 'rgba(34, 197, 94, 0.4)' } : { backgroundColor: '#ECFDF5', borderColor: '#BBF7D0' })
                              : isRed
                                ? (isDarkMode ? { backgroundColor: 'rgba(220, 38, 38, 0.2)', borderColor: 'rgba(239, 68, 68, 0.4)' } : { backgroundColor: '#FFF1F2', borderColor: '#FECDD3' })
                                : (isDarkMode ? { backgroundColor: 'rgba(245, 158, 11, 0.2)', borderColor: 'rgba(245, 158, 11, 0.4)' } : { backgroundColor: '#FEF3C7', borderColor: '#FDE68A' }),
                        ]}>
                        <Text
                          style={[
                            styles.canteenStatusBadgeText,
                            isApproved
                              ? (isDarkMode ? { color: '#60A5FA' } : { color: '#1D4ED8' })
                              : isDelivered
                                ? (isDarkMode ? { color: '#4ADE80' } : { color: '#15803D' })
                                : isRed
                                  ? (isDarkMode ? { color: '#F87171' } : { color: '#DC2626' })
                                  : (isDarkMode ? { color: '#FBBF24' } : { color: '#B45309' }),
                          ]}>
                          {displayStatus}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 7 — REPORT CARD (Screenshot 3)
  // =========================================================================
  const renderReportCardModule = () => {
    const distinctExams = availableReportExams;

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Header matching Screenshot 3 */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <View style={styles.reportCardAwardIconBox}>
            <IconComp name="ribbon-outline" size={24} color="#B07FA8" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.webPageHeaderTitle}>Academic Report Cards</Text>
            <Text style={styles.webPageHeaderSubtitle}>
              View and download your child's published academic progress records
            </Text>
          </View>
        </View>

        {distinctExams.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 14 }} contentContainerStyle={{ gap: 8 }}>
            {[{ id: '', name: 'All Published Exams' }, ...distinctExams].map((ex: any) => {
              const active = selectedReportExamId === ex.id;
              return (
                <TouchableOpacity
                  key={ex.id || 'all'}
                  onPress={() => setSelectedReportExamId(ex.id)}
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 7,
                    borderRadius: 999,
                    backgroundColor: active ? '#B07FA8' : (isDarkMode ? '#1E293B' : '#FFFFFF'),
                    borderWidth: 1,
                    borderColor: active ? '#B07FA8' : (isDarkMode ? '#334155' : '#E2E8F0'),
                  }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : (isDarkMode ? '#E2E8F0' : '#475569') }}>
                    {ex.name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}

        {reportCardsError ? (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setRefreshTick(n => n + 1)}
            style={{
              backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.18)' : '#FEF2F2',
              borderWidth: 1,
              borderColor: isDarkMode ? 'rgba(248, 113, 113, 0.4)' : '#FECACA',
              borderRadius: 12,
              padding: 12,
              marginBottom: 14,
            }}>
            <Text style={{ fontSize: 12, color: isDarkMode ? '#FCA5A5' : '#B91C1C', fontWeight: '600' }}>
              {reportCardsError} — tap to retry
            </Text>
          </TouchableOpacity>
        ) : null}

        {/* Loading / Empty / Cards matching Web Parent/Grades.jsx */}
        {reportCardsLoading && reportCards.length === 0 ? (
          <View style={styles.reportCardEmptyBox}>
            <ActivityIndicator size="large" color="#B07FA8" />
            <Text style={{ fontSize: 13, color: '#64748B', marginTop: 12, fontWeight: '600' }}>
              Loading published report cards...
            </Text>
          </View>
        ) : reportCards.length === 0 ? (
          <View style={styles.reportCardEmptyBox}>
            <IconComp name="document-text-outline" size={56} color="#CBD5E1" />
            <Text style={styles.reportCardEmptyTitle}>No Report Cards Published</Text>
            <Text style={styles.reportCardEmptySub}>
              Official term-end report cards will appear here once finalized and published by the school administration.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 14 }}>
            {reportCards.map((rc: any) => (
              <View key={rc.id} style={styles.cardContainer}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <View
                    style={{
                      backgroundColor: isDarkMode ? 'rgba(176,127,168,0.18)' : '#FAEDF7',
                      paddingHorizontal: 11,
                      paddingVertical: 4,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: isDarkMode ? 'rgba(176,127,168,0.35)' : '#E5C9E0',
                    }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#D8B4D2' : '#8C5E85' }}>
                      {rc.className || activeStudent?.gradeClass || 'Class'}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <IconComp name="calendar-outline" size={12} color="#94A3B8" />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#94A3B8' }}>
                      {rc.publishedAt ? new Date(rc.publishedAt).toLocaleDateString('en-GB') : 'N/A'}
                    </Text>
                  </View>
                </View>

                <Text style={{ fontSize: 18, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                  {rc.examName || rc.title || 'Term Report Card'}
                </Text>
                <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 3, fontWeight: '600' }}>
                  {rc.publishedBy ? `Published by: ${rc.publishedBy}` : `Academic Year ${rc.academicYear || dynamicAcademicYear}`}
                </Text>

                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 16 }}>
                  <Text style={{ fontSize: 28, fontWeight: '900', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                    {rc.percentage !== null && rc.percentage !== undefined ? `${rc.percentage}%` : '0%'}
                  </Text>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#94A3B8', textTransform: 'uppercase' }}>
                    Overall Result
                  </Text>
                </View>

                <View style={{ borderTopWidth: 1, borderTopColor: isDarkMode ? '#1E293B' : '#F1F5F9', marginTop: 14, paddingTop: 14, gap: 8 }}>
                  <TouchableOpacity
                    onPress={() => setSelectedReportCard(rc)}
                    activeOpacity={0.8}
                    style={{
                      paddingVertical: 11,
                      borderRadius: 12,
                      backgroundColor: '#B07FA8',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexDirection: 'row',
                      gap: 6,
                    }}>
                    <IconComp name="document-text-outline" size={16} color="#FFFFFF" />
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF' }}>View Details</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => handleDownloadReportCard(rc)}
                    disabled={downloadingReportId === String(rc.id)}
                    activeOpacity={0.8}
                    style={{
                      paddingVertical: 10,
                      borderRadius: 12,
                      borderWidth: 1.5,
                      borderColor: '#B07FA8',
                      backgroundColor: isDarkMode ? 'rgba(176,127,168,0.12)' : '#FFFFFF',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexDirection: 'row',
                      gap: 6,
                      opacity: downloadingReportId === String(rc.id) ? 0.6 : 1,
                    }}>
                    {downloadingReportId === String(rc.id) ? (
                      <ActivityIndicator size="small" color="#B07FA8" />
                    ) : (
                      <IconComp name="download-outline" size={16} color="#B07FA8" />
                    )}
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#B07FA8' }}>Download PDF</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 8 — FEES & PAYMENTS (100% Web Parity with Fees.jsx)
  // =========================================================================
  const renderFeesModule = () => {
    const today = new Date().toISOString().slice(0, 10);
    const hasActiveFeeFilters = feeStatusFilter !== 'All' || feeCategoryFilter !== 'All categories';

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Header matching Web with Download Ledger button */}
        <View style={styles.webPageHeaderBox}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.webPageHeaderTitle, isDarkMode && styles.textWhite]}>Fees & Payments</Text>
              <Text style={[styles.webPageHeaderSubtitle, isDarkMode && styles.textMutedDark]}>
                Monitor fee invoices, receipts, and outstanding dues for your linked student.
              </Text>
            </View>
            <TouchableOpacity
              style={[
                styles.feeDownloadLedgerBtn,
                isDarkMode && styles.feeDownloadLedgerBtnDark,
                downloadingLedger && { opacity: 0.7 },
              ]}
              onPress={handleDownloadLedger}
              disabled={downloadingLedger}
              activeOpacity={0.8}>
              {downloadingLedger ? (
                <ActivityIndicator size="small" color={isDarkMode ? '#F8FAFC' : '#0F172A'} />
              ) : (
                <>
                  <IconComp name="document-text-outline" size={15} color={isDarkMode ? '#F8FAFC' : '#334155'} />
                  <Text style={[styles.feeDownloadLedgerBtnText, isDarkMode && styles.textWhite]}>
                    Download Ledger
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* 3 Summary Statistic KPI Cards */}
        <View style={{ gap: 10, marginBottom: 16 }}>
          {/* Row 1: TOTAL INVOICED & PAID AMOUNT */}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {/* Card 1: TOTAL INVOICED */}
            <View style={[styles.feeStatCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }, { flex: 1 }]}>
              <View style={[styles.feeStatAccentLine, { backgroundColor: '#94A3B8' }]} />
              <View style={styles.feeStatContent}>
                <View style={[styles.feeStatIconBox, { backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC' }]}>
                  <IconComp name="receipt-outline" size={20} color={isDarkMode ? '#CBD5E1' : '#64748B'} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.feeStatLabel, isDarkMode && styles.textMutedDark]}>TOTAL INVOICED</Text>
                  <Text style={[styles.feeStatValue, isDarkMode && styles.textWhite]}>
                    ₹{feeStats.totalInvoiced.toLocaleString()}
                  </Text>
                </View>
              </View>
            </View>

            {/* Card 2: PAID AMOUNT */}
            <View style={[styles.feeStatCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }, { flex: 1 }]}>
              <View style={[styles.feeStatAccentLine, { backgroundColor: '#10B981' }]} />
              <View style={styles.feeStatContent}>
                <View style={[styles.feeStatIconBox, { backgroundColor: isDarkMode ? '#064E3B' : '#ECFDF5' }]}>
                  <IconComp name="trending-up" size={20} color="#059669" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.feeStatLabel, isDarkMode && styles.textMutedDark]}>PAID AMOUNT</Text>
                  <Text style={[styles.feeStatValue, isDarkMode && styles.textWhite]}>
                    ₹{feeStats.paid.toLocaleString()}
                  </Text>
                </View>
              </View>
            </View>
          </View>

          {/* Row 2: OUTSTANDING / OVERDUE BALANCE */}
          <View style={[styles.feeStatCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
            <View style={[styles.feeStatAccentLine, { backgroundColor: feeStats.overdueCount > 0 ? '#EF4444' : '#F59E0B' }]} />
            <View style={styles.feeStatContent}>
              <View
                style={[
                  styles.feeStatIconBox,
                  {
                    backgroundColor: feeStats.overdueCount > 0
                      ? (isDarkMode ? '#7F1D1D' : '#FEF2F2')
                      : (isDarkMode ? '#78350F' : '#FFFBEB'),
                  },
                ]}>
                <IconComp
                  name="warning-outline"
                  size={20}
                  color={feeStats.overdueCount > 0 ? '#DC2626' : '#D97706'}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.feeStatLabel, isDarkMode && styles.textMutedDark]}>
                  {feeStats.overdueCount > 0 ? 'OVERDUE BALANCE' : 'OUTSTANDING BALANCE'}
                </Text>
                <Text
                  style={[
                    styles.feeStatValue,
                    {
                      color: feeStats.overdueCount > 0
                        ? '#DC2626'
                        : (feeStats.pending > 0 ? '#D97706' : (isDarkMode ? '#F8FAFC' : '#0F172A')),
                    },
                  ]}>
                  ₹{feeStats.pending.toLocaleString()}
                </Text>
                {feeStats.overdueCount > 0 && (
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#DC2626', marginTop: 2 }}>
                    {feeStats.overdueCount} Invoice(s) Past Due
                  </Text>
                )}
              </View>
            </View>
          </View>
        </View>

        {/* Dues Alert Banner (matching Web Parity - Image 1) */}
        {feeStats.pending > 0 && (
          <View
            style={[
              styles.feesDuesBanner,
              feeStats.overdueCount > 0 ? styles.feesDuesBannerOverdue : null,
              isDarkMode && (feeStats.overdueCount > 0 ? styles.feesDuesBannerOverdueDark : styles.feesDuesBannerDark),
            ]}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
              <View
                style={[
                  styles.feesDuesIconBox,
                  { backgroundColor: feeStats.overdueCount > 0 ? '#EF4444' : '#F59E0B' },
                ]}>
                <IconComp name="warning" size={20} color="#FFFFFF" />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                  <View
                    style={[
                      styles.feesDuesBadge,
                      { backgroundColor: feeStats.overdueCount > 0 ? '#FEE2E2' : '#FEF3C7' },
                    ]}>
                    <Text
                      style={[
                        styles.feesDuesBadgeText,
                        { color: feeStats.overdueCount > 0 ? '#991B1B' : '#78350F' },
                      ]}>
                      {feeStats.overdueCount > 0 ? '⚠️ Immediate Action Required' : '💳 PENDING FEES'}
                    </Text>
                  </View>
                  {feeStats.overdueCount > 0 && (
                    <View style={{ backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.2)' : '#FFFFFF', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, borderWidth: 1, borderColor: isDarkMode ? 'rgba(248, 113, 113, 0.4)' : '#FECACA' }}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#FCA5A5' : '#DC2626' }}>
                        {feeStats.overdueCount} Overdue
                      </Text>
                    </View>
                  )}
                </View>

                <Text style={[styles.feesDuesTitle, isDarkMode && styles.textWhite]}>
                  {feeStats.overdueCount > 0
                    ? `You have ₹${feeStats.pending.toLocaleString()} in overdue fees requiring immediate settlement.`
                    : `You have an outstanding balance of ₹${feeStats.pending.toLocaleString()} pending payment.`}
                </Text>
                <Text style={[styles.feesDuesSubtitle, isDarkMode && styles.textMutedDark]}>
                  {feeStats.overdueCount > 0
                    ? 'Please settle overdue items immediately to keep your child’s account active.'
                    : 'Payments are collected at the school office. Please settle pending invoices before their due date.'}
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* Invoice Log Card with Status Pills (All, Pending, Overdue, Paid) + Category Dropdown */}
        <View style={[styles.invoiceLogContainerCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
          <View style={[styles.invoiceLogHeaderBar, isDarkMode && { backgroundColor: '#1E293B', borderBottomColor: '#334155' }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={[styles.invoiceLogHeaderTitle, isDarkMode && styles.textWhite]}>Invoice Log</Text>
              {invoicesList.length > 0 && (
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#94A3B8' }}>
                  {filteredInvoices.length} Record{filteredInvoices.length === 1 ? '' : 's'}
                </Text>
              )}
            </View>

            {/* Status Filter Pills + All Categories Dropdown */}
            <View style={styles.feeFiltersBar}>
              <View style={styles.feeStatusPillsRow}>
                {(['All', 'Pending', 'Overdue', 'Paid'] as const).map(statusOpt => {
                  const isActive = feeStatusFilter === statusOpt;
                  return (
                    <TouchableOpacity
                      key={statusOpt}
                      style={[
                        styles.feeFilterPillBtn,
                        isDarkMode && styles.feeFilterPillBtnDark,
                        isActive && styles.feeFilterPillBtnActive,
                      ]}
                      onPress={() => setFeeStatusFilter(statusOpt)}
                      activeOpacity={0.8}>
                      <Text
                        style={[
                          styles.feeFilterPillText,
                          isDarkMode && { color: '#CBD5E1' },
                          isActive && styles.feeFilterPillTextActive,
                        ]}>
                        {statusOpt}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <TouchableOpacity
                style={[
                  styles.feeCategoryDropdownTrigger,
                  isDarkMode && styles.feeCategoryDropdownTriggerDark,
                  feeCategoryFilter !== 'All categories' && { borderColor: '#B07FA8' },
                ]}
                onPress={() => setShowFeeCategoryDropdown(true)}
                activeOpacity={0.8}
                accessibilityLabel="Filter Fees by Category">
                <Text
                  style={[
                    styles.feeCategoryDropdownTriggerText,
                    isDarkMode && styles.textWhite,
                  ]}
                  numberOfLines={1}>
                  {feeCategoryFilter}
                </Text>
                <IconComp name="chevron-down" size={14} color={isDarkMode ? '#CBD5E1' : '#64748B'} />
              </TouchableOpacity>
            </View>
          </View>

          {invoicesList.length === 0 ? (
            <View style={styles.invoiceLogEmptyBox}>
              <IconComp name="receipt-outline" size={48} color="#CBD5E1" />
              <Text style={styles.invoiceLogEmptyText}>No fee invoices generated yet.</Text>
            </View>
          ) : filteredInvoices.length === 0 ? (
            <View style={styles.invoiceLogEmptyBox}>
              <IconComp name="receipt-outline" size={44} color={isDarkMode ? '#475569' : '#CBD5E1'} />
              <Text style={styles.invoiceLogEmptyText}>No fees match the selected filters.</Text>
              {hasActiveFeeFilters && (
                <TouchableOpacity
                  style={styles.feeResetFiltersBtn}
                  onPress={() => {
                    setFeeStatusFilter('All');
                    setFeeCategoryFilter('All categories');
                  }}
                  activeOpacity={0.8}>
                  <Text style={styles.feeResetFiltersBtnText}>Show All Fees</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : (
            <View style={{ padding: 14, gap: 12 }}>
              {filteredInvoices.map(inv => {
                const isPaid = String(inv.status || '').toLowerCase() === 'paid';
                const isCancelled = String(inv.status || '').toLowerCase() === 'cancelled';
                const isOverdue = !isPaid && !isCancelled && (Boolean(inv.isOverdue) || (Boolean(inv.dueDate) && String(inv.dueDate).slice(0, 10) < today));
                const title = inv.feeName || inv.name || 'School Fee';
                const invoicedDate = inv.createdAt ? new Date(inv.createdAt).toLocaleDateString('en-GB') : 'Standard Fee';
                const ay = inv.customData?.academicYear;
                const dueDateFormatted = inv.dueDate ? new Date(inv.dueDate.includes('T') ? inv.dueDate : `${inv.dueDate}T00:00:00`).toLocaleDateString('en-GB') : 'N/A';
                const amountNum = Number(inv.amount || 0);
                const concessionNum = getInvoiceConcession(inv);
                const balanceNum = getInvoiceBalance(inv);

                return (
                  <View
                    key={inv.id}
                    style={[
                      styles.feeInvoiceRowCard,
                      isOverdue && styles.feeInvoiceRowCardOverdue,
                      isDarkMode && (isOverdue ? { borderColor: '#7F1D1D', backgroundColor: '#1C1517' } : { backgroundColor: '#1E293B', borderColor: '#334155' }),
                    ]}>
                    {/* Top Row: Fee Details & Status Badge */}
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.feeInvoiceTitle, isDarkMode && styles.textWhite]}>{title}</Text>
                        <Text style={[styles.feeInvoiceSubtitle, isDarkMode && styles.textMutedDark]}>
                          Invoiced on {invoicedDate}{ay ? ` · AY ${ay}` : ''}
                        </Text>
                      </View>

                      {/* Status Badge */}
                      {isPaid ? (
                        <View style={styles.feePaidBadge}>
                          <IconComp name="checkmark-circle" size={12} color="#059669" />
                          <Text style={styles.feePaidBadgeText}>Paid</Text>
                        </View>
                      ) : isOverdue ? (
                        <View style={styles.feeOverdueBadge}>
                          <IconComp name="alert-circle" size={12} color="#DC2626" />
                          <Text style={styles.feeOverdueBadgeText}>Overdue</Text>
                        </View>
                      ) : isCancelled ? (
                        <View style={[styles.feePendingBadge, { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9', borderColor: isDarkMode ? '#475569' : '#E2E8F0' }]}>
                          <Text style={[styles.feePendingBadgeText, { color: isDarkMode ? '#CBD5E1' : '#64748B' }]}>Cancelled</Text>
                        </View>
                      ) : (
                        <View style={styles.feePendingBadge}>
                          <Text style={styles.feePendingBadgeText}>Pending</Text>
                        </View>
                      )}
                    </View>

                    {/* Middle Row: Due Date, Amount, Concession, Balance (2x2 clean grid) */}
                    <View
                      style={{
                        marginTop: 10,
                        paddingTop: 10,
                        borderTopWidth: 1,
                        borderTopColor: isDarkMode ? '#334155' : '#F1F5F9',
                        gap: 10,
                      }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.feeColLabel, isDarkMode && styles.textMutedDark]}>DUE DATE</Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2, flexWrap: 'wrap' }}>
                            <Text
                              style={[
                                styles.feeDueDateValue,
                                isOverdue && { color: '#DC2626', fontWeight: '800' },
                                isDarkMode && !isOverdue && styles.textWhite,
                              ]}>
                              {dueDateFormatted}
                            </Text>
                            {isOverdue && (
                              <View style={styles.feeOverdueTagPill}>
                                <Text style={styles.feeOverdueTagPillText}>Overdue</Text>
                              </View>
                            )}
                          </View>
                        </View>
                        <View style={{ alignItems: 'flex-end', flex: 1 }}>
                          <Text style={[styles.feeColLabel, isDarkMode && styles.textMutedDark]}>AMOUNT</Text>
                          <Text style={[styles.feeAmountValue, isDarkMode && styles.textWhite]}>
                            ₹{amountNum.toLocaleString()}
                          </Text>
                        </View>
                      </View>

                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.feeColLabel, isDarkMode && styles.textMutedDark]}>CONCESSION</Text>
                          <Text
                            style={[
                              styles.feeDueDateValue,
                              { marginTop: 2 },
                              concessionNum > 0
                                ? { color: '#B07FA8', fontWeight: '700' }
                                : (isDarkMode && { color: '#94A3B8' }),
                            ]}>
                            {concessionNum > 0 ? `-₹${concessionNum.toLocaleString()}` : '-'}
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end', flex: 1 }}>
                          <Text style={[styles.feeColLabel, isDarkMode && styles.textMutedDark]}>BALANCE</Text>
                          <Text
                            style={[
                              styles.feeBalanceValue,
                              {
                                color: balanceNum > 0
                                  ? (isOverdue ? '#DC2626' : (isDarkMode ? '#F8FAFC' : '#0F172A'))
                                  : '#059669',
                              },
                            ]}>
                            ₹{balanceNum.toLocaleString()}
                          </Text>
                        </View>
                      </View>
                    </View>

                    {/* Bottom Row: Actions (Web Parity matching Images 1-4) */}
                    <View
                      style={{
                        marginTop: 10,
                        paddingTop: 10,
                        borderTopWidth: 1,
                        borderTopColor: isDarkMode ? '#334155' : '#F1F5F9',
                      }}>
                      {isCancelled ? (
                        <Text style={[styles.feeCancelledText, isDarkMode && styles.textMutedDark]}>Cancelled</Text>
                      ) : isPaid ? (
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                          <View style={{ flex: 1, minWidth: 140 }}>
                            <Text style={[styles.feeReceiptText, isDarkMode && styles.textMutedDark]}>
                              {[
                                inv.receiptNumber ? inv.receiptNumber : 'Fully Settled',
                                inv.paymentMode || null,
                                inv.paidAt ? `Paid ${new Date(inv.paidAt).toLocaleDateString('en-GB')}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </Text>
                          </View>
                          <TouchableOpacity
                            style={styles.feeDownloadInvoiceBtn}
                            onPress={() => handleDownloadInvoice(inv)}
                            disabled={downloadingInvoiceId === inv.id}
                            activeOpacity={0.8}>
                            {downloadingInvoiceId === inv.id ? (
                              <ActivityIndicator size="small" color="#FFFFFF" />
                            ) : (
                              <>
                                <IconComp name="download-outline" size={14} color="#FFFFFF" />
                                <Text style={styles.feeDownloadInvoiceBtnText}>Invoice</Text>
                              </>
                            )}
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <View>
                          {inv.dueDate && (() => {
                            const d = daysBetween(inv.dueDate);
                            return d < 0 ? (
                              <Text style={styles.feeOverdueOfficeText}>
                                Overdue by {Math.abs(d)} day{Math.abs(d) === 1 ? '' : 's'} · Pay at school office
                              </Text>
                            ) : (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <IconComp name="time-outline" size={13} color="#D97706" />
                                <Text style={styles.feePendingOfficeText}>
                                  {d === 0 ? 'Due today' : `Due in ${d} day${d === 1 ? '' : 's'}`} · Pay at school office
                                </Text>
                              </View>
                            );
                          })()}
                        </View>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView >
    );
  };

  // =========================================================================
  // RENDER: MODULE 9 — LEAVE REQUESTS (Source: Screenshot 1)
  // =========================================================================
  const renderLeaveRequestsModule = () => {
    const studentName = activeStudent
      ? `${activeStudent.firstName || ''} ${activeStudent.lastName || activeStudent.name || 'Student'}`.trim()
      : 'Student';

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Screen Title Header */}
        <View style={{ marginBottom: 16, marginTop: 4 }}>
          <Text style={{ fontSize: 20, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', letterSpacing: -0.4 }}>
            Student Leave Requests
          </Text>
          <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 4, lineHeight: 17 }}>
            Submit leaves on behalf of {studentName} and track approval status.
          </Text>
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: '#B07FA8',
              paddingHorizontal: 16,
              paddingVertical: 10,
              borderRadius: 10,
              gap: 8,
              marginTop: 12,
              alignSelf: 'flex-start',
              shadowColor: '#B07FA8',
              shadowOffset: { width: 0, height: 2 },
              shadowOpacity: 0.25,
              shadowRadius: 4,
              elevation: 3,
            }}
            onPress={() => {
              setEditingLeave(null);
              setLeaveSelectedFile(null);
              setLeaveForm({
                leaveType: 'Sick Leave',
                customType: '',
                startDate: '',
                endDate: '',
                reason: '',
              });
              setShowApplyLeaveModal(true);
            }}
            activeOpacity={0.85}>
            <IconComp name="add" size={18} color="#FFFFFF" />
            <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Submit Student Leave</Text>
          </TouchableOpacity>
        </View>

        {/* Leave History Card matching Screenshot 1 */}
        <View style={{ backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#F1F5F9', overflow: 'hidden', elevation: 1, shadowColor: isDarkMode ? '#000' : '#64748B', shadowOpacity: 0.04, shadowRadius: 3 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: isDarkMode ? '#1E293B' : '#F8FAFC' }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>Leave History</Text>
            <Text style={{ fontSize: 12, color: '#94A3B8', fontWeight: '500' }}>
              {leavesList.length} Applications
            </Text>
          </View>

          <View style={{ padding: 20 }}>
            {leavesList.length === 0 ? (
              <View style={{ paddingVertical: 44, alignItems: 'center' }}>
                <IconComp name="calendar-outline" size={44} color={isDarkMode ? '#475569' : '#CBD5E1'} />
                <Text style={{ fontSize: 13, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 12, fontWeight: '500' }}>
                  No leave requests submitted yet.
                </Text>
              </View>
            ) : (
              leavesList.map(leave => (
                <View key={leave.id} style={{ padding: 14, backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderRadius: 12, marginBottom: 10, borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0' }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                        {leave.leaveType || 'Student Leave'}
                      </Text>
                      <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 2 }}>
                        {leave.startDate} → {leave.endDate}
                      </Text>
                      <Text style={{ fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#334155', marginTop: 6 }}>
                        Reason: {leave.reason}
                      </Text>
                      {leave.supportingDoc && (
                        <TouchableOpacity
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6 }}
                          activeOpacity={0.75}
                          onPress={() => {
                            const url =
                              typeof leave.supportingDoc === 'string'
                                ? leave.supportingDoc
                                : leave.supportingDoc.url || leave.supportingDoc.uri || '';
                            const name =
                              typeof leave.supportingDoc === 'object' && leave.supportingDoc
                                ? leave.supportingDoc.name
                                : undefined;
                            if (!url || url === '#') {
                              showToast('Document URL is not available.');
                              return;
                            }
                            handleOpenDocument(url, name);
                          }}>
                          <IconComp name="document-attach-outline" size={14} color="#b07fa8" />
                          <Text style={{ fontSize: 11, color: '#b07fa8', fontWeight: '600', textDecorationLine: 'underline' }}>
                            {typeof leave.supportingDoc === 'string'
                              ? 'Supporting Document'
                              : `${leave.supportingDoc.name || 'Supporting Document'}${leave.supportingDoc.size ? ` (${leave.supportingDoc.size})` : ''}`}
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                    <View
                      style={[
                        styles.hwStatusPill,
                        String(leave.status).toLowerCase() === 'approved'
                          ? { backgroundColor: isDarkMode ? 'rgba(16, 185, 129, 0.18)' : '#DCFCE7' }
                          : String(leave.status).toLowerCase() === 'rejected'
                            ? { backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.18)' : '#FEE2E2' }
                            : { backgroundColor: isDarkMode ? 'rgba(245, 158, 11, 0.18)' : '#FEF3C7' },
                      ]}>
                      <Text
                        style={[
                          styles.hwStatusPillText,
                          String(leave.status).toLowerCase() === 'approved'
                            ? { color: isDarkMode ? '#4ADE80' : '#15803D' }
                            : String(leave.status).toLowerCase() === 'rejected'
                              ? { color: isDarkMode ? '#F87171' : '#DC2626' }
                              : { color: isDarkMode ? '#FBBF24' : '#B45309' },
                        ]}>
                        {leave.status || 'Pending'}
                      </Text>
                    </View>
                  </View>
                  {String(leave.status || 'Pending').toLowerCase() === 'pending' && (
                    <View
                      style={{
                        flexDirection: 'row',
                        justifyContent: 'flex-end',
                        marginTop: 10,
                        paddingTop: 10,
                        borderTopWidth: 1,
                        borderTopColor: isDarkMode ? '#334155' : '#E2E8F0',
                      }}>
                      <TouchableOpacity
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                          paddingHorizontal: 12,
                          paddingVertical: 6,
                          borderRadius: 8,
                          backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.18)' : '#FAF5FF',
                          borderWidth: 1,
                          borderColor: isDarkMode ? 'rgba(176, 127, 168, 0.4)' : '#E9D5FF',
                        }}
                        activeOpacity={0.8}
                        onPress={() => handleOpenEditLeave(leave)}>
                        <IconComp name="create-outline" size={14} color="#b07fa8" />
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#b07fa8' }}>Edit</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              ))
            )}
          </View>
        </View>
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 10 — TIMETABLE (1:1 Web ParentTimetable.jsx Table-Wise Weekly Grid)
  // =========================================================================
  const renderTimetableModule = () => {
    const days: ('Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday')[] = [
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
    ];
    const todayName = days[new Date().getDay() - 1] || null;

    const formatTimeStr = (t: string) => {
      if (!t) return '';
      if (t.includes('AM') || t.includes('PM') || t.includes('am') || t.includes('pm')) return t;
      const parts = t.split(':');
      if (parts.length < 2) return t;
      let h = parseInt(parts[0], 10);
      const m = parts[1];
      const ampm = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      return `${h.toString().padStart(2, '0')}:${m} ${ampm}`;
    };

    const subjectOf = (p: any) =>
      p?.subjectName || p?.subject?.name || (typeof p?.subject === 'string' ? p.subject : '') || 'Subject';
    const teacherOf = (p: any) =>
      p?.teacherName || p?.teacher?.name || (typeof p?.teacher === 'string' ? p.teacher : '') || '';

    const classId = activeStudent?.classId || activeStudent?.class?.id || '';
    const sectionId = activeStudent?.sectionId || activeStudent?.section?.id || '';
    const ttKey = classId ? (sectionId ? `${classId}__${sectionId}` : String(classId)) : '';
    const gradeClass = (activeStudent?.gradeClass || activeStudent?.className || '').trim().toLowerCase();

    const rawSchedule: any =
      (ttKey && dynamicTimetables[ttKey]) ||
      (classId && dynamicTimetables[String(classId)]) ||
      null;

    const schedule: Record<string, any[]> = {};
    days.forEach(d => {
      schedule[d] = Array.isArray(rawSchedule?.[d]) ? rawSchedule[d] : [];
    });

    const hasAnyPeriod = days.some(d => schedule[d].length > 0);
    const periodTemplate: any[] =
      (ttKey && timetableTemplates[ttKey]) ||
      timetableTemplates['__global'] ||
      (classId && timetableTemplates[String(classId)]) ||
      (gradeClass && timetableTemplates[gradeClass]) ||
      [];

    // Exact match to Web ParentTimetable.jsx slotIdOf(p) with leading-zero time tolerance
    const normClock = (v: any) => String(v || '').trim().replace(/^0(?=\d:)/, '');
    const slotIdOf = (p: any): string | null => {
      if (p?.templateSlotId) {
        const sid = String(p.templateSlotId);
        if (periodTemplate.some((s: any) => String(s.id) === sid)) return sid;
      }
      const hit = periodTemplate.find(
        (s: any) => !s.isBreak && normClock(s.start) === normClock(p?.startTime) && normClock(s.end) === normClock(p?.endTime)
      );
      return hit?.id ? String(hit.id) : null;
    };

    const studentDisplayName = activeStudent?.name || activeStudent?.firstName || 'Student';
    const childClassLabel =
      activeStudent?.gradeClass ||
      [activeStudent?.class?.name || activeStudent?.className, activeStudent?.section?.name || activeStudent?.sectionName]
        .filter(Boolean)
        .join(' - ');

    const PERIOD_COL_W = 130;
    const DAY_COL_W = 136;
    const TABLE_W = PERIOD_COL_W + days.length * DAY_COL_W;

    const renderPeriodCard = (p: any) => (
      <View
        style={{
          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
          borderRadius: 12,
          borderWidth: 1,
          borderColor: isDarkMode ? '#334155' : '#E2E8F0',
          padding: 9,
          flex: 1,
          justifyContent: 'space-between',
        }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 5 }}>
          <IconComp name="book-outline" size={13} color="#B07FA8" style={{ marginTop: 2 }} />
          <Text
            style={{ fontSize: 12.5, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', flex: 1 }}
            numberOfLines={2}>
            {subjectOf(p)}
          </Text>
        </View>
        {Boolean(teacherOf(p)) && (
          <View
            style={{
              marginTop: 6,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC',
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: isDarkMode ? '#334155' : '#F1F5F9',
              alignSelf: 'flex-start',
              maxWidth: '100%',
            }}>
            <IconComp name="person-outline" size={10} color={isDarkMode ? '#94A3B8' : '#64748B'} />
            <Text style={{ fontSize: 10.5, fontWeight: '600', color: isDarkMode ? '#CBD5E1' : '#475569' }} numberOfLines={1}>
              {teacherOf(p)}
            </Text>
          </View>
        )}
      </View>
    );

    const others = periodTemplate.length > 0
      ? days.flatMap(day => schedule[day].filter((p: any) => !slotIdOf(p)).map((p: any) => ({ day, p })))
      : [];

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        {/* Header Title (Matches Web ParentTimetable.jsx / Image 1) */}
        <View style={styles.webPageHeaderBox}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <IconComp name="calendar-outline" size={26} color="#B07FA8" />
            <Text style={[styles.webPageHeaderTitle, isDarkMode && styles.textWhite]}>Timetable</Text>
          </View>
          <Text style={[styles.webPageHeaderSubtitle, isDarkMode && styles.textMutedDark]}>
            Weekly schedule for {studentDisplayName}{childClassLabel ? ` (${childClassLabel})` : ''}
          </Text>
        </View>

        {timetableLoading && !hasAnyPeriod ? (
          <View style={[styles.webAttendanceCardSection, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }, { marginTop: 12, paddingVertical: 56, alignItems: 'center' }]}>
            <ActivityIndicator size="large" color="#B07FA8" />
            <Text style={{ fontSize: 13, fontWeight: '600', color: '#64748B', marginTop: 12 }}>Loading timetable...</Text>
          </View>
        ) : !hasAnyPeriod ? (
          <View style={[styles.webAttendanceCardSection, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }, { marginTop: 12 }]}>
            <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 64, paddingHorizontal: 20 }}>
              <IconComp name="calendar-outline" size={48} color={isDarkMode ? '#475569' : '#CBD5E1'} style={{ marginBottom: 14, opacity: 0.8 }} />
              <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B', textAlign: 'center' }}>
                No timetable has been published for this section yet.
              </Text>
            </View>
          </View>
        ) : periodTemplate.length > 0 ? (
          /* Web Image 1 Template-Wise Table Grid */
          <View
            style={{
              marginTop: 8,
              borderRadius: 18,
              borderWidth: 1,
              borderColor: isDarkMode ? '#334155' : '#E2E8F0',
              backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
              overflow: 'hidden',
            }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={true}>
              <View style={{ width: TABLE_W }}>
                {/* Header Row */}
                <View
                  style={{
                    flexDirection: 'row',
                    backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                    borderBottomWidth: 1,
                    borderBottomColor: isDarkMode ? '#334155' : '#E2E8F0',
                  }}>
                  <View style={{ width: PERIOD_COL_W, padding: 12, justifyContent: 'center' }}>
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#94A3B8', textTransform: 'uppercase', letterSpacing: 0.6 }}>
                      PERIOD
                    </Text>
                  </View>
                  {days.map(day => {
                    const isToday = day === todayName;
                    return (
                      <View
                        key={day}
                        style={{
                          width: DAY_COL_W,
                          padding: 12,
                          borderLeftWidth: 1,
                          borderLeftColor: isDarkMode ? '#334155' : '#E2E8F0',
                          backgroundColor: isToday ? (isDarkMode ? 'rgba(176,127,168,0.2)' : '#FAEDF7') : 'transparent',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}>
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: '800',
                            textTransform: 'uppercase',
                            letterSpacing: 0.5,
                            color: isToday ? (isDarkMode ? '#D8B4D2' : '#8C5E85') : (isDarkMode ? '#E2E8F0' : '#334155'),
                          }}>
                          {day}
                        </Text>
                      </View>
                    );
                  })}
                </View>

                {/* Template Rows (Periods + Breaks) */}
                {periodTemplate.map((tSlot: any, sIdx: number) => {
                  const timeStr = [tSlot.start ? formatTimeStr(tSlot.start) : '', tSlot.end ? formatTimeStr(tSlot.end) : '']
                    .filter(Boolean)
                    .join(' - ');

                  if (tSlot.isBreak || tSlot.slotType !== 'PERIOD') {
                    return (
                      <View
                        key={tSlot.id || `brk_${sIdx}`}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          paddingVertical: 9,
                          paddingHorizontal: 12,
                          backgroundColor: isDarkMode ? 'rgba(217, 119, 6, 0.16)' : '#FFFBEB',
                          borderBottomWidth: 1,
                          borderBottomColor: isDarkMode ? 'rgba(245, 158, 11, 0.3)' : '#FDE68A',
                        }}>
                        <IconComp
                          name={tSlot.slotType === 'LUNCH' ? 'restaurant-outline' : 'cafe-outline'}
                          size={13}
                          color={isDarkMode ? '#FBBF24' : '#B45309'}
                        />
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: isDarkMode ? '#FBBF24' : '#B45309' }}>
                          {tSlot.name}{timeStr ? ` · ${timeStr}` : ''}
                        </Text>
                      </View>
                    );
                  }

                  return (
                    <View
                      key={tSlot.id || `slot_${sIdx}`}
                      style={{
                        flexDirection: 'row',
                        borderBottomWidth: sIdx === periodTemplate.length - 1 ? 0 : 1,
                        borderBottomColor: isDarkMode ? '#1E293B' : '#E2E8F0',
                        backgroundColor: isDarkMode ? '#131B2E' : '#F8FAFC',
                      }}>
                      {/* Period Column */}
                      <View
                        style={{
                          width: PERIOD_COL_W,
                          padding: 11,
                          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                          justifyContent: 'center',
                        }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: isDarkMode ? '#F1F5F9' : '#1E293B' }}>
                          {tSlot.name}
                        </Text>
                        {Boolean(timeStr) && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                            <IconComp name="time-outline" size={11} color="#B07FA8" />
                            <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#B07FA8', flexShrink: 1 }}>
                              {timeStr}
                            </Text>
                          </View>
                        )}
                      </View>

                      {/* Monday..Saturday Cells */}
                      {days.map(day => {
                        const p = schedule[day].find((x: any) => slotIdOf(x) === tSlot.id);
                        return (
                          <View
                            key={day}
                            style={{
                              width: DAY_COL_W,
                              padding: 7,
                              borderLeftWidth: 1,
                              borderLeftColor: isDarkMode ? '#1E293B' : '#E2E8F0',
                              minHeight: 78,
                              justifyContent: 'center',
                            }}>
                            {p ? (
                              renderPeriodCard(p)
                            ) : (
                              <Text style={{ textAlign: 'center', fontSize: 12, fontWeight: '700', color: isDarkMode ? '#475569' : '#CBD5E1' }}>
                                —
                              </Text>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  );
                })}
              </View>
            </ScrollView>

            {others.length > 0 && (
              <View style={{ margin: 12, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0', backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', gap: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: isDarkMode ? '#E2E8F0' : '#334155', marginBottom: 2 }}>
                  Other periods
                </Text>
                {others.map(({ day, p }, oIdx) => (
                  <View
                    key={`${day}_${p.id || oIdx}`}
                    style={{
                      backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                      borderWidth: 1,
                      borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                      borderRadius: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                    }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '600', color: isDarkMode ? '#E2E8F0' : '#334155' }}>
                      {day} · {formatTimeStr(p.startTime)} - {formatTimeStr(p.endTime)} · {subjectOf(p)}{teacherOf(p) ? ` · ${teacherOf(p)}` : ''}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        ) : (
          /* No template yet: horizontally scrollable 6-day columns matching Web ParentTimetable.jsx */
          <ScrollView horizontal showsHorizontalScrollIndicator={true} style={{ marginTop: 8 }} contentContainerStyle={{ gap: 12, paddingBottom: 8 }}>
            {days.map(day => (
              <View
                key={day}
                style={{
                  width: 175,
                  backgroundColor: isDarkMode ? '#131B2E' : '#F8FAFC',
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: isDarkMode ? '#1E293B' : '#E2E8F0',
                  padding: 12,
                }}>
                <View style={{ paddingBottom: 10, marginBottom: 10, borderBottomWidth: 1, borderBottomColor: isDarkMode ? '#334155' : '#E2E8F0', alignItems: 'center' }}>
                  <Text style={{ fontSize: 14, fontWeight: '900', color: day === todayName ? '#B07FA8' : (isDarkMode ? '#F8FAFC' : '#0F172A') }}>
                    {day}
                  </Text>
                </View>
                {schedule[day].length > 0 ? (
                  <View style={{ gap: 10 }}>
                    {schedule[day].map((p: any, idx: number) => (
                      <View key={p.id || idx}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                          <IconComp name="time-outline" size={11} color="#B07FA8" />
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#B07FA8' }}>
                            {formatTimeStr(p.startTime)} - {formatTimeStr(p.endTime)}
                          </Text>
                        </View>
                        {renderPeriodCard(p)}
                      </View>
                    ))}
                  </View>
                ) : (
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#94A3B8', textAlign: 'center', paddingVertical: 20 }}>
                    No Classes
                  </Text>
                )}
              </View>
            ))}
          </ScrollView>
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE 11 — RESOURCES (Real-time Sync with Teachers' Uploads)
  // =========================================================================
  const renderResourcesModule = () => {
    const filteredResources = studentResources.filter((item: any) => {
      const normalizedType = String(item.type || item.fileType || 'document').toLowerCase();
      if (studentResourceType !== 'All' && normalizedType !== studentResourceType.toLowerCase()) {
        return false;
      }
      const subjectLabel = item.subjectName || item.subject || 'General';
      if (studentResourceSubject !== 'All' && subjectLabel !== studentResourceSubject) {
        return false;
      }
      if (studentResourceSearch.trim()) {
        const q = studentResourceSearch.trim().toLowerCase();
        const hit = [
          item.title,
          item.subjectName,
          item.subject,
          item.description,
          item.uploaderName,
          item.teacherName,
          normalizedType,
        ].some(v => String(v || '').toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });

    const resourceTypes = [
      { key: 'All', label: 'All Files' },
      { key: 'Document', label: 'Documents' },
      { key: 'Video', label: 'Videos' },
      { key: 'Link', label: 'Links' },
      { key: 'Image', label: 'Images' },
    ];

    const resolveResourceUrl = (raw: any): string => {
      const s = String(raw || '').trim();
      if (!s) return '';
      if (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('data:')) return s;
      if (s.startsWith('/')) return `${BASE_URL}${s}`;
      return `${BASE_URL}/uploads/${s}`;
    };

    const handleOpenResource = async (res: any) => {
      const resolvedUrl = resolveResourceUrl(res.fileUrl || res.url);
      if (!resolvedUrl) {
        Alert.alert('Notice', 'No URL or attachment attached to this resource.');
        return;
      }
      if (resolvedUrl.startsWith('data:')) {
        try {
          const commaIdx = resolvedUrl.indexOf(',');
          const header = commaIdx > -1 ? resolvedUrl.slice(5, commaIdx) : '';
          const mimeType = (header.split(';')[0] || 'application/octet-stream').trim();
          const b64 = commaIdx > -1 ? resolvedUrl.slice(commaIdx + 1) : '';
          const ext = mimeType.includes('pdf') ? 'pdf' : (mimeType.split('/')[1] || 'bin');
          const safeTitle = String(res.title || 'resource').replace(/[^a-zA-Z0-9._-]/g, '_');
          if (Platform.OS === 'android' && ZunaFilePicker && typeof ZunaFilePicker.downloadFile === 'function' && b64) {
            const fname = `${safeTitle}.${ext}`;
            await ZunaFilePicker.downloadFile(fname, mimeType, b64);
            showToast(`Saved to Downloads: ${fname}`);
            return;
          }
        } catch (err: any) {
          Alert.alert('Download Error', err?.message || 'Could not save resource file.');
          return;
        }
      }
      Linking.openURL(resolvedUrl).catch(() => {
        Alert.alert('Unable to open', 'Please verify the resource URL.');
      });
    };

    const formatResourceClassLabel = (res: any): string => {
      const cls = String(res.className || res.class || '').trim();
      const sec = String(res.sectionName || res.section || '').trim();
      if (!cls && !sec) return '';
      if (!sec) return cls.toUpperCase();
      const secText = sec.toLowerCase().startsWith('section') ? sec : `Section ${sec}`;
      return `${cls} - ${secText}`.toUpperCase();
    };

    const formatResourceDate = (res: any): string => {
      if (res.createdAt) {
        const d = new Date(res.createdAt);
        if (!Number.isNaN(d.getTime())) {
          const dd = String(d.getDate()).padStart(2, '0');
          const mm = String(d.getMonth() + 1).padStart(2, '0');
          return `${dd}/${mm}/${d.getFullYear()}`;
        }
      }
      return res.date || 'Recently';
    };

    return (
      <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false} refreshControl={pullRefresh}>
        <ModuleHeaderCard
          icon="folder-open-outline"
          title="Resources"
          subtitle="Study materials, notes and links shared by your child's teachers."
          badgeText={`${filteredResources.length} Files`}
        />

        {/* Search + Refresh Row */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <View style={{ flex: 1 }}>
            <SearchInputBox
              wrapperStyle={{
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                borderRadius: 14,
                borderWidth: 1,
                borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                paddingHorizontal: 12,
                paddingVertical: 6,
              }}
              placeholder="Search resources..."
              value={studentResourceSearch}
              onChangeText={setStudentResourceSearch}
              onClear={() => setStudentResourceSearch('')}
            />
          </View>
          <TouchableOpacity
            onPress={() => {
              const targetSid = String(reportStudentId || activeStudent?.id || activeStudent?.studentId || '').trim();
              if (targetSid) fetchStudentResourcesList(targetSid, true);
            }}
            disabled={!(reportStudentId || activeStudent?.id || activeStudent?.studentId) || studentResourcesRefreshing}
            activeOpacity={0.8}
            style={{
              height: 44,
              paddingHorizontal: 12,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: isDarkMode ? '#334155' : '#E2E8F0',
              backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              opacity: !(reportStudentId || activeStudent?.id || activeStudent?.studentId) || studentResourcesRefreshing ? 0.65 : 1,
            }}>
            {studentResourcesRefreshing ? (
              <ActivityIndicator size="small" color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
            ) : (
              <IconComp name="refresh-outline" size={16} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
            )}
            <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#D8B4D2' : '#B07FA8' }}>
              {studentResourcesRefreshing ? 'Refreshing...' : 'Refresh'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Type Filter Chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 14 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {resourceTypes.map(t => {
              const active = studentResourceType === t.key;
              return (
                <TouchableOpacity
                  key={t.key}
                  onPress={() => setStudentResourceType(t.key)}
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 7,
                    borderRadius: 20,
                    backgroundColor: active ? '#B07FA8' : (isDarkMode ? '#1E293B' : '#F1F5F9'),
                    borderWidth: 1,
                    borderColor: active ? '#B07FA8' : (isDarkMode ? '#334155' : '#E2E8F0'),
                  }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : (isDarkMode ? '#CBD5E1' : '#64748B') }}>
                    {t.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>

        {/* Resources List */}
        {!reportStudentId ? (
          <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 48, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#E2E8F0' }}>
            <IconComp name="person-outline" size={44} color={isDarkMode ? '#475569' : '#CBD5E1'} />
            <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B', marginTop: 12, textAlign: 'center', paddingHorizontal: 24 }}>
              Select a child to see the resources shared with their class.
            </Text>
          </View>
        ) : studentResourcesLoading && studentResources.length === 0 ? (
          <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 48, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#E2E8F0' }}>
            <ActivityIndicator size="large" color="#B07FA8" />
            <Text style={{ fontSize: 13, color: '#94A3B8', marginTop: 12 }}>Loading resources...</Text>
          </View>
        ) : studentResourcesError ? (
          <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 40, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: '#FCA5A5', paddingHorizontal: 20 }}>
            <IconComp name="alert-circle-outline" size={40} color="#EF4444" />
            <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#FCA5A5' : '#DC2626', marginTop: 10, textAlign: 'center' }}>{studentResourcesError}</Text>
            <TouchableOpacity
              onPress={() => fetchStudentResourcesList(String(reportStudentId))}
              style={{ marginTop: 14, backgroundColor: '#B07FA8', paddingHorizontal: 18, paddingVertical: 8, borderRadius: 10 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : filteredResources.length === 0 ? (
          <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 48, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#E2E8F0' }}>
            <IconComp name="folder-open-outline" size={48} color={isDarkMode ? '#475569' : '#CBD5E1'} />
            <Text style={{ fontSize: 15, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B', marginTop: 12 }}>No Resources Yet</Text>
            <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 4, textAlign: 'center', paddingHorizontal: 24 }}>
              Resources teachers share with your child's class will appear here.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 12 }}>
            {filteredResources.map((res: any) => {
              const rType = String(res.type || res.fileType || 'document').toLowerCase();
              const typeIcon =
                rType === 'video' ? 'videocam-outline' :
                  rType === 'image' ? 'image-outline' :
                    rType === 'link' ? 'link-outline' : 'document-text-outline';
              const typeColor =
                rType === 'video' ? '#EF4444' :
                  rType === 'image' ? '#10B981' :
                    rType === 'link' ? '#0EA5E9' : '#B07FA8';
              const classBadge = formatResourceClassLabel(res);
              const subjectBadge = String(res.subjectName || res.subject || 'General').toUpperCase();
              const uploader = res.uploaderName || res.teacherName || '';
              const hasAttachment = Boolean(res.fileUrl || res.url);

              return (
                <View
                  key={res.id}
                  style={{
                    backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                    borderRadius: 18,
                    padding: 16,
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#1E293B' : '#E2E8F0',
                    shadowColor: '#000',
                    shadowOffset: { width: 0, height: 1 },
                    shadowOpacity: 0.04,
                    shadowRadius: 3,
                    elevation: 1,
                  }}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                    <View
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 12,
                        backgroundColor: isDarkMode ? `${typeColor}25` : `${typeColor}15`,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}>
                      <IconComp name={typeIcon} size={22} color={typeColor} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 15, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', letterSpacing: -0.2 }}>
                        {res.title}
                      </Text>
                      {!!uploader && (
                        <Text style={{ fontSize: 12, fontWeight: '600', color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 2 }}>
                          By {uploader}
                        </Text>
                      )}
                      {!!res.description && (
                        <Text style={{ fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#475569', marginTop: 6 }} numberOfLines={3}>
                          {res.description}
                        </Text>
                      )}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8, alignItems: 'center' }}>
                        {!!classBadge && (
                          <View style={{ backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0' }}>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: isDarkMode ? '#CBD5E1' : '#475569', letterSpacing: 0.3 }}>{classBadge}</Text>
                          </View>
                        )}
                        <View style={{ backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#FAEDF7', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 }}>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: isDarkMode ? '#D8B4D2' : '#B07FA8', letterSpacing: 0.3 }}>{subjectBadge}</Text>
                        </View>
                      </View>
                    </View>
                  </View>

                  <View style={{ height: 1, backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', marginVertical: 12 }} />

                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 11, fontWeight: '600', color: '#94A3B8' }}>
                      {formatResourceDate(res)}
                    </Text>
                    {hasAttachment ? (
                      <TouchableOpacity
                        onPress={() => handleOpenResource(res)}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          backgroundColor: '#B07FA8',
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                          borderRadius: 10,
                        }}
                        activeOpacity={0.8}>
                        <IconComp name={rType === 'link' ? 'open-outline' : 'cloud-download-outline'} size={15} color="#FFFFFF" />
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>
                          {rType === 'link' ? 'Open Link' : 'Download'}
                        </Text>
                      </TouchableOpacity>
                    ) : (
                      <Text style={{ fontSize: 11, color: '#94A3B8' }}>No file</Text>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    );
  };

  // =========================================================================
  // RENDER: MODULE — SETTINGS & PREFERENCES (Exact match to TeacherPortal Settings)
  // Appearance, Light / Dark theme mode, Notification alerts, App info
  // =========================================================================
  const renderSettingsModule = () => (
    <ScrollView contentContainerStyle={styles.tabScrollContentWithFloatingNav} showsVerticalScrollIndicator={false}>
      <View style={styles.settingsContainer}>
        {/* Settings Top Header Card */}
        <View style={[styles.settingsHeaderCard, isDarkMode && styles.settingsCardDark]}>
          <View style={styles.settingsHeaderIconRow}>
            <View style={styles.settingsHeaderIconBadge}>
              <IconComp name="settings-outline" size={24} color="#B07FA8" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.settingsHeaderTitle, isDarkMode && styles.textWhite]}>
                Settings & Preferences
              </Text>
              <Text style={[styles.settingsHeaderSubtitle, isDarkMode && styles.textMutedDark]}>
                Customize appearance, dark/light theme modes, and notification alerts.
              </Text>
            </View>
          </View>

          {/* Segmented Tab Filter: Theme & Appearance vs Notifications */}
          <View style={[styles.settingsSegmentedBar, isDarkMode && styles.settingsSegmentedBarDark]}>
            <TouchableOpacity
              style={[
                styles.settingsSegmentBtn,
                settingsActiveTab === 'Appearance' && styles.settingsSegmentBtnActive,
                settingsActiveTab === 'Appearance' && isDarkMode && styles.settingsSegmentBtnActiveDark,
              ]}
              onPress={() => setSettingsActiveTab('Appearance')}
              activeOpacity={0.8}>
              <IconComp
                name={isDarkMode ? 'moon' : 'sunny'}
                size={16}
                color={settingsActiveTab === 'Appearance' ? '#B07FA8' : (isDarkMode ? '#94A3B8' : '#64748B')}
              />
              <Text
                style={[
                  styles.settingsSegmentBtnText,
                  settingsActiveTab === 'Appearance' && styles.settingsSegmentBtnTextActive,
                  settingsActiveTab === 'Appearance' && isDarkMode && { color: '#D8B4D2' },
                ]}>
                Theme & Appearance
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.settingsSegmentBtn,
                settingsActiveTab === 'Notifications' && styles.settingsSegmentBtnActive,
                settingsActiveTab === 'Notifications' && isDarkMode && styles.settingsSegmentBtnActiveDark,
              ]}
              onPress={() => setSettingsActiveTab('Notifications')}
              activeOpacity={0.8}>
              <IconComp
                name="notifications-outline"
                size={16}
                color={settingsActiveTab === 'Notifications' ? '#B07FA8' : (isDarkMode ? '#94A3B8' : '#64748B')}
              />
              <Text
                style={[
                  styles.settingsSegmentBtnText,
                  settingsActiveTab === 'Notifications' && styles.settingsSegmentBtnTextActive,
                  settingsActiveTab === 'Notifications' && isDarkMode && { color: '#D8B4D2' },
                ]}>
                Notifications
              </Text>
              {unreadNoticesCount > 0 && (
                <View style={styles.settingsBadgeCounter}>
                  <Text style={styles.settingsBadgeCounterText}>{unreadNoticesCount}</Text>
                </View>
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* SECTION 1: APPEARANCE & THEME MODE */}
        {settingsActiveTab === 'Appearance' && (
          <View style={{ gap: 14 }}>
            {/* Persistent Profile Photo & Avatar Card */}
            <View style={[styles.settingsCard, isDarkMode && styles.settingsCardDark]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <ProfileAvatar
                  uri={studentPortalAvatarUri}
                  initials={(parentDisplayName || activeStudent?.name || 'PR').trim().split(/\s+/).filter(Boolean).map((p: string) => p[0]).join('').slice(0, 2).toUpperCase() || 'PR'}
                  size={54}
                  borderRadius={27}
                  backgroundColor="#10B981"
                />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={[styles.settingsCardTitle, isDarkMode && styles.textWhite]}>
                    Profile Photo & Avatar
                  </Text>
                  <Text style={[styles.settingsCardSub, isDarkMode && styles.textMutedDark]}>
                    {studentPortalAvatarUri ? 'Saved permanently across logins' : 'Upload a profile picture from gallery'}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                    <TouchableOpacity
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 10,
                        backgroundColor: isDarkMode ? 'rgba(176,127,168,0.22)' : '#FAEDF7',
                        borderWidth: 1,
                        borderColor: '#B07FA8',
                      }}
                      activeOpacity={0.8}
                      onPress={() => handlePickStudentAvatar()}>
                      <IconComp name="camera-outline" size={14} color="#B07FA8" />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#B07FA8' }}>
                        {studentPortalAvatarUri ? 'Change Photo' : 'Upload Photo'}
                      </Text>
                    </TouchableOpacity>
                    {Boolean(studentPortalAvatarUri) && (
                      <TouchableOpacity
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 10,
                          backgroundColor: isDarkMode ? 'rgba(239,68,68,0.18)' : '#FEF2F2',
                        }}
                        activeOpacity={0.8}
                        onPress={() => handleRemoveStudentAvatar()}>
                        <IconComp name="trash-outline" size={14} color="#EF4444" />
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>Remove</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              </View>
            </View>

            {/* Theme Mode Card */}
            <View style={[styles.settingsCard, isDarkMode && styles.settingsCardDark]}>
              <View style={styles.settingsCardHeader}>
                <View style={[styles.settingsCardIconBadge, { backgroundColor: '#FAEDF7' }]}>
                  <IconComp name="color-palette-outline" size={18} color="#B07FA8" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.settingsCardTitle, isDarkMode && styles.textWhite]}>
                    Interface Theme
                  </Text>
                  <Text style={[styles.settingsCardSub, isDarkMode && styles.textMutedDark]}>
                    Choose between Light and Dark mode for comfortable viewing.
                  </Text>
                </View>
              </View>

              {/* Theme Option Cards Side-by-Side */}
              <View style={styles.themeCardsRow}>
                {/* 1. Light Mode Card */}
                <TouchableOpacity
                  style={[
                    styles.themeOptionCard,
                    !isDarkMode && styles.themeOptionCardActive,
                    isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                  ]}
                  onPress={() => toggleDarkMode(false)}
                  activeOpacity={0.85}>
                  <View style={[styles.themeOptionIconCircle, { backgroundColor: '#FEF3C7' }]}>
                    <IconComp name="sunny" size={24} color="#D97706" />
                  </View>
                  <Text style={[styles.themeOptionTitle, isDarkMode && styles.textWhite]}>Light Mode</Text>
                  <Text style={[styles.themeOptionSub, isDarkMode && styles.textMutedDark]}>
                    Bright & crisp white layout
                  </Text>
                  <View style={[styles.themeSelectRadio, !isDarkMode && styles.themeSelectRadioActive]}>
                    {!isDarkMode ? <View style={styles.themeSelectRadioDot} /> : null}
                  </View>
                </TouchableOpacity>

                {/* 2. Dark Mode Card */}
                <TouchableOpacity
                  style={[
                    styles.themeOptionCard,
                    isDarkMode && styles.themeOptionCardActiveDark,
                    isDarkMode && { backgroundColor: '#241624', borderColor: '#D8B4D2' },
                  ]}
                  onPress={() => toggleDarkMode(true)}
                  activeOpacity={0.85}>
                  <View style={[styles.themeOptionIconCircle, { backgroundColor: '#FAEDF7' }]}>
                    <IconComp name="moon" size={24} color="#B07FA8" />
                  </View>
                  <Text style={[styles.themeOptionTitle, isDarkMode && styles.textWhite]}>Dark Mode</Text>
                  <Text style={[styles.themeOptionSub, isDarkMode && styles.textMutedDark]}>
                    Sleek slate for low eye-strain
                  </Text>
                  <View style={[styles.themeSelectRadio, isDarkMode && styles.themeSelectRadioActiveDark]}>
                    {isDarkMode ? <View style={[styles.themeSelectRadioDot, { backgroundColor: '#B07FA8' }]} /> : null}
                  </View>
                </TouchableOpacity>
              </View>

              {/* Quick Toggle Switch Row */}
              <View style={[styles.themeSwitchRow, isDarkMode && { borderTopColor: '#334155' }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                  <IconComp
                    name={isDarkMode ? 'moon' : 'sunny-outline'}
                    size={20}
                    color={isDarkMode ? '#D8B4D2' : '#D97706'}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.themeSwitchLabel, isDarkMode && styles.textWhite]}>
                      Dark Theme Mode
                    </Text>
                    <Text style={[styles.themeSwitchSub, isDarkMode && styles.textMutedDark]}>
                      {isDarkMode ? 'Dark theme is currently activated' : 'Light theme is currently activated'}
                    </Text>
                  </View>
                </View>
                <Switch
                  value={isDarkMode}
                  onValueChange={toggleDarkMode}
                  trackColor={{ false: '#CBD5E1', true: '#D8B4D2' }}
                  thumbColor={isDarkMode ? '#B07FA8' : '#FFFFFF'}
                />
              </View>
            </View>

            {/* Live Preview Display Card */}
            <View style={[styles.settingsCard, isDarkMode && styles.settingsCardDark]}>
              <Text style={[styles.settingsSectionSubHeader, isDarkMode && styles.textWhite]}>
                Theme Live Preview
              </Text>
              <View style={[styles.themePreviewBox, isDarkMode ? styles.themePreviewBoxDark : styles.themePreviewBoxLight]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: isDarkMode ? '#D8B4D2' : '#B07FA8' }} />
                    <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                      {isDarkMode ? 'Dark Theme Preview' : 'Light Theme Preview'}
                    </Text>
                  </View>
                  <View style={[styles.previewBadge, isDarkMode && { backgroundColor: '#334155' }]}>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: isDarkMode ? '#D8B4D2' : '#B07FA8' }}>
                      {isDarkMode ? 'DARK' : 'LIGHT'}
                    </Text>
                  </View>
                </View>
                <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B', lineHeight: 18 }}>
                  Visual elements, top navigation, modal dialogs, and cards respond dynamically to your theme selection.
                </Text>
              </View>
            </View>

            {/* App Information Card */}
            <View style={[styles.settingsCard, isDarkMode && styles.settingsCardDark]}>
              <Text style={[styles.settingsSectionSubHeader, isDarkMode && styles.textWhite]}>
                Application Information
              </Text>
              <View style={styles.settingsInfoRow}>
                <Text style={[styles.settingsInfoLabel, isDarkMode && styles.textMutedDark]}>Application</Text>
                <Text style={[styles.settingsInfoValue, isDarkMode && styles.textWhite]}>Zuna School Suite</Text>
              </View>
              <View style={styles.settingsInfoRow}>
                <Text style={[styles.settingsInfoLabel, isDarkMode && styles.textMutedDark]}>Portal</Text>
                <Text style={[styles.settingsInfoValue, isDarkMode && styles.textWhite]}>
                  {isParentAccount ? 'Parent Portal' : 'Student Portal'}
                </Text>
              </View>
              <View style={styles.settingsInfoRow}>
                <Text style={[styles.settingsInfoLabel, isDarkMode && styles.textMutedDark]}>Version</Text>
                <Text style={[styles.settingsInfoValue, isDarkMode && styles.textWhite]}>1.0.0 (Release)</Text>
              </View>
              <View style={[styles.settingsInfoRow, { borderBottomWidth: 0 }]}>
                <Text style={[styles.settingsInfoLabel, isDarkMode && styles.textMutedDark]}>System Status</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#10B981' }} />
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#10B981' }}>Operational</Text>
                </View>
              </View>
            </View>
          </View>
        )}

        {/* SECTION 2: NOTIFICATIONS TAB */}
        {settingsActiveTab === 'Notifications' && (
          <View style={{ gap: 14 }}>
            <View style={[styles.settingsCard, isDarkMode && styles.settingsCardDark]}>
              <View style={styles.settingsCardHeader}>
                <View style={[styles.settingsCardIconBadge, { backgroundColor: '#FAEDF7' }]}>
                  <IconComp name="notifications" size={18} color="#B07FA8" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.settingsCardTitle, isDarkMode && styles.textWhite]}>
                    Notification Preferences
                  </Text>
                  <Text style={[styles.settingsCardSub, isDarkMode && styles.textMutedDark]}>
                    Manage how you receive alerts and broadcasts from the school.
                  </Text>
                </View>
              </View>

              <View style={[styles.themeSwitchRow, { borderTopWidth: 0, paddingTop: 0 }]}>
                <View style={{ flex: 1, marginRight: 10 }}>
                  <Text style={[styles.themeSwitchLabel, isDarkMode && styles.textWhite]}>Push Notifications</Text>
                  <Text style={[styles.themeSwitchSub, isDarkMode && styles.textMutedDark]}>Instant alerts for attendance & messages</Text>
                </View>
                <Switch
                  value={notifPreferences.push}
                  onValueChange={v => updateStudentNotifPref('push', v)}
                  trackColor={{ false: '#CBD5E1', true: '#B07FA8' }}
                  thumbColor={notifPreferences.push ? '#B07FA8' : '#FFFFFF'}
                />
              </View>

              <View style={[styles.themeSwitchRow, isDarkMode && { borderTopColor: '#334155' }]}>
                <View style={{ flex: 1, marginRight: 10 }}>
                  <Text style={[styles.themeSwitchLabel, isDarkMode && styles.textWhite]}>In-App Announcements</Text>
                  <Text style={[styles.themeSwitchSub, isDarkMode && styles.textMutedDark]}>Show banners for official school notices</Text>
                </View>
                <Switch
                  value={notifPreferences.inApp}
                  onValueChange={v => updateStudentNotifPref('inApp', v)}
                  trackColor={{ false: '#CBD5E1', true: '#B07FA8' }}
                  thumbColor={notifPreferences.inApp ? '#B07FA8' : '#FFFFFF'}
                />
              </View>

              <View style={[styles.themeSwitchRow, isDarkMode && { borderTopColor: '#334155' }]}>
                <View style={{ flex: 1, marginRight: 10 }}>
                  <Text style={[styles.themeSwitchLabel, isDarkMode && styles.textWhite]}>Email Summaries</Text>
                  <Text style={[styles.themeSwitchSub, isDarkMode && styles.textMutedDark]}>Receive weekly fee and report card digests</Text>
                </View>
                <Switch
                  value={notifPreferences.email}
                  onValueChange={v => updateStudentNotifPref('email', v)}
                  trackColor={{ false: '#CBD5E1', true: '#B07FA8' }}
                  thumbColor={notifPreferences.email ? '#B07FA8' : '#FFFFFF'}
                />
              </View>

              <TouchableOpacity
                style={{
                  marginTop: 14,
                  backgroundColor: '#B07FA8',
                  borderRadius: 12,
                  paddingVertical: 11,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                }}
                activeOpacity={0.85}
                onPress={async () => {
                  const ok = await sendTestGlobalNotification('Student', parentDisplayName);
                  showToast(ok ? 'Test notification sent to status bar!' : 'Please enable notification permission in phone settings');
                }}>
                <IconComp name="notifications-outline" size={16} color="#FFFFFF" />
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}>
                  Test Global Phone Notification
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>
    </ScrollView>
  );

  // =========================================================================
  // RENDER: ACTIVE VIEW ROUTER
  // =========================================================================
  const renderActiveContent = () => {
    // If a sub-module is active, render that with a Top Bar back button
    // Module Sub-Header: Back Arrow Only
    if (activeAllModule) {
      return (
        <View style={{ flex: 1 }}>
          {/* Sub-module Header Bar with Back Arrow Only */}
          <View style={[styles.subModuleNavHeader, isDarkMode && { backgroundColor: '#0B0F19', borderBottomColor: '#1E293B' }]}>
            <TouchableOpacity
              style={[
                styles.subModuleBackBtn,
                isDarkMode && { backgroundColor: 'rgba(176, 127, 168, 0.2)', borderColor: 'rgba(176, 127, 168, 0.45)' },
              ]}
              onPress={() => setActiveAllModule(null)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <IconComp name="arrow-back" size={18} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
            </TouchableOpacity>
          </View>

          {activeAllModule === 'My Children' && renderMyChildrenModule()}
          {activeAllModule === 'Performance' && renderPerformanceModule()}
          {activeAllModule === 'PTM Meetings' && renderPtmModule()}
          {activeAllModule === 'Library' && renderLibraryModule()}
          {activeAllModule === 'Noticeboard' && renderNoticeboardModule()}
          {activeAllModule === 'Calendar' && renderCalendarModule()}
          {activeAllModule === 'Canteen' && renderCanteenModule()}
          {activeAllModule === 'Report Card' && renderReportCardModule()}
          {activeAllModule === 'Fees & Payments' && renderFeesModule()}
          {activeAllModule === 'Leave Requests' && renderLeaveRequestsModule()}
          {activeAllModule === 'Timetable' && renderTimetableModule()}
          {activeAllModule === 'Resources' && renderResourcesModule()}
          {activeAllModule === 'Transport' && renderTransportModule()}
          {activeAllModule === 'Settings' && renderSettingsModule()}
        </View>
      );
    }

    switch (activeBottomTab) {
      case 'Dashboard':
        return <View key="tab-dashboard" style={{ flex: 1 }}>{renderDashboard()}</View>;
      case 'Attendance':
        return <View key="tab-attendance" style={{ flex: 1 }}>{renderAttendance()}</View>;
      case 'Homework':
        return <View key="tab-homework" style={{ flex: 1 }}>{renderHomework()}</View>;
      case 'Messages':
        return <View key="tab-messages" style={{ flex: 1 }}>{renderMessages()}</View>;
      case 'All':
        return <View key="tab-all" style={{ flex: 1 }}>{renderAllModules()}</View>;
      default:
        return <View key="tab-default" style={{ flex: 1 }}>{renderDashboard()}</View>;
    }
  };

  // =========================================================================
  // STEP 2: TWO-STEP VERIFICATION LOCK SCREEN (DOB ONLY)
  // =========================================================================
  const renderParentDobLockScreen = () => {
    return (
      <StudentThemeContext.Provider value={{ isDark: isDarkMode }}>
        <SafeAreaView style={[styles.container, { backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC' }]} edges={['top', 'bottom', 'left', 'right']}>
          <AppStatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} backgroundColor={isDarkMode ? '#0B0F19' : '#FFFFFF'} translucent={false} />
          {/* Top Header Bar */}
          <View style={[styles.topHeaderBar, isDarkMode && styles.topHeaderBarDark]}>
            <View style={styles.headerLogoBadge}>
              <SchoolLogo size={28} />
            </View>
            <View style={styles.schoolBrandDetails}>
              <Text style={[styles.headerBrandTitle, isDarkMode && { color: '#F8FAFC' }]} numberOfLines={1}>
                {resolvedSchoolName}
              </Text>
              <View style={styles.schoolSubRow}>
                <View style={[styles.officialBadgeInline, isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.2)', borderColor: 'rgba(176, 127, 168, 0.4)' } : { backgroundColor: '#FAEDF7', borderColor: '#E5C9E0' }]}>
                  <IconComp name="lock-closed" size={10} color={isDarkMode ? '#D8B4D2' : '#8C5E85'} />
                  <Text style={[styles.officialBadgeText, { color: isDarkMode ? '#D8B4D2' : '#8C5E85' }]}>Step 2: Verification</Text>
                </View>
              </View>
            </View>
            <TouchableOpacity
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: isDarkMode ? 1 : 0, borderColor: '#334155' }}
              onPress={onLogout}>
              <IconComp name="log-out-outline" size={16} color={isDarkMode ? '#CBD5E1' : '#64748B'} />
              <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B' }}>Sign Out</Text>
            </TouchableOpacity>
          </View>

          {/* Lock Screen Content */}
          <ScrollView contentContainerStyle={{ flexGrow: 1, padding: 20, justifyContent: 'center' }} showsVerticalScrollIndicator={false}>
            <View style={{ backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF', borderRadius: 24, padding: 24, borderWidth: 1, borderColor: isDarkMode ? '#1E293B' : '#E2E8F0', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.05, shadowRadius: 12, elevation: 3 }}>
              {/* Lock Badge */}
              <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#FAEDF7', borderWidth: 2, borderColor: isDarkMode ? 'rgba(176, 127, 168, 0.4)' : '#D8B4D2', justifyContent: 'center', alignItems: 'center', alignSelf: 'center', marginBottom: 16 }}>
                <IconComp name="shield-checkmark" size={32} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
              </View>

              {/* Title & Description */}
              <Text style={{ fontSize: 22, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', textAlign: 'center', letterSpacing: -0.5 }}>
                Two-Step Verification
              </Text>
              <Text style={{ fontSize: 13, color: isDarkMode ? '#94A3B8' : '#64748B', textAlign: 'center', marginTop: 8, lineHeight: 19 }}>
                To securely connect your parent account and unlock your child's academic records, please verify your child's Date of Birth.
              </Text>

              {/* Error Message Banner */}
              {step2Error ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: isDarkMode ? 'rgba(239, 68, 68, 0.18)' : '#FEF2F2', borderWidth: 1, borderColor: isDarkMode ? 'rgba(248, 113, 113, 0.4)' : '#FECACA', borderRadius: 12, padding: 12, marginTop: 16 }}>
                  <IconComp name="alert-circle" size={18} color="#EF4444" />
                  <Text style={{ flex: 1, fontSize: 12, fontWeight: '600', color: isDarkMode ? '#FCA5A5' : '#B91C1C', lineHeight: 16 }}>
                    {step2Error}
                  </Text>
                </View>
              ) : null}

              <Text style={{ fontSize: 12, fontWeight: '800', color: isDarkMode ? '#CBD5E1' : '#334155', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 18, marginBottom: 8 }}>
                Child's Admission Number <Text style={{ color: '#EF4444' }}>*</Text>
              </Text>
              <RNTextInput
                style={{ borderWidth: 1.5, borderColor: linkChildAdmission ? '#B07FA8' : (isDarkMode ? '#334155' : '#CBD5E1'), borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#0F172A', marginBottom: 16, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }}
                placeholder="e.g. ADM-2024-001"
                placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                autoCapitalize="characters"
                autoCorrect={false}
                value={linkChildAdmission}
                onChangeText={v => {
                  setLinkChildAdmission(v);
                  setStep2Error('');
                }}
              />

              {/* Date of Birth Picker Field */}
              <Text style={{ fontSize: 12, fontWeight: '800', color: isDarkMode ? '#CBD5E1' : '#334155', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 12, marginBottom: 8 }}>
                Child's Date of Birth <Text style={{ color: '#EF4444' }}>*</Text>
              </Text>

              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC',
                  borderWidth: 1.5,
                  borderColor: step2Dob ? '#B07FA8' : (isDarkMode ? '#334155' : '#CBD5E1'),
                  borderRadius: 14,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                }}
                onPress={() => setShowStep2DatePicker(true)}
                activeOpacity={0.8}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <IconComp name="calendar-outline" size={20} color={step2Dob ? '#B07FA8' : '#94A3B8'} />
                  <Text style={{ fontSize: 15, fontWeight: '700', color: step2Dob ? (isDarkMode ? '#F8FAFC' : '#0F172A') : '#94A3B8' }}>
                    {step2Dob ? formatDisplayDob(step2Dob) : 'Select Date of Birth'}
                  </Text>
                </View>
                <View style={{ backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.25)' : '#FAEDF7', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: isDarkMode ? '#D8B4D2' : '#8C5E85' }}>Pick Date</Text>
                </View>
              </TouchableOpacity>

              {/* Verification Button */}
              <TouchableOpacity
                style={{
                  backgroundColor: '#B07FA8',
                  borderRadius: 14,
                  paddingVertical: 14,
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginTop: 24,
                  shadowColor: '#B07FA8',
                  shadowOffset: { width: 0, height: 4 },
                  shadowOpacity: 0.3,
                  shadowRadius: 8,
                  elevation: 4,
                  opacity: isVerifyingStep2 ? 0.7 : 1,
                }}
                onPress={handleVerifyStep2Dob}
                disabled={isVerifyingStep2}
                activeOpacity={0.85}>
                {isVerifyingStep2 ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <IconComp name="lock-open-outline" size={18} color="#FFFFFF" />
                    <Text style={{ fontSize: 15, fontWeight: '800', color: '#FFFFFF' }}>
                      Verify & Connect Child
                    </Text>
                  </View>
                )}
              </TouchableOpacity>

              {/* Security Guarantee Note */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 18 }}>
                <IconComp name="shield-outline" size={14} color="#94A3B8" />
                <Text style={{ fontSize: 11, color: '#94A3B8', fontWeight: '500' }}>
                  End-to-End Encrypted Verification • Instant Access
                </Text>
              </View>
            </View>
          </ScrollView>

          {/* Date Picker Modal */}
          <CalendarDatePickerModal
            visible={showStep2DatePicker}
            title="Select Child's Date of Birth"
            currentDateStr={step2Dob}
            onSelectDate={dStr => {
              setStep2Dob(dStr);
              setStep2Error('');
              setShowStep2DatePicker(false);
            }}
            onClose={() => setShowStep2DatePicker(false)}
          />
        </SafeAreaView>
      </StudentThemeContext.Provider>
    );
  };

  // Loading Screen Gate
  if (loadingInitial) {
    return (
      <StudentThemeContext.Provider value={{ isDark: isDarkMode }}>
        <View style={[styles.container, { justifyContent: 'center', alignItems: 'center', backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC' }]}>
          <ActivityIndicator size="large" color="#B07FA8" />
          <Text style={{ marginTop: 14, fontSize: 13, color: isDarkMode ? '#94A3B8' : '#64748B', fontWeight: '600' }}>
            Loading your student profile...
          </Text>
        </View>
      </StudentThemeContext.Provider>
    );
  }

  // Two-Step Verification Gate: Unverified Parent Accounts See Step 2 Lock Screen
  if (isParentAccount && !isDobVerified) {
    return renderParentDobLockScreen();
  }

  // =========================================================================
  // MAIN RETURN (VERIFIED ACCOUNT)
  // =========================================================================
  return (
    <StudentThemeContext.Provider value={{ isDark: isDarkMode }}>
      <SafeAreaView style={[styles.container, { backgroundColor: isDarkMode ? '#0B0F19' : '#FFFFFF' }]} edges={['top', 'bottom', 'left', 'right']}>
        <AppStatusBar barStyle={isDarkMode ? "light-content" : "dark-content"} backgroundColor={isDarkMode ? "#0B0F19" : "#FFFFFF"} translucent={false} />
        <View style={{ flex: 1 }} onLayout={onRootKeyboardLayout}>
          <View style={[{ flex: 1 }, androidKbOverlap > 0 && { paddingBottom: androidKbOverlap }]}>
            {/* Top Header Bar */}
            {renderTopHeader()}

            {/* Toast Notification Banner */}
            {toastMessage && (
              <View style={styles.toastBannerBox}>
                <IconComp name="sparkles-outline" size={16} color="#FFFFFF" />
                <Text style={styles.toastBannerText}>{toastMessage}</Text>
              </View>
            )}

            {/* Main Screen Content */}
            <View style={{ flex: 1, backgroundColor: isDarkMode ? '#0B0F19' : '#F8FAFC' }}>{renderActiveContent()}</View>
          </View>
        </View>

        {/* =========================================================================
          PERSISTENT FLOATING BOTTOM NAVIGATION (EXACTLY 5 TABS)
          1. Dashboard, 2. Attendance, 3. Homework, 4. Messages, 5. All
          Active state styled with #B07FA8
         ========================================================================= */}
        {!activeAllModule && !isKeyboardVisible && (
          <View style={styles.floatingNavWrapper}>
            <View style={[styles.floatingNavPillContainer, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#1E293B', shadowColor: '#000' }]}>
              {(['Dashboard', 'Attendance', 'Homework', 'Messages', 'All'] as BottomTab[]).map(tab => {
                const isActive = activeBottomTab === tab && (!activeAllModule || tab === 'All');
                const iconMap: Record<BottomTab, string> = {
                  'Dashboard': 'person-circle-outline',
                  'Attendance': 'calendar-outline',
                  'Homework': 'book-outline',
                  'Messages': 'chatbubbles-outline',
                  'All': 'apps-outline',
                };
                const labelMap: Record<BottomTab, string> = {
                  'Dashboard': 'Overview',
                  'Attendance': 'Attendance',
                  'Homework': 'Homework',
                  'Messages': 'Messages',
                  'All': 'All',
                };

                return (
                  <TouchableOpacity
                    key={tab}
                    style={[
                      styles.floatingTabItemBtn,
                      isActive && (isDarkMode ? { backgroundColor: 'rgba(176, 127, 168, 0.25)' } : styles.floatingTabItemBtnActive),
                    ]}
                    onPress={() => {
                      setActiveBottomTab(tab);
                      if (tab !== 'All') {
                        setActiveAllModule(null);
                      }
                    }}
                    activeOpacity={0.8}>
                    <View style={{ position: 'relative' }}>
                      <IconComp
                        name={iconMap[tab]}
                        size={18}
                        color={isActive ? (isDarkMode ? '#D8B4D2' : '#B07FA8') : (isDarkMode ? '#94A3B8' : '#64748B')}
                      />
                      {(() => {
                        const tabCount =
                          tab === 'All'
                            ? allTabBadgeCount
                            : tab === 'Dashboard'
                              ? 0
                              : (parentModuleBadges[tab] || 0);
                        if (tabCount <= 0) return null;
                        return (
                          <View
                            style={{
                              position: 'absolute',
                              top: -5,
                              right: -10,
                              minWidth: 16,
                              height: 16,
                              paddingHorizontal: 4,
                              borderRadius: 8,
                              backgroundColor: '#EF4444',
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderWidth: 1.5,
                              borderColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                            }}>
                            <Text style={{ color: '#FFFFFF', fontSize: 9, fontWeight: '800' }}>
                              {tabCount > 99 ? '99+' : tabCount}
                            </Text>
                          </View>
                        );
                      })()}
                    </View>
                    <Text
                      style={[
                        styles.floatingTabLabelText,
                        isDarkMode && { color: '#94A3B8' },
                        isActive && (isDarkMode ? { color: '#D8B4D2', fontWeight: '800' } : styles.floatingTabLabelTextActive),
                      ]}>
                      {labelMap[tab]}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {/* =========================================================================
          MODALS WITH CALENDAR DATE PICKERS
         ========================================================================= */}

        {/* Date Picker Modal for Attendance */}
        <CalendarDatePickerModal
          visible={showAttDatePicker}
          title="Select Attendance Date"
          currentDateStr={attendanceDateFilter}
          onSelectDate={dStr => setAttendanceDateFilter(dStr)}
          onClose={() => setShowAttDatePicker(false)}
        />

        {/* Date Picker Modal for Canteen */}
        <CalendarDatePickerModal
          visible={datePickerTarget === 'canteen'}
          title="Select Meal Date"
          currentDateStr={canteenDate}
          onSelectDate={dStr => setCanteenDate(dStr)}
          onClose={() => setDatePickerTarget(null)}
        />

        {/* Date Picker Modal for PTM */}
        <CalendarDatePickerModal
          visible={datePickerTarget === 'ptm'}
          title="Select PTM Date"
          currentDateStr={ptmForm.date}
          onSelectDate={dStr => {
            setPtmForm(prev => ({ ...prev, date: dStr }));
            setDatePickerTarget(null);
          }}
          onClose={() => setDatePickerTarget(null)}
        />

        {/* =========================================================================
          MODAL: REQUEST LEAVE ON BEHALF OF STUDENT (Screenshots 2 & 3)
         ========================================================================= */}
        <Modal
          visible={showApplyLeaveModal}
          transparent
          animationType="slide"
          onRequestClose={() => {
            setShowApplyLeaveModal(false);
            setEditingLeave(null);
          }}>
          <KeyboardSafeView excludeSafeBottom={false} style={styles.modalOverlayDark}>
            <View style={[styles.modalCardContainer, { maxHeight: '90%', padding: 20 }]}>
              {/* Modal Title Bar */}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <Text style={{ fontSize: 17, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                  {editingLeave ? 'Edit Student Leave Request' : 'Request Leave on Behalf of Student'}
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    setShowApplyLeaveModal(false);
                    setEditingLeave(null);
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <IconComp name="close-outline" size={22} color="#94A3B8" />
                </TouchableOpacity>
              </View>

              <KeyboardAwareFormScrollView showsVerticalScrollIndicator={false}>
                {/* Field 1: Leave Type Dropdown Trigger (Screenshot 2) */}
                <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 6 }}>
                  Leave Type
                </Text>
                <TouchableOpacity
                  style={{
                    height: 44,
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    borderRadius: 8,
                    paddingHorizontal: 12,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                    marginBottom: 12,
                  }}
                  onPress={() => setShowLeaveTypeDropdown(true)}
                  activeOpacity={0.8}>
                  <Text style={{ fontSize: 13, color: isDarkMode ? '#F8FAFC' : '#0F172A', fontWeight: '500' }}>
                    {leaveForm.leaveType}
                  </Text>
                  <IconComp name="chevron-down" size={16} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                </TouchableOpacity>

                {/* Field 2 (Conditional): Specify Leave Type (Screenshot 3 - ONLY when Others is selected) */}
                {leaveForm.leaveType === 'Others' && (
                  <View style={{ marginBottom: 12 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 6 }}>
                      Specify Leave Type
                    </Text>
                    <FocusTextInput
                      style={{
                        height: 44,
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                        borderRadius: 8,
                        paddingHorizontal: 12,
                        fontSize: 13,
                        color: isDarkMode ? '#F8FAFC' : '#0F172A',
                        backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                      }}
                      placeholder="e.g. Travel / Family Function"
                      placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                      value={leaveForm.customType}
                      onChangeText={txt => setLeaveForm(prev => ({ ...prev, customType: txt }))}
                    />
                  </View>
                )}

                {/* Fields 3 & 4: Start Date & End Date (2-Columns matching Screenshots 2 & 3) */}
                <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 6 }}>
                      Start Date
                    </Text>
                    <TouchableOpacity
                      style={{
                        height: 44,
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                        borderRadius: 8,
                        paddingHorizontal: 12,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                      }}
                      onPress={() => setDatePickerTarget('leaveStart')}
                      activeOpacity={0.8}>
                      <Text style={{ fontSize: 13, color: leaveForm.startDate ? (isDarkMode ? '#F8FAFC' : '#0F172A') : '#94A3B8' }}>
                        {leaveForm.startDate || 'dd-mm-yyyy'}
                      </Text>
                      <IconComp name="calendar-outline" size={16} color="#94A3B8" />
                    </TouchableOpacity>
                  </View>

                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 6 }}>
                      End Date
                    </Text>
                    <TouchableOpacity
                      style={{
                        height: 44,
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                        borderRadius: 8,
                        paddingHorizontal: 12,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                      }}
                      onPress={() => setDatePickerTarget('leaveEnd')}
                      activeOpacity={0.8}>
                      <Text style={{ fontSize: 13, color: leaveForm.endDate ? (isDarkMode ? '#F8FAFC' : '#0F172A') : '#94A3B8' }}>
                        {leaveForm.endDate || 'dd-mm-yyyy'}
                      </Text>
                      <IconComp name="calendar-outline" size={16} color="#94A3B8" />
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Field 5: Reason for Leave (Screenshots 2 & 3) */}
                <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 6 }}>
                  Reason for Leave
                </Text>
                <FocusTextInput
                  style={{
                    height: 70,
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    borderRadius: 8,
                    paddingHorizontal: 12,
                    paddingTop: 10,
                    fontSize: 13,
                    color: isDarkMode ? '#F8FAFC' : '#0F172A',
                    backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                    textAlignVertical: 'top',
                    marginBottom: 12,
                  }}
                  placeholder="Explain why the student requires leave..."
                  placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                  multiline
                  value={leaveForm.reason}
                  onChangeText={txt => setLeaveForm(prev => ({ ...prev, reason: txt }))}
                />

                {/* Field 6: Supporting Document (Optional) (Screenshots 2 & 3) */}
                <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 6 }}>
                  Supporting Document (Optional)
                </Text>
                {editingLeave?.supportingDoc && !leaveSelectedFile && (
                  <Text style={{ fontSize: 11, color: '#94A3B8', marginBottom: 6 }}>
                    Current attachment: {typeof editingLeave.supportingDoc === 'string' ? 'Uploaded document' : editingLeave.supportingDoc.name || 'Uploaded document'} (upload a new file to replace)
                  </Text>
                )}
                <TouchableOpacity
                  style={{
                    borderWidth: 1.5,
                    borderStyle: 'dashed',
                    borderColor: leaveSelectedFile ? '#059669' : (isDarkMode ? '#475569' : '#CBD5E1'),
                    borderRadius: 12,
                    backgroundColor: leaveSelectedFile ? (isDarkMode ? 'rgba(16, 185, 129, 0.14)' : '#F0FDF4') : (isDarkMode ? '#1E293B' : '#FFFFFF'),
                    paddingVertical: 18,
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginBottom: 16,
                  }}
                  onPress={handlePickLeaveDoc}
                  activeOpacity={0.8}>
                  <IconComp
                    name="folder-open-outline"
                    size={28}
                    color={leaveSelectedFile ? '#059669' : '#b07fa8'}
                  />
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: '700',
                      color: leaveSelectedFile ? '#059669' : '#b07fa8',
                      marginTop: 6,
                    }}>
                    {leaveSelectedFile ? leaveSelectedFile.name : 'Select a file'}
                  </Text>
                  <Text style={{ fontSize: 11, color: '#94A3B8', marginTop: 2 }}>
                    {leaveSelectedFile ? leaveSelectedFile.size : 'PDF, PNG, JPG up to 3MB'}
                  </Text>
                </TouchableOpacity>

                {/* Footer Buttons */}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10, marginTop: 4 }}>
                  <TouchableOpacity
                    style={{
                      paddingHorizontal: 16,
                      paddingVertical: 10,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                      backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                    }}
                    onPress={() => {
                      setShowApplyLeaveModal(false);
                      setEditingLeave(null);
                    }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#64748B' }}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={{
                      backgroundColor: '#b07fa8',
                      paddingHorizontal: 20,
                      paddingVertical: 10,
                      borderRadius: 8,
                      opacity: isSubmittingLeave ? 0.7 : 1,
                    }}
                    onPress={handleApplyLeaveSubmit}
                    disabled={isSubmittingLeave}>
                    {isSubmittingLeave ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                        {editingLeave ? 'Save Changes' : 'Submit Request'}
                      </Text>
                    )}
                  </TouchableOpacity>
                </View>
              </KeyboardAwareFormScrollView>
            </View>
          </KeyboardSafeView>
        </Modal>

        {/* Date Picker Modal for Leave Start */}
        <CalendarDatePickerModal
          visible={datePickerTarget === 'leaveStart'}
          title="Select Leave Start Date"
          minDate={leaveMinDate}
          currentDateStr={leaveForm.startDate}
          onSelectDate={dStr => {
            setLeaveForm(prev => ({ ...prev, startDate: dStr }));
            setDatePickerTarget(null);
          }}
          onClose={() => setDatePickerTarget(null)}
        />

        {/* Date Picker Modal for Leave End */}
        <CalendarDatePickerModal
          visible={datePickerTarget === 'leaveEnd'}
          title="Select Leave End Date"
          minDate={leaveForm.startDate > leaveMinDate ? leaveForm.startDate : leaveMinDate}
          currentDateStr={leaveForm.endDate}
          onSelectDate={dStr => {
            setLeaveForm(prev => ({ ...prev, endDate: dStr }));
            setDatePickerTarget(null);
          }}
          onClose={() => setDatePickerTarget(null)}
        />

        {/* Leave Type Dropdown Selection Modal */}
        <Modal visible={showLeaveTypeDropdown} transparent animationType="fade" onRequestClose={() => setShowLeaveTypeDropdown(false)}>
          <TouchableOpacity
            style={styles.modalOverlayDark}
            activeOpacity={1}
            onPress={() => setShowLeaveTypeDropdown(false)}>
            <View style={[styles.modalCardContainer, { maxWidth: 300, padding: 18, borderRadius: 16 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <Text style={{ fontSize: 15, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>Select Leave Type</Text>
                <TouchableOpacity onPress={() => setShowLeaveTypeDropdown(false)}>
                  <IconComp name="close-outline" size={20} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                </TouchableOpacity>
              </View>

              {['Sick Leave', 'Casual Leave', 'Medical Leave', 'Others'].map(opt => {
                const isSelected = leaveForm.leaveType === opt;
                return (
                  <TouchableOpacity
                    key={opt}
                    style={[
                      styles.attDropdownOptionRow,
                      isSelected && styles.attDropdownOptionRowSelected,
                    ]}
                    onPress={() => {
                      setLeaveForm(prev => ({ ...prev, leaveType: opt }));
                      setShowLeaveTypeDropdown(false);
                    }}
                    activeOpacity={0.75}>
                    <Text style={[styles.attDropdownOptionText, isSelected && styles.attDropdownOptionTextSelected]}>
                      {opt}
                    </Text>
                    {isSelected && <IconComp name="checkmark-outline" size={18} color="#b07fa8" />}
                  </TouchableOpacity>
                );
              })}
            </View>
          </TouchableOpacity>
        </Modal>

        {/* Book PTM Modal */}
        <Modal visible={showBookPtmModal} transparent animationType="slide" onRequestClose={() => setShowBookPtmModal(false)}>
          <KeyboardSafeView excludeSafeBottom={false} style={styles.modalOverlayDark}>
            <View style={[styles.modalCardContainer, { maxWidth: 380, maxHeight: '90%', padding: 20 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <Text style={{ fontSize: 18, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>Schedule PTM Conference</Text>
                <TouchableOpacity onPress={() => setShowBookPtmModal(false)}>
                  <IconComp name="close-outline" size={22} color="#94A3B8" />
                </TouchableOpacity>
              </View>

              <KeyboardAwareFormScrollView showsVerticalScrollIndicator={false}>
                <Text style={styles.inputLabelText}>Meeting Date</Text>
                <TouchableOpacity
                  style={styles.calendarPickerTriggerBox}
                  onPress={() => setDatePickerTarget('ptm')}>
                  <IconComp name="calendar" size={16} color="#B07FA8" />
                  <Text style={{ fontSize: 13, color: ptmForm.date ? (isDarkMode ? '#F8FAFC' : '#0F172A') : '#94A3B8', fontWeight: '600' }}>
                    {ptmForm.date || 'Select meeting date'}
                  </Text>
                </TouchableOpacity>

                <Text style={[styles.inputLabelText, { marginTop: 10 }]}>Meeting Time</Text>
                <View style={{ flexDirection: 'row', gap: 6, marginBottom: 10 }}>
                  {['09:00 AM', '10:00 AM', '11:30 AM', '02:00 PM'].map(t => (
                    <TouchableOpacity
                      key={t}
                      style={[styles.filterChipBtn, ptmForm.time === t && styles.filterChipBtnActive]}
                      onPress={() => setPtmForm(prev => ({ ...prev, time: t }))}>
                      <Text style={[styles.filterChipText, ptmForm.time === t && styles.filterChipTextActive]}>{t}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={styles.inputLabelText}>Topic / Discussion Notes</Text>
                <FocusTextInput
                  style={[styles.formTextInput, { minHeight: 70, textAlignVertical: 'top' }]}
                  placeholder="What would you like to discuss with the teacher?"
                  placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                  multiline
                  value={ptmForm.notes}
                  onChangeText={txt => setPtmForm(prev => ({ ...prev, notes: txt }))}
                />

                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16, paddingBottom: 10 }}>
                  <TouchableOpacity
                    style={{ paddingHorizontal: 16, paddingVertical: 10 }}
                    onPress={() => setShowBookPtmModal(false)}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.primaryActionBtn}
                    onPress={handleBookPtmSubmit}
                    disabled={isSubmittingPtm}>
                    {isSubmittingPtm ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.primaryActionBtnText}>Confirm Meeting</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </KeyboardAwareFormScrollView>
            </View>
          </KeyboardSafeView>
        </Modal>

        {/* PTM Request Reschedule Modal (Matching Web Parent/PTM.jsx) */}
        <Modal
          visible={rescheduleModal.isOpen}
          transparent
          animationType="fade"
          onRequestClose={() => {
            if (!isSubmittingReschedule) {
              setRescheduleModal({ isOpen: false, meetingId: null });
              setRescheduleReason('');
            }
          }}>
          <KeyboardSafeView excludeSafeBottom={false} style={styles.modalOverlayDark}>
            <View style={[styles.modalCardContainer, { maxWidth: 380, padding: 20 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <IconComp name="calendar-outline" size={20} color="#B07FA8" />
                  <Text style={{ fontSize: 17, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                    Request Reschedule
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    if (!isSubmittingReschedule) {
                      setRescheduleModal({ isOpen: false, meetingId: null });
                      setRescheduleReason('');
                    }
                  }}
                  disabled={isSubmittingReschedule}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <IconComp name="close-outline" size={22} color="#94A3B8" />
                </TouchableOpacity>
              </View>

              <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#334155', marginBottom: 8 }}>
                Reason for reschedule <Text style={{ color: '#EF4444' }}>*</Text>
              </Text>
              <RNTextInput
                style={[
                  styles.modalFieldTextInput,
                  isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' },
                  { minHeight: 96, textAlignVertical: 'top' },
                ]}
                multiline
                numberOfLines={4}
                value={rescheduleReason}
                onChangeText={setRescheduleReason}
                placeholder="Share why you need to reschedule and any preferred date or time..."
                placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                editable={!isSubmittingReschedule}
              />

              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
                <TouchableOpacity
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                  }}
                  disabled={isSubmittingReschedule}
                  onPress={() => {
                    setRescheduleModal({ isOpen: false, meetingId: null });
                    setRescheduleReason('');
                  }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#CBD5E1' : '#475569' }}>
                    Go Back
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.primaryActionBtn,
                    (isSubmittingReschedule || rescheduleReason.trim().length < 3) && { opacity: 0.55 },
                  ]}
                  disabled={isSubmittingReschedule || rescheduleReason.trim().length < 3}
                  onPress={() => {
                    const { meetingId } = rescheduleModal;
                    const reason = rescheduleReason.trim();
                    if (!meetingId || reason.length < 3) return;
                    setIsSubmittingReschedule(true);
                    apiFetch(`/api/v1/ptm/${encodeURIComponent(meetingId)}/status`, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        status: 'Reschedule Requested',
                        notes: reason,
                      }),
                    })
                      .then(async () => {
                        showToast('Reschedule request sent to the teacher');
                        setRescheduleModal({ isOpen: false, meetingId: null });
                        setRescheduleReason('');
                        if (activeStudent?.id) {
                          const res: any = await apiFetch(`/api/v1/ptm/student/${encodeURIComponent(activeStudent.id)}`);
                          const rows = res?.data || (Array.isArray(res) ? res : []);
                          rows.sort((a: any, b: any) => (String(b.date || '') > String(a.date || '') ? 1 : -1));
                          setPtmList(rows);
                        } else {
                          setPtmList(prev =>
                            prev.map((m: any) =>
                              m.id === meetingId ? { ...m, status: 'Reschedule Requested' } : m
                            )
                          );
                        }
                      })
                      .catch((err: any) => {
                        Alert.alert('Request Failed', err?.message || 'Failed to send reschedule request.');
                      })
                      .finally(() => {
                        setIsSubmittingReschedule(false);
                      });
                  }}>
                  {isSubmittingReschedule ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryActionBtnText}>Send Request</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardSafeView>
        </Modal>

        {/* Pay Invoice Fee Modal */}
        <Modal visible={!!selectedInvoiceToPay} transparent animationType="fade" onRequestClose={() => setSelectedInvoiceToPay(null)}>
          <View style={styles.modalOverlayDark}>
            <View style={[styles.modalCardContainer, { maxWidth: 360 }]}>
              <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#faedf7', justifyContent: 'center', alignItems: 'center', marginBottom: 12 }}>
                <IconComp name="card-outline" size={24} color="#B07FA8" />
              </View>
              <Text style={{ fontSize: 18, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>Confirm Fee Payment</Text>
              <Text style={{ fontSize: 13, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 4, lineHeight: 18 }}>
                You are paying ₹{selectedInvoiceToPay?.amount} for "{selectedInvoiceToPay?.name}" for{' '}
                {activeStudent?.firstName || 'Student'}.
              </Text>

              <View style={{ backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderRadius: 12, padding: 12, marginVertical: 14, borderWidth: isDarkMode ? 1 : 0, borderColor: '#334155' }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                  <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>Invoice ID:</Text>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>{selectedInvoiceToPay?.id?.slice(0, 10)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                  <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>Amount Due:</Text>
                  <Text style={{ fontSize: 14, fontWeight: '900', color: '#B07FA8' }}>₹{selectedInvoiceToPay?.amount}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>Due Date:</Text>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>{selectedInvoiceToPay?.dueDate || 'Immediate'}</Text>
                </View>
              </View>

              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
                <TouchableOpacity
                  style={{ paddingHorizontal: 16, paddingVertical: 10 }}
                  onPress={() => setSelectedInvoiceToPay(null)}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.primaryActionBtn, isPayingInvoice && { opacity: 0.7 }]}
                  onPress={handlePayInvoice}
                  disabled={isPayingInvoice}>
                  {isPayingInvoice ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryActionBtnText}>Confirm & Pay</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* =========================================================================
          LINK ANOTHER CHILD MODAL (Screenshots 4 & 5)
         ========================================================================= */}
        <Modal
          visible={isLinkAnotherModalOpen}
          transparent
          animationType="fade"
          onRequestClose={() => {
            setIsLinkAnotherModalOpen(false);
            setLinkChildError('');
          }}>
          <KeyboardSafeView
            excludeSafeBottom={false}
            style={styles.modalOverlayDark}>
            <View style={[styles.modalCardContainer, { maxWidth: 380, width: '92%', maxHeight: '88%' }]}>
              <KeyboardAwareFormScrollView showsVerticalScrollIndicator={false} extraPadding={40}>
                {/* Header */}
                <View style={styles.linkModalHeaderRow}>
                  <Text style={styles.linkModalTitle}>Link Another Child</Text>
                  <TouchableOpacity
                    onPress={() => {
                      setIsLinkAnotherModalOpen(false);
                      setLinkChildError('');
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <IconComp name="close-outline" size={22} color="#94A3B8" />
                  </TouchableOpacity>
                </View>

                {/* Error State Banner (Screenshot 5) */}
                {linkChildError ? (
                  <View style={styles.linkErrorBannerBox}>
                    <Text style={styles.linkErrorBannerText}>{linkChildError}</Text>
                  </View>
                ) : null}

                <Text style={styles.linkFieldLabel}>
                  Admission Number <Text style={{ color: '#EF4444' }}>*</Text>
                </Text>
                <RNTextInput
                  style={{ borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0', backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: isDarkMode ? '#F8FAFC' : '#0F172A', marginBottom: 12 }}
                  placeholder="e.g. ADM-2024-001"
                  placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                  autoCapitalize="characters"
                  value={linkChildAdmission}
                  onChangeText={setLinkChildAdmission}
                />
                <Text style={styles.linkFieldLabel}>Relationship</Text>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                  {['Father', 'Mother', 'Guardian'].map(r => (
                    <TouchableOpacity
                      key={r}
                      onPress={() => setLinkChildRelationship(r)}
                      style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20, borderWidth: 1, borderColor: linkChildRelationship === r ? '#B07FA8' : (isDarkMode ? '#334155' : '#E2E8F0'), backgroundColor: linkChildRelationship === r ? '#B07FA8' : (isDarkMode ? '#1E293B' : '#FFFFFF') }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: linkChildRelationship === r ? '#FFFFFF' : (isDarkMode ? '#CBD5E1' : '#475569') }}>{r}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {/* Field: Date of Birth */}
                <Text style={styles.linkFieldLabel}>
                  Child's Date of Birth <Text style={{ color: '#EF4444' }}>*</Text>
                </Text>
                <TouchableOpacity
                  style={styles.linkDobInputRow}
                  onPress={() => setShowLinkDatePicker(true)}
                  activeOpacity={0.85}>
                  <Text style={{ flex: 1, fontSize: 14, color: linkChildDob ? (isDarkMode ? '#F8FAFC' : '#0F172A') : '#94A3B8', fontWeight: linkChildDob ? '600' : '400', paddingVertical: 10, paddingHorizontal: 12 }}>
                    {linkChildDob ? formatDisplayDob(linkChildDob) : 'Select child Date of Birth'}
                  </Text>
                  <View style={styles.linkDobCalendarIconBtn}>
                    <IconComp name="calendar-outline" size={18} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                  </View>
                </TouchableOpacity>

                {/* Action Buttons: Cancel and Link Child (Screenshot 4) */}
                <View style={styles.linkModalButtonsRow}>
                  <TouchableOpacity
                    style={styles.linkCancelBtn}
                    onPress={() => {
                      setIsLinkAnotherModalOpen(false);
                      setLinkChildError('');
                    }}>
                    <Text style={styles.linkCancelBtnText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.linkSubmitBtn, isLinkingChild && { opacity: 0.7 }]}
                    onPress={handleLinkChildSubmit}
                    disabled={isLinkingChild}
                    activeOpacity={0.85}>
                    {isLinkingChild ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.linkSubmitBtnText}>Link Child</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </KeyboardAwareFormScrollView>
            </View>
          </KeyboardSafeView>
        </Modal>

        {/* Date Picker Modal for Link Another Child DOB */}
        <CalendarDatePickerModal
          visible={showLinkDatePicker}
          title="Select Date of Birth"
          currentDateStr={linkChildDob}
          onSelectDate={dStr => {
            const parts = dStr.split('-');
            if (parts.length === 3) {
              setLinkChildDob(`${parts[2]}-${parts[1]}-${parts[0]}`);
            } else {
              setLinkChildDob(dStr);
            }
            setLinkChildError('');
            setShowLinkDatePicker(false);
          }}
          onClose={() => setShowLinkDatePicker(false)}
        />

        {/* =========================================================================
          ADD OR LINK A CHILD MODAL (Screenshots 2 & 3)
         ========================================================================= */}
        <Modal
          visible={isAddOrLinkModalOpen}
          transparent
          animationType="fade"
          onRequestClose={() => {
            setIsAddOrLinkModalOpen(false);
            setLinkChildError('');
            setEditingSiblingId(null);
          }}>
          <KeyboardSafeView
            excludeSafeBottom={false}
            style={styles.modalOverlayDark}>
            <View
              style={[
                styles.modalCardContainer,
                { maxWidth: 420, width: '94%', maxHeight: '92%' },
                isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', borderWidth: 1 },
              ]}>
              {/* Header */}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={[{ fontSize: 18, fontWeight: '800', color: '#0F172A' }, isDarkMode && styles.textWhite]}>
                    {editingSiblingId ? 'Edit Sibling Details' : 'Add or Link a Child'}
                  </Text>
                  <Text style={[{ fontSize: 12, color: '#64748B', marginTop: 2 }, isDarkMode && { color: '#94A3B8' }]}>
                    Link an enrolled school account or record family details.
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    setIsAddOrLinkModalOpen(false);
                    setLinkChildError('');
                    setEditingSiblingId(null);
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                </TouchableOpacity>
              </View>

              {/* Segmented Tab Switcher (only show when creating new) */}
              {!editingSiblingId && (
                <View
                  style={[
                    styles.addOrLinkTabsWrapper,
                    isDarkMode && { backgroundColor: '#1E293B' },
                  ]}>
                  <TouchableOpacity
                    style={[
                      styles.addOrLinkTabBtn,
                      addOrLinkTab === 'link_enrolled' && (isDarkMode ? { backgroundColor: '#0F172A' } : styles.addOrLinkTabBtnActive),
                    ]}
                    onPress={() => setAddOrLinkTab('link_enrolled')}
                    activeOpacity={0.8}>
                    <IconComp
                      name="school-outline"
                      size={15}
                      color={addOrLinkTab === 'link_enrolled' ? '#B07FA8' : (isDarkMode ? '#94A3B8' : '#64748B')}
                    />
                    <Text
                      style={[
                        styles.addOrLinkTabBtnText,
                        addOrLinkTab === 'link_enrolled'
                          ? { color: '#B07FA8', fontWeight: '800' }
                          : (isDarkMode ? { color: '#94A3B8' } : {}),
                      ]}>
                      Link Enrolled Student
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.addOrLinkTabBtn,
                      addOrLinkTab === 'manual_sibling' && (isDarkMode ? { backgroundColor: '#0F172A' } : styles.addOrLinkTabBtnActive),
                    ]}
                    onPress={() => setAddOrLinkTab('manual_sibling')}
                    activeOpacity={0.8}>
                    <IconComp
                      name="people-outline"
                      size={15}
                      color={addOrLinkTab === 'manual_sibling' ? '#B07FA8' : (isDarkMode ? '#94A3B8' : '#64748B')}
                    />
                    <Text
                      style={[
                        styles.addOrLinkTabBtnText,
                        addOrLinkTab === 'manual_sibling'
                          ? { color: '#B07FA8', fontWeight: '800' }
                          : (isDarkMode ? { color: '#94A3B8' } : {}),
                      ]}>
                      Other Sibling / Dependent
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              <KeyboardAwareFormScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingTop: 10 }}>
                {/* TAB 1: Link Enrolled Student */}
                {addOrLinkTab === 'link_enrolled' && !editingSiblingId ? (
                  <View>
                    {/* Pink Notice Banner */}
                    <View
                      style={[
                        styles.linkNoticeBannerBox,
                        isDarkMode && { backgroundColor: 'rgba(176, 127, 168, 0.15)', borderColor: 'rgba(176, 127, 168, 0.3)' },
                      ]}>
                      <Text style={[styles.linkNoticeBannerText, isDarkMode && { color: '#eec9db' }]}>
                        Enter your child's <Text style={{ fontWeight: '800' }}>Admission Number</Text> and{' '}
                        <Text style={{ fontWeight: '800' }}>Date of Birth</Text> as registered in school records to
                        securely link their profile.
                      </Text>
                    </View>

                    {/* Error banner if any */}
                    {linkChildError ? (
                      <View style={styles.linkErrorBannerBox}>
                        <Text style={styles.linkErrorBannerText}>{linkChildError}</Text>
                      </View>
                    ) : null}

                    <Text style={[styles.modalFieldLabel, { marginTop: 8 }, isDarkMode && { color: '#94A3B8' }]}>
                      ADMISSION NUMBER <Text style={{ color: '#EF4444' }}>*</Text>
                    </Text>
                    <RNTextInput
                      style={[
                        { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#0F172A' },
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', color: '#FFFFFF' },
                      ]}
                      placeholder="e.g. ADM-2024-001"
                      placeholderTextColor="#94A3B8"
                      autoCapitalize="characters"
                      value={linkChildAdmission}
                      onChangeText={setLinkChildAdmission}
                    />

                    <Text style={[styles.modalFieldLabel, { marginTop: 12 }, isDarkMode && { color: '#94A3B8' }]}>RELATIONSHIP</Text>
                    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                      {['Father', 'Mother', 'Guardian', 'Child', 'Parent'].map(r => (
                        <TouchableOpacity
                          key={r}
                          onPress={() => setLinkChildRelationship(r)}
                          style={{
                            paddingHorizontal: 14,
                            paddingVertical: 7,
                            borderRadius: 20,
                            borderWidth: 1,
                            borderColor: linkChildRelationship === r ? '#B07FA8' : (isDarkMode ? '#334155' : '#E2E8F0'),
                            backgroundColor: linkChildRelationship === r ? '#B07FA8' : (isDarkMode ? '#1E293B' : '#FFFFFF'),
                          }}>
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '700',
                              color: linkChildRelationship === r ? '#FFFFFF' : (isDarkMode ? '#94A3B8' : '#475569'),
                            }}>
                            {r}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>

                    {/* Date of Birth */}
                    <Text style={[styles.modalFieldLabel, { marginTop: 12 }, isDarkMode && { color: '#94A3B8' }]}>
                      CHILD'S DATE OF BIRTH <Text style={{ color: '#EF4444' }}>*</Text>
                    </Text>
                    <TouchableOpacity
                      style={[
                        styles.modalDobInputBox,
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                      ]}
                      onPress={() => setShowLinkDatePicker(true)}
                      activeOpacity={0.85}>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 14,
                          color: linkChildDob ? (isDarkMode ? '#FFFFFF' : '#0F172A') : '#94A3B8',
                          fontWeight: linkChildDob ? '600' : '400',
                          paddingVertical: 10,
                          paddingHorizontal: 12,
                        }}>
                        {linkChildDob ? formatDisplayDob(linkChildDob) : 'Select child Date of Birth'}
                      </Text>
                      <View style={{ padding: 4 }}>
                        <IconComp name="calendar-outline" size={18} color="#64748B" />
                      </View>
                    </TouchableOpacity>

                    {/* Buttons */}
                    <View style={styles.modalActionButtonsRow}>
                      <TouchableOpacity
                        style={[
                          styles.modalCancelBtn,
                          isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                        ]}
                        onPress={() => {
                          setIsAddOrLinkModalOpen(false);
                          setLinkChildError('');
                        }}>
                        <Text style={[styles.modalCancelBtnText, isDarkMode && { color: '#94A3B8' }]}>Cancel</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={[styles.modalVerifyLinkBtn, isLinkingChild && { opacity: 0.7 }]}
                        onPress={handleLinkChildSubmit}
                        disabled={isLinkingChild}
                        activeOpacity={0.85}>
                        {isLinkingChild ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <Text style={styles.modalVerifyLinkBtnText}>Verify & Link Student</Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : (
                  /* TAB 2: Other Sibling / Dependent */
                  <View>
                    {/* Full Name */}
                    <Text style={[styles.modalFieldLabel, isDarkMode && { color: '#94A3B8' }]}>
                      FULL NAME <Text style={{ color: '#EF4444' }}>*</Text>
                    </Text>
                    <FocusTextInput
                      style={[
                        styles.modalFieldTextInput,
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', color: '#FFFFFF' },
                      ]}
                      placeholder="e.g. Sarah Doe"
                      placeholderTextColor="#94A3B8"
                      value={siblingForm.name}
                      onChangeText={txt => setSiblingForm(prev => ({ ...prev, name: txt }))}
                    />

                    {/* DOB & Gender Dual Row */}
                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.modalFieldLabel, isDarkMode && { color: '#94A3B8' }]}>
                          DATE OF BIRTH <Text style={{ color: '#EF4444' }}>*</Text>
                        </Text>
                        <TouchableOpacity
                          style={[
                            styles.modalDobInputBox,
                            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                          ]}
                          onPress={() => setShowSiblingDatePicker(true)}
                          activeOpacity={0.85}>
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 13,
                              color: siblingForm.dob ? (isDarkMode ? '#FFFFFF' : '#0F172A') : '#94A3B8',
                              fontWeight: siblingForm.dob ? '600' : '400',
                              paddingVertical: 10,
                              paddingHorizontal: 10,
                            }}>
                            {siblingForm.dob ? formatDisplayDob(siblingForm.dob) : 'Select DOB'}
                          </Text>
                          <View style={{ padding: 4 }}>
                            <IconComp name="calendar-outline" size={18} color="#64748B" />
                          </View>
                        </TouchableOpacity>
                      </View>

                      {/* Gender Dropdown */}
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.modalFieldLabel, isDarkMode && { color: '#94A3B8' }]}>GENDER</Text>
                        <TouchableOpacity
                          style={[
                            styles.modalFieldTextInput,
                            {
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              height: 44,
                              paddingHorizontal: 12,
                            },
                            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                          ]}
                          onPress={() => {
                            setShowGenderDropdown(prev => !prev);
                            setShowRelationshipDropdown(false);
                            setShowBloodGroupDropdown(false);
                          }}>
                          <Text
                            style={{
                              fontSize: 13,
                              color: siblingForm.gender ? (isDarkMode ? '#FFFFFF' : '#0F172A') : '#94A3B8',
                              fontWeight: siblingForm.gender ? '600' : '400',
                            }}>
                            {siblingForm.gender || 'Select Gender'}
                          </Text>
                          <IconComp name={showGenderDropdown ? 'chevron-up' : 'chevron-down'} size={16} color="#64748B" />
                        </TouchableOpacity>

                        {showGenderDropdown && (
                          <View
                            style={{
                              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                              borderWidth: 1,
                              borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                              borderRadius: 10,
                              marginTop: 4,
                              elevation: 4,
                              shadowColor: '#000',
                              shadowOpacity: 0.1,
                              shadowRadius: 4,
                              overflow: 'hidden',
                            }}>
                            {['Male', 'Female', 'Other'].map(g => (
                              <TouchableOpacity
                                key={g}
                                style={{
                                  paddingVertical: 10,
                                  paddingHorizontal: 12,
                                  backgroundColor: siblingForm.gender === g
                                    ? (isDarkMode ? 'rgba(176, 127, 168, 0.25)' : '#faedf7')
                                    : (isDarkMode ? '#1E293B' : '#FFFFFF'),
                                  borderBottomWidth: 1,
                                  borderBottomColor: isDarkMode ? '#334155' : '#F1F5F9',
                                }}
                                onPress={() => {
                                  setSiblingForm(prev => ({ ...prev, gender: g }));
                                  setShowGenderDropdown(false);
                                }}>
                                <Text
                                  style={{
                                    fontSize: 13,
                                    fontWeight: siblingForm.gender === g ? '700' : '500',
                                    color: siblingForm.gender === g ? '#B07FA8' : (isDarkMode ? '#FFFFFF' : '#0F172A'),
                                  }}>
                                  {g}
                                </Text>
                              </TouchableOpacity>
                            ))}
                          </View>
                        )}
                      </View>
                    </View>

                    {/* Relationship & Blood Group Dual Row */}
                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                      {/* Relationship Dropdown */}
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.modalFieldLabel, isDarkMode && { color: '#94A3B8' }]}>RELATIONSHIP</Text>
                        <TouchableOpacity
                          style={[
                            styles.modalFieldTextInput,
                            {
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              height: 44,
                              paddingHorizontal: 12,
                            },
                            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                          ]}
                          onPress={() => {
                            setShowRelationshipDropdown(prev => !prev);
                            setShowGenderDropdown(false);
                            setShowBloodGroupDropdown(false);
                          }}>
                          <Text
                            style={{
                              fontSize: 13,
                              color: siblingForm.relationship ? (isDarkMode ? '#FFFFFF' : '#0F172A') : '#94A3B8',
                              fontWeight: siblingForm.relationship ? '600' : '400',
                            }}>
                            {siblingForm.relationship || 'Select Relationship'}
                          </Text>
                          <IconComp name={showRelationshipDropdown ? 'chevron-up' : 'chevron-down'} size={16} color="#64748B" />
                        </TouchableOpacity>

                        {showRelationshipDropdown && (
                          <View
                            style={{
                              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                              borderWidth: 1,
                              borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                              borderRadius: 10,
                              marginTop: 4,
                              elevation: 4,
                              shadowColor: '#000',
                              shadowOpacity: 0.1,
                              shadowRadius: 4,
                              overflow: 'hidden',
                            }}>
                            {['Sibling', 'Child', 'Dependent', 'Other'].map(r => (
                              <TouchableOpacity
                                key={r}
                                style={{
                                  paddingVertical: 10,
                                  paddingHorizontal: 12,
                                  backgroundColor: siblingForm.relationship === r
                                    ? (isDarkMode ? 'rgba(176, 127, 168, 0.25)' : '#faedf7')
                                    : (isDarkMode ? '#1E293B' : '#FFFFFF'),
                                  borderBottomWidth: 1,
                                  borderBottomColor: isDarkMode ? '#334155' : '#F1F5F9',
                                }}
                                onPress={() => {
                                  setSiblingForm(prev => ({ ...prev, relationship: r }));
                                  setShowRelationshipDropdown(false);
                                }}>
                                <Text
                                  style={{
                                    fontSize: 13,
                                    fontWeight: siblingForm.relationship === r ? '700' : '500',
                                    color: siblingForm.relationship === r ? '#B07FA8' : (isDarkMode ? '#FFFFFF' : '#0F172A'),
                                  }}>
                                  {r}
                                </Text>
                              </TouchableOpacity>
                            ))}
                          </View>
                        )}
                      </View>

                      {/* Blood Group Dropdown */}
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.modalFieldLabel, isDarkMode && { color: '#94A3B8' }]}>BLOOD GROUP</Text>
                        <TouchableOpacity
                          style={[
                            styles.modalFieldTextInput,
                            {
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              height: 44,
                              paddingHorizontal: 12,
                            },
                            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                          ]}
                          onPress={() => {
                            setShowBloodGroupDropdown(prev => !prev);
                            setShowGenderDropdown(false);
                            setShowRelationshipDropdown(false);
                          }}>
                          <Text
                            style={{
                              fontSize: 13,
                              color: siblingForm.bloodGroup ? (isDarkMode ? '#FFFFFF' : '#0F172A') : '#94A3B8',
                              fontWeight: siblingForm.bloodGroup ? '600' : '400',
                            }}>
                            {siblingForm.bloodGroup || 'Select Blood'}
                          </Text>
                          <IconComp name={showBloodGroupDropdown ? 'chevron-up' : 'chevron-down'} size={16} color="#64748B" />
                        </TouchableOpacity>

                        {showBloodGroupDropdown && (
                          <View
                            style={{
                              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                              borderWidth: 1,
                              borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                              borderRadius: 10,
                              marginTop: 4,
                              elevation: 4,
                              shadowColor: '#000',
                              shadowOpacity: 0.1,
                              shadowRadius: 4,
                              overflow: 'hidden',
                              maxHeight: 180,
                            }}>
                            <ScrollView nestedScrollEnabled showsVerticalScrollIndicator={true}>
                              {['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map(bg => (
                                <TouchableOpacity
                                  key={bg}
                                  style={{
                                    paddingVertical: 9,
                                    paddingHorizontal: 12,
                                    backgroundColor: siblingForm.bloodGroup === bg
                                      ? (isDarkMode ? 'rgba(176, 127, 168, 0.25)' : '#faedf7')
                                      : (isDarkMode ? '#1E293B' : '#FFFFFF'),
                                    borderBottomWidth: 1,
                                    borderBottomColor: isDarkMode ? '#334155' : '#F1F5F9',
                                  }}
                                  onPress={() => {
                                    setSiblingForm(prev => ({ ...prev, bloodGroup: bg }));
                                    setShowBloodGroupDropdown(false);
                                  }}>
                                  <Text
                                    style={{
                                      fontSize: 13,
                                      fontWeight: siblingForm.bloodGroup === bg ? '700' : '500',
                                      color: siblingForm.bloodGroup === bg ? '#B07FA8' : (isDarkMode ? '#FFFFFF' : '#0F172A'),
                                    }}>
                                    {bg}
                                  </Text>
                                </TouchableOpacity>
                              ))}
                            </ScrollView>
                          </View>
                        )}
                      </View>
                    </View>

                    {/* School Name Optional */}
                    <Text style={[styles.modalFieldLabel, { marginTop: 12 }, isDarkMode && { color: '#94A3B8' }]}>
                      SCHOOL NAME (OPTIONAL)
                    </Text>
                    <FocusTextInput
                      style={[
                        styles.modalFieldTextInput,
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', color: '#FFFFFF' },
                      ]}
                      placeholder="If studying at another school..."
                      placeholderTextColor="#94A3B8"
                      value={siblingForm.schoolName}
                      onChangeText={txt => setSiblingForm(prev => ({ ...prev, schoolName: txt }))}
                      onFocus={() => {
                        setTimeout(() => {
                          siblingScrollRef.current?.scrollToEnd({ animated: true });
                        }, 150);
                      }}
                    />

                    {/* Buttons */}
                    <View style={[styles.modalActionButtonsRow, { marginTop: 16 }]}>
                      <TouchableOpacity
                        style={[
                          styles.modalCancelBtn,
                          isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                        ]}
                        onPress={() => {
                          setIsAddOrLinkModalOpen(false);
                          setEditingSiblingId(null);
                        }}>
                        <Text style={[styles.modalCancelBtnText, isDarkMode && { color: '#94A3B8' }]}>Cancel</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={styles.modalAddSiblingBtn}
                        onPress={handleAddSiblingSubmit}
                        activeOpacity={0.85}>
                        <Text style={styles.modalAddSiblingBtnText}>
                          {editingSiblingId ? 'Save Changes' : 'Add Sibling'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </KeyboardAwareFormScrollView>
            </View>
          </KeyboardSafeView>
        </Modal>

        {/* =========================================================================
          UNLINK STUDENT CONFIRMATION MODAL (Matching Image 4)
         ========================================================================= */}
        <Modal
          visible={!!unlinkingStudent}
          transparent
          animationType="fade"
          onRequestClose={() => setUnlinkingStudent(null)}>
          <View style={styles.modalOverlayDark}>
            <View
              style={[
                styles.modalCardContainer,
                { maxWidth: 360, alignItems: 'center', padding: 24, borderRadius: 24 },
                isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', borderWidth: 1 },
              ]}>
              {/* Red Circle with Broken Link Icon */}
              <View style={styles.unlinkModalCircleIconBox}>
                <IconComp name="unlink-outline" size={26} color="#DC2626" />
              </View>

              <Text style={[styles.unlinkModalTitleText, isDarkMode && styles.textWhite]}>Unlink Student?</Text>
              <Text style={[styles.unlinkModalMessageText, isDarkMode && { color: '#94A3B8' }]}>
                Are you sure you want to unlink{' '}
                <Text style={[{ fontWeight: '800', color: '#0F172A' }, isDarkMode && styles.textWhite]}>
                  {`${unlinkingStudent?.firstName || ''} ${unlinkingStudent?.lastName || unlinkingStudent?.name || 'this student'}`.trim()}
                </Text>{' '}
                from this parent account? You can re-link them at any time with their Admission Number.
              </Text>

              {/* Buttons Row */}
              <View style={{ flexDirection: 'row', gap: 12, width: '100%', marginTop: 24 }}>
                <TouchableOpacity
                  style={[styles.unlinkModalCancelBtn, isDarkMode && { backgroundColor: '#1E293B' }]}
                  onPress={() => setUnlinkingStudent(null)}
                  activeOpacity={0.8}>
                  <Text style={[styles.unlinkModalCancelBtnText, isDarkMode && { color: '#94A3B8' }]}>Cancel</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.unlinkModalConfirmBtn}
                  onPress={handleConfirmUnlinkStudent}
                  activeOpacity={0.85}>
                  <Text style={styles.unlinkModalConfirmBtnText}>Yes, Unlink</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* =========================================================================
          ATTENDANCE TIMEFRAME DROPDOWN MODAL (Options: This Week, This Month, This Term)
         ========================================================================= */}
        <Modal
          visible={showAttDropdown}
          transparent
          animationType="fade"
          onRequestClose={() => setShowAttDropdown(false)}>
          <TouchableOpacity
            style={styles.modalOverlayDark}
            activeOpacity={1}
            onPress={() => setShowAttDropdown(false)}>
            <View style={[styles.modalCardContainer, { maxWidth: 320, padding: 20, borderRadius: 20 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>Select Timeframe</Text>
                <TouchableOpacity onPress={() => setShowAttDropdown(false)}>
                  <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                </TouchableOpacity>
              </View>

              {(['This Week', 'This Month', 'This Term', 'All Time'] as const).map((opt) => {
                const isSelected = attTimeFilter === opt;
                return (
                  <TouchableOpacity
                    key={opt}
                    style={[
                      styles.attDropdownOptionRow,
                      isSelected && styles.attDropdownOptionRowSelected,
                    ]}
                    onPress={() => {
                      setAttTimeFilter(opt);
                      setShowAttDropdown(false);
                    }}
                    activeOpacity={0.75}>
                    <Text
                      style={[
                        styles.attDropdownOptionText,
                        isSelected && styles.attDropdownOptionTextSelected,
                      ]}>
                      {opt}
                    </Text>
                    {isSelected && (
                      <IconComp name="checkmark-outline" size={18} color="#B07FA8" />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </TouchableOpacity>
        </Modal>

        {/* =========================================================================
          FEE CATEGORY DROPDOWN MODAL (All categories, Book Fee, Hostel, Transport, Term I-III)
         ========================================================================= */}
        <Modal
          visible={showFeeCategoryDropdown}
          transparent
          animationType="fade"
          onRequestClose={() => setShowFeeCategoryDropdown(false)}>
          <TouchableOpacity
            style={styles.modalOverlayDark}
            activeOpacity={1}
            onPress={() => setShowFeeCategoryDropdown(false)}>
            <View
              style={[styles.modalCardContainer, { maxWidth: 320, padding: 20, borderRadius: 20 }]}
              onStartShouldSetResponder={() => true}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                  Fee Category
                </Text>
                <TouchableOpacity onPress={() => setShowFeeCategoryDropdown(false)}>
                  <IconComp name="close-outline" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 320 }} showsVerticalScrollIndicator={false}>
                {feeCategoryOptions.map(opt => {
                  const isSelected = feeCategoryFilter === opt;
                  return (
                    <TouchableOpacity
                      key={opt}
                      style={[
                        styles.attDropdownOptionRow,
                        isSelected && styles.attDropdownOptionRowSelected,
                      ]}
                      onPress={() => {
                        setFeeCategoryFilter(opt);
                        setShowFeeCategoryDropdown(false);
                      }}
                      activeOpacity={0.75}>
                      <Text
                        style={[
                          styles.attDropdownOptionText,
                          isSelected && styles.attDropdownOptionTextSelected,
                        ]}>
                        {opt}
                      </Text>
                      {isSelected && (
                        <IconComp name="checkmark-outline" size={18} color="#B07FA8" />
                      )}
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          </TouchableOpacity>
        </Modal>

        {/* Date Picker Modal for Sibling DOB */}
        <CalendarDatePickerModal
          visible={showSiblingDatePicker}
          title="Select Date of Birth"
          currentDateStr={siblingForm.dob}
          onSelectDate={dStr => {
            const parts = dStr.split('-');
            if (parts.length === 3) {
              setSiblingForm(prev => ({ ...prev, dob: `${parts[2]}-${parts[1]}-${parts[0]}` }));
            } else {
              setSiblingForm(prev => ({ ...prev, dob: dStr }));
            }
            setShowSiblingDatePicker(false);
          }}
          onClose={() => setShowSiblingDatePicker(false)}
        />

        {/* Full-screen Image Preview + Download Modal (1:1 Web Lightbox Parity) */}
        <MediaImagePreviewModal
          visible={Boolean(previewMediaModal && previewMediaModal.type === 'image')}
          url={previewMediaModal?.url}
          title={previewMediaModal?.title}
          onClose={() => setPreviewMediaModal(null)}
          showToast={showToast}
        />

        {/* Chat Message Delete Scope Modal (Web Parent/Chat.jsx Parity) */}
        <Modal
          visible={deleteModal.isOpen}
          transparent
          animationType="fade"
          onRequestClose={() => { if (!deletingMessage) setDeleteModal({ isOpen: false, msg: null, isMe: false }); }}>
          <TouchableOpacity
            style={styles.modalOverlayDark}
            activeOpacity={1}
            onPress={() => { if (!deletingMessage) setDeleteModal({ isOpen: false, msg: null, isMe: false }); }}>
            <View
              style={[styles.modalCardContainer, { maxWidth: 340, padding: 20, borderRadius: 22 }, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#1E293B', borderWidth: 1 }]}
              onStartShouldSetResponder={() => true}>
              <Text style={{ fontSize: 18, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A', marginBottom: 6 }}>
                Delete Message
              </Text>
              <Text style={{ fontSize: 13, color: isDarkMode ? '#94A3B8' : '#64748B', marginBottom: 16, lineHeight: 19 }}>
                Are you sure you want to delete this message?
              </Text>
              <View style={{ gap: 10 }}>
                {deleteModal.isMe && !(deleteModal.msg?.deleted || deleteModal.msg?.isDeletedForEveryone) && (
                  <TouchableOpacity
                    disabled={deletingMessage}
                    onPress={() => { void handleDeleteAction('for_everyone'); }}
                    style={{
                      paddingVertical: 12,
                      paddingHorizontal: 14,
                      borderRadius: 12,
                      backgroundColor: isDarkMode ? 'rgba(220, 38, 38, 0.2)' : '#FEF2F2',
                      borderWidth: 1,
                      borderColor: isDarkMode ? 'rgba(239, 68, 68, 0.45)' : '#FECACA',
                      alignItems: 'center',
                      opacity: deletingMessage ? 0.6 : 1,
                    }}>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: isDarkMode ? '#FCA5A5' : '#DC2626' }}>
                      Delete for Everyone
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  disabled={deletingMessage}
                  onPress={() => { void handleDeleteAction('for_me'); }}
                  style={{
                    paddingVertical: 12,
                    paddingHorizontal: 14,
                    borderRadius: 12,
                    backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC',
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    alignItems: 'center',
                    opacity: deletingMessage ? 0.6 : 1,
                  }}>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: isDarkMode ? '#E2E8F0' : '#334155' }}>
                    Delete for Me
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={deletingMessage}
                  onPress={() => setDeleteModal({ isOpen: false, msg: null, isMe: false })}
                  style={{
                    paddingVertical: 11,
                    paddingHorizontal: 14,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                    alignItems: 'center',
                  }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </View>
          </TouchableOpacity>
        </Modal>

        {/* Report Card Details Modal (1:1 Web ReportCardView.jsx / Image 4 Sheet Parity) */}
        <Modal
          visible={Boolean(selectedReportCard)}
          transparent
          animationType="slide"
          onRequestClose={() => setSelectedReportCard(null)}>
          <View style={styles.modalOverlayDark}>
            <View
              style={[
                styles.modalCardContainer,
                { maxWidth: 520, width: '96%', maxHeight: '92%', padding: 14, borderRadius: 22 },
                isDarkMode && { backgroundColor: '#0F172A', borderColor: '#1E293B', borderWidth: 1 },
              ]}>
              {(() => {
                const rc = selectedReportCard;
                if (!rc) return null;
                const doc = getReportCardDoc(rc);
                const colWidths = doc.columns.map((_, i) => (i === 0 ? 128 : 68));
                const tableWidth = colWidths.reduce((a, b) => a + b, 0);

                return (
                  <>
                    {/* Top Action Bar matching Web Grades.jsx */}
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8 }}>
                      <TouchableOpacity
                        onPress={() => setSelectedReportCard(null)}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                          backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC',
                        }}>
                        <IconComp name="arrow-back-outline" size={15} color={isDarkMode ? '#F8FAFC' : '#334155'} />
                        <Text style={{ fontSize: 12, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#334155' }}>Back to List</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        onPress={() => handleDownloadReportCard(rc)}
                        disabled={downloadingReportId === String(rc.id)}
                        activeOpacity={0.8}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                          borderRadius: 10,
                          backgroundColor: '#0F172A',
                          borderWidth: 1,
                          borderColor: isDarkMode ? '#334155' : '#0F172A',
                          opacity: downloadingReportId === String(rc.id) ? 0.6 : 1,
                        }}>
                        {downloadingReportId === String(rc.id) ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <IconComp name="download-outline" size={15} color="#FFFFFF" />
                        )}
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#FFFFFF' }}>
                          {downloadingReportId === String(rc.id) ? 'Preparing...' : 'Download Report Card'}
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {/* Official White Report Card Sheet matching Web Image 4 */}
                    <ScrollView showsVerticalScrollIndicator={false} style={{ backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E2E8F0' }}>
                      <View style={{ padding: 14 }}>
                        {/* School Header */}
                        <View style={{ flexDirection: 'row', alignItems: 'center', paddingBottom: 10, borderBottomWidth: 3, borderBottomColor: doc.themeColor, gap: 10 }}>
                          {doc.logoUrl ? (
                            <Image
                              source={{ uri: doc.logoUrl }}
                              style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: '#F8FAFC' }}
                              resizeMode="contain"
                            />
                          ) : null}
                          <View style={{ flex: 1, alignItems: 'center' }}>
                            <Text style={{ fontSize: 18, fontWeight: '900', color: doc.themeColor, textTransform: 'uppercase', textAlign: 'center' }}>
                              {doc.schoolTitle}
                            </Text>
                            {doc.schoolAddress ? (
                              <Text style={{ fontSize: 11, color: '#334155', marginTop: 2, textAlign: 'center' }}>
                                {doc.schoolAddress}
                              </Text>
                            ) : null}
                            {(doc.schoolPhone || doc.schoolEmail) ? (
                              <Text style={{ fontSize: 10, color: '#334155', fontWeight: '600', marginTop: 2, textAlign: 'center' }}>
                                {[doc.schoolPhone ? `Contact Number: ${doc.schoolPhone}` : '', doc.schoolEmail ? `Email: ${doc.schoolEmail}` : ''].filter(Boolean).join(' | ')}
                              </Text>
                            ) : null}
                          </View>
                        </View>

                        {/* Progress Report Title */}
                        <View style={{ alignItems: 'center', paddingVertical: 14 }}>
                          <Text
                            style={{
                              fontSize: 16,
                              fontWeight: '800',
                              color: '#0F172A',
                              textTransform: 'uppercase',
                              textDecorationLine: 'underline',
                              textDecorationColor: doc.themeColor,
                            }}>
                            {doc.title}
                          </Text>
                          <Text style={{ fontSize: 12, fontWeight: '600', color: '#475569', marginTop: 3 }}>
                            {doc.subtitle}
                          </Text>
                        </View>

                        {/* Student Info Grid Box */}
                        <View style={{ borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', padding: 10, marginBottom: 14, gap: 6 }}>
                          {doc.studentFields.map((f, idx) => (
                            <View key={idx} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: idx === doc.studentFields.length - 1 ? 0 : 1, borderBottomColor: '#E2E8F0', paddingBottom: idx === doc.studentFields.length - 1 ? 0 : 4 }}>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#475569' }}>{f.label}:</Text>
                              <Text style={{ fontSize: 11, fontWeight: '800', color: '#0F172A', flexShrink: 1, textAlign: 'right', paddingLeft: 8 }}>{f.value}</Text>
                            </View>
                          ))}
                        </View>

                        {/* Multi-Column Report Table (Horizontal Scroll preserves all Web columns cleanly) */}
                        <ScrollView horizontal showsHorizontalScrollIndicator={true} style={{ marginBottom: 14 }}>
                          <View style={{ minWidth: '100%', width: Math.max(tableWidth, 300), borderWidth: 1, borderColor: '#94A3B8' }}>
                            {/* Table Header */}
                            <View style={{ flexDirection: 'row', backgroundColor: doc.themeColor, borderBottomWidth: 1, borderBottomColor: '#94A3B8' }}>
                              {doc.columns.map((c, cIdx) => (
                                <View
                                  key={c.key}
                                  style={{
                                    width: colWidths[cIdx],
                                    paddingVertical: 7,
                                    paddingHorizontal: 6,
                                    borderRightWidth: cIdx === doc.columns.length - 1 ? 0 : 1,
                                    borderRightColor: 'rgba(255,255,255,0.35)',
                                    justifyContent: 'center',
                                  }}>
                                  <Text
                                    style={{
                                      fontSize: 10,
                                      fontWeight: '800',
                                      color: '#FFFFFF',
                                      textTransform: 'uppercase',
                                      textAlign: c.align === 'left' ? 'left' : 'center',
                                    }}>
                                    {c.label}
                                  </Text>
                                </View>
                              ))}
                            </View>

                            {/* Table Rows */}
                            {doc.rows.length === 0 ? (
                              <View style={{ padding: 14, alignItems: 'center', backgroundColor: '#FFFFFF' }}>
                                <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '600' }}>
                                  No subject marks recorded for this examination yet.
                                </Text>
                              </View>
                            ) : (
                              doc.rows.map((row, rIdx) => {
                                const borderBottom = rIdx === doc.rows.length - 1 ? 0 : 1;
                                if (row.kind === 'heading') {
                                  return (
                                    <View key={rIdx} style={{ backgroundColor: '#F1F5F9', paddingVertical: 6, paddingHorizontal: 8, borderBottomWidth: borderBottom, borderBottomColor: '#94A3B8' }}>
                                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#0F172A', textAlign: 'center', textTransform: 'uppercase' }}>
                                        {row.label}
                                      </Text>
                                    </View>
                                  );
                                }
                                if (row.kind === 'span') {
                                  const firstW = colWidths[0] || 128;
                                  return (
                                    <View key={rIdx} style={{ flexDirection: 'row', backgroundColor: '#FFFFFF', borderBottomWidth: borderBottom, borderBottomColor: '#94A3B8' }}>
                                      <View style={{ width: firstW, paddingVertical: 6, paddingHorizontal: 6, borderRightWidth: 1, borderRightColor: '#94A3B8', justifyContent: 'center' }}>
                                        <Text style={{ fontSize: 11, fontWeight: '600', color: '#0F172A' }}>{row.label}</Text>
                                      </View>
                                      <View style={{ flex: 1, paddingVertical: 6, paddingHorizontal: 8, justifyContent: 'center' }}>
                                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#0F172A' }}>{row.value}</Text>
                                      </View>
                                    </View>
                                  );
                                }
                                if (row.kind === 'summaryRow') {
                                  const leadW = colWidths.slice(0, row.leadSpan).reduce((a, b) => a + b, 0);
                                  return (
                                    <View key={rIdx} style={{ flexDirection: 'row', backgroundColor: '#F1F5F9', borderBottomWidth: borderBottom, borderBottomColor: '#94A3B8' }}>
                                      <View style={{ width: leadW, paddingVertical: 7, paddingHorizontal: 8, borderRightWidth: 1, borderRightColor: '#94A3B8', justifyContent: 'center' }}>
                                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#0F172A', textAlign: 'right', textTransform: 'uppercase' }}>
                                          {row.leadLabel}
                                        </Text>
                                      </View>
                                      {row.tailCells.map((cell, cIdx) => {
                                        const cw = colWidths[row.leadSpan + cIdx] || 68;
                                        return (
                                          <View key={cIdx} style={{ width: cw, paddingVertical: 7, paddingHorizontal: 6, borderRightWidth: cIdx === row.tailCells.length - 1 ? 0 : 1, borderRightColor: '#94A3B8', justifyContent: 'center' }}>
                                            <Text style={{ fontSize: 11, fontWeight: '800', color: cell.accent ? doc.themeColor : '#0F172A', textAlign: 'center' }}>
                                              {cell.text}
                                            </Text>
                                          </View>
                                        );
                                      })}
                                    </View>
                                  );
                                }
                                return (
                                  <View key={rIdx} style={{ flexDirection: 'row', backgroundColor: rIdx % 2 === 0 ? '#FFFFFF' : '#F8FAFC', borderBottomWidth: borderBottom, borderBottomColor: '#94A3B8' }}>
                                    {row.cells.map((cell, cIdx) => (
                                      <View
                                        key={cIdx}
                                        style={{
                                          width: colWidths[cIdx] || 68,
                                          paddingVertical: 6,
                                          paddingHorizontal: 6,
                                          borderRightWidth: cIdx === row.cells.length - 1 ? 0 : 1,
                                          borderRightColor: '#94A3B8',
                                          justifyContent: 'center',
                                        }}>
                                        <Text
                                          style={{
                                            fontSize: 11,
                                            fontWeight: cell.isAbsent ? '900' : (cIdx === 0 ? '600' : '700'),
                                            color: cell.isAbsent ? '#DC2626' : '#0F172A',
                                            textAlign: cell.align,
                                          }}>
                                          {cell.text}
                                        </Text>
                                      </View>
                                    ))}
                                  </View>
                                );
                              })
                            )}
                          </View>
                        </ScrollView>

                        {/* Summary Strip matching Web Image 4 */}
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', marginBottom: 14 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                            <View>
                              <Text style={{ fontSize: 9, fontWeight: '800', color: '#64748B', textTransform: 'uppercase' }}>Total Marks:</Text>
                              <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F172A', marginTop: 1 }}>
                                {doc.totalObtained} / {doc.totalMax}
                              </Text>
                            </View>
                            <View style={{ borderLeftWidth: 1, borderLeftColor: '#CBD5E1', paddingLeft: 14 }}>
                              <Text style={{ fontSize: 9, fontWeight: '800', color: '#64748B', textTransform: 'uppercase' }}>Grade:</Text>
                              <Text style={{ fontSize: 15, fontWeight: '900', color: doc.themeColor, marginTop: 1 }}>
                                {doc.overallGrade || '-'}
                              </Text>
                            </View>
                          </View>
                          {doc.showPercentage ? (
                            <View style={{ alignItems: 'flex-end' }}>
                              <Text style={{ fontSize: 9, fontWeight: '800', color: '#64748B', textTransform: 'uppercase' }}>Percentage:</Text>
                              <Text style={{ fontSize: 18, fontWeight: '900', color: doc.themeColor, marginTop: 1 }}>
                                {doc.percentage}%
                              </Text>
                            </View>
                          ) : null}
                        </View>

                        {/* Remarks */}
                        {doc.showRemarks && doc.remarks ? (
                          <View style={{ padding: 10, borderRadius: 10, borderWidth: 1.5, borderColor: '#CBD5E1', marginBottom: 14 }}>
                            <Text style={{ fontSize: 11, fontWeight: '700', color: '#334155', marginBottom: 3 }}>Class Teacher's Remarks:</Text>
                            <Text style={{ fontSize: 11, fontStyle: 'italic', color: '#475569', lineHeight: 16 }}>{doc.remarks}</Text>
                          </View>
                        ) : null}

                        {/* Signatures */}
                        <View style={{ flexDirection: 'row', justifyContent: 'space-around', paddingTop: 18, gap: 8 }}>
                          {doc.signatures.map((sig, i) => (
                            <View key={i} style={{ alignItems: 'center', flex: 1 }}>
                              <View style={{ width: '88%', height: 1.5, backgroundColor: '#0F172A', marginBottom: 5 }} />
                              <Text style={{ fontSize: 9, fontWeight: '800', color: '#475569', textTransform: 'uppercase', textAlign: 'center' }}>
                                {sig}
                              </Text>
                            </View>
                          ))}
                        </View>

                        {/* Grading Scale Footer */}
                        {doc.gradingScaleText ? (
                          <View style={{ borderTopWidth: 1, borderTopColor: '#CBD5E1', marginTop: 14, paddingTop: 8, alignItems: 'center' }}>
                            <Text style={{ fontSize: 9, fontWeight: '800', color: '#64748B', textTransform: 'uppercase', marginBottom: 2 }}>
                              Grading Scale
                            </Text>
                            <Text style={{ fontSize: 9.5, color: '#475569', textAlign: 'center', lineHeight: 13 }}>
                              {doc.gradingScaleText}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </ScrollView>
                  </>
                );
              })()}
            </View>
          </View>
        </Modal>

        {/* All Scheduled Calendar Events Modal */}
        <Modal
          visible={showAllCalendarEventsModal}
          transparent
          animationType="slide"
          onRequestClose={() => setShowAllCalendarEventsModal(false)}>
          <View style={styles.modalOverlayDark}>
            <View
              style={[
                styles.modalCardContainer,
                { maxWidth: 480, width: '94%', maxHeight: '86%', padding: 18, borderRadius: 22 },
                isDarkMode && { backgroundColor: '#0F172A', borderColor: '#1E293B', borderWidth: 1 },
              ]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                  <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: isDarkMode ? 'rgba(176, 127, 168, 0.2)' : '#FAEDF7', alignItems: 'center', justifyContent: 'center' }}>
                    <IconComp name="calendar-outline" size={18} color={isDarkMode ? '#D8B4D2' : '#B07FA8'} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 16, fontWeight: '800', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                      All Scheduled Events
                    </Text>
                    <Text style={{ fontSize: 11, fontWeight: '600', color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                      {allScheduledEvents.length} {allScheduledEvents.length === 1 ? 'event' : 'events'} scheduled
                    </Text>
                  </View>
                </View>
                <TouchableOpacity
                  onPress={() => setShowAllCalendarEventsModal(false)}
                  style={{ padding: 6, borderRadius: 10, backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9' }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <IconComp name="close" size={18} color={isDarkMode ? '#CBD5E1' : '#475569'} />
                </TouchableOpacity>
              </View>

              {/* Filter Chips */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 40, marginBottom: 12 }} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
                {([
                  { key: 'all', label: 'All', count: allScheduledEvents.length, dot: '#B07FA8' },
                  { key: 'event', label: 'Events', count: allScheduledEvents.filter(e => e.type === 'event').length, dot: '#B07FA8' },
                  { key: 'holiday', label: 'Holidays', count: allScheduledEvents.filter(e => e.type === 'holiday').length, dot: '#EF4444' },
                  { key: 'exam', label: 'Exams', count: allScheduledEvents.filter(e => e.type === 'exam').length, dot: '#F59E0B' },
                ] as const).map(tab => {
                  const active = allEventsFilterType === tab.key;
                  return (
                    <TouchableOpacity
                      key={tab.key}
                      onPress={() => setAllEventsFilterType(tab.key)}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                        paddingHorizontal: 11,
                        paddingVertical: 6,
                        borderRadius: 10,
                        borderWidth: 1,
                        backgroundColor: active ? '#B07FA8' : (isDarkMode ? '#1E293B' : '#F8FAFC'),
                        borderColor: active ? '#B07FA8' : (isDarkMode ? '#334155' : '#E2E8F0'),
                      }}>
                      {tab.key !== 'all' && (
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: active ? '#FFFFFF' : tab.dot }} />
                      )}
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : (isDarkMode ? '#CBD5E1' : '#334155') }}>
                        {tab.label} ({tab.count})
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {/* Events List */}
              {(() => {
                const filteredAll =
                  allEventsFilterType === 'all'
                    ? allScheduledEvents
                    : allScheduledEvents.filter(ev => ev.type === allEventsFilterType);
                if (filteredAll.length === 0) {
                  return (
                    <View style={[styles.calNoEventsBox, { justifyContent: 'center', paddingVertical: 28 }]}>
                      <IconComp name="calendar-clear-outline" size={22} color="#94A3B8" />
                      <Text style={styles.calNoEventsText}>No scheduled events found.</Text>
                    </View>
                  );
                }
                return (
                  <ScrollView showsVerticalScrollIndicator={true} style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 10, paddingBottom: 6 }}>
                    {filteredAll.map((ev: any, idx: number) => {
                      const isHol = ev.type === 'holiday';
                      const isEx = ev.type === 'exam';
                      const badgeColor = isHol ? '#EF4444' : isEx ? '#F59E0B' : '#B07FA8';
                      const badgeBg = isHol
                        ? (isDarkMode ? '#450A0A' : '#FEF2F2')
                        : isEx
                          ? (isDarkMode ? '#451A03' : '#FFFBEB')
                          : (isDarkMode ? '#241624' : '#FAEDF7');
                      const typeLabel = isHol ? 'HOLIDAY' : isEx ? 'EXAM' : 'EVENT';
                      const isMulti = ev.startDate && ev.endDate && ev.startDate !== ev.endDate;
                      return (
                        <TouchableOpacity
                          key={ev.id || idx}
                          activeOpacity={0.75}
                          onPress={() => {
                            if (ev.startDate) {
                              const [ey, em] = String(ev.startDate).split('-').map(Number);
                              if (ey && em) {
                                const now = new Date();
                                const diff = (ey - now.getFullYear()) * 12 + (em - 1 - now.getMonth());
                                setCalendarMonthOffset(diff);
                              }
                              setCalendarSelectedDateStr(ev.startDate);
                            }
                            setShowAllCalendarEventsModal(false);
                          }}
                          style={[styles.calDetailCard, isDarkMode && styles.calDetailCardDark]}>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                            <View style={[styles.calDetailTypeTag, { backgroundColor: badgeBg, borderColor: badgeColor }]}>
                              <View style={[styles.calDetailTypeDot, { backgroundColor: badgeColor }]} />
                              <Text style={[styles.calDetailTypeText, { color: badgeColor }]}>{typeLabel}</Text>
                            </View>
                            <Text style={styles.calDetailDateRange}>
                              {isMulti ? `${ev.startDate} to ${ev.endDate}` : formatCalendarDisplayDate(ev.startDate)}
                            </Text>
                          </View>
                          <Text style={[styles.calDetailTitle, isDarkMode && styles.textWhite]}>{ev.title}</Text>
                          {Boolean(ev.description) && (
                            <Text style={styles.calDetailDesc}>{ev.description}</Text>
                          )}
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                );
              })()}
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </StudentThemeContext.Provider>
  );
};


export default StudentPortal;
