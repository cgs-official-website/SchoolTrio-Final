import { prisma } from '../../database/prisma.client.js';
import { ConflictError } from '../../utils/app-error.js';
import {
  resolveYearScopeFromRequest,
  assertAcademicYearWritable
} from '../academic-years/year-setup.helper.js';

/**
 * Year scoping filter for FeeStructure / FeeCollectionPeriod queries.
 *
 * Fee Management creation paths (createFeeEntry, createFeeStructure, createCollectionPeriod,
 * and fee-year-setup publish) always stamp academicYearId. The `academicYearId: null` branch
 * for currentYear is retained strictly as a defensive fallback for records created outside
 * Fee Management (for example Transport billing in transport.billing.js) and rows belonging to
 * schools without an active AcademicYear row; it never exposes NULL rows to upcoming/closed years.
 * When global yearScopingEnabled === false AND viewing current year without an explicit
 * X-Academic-Year override, behaves identically to pre-scoping queries ({}).
 */
export function yearStructureWhere(yearScope, options = {}) {
  if (!yearScope) return {};
  const { scopingEnabled = true, rawHeader = null } = options || {};
  if (scopingEnabled === false && yearScope.isCurrent && !rawHeader) {
    return {};
  }
  if (yearScope.isCurrent) {
    return {
      OR: [
        { academicYearId: yearScope.id },
        { academicYearId: null }
      ]
    };
  }
  return { academicYearId: yearScope.id };
}

/**
 * Strict year filter used exclusively for carry-forward SOURCE extraction:
 * - Current year source: academicYearId = sourceYear.id OR NULL
 * - Any other source year: academicYearId = sourceYear.id only
 */
export function sourceYearStructureWhere(sourceYearScope) {
  if (!sourceYearScope) return { academicYearId: '__none__' };
  if (sourceYearScope.isCurrent) {
    return {
      OR: [
        { academicYearId: sourceYearScope.id },
        { academicYearId: null }
      ]
    };
  }
  return { academicYearId: sourceYearScope.id };
}

/**
 * Resolves the authoritative current AcademicYear record for a school.
 * Gracefully returns null if prisma.academicYear is unavailable (e.g. isolated unit test mocks).
 */
export async function resolveCurrentYear(schoolId, tx = prisma) {
  if (!schoolId || !tx?.academicYear?.findFirst) return null;
  return tx.academicYear.findFirst({
    where: { schoolId, isCurrent: true },
    select: { id: true, label: true, status: true, isCurrent: true, startDate: true, endDate: true }
  });
}

/**
 * Filter applied whenever generating invoices for active students (Sync, student create/update/admit).
 * Ensures published upcoming-year FeeStructures NEVER leak into current-year billing.
 */
export function currentYearBillingWhere(currentYearId) {
  if (currentYearId) {
    return {
      OR: [
        { academicYearId: currentYearId },
        { academicYearId: null }
      ]
    };
  }
  return { academicYearId: null };
}

/**
 * Refuses invoice generation when the target FeeStructure belongs to a non-current academic year.
 */
export async function assertStructureBillableForCurrentYear(schoolId, structure, tx = prisma) {
  if (!structure?.academicYearId) return;
  const currentYear = await resolveCurrentYear(schoolId, tx);
  if (currentYear && structure.academicYearId === currentYear.id) return;

  let yearLabel = null;
  if (tx?.academicYear?.findFirst) {
    const targetYear = await tx.academicYear.findFirst({
      where: { schoolId, id: structure.academicYearId },
      select: { label: true }
    });
    yearLabel = targetYear?.label || null;
  }
  throw new ConflictError(
    `Invoices for ${yearLabel || 'a non-current academic year'} can be generated after this year is made current.`
  );
}

/**
 * Extracts yearScope and scoping flags from an Express request carrying academicYearContext.
 */
export async function resolveRequestFeeYear(req, tx = prisma) {
  if (!req?.tenant?.schoolId) {
    return { yearScope: null, scopingEnabled: true, rawHeader: null };
  }
  const yearScope = await resolveYearScopeFromRequest(req, tx);
  const rawHeader = req.rawAcademicYearHeader
    || (req.headers?.['x-academic-year'] ? String(req.headers['x-academic-year']).trim() : null);
  return {
    yearScope,
    scopingEnabled: req.academicYearScoped !== false,
    rawHeader
  };
}

/**
 * Blocks fee billing mutations against CLOSED or non-current academic years.
 */
export function assertCurrentYearWritableForBilling(yearScope) {
  assertAcademicYearWritable(yearScope);
  if (yearScope && !yearScope.isCurrent) {
    throw new ConflictError(
      `Invoices for ${yearScope.label} can be generated after this year is made current.`
    );
  }
}

/**
 * Express middleware: allows GET across any year, rejects mutations when viewing a CLOSED academic year.
 */
export async function requireWritableFeeYear(req, _res, next) {
  try {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const { yearScope } = await resolveRequestFeeYear(req);
    assertAcademicYearWritable(yearScope);
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Express middleware: allows GET across any year, rejects invoice-level mutations on non-current or CLOSED years.
 */
export async function requireCurrentFeeYearForWrite(req, _res, next) {
  try {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const { yearScope } = await resolveRequestFeeYear(req);
    assertCurrentYearWritableForBilling(yearScope);
    return next();
  } catch (err) {
    return next(err);
  }
}

export const toPaise = (v) => Math.round((Number(v) || 0) * 100);
export const fromPaise = (p) => Math.round(p) / 100;

export function normalizeTargetIds(targetType, targetIds = []) {
  if (targetType === 'ALL_STUDENT') return [];
  const cleaned = Array.from(new Set((Array.isArray(targetIds) ? targetIds : []).filter(Boolean)));
  return cleaned.sort();
}

export function buildTargetSignature(targetType, targetIds = []) {
  if (targetType === 'ALL_STUDENT') return 'ALL';
  const sorted = normalizeTargetIds(targetType, targetIds);
  return sorted.length > 0 ? sorted.join(',') : 'NONE';
}

export function normalizeGenderKey(gender) {
  if (!gender || !String(gender).trim()) return 'ALL';
  return String(gender).trim().toLowerCase();
}

/**
 * Suggests a due date shifted forward by one calendar year (clamping Feb 29 -> Feb 28).
 * Returned strictly as a suggestion for admin confirmation.
 */
export function suggestNextYearDate(dateStr, targetStartDate, targetEndDate) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return targetStartDate || null;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const nextY = y + 1;
  const maxDayInMonth = new Date(Date.UTC(nextY, m, 0)).getUTCDate();
  const safeDay = Math.min(d, maxDayInMonth);
  const shifted = `${String(nextY).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
  if (targetStartDate && shifted < targetStartDate) return targetStartDate;
  if (targetEndDate && shifted > targetEndDate) return targetEndDate;
  return shifted;
}
