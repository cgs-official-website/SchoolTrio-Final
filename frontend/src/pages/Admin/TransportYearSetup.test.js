import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const mockApiClient = vi.hoisted(() => vi.fn().mockResolvedValue({ status: 'success', data: {} }));

vi.mock('../../api/client', () => ({
  apiClient: mockApiClient
}));

import * as transportApi from '../../api/transport';
import { createTransportDataAdapter } from './transport/transportDataAdapter';

const readSource = (relativePath) =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');

describe('Transport Same-Flow Academic-Year Adapter, API & UI Contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends explicit selected yearId on all Transport academic-year endpoints including stops, confirm-all, assignments GET, and non-continuing', async () => {
    const yearId = '99999999-9999-4999-8999-999999999992';
    const srcId = '99999999-9999-4999-8999-999999999991';

    await transportApi.getTransportYearOverview(yearId, { sourceYearId: srcId });
    expect(mockApiClient).toHaveBeenCalledWith(
      `/api/v1/transport/year/${yearId}/overview?sourceYearId=${srcId}`,
      { method: 'GET' }
    );

    await transportApi.startTransportYearSetup(yearId, { sourceYearId: srcId });
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/start`, {
      method: 'POST',
      body: JSON.stringify({ sourceYearId: srcId })
    });

    await transportApi.listYearRoutes(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/routes`, { method: 'GET' });

    await transportApi.listYearStops(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/stops`, { method: 'GET' });

    await transportApi.createYearStop(yearId, { stopName: 'West Gate', routeIds: ['r1'] });
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/stops`, {
      method: 'POST',
      body: JSON.stringify({ stopName: 'West Gate', routeIds: ['r1'] })
    });

    await transportApi.listYearStopLinks(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/stop-links`, { method: 'GET' });

    await transportApi.listYearFeeDrafts(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/fee-drafts`, { method: 'GET' });

    await transportApi.confirmAllYearFeeDrafts(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/fee-drafts/confirm-all`, {
      method: 'POST'
    });

    await transportApi.listYearAssignments(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/assignments`, { method: 'GET' });

    await transportApi.listYearNonContinuing(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/non-continuing`, { method: 'GET' });

    await transportApi.listYearStudents(yearId, { classId: 'c1', assignmentStatus: 'PROPOSED' });
    expect(mockApiClient).toHaveBeenCalledWith(
      `/api/v1/transport/year/${yearId}/students?classId=c1&assignmentStatus=PROPOSED`,
      { method: 'GET' }
    );

    await transportApi.approveYearAssignments(yearId, ['a1', 'a2']);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/assignments/approve`, {
      method: 'POST',
      body: JSON.stringify({ assignmentIds: ['a1', 'a2'] })
    });

    await transportApi.approveTransportYearSetup(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/approve`, { method: 'POST' });

    await transportApi.reopenTransportYearSetup(yearId, 'Adjust bus stop');
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/reopen`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Adjust bus stop' })
    });

    await transportApi.cancelTransportYearSetup(yearId, 'Reset');
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Reset' })
    });

    await transportApi.generateTransportYearInvoices(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/generate-invoices`, { method: 'POST' });

    await transportApi.refreshYearProposals(yearId);
    expect(mockApiClient).toHaveBeenCalledWith(`/api/v1/transport/year/${yearId}/assignments/refresh-proposals`, { method: 'POST' });
  });

  it('transportDataAdapter isolates live endpoints from year(yearId) endpoints cleanly', async () => {
    const live = createTransportDataAdapter({ mode: 'live' });
    expect(live.isYearMode).toBe(false);
    expect(live.confirmAllFees).toBeNull();
    expect(live.listNonContinuing).toBeNull();

    await live.listRoutes();
    expect(mockApiClient).toHaveBeenLastCalledWith('/api/v1/transport/routes', { method: 'GET' });
    await live.listStops();
    expect(mockApiClient).toHaveBeenLastCalledWith('/api/v1/transport/bus-stops', { method: 'GET' });
    await live.listFees();
    expect(mockApiClient).toHaveBeenLastCalledWith('/api/v1/transport/fees', { method: 'GET' });
    await live.listAssignments();
    expect(mockApiClient).toHaveBeenLastCalledWith('/api/v1/transport/assignments', { method: 'GET' });

    const yearId = '99999999-9999-4999-8999-999999999992';
    const yr = createTransportDataAdapter({ mode: 'year', yearId });
    expect(yr.isYearMode).toBe(true);
    expect(typeof yr.confirmAllFees).toBe('function');
    expect(typeof yr.listNonContinuing).toBe('function');

    await yr.listRoutes();
    expect(mockApiClient).toHaveBeenLastCalledWith(`/api/v1/transport/year/${yearId}/routes`, { method: 'GET' });
    await yr.listStops();
    expect(mockApiClient).toHaveBeenLastCalledWith(`/api/v1/transport/year/${yearId}/stops`, { method: 'GET' });
    await yr.listFees();
    expect(mockApiClient).toHaveBeenLastCalledWith(`/api/v1/transport/year/${yearId}/fee-drafts`, { method: 'GET' });
    await yr.listAssignments();
    expect(mockApiClient).toHaveBeenLastCalledWith(`/api/v1/transport/year/${yearId}/assignments`, { method: 'GET' });
  });

  it('uses the same 5 tabs in both current and upcoming years without separate TransportWorkflow or Shared Fleet tabs', () => {
    const pageSrc = readSource('src/pages/Admin/TransportManagement.jsx');
    const wfPath = path.resolve(process.cwd(), 'src/pages/Admin/transport/TransportYearWorkflow.jsx');

    expect(fs.existsSync(wfPath)).toBe(false);
    expect(pageSrc).not.toContain('TransportYearWorkflow');
    expect(pageSrc).not.toContain('Shared Fleet Vehicles');
    expect(pageSrc).not.toContain('1. Routes & Vehicles');

    // Uses dual-mode adapter
    expect(pageSrc).toContain('createTransportDataAdapter');
    expect(pageSrc).toContain('isCurrentYearView');

    // Exact 5 tabs
    expect(pageSrc).toContain('<span>Bus Route</span>');
    expect(pageSrc).toContain('<span>Bus Stop</span>');
    expect(pageSrc).toContain('<span>Bus Fee Entry</span>');
    expect(pageSrc).toContain('<span>Manage Transport Students</span>');
    expect(pageSrc).toContain('<span>Vehicle</span>');

    // Start Screen card rules: conditional Copy data from selector, real preview counts, error display, Start setup button
    expect(pageSrc).toContain('Set up transport for');
    expect(pageSrc).toContain('sourceYears?.length || 0) > 1');
    expect(pageSrc).toContain('Copy data from');
    expect(pageSrc).toContain('Start setup');
    expect(pageSrc).toContain('startError');

    // Slim status bar & Approve Blockers modal with jump link
    expect(pageSrc).toContain('Approve setup');
    expect(pageSrc).toContain('Reopen');
    expect(pageSrc).toContain('Cancel setup');
    expect(pageSrc).toContain('Generate invoices');
    expect(pageSrc).toContain('Go to item');
    expect(pageSrc).toContain('setHighlightRowId');

    // Read-only gating & year-switch cleanup & shared vehicle safety
    expect(pageSrc).toContain('isYearReadOnly');
    expect(pageSrc).toContain('!adapter.isYearMode && savedVehicleId');
    expect(pageSrc).toContain('Vehicles are shared across all academic years');
    expect(pageSrc).toContain("setRouteSearch('')");
    expect(pageSrc).toContain('setMappingPreset(null)');
    expect(pageSrc).toContain('setYearOverview(null)');
    expect(pageSrc).toContain('setRoutes([])');
    expect(pageSrc).toContain('setAssignmentRows([])');
  });

  it('keeps shared tabs working cleanly in live and year modes without dummy data', () => {
    const stopSrc = readSource('src/pages/Admin/transport/BusStopTab.jsx');
    const feeSrc = readSource('src/pages/Admin/transport/BusFeeTab.jsx');
    const mapSrc = readSource('src/pages/Admin/transport/StudentMappingTab.jsx');

    // BusStopTab
    expect(stopSrc).toContain("createTransportDataAdapter({ mode: 'live' })");
    expect(stopSrc).toContain('ops.listStops()');
    expect(stopSrc).toContain('readOnly');
    expect(stopSrc).toContain('highlightRowId');

    // BusFeeTab
    expect(feeSrc).toContain("createTransportDataAdapter({ mode: 'live' })");
    expect(feeSrc).toContain('Carried, please confirm');
    expect(feeSrc).toContain('Confirm all carried fees');
    expect(feeSrc).toContain('ops.confirmAllFees');

    // StudentMappingTab
    expect(mapSrc).toContain("createTransportDataAdapter({ mode: 'live' })");
    expect(mapSrc).toContain('Carried, proposed');
    expect(mapSrc).toContain('Refresh proposals');
    expect(mapSrc).toContain('Approve all');
    expect(mapSrc).toContain('Not continuing in');
    expect(mapSrc).toContain('ops.listNonContinuing');
    expect(mapSrc).toContain('ops.listEligibleStudents');

    for (const s of [stopSrc, feeSrc, mapSrc]) {
      expect(s).not.toMatch(/sampleData|dummyStudents|mockRoutes/i);
    }
  });
});
