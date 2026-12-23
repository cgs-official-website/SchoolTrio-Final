import { apiClient } from './client';

export const FEE_YEAR_STATUS_META = {
  NOT_STARTED: {
    label: 'Not Started',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
  },
  DRAFT: {
    label: 'Draft',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800/50'
  },
  AWAITING_STUDENTS: {
    label: 'Awaiting Students',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800/50'
  },
  ASSIGNMENT_PENDING: {
    label: 'Assignment Pending',
    badgeClass: 'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300 dark:border-orange-800/50'
  },
  READY_FOR_REVIEW: {
    label: 'Ready for Review',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800/50'
  },
  PUBLISHED: {
    label: 'Published',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/50 dark:text-emerald-200 dark:border-emerald-700'
  },
  CLOSED: {
    label: 'Closed (Read-Only)',
    badgeClass: 'bg-slate-200 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
  }
};

export const formatRupees = (amount) => {
  const num = Number(amount || 0);
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
};

export const feeYearSetupApi = {
  getOverview: () => apiClient('/api/v1/fee-year-setup/overview'),
  startSetup: (body) =>
    apiClient('/api/v1/fee-year-setup/start', { method: 'POST', body: JSON.stringify(body) }),

  carryForwardCategories: (body, { dryRun = false } = {}) =>
    apiClient(`/api/v1/fee-year-setup/carry-forward/categories${dryRun ? '?dryRun=true' : ''}`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),

  carryForwardStructures: (body, { dryRun = false } = {}) =>
    apiClient(`/api/v1/fee-year-setup/carry-forward/structures${dryRun ? '?dryRun=true' : ''}`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),

  listCategoryConfigs: () => apiClient('/api/v1/fee-year-setup/category-config'),
  upsertCategoryConfig: (body) =>
    apiClient('/api/v1/fee-year-setup/category-config', { method: 'POST', body: JSON.stringify(body) }),
  updateCategoryConfig: (id, body) =>
    apiClient(`/api/v1/fee-year-setup/category-config/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  listPeriodDrafts: () => apiClient('/api/v1/fee-year-setup/period-drafts'),
  createPeriodDraft: (body) =>
    apiClient('/api/v1/fee-year-setup/period-drafts', { method: 'POST', body: JSON.stringify(body) }),
  updatePeriodDraft: (id, body) =>
    apiClient(`/api/v1/fee-year-setup/period-drafts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deletePeriodDraft: (id) =>
    apiClient(`/api/v1/fee-year-setup/period-drafts/${id}`, { method: 'DELETE' }),

  listStructureDrafts: () => apiClient('/api/v1/fee-year-setup/structure-drafts'),
  createStructureDraft: (body) =>
    apiClient('/api/v1/fee-year-setup/structure-drafts', { method: 'POST', body: JSON.stringify(body) }),
  updateStructureDraft: (id, body) =>
    apiClient(`/api/v1/fee-year-setup/structure-drafts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteStructureDraft: (id) =>
    apiClient(`/api/v1/fee-year-setup/structure-drafts/${id}`, { method: 'DELETE' }),

  setNoFeeClasses: (noFeeClassIds) =>
    apiClient('/api/v1/fee-year-setup/no-fee-classes', {
      method: 'PUT',
      body: JSON.stringify({ noFeeClassIds })
    }),

  getClasses: () => apiClient('/api/v1/fee-year-setup/classes'),
  getStudents: (params = {}) => {
    const clean = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') clean.set(k, String(v));
    });
    const qs = clean.toString();
    return apiClient(`/api/v1/fee-year-setup/students${qs ? `?${qs}` : ''}`);
  },

  listConcessionPlans: () => apiClient('/api/v1/fee-year-setup/concession-plans'),
  createConcessionPlan: (body) =>
    apiClient('/api/v1/fee-year-setup/concession-plans', { method: 'POST', body: JSON.stringify(body) }),
  updateConcessionPlan: (id, body) =>
    apiClient(`/api/v1/fee-year-setup/concession-plans/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteConcessionPlan: (id) =>
    apiClient(`/api/v1/fee-year-setup/concession-plans/${id}`, { method: 'DELETE' }),

  getTransportCheck: () => apiClient('/api/v1/fee-year-setup/transport-check'),
  getReview: () => apiClient('/api/v1/fee-year-setup/review'),
  publish: () => apiClient('/api/v1/fee-year-setup/publish', { method: 'POST', body: JSON.stringify({}) }),
  unpublish: (reason) =>
    apiClient('/api/v1/fee-year-setup/unpublish', { method: 'POST', body: JSON.stringify({ reason }) })
};
