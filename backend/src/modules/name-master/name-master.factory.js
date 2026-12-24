import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../database/prisma.client.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { ApiResponse } from '../../utils/api-response.js';
import { NotFoundError, ConflictError } from '../../utils/app-error.js';
import { HTTP_STATUS, REGEX } from '../../config/constants.js';

export function createNameMasterRouter({ model, entityType, label }) {
  const params = z.object({ id: z.string().regex(REGEX.UUID, 'Invalid ID format') });
  const body = z.object({
    name: z.string().trim().min(1, `${label} name is required`).max(150)
  });
  const query = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
    search: z.string().trim().optional(),
    sortBy: z.enum(['name', 'createdAt']).default('createdAt'),
    order: z.enum(['asc', 'desc']).default('asc')
  });

  const guard = (action) => [
    authenticate,
    tenantContext({ requireTenant: true }),
    requirePermission('fees', action)
  ];

  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (error) {
      next(error?.code === 'P2002' ? new ConflictError(`${label} already exists`) : error);
    }
  };

  const findOrFail = async (schoolId, id) => {
    const record = await prisma[model].findFirst({ where: { schoolId, id } });
    if (!record) throw new NotFoundError(label);
    return record;
  };

  const assertUnique = async (schoolId, name, excludeId) => {
    const duplicate = await prisma[model].findFirst({
      where: {
        schoolId,
        name: { equals: name, mode: 'insensitive' },
        ...(excludeId && { id: { not: excludeId } })
      }
    });
    if (duplicate) throw new ConflictError(`${label} already exists`);
  };

  const audit = (req, action, entityId, modifiedFields) => {
    const actor = req.user || req.auth;
    return createAuditLog({
      schoolId: req.tenant.schoolId,
      entityType,
      entityId,
      actionPerformed: `${action}_${label.toUpperCase().replace(/ /g, '_')}`,
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields
    });
  };

  const router = Router();

  router.get('/', ...guard('read'), validate({ query }), handle(async (req, res) => {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const { search, sortBy = 'createdAt', order = 'asc' } = req.query;
    const where = {
      schoolId: req.tenant.schoolId,
      ...(search && { name: { contains: search, mode: 'insensitive' } })
    };
    const [total, rows] = await Promise.all([
      prisma[model].count({ where }),
      prisma[model].findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ [sortBy]: order }, { id: 'asc' }]
      })
    ]);
    const totalPages = Math.ceil(total / limit) || 1;
    const pagination = {
      page, limit, total, totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1
    };
    return ApiResponse.paginated(res, rows, pagination, `${label} list retrieved`);
  }));

  router.post('/', ...guard('create'), validate({ body }), handle(async (req, res) => {
    const { schoolId } = req.tenant;
    const name = req.body.name.trim();
    await assertUnique(schoolId, name);
    const created = await prisma[model].create({ data: { schoolId, name } });
    await audit(req, 'CREATE', created.id, { name });
    return ApiResponse.success(res, created, `${label} created`, HTTP_STATUS.CREATED);
  }));

  router.patch('/:id', ...guard('edit'), validate({ params, body }), handle(async (req, res) => {
    const { schoolId } = req.tenant;
    const { id } = req.params;
    const name = req.body.name.trim();
    const existing = await findOrFail(schoolId, id);
    await assertUnique(schoolId, name, id);
    const updated = await prisma[model].update({
      where: { schoolId_id: { schoolId, id } },
      data: { name }
    });
    await audit(req, 'UPDATE', id, { name: { old: existing.name, new: name } });
    return ApiResponse.success(res, updated, `${label} updated`);
  }));

  router.delete('/:id', ...guard('delete'), validate({ params }), handle(async (req, res) => {
    const { schoolId } = req.tenant;
    const { id } = req.params;
    const existing = await findOrFail(schoolId, id);
    await prisma[model].delete({ where: { schoolId_id: { schoolId, id } } });
    await audit(req, 'DELETE', id, { deletedRecord: { name: existing.name } });
    return ApiResponse.success(res, { id, deleted: true }, `${label} deleted`);
  }));

  return router;
}