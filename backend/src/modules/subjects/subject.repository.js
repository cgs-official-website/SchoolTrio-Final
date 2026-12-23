import { prisma } from '../../database/prisma.client.js';

/**
 * Subject Data Access Repository Layer
 *
 * Strict Tenant Safety Rules:
 * 1. Every query must explicitly filter by schoolId.
 * 2. Cross-tenant reads and mutations are strictly prevented.
 * 3. Supports transaction propagation via optional `tx` parameter.
 */

const SUBJECT_SELECT_CONFIG = {
  id: true,
  schoolId: true,
  name: true,
  code: true,
  credits: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      timetablePeriods: true,
      lessonPlans: true,
      academicResources: true,
      assessments: true,
      homeworkAssignments: true
    }
  }
};

/**
 * Finds paginated subjects for a tenant with optional search and filtering.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options
 * @param {string} [options.search]
 * @param {string} [options.code]
 * @param {number} [options.skip=0]
 * @param {number} [options.take=20]
 * @param {string} [options.sort='name']
 * @param {string} [options.order='asc']
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Array>}
 */
export async function findSubjects(schoolId, options = {}, tx = prisma) {
  const where = { schoolId };

  if (options.search) {
    where.OR = [
      { name: { contains: options.search, mode: 'insensitive' } },
      { code: { contains: options.search, mode: 'insensitive' } }
    ];
  }

  if (options.code) {
    where.code = { equals: options.code, mode: 'insensitive' };
  }

  const orderBy = [];
  if (options.sort === 'code') {
    orderBy.push({ code: options.order || 'asc' });
    orderBy.push({ name: 'asc' });
  } else if (options.sort === 'credits') {
    orderBy.push({ credits: options.order || 'asc' });
    orderBy.push({ name: 'asc' });
  } else if (options.sort === 'createdAt') {
    orderBy.push({ createdAt: options.order || 'desc' });
  } else {
    orderBy.push({ name: options.order || 'asc' });
  }

  return tx.subject.findMany({
    where,
    select: SUBJECT_SELECT_CONFIG,
    skip: options.skip,
    take: options.take,
    orderBy
  });
}

/**
 * Counts total subjects matching filters for a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<number>}
 */
export async function countSubjects(schoolId, options = {}, tx = prisma) {
  const where = { schoolId };

  if (options.search) {
    where.OR = [
      { name: { contains: options.search, mode: 'insensitive' } },
      { code: { contains: options.search, mode: 'insensitive' } }
    ];
  }

  if (options.code) {
    where.code = { equals: options.code, mode: 'insensitive' };
  }

  return tx.subject.count({ where });
}

/**
 * Finds a single subject by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} subjectId - Subject UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findSubjectById(schoolId, subjectId, tx = prisma) {
  return tx.subject.findFirst({
    where: {
      id: subjectId,
      schoolId
    },
    select: SUBJECT_SELECT_CONFIG
  });
}

/**
 * Locks a single subject by ID exclusively (FOR UPDATE) within tenant context.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} subjectId - Subject UUID
 * @param {Object} [tx] - Transaction client
 * @returns {Promise<Object|null>}
 */
export async function findSubjectByIdForUpdate(schoolId, subjectId, tx = prisma) {
  const rows = await tx.$queryRaw`
    SELECT id, school_id AS "schoolId", name, code, credits
    FROM "subjects"
    WHERE "school_id" = ${schoolId}::uuid
      AND "id" = ${subjectId}::uuid
    FOR UPDATE
  `;
  return rows[0] || null;
}

/**
 * Finds a subject by name (case-insensitive) within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} name - Subject name
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findSubjectByName(schoolId, name, tx = prisma) {
  return tx.subject.findFirst({
    where: {
      schoolId,
      name: { equals: name, mode: 'insensitive' }
    },
    select: SUBJECT_SELECT_CONFIG
  });
}

/**
 * Finds a subject by code (case-insensitive) within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} code - Subject code
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findSubjectByCode(schoolId, code, tx = prisma) {
  return tx.subject.findFirst({
    where: {
      schoolId,
      code: { equals: code, mode: 'insensitive' }
    },
    select: SUBJECT_SELECT_CONFIG
  });
}

/**
 * Creates a new subject for a tenant.
 *
 * @param {Object} data
 * @param {string} data.schoolId - Tenant UUID
 * @param {string} data.name - Subject name
 * @param {string|null} [data.code] - Subject code
 * @param {number|null} [data.credits] - Subject credits
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function createSubject(data, tx = prisma) {
  const created = await tx.subject.create({
    data: {
      schoolId: data.schoolId,
      name: data.name,
      code: data.code || null,
      credits: data.credits !== undefined ? data.credits : null
    },
    select: {
      id: true,
      schoolId: true,
      name: true,
      code: true,
      credits: true,
      createdAt: true,
      updatedAt: true
    }
  });

  return {
    ...created,
    _count: {
      timetablePeriods: 0,
      lessonPlans: 0,
      academicResources: 0,
      assessments: 0,
      homeworkAssignments: 0
    }
  };
}

/**
 * Updates a subject within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} subjectId - Subject UUID
 * @param {Object} data - Update data
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function updateSubject(schoolId, subjectId, data, tx = prisma) {
  return tx.subject.update({
    where: {
      schoolId_id: {
        schoolId,
        id: subjectId
      }
    },
    data,
    select: SUBJECT_SELECT_CONFIG
  });
}

/**
 * Deletes a subject within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} subjectId - Subject UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function deleteSubject(schoolId, subjectId, tx = prisma) {
  return tx.subject.delete({
    where: {
      schoolId_id: {
        schoolId,
        id: subjectId
      }
    }
  });
}

/**
 * Checks all blocking dependencies for a Subject within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} subjectId - Subject UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<{ assessments: number, homeworkAssignments: number, lessonPlans: number, timetablePeriods: number, academicResources: number }>}
 */
export async function countSubjectDependencies(schoolId, subjectId, tx = prisma) {
  const [
    assessments,
    homeworkAssignments,
    lessonPlans,
    timetablePeriods,
    academicResources
  ] = await Promise.all([
    tx.assessment.count({ where: { schoolId, subjectId } }),
    tx.homeworkAssignment.count({ where: { schoolId, subjectId } }),
    tx.lessonPlan.count({ where: { schoolId, subjectId } }),
    // Intentionally all-years so subjects referenced in any academic year's timetable stay protected
    tx.timetablePeriod.count({ where: { schoolId, subjectId } }),
    tx.academicResource.count({ where: { schoolId, subjectId } })
  ]);

  return {
    assessments,
    homeworkAssignments,
    lessonPlans,
    timetablePeriods,
    academicResources
  };
}

// ============================================================
// ACADEMIC YEAR SCOPED SUBJECT REPOSITORY HELPERS
// ============================================================

const SUBJECT_TEACHER_STAFF_SELECT = {
  id: true,
  name: true,
  employeeId: true,
  designation: true,
  email: true,
  phone: true
};

const YEAR_SUBJECT_INCLUDE_CONFIG = {
  subject: {
    select: SUBJECT_SELECT_CONFIG
  },
  teachers: {
    select: {
      staff: {
        select: SUBJECT_TEACHER_STAFF_SELECT
      }
    },
    orderBy: { createdAt: 'asc' }
  }
};

export function formatYearSubjectRow(row, isCurrentYear = true, staffLookup = null) {
  if (!row) return row;
  const assignedTeachers = Array.isArray(row.teachers)
    ? row.teachers.map((t) => t?.staff).filter(Boolean)
    : [];
  const suggestedTeacherIds = Array.isArray(row.suggestedTeacherIds) ? row.suggestedTeacherIds : [];
  const suggestedTeachers = staffLookup
    ? suggestedTeacherIds.map((id) => staffLookup.get(id)).filter(Boolean)
    : [];

  return {
    id: row.subjectId,
    yearSubjectId: row.id,
    academicYearId: row.academicYearId,
    schoolId: row.schoolId,
    name: row.name || row.subject?.name || '',
    code: row.code !== undefined ? row.code : (row.subject?.code ?? null),
    credits: row.credits !== undefined ? row.credits : (row.subject?.credits ?? null),
    assignedTeachers,
    assignedTeacherIds: assignedTeachers.map((t) => t.id),
    suggestedTeacherIds,
    suggestedTeachers,
    carriedFromYearId: row.carriedFromYearId || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    _count: isCurrentYear && row.subject?._count
      ? row.subject._count
      : {
          timetablePeriods: 0,
          lessonPlans: 0,
          academicResources: 0,
          assessments: 0,
          homeworkAssignments: 0
        }
  };
}

function buildYearSubjectWhere(schoolId, academicYearId, options = {}) {
  const where = { schoolId, academicYearId };

  if (options.search) {
    const term = options.search;
    where.OR = [
      { name: { contains: term, mode: 'insensitive' } },
      { code: { contains: term, mode: 'insensitive' } }
    ];
  }

  if (options.code) {
    where.code = { equals: options.code, mode: 'insensitive' };
  }

  if (options.teacherId) {
    where.teachers = { some: { staffId: options.teacherId } };
  } else if (options.unassigned === true) {
    where.teachers = { none: {} };
  } else if (options.unassigned === false) {
    where.teachers = { some: {} };
  }

  return where;
}

async function buildSubjectSuggestedLookup(schoolId, rows = [], tx = prisma) {
  const ids = new Set();
  for (const r of rows) {
    (r.suggestedTeacherIds || []).forEach((id) => ids.add(id));
  }
  if (ids.size === 0) return null;

  const staff = await tx.staffProfile.findMany({
    where: { schoolId, id: { in: Array.from(ids) } },
    select: SUBJECT_TEACHER_STAFF_SELECT
  });
  return new Map(staff.map((s) => [s.id, s]));
}

export async function findYearSubjects(schoolId, academicYearId, options = {}, isCurrentYear = true, tx = prisma) {
  const where = buildYearSubjectWhere(schoolId, academicYearId, options);
  const orderBy = [];
  if (options.sort === 'code') {
    orderBy.push({ code: options.order || 'asc' });
    orderBy.push({ name: 'asc' });
  } else if (options.sort === 'credits') {
    orderBy.push({ credits: options.order || 'asc' });
    orderBy.push({ name: 'asc' });
  } else if (options.sort === 'createdAt') {
    orderBy.push({ createdAt: options.order || 'desc' });
  } else {
    orderBy.push({ name: options.order || 'asc' });
  }

  const rows = await tx.academicYearSubject.findMany({
    where,
    include: YEAR_SUBJECT_INCLUDE_CONFIG,
    skip: options.skip,
    take: options.take,
    orderBy
  });

  const staffLookup = await buildSubjectSuggestedLookup(schoolId, rows, tx);
  return rows.map((r) => formatYearSubjectRow(r, isCurrentYear, staffLookup));
}

export async function countYearSubjects(schoolId, academicYearId, options = {}, tx = prisma) {
  const where = buildYearSubjectWhere(schoolId, academicYearId, options);
  return tx.academicYearSubject.count({ where });
}

export async function findYearSubjectById(schoolId, academicYearId, subjectId, isCurrentYear = true, tx = prisma) {
  const row = await tx.academicYearSubject.findFirst({
    where: { schoolId, academicYearId, subjectId },
    include: YEAR_SUBJECT_INCLUDE_CONFIG
  });
  if (!row) return null;
  const staffLookup = await buildSubjectSuggestedLookup(schoolId, [row], tx);
  return formatYearSubjectRow(row, isCurrentYear, staffLookup);
}

export async function findYearSubjectByName(schoolId, academicYearId, name, tx = prisma) {
  const row = await tx.academicYearSubject.findFirst({
    where: {
      schoolId,
      academicYearId,
      OR: [
        { name: { equals: name, mode: 'insensitive' } },
        { name: null, subject: { name: { equals: name, mode: 'insensitive' } } }
      ]
    },
    include: YEAR_SUBJECT_INCLUDE_CONFIG
  });
  return row ? formatYearSubjectRow(row, true) : null;
}

export async function findYearSubjectByCode(schoolId, academicYearId, code, tx = prisma) {
  const row = await tx.academicYearSubject.findFirst({
    where: {
      schoolId,
      academicYearId,
      OR: [
        { code: { equals: code, mode: 'insensitive' } },
        { code: null, subject: { code: { equals: code, mode: 'insensitive' } } }
      ]
    },
    include: YEAR_SUBJECT_INCLUDE_CONFIG
  });
  return row ? formatYearSubjectRow(row, true) : null;
}
