import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import * as baseRepo from './transport.repository.js';
import * as repo from './transport.year.repository.js';
import { parseSlab, formatSlab, slabsOverlap } from './transport.slab.js';
import { normalizePhoneNumber } from './transport.schemas.js';
import {
  syncTransportInvoices,
  stampLegacyNullTransportYears,
  resolveFees,
  TRANSPORT_SOURCE
} from './transport.billing.js';
import {
  AppError,
  TenantAccessError,
  NotFoundError,
  ConflictError,
  ValidationError
} from '../../utils/app-error.js';
import { HTTP_STATUS, ERROR_CODES } from '../../config/constants.js';

const MAX_PHASES_PER_YEAR = 2;

let warnedMissingSetupTable = false;

/**
 * Checks whether a Prisma error is P2021 (table does not exist) specifically for the expected
 * transport_year_* table so code deployed ahead of migration 20261222100000 falls back cleanly
 * while any other error or P2021 on another table still propagates and rolls back.
 */
export function isMissingTransportYearTableError(err, expectedTable = 'transport_year_setups') {
  if (!err || err.code !== 'P2021') return false;
  const tableRef = String(err.meta?.table || err.meta?.modelName || err.message || '').toLowerCase();
  if (!expectedTable) return tableRef.includes('transport_year_');
  return tableRef.includes(expectedTable.toLowerCase());
}

/**
 * Checks whether a Prisma error is P2021 or P2022 specifically for transport_year_* tables/columns
 * (for example, when 20261222100000 ran earlier without the additive 20261223100000 columns/table).
 */
export function isOutdatedTransportYearSchemaError(err) {
  if (!err || (err.code !== 'P2021' && err.code !== 'P2022')) return false;
  const ref = `${err.meta?.table || ''} ${err.meta?.column || ''} ${err.meta?.modelName || ''} ${err.message || ''}`.toLowerCase();
  return (
    ref.includes('transport_year_') ||
    ref.includes('draft_key') ||
    ref.includes('year_stop_id') ||
    ref.includes('year_route_id') ||
    ref.includes('transportyear')
  );
}

/**
 * Executes a probe inside a PostgreSQL SAVEPOINT when tx supports SQL savepoints, so catching
 * P2021 inside an active transaction never leaves PostgreSQL in an aborted 25P02 transaction state.
 */
async function findSetupSafelyForLegacyDeploy(schoolId, yearId, tx) {
  if (!tx?.transportYearSetup?.findFirst) {
    return { missingTable: true, staleClient: true, setup: null };
  }
  const canSavepoint = Boolean(tx && tx !== prisma && typeof tx.$executeRawUnsafe === 'function');
  if (canSavepoint) {
    try {
      await tx.$executeRawUnsafe('SAVEPOINT sp_transport_year_guard');
    } catch {
      // Non-PG or mock clients without savepoint support fall through cleanly
    }
  }
  try {
    const row = await repo.findSetup(schoolId, yearId, tx);
    if (canSavepoint) {
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp_transport_year_guard').catch(() => { });
    }
    return { missingTable: false, setup: row };
  } catch (err) {
    if (canSavepoint) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_transport_year_guard').catch(() => { });
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp_transport_year_guard').catch(() => { });
    }
    if (isMissingTransportYearTableError(err, 'transport_year_setups')) {
      if (!warnedMissingSetupTable) {
        warnedMissingSetupTable = true;
        console.warn('[Transport] transport_year_setups table does not exist yet (P2021); treating as legacy no-setup until migration applies.');
      }
      return { missingTable: true, setup: null };
    }
    throw err;
  }
}

const who = (actor) => ({
  userName: actor?.name || actor?.email || 'Administrator',
  userRole: actor?.role || actor?.systemRole || null
});

async function writeAudit(schoolId, actor, entityType, entityId, actionPerformed, modifiedFields, tx = prisma) {
  await createAuditLog(
    {
      schoolId,
      entityType,
      entityId,
      actionPerformed,
      ...who(actor),
      modifiedFields
    },
    tx
  );
}

const needTenant = (schoolId, what) => {
  if (!schoolId) throw new TenantAccessError(`Tenant context required to ${what}`);
};

const parseKm = (label) => {
  const m = /(\d+(?:\.\d+)?)/.exec(String(label ?? ''));
  return m ? Number(m[1]) : null;
};
const formatKm = (n) => `${Number(n)} KM`;

function normalizeSlabFromInput(data) {
  const has = (v) => v !== null && v !== undefined && v !== '';
  if (has(data.distanceFromKm) && has(data.distanceToKm)) {
    return formatSlab(data.distanceFromKm, data.distanceToKm);
  }
  if (has(data.distanceKm)) return formatKm(data.distanceKm);
  if (data.slabName) {
    const parsed = parseSlab(data.slabName);
    return parsed ? formatSlab(parsed.from, parsed.to) : String(data.slabName).trim();
  }
  return null;
}

/**
 * Shifts a source dueDate (YYYY-MM-DD) to the same day & month in targetYear.
 * Returns YYYY-MM-DD ONLY if it is a valid calendar date inside [targetYear.startDate, targetYear.endDate]
 * and maps unambiguously to targetYear across allYears; otherwise returns null (left blank).
 */
export function shiftDueDateToTargetYear(sourceDueDate, sourceYear, targetYear, allYears = []) {
  const src = String(sourceDueDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(src) || !targetYear?.startDate || !targetYear?.endDate) {
    return null;
  }
  const [srcY, srcM, srcD] = src.split('-').map(Number);

  const isInsideAndUnique = (candidate) => {
    if (!candidate) return false;
    if (candidate < targetYear.startDate || candidate > targetYear.endDate) return false;
    const years = Array.isArray(allYears) && allYears.length > 0 ? allYears : [targetYear];
    const hits = years.filter((y) => y.startDate <= candidate && candidate <= y.endDate);
    return hits.length === 1 && hits[0].id === targetYear.id;
  };

  const makeValidIso = (yearNum) => {
    const dt = new Date(Date.UTC(yearNum, srcM - 1, srcD));
    if (dt.getUTCFullYear() !== yearNum || dt.getUTCMonth() !== srcM - 1 || dt.getUTCDate() !== srcD) {
      return null;
    }
    return `${String(yearNum).padStart(4, '0')}-${String(srcM).padStart(2, '0')}-${String(srcD).padStart(2, '0')}`;
  };

  if (sourceYear?.startDate && /^\d{4}/.test(sourceYear.startDate)) {
    const delta = Number(targetYear.startDate.slice(0, 4)) - Number(sourceYear.startDate.slice(0, 4));
    const shifted = makeValidIso(srcY + delta);
    return isInsideAndUnique(shifted) ? shifted : null;
  }

  const startY = Number(targetYear.startDate.slice(0, 4));
  const endY = Number(targetYear.endDate.slice(0, 4));
  const candidates = [...new Set([startY, endY])].map(makeValidIso).filter(isInsideAndUnique);
  return candidates.length === 1 ? candidates[0] : null;
}

function buildYearRouteDraftKey(name, vehicleId) {
  return `${String(name || '').trim().toLowerCase()}::${vehicleId || 'NONE'}`;
}

function buildFeeTargetKey(kind, stopKey, slabName) {
  if (kind === 'STOP') return `STOP:${stopKey}`;
  const parsed = parseSlab(slabName);
  const norm = parsed ? formatSlab(parsed.from, parsed.to) : String(slabName || '').trim().toUpperCase();
  return `SLAB:${norm}`;
}

export async function requireYearForSchool(schoolId, yearId, tx = prisma) {
  needTenant(schoolId, 'access transport academic year');
  const year = await tx.academicYear.findFirst({ where: { schoolId, id: yearId } });
  if (!year) throw new NotFoundError('Academic year not found in active school');
  return year;
}

async function requireDraftSetup(schoolId, yearId, tx = prisma) {
  const targetYear = await requireYearForSchool(schoolId, yearId, tx);
  if (targetYear.status === 'CLOSED') {
    throw new ConflictError(`Academic year ${targetYear.label} is closed and read-only.`);
  }
  const setup = await repo.findSetup(schoolId, yearId, tx);
  if (!setup || setup.status === 'CANCELLED') {
    throw new NotFoundError(`No active transport year setup found for ${targetYear.label}. Start setup first.`);
  }
  if (setup.status === 'APPROVED') {
    throw new ConflictError(
      `Transport setup for ${targetYear.label} is APPROVED and read-only. Reopen it for revision first.`
    );
  }
  if (setup.status === 'ACTIVATED') {
    throw new ConflictError(`Transport setup for ${targetYear.label} is already ACTIVATED and cannot be edited.`);
  }
  if (setup.status !== 'DRAFT') {
    throw new ConflictError(`Transport setup is in '${setup.status}' state and cannot be modified.`);
  }
  return { targetYear, setup };
}

/**
 * Resolves a fee draft dueDate against ALL academic years of the school (rules B1 & B2).
 * Throws ValidationError if blank, outside targetYear, or ambiguous across years.
 */
function assertDueDateBelongsUnambiguouslyToYear(dueDate, targetYear, allYears) {
  const d = String(dueDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    throw new ValidationError('Fee due date must be in YYYY-MM-DD format');
  }
  if (d < targetYear.startDate || d > targetYear.endDate) {
    throw new ValidationError(
      `Due date ${d} must fall inside ${targetYear.label} (${targetYear.startDate} to ${targetYear.endDate})`
    );
  }
  const matching = (allYears || [targetYear]).filter((y) => y.startDate <= d && d <= y.endDate);
  if (matching.length !== 1 || matching[0].id !== targetYear.id) {
    throw new ConflictError(
      `Due date ${d} does not map uniquely to ${targetYear.label}`
    );
  }
  return d;
}

/**
 * Validates the entire draft fee set for uniqueness, unambiguous dates, slab overlaps, and max-2-phases (B1, B2).
 */
function validateDraftFeeCollection(drafts, targetYear, allYears) {
  const errors = [];
  const confirmed = [];

  for (const d of drafts) {
    const stopLabel = d.yearStop?.stopName || d.busStop?.stopName || d.busStopId || d.yearStopId;
    if (d.status !== 'READY' && d.status !== 'PUBLISHED') {
      errors.push({
        code: 'UNCONFIRMED_FEE_DRAFT',
        tab: 'fees',
        rowId: d.id,
        draftId: d.id,
        message: `Fee draft (${d.kind === 'STOP' ? stopLabel : d.slabName}) must be confirmed before approval.`
      });
      continue;
    }
    if (!d.dueDate || d.amount === null || d.amount === undefined) {
      errors.push({
        code: 'UNCONFIRMED_FEE_DRAFT',
        tab: 'fees',
        rowId: d.id,
        draftId: d.id,
        message: `Fee draft (${d.kind === 'STOP' ? stopLabel : d.slabName}) requires a confirmed amount and due date inside ${targetYear.label}.`
      });
      continue;
    }
    try {
      assertDueDateBelongsUnambiguouslyToYear(d.dueDate, targetYear, allYears);
    } catch (e) {
      errors.push({ code: 'INVALID_FEE_DUE_DATE', tab: 'fees', rowId: d.id, draftId: d.id, message: e.message });
      continue;
    }
    if (Number(d.amount) < 0) {
      errors.push({ code: 'INVALID_FEE_AMOUNT', tab: 'fees', rowId: d.id, draftId: d.id, message: 'Fee amount cannot be negative.' });
      continue;
    }
    confirmed.push(d);
  }

  // Stop & slab phase + overlap checks across confirmed drafts
  const stopGroups = new Map();
  const slabDrafts = [];
  for (const d of confirmed) {
    if (d.kind === 'STOP') {
      const k = d.yearStopId || d.busStopId || d.targetKey;
      if (!stopGroups.has(k)) stopGroups.set(k, []);
      stopGroups.get(k).push(d);
    } else if (d.kind === 'SLAB') {
      slabDrafts.push(d);
    }
  }

  for (const [stopKey, items] of stopGroups.entries()) {
    if (items.length > MAX_PHASES_PER_YEAR) {
      errors.push({
        code: 'TOO_MANY_FEE_PHASES',
        tab: 'fees',
        rowId: items[0]?.id || null,
        message: `Stop ${items[0]?.yearStop?.stopName || items[0]?.busStop?.stopName || stopKey} exceeds maximum ${MAX_PHASES_PER_YEAR} phases in ${targetYear.label}.`
      });
    }
    const seenDates = new Set();
    for (const item of items) {
      if (seenDates.has(item.dueDate)) {
        errors.push({
          code: 'DUPLICATE_FEE_DUE_DATE',
          tab: 'fees',
          rowId: item.id,
          message: `Stop ${item.yearStop?.stopName || item.busStop?.stopName || stopKey} has duplicate fee entries on ${item.dueDate}.`
        });
      }
      seenDates.add(item.dueDate);
    }
  }

  for (let i = 0; i < slabDrafts.length; i++) {
    const a = slabDrafts[i];
    const pa = parseSlab(a.slabName);
    let sameRangeCount = 0;
    const sameRangeDates = new Set();
    for (let j = 0; j < slabDrafts.length; j++) {
      const b = slabDrafts[j];
      if (!slabsOverlap(a.slabName, b.slabName)) continue;
      const pb = parseSlab(b.slabName);
      const sameRange = Boolean(pa && pb && pa.from === pb.from && pa.to === pb.to);
      if (!sameRange) {
        errors.push({
          code: 'SLAB_OVERLAP',
          tab: 'fees',
          rowId: a.id,
          message: `Distance slab '${a.slabName}' overlaps existing draft slab '${b.slabName}'.`
        });
        break;
      }
      sameRangeCount += 1;
      if (i !== j && a.dueDate === b.dueDate && !sameRangeDates.has(`${a.id}:${a.dueDate}`)) {
        errors.push({
          code: 'DUPLICATE_FEE_DUE_DATE',
          tab: 'fees',
          rowId: a.id,
          message: `Slab '${a.slabName}' has duplicate entries on due date ${a.dueDate}.`
        });
        sameRangeDates.add(`${a.id}:${a.dueDate}`);
      }
    }
    if (sameRangeCount > MAX_PHASES_PER_YEAR) {
      errors.push({
        code: 'TOO_MANY_FEE_PHASES',
        tab: 'fees',
        rowId: a.id,
        message: `Slab '${a.slabName}' exceeds maximum ${MAX_PHASES_PER_YEAR} phases in ${targetYear.label}.`
      });
    }
  }

  return errors;
}

const vehicleNameOf = (v) => v?.customData?.vehicleName || v?.model || v?.registrationNumber || null;

function shapeYearRoute(yr, occupancyMap = new Map()) {
  const name = yr.name || yr.route?.name || '';
  const routeNumber = yr.routeNumber ?? yr.route?.routeNumber ?? null;
  const occ =
    occupancyMap.get(yr.id) ||
    (yr.routeId ? occupancyMap.get(yr.routeId) : null) ||
    { proposed: 0, approved: 0, totalActive: 0 };
  const vehicle = yr.vehicle || yr.route?.vehicle || null;
  return {
    id: yr.id,
    yearRouteId: yr.id,
    routeId: yr.routeId || null,
    isDraftOnly: !yr.routeId,
    name,
    routeNumber,
    vehicleId: yr.vehicleId,
    vehicle,
    busNumber: vehicle?.registrationNumber || routeNumber || null,
    vehicleNumber: vehicle?.registrationNumber || routeNumber || 'N/A',
    vehicleName: vehicleNameOf(vehicle),
    driverName: yr.driverName ?? null,
    driverPhone: yr.driverPhone ?? null,
    capacity: Number(yr.capacity || 30),
    isActive: Boolean(yr.isActive),
    carriedFromYearId: yr.carriedFromYearId || null,
    occupancy: occ
  };
}

function shapeYearStop(ys, stopLinks = [], routeByAnyId = new Map(), assignmentCountByStop = new Map()) {
  const myLinks = stopLinks.filter(
    (l) => l.yearStopId === ys.id || (ys.busStopId && l.busStopId === ys.busStopId)
  );
  const linkedRoutes = [];
  const buses = [];
  const seenYrIds = new Set();
  for (const l of myLinks) {
    const yr =
      (l.yearRouteId && routeByAnyId.get(l.yearRouteId)) ||
      (l.routeId && routeByAnyId.get(l.routeId)) ||
      l.yearRoute ||
      l.route;
    const yrKey = yr?.id || l.yearRouteId || l.routeId;
    if (!yrKey || seenYrIds.has(yrKey)) continue;
    seenYrIds.add(yrKey);
    const v = yr?.vehicle || null;
    linkedRoutes.push({ id: yrKey, yearRouteId: yrKey, routeId: yr?.routeId || l.routeId || null, name: yr?.name || l.route?.name || '' });
    buses.push({
      routeId: yrKey,
      routeName: yr?.name || l.route?.name || '',
      busNumber: v?.registrationNumber || yr?.routeNumber || l.route?.routeNumber || null,
      vehicleName: vehicleNameOf(v)
    });
  }
  const dist = parseKm(ys.slabName);
  return {
    id: ys.id,
    yearStopId: ys.id,
    busStopId: ys.busStopId || null,
    isDraftOnly: !ys.busStopId,
    stopName: ys.stopName,
    slabName: ys.slabName || null,
    distanceKm: dist,
    distanceLabel: ys.slabName || (dist !== null ? `${dist} KM` : null),
    geocode: ys.geocode || null,
    studentCount:
      (assignmentCountByStop.get(ys.id) || 0) ||
      (ys.busStopId ? assignmentCountByStop.get(ys.busStopId) || 0 : 0),
    routes: linkedRoutes,
    buses
  };
}

function shapeYearFeeDraft(d) {
  const stopEntity = d.yearStop || d.busStop || null;
  const slab = d.kind === 'STOP' ? stopEntity?.slabName || null : d.slabName;
  const parsed = d.kind === 'SLAB' ? parseSlab(slab) : null;
  return {
    id: d.id,
    kind: d.kind,
    busStopId: d.yearStopId || d.busStopId || null,
    liveBusStopId: d.busStopId || null,
    yearStopId: d.yearStopId || null,
    stopName: stopEntity?.stopName || null,
    slabName: slab,
    distanceKm: parseKm(slab),
    distanceFromKm: parsed?.from ?? null,
    distanceToKm: parsed?.to ?? null,
    slabLabel: parsed ? formatSlab(parsed.from, parsed.to) : slab,
    dueDate: d.dueDate || null,
    amount: d.amount !== null && d.amount !== undefined ? Number(d.amount) : null,
    referenceDueDate: d.referenceDueDate || null,
    referenceAmount: d.referenceAmount !== null && d.referenceAmount !== undefined ? Number(d.referenceAmount) : null,
    sourceBusFeeId: d.sourceBusFeeId || null,
    publishedBusFeeId: d.publishedBusFeeId || null,
    status: d.status
  };
}

function shapeYearAssignment(a, feePool = []) {
  const studName = a.student ? `${a.student.firstName || ''} ${a.student.lastName || ''}`.trim() : '';
  const yr = a.yearRoute || a.route || null;
  const ys = a.yearStop || a.busStop || null;
  const resolvedFees = ys && feePool.length > 0
    ? resolveFees(feePool, { id: ys.busStopId || ys.id, busStopId: ys.busStopId || null, yearStopId: a.yearStopId || ys.id || null, slabName: ys.slabName || null })
    : [];
  const totalFee = resolvedFees.reduce((sum, f) => sum + Number(f.amount || 0), 0);
  return {
    id: a.id,
    assignmentId: a.id,
    studentId: a.studentId,
    enrollmentId: a.enrollmentId || null,
    studentName: studName,
    firstName: a.student?.firstName || '',
    lastName: a.student?.lastName || '',
    admissionNumber: a.student?.admissionNumber || '',
    parents: a.student?.parents || [],
    enrollmentStatus: a.enrollment?.status || null,
    classId: a.enrollment?.classId || null,
    className: a.enrollment?.class?.name || null,
    class: a.enrollment?.class || null,
    sectionId: a.enrollment?.sectionId || null,
    sectionName: a.enrollment?.section?.name || null,
    section: a.enrollment?.section || null,
    rollNumber: a.enrollment?.rollNumber || null,
    routeId: a.yearRouteId || a.routeId || null,
    liveRouteId: a.routeId || null,
    yearRouteId: a.yearRouteId || null,
    transportRouteId: a.yearRouteId || a.routeId || null,
    routeName: yr?.name || '',
    routeNumber: yr?.routeNumber || null,
    busNumber: yr?.vehicle?.registrationNumber || yr?.routeNumber || null,
    vehicleName: vehicleNameOf(yr?.vehicle),
    transportRoute: yr ? { id: yr.id, routeId: yr.routeId || null, name: yr.name || '', routeNumber: yr.routeNumber || null, vehicle: yr.vehicle || null } : null,
    busStopId: a.yearStopId || a.busStopId || null,
    liveBusStopId: a.busStopId || null,
    yearStopId: a.yearStopId || null,
    stopName: ys?.stopName || '',
    slabName: ys?.slabName || null,
    busStop: ys ? { id: a.yearStopId || ys.id, stopName: ys.stopName || '', slabName: ys.slabName || null } : null,
    travelMode: a.travelMode,
    effectFrom: a.effectFrom || null,
    transportEffectFrom: a.effectFrom || null,
    status: a.status,
    assignmentStatus: a.status,
    source: a.source,
    carriedFromYearId: a.carriedFromYearId || null,
    decidedAt: a.decidedAt || null,
    notes: a.notes || null,
    fees: resolvedFees,
    totalFee
  };
}

/**
 * Computes readiness blockers & warnings across routes, links, fee drafts, assignments, and legacy NULL rows.
 */
async function evaluateYearReadiness(schoolId, targetYear, setup, tx = prisma) {
  const [routes, yearStops, stopLinks, feeDrafts, assignments, enrollments, allYears, nullAudit] = await Promise.all([
    repo.findYearRoutes(schoolId, targetYear.id, tx),
    repo.findYearStops(schoolId, targetYear.id, tx),
    repo.findYearStopLinks(schoolId, targetYear.id, {}, tx),
    repo.findYearFeeDrafts(schoolId, targetYear.id, {}, tx),
    repo.findYearAssignments(schoolId, targetYear.id, {}, tx),
    repo.findConfirmedEnrollments(schoolId, targetYear.id, {}, tx),
    tx.academicYear.findMany({ where: { schoolId }, select: { id: true, label: true, startDate: true, endDate: true, status: true } }),
    dryInspectNullTransportRows(schoolId, tx)
  ]);

  const blockers = [];
  const warnings = [];

  if (!setup || setup.status === 'CANCELLED') {
    return {
      routes,
      yearStops,
      stopLinks,
      feeDrafts,
      assignments,
      enrollments,
      nullAudit,
      blockers,
      warnings
    };
  }

  // Fee draft blockers
  const feeErrors = validateDraftFeeCollection(feeDrafts, targetYear, allYears);
  blockers.push(...feeErrors);

  // Route, stop-link, capacity & enrollment eligibility checks (resolve by yearId and/or liveId)
  const enrollmentSet = new Set(enrollments.map((e) => e.studentId));
  const routeByAnyId = new Map();
  for (const r of routes) {
    routeByAnyId.set(r.id, r);
    if (r.routeId) routeByAnyId.set(r.routeId, r);
  }
  const stopLinkKeySet = new Set();
  for (const l of stopLinks) {
    const rKeys = [l.yearRouteId, l.routeId].filter(Boolean);
    const sKeys = [l.yearStopId, l.busStopId].filter(Boolean);
    for (const rk of rKeys) {
      for (const sk of sKeys) stopLinkKeySet.add(`${sk}:${rk}`);
    }
  }
  const occupancy = new Map();

  for (const a of assignments) {
    const rMatch = routeByAnyId.get(a.yearRouteId) || routeByAnyId.get(a.routeId) || null;
    const rKey = rMatch?.id || a.yearRouteId || a.routeId;
    const sKey = a.yearStopId || a.busStopId;
    if (a.status === 'PROPOSED' || a.status === 'APPROVED') {
      occupancy.set(rKey, (occupancy.get(rKey) || 0) + 1);
    }
    if (a.status === 'APPROVED' || a.status === 'PROPOSED') {
      if (!enrollmentSet.has(a.studentId)) {
        blockers.push({
          code: 'STUDENT_NOT_ELIGIBLE',
          tab: 'assignments',
          rowId: a.id,
          assignmentId: a.id,
          studentId: a.studentId,
          message: `${a.student?.firstName || 'Student'} does not have a confirmed active/promoted/retained enrolment in ${targetYear.label}.`
        });
      }
      if (!rMatch || !rMatch.isActive) {
        blockers.push({
          code: 'ROUTE_INACTIVE_OR_MISSING',
          tab: 'routes',
          rowId: rMatch?.id || a.id,
          assignmentId: a.id,
          routeId: rKey,
          message: `Route '${a.yearRoute?.name || a.route?.name || rKey}' is inactive or missing in ${targetYear.label}.`
        });
      }
      const stopIds = [a.yearStopId, a.busStopId].filter(Boolean);
      const routeIds = [rKey, rMatch?.routeId, a.yearRouteId, a.routeId].filter(Boolean);
      if (!stopIds.some((s) => routeIds.some((r) => stopLinkKeySet.has(`${s}:${r}`)))) {
        blockers.push({
          code: 'STOP_NOT_LINKED_TO_ROUTE',
          tab: 'stops',
          rowId: a.yearStopId || a.busStopId || a.id,
          assignmentId: a.id,
          routeId: rKey,
          busStopId: sKey,
          message: `Stop '${a.yearStop?.stopName || a.busStop?.stopName || sKey}' is not linked to route '${a.yearRoute?.name || a.route?.name || rKey}' in ${targetYear.label}.`
        });
      }
    }
  }

  for (const [rKey, count] of occupancy.entries()) {
    const yr = routeByAnyId.get(rKey);
    if (yr && count > yr.capacity) {
      blockers.push({
        code: 'ROUTE_CAPACITY_EXCEEDED',
        tab: 'routes',
        rowId: yr.id,
        routeId: yr.id,
        message: `Route '${yr.name || yr.route?.name || rKey}' has ${count} assigned students exceeding capacity ${yr.capacity}.`
      });
    }
  }

  const proposedCount = assignments.filter((a) => a.status === 'PROPOSED').length;
  if (proposedCount > 0) {
    warnings.push({
      code: 'PROPOSED_ASSIGNMENTS_PENDING',
      count: proposedCount,
      message: `${proposedCount} student transport assignment(s) remain PROPOSED and will NOT activate unless approved.`
    });
  }

  if (nullAudit.unresolvedPendingInvoices.length > 0) {
    warnings.push({
      code: 'UNRESOLVED_LEGACY_PENDING_INVOICES',
      count: nullAudit.unresolvedPendingInvoices.length,
      message: `${nullAudit.unresolvedPendingInvoices.length} legacy Pending transport invoice(s) have due dates that do not map uniquely to an academic year (will block activation until stamped or resolved).`
    });
  }

  return { routes, yearStops, stopLinks, feeDrafts, assignments, enrollments, nullAudit, blockers, warnings };
}

/** Dry-run inspection of legacy NULL transport rows (no mutation). */
async function dryInspectNullTransportRows(schoolId, tx = prisma) {
  const [years, nullStructures, nullInvoices] = await Promise.all([
    tx.academicYear.findMany({ where: { schoolId }, select: { id: true, startDate: true, endDate: true } }),
    tx.feeStructure.findMany({
      where: { schoolId, academicYearId: null, customData: { path: ['source'], equals: TRANSPORT_SOURCE } },
      select: { id: true, dueDate: true, name: true, amount: true }
    }),
    tx.invoice.findMany({
      where: {
        schoolId,
        academicYearId: null,
        OR: [
          { feeName: { startsWith: 'Transport', mode: 'insensitive' } },
          { feeStructure: { customData: { path: ['source'], equals: TRANSPORT_SOURCE } } }
        ]
      },
      select: {
        id: true,
        studentId: true,
        feeName: true,
        dueDate: true,
        amount: true,
        status: true,
        feeStructure: { select: { dueDate: true } }
      }
    })
  ]);

  const unresolvableReason = (dueDate) => {
    const d = String(dueDate || '').trim().slice(0, 10);
    if (!d) return 'MISSING_DUE_DATE';
    const hits = years.filter((y) => y.startDate <= d && d <= y.endDate);
    if (hits.length === 1) return null;
    return hits.length === 0 ? 'OUTSIDE_ACADEMIC_YEARS' : 'AMBIGUOUS_ACADEMIC_YEARS';
  };

  const unresolvedStructures = nullStructures
    .map((fs) => ({ ...fs, reason: unresolvableReason(fs.dueDate) }))
    .filter((x) => x.reason);
  const unresolvedInvoices = nullInvoices
    .map((inv) => ({
      ...inv,
      dueDate: inv.dueDate || inv.feeStructure?.dueDate || null,
      reason: unresolvableReason(inv.dueDate || inv.feeStructure?.dueDate)
    }))
    .filter((x) => x.reason);

  return {
    totalNullStructures: nullStructures.length,
    totalNullInvoices: nullInvoices.length,
    unresolvedStructures,
    unresolvedInvoices,
    unresolvedPendingInvoices: unresolvedInvoices.filter((i) => i.status === 'Pending')
  };
}

/**
 * Loads source-year transport student mappings along with real student & route/stop names.
 */
async function loadSourceMappedTransportStudents(schoolId, sourceYear, tx = prisma) {
  if (sourceYear && !sourceYear.isCurrent) {
    const prevAssignments = await repo.findYearAssignments(schoolId, sourceYear.id, {}, tx);
    return prevAssignments
      .filter((a) => a.status === 'APPROVED' || a.status === 'ENDED')
      .map((a) => ({
        studentId: a.studentId,
        routeId: a.routeId || null,
        yearRouteId: a.yearRouteId || null,
        busStopId: a.busStopId || null,
        yearStopId: a.yearStopId || null,
        travelMode: a.travelMode || 'Pickup & Drop',
        admissionNumber: a.student?.admissionNumber || '',
        studentName: a.student ? `${a.student.firstName || ''} ${a.student.lastName || ''}`.trim() : '',
        studentStatus: a.student?.status || null,
        routeName: a.yearRoute?.name || a.route?.name || '',
        stopName: a.yearStop?.stopName || a.busStop?.stopName || ''
      }));
  }

  const mapped = await tx.student.findMany({
    where: { schoolId, transportRouteId: { not: null }, busStopId: { not: null } },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      status: true,
      transportRouteId: true,
      busStopId: true,
      travelMode: true,
      transportRoute: { select: { name: true } },
      busStop: { select: { stopName: true } }
    }
  });
  return mapped.map((s) => ({
    studentId: s.id,
    routeId: s.transportRouteId,
    yearRouteId: null,
    busStopId: s.busStopId,
    yearStopId: null,
    travelMode: s.travelMode || 'Pickup & Drop',
    admissionNumber: s.admissionNumber || '',
    studentName: `${s.firstName || ''} ${s.lastName || ''}`.trim(),
    studentStatus: s.status || null,
    routeName: s.transportRoute?.name || '',
    stopName: s.busStop?.stopName || ''
  }));
}

function resolveNonContinuingReason(targetEnrollment, sourceStudentStatus) {
  const enrStatus = String(targetEnrollment?.status || '').toUpperCase();
  if (enrStatus === 'GRADUATED') return 'Graduated';
  if (enrStatus === 'TRANSFERRED') return 'Transferred';
  if (enrStatus === 'WITHDRAWN') return 'Withdrawn';

  const stStatus = String(sourceStudentStatus || '').toLowerCase();
  if (stStatus === 'graduated') return 'Graduated';
  if (stStatus === 'transferred') return 'Transferred';
  if (stStatus === 'withdrawn') return 'Withdrawn';
  return 'No confirmed enrolment';
}

export async function getYearNonContinuingStudents(schoolId, yearId, tx = prisma) {
  await requireYearForSchool(schoolId, yearId, tx);
  const setup = await repo.findSetup(schoolId, yearId, tx);
  let sourceYear = null;
  if (setup?.sourceYearId) {
    sourceYear = await tx.academicYear.findFirst({ where: { schoolId, id: setup.sourceYearId } });
  } else {
    sourceYear = await tx.academicYear.findFirst({ where: { schoolId, isCurrent: true } });
  }

  const [sourceMapped, allTargetEnrollments] = await Promise.all([
    loadSourceMappedTransportStudents(schoolId, sourceYear, tx),
    tx.studentAcademicYearEnrollment.findMany({
      where: { schoolId, academicYearId: yearId },
      select: { studentId: true, status: true, isDraft: true }
    })
  ]);

  const targetEnrByStudent = new Map(allTargetEnrollments.map((e) => [e.studentId, e]));
  const nonContinuing = [];
  for (const s of sourceMapped) {
    const enr = targetEnrByStudent.get(s.studentId) || null;
    const isConfirmedEligible = Boolean(
      enr && !enr.isDraft && repo.CONFIRMED_ENROLLMENT_STATUSES.includes(enr.status)
    );
    if (isConfirmedEligible) continue;
    nonContinuing.push({
      studentId: s.studentId,
      admissionNumber: s.admissionNumber,
      studentName: s.studentName,
      currentRouteName: s.routeName || '',
      currentStopName: s.stopName || '',
      reason: resolveNonContinuingReason(enr, s.studentStatus),
      enrollmentStatus: enr?.status || s.studentStatus || null
    });
  }
  return nonContinuing;
}

async function buildStartPreview(schoolId, targetYear, requestedSourceYearId, tx = prisma) {
  const allYears = await tx.academicYear.findMany({
    where: { schoolId },
    select: { id: true, label: true, startDate: true, endDate: true, status: true, isCurrent: true },
    orderBy: [{ startDate: 'asc' }, { label: 'asc' }]
  });

  const candidateYears = allYears.filter(
    (y) => y.id !== targetYear.id && (y.isCurrent || y.startDate < targetYear.startDate)
  );
  const currentYear = candidateYears.find((y) => y.isCurrent) || null;
  const sourceYear =
    (requestedSourceYearId && candidateYears.find((y) => y.id === requestedSourceYearId)) ||
    currentYear ||
    candidateYears[candidateYears.length - 1] ||
    null;

  const sourceYearRoutes = sourceYear && !sourceYear.isCurrent
    ? (await repo.findYearRoutes(schoolId, sourceYear.id, tx)).filter((r) => r.isActive)
    : [];
  const useSourceYearDrafts = Boolean(sourceYear && !sourceYear.isCurrent && sourceYearRoutes.length > 0);

  let routesCount = 0;
  let stopLinksCount = 0;
  let feeRowsCount = 0;
  let validLinkSet = new Set();
  let validRouteKeySet = new Set();

  if (useSourceYearDrafts) {
    routesCount = sourceYearRoutes.length;
    validRouteKeySet = new Set(sourceYearRoutes.flatMap((r) => [r.id, r.routeId].filter(Boolean)));
    const [srcLinks, srcFees] = await Promise.all([
      repo.findYearStopLinks(schoolId, sourceYear.id, {}, tx),
      repo.findYearFeeDrafts(schoolId, sourceYear.id, {}, tx)
    ]);
    const filteredLinks = srcLinks.filter((l) => validRouteKeySet.has(l.yearRouteId || l.routeId));
    stopLinksCount = filteredLinks.length;
    validLinkSet = new Set(
      filteredLinks.map((l) => `${l.yearStopId || l.busStopId}:${l.yearRouteId || l.routeId}`)
    );
    feeRowsCount = srcFees.length;
  } else {
    const [liveRoutes, liveLinks, allLiveFees] = await Promise.all([
      tx.transportRoute.findMany({ where: { schoolId }, select: { id: true } }),
      tx.busStopRoute.findMany({ where: { schoolId }, select: { busStopId: true, routeId: true } }),
      tx.busFee.findMany({ where: { schoolId }, select: { id: true, dueDate: true } })
    ]);
    routesCount = liveRoutes.length;
    validRouteKeySet = new Set(liveRoutes.map((r) => r.id));
    const filteredLinks = liveLinks.filter((l) => validRouteKeySet.has(l.routeId));
    stopLinksCount = filteredLinks.length;
    validLinkSet = new Set(filteredLinks.map((l) => `${l.busStopId}:${l.routeId}`));
    let fees = allLiveFees;
    if (sourceYear) {
      const inSrc = allLiveFees.filter((f) => f.dueDate >= sourceYear.startDate && f.dueDate <= sourceYear.endDate);
      if (inSrc.length > 0) fees = inSrc;
    }
    feeRowsCount = fees.length;
  }

  const [confirmedEnrollments, sourceMapped] = await Promise.all([
    repo.findConfirmedEnrollments(schoolId, targetYear.id, {}, tx),
    loadSourceMappedTransportStudents(schoolId, sourceYear, tx)
  ]);
  const enrSet = new Set(confirmedEnrollments.map((e) => e.studentId));
  let eligibleStudents = 0;
  let notContinuingStudents = 0;
  for (const s of sourceMapped) {
    if (!enrSet.has(s.studentId)) {
      notContinuingStudents += 1;
      continue;
    }
    const rKey = useSourceYearDrafts ? (s.yearRouteId || s.routeId) : s.routeId;
    const sKey = useSourceYearDrafts ? (s.yearStopId || s.busStopId) : s.busStopId;
    if (validRouteKeySet.has(rKey) && validLinkSet.has(`${sKey}:${rKey}`)) {
      eligibleStudents += 1;
    }
  }

  return {
    sourceYearId: sourceYear?.id || null,
    sourceYearLabel: sourceYear ? (sourceYear.isCurrent ? `${sourceYear.label} (current)` : sourceYear.label) : null,
    sourceYearIsCurrent: Boolean(sourceYear?.isCurrent),
    sourceYears: candidateYears.map((y) => ({
      id: y.id,
      label: y.label,
      isCurrent: Boolean(y.isCurrent),
      status: y.status
    })),
    counts: {
      routes: routesCount,
      stopLinks: stopLinksCount,
      feeRows: feeRowsCount,
      eligibleStudents,
      notContinuingStudents
    }
  };
}

// ============================================================
// OVERVIEW & LIFECYCLE
// ============================================================

export async function getTransportYearOverview(schoolId, yearId, query = {}) {
  const targetYear = await requireYearForSchool(schoolId, yearId);
  const { missingTable, staleClient, setup } = await findSetupSafelyForLegacyDeploy(schoolId, yearId, prisma);
  if (missingTable) {
    if (targetYear.isCurrent) {
      return {
        academicYear: targetYear,
        status: 'NONE',
        hasActiveSetup: false,
        setup: null,
        counts: {},
        blockers: [],
        warnings: [],
        unresolvedInvoices: [],
        canStart: false,
        canApprove: false,
        canReopen: false,
        canCancel: false,
        canGenerateInvoices: false,
        isReadOnly: false
      };
    }
    throw new AppError(
      staleClient
        ? 'Prisma Client is out of date for Transport Academic-Year models. Stop the backend, run "npx prisma generate", and restart.'
        : 'Transport academic-year database tables are not created yet in the connected database. Apply migration 20261222100000_transport_academic_year_workflow and restart the backend.',
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      ERROR_CODES.SERVICE_UNAVAILABLE
    );
  }
  let evalData;
  try {
    evalData = await evaluateYearReadiness(schoolId, targetYear, setup);
  } catch (err) {
    if (isOutdatedTransportYearSchemaError(err)) {
      if (targetYear.isCurrent) {
        return {
          academicYear: targetYear,
          status: 'NONE',
          hasActiveSetup: false,
          setup: null,
          counts: {},
          blockers: [],
          warnings: [],
          unresolvedInvoices: [],
          canStart: false,
          canApprove: false,
          canReopen: false,
          canCancel: false,
          canGenerateInvoices: false,
          isReadOnly: false
        };
      }
      throw new AppError(
        'Transport academic-year database schema is missing the latest columns/tables (migration 20261223100000_transport_year_stops_and_draft_keys). Run "npx prisma migrate deploy" in backend and restart the backend.',
        HTTP_STATUS.SERVICE_UNAVAILABLE,
        ERROR_CODES.SERVICE_UNAVAILABLE
      );
    }
    throw err;
  }

  const effectiveStatus = setup ? setup.status : 'NONE';
  const activeSetup = setup && setup.status !== 'CANCELLED' ? setup : null;

  const assignmentsProposed = evalData.assignments.filter((a) => a.status === 'PROPOSED').length;
  const assignmentsApproved = evalData.assignments.filter((a) => a.status === 'APPROVED').length;
  const assignmentsRejected = evalData.assignments.filter((a) => a.status === 'REJECTED').length;
  const assignmentsEnded = evalData.assignments.filter((a) => a.status === 'ENDED').length;
  const feeDraftsReady = evalData.feeDrafts.filter((f) => f.status === 'READY' || f.status === 'PUBLISHED').length;

  // Section 4: Count students mapped in current live transport who are NOT yet confirmed eligible in targetYear
  const eligibleIdSet = new Set(evalData.enrollments.map((e) => e.studentId));
  const assignedIdSet = new Set(evalData.assignments.map((a) => a.studentId));
  const liveMappedStudents = await prisma.student.findMany({
    where: { schoolId, transportRouteId: { not: null }, busStopId: { not: null } },
    select: { id: true }
  });
  const mappedCurrentNotEligibleTotal = liveMappedStudents.filter((s) => !eligibleIdSet.has(s.id)).length;
  const refreshableProposalsTotal = liveMappedStudents.filter(
    (s) => eligibleIdSet.has(s.id) && !assignedIdSet.has(s.id)
  ).length;

  const extraWarnings = [];
  if (!targetYear.isCurrent && targetYear.status !== 'CLOSED' && mappedCurrentNotEligibleTotal > 0) {
    extraWarnings.push({
      code: 'MAPPED_STUDENTS_NOT_YET_ELIGIBLE',
      count: mappedCurrentNotEligibleTotal,
      message: `${mappedCurrentNotEligibleTotal} student(s) use transport in the current year but do not yet have a confirmed eligible enrolment in ${targetYear.label}; they will have no transport in the new year unless enrolled and assigned.`
    });
  }

  let billedInvoicesCount = 0;
  if (targetYear.isCurrent && setup?.status === 'ACTIVATED') {
    billedInvoicesCount = await prisma.invoice.count({
      where: {
        schoolId,
        academicYearId: targetYear.id,
        feeStructure: { customData: { path: ['source'], equals: TRANSPORT_SOURCE } }
      }
    });
  }

  const preview = !activeSetup && setup?.status !== 'ACTIVATED' && targetYear.status !== 'CLOSED'
    ? await buildStartPreview(schoolId, targetYear, query?.sourceYearId || null)
    : null;

  return {
    academicYear: targetYear,
    status: effectiveStatus,
    hasActiveSetup: Boolean(activeSetup),
    preview,
    setup: setup
      ? {
        id: setup.id,
        status: setup.status,
        sourceYearId: setup.sourceYearId,
        approvedAt: setup.approvedAt,
        activatedAt: setup.activatedAt,
        reopenedAt: setup.reopenedAt,
        reopenReason: setup.reopenReason,
        cancelledAt: setup.cancelledAt,
        cancelReason: setup.cancelReason,
        notes: setup.notes
      }
      : null,
    counts: {
      routesTotal: evalData.routes.length,
      routesActive: evalData.routes.filter((r) => r.isActive).length,
      stopsTotal: evalData.yearStops.length,
      stopLinksTotal: evalData.stopLinks.length,
      feeDraftsTotal: evalData.feeDrafts.length,
      feeDraftsReady,
      feeDraftsPending: evalData.feeDrafts.length - feeDraftsReady,
      eligibleStudentsTotal: evalData.enrollments.length,
      assignmentsTotal: evalData.assignments.length,
      assignmentsProposed,
      assignmentsApproved,
      assignmentsRejected,
      assignmentsEnded,
      billedInvoicesCount,
      mappedCurrentNotEligibleTotal,
      refreshableProposalsTotal
    },
    blockers: evalData.blockers,
    warnings: [...evalData.warnings, ...extraWarnings],
    unresolvedInvoices: evalData.nullAudit.unresolvedInvoices,
    canStart: !targetYear.isCurrent && targetYear.status !== 'CLOSED' && (!setup || setup.status === 'CANCELLED'),
    canApprove: Boolean(activeSetup && activeSetup.status === 'DRAFT' && evalData.blockers.length === 0),
    canReopen: Boolean(activeSetup && activeSetup.status === 'APPROVED' && targetYear.status !== 'CLOSED'),
    canCancel: Boolean(activeSetup && activeSetup.status === 'DRAFT'),
    canGenerateInvoices: Boolean(targetYear.isCurrent && setup?.status === 'ACTIVATED'),
    isReadOnly: Boolean(
      targetYear.status === 'CLOSED' ||
      setup?.status === 'APPROVED' ||
      setup?.status === 'ACTIVATED'
    )
  };
}

export async function startTransportYearSetup(schoolId, yearId, body = {}, actor = {}) {
  const targetYear = await requireYearForSchool(schoolId, yearId);
  if (targetYear.status === 'CLOSED') {
    throw new ConflictError(`Cannot start setup for closed academic year ${targetYear.label}.`);
  }
  if (targetYear.isCurrent) {
    throw new ConflictError(`Academic year ${targetYear.label} is already the current year.`);
  }

  await baseRepo.runTransaction(async (tx) => {
    const existing = await repo.findSetup(schoolId, yearId, tx);
    if (existing && existing.status !== 'CANCELLED') {
      throw new ConflictError(
        `Transport setup for ${targetYear.label} already exists in '${existing.status}' state.`
      );
    }

    let sourceYear = null;
    if (body.sourceYearId) {
      sourceYear = await tx.academicYear.findFirst({ where: { schoolId, id: body.sourceYearId } });
      if (!sourceYear) throw new NotFoundError('Source academic year not found in active school');
      if (sourceYear.id === yearId) throw new ValidationError('Source year cannot be the target year');
    } else {
      sourceYear = await tx.academicYear.findFirst({ where: { schoolId, isCurrent: true } });
    }

    if (existing && existing.status === 'CANCELLED') {
      await repo.clearYearDraftRows(schoolId, yearId, tx);
    }

    const setup = await repo.upsertSetup(
      schoolId,
      yearId,
      {
        status: 'DRAFT',
        sourceYearId: sourceYear?.id || null,
        startedById: actor?.id || actor?.userId || null,
        approvedById: null,
        approvedAt: null,
        activatedAt: null,
        reopenedById: null,
        reopenedAt: null,
        reopenReason: null,
        cancelledById: null,
        cancelledAt: null,
        cancelReason: null,
        notes: body.notes ?? null
      },
      tx
    );

    const allYears = await tx.academicYear.findMany({
      where: { schoolId },
      select: { id: true, label: true, startDate: true, endDate: true, status: true }
    });

    // 1. Copy routes into TransportYearRoute (never modifying live TransportRoute)
    const sourceYearRoutes = sourceYear && !sourceYear.isCurrent
      ? (await repo.findYearRoutes(schoolId, sourceYear.id, tx)).filter((r) => r.isActive)
      : [];
    const useSourceYearDrafts = sourceYearRoutes.length > 0;
    const liveRoutes = await tx.transportRoute.findMany({ where: { schoolId } });

    const routesToSeed = useSourceYearDrafts
      ? sourceYearRoutes.map((r) => ({
        oldYearRouteId: r.id,
        routeId: r.routeId || null,
        vehicleId: r.vehicleId,
        driverName: r.driverName,
        driverPhone: r.driverPhone,
        capacity: r.capacity,
        name: r.name || r.route?.name || null,
        routeNumber: r.routeNumber ?? r.route?.routeNumber ?? null,
        isActive: true
      }))
      : liveRoutes.map((r) => ({
        oldYearRouteId: null,
        routeId: r.id,
        vehicleId: r.vehicleId,
        driverName: r.driverName,
        driverPhone: r.driverPhone,
        capacity: r.capacity,
        name: r.name,
        routeNumber: r.routeNumber,
        isActive: true
      }));

    const newYearRouteByOldKey = new Map();
    for (const r of routesToSeed) {
      const createdYr = await tx.transportYearRoute.create({
        data: {
          schoolId,
          academicYearId: yearId,
          setupId: setup.id,
          routeId: r.routeId || null,
          draftKey: buildYearRouteDraftKey(r.name, r.vehicleId),
          vehicleId: r.vehicleId || null,
          driverName: r.driverName || null,
          driverPhone: r.driverPhone || null,
          capacity: r.capacity,
          name: r.name,
          routeNumber: r.routeNumber,
          isActive: true,
          carriedFromYearId: sourceYear?.id || null
        }
      });
      if (r.routeId) newYearRouteByOldKey.set(r.routeId, createdYr);
      if (r.oldYearRouteId) newYearRouteByOldKey.set(r.oldYearRouteId, createdYr);
    }

    // 2. Copy stops into TransportYearStop (isolation before activation) & seed stop links
    const [sourceYearStops, liveStops] = await Promise.all([
      sourceYear && !sourceYear.isCurrent ? repo.findYearStops(schoolId, sourceYear.id, tx) : Promise.resolve([]),
      tx.busStop.findMany({ where: { schoolId }, orderBy: { stopName: 'asc' } })
    ]);

    const newYearStopByOldKey = new Map();
    const seenStopNames = new Set();
    const stopSeeds = [];
    for (const ys of sourceYearStops) {
      seenStopNames.add(ys.stopName.trim().toLowerCase());
      stopSeeds.push({
        oldYearStopId: ys.id,
        busStopId: ys.busStopId || null,
        stopName: ys.stopName,
        slabName: ys.slabName || null,
        geocode: ys.geocode || null
      });
    }
    for (const ls of liveStops) {
      if (seenStopNames.has(ls.stopName.trim().toLowerCase())) continue;
      seenStopNames.add(ls.stopName.trim().toLowerCase());
      stopSeeds.push({
        oldYearStopId: null,
        busStopId: ls.id,
        stopName: ls.stopName,
        slabName: ls.slabName || null,
        geocode: ls.geocode || null
      });
    }

    if (tx.transportYearStop?.create) {
      for (const st of stopSeeds) {
        const createdYs = await tx.transportYearStop.create({
          data: {
            schoolId,
            academicYearId: yearId,
            setupId: setup.id,
            busStopId: st.busStopId || null,
            stopName: st.stopName,
            slabName: st.slabName || null,
            geocode: st.geocode || null,
            carriedFromYearId: sourceYear?.id || null
          }
        });
        if (st.busStopId) newYearStopByOldKey.set(st.busStopId, createdYs);
        if (st.oldYearStopId) newYearStopByOldKey.set(st.oldYearStopId, createdYs);
      }
    }

    // Seed stop-route links for copied routes
    const sourceLinks = useSourceYearDrafts
      ? await repo.findYearStopLinks(schoolId, sourceYear.id, {}, tx)
      : await tx.busStopRoute.findMany({ where: { schoolId }, select: { busStopId: true, routeId: true } });

    const validLinkSet = new Set();
    const linksToInsert = [];
    for (const l of sourceLinks) {
      const targetYr = newYearRouteByOldKey.get(l.yearRouteId) || newYearRouteByOldKey.get(l.routeId);
      const targetYs = newYearStopByOldKey.get(l.yearStopId) || newYearStopByOldKey.get(l.busStopId);
      if (!targetYr || !targetYs) continue;
      const dedupKey = `${targetYs.id}:${targetYr.id}`;
      if (validLinkSet.has(dedupKey)) continue;
      validLinkSet.add(dedupKey);
      linksToInsert.push({
        schoolId,
        academicYearId: yearId,
        setupId: setup.id,
        busStopId: targetYs.busStopId || null,
        routeId: targetYr.routeId || null,
        yearStopId: targetYs.id,
        yearRouteId: targetYr.id
      });
    }
    if (linksToInsert.length > 0) {
      await tx.transportYearStopRoute.createMany({ data: linksToInsert, skipDuplicates: true });
    }

    // 3. Copy fee rows with prefilled amount & shifted dueDate (same day/month if inside new year, else blank), status = DRAFT ("Carried, please confirm")
    let feesToSeed = [];
    if (useSourceYearDrafts) {
      const srcDrafts = await repo.findYearFeeDrafts(schoolId, sourceYear.id, {}, tx);
      feesToSeed = srcDrafts.map((d) => ({
        kind: d.kind,
        busStopId: d.busStopId,
        yearStopId: d.yearStopId,
        slabName: d.slabName,
        dueDate: d.dueDate || d.referenceDueDate || null,
        amount: d.amount !== null && d.amount !== undefined ? Number(d.amount) : (d.referenceAmount !== null ? Number(d.referenceAmount) : null),
        sourceBusFeeId: d.publishedBusFeeId || d.sourceBusFeeId || d.id
      }));
    } else {
      const allLiveFees = await tx.busFee.findMany({ where: { schoolId }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] });
      let picked = allLiveFees;
      if (sourceYear) {
        const inSource = allLiveFees.filter((f) => f.dueDate >= sourceYear.startDate && f.dueDate <= sourceYear.endDate);
        if (inSource.length > 0) picked = inSource;
      }
      feesToSeed = picked.map((f) => ({
        kind: f.kind,
        busStopId: f.busStopId,
        yearStopId: null,
        slabName: f.slabName,
        dueDate: f.dueDate,
        amount: Number(f.twoWayAmount),
        sourceBusFeeId: f.id
      }));
    }

    for (const fee of feesToSeed) {
      const mappedYs = fee.kind === 'STOP'
        ? (newYearStopByOldKey.get(fee.yearStopId) || newYearStopByOldKey.get(fee.busStopId) || null)
        : null;
      const stopKey = mappedYs ? (mappedYs.busStopId || mappedYs.id) : fee.busStopId;
      const targetKey = buildFeeTargetKey(fee.kind, stopKey, fee.slabName);
      const shiftedDate = shiftDueDateToTargetYear(fee.dueDate, sourceYear, targetYear, allYears);
      await tx.transportYearBusFeeDraft.create({
        data: {
          schoolId,
          academicYearId: yearId,
          setupId: setup.id,
          kind: fee.kind,
          busStopId: fee.kind === 'STOP' ? (mappedYs?.busStopId || fee.busStopId || null) : null,
          yearStopId: fee.kind === 'STOP' ? (mappedYs?.id || null) : null,
          slabName: fee.kind === 'SLAB' ? fee.slabName : null,
          targetKey,
          dueDate: shiftedDate,
          amount: fee.amount,
          referenceDueDate: fee.dueDate,
          referenceAmount: fee.amount,
          sourceBusFeeId: fee.sourceBusFeeId || null,
          publishedBusFeeId: null,
          status: 'DRAFT'
        }
      });
    }

    // 4. Carry continuation students ONLY if confirmed eligible in targetYear (D1 & D2), marked PROPOSED (never auto-approved)
    const confirmedEnrollments = await repo.findConfirmedEnrollments(schoolId, yearId, {}, tx);
    const enrollmentByStudent = new Map(confirmedEnrollments.map((e) => [e.studentId, e]));
    const candidateMappings = await loadSourceMappedTransportStudents(schoolId, sourceYear, tx);

    const assignmentRows = [];
    for (const c of candidateMappings) {
      const enrollment = enrollmentByStudent.get(c.studentId);
      if (!enrollment) continue; // D1/D2/D3: drafts & exited students excluded
      const targetYr = newYearRouteByOldKey.get(c.yearRouteId) || newYearRouteByOldKey.get(c.routeId);
      const targetYs = newYearStopByOldKey.get(c.yearStopId) || newYearStopByOldKey.get(c.busStopId);
      if (!targetYr || !targetYs || !validLinkSet.has(`${targetYs.id}:${targetYr.id}`)) continue;
      assignmentRows.push({
        schoolId,
        academicYearId: yearId,
        setupId: setup.id,
        studentId: c.studentId,
        enrollmentId: enrollment.id,
        routeId: targetYr.routeId || null,
        busStopId: targetYs.busStopId || null,
        yearRouteId: targetYr.id,
        yearStopId: targetYs.id,
        travelMode: c.travelMode,
        effectFrom: targetYear.startDate,
        status: 'PROPOSED',
        source: 'CARRIED',
        carriedFromYearId: sourceYear?.id || null
      });
    }

    if (assignmentRows.length > 0) {
      await tx.transportYearAssignment.createMany({ data: assignmentRows, skipDuplicates: true });
    }

    await writeAudit(
      schoolId,
      actor,
      'TransportYearSetup',
      setup.id,
      'START_TRANSPORT_YEAR_SETUP',
      {
        academicYearId: yearId,
        label: targetYear.label,
        sourceYearId: sourceYear?.id || null,
        routesCopied: routesToSeed.length,
        stopsCopied: stopSeeds.length,
        stopLinksCopied: linksToInsert.length,
        feeDraftsCopied: feesToSeed.length,
        proposedAssignments: assignmentRows.length
      },
      tx
    );
  }, { timeout: 60000 });

  return getTransportYearOverview(schoolId, yearId);
}

export async function approveTransportYearSetup(schoolId, yearId, actor = {}) {
  const targetYear = await requireYearForSchool(schoolId, yearId);
  const setup = await repo.findSetup(schoolId, yearId);
  if (!setup || setup.status === 'CANCELLED') {
    throw new NotFoundError(`No active transport setup found for ${targetYear.label}`);
  }
  if (setup.status === 'APPROVED') {
    // C5 / #21: idempotent — no duplicate writes, no repeated audit
    return getTransportYearOverview(schoolId, yearId);
  }
  if (setup.status === 'ACTIVATED') {
    throw new ConflictError(`Transport setup for ${targetYear.label} is already ACTIVATED.`);
  }

  await baseRepo.runTransaction(async (tx) => {
    const freshSetup = await repo.findSetup(schoolId, yearId, tx);
    if (!freshSetup || freshSetup.status !== 'DRAFT') return;

    const yearRoutes = await repo.findYearRoutes(schoolId, yearId, tx);
    await repo.lockYearRoutesForUpdate(schoolId, yearId, yearRoutes.map((r) => r.routeId), tx);

    const evalData = await evaluateYearReadiness(schoolId, targetYear, freshSetup, tx);
    if (evalData.blockers.length > 0) {
      throw new ConflictError(
        `Cannot approve transport setup for ${targetYear.label}: ${evalData.blockers[0].message}`
      );
    }

    await repo.updateSetup(
      schoolId,
      freshSetup.id,
      {
        status: 'APPROVED',
        approvedById: actor?.id || actor?.userId || null,
        approvedAt: new Date()
      },
      tx
    );

    await writeAudit(
      schoolId,
      actor,
      'TransportYearSetup',
      freshSetup.id,
      'APPROVE_TRANSPORT_YEAR_SETUP',
      {
        academicYearId: yearId,
        label: targetYear.label,
        approvedAssignments: evalData.assignments.filter((a) => a.status === 'APPROVED').length,
        confirmedFeeDrafts: evalData.feeDrafts.length
      },
      tx
    );
  }, { timeout: 60000 });

  return getTransportYearOverview(schoolId, yearId);
}

export async function reopenTransportYearSetup(schoolId, yearId, reason, actor = {}) {
  if (!reason || String(reason).trim().length < 3) {
    throw new ValidationError('Reopen reason is required (min 3 characters)');
  }
  const targetYear = await requireYearForSchool(schoolId, yearId);
  if (targetYear.status === 'CLOSED') {
    throw new ConflictError(`Closed academic year ${targetYear.label} cannot be reopened.`);
  }

  await baseRepo.runTransaction(async (tx) => {
    const setup = await repo.findSetup(schoolId, yearId, tx);
    if (!setup || setup.status === 'CANCELLED') {
      throw new NotFoundError(`No active transport setup found for ${targetYear.label}`);
    }
    if (setup.status === 'ACTIVATED') {
      throw new ConflictError(`Transport setup for ${targetYear.label} is ACTIVATED and cannot be reopened.`);
    }
    if (setup.status === 'DRAFT') {
      // C5: already DRAFT -> idempotent no-op, no extra audit
      return;
    }

    await repo.updateSetup(
      schoolId,
      setup.id,
      {
        status: 'DRAFT',
        reopenedById: actor?.id || actor?.userId || null,
        reopenedAt: new Date(),
        reopenReason: String(reason).trim(),
        approvedById: null,
        approvedAt: null
      },
      tx
    );

    await writeAudit(
      schoolId,
      actor,
      'TransportYearSetup',
      setup.id,
      'REOPEN_TRANSPORT_YEAR_SETUP',
      { academicYearId: yearId, label: targetYear.label, reason: String(reason).trim() },
      tx
    );
  });

  return getTransportYearOverview(schoolId, yearId);
}

export async function cancelTransportYearSetup(schoolId, yearId, reason = null, actor = {}) {
  const targetYear = await requireYearForSchool(schoolId, yearId);

  await baseRepo.runTransaction(async (tx) => {
    const setup = await repo.findSetup(schoolId, yearId, tx);
    if (!setup) {
      throw new NotFoundError(`No transport setup found for ${targetYear.label}`);
    }
    if (setup.status === 'CANCELLED') {
      // C5: already cancelled -> idempotent no-op
      return;
    }
    if (setup.status !== 'DRAFT') {
      throw new ConflictError(
        `Only a DRAFT setup can be cancelled (current status: ${setup.status}).`
      );
    }

    await repo.clearYearDraftRows(schoolId, yearId, tx);
    await repo.updateSetup(
      schoolId,
      setup.id,
      {
        status: 'CANCELLED',
        cancelledById: actor?.id || actor?.userId || null,
        cancelledAt: new Date(),
        cancelReason: reason ? String(reason).trim() : null
      },
      tx
    );

    await writeAudit(
      schoolId,
      actor,
      'TransportYearSetup',
      setup.id,
      'CANCEL_TRANSPORT_YEAR_SETUP',
      { academicYearId: yearId, label: targetYear.label, reason: reason || null },
      tx
    );
  }, { timeout: 60000 });

  return getTransportYearOverview(schoolId, yearId);
}

// ============================================================
// YEAR ROUTES CRUD
// ============================================================

export async function listYearRoutes(schoolId, yearId) {
  await requireYearForSchool(schoolId, yearId);
  const [routes, assignments] = await Promise.all([
    repo.findYearRoutes(schoolId, yearId),
    repo.findYearAssignments(schoolId, yearId)
  ]);

  const occupancyMap = new Map();
  const bump = (key, st) => {
    if (!key) return;
    if (!occupancyMap.has(key)) occupancyMap.set(key, { proposed: 0, approved: 0, totalActive: 0 });
    const entry = occupancyMap.get(key);
    if (st === 'PROPOSED') {
      entry.proposed += 1;
      entry.totalActive += 1;
    } else if (st === 'APPROVED') {
      entry.approved += 1;
      entry.totalActive += 1;
    }
  };
  for (const a of assignments) {
    if (a.yearRouteId) bump(a.yearRouteId, a.status);
    if (a.routeId && a.routeId !== a.yearRouteId) bump(a.routeId, a.status);
  }

  return routes.map((r) => shapeYearRoute(r, occupancyMap));
}

export async function createYearRoute(schoolId, yearId, data, actor = {}) {
  const { targetYear, setup } = await requireDraftSetup(schoolId, yearId);

  if (data.vehicleId) {
    const vehicle = await baseRepo.findVehicleById(schoolId, data.vehicleId);
    if (!vehicle) throw new NotFoundError('Vehicle not found in active school');
  }

  const created = await baseRepo.runTransaction(async (tx) => {
    let routeId = data.routeId || null;
    let routeMaster = null;

    if (routeId) {
      routeMaster = await tx.transportRoute.findFirst({ where: { schoolId, id: routeId } });
      if (!routeMaster) throw new NotFoundError('Route not found in active school');
      const dup = await repo.findYearRouteByRouteId(schoolId, yearId, routeId, tx);
      if (dup) throw new ConflictError('This route is already configured for this academic year');
    }

    const name = String(data.name ?? routeMaster?.name ?? '').trim();
    if (name.length < 2) {
      throw new ValidationError('Bus route name (min 2 characters) is required');
    }
    const vehicleId = data.vehicleId !== undefined ? (data.vehicleId || null) : (routeMaster?.vehicleId || null);
    const draftKey = buildYearRouteDraftKey(name, vehicleId);

    const existingSame = await tx.transportYearRoute.findFirst({
      where: {
        schoolId,
        academicYearId: yearId,
        OR: [
          { draftKey },
          { vehicleId, name: { equals: name, mode: 'insensitive' } }
        ]
      }
    });
    if (existingSame) {
      throw new ConflictError(`Route "${name}" for this vehicle already exists in ${targetYear.label}.`);
    }

    const yr = await tx.transportYearRoute.create({
      data: {
        schoolId,
        academicYearId: yearId,
        setupId: setup.id,
        routeId,
        draftKey,
        vehicleId,
        driverName: data.driverName !== undefined ? (data.driverName || null) : (routeMaster?.driverName || null),
        driverPhone: data.driverPhone !== undefined
          ? (data.driverPhone ? normalizePhoneNumber(data.driverPhone) : null)
          : (routeMaster?.driverPhone || null),
        capacity: data.capacity ?? routeMaster?.capacity ?? 30,
        name,
        routeNumber: data.routeNumber !== undefined ? (data.routeNumber || null) : (routeMaster?.routeNumber || null),
        isActive: data.isActive !== undefined ? Boolean(data.isActive) : true
      },
      include: {
        vehicle: { select: { id: true, registrationNumber: true, model: true, capacity: true, customData: true, status: true } },
        route: { select: { id: true, name: true, routeNumber: true, vehicle: { select: { id: true, registrationNumber: true, model: true, customData: true } } } }
      }
    });

    await writeAudit(
      schoolId,
      actor,
      'TransportYearRoute',
      yr.id,
      'CREATE_TRANSPORT_YEAR_ROUTE',
      { academicYearId: yearId, label: targetYear.label, routeId, isDraftOnly: !routeId, name: yr.name, capacity: yr.capacity },
      tx
    );
    return yr;
  });

  return shapeYearRoute(created);
}

export async function updateYearRoute(schoolId, yearId, id, data, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearRouteById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Year route configuration not found');

  if (data.vehicleId) {
    const vehicle = await baseRepo.findVehicleById(schoolId, data.vehicleId);
    if (!vehicle) throw new NotFoundError('Vehicle not found in active school');
  }

  const nextCapacity = data.capacity !== undefined ? Number(data.capacity) : existing.capacity;
  const nextName = data.name !== undefined ? String(data.name || '').trim() : existing.name;
  const nextVehicleId = data.vehicleId !== undefined ? (data.vehicleId || null) : existing.vehicleId;
  const nextDraftKey = buildYearRouteDraftKey(nextName, nextVehicleId);

  const updated = await baseRepo.runTransaction(async (tx) => {
    await repo.lockYearRoutesForUpdate(schoolId, yearId, [existing.id], tx);
    const occupied = await repo.countOccupiedOnYearRoute(schoolId, yearId, existing.id, [], tx);
    if (data.isActive === false && occupied > 0) {
      throw new ConflictError(`Cannot deactivate route: ${occupied} student(s) are assigned in ${targetYear.label}.`);
    }
    if (nextCapacity < occupied) {
      throw new ConflictError(
        `Cannot reduce capacity to ${nextCapacity}: ${occupied} student(s) already assigned in ${targetYear.label}.`
      );
    }

    const dup = await tx.transportYearRoute.findFirst({
      where: {
        schoolId,
        academicYearId: yearId,
        id: { not: id },
        OR: [
          { draftKey: nextDraftKey },
          { vehicleId: nextVehicleId, name: { equals: nextName, mode: 'insensitive' } }
        ]
      }
    });
    if (dup) {
      throw new ConflictError(`Route "${nextName}" for this vehicle already exists in ${targetYear.label}.`);
    }

    const patch = {
      ...(data.vehicleId !== undefined ? { vehicleId: nextVehicleId } : {}),
      ...(data.driverName !== undefined ? { driverName: data.driverName || null } : {}),
      ...(data.driverPhone !== undefined
        ? { driverPhone: data.driverPhone ? normalizePhoneNumber(data.driverPhone) : null }
        : {}),
      ...(data.capacity !== undefined ? { capacity: nextCapacity } : {}),
      ...(data.name !== undefined ? { name: nextName } : {}),
      ...(data.routeNumber !== undefined ? { routeNumber: data.routeNumber || null } : {}),
      ...(data.isActive !== undefined ? { isActive: Boolean(data.isActive) } : {}),
      draftKey: nextDraftKey
    };

    const row = await tx.transportYearRoute.update({
      where: { schoolId_id: { schoolId, id } },
      data: patch,
      include: {
        vehicle: { select: { id: true, registrationNumber: true, model: true, capacity: true, customData: true, status: true } },
        route: { select: { id: true, name: true, routeNumber: true, vehicle: { select: { id: true, registrationNumber: true, model: true, customData: true } } } }
      }
    });

    await writeAudit(
      schoolId,
      actor,
      'TransportYearRoute',
      id,
      'UPDATE_TRANSPORT_YEAR_ROUTE',
      { academicYearId: yearId, label: targetYear.label, ...patch },
      tx
    );
    return row;
  });

  return shapeYearRoute(updated);
}

export async function deleteYearRoute(schoolId, yearId, id, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearRouteById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Year route configuration not found');

  await baseRepo.runTransaction(async (tx) => {
    const occupied = await repo.countOccupiedOnYearRoute(schoolId, yearId, existing.id, [], tx);
    if (occupied > 0) {
      throw new ConflictError(
        `Students are currently assigned to this bus (${occupied} student(s) in ${targetYear.label}). Please reassign them to another bus before deleting this record.`
      );
    }
    await tx.transportYearStopRoute.deleteMany({
      where: {
        schoolId,
        academicYearId: yearId,
        OR: [
          { yearRouteId: existing.id },
          ...(existing.routeId ? [{ routeId: existing.routeId }] : [])
        ]
      }
    });
    await tx.transportYearRoute.delete({ where: { schoolId_id: { schoolId, id } } });
    await writeAudit(
      schoolId,
      actor,
      'TransportYearRoute',
      id,
      'DELETE_TRANSPORT_YEAR_ROUTE',
      { academicYearId: yearId, label: targetYear.label, routeId: existing.routeId || null, yearRouteId: existing.id },
      tx
    );
  });

  return { message: 'Year route configuration removed', id };
}

// ============================================================
// YEAR STOPS & STOP LINKS CRUD (BusStopTab parity)
// ============================================================

function resolveYearStopRouteIdFilters(routeIds, yearRoutes) {
  const yrByAny = new Map();
  for (const r of yearRoutes) {
    yrByAny.set(r.id, r);
    if (r.routeId) yrByAny.set(r.routeId, r);
  }
  const picked = [];
  const seen = new Set();
  for (const rid of routeIds || []) {
    const yr = yrByAny.get(rid);
    if (!yr) throw new NotFoundError('Selected route is not configured in this academic year');
    if (seen.has(yr.id)) continue;
    seen.add(yr.id);
    picked.push(yr);
  }
  return picked;
}

export async function listYearStops(schoolId, yearId) {
  await requireYearForSchool(schoolId, yearId);
  const [yearStops, yearRoutes, links, assignments, liveStops] = await Promise.all([
    repo.findYearStops(schoolId, yearId),
    repo.findYearRoutes(schoolId, yearId),
    repo.findYearStopLinks(schoolId, yearId),
    repo.findYearAssignments(schoolId, yearId),
    prisma.busStop.findMany({ where: { schoolId }, orderBy: { stopName: 'asc' } })
  ]);

  const routeByAnyId = new Map();
  for (const r of yearRoutes) {
    routeByAnyId.set(r.id, r);
    if (r.routeId) routeByAnyId.set(r.routeId, r);
  }

  const assignmentCountByStop = new Map();
  for (const a of assignments) {
    if (a.status === 'PROPOSED' || a.status === 'APPROVED') {
      if (a.yearStopId) assignmentCountByStop.set(a.yearStopId, (assignmentCountByStop.get(a.yearStopId) || 0) + 1);
      if (a.busStopId && a.busStopId !== a.yearStopId) {
        assignmentCountByStop.set(a.busStopId, (assignmentCountByStop.get(a.busStopId) || 0) + 1);
      }
    }
  }

  const stopEntities = yearStops.length > 0
    ? yearStops
    : liveStops.map((s) => ({
      id: s.id,
      busStopId: s.id,
      stopName: s.stopName,
      slabName: s.slabName,
      geocode: s.geocode
    }));

  return stopEntities.map((ys) => shapeYearStop(ys, links, routeByAnyId, assignmentCountByStop));
}

export async function createYearStop(schoolId, yearId, data, actor = {}) {
  const { targetYear, setup } = await requireDraftSetup(schoolId, yearId);
  const stopName = String(data.stopName || '').trim();
  if (!stopName) throw new ValidationError('Bus stop name is required');
  const slabName = formatKm(data.distanceKm);
  const geocode = data.geocode ? String(data.geocode).trim() : null;

  const created = await baseRepo.runTransaction(async (tx) => {
    const dup = await tx.transportYearStop.findFirst({
      where: { schoolId, academicYearId: yearId, stopName: { equals: stopName, mode: 'insensitive' } }
    });
    if (dup) {
      throw new ConflictError(`Bus stop '${stopName}' already exists in ${targetYear.label}.`);
    }

    const yearRoutes = await repo.findYearRoutes(schoolId, yearId, tx);
    const chosenRoutes = resolveYearStopRouteIdFilters(data.routeIds, yearRoutes);

    const ys = await tx.transportYearStop.create({
      data: {
        schoolId,
        academicYearId: yearId,
        setupId: setup.id,
        busStopId: null,
        stopName,
        slabName,
        geocode
      }
    });

    if (chosenRoutes.length > 0) {
      await tx.transportYearStopRoute.createMany({
        data: chosenRoutes.map((yr) => ({
          schoolId,
          academicYearId: yearId,
          setupId: setup.id,
          busStopId: null,
          routeId: yr.routeId || null,
          yearStopId: ys.id,
          yearRouteId: yr.id
        })),
        skipDuplicates: true
      });
    }

    await writeAudit(
      schoolId,
      actor,
      'TransportYearStop',
      ys.id,
      'CREATE_TRANSPORT_YEAR_STOP',
      { academicYearId: yearId, label: targetYear.label, stopName, slabName, routeCount: chosenRoutes.length },
      tx
    );

    const [links, assignments] = await Promise.all([
      repo.findYearStopLinks(schoolId, yearId, {}, tx),
      repo.findYearAssignments(schoolId, yearId, {}, tx)
    ]);
    const routeByAnyId = new Map();
    for (const r of yearRoutes) {
      routeByAnyId.set(r.id, r);
      if (r.routeId) routeByAnyId.set(r.routeId, r);
    }
    const cntMap = new Map();
    for (const a of assignments) {
      if (a.status === 'PROPOSED' || a.status === 'APPROVED') {
        if (a.yearStopId) cntMap.set(a.yearStopId, (cntMap.get(a.yearStopId) || 0) + 1);
      }
    }
    return shapeYearStop(ys, links, routeByAnyId, cntMap);
  });

  return created;
}

export async function updateYearStop(schoolId, yearId, id, data, actor = {}) {
  const { targetYear, setup } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearStopById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Year bus stop not found');

  const stopName = data.stopName !== undefined ? String(data.stopName || '').trim() : existing.stopName;
  if (!stopName) throw new ValidationError('Bus stop name is required');
  const slabName = data.distanceKm !== undefined ? formatKm(data.distanceKm) : existing.slabName;
  const geocode = data.geocode !== undefined ? (data.geocode ? String(data.geocode).trim() : null) : existing.geocode;

  const updated = await baseRepo.runTransaction(async (tx) => {
    const dup = await tx.transportYearStop.findFirst({
      where: {
        schoolId,
        academicYearId: yearId,
        id: { not: existing.id },
        stopName: { equals: stopName, mode: 'insensitive' }
      }
    });
    if (dup) {
      throw new ConflictError(`Bus stop '${stopName}' already exists in ${targetYear.label}.`);
    }

    const ys = await tx.transportYearStop.update({
      where: { schoolId_id: { schoolId, id: existing.id } },
      data: { stopName, slabName, geocode }
    });

    const yearRoutes = await repo.findYearRoutes(schoolId, yearId, tx);
    if (Array.isArray(data.routeIds)) {
      const chosenRoutes = resolveYearStopRouteIdFilters(data.routeIds, yearRoutes);
      const chosenYrIds = new Set(chosenRoutes.map((r) => r.id));

      const currentLinks = await repo.findYearStopLinks(schoolId, yearId, { busStopId: existing.id }, tx);
      const linksToRemove = currentLinks.filter((l) => {
        const lYrId = l.yearRouteId || yearRoutes.find((r) => r.routeId === l.routeId)?.id;
        return lYrId && !chosenYrIds.has(lYrId);
      });

      for (const rem of linksToRemove) {
        const remRouteKeys = [rem.yearRouteId, rem.routeId].filter(Boolean);
        const remStopKeys = [existing.id, existing.busStopId].filter(Boolean);
        const usedCount = await tx.transportYearAssignment.count({
          where: {
            schoolId,
            academicYearId: yearId,
            status: { in: ['PROPOSED', 'APPROVED'] },
            OR: remRouteKeys.flatMap((rk) => [
              ...remStopKeys.map((sk) => ({ yearRouteId: rk, yearStopId: sk })),
              ...remStopKeys.map((sk) => ({ routeId: rk, busStopId: sk }))
            ])
          }
        });
        if (usedCount > 0) {
          throw new ConflictError(
            `Cannot remove stop '${ys.stopName}' from route '${rem.yearRoute?.name || rem.route?.name || rem.routeId}': ${usedCount} student assignment(s) depend on it in ${targetYear.label}.`
          );
        }
      }

      if (linksToRemove.length > 0) {
        await tx.transportYearStopRoute.deleteMany({
          where: { schoolId, academicYearId: yearId, id: { in: linksToRemove.map((l) => l.id) } }
        });
      }

      const existingYrIds = new Set(
        currentLinks
          .map((l) => l.yearRouteId || yearRoutes.find((r) => r.routeId === l.routeId)?.id)
          .filter(Boolean)
      );
      const toAdd = chosenRoutes.filter((r) => !existingYrIds.has(r.id));
      if (toAdd.length > 0) {
        await tx.transportYearStopRoute.createMany({
          data: toAdd.map((yr) => ({
            schoolId,
            academicYearId: yearId,
            setupId: setup.id,
            busStopId: ys.busStopId || null,
            routeId: yr.routeId || null,
            yearStopId: ys.id,
            yearRouteId: yr.id
          })),
          skipDuplicates: true
        });
      }
    }

    await writeAudit(
      schoolId,
      actor,
      'TransportYearStop',
      ys.id,
      'UPDATE_TRANSPORT_YEAR_STOP',
      { academicYearId: yearId, label: targetYear.label, stopName, slabName },
      tx
    );

    const [links, assignments] = await Promise.all([
      repo.findYearStopLinks(schoolId, yearId, {}, tx),
      repo.findYearAssignments(schoolId, yearId, {}, tx)
    ]);
    const routeByAnyId = new Map();
    for (const r of yearRoutes) {
      routeByAnyId.set(r.id, r);
      if (r.routeId) routeByAnyId.set(r.routeId, r);
    }
    const cntMap = new Map();
    for (const a of assignments) {
      if (a.status === 'PROPOSED' || a.status === 'APPROVED') {
        if (a.yearStopId) cntMap.set(a.yearStopId, (cntMap.get(a.yearStopId) || 0) + 1);
      }
    }
    return shapeYearStop(ys, links, routeByAnyId, cntMap);
  });

  return updated;
}

export async function deleteYearStop(schoolId, yearId, id, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearStopById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Year bus stop not found');

  await baseRepo.runTransaction(async (tx) => {
    const stopKeys = [existing.id, existing.busStopId].filter(Boolean);
    const usedCount = await tx.transportYearAssignment.count({
      where: {
        schoolId,
        academicYearId: yearId,
        status: { in: ['PROPOSED', 'APPROVED'] },
        OR: stopKeys.flatMap((sk) => [{ yearStopId: sk }, { busStopId: sk }])
      }
    });
    if (usedCount > 0) {
      throw new ConflictError(
        `Cannot delete stop '${existing.stopName}': ${usedCount} student assignment(s) depend on it in ${targetYear.label}.`
      );
    }

    await tx.transportYearBusFeeDraft.deleteMany({
      where: {
        schoolId,
        academicYearId: yearId,
        kind: 'STOP',
        OR: stopKeys.flatMap((sk) => [{ yearStopId: sk }, { busStopId: sk }])
      }
    });
    await tx.transportYearStopRoute.deleteMany({
      where: {
        schoolId,
        academicYearId: yearId,
        OR: stopKeys.flatMap((sk) => [{ yearStopId: sk }, { busStopId: sk }])
      }
    });
    await tx.transportYearStop.delete({ where: { schoolId_id: { schoolId, id: existing.id } } });

    await writeAudit(
      schoolId,
      actor,
      'TransportYearStop',
      existing.id,
      'DELETE_TRANSPORT_YEAR_STOP',
      { academicYearId: yearId, label: targetYear.label, stopName: existing.stopName },
      tx
    );
  });

  return { message: 'Year bus stop removed', id: existing.id };
}

export async function listYearStopLinks(schoolId, yearId, query = {}) {
  await requireYearForSchool(schoolId, yearId);
  const [links, yearStops, liveStops, assignments] = await Promise.all([
    repo.findYearStopLinks(schoolId, yearId, query),
    repo.findYearStops(schoolId, yearId),
    prisma.busStop.findMany({ where: { schoolId }, orderBy: { stopName: 'asc' } }),
    repo.findYearAssignments(schoolId, yearId)
  ]);

  const usageMap = new Map();
  for (const a of assignments) {
    if (a.status === 'PROPOSED' || a.status === 'APPROVED') {
      const sKey = a.yearStopId || a.busStopId;
      const rKey = a.yearRouteId || a.routeId;
      if (sKey && rKey) usageMap.set(`${sKey}:${rKey}`, (usageMap.get(`${sKey}:${rKey}`) || 0) + 1);
      if (a.busStopId && a.routeId) {
        usageMap.set(`${a.busStopId}:${a.routeId}`, (usageMap.get(`${a.busStopId}:${a.routeId}`) || 0) + 1);
      }
    }
  }

  const stopEntities = yearStops.length > 0 ? yearStops : liveStops;

  return {
    links: links.map((l) => {
      const stopEntity = l.yearStop || l.busStop;
      const routeEntity = l.yearRoute || l.route;
      return {
        id: l.id,
        busStopId: l.busStopId || l.yearStopId,
        yearStopId: l.yearStopId || null,
        routeId: l.routeId || l.yearRouteId,
        yearRouteId: l.yearRouteId || null,
        stopName: stopEntity?.stopName || '',
        slabName: stopEntity?.slabName || null,
        geocode: stopEntity?.geocode || null,
        routeName: routeEntity?.name || '',
        routeNumber: routeEntity?.routeNumber || null,
        assignedStudentsCount:
          usageMap.get(`${l.yearStopId || l.busStopId}:${l.yearRouteId || l.routeId}`) ||
          usageMap.get(`${l.busStopId}:${l.routeId}`) ||
          0
      };
    }),
    stops: stopEntities.map((s) => ({
      id: s.id,
      busStopId: s.busStopId || s.id,
      stopName: s.stopName,
      slabName: s.slabName,
      distanceKm: parseKm(s.slabName),
      geocode: s.geocode
    }))
  };
}

export async function createYearStopLink(schoolId, yearId, data, actor = {}) {
  const { targetYear, setup } = await requireDraftSetup(schoolId, yearId);
  const stopInput = data.yearStopId || data.busStopId;
  const routeInput = data.yearRouteId || data.routeId;

  const [yearStop, liveStop, yearRoutes] = await Promise.all([
    repo.findYearStopById(schoolId, yearId, stopInput),
    prisma.busStop.findFirst({ where: { schoolId, id: stopInput } }),
    repo.findYearRoutes(schoolId, yearId)
  ]);

  const stopEntity = yearStop || liveStop;
  if (!stopEntity) throw new NotFoundError('Bus stop not found in active school');
  const yearRoute = yearRoutes.find((r) => r.id === routeInput || r.routeId === routeInput) || null;
  if (!yearRoute) throw new NotFoundError(`Route is not configured in ${targetYear.label}`);

  const resolvedBusStopId = yearStop ? (yearStop.busStopId || null) : liveStop.id;
  const resolvedYearStopId = yearStop?.id || null;
  const resolvedRouteId = yearRoute.routeId || null;
  const resolvedYearRouteId = yearRoute.id;

  const dup = await prisma.transportYearStopRoute.findFirst({
    where: {
      schoolId,
      academicYearId: yearId,
      OR: [
        ...(resolvedYearStopId ? [{ yearStopId: resolvedYearStopId, yearRouteId: resolvedYearRouteId }] : []),
        ...(resolvedBusStopId && resolvedRouteId ? [{ busStopId: resolvedBusStopId, routeId: resolvedRouteId }] : [])
      ]
    }
  });
  if (dup) throw new ConflictError(`Stop '${stopEntity.stopName}' is already linked to this route for ${targetYear.label}`);

  const created = await prisma.transportYearStopRoute.create({
    data: {
      schoolId,
      academicYearId: yearId,
      setupId: setup.id,
      busStopId: resolvedBusStopId,
      routeId: resolvedRouteId,
      yearStopId: resolvedYearStopId,
      yearRouteId: resolvedYearRouteId
    },
    include: {
      busStop: { select: { id: true, stopName: true, slabName: true, geocode: true } },
      yearStop: { select: { id: true, busStopId: true, stopName: true, slabName: true, geocode: true } },
      route: { select: { id: true, name: true, routeNumber: true } },
      yearRoute: { select: { id: true, routeId: true, name: true, routeNumber: true } }
    }
  });

  await writeAudit(
    schoolId,
    actor,
    'TransportYearStopRoute',
    created.id,
    'CREATE_TRANSPORT_YEAR_STOP_LINK',
    { academicYearId: yearId, label: targetYear.label, busStopId: resolvedBusStopId, yearStopId: resolvedYearStopId, routeId: resolvedRouteId, yearRouteId: resolvedYearRouteId }
  );

  return {
    id: created.id,
    busStopId: created.busStopId || created.yearStopId,
    yearStopId: created.yearStopId,
    routeId: created.routeId || created.yearRouteId,
    yearRouteId: created.yearRouteId,
    stopName: created.yearStop?.stopName || created.busStop?.stopName || '',
    slabName: created.yearStop?.slabName || created.busStop?.slabName || null,
    routeName: created.yearRoute?.name || created.route?.name || '',
    assignedStudentsCount: 0
  };
}

export async function deleteYearStopLink(schoolId, yearId, id, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearStopLinkById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Year stop link not found');

  const stopKeys = [existing.yearStopId, existing.busStopId].filter(Boolean);
  const routeKeys = [existing.yearRouteId, existing.routeId].filter(Boolean);

  const usedCount = await prisma.transportYearAssignment.count({
    where: {
      schoolId,
      academicYearId: yearId,
      status: { in: ['PROPOSED', 'APPROVED'] },
      OR: routeKeys.flatMap((rk) => [
        ...stopKeys.map((sk) => ({ yearStopId: sk, yearRouteId: rk })),
        ...stopKeys.map((sk) => ({ busStopId: sk, routeId: rk }))
      ])
    }
  });
  if (usedCount > 0) {
    throw new ConflictError(
      `Cannot remove stop '${existing.yearStop?.stopName || existing.busStop?.stopName}': ${usedCount} student assignment(s) depend on it in ${targetYear.label}.`
    );
  }

  await prisma.transportYearStopRoute.delete({ where: { schoolId_id: { schoolId, id } } });
  await writeAudit(
    schoolId,
    actor,
    'TransportYearStopRoute',
    id,
    'DELETE_TRANSPORT_YEAR_STOP_LINK',
    { academicYearId: yearId, label: targetYear.label, busStopId: existing.busStopId, yearStopId: existing.yearStopId, routeId: existing.routeId, yearRouteId: existing.yearRouteId }
  );

  return { message: 'Year stop link removed', id };
}

// ============================================================
// YEAR FEE DRAFTS CRUD
// ============================================================

export async function listYearFeeDrafts(schoolId, yearId, query = {}) {
  await requireYearForSchool(schoolId, yearId);
  const drafts = await repo.findYearFeeDrafts(schoolId, yearId, query);
  return drafts.map(shapeYearFeeDraft);
}

async function validateSingleDraftAgainstYearSet(schoolId, targetYear, candidate, excludeId = null, tx = prisma) {
  const [allYears, existingDrafts] = await Promise.all([
    tx.academicYear.findMany({ where: { schoolId }, select: { id: true, label: true, startDate: true, endDate: true } }),
    repo.findYearFeeDrafts(schoolId, targetYear.id, {}, tx)
  ]);

  if (candidate.dueDate) {
    assertDueDateBelongsUnambiguouslyToYear(candidate.dueDate, targetYear, allYears);
  }

  const others = existingDrafts.filter((d) => d.id !== excludeId);
  let resolvedYearStop = null;

  if (candidate.kind === 'STOP') {
    const stopKey = candidate.yearStopId || candidate.busStopId;
    resolvedYearStop = stopKey ? await repo.findYearStopById(schoolId, targetYear.id, stopKey, tx) : null;
    const liveStop = !resolvedYearStop && candidate.busStopId
      ? await tx.busStop.findFirst({ where: { schoolId, id: candidate.busStopId } })
      : null;
    if (!resolvedYearStop && !liveStop) throw new NotFoundError('Bus stop not found in active school');

    const candidateKeys = new Set([resolvedYearStop?.id, resolvedYearStop?.busStopId, candidate.yearStopId, candidate.busStopId].filter(Boolean));
    const sameStop = others.filter((d) => {
      if (d.kind !== 'STOP') return false;
      return candidateKeys.has(d.yearStopId) || candidateKeys.has(d.busStopId);
    });
    if (candidate.dueDate && sameStop.some((d) => d.dueDate === candidate.dueDate)) {
      throw new ConflictError('This stop already has a fee draft for this due date.');
    }
    if (sameStop.length >= MAX_PHASES_PER_YEAR) {
      throw new ConflictError(`This stop already has Phase 1 and Phase 2 fee drafts for ${targetYear.label}.`);
    }
  } else if (candidate.kind === 'SLAB') {
    const mine = parseSlab(candidate.slabName);
    const clash = others.find((d) => {
      if (d.kind !== 'SLAB' || !slabsOverlap(d.slabName, candidate.slabName)) return false;
      const o = parseSlab(d.slabName);
      return !(o && mine && o.from === mine.from && o.to === mine.to);
    });
    if (clash) {
      throw new ConflictError(`Distance range '${candidate.slabName}' overlaps existing draft slab '${clash.slabName}'.`);
    }
    const sameRange = others.filter((d) => d.kind === 'SLAB' && slabsOverlap(d.slabName, candidate.slabName));
    if (candidate.dueDate && sameRange.some((d) => d.dueDate === candidate.dueDate)) {
      throw new ConflictError('This slab already has a fee draft for this due date.');
    }
    if (sameRange.length >= MAX_PHASES_PER_YEAR) {
      throw new ConflictError(`This slab already has Phase 1 and Phase 2 fee drafts for ${targetYear.label}.`);
    }
  }

  return { resolvedYearStop };
}

export async function createYearFeeDraft(schoolId, yearId, data, actor = {}) {
  const { targetYear, setup } = await requireDraftSetup(schoolId, yearId);
  const slabName = data.kind === 'SLAB' ? normalizeSlabFromInput(data) : null;
  const dueDate = data.dueDate ? String(data.dueDate).trim() : null;
  const amount = data.amount !== null && data.amount !== undefined ? Number(data.amount) : null;

  if (dueDate === null || amount === null) {
    throw new ValidationError('Both amount and due date inside the academic year are required when creating a fee draft.');
  }

  const created = await baseRepo.runTransaction(async (tx) => {
    const stopInput = data.kind === 'STOP' ? (data.yearStopId || data.busStopId || null) : null;
    const candidate = {
      kind: data.kind,
      busStopId: stopInput,
      yearStopId: data.yearStopId || null,
      slabName,
      dueDate,
      amount
    };
    const { resolvedYearStop } = await validateSingleDraftAgainstYearSet(schoolId, targetYear, candidate, null, tx);
    const liveStopId = resolvedYearStop ? (resolvedYearStop.busStopId || null) : (data.kind === 'STOP' ? data.busStopId || null : null);
    const yrStopId = resolvedYearStop?.id || (data.kind === 'STOP' ? data.yearStopId || null : null);
    const targetStopKey = liveStopId || yrStopId;

    const row = await tx.transportYearBusFeeDraft.create({
      data: {
        schoolId,
        academicYearId: yearId,
        setupId: setup.id,
        kind: candidate.kind,
        busStopId: candidate.kind === 'STOP' ? liveStopId : null,
        yearStopId: candidate.kind === 'STOP' ? yrStopId : null,
        slabName: candidate.slabName,
        targetKey: buildFeeTargetKey(candidate.kind, targetStopKey, candidate.slabName),
        dueDate: candidate.dueDate,
        amount: candidate.amount,
        status: 'READY'
      },
      include: {
        busStop: { select: { id: true, stopName: true, slabName: true } },
        yearStop: { select: { id: true, busStopId: true, stopName: true, slabName: true } }
      }
    });

    await writeAudit(
      schoolId,
      actor,
      'TransportYearBusFeeDraft',
      row.id,
      'CREATE_TRANSPORT_YEAR_FEE_DRAFT',
      { academicYearId: yearId, label: targetYear.label, kind: row.kind, dueDate: row.dueDate, amount: Number(row.amount) },
      tx
    );
    return row;
  });

  return shapeYearFeeDraft(created);
}

export async function updateYearFeeDraft(schoolId, yearId, id, data, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearFeeDraftById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Fee draft not found');

  const kind = data.kind || existing.kind;
  const slabName = kind === 'SLAB' ? normalizeSlabFromInput(data) || existing.slabName : null;
  const stopInput = kind === 'STOP' ? (data.yearStopId || data.busStopId || existing.yearStopId || existing.busStopId) : null;
  const dueDate = data.dueDate !== undefined ? (data.dueDate ? String(data.dueDate).trim() : null) : existing.dueDate;
  const amount = data.amount !== undefined
    ? (data.amount !== null && data.amount !== '' ? Number(data.amount) : null)
    : (existing.amount !== null ? Number(existing.amount) : null);

  if (dueDate === null || amount === null) {
    throw new ValidationError('Both confirmed amount and due date inside the academic year are required.');
  }

  const updated = await baseRepo.runTransaction(async (tx) => {
    const candidate = { kind, busStopId: stopInput, yearStopId: stopInput, slabName, dueDate, amount };
    const { resolvedYearStop } = await validateSingleDraftAgainstYearSet(schoolId, targetYear, candidate, id, tx);
    const liveStopId = resolvedYearStop ? (resolvedYearStop.busStopId || null) : (kind === 'STOP' ? (data.busStopId || existing.busStopId || null) : null);
    const yrStopId = resolvedYearStop?.id || (kind === 'STOP' ? (data.yearStopId || existing.yearStopId || null) : null);
    const targetStopKey = liveStopId || yrStopId;

    const row = await tx.transportYearBusFeeDraft.update({
      where: { schoolId_id: { schoolId, id } },
      data: {
        kind,
        busStopId: kind === 'STOP' ? liveStopId : null,
        yearStopId: kind === 'STOP' ? yrStopId : null,
        slabName,
        targetKey: buildFeeTargetKey(kind, targetStopKey, slabName),
        dueDate,
        amount,
        status: 'READY'
      },
      include: {
        busStop: { select: { id: true, stopName: true, slabName: true } },
        yearStop: { select: { id: true, busStopId: true, stopName: true, slabName: true } }
      }
    });

    await writeAudit(
      schoolId,
      actor,
      'TransportYearBusFeeDraft',
      id,
      'UPDATE_TRANSPORT_YEAR_FEE_DRAFT',
      { academicYearId: yearId, label: targetYear.label, kind, dueDate, amount },
      tx
    );
    return row;
  });

  return shapeYearFeeDraft(updated);
}

/**
 * Confirms all unconfirmed carried fee drafts that have valid amounts and shifted due dates in targetYear.
 * Stops atomically if any DRAFT row is missing dueDate/amount or violates fee rules.
 */
export async function confirmAllYearFeeDrafts(schoolId, yearId, actor = {}, dueDate = null) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);

  const summary = await baseRepo.runTransaction(async (tx) => {
    const [allDrafts, allYears] = await Promise.all([
      repo.findYearFeeDrafts(schoolId, yearId, {}, tx),
      tx.academicYear.findMany({ where: { schoolId }, select: { id: true, label: true, startDate: true, endDate: true, status: true } })
    ]);

    const pending = allDrafts.filter((d) => d.status === 'DRAFT');
    // the chosen date fills only the rows that have none
    if (dueDate) {
      const date = assertDueDateBelongsUnambiguouslyToYear(dueDate, targetYear, allYears);
      for (const d of pending) d.dueDate = d.dueDate || date;
    }
    if (pending.length === 0) {
      return { confirmed: 0 };
    }

    for (const d of pending) {
      const label = d.kind === 'STOP' ? (d.yearStop?.stopName || d.busStop?.stopName || d.targetKey) : d.slabName;
      if (!d.dueDate || d.amount === null || d.amount === undefined) {
        throw new ValidationError(
          `Carried fee '${label}' requires an amount and due date inside ${targetYear.label} before confirming all.`
        );
      }
    }

    const simulated = allDrafts.map((d) => (d.status === 'DRAFT' ? { ...d, status: 'READY' } : d));
    const errors = validateDraftFeeCollection(simulated, targetYear, allYears);
    if (errors.length > 0) {
      throw new ConflictError(errors[0].message);
    }

    for (const d of pending) {
      await tx.transportYearBusFeeDraft.updateMany({
        where: { schoolId, academicYearId: yearId, id: d.id },
        data: { status: 'READY', dueDate: d.dueDate, amount: d.amount }
      });
    }

    await writeAudit(
      schoolId,
      actor,
      'TransportYearBusFeeDraft',
      pending[0].id,
      'CONFIRM_ALL_TRANSPORT_YEAR_FEE_DRAFTS',
      { academicYearId: yearId, label: targetYear.label, confirmedCount: pending.length },
      tx
    );

    return { confirmed: pending.length };
  }, { timeout: 60000 });

  return summary;
}

export async function deleteYearFeeDraft(schoolId, yearId, id, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearFeeDraftById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Fee draft not found');

  await prisma.transportYearBusFeeDraft.delete({ where: { schoolId_id: { schoolId, id } } });
  await writeAudit(
    schoolId,
    actor,
    'TransportYearBusFeeDraft',
    id,
    'DELETE_TRANSPORT_YEAR_FEE_DRAFT',
    { academicYearId: yearId, label: targetYear.label, kind: existing.kind, dueDate: existing.dueDate }
  );

  return { message: 'Fee draft removed', id };
}

// ============================================================
// ELIGIBLE STUDENTS & YEAR ASSIGNMENTS
// ============================================================

function buildFeePoolFromDrafts(feeDrafts = []) {
  return feeDrafts
    .filter((f) => f.amount !== null && f.amount !== undefined)
    .map((f) => ({
      id: f.id,
      kind: f.kind,
      busStopId: f.yearStopId || f.busStopId,
      slabName: f.slabName,
      dueDate: f.dueDate || f.referenceDueDate || '',
      twoWayAmount: Number(f.amount)
    }));
}

export async function listYearAssignments(schoolId, yearId) {
  await requireYearForSchool(schoolId, yearId);
  const [assignments, feeDrafts] = await Promise.all([
    repo.findYearAssignments(schoolId, yearId),
    repo.findYearFeeDrafts(schoolId, yearId)
  ]);
  const feePool = buildFeePoolFromDrafts(feeDrafts);
  return assignments
    .filter((a) => a.status !== 'REJECTED')
    .map((a) => shapeYearAssignment(a, feePool));
}

export async function listYearEligibleStudents(schoolId, yearId, query = {}) {
  await requireYearForSchool(schoolId, yearId);
  const [enrollments, assignments, feeDrafts] = await Promise.all([
    repo.findConfirmedEnrollments(schoolId, yearId, {
      classId: query.classId,
      sectionId: query.sectionId,
      search: query.search
    }),
    repo.findYearAssignments(schoolId, yearId),
    repo.findYearFeeDrafts(schoolId, yearId)
  ]);

  const assignmentByStudent = new Map(assignments.map((a) => [a.studentId, a]));
  const feePool = buildFeePoolFromDrafts(feeDrafts);

  const rows = [];
  for (const enr of enrollments) {
    const a = assignmentByStudent.get(enr.studentId) || null;
    const statusKey = a ? a.status : 'UNASSIGNED';
    if (query.assignmentStatus && statusKey !== query.assignmentStatus) continue;

    const student = enr.student;
    const ys = a?.yearStop || a?.busStop || null;
    const stopObj = ys ? { id: a?.yearStopId || ys.id, slabName: ys.slabName } : null;
    const resolved = stopObj ? resolveFees(feePool, stopObj) : [];

    rows.push({
      studentId: enr.studentId,
      enrollmentId: enr.id,
      admissionNumber: student?.admissionNumber || '',
      studentName: student ? `${student.firstName || ''} ${student.lastName || ''}`.trim() : '',
      firstName: student?.firstName || '',
      lastName: student?.lastName || '',
      enrollmentStatus: enr.status,
      classId: enr.classId,
      className: enr.class?.name || null,
      sectionId: enr.sectionId,
      sectionName: enr.section?.name || null,
      rollNumber: enr.rollNumber || null,
      assignment: a ? shapeYearAssignment(a, feePool) : null,
      assignmentStatus: statusKey,
      previewTotalFee: resolved.reduce((s, f) => s + Number(f.amount || 0), 0)
    });
  }

  return rows;
}

async function resolveRouteAndStopEntities(schoolId, yearId, routeInput, stopInput, tx) {
  const [yearRoutes, yearStop] = await Promise.all([
    repo.findYearRoutes(schoolId, yearId, tx),
    repo.findYearStopById(schoolId, yearId, stopInput, tx)
  ]);
  const yr = yearRoutes.find((r) => r.id === routeInput || r.routeId === routeInput) || null;
  const liveStop = !yearStop
    ? await tx.busStop.findFirst({ where: { schoolId, id: stopInput } })
    : null;
  return { yr, yearStop, liveStop };
}

async function assertStudentsEligibleAndRouteReady(schoolId, yearId, studentIds, routeInput, stopInput, tx) {
  const uniqueStudents = [...new Set(studentIds)];
  const { yr, yearStop, liveStop } = await resolveRouteAndStopEntities(schoolId, yearId, routeInput, stopInput, tx);
  if (!yr || !yr.isActive) {
    throw new NotFoundError('Selected route is not active in this academic year setup');
  }

  const stopEntity = yearStop || liveStop;
  if (!stopEntity) throw new NotFoundError('Bus stop not found in active school');

  const routeKeys = [yr.id, yr.routeId].filter(Boolean);
  const stopKeys = [yearStop?.id, yearStop?.busStopId, liveStop?.id].filter(Boolean);

  const [lockedRoutes, link, enrollments] = await Promise.all([
    repo.lockYearRoutesForUpdate(schoolId, yearId, [yr.id], tx),
    tx.transportYearStopRoute.findFirst({
      where: {
        schoolId,
        academicYearId: yearId,
        OR: routeKeys.flatMap((rk) => [
          ...stopKeys.map((sk) => ({ yearRouteId: rk, yearStopId: sk })),
          ...stopKeys.map((sk) => ({ routeId: rk, busStopId: sk }))
        ])
      }
    }),
    repo.findConfirmedEnrollments(schoolId, yearId, { studentIds: uniqueStudents }, tx)
  ]);

  const lockedYr = lockedRoutes[0] || yr;
  if (!lockedYr.isActive) {
    throw new NotFoundError('Selected route is not active in this academic year setup');
  }
  if (!link) {
    throw new ValidationError(`Bus stop '${stopEntity.stopName}' is not served by this route in the selected academic year`);
  }

  const enrollmentByStudent = new Map(enrollments.map((e) => [e.studentId, e]));
  for (const sid of uniqueStudents) {
    if (!enrollmentByStudent.has(sid)) {
      throw new ConflictError(
        `Student ${sid} does not have a confirmed active/promoted/retained enrolment in the selected academic year.`
      );
    }
  }

  const occupied = await repo.countOccupiedOnYearRoute(schoolId, yearId, yr.id, uniqueStudents, tx);
  if (occupied + uniqueStudents.length > lockedYr.capacity) {
    throw new ConflictError(
      `Cannot assign: route '${lockedYr.name || yr.id}' capacity is ${lockedYr.capacity} and would reach ${occupied + uniqueStudents.length}`
    );
  }

  return {
    uniqueStudents,
    enrollmentByStudent,
    yearRoute: yr,
    resolvedRouteId: yr.routeId || null,
    resolvedYearRouteId: yr.id,
    resolvedBusStopId: yearStop ? (yearStop.busStopId || null) : liveStop.id,
    resolvedYearStopId: yearStop?.id || null
  };
}

export async function createYearAssignments(schoolId, yearId, data, actor = {}) {
  const { targetYear, setup } = await requireDraftSetup(schoolId, yearId);
  const routeInput = data.yearRouteId || data.routeId;
  const stopInput = data.yearStopId || data.busStopId;

  const saved = await baseRepo.runTransaction(async (tx) => {
    const {
      uniqueStudents,
      enrollmentByStudent,
      resolvedRouteId,
      resolvedYearRouteId,
      resolvedBusStopId,
      resolvedYearStopId
    } = await assertStudentsEligibleAndRouteReady(schoolId, yearId, data.studentIds, routeInput, stopInput, tx);

    const results = [];
    for (const studentId of uniqueStudents) {
      const enrollment = enrollmentByStudent.get(studentId);
      const row = await tx.transportYearAssignment.upsert({
        where: { schoolId_academicYearId_studentId: { schoolId, academicYearId: yearId, studentId } },
        create: {
          schoolId,
          academicYearId: yearId,
          setupId: setup.id,
          studentId,
          enrollmentId: enrollment.id,
          routeId: resolvedRouteId,
          busStopId: resolvedBusStopId,
          yearRouteId: resolvedYearRouteId,
          yearStopId: resolvedYearStopId,
          travelMode: data.travelMode || 'Pickup & Drop',
          effectFrom: data.effectFrom || targetYear.startDate,
          status: 'PROPOSED',
          source: 'MANUAL',
          notes: data.notes || null
        },
        update: {
          setupId: setup.id,
          enrollmentId: enrollment.id,
          routeId: resolvedRouteId,
          busStopId: resolvedBusStopId,
          yearRouteId: resolvedYearRouteId,
          yearStopId: resolvedYearStopId,
          travelMode: data.travelMode || 'Pickup & Drop',
          effectFrom: data.effectFrom || targetYear.startDate,
          status: 'PROPOSED',
          source: 'MANUAL',
          decidedById: null,
          decidedAt: null,
          notes: data.notes || null
        }
      });
      results.push(row);
    }

    await writeAudit(
      schoolId,
      actor,
      'TransportYearAssignment',
      results[0]?.id || setup.id,
      'CREATE_TRANSPORT_YEAR_ASSIGNMENT',
      {
        academicYearId: yearId,
        label: targetYear.label,
        studentIds: uniqueStudents,
        routeId: resolvedRouteId,
        yearRouteId: resolvedYearRouteId,
        busStopId: resolvedBusStopId,
        yearStopId: resolvedYearStopId
      },
      tx
    );

    return results;
  }, { timeout: 60000 });

  return { count: saved.length, assignmentIds: saved.map((r) => r.id) };
}

export async function updateYearAssignment(schoolId, yearId, id, data, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearAssignmentById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Year assignment not found');

  const routeInput = data.yearRouteId || data.routeId;
  const stopInput = data.yearStopId || data.busStopId;

  const updated = await baseRepo.runTransaction(async (tx) => {
    const {
      enrollmentByStudent,
      resolvedRouteId,
      resolvedYearRouteId,
      resolvedBusStopId,
      resolvedYearStopId
    } = await assertStudentsEligibleAndRouteReady(schoolId, yearId, [existing.studentId], routeInput, stopInput, tx);

    const row = await tx.transportYearAssignment.update({
      where: { schoolId_id: { schoolId, id } },
      data: {
        enrollmentId: enrollmentByStudent.get(existing.studentId).id,
        routeId: resolvedRouteId,
        busStopId: resolvedBusStopId,
        yearRouteId: resolvedYearRouteId,
        yearStopId: resolvedYearStopId,
        travelMode: data.travelMode || 'Pickup & Drop',
        effectFrom: data.effectFrom ?? existing.effectFrom,
        notes: data.notes !== undefined ? data.notes : existing.notes
      }
    });

    await writeAudit(
      schoolId,
      actor,
      'TransportYearAssignment',
      id,
      'UPDATE_TRANSPORT_YEAR_ASSIGNMENT',
      { academicYearId: yearId, label: targetYear.label, yearRouteId: resolvedYearRouteId, yearStopId: resolvedYearStopId },
      tx
    );
    return row;
  });

  const [full, feeDrafts] = await Promise.all([
    repo.findYearAssignmentById(schoolId, yearId, updated.id),
    repo.findYearFeeDrafts(schoolId, yearId)
  ]);
  return shapeYearAssignment(full, buildFeePoolFromDrafts(feeDrafts));
}

export async function deleteYearAssignment(schoolId, yearId, id, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const existing = await repo.findYearAssignmentById(schoolId, yearId, id);
  if (!existing) throw new NotFoundError('Year assignment not found');

  await prisma.transportYearAssignment.delete({ where: { schoolId_id: { schoolId, id } } });
  await writeAudit(
    schoolId,
    actor,
    'TransportYearAssignment',
    id,
    'DELETE_TRANSPORT_YEAR_ASSIGNMENT',
    { academicYearId: yearId, label: targetYear.label, studentId: existing.studentId }
  );

  return { message: 'Assignment removed from year setup', id };
}

export async function decideYearAssignments(schoolId, yearId, assignmentIds, decisionStatus, notes = null, actor = {}) {
  const { targetYear } = await requireDraftSetup(schoolId, yearId);
  const uniqueIds = [...new Set(assignmentIds)];

  const result = await baseRepo.runTransaction(async (tx) => {
    const targets = await tx.transportYearAssignment.findMany({
      where: { schoolId, academicYearId: yearId, id: { in: uniqueIds } }
    });
    if (targets.length !== uniqueIds.length) {
      throw new NotFoundError('One or more year assignments were not found in this academic year');
    }

    if (decisionStatus === 'APPROVED') {
      const routeKeys = [...new Set(targets.map((t) => t.yearRouteId || t.routeId).filter(Boolean))];
      const [allYearRoutes, lockedRoutes, enrollments, links] = await Promise.all([
        repo.findYearRoutes(schoolId, yearId, tx),
        repo.lockYearRoutesForUpdate(schoolId, yearId, routeKeys, tx),
        repo.findConfirmedEnrollments(schoolId, yearId, { studentIds: targets.map((t) => t.studentId) }, tx),
        repo.findYearStopLinks(schoolId, yearId, {}, tx)
      ]);
      const yrByAny = new Map();
      for (const r of [...allYearRoutes, ...lockedRoutes]) {
        yrByAny.set(r.id, r);
        if (r.routeId) yrByAny.set(r.routeId, r);
      }

      const enrSet = new Set(enrollments.map((e) => e.studentId));
      const linkSet = new Set();
      for (const l of links) {
        const rKeys = [l.yearRouteId, l.routeId].filter(Boolean);
        const sKeys = [l.yearStopId, l.busStopId].filter(Boolean);
        for (const rk of rKeys) for (const sk of sKeys) linkSet.add(`${sk}:${rk}`);
      }

      const byYearRouteId = new Map();
      for (const t of targets) {
        if (!enrSet.has(t.studentId)) {
          throw new ConflictError(`Student ${t.studentId} does not have a confirmed enrolment in ${targetYear.label}`);
        }
        const yr = yrByAny.get(t.yearRouteId) || yrByAny.get(t.routeId);
        if (!yr || !yr.isActive) {
          throw new ConflictError(`Route is inactive or missing in ${targetYear.label}`);
        }
        const sKey = t.yearStopId || t.busStopId;
        const stopIds = [a.yearStopId, a.busStopId].filter(Boolean);
        if (!stopIds.some((s) => linkSet.has(`${s}:${yr.id}`) || (yr.routeId && linkSet.has(`${s}:${yr.routeId}`)))) {
          throw new ValidationError('Stop is not linked to route in this academic year');
        }
        if (!byYearRouteId.has(yr.id)) byYearRouteId.set(yr.id, []);
        byYearRouteId.get(yr.id).push(t.studentId);
      }

      for (const [yrId, sIds] of byYearRouteId.entries()) {
        const yr = yrByAny.get(yrId);
        const others = await repo.countOccupiedOnYearRoute(schoolId, yearId, yrId, sIds, tx);
        if (others + sIds.length > yr.capacity) {
          throw new ConflictError(
            `Cannot approve: route '${yr.name || yrId}' capacity ${yr.capacity} exceeded (${others + sIds.length})`
          );
        }
      }
    }

    await tx.transportYearAssignment.updateMany({
      where: { schoolId, academicYearId: yearId, id: { in: uniqueIds } },
      data: {
        status: decisionStatus,
        decidedById: actor?.id || actor?.userId || null,
        decidedAt: new Date(),
        ...(notes !== null ? { notes } : {})
      }
    });

    await writeAudit(
      schoolId,
      actor,
      'TransportYearAssignment',
      uniqueIds[0],
      decisionStatus === 'APPROVED' ? 'APPROVE_TRANSPORT_YEAR_ASSIGNMENTS' : 'REJECT_TRANSPORT_YEAR_ASSIGNMENTS',
      { academicYearId: yearId, label: targetYear.label, assignmentIds: uniqueIds, count: uniqueIds.length },
      tx
    );

    return { count: uniqueIds.length, status: decisionStatus };
  }, { timeout: 60000 });

  return result;
}

/**
 * Section 4: Refreshes eligible proposals:
 * 1) Automatically removes any existing assignment whose student lost confirmed eligibility.
 * 2) Creates PROPOSED (source CARRIED) rows for live-mapped students who are now confirmed eligible.
 * Never modifies existing eligible PROPOSED, APPROVED, or REJECTED rows.
 */
export async function refreshTransportYearProposals(schoolId, yearId, actor = {}) {
  const { targetYear, setup } = await requireDraftSetup(schoolId, yearId);

  const summary = await baseRepo.runTransaction(async (tx) => {
    const [liveMapped, enrollments, existingAssignments, yearRoutes, yearStops, stopLinks] = await Promise.all([
      tx.student.findMany({
        where: { schoolId, transportRouteId: { not: null }, busStopId: { not: null } },
        select: { id: true, transportRouteId: true, busStopId: true, travelMode: true }
      }),
      repo.findConfirmedEnrollments(schoolId, yearId, {}, tx),
      repo.findYearAssignments(schoolId, yearId, {}, tx),
      repo.findYearRoutes(schoolId, yearId, tx),
      repo.findYearStops(schoolId, yearId, tx),
      repo.findYearStopLinks(schoolId, yearId, {}, tx)
    ]);

    const enrByStudent = new Map(enrollments.map((e) => [e.studentId, e]));

    // Remove assignments whose students lost eligibility (graduated, transferred, withdrawn, reverted to draft)
    const staleIneligibleIds = existingAssignments
      .filter((a) => !enrByStudent.has(a.studentId))
      .map((a) => a.id);
    if (staleIneligibleIds.length > 0) {
      await tx.transportYearAssignment.deleteMany({
        where: { schoolId, academicYearId: yearId, id: { in: staleIneligibleIds } }
      });
    }

    const remainingAssignments = existingAssignments.filter((a) => enrByStudent.has(a.studentId));
    const existingByStudent = new Set(remainingAssignments.map((a) => a.studentId));

    const routeByAny = new Map();
    for (const r of yearRoutes) {
      routeByAny.set(r.id, r);
      if (r.routeId) routeByAny.set(r.routeId, r);
    }
    const stopByAny = new Map();
    for (const s of yearStops) {
      stopByAny.set(s.id, s);
      if (s.busStopId) stopByAny.set(s.busStopId, s);
    }
    const linkSet = new Set();
    for (const l of stopLinks) {
      const rKeys = [l.yearRouteId, l.routeId].filter(Boolean);
      const sKeys = [l.yearStopId, l.busStopId].filter(Boolean);
      for (const rk of rKeys) for (const sk of sKeys) linkSet.add(`${sk}:${rk}`);
    }

    const candidatesByYrId = new Map();
    let skippedAlreadyPresent = 0;
    let skippedNotEligible = 0;
    let skippedNotLinked = 0;

    for (const s of liveMapped) {
      if (existingByStudent.has(s.id)) {
        skippedAlreadyPresent += 1;
        continue;
      }
      const enr = enrByStudent.get(s.id);
      if (!enr) {
        skippedNotEligible += 1;
        continue;
      }
      const yr = routeByAny.get(s.transportRouteId) || null;
      const ys = stopByAny.get(s.busStopId) || null;
      const rKey = yr?.id || s.transportRouteId;
      const sKey = ys?.id || s.busStopId;
      if (!yr || !linkSet.has(`${sKey}:${rKey}`)) {
        skippedNotLinked += 1;
        continue;
      }
      if (!candidatesByYrId.has(yr.id)) candidatesByYrId.set(yr.id, []);
      candidatesByYrId.get(yr.id).push({ student: s, enrollment: enr, yr, ys });
    }

    const toCreate = [];
    let skippedOverCapacity = 0;
    const candidateYrIds = [...candidatesByYrId.keys()];
    if (candidateYrIds.length > 0) {
      const lockedRoutes = await repo.lockYearRoutesForUpdate(schoolId, yearId, candidateYrIds, tx);
      const lockedMap = new Map(lockedRoutes.map((r) => [r.id, r]));

      for (const yrId of candidateYrIds.sort()) {
        const list = candidatesByYrId.get(yrId);
        const yr = lockedMap.get(yrId) || list[0].yr;
        if (!yr || !yr.isActive) {
          skippedNotLinked += list.length;
          continue;
        }
        const occupied = await repo.countOccupiedOnYearRoute(schoolId, yearId, yrId, [], tx);
        let free = Math.max(0, Number(yr.capacity || 0) - occupied);
        for (const item of list) {
          if (free <= 0) {
            skippedOverCapacity += 1;
            continue;
          }
          free -= 1;
          toCreate.push({
            schoolId,
            academicYearId: yearId,
            setupId: setup.id,
            studentId: item.student.id,
            enrollmentId: item.enrollment.id,
            routeId: item.yr.routeId || item.student.transportRouteId || null,
            busStopId: item.ys?.busStopId || item.student.busStopId || null,
            yearRouteId: item.yr.id,
            yearStopId: item.ys?.id || null,
            travelMode: item.student.travelMode || 'Pickup & Drop',
            effectFrom: targetYear.startDate,
            status: 'PROPOSED',
            source: 'CARRIED',
            carriedFromYearId: setup.sourceYearId || null
          });
        }
      }
    }

    if (toCreate.length > 0) {
      await tx.transportYearAssignment.createMany({ data: toCreate, skipDuplicates: true });
    }

    await writeAudit(
      schoolId,
      actor,
      'TransportYearSetup',
      setup.id,
      'REFRESH_TRANSPORT_YEAR_PROPOSALS',
      {
        academicYearId: yearId,
        label: targetYear.label,
        created: toCreate.length,
        removedIneligible: staleIneligibleIds.length,
        skippedAlreadyPresent,
        skippedNotEligible,
        skippedNotLinked,
        skippedOverCapacity
      },
      tx
    );

    return {
      created: toCreate.length,
      removedIneligible: staleIneligibleIds.length,
      skippedAlreadyPresent,
      skippedNotEligible,
      skippedNotLinked,
      skippedOverCapacity
    };
  }, { timeout: 60000 });

  return summary;
}

// ============================================================
// ACTIVATION GUARD & LIFECYCLE HOOK FOR academic-year.service.js (A1-A6, D4-D5, B6)
// ============================================================

/**
 * A2 guard: Runs BEFORE makeCurrent alters any AcademicYear flags.
 * Section 3: If and only if transport_year_setups does not exist yet (P2021),
 * logs one clear warning and treats as legacy no-setup; any other error still propagates.
 */
export async function guardTransportYearActivation(schoolId, yearId, tx = prisma) {
  const { missingTable, setup } = await findSetupSafelyForLegacyDeploy(schoolId, yearId, tx);
  if (missingTable || !setup || setup.status === 'CANCELLED' || setup.status === 'ACTIVATED') {
    return;
  }
  if (setup.status === 'DRAFT' || setup.status !== 'APPROVED') {
    const year = await tx.academicYear.findFirst({ where: { schoolId, id: yearId }, select: { label: true } });
    const evalData = year ? await evaluateYearReadiness(schoolId, { id: yearId, ...year }, setup, tx) : { blockers: [] };
    const summary = evalData.blockers.map((b) => b.message).slice(0, 3).join('; ');
    throw new ConflictError(
      `Cannot activate academic year ${year?.label || yearId}: Transport year setup is in '${setup.status}' status. Approve or cancel the Transport year setup first.${summary ? ` Blockers: ${summary}` : ''}`
    );
  }
}

/**
 * Preserves outgoing year's live transport assignments & configuration in TransportYear* tables (D4).
 */
async function snapshotOutgoingYear(schoolId, outgoingYearId, tx) {
  if (!outgoingYearId) return;
  const existingOutgoingAssignments = await tx.transportYearAssignment.count({
    where: { schoolId, academicYearId: outgoingYearId }
  });
  if (existingOutgoingAssignments > 0) return;

  const outgoingYear = await tx.academicYear.findFirst({
    where: { schoolId, id: outgoingYearId },
    select: { id: true, startDate: true, endDate: true }
  });
  if (!outgoingYear) return;

  const [mappedStudents, outgoingRoutes, outgoingLinks, outgoingFees, outgoingEnrollments] = await Promise.all([
    tx.student.findMany({
      where: { schoolId, transportRouteId: { not: null }, busStopId: { not: null } },
      select: { id: true, transportRouteId: true, busStopId: true, travelMode: true, transportEffectFrom: true }
    }),
    tx.transportRoute.findMany({ where: { schoolId } }),
    tx.busStopRoute.findMany({ where: { schoolId } }),
    tx.busFee.findMany({
      where: { schoolId, dueDate: { gte: outgoingYear.startDate, lte: outgoingYear.endDate } }
    }),
    tx.studentAcademicYearEnrollment.findMany({
      where: { schoolId, academicYearId: outgoingYearId },
      select: { id: true, studentId: true }
    })
  ]);

  let outgoingSetup = await repo.findSetup(schoolId, outgoingYearId, tx);
  if (!outgoingSetup && (mappedStudents.length > 0 || outgoingRoutes.length > 0)) {
    outgoingSetup = await tx.transportYearSetup.create({
      data: {
        schoolId,
        academicYearId: outgoingYearId,
        status: 'ACTIVATED',
        activatedAt: new Date(),
        notes: 'Auto-snapshotted outgoing year transport history before year transition'
      }
    });
  }

  if (outgoingSetup && outgoingRoutes.length > 0) {
    await tx.transportYearRoute.createMany({
      data: outgoingRoutes.map((r) => ({
        schoolId,
        academicYearId: outgoingYearId,
        setupId: outgoingSetup.id,
        routeId: r.id,
        draftKey: buildYearRouteDraftKey(r.name, r.vehicleId),
        vehicleId: r.vehicleId,
        driverName: r.driverName,
        driverPhone: r.driverPhone,
        capacity: r.capacity,
        name: r.name,
        routeNumber: r.routeNumber,
        isActive: true
      })),
      skipDuplicates: true
    });
  }

  if (outgoingSetup && outgoingLinks.length > 0) {
    await tx.transportYearStopRoute.createMany({
      data: outgoingLinks.map((l) => ({
        schoolId,
        academicYearId: outgoingYearId,
        setupId: outgoingSetup.id,
        busStopId: l.busStopId,
        routeId: l.routeId
      })),
      skipDuplicates: true
    });
  }

  if (outgoingSetup && outgoingFees.length > 0) {
    for (const f of outgoingFees) {
      const existingDraft = await tx.transportYearBusFeeDraft.findFirst({
        where: { schoolId, academicYearId: outgoingYearId, sourceBusFeeId: f.id }
      });
      if (!existingDraft) {
        await tx.transportYearBusFeeDraft.create({
          data: {
            schoolId,
            academicYearId: outgoingYearId,
            setupId: outgoingSetup.id,
            kind: f.kind,
            busStopId: f.busStopId,
            slabName: f.slabName,
            targetKey: buildFeeTargetKey(f.kind, f.busStopId, f.slabName),
            dueDate: f.dueDate,
            amount: f.twoWayAmount,
            sourceBusFeeId: f.id,
            publishedBusFeeId: f.id,
            status: 'PUBLISHED'
          }
        });
      }
    }
  }

  if (mappedStudents.length > 0) {
    const enrMap = new Map(outgoingEnrollments.map((e) => [e.studentId, e.id]));
    await tx.transportYearAssignment.createMany({
      data: mappedStudents.map((s) => ({
        schoolId,
        academicYearId: outgoingYearId,
        setupId: outgoingSetup?.id || null,
        studentId: s.id,
        enrollmentId: enrMap.get(s.id) || null,
        routeId: s.transportRouteId,
        busStopId: s.busStopId,
        travelMode: s.travelMode || 'Pickup & Drop',
        effectFrom: s.transportEffectFrom || null,
        status: 'ENDED',
        source: 'CARRIED'
      })),
      skipDuplicates: true
    });
  }
}

/**
 * A1–A6: Activates an APPROVED transport year inside makeCurrent's transaction.
 * Follows the exact 8-step order from Section 4.5. Never creates invoices during activation.
 */
export async function activateTransportYear(schoolId, yearId, tx, actor = {}, outgoingYearId = null) {
  const { missingTable, setup } = await findSetupSafelyForLegacyDeploy(schoolId, yearId, tx);
  if (missingTable || !setup || setup.status === 'CANCELLED') {
    return { action: 'NO_SETUP_LEGACY_PRESERVED' }; // A1
  }
  if (setup.status === 'ACTIVATED') {
    return { action: 'ALREADY_ACTIVATED_NOOP' }; // A6
  }
  if (setup.status !== 'APPROVED') {
    throw new ConflictError(
      `Cannot activate transport year setup in '${setup.status}' state. Approve or cancel it first.`
    );
  }

  const targetYear = await tx.academicYear.findFirst({ where: { schoolId, id: yearId } });
  if (!targetYear) throw new NotFoundError('Academic year not found in active school');

  // 1. Revalidate (E5, D3, B1) inside lock
  const yearRoutes = await repo.findYearRoutes(schoolId, yearId, tx);
  await repo.lockYearRoutesForUpdate(schoolId, yearId, yearRoutes.map((r) => r.id), tx);

  const [yearStops, stopLinks, feeDrafts, assignments, enrollments, allYears] = await Promise.all([
    repo.findYearStops(schoolId, yearId, tx),
    repo.findYearStopLinks(schoolId, yearId, {}, tx),
    repo.findYearFeeDrafts(schoolId, yearId, {}, tx),
    repo.findYearAssignments(schoolId, yearId, {}, tx),
    repo.findConfirmedEnrollments(schoolId, yearId, {}, tx),
    tx.academicYear.findMany({ where: { schoolId }, select: { id: true, label: true, startDate: true, endDate: true, status: true } })
  ]);

  const feeErrors = validateDraftFeeCollection(feeDrafts, targetYear, allYears);
  if (feeErrors.length > 0) {
    throw new ConflictError(`Transport activation failed fee validation: ${feeErrors[0].message}`);
  }

  const enrByStudent = new Map(enrollments.map((e) => [e.studentId, e]));
  const yrByAny = new Map();
  for (const r of yearRoutes) {
    yrByAny.set(r.id, r);
    if (r.routeId) yrByAny.set(r.routeId, r);
  }
  const linkSet = new Set();
  for (const l of stopLinks) {
    const rKeys = [l.yearRouteId, l.routeId].filter(Boolean);
    const sKeys = [l.yearStopId, l.busStopId].filter(Boolean);
    for (const rk of rKeys) for (const sk of sKeys) linkSet.add(`${sk}:${rk}`);
  }
  const approvedAssignments = assignments.filter((a) => a.status === 'APPROVED');

  const routeOccupancy = new Map();
  for (const a of approvedAssignments) {
    if (!enrByStudent.has(a.studentId)) {
      throw new ConflictError(
        `Activation blocked: student ${a.studentId} does not have a confirmed enrolment in ${targetYear.label}.`
      );
    }
    const yr = yrByAny.get(a.yearRouteId) || yrByAny.get(a.routeId);
    if (!yr || !yr.isActive) {
      throw new ConflictError(`Activation blocked: route '${yr?.name || a.yearRouteId || a.routeId}' is inactive or missing.`);
    }
    const sKey = a.yearStopId || a.busStopId;
    const stopIds = [a.yearStopId, a.busStopId].filter(Boolean);
    if (!stopIds.some((s) => linkSet.has(`${s}:${yr.id}`) || (yr.routeId && linkSet.has(`${s}:${yr.routeId}`)))) {
      throw new ConflictError(`Activation blocked: stop ${sKey} is not linked to route ${yr.name || yr.id}.`);
    }
    const nextOcc = (routeOccupancy.get(yr.id) || 0) + 1;
    if (nextOcc > yr.capacity) {
      throw new ConflictError(`Activation blocked: route '${yr.name || yr.id}' capacity ${yr.capacity} exceeded.`);
    }
    routeOccupancy.set(yr.id, nextOcc);
  }

  // 2. Snapshot outgoing year (D4)
  if (outgoingYearId && outgoingYearId !== yearId) {
    await snapshotOutgoingYear(schoolId, outgoingYearId, tx);
  }

  // 3. Stamp legacy NULL-year rows (B6 / G2); abort if any unresolved Pending rows exist
  const stampResult = await stampLegacyNullTransportYears(schoolId, tx);
  if (stampResult.unresolvedPendingInvoices.length > 0) {
    const sample = stampResult.unresolvedPendingInvoices.map((i) => `${i.feeName} (${i.dueDate || 'no due date'})`).slice(0, 3).join(', ');
    throw new ConflictError(
      `Cannot activate ${targetYear.label}: ${stampResult.unresolvedPendingInvoices.length} unresolved legacy Pending transport invoice(s) cannot map to a single academic year: ${sample}`
    );
  }

  // 4a. Materialize year stops into live BusStop (reusing existing BusStop by case-insensitive name; updating carried stops)
  const resolvedStopIdByYearStopId = new Map();
  let createdStopsCount = 0;
  for (const ys of yearStops) {
    if (ys.busStopId) {
      const nameClash = await tx.busStop.findFirst({
        where: { schoolId, id: { not: ys.busStopId }, stopName: { equals: ys.stopName.trim(), mode: 'insensitive' } }
      });
      if (!nameClash && tx.busStop?.update) {
        await tx.busStop.update({
          where: { schoolId_id: { schoolId, id: ys.busStopId } },
          data: {
            stopName: ys.stopName.trim(),
            slabName: ys.slabName || null,
            geocode: ys.geocode || null
          }
        });
      }
      resolvedStopIdByYearStopId.set(ys.id, ys.busStopId);
    } else {
      let liveStop = await tx.busStop.findFirst({
        where: { schoolId, stopName: { equals: ys.stopName.trim(), mode: 'insensitive' } }
      });
      if (!liveStop) {
        liveStop = await tx.busStop.create({
          data: {
            schoolId,
            stopName: ys.stopName.trim(),
            slabName: ys.slabName || null,
            geocode: ys.geocode || null
          }
        });
        createdStopsCount += 1;
      }
      if (tx.transportYearStop?.update) {
        await tx.transportYearStop.update({
          where: { schoolId_id: { schoolId, id: ys.id } },
          data: { busStopId: liveStop.id }
        });
      }
      resolvedStopIdByYearStopId.set(ys.id, liveStop.id);
    }
  }

  // 4b. Materialize year routes (creating live TransportRoute once for brand-new year routes)
  const resolvedRouteIdByYearRouteId = new Map();
  let createdRoutesCount = 0;
  for (const yr of yearRoutes) {
    if (yr.routeId) {
      await tx.transportRoute.update({
        where: { schoolId_id: { schoolId, id: yr.routeId } },
        data: {
          vehicleId: yr.vehicleId || null,
          driverName: yr.driverName || null,
          driverPhone: yr.driverPhone || null,
          capacity: yr.capacity,
          ...(yr.name ? { name: yr.name } : {}),
          ...(yr.routeNumber !== undefined ? { routeNumber: yr.routeNumber } : {})
        }
      });
      resolvedRouteIdByYearRouteId.set(yr.id, yr.routeId);
    } else {
      const createdLiveRoute = await tx.transportRoute.create({
        data: {
          schoolId,
          vehicleId: yr.vehicleId || null,
          name: yr.name || 'New Route',
          routeNumber: yr.routeNumber || null,
          driverName: yr.driverName || null,
          driverPhone: yr.driverPhone || null,
          capacity: yr.capacity || 30
        }
      });
      createdRoutesCount += 1;
      await tx.transportYearRoute.update({
        where: { schoolId_id: { schoolId, id: yr.id } },
        data: { routeId: createdLiveRoute.id }
      });
      resolvedRouteIdByYearRouteId.set(yr.id, createdLiveRoute.id);
    }
  }

  // 4c. Resolve stop-route pairs & replace live BusStopRoute links
  const resolvedPairs = [];
  for (const l of stopLinks) {
    const finalStopId = (l.yearStopId && resolvedStopIdByYearStopId.get(l.yearStopId)) || l.busStopId;
    const finalRouteId = (l.yearRouteId && resolvedRouteIdByYearRouteId.get(l.yearRouteId)) || l.routeId;
    if (!finalStopId || !finalRouteId) continue;
    if (!l.busStopId || !l.routeId) {
      await tx.transportYearStopRoute.update({
        where: { schoolId_id: { schoolId, id: l.id } },
        data: { busStopId: finalStopId, routeId: finalRouteId }
      });
    }
    resolvedPairs.push({ busStopId: finalStopId, routeId: finalRouteId });
  }

  const liveLinks = await tx.busStopRoute.findMany({ where: { schoolId } });
  const wantedPairSet = new Set(resolvedPairs.map((l) => `${l.busStopId}:${l.routeId}`));
  const toDeleteLinkIds = liveLinks.filter((l) => !wantedPairSet.has(`${l.busStopId}:${l.routeId}`)).map((l) => l.id);
  if (toDeleteLinkIds.length > 0) {
    await tx.busStopRoute.deleteMany({ where: { schoolId, id: { in: toDeleteLinkIds } } });
  }
  if (resolvedPairs.length > 0) {
    await tx.busStopRoute.createMany({
      data: resolvedPairs.map((l) => ({ schoolId, busStopId: l.busStopId, routeId: l.routeId })),
      skipDuplicates: true
    });
  }

  // 5. Publish fee drafts into bus_fees (recording publishedBusFeeId). NO billing sync here!
  for (const draft of feeDrafts) {
    const resolvedStopId = draft.kind === 'STOP'
      ? ((draft.yearStopId && resolvedStopIdByYearStopId.get(draft.yearStopId)) || draft.busStopId || null)
      : null;

    let existingFee = draft.publishedBusFeeId
      ? await tx.busFee.findFirst({ where: { schoolId, id: draft.publishedBusFeeId } })
      : null;

    if (!existingFee) {
      const matchWhere = { schoolId, kind: draft.kind, dueDate: draft.dueDate };
      if (draft.kind === 'STOP') matchWhere.busStopId = resolvedStopId;
      else matchWhere.slabName = { equals: draft.slabName, mode: 'insensitive' };
      existingFee = await tx.busFee.findFirst({ where: matchWhere });
    }

    let publishedId = existingFee?.id || null;
    if (existingFee) {
      await tx.busFee.update({
        where: { schoolId_id: { schoolId, id: existingFee.id } },
        data: { oneWayAmount: draft.amount, twoWayAmount: draft.amount }
      });
    } else {
      const createdFee = await tx.busFee.create({
        data: {
          schoolId,
          kind: draft.kind,
          busStopId: resolvedStopId,
          slabName: draft.kind === 'SLAB' ? draft.slabName : null,
          dueDate: draft.dueDate,
          oneWayAmount: draft.amount,
          twoWayAmount: draft.amount
        }
      });
      publishedId = createdFee.id;
    }

    await tx.transportYearBusFeeDraft.update({
      where: { schoolId_id: { schoolId, id: draft.id } },
      data: {
        ...(draft.kind === 'STOP' && resolvedStopId ? { busStopId: resolvedStopId, targetKey: `STOP:${resolvedStopId}` } : {}),
        publishedBusFeeId: publishedId,
        status: 'PUBLISHED'
      }
    });
  }

  // 6. Mirror APPROVED assignments onto live Student columns (pickupStopId = null)
  const approvedStudentIds = [];
  for (const a of approvedAssignments) {
    const finalRouteId = (a.yearRouteId && resolvedRouteIdByYearRouteId.get(a.yearRouteId)) || a.routeId;
    const finalStopId = (a.yearStopId && resolvedStopIdByYearStopId.get(a.yearStopId)) || a.busStopId;
    if (!a.routeId || !a.busStopId) {
      await tx.transportYearAssignment.update({
        where: { schoolId_id: { schoolId, id: a.id } },
        data: { routeId: finalRouteId, busStopId: finalStopId }
      });
    }
    approvedStudentIds.push(a.studentId);
    await tx.student.update({
      where: { schoolId_id: { schoolId, id: a.studentId } },
      data: {
        transportRouteId: finalRouteId,
        busStopId: finalStopId,
        travelMode: a.travelMode || 'Pickup & Drop',
        transportEffectFrom: a.effectFrom || targetYear.startDate,
        pickupStopId: null
      }
    });
  }

  // 7. Clear live Transport columns for everyone without an APPROVED assignment (D5)
  await tx.student.updateMany({
    where: {
      schoolId,
      ...(approvedStudentIds.length > 0 ? { id: { notIn: approvedStudentIds } } : {})
    },
    data: {
      transportRouteId: null,
      busStopId: null,
      travelMode: null,
      transportEffectFrom: null,
      pickupStopId: null
    }
  });

  // 8. Mark setup ACTIVATED + audit (C6)
  await repo.updateSetup(
    schoolId,
    setup.id,
    { status: 'ACTIVATED', activatedAt: new Date() },
    tx
  );

  await writeAudit(
    schoolId,
    actor,
    'TransportYearSetup',
    setup.id,
    'ACTIVATE_TRANSPORT_YEAR_SETUP',
    {
      academicYearId: yearId,
      label: targetYear.label,
      approvedStudentsMirrored: approvedStudentIds.length,
      publishedFeeDrafts: feeDrafts.length,
      createdRoutes: createdRoutesCount,
      createdStops: createdStopsCount,
      stampedLegacyStructures: stampResult.stampedStructures,
      stampedLegacyInvoices: stampResult.stampedInvoices
    },
    tx
  );

  return {
    action: 'ACTIVATED',
    approvedStudentsMirrored: approvedStudentIds.length,
    publishedFeeDrafts: feeDrafts.length,
    createdRoutes: createdRoutesCount,
    createdStops: createdStopsCount,
    stampResult
  };
}

// ============================================================
// INVOICE GENERATION (ONLY CURRENT + ACTIVATED) & LEGACY STAMPING
// ============================================================

export async function generateTransportInvoicesForYear(schoolId, yearId, actor = {}) {
  const targetYear = await requireYearForSchool(schoolId, yearId);
  if (!targetYear.isCurrent) {
    throw new ConflictError(
      `Cannot generate invoices for ${targetYear.label}: invoices can only be generated when the academic year is current.`
    );
  }
  const setup = await repo.findSetup(schoolId, yearId);
  if (!setup || setup.status !== 'ACTIVATED') {
    throw new ConflictError(
      `Cannot generate invoices for ${targetYear.label}: Transport year setup must be ACTIVATED first.`
    );
  }

  const syncResult = await baseRepo.runTransaction(async (tx) => {
    const [approvedAssignments, confirmedEnrollments] = await Promise.all([
      repo.findYearAssignments(schoolId, yearId, { status: 'APPROVED' }, tx),
      repo.findConfirmedEnrollments(schoolId, yearId, {}, tx)
    ]);

    const confirmedSet = new Set(confirmedEnrollments.map((e) => e.studentId));
    for (const a of approvedAssignments) {
      if (!confirmedSet.has(a.studentId)) {
        throw new ConflictError(
          `Cannot generate invoice for student ${a.studentId}: confirmed enrolment missing in ${targetYear.label}.`
        );
      }
    }

    const approvedStudentIds = approvedAssignments.map((a) => a.studentId);
    const res = await syncTransportInvoices(
      schoolId,
      approvedStudentIds,
      { academicYearId: yearId, yearScope: targetYear },
      tx
    );

    await writeAudit(
      schoolId,
      actor,
      'TransportYearSetup',
      setup.id,
      'GENERATE_TRANSPORT_YEAR_INVOICES',
      { academicYearId: yearId, label: targetYear.label, studentCount: approvedStudentIds.length, ...res },
      tx
    );

    return { studentCount: approvedStudentIds.length, ...res };
  }, { timeout: 60000 });

  return syncResult;
}

export async function stampLegacyTransportYears(schoolId, actor = {}) {
  needTenant(schoolId, 'stamp legacy transport invoices');
  const result = await baseRepo.runTransaction(async (tx) => {
    const res = await stampLegacyNullTransportYears(schoolId, tx);
    await writeAudit(
      schoolId,
      actor,
      'TransportYearSetup',
      schoolId,
      'STAMP_LEGACY_NULL_TRANSPORT_YEARS',
      {
        stampedStructures: res.stampedStructures,
        stampedInvoices: res.stampedInvoices,
        unresolvedCount: res.unresolvedInvoices.length + res.unresolvedStructures.length
      },
      tx
    );
    return res;
  }, { timeout: 60000 });
  return result;
}
