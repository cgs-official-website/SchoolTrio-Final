import * as examService from './exam.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';

/**
 * Examination Controller Handlers
 */

/**
 * Lists all examinations for a tenant with pagination, searching, and filtering.
 * GET /api/v1/exams
 */
export async function listExams(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const yearScope = req.academicYearScoped ? req.academicYear : null;
    const { exams, pagination } = await examService.listExams(schoolId, req.query, req.user || req.auth, yearScope);
    return ApiResponse.paginated(res, exams, pagination, 'Examinations retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves a single examination by ID.
 * GET /api/v1/exams/:id
 */
export async function getExam(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const exam = await examService.getExamById(schoolId, req.params.id, req.user || req.auth);
    return ApiResponse.success(res, exam, 'Examination retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Creates a new examination.
 * POST /api/v1/exams
 */
export async function createExam(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const userId = req.auth?.userId || req.user?.id || null;
    const exam = await examService.createExam(schoolId, req.body, userId);
    return ApiResponse.success(res, exam, 'Examination created successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

/**
 * Updates an existing examination.
 * PATCH /api/v1/exams/:id
 */
export async function updateExam(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const userId = req.auth?.userId || req.user?.id || null;
    const updatedExam = await examService.updateExam(schoolId, req.params.id, req.body, userId);
    return ApiResponse.success(res, updatedExam, 'Examination updated successfully');
  } catch (error) {
    return next(error);
  }
}

export async function deleteExam(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const userId = req.auth?.userId || req.user?.id || null;
    const result = await examService.deleteExam(schoolId, req.params.id, userId);
    return ApiResponse.success(res, result, 'Examination deleted successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Changes examination status: DRAFT -> PUBLISHED -> FINALIZED
 * POST /api/v1/exams/:id/status
 */
export async function updateExamStatus(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const userId = req.auth?.userId || req.user?.id || null;
    const result = await examService.updateExamStatus(schoolId, req.params.id, req.body.status, userId);
    return ApiResponse.success(res, result, `Exam status updated to ${req.body.status} successfully`);
  } catch (error) {
    return next(error);
  }
}

/**
 * Gets exam mark-entry progress across all subjects and sections
 * GET /api/v1/exams/:id/progress
 */
export async function getExamProgress(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const result = await examService.getExamProgress(schoolId, req.params.id);
    return ApiResponse.success(res, result, 'Exam progress retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

