-- Additive, idempotent migration (Fix 1):
-- Stamps every remaining NULL-year FeeStructure and FeeCollectionPeriod row with
-- that school's current academic year (academic_years.is_current = true).
-- Schools with no current academic year row are intentionally skipped (rows remain NULL).

UPDATE "fee_structures" fs
SET "academic_year_id" = ay."id"
FROM "academic_years" ay
WHERE fs."school_id" = ay."school_id"
  AND ay."is_current" = true
  AND fs."academic_year_id" IS NULL;

UPDATE "fee_collection_periods" p
SET "academic_year_id" = ay."id"
FROM "academic_years" ay
WHERE p."school_id" = ay."school_id"
  AND ay."is_current" = true
  AND p."academic_year_id" IS NULL;
