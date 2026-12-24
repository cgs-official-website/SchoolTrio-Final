/**
 * Chat Monitor roster for a year other than the current one (upcoming or past).
 *
 * Students come from that year's enrollments and teachers from that year's class incharge
 * assignments, so every student of the year is listed, with or without a chat. A past year
 * also keeps whoever actually chatted in it. Returns rows shaped like
 * chats.repository findAdminMonitorRoster().
 */
import { prisma } from '../../database/prisma.client.js';
import { PLACED_ENROLLMENT_STATUSES } from '../dashboard/dashboard-year.service.js';
import { createdWithin, applyYearPreview } from './chats.year-scope.js';

const nameOfStudent = (s) => `${s.firstName || ''} ${s.lastName || ''}`.trim();

const NO_INCHARGE = 'No class incharge recorded';

const STUDENT_SELECT = {
    id: true,
    firstName: true,
    lastName: true,
    admissionNumber: true,
    parents: { include: { parent: { select: { id: true, userId: true, name: true, phone: true, email: true } } } }
};

export async function findYearMonitorRoster(schoolId, { year, phase, window }, options = {}, tx = prisma) {
    const { classId, sectionId, search, status, teacherId, studentId } = options;
    const past = phase === 'past';
    const inYear = { schoolId, academicYearId: year.id };

    const [enrollments, yearClasses, yearSections, leavingStaff, classes, sections] = await Promise.all([
        tx.studentAcademicYearEnrollment.findMany({
            where: {
                ...inYear,
                isDraft: false,
                // A past year keeps everyone who studied in it (promoted, graduated, left ...).
                ...(past ? {} : { status: { in: PLACED_ENROLLMENT_STATUSES }, classId: { not: null } }),
                ...(classId ? { classId } : {}),
                ...(sectionId ? { sectionId } : {}),
                ...(studentId ? { studentId } : {})
            },
            select: {
                classId: true,
                sectionId: true,
                rollNumber: true,
                student: { select: STUDENT_SELECT }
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
        tx.class.findMany({ where: { schoolId }, select: { id: true, name: true } }),
        tx.section.findMany({ where: { schoolId }, select: { id: true, name: true } })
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

    const classNames = new Map(classes.map((c) => [c.id, c.name]));
    const sectionNames = new Map(sections.map((x) => [x.id, x.name]));

    // Section incharge first, else the class incharge (same precedence as the current year).
    const placed = enrollments.map((e) => {
        const own = inchargeIds(sectionById.get(e.sectionId));
        return { ...e, teacherIds: own.length > 0 ? own : inchargeIds(classById.get(e.classId)) };
    });

    // Past year: also keep conversations with students / teachers no longer on its records.
    const chatted = past
        ? await tx.chatRoom.findMany({
            where: {
                schoolId,
                messages: { some: createdWithin(window) },
                ...(studentId ? { studentId } : {}),
                ...(status ? { status } : {})
            },
            select: { studentId: true, teacherId: true, student: { select: STUDENT_SELECT } }
        })
        : [];
    const placedById = new Map(placed.map((e) => [e.student.id, e]));
    for (const room of chatted) {
        let entry = placedById.get(room.studentId);
        if (!entry) {
            if (classId || sectionId) continue;
            entry = { classId: null, sectionId: null, rollNumber: null, student: room.student, teacherIds: [] };
            placedById.set(room.studentId, entry);
            placed.push(entry);
        }
        if (!entry.teacherIds.includes(room.teacherId)) entry.teacherIds = [...entry.teacherIds, room.teacherId];
    }
    if (teacherId) {
        for (const e of placed) e.teacherIds = e.teacherIds.filter((id) => id === teacherId);
    }
    // Upcoming year lists a student only once a class incharge is assigned.
    const listed = past && !teacherId ? placed : placed.filter((e) => e.teacherIds.length > 0);
    if (listed.length === 0) return [];

    const studentIds = listed.map((e) => e.student.id);
    const teacherIds = [...new Set(listed.flatMap((e) => e.teacherIds))];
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
                messages: { some: createdWithin(window) },
                ...(status ? { status } : {})
            }
        })
    ]);
    const teacherById = new Map(teachers.map((t) => [t.id, t]));
    const yearRooms = await applyYearPreview(schoolId, rooms, window, tx);
    const roomByPair = new Map(yearRooms.map((r) => [`${r.studentId}|${r.teacherId}`, r]));
    const time = (e) => (e.lastMessageTime ? new Date(e.lastMessageTime).getTime() : 0);

    let rows = [];
    for (const e of listed) {
        const yearClass = classById.get(e.classId);
        const yearSection = sectionById.get(e.sectionId);
        const student = {
            ...e.student,
            rollNumber: e.rollNumber,
            classId: e.classId,
            sectionId: e.sectionId,
            class: e.classId
                ? { id: e.classId, name: yearClass?.name || yearClass?.class?.name || classNames.get(e.classId) || null }
                : null,
            section: e.sectionId
                ? { id: e.sectionId, name: yearSection?.name || yearSection?.section?.name || sectionNames.get(e.sectionId) || null }
                : null
        };

        const entries = [];
        // A past-year student without any recorded incharge is still listed.
        const ids = e.teacherIds.length > 0 ? e.teacherIds : [null];
        for (const tId of ids) {
            const teacher = tId ? teacherById.get(tId) : { id: null, name: NO_INCHARGE };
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
