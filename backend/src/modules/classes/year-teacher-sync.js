/**
 * Copies a class teacher assignment made from the staff screens into the CURRENT academic year tables.
 * The teacher dashboard reads those tables, so without this a newly assigned class in-charge sees nothing.
 *
 * - sectionIds:   sections this staff member must head
 * - wholeClassId: class assigned as a whole (normally a class without sections)
 * - replaceSections: also remove the staff member from current-year sections not listed in sectionIds
 * - removeWholeClasses: also remove the staff member from current-year class-level assignments
 *
 * Co-teachers of a section are never removed. Past and future years are never touched.
 */
export async function syncStaffClassTeacherToCurrentYear(tx, schoolId, staffId, {
    sectionIds = [],
    wholeClassId = null,
    replaceSections = false,
    removeWholeClasses = false
} = {}) {
    if (!tx.academicYear?.findFirst || !tx.academicYearSection?.findMany || !tx.academicYearClass?.findMany) return;

    const year = await tx.academicYear.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } });
    if (!year) return;
    const scope = { schoolId, academicYearId: year.id };

    const include = { classTeachers: { select: { staffId: true } } };
    const [sections, classes] = await Promise.all([
        tx.academicYearSection.findMany({ where: scope, include, orderBy: { name: 'asc' } }),
        tx.academicYearClass.findMany({ where: scope, include })
    ]);
    const teachersOf = (row) => [...new Set([row.classTeacherId, ...(row.classTeachers || []).map((t) => t.staffId)].filter(Boolean))];

    // A year with no class teachers at all still uses the older links for everyone. Writing one
    // teacher here would switch the whole school to the year tables and hide all the others.
    if (![...sections, ...classes].some((row) => teachersOf(row).length > 0)) return;

    const targets = new Set(sectionIds.filter(Boolean));
    const touchedClassIds = new Set();

    for (const sec of sections) {
        const assigned = teachersOf(sec).includes(staffId);
        if (targets.has(sec.sectionId) && !assigned) {
            await tx.academicYearSectionTeacher.createMany({
                data: [{ ...scope, yearSectionId: sec.id, sectionId: sec.sectionId, staffId }],
                skipDuplicates: true
            });
            if (!sec.classTeacherId) {
                sec.classTeacherId = staffId;
                await tx.academicYearSection.update({ where: { id: sec.id }, data: { classTeacherId: staffId } });
            }
            touchedClassIds.add(sec.classId);
        } else if (replaceSections && !targets.has(sec.sectionId) && assigned) {
            await tx.academicYearSectionTeacher.deleteMany({ where: { schoolId, yearSectionId: sec.id, staffId } });
            if (sec.classTeacherId === staffId) {
                sec.classTeacherId = teachersOf(sec).find((id) => id !== staffId) || null;
                await tx.academicYearSection.update({ where: { id: sec.id }, data: { classTeacherId: sec.classTeacherId } });
            }
            touchedClassIds.add(sec.classId);
        }
    }

    for (const cls of classes) {
        const ownSections = sections.filter((sec) => sec.classId === cls.classId);
        if (cls.classId === wholeClassId) {
            // A class-level assignment has one teacher, the same as Class.classTeacherId
            await tx.academicYearClassTeacher.deleteMany({ where: { schoolId, yearClassId: cls.id } });
            await tx.academicYearClassTeacher.createMany({
                data: [{ ...scope, yearClassId: cls.id, classId: cls.classId, staffId }],
                skipDuplicates: true
            });
            await tx.academicYearClass.update({ where: { id: cls.id }, data: { classTeacherId: staffId } });
            continue;
        }
        const removing = removeWholeClasses && teachersOf(cls).includes(staffId);
        if (removing) {
            await tx.academicYearClassTeacher.deleteMany({ where: { schoolId, yearClassId: cls.id, staffId } });
        }
        // For a class with sections, the class head is the teacher of its first section that has one
        if (touchedClassIds.has(cls.classId) || (removing && cls.classTeacherId === staffId)) {
            const head = ownSections.find((sec) => sec.classTeacherId)?.classTeacherId || null;
            await tx.academicYearClass.update({ where: { id: cls.id }, data: { classTeacherId: head } });
        }
    }
}
