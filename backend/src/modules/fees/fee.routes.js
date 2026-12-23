import { Router } from 'express';
import * as feeController from './fee.controller.js';
import * as feeSchemas from './fee.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';

// ============================================================
// 1. Fee Collection Period Routes (/api/v1/fee-collection-periods)
// ============================================================
export const feeCollectionPeriodRoutes = Router();
feeCollectionPeriodRoutes.use(authenticate, tenantContext({ requireTenant: true }), academicYearContext);

feeCollectionPeriodRoutes.get(
  '/',
  requirePermission('fees', 'read'),
  validate(feeSchemas.listFeeCollectionPeriodsSchema),
  feeController.listCollectionPeriods
);

feeCollectionPeriodRoutes.get(
  '/:id',
  requirePermission('fees', 'read'),
  validate(feeSchemas.feePeriodParamsSchema),
  feeController.getCollectionPeriod
);

feeCollectionPeriodRoutes.post(
  '/',
  requirePermission('fees', 'create'),
  validate(feeSchemas.createFeeCollectionPeriodSchema),
  feeController.createCollectionPeriod
);

feeCollectionPeriodRoutes.patch(
  '/:id',
  requirePermission('fees', 'edit'),
  validate(feeSchemas.updateFeeCollectionPeriodSchema),
  feeController.updateCollectionPeriod
);

feeCollectionPeriodRoutes.delete(
  '/:id',
  requirePermission('fees', 'delete'),
  validate(feeSchemas.feePeriodParamsSchema),
  feeController.deleteCollectionPeriod
);

// ============================================================
// 2. Fee Structure Routes (/api/v1/fee-structures)
// ============================================================
export const feeStructureRoutes = Router();
feeStructureRoutes.use(authenticate, tenantContext({ requireTenant: true }), academicYearContext);

feeStructureRoutes.get(
  '/',
  requirePermission('fees', 'read'),
  validate(feeSchemas.listFeeStructuresSchema),
  feeController.listFeeStructures
);

feeStructureRoutes.get(
  '/:id',
  requirePermission('fees', 'read'),
  validate(feeSchemas.feeStructureParamsSchema),
  feeController.getFeeStructure
);

feeStructureRoutes.post(
  '/',
  requirePermission('fees', 'create'),
  validate(feeSchemas.createFeeStructureSchema),
  feeController.createFeeStructure
);

feeStructureRoutes.patch(
  '/:id',
  requirePermission('fees', 'edit'),
  validate(feeSchemas.updateFeeStructureSchema),
  feeController.updateFeeStructure
);

feeStructureRoutes.delete(
  '/:id',
  requirePermission('fees', 'delete'),
  validate(feeSchemas.feeStructureParamsSchema),
  feeController.deleteFeeStructure
);

feeStructureRoutes.post(
  '/:id/sync',
  requirePermission('fees', 'edit'),
  validate(feeSchemas.feeStructureParamsSchema),
  feeController.syncFeeStructure
);

export default {
  feeCollectionPeriodRoutes,
  feeStructureRoutes
};
