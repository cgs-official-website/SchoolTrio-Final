/**
 * src/api/studentTypes.js
 *
 * Fee Master: Student Type API client (/api/v1/student-types).
 */

import { apiClient } from './client.js';
import { buildQueryString } from './queryString.js';

/**
 * @param {Object} [query={}] - { page, limit, search, sortBy, order }
 * @returns {Promise<{ success: boolean, data: Array<Object>, pagination: Object }>}
 */
export async function listStudentTypes(query = {}) {
  return apiClient(`/api/v1/student-types${buildQueryString(query)}`, { method: 'GET' });
}

/**
 * @param {Object} payload - { name }
 */
export async function createStudentType(payload = {}) {
  return apiClient('/api/v1/student-types', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

/**
 * @param {string} id - StudentType UUID
 * @param {Object} payload - { name }
 */
export async function updateStudentType(id, payload = {}) {
  return apiClient(`/api/v1/student-types/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

/**
 * @param {string} id - StudentType UUID
 */
export async function deleteStudentType(id) {
  return apiClient(`/api/v1/student-types/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export const studentTypesApi = {
  listStudentTypes,
  createStudentType,
  updateStudentType,
  deleteStudentType
};

export default studentTypesApi;