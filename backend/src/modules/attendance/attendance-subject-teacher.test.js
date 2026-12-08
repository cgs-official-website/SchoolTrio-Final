import { describe, it, expect, vi, beforeEach } from 'vitest';
import { verifyTeacherClassAuthorization } from './attendance.service.js';
import { getTeacherAssignments } from '../classes/class.service.js';
import { prisma } from '../../database/prisma.client.js';

vi.mock('./attendance.repository.js');
vi.mock('../audit/audit.repository.js', () => ({ createAuditLog: vi.fn() }));
vi.mock('../classes/class.service.js', () => ({ getTeacherAssignments: vi.fn() }));
vi.mock('../../database/prisma.client.js', () => ({
    prisma: {
        class: { findFirst: vi.fn() },
        section: { findMany: vi.fn() },
        staffProfile: { findFirst: vi.fn() },
        userRoleAssignment: { findMany: vi.fn() }
    }
}));

/**
 * Only the CLASS TEACHER (class in-charge) of a class/section may mark or edit attendance.
 * A teacher who merely teaches a subject there (timetable / subject assignment) is view-only.
 */
describe('Attendance authorization: subject teachers are view-only', () => {
    const schoolId = 'school-1';
    const classId = 'class-1';
    const sectionA = 'section-a';
    const sectionB = 'section-b';
    const actor = { userId: 'user-1', systemRole: 'TEACHER' };

    const assignments = (overrides = {}) => ({
        staffProfile: { id: 'staff-1', userId: 'user-1' },
        wholeClassIds: new Set(),
        sectionIds: new Set(),
        classTeacherSectionIds: new Set(),
        classTeacherWholeClassIds: new Set(),
        ...overrides
    });

    beforeEach(() => {
        vi.clearAllMocks();
        prisma.userRoleAssignment.findMany.mockResolvedValue([]);
        prisma.section.findMany.mockResolvedValue([]);
        prisma.class.findFirst.mockResolvedValue({ id: classId, classTeacherId: 'someone-else', categoryId: null });
    });

    it('rejects a subject-only teacher (teaches the section via timetable, heads no section)', async () => {
        getTeacherAssignments.mockResolvedValue(
            assignments({ sectionIds: new Set([sectionA]), wholeClassIds: new Set([classId]) })
        );

        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, actor, sectionA)
        ).rejects.toThrow(/view-only/i);
    });

    it('rejects a subject-only teacher when the session has no section (subjectClassIds must not grant access)', async () => {
        prisma.staffProfile.findFirst.mockResolvedValue({
            id: 'staff-1',
            assignedClassId: null,
            customData: { assignments: { subjectClassIds: [classId] } },
            headedClasses: [],
            headedSections: []
        });

        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, actor, null)
        ).rejects.toThrow(/view-only/i);
    });

    it('allows the class teacher of that exact section', async () => {
        getTeacherAssignments.mockResolvedValue(
            assignments({
                sectionIds: new Set([sectionA]),
                classTeacherSectionIds: new Set([sectionA])
            })
        );

        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, actor, sectionA)
        ).resolves.toBe(true);
    });

    it('rejects a class teacher who tries to edit a DIFFERENT section they only teach', async () => {
        getTeacherAssignments.mockResolvedValue(
            assignments({
                sectionIds: new Set([sectionA, sectionB]),
                classTeacherSectionIds: new Set([sectionA])
            })
        );

        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, actor, sectionB)
        ).rejects.toThrow(/class teacher of/i);
    });

    it('allows the class teacher of a class that has no sections', async () => {
        getTeacherAssignments.mockResolvedValue(
            assignments({
                wholeClassIds: new Set([classId]),
                classTeacherWholeClassIds: new Set([classId])
            })
        );

        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, actor, sectionA)
        ).resolves.toBe(true);
    });

    it('still lets school admins mark attendance for any class', async () => {
        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, { userId: 'admin-1', systemRole: 'SCHOOL_ADMIN' }, sectionA)
        ).resolves.toBe(true);
    });

    it('rejects a subject teacher even when their Teacher RBAC role has attendance create/edit and same categoryId', async () => {
        prisma.staffProfile.findFirst.mockResolvedValue({
            id: 'staff-1',
            assignedClassId: null,
            customData: { assignments: { subjectClassIds: [classId] } },
            headedClasses: [],
            headedSections: []
        });
        prisma.class.findFirst.mockResolvedValue({ id: classId, classTeacherId: 'other-teacher', categoryId: 'cat-1' });
        prisma.class.findMany = vi.fn().mockResolvedValue([{ categoryId: 'cat-1' }]);
        prisma.userRoleAssignment.findMany.mockResolvedValue([
            {
                schoolRole: {
                    slug: 'teacher',
                    name: 'Teacher',
                    loginPanel: 'teacher',
                    permissions: [{ moduleKey: 'attendance', canCreate: true, canEdit: true }]
                }
            }
        ]);

        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, actor, null)
        ).rejects.toThrow(/view-only/i);
    });

    it('rejects a subject teacher with a stale assignedClassId when getTeacherAssignments shows no class-teacher classes', async () => {
        prisma.staffProfile.findFirst.mockResolvedValue({
            id: 'staff-1',
            assignedClassId: classId,
            customData: { assignments: { subjectClassIds: [classId] } },
            headedClasses: [],
            headedSections: []
        });
        prisma.class.findFirst.mockResolvedValue({ id: classId, classTeacherId: 'other-teacher', categoryId: null });
        getTeacherAssignments.mockResolvedValue(
            assignments({ wholeClassIds: new Set([classId]) })
        );

        await expect(
            verifyTeacherClassAuthorization(schoolId, classId, actor, null)
        ).rejects.toThrow(/view-only/i);
    });
});
