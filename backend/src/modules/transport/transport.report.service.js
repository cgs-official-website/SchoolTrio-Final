import { prisma } from '../../database/prisma.client.js';
import {
    resolveReportYearContext,
    reportInvoiceYearWhere,
    loadStudentPlacementMap,
    resolveStudentPlacement,
    resolveInvoiceYearFields
} from '../fee-reports/report-year.helper.js';

/**
 * Transport report data (Fee Reports -> Transport Report).
 *
 *  - getTransportStudentReport : one row per transport student with father / mother details and the
 *                                transport fee totals (total, concession, paid, due)  -> Bus Fee Report + Bus Summary
 *  - getTransportPaymentReport : one row per PAID transport invoice                    -> Bus Fee Collection + Route Wise Collection
 *
 * Transport invoices are the invoices whose fee name starts with "Transport" (see transport.billing.js).
 * Everything is read-only and tenant scoped.
 */

const TRANSPORT_INVOICE = { feeName: { startsWith: 'Transport', mode: 'insensitive' }, status: { not: 'Cancelled' } };
const YEAR_REL_SELECT = { select: { id: true, label: true } };
const num = (v) => Number(v || 0);
const round2 = (n) => Math.round(n * 100) / 100;
const fullName = (s) => `${s?.firstName || ''} ${s?.lastName || ''}`.trim();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const vehicleNameOf = (v) => v?.customData?.vehicleName || v?.model || v?.registrationNumber || null;
const categoryOf = (s, placement) =>
    s?.customData?.studentCategory ||
    s?.customData?.category ||
    placement?.classCategoryName ||
    s?.class?.category?.name ||
    null;

const netOf = (inv) => num(inv.amount) - (inv.concessions || []).reduce((t, c) => t + num(c.amount), 0);

/** "2026-08-15" -> "August" */
const monthOf = (dueDate) => {
    const m = /^(\d{4})-(\d{2})/.exec(String(dueDate || ''));
    return m ? MONTHS[Number(m[2]) - 1] || '' : '';
};

const parentOf = (links, relation) => {
    const hit = (links || []).find((l) => String(l.relationship || '').toLowerCase() === relation);
    return hit?.parent || null;
};

const studentSelect = {
    id: true,
    rollNumber: true,
    admissionNumber: true,
    firstName: true,
    lastName: true,
    bloodGroup: true,
    status: true,
    customData: true,
    transportRouteId: true,
    busStopId: true,
    class: { select: { id: true, name: true, category: { select: { name: true } } } },
    section: { select: { id: true, name: true } },
    transportRoute: { select: { id: true, name: true, routeNumber: true, vehicle: { select: { registrationNumber: true, model: true, customData: true } } } },
    busStop: { select: { id: true, stopName: true, slabName: true } }
};

const routeFields = (s, yearAssignment = null) => {
    if (yearAssignment) {
        return {
            routeId: yearAssignment.routeId || null,
            routeName: yearAssignment.route?.name || '',
            busNumber: yearAssignment.route?.vehicle?.registrationNumber || yearAssignment.route?.routeNumber || '',
            vehicleName: vehicleNameOf(yearAssignment.route?.vehicle) || '',
            busStopId: yearAssignment.busStopId || null,
            stopName: yearAssignment.busStop?.stopName || '',
            slabName: yearAssignment.busStop?.slabName || ''
        };
    }
    return {
        routeId: s.transportRouteId || null,
        routeName: s.transportRoute?.name || '',
        busNumber: s.transportRoute?.vehicle?.registrationNumber || s.transportRoute?.routeNumber || '',
        vehicleName: vehicleNameOf(s.transportRoute?.vehicle) || '',
        busStopId: s.busStopId || null,
        stopName: s.busStop?.stopName || '',
        slabName: s.busStop?.slabName || ''
    };
};

let warnedMissingAssignmentTable = false;

function isMissingYearAssignmentTableError(err) {
    if (!err || err.code !== 'P2021') return false;
    const t = String(err.meta?.table || err.meta?.modelName || err.message || '').toLowerCase();
    return t.includes('transport_year_assignments');
}

async function loadYearAssignmentMap(schoolId, studentIds, yearIds) {
    const cleanStudentIds = [...new Set((studentIds || []).filter(Boolean))];
    const cleanYearIds = [...new Set((yearIds || []).filter(Boolean))];
    if (!prisma.transportYearAssignment?.findMany || cleanStudentIds.length === 0 || cleanYearIds.length === 0) {
        return new Map();
    }
    let rows = [];
    try {
        rows = await prisma.transportYearAssignment.findMany({
            where: {
                schoolId,
                studentId: { in: cleanStudentIds },
                academicYearId: { in: cleanYearIds },
                status: { in: ['APPROVED', 'ENDED'] }
            },
            select: {
                studentId: true,
                academicYearId: true,
                routeId: true,
                busStopId: true,
                status: true,
                route: { select: { id: true, name: true, routeNumber: true, vehicle: { select: { registrationNumber: true, model: true, customData: true } } } },
                busStop: { select: { id: true, stopName: true, slabName: true } }
            }
        });
    } catch (err) {
        if (isMissingYearAssignmentTableError(err)) {
            if (!warnedMissingAssignmentTable) {
                warnedMissingAssignmentTable = true;
                console.warn('[Transport] transport_year_assignments table missing (P2021); falling back to live Student transport fields.');
            }
            return new Map();
        }
        throw err;
    }
    const map = new Map();
    for (const r of rows) {
        map.set(`${r.studentId}:${r.academicYearId}`, r);
    }
    return map;
}

/** Students on transport (or that have transport invoices) with fee totals. */
export async function getTransportStudentReport(schoolId, query = {}, maybeYearCtx = null) {
    const yearCtx = maybeYearCtx || (await resolveReportYearContext(schoolId, query));
    const targetYearId = yearCtx?.targetYear?.id || null;
    const isUpcoming = yearCtx?.targetYear?.status === 'UPCOMING' && !yearCtx?.targetYear?.isCurrent;

    // 4.8: Upcoming year never invents financial rows; report stays empty until invoices exist
    if (isUpcoming) {
        const invCount = await prisma.invoice.count({
            where: {
                schoolId,
                academicYearId: targetYearId,
                feeName: { startsWith: 'Transport', mode: 'insensitive' },
                status: { not: 'Cancelled' }
            }
        });
        if (invCount === 0) return { data: [] };
    }

    const studentYearFilter = reportInvoiceYearWhere(
        yearCtx,
        yearCtx?.isCurrentYear !== false ? 'OWN_PLUS_PREV_PENDING' : 'OWN'
    );
    const transportInvWhere =
        studentYearFilter && Object.keys(studentYearFilter).length > 0
            ? { ...TRANSPORT_INVOICE, AND: [studentYearFilter] }
            : TRANSPORT_INVOICE;

    const hasYearAssignTable = Boolean(prisma.transportYearAssignment?.findMany && targetYearId);
    const studentWhere =
        !yearCtx?.scopingActive || yearCtx?.isCurrentYear !== false
            ? {
                  schoolId,
                  OR: [{ transportRouteId: { not: null } }, { invoices: { some: transportInvWhere } }]
              }
            : {
                  schoolId,
                  OR: [
                      { invoices: { some: transportInvWhere } },
                      ...(hasYearAssignTable
                          ? [{ transportYearAssignments: { some: { schoolId, academicYearId: targetYearId, status: { in: ['APPROVED', 'ENDED'] } } } }]
                          : [])
                  ]
              };

    const studentQueryOpts = {
        select: {
            ...studentSelect,
            parents: {
                select: { relationship: true, parent: { select: { name: true, phone: true, address: true } } },
                orderBy: { createdAt: 'asc' }
            },
            invoices: {
                where: transportInvWhere,
                select: {
                    amount: true,
                    status: true,
                    academicYearId: true,
                    carriedFromInvoiceId: true,
                    customData: true,
                    academicYear: YEAR_REL_SELECT,
                    feeStructure: {
                        select: {
                            academicYearId: true,
                            academicYear: YEAR_REL_SELECT
                        }
                    },
                    concessions: { where: { status: 'Active' }, select: { amount: true } }
                }
            }
        },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
    };

    let students;
    try {
        students = await prisma.student.findMany({ where: studentWhere, ...studentQueryOpts });
    } catch (err) {
        if (isMissingYearAssignmentTableError(err)) {
            if (!warnedMissingAssignmentTable) {
                warnedMissingAssignmentTable = true;
                console.warn('[Transport] transport_year_assignments table missing (P2021); falling back to legacy transport report query.');
            }
            students = await prisma.student.findMany({
                where: { schoolId, invoices: { some: transportInvWhere } },
                ...studentQueryOpts
            });
        } else {
            throw err;
        }
    }

    const studentIds = students.map((s) => s.id);
    const [placementMap, yearAssignMap] = await Promise.all([
        loadStudentPlacementMap(schoolId, studentIds),
        loadYearAssignmentMap(schoolId, studentIds, targetYearId ? [targetYearId] : [])
    ]);

    const rows = students.map((s) => {
        const father = parentOf(s.parents, 'father') || s.parents?.[0]?.parent || null;
        const mother = parentOf(s.parents, 'mother');
        const total = s.invoices.reduce((t, i) => t + num(i.amount), 0);
        const concession = s.invoices.reduce((t, i) => t + (i.concessions || []).reduce((c, x) => c + num(x.amount), 0), 0);
        const paid = s.invoices.filter((i) => i.status === 'Paid').reduce((t, i) => t + netOf(i), 0);
        const due = s.invoices
            .filter((i) => i.status === 'Pending')
            .reduce((t, i) => t + Math.max(0, netOf(i)), 0);
        const previousPending = s.invoices
            .filter((i) => i.status === 'Pending' && resolveInvoiceYearFields(i, yearCtx).isPreviousDue)
            .reduce((t, i) => t + Math.max(0, netOf(i)), 0);
        const yrAssign = targetYearId ? yearAssignMap.get(`${s.id}:${targetYearId}`) || null : null;
        const mapped = yearCtx?.isCurrentYear === false ? Boolean(yrAssign || s.transportRouteId) : Boolean(s.transportRouteId);
        const placement = resolveStudentPlacement(s, targetYearId, placementMap, yearCtx?.isCurrentYear ?? true);
        return {
            id: s.id,
            admissionNumber: s.admissionNumber,
            studentName: fullName(s),
            category: categoryOf(s, placement) || '',
            classId: placement.classId || s.class?.id || null,
            className: placement.className || '',
            sectionId: placement.sectionId || s.section?.id || null,
            sectionName: placement.sectionName || '',
            rollNumber: placement.rollNumber ?? s.rollNumber ?? null,
            placementYearLabel: placement.placementYearLabel ?? null,
            academicYearId: targetYearId,
            academicYearName: yearCtx?.targetYear?.label || null,
            bloodGroup: s.bloodGroup || '',
            fatherName: father?.name || '',
            fatherPhone: father?.phone || '',
            motherName: mother?.name || '',
            motherPhone: mother?.phone || '',
            address: father?.address || mother?.address || '',
            ...routeFields(s, yrAssign),
            // "Withdraw" = no longer on a bus, or the student record itself is not Active
            transportStatus: mapped && s.status === 'Active' ? 'Active' : 'Withdraw',
            totalAmount: round2(total),
            concession: round2(concession),
            paid: round2(paid),
            due: round2(due),
            previousPending: round2(previousPending)
        };
    });

    return { data: rows };
}

const IST = '+05:30';

/** Every PAID transport invoice (payment) in the date range. */
export async function getTransportPaymentReport(schoolId, query = {}, maybeYearCtx = null) {
    const yearCtx = maybeYearCtx || (await resolveReportYearContext(schoolId, query));
    const paidAt = {};
    if (query.from) paidAt.gte = new Date(`${query.from}T00:00:00.000${IST}`);
    if (query.to) paidAt.lte = new Date(`${query.to}T23:59:59.999${IST}`);

    const yearFilter = reportInvoiceYearWhere(yearCtx, 'CASHBOOK');
    const where = {
        schoolId,
        feeName: { startsWith: 'Transport', mode: 'insensitive' },
        status: 'Paid',
        ...(Object.keys(paidAt).length ? { paidAt } : {})
    };
    if (yearFilter && Object.keys(yearFilter).length > 0) {
        where.AND = [yearFilter];
    }

    const invoices = await prisma.invoice.findMany({
        where,
        select: {
            id: true,
            studentId: true,
            feeName: true,
            amount: true,
            dueDate: true,
            paidAt: true,
            paymentMode: true,
            transactionReference: true,
            receiptNumber: true,
            academicYearId: true,
            carriedFromInvoiceId: true,
            customData: true,
            academicYear: YEAR_REL_SELECT,
            feeStructure: {
                select: {
                    academicYearId: true,
                    academicYear: YEAR_REL_SELECT
                }
            },
            concessions: { where: { status: 'Active' }, select: { amount: true } },
            student: { select: studentSelect }
        },
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }]
    });

    const payStudentIds = invoices.map((i) => i.studentId || i.student?.id);
    const payYearIds = invoices.map((i) => resolveInvoiceYearFields(i, yearCtx).academicYearId);
    const [placementMap, yearAssignMap] = await Promise.all([
        loadStudentPlacementMap(schoolId, payStudentIds),
        loadYearAssignmentMap(schoolId, payStudentIds, payYearIds)
    ]);

    const rows = invoices
        .filter((i) => i.student)
        .map((i) => {
            const yf = resolveInvoiceYearFields(i, yearCtx);
            const yrAssign = yf.academicYearId ? yearAssignMap.get(`${i.student.id}:${yf.academicYearId}`) || null : null;
            const placement = resolveStudentPlacement(
                i.student,
                yf.academicYearId,
                placementMap,
                yearCtx?.isCurrentYear ?? true
            );
            return {
                id: i.id,
                admissionNumber: i.student.admissionNumber,
                studentName: fullName(i.student),
                category: categoryOf(i.student, placement) || '',
                classId: placement.classId || i.student.class?.id || null,
                className: placement.className || '',
                sectionId: placement.sectionId || i.student.section?.id || null,
                sectionName: placement.sectionName || '',
                rollNumber: placement.rollNumber ?? i.student.rollNumber ?? null,
                placementYearLabel: placement.placementYearLabel ?? null,
                ...routeFields(i.student, yrAssign),
                feeName: i.feeName,
                feeMonth: monthOf(i.dueDate),
                dueDate: i.dueDate,
                paidAt: i.paidAt ? i.paidAt.toISOString() : null,
                payMode: i.paymentMode || '',
                invoiceRef: i.receiptNumber || '',
                referenceNo: i.transactionReference || '',
                bank: i.customData?.bank || i.customData?.bankName || '',
                amount: round2(netOf(i)),
                academicYearId: yf.academicYearId,
                academicYearName: yf.academicYearName,
                isArrears: yf.isArrears,
                isCarryForward: yf.isCarryForward
            };
        });

    return { data: rows };
}
