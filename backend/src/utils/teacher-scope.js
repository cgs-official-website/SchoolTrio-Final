import { prisma } from '../database/prisma.client.js';
import { SYSTEM_ROLES } from '../config/constants.js';
import { hasAdminPanelScope } from './access-scope.js';
import { liveTimetableWhere } from '../modules/timetables/timetable-year.helper.js';

export function isTeacherActor(actor) {
  // A teaching staff member holding an admin-panel role is not limited to their own classes
  if (hasAdminPanelScope(actor)) return false;
  const role = (actor?.systemRole || actor?.role || '').toUpperCase();
  return role === SYSTEM_ROLES.TEACHER || role === 'TEACHER';
}

const idList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);

// Stored ids may be class ids or section ids; resolve both to { classId, sectionId }
async function resolveUnits(schoolId, ids) {
  if (!ids.length) return [];
  const [sections, classes] = await Promise.all([
    prisma.section.findMany({ where: { schoolId, id: { in: ids } }, select: { id: true, classId: true } }),
    prisma.class.findMany({ where: { schoolId, id: { in: ids } }, select: { id: true } })
  ]);
  return [
    ...classes.map((c) => ({ classId: c.id, sectionId: null })),
    ...sections.map((s) => ({ classId: s.classId, sectionId: s.id }))
  ];
}

/**
 * headedClassIds : classes where she is class teacher (READ-ONLY)
 * teachingUnits  : { classId, sectionId|null, subjectId|null } (ENTRY). subjectId null = any subject.
 */
export async function getTeacherScope(schoolId, userId) {
  const profile = await prisma.staffProfile.findFirst({
    where: { schoolId, userId },
    include: {
      headedClasses: { select: { id: true } },
      sectionClassTeacherLinks: {
        select: {
          sectionId: true,
          section: { select: { id: true, classId: true } }
        }
      }
    }
  });
  if (!profile) return null;

  const custom = profile.customData || {};
  const assignments = custom.assignments || {};

  // Class teacher classes & sections (source of truth: SectionClassTeacher join table + legacy fallbacks)
  const joinedSectionUnits = Array.isArray(profile.sectionClassTeacherLinks)
    ? profile.sectionClassTeacherLinks
      .map((l) => l.section)
      .filter(Boolean)
      .map((s) => ({ classId: s.classId, sectionId: s.id }))
    : [];
  const legacySectionIds = idList(assignments.assignedSectionIds);
  const headedRaw = [
    ...legacySectionIds,
    profile.assignedClassId,
    assignments.assignedClassId
  ].filter((x) => typeof x === 'string' && x);
  const resolvedHeaded = joinedSectionUnits.length > 0
    ? await resolveUnits(schoolId, legacySectionIds)
    : await resolveUnits(schoolId, headedRaw);
  const allHeaded = [
    ...joinedSectionUnits,
    ...profile.headedClasses.map((c) => ({ classId: c.id, sectionId: null })),
    ...resolvedHeaded
  ];
  const dedupedHeaded = Array.from(
    new Map(allHeaded.map((u) => [`${u.classId}:${u.sectionId || ''}`, u])).values()
  );
  const sectionSpecific = new Set(dedupedHeaded.filter((u) => u.sectionId).map((u) => u.classId));
  const headedUnits = dedupedHeaded.filter((u) => u.sectionId || !sectionSpecific.has(u.classId));
  const headedClassIds = new Set(headedUnits.map((u) => u.classId));

  // Teaching units
  const subjectIds = [...new Set([...idList(assignments.assignedSubjectIds), ...idList(custom.assignedSubjectIds)])];
  const rawUnitIds = [...new Set([...idList(assignments.subjectClassIds), ...idList(custom.subjectClassIds)])];
  const teachingUnits = [];

  // Timetable first: exact class + section + subject (live published current year only)
  const liveTtWhere = await liveTimetableWhere(schoolId);
  const periods = await prisma.timetablePeriod.findMany({
    where: { ...liveTtWhere, teacherId: profile.id, subjectId: { not: null } },
    select: { classId: true, sectionId: true, subjectId: true }
  });
  periods.forEach((p) =>
    teachingUnits.push({ classId: p.classId, sectionId: p.sectionId, subjectId: p.subjectId })
  );

  // Profile assignments only where the timetable has no entry
  for (const u of await resolveUnits(schoolId, rawUnitIds)) {
    const inTimetable = periods.some(
      (p) =>
        p.classId === u.classId &&
        (!u.sectionId || !p.sectionId || p.sectionId === u.sectionId)
    );
    if (inTimetable) continue;
    subjectIds.forEach((subjectId) => teachingUnits.push({ ...u, subjectId }));
  }

  return { profile, headedClassIds, headedUnits, teachingUnits };
}

export function getAssessmentAccess(scope, { classId, sectionId = null, subjectId = null }) {
  const isClassTeacher = scope.headedUnits.some(
    (u) => u.classId === classId && (!u.sectionId || !sectionId || u.sectionId === sectionId)
  );
  const canEdit = scope.teachingUnits.some(
    (u) =>
      u.classId === classId &&
      (!u.sectionId || !sectionId || u.sectionId === sectionId) &&
      (!subjectId || !u.subjectId || u.subjectId === subjectId)
  );
  return { isClassTeacher, canEdit, canView: isClassTeacher || canEdit };
}

// Prisma OR-filter limiting assessments to what the teacher may see
export function buildScopeFilter(scope) {
  const or = [];
  for (const h of scope.headedUnits) {
    or.push({
      classId: h.classId,
      ...(h.sectionId ? { AND: [{ OR: [{ sectionId: null }, { sectionId: h.sectionId }] }] } : {})
    });
  }
  for (const u of scope.teachingUnits) {
    const and = [];
    if (u.sectionId) and.push({ OR: [{ sectionId: null }, { sectionId: u.sectionId }] });
    if (u.subjectId) and.push({ OR: [{ subjectId: null }, { subjectId: u.subjectId }] });
    or.push({ classId: u.classId, ...(and.length ? { AND: and } : {}) });
  }
  return or.length ? or : null;
}

export function summarizeClasses(scope) {
  const map = new Map();
  const get = (id) => {
    if (!map.has(id)) map.set(id, { id, isClassTeacher: false, anySubject: false, subjectIds: new Set() });
    return map.get(id);
  };
  scope.headedClassIds.forEach((id) => { get(id).isClassTeacher = true; });
  for (const u of scope.teachingUnits) {
    const c = get(u.classId);
    if (!u.subjectId) c.anySubject = true;
    else c.subjectIds.add(u.subjectId);
  }
  return [...map.values()].map((c) => ({
    id: c.id,
    isClassTeacher: c.isClassTeacher,
    canEnterMarks: c.anySubject || c.subjectIds.size > 0,
    teachingSubjectIds: c.anySubject ? null : [...c.subjectIds] // null = any subject
  }));
}