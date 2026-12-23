import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REAL_DB_ENABLED = process.env.REAL_DB_TEST === '1';

function assertDisposableDb() {
  const url = process.env.DATABASE_URL || '';
  if (!url) throw new Error('DATABASE_URL required when REAL_DB_TEST=1');
  const lower = url.toLowerCase();
  if (
    lower.includes('rlwy') ||
    lower.includes('railway') ||
    lower.includes('amazonaws') ||
    lower.includes('supabase') ||
    lower.includes('neon') ||
    !lower.includes('127.0.0.1:55432') ||
    !lower.includes('disposable')
  ) {
    throw new Error(`Unsafe DATABASE_URL rejected: ${url}`);
  }
}

vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    const raw = req.headers['x-test-actor'];
    const actor = raw ? JSON.parse(raw) : null;
    req.auth = actor;
    req.user = actor;
    next();
  }
}));

const describeReal = REAL_DB_ENABLED ? describe : describe.skip;

describeReal('Substitution Academic-Year Scoping Integration Suite (Real Postgres)', () => {
  let app;
  let basePrisma;

  const schoolId = 'cccc3333-3333-4333-8333-000000000001';
  const school2Id = 'cccc3333-3333-4333-8333-000000000002';

  const yearPastId = 'cccc3333-3333-4333-8333-000000000101';
  const yearCurrId = 'cccc3333-3333-4333-8333-000000000102';
  const yearNextId = 'cccc3333-3333-4333-8333-000000000103';

  const s2YearCurrId = 'cccc3333-3333-4333-8333-000000000201';
  const s2YearNextId = 'cccc3333-3333-4333-8333-000000000202';

  const adminUserId = 'cccc3333-3333-4333-8333-000000000010';
  const t1UserId = 'cccc3333-3333-4333-8333-000000000011';
  const t2UserId = 'cccc3333-3333-4333-8333-000000000012';
  const s2AdminUserId = 'cccc3333-3333-4333-8333-000000000013';
  const s2T1UserId = 'cccc3333-3333-4333-8333-000000000014';

  const t1ProfId = 'cccc3333-3333-4333-8333-000000000021';
  const t2ProfId = 'cccc3333-3333-4333-8333-000000000022';
  const s2T1ProfId = 'cccc3333-3333-4333-8333-000000000023';

  const class6Id = 'cccc3333-3333-4333-8333-000000000031';
  const sec6AId = 'cccc3333-3333-4333-8333-000000000041';
  const subSciId = 'cccc3333-3333-4333-8333-000000000051';
  const periodCurrId = 'cccc3333-3333-4333-8333-000000000061';
  const leaveCurrId = 'cccc3333-3333-4333-8333-000000000071';
  const subAssignPubId = 'cccc3333-3333-4333-8333-000000000081';

  const s2ClassId = 'cccc3333-3333-4333-8333-000000000032';
  const s2SubId = 'cccc3333-3333-4333-8333-000000000052';
  const s2LeaveCrossId = 'cccc3333-3333-4333-8333-000000000072';

  let adminActor;
  let s2AdminActor;

  beforeAll(async () => {
    assertDisposableDb();
    const prismaMod = await import('../../database/prisma.client.js');
    basePrisma = prismaMod.basePrisma;
    const { errorMiddleware } = await import('../../middleware/error.middleware.js');
    const substitutionRoutes = (await import('./substitution.routes.js')).default;

    app = express();
    app.use(express.json());
    app.use('/api/v1/substitution', substitutionRoutes);
    app.use(errorMiddleware);

    await basePrisma.school.deleteMany({ where: { id: { in: [schoolId, school2Id] } } });

    await basePrisma.school.createMany({
      data: [
        { id: schoolId, name: 'Sub Year Scope School 1', code: 'SUBYR1', timezone: 'Asia/Kolkata' },
        { id: school2Id, name: 'Sub Year Scope School 2', code: 'SUBYR2', timezone: 'Asia/Kolkata' }
      ]
    });

    await basePrisma.user.createMany({
      data: [
        { id: adminUserId, schoolId, email: 'admin@subyr1.test', passwordHash: 'x', systemRole: 'SCHOOL_ADMIN' },
        { id: t1UserId, schoolId, email: 'ken@subyr1.test', passwordHash: 'x', systemRole: 'TENANT_USER' },
        { id: t2UserId, schoolId, email: 'arun@subyr1.test', passwordHash: 'x', systemRole: 'TENANT_USER' },
        { id: s2AdminUserId, schoolId: school2Id, email: 'admin@subyr2.test', passwordHash: 'x', systemRole: 'SCHOOL_ADMIN' },
        { id: s2T1UserId, schoolId: school2Id, email: 't1@subyr2.test', passwordHash: 'x', systemRole: 'TENANT_USER' }
      ]
    });

    adminActor = { id: adminUserId, userId: adminUserId, schoolId, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', permissions: ['timetables:*'] };
    s2AdminActor = { id: s2AdminUserId, userId: s2AdminUserId, schoolId: school2Id, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', permissions: ['timetables:*'] };

    // School 1: Past 2025-2026 (CLOSED), Current 2026-2027 (ACTIVE), Upcoming 2027-2028 (UPCOMING, no data)
    await basePrisma.academicYear.createMany({
      data: [
        { id: yearPastId, schoolId, label: '2025-2026', startDate: '2025-06-01', endDate: '2026-04-30', status: 'CLOSED', isCurrent: false },
        { id: yearCurrId, schoolId, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', status: 'ACTIVE', isCurrent: true },
        { id: yearNextId, schoolId, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-04-30', status: 'UPCOMING', isCurrent: false },
        // School 2: 2026-2027 ends 2027-04-30, 2027-2028 starts 2027-05-01 so leave 2026-11-03..2027-05-04 crosses year boundary!
        { id: s2YearCurrId, schoolId: school2Id, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', status: 'ACTIVE', isCurrent: true },
        { id: s2YearNextId, schoolId: school2Id, label: '2027-2028', startDate: '2027-05-01', endDate: '2028-03-31', status: 'UPCOMING', isCurrent: false }
      ]
    });

    await basePrisma.class.createMany({
      data: [
        { id: class6Id, schoolId, name: 'VI', gradeLevel: 6 },
        { id: s2ClassId, schoolId: school2Id, name: 'VII', gradeLevel: 7 }
      ]
    });
    await basePrisma.section.create({ data: { id: sec6AId, schoolId, classId: class6Id, name: 'A' } });
    await basePrisma.subject.createMany({
      data: [
        { id: subSciId, schoolId, name: 'Science', code: 'SCI' },
        { id: s2SubId, schoolId: school2Id, name: 'English', code: 'ENG' }
      ]
    });

    await basePrisma.staffProfile.createMany({
      data: [
        { id: t1ProfId, schoolId, userId: t1UserId, employeeId: 'ST-1', name: 'ken', staffType: 'teaching' },
        { id: t2ProfId, schoolId, userId: t2UserId, employeeId: 'ST-2', name: 'Arun kumar', staffType: 'teaching' },
        { id: s2T1ProfId, schoolId: school2Id, userId: s2T1UserId, employeeId: 'S2-1', name: 'CrossYear Teacher', staffType: 'teaching' }
      ]
    });

    await basePrisma.timetableYearSetup.createMany({
      data: [
        { schoolId, academicYearId: yearCurrId, status: 'PUBLISHED', publishedAt: new Date() },
        { schoolId: school2Id, academicYearId: s2YearCurrId, status: 'PUBLISHED', publishedAt: new Date() },
        { schoolId: school2Id, academicYearId: s2YearNextId, status: 'PUBLISHED', publishedAt: new Date() }
      ]
    });

    await basePrisma.timetablePeriod.create({
      data: {
        id: periodCurrId,
        schoolId,
        academicYearId: yearCurrId,
        classId: class6Id,
        sectionId: sec6AId,
        subjectId: subSciId,
        teacherId: t1ProfId,
        dayOfWeek: 2, // Tuesday 2026-12-22
        periodNumber: 1,
        startTime: '09:00',
        endTime: '09:45'
      }
    });

    await basePrisma.leaveApplication.createMany({
      data: [
        {
          id: leaveCurrId,
          schoolId,
          applicantId: t1ProfId,
          leaveType: 'Casual',
          startDate: '2026-12-22',
          endDate: '2026-12-22',
          reason: 'Medical',
          status: 'Approved'
        },
        {
          id: s2LeaveCrossId,
          schoolId: school2Id,
          applicantId: s2T1ProfId,
          leaveType: 'Extended Leave',
          startDate: '2026-11-03',
          endDate: '2027-05-04',
          reason: 'Sabbatical',
          status: 'Approved'
        }
      ]
    });

    await basePrisma.substitutionAssignment.create({
      data: {
        id: subAssignPubId,
        schoolId,
        leaveApplicationId: leaveCurrId,
        timetablePeriodId: periodCurrId,
        date: '2026-12-22',
        absentTeacherId: t1ProfId,
        substituteTeacherId: t2ProfId,
        classId: class6Id,
        sectionId: sec6AId,
        subjectId: subSciId,
        periodNumber: 1,
        startTime: '09:00',
        endTime: '09:45',
        status: 'PUBLISHED',
        assignmentType: 'MANUAL'
      }
    });
  });

  afterAll(async () => {
    if (basePrisma) {
      await basePrisma.school.deleteMany({ where: { id: { in: [schoolId, school2Id] } } });
      await basePrisma.$disconnect();
    }
  });

  function call(actor, method, url, yearHeader = null, body = null) {
    const req = request(app)[method](url).set('x-test-actor', JSON.stringify(actor));
    if (yearHeader) req.set('x-academic-year', yearHeader);
    if (body) req.send(body);
    return req;
  }

  it('blocks all current-year data when UPCOMING year (2027-2028) is selected across daily, history, summary, absences, detail, available-teachers, suggest', async () => {
    // 1. Daily with date=2026-12-22 (outside 2027-2028 window) -> 200 empty + DATE_OUTSIDE_SELECTED_YEAR + window
    const dailyUpcoming = await call(adminActor, 'get', '/api/v1/substitution/daily?date=2026-12-22', yearNextId);
    expect(dailyUpcoming.status).toBe(200);
    expect(dailyUpcoming.body.data.items).toEqual([]);
    expect(dailyUpcoming.body.data.counts).toEqual({ total: 0, pending: 0, assigned: 0, published: 0, cancelled: 0 });
    expect(dailyUpcoming.body.data.reason).toBe('DATE_OUTSIDE_SELECTED_YEAR');
    expect(dailyUpcoming.body.data.window).toEqual({ startDate: '2027-06-01', endDate: '2028-04-30' });

    // 2. History & Summary & Absences -> all 200 empty & consistent 0 counts
    const [histUpcoming, sumUpcoming, absUpcoming, detailUpcoming, availUpcoming, sugUpcoming] = await Promise.all([
      call(adminActor, 'get', '/api/v1/substitution/history', yearNextId),
      call(adminActor, 'get', '/api/v1/substitution/summary', yearNextId),
      call(adminActor, 'get', '/api/v1/substitution/absences', yearNextId),
      call(adminActor, 'get', `/api/v1/substitution/absences/${leaveCurrId}`, yearNextId),
      call(adminActor, 'get', `/api/v1/substitution/available-teachers?date=2026-12-22&periodNumber=1&classId=${class6Id}&startTime=09:00&endTime=09:45`, yearNextId),
      call(adminActor, 'post', '/api/v1/substitution/suggest', yearNextId, { leaveId: leaveCurrId })
    ]);

    expect(histUpcoming.status).toBe(200);
    expect(histUpcoming.body.data).toEqual([]);
    expect(histUpcoming.body.pagination.total).toBe(0);

    expect(sumUpcoming.status).toBe(200);
    expect(sumUpcoming.body.data.approvedTeacherAbsences).toBe(0);
    expect(sumUpcoming.body.data.totalRows).toBe(0);
    expect(sumUpcoming.body.data.published).toBe(0);

    expect(absUpcoming.status).toBe(200);
    expect(absUpcoming.body.data).toEqual([]);
    expect(absUpcoming.body.pagination.total).toBe(sumUpcoming.body.data.approvedTeacherAbsences);

    expect(detailUpcoming.status).toBe(200);
    expect(detailUpcoming.body.data.days).toEqual([]);
    expect(detailUpcoming.body.data.leaveDates).toEqual([]);
    expect(detailUpcoming.body.data.counts.total).toBe(0);
    expect(detailUpcoming.body.data.reason).toBe('DATE_OUTSIDE_SELECTED_YEAR');

    expect(availUpcoming.status).toBe(200);
    expect(availUpcoming.body.data.eligible).toEqual([]);
    expect(availUpcoming.body.data.reason).toBe('DATE_OUTSIDE_SELECTED_YEAR');

    expect(sugUpcoming.status).toBe(200);
    expect(sugUpcoming.body.data.suggestions).toEqual([]);
    expect(sugUpcoming.body.data.reason).toBe('DATE_OUTSIDE_SELECTED_YEAR');

    // 3. Same calls on CURRENT year (with explicit header AND without header) return the 2026-12-22 PUBLISHED row unchanged
    for (const hdr of [yearCurrId, null]) {
      const [dailyCurr, absCurr, histCurr, sumCurr] = await Promise.all([
        call(adminActor, 'get', '/api/v1/substitution/daily?date=2026-12-22', hdr),
        call(adminActor, 'get', '/api/v1/substitution/absences', hdr),
        call(adminActor, 'get', '/api/v1/substitution/history', hdr),
        call(adminActor, 'get', '/api/v1/substitution/summary', hdr)
      ]);
      expect(dailyCurr.status).toBe(200);
      expect(dailyCurr.body.data.items).toHaveLength(1);
      expect(dailyCurr.body.data.items[0].absentTeacherName).toBe('ken');
      expect(dailyCurr.body.data.counts.published).toBe(1);

      expect(absCurr.status).toBe(200);
      expect(absCurr.body.data).toHaveLength(1);
      expect(histCurr.status).toBe(200);
      expect(histCurr.body.data).toHaveLength(1);
      expect(sumCurr.status).toBe(200);
      expect(sumCurr.body.data.published).toBe(1);
    }

    // 4. Current year with a date in the previous closed year (outside 2026-2027 window) -> empty + DATE_OUTSIDE_SELECTED_YEAR
    const dailyPrevDate = await call(adminActor, 'get', '/api/v1/substitution/daily?date=2026-01-15', yearCurrId);
    expect(dailyPrevDate.status).toBe(200);
    expect(dailyPrevDate.body.data.items).toEqual([]);
    expect(dailyPrevDate.body.data.reason).toBe('DATE_OUTSIDE_SELECTED_YEAR');
  });

  it('bounds cross-year leave (2026-11-03 to 2027-05-04) cleanly per year window', async () => {
    // School 1: 2027-2028 starts 2027-06-01; School 2: 2027-2028 starts 2027-05-01 (overlaps 4 days: 2027-05-01..04)
    const [s2AbsCurr, s2AbsNext, s2DetCurr, s2DetNext] = await Promise.all([
      call(s2AdminActor, 'get', '/api/v1/substitution/absences', s2YearCurrId),
      call(s2AdminActor, 'get', '/api/v1/substitution/absences', s2YearNextId),
      call(s2AdminActor, 'get', `/api/v1/substitution/absences/${s2LeaveCrossId}`, s2YearCurrId),
      call(s2AdminActor, 'get', `/api/v1/substitution/absences/${s2LeaveCrossId}`, s2YearNextId)
    ]);

    expect(s2AbsCurr.status).toBe(200);
    expect(s2AbsCurr.body.data).toHaveLength(1);
    expect(s2AbsCurr.body.data[0].leaveDays).toBe(179); // 2026-11-03 .. 2027-04-30
    expect(s2AbsCurr.body.data[0].yearBreakdown?.every((y) => y.academicYearId === s2YearCurrId)).toBe(true);

    expect(s2AbsNext.status).toBe(200);
    expect(s2AbsNext.body.data).toHaveLength(1);
    expect(s2AbsNext.body.data[0].leaveDays).toBe(4); // 2027-05-01 .. 2027-05-04 only
    expect(s2AbsNext.body.data[0].yearBreakdown).toEqual([
      expect.objectContaining({ academicYearId: s2YearNextId, dateCount: 4 })
    ]);

    expect(s2DetCurr.status).toBe(200);
    expect(s2DetNext.status).toBe(200);
    expect(s2DetCurr.body.data.skippedDates.every((d) => d.date <= '2027-04-30')).toBe(true);
    expect(s2DetNext.body.data.skippedDates.every((d) => d.date >= '2027-05-01' && d.date <= '2027-05-04')).toBe(true);
  });

  it('rejects generate, assign, publish, update, and cancel server-side when an UPCOMING year is selected', async () => {
    const [genRes, assignRes, pubRes, updRes, cancelRes] = await Promise.all([
      call(adminActor, 'post', `/api/v1/substitution/absences/${leaveCurrId}/generate`, yearNextId, { date: '2026-12-22' }),
      call(adminActor, 'post', '/api/v1/substitution/assign', yearNextId, {
        assignments: [{ substitutionId: subAssignPubId, substituteTeacherId: t2ProfId }]
      }),
      call(adminActor, 'post', '/api/v1/substitution/publish', yearNextId, { leaveId: leaveCurrId }),
      call(adminActor, 'put', `/api/v1/substitution/${subAssignPubId}`, yearNextId, { substituteTeacherId: t2ProfId }),
      call(adminActor, 'post', `/api/v1/substitution/${subAssignPubId}/cancel`, yearNextId, { reason: 'Test' })
    ]);

    for (const r of [genRes, assignRes, pubRes, updRes, cancelRes]) {
      expect(r.status).toBe(409);
      expect(r.body.error?.code || r.body.code).toBe('DATE_NOT_ASSIGNABLE');
    }
  });
});
