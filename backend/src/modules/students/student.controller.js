import * as studentService from './student.service.js';
import * as studentYearService from './student-year.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';
import { resolveYearScopeFromRequest } from '../academic-years/year-setup.helper.js';

/**
 * Student HTTP Controller Handlers
 */

/**
 * Lists all students for a tenant with pagination, searching, and filtering.
 * GET /api/v1/students
 */
export async function listStudents(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const { students, pagination } = await studentService.listStudents(
      schoolId,
      req.query,
      req.user || req.auth,
      targetYear
    );
    return ApiResponse.paginated(res, students, pagination, 'Students retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getStudentYearSetup(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.getStudentYearSetup(schoolId, targetYear);
    return ApiResponse.success(res, data, 'Student academic-year setup retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getPromotionPlan(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.getPromotionPlan(schoolId, targetYear);
    return ApiResponse.success(res, data, 'Promotion plan retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function saveClassProgressions(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.saveClassProgressions(schoolId, req.body.progressions, actor, targetYear);
    return ApiResponse.success(res, data, 'Class progression mapping saved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function startStudentPromotion(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.startStudentPromotion(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, data, 'Student promotion draft started successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

export async function updatePromotionDrafts(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.updatePromotionDrafts(schoolId, req.body.updates, actor, targetYear);
    return ApiResponse.success(res, data, 'Promotion drafts updated successfully');
  } catch (error) {
    return next(error);
  }
}

export async function discardPromotionDrafts(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.discardPromotionDrafts(schoolId, actor, targetYear);
    return ApiResponse.success(res, data, 'Promotion drafts discarded successfully');
  } catch (error) {
    return next(error);
  }
}

export async function allocatePromotionSections(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.allocatePromotionSections(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, data, 'Section allocation applied to promotion drafts');
  } catch (error) {
    return next(error);
  }
}

export async function confirmStudentPromotion(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.confirmStudentPromotion(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, data, 'Student promotion confirmed successfully');
  } catch (error) {
    return next(error);
  }
}

export async function correctYearEnrollment(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await studentYearService.correctConfirmedEnrollment(schoolId, req.params.id, req.body, actor, targetYear);
    return ApiResponse.success(res, data, 'Student year enrollment adjusted successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves a single student by ID.
 * GET /api/v1/students/:id
 */
export async function getStudent(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const student = await studentService.getStudentById(schoolId, req.params.id, targetYear);
    return ApiResponse.success(res, student, 'Student retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Creates a new student.
 * POST /api/v1/students
 */
export async function createStudent(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const createdStudent = await studentService.createStudent(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, createdStudent, 'Student created successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

/**
 * Updates a student's performance trend status.
 * PATCH /api/v1/students/:id/performance-status
 */
export async function updateStudentPerformanceStatus(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const updatedStudent = await studentService.updateStudentPerformanceStatus(
      schoolId,
      req.params.id,
      req.body.status,
      actor,
      req.body.remark
    );
    return ApiResponse.success(res, updatedStudent, 'Student performance status updated successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Updates a student.
 * PATCH /api/v1/students/:id
 */
export async function updateStudent(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const updatedStudent = await studentService.updateStudent(schoolId, req.params.id, req.body, actor, targetYear);
    return ApiResponse.success(res, updatedStudent, 'Student updated successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Deletes a student.
 * DELETE /api/v1/students/:id
 */
export async function deleteStudent(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    await studentService.deleteStudent(schoolId, req.params.id, actor, targetYear);
    return ApiResponse.success(res, null, 'Student deleted successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * High-performance batch bulk import for students.
 * POST /api/v1/students/bulk-import
 */
export async function bulkImportStudents(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const result = await studentService.bulkImportStudents(schoolId, req.body.students, actor, targetYear);
    return ApiResponse.success(res, result, 'Bulk student import processed successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

