/**
 * src/api/studentCategories.js
 *
 * Fee Master: Student Category API client (/api/v1/student-categories).
 */

import { apiClient } from './client.js';
import { buildQueryString } from './queryString.js';

/**
 * @param {Object} [query={}] - { page, limit, search, sortBy, order }
 * @returns {Promise<{ success: boolean, data: Array<Object>, pagination: Object }>}
 */
export async function listStudentCategories(query = {}) {
  return apiClient(`/api/v1/student-categories${buildQueryString(query)}`, { method: 'GET' });
}

/**
 * @param {Object} payload - { name }
 */
export async function createStudentCategory(payload = {}) {
  return apiClient('/api/v1/student-categories', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

/**
 * @param {string} id - StudentCategory UUID
 * @param {Object} payload - { name }
 */
export async function updateStudentCategory(id, payload = {}) {
  return apiClient(`/api/v1/student-categories/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

/**
 * @param {string} id - StudentCategory UUID
 */
export async function deleteStudentCategory(id) {
  return apiClient(`/api/v1/student-categories/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export const studentCategoriesApi = {
  listStudentCategories,
  createStudentCategory,
  updateStudentCategory,
  deleteStudentCategory
};

export default studentCategoriesApi;