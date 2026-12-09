-- Backfill section_class_teachers for legacy class-level assignments (e.g., where
-- Class.class_teacher_id or StaffProfile.assigned_class_id points to a parent Class whose
-- sections have Section.class_teacher_id IS NULL and no existing SectionClassTeacher rows).
INSERT INTO "section_class_teachers" ("id", "school_id", "section_id", "staff_id", "created_at")
SELECT DISTINCT
  gen_random_uuid(),
  candidate."school_id",
  candidate."section_id",
  candidate."staff_id",
  NOW()
FROM (
  -- 1. Class-level Class.class_teacher_id -> all unsplit sections of that class
  SELECT c."school_id", s."id" AS "section_id", s."class_id", c."class_teacher_id" AS "staff_id"
  FROM "classes" c
  JOIN "sections" s
    ON s."class_id" = c."id"
   AND s."school_id" = c."school_id"
  WHERE c."class_teacher_id" IS NOT NULL
    AND s."class_teacher_id" IS NULL

  UNION

  -- 2. StaffProfile class-level assigned_class_id / custom_data.assignments.assignedClassId -> unsplit sections
  SELECT sp."school_id", s."id" AS "section_id", s."class_id", sp."id" AS "staff_id"
  FROM "staff_profiles" sp
  JOIN "sections" s
    ON s."school_id" = sp."school_id"
   AND (
     s."class_id" = sp."assigned_class_id"
     OR s."class_id"::text = (sp."custom_data"::jsonb -> 'assignments' ->> 'assignedClassId')
   )
  WHERE s."class_teacher_id" IS NULL
) AS candidate
WHERE NOT EXISTS (
  SELECT 1
  FROM "section_class_teachers" existing_sec
  WHERE existing_sec."section_id" = candidate."section_id"
)
AND NOT EXISTS (
  SELECT 1
  FROM "section_class_teachers" existing_staff_in_class
  JOIN "sections" es ON es."id" = existing_staff_in_class."section_id"
  WHERE existing_staff_in_class."staff_id" = candidate."staff_id"
    AND es."class_id" = candidate."class_id"
)
ON CONFLICT ("section_id", "staff_id") DO NOTHING;
