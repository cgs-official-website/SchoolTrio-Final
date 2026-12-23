import { apiClient } from './client.js';

export const listAcademicYears = () =>
  apiClient('/api/v1/academic-years', { method: 'GET' });

export const createAcademicYear = (payload) =>
  apiClient('/api/v1/academic-years', { method: 'POST', body: JSON.stringify(payload) });

export const updateAcademicYear = (id, payload) =>
  apiClient(`/api/v1/academic-years/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });

export const setCurrentAcademicYear = (id) =>
  apiClient(`/api/v1/academic-years/${id}/set-current`, { method: 'POST' });

export const closeAcademicYear = (id) =>
  apiClient(`/api/v1/academic-years/${id}/close`, { method: 'POST' });

export const reopenAcademicYear = (id) =>
  apiClient(`/api/v1/academic-years/${id}/reopen`, { method: 'POST' });