import { Router } from 'express';
import * as controller from './fee-year-carry-forward.controller.js';
import * as schemas from './fee-year-carry-forward.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';

const router = Router();

const readGuard = [
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('fees', 'read'),
  academicYearContext
];

const writeGuard = [
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('fees', 'edit'),
  academicYearContext
];

router.get('/preview', ...readGuard, validate(schemas.previewSchema), controller.previewCarryForward);
router.get('/reconciliation', ...readGuard, validate(schemas.reconciliationSchema), controller.getReconciliation);
router.get('/', ...readGuard, validate(schemas.listBatchesSchema), controller.listBatches);
router.get('/:batchId', ...readGuard, validate(schemas.batchDetailSchema), controller.getBatchDetail);

router.post('/apply', ...writeGuard, validate(schemas.applyCarryForwardSchema), controller.applyCarryForward);
router.post('/:batchId/reverse', ...writeGuard, validate(schemas.reverseBatchSchema), controller.reverseBatch);
router.post('/write-offs/:id/reverse', ...writeGuard, validate(schemas.reverseWriteOffSchema), controller.reverseWriteOff);

export default router;
