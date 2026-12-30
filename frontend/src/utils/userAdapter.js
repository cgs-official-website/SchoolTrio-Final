/**
 * src/utils/userAdapter.js
 *
 * Normalizes backend PostgreSQL User payload into the frontend userProfile shape.
 * Preserves compatibility with existing components without fabricating values.
 */

/**
 * Normalizes backend User DTO to frontend userProfile contract.
 * @param {Object|null} backendUser - User object from /auth/me or login response
 * @returns {Object|null} Normalized user profile
 */
export const normalizeAuthUser = (backendUser) => {
  if (!backendUser || typeof backendUser !== 'object') {
    return null;
  }

  const rawRole = (backendUser.systemRole || '').toUpperCase();

  // Extract role assignments and target loginPanel before resolving role fallback
  const roleAssignments = Array.isArray(backendUser.roleAssignments) ? backendUser.roleAssignments : [];
  const assignedRoles = roleAssignments.map(ra => ra.schoolRole?.name).filter(Boolean);
  const primaryRoleAssignment = roleAssignments[0]?.schoolRole;
  const assignedLoginPanel = roleAssignments.find(ra => ra.schoolRole?.loginPanel)?.schoolRole?.loginPanel || primaryRoleAssignment?.loginPanel;

  // Normalize systemRole to frontend role convention
  let role = 'staff';
  switch (rawRole) {
    case 'SUPER_ADMIN':
      role = 'superadmin';
      break;
    case 'SCHOOL_ADMIN':
    case 'TENANT_ADMIN':
    case 'ADMIN':
    case 'PRINCIPAL':
      role = 'admin';
      break;
    case 'TEACHER':
      role = 'teacher';
      break;
    case 'PARENT':
      role = 'parent';
      break;
    case 'STUDENT':
      role = 'student';
      break;
    case 'STAFF':
    case 'TENANT_USER':
    default:
      if (
        String(backendUser.staffProfile?.staffType || '').toLowerCase() === 'teaching' ||
        String(assignedLoginPanel || '').toLowerCase() === 'teacher'
      ) {
        role = 'teacher';
      } else {
        role = 'staff';
      }
      break;
  }

  const isAdminSystemRole = ['SUPER_ADMIN', 'SCHOOL_ADMIN', 'TENANT_ADMIN', 'ADMIN', 'PRINCIPAL'].includes(rawRole);

  // Parents and students always use their own portal, whatever their role record says
  let loginPanel = ['PARENT', 'STUDENT'].includes(rawRole) ? role : assignedLoginPanel || null;

  // If no explicit loginPanel from assigned schoolRole, default based on role & systemRole
  if (!loginPanel) {
    if (role === 'superadmin' || rawRole === 'SUPER_ADMIN') {
      loginPanel = 'superadmin';
    } else if (role === 'admin' || isAdminSystemRole) {
      loginPanel = 'admin';
    } else if (role === 'teacher' || role === 'staff') {
      loginPanel = 'teacher';
    } else if (role === 'parent') {
      loginPanel = 'parent';
    } else if (role === 'student') {
      loginPanel = 'student';
    } else {
      loginPanel = 'teacher';
    }
  }

  return {
    id: backendUser.id,
    uid: backendUser.id, // For backward compatibility with Firestore-referencing components
    email: backendUser.email || '',
    name: backendUser.staffProfile?.name || backendUser.parentProfile?.name || backendUser.email?.split('@')[0] || 'User',
    role,
    systemRole: backendUser.systemRole,
    loginPanel,
    roles: assignedRoles.length > 0 ? assignedRoles : [backendUser.staffProfile?.designation || role],
    roleAssignments,
    schoolId: backendUser.schoolId || null,
    schoolName: backendUser.school?.name || null,
    schoolCode: backendUser.school?.code || null,
    schoolStatus: backendUser.school?.status || null,
    schoolLogoUrl: backendUser.school?.logoUrl || null,
    schoolAddress: backendUser.school?.address || null,
    schoolPhone: backendUser.school?.phone || null,
    schoolEmail: backendUser.school?.email || null,
    assignedClassId: backendUser.staffProfile?.assignedClassId || null,
    assignedClass: backendUser.staffProfile?.assignedClass || null,
    assignedSectionIds: Array.isArray(backendUser.staffProfile?.sectionClassTeacherLinks) && backendUser.staffProfile.sectionClassTeacherLinks.length > 0
      ? backendUser.staffProfile.sectionClassTeacherLinks.map(l => l.sectionId).filter(Boolean)
      : (Array.isArray(backendUser.staffProfile?.customData?.assignments?.assignedSectionIds)
        ? backendUser.staffProfile.customData.assignments.assignedSectionIds
        : []),
    headedSections: Array.isArray(backendUser.staffProfile?.sectionClassTeacherLinks)
      ? backendUser.staffProfile.sectionClassTeacherLinks.map(l => l.section).filter(Boolean)
      : [],
    employeeId: backendUser.staffProfile?.employeeId || null,
    designation: backendUser.staffProfile?.designation || null,
    phone: backendUser.staffProfile?.phone || null,
    customData: backendUser.staffProfile?.customData || null,
    tokenVersion: backendUser.tokenVersion,
    isActive: backendUser.isActive !== false,
    // Optional sub-profiles from backend
    staffProfile: backendUser.staffProfile || null,
    parentProfile: backendUser.parentProfile || null
  };
};

export default normalizeAuthUser;
