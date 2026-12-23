import { prisma } from '../../database/prisma.client.js';
import {
  ensureCurrentYear,
  findYearByIdOrLabel,
  getYearPolicy
} from './academic-year.service.js';
import { hasAdminPanelScope } from '../../utils/access-scope.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/app-error.js';

const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL']);

export const MODULE_KEYS = {
  CLASSES: 'CLASSES',
  SUBJECTS: 'SUBJECTS',
  STAFF: 'STAFF',
  STUDENTS: 'STUDENTS'
};

export const EXIT_STAFF_STATUSES = new Set(['resigned', 'relieved', 'terminated']);

export function isStaffExitedForYear(staffProfile, targetYear) {
  if (!staffProfile) return { exited: false, reason: null };
  const statusLower = String(staffProfile.status || '').trim().toLowerCase();
  if (!EXIT_STAFF_STATUSES.has(statusLower)) {
    return { exited: false, reason: null };
  }
  const endDate = staffProfile.employmentEndDate ? String(staffProfile.employmentEndDate).trim() : null;
  if (endDate && targetYear?.startDate) {
    if (String(targetYear.startDate) > endDate) {
      return {
        exited: true,
        reason: `${staffProfile.name} has status "${staffProfile.status}" (employment ended ${endDate}), which precedes academic year ${targetYear.label} (starts ${targetYear.startDate}).`
      };
    }
    return { exited: false, reason: null };
  }
  return {
    exited: true,
    reason: `${staffProfile.name} has permanent employment status "${staffProfile.status}" and cannot be scheduled for upcoming academic year ${targetYear?.label || ''}.`.trim()
  };
}

export function assertStaffEligibleForAcademicYear(staffProfile, targetYear) {
  const check = isStaffExitedForYear(staffProfile, targetYear);
  if (check.exited) {
    throw new ConflictError(check.reason);
  }
}

export const SETUP_STATES = {
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  SETUP_REQUIRED: 'SETUP_REQUIRED',
  PARTIALLY_CONFIGURED: 'PARTIALLY_CONFIGURED',
  COMPLETED: 'COMPLETED'
};

export function toYearSummary(y) {
  if (!y) return null;
  return {
    id: y.id,
    label: y.label,
    status: y.status,
    isCurrent: Boolean(y.isCurrent),
    startDate: y.startDate,
    endDate: y.endDate
  };
}

/**
 * Resolves the active AcademicYear object for a request or service call.
 * Honors X-Academic-Year header for admins/admin-panel roles regardless of global yearScopingEnabled,
 * and allows read-only past/upcoming lookup for permitted teachers/viewers.
 */
export async function resolveYearScopeFromRequest(req, tx = prisma) {
  const schoolId = req.tenant?.schoolId;
  if (!schoolId) return null;

  const actor = req.user || req.auth;
  const role = actor?.systemRole;
  const isAdmin = ADMIN_ROLES.has(role) || hasAdminPanelScope(actor);
  const rawHeader = req.rawAcademicYearHeader || (req.headers?.['x-academic-year'] ? String(req.headers['x-academic-year']).trim() : null);

  if (rawHeader && isAdmin) {
    if (req.requestedAcademicYear && (req.requestedAcademicYear.id === rawHeader || req.requestedAcademicYear.label === rawHeader)) {
      return req.requestedAcademicYear;
    }
    const found = await findYearByIdOrLabel(schoolId, rawHeader, tx);
    if (found) return toYearSummary(found);
  }

  if (req.requestedAcademicYear) {
    return req.requestedAcademicYear;
  }

  if (req.academicYear) {
    return req.academicYear;
  }

  const current = await ensureCurrentYear(schoolId, tx);
  if (rawHeader) {
    const policy = await getYearPolicy(schoolId, tx);
    if (isAdmin || (role === 'TEACHER' && policy.teachersCanViewPast && req.method === 'GET')) {
      const found = await findYearByIdOrLabel(schoolId, rawHeader, tx);
      if (found) return toYearSummary(found);
    }
  }
  return toYearSummary(current);
}

/**
 * Resolves a year scope passed directly to a service method (falls back to current year).
 */
export async function resolveServiceYearScope(schoolId, explicitYear = null, tx = prisma) {
  if (explicitYear?.id) return toYearSummary(explicitYear);
  if (typeof explicitYear === 'string' && explicitYear.trim()) {
    const found = await findYearByIdOrLabel(schoolId, explicitYear.trim(), tx);
    if (found) return toYearSummary(found);
  }
  if (!prisma.academicYear?.findFirst) return null;
  const current = await ensureCurrentYear(schoolId, tx);
  return toYearSummary(current);
}

/**
 * Blocks mutations on closed historical academic years across Classes & Subjects.
 */
export function assertAcademicYearWritable(yearScope) {
  if (yearScope && yearScope.status === 'CLOSED') {
    throw new ConflictError(`Academic year ${yearScope.label} is closed and read-only. Reopen it to make changes.`);
  }
}

/**
 * Safely initializes the current academic year's Classes/Sections config from existing master tables
 * ONLY if the current year has never been initialized in AcademicYearModuleSetup.
 */
export async function ensureCurrentYearClassesInitialized(schoolId, yearScope, tx = prisma) {
  if (!schoolId || !yearScope?.id || !yearScope.isCurrent || !tx.academicYearModuleSetup?.findFirst) {
    return;
  }

  const existingSetup = await tx.academicYearModuleSetup.findFirst({
    where: { schoolId, academicYearId: yearScope.id, moduleKey: MODULE_KEYS.CLASSES }
  });
  if (existingSetup) return;

  const yearClassCount = await tx.academicYearClass.count({
    where: { schoolId, academicYearId: yearScope.id }
  });

  if (yearClassCount === 0) {
    const masterClasses = await tx.class.findMany({
      where: { schoolId },
      include: {
        sections: {
          include: {
            classTeachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
          }
        }
      }
    });

    for (const cls of masterClasses) {
      const yClass = await tx.academicYearClass.upsert({
        where: { schoolId_academicYearId_classId: { schoolId, academicYearId: yearScope.id, classId: cls.id } },
        create: {
          schoolId,
          academicYearId: yearScope.id,
          classId: cls.id,
          name: cls.name,
          categoryId: cls.categoryId,
          gradeLevel: cls.gradeLevel,
          classTeacherId: cls.sections.length === 0 ? cls.classTeacherId : null
        },
        update: {}
      });

      if (cls.sections.length === 0 && cls.classTeacherId) {
        await tx.academicYearClassTeacher.upsert({
          where: {
            schoolId_academicYearId_classId_staffId: {
              schoolId,
              academicYearId: yearScope.id,
              classId: cls.id,
              staffId: cls.classTeacherId
            }
          },
          create: {
            schoolId,
            academicYearId: yearScope.id,
            yearClassId: yClass.id,
            classId: cls.id,
            staffId: cls.classTeacherId
          },
          update: {}
        });
      }

      for (const sec of cls.sections) {
        const ySec = await tx.academicYearSection.upsert({
          where: { schoolId_academicYearId_sectionId: { schoolId, academicYearId: yearScope.id, sectionId: sec.id } },
          create: {
            schoolId,
            academicYearId: yearScope.id,
            yearClassId: yClass.id,
            classId: cls.id,
            sectionId: sec.id,
            name: sec.name,
            classTeacherId: sec.classTeacherId
          },
          update: {}
        });

        const teacherIds = Array.from(
          new Set([
            ...(Array.isArray(sec.classTeachers) ? sec.classTeachers.map((ct) => ct.staffId).filter(Boolean) : []),
            ...(sec.classTeacherId ? [sec.classTeacherId] : [])
          ])
        );
        for (const staffId of teacherIds) {
          await tx.academicYearSectionTeacher.upsert({
            where: {
              schoolId_academicYearId_sectionId_staffId: {
                schoolId,
                academicYearId: yearScope.id,
                sectionId: sec.id,
                staffId
              }
            },
            create: {
              schoolId,
              academicYearId: yearScope.id,
              yearSectionId: ySec.id,
              sectionId: sec.id,
              staffId
            },
            update: {}
          });
        }
      }
    }
  }

  const finalCount = await tx.academicYearClass.count({
    where: { schoolId, academicYearId: yearScope.id }
  });
  await tx.academicYearModuleSetup.upsert({
    where: {
      schoolId_academicYearId_moduleKey: { schoolId, academicYearId: yearScope.id, moduleKey: MODULE_KEYS.CLASSES }
    },
    create: {
      schoolId,
      academicYearId: yearScope.id,
      moduleKey: MODULE_KEYS.CLASSES,
      status: finalCount > 0 ? SETUP_STATES.COMPLETED : SETUP_STATES.NOT_CONFIGURED,
      completedAt: finalCount > 0 ? new Date() : null
    },
    update: {}
  });
}

/**
 * Safely initializes the current academic year's Subjects config from existing master tables
 * ONLY if the current year has never been initialized in AcademicYearModuleSetup.
 */
export async function ensureCurrentYearSubjectsInitialized(schoolId, yearScope, tx = prisma) {
  if (!schoolId || !yearScope?.id || !yearScope.isCurrent || !tx.academicYearModuleSetup?.findFirst) {
    return;
  }

  const existingSetup = await tx.academicYearModuleSetup.findFirst({
    where: { schoolId, academicYearId: yearScope.id, moduleKey: MODULE_KEYS.SUBJECTS }
  });
  if (existingSetup) return;

  const yearSubjectCount = await tx.academicYearSubject.count({
    where: { schoolId, academicYearId: yearScope.id }
  });

  if (yearSubjectCount === 0) {
    const [masterSubjects, teachingStaff] = await Promise.all([
      tx.subject.findMany({ where: { schoolId } }),
      tx.staffProfile.findMany({
        where: { schoolId },
        select: { id: true, customData: true }
      })
    ]);

    const teachersBySubject = new Map();
    for (const st of teachingStaff) {
      const assigned = st.customData?.assignments?.assignedSubjectIds;
      if (!Array.isArray(assigned)) continue;
      for (const sid of assigned) {
        if (typeof sid !== 'string' || !sid) continue;
        if (!teachersBySubject.has(sid)) teachersBySubject.set(sid, []);
        teachersBySubject.get(sid).push(st.id);
      }
    }

    for (const sub of masterSubjects) {
      const ySub = await tx.academicYearSubject.upsert({
        where: { schoolId_academicYearId_subjectId: { schoolId, academicYearId: yearScope.id, subjectId: sub.id } },
        create: {
          schoolId,
          academicYearId: yearScope.id,
          subjectId: sub.id,
          name: sub.name,
          code: sub.code,
          credits: sub.credits
        },
        update: {}
      });

      const staffIds = Array.from(new Set(teachersBySubject.get(sub.id) || []));
      for (const staffId of staffIds) {
        await tx.academicYearSubjectTeacher.upsert({
          where: {
            schoolId_academicYearId_subjectId_staffId: {
              schoolId,
              academicYearId: yearScope.id,
              subjectId: sub.id,
              staffId
            }
          },
          create: {
            schoolId,
            academicYearId: yearScope.id,
            yearSubjectId: ySub.id,
            subjectId: sub.id,
            staffId
          },
          update: {}
        });
      }
    }
  }

  const finalCount = await tx.academicYearSubject.count({
    where: { schoolId, academicYearId: yearScope.id }
  });
  await tx.academicYearModuleSetup.upsert({
    where: {
      schoolId_academicYearId_moduleKey: { schoolId, academicYearId: yearScope.id, moduleKey: MODULE_KEYS.SUBJECTS }
    },
    create: {
      schoolId,
      academicYearId: yearScope.id,
      moduleKey: MODULE_KEYS.SUBJECTS,
      status: finalCount > 0 ? SETUP_STATES.COMPLETED : SETUP_STATES.NOT_CONFIGURED,
      completedAt: finalCount > 0 ? new Date() : null
    },
    update: {}
  });
}

async function countModuleRecords(tx, schoolId, academicYearId, moduleKey) {
  if (moduleKey === MODULE_KEYS.CLASSES) {
    return tx.academicYearClass?.count ? tx.academicYearClass.count({ where: { schoolId, academicYearId } }) : 0;
  }
  if (moduleKey === MODULE_KEYS.SUBJECTS) {
    return tx.academicYearSubject?.count ? tx.academicYearSubject.count({ where: { schoolId, academicYearId } }) : 0;
  }
  if (moduleKey === MODULE_KEYS.STAFF) {
    return tx.staffAcademicYear?.count ? tx.staffAcademicYear.count({ where: { schoolId, academicYearId } }) : 0;
  }
  if (moduleKey === MODULE_KEYS.STUDENTS) {
    return tx.studentAcademicYearEnrollment?.count
      ? tx.studentAcademicYearEnrollment.count({ where: { schoolId, academicYearId, isDraft: false } })
      : 0;
  }
  return 0;
}

/**
 * Finds the best source academic year for carrying forward or preparing a module into targetYear.
 * Prefers the most recent prior/current academic year with configured records.
 */
export async function findSourceYearForModule(schoolId, targetYear, moduleKey, explicitSourceYearId = null, tx = prisma) {
  if (explicitSourceYearId) {
    const src = await findYearByIdOrLabel(schoolId, explicitSourceYearId, tx);
    if (!src) throw new NotFoundError('Source academic year not found');
    if (src.id === targetYear.id) {
      throw new ValidationError('Source academic year cannot be the same as the target academic year');
    }
    const count = await countModuleRecords(tx, schoolId, src.id, moduleKey);
    if (count === 0) {
      throw new ValidationError(`Source academic year ${src.label} has no configured records to carry forward`);
    }
    const sectionCount =
      moduleKey === MODULE_KEYS.CLASSES
        ? await tx.academicYearSection.count({ where: { schoolId, academicYearId: src.id } })
        : 0;
    return {
      ...toYearSummary(src),
      classCount: moduleKey === MODULE_KEYS.CLASSES ? count : 0,
      sectionCount,
      subjectCount: moduleKey === MODULE_KEYS.SUBJECTS ? count : 0,
      staffCount: moduleKey === MODULE_KEYS.STAFF ? count : 0,
      studentCount: moduleKey === MODULE_KEYS.STUDENTS ? count : 0
    };
  }

  const years = await tx.academicYear.findMany({
    where: { schoolId, id: { not: targetYear.id } },
    orderBy: [{ startDate: 'desc' }]
  });

  // Prioritize years starting before targetYear (closest prior first), then current, then others
  const prior = years.filter((y) => y.startDate < targetYear.startDate);
  const remaining = years.filter((y) => y.startDate >= targetYear.startDate);
  const candidates = [
    ...prior,
    ...remaining.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent))
  ];

  for (const candidate of candidates) {
    const count = await countModuleRecords(tx, schoolId, candidate.id, moduleKey);

    if (count > 0) {
      const sectionCount =
        moduleKey === MODULE_KEYS.CLASSES
          ? await tx.academicYearSection.count({ where: { schoolId, academicYearId: candidate.id } })
          : 0;
      return {
        ...toYearSummary(candidate),
        classCount: moduleKey === MODULE_KEYS.CLASSES ? count : 0,
        sectionCount,
        subjectCount: moduleKey === MODULE_KEYS.SUBJECTS ? count : 0,
        staffCount: moduleKey === MODULE_KEYS.STAFF ? count : 0,
        studentCount: moduleKey === MODULE_KEYS.STUDENTS ? count : 0
      };
    }
  }

  return null;
}

/**
 * Computes and synchronizes setup metadata after mutations to Classes/Sections in an academic year.
 */
export async function syncClassModuleSetupState(schoolId, academicYearId, tx = prisma) {
  if (!tx.academicYearClass?.findMany || !tx.academicYearModuleSetup?.findFirst) return null;

  const yearClasses = await tx.academicYearClass.findMany({
    where: { schoolId, academicYearId },
    include: {
      classTeachers: { select: { staffId: true } },
      sections: {
        include: {
          classTeachers: { select: { staffId: true } }
        }
      }
    }
  });

  const existing = await tx.academicYearModuleSetup.findFirst({
    where: { schoolId, academicYearId, moduleKey: MODULE_KEYS.CLASSES }
  });

  if (yearClasses.length === 0) {
    if (existing) {
      return tx.academicYearModuleSetup.update({
        where: {
          schoolId_academicYearId_moduleKey: { schoolId, academicYearId, moduleKey: MODULE_KEYS.CLASSES }
        },
        data: { status: SETUP_STATES.NOT_CONFIGURED, completedAt: null, completedById: null }
      });
    }
    return null;
  }

  let totalUnits = 0;
  let assignedUnits = 0;
  for (const yc of yearClasses) {
    if (yc.sections.length > 0) {
      for (const sec of yc.sections) {
        totalUnits++;
        if (sec.classTeachers.length > 0 || sec.classTeacherId) assignedUnits++;
      }
    } else {
      totalUnits++;
      if (yc.classTeachers.length > 0 || yc.classTeacherId) assignedUnits++;
    }
  }

  const nextStatus =
    existing?.status === SETUP_STATES.COMPLETED && assignedUnits === totalUnits
      ? SETUP_STATES.COMPLETED
      : SETUP_STATES.PARTIALLY_CONFIGURED;

  if (existing) {
    if (existing.status !== nextStatus) {
      return tx.academicYearModuleSetup.update({
        where: {
          schoolId_academicYearId_moduleKey: { schoolId, academicYearId, moduleKey: MODULE_KEYS.CLASSES }
        },
        data: {
          status: nextStatus,
          ...(nextStatus !== SETUP_STATES.COMPLETED ? { completedAt: null, completedById: null } : {})
        }
      });
    }
    return existing;
  }

  return tx.academicYearModuleSetup.create({
    data: {
      schoolId,
      academicYearId,
      moduleKey: MODULE_KEYS.CLASSES,
      status: nextStatus
    }
  });
}

/**
 * Computes and synchronizes setup metadata after mutations to Subjects in an academic year.
 */
export async function syncSubjectModuleSetupState(schoolId, academicYearId, tx = prisma) {
  if (!tx.academicYearSubject?.findMany || !tx.academicYearModuleSetup?.findFirst) return null;

  const yearSubjects = await tx.academicYearSubject.findMany({
    where: { schoolId, academicYearId },
    include: {
      teachers: { select: { staffId: true } }
    }
  });

  const existing = await tx.academicYearModuleSetup.findFirst({
    where: { schoolId, academicYearId, moduleKey: MODULE_KEYS.SUBJECTS }
  });

  if (yearSubjects.length === 0) {
    if (existing) {
      return tx.academicYearModuleSetup.update({
        where: {
          schoolId_academicYearId_moduleKey: { schoolId, academicYearId, moduleKey: MODULE_KEYS.SUBJECTS }
        },
        data: { status: SETUP_STATES.NOT_CONFIGURED, completedAt: null, completedById: null }
      });
    }
    return null;
  }

  const assignedCount = yearSubjects.filter((s) => s.teachers.length > 0).length;
  const nextStatus =
    existing?.status === SETUP_STATES.COMPLETED && assignedCount === yearSubjects.length
      ? SETUP_STATES.COMPLETED
      : SETUP_STATES.PARTIALLY_CONFIGURED;

  if (existing) {
    if (existing.status !== nextStatus) {
      return tx.academicYearModuleSetup.update({
        where: {
          schoolId_academicYearId_moduleKey: { schoolId, academicYearId, moduleKey: MODULE_KEYS.SUBJECTS }
        },
        data: {
          status: nextStatus,
          ...(nextStatus !== SETUP_STATES.COMPLETED ? { completedAt: null, completedById: null } : {})
        }
      });
    }
    return existing;
  }

  return tx.academicYearModuleSetup.create({
    data: {
      schoolId,
      academicYearId,
      moduleKey: MODULE_KEYS.SUBJECTS,
      status: nextStatus
    }
  });
}

/**
 * Promotes the newly activated current AcademicYear's class/section/subject/teacher configs
 * into the live operational master tables (`SectionClassTeacher`, `Class`, `Section`, `StaffProfile`)
 * without mutating previous academic years' `AcademicYear*` snapshots.
 * Runs safely only if the target year already has `AcademicYearClass` / `AcademicYearSubject` rows.
 */
export async function syncOperationalAssignmentsForCurrentYear(schoolId, newCurrentYearId, tx = prisma) {
  if (!tx.academicYearClass?.findMany || !tx.academicYearSubject?.findMany) return;

  const [yearClasses, yearSubjects] = await Promise.all([
    tx.academicYearClass.findMany({
      where: { schoolId, academicYearId: newCurrentYearId },
      include: {
        classTeachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } },
        sections: {
          include: {
            classTeachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
          }
        }
      }
    }),
    tx.academicYearSubject.findMany({
      where: { schoolId, academicYearId: newCurrentYearId },
      include: {
        teachers: { select: { staffId: true }, orderBy: { createdAt: 'asc' } }
      }
    })
  ]);

  if (yearClasses.length > 0) {
    // Reset current operational class-teacher pointers & join rows, then rebuild from newCurrentYear
    await tx.sectionClassTeacher.deleteMany({ where: { schoolId } });
    await tx.section.updateMany({ where: { schoolId }, data: { classTeacherId: null } });
    await tx.class.updateMany({ where: { schoolId }, data: { classTeacherId: null } });

    const newJoinRows = [];
    for (const yc of yearClasses) {
      const secList = yc.sections || [];
      let classHeadTeacherId = yc.classTeachers?.[0]?.staffId || yc.classTeacherId || null;

      if (secList.length > 0) {
        const sortedSecs = [...secList].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        for (const ySec of sortedSecs) {
          const secTeacherIds = ySec.classTeachers.map((t) => t.staffId);
          const primarySecTeacher = secTeacherIds[0] || ySec.classTeacherId || null;
          if (!classHeadTeacherId && primarySecTeacher) {
            classHeadTeacherId = primarySecTeacher;
          }
          await tx.section.update({
            where: { id: ySec.sectionId },
            data: {
              ...(ySec.name ? { name: ySec.name } : {}),
              classTeacherId: primarySecTeacher
            }
          });
          for (const staffId of secTeacherIds) {
            newJoinRows.push({ schoolId, sectionId: ySec.sectionId, staffId });
          }
        }
      }

      await tx.class.update({
        where: { schoolId_id: { schoolId, id: yc.classId } },
        data: {
          ...(yc.name ? { name: yc.name } : {}),
          categoryId: yc.categoryId,
          gradeLevel: yc.gradeLevel,
          classTeacherId: secList.length > 0 ? classHeadTeacherId : (yc.classTeachers?.[0]?.staffId || yc.classTeacherId || null)
        }
      });
    }

    if (newJoinRows.length > 0) {
      await tx.sectionClassTeacher.createMany({ data: newJoinRows, skipDuplicates: true });
    }
  }

  // Stamp SectionClassTeacher.academicYearId for the active year
  if (yearClasses.length > 0 && tx.sectionClassTeacher?.updateMany) {
    await tx.sectionClassTeacher.updateMany({
      where: { schoolId },
      data: { academicYearId: newCurrentYearId }
    });
  }

  // Mirror StaffProfile legacy class/section/subject assignments and per-year designation in one batched pass
  const staffRoster = tx.staffAcademicYear?.findMany
    ? await tx.staffAcademicYear.findMany({
      where: { schoolId, academicYearId: newCurrentYearId, rosterStatus: { in: ['CONTINUING', 'NEW'] } },
      select: { staffProfileId: true, designation: true }
    })
    : [];

  if (yearClasses.length > 0 || yearSubjects.length > 0 || staffRoster.length > 0) {
    const allStaff = await tx.staffProfile.findMany({
      where: { schoolId },
      select: { id: true, assignedClassId: true, designation: true, customData: true }
    });

    const [allLinks, sectionlessClasses] = yearClasses.length > 0
      ? await Promise.all([
        tx.sectionClassTeacher.findMany({
          where: { schoolId },
          select: {
            staffId: true,
            sectionId: true,
            section: { select: { id: true, classId: true } }
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
        }),
        tx.class.findMany({
          where: { schoolId, sections: { none: {} }, classTeacherId: { not: null } },
          select: { id: true, classTeacherId: true }
        })
      ])
      : [[], []];

    const linksByStaff = new Map();
    for (const l of allLinks) {
      if (!linksByStaff.has(l.staffId)) linksByStaff.set(l.staffId, []);
      linksByStaff.get(l.staffId).push(l);
    }

    const sectionlessByStaff = new Map();
    for (const c of sectionlessClasses) {
      if (c.classTeacherId && !sectionlessByStaff.has(c.classTeacherId)) {
        sectionlessByStaff.set(c.classTeacherId, c.id);
      }
    }

    const subjectsByStaff = new Map();
    for (const ySub of yearSubjects) {
      for (const t of ySub.teachers) {
        if (!subjectsByStaff.has(t.staffId)) subjectsByStaff.set(t.staffId, []);
        subjectsByStaff.get(t.staffId).push(ySub.subjectId);
      }
    }

    const designationByStaff = new Map();
    for (const row of staffRoster) {
      if (row.designation !== undefined && row.designation !== null) {
        designationByStaff.set(row.staffProfileId, row.designation);
      }
    }

    for (const st of allStaff) {
      const existingCustom = (st.customData && typeof st.customData === 'object') ? st.customData : {};
      const existingAssignments = (existingCustom.assignments && typeof existingCustom.assignments === 'object')
        ? existingCustom.assignments
        : {};
      const nextAssignments = { ...existingAssignments };
      let nextAssignedClassId = st.assignedClassId;
      let changed = false;

      if (yearClasses.length > 0) {
        const links = linksByStaff.get(st.id) || [];
        const assignedSectionIds = links.map((l) => l.sectionId);
        let computedClassId = links[0]?.section?.classId || null;
        let firstUnitId = links[0]?.sectionId || null;

        if (assignedSectionIds.length === 0 && sectionlessByStaff.has(st.id)) {
          computedClassId = sectionlessByStaff.get(st.id);
          firstUnitId = computedClassId;
        }

        if (nextAssignedClassId !== computedClassId) {
          nextAssignedClassId = computedClassId;
          changed = true;
        }
        if (
          nextAssignments.assignedClassId !== firstUnitId ||
          JSON.stringify(nextAssignments.assignedSectionIds || []) !== JSON.stringify(assignedSectionIds)
        ) {
          nextAssignments.assignedClassId = firstUnitId;
          nextAssignments.assignedSectionIds = assignedSectionIds;
          changed = true;
        }
      }

      if (yearSubjects.length > 0) {
        const nextSubIds = Array.from(new Set(subjectsByStaff.get(st.id) || []));
        if (JSON.stringify(nextAssignments.assignedSubjectIds || []) !== JSON.stringify(nextSubIds)) {
          nextAssignments.assignedSubjectIds = nextSubIds;
          changed = true;
        }
      }

      const nextDesignation = designationByStaff.get(st.id);
      const designationChanged = nextDesignation !== undefined && nextDesignation !== st.designation;
      if (designationChanged) {
        changed = true;
      }

      if (changed) {
        await tx.staffProfile.update({
          where: { id: st.id },
          data: {
            ...(yearClasses.length > 0 ? { assignedClassId: nextAssignedClassId } : {}),
            ...(designationChanged ? { designation: nextDesignation } : {}),
            customData: {
              ...existingCustom,
              assignments: nextAssignments
            }
          }
        });
      }
    }
  }

  // CRITICAL COMPATIBILITY MIRROR RULE: Update Student.classId/sectionId/rollNumber/status
  // strictly when the academic year becomes Current. Historical enrollments remain untouched.
  if (tx.studentAcademicYearEnrollment?.findMany) {
    const finalizedCount = await tx.studentAcademicYearEnrollment.count({
      where: { schoolId, academicYearId: newCurrentYearId, isDraft: false }
    });
    if (finalizedCount > 0) {
      if (typeof tx.$executeRaw === 'function') {
        await tx.$executeRaw`
          UPDATE "students" st
          SET
            "class_id" = e."class_id",
            "section_id" = e."section_id",
            "roll_number" = e."roll_number",
            "status" = CASE
              WHEN e."status" = 'TRANSFERRED' THEN 'Transferred'
              WHEN e."status" = 'GRADUATED' THEN 'Graduated'
              WHEN e."status" = 'WITHDRAWN' THEN 'Inactive'
              ELSE 'Active'
            END,
            "updated_at" = NOW()
          FROM "student_academic_year_enrollments" e
          WHERE e."student_id" = st."id"
            AND e."school_id" = ${schoolId}::uuid
            AND e."academic_year_id" = ${newCurrentYearId}::uuid
            AND e."is_draft" = false
        `;
      } else {
        const enrollments = await tx.studentAcademicYearEnrollment.findMany({
          where: { schoolId, academicYearId: newCurrentYearId, isDraft: false },
          select: { studentId: true, classId: true, sectionId: true, rollNumber: true, status: true }
        });
        const statusMap = {
          TRANSFERRED: 'Transferred',
          GRADUATED: 'Graduated',
          WITHDRAWN: 'Inactive'
        };
        for (const e of enrollments) {
          await tx.student.update({
            where: { id: e.studentId },
            data: {
              classId: e.classId,
              sectionId: e.sectionId,
              rollNumber: e.rollNumber,
              status: statusMap[e.status] || 'Active'
            }
          });
        }
      }
    }
  }
}

export function mapStaffStatusToRosterStatus(staffStatus) {
  const lower = String(staffStatus || 'active').trim().toLowerCase();
  if (EXIT_STAFF_STATUSES.has(lower) || lower === 'inactive') {
    return 'NOT_CONTINUING';
  }
  return 'CONTINUING';
}

export function mapStudentStatusToEnrollmentStatus(studentStatus) {
  const upper = String(studentStatus || 'ACTIVE').trim().toUpperCase();
  if (upper === 'TRANSFERRED') return 'TRANSFERRED';
  if (upper === 'GRADUATED' || upper === 'ALUMNI') return 'GRADUATED';
  if (upper === 'WITHDRAWN' || upper === 'INACTIVE') return 'WITHDRAWN';
  return 'ACTIVE';
}

export function mapEnrollmentStatusToStudentStatus(enrollmentStatus) {
  const upper = String(enrollmentStatus || 'ACTIVE').trim().toUpperCase();
  if (upper === 'TRANSFERRED') return 'Transferred';
  if (upper === 'GRADUATED') return 'Graduated';
  if (upper === 'WITHDRAWN') return 'Inactive';
  return 'Active';
}

/**
 * Lazy idempotent initializer for Staff Directory in the Current academic year.
 */
export async function ensureCurrentYearStaffInitialized(schoolId, yearScope, tx = prisma) {
  if (!yearScope?.isCurrent || !tx.staffAcademicYear?.findMany) return;

  const existingSetup = await tx.academicYearModuleSetup?.findFirst?.({
    where: { schoolId, academicYearId: yearScope.id, moduleKey: MODULE_KEYS.STAFF }
  });
  const existingCount = await tx.staffAcademicYear.count({
    where: { schoolId, academicYearId: yearScope.id }
  });
  if (existingSetup && existingCount > 0) return;

  const masterStaff = await tx.staffProfile.findMany({
    where: { schoolId },
    select: {
      id: true,
      designation: true,
      staffType: true,
      status: true,
      user: {
        select: {
          roleAssignments: {
            select: { schoolRole: { select: { name: true } } },
            take: 1
          }
        }
      }
    }
  });

  if (masterStaff.length > 0 && tx.staffAcademicYear.createMany) {
    const now = new Date();
    await tx.staffAcademicYear.createMany({
      data: masterStaff.map((sp) => ({
        schoolId,
        academicYearId: yearScope.id,
        staffProfileId: sp.id,
        rosterStatus: mapStaffStatusToRosterStatus(sp.status),
        designation: sp.designation || null,
        roleName: sp.user?.roleAssignments?.[0]?.schoolRole?.name || null,
        staffType: sp.staffType || 'teaching',
        decidedAt: now,
        confirmedAt: now
      })),
      skipDuplicates: true
    });
  }

  await tx.academicYearModuleSetup?.upsert?.({
    where: {
      schoolId_academicYearId_moduleKey: {
        schoolId,
        academicYearId: yearScope.id,
        moduleKey: MODULE_KEYS.STAFF
      }
    },
    create: {
      schoolId,
      academicYearId: yearScope.id,
      moduleKey: MODULE_KEYS.STAFF,
      status: masterStaff.length > 0 ? SETUP_STATES.COMPLETED : SETUP_STATES.NOT_CONFIGURED,
      completedAt: masterStaff.length > 0 ? new Date() : null
    },
    update: {}
  });
}

/**
 * Lazy idempotent initializer for Student Directory in the Current academic year.
 */
export async function ensureCurrentYearStudentsInitialized(schoolId, yearScope, tx = prisma) {
  if (!yearScope?.isCurrent || !tx.studentAcademicYearEnrollment?.findMany) return;

  const existingSetup = await tx.academicYearModuleSetup?.findFirst?.({
    where: { schoolId, academicYearId: yearScope.id, moduleKey: MODULE_KEYS.STUDENTS }
  });
  const [existingCount, masterCount] = await Promise.all([
    tx.studentAcademicYearEnrollment.count({
      where: { schoolId, academicYearId: yearScope.id }
    }),
    tx.student.count({ where: { schoolId } })
  ]);
  if (existingSetup && existingCount > 0 && masterCount <= existingCount) return;

  const masterStudents = await tx.student.findMany({
    where: { schoolId },
    select: { id: true, classId: true, sectionId: true, rollNumber: true, status: true }
  });

  if (masterStudents.length > 0 && tx.studentAcademicYearEnrollment.createMany) {
    const now = new Date();
    await tx.studentAcademicYearEnrollment.createMany({
      data: masterStudents.map((st) => ({
        schoolId,
        academicYearId: yearScope.id,
        studentId: st.id,
        classId: st.classId || null,
        sectionId: st.sectionId || null,
        rollNumber: st.rollNumber || null,
        status: mapStudentStatusToEnrollmentStatus(st.status),
        isDraft: false,
        confirmedAt: now
      })),
      skipDuplicates: true
    });
  }

  await tx.academicYearModuleSetup?.upsert?.({
    where: {
      schoolId_academicYearId_moduleKey: {
        schoolId,
        academicYearId: yearScope.id,
        moduleKey: MODULE_KEYS.STUDENTS
      }
    },
    create: {
      schoolId,
      academicYearId: yearScope.id,
      moduleKey: MODULE_KEYS.STUDENTS,
      status: masterStudents.length > 0 ? SETUP_STATES.COMPLETED : SETUP_STATES.NOT_CONFIGURED,
      completedAt: masterStudents.length > 0 ? new Date() : null
    },
    update: {}
  });
}

export async function syncStaffModuleSetupState(schoolId, academicYearId, tx = prisma, { preserveCompleted = true } = {}) {
  if (!tx.staffAcademicYear?.findMany || !tx.academicYearModuleSetup?.upsert) return null;

  const [rows, existing] = await Promise.all([
    tx.staffAcademicYear.findMany({
      where: { schoolId, academicYearId },
      select: { rosterStatus: true }
    }),
    tx.academicYearModuleSetup.findFirst({
      where: { schoolId, academicYearId, moduleKey: MODULE_KEYS.STAFF }
    })
  ]);

  let nextStatus = SETUP_STATES.NOT_CONFIGURED;
  if (rows.length > 0) {
    const pendingCount = rows.filter((r) => r.rosterStatus === 'PENDING').length;
    if (pendingCount > 0) {
      nextStatus = SETUP_STATES.PARTIALLY_CONFIGURED;
    } else if (preserveCompleted && existing?.status === SETUP_STATES.COMPLETED) {
      nextStatus = SETUP_STATES.COMPLETED;
    } else {
      nextStatus = SETUP_STATES.PARTIALLY_CONFIGURED;
    }
  }

  return tx.academicYearModuleSetup.upsert({
    where: {
      schoolId_academicYearId_moduleKey: { schoolId, academicYearId, moduleKey: MODULE_KEYS.STAFF }
    },
    create: {
      schoolId,
      academicYearId,
      moduleKey: MODULE_KEYS.STAFF,
      status: nextStatus
    },
    update: {
      status: nextStatus,
      ...(nextStatus !== SETUP_STATES.COMPLETED ? { completedAt: null, completedById: null } : {})
    }
  });
}

export async function syncStudentModuleSetupState(schoolId, academicYearId, tx = prisma) {
  if (!tx.studentAcademicYearEnrollment?.findMany || !tx.academicYearModuleSetup?.upsert) return null;

  const [total, draftCount] = await Promise.all([
    tx.studentAcademicYearEnrollment.count({ where: { schoolId, academicYearId } }),
    tx.studentAcademicYearEnrollment.count({ where: { schoolId, academicYearId, isDraft: true } })
  ]);

  let nextStatus = SETUP_STATES.NOT_CONFIGURED;
  if (total > 0) {
    nextStatus = draftCount > 0 ? SETUP_STATES.PARTIALLY_CONFIGURED : SETUP_STATES.COMPLETED;
  }

  return tx.academicYearModuleSetup.upsert({
    where: {
      schoolId_academicYearId_moduleKey: { schoolId, academicYearId, moduleKey: MODULE_KEYS.STUDENTS }
    },
    create: {
      schoolId,
      academicYearId,
      moduleKey: MODULE_KEYS.STUDENTS,
      status: nextStatus,
      ...(nextStatus === SETUP_STATES.COMPLETED ? { completedAt: new Date() } : {})
    },
    update: {
      status: nextStatus,
      ...(nextStatus !== SETUP_STATES.COMPLETED ? { completedAt: null, completedById: null } : {})
    }
  });
}
