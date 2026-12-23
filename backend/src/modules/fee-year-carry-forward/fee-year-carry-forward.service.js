import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TenantAccessError,
  ValidationError
} from '../../utils/app-error.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import {
  CARRY_FORWARD_SENTINEL_TARGET_ID,
  CARRY_FORWARD_SOURCE,
  ensureArrearCategory,
  invoiceYearWhere,
  isCarryForwardInvoice,
  loadSchoolYearMeta
} from '../invoices/invoice-year.helper.js';

const toPaise = (v) => Math.round((Number(v) || 0) * 100);
const fromPaise = (p) => Math.round(p) / 100;
const actorName = (actor) => actor?.email || actor?.name || 'Administrator';
const actorRole = (actor) => actor?.systemRole || actor?.role || null;
const actorId = (actor) => actor?.userId || actor?.id || null;

function assertStaffActor(actor) {
  const role = actor?.systemRole || actor?.role;
  if (role === SYSTEM_ROLES.PARENT || role === SYSTEM_ROLES.STUDENT) {
    throw new ForbiddenError('Parents and students cannot access year-end carry-forward operations');
  }
}

function isChronologicallyAfter(target, source) {
  if (!target || !source || target.id === source.id) return false;
  if (target.startDate && source.startDate && target.startDate !== source.startDate) {
    return target.startDate > source.startDate;
  }
  return String(target.label || '') > String(source.label || '');
}

async function ensureCarryForwardStructure(schoolId, toYear, fromYear, tx = prisma) {
  const arrearCategory = await ensureArrearCategory(schoolId, tx);
  const existing = await tx.feeStructure.findFirst({
    where: {
      schoolId,
      academicYearId: toYear.id,
      feeCategoryId: arrearCategory.id,
      targetType: 'CLASS',
      targetIds: { has: CARRY_FORWARD_SENTINEL_TARGET_ID }
    }
  });
  if (existing) return existing;

  return tx.feeStructure.create({
    data: {
      schoolId,
      academicYearId: toYear.id,
      feeCategoryId: arrearCategory.id,
      name: `Opening Balance (${toYear.label})`,
      amount: 0,
      dueDate: toYear.startDate || new Date().toISOString().slice(0, 10),
      targetType: 'CLASS',
      targetIds: [CARRY_FORWARD_SENTINEL_TARGET_ID],
      classId: null,
      gender: null,
      collectionPeriodId: null,
      customData: {
        source: CARRY_FORWARD_SOURCE,
        systemGenerated: true,
        fromYearId: fromYear.id,
        fromYearLabel: fromYear.label,
        toYearId: toYear.id
      }
    }
  });
}

function summarizeGroup(rows) {
  let expectedPaise = 0;
  let collectedPaise = 0;
  let carriedForwardPaise = 0;
  let pendingPaise = 0;
  let writtenOffPaise = 0;
  let lateFeePaise = 0;
  let counts = { total: 0, paid: 0, carriedForward: 0, pending: 0, writtenOff: 0, other: 0 };

  for (const inv of rows) {
    const grossPaise = toPaise(inv.amount);
    const concPaise = (inv.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const netPaise = Math.max(0, grossPaise - concPaise);
    lateFeePaise += toPaise(inv.customData?.lateFee || 0);

    expectedPaise += netPaise;
    counts.total += 1;

    if (inv.status === 'Paid') {
      collectedPaise += netPaise;
      counts.paid += 1;
    } else if (inv.status === 'CarriedForward') {
      carriedForwardPaise += netPaise;
      counts.carriedForward += 1;
    } else if (inv.status === 'Pending') {
      pendingPaise += netPaise;
      counts.pending += 1;
    } else if (inv.status === 'WrittenOff') {
      writtenOffPaise += netPaise;
      counts.writtenOff += 1;
    } else {
      counts.other += 1;
    }
  }

  const accountSumPaise = collectedPaise + carriedForwardPaise + pendingPaise + writtenOffPaise;
  const differencePaise = expectedPaise - accountSumPaise;

  return {
    expectedPaise,
    collectedPaise,
    carriedForwardPaise,
    pendingPaise,
    writtenOffPaise,
    lateFeePaise,
    differencePaise,
    balanced: differencePaise === 0,
    counts
  };
}

/**
 * Mandatory integer-paise financial reconciliation for any academic year (3.5.0):
 *   Expected = Collected + Carried Forward + Pending + Written Off
 * Opening balances carried from earlier years are tracked separately so fee income is never double-counted.
 */
export async function getYearReconciliation(schoolId, academicYearId, requester = null, tx = prisma) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  assertStaffActor(requester);

  const year = await tx.academicYear.findFirst({
    where: { schoolId, id: academicYearId },
    select: { id: true, label: true, status: true, isCurrent: true, startDate: true, endDate: true }
  });
  if (!year) throw new NotFoundError('AcademicYear');

  const where = {
    schoolId,
    status: { not: 'Cancelled' },
    ...invoiceYearWhere(year, { scopingEnabled: true, rawHeader: academicYearId })
  };

  const invoices = await tx.invoice.findMany({
    where,
    select: {
      id: true,
      amount: true,
      status: true,
      carriedFromInvoiceId: true,
      carryForwardBatchId: true,
      customData: true,
      feeStructure: {
        select: {
          customData: true,
          feeCategory: { select: { name: true, categoryType: true } }
        }
      },
      concessions: { where: { status: 'Active' }, select: { amount: true } }
    }
  });

  const ownInvoices = [];
  const openingInvoices = [];
  for (const inv of invoices) {
    if (isCarryForwardInvoice(inv)) openingInvoices.push(inv);
    else ownInvoices.push(inv);
  }

  const own = summarizeGroup(ownInvoices);
  const opening = summarizeGroup(openingInvoices);

  const balanced = own.balanced && opening.balanced;

  return {
    academicYear: year,
    expected: fromPaise(own.expectedPaise),
    collected: fromPaise(own.collectedPaise),
    carriedForward: fromPaise(own.carriedForwardPaise),
    pending: fromPaise(own.pendingPaise),
    writtenOff: fromPaise(own.writtenOffPaise),
    lateFeesCollected: fromPaise(own.lateFeePaise),
    difference: fromPaise(own.differencePaise + opening.differencePaise),
    balanced,
    counts: own.counts,
    openingBalance: {
      expected: fromPaise(opening.expectedPaise),
      collected: fromPaise(opening.collectedPaise),
      carriedForward: fromPaise(opening.carriedForwardPaise),
      pending: fromPaise(opening.pendingPaise),
      writtenOff: fromPaise(opening.writtenOffPaise),
      difference: fromPaise(opening.differencePaise),
      balanced: opening.balanced,
      counts: opening.counts
    },
    totalOutstanding: fromPaise(own.pendingPaise + opening.pendingPaise),
    totalCollected: fromPaise(own.collectedPaise + opening.collectedPaise)
  };
}

/**
 * Dry-run preview of Pending invoices in `fromYear` eligible to Carry Forward or Write Off into `toYear`.
 */
export async function previewCarryForward(schoolId, query = {}, requester = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  assertStaffActor(requester);

  const yearMeta = await loadSchoolYearMeta(schoolId);
  const fromYear = yearMeta.byId.get(query.fromYearId);
  const toYear = yearMeta.byId.get(query.toYearId);
  if (!fromYear) throw new NotFoundError('Source AcademicYear');
  if (!toYear) throw new NotFoundError('Target AcademicYear');

  if (fromYear.id === toYear.id) {
    throw new ValidationError('Source and target academic years must be different.');
  }
  if (!isChronologicallyAfter(toYear, fromYear)) {
    throw new ValidationError(`Target year ${toYear.label} must come after ${fromYear.label}.`);
  }
  if (toYear.status === 'CLOSED') {
    throw new ConflictError(`Target academic year ${toYear.label} is CLOSED.`);
  }

  const where = {
    schoolId,
    status: 'Pending',
    studentId: { not: null },
    ...invoiceYearWhere(fromYear, { scopingEnabled: true, rawHeader: fromYear.id })
  };

  if (query.classId) {
    where.student = { classId: query.classId };
  }

  const pendingInvoices = await prisma.invoice.findMany({
    where,
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      studentId: true,
      feeName: true,
      amount: true,
      dueDate: true,
      customData: true,
      carriedToInvoices: { select: { id: true } },
      student: {
        select: {
          id: true,
          admissionNumber: true,
          firstName: true,
          lastName: true,
          status: true,
          class: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } }
        }
      },
      feeStructure: {
        select: {
          id: true,
          academicYearId: true,
          feeCategory: { select: { id: true, name: true } }
        }
      },
      concessions: { where: { status: 'Active' }, select: { amount: true } }
    }
  });

  const eligible = pendingInvoices.filter((inv) => {
    if ((inv.carriedToInvoices || []).length > 0) return false;
    if (query.search && query.search.trim()) {
      const term = query.search.trim().toLowerCase();
      const s = inv.student;
      const full = `${s?.firstName || ''} ${s?.lastName || ''}`.toLowerCase();
      const adm = String(s?.admissionNumber || '').toLowerCase();
      return full.includes(term) || adm.includes(term) || String(inv.feeName || '').toLowerCase().includes(term);
    }
    return true;
  });

  const studentIds = Array.from(new Set(eligible.map((i) => i.studentId).filter(Boolean)));
  const toEnrollments = studentIds.length
    ? await prisma.studentAcademicYearEnrollment.findMany({
        where: { schoolId, academicYearId: toYear.id, studentId: { in: studentIds }, isDraft: false },
        select: {
          studentId: true,
          status: true,
          class: { select: { name: true } },
          section: { select: { name: true } }
        }
      })
    : [];
  const toEnrollMap = new Map(toEnrollments.map((e) => [e.studentId, e]));

  const byStudent = new Map();
  let totalGrossPaise = 0;
  let totalConcessionPaise = 0;
  let totalNetPaise = 0;
  let totalLateFeePaise = 0;

  for (const inv of eligible) {
    const grossPaise = toPaise(inv.amount);
    const concPaise = (inv.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const netPaise = Math.max(0, grossPaise - concPaise);
    const lateFeePaise = toPaise(inv.customData?.lateFee || 0);

    totalGrossPaise += grossPaise;
    totalConcessionPaise += concPaise;
    totalNetPaise += netPaise;
    totalLateFeePaise += lateFeePaise;

    const st = inv.student;
    if (!byStudent.has(st.id)) {
      const toEnr = toEnrollMap.get(st.id) || null;
      byStudent.set(st.id, {
        studentId: st.id,
        admissionNumber: st.admissionNumber,
        studentName: `${st.firstName}${st.lastName ? ` ${st.lastName}` : ''}`.trim(),
        studentStatus: st.status,
        className: st.class?.name || null,
        sectionName: st.section?.name || null,
        enrolledInToYear: Boolean(toEnr),
        toYearEnrollmentStatus: toEnr?.status || null,
        toYearClassSection: toEnr ? [toEnr.class?.name, toEnr.section?.name].filter(Boolean).join(' - ') : null,
        grossTotal: 0,
        concessionTotal: 0,
        netTotal: 0,
        lateFeeTotal: 0,
        _grossPaise: 0,
        _concPaise: 0,
        _netPaise: 0,
        _latePaise: 0,
        invoices: []
      });
    }

    const row = byStudent.get(st.id);
    row._grossPaise += grossPaise;
    row._concPaise += concPaise;
    row._netPaise += netPaise;
    row._latePaise += lateFeePaise;
    row.invoices.push({
      id: inv.id,
      feeName: inv.feeName,
      feeCategory: inv.feeStructure?.feeCategory?.name || null,
      dueDate: inv.dueDate,
      amount: fromPaise(grossPaise),
      concessionAmount: fromPaise(concPaise),
      netBalance: fromPaise(netPaise),
      lateFee: fromPaise(lateFeePaise)
    });
  }

  const students = Array.from(byStudent.values()).map(({ _grossPaise, _concPaise, _netPaise, _latePaise, ...rest }) => ({
    ...rest,
    grossTotal: fromPaise(_grossPaise),
    concessionTotal: fromPaise(_concPaise),
    netTotal: fromPaise(_netPaise),
    lateFeeTotal: fromPaise(_latePaise)
  }));

  const [fromReconciliation, toReconciliation] = await Promise.all([
    getYearReconciliation(schoolId, fromYear.id, requester),
    getYearReconciliation(schoolId, toYear.id, requester)
  ]);

  const fromYearClosed = fromYear.status === 'CLOSED';
  return {
    fromYear,
    toYear,
    canApply: !fromYearClosed && toYear.status !== 'CLOSED' && fromReconciliation.balanced && students.length > 0,
    fromYearClosed,
    blockReason: fromYearClosed
      ? `${fromYear.label} is CLOSED. Reopen it before carrying forward or writing off dues.`
      : !fromReconciliation.balanced
        ? `Financial reconciliation mismatch in ${fromYear.label} (${fromReconciliation.difference}).`
        : null,
    summary: {
      studentCount: students.length,
      invoiceCount: eligible.length,
      withoutToYearEnrollmentCount: students.filter((s) => !s.enrolledInToYear).length,
      totalGross: fromPaise(totalGrossPaise),
      totalConcession: fromPaise(totalConcessionPaise),
      totalNetBalance: fromPaise(totalNetPaise),
      totalLateFee: fromPaise(totalLateFeePaise)
    },
    reconciliation: {
      fromYear: fromReconciliation,
      toYear: toReconciliation
    },
    students
  };
}

/**
 * Applies Carry Forward and/or Write Off in one atomic row-locked transaction.
 * Enforces mandatory financial reconciliation and idempotent carriedFromInvoiceId uniqueness.
 */
export async function applyCarryForward(schoolId, payload, actor = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  assertStaffActor(actor);

  const yearMeta = await loadSchoolYearMeta(schoolId);
  const fromYear = yearMeta.byId.get(payload.fromYearId);
  const toYear = yearMeta.byId.get(payload.toYearId);
  if (!fromYear) throw new NotFoundError('Source AcademicYear');
  if (!toYear) throw new NotFoundError('Target AcademicYear');

  if (fromYear.id === toYear.id) {
    throw new ValidationError('Source and target academic years must be different.');
  }
  if (!isChronologicallyAfter(toYear, fromYear)) {
    throw new ValidationError(`Target year ${toYear.label} must come after ${fromYear.label}.`);
  }
  if (fromYear.status === 'CLOSED') {
    throw new ConflictError(`${fromYear.label} is CLOSED. Reopen it before carrying forward or writing off dues.`);
  }
  if (toYear.status === 'CLOSED') {
    throw new ConflictError(`Cannot carry forward dues into CLOSED academic year ${toYear.label}.`);
  }

  for (const item of payload.items) {
    if (item.action === 'WRITE_OFF' && (!item.reason || !item.reason.trim())) {
      throw new ValidationError('A reason is required for every Write Off decision.');
    }
  }

  const byStudentDecision = new Map(payload.items.map((item) => [item.studentId, item]));
  const selectedStudentIds = Array.from(byStudentDecision.keys());

  const txResult = await prisma.$transaction(async (tx) => {
    const preReconFrom = await getYearReconciliation(schoolId, fromYear.id, actor, tx);
    const preReconTo = await getYearReconciliation(schoolId, toYear.id, actor, tx);
    if (!preReconFrom.balanced || !preReconTo.balanced) {
      throw new ConflictError('Carry-forward blocked: pre-check financial reconciliation does not balance.');
    }

    const candidates = await tx.invoice.findMany({
      where: {
        schoolId,
        studentId: { in: selectedStudentIds },
        status: 'Pending',
        ...invoiceYearWhere(fromYear, { scopingEnabled: true, rawHeader: fromYear.id })
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        studentId: true,
        feeName: true,
        amount: true,
        dueDate: true,
        status: true,
        customData: true,
        concessions: { where: { status: 'Active' }, select: { amount: true } }
      }
    });

    // Narrow to requested invoiceIds if supplied by caller
    const filteredCandidates = candidates.filter((inv) => {
      const dec = byStudentDecision.get(inv.studentId);
      if (!dec) return false;
      if (Array.isArray(dec.invoiceIds) && dec.invoiceIds.length > 0) {
        return dec.invoiceIds.includes(inv.id);
      }
      return true;
    });

    if (filteredCandidates.length === 0) {
      return { alreadyApplied: true, batch: null, carriedCount: 0, writtenOffCount: 0 };
    }

    // Lock candidate invoices in deterministic ID order and check idempotency
    const existingCarriedLinks = await tx.invoice.findMany({
      where: {
        schoolId,
        carriedFromInvoiceId: { in: filteredCandidates.map((i) => i.id) }
      },
      select: { carriedFromInvoiceId: true }
    });
    const alreadyCarriedSet = new Set(existingCarriedLinks.map((x) => x.carriedFromInvoiceId));

    const actionable = [];
    for (const c of filteredCandidates) {
      if (alreadyCarriedSet.has(c.id)) continue;
      // Row lock
      const locked = await tx.$queryRaw`
        SELECT id, status, amount, custom_data AS "customData"
        FROM "invoices"
        WHERE "school_id" = ${schoolId}::uuid AND "id" = ${c.id}::uuid
        FOR UPDATE
      `;
      const row = locked[0];
      if (!row || row.status !== 'Pending') continue;
      actionable.push(c);
    }

    if (actionable.length === 0) {
      return { alreadyApplied: true, batch: null, carriedCount: 0, writtenOffCount: 0 };
    }

    const carryItems = actionable.filter((i) => (byStudentDecision.get(i.studentId)?.action || 'CARRY_FORWARD') === 'CARRY_FORWARD');
    const writeOffItems = actionable.filter((i) => byStudentDecision.get(i.studentId)?.action === 'WRITE_OFF');

    const systemStructure = carryItems.length
      ? await ensureCarryForwardStructure(schoolId, toYear, fromYear, tx)
      : null;

    const batch = await tx.feeYearCarryForward.create({
      data: {
        schoolId,
        fromYearId: fromYear.id,
        toYearId: toYear.id,
        status: 'APPLIED',
        targetDueDate: payload.targetDueDate,
        includeLateFee: Boolean(payload.includeLateFee),
        carriedCount: 0,
        carriedTotal: 0,
        writtenOffCount: 0,
        writtenOffTotal: 0,
        createdById: actorId(actor),
        createdByName: actorName(actor),
        notes: payload.notes || null
      }
    });

    let carriedPaise = 0;
    let writtenOffPaise = 0;

    for (const inv of carryItems) {
      const grossPaise = toPaise(inv.amount);
      const concPaise = (inv.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
      const netPaise = Math.max(0, grossPaise - concPaise);
      const lateFeePaise = payload.includeLateFee ? toPaise(inv.customData?.lateFee || 0) : 0;

      carriedPaise += netPaise;

      await tx.invoice.update({
        where: { schoolId_id: { schoolId, id: inv.id } },
        data: {
          status: 'CarriedForward',
          carryForwardBatchId: batch.id
        }
      });

      const feeLabel = `Previous Dues - ${fromYear.label} - ${inv.feeName}`.slice(0, 150);
      await tx.invoice.create({
        data: {
          schoolId,
          studentId: inv.studentId,
          feeStructureId: systemStructure.id,
          collectionPeriodId: null,
          academicYearId: toYear.id,
          carriedFromInvoiceId: inv.id,
          carryForwardBatchId: batch.id,
          feeName: feeLabel,
          amount: fromPaise(netPaise),
          dueDate: payload.targetDueDate,
          status: 'Pending',
          customData: {
            source: CARRY_FORWARD_SOURCE,
            carriedFromYearId: fromYear.id,
            carriedFromYearLabel: fromYear.label,
            originalInvoiceId: inv.id,
            originalFeeName: inv.feeName,
            ...(lateFeePaise > 0 ? { carriedLateFee: fromPaise(lateFeePaise) } : {})
          }
        }
      });
    }

    for (const inv of writeOffItems) {
      const grossPaise = toPaise(inv.amount);
      const concPaise = (inv.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
      const netPaise = Math.max(0, grossPaise - concPaise);
      const dec = byStudentDecision.get(inv.studentId);
      const reason = String(dec?.reason || '').trim();
      if (!reason) throw new ValidationError('Write-off reason is mandatory.');

      writtenOffPaise += netPaise;

      await tx.feeWriteOff.create({
        data: {
          schoolId,
          invoiceId: inv.id,
          studentId: inv.studentId,
          academicYearId: fromYear.id,
          batchId: batch.id,
          amount: fromPaise(netPaise),
          reason,
          writtenOffById: actorId(actor),
          writtenOffByName: actorName(actor),
          status: 'ACTIVE'
        }
      });

      await tx.invoice.update({
        where: { schoolId_id: { schoolId, id: inv.id } },
        data: {
          status: 'WrittenOff',
          carryForwardBatchId: batch.id
        }
      });
    }

    const updatedBatch = await tx.feeYearCarryForward.update({
      where: { schoolId_id: { schoolId, id: batch.id } },
      data: {
        carriedCount: carryItems.length,
        carriedTotal: fromPaise(carriedPaise),
        writtenOffCount: writeOffItems.length,
        writtenOffTotal: fromPaise(writtenOffPaise)
      }
    });

    const postReconFrom = await getYearReconciliation(schoolId, fromYear.id, actor, tx);
    const postReconTo = await getYearReconciliation(schoolId, toYear.id, actor, tx);
    if (!postReconFrom.balanced || !postReconTo.balanced) {
      throw new ConflictError(
        `Financial reconciliation failed after apply (from diff: ${postReconFrom.difference}, to diff: ${postReconTo.difference}). Transaction rolled back.`
      );
    }

    return {
      alreadyApplied: false,
      batch: updatedBatch,
      carriedCount: carryItems.length,
      carriedTotal: fromPaise(carriedPaise),
      writtenOffCount: writeOffItems.length,
      writtenOffTotal: fromPaise(writtenOffPaise),
      reconciliation: { fromYear: postReconFrom, toYear: postReconTo }
    };
  }, { maxWait: 15000, timeout: 45000 });

  if (!txResult.alreadyApplied && txResult.batch) {
    try {
      await createAuditLog({
        schoolId,
        entityType: 'FeeYearCarryForward',
        entityId: txResult.batch.id,
        actionPerformed: 'APPLY_FEE_YEAR_CARRY_FORWARD',
        userName: actorName(actor),
        userRole: actorRole(actor),
        modifiedFields: {
          fromYearId: fromYear.id,
          fromYearLabel: fromYear.label,
          toYearId: toYear.id,
          toYearLabel: toYear.label,
          carriedCount: txResult.carriedCount,
          carriedTotal: txResult.carriedTotal,
          writtenOffCount: txResult.writtenOffCount,
          writtenOffTotal: txResult.writtenOffTotal
        }
      });
    } catch (err) {
      console.error('[AUDIT LOG WARNING] Failed to record carry-forward apply audit log:', err.message);
    }
  }

  return txResult;
}

/**
 * Reverses a previously APPLIED carry-forward batch ONLY if all newly created opening-balance
 * invoices are still Pending and have zero Active concessions or payments.
 */
export async function reverseCarryForwardBatch(schoolId, batchId, body = {}, actor = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  assertStaffActor(actor);
  const reason = String(body?.reason || 'Reversed by administrator').trim();

  const txResult = await prisma.$transaction(async (tx) => {
    const batch = await tx.feeYearCarryForward.findFirst({
      where: { schoolId, id: batchId }
    });
    if (!batch) throw new NotFoundError('Carry-forward batch');
    if (batch.status !== 'APPLIED') {
      throw new ConflictError(`Batch is already ${batch.status}`);
    }

    const fromYear = await tx.academicYear.findFirst({
      where: { schoolId, id: batch.fromYearId },
      select: { id: true, label: true, status: true }
    });
    if (fromYear?.status === 'CLOSED') {
      throw new ConflictError(`Source academic year ${fromYear.label} is CLOSED. Reopen it before reversing this batch.`);
    }

    const newInvoices = await tx.invoice.findMany({
      where: {
        schoolId,
        carryForwardBatchId: batchId,
        carriedFromInvoiceId: { not: null }
      },
      select: { id: true, status: true, feeName: true, paidAt: true }
    });

    const settledOrModified = newInvoices.find((i) => i.status !== 'Pending' || i.paidAt);
    if (settledOrModified) {
      const reasonDetail =
        settledOrModified.status === 'Paid' || settledOrModified.paidAt
          ? 'has already been paid'
          : `has status '${settledOrModified.status}'`;
      throw new ConflictError(
        `Cannot reverse batch because carried invoice "${settledOrModified.feeName}" ${reasonDetail}.`
      );
    }

    if (newInvoices.length > 0) {
      const concCount = await tx.feeConcession.count({
        where: {
          schoolId,
          invoiceId: { in: newInvoices.map((i) => i.id) },
          status: 'Active'
        }
      });
      if (concCount > 0) {
        throw new ConflictError('Cannot reverse batch because one or more carried invoices already have an active concession.');
      }

      await tx.invoice.deleteMany({
        where: {
          schoolId,
          id: { in: newInvoices.map((i) => i.id) }
        }
      });
    }

    // Restore CarriedForward and WrittenOff source invoices back to Pending
    await tx.invoice.updateMany({
      where: {
        schoolId,
        carryForwardBatchId: batchId,
        carriedFromInvoiceId: null,
        status: { in: ['CarriedForward', 'WrittenOff'] }
      },
      data: {
        status: 'Pending',
        carryForwardBatchId: null
      }
    });

    await tx.feeWriteOff.updateMany({
      where: { schoolId, batchId, status: 'ACTIVE' },
      data: {
        status: 'REVERSED',
        reversedById: actorId(actor),
        reversedByName: actorName(actor),
        reversedAt: new Date(),
        reverseReason: reason
      }
    });

    const reversedBatch = await tx.feeYearCarryForward.update({
      where: { schoolId_id: { schoolId, id: batchId } },
      data: {
        status: 'REVERSED',
        reversedById: actorId(actor),
        reversedByName: actorName(actor),
        reversedAt: new Date(),
        reverseReason: reason
      }
    });

    const [reconFrom, reconTo] = await Promise.all([
      getYearReconciliation(schoolId, batch.fromYearId, actor, tx),
      getYearReconciliation(schoolId, batch.toYearId, actor, tx)
    ]);
    if (!reconFrom.balanced || !reconTo.balanced) {
      throw new ConflictError('Financial reconciliation check failed during batch reversal.');
    }

    return {
      batch: reversedBatch,
      restoredInvoicesCount: newInvoices.length + Number(batch.writtenOffCount || 0),
      reconciliation: { fromYear: reconFrom, toYear: reconTo }
    };
  }, { maxWait: 15000, timeout: 30000 });

  try {
    await createAuditLog({
      schoolId,
      entityType: 'FeeYearCarryForward',
      entityId: batchId,
      actionPerformed: 'REVERSE_FEE_YEAR_CARRY_FORWARD',
      userName: actorName(actor),
      userRole: actorRole(actor),
      modifiedFields: {
        status: { old: 'APPLIED', new: 'REVERSED' },
        reason,
        restoredInvoicesCount: txResult.restoredInvoicesCount
      }
    });
  } catch (err) {
    console.error('[AUDIT LOG WARNING] Failed to record carry-forward reverse audit log:', err.message);
  }

  return txResult;
}

/**
 * Reverses a single active FeeWriteOff back to Pending with mandatory reason and audit log.
 */
export async function reverseWriteOff(schoolId, writeOffId, body = {}, actor = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  assertStaffActor(actor);
  const reason = String(body?.reason || '').trim();
  if (!reason) throw new ValidationError('A reason is required to reverse a write-off.');

  const result = await prisma.$transaction(async (tx) => {
    const wo = await tx.feeWriteOff.findFirst({
      where: { schoolId, id: writeOffId }
    });
    if (!wo) throw new NotFoundError('FeeWriteOff');
    if (wo.status !== 'ACTIVE') {
      throw new ConflictError(`Write-off is already ${wo.status}`);
    }

    const inv = await tx.invoice.findFirst({
      where: { schoolId, id: wo.invoiceId },
      select: { id: true, status: true, academicYearId: true }
    });
    if (!inv || inv.status !== 'WrittenOff') {
      throw new ConflictError('Underlying invoice is not in WrittenOff state');
    }

    if (wo.academicYearId) {
      const yr = await tx.academicYear.findFirst({
        where: { schoolId, id: wo.academicYearId },
        select: { label: true, status: true }
      });
      if (yr?.status === 'CLOSED') {
        throw new ConflictError(`Academic year ${yr.label} is CLOSED. Reopen it before reversing a write-off.`);
      }
    }

    const updatedWriteOff = await tx.feeWriteOff.update({
      where: { schoolId_id: { schoolId, id: wo.id } },
      data: {
        status: 'REVERSED',
        reversedById: actorId(actor),
        reversedByName: actorName(actor),
        reversedAt: new Date(),
        reverseReason: reason
      }
    });

    await tx.invoice.update({
      where: { schoolId_id: { schoolId, id: inv.id } },
      data: { status: 'Pending', carryForwardBatchId: null }
    });

    const recon = wo.academicYearId
      ? await getYearReconciliation(schoolId, wo.academicYearId, actor, tx)
      : null;

    return { writeOff: updatedWriteOff, reconciliation: recon };
  });

  try {
    await createAuditLog({
      schoolId,
      entityType: 'FeeWriteOff',
      entityId: writeOffId,
      actionPerformed: 'REVERSE_FEE_WRITE_OFF',
      userName: actorName(actor),
      userRole: actorRole(actor),
      modifiedFields: {
        status: { old: 'ACTIVE', new: 'REVERSED' },
        invoiceStatus: { old: 'WrittenOff', new: 'Pending' },
        reason
      }
    });
  } catch (err) {
    console.error('[AUDIT LOG WARNING] Failed to record write-off reversal audit log:', err.message);
  }

  return result;
}

const fullStudentName = (st) => (st ? `${st.firstName}${st.lastName ? ` ${st.lastName}` : ''}`.trim() : '');

const formatLastEnrollment = (st) => {
  const latest = Array.isArray(st?.academicYearEnrollments) ? st.academicYearEnrollments[0] : null;
  if (latest) {
    return {
      academicYearId: latest.academicYearId || null,
      academicYearLabel: latest.academicYear?.label || null,
      className: latest.class?.name || st.class?.name || null,
      sectionName: latest.section?.name || st.section?.name || null,
      status: latest.status || null
    };
  }
  if (st?.class) {
    return {
      academicYearId: null,
      academicYearLabel: null,
      className: st.class.name || null,
      sectionName: st.section?.name || null,
      status: st.status || null
    };
  }
  return null;
};

const computeBatchReversibility = (batch, fromYear, carriedInvoices = [], activeConcessionCount = 0) => {
  const paidCount = carriedInvoices.filter((i) => i.status === 'Paid' || Boolean(i.paidAt)).length;
  const nonPendingCount = carriedInvoices.filter((i) => i.status !== 'Pending').length;
  const pendingCount = carriedInvoices.filter((i) => i.status === 'Pending').length;

  let reverseBlockReason = null;
  if (batch.status !== 'APPLIED') {
    reverseBlockReason = `Batch is already ${batch.status}.`;
  } else if (fromYear?.status === 'CLOSED') {
    reverseBlockReason = `Source academic year ${fromYear.label} is Closed. Reopen it before reversing.`;
  } else if (paidCount > 0) {
    reverseBlockReason = `Cannot reverse: ${paidCount} carried invoice(s) have already been paid.`;
  } else if (nonPendingCount > 0) {
    reverseBlockReason = `Cannot reverse: ${nonPendingCount} carried invoice(s) are no longer Pending.`;
  } else if (activeConcessionCount > 0) {
    reverseBlockReason = `Cannot reverse: active concession(s) exist on carried invoice(s).`;
  }

  return {
    paidCount,
    pendingCount,
    nonPendingCount,
    concessionCount: activeConcessionCount,
    canReverse: reverseBlockReason === null,
    reverseBlockReason
  };
};

/**
 * Lists carry-forward batches & active/reversed write-offs for a school.
 */
export async function listCarryForwardBatches(schoolId, query = {}, requester = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  assertStaffActor(requester);

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
  const skip = (page - 1) * limit;

  const where = {
    schoolId,
    ...(query.fromYearId ? { fromYearId: query.fromYearId } : {}),
    ...(query.toYearId ? { toYearId: query.toYearId } : {})
  };

  const [total, batches, writeOffs] = await Promise.all([
    prisma.feeYearCarryForward.count({ where }),
    prisma.feeYearCarryForward.findMany({
      where,
      skip,
      take: limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        fromYear: { select: { id: true, label: true, status: true, isCurrent: true, startDate: true } },
        toYear: { select: { id: true, label: true, status: true, isCurrent: true, startDate: true } }
      }
    }),
    prisma.feeWriteOff.findMany({
      where: {
        schoolId,
        ...(query.fromYearId ? { academicYearId: query.fromYearId } : {})
      },
      take: 50,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
        invoice: { select: { id: true, feeName: true, dueDate: true, status: true } },
        academicYear: { select: { id: true, label: true } }
      }
    })
  ]);

  const appliedIds = batches.filter((b) => b.status === 'APPLIED').map((b) => b.id);
  const batchCarriedInvoices = appliedIds.length
    ? await prisma.invoice.findMany({
        where: {
          schoolId,
          carryForwardBatchId: { in: appliedIds },
          carriedFromInvoiceId: { not: null }
        },
        select: { id: true, carryForwardBatchId: true, status: true, paidAt: true }
      })
    : [];

  const carriedByBatch = new Map();
  const carriedInvoiceIds = [];
  for (const inv of batchCarriedInvoices) {
    if (!carriedByBatch.has(inv.carryForwardBatchId)) carriedByBatch.set(inv.carryForwardBatchId, []);
    carriedByBatch.get(inv.carryForwardBatchId).push(inv);
    carriedInvoiceIds.push(inv.id);
  }

  let concessionCountByBatch = new Map();
  if (carriedInvoiceIds.length > 0 && prisma.feeConcession?.findMany) {
    const activeConcs = await prisma.feeConcession.findMany({
      where: { schoolId, invoiceId: { in: carriedInvoiceIds }, status: 'Active' },
      select: { invoiceId: true }
    });
    const invToBatch = new Map(batchCarriedInvoices.map((i) => [i.id, i.carryForwardBatchId]));
    for (const c of activeConcs) {
      const bId = invToBatch.get(c.invoiceId);
      if (bId) concessionCountByBatch.set(bId, (concessionCountByBatch.get(bId) || 0) + 1);
    }
  } else if (carriedInvoiceIds.length > 0 && prisma.feeConcession?.count) {
    for (const bId of appliedIds) {
      const ids = (carriedByBatch.get(bId) || []).map((i) => i.id);
      if (ids.length) {
        const cnt = await prisma.feeConcession.count({
          where: { schoolId, invoiceId: { in: ids }, status: 'Active' }
        });
        concessionCountByBatch.set(bId, cnt);
      }
    }
  }

  return {
    batches: batches.map((b) => {
      const invs = carriedByBatch.get(b.id) || [];
      const rev = computeBatchReversibility(b, b.fromYear, invs, concessionCountByBatch.get(b.id) || 0);
      return {
        ...b,
        carriedTotal: Number(b.carriedTotal || 0),
        writtenOffTotal: Number(b.writtenOffTotal || 0),
        paidCarriedCount: rev.paidCount,
        pendingCarriedCount: rev.pendingCount,
        concessionCarriedCount: rev.concessionCount,
        canReverse: rev.canReverse,
        reverseBlockReason: rev.reverseBlockReason
      };
    }),
    writeOffs: writeOffs.map((w) => ({
      ...w,
      amount: Number(w.amount || 0),
      studentName: w.student ? `${w.student.firstName}${w.student.lastName ? ` ${w.student.lastName}` : ''}` : ''
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1
    }
  };
}

/**
 * Retrieves full student & invoice line-item detail of a carry-forward batch (with write-offs),
 * reconciliation totals, reversibility status, and search/status filtering.
 */
export async function getCarryForwardBatchDetail(schoolId, batchId, query = {}, requester = null) {
  if (!schoolId) throw new TenantAccessError('Tenant context required');
  assertStaffActor(requester);

  const batch = await prisma.feeYearCarryForward.findFirst({
    where: { schoolId, id: batchId },
    include: {
      fromYear: { select: { id: true, label: true, status: true, isCurrent: true, startDate: true } },
      toYear: { select: { id: true, label: true, status: true, isCurrent: true, startDate: true } }
    }
  });
  if (!batch) throw new NotFoundError('Carry-forward batch');

  const [carriedInvoices, writeOffRows] = await Promise.all([
    prisma.invoice.findMany({
      where: { schoolId, carryForwardBatchId: batchId, carriedFromInvoiceId: { not: null } },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      include: {
        student: {
          select: {
            id: true,
            admissionNumber: true,
            firstName: true,
            lastName: true,
            status: true,
            class: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
            academicYearEnrollments: {
              where: { schoolId, isDraft: false },
              orderBy: [{ academicYear: { startDate: 'desc' } }, { createdAt: 'desc' }],
              take: 1,
              select: {
                academicYearId: true,
                status: true,
                class: { select: { name: true } },
                section: { select: { name: true } },
                academicYear: { select: { id: true, label: true } }
              }
            }
          }
        },
        carriedFromInvoice: {
          select: {
            id: true,
            feeName: true,
            amount: true,
            dueDate: true,
            status: true,
            academicYearId: true,
            academicYear: { select: { id: true, label: true } },
            feeStructure: {
              select: {
                academicYearId: true,
                academicYear: { select: { id: true, label: true } },
                feeCategory: { select: { name: true } }
              }
            },
            concessions: { where: { status: 'Active' }, select: { amount: true } }
          }
        },
        concessions: { where: { status: 'Active' }, select: { amount: true } }
      }
    }),
    prisma.feeWriteOff.findMany({
      where: { schoolId, batchId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        student: {
          select: {
            id: true,
            admissionNumber: true,
            firstName: true,
            lastName: true,
            status: true,
            class: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
            academicYearEnrollments: {
              where: { schoolId, isDraft: false },
              orderBy: [{ academicYear: { startDate: 'desc' } }, { createdAt: 'desc' }],
              take: 1,
              select: {
                academicYearId: true,
                status: true,
                class: { select: { name: true } },
                section: { select: { name: true } },
                academicYear: { select: { id: true, label: true } }
              }
            }
          }
        },
        invoice: {
          select: {
            id: true,
            feeName: true,
            amount: true,
            dueDate: true,
            status: true,
            academicYearId: true,
            academicYear: { select: { id: true, label: true } },
            feeStructure: {
              select: {
                academicYearId: true,
                academicYear: { select: { id: true, label: true } }
              }
            },
            concessions: { where: { status: 'Active' }, select: { amount: true } }
          }
        },
        academicYear: { select: { id: true, label: true } }
      }
    })
  ]);

  const carriedIds = carriedInvoices.map((i) => i.id);
  const concessionCount = carriedIds.length
    ? await prisma.feeConcession.count({
        where: { schoolId, invoiceId: { in: carriedIds }, status: 'Active' }
      })
    : 0;

  const reversibility = computeBatchReversibility(batch, batch.fromYear, carriedInvoices, concessionCount);

  let expectedPaise = 0;
  let collectedPaise = 0;
  let pendingPaise = 0;
  let writtenOffPaise = 0;

  const allItems = [];

  for (const inv of carriedInvoices) {
    const grossPaise = toPaise(inv.amount);
    const concPaise = (inv.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const netPaise = Math.max(0, grossPaise - concPaise);

    expectedPaise += netPaise;
    if (inv.status === 'Paid') collectedPaise += netPaise;
    else if (inv.status === 'Pending') pendingPaise += netPaise;

    const orig = inv.carriedFromInvoice;
    const origGross = toPaise(orig?.amount ?? inv.amount);
    const origConc = (orig?.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const origNet = Math.max(0, origGross - origConc);
    const lastEnrollment = formatLastEnrollment(inv.student);
    const classSection = lastEnrollment
      ? [lastEnrollment.className, lastEnrollment.sectionName].filter(Boolean).join(' - ')
      : [inv.student?.class?.name, inv.student?.section?.name].filter(Boolean).join(' - ');

    allItems.push({
      id: inv.id,
      entryType: 'CARRIED_FORWARD',
      studentId: inv.studentId,
      studentName: fullStudentName(inv.student),
      admissionNumber: inv.student?.admissionNumber || '',
      studentStatus: inv.student?.status || null,
      classSection: classSection || null,
      lastEnrollment,
      originalInvoice: {
        id: orig?.id || inv.carriedFromInvoiceId,
        feeName: orig?.feeName || inv.customData?.originalFeeName || inv.feeName,
        academicYearId: orig?.academicYearId || orig?.feeStructure?.academicYearId || batch.fromYearId,
        academicYearLabel:
          orig?.academicYear?.label ||
          orig?.feeStructure?.academicYear?.label ||
          batch.fromYear?.label ||
          null,
        dueDate: orig?.dueDate || inv.dueDate,
        grossAmount: fromPaise(origGross),
        concessionAmount: fromPaise(origConc),
        netAmount: fromPaise(origNet),
        status: orig?.status || 'CarriedForward'
      },
      carriedInvoice: {
        id: inv.id,
        feeName: inv.feeName,
        academicYearId: inv.academicYearId || batch.toYearId,
        academicYearLabel: batch.toYear?.label || null,
        dueDate: inv.dueDate,
        amount: fromPaise(grossPaise),
        concessionAmount: fromPaise(concPaise),
        netAmount: fromPaise(netPaise),
        status: inv.status,
        paidAt: inv.paidAt || null,
        paymentMode: inv.paymentMode || null,
        transactionReference: inv.transactionReference || null,
        receiptNumber: inv.receiptNumber || null
      },
      writeOff: null
    });
  }

  for (const w of writeOffRows) {
    const woPaise = toPaise(w.amount);
    if (w.status === 'ACTIVE') writtenOffPaise += woPaise;

    const orig = w.invoice;
    const origGross = toPaise(orig?.amount ?? w.amount);
    const origConc = (orig?.concessions || []).reduce((s, c) => s + toPaise(c.amount), 0);
    const origNet = Math.max(0, origGross - origConc);
    const lastEnrollment = formatLastEnrollment(w.student);
    const classSection = lastEnrollment
      ? [lastEnrollment.className, lastEnrollment.sectionName].filter(Boolean).join(' - ')
      : [w.student?.class?.name, w.student?.section?.name].filter(Boolean).join(' - ');

    allItems.push({
      id: w.id,
      entryType: 'WRITE_OFF',
      studentId: w.studentId,
      studentName: fullStudentName(w.student),
      admissionNumber: w.student?.admissionNumber || '',
      studentStatus: w.student?.status || null,
      classSection: classSection || null,
      lastEnrollment,
      originalInvoice: {
        id: orig?.id || w.invoiceId,
        feeName: orig?.feeName || 'Fee',
        academicYearId: orig?.academicYearId || w.academicYearId || batch.fromYearId,
        academicYearLabel: orig?.academicYear?.label || w.academicYear?.label || batch.fromYear?.label || null,
        dueDate: orig?.dueDate || null,
        grossAmount: fromPaise(origGross),
        concessionAmount: fromPaise(origConc),
        netAmount: fromPaise(origNet),
        status: orig?.status || 'WrittenOff'
      },
      carriedInvoice: null,
      writeOff: {
        id: w.id,
        amount: fromPaise(woPaise),
        reason: w.reason,
        status: w.status,
        writtenOffByName: w.writtenOffByName,
        createdAt: w.createdAt,
        reversedAt: w.reversedAt || null,
        reverseReason: w.reverseReason || null
      }
    });
  }

  const filterMode = String(query.filter || 'ALL').toUpperCase();
  const searchTerm = String(query.search || '').trim().toLowerCase();

  const filteredItems = allItems.filter((item) => {
    if (filterMode === 'CARRIED' && item.entryType !== 'CARRIED_FORWARD') return false;
    if (filterMode === 'WRITTEN_OFF' && item.entryType !== 'WRITE_OFF') return false;
    if (filterMode === 'PENDING' && !(item.entryType === 'CARRIED_FORWARD' && item.carriedInvoice?.status === 'Pending')) return false;
    if (filterMode === 'PAID' && !(item.entryType === 'CARRIED_FORWARD' && item.carriedInvoice?.status === 'Paid')) return false;

    if (searchTerm) {
      const hay = [
        item.studentName,
        item.admissionNumber,
        item.originalInvoice?.feeName,
        item.carriedInvoice?.feeName,
        item.classSection
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  });

  return {
    batch: {
      ...batch,
      carriedTotal: Number(batch.carriedTotal || 0),
      writtenOffTotal: Number(batch.writtenOffTotal || 0),
      ...reversibility
    },
    reconciliation: {
      totalCarriedExpected: fromPaise(expectedPaise),
      totalCollected: fromPaise(collectedPaise),
      totalPending: fromPaise(pendingPaise),
      totalWrittenOff: fromPaise(writtenOffPaise),
      carriedCount: carriedInvoices.length,
      paidCount: reversibility.paidCount,
      pendingCount: reversibility.pendingCount,
      writtenOffCount: writeOffRows.length,
      totalItems: allItems.length
    },
    items: filteredItems
  };
}
