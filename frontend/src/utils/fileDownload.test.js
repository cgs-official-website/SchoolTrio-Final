import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveAttachmentUrl, downloadAttachment } from './fileDownload.js';

describe('fileDownload utilities', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes legacy local and relative /uploads/files URLs to /api/v1/uploads/files/...', () => {
    expect(
      resolveAttachmentUrl('http://127.0.0.1:5000/uploads/files/school-1/doc.pdf')
    ).toBe('/api/v1/uploads/files/school-1/doc.pdf');

    expect(
      resolveAttachmentUrl('/uploads/files/school-1/doc.pdf')
    ).toBe('/api/v1/uploads/files/school-1/doc.pdf');

    expect(
      resolveAttachmentUrl('https://schooltrio-final-production.up.railway.app/uploads/files/school-1/doc.pdf')
    ).toBe('https://schooltrio-final-production.up.railway.app/api/v1/uploads/files/school-1/doc.pdf');
  });

  it('preserves external CDN URLs such as Cloudinary', () => {
    const cloudinaryUrl = 'https://res.cloudinary.com/demo/image/upload/v123/sample.jpg';
    expect(resolveAttachmentUrl(cloudinaryUrl)).toBe(cloudinaryUrl);
  });

  it('rejects JSON NOT_FOUND error responses instead of downloading broken JSON as attachment', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      headers: { get: () => 'application/json; charset=utf-8' },
      json: async () => ({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Route GET /uploads/files/1/a.png not found' }
      })
    });

    await expect(
      downloadAttachment({ url: 'https://example.com/uploads/files/1/a.png', name: 'a.png' })
    ).rejects.toThrow(/not found/i);
  });
});
