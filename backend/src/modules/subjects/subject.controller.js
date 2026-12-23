import * as subjectService from './subject.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';
import { resolveYearScopeFromRequest } from '../academic-years/year-setup.helper.js';

/**
 * Subject HTTP Controller Handlers
 */

export async function getYearSetup(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await subjectService.getSubjectYearSetup(schoolId, targetYear);
    return ApiResponse.success(res, data, 'Subject academic year setup retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function carryForwardSubjects(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await subjectService.carryForwardSubjects(schoolId, req.body, req.user || req.auth, targetYear);
    return ApiResponse.success(res, data, 'Subjects carried forward successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

export async function completeYearSetup(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await subjectService.completeSubjectYearSetup(schoolId, req.user || req.auth, targetYear);
    return ApiResponse.success(res, data, 'Subject management setup marked as completed');
  } catch (error) {
    return next(error);
  }
}

/**
 * Lists all subjects for a tenant and selected academic year.
 * GET /api/v1/subjects
 */
export async function listSubjects(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const { subjects, pagination } = await subjectService.listSubjects(schoolId, req.query, targetYear);
    return ApiResponse.paginated(res, subjects, pagination, 'Subjects retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves a single subject by ID within the selected academic year.
 * GET /api/v1/subjects/:id
 */
export async function getSubject(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const subject = await subjectService.getSubjectById(schoolId, req.params.id, targetYear);
    return ApiResponse.success(res, subject, 'Subject retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Creates a new subject in the selected academic year.
 * POST /api/v1/subjects
 */
export async function createSubject(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const createdSubject = await subjectService.createSubject(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, createdSubject, 'Subject created successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

/**
 * Updates a subject in the selected academic year.
 * PATCH /api/v1/subjects/:id
 */
export async function updateSubject(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const updatedSubject = await subjectService.updateSubject(schoolId, req.params.id, req.body, actor, targetYear);
    return ApiResponse.success(res, updatedSubject, 'Subject updated successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Deletes or excludes a subject from the selected academic year.
 * DELETE /api/v1/subjects/:id
 */
export async function deleteSubject(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    await subjectService.deleteSubject(schoolId, req.params.id, actor, targetYear);
    return ApiResponse.success(res, null, 'Subject deleted successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Bulk imports subjects for the selected academic year.
 * POST /api/v1/subjects/bulk-import
 */
export async function bulkImportSubjects(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const result = await subjectService.bulkImportSubjects(schoolId, req.body.rows, actor, targetYear);
    return ApiResponse.success(res, result, 'Subjects bulk import completed successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

