import { apiClient } from './client.js';
import { normalizeSubstitutionError } from '../utils/substitutionUi.js';

function buildQueryString(params = {}) {
  if (!params || typeof params !== 'object') return '';
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      searchParams.append(key, String(value));
    }
  }
  const qs = searchParams.toString();
  return qs ? `?${qs}` : '';
}

async function runNormalized(fn) {
  try {
    return await fn();
  } catch (err) {
    const normalized = normalizeSubstitutionError(err);
    const wrapped = new Error(normalized.message);
    wrapped.status = normalized.status;
    wrapped.code = normalized.code;
    wrapped.rowErrors = normalized.rowErrors;
    wrapped.originalError = err;
    throw wrapped;
  }
}

/**
 * GET /api/v1/substitution/summary
 */
export async function getSubstitutionSummary(query = {}) {
  const qs = buildQueryString(query);
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/summary${qs}`, { method: 'GET' })
  );
}

/**
 * GET /api/v1/substitution/absences
 */
export async function listAbsences(query = {}) {
  const qs = buildQueryString(query);
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/absences${qs}`, { method: 'GET' })
  );
}

/**
 * GET /api/v1/substitution/absences/:leaveId
 */
export async function getAbsenceDetail(leaveId) {
  if (!leaveId) throw new Error('leaveId is required');
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/absences/${encodeURIComponent(leaveId)}`, { method: 'GET' })
  );
}

/**
 * POST /api/v1/substitution/absences/:leaveId/generate
 */
export async function generateSubstitutions(leaveId, date) {
  if (!leaveId) throw new Error('leaveId is required');
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/absences/${encodeURIComponent(leaveId)}/generate`, {
      method: 'POST',
      body: JSON.stringify(date ? { date } : {})
    })
  );
}

/**
 * GET /api/v1/substitution/available-teachers
 */
export async function getAvailableTeachers(query = {}) {
  const qs = buildQueryString(query);
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/available-teachers${qs}`, { method: 'GET' })
  );
}

/**
 * POST /api/v1/substitution/suggest
 */
export async function suggestSubstitutions(payload = {}) {
  return runNormalized(() =>
    apiClient('/api/v1/substitution/suggest', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
  );
}

/**
 * POST /api/v1/substitution/assign
 */
export async function assignSubstitutions(payload = {}) {
  return runNormalized(() =>
    apiClient('/api/v1/substitution/assign', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
  );
}

/**
 * PUT /api/v1/substitution/:id
 */
export async function updateSubstitution(id, payload = {}) {
  if (!id) throw new Error('substitutionId is required');
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    })
  );
}

/**
 * POST /api/v1/substitution/publish
 */
export async function publishSubstitutions(payload = {}) {
  return runNormalized(() =>
    apiClient('/api/v1/substitution/publish', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
  );
}

/**
 * POST /api/v1/substitution/:id/cancel
 */
export async function cancelSubstitution(id, payload = {}) {
  if (!id) throw new Error('substitutionId is required');
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(payload)
    })
  );
}

/**
 * GET /api/v1/substitution/daily
 */
export async function getDailySubstitutions(query = {}) {
  const qs = buildQueryString(query);
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/daily${qs}`, { method: 'GET' })
  );
}

/**
 * GET /api/v1/substitution/history
 */
export async function getSubstitutionHistory(query = {}) {
  const qs = buildQueryString(query);
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/history${qs}`, { method: 'GET' })
  );
}

/**
 * GET /api/v1/substitution/my-classes
 * Never sends teacherId or schoolId; derived strictly from auth session on server.
 */
export async function getMySubstitutionClasses(query = {}) {
  const safeQuery = {
    scope: query?.scope,
    dateFrom: query?.dateFrom,
    dateTo: query?.dateTo,
    page: query?.page,
    limit: query?.limit
  };
  const qs = buildQueryString(safeQuery);
  return runNormalized(() =>
    apiClient(`/api/v1/substitution/my-classes${qs}`, { method: 'GET' })
  );
}

/**
 * GET /api/v1/substitution/my-classes/unseen-count
 */
export async function getMyUnseenSubstitutionCount() {
  return runNormalized(() =>
    apiClient('/api/v1/substitution/my-classes/unseen-count', { method: 'GET' })
  );
}

/**
 * PATCH /api/v1/substitution/my-classes/mark-seen
 */
export async function markMySubstitutionsSeen(payload = {}) {
  return runNormalized(() =>
    apiClient('/api/v1/substitution/my-classes/mark-seen', {
      method: 'PATCH',
      body: JSON.stringify(payload || {})
    })
  );
}
