import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const SCHOOL_A = '11111111-1111-4111-8111-111111111111';
const SCHOOL_B = '22222222-2222-4222-8222-222222222222';
const ADMIN_A = '33333333-3333-4333-8333-333333333331';
const YEAR_PREV = '99999999-9999-4999-8999-999999999990';
const YEAR_CURR = '99999999-9999-4999-8999-999999999991';
const YEAR_NEXT = '99999999-9999-4999-8999-999999999992';
const YEAR_OTHER_SCHOOL = '99999999-9999-4999-8999-999999999999';
const VEH_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ROUTE_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const ROUTE_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
const STOP_1 = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const STOP_2 = 'cccccccc-cccc-4ccc-8ccc-000000000002';
const CLASS_1 = 'eeeeeeee-eeee-4eee-8eee-000000000001';
const SEC_1 = 'ffffffff-ffff-4fff-8fff-000000000001';
const STU_CONF_1 = 'dddddddd-dddd-4ddd-8ddd-000000000001';
const STU_CONF_2 = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const STU_CONF_3 = 'dddddddd-dddd-4ddd-8ddd-000000000003';
const STU_DRAFT = 'dddddddd-dddd-4ddd-8ddd-000000000004';
const STU_TRANSFERRED = 'dddddddd-dddd-4ddd-8ddd-000000000005';
const STU_WITHDRAWN = 'dddddddd-dddd-4ddd-8ddd-000000000006';
const STU_GRADUATED = 'dddddddd-dddd-4ddd-8ddd-000000000007';
const STU_OTHER_SCHOOL = 'dddddddd-dddd-4ddd-8ddd-000000000099';

const state = vi.hoisted(() => ({
  seq: 1,
  activeSchoolId: '11111111-1111-4111-8111-111111111111',
  failAfterRouteApply: false,
  vehicles: [],
  routes: [],
  busStops: [],
  busStopRoutes: [],
  busFees: [],
  students: [],
  classes: [],
  sections: [],
  academicYears: [],
  schoolSettings: [],
  feeCategories: [],
  feeStructures: [],
  invoices: [],
  feeConcessions: [],
  parents: [],
  parentStudentLinks: [],
  notifications: [],
  academicYearClasses: [],
  academicYearSubjects: [],
  staffAcademicYears: [],
  studentAcademicYearEnrollments: [],
  academicYearModuleSetups: [],
  sectionClassTeachers: [],
  staffProfiles: [],
  transportYearSetups: [],
  transportYearRoutes: [],
  transportYearStops: [],
  transportYearStopRoutes: [],
  transportYearBusFeeDrafts: [],
  transportYearAssignments: [],
  auditLogs: []
}));

function nextId() {
  state.seq += 1;
  return `77777777-7777-4777-8777-${String(state.seq).padStart(12, '0')}`;
}

function cloneSnapshot() {
  const keys = Object.keys(state).filter((k) => Array.isArray(state[k]));
  const snap = {};
  for (const k of keys) snap[k] = globalThis.structuredClone(state[k]);
  return snap;
}
function restoreSnapshot(snap) {
  for (const [k, v] of Object.entries(snap)) state[k] = v;
}

function matchScalar(actual, cond) {
  if (cond === undefined) return true;
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
    return actual === cond;
  }
  if ('path' in cond && 'equals' in cond) {
    let cur = actual;
    for (const seg of cond.path) cur = cur?.[seg];
    return cur === cond.equals;
  }
  if ('equals' in cond) {
    if (cond.mode === 'insensitive') {
      return String(actual ?? '').toLowerCase() === String(cond.equals ?? '').toLowerCase();
    }
    return actual === cond.equals;
  }
  if ('contains' in cond) {
    const a = String(actual ?? '');
    const b = String(cond.contains ?? '');
    return cond.mode === 'insensitive' ? a.toLowerCase().includes(b.toLowerCase()) : a.includes(b);
  }
  if ('startsWith' in cond) {
    const a = String(actual ?? '');
    const b = String(cond.startsWith ?? '');
    return cond.mode === 'insensitive' ? a.toLowerCase().startsWith(b.toLowerCase()) : a.startsWith(b);
  }
  if ('not' in cond) {
    if (cond.not === null) return actual !== null && actual !== undefined;
    return actual !== cond.not;
  }
  if ('in' in cond) return Array.isArray(cond.in) && cond.in.includes(actual);
  if ('notIn' in cond) return Array.isArray(cond.notIn) && !cond.notIn.includes(actual);
  if ('gte' in cond && !(String(actual ?? '') >= String(cond.gte))) return false;
  if ('lte' in cond && !(String(actual ?? '') <= String(cond.lte))) return false;
  return true;
}

function filterRows(rows, where, rowPredicate) {
  if (!where) return rows;
  return rows.filter((r) => {
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'AND') {
        const arr = Array.isArray(v) ? v : [v];
        if (!arr.every((sub) => filterRows([r], sub, rowPredicate).length === 1)) return false;
      } else if (k === 'OR') {
        const arr = Array.isArray(v) ? v : [v];
        if (!arr.some((sub) => filterRows([r], sub, rowPredicate).length === 1)) return false;
      } else if (rowPredicate && rowPredicate(r, k, v) !== undefined) {
        if (!rowPredicate(r, k, v)) return false;
      } else if (!matchScalar(r[k], v)) {
        return false;
      }
    }
    return true;
  });
}

function hydrateRoute(r) {
  if (!r) return null;
  const vehicle = r.vehicleId ? state.vehicles.find((v) => v.id === r.vehicleId) || null : null;
  return { ...r, vehicle };
}

function hydrateYearRoute(yr) {
  if (!yr) return null;
  const vehicle = yr.vehicleId ? state.vehicles.find((v) => v.id === yr.vehicleId) || null : null;
  const route = hydrateRoute(state.routes.find((r) => r.id === yr.routeId) || null);
  return { ...yr, vehicle, route };
}

function hydrateStopLink(l) {
  if (!l) return null;
  const yrRoute = l.yearRouteId ? state.transportYearRoutes.find((r) => r.id === l.yearRouteId) || null : null;
  const yrStop = l.yearStopId ? state.transportYearStops.find((s) => s.id === l.yearStopId) || null : null;
  return {
    ...l,
    busStop: state.busStops.find((s) => s.id === l.busStopId) || null,
    yearStop: yrStop,
    route: state.routes.find((r) => r.id === l.routeId) || null,
    yearRoute: hydrateYearRoute(yrRoute)
  };
}

function hydrateFeeDraft(d) {
  if (!d) return null;
  return {
    ...d,
    busStop: d.busStopId ? state.busStops.find((s) => s.id === d.busStopId) || null : null,
    yearStop: d.yearStopId ? state.transportYearStops.find((s) => s.id === d.yearStopId) || null : null
  };
}

function hydrateYearAssignment(a) {
  if (!a) return null;
  const student = state.students.find((s) => s.id === a.studentId) || null;
  const enr = a.enrollmentId
    ? state.studentAcademicYearEnrollments.find((e) => e.id === a.enrollmentId) || null
    : null;
  const route = hydrateRoute(state.routes.find((r) => r.id === a.routeId) || null);
  const yearRoute = hydrateYearRoute(a.yearRouteId ? state.transportYearRoutes.find((r) => r.id === a.yearRouteId) || null : null);
  const busStop = state.busStops.find((b) => b.id === a.busStopId) || null;
  const yearStop = a.yearStopId ? state.transportYearStops.find((b) => b.id === a.yearStopId) || null : null;
  return {
    ...a,
    student,
    enrollment: enr
      ? {
          ...enr,
          class: state.classes.find((c) => c.id === enr.classId) || null,
          section: state.sections.find((sec) => sec.id === enr.sectionId) || null
        }
      : null,
    route,
    yearRoute,
    busStop,
    yearStop
  };
}

function hydrateStudent(s) {
  if (!s) return null;
  const cls = state.classes.find((c) => c.id === s.classId) || null;
  const sec = state.sections.find((x) => x.id === s.sectionId) || null;
  const route = s.transportRouteId ? hydrateRoute(state.routes.find((r) => r.id === s.transportRouteId)) : null;
  const stop = s.busStopId ? state.busStops.find((b) => b.id === s.busStopId) || null : null;
  const invs = state.invoices
    .filter((i) => i.studentId === s.id)
    .map((i) => ({
      ...i,
      academicYear: i.academicYearId ? state.academicYears.find((y) => y.id === i.academicYearId) || null : null,
      feeStructure: state.feeStructures.find((fs) => fs.id === i.feeStructureId) || null,
      concessions: state.feeConcessions.filter((c) => c.invoiceId === i.id && c.status === 'Active')
    }));
  return {
    ...s,
    class: cls ? { ...cls, category: null } : null,
    section: sec,
    transportRoute: route,
    busStop: stop,
    pickupStop: null,
    parents: state.parents.filter((p) => p.studentId === s.id),
    invoices: invs,
    transportYearAssignments: state.transportYearAssignments.filter((a) => a.studentId === s.id)
  };
}

function buildPrisma(isRoot = true) {
  const client = {
    ...(isRoot
      ? {
          $transaction: async (fn) => {
            const snap = cloneSnapshot();
            try {
              return await fn(buildPrisma(false));
            } catch (err) {
              restoreSnapshot(snap);
              throw err;
            }
          }
        }
      : {}),
    $queryRaw: async (strings, ...vals) => {
      const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
      if (sql.includes('FROM transport_year_routes')) {
        const flat = vals.flatMap((v) => (v?.values ? v.values.flat() : v)).filter((x) => typeof x === 'string');
        const schoolId = flat[0];
        const yearId = flat[1];
        const ids = flat.slice(2);
        return state.transportYearRoutes
          .filter((r) => r.schoolId === schoolId && r.academicYearId === yearId && (ids.length === 0 || ids.includes(r.id) || (r.routeId && ids.includes(r.routeId))))
          .sort((a, b) => String(a.routeId || a.id).localeCompare(String(b.routeId || b.id)))
          .map((r) => ({ id: r.id, schoolId: r.schoolId, academicYearId: r.academicYearId, routeId: r.routeId, capacity: r.capacity, name: r.name, isActive: r.isActive }));
      }
      if (sql.includes('FROM transport_routes')) {
        const [schoolId, routeId] = vals;
        const r = state.routes.find((x) => x.schoolId === schoolId && x.id === routeId);
        return r ? [{ id: r.id, schoolId: r.schoolId, capacity: r.capacity, name: r.name }] : [];
      }
      return [];
    },
    transportVehicle: {
      findMany: async ({ where } = {}) => filterRows(state.vehicles, where),
      findFirst: async ({ where } = {}) => filterRows(state.vehicles, where)[0] || null
    },
    transportRoute: {
      findMany: async ({ where } = {}) => filterRows(state.routes, where).map(hydrateRoute),
      findFirst: async ({ where } = {}) => hydrateRoute(filterRows(state.routes, where)[0] || null),
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.routes.push(row);
        return hydrateRoute(row);
      },
      update: async ({ where, data }) => {
        const idx = state.routes.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        state.routes[idx] = { ...state.routes[idx], ...data, updatedAt: new Date() };
        return hydrateRoute(state.routes[idx]);
      }
    },
    busStop: {
      findMany: async ({ where } = {}) => filterRows(state.busStops, where),
      findFirst: async ({ where } = {}) => filterRows(state.busStops, where)[0] || null,
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.busStops.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const idx = state.busStops.findIndex((s) =>
          where?.schoolId_id ? s.schoolId === where.schoolId_id.schoolId && s.id === where.schoolId_id.id : s.id === where.id
        );
        state.busStops[idx] = { ...state.busStops[idx], ...data, updatedAt: new Date() };
        return state.busStops[idx];
      }
    },
    busStopRoute: {
      findMany: async ({ where } = {}) => filterRows(state.busStopRoutes, where),
      findFirst: async ({ where } = {}) => filterRows(state.busStopRoutes, where)[0] || null,
      createMany: async ({ data = [] }) => {
        let count = 0;
        for (const r of data) {
          if (!state.busStopRoutes.some((l) => l.busStopId === r.busStopId && l.routeId === r.routeId)) {
            state.busStopRoutes.push({ id: nextId(), ...r });
            count += 1;
          }
        }
        return { count };
      },
      deleteMany: async ({ where } = {}) => {
        const before = state.busStopRoutes.length;
        state.busStopRoutes = state.busStopRoutes.filter((l) => filterRows([l], where).length === 0);
        return { count: before - state.busStopRoutes.length };
      }
    },
    busFee: {
      findMany: async ({ where } = {}) => filterRows(state.busFees, where),
      findFirst: async ({ where } = {}) => filterRows(state.busFees, where)[0] || null,
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.busFees.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.busFees.find((f) =>
          where?.schoolId_id ? f.schoolId === where.schoolId_id.schoolId && f.id === where.schoolId_id.id : f.id === where.id
        );
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      }
    },
    transportYearSetup: {
      findFirst: async ({ where } = {}) => filterRows(state.transportYearSetups, where)[0] || null,
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.transportYearSetups.push(row);
        return row;
      },
      upsert: async ({ where, create, update }) => {
        const idx = state.transportYearSetups.findIndex(
          (s) =>
            s.schoolId === where.schoolId_academicYearId.schoolId &&
            s.academicYearId === where.schoolId_academicYearId.academicYearId
        );
        if (idx >= 0) {
          state.transportYearSetups[idx] = { ...state.transportYearSetups[idx], ...update, updatedAt: new Date() };
          return state.transportYearSetups[idx];
        }
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...create };
        state.transportYearSetups.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const idx = state.transportYearSetups.findIndex((s) =>
          where?.schoolId_id ? s.schoolId === where.schoolId_id.schoolId && s.id === where.schoolId_id.id : s.id === where.id
        );
        state.transportYearSetups[idx] = { ...state.transportYearSetups[idx], ...data, updatedAt: new Date() };
        return state.transportYearSetups[idx];
      }
    },
    transportYearRoute: {
      findMany: async ({ where } = {}) => filterRows(state.transportYearRoutes, where).map(hydrateYearRoute),
      findFirst: async ({ where } = {}) => hydrateYearRoute(filterRows(state.transportYearRoutes, where)[0] || null),
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.transportYearRoutes.push(row);
        return hydrateYearRoute(row);
      },
      createMany: async ({ data = [] }) => {
        let count = 0;
        for (const r of data) {
          const dup = r.routeId && state.transportYearRoutes.some(
            (x) => x.schoolId === r.schoolId && x.academicYearId === r.academicYearId && x.routeId === r.routeId
          );
          if (!dup) {
            state.transportYearRoutes.push({ id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...r });
            count += 1;
          }
        }
        return { count };
      },
      update: async ({ where, data }) => {
        const idx = state.transportYearRoutes.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        state.transportYearRoutes[idx] = { ...state.transportYearRoutes[idx], ...data, updatedAt: new Date() };
        return hydrateYearRoute(state.transportYearRoutes[idx]);
      },
      delete: async ({ where }) => {
        const idx = state.transportYearRoutes.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        const [removed] = state.transportYearRoutes.splice(idx, 1);
        return removed;
      },
      deleteMany: async ({ where } = {}) => {
        const before = state.transportYearRoutes.length;
        state.transportYearRoutes = state.transportYearRoutes.filter((r) => filterRows([r], where).length === 0);
        return { count: before - state.transportYearRoutes.length };
      }
    },
    transportYearStop: {
      findMany: async ({ where } = {}) => filterRows(state.transportYearStops, where),
      findFirst: async ({ where } = {}) => filterRows(state.transportYearStops, where)[0] || null,
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.transportYearStops.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const idx = state.transportYearStops.findIndex((s) =>
          where?.schoolId_id ? s.schoolId === where.schoolId_id.schoolId && s.id === where.schoolId_id.id : s.id === where.id
        );
        state.transportYearStops[idx] = { ...state.transportYearStops[idx], ...data, updatedAt: new Date() };
        return state.transportYearStops[idx];
      },
      delete: async ({ where }) => {
        const idx = state.transportYearStops.findIndex((s) =>
          where?.schoolId_id ? s.schoolId === where.schoolId_id.schoolId && s.id === where.schoolId_id.id : s.id === where.id
        );
        const [removed] = state.transportYearStops.splice(idx, 1);
        return removed;
      },
      deleteMany: async ({ where } = {}) => {
        const before = state.transportYearStops.length;
        state.transportYearStops = state.transportYearStops.filter((s) => filterRows([s], where).length === 0);
        return { count: before - state.transportYearStops.length };
      }
    },
    transportYearStopRoute: {
      findMany: async ({ where } = {}) => filterRows(state.transportYearStopRoutes, where).map(hydrateStopLink),
      findFirst: async ({ where } = {}) => hydrateStopLink(filterRows(state.transportYearStopRoutes, where)[0] || null),
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), ...data };
        state.transportYearStopRoutes.push(row);
        return hydrateStopLink(row);
      },
      createMany: async ({ data = [] }) => {
        let count = 0;
        for (const r of data) {
          const dup = r.busStopId && r.routeId && state.transportYearStopRoutes.some(
            (x) => x.schoolId === r.schoolId && x.academicYearId === r.academicYearId && x.busStopId === r.busStopId && x.routeId === r.routeId
          );
          if (!dup) {
            state.transportYearStopRoutes.push({ id: nextId(), createdAt: new Date(), ...r });
            count += 1;
          }
        }
        return { count };
      },
      delete: async ({ where }) => {
        const idx = state.transportYearStopRoutes.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        const [removed] = state.transportYearStopRoutes.splice(idx, 1);
        return removed;
      },
      update: async ({ where, data }) => {
        const idx = state.transportYearStopRoutes.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        state.transportYearStopRoutes[idx] = { ...state.transportYearStopRoutes[idx], ...data };
        return hydrateStopLink(state.transportYearStopRoutes[idx]);
      },
      deleteMany: async ({ where } = {}) => {
        const before = state.transportYearStopRoutes.length;
        state.transportYearStopRoutes = state.transportYearStopRoutes.filter((r) => filterRows([r], where).length === 0);
        return { count: before - state.transportYearStopRoutes.length };
      }
    },
    transportYearBusFeeDraft: {
      findMany: async ({ where } = {}) => filterRows(state.transportYearBusFeeDrafts, where).map(hydrateFeeDraft),
      findFirst: async ({ where } = {}) => hydrateFeeDraft(filterRows(state.transportYearBusFeeDrafts, where)[0] || null),
      create: async ({ data }) => {
        if (state.failAfterRouteApply) throw new Error('FORCED_ACTIVATION_FAILURE');
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.transportYearBusFeeDrafts.push(row);
        return hydrateFeeDraft(row);
      },
      update: async ({ where, data }) => {
        if (state.failAfterRouteApply) throw new Error('FORCED_ACTIVATION_FAILURE');
        const idx = state.transportYearBusFeeDrafts.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        state.transportYearBusFeeDrafts[idx] = { ...state.transportYearBusFeeDrafts[idx], ...data, updatedAt: new Date() };
        return hydrateFeeDraft(state.transportYearBusFeeDrafts[idx]);
      },
      updateMany: async ({ where, data }) => {
        const targets = filterRows(state.transportYearBusFeeDrafts, where);
        for (const t of targets) Object.assign(t, data, { updatedAt: new Date() });
        return { count: targets.length };
      },
      delete: async ({ where }) => {
        const idx = state.transportYearBusFeeDrafts.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        const [removed] = state.transportYearBusFeeDrafts.splice(idx, 1);
        return removed;
      },
      deleteMany: async ({ where } = {}) => {
        const before = state.transportYearBusFeeDrafts.length;
        state.transportYearBusFeeDrafts = state.transportYearBusFeeDrafts.filter((r) => filterRows([r], where).length === 0);
        return { count: before - state.transportYearBusFeeDrafts.length };
      }
    },
    transportYearAssignment: {
      findMany: async ({ where } = {}) => filterRows(state.transportYearAssignments, where).map(hydrateYearAssignment),
      findFirst: async ({ where } = {}) => hydrateYearAssignment(filterRows(state.transportYearAssignments, where)[0] || null),
      count: async ({ where } = {}) => filterRows(state.transportYearAssignments, where).length,
      upsert: async ({ where, create, update }) => {
        const idx = state.transportYearAssignments.findIndex(
          (a) =>
            a.schoolId === where.schoolId_academicYearId_studentId.schoolId &&
            a.academicYearId === where.schoolId_academicYearId_studentId.academicYearId &&
            a.studentId === where.schoolId_academicYearId_studentId.studentId
        );
        if (idx >= 0) {
          state.transportYearAssignments[idx] = { ...state.transportYearAssignments[idx], ...update, updatedAt: new Date() };
          return state.transportYearAssignments[idx];
        }
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...create };
        state.transportYearAssignments.push(row);
        return row;
      },
      createMany: async ({ data = [] }) => {
        let count = 0;
        for (const r of data) {
          const dup = state.transportYearAssignments.some(
            (x) => x.schoolId === r.schoolId && x.academicYearId === r.academicYearId && x.studentId === r.studentId
          );
          if (!dup) {
            state.transportYearAssignments.push({ id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...r });
            count += 1;
          }
        }
        return { count };
      },
      update: async ({ where, data }) => {
        const idx = state.transportYearAssignments.findIndex((a) =>
          where?.schoolId_id ? a.schoolId === where.schoolId_id.schoolId && a.id === where.schoolId_id.id : a.id === where.id
        );
        state.transportYearAssignments[idx] = { ...state.transportYearAssignments[idx], ...data, updatedAt: new Date() };
        return state.transportYearAssignments[idx];
      },
      updateMany: async ({ where, data }) => {
        const targets = filterRows(state.transportYearAssignments, where);
        for (const t of targets) Object.assign(t, data, { updatedAt: new Date() });
        return { count: targets.length };
      },
      delete: async ({ where }) => {
        const idx = state.transportYearAssignments.findIndex((a) =>
          where?.schoolId_id ? a.schoolId === where.schoolId_id.schoolId && a.id === where.schoolId_id.id : a.id === where.id
        );
        const [removed] = state.transportYearAssignments.splice(idx, 1);
        return removed;
      },
      deleteMany: async ({ where } = {}) => {
        const before = state.transportYearAssignments.length;
        state.transportYearAssignments = state.transportYearAssignments.filter((a) => filterRows([a], where).length === 0);
        return { count: before - state.transportYearAssignments.length };
      }
    },
    studentAcademicYearEnrollment: {
      findMany: async ({ where } = {}) => {
        const rows = state.studentAcademicYearEnrollments.map((e) => ({
          ...e,
          student: state.students.find((s) => s.id === e.studentId) || null,
          class: state.classes.find((c) => c.id === e.classId) || null,
          section: state.sections.find((sec) => sec.id === e.sectionId) || null
        }));
        return filterRows(rows, where, (r, k, v) => {
          if (k === 'student' && v && typeof v === 'object') {
            return filterRows([r.student], v).length === 1;
          }
          return undefined;
        });
      },
      createMany: async () => ({ count: 0 }),
      count: async ({ where } = {}) => filterRows(state.studentAcademicYearEnrollments, where).length
    },
    student: {
      findMany: async ({ where } = {}) => {
        const hydrated = state.students.map(hydrateStudent);
        return filterRows(hydrated, where, (s, k, v) => {
          if (k === 'invoices' && v?.some) return filterRows(s.invoices, v.some).length > 0;
          if (k === 'transportYearAssignments' && v?.some) return filterRows(s.transportYearAssignments, v.some).length > 0;
          return undefined;
        });
      },
      findFirst: async ({ where } = {}) => hydrateStudent(filterRows(state.students, where)[0] || null),
      update: async ({ where, data }) => {
        const s = state.students.find((x) =>
          where?.schoolId_id ? x.schoolId === where.schoolId_id.schoolId && x.id === where.schoolId_id.id : x.id === where.id
        );
        Object.assign(s, data);
        return hydrateStudent(s);
      },
      updateMany: async ({ where, data }) => {
        const targets = filterRows(state.students, where);
        for (const t of targets) Object.assign(t, data);
        return { count: targets.length };
      }
    },
    feeCategory: {
      findFirst: async ({ where } = {}) => filterRows(state.feeCategories, where)[0] || null,
      findMany: async ({ where } = {}) => filterRows(state.feeCategories, where),
      create: async ({ data }) => {
        const row = { id: nextId(), ...data };
        state.feeCategories.push(row);
        return row;
      }
    },
    feeStructure: {
      findMany: async ({ where } = {}) => filterRows(state.feeStructures, where),
      findFirst: async ({ where } = {}) => filterRows(state.feeStructures, where)[0] || null,
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.feeStructures.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.feeStructures.find((fs) =>
          where?.schoolId_id ? fs.schoolId === where.schoolId_id.schoolId && fs.id === where.schoolId_id.id : fs.id === where.id
        );
        Object.assign(row, data);
        return row;
      }
    },
    invoice: {
      findMany: async ({ where } = {}) => {
        const hydrated = state.invoices.map((i) => ({
          ...i,
          academicYear: i.academicYearId ? state.academicYears.find((y) => y.id === i.academicYearId) || null : null,
          feeStructure: state.feeStructures.find((fs) => fs.id === i.feeStructureId) || null,
          concessions: state.feeConcessions.filter((c) => c.invoiceId === i.id && c.status === 'Active'),
          student: hydrateStudent(state.students.find((s) => s.id === i.studentId) || null)
        }));
        return filterRows(hydrated, where, (inv, k, v) => {
          if (k === 'feeStructure' && v && typeof v === 'object') {
            return inv.feeStructure ? filterRows([inv.feeStructure], v).length === 1 : false;
          }
          return undefined;
        });
      },
      findFirst: async ({ where } = {}) => filterRows(state.invoices, where)[0] || null,
      count: async ({ where } = {}) => filterRows(state.invoices, where).length,
      create: async ({ data }) => {
        const row = { id: nextId(), paidAt: null, paymentMode: null, receiptNumber: null, transactionReference: null, createdAt: new Date(), ...data };
        state.invoices.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.invoices.find((i) =>
          where?.schoolId_id ? i.schoolId === where.schoolId_id.schoolId && i.id === where.schoolId_id.id : i.id === where.id
        );
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }) => {
        const targets = filterRows(state.invoices, where);
        for (const t of targets) Object.assign(t, data);
        return { count: targets.length };
      }
    },
    parentStudentLink: {
      findMany: async ({ where } = {}) => filterRows(state.parentStudentLinks, where)
    },
    notification: {
      createMany: async ({ data = [] }) => {
        for (const n of data) state.notifications.push({ id: nextId(), ...n });
        return { count: data.length };
      }
    },
    academicYear: {
      findMany: async ({ where } = {}) => filterRows(state.academicYears, where),
      findFirst: async ({ where } = {}) => filterRows(state.academicYears, where)[0] || null,
      create: async ({ data }) => {
        const row = { id: nextId(), isCurrent: false, closedAt: null, ...data };
        state.academicYears.push(row);
        return row;
      },
      updateMany: async ({ where, data }) => {
        const targets = filterRows(state.academicYears, where);
        for (const t of targets) Object.assign(t, data);
        return { count: targets.length };
      },
      update: async ({ where, data }) => {
        const row = state.academicYears.find((y) => y.id === where.id);
        Object.assign(row, data);
        return row;
      }
    },
    schoolSetting: {
      findFirst: async ({ where } = {}) => filterRows(state.schoolSettings, where)[0] || null,
      upsert: async ({ where, create, update }) => {
        const idx = state.schoolSettings.findIndex(
          (x) =>
            x.schoolId === (where?.schoolId_settingKey?.schoolId || create.schoolId) &&
            x.settingKey === (where?.schoolId_settingKey?.settingKey || create.settingKey)
        );
        if (idx >= 0) {
          state.schoolSettings[idx] = { ...state.schoolSettings[idx], ...update };
          return state.schoolSettings[idx];
        }
        const row = { id: nextId(), ...create };
        state.schoolSettings.push(row);
        return row;
      }
    },
    academicYearClass: { findMany: async () => [] },
    academicYearSubject: { findMany: async () => [] },
    staffAcademicYear: { findMany: async () => [] },
    academicYearModuleSetup: { upsert: async () => null },
    sectionClassTeacher: { findMany: async () => [], deleteMany: async () => ({ count: 0 }), createMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }) },
    staffProfile: { findMany: async () => [] },
    class: { updateMany: async () => ({ count: 0 }) },
    section: { updateMany: async () => ({ count: 0 }) },
    feeYearCategoryConfig: { findMany: async () => [] },
    feeYearStructureDraft: { count: async () => 0 }
  };
  return client;
}

const mockPrisma = vi.hoisted(() => ({ current: null }));

vi.mock('../../database/prisma.client.js', () => ({
  get prisma() {
    return mockPrisma.current;
  }
}));

vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn(async (entry) => {
    state.auditLogs.push(entry);
    return entry;
  })
}));

vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    req.user = { id: ADMIN_A, schoolId: state.activeSchoolId, systemRole: 'SCHOOL_ADMIN', email: 'admin@a.test' };
    req.auth = req.user;
    next();
  }
}));

vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    req.tenant = { schoolId: state.activeSchoolId };
    next();
  }
}));

vi.mock('../../middleware/rbac.middleware.js', () => ({
  requirePermission: () => (_req, _res, next) => next(),
  requireRole: () => (_req, _res, next) => next()
}));

import transportRoutes from './transport.routes.js';
import * as yearTransportSvc from './transport.year.service.js';
import * as v2Service from './transport.v2.service.js';
import * as academicYearSvc from '../academic-years/academic-year.service.js';
import * as transportBilling from './transport.billing.js';
import * as transportReportSvc from './transport.report.service.js';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/transport', transportRoutes);
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || err.status || 400).json({ status: 'error', message: err.message });
  });
  return app;
}

function seedWorld() {
  state.seq = 1;
  state.activeSchoolId = SCHOOL_A;
  state.failAfterRouteApply = false;
  state.vehicles = [
    { id: VEH_1, schoolId: SCHOOL_A, registrationNumber: 'TN33AA1111', model: 'Ashok 40', capacity: 40, status: 'Active', customData: { vehicleName: 'Bus Alpha' } }
  ];
  state.routes = [
    { id: ROUTE_1, schoolId: SCHOOL_A, name: 'North Line', routeNumber: 'N1', vehicleId: VEH_1, driverName: 'Ravi', driverPhone: '9876543210', capacity: 2 },
    { id: ROUTE_2, schoolId: SCHOOL_A, name: 'South Line', routeNumber: 'S1', vehicleId: null, driverName: 'Bala', driverPhone: '9876543211', capacity: 3 }
  ];
  state.busStops = [
    { id: STOP_1, schoolId: SCHOOL_A, stopName: 'Anna Nagar', slabName: '12 KM', geocode: null },
    { id: STOP_2, schoolId: SCHOOL_A, stopName: 'RS Puram', slabName: '18 KM', geocode: null }
  ];
  state.busStopRoutes = [
    { id: nextId(), schoolId: SCHOOL_A, busStopId: STOP_1, routeId: ROUTE_1 },
    { id: nextId(), schoolId: SCHOOL_A, busStopId: STOP_2, routeId: ROUTE_2 }
  ];
  state.busFees = [
    { id: 'f1111111-1111-4111-8111-000000000001', schoolId: SCHOOL_A, kind: 'STOP', busStopId: STOP_1, slabName: null, dueDate: '2026-07-10', oneWayAmount: 3000, twoWayAmount: 3000, createdAt: new Date() },
    { id: 'f1111111-1111-4111-8111-000000000002', schoolId: SCHOOL_A, kind: 'SLAB', busStopId: null, slabName: '11-15 KM', dueDate: '2026-08-10', oneWayAmount: 4500, twoWayAmount: 4500, createdAt: new Date() }
  ];
  state.classes = [{ id: CLASS_1, schoolId: SCHOOL_A, name: 'Grade 6' }];
  state.sections = [{ id: SEC_1, schoolId: SCHOOL_A, classId: CLASS_1, name: 'A' }];
  state.students = [
    { id: STU_CONF_1, schoolId: SCHOOL_A, firstName: 'Aarav', lastName: 'K', admissionNumber: 'A01', status: 'Active', rollNumber: 1, classId: CLASS_1, sectionId: SEC_1, transportRouteId: ROUTE_1, busStopId: STOP_1, travelMode: 'Pickup & Drop', transportEffectFrom: '2026-06-01', pickupStopId: null },
    { id: STU_CONF_2, schoolId: SCHOOL_A, firstName: 'Diya', lastName: 'R', admissionNumber: 'A02', status: 'Active', rollNumber: 2, classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null, travelMode: null, transportEffectFrom: null, pickupStopId: null },
    { id: STU_CONF_3, schoolId: SCHOOL_A, firstName: 'Karthik', lastName: 'M', admissionNumber: 'A03', status: 'Active', rollNumber: 3, classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null, travelMode: null, transportEffectFrom: null, pickupStopId: null },
    { id: STU_DRAFT, schoolId: SCHOOL_A, firstName: 'Drafty', lastName: 'S', admissionNumber: 'A04', status: 'Active', rollNumber: 4, classId: CLASS_1, sectionId: SEC_1, transportRouteId: ROUTE_1, busStopId: STOP_1, travelMode: 'Pickup', transportEffectFrom: '2026-06-01', pickupStopId: null },
    { id: STU_TRANSFERRED, schoolId: SCHOOL_A, firstName: 'Lefty', lastName: 'T', admissionNumber: 'A05', status: 'Active', rollNumber: 5, classId: CLASS_1, sectionId: SEC_1, transportRouteId: ROUTE_1, busStopId: STOP_1, travelMode: 'Drop', transportEffectFrom: '2026-06-01', pickupStopId: null },
    { id: STU_WITHDRAWN, schoolId: SCHOOL_A, firstName: 'Withdrawn', lastName: 'W', admissionNumber: 'A06', status: 'Active', rollNumber: 6, classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null },
    { id: STU_GRADUATED, schoolId: SCHOOL_A, firstName: 'Alumni', lastName: 'G', admissionNumber: 'A07', status: 'Active', rollNumber: 7, classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null },
    { id: STU_OTHER_SCHOOL, schoolId: SCHOOL_B, firstName: 'Other', lastName: 'School', admissionNumber: 'B01', status: 'Active', rollNumber: 1, classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null }
  ];
  state.academicYears = [
    { id: YEAR_PREV, schoolId: SCHOOL_A, label: '2025-2026', startDate: '2025-06-01', endDate: '2026-03-31', status: 'CLOSED', isCurrent: false },
    { id: YEAR_CURR, schoolId: SCHOOL_A, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-03-31', status: 'ACTIVE', isCurrent: true },
    { id: YEAR_NEXT, schoolId: SCHOOL_A, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-03-31', status: 'UPCOMING', isCurrent: false },
    { id: YEAR_OTHER_SCHOOL, schoolId: SCHOOL_B, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-03-31', status: 'UPCOMING', isCurrent: false }
  ];
  state.schoolSettings = [
    { id: nextId(), schoolId: SCHOOL_A, settingKey: 'academicConfig', data: { currentYear: '2026-2027', yearScopingEnabled: true } }
  ];
  state.studentAcademicYearEnrollments = [
    { id: 'e1111111-1111-4111-8111-000000000001', schoolId: SCHOOL_A, academicYearId: YEAR_NEXT, studentId: STU_CONF_1, classId: CLASS_1, sectionId: SEC_1, rollNumber: 1, status: 'PROMOTED', isDraft: false },
    { id: 'e1111111-1111-4111-8111-000000000002', schoolId: SCHOOL_A, academicYearId: YEAR_NEXT, studentId: STU_CONF_2, classId: CLASS_1, sectionId: SEC_1, rollNumber: 2, status: 'ACTIVE', isDraft: false },
    { id: 'e1111111-1111-4111-8111-000000000003', schoolId: SCHOOL_A, academicYearId: YEAR_NEXT, studentId: STU_CONF_3, classId: CLASS_1, sectionId: SEC_1, rollNumber: 3, status: 'RETAINED', isDraft: false },
    { id: 'e1111111-1111-4111-8111-000000000004', schoolId: SCHOOL_A, academicYearId: YEAR_NEXT, studentId: STU_DRAFT, classId: CLASS_1, sectionId: SEC_1, rollNumber: 4, status: 'DRAFT', isDraft: true },
    { id: 'e1111111-1111-4111-8111-000000000005', schoolId: SCHOOL_A, academicYearId: YEAR_NEXT, studentId: STU_TRANSFERRED, classId: null, sectionId: null, rollNumber: null, status: 'TRANSFERRED', isDraft: false },
    { id: 'e1111111-1111-4111-8111-000000000006', schoolId: SCHOOL_A, academicYearId: YEAR_NEXT, studentId: STU_WITHDRAWN, classId: null, sectionId: null, rollNumber: null, status: 'WITHDRAWN', isDraft: false },
    { id: 'e1111111-1111-4111-8111-000000000007', schoolId: SCHOOL_A, academicYearId: YEAR_NEXT, studentId: STU_GRADUATED, classId: null, sectionId: null, rollNumber: null, status: 'GRADUATED', isDraft: false },
    { id: 'e1111111-1111-4111-8111-000000000099', schoolId: SCHOOL_B, academicYearId: YEAR_OTHER_SCHOOL, studentId: STU_OTHER_SCHOOL, classId: CLASS_1, sectionId: SEC_1, rollNumber: 1, status: 'ACTIVE', isDraft: false }
  ];
  state.feeCategories = [{ id: 'c1111111-1111-4111-8111-000000000001', schoolId: SCHOOL_A, name: 'Transport Fee', categoryType: 'Bus', paymentOrder: 99 }];
  state.feeStructures = [];
  state.invoices = [];
  state.feeConcessions = [];
  state.parents = [];
  state.parentStudentLinks = [{ id: nextId(), schoolId: SCHOOL_A, studentId: STU_CONF_1, parent: { userId: '99999999-0000-4000-8000-000000000001' } }];
  state.notifications = [];
  state.transportYearSetups = [];
  state.transportYearRoutes = [];
  state.transportYearStops = [];
  state.transportYearStopRoutes = [];
  state.transportYearBusFeeDrafts = [];
  state.transportYearAssignments = [];
  state.auditLogs = [];
  mockPrisma.current = buildPrisma(true);
}

async function confirmAndApproveSetupForNextYear(actor = { id: ADMIN_A, email: 'admin@a.test' }, { skipStart = false } = {}) {
  if (!skipStart) {
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {}, actor);
  }
  const drafts = await yearTransportSvc.listYearFeeDrafts(SCHOOL_A, YEAR_NEXT);
  let i = 0;
  for (const d of drafts) {
    i += 1;
    await yearTransportSvc.updateYearFeeDraft(
      SCHOOL_A,
      YEAR_NEXT,
      d.id,
      { kind: d.kind, busStopId: d.busStopId, slabName: d.slabName, dueDate: `2027-0${6 + i}-10`, amount: d.referenceAmount || 3500 },
      actor
    );
  }
  const overview = await yearTransportSvc.listYearEligibleStudents(SCHOOL_A, YEAR_NEXT);
  const carried = overview.find((s) => s.studentId === STU_CONF_1)?.assignment;
  if (carried) {
    await yearTransportSvc.decideYearAssignments(SCHOOL_A, YEAR_NEXT, [carried.id], 'APPROVED', null, actor);
  }
  return yearTransportSvc.approveTransportYearSetup(SCHOOL_A, YEAR_NEXT, actor);
}

describe('Transport Academic-Year Workflow Tests (#1 - #31)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedWorld();
  });

  it('Test #1 & #2 & #3: start copies routes/links/fees to drafts without touching live tables, reuses vehicles, and edits do not affect live routes', async () => {
    const liveRoutesBefore = globalThis.structuredClone(state.routes);
    const liveVehiclesBefore = globalThis.structuredClone(state.vehicles);
    const liveFeesBefore = globalThis.structuredClone(state.busFees);

    const overview = await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {}, { id: ADMIN_A });
    expect(overview.status).toBe('DRAFT');
    expect(overview.counts.routesTotal).toBe(2);
    expect(overview.counts.stopLinksTotal).toBe(2);
    expect(overview.counts.feeDraftsTotal).toBe(2);
    expect(state.invoices).toHaveLength(0);

    // Prefills amount and shifts clear calendar due dates to target year (status stays DRAFT for admin confirmation)
    const drafts = await yearTransportSvc.listYearFeeDrafts(SCHOOL_A, YEAR_NEXT);
    expect(drafts.every((d) => d.status === 'DRAFT' && Number(d.amount) === Number(d.referenceAmount) && String(d.dueDate).startsWith('2027-'))).toBe(true);
    expect(drafts.some((d) => d.dueDate === '2027-07-10')).toBe(true);
    expect(drafts.some((d) => d.dueDate === '2027-08-10')).toBe(true);

    // Edit year route -> live TransportRoute and TransportVehicle stay untouched
    const yrRoutes = await yearTransportSvc.listYearRoutes(SCHOOL_A, YEAR_NEXT);
    await yearTransportSvc.updateYearRoute(SCHOOL_A, YEAR_NEXT, yrRoutes[0].id, {
      driverName: 'New Driver',
      capacity: 10
    });
    expect(state.routes).toEqual(liveRoutesBefore);
    expect(state.vehicles).toEqual(liveVehiclesBefore);
    expect(state.busFees).toEqual(liveFeesBefore);
  });

  it('Test #4 & #5: stop links are year-scoped and fee drafts enforce target-year dates, overlap, and max 2 phases without writing bus_fees', async () => {
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});

    // STOP_2 is NOT linked to ROUTE_1 in YEAR_NEXT -> assigning fails
    await expect(
      yearTransportSvc.createYearAssignments(SCHOOL_A, YEAR_NEXT, {
        routeId: ROUTE_1,
        busStopId: STOP_2,
        travelMode: 'Pickup',
        studentIds: [STU_CONF_2]
      })
    ).rejects.toThrow(/not served by this route/i);

    // Due date outside 2027-2028 rejected
    await expect(
      yearTransportSvc.createYearFeeDraft(SCHOOL_A, YEAR_NEXT, {
        kind: 'STOP',
        busStopId: STOP_2,
        dueDate: '2026-07-01',
        amount: 5000
      })
    ).rejects.toThrow(/must fall inside 2027-2028/i);

    // Create 2 STOP drafts for STOP_2 cleanly; 3rd rejected
    await yearTransportSvc.createYearFeeDraft(SCHOOL_A, YEAR_NEXT, {
      kind: 'STOP',
      busStopId: STOP_2,
      dueDate: '2027-07-15',
      amount: 5000
    });
    await yearTransportSvc.createYearFeeDraft(SCHOOL_A, YEAR_NEXT, {
      kind: 'STOP',
      busStopId: STOP_2,
      dueDate: '2027-12-15',
      amount: 5000
    });
    await expect(
      yearTransportSvc.createYearFeeDraft(SCHOOL_A, YEAR_NEXT, {
        kind: 'STOP',
        busStopId: STOP_2,
        dueDate: '2028-02-15',
        amount: 5000
      })
    ).rejects.toThrow(/Phase 1 and Phase 2/i);

    // Confirm existing SLAB draft 11-15 KM, then try overlapping 12-18 KM -> rejected
    const drafts = await yearTransportSvc.listYearFeeDrafts(SCHOOL_A, YEAR_NEXT, { kind: 'SLAB' });
    await yearTransportSvc.updateYearFeeDraft(SCHOOL_A, YEAR_NEXT, drafts[0].id, {
      kind: 'SLAB',
      slabName: '11-15 KM',
      dueDate: '2027-08-01',
      amount: 4600
    });
    await expect(
      yearTransportSvc.createYearFeeDraft(SCHOOL_A, YEAR_NEXT, {
        kind: 'SLAB',
        distanceFromKm: 12,
        distanceToKm: 18,
        dueDate: '2027-09-01',
        amount: 5200
      })
    ).rejects.toThrow(/overlaps/i);

    // Still untouched in bus_fees and invoices
    expect(state.busFees).toHaveLength(2);
    expect(state.invoices).toHaveLength(0);
  });

  it('Test #6 & #7: CANCELLED acts like no setup; DRAFT blocks both setCurrentYear and syncCurrentFromSetting until cancelled', async () => {
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});

    await expect(academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'a@t' })).rejects.toThrow(/'DRAFT' status/i);
    expect(state.academicYears.find((y) => y.id === YEAR_CURR).isCurrent).toBe(true);

    await expect(academicYearSvc.syncCurrentFromSetting(SCHOOL_A, '2027-2028')).rejects.toThrow(/'DRAFT' status/i);
    expect(state.academicYears.find((y) => y.id === YEAR_NEXT).isCurrent).toBe(false);

    // Cancel DRAFT setup -> year switch now works cleanly preserving live columns (legacy behaviour)
    await yearTransportSvc.cancelTransportYearSetup(SCHOOL_A, YEAR_NEXT, 'Postponing setup');
    await academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'a@t' });
    expect(state.academicYears.find((y) => y.id === YEAR_NEXT).isCurrent).toBe(true);
    expect(state.students.find((s) => s.id === STU_CONF_1).transportRouteId).toBe(ROUTE_1);
  });

  it('Test #8, #9, #10, #11: APPROVED activates atomically in tx, failure rolls back completely, unapproved students cleared, repeat activate is no-op', async () => {
    // 1. Rollback test (#9) on syncCurrentFromSetting path too
    await confirmAndApproveSetupForNextYear();
    state.failAfterRouteApply = true;
    await expect(academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'a@t' })).rejects.toThrow(/FORCED_ACTIVATION_FAILURE/);
    // All rolled back cleanly
    expect(state.academicYears.find((y) => y.id === YEAR_CURR).isCurrent).toBe(true);
    expect(state.academicYears.find((y) => y.id === YEAR_NEXT).isCurrent).toBe(false);
    expect(state.schoolSettings[0].data.currentYear).toBe('2026-2027');
    expect(state.transportYearSetups[0].status).toBe('APPROVED');
    expect(state.students.find((s) => s.id === STU_CONF_1).transportRouteId).toBe(ROUTE_1);
    expect(state.students.find((s) => s.id === STU_DRAFT).transportRouteId).toBe(ROUTE_1);

    // 2. Successful activation (#8 & #10): mirrors APPROVED (STU_CONF_1), clears non-approved (STU_DRAFT, STU_TRANSFERRED), creates 0 invoices!
    state.failAfterRouteApply = false;
    await academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'a@t' });

    expect(state.academicYears.find((y) => y.id === YEAR_NEXT).isCurrent).toBe(true);
    expect(state.transportYearSetups.find((s) => s.academicYearId === YEAR_NEXT).status).toBe('ACTIVATED');
    expect(state.students.find((s) => s.id === STU_CONF_1).transportRouteId).toBe(ROUTE_1);
    expect(state.students.find((s) => s.id === STU_DRAFT).transportRouteId).toBeNull();
    expect(state.students.find((s) => s.id === STU_TRANSFERRED).transportRouteId).toBeNull();
    expect(state.busFees.some((f) => f.dueDate === '2027-07-10')).toBe(true);
    expect(state.invoices).toHaveLength(0);

    // 3. Second activation is a no-op (#11)
    const noop = await yearTransportSvc.activateTransportYear(SCHOOL_A, YEAR_NEXT, mockPrisma.current);
    expect(noop.action).toBe('ALREADY_ACTIVATED_NOOP');
  });

  it('Test #12 - #18: Year-scoped billing stamps academicYearId, protects prev Pending/Paid, handles NULLs cleanly, idempotent generate-invoices, G3 blocks upcoming live fees', async () => {
    // G3 (#17): creating live BusFee dated in upcoming 2027-2028 rejected
    await expect(
      v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2027-07-10', amount: 3500 })
    ).rejects.toThrow(/upcoming academic year/i);

    // Legacy NULL-year transport rows (#15)
    const fsPrev = { id: nextId(), schoolId: SCHOOL_A, academicYearId: null, name: 'Transport Fee', amount: 3000, dueDate: '2026-07-10', targetType: 'STUDENT', targetIds: [STU_CONF_1], customData: { source: 'TRANSPORT', busFeeId: state.busFees[0].id } };
    const invPrevPending = { id: nextId(), schoolId: SCHOOL_A, studentId: STU_CONF_1, feeStructureId: fsPrev.id, academicYearId: null, feeName: 'Transport Fee', amount: 3000, dueDate: '2026-07-10', status: 'Pending', paidAt: null, customData: { source: 'TRANSPORT', busFeeId: state.busFees[0].id } };
    const invPaidOld = { id: nextId(), schoolId: SCHOOL_A, studentId: STU_CONF_2, feeStructureId: fsPrev.id, academicYearId: YEAR_CURR, feeName: 'Transport Fee', amount: 3000, dueDate: '2026-07-10', status: 'Paid', paidAt: new Date('2026-07-05T00:00:00Z'), customData: { source: 'TRANSPORT', busFeeId: state.busFees[0].id } };
    const invOutsidePending = { id: nextId(), schoolId: SCHOOL_A, studentId: STU_CONF_2, feeStructureId: fsPrev.id, academicYearId: null, feeName: 'Transport Fee', amount: 1500, dueDate: '2024-01-01', status: 'Pending', paidAt: null, customData: { source: 'TRANSPORT' } };
    const invOutsidePaid = { id: nextId(), schoolId: SCHOOL_A, studentId: STU_CONF_2, feeStructureId: fsPrev.id, academicYearId: null, feeName: 'Transport Fee', amount: 900, dueDate: '2024-02-01', status: 'Paid', paidAt: new Date('2024-02-01T00:00:00Z'), customData: { source: 'TRANSPORT' } };
    state.feeStructures.push(fsPrev);
    state.invoices.push(invPrevPending, invPaidOld, invOutsidePending, invOutsidePaid);

    await confirmAndApproveSetupForNextYear();

    // Pending legacy invoice outside all academic years aborts activation (#15)
    await expect(academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'a@t' })).rejects.toThrow(/unresolved legacy Pending/i);

    // Fix invOutsidePending in state to map cleanly to 2025-2026 -> unmapped Paid stays unblocked & reported
    state.invoices.find((i) => i.id === invOutsidePending.id).dueDate = '2025-07-10';
    await academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'a@t' });

    // Stamped unambiguous NULL rows without touching amounts/statuses (#15)
    expect(state.feeStructures.find((f) => f.id === fsPrev.id).academicYearId).toBe(YEAR_CURR);
    expect(state.invoices.find((i) => i.id === invPrevPending.id).academicYearId).toBe(YEAR_CURR);
    expect(state.invoices.find((i) => i.id === invOutsidePending.id).academicYearId).toBe(YEAR_PREV);
    const paidOut = state.invoices.find((i) => i.id === invOutsidePaid.id);
    expect(paidOut.academicYearId).toBeNull();
    expect(paidOut.status).toBe('Paid');

    // Second stamp run is idempotent
    const secondStamp = await transportBilling.stampLegacyNullTransportYears(SCHOOL_A, mockPrisma.current);
    expect(secondStamp.stampedStructures).toBe(0);
    expect(secondStamp.stampedInvoices).toBe(0);

    // Historical invoice & paid balance snapshot before generate-invoices
    const prevPendingRow = state.invoices.find((i) => i.id === invPrevPending.id);
    const prevPaidRow = state.invoices.find((i) => i.id === invPaidOld.id);
    const prevSnapshot = globalThis.structuredClone({ amount: prevPendingRow.amount, status: prevPendingRow.status, paidAmount: prevPaidRow.amount });

    // generate-invoices for ACTIVATED + current year (#13, #14, #16, #18)
    const gen1 = await yearTransportSvc.generateTransportInvoicesForYear(SCHOOL_A, YEAR_NEXT, { id: ADMIN_A });
    expect(gen1.created).toBe(1);
    const newInv = state.invoices.find((i) => i.academicYearId === YEAR_NEXT);
    expect(newInv).toBeTruthy();
    expect(state.feeStructures.find((fs) => fs.id === newInv.feeStructureId).academicYearId).toBe(YEAR_NEXT);
    expect(state.notifications).toHaveLength(1);

    // Repeat generate-invoices -> idempotent: 0 created, 0 updated, 0 cancelled, no duplicate notification
    const gen2 = await yearTransportSvc.generateTransportInvoicesForYear(SCHOOL_A, YEAR_NEXT, { id: ADMIN_A });
    expect(gen2.created).toBe(0);
    expect(gen2.updated).toBe(0);
    expect(gen2.cancelled).toBe(0);
    expect(state.notifications).toHaveLength(1);

    // Previous Pending & Paid invoices stay byte-identical (#14 & #18)
    const prevPendingAfter = state.invoices.find((i) => i.id === invPrevPending.id);
    const prevPaidAfter = state.invoices.find((i) => i.id === invPaidOld.id);
    expect({ amount: prevPendingAfter.amount, status: prevPendingAfter.status, paidAmount: prevPaidAfter.amount }).toEqual(prevSnapshot);

    // Rule #12: draft dueDate in gap between 2026-2027 (ends 2027-03-31) and 2027-2028 (starts 2027-06-01) rejected
    state.academicYears.push({ id: '99999999-9999-4999-8999-999999999995', schoolId: SCHOOL_A, label: '2028-2029', startDate: '2028-06-01', endDate: '2029-03-31', status: 'UPCOMING', isCurrent: false });
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, '99999999-9999-4999-8999-999999999995', {});
    await expect(
      yearTransportSvc.createYearFeeDraft(SCHOOL_A, '99999999-9999-4999-8999-999999999995', {
        kind: 'STOP',
        busStopId: STOP_1,
        dueDate: '2028-05-01',
        amount: 4000
      })
    ).rejects.toThrow(/must fall inside 2028-2029/i);
  });

  it('Test #19 - #22: Approval read-only immutability, reopen with reason, repeat lifecycle calls no-op, complete audit trail', async () => {
    await confirmAndApproveSetupForNextYear({ id: ADMIN_A, email: 'admin@a.test' });

    // APPROVED rejects all write endpoints (#19)
    const yrRoutes = await yearTransportSvc.listYearRoutes(SCHOOL_A, YEAR_NEXT);
    await expect(yearTransportSvc.updateYearRoute(SCHOOL_A, YEAR_NEXT, yrRoutes[0].id, { capacity: 50 })).rejects.toThrow(/APPROVED and read-only/i);
    await expect(yearTransportSvc.createYearStopLink(SCHOOL_A, YEAR_NEXT, { busStopId: STOP_2, routeId: ROUTE_1 })).rejects.toThrow(/APPROVED and read-only/i);
    await expect(yearTransportSvc.createYearAssignments(SCHOOL_A, YEAR_NEXT, { routeId: ROUTE_1, busStopId: STOP_1, studentIds: [STU_CONF_2] })).rejects.toThrow(/APPROVED and read-only/i);

    // Repeat approve does not duplicate rows or extra audit logs (#21)
    const auditsBeforeRepeat = state.auditLogs.length;
    await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, YEAR_NEXT);
    expect(state.auditLogs.length).toBe(auditsBeforeRepeat);

    // Reopen requires reason (#20)
    await expect(yearTransportSvc.reopenTransportYearSetup(SCHOOL_A, YEAR_NEXT, 'x')).rejects.toThrow(/required/i);
    await yearTransportSvc.reopenTransportYearSetup(SCHOOL_A, YEAR_NEXT, 'Change route 1 capacity');
    const overviewDraft = await yearTransportSvc.getTransportYearOverview(SCHOOL_A, YEAR_NEXT);
    expect(overviewDraft.status).toBe('DRAFT');

    // Re-approve and activate -> ACTIVATED rejects reopen & all writes (#19, #20)
    await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, YEAR_NEXT);
    await academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'admin@a.test' });
    await expect(yearTransportSvc.reopenTransportYearSetup(SCHOOL_A, YEAR_NEXT, 'Need another change')).rejects.toThrow(/ACTIVATED and cannot be reopened/i);
    await expect(yearTransportSvc.updateYearRoute(SCHOOL_A, YEAR_NEXT, yrRoutes[0].id, { capacity: 99 })).rejects.toThrow(/ACTIVATED and cannot be edited/i);

    // Audit trail present (#22)
    const actions = new Set(state.auditLogs.map((a) => a.actionPerformed));
    expect(actions.has('START_TRANSPORT_YEAR_SETUP')).toBe(true);
    expect(actions.has('UPDATE_TRANSPORT_YEAR_FEE_DRAFT')).toBe(true);
    expect(actions.has('APPROVE_TRANSPORT_YEAR_ASSIGNMENTS')).toBe(true);
    expect(actions.has('APPROVE_TRANSPORT_YEAR_SETUP')).toBe(true);
    expect(actions.has('REOPEN_TRANSPORT_YEAR_SETUP')).toBe(true);
    expect(actions.has('ACTIVATE_TRANSPORT_YEAR_SETUP')).toBe(true);
  });

  it('Test #23 - #25: Strict enrollment eligibility (D1-D3) & outgoing history preservation (D4-D6)', async () => {
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});
    const eligible = await yearTransportSvc.listYearEligibleStudents(SCHOOL_A, YEAR_NEXT);
    const ids = eligible.map((e) => e.studentId);

    // Only PROMOTED / ACTIVE / RETAINED of SCHOOL_A appear (#23)
    expect(ids).toEqual([STU_CONF_1, STU_CONF_2, STU_CONF_3]);
    expect(ids).not.toContain(STU_DRAFT);
    expect(ids).not.toContain(STU_TRANSFERRED);
    expect(ids).not.toContain(STU_WITHDRAWN);
    expect(ids).not.toContain(STU_GRADUATED);
    expect(ids).not.toContain(STU_OTHER_SCHOOL);

    // Ineligible students blocked at assignment create (#24)
    for (const badId of [STU_DRAFT, STU_TRANSFERRED, STU_WITHDRAWN, STU_GRADUATED, STU_OTHER_SCHOOL]) {
      await expect(
        yearTransportSvc.createYearAssignments(SCHOOL_A, YEAR_NEXT, { routeId: ROUTE_1, busStopId: STOP_1, studentIds: [badId] })
      ).rejects.toThrow(/confirmed active\/promoted\/retained enrolment/i);
    }

    // Activate next year -> outgoing 2026-2027 assignments snapshotted as ENDED and live fields cleared for unapproved students (#25)
    await confirmAndApproveSetupForNextYear({ id: ADMIN_A, email: 'admin@a.test' }, { skipStart: true });
    await academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'admin@a.test' });

    const prevHistory = await transportReportSvc.getTransportStudentReport(SCHOOL_A, { academicYearId: YEAR_CURR });
    expect(prevHistory.data.map((r) => r.id)).toContain(STU_DRAFT);
    expect(prevHistory.data.find((r) => r.id === STU_DRAFT).routeId).toBe(ROUTE_1);
  });

  it('Test #26, #27, #29: Year-scoped capacity counts PROPOSED + APPROVED, enforces single & bulk, and revalidates at approval/activation', async () => {
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});
    // ROUTE_1 capacity = 2; STU_CONF_1 is already PROPOSED (1/2 occupied)
    // Live Student table also has STU_DRAFT & STU_TRANSFERRED mapped on ROUTE_1 (ignored for upcoming capacity: #26)
    await yearTransportSvc.createYearAssignments(SCHOOL_A, YEAR_NEXT, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      studentIds: [STU_CONF_2]
    }); // 2/2 occupied

    // Bulk/single exceeding capacity fails (#27)
    await expect(
      yearTransportSvc.createYearAssignments(SCHOOL_A, YEAR_NEXT, {
        routeId: ROUTE_1,
        busStopId: STOP_1,
        studentIds: [STU_CONF_3]
      })
    ).rejects.toThrow(/capacity is 2/i);

    // Lower capacity below existing count blocked
    const yrRoutes = await yearTransportSvc.listYearRoutes(SCHOOL_A, YEAR_NEXT);
    const yr1 = yrRoutes.find((r) => r.routeId === ROUTE_1);
    await expect(yearTransportSvc.updateYearRoute(SCHOOL_A, YEAR_NEXT, yr1.id, { capacity: 1 })).rejects.toThrow(/already assigned/i);

    // Simulate external corruption exceeding capacity before approve -> approval blocks (#29)
    state.transportYearAssignments.push({
      id: nextId(),
      schoolId: SCHOOL_A,
      academicYearId: YEAR_NEXT,
      setupId: state.transportYearSetups[0].id,
      studentId: STU_CONF_3,
      enrollmentId: 'e1111111-1111-4111-8111-000000000003',
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup',
      status: 'APPROVED',
      source: 'MANUAL'
    });
    const drafts = await yearTransportSvc.listYearFeeDrafts(SCHOOL_A, YEAR_NEXT);
    for (let i = 0; i < drafts.length; i++) {
      await yearTransportSvc.updateYearFeeDraft(SCHOOL_A, YEAR_NEXT, drafts[i].id, {
        kind: drafts[i].kind,
        busStopId: drafts[i].busStopId,
        slabName: drafts[i].slabName,
        dueDate: `2027-0${7 + i}-10`,
        amount: 3500
      });
    }
    await expect(yearTransportSvc.approveTransportYearSetup(SCHOOL_A, YEAR_NEXT)).rejects.toThrow(/exceeding capacity 2/i);
  });

  it('Test #30 & #31: Reports show historical assignment route vs live fallback, upcoming report is empty without invoices, and tenant isolation enforced', async () => {
    const app = buildApp();
    // Cross-tenant yearId rejected (#31)
    const crossRes = await request(app).get(`/api/v1/transport/year/${YEAR_OTHER_SCHOOL}/overview`);
    expect(crossRes.status).toBe(404);

    // Upcoming year report stays empty with no invoices (#30 / 4.8)
    const upcomingRep = await transportReportSvc.getTransportStudentReport(SCHOOL_A, { academicYearId: YEAR_NEXT });
    expect(upcomingRep.data).toEqual([]);

    // Start, assign STU_CONF_1 to ROUTE_2 / STOP_2 in YEAR_NEXT, approve, activate & check 2026-2027 still shows ROUTE_1 (#30)
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});
    const stu1Assign = (await yearTransportSvc.listYearEligibleStudents(SCHOOL_A, YEAR_NEXT)).find((s) => s.studentId === STU_CONF_1).assignment;
    await yearTransportSvc.updateYearAssignment(SCHOOL_A, YEAR_NEXT, stu1Assign.id, {
      routeId: ROUTE_2,
      busStopId: STOP_2,
      travelMode: 'Drop'
    });
    await yearTransportSvc.decideYearAssignments(SCHOOL_A, YEAR_NEXT, [stu1Assign.id], 'APPROVED');
    const drafts = await yearTransportSvc.listYearFeeDrafts(SCHOOL_A, YEAR_NEXT);
    for (let i = 0; i < drafts.length; i++) {
      await yearTransportSvc.updateYearFeeDraft(SCHOOL_A, YEAR_NEXT, drafts[i].id, {
        kind: drafts[i].kind,
        busStopId: drafts[i].busStopId,
        slabName: drafts[i].slabName,
        dueDate: `2027-0${7 + i}-10`,
        amount: 4000
      });
    }
    await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, YEAR_NEXT);
    await academicYearSvc.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'a@t' });

    const pastStuRep = await transportReportSvc.getTransportStudentReport(SCHOOL_A, { academicYearId: YEAR_CURR });
    const rowCurr = pastStuRep.data.find((r) => r.id === STU_CONF_1);
    expect(rowCurr.routeId).toBe(ROUTE_1);
    expect(rowCurr.stopName).toBe('Anna Nagar');

    const newStuRep = await transportReportSvc.getTransportStudentReport(SCHOOL_A, { academicYearId: YEAR_NEXT });
    const rowNext = newStuRep.data.find((r) => r.id === STU_CONF_1);
    expect(rowNext.routeId).toBe(ROUTE_2);
    expect(rowNext.stopName).toBe('RS Puram');
  });

  it('Section 3: P2021 missing transport_year_setups / transport_year_assignments falls back to legacy safely, while other errors propagate & roll back', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // 1. P2021 on transport_year_setups in guardTransportYearActivation / setCurrentYear -> legacy no-setup
    const origFindFirst = mockPrisma.current.transportYearSetup.findFirst;
    const makeP2021 = (table) => Object.assign(new Error(`The table \`public.${table}\` does not exist`), { code: 'P2021', meta: { table: `public.${table}` } });

    const fakeTxP2021 = {
      ...mockPrisma.current,
      transportYearSetup: {
        ...mockPrisma.current.transportYearSetup,
        findFirst: async () => { throw makeP2021('transport_year_setups'); }
      }
    };
    await expect(yearTransportSvc.guardTransportYearActivation(SCHOOL_A, YEAR_NEXT, fakeTxP2021)).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();

    // 2. P2021 on ANOTHER table (e.g. academic_years) must NOT be swallowed
    const fakeTxWrongTable = {
      ...mockPrisma.current,
      transportYearSetup: {
        ...mockPrisma.current.transportYearSetup,
        findFirst: async () => { throw makeP2021('academic_years'); }
      }
    };
    await expect(yearTransportSvc.guardTransportYearActivation(SCHOOL_A, YEAR_NEXT, fakeTxWrongTable)).rejects.toMatchObject({ code: 'P2021' });

    // 3. Non-P2021 error must NOT be swallowed
    const fakeTxGeneric = {
      ...mockPrisma.current,
      transportYearSetup: {
        ...mockPrisma.current.transportYearSetup,
        findFirst: async () => { throw new Error('DB_CONNECTION_LOST'); }
      }
    };
    await expect(yearTransportSvc.guardTransportYearActivation(SCHOOL_A, YEAR_NEXT, fakeTxGeneric)).rejects.toThrow('DB_CONNECTION_LOST');

    // 4. P2021 on transport_year_assignments in transport.report.service falls back to live Student fields
    const origAssignFindMany = mockPrisma.current.transportYearAssignment.findMany;
    mockPrisma.current.transportYearAssignment.findMany = async () => { throw makeP2021('transport_year_assignments'); };
    const reportFallback = await transportReportSvc.getTransportStudentReport(SCHOOL_A, { academicYearId: YEAR_CURR });
    expect(reportFallback.data.length).toBeGreaterThan(0);

    // 5. P2021 on transport_year_setups when viewing an upcoming year overview returns clear 503 guidance instead of 500
    mockPrisma.current.transportYearSetup.findFirst = async () => { throw makeP2021('transport_year_setups'); };
    await expect(yearTransportSvc.getTransportYearOverview(SCHOOL_A, YEAR_NEXT)).rejects.toMatchObject({
      statusCode: 503,
      message: expect.stringContaining('20261222100000_transport_academic_year_workflow')
    });

    mockPrisma.current.transportYearSetup.findFirst = origFindFirst;
    mockPrisma.current.transportYearAssignment.findMany = origAssignFindMany;

    // 6. P2022 / P2021 on outdated transport_year_routes.draft_key or missing transport_year_stops returns 503 guidance (not 500)
    const origYrRouteFindMany = mockPrisma.current.transportYearRoute.findMany;
    const origYrStopFindMany = mockPrisma.current.transportYearStop.findMany;
    const makeP2022 = (column) => Object.assign(new Error(`The column \`${column}\` does not exist in the current database`), { code: 'P2022', meta: { column } });
    mockPrisma.current.transportYearRoute.findMany = async () => { throw makeP2022('draft_key'); };
    await expect(yearTransportSvc.getTransportYearOverview(SCHOOL_A, YEAR_NEXT)).rejects.toMatchObject({
      statusCode: 503,
      message: expect.stringContaining('20261223100000_transport_year_stops_and_draft_keys')
    });
    const currFallback = await yearTransportSvc.getTransportYearOverview(SCHOOL_A, YEAR_CURR);
    expect(currFallback.status).toBe('NONE');

    mockPrisma.current.transportYearRoute.findMany = origYrRouteFindMany;
    mockPrisma.current.transportYearStop.findMany = async () => { throw makeP2021('transport_year_stops'); };
    await expect(yearTransportSvc.getTransportYearOverview(SCHOOL_A, YEAR_NEXT)).rejects.toMatchObject({
      statusCode: 503,
      message: expect.stringContaining('20261223100000_transport_year_stops_and_draft_keys')
    });
    mockPrisma.current.transportYearStop.findMany = origYrStopFindMany;
    warnSpy.mockRestore();
  });

  it('Section 4: refresh-proposals adds newly eligible mapped students without modifying existing PROPOSED/APPROVED/REJECTED rows, rejects non-DRAFT, isolates tenants', async () => {
    // Initially STU_DRAFT is mapped on live ROUTE_1/STOP_1 but is a draft enrolment -> not included on start
    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});
    let ov = await yearTransportSvc.getTransportYearOverview(SCHOOL_A, YEAR_NEXT);
    expect(ov.counts.mappedCurrentNotEligibleTotal).toBeGreaterThanOrEqual(2); // STU_DRAFT & STU_TRANSFERRED
    expect(ov.warnings.some((w) => w.code === 'MAPPED_STUDENTS_NOT_YET_ELIGIBLE')).toBe(true);

    // Reject STU_CONF_1 (verify refresh never recreates a REJECTED row)
    const carried = (await yearTransportSvc.listYearEligibleStudents(SCHOOL_A, YEAR_NEXT)).find((s) => s.studentId === STU_CONF_1).assignment;
    await yearTransportSvc.decideYearAssignments(SCHOOL_A, YEAR_NEXT, [carried.id], 'REJECTED');

    // Promote STU_DRAFT to confirmed ACTIVE and give another student live mapping + other school student live mapping
    const enrDraft = state.studentAcademicYearEnrollments.find((e) => e.studentId === STU_DRAFT);
    enrDraft.isDraft = false;
    enrDraft.status = 'PROMOTED';
    state.students.find((s) => s.id === STU_OTHER_SCHOOL).transportRouteId = ROUTE_1;
    state.students.find((s) => s.id === STU_OTHER_SCHOOL).busStopId = STOP_1;

    // Refresh via Express route -> adds STU_DRAFT cleanly as PROPOSED/CARRIED, leaves STU_CONF_1 REJECTED, ignores STU_OTHER_SCHOOL
    const app = buildApp();
    const res1 = await request(app).post(`/api/v1/transport/year/${YEAR_NEXT}/assignments/refresh-proposals`);
    expect(res1.status).toBe(200);
    expect(res1.body.data.created).toBe(1);

    // Repeat refresh -> idempotent (created: 0)
    const res2 = await request(app).post(`/api/v1/transport/year/${YEAR_NEXT}/assignments/refresh-proposals`);
    expect(res2.status).toBe(200);
    expect(res2.body.data.created).toBe(0);

    const after = await yearTransportSvc.listYearEligibleStudents(SCHOOL_A, YEAR_NEXT);
    expect(after.find((s) => s.studentId === STU_DRAFT)?.assignmentStatus).toBe('PROPOSED');
    expect(after.find((s) => s.studentId === STU_CONF_1)?.assignmentStatus).toBe('REJECTED');
    expect(after.some((s) => s.studentId === STU_OTHER_SCHOOL)).toBe(false);

    // Reject refresh on APPROVED setup
    const drafts = await yearTransportSvc.listYearFeeDrafts(SCHOOL_A, YEAR_NEXT);
    for (let i = 0; i < drafts.length; i++) {
      await yearTransportSvc.updateYearFeeDraft(SCHOOL_A, YEAR_NEXT, drafts[i].id, {
        kind: drafts[i].kind,
        busStopId: drafts[i].busStopId,
        slabName: drafts[i].slabName,
        dueDate: `2027-0${7 + i}-10`,
        amount: 3500
      });
    }
    await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, YEAR_NEXT);
    const resApproved = await request(app).post(`/api/v1/transport/year/${YEAR_NEXT}/assignments/refresh-proposals`);
    expect(resApproved.status).toBe(409);
  });

  it('Isolation & Same-Flow Gaps (#33): brand-new year routes/stops stay invisible to live endpoints until activation and materialize once', async () => {
    const app = buildApp();
    const liveRoutesBefore = state.routes.length;
    const liveStopsBefore = state.busStops.length;

    const preOv = await request(app).get(`/api/v1/transport/year/${YEAR_NEXT}/overview`);
    expect(preOv.body.data.preview.sourceYearLabel).toContain('2026-2027');

    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});

    // Blockers before confirming fees include structured { tab: 'fees', rowId }
    const unconfirmedOv = await request(app).get(`/api/v1/transport/year/${YEAR_NEXT}/overview`);
    expect(unconfirmedOv.body.data.blockers.some((b) => b.tab === 'fees' && Boolean(b.rowId))).toBe(true);

    // 1. Add brand-new year-only route (West Express) -> NOT in live transport_routes
    const createRouteRes = await request(app)
      .post(`/api/v1/transport/year/${YEAR_NEXT}/routes`)
      .send({ name: 'West Express', vehicleId: VEH_1, driverName: 'Kamal', driverPhone: '9876543299', capacity: 25 });
    expect(createRouteRes.status).toBe(201);
    expect(createRouteRes.body.data.routeId).toBeNull();
    expect(state.routes).toHaveLength(liveRoutesBefore);

    // 2. Add brand-new year-only stop (New Colony) -> NOT in live bus_stops
    const createStopRes = await request(app)
      .post(`/api/v1/transport/year/${YEAR_NEXT}/stops`)
      .send({ stopName: 'New Colony', slabName: '10 KM', routeIds: [createRouteRes.body.data.id] });
    expect(createStopRes.status).toBe(201);
    expect(state.busStops).toHaveLength(liveStopsBefore);

    // 3. Add a fee draft for the brand-new year stop & confirm all drafts
    const feeRes = await request(app)
      .post(`/api/v1/transport/year/${YEAR_NEXT}/fee-drafts`)
      .send({ kind: 'STOP', yearStopId: createStopRes.body.data.id, dueDate: '2027-09-10', amount: 3600 });
    expect(feeRes.status).toBe(201);

    const confirmRes = await request(app)
      .post(`/api/v1/transport/year/${YEAR_NEXT}/fee-drafts/confirm-all`);
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.data.confirmed).toBeGreaterThanOrEqual(2);

    // Approve assignment and setup -> STILL not in live tables!
    const eligible = await yearTransportSvc.listYearEligibleStudents(SCHOOL_A, YEAR_NEXT);
    const s1Assign = eligible.find((s) => s.studentId === STU_CONF_1).assignment;
    await yearTransportSvc.decideYearAssignments(SCHOOL_A, YEAR_NEXT, [s1Assign.id], 'APPROVED');
    await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, YEAR_NEXT);
    expect(state.routes).toHaveLength(liveRoutesBefore);
    expect(state.busStops).toHaveLength(liveStopsBefore);

    // 5. Activate -> materializes West Express route & New Colony stop ONCE
    await mockPrisma.current.$transaction((tx) => yearTransportSvc.activateTransportYear(SCHOOL_A, YEAR_NEXT, tx));
    expect(state.routes.some((r) => r.name === 'West Express')).toBe(true);
    expect(state.busStops.some((s) => s.stopName === 'New Colony')).toBe(true);
    const routesAfterAct = state.routes.length;
    const stopsAfterAct = state.busStops.length;

    // Repeat activation is a strict no-op
    await mockPrisma.current.$transaction((tx) => yearTransportSvc.activateTransportYear(SCHOOL_A, YEAR_NEXT, tx));
    expect(state.routes).toHaveLength(routesAfterAct);
    expect(state.busStops).toHaveLength(stopsAfterAct);
  });

  it('Same-Flow Gaps (#34): non-continuing list shows real exit reasons & overview preview returns real counts', async () => {
    const app = buildApp();
    const ovBefore = await request(app).get(`/api/v1/transport/year/${YEAR_NEXT}/overview`);
    expect(ovBefore.status).toBe(200);
    expect(ovBefore.body.data.preview.counts).toMatchObject({
      routes: 2,
      stopLinks: 2,
      feeRows: 2,
      eligibleStudents: 1
    });

    await yearTransportSvc.startTransportYearSetup(SCHOOL_A, YEAR_NEXT, {});
    const ncRes = await request(app).get(`/api/v1/transport/year/${YEAR_NEXT}/non-continuing`);
    expect(ncRes.status).toBe(200);
    const nc = ncRes.body.data;
    expect(nc.some((x) => x.studentId === STU_TRANSFERRED && x.reason === 'Transferred')).toBe(true);
    expect(nc.some((x) => x.studentId === STU_DRAFT && x.reason === 'No confirmed enrolment')).toBe(true);
  });
});
