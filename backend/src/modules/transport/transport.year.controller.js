import * as svc from './transport.year.service.js';

const handler = (fn, { status = 200, message } = {}) => async (req, res, next) => {
  try {
    const schoolId = req.tenant?.schoolId;
    const actor = req.auth || req.user;
    const data = await fn({ schoolId, actor, req });
    const body = { status: 'success', data };
    if (message) body.message = message;
    res.status(status).json(body);
  } catch (err) {
    next(err);
  }
};

// Overview & lifecycle
export const getOverview = handler(({ schoolId, req }) => svc.getTransportYearOverview(schoolId, req.params.yearId, req.query));
export const startSetup = handler(
  ({ schoolId, req, actor }) => svc.startTransportYearSetup(schoolId, req.params.yearId, req.body, actor),
  { status: 201, message: 'Transport year setup started successfully' }
);
export const approveSetup = handler(
  ({ schoolId, req, actor }) => svc.approveTransportYearSetup(schoolId, req.params.yearId, actor),
  { message: 'Transport year setup approved' }
);
export const reopenSetup = handler(
  ({ schoolId, req, actor }) => svc.reopenTransportYearSetup(schoolId, req.params.yearId, req.body.reason, actor),
  { message: 'Transport year setup reopened for revision' }
);
export const cancelSetup = handler(
  ({ schoolId, req, actor }) => svc.cancelTransportYearSetup(schoolId, req.params.yearId, req.body?.reason, actor),
  { message: 'Transport year setup cancelled' }
);

// Year routes
export const listRoutes = handler(({ schoolId, req }) => svc.listYearRoutes(schoolId, req.params.yearId));
export const createRoute = handler(
  ({ schoolId, req, actor }) => svc.createYearRoute(schoolId, req.params.yearId, req.body, actor),
  { status: 201, message: 'Year route created' }
);
export const updateRoute = handler(
  ({ schoolId, req, actor }) => svc.updateYearRoute(schoolId, req.params.yearId, req.params.id, req.body, actor),
  { message: 'Year route updated' }
);
export const deleteRoute = handler(
  ({ schoolId, req, actor }) => svc.deleteYearRoute(schoolId, req.params.yearId, req.params.id, actor),
  { message: 'Year route removed' }
);

// Year stops & links
export const listStops = handler(({ schoolId, req }) => svc.listYearStops(schoolId, req.params.yearId));
export const createStop = handler(
  ({ schoolId, req, actor }) => svc.createYearStop(schoolId, req.params.yearId, req.body, actor),
  { status: 201, message: 'Year bus stop added' }
);
export const updateStop = handler(
  ({ schoolId, req, actor }) => svc.updateYearStop(schoolId, req.params.yearId, req.params.id, req.body, actor),
  { message: 'Year bus stop updated' }
);
export const deleteStop = handler(
  ({ schoolId, req, actor }) => svc.deleteYearStop(schoolId, req.params.yearId, req.params.id, actor),
  { message: 'Year bus stop deleted' }
);

export const listStopLinks = handler(({ schoolId, req }) => svc.listYearStopLinks(schoolId, req.params.yearId, req.query));
export const createStopLink = handler(
  ({ schoolId, req, actor }) => svc.createYearStopLink(schoolId, req.params.yearId, req.body, actor),
  { status: 201, message: 'Stop linked to year route' }
);
export const deleteStopLink = handler(
  ({ schoolId, req, actor }) => svc.deleteYearStopLink(schoolId, req.params.yearId, req.params.id, actor),
  { message: 'Stop link removed from year route' }
);

// Year fee drafts
export const listFeeDrafts = handler(({ schoolId, req }) => svc.listYearFeeDrafts(schoolId, req.params.yearId, req.query));
export const createFeeDraft = handler(
  ({ schoolId, req, actor }) => svc.createYearFeeDraft(schoolId, req.params.yearId, req.body, actor),
  { status: 201, message: 'Fee draft created' }
);
export const updateFeeDraft = handler(
  ({ schoolId, req, actor }) => svc.updateYearFeeDraft(schoolId, req.params.yearId, req.params.id, req.body, actor),
  { message: 'Fee draft updated' }
);
export const deleteFeeDraft = handler(
  ({ schoolId, req, actor }) => svc.deleteYearFeeDraft(schoolId, req.params.yearId, req.params.id, actor),
  { message: 'Fee draft deleted' }
);
export const confirmAllFeeDrafts = handler(
  ({ schoolId, req, actor }) => svc.confirmAllYearFeeDrafts(schoolId, req.params.yearId, actor, req.body?.dueDate),
  { message: 'All carried fee drafts confirmed' }
);

// Eligible students, non-continuing & year assignments
export const listAssignments = handler(({ schoolId, req }) => svc.listYearAssignments(schoolId, req.params.yearId));
export const listNonContinuing = handler(({ schoolId, req }) => svc.getYearNonContinuingStudents(schoolId, req.params.yearId));
export const listEligibleStudents = handler(({ schoolId, req }) => svc.listYearEligibleStudents(schoolId, req.params.yearId, req.query));
export const createAssignments = handler(
  ({ schoolId, req, actor }) => svc.createYearAssignments(schoolId, req.params.yearId, req.body, actor),
  { status: 201, message: 'Year student transport assignment(s) saved' }
);
export const updateAssignment = handler(
  ({ schoolId, req, actor }) => svc.updateYearAssignment(schoolId, req.params.yearId, req.params.id, req.body, actor),
  { message: 'Year student transport assignment updated' }
);
export const deleteAssignment = handler(
  ({ schoolId, req, actor }) => svc.deleteYearAssignment(schoolId, req.params.yearId, req.params.id, actor),
  { message: 'Proposed assignment deleted' }
);
export const approveAssignments = handler(
  ({ schoolId, req, actor }) =>
    svc.decideYearAssignments(schoolId, req.params.yearId, req.body.assignmentIds, 'APPROVED', req.body.notes ?? null, actor),
  { message: 'Selected student transport assignments approved' }
);
export const rejectAssignments = handler(
  ({ schoolId, req, actor }) =>
    svc.decideYearAssignments(schoolId, req.params.yearId, req.body.assignmentIds, 'REJECTED', req.body.notes ?? null, actor),
  { message: 'Selected student transport assignments rejected' }
);
export const refreshProposals = handler(
  ({ schoolId, req, actor }) => svc.refreshTransportYearProposals(schoolId, req.params.yearId, actor),
  { message: 'Eligible transport proposals refreshed' }
);

// Billing generation & legacy NULL stamping
export const generateInvoices = handler(
  ({ schoolId, req, actor }) => svc.generateTransportInvoicesForYear(schoolId, req.params.yearId, actor),
  { message: 'Transport invoices generated for active year' }
);
export const stampLegacyYears = handler(
  ({ schoolId, actor }) => svc.stampLegacyTransportYears(schoolId, actor),
  { message: 'Legacy NULL-year transport invoices stamped where unambiguous' }
);
