import { Router } from 'express';
import * as controller from './fee-year-setup.controller.js';
import * as schemas from './fee-year-setup.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';

const router = Router();
router.use(authenticate, tenantContext({ requireTenant: true }), academicYearContext);

router.get('/overview', requirePermission('fees', 'read'), controller.getOverview);
router.post('/start', requirePermission('fees', 'create'), validate(schemas.startSetupSchema), controller.startSetup);

router.post(
  '/carry-forward/categories',
  requirePermission('fees', 'create'),
  validate(schemas.carryForwardCategoriesQuerySchema),
  controller.carryForwardCategories
);
router.post(
  '/carry-forward/structures',
  requirePermission('fees', 'create'),
  validate(schemas.carryForwardStructuresSchema),
  controller.carryForwardStructures
);

router.get('/category-config', requirePermission('fees', 'read'), controller.listCategoryConfigs);
router.post(
  '/category-config',
  requirePermission('fees', 'create'),
  validate(schemas.upsertCategoryConfigSchema),
  controller.upsertCategoryConfig
);
router.patch(
  '/category-config/:id',
  requirePermission('fees', 'edit'),
  validate(schemas.updateCategoryConfigSchema),
  controller.updateCategoryConfig
);

router.get('/period-drafts', requirePermission('fees', 'read'), controller.listPeriodDrafts);
router.post(
  '/period-drafts',
  requirePermission('fees', 'create'),
  validate(schemas.createPeriodDraftSchema),
  controller.createPeriodDraft
);
router.patch(
  '/period-drafts/:id',
  requirePermission('fees', 'edit'),
  validate(schemas.updatePeriodDraftSchema),
  controller.updatePeriodDraft
);
router.delete(
  '/period-drafts/:id',
  requirePermission('fees', 'delete'),
  validate(schemas.idParamSchema),
  controller.deletePeriodDraft
);

router.get('/structure-drafts', requirePermission('fees', 'read'), controller.listStructureDrafts);
router.post(
  '/structure-drafts',
  requirePermission('fees', 'create'),
  validate(schemas.createStructureDraftSchema),
  controller.createStructureDraft
);
router.patch(
  '/structure-drafts/:id',
  requirePermission('fees', 'edit'),
  validate(schemas.updateStructureDraftSchema),
  controller.updateStructureDraft
);
router.delete(
  '/structure-drafts/:id',
  requirePermission('fees', 'delete'),
  validate(schemas.idParamSchema),
  controller.deleteStructureDraft
);

router.put(
  '/no-fee-classes',
  requirePermission('fees', 'edit'),
  validate(schemas.setNoFeeClassesSchema),
  controller.setNoFeeClasses
);

router.get('/classes', requirePermission('fees', 'read'), controller.getClasses);
router.get(
  '/students',
  requirePermission('fees', 'read'),
  validate(schemas.listStudentsReviewSchema),
  controller.getStudents
);

router.get('/concession-plans', requirePermission('fees', 'read'), controller.listConcessionPlans);
router.post(
  '/concession-plans',
  requirePermission('fees', 'create'),
  validate(schemas.createConcessionPlanSchema),
  controller.createConcessionPlan
);
router.patch(
  '/concession-plans/:id',
  requirePermission('fees', 'edit'),
  validate(schemas.updateConcessionPlanSchema),
  controller.updateConcessionPlan
);
router.delete(
  '/concession-plans/:id',
  requirePermission('fees', 'delete'),
  validate(schemas.idParamSchema),
  controller.deleteConcessionPlan
);

router.get('/transport-check', requirePermission('fees', 'read'), controller.getTransportCheck);
router.get('/review', requirePermission('fees', 'read'), controller.getReview);
router.post('/publish', requirePermission('fees', 'edit'), controller.publishSetup);
router.post(
  '/unpublish',
  requirePermission('fees', 'edit'),
  validate(schemas.unpublishSetupSchema),
  controller.unpublishSetup
);

export default router;
