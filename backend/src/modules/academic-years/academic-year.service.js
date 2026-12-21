import { prisma } from '../../database/prisma.client.js';
import * as settingsRepo from '../settings/settings.repository.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/app-error.js';
import { REGEX } from '../../config/constants.js';
import { syncOperationalAssignmentsForCurrentYear } from './year-setup.helper.js';
import { guardTransportYearActivation, activateTransportYear } from '../transport/transport.year.service.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeYearLabel(input) {
  if (!input) return null;
  const s = String(input).trim();
  let m = s.match(/^(\d{4})\s*-\s*(\d{4})$/);
  if (m) return Number(m[2]) === Number(m[1]) + 1 ? `${m[1]}-${m[2]}` : null;
  m = s.match(/^(\d{4})\s*-\s*(\d{2})$/);
  if (m) {
    const start = Number(m[1]);
    let end = Math.floor(start / 100) * 100 + Number(m[2]);
    if (end < start) end += 100;
    return end === start + 1 ? `${start}-${end}` : null;
  }
  return null;
}

export function fallbackLabelForDate(dateStr = null) {
  const d = dateStr ? new Date(dateStr) : new Date();
  const start = d.getMonth() < 3 ? d.getFullYear() - 1 : d.getFullYear();
  return `${start}-${start + 1}`;
}

export function labelFromDates(startDate, endDate) {
  if (!DATE_RE.test(String(startDate)) || !DATE_RE.test(String(endDate))) {
    throw new ValidationError('Dates must be in YYYY-MM-DD format');
  }
  if (endDate <= startDate) throw new ValidationError('End date must be after the start date');
  const s = Number(startDate.slice(0, 4));
  const e = Number(endDate.slice(0, 4));
  if (e !== s + 1) {
    throw new ValidationError(
      'An academic year must end in the calendar year after it starts (for example 1 June 2026 to 31 March 2027)'
    );
  }
  return `${s}-${e}`;
}

const toDto = (y) => ({
  id: y.id,
  label: y.label,
  startDate: y.startDate,
  endDate: y.endDate,
  status: y.status,
  isCurrent: y.isCurrent,
  closedAt: y.closedAt instanceof Date ? y.closedAt.toISOString() : y.closedAt
});

export async function findYearForDate(schoolId, dateStr, tx = prisma) {
  const d = String(dateStr).slice(0, 10);
  return tx.academicYear.findFirst({
    where: { schoolId, startDate: { lte: d }, endDate: { gte: d } }
  });
}

export async function findYearByLabel(schoolId, label, tx = prisma) {
  const normalized = normalizeYearLabel(label);
  if (!normalized) return null;
  return tx.academicYear.findFirst({ where: { schoolId, label: normalized } });
}

export async function findYearByIdOrLabel(schoolId, value, tx = prisma) {
  if (!value) return null;
  if (REGEX.UUID.test(String(value))) {
    return tx.academicYear.findFirst({ where: { schoolId, id: String(value) } });
  }
  return findYearByLabel(schoolId, value, tx);
}

export async function ensureCurrentYear(schoolId, tx = prisma) {
  const current = await tx.academicYear.findFirst({ where: { schoolId, isCurrent: true } });
  if (current) return current;

  const setting = await settingsRepo.findSetting(schoolId, 'academicConfig', tx);
  const label = normalizeYearLabel(setting?.data?.currentYear) || fallbackLabelForDate();
  const [s, e] = label.split('-');
  try {
    const existing = await tx.academicYear.findFirst({ where: { schoolId, label } });
    if (existing) {
      return await tx.academicYear.update({
        where: { id: existing.id },
        data: { isCurrent: true, status: 'ACTIVE' }
      });
    }
    return await tx.academicYear.create({
      data: { schoolId, label, startDate: `${s}-04-01`, endDate: `${e}-03-31`, status: 'ACTIVE', isCurrent: true }
    });
  } catch (err) {
    const again = await tx.academicYear.findFirst({ where: { schoolId, isCurrent: true } });
    if (again) return again;
    throw err;
  }
}


async function audit(schoolId, actor, action, year, extra = {}, tx = prisma) {
  await createAuditLog(
    {
      schoolId,
      entityType: 'AcademicYear',
      entityId: year.id,
      actionPerformed: action,
      userName: actor?.email || 'System',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields: { label: year.label, ...extra }
    },
    tx
  );
}

async function assertNoOverlap(schoolId, startDate, endDate, ignoreId, tx) {
  const clash = await tx.academicYear.findFirst({
    where: {
      schoolId,
      ...(ignoreId && { id: { not: ignoreId } }),
      startDate: { lte: endDate },
      endDate: { gte: startDate }
    }
  });
  if (clash) throw new ConflictError(`These dates overlap with academic year ${clash.label}`);
}

async function getOwned(schoolId, id, tx = prisma) {
  const year = await tx.academicYear.findFirst({ where: { schoolId, id } });
  if (!year) throw new NotFoundError('Academic year not found');
  return year;
}

async function makeCurrent(schoolId, year, tx, syncSetting = true, actor = null, inTx = false) {
  // Ensure syncCurrentFromSetting / direct callers still execute inside an atomic transaction
  // so a failed transport activation rolls back year flags and settings (A4).
  if (!inTx && tx === prisma && typeof prisma.$transaction === 'function') {
    return prisma.$transaction(
      (innerTx) => makeCurrent(schoolId, year, innerTx, syncSetting, actor, true),
      { maxWait: 10000, timeout: 45000 }
    );
  }

  // A2 guard: reject DRAFT/incomplete transport setup BEFORE modifying any AcademicYear flags
  if (tx.transportYearSetup?.findFirst) {
    await guardTransportYearActivation(schoolId, year.id, tx);
  }

  const previousCurrent = await tx.academicYear.findFirst({
    where: { schoolId, isCurrent: true, id: { not: year.id } },
    select: { id: true }
  });

  await tx.academicYear.updateMany({
    where: { schoolId, isCurrent: true, id: { not: year.id } },
    data: { isCurrent: false }
  });
  const updated = await tx.academicYear.update({
    where: { id: year.id },
    data: { isCurrent: true, status: 'ACTIVE', closedAt: null }
  });
  await syncOperationalAssignmentsForCurrentYear(schoolId, updated.id, tx);

  // A1 / A3 / A5 / A6: run transport activation inside same transaction
  if (tx.transportYearSetup?.findFirst) {
    await activateTransportYear(schoolId, updated.id, tx, actor, previousCurrent?.id || null);
  }

  if (syncSetting) {
    const setting = await settingsRepo.findSetting(schoolId, 'academicConfig', tx);
    await settingsRepo.upsertSetting(
      schoolId,
      'academicConfig',
      { ...(setting?.data || {}), currentYear: year.label },
      tx
    );
  }
  return updated;
}

export async function listYears(schoolId) {
  await ensureCurrentYear(schoolId);
  const rows = await prisma.academicYear.findMany({ where: { schoolId }, orderBy: { startDate: 'desc' } });
  return rows.map(toDto);
}

export async function createYear(schoolId, { startDate, endDate }, actor) {
  const label = labelFromDates(startDate, endDate);
  return prisma.$transaction(async (tx) => {
    await assertNoOverlap(schoolId, startDate, endDate, null, tx);
    if (await tx.academicYear.findFirst({ where: { schoolId, label } })) {
      throw new ConflictError(`Academic year ${label} already exists`);
    }
    const year = await tx.academicYear.create({
      data: { schoolId, label, startDate, endDate, status: 'UPCOMING' }
    });
    await audit(schoolId, actor, 'CREATE_ACADEMIC_YEAR', year, { startDate, endDate }, tx);
    return toDto(year);
  });
}

export async function updateYear(schoolId, id, data, actor) {
  return prisma.$transaction(async (tx) => {
    const year = await getOwned(schoolId, id, tx);
    if (year.status === 'CLOSED') {
      throw new ConflictError('A closed academic year cannot be edited. Reopen it first.');
    }
    const startDate = data.startDate ?? year.startDate;
    const endDate = data.endDate ?? year.endDate;
    if (labelFromDates(startDate, endDate) !== year.label) {
      throw new ValidationError(`Dates must stay within ${year.label}. Create a new year instead.`);
    }
    await assertNoOverlap(schoolId, startDate, endDate, id, tx);
    const updated = await tx.academicYear.update({ where: { id }, data: { startDate, endDate } });
    await audit(schoolId, actor, 'UPDATE_ACADEMIC_YEAR', updated, { startDate, endDate }, tx);
    return toDto(updated);
  });
}

export async function setCurrentYear(schoolId, id, actor) {
  return prisma.$transaction(async (tx) => {
    const year = await getOwned(schoolId, id, tx);
    const updated = await makeCurrent(schoolId, year, tx, true, actor);
    await audit(schoolId, actor, 'SET_CURRENT_ACADEMIC_YEAR', updated, {}, tx);
    return toDto(updated);
  }, { maxWait: 10000, timeout: 45000 });
}

export async function closeYear(schoolId, id, actor) {
  return prisma.$transaction(async (tx) => {
    const year = await getOwned(schoolId, id, tx);
    if (year.isCurrent) {
      throw new ConflictError('Switch the current year to another year before closing this one.');
    }
    const updated = await tx.academicYear.update({
      where: { id },
      data: { status: 'CLOSED', closedAt: new Date() }
    });
    await audit(schoolId, actor, 'CLOSE_ACADEMIC_YEAR', updated, {}, tx);
    return toDto(updated);
  });
}

export async function reopenYear(schoolId, id, actor) {
  return prisma.$transaction(async (tx) => {
    await getOwned(schoolId, id, tx);
    const updated = await tx.academicYear.update({ where: { id }, data: { status: 'ACTIVE', closedAt: null } });
    await audit(schoolId, actor, 'REOPEN_ACADEMIC_YEAR', updated, {}, tx);
    return toDto(updated);
  });
}

/** Keeps the old "current year" box in Environment Setup working: it now switches the real current year. */
export async function syncCurrentFromSetting(schoolId, rawLabel, tx = prisma) {
  const label = normalizeYearLabel(rawLabel);
  if (!label) return null;
  let year = await tx.academicYear.findFirst({ where: { schoolId, label } });
  if (!year) {
    const [s, e] = label.split('-');
    year = await tx.academicYear.create({
      data: { schoolId, label, startDate: `${s}-04-01`, endDate: `${e}-03-31`, status: 'ACTIVE' }
    });
  }
  // Avoid heavy school-wide operational re-sync on every settings save when already current
  if (year.isCurrent && year.status === 'ACTIVE' && year.closedAt === null) {
    return year;
  }
  return makeCurrent(schoolId, year, tx, false);
}

export async function getYearPolicy(schoolId, tx = prisma) {
  const setting = await settingsRepo.findSetting(schoolId, 'academicConfig', tx);
  const d = setting?.data || {};
  return {
    scopingEnabled: d.yearScopingEnabled === true,
    // Feature removed: teachers never get past-year access via settings
    teachersCanViewPast: false
  };
}

export async function assertYearWritable(schoolId, yearLabel, tx = prisma) {
  const label = normalizeYearLabel(yearLabel);
  if (!label) return;
  const policy = await getYearPolicy(schoolId, tx);
  if (!policy.scopingEnabled) return;
  const year = await tx.academicYear.findFirst({ where: { schoolId, label } });
  if (year?.status === 'CLOSED') {
    throw new ConflictError(`Academic year ${year.label} is closed. Reopen it to make changes.`);
  }
}

async function labelForRecord(schoolId, yearLabel, date, tx) {
  if (yearLabel) return yearLabel;
  if (date) return (await findYearForDate(schoolId, date, tx))?.label || null;
  return null;
}

export async function assertExamWritable(schoolId, examId, tx = prisma) {
  if (!schoolId || !examId) return;
  const exam = await tx.examination.findFirst({
    where: { schoolId, id: examId },
    select: { academicYear: true }
  });
  if (exam) await assertYearWritable(schoolId, exam.academicYear, tx);
}

export async function assertAssessmentWritable(schoolId, assessmentId, tx = prisma) {
  if (!schoolId || !assessmentId) return;
  const a = await tx.assessment.findFirst({
    where: { schoolId, id: assessmentId },
    select: { date: true, exam: { select: { academicYear: true } } }
  });
  if (!a) return;
  const label = await labelForRecord(schoolId, a.exam?.academicYear, a.date, tx);
  await assertYearWritable(schoolId, label, tx);
}

export async function assertAssessmentInputWritable(schoolId, data = {}, tx = prisma) {
  if (!schoolId) return;
  if (data.examId) return assertExamWritable(schoolId, data.examId, tx);
  if (data.date) {
    const label = await labelForRecord(schoolId, null, data.date, tx);
    await assertYearWritable(schoolId, label, tx);
  }
}

export async function reportCardYearWhere(schoolId, yearScope) {
  if (!yearScope) return null;
  const exams = await prisma.examination.findMany({
    where: { schoolId, academicYearId: yearScope.id },
    select: { id: true }
  });
  return {
    OR: [
      { examId: { in: exams.map((e) => e.id) } },
      {
        examId: null,
        publishedAt: {
          gte: new Date(`${yearScope.startDate}T00:00:00.000Z`),
          lte: new Date(`${yearScope.endDate}T23:59:59.999Z`)
        }
      }
    ]
  };
}

export async function assertDateWritable(schoolId, dateStr, tx = prisma) {
  if (!schoolId || !dateStr) return;
  const year = await findYearForDate(schoolId, dateStr, tx);
  if (year) await assertYearWritable(schoolId, year.label, tx);
}