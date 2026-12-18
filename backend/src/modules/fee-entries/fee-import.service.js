import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { MONTHS, isSameFee, periodOf } from './fee-period.js';

const text = (v) => String(v ?? '').trim();
const lower = (v) => text(v).toLowerCase();
const money = (v) => {
  const s = text(v).replace(/[,₹\s]/g, '');
  return s === '' || s === '-' ? 0 : Number(s);
};

export async function importFeeEntries(schoolId, { academicYear, rows, dryRun }, actor) {
  const [categories, types, studentCategories] = await Promise.all([
    prisma.feeCategory.findMany({ where: { schoolId } }),
    prisma.studentType.findMany({ where: { schoolId } }),
    prisma.studentCategory.findMany({ where: { schoolId } })
  ]);
  const byName = (list, name) => list.find((x) => lower(x.name) === lower(name));

  const errors = [];
  const seen = new Set();
  let valid = 0;

  for (const row of rows) {
    try {
      const student = await prisma.student.findFirst({
        where: { schoolId, admissionNumber: text(row.admissionNumber) },
        include: { class: true, section: true }
      });
      if (!student) throw new Error('Admission number not found');
      if (text(row.className) && lower(row.className) !== lower(student.class?.name)) {
        throw new Error('Class does not match the student');
      }
      if (text(row.sectionName) && lower(row.sectionName) !== lower(student.section?.name)) {
        throw new Error('Section does not match the student');
      }

      const category = byName(categories, row.feeCategory);
      if (!category) throw new Error('Fee category not found');
      const type = byName(types, row.studentType);
      if (text(row.studentType) && !type) throw new Error('Student type not found');
      const studentCategory = byName(studentCategories, row.studentCategory);
      if (text(row.studentCategory) && !studentCategory) throw new Error('Student category not found');

      const month = MONTHS.find((m) => lower(m) === lower(row.month)) || null;
      if (text(row.month) && !month) throw new Error('Invalid month');

      const amount = money(row.amount);
      const concession = money(row.concession);
      if (!(amount > 0 && amount <= 99999999.99)) throw new Error('Invalid amount');
      if (!(concession >= 0 && concession <= amount)) throw new Error('Invalid concession');

      const customData = {
        month,
        academicYear,
        studentType: type?.name ?? null,
        studentCategory: studentCategory?.name ?? null
      };

      const key = `${student.id}|${category.id}|${month}`;
      const existing = await prisma.invoice.findMany({
        where: {
          schoolId,
          studentId: student.id,
          status: { not: 'Cancelled' },
          feeStructure: { feeCategoryId: category.id }
        },
        select: { dueDate: true, feeStructure: { select: { customData: true } } }
      });
      const mine = periodOf(customData, '');
      if (seen.has(key) || existing.some((r) => isSameFee(mine, periodOf(r.feeStructure.customData, r.dueDate)))) {
        throw new Error('This fee already exists');
      }

      if (!dryRun) {
        await prisma.$transaction(async (tx) => {
          const base = { schoolId, amount, dueDate: '', customData };
          const structure = await tx.feeStructure.create({
            data: {
              ...base,
              name: category.name,
              feeCategoryId: category.id,
              targetType: 'STUDENT',
              targetIds: [student.id]
            }
          });
          const invoice = await tx.invoice.create({
            data: {
              ...base,
              studentId: student.id,
              feeStructureId: structure.id,
              feeName: category.name,
              status: 'Pending'
            }
          });
          if (concession > 0) {
            const imported = await tx.concessionCategory.upsert({
              where: { schoolId_name: { schoolId, name: 'Imported' } },
              update: {},
              create: { schoolId, name: 'Imported' }
            });
            await tx.feeConcession.create({
              data: {
                schoolId,
                invoiceId: invoice.id,
                studentId: student.id,
                concessionCategoryId: imported.id,
                valueType: 'AMOUNT',
                value: concession,
                amount: concession,
                description: 'Bulk import'
              }
            });
          }
        });
      }
      seen.add(key);
      valid++;
    } catch (error) {
      errors.push({
        row: row.rowNumber,
        admissionNumber: text(row.admissionNumber),
        message: error.message
      });
    }
  }

  if (!dryRun && valid > 0) {
    await createAuditLog({
      schoolId,
      entityType: 'Invoice',
      entityId: null,
      actionPerformed: 'IMPORT_FEE_ENTRIES',
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields: { imported: valid, rejected: errors.length, academicYear }
    });
  }

  return { valid, errors };
}