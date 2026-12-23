import { z } from 'zod';

const UUID = z.string().uuid({ message: 'Must be a valid UUID' });

export const overviewQuerySchema = z.object({
  query: z.object({
    sourceYearId: UUID.optional()
  }).passthrough()
});

export const startSetupSchema = z.object({
  body: z.object({
    mode: z.enum(['COPY', 'SCRATCH']).default('COPY'),
    sourceYearId: UUID.nullable().optional()
  })
});

export const copyTemplateSchema = z.object({
  query: z.object({
    dryRun: z.enum(['true', 'false']).optional()
  }).passthrough(),
  body: z.object({
    sourceYearId: UUID
  })
});

export const carryForwardSchema = z.object({
  query: z.object({
    dryRun: z.enum(['true', 'false']).optional()
  }).passthrough(),
  body: z.object({
    sourceYearId: UUID,
    sectionMapping: z
      .record(z.string().uuid(), z.string().uuid().nullable())
      .optional()
      .default({}),
    classIds: z.array(UUID).optional()
  })
});

export const toggleNoTimetableClassSchema = z.object({
  params: z.object({
    classId: UUID
  }),
  body: z.object({
    noTimetable: z.boolean()
  })
});

export const publishSetupSchema = z.object({
  body: z.object({
    notes: z.string().max(500).trim().optional()
  }).optional().default({})
});

export const unpublishSetupSchema = z.object({
  body: z.object({
    reason: z.string().max(500).trim().optional()
  }).optional().default({})
});
