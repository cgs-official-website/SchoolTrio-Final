import { z } from 'zod';
import { REGEX } from '../../config/constants.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const id = z.string().regex(REGEX.UUID, 'Invalid academic year ID');

export const createYearSchema = {
  body: z.object({ startDate: date, endDate: date }).strict()
};

export const updateYearSchema = {
  params: z.object({ id }),
  body: z.object({ startDate: date.optional(), endDate: date.optional() }).strict()
};

export const yearIdSchema = {
  params: z.object({ id })
};