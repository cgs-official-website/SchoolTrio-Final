import { z } from 'zod';
import { REGEX } from '../../config/constants.js';
import { calendarDateSchema, decimalAmountSchema } from '../fees/fee.schemas.js';

const uuidSchema = z.string().regex(REGEX.UUID, 'Invalid UUID format');

export const idParamSchema = {
  params: z.object({
    id: uuidSchema
  })
};

export const startSetupSchema = {
  body: z.object({
    sourceYearId: uuidSchema.nullable().optional(),
    mode: z.enum(['CARRY_FORWARD', 'SCRATCH']).optional().default('CARRY_FORWARD')
  })
};

export const carryForwardCategoriesQuerySchema = {
  query: z.object({
    dryRun: z.enum(['true', 'false']).optional()
  }),
  body: z.object({
    sourceYearId: uuidSchema.optional(),
    includeInactive: z.boolean().optional().default(true),
    categoryIds: z.array(uuidSchema).max(200).optional(),
    periods: z.array(
      z.object({
        sourcePeriodId: uuidSchema,
        name: z.string().trim().min(1).max(100),
        dueDate: calendarDateSchema,
        displayOrder: z.coerce.number().int().min(0).max(9999).optional().default(0),
        include: z.boolean().optional().default(true)
      })
    ).max(100).optional()
  })
};

export const carryForwardStructuresSchema = {
  query: z.object({
    dryRun: z.enum(['true', 'false']).optional()
  }),
  body: z.object({
    sourceYearId: uuidSchema.optional(),
    classMappings: z.record(uuidSchema, uuidSchema.nullable()).optional(),
    selectedSourceStructureIds: z.array(uuidSchema).max(500).optional(),
    overrides: z.array(
      z.object({
        sourceStructureId: uuidSchema,
        feeCategoryId: uuidSchema.optional(),
        amount: decimalAmountSchema.optional(),
        dueDate: calendarDateSchema.optional(),
        collectionPeriodDraftId: uuidSchema.nullable().optional(),
        targetIds: z.array(uuidSchema).max(1000).optional(),
        include: z.boolean().optional()
      })
    ).max(500).optional()
  })
};

export const upsertCategoryConfigSchema = {
  body: z.object({
    feeCategoryId: uuidSchema,
    isActive: z.boolean().optional().default(true),
    displayOrder: z.coerce.number().int().min(0).max(9999).optional().default(0)
  })
};

export const updateCategoryConfigSchema = {
  params: z.object({ id: uuidSchema }),
  body: z.object({
    isActive: z.boolean().optional(),
    displayOrder: z.coerce.number().int().min(0).max(9999).optional()
  }).refine((d) => Object.keys(d).length > 0, {
    message: 'At least one field must be provided'
  })
};

export const createPeriodDraftSchema = {
  body: z.object({
    name: z.string({ required_error: 'Period name is required' }).trim().min(1).max(100),
    dueDate: calendarDateSchema,
    displayOrder: z.coerce.number().int().min(0).max(9999).optional().default(0)
  })
};

export const updatePeriodDraftSchema = {
  params: z.object({ id: uuidSchema }),
  body: z.object({
    name: z.string().trim().min(1).max(100).optional(),
    dueDate: calendarDateSchema.optional(),
    displayOrder: z.coerce.number().int().min(0).max(9999).optional()
  }).refine((d) => Object.keys(d).length > 0, {
    message: 'At least one field must be provided'
  })
};

const FEE_TYPES = ['ALL_STUDENT', 'CLASS', 'SECTION', 'STUDENT'];

export const createStructureDraftSchema = {
  body: z.object({
    feeCategoryId: uuidSchema,
    name: z.string().trim().min(1).max(150).optional(),
    targetType: z.enum(FEE_TYPES),
    targetIds: z.array(uuidSchema).max(1000).optional().default([]),
    gender: z.enum(['Male', 'Female']).nullable().optional(),
    amount: decimalAmountSchema,
    dueDate: calendarDateSchema,
    collectionPeriodDraftId: uuidSchema.nullable().optional(),
    sourceTargetClassId: uuidSchema.nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional()
  }).superRefine((val, ctx) => {
    if (val.targetType !== 'ALL_STUDENT' && (!val.targetIds || val.targetIds.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetIds'],
        message: 'At least one target must be selected'
      });
    }
  })
};

export const updateStructureDraftSchema = {
  params: z.object({ id: uuidSchema }),
  body: z.object({
    feeCategoryId: uuidSchema.optional(),
    name: z.string().trim().min(1).max(150).optional(),
    targetType: z.enum(FEE_TYPES).optional(),
    targetIds: z.array(uuidSchema).max(1000).optional(),
    gender: z.enum(['Male', 'Female']).nullable().optional(),
    amount: decimalAmountSchema.optional(),
    dueDate: calendarDateSchema.optional(),
    collectionPeriodDraftId: uuidSchema.nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional()
  }).refine((d) => Object.keys(d).length > 0, {
    message: 'At least one field must be provided'
  })
};

export const setNoFeeClassesSchema = {
  body: z.object({
    noFeeClassIds: z.array(uuidSchema).max(200)
  })
};

export const listStudentsReviewSchema = {
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    classId: uuidSchema.optional(),
    sectionId: uuidSchema.optional(),
    unassignedOnly: z.enum(['true', 'false']).optional(),
    search: z.string().trim().max(100).optional()
  })
};

export const createConcessionPlanSchema = {
  body: z.object({
    studentId: uuidSchema,
    concessionCategoryId: uuidSchema,
    concessionType: z.string().trim().min(1).max(50).optional().default('Normal'),
    valueType: z.enum(['PERCENTAGE', 'RUPEES']),
    value: decimalAmountSchema,
    reason: z.string().trim().max(500).nullable().optional(),
    sourceConcessionId: uuidSchema.nullable().optional(),
    status: z.enum(['DRAFT', 'DISCONTINUED']).optional().default('DRAFT')
  }).superRefine((val, ctx) => {
    if (val.valueType === 'PERCENTAGE' && val.value > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'Percentage value cannot exceed 100'
      });
    }
  })
};

export const updateConcessionPlanSchema = {
  params: z.object({ id: uuidSchema }),
  body: z.object({
    concessionCategoryId: uuidSchema.optional(),
    concessionType: z.string().trim().min(1).max(50).optional(),
    valueType: z.enum(['PERCENTAGE', 'RUPEES']).optional(),
    value: decimalAmountSchema.optional(),
    reason: z.string().trim().max(500).nullable().optional(),
    status: z.enum(['DRAFT', 'DISCONTINUED']).optional()
  }).refine((d) => Object.keys(d).length > 0, {
    message: 'At least one field must be provided'
  })
};

export const unpublishSetupSchema = {
  body: z.object({
    reason: z.string({ required_error: 'Reason for unpublishing is required' }).trim().min(3).max(500)
  })
};
