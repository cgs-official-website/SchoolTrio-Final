import * as staffRepository from './staff.repository.js';
import * as authRepository from '../auth/auth.repository.js';
import { prisma, basePrisma } from '../../database/prisma.client.js';
import { createAuditLog } from '../audit/audit.repository.js';
import {
  NotFoundError,
  ConflictError,
  TenantAccessError,
  ValidationError,
  ForbiddenError
} from '../../utils/app-error.js';
import { SYSTEM_ROLES } from '../../config/constants.js';
import { RedisCacheService } from '../../services/redis-cache.service.js';
import { DEFAULT_ROLES, slugifyRoleName } from '../rbac/rbac.constants.js';
import {
  EXIT_STAFF_STATUSES,
  assertAcademicYearWritable,
  assertStaffEligibleForAcademicYear,
  isStaffExitedForYear,
  mapStaffStatusToRosterStatus,
  resolveServiceYearScope,
  syncClassModuleSetupState,
  syncSubjectModuleSetupState,
  syncStaffModuleSetupState
} from '../academic-years/year-setup.helper.js';
import {
  applyYearEnrichmentToStaffDto,
  buildYearStaffEnrichmentMap,
  listYearScopedStaff,
  loadYearStaffAssignmentsMap
} from './staff-year.service.js';
import { syncStaffClassTeacherToCurrentYear } from '../classes/year-teacher-sync.js';

/**
 * Finds the school role with exactly this name/slug. If it is one of the 15 default institutional
 * roles and the school does not have it yet, it is created with NO permissions (the admin grants
 * them later in Roles & Permissions). Returns null for unknown custom names.
 */
async function resolveSchoolRoleByName(schoolId, roleName) {
  const name = String(roleName || '').trim();
  if (!name) return null;

  let slug = null;
  try { slug = slugifyRoleName(name); } catch { slug = null; }

  const existing = await prisma.schoolRole.findFirst({
    where: {
      schoolId,
      OR: [
        { name: { equals: name, mode: 'insensitive' } },
        ...(slug ? [{ slug }] : [])
      ]
    }
  });
  if (existing) return existing;

  const def = DEFAULT_ROLES.find(r => r.slug === slug || r.name.toLowerCase() === name.toLowerCase());
  if (!def) return null;

  try {
    return await prisma.schoolRole.create({
      data: {
        schoolId,
        name: def.name,
        slug: def.slug,
        loginPanel: def.loginPanel,
        isSystemDefault: true
      }
    });
  } catch {
    // Created concurrently by another request
    return prisma.schoolRole.findFirst({ where: { schoolId, slug: def.slug } });
  }
}
import {
  addSectionClassTeacher,
  setStaffClassTeacherSections,
  clearStaffSectionAssignments
} from '../classes/section-teacher.js';

/**
 * Staff and Staff Profiles Business Logic Service Layer
 */

/**
 * Serializes staff profile for directory listing.
 * Omits sensitive HR and financial fields unless privileged.
 */
export function serializeStaff(staff, hasHRPrivilege = false) {
  if (!staff) return null;

  const isRegistered = Boolean(staff.user && typeof staff.user.passwordHash === 'string' && !staff.user.passwordHash.startsWith('!'));
  const joinedLinks = Array.isArray(staff.sectionClassTeacherLinks)
    ? staff.sectionClassTeacherLinks.map((l) => l.section || (l.sectionId ? { id: l.sectionId } : null)).filter(Boolean)
    : [];
  const assignedSectionIds = joinedLinks.length > 0
    ? joinedLinks.map((s) => s.id)
    : (Array.isArray(staff.customData?.assignments?.assignedSectionIds)
      ? staff.customData.assignments.assignedSectionIds
      : []);
  const primaryAssignedId = assignedSectionIds[0] || staff.customData?.assignments?.assignedClassId || staff.assignedClassId;

  const serialized = {
    id: staff.id,
    schoolId: staff.schoolId,
    userId: staff.userId,
    employeeId: staff.employeeId,
    name: staff.name,
    staffType: staff.staffType,
    designation: staff.designation,
    phone: staff.phone,
    email: staff.email,
    status: staff.status,
    employmentEndDate: staff.employmentEndDate || null,
    exitReason: staff.exitReason || null,
    exitNotes: staff.exitNotes || null,
    isRegistered,
    assignedClassId: primaryAssignedId,
    assignedSectionIds,
    assignedClass: staff.assignedClass || null,
    headedClasses: staff.headedClasses || [],
    headedSections: joinedLinks,
    createdAt: staff.createdAt,
    updatedAt: staff.updatedAt,
    user: staff.user ? {
      id: staff.user.id,
      email: staff.user.email,
      systemRole: staff.user.systemRole,
      isActive: staff.user.isActive,
      isRegistered,
      roleAssignments: staff.user.roleAssignments || []
    } : null,
    assignments: {
      ...(staff.customData?.assignments || {
        assignedClassId: staff.assignedClassId || null,
        assignedSubjectIds: [],
        subjectClassIds: []
      }),
      ...(assignedSectionIds.length > 0 ? { assignedSectionIds } : {})
    }
  };

  // Directory metadata from customData
  if (staff.customData) {
    serialized.photoUrl = staff.customData.photoUrl || staff.customData.documents?.photoUrl || null;
    serialized.gender = staff.customData.gender || null;
    serialized.bloodGroup = staff.customData.bloodGroup || null;
    serialized.dob = staff.customData.dob || null;
    serialized.maritalStatus = staff.customData.maritalStatus || null;
    serialized.nationality = staff.customData.nationality || null;
    serialized.address = staff.customData.address || staff.customData.residentialAddress || null;
    serialized.emergencyContact = staff.customData.emergencyContact || null;
    serialized.fatherGuardianName = staff.customData.fatherGuardianName || staff.customData.fatherName || null;
    serialized.languagesKnown = staff.customData.languagesKnown || null;
    serialized.qualifications = staff.customData.qualifications || null;
    serialized.experience = staff.customData.experience || null;
    serialized.documents = staff.customData.documents || null;
    serialized.customData = staff.customData || {};
  }

  // Privileged HR and Financial Fields
  if (hasHRPrivilege) {
    serialized.baseSalary = staff.baseSalary;
    const fin = (typeof staff.customData?.financial === 'object' && staff.customData?.financial !== null)
      ? staff.customData.financial
      : {};
    serialized.financial = {
      panNumber: fin.panNumber || staff.customData?.panNumber || null,
      aadharNumber: fin.aadharNumber || staff.customData?.aadharNumber || null,
      bankName: fin.bankName || staff.customData?.bankName || null,
      bankAccountNumber: fin.bankAccountNumber || staff.customData?.bankAccountNumber || null,
      branchName: fin.branchName || staff.customData?.branchName || null,
      ifscCode: fin.ifscCode || staff.customData?.ifscCode || null,
      pfNumber: fin.pfNumber || staff.customData?.pfNumber || null,
      esicNumber: fin.esicNumber || staff.customData?.esicNumber || null,
      uanNumber: fin.uanNumber || staff.customData?.uanNumber || null,
      govtIdType: fin.govtIdType || staff.customData?.govtIdType || null,
      govtIdNumber: fin.govtIdNumber || staff.customData?.govtIdNumber || null,
      taxIdDetails: fin.taxIdDetails || staff.customData?.taxIdDetails || null,
      ...fin
    };
  }

  return serialized;
}

/**
 * Checks if requester has privileged HR/Payroll access.
 */
function hasHRPayrollAccess(requester) {
  if (!requester) return false;
  const role = requester.systemRole || requester.role;
  if (role === SYSTEM_ROLES.SUPER_ADMIN || role === SYSTEM_ROLES.SCHOOL_ADMIN || role === 'admin' || role === 'superadmin') {
    return true;
  }
  const permissions = requester.permissions || [];
  return permissions.includes('hr-payroll:read') || permissions.includes('hr-payroll:edit');
}

/**
 * Lists paginated staff members for a tenant.
 */
export async function listStaff(schoolId, query = {}, requester = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to list staff');
  }

  if (explicitYear && prisma.staffAcademicYear?.findMany) {
    const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
    if (targetYear) {
      const hasHRAccess = hasHRPayrollAccess(requester);
      return listYearScopedStaff(schoolId, query, requester, targetYear, (s) => serializeStaff(s, hasHRAccess));
    }
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(1000, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const options = {
    search: query.search?.trim(),
    phone: query.phone?.trim(),
    email: query.email?.trim()?.toLowerCase(),
    staffType: query.staffType,
    status: query.status,
    roleId: query.roleId,
    classId: query.classId,
    excludeNonStaff: query.excludeNonStaff === true || query.excludeNonStaff === 'true',
    skip,
    take: limit,
    sort: query.sort,
    order: query.order
  };

  const [staffList, total] = await Promise.all([
    staffRepository.findStaff(schoolId, options),
    staffRepository.countStaff(schoolId, options)
  ]);

  const hasHRAccess = hasHRPayrollAccess(requester);
  const serialized = staffList.map(s => serializeStaff(s, hasHRAccess));

  return {
    staff: serialized,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1
    }
  };
}

/**
 * Retrieves a single staff profile by ID within a tenant.
 */
export async function getStaffById(schoolId, id, requester = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve staff');
  }

  const staff = await staffRepository.findStaffById(schoolId, id);
  if (!staff) {
    throw new NotFoundError('Staff profile');
  }

  const hasHRAccess = hasHRPayrollAccess(requester);
  const dto = serializeStaff(staff, hasHRAccess);

  if (explicitYear && prisma.staffAcademicYear?.findMany) {
    const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
    if (targetYear) {
      const { rosterMap, assignmentsMap } = await buildYearStaffEnrichmentMap(schoolId, targetYear, [id], false);
      return applyYearEnrichmentToStaffDto(dto, {
        targetYear,
        rosterRow: rosterMap.get(id) || null,
        yearAssign: assignmentsMap.get(id) || null,
        suggestedAssign: null
      });
    }
  }

  return dto;
}

/**
 * Self-service retrieval for logged-in staff member.
 */
/**
 * Ensures a staff profile exists for the user, auto-linking or auto-creating if needed.
 */
export async function ensureStaffProfile(schoolId, userId) {
  let staff = await staffRepository.findStaffByUserId(schoolId, userId);
  if (staff) return staff;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, systemRole: true }
  });

  if (!user) {
    throw new NotFoundError('User account');
  }

  if (user.systemRole === SYSTEM_ROLES.PARENT || user.systemRole === SYSTEM_ROLES.STUDENT) {
    throw new ForbiddenError('Only staff accounts can have a staff profile');
  }

  const userEmail = user.email ? user.email.trim().toLowerCase() : null;
  if (userEmail) {
    const staffByEmail = await staffRepository.findStaffByEmail(schoolId, userEmail);
    if (staffByEmail) {
      await prisma.staffProfile.update({
        where: { schoolId_id: { schoolId, id: staffByEmail.id } },
        data: { userId }
      });
      return staffRepository.findStaffById(schoolId, staffByEmail.id);
    }
  }

  // Auto-provision staff profile if none exists for this user
  const created = await staffRepository.createStaffProfile({
    schoolId,
    userId,
    name: userEmail ? userEmail.split('@')[0] : 'Staff Member',
    email: userEmail || `${userId.slice(0, 8)}@school.local`,
    staffType: user.systemRole === SYSTEM_ROLES.TEACHER ? 'teaching' : 'non-teaching',
    status: 'Active'
  });

  return staffRepository.findStaffById(schoolId, created.id);
}

/**
 * Self-service retrieval for logged-in staff member.
 */
export async function getStaffMe(schoolId, userId) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }
  if (!userId) {
    throw new ValidationError('User context required');
  }

  const staff = await ensureStaffProfile(schoolId, userId);
  return serializeStaff(staff, true);
}

/**
 * Resolves an assigned class or section teaching unit ID for a tenant school.
 * - If falsy: returns { resolvedClassId: null, teachingUnitId: null }
 * - If Section UUID: verifies tenant, returns { resolvedClassId: section.classId, teachingUnitId: section.id }
 * - If Class UUID: verifies tenant, returns { resolvedClassId: class.id, teachingUnitId: class.id }
 * - If not found in current school: throws ValidationError('Assigned class or section does not exist in the current school')
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string|null} assignedId - Submitted Class or Section UUID
 * @returns {Promise<{ resolvedClassId: string|null, teachingUnitId: string|null }>}
 */
export async function resolveAssignedClassOrSection(schoolId, assignedId) {
  if (!assignedId) {
    return { resolvedClassId: null, teachingUnitId: null, isSection: false, sectionClassTeacherId: null };
  }

  // 1. Check if assignedId corresponds to a Section in current school
  let sectionRecord = null;
  if (prisma.section?.findFirst) {
    sectionRecord = await prisma.section.findFirst({
      where: { id: assignedId, schoolId },
      select: { id: true, classId: true, classTeacherId: true }
    });
  }

  if (sectionRecord) {
    return {
      resolvedClassId: sectionRecord.classId,
      teachingUnitId: sectionRecord.id,
      isSection: true,
      sectionClassTeacherId: sectionRecord.classTeacherId || null
    };
  }

  // 2. Check if assignedId corresponds to a Class in current school
  const classRecord = await prisma.class.findFirst({
    where: { id: assignedId, schoolId },
    select: { id: true }
  });

  if (classRecord) {
    return {
      resolvedClassId: classRecord.id,
      teachingUnitId: classRecord.id,
      isSection: false,
      sectionClassTeacherId: null
    };
  }

  throw new ValidationError('Assigned class or section does not exist in the current school');
}

/**
 * Creates a new staff member atomically (User + StaffProfile + UserRoleAssignment + ClassTeacher linkage).
 */
export async function createStaff(schoolId, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to create staff');
  }

  const targetYear = explicitYear ? await resolveServiceYearScope(schoolId, explicitYear) : null;
  if (targetYear) {
    assertAcademicYearWritable(targetYear);
  }
  const isCurrentYearTarget = !targetYear || Boolean(targetYear.isCurrent);

  const email = data.email.trim().toLowerCase();
  const name = `${data.firstName.trim()} ${data.lastName ? data.lastName.trim() : ''}`.trim();
  const employeeId = data.employeeId ? data.employeeId.trim() : null;
  const staffType = data.staffType || 'teaching';
  const status = data.status || 'Active';
  const isActive = status !== 'Inactive' && !EXIT_STAFF_STATUSES.has(status.toLowerCase());

  // 1. Determine System Role
  const systemRole = staffType === 'teaching' ? SYSTEM_ROLES.TEACHER : SYSTEM_ROLES.STAFF;

  // 2. Validate Tenant Email Uniqueness
  const existingUser = await prisma.user.findFirst({
    where: { schoolId, email }
  });
  if (existingUser) {
    throw new ConflictError('Email address is already registered in this school');
  }

  // 3. Validate Tenant Employee ID Uniqueness
  if (employeeId) {
    const existingEmp = await staffRepository.findStaffByEmployeeId(schoolId, employeeId);
    if (existingEmp) {
      throw new ConflictError(`Employee ID '${employeeId}' is already in use in this school`);
    }
  }

  // 4. Validate / Resolve Role ID
  let assignedRoleId = data.roleId || null;
  if (assignedRoleId) {
    const role = await prisma.schoolRole.findFirst({
      where: {
        schoolId,
        OR: [
          { id: assignedRoleId },
          { name: { equals: assignedRoleId, mode: 'insensitive' } },
          { slug: { equals: assignedRoleId.toLowerCase(), mode: 'insensitive' } }
        ]
      }
    });
    if (!role) {
      throw new NotFoundError('School role');
    }
    assignedRoleId = role.id;
  } else {
    // Use the role the admin chose (exact match first); only fall back to "Staffs" when no role was chosen
    const chosen = await resolveSchoolRoleByName(schoolId, data.roleName || data.designation);
    const resolved = chosen || await resolveSchoolRoleByName(schoolId, 'Staffs');
    if (resolved) {
      assignedRoleId = resolved.id;
    }
  }

  // 5. Resolve & Validate Assigned Class/Section ID(s) if provided
  const requestedSectionIds = Array.isArray(data.assignedSectionIds)
    ? Array.from(new Set(data.assignedSectionIds.filter(Boolean)))
    : null;
  let resolvedClassId = null;
  let assignedTeachingUnitId = null;
  let assignedIsSection = false;
  if (requestedSectionIds && requestedSectionIds.length > 0) {
    const validSections = await prisma.section.findMany({
      where: { schoolId, id: { in: requestedSectionIds } },
      select: { id: true, classId: true }
    });
    if (validSections.length !== requestedSectionIds.length) {
      throw new ValidationError('One or more assigned sections do not exist in the current school');
    }
    const firstSec = validSections.find((s) => s.id === requestedSectionIds[0]) || validSections[0];
    resolvedClassId = firstSec.classId;
    assignedTeachingUnitId = firstSec.id;
    assignedIsSection = true;
  } else if (data.assignedClassId) {
    const resolved = await resolveAssignedClassOrSection(schoolId, data.assignedClassId);
    resolvedClassId = resolved.resolvedClassId;
    assignedTeachingUnitId = resolved.teachingUnitId;
    assignedIsSection = resolved.isSection;
  }

  // 6. Build structured customData
  const customData = {
    ...(data.customData || {}),
    firstName: data.firstName.trim(),
    lastName: data.lastName ? data.lastName.trim() : '',
    gender: data.gender || 'Male',
    dob: data.dob || null,
    bloodGroup: data.bloodGroup || null,
    maritalStatus: data.maritalStatus || null,
    nationality: data.nationality || null,
    address: data.address || null,
    emergencyContact: data.emergencyContact || null,
    fatherGuardianName: data.fatherGuardianName || null,
    languagesKnown: data.languagesKnown || null,
    qualifications: data.qualifications || null,
    experience: data.experience || null,
    financial: data.financial || null,
    documents: data.documents || null,
    assignments: {
      assignedClassId: assignedTeachingUnitId || null,
      assignedSectionIds: requestedSectionIds || (assignedIsSection && assignedTeachingUnitId ? [assignedTeachingUnitId] : []),
      assignedSubjectIds: data.assignedSubjectIds || [],
      subjectClassIds: data.subjectClassIds || [],
      ...(data.assignments || {})
    }
  };

  if (assignedTeachingUnitId) {
    customData.assignments.assignedClassId = assignedTeachingUnitId;
  }

  let createdStaffProfile;

  try {
    // 7. Atomic Transaction Execution
    createdStaffProfile = await prisma.$transaction(async (tx) => {
      // Step A: Lock Class row if resolvedClassId provided
      if (resolvedClassId) {
        await staffRepository.lockClassForUpdate(schoolId, resolvedClassId, tx);
      }

      // Step B: Create User entity
      const user = await staffRepository.createUser({
        schoolId,
        email,
        passwordHash: '!LOCKED_NO_PASSWORD_SET',
        systemRole,
        tokenVersion: 1,
        isActive
      }, tx);

      // Step C: Create StaffProfile entity
      const profile = await staffRepository.createStaffProfile({
        schoolId,
        userId: user.id,
        name,
        email,
        phone: data.phone ? data.phone.trim() : null,
        employeeId,
        staffType,
        designation: data.designation ? data.designation.trim() : null,
        assignedClassId: isCurrentYearTarget ? (resolvedClassId || null) : null,
        baseSalary: data.baseSalary !== undefined && data.baseSalary !== null ? data.baseSalary : 0,
        status,
        employmentEndDate: data.employmentEndDate ? data.employmentEndDate.trim() : null,
        exitReason: data.exitReason ? data.exitReason.trim() : null,
        exitNotes: data.exitNotes ? data.exitNotes.trim() : null,
        customData: isCurrentYearTarget ? customData : { ...customData, assignments: { assignedClassId: null, assignedSectionIds: [], assignedSubjectIds: [], subjectClassIds: [] } }
      }, tx);

      // Step D: Assign School Role if provided or resolved
      if (assignedRoleId) {
        await staffRepository.assignUserRole(user.id, assignedRoleId, schoolId, tx);
      }

      // Step E: Update live operational class teacher linkage ONLY when targeting Current year
      if (isCurrentYearTarget) {
        if (requestedSectionIds && requestedSectionIds.length > 0) {
          await setStaffClassTeacherSections(tx, schoolId, profile.id, requestedSectionIds);
        } else if (resolvedClassId && assignedIsSection) {
          await addSectionClassTeacher(tx, schoolId, assignedTeachingUnitId, profile.id);
        } else if (resolvedClassId) {
          // Whole-class assignment (class without sections)
          const existingClass = await tx.class.findUnique({
            where: { id: resolvedClassId },
            select: { classTeacherId: true }
          });
          if (existingClass?.classTeacherId && existingClass.classTeacherId !== profile.id) {
            await tx.staffProfile.update({
              where: { schoolId_id: { schoolId, id: existingClass.classTeacherId } },
              data: { assignedClassId: null }
            });
          }
          await staffRepository.updateClassTeacher(schoolId, resolvedClassId, profile.id, tx);
        }

        // The teacher dashboard reads the current-year tables, so save the assignment there too
        const newSectionIds = requestedSectionIds?.length
          ? requestedSectionIds
          : (assignedIsSection && assignedTeachingUnitId ? [assignedTeachingUnitId] : []);
        const newWholeClassId = newSectionIds.length === 0 ? resolvedClassId : null;
        if (newSectionIds.length > 0 || newWholeClassId) {
          await syncStaffClassTeacherToCurrentYear(tx, schoolId, profile.id, {
            sectionIds: newSectionIds,
            wholeClassId: newWholeClassId
          });
        }
      }

      // Step F: Record academic-year roster membership for the selected year
      if (targetYear?.id && tx.staffAcademicYear?.upsert) {
        const exitCheck = isStaffExitedForYear(profile, targetYear);
        const rosterStatus = exitCheck.exited
          ? 'NOT_CONTINUING'
          : (data.rosterStatus || (targetYear.isCurrent ? mapStaffStatusToRosterStatus(status) : 'NEW'));
        const now = new Date();
        await tx.staffAcademicYear.upsert({
          where: {
            schoolId_academicYearId_staffProfileId: {
              schoolId,
              academicYearId: targetYear.id,
              staffProfileId: profile.id
            }
          },
          create: {
            schoolId,
            academicYearId: targetYear.id,
            staffProfileId: profile.id,
            rosterStatus,
            designation: profile.designation || null,
            roleName: data.roleName || null,
            staffType: profile.staffType || 'teaching',
            notes: data.rosterNotes || (exitCheck.exited ? exitCheck.reason : null),
            decidedById: actor?.id || actor?.userId || null,
            decidedAt: now,
            confirmedAt: now
          },
          update: {}
        });
        await syncStaffModuleSetupState(schoolId, targetYear.id, tx);
      }

      return profile;
    }, { maxWait: 25000, timeout: 30000 });
  } catch (error) {
    if (error.code === 'P2002') {
      const target = error.meta?.target;
      if (Array.isArray(target) && target.includes('employee_id')) {
        throw new ConflictError(`Employee ID '${employeeId}' is already in use in this school`);
      }
      throw new ConflictError('A unique constraint conflict occurred while creating the staff profile');
    }
    throw error;
  }

  // 8. Canonical Audit Logging
  await createAuditLog({
    schoolId,
    entityType: 'StaffProfile',
    entityId: createdStaffProfile.id,
    actionPerformed: `CREATE_STAFF: ${createdStaffProfile.name}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      name: { old: null, new: createdStaffProfile.name },
      email: { old: null, new: createdStaffProfile.email },
      employeeId: { old: null, new: createdStaffProfile.employeeId },
      staffType: { old: null, new: createdStaffProfile.staffType },
      status: { old: null, new: createdStaffProfile.status }
    }
  });

  if (resolvedClassId) {
    await createAuditLog({
      schoolId,
      entityType: 'Class',
      entityId: resolvedClassId,
      actionPerformed: `ASSIGN_CLASS_TEACHER: ${createdStaffProfile.name}`,
      userName: actor?.email || actor?.userId || 'Administrator',
      userRole: actor?.systemRole || null,
      modifiedFields: {
        classTeacherId: { old: null, new: createdStaffProfile.id }
      }
    });
  }

  if ((data.roleId || assignedRoleId) && createdStaffProfile?.userId) {
    await RedisCacheService.del(`rbac:perms:${schoolId}:${createdStaffProfile.userId}`);
  }

  return serializeStaff(createdStaffProfile, hasHRPayrollAccess(actor));
}

/**
 * Updates a staff member profile, role, status, email, and class assignments.
 */
export async function updateStaff(schoolId, id, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to update staff');
  }

  const targetYear = explicitYear ? await resolveServiceYearScope(schoolId, explicitYear) : null;
  if (targetYear) {
    assertAcademicYearWritable(targetYear);
  }

  const existingStaff = await staffRepository.findStaffById(schoolId, id);
  if (!existingStaff) {
    throw new NotFoundError('Staff profile');
  }

  const profileUpdateData = {};
  const userUpdateData = {};
  const modifiedFields = {};
  let roleUpdateRequired = false;
  let classAssignmentUpdate = null; // null | { unassign: true } | { assignClassId: string }

  // 1. Name updates
  if (data.firstName !== undefined || data.lastName !== undefined) {
    const currentFirst = existingStaff.customData?.firstName || existingStaff.name.split(' ')[0] || '';
    const currentLast = existingStaff.customData?.lastName || existingStaff.name.split(' ').slice(1).join(' ') || '';
    const newFirst = data.firstName !== undefined ? data.firstName.trim() : currentFirst;
    const newLast = data.lastName !== undefined ? (data.lastName ? data.lastName.trim() : '') : currentLast;
    const newFullName = `${newFirst} ${newLast}`.trim();

    if (newFullName !== existingStaff.name) {
      modifiedFields.name = { old: existingStaff.name, new: newFullName };
      profileUpdateData.name = newFullName;
    }
  }

  // 2. Phone
  if (data.phone !== undefined) {
    const newPhone = data.phone ? data.phone.trim() : null;
    if (newPhone !== existingStaff.phone) {
      modifiedFields.phone = { old: existingStaff.phone, new: newPhone };
      profileUpdateData.phone = newPhone;
    }
  }

  // 3. Designation
  if (data.designation !== undefined) {
    const newDesig = data.designation ? data.designation.trim() : null;
    if (newDesig !== existingStaff.designation) {
      modifiedFields.designation = { old: existingStaff.designation, new: newDesig };
      profileUpdateData.designation = newDesig;
    }
  }

  // 4. Staff Type
  if (data.staffType !== undefined) {
    if (data.staffType !== existingStaff.staffType) {
      modifiedFields.staffType = { old: existingStaff.staffType, new: data.staffType };
      profileUpdateData.staffType = data.staffType;
      userUpdateData.systemRole = data.staffType === 'teaching' ? SYSTEM_ROLES.TEACHER : SYSTEM_ROLES.STAFF;
    }
  }

  // 5. Employee ID
  if (data.employeeId !== undefined) {
    const newEmpId = data.employeeId ? data.employeeId.trim() : null;
    if (newEmpId !== existingStaff.employeeId) {
      if (newEmpId) {
        const empConflict = await staffRepository.findStaffByEmployeeId(schoolId, newEmpId);
        if (empConflict && empConflict.id !== id) {
          throw new ConflictError(`Employee ID '${newEmpId}' is already in use in this school`);
        }
      }
      modifiedFields.employeeId = { old: existingStaff.employeeId, new: newEmpId };
      profileUpdateData.employeeId = newEmpId;
    }
  }

  // 6. Base Salary
  if (data.baseSalary !== undefined) {
    const newSalary = data.baseSalary !== null ? Number(data.baseSalary) : 0;
    const oldSalary = existingStaff.baseSalary !== null ? Number(existingStaff.baseSalary) : 0;
    if (newSalary !== oldSalary) {
      modifiedFields.baseSalary = { old: oldSalary, new: newSalary };
      profileUpdateData.baseSalary = newSalary;
    }
  }

  // 7. Email & User.email sync
  if (data.email !== undefined) {
    const newEmail = data.email.trim().toLowerCase();
    if (newEmail !== existingStaff.email) {
      const conflictUser = await prisma.user.findFirst({
        where: { schoolId, email: newEmail, NOT: { id: existingStaff.userId } }
      });
      if (conflictUser) {
        throw new ConflictError('Email address is already registered in this school');
      }
      modifiedFields.email = { old: existingStaff.email, new: newEmail };
      profileUpdateData.email = newEmail;
      userUpdateData.email = newEmail;
    }
  }

  // 8. Status & Deactivation / Exit Lifecycle Invariants
  if (data.status !== undefined) {
    if (data.status !== existingStaff.status) {
      modifiedFields.status = { old: existingStaff.status, new: data.status };
      profileUpdateData.status = data.status;

      const isNonWorking = data.status === 'Inactive' || EXIT_STAFF_STATUSES.has(data.status.toLowerCase());
      const wasNonWorking = existingStaff.status === 'Inactive' || EXIT_STAFF_STATUSES.has((existingStaff.status || '').toLowerCase());

      if (isNonWorking) {
        userUpdateData.isActive = false;
        userUpdateData.tokenVersion = { increment: 1 };
        // Clear class teacher assignment automatically upon deactivation/exit
        if (
          existingStaff.assignedClassId ||
          existingStaff.sectionClassTeacherLinks?.length > 0 ||
          existingStaff.headedClasses?.length > 0 ||
          existingStaff.customData?.assignments?.assignedClassId ||
          existingStaff.customData?.assignments?.assignedSectionIds?.length > 0
        ) {
          classAssignmentUpdate = { unassign: true };
        }
      } else if (wasNonWorking && (data.status === 'Active' || data.status === 'On Leave')) {
        userUpdateData.isActive = true;
      }
    }
  }

  if (data.employmentEndDate !== undefined) {
    const newEndDate = data.employmentEndDate ? data.employmentEndDate.trim() : null;
    if (newEndDate !== (existingStaff.employmentEndDate || null)) {
      modifiedFields.employmentEndDate = { old: existingStaff.employmentEndDate || null, new: newEndDate };
      profileUpdateData.employmentEndDate = newEndDate;
    }
  }

  if (data.exitReason !== undefined) {
    const newExitReason = data.exitReason ? data.exitReason.trim() : null;
    if (newExitReason !== (existingStaff.exitReason || null)) {
      modifiedFields.exitReason = { old: existingStaff.exitReason || null, new: newExitReason };
      profileUpdateData.exitReason = newExitReason;
    }
  }

  if (data.exitNotes !== undefined) {
    const newExitNotes = data.exitNotes ? data.exitNotes.trim() : null;
    if (newExitNotes !== (existingStaff.exitNotes || null)) {
      modifiedFields.exitNotes = { old: existingStaff.exitNotes || null, new: newExitNotes };
      profileUpdateData.exitNotes = newExitNotes;
    }
  }

  // 9. Role Assignment
  let targetRoleId = data.roleId !== undefined ? (data.roleId || null) : null;
  if (data.roleId !== undefined) {
    if (data.roleId) {
      const role = await prisma.schoolRole.findFirst({
        where: {
          schoolId,
          OR: [
            { id: data.roleId },
            { name: { equals: data.roleId, mode: 'insensitive' } },
            { slug: { equals: data.roleId.toLowerCase(), mode: 'insensitive' } }
          ]
        }
      });
      if (!role) {
        throw new NotFoundError('School role');
      }
      targetRoleId = role.id;
    } else {
      const roleName = data.roleName || data.designation || existingStaff.designation || 'Staffs';
      const resolved = (await resolveSchoolRoleByName(schoolId, roleName))
        || (await resolveSchoolRoleByName(schoolId, 'Staffs'));
      if (resolved) {
        targetRoleId = resolved.id;
      }
    }
    roleUpdateRequired = true;
    modifiedFields.roleId = { old: existingStaff.user?.roleAssignments?.[0]?.schoolRoleId || null, new: targetRoleId };
  } else if (existingStaff.userId && existingStaff.user?.roleAssignments?.length === 0) {
    const roleName = data.roleName || data.designation || existingStaff.designation || 'Staffs';
    const resolved = (await resolveSchoolRoleByName(schoolId, roleName))
      || (await resolveSchoolRoleByName(schoolId, 'Staffs'));
    if (resolved) {
      targetRoleId = resolved.id;
      roleUpdateRequired = true;
    }
  }

  // 10. CustomData initialization
  const existingCustom = existingStaff.customData || {};
  const newCustom = { ...existingCustom };
  let customDataChanged = false;

  // Class Teacher Assignment (authoritative multi-section array OR legacy single assignedClassId)
  if (data.assignedSectionIds !== undefined && !classAssignmentUpdate) {
    const normalizedSectionIds = Array.from(new Set((data.assignedSectionIds || []).filter(Boolean)));
    if (normalizedSectionIds.length > 0) {
      const validSections = await prisma.section.findMany({
        where: { schoolId, id: { in: normalizedSectionIds } },
        select: { id: true, classId: true }
      });
      if (validSections.length !== normalizedSectionIds.length) {
        throw new ValidationError('One or more assigned sections do not exist in the current school');
      }
    }
    const oldSectionIds = Array.isArray(existingStaff.sectionClassTeacherLinks)
      ? existingStaff.sectionClassTeacherLinks.map((l) => l.sectionId)
      : (existingStaff.customData?.assignments?.assignedSectionIds || []);
    classAssignmentUpdate = { setSectionIds: normalizedSectionIds };
    modifiedFields.assignedSectionIds = { old: oldSectionIds, new: normalizedSectionIds };
    if (!newCustom.assignments) newCustom.assignments = {};
    newCustom.assignments.assignedSectionIds = normalizedSectionIds;
    newCustom.assignments.assignedClassId = normalizedSectionIds[0] || null;
    customDataChanged = true;
  } else if (data.assignedClassId !== undefined && !classAssignmentUpdate) {
    if (data.assignedClassId) {
      const { resolvedClassId, teachingUnitId, isSection } =
        await resolveAssignedClassOrSection(schoolId, data.assignedClassId);
      const newClassId = resolvedClassId;
      const cls = await prisma.class.findFirst({
        where: { id: newClassId, schoolId }
      });
      if (!cls) {
        throw new NotFoundError('Class');
      }
      if (isSection) {
        const alreadyAssigned = Array.isArray(existingStaff.sectionClassTeacherLinks)
          ? existingStaff.sectionClassTeacherLinks.some((l) => l.sectionId === teachingUnitId)
          : false;
        if (!alreadyAssigned || newClassId !== existingStaff.assignedClassId) {
          classAssignmentUpdate = { assignClassId: newClassId, assignSectionId: teachingUnitId };
          modifiedFields.assignedClassId = { old: existingStaff.assignedClassId, new: newClassId };
          modifiedFields.assignedSectionId = {
            old: existingStaff.customData?.assignments?.assignedClassId || null,
            new: teachingUnitId
          };
        }
      } else if (newClassId !== existingStaff.assignedClassId || cls.classTeacherId !== id) {
        classAssignmentUpdate = { assignClassId: newClassId };
        modifiedFields.assignedClassId = { old: existingStaff.assignedClassId, new: newClassId };
      }
      if (teachingUnitId) {
        if (!newCustom.assignments) newCustom.assignments = {};
        newCustom.assignments.assignedClassId = teachingUnitId;
        customDataChanged = true;
      }
    } else if (existingStaff.assignedClassId || existingStaff.sectionClassTeacherLinks?.length > 0) {
      classAssignmentUpdate = { unassign: true };
      modifiedFields.assignedClassId = { old: existingStaff.assignedClassId, new: null };
      if (newCustom.assignments?.assignedClassId || newCustom.assignments?.assignedSectionIds?.length) {
        newCustom.assignments.assignedClassId = null;
        newCustom.assignments.assignedSectionIds = [];
        customDataChanged = true;
      }
    }
  }

  // 11. CustomData deep merge
  if (data.customData && typeof data.customData === 'object') {
    const {
      qualifications: _q,
      experience: _e,
      financial: _f,
      documents: _d,
      assignments: _a,
      ...otherCustom
    } = data.customData;
    Object.assign(newCustom, otherCustom);
    if (_f && typeof _f === 'object') {
      newCustom.financial = {
        ...(typeof newCustom.financial === 'object' && newCustom.financial !== null ? newCustom.financial : {}),
        ..._f
      };
    }
    if (_q && typeof _q === 'object') {
      newCustom.qualifications = {
        ...(typeof newCustom.qualifications === 'object' && newCustom.qualifications !== null ? newCustom.qualifications : {}),
        ..._q
      };
    }
    if (_e && typeof _e === 'object') {
      newCustom.experience = {
        ...(typeof newCustom.experience === 'object' && newCustom.experience !== null ? newCustom.experience : {}),
        ..._e
      };
    }
    if (_d && typeof _d === 'object') {
      newCustom.documents = {
        ...(typeof newCustom.documents === 'object' && newCustom.documents !== null ? newCustom.documents : {}),
        ..._d
      };
    }
    customDataChanged = true;
  }

  const directCustomKeys = [
    'dob', 'gender', 'bloodGroup', 'maritalStatus', 'nationality',
    'address', 'emergencyContact', 'fatherGuardianName', 'languagesKnown',
    'qualifications', 'experience', 'financial', 'documents', 'assignments'
  ];

  directCustomKeys.forEach(k => {
    if (data[k] !== undefined) {
      if (typeof data[k] === 'object' && data[k] !== null && !Array.isArray(data[k]) && typeof newCustom[k] === 'object' && newCustom[k] !== null && !Array.isArray(newCustom[k])) {
        newCustom[k] = {
          ...newCustom[k],
          ...data[k]
        };
      } else {
        newCustom[k] = data[k];
      }
      customDataChanged = true;
    }
  });

  if (customDataChanged) {
    profileUpdateData.customData = newCustom;
  }

  const hasRosterUpdate = Boolean(
    targetYear?.id && (data.rosterStatus !== undefined || data.rosterNotes !== undefined || data.designation !== undefined)
  );

  // No-op check
  if (
    Object.keys(profileUpdateData).length === 0 &&
    Object.keys(userUpdateData).length === 0 &&
    !roleUpdateRequired &&
    !classAssignmentUpdate &&
    !hasRosterUpdate
  ) {
    return serializeStaff(existingStaff, hasHRPayrollAccess(actor));
  }

  let updatedStaff;

  try {
    updatedStaff = await prisma.$transaction(async (tx) => {
      // Step A: Row lock staff profile
      await staffRepository.findStaffByIdForUpdate(schoolId, id, tx);

      // Step B: Update StaffProfile
      if (Object.keys(profileUpdateData).length > 0) {
        await staffRepository.updateStaffProfile(schoolId, id, profileUpdateData, tx);
      }

      // Step C: Update User entity
      if (Object.keys(userUpdateData).length > 0) {
        await staffRepository.updateUser(existingStaff.userId, userUpdateData, tx);
      }

      // Step C.1: Revoke active refresh sessions on deactivation/exit
      if ((data.status === 'Inactive' || (data.status && EXIT_STAFF_STATUSES.has(data.status.toLowerCase()))) && existingStaff.userId) {
        await authRepository.revokeAllRefreshSessions(existingStaff.userId, { tx });
      }

      // Step D: Update Role Assignment
      if (roleUpdateRequired) {
        await staffRepository.removeUserRoleAssignments(existingStaff.userId, tx);
        if (targetRoleId) {
          await staffRepository.assignUserRole(existingStaff.userId, targetRoleId, schoolId, tx);
        }
      }

      // Step E: Update Class Teacher Assignment
      if (classAssignmentUpdate) {
        if (classAssignmentUpdate.unassign) {
          // Release every section this teacher heads (does not touch co-teachers or sibling sections)
          const clearedSectionIds = await clearStaffSectionAssignments(tx, schoolId, id);

          // Legacy whole-class assignment (class without sections)
          if (existingStaff.assignedClassId && clearedSectionIds.length === 0) {
            await staffRepository.lockClassForUpdate(schoolId, existingStaff.assignedClassId, tx);
            const headedClass = await tx.class.findUnique({
              where: { id: existingStaff.assignedClassId },
              select: { classTeacherId: true }
            });
            if (!headedClass?.classTeacherId || headedClass.classTeacherId === id) {
              await staffRepository.updateClassTeacher(schoolId, existingStaff.assignedClassId, null, tx);
            }
          }
          // Also clear the copy kept in customData, or the old class id comes back on reactivation
          await staffRepository.updateStaffProfile(schoolId, id, {
            assignedClassId: null,
            customData: {
              ...newCustom,
              assignments: { ...(newCustom.assignments || {}), assignedClassId: null, assignedSectionIds: [] }
            }
          }, tx);
        } else if (classAssignmentUpdate.setSectionIds !== undefined) {
          await setStaffClassTeacherSections(tx, schoolId, id, classAssignmentUpdate.setSectionIds);
        } else if (classAssignmentUpdate.assignSectionId) {
          await staffRepository.lockClassForUpdate(schoolId, classAssignmentUpdate.assignClassId, tx);
          await addSectionClassTeacher(tx, schoolId, classAssignmentUpdate.assignSectionId, id);
        } else if (classAssignmentUpdate.assignClassId) {
          const targetClassId = classAssignmentUpdate.assignClassId;
          // Lock target class
          await staffRepository.lockClassForUpdate(schoolId, targetClassId, tx);

          // Clear previous teacher on target class if any
          const targetClass = await tx.class.findUnique({
            where: { id: targetClassId },
            select: { classTeacherId: true }
          });
          if (targetClass?.classTeacherId && targetClass.classTeacherId !== id) {
            await tx.staffProfile.update({
              where: { schoolId_id: { schoolId, id: targetClass.classTeacherId } },
              data: { assignedClassId: null }
            });
          }

          // Clear previous class headed by this staff if any
          if (existingStaff.assignedClassId && existingStaff.assignedClassId !== targetClassId) {
            await staffRepository.lockClassForUpdate(schoolId, existingStaff.assignedClassId, tx);
            await staffRepository.updateClassTeacher(schoolId, existingStaff.assignedClassId, null, tx);
          }

          // Apply assignment
          await staffRepository.updateClassTeacher(schoolId, targetClassId, id, tx);
          await staffRepository.updateStaffProfile(schoolId, id, { assignedClassId: targetClassId }, tx);
        }

        const { unassign, setSectionIds, assignSectionId, assignClassId } = classAssignmentUpdate;
        await syncStaffClassTeacherToCurrentYear(tx, schoolId, id, {
          sectionIds: setSectionIds ?? (assignSectionId ? [assignSectionId] : []),
          wholeClassId: assignSectionId ? null : (assignClassId || null),
          replaceSections: Boolean(unassign) || setSectionIds !== undefined,
          removeWholeClasses: Boolean(unassign) || Boolean(assignClassId && !assignSectionId)
        });
      }

      // Step F: Sync academic-year roster record for selected year & exited-staff future safeguards
      if (targetYear?.id && tx.staffAcademicYear?.upsert) {
        const nextStatus = profileUpdateData.status ?? existingStaff.status;
        const nextEndDate = profileUpdateData.employmentEndDate !== undefined
          ? profileUpdateData.employmentEndDate
          : existingStaff.employmentEndDate;
        const mergedStaff = { name: profileUpdateData.name || existingStaff.name, status: nextStatus, employmentEndDate: nextEndDate };
        const exitCheck = isStaffExitedForYear(mergedStaff, targetYear);

        if (data.rosterStatus === 'CONTINUING' && exitCheck.exited) {
          throw new ConflictError(exitCheck.reason);
        }

        const existingRoster = await tx.staffAcademicYear.findFirst({
          where: { schoolId, academicYearId: targetYear.id, staffProfileId: id }
        });
        if (existingRoster || hasRosterUpdate || exitCheck.exited) {
          const resolvedRosterStatus = exitCheck.exited
            ? 'NOT_CONTINUING'
            : (data.rosterStatus ?? existingRoster?.rosterStatus ?? mapStaffStatusToRosterStatus(nextStatus));
          await tx.staffAcademicYear.upsert({
            where: {
              schoolId_academicYearId_staffProfileId: { schoolId, academicYearId: targetYear.id, staffProfileId: id }
            },
            create: {
              schoolId,
              academicYearId: targetYear.id,
              staffProfileId: id,
              rosterStatus: resolvedRosterStatus,
              designation: profileUpdateData.designation ?? existingStaff.designation ?? null,
              notes: data.rosterNotes ?? (exitCheck.exited ? exitCheck.reason : null),
              decidedAt: new Date(),
              confirmedAt: new Date()
            },
            update: {
              ...(exitCheck.exited ? { rosterStatus: 'NOT_CONTINUING', confirmedAt: new Date() } : {}),
              ...(!exitCheck.exited && data.rosterStatus !== undefined ? { rosterStatus: data.rosterStatus } : {}),
              ...(profileUpdateData.designation !== undefined ? { designation: profileUpdateData.designation } : {}),
              ...(data.rosterNotes !== undefined ? { notes: data.rosterNotes } : {})
            }
          });
          await syncStaffModuleSetupState(schoolId, targetYear.id, tx);
        }
      }

      return staffRepository.findStaffById(schoolId, id, tx);
    }, { maxWait: 10000, timeout: 20000 });
  } catch (error) {
    if (error.code === 'P2002') {
      const target = error.meta?.target;
      if (Array.isArray(target) && target.includes('employee_id')) {
        throw new ConflictError(`Employee ID '${data.employeeId}' is already in use in this school`);
      }
      throw new ConflictError('A unique constraint conflict occurred while updating the staff profile');
    }
    throw error;
  }

  // Canonical Audit Logging
  const auditAction = modifiedFields.status
    ? (data.status === 'Inactive' ? `DISABLE_STAFF: ${updatedStaff.name}` : `ENABLE_STAFF: ${updatedStaff.name}`)
    : `UPDATE_STAFF: ${updatedStaff.name}`;

  await createAuditLog({
    schoolId,
    entityType: 'StaffProfile',
    entityId: id,
    actionPerformed: auditAction,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields
  });

  if ((roleUpdateRequired || modifiedFields.status) && updatedStaff?.userId) {
    await RedisCacheService.del(`rbac:perms:${schoolId}:${updatedStaff.userId}`);
  }

  const isSelf = actor?.isSelf || (actor?.userId && updatedStaff?.userId && actor.userId === updatedStaff.userId);
  return serializeStaff(updatedStaff, hasHRPayrollAccess(actor) || Boolean(isSelf));
}

/**
 * Updates staff assignments (class teacher and subject metadata).
 */
export async function assignStaff(schoolId, id, data, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const targetYear = await resolveServiceYearScope(schoolId, explicitYear);
  assertAcademicYearWritable(targetYear);

  const existingStaff = await staffRepository.findStaffById(schoolId, id);
  if (!existingStaff) {
    throw new NotFoundError('Staff profile');
  }

  // Prevent exited (relieved/resigned/terminated) staff from teaching assignments in years starting after their end date
  assertStaffEligibleForAcademicYear(existingStaff, targetYear);

  if (targetYear?.id && !targetYear.isCurrent && prisma.staffAcademicYear?.findFirst) {
    const yearRoster = await prisma.staffAcademicYear.findFirst({
      where: { schoolId, academicYearId: targetYear.id, staffProfileId: id },
      select: { rosterStatus: true }
    });
    if (yearRoster?.rosterStatus === 'NOT_CONTINUING') {
      throw new ConflictError(`${existingStaff.name} is marked as Not Continuing for ${targetYear.label} and cannot receive teaching assignments.`);
    }
  }

  // 1. Validate Subjects in current tenant if provided
  if (data.assignedSubjectIds && data.assignedSubjectIds.length > 0) {
    const uniqueSubjectIds = Array.from(new Set(data.assignedSubjectIds));
    const validSubjects = await prisma.subject.findMany({
      where: {
        id: { in: uniqueSubjectIds },
        schoolId
      },
      select: { id: true }
    });
    if (validSubjects.length !== uniqueSubjectIds.length) {
      throw new ValidationError('One or more subject IDs do not exist in the current tenant');
    }
  }

  // 2. Validate Subject Classes in current tenant if provided (accepts Class.id or Section.id)
  if (data.subjectClassIds && data.subjectClassIds.length > 0) {
    const uniqueSubjectClassIds = Array.from(new Set(data.subjectClassIds));

    const [matchingClasses, matchingSections] = await Promise.all([
      prisma.class.findMany({
        where: { id: { in: uniqueSubjectClassIds }, schoolId },
        select: { id: true }
      }),
      prisma.section?.findMany
        ? prisma.section.findMany({
          where: { id: { in: uniqueSubjectClassIds }, schoolId },
          select: { id: true }
        })
        : []
    ]);

    const validIdSet = new Set([
      ...matchingClasses.map(c => c.id),
      ...(Array.isArray(matchingSections) ? matchingSections.map(s => s.id) : [])
    ]);

    if (uniqueSubjectClassIds.some(cid => !validIdSet.has(cid))) {
      throw new ValidationError('One or more subject class or section IDs do not exist in the current tenant');
    }
  }

  const updatePayload = {};

  // Sanitize: filter subjectClassIds to valid UUIDs only (guards against legacy composite IDs)
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let sanitizedSubjectClassIds = data.subjectClassIds
    ? data.subjectClassIds.filter(id => UUID_REGEX.test(id))
    : undefined;
  if (sanitizedSubjectClassIds && sanitizedSubjectClassIds.length > 0) {
    const sections = await prisma.section.findMany({
      where: { schoolId, classId: { in: sanitizedSubjectClassIds } },
      select: { id: true, classId: true }
    });
    const byClass = new Map();
    for (const s of sections) {
      byClass.set(s.classId, [...(byClass.get(s.classId) || []), s.id]);
    }
    sanitizedSubjectClassIds = [...new Set(
      sanitizedSubjectClassIds.flatMap(id => byClass.get(id) || [id])
    )];
  }
  const sanitizedSubjectIds = data.assignedSubjectIds
    ? data.assignedSubjectIds.filter(id => UUID_REGEX.test(id))
    : undefined;

  let sanitizedSectionIds = undefined;
  if (Array.isArray(data.assignedSectionIds)) {
    sanitizedSectionIds = Array.from(new Set(data.assignedSectionIds.filter(id => UUID_REGEX.test(id))));
    if (sanitizedSectionIds.length > 0) {
      const validSections = prisma.section?.findMany
        ? await prisma.section.findMany({
          where: { schoolId, id: { in: sanitizedSectionIds } },
          select: { id: true }
        })
        : [];
      if (validSections.length !== sanitizedSectionIds.length) {
        throw new ValidationError('One or more assigned section IDs do not exist in the current tenant');
      }
    }
    updatePayload.assignedSectionIds = sanitizedSectionIds;
  }

  let assignedClassTeachingUnit = undefined;
  if (sanitizedSectionIds === undefined && data.assignedClassId !== undefined) {
    if (data.assignedClassId) {
      const { teachingUnitId } = await resolveAssignedClassOrSection(schoolId, data.assignedClassId);
      // Pass the raw teaching unit (Section.id or Class.id): updateStaff resolves it and
      // decides between a section-level and a whole-class assignment.
      updatePayload.assignedClassId = data.assignedClassId;
      assignedClassTeachingUnit = teachingUnitId;
    } else {
      updatePayload.assignedClassId = null;
      assignedClassTeachingUnit = null;
    }
  }

  const existingAssignments = existingStaff.customData?.assignments || {};
  const newAssignments = {
    assignedClassId: sanitizedSectionIds !== undefined
      ? (sanitizedSectionIds[0] || null)
      : (assignedClassTeachingUnit !== undefined
        ? assignedClassTeachingUnit
        : (existingAssignments.assignedClassId || existingStaff.assignedClassId || null)),
    assignedSectionIds: sanitizedSectionIds !== undefined
      ? sanitizedSectionIds
      : (Array.isArray(existingAssignments.assignedSectionIds) ? existingAssignments.assignedSectionIds : []),
    assignedSubjectIds: sanitizedSubjectIds !== undefined
      ? Array.from(new Set(sanitizedSubjectIds))
      : (existingAssignments.assignedSubjectIds || []),
    subjectClassIds: sanitizedSubjectClassIds !== undefined
      ? Array.from(new Set(sanitizedSubjectClassIds))
      : (existingAssignments.subjectClassIds || [])
  };

  updatePayload.assignments = newAssignments;

  const shouldMutateOperational = !targetYear?.id || Boolean(targetYear.isCurrent);
  const updatedResult = shouldMutateOperational
    ? await updateStaff(schoolId, id, updatePayload, actor)
    : null;

  // Sync target-year AcademicYear*Teacher tables (current-year mirror OR non-current year-only update)
  if (targetYear?.id && prisma.academicYearSubjectTeacher?.deleteMany) {
    await prisma.$transaction(async (tx) => {
      if (sanitizedSubjectIds !== undefined) {
        await tx.academicYearSubjectTeacher.deleteMany({
          where: { schoolId, academicYearId: targetYear.id, staffId: id }
        });
        if (sanitizedSubjectIds.length > 0) {
          const yearSubs = await tx.academicYearSubject.findMany({
            where: { schoolId, academicYearId: targetYear.id, subjectId: { in: sanitizedSubjectIds } },
            select: { id: true, subjectId: true }
          });
          if (yearSubs.length > 0) {
            await tx.academicYearSubjectTeacher.createMany({
              data: yearSubs.map((ys) => ({
                schoolId,
                academicYearId: targetYear.id,
                yearSubjectId: ys.id,
                subjectId: ys.subjectId,
                staffId: id
              })),
              skipDuplicates: true
            });
          }
        }
        await syncSubjectModuleSetupState(schoolId, targetYear.id, tx);
      }

      if (sanitizedSectionIds !== undefined) {
        await tx.academicYearSectionTeacher.deleteMany({
          where: { schoolId, academicYearId: targetYear.id, staffId: id }
        });
        if (sanitizedSectionIds.length > 0) {
          const yearSecs = await tx.academicYearSection.findMany({
            where: { schoolId, academicYearId: targetYear.id, sectionId: { in: sanitizedSectionIds } },
            select: { id: true, sectionId: true }
          });
          if (yearSecs.length > 0) {
            await tx.academicYearSectionTeacher.createMany({
              data: yearSecs.map((ysec) => ({
                schoolId,
                academicYearId: targetYear.id,
                yearSectionId: ysec.id,
                sectionId: ysec.sectionId,
                staffId: id
              })),
              skipDuplicates: true
            });
          }
        }
        await syncClassModuleSetupState(schoolId, targetYear.id, tx);
      }
    }).catch((err) => {
      if (!shouldMutateOperational) throw err;
    });
  }

  return shouldMutateOperational ? updatedResult : getStaffById(schoolId, id, actor, targetYear);
}

/**
 * Self-service staff profile update (non-privileged fields only).
 */
export async function updateStaffSelf(schoolId, userId, data) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required');
  }

  const existingStaff = await ensureStaffProfile(schoolId, userId);

  // Safe subset allowed for self-service
  const allowedData = {
    firstName: data.firstName,
    lastName: data.lastName,
    phone: data.phone,
    address: data.address,
    emergencyContact: data.emergencyContact,
    dob: data.dob,
    gender: data.gender,
    bloodGroup: data.bloodGroup,
    maritalStatus: data.maritalStatus,
    nationality: data.nationality,
    languagesKnown: data.languagesKnown,
    qualifications: data.qualifications,
    experience: data.experience,
    documents: data.documents,
    financial: data.financial || data.customData?.financial,
    customData: data.customData
  };

  return updateStaff(schoolId, existingStaff.id, allowedData, {
    userId,
    email: existingStaff.email,
    systemRole: existingStaff.user?.systemRole,
    isSelf: true
  });
}

export async function deleteStaff(schoolId, id, actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete staff');
  }

  let deleteYear = null;
  if (explicitYear) {
    deleteYear = await resolveServiceYearScope(schoolId, explicitYear);
    assertAcademicYearWritable(deleteYear);
  }

  // UPCOMING YEAR: "delete" only removes the staff member from that year's roster.
  // The permanent StaffProfile (and payroll / chat / timetable history of earlier years) is untouched,
  // so their details can still be viewed by switching to the year they worked.
  if (deleteYear && !deleteYear.isCurrent) {
    const roster = await prisma.staffAcademicYear.findFirst({
      where: { schoolId, academicYearId: deleteYear.id, staffProfileId: id }
    });
    if (!roster) {
      throw new NotFoundError('Staff profile');
    }
    if (roster.rosterStatus === 'CONTINUING') {
      throw new ConflictError(`This staff member is marked Continuing for ${deleteYear.label}. Mark them as Not Continuing first, then remove them.`);
    }

    const yearAssign = (await loadYearStaffAssignmentsMap(schoolId, deleteYear.id)).byStaffId.get(id);
    if (yearAssign && (yearAssign.classTeacherUnits.length > 0 || yearAssign.subjects.length > 0)) {
      throw new ConflictError(`This staff member still has class/subject assignments in ${deleteYear.label}. Remove those in Class List / Subject Management first.`);
    }

    const otherYearRosters = await prisma.staffAcademicYear.count({
      where: { schoolId, staffProfileId: id, academicYearId: { not: deleteYear.id } }
    });

    // Staff who exist only in this upcoming year (newly added, no earlier history) fall through
    // to the normal permanent delete below. Everyone else is just removed from this year's roster.
    if (otherYearRosters > 0 || roster.rosterStatus !== 'NEW') {
      await prisma.$transaction(async (tx) => {
        await tx.staffAcademicYear.deleteMany({
          where: { schoolId, academicYearId: deleteYear.id, staffProfileId: id }
        });
        await syncStaffModuleSetupState(schoolId, deleteYear.id, tx, { preserveCompleted: false });
      }, { maxWait: 10000, timeout: 30000 });

      await createAuditLog({
        schoolId,
        entityType: 'StaffAcademicYear',
        entityId: id,
        actionPerformed: `REMOVE_STAFF_FROM_YEAR_ROSTER: ${id} removed from ${deleteYear.label}`,
        userName: actor?.email || actor?.userId || 'Administrator',
        userRole: actor?.systemRole || null,
        modifiedFields: { academicYear: deleteYear.label, staffId: id }
      });
      return null;
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      // 1. Acquire row lock on StaffProfile
      const lockedStaff = await staffRepository.findStaffByIdForUpdate(schoolId, id, tx);
      if (!lockedStaff) {
        throw new NotFoundError('Staff profile');
      }

      const userId = lockedStaff.userId || lockedStaff.user_id;
      const assignedClassId = lockedStaff.assignedClassId || lockedStaff.assigned_class_id;

      // 2. Check active class assignments
      if (assignedClassId) {
        throw new ConflictError('Cannot delete staff member who is currently assigned to a class. Please unassign or deactivate first.');
      }

      const headedClasses = await tx.class.count({
        where: { schoolId, classTeacherId: id }
      });
      if (headedClasses > 0) {
        throw new ConflictError('Cannot delete staff member who is currently heading one or more classes. Please unassign or deactivate first.');
      }

      const headedSectionsCount = tx.sectionClassTeacher?.count
        ? await tx.sectionClassTeacher.count({ where: { schoolId, staffId: id } })
        : 0;
      if (headedSectionsCount > 0) {
        throw new ConflictError('Cannot delete staff member who is currently heading one or more sections. Please unassign or deactivate first.');
      }

      // 3. Check historical dependencies
      const deps = await staffRepository.countStaffDependencies(schoolId, id, tx);
      if (deps.total > 0) {
        const details = [];
        if (deps.lessonPlans > 0) details.push(`${deps.lessonPlans} lesson plan(s)`);
        if (deps.payroll > 0) details.push(`${deps.payroll} payroll record(s)`);
        if (deps.chatRooms > 0) details.push(`${deps.chatRooms} chat room(s)`);
        if (deps.ptms > 0) details.push(`${deps.ptms} PTM appointment(s)`);
        if (deps.timetables > 0) details.push(`${deps.timetables} timetable period(s)`);

        throw new ConflictError(
          `Cannot delete staff member with existing activity history (${details.join(', ')}). Please deactivate the account instead.`
        );
      }

      // 4. Safely clear class teacher references if any
      await tx.class.updateMany({
        where: { schoolId, classTeacherId: id },
        data: { classTeacherId: null }
      });

      // 5. Delete StaffProfile, UserRoleAssignment, and User atomically
      await staffRepository.deleteStaffProfile(schoolId, id, tx);
      if (userId) {
        await staffRepository.removeUserRoleAssignments(userId, tx);
        await staffRepository.deleteUser(userId, tx);
      }
    }, { maxWait: 15000, timeout: 30000 });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ConflictError || error instanceof TenantAccessError) {
      throw error;
    }
    if (error.code === 'P2003') {
      throw new ConflictError('Cannot delete staff member because active foreign key references exist in other modules. Please deactivate the account instead.');
    }
    if (error.code === 'P2025') {
      throw new NotFoundError('Staff profile');
    }
    throw error;
  }

  // 6. Canonical Audit Logging
  await createAuditLog({
    schoolId,
    entityType: 'StaffProfile',
    entityId: id,
    actionPerformed: `DELETE_STAFF: ${id}`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      id: { old: id, new: null }
    }
  });

  return null;
}

/**
 * High-performance batch bulk import for staff.
 * Preloads existing records and roles to eliminate N+1 DB loop overhead.
 *
 * @param {string} schoolId - Tenant UUID
 * @param {Array<Object>} staffPayload - Array of staff objects to import
 * @param {Object} [actor] - Requesting actor context
 * @returns {Promise<Object>} Summary of created, updated, and failed staff
 */
export async function bulkImportStaff(schoolId, staffPayload = [], actor = null, explicitYear = null) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required for bulk import');
  }

  const targetYear = explicitYear ? await resolveServiceYearScope(schoolId, explicitYear) : null;
  if (targetYear) {
    assertAcademicYearWritable(targetYear);
  }

  if (!Array.isArray(staffPayload) || staffPayload.length === 0) {
    throw new ValidationError('Bulk import payload must contain at least one staff object');
  }

  // 1. Extract unique email addresses, employee IDs, and class IDs
  const emails = Array.from(new Set(staffPayload.map(s => s.email?.trim()?.toLowerCase()).filter(Boolean)));
  const employeeIds = Array.from(new Set(staffPayload.map(s => s.employeeId?.trim()).filter(Boolean)));
  const assignedClassIds = Array.from(new Set(staffPayload.map(s => s.assignedClassId).filter(Boolean)));

  // 2. Pre-fetch existing staff, users, school roles, and classes in parallel
  const [existingStaffProfiles, existingUsers, schoolRoles, schoolClasses] = await Promise.all([
    prisma.staffProfile.findMany({
      where: {
        schoolId,
        OR: [
          emails.length > 0 ? { email: { in: emails, mode: 'insensitive' } } : undefined,
          employeeIds.length > 0 ? { employeeId: { in: employeeIds, mode: 'insensitive' } } : undefined
        ].filter(Boolean)
      },
      select: staffRepository.STAFF_SELECT_CONFIG
    }),
    prisma.user.findMany({
      where: {
        schoolId,
        email: { in: emails, mode: 'insensitive' }
      },
      select: {
        id: true,
        email: true,
        systemRole: true,
        isActive: true,
        roleAssignments: {
          select: {
            id: true,
            schoolRoleId: true
          }
        }
      }
    }),
    prisma.schoolRole.findMany({
      where: { schoolId }
    }),
    assignedClassIds.length > 0
      ? prisma.class.findMany({
        where: { schoolId, id: { in: assignedClassIds } }
      })
      : Promise.resolve([])
  ]);

  // Index existing records for O(1) in-memory lookups
  const existingByEmail = new Map();
  const existingByEmpId = new Map();
  for (const st of existingStaffProfiles) {
    if (st.email) existingByEmail.set(st.email.toLowerCase(), st);
    if (st.employeeId) existingByEmpId.set(st.employeeId.toLowerCase(), st);
  }

  const userByEmail = new Map();
  for (const u of existingUsers) {
    if (u.email) userByEmail.set(u.email.toLowerCase(), u);
  }

  // Index school roles
  const roleMap = new Map();
  for (const r of schoolRoles) {
    roleMap.set(r.id, r);
    if (r.name) roleMap.set(r.name.toLowerCase(), r);
    if (r.slug) roleMap.set(r.slug.toLowerCase(), r);
  }

  const classMap = new Map(schoolClasses.map(c => [c.id, c]));

  const resultStaff = [];
  const toCreatePayloads = [];
  const toUpdateItems = [];
  let createdCount = 0;
  let updatedCount = 0;
  const errors = [];

  // 3. Process rows in-memory and categorize into create vs update
  for (let i = 0; i < staffPayload.length; i++) {
    const data = staffPayload[i];
    const email = data.email?.trim()?.toLowerCase();
    const firstName = data.firstName?.trim();

    if (!email || !firstName) {
      errors.push({ index: i, email, message: 'Missing required email or first name' });
      continue;
    }

    const employeeId = data.employeeId ? data.employeeId.trim() : null;
    const existing = existingByEmail.get(email) || (employeeId ? existingByEmpId.get(employeeId.toLowerCase()) : null);

    const staffType = data.staffType || 'teaching';
    const status = data.status || 'Active';
    const isActive = status !== 'Inactive';
    const systemRole = staffType === 'teaching' ? SYSTEM_ROLES.TEACHER : SYSTEM_ROLES.STAFF;
    const name = `${firstName} ${data.lastName ? data.lastName.trim() : ''}`.trim();

    // Resolve School Role ID
    let assignedRoleId = data.roleId || null;
    if (assignedRoleId && !roleMap.has(assignedRoleId)) {
      assignedRoleId = null;
    }
    if (!assignedRoleId) {
      const roleName = data.designation || 'Staffs';
      const matchedRole = roleMap.get(roleName.toLowerCase()) || roleMap.get('staffs');
      if (matchedRole) {
        assignedRoleId = matchedRole.id;
      }
    }

    // Validate assigned class
    let assignedClassId = data.assignedClassId || null;
    if (assignedClassId && !classMap.has(assignedClassId)) {
      assignedClassId = null;
    }

    const customData = {
      ...(data.customData || {}),
      firstName,
      lastName: data.lastName ? data.lastName.trim() : '',
      gender: data.gender || 'Male',
      dob: data.dob || null,
      bloodGroup: data.bloodGroup || null,
      maritalStatus: data.maritalStatus || null,
      nationality: data.nationality || null,
      address: data.address || null,
      emergencyContact: data.emergencyContact || null,
      fatherGuardianName: data.fatherGuardianName || null,
      languagesKnown: data.languagesKnown || null,
      qualifications: data.qualifications || null,
      experience: data.experience || null,
      financial: data.financial || null,
      documents: data.documents || null,
      assignments: data.assignments || {
        assignedSubjectIds: data.assignedSubjectIds || [],
        subjectClassIds: data.subjectClassIds || []
      }
    };

    if (existing) {
      const updateData = {};
      if (name !== existing.name) updateData.name = name;
      if (data.phone !== undefined && data.phone !== existing.phone) updateData.phone = data.phone ? data.phone.trim() : null;
      if (employeeId && employeeId !== existing.employeeId) updateData.employeeId = employeeId;
      if (staffType !== existing.staffType) updateData.staffType = staffType;
      if (data.designation !== undefined && data.designation !== existing.designation) updateData.designation = data.designation ? data.designation.trim() : null;
      if (assignedClassId !== existing.assignedClassId) updateData.assignedClassId = assignedClassId;
      if (data.baseSalary !== undefined && data.baseSalary !== existing.baseSalary) updateData.baseSalary = Number(data.baseSalary) || 0;
      if (status !== existing.status) updateData.status = status;

      const mergedCustomData = { ...(existing.customData || {}), ...customData };
      if (JSON.stringify(mergedCustomData) !== JSON.stringify(existing.customData || {})) {
        updateData.customData = mergedCustomData;
      }

      toUpdateItems.push({
        id: existing.id,
        userId: existing.userId,
        existing,
        updateData,
        systemRole,
        isActive,
        assignedRoleId,
        assignedClassId
      });
    } else {
      toCreatePayloads.push({
        name,
        firstName,
        lastName: data.lastName ? data.lastName.trim() : '',
        email,
        phone: data.phone ? data.phone.trim() : null,
        employeeId,
        staffType,
        designation: data.designation ? data.designation.trim() : null,
        assignedClassId,
        baseSalary: Number(data.baseSalary) || 0,
        status,
        isActive,
        systemRole,
        assignedRoleId,
        customData
      });
    }
  }

  const affectedIds = [];

  // 4. Perform atomic batch transaction with 60s timeout option
  await basePrisma.$transaction(async (tx) => {
    // A. Handle updates
    for (const item of toUpdateItems) {
      if (Object.keys(item.updateData).length > 0) {
        await staffRepository.updateStaffProfile(schoolId, item.id, item.updateData, tx);
      }

      if (item.userId) {
        await staffRepository.updateUser(item.userId, {
          isActive: item.isActive,
          systemRole: item.systemRole
        }, tx);

        if (item.assignedRoleId) {
          await staffRepository.removeUserRoleAssignments(item.userId, tx);
          await staffRepository.assignUserRole(item.userId, item.assignedRoleId, schoolId, tx);
        }
      }

      if (item.assignedClassId && item.assignedClassId !== item.existing.assignedClassId) {
        await staffRepository.updateClassTeacher(schoolId, item.assignedClassId, item.id, tx);
        await syncStaffClassTeacherToCurrentYear(tx, schoolId, item.id, { wholeClassId: item.assignedClassId });
      }

      affectedIds.push(item.id);
      updatedCount++;
    }

    // B. Handle creations
    for (const item of toCreatePayloads) {
      let user = userByEmail.get(item.email);
      if (!user) {
        user = await staffRepository.createUser({
          schoolId,
          email: item.email,
          passwordHash: '!LOCKED_NO_PASSWORD_SET',
          systemRole: item.systemRole,
          tokenVersion: 1,
          isActive: item.isActive
        }, tx);
      }

      const profile = await staffRepository.createStaffProfile({
        schoolId,
        userId: user.id,
        name: item.name,
        email: item.email,
        phone: item.phone,
        employeeId: item.employeeId,
        staffType: item.staffType,
        designation: item.designation,
        assignedClassId: item.assignedClassId,
        baseSalary: item.baseSalary,
        status: item.status,
        customData: item.customData
      }, tx);

      if (item.assignedRoleId) {
        await staffRepository.assignUserRole(user.id, item.assignedRoleId, schoolId, tx);
      }

      if (item.assignedClassId) {
        await staffRepository.updateClassTeacher(schoolId, item.assignedClassId, profile.id, tx);
        await syncStaffClassTeacherToCurrentYear(tx, schoolId, profile.id, { wholeClassId: item.assignedClassId });
      }

      affectedIds.push(profile.id);
      createdCount++;
    }

    if (targetYear?.id && affectedIds.length > 0 && tx.staffAcademicYear?.upsert) {
      const now = new Date();
      for (const staffProfileId of affectedIds) {
        await tx.staffAcademicYear.upsert({
          where: {
            schoolId_academicYearId_staffProfileId: {
              schoolId,
              academicYearId: targetYear.id,
              staffProfileId
            }
          },
          create: {
            schoolId,
            academicYearId: targetYear.id,
            staffProfileId,
            rosterStatus: targetYear.isCurrent ? 'CONTINUING' : 'NEW',
            decidedById: actor?.id || actor?.userId || null,
            decidedAt: now,
            confirmedAt: now
          },
          update: {}
        });
      }
      await syncStaffModuleSetupState(schoolId, targetYear.id, tx);
    }
  }, { timeout: 60000, maxWait: 15000 });

  // 4b. Single batch query to re-fetch all created/updated staff with full relations
  if (affectedIds.length > 0) {
    const reloadedStaff = await staffRepository.findStaffByIds(schoolId, affectedIds);
    resultStaff.push(...reloadedStaff);
  }

  // 5. Non-blocking audit log
  createAuditLog({
    schoolId,
    entityType: 'StaffProfile',
    entityId: schoolId,
    actionPerformed: `BULK_IMPORT_STAFF: ${createdCount} created, ${updatedCount} updated`,
    userName: actor?.email || actor?.userId || 'Administrator',
    userRole: actor?.systemRole || null,
    modifiedFields: {
      createdCount,
      updatedCount,
      failedCount: errors.length
    }
  }).catch(() => { });

  const hasHRAccess = hasHRPayrollAccess(actor);
  const serialized = resultStaff.map(s => serializeStaff(s, hasHRAccess));

  return {
    success: true,
    totalProcessed: serialized.length,
    createdCount,
    updatedCount,
    failedCount: errors.length,
    staff: serialized,
    errors
  };
}