import { Router } from 'express';
import * as noticeController from './notice.controller.js';
import * as noticeSchemas from './notice.schemas.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { academicYearContext } from '../../middleware/academic-year.middleware.js';

/**
 * Notice gates. Teachers are NOT exempt: they need the matching 'noticeboard' permission on their
 * role (Roles & Permissions). Class-assignment / ownership checks stay in NoticeService.
 * (Export names kept for backwards compatibility.)
 */
export const requireNoticeCreateOrTeacher = requirePermission('noticeboard', 'create');

export const requireNoticeEditOrTeacher = requirePermission('noticeboard', 'edit');

export const requireNoticeDeleteOrTeacher = requirePermission('noticeboard', 'delete');

const router = Router();

/**
 * List / Query Notices
 * GET /api/v1/notices
 */
router.get(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  academicYearContext,
  validate(noticeSchemas.listNoticesSchema),
  noticeController.listNotices
);

/**
 * Create a Notice
 * POST /api/v1/notices
 */
router.post(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireNoticeCreateOrTeacher,
  validate(noticeSchemas.createNoticeSchema),
  noticeController.createNotice
);

/**
 * Get Notice by ID
 * GET /api/v1/notices/:id
 */
router.get(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  validate(noticeSchemas.getNoticeByIdSchema),
  noticeController.getNoticeById
);

/**
 * Update Notice (PUT)
 * PUT /api/v1/notices/:id
 */
router.put(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireNoticeEditOrTeacher,
  validate(noticeSchemas.updateNoticeSchema),
  noticeController.updateNotice
);

/**
 * Update Notice (PATCH)
 * PATCH /api/v1/notices/:id
 */
router.patch(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireNoticeEditOrTeacher,
  validate(noticeSchemas.updateNoticeSchema),
  noticeController.updateNotice
);

/**
 * Delete Notice
 * DELETE /api/v1/notices/:id
 */
router.delete(
  '/:id',
  authenticate,
  tenantContext({ requireTenant: true }),
  requireNoticeDeleteOrTeacher,
  validate(noticeSchemas.deleteNoticeSchema),
  noticeController.deleteNotice
);

/**
 * Record Notice Read Receipt (POST)
 * POST /api/v1/notices/:id/view
 */
router.post(
  '/:id/view',
  authenticate,
  tenantContext({ requireTenant: true }),
  validate(noticeSchemas.markNoticeViewedSchema),
  noticeController.markNoticeViewed
);

/**
 * Record Notice Read Receipt (PATCH)
 * PATCH /api/v1/notices/:id/view
 */
router.patch(
  '/:id/view',
  authenticate,
  tenantContext({ requireTenant: true }),
  validate(noticeSchemas.markNoticeViewedSchema),
  noticeController.markNoticeViewed
);

export { router as noticeRoutes };
export default router;
