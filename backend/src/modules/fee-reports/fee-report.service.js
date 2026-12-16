import { prisma } from '../../database/prisma.client.js';
import * as repo from './fee-report.repository.js';
import { getAuthoritativeTodayString } from '../fees/fee.schemas.js';
import { NotFoundError } from '../../utils/app-error.js';
import {
  resolveReportYearContext,
  reportInvoiceYearWhere,
  earlierYearsWhere,
  isCarryForwardInvoice,
  loadStudentPlacementMap,
  resolveStudentPlacement,
  resolveInvoiceYearFields,
  buildReportYearMeta,
  yearDefaultDateRange
} from './report-year.helper.js';
import { findProjectedAnalysisStructures } from './fee-report-projected.repository.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Money maths is done in whole paise to avoid floating point drift.
const toPaise = (v) => Math.round(Number(v) * 100);
const fromPaise = (p) => p / 100;

export async function getSchoolTimezone(schoolId) {
  try {
    const school = await prisma.school.findFirst({ where: { id: schoolId }, select: { timezone: true } });
    return school?.timezone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

/** YYYY-MM-DD of a moment as seen in the given timezone. */
const dateKeyInZone = (date, timeZone) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date instanceof Date ? date : new Date(date));

function addTo(map, key, name, paise, sortKey = null) {
  const existing = map.get(key);
  if (existing) {
    existing.paise += paise;
    existing.count += 1;
  } else {
    map.set(key, { name, paise, count: 1, sortKey });
  }
}

const toRows = (map) =>
  [...map.values()].map((g) => ({ name: g.name, amount: fromPaise(g.paise), payments: g.count }));

async function ensureYearCtx(schoolId, query = {}) {
  if (query.yearCtx) return query.yearCtx;
  return resolveReportYearContext(schoolId, query);
}

function resolveDefaultDayForYear(todayStr, query, yearCtx) {
  if (query.date) return query.date;
  if (!yearCtx || yearCtx.isCurrentYear || !yearCtx.targetYear) return todayStr;
  const start = yearCtx.targetYear.startDate;
  const end = yearCtx.targetYear.endDate;
  if (start && end && todayStr >= start && todayStr <= end) return todayStr;
  const range = yearDefaultDateRange(yearCtx, todayStr);
  if (yearCtx.isUpcomingYear) return range?.fromDate || start || todayStr;
  return range?.toDate || end || todayStr;
}

/**
 * Day dashboard: what was collected on one day, grouped by payment mode, fee category and class.
 * All three groupings come from the same payments, so their totals are always equal.
 */
export async function getDayReport(schoolId, query = {}) {
  const timeZone = await getSchoolTimezone(schoolId);
  const yearCtx = await ensureYearCtx(schoolId, query);
  const todayStr = getAuthoritativeTodayString(timeZone);
  const date = resolveDefaultDayForYear(todayStr, query, yearCtx);

  // A wide window around the day, then an exact check in the school's timezone
  const base = Date.parse(`${date}T00:00:00Z`);
  const invoices = await repo.findPaidInvoicesBetween(
    schoolId,
    new Date(base - DAY_MS),
    new Date(base + 2 * DAY_MS),
    { yearCtx, feeYearFilter: query.feeYearFilter }
  );

  const placementMap = await loadStudentPlacementMap(
    schoolId,
    invoices.map((inv) => inv.studentId || inv.student?.id)
  );

  const modes = new Map();
  const categories = new Map();
  const classes = new Map();
  let totalPaise = 0;
  let count = 0;
  let arrearsPaise = 0;
  let arrearsCount = 0;

  for (const inv of invoices) {
    if (!inv.paidAt || dateKeyInZone(inv.paidAt, timeZone) !== date) continue;

    const concessionPaise = inv.concessions.reduce((sum, c) => sum + toPaise(c.amount), 0);
    const paise = Math.max(0, toPaise(inv.amount) - concessionPaise);

    const yearFields = resolveInvoiceYearFields(inv, yearCtx);
    if (yearFields.isArrears || yearFields.isCarryForward) {
      arrearsPaise += paise;
      arrearsCount += 1;
    }

    const modeName = String(inv.paymentMode || '').trim() || 'Unknown';
    addTo(modes, modeName.toLowerCase(), modeName, paise);

    const categoryName = inv.feeStructure?.feeCategory?.name ?? inv.feeName ?? 'Other';
    addTo(categories, categoryName.toLowerCase(), categoryName, paise);

    const placement = resolveStudentPlacement(
      inv.student,
      yearFields.academicYearId,
      placementMap,
      yearCtx?.isCurrentYear ?? true
    );
    const classId = placement.classId ?? inv.student?.class?.id;
    const className = placement.className ?? inv.student?.class?.name;
    const gradeLevel = placement.gradeLevel ?? inv.student?.class?.gradeLevel ?? null;
    addTo(classes, classId ?? 'none', className ?? 'No Class', paise, gradeLevel);

    totalPaise += paise;
    count += 1;
  }

  const byAmount = (a, b) => b.amount - a.amount || a.name.localeCompare(b.name);

  const classRows = [...classes.values()]
    .sort((a, b) => {
      const ga = a.sortKey ?? Number.MAX_SAFE_INTEGER;
      const gb = b.sortKey ?? Number.MAX_SAFE_INTEGER;
      return ga - gb || a.name.localeCompare(b.name, undefined, { numeric: true });
    })
    .map((g) => ({ name: g.name, amount: fromPaise(g.paise), payments: g.count }));

  return {
    date,
    total: fromPaise(totalPaise),
    paymentCount: count,
    paymentModes: toRows(modes).sort(byAmount),
    categories: toRows(categories).sort(byAmount),
    classes: classRows,
    arrearsCollected: {
      count: arrearsCount,
      amount: fromPaise(arrearsPaise)
    },
    meta: buildReportYearMeta(yearCtx)
  };
}

// ---------- Daily collection (fee-wise list for one day) ----------

/** Offset of a timezone from UTC, in ms, at a given moment. */
function tzOffsetMs(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(date);
  const n = (type) => Number(parts.find((p) => p.type === type).value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The exact moment a calendar day begins in the given timezone. */
function startOfDayUtc(dateKey, timeZone) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const wallClock = Date.UTC(y, m - 1, d);
  let guess = wallClock;
  for (let i = 0; i < 2; i += 1) {
    guess = wallClock - tzOffsetMs(new Date(guess), timeZone);
  }
  return new Date(guess);
}

/** [start, end) of one calendar day in the school's timezone. */
export function dayWindow(dateKey, timeZone) {
  const next = new Date(Date.parse(`${dateKey}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  return { start: startOfDayUtc(dateKey, timeZone), end: startOfDayUtc(next, timeZone) };
}

/** "2026-11-15" becomes "Nov 2026". */
function feeMonth(dueDate) {
  const m = /^(\d{4})-(\d{2})/.exec(dueDate || '');
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

function formatDailyRow(inv, yearCtx, placementMap) {
  const s = inv.student;
  const feePaise = toPaise(inv.amount);
  const concessionPaise = inv.concessions.reduce((sum, c) => sum + toPaise(c.amount), 0);
  const yearFields = resolveInvoiceYearFields(inv, yearCtx);
  const placement = resolveStudentPlacement(
    s,
    yearFields.academicYearId,
    placementMap,
    yearCtx?.isCurrentYear ?? true
  );
  return {
    id: inv.id,
    admissionNumber: s?.admissionNumber ?? null,
    studentName: s ? `${s.firstName}${s.lastName ? ` ${s.lastName}` : ''}` : 'Unknown Student',
    className: placement.className ?? s?.class?.name ?? null,
    sectionName: placement.sectionName ?? s?.section?.name ?? null,
    rollNumber: placement.rollNumber ?? s?.rollNumber ?? null,
    placementYearLabel: placement.placementYearLabel ?? null,
    feeCategory: inv.feeStructure?.feeCategory?.name ?? inv.feeName,
    receiptNumber: inv.receiptNumber ?? null,
    paymentMode: inv.paymentMode ?? null,
    feeMonth: feeMonth(inv.dueDate),
    dueDate: inv.dueDate,
    feeAmount: fromPaise(feePaise),
    concessionAmount: fromPaise(concessionPaise),
    netAmount: fromPaise(feePaise - concessionPaise),
    academicYearId: yearFields.academicYearId,
    academicYearName: yearFields.academicYearName,
    isArrears: yearFields.isArrears,
    isCarryForward: yearFields.isCarryForward,
    carriedFromYearLabel: yearFields.carriedFromYearLabel
  };
}

async function resolveDay(schoolId, query) {
  const timeZone = await getSchoolTimezone(schoolId);
  const yearCtx = await ensureYearCtx(schoolId, query);
  const todayStr = getAuthoritativeTodayString(timeZone);
  const date = resolveDefaultDayForYear(todayStr, query, yearCtx);
  return { date, yearCtx, ...dayWindow(date, timeZone) };
}

/** One page of the fees paid on the chosen day (default today). */
export async function getDailyCollection(schoolId, query = {}) {
  const { start, end, yearCtx } = await resolveDay(schoolId, query);
  const { invoices, total } = await repo.findDailyCollection(schoolId, start, end, { ...query, yearCtx });

  const placementMap = await loadStudentPlacementMap(
    schoolId,
    invoices.map((inv) => inv.studentId || inv.student?.id)
  );

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));

  return {
    rows: invoices.map((inv) => formatDailyRow(inv, yearCtx, placementMap)),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/** Totals for the whole day under the current filters, plus the payment modes used that day. */
export async function getDailyCollectionSummary(schoolId, query = {}) {
  const { date, start, end, yearCtx } = await resolveDay(schoolId, query);

  const [totals, modes] = await Promise.all([
    repo.findDailyTotals(schoolId, start, end, { ...query, yearCtx }),
    repo.findDailyPaymentModes(schoolId, start, end, { yearCtx })
  ]);

  const feePaise = toPaise(totals.fee);
  const concessionPaise = toPaise(totals.concession);

  let arrearsCount = 0;
  let arrearsNetPaise = 0;
  for (const inv of totals.matchingInvoices || []) {
    const yf = resolveInvoiceYearFields(inv, yearCtx);
    if (yf.isArrears || yf.isCarryForward) {
      arrearsCount += 1;
      const cPaise = (inv.concessions || []).reduce((sum, c) => sum + toPaise(c.amount), 0);
      arrearsNetPaise += Math.max(0, toPaise(inv.amount) - cPaise);
    }
  }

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
    date,
    count: totals.count,
    feeAmount: fromPaise(feePaise),
    concessionAmount: fromPaise(concessionPaise),
    netAmount: fromPaise(feePaise - concessionPaise),
    paymentModes,
    arrearsCollected: {
      count: arrearsCount,
      amount: fromPaise(arrearsNetPaise)
    },
    meta: buildReportYearMeta(yearCtx)
  };
}

// ---------- Student ledger ----------

const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');

export const PARENT_KEYS = [
  'parentname',
  'parentsname',
  'guardianname',
  'guardiansname',
  'fathername',
  'fathersname',
  'mothername',
  'mothersname',
  'father',
  'mother',
  'parent',
  'guardian'
];
const MOBILE_KEYS = [
  'mobile',
  'mobileno',
  'mobilenumber',
  'phone',
  'phoneno',
  'phonenumber',
  'fathermobile',
  'parentmobile',
  'parentphone',
  'contactnumber'
];

/** Looks for the first non-empty value in customData whose key (ignoring case and punctuation) is in `wanted`. */
export function fromCustomData(data, wanted) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  const byKey = new Map();
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const text = String(value).trim();
    if (text) byKey.set(normKey(key), text);
  }

  for (const w of wanted) {
    if (byKey.has(w)) return byKey.get(w);
  }
  return null;
}

const ddmmyyyy = (key) => (key ? key.split('-').reverse().join('-') : '');

/**
 * Everything the ledger PDF needs for one student, as on a given date (default today):
 *   dues     - every fee with its due date, amount, concession and net amount
 *   received - payments made up to that date, one row per receipt
 *   totals   - due, concession, netDue (due - concession), received and balance (netDue - received)
 */
export async function getStudentLedger(schoolId, studentId, query = {}) {
  const timeZone = await getSchoolTimezone(schoolId);
  const yearCtx = await ensureYearCtx(schoolId, query);
  const todayStr = getAuthoritativeTodayString(timeZone);
  const asOn = query.asOn || (yearCtx && !yearCtx.isCurrentYear && yearCtx.targetYear?.endDate && !yearCtx.isUpcomingYear ? yearCtx.targetYear.endDate : todayStr);
  const includePreviousPaid = Boolean(query.includePreviousPaid === true || query.includePreviousPaid === 'true');
  const yearStart = yearCtx?.targetYear?.startDate || null;

  const [student, school, invoices, placementMap] = await Promise.all([
    repo.findStudentForLedger(schoolId, studentId),
    repo.findSchoolForLedger(schoolId),
    repo.findInvoicesForLedger(schoolId, studentId, { yearCtx }),
    loadStudentPlacementMap(schoolId, [studentId])
  ]);
  if (!student) throw new NotFoundError('Student');

  const dueRows = [];
  const receipts = new Map();
  let duePaise = 0;
  let concessionPaise = 0;
  let receivedPaise = 0;
  let previousPendingPaise = 0;
  let arrearsCollectedPaise = 0;

  for (const inv of invoices) {
    const yf = resolveInvoiceYearFields(inv, yearCtx);
    const isEarlier = Boolean(yf.academicYearId && yearCtx?.earlierYearIds?.includes(yf.academicYearId));
    const statusStr = String(inv.status || '');
    const isPaid = statusStr.toLowerCase() === 'paid';
    const isPending = statusStr === 'Pending';
    const isCarriedForward = statusStr === 'CarriedForward';
    const isWrittenOff = statusStr === 'WrittenOff';
    const paidKey = isPaid && inv.paidAt ? dateKeyInZone(inv.paidAt, timeZone) : null;

    let ledgerSection = 'THIS_YEAR';
    if (isEarlier) {
      if (isPending) {
        ledgerSection = 'PREVIOUS_PENDING';
      } else if (isPaid && paidKey && paidKey <= asOn && (!yearStart || paidKey >= yearStart)) {
        ledgerSection = 'ARREARS_COLLECTED';
      } else if (isPaid) {
        // Paid before selected academic year started -> exclude unless explicitly requested
        if (!includePreviousPaid) continue;
        ledgerSection = 'PREVIOUS_PAID_HISTORY';
      } else {
        // Earlier-year CarriedForward or WrittenOff belongs to its own historical year
        continue;
      }
    }

    const grossPaise = toPaise(inv.amount);
    const invConcessionPaise = inv.concessions
      .filter((c) => dateKeyInZone(c.createdAt, timeZone) <= asOn)
      .reduce((sum, c) => sum + toPaise(c.amount), 0);
    const netPaise = Math.max(0, grossPaise - invConcessionPaise);

    // CarriedForward / WrittenOff in selected year are shown as closed out without adding to collectible balance
    if (!isCarriedForward && !isWrittenOff) {
      duePaise += grossPaise;
      concessionPaise += invConcessionPaise;
    }

    if (ledgerSection === 'PREVIOUS_PENDING') {
      previousPendingPaise += netPaise;
    }

    const category = inv.feeStructure?.feeCategory;
    const baseName = category?.name ?? inv.feeName;
    const particulars =
      yf.isCarryForward && yf.carriedFromYearLabel
        ? `${baseName} (Opening balance from ${yf.carriedFromYearLabel})`
        : baseName;

    dueRows.push({
      order: category?.paymentOrder ?? 0,
      dueDate: inv.dueDate || '',
      particulars,
      grossPaise,
      concessionPaise: invConcessionPaise,
      academicYearId: yf.academicYearId,
      academicYearName: yf.academicYearName,
      isPreviousDue: ledgerSection === 'PREVIOUS_PENDING' || yf.isCarryForward,
      isArrears: ledgerSection === 'ARREARS_COLLECTED',
      ledgerSection,
      status: statusStr
    });

    if (!isPaid || !paidKey || paidKey > asOn) continue;

    receivedPaise += netPaise;
    if (ledgerSection === 'ARREARS_COLLECTED') {
      arrearsCollectedPaise += netPaise;
    }

    // One row per receipt: fees paid together on one receipt show as one line
    const mode = String(inv.paymentMode || '').trim() || 'Unknown';
    const groupKey = [inv.receiptNumber || inv.id, mode.toLowerCase(), paidKey].join('|');
    const existing = receipts.get(groupKey);
    if (existing) {
      existing.paise += netPaise;
      if (inv.transactionReference) existing.cheques.add(inv.transactionReference);
      if (yf.academicYearName) existing.years.add(yf.academicYearName);
      if (ledgerSection === 'ARREARS_COLLECTED') existing.hasArrears = true;
    } else {
      receipts.set(groupKey, {
        receiptNumber: inv.receiptNumber || '',
        paymentType: mode,
        dateKey: paidKey,
        cheques: new Set(inv.transactionReference ? [inv.transactionReference] : []),
        years: new Set(yf.academicYearName ? [yf.academicYearName] : []),
        hasArrears: ledgerSection === 'ARREARS_COLLECTED',
        paise: netPaise
      });
    }
  }

  const dues = dueRows
    .sort(
      (a, b) =>
        a.order - b.order ||
        a.dueDate.localeCompare(b.dueDate) ||
        a.particulars.localeCompare(b.particulars, undefined, { numeric: true })
    )
    .map((r) => ({
      particulars: r.particulars,
      dueDate: ddmmyyyy(r.dueDate),
      amount: fromPaise(r.grossPaise),
      concession: fromPaise(r.concessionPaise),
      netAmount: fromPaise(r.grossPaise - r.concessionPaise),
      academicYearId: r.academicYearId,
      academicYearName: r.academicYearName,
      isPreviousDue: r.isPreviousDue,
      isArrears: r.isArrears,
      invoiceStatus: r.status
    }));

  const received = [...receipts.values()]
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.paymentType.localeCompare(b.paymentType))
    .map((r) => ({
      receiptNumber: r.receiptNumber,
      paymentType: r.paymentType,
      chequeNo: [...r.cheques].join(', '),
      date: ddmmyyyy(r.dateKey),
      amount: fromPaise(r.paise),
      academicYearName: [...r.years].sort().join(', ') || yearCtx?.targetYear?.label || null,
      isArrears: r.hasArrears
    }));

  const links = student.parents || [];
  const netDuePaise = duePaise - concessionPaise;
  const placement = resolveStudentPlacement(
    student,
    yearCtx?.targetYear?.id,
    placementMap,
    yearCtx?.isCurrentYear ?? true
  );

  return {
    asOn,
    generatedAt: new Date().toISOString(),
    school: {
      name: school?.name ?? '',
      address: school?.address ?? '',
      phone: school?.phone ?? ''
    },
    student: {
      id: student.id,
      name: `${student.firstName}${student.lastName ? ` ${student.lastName}` : ''}`,
      admissionNumber: student.admissionNumber,
      className: placement.className ?? student.class?.name ?? '',
      sectionName: placement.sectionName ?? student.section?.name ?? '',
      rollNumber: placement.rollNumber ?? student.rollNumber ?? null,
      parentName: fromCustomData(student.customData, PARENT_KEYS) ?? links[0]?.parent?.name ?? '',
      mobile: fromCustomData(student.customData, MOBILE_KEYS) ?? links[0]?.parent?.phone ?? ''
    },
    dues,
    received,
    totals: {
      due: fromPaise(duePaise),
      concession: fromPaise(concessionPaise),
      netDue: fromPaise(netDuePaise),
      received: fromPaise(receivedPaise),
      balance: fromPaise(netDuePaise - receivedPaise),
      previousPending: fromPaise(previousPendingPaise),
      arrearsCollected: fromPaise(arrearsCollectedPaise)
    },
    includePreviousPaid,
    meta: buildReportYearMeta(yearCtx)
  };
}

/**
 * Fee Reports -> Fee Analysis (read-only, tenant scoped).
 * Returns ONE ROW PER (non-cancelled) INVOICE with student, class, fee category, term, concession, and payment details.
 */
const round2 = (n) => Math.round(n * 100) / 100;
const fullName = (s) => `${s?.firstName || ''} ${s?.lastName || ''}`.trim();
const categoryOf = (s) => s?.customData?.studentCategory || s?.customData?.category || s?.class?.category?.name || '';

const analysisStudentSelect = {
  id: true,
  rollNumber: true,
  admissionNumber: true,
  firstName: true,
  lastName: true,
  gender: true,
  status: true,
  customData: true,
  class: { select: { id: true, name: true, category: { select: { name: true } } } },
  section: { select: { id: true, name: true } },
  busStop: { select: { stopName: true } },
  transportRoute: { select: { name: true } }
};

const ANALYSIS_YEAR_SELECT = { select: { id: true, label: true } };

function summarizeReconciliationGroup(rows) {
  let expectedPaise = 0;
  let collectedPaise = 0;
  let carriedForwardPaise = 0;
  let pendingPaise = 0;
  let writtenOffPaise = 0;
  let concessionPaise = 0;
  let lateFeePaise = 0;
  const counts = { total: 0, paid: 0, carriedForward: 0, pending: 0, writtenOff: 0, other: 0 };

  for (const inv of rows) {
    const grossPaise = toPaise(inv.amount);
    const concPaise = (inv.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const netPaise = Math.max(0, grossPaise - concPaise);
    lateFeePaise += toPaise(inv.customData?.lateFee || 0);
    concessionPaise += concPaise;
    expectedPaise += netPaise;
    counts.total += 1;

    if (inv.status === 'Paid') {
      collectedPaise += netPaise;
      counts.paid += 1;
    } else if (inv.status === 'CarriedForward') {
      carriedForwardPaise += netPaise;
      counts.carriedForward += 1;
    } else if (inv.status === 'Pending') {
      pendingPaise += netPaise;
      counts.pending += 1;
    } else if (inv.status === 'WrittenOff') {
      writtenOffPaise += netPaise;
      counts.writtenOff += 1;
    } else {
      counts.other += 1;
    }
  }

  const accountSumPaise = collectedPaise + carriedForwardPaise + pendingPaise + writtenOffPaise;
  const differencePaise = expectedPaise - accountSumPaise;

  return {
    expectedPaise,
    collectedPaise,
    carriedForwardPaise,
    pendingPaise,
    writtenOffPaise,
    concessionPaise,
    lateFeePaise,
    differencePaise,
    balanced: differencePaise === 0,
    counts
  };
}

/** studentId -> { father: {name, phone}, mother: {name, phone} } */
async function loadAnalysisParents(schoolId, studentIds) {
  const map = new Map();
  if (!studentIds.length) return map;
  const links = await prisma.parentStudentLink.findMany({
    where: { schoolId, studentId: { in: studentIds } },
    select: { studentId: true, relationship: true, parent: { select: { name: true, phone: true } } },
    orderBy: { createdAt: 'asc' }
  });
  for (const l of links) {
    const entry = map.get(l.studentId) || {};
    const rel = String(l.relationship || '').toLowerCase();
    if (rel === 'mother') entry.mother = entry.mother || l.parent;
    else if (rel === 'father') entry.father = entry.father || l.parent;
    else entry.other = entry.other || l.parent;
    map.set(l.studentId, entry);
  }
  return map;
}

export async function getFeeAnalysisReport(schoolId, query = {}) {
  const timeZone = await getSchoolTimezone(schoolId);
  const todayStr = getAuthoritativeTodayString(timeZone);
  const yearCtx = await ensureYearCtx(schoolId, query);
  const ownYearFilter = reportInvoiceYearWhere(yearCtx, 'OWN');

  const ownWhere = {
    schoolId,
    studentId: { not: null },
    status: { not: 'Cancelled' }
  };
  if (ownYearFilter && Object.keys(ownYearFilter).length > 0) {
    ownWhere.AND = [ownYearFilter];
  }

  const prevPendingWhere =
    yearCtx?.earlierYearIds?.length > 0 && !yearCtx.isUpcomingYear
      ? {
          schoolId,
          studentId: { not: null },
          status: 'Pending',
          ...earlierYearsWhere(yearCtx.earlierYearIds)
        }
      : null;

  const [invoices, prevPendingInvoices, projected] = await Promise.all([
    prisma.invoice.findMany({
      where: ownWhere,
      select: {
        id: true,
        studentId: true,
        feeName: true,
        amount: true,
        dueDate: true,
        status: true,
        paidAt: true,
        paymentMode: true,
        transactionReference: true,
        receiptNumber: true,
        academicYearId: true,
        carriedFromInvoiceId: true,
        carryForwardBatchId: true,
        customData: true,
        academicYear: ANALYSIS_YEAR_SELECT,
        collectionPeriod: { select: { name: true, displayOrder: true } },
        feeStructure: {
          select: {
            academicYearId: true,
            academicYear: ANALYSIS_YEAR_SELECT,
            feeCategory: { select: { name: true, categoryType: true } }
          }
        },
        concessions: { where: { status: 'Active' }, select: { amount: true } },
        student: { select: analysisStudentSelect }
      },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }]
    }),
    prevPendingWhere
      ? prisma.invoice.findMany({
          where: prevPendingWhere,
          select: {
            id: true,
            studentId: true,
            amount: true,
            dueDate: true,
            concessions: { where: { status: 'Active' }, select: { amount: true } }
          }
        })
      : Promise.resolve([]),
    findProjectedAnalysisStructures(schoolId, yearCtx)
  ]);

  const rowsWithStudent = invoices.filter((i) => i.student);
  const studentIds = [...new Set(rowsWithStudent.map((i) => i.student.id))];
  const [parents, placementMap] = await Promise.all([
    loadAnalysisParents(schoolId, studentIds),
    loadStudentPlacementMap(schoolId, studentIds)
  ]);

  const ownOnly = [];
  const openingOnly = [];
  let ownOverduePaise = 0;
  let openingOverduePaise = 0;

  for (const i of invoices) {
    const concPaise = (i.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const netPaise = Math.max(0, toPaise(i.amount) - concPaise);
    const isCf = isCarryForwardInvoice(i);
    if (isCf) openingOnly.push(i);
    else ownOnly.push(i);

    if (i.status === 'Pending' && i.dueDate && i.dueDate < todayStr) {
      if (isCf) openingOverduePaise += netPaise;
      else ownOverduePaise += netPaise;
    }
  }

  let prevPendingPaise = 0;
  let prevOverduePaise = 0;
  const prevStudents = new Set();
  for (const p of prevPendingInvoices) {
    const concPaise = (p.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const netPaise = Math.max(0, toPaise(p.amount) - concPaise);
    prevPendingPaise += netPaise;
    if (p.dueDate && p.dueDate < todayStr) prevOverduePaise += netPaise;
    if (p.studentId) prevStudents.add(p.studentId);
  }

  const ownGroup = summarizeReconciliationGroup(ownOnly);
  const openingGroup = summarizeReconciliationGroup(openingOnly);

  const reconciliation = yearCtx?.targetYear
    ? {
        academicYear: buildReportYearMeta(yearCtx).academicYear,
        expected: fromPaise(ownGroup.expectedPaise),
        collected: fromPaise(ownGroup.collectedPaise),
        carriedForward: fromPaise(ownGroup.carriedForwardPaise),
        pending: fromPaise(ownGroup.pendingPaise),
        writtenOff: fromPaise(ownGroup.writtenOffPaise),
        lateFeesCollected: fromPaise(ownGroup.lateFeePaise),
        difference: fromPaise(ownGroup.differencePaise + openingGroup.differencePaise),
        balanced: ownGroup.balanced && openingGroup.balanced,
        counts: ownGroup.counts,
        openingBalance: {
          expected: fromPaise(openingGroup.expectedPaise),
          collected: fromPaise(openingGroup.collectedPaise),
          carriedForward: fromPaise(openingGroup.carriedForwardPaise),
          pending: fromPaise(openingGroup.pendingPaise),
          writtenOff: fromPaise(openingGroup.writtenOffPaise),
          difference: fromPaise(openingGroup.differencePaise),
          balanced: openingGroup.balanced,
          counts: openingGroup.counts
        },
        totalOutstanding: fromPaise(ownGroup.pendingPaise + openingGroup.pendingPaise),
        totalCollected: fromPaise(ownGroup.collectedPaise + openingGroup.collectedPaise)
      }
    : null;

  const data = rowsWithStudent.map((i) => {
    const s = i.student;
    const p = parents.get(s.id) || {};
    const father = p.father || p.other || null;
    const concession = (i.concessions || []).reduce((t, c) => t + Number(c.amount || 0), 0);
    const net = Math.max(0, Number(i.amount || 0) - concession);
    const isPaid = i.status === 'Paid';
    const isPending = i.status === 'Pending';
    const yf = resolveInvoiceYearFields(i, yearCtx);
    const placement = resolveStudentPlacement(
      s,
      yf.academicYearId,
      placementMap,
      yearCtx?.isCurrentYear ?? true
    );
    const studentCat =
      s?.customData?.studentCategory ||
      s?.customData?.category ||
      placement.classCategoryName ||
      categoryOf(s);
    return {
      id: i.id,
      studentId: s.id,
      admissionNumber: s.admissionNumber,
      studentName: fullName(s),
      gender: s.gender || '',
      studentStatus: s.status || '',
      studentCategory: studentCat,
      classId: placement.classId || s.class?.id || null,
      className: placement.className || '',
      sectionId: placement.sectionId || s.section?.id || null,
      sectionName: placement.sectionName || '',
      rollNumber: placement.rollNumber ?? s.rollNumber ?? null,
      placementYearLabel: placement.placementYearLabel ?? null,
      fatherName: father?.name || '',
      fatherPhone: father?.phone || '',
      motherName: p.mother?.name || '',
      motherPhone: p.mother?.phone || '',
      busStop: s.busStop?.stopName || '',
      busRoute: s.transportRoute?.name || '',
      feeName: i.feeName,
      feeCategory: i.feeStructure?.feeCategory?.name || i.feeName,
      categoryType: i.feeStructure?.feeCategory?.categoryType || 'Normal',
      term: i.collectionPeriod?.name || '',
      termOrder: i.collectionPeriod?.displayOrder ?? null,
      dueDate: i.dueDate,
      amount: round2(Number(i.amount || 0)),
      concession: round2(concession),
      paid: round2(isPaid ? net : 0),
      balance: round2(isPending ? net : 0),
      invoiceStatus: i.status,
      paidAt: i.paidAt ? i.paidAt.toISOString() : null,
      payMode: i.paymentMode || '',
      receiptNo: i.receiptNumber || '',
      referenceNo: i.transactionReference || '',
      academicYearId: yf.academicYearId,
      academicYearName: yf.academicYearName,
      isCarryForward: yf.isCarryForward,
      carriedFromYearLabel: yf.carriedFromYearLabel
    };
  });

  const summaryByYear = {
    own: {
      expected: fromPaise(ownGroup.expectedPaise),
      concession: fromPaise(ownGroup.concessionPaise),
      collected: fromPaise(ownGroup.collectedPaise),
      pending: fromPaise(ownGroup.pendingPaise),
      overdue: fromPaise(ownOverduePaise),
      carriedForward: fromPaise(ownGroup.carriedForwardPaise),
      writtenOff: fromPaise(ownGroup.writtenOffPaise)
    },
    openingBalance: {
      expected: fromPaise(openingGroup.expectedPaise),
      collected: fromPaise(openingGroup.collectedPaise),
      pending: fromPaise(openingGroup.pendingPaise),
      overdue: fromPaise(openingOverduePaise),
      writtenOff: fromPaise(openingGroup.writtenOffPaise)
    },
    previousYearDues: {
      count: prevPendingInvoices.length,
      studentCount: prevStudents.size,
      pendingAmount: fromPaise(prevPendingPaise),
      overdueAmount: fromPaise(prevOverduePaise)
    },
    overdueSplit: {
      thisYear: fromPaise(ownOverduePaise),
      previousYears: fromPaise(prevOverduePaise + openingOverduePaise)
    }
  };

  return {
    data,
    meta: buildReportYearMeta(yearCtx),
    summaryByYear,
    reconciliation,
    projected
  };
}
