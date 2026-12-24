import { apiFetch, toArr } from './api';

function qs(params: Record<string, any> = {}): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

export const adminApi = {
  // --- School Settings & Environment Setup ---
  getSchoolSettings: () => apiFetch('/api/v1/settings/school'),
  updateSchoolSettings: (payload: any) =>
    apiFetch('/api/v1/settings/school', { method: 'PATCH', body: JSON.stringify(payload) }),
  getIntegrations: () => apiFetch('/api/v1/settings/integrations'),
  updateIntegrations: (payload: any) =>
    apiFetch('/api/v1/settings/integrations', { method: 'PATCH', body: JSON.stringify(payload) }),
  getSidebarSettings: () => apiFetch('/api/v1/settings/sidebar'),
  updateSidebarSettings: (payload: string[] | { order: string[] }) =>
    apiFetch('/api/v1/settings/sidebar', {
      method: 'PUT',
      body: JSON.stringify(Array.isArray(payload) ? { order: payload } : payload),
    }),

  // --- Students & Admissions ---
  listStudents: (params: any = { limit: 1000 }) => apiFetch(`/api/v1/students${qs(params)}`),
  createStudent: (payload: any) =>
    apiFetch('/api/v1/students', { method: 'POST', body: JSON.stringify(payload) }),
  updateStudent: (id: string, payload: any) =>
    apiFetch(`/api/v1/students/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteStudent: (id: string) =>
    apiFetch(`/api/v1/students/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkImportStudents: (students: any[]) =>
    apiFetch('/api/v1/students/bulk-import', { method: 'POST', body: JSON.stringify({ students }) }),

  // --- Classes, Sections & Categories ---
  listClasses: (params: any = { limit: 500 }) => apiFetch(`/api/v1/classes${qs(params)}`),
  createClass: (payload: any) =>
    apiFetch('/api/v1/classes', { method: 'POST', body: JSON.stringify(payload) }),
  updateClass: (id: string, payload: any) =>
    apiFetch(`/api/v1/classes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteClass: (id: string) =>
    apiFetch(`/api/v1/classes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createSection: (classId: string, payload: any) =>
    apiFetch(`/api/v1/classes/${encodeURIComponent(classId)}/sections`, { method: 'POST', body: JSON.stringify(payload) }),
  deleteSection: (classId: string, sectionId: string) =>
    apiFetch(`/api/v1/classes/${encodeURIComponent(classId)}/sections/${encodeURIComponent(sectionId)}`, { method: 'DELETE' }),
  listClassCategories: () => apiFetch('/api/v1/class-categories'),
  createClassCategory: (payload: any) =>
    apiFetch('/api/v1/class-categories', { method: 'POST', body: JSON.stringify(payload) }),
  deleteClassCategory: (id: string) =>
    apiFetch(`/api/v1/class-categories/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Subjects ---
  listSubjects: (params: any = { limit: 500 }) => apiFetch(`/api/v1/subjects${qs(params)}`),
  createSubject: (payload: any) =>
    apiFetch('/api/v1/subjects', { method: 'POST', body: JSON.stringify(payload) }),
  updateSubject: (id: string, payload: any) =>
    apiFetch(`/api/v1/subjects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteSubject: (id: string) =>
    apiFetch(`/api/v1/subjects/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Staff ---
  listStaff: (params: any = { limit: 200 }) => apiFetch(`/api/v1/staff${qs(params)}`),
  createStaff: (payload: any) =>
    apiFetch('/api/v1/staff', { method: 'POST', body: JSON.stringify(payload) }),
  updateStaff: (id: string, payload: any) =>
    apiFetch(`/api/v1/staff/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteStaff: (id: string) =>
    apiFetch(`/api/v1/staff/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  assignStaff: (id: string, payload: any) =>
    apiFetch(`/api/v1/staff/${encodeURIComponent(id)}/assignment`, { method: 'PATCH', body: JSON.stringify(payload) }),

  // --- Attendance ---
  listAttendanceSessions: (params: any = {}) => apiFetch(`/api/v1/attendance/sessions${qs(params)}`),
  getAttendanceSession: (sessionId: string) =>
    apiFetch(`/api/v1/attendance/sessions/${encodeURIComponent(sessionId)}`),
  createAttendanceSession: (payload: any) =>
    apiFetch('/api/v1/attendance/sessions', { method: 'POST', body: JSON.stringify(payload) }),
  saveAttendanceSession: (payload: any) =>
    apiFetch('/api/v1/attendance/sessions', { method: 'POST', body: JSON.stringify(payload) }),
  updateAttendanceSession: (sessionId: string, payload: any) =>
    apiFetch(`/api/v1/attendance/sessions/${encodeURIComponent(sessionId)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  getAttendanceDashboardStats: (params: any = {}) =>
    apiFetch(`/api/v1/attendance/dashboard-stats${qs(params)}`),
  listAbsenteeFlags: (params: any = {}) =>
    apiFetch(`/api/v1/attendance/absentee-flags${qs(params)}`),
  getAttendanceSettings: () => apiFetch('/api/v1/attendance/settings'),
  updateAttendanceSettings: (payload: any) =>
    apiFetch('/api/v1/attendance/settings', { method: 'PATCH', body: JSON.stringify(payload) }),

  // --- Fees & Invoices ---
  listFeePeriods: (params: any = {}) => apiFetch(`/api/v1/fee-collection-periods${qs(params)}`),
  createFeePeriod: (payload: any) =>
    apiFetch('/api/v1/fee-collection-periods', { method: 'POST', body: JSON.stringify(payload) }),
  updateFeePeriod: (id: string, payload: any) =>
    apiFetch(`/api/v1/fee-collection-periods/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteFeePeriod: (id: string) =>
    apiFetch(`/api/v1/fee-collection-periods/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listFeeStructures: (params: any = {}) => apiFetch(`/api/v1/fee-structures${qs(params)}`),
  createFeeStructure: (payload: any) =>
    apiFetch('/api/v1/fee-structures', { method: 'POST', body: JSON.stringify(payload) }),
  deleteFeeStructure: (id: string) =>
    apiFetch(`/api/v1/fee-structures/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  syncFeeStructure: (id: string) =>
    apiFetch(`/api/v1/fee-structures/${encodeURIComponent(id)}/sync`, { method: 'POST', body: JSON.stringify({}) }),
  listInvoices: (params: any = { limit: 1000 }) => apiFetch(`/api/v1/invoices${qs(params)}`),
  getInvoiceStats: (params: any = {}) => apiFetch(`/api/v1/invoices/stats${qs(params)}`),
  recordInvoicePayment: (id: string, payload: any) =>
    apiFetch(`/api/v1/invoices/${encodeURIComponent(id)}/pay`, { method: 'POST', body: JSON.stringify(payload) }),
  payInvoice: (id: string, payload: any) =>
    apiFetch(`/api/v1/invoices/${encodeURIComponent(id)}/pay`, { method: 'POST', body: JSON.stringify(payload) }),
  cancelInvoice: (id: string) =>
    apiFetch(`/api/v1/invoices/${encodeURIComponent(id)}/cancel`, { method: 'PATCH', body: JSON.stringify({}) }),

  // --- Noticeboard ---
  listNotices: (params: any = { limit: 200 }) => apiFetch(`/api/v1/notices${qs(params)}`),
  createNotice: (payload: any) =>
    apiFetch('/api/v1/notices', { method: 'POST', body: JSON.stringify(payload) }),
  updateNotice: (id: string, payload: any) =>
    apiFetch(`/api/v1/notices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteNotice: (id: string) =>
    apiFetch(`/api/v1/notices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  markNoticeViewed: (id: string) =>
    apiFetch(`/api/v1/notices/${encodeURIComponent(id)}/view`, { method: 'POST', body: JSON.stringify({}) }),

  // --- Canteen Requests ---
  listCanteenRequests: (params: any = {}) => apiFetch(`/api/v1/canteen/requests${qs(params)}`),
  updateCanteenRequestStatus: (id: string, status: string) =>
    apiFetch(`/api/v1/canteen/requests/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),

  // --- HR & Payroll ---
  listHrPayroll: (params: any = {}) => apiFetch(`/api/v1/hr-payroll${qs(params)}`),
  generatePayroll: (payload: any) =>
    apiFetch('/api/v1/hr-payroll/generate', { method: 'POST', body: JSON.stringify(payload) }),
  generateHrPayroll: (payload: any) =>
    apiFetch('/api/v1/hr-payroll/generate', { method: 'POST', body: JSON.stringify(payload) }),
  updatePayrollStatus: (id: string, payload: any) =>
    apiFetch(`/api/v1/hr-payroll/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify(payload) }),
  updatePayroll: (id: string, payload: any) =>
    apiFetch(`/api/v1/hr-payroll/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deletePayroll: (id: string) =>
    apiFetch(`/api/v1/hr-payroll/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteHrPayroll: (id: string) =>
    apiFetch(`/api/v1/hr-payroll/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getHrConfig: () => apiFetch('/api/v1/hr-payroll/config'),
  updateHrConfig: (payload: any) =>
    apiFetch('/api/v1/hr-payroll/config', { method: 'PATCH', body: JSON.stringify(payload) }),

  // --- Chat Monitor ---
  listAdminChatThreads: (params: any = {}) => apiFetch(`/api/v1/chats/admin/threads${qs(params)}`),
  listChatRooms: (params: any = {}) => apiFetch(`/api/v1/chats/rooms${qs(params)}`),
  listRoomMessages: (roomId: string, params: any = {}) =>
    apiFetch(`/api/v1/chats/rooms/${encodeURIComponent(roomId)}/messages${qs(params)}`),
  sendRoomMessage: (roomId: string, payload: any) =>
    apiFetch(`/api/v1/chats/rooms/${encodeURIComponent(roomId)}/messages`, { method: 'POST', body: JSON.stringify(payload) }),
  listChatChannels: (params: any = {}) => apiFetch(`/api/v1/chats/channels${qs(params)}`),
  createChatChannel: (payload: any) =>
    apiFetch('/api/v1/chats/channels', { method: 'POST', body: JSON.stringify(payload) }),

  // --- Timetables ---
  listTimetables: (params: any = {}) => apiFetch(`/api/v1/timetables${qs(params)}`),
  getClassTimetable: (classId: string) =>
    apiFetch(`/api/v1/timetables/classes/${encodeURIComponent(classId)}`),
  saveClassTimetable: (classId: string, payload: any) =>
    apiFetch(`/api/v1/timetables/classes/${encodeURIComponent(classId)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  getTimetableTemplate: () => apiFetch('/api/v1/timetables/template'),
  saveTimetableTemplate: (payload: any) =>
    apiFetch('/api/v1/timetables/template', { method: 'PUT', body: JSON.stringify(payload) }),
  createTimetableEntry: (payload: any) =>
    apiFetch('/api/v1/timetables', { method: 'POST', body: JSON.stringify(payload) }),
  deleteTimetableEntry: (id: string) =>
    apiFetch(`/api/v1/timetables/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Calendar ---
  listCalendarEvents: (params: any = {}) => apiFetch(`/api/v1/calendar/events${qs(params)}`),
  createCalendarEvent: (payload: any) =>
    apiFetch('/api/v1/calendar/events', { method: 'POST', body: JSON.stringify(payload) }),
  updateCalendarEvent: (id: string, payload: any) =>
    apiFetch(`/api/v1/calendar/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteCalendarEvent: (id: string) =>
    apiFetch(`/api/v1/calendar/events/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Exams, Assessments & Report Cards ---
  listExams: (params: any = {}) => apiFetch(`/api/v1/exams${qs(params)}`),
  getExamProgress: (examId: string) =>
    apiFetch(`/api/v1/exams/${encodeURIComponent(examId)}/progress`),
  createExam: (payload: any) =>
    apiFetch('/api/v1/exams', { method: 'POST', body: JSON.stringify(payload) }),
  updateExam: (id: string, payload: any) =>
    apiFetch(`/api/v1/exams/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  updateExamStatus: (id: string, status: string) =>
    apiFetch(`/api/v1/exams/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  deleteExam: (id: string) =>
    apiFetch(`/api/v1/exams/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listAssessments: (params: any = {}) => apiFetch(`/api/v1/assessments${qs(params)}`),
  listAssessmentGrades: (assessmentId: string, params: any = {}) =>
    apiFetch(`/api/v1/assessments/${encodeURIComponent(assessmentId)}/grades${qs(params)}`),
  createAssessment: (payload: any) =>
    apiFetch('/api/v1/assessments', { method: 'POST', body: JSON.stringify(payload) }),
  bulkSaveAssessmentGrades: (assessmentId: string, grades: any[]) =>
    apiFetch(`/api/v1/assessments/${encodeURIComponent(assessmentId)}/grades/bulk`, { method: 'POST', body: JSON.stringify({ grades }) }),
  previewReportCards: (payload: any) =>
    apiFetch('/api/v1/report-cards/preview', { method: 'POST', body: JSON.stringify(payload) }),
  publishReportCards: (payload: any) =>
    apiFetch('/api/v1/report-cards/publish', { method: 'POST', body: JSON.stringify(payload) }),
  getReportCardTemplate: (templateType = 'default') =>
    apiFetch(`/api/v1/report-card-templates/${encodeURIComponent(templateType)}`),
  saveReportCardTemplate: (templateType = 'default', payload: any) =>
    apiFetch(`/api/v1/report-card-templates/${encodeURIComponent(templateType)}`, { method: 'PUT', body: JSON.stringify(payload) }),

  // --- Homework ---
  listHomework: (params: any = {}) => apiFetch(`/api/v1/homework${qs(params)}`),
  getHomework: (id: string) => apiFetch(`/api/v1/homework/${encodeURIComponent(id)}`),
  createHomework: (payload: any) =>
    apiFetch('/api/v1/homework', { method: 'POST', body: JSON.stringify(payload) }),
  updateHomework: (id: string, payload: any) =>
    apiFetch(`/api/v1/homework/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteHomework: (id: string) =>
    apiFetch(`/api/v1/homework/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Library ---
  listLibraryCategories: () => apiFetch('/api/v1/library/categories'),
  createLibraryCategory: (payload: any) =>
    apiFetch('/api/v1/library/categories', { method: 'POST', body: JSON.stringify(payload) }),
  listLibraryBooks: (params: any = {}) => apiFetch(`/api/v1/library/books${qs(params)}`),
  createLibraryBook: (payload: any) =>
    apiFetch('/api/v1/library/books', { method: 'POST', body: JSON.stringify(payload) }),
  updateLibraryBook: (id: string, payload: any) =>
    apiFetch(`/api/v1/library/books/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteLibraryBook: (id: string) =>
    apiFetch(`/api/v1/library/books/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listLibraryIssues: (params: any = {}) => apiFetch(`/api/v1/library/issues${qs(params)}`),
  issueLibraryBook: (payload: any) =>
    apiFetch('/api/v1/library/issues', { method: 'POST', body: JSON.stringify(payload) }),
  returnLibraryBook: (issueId: string) =>
    apiFetch(`/api/v1/library/issues/${encodeURIComponent(issueId)}/return`, { method: 'POST', body: JSON.stringify({}) }),

  // --- Inventory & Assets ---
  listInventoryCategories: () => apiFetch('/api/v1/inventory/categories'),
  createInventoryCategory: (payload: any) =>
    apiFetch('/api/v1/inventory/categories', { method: 'POST', body: JSON.stringify(payload) }),
  updateInventoryCategory: (id: string, payload: any) =>
    apiFetch(`/api/v1/inventory/categories/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteInventoryCategory: (id: string) =>
    apiFetch(`/api/v1/inventory/categories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listInventoryItems: (params: any = {}) => apiFetch(`/api/v1/inventory/items${qs(params)}`),
  createInventoryItem: (payload: any) =>
    apiFetch('/api/v1/inventory/items', { method: 'POST', body: JSON.stringify(payload) }),
  updateInventoryItem: (id: string, payload: any) =>
    apiFetch(`/api/v1/inventory/items/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteInventoryItem: (id: string) =>
    apiFetch(`/api/v1/inventory/items/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adjustInventoryItem: (id: string, payload: any) =>
    apiFetch(`/api/v1/inventory/items/${encodeURIComponent(id)}/adjust`, { method: 'POST', body: JSON.stringify(payload) }),
  listInventoryAuditLogs: (params: any = {}) => apiFetch(`/api/v1/inventory/audit-logs${qs(params)}`),

  // --- Leave Requests ---
  listLeaves: (params: any = {}) => apiFetch(`/api/v1/leaves${qs(params)}`),
  updateLeaveStatus: (id: string, status: string, rejectionReason?: string) =>
    apiFetch(`/api/v1/leaves/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...(rejectionReason ? { rejectionReason } : {}) }),
    }),
  cancelLeave: (id: string, cancelReason: string) =>
    apiFetch(`/api/v1/leaves/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ cancelReason }),
    }),
  deleteLeave: (id: string) =>
    apiFetch(`/api/v1/leaves/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listLeaveRules: () => apiFetch('/api/v1/leaves/rules'),
  createLeaveRule: (payload: any) =>
    apiFetch('/api/v1/leaves/rules', { method: 'POST', body: JSON.stringify(payload) }),
  updateLeaveRule: (id: string, payload: any) =>
    apiFetch(`/api/v1/leaves/rules/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteLeaveRule: (id: string) =>
    apiFetch(`/api/v1/leaves/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Leads & Admissions ---
  listLeads: (params: any = {}) => apiFetch(`/api/v1/admissions/leads${qs(params)}`),
  updateLeadStatus: (id: string, status: string) =>
    apiFetch(`/api/v1/admissions/leads/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  deleteLead: (id: string) =>
    apiFetch(`/api/v1/admissions/leads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listAdmissionForms: (params: any = {}) => apiFetch(`/api/v1/admissions/forms${qs(params)}`),
  createAdmissionForm: (payload: any) =>
    apiFetch('/api/v1/admissions/forms', { method: 'POST', body: JSON.stringify(payload) }),
  updateAdmissionForm: (id: string, payload: any) =>
    apiFetch(`/api/v1/admissions/forms/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteAdmissionForm: (id: string) =>
    apiFetch(`/api/v1/admissions/forms/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listAdmissionApplications: (params: any = {}) => apiFetch(`/api/v1/admissions/applications${qs(params)}`),
  updateApplicationStatus: (id: string, status: string) =>
    apiFetch(`/api/v1/admissions/applications/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  updateAdmissionApplicationStatus: (id: string, status: string) =>
    apiFetch(`/api/v1/admissions/applications/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  enrollApplication: (id: string, payload: any = {}) =>
    apiFetch(`/api/v1/admissions/applications/${encodeURIComponent(id)}/enroll`, { method: 'POST', body: JSON.stringify(payload) }),
  enrollAdmissionApplication: (id: string, payload: any = {}) =>
    apiFetch(`/api/v1/admissions/applications/${encodeURIComponent(id)}/enroll`, { method: 'POST', body: JSON.stringify(payload) }),
  deleteApplication: (id: string) =>
    apiFetch(`/api/v1/admissions/applications/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Billing & Plan ---
  getCurrentBilling: () => apiFetch('/api/v1/billing/current'),
  listBillingPlans: () => apiFetch('/api/v1/billing/plans'),
  listPublicPlans: () => apiFetch('/api/v1/public/plans'),
  upgradeBillingPlan: (payload: any) =>
    apiFetch('/api/v1/billing/upgrade', { method: 'PATCH', body: JSON.stringify(payload) }),

  // --- Custom Modules & Form Builder ---
  listCustomModules: () => apiFetch('/api/v1/custom-modules'),
  createCustomModule: (payload: any) =>
    apiFetch('/api/v1/custom-modules', { method: 'POST', body: JSON.stringify(payload) }),
  updateCustomModule: (id: string, payload: any) =>
    apiFetch(`/api/v1/custom-modules/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteCustomModule: (id: string) =>
    apiFetch(`/api/v1/custom-modules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getFormSchema: (moduleKey: string) =>
    apiFetch(`/api/v1/custom-modules/schemas/${encodeURIComponent(moduleKey)}`),
  saveFormSchema: (moduleKey: string, payload: any) =>
    apiFetch(`/api/v1/custom-modules/schemas/${encodeURIComponent(moduleKey)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  listCustomModuleRecords: (moduleId: string, params: any = {}) =>
    apiFetch(`/api/v1/custom-modules/${encodeURIComponent(moduleId)}/records${qs(params)}`),
  createCustomModuleRecord: (moduleId: string, payload: any) =>
    apiFetch(`/api/v1/custom-modules/${encodeURIComponent(moduleId)}/records`, { method: 'POST', body: JSON.stringify(payload) }),
  deleteCustomModuleRecord: (moduleId: string, recordId: string) =>
    apiFetch(`/api/v1/custom-modules/${encodeURIComponent(moduleId)}/records/${encodeURIComponent(recordId)}`, { method: 'DELETE' }),

  // --- RBAC Roles & Permissions ---
  listRoles: () => apiFetch('/api/v1/rbac/roles'),
  listRbacRoles: () => apiFetch('/api/v1/rbac/roles'),
  createRole: (payload: any) =>
    apiFetch('/api/v1/rbac/roles', { method: 'POST', body: JSON.stringify(payload) }),
  createRbacRole: (payload: any) =>
    apiFetch('/api/v1/rbac/roles', { method: 'POST', body: JSON.stringify(payload) }),
  updateRole: (roleId: string, payload: any) =>
    apiFetch(`/api/v1/rbac/roles/${encodeURIComponent(roleId)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  updateRbacRole: (roleId: string, payload: any) =>
    apiFetch(`/api/v1/rbac/roles/${encodeURIComponent(roleId)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteRole: (roleId: string) =>
    apiFetch(`/api/v1/rbac/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' }),
  deleteRbacRole: (roleId: string) =>
    apiFetch(`/api/v1/rbac/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' }),
  getRolePermissions: (roleId: string) =>
    apiFetch(`/api/v1/rbac/roles/${encodeURIComponent(roleId)}/permissions`),
  saveRolePermissions: (roleId: string, permissions: any) =>
    apiFetch(`/api/v1/rbac/roles/${encodeURIComponent(roleId)}/permissions`, { method: 'PUT', body: JSON.stringify({ permissions }) }),
  updateRolePermissions: (roleId: string, permissions: any) =>
    apiFetch(`/api/v1/rbac/roles/${encodeURIComponent(roleId)}/permissions`, { method: 'PUT', body: JSON.stringify({ permissions }) }),

  // --- Notifications ---
  listNotifications: (params: any = {}) => apiFetch(`/api/v1/notifications${qs(params)}`),
  markNotificationRead: (id: string) =>
    apiFetch(`/api/v1/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH', body: JSON.stringify({}) }),
  markAllNotificationsRead: () =>
    apiFetch('/api/v1/notifications/read-all', { method: 'PATCH', body: JSON.stringify({}) }),

  // --- PTM Scheduler (Admin) ---
  listAdminPtms: (params: any = {}) => apiFetch(`/api/v1/ptm/teacher${qs(params)}`),
  createPtmAppointment: (payload: any) =>
    apiFetch('/api/v1/ptm', { method: 'POST', body: JSON.stringify(payload) }),
  updatePtmStatus: (id: string, payload: any) =>
    apiFetch(`/api/v1/ptm/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deletePtmAppointment: (id: string) =>
    apiFetch(`/api/v1/ptm/${encodeURIComponent(id)}/permanent`, { method: 'DELETE' }),

  // --- Zuna Central Support ---
  listZunaSupportTickets: (params: any = {}) => apiFetch(`/api/v1/zuna-support/tickets${qs(params)}`),
  createZunaSupportTicket: (payload: any) =>
    apiFetch('/api/v1/zuna-support/tickets', { method: 'POST', body: JSON.stringify(payload) }),
  getZunaSupportTicket: (id: string) =>
    apiFetch(`/api/v1/zuna-support/tickets/${encodeURIComponent(id)}`),
  addZunaSupportMessage: (id: string, message: string) =>
    apiFetch(`/api/v1/zuna-support/tickets/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify({ message }) }),

  // --- Substitution ---
  getSubstitutionSummary: (params: any = {}) => apiFetch(`/api/v1/substitution/summary${qs(params)}`),
  getSubstitutionHistory: (params: any = {}) => apiFetch(`/api/v1/substitution/history${qs(params)}`),
  getDailySubstitutions: (params: any = {}) => apiFetch(`/api/v1/substitution/daily${qs(params)}`),
};

export { toArr };
