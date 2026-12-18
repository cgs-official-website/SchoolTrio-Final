-- Track the user/teacher who created each assessment
ALTER TABLE "assessments" ADD COLUMN IF NOT EXISTS "created_by_id" UUID;

CREATE INDEX IF NOT EXISTS "assessments_created_by_id_idx" ON "assessments"("created_by_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'assessments_created_by_id_fkey'
  ) THEN
    ALTER TABLE "assessments"
      ADD CONSTRAINT "assessments_created_by_id_fkey"
      FOREIGN KEY ("created_by_id") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
