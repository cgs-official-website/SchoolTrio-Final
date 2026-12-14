/* global fetch */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.middleware.js';
import { tenantContext } from '../../middleware/tenant.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { prisma } from '../../database/prisma.client.js';
import { logger } from '../../utils/logger.js';
import { HTTP_STATUS, SYSTEM_ROLES } from '../../config/constants.js';
import { ForbiddenError, ValidationError } from '../../utils/app-error.js';

const META_GRAPH_VERSION = 'v19.0';

const whatsappActionSchema = {
  body: z.object({
    action: z.enum(['test', 'sendPTM', 'sendNotice']),
    schoolId: z.string().optional(),
    ptmId: z.string().optional(),
    studentId: z.string().optional(),
    ptmData: z.record(z.any()).optional(),
    noticeId: z.string().optional(),
    noticeData: z.record(z.any()).optional(),
    credentials: z
      .object({
        accessToken: z.string().nullable().optional(),
        phoneNumberId: z.string().optional()
      })
      .optional()
  })
};

export function normalizePhone(phone) {
  if (!phone || typeof phone !== 'string') return null;
  let normalized = phone.replace(/[\s()-]/g, '');
  if (!normalized) return null;
  if (!normalized.startsWith('+')) {
    if (normalized.length === 10) {
      normalized = `91${normalized}`;
    }
  } else {
    normalized = normalized.slice(1);
  }
  return /^\d{10,15}$/.test(normalized) ? normalized : null;
}

async function callMetaAPI(phoneNumberId, accessToken, payload) {
  const url = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, data };
}

async function getWhatsappConfig(schoolId) {
  const setting = await prisma.schoolSetting.findFirst({
    where: { schoolId, category: 'integrations' },
    select: { data: true }
  });
  return setting?.data?.whatsapp || null;
}

export async function handleWhatsappAction(req, res, next) {
  try {
    const schoolId = req.schoolId;
    const { action } = req.body;
    const config = await getWhatsappConfig(schoolId);

    if (action === 'test') {
      const actor = req.auth || req.user;
      const role = (actor?.systemRole || actor?.role || '').toUpperCase();
      const allowedTest =
        actor?.hasAdminPanelRole === true ||
        [SYSTEM_ROLES.SUPER_ADMIN, SYSTEM_ROLES.SCHOOL_ADMIN, 'SUPER_ADMIN', 'SCHOOL_ADMIN', 'TENANT_ADMIN', 'ADMIN', 'PRINCIPAL'].includes(role);
      if (!allowedTest) {
        throw new ForbiddenError('Only administrators can test WhatsApp credentials');
      }

      const phoneNumberId = req.body.credentials?.phoneNumberId || config?.phoneNumberId;
      const accessToken = req.body.credentials?.accessToken || config?.accessToken;
      if (!phoneNumberId || !accessToken) {
        throw new ValidationError('Missing WhatsApp accessToken or phoneNumberId for testing');
      }

      const testUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(phoneNumberId)}`;
      const testRes = await fetch(testUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      const testData = await testRes.json().catch(() => ({}));
      if (!testRes.ok) {
        logger.warn({ msg: '[WHATSAPP] Credential test failed', schoolId, status: testRes.status });
        throw new ValidationError(testData?.error?.message || 'Unable to connect to WhatsApp Cloud API.');
      }

      return res.status(HTTP_STATUS.OK).json({
        success: true,
        message: 'Connection successful'
      });
    }

    if (!config || !config.enabled || !config.accessToken || !config.phoneNumberId) {
      return res.status(HTTP_STATUS.OK).json({
        success: true,
        skipped: true,
        message: 'WhatsApp integration is disabled or not configured'
      });
    }

    if (action === 'sendPTM') {
      const { studentId, ptmData = {} } = req.body;
      if (!studentId) {
        return res.status(HTTP_STATUS.OK).json({ success: false, skipped: true, message: 'Skipped: Missing studentId' });
      }

      const links = await prisma.parentStudentLink.findMany({
        where: { schoolId, studentId },
        select: {
          parent: {
            select: { name: true, phone: true }
          }
        }
      });

      const templateName = config.ptmTemplateName || 'school_ptm_scheduled';
      const sentResults = [];
      for (const link of links) {
        const normalizedPhone = normalizePhone(link?.parent?.phone);
        if (!normalizedPhone) continue;
        const payload = {
          messaging_product: 'whatsapp',
          to: normalizedPhone,
          type: 'template',
          template: {
            name: templateName,
            language: { code: 'en_US' },
            components: [
              {
                type: 'body',
                parameters: [
                  { type: 'text', text: link.parent?.name || ptmData.parentName || 'Parent' },
                  { type: 'text', text: ptmData.studentName || 'Student' },
                  { type: 'text', text: ptmData.date || 'TBD' },
                  { type: 'text', text: ptmData.time || 'TBD' },
                  { type: 'text', text: ptmData.type || 'Meeting' }
                ]
              }
            ]
          }
        };
        const result = await callMetaAPI(config.phoneNumberId, config.accessToken, payload);
        sentResults.push(result.ok);
      }

      return res.status(HTTP_STATUS.OK).json({
        success: sentResults.some(Boolean) || sentResults.length === 0,
        sentCount: sentResults.filter(Boolean).length
      });
    }

    if (action === 'sendNotice') {
      const { noticeData = {} } = req.body;
      const targetClasses = Array.isArray(noticeData.targetClasses) ? noticeData.targetClasses : [];
      const targetSections = Array.isArray(noticeData.targetSections) ? noticeData.targetSections : [];

      const studentWhere = {
        schoolId,
        status: 'Active',
        ...(targetClasses.length > 0 ? { classId: { in: targetClasses } } : {}),
        ...(targetSections.length > 0 ? { sectionId: { in: targetSections } } : {})
      };

      const links = await prisma.parentStudentLink.findMany({
        where: {
          schoolId,
          student: studentWhere
        },
        select: {
          parent: {
            select: { name: true, phone: true }
          }
        }
      });

      const uniqueByPhone = new Map();
      for (const link of links) {
        const normalizedPhone = normalizePhone(link?.parent?.phone);
        if (normalizedPhone && !uniqueByPhone.has(normalizedPhone)) {
          uniqueByPhone.set(normalizedPhone, link.parent?.name || 'Parent');
        }
      }

      const templateName = config.noticeTemplateName || 'school_notice_notification';
      const plainBody = String(noticeData.message || noticeData.content || '')
        .replace(/<[^>]*>?/gm, '')
        .trim()
        .slice(0, 200) || 'Please check noticeboard.';

      let sentCount = 0;
      for (const [normalizedPhone, parentName] of uniqueByPhone.entries()) {
        const payload = {
          messaging_product: 'whatsapp',
          to: normalizedPhone,
          type: 'template',
          template: {
            name: templateName,
            language: { code: 'en_US' },
            components: [
              {
                type: 'body',
                parameters: [
                  { type: 'text', text: parentName },
                  { type: 'text', text: noticeData.title || 'Notice' },
                  { type: 'text', text: plainBody }
                ]
              }
            ]
          }
        };
        const result = await callMetaAPI(config.phoneNumberId, config.accessToken, payload);
        if (result.ok) sentCount += 1;
      }

      return res.status(HTTP_STATUS.OK).json({
        success: true,
        sentCount
      });
    }

    throw new ValidationError('Unsupported WhatsApp action');
  } catch (error) {
    return next(error);
  }
}

const router = Router();
router.post(
  '/',
  authenticate,
  tenantContext({ requireTenant: true }),
  validate(whatsappActionSchema),
  handleWhatsappAction
);

export default router;
