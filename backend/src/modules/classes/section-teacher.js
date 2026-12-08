/**
 * Per-section class teacher assignment.
 *
 * Source of truth: Section.classTeacherId  (one class teacher per SECTION).
 * A teacher MAY head several sections (e.g. XI-A and XI-B, or VI-A and VII-A); each
 * section still has exactly one class teacher.
 *
 * Legacy fields that other modules (attendance, homework, chats, notices...) still read
 * are kept consistent with it:
 *   - StaffProfile.assignedClassId  -> the parent CLASS id of the PRIMARY section the teacher heads
 *       (the first one, when the teacher heads several).
 *       Several teachers may share the same assignedClassId (V-A teacher and V-B teacher both
 *       have class V) so they must NEVER be cleared just because a sibling section got a teacher.
 *   - StaffProfile.customData.assignments.assignedClassId -> the SECTION id (what the Staff
 *       Directory shows as "V - SECTION A (CLASS)").
 *   - Class.classTeacherId -> a "head" teacher of the class = teacher of the first section that
 *       has one. Only kept so old filters like "classes with a teacher" keep working.
 *
 * All functions take a Prisma transaction client (`tx`) so callers stay atomic.
 */

async function readAssignments(tx, schoolId, staffId) {
    const staff = await tx.staffProfile.findFirst({
        where: { id: staffId, schoolId },
        select: { id: true, assignedClassId: true, customData: true }
    });
    return staff;
}

async function writeStaffAssignment(tx, schoolId, staffId, { assignedClassId, sectionId }) {
    const staff = await readAssignments(tx, schoolId, staffId);
    if (!staff) return;

    const customData = { ...(staff.customData || {}) };
    customData.assignments = {
        ...(customData.assignments || {}),
        assignedClassId: sectionId
    };

    await tx.staffProfile.update({
        where: { schoolId_id: { schoolId, id: staffId } },
        data: { assignedClassId, customData }
    });
}

/**
 * Re-points the legacy single-value staff assignment (assignedClassId + customData section id)
 * at one of the sections the staff member STILL heads, or clears it when they head none.
 * Called after a section is released so a teacher who heads several sections keeps a valid primary.
 */
export async function refreshStaffPrimaryAssignment(tx, schoolId, staffId) {
    if (!staffId) return;
    const staff = await readAssignments(tx, schoolId, staffId);
    if (!staff) return;

    const headed = (await tx.section.findMany({
        where: { schoolId, classTeacherId: staffId },
        select: { id: true, classId: true, name: true },
        orderBy: { name: 'asc' }
    })) || [];

    const currentUnit = staff.customData?.assignments?.assignedClassId || null;
    // Keep the current primary when it is still one of the headed sections
    const primary = headed.find((s) => s.id === currentUnit) || headed[0] || null;

    await writeStaffAssignment(tx, schoolId, staffId, {
        assignedClassId: primary ? primary.classId : null,
        sectionId: primary ? primary.id : null
    });
}

/**
 * Keeps Class.classTeacherId equal to the teacher of the first (alphabetical) section that has one.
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
 * Assigns (or clears, when staffId is null) the class teacher of ONE section.
 * Only that section's previous teacher is affected - sibling sections keep their teachers.
 *
 * @param {Object} tx - Prisma transaction client
 * @param {string} schoolId
 * @param {string} sectionId
 * @param {string|null} staffId
 * @returns {Promise<{ classId: string, previousTeacherId: string|null }>}
 */
export async function setSectionClassTeacher(tx, schoolId, sectionId, staffId) {
    const section = await tx.section.findFirst({
        where: { id: sectionId, schoolId },
        select: { id: true, classId: true, classTeacherId: true }
    });
    if (!section) {
        throw new Error('Section not found in the current school');
    }

    const previousTeacherId = section.classTeacherId || null;

    if (!staffId) {
        await tx.section.update({ where: { id: sectionId }, data: { classTeacherId: null } });
        await syncClassHeadTeacher(tx, schoolId, section.classId);
        // The previous teacher may still head other sections: keep a valid primary for them
        await refreshStaffPrimaryAssignment(tx, schoolId, previousTeacherId);
        return { classId: section.classId, previousTeacherId };
    }

    // 2. A teacher may head SEVERAL sections (VI-A + VII-A, XI-A + XI-B ...), so sibling
    //    assignments of this staff member are deliberately left untouched.

    // 3. Assign.
    await tx.section.update({ where: { id: sectionId }, data: { classTeacherId: staffId } });

    // First section a teacher heads becomes the legacy "primary"; later ones just add to it.
    const staffNow = await readAssignments(tx, schoolId, staffId);
    const currentPrimaryUnit = staffNow?.customData?.assignments?.assignedClassId || null;
    const primaryStillHeaded = currentPrimaryUnit
        ? await tx.section.findFirst({
            where: { id: currentPrimaryUnit, schoolId, classTeacherId: staffId },
            select: { id: true }
        })
        : null;
    if (!primaryStillHeaded || currentPrimaryUnit === sectionId) {
        await writeStaffAssignment(tx, schoolId, staffId, {
            assignedClassId: section.classId,
            sectionId
        });
    }
    await syncClassHeadTeacher(tx, schoolId, section.classId);

    // Previous teacher of this section (someone else) loses it; keep their other sections valid
    if (previousTeacherId && previousTeacherId !== staffId) {
        await refreshStaffPrimaryAssignment(tx, schoolId, previousTeacherId);
    }

    return { classId: section.classId, previousTeacherId };
}

/**
 * Clears every section a staff member heads (used on unassign / deactivation).
 * Returns the ids of the sections that were cleared.
 */
export async function clearStaffSectionAssignments(tx, schoolId, staffId) {
    const headed = (await tx.section.findMany({
        where: { schoolId, classTeacherId: staffId },
        select: { id: true, classId: true }
    })) || [];

    for (const sec of headed) {
        await tx.section.update({ where: { id: sec.id }, data: { classTeacherId: null } });
        await syncClassHeadTeacher(tx, schoolId, sec.classId);
    }
    if (headed.length > 0) {
        await writeStaffAssignment(tx, schoolId, staffId, { assignedClassId: null, sectionId: null });
    }
    return headed.map((s) => s.id);
}
