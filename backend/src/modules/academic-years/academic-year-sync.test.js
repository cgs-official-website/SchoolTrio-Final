import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockTx } = vi.hoisted(() => ({
  mockTx: {
    academicYear: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn()
    },
    academicYearClass: {
      findMany: vi.fn()
    },
    academicYearSubject: {
      findMany: vi.fn()
    },
    sectionClassTeacher: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn()
    },
    section: {
      updateMany: vi.fn(),
      update: vi.fn()
    },
    class: {
      updateMany: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn()
    },
    staffAcademicYear: {
      findMany: vi.fn()
    },
    staffProfile: {
      findMany: vi.fn(),
      update: vi.fn()
    },
    studentAcademicYearEnrollment: {
      count: vi.fn(),
      findMany: vi.fn()
    }
  }
}));

vi.mock('../../database/prisma.client.js', () => ({
  prisma: mockTx
}));

import { syncCurrentFromSetting } from './academic-year.service.js';
import {
  syncOperationalAssignmentsForCurrentYear,
  syncClassModuleSetupState,
  syncSubjectModuleSetupState,
  MODULE_KEYS
} from './year-setup.helper.js';
import { enforceUniqueCriteria } from '../../database/tenant-extension.js';

const SCHOOL_ID = '11111111-1111-4111-8111-111111111111';

describe('academic-year sync optimizations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('syncCurrentFromSetting returns early without heavy operational sync when year is already active and current', async () => {
    const activeYear = {
      id: '22222222-2222-4222-8222-222222222222',
      schoolId: SCHOOL_ID,
      label: '2026-2027',
      status: 'ACTIVE',
      isCurrent: true,
      closedAt: null
    };
    mockTx.academicYear.findFirst.mockResolvedValueOnce(activeYear);

    const result = await syncCurrentFromSetting(SCHOOL_ID, '2026-2027', mockTx);

    expect(result).toEqual(activeYear);
    expect(mockTx.academicYear.updateMany).not.toHaveBeenCalled();
    expect(mockTx.academicYear.update).not.toHaveBeenCalled();
    expect(mockTx.academicYearClass.findMany).not.toHaveBeenCalled();
  });

  it('syncCurrentFromSetting switches current year when target year is not yet current', async () => {
    const nextYear = {
      id: '33333333-3333-4333-8333-333333333333',
      schoolId: SCHOOL_ID,
      label: '2027-2028',
      status: 'UPCOMING',
      isCurrent: false,
      closedAt: null
    };
    const updatedYear = { ...nextYear, status: 'ACTIVE', isCurrent: true };
    mockTx.academicYear.findFirst.mockResolvedValueOnce(nextYear);
    mockTx.academicYear.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.academicYear.update.mockResolvedValueOnce(updatedYear);
    mockTx.academicYearClass.findMany.mockResolvedValueOnce([]);
    mockTx.academicYearSubject.findMany.mockResolvedValueOnce([]);
    mockTx.staffAcademicYear.findMany.mockResolvedValueOnce([]);
    mockTx.studentAcademicYearEnrollment.count.mockResolvedValueOnce(0);

    const result = await syncCurrentFromSetting(SCHOOL_ID, '2027-2028', mockTx);

    expect(result).toEqual(updatedYear);
    expect(mockTx.academicYear.updateMany).toHaveBeenCalledTimes(1);
    expect(mockTx.academicYear.update).toHaveBeenCalledTimes(1);
  });

  it('syncOperationalAssignmentsForCurrentYear updates staff assignments and designation in one pass per changed staff', async () => {
    mockTx.academicYearClass.findMany.mockResolvedValueOnce([
      {
        classId: 'cls-1',
        name: 'Class I',
        categoryId: null,
        gradeLevel: 1,
        classTeacherId: 'stf-1',
        classTeachers: [{ staffId: 'stf-1' }],
        sections: [
          {
            sectionId: 'sec-1',
            name: 'A',
            classTeacherId: 'stf-1',
            classTeachers: [{ staffId: 'stf-1' }]
          }
        ]
      }
    ]);
    mockTx.academicYearSubject.findMany.mockResolvedValueOnce([
      {
        subjectId: 'sub-1',
        teachers: [{ staffId: 'stf-1' }]
      }
    ]);
    mockTx.staffAcademicYear.findMany.mockResolvedValueOnce([
      { staffProfileId: 'stf-1', designation: 'Senior Teacher' },
      { staffProfileId: 'stf-2', designation: 'Coach' }
    ]);
    mockTx.staffProfile.findMany.mockResolvedValueOnce([
      { id: 'stf-1', assignedClassId: null, designation: 'Teacher', customData: {} },
      {
        id: 'stf-2',
        assignedClassId: null,
        designation: 'Coach',
        customData: { assignments: { assignedClassId: null, assignedSectionIds: [], assignedSubjectIds: [] } }
      }
    ]);
    mockTx.sectionClassTeacher.findMany.mockResolvedValueOnce([
      { staffId: 'stf-1', sectionId: 'sec-1', section: { id: 'sec-1', classId: 'cls-1' } }
    ]);
    mockTx.class.findMany.mockResolvedValueOnce([]);
    mockTx.studentAcademicYearEnrollment.count.mockResolvedValueOnce(0);

    await syncOperationalAssignmentsForCurrentYear(SCHOOL_ID, 'year-2027', mockTx);

    expect(mockTx.staffProfile.update).toHaveBeenCalledTimes(1);
    expect(mockTx.staffProfile.update).toHaveBeenCalledWith({
      where: { id: 'stf-1' },
      data: {
        assignedClassId: 'cls-1',
        designation: 'Senior Teacher',
        customData: {
          assignments: {
            assignedClassId: 'sec-1',
            assignedSectionIds: ['sec-1'],
            assignedSubjectIds: ['sub-1']
          }
        }
      }
    });
  });

  it('syncClassModuleSetupState and syncSubjectModuleSetupState update via schoolId_academicYearId_moduleKey without triggering schoolId_id rewrite', async () => {
    const setupUpdateCalls = [];
    const customTx = {
      academicYearClass: { findMany: vi.fn().mockResolvedValueOnce([{ id: 'yc-1', classTeachers: [], sections: [] }]) },
      academicYearSubject: { findMany: vi.fn().mockResolvedValueOnce([]) },
      academicYearModuleSetup: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ id: 'setup-1', status: 'COMPLETED' })
          .mockResolvedValueOnce({ id: 'setup-2', status: 'COMPLETED' }),
        update: vi.fn(async (args) => {
          const safeArgs = { ...args, where: { ...args.where } };
          enforceUniqueCriteria(safeArgs, SCHOOL_ID, 'AcademicYearModuleSetup');
          setupUpdateCalls.push(safeArgs.where);
          return { id: 'setup-updated', ...args.data };
        })
      }
    };

    await syncClassModuleSetupState(SCHOOL_ID, 'year-2026', customTx);
    await syncSubjectModuleSetupState(SCHOOL_ID, 'year-2026', customTx);

    expect(setupUpdateCalls).toEqual([
      {
        schoolId_academicYearId_moduleKey: {
          schoolId: SCHOOL_ID,
          academicYearId: 'year-2026',
          moduleKey: MODULE_KEYS.CLASSES
        }
      },
      {
        schoolId_academicYearId_moduleKey: {
          schoolId: SCHOOL_ID,
          academicYearId: 'year-2026',
          moduleKey: MODULE_KEYS.SUBJECTS
        }
      }
    ]);
    expect(setupUpdateCalls[0].schoolId_id).toBeUndefined();
    expect(setupUpdateCalls[1].schoolId_id).toBeUndefined();
  });
});
