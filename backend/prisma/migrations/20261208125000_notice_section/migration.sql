-- Target a class notice at one section (optional; null = whole class)
ALTER TABLE "notices" ADD COLUMN IF NOT EXISTS "section_id" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'notices_section_id_fkey'
  ) THEN
    ALTER TABLE "notices"
      ADD CONSTRAINT "notices_section_id_fkey"
      FOREIGN KEY ("section_id") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "notices_school_id_section_id_idx"
  ON "notices"("school_id", "section_id");
