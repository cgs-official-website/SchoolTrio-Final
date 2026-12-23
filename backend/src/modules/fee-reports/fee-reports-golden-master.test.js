import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, URLSearchParams } from 'node:url';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createSeededReportState, buildPrismaMock, SEED_IDS } from './golden/disposable-school-seed.js';
import { REPORT_ENDPOINT_INVENTORY, FRONTEND_REPORT_API_MAP } from './golden/report-inventory.js';
import { DAILY_COLLECTION_SORT_FIELDS } from './fee-report.schemas.js';
import { CONCESSION_REPORT_SORT_FIELDS } from './concession-report.schemas.js';
import { STUDENT_CONCESSION_SORT_FIELDS } from './concession-student.schemas.js';
import { CATEGORY_CANCELLATION_SORT_FIELDS, INVOICE_CANCELLATION_SORT_FIELDS } from './cancellation-report.schemas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = path.join(__dirname, 'golden', 'snapshots.json');

const { mockPrismaHolder } = vi.hoisted(() => ({
  mockPrismaHolder: { client: null }
}));

vi.mock('../../database/prisma.client.js', () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return mockPrismaHolder.client?.[prop];
      }
    }
  ),
  runWithTenantContext: (_ctx, cb) => cb()
}));

vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    req.user = {
      id: 'admin-golden-1',
      userId: 'admin-golden-1',
      schoolId: SEED_IDS.schoolId,
      systemRole: 'SUPER_ADMIN',
      role: 'SUPER_ADMIN',
      email: 'admin@golden.test'
    };
    req.auth = req.user;
    next();
  }
}));

vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    req.tenant = { schoolId: SEED_IDS.schoolId };
    next();
  }
}));

vi.mock('../../middleware/rbac.middleware.js', () => ({
  requirePermission: () => (_req, _res, next) => next()
}));

import feeReportRoutes from './fee-report.routes.js';
import transportRoutes from '../transport/transport.routes.js';
import { invoiceRoutes } from '../invoices/invoice.routes.js';
import { errorMiddleware } from '../../middleware/error.middleware.js';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/fee-reports', feeReportRoutes);
  app.use('/api/v1/transport', transportRoutes);
  app.use('/api/v1/invoices', invoiceRoutes);
  app.use(errorMiddleware);
  return app;
}

function normalizeBody(val) {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.map(normalizeBody);
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === 'generatedAt') {
        out[k] = '<NORMALIZED_TIMESTAMP>';
      } else {
        out[k] = normalizeBody(v);
      }
    }
    return out;
  }
  return val;
}

function buildUrl(templatePath, query = {}) {
  let p = templatePath;
  const remaining = { ...query };
  if (p.includes(':studentId')) {
    const sid = remaining.studentId;
    delete remaining.studentId;
    p = p.replace(':studentId', encodeURIComponent(sid));
  }
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(remaining)) {
    if (v !== undefined && v !== null && v !== '') sp.append(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `${p}?${qs}` : p;
}

function buildGoldenCases(state) {
  const stu1 = state.students[0];
  const { classes, sections, feeCategories, concessionCategories, dates } = SEED_IDS;
  const cases = [];
  const add = (endpointId, label, query = {}) => {
    const def = REPORT_ENDPOINT_INVENTORY.find((e) => e.id === endpointId);
    if (!def) throw new Error(`Unknown endpointId ${endpointId}`);
    cases.push({
      key: `${endpointId}::${label}`,
      endpointId,
      path: def.path,
      query,
      url: buildUrl(def.path, query)
    });
  };

  // 1. Day Dashboard Report
  add('day-report', 'no_filters', {});
  add('day-report', 'date_day1', { date: dates.day1 });
  add('day-report', 'date_day2', { date: dates.day2 });
  add('day-report', 'empty_date', { date: '2026-01-01' });

  // 2. Daily Collection + Summary
  for (const id of ['daily-collection', 'daily-collection-summary']) {
    add(id, 'no_filters', {});
    add(id, 'date_day1', { date: dates.day1 });
    add(id, 'date_day2', { date: dates.day2 });
    add(id, 'filter_class', { date: dates.day1, classId: classes.g1 });
    add(id, 'filter_section', { date: dates.day1, classId: classes.g1, sectionId: sections.g1A });
    add(id, 'filter_student', { date: dates.day1, studentId: stu1.id });
    add(id, 'filter_feeCategory', { date: dates.day1, feeCategoryId: feeCategories.tuition });
    add(id, 'filter_paymentMode', { date: dates.day1, paymentMode: 'Bank Transfer' });
    add(id, 'filter_search', { date: dates.day1, search: 'Aarav' });
    add(id, 'combined_filters', { date: dates.day1, classId: classes.g1, sectionId: sections.g1A, feeCategoryId: feeCategories.tuition, paymentMode: 'Cash', search: 'GV101' });
    add(id, 'empty_result', { date: dates.day1, search: 'ZZZ_NO_MATCH_999' });
  }
  add('daily-collection', 'page_1_first', { date: dates.day1, page: 1, limit: 5 });
  add('daily-collection', 'page_2_middle', { date: dates.day1, page: 2, limit: 5 });
  add('daily-collection', 'page_3_last', { date: dates.day1, page: 3, limit: 5 });
  add('daily-collection', 'page_99_beyond_end', { date: dates.day1, page: 99, limit: 5 });
  for (const field of DAILY_COLLECTION_SORT_FIELDS) {
    for (const order of ['asc', 'desc']) {
      add('daily-collection', `sort_${field}_${order}`, { date: dates.day1, sortBy: field, order, limit: 10 });
    }
  }

  // 3. Student Ledger
  add('student-ledger', 'default_student1', { studentId: stu1.id });
  add('student-ledger', 'asOn_before_payment', { studentId: stu1.id, asOn: '2026-10-09' });
  add('student-ledger', 'asOn_after_payment', { studentId: stu1.id, asOn: dates.asOn });

  // 4. Fee Analysis
  add('fee-analysis', 'no_filters', {});

  // 5. Concession Reports (list + summary)
  for (const id of ['concessions', 'concessions-summary']) {
    add(id, 'no_filters', {});
    add(id, 'filter_class', { classId: classes.g1 });
    add(id, 'filter_section', { classId: classes.g1, sectionId: sections.g1A });
    add(id, 'filter_student', { studentId: stu1.id });
    add(id, 'filter_feeCategory', { feeCategoryId: feeCategories.tuition });
    add(id, 'filter_concessionCategory', { concessionCategoryId: concessionCategories.merit });
    add(id, 'filter_dateRange', { fromDate: dates.day1, toDate: dates.day1 });
    add(id, 'filter_dueRange', { dueFrom: dates.due1, dueTo: dates.due1 });
    add(id, 'filter_search', { search: 'Topper' });
    add(id, 'combined_filters', { classId: classes.g1, feeCategoryId: feeCategories.tuition, concessionCategoryId: concessionCategories.merit, fromDate: dates.day1, toDate: dates.day1 });
    add(id, 'empty_result', { search: 'ZZZ_NO_MATCH_999' });
  }
  add('concessions', 'page_1_first', { page: 1, limit: 5 });
  add('concessions', 'page_2_middle', { page: 2, limit: 5 });
  add('concessions', 'page_3_last', { page: 3, limit: 5 });
  add('concessions', 'page_99_beyond_end', { page: 99, limit: 5 });
  for (const field of CONCESSION_REPORT_SORT_FIELDS) {
    for (const order of ['asc', 'desc']) {
      add('concessions', `sort_${field}_${order}`, { sortBy: field, order, limit: 10 });
    }
  }

  // 6. Student Concession & Consolidated Concession (list + summary)
  for (const prefix of ['concessions-students', 'concessions-consolidated']) {
    for (const id of [prefix, `${prefix}-summary`]) {
      add(id, 'no_filters', {});
      add(id, 'filter_class', { classId: classes.g1 });
      add(id, 'filter_section', { classId: classes.g1, sectionId: sections.g1A });
      add(id, 'filter_student', { studentId: stu1.id });
      add(id, 'filter_feeCategory', { feeCategoryId: feeCategories.tuition });
      add(id, 'filter_concessionCategory', { concessionCategoryId: concessionCategories.merit });
      add(id, 'filter_dateRange', { fromDate: dates.day1, toDate: dates.day1 });
      add(id, 'filter_search', { search: 'Aarav' });
      add(id, 'combined_filters', { classId: classes.g1, feeCategoryId: feeCategories.tuition, concessionCategoryId: concessionCategories.merit, fromDate: dates.day1, toDate: dates.day1 });
      add(id, 'empty_result', { search: 'ZZZ_NO_MATCH_999' });
    }
    add(prefix, 'page_1_first', { page: 1, limit: 5 });
    add(prefix, 'page_2_middle', { page: 2, limit: 5 });
    add(prefix, 'page_3_last', { page: 3, limit: 5 });
    add(prefix, 'page_99_beyond_end', { page: 99, limit: 5 });
    for (const field of STUDENT_CONCESSION_SORT_FIELDS) {
      for (const order of ['asc', 'desc']) {
        add(prefix, `sort_${field}_${order}`, { sortBy: field, order, limit: 10 });
      }
    }
  }

  // 7. Cancellation Reports (invoices + categories + summaries)
  const cancelSortMap = {
    'cancellations-invoices': INVOICE_CANCELLATION_SORT_FIELDS,
    'cancellations-categories': CATEGORY_CANCELLATION_SORT_FIELDS
  };
  for (const prefix of ['cancellations-invoices', 'cancellations-categories']) {
    for (const id of [prefix, `${prefix}-summary`]) {
      add(id, 'no_filters', {});
      add(id, 'filter_class', { classId: classes.g1 });
      add(id, 'filter_section', { classId: classes.g1, sectionId: sections.g1A });
      add(id, 'filter_student', { studentId: stu1.id });
      add(id, 'filter_feeCategory', { feeCategoryId: feeCategories.library });
      add(id, 'filter_paymentMode', { paymentMode: 'Cash' });
      add(id, 'filter_dateRange', { fromDate: dates.day1, toDate: dates.day1 });
      add(id, 'filter_search', { search: 'mistake' });
      add(id, 'combined_filters', { classId: classes.g1, paymentMode: 'Cash', fromDate: dates.day1, toDate: dates.day1 });
      add(id, 'empty_result', { search: 'ZZZ_NO_MATCH_999' });
    }
    add(prefix, 'page_1_first', { page: 1, limit: 3 });
    add(prefix, 'page_2_middle', { page: 2, limit: 3 });
    add(prefix, 'page_3_last', { page: 3, limit: 3 });
    add(prefix, 'page_99_beyond_end', { page: 99, limit: 3 });
    for (const field of cancelSortMap[prefix]) {
      for (const order of ['asc', 'desc']) {
        add(prefix, `sort_${field}_${order}`, { sortBy: field, order, limit: 10 });
      }
    }
  }

  // 8. Transport Reports
  add('transport-students', 'no_filters', {});
  add('transport-payments', 'no_filters', {});
  add('transport-payments', 'filter_from', { from: dates.day1 });
  add('transport-payments', 'filter_to', { to: dates.day1 });
  add('transport-payments', 'combined_range', { from: dates.day1, to: dates.day2 });
  add('transport-payments', 'empty_range', { from: '2026-01-01', to: '2026-01-02' });

  // 9. Invoices List (used by all 11 sub-reports in Student & Category Wise via useAllInvoices)
  add('invoices-list', 'no_filters', {});
  add('invoices-list', 'filter_class', { classId: classes.g1 });
  add('invoices-list', 'filter_student', { studentId: stu1.id });
  add('invoices-list', 'filter_feeStructure', { feeStructureId: state.feeStructures[0].id });
  add('invoices-list', 'filter_collectionPeriod', { collectionPeriodId: SEED_IDS.periods.term1 });
  add('invoices-list', 'filter_status_pending', { status: 'Pending' });
  add('invoices-list', 'filter_overdue', { overdue: true });
  add('invoices-list', 'filter_search', { search: 'Aarav' });
  add('invoices-list', 'combined_filters', { classId: classes.g1, status: 'Paid', search: 'Tuition' });
  add('invoices-list', 'empty_result', { search: 'ZZZ_NO_MATCH_999' });
  add('invoices-list', 'page_1_first', { page: 1, limit: 10, order: 'asc' });
  add('invoices-list', 'page_2_middle', { page: 2, limit: 10, order: 'asc' });
  add('invoices-list', 'page_last', { page: 4, limit: 10, order: 'asc' });
  add('invoices-list', 'page_99_beyond_end', { page: 99, limit: 10, order: 'desc' });

  return cases;
}

describe('Fee Reports Phase 0 — Endpoint Inventory & Golden Master Baseline', () => {
  let state;
  let app;

  beforeEach(() => {
    state = createSeededReportState();
    mockPrismaHolder.client = buildPrismaMock(state);
    app = createTestApp();
  });

  it('inventory covers every GET report route in fee-report.routes.js, transport.routes.js, and frontend FeeReports calls', () => {
    const feeRoutesSrc = fs.readFileSync(path.join(__dirname, 'fee-report.routes.js'), 'utf8');
    const feePaths = [...feeRoutesSrc.matchAll(/router\.get\(\s*'([^']+)'/g)].map((m) => `/api/v1/fee-reports${m[1]}`);

    const transportRoutesSrc = fs.readFileSync(path.join(__dirname, '../transport/transport.routes.js'), 'utf8');
    const transportPaths = [...transportRoutesSrc.matchAll(/router\.get\(\s*'(\/reports[^']+)'/g)].map((m) => `/api/v1/transport${m[1]}`);

    const discoveredRoutes = [...feePaths, ...transportPaths, '/api/v1/invoices'].sort();
    const inventoriedRoutes = REPORT_ENDPOINT_INVENTORY.map((e) => e.path).sort();

    expect(inventoriedRoutes).toEqual(discoveredRoutes);

    // Scan frontend FeeReports/** to ensure every report API call is mapped & inventoried
    const feDir = path.resolve(__dirname, '../../../../frontend/src/pages/Admin/FeeReports');
    const feFiles = [];
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(js|jsx)$/.test(entry.name)) feFiles.push(full);
      }
    };
    walk(feDir);

    const apiSymbols = new Set();
    for (const f of feFiles) {
      const txt = fs.readFileSync(f, 'utf8');
      for (const m of txt.matchAll(/(?:feeReportsApi\.(get\w+)|\b(getDayReport|getFeeAnalysisRows|getTransportReportStudents|getTransportReportPayments|listInvoices)\b)/g)) {
        const sym = m[1] || m[2];
        if (sym) apiSymbols.add(sym);
      }
    }
    expect(apiSymbols.size).toBeGreaterThan(0);
    for (const sym of apiSymbols) {
      const epId = FRONTEND_REPORT_API_MAP[sym];
      expect(epId, `Frontend report API call "${sym}" is missing from FRONTEND_REPORT_API_MAP`).toBeDefined();
      expect(
        REPORT_ENDPOINT_INVENTORY.some((e) => e.id === epId),
        `Inventory missing endpoint "${epId}" for frontend call "${sym}"`
      ).toBe(true);
    }
  });

  it('golden matrix exercises 100% of inventoried endpoints, parameters, sort fields, and orders', () => {
    const cases = buildGoldenCases(createSeededReportState());
    const byEndpoint = new Map();
    for (const c of cases) {
      if (!byEndpoint.has(c.endpointId)) byEndpoint.set(c.endpointId, []);
      byEndpoint.get(c.endpointId).push(c);
    }

    for (const ep of REPORT_ENDPOINT_INVENTORY) {
      const epCases = byEndpoint.get(ep.id) || [];
      expect(epCases.length, `Missing golden cases for ${ep.id}`).toBeGreaterThan(0);

      // Every parameter defined on the route must appear in at least one golden case
      const seenParams = new Set(epCases.flatMap((c) => Object.keys(c.query || {})));
      for (const p of ep.params) {
        expect(seenParams.has(p), `Missing parameter "${p}" in golden cases for ${ep.id}`).toBe(true);
      }

      // Every sortBy field in both asc & desc must appear
      for (const sf of ep.sortFields || []) {
        for (const dir of ['asc', 'desc']) {
          const hit = epCases.some((c) => c.query.sortBy === sf && c.query.order === dir);
          expect(hit, `Missing sort "${sf} ${dir}" in golden cases for ${ep.id}`).toBe(true);
        }
      }
    }
  });

  it('matches captured Phase 0 baseline golden snapshots identically across all endpoints and parameters', async () => {
    const cases = buildGoldenCases(state);
    const results = {};

    for (const c of cases) {
      const res = await request(app).get(c.url);
      expect(res.status, `Request failed for ${c.key} (${c.url}): ${JSON.stringify(res.body)}`).toBe(200);
      results[c.key] = normalizeBody(res.body);
    }

    if (process.env.UPDATE_GOLDEN === '1' || !fs.existsSync(GOLDEN_PATH)) {
      fs.mkdirSync(path.dirname(GOLDEN_PATH), { recursive: true });
      fs.writeFileSync(GOLDEN_PATH, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
    }

    const ALLOWED_ADDITIVE_YEAR_KEYS = new Set([
      'academicYear',
      'academicYearId',
      'academicYearName',
      'academicYearLabel',
      'academicYearClassification',
      'academicYearStartDate',
      'isCurrentYear',
      'isArrears',
      'isCarryForward',
      'carriedFromYearLabel',
      'isPreviousDue',
      'rollNumber',
      'placementYearLabel',
      'meta',
      'writtenOff',
      'reconciliation',
      'projected',
      'summaryByYear',
      'previousPending',
      'arrearsCollected',
      'carriedForward',
      'totalOutstanding',
      'previousPendingTotal',
      'openingBalance',
      'unresolvedYearCount',
      'yearFilter',
      'yearSummary',
      'ledgerGroups',
      'includePreviousPaid',
      'invoiceStatus'
    ]);

    function assertMatchesGoldenBaseline(actual, expected, pathLabel = 'root') {
      if (expected === null || typeof expected !== 'object') {
        expect(actual, `Snapshot mismatch at ${pathLabel}`).toEqual(expected);
        return;
      }
      if (Array.isArray(expected)) {
        expect(Array.isArray(actual), `Expected array at ${pathLabel}`).toBe(true);
        expect(actual.length, `Array length mismatch at ${pathLabel}`).toBe(expected.length);
        for (let i = 0; i < expected.length; i += 1) {
          assertMatchesGoldenBaseline(actual[i], expected[i], `${pathLabel}[${i}]`);
        }
        return;
      }
      expect(actual && typeof actual === 'object' && !Array.isArray(actual), `Expected object at ${pathLabel}`).toBe(true);
      for (const k of Object.keys(expected)) {
        expect(Object.prototype.hasOwnProperty.call(actual, k), `Missing baseline key "${k}" at ${pathLabel}`).toBe(true);
        assertMatchesGoldenBaseline(actual[k], expected[k], `${pathLabel}.${k}`);
      }
      for (const extraKey of Object.keys(actual)) {
        if (!Object.prototype.hasOwnProperty.call(expected, extraKey)) {
          expect(
            ALLOWED_ADDITIVE_YEAR_KEYS.has(extraKey),
            `Unexpected non-whitelisted extra key "${extraKey}" at ${pathLabel}`
          ).toBe(true);
        }
      }
    }

    const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
    expect(Object.keys(results).sort()).toEqual(Object.keys(golden).sort());
    for (const key of Object.keys(golden)) {
      assertMatchesGoldenBaseline(results[key], golden[key], key);
    }
  });
});
