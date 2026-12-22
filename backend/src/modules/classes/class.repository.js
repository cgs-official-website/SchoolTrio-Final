import { prisma } from '../../database/prisma.client.js';

/**
 * Class and Section Data Access Repository Layer
 *
 * Strict Tenant Safety Rules:
 * 1. Every query must explicitly filter by schoolId.
 * 2. Cross-tenant reads and mutations are strictly prevented.
 * 3. Supports transaction propagation via optional `tx` parameter.
 */

const SECTION_TEACHER_STAFF_SELECT = {
  id: true,
  name: true,
  employeeId: true,
  designation: true,
  email: true,
  phone: true
};

const SECTION_SELECT_CONFIG = {
  id: true,
  classId: true,
  name: true,
  classTeacherId: true,
  classTeacher: {
    select: SECTION_TEACHER_STAFF_SELECT
  },
  classTeachers: {
    select: {
      staff: {
        select: SECTION_TEACHER_STAFF_SELECT
      }
    },
    orderBy: {
      createdAt: 'asc'
    }
  },
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      students: true
    }
  }
};

export function formatSectionTeachers(sec) {
  if (!sec) return sec;
  const joined = Array.isArray(sec.classTeachers)
    ? sec.classTeachers.map((ct) => ct?.staff || (ct?.id ? ct : null)).filter(Boolean)
    : [];
  const classTeachers = joined.length > 0
    ? joined
    : (sec.classTeacher ? [sec.classTeacher] : []);
  return {
    ...sec,
    classTeachers,
    classTeacher: classTeachers[0] || sec.classTeacher || null
  };
}

export function formatClassWithSectionTeachers(cls) {
  if (!cls) return cls;
  if (!Array.isArray(cls.sections)) return cls;
  return {
    ...cls,
    sections: cls.sections.map(formatSectionTeachers)
  };
}

const CLASS_INCLUDE_CONFIG = {
  category: {
    select: {
      id: true,
      name: true,
      displayOrder: true
    }
  },
  classTeacher: {
    select: {
      id: true,
      name: true,
      employeeId: true,
      designation: true,
      staffType: true,
      email: true,
      phone: true
    }
  },
  sections: {
    select: SECTION_SELECT_CONFIG,
    orderBy: {
      name: 'asc'
    }
  },
  _count: {
    select: {
      students: true,
      sections: true
    }
  }
};

/**
 * Finds paginated classes for a tenant with optional filtering.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options
 * @param {string} [options.search]
 * @param {string} [options.categoryId]
 * @param {boolean} [options.hasTeacher]
 * @param {number} [options.skip=0]
 * @param {number} [options.take=20]
 * @param {string} [options.sort='name']
 * @param {string} [options.order='asc']
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Array>}
 */
export async function findClasses(schoolId, options = {}, tx = prisma) {
  const where = { schoolId };

  if (options.categoryId) {
    where.categoryId = options.categoryId;
  }

  if (options.search) {
    where.name = { contains: options.search, mode: 'insensitive' };
  }

  if (options.hasTeacher === true) {
    where.OR = [
      { classTeacherId: { not: null } },
      { sections: { some: { classTeachers: { some: {} } } } }
    ];
  } else if (options.hasTeacher === false) {
    where.classTeacherId = null;
    where.sections = { none: { classTeachers: { some: {} } } };
  }

  const orderBy = [];
  if (options.sort === 'gradeLevel') {
    orderBy.push({ gradeLevel: options.order || 'asc' });
    orderBy.push({ name: 'asc' });
  } else if (options.sort === 'createdAt') {
    orderBy.push({ createdAt: options.order || 'desc' });
  } else {
    orderBy.push({ name: options.order || 'asc' });
  }

  const rows = await tx.class.findMany({
    where,
    include: CLASS_INCLUDE_CONFIG,
    skip: options.skip,
    take: options.take,
    orderBy
  });
  return rows.map(formatClassWithSectionTeachers);
}

/**
 * Counts total classes matching filters for a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Object} options
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<number>}
 */
export async function countClasses(schoolId, options = {}, tx = prisma) {
  const where = { schoolId };

  if (options.categoryId) {
    where.categoryId = options.categoryId;
  }

  if (options.search) {
    where.name = { contains: options.search, mode: 'insensitive' };
  }

  if (options.hasTeacher === true) {
    where.OR = [
      { classTeacherId: { not: null } },
      { sections: { some: { classTeachers: { some: {} } } } }
    ];
  } else if (options.hasTeacher === false) {
    where.classTeacherId = null;
    where.sections = { none: { classTeachers: { some: {} } } };
  }

  return tx.class.count({ where });
}

/**
 * Finds a single class by ID within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findClassById(schoolId, classId, tx = prisma) {
  const row = await tx.class.findFirst({
    where: {
      id: classId,
      schoolId
    },
    include: CLASS_INCLUDE_CONFIG
  });
  return formatClassWithSectionTeachers(row);
}

/**
 * Finds a class by name (case-insensitive) within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} name - Class name
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findClassByName(schoolId, name, tx = prisma) {
  const row = await tx.class.findFirst({
    where: {
      schoolId,
      name: { equals: name, mode: 'insensitive' }
    },
    include: CLASS_INCLUDE_CONFIG
  });
  return formatClassWithSectionTeachers(row);
}

/**
 * Creates a new class for a tenant.
 *
 * @param {Object} data
 * @param {string} data.schoolId - Tenant UUID
 * @param {string} data.name - Class name
 * @param {string|null} [data.categoryId]
 * @param {number|null} [data.gradeLevel]
 * @param {string|null} [data.classTeacherId]
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function createClass(data, tx = prisma) {
  const row = await tx.class.create({
    data: {
      schoolId: data.schoolId,
      name: data.name,
      categoryId: data.categoryId || null,
      gradeLevel: data.gradeLevel !== undefined ? data.gradeLevel : null,
      classTeacherId: data.classTeacherId || null
    },
    include: CLASS_INCLUDE_CONFIG
  });
  return formatClassWithSectionTeachers(row);
}

/**
 * Updates a class within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} data - Update data
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function updateClass(schoolId, classId, data, tx = prisma) {
  const row = await tx.class.update({
    where: {
      schoolId_id: {
        schoolId,
        id: classId
      }
    },
    data,
    include: CLASS_INCLUDE_CONFIG
  });
  return formatClassWithSectionTeachers(row);
}

/**
 * Deletes a class within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function deleteClass(schoolId, classId, tx = prisma) {
  return tx.class.delete({
    where: {
      schoolId_id: {
        schoolId,
        id: classId
      }
    }
  });
}

/**
 * Finds all sections for a class within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Array>}
 */
export async function findSectionsByClassId(schoolId, classId, tx = prisma) {
  const rows = await tx.section.findMany({
    where: {
      schoolId,
      classId
    },
    select: SECTION_SELECT_CONFIG,
    orderBy: {
      name: 'asc'
    }
  });
  return rows.map(formatSectionTeachers);
}

/**
 * Finds a specific section by ID within a class and tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findSectionById(schoolId, classId, sectionId, tx = prisma) {
  const row = await tx.section.findFirst({
    where: {
      id: sectionId,
      classId,
      schoolId
    },
    select: SECTION_SELECT_CONFIG
  });
  return formatSectionTeachers(row);
}

/**
 * Finds a section by name within a class and tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {string} name - Section name
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findSectionByName(schoolId, classId, name, tx = prisma) {
  return tx.section.findFirst({
    where: {
      schoolId,
      classId,
      name: { equals: name, mode: 'insensitive' }
    }
  });
}

/**
 * Creates a section within a class for a tenant.
 *
 * @param {Object} data
 * @param {string} data.schoolId - Tenant UUID
 * @param {string} data.classId - Class UUID
 * @param {string} data.name - Section name
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function createSection(data, tx = prisma) {
  const row = await tx.section.create({
    data: {
      schoolId: data.schoolId,
      classId: data.classId,
      name: data.name
    },
    select: SECTION_SELECT_CONFIG
  });
  return formatSectionTeachers(row);
}

/**
 * Updates a section within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} data - Update payload
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function updateSection(schoolId, sectionId, data, tx = prisma) {
  const row = await tx.section.update({
    where: {
      schoolId_id: {
        schoolId,
        id: sectionId
      }
    },
    data,
    select: SECTION_SELECT_CONFIG
  });
  return formatSectionTeachers(row);
}

/**
 * Deletes a section within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function deleteSection(schoolId, sectionId, tx = prisma) {
  return tx.section.delete({
    where: {
      schoolId_id: {
        schoolId,
        id: sectionId
      }
    }
  });
}

/**
 * Deletes all sections belonging to a class within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function deleteSectionsByClassId(schoolId, classId, tx = prisma) {
  return tx.section.deleteMany({
    where: {
      schoolId,
      classId
    }
  });
}

/**
 * Finds a ClassCategory by ID within a tenant to verify ownership.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} categoryId - Category UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findCategoryById(schoolId, categoryId, tx = prisma) {
  return tx.classCategory.findFirst({
    where: {
      id: categoryId,
      schoolId
    }
  });
}

/**
 * Finds a StaffProfile by ID within a tenant to verify ownership.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} staffId - StaffProfile UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findStaffProfileById(schoolId, staffId, tx = prisma) {
  return tx.staffProfile.findFirst({
    where: {
      id: staffId,
      schoolId
    }
  });
}

/**
 * Finds any class in tenant that currently has the specified staff member assigned as class teacher.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} staffId - StaffProfile UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object|null>}
 */
export async function findClassByClassTeacherId(schoolId, staffId, tx = prisma) {
  return tx.class.findFirst({
    where: {
      schoolId,
      classTeacherId: staffId
    }
  });
}

/**
 * Clears the class teacher field on a specific class.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function clearClassTeacherOnClass(schoolId, classId, tx = prisma) {
  return tx.class.update({
    where: {
      schoolId_id: {
        schoolId,
        id: classId
      }
    },
    data: {
      classTeacherId: null
    }
  });
}

/**
 * Sets assignedClassId on a StaffProfile.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} staffId - StaffProfile UUID
 * @param {string|null} classId - Class UUID or null
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<Object>}
 */
export async function updateStaffAssignedClass(schoolId, staffId, classId, tx = prisma) {
  return tx.staffProfile.update({
    where: {
      schoolId_id: {
        schoolId,
        id: staffId
      }
    },
    data: {
      assignedClassId: classId
    }
  });
}

/**
 * Checks all blocking dependencies for a Class within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} classId - Class UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<{ students: number, attendanceSessions: number, timetablePeriods: number, feeStructures: number, assessments: number, homeworkAssignments: number }>}
 */
export async function countClassDependencies(schoolId, classId, tx = prisma) {
  const [
    students,
    attendanceSessions,
    timetablePeriods,
    feeStructures,
    assessments,
    homeworkAssignments
  ] = await Promise.all([
    tx.student.count({ where: { schoolId, classId } }),
    tx.attendanceSession.count({ where: { schoolId, classId } }),
    // Intentionally all-years so classes referenced in any academic year's timetable cannot be silently orphaned
    tx.timetablePeriod.count({ where: { schoolId, classId } }),
    tx.feeStructure.count({ where: { schoolId, classId } }),
    tx.assessment.count({ where: { schoolId, classId } }),
    tx.homeworkAssignment.count({ where: { schoolId, classId } })
  ]);

  return {
    students,
    attendanceSessions,
    timetablePeriods,
    feeStructures,
    assessments,
    homeworkAssignments
  };
}

/**
 * Checks all blocking dependencies for a Section within a tenant.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {string} sectionId - Section UUID
 * @param {Object} [tx] - Optional transaction client
 * @returns {Promise<{ students: number, attendanceSessions: number, timetablePeriods: number }>}
 */
export async function countSectionDependencies(schoolId, sectionId, tx = prisma) {
  const [
    students,
    attendanceSessions,
    timetablePeriods
  ] = await Promise.all([
    tx.student.count({ where: { schoolId, sectionId } }),
    tx.attendanceSession.count({ where: { schoolId, sectionId } }),
    // Intentionally all-years so sections referenced in any academic year's timetable cannot be silently orphaned
    tx.timetablePeriod.count({ where: { schoolId, sectionId } })
  ]);

  return {
    students,
    attendanceSessions,
    timetablePeriods
  };
}

// ============================================================
// ACADEMIC YEAR SCOPED CLASS & SECTION REPOSITORY HELPERS
// ============================================================

const YEAR_SECTION_SELECT_CONFIG = {
  id: true,
  academicYearId: true,
  yearClassId: true,
  classId: true,
  sectionId: true,
  name: true,
  classTeacherId: true,
  suggestedTeacherIds: true,
  createdAt: true,
  updatedAt: true,
  classTeacher: {
    select: SECTION_TEACHER_STAFF_SELECT
  },
  classTeachers: {
    select: {
      staff: {
        select: SECTION_TEACHER_STAFF_SELECT
      }
    },
    orderBy: { createdAt: 'asc' }
  },
  section: {
    select: {
      id: true,
      name: true,
      _count: {
        select: { students: true }
      }
    }
  }
};

const YEAR_CLASS_INCLUDE_CONFIG = {
  category: {
    select: { id: true, name: true, displayOrder: true }
  },
  class: {
    select: {
      id: true,
      name: true,
      gradeLevel: true,
      _count: { select: { students: true } }
    }
  },
  classTeacher: {
    select: {
      id: true,
      name: true,
      employeeId: true,
      designation: true,
      staffType: true,
      email: true,
      phone: true
    }
  },
  classTeachers: {
    select: {
      staff: {
        select: SECTION_TEACHER_STAFF_SELECT
      }
    },
    orderBy: { createdAt: 'asc' }
  },
  sections: {
    select: YEAR_SECTION_SELECT_CONFIG,
    orderBy: { name: 'asc' }
  }
};

export function formatYearSectionRow(sec, isCurrentYear = true, staffLookup = null) {
  if (!sec) return sec;
  const joined = Array.isArray(sec.classTeachers)
    ? sec.classTeachers.map((ct) => ct?.staff).filter(Boolean)
    : [];
  const classTeachers = joined.length > 0 ? joined : (sec.classTeacher ? [sec.classTeacher] : []);
  const suggestedTeacherIds = Array.isArray(sec.suggestedTeacherIds) ? sec.suggestedTeacherIds : [];
  const suggestedTeachers = staffLookup
    ? suggestedTeacherIds.map((id) => staffLookup.get(id)).filter(Boolean)
    : [];

  return {
    id: sec.sectionId,
    yearSectionId: sec.id,
    academicYearId: sec.academicYearId,
    classId: sec.classId,
    name: sec.name || sec.section?.name || '',
    classTeacherId: classTeachers[0]?.id || sec.classTeacherId || null,
    classTeacher: classTeachers[0] || sec.classTeacher || null,
    classTeachers,
    suggestedTeacherIds,
    suggestedTeachers,
    createdAt: sec.createdAt,
    updatedAt: sec.updatedAt,
    _count: {
      students: isCurrentYear ? (sec.section?._count?.students ?? 0) : 0
    }
  };
}

export function formatYearClassRow(row, isCurrentYear = true, staffLookup = null) {
  if (!row) return row;
  const sections = Array.isArray(row.sections)
    ? row.sections.map((s) => formatYearSectionRow(s, isCurrentYear, staffLookup))
    : [];

  const joinedClassTeachers = Array.isArray(row.classTeachers)
    ? row.classTeachers.map((ct) => ct?.staff).filter(Boolean)
    : [];
  const classTeachers = sections.length === 0
    ? (joinedClassTeachers.length > 0 ? joinedClassTeachers : (row.classTeacher ? [row.classTeacher] : []))
    : [];

  const firstSectionWithTeacher = sections.find((s) => s.classTeacherId || s.classTeachers.length > 0);
  const primaryTeacher = sections.length > 0
    ? (firstSectionWithTeacher?.classTeacher || row.classTeacher || null)
    : (classTeachers[0] || row.classTeacher || null);

  const suggestedTeacherIds = Array.isArray(row.suggestedTeacherIds) ? row.suggestedTeacherIds : [];
  const suggestedTeachers = staffLookup
    ? suggestedTeacherIds.map((id) => staffLookup.get(id)).filter(Boolean)
    : [];

  return {
    id: row.classId,
    yearClassId: row.id,
    academicYearId: row.academicYearId,
    schoolId: row.schoolId,
    categoryId: row.categoryId || null,
    category: row.category || null,
    name: row.name || row.class?.name || '',
    gradeLevel: row.gradeLevel ?? row.class?.gradeLevel ?? null,
    classTeacherId: primaryTeacher?.id || row.classTeacherId || null,
    classTeacher: primaryTeacher,
    classTeachers,
    suggestedTeacherIds,
    suggestedTeachers,
    carriedFromYearId: row.carriedFromYearId || null,
    sections,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    _count: {
      students: isCurrentYear ? (row.class?._count?.students ?? 0) : 0,
      sections: sections.length
    }
  };
}

function buildYearClassWhere(schoolId, academicYearId, options = {}) {
  const where = { schoolId, academicYearId };

  if (options.categoryId) {
    where.categoryId = options.categoryId;
  }

  if (options.search) {
    const term = options.search;
    where.OR = [
      { name: { contains: term, mode: 'insensitive' } },
      { class: { name: { contains: term, mode: 'insensitive' } } }
    ];
  }

  if (options.hasTeacher === true) {
    where.AND = [
      ...(where.AND || []),
      {
        OR: [
          { classTeacherId: { not: null } },
          { classTeachers: { some: {} } },
          { sections: { some: { classTeachers: { some: {} } } } }
        ]
      }
    ];
  } else if (options.hasTeacher === false) {
    where.AND = [
      ...(where.AND || []),
      {
        classTeacherId: null,
        classTeachers: { none: {} },
        sections: { none: { classTeachers: { some: {} } } }
      }
    ];
  }

  return where;
}

async function buildSuggestedStaffLookup(schoolId, rows = [], tx = prisma) {
  const ids = new Set();
  for (const r of rows) {
    (r.suggestedTeacherIds || []).forEach((id) => ids.add(id));
    (r.sections || []).forEach((s) => (s.suggestedTeacherIds || []).forEach((id) => ids.add(id)));
  }
  if (ids.size === 0) return null;

  const staff = await tx.staffProfile.findMany({
    where: { schoolId, id: { in: Array.from(ids) } },
    select: SECTION_TEACHER_STAFF_SELECT
  });
  return new Map(staff.map((s) => [s.id, s]));
}

export async function findYearClasses(schoolId, academicYearId, options = {}, isCurrentYear = true, tx = prisma) {
  const where = buildYearClassWhere(schoolId, academicYearId, options);
  const orderBy = [];
  if (options.sort === 'gradeLevel') {
    orderBy.push({ gradeLevel: options.order || 'asc' });
    orderBy.push({ name: 'asc' });
  } else if (options.sort === 'createdAt') {
    orderBy.push({ createdAt: options.order || 'desc' });
  } else {
    orderBy.push({ name: options.order || 'asc' });
  }

  const rows = await tx.academicYearClass.findMany({
    where,
    include: YEAR_CLASS_INCLUDE_CONFIG,
    skip: options.skip,
    take: options.take,
    orderBy
  });

  const staffLookup = await buildSuggestedStaffLookup(schoolId, rows, tx);
  return rows.map((r) => formatYearClassRow(r, isCurrentYear, staffLookup));
}

export async function countYearClasses(schoolId, academicYearId, options = {}, tx = prisma) {
  const where = buildYearClassWhere(schoolId, academicYearId, options);
  return tx.academicYearClass.count({ where });
}

export async function findYearClassById(schoolId, academicYearId, classId, isCurrentYear = true, tx = prisma) {
  const row = await tx.academicYearClass.findFirst({
    where: { schoolId, academicYearId, classId },
    include: YEAR_CLASS_INCLUDE_CONFIG
  });
  if (!row) return null;
  const staffLookup = await buildSuggestedStaffLookup(schoolId, [row], tx);
  return formatYearClassRow(row, isCurrentYear, staffLookup);
}

export async function findYearClassByName(schoolId, academicYearId, name, tx = prisma) {
  const row = await tx.academicYearClass.findFirst({
    where: {
      schoolId,
      academicYearId,
      OR: [
        { name: { equals: name, mode: 'insensitive' } },
        { name: null, class: { name: { equals: name, mode: 'insensitive' } } }
      ]
    },
    include: YEAR_CLASS_INCLUDE_CONFIG
  });
  if (!row) return null;
  const staffLookup = await buildSuggestedStaffLookup(schoolId, [row], tx);
  return formatYearClassRow(row, true, staffLookup);
}

export async function findYearSectionById(schoolId, academicYearId, classId, sectionId, isCurrentYear = true, tx = prisma) {
  const row = await tx.academicYearSection.findFirst({
    where: { schoolId, academicYearId, classId, sectionId },
    select: YEAR_SECTION_SELECT_CONFIG
  });
  if (!row) return null;
  const staffLookup = await buildSuggestedStaffLookup(schoolId, [row], tx);
  return formatYearSectionRow(row, isCurrentYear, staffLookup);
}

export async function findYearSectionByName(schoolId, academicYearId, classId, name, tx = prisma) {
  return tx.academicYearSection.findFirst({
    where: {
      schoolId,
      academicYearId,
      classId,
      OR: [
        { name: { equals: name, mode: 'insensitive' } },
        { name: null, section: { name: { equals: name, mode: 'insensitive' } } }
      ]
    },
    select: YEAR_SECTION_SELECT_CONFIG
  });
}

export async function findYearSectionsByClassId(schoolId, academicYearId, classId, isCurrentYear = true, tx = prisma) {
  const rows = await tx.academicYearSection.findMany({
    where: { schoolId, academicYearId, classId },
    select: YEAR_SECTION_SELECT_CONFIG,
    orderBy: { name: 'asc' }
  });
  const staffLookup = await buildSuggestedStaffLookup(schoolId, rows, tx);
  return rows.map((r) => formatYearSectionRow(r, isCurrentYear, staffLookup));
}
