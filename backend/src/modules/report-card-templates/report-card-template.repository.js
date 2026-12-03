import { prisma } from '../../database/prisma.client.js';

export async function findExactTemplate(schoolId, templateType = 'report_card', classId = null, examId = null, tx = prisma) {
  return tx.reportCardTemplate.findFirst({
    where: { schoolId, templateType, classId: classId || null, examId: examId || null }
  });
}

export async function findBestTemplate(schoolId, templateType = 'report_card', { classId = null, examId = null } = {}, tx = prisma) {
  const candidates = [];
  if (examId && classId) candidates.push({ classId, examId });
  if (examId) candidates.push({ classId: null, examId });
  if (classId) candidates.push({ classId, examId: null });
  candidates.push({ classId: null, examId: null });
  for (const c of candidates) {
    const t = await findExactTemplate(schoolId, templateType, c.classId, c.examId, tx);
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
  const existing = await findExactTemplate(schoolId, templateType, classId, examId, tx);
  if (existing) {
    return tx.reportCardTemplate.update({
      where: { schoolId_id: { schoolId, id: existing.id } },
      data: { config }
    });
  }
  return tx.reportCardTemplate.create({ data: { schoolId, templateType, classId, examId, config } });
}

export async function deleteTemplate(schoolId, templateType, scope = {}, tx = prisma) {
  return tx.reportCardTemplate.deleteMany({
    where: { schoolId, templateType, classId: scope.classId || null, examId: scope.examId || null }
  });
}