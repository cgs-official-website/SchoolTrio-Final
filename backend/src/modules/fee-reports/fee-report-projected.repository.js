import { prisma } from '../../database/prisma.client.js';
import { reportStructureYearWhere } from './report-year.helper.js';

const toPaise = (v) => Math.round(Number(v || 0) * 100);
const fromPaise = (p) => p / 100;

/**
 * Structure-based read-only projection for UPCOMING academic years (not yet invoiced).
 * Strictly isolated in this Structure-based repository; never mixes Invoice-based helpers.
 */
export async function findProjectedAnalysisStructures(schoolId, yearCtx, tx = prisma) {
  if (!yearCtx?.isUpcomingYear || !yearCtx?.targetYear) {
    return null;
  }

  const [structures, enrollments] = await Promise.all([
    tx.feeStructure.findMany({
      where: {
        schoolId,
        ...reportStructureYearWhere(yearCtx)
      },
      select: {
        id: true,
        name: true,
        amount: true,
        dueDate: true,
        targetType: true,
        targetIds: true,
        classId: true,
        gender: true,
        feeCategory: { select: { id: true, name: true, categoryType: true } }
      }
    }),
    tx.studentAcademicYearEnrollment.findMany({
      where: {
        schoolId,
        academicYearId: yearCtx.targetYear.id,
        isDraft: false,
        status: { in: ['ACTIVE', 'PROMOTED', 'RETAINED'] }
      },
      select: {
        studentId: true,
        classId: true,
        sectionId: true,
        student: { select: { gender: true } }
      }
    })
  ]);

  let totalPaise = 0;
  const byCategoryMap = new Map();

  for (const fs of structures) {
    const unitPaise = toPaise(fs.amount);
    const targetIds = Array.isArray(fs.targetIds) && fs.targetIds.length > 0
      ? fs.targetIds
      : fs.classId
        ? [fs.classId]
        : [];
    const targetSet = new Set(targetIds);
    const normGender = fs.gender ? String(fs.gender).trim().toLowerCase() : null;

    let matched = 0;
    for (const en of enrollments) {
      if (normGender && String(en.student?.gender || '').trim().toLowerCase() !== normGender) {
        continue;
      }
      if (fs.targetType === 'ALL_STUDENT') matched += 1;
      else if (fs.targetType === 'CLASS' && targetSet.has(en.classId)) matched += 1;
      else if (fs.targetType === 'SECTION' && targetSet.has(en.sectionId)) matched += 1;
      else if (fs.targetType === 'STUDENT' && targetSet.has(en.studentId)) matched += 1;
    }

    const structPaise = unitPaise * matched;
    totalPaise += structPaise;
    const catName = fs.feeCategory?.name || fs.name || 'Other';
    const prev = byCategoryMap.get(catName) || { name: catName, paise: 0, structures: 0, matchedStudents: 0 };
    prev.paise += structPaise;
    prev.structures += 1;
    prev.matchedStudents += matched;
    byCategoryMap.set(catName, prev);
  }

  return {
    isProjected: true,
    label: `Projected for ${yearCtx.targetYear.label} (not yet invoiced)`,
    academicYearId: yearCtx.targetYear.id,
    academicYearName: yearCtx.targetYear.label,
    structureCount: structures.length,
    confirmedEnrollmentCount: enrollments.length,
    projectedAmount: fromPaise(totalPaise),
    byCategory: [...byCategoryMap.values()].map((g) => ({
      name: g.name,
      projectedAmount: fromPaise(g.paise),
      structureCount: g.structures,
      matchedStudents: g.matchedStudents
    }))
  };
}
