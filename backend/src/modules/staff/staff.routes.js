import { Router } from 'express';
import * as staffController from './staff.controller.js';
import * as staffSchemas from './staff.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';

const router = Router();

/**
 * Staff Management REST API Endpoints
 * Mounted under /api/v1/staff
 */

// 1. Self-Service: Staff member views own profile (must precede /:id)
router.get(
  '/me',
  authenticate,
  tenantContext({ requireTenant: true }),
  staffController.getStaffMe
);

// 2. Self-Service: Staff member updates own profile (must precede /:id)
router.patch(
  '/me',
  authenticate,
  tenantContext({ requireTenant: true }),
  validate(staffSchemas.updateStaffSelfSchema),
  staffController.updateStaffSelf
);

// 3. List staff members (academic-year-aware)
router.get(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'read'),
  academicYearContext,
  validate(staffSchemas.listStaffSchema),
  staffController.listStaff
);

// 3a. Staff Directory academic-year setup summary & prerequisites
router.get(
  '/year-setup',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'read'),
  academicYearContext,
  staffController.getStaffYearSetup
);

// 3b. Prepare Staff Roster for upcoming academic year (loads previous year as PENDING)
router.post(
  '/year-prepare',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'edit'),
  academicYearContext,
  validate(staffSchemas.prepareStaffRosterSchema),
  staffController.prepareStaffRoster
);

// 3c. Bulk update upcoming-year staff roster decisions (CONTINUING / NOT_CONTINUING / PENDING)
router.post(
  '/year-roster/bulk',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'edit'),
  academicYearContext,
  validate(staffSchemas.bulkUpdateStaffRosterSchema),
  staffController.bulkUpdateStaffRoster
);

// 3d. Complete staff roster preparation review for the selected year
router.post(
  '/complete-year-setup',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'edit'),
  academicYearContext,
  staffController.completeStaffYearSetup
);

// 4. Bulk import staff members (must precede /:id)
router.post(
  '/bulk-import',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'create'),
  academicYearContext,
  validate(staffSchemas.bulkImportStaffSchema),
  staffController.bulkImportStaff
);

// 5. Get single staff member by ID
router.get(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'read'),
  academicYearContext,
  validate(staffSchemas.staffParamsSchema),
  staffController.getStaff
);

// 5a. Create staff member
router.post(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'create'),
  academicYearContext,
  validate(staffSchemas.createStaffSchema),
  staffController.createStaff
);

// 6. Update per-year roster decision for a single staff member
router.patch(
  '/:id/year-roster',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'edit'),
  academicYearContext,
  validate(staffSchemas.updateStaffYearRosterSchema),
  staffController.updateStaffYearRoster
);

// 7. Update staff assignments (class teacher and subjects)
router.patch(
  '/:id/assignment',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'edit'),
  academicYearContext,
  validate(staffSchemas.assignStaffSchema),
  staffController.assignStaff
);

// 8. Update staff member
router.patch(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'edit'),
  academicYearContext,
  validate(staffSchemas.updateStaffSchema),
  staffController.updateStaff
);

// 9. Delete staff member
router.delete(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('staff', 'delete'),
  academicYearContext,
  validate(staffSchemas.staffParamsSchema),
  staffController.deleteStaff
);

export default router;
