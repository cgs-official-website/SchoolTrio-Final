import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useAcademicYear } from '../../context/AcademicYearContext';
import {
  listStaff,
  createStaff,
  bulkImportStaff,
  updateStaff,
  assignStaff,
  deleteStaff,
  listRoles,
  getStaffYearSetup,
  prepareStaffRoster,
  bulkUpdateStaffRoster,
  updateStaffYearRoster,
  completeStaffYearSetup
} from '../../api/staff';
import StaffYearPrepPanel, { ROSTER_BADGE } from '../../components/StaffYearPrepPanel';
import { listClasses } from '../../api/classes';
import { listSubjects } from '../../api/subjects';
import { uploadFileToCloudinaryOrFirebase, uploadCustomDataFiles } from '../../utils/cloudinary';
import { LuSearch as Search, LuShieldCheck as ShieldCheck, LuMail as Mail, LuUsers as Users, LuCircleCheck as CheckCircle2, LuX as X, LuCloudUpload as UploadCloud, LuFileText as FileText, LuLink as LinkIcon, LuDownload as Download, LuFileSpreadsheet as FileSpreadsheet, LuUserPlus as UserPlus, LuEye as Eye, LuFilter as Filter, LuTrash2 as Trash, LuFileDown as FileDown, LuUser as User, LuGraduationCap as GraduationCap, LuBriefcase as Briefcase, LuBuilding2 as Building2, LuCreditCard as CreditCard, LuChevronRight as ChevronRight, LuChevronLeft as ChevronLeft, LuUserX as UserX, LuUserCheck as UserCheck, LuSettings as SettingsIcon } from 'react-icons/lu';
import { TableSkeleton } from '../../components/Skeleton';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import ConfirmModal from '../../components/ConfirmModal';
import usePermissions from '../../hooks/usePermissions';
import { sortClassesAscending } from '../../utils/classSorting';
import { normalizeGender, isMale, isFemale } from '../../utils/genderUtils';
import { notifyDataChanged } from '../../utils/liveData';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import CustomFieldsRenderer from '../../components/CustomFieldsRenderer';
import useCustomSchema from '../../hooks/useCustomSchema';
import { getMissingRequired, resolveTarget } from '../../utils/customSchema';

// Which admin-defined sections (by built-in tab) show inside each tab of the View/Edit staff modal.
const STAFF_VIEW_TAB_TARGETS = {
  'Personal Details': ['Personal', 'Address'],
  'Personal Info': ['Personal', 'Address'],
  'Personal': ['Personal', 'Address'],
  'Education & Work': ['Educational', 'Professional', 'Employment'],
  'Identity & Banking': ['Government & Identity', 'Banking'],
  'Documents': ['Uploads']
};
// New (unmatched) sections have their own tab with id `section:<id>`
const staffViewTargets = (tab) => STAFF_VIEW_TAB_TARGETS[tab] || (String(tab).startsWith('section:') ? [tab] : []);

export function getStaffStatusBadgeClass(status) {
  const normalized = (status || 'Active').toLowerCase();
  if (normalized === 'active') {
    return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60';
  }
  if (['resigned', 'relieved', 'terminated'].includes(normalized)) {
    return 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60';
  }
  return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700';
}

export function canDeactivateStaff(member, hasEditPermission) {
  if (!hasEditPermission || !member) return false;
  return (member.status || 'Active') === 'Active';
}

export function canReactivateStaff(member, hasEditPermission) {
  if (!hasEditPermission || !member) return false;
  return (member.status || 'Active') === 'Inactive';
}

// Designation follows the assigned role. A designation that is just the name of another role
// (e.g. "Finance Department" left over after the role was changed to "Staffs") is treated as stale.
// A custom designation such as "Senior Maths Teacher" is kept as typed.
const ROLE_NAME_DESIGNATIONS = [
  'Correspondent', 'Principal', 'Vice Principal', 'Subject Wise Head',
  'Class Incharge', 'Staffs', 'Administrative Officer', 'Finance Department',
  'Library', 'Canteen', 'Transport', 'Janitors', 'Hostel', 'Inventory', 'Security'
];

export function resolveDesignation(designation, roleName) {
  const current = String(designation || '').trim();
  if (!current) return roleName;
  if (roleName && current !== roleName && ROLE_NAME_DESIGNATIONS.includes(current)) return roleName;
  return current;
}

export function syncDesignationWithRole(currentDesignation, newRoleName) {
  const current = String(currentDesignation || '').trim();
  if (!current || ROLE_NAME_DESIGNATIONS.includes(current)) return newRoleName;
  return current;
}

export function normalizeStaffMember(s) {
  if (!s) return null;
  const custom = (typeof s.customData === 'object' && s.customData !== null)
    ? s.customData
    : (typeof s.customData === 'string'
      ? (() => { try { return JSON.parse(s.customData); } catch (e) { return {}; } })()
      : {});

  const parseJsonIfString = (val) => {
    if (typeof val === 'string') {
      try {
        const parsed = JSON.parse(val);
        if (typeof parsed === 'object' && parsed !== null) return parsed;
      } catch (e) { }
    }
    return val;
  };

  const qualRaw = s.qualifications ?? custom.qualifications ?? custom.qualification ?? {};
  const qual = typeof qualRaw === 'string' ? parseJsonIfString(qualRaw) : (qualRaw || {});

  const expRaw = s.experience ?? custom.experience ?? custom.previousExperience ?? {};
  const exp = typeof expRaw === 'string' ? parseJsonIfString(expRaw) : (expRaw || {});

  const finRaw = s.financial ?? custom.financial ?? {};
  const fin = typeof finRaw === 'string' ? parseJsonIfString(finRaw) : (finRaw || {});

  const docsRaw = s.documents ?? custom.documents ?? {};
  const docs = typeof docsRaw === 'string' ? parseJsonIfString(docsRaw) : (docsRaw || {});

  const assignRaw = s.assignments ?? custom.assignments ?? {};
  const assign = typeof assignRaw === 'string' ? parseJsonIfString(assignRaw) : (assignRaw || {});

  const firstName = s.firstName || custom.firstName || s.name?.split(' ')[0] || '';
  const lastName = s.lastName || custom.lastName || (s.name?.split(' ').length > 1 ? s.name.split(' ').slice(1).join(' ') : '');
  const fullName = s.name || `${firstName} ${lastName}`.trim();
  const roleName = s.user?.roleAssignments?.[0]?.schoolRole?.name || s.designation || custom.role || 'Staffs';
  const roleNames = s.user?.roleAssignments?.map(ra => ra.schoolRole?.name).filter(Boolean) || (custom.roles || [roleName]);
  const roleId = s.user?.roleAssignments?.[0]?.schoolRoleId || custom.roleId || null;

  // Educational
  const highestQualification =
    (typeof qual === 'string' ? qual : (qual.highestQualification || qual.qualification || qual.highest_qualification)) ||
    (typeof s.qualifications === 'string' ? s.qualifications : (s.highestQualification || s.qualification)) ||
    custom.highestQualification ||
    (typeof custom.qualifications === 'string' ? custom.qualifications : '') ||
    (typeof custom.qualification === 'string' ? custom.qualification : '') ||
    custom.highest_qualification ||
    '';

  const degreeSpecialization =
    (typeof qual === 'object' && qual !== null ? (qual.degreeSpecialization || qual.degree || qual.degree_specialization || qual.specialization) : '') ||
    s.degreeSpecialization ||
    s.degree ||
    custom.degreeSpecialization ||
    custom.degree ||
    custom.degree_specialization ||
    '';

  const universityName =
    (typeof qual === 'object' && qual !== null ? (qual.universityName || qual.university || qual.college || qual.university_name || qual.universityCollege) : '') ||
    s.universityName ||
    s.university ||
    s.college ||
    custom.universityName ||
    custom.university ||
    custom.college ||
    custom.university_name ||
    '';

  const yearOfPassing =
    (typeof qual === 'object' && qual !== null ? (qual.yearOfPassing || qual.passingYear || qual.year_of_passing || qual.graduationYear) : '') ||
    s.yearOfPassing ||
    s.passingYear ||
    s.year_of_passing ||
    custom.yearOfPassing ||
    custom.passingYear ||
    custom.year_of_passing ||
    '';

  const professionalCertifications =
    (typeof qual === 'object' && qual !== null ? (qual.certifications || qual.professionalCertifications || qual.professional_certifications || qual.achievements) : '') ||
    (typeof exp === 'object' && exp !== null ? (exp.certifications || exp.professionalCertifications || exp.achievements) : '') ||
    s.professionalCertifications ||
    s.certifications ||
    s.achievements ||
    custom.professionalCertifications ||
    custom.certifications ||
    custom.achievements ||
    '';

  // Professional Experience
  const rawExperience =
    (typeof exp === 'number' || typeof exp === 'string' ? exp : (exp.previousExperience ?? exp.experienceYears ?? exp.experience_years ?? exp.totalExperience ?? exp.years ?? exp.experience)) ??
    s.previousExperience ??
    s.experienceYears ??
    s.experience_years ??
    (typeof s.experience === 'number' || typeof s.experience === 'string' ? s.experience : undefined) ??
    custom.previousExperience ??
    custom.experienceYears ??
    custom.experience_years ??
    (typeof custom.experience === 'number' || typeof custom.experience === 'string' ? custom.experience : undefined);

  const previousExperience = (rawExperience !== undefined && rawExperience !== null && String(rawExperience).trim() !== '')
    ? String(rawExperience).trim()
    : '0';

  const previousOrganization =
    (typeof exp === 'object' && exp !== null ? (exp.previousOrganization || exp.previousSchool || exp.previous_organization || exp.previous_school || exp.organization || exp.school) : '') ||
    s.previousOrganization ||
    s.previousSchool ||
    custom.previousOrganization ||
    custom.previousSchool ||
    custom.previous_organization ||
    custom.previous_school ||
    '';

  const previousDesignation =
    (typeof exp === 'object' && exp !== null ? (exp.previousDesignation || exp.previous_designation || exp.designation) : '') ||
    s.previousDesignation ||
    custom.previousDesignation ||
    custom.previous_designation ||
    '';

  const subjectSpecialization =
    (typeof exp === 'object' && exp !== null ? (exp.subjectSpecialization || exp.subjectsTaughtPreviously || exp.subjects_taught_previously || exp.subjectsTaught || exp.subjects_taught || exp.subject_specialization) : '') ||
    s.subjectSpecialization ||
    s.subjectsTaughtPreviously ||
    s.subjectsTaught ||
    custom.subjectSpecialization ||
    custom.subjectsTaughtPreviously ||
    custom.subjects_taught_previously ||
    custom.subjectsTaught ||
    custom.subjects_taught ||
    '';

  const subjectsTaughtPreviously =
    (typeof exp === 'object' && exp !== null ? (exp.subjectsTaughtPreviously || exp.subjects_taught_previously || exp.subjectsTaught || exp.subjects_taught || exp.subjectSpecialization || exp.subject_specialization) : '') ||
    s.subjectsTaughtPreviously ||
    s.subjectsTaught ||
    s.subjectSpecialization ||
    custom.subjectsTaughtPreviously ||
    custom.subjects_taught_previously ||
    custom.subjectsTaught ||
    custom.subjects_taught ||
    custom.subjectSpecialization ||
    '';

  const gradesClassesHandled =
    (typeof exp === 'object' && exp !== null ? (exp.gradesClassesHandled || exp.grades_classes_handled || exp.classesHandled) : '') ||
    s.gradesClassesHandled ||
    custom.gradesClassesHandled ||
    custom.grades_classes_handled ||
    '';

  const achievements =
    (typeof exp === 'object' && exp !== null ? (exp.achievements || exp.awards) : '') ||
    (typeof qual === 'object' && qual !== null ? (qual.achievements || qual.awards || qual.certifications) : '') ||
    s.achievements ||
    custom.achievements ||
    '';

  return {
    ...s,
    id: s.id,
    name: fullName,
    firstName,
    lastName,
    email: s.email || s.user?.email || '',
    mobileNumber: s.phone || custom.mobileNumber || '',
    phone: s.phone || custom.mobileNumber || '',
    staffId: s.employeeId || custom.staffId || '',
    employeeId: s.employeeId || custom.staffId || '',
    staff_type: s.staffType || 'teaching',
    staffType: s.staffType || 'teaching',
    status: s.status || 'Active',
    isRegistered: Boolean(s.isRegistered || s.user?.isRegistered || (s.user?.passwordHash && !s.user.passwordHash.startsWith('!'))),
    assignedClassObj: s.assignedClass || (typeof s.assignedClassId === 'object' ? s.assignedClassId : null),
    assignedClass: s.assignedClass || (typeof s.assignedClassId === 'object' ? s.assignedClassId : null),
    assignedClassId: s.assignments?.assignedClassId || (typeof s.assignedClassId === 'object' ? s.assignedClassId?.id : (s.assignedClassId || s.assignedClass?.id || null)),
    assignedSectionIds: Array.isArray(s.assignedSectionIds)
      ? s.assignedSectionIds
      : (Array.isArray(s.assignments?.assignedSectionIds)
        ? s.assignments.assignedSectionIds
        : (Array.isArray(assign.assignedSectionIds)
          ? assign.assignedSectionIds
          : (Array.isArray(s.headedSections)
            ? s.headedSections.map(hs => hs.id).filter(Boolean)
            : []))),
    headedSections: Array.isArray(s.headedSections) ? s.headedSections : [],
    subjectClassIds: Array.isArray(s.assignments?.subjectClassIds)
      ? s.assignments.subjectClassIds
      : (Array.isArray(assign.subjectClassIds)
        ? assign.subjectClassIds
        : (Array.isArray(custom.subjectClassIds)
          ? custom.subjectClassIds
          : (Array.isArray(s.subjectClassIds) ? s.subjectClassIds : []))),
    assignedSubjectIds: Array.isArray(s.assignments?.assignedSubjectIds)
      ? s.assignments.assignedSubjectIds
      : (Array.isArray(assign.assignedSubjectIds)
        ? assign.assignedSubjectIds
        : (Array.isArray(custom.assignedSubjectIds)
          ? custom.assignedSubjectIds
          : (Array.isArray(s.assignedSubjectIds) ? s.assignedSubjectIds : []))),
    assignments: {
      assignedClassId: s.assignments?.assignedClassId || (typeof s.assignedClassId === 'object' ? s.assignedClassId?.id : (s.assignedClassId || s.assignedClass?.id || null)),
      assignedSectionIds: Array.isArray(s.assignments?.assignedSectionIds)
        ? s.assignments.assignedSectionIds
        : (Array.isArray(assign.assignedSectionIds)
          ? assign.assignedSectionIds
          : (Array.isArray(s.assignedSectionIds) ? s.assignedSectionIds : [])),
      subjectClassIds: Array.isArray(s.assignments?.subjectClassIds)
        ? s.assignments.subjectClassIds
        : (Array.isArray(assign.subjectClassIds)
          ? assign.subjectClassIds
          : (Array.isArray(custom.subjectClassIds)
            ? custom.subjectClassIds
            : (Array.isArray(s.subjectClassIds) ? s.subjectClassIds : []))),
      assignedSubjectIds: Array.isArray(s.assignments?.assignedSubjectIds)
        ? s.assignments.assignedSubjectIds
        : (Array.isArray(assign.assignedSubjectIds)
          ? assign.assignedSubjectIds
          : (Array.isArray(custom.assignedSubjectIds)
            ? custom.assignedSubjectIds
            : (Array.isArray(s.assignedSubjectIds) ? s.assignedSubjectIds : [])))
    },
    role: roleName,
    roles: roleNames.length > 0 ? roleNames : ['Staffs'],
    roleId,
    designation: resolveDesignation(s.designation, roleName),
    dob: s.dob || custom.dob || '',
    gender: s.gender || custom.gender || 'Male',
    bloodGroup: s.bloodGroup || custom.bloodGroup || '',
    maritalStatus: s.maritalStatus || custom.maritalStatus || 'Single',
    nationality: s.nationality || custom.nationality || '',
    residentialAddress: s.residentialAddress || s.address || custom.residentialAddress || custom.address || '',
    address: s.residentialAddress || s.address || custom.residentialAddress || custom.address || '',
    emergencyContact: s.emergencyContact || custom.emergencyContact || '',
    fatherName: s.fatherGuardianName || custom.fatherName || custom.fatherGuardianName || '',
    fatherGuardianName: s.fatherGuardianName || custom.fatherName || custom.fatherGuardianName || '',
    languagesKnown: s.languagesKnown || custom.languagesKnown || '',
    // Educational
    highestQualification,
    qualification: highestQualification,
    degreeSpecialization,
    degree: degreeSpecialization,
    universityName,
    university: universityName,
    yearOfPassing,
    professionalCertifications,
    // Professional
    previousExperience,
    experience: previousExperience,
    experienceYears: previousExperience,
    previousOrganization,
    previousSchool: previousOrganization,
    previousDesignation,
    subjectSpecialization,
    subjectsTaughtPreviously,
    gradesClassesHandled,
    achievements,
    // Financial
    panNumber: fin.panNumber || custom.panNumber || '',
    pfNumber: fin.pfNumber || custom.pfNumber || '',
    esicNumber: fin.esicNumber || custom.esicNumber || '',
    uanNumber: fin.uanNumber || custom.uanNumber || '',
    taxIdDetails: fin.taxIdDetails || custom.taxIdDetails || '',
    bankName: fin.bankName || custom.bankName || '',
    bankAccountNumber: fin.bankAccountNumber || custom.bankAccountNumber || '',
    branchName: fin.branchName || custom.branchName || '',
    ifscCode: fin.ifscCode || custom.ifscCode || '',
    // Govt
    aadharNumber: fin.aadharNumber || custom.aadharNumber || custom.aadhaarNumber || '',
    govtIdType: fin.govtIdType || custom.govtIdType || '',
    govtIdNumber: fin.govtIdNumber || custom.govtIdNumber || '',
    // Documents
    photoUrl: s.photoUrl || docs.photoUrl || custom.photoUrl || null,
    academicCertificates: docs.academicCertificates || custom.academicCertificates || [],
    markSheets: docs.markSheets || custom.markSheets || [],
    experienceCertificates: docs.experienceCertificates || custom.experienceCertificates || [],
    relievingLetter: docs.relievingLetter || custom.relievingLetter || [],
    resume: docs.resume || custom.resume || [],
    referenceLetters: docs.referenceLetters || custom.referenceLetters || [],
    govtIdDocument: docs.govtIdDocument || custom.govtIdDocument || [],
    salarySlips: docs.salarySlips || custom.salarySlips || [],
    customData: s.customData || custom,
    // Academic-Year Scope & Exit Lifecycle fields
    academicYearId: s.academicYearId || null,
    academicYearLabel: s.academicYearLabel || null,
    rosterStatus: s.rosterStatus || null,
    yearRoster: s.yearRoster || null,
    yearAssignments: s.yearAssignments || null,
    suggestedAssignments: s.suggestedAssignments || null,
    isExitedForYear: Boolean(s.isExitedForYear),
    exitBlockReason: s.exitBlockReason || null,
    employmentEndDate: s.employmentEndDate || '',
    exitReason: s.exitReason || '',
    exitNotes: s.exitNotes || ''
  };
}

/**
 * Safely hydrates selectedSubjectIds from historical staff profile data.
 * If authoritative subjects are loaded for current tenant, eliminates any stale/orphaned IDs.
 * If subjects are still loading or errored, preserves raw selections without premature erasure.
 *
 * @param {Object} staffMember - Staff profile object
 * @param {Array<Object>} authoritativeSubjects - Current active tenant subjects list
 * @param {boolean} isAuthoritative - Whether subjects list is authoritatively loaded for current tenant
 * @returns {Array<string>} Deduplicated array of valid subject IDs
 */
export function hydrateSelectedSubjectIds(staffMember, authoritativeSubjects = [], isAuthoritative = false) {
  let rawSubjectIds = [];
  if (Array.isArray(staffMember?.assignedSubjectIds)) {
    rawSubjectIds = staffMember.assignedSubjectIds;
  } else if (Array.isArray(staffMember?.assignments?.assignedSubjectIds)) {
    rawSubjectIds = staffMember.assignments.assignedSubjectIds;
  } else if (Array.isArray(staffMember?.customData?.assignments?.assignedSubjectIds)) {
    rawSubjectIds = staffMember.customData.assignments.assignedSubjectIds;
  }

  if (isAuthoritative && Array.isArray(authoritativeSubjects)) {
    const validSubjectIdSet = new Set(authoritativeSubjects.map(s => s.id));
    return Array.from(new Set(rawSubjectIds.filter(id => validSubjectIdSet.has(id))));
  }
  return Array.from(new Set(rawSubjectIds));
}

/**
 * Sanitizes the assignment payload immediately before dispatching to the backend.
 * Ensures only authoritative current-tenant subject IDs and deduplicated class IDs are submitted.
 *
 * @param {Array<string>} selectedSubjectIds - Selected subject IDs
 * @param {Array<Object>} authoritativeSubjects - Canonical subject list for active tenant
 * @param {Array<string>} selectedSubjectClassIds - Selected subject class IDs
 * @param {string|null} selectedClassId - Selected class teacher class ID
 * @returns {Object} Sanitized assignment payload
 */
export function sanitizeAssignmentPayload(selectedSubjectIds = [], authoritativeSubjects = [], selectedSubjectClassIds = [], selectedClassOrSectionIds = null) {
  const validSubjectIdSet = new Set((authoritativeSubjects || []).map(s => s.id));
  const sanitizedSubjectIds = Array.from(
    new Set((selectedSubjectIds || []).filter(id => validSubjectIdSet.has(id)))
  );
  const sanitizedSubjectClassIds = Array.from(new Set(selectedSubjectClassIds || []));

  if (Array.isArray(selectedClassOrSectionIds)) {
    const sanitizedSectionIds = Array.from(new Set(selectedClassOrSectionIds.filter(Boolean)));
    return {
      assignedClassId: sanitizedSectionIds[0] || null,
      assignedSectionIds: sanitizedSectionIds,
      assignedSubjectIds: sanitizedSubjectIds,
      subjectClassIds: sanitizedSubjectClassIds
    };
  }

  return {
    assignedClassId: selectedClassOrSectionIds || null,
    assignedSubjectIds: sanitizedSubjectIds,
    subjectClassIds: sanitizedSubjectClassIds
  };
}

export function normalizeSubjectUnitIds(ids = [], classes = []) {
  const out = new Set();
  for (const id of ids || []) {
    const cls = classes.find(c => c.id === id);
    if (cls && Array.isArray(cls.sections) && cls.sections.length > 0) {
      cls.sections.forEach(s => out.add(s.id));
    } else {
      out.add(id);
    }
  }
  return Array.from(out);
}

/**
 * Class-incharge helpers (Staff Directory "Class Incharge" -> class filter).
 *
 * Source of truth: Section.classTeacherId (one class teacher per SECTION) returned by the
 * classes API. For classes that have no sections the class-level classTeacherId is used.
 * Fallback: the staff directory assignment (assignedClassId = section id or class id) for
 * staff that do not appear in any section/class teacher slot.
 *
 * @returns {Map<string, Set<string>>} staffId -> set of CLASS ids the staff is incharge of
 */
export function buildClassInchargeIndex(classes = []) {
  const index = new Map();
  const add = (staffId, classId) => {
    if (!staffId || !classId) return;
    if (!index.has(staffId)) index.set(staffId, new Set());
    index.get(staffId).add(classId);
  };
  (classes || []).forEach(c => {
    const sections = Array.isArray(c.sections) ? c.sections : [];
    if (sections.length > 0) {
      sections.forEach(sec => {
        if (sec && typeof sec === 'object') add(sec.classTeacherId || sec.classTeacher?.id, c.id);
      });
    } else {
      add(c.classTeacherId || c.classTeacher?.id, c.id);
    }
  });
  return index;
}

/**
 * True when `member` is the class incharge (class teacher) of any section of `classId`.
 */
export function isClassInchargeOf(member, classId, classes = [], inchargeIndex = null) {
  if (!member || !classId) return false;
  const index = inchargeIndex || buildClassInchargeIndex(classes);
  if (index.has(member.id)) return index.get(member.id).has(classId);

  // Fallback: directory assignment (section id, or class id for section-less classes)
  const assigned = member.assignedClassId || member.assignments?.assignedClassId;
  if (!assigned) return false;
  const cls = (classes || []).find(c => c.id === classId);
  if (!cls) return false;
  if (cls.id === assigned) return true;
  return Array.isArray(cls.sections) && cls.sections.some(sec => sec && sec.id === assigned);
}

/**
 * True when `member` is incharge of at least one class/section.
 */
export function isAnyClassIncharge(member, classes = [], inchargeIndex = null) {
  if (!member) return false;
  const index = inchargeIndex || buildClassInchargeIndex(classes);
  return index.has(member.id);
}

/**
 * Removes redundant class-level units (e.g. "XI") when section-level units
 * for that same class (e.g. "XI - A") are also present.
 */
export function filterSectionOverriddenClassUnits(units = []) {
  const list = Array.isArray(units) ? units : [];
  const sectionClassIds = new Set(
    list
      .filter((u) => u && (u.type === 'SECTION' || Boolean(u.sectionId)) && u.classId)
      .map((u) => u.classId)
  );
  if (sectionClassIds.size === 0) return list;
  return list.filter((u) => !((u?.type === 'CLASS' || !u?.sectionId) && sectionClassIds.has(u?.classId)));
}

export default function StaffAssignment() {
  const { userProfile } = useAuth();
  const { selected: selectedYear } = useAcademicYear();
  const schoolId = userProfile?.schoolId;
  const { canCreate, canEdit, canDelete } = usePermissions();
  const hasCreatePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canCreate('staff');
  const hasEditPermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canEdit('staff');
  const hasDeletePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canDelete('staff');

  const [yearSetup, setYearSetup] = useState(null);
  const [setupAcademicYear, setSetupAcademicYear] = useState(null);
  const [suggestPrevAssign, setSuggestPrevAssign] = useState(false);
  const [busySetupAction, setBusySetupAction] = useState('');

  const isReadOnly = Boolean(yearSetup?.isReadOnly || selectedYear?.status === 'CLOSED');
  const isCurrentYear = Boolean((setupAcademicYear || selectedYear)?.isCurrent ?? true);
  const effectiveCanCreate = hasCreatePermission && !isReadOnly;
  const effectiveCanEdit = hasEditPermission && !isReadOnly;
  const effectiveCanDelete = hasDeletePermission && !isReadOnly;

  const [staff, setStaff] = useState([]);
  const [classes, setClasses] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [subjectsLoaded, setSubjectsLoaded] = useState(false);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [subjectsError, setSubjectsError] = useState(null);
  const [activeTenantId, setActiveTenantId] = useState(null);
  const latestTenantIdRef = useRef(schoolId);
  const [rolesList, setRolesList] = useState([]);
  const [schoolName, setSchoolName] = useState(userProfile?.schoolName || 'School');
  const [loading, setLoading] = useState(true);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [genderFilter, setGenderFilter] = useState('all');

  // Assignment Modal State
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [selectedStaff, setSelectedStaff] = useState(null);
  const [selectedSectionIds, setSelectedSectionIds] = useState([]);
  const [selectedSubjectClassIds, setSelectedSubjectClassIds] = useState([]);
  const [selectedSubjectIds, setSelectedSubjectIds] = useState([]);
  const [saving, setSaving] = useState(false);

  // Upload Modal State
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [selectedStaffForUpload, setSelectedStaffForUpload] = useState(null);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploading, setUploading] = useState(false);

  const [confirmDeleteState, setConfirmDeleteState] = useState({ isOpen: false, id: null, name: '' });
  const [confirmStatusModalState, setConfirmStatusModalState] = useState({
    isOpen: false,
    id: null,
    name: '',
    targetStatus: 'Inactive'
  });
  const [deleteConflictState, setDeleteConflictState] = useState({
    isOpen: false,
    id: null,
    name: '',
    isAlreadyInactive: false,
    reason: ''
  });
  const [allRoles, setAllRoles] = useState([
    'Correspondent', 'Principal', 'Vice Principal', 'Subject Wise Head',
    'Class Incharge', 'Staffs', 'Administrative Officer', 'Finance Department',
    'Library', 'Canteen', 'Transport', 'Janitors', 'Hostel', 'Inventory', 'Security'
  ]);

  // Export State
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFileName, setExportFileName] = useState('');
  const [selectedFields, setSelectedFields] = useState({
    name: true,
    email: true,
    role: true,
    assignedClass: true,
    subjectClasses: true,
    mobile: true,
    qualification: true
  });

  const handleFieldToggle = (field) => {
    setSelectedFields(prev => ({
      ...prev,
      [field]: !prev[field]
    }));
  };

  const handleUpdateStaffStatus = async (staffId, targetStatus) => {
    try {
      await updateStaff(staffId, { status: targetStatus });
      toast.success(`Staff member ${targetStatus === 'Inactive' ? 'deactivated' : 'reactivated'} successfully!`);
      setConfirmStatusModalState({ isOpen: false, id: null, name: '', targetStatus: 'Inactive' });
      setDeleteConflictState({ isOpen: false, id: null, name: '', isAlreadyInactive: false, reason: '' });
      notifyDataChanged('staff');
      await fetchStaffData();
    } catch (error) {
      console.error(`Error updating staff status to ${targetStatus}:`, error);
      toast.error(error.message || `Failed to ${targetStatus.toLowerCase()} staff member.`);
    }
  };

  const handleDeleteStaff = async (staffId) => {
    try {
      await deleteStaff(staffId);
      toast.success(isCurrentYear ? "Staff member deleted successfully!" : `Staff member removed from ${(setupAcademicYear || selectedYear)?.label || 'this year'} roster.`);
      setConfirmDeleteState({ isOpen: false, id: null, name: '' });
      notifyDataChanged('staff');
      await fetchStaffData();
    } catch (error) {
      console.error("Error deleting staff member:", error);
      const isConflict = error.status === 409 ||
        error.message?.includes('409') ||
        error.message?.toLowerCase().includes('cannot delete') ||
        error.message?.toLowerCase().includes('deactivate');

      if (!isCurrentYear) {
        // Upcoming year: show the real reason (e.g. mark Not Continuing first / remove assignments first)
        setConfirmDeleteState({ isOpen: false, id: null, name: '' });
        toast.error(error.message || "Failed to remove staff member from this year.");
      } else if (isConflict) {
        const targetMember = staff.find(s => s.id === staffId);
        const targetName = targetMember?.name || confirmDeleteState.name || 'this staff member';
        const isAlreadyInactive = (targetMember?.status || 'Active') === 'Inactive';
        setConfirmDeleteState({ isOpen: false, id: null, name: '' });
        setDeleteConflictState({
          isOpen: true,
          id: staffId,
          name: targetName,
          isAlreadyInactive,
          reason: error.message || "Cannot delete staff member with existing historical activity. Please deactivate the account instead."
        });
      } else {
        toast.error(error.message || "Failed to delete staff member.");
      }
    }
  };

  // Add Staff Modal State
  const initialStaffFormState = {
    staffId: '',
    firstName: '',
    lastName: '',
    dob: '',
    gender: 'Male',
    nationality: '',
    maritalStatus: 'Single',
    bloodGroup: '',
    aadharNumber: '',
    languagesKnown: '',
    mobileNumber: '',
    email: '',
    residentialAddress: '',
    emergencyContact: '',
    fatherGuardianName: '',
    role: 'Staffs',
    assignedClassId: '',
    assignedSectionIds: [],
    staff_type: 'teaching',
    status: 'Active',

    // Educational Information
    highestQualification: '',
    degreeSpecialization: '',
    universityName: '',
    yearOfPassing: '',

    // Professional Information
    previousExperience: '0',
    previousOrganization: '',
    previousDesignation: '',
    subjectSpecialization: '',
    subjectsTaughtPreviously: '',
    gradesClassesHandled: '',
    professionalCertifications: '',
    achievements: '',

    // Government & Identity
    govtIdType: 'Aadhaar',
    govtIdNumber: '',
    panNumber: '',
    taxIdDetails: '',

    // Employment Details
    pfNumber: '',
    esicNumber: '',
    uanNumber: '',

    // Banking Information
    bankAccountNumber: '',
    bankName: '',
    branchName: '',
    ifscCode: '',

    // Documents (URLs)
    photoUrl: '',
    academicCertificates: [],
    markSheets: [],
    experienceCertificates: [],
    relievingLetter: [],
    resume: [],
    referenceLetters: [],
    govtIdDocument: [],
    salarySlips: [],

    // Custom Data
    customData: {}
  };

  const [addStaffModalOpen, setAddStaffModalOpen] = useState(false);
  const [newStaff, setNewStaff] = useState(initialStaffFormState);
  const [addingStaff, setAddingStaff] = useState(false);
  const [addStaffActiveTab, setAddStaffActiveTab] = useState('Personal');
  // Admin-defined extra sections/fields (Custom Modules > Form Schema Builder > Staff Directory).
  // Built-in default fields are stripped, so only newly added ones appear here.
  const { sections: staffCustomSections, unmatchedSections: staffUnmatched } = useCustomSchema('staff');
  const addStaffTabs = [
    { id: 'Personal', label: 'Personal', icon: User },
    { id: 'Educational', label: 'Educational', icon: GraduationCap },
    { id: 'Professional', label: 'Professional', icon: Briefcase },
    { id: 'Government & Identity', label: 'Government & Identity', icon: FileText },
    { id: 'Employment', label: 'Employment', icon: Building2 },
    { id: 'Banking', label: 'Banking', icon: CreditCard },
    ...staffUnmatched.map(sec => ({ id: `section:${sec.id}`, label: sec.title || 'Custom', icon: SettingsIcon })),
    { id: 'Uploads', label: 'Uploads', icon: UploadCloud }
  ];
  const [addStaffErrors, setAddStaffErrors] = useState({});
  const [addStaffFiles, setAddStaffFiles] = useState({
    photo: null,
    academicCertificates: [],
    markSheets: [],
    experienceCertificates: [],
    relievingLetter: [],
    resume: [],
    referenceLetters: [],
    govtIdDocument: [],
    salarySlips: []
  });

  // View Modal State
  const [viewStaffModalOpen, setViewStaffModalOpen] = useState(false);
  const [selectedStaffToView, setSelectedStaffToView] = useState(null);
  const [isStaffEditMode, setIsStaffEditMode] = useState(false);
  const [editStaffData, setEditStaffData] = useState(null);
  const [editStaffErrors, setEditStaffErrors] = useState({});
  const [savingStaffEdit, setSavingStaffEdit] = useState(false);
  const [editStaffDocFiles, setEditStaffDocFiles] = useState({});

  // Filters & Pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [staffTypeFilter, setStaffTypeFilter] = useState('all');
  const [classFilter, setClassFilter] = useState('all'); // class id, only used with the "Class Incharge" role
  const [isFilterDropdownOpen, setIsFilterDropdownOpen] = useState(false);
  const filterDropdownRef = useRef(null);
  const activeTabRef = useRef(null);

  useEffect(() => {
    if (activeTabRef.current) {
      activeTabRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'center'
      });
    }
  }, [addStaffActiveTab]);

  // Reset state on school tenant switch and track latest active tenant
  useEffect(() => {
    latestTenantIdRef.current = schoolId;
    setSubjects([]);
    setSubjectsLoaded(false);
    setSubjectsLoading(false);
    setSubjectsError(null);
    setActiveTenantId(null);
    setSelectedStaff(null);
    setSelectedSectionIds([]);
    setSelectedSubjectClassIds([]);
    setSelectedSubjectIds([]);
    setAssignModalOpen(false);
    setClassFilter('all');
  }, [schoolId]);

  const lastYearEffectAtRef = useRef(0);

  const fetchStaffData = useCallback(async (opts = {}) => {
    const currentFetchTenantId = schoolId;
    if (!opts?.silent) {
      setLoading(true);
    }
    setSubjectsLoading(true);
    setSubjectsError(null);

    try {
      const [staffRes, classesRes, subjectsRes, rolesRes, yearSetupRes] = await Promise.all([
        listStaff({ limit: 100, ...(suggestPrevAssign ? { suggestPreviousAssignments: true } : {}) }),
        listClasses({ limit: 100 }),
        listSubjects({ limit: 100 }).then(res => ({ ok: true, res })).catch(err => ({ ok: false, err })),
        listRoles().catch(() => ({ data: [] })),
        getStaffYearSetup().catch(() => null)
      ]);

      // Late response check: Discard if active tenant switched during fetch
      if (currentFetchTenantId !== latestTenantIdRef.current) {
        return;
      }

      const rawStaff = Array.isArray(staffRes?.data) ? staffRes.data : (staffRes?.data?.data || []);
      const normalizedStaff = rawStaff.map(normalizeStaffMember);
      setStaff(normalizedStaff);

      const setupPayload = yearSetupRes?.data || null;
      setYearSetup(setupPayload?.setup || null);
      setSetupAcademicYear(setupPayload?.academicYear || selectedYear || null);

      const rawClasses = Array.isArray(classesRes?.data) ? classesRes.data : (classesRes?.data?.classes || classesRes?.data?.data || []);
      setClasses(sortClassesAscending(rawClasses));

      if (subjectsRes.ok) {
        const rawSubjects = Array.isArray(subjectsRes.res?.data)
          ? subjectsRes.res.data
          : (subjectsRes.res?.data?.subjects || subjectsRes.res?.data?.data || []);
        setSubjects(rawSubjects);
        setSubjectsLoaded(true);
        setSubjectsError(null);
        setActiveTenantId(currentFetchTenantId);
      } else {
        console.error("Error loading subjects:", subjectsRes.err);
        setSubjects([]);
        setSubjectsLoaded(false);
        setSubjectsError(subjectsRes.err?.message || "Failed to load subjects.");
        setActiveTenantId(null);
      }

      const rawRoles = Array.isArray(rolesRes?.data) ? rolesRes.data : [];
      setRolesList(rawRoles);
      if (rawRoles.length > 0) {
        const roleNames = rawRoles.map(r => r.name).filter(Boolean);
        setAllRoles(prev => {
          const combined = new Set([...prev, ...roleNames]);
          return Array.from(combined);
        });
      }
    } catch (err) {
      console.error("Error loading staff data:", err);
      if (!opts?.silent) {
        toast.error(err.message || "Failed to load staff management data.");
      }
    } finally {
      if (currentFetchTenantId === latestTenantIdRef.current) {
        if (!opts?.silent) {
          setLoading(false);
        }
        setSubjectsLoading(false);
      }
    }
  }, [schoolId, selectedYear, suggestPrevAssign]);

  useEffect(() => {
    lastYearEffectAtRef.current = Date.now();
    setStaff([]);
    setYearSetup(null);
    setAssignModalOpen(false);
    setClassFilter('all');
    setCurrentPage(1);
    fetchStaffData();
  }, [schoolId, selectedYear?.id, fetchStaffData]);

  const handleLiveStaffRefresh = useCallback(() => {
    if (Date.now() - lastYearEffectAtRef.current < 500) return;
    fetchStaffData({ silent: true });
  }, [fetchStaffData]);

  useLiveDataRefresh(handleLiveStaffRefresh, [handleLiveStaffRefresh], ['staff', 'classes', 'subjects', 'academic_years']);

  const handlePrepareStaffRoster = async (payload) => {
    try {
      setBusySetupAction('prepare');
      const res = await prepareStaffRoster({ ...payload, suggestPreviousAssignments: suggestPrevAssign });
      toast.success(`Prepared ${res?.data?.preparedCount || 0} staff roster record(s)`);
      notifyDataChanged('staff');
      await fetchStaffData();
    } catch (err) {
      toast.error(err?.message || 'Failed to prepare staff roster');
    } finally {
      setBusySetupAction('');
    }
  };

  const handleBulkRosterDecision = async ({ staffIds, rosterStatus }) => {
    try {
      setBusySetupAction('bulk');
      const res = await bulkUpdateStaffRoster({ staffIds, rosterStatus });
      toast.success(`Updated ${res?.data?.updatedCount || staffIds.length} staff member(s)`);
      notifyDataChanged('staff');
      await fetchStaffData();
    } catch (err) {
      toast.error(err?.message || 'Failed to update staff roster decision');
    } finally {
      setBusySetupAction('');
    }
  };

  const handleSingleRosterDecision = async (staffId, rosterStatus) => {
    try {
      setBusySetupAction('bulk');
      await updateStaffYearRoster(staffId, { rosterStatus });
      toast.success('Staff year status updated');
      notifyDataChanged('staff');
      await fetchStaffData();
    } catch (err) {
      toast.error(err?.message || 'Failed to update staff year status');
    } finally {
      setBusySetupAction('');
    }
  };

  const handleCompleteStaffPreparation = async () => {
    try {
      setBusySetupAction('complete');
      await completeStaffYearSetup();
      toast.success('Staff preparation marked completed');
      notifyDataChanged('staff');
      await fetchStaffData();
    } catch (err) {
      toast.error(err?.message || 'Cannot complete staff preparation yet');
    } finally {
      setBusySetupAction('');
    }
  };

  // Flatten hierarchical Class -> Section models for individual section selection in modals
  const flattenedClasses = useMemo(() => {
    const list = [];
    (classes || []).forEach(c => {
      if (Array.isArray(c.sections) && c.sections.length > 0) {
        c.sections.forEach(sec => {
          const secName = typeof sec === 'object' ? (sec.name || '').trim() : String(sec).trim();
          const cleanSecName = secName ? (secName.toLowerCase().startsWith('section') ? secName : `Section ${secName}`) : '';
          const classBaseName = (c.name || '').trim();
          const displayName = cleanSecName ? (classBaseName.toLowerCase().includes(secName.toLowerCase()) ? classBaseName : `${classBaseName} - ${cleanSecName}`) : classBaseName;
          const secId = typeof sec === 'object' && sec.id ? sec.id : null;
          list.push({
            id: secId || (c.sections.length === 1 ? c.id : `${c.id}_${secName}`),
            classId: c.id,
            sectionId: secId,
            name: c.name,
            section: secName,
            displayName,
            rawClass: c
          });
        });
      } else {
        const secName = (c.section || '').trim();
        const cleanSecName = secName ? (secName.toLowerCase().startsWith('section') ? secName : `Section ${secName}`) : '';
        const classBaseName = (c.name || '').trim();
        const displayName = cleanSecName ? (classBaseName.toLowerCase().includes(secName.toLowerCase()) ? classBaseName : `${classBaseName} - ${cleanSecName}`) : classBaseName;
        list.push({
          id: c.id,
          classId: c.id,
          sectionId: null,
          name: c.name,
          section: secName,
          displayName,
          rawClass: c
        });
      }
    });
    return list;
  }, [classes]);

  // Click outside to close filter dropdown
  useEffect(() => {
    function handleClickOutside(event) {
      if (filterDropdownRef.current && !filterDropdownRef.current.contains(event.target)) {
        setIsFilterDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const closeAssignModal = () => {
    setAssignModalOpen(false);
    setSelectedStaff(null);
    setSelectedSectionIds([]);
    setSelectedSubjectClassIds([]);
    setSelectedSubjectIds([]);
  };

  const openAssignModal = (staffMember) => {
    setSelectedStaff(staffMember);
    const initialSectionIds = Array.isArray(staffMember.assignedSectionIds) && staffMember.assignedSectionIds.length > 0
      ? staffMember.assignedSectionIds
      : (Array.isArray(staffMember.assignments?.assignedSectionIds) && staffMember.assignments.assignedSectionIds.length > 0
        ? staffMember.assignments.assignedSectionIds
        : (Array.isArray(staffMember.headedSections) && staffMember.headedSections.length > 0
          ? staffMember.headedSections.map(s => s.id).filter(Boolean)
          : (staffMember.assignedClassId || staffMember.assignments?.assignedClassId
            ? [staffMember.assignedClassId || staffMember.assignments?.assignedClassId]
            : [])));
    // Drop stale ids of deleted classes/sections so saving does not fail on them
    const isKnownUnit = (id) => !classes?.length || classes.some(c => c.id === id || c.sections?.some(sec => sec.id === id));
    setSelectedSectionIds(Array.from(new Set(initialSectionIds.filter(id => id && isKnownUnit(id)))));

    const rawIds = Array.isArray(staffMember.subjectClassIds)
      ? staffMember.subjectClassIds
      : (staffMember.assignments?.subjectClassIds || []);
    setSelectedSubjectClassIds(normalizeSubjectUnitIds(rawIds, classes));

    const isAuthoritative = subjectsLoaded && !subjectsError && activeTenantId === schoolId;
    const sanitizedSubjectIds = hydrateSelectedSubjectIds(staffMember, subjects, isAuthoritative);
    setSelectedSubjectIds(sanitizedSubjectIds);

    setAssignModalOpen(true);
  };

  // Reconcile selected subjects once authoritative subject list finishes loading while modal is open
  useEffect(() => {
    if (assignModalOpen && selectedStaff && subjectsLoaded && !subjectsError && activeTenantId === schoolId) {
      setSelectedSubjectIds(prev => {
        const sanitized = hydrateSelectedSubjectIds({ assignedSubjectIds: prev }, subjects, true);
        if (sanitized.length === prev.length && sanitized.every((id, idx) => id === prev[idx])) {
          return prev;
        }
        return sanitized;
      });
    }
  }, [assignModalOpen, selectedStaff, subjectsLoaded, subjectsError, activeTenantId, schoolId, subjects]);

  const handleAssign = async () => {
    if (!subjectsLoaded || Boolean(subjectsError) || activeTenantId !== schoolId) {
      toast.error("Subject list is still loading or unavailable for the current institution. Please wait or refresh the page.");
      return;
    }

    setSaving(true);
    try {
      const payload = sanitizeAssignmentPayload(
        selectedSubjectIds,
        subjects,
        selectedSubjectClassIds,
        selectedSectionIds
      );

      await assignStaff(selectedStaff.id, payload);

      closeAssignModal();
      toast.success("Assignments updated successfully.");
      await fetchStaffData();
    } catch (error) {
      console.error("Error updating assignment:", error, { status: error?.status, code: error?.code, details: error?.details });
      const msg = error?.details
        ? `Validation failed: ${Array.isArray(error.details) ? error.details.map(d => d.message).join(', ') : JSON.stringify(error.details)}`
        : (error.message || "Failed to assign classes/subjects.");
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleUpload = async () => {
    if (!uploadFile) return;
    setUploading(true);
    setUploadModalOpen(false);

    const loadingToastId = toast.loading("Processing bulk import...");
    try {
      const reader = new FileReader();
      reader.onload = async (evt) => {
        try {
          const bstr = evt.target.result;
          const wb = XLSX.read(bstr, { type: 'binary' });
          const wsname = wb.SheetNames[0];
          const ws = wb.Sheets[wsname];
          const rawData = XLSX.utils.sheet_to_json(ws, { defval: '' });

          if (rawData.length === 0) {
            toast.error('The file appears to be empty or has no data rows.', { id: loadingToastId });
            setUploading(false);
            return;
          }

          const getField = (row, ...aliases) => {
            const normalizedRow = {};
            Object.keys(row).forEach(k => {
              normalizedRow[k.trim().toLowerCase().replace(/\s+/g, ' ')] = row[k];
            });
            for (const alias of aliases) {
              const val = normalizedRow[alias.trim().toLowerCase().replace(/\s+/g, ' ')];
              if (val !== undefined && String(val).trim() !== '') return String(val).trim();
            }
            return '';
          };

          const romanToArabicMap = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10', xi: '11', xii: '12' };
          const arabicToRomanMap = { '1': 'i', '2': 'ii', '3': 'iii', '4': 'iv', '5': 'v', '6': 'vi', '7': 'vii', '8': 'viii', '9': 'ix', '10': 'x', '11': 'xi', '12': 'xii' };

          const normalizeStr = (str) => {
            if (!str) return '';
            return String(str).trim().toLowerCase().replace(/\s+/g, ' ');
          };

          const findClassByName = (classNameStr) => {
            if (!classNameStr) return null;
            const rawClean = normalizeStr(classNameStr);
            if (!rawClean || rawClean === 'unassigned' || rawClean === 'none' || rawClean === 'n/a' || rawClean === '-') return null;

            const cleanVariations = new Set([rawClean]);

            const matchRoman = rawClean.match(/^([a-z]+)(\s*[-–—]?\s*)(.*)$/);
            if (matchRoman && romanToArabicMap[matchRoman[1]]) {
              const arb = romanToArabicMap[matchRoman[1]];
              const rest = matchRoman[3];
              if (rest) {
                cleanVariations.add(`${arb} - ${rest}`);
                cleanVariations.add(`${arb} ${rest}`);
                cleanVariations.add(`${arb}${rest}`);
                cleanVariations.add(`${arb}-${rest}`);
              } else {
                cleanVariations.add(arb);
              }
            }
            const matchArabic = rawClean.match(/^(\d+)(\s*[-–—]?\s*)(.*)$/);
            if (matchArabic && arabicToRomanMap[matchArabic[1]]) {
              const rom = arabicToRomanMap[matchArabic[1]];
              const rest = matchArabic[3];
              if (rest) {
                cleanVariations.add(`${rom} - ${rest}`);
                cleanVariations.add(`${rom} ${rest}`);
                cleanVariations.add(`${rom}${rest}`);
                cleanVariations.add(`${rom}-${rest}`);
              } else {
                cleanVariations.add(rom);
              }
            }

            for (const cls of classes) {
              const clsNameClean = normalizeStr(cls.name);
              const clsNameVariations = new Set([clsNameClean]);
              if (romanToArabicMap[clsNameClean]) clsNameVariations.add(romanToArabicMap[clsNameClean]);
              if (arabicToRomanMap[clsNameClean]) clsNameVariations.add(arabicToRomanMap[clsNameClean]);

              for (const v of cleanVariations) {
                if (clsNameVariations.has(v)) return cls;
              }

              const sections = Array.isArray(cls.sections) && cls.sections.length > 0
                ? cls.sections
                : (cls.section ? [{ name: cls.section }] : []);

              for (const sec of sections) {
                const secNameClean = normalizeStr(sec.name);
                for (const clsVar of clsNameVariations) {
                  const fullHyphen = `${clsVar} - ${secNameClean}`;
                  const fullSpace = `${clsVar} ${secNameClean}`;
                  const fullCompact = `${clsVar}${secNameClean}`;
                  const fullDash = `${clsVar}-${secNameClean}`;

                  for (const inputVar of cleanVariations) {
                    if (
                      inputVar === fullHyphen ||
                      inputVar === fullSpace ||
                      inputVar === fullCompact ||
                      inputVar === fullDash
                    ) {
                      return cls;
                    }
                  }
                }
              }
            }
            return null;
          };

          const parseSubjectClassIds = (subjectClassesStr) => {
            if (!subjectClassesStr) return [];
            const parts = String(subjectClassesStr).split(/[,;]/).map(p => p.trim()).filter(Boolean);
            const matchedIds = [];
            for (const part of parts) {
              const matched = findClassByName(part);
              if (matched && !matchedIds.includes(matched.id)) {
                matchedIds.push(matched.id);
              }
            }
            return matchedIds;
          };

          const formatDob = (val) => {
            if (!val) return null;
            if (val instanceof Date && !isNaN(val)) return val.toISOString().split('T')[0];
            if (typeof val === 'number' && XLSX.SSF) {
              const d = XLSX.SSF.parse_date_code(val);
              if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
            }
            const s = String(val).trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
            return s || null;
          };

          const payloads = [];
          let skippedCount = 0;

          for (let i = 0; i < rawData.length; i++) {
            const row = rawData[i];

            let firstName = getField(row, 'first name', 'firstname', 'first_name');
            let lastName = getField(row, 'last name', 'lastname', 'last_name', 'surname');
            const fullName = getField(row, 'full name', 'fullname', 'name', 'staff name');
            if (!firstName && fullName) {
              const parts = fullName.trim().split(' ');
              firstName = parts[0];
              lastName = parts.slice(1).join(' ') || parts[0];
            }

            if (!firstName) firstName = 'Staff';
            const email = getField(row, 'email address', 'email', 'emailaddress', 'email_address', 'mail');
            if (!email) {
              skippedCount++;
              continue;
            }

            const roleName = getField(row, 'role', 'designation', 'position') || 'Staffs';
            const matchedRole = rolesList.find(r => r.name?.toLowerCase() === roleName.toLowerCase() || r.slug === roleName.toLowerCase());

            const assignedClassStr = getField(row, 'assigned class', 'assigned_class', 'assigned class id', 'class id', 'classid', 'class');
            const matchedClass = findClassByName(assignedClassStr);

            const subjectClassesStr = getField(row, 'subject classes', 'subject_classes', 'subjects classes');
            const matchedSubjectClassIds = parseSubjectClassIds(subjectClassesStr);

            const staffPayload = {
              firstName,
              lastName: lastName || null,
              email: email.toLowerCase(),
              phone: getField(row, 'mobile number', 'mobile', 'phone', 'contact', 'phone number') || null,
              employeeId: getField(row, 'staff id', 'staffid', 'staff_id', 'id') || null,
              staffType: (getField(row, 'staff type', 'stafftype', 'type') || 'teaching').toLowerCase() === 'non-teaching' ? 'non-teaching' : 'teaching',
              designation: getField(row, 'designation') || roleName || null,
              roleId: matchedRole?.id || null,
              assignedClassId: matchedClass?.id || getField(row, 'assigned class id', 'class id', 'classid') || null,
              status: 'Active',
              dob: formatDob(getField(row, 'date of birth', 'dob', 'birth date')),
              gender: normalizeGender(getField(row, 'gender', 'sex', 'staff gender', 'staff_gender'), 'Male'),
              nationality: getField(row, 'nationality') || null,
              maritalStatus: getField(row, 'marital status', 'marital_status') || 'Single',
              bloodGroup: getField(row, 'blood group', 'bloodgroup', 'blood_group') || null,
              address: getField(row, 'residential address', 'address', 'residence') || null,
              emergencyContact: getField(row, 'emergency contact details', 'emergency contact', 'emergency') || null,
              fatherGuardianName: getField(row, 'father / guardian name', 'father name/guardian name', 'father name', 'guardian name', 'father/guardian') || null,
              languagesKnown: getField(row, 'languages known', 'languages', 'language') || null,
              qualifications: {
                highestQualification: getField(row, 'highest qualification', 'qualification') || null,
                degreeSpecialization: getField(row, 'degree specialization', 'degree(s) and specialization', 'degree and specialization', 'degree', 'specialization') || null,
                universityName: getField(row, 'university name', 'university/college name', 'university', 'college', 'institution') || null,
                yearOfPassing: getField(row, 'year of passing', 'year passing', 'passing year') || null,
                certifications: getField(row, 'certifications', 'professional certifications', 'certification') || null
              },
              experience: {
                previousExperience: getField(row, 'previous experience (yrs)', 'previous experience (years)', 'previous experience', 'experience years', 'experience') || null,
                previousOrganization: getField(row, 'previous school/organization', 'previous school', 'previous organization', 'organization') || null,
                subjectSpecialization: getField(row, 'subject specialization', 'subject', 'subjects') || null,
                gradesClassesHandled: getField(row, 'grades / classes handled', 'grades/classes handled', 'grades', 'classes handled') || null
              },
              financial: {
                panNumber: getField(row, 'pan number', 'pan', 'pan_number') || null,
                pfNumber: getField(row, 'pf number', 'pf', 'provident fund') || null,
                esicNumber: getField(row, 'esic number', 'esic') || null,
                uanNumber: getField(row, 'uan number', 'uan') || null,
                taxIdDetails: getField(row, 'tax identification details (pan)', 'tax identification details', 'tax identification', 'tax id') || null,
                bankName: getField(row, 'bank name and branch', 'bank name', 'bank') || null,
                bankAccountNumber: getField(row, 'bank account number', 'account number', 'bank account') || null,
                branchName: getField(row, 'branch name', 'branch') || null,
                ifscCode: getField(row, 'ifsc code', 'ifsc') || null
              },
              assignments: {
                assignedSubjectIds: [],
                subjectClassIds: matchedSubjectClassIds
              },
              customData: {
                aadharNumber: getField(row, 'aadhaar / govt id', 'aadhaar/govt id', 'aadhar number', 'aadhar', 'aadhaar number', 'aadhaar') || null,
                govtIdNumber: getField(row, 'government-issued id', 'government id', 'govt id', 'govt_id') || null
              }
            };

            payloads.push(staffPayload);
          }

          if (payloads.length === 0) {
            toast.error(`No valid staff rows found to import.${skippedCount > 0 ? ` (${skippedCount} row(s) skipped)` : ''}`, { id: loadingToastId });
            setUploading(false);
            return;
          }

          // Chunk payloads into batches of 25 for parallel speed & live progress updates
          const BATCH_SIZE = 25;
          const batches = [];
          for (let b = 0; b < payloads.length; b += BATCH_SIZE) {
            batches.push(payloads.slice(b, b + BATCH_SIZE));
          }

          toast.loading(`Processing bulk import... (0/${payloads.length})`, { id: loadingToastId });

          let totalCreated = 0;
          let totalUpdated = 0;
          let totalFailed = 0;

          for (let k = 0; k < batches.length; k++) {
            const currentBatchPayloads = batches[k];
            try {
              const res = await bulkImportStaff(currentBatchPayloads);
              const batchResult = res?.data || {};

              totalCreated += (batchResult.createdCount || 0);
              totalUpdated += (batchResult.updatedCount || 0);
              totalFailed += (batchResult.failedCount || 0);

              if (Array.isArray(batchResult.staff) && batchResult.staff.length > 0) {
                const formatted = batchResult.staff.map(normalizeStaffMember);

                setStaff(prev => {
                  const map = new Map(prev.map(item => [item.id, item]));
                  for (const item of formatted) {
                    map.set(item.id, item);
                  }
                  return Array.from(map.values());
                });
              }
            } catch (batchErr) {
              console.error(`Batch ${k + 1} bulk import error:`, batchErr);
              totalFailed += currentBatchPayloads.length;
            }

            const processedSoFar = Math.min(payloads.length, (k + 1) * BATCH_SIZE);
            toast.loading(`Processing bulk import... (${processedSoFar}/${payloads.length})`, { id: loadingToastId });
          }

          notifyDataChanged('staff');
          await fetchStaffData();

          const skippedMsg = skippedCount > 0 ? `, ${skippedCount} skipped` : '';
          toast.success(`Import complete! ${totalCreated} created, ${totalUpdated} updated${totalFailed > 0 ? `, ${totalFailed} failed` : ''}${skippedMsg}.`, { id: loadingToastId, duration: 5000 });
          setUploadModalOpen(false);
          setUploadFile(null);
        } catch (innerErr) {
          console.error("Bulk import processing error:", innerErr);
          toast.error(`Import failed: ${innerErr.message || 'Check file format.'}`, { id: loadingToastId });
        } finally {
          setUploading(false);
        }
      };
      reader.onerror = () => {
        toast.error("Failed to read the file.", { id: loadingToastId });
        setUploading(false);
      };
      reader.readAsBinaryString(uploadFile);
    } catch (err) {
      console.error(err);
      toast.error("Failed to process file.", { id: loadingToastId });
      setUploading(false);
    }
  };

  const handleSaveStaffEdit = async () => {
    if (savingStaffEdit) return;
    const errors = {};
    if (editStaffData.aadharNumber?.trim() && !/^\d{12}$/.test(editStaffData.aadharNumber.trim())) {
      errors.aadharNumber = 'Aadhaar number must be 12 digits';
    }
    if (editStaffData.panNumber?.trim() && !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(editStaffData.panNumber.trim().toUpperCase())) {
      errors.panNumber = 'Invalid PAN format (e.g. ABCDE1234F)';
    }
    if (editStaffData.ifscCode?.trim() && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(editStaffData.ifscCode.trim().toUpperCase())) {
      errors.ifscCode = 'Invalid IFSC Code format (e.g. SBIN0001234)';
    }
    if (editStaffData.bankAccountNumber?.trim() && !/^\d+$/.test(editStaffData.bankAccountNumber.trim())) {
      errors.bankAccountNumber = 'Bank account number must contain only digits';
    }

    setEditStaffErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.aadharNumber || errors.panNumber || errors.ifscCode || errors.bankAccountNumber) {
        setAddStaffActiveTab('Identity & Banking');
      }
      toast.error('Please fix the highlighted errors.');
      return;
    }

    setSavingStaffEdit(true);
    try {
      const docCategories = [
        'academicCertificates', 'markSheets', 'experienceCertificates',
        'relievingLetter', 'resume', 'referenceLetters', 'govtIdDocument', 'salarySlips'
      ];
      const mergedDocs = {};
      const safeSchoolName = (schoolName || 'School').replace(/[^a-z0-9]/gi, '_').trim();
      const staffName = ((selectedStaffToView.firstName || selectedStaffToView.name || 'Staff') + '_' + (selectedStaffToView.lastName || '')).replace(/[^a-z0-9]/gi, '_').trim();

      for (const cat of docCategories) {
        const existingDocs = editStaffData[cat] || selectedStaffToView[cat] || selectedStaffToView.documents?.[cat] || selectedStaffToView.customData?.documents?.[cat] || [];
        const newFiles = editStaffDocFiles[cat] || [];
        const uploadedDocs = [];
        for (const file of newFiles) {
          const safeFileName = file.name.replace(/[^a-z0-9.]/gi, '_');
          const storagePath = `${safeSchoolName}/Teachers/${staffName}/${cat}/${safeFileName}`;
          const url = await uploadFileToCloudinaryOrFirebase(file, schoolId, storagePath);
          uploadedDocs.push({ name: file.name, url });
        }
        mergedDocs[cat] = [...existingDocs, ...uploadedDocs];
      }
      const uploadedCustomData = await uploadCustomDataFiles(editStaffData.customData, schoolId, 'staff');

      const selectedRoleName = (editStaffData.roles && editStaffData.roles.length > 0) ? editStaffData.roles[0] : (editStaffData.role || 'Staffs');
      const matchedRole = (rolesList.find(r => r.name === selectedRoleName || r.slug === selectedRoleName) || rolesList.find(r => r.id === editStaffData.roleId));

      const updatePayload = {
        firstName: (editStaffData.firstName || '').trim() || selectedStaffToView.firstName || null,
        lastName: (editStaffData.lastName || '').trim() || selectedStaffToView.lastName || null,
        phone: (editStaffData.phone || editStaffData.mobileNumber || '').trim() || selectedStaffToView.phone || null,
        dob: (editStaffData.dob || '').trim() || selectedStaffToView.dob || null,
        gender: editStaffData.gender || selectedStaffToView.gender || null,
        bloodGroup: (editStaffData.bloodGroup || '').trim() || selectedStaffToView.bloodGroup || null,
        maritalStatus: editStaffData.maritalStatus || selectedStaffToView.maritalStatus || null,
        nationality: (editStaffData.nationality || '').trim() || selectedStaffToView.nationality || null,
        fatherGuardianName: (editStaffData.fatherGuardianName || editStaffData.fatherName || '').trim() || selectedStaffToView.fatherGuardianName || null,
        emergencyContact: (editStaffData.emergencyContact || '').trim() || selectedStaffToView.emergencyContact || null,
        languagesKnown: (editStaffData.languagesKnown || '').trim() || selectedStaffToView.languagesKnown || null,
        address: (editStaffData.residentialAddress || editStaffData.address || '').trim() || selectedStaffToView.residentialAddress || null,
        staffType: editStaffData.staff_type || editStaffData.staffType || selectedStaffToView.staffType || 'teaching',
        designation: editStaffData.designation || selectedRoleName || selectedStaffToView.designation || null,
        // Send the role that was selected. If it is not in the loaded list yet, send its name and let
        // the server find/create it, instead of re-sending the OLD role id (which kept the old role).
        roleId: matchedRole ? matchedRole.id : null,
        roleName: selectedRoleName,
        status: editStaffData.status || selectedStaffToView.status || 'Active',
        employmentEndDate: (editStaffData.employmentEndDate || '').trim() || null,
        exitReason: (editStaffData.exitReason || '').trim() || null,
        exitNotes: (editStaffData.exitNotes || '').trim() || null,
        qualifications: {
          ...(selectedStaffToView.qualifications || selectedStaffToView.customData?.qualifications || {}),
          highestQualification: (editStaffData.highestQualification || '').trim() || null,
          degreeSpecialization: (editStaffData.degreeSpecialization || '').trim() || null,
          universityName: (editStaffData.universityName || '').trim() || null,
          yearOfPassing: (editStaffData.yearOfPassing || '').trim() || null,
          certifications: (editStaffData.professionalCertifications || '').trim() || null
        },
        experience: {
          ...(selectedStaffToView.experience || selectedStaffToView.customData?.experience || {}),
          previousExperience: (editStaffData.previousExperience || '').trim() || null,
          previousOrganization: (editStaffData.previousOrganization || '').trim() || null,
          previousDesignation: (editStaffData.previousDesignation || '').trim() || null,
          subjectSpecialization: (editStaffData.subjectSpecialization || '').trim() || null,
          subjectsTaughtPreviously: (editStaffData.subjectsTaughtPreviously || '').trim() || null,
          gradesClassesHandled: (editStaffData.gradesClassesHandled || '').trim() || null,
          achievements: (editStaffData.achievements || '').trim() || null
        },
        financial: {
          ...(selectedStaffToView.financial || selectedStaffToView.customData?.financial || {}),
          panNumber: (editStaffData.panNumber || '').trim() || null,
          pfNumber: (editStaffData.pfNumber || '').trim() || null,
          esicNumber: (editStaffData.esicNumber || '').trim() || null,
          uanNumber: (editStaffData.uanNumber || '').trim() || null,
          taxIdDetails: (editStaffData.taxIdDetails || '').trim() || null,
          bankName: (editStaffData.bankName || '').trim() || null,
          bankAccountNumber: (editStaffData.bankAccountNumber || '').trim() || null,
          branchName: (editStaffData.branchName || '').trim() || null,
          ifscCode: (editStaffData.ifscCode || '').trim() || null,
          aadharNumber: (editStaffData.aadharNumber || '').trim() || null,
          govtIdNumber: (editStaffData.govtIdNumber || '').trim() || null,
          govtIdType: (editStaffData.govtIdType || '').trim() || null
        },
        documents: mergedDocs,
        customData: {
          ...(uploadedCustomData || {}),
          firstName: (editStaffData.firstName || '').trim() || selectedStaffToView.firstName || null,
          lastName: (editStaffData.lastName || '').trim() || selectedStaffToView.lastName || null,
          mobileNumber: (editStaffData.phone || editStaffData.mobileNumber || '').trim() || selectedStaffToView.phone || null,
          dob: (editStaffData.dob || '').trim() || selectedStaffToView.dob || null,
          gender: editStaffData.gender || selectedStaffToView.gender || null,
          bloodGroup: (editStaffData.bloodGroup || '').trim() || selectedStaffToView.bloodGroup || null,
          maritalStatus: editStaffData.maritalStatus || selectedStaffToView.maritalStatus || null,
          nationality: (editStaffData.nationality || '').trim() || selectedStaffToView.nationality || null,
          fatherGuardianName: (editStaffData.fatherGuardianName || editStaffData.fatherName || '').trim() || selectedStaffToView.fatherGuardianName || null,
          emergencyContact: (editStaffData.emergencyContact || '').trim() || selectedStaffToView.emergencyContact || null,
          languagesKnown: (editStaffData.languagesKnown || '').trim() || selectedStaffToView.languagesKnown || null,
          residentialAddress: (editStaffData.residentialAddress || editStaffData.address || '').trim() || selectedStaffToView.residentialAddress || null,
          aadharNumber: (editStaffData.aadharNumber || '').trim() || null,
          govtIdNumber: (editStaffData.govtIdNumber || '').trim() || null,
          govtIdType: (editStaffData.govtIdType || '').trim() || null
        }
      };

      const res = await updateStaff(selectedStaffToView.id, updatePayload);
      const updated = res.data ? normalizeStaffMember(res.data) : { ...selectedStaffToView, ...updatePayload };
      setSelectedStaffToView(updated);
      setIsStaffEditMode(false);
      setEditStaffDocFiles({});
      toast.success('Staff details updated successfully.');
      await fetchStaffData();
    } catch (err) {
      console.error(err);
      toast.error(err.message || 'Failed to save changes.');
    } finally {
      setSavingStaffEdit(false);
    }
  };

  const checkStaffUniqueness = (staffIdVal, emailVal, currentId = null) => {
    const isIdDuplicate = staff.some(
      s => s.id !== currentId && s.staffId && s.staffId.trim().toLowerCase() === staffIdVal.trim().toLowerCase()
    );
    const isEmailDuplicate = staff.some(
      s => s.id !== currentId && s.email && s.email.trim().toLowerCase() === emailVal.trim().toLowerCase()
    );
    return { isIdDuplicate, isEmailDuplicate };
  };

  const validateStaffForm = (isRegisterPage = false) => {
    const errors = {};
    if (!newStaff.staffId?.trim()) errors.staffId = "Staff ID is required";
    if (!newStaff.firstName?.trim()) errors.firstName = "First name is required";
    if (!newStaff.email?.trim()) {
      errors.email = "Email is required";
    } else {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(newStaff.email)) errors.email = "Invalid email format";
    }

    // Check duplicates
    if (newStaff.staffId && newStaff.email) {
      const { isIdDuplicate, isEmailDuplicate } = checkStaffUniqueness(newStaff.staffId, newStaff.email);
      if (isIdDuplicate) errors.staffId = "Staff ID must be unique";
      if (isEmailDuplicate) errors.email = "Email must be unique";
    }

    if (newStaff.mobileNumber && !/^\d{10}$/.test(newStaff.mobileNumber)) {
      errors.mobileNumber = "Mobile number must be a 10-digit number";
    }
    if (newStaff.emergencyContact && !/^\d{10}$/.test(newStaff.emergencyContact)) {
      errors.emergencyContact = "Emergency contact must be a 10-digit number";
    }
    if (newStaff.aadharNumber && !/^\d{12}$/.test(newStaff.aadharNumber)) {
      errors.aadharNumber = "Aadhaar number must be a 12-digit number";
    }
    if (newStaff.panNumber && !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(newStaff.panNumber.toUpperCase())) {
      errors.panNumber = "Invalid PAN format (e.g. ABCDE1234F)";
    }
    if (newStaff.ifscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(newStaff.ifscCode.toUpperCase())) {
      errors.ifscCode = "Invalid IFSC Code format (e.g. SBIN0001234)";
    }
    if (newStaff.yearOfPassing) {
      const currentYear = new Date().getFullYear();
      if (Number(newStaff.yearOfPassing) > currentYear) {
        errors.yearOfPassing = "Year of passing cannot be in the future";
      }
    }
    if (newStaff.previousExperience && Number(newStaff.previousExperience) < 0) {
      errors.previousExperience = "Previous experience cannot be negative";
    }
    if (newStaff.bankAccountNumber && !/^\d+$/.test(newStaff.bankAccountNumber)) {
      errors.bankAccountNumber = "Bank account number must contain only digits";
    }

    if (isRegisterPage) {
      if (!newStaff.username?.trim()) errors.username = "Username is required";
      if (!newStaff.password) {
        errors.password = "Password is required";
      } else {
        const passwordRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,}$/;
        if (!passwordRegex.test(newStaff.password)) {
          errors.password = "Password must be at least 8 characters and include uppercase, lowercase, number, and special character";
        }
      }
    }

    setAddStaffErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.staffId || errors.firstName || errors.lastName || errors.email || errors.mobileNumber || errors.emergencyContact) {
        setAddStaffActiveTab('Personal');
      } else if (errors.yearOfPassing) {
        setAddStaffActiveTab('Educational');
      } else if (errors.previousExperience) {
        setAddStaffActiveTab('Professional');
      } else if (errors.aadharNumber || errors.panNumber) {
        setAddStaffActiveTab('Government & Identity');
      } else if (errors.ifscCode || errors.bankAccountNumber) {
        setAddStaffActiveTab('Banking');
      }
      return false;
    }
    return true;
  };

  const uploadStaffFile = async (file, path) => {
    return await uploadFileToCloudinaryOrFirebase(file, schoolId, path);
  };

  const uploadAllDocuments = async (staffIdOrEmail) => {
    const urls = {};
    const baseFolder = `schools/${schoolId}/teachers/${staffIdOrEmail}`;

    // Photo
    if (addStaffFiles.photo) {
      urls.photoUrl = await uploadStaffFile(addStaffFiles.photo, `${baseFolder}/photo_${addStaffFiles.photo.name}`);
    }

    const docKeys = [
      'academicCertificates', 'markSheets', 'experienceCertificates',
      'relievingLetter', 'resume', 'referenceLetters', 'govtIdDocument', 'salarySlips'
    ];

    for (const key of docKeys) {
      const files = addStaffFiles[key] || [];
      if (files.length > 0) {
        const uploadedUrls = [];
        for (const f of files) {
          const url = await uploadStaffFile(f, `${baseFolder}/${key}/${f.name}`);
          uploadedUrls.push({ name: f.name, url });
        }
        urls[key] = uploadedUrls;
      }
    }
    return urls;
  };

  const handleAddStaff = async () => {
    const trimmed = {};
    Object.keys(newStaff).forEach(k => {
      if (typeof newStaff[k] === 'string') {
        trimmed[k] = newStaff[k].trim();
      } else {
        trimmed[k] = newStaff[k];
      }
    });

    const activeStaffData = { ...newStaff, ...trimmed };
    setNewStaff(activeStaffData);

    if (!validateStaffForm(false)) {
      toast.error("Please resolve the validation errors first.");
      return;
    }

    const missingCustom = getMissingRequired(staffCustomSections, activeStaffData.customData);
    if (missingCustom.length > 0) {
      const firstBad = staffCustomSections.find(sec => getMissingRequired([sec], activeStaffData.customData).length > 0);
      setAddStaffActiveTab(resolveTarget('staff', firstBad?.title) || `section:${firstBad?.id}`);
      toast.error(`Please fill required custom field(s): ${missingCustom.join(', ')}`);
      return;
    }

    setAddingStaff(true);
    const progressToastId = toast.loading("Uploading documents & saving staff member...");
    try {
      const uploadedUrls = await uploadAllDocuments(activeStaffData.staffId);
      const uploadedCustomData = await uploadCustomDataFiles(activeStaffData.customData, schoolId, 'staff');

      const selectedRoleName = (activeStaffData.roles && activeStaffData.roles.length > 0) ? activeStaffData.roles[0] : (activeStaffData.role || 'Staffs');
      const matchedRole = (rolesList.find(r => r.name === selectedRoleName || r.slug === selectedRoleName) || rolesList.find(r => r.id === activeStaffData.roleId));

      const staffPayload = {
        firstName: activeStaffData.firstName,
        lastName: activeStaffData.lastName || null,
        email: activeStaffData.email.toLowerCase(),
        phone: activeStaffData.mobileNumber || null,
        employeeId: activeStaffData.staffId || null,
        staffType: activeStaffData.staff_type || activeStaffData.staffType || 'teaching',
        designation: activeStaffData.designation || selectedRoleName || null,
        roleId: matchedRole ? matchedRole.id : null,
        roleName: selectedRoleName,
        assignedClassId: activeStaffData.assignedClassId || activeStaffData.assignedSectionIds?.[0] || null,
        ...(Array.isArray(activeStaffData.assignedSectionIds) && activeStaffData.assignedSectionIds.length > 0
          ? { assignedSectionIds: activeStaffData.assignedSectionIds }
          : {}),
        baseSalary: activeStaffData.baseSalary ? Number(activeStaffData.baseSalary) : null,
        status: activeStaffData.status || 'Active',
        dob: activeStaffData.dob || null,
        gender: activeStaffData.gender || 'Male',
        bloodGroup: activeStaffData.bloodGroup || null,
        maritalStatus: activeStaffData.maritalStatus || 'Single',
        nationality: activeStaffData.nationality || null,
        address: activeStaffData.residentialAddress || null,
        emergencyContact: activeStaffData.emergencyContact || null,
        fatherGuardianName: activeStaffData.fatherGuardianName || activeStaffData.fatherName || null,
        languagesKnown: activeStaffData.languagesKnown || null,
        qualifications: {
          highestQualification: activeStaffData.highestQualification || null,
          degreeSpecialization: activeStaffData.degreeSpecialization || null,
          universityName: activeStaffData.universityName || null,
          yearOfPassing: activeStaffData.yearOfPassing || null,
          certifications: activeStaffData.professionalCertifications || null
        },
        experience: {
          previousExperience: activeStaffData.previousExperience || null,
          previousOrganization: activeStaffData.previousOrganization || null,
          previousDesignation: activeStaffData.previousDesignation || null,
          subjectSpecialization: activeStaffData.subjectSpecialization || null,
          subjectsTaughtPreviously: activeStaffData.subjectsTaughtPreviously || null,
          gradesClassesHandled: activeStaffData.gradesClassesHandled || null,
          achievements: activeStaffData.achievements || null
        },
        financial: {
          panNumber: activeStaffData.panNumber || null,
          pfNumber: activeStaffData.pfNumber || null,
          esicNumber: activeStaffData.esicNumber || null,
          uanNumber: activeStaffData.uanNumber || null,
          taxIdDetails: activeStaffData.taxIdDetails || null,
          bankName: activeStaffData.bankName || null,
          bankAccountNumber: activeStaffData.bankAccountNumber || null,
          branchName: activeStaffData.branchName || null,
          ifscCode: activeStaffData.ifscCode || null
        },
        documents: {
          ...uploadedUrls
        },
        customData: {
          ...(uploadedCustomData || {}),
          aadharNumber: activeStaffData.aadharNumber || null,
          govtIdNumber: activeStaffData.govtIdNumber || null,
          govtIdType: activeStaffData.govtIdType || null
        }
      };

      await createStaff(staffPayload);

      toast.success("Staff member added successfully!", { id: progressToastId });
      setAddStaffModalOpen(false);
      setNewStaff(initialStaffFormState);
      setAddStaffFiles({
        photo: null,
        academicCertificates: [],
        markSheets: [],
        experienceCertificates: [],
        relievingLetter: [],
        resume: [],
        referenceLetters: [],
        govtIdDocument: [],
        salarySlips: []
      });
      setAddStaffErrors({});
      setAddStaffActiveTab('Personal');
      await fetchStaffData();
    } catch (error) {
      console.error("Error adding staff:", error);
      toast.error(error.message || "Failed to add staff member.", { id: progressToastId });
    } finally {
      setAddingStaff(false);
    }
  };

  const getClassName = (classInput, memberObj = null) => {
    if (!classInput && !memberObj?.assignedClass) return 'Unassigned';

    const parseAndFormatClassNameString = (str) => {
      if (!str || typeof str !== 'string') return 'Unassigned';
      const trimmed = str.trim();
      if (!trimmed || trimmed.toLowerCase() === 'unassigned') return 'Unassigned';
      // An id that matches no class or section is a stale link: never show it to the user
      if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(trimmed)) return 'Unassigned';

      // 1. Matches multi-section string: "NNLP A,B", "NNLP A, B", "NNLP - A, B", "Grade 1 A, B, C"
      const multiSecRegex = /^(.+?)\s*(?:-|\s)\s*([A-Za-z0-9]+\s*(?:,\s*[A-Za-z0-9]+)+)$/;
      const match = trimmed.match(multiSecRegex);
      if (match) {
        const baseName = match[1].trim();
        const secPart = match[2].trim();
        const secs = secPart.split(',').map(s => s.trim()).filter(Boolean);
        if (secs.length > 1) {
          return secs.map(s => {
            if (baseName.toLowerCase().endsWith(`- ${s.toLowerCase()}`) || baseName.toLowerCase().endsWith(` ${s.toLowerCase()}`)) {
              return baseName;
            }
            return `${baseName} - ${s}`;
          }).join(', ');
        }
      }

      // 2. Matches single section without hyphen: "NNLP A" -> "NNLP - A"
      const singleSecRegex = /^([A-Za-z0-9\s]+)\s+([A-Za-z]{1,2})$/;
      const singleMatch = trimmed.match(singleSecRegex);
      if (singleMatch && !trimmed.includes('-')) {
        const baseName = singleMatch[1].trim();
        const sec = singleMatch[2].trim();
        if (isNaN(sec)) {
          return `${baseName} - ${sec}`;
        }
      }

      return trimmed;
    };

    const formatClassWithSection = (c) => {
      if (!c) return 'Unassigned';

      if (typeof c === 'string') {
        return parseAndFormatClassNameString(c);
      }

      if (typeof c === 'object') {
        const classBaseName = (c.name || '').trim();

        if (Array.isArray(c.sections) && c.sections.length > 0) {
          const formattedSecs = c.sections.map(s => {
            const secName = typeof s === 'object' ? (s.name || '').trim() : String(s).trim();
            if (!secName) return classBaseName;
            const cleanBase = classBaseName.toLowerCase();
            const cleanSec = secName.toLowerCase();
            if (cleanBase.endsWith(`- ${cleanSec}`) || cleanBase.endsWith(` ${cleanSec}`)) {
              return classBaseName;
            }
            if (cleanBase.includes(cleanSec)) {
              return classBaseName;
            }
            return `${classBaseName} - ${secName}`;
          });
          return formattedSecs.join(', ');
        }

        const secName = typeof c.section === 'string' ? c.section.trim() : '';
        if (secName) {
          const secs = secName.split(',').map(s => s.trim()).filter(Boolean);
          if (secs.length > 1) {
            return secs.map(s => {
              const cleanBase = classBaseName.toLowerCase();
              const cleanSec = s.toLowerCase();
              if (cleanBase.includes(cleanSec)) return classBaseName;
              return `${classBaseName} - ${s}`;
            }).join(', ');
          }

          if (!classBaseName.toLowerCase().includes(secName.toLowerCase())) {
            return `${classBaseName} - ${secName}`;
          }
        }

        if (classBaseName) {
          return parseAndFormatClassNameString(classBaseName);
        }
      }

      return 'Unassigned';
    };

    const classId = typeof classInput === 'object' ? classInput.id : classInput;

    if (classId && Array.isArray(flattenedClasses) && flattenedClasses.length > 0) {
      const matchedUnit = flattenedClasses.find(fc => fc.sectionId === classId || fc.id === classId);
      if (matchedUnit) {
        return matchedUnit.displayName;
      }
    }

    if (classId && Array.isArray(classes)) {
      const cls = classes.find(c => c.id === classId);
      if (cls) {
        return formatClassWithSection(cls);
      }
    }

    if (memberObj?.assignedClass) {
      const ac = memberObj.assignedClass;
      return formatClassWithSection(ac);
    }

    if (typeof classInput === 'object') {
      return formatClassWithSection(classInput);
    }

    if (typeof classInput === 'string' && classInput) {
      return parseAndFormatClassNameString(classInput);
    }

    return 'Unassigned';
  };

  const exportToExcel = () => {
    if (staff.length === 0) {
      toast.error("No staff data available to export.");
      return;
    }

    const activeFields = Object.keys(selectedFields).filter(k => selectedFields[k]);
    if (activeFields.length === 0) {
      toast.error("Please select at least one column to export.");
      return;
    }

    const exportData = staff.map((member, index) => {
      const row = { "S.No": index + 1 };
      if (selectedFields.name) row["Name"] = member.name || `${member.firstName} ${member.lastName}`.trim();
      if (selectedFields.email) row["Email"] = member.email || '';
      if (selectedFields.role) {
        const currentRoles = member.roles || (member.role ? [member.role] : ['Staffs']);
        row["Role"] = currentRoles.join(', ');
      }
      if (selectedFields.assignedClass) {
        const assignedIds = Array.isArray(member.assignedSectionIds) && member.assignedSectionIds.length > 0
          ? member.assignedSectionIds
          : (member.assignedClassId ? [member.assignedClassId] : []);
        row["Assigned Class"] = assignedIds.map(id => getClassName(id, member)).filter(Boolean).join(', ');
      }
      if (selectedFields.subjectClasses) row["Subject Classes"] = normalizeSubjectUnitIds(member.subjectClassIds, classes).map(id => getClassName(id, member)).join(', ');
      if (selectedFields.mobile) row["Mobile"] = member.mobileNumber || '';
      if (selectedFields.qualification) row["Highest Qualification"] = member.highestQualification || '';
      return row;
    });

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Staff");

    const rawName = exportFileName.trim() || "Staff_Directory";
    const finalFileName = rawName.toLowerCase().endsWith('.xlsx') ? rawName : `${rawName}.xlsx`;

    XLSX.writeFile(workbook, finalFileName);
    setShowExportModal(false);
    toast.success("Staff directory exported successfully!");
  };

  // Class-incharge lookup built from the real classes/sections data
  const classInchargeIndex = useMemo(() => buildClassInchargeIndex(classes), [classes]);
  const isClassInchargeRole = staffTypeFilter === 'class-incharge' || roleFilter === 'Class Incharge';
  const selectedFilterClass = isClassInchargeRole && classFilter !== 'all'
    ? classes.find(c => c.id === classFilter) || null
    : null;

  const filteredStaff = staff.filter(member => {
    const name = member.name || `${member.firstName} ${member.lastName}`;
    const matchesSearch = name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (member.email && member.email.toLowerCase().includes(searchQuery.toLowerCase()));
    let matchesRole;
    if (staffTypeFilter === 'class-incharge') {
      matchesRole = roleFilter === 'all' || (member.roles || [member.role || 'Staffs']).includes(roleFilter) || roleFilter === 'Class Incharge';
    } else if (isClassInchargeRole) {
      if (selectedFilterClass) {
        // Specific class chosen -> only that class's incharges (all its sections, e.g. IX A & IX B)
        matchesRole = isClassInchargeOf(member, selectedFilterClass.id, classes, classInchargeIndex);
      } else {
        // All classes -> anyone holding the role OR heading any section
        matchesRole = (member.roles || [member.role || 'Staffs']).includes(roleFilter) ||
          isAnyClassIncharge(member, classes, classInchargeIndex);
      }
    } else {
      matchesRole = roleFilter === 'all' ||
        (member.roles || [member.role || 'Staffs']).includes(roleFilter);
    }
    const matchesStatus = statusFilter === 'all' || (member.status || 'Active') === statusFilter;
    const matchesGender = genderFilter === 'all' || normalizeGender(member.gender, '') === genderFilter;

    if (!(matchesSearch && matchesRole && matchesStatus && matchesGender)) return false;

    if (staffTypeFilter === 'class-incharge') {
      return selectedFilterClass
        ? isClassInchargeOf(member, selectedFilterClass.id, classes, classInchargeIndex)
        : isAnyClassIncharge(member, classes, classInchargeIndex);
    }
    if (staffTypeFilter === 'teaching') {
      return member.staff_type === 'teaching';
    } else if (staffTypeFilter === 'non-teaching') {
      return member.staff_type === 'non-teaching' || !member.staff_type;
    }
    return true;
  });

  // Metrics
  const totalStaff = staff.length;
  const activeStaff = staff.filter(s => (s.status || 'Active') === 'Active').length;
  const maleStaff = staff.filter(s => isMale(s.gender)).length;
  const femaleStaff = staff.filter(s => isFemale(s.gender)).length;
  const teachingRoles = ['Correspondent', 'Principal', 'Vice Principal', 'Subject Wise Head', 'Class Incharge', 'Staffs'];
  const teachingStaff = staff.filter(s => {
    const rolesList = s.roles || [s.role || 'Staffs'];
    return rolesList.some(r => teachingRoles.includes(r));
  }).length;
  const nonTeachingStaff = totalStaff - teachingStaff;

  // Pagination Logic
  const totalPages = Math.ceil(filteredStaff.length / rowsPerPage) || 1;
  const paginatedStaff = filteredStaff.slice((currentPage - 1) * rowsPerPage, currentPage * rowsPerPage);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, roleFilter, classFilter, statusFilter, staffTypeFilter, genderFilter, rowsPerPage]);

  if (loading) {
    return (
      <div className="p-8 max-w-7xl mx-auto animate-fade-in-up">
        <TableSkeleton rows={5} columns={4} />
      </div>
    );
  }

  return (
    <div className="p-8 max-w-7xl mx-auto">
      <div className="flex justify-between items-end mb-8">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white">Staff Directory & Attachments</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Manage your teachers, upload documents, and assign classes.</p>
        </div>
        <div className="flex flex-wrap gap-3 mt-4 sm:mt-0">
          <button
            onClick={() => {
              const regUrl = `${window.location.origin}/register/teacher/${schoolId}`;
              navigator.clipboard.writeText(regUrl);
              toast.success("Teacher Registration Link copied to clipboard!");
            }}
            className="px-4 py-2 bg-emerald-50 text-emerald-700 rounded-xl font-medium hover:bg-emerald-100 dark:hover:bg-slate-700 shadow-sm flex items-center gap-2 transition-colors border border-emerald-200"
            title="Copy Teacher Registration Link"
          >
            <LinkIcon size={18} /> Registration Link
          </button>
          <button
            onClick={() => {
              if (staff.length === 0) {
                toast.error("No staff data available to export.");
                return;
              }
              setExportFileName('Staff_Directory');
              setShowExportModal(true);
            }}
            className="px-4 py-2 bg-primary-50 text-primary-700 rounded-xl font-medium hover:bg-primary-100 dark:hover:bg-slate-700 shadow-sm flex items-center gap-2 transition-colors border border-primary-200"
          >
            <FileDown size={18} /> Export
          </button>
          {effectiveCanCreate && (
            <button
              onClick={() => {
                setAddStaffActiveTab('Personal');
                setAddStaffModalOpen(true);
              }}
              className="px-4 py-2 bg-indigo-50 text-indigo-700 rounded-xl text-sm font-semibold hover:bg-indigo-100 shadow-sm flex items-center gap-2 transition-colors border border-indigo-200"
            >
              <UserPlus size={18} /> Add Staff
            </button>
          )}
          {effectiveCanCreate && (
            <button
              onClick={() => {
                setUploadFile(null);
                setSelectedStaffForUpload(null);
                setUploadModalOpen(true);
              }}
              className="px-4 py-2 bg-primary-600 text-white rounded-xl font-medium hover:bg-primary-700 shadow-sm flex items-center gap-2 transition-colors"
            >
              <UploadCloud size={18} /> Bulk Import
            </button>
          )}
        </div>
      </div>

      <StaffYearPrepPanel
        academicYear={setupAcademicYear || selectedYear}
        setup={yearSetup}
        staffList={staff}
        hasWritePermission={effectiveCanEdit || effectiveCanCreate}
        suggestPrevAssign={suggestPrevAssign}
        onToggleSuggestPrevAssign={(val) => setSuggestPrevAssign(Boolean(val))}
        onPrepareRoster={handlePrepareStaffRoster}
        onBulkRosterUpdate={handleBulkRosterDecision}
        onSingleRosterUpdate={handleSingleRosterDecision}
        onOpenAddNewStaff={() => {
          setAddStaffActiveTab('Personal');
          setAddStaffModalOpen(true);
        }}
        onCompleteSetup={handleCompleteStaffPreparation}
        busyAction={busySetupAction}
      />

      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden animate-fade-in-up">
        {/* Metrics Row */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 p-6 border-b border-slate-100 dark:border-slate-800 bg-slate-50/30">
          <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl"><Users size={20} /></div>
            <div><p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Staff</p><p className="text-xl font-bold text-slate-900 dark:text-white">{totalStaff}</p></div>
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl"><CheckCircle2 size={20} /></div>
            <div><p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Active</p><p className="text-xl font-bold text-slate-900 dark:text-white">{activeStaff}</p></div>
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-blue-50 text-blue-600 rounded-xl"><UserPlus size={20} /></div>
            <div><p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Male Staff</p><p className="text-xl font-bold text-slate-900 dark:text-white">{maleStaff}</p></div>
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-pink-50 text-pink-600 rounded-xl"><UserPlus size={20} /></div>
            <div><p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Female Staff</p><p className="text-xl font-bold text-slate-900 dark:text-white">{femaleStaff}</p></div>
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-amber-50 text-amber-600 rounded-xl"><UserPlus size={20} /></div>
            <div><p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Teachers</p><p className="text-xl font-bold text-slate-900 dark:text-white">{teachingStaff}</p></div>
          </div>
          <div className="bg-white dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-purple-50 text-purple-600 rounded-xl"><UserPlus size={20} /></div>
            <div><p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Non-Teaching</p><p className="text-xl font-bold text-slate-900 dark:text-white">{nonTeachingStaff}</p></div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex flex-wrap gap-4 items-center justify-between bg-white dark:bg-slate-900">
          <div className="relative flex-1 min-w-[250px] max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300" size={18} />
            <input
              type="text"
              placeholder="Search staff by name or email..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-sm"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={roleFilter}
              onChange={(e) => { setRoleFilter(e.target.value); setClassFilter('all'); }}
              className="px-3 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
              <option value="all">All Roles</option>
              <option value="Correspondent">Correspondent</option>
              <option value="Principal">Principal</option>
              <option value="Vice Principal">Vice Principal</option>
              <option value="Subject Wise Head">Subject Wise Head</option>
              <option value="Class Incharge">Class Incharge</option>
              <option value="Staffs">Staffs</option>
              <option value="Administrative Officer">Administrative Officer</option>
              <option value="Finance Department">Finance Department</option>
              <option value="Library">Library</option>
              <option value="Canteen">Canteen</option>
              <option value="Transport">Transport</option>
              <option value="Janitors">Janitors</option>
              <option value="Hostel">Hostel</option>
              <option value="Inventory">Inventory</option>
              <option value="Security">Security</option>
            </select>
            {/* Class filter - appears only when the "Class Incharge" role is chosen; options come from real classes */}
            {isClassInchargeRole && (
              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                aria-label="Filter class incharge by class"
                data-testid="class-incharge-class-filter"
                className="px-3 py-2.5 bg-indigo-50 dark:bg-slate-900 border border-indigo-200 dark:border-slate-700 rounded-xl text-sm font-medium text-indigo-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500"
              >
                <option value="all">All Classes</option>
                {classes.map(c => {
                  const secNames = (Array.isArray(c.sections) ? c.sections : [])
                    .map(sec => (typeof sec === 'object' ? (sec.name || '') : String(sec)).trim())
                    .filter(Boolean);
                  return (
                    <option key={c.id} value={c.id}>
                      {c.name}{secNames.length > 0 ? ` (${secNames.join(', ')})` : ''}
                    </option>
                  );
                })}
              </select>
            )}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
              <option value="all">All Status</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
              <option value="Resigned">Resigned</option>
              <option value="Relieved">Relieved</option>
              <option value="Terminated">Terminated</option>
            </select>
            <select
              value={genderFilter}
              onChange={(e) => setGenderFilter(e.target.value)}
              className="px-3 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
              <option value="all">All Genders</option>
              <option value="Male">Male</option>
              <option value="Female">Female</option>
              <option value="Other">Other</option>
            </select>

            {/* Filter by Staff Type — inline in filter bar */}
            <div className="relative" ref={filterDropdownRef}>
              <button
                onClick={() => setIsFilterDropdownOpen(!isFilterDropdownOpen)}
                className={`px-3 py-2.5 rounded-xl border shadow-sm transition-all flex items-center gap-2 text-sm font-medium relative
                  ${staffTypeFilter !== 'all'
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                title="Filter Staff by Type"
              >
                <Filter size={16} />
                <span>{staffTypeFilter === 'all' ? 'Staff Type' : staffTypeFilter === 'teaching' ? 'Teaching' : staffTypeFilter === 'class-incharge' ? 'Class Incharge' : 'Non-Teaching'}</span>
                {staffTypeFilter !== 'all' && (
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-rose-500 rounded-full border-2 border-white" />
                )}
              </button>

              {isFilterDropdownOpen && (
                <div className="absolute left-0 mt-2 w-48 bg-white dark:bg-slate-900 rounded-xl shadow-lg border border-slate-100 dark:border-slate-800 p-2 z-50 animate-fade-in-up">
                  <div className="flex flex-col space-y-1">
                    <button
                      onClick={() => { setStaffTypeFilter('all'); setClassFilter('all'); setIsFilterDropdownOpen(false); }}
                      className={`w-full px-3 py-2 text-left text-sm font-medium rounded-lg transition-colors flex items-center justify-between ${staffTypeFilter === 'all' ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                    >
                      <span>All Staff</span>
                      {staffTypeFilter === 'all' && <CheckCircle2 size={16} className="text-indigo-600" />}
                    </button>
                    <button
                      onClick={() => { setStaffTypeFilter('teaching'); setClassFilter('all'); setIsFilterDropdownOpen(false); }}
                      className={`w-full px-3 py-2 text-left text-sm font-medium rounded-lg transition-colors flex items-center justify-between ${staffTypeFilter === 'teaching' ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                    >
                      <span>Teaching Staff</span>
                      {staffTypeFilter === 'teaching' && <CheckCircle2 size={16} className="text-indigo-600" />}
                    </button>
                    <button
                      onClick={() => { setStaffTypeFilter('non-teaching'); setClassFilter('all'); setIsFilterDropdownOpen(false); }}
                      className={`w-full px-3 py-2 text-left text-sm font-medium rounded-lg transition-colors flex items-center justify-between ${staffTypeFilter === 'non-teaching' ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                    >
                      <span>Non-Teaching Staff</span>
                      {staffTypeFilter === 'non-teaching' && <CheckCircle2 size={16} className="text-indigo-600" />}
                    </button>
                    <button
                      onClick={() => { setStaffTypeFilter('class-incharge'); setClassFilter('all'); setIsFilterDropdownOpen(false); }}
                      className={`w-full px-3 py-2 text-left text-sm font-medium rounded-lg transition-colors flex items-center justify-between ${staffTypeFilter === 'class-incharge' ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                    >
                      <span>Class Incharge</span>
                      {staffTypeFilter === 'class-incharge' && <CheckCircle2 size={16} className="text-indigo-600" />}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="h-6 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block mx-1"></div>
            <select
              value={rowsPerPage}
              onChange={(e) => setRowsPerPage(Number(e.target.value))}
              className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
              <option value={10}>10 rows</option>
              <option value={20}>20 rows</option>
              <option value={50}>50 rows</option>
            </select>
          </div>
        </div>

        {selectedFilterClass && (
          <div className="px-6 py-2.5 bg-indigo-50/60 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
            Class incharges of {selectedFilterClass.name}
            {Array.isArray(selectedFilterClass.sections) && selectedFilterClass.sections.length > 0
              ? ` - Sections ${selectedFilterClass.sections.map(sec => (typeof sec === 'object' ? sec.name : sec)).filter(Boolean).join(', ')}`
              : ''}
            {' '}({filteredStaff.length} found)
          </div>
        )}

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider font-semibold">
                <th className="p-4 pl-6">Staff Name</th>
                <th className="p-4">Contact</th>
                <th className="p-4">Class Assignments</th>
                <th className="p-4 pr-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {paginatedStaff.length === 0 ? (
                <tr>
                  <td colSpan="4" className="p-12 text-center text-slate-500 dark:text-slate-400">
                    <ShieldCheck size={48} className="mx-auto mb-4 text-slate-300" />
                    <p className="text-lg font-medium text-slate-900 dark:text-white mb-1">
                      {!isCurrentYear && yearSetup?.status === 'SETUP_REQUIRED'
                        ? `No staff roster prepared for ${(setupAcademicYear || selectedYear)?.label} yet.`
                        : 'No staff members found'}
                    </p>
                    <p>{selectedFilterClass
                      ? `No class incharge is assigned for ${selectedFilterClass.name} yet.`
                      : (!isCurrentYear && yearSetup?.status === 'SETUP_REQUIRED'
                        ? 'Use "Prepare Staff" above to load the previous year roster and confirm continuing faculty.'
                        : 'Generate a teacher invite link to start onboarding your faculty.')}</p>
                  </td>
                </tr>
              ) : (
                paginatedStaff.map((member) => {
                  const name = member.name || `${member.firstName} ${member.lastName}`;
                  const rawAssignedClassIds = Array.isArray(member.assignedSectionIds) && member.assignedSectionIds.length > 0
                    ? Array.from(new Set(member.assignedSectionIds.filter(Boolean)))
                    : (member.assignedClassId ? [member.assignedClassId] : []);
                  const assignedSectionSet = new Set(rawAssignedClassIds);
                  const assignedClassIds = rawAssignedClassIds.filter((cid) => {
                    if (getClassName(cid, member) === 'Unassigned') return false;
                    const parentCls = (classes || []).find((c) => c.id === cid);
                    if (!parentCls || !Array.isArray(parentCls.sections) || parentCls.sections.length === 0) {
                      return true;
                    }
                    return !parentCls.sections.some((sec) => sec && assignedSectionSet.has(sec.id));
                  });
                  const yearClassTeacherUnits = filterSectionOverriddenClassUnits(member.yearAssignments?.classTeacherUnits);
                  const isAssigned = yearClassTeacherUnits.length > 0 || assignedClassIds.length > 0;

                  return (
                    <tr key={member.id} className="hover:bg-slate-50/50 transition-colors">
                      <td className="p-4 pl-6">
                        <div className="flex items-center gap-4">
                          <div className="w-10 h-10 shrink-0 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-sm">
                            {name.charAt(0)}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-900 dark:text-white leading-snug">
                                {name}
                              </span>
                              <span
                                data-testid={`staff-status-${member.id}`}
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider ${getStaffStatusBadgeClass(member.status)}`}
                              >
                                {member.status || 'Active'}
                              </span>
                              {member.rosterStatus && ROSTER_BADGE[member.rosterStatus] && (
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${ROSTER_BADGE[member.rosterStatus].cls}`}>
                                  {ROSTER_BADGE[member.rosterStatus].label}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                          <Mail size={14} className="text-slate-400 dark:text-slate-300" />
                          {member.email}
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="flex flex-wrap gap-1.5 max-w-[280px]">
                          {yearClassTeacherUnits.length > 0 ? (
                            yearClassTeacherUnits.map((u, idx) => (
                              <span key={`yct-${idx}`} className="inline-flex items-center px-2 py-0.5 rounded border border-primary-200/60 bg-primary-50/50 text-primary-700 text-[11px] font-semibold uppercase tracking-wide">
                                {u.label} (Class Incharge)
                              </span>
                            ))
                          ) : (
                            assignedClassIds.map(cid => (
                              <span key={`class-${cid}`} className="inline-flex items-center px-2 py-0.5 rounded border border-primary-200/60 bg-primary-50/50 text-primary-700 text-[11px] font-semibold uppercase tracking-wide">
                                {getClassName(cid, member)} (Class Incharge)
                              </span>
                            ))
                          )}
                          {Array.isArray(member.yearAssignments?.subjects) && member.yearAssignments.subjects.length > 0 ? (
                            member.yearAssignments.subjects.map(sub => (
                              <span key={`ysub-${sub.id}`} className="inline-flex items-center px-2 py-0.5 rounded border border-indigo-200/60 bg-indigo-50/50 text-indigo-700 text-[11px] font-semibold uppercase tracking-wide">
                                {sub.name} (Subj)
                              </span>
                            ))
                          ) : (
                            normalizeSubjectUnitIds(member.subjectClassIds, classes).filter(id => getClassName(id, member) !== 'Unassigned').map(id => (
                              <span key={id} className="inline-flex items-center px-2 py-0.5 rounded border border-indigo-200/60 bg-indigo-50/50 text-indigo-700 text-[11px] font-semibold uppercase tracking-wide">
                                {getClassName(id, member)} (Subj)
                              </span>
                            ))
                          )}
                          {!isAssigned &&
                            (!member.subjectClassIds || member.subjectClassIds.length === 0) &&
                            (!member.yearAssignments?.classTeacherUnits?.length) &&
                            (!member.yearAssignments?.subjects?.length) && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded border border-slate-200/60 bg-slate-50/50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 text-[11px] font-semibold uppercase tracking-wide">
                                Unassigned
                              </span>
                            )}
                        </div>
                      </td>
                      <td className="p-4 pr-6 text-right">
                        <div className="flex justify-end gap-2">
                          {!member.isRegistered && (
                            <button
                              onClick={() => {
                                const inviteUrl = `${window.location.origin}/register/teacher/${schoolId}?id=${member.id}&email=${encodeURIComponent(member.email || '')}&empId=${encodeURIComponent(member.staffId || member.employeeId || '')}`;
                                navigator.clipboard.writeText(inviteUrl);
                                toast.success(`Registration link copied for ${member.name || member.firstName}!`);
                              }}
                              className="p-2 text-slate-500 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title="Copy Teacher Registration Link"
                            >
                              <LinkIcon size={18} />
                            </button>
                          )}
                          <button
                            onClick={() => {
                              setSelectedStaffToView(member);
                              setAddStaffActiveTab('Personal Details');
                              setIsStaffEditMode(false);
                              setEditStaffData(null);
                              setEditStaffErrors({});
                              setEditStaffDocFiles({});
                              setViewStaffModalOpen(true);
                            }}
                            className="p-2 text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                            title="View Details"
                          >
                            <Eye size={18} />
                          </button>
                          {!isReadOnly && canDeactivateStaff(member, hasEditPermission) && (
                            <button
                              onClick={() => setConfirmStatusModalState({
                                isOpen: true,
                                id: member.id,
                                name,
                                targetStatus: 'Inactive'
                              })}
                              className="p-2 text-slate-500 dark:text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title="Deactivate Staff Member"
                              aria-label="Deactivate Staff Member"
                            >
                              <UserX size={18} />
                            </button>
                          )}
                          {!isReadOnly && canReactivateStaff(member, hasEditPermission) && (
                            <button
                              onClick={() => setConfirmStatusModalState({
                                isOpen: true,
                                id: member.id,
                                name,
                                targetStatus: 'Active'
                              })}
                              className="p-2 text-slate-500 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title="Reactivate Staff Member"
                              aria-label="Reactivate Staff Member"
                            >
                              <UserCheck size={18} />
                            </button>
                          )}
                          {!isReadOnly && hasDeletePermission && (
                            <button
                              onClick={() => setConfirmDeleteState({ isOpen: true, id: member.id, name: member.name || `${member.firstName} ${member.lastName}` })}
                              className="p-2 text-slate-500 dark:text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title="Delete Staff Member"
                            >
                              <Trash size={18} />
                            </button>
                          )}
                          {effectiveCanEdit && isCurrentYear && (
                            <button
                              onClick={() => openAssignModal(member)}
                              className="px-2.5 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors"
                            >
                              {isAssigned ? 'Edit' : 'Assign'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        {totalPages > 1 && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between bg-slate-50 dark:bg-slate-800 rounded-b-3xl">
            <span className="text-sm text-slate-500 dark:text-slate-400">
              Showing {(currentPage - 1) * rowsPerPage + 1} to {Math.min(currentPage * rowsPerPage, filteredStaff.length)} of {filteredStaff.length} entries
            </span>
            <div className="flex gap-2">
              <button
                onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                disabled={currentPage === 1}
                className="px-3 py-1.5 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 disabled:opacity-50 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Previous
              </button>
              <div className="flex items-center justify-center px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                Page {currentPage} of {totalPages}
              </div>
              <button
                onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                disabled={currentPage === totalPages}
                className="px-3 py-1.5 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 disabled:opacity-50 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Assignment Modal */}
      {assignModalOpen && selectedStaff && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4 sm:p-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">Assign Class</h2>
              <button onClick={closeAssignModal} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                <X size={20} />
              </button>
            </div>

            <div className="p-6 flex-1 overflow-y-auto custom-scrollbar">
              <p className="text-slate-600 dark:text-slate-300 mb-6">
                Manage assignments for <span className="font-bold text-slate-900 dark:text-white">{selectedStaff.name || selectedStaff.firstName}</span>.
              </p>

              <div className="space-y-6">
                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Class Teacher Assignments (Optional)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800">
                    {flattenedClasses.map(fc => {
                      const teachingUnitId = fc.sectionId || fc.classId;
                      const isChecked = selectedSectionIds.includes(teachingUnitId);
                      return (
                        <label key={`cls-${fc.id || teachingUnitId}`} className="flex items-center gap-2 p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                if (!selectedSectionIds.includes(teachingUnitId)) {
                                  setSelectedSectionIds([...selectedSectionIds, teachingUnitId]);
                                }
                              } else {
                                setSelectedSectionIds(selectedSectionIds.filter(id => id !== teachingUnitId));
                              }
                            }}
                            className="w-4 h-4 text-primary-600 rounded border-slate-300 dark:border-slate-600 focus:ring-primary-500"
                          />
                          <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{fc.displayName}</span>
                        </label>
                      );
                    })}
                    {flattenedClasses.length === 0 && <span className="text-sm text-slate-500 dark:text-slate-400 italic p-2">No classes available.</span>}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Subject Teacher Assignments</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800">
                    {flattenedClasses.map(fc => {
                      const storedId = fc.sectionId || fc.classId;
                      const isChecked = selectedSubjectClassIds.includes(storedId);
                      return (
                        <label key={`subj-${fc.id || storedId}`} className="flex items-center gap-2 p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                if (!selectedSubjectClassIds.includes(storedId)) {
                                  setSelectedSubjectClassIds([...selectedSubjectClassIds, storedId]);
                                }
                              } else {
                                setSelectedSubjectClassIds(selectedSubjectClassIds.filter(id => id !== storedId));
                              }
                            }}
                            className="w-4 h-4 text-primary-600 rounded border-slate-300 dark:border-slate-600 focus:ring-primary-500"
                          />
                          <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{fc.displayName}</span>
                        </label>
                      );
                    })}
                    {flattenedClasses.length === 0 && <span className="text-sm text-slate-500 dark:text-slate-400 italic p-2">No classes available.</span>}
                  </div>
                </div>

                {classes.length === 0 && (
                  <p className="text-xs text-amber-600 mt-2 bg-amber-50 p-3 rounded-lg border border-amber-200">
                    No classes have been created yet. Please create classes in Class Management first.
                  </p>
                )}

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Subject Specializations</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800">
                    {subjectsLoading && (
                      <div className="col-span-full p-3 text-center text-sm text-slate-500 dark:text-slate-400">
                        Loading subjects...
                      </div>
                    )}
                    {!subjectsLoading && subjectsError && (
                      <div className="col-span-full p-3 text-center text-sm text-red-500 dark:text-red-400">
                        Failed to load subjects. Please refresh the page.
                      </div>
                    )}
                    {!subjectsLoading && !subjectsError && subjects.map(s => (
                      <label key={`spec-${s.id}`} className="flex items-center gap-2 p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedSubjectIds.includes(s.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedSubjectIds(prev => Array.from(new Set([...prev, s.id])));
                            } else {
                              setSelectedSubjectIds(prev => prev.filter(id => id !== s.id));
                            }
                          }}
                          className="w-4 h-4 text-primary-600 rounded border-slate-300 dark:border-slate-600 focus:ring-primary-500"
                        />
                        <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{s.name} {s.code ? `(${s.code})` : ''}</span>
                      </label>
                    ))}
                    {!subjectsLoading && !subjectsError && subjects.length === 0 && (
                      <span className="col-span-full text-sm text-slate-500 dark:text-slate-400 italic p-2">
                        No subjects available.
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
              <button
                onClick={closeAssignModal}
                className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleAssign}
                disabled={saving || classes.length === 0 || !subjectsLoaded || Boolean(subjectsError)}
                className="px-6 py-2.5 bg-primary-600 text-white font-bold hover:bg-primary-700 rounded-xl shadow-sm disabled:opacity-50 transition-colors"
              >
                {saving ? 'Saving...' : 'Save Assignment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upload Document / Bulk Import Modal */}
      {uploadModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4 sm:p-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <FileText className="text-primary-600" />
                {selectedStaffForUpload ? 'Upload Document' : 'Bulk Import Staff'}
              </h2>
              <button onClick={() => setUploadModalOpen(false)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                <X size={20} />
              </button>
            </div>

            <div className="p-6 flex-1 overflow-y-auto custom-scrollbar">
              {selectedStaffForUpload ? (
                <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                  Upload a document (e.g. Resume, ID) for <span className="font-bold text-slate-900 dark:text-white">{selectedStaffForUpload.name || selectedStaffForUpload.firstName}</span>.
                  <br /><span className="text-xs text-slate-400 dark:text-slate-300 mt-1 block">File will be securely stored in: {schoolName}/Teachers/...</span>
                </p>
              ) : (
                <div className="mb-4">
                  <p className="text-sm text-slate-600 dark:text-slate-300 mb-2">
                    Upload an Excel (.xlsx) or CSV file to bulk import staff.
                  </p>
                  <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3 mb-3 text-xs">
                    <p className="font-bold text-slate-700 dark:text-slate-200 mb-1">Required Columns:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {['Full Name', 'Email Address'].map(col => (
                        <span key={col} className="bg-red-100 text-red-700 font-semibold px-2 py-0.5 rounded-md">{col} *</span>
                      ))}
                    </div>
                    <p className="font-bold text-slate-700 dark:text-slate-200 mt-2 mb-1">Optional (all other columns supported):</p>
                    <div className="flex flex-wrap gap-1.5">
                      {['Staff ID', 'Mobile Number', 'Gender', 'Date of Birth', 'Blood Group', 'Role', 'Staff Type', 'Assigned Class', 'Subject Classes', 'Aadhar Number', 'PAN Number', 'PF Number', 'Bank Account Number'].map(col => (
                        <span key={col} className="bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium px-2 py-0.5 rounded-md">{col}</span>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const headers = ['Staff ID', 'Full Name', 'Date of Birth', 'Gender', 'Nationality', 'Marital Status', 'Blood Group', 'Aadhar Number', 'Languages Known', 'Mobile Number', 'Email Address', 'Role', 'Staff Type', 'Assigned Class', 'Subject Classes', 'Residential Address', 'Emergency Contact Details', 'Father Name/Guardian Name', 'Highest Qualification', 'Degree(s) and Specialization', 'University/College Name', 'Year of Passing', 'Previous Experience (Years)', 'Previous School/Organization', 'Subject Specialization', 'Grades/Classes Handled', 'Certifications', 'Government-issued ID', 'Tax Identification Details (PAN)', 'PF Number', 'ESIC Number', 'UAN Number', 'Bank Account Number', 'Bank Name and Branch', 'IFSC Code', 'PAN Number'];
                      const sampleRow = ['STF001', 'John Doe', '1990-01-15', 'Male', 'Indian', 'Single', 'A+', '1234-5678-9012', 'English, Hindi', '9876543210', 'john.doe@school.com', 'Teacher', 'teaching', 'Grade 10 - A', 'Grade 10 - A, Grade 10 - B', '123 Main St, City', 'Jane Doe - 9876500000', 'Robert Doe', 'M.Sc Education', 'B.Ed, Mathematics', 'Delhi University', '2015', '5', 'ABC School', 'Mathematics', '9, 10, 11', 'B.Ed', 'Aadhaar', 'ABCDE1234F', 'PF123456', 'ESIC789', 'UAN456', '123456789012', 'State Bank, Main Branch', 'SBIN0001234', 'ABCDE1234F'];
                      const ws = XLSX.utils.aoa_to_sheet([headers, sampleRow]);
                      const wb = XLSX.utils.book_new();
                      XLSX.utils.book_append_sheet(wb, ws, 'Staff Import');
                      XLSX.writeFile(wb, 'staff_import_template.xlsx');
                    }}
                    className="flex items-center gap-2 text-xs font-semibold text-primary-600 hover:text-primary-800 hover:underline"
                  >
                    <Download size={14} /> Download Full Template (36 columns)
                  </button>
                </div>
              )}

              <div className="border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl p-8 bg-slate-50 dark:bg-slate-800 relative overflow-hidden group hover:border-primary-400 dark:hover:border-slate-700 hover:bg-primary-50 dark:hover:bg-slate-800 transition-all text-center">
                <input
                  type="file"
                  accept={selectedStaffForUpload ? "image/*, .pdf" : ".xlsx, .csv"}
                  onChange={(e) => setUploadFile(e.target.files[0])}
                  className="absolute inset-0 opacity-0 cursor-pointer z-10"
                />
                <UploadCloud size={32} className={`mx-auto mb-3 ${uploadFile ? 'text-green-500' : 'text-slate-400 dark:text-slate-300 group-hover:text-primary-500'}`} />
                {uploadFile ? (
                  <div>
                    <p className="font-semibold text-green-700 text-sm truncate">{uploadFile.name}</p>
                    <p className="text-xs text-green-600 mt-1">Ready to upload</p>
                  </div>
                ) : (
                  <div>
                    <p className="font-semibold text-slate-700 dark:text-slate-200 text-sm">Click or drag file to upload</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{selectedStaffForUpload ? 'PDF, JPG, PNG up to 10MB' : 'Excel or CSV file'}</p>
                  </div>
                )}
              </div>
            </div>

            <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setUploadModalOpen(false)}
                className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleUpload}
                disabled={uploading || !uploadFile}
                className="px-6 py-2.5 bg-primary-600 text-white font-bold hover:bg-primary-700 rounded-xl shadow-sm disabled:opacity-50 transition-colors flex items-center gap-2"
              >
                {uploading ? 'Uploading...' : 'Upload File'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Staff Modal */}
      {addStaffModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4 sm:p-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-4xl shadow-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <UserPlus className="text-indigo-600" />
                Add Staff Member
              </h2>
              <button onClick={() => setAddStaffModalOpen(false)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                <X size={20} />
              </button>
            </div>

            {/* Custom CSS to hide scrollbars cleanly */}
            <style dangerouslySetInnerHTML={{
              __html: `
              .hide-scrollbar::-webkit-scrollbar {
                display: none;
              }
              .hide-scrollbar {
                -ms-overflow-style: none;
                scrollbar-width: none;
              }
            `}} />

            {/* Tabbed Navigation */}
            <div className="flex border-b border-slate-200 dark:border-slate-700 overflow-x-auto bg-white dark:bg-slate-900 shrink-0 hide-scrollbar scroll-smooth">
              <div className="flex w-full justify-start items-center">
                {addStaffTabs.map(({ id, label, icon: TabIcon }) => {
                  const isActive = addStaffActiveTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      ref={isActive ? activeTabRef : null}
                      onClick={() => setAddStaffActiveTab(id)}
                      aria-selected={isActive}
                      role="tab"
                      className={`relative py-3.5 px-5 text-xs font-bold whitespace-nowrap transition-all duration-200 flex-shrink-0 focus:outline-none flex items-center gap-2 ${isActive
                        ? 'text-indigo-600 dark:text-indigo-400 font-extrabold bg-indigo-50/50 dark:bg-slate-800/60'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                    >
                      <TabIcon size={16} className={isActive ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 dark:text-slate-500'} />
                      <span>{label}</span>
                      {isActive && (
                        <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 dark:bg-indigo-400 rounded-full animate-fade-in" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-6 flex-1 overflow-y-auto custom-scrollbar space-y-6">
              {/* Tab Content: Personal */}
              {addStaffActiveTab === 'Personal' && (
                <div className="space-y-4 animate-fade-in">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Staff ID *</label>
                      <input
                        type="text"
                        value={newStaff.staffId}
                        onChange={(e) => setNewStaff({ ...newStaff, staffId: e.target.value })}
                        placeholder="e.g. ST1001"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.staffId ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.staffId && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.staffId}</span>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">First Name *</label>
                      <input
                        type="text"
                        value={newStaff.firstName}
                        onChange={(e) => setNewStaff({ ...newStaff, firstName: e.target.value })}
                        placeholder="e.g. John"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.firstName ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.firstName && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.firstName}</span>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Last Name *</label>
                      <input
                        type="text"
                        value={newStaff.lastName}
                        onChange={(e) => setNewStaff({ ...newStaff, lastName: e.target.value })}
                        placeholder="e.g. Doe"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.lastName ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.lastName && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.lastName}</span>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Email Address *</label>
                      <input
                        type="email"
                        value={newStaff.email}
                        onChange={(e) => setNewStaff({ ...newStaff, email: e.target.value })}
                        placeholder="john.doe@example.com"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.email ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.email && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.email}</span>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Mobile Number</label>
                      <input
                        type="text"
                        value={newStaff.mobileNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, mobileNumber: e.target.value })}
                        placeholder="e.g. 9876543210"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.mobileNumber ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.mobileNumber && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.mobileNumber}</span>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Date of Birth</label>
                      <input
                        type="date"
                        value={newStaff.dob}
                        onChange={(e) => setNewStaff({ ...newStaff, dob: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Gender</label>
                      <select
                        value={normalizeGender(newStaff.gender, 'Male')}
                        onChange={(e) => setNewStaff({ ...newStaff, gender: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      >
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Nationality</label>
                      <input
                        type="text"
                        value={newStaff.nationality}
                        onChange={(e) => setNewStaff({ ...newStaff, nationality: e.target.value })}
                        placeholder="e.g. Indian"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Marital Status</label>
                      <select
                        value={newStaff.maritalStatus}
                        onChange={(e) => setNewStaff({ ...newStaff, maritalStatus: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      >
                        <option value="Single">Single</option>
                        <option value="Married">Married</option>
                        <option value="Divorced">Divorced</option>
                        <option value="Widowed">Widowed</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Blood Group</label>
                      <input
                        type="text"
                        value={newStaff.bloodGroup}
                        onChange={(e) => setNewStaff({ ...newStaff, bloodGroup: e.target.value })}
                        placeholder="e.g. O+, A-"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Father / Guardian Name</label>
                      <input
                        type="text"
                        value={newStaff.fatherGuardianName}
                        onChange={(e) => setNewStaff({ ...newStaff, fatherGuardianName: e.target.value })}
                        placeholder="Father or Guardian Name"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Emergency Contact Details</label>
                      <input
                        type="text"
                        value={newStaff.emergencyContact}
                        onChange={(e) => setNewStaff({ ...newStaff, emergencyContact: e.target.value })}
                        placeholder="Emergency Mobile No."
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.emergencyContact ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.emergencyContact && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.emergencyContact}</span>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="col-span-1 sm:col-span-3">
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Assigned Role *</label>
                      <select
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val) {
                            // One role per staff member: selecting a role REPLACES the current one
                            setNewStaff({ ...newStaff, roles: [val], role: val, designation: syncDesignationWithRole(newStaff.designation, val) });
                          }
                          e.target.value = ''; // reset selection
                        }}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm cursor-pointer"
                      >
                        <option value="">-- Change role --</option>
                        {allRoles.map(roleOption => {
                          const currentRoles = newStaff.roles || (newStaff.role ? [newStaff.role] : ['Staffs']);
                          const isAssigned = currentRoles.includes(roleOption);
                          return (
                            <option key={roleOption} value={roleOption} disabled={isAssigned}>
                              {roleOption} {isAssigned ? '(Current)' : ''}
                            </option>
                          );
                        })}
                      </select>

                      {/* Render assigned roles as tags */}
                      <div className="flex flex-wrap gap-2 mt-2">
                        {(newStaff.roles || (newStaff.role ? [newStaff.role] : ['Staffs'])).map(role => (
                          <span key={role} className="inline-flex items-center gap-1.5 px-3 py-1 bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-bold rounded-xl uppercase tracking-wider">
                            {role}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Assign Classes / Sections (Optional)</label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto p-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800">
                        {flattenedClasses.map(fc => {
                          const teachingUnitId = fc.sectionId || fc.classId;
                          const currentIds = Array.isArray(newStaff.assignedSectionIds) && newStaff.assignedSectionIds.length > 0
                            ? newStaff.assignedSectionIds
                            : (newStaff.assignedClassId ? [newStaff.assignedClassId] : []);
                          const isChecked = currentIds.includes(teachingUnitId);
                          return (
                            <label key={`new-cls-${fc.id || teachingUnitId}`} className="flex items-center gap-2 p-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg cursor-pointer">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  const next = e.target.checked
                                    ? Array.from(new Set([...currentIds, teachingUnitId]))
                                    : currentIds.filter(id => id !== teachingUnitId);
                                  setNewStaff({
                                    ...newStaff,
                                    assignedSectionIds: next,
                                    assignedClassId: next[0] || ''
                                  });
                                }}
                                className="w-4 h-4 text-primary-600 rounded border-slate-300 dark:border-slate-600 focus:ring-primary-500"
                              />
                              <span className="text-xs font-medium text-slate-700 dark:text-slate-200">{fc.displayName}</span>
                            </label>
                          );
                        })}
                        {flattenedClasses.length === 0 && <span className="text-xs text-slate-500 dark:text-slate-400 italic p-1">No classes available.</span>}
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Staff Type *</label>
                      <select
                        value={newStaff.staff_type}
                        onChange={(e) => setNewStaff({ ...newStaff, staff_type: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      >
                        <option value="teaching">Teaching Staff</option>
                        <option value="non-teaching">Non-Teaching Staff</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Languages Known</label>
                      <input
                        type="text"
                        value={newStaff.languagesKnown}
                        onChange={(e) => setNewStaff({ ...newStaff, languagesKnown: e.target.value })}
                        placeholder="e.g. English, Hindi, Tamil (comma separated)"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Residential Address</label>
                      <textarea
                        rows={2}
                        value={newStaff.residentialAddress}
                        onChange={(e) => setNewStaff({ ...newStaff, residentialAddress: e.target.value })}
                        placeholder="Full Residential Address"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Tab Content: Educational */}
              {addStaffActiveTab === 'Educational' && (
                <div className="space-y-4 animate-fade-in">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Highest Qualification</label>
                      <input
                        type="text"
                        value={newStaff.highestQualification}
                        onChange={(e) => setNewStaff({ ...newStaff, highestQualification: e.target.value })}
                        placeholder="e.g. Master of Arts"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Degree(s) and Specialization</label>
                      <input
                        type="text"
                        value={newStaff.degreeSpecialization}
                        onChange={(e) => setNewStaff({ ...newStaff, degreeSpecialization: e.target.value })}
                        placeholder="e.g. B.Ed in English Literature"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">University / College Name</label>
                      <input
                        type="text"
                        value={newStaff.universityName}
                        onChange={(e) => setNewStaff({ ...newStaff, universityName: e.target.value })}
                        placeholder="e.g. University of Delhi"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Year of Passing</label>
                      <input
                        type="number"
                        value={newStaff.yearOfPassing}
                        onChange={(e) => setNewStaff({ ...newStaff, yearOfPassing: e.target.value })}
                        placeholder="e.g. 2018"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.yearOfPassing ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.yearOfPassing && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.yearOfPassing}</span>}
                    </div>
                  </div>
                </div>
              )}

              {/* Tab Content: Professional */}
              {addStaffActiveTab === 'Professional' && (
                <div className="space-y-4 animate-fade-in">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Previous Experience (Years)</label>
                      <input
                        type="number"
                        value={newStaff.previousExperience}
                        onChange={(e) => setNewStaff({ ...newStaff, previousExperience: e.target.value })}
                        placeholder="e.g. 3"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.previousExperience ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.previousExperience && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.previousExperience}</span>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Previous School / Organization</label>
                      <input
                        type="text"
                        value={newStaff.previousOrganization}
                        onChange={(e) => setNewStaff({ ...newStaff, previousOrganization: e.target.value })}
                        placeholder="Previous School Name"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Subject Specialization</label>
                      <input
                        type="text"
                        value={newStaff.subjectSpecialization}
                        onChange={(e) => setNewStaff({ ...newStaff, subjectSpecialization: e.target.value })}
                        placeholder="e.g. English Literature, Physics"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Grades / Classes Handled</label>
                      <input
                        type="text"
                        value={newStaff.gradesClassesHandled}
                        onChange={(e) => setNewStaff({ ...newStaff, gradesClassesHandled: e.target.value })}
                        placeholder="e.g. Class 9, Class 10 (comma separated)"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Professional Certifications</label>
                      <input
                        type="text"
                        value={newStaff.professionalCertifications}
                        onChange={(e) => setNewStaff({ ...newStaff, professionalCertifications: e.target.value })}
                        placeholder="e.g. TEFL, CBSE In-Service Training"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Tab Content: Government & Identity */}
              {addStaffActiveTab === 'Government & Identity' && (
                <div className="space-y-4 animate-fade-in">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Government-Issued ID Type</label>
                      <select
                        value={newStaff.govtIdType}
                        onChange={(e) => setNewStaff({ ...newStaff, govtIdType: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      >
                        <option value="Aadhaar">Aadhaar Card</option>
                        <option value="PAN">PAN Card</option>
                        <option value="Passport">Passport</option>
                        <option value="VoterID">Voter ID Card</option>
                        <option value="DrivingLicense">Driving License</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Government-Issued ID Number</label>
                      <input
                        type="text"
                        value={newStaff.govtIdNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, govtIdNumber: e.target.value })}
                        placeholder="ID Document Number"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Aadhaar Number (12 digits)</label>
                      <input
                        type="text"
                        value={newStaff.aadharNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, aadharNumber: e.target.value })}
                        placeholder="e.g. 123456789012"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.aadharNumber ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.aadharNumber && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.aadharNumber}</span>}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">PAN Number</label>
                      <input
                        type="text"
                        value={newStaff.panNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, panNumber: e.target.value })}
                        placeholder="e.g. ABCDE1234F"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.panNumber ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.panNumber && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.panNumber}</span>}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Tax Identification Details (if different)</label>
                    <input
                      type="text"
                      value={newStaff.taxIdDetails}
                      onChange={(e) => setNewStaff({ ...newStaff, taxIdDetails: e.target.value })}
                      placeholder="Tax ID particulars"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                    />
                  </div>
                </div>
              )}

              {/* Tab Content: Employment */}
              {addStaffActiveTab === 'Employment' && (
                <div className="space-y-4 animate-fade-in">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">PF Number</label>
                      <input
                        type="text"
                        value={newStaff.pfNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, pfNumber: e.target.value })}
                        placeholder="Provident Fund Number"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">ESIC Number</label>
                      <input
                        type="text"
                        value={newStaff.esicNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, esicNumber: e.target.value })}
                        placeholder="ESIC Registration Number"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">UAN Number</label>
                      <input
                        type="text"
                        value={newStaff.uanNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, uanNumber: e.target.value })}
                        placeholder="Universal Account Number"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Tab Content: Banking */}
              {addStaffActiveTab === 'Banking' && (
                <div className="space-y-4 animate-fade-in">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Bank Name</label>
                      <input
                        type="text"
                        value={newStaff.bankName}
                        onChange={(e) => setNewStaff({ ...newStaff, bankName: e.target.value })}
                        placeholder="e.g. State Bank of India"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Bank Account Number</label>
                      <input
                        type="text"
                        value={newStaff.bankAccountNumber}
                        onChange={(e) => setNewStaff({ ...newStaff, bankAccountNumber: e.target.value })}
                        placeholder="Digits only"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.bankAccountNumber ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.bankAccountNumber && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.bankAccountNumber}</span>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Branch Name</label>
                      <input
                        type="text"
                        value={newStaff.branchName}
                        onChange={(e) => setNewStaff({ ...newStaff, branchName: e.target.value })}
                        placeholder="e.g. Connaught Place Branch"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">IFSC Code</label>
                      <input
                        type="text"
                        value={newStaff.ifscCode}
                        onChange={(e) => setNewStaff({ ...newStaff, ifscCode: e.target.value })}
                        placeholder="e.g. SBIN0001234"
                        className={`w-full px-3 py-2 rounded-xl border bg-white dark:bg-slate-900 focus:ring-2 focus:ring-primary-500 text-sm ${addStaffErrors.ifscCode ? 'border-red-500 focus:ring-red-500' : 'border-slate-200 dark:border-slate-700'}`}
                      />
                      {addStaffErrors.ifscCode && <span className="text-red-500 text-xs mt-1 block">{addStaffErrors.ifscCode}</span>}
                    </div>
                  </div>
                </div>
              )}

              {/* Tab Content: Uploads */}
              {addStaffActiveTab === 'Uploads' && (
                <div className="space-y-4 animate-fade-in">
                  {/* Photo upload */}
                  <div className="border border-slate-200 dark:border-slate-700 rounded-2xl p-4 bg-slate-50/50 dark:bg-slate-800/50">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <label className="text-xs font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Photograph (JPG/PNG)</label>
                      <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 dark:bg-slate-800 border border-indigo-200 dark:border-slate-700 text-indigo-700 dark:text-indigo-300 rounded-xl text-xs font-bold hover:bg-indigo-100 dark:hover:bg-slate-700 cursor-pointer transition-colors shadow-sm">
                        <UploadCloud size={14} />
                        <span>{addStaffFiles.photo ? 'Change Photo' : 'Select Photo'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => {
                            if (e.target.files && e.target.files[0]) {
                              setAddStaffFiles(prev => ({ ...prev, photo: e.target.files[0] }));
                            }
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                    {addStaffFiles.photo ? (
                      <div className="mt-2 flex items-center justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 text-xs shadow-sm">
                        <span className="truncate text-slate-700 dark:text-slate-200 font-semibold">{addStaffFiles.photo.name}</span>
                        <button
                          type="button"
                          onClick={() => setAddStaffFiles(prev => ({ ...prev, photo: null }))}
                          className="text-red-500 hover:text-red-700 font-bold px-2 py-1 flex items-center justify-center hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                          title="Remove Photograph"
                        >
                          <Trash size={15} />
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400 dark:text-slate-500 font-medium">No photo selected</p>
                    )}
                  </div>

                  {/* Multi files upload helper */}
                  {[
                    { key: 'academicCertificates', label: 'Academic Certificates (PDF/Images)' },
                    { key: 'markSheets', label: 'Mark Sheets (PDF/Images)' },
                    { key: 'experienceCertificates', label: 'Experience Certificates (PDF/Images)' },
                    { key: 'relievingLetter', label: 'Relieving Letter (PDF/Images)' },
                    { key: 'resume', label: 'Resume / CV (PDF/Images)' },
                    { key: 'referenceLetters', label: 'Reference Letters (PDF/Images)' },
                    { key: 'govtIdDocument', label: 'Government-issued ID Document (PDF/Images)' },
                    { key: 'salarySlips', label: 'Salary Slips (PDF/Images, Optional)' }
                  ].map(({ key, label }) => (
                    <div key={key} className="border border-slate-200 dark:border-slate-700 rounded-2xl p-4 bg-slate-50/50 dark:bg-slate-800/50">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <label className="text-xs font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-wider">{label}</label>
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 dark:bg-slate-800 border border-indigo-200 dark:border-slate-700 text-indigo-700 dark:text-indigo-300 rounded-xl text-xs font-bold hover:bg-indigo-100 dark:hover:bg-slate-700 cursor-pointer transition-colors shadow-sm">
                          <UploadCloud size={14} />
                          <span>Choose Files</span>
                          <input
                            type="file"
                            multiple
                            accept=".pdf, image/*"
                            onChange={(e) => {
                              const selected = Array.from(e.target.files);
                              const validFiles = [];
                              selected.forEach(file => {
                                if (file.size > 3145728 && !file.type.startsWith('audio/')) {
                                  toast.error(`File "${file.name}" exceeds the 3MB limit.`);
                                } else {
                                  validFiles.push(file);
                                }
                              });
                              setAddStaffFiles(prev => ({
                                ...prev,
                                [key]: [...(prev[key] || []), ...validFiles]
                              }));
                              e.target.value = '';
                            }}
                            className="hidden"
                          />
                        </label>
                      </div>
                      {(addStaffFiles[key] || []).length > 0 ? (
                        <div className="mt-2 space-y-1.5">
                          {(addStaffFiles[key] || []).map((file, idx) => (
                            <div key={`${key}_${idx}`} className="flex items-center justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 text-xs shadow-sm">
                              <span className="truncate text-slate-700 dark:text-slate-200 font-semibold">{file.name}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setAddStaffFiles(prev => {
                                    const list = [...prev[key]];
                                    list.splice(idx, 1);
                                    return { ...prev, [key]: list };
                                  });
                                }}
                                className="text-red-500 hover:text-red-700 font-bold px-2 py-1 flex items-center justify-center hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                title="Remove Document"
                              >
                                <Trash size={15} />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400 dark:text-slate-500 font-medium">No files selected</p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Admin-defined fields (Custom Modules > Staff Directory): shown INSIDE the tab whose
                  section they were added to; new sections (no matching tab) get their own tab named after the section. */}
              <CustomFieldsRenderer
                moduleKey="staff"
                targets={addStaffActiveTab === 'Personal' ? ['Personal', 'Address'] : [addStaffActiveTab]}
                variant="compact"
                customData={newStaff.customData}
                onChange={(k, v) => setNewStaff(prev => ({ ...prev, customData: { ...(prev.customData || {}), [k]: v } }))}
              />
            </div>

            <div className="p-4 sm:p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex flex-wrap justify-between items-center gap-3 shrink-0">
              <div className="flex items-center gap-2">
                {addStaffActiveTab !== 'Personal' && (
                  <button
                    type="button"
                    onClick={() => {
                      const tabs = addStaffTabs.map(t => t.id);
                      const idx = tabs.indexOf(addStaffActiveTab);
                      if (idx > 0) setAddStaffActiveTab(tabs[idx - 1]);
                    }}
                    className="px-4 py-2 bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-semibold text-xs rounded-xl hover:bg-slate-100 dark:hover:bg-slate-600 flex items-center gap-1.5 transition-colors shadow-sm"
                  >
                    <ChevronLeft size={16} /> Previous
                  </button>
                )}
                {addStaffActiveTab !== 'Uploads' && (
                  <button
                    type="button"
                    onClick={() => {
                      const tabs = addStaffTabs.map(t => t.id);
                      const idx = tabs.indexOf(addStaffActiveTab);
                      if (idx < tabs.length - 1) setAddStaffActiveTab(tabs[idx + 1]);
                    }}
                    className="px-4 py-2 bg-indigo-50 dark:bg-slate-700 border border-indigo-200 dark:border-slate-600 text-indigo-700 dark:text-indigo-300 font-semibold text-xs rounded-xl hover:bg-indigo-100 dark:hover:bg-slate-600 flex items-center gap-1.5 transition-colors shadow-sm"
                  >
                    Next <ChevronRight size={16} />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setAddStaffModalOpen(false)}
                  className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl text-sm transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleAddStaff}
                  disabled={addingStaff}
                  className="px-6 py-2.5 bg-primary-600 text-white font-bold hover:bg-primary-700 rounded-xl text-sm shadow-sm disabled:opacity-50 transition-colors flex items-center gap-2"
                >
                  {addingStaff ? (
                    <>
                      <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                      <span>Adding...</span>
                    </>
                  ) : (
                    'Add Staff Member'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* View Staff Details Modal */}
      {viewStaffModalOpen && selectedStaffToView && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4 sm:p-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-4xl shadow-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Users className="text-indigo-600" />
                {isStaffEditMode ? 'Edit Staff Details' : 'Staff Details'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  if (isStaffEditMode) {
                    setIsStaffEditMode(false);
                    setEditStaffData(null);
                    setEditStaffErrors({});
                    setEditStaffDocFiles({});
                    setSavingStaffEdit(false);
                  } else {
                    setViewStaffModalOpen(false);
                  }
                }}
                className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            {/* Tabbed details navigation */}
            <div className="flex border-b border-slate-150 overflow-x-auto bg-slate-50/50 dark:bg-slate-800/50 shrink-0 custom-scrollbar">
              {[
                { id: 'Personal Details', label: 'Personal Details' },
                { id: 'Education & Work', label: 'Education & Work' },
                { id: 'Identity & Banking', label: 'Identity & Banking' },
                ...staffUnmatched.map(sec => ({ id: `section:${sec.id}`, label: sec.title || 'Custom' })),
                { id: 'Documents', label: 'Documents' }
              ].map(({ id: tab, label: tabLabel }) => {
                const isTabActive = addStaffActiveTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setAddStaffActiveTab(tab)}
                    className={`px-5 py-3.5 text-sm font-semibold border-b-2 whitespace-nowrap transition-all ${isTabActive
                      ? 'border-indigo-600 text-indigo-700 bg-white dark:bg-slate-900'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                  >
                    {tabLabel}
                  </button>
                );
              })}
            </div>

            <div className="p-6 flex-1 overflow-y-auto custom-scrollbar space-y-6">
              {isStaffEditMode && editStaffData ? (
                /* ── EDIT MODE (tab-driven) ── */
                <div className="animate-fade-in space-y-6">
                  {/* Personal Details Tab */}
                  {(addStaffActiveTab === 'Personal Details' || addStaffActiveTab === 'Personal Info' || addStaffActiveTab === 'Personal') && (
                    <div className="space-y-6 animate-fade-in">
                      <div className="bg-slate-50 dark:bg-slate-800 p-5 rounded-xl border border-slate-200/60">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-4">Personal Details & Contact</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">First Name *</label>
                            <input
                              type="text"
                              value={editStaffData.firstName || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, firstName: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="First Name"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Last Name</label>
                            <input
                              type="text"
                              value={editStaffData.lastName || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, lastName: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="Last Name"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Email Address</label>
                            <input
                              type="email"
                              disabled
                              value={editStaffData.email || selectedStaffToView.email || ''}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 text-slate-500 text-sm cursor-not-allowed"
                              title="System email address cannot be changed directly"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Phone / Mobile</label>
                            <input
                              type="text"
                              value={editStaffData.phone || editStaffData.mobileNumber || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, phone: e.target.value, mobileNumber: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="Phone Number"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Designation</label>
                            <input
                              type="text"
                              value={editStaffData.designation || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, designation: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="e.g. Senior Teacher"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Date of Birth</label>
                            <input
                              type="date"
                              value={editStaffData.dob || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, dob: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Gender</label>
                            <select
                              value={editStaffData.gender || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, gender: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            >
                              <option value="">Select Gender</option>
                              <option value="Male">Male</option>
                              <option value="Female">Female</option>
                              <option value="Other">Other</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Blood Group</label>
                            <select
                              value={editStaffData.bloodGroup || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, bloodGroup: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            >
                              <option value="">Select Blood Group</option>
                              <option value="A+">A+</option>
                              <option value="A-">A-</option>
                              <option value="B+">B+</option>
                              <option value="B-">B-</option>
                              <option value="AB+">AB+</option>
                              <option value="AB-">AB-</option>
                              <option value="O+">O+</option>
                              <option value="O-">O-</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Marital Status</label>
                            <select
                              value={editStaffData.maritalStatus || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, maritalStatus: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            >
                              <option value="">Select Status</option>
                              <option value="Single">Single</option>
                              <option value="Married">Married</option>
                              <option value="Divorced">Divorced</option>
                              <option value="Widowed">Widowed</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Nationality</label>
                            <input
                              type="text"
                              value={editStaffData.nationality || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, nationality: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="e.g. Indian"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Father / Guardian Name</label>
                            <input
                              type="text"
                              value={editStaffData.fatherGuardianName || editStaffData.fatherName || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, fatherGuardianName: e.target.value, fatherName: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="Father / Guardian Name"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Emergency Contact</label>
                            <input
                              type="text"
                              value={editStaffData.emergencyContact || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, emergencyContact: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="Name & Contact Number"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Languages Known</label>
                            <input
                              type="text"
                              value={editStaffData.languagesKnown || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, languagesKnown: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              placeholder="e.g. English, Hindi, Tamil"
                            />
                          </div>
                          <div className="sm:col-span-2 md:col-span-3">
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Residential Address</label>
                            <textarea
                              rows="2"
                              value={editStaffData.residentialAddress || editStaffData.address || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, residentialAddress: e.target.value, address: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 resize-none"
                              placeholder="Complete residential address"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Education & Work Tab */}
                  {addStaffActiveTab === 'Education & Work' && (
                    <div className="space-y-6">
                      {/* Academic Qualifications */}
                      <div className="bg-slate-50 dark:bg-slate-800 p-5 rounded-xl border border-slate-200/60">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-4">Academic Qualifications</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          {[
                            ['highestQualification', 'Highest Qualification', 'e.g. MCA, B.Ed, M.Sc'],
                            ['degreeSpecialization', 'Degree & Specialization', 'e.g. Computer Science'],
                            ['universityName', 'University / College', 'e.g. Bharathiar University'],
                            ['yearOfPassing', 'Year of Passing', 'e.g. 2021']
                          ].map(([field, label, placeholder]) => (
                            <div key={field}>
                              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">{label}</label>
                              <input
                                type="text"
                                placeholder={placeholder}
                                value={editStaffData[field] || ''}
                                onChange={e => setEditStaffData({ ...editStaffData, [field]: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              />
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Professional Experience */}
                      <div className="bg-slate-50 dark:bg-slate-800 p-5 rounded-xl border border-slate-200/60">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-4">Professional Experience</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          {[
                            ['previousExperience', 'Previous Experience (Years)'],
                            ['previousOrganization', 'Previous School / Organization'],
                            ['previousDesignation', 'Previous Designation'],
                            ['subjectsTaughtPreviously', 'Subjects Taught Previously'],
                            ['subjectSpecialization', 'Subject Specialization'],
                            ['gradesClassesHandled', 'Grades / Classes Handled'],
                            ['achievements', 'Achievements'],
                            ['professionalCertifications', 'Professional Certifications']
                          ].map(([field, label]) => (
                            <div key={field}>
                              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">{label}</label>
                              <input
                                type="text"
                                value={editStaffData[field] || ''}
                                onChange={e => setEditStaffData({ ...editStaffData, [field]: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                              />
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Institutional Roles & Classification */}
                      <div className="bg-slate-50 dark:bg-slate-800 p-5 rounded-xl border border-slate-200/60">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-4">Institutional Roles & Classification</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div className="col-span-1 sm:col-span-2">
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Assigned Role *</label>
                            <select
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val) {
                                  // One role per staff member: selecting a role REPLACES the current one
                                  setEditStaffData({ ...editStaffData, roles: [val], role: val, designation: syncDesignationWithRole(editStaffData.designation, val) });
                                }
                                e.target.value = '';
                              }}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 cursor-pointer"
                            >
                              <option value="">-- Change role --</option>
                              {allRoles.map(roleOption => {
                                const currentRoles = editStaffData.roles || (editStaffData.role ? [editStaffData.role] : ['Staffs']);
                                const isAssigned = currentRoles.includes(roleOption);
                                return (
                                  <option key={roleOption} value={roleOption} disabled={isAssigned}>
                                    {roleOption} {isAssigned ? '(Current)' : ''}
                                  </option>
                                );
                              })}
                            </select>

                            {/* Render assigned roles as tags */}
                            <div className="flex flex-wrap gap-2 mt-2">
                              {(editStaffData.roles || (editStaffData.role ? [editStaffData.role] : ['Staffs'])).map(role => (
                                <span key={role} className="inline-flex items-center gap-1.5 px-3 py-1 bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-bold rounded-xl uppercase tracking-wider">
                                  {role}
                                </span>
                              ))}
                            </div>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Staff Type</label>
                            <select
                              value={editStaffData.staff_type || editStaffData.staffType || 'teaching'}
                              onChange={e => setEditStaffData({ ...editStaffData, staff_type: e.target.value, staffType: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            >
                              <option value="teaching">Teaching Staff</option>
                              <option value="non-teaching">Non-Teaching Staff</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Employment Lifecycle Status</label>
                            <select
                              value={editStaffData.status || 'Active'}
                              onChange={e => setEditStaffData({ ...editStaffData, status: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            >
                              <option value="Active">Active</option>
                              <option value="On Leave">On Leave</option>
                              <option value="Inactive">Inactive</option>
                              <option value="Resigned">Resigned</option>
                              <option value="Relieved">Relieved</option>
                              <option value="Terminated">Terminated</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Employment End Date</label>
                            <input
                              type="date"
                              value={editStaffData.employmentEndDate || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, employmentEndDate: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">Exit Reason (if resigned/relieved)</label>
                            <input
                              type="text"
                              placeholder="e.g. Relocated, Retired"
                              value={editStaffData.exitReason || ''}
                              onChange={e => setEditStaffData({ ...editStaffData, exitReason: e.target.value })}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Identity & Banking Tab */}
                  {addStaffActiveTab === 'Identity & Banking' && (
                    <div className="space-y-4">
                      {(userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin') ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          {[
                            ['govtIdType', 'Govt ID Type'], ['govtIdNumber', 'Govt ID Number'],
                            ['aadharNumber', 'Aadhaar Number'], ['panNumber', 'PAN Number'],
                            ['pfNumber', 'PF Number'], ['esicNumber', 'ESIC Number'],
                            ['uanNumber', 'UAN Number'], ['taxIdDetails', 'Tax ID Details'],
                            ['bankName', 'Bank Name & Branch'], ['bankAccountNumber', 'Account Number'],
                            ['branchName', 'Branch Name'], ['ifscCode', 'IFSC Code']
                          ].map(([field, label]) => (
                            <div key={field}>
                              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-1">{label}</label>
                              <input type="text" value={editStaffData[field] || ''} onChange={e => setEditStaffData({ ...editStaffData, [field]: e.target.value })} className={`w-full px-3 py-2 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 ${editStaffErrors[field] ? 'border-red-400 bg-red-50' : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'}`} />
                              {editStaffErrors[field] && <p className="text-red-500 text-xs mt-1">{editStaffErrors[field]}</p>}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="p-4 bg-amber-50 rounded-xl border border-amber-200 text-amber-700 text-sm font-medium flex items-center gap-2">
                          <ShieldCheck size={18} /> You don't have permission to view or edit sensitive identity & banking details.
                        </div>
                      )}
                    </div>
                  )}

                  {/* Documents Tab — upload new + show existing */}
                  {addStaffActiveTab === 'Documents' && (
                    <div className="space-y-4 animate-fade-in">
                      {[
                        { key: 'academicCertificates', label: 'Academic Certificates' },
                        { key: 'markSheets', label: 'Mark Sheets' },
                        { key: 'experienceCertificates', label: 'Experience Certificates' },
                        { key: 'relievingLetter', label: 'Relieving Letter' },
                        { key: 'resume', label: 'Resume / CV' },
                        { key: 'referenceLetters', label: 'Reference Letters' },
                        { key: 'govtIdDocument', label: 'Government ID Document' },
                        { key: 'salarySlips', label: 'Salary Slips' }
                      ].map(({ key, label }) => {
                        const existingFiles = editStaffData[key] || selectedStaffToView[key] || [];
                        const newFiles = editStaffDocFiles[key] || [];
                        return (
                          <div key={key} className="border border-slate-200 dark:border-slate-700 rounded-xl p-4 bg-slate-50/50 dark:bg-slate-800/50">
                            <label className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-wider mb-2">{label}</label>

                            {/* Existing uploaded files */}
                            {existingFiles.length > 0 && (
                              <div className="grid grid-cols-1 gap-2 mb-3">
                                {existingFiles.map((file, idx) => (
                                  <div key={idx} className="flex items-center justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2 text-xs">
                                    <button
                                      type="button"
                                      onClick={() => setPreviewUrl(file.url)}
                                      className="flex items-center gap-2 hover:bg-indigo-50 dark:hover:bg-slate-800 transition-colors font-semibold text-indigo-600 text-left flex-1 min-w-0"
                                    >
                                      <Eye size={14} className="shrink-0" />
                                      <span className="truncate">{file.name}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const newList = [...existingFiles];
                                        newList.splice(idx, 1);
                                        setEditStaffData(prev => ({ ...prev, [key]: newList }));
                                      }}
                                      className="text-red-500 hover:text-red-700 font-bold px-3 shrink-0 border-l border-slate-100 dark:border-slate-800 flex items-center justify-center p-1 hover:bg-red-50 dark:hover:bg-slate-800 rounded"
                                      title="Delete Document"
                                    >
                                      <Trash size={16} />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* New files staged for upload */}
                            {newFiles.length > 0 && (
                              <div className="space-y-1 mb-3">
                                {newFiles.map((file, idx) => (
                                  <div key={idx} className="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-lg p-2 text-xs">
                                    <span className="truncate text-emerald-700 font-semibold">+ {file.name}</span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditStaffDocFiles(prev => {
                                          const list = [...(prev[key] || [])];
                                          list.splice(idx, 1);
                                          return { ...prev, [key]: list };
                                        });
                                      }}
                                      className="text-red-500 hover:text-red-700 font-bold px-2 ml-2 shrink-0 flex items-center justify-center p-1 hover:bg-red-50 dark:hover:bg-slate-800 rounded"
                                      title="Remove Document"
                                    >
                                      <Trash size={16} />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* File picker */}
                            <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-primary-600 hover:text-primary-800">
                              <UploadCloud size={14} />
                              <span>Add file(s)</span>
                              <input
                                type="file"
                                multiple
                                accept=".pdf,image/*"
                                className="hidden"
                                onChange={e => {
                                  const selected = Array.from(e.target.files);
                                  const validFiles = [];
                                  selected.forEach(file => {
                                    if (file.size > 3145728 && !file.type.startsWith('audio/')) {
                                      toast.error(`File "${file.name}" exceeds the 3MB limit.`);
                                    } else {
                                      validFiles.push(file);
                                    }
                                  });
                                  setEditStaffDocFiles(prev => ({
                                    ...prev,
                                    [key]: [...(prev[key] || []), ...validFiles]
                                  }));
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <CustomFieldsRenderer
                    moduleKey="staff"
                    targets={staffViewTargets(addStaffActiveTab)}
                    variant="compact"
                    customData={editStaffData.customData || {}}
                    onChange={(k, v) => setEditStaffData(prev => ({ ...prev, customData: { ...(prev.customData || {}), [k]: v } }))}
                  />
                </div>
              ) : (
                /* ── VIEW MODE ── */
                <>
                  {(addStaffActiveTab === 'Personal Details' || addStaffActiveTab === 'Personal Info' || addStaffActiveTab === 'Personal') && (
                    <div className="space-y-6 animate-fade-in">
                      {/* Profile Card Header */}
                      <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 p-4 rounded-2xl bg-gradient-to-r from-indigo-50 to-slate-50 dark:from-slate-800 dark:to-slate-850 border border-slate-200/80 dark:border-slate-700">
                        <div className="w-16 h-16 rounded-2xl bg-indigo-600 text-white flex items-center justify-center font-bold text-xl shadow-md shrink-0">
                          {selectedStaffToView.name ? selectedStaffToView.name.charAt(0).toUpperCase() : (selectedStaffToView.firstName ? selectedStaffToView.firstName.charAt(0).toUpperCase() : 'S')}
                        </div>
                        <div className="flex-1 text-center sm:text-left min-w-0">
                          <h3 className="text-lg font-bold text-slate-900 dark:text-white truncate">
                            {selectedStaffToView.name || `${selectedStaffToView.firstName || ''} ${selectedStaffToView.lastName || ''}`.trim() || 'Staff Member'}
                          </h3>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            ID: <span className="font-semibold text-slate-700 dark:text-slate-200">{selectedStaffToView.staffId || selectedStaffToView.employeeId || '—'}</span>
                            {' • '}
                            Type: <span className="font-semibold text-slate-700 dark:text-slate-200 capitalize">{selectedStaffToView.staffType || selectedStaffToView.staff_type || 'Teaching'}</span>
                            {' • '}
                            Status: <span className={`font-semibold ${selectedStaffToView.status === 'Active' ? 'text-emerald-600' : 'text-slate-500'}`}>{selectedStaffToView.status || 'Active'}</span>
                          </p>
                          <div className="flex flex-wrap gap-1.5 mt-2 justify-center sm:justify-start">
                            {(selectedStaffToView.roles || [selectedStaffToView.role || 'Staffs']).map((r, idx) => (
                              <span key={idx} className="px-2.5 py-0.5 bg-white dark:bg-slate-700 border border-indigo-200 dark:border-slate-600 text-indigo-700 dark:text-indigo-300 rounded-lg text-[11px] font-bold">
                                {r}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>

                      {/* Personal Information Grid */}
                      <div className="bg-slate-50 dark:bg-slate-800 p-5 rounded-xl border border-slate-200/60">
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Email Address</label>
                            <p className="text-slate-900 dark:text-white font-semibold break-all">{selectedStaffToView.email || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Phone / Mobile</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.phone || selectedStaffToView.mobileNumber || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Designation</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.designation || selectedStaffToView.role || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Date of Birth</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.dob || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Gender</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.gender || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Blood Group</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.bloodGroup || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Marital Status</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.maritalStatus || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Nationality</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.nationality || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Father / Guardian Name</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.fatherGuardianName || selectedStaffToView.fatherName || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Emergency Contact</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.emergencyContact || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Languages Known</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.languagesKnown || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Joining Date</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.joiningDate || (selectedStaffToView.createdAt ? String(selectedStaffToView.createdAt).split('T')[0] : '—')}</p>
                          </div>
                          <div className="sm:col-span-2 md:col-span-3">
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Residential Address</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.residentialAddress || selectedStaffToView.address || '—'}</p>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {addStaffActiveTab === 'Education & Work' && (
                    <div className="space-y-6 animate-fade-in">
                      {/* Academic Qualifications */}
                      <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200/60">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-3">Academic Qualifications</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Highest Qualification</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.highestQualification || selectedStaffToView.qualification || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Degree & Specialization</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.degreeSpecialization || selectedStaffToView.degree || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">University / College</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.universityName || selectedStaffToView.university || selectedStaffToView.college || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Year of Passing</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.yearOfPassing || '—'}</p>
                          </div>
                        </div>
                      </div>

                      {/* Professional Experience */}
                      <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200/60">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-3">Professional Experience</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Previous Experience (Years)</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.previousExperience || '0'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Previous School / Organization</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.previousOrganization || selectedStaffToView.previousSchool || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Previous Designation</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.previousDesignation || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Subjects Taught Previously</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.subjectsTaughtPreviously || selectedStaffToView.subjectSpecialization || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Subject Specialization</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.subjectSpecialization || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Grades/Classes Handled</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.gradesClassesHandled || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Achievements</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.achievements || '—'}</p>
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Professional Certifications</label>
                            <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.professionalCertifications || '—'}</p>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {addStaffActiveTab === 'Identity & Banking' && (
                    <div className="space-y-6 animate-fade-in">
                      {/* Authorized check */}
                      {(userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin') ? (
                        <>
                          <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200/60">
                            <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-3">Government Identity & Payroll</h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Government ID Type</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.govtIdType || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Government ID Number</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.govtIdNumber || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Aadhaar Number</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.aadharNumber || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">PAN Number</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.panNumber || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">PF Number</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.pfNumber || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">ESIC Number</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.esicNumber || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">UAN Number</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.uanNumber || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Tax Identification Details</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.taxIdDetails || '—'}</p>
                              </div>
                            </div>
                          </div>

                          <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200/60">
                            <h4 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider mb-3">Banking Details</h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Bank Name</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.bankName || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Bank Account Number</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.bankAccountNumber || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">Branch Name</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.branchName || '—'}</p>
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider mb-1">IFSC Code</label>
                                <p className="text-slate-900 dark:text-white font-semibold">{selectedStaffToView.ifscCode || '—'}</p>
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="p-4 bg-amber-50 rounded-xl border border-amber-200 text-amber-700 text-sm font-medium flex items-center gap-2">
                          <ShieldCheck /> Government, salary, and banking details are restricted to authorized administrators.
                        </div>
                      )}
                    </div>
                  )}

                  {addStaffActiveTab === 'Documents' && (
                    <div className="space-y-4 animate-fade-in">
                      {[
                        { key: 'academicCertificates', label: 'Academic Certificates' },
                        { key: 'markSheets', label: 'Mark Sheets' },
                        { key: 'experienceCertificates', label: 'Experience Certificates' },
                        { key: 'relievingLetter', label: 'Relieving Letter' },
                        { key: 'resume', label: 'Resume / CV' },
                        { key: 'referenceLetters', label: 'Reference Letters' },
                        { key: 'govtIdDocument', label: 'Government ID Document' },
                        { key: 'salarySlips', label: 'Salary Slips' }
                      ].map(({ key, label }) => {
                        const files = selectedStaffToView[key] || [];
                        return (
                          <div key={key} className="border border-slate-200 dark:border-slate-700 rounded-xl p-4 bg-slate-50/50 dark:bg-slate-800/50">
                            <label className="block text-xs font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-2">{label}</label>
                            {files.length > 0 ? (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {files.map((file, idx) => (
                                  <button
                                    key={idx}
                                    type="button"
                                    onClick={() => setPreviewUrl(file.url)}
                                    className="flex items-center gap-2 p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors text-xs font-semibold text-indigo-600 text-left"
                                  >
                                    <Eye size={14} />
                                    <span className="truncate">{file.name}</span>
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400 dark:text-slate-300 italic">No documents uploaded</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <CustomFieldsRenderer
                    moduleKey="staff"
                    readOnly
                    targets={staffViewTargets(addStaffActiveTab)}
                    variant="compact"
                    customData={selectedStaffToView.customData || {}}
                  />
                </>
              )}
            </div>

            <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3 shrink-0">
              {isStaffEditMode ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setIsStaffEditMode(false);
                      setEditStaffData(null);
                      setEditStaffErrors({});
                      setEditStaffDocFiles({});
                      setSavingStaffEdit(false);
                    }}
                    className="px-6 py-2.5 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-300 rounded-xl transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveStaffEdit}
                    disabled={savingStaffEdit}
                    className="px-6 py-2.5 bg-primary-600 text-white font-bold hover:bg-primary-700 rounded-xl transition-colors shadow-sm disabled:opacity-50 flex items-center gap-2"
                  >
                    {savingStaffEdit ? <><div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" /><span>Saving...</span></> : 'Save Changes'}
                  </button>
                </>
              ) : (
                <>
                  {effectiveCanEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditStaffData({
                          ...selectedStaffToView
                        });
                        setEditStaffErrors({});
                        setEditStaffDocFiles({});
                        if (!['Personal Details', 'Education & Work', 'Identity & Banking', 'Documents'].includes(addStaffActiveTab) && !String(addStaffActiveTab).startsWith('section:')) {
                          setAddStaffActiveTab('Personal Details');
                        }
                        setIsStaffEditMode(true);
                      }}
                      className="px-6 py-2.5 bg-primary-600 text-white font-bold hover:bg-primary-700 rounded-xl transition-colors shadow-sm"
                    >
                      Edit
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setViewStaffModalOpen(false);
                      setIsStaffEditMode(false);
                      setEditStaffData(null);
                      setEditStaffDocFiles({});
                      setSavingStaffEdit(false);
                    }}
                    className="px-6 py-2.5 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-300 rounded-xl transition-colors"
                  >
                    Close
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmDeleteState.isOpen}
        title={isCurrentYear ? "Delete Staff Member" : "Remove Staff Member from Upcoming Year"}
        message={isCurrentYear
          ? `Are you sure you want to delete the staff member "${confirmDeleteState.name}"? This action cannot be undone.`
          : `Remove "${confirmDeleteState.name}" from the ${(setupAcademicYear || selectedYear)?.label || 'upcoming year'} roster? Their profile and previous-year records (payroll, timetable, chat) stay safe and can still be viewed from the year they worked.`}
        onConfirm={() => handleDeleteStaff(confirmDeleteState.id)}
        onClose={() => setConfirmDeleteState({ isOpen: false, id: null, name: '' })}
        onCancel={() => setConfirmDeleteState({ isOpen: false, id: null, name: '' })}
        confirmText={isCurrentYear ? "Delete" : "Remove"}
        cancelText="Cancel"
        type="danger"
      />

      <ConfirmModal
        isOpen={deleteConflictState.isOpen}
        title="Permanent Deletion Blocked"
        message={
          deleteConflictState.isAlreadyInactive
            ? `Permanent deletion of "${deleteConflictState.name}" cannot be completed because historical activity records (payroll, chat, or timetable) must be preserved for audit and compliance. This account is already Inactive and cannot access the system.`
            : `Permanent deletion of "${deleteConflictState.name}" cannot be completed because historical activity records (payroll, chat, or timetable) must be preserved for audit and compliance. Would you like to deactivate this account instead? Deactivation immediately revokes account access while safely preserving all historical data.`
        }
        onConfirm={() => {
          if (!deleteConflictState.isAlreadyInactive && hasEditPermission) {
            const { id, name } = deleteConflictState;
            setDeleteConflictState({ isOpen: false, id: null, name: '', isAlreadyInactive: false, reason: '' });
            setConfirmStatusModalState({
              isOpen: true,
              id,
              name,
              targetStatus: 'Inactive'
            });
          } else {
            setDeleteConflictState({ isOpen: false, id: null, name: '', isAlreadyInactive: false, reason: '' });
          }
        }}
        onClose={() => setDeleteConflictState({ isOpen: false, id: null, name: '', isAlreadyInactive: false, reason: '' })}
        onCancel={() => setDeleteConflictState({ isOpen: false, id: null, name: '', isAlreadyInactive: false, reason: '' })}
        confirmText={(!deleteConflictState.isAlreadyInactive && hasEditPermission) ? "Deactivate Instead" : "Close"}
        cancelText={(!deleteConflictState.isAlreadyInactive && hasEditPermission) ? "Cancel" : "Dismiss"}
        type={(!deleteConflictState.isAlreadyInactive && hasEditPermission) ? "warning" : "info"}
      />

      <ConfirmModal
        isOpen={confirmStatusModalState.isOpen}
        title={confirmStatusModalState.targetStatus === 'Inactive' ? "Deactivate Staff Member" : "Reactivate Staff Member"}
        message={
          confirmStatusModalState.targetStatus === 'Inactive'
            ? `Are you sure you want to deactivate "${confirmStatusModalState.name}"? Deactivating this staff member will immediately prevent account login and access, while preserving historical payroll, timetable, chat, and other institutional records.`
            : `Are you sure you want to reactivate "${confirmStatusModalState.name}"? Reactivating will restore account access, subject to the application's existing authorization and account rules.`
        }
        onConfirm={() => handleUpdateStaffStatus(confirmStatusModalState.id, confirmStatusModalState.targetStatus)}
        onClose={() => setConfirmStatusModalState({ isOpen: false, id: null, name: '', targetStatus: 'Inactive' })}
        onCancel={() => setConfirmStatusModalState({ isOpen: false, id: null, name: '', targetStatus: 'Inactive' })}
        confirmText={confirmStatusModalState.targetStatus === 'Inactive' ? "Deactivate" : "Reactivate"}
        cancelText="Cancel"
        type={confirmStatusModalState.targetStatus === 'Inactive' ? "warning" : "info"}
      />

      {/* Export Columns & Filename Modal */}
      {showExportModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6 z-50 animate-fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-lg overflow-hidden shadow-2xl animate-fade-in-up border border-slate-100 dark:border-slate-800">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50/50 dark:bg-slate-800/50">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Export Staff Directory</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Customize file settings and select columns to export.</p>
              </div>
              <button
                onClick={() => setShowExportModal(false)}
                className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 space-y-6">
              {/* File Name Input */}
              <div>
                <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-2">Export File Name</label>
                <div className="relative">
                  <input
                    type="text"
                    value={exportFileName}
                    onChange={(e) => setExportFileName(e.target.value)}
                    placeholder="Enter file name"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-sm transition-all pr-12 font-medium"
                  />
                  <span className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300 text-xs font-bold bg-slate-100 dark:bg-slate-700 px-2 py-1 rounded-md">.xlsx</span>
                </div>
              </div>

              {/* Columns Selection */}
              <div>
                <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-3">Select Columns to Include</label>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { key: 'name', label: 'Name' },
                    { key: 'email', label: 'Email' },
                    { key: 'role', label: 'Role' },
                    { key: 'assignedClass', label: 'Assigned Class' },
                    { key: 'subjectClasses', label: 'Subject Classes' },
                    { key: 'mobile', label: 'Mobile' },
                    { key: 'qualification', label: 'Highest Qualification' }
                  ].map(({ key, label }) => (
                    <label
                      key={key}
                      className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer select-none transition-all ${selectedFields[key]
                        ? 'border-primary-200 bg-primary-50/30 text-primary-900 font-semibold'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                    >
                      <input
                        type="checkbox"
                        checked={selectedFields[key]}
                        onChange={() => handleFieldToggle(key)}
                        className="rounded border-slate-300 dark:border-slate-600 text-primary-600 focus:ring-primary-500 h-4 w-4"
                      />
                      <span className="text-xs">{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setShowExportModal(false)}
                className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors text-sm"
              >
                Cancel
              </button>
              <button
                onClick={exportToExcel}
                className="px-6 py-2.5 bg-primary-600 hover:bg-primary-700 text-white font-bold rounded-xl shadow-sm transition-colors flex items-center gap-2 text-sm"
              >
                <Download size={18} />
                Generate Excel
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
