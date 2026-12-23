import { Router } from 'express';
import * as classController from './class.controller.js';
import * as classSchemas from './class.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';

const router = Router();

/**
 * Class Management Endpoints
 * All endpoints require authentication, tenant resolution, and authoritative RBAC permission.
 */

// Academic year setup summary for Class List
router.get(
  '/year-setup',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'read'),
  academicYearContext,
  classController.getYearSetup
);

// Carry forward classes & sections into the selected academic year
router.post(
  '/carry-forward',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'create'),
  academicYearContext,
  validate(classSchemas.carryForwardClassesSchema),
  classController.carryForwardClasses
);

// Mark selected academic year Class List setup as completed
router.post(
  '/complete-setup',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'edit'),
  academicYearContext,
  classController.completeYearSetup
);

// List classes
router.get(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'read'),
  academicYearContext,
  validate(classSchemas.listClassesSchema),
  classController.listClasses
);

// Bulk import classes
router.post(
  '/bulk-import',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'create'),
  academicYearContext,
  validate(classSchemas.bulkImportClassesSchema),
  classController.bulkImportClasses
);

// List assigned classes for the authenticated teacher/user
router.get(
  '/my-classes',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'read'),
  academicYearContext,
  classController.getMyClasses
);

// Get single class by ID
router.get(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'read'),
  academicYearContext,
  validate(classSchemas.classParamsSchema),
  classController.getClass
);

// Create class
router.post(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'create'),
  academicYearContext,
  validate(classSchemas.createClassSchema),
  classController.createClass
);

// Update class
router.patch(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'edit'),
  academicYearContext,
  validate(classSchemas.updateClassSchema),
  classController.updateClass
);

// Delete class
router.delete(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'delete'),
  academicYearContext,
  validate(classSchemas.classParamsSchema),
  classController.deleteClass
);

/**
 * Section Management Endpoints
 */

// List sections for a class
router.get(
  '/:classId/sections',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'read'),
  academicYearContext,
  validate(classSchemas.classSectionsParamsSchema),
  classController.listSections
);

// Create section for a class
router.post(
  '/:classId/sections',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'create'),
  academicYearContext,
  validate(classSchemas.createSectionSchema),
  classController.createSection
);

// Update section in a class
router.patch(
  '/:classId/sections/:sectionId',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'edit'),
  academicYearContext,
  validate(classSchemas.updateSectionSchema),
  classController.updateSection
);

// Delete section in a class
router.delete(
  '/:classId/sections/:sectionId',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('classes', 'delete'),
  academicYearContext,
  validate(classSchemas.sectionParamsSchema),
  classController.deleteSection
);

export default router;
