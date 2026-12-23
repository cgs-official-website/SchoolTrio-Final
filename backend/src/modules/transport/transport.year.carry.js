/**
 * Keeps a next-year DRAFT setup in step with fee changes made in the current year.
 * Confirmed drafts keep the admin's values; APPROVED / ACTIVATED setups are never touched.
 */
import { shiftDueDateToTargetYear } from './transport.year.service.js';
import { parseSlab, formatSlab } from './transport.slab.js';

/** fee = the saved bus fee, or null when it was deleted. */
export async function carryFeeToDraftYears(schoolId, busFeeId, fee, tx) {
    if (!tx.transportYearSetup?.findMany) return;
    const setups = await tx.transportYearSetup.findMany({ where: { schoolId, status: 'DRAFT' } });
    if (!setups.length) return;
    const years = await tx.academicYear.findMany({ where: { schoolId } });
    const current = years.find((y) => y.isCurrent);

    for (const setup of setups) {
        const academicYearId = setup.academicYearId;
        const fromThisFee = { schoolId, academicYearId, sourceBusFeeId: busFeeId };
        if (!fee) {
            await tx.transportYearBusFeeDraft.deleteMany({ where: fromThisFee });
            continue;
        }
        const target = years.find((y) => y.id === academicYearId);
        if (!target || !current || setup.sourceYearId !== current.id) continue;
        if (fee.dueDate < current.startDate || fee.dueDate > current.endDate) continue;

        const isStop = fee.kind === 'STOP';
        const stop = isStop
            ? await tx.transportYearStop.findFirst({ where: { schoolId, academicYearId, busStopId: fee.busStopId } })
            : null;
        const slab = isStop ? null : parseSlab(fee.slabName);
        const targetKey = isStop
            ? `STOP:${fee.busStopId}`
            : `SLAB:${slab ? formatSlab(slab.from, slab.to) : String(fee.slabName || '').trim().toUpperCase()}`;
        const dueDate = shiftDueDateToTargetYear(fee.dueDate, current, target, years);
        const data = {
            kind: fee.kind,
            busStopId: isStop ? fee.busStopId : null,
            yearStopId: stop?.id || null,
            slabName: isStop ? null : fee.slabName,
            targetKey,
            dueDate,
            amount: fee.twoWayAmount,
            referenceDueDate: fee.dueDate,
            referenceAmount: fee.twoWayAmount
        };

        const existing = await tx.transportYearBusFeeDraft.findFirst({ where: fromThisFee });
        if (existing) {
            if (existing.status === 'DRAFT') {
                await tx.transportYearBusFeeDraft.updateMany({ where: { schoolId, id: existing.id }, data });
            }
            continue;
        }
        // do not duplicate a fee the admin already added by hand in the new year
        const manual = await tx.transportYearBusFeeDraft.findFirst({
            where: { schoolId, academicYearId, targetKey, sourceBusFeeId: null }
        });
        if (manual) continue;
        await tx.transportYearBusFeeDraft.create({
            data: { ...data, schoolId, academicYearId, setupId: setup.id, sourceBusFeeId: busFeeId, status: 'DRAFT' }
        });
    }
}
