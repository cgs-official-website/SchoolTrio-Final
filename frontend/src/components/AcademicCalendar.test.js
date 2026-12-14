import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { dateFnsLocalizer } from 'react-big-calendar';
import format from 'date-fns/format';
import parse from 'date-fns/parse';
import startOfWeek from 'date-fns/startOfWeek';
import getDay from 'date-fns/getDay';
import enUS from 'date-fns/locale/en-US';
import { eventSegments } from 'react-big-calendar/lib/utils/eventLevels.js';
import {
  parseLocalDate,
  endOfLocalDay,
  formatLocalDate,
  mapApiEventToCalendarEvent
} from './AcademicCalendar.jsx';

const localizer = dateFnsLocalizer({
  format,
  parse,
  startOfWeek,
  getDay,
  locales: { 'en-US': enUS }
});

const calendarSource = fs.readFileSync(
  path.resolve(__dirname, 'AcademicCalendar.jsx'),
  'utf8'
);

const indexCssSource = fs.readFileSync(
  path.resolve(__dirname, '../index.css'),
  'utf8'
);

describe('AcademicCalendar End Date & Dark Mode Dropdowns', () => {
  describe('Event date mapping & react-big-calendar segment span', () => {
    // Week starting Sunday Nov 29, 2026 -> Saturday Dec 5, 2026 (indexes 0..6: Nov 29..Dec 5)
    // Next week Sunday Dec 6, 2026 -> Saturday Dec 12, 2026 (indexes 0..6: Dec 6..12)
    // Better: Dec 1..7 starting Tuesday or standard week Nov 29..Dec 5 + Dec 6..12, or Mon..Sun starting Dec 1..7:
    const weekDec1To7 = [1, 2, 3, 4, 5, 6, 7].map((d) => new Date(2026, 11, d));
    const accessors = {
      start: (e) => e.start,
      end: (e) => e.end
    };

    it('renders a multi-day event from the 4th to the 6th across the 4th, 5th, and 6th (span = 3)', () => {
      const mapped = mapApiEventToCalendarEvent({
        id: 'ev-1',
        title: 'Annual Sports Meet',
        date: '2026-12-04',
        endDate: '2026-12-06',
        type: 'event'
      });

      expect(mapped.start).toEqual(new Date(2026, 11, 4, 0, 0, 0, 0));
      expect(mapped.end).toEqual(new Date(2026, 11, 6, 23, 59, 59, 999));

      const seg = eventSegments(mapped, weekDec1To7, accessors, localizer);
      // 1-indexed within weekDec1To7: Dec 4 is col 4, Dec 5 is col 5, Dec 6 is col 6 -> left=4, right=6, span=3
      expect(seg).toEqual({
        event: mapped,
        span: 3,
        left: 4,
        right: 6
      });
    });

    it('renders a single-day event on one day only without spilling to the next day', () => {
      const mapped = mapApiEventToCalendarEvent({
        id: 'ev-2',
        title: 'Founders Day',
        date: '2026-12-06',
        endDate: '2026-12-06',
        type: 'holiday'
      });

      const seg = eventSegments(mapped, weekDec1To7, accessors, localizer);
      expect(seg).toEqual({
        event: mapped,
        span: 1,
        left: 6,
        right: 6
      });
    });

    it('guards endDate < startDate by falling back to startDate end-of-day', () => {
      const mapped = mapApiEventToCalendarEvent({
        id: 'ev-3',
        title: 'Invalid Range Event',
        date: '2026-12-06',
        endDate: '2026-12-04',
        type: 'event'
      });

      expect(mapped.start).toEqual(new Date(2026, 11, 6, 0, 0, 0, 0));
      expect(mapped.end).toEqual(new Date(2026, 11, 6, 23, 59, 59, 999));
    });

    it('preserves exact saved YYYY-MM-DD end date when opening an event for edit', () => {
      const saved = {
        id: 'ev-4',
        title: 'Midterm Exams',
        date: '2026-12-04',
        endDate: '2026-12-06',
        type: 'exam'
      };
      const calendarEvent = mapApiEventToCalendarEvent(saved);

      const editStart = calendarEvent.date || formatLocalDate(calendarEvent.start);
      const editEndFromEndDate = calendarEvent.endDate || formatLocalDate(calendarEvent.end);
      const editEndFromDateObj = formatLocalDate(calendarEvent.end);

      expect(editStart).toBe('2026-12-04');
      expect(editEndFromEndDate).toBe('2026-12-06');
      expect(editEndFromDateObj).toBe('2026-12-06');
      expect(endOfLocalDay(parseLocalDate('2026-12-06'))).toEqual(new Date(2026, 11, 6, 23, 59, 59, 999));
    });
  });

  describe('Dark mode select, options & modal inputs', () => {
    it('styles the Event Type select, its options, and Title/Start/End inputs with dark-mode colors and color-scheme', () => {
      expect(calendarSource).toContain(
        'bg-white dark:bg-slate-900 text-slate-900 dark:text-white dark:[color-scheme:dark]'
      );
      expect(calendarSource).toContain(
        '<option value="event" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white">General Event</option>'
      );
      expect(calendarSource).toContain(
        '<option value="holiday" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white">Holiday</option>'
      );
      expect(calendarSource).toContain(
        '<option value="exam" className="bg-white text-slate-900 dark:bg-slate-900 dark:text-white">Examination</option>'
      );
    });

    it('extends global index.css with select option colors and dark color-scheme without breaking light mode', () => {
      expect(indexCssSource).toContain('select option');
      expect(indexCssSource).toContain('background-color: #ffffff;');
      expect(indexCssSource).toContain('color-scheme: dark;');
      expect(indexCssSource).toContain('.dark select option');
      expect(indexCssSource).toContain('background-color: #0f172a;');
    });
  });
});
