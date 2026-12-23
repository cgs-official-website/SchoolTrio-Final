import crypto from 'crypto';
import { prisma } from '../../database/prisma.client.js';
import * as invoiceRepository from './invoice.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
  TenantAccessError
} from '../../utils/app-error.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { getAuthoritativeTodayString } from '../fees/fee.schemas.js';
import { assertAcademicYearWritable } from '../academic-years/year-setup.helper.js';
import {
  invoiceYearWhere,
  earlierYearsWhere,
  carryForwardInvoiceWhere,
  classifyAcademicYear,
  isUpcomingAcademicYear,
  loadSchoolYearMeta,
  resolveEffectiveInvoiceYear,
  countUnresolvedInvoices,
  isCarryForwardInvoice
} from './invoice-year.helper.js';

/**
 * Invoice Domain Business Service Layer (Phase 4C.6-B1)
 *
 * Core Guarantees:
 * 1. Read-only domain: zero mutations to financial state or invoices.
 * 2. Multi-tenant isolation: every operation strictly scoped to `schoolId`.
 * 3. Parent authorization: derived dynamically from ParentStudentLink. Parents cannot read institutional stats or other students' invoices.
 * 4. Snapshot preservation: historical snapshot fields from Invoice are authoritative.
 * 5. Dynamic overdue evaluation: derived from `status === 'Pending' && dueDate < CURRENT_DATE`.
 * 6. Orphan invoice tolerance: safely handles `studentId = null` or `collectionPeriodId = null`.
 */

/**
 * Formats an invoice entity safely for API serialization.
 *
 * @param {Object} inv - Raw invoice record with relations
 * @param {string} todayStr - Current calendar date string (YYYY-MM-DD)
 * @returns {Object}
 */
const toPaise = (v) => Math.round(Number(v || 0) * 100);

const periodKey = (inv) => {
  if (inv.dueDate) return inv.dueDate.slice(0, 7);
  const { month, academicYear } = inv.feeStructure?.customData || {};
  const n = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
    .indexOf(String(month).toLowerCase()) + 1;
  if (!n || !academicYear) return '';
  return `${Number(academicYear.slice(0, 4)) + (n < 4 ? 1 : 0)}-${String(n).padStart(2, '0')}`;
};

export function formatInvoice(inv, todayStr = new Date().toISOString().slice(0, 10), yearMeta = null, referenceYear = null) {
  if (!inv) return null;

  // `amount` is always the original (gross) fee. Concessions reduce what is payable: netAmount = amount - concessionAmount.
  const concessions = Array.isArray(inv.concessions)
    ? inv.concessions.map((c) => ({
      id: c.id,
      amount: Number(c.amount),
      valueType: c.valueType,
      value: Number(c.value),
      category: c.concessionCategory?.name ?? null
    }))
    : [];
  const grossPaise = toPaise(inv.amount);
  const concessionPaise = concessions.reduce((sum, c) => sum + toPaise(c.amount), 0);
  const netPaise = Math.max(grossPaise - concessionPaise, 0);
  const isPaid = inv.status === 'Paid';
  const isPending = inv.status === 'Pending';

  const lateFee = Math.max(Number(inv.customData?.lateFee) || 0, 0);

  // Resolve effective academic year: COALESCE(inv.academicYearId, inv.feeStructure?.academicYearId)
  const fallbackById = new Map();
  if (inv.academicYear?.id) fallbackById.set(inv.academicYear.id, inv.academicYear);
  if (inv.feeStructure?.academicYear?.id) fallbackById.set(inv.feeStructure.academicYear.id, inv.feeStructure.academicYear);
  const effectiveYearMeta = yearMeta || { byId: fallbackById, currentYear: null };
  const yearInfo = resolveEffectiveInvoiceYear(inv, effectiveYearMeta, referenceYear);

  // Viewed from the year it came from, a carried-forward fee is shown as that year's own fee
  // (original name, due date and term), not as an opening balance.
  const sameYear = yearInfo.isSameYearCarry;
  const original = sameYear ? inv.carriedFromInvoice : null;
  const feeName = (sameYear && inv.customData?.originalFeeName) || inv.feeName;
  const dueDate = original?.dueDate || inv.dueDate;
  const collectionPeriod = original?.collectionPeriod || inv.collectionPeriod;

  // A fee with nothing left to pay (fully concessed) or non-Pending status is never overdue
  const isOverdue =
    isPending && typeof dueDate === 'string' && dueDate < todayStr && netPaise > 0;

  return {
    id: inv.id,
    schoolId: inv.schoolId,
    studentId: inv.studentId || null,
    feeStructureId: inv.feeStructureId,
    collectionPeriodId: collectionPeriod?.id || inv.collectionPeriodId || null,
    academicYearId: yearInfo.academicYearId,
    academicYearName: (sameYear && yearInfo.carriedFromYearLabel) || yearInfo.academicYearName,
    academicYearStatus: yearInfo.academicYearStatus,
    academicYearIsCurrent: yearInfo.academicYearIsCurrent,
    yearResolution: yearInfo.yearResolution,
    isPreviousDue: yearInfo.isPreviousDue,
    isPreviousYearFee: yearInfo.isPreviousYearFee,
    carriedFromYearId: yearInfo.carriedFromYearId || null,
    carriedFromYearLabel: yearInfo.carriedFromYearLabel || null,
    carriedFromInvoiceId: inv.carriedFromInvoiceId || null,
    carryForwardBatchId: inv.carryForwardBatchId || null,
    isCarryForward: isCarryForwardInvoice(inv),
    feeName,
    feeCategory: inv.feeStructure?.feeCategory?.name ?? null,
    feeCategoryId: inv.feeStructure?.feeCategoryId ?? null,
    amount: inv.amount !== null && inv.amount !== undefined ? Number(inv.amount) : 0,
    concessionAmount: concessionPaise / 100,
    netAmount: netPaise / 100,
    balance: isPending ? netPaise / 100 : 0,
    paidAmount: isPaid ? netPaise / 100 : 0,
    lateFee,
    concessions,
    periodKey: periodKey(inv),
    dueDate,
    status: inv.status,
    isOverdue,
    paidAt: inv.paidAt || null,
    paymentMode: inv.paymentMode || null,
    transactionReference: inv.transactionReference || null,
    receiptNumber: inv.receiptNumber || null,
    customData: inv.customData || null,
    createdAt: inv.createdAt,
    updatedAt: inv.updatedAt,
    student: inv.student
      ? {
        id: inv.student.id,
        admissionNumber: inv.student.admissionNumber,
        firstName: inv.student.firstName,
        lastName: inv.student.lastName,
        status: inv.student.status,
        class: inv.student.class ? { id: inv.student.class.id, name: inv.student.class.name } : null,
        section: inv.student.section ? { id: inv.student.section.id, name: inv.student.section.name } : null
      }
      : null,
    feeStructure: inv.feeStructure
      ? {
        id: inv.feeStructure.id,
        name: inv.feeStructure.name,
        amount: inv.feeStructure.amount !== null && inv.feeStructure.amount !== undefined ? Number(inv.feeStructure.amount) : 0,
        dueDate: inv.feeStructure.dueDate,
        classId: inv.feeStructure.classId,
        collectionPeriodId: inv.feeStructure.collectionPeriodId || null
      }
      : null,
    collectionPeriod: collectionPeriod
      ? {
        id: collectionPeriod.id,
        name: collectionPeriod.name,
        dueDate: collectionPeriod.dueDate,
        displayOrder: collectionPeriod.displayOrder
      }
      : null
  };
}

/**
 * Lists invoices with pagination, filtering, search, and parent child-scoping.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Express request query
 * @param {Object} requester - Authenticated user context
 * @returns {Promise<{ invoices: Array, pagination: Object }>}
 */
export async function listInvoices(schoolId, query = {}, requester = null, yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list invoices');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const isParent = requester?.systemRole === SYSTEM_ROLES.PARENT || requester?.role === SYSTEM_ROLES.PARENT;

  const [yearMeta, unresolvedYearCount] = await Promise.all([
    loadSchoolYearMeta(schoolId),
    countUnresolvedInvoices(schoolId)
  ]);

  let targetYear = null;
  if (query.academicYearId) {
    targetYear = yearMeta.byId.get(query.academicYearId) || null;
    if (!targetYear) throw new NotFoundError('AcademicYear');
  } else if (yearOptions?.yearScope) {
    targetYear = yearMeta.byId.get(yearOptions.yearScope.id) || yearOptions.yearScope;
  } else {
    targetYear = yearMeta.currentYear;
  }

  const effectiveYearOpts = {
    scopingEnabled: query.academicYearId ? true : yearOptions?.scopingEnabled !== false,
    rawHeader: query.academicYearId || yearOptions?.rawHeader || null
  };

  let yearWhere = {};
  if (targetYear && (effectiveYearOpts.scopingEnabled || effectiveYearOpts.rawHeader)) {
    const baseWhere = invoiceYearWhere(targetYear, effectiveYearOpts);
    const earlierIds = yearMeta.earlierYearsFor(targetYear).map((y) => y.id);
    if (query.includePreviousDues && (targetYear.isCurrent || isParent) && baseWhere && Object.keys(baseWhere).length > 0) {
      const branches = [baseWhere, { AND: [{ status: 'Pending' }, carryForwardInvoiceWhere()] }];
      if (targetYear.isCurrent) {
        branches.push({
          AND: [
            { status: 'Paid' },
            carryForwardInvoiceWhere(),
            { customData: { path: ['carriedFromYearId'], equals: targetYear.id } }
          ]
        });
      }
      if (earlierIds.length > 0) {
        branches.push({ AND: [{ status: 'Pending' }, earlierYearsWhere(earlierIds)] });
      }
      yearWhere = { OR: branches };
    } else {
      yearWhere = baseWhere;
    }
  }

  const options = {
    page,
    limit,
    classId: query.classId,
    feeStructureId: query.feeStructureId,
    collectionPeriodId: query.collectionPeriodId,
    // Parents never see deleted (Cancelled) fees
    status: isParent && query.status === 'Cancelled' ? undefined : query.status,
    excludeCancelled: isParent,
    overdue: query.overdue,
    search: query.search ? query.search.trim() : undefined,
    order: query.order || 'desc',
    yearWhere
  };

  // Parent Child-Scope Authorization
  if (isParent) {
    const userId = requester.userId || requester.id;
    const authorizedStudentIds = await invoiceRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (authorizedStudentIds.length === 0) {
      return {
        invoices: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 1,
          hasNextPage: false,
          hasPrevPage: false
        },
        meta: { academicYear: targetYear, unresolvedYearCount }
      };
    }

    if (query.studentId) {
      if (!authorizedStudentIds.includes(query.studentId)) {
        return {
          invoices: [],
          pagination: {
            page,
            limit,
            total: 0,
            totalPages: 1,
            hasNextPage: false,
            hasPrevPage: false
          },
          meta: { academicYear: targetYear, unresolvedYearCount }
        };
      }
      options.studentId = query.studentId;
    } else {
      options.studentIds = authorizedStudentIds;
    }
  } else {
    // Institutional staff
    if (query.studentId) {
      options.studentId = query.studentId;
    }
  }

  const { invoices, total } = await invoiceRepository.findInvoices(schoolId, options);
  const totalPages = Math.ceil(total / limit) || 1;
  const todayStr = new Date().toISOString().slice(0, 10);

  return {
    invoices: invoices.map(inv => formatInvoice(inv, todayStr, yearMeta, targetYear)),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    },
    meta: {
      academicYear: targetYear,
      unresolvedYearCount
    }
  };
}

/**
 * Retrieves a single invoice by ID with strict tenant and parent authorization.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Invoice UUID
 * @param {Object} requester - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function getInvoiceById(schoolId, id, requester = null, _yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve invoice');
  }

  const [invoice, yearMeta] = await Promise.all([
    invoiceRepository.findInvoiceById(schoolId, id),
    loadSchoolYearMeta(schoolId)
  ]);
  if (!invoice) {
    throw new NotFoundError('Invoice');
  }

  const isParent = requester?.systemRole === SYSTEM_ROLES.PARENT || requester?.role === SYSTEM_ROLES.PARENT;

  if (isParent) {
    if (!invoice.studentId) {
      // Orphan invoices are inaccessible to parents
      throw new NotFoundError('Invoice');
    }

    const userId = requester.userId || requester.id;
    const authorizedStudentIds = await invoiceRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (!authorizedStudentIds.includes(invoice.studentId)) {
      // Never disclose existence of invoice belonging to another student
      throw new NotFoundError('Invoice');
    }
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  return formatInvoice(invoice, todayStr, yearMeta, yearMeta.currentYear);
}

/**
 * Retrieves aggregate institutional financial statistics.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Optional query filters
 * @param {Object} requester - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function getInvoiceStats(schoolId, query = {}, requester = null, yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve invoice stats');
  }

  const role = requester?.systemRole || requester?.role;
  if (role === SYSTEM_ROLES.PARENT || role === SYSTEM_ROLES.STUDENT) {
    throw new ForbiddenError('Parents and students are not authorized to view institutional financial statistics');
  }

  const yearMeta = await loadSchoolYearMeta(schoolId);
  const targetYear = query.academicYearId
    ? yearMeta.byId.get(query.academicYearId) || null
    : yearOptions?.yearScope || null;
  if (query.academicYearId && !targetYear) {
    throw new NotFoundError('AcademicYear');
  }

  const scopingActive = Boolean(query.academicYearId || (yearOptions?.scopingEnabled !== false) || yearOptions?.rawHeader);

  const filters = {
    classId: query.classId,
    studentId: query.studentId,
    feeStructureId: query.feeStructureId,
    collectionPeriodId: query.collectionPeriodId,
    ...(scopingActive && targetYear
      ? {
        academicYearId: targetYear.id,
        treatUnresolvedAsCurrent: Boolean(targetYear.isCurrent)
      }
      : {})
  };

  return invoiceRepository.aggregateInvoiceStats(schoolId, filters);
}

/**
 * Retrieves class-wise fee reports.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Optional query filters (collectionPeriodId)
 * @param {Object} requester - Authenticated user context
 * @returns {Promise<Array<Object>>}
 */
export async function getClassWiseReports(schoolId, query = {}, requester = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve class-wise fee reports');
  }

  const role = requester?.systemRole || requester?.role;
  if (role === SYSTEM_ROLES.PARENT || role === SYSTEM_ROLES.STUDENT) {
    throw new ForbiddenError('Parents and students are not authorized to view institutional fee reports');
  }

  const filters = {
    collectionPeriodId: query.collectionPeriodId
  };

  return invoiceRepository.aggregateClassWiseReports(schoolId, filters);
}

/**
 * Retrieves collection-period-wise fee reports.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} requester - Authenticated user context
 * @returns {Promise<Array<Object>>}
 */
export async function getPeriodWiseReports(schoolId, requester = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve period-wise fee reports');
  }

  const role = requester?.systemRole || requester?.role;
  if (role === SYSTEM_ROLES.PARENT || role === SYSTEM_ROLES.STUDENT) {
    throw new ForbiddenError('Parents and students are not authorized to view institutional fee reports');
  }

  return invoiceRepository.aggregatePeriodWiseReports(schoolId);
}

/**
 * Retrieves monthly revenue timeline report.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Optional query parameters (months)
 * @param {Object} requester - Authenticated user context
 * @returns {Promise<Array<Object>>}
 */
export async function getMonthlyRevenueReports(schoolId, query = {}, requester = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve monthly revenue reports');
  }

  const role = requester?.systemRole || requester?.role;
  if (role === SYSTEM_ROLES.PARENT || role === SYSTEM_ROLES.STUDENT) {
    throw new ForbiddenError('Parents and students are not authorized to view institutional revenue reports');
  }

  const months = query.months !== undefined ? Number(query.months) : 7;
  return invoiceRepository.aggregateMonthlyRevenueReports(schoolId, months);
}

/**
 * Retrieves student invoice timeline history and balance summary.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {Object} query - Pagination and filter query
 * @param {Object} requester - Authenticated user context
 * @returns {Promise<{ invoices: Array, pagination: Object, summary: Object }>}
 */
export async function getStudentInvoices(schoolId, studentId, query = {}, requester = null, yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve student invoices');
  }

  // 1. Verify student exists in tenant
  const student = await invoiceRepository.findStudentInTenant(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  // 2. Check parent authorization
  const isParent = requester?.systemRole === SYSTEM_ROLES.PARENT || requester?.role === SYSTEM_ROLES.PARENT;
  if (isParent) {
    const userId = requester.userId || requester.id;
    const authorizedStudentIds = await invoiceRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (!authorizedStudentIds.includes(studentId)) {
      throw new NotFoundError('Student');
    }
  }

  const [yearMeta, unresolvedYearCount] = await Promise.all([
    loadSchoolYearMeta(schoolId),
    countUnresolvedInvoices(schoolId)
  ]);

  let targetYear = null;
  if (query.academicYearId) {
    targetYear = yearMeta.byId.get(query.academicYearId) || null;
    if (!targetYear) throw new NotFoundError('AcademicYear');
  } else if (yearOptions?.yearScope) {
    targetYear = yearMeta.byId.get(yearOptions.yearScope.id) || yearOptions.yearScope;
  } else {
    targetYear = yearMeta.currentYear;
  }

  const scopingActive = Boolean(query.academicYearId || (yearOptions?.scopingEnabled !== false) || yearOptions?.rawHeader);
  const earlierYears = targetYear ? yearMeta.earlierYearsFor(targetYear) : [];
  const earlierYearIds = earlierYears.map((y) => y.id);

  // Current year (or parent view) includes Pending previous-year dues by default unless explicitly opted out.
  // Non-current past or upcoming views are scoped strictly to that year unless includePreviousDues=true.
  const includePreviousDues =
    query.includePreviousDues !== undefined
      ? Boolean(query.includePreviousDues)
      : Boolean(!targetYear || targetYear.isCurrent || isParent);

  let yearWhere = {};
  if (!query.includeHistorical && scopingActive && targetYear) {
    const baseWhere = invoiceYearWhere(targetYear, {
      scopingEnabled: true,
      rawHeader: query.academicYearId || yearOptions?.rawHeader || null
    });
    if (includePreviousDues && (targetYear.isCurrent || isParent)) {
      const branches = [
        baseWhere,
        { AND: [{ status: 'Pending' }, carryForwardInvoiceWhere()] },
        {
          AND: [
            { status: 'Paid' },
            carryForwardInvoiceWhere(),
            { customData: { path: ['carriedFromYearId'], equals: targetYear.id } }
          ]
        }
      ];
      if (earlierYearIds.length > 0) {
        branches.push({ AND: [{ status: 'Pending' }, earlierYearsWhere(earlierYearIds)] });
      }
      yearWhere = { OR: branches };
    } else {
      yearWhere = baseWhere;
    }
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));

  const options = {
    page,
    limit,
    status: isParent && query.status === 'Cancelled' ? undefined : query.status,
    excludeCancelled: isParent,
    order: query.order || 'desc',
    yearWhere
  };

  const [invoicesResult, summary] = await Promise.all([
    invoiceRepository.findStudentInvoices(schoolId, studentId, options),
    invoiceRepository.aggregateStudentInvoiceStats(schoolId, studentId, {
      earlierYearIds,
      targetYearId: targetYear?.id || null,
      isCurrentYear: targetYear ? Boolean(targetYear.isCurrent) : true,
      scopingEnabled: query.includeHistorical ? false : scopingActive
    })
  ]);

  const totalPages = Math.ceil(invoicesResult.total / limit) || 1;
  const todayStr = new Date().toISOString().slice(0, 10);

  return {
    invoices: invoicesResult.invoices.map(inv => formatInvoice(inv, todayStr, yearMeta, targetYear || yearMeta.currentYear)),
    pagination: {
      page,
      limit,
      total: invoicesResult.total,
      totalPages,
      hasNextPage: page * limit < invoicesResult.total,
      hasPrevPage: page > 1
    },
    summary: {
      ...summary,
      unresolvedYearCount
    },
    meta: {
      academicYear: targetYear,
      currentYear: yearMeta.currentYear,
      yearClassification: classifyAcademicYear(targetYear, yearMeta.currentYear),
      isUpcomingReadOnly: classifyAcademicYear(targetYear, yearMeta.currentYear) === 'UPCOMING',
      isPastReadOnly: ['PAST', 'CLOSED'].includes(classifyAcademicYear(targetYear, yearMeta.currentYear)),
      unresolvedYearCount
    }
  };
}

/**
 * Searches all students in a tenant (including Transferred / Graduated / Inactive students)
 * who have Pending invoices in earlier academic years.
 */
export async function getPreviousDuesStudents(schoolId, query = {}, requester = null, yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to search previous dues students');
  }

  const role = requester?.systemRole || requester?.role;
  if (role === SYSTEM_ROLES.PARENT || role === SYSTEM_ROLES.STUDENT) {
    throw new ForbiddenError('Only institutional staff can search students with previous dues');
  }

  const yearMeta = await loadSchoolYearMeta(schoolId);
  let referenceYear = yearMeta.currentYear;
  if (query.academicYearId) {
    referenceYear = yearMeta.byId.get(query.academicYearId) || null;
    if (!referenceYear) throw new NotFoundError('AcademicYear');
  } else if (!referenceYear && yearOptions?.yearScope) {
    referenceYear = yearOptions.yearScope;
  }

  const earlierYears = referenceYear ? yearMeta.earlierYearsFor(referenceYear) : [];
  const earlierYearIds = earlierYears.map((y) => y.id);

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));

  const { rows, total } = await invoiceRepository.findStudentsWithPreviousDues(schoolId, earlierYearIds, {
    // An upcoming year only holds what has been carried into it
    carriedOnly: Boolean(referenceYear) && isUpcomingAcademicYear(referenceYear, yearMeta.currentYear),
    page,
    limit,
    search: query.search,
    classId: query.classId,
    status: query.status
  });

  const students = rows.map((st) => {
    let duesPaise = 0;
    const yearLabels = [];
    const seenYears = new Set();

    for (const inv of st.invoices || []) {
      const concPaise = (inv.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
      duesPaise += Math.max(0, toPaise(inv.amount) - concPaise);
      const isCF = isCarryForwardInvoice(inv);
      const cfFromId = inv.customData?.carriedFromYearId || null;
      const cfFromLabel = inv.customData?.carriedFromYearLabel || (cfFromId ? yearMeta.byId.get(cfFromId)?.label : null);
      if (isCF && cfFromLabel) {
        const labelText = `${cfFromLabel} (Opening Balance)`;
        if (!seenYears.has(labelText)) {
          seenYears.add(labelText);
          const cfYr = cfFromId ? yearMeta.byId.get(cfFromId) : null;
          yearLabels.push({ label: labelText, startDate: cfYr?.startDate || labelText });
        }
      } else {
        const yrId = inv.academicYearId || inv.feeStructure?.academicYearId || null;
        const yr = yrId ? yearMeta.byId.get(yrId) : null;
        if (yr?.label && !seenYears.has(yr.label)) {
          seenYears.add(yr.label);
          yearLabels.push(yr);
        }
      }
    }

    yearLabels.sort((a, b) => String(a.startDate || a.label).localeCompare(String(b.startDate || b.label)));
    const latestEnroll = (st.academicYearEnrollments || [])[0] || null;
    const lastEnrollment = latestEnroll
      ? {
        academicYearId: latestEnroll.academicYearId,
        academicYearLabel: latestEnroll.academicYear?.label || null,
        className: latestEnroll.class?.name || st.class?.name || null,
        sectionName: latestEnroll.section?.name || st.section?.name || null,
        status: latestEnroll.status
      }
      : st.class
        ? {
          academicYearId: null,
          academicYearLabel: null,
          className: st.class.name,
          sectionName: st.section?.name || null,
          status: st.status
        }
        : null;

    return {
      id: st.id,
      admissionNumber: st.admissionNumber,
      firstName: st.firstName,
      lastName: st.lastName,
      status: st.status,
      photoUrl: st.photoUrl || null,
      customData: st.customData || null,
      transportRouteId: st.transportRouteId || null,
      busStopId: st.busStopId || null,
      pickupStopId: st.pickupStopId || null,
      class: st.class || (latestEnroll?.class ? { id: latestEnroll.class.id, name: latestEnroll.class.name } : null),
      section: st.section || (latestEnroll?.section ? { id: latestEnroll.section.id, name: latestEnroll.section.name } : null),
      previousDuesCount: (st.invoices || []).length,
      previousDuesAmount: duesPaise / 100,
      previousDueYears: yearLabels.map((y) => y.label),
      lastEnrollment
    };
  });

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    students,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    },
    meta: {
      referenceYear,
      earlierYears
    }
  };
}

/**
 * Cancels a pending invoice under an exclusive PostgreSQL row lock.
 *
 * State Machine & Invariants:
 * 1. Only 'Pending' invoices without payment metadata can be cancelled.
 * 2. 'Paid' invoices reject cancellation with 409 ConflictError.
 * 3. Already 'Cancelled' invoices reject cancellation with 409 ConflictError.
 * 4. Pending invoices containing payment metadata reject cancellation with 409 ConflictError.
 * 5. Snapshot fields (feeName, amount, dueDate, etc.) remain 100% immutable.
 * 6. Non-blocking audit log is dispatched post-commit.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Invoice UUID
 * @param {Object} [data={}] - Cancellation payload ({ reason })
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<Object>} Formatted cancelled invoice
 */
export async function cancelInvoice(schoolId, id, data = {}, actor = null, yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to cancel invoice');
  }

  if (yearOptions?.yearScope) {
    assertAcademicYearWritable(yearOptions.yearScope);
    if (!yearOptions.yearScope.isCurrent) {
      throw new ConflictError(`Cannot modify invoices outside the current academic year (${yearOptions.yearScope.label})`);
    }
  }

  let cancelledInvoice = null;

  await prisma.$transaction(async (tx) => {
    // 1. Acquire exclusive row lock before verifying state
    const existing = await invoiceRepository.findInvoiceByIdForUpdate(schoolId, id, tx);
    if (!existing) {
      throw new NotFoundError('Invoice');
    }

    // Closed-year write guard
    const effYearId = existing.academicYearId || (
      await tx.feeStructure.findFirst({
        where: { schoolId, id: existing.feeStructureId },
        select: { academicYearId: true }
      })
    )?.academicYearId || null;
    if (effYearId && tx.academicYear?.findFirst) {
      const invYear = await tx.academicYear.findFirst({
        where: { schoolId, id: effYearId },
        select: { id: true, label: true, status: true, isCurrent: true }
      });
      if (invYear) {
        assertAcademicYearWritable(invYear);
      }
    }

    // 2. State machine guards
    if (existing.status === 'Paid') {
      throw new ConflictError('Cannot cancel invoice because it has already been paid');
    }

    if (existing.status === 'Cancelled') {
      throw new ConflictError('Invoice is already cancelled');
    }

    if (existing.status === 'CarriedForward') {
      throw new ConflictError('Cannot cancel an invoice that has been carried forward');
    }

    if (existing.status === 'WrittenOff') {
      throw new ConflictError('Cannot cancel an invoice that has been written off');
    }

    if (existing.status !== 'Pending') {
      throw new ConflictError(`Cannot cancel invoice with status '${existing.status}'`);
    }

    // 3. Payment metadata guard
    if (
      existing.paidAt ||
      existing.paymentMode ||
      existing.transactionReference ||
      existing.receiptNumber
    ) {
      throw new ConflictError('Cannot cancel invoice with associated payment metadata');
    }

    // 4. Atomic status update
    cancelledInvoice = await invoiceRepository.cancelInvoice(schoolId, id, tx);
  });

  // 5. Post-commit non-blocking audit log dispatch
  try {
    await createAuditLog({
      schoolId,
      entityType: 'Invoice',
      entityId: id,
      actionPerformed: 'CANCEL_INVOICE',
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields: {
        status: {
          old: 'Pending',
          new: 'Cancelled'
        },
        ...(data.reason && { reason: data.reason.trim() })
      }
    });
  } catch (err) {
    console.error('[AUDIT LOG WARNING] Failed to record cancellation audit log:', err.message);
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  return formatInvoice(cancelledInvoice, todayStr);
}

/**
 * Generates a high-entropy deterministic receipt number.
 *
 * @returns {string} e.g. "REC-20260910-A9F21B"
 */
export function generateReceiptNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `REC-${datePart}-${randPart}`;
}

/**
 * Settles an invoice payment under an exclusive PostgreSQL row lock.
 *
 * State Machine & Invariants:
 * 1. Only 'Pending' invoices can be settled.
 * 2. 'Cancelled' invoices reject payment with 409 ConflictError.
 * 3. Already 'Paid' invoices with matching transactionReference return 200 OK (idempotent retry).
 * 4. Already 'Paid' invoices without matching transactionReference reject with 409 ConflictError.
 * 5. Parent callers are dynamically verified against ParentStudentLink. Orphan/unlinked invoices return 404.
 * 6. Non-blocking audit log is dispatched post-commit.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Invoice UUID
 * @param {Object} [data={}] - Settlement payload ({ paymentMode, transactionReference, receiptNumber, paidAt, amount })
 * @param {Object} [actor=null] - Authenticated user context
 * @returns {Promise<Object>} Formatted paid invoice
 */
export async function payInvoice(schoolId, id, data = {}, actor = null, yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to record payment');
  }

  const isParent = actor?.systemRole === SYSTEM_ROLES.PARENT || actor?.role === SYSTEM_ROLES.PARENT;

  // Parent child-scope authorization preliminary check
  if (isParent) {
    const userId = actor.userId || actor.id;
    const authorizedStudentIds = await invoiceRepository.findAuthorizedStudentIdsForParent(schoolId, userId);

    if (authorizedStudentIds.length === 0) {
      throw new NotFoundError('Invoice');
    }
  }

  let settledInvoice = null;
  let isIdempotentRetry = false;
  let auditMetadata = null;

  await prisma.$transaction(async (tx) => {
    // 1. Acquire exclusive row lock before verifying state
    const existing = await invoiceRepository.findInvoiceByIdForUpdate(schoolId, id, tx);
    if (!existing) {
      throw new NotFoundError('Invoice');
    }

    // 2. Parent child-scope verification against locked invoice
    if (isParent) {
      if (!existing.studentId) {
        throw new NotFoundError('Invoice');
      }
      const userId = actor.userId || actor.id;
      const authorizedStudentIds = await invoiceRepository.findAuthorizedStudentIdsForParent(schoolId, userId, tx);
      if (!authorizedStudentIds.includes(existing.studentId)) {
        throw new NotFoundError('Invoice');
      }
    }

    // 2b. Resolve invoice's effective year & carry-forward flag inside the transaction.
    // Rule: Upcoming-year invoices cannot be paid EXCEPT carry-forward opening-balance invoices,
    // which are arrears by nature and payable even while their target year is UPCOMING.
    const fsRow = await tx.feeStructure?.findFirst?.({
      where: { schoolId, id: existing.feeStructureId },
      select: {
        academicYearId: true,
        customData: true,
        feeCategory: { select: { name: true, categoryType: true } }
      }
    });
    const isCarried = isCarryForwardInvoice({ ...existing, feeStructure: fsRow });
    const currentYear = tx.academicYear?.findFirst
      ? await tx.academicYear.findFirst({
        where: { schoolId, isCurrent: true },
        select: { id: true, label: true, status: true, isCurrent: true, startDate: true }
      })
      : null;

    if (!isCarried && yearOptions?.yearScope && isUpcomingAcademicYear(yearOptions.yearScope, currentYear)) {
      throw new ConflictError(
        `Invoices for ${yearOptions.yearScope.label} are generated after this year becomes current.`
      );
    }

    const effYearId = existing.academicYearId || fsRow?.academicYearId || null;
    let invoiceYear = null;
    if (effYearId && tx.academicYear?.findFirst) {
      invoiceYear = await tx.academicYear.findFirst({
        where: { schoolId, id: effYearId },
        select: { id: true, label: true, status: true, isCurrent: true, startDate: true }
      });
      if (!isCarried && invoiceYear && isUpcomingAcademicYear(invoiceYear, currentYear)) {
        throw new ConflictError(
          `Invoices for ${invoiceYear.label} are generated after this year becomes current.`
        );
      }
    }

    // 3. Status guards & Idempotency check
    if (existing.status === 'Cancelled') {
      throw new ConflictError('Cannot pay a cancelled invoice');
    }

    if (existing.status === 'CarriedForward') {
      throw new ConflictError('Cannot pay an invoice that has been carried forward to another academic year');
    }

    if (existing.status === 'WrittenOff') {
      throw new ConflictError('Cannot pay an invoice that has been written off');
    }

    if (existing.status === 'Paid') {
      const incomingRef = data.transactionReference ? data.transactionReference.trim() : null;
      if (
        existing.transactionReference &&
        incomingRef &&
        existing.transactionReference === incomingRef
      ) {
        // Idempotent retry: return existing invoice snapshot
        settledInvoice = await invoiceRepository.findInvoiceById(schoolId, id, tx);
        isIdempotentRetry = true;
        return;
      }
      throw new ConflictError('Invoice has already been paid');
    }

    if (existing.status !== 'Pending') {
      throw new ConflictError(`Cannot pay invoice with status '${existing.status}'`);
    }

    // 4. What is payable is the fee minus any concession given on it (read once, reused below)
    const concessionTotal = await invoiceRepository.sumActiveConcessions(schoolId, id, tx);

    // Amount validation if supplied
    if (data.amount !== undefined && data.amount !== null) {
      const numericSupplied = Number(data.amount);
      const numericExpected = (toPaise(existing.amount) - toPaise(concessionTotal)) / 100;
      if (toPaise(numericSupplied) !== toPaise(numericExpected)) {
        throw new ValidationError('Payment amount does not match invoice obligation');
      }
    }

    // 5. Payment mode determination
    let paymentMode;
    if (data.paymentMode) {
      paymentMode = data.paymentMode;
    } else if (isParent) {
      paymentMode = 'Online';
    } else {
      paymentMode = 'Cash';
    }

    // 6. Paid at timestamp determination
    let paidAt;
    if (isParent) {
      paidAt = new Date();
    } else if (data.paidAt) {
      const parsedDate = new Date(data.paidAt);
      // 10 minute tolerance so a small clock difference between the browser and this server
      // is not mistaken for a future-dated payment.
      const CLOCK_SKEW_MS = 10 * 60 * 1000;
      if (parsedDate.getTime() > Date.now() + CLOCK_SKEW_MS) {
        throw new ValidationError('Payment date cannot be in the future');
      }
      // never store a timestamp ahead of the server clock
      paidAt = parsedDate.getTime() > Date.now() ? new Date() : parsedDate;
    } else {
      paidAt = new Date();
    }


    // 7. Receipt number determination
    const receiptNumber = data.receiptNumber && data.receiptNumber.trim()
      ? data.receiptNumber.trim()
      : generateReceiptNumber();

    const transactionReference = data.transactionReference && data.transactionReference.trim()
      ? data.transactionReference.trim()
      : null;

    // 7b. Optional late fee (penalty) - only staff can add it, never parents
    const lateFee = !isParent && data.lateFee ? Math.round(Number(data.lateFee) * 100) / 100 : 0;

    // 8. Settle invoice payment atomically
    settledInvoice = await invoiceRepository.settleInvoicePayment(
      schoolId,
      id,
      {
        paidAt,
        paymentMode,
        transactionReference,
        receiptNumber,
        lateFee,
        existingCustomData: existing.customData
      },
      tx
    );

    const concessionApplied = concessionTotal;
    auditMetadata = {
      amount: Number(existing.amount),
      concession: concessionApplied,
      netAmount: (toPaise(existing.amount) - toPaise(concessionApplied)) / 100,
      lateFee,
      paidAt,
      paymentMode,
      transactionReference,
      receiptNumber,
      academicYearId: invoiceYear?.id || effYearId || null,
      academicYearLabel: invoiceYear?.label || null,
      isArrearsPayment: Boolean(isCarried || (invoiceYear && !invoiceYear.isCurrent)),
      ...(isCarried ? { isCarryForward: true } : {})
    };
  }, { maxWait: 15000, timeout: 30000 }); // default 5s is too short on a remote DB

  // 9. Post-commit non-blocking audit log dispatch (only for new payment)
  if (!isIdempotentRetry && auditMetadata) {
    try {
      await createAuditLog({
        schoolId,
        entityType: 'Invoice',
        entityId: id,
        actionPerformed: 'RECORD_PAYMENT',
        userName: actor?.email || actor?.name || 'Administrator',
        userRole: actor?.systemRole || actor?.role || null,
        modifiedFields: {
          status: {
            old: 'Pending',
            new: 'Paid'
          },
          amount: auditMetadata.amount,
          concession: auditMetadata.concession,
          netAmount: auditMetadata.netAmount,
          lateFee: auditMetadata.lateFee,
          paidAt: auditMetadata.paidAt,
          paymentMode: auditMetadata.paymentMode,
          transactionReference: auditMetadata.transactionReference,
          receiptNumber: auditMetadata.receiptNumber,
          ...(auditMetadata.academicYearId ? { academicYearId: auditMetadata.academicYearId } : {}),
          ...(auditMetadata.academicYearLabel ? { academicYearLabel: auditMetadata.academicYearLabel } : {}),
          ...(auditMetadata.isArrearsPayment ? { isArrearsPayment: true } : {}),
          ...(auditMetadata.isCarryForward ? { isCarryForward: true } : {})
        }
      });
    } catch (err) {
      console.error('[AUDIT LOG WARNING] Failed to record payment audit log:', err.message);
    }
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const yearMeta = await loadSchoolYearMeta(schoolId);
  return formatInvoice(settledInvoice, todayStr, yearMeta, yearMeta.currentYear);
}

/**
 * The same ledger the office prints, for one student.
 * Staff need the fees permission (checked on the route); parents can only read their own linked children.
 */
const fromPaise = (p) => p / 100;
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
const LEDGER_PARENT_KEYS = [
  'parentname', 'parentsname', 'guardianname', 'guardiansname',
  'fathername', 'fathersname', 'mothername', 'mothersname',
  'father', 'mother', 'parent', 'guardian'
];
const LEDGER_MOBILE_KEYS = [
  'mobile', 'mobileno', 'mobilenumber', 'phone', 'phoneno', 'phonenumber',
  'fathermobile', 'parentmobile', 'parentphone', 'contactnumber'
];

function extractCustomField(data, wanted) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const byKey = new Map();
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const text = String(value).trim();
    if (text) byKey.set(normKey(key), text);
  }
  for (const w of wanted) {
    if (byKey.has(w)) return byKey.get(w);
  }
  return null;
}

function dateKeyInZone(date, timeZone) {
  if (!date) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(date));
}

const toDdMmYyyy = (key) => (key ? key.split('-').reverse().join('-') : '');

/**
 * Year-grouped fee ledger of one student (used by Fee Collection, exports, and Parent portal).
 * Keeps existing top-level shape (`dues`, `received`, `totals`) intact while adding `yearGroups`,
 * per-year subtotals, `previousBalance`, `grandTotalOutstanding`, and non-Pending terminal status awareness.
 */
export async function getStudentFeeLedger(schoolId, studentId, query = {}, requester = null, yearOptions = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve the student ledger');
  }

  const student = await invoiceRepository.findStudentForFeeLedger(schoolId, studentId);
  if (!student) {
    throw new NotFoundError('Student');
  }

  const isParent = requester?.systemRole === SYSTEM_ROLES.PARENT || requester?.role === SYSTEM_ROLES.PARENT;
  if (isParent) {
    const userId = requester.userId || requester.id;
    const authorizedStudentIds = await invoiceRepository.findAuthorizedStudentIdsForParent(schoolId, userId);
    if (!authorizedStudentIds.includes(studentId)) {
      // Never disclose another family's student
      throw new NotFoundError('Student');
    }
  }

  const [school, invoices, yearMeta] = await Promise.all([
    invoiceRepository.findSchoolForFeeLedger(schoolId),
    invoiceRepository.findInvoicesForFeeLedger(schoolId, studentId),
    loadSchoolYearMeta(schoolId)
  ]);

  const timeZone = school?.timezone || 'Asia/Kolkata';
  const asOn = query.asOn || getAuthoritativeTodayString(timeZone);
  const referenceYear = yearOptions?.yearScope || yearMeta.currentYear;

  const dueRows = [];
  const receipts = new Map();
  const yearBuckets = new Map();

  let grandDuePaise = 0;
  let grandConcessionPaise = 0;
  let grandReceivedPaise = 0;
  let grandOutstandingPaise = 0;
  let previousBalancePaise = 0;
  let totalCarriedForwardPaise = 0;
  let totalWrittenOffPaise = 0;

  const getBucket = (yearInfo) => {
    const key = yearInfo.academicYearId || 'unassigned';
    if (!yearBuckets.has(key)) {
      yearBuckets.set(key, {
        academicYearId: yearInfo.academicYearId || null,
        academicYearName: yearInfo.academicYearName || 'Current / Unassigned',
        academicYearStatus: yearInfo.academicYearStatus || null,
        academicYearStartDate: yearInfo.academicYearStartDate || '9999-12-31',
        isCurrent: yearInfo.academicYearIsCurrent,
        isEarlier: Boolean(
          yearInfo.academicYearId &&
          referenceYear &&
          yearInfo.academicYearId !== referenceYear.id &&
          ((yearInfo.academicYearStartDate && referenceYear.startDate && yearInfo.academicYearStartDate < referenceYear.startDate) ||
            String(yearInfo.academicYearName || '') < String(referenceYear.label || ''))
        ),
        dues: [],
        receipts: new Map(),
        duePaise: 0,
        concessionPaise: 0,
        receivedPaise: 0,
        carriedForwardPaise: 0,
        writtenOffPaise: 0,
        pendingPaise: 0
      });
    }
    return yearBuckets.get(key);
  };

  for (const inv of invoices) {
    const yearInfo = resolveEffectiveInvoiceYear(inv, yearMeta, referenceYear);
    const bucket = getBucket(yearInfo);

    const grossPaise = toPaise(inv.amount);
    const invConcessionPaise = (inv.concessions || [])
      .filter((c) => !c.createdAt || dateKeyInZone(c.createdAt, timeZone) <= asOn)
      .reduce((sum, c) => sum + toPaise(c.amount), 0);
    const netPaise = Math.max(0, grossPaise - invConcessionPaise);

    const isPaid = String(inv.status).toLowerCase() === 'paid';
    const isPending = inv.status === 'Pending';
    const isCarriedForward = inv.status === 'CarriedForward';
    const isWrittenOff = inv.status === 'WrittenOff';
    const isOpeningCF = isCarryForwardInvoice(inv);

    // Per-year bucket tracks every non-Cancelled invoice of that year cleanly
    bucket.duePaise += grossPaise;
    bucket.concessionPaise += invConcessionPaise;
    if (isCarriedForward) {
      bucket.carriedForwardPaise += netPaise;
      totalCarriedForwardPaise += netPaise;
    } else if (isWrittenOff) {
      bucket.writtenOffPaise += netPaise;
      totalWrittenOffPaise += netPaise;
    } else if (isPending) {
      bucket.pendingPaise += netPaise;
      grandOutstandingPaise += netPaise;
      if (bucket.isEarlier) {
        previousBalancePaise += netPaise;
      }
    }

    // Grand totals count carried balances once (do not double-count historical CarriedForward gross alongside target-year opening balance)
    if (!isCarriedForward) {
      grandDuePaise += grossPaise;
      grandConcessionPaise += invConcessionPaise;
    }

    const category = inv.feeStructure?.feeCategory;
    const dueItem = {
      order: category?.paymentOrder ?? 0,
      dueDate: inv.dueDate || '',
      particulars: inv.feeName || category?.name || 'Fee',
      grossPaise,
      concessionPaise: invConcessionPaise,
      netPaise,
      status: inv.status,
      isCarriedForward,
      isWrittenOff,
      isOpeningCarryForward: isOpeningCF,
      academicYearId: yearInfo.academicYearId,
      academicYearName: yearInfo.academicYearName || 'Current / Unassigned',
      academicYearStartDate: yearInfo.academicYearStartDate || '9999-12-31'
    };
    dueRows.push(dueItem);
    bucket.dues.push(dueItem);

    if (!isPaid || !inv.paidAt) continue;
    const paidKey = dateKeyInZone(inv.paidAt, timeZone);
    if (paidKey > asOn) continue;

    const lateFeePaise = toPaise(inv.customData?.lateFee || 0);
    const totalPaidOnInvPaise = netPaise + (lateFeePaise > 0 ? lateFeePaise : 0);

    grandReceivedPaise += netPaise;
    bucket.receivedPaise += netPaise;

    const mode = String(inv.paymentMode || '').trim() || 'Unknown';
    const groupKey = [inv.receiptNumber || inv.id, mode.toLowerCase(), paidKey].join('|');

    const recordIntoReceiptMap = (map) => {
      const existing = map.get(groupKey);
      if (existing) {
        existing.paise += totalPaidOnInvPaise;
        if (inv.transactionReference) existing.cheques.add(inv.transactionReference);
        if (yearInfo.academicYearName) existing.years.add(yearInfo.academicYearName);
      } else {
        map.set(groupKey, {
          receiptNumber: inv.receiptNumber || '',
          paymentType: mode,
          dateKey: paidKey,
          cheques: new Set(inv.transactionReference ? [inv.transactionReference] : []),
          years: new Set(yearInfo.academicYearName ? [yearInfo.academicYearName] : []),
          paise: totalPaidOnInvPaise
        });
      }
    };
    recordIntoReceiptMap(receipts);
    recordIntoReceiptMap(bucket.receipts);
  }

  const sortDues = (list) =>
    list
      .sort(
        (a, b) =>
          String(a.academicYearStartDate).localeCompare(String(b.academicYearStartDate)) ||
          a.order - b.order ||
          a.dueDate.localeCompare(b.dueDate) ||
          a.particulars.localeCompare(b.particulars, undefined, { numeric: true })
      )
      .map((r) => ({
        particulars: r.particulars,
        dueDate: toDdMmYyyy(r.dueDate),
        amount: fromPaise(r.grossPaise),
        concession: fromPaise(r.concessionPaise),
        netAmount: fromPaise(r.netPaise),
        status: r.status,
        isCarriedForward: r.isCarriedForward,
        isWrittenOff: r.isWrittenOff,
        isOpeningCarryForward: r.isOpeningCarryForward,
        academicYearId: r.academicYearId,
        academicYearName: r.academicYearName
      }));

  const formatReceipts = (map) =>
    [...map.values()]
      .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.paymentType.localeCompare(b.paymentType))
      .map((r) => ({
        receiptNumber: r.receiptNumber,
        paymentType: r.paymentType,
        chequeNo: [...r.cheques].join(', '),
        date: toDdMmYyyy(r.dateKey),
        academicYearNames: [...r.years],
        academicYearName: [...r.years].join(', '),
        amount: fromPaise(r.paise)
      }));

  const yearGroups = [...yearBuckets.values()]
    .sort((a, b) => String(a.academicYearStartDate).localeCompare(String(b.academicYearStartDate)))
    .map((b) => ({
      academicYearId: b.academicYearId,
      academicYearName: b.academicYearName,
      academicYearStatus: b.academicYearStatus,
      isCurrent: b.isCurrent,
      isEarlier: b.isEarlier,
      dues: sortDues(b.dues),
      received: formatReceipts(b.receipts),
      subtotals: {
        due: fromPaise(b.duePaise),
        concession: fromPaise(b.concessionPaise),
        netDue: fromPaise(b.duePaise - b.concessionPaise),
        received: fromPaise(b.receivedPaise),
        carriedForward: fromPaise(b.carriedForwardPaise),
        writtenOff: fromPaise(b.writtenOffPaise),
        balance: fromPaise(b.pendingPaise)
      }
    }));

  const links = student.parents || [];
  const netDuePaise = grandDuePaise - grandConcessionPaise;

  return {
    asOn,
    generatedAt: new Date().toISOString(),
    school: {
      name: school?.name ?? '',
      address: school?.address ?? '',
      phone: school?.phone ?? ''
    },
    student: {
      id: student.id,
      name: `${student.firstName}${student.lastName ? ` ${student.lastName}` : ''}`,
      admissionNumber: student.admissionNumber,
      status: student.status || 'Active',
      className: student.class?.name ?? '',
      sectionName: student.section?.name ?? '',
      parentName: extractCustomField(student.customData, LEDGER_PARENT_KEYS) ?? links[0]?.parent?.name ?? '',
      mobile: extractCustomField(student.customData, LEDGER_MOBILE_KEYS) ?? links[0]?.parent?.phone ?? ''
    },
    dues: sortDues(dueRows),
    received: formatReceipts(receipts),
    yearGroups,
    totals: {
      due: fromPaise(grandDuePaise),
      concession: fromPaise(grandConcessionPaise),
      netDue: fromPaise(netDuePaise),
      received: fromPaise(grandReceivedPaise),
      balance: fromPaise(grandOutstandingPaise),
      previousBalance: fromPaise(previousBalancePaise),
      grandTotalOutstanding: fromPaise(grandOutstandingPaise),
      carriedForward: fromPaise(totalCarriedForwardPaise),
      writtenOff: fromPaise(totalWrittenOffPaise)
    }
  };
}

/**
 * All fee categories created in Fee Master, for the category filter.
 * Names only, so both staff and parents may read them.
 */
export async function listFeeCategories(schoolId) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list fee categories');
  }
  return invoiceRepository.findFeeCategories(schoolId);
}