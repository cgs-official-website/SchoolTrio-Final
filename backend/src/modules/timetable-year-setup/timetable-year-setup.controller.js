import * as setupService from './timetable-year-setup.service.js';
import * as timetableService from '../timetables/timetable.service.js';
import { resolveYearScopeFromRequest } from '../academic-years/year-setup.helper.js';

function actor(req) {
  return req.auth || req.user || {};
}

export async function getOverview(req, res, next) {
  try {
    const schoolId = req.tenant?.schoolId;
    const yearScope = await resolveYearScopeFromRequest(req);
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
