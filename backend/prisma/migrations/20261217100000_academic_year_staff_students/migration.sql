-- Phase A: Additive Academic-Year Schema & Idempotent Backfill for Staff Directory & Student Directory
-- Purely additive DDL (no DROP, no TRUNCATE, no destructive ALTER).

-- 1. Permanent Staff Lifecycle Columns on staff_profiles
ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "employment_end_date" VARCHAR(10);
ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "exit_reason" VARCHAR(255);
ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "exit_notes" TEXT;

-- 2. Section Capacity (optional per-section capacity for balanced allocation)
ALTER TABLE "sections" ADD COLUMN IF NOT EXISTS "capacity" INTEGER;
ALTER TABLE "academic_year_sections" ADD COLUMN IF NOT EXISTS "capacity" INTEGER;

-- 3. Nullable academic_year_id on section_class_teachers (keeps existing unique constraint intact)
ALTER TABLE "section_class_teachers" ADD COLUMN IF NOT EXISTS "academic_year_id" UUID;

-- 4. Nullable academic_year_id, section_id, roll_number on admission_applications
ALTER TABLE "admission_applications" ADD COLUMN IF NOT EXISTS "academic_year_id" UUID;
ALTER TABLE "admission_applications" ADD COLUMN IF NOT EXISTS "section_id" UUID;
ALTER TABLE "admission_applications" ADD COLUMN IF NOT EXISTS "roll_number" VARCHAR(50);

-- 5. StaffAcademicYear Table (per-year roster)
CREATE TABLE IF NOT EXISTS "staff_academic_years" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "staff_profile_id" UUID NOT NULL,
    "roster_status" VARCHAR(30) NOT NULL DEFAULT 'PENDING',
    "designation" VARCHAR(100),
    "role_name" VARCHAR(100),
    "staff_type" VARCHAR(30),
    "notes" TEXT,
    "carried_from_year_id" UUID,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "staff_academic_years_pkey" PRIMARY KEY ("id")
);

-- 6. StudentAcademicYearEnrollment Table (per-year enrolment + promotion/allocation trail)
CREATE TABLE IF NOT EXISTS "student_academic_year_enrollments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "class_id" UUID,
    "section_id" UUID,
    "roll_number" VARCHAR(50),
    "status" VARCHAR(30) NOT NULL DEFAULT 'ACTIVE',
    "is_draft" BOOLEAN NOT NULL DEFAULT false,
    "previous_enrollment_id" UUID,
    "source_class_id" UUID,
    "source_section_id" UUID,
    "decision" VARCHAR(30),
    "decision_notes" TEXT,
    "allocation_strategy" VARCHAR(40),
    "exception_flag" BOOLEAN NOT NULL DEFAULT false,
    "exception_reason" VARCHAR(255),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "confirmed_by_id" UUID,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "student_academic_year_enrollments_pkey" PRIMARY KEY ("id")
);

-- 7. AcademicYearClassProgression Table (school-configurable source class -> destination class mapping)
CREATE TABLE IF NOT EXISTS "academic_year_class_progressions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "source_year_id" UUID NOT NULL,
    "source_class_id" UUID NOT NULL,
    "target_class_id" UUID,
    "is_terminal" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "academic_year_class_progressions_pkey" PRIMARY KEY ("id")
);

-- 8. Indexes & Unique Constraints
CREATE INDEX IF NOT EXISTS "staff_academic_years_school_id_academic_year_id_roster_stat_idx" ON "staff_academic_years"("school_id", "academic_year_id", "roster_status");
CREATE INDEX IF NOT EXISTS "staff_academic_years_school_id_staff_profile_id_idx" ON "staff_academic_years"("school_id", "staff_profile_id");
CREATE UNIQUE INDEX IF NOT EXISTS "staff_academic_years_school_id_id_key" ON "staff_academic_years"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "staff_academic_years_school_id_academic_year_id_staff_profi_key" ON "staff_academic_years"("school_id", "academic_year_id", "staff_profile_id");

CREATE INDEX IF NOT EXISTS "idx_student_year_enrollments_class_sec" ON "student_academic_year_enrollments"("school_id", "academic_year_id", "class_id", "section_id");
CREATE INDEX IF NOT EXISTS "idx_student_year_enrollments_status" ON "student_academic_year_enrollments"("school_id", "academic_year_id", "status");
CREATE INDEX IF NOT EXISTS "student_academic_year_enrollments_school_id_student_id_idx" ON "student_academic_year_enrollments"("school_id", "student_id");
CREATE INDEX IF NOT EXISTS "student_academic_year_enrollments_previous_enrollment_id_idx" ON "student_academic_year_enrollments"("previous_enrollment_id");
CREATE UNIQUE INDEX IF NOT EXISTS "student_academic_year_enrollments_school_id_id_key" ON "student_academic_year_enrollments"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "student_academic_year_enrollments_school_id_academic_year_i_key" ON "student_academic_year_enrollments"("school_id", "academic_year_id", "student_id");

CREATE INDEX IF NOT EXISTS "academic_year_class_progressions_school_id_academic_year_id_idx" ON "academic_year_class_progressions"("school_id", "academic_year_id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_class_progressions_school_id_id_key" ON "academic_year_class_progressions"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_class_progressions_school_id_academic_year_id_key" ON "academic_year_class_progressions"("school_id", "academic_year_id", "source_class_id");

CREATE INDEX IF NOT EXISTS "admission_applications_school_id_academic_year_id_idx" ON "admission_applications"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "section_class_teachers_school_id_academic_year_id_section_i_idx" ON "section_class_teachers"("school_id", "academic_year_id", "section_id");
CREATE INDEX IF NOT EXISTS "section_class_teachers_school_id_academic_year_id_staff_id_idx" ON "section_class_teachers"("school_id", "academic_year_id", "staff_id");

-- 9. Foreign Keys (added idempotently)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'section_class_teachers_school_id_academic_year_id_fkey') THEN
    ALTER TABLE "section_class_teachers" ADD CONSTRAINT "section_class_teachers_school_id_academic_year_id_fkey"
      FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_academic_years_school_id_fkey') THEN
    ALTER TABLE "staff_academic_years" ADD CONSTRAINT "staff_academic_years_school_id_fkey"
      FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_academic_years_school_id_academic_year_id_fkey') THEN
    ALTER TABLE "staff_academic_years" ADD CONSTRAINT "staff_academic_years_school_id_academic_year_id_fkey"
      FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_academic_years_school_id_staff_profile_id_fkey') THEN
    ALTER TABLE "staff_academic_years" ADD CONSTRAINT "staff_academic_years_school_id_staff_profile_id_fkey"
      FOREIGN KEY ("school_id", "staff_profile_id") REFERENCES "staff_profiles"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_academic_year_enrollments_school_id_fkey') THEN
    ALTER TABLE "student_academic_year_enrollments" ADD CONSTRAINT "student_academic_year_enrollments_school_id_fkey"
      FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_academic_year_enrollments_school_id_academic_year__fkey') THEN
    ALTER TABLE "student_academic_year_enrollments" ADD CONSTRAINT "student_academic_year_enrollments_school_id_academic_year__fkey"
      FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_academic_year_enrollments_school_id_student_id_fkey') THEN
    ALTER TABLE "student_academic_year_enrollments" ADD CONSTRAINT "student_academic_year_enrollments_school_id_student_id_fkey"
      FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_academic_year_enrollments_school_id_class_id_fkey') THEN
    ALTER TABLE "student_academic_year_enrollments" ADD CONSTRAINT "student_academic_year_enrollments_school_id_class_id_fkey"
      FOREIGN KEY ("school_id", "class_id") REFERENCES "classes"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_academic_year_enrollments_school_id_section_id_fkey') THEN
    ALTER TABLE "student_academic_year_enrollments" ADD CONSTRAINT "student_academic_year_enrollments_school_id_section_id_fkey"
      FOREIGN KEY ("school_id", "section_id") REFERENCES "sections"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_academic_year_enrollments_previous_enrollment_id_fkey') THEN
    ALTER TABLE "student_academic_year_enrollments" ADD CONSTRAINT "student_academic_year_enrollments_previous_enrollment_id_fkey"
      FOREIGN KEY ("previous_enrollment_id") REFERENCES "student_academic_year_enrollments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'academic_year_class_progressions_school_id_fkey') THEN
    ALTER TABLE "academic_year_class_progressions" ADD CONSTRAINT "academic_year_class_progressions_school_id_fkey"
      FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'academic_year_class_progressions_school_id_academic_year_i_fkey') THEN
    ALTER TABLE "academic_year_class_progressions" ADD CONSTRAINT "academic_year_class_progressions_school_id_academic_year_i_fkey"
      FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'academic_year_class_progressions_school_id_source_class_id_fkey') THEN
    ALTER TABLE "academic_year_class_progressions" ADD CONSTRAINT "academic_year_class_progressions_school_id_source_class_id_fkey"
      FOREIGN KEY ("school_id", "source_class_id") REFERENCES "classes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'academic_year_class_progressions_school_id_target_class_id_fkey') THEN
    ALTER TABLE "academic_year_class_progressions" ADD CONSTRAINT "academic_year_class_progressions_school_id_target_class_id_fkey"
      FOREIGN KEY ("school_id", "target_class_id") REFERENCES "classes"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
  END IF;
END $$;

-- 10. Idempotent Data Backfill into Each School's Current Academic Year

-- Ensure any school lacking a current academic year gets one safely before backfilling
INSERT INTO "academic_years" ("id", "school_id", "label", "start_date", "end_date", "status", "is_current", "created_at", "updated_at")
SELECT
  gen_random_uuid(),
  s."id",
  '2026-2027',
  '2026-04-01',
  '2027-03-31',
  'ACTIVE',
  true,
  NOW(),
  NOW()
FROM "schools" s
WHERE NOT EXISTS (
  SELECT 1 FROM "academic_years" ay WHERE ay."school_id" = s."id" AND ay."is_current" = true
)
ON CONFLICT ("school_id", "label") DO NOTHING;

-- Backfill section_class_teachers.academic_year_id where NULL
UPDATE "section_class_teachers" sct
SET "academic_year_id" = ay."id"
FROM "academic_years" ay
WHERE ay."school_id" = sct."school_id"
  AND ay."is_current" = true
  AND sct."academic_year_id" IS NULL;

-- Backfill staff_academic_years from existing staff_profiles into the current academic year
INSERT INTO "staff_academic_years" (
  "id",
  "school_id",
  "academic_year_id",
  "staff_profile_id",
  "roster_status",
  "designation",
  "role_name",
  "staff_type",
  "decided_at",
  "confirmed_at",
  "created_at",
  "updated_at"
)
SELECT
  gen_random_uuid(),
  sp."school_id",
  ay."id",
  sp."id",
  CASE
    WHEN LOWER(COALESCE(sp."status", 'active')) IN ('resigned', 'relieved', 'terminated', 'inactive') THEN 'NOT_CONTINUING'
    ELSE 'CONTINUING'
  END,
  sp."designation",
  (
    SELECT r."name"
    FROM "user_role_assignments" ura
    JOIN "school_roles" r ON r."id" = ura."school_role_id"
    WHERE ura."user_id" = sp."user_id"
    ORDER BY ura."assigned_at" ASC
    LIMIT 1
  ),
  sp."staff_type",
  NOW(),
  NOW(),
  NOW(),
  NOW()
FROM "staff_profiles" sp
JOIN "academic_years" ay
  ON ay."school_id" = sp."school_id" AND ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "staff_profile_id") DO NOTHING;

-- Backfill student_academic_year_enrollments from existing students into the current academic year
INSERT INTO "student_academic_year_enrollments" (
  "id",
  "school_id",
  "academic_year_id",
  "student_id",
  "class_id",
  "section_id",
  "roll_number",
  "status",
  "is_draft",
  "confirmed_at",
  "created_at",
  "updated_at"
)
SELECT
  gen_random_uuid(),
  st."school_id",
  ay."id",
  st."id",
  st."class_id",
  st."section_id",
  st."roll_number",
  CASE
    WHEN UPPER(COALESCE(st."status", 'ACTIVE')) = 'TRANSFERRED' THEN 'TRANSFERRED'
    WHEN UPPER(COALESCE(st."status", 'ACTIVE')) IN ('GRADUATED', 'ALUMNI') THEN 'GRADUATED'
    WHEN UPPER(COALESCE(st."status", 'ACTIVE')) IN ('WITHDRAWN', 'INACTIVE') THEN 'WITHDRAWN'
    ELSE 'ACTIVE'
  END,
  false,
  NOW(),
  NOW(),
  NOW()
FROM "students" st
JOIN "academic_years" ay
  ON ay."school_id" = st."school_id" AND ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "student_id") DO NOTHING;

-- Seed academic_year_module_setups for STAFF and STUDENTS in current years
INSERT INTO "academic_year_module_setups" (
  "id",
  "school_id",
  "academic_year_id",
  "module_key",
  "status",
  "completed_at",
  "created_at",
  "updated_at"
)
SELECT
  gen_random_uuid(),
  ay."school_id",
  ay."id",
  'STAFF',
  CASE
    WHEN EXISTS (SELECT 1 FROM "staff_academic_years" say WHERE say."school_id" = ay."school_id" AND say."academic_year_id" = ay."id")
      THEN 'COMPLETED'
    ELSE 'NOT_CONFIGURED'
  END,
  CASE
    WHEN EXISTS (SELECT 1 FROM "staff_academic_years" say WHERE say."school_id" = ay."school_id" AND say."academic_year_id" = ay."id")
      THEN NOW()
    ELSE NULL
  END,
  NOW(),
  NOW()
FROM "academic_years" ay
WHERE ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "module_key") DO NOTHING;

INSERT INTO "academic_year_module_setups" (
  "id",
  "school_id",
  "academic_year_id",
  "module_key",
  "status",
  "completed_at",
  "created_at",
  "updated_at"
)
SELECT
  gen_random_uuid(),
  ay."school_id",
  ay."id",
  'STUDENTS',
  CASE
    WHEN EXISTS (SELECT 1 FROM "student_academic_year_enrollments" sae WHERE sae."school_id" = ay."school_id" AND sae."academic_year_id" = ay."id")
      THEN 'COMPLETED'
    ELSE 'NOT_CONFIGURED'
  END,
  CASE
    WHEN EXISTS (SELECT 1 FROM "student_academic_year_enrollments" sae WHERE sae."school_id" = ay."school_id" AND sae."academic_year_id" = ay."id")
      THEN NOW()
    ELSE NULL
  END,
  NOW(),
  NOW()
FROM "academic_years" ay
WHERE ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "module_key") DO NOTHING;
