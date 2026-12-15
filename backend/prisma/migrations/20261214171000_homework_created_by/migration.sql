-- Additive column to track the user who created a homework assignment
-- Safe to run on existing databases; backfill not required (nullable).

ALTER TABLE "homework_assignments" ADD COLUMN IF NOT EXISTS "created_by_id" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'homework_assignments_created_by_id_fkey'
  ) THEN
    ALTER TABLE "homework_assignments"
      ADD CONSTRAINT "homework_assignments_created_by_id_fkey"
      FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "homework_assignments_school_id_created_by_id_idx"
  ON "homework_assignments"("school_id", "created_by_id");
