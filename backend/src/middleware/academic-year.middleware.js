import {
  findYearByIdOrLabel,
  ensureCurrentYear,
  getYearPolicy
} from '../modules/academic-years/academic-year.service.js';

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
 *   req.academicYear       the year this request works on (current year unless the role may pick another)
 *   req.academicYearScoped true only when the school switched year filtering on
 * Admins/Principal: any year. Teachers: only if the school allows it. Parents/students: reads only.
 * Anyone else, or an unknown header: the current year.
 */
export const academicYearContext = async (req, _res, next) => {
  try {
    const schoolId = req.tenant?.schoolId;
    if (!schoolId) return next();

    const [policy, current] = await Promise.all([getYearPolicy(schoolId), ensureCurrentYear(schoolId)]);
    const role = req.user?.systemRole || req.auth?.systemRole;
    const header = req.headers['x-academic-year'];
    let year = current;

    if (header && policy.scopingEnabled) {
      const isRead = req.method === 'GET';
      const allowed =
        ADMIN_ROLES.has(role) ||
        (VIEWER_ROLES.has(role) && isRead) ||
        (role === 'TEACHER' && policy.teachersCanViewPast);
      if (allowed) {
        const requested = await findYearByIdOrLabel(schoolId, String(header).trim());
        if (requested) year = requested;
      }
    }

    req.academicYear = pick(year);
    req.academicYearScoped = policy.scopingEnabled;
    next();
  } catch (err) {
    next(err);
  }
};