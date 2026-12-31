import { Router } from 'express';
import * as leaveController from './leave.controller.js';
import * as leaveSchemas from './leave.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission, requireRole } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';

/**
 * Custom Authorization Gate for Reading Leaves:
 * Allows institutional staff with 'leaves.read' OR authenticated parents (child-scoped in service).
 */
export const requireLeavesReadOrParent = (req, res, next) => {
  const user = req.auth || req.user;
  const role = user?.systemRole || user?.role;
  if (role === SYSTEM_ROLES.PARENT) {
    return next();
  }
  return requirePermission('leaves', 'read')(req, res, next);
};

/**
 * Custom Authorization Gate for Creating Leaves:
 * Allows institutional staff with 'leaves.create' OR authenticated parents (child-scoped in service).
 */
export const requireLeavesCreateOrParent = (req, res, next) => {
  const user = req.auth || req.user;
  const role = user?.systemRole || user?.role;
  if (role === SYSTEM_ROLES.PARENT) {
    return next();
  }
  return requirePermission('leaves', 'create')(req, res, next);
};

/**
 * Custom Authorization Gate for Editing Student Leaves:
 * Allows institutional staff with 'leaves.edit' OR authenticated parents (child-scoped in service).
 */
export const requireLeavesEditOrParent = (req, res, next) => {
  const user = req.auth || req.user;
  const role = user?.systemRole || user?.role;
  if (role === SYSTEM_ROLES.PARENT) {
    return next();
  }
  return requirePermission('leaves', 'edit')(req, res, next);
};

// ============================================================
// STUDENT LEAVE ROUTES (Mounted under /api/v1/students)
// ============================================================
const studentLeaveRouter = Router();

/**
 * Student Leave History List
 * GET /api/v1/students/:studentId/leaves
 */
studentLeaveRouter.get(
  '/:studentId/leaves',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireLeavesReadOrParent,
  validate(leaveSchemas.listStudentLeavesSchema),
  leaveController.listStudentLeaves
);

/**
 * Create Student Leave Application
 * POST /api/v1/students/:studentId/leaves
 */
studentLeaveRouter.post(
  '/:studentId/leaves',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireLeavesCreateOrParent,
  validate(leaveSchemas.createStudentLeaveSchema),
  leaveController.createStudentLeave
);

/**
 * Edit Pending Student Leave Application
 * PATCH /api/v1/students/:studentId/leaves/:id
 */
studentLeaveRouter.patch(
  '/:studentId/leaves/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireLeavesEditOrParent,
  validate(leaveSchemas.updateStudentLeaveSchema),
  leaveController.updateStudentLeave
);

// ============================================================
// STAFF LEAVE ROUTES (Mounted under /api/v1/staff)
// ============================================================
const staffLeaveRouter = Router();

/**
 * Staff Self Leave History List
 * GET /api/v1/staff/me/leaves
 */
staffLeaveRouter.get(
  '/me/leaves',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireRole(
    SYSTEM_ROLES.SCHOOL_ADMIN,
    SYSTEM_ROLES.PRINCIPAL,
    SYSTEM_ROLES.TEACHER,
    SYSTEM_ROLES.STAFF
  ),
  requirePermission('leaves', 'read'),
  validate(leaveSchemas.listStaffLeavesSchema),
  leaveController.listStaffLeaves
);

/**
 * Create Staff Self Leave Application
 * POST /api/v1/staff/me/leaves
 */
staffLeaveRouter.post(
  '/me/leaves',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireRole(
    SYSTEM_ROLES.SCHOOL_ADMIN,
    SYSTEM_ROLES.PRINCIPAL,
    SYSTEM_ROLES.TEACHER,
    SYSTEM_ROLES.STAFF
  ),
  requirePermission('leaves', 'create'),
  validate(leaveSchemas.createStaffLeaveSchema),
  leaveController.createStaffLeave
);

/**
 * Edit own PENDING leave application
 * PATCH /api/v1/staff/me/leaves/:id
 */
staffLeaveRouter.patch(
  '/me/leaves/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireRole(
    SYSTEM_ROLES.SCHOOL_ADMIN,
    SYSTEM_ROLES.PRINCIPAL,
    SYSTEM_ROLES.TEACHER,
    SYSTEM_ROLES.STAFF
  ),
  requirePermission('leaves', 'edit'),
  validate(leaveSchemas.updateStaffLeaveSchema),
  leaveController.updateStaffLeave
);

/**
 * Delete own PENDING leave application
 * DELETE /api/v1/staff/me/leaves/:id
 */
staffLeaveRouter.delete(
  '/me/leaves/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireRole(
    SYSTEM_ROLES.SCHOOL_ADMIN,
    SYSTEM_ROLES.PRINCIPAL,
    SYSTEM_ROLES.TEACHER,
    SYSTEM_ROLES.STAFF
  ),
  requirePermission('leaves', 'delete'),
  validate(leaveSchemas.deleteStaffLeaveSchema),
  leaveController.deleteStaffLeave
);

/**
 * Cancel own APPROVED leave application
 * POST /api/v1/staff/me/leaves/:id/cancel
 */
staffLeaveRouter.post(
  '/me/leaves/:id/cancel',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireRole(
    SYSTEM_ROLES.SCHOOL_ADMIN,
    SYSTEM_ROLES.PRINCIPAL,
    SYSTEM_ROLES.TEACHER,
    SYSTEM_ROLES.STAFF
  ),
  requirePermission('leaves', 'edit'),
  validate(leaveSchemas.cancelLeaveSchema),
  leaveController.cancelStaffLeave
);

/**
 * Class Teacher: Student Leave Requests of own class (read-only)
 * GET /api/v1/staff/me/class-leaves
 */
staffLeaveRouter.get(
  '/me/class-leaves',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireRole(SYSTEM_ROLES.TEACHER),
  requirePermission('leaves', 'read'),
  validate(leaveSchemas.listStaffLeavesSchema),
  leaveController.listClassStudentLeaves
);

/**
 * Class Teacher: Approve / Reject a student leave of own section/class
 * PATCH /api/v1/staff/me/class-leaves/:id/status
 */
staffLeaveRouter.patch(
  '/me/class-leaves/:id/status',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireRole(SYSTEM_ROLES.TEACHER),
  requirePermission('leaves', 'edit'),
  validate(leaveSchemas.updateLeaveStatusSchema),
  leaveController.updateClassStudentLeaveStatus
);

// ============================================================
// INSTITUTIONAL LEAVE ROUTES (Mounted under /api/v1/leaves)
// ============================================================
const leaveRouter = Router();

/**
 * Pending Leaves Count for Administrative Backlog
 * GET /api/v1/leaves/pending-count
 */
leaveRouter.get(
  '/pending-count',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'read'),
  academicYearContext,
  leaveController.getPendingLeavesCount
);

/**
 * Tenant-wide Leave Listing (Admin)
 * GET /api/v1/leaves
 */
leaveRouter.get(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'read'),
  academicYearContext,
  validate(leaveSchemas.listLeavesSchema),
  leaveController.listTenantLeaves
);

// ============================================================
// LEAVE APPROVAL RULES ROUTES (Mounted under /api/v1/leaves/rules)
// ============================================================

/**
 * List all leave approval rules for the active tenant
 * GET /api/v1/leaves/rules
 */
leaveRouter.get(
  '/rules',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'read'),
  leaveController.listLeaveApprovalRules
);

/**
 * Create a new leave approval rule
 * POST /api/v1/leaves/rules
 */
leaveRouter.post(
  '/rules',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'create'),
  validate(leaveSchemas.createLeaveApprovalRuleSchema),
  leaveController.createLeaveApprovalRule
);

/**
 * Update an existing leave approval rule
 * PATCH /api/v1/leaves/rules/:id
 */
leaveRouter.patch(
  '/rules/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'edit'),
  validate(leaveSchemas.updateLeaveApprovalRuleSchema),
  leaveController.updateLeaveApprovalRule
);

/**
 * Delete a leave approval rule
 * DELETE /api/v1/leaves/rules/:id
 */
leaveRouter.delete(
  '/rules/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'delete'),
  validate(leaveSchemas.deleteLeaveApprovalRuleSchema),
  leaveController.deleteLeaveApprovalRule
);

/**
 * Single Leave Application Details (Admin)
 * GET /api/v1/leaves/:id
 */
leaveRouter.get(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'read'),
  validate(leaveSchemas.getLeaveSchema),
  leaveController.getLeaveById
);

/**
 * Update Leave Application Status (Approve / Reject / Cancel) (Admin)
 * PATCH /api/v1/leaves/:id/status
 */
leaveRouter.patch(
  '/:id/status',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'edit'),
  validate(leaveSchemas.updateLeaveStatusSchema),
  leaveController.updateLeaveStatus
);

/**
 * Cancel Approved Leave Application (Admin)
 * POST /api/v1/leaves/:id/cancel
 */
leaveRouter.post(
  '/:id/cancel',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'edit'),
  validate(leaveSchemas.cancelLeaveSchema),
  leaveController.cancelLeave
);

/**
 * Delete Leave Application (Admin)
 * DELETE /api/v1/leaves/:id
 */
leaveRouter.delete(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('leaves', 'delete'),
  validate(leaveSchemas.deleteLeaveSchema),
  leaveController.deleteLeave
);

export {
  studentLeaveRouter as studentLeaveRoutes,
  staffLeaveRouter as staffLeaveRoutes,
  leaveRouter as leaveRoutes
};
export default leaveRouter;
