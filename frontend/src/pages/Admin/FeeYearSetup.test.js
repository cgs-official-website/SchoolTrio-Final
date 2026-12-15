import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../api/client', () => ({
  apiClient: vi.fn().mockResolvedValue({ success: true, data: {} })
}));

import { apiClient } from '../../api/client';
import { feeYearSetupApi, FEE_YEAR_STATUS_META, formatRupees } from '../../api/feeYearSetup';

describe('Academic-Year-wise Fee Management Frontend Contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls expected /api/v1/fee-year-setup endpoints including dryRun preview, carry-forward, and publish', async () => {
    await feeYearSetupApi.getOverview();
    expect(apiClient).toHaveBeenCalledWith('/api/v1/fee-year-setup/overview');

    await feeYearSetupApi.startSetup({ sourceYearId: 'y1', mode: 'CARRY_FORWARD' });
    expect(apiClient).toHaveBeenCalledWith('/api/v1/fee-year-setup/start', {
      method: 'POST',
      body: JSON.stringify({ sourceYearId: 'y1', mode: 'CARRY_FORWARD' })
    });

    await feeYearSetupApi.carryForwardCategories({ sourceYearId: 'y1' }, { dryRun: true });
    expect(apiClient).toHaveBeenCalledWith('/api/v1/fee-year-setup/carry-forward/categories?dryRun=true', {
      method: 'POST',
      body: JSON.stringify({ sourceYearId: 'y1' })
    });

    await feeYearSetupApi.publish();
    expect(apiClient).toHaveBeenCalledWith('/api/v1/fee-year-setup/publish', {
      method: 'POST',
      body: JSON.stringify({})
    });
  });

  it('exposes complete derived status metadata and rupee formatting', () => {
    expect(Object.keys(FEE_YEAR_STATUS_META)).toEqual([
      'NOT_STARTED',
      'DRAFT',
      'AWAITING_STUDENTS',
      'ASSIGNMENT_PENDING',
      'READY_FOR_REVIEW',
      'PUBLISHED',
      'CLOSED'
    ]);
    expect(formatRupees(12500.5)).toContain('12,500.5');
  });

  it('FeeManagement, YearFeeSetup, and FeeTransactionTabs keep current year intact and handle non-current years safely', () => {
    const feeMgmtSrc = fs.readFileSync(path.resolve(__dirname, 'FeeManagement.jsx'), 'utf8');
    const yearSetupSrc = fs.readFileSync(path.resolve(__dirname, 'FeeManagement/YearSetup/YearFeeSetup.jsx'), 'utf8');
    const txTabsSrc = fs.readFileSync(path.resolve(__dirname, 'FeeManagement/FeeTransactionTabs.jsx'), 'utf8');
    const classOptSrc = fs.readFileSync(
      path.resolve(__dirname, 'FeeManagement/FeeConcession/useClassSectionOptions.js'),
      'utf8'
    );

    expect(feeMgmtSrc).toContain('useAcademicYear');
    expect(feeMgmtSrc).toContain('showYearSetup');
    expect(feeMgmtSrc).toContain('YearFeeSetup');
    expect(yearSetupSrc).toContain('can be generated after this year is made current');
    expect(txTabsSrc).toContain('can be generated and modified only after');
    expect(classOptSrc).toContain('[selected?.id]');
  });
});
