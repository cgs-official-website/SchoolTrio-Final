import { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma.client.js';
import { findYearForDate } from '../academic-years/academic-year.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HAS_PRISMA_TIMETABLE_YEAR = Boolean(
  Prisma?.TimetableYearSetupScalarFieldEnum?.id &&
  Prisma?.TimetablePeriodScalarFieldEnum?.academicYearId &&
  Prisma?.TimetablePeriodScalarFieldEnum?.needsReview &&
  Prisma?.TimetableTemplateScalarFieldEnum?.academicYearId
);
let timetableYearSchemaReadyCache = false;
let lastSchemaFalseAt = 0;
const SCHEMA_NEGATIVE_CACHE_TTL_MS = 5000;

/**
 * Clears the schema readiness cache (primarily for tests).
 */
export function resetTimetableYearSchemaCache() {
  timetableYearSchemaReadyCache = false;
  lastSchemaFalseAt = 0;
}

/**
 * Detects whether migration `20261224100000_academic_year_timetables` has been applied to the active schema.
 * Caches `true` once confirmed, and caches `false` briefly (5s) so multi-query transactions avoid repeated
 * remote information_schema round-trips while picking up newly applied migrations within seconds.
 */
export async function hasTimetableYearSchema(tx = prisma) {
  if (!HAS_PRISMA_TIMETABLE_YEAR) return false;
  if (timetableYearSchemaReadyCache) return true;
  if (lastSchemaFalseAt && Date.now() - lastSchemaFalseAt < SCHEMA_NEGATIVE_CACHE_TTL_MS) {
    return false;
  }

  // Interactive Prisma $transaction clients (tx) omit $queryRaw; fall back to root prisma.$queryRaw
  // before treating the call as an unbacked mock client.
  const rawRunner = typeof tx?.$queryRaw === 'function'
    ? tx
    : (typeof prisma?.$queryRaw === 'function' ? prisma : null);

  if (!rawRunner) {
    return typeof tx?.timetableYearSetup?.findFirst === 'function';
  }

  try {
    const rows = await rawRunner.$queryRaw`
      SELECT (
        EXISTS (
          SELECT 1
          FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'timetable_year_setups'
        )
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'timetable_periods'
            AND column_name = 'academic_year_id'
        )
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'timetable_periods'
            AND column_name = 'needs_review'
        )
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'timetable_templates'
            AND column_name = 'academic_year_id'
        )
      ) AS ready
    `;
    if (!Array.isArray(rows) || rows.length === 0 || rows[0]?.ready === undefined) {
      return typeof tx?.timetableYearSetup?.findFirst === 'function';
    }
    const ready = Boolean(rows[0].ready);
    if (ready) {
      timetableYearSchemaReadyCache = true;
      lastSchemaFalseAt = 0;
    } else {
      lastSchemaFalseAt = Date.now();
    }
    return ready;
  } catch {
    lastSchemaFalseAt = Date.now();
    return false;
  }
}

function getCacheBucket(cache, schoolId) {
  if (!cache || typeof cache.get !== 'function') return null;
  let bucket = cache.get(schoolId);
  if (!bucket) {
    bucket = new Map();
    cache.set(schoolId, bucket);
  }
  return bucket;
}

/**
 * Checks whether the school has any AcademicYear records configured.
 * Returns null if `tx.academicYear` is unavailable (e.g. partial Vitest mocks),
 * so mocked consumers gracefully preserve legacy `{ schoolId }` filtering.
 */
export async function hasAnyAcademicYear(schoolId, tx = prisma, cache = null) {
  if (!schoolId) return false;
  if (typeof tx?.academicYear?.count !== 'function' || typeof tx?.academicYear?.findFirst !== 'function') {
    return null;
  }
  const bucket = getCacheBucket(cache, schoolId);
  if (bucket?.has('hasYears')) return bucket.get('hasYears');

  const count = await tx.academicYear.count({ where: { schoolId } });
  const result = count > 0;
  if (bucket) bucket.set('hasYears', result);
  return result;
}

/**
 * Finds the current AcademicYear row (`isCurrent = true`) for a school.
 */
export async function getCurrentAcademicYear(schoolId, tx = prisma, cache = null) {
  if (!schoolId || typeof tx?.academicYear?.findFirst !== 'function') return null;
  const bucket = getCacheBucket(cache, schoolId);
  if (bucket?.has('currentYear')) return bucket.get('currentYear');

  const row = await tx.academicYear.findFirst({
    where: { schoolId, isCurrent: true },
    select: { id: true, schoolId: true, label: true, startDate: true, endDate: true, status: true, isCurrent: true }
  });
  if (bucket) bucket.set('currentYear', row || null);
  return row || null;
}

/**
 * Returns the Prisma `where` filter for LIVE timetable reads (teacher schedules, student/parent views,
 * exams notifications, lesson plans, academic resources, teacher scopes, homework notifications).
 *
 * Strictly enforces Section 12.1:
 * - A timetable is live ONLY when `TimetableYearSetup.status === 'PUBLISHED'` for the school's current
 *   academic year (`isCurrent = true`), plus `needsReview = false`.
 * - Unpublished / DRAFT periods NEVER leak into live reads, even after their academic year becomes current.
 * - Never falls back to another year's timetable when the current year has no published timetable.
 * - Schools with zero AcademicYear rows preserve legacy `{ schoolId }` unfiltered behaviour.
 */
export async function liveTimetableWhere(schoolId, tx = prisma, cache = null) {
  if (!schoolId) return { schoolId };
  const bucket = getCacheBucket(cache, schoolId);
  if (bucket?.has('liveWhere')) return bucket.get('liveWhere');

  const hasYears = await hasAnyAcademicYear(schoolId, tx, cache);
  if (hasYears === null || hasYears === false) {
    const legacyWhere = { schoolId };
    if (bucket) bucket.set('liveWhere', legacyWhere);
    return legacyWhere;
  }

  const currentYear = await getCurrentAcademicYear(schoolId, tx, cache);
  if (!currentYear) {
    const emptyWhere = { schoolId, id: { in: [] } };
    if (bucket) bucket.set('liveWhere', emptyWhere);
    return emptyWhere;
  }

  if (!(await hasTimetableYearSchema(tx))) {
    const legacyWhere = { schoolId };
    if (bucket) bucket.set('liveWhere', legacyWhere);
    return legacyWhere;
  }

  if (typeof tx?.timetableYearSetup?.findFirst === 'function') {
    const setup = await tx.timetableYearSetup.findFirst({
      where: { schoolId, academicYearId: currentYear.id },
      select: { status: true }
    });
    if (!setup || setup.status !== 'PUBLISHED') {
      const emptyWhere = { schoolId, id: { in: [] } };
      if (bucket) bucket.set('liveWhere', emptyWhere);
      return emptyWhere;
    }
  }

  const where = {
    schoolId,
    academicYearId: currentYear.id,
    needsReview: false
  };
  if (bucket) bucket.set('liveWhere', where);
  return where;
}

/**
 * Returns the Prisma `where` filter for a specific academic year (or current year when omitted).
 * Used by admin Timetable Management and year setup workflows where drafts MUST remain visible to admins.
 */
export async function timetableYearWhere(schoolId, academicYearId = null, tx = prisma) {
  if (!schoolId) return { schoolId };
  if (!(await hasTimetableYearSchema(tx))) {
    if (!academicYearId) return { schoolId };
    const hasYears = await hasAnyAcademicYear(schoolId, tx);
    if (hasYears === null || hasYears === false) return { schoolId };
    const currentYear = await getCurrentAcademicYear(schoolId, tx);
    return currentYear?.id === academicYearId ? { schoolId } : { schoolId, id: { in: [] } };
  }
  if (academicYearId) {
    return { schoolId, academicYearId };
  }
  const hasYears = await hasAnyAcademicYear(schoolId, tx);
  if (hasYears === null || hasYears === false) {
    return { schoolId };
  }
  const currentYear = await getCurrentAcademicYear(schoolId, tx);
  if (!currentYear) {
    return { schoolId, id: { in: [] } };
  }
  return { schoolId, academicYearId: currentYear.id };
}

/**
 * Resolves the target AcademicYear record for write operations without creating unexpected AcademicYear rows
 * for schools that have zero academic years configured.
 */
export async function resolveTimetableYearByIdOrLabel(schoolId, yearIdOrLabel, tx = prisma) {
  if (!schoolId || !yearIdOrLabel || typeof tx?.academicYear?.findFirst !== 'function') return null;
  const val = String(yearIdOrLabel).trim();
  if (!val) return null;

  const where = UUID_RE.test(val)
    ? { schoolId, OR: [{ id: val }, { label: val }] }
    : { schoolId, label: val };

  return tx.academicYear.findFirst({
    where,
    select: { id: true, schoolId: true, label: true, startDate: true, endDate: true, status: true, isCurrent: true }
  });
}

/**
 * Resolves which academic year owns a calendar date (`YYYY-MM-DD`) and whether its timetable is published.
 * Never falls back across years across an inter-year calendar gap (`outOfRange = true`).
 */
export async function timetableYearForDate(schoolId, dateStr, tx = prisma) {
  const hasYears = await hasAnyAcademicYear(schoolId, tx);
  if (hasYears === null || hasYears === false) {
    return {
      academicYear: null,
      outOfRange: false,
      isPublished: true,
      setupStatus: 'PUBLISHED',
      legacyNoYears: true
    };
  }

  if (!dateStr) {
    return {
      academicYear: null,
      outOfRange: true,
      isPublished: false,
      setupStatus: null,
      legacyNoYears: false
    };
  }

  const academicYear = await findYearForDate(schoolId, dateStr, tx);
  if (!academicYear) {
    return {
      academicYear: null,
      outOfRange: true,
      isPublished: false,
      setupStatus: null,
      legacyNoYears: false
    };
  }

  let setupStatus = null;
  if (typeof tx?.timetableYearSetup?.findFirst === 'function' && (await hasTimetableYearSchema(tx))) {
    const setup = await tx.timetableYearSetup.findFirst({
      where: { schoolId, academicYearId: academicYear.id },
      select: { status: true }
    });
    setupStatus = setup?.status || null;
  } else {
    setupStatus = academicYear.isCurrent ? 'PUBLISHED' : null;
  }

  return {
    academicYear,
    outOfRange: false,
    isPublished: setupStatus === 'PUBLISHED',
    setupStatus,
    legacyNoYears: false
  };
}

/**
 * Maintains TimetableYearSetup publish state atomically during timetable edits (Section 12.5):
 * - Current-year edits NEVER revert PUBLISHED -> DRAFT; if no setup row exists yet, initialize it as PUBLISHED.
 * - Non-current-year edits revert a PUBLISHED setup back to DRAFT so admins re-review before going live.
 */
export async function syncTimetableSetupOnEdit(schoolId, yearScope, actorUserId = null, tx = prisma) {
  if (!schoolId || !yearScope?.id || typeof tx?.timetableYearSetup?.findUnique !== 'function') {
    return null;
  }
  if (!(await hasTimetableYearSchema(tx))) {
    return null;
  }

  const existing = await tx.timetableYearSetup.findUnique({
    where: { schoolId_academicYearId: { schoolId, academicYearId: yearScope.id } },
    select: { id: true, status: true }
  });

  if (yearScope.isCurrent) {
    if (!existing) {
      return tx.timetableYearSetup.create({
        data: {
          schoolId,
          academicYearId: yearScope.id,
          status: 'PUBLISHED',
          startedById: actorUserId,
          publishedById: actorUserId,
          publishedAt: new Date()
        }
      });
    }
    return existing;
  }

  if (existing?.status === 'PUBLISHED') {
    return tx.timetableYearSetup.update({
      where: { id: existing.id },
      data: {
        status: 'DRAFT',
        unpublishedById: actorUserId,
        unpublishedAt: new Date(),
        unpublishReason: 'Timetable edited after publish'
      }
    });
  }

  return existing;
}
