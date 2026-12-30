import { prisma } from '../../database/prisma.client.js';

/**
 * Assessment Grade Repository
 * Multi-tenant data access operations for student assessment marks.
 */

/**
 * Finds parent assessment for validation and authorization.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Object|null>}
 */
export async function findAssessmentForGradeOperation(schoolId, assessmentId, tx = prisma) {
  return tx.assessment.findFirst({
    where: {
      id: assessmentId,
      schoolId
    },
    select: {
      id: true,
      schoolId: true,
      classId: true,
      sectionId: true,
      status: true,
      title: true,
      totalMarks: true,
      passingMarks: true,
      examId: true,
      subjectId: true
    }
  });
}

/**
 * Finds student for membership and enrollment validation.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Object|null>}
 */
export async function findStudentForGradeOperation(schoolId, studentId, tx = prisma) {
  return tx.student.findFirst({
    where: {
      id: studentId,
      schoolId
    },
    select: {
      id: true,
      schoolId: true,
      classId: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      status: true
    }
  });
}

/**
 * Finds multiple students by IDs for efficient bulk validation.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {Array<string>} studentIds - Array of Student UUIDs
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Array<Object>>}
 */
export async function findStudentsByIdsForGradeOperation(schoolId, studentIds, tx = prisma) {
  return tx.student.findMany({
    where: {
      schoolId,
      id: { in: studentIds }
    },
    select: {
      id: true,
      schoolId: true,
      classId: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      status: true
    }
  });
}

/**
 * Finds a single recorded grade record.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Object|null>}
 */
export async function findGrade(schoolId, assessmentId, studentId, tx = prisma) {
  return tx.assessmentGrade.findFirst({
    where: {
      schoolId,
      assessmentId,
      studentId
    },
    include: {
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          admissionNumber: true,
          rollNumber: true
        }
      }
    }
  });
}

/**
 * Lists all recorded grades for a single student in one query, avoiding per-assessment 404 polling.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [options={}] - Optional filters ({ classId, publishedExamsOnly, limit })
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Array<Object>>}
 */
export async function findGradesByStudent(schoolId, studentId, options = {}, tx = prisma) {
  const assessmentWhere = {
    schoolId
  };

  if (options.classId) {
    assessmentWhere.classId = options.classId;
  }

  if (options.publishedExamsOnly) {
    assessmentWhere.OR = [
      { examId: null },
      { exam: { status: { in: ['PUBLISHED', 'FINALIZED'] } } }
    ];
  }

  return tx.assessmentGrade.findMany({
    where: {
      schoolId,
      studentId,
      assessment: assessmentWhere
    },
    take: options.limit || 100,
    orderBy: {
      assessment: {
        date: 'desc'
      }
    },
    include: {
      assessment: {
        select: {
          id: true,
          title: true,
          totalMarks: true,
          passingMarks: true,
          date: true,
          createdAt: true,
          classId: true,
          sectionId: true,
          subjectId: true,
          examId: true
        }
      }
    }
  });
}

/**
 * Lists all recorded marks for a given assessment with student info.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {Object} [options={}] - Filter and pagination options
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<{ items: Array<Object>, total: number }>}
 */
export async function findGradesByAssessment(schoolId, assessmentId, options = {}, tx = prisma) {
  const where = {
    schoolId,
    assessmentId
  };

  const studentFilter = {};
  if (options.sectionId) {
    studentFilter.sectionId = options.sectionId;
  } else if (Array.isArray(options.sectionIds) && options.sectionIds.length > 0) {
    studentFilter.sectionId = { in: options.sectionIds };
  }

  if (options.search) {
    studentFilter.OR = [
      { firstName: { contains: options.search, mode: 'insensitive' } },
      { lastName: { contains: options.search, mode: 'insensitive' } },
      { admissionNumber: { contains: options.search, mode: 'insensitive' } }
    ];
  }

  if (Object.keys(studentFilter).length > 0) {
    where.student = studentFilter;
  }

  const [total, items] = await Promise.all([
    tx.assessmentGrade.count({ where }),
    tx.assessmentGrade.findMany({
      where,
      skip: options.skip || 0,
      take: options.limit || 100,
      orderBy: options.sort
        ? { [options.sort]: options.order || 'asc' }
        : { student: { firstName: 'asc' } },
      include: {
        student: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            admissionNumber: true,
            rollNumber: true
          }
        }
      }
    })
  ]);

  return { items, total };
}

/**
 * Atomically creates or updates an assessment grade.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {string} studentId - Student UUID
 * @param {Object} data - Grade attributes ({ marksObtained, remarks })
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Object>}
 */
export async function upsertGrade(schoolId, assessmentId, studentId, data, tx = prisma) {
  return tx.assessmentGrade.upsert({
    where: {
      schoolId_assessmentId_studentId: {
        schoolId,
        assessmentId,
        studentId
      }
    },
    update: {
      marksObtained: data.marksObtained,
      isAbsent: data.isAbsent !== undefined ? data.isAbsent : false,
      isExempt: data.isExempt !== undefined ? data.isExempt : false,
      remarks: data.remarks !== undefined ? data.remarks : undefined,
      grade: data.grade !== undefined ? data.grade : undefined,
      ...(data.enteredById !== undefined && { enteredById: data.enteredById }),
      ...(data.enteredByName !== undefined && { enteredByName: data.enteredByName })
    },
    create: {
      schoolId,
      assessmentId,
      studentId,
      marksObtained: data.marksObtained,
      isAbsent: data.isAbsent || false,
      isExempt: data.isExempt || false,
      remarks: data.remarks || null,
      grade: data.grade || null,
      enteredById: data.enteredById || null,
      enteredByName: data.enteredByName || null
    },
    include: {
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          admissionNumber: true,
          rollNumber: true
        }
      }
    }
  });
}

/**
 * Deletes an existing assessment grade record.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {string} studentId - Student UUID
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Object>}
 */
export async function deleteGrade(schoolId, assessmentId, studentId, tx = prisma) {
  return tx.assessmentGrade.delete({
    where: {
      schoolId_assessmentId_studentId: {
        schoolId,
        assessmentId,
        studentId
      }
    }
  });
}

/**
 * Counts recorded grades for an assessment.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<number>}
 */
export async function countGradesForAssessment(schoolId, assessmentId, tx = prisma) {
  return tx.assessmentGrade.count({
    where: { schoolId, assessmentId }
  });
}

/**
 * Deletes all recorded grades for an assessment within a tenant.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} assessmentId - Assessment UUID
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<{ count: number }>}
 */
export async function deleteAllGradesForAssessment(schoolId, assessmentId, tx = prisma) {
  return tx.assessmentGrade.deleteMany({
    where: { schoolId, assessmentId }
  });
}

/**
 * Resolves teacher StaffProfile by User ID for class-based authorization.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} userId - User UUID
 * @param {Object} [tx=prisma] - Optional Prisma transaction client
 * @returns {Promise<Object|null>}
 */
export async function findStaffProfileByUserId(schoolId, userId, tx = prisma) {
  return tx.staffProfile.findFirst({
    where: {
      schoolId,
      userId
    },
    select: {
      id: true,
      assignedClassId: true,
      name: true,
      customData: true
    }
  });
}

export async function updateAssessmentStatus(schoolId, assessmentId, status, tx = prisma) {
  return tx.assessment.update({
    where: {
      id: assessmentId,
      schoolId
    },
    data: {
      status
    }
  });
}

/**
 * Executes operations inside a Prisma interactive transaction.
 *
 * @param {Function} callback - Async function receiving the transaction client
 * @returns {Promise<any>}
 */
export async function executeInTransaction(callback) {
  return prisma.$transaction(async (tx) => {
    return callback(tx);
  }, {
    // A class is saved one student at a time, which can exceed Prisma's 5s default on a remote database
    maxWait: 10000,
    timeout: 60000
  });
}
