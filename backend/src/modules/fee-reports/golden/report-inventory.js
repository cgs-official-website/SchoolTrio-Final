import {
  DAILY_COLLECTION_SORT_FIELDS
} from '../fee-report.schemas.js';
import {
  CONCESSION_REPORT_SORT_FIELDS
} from '../concession-report.schemas.js';
import {
  STUDENT_CONCESSION_SORT_FIELDS
} from '../concession-student.schemas.js';
import {
  CATEGORY_CANCELLATION_SORT_FIELDS,
  INVOICE_CANCELLATION_SORT_FIELDS
} from '../cancellation-report.schemas.js';

/**
 * Complete Phase 0 Inventory of every Fees & Payments -> Reports backend route,
 * accepted query/path parameters, and frontend tabs/exports it feeds.
 */
export const REPORT_ENDPOINT_INVENTORY = [
  {
    id: 'day-report',
    method: 'GET',
    path: '/api/v1/fee-reports/day',
    tab: 'Daily Collection -> Day Dashboard Report',
    queryType: 'Invoice-based (cash book)',
    params: ['date'],
    sortFields: [],
    feedsExports: ['CSV / Print summary of payment modes, categories, classes']
  },
  {
    id: 'daily-collection',
    method: 'GET',
    path: '/api/v1/fee-reports/daily-collection',
    tab: 'Daily Collection -> Daily Collection',
    queryType: 'Invoice-based (cash book)',
    params: ['date', 'page', 'limit', 'search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'paymentMode', 'sortBy', 'order'],
    sortFields: DAILY_COLLECTION_SORT_FIELDS,
    feedsExports: ['CSV / Print table export']
  },
  {
    id: 'daily-collection-summary',
    method: 'GET',
    path: '/api/v1/fee-reports/daily-collection/summary',
    tab: 'Daily Collection -> Daily Collection (totals & payment mode options)',
    queryType: 'Invoice-based (cash book)',
    params: ['date', 'search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'paymentMode'],
    sortFields: [],
    feedsExports: ['Report footer & header totals']
  },
  {
    id: 'student-ledger',
    method: 'GET',
    path: '/api/v1/fee-reports/ledger/:studentId',
    tab: 'Daily Collection -> Ledger',
    queryType: 'Invoice-based (ledger)',
    params: ['studentId', 'asOn'],
    sortFields: [],
    feedsExports: ['Ledger PDF & Print']
  },
  {
    id: 'fee-analysis',
    method: 'GET',
    path: '/api/v1/fee-reports/analysis',
    tab: 'Fee Analysis (Dashboard, Consolidated, Category Wise, Collection & Defaulters)',
    queryType: 'Invoice-based',
    params: [],
    sortFields: [],
    feedsExports: ['CSV / Print / PDF tables & charts in FeeAnalysisTab']
  },
  {
    id: 'concessions',
    method: 'GET',
    path: '/api/v1/fee-reports/concessions',
    tab: 'Concession & Cancellation -> Concession Report',
    queryType: 'Invoice-based (FeeConcession -> Invoice)',
    params: ['page', 'limit', 'search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'concessionCategoryId', 'fromDate', 'toDate', 'dueFrom', 'dueTo', 'sortBy', 'order'],
    sortFields: CONCESSION_REPORT_SORT_FIELDS,
    feedsExports: ['CSV / Print table export']
  },
  {
    id: 'concessions-summary',
    method: 'GET',
    path: '/api/v1/fee-reports/concessions/summary',
    tab: 'Concession & Cancellation -> Concession Report (totals)',
    queryType: 'Invoice-based (FeeConcession -> Invoice)',
    params: ['search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'concessionCategoryId', 'fromDate', 'toDate', 'dueFrom', 'dueTo'],
    sortFields: [],
    feedsExports: ['Summary count & total amount']
  },
  {
    id: 'concessions-students',
    method: 'GET',
    path: '/api/v1/fee-reports/concessions/students',
    tab: 'Concession & Cancellation -> Student Wise Concession Report',
    queryType: 'Invoice-based (FeeConcession -> Invoice)',
    params: ['page', 'limit', 'search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'concessionCategoryId', 'fromDate', 'toDate', 'sortBy', 'order'],
    sortFields: STUDENT_CONCESSION_SORT_FIELDS,
    feedsExports: ['CSV / Print table export']
  },
  {
    id: 'concessions-students-summary',
    method: 'GET',
    path: '/api/v1/fee-reports/concessions/students/summary',
    tab: 'Concession & Cancellation -> Student Wise Concession Report (totals)',
    queryType: 'Invoice-based (FeeConcession -> Invoice)',
    params: ['search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'concessionCategoryId', 'fromDate', 'toDate'],
    sortFields: [],
    feedsExports: ['Summary count & total amount']
  },
  {
    id: 'concessions-consolidated',
    method: 'GET',
    path: '/api/v1/fee-reports/concessions/consolidated',
    tab: 'Concession & Cancellation -> Consolidated Concession Report',
    queryType: 'Invoice-based (FeeConcession + Invoice)',
    params: ['page', 'limit', 'search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'concessionCategoryId', 'fromDate', 'toDate', 'sortBy', 'order'],
    sortFields: STUDENT_CONCESSION_SORT_FIELDS,
    feedsExports: ['CSV / Print matrix export']
  },
  {
    id: 'concessions-consolidated-summary',
    method: 'GET',
    path: '/api/v1/fee-reports/concessions/consolidated/summary',
    tab: 'Concession & Cancellation -> Consolidated Concession Report (totals)',
    queryType: 'Invoice-based (FeeConcession -> Invoice)',
    params: ['search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'concessionCategoryId', 'fromDate', 'toDate'],
    sortFields: [],
    feedsExports: ['Summary count & total amount']
  },
  {
    id: 'cancellations-invoices',
    method: 'GET',
    path: '/api/v1/fee-reports/cancellations/invoices',
    tab: 'Concession & Cancellation -> Cancellation Report (Receipt-wise)',
    queryType: 'Invoice-based (FeeCancellation -> Invoice)',
    params: ['page', 'limit', 'search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'paymentMode', 'fromDate', 'toDate', 'sortBy', 'order'],
    sortFields: INVOICE_CANCELLATION_SORT_FIELDS,
    feedsExports: ['CSV / Print table export']
  },
  {
    id: 'cancellations-invoices-summary',
    method: 'GET',
    path: '/api/v1/fee-reports/cancellations/invoices/summary',
    tab: 'Concession & Cancellation -> Cancellation Report (Receipt-wise totals & pay modes)',
    queryType: 'Invoice-based (FeeCancellation -> Invoice)',
    params: ['search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'paymentMode', 'fromDate', 'toDate'],
    sortFields: [],
    feedsExports: ['Summary count, amount & paymentMode dropdown']
  },
  {
    id: 'cancellations-categories',
    method: 'GET',
    path: '/api/v1/fee-reports/cancellations/categories',
    tab: 'Concession & Cancellation -> Cancellation Report (Category-wise)',
    queryType: 'Invoice-based (FeeCancellation -> Invoice)',
    params: ['page', 'limit', 'search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'paymentMode', 'fromDate', 'toDate', 'sortBy', 'order'],
    sortFields: CATEGORY_CANCELLATION_SORT_FIELDS,
    feedsExports: ['CSV / Print table export']
  },
  {
    id: 'cancellations-categories-summary',
    method: 'GET',
    path: '/api/v1/fee-reports/cancellations/categories/summary',
    tab: 'Concession & Cancellation -> Cancellation Report (Category-wise totals)',
    queryType: 'Invoice-based (FeeCancellation -> Invoice)',
    params: ['search', 'classId', 'sectionId', 'studentId', 'feeCategoryId', 'paymentMode', 'fromDate', 'toDate'],
    sortFields: [],
    feedsExports: ['Summary count & amount']
  },
  {
    id: 'transport-students',
    method: 'GET',
    path: '/api/v1/transport/reports/students',
    tab: 'Transport Report -> Dashboard, Bus Fee Report, Bus Summary',
    queryType: 'Invoice-based (Transport Invoice)',
    params: [],
    sortFields: [],
    feedsExports: ['CSV / Print Bus Fee Report, Bus Summary']
  },
  {
    id: 'transport-payments',
    method: 'GET',
    path: '/api/v1/transport/reports/payments',
    tab: 'Transport Report -> Dashboard, Bus Fee Collection, Route Wise Collection, Payment Report',
    queryType: 'Invoice-based (cash book / Transport Invoice)',
    params: ['from', 'to'],
    sortFields: [],
    feedsExports: ['CSV / Print Bus Fee Collection, Route Wise Collection']
  },
  {
    id: 'invoices-list',
    method: 'GET',
    path: '/api/v1/invoices',
    tab: 'Student & Category Wise (all 11 sub-reports via useAllInvoices)',
    queryType: 'Invoice-based (Invoice + FeeStructure fallback)',
    params: ['page', 'limit', 'classId', 'studentId', 'feeStructureId', 'collectionPeriodId', 'status', 'overdue', 'search', 'order'],
    sortFields: [],
    feedsExports: ['CSV / Print exports across all 11 Student & Category Wise reports']
  }
];

/**
 * Frontend-to-backend endpoint map extracted from frontend/src/pages/Admin/FeeReports/** & reportUtils.js.
 */
export const FRONTEND_REPORT_API_MAP = {
  getDayReport: 'day-report',
  getDailyCollection: 'daily-collection',
  getDailyCollectionSummary: 'daily-collection-summary',
  getStudentLedger: 'student-ledger',
  getFeeAnalysisRows: 'fee-analysis',
  getConcessionReport: 'concessions',
  getConcessionReportSummary: 'concessions-summary',
  getStudentConcessionReport: 'concessions-students',
  getStudentConcessionSummary: 'concessions-students-summary',
  getConsolidatedConcessionReport: 'concessions-consolidated',
  getConsolidatedConcessionSummary: 'concessions-consolidated-summary',
  getInvoiceCancellationReport: 'cancellations-invoices',
  getInvoiceCancellationSummary: 'cancellations-invoices-summary',
  getCategoryCancellationReport: 'cancellations-categories',
  getCategoryCancellationSummary: 'cancellations-categories-summary',
  getTransportReportStudents: 'transport-students',
  getTransportReportPayments: 'transport-payments',
  listInvoices: 'invoices-list'
};

/**
 * Complete inventory of every repository / service function in Reports touching
 * Invoice, FeeConcession, FeeCancellation, FeeDeletion, or FeeStructure.
 */
export const REPORT_REPOSITORY_INVENTORY = [
  { file: 'fee-reports/fee-report.repository.js', fn: 'findPaidInvoicesBetween', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' },
  { file: 'fee-reports/fee-report.repository.js', fn: 'findInvoicesForLedger', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' },
  { file: 'fee-reports/fee-report.repository.js', fn: 'findDailyCollection', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' },
  { file: 'fee-reports/fee-report.repository.js', fn: 'findDailyTotals', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' },
  { file: 'fee-reports/fee-report.repository.js', fn: 'findDailyPaymentModes', models: ['Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/fee-report.service.js', fn: 'getFeeAnalysisReport', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' },
  { file: 'fee-reports/fee-report-projected.repository.js', fn: 'findProjectedAnalysisStructures', models: ['FeeStructure'], family: 'Structure-based' },
  { file: 'fee-reports/concession-report.repository.js', fn: 'buildWhere', models: ['FeeConcession', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/concession-report.repository.js', fn: 'findConcessionReport', models: ['FeeConcession', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/concession-report.repository.js', fn: 'findConcessionTotals', models: ['FeeConcession', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/concession-student.repository.js', fn: 'findConcessionGroups', models: ['FeeConcession', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/concession-student.repository.js', fn: 'findConcessionsForStudents', models: ['FeeConcession', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/concession-student.repository.js', fn: 'findInvoicesForStudents', models: ['Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/cancellation-report.repository.js', fn: 'buildWhere', models: ['FeeCancellation', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/cancellation-report.repository.js', fn: 'findCancellationPage', models: ['FeeCancellation', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/cancellation-report.repository.js', fn: 'findCancellationTotals', models: ['FeeCancellation', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/cancellation-report.repository.js', fn: 'findAllCancellations', models: ['FeeCancellation', 'Invoice'], family: 'Invoice-based' },
  { file: 'fee-reports/cancellation-report.repository.js', fn: 'findCancellationPaymentModes', models: ['FeeCancellation'], family: 'Invoice-based' },
  { file: 'fee-reports/cancellation-report.repository.js', fn: 'findWrittenOffReport', models: ['FeeWriteOff', 'Invoice'], family: 'Invoice-based' },
  { file: 'transport/transport.report.service.js', fn: 'getTransportStudentReport', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' },
  { file: 'transport/transport.report.service.js', fn: 'getTransportPaymentReport', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' },
  { file: 'invoices/invoice.repository.js', fn: 'findInvoices', models: ['Invoice', 'FeeConcession'], family: 'Invoice-based' }
];
