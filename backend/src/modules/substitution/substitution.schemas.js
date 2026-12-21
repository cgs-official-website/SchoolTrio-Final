import { z } from 'zod';
import { REGEX } from '../../config/constants.js';
import { isValidIsoDate } from '../../utils/date-range.js';

export const ABSENCE_SUBSTITUTION_STATUSES = [
  'NOT_GENERATED',
  'PENDING',
  'PARTIALLY_ASSIGNED',
  'ASSIGNED',
  'PUBLISHED'
];

const optionalCalendarDate = z
  .string()
  .trim()
  .regex(REGEX.DATE_ISO, 'Date must be formatted as YYYY-MM-DD')
  .refine(isValidIsoDate, 'Date must be a valid calendar date')
  .optional();

export const listAbsencesSchema = {
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      status: z.enum([...ABSENCE_SUBSTITUTION_STATUSES, 'all', 'ALL']).optional(),
      dateFrom: optionalCalendarDate,
      dateTo: optionalCalendarDate,
      search: z.string().trim().max(100).optional()
    })
    .refine(
      (data) => !(data.dateFrom && data.dateTo && data.dateTo < data.dateFrom),
      {
        message: 'dateTo cannot be earlier than dateFrom',
        path: ['dateTo']
      }
    )
};

export const leaveIdParamSchema = {
  params: z.object({
    leaveId: z
      .string({ required_error: 'Leave ID is required' })
      .regex(REGEX.UUID, 'Invalid leave ID format')
  })
};

export const generateSubstitutionsSchema = {
  params: leaveIdParamSchema.params,
  body: z
    .object({
      date: z
        .string()
        .refine((v) => isValidIsoDate(v), 'date must be a valid YYYY-MM-DD date')
        .optional()
    })
    .optional()
    .default({})
};

const TIME_24HR_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const availableTeachersSchema = {
  query: z
    .object({
      substitutionId: z.string().regex(REGEX.UUID, 'Invalid substitution ID format').optional(),
      leaveId: z.string().regex(REGEX.UUID, 'Invalid leave ID format').optional(),
      date: optionalCalendarDate,
      periodNumber: z.coerce.number().int('periodNumber must be an integer').min(1).max(20).optional(),
      classId: z.string().regex(REGEX.UUID, 'Invalid class ID format').optional(),
      sectionId: z.string().regex(REGEX.UUID, 'Invalid section ID format').optional(),
      subjectId: z.string().regex(REGEX.UUID, 'Invalid subject ID format').optional(),
      startTime: z.string().trim().regex(TIME_24HR_REGEX, 'startTime must be HH:mm').optional(),
      endTime: z.string().trim().regex(TIME_24HR_REGEX, 'endTime must be HH:mm').optional()
    })
    .refine(
      (q) =>
        Boolean(q.substitutionId) ||
        Boolean(q.date && q.periodNumber !== undefined && q.classId),
      {
        message: 'Provide substitutionId OR date, periodNumber, and classId',
        path: ['substitutionId']
      }
    )
};

export const suggestSubstitutionsSchema = {
  body: z.object({
    leaveId: z
      .string({ required_error: 'leaveId is required' })
      .regex(REGEX.UUID, 'Invalid leave ID format'),
    dates: z
      .array(
        z
          .string()
          .trim()
          .regex(REGEX.DATE_ISO, 'Date must be formatted as YYYY-MM-DD')
          .refine(isValidIsoDate, 'Date must be a valid calendar date')
      )
      .max(90, 'dates cannot exceed 90 entries')
      .optional(),
    substitutionIds: z
      .array(z.string().regex(REGEX.UUID, 'Invalid substitution ID format'))
      .max(100, 'substitutionIds cannot exceed 100 entries')
      .optional()
  })
};

export const assignSubstitutionsSchema = {
  body: z.object({
    assignments: z
      .array(
        z.object({
          substitutionId: z
            .string({ required_error: 'substitutionId is required' })
            .regex(REGEX.UUID, 'Invalid substitution ID format'),
          substituteTeacherId: z
            .string({ required_error: 'substituteTeacherId is required' })
            .regex(REGEX.UUID, 'Invalid substituteTeacherId format'),
          useSuggestion: z.boolean().optional().default(false)
        })
      )
      .min(1, 'At least one assignment is required')
      .max(100, 'Cannot assign more than 100 substitutions in a single batch')
      .refine(
        (items) => new Set(items.map((i) => i.substitutionId)).size === items.length,
        { message: 'Duplicate substitutionId entries are not allowed in a single batch' }
      )
  })
};

export const updateSubstitutionSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Substitution ID is required' })
      .regex(REGEX.UUID, 'Invalid substitution ID format')
  }),
  body: z.object({
    substituteTeacherId: z
      .string()
      .regex(REGEX.UUID, 'Invalid substituteTeacherId format')
      .nullable()
  })
};

export const publishSubstitutionsSchema = {
  body: z.object({
    leaveId: z
      .string({ required_error: 'leaveId is required' })
      .regex(REGEX.UUID, 'Invalid leave ID format'),
    substitutionIds: z
      .array(z.string().regex(REGEX.UUID, 'Invalid substitution ID format'))
      .max(200, 'substitutionIds cannot exceed 200 entries')
      .optional()
  })
};

export const cancelSubstitutionSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Substitution ID is required' })
      .regex(REGEX.UUID, 'Invalid substitution ID format')
  }),
  body: z
    .object({
      reason: z.string().trim().max(1000, 'Cancel reason cannot exceed 1000 characters').optional().nullable()
    })
    .optional()
    .default({})
};

export const myClassesSchema = {
  query: z
    .object({
      scope: z.enum(['upcoming', 'history', 'all']).optional(),
      dateFrom: optionalCalendarDate,
      dateTo: optionalCalendarDate,
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20)
    })
    .refine(
      (data) => !(data.dateFrom && data.dateTo && data.dateTo < data.dateFrom),
      {
        message: 'dateTo cannot be earlier than dateFrom',
        path: ['dateTo']
      }
    )
};

export const markSubstitutionsSeenSchema = {
  body: z
    .object({
      ids: z.array(z.string().regex(REGEX.UUID, 'Invalid substitution ID format')).max(200).optional(),
      date: optionalCalendarDate
    })
    .optional()
    .default({})
};

export const dailySubstitutionsSchema = {
  query: z.object({
    date: z
      .string({ required_error: 'date query parameter is required' })
      .trim()
      .regex(REGEX.DATE_ISO, 'Date must be formatted as YYYY-MM-DD')
      .refine(isValidIsoDate, 'Date must be a valid calendar date'),
    status: z.enum(['PENDING', 'ASSIGNED', 'PUBLISHED', 'all', 'ALL']).optional()
  })
};

export const historySubstitutionsSchema = {
  query: z
    .object({
      dateFrom: optionalCalendarDate,
      dateTo: optionalCalendarDate,
      status: z.enum(['PENDING', 'ASSIGNED', 'PUBLISHED', 'CANCELLED', 'all', 'ALL']).optional(),
      absentTeacherId: z.string().regex(REGEX.UUID, 'Invalid absentTeacherId format').optional(),
      substituteTeacherId: z.string().regex(REGEX.UUID, 'Invalid substituteTeacherId format').optional(),
      leaveId: z.string().regex(REGEX.UUID, 'Invalid leaveId format').optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20)
    })
    .refine(
      (data) => !(data.dateFrom && data.dateTo && data.dateTo < data.dateFrom),
      {
        message: 'dateTo cannot be earlier than dateFrom',
        path: ['dateTo']
      }
    )
};

export const summarySubstitutionsSchema = {
  query: z
    .object({
      dateFrom: optionalCalendarDate,
      dateTo: optionalCalendarDate
    })
    .refine(
      (data) => !(data.dateFrom && data.dateTo && data.dateTo < data.dateFrom),
      {
        message: 'dateTo cannot be earlier than dateFrom',
        path: ['dateTo']
      }
    )
};
