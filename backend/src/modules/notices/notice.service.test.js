import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as noticeService from './notice.service.js';
import * as noticeRepository from './notice.repository.js';
import { getTeacherAssignments } from '../classes/class.service.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { ForbiddenError, ValidationError } from '../../utils/app-error.js';

vi.mock('./notice.repository.js');
vi.mock('../classes/class.service.js', () => ({
  getTeacherAssignments: vi.fn()
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));

describe('Noticeboard Read Receipts - Multi-Student Parent Account (BUG-01)', () => {
  const schoolId = '11111111-1111-1111-1111-111111111111';
  const parentUserId = '22222222-2222-2222-2222-222222222222';
  const balaStudentId = '33333333-3333-3333-3333-333333333333';
  const nishaStudentId = '44444444-4444-4444-4444-444444444444';
  const unrelatedStudentId = '55555555-5555-5555-5555-555555555555';
  const class10Id = '66666666-6666-6666-6666-666666666666';
  const class8Id = '77777777-7777-7777-7777-777777777777';
  const noticeGlobalId = '88888888-8888-8888-8888-888888888888';
  const noticeClass10Id = '99999999-9999-9999-9999-999999999999';

  const mockParentProfileWithBothChildren = {
    id: 'parent-profile-1',
    schoolId,
    userId: parentUserId,
    name: 'Arun A',
    children: [
      {
        id: 'link-1',
        relationship: 'Father',
        student: {
          id: balaStudentId,
          firstName: 'Bala',
          lastName: 'A',
          classId: class10Id,
          status: 'Active'
        }
      },
      {
        id: 'link-2',
        relationship: 'Father',
        student: {
          id: nishaStudentId,
          firstName: 'Nisha',
          lastName: 'A',
          classId: class8Id,
          status: 'Active'
        }
      }
    ]
  };

  const mockSingleChildParentProfile = {
    id: 'parent-profile-single',
    schoolId,
    userId: 'single-parent-uuid',
    name: 'Suresh K',
    children: [
      {
        id: 'link-single',
        relationship: 'Father',
        student: {
          id: balaStudentId,
          firstName: 'Bala',
          lastName: 'A',
          classId: class10Id,
          status: 'Active'
        }
      }
    ]
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1 & 2 & 3: Global notice eligible for both Bala A and Nisha A records receipts for both children', async () => {
    const globalNotice = {
      id: noticeGlobalId,
      schoolId,
      title: 'Annual Sports Day',
      content: 'Sports day announcement',
      type: 'global',
      audience: 'parents',
      viewedBy: []
    };

    noticeRepository.findNoticeById.mockResolvedValue(globalNotice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId, nishaStudentId],
      classIds: [class10Id, class8Id]
    });
    noticeRepository.findParentWithLinkedStudents.mockResolvedValue(mockParentProfileWithBothChildren);
    noticeRepository.recordNoticeView.mockImplementation(async (sId, nId, viewers) => {
      return {
        notice: {
          ...globalNotice,
          viewedBy: viewers
        },
        alreadyViewed: false
      };
    });

    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: parentUserId, name: 'Arun A' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id },
      { id: nishaStudentId, firstName: 'Nisha', lastName: 'A', classId: class8Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    const response = await noticeService.recordNoticeView(schoolId, noticeGlobalId, actor);

    expect(noticeRepository.recordNoticeView).toHaveBeenCalledTimes(1);
    const recordedViewers = noticeRepository.recordNoticeView.mock.calls[0][2];
    expect(recordedViewers).toHaveLength(2);

    expect(recordedViewers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uid: parentUserId,
          studentId: balaStudentId,
          studentName: 'Bala A',
          name: 'Arun A (Bala A)',
          role: 'parent',
          classId: class10Id
        }),
        expect.objectContaining({
          uid: parentUserId,
          studentId: nishaStudentId,
          studentName: 'Nisha A',
          name: 'Arun A (Nisha A)',
          role: 'parent',
          classId: class8Id
        })
      ])
    );

    expect(response.notice.viewedBy).toHaveLength(2);
    expect(response.alreadyViewed).toBe(false);
  });

  it('4 & 5 & 6 & 7: Admin receipt query receives all student receipts and does not deduplicate across distinct students', async () => {
    const noticeWithMultipleReceipts = {
      id: noticeGlobalId,
      schoolId,
      title: 'School Picnic',
      content: 'Details here',
      type: 'global',
      audience: 'all',
      viewedBy: [
        {
          uid: parentUserId,
          studentId: balaStudentId,
          studentName: 'Bala A',
          name: 'Arun A (Bala A)',
          role: 'parent',
          classId: class10Id,
          viewedAt: '2026-10-09T10:00:00.000Z'
        },
        {
          uid: parentUserId,
          studentId: nishaStudentId,
          studentName: 'Nisha A',
          name: 'Arun A (Nisha A)',
          role: 'parent',
          classId: class8Id,
          viewedAt: '2026-10-09T10:00:00.000Z'
        }
      ]
    };

    noticeRepository.findNoticesList.mockResolvedValue({
      notices: [noticeWithMultipleReceipts],
      total: 1
    });
    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: parentUserId, name: 'Arun A' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id },
      { id: nishaStudentId, firstName: 'Nisha', lastName: 'A', classId: class8Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const adminActor = {
      userId: 'admin-1',
      systemRole: SYSTEM_ROLES.SCHOOL_ADMIN
    };

    const result = await noticeService.listNotices(schoolId, { limit: 10 }, adminActor);
    const notice = result.notices[0];

    expect(notice.viewedBy).toHaveLength(2);
    expect(notice.viewedBy[0].name).toContain('Bala A');
    expect(notice.viewedBy[1].name).toContain('Nisha A');
  });

  it('8: Repeated reads by parent remain idempotent and do not duplicate receipts', async () => {
    const existingViewers = [
      {
        uid: parentUserId,
        studentId: balaStudentId,
        studentName: 'Bala A',
        name: 'Arun A (Bala A)',
        role: 'parent',
        classId: class10Id,
        viewedAt: '2026-10-09T10:00:00.000Z'
      },
      {
        uid: parentUserId,
        studentId: nishaStudentId,
        studentName: 'Nisha A',
        name: 'Arun A (Nisha A)',
        role: 'parent',
        classId: class8Id,
        viewedAt: '2026-10-09T10:00:00.000Z'
      }
    ];

    const notice = {
      id: noticeGlobalId,
      schoolId,
      title: 'Fee Reminder',
      content: 'Content',
      type: 'global',
      audience: 'parents',
      viewedBy: existingViewers
    };

    noticeRepository.findNoticeById.mockResolvedValue(notice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId, nishaStudentId],
      classIds: [class10Id, class8Id]
    });
    noticeRepository.findParentWithLinkedStudents.mockResolvedValue(mockParentProfileWithBothChildren);
    noticeRepository.recordNoticeView.mockResolvedValue({
      notice,
      alreadyViewed: true
    });
    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: parentUserId, name: 'Arun A' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id },
      { id: nishaStudentId, firstName: 'Nisha', lastName: 'A', classId: class8Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    const response = await noticeService.recordNoticeView(schoolId, noticeGlobalId, actor);
    expect(response.alreadyViewed).toBe(true);
    expect(response.notice.viewedBy).toHaveLength(2);
  });

  it('9 & 10: Class-specific notice for Class 10 includes Bala A but excludes Nisha A who is in Class 8', async () => {
    const class10Notice = {
      id: noticeClass10Id,
      schoolId,
      title: 'Grade 10 Math Test',
      content: 'Bring calculators',
      type: 'class',
      classId: class10Id,
      audience: 'all',
      viewedBy: []
    };

    noticeRepository.findNoticeById.mockResolvedValue(class10Notice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId, nishaStudentId],
      classIds: [class10Id, class8Id]
    });
    noticeRepository.findParentWithLinkedStudents.mockResolvedValue(mockParentProfileWithBothChildren);
    noticeRepository.recordNoticeView.mockImplementation(async (sId, nId, viewers) => {
      return {
        notice: {
          ...class10Notice,
          viewedBy: viewers
        },
        alreadyViewed: false
      };
    });
    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: parentUserId, name: 'Arun A' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    const response = await noticeService.recordNoticeView(schoolId, noticeClass10Id, actor);

    const recordedViewers = noticeRepository.recordNoticeView.mock.calls[0][2];
    expect(recordedViewers).toHaveLength(1);
    expect(recordedViewers[0].studentId).toBe(balaStudentId);
    expect(recordedViewers[0].name).toBe('Arun A (Bala A)');
    expect(recordedViewers[0].classId).toBe(class10Id);
  });

  it('11: Unauthorized parent whose children are not in targeted class cannot access or view the notice', async () => {
    const otherClassNotice = {
      id: 'notice-class-12',
      schoolId,
      title: 'Grade 12 Physics Lab',
      content: 'Details',
      type: 'class',
      classId: 'class-12-uuid',
      audience: 'parents',
      viewedBy: []
    };

    noticeRepository.findNoticeById.mockResolvedValue(otherClassNotice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId, nishaStudentId],
      classIds: [class10Id, class8Id]
    });

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    await expect(noticeService.recordNoticeView(schoolId, 'notice-class-12', actor)).rejects.toThrow('Notice');
  });

  it('12: Cross-tenant notice access is rejected', async () => {
    const differentSchoolId = '99999999-0000-0000-0000-000000000000';
    noticeRepository.findNoticeById.mockResolvedValue(null);

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    await expect(noticeService.recordNoticeView(differentSchoolId, noticeGlobalId, actor)).rejects.toThrow('Notice');
  });

  it('13: Single-student parent behavior remains consistent and unaffected', async () => {
    const globalNotice = {
      id: noticeGlobalId,
      schoolId,
      title: 'Holiday Announcement',
      content: 'School closed tomorrow',
      type: 'global',
      audience: 'all',
      viewedBy: []
    };

    noticeRepository.findNoticeById.mockResolvedValue(globalNotice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId],
      classIds: [class10Id]
    });
    noticeRepository.findParentWithLinkedStudents.mockResolvedValue(mockSingleChildParentProfile);
    noticeRepository.recordNoticeView.mockImplementation(async (sId, nId, viewers) => {
      return {
        notice: {
          ...globalNotice,
          viewedBy: viewers
        },
        alreadyViewed: false
      };
    });
    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: 'single-parent-uuid', name: 'Suresh K' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const actor = {
      userId: 'single-parent-uuid',
      systemRole: SYSTEM_ROLES.PARENT
    };

    const response = await noticeService.recordNoticeView(schoolId, noticeGlobalId, actor);
    const recordedViewers = noticeRepository.recordNoticeView.mock.calls[0][2];

    expect(recordedViewers).toHaveLength(1);
    expect(recordedViewers[0].studentId).toBe(balaStudentId);
    expect(recordedViewers[0].name).toBe('Suresh K (Bala A)');
  });

  it('14 & 15: Specific parents audience targeting accurately includes only targeted child', async () => {
    const specificNotice = {
      id: 'specific-notice-uuid',
      schoolId,
      title: 'Remedial Class',
      content: 'Bala needs extra attention',
      type: 'global',
      audience: 'specific_parents',
      attachments: {
        targetStudentIds: [balaStudentId]
      },
      viewedBy: []
    };

    noticeRepository.findNoticeById.mockResolvedValue(specificNotice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId, nishaStudentId],
      classIds: [class10Id, class8Id]
    });
    noticeRepository.findParentWithLinkedStudents.mockResolvedValue(mockParentProfileWithBothChildren);
    noticeRepository.recordNoticeView.mockImplementation(async (sId, nId, viewers) => {
      return {
        notice: {
          ...specificNotice,
          viewedBy: viewers
        },
        alreadyViewed: false
      };
    });
    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: parentUserId, name: 'Arun A' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    const response = await noticeService.recordNoticeView(schoolId, 'specific-notice-uuid', actor);
    const recordedViewers = noticeRepository.recordNoticeView.mock.calls[0][2];

    expect(recordedViewers).toHaveLength(1);
    expect(recordedViewers[0].studentId).toBe(balaStudentId);
    expect(recordedViewers[0].name).toBe('Arun A (Bala A)');
  });

  it('16 (SB-2026-1005-04): Does not duplicate student name in brackets when parent name matches student name', async () => {
    const parentProfileWithMatchingName = {
      id: 'parent-profile-same-name',
      schoolId,
      userId: parentUserId,
      name: 'Bala A',
      children: [
        {
          id: 'link-1',
          relationship: 'Parent',
          student: {
            id: balaStudentId,
            firstName: 'Bala',
            lastName: 'A',
            classId: class10Id,
            status: 'Active'
          }
        },
        {
          id: 'link-2',
          relationship: 'Parent',
          student: {
            id: nishaStudentId,
            firstName: 'Nisha',
            lastName: 'A',
            classId: class8Id,
            status: 'Active'
          }
        }
      ]
    };

    const globalNotice = {
      id: noticeGlobalId,
      schoolId,
      title: 'School Circular',
      content: 'General message',
      type: 'global',
      audience: 'parents',
      viewedBy: []
    };

    noticeRepository.findNoticeById.mockResolvedValue(globalNotice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId, nishaStudentId],
      classIds: [class10Id, class8Id]
    });
    noticeRepository.findParentWithLinkedStudents.mockResolvedValue(parentProfileWithMatchingName);
    noticeRepository.recordNoticeView.mockImplementation(async (sId, nId, viewers) => {
      return {
        notice: {
          ...globalNotice,
          viewedBy: viewers
        },
        alreadyViewed: false
      };
    });

    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: parentUserId, name: 'Bala A' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id },
      { id: nishaStudentId, firstName: 'Nisha', lastName: 'A', classId: class8Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    const response = await noticeService.recordNoticeView(schoolId, noticeGlobalId, actor);
    const recordedViewers = noticeRepository.recordNoticeView.mock.calls[0][2];

    expect(recordedViewers).toHaveLength(2);
    // Bala A should NOT be 'Bala A (Bala A)'
    const balaReceipt = recordedViewers.find((v) => v.studentId === balaStudentId);
    expect(balaReceipt.name).toBe('Bala A');
    expect(balaReceipt.studentName).toBe('Bala A');

    // Nisha A should be 'Bala A (Nisha A)' in global admin context
    const nishaReceipt = recordedViewers.find((v) => v.studentId === nishaStudentId);
    expect(nishaReceipt.name).toBe('Bala A (Nisha A)');
    expect(nishaReceipt.studentName).toBe('Nisha A');
  });

  it('17 (Admin Popup Fix): batchEnrichNoticeViewers preserves studentName, parentName, and handles multi-student separate rows', async () => {
    const rawNotices = [
      {
        id: noticeGlobalId,
        schoolId,
        title: 'Sports Day Announcement',
        viewedBy: [
          {
            uid: parentUserId,
            studentId: balaStudentId,
            studentName: 'Bala A',
            parentName: 'Bala A',
            role: 'parent',
            classId: class10Id,
            viewedAt: '2026-10-09T10:00:00.000Z'
          },
          {
            uid: parentUserId,
            studentId: nishaStudentId,
            studentName: 'Nisha A',
            parentName: 'Bala A',
            role: 'parent',
            classId: class8Id,
            viewedAt: '2026-10-09T10:00:00.000Z'
          },
          {
            uid: 'staff-user-1',
            name: 'Sarah Connor',
            role: 'teacher',
            classId: class10Id,
            viewedAt: '2026-10-09T10:05:00.000Z'
          },
          {
            uid: 'student-user-1',
            name: 'David Miller',
            role: 'student',
            classId: class8Id,
            viewedAt: '2026-10-09T10:10:00.000Z'
          }
        ]
      }
    ];

    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      { id: balaStudentId, firstName: 'Bala', lastName: 'A', classId: class10Id },
      { id: nishaStudentId, firstName: 'Nisha', lastName: 'A', classId: class8Id }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const enriched = await noticeService.batchEnrichNoticeViewers(schoolId, rawNotices);
    const viewers = enriched[0].viewedBy;

    // 1. Two separate rows for siblings under the same parent
    expect(viewers).toHaveLength(4);

    // 2. Parent-linked receipt with parentName: Bala A, studentName: Nisha A
    const nishaReceipt = viewers.find((v) => v.studentId === nishaStudentId);
    expect(nishaReceipt).toBeDefined();
    expect(nishaReceipt.studentName).toBe('Nisha A');
    expect(nishaReceipt.parentName).toBe('Bala A');

    // 3. Parent-linked receipt with parentName: Bala A, studentName: Bala A
    const balaReceipt = viewers.find((v) => v.studentId === balaStudentId);
    expect(balaReceipt).toBeDefined();
    expect(balaReceipt.studentName).toBe('Bala A');

    // 4. Staff receipt retains staff name
    const staffReceipt = viewers.find((v) => v.uid === 'staff-user-1');
    expect(staffReceipt.name).toBe('Sarah Connor');
    expect(staffReceipt.role).toBe('teacher');

    // 5. Student-owned receipt retains student name
    const studentReceipt = viewers.find((v) => v.uid === 'student-user-1');
    expect(studentReceipt.name).toBe('David Miller');
    expect(studentReceipt.role).toBe('student');

    // 6. Admin popup display resolver formula verification:
    // displayName = viewer.studentName || (viewer.role === 'parent' && viewer.name.match(/\(([^)]+)\)$/)?.[1]) || viewer.name || viewer.userName || 'Staff Member'
    const resolveAdminDisplayName = (viewer) => {
      return (
        viewer.studentName ||
        (viewer.role?.toLowerCase() === 'parent' && viewer.name?.match(/\(([^)]+)\)$/)?.[1]?.trim()) ||
        viewer.name ||
        viewer.userName ||
        'Staff Member'
      );
    };

    expect(resolveAdminDisplayName(nishaReceipt)).toBe('Nisha A');
    expect(resolveAdminDisplayName(balaReceipt)).toBe('Bala A');
    expect(resolveAdminDisplayName(staffReceipt)).toBe('Sarah Connor');
    expect(resolveAdminDisplayName(studentReceipt)).toBe('David Miller');

    // 7. Legacy fallback check without studentName
    const legacyParentReceipt = {
      role: 'parent',
      name: 'bala a (nisha a)'
    };
    expect(resolveAdminDisplayName(legacyParentReceipt)).toBe('nisha a');

    const legacySingleNameParentReceipt = {
      role: 'parent',
      name: 'Bala A'
    };
    expect(resolveAdminDisplayName(legacySingleNameParentReceipt)).toBe('Bala A');
  });

  it('18 (BUG-2026-10-09-02): Resolves section-aware labels Class 10-A, Class 10-B, and safe class-only fallbacks for siblings', async () => {
    const sectionAId = 'aaaa1111-aaaa-1111-aaaa-111111111111';
    const sectionBId = 'bbbb2222-bbbb-2222-bbbb-222222222222';

    const parentProfileWithSections = {
      id: 'parent-profile-sections',
      schoolId,
      userId: parentUserId,
      name: 'Arun A',
      children: [
        {
          id: 'link-1',
          relationship: 'Father',
          student: {
            id: balaStudentId,
            firstName: 'Bala',
            lastName: 'A',
            classId: class10Id,
            sectionId: sectionAId,
            status: 'Active',
            class: { id: class10Id, name: 'Class 10' },
            section: { id: sectionAId, name: 'A' }
          }
        },
        {
          id: 'link-2',
          relationship: 'Father',
          student: {
            id: nishaStudentId,
            firstName: 'Nisha',
            lastName: 'A',
            classId: class10Id,
            sectionId: sectionBId,
            status: 'Active',
            class: { id: class10Id, name: 'Class 10' },
            section: { id: sectionBId, name: 'B' }
          }
        }
      ]
    };

    const globalNotice = {
      id: noticeGlobalId,
      schoolId,
      title: 'School Announcement',
      content: 'General circular',
      type: 'global',
      audience: 'parents',
      viewedBy: []
    };

    noticeRepository.findNoticeById.mockResolvedValue(globalNotice);
    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: [balaStudentId, nishaStudentId],
      classIds: [class10Id]
    });
    noticeRepository.findParentWithLinkedStudents.mockResolvedValue(parentProfileWithSections);
    noticeRepository.recordNoticeView.mockImplementation(async (sId, nId, viewers) => {
      return {
        notice: {
          ...globalNotice,
          viewedBy: viewers
        },
        alreadyViewed: false
      };
    });

    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([
      { userId: parentUserId, name: 'Arun A' }
    ]);
    noticeRepository.findStudentsByUserIds.mockResolvedValue([
      {
        id: balaStudentId,
        firstName: 'Bala',
        lastName: 'A',
        classId: class10Id,
        sectionId: sectionAId,
        class: { id: class10Id, name: 'Class 10' },
        section: { id: sectionAId, name: 'A' }
      },
      {
        id: nishaStudentId,
        firstName: 'Nisha',
        lastName: 'A',
        classId: class10Id,
        sectionId: sectionBId,
        class: { id: class10Id, name: 'Class 10' },
        section: { id: sectionBId, name: 'B' }
      }
    ]);
    noticeRepository.findUsersByIds.mockResolvedValue([]);

    const actor = {
      userId: parentUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    const response = await noticeService.recordNoticeView(schoolId, noticeGlobalId, actor);
    const recordedViewers = noticeRepository.recordNoticeView.mock.calls[0][2];

    expect(recordedViewers).toHaveLength(2);

    // Bala A in Class 10, Section A
    const balaRecorded = recordedViewers.find((v) => v.studentId === balaStudentId);
    expect(balaRecorded.classId).toBe(class10Id);
    expect(balaRecorded.sectionId).toBe(sectionAId);
    expect(balaRecorded.className).toBe('Class 10');
    expect(balaRecorded.sectionName).toBe('A');

    // Nisha A in Class 10, Section B
    const nishaRecorded = recordedViewers.find((v) => v.studentId === nishaStudentId);
    expect(nishaRecorded.classId).toBe(class10Id);
    expect(nishaRecorded.sectionId).toBe(sectionBId);
    expect(nishaRecorded.className).toBe('Class 10');
    expect(nishaRecorded.sectionName).toBe('B');

    // Frontend label resolution verification logic
    const resolveClassLabel = (viewer, classesMap = {}, sectionsMap = {}) => {
      const className = (viewer.className || classesMap[viewer.classId] || '').trim();
      const sectionName = (viewer.sectionName || (viewer.sectionId ? sectionsMap[viewer.sectionId] : '') || '').trim();

      if (className && sectionName) {
        const cleanSec = sectionName.replace(/^(section|sec)\s+/i, '').trim();
        const formattedClass = /^\d+$/.test(className) ? `Class ${className}` : className;
        const secRegex = new RegExp(`[-–—\\s]+${cleanSec}$`, 'i');
        return secRegex.test(formattedClass) ? formattedClass : `${formattedClass}-${cleanSec}`;
      }

      if (viewer.classId && viewer.sectionId && classesMap[`${viewer.classId}:${viewer.sectionId}`]) {
        const rawLabel = classesMap[`${viewer.classId}:${viewer.sectionId}`].trim();
        return /^\d+-/.test(rawLabel) ? `Class ${rawLabel}` : rawLabel;
      }

      if (className) {
        return /^\d+$/.test(className) ? `Class ${className}` : className;
      }

      if (viewer.classId && classesMap[viewer.classId]) {
        const cName = classesMap[viewer.classId].trim();
        return /^\d+$/.test(cName) ? `Class ${cName}` : cName;
      }

      return viewer.classId || '';
    };

    // 1. Class 10, Section A -> Class 10-A
    expect(resolveClassLabel(balaRecorded)).toBe('Class 10-A');

    // 2. Class 10, Section B -> Class 10-B
    expect(resolveClassLabel(nishaRecorded)).toBe('Class 10-B');

    // 3. Raw numeric class "10" with section "A" -> Class 10-A
    expect(resolveClassLabel({ className: '10', sectionName: 'A' })).toBe('Class 10-A');

    // 4. Missing section data -> Safe fallback "Class 10" (no invented section)
    expect(resolveClassLabel({ className: 'Class 10' })).toBe('Class 10');
    expect(resolveClassLabel({ className: '10' })).toBe('Class 10');

    // 5. classesMap fallback lookup when viewer only has classId and sectionId
    const mockClassesMap = {
      [class10Id]: 'Class 10',
      [`${class10Id}:${sectionAId}`]: 'Class 10-A',
      [`${class10Id}:${sectionBId}`]: 'Class 10-B'
    };
    expect(resolveClassLabel({ classId: class10Id, sectionId: sectionAId }, mockClassesMap)).toBe('Class 10-A');
    expect(resolveClassLabel({ classId: class10Id, sectionId: sectionBId }, mockClassesMap)).toBe('Class 10-B');
    expect(resolveClassLabel({ classId: class10Id }, mockClassesMap)).toBe('Class 10');
  });
});

describe('Class Noticeboard - Class Teacher Authorization & Visibility Scoping', () => {
  const schoolId = 'school-uuid-1';
  const subjectTeacherUserId = 'subject-teacher-user-1';
  const sectionClassTeacherUserId = 'section-class-teacher-user-1';
  const wholeClassTeacherUserId = 'whole-class-teacher-user-1';
  const parentUserId = 'parent-user-1';
  const class1AId = 'class-1a-uuid';
  const class2AId = 'class-2a-uuid';
  const section1BId = 'section-1b-uuid';

  const subjectTeacherActor = {
    userId: subjectTeacherUserId,
    systemRole: SYSTEM_ROLES.TEACHER,
    permissions: { noticeboard: { canRead: true, canCreate: true } }
  };

  const sectionClassTeacherActor = {
    userId: sectionClassTeacherUserId,
    systemRole: SYSTEM_ROLES.TEACHER,
    permissions: { noticeboard: { canRead: true, canCreate: true } }
  };

  const wholeClassTeacherActor = {
    userId: wholeClassTeacherUserId,
    systemRole: SYSTEM_ROLES.TEACHER,
    permissions: { noticeboard: { canRead: true, canCreate: true } }
  };

  const parentActor = {
    userId: parentUserId,
    systemRole: SYSTEM_ROLES.PARENT
  };

  beforeEach(() => {
    vi.clearAllMocks();
    noticeRepository.findNoticesList.mockResolvedValue({ notices: [], total: 0 });
    noticeRepository.findStaffProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findParentProfilesByUserIds.mockResolvedValue([]);
    noticeRepository.findCategoryIdsForClassesAndSections.mockResolvedValue([]);
    noticeRepository.findCategoriesInTenant.mockResolvedValue([]);
    noticeRepository.findClassIdsBySectionIds.mockResolvedValue([]);
  });

  it('scopes subject-only teachers in listNotices to handled sections only, ignoring stale assignedClassId', async () => {
    noticeRepository.findStaffProfileByUserId.mockResolvedValue({
      id: 'staff-subj-1',
      userId: subjectTeacherUserId,
      assignedClassId: class1AId,
      headedClasses: []
    });
    getTeacherAssignments.mockResolvedValue({
      staffProfile: { id: 'staff-subj-1', userId: subjectTeacherUserId },
      wholeClassIds: new Set(),
      sectionIds: new Set(['section-subj-only']),
      classTeacherWholeClassIds: new Set(),
      classTeacherSectionIds: new Set()
    });

    await noticeService.listNotices(schoolId, { type: 'class', classId: class2AId }, subjectTeacherActor);

    expect(noticeRepository.findNoticesList).toHaveBeenCalledTimes(1);
    const [, passedQuery] = noticeRepository.findNoticesList.mock.calls[0];
    expect(passedQuery.customWhere.OR).toEqual([
      { type: 'global', audience: { in: ['all', 'teachers'] } },
      { type: 'class', sectionId: { in: ['section-subj-only'] } }
    ]);
  });

  it('denies subject-only teachers from verifyNoticeVisibility and createNotice for class notices', async () => {
    noticeRepository.findStaffProfileByUserId.mockResolvedValue({
      id: 'staff-subj-1',
      userId: subjectTeacherUserId,
      assignedClassId: class1AId,
      headedClasses: []
    });
    getTeacherAssignments.mockResolvedValue({
      staffProfile: { id: 'staff-subj-1', userId: subjectTeacherUserId },
      wholeClassIds: new Set(),
      sectionIds: new Set(['section-subj-only']),
      classTeacherWholeClassIds: new Set(),
      classTeacherSectionIds: new Set()
    });
    noticeRepository.findClassInTenant.mockResolvedValue({
      id: class1AId,
      name: 'Class 1',
      classTeacherId: null
    });

    const visible = await noticeService.verifyNoticeVisibility(
      schoolId,
      { id: 'n-1', type: 'class', classId: class2AId, attachments: {} },
      subjectTeacherActor
    );
    expect(visible).toBe(false);

    await expect(
      noticeService.createNotice(
        schoolId,
        { title: 'Subj notice', content: 'Hello', type: 'class', classId: class1AId, audience: 'all' },
        subjectTeacherActor
      )
    ).rejects.toThrow(ForbiddenError);
    expect(noticeRepository.createNotice).not.toHaveBeenCalled();
  });

  it('allows section class teachers to list, verify, and create notices ONLY for their section owning class', async () => {
    noticeRepository.findStaffProfileByUserId.mockResolvedValue({
      id: 'staff-sec-ct',
      userId: sectionClassTeacherUserId,
      assignedClassId: null,
      headedClasses: []
    });
    getTeacherAssignments.mockResolvedValue({
      staffProfile: { id: 'staff-sec-ct', userId: sectionClassTeacherUserId },
      wholeClassIds: new Set(),
      sectionIds: new Set([section1BId]),
      classTeacherWholeClassIds: new Set(),
      classTeacherSectionIds: new Set([section1BId])
    });
    noticeRepository.findClassIdsBySectionIds.mockResolvedValue([class1AId]);

    await noticeService.listNotices(schoolId, { type: 'class' }, sectionClassTeacherActor);
    const [, passedQuery] = noticeRepository.findNoticesList.mock.calls[0];
    expect(passedQuery.customWhere.OR).toContainEqual({
      type: 'class',
      sectionId: { in: [section1BId] }
    });
    expect(passedQuery.customWhere.OR).toContainEqual({
      type: 'class',
      sectionId: null,
      classId: { in: [class1AId] }
    });

    expect(
      await noticeService.verifyNoticeVisibility(
        schoolId,
        { id: 'n-own', type: 'class', classId: class1AId, sectionId: section1BId, attachments: {} },
        sectionClassTeacherActor
      )
    ).toBe(true);
    expect(
      await noticeService.verifyNoticeVisibility(
        schoolId,
        { id: 'n-own-legacy', type: 'class', classId: class1AId, sectionId: null, attachments: {} },
        sectionClassTeacherActor
      )
    ).toBe(true);
    expect(
      await noticeService.verifyNoticeVisibility(
        schoolId,
        { id: 'n-other', type: 'class', classId: class2AId, attachments: {} },
        sectionClassTeacherActor
      )
    ).toBe(false);

    noticeRepository.findClassInTenant.mockResolvedValue({ id: class2AId, name: 'Class 2' });
    await expect(
      noticeService.createNotice(
        schoolId,
        { title: 'Wrong class', content: 'Test', type: 'class', classId: class2AId, audience: 'all' },
        sectionClassTeacherActor
      )
    ).rejects.toThrow(ForbiddenError);

    noticeRepository.findClassInTenant.mockResolvedValue({ id: class1AId, name: 'Class 1' });
    noticeRepository.findSectionInTenant.mockResolvedValue({ id: section1BId, classId: class1AId, name: 'B' });
    noticeRepository.findStaffProfileByUserId.mockResolvedValue({
      id: 'staff-sec-ct',
      userId: sectionClassTeacherUserId,
      name: 'Class Teacher 1B'
    });
    noticeRepository.createNotice.mockResolvedValue({
      id: 'created-notice-1',
      schoolId,
      title: '1B Update',
      content: 'Bring diary',
      type: 'class',
      classId: class1AId,
      sectionId: section1BId,
      audience: 'all',
      attachments: { priority: 'normal', authorId: sectionClassTeacherUserId, authorName: 'Class Teacher 1B' }
    });

    const created = await noticeService.createNotice(
      schoolId,
      { title: '1B Update', content: 'Bring diary', type: 'class', classId: class1AId, sectionId: section1BId, audience: 'all' },
      sectionClassTeacherActor
    );
    expect(created.classId).toBe(class1AId);
    expect(created.sectionId).toBe(section1BId);
    expect(noticeRepository.createNotice).toHaveBeenCalledTimes(1);
  });

  it('allows whole-class teacher to view own class notices and keeps parent visibility intact', async () => {
    noticeRepository.findStaffProfileByUserId.mockResolvedValue({
      id: 'staff-whole-ct',
      userId: wholeClassTeacherUserId,
      assignedClassId: class2AId,
      headedClasses: [{ id: class2AId }]
    });
    getTeacherAssignments.mockResolvedValue({
      staffProfile: { id: 'staff-whole-ct', userId: wholeClassTeacherUserId },
      wholeClassIds: new Set([class2AId]),
      sectionIds: new Set(),
      classTeacherWholeClassIds: new Set([class2AId]),
      classTeacherSectionIds: new Set()
    });

    await noticeService.listNotices(schoolId, { type: 'class' }, wholeClassTeacherActor);
    const [, passedQuery] = noticeRepository.findNoticesList.mock.calls[0];
    expect(passedQuery.customWhere.OR).toContainEqual({
      type: 'class',
      classId: { in: [class2AId] }
    });

    noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
      studentIds: ['stu-1'],
      classIds: [class1AId]
    });
    expect(
      await noticeService.verifyNoticeVisibility(
        schoolId,
        { id: 'n-parent-own', type: 'class', classId: class1AId, audience: 'all', attachments: {} },
        parentActor
      )
    ).toBe(true);
    expect(
      await noticeService.verifyNoticeVisibility(
        schoolId,
        { id: 'n-parent-other', type: 'class', classId: class2AId, audience: 'all', attachments: {} },
        parentActor
      )
    ).toBe(false);
  });

  describe('Section-level Class Notice Authorization & Isolation (10-A vs 10-B)', () => {
    const class10Id = 'class-10-uuid';
    const section10AId = 'section-10a-uuid';
    const section10BId = 'section-10b-uuid';
    const classTeacher10AUserId = 'ct-10a-user';
    const subjectTeacher10AUserId = 'subj-10a-user';
    const parent10BUserId = 'parent-10b-user';

    const classTeacher10AActor = {
      userId: classTeacher10AUserId,
      systemRole: SYSTEM_ROLES.TEACHER,
      permissions: { noticeboard: { canRead: true, canCreate: true } }
    };

    const subjectTeacher10AActor = {
      userId: subjectTeacher10AUserId,
      systemRole: SYSTEM_ROLES.TEACHER,
      permissions: { noticeboard: { canRead: true, canCreate: true } }
    };

    const parent10BActor = {
      userId: parent10BUserId,
      systemRole: SYSTEM_ROLES.PARENT
    };

    it('class teacher of 10-A can post a notice to 10-A', async () => {
      noticeRepository.findClassInTenant.mockResolvedValue({ id: class10Id, name: 'Class 10' });
      noticeRepository.findSectionInTenant.mockResolvedValue({ id: section10AId, classId: class10Id, name: 'A' });
      noticeRepository.findStaffProfileByUserId.mockResolvedValue({
        id: 'staff-ct-10a',
        userId: classTeacher10AUserId,
        name: 'Teacher 10A'
      });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-ct-10a', userId: classTeacher10AUserId },
        wholeClassIds: new Set(),
        sectionIds: new Set([section10AId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set([section10AId])
      });
      noticeRepository.createNotice.mockResolvedValue({
        id: 'notice-10a-1',
        schoolId,
        title: '10-A Homework',
        content: 'Complete chapter 3',
        type: 'class',
        classId: class10Id,
        sectionId: section10AId,
        audience: 'all',
        attachments: { priority: 'normal', authorId: classTeacher10AUserId, authorName: 'Teacher 10A' }
      });

      const created = await noticeService.createNotice(
        schoolId,
        { title: '10-A Homework', content: 'Complete chapter 3', type: 'class', classId: class10Id, sectionId: section10AId, audience: 'all' },
        classTeacher10AActor
      );

      expect(created.classId).toBe(class10Id);
      expect(created.sectionId).toBe(section10AId);
      expect(noticeRepository.createNotice).toHaveBeenCalledWith(
        schoolId,
        expect.objectContaining({ classId: class10Id, sectionId: section10AId })
      );
    });

    it('subject teacher of 10-A cannot post a notice to 10-A', async () => {
      noticeRepository.findClassInTenant.mockResolvedValue({ id: class10Id, name: 'Class 10' });
      noticeRepository.findSectionInTenant.mockResolvedValue({ id: section10AId, classId: class10Id, name: 'A' });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-subj-10a', userId: subjectTeacher10AUserId },
        wholeClassIds: new Set(),
        sectionIds: new Set([section10AId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set()
      });

      await expect(
        noticeService.createNotice(
          schoolId,
          { title: '10-A Subj', content: 'Quiz tomorrow', type: 'class', classId: class10Id, sectionId: section10AId, audience: 'all' },
          subjectTeacher10AActor
        )
      ).rejects.toThrow(ForbiddenError);
      expect(noticeRepository.createNotice).not.toHaveBeenCalled();
    });

    it('class teacher of 10-A cannot post a notice to 10-B', async () => {
      noticeRepository.findClassInTenant.mockResolvedValue({ id: class10Id, name: 'Class 10' });
      noticeRepository.findSectionInTenant.mockResolvedValue({ id: section10BId, classId: class10Id, name: 'B' });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-ct-10a', userId: classTeacher10AUserId },
        wholeClassIds: new Set(),
        sectionIds: new Set([section10AId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set([section10AId])
      });

      await expect(
        noticeService.createNotice(
          schoolId,
          { title: '10-B Hijack', content: 'Test', type: 'class', classId: class10Id, sectionId: section10BId, audience: 'all' },
          classTeacher10AActor
        )
      ).rejects.toThrow(ForbiddenError);
      expect(noticeRepository.createNotice).not.toHaveBeenCalled();
    });

    it('10-B parent cannot see a 10-A notice (even though both are in Class 10)', async () => {
      noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
        studentIds: ['stu-10b'],
        classIds: [class10Id],
        sectionIds: [section10BId]
      });

      const noticeFor10A = {
        id: 'notice-10a-only',
        type: 'class',
        classId: class10Id,
        sectionId: section10AId,
        audience: 'all',
        attachments: {}
      };

      expect(await noticeService.verifyNoticeVisibility(schoolId, noticeFor10A, parent10BActor)).toBe(false);

      await noticeService.listNotices(schoolId, { type: 'class' }, parent10BActor);
      const [, passedQuery] = noticeRepository.findNoticesList.mock.calls[0];
      expect(passedQuery.customWhere.OR).toContainEqual({
        type: 'class',
        classId: { in: [class10Id] },
        audience: { in: ['all', 'parents', 'students_parents', 'specific_parents'] },
        OR: [{ sectionId: null }, { sectionId: { in: [section10BId] } }]
      });
    });

    it('subject teacher of 10-A can see a 10-A notice (but not a 10-B notice)', async () => {
      noticeRepository.findStaffProfileByUserId.mockResolvedValue({
        id: 'staff-subj-10a',
        userId: subjectTeacher10AUserId
      });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-subj-10a', userId: subjectTeacher10AUserId },
        wholeClassIds: new Set(),
        sectionIds: new Set([section10AId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set()
      });
      noticeRepository.findClassIdsBySectionIds.mockResolvedValue([class10Id]);

      const noticeFor10A = {
        id: 'notice-10a-only',
        type: 'class',
        classId: class10Id,
        sectionId: section10AId,
        audience: 'all',
        attachments: {}
      };
      const noticeFor10B = {
        id: 'notice-10b-only',
        type: 'class',
        classId: class10Id,
        sectionId: section10BId,
        audience: 'all',
        attachments: {}
      };

      expect(await noticeService.verifyNoticeVisibility(schoolId, noticeFor10A, subjectTeacher10AActor)).toBe(true);
      expect(await noticeService.verifyNoticeVisibility(schoolId, noticeFor10B, subjectTeacher10AActor)).toBe(false);
    });

    it('teacher heading two sections (11-A and 11-B) can post class notices to both, but gets 403 for non-headed section', async () => {
      const class11Id = 'class-11-uuid';
      const sec11AId = 'sec-11a-uuid';
      const sec11BId = 'sec-11b-uuid';
      const sec11CId = 'sec-11c-uuid';
      const multiCtActor = { id: 'u-lalitha', userId: 'u-lalitha', systemRole: 'TEACHER' };

      noticeRepository.findClassInTenant.mockResolvedValue({ id: class11Id, name: 'Class 11' });
      noticeRepository.findSectionInTenant.mockImplementation(async (_sid, sId) => {
        const names = { [sec11AId]: 'A', [sec11BId]: 'B', [sec11CId]: 'C' };
        return names[sId] ? { id: sId, classId: class11Id, name: names[sId] } : null;
      });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-lalitha', userId: 'u-lalitha' },
        wholeClassIds: new Set(),
        sectionIds: new Set([sec11AId, sec11BId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set([sec11AId, sec11BId])
      });
      noticeRepository.createNotice.mockImplementation(async (_sid, data) => ({
        id: `notice-${data.sectionId}`,
        ...data,
        author: { id: 'u-lalitha', name: 'Lalitha', email: 'lalitha@school.org' }
      }));

      await noticeService.createNotice(
        schoolId,
        { title: '11-A PTM', content: 'Meet at 10am', type: 'class', classId: class11Id, sectionId: sec11AId, audience: 'all' },
        multiCtActor
      );
      await noticeService.createNotice(
        schoolId,
        { title: '11-B PTM', content: 'Meet at 11am', type: 'class', classId: class11Id, sectionId: sec11BId, audience: 'all' },
        multiCtActor
      );

      expect(noticeRepository.createNotice).toHaveBeenCalledTimes(2);
      expect(noticeRepository.createNotice).toHaveBeenNthCalledWith(
        1,
        schoolId,
        expect.objectContaining({ classId: class11Id, sectionId: sec11AId })
      );
      expect(noticeRepository.createNotice).toHaveBeenNthCalledWith(
        2,
        schoolId,
        expect.objectContaining({ classId: class11Id, sectionId: sec11BId })
      );

      await expect(
        noticeService.createNotice(
          schoolId,
          { title: '11-C Hijack', content: 'Denied', type: 'class', classId: class11Id, sectionId: sec11CId, audience: 'all' },
          multiCtActor
        )
      ).rejects.toThrow(ForbiddenError);
    });

    it('two co-class-teachers (Lalitha and Darun) of the same section can both post class notices to it', async () => {
      const class11Id = 'class-11-uuid';
      const sec11AId = 'sec-11a-uuid';
      const darunActor = { id: 'u-darun', userId: 'u-darun', systemRole: 'TEACHER' };

      noticeRepository.findClassInTenant.mockResolvedValue({ id: class11Id, name: 'Class 11' });
      noticeRepository.findSectionInTenant.mockResolvedValue({ id: sec11AId, classId: class11Id, name: 'A' });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-darun', userId: 'u-darun' },
        wholeClassIds: new Set(),
        sectionIds: new Set([sec11AId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set([sec11AId])
      });
      noticeRepository.createNotice.mockResolvedValue({
        id: 'notice-darun-11a',
        classId: class11Id,
        sectionId: sec11AId,
        type: 'class',
        author: { id: 'u-darun', name: 'Darun', email: 'darun@school.org' }
      });

      const created = await noticeService.createNotice(
        schoolId,
        { title: '11-A Lab', content: 'Bring lab coat', type: 'class', classId: class11Id, sectionId: sec11AId, audience: 'all' },
        darunActor
      );
      expect(created.sectionId).toBe(sec11AId);
    });

    it('11-A notice is visible to 11-A parents and co-class-teacher, but NOT to 11-B parents', async () => {
      const class11Id = 'class-11-uuid';
      const sec11AId = 'sec-11a-uuid';
      const sec11BId = 'sec-11b-uuid';
      const notice11A = {
        id: 'notice-11a',
        type: 'class',
        classId: class11Id,
        sectionId: sec11AId,
        audience: 'all',
        attachments: { authorId: 'u-lalitha' }
      };

      // 11-A parent can see 11-A notice
      noticeRepository.findParentStudentsAndClasses.mockResolvedValueOnce({
        studentIds: ['stu-11a'],
        classIds: [class11Id],
        sectionIds: [sec11AId]
      });
      expect(await noticeService.verifyNoticeVisibility(schoolId, notice11A, { id: 'p-11a', userId: 'p-11a', systemRole: 'PARENT' })).toBe(true);

      // 11-B parent cannot see 11-A notice
      noticeRepository.findParentStudentsAndClasses.mockResolvedValueOnce({
        studentIds: ['stu-11b'],
        classIds: [class11Id],
        sectionIds: [sec11BId]
      });
      expect(await noticeService.verifyNoticeVisibility(schoolId, notice11A, { id: 'p-11b', userId: 'p-11b', systemRole: 'PARENT' })).toBe(false);

      // Co-class-teacher (Darun) of 11-A can also see 11-A notice posted by Lalitha
      noticeRepository.findStaffProfileByUserId.mockResolvedValue({ id: 'staff-darun', userId: 'u-darun' });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-darun', userId: 'u-darun' },
        wholeClassIds: new Set(),
        sectionIds: new Set([sec11AId, sec11BId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set([sec11AId, sec11BId])
      });
      noticeRepository.findClassIdsBySectionIds.mockResolvedValue([class11Id]);
      expect(await noticeService.verifyNoticeVisibility(schoolId, notice11A, { id: 'u-darun', userId: 'u-darun', systemRole: 'TEACHER' })).toBe(true);
    });

    it('rejects targetStudentIds belonging to another section on create and update', async () => {
      const class11Id = 'class-11-uuid';
      const sec11AId = 'sec-11a-uuid';
      const sec11BId = 'sec-11b-uuid';
      const stu11BId = 'stu-11b-uuid';
      const ctActor = { id: 'u-lalitha', userId: 'u-lalitha', systemRole: 'TEACHER' };

      noticeRepository.findClassInTenant.mockResolvedValue({ id: class11Id, name: 'Class 11' });
      noticeRepository.findSectionInTenant.mockResolvedValue({ id: sec11AId, classId: class11Id, name: 'A' });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-lalitha', userId: 'u-lalitha' },
        wholeClassIds: new Set(),
        sectionIds: new Set([sec11AId, sec11BId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set([sec11AId, sec11BId])
      });
      noticeRepository.findStudentsInTenant.mockResolvedValue([
        { id: stu11BId, schoolId, classId: class11Id, sectionId: sec11BId, firstName: 'Rohan', lastName: 'K' }
      ]);

      await expect(
        noticeService.createNotice(
          schoolId,
          {
            title: '11-A Specific',
            content: 'Only 11-A',
            type: 'class',
            classId: class11Id,
            sectionId: sec11AId,
            audience: 'specific_parents',
            targetStudentIds: [stu11BId]
          },
          ctActor
        )
      ).rejects.toThrow(ValidationError);
      expect(noticeRepository.createNotice).not.toHaveBeenCalled();

      noticeRepository.findNoticeById.mockResolvedValue({
        id: 'notice-11a',
        schoolId,
        title: '11-A Specific',
        content: 'Old',
        type: 'class',
        classId: class11Id,
        sectionId: sec11AId,
        audience: 'specific_parents',
        attachments: { authorId: 'u-lalitha', targetStudentIds: [] }
      });

      await expect(
        noticeService.updateNotice(
          schoolId,
          'notice-11a',
          { targetStudentIds: [stu11BId] },
          ctActor
        )
      ).rejects.toThrow(ValidationError);
      expect(noticeRepository.updateNotice).not.toHaveBeenCalled();
    });

    it('update and delete enforce current classTeacherSectionIds and persist section changes', async () => {
      const class11Id = 'class-11-uuid';
      const sec11AId = 'sec-11a-uuid';
      const sec11BId = 'sec-11b-uuid';
      const sec11CId = 'sec-11c-uuid';
      const ctActor = { id: 'u-lalitha', userId: 'u-lalitha', systemRole: 'TEACHER' };

      noticeRepository.findNoticeById.mockResolvedValue({
        id: 'notice-11a',
        schoolId,
        title: '11-A Update',
        content: 'Old content',
        type: 'class',
        classId: class11Id,
        sectionId: sec11AId,
        audience: 'all',
        attachments: { authorId: 'u-lalitha', authorName: 'Lalitha', priority: 'normal', targetStudentIds: [], files: [] }
      });
      noticeRepository.findClassInTenant.mockResolvedValue({ id: class11Id, name: 'Class 11' });
      noticeRepository.findSectionInTenant.mockImplementation(async (_sid, sId) => {
        const names = { [sec11AId]: 'A', [sec11BId]: 'B', [sec11CId]: 'C' };
        return names[sId] ? { id: sId, classId: class11Id, name: names[sId] } : null;
      });
      getTeacherAssignments.mockResolvedValue({
        staffProfile: { id: 'staff-lalitha', userId: 'u-lalitha' },
        wholeClassIds: new Set(),
        sectionIds: new Set([sec11AId, sec11BId]),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set([sec11AId, sec11BId])
      });

      // Moving to non-headed section 11-C fails with 403
      await expect(
        noticeService.updateNotice(schoolId, 'notice-11a', { sectionId: sec11CId }, ctActor)
      ).rejects.toThrow(ForbiddenError);

      // Moving to headed section 11-B persists sectionId = sec11BId
      noticeRepository.updateNotice.mockResolvedValue({
        id: 'notice-11a',
        schoolId,
        title: '11-A Update',
        content: 'Old content',
        type: 'class',
        classId: class11Id,
        sectionId: sec11BId,
        audience: 'all',
        attachments: { authorId: 'u-lalitha', authorName: 'Lalitha', priority: 'normal', targetStudentIds: [], files: [] }
      });
      const updated = await noticeService.updateNotice(
        schoolId,
        'notice-11a',
        { classId: class11Id, sectionId: sec11BId },
        ctActor
      );
      expect(updated.sectionId).toBe(sec11BId);

      // Deleting when teacher no longer heads 11-A returns 403
      getTeacherAssignments.mockResolvedValueOnce({
        staffProfile: { id: 'staff-lalitha', userId: 'u-lalitha' },
        wholeClassIds: new Set(),
        sectionIds: new Set(),
        classTeacherWholeClassIds: new Set(),
        classTeacherSectionIds: new Set()
      });
      await expect(
        noticeService.deleteNotice(schoolId, 'notice-11a', ctActor)
      ).rejects.toThrow(ForbiddenError);
      expect(noticeRepository.deleteNotice).not.toHaveBeenCalled();
    });

    it('admin can still post a whole-class notice (sectionId = null) for a sectioned class', async () => {
      const class11Id = 'class-11-uuid';
      const adminActor = { id: 'u-admin', userId: 'u-admin', systemRole: 'SCHOOL_ADMIN' };
      noticeRepository.findClassInTenant.mockResolvedValue({ id: class11Id, name: 'Class 11' });
      noticeRepository.createNotice.mockResolvedValue({
        id: 'notice-admin-11',
        schoolId,
        title: 'Whole Class 11',
        content: 'Exam schedule',
        type: 'class',
        classId: class11Id,
        sectionId: null,
        audience: 'all',
        attachments: { authorId: 'u-admin', authorName: 'Admin', priority: 'normal', targetStudentIds: [], files: [] }
      });

      const created = await noticeService.createNotice(
        schoolId,
        { title: 'Whole Class 11', content: 'Exam schedule', type: 'class', classId: class11Id, sectionId: null, audience: 'all' },
        adminActor
      );
      expect(created.classId).toBe(class11Id);
      expect(created.sectionId).toBeNull();
    });

    it('restricts parent class-notice visibility to parent/all audiences and excludes teachers-only class notices', async () => {
      const parentActor = { id: 'p-1', userId: 'p-1', systemRole: 'PARENT' };
      const class11Id = 'class-11-uuid';
      const sec11AId = 'sec-11a-uuid';

      noticeRepository.findParentStudentsAndClasses.mockResolvedValue({
        studentIds: ['stu-1'],
        classIds: [class11Id],
        sectionIds: [sec11AId]
      });
      noticeRepository.findCategoryIdsForClassesAndSections.mockResolvedValue([]);
      noticeRepository.findNoticesList.mockResolvedValue({ notices: [], total: 0 });

      await noticeService.listNotices(schoolId, { type: 'class' }, parentActor);

      const listCallArgs = noticeRepository.findNoticesList.mock.calls[0][1];
      const classCondition = listCallArgs.customWhere.OR.find((c) => c.type === 'class');
      expect(classCondition.audience).toEqual({
        in: ['all', 'parents', 'students_parents', 'specific_parents']
      });

      const teachersOnlyNotice = {
        id: 'notice-teachers',
        type: 'class',
        classId: class11Id,
        sectionId: sec11AId,
        audience: 'teachers',
        categoryIds: [],
        attachments: {}
      };
      expect(await noticeService.verifyNoticeVisibility(schoolId, teachersOnlyNotice, parentActor)).toBe(false);

      const parentsNotice = { ...teachersOnlyNotice, id: 'notice-parents', audience: 'parents' };
      expect(await noticeService.verifyNoticeVisibility(schoolId, parentsNotice, parentActor)).toBe(true);
    });
  });
});


