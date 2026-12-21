import { z } from 'zod';
import { REGEX } from '../../config/constants.js';

const uuid = (label) =>
  z.string({ required_error: `${label} is required` }).regex(REGEX.UUID, `Invalid ${label} format`);

const isRealDate = (value) => {
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

const dateField = z
  .string({ required_error: 'Due date is required' })
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Due date must be in YYYY-MM-DD format')
  .refine(isRealDate, 'Enter a valid due date');

export const previewSchema = {
  query: z.object({
    fromYearId: uuid('Source academic year ID'),
    toYearId: uuid('Target academic year ID'),
    search: z.string().trim().max(100).optional(),
    classId: z.string().regex(REGEX.UUID, 'Invalid class ID format').optional()
  })
};

export const reconciliationSchema = {
  query: z.object({
    academicYearId: uuid('Academic year ID')
  })
};

export const listBatchesSchema = {
  query: z.object({
    fromYearId: z.string().regex(REGEX.UUID, 'Invalid source academic year ID format').optional(),
    toYearId: z.string().regex(REGEX.UUID, 'Invalid target academic year ID format').optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25)
  })
};

export const batchDetailSchema = {
  params: z.object({
    batchId: uuid('Batch ID')
  }),
  query: z.object({
    filter: z.enum(['ALL', 'CARRIED', 'WRITTEN_OFF', 'PENDING', 'PAID']).optional().default('ALL'),
    search: z.string().trim().max(100).optional()
  })
};

export const applyCarryForwardSchema = {
  body: z.object({
    fromYearId: uuid('Source academic year ID'),
    toYearId: uuid('Target academic year ID'),
    targetDueDate: dateField,
    includeLateFee: z.boolean().optional().default(false),
    notes: z.string().trim().max(500).optional(),
    items: z
      .array(
        z.object({
          studentId: uuid('Student ID'),
          action: z.enum(['CARRY_FORWARD', 'WRITE_OFF']).default('CARRY_FORWARD'),
          reason: z.string().trim().max(500).optional(),
          invoiceIds: z.array(uuid('Invoice ID')).optional()
        })
      )
      .min(1, 'Select at least one student to carry forward or write off')
  })
};

export const reverseBatchSchema = {
  params: z.object({
    batchId: uuid('Batch ID')
  }),
  body: z
    .object({
      reason: z.string().trim().min(3, 'Reversal reason must be at least 3 characters').max(500)
    })
    .optional()
    .default({ reason: 'Reversed by administrator' })
};

export const reverseWriteOffSchema = {
  params: z.object({
    id: uuid('Write-off ID')
  }),
  body: z.object({
    reason: z.string({ required_error: 'Reason is required to reverse a write-off' }).trim().min(3, 'Reason must be at least 3 characters').max(500)
  })
};
