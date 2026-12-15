import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleWhatsappAction, normalizePhone } from './whatsapp.routes.js';
import { prisma } from '../../database/prisma.client.js';

vi.mock('../../database/prisma.client.js', () => ({
  prisma: {
    schoolSetting: { findFirst: vi.fn() },
    parentStudentLink: { findMany: vi.fn() }
  }
}));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

describe('WhatsApp Service Route Handler', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const studentId = '22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('normalizes phone numbers cleanly', () => {
    expect(normalizePhone('9876543210')).toBe('919876543210');
    expect(normalizePhone('+91 98765-43210')).toBe('919876543210');
    expect(normalizePhone('abc')).toBeNull();
  });

  it('returns 200 skipped when WhatsApp integration is disabled or unconfigured (no 404/error)', async () => {
    prisma.schoolSetting.findFirst.mockResolvedValue({ data: { whatsapp: { enabled: false } } });
    const req = {
      schoolId,
      body: { action: 'sendPTM', schoolId, ptmId: 'ptm-1', studentId, ptmData: { date: '2026-12-20', time: '10:00' } }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await handleWhatsappAction(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, skipped: true }));
  });
});
