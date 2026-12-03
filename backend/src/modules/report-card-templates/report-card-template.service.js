import * as reportCardTemplateRepository from './report-card-template.repository.js';
import { templateConfigSchema, templateTypeSchema } from './report-card-template.schemas.js';
import { createAuditLog } from '../audit/audit.repository.js';
import { TenantAccessError, ValidationError } from '../../utils/app-error.js';
import { logger } from '../../utils/logger.js';

/**
 * Report Card Template Service
 * Core business domain logic for configuring, saving, and retrieving school report card templates.
 */

/**
 * Authoritative default report card template configuration fallback.
 */
export const DEFAULT_REPORT_CARD_CONFIG = Object.freeze({
  themeColor: '#3b82f6',
  header: {
    showLogo: true,
    showAddress: true,
    showPhone: true,
    showEmail: true,
    title: 'PROGRESS REPORT',
    subtitle: 'Academic Performance Record'
  },
  studentFields: {
    admissionNo: true,
    dob: true,
    fatherName: true,
    motherName: true,
    attendance: true
  },
  grading: {
    style: 'marks_and_grades',
    showTotal: true,
    showPercentage: true,
    showRank: false,
    columns: ['Subject', 'Max Marks', 'Marks Obtained', 'Grade']
  },
  assessmentComponents: [
    { key: 'maxMarks', name: 'Max Marks', label: 'Max Marks', maxMarks: 100, type: 'max', isCalculated: false },
    { key: 'marksObtained', name: 'Marks Obtained', label: 'Marks Obtained', maxMarks: 100, type: 'mark', isCalculated: false },
    { key: 'grade', name: 'Grade', label: 'Grade', type: 'grade', isCalculated: true }
  ],
  subjects: [
    { id: 'sub_english', name: 'English', code: 'ENG' },
    { id: 'sub_math', name: 'Mathematics', code: 'MATH' },
    { id: 'sub_science', name: 'Science', code: 'SCI' },
    { id: 'sub_social', name: 'Social Studies', code: 'SST' },
    { id: 'sub_computer', name: 'Computer Science', code: 'CS' }
  ],
  sections: [
    {
      id: 'scholastic',
      name: 'Scholastic Area : Subjects',
      subjects: [
        { id: 'sub_english', name: 'English', code: 'ENG' },
        { id: 'sub_math', name: 'Mathematics', code: 'MATH' },
        { id: 'sub_science', name: 'Science', code: 'SCI' },
        { id: 'sub_social', name: 'Social Studies', code: 'SST' },
        { id: 'sub_computer', name: 'Computer Science', code: 'CS' }
      ]
    }
  ],
  footer: {
    signatures: ['Class Teacher', 'Principal', 'Parent'],
    gradingScaleText: 'A1: 91-100 | A2: 81-90 | B1: 71-80 | B2: 61-70 | C1: 51-60 | C2: 41-50 | D: 33-40 | E: Below 33',
    remarks: true
  }
});

/**
 * Derives structured assessment components from string table columns.
 *
 * @param {Array<string>} columns - Column headers
 * @returns {Array<Object>}
 */
export function deriveAssessmentComponentsFromColumns(columns) {
  if (!Array.isArray(columns) || columns.length === 0) return [];
  const components = [];
  const seenKeys = new Set();

  columns.forEach((col, idx) => {
    const raw = String(col || '').trim();
    if (!raw) return;
    const lower = raw.toLowerCase();

    // Skip subject/student row label columns
    if (idx === 0 && (lower.includes('subject') || lower.includes('scholastic') || lower.includes('student') || lower.includes('area'))) {
      return;
    }

    let baseKey = raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || `col_${idx}`;

    if (seenKeys.has(baseKey)) {
      baseKey = `${baseKey}_${idx}`;
    }
    seenKeys.add(baseKey);

    // Extract maximum marks if present (e.g., PT/20 -> 20, T/50 -> 50, Total/100 -> 100)
    let maxMarks = 100;
    const numberMatch = raw.match(/\/(\d+)/) || raw.match(/(\d+)/);
    if (numberMatch && numberMatch[1]) {
      const parsed = parseInt(numberMatch[1], 10);
      if (!isNaN(parsed) && parsed > 0 && parsed <= 1000) {
        maxMarks = parsed;
      }
    }

    let type = 'mark';
    let isCalculated = false;

    if (lower.includes('grade')) {
      type = 'grade';
      isCalculated = true;
    } else if (lower.includes('total') || lower.includes('overall') || lower.includes('aggregate')) {
      type = 'calculated_total';
      isCalculated = true;
    } else if (lower.includes('max') && !lower.includes('obt')) {
      type = 'max';
      isCalculated = false;
    } else if (lower.includes('remark') || lower.includes('comment')) {
      type = 'remarks';
      isCalculated = false;
    } else {
      type = 'mark';
      isCalculated = false;
    }

    components.push({
      key: baseKey,
      name: raw.replace(/\/\d+/, '').trim() || raw,
      label: raw,
      maxMarks,
      type,
      weightage: maxMarks,
      isCalculated
    });
  });

  return components;
}

/**
 * Serializes a ReportCardTemplate record for clean API output.
 *
 * @param {Object} template - ReportCardTemplate database record
 * @param {boolean} [isDefault=false] - Whether this is the default fallback
 * @returns {Object}
 */
export function serializeTemplate(template, isDefault = false) {
  if (!template) return null;
  const config = template.config ? { ...template.config } : { ...DEFAULT_REPORT_CARD_CONFIG };

  // Ensure assessmentComponents is always available
  if ((!config.assessmentComponents || config.assessmentComponents.length === 0) && Array.isArray(config.grading?.columns) && config.grading.columns.length > 0) {
    config.assessmentComponents = deriveAssessmentComponentsFromColumns(config.grading.columns);
  } else if (!config.assessmentComponents || config.assessmentComponents.length === 0) {
    config.assessmentComponents = [...DEFAULT_REPORT_CARD_CONFIG.assessmentComponents];
  }

  // Ensure subjects and sections are always available
  if (!config.subjects || !Array.isArray(config.subjects) || config.subjects.length === 0) {
    config.subjects = [...DEFAULT_REPORT_CARD_CONFIG.subjects];
  }
  if (!config.sections || !Array.isArray(config.sections) || config.sections.length === 0) {
    config.sections = [
      {
        id: 'scholastic',
        name: 'Scholastic Area : Subjects',
        subjects: [...config.subjects]
      }
    ];
  }

    return {
    id: template.id || null,
    schoolId: template.schoolId,
    templateType: template.templateType || 'report_card',
    classId: template.classId || null,
    examId: template.examId || null,
    config,
    isDefault,
    createdAt: template.createdAt || null,
    updatedAt: template.updatedAt || null
  };
}

/**
 * Keys that make up the "marks table" part of a template.
 * A class/exam override stores ONLY these; everything else comes from the default template.
 */
function pickTableOverride(config = {}) {
  const out = {
    tableLayout: config.tableLayout,
    assessmentComponents: config.assessmentComponents,
    subjects: config.subjects,
    sections: config.sections,
    rawHtmlTemplate: config.rawHtmlTemplate ?? null,
    originalDocxName: config.originalDocxName ?? null
  };
  if (Array.isArray(config.grading?.columns) && config.grading.columns.length > 0) {
    out.grading = { columns: config.grading.columns };
  }
  return out;
}

const blankToUndef = (v) => (v === '' ? undefined : v);
const sameValue = (a, b) =>
  JSON.stringify(blankToUndef(a) ?? null) === JSON.stringify(blankToUndef(b) ?? null);


function buildScopedOverride(config = {}, baseConfig = DEFAULT_REPORT_CARD_CONFIG) {
  const out = pickTableOverride(config);

  if (config.themeColor && config.themeColor !== baseConfig.themeColor) {
    out.themeColor = config.themeColor;
  }

  for (const section of ['header', 'studentFields', 'footer']) {
    const diff = {};
    for (const [k, v] of Object.entries(config[section] || {})) {
      if (!sameValue(v, baseConfig[section]?.[k])) diff[k] = v;
    }
    if (Object.keys(diff).length > 0) out[section] = diff;
  }

  const gradingDiff = {};
  for (const k of ['style', 'showTotal', 'showPercentage', 'showRank']) {
    if (config.grading?.[k] !== undefined && !sameValue(config.grading[k], baseConfig.grading?.[k])) {
      gradingDiff[k] = config.grading[k];
    }
  }
  if (Object.keys(gradingDiff).length > 0) {
    out.grading = { ...(out.grading || {}), ...gradingDiff };
  }

  return out;
}

/**
 * The default (All classes / All exams) template never carries an uploaded docx table.
 * Strips the docx table and restores the standard Subject / Max Marks / Marks Obtained / Grade table.
 */
function resetTableToDefault(config = {}) {
  const { tableLayout, rawHtmlTemplate, originalDocxName, ...rest } = config;
  const d = JSON.parse(JSON.stringify(DEFAULT_REPORT_CARD_CONFIG));
  return {
    ...rest,
    rawHtmlTemplate: null,
    originalDocxName: null,
    grading: { ...(rest.grading || {}), columns: d.grading.columns },
    assessmentComponents: d.assessmentComponents,
    subjects: d.subjects,
    sections: d.sections
  };
}

/**
 * Lays the override's marks table on top of the default config.
 * Header, studentFields, footer, theme and grading flags always come from the base.
 */
function mergeTableOverride(baseConfig, overrideConfig) {
  const base = baseConfig || DEFAULT_REPORT_CARD_CONFIG;
  const o = overrideConfig || {};
  return {
    ...base,
    themeColor: o.themeColor || base.themeColor,
    header: { ...(base.header || {}), ...(o.header || {}) },
    studentFields: { ...(base.studentFields || {}), ...(o.studentFields || {}) },
    footer: { ...(base.footer || {}), ...(o.footer || {}) },
    tableLayout: o.tableLayout,
    assessmentComponents: o.assessmentComponents || base.assessmentComponents,
    subjects: o.subjects || base.subjects,
    sections: o.sections || base.sections,
    rawHtmlTemplate: o.rawHtmlTemplate ?? null,
    originalDocxName: o.originalDocxName ?? null,
    grading: { ...(base.grading || {}), ...(o.grading || {}) }
  };
}

/**
 * Normalizes and validates the templateType parameter.
 *
 * @param {string} [templateType='report_card']
 * @returns {string}
 */
function normalizeTemplateType(templateType = 'report_card') {
  const result = templateTypeSchema.safeParse(templateType);
  if (!result.success) {
    throw new ValidationError('Invalid template type format', result.error.errors);
  }
  return result.data;
}

/**
 * Retrieves the active report card template for a tenant.
 * If no custom template exists, returns the authoritative system default configuration.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} [templateType='report_card'] - Template type identifier
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<Object>}
 */
export async function getReportCardTemplate(schoolId, templateType = 'report_card', _actor = null, scope = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to retrieve template');
  }
  const normalizedType = normalizeTemplateType(templateType);
  const classId = scope?.classId || null;
  const examId = scope?.examId || null;

  const template = await reportCardTemplateRepository.findBestTemplate(schoolId, normalizedType, { classId, examId });

  if (!template) {
    return {
      ...serializeTemplate(
        { id: null, schoolId, templateType: normalizedType, config: DEFAULT_REPORT_CARD_CONFIG, createdAt: null, updatedAt: null },
        true
      ),
      inherited: Boolean(classId || examId)
    };
  }

  const inherited = Boolean(classId || examId) &&
    ((template.classId || null) !== classId || (template.examId || null) !== examId);

  let effective = template;
  const isScoped = Boolean(template.classId || template.examId);
  if (isScoped && template.config?.tableLayout) {
    const baseRow = await reportCardTemplateRepository.findExactTemplate(schoolId, normalizedType, null, null);
    const baseConfig = baseRow?.config?.tableLayout || baseRow?.config?.rawHtmlTemplate
      ? resetTableToDefault(baseRow.config)
      : (baseRow?.config || DEFAULT_REPORT_CARD_CONFIG);
    effective = {
      ...template,
      config: mergeTableOverride(baseConfig, template.config)
    };
  } else if (!isScoped && (template.config?.tableLayout || template.config?.rawHtmlTemplate)) {
    effective = { ...template, config: resetTableToDefault(template.config) };
  }
  return { ...serializeTemplate(effective, false), inherited };
}

/**
 * Creates or updates the report card template for a tenant.
 * Atomically upserts the configuration and records non-blocking audit logs.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} [templateType='report_card'] - Template type identifier
 * @param {Object} configData - Template JSON configuration
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<Object>}
 */
export async function saveReportCardTemplate(schoolId, templateType = 'report_card', configData = {}, actor = null, scope = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to save template');
  }
  const normalizedType = normalizeTemplateType(templateType);
  const classId = scope?.classId || null;
  const examId = scope?.examId || null;

  const validationResult = templateConfigSchema.safeParse(configData);
  if (!validationResult.success) {
    throw new ValidationError('Invalid template configuration', validationResult.error.errors);
  }

  const validatedConfig = validationResult.data;

  // A class/exam override with an uploaded table stores only the table part.
  // Header, student fields, footer etc. are inherited from the default template.
  const isDefaultScope = !classId && !examId;
  let configToStore;
  if (isDefaultScope) {
    configToStore = (validatedConfig.tableLayout || validatedConfig.rawHtmlTemplate)
      ? resetTableToDefault(validatedConfig)
      : validatedConfig;
  } else if (validatedConfig.tableLayout) {
    const baseRow = await reportCardTemplateRepository.findExactTemplate(schoolId, normalizedType, null, null);
    const baseConfig = (baseRow?.config?.tableLayout || baseRow?.config?.rawHtmlTemplate)
      ? resetTableToDefault(baseRow.config)
      : (baseRow?.config || DEFAULT_REPORT_CARD_CONFIG);
    configToStore = buildScopedOverride(validatedConfig, baseConfig);
  } else {
    configToStore = validatedConfig;
  }

  const existingTemplate = await reportCardTemplateRepository.findExactTemplate(schoolId, normalizedType, classId, examId);
  const isExisting = Boolean(existingTemplate);

  const savedTemplate = await reportCardTemplateRepository.upsertTemplate(
    schoolId, normalizedType, configToStore, { classId, examId }
  );

  try {
    const userId = actor ? (actor.id || actor.userId) : null;
    await createAuditLog({
      schoolId,
      userId,
      entityType: 'ReportCardTemplate',
      entityId: savedTemplate.id,
      actionPerformed: isExisting ? 'UPDATE_REPORT_CARD_TEMPLATE' : 'CREATE_REPORT_CARD_TEMPLATE',
      userName: actor?.name || actor?.email || 'Administrator',
      userRole: actor?.systemRole || actor?.role || null,
      modifiedFields: { templateType: normalizedType, classId, examId, themeColor: validatedConfig.themeColor || null }
    });
  } catch (auditErr) {
    logger.warn({ msg: '[AUDIT LOG WARNING] Failed to record template audit log', error: auditErr.message });
  }

  return serializeTemplate(savedTemplate, false);
}

/**
 * Deletes a custom report card template for a tenant, restoring default fallback behavior.
 *
 * @param {string} schoolId - Tenant school UUID
 * @param {string} [templateType='report_card'] - Template type identifier
 * @param {Object} [actor=null] - Authenticated user identity
 * @returns {Promise<{ message: string, templateType: string }>}
 */
export async function deleteReportCardTemplate(schoolId, templateType = 'report_card', actor = null, scope = {}) {
  if (!schoolId) {
    throw new TenantAccessError('Tenant context required to delete template');
  }

  const normalizedType = normalizeTemplateType(templateType);
  const existingTemplate = await reportCardTemplateRepository.findExactTemplate(schoolId, normalizedType, scope?.classId || null, scope?.examId || null);

  if (existingTemplate) {
    await reportCardTemplateRepository.deleteTemplate(schoolId, normalizedType, scope || {});

    // Non-blocking Audit Logging
    try {
      const userId = actor ? (actor.id || actor.userId) : null;
      const userName = actor?.name || actor?.email || 'Administrator';
      const userRole = actor?.systemRole || actor?.role || null;

      await createAuditLog({
        schoolId,
        userId,
        entityType: 'ReportCardTemplate',
        entityId: existingTemplate.id,
        actionPerformed: 'DELETE_REPORT_CARD_TEMPLATE',
        userName,
        userRole,
        modifiedFields: {
          templateType: normalizedType
        }
      });
    } catch (auditErr) {
      logger.warn({ msg: '[AUDIT LOG WARNING] Failed to record template deletion audit log', error: auditErr.message });
    }
  }

  return {
    message: 'Report card template reset to default successfully',
    templateType: normalizedType
  };
}
