import * as repo from './cancellation-report.repository.js';
import { getSchoolTimezone, dayWindow } from './fee-report.service.js';
import {
  resolveReportYearContext,
  loadStudentPlacementMap,
  resolveStudentPlacement,
  resolveInvoiceYearFields,
  buildReportYearMeta
} from './report-year.helper.js';

// Money maths is done in whole paise to avoid floating point drift.
const toPaise = (v) => Math.round(Number(v) * 100);
const fromPaise = (p) => p / 100;

async function ensureYearCtx(schoolId, query = {}) {
  if (query.yearCtx) return query.yearCtx;
  return resolveReportYearContext(schoolId, query);
}

const dateKey = (date, timeZone) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

function resolveRange(timeZone, query) {
  return {
    start: query.fromDate ? dayWindow(query.fromDate, timeZone).start : null,
    end: query.toDate ? dayWindow(query.toDate, timeZone).end : null
  };
}

function paging(query, total) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  return {
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 1,
    hasNextPage: page * limit < total,
    hasPrevPage: page > 1
  };
}

const fullName = (s) => (s ? `${s.firstName}${s.lastName ? ` ${s.lastName}` : ''}` : 'Unknown Student');
const classSection = (placement, s) =>
  [placement?.className ?? s?.class?.name, placement?.sectionName ?? s?.section?.name].filter(Boolean).join(' - ');

async function buildWrittenOffSection(schoolId, range, query, yearCtx) {
  const items = await repo.findWrittenOffReport(schoolId, range, { ...query, yearCtx });
  if (items.length === 0) {
    return { count: 0, amount: 0, rows: [] };
  }
  const placementMap = await loadStudentPlacementMap(
    schoolId,
    items.map((w) => w.studentId || w.student?.id)
  );
  let totalPaise = 0;
  const rows = items.map((w) => {
    const p = toPaise(w.amount);
    totalPaise += p;
    const yf = resolveInvoiceYearFields(w.invoice || { academicYearId: w.academicYearId, academicYear: w.academicYear }, yearCtx);
    const placement = resolveStudentPlacement(w.student, yf.academicYearId, placementMap, yearCtx?.isCurrentYear ?? true);
    return {
      id: w.id,
      invoiceId: w.invoiceId,
      admissionNumber: w.student?.admissionNumber ?? null,
      studentName: fullName(w.student),
      classSection: classSection(placement, w.student),
      feeCategory: w.invoice?.feeStructure?.feeCategory?.name ?? w.invoice?.feeName ?? '-',
      dueDate: w.invoice?.dueDate ?? null,
      amount: fromPaise(p),
      reason: w.reason ?? '',
      writtenOffBy: w.writtenOffByName ?? '',
      writtenOffDate: w.createdAt,
      academicYearId: yf.academicYearId,
      academicYearName: yf.academicYearName
    };
  });
  return {
    count: rows.length,
    amount: fromPaise(totalPaise),
    rows
  };
}

// ---------- Category Cancellation: one row per cancelled fee ----------

function formatCategoryRow(c, yearCtx, placementMap) {
  const yearFields = resolveInvoiceYearFields(c.invoice, yearCtx);
  const placement = resolveStudentPlacement(
    c.student,
    yearFields.academicYearId,
    placementMap,
    yearCtx?.isCurrentYear ?? true
  );
  return {
    id: c.id,
    admissionNumber: c.student?.admissionNumber ?? null,
    studentName: fullName(c.student),
    classSection: classSection(placement, c.student),
    rollNumber: placement.rollNumber ?? c.student?.rollNumber ?? null,
    placementYearLabel: placement.placementYearLabel ?? null,
    receiptNumber: c.receiptNumber ?? '',
    paymentMode: c.paymentMode ?? '',
    paidAt: c.paidAt,
    cancelDate: c.createdAt,
    feeCategory: c.invoice?.feeStructure?.feeCategory?.name ?? c.feeName,
    amount: Number(c.amount),
    description: c.description ?? '',
    cancelledBy: c.cancelledByName ?? '',
    academicYearId: yearFields.academicYearId,
    academicYearName: yearFields.academicYearName
  };
}

export async function getCategoryCancellationReport(schoolId, query = {}) {
  const yearCtx = await ensureYearCtx(schoolId, query);
  const timeZone = await getSchoolTimezone(schoolId);
  const range = resolveRange(timeZone, query);
  const { cancellations, total } = await repo.findCancellationPage(schoolId, range, { ...query, yearCtx });
  const placementMap = await loadStudentPlacementMap(
    schoolId,
    cancellations.map((c) => c.studentId || c.student?.id)
  );
  return {
    rows: cancellations.map((c) => formatCategoryRow(c, yearCtx, placementMap)),
    pagination: paging(query, total)
  };
}

export async function getCategoryCancellationSummary(schoolId, query = {}) {
  const yearCtx = await ensureYearCtx(schoolId, query);
  const timeZone = await getSchoolTimezone(schoolId);
  const range = resolveRange(timeZone, query);
  const [totals, writtenOff] = await Promise.all([
    repo.findCancellationTotals(schoolId, range, { ...query, yearCtx }),
    buildWrittenOffSection(schoolId, range, query, yearCtx)
  ]);
  return {
    ...totals,
    writtenOff,
    meta: buildReportYearMeta(yearCtx)
  };
}

// ---------- Invoice Cancellation: one row per cancelled receipt ----------

/**
 * Fees of one receipt cancelled on the same day become one row, with their amounts added.
 * A cancelled fee that has no receipt number stays a row of its own.
 */
async function loadReceiptRows(schoolId, query, yearCtx) {
  const timeZone = await getSchoolTimezone(schoolId);
  const all = await repo.findAllCancellations(schoolId, resolveRange(timeZone, query), { ...query, yearCtx });
  const placementMap = await loadStudentPlacementMap(
    schoolId,
    all.map((c) => c.studentId || c.student?.id)
  );

  const groups = new Map();
  for (const c of all) {
    const key = [c.receiptNumber || c.id, c.studentId, dateKey(c.createdAt, timeZone)].join('|');
    const mode = String(c.paymentMode || '').trim();
    const reason = String(c.description || '').trim();
    const yf = resolveInvoiceYearFields(c.invoice, yearCtx);

    const g = groups.get(key);
    if (g) {
      g.paise += toPaise(c.amount);
      if (mode) g.modes.add(mode);
      if (reason) g.reasons.add(reason);
      if (c.cancelledByName) g.by.add(c.cancelledByName);
      if (yf.academicYearName) g.years.add(yf.academicYearName);
      if (c.paidAt && (!g.paidAt || c.paidAt < g.paidAt)) g.paidAt = c.paidAt;
      if (c.createdAt < g.cancelDate) g.cancelDate = c.createdAt;
    } else {
      const placement = resolveStudentPlacement(
        c.student,
        yf.academicYearId,
        placementMap,
        yearCtx?.isCurrentYear ?? true
      );
      groups.set(key, {
        id: c.id,
        student: c.student,
        placement,
        academicYearId: yf.academicYearId,
        years: new Set(yf.academicYearName ? [yf.academicYearName] : []),
        receiptNumber: c.receiptNumber || '',
        modes: new Set(mode ? [mode] : []),
        reasons: new Set(reason ? [reason] : []),
        by: new Set(c.cancelledByName ? [c.cancelledByName] : []),
        paidAt: c.paidAt,
        cancelDate: c.createdAt,
        paise: toPaise(c.amount)
      });
    }
  }

  return [...groups.values()].map((g) => ({
    id: g.id,
    admissionNumber: g.student?.admissionNumber ?? null,
    studentName: fullName(g.student),
    classSection: classSection(g.placement, g.student),
    rollNumber: g.placement?.rollNumber ?? g.student?.rollNumber ?? null,
    placementYearLabel: g.placement?.placementYearLabel ?? null,
    receiptNumber: g.receiptNumber,
    paymentMode: [...g.modes].join(', '),
    paidAt: g.paidAt,
    cancelDate: g.cancelDate,
    description: [...g.reasons].join('; '),
    cancelledBy: [...g.by].join(', '),
    amount: fromPaise(g.paise),
    academicYearId: g.academicYearId,
    academicYearName: [...g.years].sort().join(', ') || yearCtx?.targetYear?.label || null
  }));
}

const text = (a, b) =>
  String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
const time = (a, b) => (a ? new Date(a).getTime() : 0) - (b ? new Date(b).getTime() : 0);

const SORTS = {
  admissionNumber: (a, b) => text(a.admissionNumber, b.admissionNumber),
  studentName: (a, b) => text(a.studentName, b.studentName),
  className: (a, b) => text(a.classSection, b.classSection),
  receiptNumber: (a, b) => text(a.receiptNumber, b.receiptNumber),
  paymentMode: (a, b) => text(a.paymentMode, b.paymentMode),
  cancelDate: (a, b) => time(a.cancelDate, b.cancelDate),
  paidAt: (a, b) => time(a.paidAt, b.paidAt),
  amount: (a, b) => a.amount - b.amount
};

export async function getInvoiceCancellationReport(schoolId, query = {}) {
  const yearCtx = await ensureYearCtx(schoolId, query);
  const rows = await loadReceiptRows(schoolId, query, yearCtx);

  const direction = query.order === 'asc' ? 1 : -1;
  const compare = SORTS[query.sortBy] || SORTS.cancelDate;
  rows.sort((a, b) => compare(a, b) * direction || text(a.id, b.id));

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  return { rows: rows.slice((page - 1) * limit, page * limit), pagination: paging(query, rows.length) };
}

export async function getInvoiceCancellationSummary(schoolId, query = {}) {
  const yearCtx = await ensureYearCtx(schoolId, query);
  const timeZone = await getSchoolTimezone(schoolId);
  const range = resolveRange(timeZone, query);
  const [rows, modes, writtenOff] = await Promise.all([
    loadReceiptRows(schoolId, query, yearCtx),
    repo.findCancellationPaymentModes(schoolId, { ...query, yearCtx }),
    buildWrittenOffSection(schoolId, range, query, yearCtx)
  ]);

  let totalPaise = 0;
  for (const r of rows) totalPaise += toPaise(r.amount);

  const seen = new Set();
  const paymentModes = [];
  for (const mode of modes) {
    const name = String(mode || '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    paymentModes.push(name);
  }
  paymentModes.sort((a, b) => a.localeCompare(b));

  return {
    count: rows.length,
    amount: fromPaise(totalPaise),
    paymentModes,
    writtenOff,
    meta: buildReportYearMeta(yearCtx)
  };
}