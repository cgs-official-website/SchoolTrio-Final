import { prisma } from '../../database/prisma.client.js';
import { findYearForDate, ensureCurrentYear } from '../academic-years/academic-year.service.js';
import { ValidationError } from '../../utils/app-error.js';

/** The academic year that covers the attendance date, else the current year. */
export async function findAttendanceYear(schoolId, date) {
    return (await findYearForDate(schoolId, date)) || (await ensureCurrentYear(schoolId));
}

/**
 * Checks that every student is placed in this class/section in the given academic year.
 * Uses the same table as the student list (year enrolments), so the two always agree.
 * Returns the students' names. Throws a ValidationError naming the ones that do not belong.
 */
export async function validateStudentsForAttendance({ schoolId, classId, sectionId, studentIds, year }) {
    const placement = { classId, ...(sectionId ? { sectionId } : {}) };
    const nameFields = { id: true, firstName: true, lastName: true };
    let students;

    if (year?.id && prisma.studentAcademicYearEnrollment?.findMany) {
        const rows = await prisma.studentAcademicYearEnrollment.findMany({
            where: { schoolId, academicYearId: year.id, studentId: { in: studentIds }, ...placement },
            select: { student: { select: nameFields } }
        });
        students = rows.map((row) => row.student);
    } else {
        students = await prisma.student.findMany({
            where: { id: { in: studentIds }, schoolId, ...placement },
            select: nameFields
        });
    }

    const found = new Set(students.map((s) => s.id));
    const missingIds = studentIds.filter((id) => !found.has(id));
    if (missingIds.length > 0) {
        const missing = await prisma.student.findMany({
            where: { id: { in: missingIds }, schoolId },
            select: nameFields
        });
        const names = (missing || [])
            .filter((s) => missingIds.includes(s.id))
            .map((s) => `${s.firstName || ''} ${s.lastName || ''}`.trim())
            .join(', ');
        throw new ValidationError(
            `One or more students do not belong to the target class/section and school${names ? `: ${names}` : ''}`
        );
    }

    return students;
}

/** Teachers can mark or edit attendance only for dates inside the year the admin has set as current. */
export async function assertTeacherDateInCurrentYear(schoolId, date) {
    const current = await ensureCurrentYear(schoolId);
    if (!current?.startDate || !current?.endDate) return;
    if (date < current.startDate || date > current.endDate) {
        throw new ValidationError(
            `Teachers can mark attendance only within the current academic year (${current.label}).`
        );
    }
}
