import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import * as canteenService from './canteen.service.js';
import * as canteenRepository from './canteen.repository.js';
import canteenRoutes from './canteen.routes.js';
import { addDaysIso } from '../../utils/date-range.js';
import { ConflictError, ValidationError } from '../../utils/app-error.js';
import { SYSTEM_ROLES } from '../../config/constants.js';

vi.mock('./canteen.repository.js');
vi.mock('../notifications/notifications.repository.js', () => ({
  createNotification: vi.fn().mockResolvedValue({}),
  syncSchoolPendingNotifications: vi.fn().mockResolvedValue({ count: 0 })
}));
vi.mock('../notifications/notifications.helpers.js', () => ({
  notifyUsers: vi.fn().mockResolvedValue({ count: 0 }),
  parentUserIdsForStudent: vi.fn().mockResolvedValue([])
}));
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));
vi.mock('../../services/redis-cache.service.js', () => ({
  RedisCacheService: {
    del: vi.fn().mockResolvedValue(true)
  }
}));
vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    const rawActor = req.headers['x-test-actor'] ? JSON.parse(req.headers['x-test-actor']) : null;
    req.auth = rawActor;
    req.user = rawActor;
    next();
  }
}));
vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    const actor = req.auth || req.user;
    req.tenant = { schoolId: actor?.schoolId };
    next();
  }
}));

describe('Canteen Request Past-Date Protection (Asia/Kolkata)', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const studentId = '22222222-2222-4222-8222-222222222222';
  const reqId = '33333333-3333-4333-8333-333333333333';
  const adminActor = { id: 'admin-1', userId: 'admin-1', systemRole: SYSTEM_ROLES.SCHOOL_ADMIN, schoolId };

  const todayIst = canteenService.formatIstDate(new Date());
  const yesterdayIst = addDaysIso(todayIst, -1);
  const tomorrowIst = addDaysIso(todayIst, 1);

  const makeRow = (date, status = 'Pending') => ({
    id: reqId,
    schoolId,
    studentId,
    status,
    totalAmount: 50,
    itemDetails: { mealType: 'Lunch', date },
    student: { id: studentId, firstName: 'Diya', lastName: 'K', classId: '44444444-4444-4444-8444-444444444444' },
    createdAt: new Date(`${date}T05:00:00Z`),
    updatedAt: new Date(`${date}T05:00:00Z`)
  });

  beforeEach(() => {
    vi.clearAllMocks();
    canteenRepository.runTransaction.mockImplementation(async (cb) => cb({}));
    canteenRepository.countPendingCanteenRequests.mockResolvedValue(0);
    canteenRepository.updateCanteenRequestStatus.mockImplementation(
      async (_sId, id, newStatus, details) => ({
        ...makeRow(details?.date || todayIst, newStatus),
        id,
        itemDetails: details
      })
    );
  });

  it('rejects yesterday requests with HTTP 400 / ValidationError for Approved, Cancelled, and Delivered', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/canteen', canteenRoutes);
    app.use((err, _req, res, _next) => {
      res.status(err.statusCode || 500).json({
        success: false,
        error: { code: err.code, message: err.message }
      });
    });

    for (const targetStatus of ['Approved', 'Cancelled', 'Delivered']) {
      canteenRepository.lockCanteenRequestForUpdate.mockResolvedValueOnce(makeRow(yesterdayIst, 'Pending'));

      await expect(
        canteenService.updateCanteenRequestStatus(schoolId, reqId, { status: targetStatus }, adminActor)
      ).rejects.toThrow(ValidationError);

      canteenRepository.lockCanteenRequestForUpdate.mockResolvedValueOnce(makeRow(yesterdayIst, 'Pending'));
      const httpRes = await request(app)
        .patch(`/api/v1/canteen/requests/${reqId}/status`)
        .set('x-test-actor', JSON.stringify(adminActor))
        .send({ status: targetStatus });

      expect(httpRes.status).toBe(400);
      expect(httpRes.body.error.message).toBe(
        'Past-dated canteen requests cannot be accepted, rejected or delivered.'
      );
    }

    expect(canteenRepository.updateCanteenRequestStatus).not.toHaveBeenCalled();
  });

  it('allows today requests for Approved, Cancelled, and Delivered', async () => {
    for (const targetStatus of ['Approved', 'Cancelled', 'Delivered']) {
      canteenRepository.lockCanteenRequestForUpdate.mockResolvedValueOnce(makeRow(todayIst, 'Pending'));
      const res = await canteenService.updateCanteenRequestStatus(
        schoolId,
        reqId,
        { status: targetStatus },
        adminActor
      );
      expect(res.status).toBe(targetStatus);
    }
    expect(canteenRepository.updateCanteenRequestStatus).toHaveBeenCalledTimes(3);
  });

  it('allows tomorrow requests for accept/reject and preserves deliver transition rules', async () => {
    // Tomorrow: Approved & Cancelled allowed
    canteenRepository.lockCanteenRequestForUpdate.mockResolvedValueOnce(makeRow(tomorrowIst, 'Pending'));
    const approved = await canteenService.updateCanteenRequestStatus(
      schoolId,
      reqId,
      { status: 'Approved' },
      adminActor
    );
    expect(approved.status).toBe('Approved');

    canteenRepository.lockCanteenRequestForUpdate.mockResolvedValueOnce(makeRow(tomorrowIst, 'Pending'));
    const cancelled = await canteenService.updateCanteenRequestStatus(
      schoolId,
      reqId,
      { status: 'Cancelled' },
      adminActor
    );
    expect(cancelled.status).toBe('Cancelled');

    // Deliver rules unchanged: Pending -> Delivered and Approved -> Delivered allowed; Cancelled -> Delivered rejected (409)
    canteenRepository.lockCanteenRequestForUpdate.mockResolvedValueOnce(makeRow(tomorrowIst, 'Approved'));
    const delivered = await canteenService.updateCanteenRequestStatus(
      schoolId,
      reqId,
      { status: 'Delivered' },
      adminActor
    );
    expect(delivered.status).toBe('Delivered');

    canteenRepository.lockCanteenRequestForUpdate.mockResolvedValueOnce(makeRow(tomorrowIst, 'Cancelled'));
    await expect(
      canteenService.updateCanteenRequestStatus(schoolId, reqId, { status: 'Delivered' }, adminActor)
    ).rejects.toThrow(ConflictError);
  });
});
