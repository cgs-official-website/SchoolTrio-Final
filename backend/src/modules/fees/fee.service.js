import { prisma } from '../../database/prisma.client.js';
import * as feeRepository from './fee.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  NotFoundError,
  ConflictError,
  RelationshipConflictError,
  ValidationError
} from '../../utils/app-error.js';
import { getAuthoritativeTodayString } from './fee.schemas.js';
import { generateInvoicesForStructure, syncStudentFeeInvoices } from '../fee-entries/fee-entry.matcher.js';
import { assertAcademicYearWritable } from '../academic-years/year-setup.helper.js';
import {
  yearStructureWhere,
  assertCurrentYearWritableForBilling,
  resolveCurrentYear
} from './fee-year.helper.js';
/**
 * Fee Collection Periods & Fee Structures Domain Business Service
 */

// ============================================================
// FEE COLLECTION PERIOD SERVICE METHODS
// ============================================================

/**
 * Lists fee collection periods for a school tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Query options (page, limit, order, search)
 * @returns {Promise<{ periods: Array, pagination: Object }>}
 */
export async function listCollectionPeriods(schoolId, query = {}, yearOptions = null) {
  const yearWhere = yearOptions?.yearScope ? yearStructureWhere(yearOptions.yearScope, yearOptions) : null;
  const { periods, total } = await feeRepository.findPeriods(schoolId, { ...query, yearWhere });
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    periods,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/**
 * Retrieves a single fee collection period by ID.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @returns {Promise<Object>}
 */
export async function getCollectionPeriodById(schoolId, id, yearOptions = null) {
  const yearWhere = yearOptions?.yearScope ? yearStructureWhere(yearOptions.yearScope, yearOptions) : null;
  const period = await feeRepository.findPeriodById(schoolId, id, prisma, yearWhere);
  if (!period) {
    throw new NotFoundError('Fee collection period');
  }
  return period;
}

/**
 * Creates a new fee collection period and records an audit log.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - Period payload (name, dueDate, displayOrder)
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function createCollectionPeriod(schoolId, data, actor, yearOptions = null) {
  if (yearOptions?.yearScope) {
    assertAcademicYearWritable(yearOptions.yearScope);
    if (!yearOptions.yearScope.isCurrent) {
      throw new ConflictError(
        `Use Year Fee Setup to configure collection periods for ${yearOptions.yearScope.label}.`
      );
    }
  }
  const resolvedYear = yearOptions?.yearScope || (await resolveCurrentYear(schoolId));
  const payload = resolvedYear?.id
    ? { ...data, academicYearId: resolvedYear.id }
    : data;
  const created = await feeRepository.createPeriod(schoolId, payload);

  // Post-commit audit dispatch
  await createAuditLog({
    schoolId,
    entityType: 'FeeCollectionPeriod',
    entityId: created.id,
    actionPerformed: 'CREATE_FEE_COLLECTION_PERIOD',
    userName: actor?.email || actor?.name || 'Administrator',
    userRole: actor?.systemRole || actor?.role || null,
    modifiedFields: {
      name: created.name,
      dueDate: created.dueDate,
      displayOrder: created.displayOrder
    }
  });

  return created;
}

/**
 * Updates an existing fee collection period with no-op detection and row-level locking.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @param {Object} data - Update payload
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function updateCollectionPeriod(schoolId, id, data, actor, yearOptions = null) {
  if (yearOptions?.yearScope) {
    assertAcademicYearWritable(yearOptions.yearScope);
  }
  let updatedPeriod = null;
  let modifiedFields = null;

  await prisma.$transaction(async (tx) => {
    const existing = await feeRepository.findPeriodByIdForUpdate(schoolId, id, tx);
    if (!existing) {
      throw new NotFoundError('Fee collection period');
    }
    if (yearOptions?.yearScope && existing.academicYearId && existing.academicYearId !== yearOptions.yearScope.id) {
      throw new NotFoundError('Fee collection period');
    }

    const changes = {};
    if (data.name !== undefined && data.name !== existing.name) {
      changes.name = { old: existing.name, new: data.name };
    }
    if (data.dueDate !== undefined && data.dueDate !== existing.dueDate) {
      changes.dueDate = { old: existing.dueDate, new: data.dueDate };
    }
    if (data.displayOrder !== undefined && data.displayOrder !== existing.displayOrder) {
      changes.displayOrder = { old: existing.displayOrder, new: data.displayOrder };
    }

    // No-op detection: if nothing changed, do not mutate database
    if (Object.keys(changes).length === 0) {
      updatedPeriod = existing;
      return;
    }

    modifiedFields = changes;
    updatedPeriod = await feeRepository.updatePeriod(schoolId, id, data, tx);
  });

  // Post-commit audit dispatch only if actual changes occurred
  if (modifiedFields) {
    await createAuditLog({
      schoolId,
      entityType: 'FeeCollectionPeriod',
      entityId: id,
      actionPerformed: 'UPDATE_FEE_COLLECTION_PERIOD',
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields
    });
  }

  return updatedPeriod;
}

/**
 * Deletes a fee collection period safely, verifying no references exist.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Period UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ id: string, deleted: boolean }>}
 */
export async function deleteCollectionPeriod(schoolId, id, actor, yearOptions = null) {
  if (yearOptions?.yearScope) {
    assertAcademicYearWritable(yearOptions.yearScope);
  }
  let deletedSnapshot = null;

  await prisma.$transaction(async (tx) => {
    const existing = await feeRepository.findPeriodByIdForUpdate(schoolId, id, tx);
    if (!existing) {
      throw new NotFoundError('Fee collection period');
    }
    if (yearOptions?.yearScope && existing.academicYearId && existing.academicYearId !== yearOptions.yearScope.id) {
      throw new NotFoundError('Fee collection period');
    }

    const refs = await feeRepository.countPeriodReferences(schoolId, id, tx);
    if (refs.total > 0) {
      throw new RelationshipConflictError(
        'Cannot delete fee collection period because it is referenced by existing fee structures or invoices',
        { feeStructuresCount: refs.feeStructuresCount, invoicesCount: refs.invoicesCount }
      );
    }

    deletedSnapshot = existing;
    await feeRepository.deletePeriod(schoolId, id, tx);
  });

  // Post-commit audit dispatch
  await createAuditLog({
    schoolId,
    entityType: 'FeeCollectionPeriod',
    entityId: id,
    actionPerformed: 'DELETE_FEE_COLLECTION_PERIOD',
    userName: actor?.email || actor?.name || 'Administrator',
    userRole: actor?.systemRole || actor?.role || null,
    modifiedFields: {
      deletedRecord: {
        name: deletedSnapshot.name,
        dueDate: deletedSnapshot.dueDate,
        displayOrder: deletedSnapshot.displayOrder
      }
    }
  });

  return { id, deleted: true };
}

// ============================================================
// FEE STRUCTURE & INVOICE GENERATION SERVICE METHODS
// ============================================================

/**
 * Lists fee structures for a school tenant with pagination and filters.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} query - Query parameters
 * @returns {Promise<{ feeStructures: Array, pagination: Object }>}
 */
export async function listFeeStructures(schoolId, query = {}, yearOptions = null) {
  const yearWhere = yearOptions?.yearScope ? yearStructureWhere(yearOptions.yearScope, yearOptions) : null;
  const { feeStructures, total } = await feeRepository.findFeeStructures(schoolId, { ...query, yearWhere });
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    feeStructures,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/**
 * Retrieves a single fee structure by ID.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - Fee structure UUID
 * @returns {Promise<Object>}
 */
export async function getFeeStructureById(schoolId, id, yearOptions = null) {
  const yearWhere = yearOptions?.yearScope ? yearStructureWhere(yearOptions.yearScope, yearOptions) : null;
  const feeStructure = await feeRepository.findFeeStructureById(schoolId, id, prisma, yearWhere);
  if (!feeStructure) {
    throw new NotFoundError('Fee structure');
  }
  return feeStructure;
}

/**
 * Asserts that a due date is not in the past relative to the tenant's local calendar date.
 *
 * @param {string} dueDate - Canonical YYYY-MM-DD date string
 * @param {string} [timeZone='Asia/Kolkata'] - Tenant IANA timezone
 * @throws {ValidationError} If dueDate is in the past
 */
export function validateDueDateNonPast(dueDate, timeZone = 'Asia/Kolkata') {
  if (!dueDate) return;
  const todayStr = getAuthoritativeTodayString(timeZone);
  if (dueDate < todayStr) {
    throw new ValidationError('Due date cannot be in the past');
  }
}

/**
 * Creates a FeeStructure and atomically generates initial invoices for active students in the target class.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} data - FeeStructure payload
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function createFeeStructure(schoolId, data, actor, yearOptions = null) {
  if (yearOptions?.yearScope) {
    assertCurrentYearWritableForBilling(yearOptions.yearScope);
  }
  let createdFeeStructure = null;
  let generatedInvoicesCount = 0;

  // 0. Defense in Depth: Validate dueDate is not in the past relative to school-local date
  if (data.dueDate) {
    let schoolTimezone = 'Asia/Kolkata';
    try {
      const school = await prisma.school.findFirst({
        where: { id: schoolId },
        select: { timezone: true }
      });
      if (school?.timezone) {
        schoolTimezone = school.timezone;
      }
    } catch {
      schoolTimezone = 'Asia/Kolkata';
    }

    validateDueDateNonPast(data.dueDate, schoolTimezone);
  }

  // 1. Verify Class belongs to tenant
  const targetClass = await feeRepository.findClassInTenant(schoolId, data.classId);
  if (!targetClass) {
    throw new RelationshipConflictError('Target class does not exist in this school tenant');
  }

  // 2. Verify CollectionPeriod belongs to tenant (if provided)
  if (data.collectionPeriodId) {
    const period = await feeRepository.findPeriodById(schoolId, data.collectionPeriodId);
    if (!period) {
      throw new RelationshipConflictError('Fee collection period does not exist in this school tenant');
    }
  }

  const resolvedYear = yearOptions?.yearScope || (await resolveCurrentYear(schoolId));
  const createPayload = resolvedYear?.id
    ? { ...data, academicYearId: resolvedYear.id }
    : data;

  await prisma.$transaction(async (tx) => {
    // 3. Create FeeStructure
    createdFeeStructure = await feeRepository.createFeeStructure(schoolId, createPayload, tx);

    // 4. Identify eligible active students in the class
    const activeStudents = await feeRepository.findActiveStudentsByClass(schoolId, data.classId, tx);

    // 5. Check existing non-cancelled invoices to avoid duplicate generation
    const existingStudentIds = await feeRepository.findExistingInvoiceStudentIds(schoolId, createdFeeStructure.id, tx);
    const eligibleStudents = activeStudents.filter(s => !existingStudentIds.has(s.id));

    // 6. Generate snapshot invoices for eligible active students
    if (eligibleStudents.length > 0) {
      const invoicesToCreate = eligibleStudents.map(student => ({
        schoolId,
        studentId: student.id,
        feeStructureId: createdFeeStructure.id,
        collectionPeriodId: createdFeeStructure.collectionPeriodId || null,
        feeName: createdFeeStructure.name,
        amount: createdFeeStructure.amount,
        dueDate: createdFeeStructure.dueDate,
        status: 'Pending',
        customData: createdFeeStructure.customData ?? null
      }));

      const batchResult = await feeRepository.createInvoicesBatch(invoicesToCreate, tx);
      generatedInvoicesCount = batchResult.count;
    }
  }, { maxWait: 15000, timeout: 30000 });

  // Post-commit aggregate audit log dispatch
  await createAuditLog({
    schoolId,
    entityType: 'FeeStructure',
    entityId: createdFeeStructure.id,
    actionPerformed: 'CREATE_FEE_STRUCTURE',
    userName: actor?.email || actor?.name || 'Administrator',
    userRole: actor?.systemRole || actor?.role || null,
    modifiedFields: {
      name: createdFeeStructure.name,
      amount: createdFeeStructure.amount,
      dueDate: createdFeeStructure.dueDate,
      classId: createdFeeStructure.classId,
      collectionPeriodId: createdFeeStructure.collectionPeriodId,
      invoicesGenerated: generatedInvoicesCount
    }
  });

  return {
    ...createdFeeStructure,
    invoicesGenerated: generatedInvoicesCount
  };
}

/**
 * Updates a FeeStructure with no-op detection and strict financial snapshot preservation.
 * Existing issued invoices are NEVER mutated when a FeeStructure is updated.
 * Changing classId is rejected if invoices already exist.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - FeeStructure UUID
 * @param {Object} data - Update payload
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<Object>}
 */
export async function updateFeeStructure(schoolId, id, data, actor, yearOptions = null) {
  if (yearOptions?.yearScope) {
    assertAcademicYearWritable(yearOptions.yearScope);
  }
  let updatedFeeStructure = null;
  let modifiedFields = null;

  await prisma.$transaction(async (tx) => {
    // 1. Lock FeeStructure row
    const existing = await feeRepository.findFeeStructureByIdForUpdate(schoolId, id, tx);
    if (!existing) {
      throw new NotFoundError('Fee structure');
    }
    if (yearOptions?.yearScope && existing.academicYearId && existing.academicYearId !== yearOptions.yearScope.id) {
      throw new NotFoundError('Fee structure');
    }

    // 2. Class change safety check
    if (data.classId !== undefined && data.classId !== existing.classId) {
      const invoiceCount = await feeRepository.countFeeStructureInvoices(schoolId, id, tx);
      if (invoiceCount > 0) {
        throw new ConflictError('Cannot change class for fee structure with existing issued invoices');
      }

      const newClass = await feeRepository.findClassInTenant(schoolId, data.classId, tx);
      if (!newClass) {
        throw new RelationshipConflictError('Target class does not exist in this school tenant');
      }
    }

    // 3. Collection period verification
    if (data.collectionPeriodId !== undefined && data.collectionPeriodId !== existing.collectionPeriodId) {
      if (data.collectionPeriodId !== null) {
        const period = await feeRepository.findPeriodById(schoolId, data.collectionPeriodId, tx);
        if (!period) {
          throw new RelationshipConflictError('Fee collection period does not exist in this school tenant');
        }
      }
    }

    // 4. Detect changes for no-op evaluation
    const changes = {};
    if (data.name !== undefined && data.name !== existing.name) {
      changes.name = { old: existing.name, new: data.name };
    }
    if (data.amount !== undefined && Number(data.amount) !== Number(existing.amount)) {
      changes.amount = { old: Number(existing.amount), new: Number(data.amount) };
    }
    if (data.dueDate !== undefined && data.dueDate !== existing.dueDate) {
      changes.dueDate = { old: existing.dueDate, new: data.dueDate };
    }
    if (data.classId !== undefined && data.classId !== existing.classId) {
      changes.classId = { old: existing.classId, new: data.classId };
    }
    if (data.collectionPeriodId !== undefined && data.collectionPeriodId !== existing.collectionPeriodId) {
      changes.collectionPeriodId = { old: existing.collectionPeriodId, new: data.collectionPeriodId };
    }
    if (data.customData !== undefined && JSON.stringify(data.customData) !== JSON.stringify(existing.customData)) {
      changes.customData = { old: existing.customData, new: data.customData };
    }

    // No-op detection: if nothing changed, return without DB update
    if (Object.keys(changes).length === 0) {
      updatedFeeStructure = existing;
      return;
    }

    modifiedFields = changes;
    updatedFeeStructure = await feeRepository.updateFeeStructure(schoolId, id, data, tx);
  });

  // Post-commit audit dispatch only if actual changes occurred
  if (modifiedFields) {
    await createAuditLog({
      schoolId,
      entityType: 'FeeStructure',
      entityId: id,
      actionPerformed: 'UPDATE_FEE_STRUCTURE',
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields
    });
  }

  return updatedFeeStructure;
}

/**
 * Deletes a fee structure safely, verifying no invoices reference it.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - FeeStructure UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ id: string, deleted: boolean }>}
 */
export async function deleteFeeStructure(schoolId, id, actor, yearOptions = null) {
  if (yearOptions?.yearScope) {
    assertAcademicYearWritable(yearOptions.yearScope);
  }
  let deletedSnapshot = null;

  await prisma.$transaction(async (tx) => {
    const existing = await feeRepository.findFeeStructureByIdForUpdate(schoolId, id, tx);
    if (!existing) {
      throw new NotFoundError('Fee structure');
    }
    if (yearOptions?.yearScope && existing.academicYearId && existing.academicYearId !== yearOptions.yearScope.id) {
      throw new NotFoundError('Fee structure');
    }

    const invoiceCount = await feeRepository.countFeeStructureInvoices(schoolId, id, tx);
    if (invoiceCount > 0) {
      throw new RelationshipConflictError(
        'Cannot delete fee structure because invoices have been issued for it',
        { invoiceCount }
      );
    }

    deletedSnapshot = existing;
    await feeRepository.deleteFeeStructure(schoolId, id, tx);
  });

  // Post-commit audit dispatch
  await createAuditLog({
    schoolId,
    entityType: 'FeeStructure',
    entityId: id,
    actionPerformed: 'DELETE_FEE_STRUCTURE',
    userName: actor?.email || actor?.name || 'Administrator',
    userRole: actor?.systemRole || actor?.role || null,
    modifiedFields: {
      deletedRecord: {
        name: deletedSnapshot.name,
        amount: Number(deletedSnapshot.amount),
        dueDate: deletedSnapshot.dueDate,
        classId: deletedSnapshot.classId,
        collectionPeriodId: deletedSnapshot.collectionPeriodId
      }
    }
  });

  return { id, deleted: true };
}

/**
 * Synchronizes a fee structure with the students it applies to, generating any missing invoices.
 * Uses the same matching as Fee Entries (All Student / Class / Section / Student, plus gender),
 * and never re-creates an invoice that was deleted (cancelled).
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} id - FeeStructure UUID
 * @param {Object} actor - Authenticated user context
 * @returns {Promise<{ feeStructureId: string, invoicesGenerated: number, totalStudentsInClass: number, skipped: number }>}
 */
export async function syncFeeStructureInvoices(schoolId, id, actor = null, yearOptions = null) {
  if (yearOptions?.yearScope) {
    assertCurrentYearWritableForBilling(yearOptions.yearScope);
  }
  let result = { matched: 0, generated: 0, skipped: 0 };

  await prisma.$transaction(async (tx) => {
    // Lock the structure so two Sync clicks cannot create the same invoices twice
    const locked = await feeRepository.findFeeStructureByIdForUpdate(schoolId, id, tx);
    if (!locked) {
      throw new NotFoundError('Fee structure');
    }

    const structure = await feeRepository.findFeeStructureById(schoolId, id, tx);
    result = await generateInvoicesForStructure(schoolId, structure, tx);
  }, { maxWait: 15000, timeout: 60000 });

  if (result.generated > 0) {
    await createAuditLog({
      schoolId,
      entityType: 'FeeStructure',
      entityId: id,
      actionPerformed: 'SYNC_FEE_STRUCTURE_INVOICES',
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields: {
        invoicesGenerated: result.generated,
        totalActiveStudents: result.matched
      }
    });
  }

  return {
    feeStructureId: id,
    invoicesGenerated: result.generated,
    totalStudentsInClass: result.matched,
    skipped: result.skipped
  };
}

/**
 * Gives a student every fee that applies to them (All Student, their class, their section,
 * gender-matched) and that they do not have yet.
 * Automatically called when a student is created, admitted, or moves class or section.
 * The classId argument is kept so existing callers do not change; it is no longer needed.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} studentId - Student UUID
 * @param {string} [_classId] - Unused (kept for compatibility)
 * @param {Object} [tx=prisma]
 * @returns {Promise<number>} Number of invoices generated
 */
export async function syncStudentClassFeeInvoices(schoolId, studentId, _classId, tx = prisma) {
  return syncStudentFeeInvoices(schoolId, studentId, tx);
}
