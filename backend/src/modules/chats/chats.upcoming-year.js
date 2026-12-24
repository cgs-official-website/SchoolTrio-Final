/**
 * Chat Monitor roster for an UPCOMING academic year.
 *
 * Students come from that year's confirmed enrollments and teachers from that year's class
 * incharge assignments. A conversation is shown only if it was active inside that year's
 * dates; otherwise the pair appears as "no chat started yet". Returns rows shaped like
 * chats.repository findAdminMonitorRoster().
 */
import { prisma } from '../../database/prisma.client.js';
import { PLACED_ENROLLMENT_STATUSES, yearWindow } from '../dashboard/dashboard-year.service.js';

const nameOfStudent = (s) => `${s.firstName || ''} ${s.lastName || ''}`.trim();

export async function findUpcomingYearMonitorRoster(schoolId, year, options = {}, tx = prisma) {
    const { classId, sectionId, search, status, teacherId, studentId } = options;
    const inYear = { schoolId, academicYearId: year.id };

    const [enrollments, yearClasses, yearSections, leavingStaff, window] = await Promise.all([
        tx.studentAcademicYearEnrollment.findMany({
            where: {
                ...inYear,
                isDraft: false,
                status: { in: PLACED_ENROLLMENT_STATUSES },
                classId: classId || { not: null },
                ...(sectionId ? { sectionId } : {}),
                ...(studentId ? { studentId } : {})
            },
            select: {
                classId: true,
                sectionId: true,
                rollNumber: true,
                student: {
                    select: {
                        id: true,
                        firstName: true,
                        lastName: true,
                        admissionNumber: true,
                        parents: { include: { parent: { select: { id: true, userId: true, name: true, phone: true, email: true } } } }
                    }
                }
            }
        }),
        tx.academicYearClass.findMany({
            where: inYear,
            select: {
                classId: true,
                name: true,
                classTeacherId: true,
                class: { select: { name: true } },
                classTeachers: { select: { staffId: true } }
            }
        }),
        tx.academicYearSection.findMany({
            where: inYear,
            select: {
                sectionId: true,
                name: true,
                classTeacherId: true,
                section: { select: { name: true } },
                classTeachers: { select: { staffId: true } }
            }
        }),
        tx.staffAcademicYear.findMany({
            where: { ...inYear, rosterStatus: 'NOT_CONTINUING' },
            select: { staffProfileId: true }
        }),
        yearWindow(schoolId, year, tx)
    ]);

    const leaving = new Set(leavingStaff.map((s) => s.staffProfileId));
    const inchargeIds = (row) => {
        if (!row) return [];
        const linked = row.classTeachers.map((t) => t.staffId);
        const ids = linked.length > 0 ? linked : [row.classTeacherId];
        return ids.filter((id) => id && !leaving.has(id));
    };
    const classById = new Map(yearClasses.map((c) => [c.classId, c]));
    const sectionById = new Map(yearSections.map((s) => [s.sectionId, s]));

    // Section incharge first, else the class incharge (same precedence as the current year).
    const placed = enrollments
        .map((e) => {
            const own = inchargeIds(sectionById.get(e.sectionId));
            const ids = own.length > 0 ? own : inchargeIds(classById.get(e.classId));
            return { ...e, teacherIds: teacherId ? ids.filter((id) => id === teacherId) : ids };
        })
        .filter((e) => e.teacherIds.length > 0);
    if (placed.length === 0) return [];

    const studentIds = placed.map((e) => e.student.id);
    const teacherIds = [...new Set(placed.flatMap((e) => e.teacherIds))];
    const [teachers, rooms] = await Promise.all([
        tx.staffProfile.findMany({
            where: { schoolId, id: { in: teacherIds } },
            select: { id: true, userId: true, name: true, email: true, phone: true }
        }),
        tx.chatRoom.findMany({
            where: {
                schoolId,
                studentId: { in: studentIds },
                teacherId: { in: teacherIds },
                lastMessageTime: { gte: window.from, lt: window.to },
                ...(status ? { status } : {})
            }
        })
    ]);
    const teacherById = new Map(teachers.map((t) => [t.id, t]));
    const roomByPair = new Map(rooms.map((r) => [`${r.studentId}|${r.teacherId}`, r]));
    const time = (e) => (e.lastMessageTime ? new Date(e.lastMessageTime).getTime() : 0);

    let rows = [];
    for (const e of placed) {
        const yearClass = classById.get(e.classId);
        const yearSection = sectionById.get(e.sectionId);
        const student = {
            ...e.student,
            rollNumber: e.rollNumber,
            classId: e.classId,
            sectionId: e.sectionId,
            class: { id: e.classId, name: yearClass?.name || yearClass?.class?.name || null },
            section: e.sectionId
                ? { id: e.sectionId, name: yearSection?.name || yearSection?.section?.name || null }
                : null
        };

        const entries = [];
        for (const tId of e.teacherIds) {
            const teacher = teacherById.get(tId);
            if (!teacher) continue;
            const room = roomByPair.get(`${student.id}|${tId}`);
            if (room) {
                entries.push({ ...room, student, teacher, hasThread: true });
            } else if (!status || status === 'active') {
                entries.push({
                    id: `pending:${student.id}:${tId}`,
                    schoolId,
                    studentId: student.id,
                    teacherId: tId,
                    status: 'active',
                    lastMessage: null,
                    lastMessageTime: null,
                    unreadCountParent: 0,
                    unreadCountTeacher: 0,
                    createdAt: null,
                    updatedAt: null,
                    student,
                    teacher,
                    hasThread: false
                });
            }
        }
        if (entries.length === 0) continue;
        entries.sort((a, b) => (a.teacher.name || '').localeCompare(b.teacher.name || '', undefined, { sensitivity: 'base' }));
        const primary = [...entries].sort((a, b) => time(b) - time(a))[0];
        rows.push({ ...primary, entries });
    }

    if (search) {
        const q = String(search).trim().toLowerCase();
        rows = rows.filter((row) =>
            nameOfStudent(row.student).toLowerCase().includes(q) ||
            row.entries.some((x) => (x.teacher.name || '').toLowerCase().includes(q) || (x.lastMessage || '').toLowerCase().includes(q))
        );
    }

    rows.sort((a, b) => nameOfStudent(a.student).localeCompare(nameOfStudent(b.student), undefined, { sensitivity: 'base' }));
    return rows;
}
