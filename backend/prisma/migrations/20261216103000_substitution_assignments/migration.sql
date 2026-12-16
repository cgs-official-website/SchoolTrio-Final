-- Phase 1: Substitution Timetable Module (substitution_assignments)
-- Additive, idempotent migration matching Prisma model SubstitutionAssignment

CREATE TABLE IF NOT EXISTS "substitution_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "leave_application_id" UUID NOT NULL,
  "timetable_period_id" UUID,
  "date" VARCHAR(10) NOT NULL,
  "absent_teacher_id" UUID NOT NULL,
  "substitute_teacher_id" UUID,
  "class_id" UUID NOT NULL,
  "section_id" UUID,
  "subject_id" UUID,
  "period_number" INTEGER NOT NULL,
  "start_time" VARCHAR(10) NOT NULL,
  "end_time" VARCHAR(10) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "assignment_type" VARCHAR(20),
  "assigned_by" UUID,
  "assigned_at" TIMESTAMP(3),
  "published_by" UUID,
  "published_at" TIMESTAMP(3),
  "cancelled_at" TIMESTAMP(3),
  "cancel_reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "substitution_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "substitution_assignments_school_id_id_key"
  ON "substitution_assignments"("school_id", "id");

-- Idempotent slot generation uniqueness handling nullable section_id
CREATE UNIQUE INDEX IF NOT EXISTS "substitution_assignments_leave_date_period_class_section_key"
  ON "substitution_assignments" (
    "school_id",
    "leave_application_id",
    "date",
    "period_number",
    "class_id",
    COALESCE("section_id", '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- DB-level double-booking prevention: a substitute cannot hold two active assignments at the same date + period
CREATE UNIQUE INDEX IF NOT EXISTS "substitution_assignments_sub_date_period_active_key"
  ON "substitution_assignments" (
    "school_id",
    "substitute_teacher_id",
    "date",
    "period_number"
  )
  WHERE "status" <> 'CANCELLED' AND "substitute_teacher_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "substitution_assignments_school_id_substitute_teacher_id_date_status_idx"
  ON "substitution_assignments"("school_id", "substitute_teacher_id", "date", "status");

CREATE INDEX IF NOT EXISTS "substitution_assignments_school_id_date_status_idx"
  ON "substitution_assignments"("school_id", "date", "status");

CREATE INDEX IF NOT EXISTS "substitution_assignments_school_id_leave_application_id_idx"
  ON "substitution_assignments"("school_id", "leave_application_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_school_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_school_id_fkey"
      FOREIGN KEY ("school_id") REFERENCES "schools"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_school_id_leave_application_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_school_id_leave_application_id_fkey"
      FOREIGN KEY ("school_id", "leave_application_id") REFERENCES "leave_applications"("school_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_timetable_period_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_timetable_period_id_fkey"
      FOREIGN KEY ("timetable_period_id") REFERENCES "timetable_periods"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_school_id_absent_teacher_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_school_id_absent_teacher_id_fkey"
      FOREIGN KEY ("school_id", "absent_teacher_id") REFERENCES "staff_profiles"("school_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_substitute_teacher_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_substitute_teacher_id_fkey"
      FOREIGN KEY ("substitute_teacher_id") REFERENCES "staff_profiles"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_school_id_class_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_school_id_class_id_fkey"
      FOREIGN KEY ("school_id", "class_id") REFERENCES "classes"("school_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_section_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_section_id_fkey"
      FOREIGN KEY ("section_id") REFERENCES "sections"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'substitution_assignments_subject_id_fkey'
  ) THEN
    ALTER TABLE "substitution_assignments"
      ADD CONSTRAINT "substitution_assignments_subject_id_fkey"
      FOREIGN KEY ("subject_id") REFERENCES "subjects"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
