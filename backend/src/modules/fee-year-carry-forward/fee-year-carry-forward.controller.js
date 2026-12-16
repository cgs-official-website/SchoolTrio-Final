import * as service from './fee-year-carry-forward.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';

export async function previewCarryForward(req, res, next) {
  try {
    const data = await service.previewCarryForward(req.tenant.schoolId, req.query, req.user || req.auth);
    return ApiResponse.success(res, data, 'Carry-forward preview retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function getReconciliation(req, res, next) {
  try {
    const data = await service.getYearReconciliation(req.tenant.schoolId, req.query.academicYearId, req.user || req.auth);
    return ApiResponse.success(res, data, 'Academic-year fee reconciliation retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function applyCarryForward(req, res, next) {
  try {
    const data = await service.applyCarryForward(req.tenant.schoolId, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Year-end carry-forward applied successfully', HTTP_STATUS.OK);
  } catch (error) {
    return next(error);
  }
}

export async function reverseBatch(req, res, next) {
  try {
    const data = await service.reverseCarryForwardBatch(req.tenant.schoolId, req.params.batchId, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Carry-forward batch reversed successfully');
  } catch (error) {
    return next(error);
  }
}

export async function reverseWriteOff(req, res, next) {
  try {
    const data = await service.reverseWriteOff(req.tenant.schoolId, req.params.id, req.body, req.user || req.auth);
    return ApiResponse.success(res, data, 'Fee write-off reversed successfully');
  } catch (error) {
    return next(error);
  }
}

export async function listBatches(req, res, next) {
  try {
    const { batches, writeOffs, pagination } = await service.listCarryForwardBatches(
      req.tenant.schoolId,
      req.query,
      req.user || req.auth
    );
    return res.status(HTTP_STATUS.OK).json({
      success: true,
      message: 'Carry-forward batches retrieved successfully',
      data: batches,
      writeOffs,
      pagination
    });
  } catch (error) {
    return next(error);
  }
}

export async function getBatchDetail(req, res, next) {
  try {
    const data = await service.getCarryForwardBatchDetail(
      req.tenant.schoolId,
      req.params.batchId,
      req.query,
      req.user || req.auth
    );
    return ApiResponse.success(res, data, 'Carry-forward batch details retrieved successfully');
  } catch (error) {
    return next(error);
  }
}
