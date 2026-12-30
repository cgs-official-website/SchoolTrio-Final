import { Router } from 'express';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import * as dashboardController from './dashboard.controller.js';
import * as dashboardYearController from './dashboard-year.controller.js';

const router = Router();

/**
 * AI Daily Work Briefing Endpoint
 * Scoped to active tenant and authenticated user.
 */
router.post(
  '/ai-briefing',
  authenticate,
  tenantContext({ requireTenant: true }),
  dashboardController.getAiBriefing
);

/**
 * Dashboard numbers of an upcoming academic year.
 * GET /api/v1/dashboard/year-summary?academicYearId=<uuid>
 */
router.get(
  '/year-summary',
  authenticate,
  tenantContext({ requireTenant: true }),
  dashboardYearController.getYearSummary
);

export default router;

