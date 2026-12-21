import { Router } from 'express';
import * as controller from './bank.controller.js';
import * as schemas from './bank.schemas.js';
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
  validate(schemas.listBanksSchema),
  controller.listBanks
);

router.get(
  '/:id',
  requirePermission('fees', 'read'),
  validate(schemas.bankParamsSchema),
  controller.getBank
);

router.post(
  '/',
  requirePermission('fees', 'create'),
  validate(schemas.createBankSchema),
  controller.createBank
);

router.patch(
  '/:id',
  requirePermission('fees', 'edit'),
  validate(schemas.updateBankSchema),
  controller.updateBank
);

router.delete(
  '/:id',
  requirePermission('fees', 'delete'),
  validate(schemas.bankParamsSchema),
  controller.deleteBank
);

export default router;