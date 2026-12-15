import { Router } from 'express';
import * as controller from './fee-cancellation.controller.js';
import * as schemas from './fee-cancellation.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { requireCurrentFeeYearForWrite } from '../fees/fee-year.helper.js';

const router = Router();
router.use(authenticate, tenantContext({ requireTenant: true }), academicYearContext, requireCurrentFeeYearForWrite);

router.get(
  '/',
  requirePermission('fees', 'read'),
  validate(schemas.listFeeCancellationsSchema),
  controller.listFeeCancellations
);

router.get(
  '/student-payments',
  requirePermission('fees', 'read'),
  validate(schemas.studentPaymentsSchema),
  controller.getStudentPayments
);

// Cancelling a payment is sensitive, so it needs the delete permission, not create
router.post(
  '/',
  requirePermission('fees', 'delete'),
  validate(schemas.createFeeCancellationSchema),
  controller.createFeeCancellation
);

export default router;