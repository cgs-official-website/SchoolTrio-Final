import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, '../..');

function collectJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
      results.push(full);
    }
  }
  return results;
}

describe('Timetable Live Helper Usage Guard', () => {
  it('ensures every non-exempt timetablePeriod/timetableTemplate reader imports the shared year helper', () => {
    const files = [
      ...collectJsFiles(path.join(SRC_ROOT, 'modules')),
      ...collectJsFiles(path.join(SRC_ROOT, 'utils'))
    ];

    const exemptSuffixes = [
      path.join('modules', 'timetables', 'timetable-year.helper.js'),
      path.join('modules', 'timetables', 'timetable.repository.js'),
      path.join('modules', 'timetables', 'timetable.service.js'),
      path.join('modules', 'timetable-year-setup', 'timetable-year-setup.service.js'),
      path.join('modules', 'substitution', 'substitution.repository.js'),
      path.join('modules', 'staff', 'staff.repository.js'),
      path.join('modules', 'classes', 'class.repository.js'),
      path.join('modules', 'subjects', 'subject.repository.js')
    ];

    const violations = [];

    for (const filePath of files) {
      if (exemptSuffixes.some((suffix) => filePath.endsWith(suffix))) continue;

      const content = fs.readFileSync(filePath, 'utf8');
      const usesTimetableQuery = /\.(timetablePeriod|timetableTemplate)\s*\.\s*(findMany|findFirst|findUnique|count|groupBy)\b/.test(content);
      if (!usesTimetableQuery) continue;

      // class.service.js intentionally deletes across all years only inside deleteClass/deleteSection while using liveTimetableWhere in getTeacherAssignments
      const importsHelper = /timetable-year\.helper\.js/.test(content) && /liveTimetableWhere|timetableYearWhere|timetableYearForDate/.test(content);
      if (!importsHelper) {
        violations.push(path.relative(SRC_ROOT, filePath));
      }
    }

    expect(violations).toEqual([]);
  });
});
