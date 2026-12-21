import { formatDate } from './dateUtils.js';

export const LEAVE_REASON_MIN = 5;
export const LEAVE_REASON_MAX = 500;

/**
 * Determines whether a leave reason should initially clamp in compact card views.
 *
 * @param {string} text
 * @param {number} [thresholdChars=160]
 * @param {number} [thresholdLines=4]
 * @returns {boolean}
 */
export function shouldCollapseReason(text, thresholdChars = 160, thresholdLines = 4) {
  if (typeof text !== 'string') return false;
  if (text.length > thresholdChars) return true;
  return text.split(/\r?\n/).length >= thresholdLines;
}

/**
 * Validates a leave rejection or cancellation reason (trimmed, 5-500 chars).
 *
 * @param {string} rawReason
 * @returns {{ valid: boolean, trimmed: string, length: number, error: string }}
 */
export function validateLeaveReason(rawReason) {
  const trimmed = typeof rawReason === 'string' ? rawReason.trim() : '';
  const length = trimmed.length;

  if (length === 0) {
    return {
      valid: false,
      trimmed,
      length,
      error: `Reason is required (minimum ${LEAVE_REASON_MIN} characters).`
    };
  }

  if (length < LEAVE_REASON_MIN) {
    return {
      valid: false,
      trimmed,
      length,
      error: `Reason must be at least ${LEAVE_REASON_MIN} characters.`
    };
  }

  if (length > LEAVE_REASON_MAX) {
    return {
      valid: false,
      trimmed,
      length,
      error: `Reason cannot exceed ${LEAVE_REASON_MAX} characters.`
    };
  }

  return { valid: true, trimmed, length, error: '' };
}

/**
 * Formats reviewer/canceller attribution text safely for leave cards and details modals.
 *
 * @param {string|null|undefined} byName
 * @param {string|Date|null|undefined} atValue
 * @returns {string}
 */
export function formatDecisionAttribution(byName, atValue) {
  const cleanName = typeof byName === 'string' ? byName.trim() : '';
  const formattedDate = atValue ? formatDate(atValue) : '-';
  const hasValidDate = formattedDate && formattedDate !== '-';

  if (cleanName && hasValidDate) {
    return `${cleanName} • ${formattedDate}`;
  }
  if (cleanName) {
    return cleanName;
  }
  if (hasValidDate) {
    return formattedDate;
  }
  return '';
}
