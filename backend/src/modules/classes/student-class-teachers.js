import { prisma } from '../../database/prisma.client.js';

/**
 * Class in-charge lookup for a student, read fresh on every request so that a
 * changed assignment shows up without copying names anywhere.
 *
 * Same priority as the teacher side:
 *  1. Current academic year tables, when that year has any class teacher configured.
 *  2. Otherwise the operational section / class assignments.
 */

const EXITED = new Set(['inactive', 'resigned', 'terminated', 'retired', 'exited', 'relieved']);

const teacherIdsOf = (row) =>
    [row?.classTeacherId, ...(row?.classTeachers || []).map((t) => t.staffId)].filter(Boolean);

// A class-level teacher covers a section without its own teacher, but the class
// "head" pointer is copied from a sibling section and must not leak into this one.
const pickIds = (sectionRow, classRow, allSectionRows) => {
    const own = teacherIdsOf(sectionRow);
    if (own.length > 0) return own;
    const siblingTeachers = new Set(allSectionRows.flatMap(teacherIdsOf));
    return teacherIdsOf(classRow).filter((id) => !siblingTeachers.has(id));
};

async function findAssignedIds(schoolId, classId, sectionId) {
    const select = { classTeacherId: true, classTeachers: { select: { staffId: true } } };
    const year = await prisma.academicYear.findFirst({
        where: { schoolId, isCurrent: true },
        select: { id: true }
    });

    if (year) {
        const where = { schoolId, academicYearId: year.id };
        const [sections, classes] = await Promise.all([
            prisma.academicYearSection.findMany({ where, select: { ...select, classId: true, sectionId: true } }),
            prisma.academicYearClass.findMany({ where, select: { ...select, classId: true } })
        ]);
        if ([...sections, ...classes].some((row) => teacherIdsOf(row).length > 0)) {
            return pickIds(
                sections.find((s) => s.sectionId === sectionId),
                classes.find((c) => c.classId === classId),
                sections.filter((s) => s.classId === classId)
            );
        }
    }

    const [sections, cls] = await Promise.all([
        prisma.section.findMany({ where: { schoolId, classId }, select: { ...select, id: true } }),
        prisma.class.findFirst({ where: { schoolId, id: classId }, select: { classTeacherId: true } })
    ]);
    return pickIds(sections.find((s) => s.id === sectionId), cls, sections);
}

/**
 * @returns {Promise<Array<{ id: string, name: string }>>} empty when none is assigned
 */
export async function findStudentClassTeachers(schoolId, student) {
    if (!schoolId || !student?.classId) return [];

    const ids = [...new Set(await findAssignedIds(schoolId, student.classId, student.sectionId))];
    if (ids.length === 0) return [];

    const staff = await prisma.staffProfile.findMany({
        where: { schoolId, id: { in: ids } },
        select: { id: true, name: true, status: true }
    });

    return ids
        .map((id) => staff.find((s) => s.id === id))
        .filter((s) => s && !EXITED.has(String(s.status || '').trim().toLowerCase()))
        .map(({ id, name }) => ({ id, name }));
}
