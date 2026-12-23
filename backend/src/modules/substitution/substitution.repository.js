import { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma.client.js';
import { getYearWindow, assertLeaveDateWritable } from '../leaves/leave-year.js';
import {
  timetableYearForDate,
  resolveTimetableYearByIdOrLabel,
  getCurrentAcademicYear,
  hasAnyAcademicYear,
  hasTimetableYearSchema
} from '../timetables/timetable-year.helper.js';

const HAS_PRISMA_SEEN_AT = Boolean(Prisma?.SubstitutionAssignmentScalarFieldEnum?.seenAt);
let seenAtColumnExistsCache = false;

function buildAssignmentSelect(canSelectPrismaSeenAt, relations = {}) {
  return {
    id: true,
    schoolId: true,
    leaveApplicationId: true,
    timetablePeriodId: true,
    date: true,
    absentTeacherId: true,
    substituteTeacherId: true,
    classId: true,
    sectionId: true,
    subjectId: true,
    periodNumber: true,
    startTime: true,
    endTime: true,
    status: true,
    assignmentType: true,
    assignedBy: true,
    assignedAt: true,
    publishedBy: true,
    publishedAt: true,
    ...(canSelectPrismaSeenAt ? { seenAt: true } : {}),
    cancelledAt: true,
    cancelReason: true,
    createdAt: true,
    updatedAt: true,
    ...relations
  };
}

/**
 * Checks OUTSIDE any write transaction whether `substitution_assignments.seen_at` exists in PostgreSQL.
 * Caches `true` once confirmed; never caches `false` so applying the migration takes effect immediately.
 */
async function hasSeenAtColumn(client = prisma) {
  if (seenAtColumnExistsCache) {
    return true;
  }
  if (typeof client?.$queryRaw !== 'function') {
    return HAS_PRISMA_SEEN_AT;
  }
  try {
    const rows = await client.$queryRaw`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'substitution_assignments'
          AND column_name = 'seen_at'
      ) AS exists
    `;
    const exists = Boolean(rows?.[0]?.exists);
    if (exists) {
      seenAtColumnExistsCache = true;
    }
    return exists;
  } catch {
    return false;
  }
}

// Holidays targeting whole school or teachers/staff affect teacher timetables; student/parent-only holidays do not.
export const TEACHER_HOLIDAY_AUDIENCES = Object.freeze(['all', 'teachers', 'staff']);

/**
 * Executes a callback inside an atomic Prisma transaction.
 */
export async function runTransaction(callback) {
  if (typeof prisma?.$transaction === 'function') {
    return prisma.$transaction(async (tx) => callback(tx), { maxWait: 10000, timeout: 30000 });
  }
  return callback(prisma);
}

/**
 * Lists Approved leave applications for a tenant, optionally overlapping [dateFrom, dateTo].
 */
export async function findApprovedLeaves(schoolId, { dateFrom, dateTo } = {}, tx = prisma) {
  const where = {
    schoolId,
    status: 'Approved'
  };

  if (dateFrom && dateTo) {
    where.AND = [
      { startDate: { lte: dateTo } },
      { endDate: { gte: dateFrom } }
    ];
  } else if (dateFrom) {
    where.endDate = { gte: dateFrom };
  } else if (dateTo) {
    where.startDate = { lte: dateTo };
  }

  return tx.leaveApplication.findMany({
    where,
    orderBy: [{ startDate: 'asc' }, { createdAt: 'desc' }]
  });
}

/**
 * Finds a single leave application scoped strictly to the tenant.
 */
export async function findLeaveById(schoolId, leaveId, tx = prisma) {
  return tx.leaveApplication.findFirst({
    where: {
      id: leaveId,
      schoolId
    }
  });
}

/**
 * Batch fetches teaching StaffProfile rows by ID within the tenant.
 */
export async function findTeachingStaffByIds(schoolId, staffIds, tx = prisma) {
  if (!Array.isArray(staffIds) || staffIds.length === 0) {
    return [];
  }

  return tx.staffProfile.findMany({
    where: {
      schoolId,
      id: { in: staffIds },
      staffType: 'teaching'
    },
    select: {
      id: true,
      userId: true,
      employeeId: true,
      name: true,
      designation: true,
      customData: true
    }
  });
}

/**
 * Finds a single teaching StaffProfile within the tenant.
 */
export async function findTeachingStaffById(schoolId, staffProfileId, tx = prisma) {
  return tx.staffProfile.findFirst({
    where: {
      id: staffProfileId,
      schoolId,
      staffType: 'teaching'
    },
    select: {
      id: true,
      userId: true,
      employeeId: true,
      name: true,
      designation: true,
      customData: true
    }
  });
}

/**
 * Aggregates SubstitutionAssignment counts per (leaveApplicationId, status) in a single groupBy query.
 */
export async function aggregateCountsByLeaveIds(
  schoolId,
  leaveIds,
  tx = prisma,
  { dateFrom = null, dateTo = null } = {}
) {
  if (!Array.isArray(leaveIds) || leaveIds.length === 0) {
    return [];
  }

  const where = {
    schoolId,
    leaveApplicationId: { in: leaveIds }
  };
  if (dateFrom || dateTo) {
    where.date = {
      ...(dateFrom ? { gte: dateFrom } : {}),
      ...(dateTo ? { lte: dateTo } : {})
    };
  }

  return tx.substitutionAssignment.groupBy({
    by: ['leaveApplicationId', 'status'],
    where,
    _count: {
      _all: true
    }
  });
}

/**
 * Fetches all SubstitutionAssignment rows for one leave within a tenant, ordered by date and periodNumber.
 */
export async function findAssignmentsByLeaveId(schoolId, leaveId, tx = prisma) {
  const canSelectPrismaSeenAt = HAS_PRISMA_SEEN_AT && (await hasSeenAtColumn(prisma));
  return tx.substitutionAssignment.findMany({
    where: {
      schoolId,
      leaveApplicationId: leaveId
    },
    select: buildAssignmentSelect(canSelectPrismaSeenAt, {
      class: {
        select: { id: true, name: true }
      },
      section: {
        select: { id: true, name: true }
      },
      subject: {
        select: { id: true, name: true, code: true }
      },
      substituteTeacher: {
        select: { id: true, name: true, employeeId: true }
      }
    }),
    orderBy: [
      { date: 'asc' },
      { periodNumber: 'asc' },
      { createdAt: 'asc' }
    ]
  });
}

/**
 * Batch fetches weekly recurring TimetablePeriod rows for one or more teachers (StaffProfile.id).
 */
export async function findTeacherTimetablePeriods(schoolId, teacherIds, tx = prisma, filterOpts = {}) {
  if (Array.isArray(teacherIds) && teacherIds.length === 0) {
    return [];
  }

  const schemaReady = await hasTimetableYearSchema(tx);
  const where = {
    schoolId,
    teacherId: Array.isArray(teacherIds) ? { in: teacherIds } : teacherIds
  };
  if (schemaReady) {
    if (filterOpts?.academicYearId) {
      where.academicYearId = filterOpts.academicYearId;
      where.needsReview = false;
    } else if (filterOpts?.academicYearWhere) {
      Object.assign(where, filterOpts.academicYearWhere);
    }
  }

  return tx.timetablePeriod.findMany({
    where,
    select: {
      id: true,
      ...(schemaReady ? { academicYearId: true } : {}),
      classId: true,
      sectionId: true,
      subjectId: true,
      teacherId: true,
      dayOfWeek: true,
      periodNumber: true,
      startTime: true,
      endTime: true
    },
    orderBy: [
      { dayOfWeek: 'asc' },
      { periodNumber: 'asc' }
    ]
  });
}

/**
 * Fetches holiday calendar events overlapping [startDate, endDate] that apply to teachers/staff.
 */
export async function findHolidaysInRange(schoolId, startDate, endDate, tx = prisma) {
  return tx.academicCalendarEvent.findMany({
    where: {
      schoolId,
      type: 'holiday',
      audience: { in: TEACHER_HOLIDAY_AUDIENCES },
      AND: [
        { date: { lte: endDate } },
        {
          OR: [
            { endDate: { gte: startDate } },
            { endDate: null, date: { gte: startDate } }
          ]
        }
      ]
    },
    select: {
      id: true,
      title: true,
      date: true,
      endDate: true,
      audience: true
    },
    orderBy: { date: 'asc' }
  });
}

/**
 * Idempotently inserts substitution assignment slots using skipDuplicates (ON CONFLICT DO NOTHING
 * against the nullable-safe expression unique index). Never overwrites existing rows.
 */
export async function createSubstitutionSlotsIdempotent(rows, tx = prisma) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { count: 0 };
  }

  return tx.substitutionAssignment.createMany({
    data: rows,
    skipDuplicates: true
  });
}

/**
 * Counts persisted SubstitutionAssignment rows for a given leave within the tenant.
 */
export async function countAssignmentsByLeaveId(schoolId, leaveId, tx = prisma) {
  return tx.substitutionAssignment.count({
    where: {
      schoolId,
      leaveApplicationId: leaveId
    }
  });
}

const CANDIDATE_STAFF_SELECT = Object.freeze({
  id: true,
  schoolId: true,
  userId: true,
  employeeId: true,
  name: true,
  staffType: true,
  status: true,
  designation: true,
  customData: true,
  headedClasses: {
    select: {
      id: true
    }
  },
  sectionClassTeacherLinks: {
    select: {
      sectionId: true,
      section: {
        select: {
          id: true,
          classId: true
        }
      }
    }
  },
  user: {
    select: {
      isActive: true
    }
  }
});

/**
 * Fetches candidate StaffProfile rows in the tenant (all teaching staff, or specific IDs).
 */
export async function findStaffCandidates(
  schoolId,
  { staffType = null, candidateIds = null } = {},
  tx = prisma
) {
  const where = { schoolId };
  if (staffType) {
    where.staffType = staffType;
  }
  if (Array.isArray(candidateIds)) {
    if (candidateIds.length === 0) return [];
    where.id = { in: candidateIds };
  }

  return tx.staffProfile.findMany({
    where,
    select: CANDIDATE_STAFF_SELECT,
    orderBy: [{ name: 'asc' }, { id: 'asc' }]
  });
}

/**
 * Finds a single SubstitutionAssignment row in the tenant with leave & metadata relations.
 */
export async function findSubstitutionById(schoolId, id, tx = prisma) {
  const canSelectPrismaSeenAt = HAS_PRISMA_SEEN_AT && (await hasSeenAtColumn(prisma));
  return tx.substitutionAssignment.findFirst({
    where: {
      id,
      schoolId
    },
    select: buildAssignmentSelect(canSelectPrismaSeenAt, {
      leaveApplication: true,
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } },
      subject: { select: { id: true, name: true, code: true } },
      substituteTeacher: { select: { id: true, name: true, employeeId: true } }
    })
  });
}

/**
 * Finds multiple SubstitutionAssignment rows by ID within the tenant.
 */
export async function findSubstitutionsByIds(schoolId, ids, tx = prisma) {
  if (!Array.isArray(ids) || ids.length === 0) {
    return [];
  }

  const canSelectPrismaSeenAt = HAS_PRISMA_SEEN_AT && (await hasSeenAtColumn(prisma));
  return tx.substitutionAssignment.findMany({
    where: {
      schoolId,
      id: { in: ids }
    },
    select: buildAssignmentSelect(canSelectPrismaSeenAt, {
      leaveApplication: true,
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } },
      subject: { select: { id: true, name: true, code: true } },
      substituteTeacher: { select: { id: true, name: true, employeeId: true } }
    })
  });
}

/**
 * Finds TimetablePeriod slots for all teachers in a school matching specific weekday(s) or all weekdays.
 */
export async function findSchoolTimetablePeriods(
  schoolId,
  { teacherIds = null, dayOfWeek = null, academicYearId = null, academicYearIds = null, academicYearWhere = null } = {},
  tx = prisma
) {
  const where = {
    schoolId,
    teacherId: Array.isArray(teacherIds) ? { in: teacherIds } : { not: null }
  };
  if (Array.isArray(teacherIds) && teacherIds.length === 0) {
    return [];
  }
  if (dayOfWeek !== null && dayOfWeek !== undefined) {
    where.dayOfWeek = Array.isArray(dayOfWeek) ? { in: dayOfWeek } : dayOfWeek;
  }
  const schemaReady = await hasTimetableYearSchema(tx);
  if (schemaReady) {
    if (academicYearId) {
      where.academicYearId = academicYearId;
      where.needsReview = false;
    } else if (Array.isArray(academicYearIds) && academicYearIds.length > 0) {
      where.academicYearId = { in: academicYearIds };
      where.needsReview = false;
    } else if (academicYearWhere) {
      Object.assign(where, academicYearWhere);
    }
  }

  return tx.timetablePeriod.findMany({
    where,
    select: {
      id: true,
      ...(schemaReady ? { academicYearId: true } : {}),
      classId: true,
      sectionId: true,
      subjectId: true,
      teacherId: true,
      dayOfWeek: true,
      periodNumber: true,
      startTime: true,
      endTime: true
    }
  });
}

/**
 * Finds all active (non-CANCELLED) SubstitutionAssignment rows in [startDate, endDate] for conflict/workload checks.
 */
export async function findActiveSubstitutionsInDateRange(
  schoolId,
  startDate,
  endDate,
  { teacherIds = null } = {},
  tx = prisma
) {
  const where = {
    schoolId,
    status: { not: 'CANCELLED' },
    date: { gte: startDate, lte: endDate },
    substituteTeacherId: Array.isArray(teacherIds) ? { in: teacherIds } : { not: null }
  };
  if (Array.isArray(teacherIds) && teacherIds.length === 0) {
    return [];
  }

  return tx.substitutionAssignment.findMany({
    where,
    select: {
      id: true,
      leaveApplicationId: true,
      date: true,
      substituteTeacherId: true,
      classId: true,
      sectionId: true,
      periodNumber: true,
      startTime: true,
      endTime: true,
      status: true
    }
  });
}

/**
 * Finds all Approved LeaveApplication records in the school overlapping [startDate, endDate].
 */
export async function findApprovedLeavesOverlappingRange(
  schoolId,
  startDate,
  endDate,
  { applicantIds = null } = {},
  tx = prisma
) {
  const where = {
    schoolId,
    status: 'Approved',
    startDate: { lte: endDate },
    endDate: { gte: startDate }
  };
  if (Array.isArray(applicantIds)) {
    if (applicantIds.length === 0) return [];
    where.applicantId = { in: applicantIds };
  }

  return tx.leaveApplication.findMany({
    where,
    select: {
      id: true,
      applicantId: true,
      startDate: true,
      endDate: true,
      status: true
    }
  });
}

/**
 * Fallback lookup for TimetableTemplateSlot timing by periodNumber when a slot query omits startTime/endTime.
 */
export async function findTemplatePeriodTiming(schoolId, periodNumber, tx = prisma, academicYearId = undefined) {
  const schemaReady = academicYearId !== undefined ? await hasTimetableYearSchema(tx) : false;
  const template = await tx.timetableTemplate?.findFirst({
    where: {
      schoolId,
      ...(schemaReady && academicYearId !== undefined ? { academicYearId } : {})
    },
    select: {
      slots: {
        where: { slotType: 'PERIOD' },
        orderBy: { slotOrder: 'asc' },
        select: { startTime: true, endTime: true }
      }
    }
  });
  const idx = Math.max(0, (Number(periodNumber) || 1) - 1);
  return template?.slots?.[idx] || null;
}

export async function resolveDateYearInfo(schoolId, dateStr, tx = prisma) {
  return timetableYearForDate(schoolId, dateStr, tx);
}

export async function resolveSubstitutionYearScope(schoolId, yearOptions = {}, tx = prisma) {
  const hasYears = await hasAnyAcademicYear(schoolId, tx);
  if (hasYears === null || hasYears === false) {
    return { year: null, window: null, includeYearContext: false, legacyNoYears: true };
  }
  let targetYear = yearOptions.academicYear || null;
  if (!targetYear && yearOptions.requestedYearHeader) {
    targetYear = await resolveTimetableYearByIdOrLabel(schoolId, yearOptions.requestedYearHeader, tx);
  }
  if (!targetYear) {
    targetYear = await getCurrentAcademicYear(schoolId, tx);
  }
  if (!targetYear) {
    return { year: null, window: null, includeYearContext: false, legacyNoYears: false };
  }
  const window = await getYearWindow(schoolId, targetYear, tx);
  const includeYearContext = Boolean(
    !targetYear.isCurrent || yearOptions.yearScopingEnabled || yearOptions.requestedYearHeader
  );
  return { year: targetYear, window, includeYearContext, legacyNoYears: false };
}

export async function assertSubstitutionDateWritable(schoolId, dateStr, tx = prisma) {
  return assertLeaveDateWritable(schoolId, dateStr, tx);
}

export async function findStaffRosterStatusesForYears(schoolId, academicYearIds = [], tx = prisma) {
  const ids = [...new Set((academicYearIds || []).filter(Boolean))];
  if (ids.length === 0 || typeof tx?.staffAcademicYear?.findMany !== 'function') return [];
  return tx.staffAcademicYear.findMany({
    where: { schoolId, academicYearId: { in: ids } },
    select: { academicYearId: true, staffProfileId: true, rosterStatus: true }
  });
}

/**
 * Acquires SELECT ... FOR UPDATE row locks in deterministic ID order on substitution_assignments
 * and their parent leave_applications inside an active transaction.
 */
export async function lockSubstitutionRowsAndLeaves(schoolId, substitutionIds, leaveIds = [], tx = prisma) {
  if (typeof tx?.$queryRaw !== 'function') {
    return;
  }

  const sortedRowIds = [...new Set(substitutionIds.filter(Boolean))].sort();
  if (sortedRowIds.length > 0) {
    await tx.$queryRaw`
      SELECT "id"
      FROM "substitution_assignments"
      WHERE "school_id" = ${schoolId}::uuid
        AND "id" = ANY(${sortedRowIds}::uuid[])
      ORDER BY "id" ASC
      FOR UPDATE
    `;
  }

  const sortedLeaveIds = [...new Set(leaveIds.filter(Boolean))].sort();
  if (sortedLeaveIds.length > 0) {
    await tx.$queryRaw`
      SELECT "id"
      FROM "leave_applications"
      WHERE "school_id" = ${schoolId}::uuid
        AND "id" = ANY(${sortedLeaveIds}::uuid[])
      ORDER BY "id" ASC
      FOR UPDATE
    `;
  }
}

/**
 * Acquires transaction-scoped Postgres advisory locks per (schoolId, substituteTeacherId, date)
 * in deterministic sorted order to serialize concurrent assignments for the same substitute/date.
 */
export async function acquireSubstituteAdvisoryLocks(schoolId, pairs = [], tx = prisma) {
  if (typeof tx?.$executeRaw !== 'function') {
    return;
  }

  const keys = [
    ...new Set(
      pairs
        .filter((p) => p?.substituteTeacherId && p?.date)
        .map((p) => `${p.substituteTeacherId}:${p.date}`)
    )
  ].sort();

  for (const key of keys) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${schoolId}::text), hashtext(${key}::text))`;
  }
}

/**
 * Persists substitute assignment/clear changes for a tenant-scoped SubstitutionAssignment row.
 */
export async function updateSubstitutionAssignment(schoolId, id, data, tx = prisma) {
  const hasSeenField = Object.prototype.hasOwnProperty.call(data || {}, 'seenAt');
  const dbHasSeenCol = await hasSeenAtColumn(prisma);
  const canUsePrismaSeenAt = HAS_PRISMA_SEEN_AT && dbHasSeenCol;

  const safeData = hasSeenField && !canUsePrismaSeenAt
    ? Object.fromEntries(Object.entries(data).filter(([k]) => k !== 'seenAt'))
    : data;

  const updated = await tx.substitutionAssignment.update({
    where: {
      schoolId_id: {
        schoolId,
        id
      }
    },
    data: safeData,
    select: buildAssignmentSelect(canUsePrismaSeenAt, {
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } },
      subject: { select: { id: true, name: true, code: true } },
      absentTeacher: { select: { id: true, name: true, employeeId: true } },
      substituteTeacher: { select: { id: true, name: true, employeeId: true } }
    })
  });

  if (hasSeenField && !canUsePrismaSeenAt && dbHasSeenCol && typeof tx?.$executeRaw === 'function') {
    await tx.$executeRaw`
      UPDATE "substitution_assignments"
      SET "seen_at" = ${data.seenAt ?? null}
      WHERE "school_id" = ${schoolId}::uuid AND "id" = ${id}::uuid
    `;
  }

  return updated;
}

/**
 * Fetches the IANA timezone configured for the tenant school (or null to use fallback).
 */
export async function findSchoolTimezone(schoolId, tx = prisma) {
  const school = await tx.school.findUnique({
    where: { id: schoolId },
    select: { timezone: true }
  });
  return school?.timezone || null;
}

/**
 * Lists PUBLISHED substitutions for one substitute teacher (teacher /my-classes endpoint).
 * Strictly selects only schedule display fields; never leaks leave reason/type or admin metadata.
 */
export async function findMyPublishedSubstitutions(
  schoolId,
  { substituteTeacherId, dateFrom, dateTo, skip = 0, take = 50, sortOrder = 'asc' },
  tx = prisma
) {
  const where = {
    schoolId,
    substituteTeacherId,
    status: 'PUBLISHED'
  };

  if (dateFrom || dateTo) {
    where.date = {
      ...(dateFrom ? { gte: dateFrom } : {}),
      ...(dateTo ? { lte: dateTo } : {})
    };
  }

  const dbHasSeenCol = await hasSeenAtColumn(prisma);
  const canSelectPrismaSeenAt = HAS_PRISMA_SEEN_AT && dbHasSeenCol;
  const orderBy =
    sortOrder === 'desc'
      ? [{ date: 'desc' }, { periodNumber: 'desc' }, { id: 'asc' }]
      : [{ date: 'asc' }, { periodNumber: 'asc' }, { id: 'asc' }];

  const [total, items] = await Promise.all([
    tx.substitutionAssignment.count({ where }),
    tx.substitutionAssignment.findMany({
      where,
      orderBy,
      skip,
      take,
      select: {
        id: true,
        date: true,
        periodNumber: true,
        startTime: true,
        endTime: true,
        status: true,
        ...(canSelectPrismaSeenAt ? { seenAt: true } : {}),
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        subject: { select: { id: true, name: true, code: true } },
        absentTeacher: { select: { id: true, name: true } }
      }
    })
  ]);

  if (!canSelectPrismaSeenAt && dbHasSeenCol && items.length > 0 && typeof tx?.$queryRaw === 'function') {
    const ids = items.map((r) => r.id);
    const seenRows = await tx.$queryRaw`
      SELECT "id", "seen_at"
      FROM "substitution_assignments"
      WHERE "school_id" = ${schoolId}::uuid
        AND "id" = ANY(${ids}::uuid[])
    `;
    const seenMap = new Map(seenRows.map((r) => [r.id, r.seen_at || null]));
    return {
      total,
      items: items.map((item) => ({ ...item, seenAt: seenMap.get(item.id) || null }))
    };
  }

  return { total, items };
}

/**
 * Counts upcoming PUBLISHED substitution assignments that the teacher has not yet seen (seenAt IS NULL).
 */
export async function countMyUnseenSubstitutions(
  schoolId,
  { substituteTeacherId, minDate },
  tx = prisma
) {
  const dbHasSeenCol = await hasSeenAtColumn(prisma);
  if (!dbHasSeenCol) {
    return 0;
  }

  if (HAS_PRISMA_SEEN_AT) {
    return tx.substitutionAssignment.count({
      where: {
        schoolId,
        substituteTeacherId,
        status: 'PUBLISHED',
        seenAt: null,
        date: { gte: minDate }
      }
    });
  }

  if (typeof tx?.$queryRaw === 'function') {
    const rows = await tx.$queryRaw`
      SELECT COUNT(*)::int AS cnt
      FROM "substitution_assignments"
      WHERE "school_id" = ${schoolId}::uuid
        AND "substitute_teacher_id" = ${substituteTeacherId}::uuid
        AND "status" = 'PUBLISHED'
        AND "seen_at" IS NULL
        AND "date" >= ${minDate}
    `;
    return Number(rows?.[0]?.cnt || 0);
  }

  return 0;
}

/**
 * Marks matching unseen PUBLISHED substitution assignments for the logged-in teacher as seen.
 */
export async function markMySubstitutionsSeen(
  schoolId,
  { substituteTeacherId, minDate = null, ids = null, date = null, seenAt = new Date() },
  tx = prisma
) {
  const dbHasSeenCol = await hasSeenAtColumn(prisma);
  if (!dbHasSeenCol) {
    return { count: 0 };
  }

  if (HAS_PRISMA_SEEN_AT) {
    const where = {
      schoolId,
      substituteTeacherId,
      status: 'PUBLISHED',
      seenAt: null
    };

    if (Array.isArray(ids) && ids.length > 0) {
      where.id = { in: ids };
    }
    if (date && minDate) {
      where.date = { equals: date, gte: minDate };
    } else if (date) {
      where.date = date;
    } else if (minDate) {
      where.date = { gte: minDate };
    }

    return tx.substitutionAssignment.updateMany({
      where,
      data: { seenAt }
    });
  }

  if (typeof tx?.$executeRaw === 'function') {
    const clauses = [
      Prisma.sql`"school_id" = ${schoolId}::uuid`,
      Prisma.sql`"substitute_teacher_id" = ${substituteTeacherId}::uuid`,
      Prisma.sql`"status" = 'PUBLISHED'`,
      Prisma.sql`"seen_at" IS NULL`
    ];
    if (Array.isArray(ids) && ids.length > 0) {
      clauses.push(Prisma.sql`"id" = ANY(${ids}::uuid[])`);
    }
    if (date) {
      clauses.push(Prisma.sql`"date" = ${date}`);
    }
    if (minDate) {
      clauses.push(Prisma.sql`"date" >= ${minDate}`);
    }
    const count = await tx.$executeRaw`
      UPDATE "substitution_assignments"
      SET "seen_at" = ${seenAt}
      WHERE ${Prisma.join(clauses, ' AND ')}
    `;
    return { count: Number(count || 0) };
  }

  return { count: 0 };
}

/**
 * Lists daily substitutions for a school on one date (excluding CANCELLED unless explicitly requested).
 */
export async function findDailySubstitutions(schoolId, { date, status = null }, tx = prisma) {
  const where = {
    schoolId,
    date,
    status: status || { not: 'CANCELLED' }
  };

  const canSelectPrismaSeenAt = HAS_PRISMA_SEEN_AT && (await hasSeenAtColumn(prisma));
  return tx.substitutionAssignment.findMany({
    where,
    orderBy: [{ periodNumber: 'asc' }, { createdAt: 'asc' }],
    select: buildAssignmentSelect(canSelectPrismaSeenAt, {
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } },
      subject: { select: { id: true, name: true, code: true } },
      absentTeacher: { select: { id: true, name: true, employeeId: true } },
      substituteTeacher: { select: { id: true, name: true, employeeId: true } },
      leaveApplication: { select: { id: true, leaveType: true, status: true, startDate: true, endDate: true } }
    })
  });
}

/**
 * Lists paginated substitution history across all statuses (including CANCELLED), newest first.
 */
export async function findSubstitutionHistory(
  schoolId,
  {
    dateFrom = null,
    dateTo = null,
    status = null,
    absentTeacherId = null,
    substituteTeacherId = null,
    leaveId = null,
    skip = 0,
    take = 20
  } = {},
  tx = prisma
) {
  const where = { schoolId };

  if (dateFrom || dateTo) {
    where.date = {
      ...(dateFrom ? { gte: dateFrom } : {}),
      ...(dateTo ? { lte: dateTo } : {})
    };
  }
  if (status) {
    where.status = status;
  }
  if (absentTeacherId) {
    where.absentTeacherId = absentTeacherId;
  }
  if (substituteTeacherId) {
    where.substituteTeacherId = substituteTeacherId;
  }
  if (leaveId) {
    where.leaveApplicationId = leaveId;
  }

  const canSelectPrismaSeenAt = HAS_PRISMA_SEEN_AT && (await hasSeenAtColumn(prisma));
  const [total, items] = await Promise.all([
    tx.substitutionAssignment.count({ where }),
    tx.substitutionAssignment.findMany({
      where,
      orderBy: [{ date: 'desc' }, { periodNumber: 'desc' }, { updatedAt: 'desc' }],
      skip,
      take,
      select: buildAssignmentSelect(canSelectPrismaSeenAt, {
        class: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        subject: { select: { id: true, name: true, code: true } },
        absentTeacher: { select: { id: true, name: true, employeeId: true } },
        substituteTeacher: { select: { id: true, name: true, employeeId: true } },
        leaveApplication: { select: { id: true, leaveType: true, status: true, startDate: true, endDate: true } }
      })
    })
  ]);

  return { total, items };
}

/**
 * Batch-resolves user display names (staffProfile.name or email fallback) within the tenant.
 */
export async function findUsersByIds(schoolId, userIds = [], tx = prisma) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (ids.length === 0) {
    return [];
  }

  return tx.user.findMany({
    where: {
      schoolId,
      id: { in: ids }
    },
    select: {
      id: true,
      email: true,
      staffProfile: {
        select: { name: true }
      }
    }
  });
}

/**
 * Computes DB-level substitution summary statistics (groupBy/count) for a school and optional date range.
 */
export async function findSubstitutionSummaryData(schoolId, { dateFrom = null, dateTo = null } = {}, tx = prisma) {
  const rowWhere = { schoolId };
  if (dateFrom || dateTo) {
    rowWhere.date = {
      ...(dateFrom ? { gte: dateFrom } : {}),
      ...(dateTo ? { lte: dateTo } : {})
    };
  }

  const [statusBuckets, pendingLeaveGroups, teachingStaff] = await Promise.all([
    tx.substitutionAssignment.groupBy({
      by: ['status'],
      where: rowWhere,
      _count: { _all: true }
    }),
    tx.substitutionAssignment.groupBy({
      by: ['leaveApplicationId'],
      where: {
        ...rowWhere,
        status: 'PENDING'
      },
      _count: { _all: true }
    }),
    tx.staffProfile.findMany({
      where: {
        schoolId,
        staffType: 'teaching'
      },
      select: { id: true }
    })
  ]);

  const teachingIds = teachingStaff.map((s) => s.id);
  let approvedTeacherAbsences = 0;

  if (teachingIds.length > 0) {
    const leaveWhere = {
      schoolId,
      status: 'Approved',
      applicantId: { in: teachingIds }
    };

    if (dateFrom && dateTo) {
      leaveWhere.AND = [{ startDate: { lte: dateTo } }, { endDate: { gte: dateFrom } }];
    } else if (dateFrom) {
      leaveWhere.endDate = { gte: dateFrom };
    } else if (dateTo) {
      leaveWhere.startDate = { lte: dateTo };
    }

    approvedTeacherAbsences = await tx.leaveApplication.count({ where: leaveWhere });
  }

  return {
    approvedTeacherAbsences,
    statusBuckets,
    absencesWithUnassignedPeriods: pendingLeaveGroups.length
  };
}

/**
 * Fetches all PUBLISHED substitution overlay rows for one calendar date in a single batched query,
 * scoped to the tenant and optionally narrowed by classId, sectionIds, teacherId, or classUnits.
 * Strictly requires substituteTeacherId IS NOT NULL and linked leaveApplication status = 'Approved'.
 */
export async function findPublishedOverlayRows(
  {
    schoolId,
    date,
    classId = null,
    sectionIds = null,
    teacherId = null,
    classUnits = null
  },
  tx = prisma
) {
  const andClauses = [];

  if (classId) {
    andClauses.push({ classId });
  }

  if (Array.isArray(sectionIds) && sectionIds.length > 0) {
    andClauses.push({
      OR: [{ sectionId: { in: sectionIds } }, { sectionId: null }]
    });
  }

  if (teacherId || (Array.isArray(classUnits) && classUnits.length > 0)) {
    const scopeOr = [];
    if (teacherId) {
      scopeOr.push({ absentTeacherId: teacherId }, { substituteTeacherId: teacherId });
    }
    if (Array.isArray(classUnits)) {
      for (const unit of classUnits) {
        if (!unit?.classId) continue;
        if (unit.sectionId) {
          scopeOr.push({
            classId: unit.classId,
            OR: [{ sectionId: unit.sectionId }, { sectionId: null }]
          });
        } else {
          scopeOr.push({ classId: unit.classId });
        }
      }
    }
    if (scopeOr.length > 0) {
      andClauses.push({ OR: scopeOr });
    }
  }

  const where = {
    schoolId,
    date,
    status: 'PUBLISHED',
    substituteTeacherId: { not: null },
    leaveApplication: {
      is: {
        status: 'Approved'
      }
    },
    ...(andClauses.length > 0 ? { AND: andClauses } : {})
  };

  const dbHasSeenCol = await hasSeenAtColumn(prisma);
  const canSelectPrismaSeenAt = HAS_PRISMA_SEEN_AT && dbHasSeenCol;

  return tx.substitutionAssignment.findMany({
    where,
    orderBy: [{ periodNumber: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      schoolId: true,
      leaveApplicationId: true,
      timetablePeriodId: true,
      date: true,
      absentTeacherId: true,
      substituteTeacherId: true,
      classId: true,
      sectionId: true,
      subjectId: true,
      periodNumber: true,
      startTime: true,
      endTime: true,
      status: true,
      ...(canSelectPrismaSeenAt ? { seenAt: true } : {}),
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } },
      subject: { select: { id: true, name: true, code: true } },
      absentTeacher: { select: { id: true, name: true, employeeId: true } },
      substituteTeacher: { select: { id: true, name: true, employeeId: true } },
      leaveApplication: { select: { id: true, status: true } }
    }
  });
}


