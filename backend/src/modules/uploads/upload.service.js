/* global fetch, FormData, Blob */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import { CloudinaryService } from '../../services/cloudinary.service.js';
import { cloudinaryConfig } from '../../config/cloudinary.js';
import { ValidationError } from '../../utils/app-error.js';
import { env } from '../../config/env.js';
import { basePrisma } from '../../database/prisma.client.js';

export const MAX_UPLOAD_FILE_SIZE = 15 * 1024 * 1024; // 15MB limit

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOADS_ROOT = path.resolve(__dirname, '../../../uploads');

export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_FILE_SIZE, files: 1 }
}).single('file');

/**
 * Handles multer file extraction with friendly error formatting.
 */
export function handleFileUpload(req, res, next) {
  uploadMiddleware(req, res, err => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return next(new ValidationError('File exceeds the 15MB size limit'));
    }
    return next(new ValidationError(err.message || 'File upload failed'));
  });
}

function safeExtension(originalName = '') {
  const ext = path.extname(originalName).toLowerCase().replace(/[^a-z0-9.]/g, '');
  return ext.length > 1 && ext.length <= 10 ? ext : '';
}

const MIME_BY_EXTENSION = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip'
});

function inferMimeType(filename = '') {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXTENSION[ext] || 'application/octet-stream';
}

export function buildUploadStorageKey(schoolId, filename) {
  const cleanSchoolId = String(schoolId || 'general').replace(/[^a-zA-Z0-9_-]/g, '') || 'general';
  const safeFilename = path.basename(String(filename || ''));
  const digest = crypto
    .createHash('sha256')
    .update(`${cleanSchoolId}/${safeFilename}`)
    .digest('hex')
    .slice(0, 64);
  return `upload:${digest}`;
}

async function uploadToCloudinary(file) {
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = env.RESOURCE_CLOUDINARY_FOLDER || 'school-management';
  const signature = CloudinaryService.generateSignature({ folder, timestamp });
  const form = new FormData();
  form.append('file', new Blob([file.buffer], { type: file.mimetype }), file.originalname);
  form.append('api_key', cloudinaryConfig.apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudinaryConfig.cloudName)}/auto/upload`, {
    method: 'POST',
    body: form
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.secure_url) {
    throw new Error(body?.error?.message || 'Cloudinary upload failed');
  }
  return body.secure_url;
}

/**
 * Stores an uploaded file (Cloudinary if configured, otherwise local disk)
 * and returns its public URL.
 */
export async function storeUploadFile(file, schoolId = 'general', req) {
  if (CloudinaryService.isConfigured()) {
    try {
      return await uploadToCloudinary(file);
    } catch (err) {
      console.warn('[UPLOADS] Cloudinary upload failed, falling back to local storage:', err.message);
    }
  }

  const cleanSchoolId = String(schoolId || 'general').replace(/[^a-zA-Z0-9_-]/g, '') || 'general';
  const dir = path.join(UPLOADS_ROOT, 'files', cleanSchoolId);
  await fs.mkdir(dir, { recursive: true });

  const filename = `${Date.now()}-${crypto.randomUUID()}${safeExtension(file.originalname)}`;
  await fs.writeFile(path.join(dir, filename), file.buffer);

  // Persist file bytes in PostgreSQL so ephemeral container restarts (e.g. Railway) do not lose attachments.
  if (typeof basePrisma?.platformSetting?.upsert === 'function') {
    try {
      const storageKey = buildUploadStorageKey(cleanSchoolId, filename);
      const payload = {
        schoolId: cleanSchoolId,
        filename,
        originalName: file.originalname || filename,
        mimeType: file.mimetype || inferMimeType(filename),
        size: file.size || file.buffer?.length || 0,
        base64: Buffer.isBuffer(file.buffer) ? file.buffer.toString('base64') : ''
      };
      await basePrisma.platformSetting.upsert({
        where: { key: storageKey },
        create: { key: storageKey, data: payload },
        update: { data: payload }
      });
    } catch (dbErr) {
      console.warn('[UPLOADS] Failed to persist upload backup to database:', dbErr?.message);
    }
  }

  const proto = (req.headers?.['x-forwarded-proto'] || req.protocol || 'http').toString().split(',')[0].trim();
  const forwardedHost = (req.headers?.['x-forwarded-host'] || '').toString().split(',')[0].trim();
  const host = (forwardedHost || req.get?.('host') || 'localhost:5000').trim();
  return `${proto}://${host}/api/v1/uploads/files/${cleanSchoolId}/${filename}`;
}

/**
 * Retrieves an uploaded file from local disk, falling back to PostgreSQL backup if disk was wiped.
 */
export async function getStoredUploadFile(schoolId, filename) {
  const cleanSchoolId = String(schoolId || 'general').replace(/[^a-zA-Z0-9_-]/g, '') || 'general';
  const safeFilename = path.basename(String(filename || '').trim());
  if (!safeFilename || safeFilename === '.' || safeFilename === '..' || safeFilename !== String(filename || '').trim()) {
    return null;
  }

  const schoolDir = path.resolve(UPLOADS_ROOT, 'files', cleanSchoolId);
  const diskPath = path.resolve(schoolDir, safeFilename);
  if (!diskPath.startsWith(`${schoolDir}${path.sep}`)) {
    return null;
  }

  // 1. Try local disk
  try {
    const buffer = await fs.readFile(diskPath);
    let originalName = safeFilename;
    let mimeType = inferMimeType(safeFilename);
    if (typeof basePrisma?.platformSetting?.findUnique === 'function') {
      try {
        const meta = await basePrisma.platformSetting.findUnique({
          where: { key: buildUploadStorageKey(cleanSchoolId, safeFilename) },
          select: { data: true }
        });
        if (meta?.data?.originalName) originalName = meta.data.originalName;
        if (meta?.data?.mimeType) mimeType = meta.data.mimeType;
      } catch {
        // Non-blocking metadata lookup
      }
    }
    return { buffer, mimeType, originalName, filename: safeFilename };
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw err;
    }
  }

  // 2. Fallback to PostgreSQL backup
  if (typeof basePrisma?.platformSetting?.findUnique === 'function') {
    const record = await basePrisma.platformSetting.findUnique({
      where: { key: buildUploadStorageKey(cleanSchoolId, safeFilename) }
    });
    if (record?.data?.base64) {
      const buffer = Buffer.from(record.data.base64, 'base64');
      // Re-hydrate local disk cache best-effort
      try {
        await fs.mkdir(schoolDir, { recursive: true });
        await fs.writeFile(diskPath, buffer);
      } catch {
        // Non-fatal
      }
      return {
        buffer,
        mimeType: record.data.mimeType || inferMimeType(safeFilename),
        originalName: record.data.originalName || safeFilename,
        filename: safeFilename
      };
    }
  }

  return null;
}
