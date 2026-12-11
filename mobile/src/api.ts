import AsyncStorage from '@react-native-async-storage/async-storage';

// Railway backend (HTTPS). Kadaisila "/" podadhe.
// Local test: 'http://localhost:5000' (adb reverse) / Emulator: 'http://10.0.2.2:5000'
export const BASE_URL = 'https://schooltrio-final-production.up.railway.app';

const TOKEN_KEY = '@zuna_auth_token';
let cachedToken: string | null | undefined = undefined;

export function primeAuthToken(token: string | null) {
  cachedToken = token;
}

async function getStoredToken(): Promise<string | null> {
  if (cachedToken !== undefined) return cachedToken;
  const t = await AsyncStorage.getItem(TOKEN_KEY);
  cachedToken = t;
  return t;
}

/** Error thrown by apiFetch. `status` = HTTP status (0 = network failure). */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    // Keep `instanceof ApiError` working under Hermes / Babel class transpilation.
    Object.setPrototypeOf(this, ApiError.prototype);
  }
}

// ---------------------------------------------------------------------------
// Access-token auto refresh
// ---------------------------------------------------------------------------
// Backend access tokens live only 15 minutes. The web client silently calls
// POST /api/v1/auth/refresh (HttpOnly cookie) on a 401 and retries. The mobile
// app never did that, so after ~15 minutes EVERY request (Noticeboard included)
// came back 401 and the screens just stayed empty. We do the same single-flight
// refresh + one retry here. React Native's native cookie jar keeps the
// `sms_refresh_token` cookie that /auth/login set.
let refreshPromise: Promise<string> | null = null;

const REQUEST_TIMEOUT_MS = 20000;
const UPLOAD_TIMEOUT_MS = 90000;

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (e: any) {
    if (e?.name === 'AbortError') {
      throw new ApiError('Request timed out. Please check your connection and try again.', 408);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshAccessToken(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      let res: Response;
      try {
        res = await fetchWithTimeout(
          BASE_URL + '/api/v1/auth/refresh',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
          },
          REQUEST_TIMEOUT_MS
        );
      } catch (e: any) {
        if (e instanceof ApiError) throw e;
        throw new ApiError('Cannot reach server (' + (e?.message || 'network error') + ')', 0);
      }
      if (!res.ok) {
        await AsyncStorage.removeItem(TOKEN_KEY).catch(() => { });
        cachedToken = null;
        throw new ApiError('Session expired. Please log in again.', 401);
      }
      const body: any = await res.json().catch(() => ({}));
      const next: string | undefined = body?.data?.accessToken || body?.accessToken;
      if (!next) {
        throw new ApiError('Session expired. Please log in again.', 401);
      }
      await AsyncStorage.setItem(TOKEN_KEY, next);
      cachedToken = next;
      return next;
    })().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

async function rawRequest(path: string, options: any, token: string | null): Promise<Response> {
  try {
    return await fetchWithTimeout(
      BASE_URL + path,
      {
        credentials: 'include',
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...options.headers,
        },
      },
      REQUEST_TIMEOUT_MS
    );
  } catch (e: any) {
    if (e instanceof ApiError) throw e;
    // Network level failure (server unreachable / cleartext blocked / wrong URL)
    throw new ApiError('Cannot reach server at ' + BASE_URL + ' (' + (e?.message || 'network error') + ')', 0);
  }
}

export async function apiFetch(path: string, options: any = {}) {
  let token = await getStoredToken();

  let res = await rawRequest(path, options, token);

  // Expired / missing access token -> refresh once and retry (never for the auth endpoints themselves).
  const isAuthCall = path.includes('/api/v1/auth/');
  if (res.status === 401 && !isAuthCall) {
    token = await refreshAccessToken();
    res = await rawRequest(path, options, token);
  }

  if (!res.ok) {
    let msg: any = 'API Error: ' + res.status;
    try {
      const body: any = await res.json();
      msg = body?.message || body?.error?.message || body?.error || msg;
    } catch (_) { /* body not JSON */ }
    throw new ApiError(typeof msg === 'string' ? msg : 'API Error: ' + res.status, res.status);
  }

  return res.json();
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
};

export function guessMimeType(name: string): string {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

/**
 * Uploads one picked file to POST /api/v1/uploads (same endpoint the web app uses for notice / homework attachments)
 * and returns { url, name, size, type } ready to be sent as an `attachments[]` item.
 * apiFetch() forces JSON headers, so multipart uploads go through this helper instead.
 */
export async function uploadFile(file: { uri: string; name: string; type?: string }): Promise<{ url: string; name: string; size?: number; type: string }> {
  const type =
    file.type && file.type !== 'application/octet-stream'
      ? file.type
      : guessMimeType(file.name);
  const rawUri = String(file.uri || '').trim();
  const normalizedUri = rawUri.startsWith('/') ? `file://${rawUri}` : rawUri;
  const send = async (token: string | null) => {
    const form = new FormData();
    form.append('file', { uri: normalizedUri, name: file.name, type } as any);
    try {
      return await fetchWithTimeout(
        BASE_URL + '/api/v1/uploads',
        {
          method: 'POST',
          credentials: 'include',
          headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}) }, // no Content-Type: fetch sets the multipart boundary
          body: form,
        },
        UPLOAD_TIMEOUT_MS
      );
    } catch (e: any) {
      if (e instanceof ApiError) throw e;
      throw new ApiError('Cannot reach server (' + (e?.message || 'network error') + ')', 0);
    }
  };
  let token = await getStoredToken();
  let res = await send(token);
  if (res.status === 401) {
    token = await refreshAccessToken();
    res = await send(token);
  }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.message || body?.error?.message || 'Upload failed (' + res.status + ')';
    throw new ApiError(typeof msg === 'string' ? msg : 'Upload failed', res.status);
  }
  const url = body?.data?.fileUrl || body?.data?.url;
  if (!url) throw new ApiError('Upload failed: server did not return a file URL.', 500);
  return { url, name: body?.data?.originalName || file.name, size: body?.data?.size, type: body?.data?.mimeType || type };
}

// List endpoints-la backend shape maarinaalum app crash aagama, eppavum array-a tharum.
// Handles: [..] | {data:[..]} | {data:{items|homeworks|reportCards|...:[..]}} | {items:[..]}
export function toArr(res: any): any[] {
  if (Array.isArray(res)) return res;
  const d = res?.data;
  if (Array.isArray(d)) return d;
  const keys = [
    'items',
    'records',
    'rows',
    'results',
    'list',
    'homeworks',
    'homework',
    'reportCards',
    'resources',
    'invoices',
    'leaves',
    'assessments',
    'payrolls',
    'slips',
    'children',
    'students',
    'meetings',
    'rooms',
    'channels',
    'posts',
    'notices',
    'notifications',
    'complaints',
    'tickets',
  ];
  for (const k of keys) {
    if (Array.isArray(d?.[k])) return d[k];
    if (Array.isArray(res?.[k])) return res[k];
  }
  return [];
}

// Fallback high-contrast handwritten signature image (self-contained data URI)
export const MARK_CUBAN_SIGNATURE_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAArwAAAEECAYAAADKy+fGAAANBUlEQVR42u3d25HbOhZAUQfhDBxJ5x9UOwG7uigC57lWFf9m+koQCGzKkvjrGwAABvtlCAAAELwAACB4AQBA8AIAgOAFAADBCwAAghcAAMELAACCFwAABC8AAAheAAAQvAAAIHgBAEDwAgAgeAEAQPACAIDgBQAAwQsAAIIXAAAELwAACF4AAAQvAAAIXgAAELwAACB4AQBA8AIAgOAFAADBCwCA4AUAAMELAACCFwAABC8AAAheAAAQvAAAIHgBABC8AAAgeAEAQPACAIDgBQAAwQsAAIIXAAAELwAAghcAAAQvAAAIXgAAELwAACB4AQBA8AIAgOAFAEDwAgCA4AUAAMELAACCFwAABC8AAAhe7vj95+ufBwCA4GVU4P50AAAIXsZFrvAFAAQvq2JX9AIAgpfRoSt6AQDBy4rYFb0AgOBlfOyKXgBA8DI+dkUvACB4GR+7ohcAELyUj91Tfw8AQPBSInZv/n0AAMFLWvB2+O8AAAhe0iJU9AIAgpexsfv0v1t9bAAAwcuQ4J323z55ISB+AUDwInZbRa+fVQMAwcui2N0WvH5LGM6fHwCCl7WxWyl63UQDYs4NAMHLuth98rg6xa7NHaHr3AAEL8U3sS2Py+2SIf6ccG4Agpd1sfvk8dnYYUbsOkcAwUvqRrYheG3oUCd2nSOA4CV0M9vwGE9swjZ0xK7wBQQvYvfaY82O3Yi/CVtj13kCCF4Eb2DwZoc0bAxd5wkgeBkdu7cfb8RY2MzZErvRMQ0geBG8hcbCBs7k2M2Ia+cMIHgZF16Zm+72sceaUOXLos4ZQPBydHMRvIIX60Kn378GELy0D66sL5R5DbAm9LqlN4DgtbG13SwEL+THZeUId/4AghfBW2gsbNqIXeELCF4EluC1WbM4dkUvIHgRvAF3QfOaIHhrzEHRCwhe2gReledRZYO0USN24+IXQPDa4ARv4S/ngNh9H70AgtcGtyZ4q42FzRrrwe54BwQvgkrw2qwRiM4hQPCyayOICF6vE9uDd9pzAxC8Nrg1wdv9t0ZB7D5/ngCC1wY38nl1HBPBS4XYNc8ABK/gXRC8Xi82By8AglfsNg7eKXeTgluxa34BCF7B2/y5dRgTQUJm8AIgeMdtctue36Tbp4LYBRC8NjnBK3ixFgheAMErePcEb6cxESdYCwAELza49cErUjg1j8wlAMEreBcFr9cQawEAgtcG1zJ4O46LUMF6ACB4Ebzrg1es4KIJQPDa4AZvcKeD18ULLn4BELw2OMHrAgbrAYDgNQQ2OMHrNaXHvDF3AASv2B30nAUv1gPzBkDw2uBGP+/OYyNcsB4ACF6b2+LNTfAKF6wJAILX5iZ4m4+NeMFFEoDgtbkt3twEr4DBfAEQvDY3wTtgfAQM1gQAwWtzE7zrg1fEYK4ACF4bm+AVvFgXzBMAwSt4Ba+QwZoAgOAVQKOC1+uN4AVA8AogwStmMEcAELw2NsHrIgfrAoDgxcYmeAUv5geA4EXsCl6vPYIXQPDa1GxsglfUIHgBBK/YNSYTx8rrj7UBQPDa1ASv4MXaYG4ACN7Jm5oxEbzCxtpgXgAIXhua4BW8WB8AELw2NMHb+TnjPDAnAASvDU3wCl6sDwAIXhva7OA1F7A+ACB4m0WdsRG8AscaYT4ACF6bmeAVvFgjABC84kbwChzMBwAEr+AVvAIHawSA4EXYCF6Rg7kAIHixkQleF0NYJwAEr43MRiZ4Be/8+WudABC8Ys4mJnjNj/Fz1zwAELw2RBuZ4H343On32lknAASvDdFGJnjNEReyghdA8IoZ47Rh7MyRufPVHAAQvDZGm5jgNU/Gz1dzAEDwrt8UeRe95grV56ngBRC8ghfBa64IXq8/gOCdujEieM2XmPGrPke9/gCCd2y8IXi7BE/VcY+cKzc/a269ABC8gteYCd6E59otwm8/XsELIHixeQneQRdJlV+DN+F569a/P/1vrBkAgndluCF4K86b6q/D29i9cevfJ1EseAEEr3Axbitjt0r0ZLxzmhG7ghcAwds8WgSvuZMZkx1i9/Rd0J6GsQtlAMG7ItoQvJXmT1ZI3nh8T/6/gpeq537mepO1xoHgFSzGTvBee96Z75xGjMnt38g9taFbO6x9lT6+lLW+geAdFCwI3ipz6M04V7rRw813lU6+o+xzvHQJz+wLaxC8A4INwVshek6McfZNHk78LcHLpj0jY33d/gs8CF6LF4I3KXqibofbIXhvRL3gZULwZt+d0HxH8C5/Z07wCt43zz0yJG/d5OHp343+/K/gnX9OdgvPrDW28i+/gOBtcqUueAVvhYuyrLuanfybkeEqeOecj1vCMzN2zXkEr+AVvIPHMyNMb21sFWL3079bMXitI73Pwy3B++TvmvMIXgujMRS8If+kf/vzth2D9+aXzwTv3jcxKr7TGn3Revp8A8EreMdHr802b+N+8t/Jjt1PHqPgtQ7deD0E71fa+Q+Ct+g7AcZS8EYFb8RjnhS8ty4ArCWz16Ho8HxyTlX4RRTRi+AVvMZy4ZjevuFC9G9t3orEqpu/L67tWINOX9BlvdNa5eLa3EfwDg8TBO+EzSPjYwAbg9eaUit2T86JzI8WVPkXGnMfwSt4jaXgLRWQUaEX/fgy7+5m7s8M3hMXW7fXjyr/QmPuI3gbL5AI3ui51Sl4q9xpqsK7VOZ+zXPubdB1+CxtpQts8x/BK3iNp+C9unFFB2/1W6sKXmvPiYuhLh8tqHLB6hxA8DaMEgRv5PzKHrfqv78Z+bNQPtYgeE+fE9WCN/vn1EDwFn8HDsGbFbzZj/v05h4ZvYJ357n29jWNDN6bnzXOiFLnAIJX8ApewXvt838V4kHwOgeqnGfRQTgleKNfGxC8hd59Q/AK3hqbWcRcE7y7gvfUv7hkflE1+rd7RS+Cd1iIcD5CjMmdXxeoErwTLq5u3zTEGpMTU7c/npD9yyzVLq6dBwhewSt4jUnb4M1+vBFz7ebPPFln6gdvpS+PdT9/nQMI3uIRguCNHJMqYxV9R6nKF63e5e17fr39/0wN3m43tQHBK3hbB57x6Bm8lR7vlOC13tx5/W9d0J3+8lj0TR+qftkUBK8gM76Lg9djzt1Eb3+JyHpTK3hPvQua+eWxqueu8wDBK8iMrzEpN0YTAv32OJweR2IudN4G78m5k/X586ofRaL+mih4h8UHglfw9nrMVX9SSfDWDKfs21Pf3ou6fhQJfSN4xZgxXha8HvOMsBK9NaMpO3izP38++WNIzgnBixgzxk3iUaTvjitqXYTc+LWEKjd9qPg9Aey9gnfwyW+cjUf34N36+hnPnsEbdVFX4aNBHT6CZP7HrdeC14RwormCtyAJNMG7aG3Jvltf5Gvf8TsCWFsEr+BtPebGos/8c87kBpb16PkYVrwIrfizYNNeS+fDzvVE8LqiLDvuxkHwiizRWymSNgXvhtfTuO0aR8Fr48ZFl4vEwLG4vVlZm+68DpHR5TWOfU2F7o4xFLyCF8HrHZhhwWt9+k57F1bYCV6xK3iFBixY3J0z/x8Hm9eci6+IMfe6GhcXyIJX8GJxb/SYvXaxNwYw9vHvwnaYQ84tobt5jRC8H04asLjTZVMzTtZvrAfbzwXBK3gB0St4YUnkbj0HBO8Hkwmg66bnzQrYGbnbzwHBK3gB0btmLGBb4Jr7gtc7BMDqjXHjGMC20DXvBa/gBWySTdc0Gz/OXfNd8IpdwPo1bmMUAAhc81zwCl7AGjZyoxQCiFxzW/AGTkoA4ds7FkDknns+glfwAozZcKfEAkyI3Ntzeep5JXgFL2ADTt3g/HMvzq+67+JOOb8Er+AFbMyhm7PAxXmUN4e3nm+CV/AC1rdRB0y9WKz6PATvoMkNYAMXujg3Nn1UwWd4l016AJu72MU54AugfqVh7IkAYMMXuZjv3eap803wAtA4fKH6vO4+BhMJXgCELubv8jsUTid4ASgbvyBw74zTNoIXgFJxARUvwCaM32aCF4DUGIFKYWtOCl4AAIGL4AUAqBa1AlfwMnzxAICtcWsfRPBaTCwIAIyIWvsZgtdCYyEBYFzY2pcQvBYgiw8A7WPW/oLgtUhZuAAYuUeA4LWYrTsArP3WeRC8Fj6HRROwllufQfBaTB0WX8Baa31F8GKhdljEwXrosB4ieLEROGwQYI2yboHgxabjsBmB9cL6AYIXm5zDZohz1eHcBcGLzdZh83YOOBxCFgQv4tjhcDhELCB4webqcDiEKwheQCQ7HMIVELyAYHY4xCogeAEB7XCIVEDwAmLaIUgBBC8gvAUnAIIXAAAELwAAghcAAAQvAAAIXgAAELwAACB4AQBA8AIAgOAFAEDwAgCA4AUAAMELAACCFwAABC8AAAheAAAQvAAACF4AABC8AAAgeAEAQPACAIDgBQAAwQsAAIIXAADBCwAAghcAAAQvAAAIXgAAELwAAPDcXwOkOOTflejvAAAAAElFTkSuQmCC';
