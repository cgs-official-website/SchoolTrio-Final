import { z } from 'zod';
import { REGEX } from '../../config/constants.js';

/**
 * Canonical Zod validation schemas for Staff & Staff Profiles REST API.
 */

const STAFF_LIFECYCLE_STATUSES = ['Active', 'Inactive', 'On Leave', 'Resigned', 'Relieved', 'Terminated'];
const ROSTER_DECISION_STATUSES = ['PENDING', 'CONTINUING', 'NEW', 'NOT_CONTINUING'];

export const listStaffSchema = {
  query: z.object({
    search: z.string().trim().max(100).optional(),
    phone: z.string().trim().max(50).optional(),
    email: z.string().trim().max(100).optional(),
    staffType: z.enum(['teaching', 'non-teaching'], {
      errorMap: () => ({ message: 'staffType must be either "teaching" or "non-teaching"' })
    }).optional(),
    status: z.enum(STAFF_LIFECYCLE_STATUSES, {
      errorMap: () => ({ message: 'Invalid staff status filter' })
    }).optional(),
    rosterStatus: z.enum([...ROSTER_DECISION_STATUSES, 'all']).optional(),
    suggestPreviousAssignments: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    excludeNonStaff: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    roleId: z.string().regex(REGEX.UUID, 'Invalid role ID format').optional(),
    classId: z.string().regex(REGEX.UUID, 'Invalid class ID format').optional(),
    page: z.coerce.number().int().min(1, 'Page must be at least 1').optional(),
    limit: z.coerce.number().int().min(1, 'Limit must be at least 1').max(100, 'Limit cannot exceed 100').optional(),
    sort: z.string().trim().max(50).optional(),
    order: z.enum(['asc', 'desc'], {
      errorMap: () => ({ message: 'Order must be either "asc" or "desc"' })
    }).optional()
  })
};

export const staffParamsSchema = {
  params: z.object({
    id: z.string({ required_error: 'Staff ID is required' }).regex(REGEX.UUID, 'Invalid staff ID format')
  })
};

export const createStaffSchema = {
  body: z.object({
    firstName: z
      .string({ required_error: 'First name is required' })
      .trim()
      .min(1, 'First name cannot be empty')
      .max(100, 'First name must not exceed 100 characters'),
    lastName: z
      .string()
      .trim()
      .max(100, 'Last name must not exceed 100 characters')
      .nullable()
      .optional(),
    email: z
      .string({ required_error: 'Email is required' })
      .trim()
      .toLowerCase()
      .email('Invalid email address format')
      .max(255, 'Email must not exceed 255 characters'),
    phone: z
      .string()
      .trim()
      .max(20, 'Phone number must not exceed 20 characters')
      .nullable()
      .optional(),
    employeeId: z
      .string()
      .trim()
      .max(100, 'Employee ID must not exceed 100 characters')
      .nullable()
      .optional(),
    staffType: z
      .enum(['teaching', 'non-teaching'], {
        errorMap: () => ({ message: 'staffType must be either "teaching" or "non-teaching"' })
      })
      .default('teaching'),
    designation: z
      .string()
      .trim()
      .max(100, 'Designation must not exceed 100 characters')
      .nullable()
      .optional(),
    roleName: z.string().trim().max(100).nullable().optional(),
    roleId: z
      .string()
      .regex(REGEX.UUID, 'Invalid role ID format')
      .nullable()
      .optional(),
    assignedClassId: z
      .string()
      .regex(REGEX.UUID, 'Invalid assigned class ID format')
      .nullable()
      .optional(),
    assignedSectionIds: z
      .array(z.string().regex(REGEX.UUID, 'Invalid section ID format'))
      .optional(),
    baseSalary: z
      .coerce
      .number()
      .min(0, 'Base salary cannot be negative')
      .nullable()
      .optional(),
    status: z
      .enum(STAFF_LIFECYCLE_STATUSES, {
        errorMap: () => ({ message: 'Invalid staff lifecycle status' })
      })
      .default('Active'),
    employmentEndDate: z.string().trim().max(10).nullable().optional(),
    exitReason: z.string().trim().max(255).nullable().optional(),
    exitNotes: z.string().trim().max(2000).nullable().optional(),
    rosterStatus: z.enum(ROSTER_DECISION_STATUSES).optional(),
    rosterNotes: z.string().trim().max(1000).nullable().optional(),
    dob: z
      .string()
      .trim()
      .max(30, 'Date of birth must not exceed 30 characters')
      .nullable()
      .optional(),
    gender: z
      .string()
      .trim()
      .max(20, 'Gender must not exceed 20 characters')
      .default('Male'),
    bloodGroup: z
      .string()
      .trim()
      .max(10, 'Blood group must not exceed 10 characters')
      .nullable()
      .optional(),
    maritalStatus: z
      .string()
      .trim()
      .max(30, 'Marital status must not exceed 30 characters')
      .nullable()
      .optional(),
    nationality: z
      .string()
      .trim()
      .max(50, 'Nationality must not exceed 50 characters')
      .nullable()
      .optional(),
    address: z
      .string()
      .trim()
      .nullable()
      .optional(),
    emergencyContact: z
      .string()
      .trim()
      .max(20, 'Emergency contact must not exceed 20 characters')
      .nullable()
      .optional(),
    fatherGuardianName: z
      .string()
      .trim()
      .max(100, 'Father/Guardian name must not exceed 100 characters')
      .nullable()
      .optional(),
    languagesKnown: z
      .string()
      .trim()
      .max(200, 'Languages known must not exceed 200 characters')
      .nullable()
      .optional(),
    qualifications: z.record(z.unknown()).optional(),
    experience: z.record(z.unknown()).optional(),
    financial: z.record(z.unknown()).optional(),
    documents: z.record(z.unknown()).optional(),
    assignments: z
      .object({
        assignedSubjectIds: z.array(z.string().regex(REGEX.UUID, 'Invalid subject ID format')).optional(),
        subjectClassIds: z.array(z.string().regex(REGEX.UUID, 'Invalid class ID format')).optional()
      })
      .optional(),
    customData: z.record(z.unknown()).optional()
  })
};

export const updateStaffSchema = {
  params: z.object({
    id: z.string({ required_error: 'Staff ID is required' }).regex(REGEX.UUID, 'Invalid staff ID format')
  }),
  body: z
    .object({
      firstName: z
        .string()
        .trim()
        .min(1, 'First name cannot be empty')
        .max(100, 'First name must not exceed 100 characters')
        .optional(),
      lastName: z
        .string()
        .trim()
        .max(100, 'Last name must not exceed 100 characters')
        .nullable()
        .optional(),
      email: z
        .string()
        .trim()
        .toLowerCase()
        .email('Invalid email address format')
        .max(255, 'Email must not exceed 255 characters')
        .optional(),
      phone: z
        .string()
        .trim()
        .max(20, 'Phone number must not exceed 20 characters')
        .nullable()
        .optional(),
      employeeId: z
        .string()
        .trim()
        .max(100, 'Employee ID must not exceed 100 characters')
        .nullable()
        .optional(),
      staffType: z
        .enum(['teaching', 'non-teaching'], {
          errorMap: () => ({ message: 'staffType must be either "teaching" or "non-teaching"' })
        })
        .optional(),
      designation: z
        .string()
        .trim()
        .max(100, 'Designation must not exceed 100 characters')
        .nullable()
        .optional(),
      roleName: z.string().trim().max(100).nullable().optional(),
      roleId: z
        .string()
        .regex(REGEX.UUID, 'Invalid role ID format')
        .nullable()
        .optional(),
      assignedClassId: z
        .string()
        .regex(REGEX.UUID, 'Invalid assigned class ID format')
        .nullable()
        .optional(),
      assignedSectionIds: z
        .array(z.string().regex(REGEX.UUID, 'Invalid section ID format'))
        .optional(),
      baseSalary: z
        .coerce
        .number()
        .min(0, 'Base salary cannot be negative')
        .nullable()
        .optional(),
      status: z
        .enum(STAFF_LIFECYCLE_STATUSES, {
          errorMap: () => ({ message: 'Invalid staff lifecycle status' })
        })
        .optional(),
      employmentEndDate: z.string().trim().max(10).nullable().optional(),
      exitReason: z.string().trim().max(255).nullable().optional(),
      exitNotes: z.string().trim().max(2000).nullable().optional(),
      rosterStatus: z.enum(ROSTER_DECISION_STATUSES).optional(),
      rosterNotes: z.string().trim().max(1000).nullable().optional(),
      dob: z
        .string()
        .trim()
        .max(30, 'Date of birth must not exceed 30 characters')
        .nullable()
        .optional(),
      gender: z
        .string()
        .trim()
        .max(20, 'Gender must not exceed 20 characters')
        .optional(),
      bloodGroup: z
        .string()
        .trim()
        .max(10, 'Blood group must not exceed 10 characters')
        .nullable()
        .optional(),
      maritalStatus: z
        .string()
        .trim()
        .max(30, 'Marital status must not exceed 30 characters')
        .nullable()
        .optional(),
      nationality: z
        .string()
        .trim()
        .max(50, 'Nationality must not exceed 50 characters')
        .nullable()
        .optional(),
      address: z
        .string()
        .trim()
        .nullable()
        .optional(),
      emergencyContact: z
        .string()
        .trim()
        .max(20, 'Emergency contact must not exceed 20 characters')
        .nullable()
        .optional(),
      fatherGuardianName: z
        .string()
        .trim()
        .max(100, 'Father/Guardian name must not exceed 100 characters')
        .nullable()
        .optional(),
      languagesKnown: z
        .string()
        .trim()
        .max(200, 'Languages known must not exceed 200 characters')
        .nullable()
        .optional(),
      qualifications: z.record(z.unknown()).optional(),
      experience: z.record(z.unknown()).optional(),
      financial: z.record(z.unknown()).optional(),
      documents: z.record(z.unknown()).optional(),
      assignments: z
        .object({
          assignedSubjectIds: z.array(z.string().regex(REGEX.UUID, 'Invalid subject ID format')).optional(),
          subjectClassIds: z.array(z.string().regex(REGEX.UUID, 'Invalid class ID format')).optional()
        })
        .optional(),
      customData: z.record(z.unknown()).optional()
    })
    .refine(
      data => Object.keys(data).length > 0,
      'At least one field must be provided for update'
    )
};

export const assignStaffSchema = {
  params: z.object({
    id: z.string({ required_error: 'Staff ID is required' }).regex(REGEX.UUID, 'Invalid staff ID format')
  }),
  body: z.object({
    assignedClassId: z
      .string()
      .regex(REGEX.UUID, 'Invalid class ID format')
      .nullable()
      .optional(),
    assignedSectionIds: z
      .array(z.string().regex(REGEX.UUID, 'Invalid section ID format'))
      .optional(),
    assignedSubjectIds: z
      .array(z.string().regex(REGEX.UUID, 'Invalid subject ID format'))
      .optional(),
    subjectClassIds: z
      .array(z.string().regex(REGEX.UUID, 'Invalid class ID format'))
      .optional()
  })
};

/**
 * Server-side format checks for the teacher self-service profile (mirrors the frontend rules in
 * frontend/src/utils/profileValidation.js so invalid data can never be saved through the API).
 * Empty / null values are allowed here (they are optional); only non-empty values are checked.
 */
const SELF_PROFILE_RULES = {
  phone: [/^[6-9]\d{9}$/, 'Mobile number must be 10 digits and start with 6, 7, 8 or 9'],
  emergencyContact: [/^[6-9]\d{9}$/, 'Emergency contact must be 10 digits and start with 6, 7, 8 or 9'],
  bloodGroup: [/^(A|B|AB|O)[+-]$/, 'Blood group must be one of A+, A-, B+, B-, AB+, AB-, O+, O-'],
  aadharNumber: [/^[2-9]\d{11}$/, 'Aadhaar must be 12 digits and cannot start with 0 or 1'],
  panNumber: [/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN must be in the format ABCDE1234F'],
  esicNumber: [/^\d{17}$/, 'ESIC number must be 17 digits'],
  uanNumber: [/^\d{12}$/, 'UAN must be 12 digits'],
  pfNumber: [/^[A-Z0-9/-]{5,26}$/, 'PF number must be 5-26 letters/digits'],
  bankAccountNumber: [/^\d{9,18}$/, 'Account number must be 9 to 18 digits'],
  ifscCode: [/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC must be in the format HDFC0001234'],
  yearOfPassing: [/^\d{4}$/, 'Year of passing must be a 4-digit year']
};

function validateSelfProfileFormats(data, ctx) {
  const check = (key, value, path) => {
    const rule = SELF_PROFILE_RULES[key];
    if (!rule || value === undefined || value === null || String(value).trim() === '') return;
    if (!rule[0].test(String(value).trim())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: rule[1] });
    }
  };

  check('phone', data.phone, ['phone']);
  check('emergencyContact', data.emergencyContact, ['emergencyContact']);
  check('bloodGroup', data.bloodGroup, ['bloodGroup']);

  if (data.dob) {
    const d = new Date(data.dob);
    if (Number.isNaN(d.getTime()) || d > new Date()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dob'], message: 'Enter a valid date of birth (not in the future)' });
    }
  }

  const docs = data.documents || {};
  ['aadharNumber', 'panNumber', 'esicNumber', 'uanNumber', 'pfNumber'].forEach((k) =>
    check(k, docs[k], ['documents', k])
  );

  const quals = data.qualifications || {};
  check('yearOfPassing', quals.yearOfPassing, ['qualifications', 'yearOfPassing']);
  if (quals.yearOfPassing && /^\d{4}$/.test(String(quals.yearOfPassing))) {
    const y = Number(quals.yearOfPassing);
    if (y < 1960 || y > new Date().getFullYear()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['qualifications', 'yearOfPassing'], message: 'Year of passing is out of range' });
    }
  }

  const exp = data.experience || {};
  if (exp.previousExperience !== undefined && exp.previousExperience !== '') {
    const n = Number(exp.previousExperience);
    if (Number.isNaN(n) || n < 0 || n > 50) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['experience', 'previousExperience'], message: 'Experience must be between 0 and 50 years' });
    }
  }

  const fin = (data.customData && typeof data.customData === 'object' && data.customData.financial) || {};
  ['bankAccountNumber', 'ifscCode', 'aadharNumber', 'panNumber', 'esicNumber', 'uanNumber', 'pfNumber'].forEach((k) =>
    check(k, fin[k], ['customData', 'financial', k])
  );
  const bankKeys = ['bankName', 'bankAccountNumber', 'branchName', 'ifscCode'];
  if (bankKeys.some((k) => fin[k] && String(fin[k]).trim() !== '')) {
    bankKeys.forEach((k) => {
      if (!fin[k] || String(fin[k]).trim() === '') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customData', 'financial', k], message: 'All bank details are required when any bank detail is entered' });
      }
    });
  }
}

export const updateStaffSelfSchema = {
  body: z
    .object({
      firstName: z
        .string()
        .trim()
        .min(1, 'First name cannot be empty')
        .max(100, 'First name must not exceed 100 characters')
        .optional(),
      lastName: z
        .string()
        .trim()
        .max(100, 'Last name must not exceed 100 characters')
        .nullable()
        .optional(),
      phone: z
        .string()
        .trim()
        .max(20, 'Phone number must not exceed 20 characters')
        .nullable()
        .optional(),
      address: z
        .string()
        .trim()
        .nullable()
        .optional(),
      emergencyContact: z
        .string()
        .trim()
        .max(20, 'Emergency contact must not exceed 20 characters')
        .nullable()
        .optional(),
      dob: z
        .string()
        .trim()
        .max(30, 'Date of birth must not exceed 30 characters')
        .nullable()
        .optional(),
      gender: z
        .string()
        .trim()
        .max(20, 'Gender must not exceed 20 characters')
        .optional(),
      bloodGroup: z
        .string()
        .trim()
        .max(10, 'Blood group must not exceed 10 characters')
        .nullable()
        .optional(),
      maritalStatus: z
        .string()
        .trim()
        .max(30, 'Marital status must not exceed 30 characters')
        .nullable()
        .optional(),
      nationality: z
        .string()
        .trim()
        .max(50, 'Nationality must not exceed 50 characters')
        .nullable()
        .optional(),
      languagesKnown: z
        .string()
        .trim()
        .max(200, 'Languages known must not exceed 200 characters')
        .nullable()
        .optional(),
      qualifications: z.record(z.unknown()).optional(),
      experience: z.record(z.unknown()).optional(),
      documents: z.record(z.unknown()).optional(),
      financial: z.record(z.unknown()).optional(),
      customData: z.record(z.unknown()).optional()
    })
    .refine(
      data => Object.keys(data).length > 0,
      'At least one field must be provided for update'
    )
    .superRefine(validateSelfProfileFormats)
};

export const bulkImportStaffSchema = {
  body: z.object({
    staff: z
      .array(
        z.object({
          firstName: z.string().trim().min(1, 'First name is required').max(100),
          lastName: z.string().trim().max(100).nullable().optional(),
          email: z.string().trim().toLowerCase().email('Invalid email address format'),
          phone: z.string().trim().max(20).nullable().optional(),
          employeeId: z.string().trim().max(100).nullable().optional(),
          staffType: z.enum(['teaching', 'non-teaching']).optional().default('teaching'),
          designation: z.string().trim().max(100).nullable().optional(),
          roleId: z.string().regex(REGEX.UUID).nullable().optional(),
          assignedClassId: z.string().regex(REGEX.UUID).nullable().optional(),
          baseSalary: z.coerce.number().min(0).nullable().optional(),
          status: z.enum(STAFF_LIFECYCLE_STATUSES).optional().default('Active'),
          employmentEndDate: z.string().trim().max(10).nullable().optional(),
          exitReason: z.string().trim().max(255).nullable().optional(),
          exitNotes: z.string().trim().max(2000).nullable().optional(),
          dob: z.string().trim().max(30).nullable().optional(),
          gender: z.string().trim().max(20).optional().default('Male'),
          bloodGroup: z.string().trim().max(10).nullable().optional(),
          maritalStatus: z.string().trim().max(30).nullable().optional(),
          nationality: z.string().trim().max(50).nullable().optional(),
          address: z.string().trim().nullable().optional(),
          emergencyContact: z.string().trim().max(20).nullable().optional(),
          fatherGuardianName: z.string().trim().max(100).nullable().optional(),
          languagesKnown: z.string().trim().max(200).nullable().optional(),
          qualifications: z.record(z.unknown()).optional(),
          experience: z.record(z.unknown()).optional(),
          financial: z.record(z.unknown()).optional(),
          documents: z.record(z.unknown()).optional(),
          assignments: z.record(z.unknown()).optional(),
          customData: z.record(z.unknown()).optional()
        })
      )
      .min(1, 'Bulk import payload must contain at least one staff object')
      .max(100, 'Cannot import more than 100 staff members in a single request')
  })
};

export const prepareStaffRosterSchema = {
  body: z.object({
    sourceAcademicYearId: z.string().regex(REGEX.UUID, 'Invalid source academic year ID').nullable().optional(),
    suggestPreviousAssignments: z.boolean().optional()
  }).optional().default({})
};

export const bulkUpdateStaffRosterSchema = {
  body: z.object({
    staffIds: z.array(z.string().regex(REGEX.UUID, 'Invalid staff ID format')).optional(),
    rosterStatus: z.enum(ROSTER_DECISION_STATUSES).optional(),
    designation: z.string().trim().max(100).nullable().optional(),
    roleName: z.string().trim().max(100).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    updates: z.array(z.object({
      staffId: z.string().regex(REGEX.UUID, 'Invalid staff ID format'),
      rosterStatus: z.enum(ROSTER_DECISION_STATUSES).optional(),
      designation: z.string().trim().max(100).nullable().optional(),
      roleName: z.string().trim().max(100).nullable().optional(),
      notes: z.string().trim().max(1000).nullable().optional()
    })).optional()
  }).refine(
    (d) => (Array.isArray(d.updates) && d.updates.length > 0) || (Array.isArray(d.staffIds) && d.staffIds.length > 0),
    'Provide either updates[] or staffIds[]'
  )
};

export const updateStaffYearRosterSchema = {
  params: staffParamsSchema.params,
  body: z.object({
    rosterStatus: z.enum(ROSTER_DECISION_STATUSES).optional(),
    designation: z.string().trim().max(100).nullable().optional(),
    roleName: z.string().trim().max(100).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional()
  }).refine((d) => Object.keys(d).length > 0, 'At least one field must be provided')
};