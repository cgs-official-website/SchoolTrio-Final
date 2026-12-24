import { describe, it, expect, vi, afterEach } from 'vitest';
import { prisma } from '../../database/prisma.client.js';
import { getTeacherAssignments } from './class.service.js';

vi.mock('../timetables/timetable-year.helper.js', () => ({ liveTimetableWhere: async () => ({}) }));

describe('current academic year decides who is class teacher', () => {
    afterEach(() => vi.restoreAllMocks());

    it('ignores the old 4-A link and uses the 10-A year assignment', async () => {
        vi.spyOn(prisma.staffProfile, 'findFirst').mockResolvedValue({
            id: 'savitha', assignedClassId: 'sec4a', customData: { assignments: { assignedClassId: 'sec4a' } }, headedClasses: [{ id: 'c4' }]
        });
        vi.spyOn(prisma.academicYear, 'findFirst').mockResolvedValue({ id: 'y' });
        vi.spyOn(prisma.academicYearSection, 'findMany').mockResolvedValue([
            { sectionId: 'sec10a', classId: 'c10', classTeacherId: 'savitha', classTeachers: [] },
            { sectionId: 'sec4a', classId: 'c4', classTeacherId: 'other', classTeachers: [] }
        ]);
        vi.spyOn(prisma.academicYearClass, 'findMany').mockResolvedValue([]);
        const oldLinks = vi.spyOn(prisma.sectionClassTeacher, 'findMany').mockResolvedValue([
            { sectionId: 'sec4a', section: { id: 'sec4a', classId: 'c4' } }
        ]);
        vi.spyOn(prisma.timetablePeriod, 'findMany').mockResolvedValue([]);

        const result = await getTeacherAssignments('school', 'user');

        expect([...result.classTeacherSectionIds]).toEqual(['sec10a']);
        expect([...result.sectionIds]).toEqual(['sec10a']);
        expect(oldLinks).not.toHaveBeenCalled();
    });
});
