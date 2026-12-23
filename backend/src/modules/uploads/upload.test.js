import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as uploadController from './upload.controller.js';
import * as uploadService from './upload.service.js';
import { NotFoundError, ValidationError } from '../../utils/app-error.js';
import { basePrisma } from '../../database/prisma.client.js';

describe('Uploads Module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getUploadConfig', () => {
    it('returns configuration object with size constraints', () => {
      const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn()
      };

      uploadController.getUploadConfig({}, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          maxFileSizeBytes: uploadService.MAX_UPLOAD_FILE_SIZE,
          maxFileSizeMb: expect.any(Number)
        })
      }));
    });
  });

  describe('uploadFile controller', () => {
    it('throws ValidationError if no file is attached', async () => {
      const req = { file: null };
      const next = vi.fn();

      await uploadController.uploadFile(req, {}, next);

      expect(next).toHaveBeenCalledWith(expect.any(ValidationError));
      expect(next.mock.calls[0][0].message).toContain('No file provided');
    });

    it('successfully uploads file and returns response with fileUrl', async () => {
      const mockFile = {
        originalname: 'test-document.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('test pdf content')
      };

      const req = {
        file: mockFile,
        tenant: { schoolId: 'test-school-123' },
        auth: { userId: 'user-456' },
        get: vi.fn().mockReturnValue('localhost:5000'),
        protocol: 'http',
        headers: {}
      };

      const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn()
      };

      await uploadController.uploadFile(req, res, vi.fn());

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          fileUrl: expect.stringContaining('/api/v1/uploads/files/test-school-123/'),
          originalName: 'test-document.pdf',
          mimeType: 'application/pdf',
          size: 1024
        })
      }));
    });
  });

  describe('downloadUploadedFile controller & DB persistence fallback', () => {
    it('serves uploaded file from PostgreSQL fallback when missing from local disk', async () => {
      const sampleContent = Buffer.from('medical-certificate-pdf-bytes');
      const schoolId = 'school-db-fallback';
      const filename = '1797917888917-test-file.pdf';

      const findUniqueSpy = vi
        .spyOn(basePrisma.platformSetting, 'findUnique')
        .mockResolvedValue({
          key: uploadService.buildUploadStorageKey(schoolId, filename),
          data: {
            schoolId,
            filename,
            originalName: 'medical-certificate.pdf',
            mimeType: 'application/pdf',
            size: sampleContent.length,
            base64: sampleContent.toString('base64')
          }
        });

      const req = {
        params: { schoolId, filename },
        query: { download: '1' }
      };
      const headers = {};
      const res = {
        set: vi.fn((k, v) => { headers[k] = v; }),
        status: vi.fn().mockReturnThis(),
        send: vi.fn()
      };
      const next = vi.fn();

      await uploadController.downloadUploadedFile(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(headers['Content-Type']).toBe('application/pdf');
      expect(headers['Content-Disposition']).toContain('attachment; filename="medical-certificate.pdf"');
      expect(res.send).toHaveBeenCalledWith(sampleContent);

      findUniqueSpy.mockRestore();
      // Clean up lazily re-hydrated disk cache file if created
      await fs.rm(path.join(uploadService.UPLOADS_ROOT, 'files', schoolId), { recursive: true, force: true }).catch(() => {});
    });

    it('passes NotFoundError when file does not exist on disk or in DB', async () => {
      const findUniqueSpy = vi
        .spyOn(basePrisma.platformSetting, 'findUnique')
        .mockResolvedValue(null);

      const req = {
        params: { schoolId: 'missing-school', filename: 'missing-file.png' },
        query: {}
      };
      const next = vi.fn();

      await uploadController.downloadUploadedFile(req, {}, next);

      expect(next).toHaveBeenCalledWith(expect.any(NotFoundError));
      findUniqueSpy.mockRestore();
    });
  });
});
