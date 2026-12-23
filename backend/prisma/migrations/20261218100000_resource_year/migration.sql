ALTER TABLE "academic_resources" ADD COLUMN "academic_year_id" UUID;

ALTER TABLE "academic_resources" ADD CONSTRAINT "academic_resources_academic_year_id_fkey"
  FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "academic_resources_school_id_academic_year_id_idx"
  ON "academic_resources"("school_id", "academic_year_id");

-- Tag existing uploads by upload date, otherwise with the current year
UPDATE "academic_resources" r SET "academic_year_id" = COALESCE(
  (SELECT y."id" FROM "academic_years" y WHERE y."school_id" = r."school_id"
     AND to_char(r."created_at", 'YYYY-MM-DD') BETWEEN y."start_date" AND y."end_date" LIMIT 1),
  (SELECT y."id" FROM "academic_years" y WHERE y."school_id" = r."school_id" AND y."is_current" LIMIT 1));