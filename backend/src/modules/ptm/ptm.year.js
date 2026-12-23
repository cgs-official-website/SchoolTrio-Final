import { prisma } from '../../database/prisma.client.js';
import { getYearPolicy } from '../academic-years/academic-year.service.js';
import { ConflictError } from '../../utils/app-error.js';

const allYears = (schoolId, tx) =>
  tx.academicYear.findMany({ where: { schoolId }, orderBy: { startDate: 'asc' } });

/**
 * Date filter for the selected year, or null for no filter.
 * A year runs until the next one starts, so meetings in a gap (April, May) are never lost.
 * The current year also shows every upcoming meeting.
 */
export async function ptmYearWhere(schoolId, yearScope, todayStr, tx = prisma) {
  if (!yearScope) return null;
  const years = await allYears(schoolId, tx);
  const i = years.findIndex((y) => y.id === yearScope.id);
  if (i < 0) return null;

  const date = {
    ...(i > 0 && { gte: years[i].startDate }),
    ...(years[i + 1] && { lt: years[i + 1].startDate })
  };
  if (!Object.keys(date).length) return null;
  return yearScope.isCurrent ? { OR: [{ date }, { date: { gte: todayStr } }] } : { date };
}

/** Blocks booking or changing a meeting that falls in a closed year. */
export async function assertPtmDateOpen(schoolId, dateStr, tx = prisma) {
  const { scopingEnabled } = await getYearPolicy(schoolId, tx);
  if (!scopingEnabled) return;
  const years = await allYears(schoolId, tx);
  const year = years.filter((y) => y.startDate <= dateStr).pop() || years[0];
  if (year?.status === 'CLOSED') {
    throw new ConflictError(`Academic year ${year.label} is closed. Its meetings are view-only.`);
  }
}