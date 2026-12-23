-- Academic-year-wise Classes, Sections, Class Teachers, Subjects, Subject Teachers, and Setup Status
-- Additive migration with safe backfilling for all existing current academic years.

CREATE TABLE IF NOT EXISTS "academic_year_classes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "academic_year_id" UUID NOT NULL,
  "class_id" UUID NOT NULL,
  "name" VARCHAR(100),
  "category_id" UUID,
  "grade_level" INTEGER,
  "class_teacher_id" UUID,
  "suggested_teacher_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "carried_from_year_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "academic_year_classes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_classes_school_id_id_key" ON "academic_year_classes"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_classes_school_id_academic_year_id_class_id_key" ON "academic_year_classes"("school_id", "academic_year_id", "class_id");
CREATE INDEX IF NOT EXISTS "academic_year_classes_school_id_academic_year_id_idx" ON "academic_year_classes"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "academic_year_classes_class_id_idx" ON "academic_year_classes"("class_id");

ALTER TABLE "academic_year_classes"
  ADD CONSTRAINT "academic_year_classes_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_classes"
  ADD CONSTRAINT "academic_year_classes_school_id_academic_year_id_fkey"
  FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_classes"
  ADD CONSTRAINT "academic_year_classes_school_id_class_id_fkey"
  FOREIGN KEY ("school_id", "class_id") REFERENCES "classes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_classes"
  ADD CONSTRAINT "academic_year_classes_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "class_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "academic_year_classes"
  ADD CONSTRAINT "academic_year_classes_class_teacher_id_fkey"
  FOREIGN KEY ("class_teacher_id") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "academic_year_class_teachers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "academic_year_id" UUID NOT NULL,
  "year_class_id" UUID NOT NULL,
  "class_id" UUID NOT NULL,
  "staff_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "academic_year_class_teachers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_class_teachers_year_class_id_staff_id_key" ON "academic_year_class_teachers"("year_class_id", "staff_id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_class_teachers_school_id_academic_year_id_cla_key" ON "academic_year_class_teachers"("school_id", "academic_year_id", "class_id", "staff_id");
CREATE INDEX IF NOT EXISTS "academic_year_class_teachers_school_id_academic_year_id_st_idx" ON "academic_year_class_teachers"("school_id", "academic_year_id", "staff_id");

ALTER TABLE "academic_year_class_teachers"
  ADD CONSTRAINT "academic_year_class_teachers_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_class_teachers"
  ADD CONSTRAINT "academic_year_class_teachers_school_id_academic_year_id_fkey"
  FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_class_teachers"
  ADD CONSTRAINT "academic_year_class_teachers_school_id_year_class_id_fkey"
  FOREIGN KEY ("school_id", "year_class_id") REFERENCES "academic_year_classes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_class_teachers"
  ADD CONSTRAINT "academic_year_class_teachers_school_id_class_id_fkey"
  FOREIGN KEY ("school_id", "class_id") REFERENCES "classes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_class_teachers"
  ADD CONSTRAINT "academic_year_class_teachers_school_id_staff_id_fkey"
  FOREIGN KEY ("school_id", "staff_id") REFERENCES "staff_profiles"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "academic_year_sections" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "academic_year_id" UUID NOT NULL,
  "year_class_id" UUID NOT NULL,
  "class_id" UUID NOT NULL,
  "section_id" UUID NOT NULL,
  "name" VARCHAR(50),
  "class_teacher_id" UUID,
  "suggested_teacher_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "academic_year_sections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_sections_school_id_id_key" ON "academic_year_sections"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_sections_school_id_academic_year_id_section__key" ON "academic_year_sections"("school_id", "academic_year_id", "section_id");
CREATE INDEX IF NOT EXISTS "academic_year_sections_school_id_academic_year_id_class_id_idx" ON "academic_year_sections"("school_id", "academic_year_id", "class_id");
CREATE INDEX IF NOT EXISTS "academic_year_sections_year_class_id_idx" ON "academic_year_sections"("year_class_id");

ALTER TABLE "academic_year_sections"
  ADD CONSTRAINT "academic_year_sections_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_sections"
  ADD CONSTRAINT "academic_year_sections_school_id_academic_year_id_fkey"
  FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_sections"
  ADD CONSTRAINT "academic_year_sections_school_id_year_class_id_fkey"
  FOREIGN KEY ("school_id", "year_class_id") REFERENCES "academic_year_classes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_sections"
  ADD CONSTRAINT "academic_year_sections_school_id_class_id_fkey"
  FOREIGN KEY ("school_id", "class_id") REFERENCES "classes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_sections"
  ADD CONSTRAINT "academic_year_sections_school_id_section_id_fkey"
  FOREIGN KEY ("school_id", "section_id") REFERENCES "sections"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_sections"
  ADD CONSTRAINT "academic_year_sections_class_teacher_id_fkey"
  FOREIGN KEY ("class_teacher_id") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "academic_year_section_teachers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "academic_year_id" UUID NOT NULL,
  "year_section_id" UUID NOT NULL,
  "section_id" UUID NOT NULL,
  "staff_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "academic_year_section_teachers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_section_teachers_year_section_id_staff_id_key" ON "academic_year_section_teachers"("year_section_id", "staff_id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_section_teachers_school_id_academic_year_id__key" ON "academic_year_section_teachers"("school_id", "academic_year_id", "section_id", "staff_id");
CREATE INDEX IF NOT EXISTS "academic_year_section_teachers_school_id_academic_year_id__idx" ON "academic_year_section_teachers"("school_id", "academic_year_id", "staff_id");

ALTER TABLE "academic_year_section_teachers"
  ADD CONSTRAINT "academic_year_section_teachers_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_section_teachers"
  ADD CONSTRAINT "academic_year_section_teachers_school_id_academic_year_id_fkey"
  FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_section_teachers"
  ADD CONSTRAINT "academic_year_section_teachers_school_id_year_section_id_fkey"
  FOREIGN KEY ("school_id", "year_section_id") REFERENCES "academic_year_sections"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_section_teachers"
  ADD CONSTRAINT "academic_year_section_teachers_school_id_section_id_fkey"
  FOREIGN KEY ("school_id", "section_id") REFERENCES "sections"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_section_teachers"
  ADD CONSTRAINT "academic_year_section_teachers_school_id_staff_id_fkey"
  FOREIGN KEY ("school_id", "staff_id") REFERENCES "staff_profiles"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "academic_year_subjects" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "academic_year_id" UUID NOT NULL,
  "subject_id" UUID NOT NULL,
  "name" VARCHAR(100),
  "code" VARCHAR(50),
  "credits" DECIMAL(3, 1),
  "suggested_teacher_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "carried_from_year_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "academic_year_subjects_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_subjects_school_id_id_key" ON "academic_year_subjects"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_subjects_school_id_academic_year_id_subject__key" ON "academic_year_subjects"("school_id", "academic_year_id", "subject_id");
CREATE INDEX IF NOT EXISTS "academic_year_subjects_school_id_academic_year_id_idx" ON "academic_year_subjects"("school_id", "academic_year_id");

ALTER TABLE "academic_year_subjects"
  ADD CONSTRAINT "academic_year_subjects_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_subjects"
  ADD CONSTRAINT "academic_year_subjects_school_id_academic_year_id_fkey"
  FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_subjects"
  ADD CONSTRAINT "academic_year_subjects_school_id_subject_id_fkey"
  FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "academic_year_subject_teachers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "academic_year_id" UUID NOT NULL,
  "year_subject_id" UUID NOT NULL,
  "subject_id" UUID NOT NULL,
  "staff_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "academic_year_subject_teachers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_subject_teachers_year_subject_id_staff_id_key" ON "academic_year_subject_teachers"("year_subject_id", "staff_id");
CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_subject_teachers_school_id_academic_year_id__key" ON "academic_year_subject_teachers"("school_id", "academic_year_id", "subject_id", "staff_id");
CREATE INDEX IF NOT EXISTS "academic_year_subject_teachers_school_id_academic_year_id__idx" ON "academic_year_subject_teachers"("school_id", "academic_year_id", "staff_id");

ALTER TABLE "academic_year_subject_teachers"
  ADD CONSTRAINT "academic_year_subject_teachers_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_subject_teachers"
  ADD CONSTRAINT "academic_year_subject_teachers_school_id_academic_year_id_fkey"
  FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_subject_teachers"
  ADD CONSTRAINT "academic_year_subject_teachers_school_id_year_subject_id_fkey"
  FOREIGN KEY ("school_id", "year_subject_id") REFERENCES "academic_year_subjects"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_subject_teachers"
  ADD CONSTRAINT "academic_year_subject_teachers_school_id_subject_id_fkey"
  FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_subject_teachers"
  ADD CONSTRAINT "academic_year_subject_teachers_school_id_staff_id_fkey"
  FOREIGN KEY ("school_id", "staff_id") REFERENCES "staff_profiles"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "academic_year_module_setups" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "academic_year_id" UUID NOT NULL,
  "module_key" VARCHAR(40) NOT NULL,
  "status" VARCHAR(30) NOT NULL DEFAULT 'NOT_CONFIGURED',
  "carried_from_year_id" UUID,
  "carried_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "completed_by_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "academic_year_module_setups_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_year_module_setups_school_id_academic_year_id_mod_key" ON "academic_year_module_setups"("school_id", "academic_year_id", "module_key");
CREATE INDEX IF NOT EXISTS "academic_year_module_setups_school_id_academic_year_id_idx" ON "academic_year_module_setups"("school_id", "academic_year_id");

ALTER TABLE "academic_year_module_setups"
  ADD CONSTRAINT "academic_year_module_setups_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "academic_year_module_setups"
  ADD CONSTRAINT "academic_year_module_setups_school_id_academic_year_id_fkey"
  FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================
-- BACKFILL EXISTING CURRENT ACADEMIC YEAR DATA SAFELY
-- ============================================================

-- 1. Backfill classes into each school's current academic year
INSERT INTO "academic_year_classes" (
  "id", "school_id", "academic_year_id", "class_id", "name", "category_id", "grade_level", "class_teacher_id", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(), c."school_id", ay."id", c."id", c."name", c."category_id", c."grade_level", c."class_teacher_id", c."created_at", NOW()
FROM "classes" c
INNER JOIN "academic_years" ay
  ON ay."school_id" = c."school_id" AND ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "class_id") DO NOTHING;

-- 2. Backfill sectionless class teachers into academic_year_class_teachers
INSERT INTO "academic_year_class_teachers" (
  "id", "school_id", "academic_year_id", "year_class_id", "class_id", "staff_id", "created_at"
)
SELECT
  gen_random_uuid(), ayc."school_id", ayc."academic_year_id", ayc."id", ayc."class_id", c."class_teacher_id", NOW()
FROM "academic_year_classes" ayc
INNER JOIN "classes" c ON c."school_id" = ayc."school_id" AND c."id" = ayc."class_id"
INNER JOIN "staff_profiles" sp ON sp."school_id" = c."school_id" AND sp."id" = c."class_teacher_id"
WHERE c."class_teacher_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "sections" s WHERE s."school_id" = c."school_id" AND s."class_id" = c."id")
ON CONFLICT ("school_id", "academic_year_id", "class_id", "staff_id") DO NOTHING;

-- 3. Backfill sections into each school's current academic year
INSERT INTO "academic_year_sections" (
  "id", "school_id", "academic_year_id", "year_class_id", "class_id", "section_id", "name", "class_teacher_id", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(), s."school_id", ayc."academic_year_id", ayc."id", s."class_id", s."id", s."name", s."class_teacher_id", s."created_at", NOW()
FROM "sections" s
INNER JOIN "academic_year_classes" ayc
  ON ayc."school_id" = s."school_id" AND ayc."class_id" = s."class_id"
INNER JOIN "academic_years" ay
  ON ay."school_id" = ayc."school_id" AND ay."id" = ayc."academic_year_id" AND ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "section_id") DO NOTHING;

-- 4a. Backfill section class teachers from authoritative section_class_teachers join table
INSERT INTO "academic_year_section_teachers" (
  "id", "school_id", "academic_year_id", "year_section_id", "section_id", "staff_id", "created_at"
)
SELECT
  gen_random_uuid(), sct."school_id", ays."academic_year_id", ays."id", sct."section_id", sct."staff_id", sct."created_at"
FROM "section_class_teachers" sct
INNER JOIN "academic_year_sections" ays
  ON ays."school_id" = sct."school_id" AND ays."section_id" = sct."section_id"
INNER JOIN "academic_years" ay
  ON ay."school_id" = ays."school_id" AND ay."id" = ays."academic_year_id" AND ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "section_id", "staff_id") DO NOTHING;

-- 4b. Fallback backfill from legacy sections.class_teacher_id
INSERT INTO "academic_year_section_teachers" (
  "id", "school_id", "academic_year_id", "year_section_id", "section_id", "staff_id", "created_at"
)
SELECT
  gen_random_uuid(), ays."school_id", ays."academic_year_id", ays."id", s."id", s."class_teacher_id", NOW()
FROM "sections" s
INNER JOIN "academic_year_sections" ays
  ON ays."school_id" = s."school_id" AND ays."section_id" = s."id"
INNER JOIN "academic_years" ay
  ON ay."school_id" = ays."school_id" AND ay."id" = ays."academic_year_id" AND ay."is_current" = true
INNER JOIN "staff_profiles" sp
  ON sp."school_id" = s."school_id" AND sp."id" = s."class_teacher_id"
WHERE s."class_teacher_id" IS NOT NULL
ON CONFLICT ("school_id", "academic_year_id", "section_id", "staff_id") DO NOTHING;

-- 5. Backfill subjects into each school's current academic year
INSERT INTO "academic_year_subjects" (
  "id", "school_id", "academic_year_id", "subject_id", "name", "code", "credits", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(), sub."school_id", ay."id", sub."id", sub."name", sub."code", sub."credits", sub."created_at", NOW()
FROM "subjects" sub
INNER JOIN "academic_years" ay
  ON ay."school_id" = sub."school_id" AND ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "subject_id") DO NOTHING;

-- 6. Backfill subject handling teachers from staff_profiles.custom_data->'assignments'->'assignedSubjectIds'
INSERT INTO "academic_year_subject_teachers" (
  "id", "school_id", "academic_year_id", "year_subject_id", "subject_id", "staff_id", "created_at"
)
SELECT DISTINCT
  gen_random_uuid(), sp."school_id", aysub."academic_year_id", aysub."id", aysub."subject_id", sp."id", NOW()
FROM "staff_profiles" sp
CROSS JOIN LATERAL jsonb_array_elements_text(
  CASE
    WHEN jsonb_typeof(sp."custom_data"->'assignments'->'assignedSubjectIds') = 'array'
      THEN sp."custom_data"->'assignments'->'assignedSubjectIds'
    ELSE '[]'::jsonb
  END
) AS subj_id(val)
INNER JOIN "academic_year_subjects" aysub
  ON aysub."school_id" = sp."school_id" AND aysub."subject_id"::text = subj_id.val
INNER JOIN "academic_years" ay
  ON ay."school_id" = aysub."school_id" AND ay."id" = aysub."academic_year_id" AND ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "subject_id", "staff_id") DO NOTHING;

-- 7. Backfill setup status for current academic years
INSERT INTO "academic_year_module_setups" (
  "id", "school_id", "academic_year_id", "module_key", "status", "completed_at", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(),
  ay."school_id",
  ay."id",
  'CLASSES',
  CASE
    WHEN EXISTS (SELECT 1 FROM "academic_year_classes" c WHERE c."school_id" = ay."school_id" AND c."academic_year_id" = ay."id")
      THEN 'COMPLETED'
    ELSE 'NOT_CONFIGURED'
  END,
  CASE
    WHEN EXISTS (SELECT 1 FROM "academic_year_classes" c WHERE c."school_id" = ay."school_id" AND c."academic_year_id" = ay."id")
      THEN NOW()
    ELSE NULL
  END,
  NOW(),
  NOW()
FROM "academic_years" ay
WHERE ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "module_key") DO NOTHING;

INSERT INTO "academic_year_module_setups" (
  "id", "school_id", "academic_year_id", "module_key", "status", "completed_at", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(),
  ay."school_id",
  ay."id",
  'SUBJECTS',
  CASE
    WHEN EXISTS (SELECT 1 FROM "academic_year_subjects" s WHERE s."school_id" = ay."school_id" AND s."academic_year_id" = ay."id")
      THEN 'COMPLETED'
    ELSE 'NOT_CONFIGURED'
  END,
  CASE
    WHEN EXISTS (SELECT 1 FROM "academic_year_subjects" s WHERE s."school_id" = ay."school_id" AND s."academic_year_id" = ay."id")
      THEN NOW()
    ELSE NULL
  END,
  NOW(),
  NOW()
FROM "academic_years" ay
WHERE ay."is_current" = true
ON CONFLICT ("school_id", "academic_year_id", "module_key") DO NOTHING;
