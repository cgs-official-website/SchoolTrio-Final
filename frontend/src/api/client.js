/**
 * src/api/client.js
 *
 * Centralized HTTP Fetch client for the School Management System backend.
 * Features:
 * - Base URL configuration (VITE_API_BASE_URL)
 * - Automatic credentials: 'include' for HttpOnly refresh cookie exchange
 * - In-memory JWT access-token injection
 * - Single-flight concurrent 401 refresh queue & retry (max 1 retry)
 * - Infinite refresh loop prevention
 */

import { getAccessToken, setAccessToken, clearAccessToken } from '../services/tokenService.js';
import { getSelectedAcademicYear } from '../utils/academicYearHeader.js';

let refreshPromise = null;

export class ApiError extends Error {
  constructor(message, status = 500, code = 'INTERNAL_SERVER_ERROR', details = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Returns configured API base URL.
 * Ensures URL starts with http://, https://, or / and removes trailing slashes.
 * @returns {string}
 */
export const getApiBaseUrl = () => {
  let rawUrl = (import.meta.env.VITE_API_BASE_URL || '').trim();
  if (!rawUrl) return '';

  // Warn if user supplied an internal Railway domain unreachable from browser clients
  if (rawUrl.includes('.railway.internal')) {
    console.warn(
      `[apiClient] WARNING: VITE_API_BASE_URL is set to an internal Railway hostname ("${rawUrl}"). ` +
      `Railway internal domains are not reachable from public browser clients. ` +
      `Please set VITE_API_BASE_URL to your public Railway backend URL (e.g., https://your-backend.up.railway.app).`
    );
  }

  // Strip trailing slashes
  let cleanUrl = rawUrl.replace(/\/+$/, '');

  // If protocol missing (e.g. "schooltrio-final-production.up.railway.app"), default to https://
  if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://') && !cleanUrl.startsWith('/')) {
    cleanUrl = `https://${cleanUrl}`;
  }

  return cleanUrl;
};

/**
 * Executes token refresh via backend /api/v1/auth/refresh.
 * Single-flight: only one refresh request runs at a time.
 * Returns the raw JSON response object from backend.
 * @returns {Promise<any>} Response object containing new accessToken & user
 */
export const refreshTokenSingleFlight = async () => {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const baseUrl = getApiBaseUrl();
      const endpoint = '/api/v1/auth/refresh';
      const refreshUrl = endpoint.startsWith('http')
        ? endpoint
        : baseUrl
        ? `${baseUrl}${endpoint}`
        : typeof window !== 'undefined' && window.location?.origin
        ? `${window.location.origin}${endpoint}`
        : endpoint;

      try {
        const res = await fetch(refreshUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          credentials: 'include'
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new ApiError(
            errData.error?.message || 'Session expired. Please log in again.',
            res.status,
            errData.error?.code || 'REFRESH_FAILED'
          );
        }

        const contentType = res.headers?.get ? (res.headers.get('content-type') || '') : '';
        if (contentType && !contentType.includes('application/json')) {
          throw new ApiError('Invalid response from auth server', res.status, 'INVALID_REFRESH_RESPONSE');
        }

        const data = await res.json();
        const newAccessToken = data.data?.accessToken;
        if (!newAccessToken) {
          throw new ApiError('No access token returned from refresh', 500, 'INVALID_REFRESH_RESPONSE');
        }

        setAccessToken(newAccessToken);
        return data;
      } catch (err) {
        // Only clear access token if server explicitly returned 401/403 Unauthorized/Forbidden
        if (err?.status === 401 || err?.status === 403) {
          clearAccessToken();
        }
        throw err;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
};

/**
 * Main HTTP request function.
 *
 * @param {string} endpoint - Relative path (e.g. '/api/v1/auth/me') or full URL
 * @param {Object} [options] - Standard Fetch options
 * @returns {Promise<any>} Parsed JSON response body
 */
export const apiClient = async (endpoint, options = {}) => {
  const baseUrl = getApiBaseUrl();
  const fullUrl = endpoint.startsWith('http') ? endpoint : `${baseUrl}${endpoint}`;

  if (fullUrl.includes('/api/v1/auth/refresh') && options.method === 'POST') {
    return refreshTokenSingleFlight();
  }

  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

  const defaultHeaders = {
    ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Pragma': 'no-cache',
    ...(getSelectedAcademicYear() ? { 'X-Academic-Year': getSelectedAcademicYear() } : {}),
    ...options.headers
  };

  // Inject in-memory access token if available
  const currentToken = getAccessToken();
  if (currentToken && !defaultHeaders['Authorization']) {
    defaultHeaders['Authorization'] = `Bearer ${currentToken}`;
  }

  const fetchOptions = {
    cache: options.cache || 'no-store',
    ...options,
    headers: defaultHeaders,
    credentials: options.credentials || 'include'
  };

  // Endpoints exempt from automatic 401 refresh handling (auth endpoints themselves)
  const isAuthEndpoint =
    fullUrl.includes('/api/v1/auth/login') ||
    fullUrl.includes('/api/v1/auth/admission-login') ||
    fullUrl.includes('/api/v1/auth/firebase-exchange') ||
    fullUrl.includes('/api/v1/auth/refresh') ||
    fullUrl.includes('/api/v1/auth/logout') ||
    fullUrl.includes('/api/v1/auth/password-reset') ||
    fullUrl.includes('/api/v1/auth/password-setup');

  let response;
  try {
    response = await fetch(fullUrl, fetchOptions);
  } catch (networkErr) {
    throw new ApiError(
      networkErr.message || 'Network request failed',
      0,
      'NETWORK_ERROR'
    );
  }

  // Handle 401 Unauthorized with Single-Flight Refresh
  if (response.status === 401 && !options._retry && !isAuthEndpoint) {
    let newAccessToken;
    try {
      const refreshData = await refreshTokenSingleFlight();
      newAccessToken = refreshData?.data?.accessToken;
      if (!newAccessToken) {
        throw new ApiError('No access token returned from refresh', 401, 'INVALID_REFRESH_RESPONSE');
      }
    } catch (refreshErr) {
      // Refresh failed definitively (e.g. 401/403 or network failure during refresh)
      // Note: refreshTokenSingleFlight already handles clearAccessToken() for 401/403
      throw refreshErr;
    }

    // Retry original request exactly once OUTSIDE the refresh-specific catch block
    const retryHeaders = {
      ...fetchOptions.headers,
      'Authorization': `Bearer ${newAccessToken}`
    };

    let retryResponse;
    try {
      retryResponse = await fetch(fullUrl, {
        ...fetchOptions,
        headers: retryHeaders
      });
    } catch (retryNetworkErr) {
      throw new ApiError(
        retryNetworkErr.message || 'Network request failed on retry',
        0,
        'NETWORK_ERROR'
      );
    }

    if (!retryResponse.ok) {
      const errorBody = await retryResponse.json().catch(() => ({}));
      const apiError = new ApiError(
        errorBody.error?.message || retryResponse.statusText || 'Request failed',
        retryResponse.status,
        errorBody.error?.code || (retryResponse.status === 401 ? 'UNAUTHORIZED' : 'REQUEST_FAILED'),
        errorBody.error?.details || null
      );

      // Only clear access token if the retried request specifically returned 401 again
      // (indicating that backend rejected the fresh token e.g. tokenVersion mismatch)
      if (retryResponse.status === 401) {
        clearAccessToken();
      }

      // For 403, 404, 422, 429, 500: DO NOT clear token! The user session is valid.
      throw apiError;
    }

    if (retryResponse.status === 204) {
      return null;
    }

    const retryContentType = retryResponse.headers?.get ? (retryResponse.headers.get('content-type') || '') : '';
    if (retryContentType && !retryContentType.includes('application/json')) {
      const text = await retryResponse.text();
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    }

    return retryResponse.json();
  }

  // Handle 503 Service Unavailable (e.g. transient database connection pool busy) with auto-retry
  if (response.status === 503 && !options._retried503) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return apiClient(endpoint, {
      ...options,
      _retried503: true
    });
  }

  // Handle other error statuses
  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    throw new ApiError(
      errorBody.error?.message || response.statusText || 'Request failed',
      response.status,
      errorBody.error?.code || 'REQUEST_FAILED',
      errorBody.error?.details || null
    );
  }

  if (response.status === 204) {
    return null;
  }

  const contentType = response.headers?.get ? (response.headers.get('content-type') || '') : '';
  if (contentType && !contentType.includes('application/json')) {
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  return response.json();
};

export default apiClient;
