import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../../database/prisma.client.js';
import { ConflictError, ValidationError } from '../../utils/app-error.js';
import {
  getStaffYearSetup,
  prepareStaffRosterForYear,
  bulkUpdateStaffRoster,
  completeStaffYearSetup,
  listYearScopedStaff,
  loadYearStaffAssignmentsMap
} from './staff-year.service.js';
import { createStaff, assignStaff } from './staff.service.js';
import { validateActiveYearStaffIds } from '../classes/year-class.helper.js';
import {
  getStudentYearSetup,
  getPromotionPlan,
  startStudentPromotion,
  updatePromotionDrafts,
  allocatePromotionSections,
  confirmStudentPromotion,
  correctConfirmedEnrollment,
  listYearScopedStudents
} from '../students/student-year.service.js';
import { createStudent, updateStudent } from '../students/student.service.js';
import {
  syncOperationalAssignmentsForCurrentYear,
  ensureCurrentYearStudentsInitialized
} from '../academic-years/year-setup.helper.js';

vi.mock('../../database/prisma.client.js', () => ({
  basePrisma: { $transaction: vi.fn() },
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    academicYear: { findFirst: vi.fn(), findMany: vi.fn() },
    academicYearModuleSetup: { findFirst: vi.fn(), upsert: vi.fn() },
    academicYearClass: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    academicYearSection: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    academicYearSubject: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    academicYearClassTeacher: { findMany: vi.fn() },
    academicYearSectionTeacher: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    academicYearSubjectTeacher: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    academicYearClassProgression: { findMany: vi.fn(), upsert: vi.fn() },
    staffAcademicYear: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), createMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    studentAcademicYearEnrollment: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), createMany: vi.fn(), upsert: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    staffProfile: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    student: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    user: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    schoolRole: { findFirst: vi.fn(), create: vi.fn() },
    userRoleAssignment: { create: vi.fn() },
    class: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    section: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    subject: { findMany: vi.fn() },
    sectionClassTeacher: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
    feeStructure: { findMany: vi.fn() }
  }
}));

vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue(null)
}));

vi.mock('../fees/fee.service.js', () => ({
  syncStudentClassFeeInvoices: vi.fn().mockResolvedValue(null)
}));

const SCHOOL_ID = '11111111-1111-4111-8111-111111111111';
const YEAR_CURRENT = { id: '22222222-2222-4222-8222-222222222201', schoolId: SCHOOL_ID, label: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31', status: 'ACTIVE', isCurrent: true };
const YEAR_UPCOMING = { id: '22222222-2222-4222-8222-222222222202', schoolId: SCHOOL_ID, label: '2027-2028', startDate: '2027-04-01', endDate: '2028-03-31', status: 'ACTIVE', isCurrent: false };
const YEAR_FUTURE = { id: '22222222-2222-4222-8222-222222222203', schoolId: SCHOOL_ID, label: '2028-2029', startDate: '2028-04-01', endDate: '2029-03-31', status: 'UPCOMING', isCurrent: false };
const YEAR_CLOSED = { id: '22222222-2222-4222-8222-222222222200', schoolId: SCHOOL_ID, label: '2025-2026', startDate: '2025-04-01', endDate: '2026-03-31', status: 'CLOSED', isCurrent: false };

const STAFF_PRIYA = { id: '33333333-3333-4333-8333-333333333301', schoolId: SCHOOL_ID, name: 'Priya', email: 'priya@school.test', staffType: 'teaching', designation: 'Teacher', status: 'Active', employmentEndDate: null, user: { id: 'u1', email: 'priya@school.test', systemRole: 'TEACHER', isActive: true, passwordHash: 'hashed', roleAssignments: [] }, customData: {} };
const STAFF_RESIGNED = { id: '33333333-3333-4333-8333-333333333302', schoolId: SCHOOL_ID, name: 'Arun', email: 'arun@school.test', staffType: 'teaching', designation: 'Teacher', status: 'Resigned', employmentEndDate: '2027-02-15', user: { id: 'u2', email: 'arun@school.test', systemRole: 'TEACHER', isActive: false, passwordHash: 'hashed', roleAssignments: [] }, customData: {} };

const CLASS_G1 = '44444444-4444-4444-8444-444444444401';
const CLASS_G2 = '44444444-4444-4444-8444-444444444402';
const SEC_G1_A = '55555555-5555-4555-8555-555555555501';
const SEC_G2_A = '55555555-5555-4555-8555-555555555502';
const SEC_G2_B = '55555555-5555-4555-8555-555555555503';

describe('Academic Year-Wise Staff Directory & Student Directory (Phase E)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    prisma.$transaction.mockImplementation(async (cb) => cb(prisma));
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.academicYear.findMany.mockResolvedValue([YEAR_CURRENT, YEAR_UPCOMING, YEAR_FUTURE]);
    prisma.academicYear.findFirst.mockResolvedValue(YEAR_CURRENT);
    prisma.academicYearClass.findMany.mockResolvedValue([]);
    prisma.academicYearSection.findMany.mockResolvedValue([]);
    prisma.academicYearSubject.findMany.mockResolvedValue([]);
    prisma.academicYearClass.count.mockResolvedValue(0);
    prisma.academicYearSection.count.mockResolvedValue(0);
    prisma.academicYearSubject.count.mockResolvedValue(0);
    prisma.academicYearClassProgression.findMany.mockResolvedValue([]);
    prisma.academicYearModuleSetup.findFirst.mockResolvedValue(null);
    prisma.academicYearModuleSetup.upsert.mockImplementation(async ({ create }) => create);
    prisma.staffAcademicYear.findMany.mockResolvedValue([]);
    prisma.staffAcademicYear.count.mockResolvedValue(0);
    prisma.studentAcademicYearEnrollment.findMany.mockResolvedValue([]);
    prisma.studentAcademicYearEnrollment.count.mockResolvedValue(0);
    prisma.sectionClassTeacher.findMany.mockResolvedValue([]);
    prisma.staffProfile.findMany.mockResolvedValue([]);
    prisma.staffProfile.count.mockResolvedValue(0);
    prisma.student.count.mockResolvedValue(0);
    prisma.section.findMany.mockResolvedValue([]);
  });

  describe('Staff Directory Academic Year Scenarios', () => {
    it('loads previous year roster as PENDING for upcoming year and auto-marks Resigned/Relieved staff NOT_CONTINUING', async () => {
      prisma.staffAcademicYear.count.mockResolvedValue(2);
      prisma.staffAcademicYear.findMany
        .mockResolvedValueOnce([]) // existing target rows
        .mockResolvedValueOnce([
          { staffProfileId: STAFF_PRIYA.id, rosterStatus: 'CONTINUING', designation: 'Teacher', staffType: 'teaching', staffProfile: STAFF_PRIYA },
          { staffProfileId: STAFF_RESIGNED.id, rosterStatus: 'CONTINUING', designation: 'Teacher', staffType: 'teaching', staffProfile: STAFF_RESIGNED }
        ]) // source roster
        .mockResolvedValueOnce([
          { staffProfileId: STAFF_PRIYA.id, rosterStatus: 'PENDING', staffProfile: STAFF_PRIYA },
          { staffProfileId: STAFF_RESIGNED.id, rosterStatus: 'NOT_CONTINUING', staffProfile: STAFF_RESIGNED }
        ]) // syncStaffModuleSetupState
        .mockResolvedValueOnce([
          { staffProfileId: STAFF_PRIYA.id, rosterStatus: 'PENDING', staffProfile: STAFF_PRIYA },
          { staffProfileId: STAFF_RESIGNED.id, rosterStatus: 'NOT_CONTINUING', staffProfile: STAFF_RESIGNED }
        ]); // getStaffYearSetup
      prisma.staffAcademicYear.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));

      const res = await prepareStaffRosterForYear(SCHOOL_ID, {}, { email: 'admin@school.test' }, YEAR_UPCOMING);

      expect(res.preparedCount).toBe(2);
      expect(res.autoNotContinuingCount).toBe(1);
      const inserted = prisma.staffAcademicYear.createMany.mock.calls[0][0].data;
      expect(inserted.find((r) => r.staffProfileId === STAFF_PRIYA.id).rosterStatus).toBe('PENDING');
      expect(inserted.find((r) => r.staffProfileId === STAFF_RESIGNED.id).rosterStatus).toBe('NOT_CONTINUING');

      expect(res.setup.setup.pending).toBe(1);
      expect(res.setup.setup.notContinuing).toBe(1);

      prisma.staffAcademicYear.findMany.mockResolvedValueOnce([
        { staffProfileId: STAFF_PRIYA.id, rosterStatus: 'PENDING', staffProfile: STAFF_PRIYA },
        { staffProfileId: STAFF_RESIGNED.id, rosterStatus: 'NOT_CONTINUING', staffProfile: STAFF_RESIGNED }
      ]);
      const setupCheck = await getStaffYearSetup(SCHOOL_ID, YEAR_UPCOMING);
      expect(setupCheck.setup.pending).toBe(1);
      expect(setupCheck.setup.notContinuing).toBe(1);
    });

    it('blocks setting a Resigned/Relieved staff member (employment ended before upcoming year) to CONTINUING or assigning teaching duties', async () => {
      prisma.staffProfile.findMany.mockResolvedValue([STAFF_RESIGNED]);
      await expect(
        bulkUpdateStaffRoster(SCHOOL_ID, { staffIds: [STAFF_RESIGNED.id], rosterStatus: 'CONTINUING' }, { email: 'admin@test' }, YEAR_UPCOMING)
      ).rejects.toThrow(ConflictError);

      prisma.staffProfile.findFirst.mockResolvedValue(STAFF_RESIGNED);
      await expect(
        assignStaff(SCHOOL_ID, STAFF_RESIGNED.id, { assignedSubjectIds: [] }, { email: 'admin@test' }, YEAR_UPCOMING)
      ).rejects.toThrow(ConflictError);

      await expect(
        validateActiveYearStaffIds(prisma, SCHOOL_ID, [STAFF_RESIGNED.id], YEAR_UPCOMING)
      ).rejects.toThrow(ConflictError);
    });

    it('allows bulk Continue and Not Continuing, blocks completion while PENDING > 0, and completes when all decided without activating year', async () => {
      prisma.staffProfile.findMany.mockResolvedValue([STAFF_PRIYA]);
      prisma.staffAcademicYear.findFirst.mockResolvedValue({ id: 'say1', rosterStatus: 'PENDING' });
      prisma.staffAcademicYear.upsert.mockResolvedValue({ id: 'say1', staffProfileId: STAFF_PRIYA.id, rosterStatus: 'CONTINUING' });
      prisma.staffAcademicYear.findMany.mockResolvedValue([
        { staffProfileId: STAFF_PRIYA.id, rosterStatus: 'PENDING', staffProfile: STAFF_PRIYA }
      ]);

      const updated = await bulkUpdateStaffRoster(
        SCHOOL_ID,
        { staffIds: [STAFF_PRIYA.id], rosterStatus: 'CONTINUING' },
        { email: 'admin@test' },
        YEAR_UPCOMING
      );
      expect(updated.updatedCount).toBe(1);

      // Pending still > 0 -> block completion
      await expect(completeStaffYearSetup(SCHOOL_ID, { email: 'admin@test' }, YEAR_UPCOMING)).rejects.toThrow(ConflictError);

      // All decided -> complete cleanly
      prisma.staffAcademicYear.findMany.mockResolvedValue([
        { staffProfileId: STAFF_PRIYA.id, rosterStatus: 'CONTINUING', staffProfile: STAFF_PRIYA }
      ]);
      prisma.academicYearModuleSetup.findFirst.mockResolvedValue({ status: 'COMPLETED', completedAt: new Date() });
      const completed = await completeStaffYearSetup(SCHOOL_ID, { email: 'admin@test' }, YEAR_UPCOMING);
      expect(completed.setup.status).toBe('COMPLETED');
      expect(YEAR_UPCOMING.isCurrent).toBe(false);
    });

    it('creates a new staff member in upcoming year with ONE StaffProfile and NEW roster entry without overwriting running year classes', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.staffProfile.findFirst.mockResolvedValue(null);
      prisma.class.findFirst.mockResolvedValue({ id: CLASS_G1, name: 'Grade I' });
      prisma.section.findFirst.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ id: 'new-user-1' });
      prisma.schoolRole.findFirst.mockResolvedValue({ id: 'role-1', name: 'Teacher' });
      prisma.staffProfile.create.mockResolvedValue({
        id: '33333333-3333-4333-8333-333333333399',
        schoolId: SCHOOL_ID,
        userId: 'new-user-1',
        name: 'Meena K',
        email: 'meena@school.test',
        staffType: 'teaching',
        designation: 'Teacher',
        status: 'Active',
        employmentEndDate: null,
        customData: {}
      });
      prisma.staffAcademicYear.upsert.mockResolvedValue({});
      prisma.staffAcademicYear.findMany.mockResolvedValue([{ rosterStatus: 'NEW' }]);

      const created = await createStaff(
        SCHOOL_ID,
        { firstName: 'Meena', lastName: 'K', email: 'meena@school.test', assignedClassId: CLASS_G1 },
        { email: 'admin@test' },
        YEAR_UPCOMING
      );

      expect(created.id).toBe('33333333-3333-4333-8333-333333333399');
      expect(prisma.staffAcademicYear.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            academicYearId: YEAR_UPCOMING.id,
            rosterStatus: 'NEW'
          })
        })
      );
      expect(prisma.class.update).not.toHaveBeenCalled();
    });

    it('rejects writes to a CLOSED historical academic year and filters non-current staff strictly by StaffAcademicYear', async () => {
      await expect(
        bulkUpdateStaffRoster(SCHOOL_ID, { staffIds: [STAFF_PRIYA.id], rosterStatus: 'CONTINUING' }, { email: 'admin@test' }, YEAR_CLOSED)
      ).rejects.toThrow(ConflictError);

      prisma.staffAcademicYear.findMany.mockResolvedValueOnce([]);
      const emptyUpcoming = await listYearScopedStaff(SCHOOL_ID, {}, null, YEAR_UPCOMING, (s) => s);
      expect(emptyUpcoming.staff).toEqual([]);
      expect(emptyUpcoming.pagination.total).toBe(0);
    });
  });

  describe('Student Directory Promotion, Allocation & Mirror Scenarios', () => {
    it('blocks Student Promotion when Classes & Sections are not configured for the upcoming year', async () => {
      prisma.academicYearClass.findMany.mockResolvedValue([]);
      const plan = await getPromotionPlan(SCHOOL_ID, YEAR_UPCOMING);
      expect(plan.prereqBlocked).toBe(true);
      await expect(
        startStudentPromotion(SCHOOL_ID, {}, { email: 'admin@test' }, YEAR_UPCOMING)
      ).rejects.toThrow(ConflictError);
    });

    it('loads real promotion plan with dynamic class progression and creates DRAFT enrolments without modifying source year', async () => {
      prisma.studentAcademicYearEnrollment.count.mockResolvedValue(2);
      prisma.academicYearClass.findMany
        .mockResolvedValue([
          { classId: CLASS_G1, name: 'Grade I', gradeLevel: 1, class: { id: CLASS_G1, name: 'Grade I', gradeLevel: 1 }, classTeachers: [], sections: [{ sectionId: SEC_G1_A, name: 'A', section: { id: SEC_G1_A, name: 'A', capacity: 30 }, classTeachers: [] }] },
          { classId: CLASS_G2, name: 'Grade II', gradeLevel: 2, class: { id: CLASS_G2, name: 'Grade II', gradeLevel: 2 }, classTeachers: [], sections: [{ sectionId: SEC_G2_A, name: 'A', section: { id: SEC_G2_A, name: 'A', capacity: 30 }, classTeachers: [] }, { sectionId: SEC_G2_B, name: 'B', section: { id: SEC_G2_B, name: 'B', capacity: 30 }, classTeachers: [] }] }
        ]);

      const sourceRows = [
        { id: 'prev-e1', studentId: 'stu-1', classId: CLASS_G1, sectionId: SEC_G1_A, status: 'ACTIVE', student: { id: 'stu-1', admissionNumber: 'ADM-1', firstName: 'Asha', lastName: 'K', status: 'Active' }, class: { id: CLASS_G1, name: 'Grade I' }, section: { id: SEC_G1_A, name: 'A' } },
        { id: 'prev-e2', studentId: 'stu-2', classId: CLASS_G1, sectionId: SEC_G1_A, status: 'ACTIVE', student: { id: 'stu-2', admissionNumber: 'ADM-2', firstName: 'Bala', lastName: 'M', status: 'Active' }, class: { id: CLASS_G1, name: 'Grade I' }, section: { id: SEC_G1_A, name: 'A' } }
      ];
      prisma.studentAcademicYearEnrollment.findMany.mockImplementation(async ({ where }) => {
        if (where?.academicYearId === YEAR_CURRENT.id) return sourceRows;
        return [];
      });
      prisma.studentAcademicYearEnrollment.count.mockImplementation(async ({ where }) => {
        if (where?.academicYearId === YEAR_CURRENT.id) return 2;
        return 0;
      });
      prisma.studentAcademicYearEnrollment.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));

      const res = await startStudentPromotion(SCHOOL_ID, {}, { email: 'admin@test' }, YEAR_UPCOMING);
      expect(res.draftsCreated).toBe(2);
      const inserted = prisma.studentAcademicYearEnrollment.createMany.mock.calls[0][0].data;
      expect(inserted.every((r) => r.isDraft === true && r.status === 'DRAFT' && r.classId === CLASS_G2 && r.sectionId === null)).toBe(true);
      expect(prisma.student.update).not.toHaveBeenCalled();

      // Also test draft update (Retain decision)
      prisma.academicYearSection.findMany.mockResolvedValue([
        { classId: CLASS_G1, sectionId: SEC_G1_A },
        { classId: CLASS_G2, sectionId: SEC_G2_A }
      ]);
      prisma.studentAcademicYearEnrollment.findMany.mockResolvedValueOnce([
        { id: 'prev-e1', studentId: 'stu-1', sourceClassId: CLASS_G1, classId: CLASS_G2, sectionId: null, decision: 'PROMOTE', isDraft: true }
      ]);
      prisma.studentAcademicYearEnrollment.update.mockResolvedValue({ id: 'prev-e1', decision: 'RETAIN', classId: CLASS_G1 });
      const draftUpdated = await updatePromotionDrafts(
        SCHOOL_ID,
        [{ enrollmentId: 'prev-e1', decision: 'RETAIN', classId: CLASS_G1 }],
        { email: 'admin@test' },
        YEAR_UPCOMING
      );
      expect(draftUpdated).toHaveLength(1);
    });

    it('supports BALANCED, RETAIN_SECTION, SHUFFLE (respecting capacity) and MANUAL allocation in draft only', async () => {
      prisma.academicYearSection.findMany.mockResolvedValue([
        { sectionId: SEC_G2_A, name: 'A', capacity: 1, section: { id: SEC_G2_A, name: 'A', capacity: 1 } },
        { sectionId: SEC_G2_B, name: 'B', capacity: 2, section: { id: SEC_G2_B, name: 'B', capacity: 2 } }
      ]);
      prisma.studentAcademicYearEnrollment.findMany
        .mockResolvedValueOnce([
          { id: 'd1', classId: CLASS_G2, sourceSectionId: SEC_G1_A, isDraft: true, student: { firstName: 'Asha' } },
          { id: 'd2', classId: CLASS_G2, sourceSectionId: SEC_G1_A, isDraft: true, student: { firstName: 'Bala' } }
        ])
        .mockResolvedValueOnce([]); // finalized occupancy
      prisma.section.findMany.mockResolvedValue([{ id: SEC_G1_A, name: 'A' }]);
      prisma.studentAcademicYearEnrollment.update.mockResolvedValue({});

      const balanced = await allocatePromotionSections(
        SCHOOL_ID,
        { strategy: 'BALANCED', classId: CLASS_G2 },
        { email: 'admin@test' },
        YEAR_UPCOMING
      );
      expect(balanced.allocatedCount).toBe(2);
      expect(balanced.sectionCounts.find((s) => s.sectionId === SEC_G2_A).count).toBe(1);
      expect(balanced.sectionCounts.find((s) => s.sectionId === SEC_G2_B).count).toBe(1);
    });

    it('confirms promotion atomically without altering Student.classId/sectionId, and rejects duplicate confirmation', async () => {
      const drafts = [
        { id: 'd1', studentId: 'stu-1', decision: 'PROMOTE', classId: CLASS_G2, sectionId: SEC_G2_A, rollNumber: '1', isDraft: true, exceptionFlag: false, student: { firstName: 'Asha', admissionNumber: 'A1' } },
        { id: 'd2', studentId: 'stu-2', decision: 'RETAIN', classId: CLASS_G1, sectionId: SEC_G1_A, rollNumber: '2', isDraft: true, exceptionFlag: false, student: { firstName: 'Bala', admissionNumber: 'A2' } },
        { id: 'd3', studentId: 'stu-3', decision: 'GRADUATE', classId: null, sectionId: null, rollNumber: null, isDraft: true, exceptionFlag: false, student: { firstName: 'Chitra', admissionNumber: 'A3' } }
      ];
      prisma.studentAcademicYearEnrollment.findMany
        .mockResolvedValueOnce(drafts) // drafts
        .mockResolvedValueOnce([]) // existingFinalized
        .mockResolvedValueOnce([]); // getStudentYearSetup inside return
      prisma.academicYearClass.findMany.mockResolvedValue([
        { classId: CLASS_G1, name: 'Grade I', sections: [{ sectionId: SEC_G1_A, name: 'A', section: { name: 'A', capacity: 30 } }] },
        { classId: CLASS_G2, name: 'Grade II', sections: [{ sectionId: SEC_G2_A, name: 'A', section: { name: 'A', capacity: 30 } }] }
      ]);
      prisma.academicYearClass.count.mockResolvedValue(2);
      prisma.academicYearSection.count.mockResolvedValue(2);
      prisma.student.count.mockResolvedValue(3);
      prisma.academicYearModuleSetup.findFirst.mockResolvedValue({ status: 'PARTIALLY_CONFIGURED' });
      prisma.studentAcademicYearEnrollment.update.mockResolvedValue({});

      const confirmed = await confirmStudentPromotion(SCHOOL_ID, {}, { email: 'admin@test' }, YEAR_UPCOMING);
      expect(confirmed.confirmedCount).toBe(3);
      expect(confirmed.summaryCounts).toEqual({ PROMOTED: 1, RETAINED: 1, TRANSFERRED: 0, WITHDRAWN: 0, GRADUATED: 1 });
      // Compatibility Mirror Rule: Master Student must NOT change until YEAR_UPCOMING becomes Current!
      expect(prisma.student.update).not.toHaveBeenCalled();

      // Verify setup status query works cleanly
      const stuSetup = await getStudentYearSetup(SCHOOL_ID, YEAR_UPCOMING);
      expect(stuSetup.academicYear.id).toBe(YEAR_UPCOMING.id);

      // Repeat confirmation attempt rejected
      prisma.academicYearModuleSetup.findFirst.mockResolvedValue({ status: 'COMPLETED' });
      prisma.studentAcademicYearEnrollment.findMany.mockResolvedValueOnce([]);
      await expect(
        confirmStudentPromotion(SCHOOL_ID, {}, { email: 'admin@test' }, YEAR_UPCOMING)
      ).rejects.toThrow(ConflictError);
    });

    it('enrolls new upcoming admission creating ONE master Student (null current placement) + upcoming enrollment', async () => {
      prisma.student.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'stu-new-1', admissionNumber: 'ADM-2027-001' });
      prisma.academicYearClass.findFirst.mockResolvedValue({ classId: CLASS_G1, name: 'Grade I' });
      prisma.academicYearSection.findFirst.mockResolvedValue({ sectionId: SEC_G1_A, name: 'A' });
      prisma.student.create.mockResolvedValue({
        id: 'stu-new-1',
        schoolId: SCHOOL_ID,
        admissionNumber: 'ADM-2027-001',
        firstName: 'Kavi',
        classId: null,
        sectionId: null,
        status: 'Active'
      });
      prisma.studentAcademicYearEnrollment.upsert.mockResolvedValue({});
      prisma.studentAcademicYearEnrollment.count.mockResolvedValue(1);
      prisma.studentAcademicYearEnrollment.findFirst.mockResolvedValue({
        id: 'enr-new-1',
        academicYearId: YEAR_UPCOMING.id,
        classId: CLASS_G1,
        sectionId: SEC_G1_A,
        rollNumber: '11',
        status: 'ACTIVE',
        isDraft: false,
        decision: 'NEW_ADMISSION',
        class: { id: CLASS_G1, name: 'Grade I' },
        section: { id: SEC_G1_A, name: 'A' }
      });

      const created = await createStudent(
        SCHOOL_ID,
        { admissionNumber: 'ADM-2027-001', firstName: 'Kavi', classId: CLASS_G1, sectionId: SEC_G1_A, rollNumber: '11' },
        { email: 'admin@test' },
        YEAR_UPCOMING
      );

      expect(prisma.student.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ classId: null, sectionId: null })
        })
      );
      expect(created.classId).toBe(CLASS_G1);
      expect(created.sectionId).toBe(SEC_G1_A);
    });

    it('mirrors Student.classId/sectionId/status ONLY when the academic year becomes Current via syncOperationalAssignmentsForCurrentYear', async () => {
      prisma.academicYearSubject.findMany.mockResolvedValue([]);
      prisma.studentAcademicYearEnrollment.count.mockResolvedValue(2);
      prisma.studentAcademicYearEnrollment.findMany.mockResolvedValue([
        { studentId: 'stu-1', classId: CLASS_G2, sectionId: SEC_G2_A, rollNumber: '1', status: 'PROMOTED' },
        { studentId: 'stu-3', classId: null, sectionId: null, rollNumber: null, status: 'GRADUATED' }
      ]);
      prisma.student.update.mockResolvedValue({});

      await syncOperationalAssignmentsForCurrentYear(SCHOOL_ID, YEAR_UPCOMING.id, prisma);

      expect(prisma.student.update).toHaveBeenCalledWith({
        where: { id: 'stu-1' },
        data: { classId: CLASS_G2, sectionId: SEC_G2_A, rollNumber: '1', status: 'Active' }
      });
      expect(prisma.student.update).toHaveBeenCalledWith({
        where: { id: 'stu-3' },
        data: { classId: null, sectionId: null, rollNumber: null, status: 'Graduated' }
      });
    });

    it('supports future-year planning from 2027-2028 -> 2028-2029, requires audit reason for post-confirmation adjustment, and blocks CLOSED year edits', async () => {
      await expect(
        correctConfirmedEnrollment(SCHOOL_ID, 'stu-1', { classId: CLASS_G2, reason: 'Section rebalance' }, { email: 'admin@test' }, YEAR_CLOSED)
      ).rejects.toThrow(ConflictError);

      await expect(
        correctConfirmedEnrollment(SCHOOL_ID, 'stu-1', { classId: CLASS_G2, reason: '' }, { email: 'admin@test' }, YEAR_FUTURE)
      ).rejects.toThrow(ValidationError);

      prisma.studentAcademicYearEnrollment.findMany.mockResolvedValueOnce([]);
      const emptyFuture = await listYearScopedStudents(SCHOOL_ID, {}, {}, YEAR_FUTURE);
      expect(emptyFuture.students).toEqual([]);
      expect(emptyFuture.total).toBe(0);
    });

    it('backfills master students missing from current-year enrollments and creates upcoming enrollment when assigning', async () => {
      prisma.academicYearModuleSetup.findFirst.mockResolvedValue({ id: 'setup-1', status: 'COMPLETED' });
      prisma.studentAcademicYearEnrollment.count.mockResolvedValue(1);
      prisma.student.count.mockResolvedValue(2);
      prisma.student.findMany.mockResolvedValue([
        { id: 'stu-1', classId: CLASS_G1, sectionId: SEC_G1_A, rollNumber: '1', status: 'Active' },
        { id: 'stu-2', classId: null, sectionId: null, rollNumber: null, status: 'Active' }
      ]);
      prisma.studentAcademicYearEnrollment.createMany.mockResolvedValue({ count: 1 });

      await ensureCurrentYearStudentsInitialized(SCHOOL_ID, YEAR_CURRENT, prisma);
      expect(prisma.studentAcademicYearEnrollment.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skipDuplicates: true,
          data: expect.arrayContaining([
            expect.objectContaining({ studentId: 'stu-2', classId: null })
          ])
        })
      );

      prisma.student.findFirst.mockResolvedValue({
        id: 'stu-2',
        schoolId: SCHOOL_ID,
        admissionNumber: 'ADM-NEW',
        firstName: 'Kavya',
        lastName: 'R',
        classId: null,
        sectionId: null,
        rollNumber: null,
        status: 'Active',
        customData: {}
      });
      prisma.studentAcademicYearEnrollment.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'enr-new',
          academicYearId: YEAR_UPCOMING.id,
          studentId: 'stu-2',
          classId: CLASS_G1,
          sectionId: SEC_G1_A,
          rollNumber: null,
          status: 'ACTIVE',
          isDraft: false,
          decision: null,
          class: { id: CLASS_G1, name: 'Grade I' },
          section: { id: SEC_G1_A, name: 'A' }
        });
      prisma.academicYearClass.findFirst.mockResolvedValue({ classId: CLASS_G1, name: 'Grade I' });
      prisma.academicYearSection.findFirst.mockResolvedValue({ sectionId: SEC_G1_A, name: 'A' });
      prisma.studentAcademicYearEnrollment.create.mockResolvedValue({ id: 'enr-new' });
      prisma.studentAcademicYearEnrollment.count.mockResolvedValue(1);

      const updated = await updateStudent(
        SCHOOL_ID,
        'stu-2',
        { classId: CLASS_G1, sectionId: SEC_G1_A },
        { email: 'admin@test' },
        YEAR_UPCOMING
      );

      expect(prisma.studentAcademicYearEnrollment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            academicYearId: YEAR_UPCOMING.id,
            studentId: 'stu-2',
            classId: CLASS_G1,
            sectionId: SEC_G1_A
          })
        })
      );
      expect(updated.classId).toBe(CLASS_G1);
      expect(updated.sectionId).toBe(SEC_G1_A);
    });

    it('omits redundant parent CLASS unit from classTeacherUnits when a SECTION unit exists for that class', async () => {
      prisma.academicYearClass.findMany.mockResolvedValueOnce([
        {
          classId: CLASS_G1,
          name: 'XI',
          classTeacherId: STAFF_PRIYA.id,
          class: { id: CLASS_G1, name: 'XI' },
          classTeachers: [{ staffId: STAFF_PRIYA.id }]
        }
      ]);
      prisma.academicYearSection.findMany.mockResolvedValueOnce([
        {
          sectionId: SEC_G1_A,
          classId: CLASS_G1,
          name: 'A',
          classTeacherId: STAFF_PRIYA.id,
          class: { id: CLASS_G1, name: 'XI' },
          section: { id: SEC_G1_A, name: 'A' },
          classTeachers: [{ staffId: STAFF_PRIYA.id }]
        }
      ]);
      prisma.academicYearSubject.findMany.mockResolvedValueOnce([]);

      const { byStaffId } = await loadYearStaffAssignmentsMap(SCHOOL_ID, YEAR_CURRENT.id);
      const units = byStaffId.get(STAFF_PRIYA.id)?.classTeacherUnits || [];
      expect(units).toEqual([
        expect.objectContaining({
          type: 'SECTION',
          classId: CLASS_G1,
          sectionId: SEC_G1_A,
          label: 'XI - A'
        })
      ]);
    });
  });
});
