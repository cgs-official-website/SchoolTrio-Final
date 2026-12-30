/**
 * Dashboard numbers for an UPCOMING academic year.
 *
 * The current year dashboard does not use this file. Every value here is read from that
 * year's own records (enrollments, staff roster, year classes, fees, payroll, calendar,
 * notices). Nothing is copied from the current year.
 */
import { prisma } from '../../database/prisma.client.js';
import * as invoiceRepository from '../invoices/invoice.repository.js';
import { NotFoundError, ValidationError } from '../../utils/app-error.js';
import { addDaysIso } from '../../utils/date-range.js';

export const PLACED_ENROLLMENT_STATUSES = ['ACTIVE', 'PROMOTED', 'RETAINED'];
const CONFIRMED_ROSTER_STATUSES = ['CONTINUING', 'NEW'];

/**
 * Returns the year only when it comes after the current year, otherwise null.
 * Decided by dates, not by status: a future year can be 'ACTIVE' without being current.
 */
export async function findUpcomingYear(schoolId, academicYearId, tx = prisma) {
    const year = await tx.academicYear.findFirst({ where: { schoolId, id: academicYearId } });
    if (!year) throw new NotFoundError('AcademicYear');
    if (year.isCurrent) return null;
    const current = await tx.academicYear.findFirst({ where: { schoolId, isCurrent: true } });
    return current && year.startDate > current.startDate ? year : null;
}

/** UTC instant at which the given YYYY-MM-DD begins in the school's timezone. */
function zonedDayStartUtc(ymd, timeZone) {
    const [y, m, d] = ymd.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d);
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric'
    }).formatToParts(new Date(guess));
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    const asZoned = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    return new Date(guess - (asZoned - guess));
}

/** [from, to) instants covering the whole academic year. */
export async function yearWindow(schoolId, year, tx = prisma) {
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } });
    const timeZone = school?.timezone || 'Asia/Kolkata';
    return {
        from: zonedDayStartUtc(year.startDate, timeZone),
        to: zonedDayStartUtc(addDaysIso(year.endDate, 1), timeZone)
    };
}

async function studentStats(schoolId, academicYearId) {
    const base = { schoolId, academicYearId };
    const [total, awaitingConfirmation] = await Promise.all([
        prisma.studentAcademicYearEnrollment.count({
            where: { ...base, isDraft: false, status: { in: PLACED_ENROLLMENT_STATUSES } }
        }),
        prisma.studentAcademicYearEnrollment.count({ where: { ...base, isDraft: true } })
    ]);
    return { total, awaitingConfirmation };
}

async function staffStats(schoolId, academicYearId) {
    const base = { schoolId, academicYearId };
    const [total, awaitingDecision] = await Promise.all([
        prisma.staffAcademicYear.count({ where: { ...base, rosterStatus: { in: CONFIRMED_ROSTER_STATUSES } } }),
        prisma.staffAcademicYear.count({ where: { ...base, rosterStatus: 'PENDING' } })
    ]);
    return { total, awaitingDecision };
}

async function classStats(schoolId, academicYearId) {
    const classes = await prisma.academicYearClass.findMany({
        where: { schoolId, academicYearId },
        select: { _count: { select: { sections: true } } }
    });
    // Same counting rule as the current-year card: each section counts, a class without sections counts once.
    return { total: classes.reduce((sum, c) => sum + (c._count.sections || 1), 0) };
}

async function noticeStats(schoolId, year) {
    const { from, to } = await yearWindow(schoolId, year);
    const where = { schoolId, createdAt: { gte: from, lt: to } };
    const [total, recent] = await Promise.all([
        prisma.notice.count({ where }),
        prisma.notice.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: 3,
            select: { id: true, title: true, content: true, audience: true, createdAt: true }
        })
    ]);
    return { total, recent };
}

async function feeStats(schoolId, academicYearId) {
    const stats = await invoiceRepository.aggregateInvoiceStats(schoolId, {
        academicYearId,
        treatUnresolvedAsCurrent: false
    });
    return {
        totalExpected: stats.totalExpected,
        collectedAmount: stats.collectedAmount,
        outstandingAmount: stats.outstandingAmount,
        collectionPercentage: stats.collectionPercentage
    };
}

async function payrollStats(schoolId, academicYearId) {
    const rows = await prisma.hRPayrollRecord.findMany({
        where: { schoolId, academicYearId },
        select: { month: true },
        distinct: ['month']
    });
    return { months: rows.map((r) => r.month) };
}

async function calendarStats(schoolId, year) {
    const today = new Date().toISOString().slice(0, 10);
    const from = today > year.startDate ? today : year.startDate;
    const total = await prisma.academicCalendarEvent.count({
        where: {
            schoolId,
            date: { lte: year.endDate },
            OR: [{ endDate: { gte: from } }, { endDate: null, date: { gte: from } }]
        }
    });
    return { total };
}

/**
 * @param {string} schoolId
 * @param {string} academicYearId
 * @param {(moduleKey: string) => boolean} canRead - modules the requester may see
 */
export async function getUpcomingYearSummary(schoolId, academicYearId, canRead) {
    const year = await findUpcomingYear(schoolId, academicYearId);
    if (!year) throw new ValidationError('This summary is only available for an upcoming academic year');

    const loaders = [
        ['students', 'students', () => studentStats(schoolId, year.id)],
        ['staff', 'staff', () => staffStats(schoolId, year.id)],
        ['classes', 'classes', () => classStats(schoolId, year.id)],
        ['notices', 'noticeboard', () => noticeStats(schoolId, year)],
        ['fees', 'fees', () => feeStats(schoolId, year.id)],
        ['payroll', 'hr-payroll', () => payrollStats(schoolId, year.id)],
        ['calendar', 'calendar', () => calendarStats(schoolId, year)]
    ].filter(([, moduleKey]) => canRead(moduleKey));

    const results = await Promise.all(loaders.map(([, , load]) => load()));
    return {
        academicYear: { id: year.id, label: year.label },
        ...Object.fromEntries(loaders.map(([key], i) => [key, results[i]]))
    };
}
