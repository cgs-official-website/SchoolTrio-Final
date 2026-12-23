import * as service from './fee-entry.service.js';
import { ApiResponse } from '../../utils/api-response.js';
import { HTTP_STATUS } from '../../config/constants.js';
import { importFeeEntries } from './fee-import.service.js';
import { resolveRequestFeeYear } from '../fees/fee-year.helper.js';

export async function importEntries(req, res, next) {
  try {
    const result = await importFeeEntries(req.tenant.schoolId, req.body, req.user || req.auth);
    return ApiResponse.success(res, result, 'Import processed');
  } catch (error) {
    return next(error);
  }
}

export async function listFeeEntries(req, res, next) {
  try {
    const yearOptions = await resolveRequestFeeYear(req);
    const { entries, pagination } = await service.listFeeEntries(req.tenant.schoolId, req.query, yearOptions);
    return ApiResponse.paginated(res, entries, pagination, 'Fee entries retrieved successfully');
  } catch (error) {
    return next(error);
  }
}

export async function createFeeEntry(req, res, next) {
  try {
    const actor = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const result = await service.createFeeEntry(req.tenant.schoolId, req.body, actor, yearOptions);
    return ApiResponse.success(res, result, 'Fee entry created successfully', HTTP_STATUS.CREATED);
  } catch (error) {
    return next(error);
  }
}

export async function updateFeeEntry(req, res, next) {
  try {
    const actor = req.user || req.auth;
    const yearOptions = await resolveRequestFeeYear(req);
    const updated = await service.updateFeeEntry(req.tenant.schoolId, req.params.id, req.body, actor, yearOptions);
    return ApiResponse.success(res, updated, 'Fee entry updated successfully');
  } catch (error) {
    return next(error);
  }
}
