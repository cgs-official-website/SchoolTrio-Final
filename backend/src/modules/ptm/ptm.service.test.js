import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as ptmService from './ptm.service.js';
import * as ptmRepository from './ptm.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { ConflictError, ForbiddenError, NotFoundError, TenantAccessError, ValidationError } from '../../utils/app-error.js';
import { PTM_STATUS } from './ptm.schema.js';

vi.mock('./ptm.repository.js');
vi.mock('../../database/prisma.client.js', () => {
  const txMock = {
    __isTx: true,
    schoolSetting: { findFirst: vi.fn().mockResolvedValue(null) },
    academicYear: { findMany: vi.fn().mockResolvedValue([]) }
  };
  return {
    prisma: {
      $transaction: vi.fn(async (cb) => cb(txMock)),
      schoolSetting: { findFirst: vi.fn().mockResolvedValue(null) },
      academicYear: { findMany: vi.fn().mockResolvedValue([]) }
    }
  };
});
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }
}));

describe('PTM Reschedule Request & Status Update Flow', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const appointmentId = '22222222-2222-4222-8222-222222222222';
  const studentId = '33333333-3333-4333-8333-333333333333';
  const teacherProfileId = '44444444-4444-4444-8444-444444444444';
  const parentUserId = '55555555-5555-4555-8555-555555555555';
  const teacherUserId = '66666666-6666-4666-8666-666666666666';

  const parentActor = { id: parentUserId, systemRole: SYSTEM_ROLES.PARENT, role: 'PARENT', name: 'Parent One' };
  const teacherActor = { id: teacherUserId, systemRole: SYSTEM_ROLES.TEACHER, role: 'TEACHER', name: 'Teacher One' };
  const adminActor = { id: 'admin-1', systemRole: SYSTEM_ROLES.SCHOOL_ADMIN, role: 'SCHOOL_ADMIN', name: 'Admin' };

  const baseAppointmentForStatus = {
    id: appointmentId,
    schoolId,
    studentId,
    teacherId: teacherProfileId,
    classId: '77777777-7777-4777-8777-777777777777',
    status: PTM_STATUS.CONFIRMED,
    notes: 'Discuss mid-term math progress',
    student: {
      classId: '77777777-7777-4777-8777-777777777777',
      sectionId: '88888888-8888-4888-8888-888888888888'
    }
  };

  const fullAppointmentDtoSource = {
    ...baseAppointmentForStatus,
    date: '2026-12-20',
    timeSlot: '10:30',
    type: 'In-person',
    createdAt: new Date('2026-12-10T10:00:00Z'),
    updatedAt: new Date('2026-12-14T10:00:00Z'),
    student: {
      id: studentId,
      firstName: 'Aarav',
      lastName: 'Sharma',
      admissionNumber: 'ADM01',
      parents: [{ parent: { id: 'p-1', name: 'Parent One', phone: '9999999999', email: 'p@test.com' } }]
    },
    teacher: { id: teacherProfileId, name: 'Teacher One', email: 't@test.com', phone: '8888888888', designation: 'TGT' },
    class: { id: baseAppointmentForStatus.classId, name: '10' }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    ptmRepository.findAppointmentForStatusUpdate.mockResolvedValue(baseAppointmentForStatus);
    ptmRepository.findAuthorizedStudentIdsForParent.mockResolvedValue([studentId]);
    ptmRepository.findStaffProfileByUserId.mockResolvedValue({
      id: teacherProfileId,
      schoolId,
      userId: teacherUserId,
      status: 'Active',
      assignedClassId: baseAppointmentForStatus.classId,
      user: { isActive: true },
      headedClasses: [],
      headedSections: [],
      sectionClassTeacherLinks: []
    });
  });

  it('requires tenant context', async () => {
    await expect(
      ptmService.updatePtmStatus(null, appointmentId, { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'Busy' }, parentActor)
    ).rejects.toThrow(TenantAccessError);
  });

  it('allows parent to request reschedule with reason without interactive $transaction and preserves notes', async () => {
    ptmRepository.updateAppointment.mockResolvedValue({
      ...fullAppointmentDtoSource,
      status: PTM_STATUS.RESCHEDULE_REQUESTED,
      notes: 'Discuss mid-term math progress\nParent reschedule request: Traveling on Friday, prefer Monday 4 PM'
    });

    const result = await ptmService.updatePtmStatus(
      schoolId,
      appointmentId,
      { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: '  Traveling on Friday, prefer Monday 4 PM  ' },
      parentActor
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(ptmRepository.findAppointmentForStatusUpdate).toHaveBeenCalledWith(schoolId, appointmentId);
    expect(ptmRepository.findAuthorizedStudentIdsForParent).toHaveBeenCalledWith(schoolId, parentUserId);
    expect(ptmRepository.updateAppointment).toHaveBeenCalledWith(
      schoolId,
      appointmentId,
      {
        status: PTM_STATUS.RESCHEDULE_REQUESTED,
        notes: 'Discuss mid-term math progress\nParent reschedule request: Traveling on Friday, prefer Monday 4 PM',
        expectedStatus: PTM_STATUS.CONFIRMED
      }
    );
    expect(result.status).toBe(PTM_STATUS.RESCHEDULE_REQUESTED);
  });

  it('blocks parent from cancelling via updatePtmStatus or cancelPtm (403 Forbidden)', async () => {
    await expect(
      ptmService.updatePtmStatus(schoolId, appointmentId, { status: PTM_STATUS.CANCELLED }, parentActor)
    ).rejects.toThrow(ForbiddenError);

    await expect(
      ptmService.cancelPtm(schoolId, appointmentId, parentActor)
    ).rejects.toThrow('Parents can only request a reschedule');
  });

  it('rejects parent reschedule request when reason is missing or shorter than 3 chars', async () => {
    await expect(
      ptmService.updatePtmStatus(schoolId, appointmentId, { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: '  ' }, parentActor)
    ).rejects.toThrow(ValidationError);

    await expect(
      ptmService.updatePtmStatus(schoolId, appointmentId, { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'no' }, parentActor)
    ).rejects.toThrow('Please enter a reason for the reschedule request');
  });

  it('rejects parent attempting to update another child appointment', async () => {
    ptmRepository.findAuthorizedStudentIdsForParent.mockResolvedValue(['99999999-9999-4999-8999-999999999999']);

    await expect(
      ptmService.updatePtmStatus(schoolId, appointmentId, { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'Please move slot' }, parentActor)
    ).rejects.toThrow(NotFoundError);
  });

  it('rejects teacher or admin setting Reschedule Requested status', async () => {
    await expect(
      ptmService.updatePtmStatus(schoolId, appointmentId, { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'Test' }, teacherActor)
    ).rejects.toThrow(ForbiddenError);

    await expect(
      ptmService.updatePtmStatus(schoolId, appointmentId, { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'Test' }, adminActor)
    ).rejects.toThrow('Only a parent can request a reschedule');
  });

  it('allows teacher to Keep Original (Confirmed) or Cancel Meeting (Cancelled) from Reschedule Requested', async () => {
    ptmRepository.findAppointmentForStatusUpdate.mockResolvedValue({
      ...baseAppointmentForStatus,
      status: PTM_STATUS.RESCHEDULE_REQUESTED
    });
    ptmRepository.updateAppointment.mockResolvedValue({
      ...fullAppointmentDtoSource,
      status: PTM_STATUS.CONFIRMED
    });

    const kept = await ptmService.updatePtmStatus(
      schoolId,
      appointmentId,
      { status: PTM_STATUS.CONFIRMED },
      teacherActor
    );
    expect(kept.status).toBe(PTM_STATUS.CONFIRMED);

    ptmRepository.updateAppointment.mockResolvedValue({
      ...fullAppointmentDtoSource,
      status: PTM_STATUS.CANCELLED
    });

    const cancelled = await ptmService.updatePtmStatus(
      schoolId,
      appointmentId,
      { status: PTM_STATUS.CANCELLED },
      teacherActor
    );
    expect(cancelled.status).toBe(PTM_STATUS.CANCELLED);
  });

  it('maps P2025 concurrent status change to ConflictError instead of 500', async () => {
    const p2025 = Object.assign(new Error('Record to update not found'), { code: 'P2025' });
    ptmRepository.updateAppointment.mockRejectedValue(p2025);

    await expect(
      ptmService.updatePtmStatus(
        schoolId,
        appointmentId,
        { status: PTM_STATUS.RESCHEDULE_REQUESTED, notes: 'Need next week' },
        parentActor
      )
    ).rejects.toThrow(ConflictError);
  });

  describe('createPtm (teacher booking transaction optimization)', () => {
    beforeEach(() => {
      ptmRepository.findStudentScopeById.mockResolvedValue({
        id: studentId,
        classId: baseAppointmentForStatus.classId,
        sectionId: baseAppointmentForStatus.student.sectionId
      });
      ptmRepository.lockTeacherAndStudentForBooking.mockResolvedValue(undefined);
      ptmRepository.checkAppointmentConflicts.mockResolvedValue({
        teacherConflict: false,
        studentConflict: false
      });
      ptmRepository.createAppointment.mockResolvedValue(fullAppointmentDtoSource);
    });

    it('performs student and teacher lookups outside $transaction and runs only lock + conflict + create inside $transaction', async () => {
      const result = await ptmService.createPtm(
        schoolId,
        {
          studentId,
          date: '2026-12-20',
          timeSlot: '10:30',
          type: 'In-person',
          notes: 'Discuss progress'
        },
        teacherActor
      );

      expect(result.id).toBe(appointmentId);
      expect(ptmRepository.findStudentScopeById).toHaveBeenCalledWith(schoolId, studentId);
      expect(ptmRepository.findStaffProfileByUserId).toHaveBeenCalledWith(schoolId, teacherUserId, expect.anything());
      // Teacher lookup ran without tx before $transaction started
      const staffTxArg = ptmRepository.findStaffProfileByUserId.mock.calls[0][2];
      expect(staffTxArg?.__isTx).not.toBe(true);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(ptmRepository.lockTeacherAndStudentForBooking).toHaveBeenCalledWith(
        schoolId,
        teacherProfileId,
        studentId,
        expect.objectContaining({ __isTx: true })
      );
      expect(ptmRepository.checkAppointmentConflicts).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ teacherId: teacherProfileId, studentId, date: '2026-12-20', timeSlot: '10:30' }),
        expect.objectContaining({ __isTx: true })
      );
      expect(ptmRepository.createAppointment).toHaveBeenCalledWith(
        expect.objectContaining({ schoolId, studentId, teacherId: teacherProfileId }),
        expect.objectContaining({ __isTx: true })
      );
    });

    it('rejects double-booking inside transaction with ConflictError', async () => {
      ptmRepository.checkAppointmentConflicts.mockResolvedValue({
        teacherConflict: true,
        studentConflict: false
      });

      await expect(
        ptmService.createPtm(
          schoolId,
          { studentId, date: '2026-12-20', timeSlot: '10:30' },
          teacherActor
        )
      ).rejects.toThrow(ConflictError);

      expect(ptmRepository.createAppointment).not.toHaveBeenCalled();
    });
  });
});
