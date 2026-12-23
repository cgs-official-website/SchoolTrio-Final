import { apiClient } from './client.js';

export const DAY_NAMES = Object.freeze([
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
]);

export const DAY_OF_WEEK_MAP = Object.freeze({
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6
});

const ALLOWED_QUERY_KEYS = ['classId', 'teacherId', 'subjectId', 'sectionId', 'dayOfWeek', 'date', 'needsReview', 'includeYearMeta'];

/**
 * Normalizes day string or number into 1..6 (Monday..Saturday).
 * Returns null for Sunday (7) or any invalid day.
 *
 * @param {string|number} val
 * @returns {number|null}
 */
export function normalizeDayOfWeek(val) {
  if (typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= 6) {
    return val;
  }
  if (typeof val === 'string') {
    const parsed = parseInt(val, 10);
    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 6) {
      return parsed;
    }
    const titleCase = val.charAt(0).toUpperCase() + val.slice(1).toLowerCase();
    if (DAY_OF_WEEK_MAP[titleCase]) {
      return DAY_OF_WEEK_MAP[titleCase];
    }
  }
  return null;
}

/**
 * Builds a clean query string from strictly allowlisted parameters.
 *
 * @param {Object} [params={}] - Key-value map of query parameters
 * @returns {string} Formatted query string or empty string
 */
function buildQueryString(params = {}) {
  if (!params || typeof params !== 'object') return '';
  const searchParams = new URLSearchParams();
  for (const key of ALLOWED_QUERY_KEYS) {
    let value = params[key];
    if (key === 'dayOfWeek' && value !== undefined && value !== null && value !== '') {
      const normalizedDay = normalizeDayOfWeek(value);
      if (normalizedDay !== null) {
        searchParams.append(key, String(normalizedDay));
      }
      continue;
    }
    if (value !== undefined && value !== null && value !== '') {
      searchParams.append(key, String(value));
    }
  }
  const qs = searchParams.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Lists timetable periods matching query filters.
 * Calls GET /api/v1/timetables.
 *
 * @param {Object} [query={}] - Optional filters ({ classId, teacherId, subjectId, sectionId, dayOfWeek })
 * @returns {Promise<{ status: string, data: Array<Object> }>}
 */
export async function listTimetables(query = {}) {
  const qs = buildQueryString(query);
  return apiClient(`/api/v1/timetables${qs}`, {
    method: 'GET'
  });
}

/**
 * Retrieves the structured weekly timetable for a specific class (optionally one section).
 * Calls GET /api/v1/timetables/classes/:classId[?sectionId=...].
 *
 * Each section of a class has its own timetable, so pass `sectionId` to load e.g. V-B
 * instead of a merged view of V-A and V-B.
 *
 * @param {string} classId - Class UUID
 * @param {Object} [options]
 * @param {string|null} [options.sectionId] - Section UUID
 * @returns {Promise<{ status: string, data: Object }>}
 */
export async function getClassTimetable(classId, options = {}) {
  if (!classId) {
    throw new Error('Class ID is required to fetch class timetable');
  }
  const searchParams = new URLSearchParams();
  if (options?.sectionId) {
    searchParams.append('sectionId', String(options.sectionId));
  }
  if (options?.date) {
    searchParams.append('date', String(options.date));
  }
  if (options?.includeYearMeta) {
    searchParams.append('includeYearMeta', '1');
  }
  const qsStr = searchParams.toString();
  const qs = qsStr ? `?${qsStr}` : '';
  return apiClient(`/api/v1/timetables/classes/${encodeURIComponent(classId)}${qs}`, {
    method: 'GET'
  });
}

/**
 * Atomically replaces the weekly timetable of a class.
 * Calls PUT /api/v1/timetables/classes/:classId.
 *
 * When `payload.sectionId` is set, ONLY that section's timetable is replaced.
 *
 * @param {string} classId - Class UUID
 * @param {Object} payload - { sectionId?: string, schedule: { Monday: [...] }, customData?: {} }
 * @returns {Promise<{ status: string, message: string, data: Object }>}
 */
export async function replaceClassTimetable(classId, payload = {}) {
  if (!classId) {
    throw new Error('Class ID is required to update class timetable');
  }
  return apiClient(`/api/v1/timetables/classes/${encodeURIComponent(classId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

/**
 * Creates a single timetable period.
 * Calls POST /api/v1/timetables.
 *
 * @param {Object} payload - { classId, sectionId, subjectId, teacherId, dayOfWeek, periodNumber, startTime, endTime, roomNumber }
 * @returns {Promise<{ status: string, message: string, data: Object }>}
 */
export async function createTimetablePeriod(payload = {}) {
  return apiClient('/api/v1/timetables', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

/**
 * Updates a single timetable period.
 * Calls PATCH /api/v1/timetables/:id.
 *
 * @param {string} id - Timetable Period UUID
 * @param {Object} payload - Partial period fields
 * @returns {Promise<{ status: string, message: string, data: Object }>}
 */
export async function updateTimetablePeriod(id, payload = {}) {
  if (!id) {
    throw new Error('Timetable Period ID is required for update');
  }
  return apiClient(`/api/v1/timetables/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

/**
 * Deletes a single timetable period.
 * Calls DELETE /api/v1/timetables/:id.
 *
 * @param {string} id - Timetable Period UUID
 * @returns {Promise<{ status: string, message: string, data: { id: string } }>}
 */
export async function deleteTimetablePeriod(id) {
  if (!id) {
    throw new Error('Timetable Period ID is required for deletion');
  }
  return apiClient(`/api/v1/timetables/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
}

/**
 * Retrieves the authenticated teacher's subject schedule and class teacher schedule.
 * Calls GET /api/v1/timetables/my-schedule.
 *
 * @returns {Promise<{ status: string, data: Object }>}
 */
export async function getMyTimetable(options = {}) {
  const qs = options?.date ? `?date=${encodeURIComponent(String(options.date))}` : '';
  return apiClient(`/api/v1/timetables/my-schedule${qs}`, {
    method: 'GET'
  });
}

/**
 * Gets the school-wide period template (bell schedule), or null if not set up.
 * Calls GET /api/v1/timetables/template.
 */
export async function getTimetableTemplate() {
  return apiClient('/api/v1/timetables/template', { method: 'GET' });
}

/**
 * Saves the school-wide period template.
 * Calls PUT /api/v1/timetables/template.
 *
 * @param {Object} payload - { name?: string, slots: [{ id?, slotType, label, startTime, endTime }] }
 */
export async function saveTimetableTemplate(payload = {}) {
  return apiClient('/api/v1/timetables/template', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export const TIMETABLE_YEAR_STATUS_META = Object.freeze({
  NOT_STARTED: {
    label: 'Not Started',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
  },
  DRAFT: {
    label: 'Draft',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800/50'
  },
  PUBLISHED: {
    label: 'Published',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/50 dark:text-emerald-200 dark:border-emerald-700'
  },
  CLOSED: {
    label: 'Closed (Read-Only)',
    badgeClass: 'bg-slate-200 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
  }
});

export const timetableYearSetupApi = {
  getOverview: (params = {}) => {
    const clean = new URLSearchParams();
    if (params.sourceYearId) clean.set('sourceYearId', String(params.sourceYearId));
    const qs = clean.toString();
    return apiClient(`/api/v1/timetable-year-setup/overview${qs ? `?${qs}` : ''}`, { method: 'GET' });
  },
  startSetup: (body = {}) =>
    apiClient('/api/v1/timetable-year-setup/start', { method: 'POST', body: JSON.stringify(body) }),
  getTemplate: () => apiClient('/api/v1/timetable-year-setup/template', { method: 'GET' }),
  saveTemplate: (body) =>
    apiClient('/api/v1/timetable-year-setup/template', { method: 'PUT', body: JSON.stringify(body) }),
  copyTemplate: (body, { dryRun = false } = {}) =>
    apiClient(`/api/v1/timetable-year-setup/template/copy${dryRun ? '?dryRun=true' : ''}`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  carryForward: (body, { dryRun = false } = {}) =>
    apiClient(`/api/v1/timetable-year-setup/carry-forward${dryRun ? '?dryRun=true' : ''}`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  toggleNoTimetableClass: (classId, noTimetable) =>
    apiClient(`/api/v1/timetable-year-setup/classes/${encodeURIComponent(classId)}/no-timetable`, {
      method: 'PUT',
      body: JSON.stringify({ noTimetable: Boolean(noTimetable) })
    }),
  getReview: () => apiClient('/api/v1/timetable-year-setup/review', { method: 'GET' }),
  publish: (body = {}) =>
    apiClient('/api/v1/timetable-year-setup/publish', { method: 'POST', body: JSON.stringify(body || {}) }),
  unpublish: (body = {}) =>
    apiClient('/api/v1/timetable-year-setup/unpublish', { method: 'POST', body: JSON.stringify(body || {}) })
};