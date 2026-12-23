import * as substitutionService from './substitution.service.js';
import { ApiResponse } from '../../utils/api-response.js';

function buildYearOptions(req) {
  return {
    academicYear: req.requestedAcademicYear || req.academicYear || null,
    requestedYearHeader: req.rawAcademicYearHeader || req.headers?.['x-academic-year'] || null,
    yearScopingEnabled: Boolean(req.academicYearScoped)
  };
}

/**
 * GET /api/v1/substitution/absences
 */
export async function listAbsences(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const result = await substitutionService.listAbsences(schoolId, req.query, buildYearOptions(req));

    return ApiResponse.paginated(
      res,
      result.absences,
      result.pagination,
      'Approved teacher absences retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/substitution/absences/:leaveId
 */
export async function getAbsenceDetail(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const { leaveId } = req.params;
    const result = await substitutionService.getAbsenceDetail(schoolId, leaveId, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Absence substitution details retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/substitution/absences/:leaveId/generate
 */
export async function generateSubstitutions(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const { leaveId } = req.params;
    const actor = req.auth || req.user;
    const result = await substitutionService.generateSubstitutions(schoolId, leaveId, actor, {
      date: req.body?.date,
      yearOptions: buildYearOptions(req)
    });

    return ApiResponse.success(
      res,
      result,
      'Substitution slots generated successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/substitution/available-teachers
 */
export async function getAvailableTeachers(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const result = await substitutionService.getAvailableTeachers(schoolId, req.query, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Available substitute teachers retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/substitution/suggest
 */
export async function suggestSubstitutions(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const result = await substitutionService.suggestSubstitutions(schoolId, req.body, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Substitute teacher suggestions computed successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/substitution/assign
 */
export async function assignSubstitutions(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const actor = req.auth || req.user;
    const result = await substitutionService.assignSubstitutions(schoolId, req.body, actor, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Substitute teachers assigned successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/v1/substitution/:id
 */
export async function updateSubstitution(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const actor = req.auth || req.user;
    const result = await substitutionService.updateSubstitution(schoolId, req.params.id, req.body, actor, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      result.status === 'PENDING'
        ? 'Substitute teacher cleared successfully'
        : 'Substitute teacher updated successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/substitution/publish
 */
export async function publishSubstitutions(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const actor = req.auth || req.user;
    const result = await substitutionService.publishSubstitutions(schoolId, req.body, actor, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Substitutions published successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/substitution/my-classes
 */
export async function getMyClasses(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const actor = req.auth || req.user;
    const result = await substitutionService.getMyClasses(schoolId, actor, req.query);

    return ApiResponse.paginated(
      res,
      result.items,
      result.pagination,
      'My substitution classes retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/substitution/my-classes/unseen-count
 */
export async function getMyUnseenCount(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const actor = req.auth || req.user;
    const result = await substitutionService.getMyUnseenCount(schoolId, actor);

    return ApiResponse.success(
      res,
      result,
      'Unseen substitution count retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/v1/substitution/my-classes/mark-seen
 */
export async function markMySubstitutionsSeen(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const actor = req.auth || req.user;
    const result = await substitutionService.markMySubstitutionsSeen(schoolId, actor, req.body);

    return ApiResponse.success(
      res,
      result,
      'Substitutions marked as seen'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/substitution/:id/cancel
 */
export async function cancelSubstitution(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const actor = req.auth || req.user;
    const result = await substitutionService.cancelSubstitution(schoolId, req.params.id, req.body, actor, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Substitution assignment cancelled successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/substitution/daily
 */
export async function getDailySubstitutions(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const result = await substitutionService.getDailySubstitutions(schoolId, req.query, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Daily substitutions retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/substitution/history
 */
export async function getSubstitutionHistory(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const result = await substitutionService.getSubstitutionHistory(schoolId, req.query, buildYearOptions(req));

    return ApiResponse.paginated(
      res,
      result.items,
      result.pagination,
      'Substitution history retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/substitution/summary
 */
export async function getSubstitutionSummary(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.schoolId;
    const result = await substitutionService.getSubstitutionSummary(schoolId, req.query, buildYearOptions(req));

    return ApiResponse.success(
      res,
      result,
      'Substitution summary retrieved successfully'
    );
  } catch (err) {
    next(err);
  }
}

