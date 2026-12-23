import * as invoiceService from './invoice.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';
import { resolveRequestFeeYear } from '../fees/fee-year.helper.js';

/**
 * Invoice Domain Controller Handlers (Phase 4C.6-B1)
 */

/**
 * Lists invoices with pagination, filtering, and search.
 * GET /api/v1/invoices
 */
export async function listInvoices(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const { invoices, pagination, meta } = await invoiceService.listInvoices(schoolId, req.query, requester, yearOptions);
    return res.status(HTTP_STATUS.OK).json({
      success: true,
      message: 'Invoices retrieved successfully',
      data: invoices,
      pagination,
      ...(meta ? { meta } : {})
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves aggregate institutional financial statistics.
 * GET /api/v1/invoices/stats
 */
export async function getInvoiceStats(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const stats = await invoiceService.getInvoiceStats(schoolId, req.query, requester, yearOptions);
    return ApiResponse.success(res, stats, 'Invoice statistics retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Searches students who still have Pending previous-year dues (including inactive/transferred/graduated students).
 * GET /api/v1/invoices/previous-dues/students
 */
export async function getPreviousDuesStudents(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const { students, pagination, meta } = await invoiceService.getPreviousDuesStudents(
      schoolId,
      req.query,
      requester,
      yearOptions
    );
    return res.status(HTTP_STATUS.OK).json({
      success: true,
      message: 'Students with previous dues retrieved successfully',
      data: students,
      pagination,
      ...(meta ? { meta } : {})
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves class-wise fee reports.
 * GET /api/v1/invoices/reports/class-wise
 */
export async function getClassWiseReports(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const reports = await invoiceService.getClassWiseReports(schoolId, req.query, requester);
    return ApiResponse.success(res, reports, 'Class-wise fee reports retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves collection-period-wise fee reports.
 * GET /api/v1/invoices/reports/period-wise
 */
export async function getPeriodWiseReports(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const reports = await invoiceService.getPeriodWiseReports(schoolId, requester);
    return ApiResponse.success(res, reports, 'Period-wise fee reports retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves monthly revenue report.
 * GET /api/v1/invoices/reports/monthly-revenue
 */
export async function getMonthlyRevenueReports(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const reports = await invoiceService.getMonthlyRevenueReports(schoolId, req.query, requester);
    return ApiResponse.success(res, reports, 'Monthly revenue reports retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves a single invoice by ID.
 * GET /api/v1/invoices/:id
 */
export async function getInvoice(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const invoice = await invoiceService.getInvoiceById(schoolId, req.params.id, requester, yearOptions);
    return ApiResponse.success(res, invoice, 'Invoice retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves student invoice timeline history and balance summary.
 * GET /api/v1/students/:studentId/invoices
 */
export async function getStudentInvoices(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const { invoices, pagination, summary, meta } = await invoiceService.getStudentInvoices(
      schoolId,
      req.params.studentId,
      req.query,
      requester,
      yearOptions
    );

    return res.status(HTTP_STATUS.OK).json({
      success: true,
      message: 'Student invoices retrieved successfully',
      data: invoices,
      pagination,
      summary,
      ...(meta ? { meta } : {})
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * Cancels a pending invoice.
 * PATCH /api/v1/invoices/:id/cancel
 */
export async function cancelInvoice(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const cancelled = await invoiceService.cancelInvoice(schoolId, req.params.id, req.body, actor, yearOptions);
    return ApiResponse.success(res, cancelled, 'Invoice cancelled successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Settles an invoice payment.
 * POST /api/v1/invoices/:id/pay
 */
export async function payInvoice(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const paid = await invoiceService.payInvoice(schoolId, req.params.id, req.body, actor, yearOptions);
    return ApiResponse.success(res, paid, 'Payment recorded successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Fee ledger of one student (the same data the office ledger PDF uses).
 * GET /api/v1/students/:studentId/fee-ledger
 */
export async function getStudentFeeLedger(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const ledger = await invoiceService.getStudentFeeLedger(schoolId, req.params.studentId, req.query, requester, yearOptions);
    return ApiResponse.success(res, ledger, 'Student fee ledger retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Fee categories of the school (for the fee category filter).
 * GET /api/v1/invoices/categories
 */
export async function listFeeCategories(req, res, next) {
  try {
    const categories = await invoiceService.listFeeCategories(req.tenant.schoolId);
    return ApiResponse.success(res, categories, 'Fee categories retrieved successfully');
  } catch (error) {
    return next(error);
  }
}