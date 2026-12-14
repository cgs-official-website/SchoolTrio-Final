CREATE TABLE "academic_years" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "label" VARCHAR(20) NOT NULL,
  "start_date" VARCHAR(10) NOT NULL,
  "end_date" VARCHAR(10) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'UPCOMING',
  "is_current" BOOLEAN NOT NULL DEFAULT false,
  "closed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "academic_years_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "academic_years_school_id_id_key" ON "academic_years"("school_id", "id");
CREATE UNIQUE INDEX "academic_years_school_id_label_key" ON "academic_years"("school_id", "label");
CREATE INDEX "academic_years_school_id_is_current_idx" ON "academic_years"("school_id", "is_current");
-- Only one current year per school
CREATE UNIQUE INDEX "academic_years_one_current_per_school" ON "academic_years"("school_id") WHERE "is_current" = true;

ALTER TABLE "academic_years"
  ADD CONSTRAINT "academic_years_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 1. One current year per school from the existing setting (default 2026-2027). Dates default to April-March.
INSERT INTO "academic_years" ("id", "school_id", "label", "start_date", "end_date", "status", "is_current", "created_at", "updated_at")
SELECT gen_random_uuid(), s.id, y.label,
       split_part(y.label, '-', 1) || '-04-01',
       split_part(y.label, '-', 2) || '-03-31',
       'ACTIVE', true, NOW(), NOW()
FROM "schools" s
LEFT JOIN "school_settings" ss ON ss.school_id = s.id AND ss.category = 'academicConfig'
CROSS JOIN LATERAL (
  SELECT CASE
    WHEN ss.data->>'currentYear' ~ '^\d{4}-\d{4}$' THEN ss.data->>'currentYear'
    WHEN ss.data->>'currentYear' ~ '^\d{4}-\d{2}$'
      THEN substr(ss.data->>'currentYear', 1, 5) || substr(ss.data->>'currentYear', 1, 2) || substr(ss.data->>'currentYear', 6, 2)
    ELSE '2026-2027'
  END AS label
) y;

-- 2. One label format everywhere (2026-27 becomes 2026-2027). Skips any row that would collide.
UPDATE "attendance_stats" a
SET "academic_year" = substr(a."academic_year", 1, 5) || substr(a."academic_year", 1, 2) || substr(a."academic_year", 6, 2)
WHERE a."academic_year" ~ '^\d{4}-\d{2}$'
  AND NOT EXISTS (
    SELECT 1 FROM "attendance_stats" b
    WHERE b."school_id" = a."school_id"
      AND b."student_id" = a."student_id"
      AND b."academic_year" = substr(a."academic_year", 1, 5) || substr(a."academic_year", 1, 2) || substr(a."academic_year", 6, 2)
  );

UPDATE "examinations"
SET "academic_year" = substr("academic_year", 1, 5) || substr("academic_year", 1, 2) || substr("academic_year", 6, 2)
WHERE "academic_year" ~ '^\d{4}-\d{2}$';

-- 3. Closed year rows for any other label already used by exams
INSERT INTO "academic_years" ("id", "school_id", "label", "start_date", "end_date", "status", "is_current", "created_at", "updated_at")
SELECT gen_random_uuid(), x.school_id, x.academic_year,
       split_part(x.academic_year, '-', 1) || '-04-01',
       split_part(x.academic_year, '-', 2) || '-03-31',
       'CLOSED', false, NOW(), NOW()
FROM (
  SELECT DISTINCT school_id, academic_year FROM "examinations" WHERE academic_year ~ '^\d{4}-\d{4}$'
) x
WHERE NOT EXISTS (
  SELECT 1 FROM "academic_years" a WHERE a.school_id = x.school_id AND a.label = x.academic_year
);

-- 4. Link exams to their academic year
ALTER TABLE "examinations" ADD COLUMN "academic_year_id" UUID;

UPDATE "examinations" e
SET "academic_year_id" = a.id
FROM "academic_years" a
WHERE a.school_id = e.school_id AND a.label = e.academic_year;

CREATE INDEX "examinations_school_id_academic_year_id_idx" ON "examinations"("school_id", "academic_year_id");

ALTER TABLE "examinations"
  ADD CONSTRAINT "examinations_academic_year_id_fkey"
  FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE SET NULL ON UPDATE CASCADE;