import { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma.client.js';

export const CONFIRMED_ENROLLMENT_STATUSES = ['ACTIVE', 'PROMOTED', 'RETAINED'];

const routeInclude = {
  vehicle: { select: { id: true, registrationNumber: true, model: true, capacity: true, customData: true, status: true } },
  route: { select: { id: true, name: true, routeNumber: true, driverName: true, driverPhone: true, capacity: true, vehicleId: true } }
};

const stopLinkInclude = {
  busStop: { select: { id: true, stopName: true, slabName: true, geocode: true } },
  yearStop: { select: { id: true, busStopId: true, stopName: true, slabName: true, geocode: true } },
  route: { select: { id: true, name: true, routeNumber: true } },
  yearRoute: {
    select: {
      id: true,
      routeId: true,
      name: true,
      routeNumber: true,
      vehicle: { select: { id: true, registrationNumber: true, model: true, customData: true } }
    }
  }
};

const feeDraftInclude = {
  busStop: { select: { id: true, stopName: true, slabName: true } },
  yearStop: { select: { id: true, busStopId: true, stopName: true, slabName: true } }
};

const assignmentInclude = {
  student: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      status: true,
      parents: {
        select: {
          relationship: true,
          parent: { select: { name: true, phone: true } }
        },
        orderBy: { createdAt: 'asc' }
      }
    }
  },
  enrollment: {
    select: {
      id: true,
      status: true,
      isDraft: true,
      rollNumber: true,
      classId: true,
      sectionId: true,
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } }
    }
  },
  route: {
    select: {
      id: true,
      name: true,
      routeNumber: true,
      driverName: true,
      driverPhone: true,
      capacity: true,
      vehicle: { select: { id: true, registrationNumber: true, model: true, customData: true } }
    }
  },
  yearRoute: {
    select: {
      id: true,
      routeId: true,
      name: true,
      routeNumber: true,
      driverName: true,
      driverPhone: true,
      capacity: true,
      vehicle: { select: { id: true, registrationNumber: true, model: true, customData: true } }
    }
  },
  busStop: { select: { id: true, stopName: true, slabName: true } },
  yearStop: { select: { id: true, busStopId: true, stopName: true, slabName: true } }
};

export async function findSetup(schoolId, academicYearId, tx = prisma) {
  return tx.transportYearSetup.findFirst({ where: { schoolId, academicYearId } });
}

export async function upsertSetup(schoolId, academicYearId, data, tx = prisma) {
  return tx.transportYearSetup.upsert({
    where: { schoolId_academicYearId: { schoolId, academicYearId } },
    create: { schoolId, academicYearId, ...data },
    update: data
  });
}

export async function updateSetup(schoolId, id, data, tx = prisma) {
  return tx.transportYearSetup.update({
    where: { schoolId_id: { schoolId, id } },
    data
  });
}

export async function clearYearDraftRows(schoolId, academicYearId, tx = prisma) {
  await tx.transportYearAssignment.deleteMany({ where: { schoolId, academicYearId } });
  await tx.transportYearBusFeeDraft.deleteMany({ where: { schoolId, academicYearId } });
  await tx.transportYearStopRoute.deleteMany({ where: { schoolId, academicYearId } });
  if (tx.transportYearStop?.deleteMany) {
    await tx.transportYearStop.deleteMany({ where: { schoolId, academicYearId } });
  }
  await tx.transportYearRoute.deleteMany({ where: { schoolId, academicYearId } });
}

// ---------------- YEAR ROUTES ----------------
export async function findYearRoutes(schoolId, academicYearId, tx = prisma) {
  return tx.transportYearRoute.findMany({
    where: { schoolId, academicYearId },
    include: routeInclude,
    orderBy: [{ name: 'asc' }, { createdAt: 'asc' }]
  });
}

export async function findYearRouteById(schoolId, academicYearId, id, tx = prisma) {
  return tx.transportYearRoute.findFirst({
    where: { schoolId, academicYearId, id },
    include: routeInclude
  });
}

export async function findYearRouteByRouteId(schoolId, academicYearId, routeId, tx = prisma) {
  return tx.transportYearRoute.findFirst({
    where: { schoolId, academicYearId, routeId },
    include: routeInclude
  });
}

/**
 * Locks TransportYearRoute rows in sorted id order with FOR UPDATE to prevent concurrent overflow & deadlocks.
 * Supports locking by yearRouteIds and/or legacy live routeIds.
 */
export async function lockYearRoutesForUpdate(schoolId, academicYearId, routeKeys, tx) {
  const sorted = [...new Set((routeKeys || []).filter(Boolean))].sort();
  if (sorted.length === 0) return [];
  const rows = await tx.$queryRaw`
    SELECT id, school_id AS "schoolId", academic_year_id AS "academicYearId", route_id AS "routeId",
           capacity, name, is_active AS "isActive"
    FROM transport_year_routes
    WHERE school_id = ${schoolId}::uuid
      AND academic_year_id = ${academicYearId}::uuid
      AND (
        id IN (${Prisma.join(sorted.map((rid) => Prisma.sql`${rid}::uuid`))})
        OR route_id IN (${Prisma.join(sorted.map((rid) => Prisma.sql`${rid}::uuid`))})
      )
    ORDER BY id ASC
    FOR UPDATE
  `;
  return rows || [];
}

// ---------------- YEAR STOPS ----------------
export async function findYearStops(schoolId, academicYearId, tx = prisma) {
  if (!tx.transportYearStop?.findMany) return [];
  return tx.transportYearStop.findMany({
    where: { schoolId, academicYearId },
    orderBy: [{ stopName: 'asc' }, { createdAt: 'asc' }]
  });
}

export async function findYearStopById(schoolId, academicYearId, id, tx = prisma) {
  if (!tx.transportYearStop?.findFirst) return null;
  return tx.transportYearStop.findFirst({
    where: {
      schoolId,
      academicYearId,
      OR: [{ id }, { busStopId: id }]
    }
  });
}

// ---------------- YEAR STOP LINKS ----------------
export async function findYearStopLinks(schoolId, academicYearId, filters = {}, tx = prisma) {
  const where = { schoolId, academicYearId };
  if (filters.routeId) {
    where.OR = [{ yearRouteId: filters.routeId }, { routeId: filters.routeId }];
  }
  if (filters.busStopId) {
    const stopOr = [{ yearStopId: filters.busStopId }, { busStopId: filters.busStopId }];
    where.AND = [...(where.AND || []), { OR: stopOr }];
  }
  return tx.transportYearStopRoute.findMany({
    where,
    include: stopLinkInclude,
    orderBy: { createdAt: 'asc' }
  });
}

export async function findYearStopLink(schoolId, academicYearId, busStopId, routeId, tx = prisma) {
  return tx.transportYearStopRoute.findFirst({
    where: { schoolId, academicYearId, busStopId, routeId },
    include: stopLinkInclude
  });
}

export async function findYearStopLinkById(schoolId, academicYearId, id, tx = prisma) {
  return tx.transportYearStopRoute.findFirst({
    where: { schoolId, academicYearId, id },
    include: stopLinkInclude
  });
}

// ---------------- YEAR FEE DRAFTS ----------------
export async function findYearFeeDrafts(schoolId, academicYearId, filters = {}, tx = prisma) {
  const where = { schoolId, academicYearId };
  if (filters.kind) where.kind = filters.kind;
  if (filters.status) where.status = filters.status;
  const drafts = await tx.transportYearBusFeeDraft.findMany({
    where,
    include: feeDraftInclude,
    orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }]
  });
  // A carried draft with no amount uses last year's amount (saved copy, else the original fee)
  const isBlank = (d) => d.status === 'DRAFT' && d.amount == null;
  const ids = drafts
    .filter((d) => isBlank(d) && d.referenceAmount == null && d.sourceBusFeeId)
    .map((d) => d.sourceBusFeeId);
  const originals = ids.length
    ? await tx.busFee.findMany({ where: { schoolId, id: { in: ids } }, select: { id: true, twoWayAmount: true } })
    : [];
  const originalAmount = new Map(originals.map((f) => [f.id, f.twoWayAmount]));
  return drafts.map((d) =>
    isBlank(d) ? { ...d, amount: d.referenceAmount ?? originalAmount.get(d.sourceBusFeeId) ?? null } : d
  );
}

export async function findYearFeeDraftById(schoolId, academicYearId, id, tx = prisma) {
  return tx.transportYearBusFeeDraft.findFirst({
    where: { schoolId, academicYearId, id },
    include: feeDraftInclude
  });
}

// ---------------- ELIGIBLE ENROLMENTS & ASSIGNMENTS ----------------
export async function findConfirmedEnrollments(schoolId, academicYearId, filters = {}, tx = prisma) {
  const where = {
    schoolId,
    academicYearId,
    isDraft: false,
    status: { in: CONFIRMED_ENROLLMENT_STATUSES }
  };
  if (filters.classId) where.classId = filters.classId;
  if (filters.sectionId) where.sectionId = filters.sectionId;
  if (filters.studentIds) where.studentId = { in: filters.studentIds };
  if (filters.search) {
    const q = filters.search.trim();
    where.student = {
      OR: [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { admissionNumber: { contains: q, mode: 'insensitive' } }
      ]
    };
  }
  return tx.studentAcademicYearEnrollment.findMany({
    where,
    include: {
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          admissionNumber: true,
          status: true,
          transportRouteId: true,
          busStopId: true,
          travelMode: true,
          transportEffectFrom: true
        }
      },
      class: { select: { id: true, name: true } },
      section: { select: { id: true, name: true } }
    },
    orderBy: [{ classId: 'asc' }, { sectionId: 'asc' }, { student: { firstName: 'asc' } }]
  });
}

export async function findYearAssignments(schoolId, academicYearId, filters = {}, tx = prisma) {
  const where = { schoolId, academicYearId };
  if (filters.status) where.status = filters.status;
  if (filters.routeId) where.routeId = filters.routeId;
  return tx.transportYearAssignment.findMany({
    where,
    include: assignmentInclude,
    orderBy: [{ createdAt: 'asc' }]
  });
}

export async function findYearAssignmentById(schoolId, academicYearId, id, tx = prisma) {
  return tx.transportYearAssignment.findFirst({
    where: { schoolId, academicYearId, id },
    include: assignmentInclude
  });
}

export async function countOccupiedOnYearRoute(schoolId, academicYearId, routeKey, excludeStudentIds = [], tx = prisma) {
  const where = {
    schoolId,
    academicYearId,
    OR: [{ yearRouteId: routeKey }, { routeId: routeKey }],
    status: { in: ['PROPOSED', 'APPROVED'] }
  };
  if (excludeStudentIds.length > 0) {
    where.studentId = { notIn: excludeStudentIds };
  }
  return tx.transportYearAssignment.count({ where });
}
