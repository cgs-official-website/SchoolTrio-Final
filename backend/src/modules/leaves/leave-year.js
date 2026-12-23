import { prisma } from '../../database/prisma.client.js';
import { findYearForDate, assertYearWritable } from '../academic-years/academic-year.service.js';

/**
 * The dates a year covers for leave: from its start until the day before the next year starts.
 * The earliest year also takes in anything dated before it. Returns null when year filtering is off.
 */
export async function getYearWindow(schoolId, yearScope, tx = prisma) {
  if (!yearScope) return null;

  const [next, previous] = await Promise.all([
    tx.academicYear.findFirst({
      where: { schoolId, startDate: { gt: yearScope.startDate } },
      orderBy: { startDate: 'asc' },
      select: { startDate: true }
    }),
    tx.academicYear.findFirst({
      where: { schoolId, startDate: { lt: yearScope.startDate } },
      select: { id: true }
    })
  ]);

  let endDate = yearScope.endDate;
  if (next) {
    const d = new Date(`${next.startDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    endDate = d.toISOString().slice(0, 10);
  }

  return { startDate: previous ? yearScope.startDate : '1900-01-01', endDate };
}

/** Blocks changes to a leave dated in a closed academic year (only when year filtering is on). */
export async function assertLeaveDateWritable(schoolId, dateStr, tx = prisma) {
  if (!dateStr) return;
  const year = await findYearForDate(schoolId, dateStr, tx);
  if (year) await assertYearWritable(schoolId, year.label, tx);
}