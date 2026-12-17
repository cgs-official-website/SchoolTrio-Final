-- Ensure timetable_periods cannot contain stale null-section rows for sectioned classes,
-- duplicate teacher double-bookings, or duplicate class/section period slots.

-- 1. Remove invalid null-section rows where the class has one or more sections
DELETE FROM "timetable_periods" tp
WHERE tp."section_id" IS NULL
  AND EXISTS (
    SELECT 1
    FROM "sections" s
    WHERE s."school_id" = tp."school_id"
      AND s."class_id" = tp."class_id"
  );

-- 2. Deduplicate any existing (school_id, class_id, section_id, day_of_week, period_number) rows (keep newest)
DELETE FROM "timetable_periods" tp
USING (
  SELECT "id",
    ROW_NUMBER() OVER (
      PARTITION BY
        "school_id",
        "class_id",
        COALESCE("section_id", '00000000-0000-0000-0000-000000000000'::uuid),
        "day_of_week",
        "period_number"
      ORDER BY "updated_at" DESC, "created_at" DESC, "id" DESC
    ) AS rn
  FROM "timetable_periods"
) dup
WHERE tp."id" = dup."id"
  AND dup.rn > 1;

-- 3. Deduplicate any existing (school_id, teacher_id, day_of_week, period_number) rows (keep newest)
DELETE FROM "timetable_periods" tp
USING (
  SELECT "id",
    ROW_NUMBER() OVER (
      PARTITION BY "school_id", "teacher_id", "day_of_week", "period_number"
      ORDER BY "updated_at" DESC, "created_at" DESC, "id" DESC
    ) AS rn
  FROM "timetable_periods"
  WHERE "teacher_id" IS NOT NULL
) dup
WHERE tp."id" = dup."id"
  AND dup.rn > 1;

-- 4. Unique constraint on (school_id, teacher_id, day_of_week, period_number)
CREATE UNIQUE INDEX IF NOT EXISTS "timetable_periods_teacher_day_period_key"
  ON "timetable_periods"("school_id", "teacher_id", "day_of_week", "period_number");

-- 5. Unique constraint on (school_id, class_id, section_id, day_of_week, period_number), treating NULL section_id uniformly
CREATE UNIQUE INDEX IF NOT EXISTS "timetable_periods_class_section_day_period_key"
  ON "timetable_periods"(
    "school_id",
    "class_id",
    COALESCE("section_id", '00000000-0000-0000-0000-000000000000'::uuid),
    "day_of_week",
    "period_number"
  );
