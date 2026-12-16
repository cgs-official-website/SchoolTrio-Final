import * as service from './concession-report.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { resolveReportYearContext } from './report-year.helper.js';

export async function getConcessionReport(req, res, next) {
  try {
    const yearCtx = await resolveReportYearContext(req);
    const { rows, pagination } = await service.getConcessionReport(req.tenant.schoolId, { ...req.query, yearCtx });
    return ApiResponse.paginated(res, rows, pagination, 'Concession report retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getConcessionReportSummary(req, res, next) {
  try {
    const yearCtx = await resolveReportYearContext(req);
    const summary = await service.getConcessionReportSummary(req.tenant.schoolId, { ...req.query, yearCtx });
    return ApiResponse.success(res, summary, 'Concession report summary retrieved successfully');
  } catch (error) {
    return next(error);
  }
}