import { prisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';

const MODES = { cash: 'Cash', bank: 'Bank Transfer', 'bank transfer': 'Bank Transfer', cheque: 'Cheque', online: 'Online', upi: 'UPI', card: 'Card' };
const text = (v) => String(v ?? '').trim();
const lower = (v) => text(v).toLowerCase();
const paise = (v) => Math.round((Number(text(v).replace(/[,₹\s-]/g, '')) || 0) * 100);

export async function importPayments(schoolId, { academicYear, rows, dryRun, fixAmounts }, actor) {
  const result = { imported: 0, skipped: 0, errors: [] };
  const groups = new Map();
  for (const r of rows) {
    const key = [text(r.admissionNumber), lower(r.category), lower(r.month)].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  for (const group of groups.values()) {
    try {
      const first = group[0];
      const lines = group.map((r) => {
        const line = {
          paid: paise(r.amount),
          conc: paise(r.concession),
          paidAt: new Date(`${r.paidDate}T06:00:00Z`),
          mode: MODES[lower(r.payMode)],
          receipt: text(r.receiptNumber),
          ref: text(r.reference).slice(0, 100) || null,
          bank: text(r.bank).replace(/\s*\(.*\)\s*$/, ''),
          remark: text(r.remark)
        };
        if (line.paid <= 0) throw new Error('Invalid amount');
        if (Number.isNaN(line.paidAt.getTime()) || line.paidAt > new Date()) throw new Error('Invalid paid date');
        if (!line.mode) throw new Error('Invalid pay mode');
        if (!line.receipt) throw new Error('Invoice ref is missing');
        return line;
      });

      const student = await prisma.student.findFirst({
        where: { schoolId, admissionNumber: text(first.admissionNumber) },
        select: { id: true }
      });
      if (!student) throw new Error('Admission number not found');

      const used = await prisma.invoice.findFirst({
        where: { schoolId, receiptNumber: { in: lines.map((l) => l.receipt) }, studentId: { not: student.id } },
        select: { id: true }
      });
      if (used) throw new Error('Invoice ref is already used by another student');

      const all = await prisma.invoice.findMany({
        where: {
          schoolId,
          studentId: student.id,
          status: { not: 'Cancelled' },
          feeStructure: { feeCategory: { name: { equals: text(first.category), mode: 'insensitive' } } }
        },
        include: {
          feeStructure: { select: { customData: true } },
          concessions: { where: { status: 'Active' } }
        }
      });
      const yearFees = all.filter((f) => (f.feeStructure.customData?.academicYear ?? academicYear) === academicYear);
      let fees = yearFees.filter((f) => lower(f.feeStructure.customData?.month) === lower(first.month));
      if (!fees.length) fees = yearFees.filter((f) => !f.feeStructure.customData?.month);

      const todo = lines.filter((l) => !fees.some((f) => f.status === 'Paid' && f.receiptNumber === l.receipt));
      result.skipped += lines.length - todo.length;
      if (!todo.length) continue;

      const pending = fees.filter((f) => f.status === 'Pending');
      if (pending.length !== 1) {
        throw new Error(pending.length ? 'More than one pending fee matches' : 'No pending fee found');
      }
      const fee = pending[0];
      const total = paise(fee.amount);
      const given = fee.concessions.reduce((s, c) => s + paise(c.amount), 0);
      const fileConc = todo.reduce((s, l) => s + l.conc, 0);
      const needed = todo.reduce((s, l) => s + l.paid + l.conc, 0);
      if (given > 0 && given !== fileConc) throw new Error('Concession differs from the app');
      if (needed > total && !fixAmounts) {
        throw new Error(`Paid + concession (${needed / 100}) is more than the fee (${total / 100})`);
      }

      if (!dryRun) {
        await prisma.$transaction(async (tx) => {
          const locked = await tx.invoice.updateMany({
            where: { id: fee.id, schoolId, status: 'Pending' },
            data: { updatedAt: new Date() }
          });
          if (!locked.count) throw new Error('Fee changed during import');

          await tx.feeConcession.updateMany({
            where: { schoolId, invoiceId: fee.id, status: 'Active' },
            data: { status: 'Cancelled' }
          });

          const copy = {
            schoolId,
            studentId: fee.studentId,
            feeStructureId: fee.feeStructureId,
            collectionPeriodId: fee.collectionPeriodId,
            feeName: fee.feeName,
            dueDate: fee.dueDate
          };

          for (const [i, l] of todo.entries()) {
            const data = {
              amount: (l.paid + l.conc) / 100,
              status: 'Paid',
              paidAt: l.paidAt,
              paymentMode: l.mode,
              receiptNumber: l.receipt,
              transactionReference: l.ref,
              customData: { ...(fee.customData || {}), bankName: l.bank, remark: l.remark, imported: true }
            };
            const invoice = i === 0
              ? await tx.invoice.update({ where: { id: fee.id }, data })
              : await tx.invoice.create({ data: { ...copy, ...data } });

            if (l.conc > 0) {
              const category = await tx.concessionCategory.upsert({
                where: { schoolId_name: { schoolId, name: 'Imported' } },
                update: {},
                create: { schoolId, name: 'Imported' }
              });
              await tx.feeConcession.create({
                data: {
                  schoolId,
                  invoiceId: invoice.id,
                  studentId: student.id,
                  concessionCategoryId: category.id,
                  valueType: 'AMOUNT',
                  value: l.conc / 100,
                  amount: l.conc / 100,
                  description: 'Bulk import'
                }
              });
            }
          }

          if (total > needed) {
            await tx.invoice.create({
              data: { ...copy, amount: (total - needed) / 100, status: 'Pending', customData: fee.customData ?? undefined }
            });
          }
        }, { maxWait: 15000, timeout: 60000 });
      }
      result.imported += todo.length;
    } catch (error) {
      for (const r of group) {
        result.errors.push({ row: r.rowNumber, admissionNumber: r.admissionNumber, category: r.category, month: r.month, reason: error.message });
      }
    }
  }

  if (!dryRun && result.imported) {
    await createAuditLog({
      schoolId,
      entityType: 'Invoice',
      entityId: null,
      actionPerformed: 'IMPORT_PAYMENTS',
      userName: actor?.email || actor?.name || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields: { imported: result.imported, rejected: result.errors.length, fixAmounts }
    });
  }
  return result;
}