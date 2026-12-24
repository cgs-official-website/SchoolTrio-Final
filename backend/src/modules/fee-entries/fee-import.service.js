import crypto from 'crypto';
import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { MONTHS, isSameFee, periodOf } from './fee-period.js';

const text = (v) => String(v ?? '').trim();
const lower = (v) => text(v).toLowerCase();
const MAX_PAISE = 9999999999;

const paise = (v) => {
  const s = text(v).replace(/[,₹\s]/g, '');
  if (s === '' || s === '-') return 0;
  return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : NaN;
};

export async function importFeeEntries(schoolId, { academicYear, rows, dryRun, amountAfterConcession }, actor) {
  const [categories, types, studentCategories] = await Promise.all([
    prisma.feeCategory.findMany({ where: { schoolId } }),
    prisma.studentType.findMany({ where: { schoolId } }),
    prisma.studentCategory.findMany({ where: { schoolId } })
  ]);
  const byName = (list, name) => list.find((x) => lower(x.name) === lower(name));

  const students = await prisma.student.findMany({
    where: { schoolId, admissionNumber: { in: [...new Set(rows.map((r) => text(r.admissionNumber)))] } },
    include: { class: true, section: true }
  });
  const byAdm = new Map(students.map((s) => [s.admissionNumber, s]));

  const prior = await prisma.invoice.findMany({
    where: { schoolId, studentId: { in: students.map((s) => s.id) }, status: { not: 'Cancelled' } },
    select: { studentId: true, dueDate: true, feeStructure: { select: { feeCategoryId: true, customData: true } } }
  });
  const priorBy = new Map();
  for (const p of prior) {
    const k = `${p.studentId}|${p.feeStructure.feeCategoryId}`;
    priorBy.set(k, [...(priorBy.get(k) || []), p]);
  }

  const groups = new Map();
  for (const r of rows) {
    const k = [text(r.admissionNumber), lower(r.feeCategory), lower(r.month)].join('|');
    groups.set(k, [...(groups.get(k) || []), r]);
  }

  const errors = [];
  const ready = [];

  for (const group of groups.values()) {
    try {
      const first = group[0];
      const student = byAdm.get(text(first.admissionNumber));
      if (!student) throw new Error('Admission number not found');
      if (text(first.className) && lower(first.className) !== lower(student.class?.name)) {
        throw new Error('Class does not match the student');
      }
      if (text(first.sectionName) && lower(first.sectionName) !== lower(student.section?.name)) {
        throw new Error('Section does not match the student');
      }

      const category = byName(categories, first.feeCategory);
      if (!category) throw new Error('Fee category not found');
      const type = byName(types, first.studentType);
      if (text(first.studentType) && !type) throw new Error('Student type not found');
      const studentCategory = byName(studentCategories, first.studentCategory);
      if (text(first.studentCategory) && !studentCategory) throw new Error('Student category not found');
      const month = MONTHS.find((m) => lower(m) === lower(first.month)) || null;
      if (text(first.month) && !month) throw new Error('Invalid month');

      if (group.length > 1 && !amountAfterConcession) throw new Error('Duplicate row in the file');

      let paid = 0;
      let concession = 0;
      for (const r of group) {
        const a = paise(r.amount);
        const c = paise(r.concession);
        if (!(a > 0)) throw new Error('Invalid amount');
        if (!(c >= 0)) throw new Error('Invalid concession');
        paid += a;
        concession += c;
      }
      const fee = amountAfterConcession ? paid + concession : paid;
      if (!(fee > 0 && fee <= MAX_PAISE)) throw new Error('Invalid amount');
      if (concession > fee) throw new Error('Concession is more than the fee');

      const customData = {
        month,
        academicYear,
        studentType: type?.name ?? null,
        studentCategory: studentCategory?.name ?? null,
        imported: true
      };
      const mine = periodOf(customData, '');
      const exists = (priorBy.get(`${student.id}|${category.id}`) || []).some((p) =>
        isSameFee(mine, periodOf(p.feeStructure.customData, p.dueDate))
      );
      if (exists) throw new Error('This fee already exists');

      ready.push({ student, category, customData, fee, concession, rowCount: group.length });
    } catch (error) {
      for (const r of group) {
        errors.push({
          row: r.rowNumber,
          admissionNumber: text(r.admissionNumber),
          category: text(r.feeCategory),
          month: text(r.month),
          reason: error.message
        });
      }
    }
  }

  let written = ready;
  if (!dryRun && ready.length) {
    try {
      await prisma.$transaction(async (tx) => {
        const imported = ready.some((v) => v.concession > 0)
          ? await tx.concessionCategory.upsert({
              where: { schoolId_name: { schoolId, name: 'Imported' } },
              update: {},
              create: { schoolId, name: 'Imported' }
            })
          : null;

        const structures = [];
        const invoices = [];
        const concessions = [];
        for (const v of ready) {
          const structureId = crypto.randomUUID();
          const invoiceId = crypto.randomUUID();
          structures.push({
            id: structureId,
            schoolId,
            name: v.category.name,
            amount: v.fee / 100,
            dueDate: '',
            feeCategoryId: v.category.id,
            targetType: 'STUDENT',
            targetIds: [v.student.id],
            customData: v.customData
          });
          invoices.push({
            id: invoiceId,
            schoolId,
            studentId: v.student.id,
            feeStructureId: structureId,
            feeName: v.category.name,
            amount: v.fee / 100,
            dueDate: '',
            status: 'Pending',
            customData: { imported: true }
          });
          if (v.concession > 0) {
            concessions.push({
              schoolId,
              invoiceId,
              studentId: v.student.id,
              concessionCategoryId: imported.id,
              valueType: 'AMOUNT',
              value: v.concession / 100,
              amount: v.concession / 100,
              description: 'Bulk import'
            });
          }
        }
        await tx.feeStructure.createMany({ data: structures });
        await tx.invoice.createMany({ data: invoices });
        if (concessions.length) await tx.feeConcession.createMany({ data: concessions });
      }, { maxWait: 15000, timeout: 60000 });
    } catch (error) {
      written = [];
      errors.push({ row: '-', admissionNumber: '-', category: '-', month: '-', reason: `Batch not saved: ${error.message}` });
    }
  }

  if (!dryRun && written.length) {
    await createAuditLog({
      schoolId,
      entityType: 'Invoice',
      entityId: null,
      actionPerformed: 'IMPORT_FEE_ENTRIES',
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields: { fees: written.length, rejected: errors.length, academicYear }
    });
  }

  return {
    valid: written.length,
    rowsOk: written.reduce((s, v) => s + v.rowCount, 0),
    totalFee: written.reduce((s, v) => s + v.fee, 0) / 100,
    totalConcession: written.reduce((s, v) => s + v.concession, 0) / 100,
    errors
  };
}