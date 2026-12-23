import { Router } from 'express';
import * as controller from './fee-deletion.controller.js';
import * as schemas from './fee-deletion.schemas.js';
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
  validate(schemas.listFeeDeletionsSchema),
  controller.listFeeDeletions
);

router.get(
  '/student-fees',
  requirePermission('fees', 'read'),
  validate(schemas.studentFeesSchema),
  controller.getStudentFees
);

router.post(
  '/',
  requirePermission('fees', 'delete'),
  validate(schemas.createFeeDeletionSchema),
  controller.createFeeDeletion
);

export default router;