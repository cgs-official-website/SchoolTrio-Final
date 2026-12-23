import { z } from 'zod';

/**
 * Zod Schemas for School Settings and Environment Configuration Module
 */

export const updateSchoolSettingsSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'School name cannot be empty').max(255).optional(),
    contactPhone: z.string().trim().regex(/^[0-9]{10}$/, 'Contact phone must be exactly 10 digits').optional().nullable(),
    phone: z.string().trim().regex(/^[0-9]{10}$/, 'Contact phone must be exactly 10 digits').optional().nullable(),
    email: z.string().trim().email('Invalid email address').max(255).optional().nullable(),
    location: z.string().trim().max(1000).optional().nullable(),
    address: z.string().trim().max(1000).optional().nullable(),
    website: z.string().trim().url('Invalid website URL').max(255).or(z.literal('')).optional().nullable(),
    timezone: z.string().trim().max(50).optional(),
    branding: z.object({
      logoUrl: z.string().trim().max(5000000).or(z.literal('')).optional().nullable(),
      faviconUrl: z.string().trim().max(5000000).or(z.literal('')).optional().nullable(),
      primaryColor: z.string().trim().max(50).optional().nullable(),
      secondaryColor: z.string().trim().max(50).optional().nullable()
    }).passthrough().optional().nullable(),
    academicConfig: z.object({
      currentYear: z.string().trim().max(50).optional(),
      termType: z.string().trim().max(100).optional()
    }).passthrough().optional().nullable(),
    substitution: z.object({
      maxPeriodsPerDay: z.coerce
        .number()
        .int('Max periods per day must be an integer')
        .min(1, 'Max periods per day must be at least 1')
        .max(20, 'Max periods per day cannot exceed 20')
        .optional()
    }).passthrough().optional().nullable(),
    customData: z.record(z.any()).optional().nullable()
  }).strict()
};

export const updateIntegrationsSchema = {
  body: z.object({
    apiKeys: z.object({
      googleMaps: z.string().trim().max(255).or(z.literal('')).optional().nullable(),
      cloudinary: z.object({
        cloudName: z.string().trim().max(100).or(z.literal('')).optional().nullable(),
        apiKey: z.string().trim().max(100).or(z.literal('')).optional().nullable(),
        uploadPreset: z.string().trim().max(100).or(z.literal('')).optional().nullable(),
        apiSecret: z.string().trim().max(200).or(z.literal('')).optional().nullable()
      }).optional().nullable()
    }).optional(),
    whatsapp: z.object({
      provider: z.string().trim().max(100).default('meta_whatsapp_cloud_api').optional(),
      accessToken: z.string().trim().max(2000).or(z.literal('')).optional().nullable(),
      phoneNumberId: z.string().trim().max(100).or(z.literal('')).optional().nullable(),
      businessAccountId: z.string().trim().max(100).or(z.literal('')).optional().nullable(),
      senderNumber: z.string().trim().max(50).or(z.literal('')).optional().nullable(),
      ptmTemplateName: z.string().trim().max(100).or(z.literal('')).optional().nullable(),
      noticeTemplateName: z.string().trim().max(100).or(z.literal('')).optional().nullable(),
      enabled: z.boolean().optional(),
      isConnected: z.boolean().optional()
    }).optional()
  }).strict()
};

export const updateSidebarSchema = {
  body: z.object({
    order: z.array(z.string().trim().min(1).max(100)).max(100, 'Sidebar ordering cannot exceed 100 items')
  }).strict()
};

export const publicSchoolMetaParamsSchema = {
  params: z.object({
    schoolId: z.string().trim().uuid('Invalid school ID format')
  })
};
