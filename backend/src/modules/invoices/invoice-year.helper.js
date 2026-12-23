import { prisma } from '../../database/prisma.client.js';

export const TERMINAL_NON_PAYABLE_STATUSES = ['Cancelled', 'CarriedForward', 'WrittenOff'];
export const CARRY_FORWARD_SOURCE = 'CARRY_FORWARD';
export const CARRY_FORWARD_SENTINEL_TARGET_ID = '00000000-0000-0000-0000-000000000000';
export const ARREAR_CATEGORY_NAME = 'Previous Year Dues';
export const ARREAR_CATEGORY_TYPE = 'Arrear';
const IMPOSSIBLE_UUID = CARRY_FORWARD_SENTINEL_TARGET_ID;

/**
 * Prisma where filter excluding system carry-forward FeeStructures while keeping
 * ordinary structures (including legacy rows where feeCategoryId IS NULL).
 */
export function nonCarryForwardStructureWhere() {
  return {
    OR: [
      { feeCategoryId: null },
      { feeCategory: { is: { categoryType: { not: ARREAR_CATEGORY_TYPE } } } }
    ]
  };
}

/**
 * Checks whether a FeeStructure (or serialized structure) is a system-created
 * carry-forward opening balance structure that must remain invisible to ordinary billing/sync/Fee Entry.
 */
export function isCarryForwardStructure(structure) {
  if (!structure) return false;
  if (structure?.customData?.source === CARRY_FORWARD_SOURCE) return true;
  if (
    Array.isArray(structure?.targetIds) &&
    structure.targetIds.includes(CARRY_FORWARD_SENTINEL_TARGET_ID)
  ) {
    return true;
  }
  if (
    structure?.feeCategory?.name === ARREAR_CATEGORY_NAME &&
    structure?.feeCategory?.categoryType === ARREAR_CATEGORY_TYPE
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether an Invoice is a carry-forward opening balance invoice.
 */
export function isCarryForwardInvoice(inv) {
  if (!inv) return false;
  if (inv.carriedFromInvoiceId) return true;
  if (inv?.customData?.source === CARRY_FORWARD_SOURCE) return true;
  return isCarryForwardStructure(inv?.feeStructure);
}

/**
 * Loads all AcademicYear rows of a tenant ordered chronologically and exposes fast lookup helpers.
 */
export async function loadSchoolYearMeta(schoolId, tx = prisma) {
  if (!schoolId || !tx?.academicYear?.findMany) {
    return {
      years: [],
      byId: new Map(),
      currentYear: null,
      earlierYearsFor: () => []
    };
  }

  const years = await tx.academicYear.findMany({
    where: { schoolId },
    orderBy: [{ startDate: 'asc' }, { label: 'asc' }],
    select: {
      id: true,
      label: true,
      status: true,
      isCurrent: true,
      startDate: true,
      endDate: true
    }
  });

  const byId = new Map(years.map((y) => [y.id, y]));
  const currentYear = years.find((y) => y.isCurrent) || null;

  const isEarlier = (candidate, reference) => {
    if (!candidate || !reference || candidate.id === reference.id) return false;
    if (candidate.startDate && reference.startDate && candidate.startDate !== reference.startDate) {
      return candidate.startDate < reference.startDate;
    }
    return String(candidate.label || '') < String(reference.label || '');
  };

  const earlierYearsFor = (reference) => {
    if (!reference) return [];
    return years.filter((y) => isEarlier(y, reference));
  };

  return { years, byId, currentYear, earlierYearsFor, isEarlier };
}

/**
 * Shared Prisma `where` clause enforcing effective invoice year:
 *   COALESCE(invoice.academicYearId, feeStructure.academicYearId)
 *
 * Rules (Section 3.1 & Section 4):
 * - If school has `yearScopingEnabled = false` and no explicit header override while viewing current year, returns `{}`.
 * - For `yearScope.isCurrent = true`: matches invoices in `yearScope.id` OR unresolved rows (both NULL) treated as current year.
 * - For non-current years (past/upcoming): matches ONLY invoices whose effective year is `yearScope.id`. Never leaks unresolved rows to all years.
 */
export function invoiceYearWhere(yearScope, options = {}) {
  if (!yearScope) return {};
  const { scopingEnabled = true, rawHeader = null } = options || {};
  if (scopingEnabled === false && yearScope.isCurrent && !rawHeader) {
    return {};
  }

  const branches = [
    { academicYearId: yearScope.id },
    { academicYearId: null, feeStructure: { academicYearId: yearScope.id } }
  ];

  if (yearScope.isCurrent) {
    branches.push({ academicYearId: null, feeStructure: { academicYearId: null } });
  }

  return { OR: branches };
}

/**
 * Prisma `where` clause matching invoices whose effective year belongs to any of `earlierYearIds`.
 */
export function earlierYearsWhere(earlierYearIds = []) {
  const ids = Array.isArray(earlierYearIds) ? earlierYearIds.filter(Boolean) : [];
  if (ids.length === 0) {
    return { id: IMPOSSIBLE_UUID };
  }
  return {
    OR: [
      { academicYearId: { in: ids } },
      { academicYearId: null, feeStructure: { academicYearId: { in: ids } } }
    ]
  };
}

export function carryForwardInvoiceWhere() {
  return {
    OR: [
      { carriedFromInvoiceId: { not: null } },
      { customData: { path: ['source'], equals: CARRY_FORWARD_SOURCE } }
    ]
  };
}

/**
 * Classifies an AcademicYear using its real status AND dates relative to `currentYear`
 * (never list order), so an upcoming year whose status happens to be ACTIVE is still UPCOMING.
 */
export function classifyAcademicYear(year, currentYear = null, todayStr = new Date().toISOString().slice(0, 10)) {
  if (!year) return 'CURRENT';
  if (year.isCurrent) return 'CURRENT';
  if (year.status === 'CLOSED') return 'CLOSED';
  if (year.status === 'UPCOMING') return 'UPCOMING';
  if (currentYear) {
    if (year.startDate && currentYear.startDate && year.startDate !== currentYear.startDate) {
      return year.startDate > currentYear.startDate ? 'UPCOMING' : 'PAST';
    }
    const cmp = String(year.label || '').localeCompare(String(currentYear.label || ''));
    if (cmp !== 0) return cmp > 0 ? 'UPCOMING' : 'PAST';
  }
  if (year.startDate && year.startDate > todayStr) return 'UPCOMING';
  return 'PAST';
}

export function isUpcomingAcademicYear(year, currentYear = null) {
  return classifyAcademicYear(year, currentYear) === 'UPCOMING';
}

/**
 * Resolves the effective academic year of a single invoice record:
 * COALESCE(inv.academicYearId, inv.feeStructure?.academicYearId),
 * falling back to `currentYear` when unresolved (and tagging `yearResolution`).
 */
export function resolveEffectiveInvoiceYear(inv, yearMeta = {}, referenceYear = null) {
  const { byId = new Map(), currentYear = null, isEarlier } = yearMeta || {};
  const explicitId = inv?.academicYearId || null;
  const structureId = inv?.feeStructure?.academicYearId || null;
  const effectiveId = explicitId || structureId || null;

  let resolvedYear = effectiveId ? byId.get(effectiveId) || null : null;
  let yearResolution = explicitId ? 'EXPLICIT' : structureId ? 'STRUCTURE' : 'UNRESOLVED';

  if (!resolvedYear && !effectiveId && currentYear) {
    resolvedYear = currentYear;
    yearResolution = 'UNRESOLVED_CURRENT';
  }

  const compareTarget = referenceYear || currentYear;
  const earlierCheck =
    typeof isEarlier === 'function'
      ? isEarlier(resolvedYear, compareTarget)
      : Boolean(
        resolvedYear &&
        compareTarget &&
        resolvedYear.id !== compareTarget.id &&
        ((resolvedYear.startDate && compareTarget.startDate && resolvedYear.startDate < compareTarget.startDate) ||
          String(resolvedYear.label || '') < String(compareTarget.label || ''))
      );

  const isCF = isCarryForwardInvoice(inv);
  const carriedFromYearId = inv?.customData?.carriedFromYearId || inv?.carriedFromInvoice?.academicYearId || null;
  const carriedFromYearLabel =
    inv?.customData?.carriedFromYearLabel ||
    (carriedFromYearId ? byId.get(carriedFromYearId)?.label : null) ||
    inv?.feeStructure?.customData?.fromYearLabel ||
    null;

  // A carried-forward fee belongs to the year it originally came from, not the year it was moved into.
  // Unknown origin keeps the safe default (treated as an earlier year).
  const originYear = isCF && carriedFromYearId ? byId.get(carriedFromYearId) || null : null;
  const isSameYearCarry = Boolean(originYear && compareTarget && originYear.id === compareTarget.id);
  let isPreviousYearFee = earlierCheck;
  if (isCF) {
    isPreviousYearFee = originYear && compareTarget && typeof isEarlier === 'function'
      ? isEarlier(originYear, compareTarget)
      : !isSameYearCarry;
  }

  return {
    academicYearId: resolvedYear?.id || effectiveId || null,
    academicYearName: resolvedYear?.label || null,
    academicYearStatus: resolvedYear?.status || null,
    academicYearIsCurrent: resolvedYear ? Boolean(resolvedYear.isCurrent) : false,
    academicYearStartDate: resolvedYear?.startDate || null,
    yearResolution,
    carriedFromYearId,
    carriedFromYearLabel,
    isSameYearCarry,
    isPreviousYearFee,
    isPreviousDue: inv?.status === 'Pending' && isPreviousYearFee
  };
}

/**
 * Counts invoices for a school whose effective year is NULL on both Invoice and FeeStructure.
 * Unresolved invoices are never treated as "all years"; callers report this count and treat them as current-year.
 */
export async function countUnresolvedInvoices(schoolId, tx = prisma) {
  if (!schoolId || !tx?.invoice?.count) return 0;
  return tx.invoice.count({
    where: {
      schoolId,
      academicYearId: null,
      feeStructure: { academicYearId: null },
      status: { not: 'Cancelled' }
    }
  });
}

/**
 * Ensures the per-school system FeeCategory ("Previous Year Dues", categoryType = "Arrear") exists idempotently.
 */
export async function ensureArrearCategory(schoolId, tx = prisma) {
  const existing = await tx.feeCategory.findFirst({
    where: { schoolId, name: ARREAR_CATEGORY_NAME }
  });
  if (existing) {
    if (existing.categoryType !== ARREAR_CATEGORY_TYPE) {
      return tx.feeCategory.update({
        where: { schoolId_id: { schoolId, id: existing.id } },
        data: { categoryType: ARREAR_CATEGORY_TYPE }
      });
    }
    return existing;
  }

  return tx.feeCategory.create({
    data: {
      schoolId,
      name: ARREAR_CATEGORY_NAME,
      categoryType: ARREAR_CATEGORY_TYPE,
      paymentOrder: 0,
      shortCode: 'ARREAR'
    }
  });
}
