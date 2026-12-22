import {
  listRoutes,
  createRoute,
  updateRoute,
  deleteRoute,
  unassignStudentFromRoute,
  listBusStops,
  createBusStop,
  updateBusStop,
  deleteBusStop,
  listBusFees,
  createBusFee,
  updateBusFee,
  deleteBusFee,
  listTransportAssignments,
  createStudentMappings,
  updateStudentMapping,
  deleteStudentMapping,
  listYearRoutes,
  createYearRoute,
  updateYearRoute,
  deleteYearRoute,
  listYearStops,
  createYearStop,
  updateYearStop,
  deleteYearStop,
  listYearFeeDrafts,
  createYearFeeDraft,
  updateYearFeeDraft,
  deleteYearFeeDraft,
  confirmAllYearFeeDrafts,
  listYearAssignments,
  listYearNonContinuing,
  listYearStudents,
  createYearAssignments,
  updateYearAssignment,
  deleteYearAssignment,
  approveYearAssignments,
  rejectYearAssignments,
  refreshYearProposals
} from '../../../api/transport';

/**
 * Creates a unified transport data-source adapter with two modes:
 * - mode: 'live' -> uses current-year live endpoints unchanged
 * - mode: 'year' -> routes reads & mutations to explicit `/transport/year/:yearId/*` endpoints
 */
export function createTransportDataAdapter({ mode = 'live', yearId = null } = {}) {
  const isYearMode = mode === 'year' && Boolean(yearId);

  if (!isYearMode) {
    return {
      mode: 'live',
      isYearMode: false,
      yearId: null,
      listRoutes: () => listRoutes(),
      createRoute: (payload) => createRoute(payload),
      updateRoute: (id, payload) => updateRoute(id, payload),
      deleteRoute: (id) => deleteRoute(id),
      unassignRouteStudent: (routeId, payload) => unassignStudentFromRoute(routeId, payload),
      listStops: () => listBusStops(),
      createStop: (payload) => createBusStop(payload),
      updateStop: (id, payload) => updateBusStop(id, payload),
      deleteStop: (id) => deleteBusStop(id),
      listFees: () => listBusFees(),
      createFee: (payload) => createBusFee(payload),
      updateFee: (id, payload) => updateBusFee(id, payload),
      deleteFee: (id) => deleteBusFee(id),
      confirmAllFees: null,
      listAssignments: () => listTransportAssignments(),
      listNonContinuing: null,
      listEligibleStudents: null,
      createAssignments: (payload) => createStudentMappings(payload),
      updateAssignment: (id, payload) => updateStudentMapping(id, payload),
      deleteAssignment: (id) => deleteStudentMapping(id),
      approveAssignments: null,
      rejectAssignments: null,
      refreshProposals: null
    };
  }

  return {
    mode: 'year',
    isYearMode: true,
    yearId,
    listRoutes: () => listYearRoutes(yearId),
    createRoute: (payload) => createYearRoute(yearId, payload),
    updateRoute: (id, payload) => updateYearRoute(yearId, id, payload),
    deleteRoute: (id) => deleteYearRoute(yearId, id),
    unassignRouteStudent: (_routeId, payload) => deleteYearAssignment(yearId, payload.assignmentId || payload.studentId),
    listStops: () => listYearStops(yearId),
    createStop: (payload) => createYearStop(yearId, payload),
    updateStop: (id, payload) => updateYearStop(yearId, id, payload),
    deleteStop: (id) => deleteYearStop(yearId, id),
    listFees: () => listYearFeeDrafts(yearId),
    createFee: (payload) => createYearFeeDraft(yearId, payload),
    updateFee: (id, payload) => updateYearFeeDraft(yearId, id, payload),
    deleteFee: (id) => deleteYearFeeDraft(yearId, id),
    confirmAllFees: (dueDate) => confirmAllYearFeeDrafts(yearId, dueDate),
    listAssignments: () => listYearAssignments(yearId),
    listNonContinuing: () => listYearNonContinuing(yearId),
    listEligibleStudents: (params) => listYearStudents(yearId, params),
    createAssignments: (payload) => createYearAssignments(yearId, payload),
    updateAssignment: (id, payload) => updateYearAssignment(yearId, id, payload),
    deleteAssignment: (id) => deleteYearAssignment(yearId, id),
    approveAssignments: (ids, notes) => approveYearAssignments(yearId, ids, notes),
    rejectAssignments: (ids, notes) => rejectYearAssignments(yearId, ids, notes),
    refreshProposals: () => refreshYearProposals(yearId)
  };
}
