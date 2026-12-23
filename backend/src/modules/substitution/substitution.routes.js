import { Router } from 'express';
import * as substitutionController from './substitution.controller.js';
import * as substitutionSchemas from './substitution.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';
import { prisma } from '../../database/prisma.client.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

const withAcademicYearContext = (req, res, next) => {
  if (typeof prisma?.academicYear?.findFirst !== 'function') {
    return next();
  }
  return academicYearContext(req, res, next);
};
import { hasAdminPanelScope } from '../../utils/access-scope.js';
import { ForbiddenError } from '../../utils/app-error.js';

const BUILTIN_ADMIN_ROLES = new Set([
  SYSTEM_ROLES.SUPER_ADMIN,
  SYSTEM_ROLES.SCHOOL_ADMIN,
  SYSTEM_ROLES.PRINCIPAL,
  'TENANT_ADMIN',
  'ADMIN'
]);

/**
 * Checks whether an authenticated actor has administrative panel scope
 * (built-in admin/principal/superadmin OR custom role with loginPanel === 'admin').
 */
export function hasSubstitutionAdminScope(actor) {
  if (!actor) return false;
  if (hasAdminPanelScope(actor)) return true;

  const systemRole = String(actor.systemRole || actor.role || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  if (BUILTIN_ADMIN_ROLES.has(systemRole)) {
    return true;
  }

  if (
    Array.isArray(actor.roles) &&
    actor.roles.some((r) => BUILTIN_ADMIN_ROLES.has(String(r).trim().toUpperCase().replace(/\s+/g, '_')))
  ) {
    return true;
  }

  return false;
}

/**
 * Middleware rejecting non-admin-panel actors (teachers, parents, students, teacher-panel custom roles)
 * even if they carry timetables.read or timetables.edit/create defaults.
 */
export const requireSubstitutionAdminScope = (req, _res, next) => {
  const actor = req.auth || req.user;
  if (!hasSubstitutionAdminScope(actor)) {
    return next(
      new ForbiddenError('Access denied: admin panel access is required for substitution management')
    );
  }
  return next();
};

/**
 * Allows admins with either 'timetables:edit' or 'timetables:create' permission.
 */
export const requireTimetableWritePermission = (req, res, next) => {
  requirePermission('timetables', 'edit')(req, res, (editErr) => {
    if (!editErr) return next();
    if (editErr instanceof ForbiddenError && editErr.message?.includes("missing 'edit' permission")) {
      return requirePermission('timetables', 'create')(req, res, next);
    }
    return next(editErr);
  });
};

const router = Router();

/**
 * List Approved teacher absences and derived substitution progress
 * GET /api/v1/substitution/absences
 */
router.get(
  '/absences',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.listAbsencesSchema),
  substitutionController.listAbsences
);

/**
 * Get absence detail + grouped existing substitution rows + skippedDates
 * GET /api/v1/substitution/absences/:leaveId
 */
router.get(
  '/absences/:leaveId',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.leaveIdParamSchema),
  substitutionController.getAbsenceDetail
);

/**
 * Idempotently generate PENDING substitution slots for an Approved teaching leave
 * POST /api/v1/substitution/absences/:leaveId/generate
 */
router.post(
  '/absences/:leaveId/generate',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requireTimetableWritePermission,
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.generateSubstitutionsSchema),
  substitutionController.generateSubstitutions
);

/**
 * List available (eligible/ineligible) teachers for a substitution slot or query parameters
 * GET /api/v1/substitution/available-teachers
 */
router.get(
  '/available-teachers',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.availableTeachersSchema),
  substitutionController.getAvailableTeachers
);

/**
 * Suggest conflict-free top-5 substitutes across PENDING/ASSIGNED slots (no persistence)
 * POST /api/v1/substitution/suggest
 */
router.post(
  '/suggest',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.suggestSubstitutionsSchema),
  substitutionController.suggestSubstitutions
);

/**
 * Atomically assign substitutes in batch (all-or-nothing, advisory locked)
 * POST /api/v1/substitution/assign
 */
router.post(
  '/assign',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requireTimetableWritePermission,
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.assignSubstitutionsSchema),
  substitutionController.assignSubstitutions
);

/**
 * List PUBLISHED substitution classes assigned to the logged-in teacher
 * GET /api/v1/substitution/my-classes
 * (Must stay declared before /:id and does NOT require admin panel scope)
 */
router.get(
  '/my-classes',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  validate(substitutionSchemas.myClassesSchema),
  substitutionController.getMyClasses
);

/**
 * Count upcoming unseen PUBLISHED substitution classes for the logged-in teacher
 * GET /api/v1/substitution/my-classes/unseen-count
 */
router.get(
  '/my-classes/unseen-count',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  substitutionController.getMyUnseenCount
);

/**
 * Mark unseen PUBLISHED substitution classes for the logged-in teacher as seen
 * PATCH /api/v1/substitution/my-classes/mark-seen
 */
router.patch(
  '/my-classes/mark-seen',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  validate(substitutionSchemas.markSubstitutionsSeenSchema),
  substitutionController.markMySubstitutionsSeen
);

/**
 * Daily dashboard view of non-cancelled substitutions for a date
 * GET /api/v1/substitution/daily
 */
router.get(
  '/daily',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.dailySubstitutionsSchema),
  substitutionController.getDailySubstitutions
);

/**
 * Paginated substitution history (all statuses incl. CANCELLED, newest first)
 * GET /api/v1/substitution/history
 */
router.get(
  '/history',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.historySubstitutionsSchema),
  substitutionController.getSubstitutionHistory
);

/**
 * DB-computed summary statistics for the substitution module
 * GET /api/v1/substitution/summary
 */
router.get(
  '/summary',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.summarySubstitutionsSchema),
  substitutionController.getSubstitutionSummary
);

/**
 * Publish ASSIGNED substitution rows for an Approved leave & notify teachers
 * POST /api/v1/substitution/publish
 */
router.post(
  '/publish',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requireTimetableWritePermission,
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.publishSubstitutionsSchema),
  substitutionController.publishSubstitutions
);

/**
 * Cancel a PENDING, ASSIGNED, or PUBLISHED substitution assignment
 * POST /api/v1/substitution/:id/cancel
 */
router.post(
  '/:id/cancel',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requireTimetableWritePermission,
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.cancelSubstitutionSchema),
  substitutionController.cancelSubstitution
);

/**
 * Update or reassign a single PENDING, ASSIGNED, or PUBLISHED substitution slot
 * PUT /api/v1/substitution/:id
 */
router.put(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requireTimetableWritePermission,
  requireSubstitutionAdminScope,
  validate(substitutionSchemas.updateSubstitutionSchema),
  substitutionController.updateSubstitution
);

export default router;
