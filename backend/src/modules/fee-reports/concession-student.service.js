import * as repo from './concession-student.repository.js';
import { getSchoolTimezone, dayWindow, fromCustomData, PARENT_KEYS } from './fee-report.service.js';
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

async function resolveRange(schoolId, query) {
  if (!query.fromDate && !query.toDate) return { start: null, end: null };
  const timeZone = await getSchoolTimezone(schoolId);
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

const fullName = (s) => `${s.firstName}${s.lastName ? ` ${s.lastName}` : ''}`;

/** Students with a matching active concession, and the concession total of each (in paise). */
async function loadGroups(schoolId, query) {
  const yearCtx = await ensureYearCtx(schoolId, query);
  const range = await resolveRange(schoolId, query);
  const groups = await repo.findConcessionGroups(schoolId, range, { ...query, yearCtx });
  const paise = new Map(groups.map((g) => [g.studentId, toPaise(g._sum.amount ?? 0)]));
  return { yearCtx, range, ids: groups.map((g) => g.studentId), paise };
}

/** Student count and total concession for everything that matches (both reports use this). */
export async function getStudentConcessionSummary(schoolId, query = {}) {
  const { yearCtx, paise } = await loadGroups(schoolId, query);
  let total = 0;
  for (const p of paise.values()) total += p;
  return { count: paise.size, amount: fromPaise(total), meta: buildReportYearMeta(yearCtx) };
}

export async function getStudentConcessionReport(schoolId, query = {}) {
  const { yearCtx, range, ids, paise } = await loadGroups(schoolId, query);
  const students = await repo.findStudentsPage(schoolId, ids, query);
  const studentIds = students.map((s) => s.id);
  const [concessions, placementMap] =
    studentIds.length > 0
      ? await Promise.all([
          repo.findConcessionsForStudents(schoolId, studentIds, range, { ...query, yearCtx }),
          loadStudentPlacementMap(schoolId, studentIds)
        ])
      : [[], new Map()];

  const names = new Map();
  for (const c of concessions) {
    const entry = names.get(c.studentId) || { fees: new Set(), kinds: new Set(), years: new Set() };
    const fee = c.invoice?.feeStructure?.feeCategory?.name ?? c.invoice?.feeName;
    if (fee) entry.fees.add(fee);
    if (c.concessionCategory?.name) entry.kinds.add(c.concessionCategory.name);
    const yf = resolveInvoiceYearFields(c.invoice, yearCtx);
    if (yf.academicYearName) entry.years.add(yf.academicYearName);
    names.set(c.studentId, entry);
  }
  const join = (set) => [...(set || [])].sort((a, b) => a.localeCompare(b)).join(', ');

  const targetYearId = yearCtx?.targetYear?.id || null;
  const rows = students.map((s) => {
    const placement = resolveStudentPlacement(s, targetYearId, placementMap, yearCtx?.isCurrentYear ?? true);
    return {
      id: s.id,
      admissionNumber: s.admissionNumber,
      studentName: fullName(s),
      className: placement.className ?? s.class?.name ?? null,
      sectionName: placement.sectionName ?? s.section?.name ?? null,
      rollNumber: placement.rollNumber ?? s.rollNumber ?? null,
      placementYearLabel: placement.placementYearLabel ?? null,
      academicYearId: targetYearId,
      academicYearName: join(names.get(s.id)?.years) || yearCtx?.targetYear?.label || null,
      feeCategories: join(names.get(s.id)?.fees),
      concessionCategories: join(names.get(s.id)?.kinds),
      amount: fromPaise(paise.get(s.id) || 0)
    };
  });

  return { rows, pagination: paging(query, ids.length) };
}

/**
 * One row per student: every fee by category (the student's full fees, not only the concessioned
 * ones), the concession percentage in each category, then the total fee, the concession given
 * and what is left to pay.
 */
export async function getConsolidatedConcessionReport(schoolId, query = {}) {
  const { yearCtx, range, ids, paise } = await loadGroups(schoolId, query);
  const students = await repo.findStudentsPage(schoolId, ids, query);
  const studentIds = students.map((s) => s.id);

  const [invoices, concessions, placementMap] =
    studentIds.length > 0
      ? await Promise.all([
          repo.findInvoicesForStudents(schoolId, studentIds, { ...query, yearCtx }),
          repo.findConcessionsForStudents(schoolId, studentIds, range, { ...query, yearCtx }),
          loadStudentPlacementMap(schoolId, studentIds)
        ])
      : [[], [], new Map()];

  // Full fees of each student, by fee category (in paise)
  const feesByStudent = new Map();
  for (const inv of invoices) {
    const bucket = feesByStudent.get(inv.studentId) || new Map();
    const key = inv.feeStructure?.feeCategoryId || 'other';
    bucket.set(key, (bucket.get(key) || 0) + toPaise(inv.amount));
    feesByStudent.set(inv.studentId, bucket);
  }

  // Concession given to each student, by fee category (in paise)
  const concessionsByStudent = new Map();
  const yearsByStudent = new Map();
  for (const c of concessions) {
    const bucket = concessionsByStudent.get(c.studentId) || new Map();
    const key = c.invoice?.feeStructure?.feeCategoryId || 'other';
    bucket.set(key, (bucket.get(key) || 0) + toPaise(c.amount));
    concessionsByStudent.set(c.studentId, bucket);
    const yf = resolveInvoiceYearFields(c.invoice, yearCtx);
    if (yf.academicYearName) {
      if (!yearsByStudent.has(c.studentId)) yearsByStudent.set(c.studentId, new Set());
      yearsByStudent.get(c.studentId).add(yf.academicYearName);
    }
  }

  const targetYearId = yearCtx?.targetYear?.id || null;
  const rows = students.map((s) => {
    const feePaise = feesByStudent.get(s.id) || new Map();
    const givenPaise = concessionsByStudent.get(s.id) || new Map();

    const fees = {};
    const concessionByCategory = {};
    const percents = {};
    let totalPaise = 0;

    for (const [key, p] of feePaise) {
      fees[key] = fromPaise(p);
      totalPaise += p;

      const given = givenPaise.get(key) || 0;
      concessionByCategory[key] = fromPaise(given);
      percents[key] = p > 0 ? Math.round((given / p) * 10000) / 100 : 0;
    }

    const concessionPaise = paise.get(s.id) || 0;
    const parents = s.parents || [];
    const placement = resolveStudentPlacement(s, targetYearId, placementMap, yearCtx?.isCurrentYear ?? true);
    const yrSet = yearsByStudent.get(s.id);

    return {
      id: s.id,
      admissionNumber: s.admissionNumber,
      studentName: fullName(s),
      className: placement.className ?? s.class?.name ?? null,
      sectionName: placement.sectionName ?? s.section?.name ?? null,
      rollNumber: placement.rollNumber ?? s.rollNumber ?? null,
      placementYearLabel: placement.placementYearLabel ?? null,
      academicYearId: targetYearId,
      academicYearName: yrSet ? [...yrSet].sort().join(', ') : yearCtx?.targetYear?.label || null,
      parentName: fromCustomData(s.customData, PARENT_KEYS) ?? parents[0]?.parent?.name ?? '',
      fees,
      concessionByCategory,
      percents,
      totalFee: fromPaise(totalPaise),
      concessionAmount: fromPaise(concessionPaise),
      concessionPercent: totalPaise > 0 ? Math.round((concessionPaise / totalPaise) * 10000) / 100 : 0,
      netAmount: fromPaise(totalPaise - concessionPaise)
    };
  });

  return { rows, pagination: paging(query, ids.length) };
}