import { ConflictError, RelationshipConflictError } from '../../utils/app-error.js';
import { setSectionClassTeachers, syncStaffLegacyAssignments } from './section-teacher.js';
import { isStaffExitedForYear } from '../academic-years/year-setup.helper.js';

/**
 * Validates active staff IDs within a tenant before assigning them for an academic year.
 */
export async function validateActiveYearStaffIds(tx, schoolId, staffIds = [], academicYear = null) {
  const uniqueIds = Array.from(new Set((staffIds || []).filter((id) => typeof id === 'string' && id)));
  if (uniqueIds.length === 0) return [];

  const staffRows = await tx.staffProfile.findMany({
    where: { schoolId, id: { in: uniqueIds } },
    select: { id: true, name: true, status: true, employmentEndDate: true }
  });
  if (staffRows.length !== uniqueIds.length) {
    throw new RelationshipConflictError('One or more referenced staff profiles do not exist in this institution');
  }
  const inactive = staffRows.find((s) => s.status && s.status.toLowerCase() !== 'active');
  if (inactive) {
    throw new ConflictError(`Cannot assign an inactive or exited staff member (${inactive.status}) as class teacher`);
  }
  if (academicYear) {
    for (const s of staffRows) {
      const check = isStaffExitedForYear(s, academicYear);
      if (check.exited) {
        throw new ConflictError(check.reason);
      }
    }
  }
  return uniqueIds;
}

/**
 * Replaces the confirmed class teachers for a specific AcademicYearSection.
 * Syncs operational SectionClassTeacher/StaffProfile tables ONLY when isCurrentYear === true.
 */
export async function setYearSectionClassTeachers(
  tx,
  schoolId,
  academicYearId,
  yearSectionId,
  sectionId,
  classId,
  staffIds = [],
  isCurrentYear = false
) {
  const uniqueIds = await validateActiveYearStaffIds(tx, schoolId, staffIds);
  const primaryId = uniqueIds[0] || null;

  await tx.academicYearSectionTeacher.deleteMany({
    where: { schoolId, yearSectionId }
  });

  if (uniqueIds.length > 0) {
    await tx.academicYearSectionTeacher.createMany({
      data: uniqueIds.map((staffId) => ({
        schoolId,
        academicYearId,
        yearSectionId,
        sectionId,
        staffId
      })),
      skipDuplicates: true
    });
  }

  await tx.academicYearSection.update({
    where: { id: yearSectionId },
    data: {
      classTeacherId: primaryId,
      ...(uniqueIds.length > 0 ? { suggestedTeacherIds: [] } : {})
    }
  });

  // Update the year-class primary head pointer from its earliest alphabetical section that has one
  const yearSections = await tx.academicYearSection.findMany({
    where: { schoolId, academicYearId, classId },
    select: { id: true, name: true, classTeacherId: true },
    orderBy: { name: 'asc' }
  });
  if (yearSections.length > 0) {
    const headId = yearSections.find((s) => s.classTeacherId)?.classTeacherId || null;
    await tx.academicYearClass.update({
      where: { schoolId_academicYearId_classId: { schoolId, academicYearId, classId } },
      data: { classTeacherId: headId }
    });
  }

  if (isCurrentYear) {
    await setSectionClassTeachers(tx, schoolId, sectionId, uniqueIds);
  }

  return uniqueIds;
}

/**
 * Replaces the confirmed class teachers for a sectionless AcademicYearClass.
 * Syncs operational Class.classTeacherId & StaffProfile ONLY when isCurrentYear === true.
 */
export async function setYearClassTeachers(
  tx,
  schoolId,
  academicYearId,
  yearClassId,
  classId,
  staffIds = [],
  isCurrentYear = false
) {
  const uniqueIds = await validateActiveYearStaffIds(tx, schoolId, staffIds);
  const primaryId = uniqueIds[0] || null;

  const prevLinks = await tx.academicYearClassTeacher.findMany({
    where: { schoolId, yearClassId },
    select: { staffId: true }
  });
  const affectedStaff = new Set([...prevLinks.map((l) => l.staffId), ...uniqueIds]);

  await tx.academicYearClassTeacher.deleteMany({
    where: { schoolId, yearClassId }
  });

  if (uniqueIds.length > 0) {
    await tx.academicYearClassTeacher.createMany({
      data: uniqueIds.map((staffId) => ({
        schoolId,
        academicYearId,
        yearClassId,
        classId,
        staffId
      })),
      skipDuplicates: true
    });
  }

  await tx.academicYearClass.update({
    where: { id: yearClassId },
    data: {
      classTeacherId: primaryId,
      ...(uniqueIds.length > 0 ? { suggestedTeacherIds: [] } : {})
    }
  });

  if (isCurrentYear) {
    await tx.class.update({
      where: { schoolId_id: { schoolId, id: classId } },
      data: { classTeacherId: primaryId }
    });
    for (const sid of affectedStaff) {
      await syncStaffLegacyAssignments(tx, schoolId, sid);
    }
  }

  return uniqueIds;
}
