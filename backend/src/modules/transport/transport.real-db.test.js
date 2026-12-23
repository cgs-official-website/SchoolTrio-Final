import { URL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';
const RUN_REAL_DB = process.env.REAL_DB_TEST === '1' && Boolean(TEST_DB_URL);

function isSafeDisposableUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    const dbName = u.pathname.replace(/^\//, '');
    const forbidden = /rlwy|railway|amazonaws|supabase|neon/i.test(u.hostname);
    return isLocal && !forbidden && /(test|disposable|scratch)/i.test(dbName);
  } catch {
    return false;
  }
}

const CAN_RUN = RUN_REAL_DB && isSafeDisposableUrl(TEST_DB_URL);

if (RUN_REAL_DB && !isSafeDisposableUrl(TEST_DB_URL)) {
  throw new Error(`Refusing real-DB test run against unsafe target: ${TEST_DB_URL}`);
}

const activeTenant = { schoolId: null, userId: null };

vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    req.user = { id: activeTenant.userId, schoolId: activeTenant.schoolId, systemRole: 'SCHOOL_ADMIN', email: 'realdb@test.local' };
    req.auth = req.user;
    next();
  }
}));

vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    req.tenant = { schoolId: activeTenant.schoolId };
    runWithTenantContext({ schoolId: activeTenant.schoolId, userId: activeTenant.userId }, () => next());
  }
}));

vi.mock('../../middleware/rbac.middleware.js', () => ({
  requirePermission: () => (_req, _res, next) => next(),
  requireRole: () => (_req, _res, next) => next()
}));

import { prisma, runWithTenantContext } from '../../database/prisma.client.js';
import transportRoutes from './transport.routes.js';
import * as yearTransportSvc from './transport.year.service.js';
import * as v2Service from './transport.v2.service.js';
import * as academicYearSvc from '../academic-years/academic-year.service.js';
import * as transportBilling from './transport.billing.js';
import * as transportReportSvc from './transport.report.service.js';

const SCHOOL_A = '10101010-1010-4010-8010-101010101001';
const SCHOOL_B = '10101010-1010-4010-8010-101010101002';

async function cleanupTenants() {
  await runWithTenantContext({ bypassTenant: true }, async () => {
    for (const sid of [SCHOOL_A, SCHOOL_B]) {
      await prisma.feeConcession.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.invoice.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.feeStructure.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.transportYearAssignment.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.transportYearBusFeeDraft.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.transportYearStopRoute.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.transportYearStop.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.transportYearRoute.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.transportYearSetup.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.busFee.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.busStopRoute.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.student.deleteMany({ where: { schoolId: sid } }).catch(() => {});
      await prisma.school.deleteMany({ where: { id: sid } }).catch(() => {});
    }
  });
}

async function seedRealFixture() {
  await cleanupTenants();
  return runWithTenantContext({ bypassTenant: true }, async () => {

  const suffixA = randomUUID().slice(0, 6);
  const suffixB = randomUUID().slice(0, 6);

  await prisma.school.create({
    data: { id: SCHOOL_A, name: 'RealDB School A', email: `a-${suffixA}@school.test`, code: `SCH-A-${suffixA}` }
  });
  await prisma.school.create({
    data: { id: SCHOOL_B, name: 'RealDB School B', email: `b-${suffixB}@school.test`, code: `SCH-B-${suffixB}` }
  });

  const userAdminA = await prisma.user.create({
    data: { schoolId: SCHOOL_A, email: `admin-a-${suffixA}@test.local`, passwordHash: 'x', systemRole: 'SCHOOL_ADMIN' }
  });
  activeTenant.schoolId = SCHOOL_A;
  activeTenant.userId = userAdminA.id;

  const [yPrevA, yCurrA, yNextA, yCurrB, yNextB] = await Promise.all([
    prisma.academicYear.create({
      data: { schoolId: SCHOOL_A, label: '2025-2026', startDate: '2025-06-01', endDate: '2026-03-31', status: 'CLOSED', isCurrent: false }
    }),
    prisma.academicYear.create({
      data: { schoolId: SCHOOL_A, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-03-31', status: 'ACTIVE', isCurrent: true }
    }),
    prisma.academicYear.create({
      data: { schoolId: SCHOOL_A, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-03-31', status: 'UPCOMING', isCurrent: false }
    }),
    prisma.academicYear.create({
      data: { schoolId: SCHOOL_B, label: '2026-2027', startDate: '2026-06-01', endDate: '2027-03-31', status: 'ACTIVE', isCurrent: true }
    }),
    prisma.academicYear.create({
      data: { schoolId: SCHOOL_B, label: '2027-2028', startDate: '2027-06-01', endDate: '2028-03-31', status: 'UPCOMING', isCurrent: false }
    })
  ]);

  await prisma.schoolSetting.create({
    data: {
      schoolId: SCHOOL_A,
      category: 'academicConfig',
      data: { currentYear: '2026-2027', yearScopingEnabled: true }
    }
  });

  const clsA = await prisma.class.create({ data: { schoolId: SCHOOL_A, name: 'Grade 7' } });
  const secA = await prisma.section.create({ data: { schoolId: SCHOOL_A, classId: clsA.id, name: 'A' } });
  const clsB = await prisma.class.create({ data: { schoolId: SCHOOL_B, name: 'Grade 1' } });
  const secB = await prisma.section.create({ data: { schoolId: SCHOOL_B, classId: clsB.id, name: 'A' } });

  const vehA = await prisma.transportVehicle.create({
    data: { schoolId: SCHOOL_A, registrationNumber: 'TN33REAL01', model: 'Eicher', capacity: 40, customData: { vehicleName: 'Bus Real' } }
  });
  const route1A = await prisma.transportRoute.create({
    data: { schoolId: SCHOOL_A, vehicleId: vehA.id, name: 'Route North', routeNumber: 'RN1', driverName: 'Ravi', driverPhone: '9876543210', capacity: 2 }
  });
  const route2A = await prisma.transportRoute.create({
    data: { schoolId: SCHOOL_A, name: 'Route South', routeNumber: 'RS1', driverName: 'Bala', driverPhone: '9876543211', capacity: 3 }
  });
  const routeB = await prisma.transportRoute.create({
    data: { schoolId: SCHOOL_B, name: 'Other School Route', routeNumber: 'OB1', capacity: 10 }
  });

  const stop1A = await prisma.busStop.create({ data: { schoolId: SCHOOL_A, stopName: 'Central Stop', slabName: '10 KM' } });
  const stop2A = await prisma.busStop.create({ data: { schoolId: SCHOOL_A, stopName: 'East Gate', slabName: '16 KM' } });
  const stopB = await prisma.busStop.create({ data: { schoolId: SCHOOL_B, stopName: 'School B Stop', slabName: '5 KM' } });

  await prisma.busStopRoute.createMany({
    data: [
      { schoolId: SCHOOL_A, busStopId: stop1A.id, routeId: route1A.id },
      { schoolId: SCHOOL_A, busStopId: stop2A.id, routeId: route2A.id },
      { schoolId: SCHOOL_B, busStopId: stopB.id, routeId: routeB.id }
    ]
  });

  const feeStop1Curr = await prisma.busFee.create({
    data: { schoolId: SCHOOL_A, kind: 'STOP', busStopId: stop1A.id, dueDate: '2026-07-10', oneWayAmount: 3000, twoWayAmount: 3000 }
  });
  const feeSlabCurr = await prisma.busFee.create({
    data: { schoolId: SCHOOL_A, kind: 'SLAB', slabName: '15-20 KM', dueDate: '2026-08-10', oneWayAmount: 4200, twoWayAmount: 4200 }
  });

  const parentUserA = await prisma.user.create({
    data: { schoolId: SCHOOL_A, email: `par-${suffixA}@test.local`, passwordHash: 'x', systemRole: 'PARENT' }
  });
  const parentProfileA = await prisma.parentProfile.create({
    data: { schoolId: SCHOOL_A, userId: parentUserA.id, name: 'Parent One', phone: '9000000001' }
  });

  const [s1, s2, s3, sDraft, sTrans, sB] = await Promise.all([
    prisma.student.create({
      data: {
        schoolId: SCHOOL_A, firstName: 'Aarav', lastName: 'K', admissionNumber: 'R01', classId: clsA.id, sectionId: secA.id,
        status: 'Active', transportRouteId: route1A.id, busStopId: stop1A.id, travelMode: 'Pickup & Drop', transportEffectFrom: '2026-06-01'
      }
    }),
    prisma.student.create({
      data: { schoolId: SCHOOL_A, firstName: 'Diya', lastName: 'R', admissionNumber: 'R02', classId: clsA.id, sectionId: secA.id, status: 'Active' }
    }),
    prisma.student.create({
      data: { schoolId: SCHOOL_A, firstName: 'Karthik', lastName: 'M', admissionNumber: 'R03', classId: clsA.id, sectionId: secA.id, status: 'Active' }
    }),
    prisma.student.create({
      data: {
        schoolId: SCHOOL_A, firstName: 'Drafty', lastName: 'D', admissionNumber: 'R04', classId: clsA.id, sectionId: secA.id,
        status: 'Active', transportRouteId: route1A.id, busStopId: stop1A.id, travelMode: 'Pickup', transportEffectFrom: '2026-06-01'
      }
    }),
    prisma.student.create({
      data: {
        schoolId: SCHOOL_A, firstName: 'Lefty', lastName: 'T', admissionNumber: 'R05', classId: clsA.id, sectionId: secA.id,
        status: 'Active', transportRouteId: route2A.id, busStopId: stop2A.id, travelMode: 'Drop', transportEffectFrom: '2026-06-01'
      }
    }),
    prisma.student.create({
      data: {
        schoolId: SCHOOL_B, firstName: 'Other', lastName: 'B', admissionNumber: 'B01', classId: clsB.id, sectionId: secB.id,
        status: 'Active', transportRouteId: routeB.id, busStopId: stopB.id, travelMode: 'Pickup'
      }
    })
  ]);

  await prisma.parentStudentLink.create({
    data: {
      relationship: 'Father',
      parent: { connect: { id: parentProfileA.id } },
      student: { connect: { id: s1.id } }
    }
  });

  // Enrollments in current & next years
  await Promise.all([
    prisma.studentAcademicYearEnrollment.create({
      data: { schoolId: SCHOOL_A, academicYearId: yCurrA.id, studentId: s1.id, classId: clsA.id, sectionId: secA.id, status: 'ACTIVE', isDraft: false }
    }),
    prisma.studentAcademicYearEnrollment.create({
      data: { schoolId: SCHOOL_A, academicYearId: yNextA.id, studentId: s1.id, classId: clsA.id, sectionId: secA.id, status: 'PROMOTED', isDraft: false }
    }),
    prisma.studentAcademicYearEnrollment.create({
      data: { schoolId: SCHOOL_A, academicYearId: yNextA.id, studentId: s2.id, classId: clsA.id, sectionId: secA.id, status: 'ACTIVE', isDraft: false }
    }),
    prisma.studentAcademicYearEnrollment.create({
      data: { schoolId: SCHOOL_A, academicYearId: yNextA.id, studentId: s3.id, classId: clsA.id, sectionId: secA.id, status: 'RETAINED', isDraft: false }
    }),
    prisma.studentAcademicYearEnrollment.create({
      data: { schoolId: SCHOOL_A, academicYearId: yNextA.id, studentId: sDraft.id, classId: clsA.id, sectionId: secA.id, status: 'DRAFT', isDraft: true }
    }),
    prisma.studentAcademicYearEnrollment.create({
      data: { schoolId: SCHOOL_A, academicYearId: yNextA.id, studentId: sTrans.id, classId: null, sectionId: null, status: 'TRANSFERRED', isDraft: false }
    }),
    prisma.studentAcademicYearEnrollment.create({
      data: { schoolId: SCHOOL_B, academicYearId: yNextB.id, studentId: sB.id, classId: clsB.id, sectionId: secB.id, status: 'ACTIVE', isDraft: false }
    })
  ]);

  const catBusA = await prisma.feeCategory.create({
    data: { schoolId: SCHOOL_A, name: 'Transport Fee', categoryType: 'Bus', paymentOrder: 99 }
  });
  const structCurr = await prisma.feeStructure.create({
    data: {
      schoolId: SCHOOL_A, feeCategoryId: catBusA.id, academicYearId: yCurrA.id,
      name: 'Transport Fee', amount: 3000, dueDate: '2026-07-10', targetType: 'STUDENT', targetIds: [s1.id, s2.id],
      customData: { source: 'TRANSPORT', busFeeId: feeStop1Curr.id }
    }
  });
  const invCurrPending = await prisma.invoice.create({
    data: {
      schoolId: SCHOOL_A, studentId: s1.id, feeStructureId: structCurr.id, academicYearId: yCurrA.id,
      feeName: 'Transport Fee', amount: 3000, dueDate: '2026-07-10', status: 'Pending',
      customData: { source: 'TRANSPORT', busFeeId: feeStop1Curr.id, academicYear: '2026-2027' }
    }
  });
  const invCurrPaid = await prisma.invoice.create({
    data: {
      schoolId: SCHOOL_A, studentId: s2.id, feeStructureId: structCurr.id, academicYearId: yCurrA.id,
      feeName: 'Transport Fee', amount: 3000, dueDate: '2026-07-10', status: 'Paid',
      paidAt: new Date('2026-07-05T10:00:00Z'), paymentMode: 'Cash', receiptNumber: 'RCP-HIST-1',
      customData: { source: 'TRANSPORT', busFeeId: feeStop1Curr.id, academicYear: '2026-2027' }
    }
  });

  return {
    yPrevA, yCurrA, yNextA, yCurrB, yNextB,
    clsA, secA, vehA, route1A, route2A, routeB, stop1A, stop2A, stopB,
    feeStop1Curr, feeSlabCurr, s1, s2, s3, sDraft, sTrans, sB,
    catBusA, structCurr, invCurrPending, invCurrPaid, userAdminA
  };
  });
}

async function prepareApprovedSetup(f) {
  await yearTransportSvc.startTransportYearSetup(SCHOOL_A, f.yNextA.id, {}, { email: 'admin@test.local' });
  const drafts = await yearTransportSvc.listYearFeeDrafts(SCHOOL_A, f.yNextA.id);
  for (let i = 0; i < drafts.length; i++) {
    await yearTransportSvc.updateYearFeeDraft(SCHOOL_A, f.yNextA.id, drafts[i].id, {
      kind: drafts[i].kind,
      busStopId: drafts[i].busStopId,
      slabName: drafts[i].slabName,
      dueDate: `2027-0${7 + i}-15`,
      amount: Number(drafts[i].referenceAmount || 3500) + 500
    });
  }
  const eligible = await yearTransportSvc.listYearEligibleStudents(SCHOOL_A, f.yNextA.id);
  const s1Assign = eligible.find((s) => s.studentId === f.s1.id).assignment;
  await yearTransportSvc.decideYearAssignments(SCHOOL_A, f.yNextA.id, [s1Assign.id], 'APPROVED');
  await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, f.yNextA.id, { email: 'admin@test.local' });
  return s1Assign;
}

describe.skipIf(!CAN_RUN)(
  'Transport Academic-Year Real-PostgreSQL Verification & Hardening Suite',
  () => {
    let f;

    beforeAll(() => {
      const u = new URL(TEST_DB_URL);
      console.log(`[REAL-DB VERIFICATION TARGET] host=${u.hostname} port=${u.port || '5432'} db=${u.pathname.replace(/^\//, '')}`);
    });

    beforeEach(async () => {
      f = await seedRealFixture();
    });

    afterAll(async () => {
      await cleanupTenants();
      await prisma.$disconnect();
    });

    it('Section 2 (Guard + Rollback): atomically rolls back year flags, settings, Student, routes, links, fees, and setup on activation failure via setCurrentYear & syncCurrentFromSetting', () => runWithTenantContext({ schoolId: SCHOOL_A }, async () => {
      // 1. DRAFT setup blocks year switch leaving DB untouched
      await yearTransportSvc.startTransportYearSetup(SCHOOL_A, f.yNextA.id, {});
      await expect(academicYearSvc.setCurrentYear(SCHOOL_A, f.yNextA.id, { email: 'admin@t' })).rejects.toThrow(/DRAFT/);
      expect((await prisma.academicYear.findFirst({ where: { id: f.yCurrA.id } })).isCurrent).toBe(true);
      expect((await prisma.academicYear.findFirst({ where: { id: f.yNextA.id } })).isCurrent).toBe(false);

      // 2. CANCELLED acts like no setup (legacy) -> switch keeps live transport fields
      await yearTransportSvc.cancelTransportYearSetup(SCHOOL_A, f.yNextA.id, 'Testing cancel');
      await academicYearSvc.setCurrentYear(SCHOOL_A, f.yNextA.id, { email: 'admin@t' });
      expect((await prisma.student.findFirst({ where: { id: f.s1.id } })).transportRouteId).toBe(f.route1A.id);

      // Switch back to curr year & reset for rollback failure test
      f = await seedRealFixture();
      const s1Assign = await prepareApprovedSetup(f);

      // Force failure inside activateTransportYear AFTER outgoing snapshot & valid NULL-stamping:
      // insert an unambiguous NULL-year structure (to prove Step 3 writes roll back!) AND an unresolvable Pending invoice (Step 3 abort!)
      const nullFs = await prisma.feeStructure.create({
        data: {
          schoolId: SCHOOL_A, feeCategoryId: f.catBusA.id, academicYearId: null, name: 'Transport Fee',
          amount: 1000, dueDate: '2026-09-01', targetType: 'STUDENT', targetIds: [f.s1.id],
          customData: { source: 'TRANSPORT' }
        }
      });
      await prisma.invoice.create({
        data: {
          schoolId: SCHOOL_A, studentId: f.s1.id, feeStructureId: nullFs.id, academicYearId: null,
          feeName: 'Transport Fee Legacy Unmapped', amount: 900, dueDate: '2024-01-01', status: 'Pending',
          customData: { source: 'TRANSPORT' }
        }
      });

      // Test rollback via setCurrentYear
      await expect(academicYearSvc.setCurrentYear(SCHOOL_A, f.yNextA.id, { email: 'admin@t' })).rejects.toThrow(/unresolved legacy Pending/i);
      expect((await prisma.academicYear.findFirst({ where: { id: f.yCurrA.id } })).isCurrent).toBe(true);
      expect((await prisma.academicYear.findFirst({ where: { id: f.yNextA.id } })).isCurrent).toBe(false);
      expect((await prisma.feeStructure.findFirst({ where: { id: nullFs.id } })).academicYearId).toBeNull(); // Step 3 write rolled back!
      expect((await prisma.transportYearAssignment.count({ where: { schoolId: SCHOOL_A, academicYearId: f.yCurrA.id } }))).toBe(0); // Step 2 snapshot rolled back!
      expect((await prisma.transportYearSetup.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } })).status).toBe('APPROVED');
      expect((await prisma.schoolSetting.findFirst({ where: { schoolId: SCHOOL_A, category: 'academicConfig' } })).data.currentYear).toBe('2026-2027');

      // Test rollback via syncCurrentFromSetting too (with s1Assign made ineligible right before switch)
      await prisma.invoice.deleteMany({ where: { schoolId: SCHOOL_A, feeName: 'Transport Fee Legacy Unmapped' } });
      await prisma.transportYearRoute.update({ where: { id: (await prisma.transportYearRoute.findFirst({ where: { schoolId: SCHOOL_A, routeId: f.route1A.id } })).id }, data: { driverName: 'WillRollbackDriver' } });
      await prisma.studentAcademicYearEnrollment.updateMany({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.s1.id }, data: { status: 'WITHDRAWN' } });
      expect(s1Assign.id).toBeTruthy();

      await expect(academicYearSvc.syncCurrentFromSetting(SCHOOL_A, '2027-2028')).rejects.toThrow(/confirmed enrolment/i);
      expect((await prisma.academicYear.findFirst({ where: { id: f.yCurrA.id } })).isCurrent).toBe(true);
      expect((await prisma.transportRoute.findFirst({ where: { id: f.route1A.id } })).driverName).toBe('Ravi');
      expect((await prisma.busFee.count({ where: { schoolId: SCHOOL_A } }))).toBe(2);
    }));

    it('Section 2 (Activation, Billing, Prev-Year Byte-Identity, NULL Stamping, DB Constraints): works end-to-end on real Postgres', () => runWithTenantContext({ schoolId: SCHOOL_A }, async () => {
      // Unambiguous NULL-year structure & gap Paid invoice
      const fsOld = await prisma.feeStructure.create({
        data: {
          schoolId: SCHOOL_A, feeCategoryId: f.catBusA.id, academicYearId: null, name: 'Transport Fee',
          amount: 1200, dueDate: '2025-07-10', targetType: 'STUDENT', targetIds: [f.s1.id], customData: { source: 'TRANSPORT' }
        }
      });
      const invGapPaid = await prisma.invoice.create({
        data: {
          schoolId: SCHOOL_A, studentId: f.s1.id, feeStructureId: fsOld.id, academicYearId: null,
          feeName: 'Transport Fee Gap', amount: 1200, dueDate: '2024-05-01', status: 'Paid',
          paidAt: new Date('2024-05-02T00:00:00Z'), customData: { source: 'TRANSPORT' }
        }
      });

      await prepareApprovedSetup(f);

      // Update year route capacity & driver before approval? Let's reopen, edit driver, re-approve, and verify repeat calls
      await yearTransportSvc.reopenTransportYearSetup(SCHOOL_A, f.yNextA.id, 'Update driver to Suresh');
      const yrRoute1 = await prisma.transportYearRoute.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, routeId: f.route1A.id } });
      await yearTransportSvc.updateYearRoute(SCHOOL_A, f.yNextA.id, yrRoute1.id, { driverName: 'Suresh' });
      await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, f.yNextA.id);
      await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, f.yNextA.id); // repeat idempotent

      // Constraint checks: duplicate assignment, stop-route, fee draft rejected by DB unique keys
      await expect(
        prisma.transportYearAssignment.create({
          data: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.s1.id, routeId: f.route1A.id, busStopId: f.stop1A.id }
        })
      ).rejects.toMatchObject({ code: 'P2002' });
      await expect(
        prisma.transportYearStopRoute.create({
          data: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, setupId: (await prisma.transportYearSetup.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } })).id, busStopId: f.stop1A.id, routeId: f.route1A.id }
        })
      ).rejects.toMatchObject({ code: 'P2002' });

      // Snapshot prev-year Paid & Pending invoices byte-for-byte
      const snapPendingBefore = await prisma.invoice.findFirst({ where: { id: f.invCurrPending.id } });
      const snapPaidBefore = await prisma.invoice.findFirst({ where: { id: f.invCurrPaid.id } });

      // Activate via setCurrentYear
      await academicYearSvc.setCurrentYear(SCHOOL_A, f.yNextA.id, { email: 'admin@t' });

      // Second activation is a no-op
      const againAct = await yearTransportSvc.activateTransportYear(SCHOOL_A, f.yNextA.id, prisma);
      expect(againAct.action).toBe('ALREADY_ACTIVATED_NOOP');

      // Live routes updated, BusFees published, APPROVED mirrored, unapproved cleared, outgoing ENDED saved, 0 new invoices yet
      expect((await prisma.transportRoute.findFirst({ where: { id: f.route1A.id } })).driverName).toBe('Suresh');
      expect((await prisma.busFee.count({ where: { schoolId: SCHOOL_A } }))).toBe(4); // 2 old + 2 new
      expect((await prisma.student.findFirst({ where: { id: f.s1.id } })).transportRouteId).toBe(f.route1A.id);
      expect((await prisma.student.findFirst({ where: { id: f.sDraft.id } })).transportRouteId).toBeNull();
      expect((await prisma.student.findFirst({ where: { id: f.sTrans.id } })).transportRouteId).toBeNull();
      expect((await prisma.transportYearAssignment.findMany({ where: { schoolId: SCHOOL_A, academicYearId: f.yCurrA.id, status: 'ENDED' } }))).toHaveLength(3);
      expect((await prisma.invoice.count({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } }))).toBe(0);

      // NULL-year stamping results & idempotency
      expect((await prisma.feeStructure.findFirst({ where: { id: fsOld.id } })).academicYearId).toBe(f.yPrevA.id);
      expect((await prisma.invoice.findFirst({ where: { id: invGapPaid.id } })).academicYearId).toBeNull();
      const secondStamp = await transportBilling.stampLegacyNullTransportYears(SCHOOL_A, prisma);
      expect(secondStamp.stampedStructures).toBe(0);
      expect(secondStamp.stampedInvoices).toBe(0);

      // Generate invoices -> 1 new stamped invoice for 2027-2028; repeat is 0 created + no extra notification
      const gen1 = await yearTransportSvc.generateTransportInvoicesForYear(SCHOOL_A, f.yNextA.id);
      expect(gen1.created).toBe(1);
      expect((await prisma.notification.count({ where: { schoolId: SCHOOL_A } }))).toBe(1);
      const newInv = await prisma.invoice.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } });
      expect(newInv.studentId).toBe(f.s1.id);
      expect((await prisma.feeStructure.findFirst({ where: { id: newInv.feeStructureId } })).academicYearId).toBe(f.yNextA.id);

      const gen2 = await yearTransportSvc.generateTransportInvoicesForYear(SCHOOL_A, f.yNextA.id);
      expect(gen2.created).toBe(0);
      expect(gen2.updated).toBe(0);
      expect(gen2.cancelled).toBe(0);
      expect((await prisma.notification.count({ where: { schoolId: SCHOOL_A } }))).toBe(1);

      // Previous-year Pending & Paid byte-identical
      const snapPendingAfter = await prisma.invoice.findFirst({ where: { id: f.invCurrPending.id } });
      const snapPaidAfter = await prisma.invoice.findFirst({ where: { id: f.invCurrPaid.id } });
      expect(snapPendingAfter).toEqual(snapPendingBefore);
      expect(snapPaidAfter).toEqual(snapPaidBefore);
    }));

    it('Section 2 Test #28 (Real Postgres Concurrency): 20-loop simultaneous capacity contention + overlapping multi-route lock order without deadlocks', () => runWithTenantContext({ schoolId: SCHOOL_A }, async () => {
      // Lower route1A capacity to 1 in year setup (s1 is 0 -> clear proposed s1 first per iteration)
      await yearTransportSvc.startTransportYearSetup(SCHOOL_A, f.yNextA.id, {});
      const yr1 = await prisma.transportYearRoute.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, routeId: f.route1A.id } });

      // Remove initial proposed assignment for s1 so capacity=1 can be raced cleanly across 20 runs
      await prisma.transportYearAssignment.deleteMany({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } });
      await yearTransportSvc.updateYearRoute(SCHOOL_A, f.yNextA.id, yr1.id, { capacity: 1 });

      let loopWins = 0;
      for (let run = 0; run < 20; run++) {
        await prisma.transportYearAssignment.deleteMany({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } });
        const [r1, r2] = await Promise.allSettled([
          yearTransportSvc.createYearAssignments(SCHOOL_A, f.yNextA.id, { routeId: f.route1A.id, busStopId: f.stop1A.id, travelMode: 'Pickup', studentIds: [f.s2.id] }),
          yearTransportSvc.createYearAssignments(SCHOOL_A, f.yNextA.id, { routeId: f.route1A.id, busStopId: f.stop1A.id, travelMode: 'Pickup', studentIds: [f.s3.id] })
        ]);
        const fulfilledCount = [r1, r2].filter((r) => r.status === 'fulfilled').length;
        const rejectedCount = [r1, r2].filter((r) => r.status === 'rejected').length;
        expect(fulfilledCount).toBe(1);
        expect(rejectedCount).toBe(1);
        const dbOcc = await prisma.transportYearAssignment.count({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, routeId: f.route1A.id } });
        expect(dbOcc).toBe(1);
        loopWins += 1;
      }
      expect(loopWins).toBe(20);

      // Simultaneous bulk calls exceeding capacity
      await prisma.transportYearAssignment.deleteMany({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } });
      await yearTransportSvc.updateYearRoute(SCHOOL_A, f.yNextA.id, yr1.id, { capacity: 2 });
      const [b1, b2] = await Promise.allSettled([
        yearTransportSvc.createYearAssignments(SCHOOL_A, f.yNextA.id, { routeId: f.route1A.id, busStopId: f.stop1A.id, travelMode: 'Pickup', studentIds: [f.s1.id, f.s2.id] }),
        yearTransportSvc.createYearAssignments(SCHOOL_A, f.yNextA.id, { routeId: f.route1A.id, busStopId: f.stop1A.id, travelMode: 'Pickup', studentIds: [f.s2.id, f.s3.id] })
      ]);
      expect([b1, b2].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await prisma.transportYearAssignment.count({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, routeId: f.route1A.id } })).toBe(2);

      // Overlapping multi-route lock order check (route1+route2 vs route2+route1) -> zero deadlocks
      await prisma.transportYearAssignment.deleteMany({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id } });
      const a1 = (await yearTransportSvc.createYearAssignments(SCHOOL_A, f.yNextA.id, { routeId: f.route1A.id, busStopId: f.stop1A.id, travelMode: 'Pickup', studentIds: [f.s1.id] })).assignmentIds[0];
      const a2 = (await yearTransportSvc.createYearAssignments(SCHOOL_A, f.yNextA.id, { routeId: f.route2A.id, busStopId: f.stop2A.id, travelMode: 'Drop', studentIds: [f.s2.id] })).assignmentIds[0];
      const dec = await Promise.allSettled([
        yearTransportSvc.decideYearAssignments(SCHOOL_A, f.yNextA.id, [a1, a2], 'APPROVED'),
        yearTransportSvc.decideYearAssignments(SCHOOL_A, f.yNextA.id, [a2, a1], 'APPROVED')
      ]);
      expect(dec.every((d) => d.status === 'fulfilled')).toBe(true);
    }));

    it('Section 2 & 4 (Tenant isolation + Real-DB refresh-proposals): enforces School B isolation and safe proposal refresh', () => runWithTenantContext({ schoolId: SCHOOL_A }, async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/transport', transportRoutes);
      app.use((err, _req, res, _next) => res.status(err.statusCode || err.status || 400).json({ status: 'error', message: err.message }));

      // Cross-tenant yearId, routeId, stopId, studentId rejected on Express endpoints
      for (const [method, url, body] of [
        ['get', `/api/v1/transport/year/${f.yNextB.id}/overview`],
        ['post', `/api/v1/transport/year/${f.yNextB.id}/start`, {}],
        ['get', `/api/v1/transport/year/${f.yNextB.id}/routes`],
        ['get', `/api/v1/transport/year/${f.yNextB.id}/stop-links`],
        ['get', `/api/v1/transport/year/${f.yNextB.id}/fee-drafts`],
        ['get', `/api/v1/transport/year/${f.yNextB.id}/students`],
        ['post', `/api/v1/transport/year/${f.yNextB.id}/assignments/refresh-proposals`, {}]
      ]) {
        const res = await request(app)[method](url).send(body);
        expect(res.status).toBe(404);
      }

      // Start setup for School A -> sDraft excluded, then reject s1, promote sDraft, refresh
      await yearTransportSvc.startTransportYearSetup(SCHOOL_A, f.yNextA.id, {});
      // Using School B routeId/stopId/studentId on School A setup -> NotFound / error
      const badLink = await request(app).post(`/api/v1/transport/year/${f.yNextA.id}/stop-links`).send({ routeId: f.routeB.id, busStopId: f.stop1A.id });
      expect(badLink.status).toBe(404);
      const badAssign = await request(app).post(`/api/v1/transport/year/${f.yNextA.id}/assignments`).send({ routeId: f.route1A.id, busStopId: f.stop1A.id, studentIds: [f.sB.id] });
      expect([404, 409]).toContain(badAssign.status);

      const s1Row = await prisma.transportYearAssignment.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.s1.id } });
      await yearTransportSvc.decideYearAssignments(SCHOOL_A, f.yNextA.id, [s1Row.id], 'REJECTED');
      await prisma.studentAcademicYearEnrollment.updateMany({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.sDraft.id }, data: { isDraft: false, status: 'PROMOTED' } });

      const r1 = await request(app).post(`/api/v1/transport/year/${f.yNextA.id}/assignments/refresh-proposals`);
      expect(r1.status).toBe(200);
      expect(r1.body.data.created).toBe(1);
      const r2 = await request(app).post(`/api/v1/transport/year/${f.yNextA.id}/assignments/refresh-proposals`);
      expect(r2.status).toBe(200);
      expect(r2.body.data.created).toBe(0);

      expect((await prisma.transportYearAssignment.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.s1.id } })).status).toBe('REJECTED');
      expect((await prisma.transportYearAssignment.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.sDraft.id } })).status).toBe('PROPOSED');
      expect((await prisma.transportYearAssignment.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.sB.id } }))).toBeNull();
    }));

    it('Section 5 (Residual Risk Characterisation on Real Postgres): unscoped legacy deleteMapping, move-stop, new mapping, and updateBusFee after activation', () => runWithTenantContext({ schoolId: SCHOOL_A }, async () => {
      await prepareApprovedSetup(f);
      await academicYearSvc.setCurrentYear(SCHOOL_A, f.yNextA.id, { email: 'admin@t' });
      await yearTransportSvc.generateTransportInvoicesForYear(SCHOOL_A, f.yNextA.id);

      const snapshotByYearStatus = async (studentId) => {
        const rows = await prisma.invoice.findMany({ where: { schoolId: SCHOOL_A, studentId }, orderBy: [{ dueDate: 'asc' }] });
        return rows.map((r) => ({ id: r.id, yearId: r.academicYearId, dueDate: r.dueDate, status: r.status, amount: Number(r.amount) }));
      };

      // 1. Unmap s1 (who holds Pending 2026-2027 invCurrPending & 2027-2028 Pending invoice) via legacy deleteMapping
      await v2Service.deleteMapping(SCHOOL_A, f.s1.id);
      const afterUnmap = await snapshotByYearStatus(f.s1.id);
      console.log('[RESIDUAL-RISK #1 unmap s1]', JSON.stringify(afterUnmap));
      // Record exact outcome: 2026-2027 year is ACTIVE (not CLOSED), so unscoped syncTransportInvoices cancelled Pending 2026-2027 AND 2027-2028 invoices!
      expect(afterUnmap.find((x) => x.id === f.invCurrPending.id).status).toBe('Cancelled');

      // 2. Move s1 to stop2A/route2A via legacy createMappings -> check what gets reactivated/created
      await v2Service.createMappings(SCHOOL_A, { routeId: f.route2A.id, busStopId: f.stop2A.id, travelMode: 'Drop', effectFrom: '2027-07-01', studentIds: [f.s1.id] });
      const afterMove = await snapshotByYearStatus(f.s1.id);
      console.log('[RESIDUAL-RISK #2 move s1 to stop2A]', JSON.stringify(afterMove));
      // Newly created invoices from bus_fees on stop2A/slab (both 2026-2027 slab 15-20KM and 2027-2028 slab 15-20KM!) with academicYearId = null
      expect(afterMove.some((x) => x.dueDate === '2026-08-10' && x.status === 'Pending' && x.yearId === null)).toBe(true);

      // 3. Map fresh student s3 to stop1A/route1A via legacy createMappings -> check which years' fees are billed
      await v2Service.createMappings(SCHOOL_A, { routeId: f.route1A.id, busStopId: f.stop1A.id, travelMode: 'Pickup', effectFrom: '2027-07-01', studentIds: [f.s3.id] });
      const s3Invs = await snapshotByYearStatus(f.s3.id);
      console.log('[RESIDUAL-RISK #3 fresh s3 on stop1A]', JSON.stringify(s3Invs));
      const nextStopFee = await prisma.busFee.findFirst({ where: { schoolId: SCHOOL_A, kind: 'STOP', busStopId: f.stop1A.id, dueDate: { gte: '2027-06-01' } } });
      // Legacy billing bills BOTH non-closed previous-year (2026-2027) AND current-year (2027-2028) fees from bus_fees with academicYearId = null
      expect(s3Invs.some((x) => x.dueDate === '2026-07-10' && x.yearId === null)).toBe(true);
      expect(s3Invs.some((x) => x.dueDate === nextStopFee.dueDate && x.yearId === null)).toBe(true);

      // 4. Edit live 2027-2028 busFee via legacy updateBusFee -> updates s3 Pending invoice
      await v2Service.updateBusFee(SCHOOL_A, nextStopFee.id, { kind: 'STOP', busStopId: f.stop1A.id, dueDate: nextStopFee.dueDate, amount: 4800 });
      const s3AfterFeeEdit = await snapshotByYearStatus(f.s3.id);
      console.log('[RESIDUAL-RISK #4 after updateBusFee]', JSON.stringify(s3AfterFeeEdit));
      expect(s3AfterFeeEdit.find((x) => x.dueDate === nextStopFee.dueDate).amount).toBe(4800);
    }));

    it('Section 5b (Real Postgres Current-Year Sync & Report Baseline): verifies real syncTransportInvoices and report queries', () => runWithTenantContext({ schoolId: SCHOOL_A }, async () => {
      await v2Service.createMappings(SCHOOL_A, { routeId: f.route2A.id, busStopId: f.stop2A.id, travelMode: 'Pickup', effectFrom: '2026-06-01', studentIds: [f.s3.id] });
      const r1 = await transportReportSvc.getTransportStudentReport(SCHOOL_A, { academicYearId: f.yCurrA.id });
      expect(r1.data.some((r) => r.id === f.s3.id && r.routeId === f.route2A.id)).toBe(true);
      const r2 = await transportReportSvc.getTransportPaymentReport(SCHOOL_A, { academicYearId: f.yCurrA.id });
      expect(r2.data.some((p) => p.invoiceRef === 'RCP-HIST-1' && p.amount === 3000)).toBe(true);
    }));

    it('Section 6 (Real Postgres Year-Only Isolation, Prefill/Confirm-All, Non-Continuing & Materialization): proves zero live leakage before activation', () => runWithTenantContext({ schoolId: SCHOOL_A }, async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/transport', transportRoutes);
      app.use((err, _req, res, _next) => res.status(err.statusCode || err.status || 400).json({ status: 'error', message: err.message }));

      // Overview preview BEFORE starting shows sourceYearLabel and counts
      const previewRes = await request(app).get(`/api/v1/transport/year/${f.yNextA.id}/overview`);
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.data.preview.sourceYearLabel).toContain('2026-2027');
      expect(previewRes.body.data.preview.counts.routes).toBe(2);

      // Start setup -> prefilled fees with shifted 2027 dates, status stays DRAFT
      const startRes = await request(app).post(`/api/v1/transport/year/${f.yNextA.id}/start`).send({});
      expect(startRes.status).toBe(201);

      // Brand-new year-only route & year-only stop must NOT appear in live tables or live endpoints
      const newRouteRes = await request(app)
        .post(`/api/v1/transport/year/${f.yNextA.id}/routes`)
        .send({ name: 'Upcoming Only Line', vehicleId: f.vehA.id, driverName: 'Kamal', driverPhone: '9988776655', capacity: 12 });
      expect(newRouteRes.status).toBe(201);
      expect((await prisma.transportRoute.count({ where: { schoolId: SCHOOL_A, name: 'Upcoming Only Line' } }))).toBe(0);

      const newStopRes = await request(app)
        .post(`/api/v1/transport/year/${f.yNextA.id}/stops`)
        .send({ stopName: 'Upcoming Colony', slabName: '10 KM', routeIds: [newRouteRes.body.data.id] });
      expect(newStopRes.status).toBe(201);
      expect((await prisma.busStop.count({ where: { schoolId: SCHOOL_A, stopName: 'Upcoming Colony' } }))).toBe(0);

      const liveRoutesRes = await request(app).get('/api/v1/transport/routes');
      expect(liveRoutesRes.body.data.some((r) => r.name === 'Upcoming Only Line')).toBe(false);
      const liveStopsRes = await request(app).get('/api/v1/transport/bus-stops');
      expect(liveStopsRes.body.data.some((s) => s.stopName === 'Upcoming Colony')).toBe(false);

      // Confirm-all fee drafts & check non-continuing students
      const ncRes = await request(app).get(`/api/v1/transport/year/${f.yNextA.id}/non-continuing`);
      expect(ncRes.status).toBe(200);
      expect(ncRes.body.data.some((x) => x.studentId === f.sTrans.id && x.reason === 'Transferred')).toBe(true);
      expect(ncRes.body.data.some((x) => x.studentId === f.sDraft.id && x.reason === 'No confirmed enrolment')).toBe(true);

      const draftAddRes = await request(app)
        .post(`/api/v1/transport/year/${f.yNextA.id}/fee-drafts`)
        .send({ kind: 'STOP', yearStopId: newStopRes.body.data.id, dueDate: '2027-09-15', amount: 3100 });
      expect(draftAddRes.status).toBe(201);

      const confirmAllRes = await request(app).post(`/api/v1/transport/year/${f.yNextA.id}/fee-drafts/confirm-all`).send({});
      expect(confirmAllRes.status).toBe(200);

      const s1Row = await prisma.transportYearAssignment.findFirst({ where: { schoolId: SCHOOL_A, academicYearId: f.yNextA.id, studentId: f.s1.id } });
      await yearTransportSvc.decideYearAssignments(SCHOOL_A, f.yNextA.id, [s1Row.id], 'APPROVED');
      await yearTransportSvc.approveTransportYearSetup(SCHOOL_A, f.yNextA.id);

      // Activate -> materializes year-only route & stop into live tables ONCE
      await academicYearSvc.setCurrentYear(SCHOOL_A, f.yNextA.id, { email: 'admin@t' });
      expect((await prisma.transportRoute.count({ where: { schoolId: SCHOOL_A, name: 'Upcoming Only Line' } }))).toBe(1);
      expect((await prisma.busStop.count({ where: { schoolId: SCHOOL_A, stopName: 'Upcoming Colony' } }))).toBe(1);
    }));
  }
);
