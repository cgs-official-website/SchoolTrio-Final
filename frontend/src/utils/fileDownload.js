import { getApiBaseUrl } from '../api/client.js';

/**
 * Normalizes attachment URLs so legacy /uploads/files/... links (including local 127.0.0.1:5000 links)
 * resolve through the configured backend /api/v1/uploads/files/... route.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function resolveAttachmentUrl(rawUrl) {
  const urlStr = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!urlStr || urlStr === '#') return '';

  const apiBase = getApiBaseUrl();

  // Direct relative upload paths -> route through /api/v1/uploads/files/...
  if (urlStr.startsWith('/uploads/files/')) {
    const apiPath = `/api/v1${urlStr}`;
    return apiBase ? `${apiBase}${apiPath}` : apiPath;
  }

  if (urlStr.startsWith('/api/v1/uploads/')) {
    return apiBase ? `${apiBase}${urlStr}` : urlStr;
  }

  try {
    const parsed = new URL(urlStr);

    // If URL points to /uploads/files/<schoolId>/<filename>, prefer /api/v1/uploads/files/<schoolId>/<filename>
    if (parsed.pathname.startsWith('/uploads/files/')) {
      const apiPath = `/api/v1${parsed.pathname}`;
      const isLocalLoopback =
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost';

      if (isLocalLoopback) {
        return apiBase ? `${apiBase}${apiPath}` : apiPath;
      }

      return `${parsed.origin}${apiPath}${parsed.search}`;
    }

    return urlStr;
  } catch {
    return urlStr;
  }
}

function appendDownloadParam(urlStr) {
  if (!urlStr) return urlStr;
  if (!urlStr.includes('/uploads/files/')) return urlStr;
  const separator = urlStr.includes('?') ? '&' : '?';
  return `${urlStr}${separator}download=1`;
}

/**
 * Downloads an attachment cleanly without navigating to a raw JSON NOT_FOUND error page.
 *
 * @param {{ url?: string, name?: string }} doc
 * @returns {Promise<void>}
 */
export async function downloadAttachment(doc = {}) {
  const rawUrl = doc?.url;
  const resolvedUrl = resolveAttachmentUrl(rawUrl);

  if (!resolvedUrl) {
    throw new Error('Document URL is invalid or not available.');
  }

  const downloadUrl = appendDownloadParam(resolvedUrl);
  const fileName = String(doc?.name || '').trim() || 'attachment';

  let response;
  try {
    response = await fetch(downloadUrl, { method: 'GET' });
  } catch {
    // External CDN without CORS headers: fall back to opening in a new tab
    if (typeof window !== 'undefined') {
      window.open(resolvedUrl, '_blank', 'noopener,noreferrer');
    }
    return;
  }

  const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();

  if (!response.ok || contentType.includes('application/json')) {
    let errMsg = 'Attachment file could not be found on the server.';
    if (contentType.includes('application/json')) {
      try {
        const json = await response.json();
        errMsg = json?.error?.message || json?.message || errMsg;
      } catch {
        // ignore JSON parse failure
      }
    }
    throw new Error(errMsg);
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}
