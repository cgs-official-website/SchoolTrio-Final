import * as service from './fee-year-setup.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';
import { resolveRequestFeeYear } from '../fees/fee-year.helper.js';

export async function getOverview(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.getOverview(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Fee year setup overview retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function startSetup(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.startSetup(req.tenant.schoolId, yearScope, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Fee year setup initialized successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

export async function carryForwardCategories(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const dryRun = req.query.dryRun === 'true';
    const data = await service.carryForwardCategoriesAndPeriods(
      req.tenant.schoolId,
      yearScope,
      req.body || {},
      dryRun,
      req.user || req.auth
    );
    return ApiResponse.success(
      res,
      data,
      dryRun ? 'Carry forward preview ready' : 'Categories and periods carried forward successfully'
    );
  } catch (error) {
    return next(error);
  }
}

export async function carryForwardStructures(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const dryRun = req.query.dryRun === 'true';
    const data = await service.carryForwardStructures(
      req.tenant.schoolId,
      yearScope,
      req.body || {},
      dryRun,
      req.user || req.auth
    );
    return ApiResponse.success(
      res,
      data,
      dryRun ? 'Structure carry forward preview ready' : 'Fee structures carried forward into drafts'
    );
  } catch (error) {
    return next(error);
  }
}

export async function listCategoryConfigs(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.listCategoryConfigs(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Year fee categories retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function upsertCategoryConfig(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.upsertCategoryConfig(req.tenant.schoolId, yearScope, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Year fee category saved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function updateCategoryConfig(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.updateCategoryConfig(
      req.tenant.schoolId,
      yearScope,
      req.params.id,
      req.body,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Year fee category updated successfully');
  } catch (error) {
    return next(error);
  }
}

export async function listPeriodDrafts(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.listPeriodDrafts(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Collection period drafts retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function createPeriodDraft(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.createPeriodDraft(req.tenant.schoolId, yearScope, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Collection period draft created successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

export async function updatePeriodDraft(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.updatePeriodDraft(
      req.tenant.schoolId,
      yearScope,
      req.params.id,
      req.body,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Collection period draft updated successfully');
  } catch (error) {
    return next(error);
  }
}

export async function deletePeriodDraft(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.deletePeriodDraft(req.tenant.schoolId, yearScope, req.params.id, req.user || req.auth);
    return ApiResponse.success(res, data, 'Collection period draft deleted successfully');
  } catch (error) {
    return next(error);
  }
}

export async function listStructureDrafts(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.listStructureDrafts(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Fee structure drafts retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function createStructureDraft(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.createStructureDraft(req.tenant.schoolId, yearScope, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Fee structure draft created successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

export async function updateStructureDraft(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.updateStructureDraft(
      req.tenant.schoolId,
      yearScope,
      req.params.id,
      req.body,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Fee structure draft updated successfully');
  } catch (error) {
    return next(error);
  }
}

export async function deleteStructureDraft(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.deleteStructureDraft(
      req.tenant.schoolId,
      yearScope,
      req.params.id,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Fee structure draft deleted successfully');
  } catch (error) {
    return next(error);
  }
}

export async function setNoFeeClasses(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.setNoFeeClasses(
      req.tenant.schoolId,
      yearScope,
      req.body.noFeeClassIds,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'No-fee classes updated successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getClasses(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.getClassSummary(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Class fee summary retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getStudents(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const { students, pagination, summary } = await service.listStudentAssignmentReview(
      req.tenant.schoolId,
      yearScope,
      req.query
    );
    return res.status(HTTP_STATUS.OK).json({
      success: true,
      message: 'Student fee assignment review retrieved successfully',
      data: students,
      pagination,
      summary
    });
  } catch (error) {
    return next(error);
  }
}

export async function listConcessionPlans(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.listConcessionPlans(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Concession plans retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function createConcessionPlan(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.createConcessionPlan(req.tenant.schoolId, yearScope, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Concession plan saved successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

export async function updateConcessionPlan(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.updateConcessionPlan(
      req.tenant.schoolId,
      yearScope,
      req.params.id,
      req.body,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Concession plan updated successfully');
  } catch (error) {
    return next(error);
  }
}

export async function deleteConcessionPlan(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.deleteConcessionPlan(
      req.tenant.schoolId,
      yearScope,
      req.params.id,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Concession plan deleted successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getTransportCheck(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.checkTransportDependencies(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Transport dependency check completed');
  } catch (error) {
    return next(error);
  }
}

export async function getReview(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.getReviewReport(req.tenant.schoolId, yearScope);
    return ApiResponse.success(res, data, 'Fee configuration review report generated');
  } catch (error) {
    return next(error);
  }
}

export async function publishSetup(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.publishFeeYearSetup(req.tenant.schoolId, yearScope, req.user || req.auth);
    return ApiResponse.success(res, data, data.message || 'Fee configuration published successfully');
  } catch (error) {
    return next(error);
  }
}

export async function unpublishSetup(req, res, next) {
  try {
    const { yearScope } = await resolveRequestFeeYear(req);
    const data = await service.unpublishFeeYearSetup(
      req.tenant.schoolId,
      yearScope,
      req.body.reason,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Fee configuration unpublished back to draft');
  } catch (error) {
    return next(error);
  }
}
