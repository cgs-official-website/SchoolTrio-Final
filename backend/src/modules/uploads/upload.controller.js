import { ApiResponse } from '../../utils/api-response.js';
import { NotFoundError, ValidationError } from '../../utils/app-error.js';
import { HTTP_STATUS } from '../../config/constants.js';
import { storeUploadFile, getStoredUploadFile, MAX_UPLOAD_FILE_SIZE } from './upload.service.js';

/**
 * Handles generic file upload.
 * POST /api/v1/uploads
 */
export async function uploadFile(req, res, next) {
  try {
    if (!req.file) {
      throw new ValidationError('No file provided for upload');
    }

    const schoolId = req.tenant?.schoolId || req.auth?.schoolId || req.body?.schoolId || 'general';
    const fileUrl = await storeUploadFile(req.file, schoolId, req);

    return ApiResponse.success(
      res,
      {
        fileUrl,
        url: fileUrl,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        size: req.file.size
      },
      'File uploaded successfully',
      HTTP_STATUS.CREATED
    );
  } catch (err) {
    next(err);
  }
}

/**
 * Returns upload configuration parameters (e.g. max file size).
 * GET /api/v1/uploads/config
 */
export function getUploadConfig(_req, res) {
  return ApiResponse.success(res, {
    maxFileSizeBytes: MAX_UPLOAD_FILE_SIZE,
    maxFileSizeMb: Math.round(MAX_UPLOAD_FILE_SIZE / (1024 * 1024))
  });
}

/**
 * Serves or downloads a stored upload file from local disk or PostgreSQL backup.
 * GET /api/v1/uploads/files/:schoolId/:filename
 */
export async function downloadUploadedFile(req, res, next) {
  try {
    const { schoolId, filename } = req.params;
    const file = await getStoredUploadFile(schoolId, filename);
    if (!file) {
      throw new NotFoundError('Uploaded file');
    }

    const rawName = String(file.originalName || file.filename || 'attachment')
      .replace(/[\r\n"]/g, '_')
      .trim() || 'attachment';
    const isDownload = req.query?.download === '1' || req.query?.download === 'true';
    const disposition = isDownload ? 'attachment' : 'inline';

    res.set('Content-Type', file.mimeType || 'application/octet-stream');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.set(
      'Content-Disposition',
      `${disposition}; filename="${rawName}"; filename*=UTF-8''${encodeURIComponent(rawName)}`
    );
    return res.status(HTTP_STATUS.OK).send(file.buffer);
  } catch (err) {
    return next(err);
  }
}
