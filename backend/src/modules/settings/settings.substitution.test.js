import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as settingsService from './settings.service.js';
import * as settingsRepo from './settings.repository.js';
import { updateSchoolSettingsSchema } from './settings.schemas.js';
import { ValidationError } from '../../utils/app-error.js';

vi.mock('./settings.repository.js');
vi.mock('../audit/audit.repository.js', () => ({
  createAuditLog: vi.fn().mockResolvedValue({})
}));

describe('Settings - substitution.maxPeriodsPerDay', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const baseSchool = {
    id: schoolId,
    name: 'Zuna School',
    code: 'ZUNA',
    phone: '9876543210',
    email: 'admin@zuna.edu',
    address: 'Main Road',
    timezone: 'Asia/Kolkata',
    logoUrl: ''
  };

  beforeEach(() => {
    vi.clearAllMocks();
    settingsRepo.findSchoolById.mockResolvedValue(baseSchool);
    settingsRepo.findSetting.mockResolvedValue(null);
    settingsRepo.findSettingsByCategories.mockResolvedValue([]);
    settingsRepo.upsertSetting.mockResolvedValue({});
    settingsRepo.executeTransaction.mockImplementation(async (cb) => cb({}));
  });

  it('defaults substitution.maxPeriodsPerDay to 7 when no setting exists', async () => {
    const val = await settingsService.getSubstitutionMaxPeriodsPerDay(schoolId);
    expect(val).toBe(7);

    const composite = await settingsService.getSchoolSettings(schoolId);
    expect(composite.substitution).toEqual({ maxPeriodsPerDay: 7 });
  });

  it('throws ValidationError when schoolId is missing', async () => {
    await expect(settingsService.getSubstitutionMaxPeriodsPerDay(null)).rejects.toThrow(ValidationError);
  });

  it('returns configured substitution.maxPeriodsPerDay from SchoolSetting category substitution', async () => {
    settingsRepo.findSetting.mockResolvedValueOnce({
      schoolId,
      category: 'substitution',
      data: { maxPeriodsPerDay: 5 }
    });

    const val = await settingsService.getSubstitutionMaxPeriodsPerDay(schoolId);
    expect(val).toBe(5);
  });

  it('falls back to default 7 if stored maxPeriodsPerDay is invalid', async () => {
    settingsRepo.findSetting.mockResolvedValueOnce({
      schoolId,
      category: 'substitution',
      data: { maxPeriodsPerDay: 0 }
    });

    const val = await settingsService.getSubstitutionMaxPeriodsPerDay(schoolId);
    expect(val).toBe(7);
  });

  it('persists substitution.maxPeriodsPerDay via updateSchoolSettings', async () => {
    await settingsService.updateSchoolSettings(
      schoolId,
      { substitution: { maxPeriodsPerDay: 6 } },
      { email: 'admin@zuna.edu', systemRole: 'SCHOOL_ADMIN' }
    );

    expect(settingsRepo.upsertSetting).toHaveBeenCalledWith(
      schoolId,
      'substitution',
      { maxPeriodsPerDay: 6 },
      expect.any(Object)
    );
  });

  it('validates updateSchoolSettingsSchema.body for substitution.maxPeriodsPerDay bounds', () => {
    expect(
      updateSchoolSettingsSchema.body.safeParse({ substitution: { maxPeriodsPerDay: 8 } }).success
    ).toBe(true);
    expect(
      updateSchoolSettingsSchema.body.safeParse({ substitution: { maxPeriodsPerDay: 0 } }).success
    ).toBe(false);
    expect(
      updateSchoolSettingsSchema.body.safeParse({ substitution: { maxPeriodsPerDay: 21 } }).success
    ).toBe(false);
  });
});
