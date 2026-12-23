import * as hrPayrollRepository from './hr-payroll.repository.js';
import * as staffRepository from '../staff/staff.repository.js';
import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  NotFoundError,
  ConflictError,
  TenantAccessError,
  ValidationError
} from '../../utils/app-error.js';
import { resolveYearForNewPayroll, assertPayrollYearWritable } from './hr-payroll-year.js';

/**
 * HR & Payroll Business Logic Service Layer
 */

/**
 * Calculates statutory PF and ESI deductions based on confirmed application business rules.
 *
 * Rules:
 * - PF: 12% on salary capped at ₹15,000 (Math.round(min(salary, 15000) * 0.12), max ₹1,800).
 * - ESI: 0.75% on salary if salary <= ₹21,000 (Math.round(salary * 0.0075)), otherwise 0.
 * - Total = PF + ESI.
 *
 * @param {number} salary - Base salary amount
 * @returns {{ pf: number, esi: number, total: number }}
 */
export function calculateDeductions(salary) {
  const numericSalary = Math.max(0, Number(salary) || 0);
  const pfCeiling = 15000;
  const pfApplicable = Math.min(numericSalary, pfCeiling);
  const pf = Math.round(pfApplicable * 0.12);

  const esiCeiling = 21000;
  const esi = numericSalary <= esiCeiling ? Math.round(numericSalary * 0.0075) : 0;

  return { pf, esi, total: pf + esi };
}

/**
 * Lists paginated payroll records for admin view.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Query options
 * @returns {Promise<{ records: Array, total: number }>}
 */
export async function listPayrolls(schoolId, query = {}, yearScope = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list payroll records');
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;

  const options = {
    skip,
    take: limit,
    month: query.month?.trim(),
    status: query.status,
    staffId: query.staffId,
    search: query.search?.trim(),
    yearScope
  };

  const [records, total] = await Promise.all([
    hrPayrollRepository.findPayrolls(schoolId, options),
    hrPayrollRepository.countPayrolls(schoolId, options)
  ]);

  return { records, total };
}

/**
 * Returns payroll records for the authenticated staff/teacher (self-service).
 * Resolves user.id -> StaffProfile -> teacherId server-side.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} userId - Authenticated User UUID
 * @param {Object} query - Query options (month)
 * @returns {Promise<Array>}
 */
export async function getMySalary(schoolId, userId, query = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const staffProfile = await staffRepository.findStaffByUserId(schoolId, userId);
  if (!staffProfile) {
    throw new NotFoundError('Staff profile not found for this user account');
  }

  const options = {
    month: query.month?.trim(),
    status: 'Payslip Released'
  };

  return hrPayrollRepository.findPayrollsByStaffId(schoolId, staffProfile.id, options);
}

/**
 * Returns the data a staff member needs to render their own payslip:
 * authorized signature and school letterhead. Reads only the caller's own tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @returns {Promise<{ authorizedSignature: string|null, school: Object|null }>}
 */
export async function getMySalaryMeta(schoolId) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const [config, school] = await Promise.all([
    hrPayrollRepository.findHRConfig(schoolId),
    hrPayrollRepository.findSchoolLetterhead(schoolId)
  ]);

  return {
    authorizedSignature: config?.data?.authorizedSignature || null,
    school: school
      ? { name: school.name, logoUrl: school.logoUrl, address: school.address }
      : null
  };
}

/**
 * Generates monthly payroll records for tenant staff members.
 * Executes inside a Prisma interactive transaction.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} body - Generation request payload
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ count: number, records: Array }>}
 */
export async function generatePayroll(schoolId, body, actor = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to generate payroll');
  }

  const month = body.month.trim();

  // Work out the pay month and academic year first (also blocks closed/missing years)
  const { payPeriod, year: payYear } = await resolveYearForNewPayroll(
    schoolId,
    { period: body.period, month }
  );

  // Execute atomically
  const createdRecords = await prisma.$transaction(async (tx) => {
    let staffList = [];

    const staffInclude = {
      user: {
        select: {
          systemRole: true,
          roleAssignments: {
            select: {
              schoolRole: {
                select: { name: true, slug: true }
              }
            }
          }
        }
      }
    };

    if (body.records && body.records.length > 0) {
      // Overrides provided: validate all staff IDs belong to this tenant
      const staffIds = body.records.map((r) => r.staffId);
      const fetchedStaff = await tx.staffProfile.findMany({
        where: {
          schoolId,
          id: { in: staffIds }
        },
        include: staffInclude
      });

      if (fetchedStaff.length !== staffIds.length) {
        throw new ValidationError('One or more staff members not found in this tenant');
      }

      if (fetchedStaff.some((s) => staffRepository.isNonStaffProfile(s))) {
        throw new ValidationError('Parent or non-staff accounts cannot be included in payroll generation');
      }

      staffList = body.records.map((rec) => {
        const staff = fetchedStaff.find((s) => s.id === rec.staffId);
        return {
          staff,
          override: rec
        };
      });
    } else if (body.staffIds && body.staffIds.length > 0) {
      // Specific staff IDs without manual overrides
      const fetchedStaff = await tx.staffProfile.findMany({
        where: {
          schoolId,
          id: { in: body.staffIds },
          status: 'Active'
        },
        include: staffInclude
      });

      if (fetchedStaff.length !== body.staffIds.length) {
        throw new ValidationError('One or more selected staff members not found or inactive');
      }

      if (fetchedStaff.some((s) => staffRepository.isNonStaffProfile(s))) {
        throw new ValidationError('Parent or non-staff accounts cannot be included in payroll generation');
      }

      staffList = fetchedStaff.map((staff) => ({ staff, override: null }));
    } else {
      // All active staff in tenant (excluding any non-staff/parent profiles)
      const fetchedStaff = await tx.staffProfile.findMany({
        where: {
          schoolId,
          status: 'Active'
        },
        include: staffInclude
      });

      const eligibleStaff = fetchedStaff.filter((s) => !staffRepository.isNonStaffProfile(s));
      if (eligibleStaff.length === 0) {
        throw new ValidationError('No active staff members found in this tenant to generate payroll');
      }

      staffList = eligibleStaff.map((staff) => ({ staff, override: null }));
    }

    const results = [];

    for (const item of staffList) {
      const { staff, override } = item;

      // Duplicate check
      const alreadyExists = await hrPayrollRepository.payrollExists(schoolId, staff.id, month, tx);
      if (alreadyExists) {
        throw new ConflictError(
          `Payroll for staff ${staff.name} (${staff.employeeId || staff.id}) already exists for ${month}`
        );
      }

      const authoritativeBase = Number(staff.baseSalary || 0);
      const baseSalary =
        override && override.baseSalary !== undefined ? Math.max(0, override.baseSalary) : authoritativeBase;

      const calculated = calculateDeductions(baseSalary);

      const pfCalculated =
        override && override.pfCalculated !== undefined ? Math.max(0, override.pfCalculated) : calculated.pf;
      const esiCalculated =
        override && override.esiCalculated !== undefined ? Math.max(0, override.esiCalculated) : calculated.esi;
      const deductions =
        override && override.deductions !== undefined ? Math.max(0, override.deductions) : calculated.total;

      const netPay =
        override && override.netPay !== undefined ? override.netPay : baseSalary - deductions;

      const recordData = {
        schoolId,
        teacherId: staff.id,
        month,
        payPeriod,
        academicYearId: payYear?.id ?? null,
        baseSalary,
        pfCalculated,
        esiCalculated,
        deductions,
        netPay,
        status: 'Pending',
        customData: override?.customData || null
      };

      const created = await hrPayrollRepository.createPayroll(recordData, tx);
      results.push(created);
    }

    return results;
  });
  // Non-blocking Audit log
  createAuditLog({
    schoolId,
    entityType: 'HRPayrollRecord',
    entityId: createdRecords.map((r) => r.id).join(','),
    actionPerformed: `Generated payroll for ${createdRecords.length} staff member(s) for ${month}`,
    userName: actor.email || actor.name || 'Administrator',
    userRole: actor.systemRole || actor.role || 'Admin',
    modifiedFields: { count: createdRecords.length, month }
  }).catch(() => {});

  return {
    count: createdRecords.length,
    records: createdRecords
  };
}

/**
 * Updates a payroll record (salary values, deductions, status, customData).
 * Uses interactive transaction and row-level locking.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Payroll record UUID
 * @param {Object} body - Full update payload
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function updatePayroll(schoolId, id, body, actor = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const {
    baseSalary,
    deductions,
    pfCalculated,
    esiCalculated,
    netPay,
    status,
    paidAt,
    customData
  } = body;

  const modifiedFields = {};

  const updated = await prisma.$transaction(async (tx) => {
    // Acquire row-level lock
    const locked = await hrPayrollRepository.findPayrollByIdForUpdate(schoolId, id, tx);
    if (!locked) {
      throw new NotFoundError('Payroll record not found');
    }

    // Settling a salary (status/paidAt only) is allowed in a closed year. Any other change is not.
    const isStatusOnly = Object.keys(body).every((k) => ['status', 'paidAt'].includes(k));
    if (!isStatusOnly) {
      await assertPayrollYearWritable(schoolId, locked.academic_year_id, tx);
    }

    const updateData = {};

    if (baseSalary !== undefined) {
      updateData.baseSalary = baseSalary;
      modifiedFields.baseSalary = baseSalary;
    }

    if (deductions !== undefined) {
      updateData.deductions = deductions;
      modifiedFields.deductions = deductions;
    }

    if (pfCalculated !== undefined) {
      updateData.pfCalculated = pfCalculated;
      modifiedFields.pfCalculated = pfCalculated;
    }

    if (esiCalculated !== undefined) {
      updateData.esiCalculated = esiCalculated;
      modifiedFields.esiCalculated = esiCalculated;
    }

    if (netPay !== undefined) {
      updateData.netPay = netPay;
      modifiedFields.netPay = netPay;
    } else if (baseSalary !== undefined || deductions !== undefined) {
      const currentBase = baseSalary !== undefined ? baseSalary : Number(locked.base_salary);
      const currentDed = deductions !== undefined ? deductions : Number(locked.deductions || 0);
      updateData.netPay = currentBase - currentDed;
      modifiedFields.netPay = updateData.netPay;
    }

    if (status !== undefined) {
      updateData.status = status;
      modifiedFields.status = status;

      let updatedPaidAt = locked.paid_at;
      if (status === 'Paid' || status === 'Payslip Released') {
        updatedPaidAt = paidAt ? new Date(paidAt) : (locked.paid_at || new Date());
      } else if (status === 'Pending') {
        updatedPaidAt = null;
      }
      updateData.paidAt = updatedPaidAt;
      modifiedFields.paidAt = updatedPaidAt;
    } else if (paidAt !== undefined) {
      updateData.paidAt = paidAt ? new Date(paidAt) : null;
      modifiedFields.paidAt = updateData.paidAt;
    }

    if (customData !== undefined) {
      updateData.customData = customData;
      modifiedFields.customData = customData;
    }

    const updatedRecord = await hrPayrollRepository.updatePayroll(schoolId, id, updateData, tx);
    return { updatedRecord, previousStatus: locked.status, staffProfileId: locked.teacher_id, month: locked.month };
  });

  const { updatedRecord, previousStatus, staffProfileId, month } = updated;

  // Non-blocking Audit log
  createAuditLog({
    schoolId,
    entityType: 'HRPayrollRecord',
    entityId: id,
    actionPerformed: status ? `Updated payroll record (status: ${status})` : 'Updated payroll record',
    userName: actor.email || actor.name || 'Administrator',
    userRole: actor.systemRole || actor.role || 'Admin',
    modifiedFields
  }).catch(() => {});

  // Best-effort notification to the staff member when Admin releases their payslip
  if (status === 'Payslip Released' && previousStatus !== 'Payslip Released' && staffProfileId) {
    try {
      const staffProfile = await prisma.staffProfile.findFirst({
        where: { schoolId, id: staffProfileId },
        select: { userId: true }
      });
      if (staffProfile?.userId) {
        const netNum = Number(updatedRecord?.netPay);
        const netTxt = Number.isFinite(netNum) && netNum > 0 ? ` (Net Rs.${netNum.toLocaleString()})` : '';
        await prisma.notification.create({
          data: {
            schoolId,
            userId: staffProfile.userId,
            type: 'payslip_released',
            message: `Payslip released for ${updatedRecord?.month || month || 'this month'}${netTxt}. Open My Salary to view & download.`,
            date: new Date().toISOString().slice(0, 10),
            read: false
          }
        });
      }
    } catch {
      // Best-effort: payslip release succeeds even if notification fails
    }
  }

  return updatedRecord;
}

/**
 * Updates status of a payroll record.
 * Uses interactive transaction and row-level locking.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Payroll record UUID
 * @param {Object} body - Status update payload
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function updatePayrollStatus(schoolId, id, body, actor = {}) {
  return updatePayroll(schoolId, id, body, actor);
}

/**
 * Deletes a draft payroll record.
 * Allowed ONLY if status is 'Pending'.
 * Uses transaction and row-level locking to prevent race with concurrent payment.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Payroll record UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<void>}
 */
export async function deletePayroll(schoolId, id, actor = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  await prisma.$transaction(async (tx) => {
    const locked = await hrPayrollRepository.findPayrollByIdForUpdate(schoolId, id, tx);
    if (!locked) {
      throw new NotFoundError('Payroll record not found');
    }

    if (locked.status !== 'Pending') {
      throw new ValidationError(
        `Cannot delete payroll record in '${locked.status}' status. Only draft records in 'Pending' status can be deleted.`
      );
    }
    await assertPayrollYearWritable(schoolId, locked.academic_year_id, tx);
    await hrPayrollRepository.deletePayroll(schoolId, id, tx);
  });

  // Non-blocking Audit log
  createAuditLog({
    schoolId,
    entityType: 'HRPayrollRecord',
    entityId: id,
    actionPerformed: 'Deleted pending payroll draft record',
    userName: actor.email || actor.name || 'Administrator',
    userRole: actor.systemRole || actor.role || 'Admin',
    modifiedFields: { id }
  }).catch(() => {});
}

/**
 * Retrieves HR configuration settings for tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @returns {Promise<{ authorizedSignature: string|null }>}
 */
export async function getHRConfig(schoolId) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const setting = await hrPayrollRepository.findHRConfig(schoolId);
  return {
    authorizedSignature: setting?.data?.authorizedSignature || null
  };
}

/**
 * Updates HR configuration settings for tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Configuration payload
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ authorizedSignature: string|null }>}
 */
export async function updateHRConfig(schoolId, data, actor = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const configData = {
    authorizedSignature: data.authorizedSignature || null
  };

  const updatedSetting = await hrPayrollRepository.upsertHRConfig(schoolId, configData);

  // Non-blocking Audit log
  createAuditLog({
    schoolId,
    entityType: 'SchoolSetting',
    entityId: updatedSetting.id,
    actionPerformed: 'Updated HR configuration / authorized signature',
    userName: actor.email || actor.name || 'Administrator',
    userRole: actor.systemRole || actor.role || 'Admin',
    modifiedFields: { category: 'hrConfig', authorizedSignature: configData.authorizedSignature ? 'UPDATED' : 'REMOVED' }
  }).catch(() => {});

  return {
    authorizedSignature: updatedSetting.data?.authorizedSignature || null
  };
}
