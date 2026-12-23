import { prisma } from '../../database/prisma.client.js';
import { getYearPolicy, assertYearWritable } from '../academic-years/academic-year.service.js';
import { ValidationError } from '../../utils/app-error.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ISO_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Returns 'YYYY-MM' from an explicit period ("2026-11") or month text ("November 2026", "Nov 2026"). Null if unreadable. */
export function toPayPeriod({ period, month } = {}) {
  const p = String(period || '').trim();
  if (ISO_MONTH.test(p)) return p;
  const text = String(month || '').trim();
  if (ISO_MONTH.test(text)) return text;
  const m = text.match(/^([A-Za-z]{3,9})\.?\s*,?\s*(\d{4})$/);
  if (m) {
    const idx = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (idx >= 0) return `${m[2]}-${String(idx + 1).padStart(2, '0')}`;
  }
  return null;
}

/**
 * The academic year a pay month belongs to: the latest year that starts on or before the 1st of that month.
 * Months in the gap after a year ends (up to 3 months) stay with that year.
 */
export async function findYearForPayPeriod(schoolId, payPeriod, tx = prisma) {
  if (!payPeriod) return null;
  const year = await tx.academicYear.findFirst({
    where: { schoolId, startDate: { lte: `${payPeriod}-01` } },
    orderBy: { startDate: 'desc' }
  });
  if (!year) return null;
  const endP = year.endDate.slice(0, 7);
  const diff =
    (Number(payPeriod.slice(0, 4)) - Number(endP.slice(0, 4))) * 12 +
    (Number(payPeriod.slice(5, 7)) - Number(endP.slice(5, 7)));
  return diff > 3 ? null : year;
}

/** Works out the pay month and year for a new payroll record, and blocks closed or missing years when filtering is on. */
export async function resolveYearForNewPayroll(schoolId, { period, month }, tx = prisma) {
  const payPeriod = toPayPeriod({ period, month });
  const policy = await getYearPolicy(schoolId, tx);

  if (!payPeriod) {
    if (policy.scopingEnabled) {
      throw new ValidationError('Could not read the payroll month. Use a name such as "November 2026".');
    }
    return { payPeriod: null, year: null };
  }

  const year = await findYearForPayPeriod(schoolId, payPeriod, tx);
  if (policy.scopingEnabled && !year) {
    throw new ValidationError(`No academic year covers ${month}. Create that academic year in Environment Setup first.`);
  }
  if (year) await assertYearWritable(schoolId, year.label, tx);
  return { payPeriod, year };
}

/** Blocks changes to a payroll record that belongs to a closed academic year (only when filtering is on). */
export async function assertPayrollYearWritable(schoolId, academicYearId, tx = prisma) {
  if (!academicYearId) return;
  const year = await tx.academicYear.findFirst({
    where: { schoolId, id: academicYearId },
    select: { label: true }
  });
  if (year) await assertYearWritable(schoolId, year.label, tx);
}