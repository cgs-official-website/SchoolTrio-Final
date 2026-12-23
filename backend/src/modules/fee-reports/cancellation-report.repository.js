import { prisma } from '../../database/prisma.client.js';
import {
  reportInvoiceYearWhere,
  buildReportStudentClassFilter
} from './report-year.helper.js';

// The invoice report groups in memory, so it reads at most this many cancellations
const MAX_ROWS = 20000;
const YEAR_REL_SELECT = { select: { id: true, label: true } };

const SELECT = {
  id: true,
  studentId: true,
  feeName: true,
  amount: true,
  receiptNumber: true,
  paymentMode: true,
  paidAt: true,
  description: true,
  cancelledByName: true,
  createdAt: true,
  student: {
    select: {
      id: true,
      status: true,
      rollNumber: true,
      admissionNumber: true,
      firstName: true,
      lastName: true,
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } }
    }
  },
  invoice: {
    select: {
      academicYearId: true,
      carriedFromInvoiceId: true,
      customData: true,
      academicYear: YEAR_REL_SELECT,
      feeStructure: {
        select: {
          academicYearId: true,
          academicYear: YEAR_REL_SELECT,
          feeCategory: { select: { id: true, name: true } }
        }
      }
    }
  }
};

const SORTERS = {
  admissionNumber: (d) => [{ student: { admissionNumber: d } }],
  studentName: (d) => [{ student: { firstName: d } }, { student: { lastName: d } }],
  className: (d) => [{ student: { class: { name: d } } }],
  receiptNumber: (d) => [{ receiptNumber: d }],
  paymentMode: (d) => [{ paymentMode: d }],
  cancelDate: (d) => [{ createdAt: d }],
  paidAt: (d) => [{ paidAt: d }],
  feeCategory: (d) => [{ feeName: d }],
  amount: (d) => [{ amount: d }]
};

/** "Bank Transfer" also matches "bank_transfer", "bank-transfer" and "BankTransfer". */
function paymentModeVariants(mode) {
  const spaced = String(mode).trim().replace(/[\s_-]+/g, ' ');
  return [...new Set([spaced, spaced.replace(/ /g, '_'), spaced.replace(/ /g, '-'), spaced.replace(/ /g, '')])];
}

function resolveCancelYearMode(feeYearFilter) {
  if (feeYearFilter === 'ALL') return null;
  if (feeYearFilter === 'PREVIOUS_YEARS') return 'PREVIOUS_YEARS';
  return 'OWN';
}

/** range: { start, end } - the cancel date window (either side can be null). */
function buildWhere(schoolId, range, options = {}) {
  const and = [{ schoolId }];

  const yearMode = resolveCancelYearMode(options.feeYearFilter);
  if (options.yearCtx && yearMode) {
    const yearFilter = reportInvoiceYearWhere(options.yearCtx, yearMode);
    if (yearFilter && Object.keys(yearFilter).length > 0) {
      and.push({ invoice: yearFilter });
    }
  }

  const studentClassFilter = buildReportStudentClassFilter(options.yearCtx, {
    classId: options.classId,
    sectionId: options.sectionId
  });
  if (studentClassFilter) and.push({ student: studentClassFilter });

  if (options.studentId) and.push({ studentId: options.studentId });
  if (options.feeCategoryId) and.push({ invoice: { feeStructure: { feeCategoryId: options.feeCategoryId } } });
  if (options.paymentMode) {
    and.push({
      OR: paymentModeVariants(options.paymentMode).map((m) => ({
        paymentMode: { equals: m, mode: 'insensitive' }
      }))
    });
  }
  const created = {};
  if (range.start) created.gte = range.start;
  if (range.end) created.lt = range.end;
  if (Object.keys(created).length > 0) and.push({ createdAt: created });

  if (options.search && typeof options.search === 'string' && options.search.trim()) {
    const term = options.search.trim();
    and.push({
      OR: [
        { receiptNumber: { contains: term, mode: 'insensitive' } },
        { feeName: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
        {
          student: {
            OR: [
              { firstName: { contains: term, mode: 'insensitive' } },
              { lastName: { contains: term, mode: 'insensitive' } },
              { admissionNumber: { contains: term, mode: 'insensitive' } }
            ]
          }
        }
      ]
    });
  }

  return { AND: and };
}

/** One page, sorted and paged in the database (Category Cancellation: one row per cancelled fee). */
export async function findCancellationPage(schoolId, range, options = {}, tx = prisma) {
  const page = Math.max(1, Number(options.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));
  const where = buildWhere(schoolId, range, options);
  const direction = options.order === 'asc' ? 'asc' : 'desc';
  const sorter = SORTERS[options.sortBy] || SORTERS.cancelDate;

  const [total, cancellations] = await Promise.all([
    tx.feeCancellation.count({ where }),
    tx.feeCancellation.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [...sorter(direction), { id: 'asc' }],
      select: SELECT
    })
  ]);

  return { cancellations, total };
}

export async function findCancellationTotals(schoolId, range, options = {}, tx = prisma) {
  const res = await tx.feeCancellation.aggregate({
    where: buildWhere(schoolId, range, options),
    _sum: { amount: true },
    _count: { _all: true }
  });
  return { count: res._count._all, amount: Number(res._sum.amount ?? 0) };
}

/** Every matching cancellation (Invoice Cancellation groups them by receipt in memory). */
export async function findAllCancellations(schoolId, range, options = {}, tx = prisma) {
  return tx.feeCancellation.findMany({
    where: buildWhere(schoolId, range, options),
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: MAX_ROWS,
    select: SELECT
  });
}

/** Payment modes that appear on matching cancellations, for the Pay Mode filter. */
export async function findCancellationPaymentModes(schoolId, optionsOrTx = {}, maybeTx = prisma) {
  const isTx = Boolean(optionsOrTx && (optionsOrTx.feeCancellation || optionsOrTx.$transaction));
  const options = isTx ? {} : optionsOrTx || {};
  const tx = isTx ? optionsOrTx : maybeTx;

  const where = { schoolId };
  const yearMode = resolveCancelYearMode(options.feeYearFilter);
  if (options.yearCtx && yearMode) {
    const yearFilter = reportInvoiceYearWhere(options.yearCtx, yearMode);
    if (yearFilter && Object.keys(yearFilter).length > 0) {
      where.invoice = yearFilter;
    }
  }

  const rows = await tx.feeCancellation.findMany({
    where,
    distinct: ['paymentMode'],
    select: { paymentMode: true }
  });
  return rows.map((r) => r.paymentMode);
}

/** Read-only active FeeWriteOff entries for the selected year (strictly separated from cancellations). */
export async function findWrittenOffReport(schoolId, range = {}, options = {}, tx = prisma) {
  if (!tx?.feeWriteOff?.findMany) return [];

  const and = [{ schoolId, status: 'ACTIVE' }];
  const yearMode = resolveCancelYearMode(options.feeYearFilter);
  if (options.yearCtx && yearMode) {
    const yearFilter = reportInvoiceYearWhere(options.yearCtx, yearMode);
    if (yearFilter && Object.keys(yearFilter).length > 0) {
      and.push({ invoice: yearFilter });
    }
  }

  const studentClassFilter = buildReportStudentClassFilter(options.yearCtx, {
    classId: options.classId,
    sectionId: options.sectionId
  });
  if (studentClassFilter) and.push({ student: studentClassFilter });
  if (options.studentId) and.push({ studentId: options.studentId });
  if (options.feeCategoryId) and.push({ invoice: { feeStructure: { feeCategoryId: options.feeCategoryId } } });

  const created = {};
  if (range.start) created.gte = range.start;
  if (range.end) created.lt = range.end;
  if (Object.keys(created).length > 0) and.push({ createdAt: created });

  if (options.search && typeof options.search === 'string' && options.search.trim()) {
    const term = options.search.trim();
    and.push({
      OR: [
        { reason: { contains: term, mode: 'insensitive' } },
        { invoice: { feeName: { contains: term, mode: 'insensitive' } } },
        {
          student: {
            OR: [
              { firstName: { contains: term, mode: 'insensitive' } },
              { lastName: { contains: term, mode: 'insensitive' } },
              { admissionNumber: { contains: term, mode: 'insensitive' } }
            ]
          }
        }
      ]
    });
  }

  return tx.feeWriteOff.findMany({
    where: { AND: and },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: MAX_ROWS,
    select: {
      id: true,
      studentId: true,
      invoiceId: true,
      amount: true,
      reason: true,
      writtenOffByName: true,
      createdAt: true,
      academicYearId: true,
      academicYear: YEAR_REL_SELECT,
      student: {
        select: {
          id: true,
          status: true,
          rollNumber: true,
          admissionNumber: true,
          firstName: true,
          lastName: true,
          class: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } }
        }
      },
      invoice: {
        select: {
          id: true,
          feeName: true,
          dueDate: true,
          academicYearId: true,
          carriedFromInvoiceId: true,
          customData: true,
          academicYear: YEAR_REL_SELECT,
          feeStructure: {
            select: {
              academicYearId: true,
              academicYear: YEAR_REL_SELECT,
              feeCategory: { select: { id: true, name: true } }
            }
          }
        }
      }
    }
  });
}