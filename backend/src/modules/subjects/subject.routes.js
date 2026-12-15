import { Router } from 'express';
import * as subjectController from './subject.controller.js';
import * as subjectSchemas from './subject.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';

const router = Router();

/**
 * Subject Management Endpoints
 * All endpoints require authentication, tenant resolution, and authoritative RBAC permission.
 */

// Academic year setup summary for Subject Management
router.get(
  '/year-setup',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'read'),
  academicYearContext,
  subjectController.getYearSetup
);

// Carry forward subjects into the selected academic year
router.post(
  '/carry-forward',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'create'),
  academicYearContext,
  validate(subjectSchemas.carryForwardSubjectsSchema),
  subjectController.carryForwardSubjects
);

// Mark selected academic year Subject Management setup as completed
router.post(
  '/complete-setup',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'edit'),
  academicYearContext,
  subjectController.completeYearSetup
);

// List subjects
router.get(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'read'),
  academicYearContext,
  validate(subjectSchemas.listSubjectsSchema),
  subjectController.listSubjects
);

// Bulk import subjects
router.post(
  '/bulk-import',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'create'),
  academicYearContext,
  validate(subjectSchemas.bulkImportSubjectsSchema),
  subjectController.bulkImportSubjects
);

// Get single subject by ID
router.get(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'read'),
  academicYearContext,
  validate(subjectSchemas.subjectParamsSchema),
  subjectController.getSubject
);

// Create subject
router.post(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'create'),
  academicYearContext,
  validate(subjectSchemas.createSubjectSchema),
  subjectController.createSubject
);

// Update subject
router.patch(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'edit'),
  academicYearContext,
  validate(subjectSchemas.updateSubjectSchema),
  subjectController.updateSubject
);

// Delete subject
router.delete(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('subjects', 'delete'),
  academicYearContext,
  validate(subjectSchemas.subjectParamsSchema),
  subjectController.deleteSubject
);

export default router;
