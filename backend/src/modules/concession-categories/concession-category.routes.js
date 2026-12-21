import { Router } from 'express';
import * as controller from './concession-category.controller.js';
import * as schemas from './concession-category.schemas.js';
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
  validate(schemas.listConcessionCategoriesSchema),
  controller.listConcessionCategories
);

router.get(
  '/:id',
  requirePermission('fees', 'read'),
  validate(schemas.concessionCategoryParamsSchema),
  controller.getConcessionCategory
);

router.post(
  '/',
  requirePermission('fees', 'create'),
  validate(schemas.createConcessionCategorySchema),
  controller.createConcessionCategory
);

router.patch(
  '/:id',
  requirePermission('fees', 'edit'),
  validate(schemas.updateConcessionCategorySchema),
  controller.updateConcessionCategory
);

router.delete(
  '/:id',
  requirePermission('fees', 'delete'),
  validate(schemas.concessionCategoryParamsSchema),
  controller.deleteConcessionCategory
);

export default router;