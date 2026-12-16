import * as service from './fee-report.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { resolveReportYearContext } from './report-year.helper.js';

export async function getDayReport(req, res, next) {
  try {
    const yearCtx = await resolveReportYearContext(req);
    const report = await service.getDayReport(req.tenant.schoolId, { ...req.query, yearCtx });
    return ApiResponse.success(res, report, 'Day report retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getDailyCollection(req, res, next) {
  try {
    const yearCtx = await resolveReportYearContext(req);
    const { rows, pagination } = await service.getDailyCollection(req.tenant.schoolId, { ...req.query, yearCtx });
    return ApiResponse.paginated(res, rows, pagination, 'Daily collection retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getDailyCollectionSummary(req, res, next) {
  try {
    const yearCtx = await resolveReportYearContext(req);
    const summary = await service.getDailyCollectionSummary(req.tenant.schoolId, { ...req.query, yearCtx });
    return ApiResponse.success(res, summary, 'Daily collection summary retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getStudentLedger(req, res, next) {
  try {
    const yearCtx = await resolveReportYearContext(req);
    const ledger = await service.getStudentLedger(req.tenant.schoolId, req.params.studentId, { ...req.query, yearCtx });
    return ApiResponse.success(res, ledger, 'Student ledger retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getFeeAnalysis(req, res, next) {
  try {
    const yearCtx = await resolveReportYearContext(req);
    const result = await service.getFeeAnalysisReport(req.tenant.schoolId, { ...req.query, yearCtx });
    return res.status(200).json({
      success: true,
      message: 'Fee analysis retrieved successfully',
      data: result.data,
      meta: result.meta,
      summaryByYear: result.summaryByYear,
      reconciliation: result.reconciliation,
      projected: result.projected
    });
  } catch (error) {
    return next(error);
  }
}
