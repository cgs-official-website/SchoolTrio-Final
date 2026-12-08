-- Many-to-many class teachers per section (supports multiple class teachers per section and multiple sections per teacher)
CREATE TABLE IF NOT EXISTS "section_class_teachers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "section_id" UUID NOT NULL,
  "staff_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "section_class_teachers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "section_class_teachers_section_id_staff_id_key"
  ON "section_class_teachers"("section_id", "staff_id");

CREATE INDEX IF NOT EXISTS "section_class_teachers_staff_id_idx"
  ON "section_class_teachers"("staff_id");

CREATE INDEX IF NOT EXISTS "section_class_teachers_school_id_section_id_idx"
  ON "section_class_teachers"("school_id", "section_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'section_class_teachers_school_id_fkey'
  ) THEN
    ALTER TABLE "section_class_teachers"
      ADD CONSTRAINT "section_class_teachers_school_id_fkey"
      FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'section_class_teachers_school_id_section_id_fkey'
  ) THEN
    ALTER TABLE "section_class_teachers"
      ADD CONSTRAINT "section_class_teachers_school_id_section_id_fkey"
      FOREIGN KEY ("school_id", "section_id") REFERENCES "sections"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'section_class_teachers_school_id_staff_id_fkey'
  ) THEN
    ALTER TABLE "section_class_teachers"
      ADD CONSTRAINT "section_class_teachers_school_id_staff_id_fkey"
      FOREIGN KEY ("school_id", "staff_id") REFERENCES "staff_profiles"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Backfill 1: from legacy sections.class_teacher_id
INSERT INTO "section_class_teachers" ("id", "school_id", "section_id", "staff_id", "created_at")
SELECT gen_random_uuid(), s."school_id", s."id", s."class_teacher_id", NOW()
FROM "sections" s
INNER JOIN "staff_profiles" sp ON sp."id" = s."class_teacher_id" AND sp."school_id" = s."school_id"
WHERE s."class_teacher_id" IS NOT NULL
ON CONFLICT ("section_id", "staff_id") DO NOTHING;

-- Backfill 2: from staff_profiles.custom_data->'assignments'->>'assignedClassId' when it points to a section
INSERT INTO "section_class_teachers" ("id", "school_id", "section_id", "staff_id", "created_at")
SELECT gen_random_uuid(), sp."school_id", s."id", sp."id", NOW()
FROM "staff_profiles" sp
INNER JOIN "sections" s
  ON s."school_id" = sp."school_id"
 AND s."id"::text = sp."custom_data"->'assignments'->>'assignedClassId'
WHERE sp."custom_data"->'assignments'->>'assignedClassId' IS NOT NULL
ON CONFLICT ("section_id", "staff_id") DO NOTHING;
