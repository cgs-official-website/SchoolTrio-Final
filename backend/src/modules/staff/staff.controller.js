import * as staffService from './staff.service.js';
import * as staffYearService from './staff-year.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';
import { resolveYearScopeFromRequest } from '../academic-years/year-setup.helper.js';

/**
 * Staff & Staff Profiles HTTP Controller Handlers
 */

/**
 * Lists all staff members for a tenant with pagination, search, and filters.
 * GET /api/v1/staff
 */
export async function listStaff(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const { staff, pagination } = await staffService.listStaff(schoolId, req.query, requester, targetYear);
    return ApiResponse.paginated(res, staff, pagination, 'Staff members retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves Staff Directory academic-year setup state & prerequisite counts.
 * GET /api/v1/staff/year-setup
 */
export async function getStaffYearSetup(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await staffYearService.getStaffYearSetup(schoolId, targetYear);
    return ApiResponse.success(res, data, 'Staff academic-year setup retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Initializes Staff Directory roster for an upcoming academic year from the previous year.
 * POST /api/v1/staff/year-prepare
 */
export async function prepareStaffRoster(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await staffYearService.prepareStaffRosterForYear(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, data, 'Staff roster prepared successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

/**
 * Bulk updates staff roster decisions for the selected academic year.
 * POST /api/v1/staff/year-roster/bulk
 */
export async function bulkUpdateStaffRoster(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await staffYearService.bulkUpdateStaffRoster(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, data, 'Staff roster updated successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Updates a single staff member's roster decision/designation for the selected academic year.
 * PATCH /api/v1/staff/:id/year-roster
 */
export async function updateStaffYearRoster(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await staffYearService.bulkUpdateStaffRoster(
      schoolId,
      { updates: [{ staffId: req.params.id, ...req.body }] },
      actor,
      targetYear
    );
    return ApiResponse.success(res, data.rows?.[0] || data, 'Staff year roster updated successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Marks staff preparation COMPLETED for the selected upcoming academic year.
 * POST /api/v1/staff/complete-year-setup
 */
export async function completeStaffYearSetup(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const data = await staffYearService.completeStaffYearSetup(schoolId, actor, targetYear);
    return ApiResponse.success(res, data, 'Staff preparation marked completed');
  } catch (error) {
    return next(error);
  }
}

/**
 * Retrieves a single staff profile by ID.
 * GET /api/v1/staff/:id
 */
export async function getStaff(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const requester = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const staff = await staffService.getStaffById(schoolId, req.params.id, requester, targetYear);
    return ApiResponse.success(res, staff, 'Staff member retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Creates a new staff member.
 * POST /api/v1/staff
 */
export async function createStaff(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const staff = await staffService.createStaff(schoolId, req.body, actor, targetYear);
    return ApiResponse.success(res, staff, 'Staff member created successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

/**
 * High-performance batch bulk import for staff.
 * POST /api/v1/staff/bulk-import
 */
export async function bulkImportStaff(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const result = await staffService.bulkImportStaff(schoolId, req.body.staff, actor, targetYear);
    return ApiResponse.success(res, result, 'Staff bulk import completed successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

/**
 * Updates a staff member profile, status, or role.
 * PATCH /api/v1/staff/:id
 */
export async function updateStaff(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const updated = await staffService.updateStaff(schoolId, req.params.id, req.body, actor, targetYear);
    return ApiResponse.success(res, updated, 'Staff member updated successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Updates staff assignments (class teacher and subject teaching mappings).
 * PATCH /api/v1/staff/:id/assignment
 */
export async function assignStaff(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    const updated = await staffService.assignStaff(schoolId, req.params.id, req.body, actor, targetYear);
    return ApiResponse.success(res, updated, 'Staff assignments updated successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Deletes a staff member (only if 0 historical activity dependencies exist).
 * DELETE /api/v1/staff/:id
 */
export async function deleteStaff(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const actor = req.user || req.auth;
    const targetYear = await resolveYearScopeFromRequest(req);
    await staffService.deleteStaff(schoolId, req.params.id, actor, targetYear);
    return ApiResponse.success(res, null, 'Staff member deleted successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Self-service endpoint for logged-in staff member to view own profile.
 * GET /api/v1/staff/me
 */
export async function getStaffMe(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const userId = req.user?.id || req.auth?.userId || req.user?.userId;
    const profile = await staffService.getStaffMe(schoolId, userId);
    return ApiResponse.success(res, profile, 'Staff profile retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

/**
 * Self-service endpoint for logged-in staff member to update own profile.
 * PATCH /api/v1/staff/me
 */
export async function updateStaffSelf(req, res, next) {
  try {
    const schoolId = req.tenant.schoolId;
    const userId = req.user?.id || req.auth?.userId || req.user?.userId;
    const updated = await staffService.updateStaffSelf(schoolId, userId, req.body);
    return ApiResponse.success(res, updated, 'Staff profile updated successfully');
  } catch (error) {
    return next(error);
  }
}
