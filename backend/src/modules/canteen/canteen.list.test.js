import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validate } from '../../middleware/validate.middleware.js';
import { listCanteenRequestsSchema } from './canteen.schemas.js';
import * as canteenRepository from './canteen.repository.js';
import { prisma } from '../../database/prisma.client.js';

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    canteenRequest: {
      findMany: vi.fn(),
      count: vi.fn()
    },
    parentProfile: {
      findFirst: vi.fn()
    },
    parentStudentLink: {
      findMany: vi.fn()
    }
  }
}));

describe('Canteen Request Query Validation & Repository Pagination', () => {
  const schoolId = '11111111-1111-1111-1111-111111111111';
  const studentId = '22222222-2222-2222-2222-222222222222';

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.canteenRequest.findMany.mockResolvedValue([]);
  });

  it('validate(listCanteenRequestsSchema) coerces string limit to integer and preserves studentId', async () => {
    const req = {
      query: {
        limit: '100',
        studentId,
        _t: '1700000000000'
      },
      params: {},
      body: {}
    };
    const next = vi.fn();

    await validate(listCanteenRequestsSchema)(req, {}, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.query.limit).toBe(100);
    expect(typeof req.query.limit).toBe('number');
    expect(req.query.studentId).toBe(studentId);
  });

  it('findCanteenRequests passes integer take to Prisma even when filters.limit is a string', async () => {
    await canteenRepository.findCanteenRequests(schoolId, {
      studentId,
      limit: '100'
    });

    expect(prisma.canteenRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 100,
        orderBy: { createdAt: 'desc' }
      })
    );
  });
});
