import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_PATH = path.join(__dirname, 'timetable-golden-master.realdb.snap.json');

const REAL_DB_ENABLED = process.env.REAL_DB_TEST === '1';
const CAPTURE_GM = process.env.CAPTURE_GM === '1';

function assertDisposableDb() {
  const url = process.env.DATABASE_URL || '';
  if (!url) {
    throw new Error('DATABASE_URL must be explicitly set for REAL_DB_TEST=1');
  }
  const lower = url.toLowerCase();
  if (
    lower.includes('rlwy') ||
    lower.includes('railway') ||
    lower.includes('amazonaws') ||
    lower.includes('supabase') ||
    lower.includes('neon')
  ) {
    throw new Error(`Refusing to run against non-disposable DATABASE_URL: ${url}`);
  }
  if (!lower.includes('127.0.0.1:55432') || !lower.includes('disposable')) {
    throw new Error(`Refusing to run against unverified DATABASE_URL: ${url}`);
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

const stripVolatiles = (value) => {
  if (Array.isArray(value)) return value.map(stripVolatiles);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (['createdAt', 'updatedAt', 'assignedAt', 'publishedAt'].includes(key)) {
        continue;
      }
      out[key] = stripVolatiles(value[key]);
    }
    return out;
  }
  return value;
};

const describeReal = REAL_DB_ENABLED ? describe : describe.skip;

describeReal('Timetables & Substitution Real-DB Golden Master (Phase 0)', () => {
  let app;
  let basePrisma;
  let runWithTenantContext;

  const schoolId = 'aaaaaaaa-1111-4111-8111-000000000001';
  const academicYearId = 'aaaaaaaa-1111-4111-8111-000000000002';
  const adminUserId = 'aaaaaaaa-1111-4111-8111-000000000010';
  const t1UserId = 'aaaaaaaa-1111-4111-8111-000000000011';
  const t2UserId = 'aaaaaaaa-1111-4111-8111-000000000012';
  const parentUserId = 'aaaaaaaa-1111-4111-8111-000000000013';

  const t1ProfileId = 'aaaaaaaa-1111-4111-8111-000000000021';
  const t2ProfileId = 'aaaaaaaa-1111-4111-8111-000000000022';
  const parentProfileId = 'aaaaaaaa-1111-4111-8111-000000000023';
  const studentId = 'aaaaaaaa-1111-4111-8111-000000000024';

  const class5Id = 'aaaaaaaa-1111-4111-8111-000000000031';
  const section5AId = 'aaaaaaaa-1111-4111-8111-000000000041';
  const section5BId = 'aaaaaaaa-1111-4111-8111-000000000042';
  const subjectMathId = 'aaaaaaaa-1111-4111-8111-000000000051';
  const subjectSciId = 'aaaaaaaa-1111-4111-8111-000000000052';

  const templateId = 'aaaaaaaa-1111-4111-8111-000000000061';
  const slot1Id = 'aaaaaaaa-1111-4111-8111-000000000062';
  const slot2Id = 'aaaaaaaa-1111-4111-8111-000000000063';
  const period1Id = 'aaaaaaaa-1111-4111-8111-000000000071';
  const period2Id = 'aaaaaaaa-1111-4111-8111-000000000072';

  const leaveId = 'aaaaaaaa-1111-4111-8111-000000000081';
  const sub1Id = 'aaaaaaaa-1111-4111-8111-000000000091';
  const sub2Id = 'aaaaaaaa-1111-4111-8111-000000000092';

  // Fixed Monday matching real current date window
  const mondayDate = '2026-12-21';

  const adminActor = {
    id: adminUserId,
    userId: adminUserId,
    schoolId,
    systemRole: 'SCHOOL_ADMIN',
    role: 'SCHOOL_ADMIN',
    name: 'GM Principal'
  };
  const teacher1Actor = {
    id: t1UserId,
    userId: t1UserId,
    schoolId,
    systemRole: 'TEACHER',
    role: 'TEACHER',
    name: 'GM Teacher One'
  };
  const teacher2Actor = {
    id: t2UserId,
    userId: t2UserId,
    schoolId,
    systemRole: 'TEACHER',
    role: 'TEACHER',
    name: 'GM Teacher Two'
  };
  const parentActor = {
    id: parentUserId,
    userId: parentUserId,
    schoolId,
    systemRole: 'PARENT',
    role: 'PARENT',
    name: 'GM Parent'
  };

  beforeAll(async () => {
    assertDisposableDb();

    const dbMod = await import('../../database/prisma.client.js');
    basePrisma = dbMod.basePrisma;
    runWithTenantContext = dbMod.runWithTenantContext;

    const { default: timetableRoutes } = await import('./timetable.routes.js');
    const { default: substitutionRoutes } = await import('../substitution/substitution.routes.js');
    const { errorMiddleware } = await import('../../middleware/error.middleware.js');

    app = express();
    app.use(express.json());
    app.use('/api/v1/timetables', timetableRoutes);
    app.use('/api/v1/substitution', substitutionRoutes);
    app.use(errorMiddleware);

    // Clean any previous seed for this fixed UUID school
    await basePrisma.school.deleteMany({ where: { id: schoolId } });

    await basePrisma.school.create({
      data: {
        id: schoolId,
        name: 'Golden Master School',
        code: 'GM-TT-001',
        status: 'active',
        timezone: 'Asia/Kolkata'
      }
    });

    await basePrisma.academicYear.create({
      data: {
        id: academicYearId,
        schoolId,
        label: '2026-2027',
        startDate: '2026-06-01',
        endDate: '2027-04-30',
        status: 'ACTIVE',
        isCurrent: true
      }
    });

    await basePrisma.user.createMany({
      data: [
        { id: adminUserId, schoolId, email: 'gm-admin@school.test', passwordHash: 'x', systemRole: 'SCHOOL_ADMIN', isActive: true },
        { id: t1UserId, schoolId, email: 'gm-t1@school.test', passwordHash: 'x', systemRole: 'TEACHER', isActive: true },
        { id: t2UserId, schoolId, email: 'gm-t2@school.test', passwordHash: 'x', systemRole: 'TEACHER', isActive: true },
        { id: parentUserId, schoolId, email: 'gm-parent@school.test', passwordHash: 'x', systemRole: 'PARENT', isActive: true }
      ]
    });

    await basePrisma.class.create({
      data: { id: class5Id, schoolId, name: 'Grade 5', gradeLevel: 5 }
    });
    await basePrisma.section.createMany({
      data: [
        { id: section5AId, schoolId, classId: class5Id, name: 'A' },
        { id: section5BId, schoolId, classId: class5Id, name: 'B' }
      ]
    });
    await basePrisma.subject.createMany({
      data: [
        { id: subjectMathId, schoolId, name: 'Mathematics', code: 'MATH' },
        { id: subjectSciId, schoolId, name: 'Science', code: 'SCI' }
      ]
    });

    await basePrisma.staffProfile.createMany({
      data: [
        {
          id: t1ProfileId,
          schoolId,
          userId: t1UserId,
          employeeId: 'EMP-GM-1',
          name: 'GM Teacher One',
          staffType: 'teaching',
          designation: 'Math Teacher',
          status: 'Active',
          assignedClassId: class5Id,
          customData: { assignments: { assignedClassId: section5AId, assignedSubjectIds: [subjectMathId] } }
        },
        {
          id: t2ProfileId,
          schoolId,
          userId: t2UserId,
          employeeId: 'EMP-GM-2',
          name: 'GM Teacher Two',
          staffType: 'teaching',
          designation: 'Science Teacher',
          status: 'Active',
          customData: { assignments: { assignedSubjectIds: [subjectSciId, subjectMathId] } }
        }
      ]
    });

    await basePrisma.sectionClassTeacher.createMany({
      data: [{ schoolId, sectionId: section5AId, staffId: t1ProfileId }]
    });

    await basePrisma.parentProfile.create({
      data: { id: parentProfileId, schoolId, userId: parentUserId, name: 'GM Parent' }
    });
    await basePrisma.student.create({
      data: {
        id: studentId,
        schoolId,
        classId: class5Id,
        sectionId: section5AId,
        admissionNumber: 'ADM-GM-1',
        firstName: 'Aarav',
        lastName: 'GM',
        status: 'Active'
      }
    });
    await basePrisma.parentStudentLink.createMany({
      data: [{ schoolId, parentProfileId, studentId, relationship: 'Parent' }]
    });

    await basePrisma.timetableTemplate.create({
      data: { id: templateId, schoolId, academicYearId, name: 'Default Schedule' }
    });
    await basePrisma.timetableYearSetup.create({
      data: { schoolId, academicYearId, status: 'PUBLISHED', publishedAt: new Date() }
    });
    await basePrisma.timetableTemplateSlot.createMany({
      data: [
        { id: slot1Id, schoolId, templateId, slotOrder: 1, slotType: 'PERIOD', label: 'Period 1', startTime: '09:00', endTime: '09:45' },
        { id: slot2Id, schoolId, templateId, slotOrder: 2, slotType: 'PERIOD', label: 'Period 2', startTime: '09:45', endTime: '10:30' }
      ]
    });

    await basePrisma.timetablePeriod.createMany({
      data: [
        {
          id: period1Id,
          schoolId,
          academicYearId,
          classId: class5Id,
          sectionId: section5AId,
          subjectId: subjectMathId,
          teacherId: t1ProfileId,
          templateSlotId: slot1Id,
          dayOfWeek: 1,
          periodNumber: 1,
          startTime: '09:00',
          endTime: '09:45'
        },
        {
          id: period2Id,
          schoolId,
          academicYearId,
          classId: class5Id,
          sectionId: section5AId,
          subjectId: subjectSciId,
          teacherId: t1ProfileId,
          templateSlotId: slot2Id,
          dayOfWeek: 1,
          periodNumber: 2,
          startTime: '09:45',
          endTime: '10:30'
        }
      ]
    });

    await basePrisma.leaveApplication.create({
      data: {
        id: leaveId,
        schoolId,
        applicantId: t1ProfileId,
        leaveType: 'Casual',
        startDate: mondayDate,
        endDate: mondayDate,
        status: 'Approved'
      }
    });

    await basePrisma.substitutionAssignment.createMany({
      data: [
        {
          id: sub1Id,
          schoolId,
          leaveApplicationId: leaveId,
          timetablePeriodId: period1Id,
          date: mondayDate,
          absentTeacherId: t1ProfileId,
          substituteTeacherId: t2ProfileId,
          classId: class5Id,
          sectionId: section5AId,
          subjectId: subjectMathId,
          periodNumber: 1,
          startTime: '09:00',
          endTime: '09:45',
          status: 'PUBLISHED',
          assignmentType: 'MANUAL'
        },
        {
          id: sub2Id,
          schoolId,
          leaveApplicationId: leaveId,
          timetablePeriodId: period2Id,
          date: mondayDate,
          absentTeacherId: t1ProfileId,
          substituteTeacherId: null,
          classId: class5Id,
          sectionId: section5AId,
          subjectId: subjectSciId,
          periodNumber: 2,
          startTime: '09:45',
          endTime: '10:30',
          status: 'PENDING'
        }
      ]
    });
  });

  afterAll(async () => {
    if (basePrisma) {
      await basePrisma.school.deleteMany({ where: { id: schoolId } });
      await basePrisma.$disconnect();
    }
  });

  async function callApi(method, url, actor, body = null) {
    const req = request(app)[method](url).set('x-test-actor', JSON.stringify(actor));
    if (body) req.send(body);
    const res = await req;
    return { status: res.status, body: stripVolatiles(res.body) };
  }

  it('captures or matches all timetable and substitution endpoint responses against real Postgres', async () => {
    const cases = {
      'timetables.list.all': await callApi('get', '/api/v1/timetables', adminActor),
      'timetables.list.filtered': await callApi(
        'get',
        `/api/v1/timetables?classId=${class5Id}&sectionId=${section5AId}&dayOfWeek=1`,
        adminActor
      ),
      'timetables.list.dateOverlay': await callApi(
        'get',
        `/api/v1/timetables?date=${mondayDate}`,
        adminActor
      ),
      'timetables.list.parent': await callApi('get', '/api/v1/timetables', parentActor),
      'timetables.class.section': await callApi(
        'get',
        `/api/v1/timetables/classes/${class5Id}?sectionId=${section5AId}`,
        adminActor
      ),
      'timetables.class.dateOverlay': await callApi(
        'get',
        `/api/v1/timetables/classes/${class5Id}?sectionId=${section5AId}&date=${mondayDate}`,
        adminActor
      ),
      'timetables.mySchedule.t1': await callApi('get', '/api/v1/timetables/my-schedule', teacher1Actor),
      'timetables.mySchedule.t2.date': await callApi(
        'get',
        `/api/v1/timetables/my-schedule?date=${mondayDate}`,
        teacher2Actor
      ),
      'timetables.template.get': await callApi('get', '/api/v1/timetables/template', adminActor),
      'substitution.summary': await callApi('get', '/api/v1/substitution/summary', adminActor),
      'substitution.absences.list': await callApi('get', '/api/v1/substitution/absences', adminActor),
      'substitution.absences.detail': await callApi('get', `/api/v1/substitution/absences/${leaveId}`, adminActor),
      'substitution.availableTeachers': await callApi(
        'get',
        `/api/v1/substitution/available-teachers?date=${mondayDate}&periodNumber=2&classId=${class5Id}&sectionId=${section5AId}&subjectId=${subjectSciId}&startTime=09:45&endTime=10:30`,
        adminActor
      ),
      'substitution.daily': await callApi('get', `/api/v1/substitution/daily?date=${mondayDate}`, adminActor),
      'substitution.history': await callApi('get', '/api/v1/substitution/history', adminActor),
      'substitution.myClasses': await callApi('get', '/api/v1/substitution/my-classes', teacher2Actor),
      'substitution.myClasses.unseenCount': await callApi(
        'get',
        '/api/v1/substitution/my-classes/unseen-count',
        teacher2Actor
      )
    };

    for (const [name, res] of Object.entries(cases)) {
      expect(res.status, `${name} status`).toBe(200);
    }

    if (CAPTURE_GM) {
      fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(cases, null, 2));
    }

    expect(fs.existsSync(SNAPSHOT_PATH)).toBe(true);
    const baseline = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'));
    expect(cases).toEqual(baseline);
  });
});
