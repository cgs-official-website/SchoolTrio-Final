import { Router } from 'express';
import * as controller from './academic-year.controller.js';
import * as schemas from './academic-year.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requireRole } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

const router = Router();
const tenant = [authenticate, tenantContext({ requireTenant: true })];
const admin = requireRole(SYSTEM_ROLES.SUPER_ADMIN, SYSTEM_ROLES.SCHOOL_ADMIN, SYSTEM_ROLES.PRINCIPAL);

router.get('/', ...tenant, controller.list);

router.post('/', ...tenant, admin, validate(schemas.createYearSchema), controller.create);
router.patch('/:id', ...tenant, admin, validate(schemas.updateYearSchema), controller.update);
router.post('/:id/set-current', ...tenant, admin, validate(schemas.yearIdSchema), controller.setCurrent);
router.post('/:id/close', ...tenant, admin, validate(schemas.yearIdSchema), controller.close);
router.post('/:id/reopen', ...tenant, admin, validate(schemas.yearIdSchema), controller.reopen);

export default router;