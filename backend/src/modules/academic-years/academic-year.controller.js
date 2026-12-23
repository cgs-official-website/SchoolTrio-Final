import * as service from './academic-year.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';

const ctx = (req) => ({ schoolId: req.tenant?.schoolId, actor: req.auth || req.user });

export const list = async (req, res, next) => {
  try {
    return ApiResponse.success(res, await service.listYears(ctx(req).schoolId));
  } catch (e) {
    next(e);
  }
};

export const create = async (req, res, next) => {
  try {
    const { schoolId, actor } = ctx(req);
    const year = await service.createYear(schoolId, req.body, actor);
    return ApiResponse.success(res, year, 'Academic year created', HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

export const update = async (req, res, next) => {
  try {
    const { schoolId, actor } = ctx(req);
    return ApiResponse.success(res, await service.updateYear(schoolId, req.params.id, req.body, actor), 'Academic year updated');
  } catch (e) {
    next(e);
  }
};

export const setCurrent = async (req, res, next) => {
  try {
    const { schoolId, actor } = ctx(req);
    return ApiResponse.success(res, await service.setCurrentYear(schoolId, req.params.id, actor), 'Current academic year changed');
  } catch (e) {
    next(e);
  }
};

export const close = async (req, res, next) => {
  try {
    const { schoolId, actor } = ctx(req);
    return ApiResponse.success(res, await service.closeYear(schoolId, req.params.id, actor), 'Academic year closed');
  } catch (e) {
    next(e);
  }
};

export const reopen = async (req, res, next) => {
  try {
    const { schoolId, actor } = ctx(req);
    return ApiResponse.success(res, await service.reopenYear(schoolId, req.params.id, actor), 'Academic year reopened');
  } catch (e) {
    next(e);
  }
};