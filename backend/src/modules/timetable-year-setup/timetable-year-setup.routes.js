import { Router } from 'express';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';
import { prisma } from '../../database/prisma.client.js';
import { putTemplateSchema } from '../timetables/timetable.schemas.js';
import { hasTimetableYearSchema } from '../timetables/timetable-year.helper.js';
import { AppError } from '../../utils/app-error.js';
import * as controller from './timetable-year-setup.controller.js';
import * as schemas from './timetable-year-setup.schemas.js';

const withAcademicYearContext = (req, res, next) => {
  if (typeof prisma?.academicYear?.findFirst !== 'function') {
    return next();
  }
  return academicYearContext(req, res, next);
};

const requireTimetableYearSchema = async (req, res, next) => {
  try {
    const ready = await hasTimetableYearSchema(prisma);
    if (!ready) {
      return next(
        new AppError(
          'Timetable academic-year database tables are not created yet in the connected database. Apply migration 20261224100000_academic_year_timetables and restart the backend.',
          503,
          'SERVICE_UNAVAILABLE'
        )
      );
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

const router = Router();

router.get(
  '/overview',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  validate(schemas.overviewQuerySchema),
  controller.getOverview
);

router.post(
  '/start',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTimetableYearSchema,
  withAcademicYearContext,
  requirePermission('timetables', 'create'),
  validate(schemas.startSetupSchema),
  controller.startSetup
);

router.get(
  '/template',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  controller.getTemplate
);

router.put(
  '/template',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTimetableYearSchema,
  withAcademicYearContext,
  requirePermission('timetables', 'edit'),
  validate(putTemplateSchema),
  controller.saveTemplate
);

router.post(
  '/template/copy',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTimetableYearSchema,
  withAcademicYearContext,
  requirePermission('timetables', 'create'),
  validate(schemas.copyTemplateSchema),
  controller.copyTemplate
);

router.post(
  '/carry-forward',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTimetableYearSchema,
  withAcademicYearContext,
  requirePermission('timetables', 'create'),
  validate(schemas.carryForwardSchema),
  controller.carryForward
);

router.put(
  '/classes/:classId/no-timetable',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTimetableYearSchema,
  withAcademicYearContext,
  requirePermission('timetables', 'edit'),
  validate(schemas.toggleNoTimetableClassSchema),
  controller.toggleNoTimetableClass
);

router.get(
  '/review',
  authenticate,
  tenantContext({ requireTenant: true }),
  withAcademicYearContext,
  requirePermission('timetables', 'read'),
  controller.getReview
);

router.post(
  '/publish',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTimetableYearSchema,
  withAcademicYearContext,
  requirePermission('timetables', 'edit'),
  validate(schemas.publishSetupSchema),
  controller.publishSetup
);

router.post(
  '/unpublish',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireTimetableYearSchema,
  withAcademicYearContext,
  requirePermission('timetables', 'edit'),
  validate(schemas.unpublishSetupSchema),
  controller.unpublishSetup
);

export default router;
