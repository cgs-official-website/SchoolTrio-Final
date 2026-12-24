import * as setupService from './timetable-year-setup.service.js';
import * as timetableService from '../timetables/timetable.service.js';
import { resolveYearScopeFromRequest } from '../academic-years/year-setup.helper.js';
import { hasTimetableYearSchema } from '../timetables/timetable-year.helper.js';
import { prisma } from '../../database/prisma.client.js';

function actor(req) {
  return req.auth || req.user || {};
}

export async function getOverview(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    if (!(await hasTimetableYearSchema(prisma))) {
      return res.status(200).json({
        status: 'success',
        data: {
          migrationPending: true,
          academicYear: yearScope || null,
          status: yearScope?.isCurrent ? 'PUBLISHED' : 'NOT_STARTED',
          isLive: Boolean(yearScope?.isCurrent),
          template: null,
          stats: {
            totalClasses: 0,
            configuredClasses: 0,
            noTimetableClasses: 0,
            totalPeriods: 0,
            needsReviewCount: 0
          },
          classes: [],
          checklist: {
            hasTemplate: false,
            noNeedsReview: true,
            noEmptyClasses: true,
            canPublish: false,
            blockers: [],
            warnings: []
          },
          previousYears: [],
          defaultSourceYearId: null,
          message:
            'Apply migration 20261224100000_academic_year_timetables to enable upcoming-year timetable setup.'
        }
      });
    }
    const data = await setupService.getOverview(schoolId, yearScope, {
      sourceYearId: req.query?.sourceYearId || null
    });
    res.status(200).json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
}

export async function startSetup(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const data = await setupService.startSetup(schoolId, yearScope, req.body, actor(req));
    res.status(200).json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
}

export async function getTemplate(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const data = await timetableService.getTimetableTemplate(schoolId, {
      academicYear: yearScope,
      includeYearMeta: true
    });
    res.status(200).json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
}

export async function saveTemplate(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const data = await timetableService.saveTimetableTemplate(schoolId, req.body, actor(req), {
      academicYear: yearScope,
      includeYearMeta: true
    });
    res.status(200).json({ status: 'success', message: 'Timetable template saved successfully', data });
  } catch (err) {
    next(err);
  }
}

export async function copyTemplate(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const dryRun = req.query?.dryRun === 'true';
    const data = await setupService.copyTemplate(
      schoolId,
      yearScope,
      { sourceYearId: req.body.sourceYearId, dryRun },
      actor(req)
    );
    res.status(200).json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
}

export async function carryForward(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const dryRun = req.query?.dryRun === 'true';
    const data = await setupService.carryForwardTimetable(
      schoolId,
      yearScope,
      {
        sourceYearId: req.body.sourceYearId,
        sectionMapping: req.body.sectionMapping || {},
        classIds: req.body.classIds || null,
        dryRun
      },
      actor(req)
    );
    res.status(200).json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
}

export async function toggleNoTimetableClass(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const data = await setupService.toggleNoTimetableClass(
      schoolId,
      yearScope,
      req.params.classId,
      req.body.noTimetable,
      actor(req)
    );
    res.status(200).json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
}

export async function getReview(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    if (!(await hasTimetableYearSchema(prisma))) {
      return res.status(200).json({
        status: 'success',
        data: {
          migrationPending: true,
          blockers: [],
          warnings: [],
          emptyUnits: []
        }
      });
    }
    const data = await setupService.getReviewSummary(schoolId, yearScope);
    res.status(200).json({ status: 'success', data });
  } catch (err) {
    next(err);
  }
}

export async function publishSetup(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const data = await setupService.publishYearTimetable(schoolId, yearScope, req.body, actor(req));
    res.status(200).json({ status: 'success', message: 'Academic year timetable published', data });
  } catch (err) {
    next(err);
  }
}

export async function unpublishSetup(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
    const data = await setupService.unpublishYearTimetable(schoolId, yearScope, req.body, actor(req));
    res.status(200).json({ status: 'success', message: 'Academic year timetable reverted to draft', data });
  } catch (err) {
    next(err);
  }
}
