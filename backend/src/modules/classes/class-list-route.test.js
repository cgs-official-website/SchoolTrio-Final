import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import classRoutes from './class.routes.js';
import { errorMiddleware } from '../../middleware/error.middleware.js';
import { prisma } from '../../database/prisma.client.js';

vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticate: (req, _res, next) => {
    const roleHeader = req.headers['x-test-role'] || 'SCHOOL_ADMIN';
    req.user = {
      id: 'user-1',
      userId: 'user-1',
      schoolId: '11111111-1111-4111-8111-111111111111',
      systemRole: roleHeader,
      roles: [roleHeader]
    };
    req.auth = req.user;
    next();
  }
}));

vi.mock('../../middleware/tenant.middleware.js', () => ({
  tenantContext: () => (req, _res, next) => {
    req.tenant = { schoolId: '11111111-1111-4111-8111-111111111111' };
    next();
  }
}));

vi.mock('../../modules/rbac/rbac.service.js', () => ({
  isModuleApprovedForSchool: vi.fn(async () => true),
  getUserEffectivePermissions: vi.fn(async () => ({
    exams: { canRead: true, canCreate: false, canEdit: false, canDelete: false }
  }))
}));

vi.mock('../../utils/access-scope.js', () => ({
  hasAdminPanelScope: vi.fn(() => false),
  getAccessContext: vi.fn(async () => ({ hasAdminPanelRole: false, hasAnyRole: true })),
  applyAccessContext: vi.fn()
}));

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    academicYear: { findFirst: vi.fn() },
    academicYearModuleSetup: { findFirst: vi.fn(), upsert: vi.fn() },
    academicYearClass: { findMany: vi.fn(), count: vi.fn() },
    staffProfile: { findMany: vi.fn() },
    schoolSetting: { findUnique: vi.fn() }
  }
}));

vi.mock('../settings/settings.repository.js', () => ({
  findSetting: vi.fn(async () => ({ data: {} })),
  upsertSetting: vi.fn(async () => ({}))
}));

describe('GET /api/v1/classes route with X-Academic-Year', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const currentYear = {
    id: '22222222-2222-4222-8222-222222222026',
    schoolId,
    label: '2026-2027',
    startDate: '2026-04-01',
    endDate: '2027-03-31',
    status: 'ACTIVE',
    isCurrent: true
  };
  const upcomingYear = {
    id: '22222222-2222-4222-8222-222222222027',
    schoolId,
    label: '2027-2028',
    startDate: '2027-04-01',
    endDate: '2028-03-31',
    status: 'UPCOMING',
    isCurrent: false
  };

  let app;

  beforeEach(() => {
    vi.clearAllMocks();
    app = express();
    app.use(express.json());
    app.use('/api/v1/classes', classRoutes);
    app.use(errorMiddleware);

    prisma.academicYear.findFirst.mockImplementation(async ({ where } = {}) => {
      if (where?.isCurrent) return currentYear;
      if (where?.id === upcomingYear.id || where?.label === upcomingYear.label) return upcomingYear;
      if (where?.id === currentYear.id || where?.label === currentYear.label) return currentYear;
      return null;
    });
    prisma.academicYearModuleSetup.findFirst.mockResolvedValue({ id: 'setup-1', status: 'COMPLETED' });
    prisma.staffProfile.findMany.mockResolvedValue([]);
    prisma.academicYearClass.findMany.mockImplementation(async ({ where } = {}) => {
      if (where?.academicYearId === currentYear.id) {
        return [
          {
            id: 'yc-4',
            schoolId,
            academicYearId: currentYear.id,
            classId: 'cls-4',
            name: 'IV',
            gradeLevel: 4,
            categoryId: null,
            category: null,
            class: { id: 'cls-4', name: 'IV', gradeLevel: 4, _count: { students: 20 } },
            classTeacher: null,
            classTeachers: [],
            suggestedTeacherIds: [],
            sections: [
              {
                id: 'ys-4a',
                academicYearId: currentYear.id,
                yearClassId: 'yc-4',
                classId: 'cls-4',
                sectionId: 'sec-4a',
                name: 'A',
                classTeacherId: null,
                suggestedTeacherIds: [],
                classTeacher: null,
                classTeachers: [],
                section: { id: 'sec-4a', name: 'A', _count: { students: 20 } }
              }
            ]
          }
        ];
      }
      return [];
    });
    prisma.academicYearClass.count.mockImplementation(async ({ where } = {}) =>
      where?.academicYearId === currentYear.id ? 1 : 0
    );
  });

  it('returns 200 and current year classes when X-Academic-Year is omitted', async () => {
    const res = await request(app).get('/api/v1/classes?limit=100');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].name).toBe('IV');
    expect(res.body.data[0].sections[0].name).toBe('A');
  });

  it('returns 200 and empty array when X-Academic-Year targets an unconfigured upcoming year', async () => {
    const res = await request(app)
      .get('/api/v1/classes?limit=100')
      .set('X-Academic-Year', upcomingYear.id);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual([]);
    expect(res.body.pagination.total).toBe(0);
  });

  it('allows exams:read users to read classes via READ_LOOKUP_DEPENDENCIES', async () => {
    const res = await request(app)
      .get('/api/v1/classes?limit=100')
      .set('x-test-role', 'TEACHER');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });
});
