import { Router } from 'express';
import * as controller from './fee-category.controller.js';
import * as schemas from './fee-category.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { requireWritableFeeYear } from '../fees/fee-year.helper.js';

const router = Router();
router.use(authenticate, tenantContext({ requireTenant: true }), academicYearContext, requireWritableFeeYear);

router.get(
  '/',
  requirePermission('fees', 'read'),
  validate(schemas.listFeeCategoriesSchema),
  controller.listFeeCategories
);

router.get(
  '/types',
  requirePermission('fees', 'read'),
  controller.listCategoryTypes
);

router.get(
  '/:id',
  requirePermission('fees', 'read'),
  validate(schemas.feeCategoryParamsSchema),
  controller.getFeeCategory
);

router.post(
  '/',
  requirePermission('fees', 'create'),
  validate(schemas.createFeeCategorySchema),
  controller.createFeeCategory
);

router.patch(
  '/:id',
  requirePermission('fees', 'edit'),
  validate(schemas.updateFeeCategorySchema),
  controller.updateFeeCategory
);

router.delete(
  '/:id',
  requirePermission('fees', 'delete'),
  validate(schemas.feeCategoryParamsSchema),
  controller.deleteFeeCategory
);

export default router;