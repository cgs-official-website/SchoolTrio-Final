import {
  findYearByIdOrLabel,
  ensureCurrentYear,
  getYearPolicy
} from '../modules/academic-years/academic-year.service.js';
import { hasAdminPanelScope } from '../utils/access-scope.js';

const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL']);
const VIEWER_ROLES = new Set(['PARENT', 'STUDENT']);

const pick = (y) =>
  y && {
    id: y.id,
    label: y.label,
    status: y.status,
    isCurrent: y.isCurrent,
    startDate: y.startDate,
    endDate: y.endDate
  };

/**
 * Place AFTER tenantContext. Sets:
 *   req.academicYear          the year this request works on when school yearScopingEnabled is active
 *   req.academicYearScoped    true only when the school switched year filtering on
 *   req.requestedAcademicYear explicit X-Academic-Year target for admin/privileged modules (falls back to current)
 *   req.rawAcademicYearHeader raw X-Academic-Year header string (trimmed) for post-RBAC scope resolution
 */
export const academicYearContext = async (req, _res, next) => {
  try {
    const schoolId = req.tenant?.schoolId;
    if (!schoolId) return next();

    const [policy, current] = await Promise.all([getYearPolicy(schoolId), ensureCurrentYear(schoolId)]);
    const actor = req.user || req.auth;
    const role = actor?.systemRole;
    const isAdmin = ADMIN_ROLES.has(role) || hasAdminPanelScope(actor);
    const header = req.headers['x-academic-year'];
    const trimmedHeader = header ? String(header).trim() : null;
    let year = current;
    let requestedYear = current;

    if (trimmedHeader) {
      const isRead = req.method === 'GET';
      const allowedExplicit =
        isAdmin ||
        (VIEWER_ROLES.has(role) && isRead) ||
        (role === 'TEACHER' && policy.teachersCanViewPast && isRead);
      const canHonorScoped =
        policy.scopingEnabled &&
        (isAdmin || (VIEWER_ROLES.has(role) && isRead) || (role === 'TEACHER' && policy.teachersCanViewPast));

      if (allowedExplicit || canHonorScoped) {
        const found = await findYearByIdOrLabel(schoolId, trimmedHeader);
        if (found) {
          requestedYear = found;
          if (canHonorScoped) {
            year = found;
          }
        }
      }
    }

    req.academicYear = pick(year);
    req.academicYearScoped = policy.scopingEnabled;
    req.requestedAcademicYear = pick(requestedYear);
    req.rawAcademicYearHeader = trimmedHeader;
    next();
  } catch (err) {
    next(err);
  }
};