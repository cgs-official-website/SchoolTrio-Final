/**
 * Academic year scoping for the admin Chat Monitor.
 *
 * A ChatRoom (student + teacher) lives across years, so a year is defined by the dates of
 * the messages. A year runs from its start date until the next year starts, so chats sent
 * in the break after its end date stay with that year.
 */
import { prisma } from '../../database/prisma.client.js';
import { NotFoundError } from '../../utils/app-error.js';
import { yearWindow } from '../dashboard/dashboard-year.service.js';
import { formatMessagePreview } from './chats.service.js';

/** { year, phase: 'past' | 'current' | 'future', window: { from, to } } for the selected year. */
export async function resolveMonitorYear(schoolId, academicYearId, tx = prisma) {
    if (!academicYearId) return null;
    const [year, current] = await Promise.all([
        tx.academicYear.findFirst({ where: { schoolId, id: academicYearId } }),
        tx.academicYear.findFirst({ where: { schoolId, isCurrent: true } })
    ]);
    if (!year) throw new NotFoundError('AcademicYear');

    let phase = 'past';
    if (year.isCurrent) phase = 'current';
    else if (current && year.startDate > current.startDate) phase = 'future';

    return { year, phase, window: await monitorWindow(schoolId, year, tx) };
}

/** [year start, next year start). The latest year has no upper limit. */
export async function monitorWindow(schoolId, year, tx = prisma) {
    const [own, next] = await Promise.all([
        yearWindow(schoolId, year, tx),
        tx.academicYear.findFirst({
            where: { schoolId, startDate: { gt: year.startDate } },
            orderBy: { startDate: 'asc' }
        })
    ]);
    const to = next ? (await yearWindow(schoolId, next, tx)).from : new Date('9999-12-31T00:00:00.000Z');
    return { from: own.from, to };
}

export const createdWithin = (window) => ({ createdAt: { gte: window.from, lt: window.to } });

/** Replaces each room's preview with its latest message inside the year. */
export async function applyYearPreview(schoolId, rooms, window, tx = prisma) {
    const ids = rooms.filter((r) => r.hasThread !== false).map((r) => r.id);
    if (ids.length === 0) return rooms;
    const latest = await tx.chatMessage.findMany({
        where: { schoolId, chatRoomId: { in: ids }, ...createdWithin(window) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        distinct: ['chatRoomId']
    });
    const byRoom = new Map(latest.map((m) => [m.chatRoomId, m]));
    return rooms.map((room) => {
        if (room.hasThread === false) return room;
        const message = byRoom.get(room.id);
        return {
            ...room,
            lastMessage: formatMessagePreview(message),
            lastMessageTime: message?.createdAt || null
        };
    });
}
