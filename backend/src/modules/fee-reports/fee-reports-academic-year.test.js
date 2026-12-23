import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createSeededReportState, buildPrismaMock, SEED_IDS } from './golden/disposable-school-seed.js';

const { mockPrismaHolder, authActorHolder } = vi.hoisted(() => ({
  mockPrismaHolder: { client: null },
  authActorHolder: {
    user: null
  }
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
  authenticate: (req, res, next) => {
    if (!authActorHolder.user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    req.user = authActorHolder.user;
    req.auth = authActorHolder.user;
    next();
  }
}));

vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    const actor = authActorHolder.user || {};
    req.tenant = { schoolId: actor.schoolId || SEED_IDS.schoolId };
    next();
  }
}));

vi.mock('../../middleware/rbac.middleware.js', () => ({
  requirePermission: (resource, action) => (req, res, next) => {
    const role = String(req.user?.systemRole || req.user?.role || '').toUpperCase();
    if (role === 'PARENT' || role === 'STUDENT') {
      return res.status(403).json({ success: false, message: `Forbidden: ${resource}:${action}` });
    }
    return next();
  }
}));

import feeReportRoutes from './fee-report.routes.js';
import transportRoutes from '../transport/transport.routes.js';
import { getYearReconciliation } from '../fee-year-carry-forward/fee-year-carry-forward.service.js';
import { errorMiddleware } from '../../middleware/error.middleware.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/fee-reports', feeReportRoutes);
  app.use('/api/v1/transport', transportRoutes);
  app.use(errorMiddleware);
  return app;
}

function buildMultiYearState() {
  const base = createSeededReportState();
  const schoolId = SEED_IDS.schoolId;

  const y2526 = '00000000-0000-4000-8000-000000002526';
  const y2627 = SEED_IDS.year2627Id;
  const y2728 = '00000000-0000-4000-8000-000000002728';

  base.academicYears = [
    {
      id: y2526,
      schoolId,
      label: '2025-2026',
      status: 'CLOSED',
      isCurrent: false,
      startDate: '2025-06-01',
      endDate: '2026-04-30'
    },
    {
      id: y2627,
      schoolId,
      label: '2026-2027',
      status: 'ACTIVE',
      isCurrent: true,
      startDate: '2026-06-01',
      endDate: '2027-04-30'
    },
    {
      id: y2728,
      schoolId,
      label: '2027-2028',
      status: 'DRAFT',
      isCurrent: false,
      startDate: '2027-06-01',
      endDate: '2028-04-30'
    },
    {
      id: '00000000-0000-4000-8000-999999992627',
      schoolId: '00000000-0000-4000-8000-999999999999',
      label: '2026-2027',
      status: 'ACTIVE',
      isCurrent: true,
      startDate: '2026-06-01',
      endDate: '2027-04-30'
    }
  ];

  // Promoted student: s1 was in g5 (Class V) in 2025-2026, now in g2 (Class II) / g1 (Class I) per test
  // Let's keep s1 = base.students[0] (live class = g1), set 2025-2026 enrollment = g5 (Class V)
  const sPromoted = base.students[0];
  const sLeft = base.students[13]; // s14 Transferred / left student
  sLeft.status = 'Transferred';

  base.enrollments = base.enrollments.filter((e) => e.studentId !== sLeft.id);
  base.enrollments.push(
    {
      id: 'e-prom-2526',
      schoolId,
      academicYearId: y2526,
      studentId: sPromoted.id,
      classId: SEED_IDS.classes.g5,
      sectionId: SEED_IDS.sections.g5A,
      rollNumber: 'OLD-101',
      status: 'PROMOTED',
      isDraft: false,
      createdAt: new Date('2025-06-01T00:00:00Z')
    },
    {
      id: 'e-left-2526',
      schoolId,
      academicYearId: y2526,
      studentId: sLeft.id,
      classId: SEED_IDS.classes.g5,
      sectionId: SEED_IDS.sections.g5A,
      rollNumber: 'LEFT-14',
      status: 'TRANSFERRED',
      isDraft: false,
      createdAt: new Date('2025-06-01T00:00:00Z')
    },
    {
      id: 'e-prom-2728',
      schoolId,
      academicYearId: y2728,
      studentId: sPromoted.id,
      classId: SEED_IDS.classes.g2,
      sectionId: SEED_IDS.sections.g2A,
      rollNumber: 'NEW-201',
      status: 'ACTIVE',
      isDraft: false,
      createdAt: new Date('2027-05-01T00:00:00Z')
    }
  );

  // Fee structures in 2025-2026 and upcoming 2027-2028
  const fs2526Tuition = '00000000-0000-4000-8000-252600000001';
  const fs2526Transport = '00000000-0000-4000-8000-252600000002';
  const fs2728Upcoming = '00000000-0000-4000-8000-272800000001';
  base.feeStructures.push(
    {
      id: fs2526Tuition,
      schoolId,
      academicYearId: y2526,
      feeCategoryId: SEED_IDS.feeCategories.tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      classId: SEED_IDS.classes.g5,
      name: '2025 Tuition',
      amount: 4000,
      dueDate: '2025-09-15',
      targetType: 'CLASS',
      targetIds: [SEED_IDS.classes.g5],
      gender: null
    },
    {
      id: fs2526Transport,
      schoolId,
      academicYearId: y2526,
      feeCategoryId: SEED_IDS.feeCategories.transport,
      collectionPeriodId: SEED_IDS.periods.term1,
      classId: null,
      name: 'Transport Route Fee',
      amount: 2000,
      dueDate: '2025-10-15',
      targetType: 'ALL_STUDENT',
      targetIds: [],
      gender: null
    },
    {
      id: fs2728Upcoming,
      schoolId,
      academicYearId: y2728,
      feeCategoryId: SEED_IDS.feeCategories.tuition,
      collectionPeriodId: null,
      classId: null,
      name: '2027 Upcoming Tuition',
      amount: 7500,
      dueDate: '2027-08-15',
      targetType: 'ALL_STUDENT',
      targetIds: [],
      gender: null
    }
  );

  // Invoices in 2025-2026 for sPromoted (s1):
  // 1) Paid BEFORE 2026-2027 started (test 3c: excluded by default unless includePreviousPaid=true)
  // 2) Paid DURING 2026-2027 on goldenDay1 (test 3 & 3b: cash-book arrears + ledger Arrears Collected)
  // 3) Pending from 2025-2026 (test 3a: ledger Previous Year Pending & Analysis previousYearDues)
  // 4) CarriedForward from 2025-2026 -> Carried invoice in 2026-2027
  // 5) WrittenOff in 2025-2026 (separate FeeWriteOff row)
  const inv25PaidBefore = '00000000-0000-4000-8000-252611110001';
  const inv25ArrearsPaidToday = '00000000-0000-4000-8000-252611110002';
  const inv25Pending = '00000000-0000-4000-8000-252611110003';
  const inv25CarriedSrc = '00000000-0000-4000-8000-252611110004';
  const inv26Opening = '00000000-0000-4000-8000-262711110005';
  const inv25WrittenOff = '00000000-0000-4000-8000-252611110006';
  const inv25LeftTransportPending = '00000000-0000-4000-8000-252611110007';
  const inv25Cancel = '00000000-0000-4000-8000-252611110008';

  base.invoices.push(
    {
      id: inv25PaidBefore,
      schoolId,
      studentId: sPromoted.id,
      feeStructureId: fs2526Tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2526,
      carriedFromInvoiceId: null,
      carryForwardBatchId: null,
      feeName: 'Prior Year Paid Tuition',
      amount: 3000,
      dueDate: '2025-07-15',
      status: 'Paid',
      paidAt: new Date('2025-08-10T06:00:00Z'),
      paymentMode: 'Cash',
      transactionReference: null,
      receiptNumber: 'REC-25-001',
      customData: null,
      createdAt: new Date('2025-06-15T00:00:00Z'),
      updatedAt: new Date('2025-08-10T06:00:00Z')
    },
    {
      id: inv25ArrearsPaidToday,
      schoolId,
      studentId: sPromoted.id,
      feeStructureId: fs2526Tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2526,
      carriedFromInvoiceId: null,
      carryForwardBatchId: null,
      feeName: 'Prior Year Arrears Settled Today',
      amount: 1500,
      dueDate: '2025-11-15',
      status: 'Paid',
      paidAt: new Date(`${SEED_IDS.dates.day1}T08:00:00Z`),
      paymentMode: 'UPI',
      transactionReference: 'ARR-UPI-1',
      receiptNumber: 'REC-ARR-001',
      customData: null,
      createdAt: new Date('2025-06-15T00:00:00Z'),
      updatedAt: new Date(`${SEED_IDS.dates.day1}T08:00:00Z`)
    },
    {
      id: inv25Pending,
      schoolId,
      studentId: sPromoted.id,
      feeStructureId: fs2526Tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2526,
      carriedFromInvoiceId: null,
      carryForwardBatchId: null,
      feeName: 'Prior Year Unpaid Tuition',
      amount: 1200,
      dueDate: '2025-12-15',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-06-15T00:00:00Z'),
      updatedAt: new Date('2025-06-15T00:00:00Z')
    },
    {
      id: inv25CarriedSrc,
      schoolId,
      studentId: sPromoted.id,
      feeStructureId: fs2526Tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2526,
      carriedFromInvoiceId: null,
      carryForwardBatchId: 'batch-1',
      feeName: '2025 Carried Src',
      amount: 800,
      dueDate: '2025-10-10',
      status: 'CarriedForward',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-06-15T00:00:00Z'),
      updatedAt: new Date('2026-06-01T00:00:00Z')
    },
    {
      id: inv26Opening,
      schoolId,
      studentId: sPromoted.id,
      feeStructureId: fs2526Tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2627,
      carriedFromInvoiceId: inv25CarriedSrc,
      carryForwardBatchId: 'batch-1',
      feeName: 'Opening balance - Tuition',
      amount: 800,
      dueDate: '2025-10-10',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: { source: 'CARRY_FORWARD', carriedFromYearLabel: '2025-2026', carriedFromYearId: y2526 },
      createdAt: new Date('2026-06-01T00:00:00Z'),
      updatedAt: new Date('2026-06-01T00:00:00Z')
    },
    {
      id: inv25WrittenOff,
      schoolId,
      studentId: sPromoted.id,
      feeStructureId: fs2526Tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2526,
      carriedFromInvoiceId: null,
      carryForwardBatchId: 'batch-1',
      feeName: 'Written Off Fee',
      amount: 600,
      dueDate: '2025-11-20',
      status: 'WrittenOff',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-06-15T00:00:00Z'),
      updatedAt: new Date('2026-06-01T00:00:00Z')
    },
    {
      id: inv25LeftTransportPending,
      schoolId,
      studentId: sLeft.id,
      feeStructureId: fs2526Transport,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2526,
      carriedFromInvoiceId: null,
      carryForwardBatchId: null,
      feeName: 'Transport Route Fee',
      amount: 2000,
      dueDate: '2025-10-15',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2025-06-15T00:00:00Z'),
      updatedAt: new Date('2025-06-15T00:00:00Z')
    },
    {
      id: inv25Cancel,
      schoolId,
      studentId: sPromoted.id,
      feeStructureId: fs2526Tuition,
      collectionPeriodId: SEED_IDS.periods.term1,
      academicYearId: y2526,
      carriedFromInvoiceId: null,
      carryForwardBatchId: null,
      feeName: 'Cancelled 2025 Fee',
      amount: 900,
      dueDate: '2025-09-01',
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: 'REC-C25-1',
      customData: null,
      createdAt: new Date('2025-06-15T00:00:00Z'),
      updatedAt: new Date('2025-09-02T00:00:00Z')
    }
  );

  base.feeConcessions.push({
    id: 'conc-2526-1',
    schoolId,
    invoiceId: inv25Pending,
    studentId: sPromoted.id,
    concessionCategoryId: SEED_IDS.concessionCategories.sibling,
    amount: 200,
    valueType: 'FIXED',
    value: 200,
    status: 'Active',
    description: 'Past year concession',
    createdAt: new Date('2025-07-01T00:00:00Z')
  });

  base.feeCancellations.push({
    id: 'can-2526-1',
    schoolId,
    invoiceId: inv25Cancel,
    studentId: sPromoted.id,
    feeName: 'Cancelled 2025 Fee',
    amount: 900,
    receiptNumber: 'REC-C25-1',
    paymentMode: 'Cash',
    paidAt: new Date('2025-08-20T00:00:00Z'),
    description: 'Duplicate entry 2025',
    cancelledByName: 'Admin',
    createdAt: new Date('2025-09-02T00:00:00Z')
  });

  base.feeWriteOffs.push({
    id: 'wo-2526-1',
    schoolId,
    invoiceId: inv25WrittenOff,
    studentId: sPromoted.id,
    academicYearId: y2526,
    batchId: 'batch-1',
    amount: 600,
    reason: 'Waived at year end',
    writtenOffByName: 'Principal',
    status: 'ACTIVE',
    createdAt: new Date('2026-06-01T00:00:00Z')
  });

  return {
    state: base,
    ids: {
      y2526,
      y2627,
      y2728,
      sPromoted,
      sLeft,
      inv25PaidBefore,
      inv25ArrearsPaidToday,
      inv25Pending,
      inv25WrittenOff
    }
  };
}

describe('Fee Reports Academic-Year-Wise End-to-End Verification (Phases 1-9)', () => {
  let app;
  let state;
  let ids;

  beforeEach(() => {
    const built = buildMultiYearState();
    state = built.state;
    ids = built.ids;
    mockPrismaHolder.client = buildPrismaMock(state);
    authActorHolder.user = {
      id: 'admin-1',
      userId: 'admin-1',
      schoolId: SEED_IDS.schoolId,
      systemRole: 'SUPER_ADMIN',
      role: 'SUPER_ADMIN',
      email: 'admin@test.local'
    };
    app = createApp();
  });

  it('Test 3 (Cash-book rule): Current year Daily Collection includes arrears settled today with Arrears marker, while Past year filters strictly to own year', async () => {
    const resCurr = await request(app)
      .get('/api/v1/fee-reports/daily-collection')
      .query({ date: SEED_IDS.dates.day1, academicYearId: ids.y2627 });
    expect(resCurr.status).toBe(200);
    const arrearsRow = resCurr.body.data.find((r) => r.id === ids.inv25ArrearsPaidToday);
    expect(arrearsRow).toBeDefined();
    expect(arrearsRow.academicYearName).toBe('2025-2026');
    expect(arrearsRow.isArrears).toBe(true);
    // Earlier-year payment paid during 2025-2026 is NOT in current year's day cashbook when date=2025-08-10 vs Past year
    const summaryCurr = await request(app)
      .get('/api/v1/fee-reports/daily-collection/summary')
      .query({ date: SEED_IDS.dates.day1, academicYearId: ids.y2627 });
    expect(summaryCurr.status).toBe(200);
    expect(summaryCurr.body.data.arrearsCollected.count).toBe(1);
    expect(summaryCurr.body.data.arrearsCollected.amount).toBe(1500);

    // Filter Daily Collection by PREVIOUS_YEARS only
    const resPrevOnly = await request(app)
      .get('/api/v1/fee-reports/daily-collection')
      .query({ date: SEED_IDS.dates.day1, academicYearId: ids.y2627, feeYearFilter: 'PREVIOUS_YEARS' });
    expect(resPrevOnly.status).toBe(200);
    expect(resPrevOnly.body.data).toHaveLength(1);
    expect(resPrevOnly.body.data[0].id).toBe(ids.inv25ArrearsPaidToday);

    // Past year 2025-2026 on 2025-08-10 includes 2025-2026 payment; omits 2026-2027 payments
    const resPast = await request(app)
      .get('/api/v1/fee-reports/daily-collection')
      .query({ date: '2025-08-10', academicYearId: ids.y2526 });
    expect(resPast.status).toBe(200);
    expect(resPast.body.data).toHaveLength(1);
    expect(resPast.body.data[0].id).toBe(ids.inv25PaidBefore);
    // Promoted student in 2025-2026 shows historical Grade 5 (g5), not live Grade 1
    expect(resPast.body.data[0].className).toBe('Grade 5');
  });

  it('Tests 3a, 3b, 3c (Ledger Section 5 rules): previous pending shown, arrears paid during Y shown, prior paid excluded by default & shown when toggled, CarriedForward/WrittenOff non-double-counted', async () => {
    const resDefault = await request(app)
      .get(`/api/v1/fee-reports/ledger/${ids.sPromoted.id}`)
      .query({ asOn: SEED_IDS.dates.day1, academicYearId: ids.y2627 });
    expect(resDefault.status).toBe(200);
    const d = resDefault.body.data;

    // 3a: Earlier-year Pending appears with isPreviousDue=true
    const prevPendRow = d.dues.find((x) => x.particulars.includes('Tuition') && x.isPreviousDue && !x.isArrears && x.invoiceStatus === 'Pending');
    expect(prevPendRow).toBeDefined();
    expect(d.totals.previousPending).toBe(1900); // (1200 - 200) inv25Pending + 900 inv25Cancel (restored to Pending)

    // 3b: Earlier-year paid DURING 2026-2027 appears under dues & received with isArrears=true
    const arrearsDue = d.dues.find((x) => x.isArrears === true);
    const arrearsRec = d.received.find((x) => x.isArrears === true);
    expect(arrearsDue).toBeDefined();
    expect(arrearsRec).toBeDefined();
    expect(d.totals.arrearsCollected).toBe(1500);

    // 3c: Earlier-year paid BEFORE 2026-2027 (REC-25-001 on 2025-08-10) is EXCLUDED by default
    expect(d.received.some((r) => r.receiptNumber === 'REC-25-001')).toBe(false);

    // Toggle includePreviousPaid=true -> 2025-2026 pre-year paid history appears
    const resWithHistory = await request(app)
      .get(`/api/v1/fee-reports/ledger/${ids.sPromoted.id}`)
      .query({ asOn: SEED_IDS.dates.day1, academicYearId: ids.y2627, includePreviousPaid: 'true' });
    expect(resWithHistory.status).toBe(200);
    expect(resWithHistory.body.data.received.some((r) => r.receiptNumber === 'REC-25-001')).toBe(true);

    // Past year 2025-2026 ledger shows CarriedForward and WrittenOff rows visibly, without counting them as collectible balance
    const resPastLedger = await request(app)
      .get(`/api/v1/fee-reports/ledger/${ids.sPromoted.id}`)
      .query({ asOn: '2026-04-30', academicYearId: ids.y2526 });
    expect(resPastLedger.status).toBe(200);
    expect(resPastLedger.body.data.student.className).toBe('Grade 5');
    expect(resPastLedger.body.data.dues.some((r) => r.invoiceStatus === 'CarriedForward')).toBe(true);
    expect(resPastLedger.body.data.dues.some((r) => r.invoiceStatus === 'WrittenOff')).toBe(true);
  });

  it('Concessions & Cancellations scope by effective year and keep FeeWriteOff strictly separate', async () => {
    const resConc25 = await request(app)
      .get('/api/v1/fee-reports/concessions')
      .query({ academicYearId: ids.y2526 });
    expect(resConc25.status).toBe(200);
    expect(resConc25.body.data).toHaveLength(1);
    expect(resConc25.body.data[0].academicYearName).toBe('2025-2026');
    expect(resConc25.body.data[0].className).toBe('Grade 5');

    const resCanSummary25 = await request(app)
      .get('/api/v1/fee-reports/cancellations/categories/summary')
      .query({ academicYearId: ids.y2526 });
    expect(resCanSummary25.status).toBe(200);
    // Cancellation totals stay 1 cancellation (₹900); WriteOff is NEVER mixed into cancellation count/amount
    expect(resCanSummary25.body.data.count).toBe(1);
    expect(resCanSummary25.body.data.amount).toBe(900);
    expect(resCanSummary25.body.data.writtenOff.count).toBe(1);
    expect(resCanSummary25.body.data.writtenOff.amount).toBe(600);
    expect(resCanSummary25.body.data.writtenOff.rows[0].classSection).toBe('Grade 5 - A');
  });

  it('Transport reports filter by effective invoice year and resolve year enrolment class (including left student in 2025-2026)', async () => {
    const resTrans25 = await request(app)
      .get('/api/v1/transport/reports/students')
      .query({ academicYearId: ids.y2526 });
    expect(resTrans25.status).toBe(200);
    expect(resTrans25.body.data).toHaveLength(1);
    expect(resTrans25.body.data[0].id).toBe(ids.sLeft.id);
    expect(resTrans25.body.data[0].className).toBe('Grade 5');
    expect(resTrans25.body.data[0].due).toBe(2000);
  });

  it('Fee Analysis computes own-year reconciliation equal to Collection reconciliation (down to 1 paise) + Upcoming Projected card', async () => {
    const [analysis25, collectionRecon25] = await Promise.all([
      request(app).get('/api/v1/fee-reports/analysis').query({ academicYearId: ids.y2526 }),
      getYearReconciliation(SEED_IDS.schoolId, ids.y2526, authActorHolder.user, mockPrismaHolder.client)
    ]);
    expect(analysis25.status).toBe(200);
    const repRecon = analysis25.body.reconciliation;
    expect(repRecon.balanced).toBe(true);
    expect(repRecon.expected).toBe(collectionRecon25.expected);
    expect(repRecon.collected).toBe(collectionRecon25.collected);
    expect(repRecon.carriedForward).toBe(collectionRecon25.carriedForward);
    expect(repRecon.pending).toBe(collectionRecon25.pending);
    expect(repRecon.writtenOff).toBe(collectionRecon25.writtenOff);
    expect(repRecon.difference).toBe(0);

    // Current year summaryByYear tracks Previous year dues + Opening balance + Overdue split
    const analysis26 = await request(app)
      .get('/api/v1/fee-reports/analysis')
      .query({ academicYearId: ids.y2627 });
    expect(analysis26.status).toBe(200);
    expect(analysis26.body.summaryByYear.previousYearDues.pendingAmount).toBe(3900); // 1900 (s1) + 2000 (sLeft transport)
    expect(analysis26.body.summaryByYear.openingBalance.pending).toBe(800);
    expect(analysis26.body.reconciliation.expected).toBe(
      (await getYearReconciliation(SEED_IDS.schoolId, ids.y2627, authActorHolder.user, mockPrismaHolder.client)).expected
    );

    // Upcoming year 2027-2028 shows Projected (not yet invoiced) from Structure-based helper and zero invoices
    const analysis27 = await request(app)
      .get('/api/v1/fee-reports/analysis')
      .query({ academicYearId: ids.y2728 });
    expect(analysis27.status).toBe(200);
    expect(analysis27.body.data).toHaveLength(0);
    expect(analysis27.body.projected?.isProjected).toBe(true);
    expect(analysis27.body.projected?.confirmedEnrollmentCount).toBe(1);
    expect(analysis27.body.projected?.projectedAmount).toBe(7500);
  });

  it('Legacy fallback works cleanly when yearScopingEnabled = false and enforces multi-tenant isolation & RBAC', async () => {
    state.schoolSettings[0].data.yearScopingEnabled = false;
    const resUnscoped = await request(app).get('/api/v1/fee-reports/concessions');
    expect(resUnscoped.status).toBe(200);
    // Both 2026-2027 and 2025-2026 active concessions included when scoping is disabled
    expect(resUnscoped.body.data.length).toBeGreaterThan(12);

    // Cross-tenant isolation: another school cannot read seeded data
    authActorHolder.user = {
      id: 'other-admin',
      schoolId: '00000000-0000-4000-8000-999999999999',
      systemRole: 'SUPER_ADMIN',
      role: 'SUPER_ADMIN'
    };
    const crossTenantRes = await request(app).get('/api/v1/fee-reports/analysis');
    expect(crossTenantRes.status).toBe(200);
    expect(crossTenantRes.body.data).toHaveLength(0);

    // RBAC: Parent cannot access admin fee reports
    authActorHolder.user = {
      id: 'parent-1',
      schoolId: SEED_IDS.schoolId,
      systemRole: 'PARENT',
      role: 'PARENT'
    };
    const parentRes = await request(app).get('/api/v1/fee-reports/analysis');
    expect(parentRes.status).toBe(403);
    const parentTrans = await request(app).get('/api/v1/transport/reports/students');
    expect(parentTrans.status).toBe(403);
  });
});
