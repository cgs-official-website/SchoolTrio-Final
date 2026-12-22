import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_SQL_PATH = path.resolve(
  __dirname,
  '../../../prisma/migrations/20261224100000_academic_year_timetables/migration.sql'
);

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

describeReal('Academic-Year Timetables & Substitution Integration Suite (Real Postgres)', () => {
  let app;
  let basePrisma;
  let runWithTenantContext;
  let liveTimetableWhere;
  let getTeacherScope;
  let getTeacherAssignments;
  let collectTeacherSubjectIds;
  let homeworkTeacherUserIds;

  const schoolId = 'bbbbbbbb-2222-4222-8222-000000000001';
  const legacySchoolId = 'bbbbbbbb-2222-4222-8222-000000000099';
  const yearPastId = 'bbbbbbbb-2222-4222-8222-000000000002';
  const yearCurrId = 'bbbbbbbb-2222-4222-8222-000000000003';
  const yearNextId = 'bbbbbbbb-2222-4222-8222-000000000004';

  const adminUserId = 'bbbbbbbb-2222-4222-8222-000000000010';
  const t1UserId = 'bbbbbbbb-2222-4222-8222-000000000011';
  const t2UserId = 'bbbbbbbb-2222-4222-8222-000000000012';
  const tExitUserId = 'bbbbbbbb-2222-4222-8222-000000000013';
  const parentUserId = 'bbbbbbbb-2222-4222-8222-000000000014';

  const t1ProfId = 'bbbbbbbb-2222-4222-8222-000000000021';
  const t2ProfId = 'bbbbbbbb-2222-4222-8222-000000000022';
  const tExitProfId = 'bbbbbbbb-2222-4222-8222-000000000023';
  const parentProfId = 'bbbbbbbb-2222-4222-8222-000000000024';
  const studentId = 'bbbbbbbb-2222-4222-8222-000000000025';

  const class5Id = 'bbbbbbbb-2222-4222-8222-000000000031';
  const class6Id = 'bbbbbbbb-2222-4222-8222-000000000032';
  const ycCurr5Id = 'bbbbbbbb-2222-4222-8222-000000000131';
  const ycNext5Id = 'bbbbbbbb-2222-4222-8222-000000000132';
  const ycNext6Id = 'bbbbbbbb-2222-4222-8222-000000000133';
  const sec5AId = 'bbbbbbbb-2222-4222-8222-000000000041';
  const sec5BId = 'bbbbbbbb-2222-4222-8222-000000000042';
  const sec5ARenamedNextId = 'bbbbbbbb-2222-4222-8222-000000000043';

  const subMathId = 'bbbbbbbb-2222-4222-8222-000000000051';
  const subDroppedId = 'bbbbbbbb-2222-4222-8222-000000000052';

  const tmplCurrId = 'bbbbbbbb-2222-4222-8222-000000000061';
  const slotCurr1Id = 'bbbbbbbb-2222-4222-8222-000000000062';
  const slotCurr2Id = 'bbbbbbbb-2222-4222-8222-000000000063';
  const pCurr1Id = 'bbbbbbbb-2222-4222-8222-000000000071';
  const pCurr2Id = 'bbbbbbbb-2222-4222-8222-000000000072';
  const pCurrExitId = 'bbbbbbbb-2222-4222-8222-000000000073';
  const pCurr5BId = 'bbbbbbbb-2222-4222-8222-000000000074';
  const pPast1Id = 'bbbbbbbb-2222-4222-8222-000000000075';

  const multiYearLeaveId = 'bbbbbbbb-2222-4222-8222-000000000081';

  const adminActor = { id: adminUserId, userId: adminUserId, schoolId, systemRole: 'SCHOOL_ADMIN', role: 'SCHOOL_ADMIN', name: 'Year Admin' };
  const t1Actor = { id: t1UserId, userId: t1UserId, schoolId, systemRole: 'TEACHER', role: 'TEACHER', name: 'T1' };
  const parentActor = { id: parentUserId, userId: parentUserId, schoolId, systemRole: 'PARENT', role: 'PARENT', name: 'Parent1' };

  beforeAll(async () => {
    assertDisposableDb();
    const dbMod = await import('../../database/prisma.client.js');
    basePrisma = dbMod.basePrisma;
    runWithTenantContext = dbMod.runWithTenantContext;

    const helperMod = await import('../timetables/timetable-year.helper.js');
    liveTimetableWhere = helperMod.liveTimetableWhere;
    ({ getTeacherScope } = await import('../../utils/teacher-scope.js'));
    ({ getTeacherAssignments } = await import('../classes/class.service.js'));
    ({ homeworkTeacherUserIds } = await import('../notifications/notifications.helpers.js'));

    const { default: timetableRoutes } = await import('../timetables/timetable.routes.js');
    const { default: setupRoutes } = await import('./timetable-year-setup.routes.js');
    const { default: substitutionRoutes } = await import('../substitution/substitution.routes.js');
    const { errorMiddleware } = await import('../../middleware/error.middleware.js');

    app = express();
    app.use(express.json());
    app.use('/api/v1/timetables', timetableRoutes);
    app.use('/api/v1/timetable-year-setup', setupRoutes);
    app.use('/api/v1/substitution', substitutionRoutes);
    app.use(errorMiddleware);

    await basePrisma.school.deleteMany({ where: { id: { in: [schoolId, legacySchoolId] } } });

    await basePrisma.school.createMany({
      data: [
        { id: schoolId, name: 'AY Test School', code: 'AY-TT-001', status: 'active', timezone: 'Asia/Kolkata' },
        { id: legacySchoolId, name: 'Legacy No-Years School', code: 'AY-TT-LEG', status: 'active', timezone: 'Asia/Kolkata' }
      ]
    });

    // Deliberately leave a calendar gap: 2026-05-01..2026-05-31 and 2027-05-01..2027-05-31 are outside any year!
    await basePrisma.academicYear.createMany({
      data: [
        { id: yearPastId, schoolId, label: '2025-2026', startDate: '2025-06-01', endDate: '2026-04-30', status: 'CLOSED', isCurrent: false },
        { id: yearCurrId, schoolId, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-04-30', status: 'ACTIVE', isCurrent: true },
        { id: yearNextId, schoolId, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-04-30', status: 'UPCOMING', isCurrent: false }
      ]
    });

    await basePrisma.user.createMany({
      data: [
        { id: adminUserId, schoolId, email: 'ay-admin@t.org', passwordHash: 'x', systemRole: 'SCHOOL_ADMIN', isActive: true },
        { id: t1UserId, schoolId, email: 'ay-t1@t.org', passwordHash: 'x', systemRole: 'TEACHER', isActive: true },
        { id: t2UserId, schoolId, email: 'ay-t2@t.org', passwordHash: 'x', systemRole: 'TEACHER', isActive: true },
        { id: tExitUserId, schoolId, email: 'ay-texit@t.org', passwordHash: 'x', systemRole: 'TEACHER', isActive: true },
        { id: parentUserId, schoolId, email: 'ay-parent@t.org', passwordHash: 'x', systemRole: 'PARENT', isActive: true }
      ]
    });

    await basePrisma.class.createMany({
      data: [
        { id: class5Id, schoolId, name: 'Class 5', gradeLevel: 5 },
        { id: class6Id, schoolId, name: 'Class 6', gradeLevel: 6 }
      ]
    });
    await basePrisma.section.createMany({
      data: [
        { id: sec5AId, schoolId, classId: class5Id, name: 'A' },
        { id: sec5BId, schoolId, classId: class5Id, name: 'B' },
        { id: sec5ARenamedNextId, schoolId, classId: class5Id, name: 'Lotus' }
      ]
    });
    await basePrisma.subject.createMany({
      data: [
        { id: subMathId, schoolId, name: 'Math', code: 'MTH' },
        { id: subDroppedId, schoolId, name: 'Old Elective', code: 'OEL' }
      ]
    });

    await basePrisma.staffProfile.createMany({
      data: [
        { id: t1ProfId, schoolId, userId: t1UserId, employeeId: 'E1', name: 'Teacher One', staffType: 'teaching', status: 'Active' },
        { id: t2ProfId, schoolId, userId: t2UserId, employeeId: 'E2', name: 'Teacher Two', staffType: 'teaching', status: 'Active' },
        { id: tExitProfId, schoolId, userId: tExitUserId, employeeId: 'E3', name: 'Exited Teacher', staffType: 'teaching', status: 'resigned', employmentEndDate: '2027-04-30' }
      ]
    });

    await basePrisma.parentProfile.create({ data: { id: parentProfId, schoolId, userId: parentUserId, name: 'Parent One' } });
    await basePrisma.student.create({
      data: { id: studentId, schoolId, classId: class5Id, sectionId: sec5AId, admissionNumber: 'A1', firstName: 'Stu', lastName: 'One', status: 'Active' }
    });
    await basePrisma.parentStudentLink.createMany({
      data: [{ schoolId, parentProfileId: parentProfId, studentId, relationship: 'Parent' }]
    });

    // Upcoming year structures: Class 5 (has sections sec5ARenamedNextId ('Lotus', explicit mapping test) and sec5BId ('B', auto-match by name)), Class 6 (sectionless, marked noTimetable)
    await basePrisma.academicYearClass.createMany({
      data: [
        { id: ycCurr5Id, schoolId, academicYearId: yearCurrId, classId: class5Id, name: 'Class 5', gradeLevel: 5 },
        { id: ycNext5Id, schoolId, academicYearId: yearNextId, classId: class5Id, name: 'Class 5', gradeLevel: 5 },
        { id: ycNext6Id, schoolId, academicYearId: yearNextId, classId: class6Id, name: 'Class 6', gradeLevel: 6 }
      ]
    });
    await basePrisma.academicYearSection.createMany({
      data: [
        { schoolId, academicYearId: yearCurrId, yearClassId: ycCurr5Id, sectionId: sec5AId, classId: class5Id, name: 'A' },
        { schoolId, academicYearId: yearCurrId, yearClassId: ycCurr5Id, sectionId: sec5BId, classId: class5Id, name: 'B' },
        // In upcoming 2027-2028, Section A was renamed to 'Lotus' (different sectionId!), Section B stays 'B'
        { schoolId, academicYearId: yearNextId, yearClassId: ycNext5Id, sectionId: sec5ARenamedNextId, classId: class5Id, name: 'Lotus' },
        { schoolId, academicYearId: yearNextId, yearClassId: ycNext5Id, sectionId: sec5BId, classId: class5Id, name: 'B' }
      ]
    });
    await basePrisma.academicYearSubject.createMany({
      data: [
        { schoolId, academicYearId: yearNextId, subjectId: subMathId, name: 'Math', code: 'MTH' }
        // Note: subDroppedId is intentionally NOT configured in yearNextId!
      ]
    });
    await basePrisma.staffAcademicYear.createMany({
      data: [
        { schoolId, academicYearId: yearNextId, staffProfileId: t1ProfId, rosterStatus: 'CONTINUING', staffType: 'teaching' },
        { schoolId, academicYearId: yearNextId, staffProfileId: t2ProfId, rosterStatus: 'CONTINUING', staffType: 'teaching' },
        { schoolId, academicYearId: yearNextId, staffProfileId: tExitProfId, rosterStatus: 'NOT_CONTINUING', staffType: 'teaching' }
      ]
    });

    // Current-year template + periods + PUBLISHED setup; Past year also PUBLISHED
    await basePrisma.timetableTemplate.create({
      data: { id: tmplCurrId, schoolId, academicYearId: yearCurrId, name: 'CurrBell' }
    });
    await basePrisma.timetableTemplateSlot.createMany({
      data: [
        { id: slotCurr1Id, schoolId, templateId: tmplCurrId, slotOrder: 1, slotType: 'PERIOD', label: 'P1', startTime: '09:00', endTime: '09:45' },
        { id: slotCurr2Id, schoolId, templateId: tmplCurrId, slotOrder: 2, slotType: 'PERIOD', label: 'P2', startTime: '09:45', endTime: '10:30' }
      ]
    });
    await basePrisma.timetablePeriod.createMany({
      data: [
        { id: pPast1Id, schoolId, academicYearId: yearPastId, classId: class5Id, sectionId: sec5AId, subjectId: subMathId, teacherId: t2ProfId, dayOfWeek: 1, periodNumber: 1, startTime: '08:00', endTime: '08:45' },
        { id: pCurr1Id, schoolId, academicYearId: yearCurrId, classId: class5Id, sectionId: sec5AId, subjectId: subMathId, teacherId: t1ProfId, templateSlotId: slotCurr1Id, dayOfWeek: 1, periodNumber: 1, startTime: '09:00', endTime: '09:45' },
        { id: pCurr2Id, schoolId, academicYearId: yearCurrId, classId: class5Id, sectionId: sec5AId, subjectId: subDroppedId, teacherId: t1ProfId, templateSlotId: slotCurr2Id, dayOfWeek: 1, periodNumber: 2, startTime: '09:45', endTime: '10:30' },
        { id: pCurrExitId, schoolId, academicYearId: yearCurrId, classId: class5Id, sectionId: sec5BId, subjectId: subMathId, teacherId: tExitProfId, templateSlotId: slotCurr1Id, dayOfWeek: 2, periodNumber: 1, startTime: '09:00', endTime: '09:45' },
        { id: pCurr5BId, schoolId, academicYearId: yearCurrId, classId: class5Id, sectionId: sec5BId, subjectId: subMathId, teacherId: t2ProfId, templateSlotId: slotCurr2Id, dayOfWeek: 2, periodNumber: 2, startTime: '09:45', endTime: '10:30' }
      ]
    });
    await basePrisma.timetableYearSetup.createMany({
      data: [
        { schoolId, academicYearId: yearPastId, status: 'PUBLISHED', publishedAt: new Date() },
        { schoolId, academicYearId: yearCurrId, status: 'PUBLISHED', publishedAt: new Date() }
      ]
    });

    // Multi-year + gap leave spanning 2027-04-30 (Fri current), 2027-05-03 (Mon GAP), 2027-06-07 (Mon next)
    await basePrisma.leaveApplication.create({
      data: {
        id: multiYearLeaveId,
        schoolId,
        applicantId: t1ProfId,
        leaveType: 'Extended',
        startDate: '2027-04-30',
        endDate: '2027-06-08',
        status: 'Approved'
      }
    });
  });

  afterAll(async () => {
    if (basePrisma) {
      await basePrisma.school.deleteMany({ where: { id: { in: [schoolId, legacySchoolId] } } });
      await basePrisma.$disconnect();
    }
  });

  function reqAs(method, url, actor, yearId = null, body = null) {
    const r = request(app)[method](url).set('x-test-actor', JSON.stringify(actor));
    if (yearId) r.set('x-academic-year', yearId);
    if (body !== null) r.send(body);
    return r;
  }

  it('enforces Section 12.1: unpublished or DRAFT current year hides live timetable & blocks fallback to past years', async () => {
    // Temporarily flip current year's setup to DRAFT (simulating transition onto an unpublished year)
    await basePrisma.timetableYearSetup.update({
      where: { schoolId_academicYearId: { schoolId, academicYearId: yearCurrId } },
      data: { status: 'DRAFT' }
    });

    try {
      const tSched = await reqAs('get', '/api/v1/timetables/my-schedule', t1Actor);
      expect(tSched.status).toBe(200);
      expect(tSched.body.data.subjectPeriods).toEqual([]);

      const parentList = await reqAs('get', '/api/v1/timetables', parentActor);
      expect(parentList.status).toBe(200);
      expect(parentList.body.data).toEqual([]);

      // Compatibility readers MUST return empty (no fallback to yearPastId PUBLISHED periods!)
      await runWithTenantContext({ schoolId, userId: adminUserId, role: 'SCHOOL_ADMIN' }, async () => {
        const liveWhere = await liveTimetableWhere(schoolId);
        expect(liveWhere.id).toEqual({ in: [] });

        const scope = await getTeacherScope(schoolId, t1UserId);
        expect(scope.teachingUnits).toEqual([]);

        const assign = await getTeacherAssignments(schoolId, t1UserId);
        expect(assign.sectionIds.has(sec5AId)).toBe(false);
        expect(assign.wholeClassIds.has(class5Id)).toBe(false);

        const hwTeachers = await homeworkTeacherUserIds(schoolId, { classId: class5Id, sectionId: sec5AId });
        expect(hwTeachers).toEqual([]);
      });

      // Unpublish MUST be blocked on the current year (even if draft/published check)
      const unpubCurr = await reqAs('post', '/api/v1/timetable-year-setup/unpublish', adminActor, yearCurrId, {});
      expect(unpubCurr.status).toBe(409);
    } finally {
      // Restore PUBLISHED and verify live visibility returns
      await basePrisma.timetableYearSetup.update({
        where: { schoolId_academicYearId: { schoolId, academicYearId: yearCurrId } },
        data: { status: 'PUBLISHED' }
      });
    }

    const tSchedLive = await reqAs('get', '/api/v1/timetables/my-schedule', t1Actor);
    expect(tSchedLive.status).toBe(200);
    expect(tSchedLive.body.data.subjectPeriods.length).toBeGreaterThan(0);

    await runWithTenantContext({ schoolId, userId: adminUserId, role: 'SCHOOL_ADMIN' }, async () => {
      const scope = await getTeacherScope(schoolId, t1UserId);
      expect(scope.teachingUnits.some((u) => u.classId === class5Id && u.subjectId === subMathId)).toBe(true);
    });
  });

  it('enforces Section 12.5: current-year edits keep PUBLISHED status atomically without taking timetable offline', async () => {
    // Create, update, delete on current year keeps setup PUBLISHED
    const createRes = await reqAs('post', '/api/v1/timetables', adminActor, yearCurrId, {
      classId: class5Id,
      sectionId: sec5AId,
      subjectId: subMathId,
      teacherId: t2ProfId,
      dayOfWeek: 3,
      periodNumber: 1,
      startTime: '09:00',
      endTime: '09:45'
    });
    expect(createRes.status).toBe(201);
    const createdId = createRes.body.data.id;

    let setupAfterCreate = await basePrisma.timetableYearSetup.findUnique({
      where: { schoolId_academicYearId: { schoolId, academicYearId: yearCurrId } }
    });
    expect(setupAfterCreate.status).toBe('PUBLISHED');

    const delRes = await reqAs('delete', `/api/v1/timetables/${createdId}`, adminActor, yearCurrId);
    expect(delRes.status).toBe(200);

    setupAfterCreate = await basePrisma.timetableYearSetup.findUnique({
      where: { schoolId_academicYearId: { schoolId, academicYearId: yearCurrId } }
    });
    expect(setupAfterCreate.status).toBe('PUBLISHED');
  });

  it('enforces Section 12.2: NULL-year partial unique index & multi-year teacher uniqueness isolation', async () => {
    const legClass = await basePrisma.class.create({ data: { schoolId: legacySchoolId, name: 'Leg 1' } });
    const legUser = await basePrisma.user.create({ data: { schoolId: legacySchoolId, email: 'leg@t.org', passwordHash: 'x', systemRole: 'TEACHER' } });
    const legTeacher = await basePrisma.staffProfile.create({ data: { schoolId: legacySchoolId, userId: legUser.id, name: 'Leg T', staffType: 'teaching' } });

    await basePrisma.timetablePeriod.create({
      data: { schoolId: legacySchoolId, academicYearId: null, classId: legClass.id, teacherId: legTeacher.id, dayOfWeek: 1, periodNumber: 1, startTime: '09:00', endTime: '09:45' }
    });

    await expect(
      basePrisma.timetablePeriod.create({
        data: { schoolId: legacySchoolId, academicYearId: null, classId: legClass.id, teacherId: legTeacher.id, dayOfWeek: 1, periodNumber: 1, startTime: '09:00', endTime: '09:45' }
      })
    ).rejects.toThrow();

    // Same teacher, dayOfWeek=1, periodNumber=1 succeeds in DIFFERENT academic years (yearPastId vs yearCurrId)!
    const sameSlotInNextYear = await basePrisma.timetablePeriod.create({
      data: { schoolId, academicYearId: yearNextId, classId: class5Id, sectionId: sec5BId, teacherId: t2ProfId, subjectId: subMathId, dayOfWeek: 1, periodNumber: 1, startTime: '09:00', endTime: '09:45' }
    });
    expect(sameSlotInNextYear.id).toBeTruthy();
    // Clean up temporary period in yearNextId before setup workflow test
    await basePrisma.timetablePeriod.delete({ where: { id: sameSlotInNextYear.id } });
  });

  it('runs template copy, carry-forward section mapping, needsReview repair, noTimetable, publish & Section 12.5 non-current revert', async () => {
    // 1. Overview & copy template to upcoming 2027-2028
    const copyRes = await reqAs('post', '/api/v1/timetable-year-setup/template/copy', adminActor, yearNextId, {
      sourceYearId: yearCurrId
    });
    expect(copyRes.status).toBe(200);
    expect(copyRes.body.data.slotCount).toBe(2);

    // Deleting a slot in 2027-2028 template succeeds even though 2026-2027 periods reference 2026-2027 template!
    const nextTmpl = await reqAs('get', '/api/v1/timetable-year-setup/template', adminActor, yearNextId);
    const keepFirstSlot = nextTmpl.body.data.slots.slice(0, 1);
    const shrinkTmpl = await reqAs('put', '/api/v1/timetable-year-setup/template', adminActor, yearNextId, {
      name: 'Temp2027',
      slots: keepFirstSlot
    });
    expect(shrinkTmpl.status).toBe(200);
    // Restore 2nd slot for carry forward
    await reqAs('put', '/api/v1/timetable-year-setup/template', adminActor, yearNextId, {
      name: 'Bell2027',
      slots: [
        { ...keepFirstSlot[0] },
        { slotType: 'PERIOD', label: 'P2', startTime: '09:45', endTime: '10:30' }
      ]
    });

    // 2. Dry-run carry-forward WITHOUT explicit mapping for renamed sec5AId -> sec5ARenamedNextId
    const dryNoMap = await reqAs('post', '/api/v1/timetable-year-setup/carry-forward?dryRun=true', adminActor, yearNextId, {
      sourceYearId: yearCurrId
    });
    expect(dryNoMap.status).toBe(200);
    expect(dryNoMap.body.data.unmappedSourceSections.some((s) => s.sourceSectionId === sec5AId)).toBe(true);
    expect(dryNoMap.body.data.unmappedTargetSections.some((s) => s.targetSectionId === sec5ARenamedNextId)).toBe(true);

    // 3. Apply carry-forward WITH explicit mapping sec5AId -> sec5ARenamedNextId; re-run is idempotent
    const cfApply = await reqAs('post', '/api/v1/timetable-year-setup/carry-forward', adminActor, yearNextId, {
      sourceYearId: yearCurrId,
      sectionMapping: { [sec5AId]: sec5ARenamedNextId }
    });
    expect(cfApply.status).toBe(200);
    expect(cfApply.body.data.createdCount).toBe(4);
    expect(cfApply.body.data.needsReviewCount).toBe(2); // subDroppedId + tExitProfId

    const cfSecond = await reqAs('post', '/api/v1/timetable-year-setup/carry-forward', adminActor, yearNextId, {
      sourceYearId: yearCurrId,
      sectionMapping: { [sec5AId]: sec5ARenamedNextId }
    });
    expect(cfSecond.status).toBe(200);
    expect(cfSecond.body.data.createdCount).toBe(0);
    expect(cfSecond.body.data.alreadyCarriedCount).toBe(4);

    // 4. Cannot publish while needsReview OR Class 6 empty
    const pubBlocked = await reqAs('post', '/api/v1/timetable-year-setup/publish', adminActor, yearNextId, {});
    expect(pubBlocked.status).toBe(409);

    // Resolve the 2 flagged periods (fix dropped subject -> Math, fix exited teacher -> Teacher Two)
    const revRes = await reqAs('get', '/api/v1/timetable-year-setup/review', adminActor, yearNextId);
    expect(revRes.body.data.flaggedPeriods.length).toBe(2);
    for (const fp of revRes.body.data.flaggedPeriods) {
      const fixRes = await reqAs('patch', `/api/v1/timetables/${fp.id}`, adminActor, yearNextId, {
        subjectId: fp.subjectId || subMathId,
        teacherId: fp.teacherId || t2ProfId
      });
      expect(fixRes.status).toBe(200);
      expect(fixRes.body.data.needsReview).toBe(false);
    }

    // Mark Class 6 as No Timetable
    const noTtRes = await reqAs('put', `/api/v1/timetable-year-setup/classes/${class6Id}/no-timetable`, adminActor, yearNextId, {
      noTimetable: true
    });
    expect(noTtRes.status).toBe(200);

    // 5. Now publish succeeds!
    const pubOk = await reqAs('post', '/api/v1/timetable-year-setup/publish', adminActor, yearNextId, {});
    expect(pubOk.status).toBe(200);
    expect(pubOk.body.data.status).toBe('PUBLISHED');
    expect(pubOk.body.data.isLive).toBe(false); // Not current year yet!

    // 6. Non-current PUBLISHED year reverts to DRAFT on edit (Section 12.5), and can re-publish!
    const pToEdit = (await reqAs('get', `/api/v1/timetables?includeYearMeta=1`, adminActor, yearNextId)).body.data[0];
    const editNextRes = await reqAs('patch', `/api/v1/timetables/${pToEdit.id}`, adminActor, yearNextId, {
      roomNumber: 'Room 101'
    });
    expect(editNextRes.status).toBe(200);

    const ovAfterEdit = await reqAs('get', '/api/v1/timetable-year-setup/overview', adminActor, yearNextId);
    expect(ovAfterEdit.body.data.status).toBe('DRAFT');

    // Re-publish so upcoming substitution test has a PUBLISHED 2027-2028 timetable
    const repub = await reqAs('post', '/api/v1/timetable-year-setup/publish', adminActor, yearNextId, {});
    expect(repub.status).toBe(200);
    expect(repub.body.data.status).toBe('PUBLISHED');

    // Unpublish IS allowed on non-current upcoming year, then re-publish
    const unpubNext = await reqAs('post', '/api/v1/timetable-year-setup/unpublish', adminActor, yearNextId, { reason: 'Check' });
    expect(unpubNext.status).toBe(200);
    expect(unpubNext.body.data.status).toBe('DRAFT');
    await reqAs('post', '/api/v1/timetable-year-setup/publish', adminActor, yearNextId, {});
  });

  it('blocks writes to CLOSED past year timetables & substitutions, and handles multi-year + gap substitution dates', async () => {
    const pastWrite = await reqAs('patch', `/api/v1/timetables/${pPast1Id}`, adminActor, yearPastId, { roomNumber: 'R9' });
    expect(pastWrite.status).toBe(409);

    const detailRes = await reqAs('get', `/api/v1/substitution/absences/${multiYearLeaveId}`, adminActor);
    expect(detailRes.status).toBe(200);
    // 2027-05-03 (Monday in inter-year gap) must be skipped as OUTSIDE_ACADEMIC_YEAR
    const skippedGap = detailRes.body.data.skippedDates.find((s) => s.date === '2027-05-03');
    expect(skippedGap?.reason).toBe('OUTSIDE_ACADEMIC_YEAR');

    // Upcoming 2027-2028 working Monday (2027-06-07) appears in leaveDates with upcoming year label & assignable=false
    const upcomingDate = detailRes.body.data.leaveDates.find((d) => d.date === '2027-06-07');
    expect(upcomingDate).toBeTruthy();
    expect(upcomingDate.academicYearLabel).toBe('2027-2028');
    expect(upcomingDate.assignable).toBe(false);

    // Candidate availability on 2027-06-07 evaluates against 2027-2028 timetable & StaffAcademicYear (exited teacher is blocked!)
    const availRes = await reqAs(
      'get',
      `/api/v1/substitution/available-teachers?date=2027-06-07&periodNumber=1&classId=${class5Id}&sectionId=${sec5ARenamedNextId}&startTime=09:00&endTime=09:45`,
      adminActor
    );
    expect(availRes.status).toBe(200);
    const exitedIneligible = availRes.body.data.ineligible.find((c) => c.teacherId === tExitProfId);
    expect(exitedIneligible).toBeTruthy();

    // Generate on closed past date is rejected
    const genClosed = await reqAs('post', `/api/v1/substitution/absences/${multiYearLeaveId}/generate`, adminActor, null, {
      date: '2026-03-02'
    });
    expect(genClosed.status).toBe(409);
  });

  it('re-running migration SQL is 100% idempotent and skips zero-year legacy schools cleanly', async () => {
    const sql = fs.readFileSync(MIGRATION_SQL_PATH, 'utf8').replace(/\r\n/g, '\n');
    const backfillStart = sql.indexOf('DO $$\nDECLARE');
    const backfillEnd = sql.indexOf('-- 4. Create ALL');
    const backfillSql = sql.slice(backfillStart, backfillEnd);
    await basePrisma.$executeRawUnsafe(backfillSql);
    const legPeriods = await basePrisma.timetablePeriod.findMany({ where: { schoolId: legacySchoolId } });
    expect(legPeriods.length).toBeGreaterThan(0);
    expect(legPeriods.every((p) => p.academicYearId === null)).toBe(true);
  });
});
