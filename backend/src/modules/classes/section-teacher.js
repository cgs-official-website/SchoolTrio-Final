import {
    ConflictError,
    NotFoundError,
    RelationshipConflictError,
    ValidationError
} from '../../utils/app-error.js';

/**
 * Many-to-many per-section class teacher assignment helpers.
 *
 * Source of truth: SectionClassTeacher join table (`section_class_teachers`).
 * A section may have multiple class teachers, and a teacher may head multiple sections.
 *
 * Legacy fields kept in sync for backward compatibility:
 *   - Section.classTeacherId -> first (earliest-assigned) class teacher of the section, or null.
 *   - Class.classTeacherId   -> teacher of the first (alphabetical) section that has one.
 *   - StaffProfile.assignedClassId -> parent classId of the first section the teacher heads (or sectionless class).
 *   - StaffProfile.customData.assignments.assignedClassId    -> first sectionId (or sectionless classId).
 *   - StaffProfile.customData.assignments.assignedSectionIds -> array of all sectionIds the teacher heads.
 *
 * All functions take a Prisma transaction client (`tx`) so callers stay atomic.
 */

async function validateActiveStaffIds(tx, schoolId, staffIds = []) {
    const uniqueIds = Array.from(new Set((staffIds || []).filter((id) => typeof id === 'string' && id)));
    if (uniqueIds.length === 0) return [];

    const staffRows = await tx.staffProfile.findMany({
        where: { schoolId, id: { in: uniqueIds } },
        select: { id: true, status: true }
    });
    if (staffRows.length !== uniqueIds.length) {
        throw new RelationshipConflictError('One or more referenced staff profiles do not exist in this institution');
    }
    const inactive = staffRows.find((s) => s.status && s.status.toLowerCase() !== 'active');
    if (inactive) {
        throw new ConflictError('Cannot assign an inactive staff member as class teacher');
    }
    return uniqueIds;
}

/**
 * Re-syncs Section.classTeacherId to the earliest-assigned teacher in SectionClassTeacher (or null).
 */
export async function syncSectionPrimaryTeacher(tx, schoolId, sectionId) {
    const links = await tx.sectionClassTeacher.findMany({
        where: { schoolId, sectionId },
        select: { staffId: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
    });
    const primaryStaffId = links[0]?.staffId || null;
    await tx.section.update({
        where: { id: sectionId },
        data: { classTeacherId: primaryStaffId }
    });
    return primaryStaffId;
}

/**
 * Keeps Class.classTeacherId equal to the primary teacher of the first (alphabetical) section that has one.
 * Classes without sections are left untouched (they keep the plain class-level assignment).
 */
export async function syncClassHeadTeacher(tx, schoolId, classId) {
    const sections = await tx.section.findMany({
        where: { schoolId, classId },
        select: { id: true, name: true, classTeacherId: true },
        orderBy: { name: 'asc' }
    });
    if (sections.length === 0) return;

    const head = sections.find((s) => s.classTeacherId)?.classTeacherId || null;
    await tx.class.update({
        where: { schoolId_id: { schoolId, id: classId } },
        data: { classTeacherId: head }
    });
}

/**
 * Re-syncs legacy StaffProfile.assignedClassId and customData.assignments.{assignedClassId, assignedSectionIds}
 * from the staff member's rows in SectionClassTeacher (falling back to sectionless headedClasses if any).
 */
export async function syncStaffLegacyAssignments(tx, schoolId, staffId) {
    const staff = await tx.staffProfile.findFirst({
        where: { id: staffId, schoolId },
        select: { id: true, assignedClassId: true, customData: true }
    });
    if (!staff) return [];

    const links = await tx.sectionClassTeacher.findMany({
        where: { schoolId, staffId },
        select: {
            sectionId: true,
            section: {
                select: {
                    id: true,
                    classId: true
                }
            }
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
    });

    const assignedSectionIds = links.map((l) => l.sectionId);
    let assignedClassId = links[0]?.section?.classId || null;
    let firstUnitId = links[0]?.sectionId || null;

    if (assignedSectionIds.length === 0) {
        const sectionlessClass = await tx.class.findFirst({
            where: {
                schoolId,
                classTeacherId: staffId,
                sections: { none: {} }
            },
            select: { id: true }
        });
        if (sectionlessClass) {
            assignedClassId = sectionlessClass.id;
            firstUnitId = sectionlessClass.id;
        }
    }

    const customData = { ...(staff.customData || {}) };
    customData.assignments = {
        ...(customData.assignments || {}),
        assignedClassId: firstUnitId,
        assignedSectionIds
    };

    await tx.staffProfile.update({
        where: { schoolId_id: { schoolId, id: staffId } },
        data: { assignedClassId, customData }
    });

    return assignedSectionIds;
}

/**
 * Adds a staff member as class teacher of a section (additive, idempotent, never removes co-teachers).
 */
export async function addSectionClassTeacher(tx, schoolId, sectionId, staffId) {
    const section = await tx.section.findFirst({
        where: { id: sectionId, schoolId },
        select: { id: true, classId: true, classTeacherId: true }
    });
    if (!section) {
        throw new NotFoundError('Section');
    }

    await validateActiveStaffIds(tx, schoolId, [staffId]);

    await tx.sectionClassTeacher.upsert({
        where: { sectionId_staffId: { sectionId, staffId } },
        create: { schoolId, sectionId, staffId },
        update: {}
    });

    await syncSectionPrimaryTeacher(tx, schoolId, sectionId);
    await syncClassHeadTeacher(tx, schoolId, section.classId);
    await syncStaffLegacyAssignments(tx, schoolId, staffId);

    return { classId: section.classId, sectionId, staffId };
}

/**
 * Removes a single staff member from a section's class teachers (keeps any co-teachers intact).
 */
export async function removeSectionClassTeacher(tx, schoolId, sectionId, staffId) {
    const section = await tx.section.findFirst({
        where: { id: sectionId, schoolId },
        select: { id: true, classId: true }
    });
    if (!section) {
        throw new NotFoundError('Section');
    }

    await tx.sectionClassTeacher.deleteMany({
        where: { schoolId, sectionId, staffId }
    });

    await syncSectionPrimaryTeacher(tx, schoolId, sectionId);
    await syncClassHeadTeacher(tx, schoolId, section.classId);
    await syncStaffLegacyAssignments(tx, schoolId, staffId);

    return { classId: section.classId, sectionId, staffId };
}

/**
 * Replaces the full list of class teachers of ONE section.
 * Validates every staff belongs to the school and is Active. Sibling sections are unaffected.
 */
export async function setSectionClassTeachers(tx, schoolId, sectionId, staffIds = []) {
    const section = await tx.section.findFirst({
        where: { id: sectionId, schoolId },
        select: { id: true, classId: true }
    });
    if (!section) {
        throw new NotFoundError('Section');
    }

    const targetStaffIds = await validateActiveStaffIds(tx, schoolId, staffIds);
    const targetSet = new Set(targetStaffIds);

    const existingLinks = await tx.sectionClassTeacher.findMany({
        where: { schoolId, sectionId },
        select: { staffId: true }
    });
    const existingIds = existingLinks.map((l) => l.staffId);
    const existingSet = new Set(existingIds);

    const toRemove = existingIds.filter((id) => !targetSet.has(id));
    const toAdd = targetStaffIds.filter((id) => !existingSet.has(id));

    if (toRemove.length > 0) {
        await tx.sectionClassTeacher.deleteMany({
            where: { schoolId, sectionId, staffId: { in: toRemove } }
        });
    }
    if (toAdd.length > 0) {
        await tx.sectionClassTeacher.createMany({
            data: toAdd.map((staffId) => ({ schoolId, sectionId, staffId })),
            skipDuplicates: true
        });
    }

    await syncSectionPrimaryTeacher(tx, schoolId, sectionId);
    await syncClassHeadTeacher(tx, schoolId, section.classId);

    const affectedStaffIds = Array.from(new Set([...existingIds, ...targetStaffIds]));
    for (const sid of affectedStaffIds) {
        await syncStaffLegacyAssignments(tx, schoolId, sid);
    }

    return {
        classId: section.classId,
        sectionId,
        staffIds: targetStaffIds,
        addedStaffIds: toAdd,
        removedStaffIds: toRemove
    };
}

/**
 * Replaces the full list of sections ONE staff member heads.
 * Co-teachers on those sections and other sections remain untouched.
 */
export async function setStaffClassTeacherSections(tx, schoolId, staffId, sectionIds = []) {
    const targetSectionIds = Array.from(new Set((sectionIds || []).filter((id) => typeof id === 'string' && id)));

    if (targetSectionIds.length > 0) {
        await validateActiveStaffIds(tx, schoolId, [staffId]);
    } else {
        const staff = await tx.staffProfile.findFirst({
            where: { id: staffId, schoolId },
            select: { id: true }
        });
        if (!staff) {
            throw new NotFoundError('Staff profile');
        }
    }

    const validSections = targetSectionIds.length > 0
        ? await tx.section.findMany({
            where: { schoolId, id: { in: targetSectionIds } },
            select: { id: true, classId: true }
        })
        : [];
    if (validSections.length !== targetSectionIds.length) {
        throw new ValidationError('One or more sections do not exist in the current school');
    }

    const existingLinks = await tx.sectionClassTeacher.findMany({
        where: { schoolId, staffId },
        select: { sectionId: true, section: { select: { classId: true } } }
    });
    const existingSectionIds = existingLinks.map((l) => l.sectionId);
    const existingSet = new Set(existingSectionIds);
    const targetSet = new Set(targetSectionIds);

    const toRemove = existingSectionIds.filter((id) => !targetSet.has(id));
    const toAdd = targetSectionIds.filter((id) => !existingSet.has(id));

    if (toRemove.length > 0) {
        await tx.sectionClassTeacher.deleteMany({
            where: { schoolId, staffId, sectionId: { in: toRemove } }
        });
    }
    if (toAdd.length > 0) {
        await tx.sectionClassTeacher.createMany({
            data: toAdd.map((sectionId) => ({ schoolId, sectionId, staffId })),
            skipDuplicates: true
        });
    }

    const touchedSectionIds = Array.from(new Set([...toRemove, ...toAdd]));
    for (const secId of touchedSectionIds) {
        await syncSectionPrimaryTeacher(tx, schoolId, secId);
    }

    const touchedClassIds = Array.from(
        new Set([
            ...existingLinks.filter((l) => toRemove.includes(l.sectionId)).map((l) => l.section?.classId),
            ...validSections.filter((s) => toAdd.includes(s.id)).map((s) => s.classId)
        ].filter(Boolean))
    );
    for (const clsId of touchedClassIds) {
        await syncClassHeadTeacher(tx, schoolId, clsId);
    }

    await syncStaffLegacyAssignments(tx, schoolId, staffId);

    return {
        sectionIds: targetSectionIds,
        addedSectionIds: toAdd,
        removedSectionIds: toRemove
    };
}

/**
 * Clears every section a staff member heads (used on unassign / deactivation).
 * Does not remove co-teachers on those sections. Returns the ids of the sections cleared.
 */
export async function clearStaffSectionAssignments(tx, schoolId, staffId) {
    const existing = await tx.sectionClassTeacher.findMany({
        where: { schoolId, staffId },
        select: { sectionId: true, section: { select: { classId: true } } }
    });
    if (existing.length === 0) {
        return [];
    }

    const removedIds = existing.map((l) => l.sectionId);
    await tx.sectionClassTeacher.deleteMany({
        where: { schoolId, staffId }
    });

    for (const secId of removedIds) {
        await syncSectionPrimaryTeacher(tx, schoolId, secId);
    }
    const classIds = Array.from(new Set(existing.map((l) => l.section?.classId).filter(Boolean)));
    for (const clsId of classIds) {
        await syncClassHeadTeacher(tx, schoolId, clsId);
    }
    await syncStaffLegacyAssignments(tx, schoolId, staffId);

    return removedIds;
}

/**
 * Backward-compatible wrapper:
 * - When `staffId` is provided: ADDITIVE (adds this teacher to the section without removing
 *   any existing co-teachers of the section or releasing other sections the teacher heads).
 * - When `staffId` is null/empty: clears all class teachers on this section.
 */
export async function setSectionClassTeacher(tx, schoolId, sectionId, staffId) {
    const section = await tx.section.findFirst({
        where: { id: sectionId, schoolId },
        select: { id: true, classId: true, classTeacherId: true }
    });
    if (!section) {
        throw new NotFoundError('Section');
    }

    const previousTeacherId = section.classTeacherId || null;

    if (!staffId) {
        await setSectionClassTeachers(tx, schoolId, sectionId, []);
        return { classId: section.classId, previousTeacherId };
    }

    await addSectionClassTeacher(tx, schoolId, sectionId, staffId);
    return { classId: section.classId, previousTeacherId };
}
