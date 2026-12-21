import { Router } from 'express';
import * as transportController from './transport.controller.js';
import * as transportSchemas from './transport.schemas.js';
import * as v2Controller from './transport.v2.controller.js';
import * as v2Schemas from './transport.v2.schemas.js';
import * as yearController from './transport.year.controller.js';
import * as yearSchemas from './transport.year.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { hasAdminPanelScope } from '../../utils/access-scope.js';
import { ForbiddenError } from '../../utils/app-error.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

/**
 * Custom Authorization Gate for Reading Transport:
 * Allows institutional staff with 'transport.read' OR authenticated teachers/parents/students (scoped in service).
 */
export const requireTransportReadOrCustody = (req, res, next) => {
  const user = req.auth || req.user;
  const role = (user?.systemRole || user?.role || '').toUpperCase();
  if (
    role === SYSTEM_ROLES.PARENT ||
    role === 'PARENT' ||
    role === SYSTEM_ROLES.STUDENT ||
    role === 'STUDENT' ||
    role === SYSTEM_ROLES.TEACHER ||
    role === 'TEACHER' ||
    user?.loginPanel === 'teacher'
  ) {
    return next();
  }
  return requirePermission('transport', 'read')(req, res, next);
};

const router = Router();

// ============================================================
// VEHICLE ROUTES
// ============================================================

router.get(
  '/vehicles',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(transportSchemas.listVehiclesSchema),
  transportController.listVehicles
);

router.get(
  '/vehicles/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(transportSchemas.vehicleIdParamSchema),
  transportController.getVehicleById
);

router.post(
  '/vehicles',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'create'),
  validate(transportSchemas.createVehicleSchema),
  transportController.createVehicle
);

router.patch(
  '/vehicles/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(transportSchemas.updateVehicleSchema),
  transportController.updateVehicle
);

router.delete(
  '/vehicles/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'delete'),
  validate(transportSchemas.vehicleIdParamSchema),
  transportController.deleteVehicle
);

// ============================================================
// ROUTE ROUTES
// ============================================================

router.get(
  '/routes',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTransportReadOrCustody,
  validate(transportSchemas.listRoutesSchema),
  transportController.listRoutes
);

router.get(
  '/routes/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTransportReadOrCustody,
  validate(transportSchemas.routeIdParamSchema),
  transportController.getRouteById
);

router.post(
  '/routes',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'create'),
  validate(transportSchemas.createRouteSchema),
  transportController.createRoute
);

router.patch(
  '/routes/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(transportSchemas.updateRouteSchema),
  transportController.updateRoute
);

router.delete(
  '/routes/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'delete'),
  validate(transportSchemas.routeIdParamSchema),
  transportController.deleteRoute
);

// ============================================================
// ROUTE STOP ROUTES
// ============================================================

router.post(
  '/routes/:routeId/stops',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'create'),
  validate(transportSchemas.createStopSchema),
  transportController.createRouteStop
);

router.patch(
  '/stops/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(transportSchemas.updateStopSchema),
  transportController.updateRouteStop
);

router.delete(
  '/stops/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'delete'),
  validate(transportSchemas.stopIdParamSchema),
  transportController.deleteRouteStop
);

// ============================================================
// STUDENT TRANSPORT ASSIGNMENT ROUTES
// ============================================================

router.get(
  '/assignments',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTransportReadOrCustody,
  validate(transportSchemas.listAssignmentsSchema),
  transportController.listStudentAssignments
);

router.post(
  '/routes/:routeId/assign',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(transportSchemas.assignStudentSchema),
  transportController.assignStudentToRoute
);

router.post(
  '/routes/:routeId/unassign',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(transportSchemas.unassignStudentSchema),
  transportController.unassignStudentFromRoute
);

// ============================================================
// TRANSPORT V2 (additive): BUS STOPS, BUS FEES, STUDENT MAPPINGS
// ============================================================

// Parent / student: transport details (bus, stop, distance, fee) of their own children
router.get(
  '/my-transport',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTransportReadOrCustody,
  validate(v2Schemas.myTransportSchema),
  v2Controller.getMyTransport
);

router.get(
  '/bus-stops',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(v2Schemas.listBusStopsSchema),
  v2Controller.listBusStops
);

router.get(
  '/slabs',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(v2Schemas.listBusStopsSchema),
  v2Controller.listSlabNames
);

router.get(
  '/bus-stops/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(v2Schemas.busStopIdParamSchema),
  v2Controller.getBusStop
);

router.post(
  '/bus-stops',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'create'),
  validate(v2Schemas.createBusStopSchema),
  v2Controller.createBusStop
);

router.patch(
  '/bus-stops/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(v2Schemas.updateBusStopSchema),
  v2Controller.updateBusStop
);

router.delete(
  '/bus-stops/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'delete'),
  validate(v2Schemas.busStopIdParamSchema),
  v2Controller.deleteBusStop
);

router.get(
  '/fees',
  authenticate,
  tenantContext({ requireTenant: true }),
  academicYearContext,
  requirePermission('transport', 'read'),
  validate(v2Schemas.listBusFeesSchema),
  v2Controller.listBusFees
);

router.get(
  '/fees/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(v2Schemas.busFeeIdParamSchema),
  v2Controller.getBusFee
);

router.post(
  '/fees/sync-invoices',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  v2Controller.syncTransportInvoices
);

router.post(
  '/fees',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'create'),
  validate(v2Schemas.createBusFeeSchema),
  v2Controller.createBusFee
);

router.patch(
  '/fees/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(v2Schemas.updateBusFeeSchema),
  v2Controller.updateBusFee
);

router.delete(
  '/fees/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'delete'),
  validate(v2Schemas.busFeeIdParamSchema),
  v2Controller.deleteBusFee
);

router.post(
  '/mappings',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'create'),
  validate(v2Schemas.createMappingSchema),
  v2Controller.createMappings
);

router.patch(
  '/mappings/:studentId',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(v2Schemas.updateMappingSchema),
  v2Controller.updateMapping
);

router.delete(
  '/mappings/:studentId',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(v2Schemas.mappingStudentParamSchema),
  v2Controller.deleteMapping
);

const ADMIN_ROLES = new Set([SYSTEM_ROLES.SUPER_ADMIN, SYSTEM_ROLES.SCHOOL_ADMIN, SYSTEM_ROLES.PRINCIPAL]);

const requireTransportAdmin = (req, _res, next) => {
  const user = req.auth || req.user;
  const role = String(user?.systemRole || user?.role || '').toUpperCase();
  if (ADMIN_ROLES.has(role) || hasAdminPanelScope(user)) {
    return next();
  }
  return next(new ForbiddenError('Administrator role required for transport approval or activation actions'));
};

// ============================================================
// TRANSPORT ACADEMIC-YEAR WORKFLOW (PREPARE -> REVIEW -> APPROVE -> ACTIVATE)
// ============================================================

router.get(
  '/year/:yearId/overview',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.yearOverviewQuerySchema),
  yearController.getOverview
);

router.post(
  '/year/:yearId/start',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.startYearSetupSchema),
  yearController.startSetup
);

router.post(
  '/year/:yearId/approve',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  requireTransportAdmin,
  validate(yearSchemas.yearIdParamSchema),
  yearController.approveSetup
);

router.post(
  '/year/:yearId/reopen',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  requireTransportAdmin,
  validate(yearSchemas.reopenYearSetupSchema),
  yearController.reopenSetup
);

router.post(
  '/year/:yearId/cancel',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  requireTransportAdmin,
  validate(yearSchemas.cancelYearSetupSchema),
  yearController.cancelSetup
);

router.post(
  '/year/:yearId/generate-invoices',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  requireTransportAdmin,
  validate(yearSchemas.yearIdParamSchema),
  yearController.generateInvoices
);

router.post(
  '/year/stamp-legacy-nulls',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  requireTransportAdmin,
  yearController.stampLegacyYears
);

router.get(
  '/year/:yearId/routes',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.yearIdParamSchema),
  yearController.listRoutes
);

router.post(
  '/year/:yearId/routes',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.createYearRouteSchema),
  yearController.createRoute
);

router.patch(
  '/year/:yearId/routes/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.updateYearRouteSchema),
  yearController.updateRoute
);

router.delete(
  '/year/:yearId/routes/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.yearChildParamSchema),
  yearController.deleteRoute
);

router.get(
  '/year/:yearId/stops',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.yearIdParamSchema),
  yearController.listStops
);

router.post(
  '/year/:yearId/stops',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.createYearStopSchema),
  yearController.createStop
);

router.patch(
  '/year/:yearId/stops/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.updateYearStopSchema),
  yearController.updateStop
);

router.delete(
  '/year/:yearId/stops/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.yearChildParamSchema),
  yearController.deleteStop
);

router.get(
  '/year/:yearId/stop-links',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.yearIdParamSchema),
  yearController.listStopLinks
);

router.post(
  '/year/:yearId/stop-links',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.createYearStopLinkSchema),
  yearController.createStopLink
);

router.delete(
  '/year/:yearId/stop-links/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.yearChildParamSchema),
  yearController.deleteStopLink
);

router.get(
  '/year/:yearId/fee-drafts',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.listYearFeeDraftsSchema),
  yearController.listFeeDrafts
);

router.post(
  '/year/:yearId/fee-drafts/confirm-all',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.yearIdParamSchema),
  yearController.confirmAllFeeDrafts
);

router.post(
  '/year/:yearId/fee-drafts',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.createYearFeeDraftSchema),
  yearController.createFeeDraft
);

router.patch(
  '/year/:yearId/fee-drafts/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.updateYearFeeDraftSchema),
  yearController.updateFeeDraft
);

router.delete(
  '/year/:yearId/fee-drafts/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.yearChildParamSchema),
  yearController.deleteFeeDraft
);

router.get(
  '/year/:yearId/assignments',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.yearIdParamSchema),
  yearController.listAssignments
);

router.get(
  '/year/:yearId/non-continuing',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.yearIdParamSchema),
  yearController.listNonContinuing
);

router.get(
  '/year/:yearId/students',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'read'),
  validate(yearSchemas.listYearStudentsSchema),
  yearController.listEligibleStudents
);

router.post(
  '/year/:yearId/assignments',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.createYearAssignmentSchema),
  yearController.createAssignments
);

router.patch(
  '/year/:yearId/assignments/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.updateYearAssignmentSchema),
  yearController.updateAssignment
);

router.delete(
  '/year/:yearId/assignments/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.yearChildParamSchema),
  yearController.deleteAssignment
);

router.post(
  '/year/:yearId/assignments/approve',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  requireTransportAdmin,
  validate(yearSchemas.bulkAssignmentDecisionSchema),
  yearController.approveAssignments
);

router.post(
  '/year/:yearId/assignments/reject',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  requireTransportAdmin,
  validate(yearSchemas.bulkAssignmentDecisionSchema),
  yearController.rejectAssignments
);

router.post(
  '/year/:yearId/assignments/refresh-proposals',
  authenticate,
  tenantContext({ requireTenant: true }),
  requirePermission('transport', 'edit'),
  validate(yearSchemas.yearIdParamSchema),
  yearController.refreshProposals
);

// Fee Reports -> Transport Report (read-only, needs fees.read)
router.get(
  '/reports/students',
  authenticate,
  tenantContext({ requireTenant: true }),
  academicYearContext,
  requirePermission('fees', 'read'),
  validate(v2Schemas.transportReportStudentsSchema),
  v2Controller.getReportStudents
);

router.get(
  '/reports/payments',
  authenticate,
  tenantContext({ requireTenant: true }),
  academicYearContext,
  requirePermission('fees', 'read'),
  validate(v2Schemas.transportReportPaymentsSchema),
  v2Controller.getReportPayments
);

export default router;
