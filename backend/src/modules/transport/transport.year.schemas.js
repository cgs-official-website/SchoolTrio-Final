import { z } from 'zod';
import { TRAVEL_MODES } from './transport.v2.schemas.js';

const UUID = z.string().uuid('Must be a valid UUID');
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const PHONE_REGEX = /^[+\d][\d\s\-()]{6,19}$/;

export const YEAR_SETUP_STATUSES = ['DRAFT', 'APPROVED', 'ACTIVATED', 'CANCELLED'];
export const YEAR_ASSIGNMENT_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'ENDED'];

export const yearIdParamSchema = z.object({
  params: z.object({ yearId: UUID })
});

export const yearOverviewQuerySchema = z.object({
  params: z.object({ yearId: UUID }),
  query: z.object({ sourceYearId: UUID.optional() }).default({})
});

export const startYearSetupSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: z.object({
    sourceYearId: UUID.optional().nullable(),
    notes: z.string().trim().max(1000).optional().nullable()
  }).default({})
});

export const reopenYearSetupSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: z.object({
    reason: z.string().trim().min(3, 'Reopen reason must be at least 3 characters').max(500)
  })
});

export const cancelYearSetupSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: z.object({
    reason: z.string().trim().max(500).optional().nullable()
  }).default({})
});

const yearRouteBody = z.object({
  routeId: UUID.optional(),
  vehicleId: UUID.optional().nullable(),
  driverName: z.string().trim().max(100).optional().nullable(),
  driverPhone: z.string().trim().regex(PHONE_REGEX, 'Invalid driver phone number').optional().nullable().or(z.literal('')),
  capacity: z.coerce.number().int().min(1).max(200).optional(),
  name: z.string().trim().min(2).max(150).optional(),
  routeNumber: z.string().trim().max(50).optional().nullable(),
  isActive: z.boolean().optional()
});

export const createYearRouteSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: yearRouteBody.refine(
    (b) => Boolean(b.routeId || (b.name && b.name.length >= 2)),
    { message: 'Either routeId or route name (min 2 chars) is required' }
  )
});

export const updateYearRouteSchema = z.object({
  params: z.object({ yearId: UUID, id: UUID }),
  body: yearRouteBody
});

export const yearChildParamSchema = z.object({
  params: z.object({ yearId: UUID, id: UUID })
});

export const createYearStopSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: z.object({
    stopName: z.string().trim().min(1, 'Bus stop name is required').max(150),
    routeIds: z.array(UUID).min(1, 'Select at least one bus that stops here').max(200),
    distanceKm: z.coerce.number().min(0, 'Distance (KM) must be 0 or greater').max(9999),
    geocode: z.string().trim().max(100).optional().nullable().or(z.literal(''))
  })
});

export const updateYearStopSchema = z.object({
  params: z.object({ yearId: UUID, id: UUID }),
  body: z.object({
    stopName: z.string().trim().min(1, 'Bus stop name is required').max(150).optional(),
    routeIds: z.array(UUID).min(1, 'Select at least one bus that stops here').max(200).optional(),
    distanceKm: z.coerce.number().min(0).max(9999).optional(),
    geocode: z.string().trim().max(100).optional().nullable().or(z.literal(''))
  })
});

export const createYearStopLinkSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: z.object({
    busStopId: UUID.optional().nullable(),
    yearStopId: UUID.optional().nullable(),
    routeId: UUID.optional().nullable(),
    yearRouteId: UUID.optional().nullable()
  }).refine(
    (b) => Boolean(b.busStopId || b.yearStopId) && Boolean(b.routeId || b.yearRouteId),
    { message: 'Stop ID and route ID are required' }
  )
});

export const listYearFeeDraftsSchema = z.object({
  params: z.object({ yearId: UUID }),
  query: z.object({
    kind: z.enum(['STOP', 'SLAB']).optional(),
    status: z.enum(['DRAFT', 'READY', 'PUBLISHED']).optional()
  }).default({})
});

const feeDraftBody = z.object({
  kind: z.enum(['STOP', 'SLAB']),
  busStopId: UUID.optional().nullable(),
  yearStopId: UUID.optional().nullable(),
  distanceKm: z.coerce.number().min(0).max(9999).optional().nullable(),
  distanceFromKm: z.coerce.number().min(0).max(9999).optional().nullable(),
  distanceToKm: z.coerce.number().min(0).max(9999).optional().nullable(),
  slabName: z.string().trim().max(100).optional().nullable(),
  dueDate: z.string().trim().regex(DATE_REGEX, 'Due date must be YYYY-MM-DD').optional().nullable().or(z.literal('')),
  amount: z.coerce.number().min(0).max(10000000).optional().nullable()
});

export const createYearFeeDraftSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: feeDraftBody.superRefine((b, ctx) => {
    if (b.kind === 'STOP' && !b.busStopId && !b.yearStopId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Select a bus stop', path: ['busStopId'] });
    }
    if (b.kind === 'SLAB') {
      const hasRange = b.distanceFromKm != null && b.distanceToKm != null;
      if (hasRange && Number(b.distanceFromKm) > Number(b.distanceToKm)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'From km must be less than or equal to To km', path: ['distanceToKm'] });
      }
      if (!hasRange && b.distanceKm == null && !b.slabName) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a From-To km distance range', path: ['distanceFromKm'] });
      }
    }
  })
});

export const updateYearFeeDraftSchema = z.object({
  params: z.object({ yearId: UUID, id: UUID }),
  body: feeDraftBody.superRefine((b, ctx) => {
    if (b.kind === 'STOP' && !b.busStopId && !b.yearStopId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Select a bus stop', path: ['busStopId'] });
    }
    if (b.kind === 'SLAB') {
      const hasRange = b.distanceFromKm != null && b.distanceToKm != null;
      if (hasRange && Number(b.distanceFromKm) > Number(b.distanceToKm)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'From km must be less than or equal to To km', path: ['distanceToKm'] });
      }
      if (!hasRange && b.distanceKm == null && !b.slabName) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a From-To km distance range', path: ['distanceFromKm'] });
      }
    }
  })
});

export const listYearStudentsSchema = z.object({
  params: z.object({ yearId: UUID }),
  query: z.object({
    classId: UUID.optional(),
    sectionId: UUID.optional(),
    assignmentStatus: z.enum(['PROPOSED', 'APPROVED', 'REJECTED', 'ENDED', 'UNASSIGNED']).optional(),
    search: z.string().trim().max(100).optional()
  }).default({})
});

export const createYearAssignmentSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: z.object({
    routeId: UUID.optional().nullable(),
    yearRouteId: UUID.optional().nullable(),
    busStopId: UUID.optional().nullable(),
    yearStopId: UUID.optional().nullable(),
    travelMode: z.enum(TRAVEL_MODES).default('Pickup & Drop'),
    effectFrom: z.string().trim().regex(DATE_REGEX, 'effectFrom must be YYYY-MM-DD').optional().nullable().or(z.literal('')),
    studentIds: z.array(UUID).min(1).max(300),
    notes: z.string().trim().max(500).optional().nullable()
  }).refine(
    (b) => Boolean(b.routeId || b.yearRouteId) && Boolean(b.busStopId || b.yearStopId),
    { message: 'Route and bus stop are required' }
  )
});

export const updateYearAssignmentSchema = z.object({
  params: z.object({ yearId: UUID, id: UUID }),
  body: z.object({
    routeId: UUID.optional().nullable(),
    yearRouteId: UUID.optional().nullable(),
    busStopId: UUID.optional().nullable(),
    yearStopId: UUID.optional().nullable(),
    travelMode: z.enum(TRAVEL_MODES).default('Pickup & Drop'),
    effectFrom: z.string().trim().regex(DATE_REGEX, 'effectFrom must be YYYY-MM-DD').optional().nullable().or(z.literal('')),
    notes: z.string().trim().max(500).optional().nullable()
  }).refine(
    (b) => Boolean(b.routeId || b.yearRouteId) && Boolean(b.busStopId || b.yearStopId),
    { message: 'Route and bus stop are required' }
  )
});

export const bulkAssignmentDecisionSchema = z.object({
  params: z.object({ yearId: UUID }),
  body: z.object({
    assignmentIds: z.array(UUID).min(1).max(500),
    notes: z.string().trim().max(500).optional().nullable()
  })
});
