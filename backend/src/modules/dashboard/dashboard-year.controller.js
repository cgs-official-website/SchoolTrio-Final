import * as dashboardYearService from './dashboard-year.service.js';
import { requirePermission } from '../../middleware/rbac.middleware.js';
import { getAccessContext } from '../../utils/access-scope.js';
import { ForbiddenError, ValidationError } from '../../utils/app-error.js';
import { REGEX, SYSTEM_ROLES } from '../../config/constants.js';

const MODULES = ['students', 'staff', 'classes', 'noticeboard', 'fees', 'hr-payroll', 'calendar'];
const ADMIN_ROLES = [SYSTEM_ROLES.SUPER_ADMIN, SYSTEM_ROLES.SCHOOL_ADMIN, SYSTEM_ROLES.PRINCIPAL];

/** Same read check the module's own list endpoint applies. */
async function canReadModule(req, moduleKey) {
    return new Promise((resolve, reject) => {
        requirePermission(moduleKey, 'read')(req, null, (err) => {
            if (!err) return resolve(true);
            if (err instanceof ForbiddenError) return resolve(false);
            return reject(err);
        });
    });
}

export async function getYearSummary(req, res, next) {
    try {
        const schoolId = req.tenant.schoolId;
        const user = req.auth || req.user;
        const academicYearId = String(req.query.academicYearId || '');
        if (!REGEX.UUID.test(academicYearId)) {
            throw new ValidationError('A valid academicYearId is required');
        }

        if (!ADMIN_ROLES.includes(user?.systemRole)) {
            const access = await getAccessContext(schoolId, user.userId || user.id);
            if (!access.hasAdminPanelRole) throw new ForbiddenError('Admin panel access required');
        }

        const allowed = new Set();
        for (const moduleKey of MODULES) {
            if (await canReadModule(req, moduleKey)) allowed.add(moduleKey);
        }

        const data = await dashboardYearService.getUpcomingYearSummary(schoolId, academicYearId, (k) => allowed.has(k));
        return res.status(200).json({ success: true, data });
    } catch (error) {
        return next(error);
    }
}
