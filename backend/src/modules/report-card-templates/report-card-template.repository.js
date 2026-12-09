import { prisma } from '../../database/prisma.client.js';

export async function findExactTemplate(schoolId, templateType = 'report_card', classId = null, examId = null, tx = prisma) {
  return tx.reportCardTemplate.findFirst({
    where: { schoolId, templateType, classId: classId || null, examId: examId || null }
  });
}

/**
 * Returns the ids of every examination that is the "same exam" as the given one:
 * same school, name (case-insensitive), academic year and term. The same exam
 * (e.g. "Mid Term") is stored as one row per class/section, but all of those rows
 * share a single report card template.
 */
export async function resolveEquivalentExamIds(schoolId, examId, tx = prisma) {
  if (!examId) return [];
  const exam = await tx.examination.findFirst({
    where: { id: examId, schoolId },
    select: { name: true, academicYear: true, term: true }
  });
  if (!exam) return [examId];
  const siblings = await tx.examination.findMany({
    where: {
      schoolId,
      academicYear: exam.academicYear,
      name: { equals: (exam.name || '').trim(), mode: 'insensitive' },
      term: exam.term ? { equals: exam.term.trim(), mode: 'insensitive' } : null
    },
    select: { id: true }
  });
  return [...new Set([examId, ...siblings.map((x) => x.id)])];
}

/**
 * Finds the template saved for (classId, any equivalent exam). The exact examId wins;
 * otherwise the most recently updated template of an equivalent exam is used.
 */
async function findExamScopedTemplate(schoolId, templateType, classId, examId, examIds, tx = prisma) {
  const exact = await findExactTemplate(schoolId, templateType, classId, examId, tx);
  if (exact) return exact;
  const others = examIds.filter((id) => id !== examId);
  if (others.length === 0) return null;
  return tx.reportCardTemplate.findFirst({
    where: { schoolId, templateType, classId: classId || null, examId: { in: others } },
    orderBy: { updatedAt: 'desc' }
  });
}

export async function findBestTemplate(schoolId, templateType = 'report_card', { classId = null, examId = null } = {}, tx = prisma) {
  const examIds = examId ? await resolveEquivalentExamIds(schoolId, examId, tx) : [];
  const candidates = [];
  if (examId && classId) candidates.push({ classId, examId });
  if (examId) candidates.push({ classId: null, examId });
  if (classId) candidates.push({ classId, examId: null });
  candidates.push({ classId: null, examId: null });
  for (const c of candidates) {
    const t = c.examId
      ? await findExamScopedTemplate(schoolId, templateType, c.classId, c.examId, examIds, tx)
      : await findExactTemplate(schoolId, templateType, c.classId, null, tx);
    if (t) return t;
  }
  return null;
}

export async function findTemplateByType(schoolId, templateType = 'report_card', tx = prisma) {
  return findExactTemplate(schoolId, templateType, null, null, tx);
}

export async function findTemplateById(schoolId, id, tx = prisma) {
  return tx.reportCardTemplate.findFirst({ where: { id, schoolId } });
}

export async function upsertTemplate(schoolId, templateType, config, scope = {}, tx = prisma) {
  const classId = scope.classId || null;
  const examId = scope.examId || null;
  const examIds = examId ? await resolveEquivalentExamIds(schoolId, examId, tx) : [];
  const existing = examId
    ? await findExamScopedTemplate(schoolId, templateType, classId, examId, examIds, tx)
    : await findExactTemplate(schoolId, templateType, classId, null, tx);
  if (existing) {
    return tx.reportCardTemplate.update({
      where: { schoolId_id: { schoolId, id: existing.id } },
      data: { config }
    });
  }
  return tx.reportCardTemplate.create({ data: { schoolId, templateType, classId, examId, config } });
}

export async function deleteTemplate(schoolId, templateType, scope = {}, tx = prisma) {
  const examId = scope.examId || null;
  const examIds = examId ? await resolveEquivalentExamIds(schoolId, examId, tx) : [];
  return tx.reportCardTemplate.deleteMany({
    where: {
      schoolId,
      templateType,
      classId: scope.classId || null,
      examId: examId ? { in: examIds } : null
    }
  });
}