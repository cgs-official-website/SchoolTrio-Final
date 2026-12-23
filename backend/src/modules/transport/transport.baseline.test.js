import { describe, it, expect, vi, beforeEach } from 'vitest';

const SCHOOL_A = '11111111-1111-4111-8111-111111111111';
const YEAR_CURR = '99999999-9999-4999-8999-999999999991';
const YEAR_NEXT = '99999999-9999-4999-8999-999999999992';
const YEAR_CLOSED = '99999999-9999-4999-8999-999999999990';
const VEH_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ROUTE_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const ROUTE_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
const STOP_1 = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const STOP_2 = 'cccccccc-cccc-4ccc-8ccc-000000000002';
const STU_1 = 'dddddddd-dddd-4ddd-8ddd-000000000001';
const STU_2 = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const CLASS_1 = 'eeeeeeee-eeee-4eee-8eee-000000000001';
const SEC_1 = 'ffffffff-ffff-4fff-8fff-000000000001';

const state = vi.hoisted(() => ({
  seq: 1,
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
  auditLogs: []
}));

function nextId() {
  state.seq += 1;
  return `77777777-7777-4777-8777-${String(state.seq).padStart(12, '0')}`;
}

function matchScalar(actual, cond) {
  if (cond === undefined) return true;
  if (cond === null) return actual === null || actual === undefined;
  if (typeof cond !== 'object' || cond instanceof Date) {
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
      } else if (k === 'NOT') {
        const arr = Array.isArray(v) ? v : [v];
        if (arr.some((sub) => filterRows([r], sub, rowPredicate).length === 1)) return false;
      } else if (rowPredicate && rowPredicate(r, k, v) !== undefined) {
        if (!rowPredicate(r, k, v)) return false;
      } else if (!matchScalar(r[k], v)) {
        return false;
      }
    }
    return true;
  });
}

function hydrateStop(s) {
  if (!s) return null;
  const links = state.busStopRoutes.filter((l) => l.busStopId === s.id);
  const routes = links
    .map((l) => {
      const route = state.routes.find((r) => r.id === l.routeId);
      if (!route) return null;
      const vehicle = state.vehicles.find((v) => v.id === route.vehicleId) || null;
      return { route: { ...route, vehicle } };
    })
    .filter(Boolean);
  return {
    ...s,
    routes,
    _count: {
      students: state.students.filter((st) => st.busStopId === s.id).length,
      fees: state.busFees.filter((f) => f.busStopId === s.id).length
    }
  };
}

function hydrateFee(f) {
  if (!f) return null;
  const stop = f.busStopId ? state.busStops.find((s) => s.id === f.busStopId) || null : null;
  return { ...f, busStop: stop };
}

function hydrateRoute(r) {
  if (!r) return null;
  const vehicle = r.vehicleId ? state.vehicles.find((v) => v.id === r.vehicleId) || null : null;
  const students = state.students
    .filter((s) => s.transportRouteId === r.id)
    .map((s) => ({
      ...s,
      class: state.classes.find((c) => c.id === s.classId) || null,
      section: state.sections.find((sec) => sec.id === s.sectionId) || null,
      pickupStop: null
    }));
  return { ...r, vehicle, stops: [], students, _count: { students: students.length } };
}

function hydrateVehicle(v) {
  if (!v) return null;
  return {
    ...v,
    routes: state.routes.filter((r) => r.vehicleId === v.id).map((r) => ({ id: r.id, name: r.name, routeNumber: r.routeNumber }))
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
    invoices: invs
  };
}

function makeMockPrisma() {
  const tx = {
    $transaction: async (fn) => fn(tx),
    $queryRaw: async (strings, ...vals) => {
      const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
      if (sql.includes('FROM transport_routes')) {
        const [schoolId, routeId] = vals;
        const r = state.routes.find((x) => x.schoolId === schoolId && x.id === routeId);
        return r ? [{ id: r.id, schoolId: r.schoolId, capacity: r.capacity, name: r.name }] : [];
      }
      return [];
    },
    transportVehicle: {
      findMany: async ({ where } = {}) => filterRows(state.vehicles, where).map(hydrateVehicle),
      findFirst: async ({ where } = {}) => hydrateVehicle(filterRows(state.vehicles, where)[0] || null),
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.vehicles.push(row);
        return hydrateVehicle(row);
      },
      update: async ({ where, data }) => {
        const idx = state.vehicles.findIndex((v) =>
          where?.schoolId_id ? v.schoolId === where.schoolId_id.schoolId && v.id === where.schoolId_id.id : v.id === where.id
        );
        if (idx < 0) throw new Error('Vehicle not found');
        state.vehicles[idx] = { ...state.vehicles[idx], ...data, updatedAt: new Date() };
        return hydrateVehicle(state.vehicles[idx]);
      },
      delete: async ({ where }) => {
        const idx = state.vehicles.findIndex((v) =>
          where?.schoolId_id ? v.schoolId === where.schoolId_id.schoolId && v.id === where.schoolId_id.id : v.id === where.id
        );
        if (idx < 0) throw new Error('Vehicle not found');
        const [removed] = state.vehicles.splice(idx, 1);
        return removed;
      }
    },
    transportRoute: {
      findMany: async ({ where } = {}) => filterRows(state.routes, where).map(hydrateRoute),
      findFirst: async ({ where } = {}) => hydrateRoute(filterRows(state.routes, where)[0] || null),
      count: async ({ where } = {}) => filterRows(state.routes, where).length,
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.routes.push(row);
        return hydrateRoute(row);
      },
      update: async ({ where, data }) => {
        const idx = state.routes.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        if (idx < 0) throw new Error('Route not found');
        state.routes[idx] = { ...state.routes[idx], ...data, updatedAt: new Date() };
        return hydrateRoute(state.routes[idx]);
      },
      delete: async ({ where }) => {
        const idx = state.routes.findIndex((r) =>
          where?.schoolId_id ? r.schoolId === where.schoolId_id.schoolId && r.id === where.schoolId_id.id : r.id === where.id
        );
        const [removed] = state.routes.splice(idx, 1);
        return removed;
      }
    },
    busStop: {
      findMany: async ({ where } = {}) => {
        const rows = filterRows(state.busStops, where, (s, k, v) => {
          if (k === 'routes' && v?.some?.routeId) {
            return state.busStopRoutes.some((l) => l.busStopId === s.id && l.routeId === v.some.routeId);
          }
          return undefined;
        });
        return rows.map(hydrateStop);
      },
      findFirst: async ({ where } = {}) => hydrateStop(filterRows(state.busStops, where)[0] || null),
      create: async ({ data }) => {
        const { routes: nestedRoutes, ...rest } = data;
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...rest };
        state.busStops.push(row);
        for (const item of nestedRoutes?.create || []) {
          state.busStopRoutes.push({ id: nextId(), schoolId: item.schoolId, busStopId: row.id, routeId: item.routeId });
        }
        return hydrateStop(row);
      },
      update: async ({ where, data }) => {
        const idx = state.busStops.findIndex((s) =>
          where?.schoolId_id ? s.schoolId === where.schoolId_id.schoolId && s.id === where.schoolId_id.id : s.id === where.id
        );
        state.busStops[idx] = { ...state.busStops[idx], ...data, updatedAt: new Date() };
        return hydrateStop(state.busStops[idx]);
      },
      delete: async ({ where }) => {
        const idx = state.busStops.findIndex((s) =>
          where?.schoolId_id ? s.schoolId === where.schoolId_id.schoolId && s.id === where.schoolId_id.id : s.id === where.id
        );
        const [removed] = state.busStops.splice(idx, 1);
        state.busStopRoutes = state.busStopRoutes.filter((l) => l.busStopId !== removed.id);
        return removed;
      }
    },
    busStopRoute: {
      findFirst: async ({ where } = {}) => filterRows(state.busStopRoutes, where)[0] || null,
      createMany: async ({ data = [] }) => {
        let count = 0;
        for (const row of data) {
          const exists = state.busStopRoutes.some((l) => l.busStopId === row.busStopId && l.routeId === row.routeId);
          if (!exists) {
            state.busStopRoutes.push({ id: nextId(), ...row });
            count += 1;
          }
        }
        return { count };
      },
      deleteMany: async ({ where } = {}) => {
        const before = state.busStopRoutes.length;
        state.busStopRoutes = state.busStopRoutes.filter((l) => {
          if (where.busStopId && l.busStopId !== where.busStopId) return true;
          if (where.routeId?.notIn && where.routeId.notIn.includes(l.routeId)) return true;
          return false;
        });
        return { count: before - state.busStopRoutes.length };
      }
    },
    busFee: {
      findMany: async ({ where } = {}) => filterRows(state.busFees, where).map(hydrateFee),
      findFirst: async ({ where } = {}) => hydrateFee(filterRows(state.busFees, where)[0] || null),
      create: async ({ data }) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.busFees.push(row);
        return hydrateFee(row);
      },
      update: async ({ where, data }) => {
        const idx = state.busFees.findIndex((f) =>
          where?.schoolId_id ? f.schoolId === where.schoolId_id.schoolId && f.id === where.schoolId_id.id : f.id === where.id
        );
        state.busFees[idx] = { ...state.busFees[idx], ...data, updatedAt: new Date() };
        return hydrateFee(state.busFees[idx]);
      },
      delete: async ({ where }) => {
        const idx = state.busFees.findIndex((f) =>
          where?.schoolId_id ? f.schoolId === where.schoolId_id.schoolId && f.id === where.schoolId_id.id : f.id === where.id
        );
        const [removed] = state.busFees.splice(idx, 1);
        return removed;
      }
    },
    student: {
      findMany: async ({ where, select, include } = {}) => {
        const invPred = (inv, k, v) => {
          if (k === 'feeStructure' && v && typeof v === 'object') {
            const target = 'is' in v ? v.is : v;
            if (!inv.feeStructure) return false;
            return filterRows([inv.feeStructure], target).length === 1;
          }
          if (k === 'academicYear' && v && typeof v === 'object') {
            const target = 'is' in v ? v.is : v;
            if (!inv.academicYear) return target === null;
            return filterRows([inv.academicYear], target).length === 1;
          }
          return undefined;
        };
        const rows = filterRows(state.students, where, (s, k, v) => {
          if (k === 'invoices' && v?.some) {
            const studInvs = hydrateStudent(s).invoices;
            return filterRows(studInvs, v.some, invPred).length > 0;
          }
          return undefined;
        });
        const invWhere = select?.invoices?.where || include?.invoices?.where;
        return rows.map((r) => {
          const h = hydrateStudent(r);
          if (invWhere) h.invoices = filterRows(h.invoices, invWhere, invPred);
          return h;
        });
      },
      findFirst: async ({ where } = {}) => hydrateStudent(filterRows(state.students, where)[0] || null),
      count: async ({ where } = {}) => filterRows(state.students, where).length,
      updateMany: async ({ where, data }) => {
        const targets = filterRows(state.students, where);
        for (const t of targets) Object.assign(t, data);
        return { count: targets.length };
      },
      update: async ({ where, data }) => {
        const target = state.students.find((s) =>
          where?.schoolId_id ? s.schoolId === where.schoolId_id.schoolId && s.id === where.schoolId_id.id : s.id === where.id
        );
        if (!target) throw new Error('Student not found');
        Object.assign(target, data);
        return hydrateStudent(target);
      }
    },
    feeCategory: {
      findFirst: async ({ where } = {}) => filterRows(state.feeCategories, where)[0] || null,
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
        const row = { id: nextId(), academicYearId: null, feeCategoryId: null, customData: null, createdAt: new Date(), updatedAt: new Date(), ...data };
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
            const target = 'is' in v ? v.is : v;
            if (!inv.feeStructure) return false;
            return filterRows([inv.feeStructure], target).length === 1;
          }
          if (k === 'academicYear' && v && typeof v === 'object') {
            const target = 'is' in v ? v.is : v;
            if (!inv.academicYear) return target === null;
            return filterRows([inv.academicYear], target).length === 1;
          }
          return undefined;
        });
      },
      findFirst: async ({ where } = {}) => filterRows(state.invoices, where)[0] || null,
      create: async ({ data }) => {
        const row = { id: nextId(), academicYearId: null, carriedFromInvoiceId: null, customData: null, paidAt: null, paymentMode: null, receiptNumber: null, transactionReference: null, createdAt: new Date(), ...data };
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
            x.schoolId === (where?.schoolId_category?.schoolId || create.schoolId) &&
            x.category === (where?.schoolId_category?.category || create.category)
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
    academicYearClass: { findMany: async () => state.academicYearClasses },
    academicYearSubject: { findMany: async () => state.academicYearSubjects },
    staffAcademicYear: { findMany: async () => state.staffAcademicYears },
    studentAcademicYearEnrollment: {
      findMany: async ({ where } = {}) => filterRows(state.studentAcademicYearEnrollments, where),
      createMany: async () => ({ count: 0 }),
      count: async () => 0
    },
    academicYearModuleSetup: { upsert: async () => null },
    sectionClassTeacher: { findMany: async () => [], deleteMany: async () => ({ count: 0 }), createMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }) },
    staffProfile: { findMany: async () => [] },
    class: { updateMany: async () => ({ count: 0 }) },
    section: { updateMany: async () => ({ count: 0 }) }
  };
  return tx;
}

const mockPrisma = vi.hoisted(() => ({ current: null }));
const mockNotifyParents = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('../../database/prisma.client.js', () => ({
  get prisma() {
    return mockPrisma.current;
  }
}));

vi.mock('../notifications/notification.helper.js', () => ({
  notifyParentsOfNewFees: mockNotifyParents
}));

vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn(async (entry) => {
    state.auditLogs.push(entry);
    return entry;
  })
}));

import * as v1Service from './transport.service.js';
import * as v2Service from './transport.v2.service.js';
import * as billing from './transport.billing.js';
import * as reportService from './transport.report.service.js';
import * as yearService from '../academic-years/academic-year.service.js';

function seedBaseline() {
  state.seq = 1;
  state.vehicles = [
    { id: VEH_1, schoolId: SCHOOL_A, registrationNumber: 'TN33AB1234', model: 'Eicher 40', capacity: 40, status: 'Active', customData: { vehicleName: 'Bus One' } }
  ];
  state.routes = [
    { id: ROUTE_1, schoolId: SCHOOL_A, name: 'Route A', routeNumber: 'R1', vehicleId: VEH_1, driverName: 'Ravi', driverPhone: '9876543210', capacity: 2 },
    { id: ROUTE_2, schoolId: SCHOOL_A, name: 'Route B', routeNumber: 'R2', vehicleId: null, driverName: 'Mani', driverPhone: '9876543211', capacity: 25 }
  ];
  state.busStops = [
    { id: STOP_1, schoolId: SCHOOL_A, stopName: 'Gandhi Nagar', slabName: '12 KM', geocode: '11.3,77.7', createdAt: new Date() },
    { id: STOP_2, schoolId: SCHOOL_A, stopName: 'Market Cross', slabName: '18 KM', geocode: null, createdAt: new Date() }
  ];
  state.busStopRoutes = [
    { id: nextId(), schoolId: SCHOOL_A, busStopId: STOP_1, routeId: ROUTE_1 },
    { id: nextId(), schoolId: SCHOOL_A, busStopId: STOP_2, routeId: ROUTE_2 }
  ];
  state.classes = [{ id: CLASS_1, schoolId: SCHOOL_A, name: 'Grade 5' }];
  state.sections = [{ id: SEC_1, schoolId: SCHOOL_A, classId: CLASS_1, name: 'A' }];
  state.students = [
    { id: STU_1, schoolId: SCHOOL_A, firstName: 'Aarav', lastName: 'K', admissionNumber: 'ADM01', status: 'Active', rollNumber: 1, classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null, travelMode: null, transportEffectFrom: null, pickupStopId: null },
    { id: STU_2, schoolId: SCHOOL_A, firstName: 'Diya', lastName: 'R', admissionNumber: 'ADM02', status: 'Active', rollNumber: 2, classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null, travelMode: null, transportEffectFrom: null, pickupStopId: null }
  ];
  state.academicYears = [
    { id: YEAR_CLOSED, schoolId: SCHOOL_A, label: '2025-2026', startDate: '2025-06-01', endDate: '2026-03-31', status: 'CLOSED', isCurrent: false },
    { id: YEAR_CURR, schoolId: SCHOOL_A, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-03-31', status: 'ACTIVE', isCurrent: true },
    { id: YEAR_NEXT, schoolId: SCHOOL_A, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-03-31', status: 'UPCOMING', isCurrent: false }
  ];
  state.schoolSettings = [
    { id: nextId(), schoolId: SCHOOL_A, category: 'academicConfig', data: { currentYear: '2026-2027', yearScopingEnabled: true } }
  ];
  state.busFees = [];
  state.feeCategories = [];
  state.feeStructures = [];
  state.invoices = [];
  state.feeConcessions = [];
  state.parents = [];
  state.parentStudentLinks = [
    { id: nextId(), schoolId: SCHOOL_A, studentId: STU_1, parent: { userId: '99999999-0000-4000-8000-000000000001' } }
  ];
  state.notifications = [];
  state.academicYearClasses = [];
  state.academicYearSubjects = [];
  state.staffAcademicYears = [];
  state.studentAcademicYearEnrollments = [];
  state.auditLogs = [];
  mockPrisma.current = makeMockPrisma();
}

describe('Transport Current-Year Baseline Characterisation (Untouched Code)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedBaseline();
  });

  it('Vehicle, Route, BusStop and BusStopRoute CRUD & validations work as today', async () => {
    // Duplicate vehicle registration rejected
    await expect(
      v1Service.createVehicle(SCHOOL_A, { registrationNumber: 'tn33ab1234', capacity: 35 })
    ).rejects.toThrow(/already exists/i);

    const createdVeh = await v1Service.createVehicle(SCHOOL_A, { registrationNumber: 'TN33CD9999', capacity: 30 });
    expect(createdVeh.registrationNumber).toBe('TN33CD9999');

    // Route validation & creation
    await expect(v1Service.createRoute(SCHOOL_A, { name: 'R', capacity: 10 })).rejects.toThrow(/at least 2/i);
    const createdRoute = await v1Service.createRoute(SCHOOL_A, { name: 'Route C', capacity: 15, vehicleId: createdVeh.id });
    expect(createdRoute.capacity).toBe(15);

    // Bus stop duplicate & detach protections
    await expect(
      v2Service.createBusStop(SCHOOL_A, { stopName: 'gandhi nagar', distanceKm: 12, routeIds: [ROUTE_1] })
    ).rejects.toThrow(/already exists/i);

    const newStop = await v2Service.createBusStop(SCHOOL_A, { stopName: 'Bypass Stop', distanceKm: 8, routeIds: [ROUTE_1] });
    expect(newStop.distanceLabel).toBe('8 KM');

    // Map STU_1 onto ROUTE_1 + STOP_1 -> cannot detach ROUTE_1 from STOP_1 or delete STOP_1
    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup & Drop',
      effectFrom: '2026-06-01',
      studentIds: [STU_1]
    });
    await expect(
      v2Service.updateBusStop(SCHOOL_A, STOP_1, { stopName: 'Gandhi Nagar', distanceKm: 12, routeIds: [ROUTE_2] })
    ).rejects.toThrow(/student\(s\) are mapped/i);
    await expect(v2Service.deleteBusStop(SCHOOL_A, STOP_1)).rejects.toThrow(/Unmap them first/i);
  });

  it('Fee validation: stop-fee overrides slab fee, slab overlap, max 2 phases, duplicate due dates', async () => {
    const slab1 = await v2Service.createBusFee(SCHOOL_A, {
      kind: 'SLAB',
      distanceFromKm: 10,
      distanceToKm: 15,
      dueDate: '2026-07-10',
      amount: 5000
    });
    expect(slab1.slabLabel).toBe('10-15 KM');

    // Overlapping different slab rejected
    await expect(
      v2Service.createBusFee(SCHOOL_A, {
        kind: 'SLAB',
        distanceFromKm: 14,
        distanceToKm: 20,
        dueDate: '2026-08-10',
        amount: 6000
      })
    ).rejects.toThrow(/overlaps/i);

    // Duplicate dueDate rejected
    await expect(
      v2Service.createBusFee(SCHOOL_A, {
        kind: 'SLAB',
        distanceFromKm: 10,
        distanceToKm: 15,
        dueDate: '2026-07-10',
        amount: 5500
      })
    ).rejects.toThrow(/already has a fee for this due date/i);

    // Second phase allowed
    const slab2 = await v2Service.createBusFee(SCHOOL_A, {
      kind: 'SLAB',
      distanceFromKm: 10,
      distanceToKm: 15,
      dueDate: '2026-12-10',
      amount: 5000
    });

    // Third phase in same year rejected
    await expect(
      v2Service.createBusFee(SCHOOL_A, {
        kind: 'SLAB',
        distanceFromKm: 10,
        distanceToKm: 15,
        dueDate: '2027-02-10',
        amount: 5000
      })
    ).rejects.toThrow(/Phase 1 and Phase 2/i);

    // Stop fee overrides slab fee for STOP_1
    const stopFee = await v2Service.createBusFee(SCHOOL_A, {
      kind: 'STOP',
      busStopId: STOP_1,
      dueDate: '2026-07-15',
      amount: 4200
    });

    const resolvedStop1 = billing.resolveFees(state.busFees, state.busStops.find((s) => s.id === STOP_1));
    expect(resolvedStop1.map((f) => f.busFeeId)).toEqual([stopFee.id]);

    // STOP_2 (18 KM) matches nothing here; add 16-20 slab -> matches slab
    const slabHigh = await v2Service.createBusFee(SCHOOL_A, {
      kind: 'SLAB',
      distanceFromKm: 16,
      distanceToKm: 20,
      dueDate: '2026-07-15',
      amount: 7000
    });
    const resolvedStop2 = billing.resolveFees(state.busFees, state.busStops.find((s) => s.id === STOP_2));
    expect(resolvedStop2.map((f) => f.busFeeId)).toEqual([slabHigh.id]);
    expect([slab1.id, slab2.id].length).toBe(2);
  });

  it('Student mapping: checks stop-route link, enforces capacity, updates, and unmaps', async () => {
    // STOP_2 is not on ROUTE_1
    await expect(
      v2Service.createMappings(SCHOOL_A, {
        routeId: ROUTE_1,
        busStopId: STOP_2,
        travelMode: 'Pickup',
        effectFrom: '2026-06-01',
        studentIds: [STU_1]
      })
    ).rejects.toThrow(/not served by route/i);

    // ROUTE_1 capacity = 2 -> map 2 students succeeds, 3rd exceeds capacity
    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup & Drop',
      effectFrom: '2026-06-01',
      studentIds: [STU_1, STU_2]
    });
    const stu3 = { id: 'dddddddd-dddd-4ddd-8ddd-000000000003', schoolId: SCHOOL_A, firstName: 'Kiran', lastName: 'M', admissionNumber: 'ADM03', status: 'Active', classId: CLASS_1, sectionId: SEC_1, transportRouteId: null, busStopId: null };
    state.students.push(stu3);

    await expect(
      v2Service.createMappings(SCHOOL_A, {
        routeId: ROUTE_1,
        busStopId: STOP_1,
        travelMode: 'Drop',
        effectFrom: '2026-06-01',
        studentIds: [stu3.id]
      })
    ).rejects.toThrow(/capacity is 2/i);

    await v2Service.updateMapping(SCHOOL_A, STU_1, {
      routeId: ROUTE_2,
      busStopId: STOP_2,
      travelMode: 'Drop',
      effectFrom: '2026-07-01'
    });
    expect(state.students.find((s) => s.id === STU_1).transportRouteId).toBe(ROUTE_2);
    expect(state.students.find((s) => s.id === STU_1).travelMode).toBe('Drop');

    await v2Service.deleteMapping(SCHOOL_A, STU_1);
    const cleared = state.students.find((s) => s.id === STU_1);
    expect(cleared.transportRouteId).toBeNull();
    expect(cleared.busStopId).toBeNull();
    expect(cleared.travelMode).toBeNull();
    expect(cleared.transportEffectFrom).toBeNull();
  });

  it('syncTransportInvoices: create, update, paid untouched, stale cancel, phase labels, idempotency', async () => {
    const f1 = await v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-07-01', amount: 3000 });
    const f2 = await v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-11-01', amount: 3500 });

    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup & Drop',
      effectFrom: '2026-06-01',
      studentIds: [STU_1]
    });

    expect(state.invoices).toHaveLength(2);
    expect(state.invoices.map((i) => i.feeName).sort()).toEqual([
      'Transport Fee - Phase 1',
      'Transport Fee - Phase 2'
    ]);
    // Current untouched code leaves academicYearId null/undefined on FeeStructure and Invoice
    expect(state.invoices.every((i) => !i.academicYearId)).toBe(true);
    expect(state.notifications).toHaveLength(1);

    // Mark Phase 1 Paid
    const inv1 = state.invoices.find((i) => i.feeName.includes('Phase 1'));
    inv1.status = 'Paid';
    inv1.paidAt = new Date('2026-07-01T10:00:00Z');
    inv1.paymentMode = 'Cash';

    // Run again immediately -> idempotent: no new invoices, no extra notifications
    const resAgain = await billing.syncTransportInvoices(SCHOOL_A, [STU_1]);
    expect(resAgain).toEqual({ created: 0, updated: 0, cancelled: 0 });
    expect(state.invoices).toHaveLength(2);
    expect(state.notifications).toHaveLength(1);

    // Update f1 amount & f2 amount -> Paid inv1 stays at 3000, Pending inv2 updates to 3900
    await v2Service.updateBusFee(SCHOOL_A, f1.id, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-07-01', amount: 9999 });
    await v2Service.updateBusFee(SCHOOL_A, f2.id, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-11-01', amount: 3900 });
    expect(Number(inv1.amount)).toBe(3000);
    expect(inv1.status).toBe('Paid');
    const inv2 = state.invoices.find((i) => i.feeName.includes('Phase 2'));
    expect(Number(inv2.amount)).toBe(3900);

    // Delete f2 -> Pending inv2 is Cancelled, Paid inv1 untouched
    await v2Service.deleteBusFee(SCHOOL_A, f2.id);
    expect(inv2.status).toBe('Cancelled');
    expect(inv1.status).toBe('Paid');
  });

  it('getTransportStudentReport & getTransportPaymentReport return expected current-year shapes', async () => {
    await v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-07-01', amount: 4000 });
    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup & Drop',
      effectFrom: '2026-06-01',
      studentIds: [STU_1]
    });
    state.invoices[0].status = 'Paid';
    state.invoices[0].paidAt = new Date('2026-07-01T08:00:00Z');
    state.invoices[0].paymentMode = 'UPI';
    state.invoices[0].receiptNumber = 'RCP-1';

    const stuReport = await reportService.getTransportStudentReport(SCHOOL_A, { academicYearId: YEAR_CURR });
    expect(stuReport.data).toHaveLength(1);
    expect(stuReport.data[0]).toMatchObject({
      id: STU_1,
      studentName: 'Aarav K',
      routeId: ROUTE_1,
      routeName: 'Route A',
      stopName: 'Gandhi Nagar',
      transportStatus: 'Active',
      totalAmount: 4000,
      paid: 4000,
      due: 0
    });

    const payReport = await reportService.getTransportPaymentReport(SCHOOL_A, { academicYearId: YEAR_CURR });
    expect(payReport.data).toHaveLength(1);
    expect(payReport.data[0]).toMatchObject({
      studentName: 'Aarav K',
      routeName: 'Route A',
      stopName: 'Gandhi Nagar',
      payMode: 'UPI',
      invoiceRef: 'RCP-1',
      amount: 4000
    });
  });

  it('setCurrentYear with no transport setup leaves Student transport columns unchanged', async () => {
    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup',
      effectFrom: '2026-06-01',
      studentIds: [STU_1]
    });

    await yearService.setCurrentYear(SCHOOL_A, YEAR_NEXT, { email: 'admin@school.test', systemRole: 'SCHOOL_ADMIN' });

    const st = state.students.find((s) => s.id === STU_1);
    expect(st.transportRouteId).toBe(ROUTE_1);
    expect(st.busStopId).toBe(STOP_1);
    expect(st.travelMode).toBe('Pickup');
    expect(st.transportEffectFrom).toBe('2026-06-01');
  });

  it('Vehicle & Route CRUD: invalid capacity, missing vehicleId, update and delete checks', async () => {
    await expect(v1Service.createVehicle(SCHOOL_A, { registrationNumber: 'TN33XX0001', capacity: 0 })).rejects.toThrow(/positive integer/i);
    const veh = await v1Service.createVehicle(SCHOOL_A, { registrationNumber: 'TN33EF5678', model: 'Tata 32', capacity: 32 });
    const updVeh = await v1Service.updateVehicle(SCHOOL_A, veh.id, { capacity: 36, status: 'Active' });
    expect(updVeh.capacity).toBe(36);
    const delVeh = await v1Service.deleteVehicle(SCHOOL_A, veh.id);
    expect(delVeh.id).toBe(veh.id);

    await expect(
      v1Service.createRoute(SCHOOL_A, { name: 'Bad Route', capacity: 10, vehicleId: '99999999-9999-4999-8999-000000000999' })
    ).rejects.toThrow(/not found/i);
    const updRoute = await v1Service.updateRoute(SCHOOL_A, ROUTE_2, { driverName: 'Suresh', driverPhone: '9988776655', capacity: 28 });
    expect(updRoute.driverName).toBe('Suresh');
    const tempRoute = await v1Service.createRoute(SCHOOL_A, { name: 'Temp Loop', capacity: 12 });
    const delRoute = await v1Service.deleteRoute(SCHOOL_A, tempRoute.id);
    expect(delRoute.id).toBe(tempRoute.id);
  });

  it('Bus Route & Vehicle deletion guard: blocks deletion when students are assigned and allows after reassignment', async () => {
    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup',
      effectFrom: '2026-06-01',
      studentIds: [STU_1]
    });
    await expect(v1Service.deleteRoute(SCHOOL_A, ROUTE_1)).rejects.toThrow(/reassign them to another bus/i);
    await expect(v1Service.deleteVehicle(SCHOOL_A, VEH_1)).rejects.toThrow(/reassign them to another bus/i);
    expect(state.routes.some((r) => r.id === ROUTE_1)).toBe(true);
    expect(state.vehicles.some((v) => v.id === VEH_1)).toBe(true);

    // Reassign STU_1 to ROUTE_2 -> ROUTE_1 and VEH_1 can now be deleted
    await v2Service.updateMapping(SCHOOL_A, STU_1, {
      routeId: ROUTE_2,
      busStopId: STOP_2,
      travelMode: 'Pickup',
      effectFrom: '2026-06-01'
    });
    const delRoute = await v1Service.deleteRoute(SCHOOL_A, ROUTE_1);
    expect(delRoute.id).toBe(ROUTE_1);
    const delVeh = await v1Service.deleteVehicle(SCHOOL_A, VEH_1);
    expect(delVeh.id).toBe(VEH_1);
  });

  it('BusStop & BusStopRoute validations: missing route in tenant rejected, renaming without students works', async () => {
    await expect(
      v2Service.createBusStop(SCHOOL_A, { stopName: 'Orphan Stop', distanceKm: 5, routeIds: ['99999999-9999-4999-8999-000000000888'] })
    ).rejects.toThrow(/not found/i);
    const stop = await v2Service.createBusStop(SCHOOL_A, { stopName: 'Library Gate', distanceKm: 6, routeIds: [ROUTE_1] });
    const renamed = await v2Service.updateBusStop(SCHOOL_A, stop.id, { stopName: 'Library Main Gate', distanceKm: 7, routeIds: [ROUTE_1, ROUTE_2] });
    expect(renamed.stopName).toBe('Library Main Gate');
    expect(renamed.routes).toHaveLength(2);
    const removed = await v2Service.deleteBusStop(SCHOOL_A, stop.id);
    expect(removed.id).toBe(stop.id);
  });

  it('Fee rules: closed academic year due date is rejected when yearScopingEnabled is true', async () => {
    await expect(
      v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2025-08-01', amount: 2500 })
    ).rejects.toThrow(/closed/i);
  });

  it('Mapping validation: rejects missing student or missing route, updates stop & route atomically', async () => {
    await expect(
      v2Service.createMappings(SCHOOL_A, {
        routeId: ROUTE_1,
        busStopId: STOP_1,
        travelMode: 'Pickup & Drop',
        effectFrom: '2026-06-01',
        studentIds: ['99999999-9999-4999-8999-000000000777']
      })
    ).rejects.toThrow(/not found/i);

    await expect(
      v2Service.createMappings(SCHOOL_A, {
        routeId: '99999999-9999-4999-8999-000000000666',
        busStopId: STOP_1,
        travelMode: 'Pickup',
        effectFrom: '2026-06-01',
        studentIds: [STU_1]
      })
    ).rejects.toThrow(/not found/i);
  });

  it('syncTransportInvoices: sends single consolidated parent alert for multi-phase billing and handles unmap cancellation', async () => {
    await v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-07-10', amount: 2000 });
    await v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-12-10', amount: 2500 });

    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup & Drop',
      effectFrom: '2026-06-01',
      studentIds: [STU_1]
    });

    // Two invoices created, ONE consolidated parent notification sent
    expect(state.invoices).toHaveLength(2);
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].message).toContain('New transport fees for');

    // Unmapping cancels all Pending invoices for that student
    await v2Service.deleteMapping(SCHOOL_A, STU_1);
    expect(state.invoices.every((i) => i.status === 'Cancelled')).toBe(true);
    // Repeat sync keeps Cancelled untouched & creates 0 alerts
    const again = await billing.syncTransportInvoices(SCHOOL_A, [STU_1]);
    expect(again).toEqual({ created: 0, updated: 0, cancelled: 0 });
    expect(state.notifications).toHaveLength(1);
  });

  it('Reports compute active concessions accurately and mark unmapped invoice-holders as Withdraw', async () => {
    await v2Service.createBusFee(SCHOOL_A, { kind: 'STOP', busStopId: STOP_1, dueDate: '2026-07-01', amount: 5000 });
    await v2Service.createMappings(SCHOOL_A, {
      routeId: ROUTE_1,
      busStopId: STOP_1,
      travelMode: 'Pickup & Drop',
      effectFrom: '2026-06-01',
      studentIds: [STU_1]
    });
    const inv = state.invoices[0];
    state.feeConcessions.push({ id: nextId(), invoiceId: inv.id, amount: 1000, status: 'Active' });
    inv.status = 'Paid';
    inv.paidAt = new Date('2026-07-02T09:00:00Z');
    inv.paymentMode = 'Bank';
    inv.receiptNumber = 'RCP-99';

    // Unmap student -> Paid invoice remains reportable under Withdraw status
    await v2Service.deleteMapping(SCHOOL_A, STU_1);

    const stuRep = await reportService.getTransportStudentReport(SCHOOL_A, { academicYearId: YEAR_CURR });
    expect(stuRep.data).toHaveLength(1);
    expect(stuRep.data[0]).toMatchObject({
      id: STU_1,
      transportStatus: 'Withdraw',
      totalAmount: 5000,
      concession: 1000,
      paid: 4000,
      due: 0
    });

    const payRep = await reportService.getTransportPaymentReport(SCHOOL_A, { academicYearId: YEAR_CURR });
    expect(payRep.data).toHaveLength(1);
    expect(payRep.data[0]).toMatchObject({
      invoiceRef: 'RCP-99',
      amount: 4000
    });
  });
});
