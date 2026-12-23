import { prisma } from '../../database/prisma.client.js';
import { NotFoundError } from '../../utils/app-error.js';
import {
  invoiceYearWhere,
  earlierYearsWhere,
  carryForwardInvoiceWhere,
  loadSchoolYearMeta,
  resolveEffectiveInvoiceYear,
  isCarryForwardInvoice,
  countUnresolvedInvoices,
  classifyAcademicYear,
  isUpcomingAcademicYear
} from '../invoices/invoice-year.helper.js';
import {
  resolveRequestFeeYear,
  yearStructureWhere
} from '../fees/fee-year.helper.js';

export {
  invoiceYearWhere,
  earlierYearsWhere,
  carryForwardInvoiceWhere,
  loadSchoolYearMeta,
  resolveEffectiveInvoiceYear,
  isCarryForwardInvoice,
  countUnresolvedInvoices,
  classifyAcademicYear,
  isUpcomingAcademicYear,
  yearStructureWhere
};

/**
 * Resolves the authoritative academic-year context for any Fee Report request.
 * Never mixes Invoice-based and Structure-based year filters:
 *  - Use `reportInvoiceYearWhere` for Invoice / Concession / Cancellation / Transport invoice queries.
 *  - Use `reportStructureYearWhere` ONLY for FeeStructure-based Projected queries.
 */
export async function resolveReportYearContext(reqOrSchoolId, query = {}, yearOptions = null) {
  const isReq = Boolean(reqOrSchoolId && typeof reqOrSchoolId === 'object' && reqOrSchoolId.tenant);
  const schoolId = isReq ? reqOrSchoolId.tenant.schoolId : reqOrSchoolId;
  const effectiveQuery = isReq ? reqOrSchoolId.query || {} : query || {};
  const resolvedFeeYear = isReq ? await resolveRequestFeeYear(reqOrSchoolId) : yearOptions;

  const [yearMeta, unresolvedYearCount] = await Promise.all([
    loadSchoolYearMeta(schoolId),
    countUnresolvedInvoices(schoolId)
  ]);

  let targetYear = null;
  if (effectiveQuery.academicYearId) {
    targetYear = yearMeta.byId.get(effectiveQuery.academicYearId) || null;
    if (!targetYear) throw new NotFoundError('AcademicYear');
  } else if (resolvedFeeYear?.yearScope) {
    targetYear = yearMeta.byId.get(resolvedFeeYear.yearScope.id) || resolvedFeeYear.yearScope;
  } else {
    targetYear = yearMeta.currentYear;
  }

  const rawHeader = effectiveQuery.academicYearId || resolvedFeeYear?.rawHeader || null;
  const scopingEnabled = effectiveQuery.academicYearId ? true : resolvedFeeYear?.scopingEnabled !== false;
  const scopingActive = Boolean(targetYear && (scopingEnabled || rawHeader));

  const yearClassification = classifyAcademicYear(targetYear, yearMeta.currentYear);
  const isCurrentYear = yearClassification === 'CURRENT';
  const isUpcomingYear = yearClassification === 'UPCOMING';
  const isPastOrClosedYear = yearClassification === 'PAST' || yearClassification === 'CLOSED';
  const earlierYears = targetYear ? yearMeta.earlierYearsFor(targetYear) : [];

  return {
    schoolId,
    yearMeta,
    targetYear,
    currentYear: yearMeta.currentYear,
    earlierYears,
    earlierYearIds: earlierYears.map((y) => y.id),
    yearClassification,
    isCurrentYear,
    isUpcomingYear,
    isPastOrClosedYear,
    scopingEnabled,
    rawHeader,
    scopingActive,
    unresolvedYearCount
  };
}

/**
 * Invoice-family Prisma `where` clause for Fee Reports.
 * Never apply this to FeeStructure queries.
 */
export function reportInvoiceYearWhere(ctx, mode = 'OWN') {
  if (!ctx?.scopingActive || !ctx?.targetYear) return {};

  const opts = { scopingEnabled: true, rawHeader: ctx.rawHeader };
  const ownYearFilter = invoiceYearWhere(ctx.targetYear, opts);

  if (mode === 'CASHBOOK') {
    // Current year cash-book includes all payments made on the date (including arrears payments of earlier years).
    // Non-current year cash-book restricts strictly to that year's effective invoices (incl. its opening balance).
    return ctx.isCurrentYear ? {} : ownYearFilter;
  }

  if (mode === 'OWN') {
    return ownYearFilter;
  }

  if (mode === 'PREVIOUS_YEARS') {
    const branches = [];
    if (ctx.earlierYearIds.length > 0) {
      branches.push(earlierYearsWhere(ctx.earlierYearIds));
    }
    if (ctx.isCurrentYear || ctx.isUpcomingYear) {
      branches.push(carryForwardInvoiceWhere());
    }
    return branches.length === 0 ? { id: '__never__' } : branches.length === 1 ? branches[0] : { OR: branches };
  }

  if (mode === 'OWN_PLUS_PREV_PENDING') {
    if (ctx.isUpcomingYear) return ownYearFilter;
    const branches = [ownYearFilter];
    if (ctx.earlierYearIds.length > 0) {
      branches.push({ AND: [{ status: 'Pending' }, earlierYearsWhere(ctx.earlierYearIds)] });
    }
    if (ctx.isCurrentYear) {
      branches.push({ AND: [{ status: 'Pending' }, carryForwardInvoiceWhere()] });
    }
    return branches.length === 1 ? branches[0] : { OR: branches };
  }

  if (mode === 'LEDGER') {
    const branches = [ownYearFilter];
    if (ctx.earlierYearIds.length > 0 && !ctx.isUpcomingYear) {
      branches.push(earlierYearsWhere(ctx.earlierYearIds));
    }
    return branches.length === 1 ? branches[0] : { OR: branches };
  }

  return ownYearFilter;
}

/**
 * Structure-family Prisma `where` clause ONLY for FeeStructure queries (Projected upcoming totals).
 * Never apply this to Invoice / Concession / Cancellation queries.
 */
export function reportStructureYearWhere(ctx) {
  if (!ctx?.scopingActive || !ctx?.targetYear) return {};
  return yearStructureWhere(ctx.targetYear, { scopingEnabled: true, rawHeader: ctx.rawHeader });
}

/**
 * Batch-loads confirmed (non-draft) StudentAcademicYearEnrollment records for the requested students
 * ordered newest-first so reports resolve year-accurate class/section/roll without N+1 queries.
 */
export async function loadStudentPlacementMap(schoolId, studentIds = [], tx = prisma) {
  const byStudent = new Map();
  const uniqueIds = [...new Set((studentIds || []).filter(Boolean))];
  if (!schoolId || uniqueIds.length === 0 || !tx?.studentAcademicYearEnrollment?.findMany) {
    return byStudent;
  }

  const rows = await tx.studentAcademicYearEnrollment.findMany({
    where: { schoolId, studentId: { in: uniqueIds }, isDraft: false },
    orderBy: [{ academicYear: { startDate: 'desc' } }, { createdAt: 'desc' }],
    select: {
      studentId: true,
      academicYearId: true,
      rollNumber: true,
      status: true,
      class: { select: { id: true, name: true, gradeLevel: true, category: { select: { name: true } } } },
      section: { select: { id: true, name: true } },
      academicYear: { select: { id: true, label: true, startDate: true } }
    }
  });

  for (const r of rows) {
    if (!byStudent.has(r.studentId)) byStudent.set(r.studentId, []);
    byStudent.get(r.studentId).push(r);
  }
  return byStudent;
}

/**
 * Resolves class, section, and rollNumber for a student as of `effectiveYearId`,
 * falling back to the student's most recent confirmed enrolment (labelled with its year) for left students,
 * or student's master record only when no enrollment exists / viewing current year.
 */
export function resolveStudentPlacement(student, effectiveYearId, placementMap, isCurrentYear = true) {
  const empty = {
    classId: student?.class?.id || null,
    className: student?.class?.name || null,
    gradeLevel: student?.class?.gradeLevel ?? null,
    classCategoryName: student?.class?.category?.name || null,
    sectionId: student?.section?.id || null,
    sectionName: student?.section?.name || null,
    rollNumber: student?.rollNumber || null,
    placementYearLabel: null,
    isFallbackEnrollment: false
  };

  if (!student?.id) return empty;
  const list = placementMap?.get(student.id) || [];
  if (list.length === 0) return empty;

  const exact = effectiveYearId ? list.find((e) => e.academicYearId === effectiveYearId) : null;
  if (exact) {
    return {
      classId: exact.class?.id || null,
      className: exact.class?.name || null,
      gradeLevel: exact.class?.gradeLevel ?? null,
      classCategoryName: exact.class?.category?.name || null,
      sectionId: exact.section?.id || null,
      sectionName: exact.section?.name || null,
      rollNumber: exact.rollNumber || student.rollNumber || null,
      placementYearLabel: exact.academicYear?.label || null,
      isFallbackEnrollment: false
    };
  }

  // Fallback to most recent confirmed enrolment when student left or no row exists for target year
  const latest = list[0];
  if (!isCurrentYear || student.status !== 'Active') {
    return {
      classId: latest.class?.id || empty.classId,
      className: latest.class?.name || empty.className,
      gradeLevel: latest.class?.gradeLevel ?? empty.gradeLevel,
      classCategoryName: latest.class?.category?.name || empty.classCategoryName,
      sectionId: latest.section?.id || empty.sectionId,
      sectionName: latest.section?.name || empty.sectionName,
      rollNumber: latest.rollNumber || empty.rollNumber,
      placementYearLabel: latest.academicYear?.label || null,
      isFallbackEnrollment: true
    };
  }

  return empty;
}

/**
 * Year-aware student class/section Prisma filter:
 * - For Current year (or scoping disabled): matches live student.classId/sectionId OR enrollment in targetYear.
 * - For Non-current year: matches confirmed StudentAcademicYearEnrollment in targetYear (never live mirror).
 */
export function buildReportStudentClassFilter(ctx, { classId, sectionId } = {}) {
  if (!classId && !sectionId) return null;

  if (!ctx?.scopingActive || !ctx?.targetYear || ctx.isCurrentYear) {
    const f = {};
    if (classId) f.classId = classId;
    if (sectionId) f.sectionId = sectionId;
    return f;
  }

  return {
    academicYearEnrollments: {
      some: {
        schoolId: ctx.schoolId,
        academicYearId: ctx.targetYear.id,
        isDraft: false,
        ...(classId ? { classId } : {}),
        ...(sectionId ? { sectionId } : {})
      }
    }
  };
}

/**
 * Effective year label metadata for any invoice row.
 */
export function resolveInvoiceYearFields(inv, ctx) {
  const info = resolveEffectiveInvoiceYear(inv, ctx?.yearMeta, ctx?.targetYear);
  const effectiveYear = info.academicYearId ? ctx?.yearMeta?.byId?.get(info.academicYearId) : null;
  const isCarryForward = isCarryForwardInvoice(inv);
  const isArrears = Boolean(
    info.academicYearId &&
      ctx?.targetYear &&
      info.academicYearId !== ctx.targetYear.id &&
      ctx.earlierYearIds.includes(info.academicYearId)
  );
  return {
    academicYearId: info.academicYearId,
    academicYearName: info.academicYearName || ctx?.targetYear?.label || null,
    academicYearStartDate: effectiveYear?.startDate || info.academicYearStartDate || null,
    isPreviousDue: info.isPreviousDue,
    isCarryForward,
    carriedFromYearLabel: info.carriedFromYearLabel || null,
    isArrears
  };
}

/**
 * Default [from, to] YYYY-MM-DD window for a selected academic year (bounded to today if current/overlapping),
 * or null if current year.
 */
export function yearDefaultDateRange(ctx, todayStr) {
  if (!ctx?.targetYear || ctx.isCurrentYear) return null;
  const start = ctx.targetYear.startDate || null;
  const endRaw = ctx.targetYear.endDate || null;
  const end = endRaw && todayStr && endRaw > todayStr ? todayStr : endRaw;
  return { fromDate: start, toDate: end };
}

export function buildReportYearMeta(ctx) {
  return {
    academicYear: ctx?.targetYear
      ? {
          id: ctx.targetYear.id,
          label: ctx.targetYear.label,
          status: ctx.targetYear.status,
          isCurrent: Boolean(ctx.targetYear.isCurrent),
          startDate: ctx.targetYear.startDate,
          endDate: ctx.targetYear.endDate,
          classification: ctx.yearClassification
        }
      : null,
    currentYear: ctx?.currentYear
      ? { id: ctx.currentYear.id, label: ctx.currentYear.label }
      : null,
    scopingActive: Boolean(ctx?.scopingActive),
    isUpcomingYear: Boolean(ctx?.isUpcomingYear),
    isPastOrClosedYear: Boolean(ctx?.isPastOrClosedYear),
    unresolvedYearCount: Number(ctx?.unresolvedYearCount || 0)
  };
}
