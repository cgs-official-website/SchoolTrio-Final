ALTER TABLE "hr_payroll_records"
  ADD COLUMN "pay_period" VARCHAR(7),
  ADD COLUMN "academic_year_id" UUID;

-- 1. Read the month text into YYYY-MM. Anything unreadable stays empty.
UPDATE "hr_payroll_records"
SET "pay_period" = "month"
WHERE "month" ~ '^\d{4}-(0[1-9]|1[0-2])$';

UPDATE "hr_payroll_records" h
SET "pay_period" = substring(h."month" from '(\d{4})') || '-' ||
    lpad((((position(lower(substring(h."month" from '^[A-Za-z]{3}')) in 'janfebmaraprmayjunjulaugsepoctnovdec') + 2) / 3))::text, 2, '0')
WHERE h."pay_period" IS NULL
  AND h."month" ~ '^[A-Za-z]{3,9}\.?\s*,?\s*\d{4}$'
  AND position(lower(substring(h."month" from '^[A-Za-z]{3}')) in 'janfebmaraprmayjunjulaugsepoctnovdec') > 0
  AND position(lower(substring(h."month" from '^[A-Za-z]{3}')) in 'janfebmaraprmayjunjulaugsepoctnovdec') % 3 = 1;

-- 2. Link each record to the latest academic year that starts on or before its month
--    (at most 3 months past that year's end, so April-May stay with a June-March year)
UPDATE "hr_payroll_records" h
SET "academic_year_id" = (
  SELECT a.id FROM "academic_years" a
  WHERE a.school_id = h.school_id
    AND a.start_date <= h.pay_period || '-01'
    AND (
      (substr(h.pay_period, 1, 4)::int * 12 + substr(h.pay_period, 6, 2)::int)
      - (substr(a.end_date, 1, 4)::int * 12 + substr(a.end_date, 6, 2)::int) <= 3
    )
  ORDER BY a.start_date DESC
  LIMIT 1
)
WHERE h.pay_period IS NOT NULL;

-- 3. Closed April-March years for older payroll that no year covers yet
INSERT INTO "academic_years" ("id", "school_id", "label", "start_date", "end_date", "status", "is_current", "created_at", "updated_at")
SELECT gen_random_uuid(), x.school_id, x.sy || '-' || (x.sy + 1), x.sy || '-04-01', (x.sy + 1) || '-03-31',
       'CLOSED', false, NOW(), NOW()
FROM (
  SELECT DISTINCT h.school_id,
    CASE WHEN substr(h.pay_period, 6, 2)::int >= 4
         THEN substr(h.pay_period, 1, 4)::int
         ELSE substr(h.pay_period, 1, 4)::int - 1 END AS sy
  FROM "hr_payroll_records" h
  WHERE h.pay_period IS NOT NULL AND h.academic_year_id IS NULL
) x
WHERE NOT EXISTS (
  SELECT 1 FROM "academic_years" a
  WHERE a.school_id = x.school_id
    AND (a.label = x.sy || '-' || (x.sy + 1)
         OR (a.start_date <= (x.sy + 1) || '-03-31' AND a.end_date >= x.sy || '-04-01'))
);

-- 4. Link those records too
UPDATE "hr_payroll_records" h
SET "academic_year_id" = (
  SELECT a.id FROM "academic_years" a
  WHERE a.school_id = h.school_id
    AND a.start_date <= h.pay_period || '-01'
    AND (
      (substr(h.pay_period, 1, 4)::int * 12 + substr(h.pay_period, 6, 2)::int)
      - (substr(a.end_date, 1, 4)::int * 12 + substr(a.end_date, 6, 2)::int) <= 3
    )
  ORDER BY a.start_date DESC
  LIMIT 1
)
WHERE h.pay_period IS NOT NULL AND h.academic_year_id IS NULL;

CREATE INDEX "hr_payroll_records_school_id_academic_year_id_idx"
  ON "hr_payroll_records"("school_id", "academic_year_id");

ALTER TABLE "hr_payroll_records"
  ADD CONSTRAINT "hr_payroll_records_academic_year_id_fkey"
  FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE SET NULL ON UPDATE CASCADE;