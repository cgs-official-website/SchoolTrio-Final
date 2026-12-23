import { Router } from 'express';
import * as controller from './fee-concession.controller.js';
import * as schemas from './fee-concession.schemas.js';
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
  validate(schemas.listFeeConcessionsSchema),
  controller.listFeeConcessions
);

router.get(
  '/student-fees',
  requirePermission('fees', 'read'),
  validate(schemas.studentFeesSchema),
  controller.getStudentFees
);

router.post(
  '/',
  requirePermission('fees', 'create'),
  validate(schemas.createFeeConcessionSchema),
  controller.createFeeConcession
);

router.delete(
  '/:id',
  requirePermission('fees', 'delete'),
  validate(schemas.concessionParamsSchema),
  controller.deleteFeeConcession
);

export default router;