-- Additive, idempotent migration for Academic-Year-wise Timetables & Substitution

-- 1. Create TimetableYearSetup table (status controls whether a year's timetable is live when isCurrent=true)
CREATE TABLE IF NOT EXISTS "timetable_year_setups" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "source_year_id" UUID,
    "no_timetable_class_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "started_by_id" UUID,
    "published_by_id" UUID,
    "published_at" TIMESTAMP(3),
    "unpublished_by_id" UUID,
    "unpublished_at" TIMESTAMP(3),
    "unpublish_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "timetable_year_setups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "timetable_year_setups_school_id_academic_year_id_status_idx"
  ON "timetable_year_setups"("school_id", "academic_year_id", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_year_setups_school_id_id_key"
  ON "timetable_year_setups"("school_id", "id");

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_year_setups_school_id_academic_year_id_key"
  ON "timetable_year_setups"("school_id", "academic_year_id");

DO $$ BEGIN
  ALTER TABLE "timetable_year_setups"
    ADD CONSTRAINT "timetable_year_setups_school_id_fkey"
    FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "timetable_year_setups"
    ADD CONSTRAINT "timetable_year_setups_school_id_academic_year_id_fkey"
    FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 2. Add nullable academic-year columns to timetable_periods and timetable_templates
ALTER TABLE "timetable_periods"
  ADD COLUMN IF NOT EXISTS "academic_year_id" UUID,
  ADD COLUMN IF NOT EXISTS "carried_from_period_id" UUID,
  ADD COLUMN IF NOT EXISTS "needs_review" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "review_reason" VARCHAR(255);

ALTER TABLE "timetable_templates"
  ADD COLUMN IF NOT EXISTS "academic_year_id" UUID;

DO $$ BEGIN
  ALTER TABLE "timetable_periods"
    ADD CONSTRAINT "timetable_periods_school_id_academic_year_id_fkey"
    FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "timetable_templates"
    ADD CONSTRAINT "timetable_templates_school_id_academic_year_id_fkey"
    FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 3. Idempotent backfill: stamp NULL academic_year_id rows with each school's current year (do NOT guess when none exists),
--    and auto-create PUBLISHED TimetableYearSetup for every school current year that already has timetable rows.
DO $$
DECLARE
  stamped_periods INTEGER := 0;
  stamped_templates INTEGER := 0;
  skipped_period_schools INTEGER := 0;
  skipped_template_schools INTEGER := 0;
  created_setups INTEGER := 0;
BEGIN
  UPDATE "timetable_periods" tp
  SET "academic_year_id" = ay."id"
  FROM "academic_years" ay
  WHERE tp."academic_year_id" IS NULL
    AND ay."school_id" = tp."school_id"
    AND ay."is_current" = true;
  GET DIAGNOSTICS stamped_periods = ROW_COUNT;

  SELECT COUNT(DISTINCT tp."school_id") INTO skipped_period_schools
  FROM "timetable_periods" tp
  WHERE tp."academic_year_id" IS NULL;

  UPDATE "timetable_templates" tt
  SET "academic_year_id" = ay."id"
  FROM "academic_years" ay
  WHERE tt."academic_year_id" IS NULL
    AND ay."school_id" = tt."school_id"
    AND ay."is_current" = true;
  GET DIAGNOSTICS stamped_templates = ROW_COUNT;

  SELECT COUNT(DISTINCT tt."school_id") INTO skipped_template_schools
  FROM "timetable_templates" tt
  WHERE tt."academic_year_id" IS NULL;

  INSERT INTO "timetable_year_setups" (
    "id", "school_id", "academic_year_id", "status", "published_at", "created_at", "updated_at"
  )
  SELECT
    gen_random_uuid(),
    ay."school_id",
    ay."id",
    'PUBLISHED',
    NOW(),
    NOW(),
    NOW()
  FROM "academic_years" ay
  WHERE ay."is_current" = true
    AND (
      EXISTS (
        SELECT 1 FROM "timetable_periods" tp
        WHERE tp."school_id" = ay."school_id" AND tp."academic_year_id" = ay."id"
      )
      OR EXISTS (
        SELECT 1 FROM "timetable_templates" tt
        WHERE tt."school_id" = ay."school_id" AND tt."academic_year_id" = ay."id"
      )
    )
  ON CONFLICT ("school_id", "academic_year_id") DO NOTHING;
  GET DIAGNOSTICS created_setups = ROW_COUNT;

  RAISE NOTICE 'Timetable migration backfill: stamped_periods=%, stamped_templates=%, skipped_period_schools=%, skipped_template_schools=%, created_published_setups=%',
    stamped_periods, stamped_templates, skipped_period_schools, skipped_template_schools, created_setups;
END $$;

-- 4. Create ALL replacement year-aware and NULL-year partial/expression unique indexes BEFORE dropping legacy indexes
CREATE INDEX IF NOT EXISTS "timetable_periods_school_id_academic_year_id_class_id_day_o_idx"
  ON "timetable_periods"("school_id", "academic_year_id", "class_id", "day_of_week");

CREATE INDEX IF NOT EXISTS "timetable_periods_school_id_academic_year_id_teacher_id_day_idx"
  ON "timetable_periods"("school_id", "academic_year_id", "teacher_id", "day_of_week");

CREATE INDEX IF NOT EXISTS "timetable_periods_school_id_academic_year_id_needs_review_idx"
  ON "timetable_periods"("school_id", "academic_year_id", "needs_review");

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_periods_year_teacher_day_period_key"
  ON "timetable_periods"("school_id", "academic_year_id", "teacher_id", "day_of_week", "period_number");

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_periods_null_year_teacher_day_period_key"
  ON "timetable_periods"("school_id", "teacher_id", "day_of_week", "period_number")
  WHERE "academic_year_id" IS NULL AND "teacher_id" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_periods_year_class_section_day_period_key"
  ON "timetable_periods"(
    "school_id",
    "academic_year_id",
    "class_id",
    COALESCE("section_id", '00000000-0000-0000-0000-000000000000'::uuid),
    "day_of_week",
    "period_number"
  )
  WHERE "academic_year_id" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_periods_null_year_class_section_day_period_key"
  ON "timetable_periods"(
    "school_id",
    "class_id",
    COALESCE("section_id", '00000000-0000-0000-0000-000000000000'::uuid),
    "day_of_week",
    "period_number"
  )
  WHERE "academic_year_id" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_periods_year_carried_from_key"
  ON "timetable_periods"("school_id", "academic_year_id", "carried_from_period_id")
  WHERE "academic_year_id" IS NOT NULL AND "carried_from_period_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "timetable_templates_school_id_academic_year_id_idx"
  ON "timetable_templates"("school_id", "academic_year_id");

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_templates_school_year_key"
  ON "timetable_templates"("school_id", "academic_year_id");

CREATE UNIQUE INDEX IF NOT EXISTS "timetable_templates_school_null_year_key"
  ON "timetable_templates"("school_id")
  WHERE "academic_year_id" IS NULL;

-- 5. Drop old non-year-scoped unique indexes only after replacement indexes are created
DROP INDEX IF EXISTS "timetable_periods_teacher_day_period_key";
DROP INDEX IF EXISTS "timetable_periods_class_section_day_period_key";
DROP INDEX IF EXISTS "timetable_templates_school_id_key";
