import { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma.client.js';
import { carryForwardInvoiceWhere, earlierYearsWhere } from './invoice-year.helper.js';

/**
 * Invoice Data Access Repository Layer (Phase 4C.6-B1)
 *
 * Strict Multi-Tenant Rules:
 * 1. Every query is filtered explicitly by schoolId.
 * 2. Cross-tenant access is strictly prevented.
 * 3. PostgreSQL Decimal aggregations are calculated directly in database.
 * 4. Supports transaction propagation via optional `tx` client.
 */

export const INVOICE_SELECT_CONFIG = {
  id: true,
  schoolId: true,
  studentId: true,
  feeStructureId: true,
  collectionPeriodId: true,
  academicYearId: true,
  carriedFromInvoiceId: true,
  carryForwardBatchId: true,
  carriedFromInvoice: {
    select: {
      dueDate: true,
      collectionPeriod: { select: { id: true, name: true, dueDate: true, displayOrder: true } }
    }
  },
  feeName: true,
  amount: true,
  dueDate: true,
  status: true,
  paidAt: true,
  paymentMode: true,
  transactionReference: true,
  receiptNumber: true,
  customData: true,
  createdAt: true,
  updatedAt: true,
  academicYear: {
    select: {
      id: true,
      label: true,
      status: true,
      isCurrent: true,
      startDate: true
    }
  },
  student: {
    select: {
      id: true,
      admissionNumber: true,
      firstName: true,
      lastName: true,
      status: true,
      class: {
        select: {
          id: true,
          name: true
        }
      },
      section: {
        select: {
          id: true,
          name: true
        }
      }
    }
  },
  feeStructure: {
    select: {
      id: true,
      name: true,
      amount: true,
      dueDate: true,
      classId: true,
      collectionPeriodId: true,
      feeCategoryId: true,
      academicYearId: true,
      targetType: true,
      customData: true,
      feeCategory: { select: { id: true, name: true, categoryType: true } },
      academicYear: {
        select: {
          id: true,
          label: true,
          status: true,
          isCurrent: true,
          startDate: true
        }
      }
    }
  },
  collectionPeriod: {
    select: {
      id: true,
      name: true,
      dueDate: true,
      displayOrder: true
    }
  },
  // Active concessions given on this fee (deleted ones are Cancelled and never shown)
  concessions: {
    where: { status: 'Active' },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      amount: true,
      valueType: true,
      value: true,
      concessionCategory: { select: { id: true, name: true } }
    }
  }
};

/**
 * Lists invoices with pagination, filtering, search, and relations.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options - Query filters and pagination
 * @param {Object} [tx=prisma]
 * @returns {Promise<{ invoices: Array, total: number }>}
 */
export async function findInvoices(schoolId, options = {}, tx = prisma) {
  const page = Math.max(1, Number(options.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));
  const skip = (page - 1) * limit;

  const where = {
    schoolId
  };

  // Student filter (single or array for parent child-scoping)
  if (options.studentIds && Array.isArray(options.studentIds)) {
    where.studentId = { in: options.studentIds };
  } else if (options.studentId) {
    where.studentId = options.studentId;
  }

  // Class filter: the fee's own class when it has one (single-class fees),
  // otherwise the student's current class (All Student / Section / multi-class fees).
  // Applied after the search block so it never overwrites where.OR / where.AND.
  const classFilter = options.classId
    ? {
      OR: [
        { feeStructure: { classId: options.classId } },
        { feeStructure: { classId: null }, student: { classId: options.classId } }
      ]
    }
    : null;

  // Fee structure filter
  if (options.feeStructureId) {
    where.feeStructureId = options.feeStructureId;
  }

  // Collection period filter
  if (options.collectionPeriodId) {
    where.collectionPeriodId = options.collectionPeriodId;
  }

  // Status filter
  if (options.status) {
    where.status = options.status;
  }

  // Deleted fees are stored as Cancelled; parents never see them
  if (options.excludeCancelled && !options.status) {
    where.status = { not: 'Cancelled' };
  }

  if (options.yearWhere && Object.keys(options.yearWhere).length > 0) {
    where.AND = [...(where.AND || []), options.yearWhere];
  }

  // Overdue filter
  const todayStr = options.currentDate || new Date().toISOString().slice(0, 10);
  if (options.overdue === true) {
    where.status = 'Pending';
    where.dueDate = { lt: todayStr };
  } else if (options.overdue === false) {
    where.OR = [
      { status: { not: 'Pending' } },
      { dueDate: { gte: todayStr } }
    ];
  }

  // Search filter across feeName, student firstName, lastName, admissionNumber
  if (options.search && typeof options.search === 'string' && options.search.trim()) {
    const term = options.search.trim();
    const searchConditions = [
      { feeName: { contains: term, mode: 'insensitive' } },
      {
        student: {
          OR: [
            { firstName: { contains: term, mode: 'insensitive' } },
            { lastName: { contains: term, mode: 'insensitive' } },
            { admissionNumber: { contains: term, mode: 'insensitive' } }
          ]
        }
      }
    ];

    if (where.OR) {
      where.AND = [
        { OR: where.OR },
        { OR: searchConditions }
      ];
      delete where.OR;
    } else {
      where.OR = searchConditions;
    }
  }

  if (classFilter) {
    where.AND = [...(where.AND || []), classFilter];
  }

  if (options.yearWhere && Object.keys(options.yearWhere).length > 0) {
    where.AND = [...(where.AND || []), options.yearWhere];
  }

  const sortOrder = options.order === 'asc' ? 'asc' : 'desc';

  const [total, invoices] = await Promise.all([
    tx.invoice.count({ where }),
    tx.invoice.findMany({
      where,
      skip,
      take: limit,
      orderBy: [
        { createdAt: sortOrder },
        { id: 'asc' }
      ],
      select: INVOICE_SELECT_CONFIG
    })
  ]);

  return { invoices, total };
}

/**
 * Finds a single invoice by ID within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Invoice UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findInvoiceById(schoolId, id, tx = prisma) {
  return tx.invoice.findFirst({
    where: {
      schoolId,
      id
    },
    select: INVOICE_SELECT_CONFIG
  });
}

/**
 * Locks an invoice row exclusively (FOR UPDATE) within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Invoice UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findInvoiceByIdForUpdate(schoolId, id, tx = prisma) {
  const rows = await tx.$queryRaw`
    SELECT id, school_id AS "schoolId", student_id AS "studentId",
           fee_structure_id AS "feeStructureId", collection_period_id AS "collectionPeriodId",
           academic_year_id AS "academicYearId",
           carried_from_invoice_id AS "carriedFromInvoiceId",
           carry_forward_batch_id AS "carryForwardBatchId",
           fee_name AS "feeName", amount, due_date AS "dueDate", status,
           paid_at AS "paidAt", payment_mode AS "paymentMode",
           transaction_reference AS "transactionReference", receipt_number AS "receiptNumber",
           custom_data AS "customData", created_at AS "createdAt", updated_at AS "updatedAt"
    FROM "invoices"
    WHERE "school_id" = ${schoolId}::uuid
      AND "id" = ${id}::uuid
    FOR UPDATE
  `;
  return rows[0] || null;
}

/**
 * Atomically updates an invoice status to Cancelled within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Invoice UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function cancelInvoice(schoolId, id, tx = prisma) {
  return tx.invoice.update({
    where: {
      schoolId_id: {
        schoolId,
        id
      }
    },
    data: {
      status: 'Cancelled'
    },
    select: INVOICE_SELECT_CONFIG
  });
}

/**
 * Atomically settles an invoice payment within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Invoice UUID
 * @param {Object} paymentData - Settlement metadata ({ paidAt, paymentMode, transactionReference, receiptNumber })
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function settleInvoicePayment(schoolId, id, paymentData, tx = prisma) {
  // Late fee (penalty) is kept in customData so no schema change is needed.
  const baseCustom =
    paymentData.existingCustomData && typeof paymentData.existingCustomData === 'object' && !Array.isArray(paymentData.existingCustomData)
      ? paymentData.existingCustomData
      : {};
  const customData = paymentData.lateFee > 0 ? { ...baseCustom, lateFee: paymentData.lateFee } : undefined;

  return tx.invoice.update({
    where: {
      schoolId_id: {
        schoolId,
        id
      }
    },
    data: {
      status: 'Paid',
      paidAt: paymentData.paidAt,
      paymentMode: paymentData.paymentMode,
      transactionReference: paymentData.transactionReference || null,
      receiptNumber: paymentData.receiptNumber || null,
      ...(customData ? { customData } : {})
    },
    select: INVOICE_SELECT_CONFIG
  });
}


/**
 * Finds invoices for a specific student ordered deterministically by due date.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} options - Pagination and status options
 * @param {Object} [tx=prisma]
 * @returns {Promise<{ invoices: Array, total: number }>}
 */
export async function findStudentInvoices(schoolId, studentId, options = {}, tx = prisma) {
  const page = Math.max(1, Number(options.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));
  const skip = (page - 1) * limit;

  const where = {
    schoolId,
    studentId
  };

  if (options.status) {
    where.status = options.status;
  }

  // Deleted fees are stored as Cancelled; parents never see them
  if (options.excludeCancelled && !options.status) {
    where.status = { not: 'Cancelled' };
  }

  if (options.yearWhere && Object.keys(options.yearWhere).length > 0) {
    where.AND = [...(where.AND || []), options.yearWhere];
  }

  const sortOrder = options.order === 'asc' ? 'asc' : 'desc';

  const [total, invoices] = await Promise.all([
    tx.invoice.count({ where }),
    tx.invoice.findMany({
      where,
      skip,
      take: limit,
      orderBy: [
        { dueDate: sortOrder },
        { id: 'asc' }
      ],
      select: INVOICE_SELECT_CONFIG
    })
  ]);

  return { invoices, total };
}

/**
 * Aggregates institutional invoice financial statistics in PostgreSQL NUMERIC/Decimal precision.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [filters={}] - Optional filters (classId, studentId, feeStructureId, collectionPeriodId)
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function aggregateInvoiceStats(schoolId, filters = {}, tx = prisma) {
  const conditions = [Prisma.sql`inv."school_id" = ${schoolId}::uuid`];

  if (filters.studentId) {
    conditions.push(Prisma.sql`inv."student_id" = ${filters.studentId}::uuid`);
  }

  if (filters.feeStructureId) {
    conditions.push(Prisma.sql`inv."fee_structure_id" = ${filters.feeStructureId}::uuid`);
  }

  if (filters.collectionPeriodId) {
    conditions.push(Prisma.sql`inv."collection_period_id" = ${filters.collectionPeriodId}::uuid`);
  }

  if (filters.classId) {
    conditions.push(Prisma.sql`(
      inv."fee_structure_id" IN (SELECT id FROM "fee_structures" WHERE "school_id" = ${schoolId}::uuid AND "class_id" = ${filters.classId}::uuid)
      OR (
        inv."fee_structure_id" IN (SELECT id FROM "fee_structures" WHERE "school_id" = ${schoolId}::uuid AND "class_id" IS NULL)
        AND inv."student_id" IN (SELECT id FROM "students" WHERE "school_id" = ${schoolId}::uuid AND "class_id" = ${filters.classId}::uuid)
      )
    )`);
  }

  if (filters.academicYearId) {
    if (filters.treatUnresolvedAsCurrent) {
      conditions.push(Prisma.sql`(
        COALESCE(inv."academic_year_id", fs_yr."academic_year_id") = ${filters.academicYearId}::uuid
        OR COALESCE(inv."academic_year_id", fs_yr."academic_year_id") IS NULL
      )`);
    } else {
      conditions.push(Prisma.sql`COALESCE(inv."academic_year_id", fs_yr."academic_year_id") = ${filters.academicYearId}::uuid`);
    }
  }

  const whereClause = Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;

  const rows = await tx.$queryRaw`
    SELECT
      COALESCE(SUM(CASE WHEN inv.status != 'Cancelled' THEN inv.amount ELSE 0 END), 0)::text AS "totalExpected",
      COALESCE(SUM(CASE WHEN inv.status = 'Paid' THEN inv.amount ELSE 0 END), 0)::text AS "collectedAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Pending' THEN inv.amount ELSE 0 END), 0)::text AS "outstandingAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Pending' AND inv.due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN inv.amount ELSE 0 END), 0)::text AS "overdueAmount",
      COUNT(CASE WHEN inv.status = 'Paid' THEN 1 END)::int AS "paidCount",
      COUNT(CASE WHEN inv.status = 'Pending' THEN 1 END)::int AS "unpaidCount",
      COUNT(CASE WHEN inv.status = 'Pending' AND inv.due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN 1 END)::int AS "overdueCount",
      COUNT(CASE WHEN inv.status = 'Cancelled' THEN 1 END)::int AS "cancelledCount",
      COUNT(DISTINCT CASE WHEN inv.status = 'Pending' AND inv.student_id IS NOT NULL THEN inv.student_id END)::int AS "unpaidStudentsCount",
      COUNT(DISTINCT CASE WHEN inv.status = 'Pending' AND inv.due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') AND inv.student_id IS NOT NULL THEN inv.student_id END)::int AS "overdueStudentsCount"
    FROM "invoices" inv
    LEFT JOIN "fee_structures" fs_yr ON (inv."fee_structure_id" = fs_yr."id" AND fs_yr."school_id" = ${schoolId}::uuid)
    ${whereClause}
  `;

  const stats = rows[0] || {};
  const totalExpected = Number(stats.totalExpected || 0);
  const collectedAmount = Number(stats.collectedAmount || 0);
  const collectionPercentage = totalExpected > 0 ? Number(((collectedAmount / totalExpected) * 100).toFixed(2)) : 0.0;

  return {
    totalExpected,
    collectedAmount,
    outstandingAmount: Number(stats.outstandingAmount || 0),
    overdueAmount: Number(stats.overdueAmount || 0),
    collectionPercentage,
    paidCount: Number(stats.paidCount || 0),
    unpaidCount: Number(stats.unpaidCount || 0),
    overdueCount: Number(stats.overdueCount || 0),
    cancelledCount: Number(stats.cancelledCount || 0),
    unpaidStudentsCount: Number(stats.unpaidStudentsCount || 0),
    overdueStudentsCount: Number(stats.overdueStudentsCount || 0)
  };
}

/**
 * Aggregates class-wise fee reports inside PostgreSQL.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [filters={}] - Optional filters (collectionPeriodId)
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function aggregateClassWiseReports(schoolId, filters = {}, tx = prisma) {
  const periodCondition = filters.collectionPeriodId
    ? Prisma.sql`AND inv.collection_period_id = ${filters.collectionPeriodId}::uuid`
    : Prisma.empty;

  const rows = await tx.$queryRaw`
    SELECT
      COALESCE(c.id::text, 'unassigned') AS "classId",
      COALESCE(c.name, 'Unassigned Class') AS "className",
      COUNT(inv.id)::int AS "invoiceCount",
      COUNT(DISTINCT inv.student_id)::int AS "studentCount",
      COALESCE(SUM(CASE WHEN inv.status != 'Cancelled' THEN inv.amount ELSE 0 END), 0)::text AS "totalAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Paid' THEN inv.amount ELSE 0 END), 0)::text AS "collectedAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Pending' THEN inv.amount ELSE 0 END), 0)::text AS "outstandingAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Pending' AND inv.due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN inv.amount ELSE 0 END), 0)::text AS "overdueAmount",
      COUNT(CASE WHEN inv.status = 'Paid' THEN 1 END)::int AS "paidCount",
      COUNT(CASE WHEN inv.status = 'Pending' THEN 1 END)::int AS "pendingCount",
      COUNT(CASE WHEN inv.status = 'Pending' AND inv.due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN 1 END)::int AS "overdueCount",
      COUNT(CASE WHEN inv.status = 'Cancelled' THEN 1 END)::int AS "cancelledCount"
    FROM "invoices" inv
    LEFT JOIN "fee_structures" fs ON (inv.fee_structure_id = fs.id AND fs.school_id = ${schoolId}::uuid)
    LEFT JOIN "students" st ON (inv.student_id = st.id AND st.school_id = ${schoolId}::uuid)
    LEFT JOIN "classes" c ON (COALESCE(fs.class_id, st.class_id) = c.id AND c.school_id = ${schoolId}::uuid)
    WHERE inv.school_id = ${schoolId}::uuid
      ${periodCondition}
    GROUP BY c.id, c.name
    ORDER BY c.name ASC NULLS LAST
  `;

  return rows.map(row => {
    const totalAmount = Number(row.totalAmount || 0);
    const collectedAmount = Number(row.collectedAmount || 0);
    const collectionPercentage = totalAmount > 0 ? Number(((collectedAmount / totalAmount) * 100).toFixed(2)) : 0.0;

    return {
      classId: row.classId,
      className: row.className,
      invoiceCount: Number(row.invoiceCount || 0),
      studentCount: Number(row.studentCount || 0),
      totalAmount,
      collectedAmount,
      outstandingAmount: Number(row.outstandingAmount || 0),
      overdueAmount: Number(row.overdueAmount || 0),
      collectionPercentage,
      paidCount: Number(row.paidCount || 0),
      pendingCount: Number(row.pendingCount || 0),
      overdueCount: Number(row.overdueCount || 0),
      cancelledCount: Number(row.cancelledCount || 0)
    };
  });
}

/**
 * Aggregates collection-period-wise fee reports inside PostgreSQL.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function aggregatePeriodWiseReports(schoolId, tx = prisma) {
  const rows = await tx.$queryRaw`
    SELECT
      COALESCE(fcp.id::text, 'null_period') AS "periodId",
      COALESCE(fcp.name, 'General (No Period)') AS "periodName",
      fcp.due_date AS "dueDate",
      COUNT(inv.id)::int AS "invoiceCount",
      COALESCE(SUM(CASE WHEN inv.status != 'Cancelled' THEN inv.amount ELSE 0 END), 0)::text AS "totalAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Paid' THEN inv.amount ELSE 0 END), 0)::text AS "collectedAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Pending' THEN inv.amount ELSE 0 END), 0)::text AS "outstandingAmount",
      COALESCE(SUM(CASE WHEN inv.status = 'Pending' AND inv.due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN inv.amount ELSE 0 END), 0)::text AS "overdueAmount",
      COUNT(CASE WHEN inv.status = 'Paid' THEN 1 END)::int AS "paidCount",
      COUNT(CASE WHEN inv.status = 'Pending' THEN 1 END)::int AS "pendingCount",
      COUNT(CASE WHEN inv.status = 'Pending' AND inv.due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN 1 END)::int AS "overdueCount"
    FROM "invoices" inv
    LEFT JOIN "fee_collection_periods" fcp ON (inv.collection_period_id = fcp.id AND fcp.school_id = ${schoolId}::uuid)
    WHERE inv.school_id = ${schoolId}::uuid
    GROUP BY fcp.id, fcp.name, fcp.due_date, fcp.display_order
    ORDER BY COALESCE(fcp.display_order, 999999) ASC, fcp.name ASC NULLS LAST
  `;

  return rows.map(row => {
    const totalAmount = Number(row.totalAmount || 0);
    const collectedAmount = Number(row.collectedAmount || 0);
    const collectionPercentage = totalAmount > 0 ? Number(((collectedAmount / totalAmount) * 100).toFixed(2)) : 0.0;

    return {
      periodId: row.periodId,
      periodName: row.periodName,
      dueDate: row.dueDate || null,
      invoiceCount: Number(row.invoiceCount || 0),
      totalAmount,
      collectedAmount,
      outstandingAmount: Number(row.outstandingAmount || 0),
      overdueAmount: Number(row.overdueAmount || 0),
      collectionPercentage,
      paidCount: Number(row.paidCount || 0),
      pendingCount: Number(row.pendingCount || 0),
      overdueCount: Number(row.overdueCount || 0)
    };
  });
}

/**
 * Aggregates monthly revenue timeline inside PostgreSQL.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {number} [months=7] - Trailing window in months (1-24)
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<Object>>}
 */
export async function aggregateMonthlyRevenueReports(schoolId, months = 7, tx = prisma) {
  const boundedMonths = Math.min(24, Math.max(1, Number(months) || 7));
  const intervalStr = `${boundedMonths - 1} months`;

  const rows = await tx.$queryRaw`
    SELECT
      TO_CHAR(COALESCE(paid_at, created_at), 'YYYY-MM') AS "month",
      TO_CHAR(COALESCE(paid_at, created_at), 'Mon YYYY') AS "monthName",
      COALESCE(SUM(amount), 0)::text AS "collectedAmount",
      COUNT(id)::int AS "paidCount"
    FROM "invoices"
    WHERE "school_id" = ${schoolId}::uuid
      AND "status" = 'Paid'
      AND COALESCE(paid_at, created_at) >= (DATE_TRUNC('month', CURRENT_DATE) - (${intervalStr})::interval)
    GROUP BY TO_CHAR(COALESCE(paid_at, created_at), 'YYYY-MM'), TO_CHAR(COALESCE(paid_at, created_at), 'Mon YYYY')
    ORDER BY "month" ASC
  `;

  return rows.map(row => ({
    month: row.month,
    monthName: row.monthName,
    collectedAmount: Number(row.collectedAmount || 0),
    paidCount: Number(row.paidCount || 0)
  }));
}

/**
 * Aggregates student invoice balance summary in PostgreSQL NUMERIC/Decimal precision.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object>}
 */
export async function aggregateStudentInvoiceStats(schoolId, studentId, options = {}, tx = prisma) {
  const { earlierYearIds = [], targetYearId = null, isCurrentYear = true, scopingEnabled = true } =
    options && typeof options.executeRaw === 'undefined' && typeof options.$queryRaw === 'undefined'
      ? options
      : {};
  const actualTx =
    options && typeof options.$queryRaw === 'function' ? options : tx;

  const carryForwardSql = Prisma.sql`(i."carried_from_invoice_id" IS NOT NULL OR (i."custom_data"->>'source') = 'CARRY_FORWARD')`;

  const yearCondition =
    targetYearId && scopingEnabled !== false
      ? isCurrentYear
        ? earlierYearIds.length > 0
          ? Prisma.sql`AND (
              COALESCE(i."academic_year_id", fs."academic_year_id") = ${targetYearId}::uuid
              OR COALESCE(i."academic_year_id", fs."academic_year_id") IS NULL
              OR (i.status = 'Pending' AND (
                COALESCE(i."academic_year_id", fs."academic_year_id") IN (${Prisma.join(earlierYearIds.map((id) => Prisma.sql`${id}::uuid`))})
                OR ${carryForwardSql}
              ))
            )`
          : Prisma.sql`AND (
              COALESCE(i."academic_year_id", fs."academic_year_id") = ${targetYearId}::uuid
              OR COALESCE(i."academic_year_id", fs."academic_year_id") IS NULL
              OR (i.status = 'Pending' AND ${carryForwardSql})
            )`
        : Prisma.sql`AND COALESCE(i."academic_year_id", fs."academic_year_id") = ${targetYearId}::uuid`
      : Prisma.empty;

  const prevDueCase =
    earlierYearIds.length > 0
      ? Prisma.sql`(CASE WHEN ${carryForwardSql}
          THEN COALESCE((i."custom_data"->>'carriedFromYearId') IN (${Prisma.join(earlierYearIds)}), TRUE)
          ELSE COALESCE(i."academic_year_id", fs."academic_year_id") IN (${Prisma.join(earlierYearIds.map((id) => Prisma.sql`${id}::uuid`))})
        END)`
      : Prisma.sql`(${carryForwardSql} AND (i."custom_data"->>'carriedFromYearId') IS DISTINCT FROM ${targetYearId || null}::text)`;

  const rows = await actualTx.$queryRaw`
    WITH given AS (
      SELECT invoice_id, SUM(amount) AS total
      FROM "fee_concessions"
      WHERE "school_id" = ${schoolId}::uuid
        AND "student_id" = ${studentId}::uuid
        AND "status" = 'Active'
      GROUP BY invoice_id
    ),
    fees AS (
      SELECT
        i.status AS status,
        i.due_date AS due_date,
        i.amount AS gross,
        COALESCE(g.total, 0) AS conc,
        GREATEST(i.amount - COALESCE(g.total, 0), 0) AS net,
        (${prevDueCase}) AS is_earlier
      FROM "invoices" i
      LEFT JOIN "fee_structures" fs ON (i."fee_structure_id" = fs."id" AND fs."school_id" = ${schoolId}::uuid)
      LEFT JOIN given g ON g.invoice_id = i.id
      WHERE i."school_id" = ${schoolId}::uuid
        AND i."student_id" = ${studentId}::uuid
        AND i.status != 'Cancelled'
        ${yearCondition}
    )
    SELECT
      COALESCE(SUM(CASE WHEN status NOT IN ('CarriedForward', 'WrittenOff') THEN gross ELSE 0 END), 0)::text AS "totalInvoiced",
      COALESCE(SUM(CASE WHEN status NOT IN ('CarriedForward', 'WrittenOff') THEN conc ELSE 0 END), 0)::text AS "concessionAmount",
      COALESCE(SUM(CASE WHEN status = 'Paid' THEN net ELSE 0 END), 0)::text AS "paidAmount",
      COALESCE(SUM(CASE WHEN status = 'Pending' THEN net ELSE 0 END), 0)::text AS "outstandingAmount",
      COALESCE(SUM(CASE WHEN status = 'Pending' AND due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN net ELSE 0 END), 0)::text AS "overdueAmount",
      COUNT(CASE WHEN status = 'Pending' AND net > 0 AND due_date < TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') THEN 1 END)::int AS "overdueCount",
      COUNT(CASE WHEN status = 'Pending' AND net > 0 THEN 1 END)::int AS "unpaidCount",
      COALESCE(SUM(CASE WHEN status = 'Pending' AND is_earlier THEN net ELSE 0 END), 0)::text AS "previousDuesAmount",
      COUNT(CASE WHEN status = 'Pending' AND net > 0 AND is_earlier THEN 1 END)::int AS "previousDuesCount",
      COALESCE(SUM(CASE WHEN status = 'CarriedForward' THEN net ELSE 0 END), 0)::text AS "carriedForwardAmount",
      COALESCE(SUM(CASE WHEN status = 'WrittenOff' THEN net ELSE 0 END), 0)::text AS "writtenOffAmount"
    FROM fees
  `;

  const summary = rows[0] || {};
  const outstandingAmount = Number(summary.outstandingAmount || 0);
  const previousDuesAmount = Number(summary.previousDuesAmount || 0);

  return {
    totalInvoiced: Number(summary.totalInvoiced || 0),
    concessionAmount: Number(summary.concessionAmount || 0),
    paidAmount: Number(summary.paidAmount || 0),
    outstandingAmount,
    overdueAmount: Number(summary.overdueAmount || 0),
    overdueCount: Number(summary.overdueCount || 0),
    unpaidCount: Number(summary.unpaidCount || 0),
    previousDuesAmount,
    previousDuesCount: Number(summary.previousDuesCount || 0),
    currentYearOutstanding: Math.max(0, (Math.round(outstandingAmount * 100) - Math.round(previousDuesAmount * 100)) / 100),
    carriedForwardAmount: Number(summary.carriedForwardAmount || 0),
    writtenOffAmount: Number(summary.writtenOffAmount || 0)
  };
}

/**
 * Derives authorized student IDs for an authenticated parent user within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - Parent User UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<string>>}
 */
export async function findAuthorizedStudentIdsForParent(schoolId, userId, tx = prisma) {
  const profile = await tx.parentProfile.findFirst({
    where: {
      userId,
      schoolId
    },
    select: {
      id: true,
      user: {
        select: {
          isActive: true
        }
      }
    }
  });

  if (!profile || profile.user?.isActive === false) {
    return [];
  }

  const links = await tx.parentStudentLink.findMany({
    where: {
      parentProfileId: profile.id,
      schoolId
    },
    select: {
      studentId: true
    }
  });

  return links.map(l => l.studentId);
}

/**
 * Verifies that a student exists within the specified tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Object|null>}
 */
export async function findStudentInTenant(schoolId, studentId, tx = prisma) {
  return tx.student.findFirst({
    where: {
      id: studentId,
      schoolId
    },
    select: {
      id: true,
      admissionNumber: true,
      firstName: true,
      lastName: true,
      status: true,
      classId: true,
      sectionId: true,
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } }
    }
  });
}


/**
 * Total of the Active concessions given on one fee (used to work out what is really payable).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} invoiceId - Invoice UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>}
 */
export async function sumActiveConcessions(schoolId, invoiceId, tx = prisma) {
  const res = await tx.feeConcession.aggregate({
    where: { schoolId, invoiceId, status: 'Active' },
    _sum: { amount: true }
  });
  return Number(res._sum.amount ?? 0);
}

/**
 * Every fee category of the school, in the order set in Fee Master (payment order, then name).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} [tx=prisma]
 * @returns {Promise<Array<{ id: string, name: string }>>}
 */
export async function findFeeCategories(schoolId, tx = prisma) {
  return tx.feeCategory.findMany({
    where: { schoolId },
    orderBy: [{ paymentOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true }
  });
}

/**
 * Searches all students in a tenant (INCLUDING Transferred, Graduated, Alumni, Inactive)
 * who still have Pending invoices in earlier academic years OR Pending carry-forward opening balances.
 */
export async function findStudentsWithPreviousDues(schoolId, earlierYearIds = [], options = {}, tx = prisma) {
  const page = Math.max(1, Number(options.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));
  const skip = (page - 1) * limit;
  // Only fees that originate in an earlier year are "previous dues". A fee carried forward out of the
  // reference year still belongs to that year.
  const earlierIds = (Array.isArray(earlierYearIds) ? earlierYearIds : []).filter(Boolean);
  const dueBranches = earlierIds.map((id) => ({
    AND: [carryForwardInvoiceWhere(), { customData: { path: ['carriedFromYearId'], equals: id } }]
  }));
  if (earlierIds.length > 0 && !options.carriedOnly) {
    dueBranches.unshift(earlierYearsWhere(earlierIds));
  }
  const dueFilter = {
    schoolId,
    status: 'Pending',
    OR: dueBranches
  };

  const and = [
    { schoolId },
    { invoices: { some: dueFilter } }
  ];

  if (options.status) {
    and.push({ status: options.status });
  }

  if (options.classId) {
    and.push({
      OR: [
        { classId: options.classId },
        { academicYearEnrollments: { some: { schoolId, classId: options.classId, isDraft: false } } }
      ]
    });
  }

  if (options.search && typeof options.search === 'string' && options.search.trim()) {
    const term = options.search.trim();
    and.push({
      OR: [
        { firstName: { contains: term, mode: 'insensitive' } },
        { lastName: { contains: term, mode: 'insensitive' } },
        { admissionNumber: { contains: term, mode: 'insensitive' } }
      ]
    });
  }

  const where = { AND: and };

  const [total, rows] = await Promise.all([
    tx.student.count({ where }),
    tx.student.findMany({
      where,
      skip,
      take: limit,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        admissionNumber: true,
        firstName: true,
        lastName: true,
        status: true,
        photoUrl: true,
        customData: true,
        transportRouteId: true,
        busStopId: true,
        pickupStopId: true,
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        academicYearEnrollments: {
          where: { schoolId, isDraft: false },
          orderBy: [{ academicYear: { startDate: 'desc' } }, { createdAt: 'desc' }],
          take: 1,
          select: {
            academicYearId: true,
            status: true,
            class: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
            academicYear: { select: { id: true, label: true, startDate: true } }
          }
        },
        invoices: {
          where: dueFilter,
          select: {
            id: true,
            amount: true,
            dueDate: true,
            academicYearId: true,
            carriedFromInvoiceId: true,
            customData: true,
            feeStructure: { select: { academicYearId: true } },
            concessions: { where: { status: 'Active' }, select: { amount: true } }
          }
        }
      }
    })
  ]);

  return { rows, total };
}

export async function findSchoolForFeeLedger(schoolId, tx = prisma) {
  if (!tx?.school?.findFirst) return null;
  return tx.school.findFirst({
    where: { id: schoolId },
    select: { name: true, address: true, phone: true, timezone: true }
  });
}

export async function findStudentForFeeLedger(schoolId, studentId, tx = prisma) {
  return tx.student.findFirst({
    where: { schoolId, id: studentId },
    select: {
      id: true,
      admissionNumber: true,
      firstName: true,
      lastName: true,
      status: true,
      customData: true,
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } },
      parents: {
        select: {
          relationship: true,
          parent: { select: { name: true, phone: true } }
        }
      }
    }
  });
}

export async function findInvoicesForFeeLedger(schoolId, studentId, tx = prisma) {
  return tx.invoice.findMany({
    where: { schoolId, studentId, status: { not: 'Cancelled' } },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      feeName: true,
      amount: true,
      dueDate: true,
      status: true,
      paidAt: true,
      paymentMode: true,
      transactionReference: true,
      receiptNumber: true,
      academicYearId: true,
      carriedFromInvoiceId: true,
      carryForwardBatchId: true,
      customData: true,
      academicYear: { select: { id: true, label: true, status: true, isCurrent: true, startDate: true } },
      feeStructure: {
        select: {
          id: true,
          academicYearId: true,
          customData: true,
          academicYear: { select: { id: true, label: true, status: true, isCurrent: true, startDate: true } },
          feeCategory: { select: { id: true, name: true, paymentOrder: true, categoryType: true } }
        }
      },
      concessions: { where: { status: 'Active' }, select: { amount: true, createdAt: true } }
    }
  });
}
