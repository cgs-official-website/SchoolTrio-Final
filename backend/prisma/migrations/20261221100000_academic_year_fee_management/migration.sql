-- Purely additive academic-year Fee Management migration + safe date-range backfill
-- Zero drops, zero truncates, idempotent constraints & backfill

-- 1. Nullable academic_year_id columns on existing fee structures & collection periods
ALTER TABLE "fee_collection_periods" ADD COLUMN IF NOT EXISTS "academic_year_id" UUID;
ALTER TABLE "fee_structures" ADD COLUMN IF NOT EXISTS "academic_year_id" UUID;

-- 2. Draft & Year Setup tables for Academic-Year-wise Fee Management
CREATE TABLE IF NOT EXISTS "fee_year_setups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "source_year_id" UUID,
    "no_fee_class_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "started_by_id" UUID,
    "published_by_id" UUID,
    "published_at" TIMESTAMP(3),
    "unpublished_by_id" UUID,
    "unpublished_at" TIMESTAMP(3),
    "unpublish_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fee_year_setups_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "fee_year_category_configs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "fee_category_id" UUID NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "carried_from_year_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fee_year_category_configs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "fee_year_collection_period_drafts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "due_date" VARCHAR(10) NOT NULL,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "source_period_id" UUID,
    "published_period_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fee_year_collection_period_drafts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "fee_year_structure_drafts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "fee_category_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "target_type" VARCHAR(20) NOT NULL DEFAULT 'CLASS',
    "target_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "target_signature" TEXT NOT NULL,
    "gender" VARCHAR(20),
    "gender_key" VARCHAR(20) NOT NULL DEFAULT 'ALL',
    "amount" DECIMAL(10,2) NOT NULL,
    "due_date" VARCHAR(10) NOT NULL,
    "collection_period_draft_id" UUID,
    "source_structure_id" UUID,
    "source_target_class_id" UUID,
    "published_structure_id" UUID,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fee_year_structure_drafts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "fee_year_concession_plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "concession_category_id" UUID NOT NULL,
    "concession_type" VARCHAR(50) NOT NULL DEFAULT 'Normal',
    "value_type" VARCHAR(20) NOT NULL,
    "value" DECIMAL(10,2) NOT NULL,
    "reason" TEXT,
    "source_concession_id" UUID,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fee_year_concession_plans_pkey" PRIMARY KEY ("id")
);

-- 3. Indexes & Unique Constraints
CREATE INDEX IF NOT EXISTS "fee_collection_periods_school_id_academic_year_id_idx"
    ON "fee_collection_periods"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "fee_structures_school_id_academic_year_id_idx"
    ON "fee_structures"("school_id", "academic_year_id");

CREATE INDEX IF NOT EXISTS "fee_year_setups_school_id_academic_year_id_status_idx"
    ON "fee_year_setups"("school_id", "academic_year_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_setups_school_id_id_key"
    ON "fee_year_setups"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_setups_school_id_academic_year_id_key"
    ON "fee_year_setups"("school_id", "academic_year_id");

CREATE INDEX IF NOT EXISTS "fee_year_category_configs_school_id_academic_year_id_is_act_idx"
    ON "fee_year_category_configs"("school_id", "academic_year_id", "is_active");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_category_configs_school_id_id_key"
    ON "fee_year_category_configs"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_category_configs_school_id_academic_year_id_fee_ca_key"
    ON "fee_year_category_configs"("school_id", "academic_year_id", "fee_category_id");

CREATE INDEX IF NOT EXISTS "fee_year_collection_period_drafts_school_id_academic_year_i_idx"
    ON "fee_year_collection_period_drafts"("school_id", "academic_year_id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_collection_period_drafts_school_id_id_key"
    ON "fee_year_collection_period_drafts"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_yr_period_draft_name_uq"
    ON "fee_year_collection_period_drafts"("school_id", "academic_year_id", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_yr_period_draft_src_uq"
    ON "fee_year_collection_period_drafts"("school_id", "academic_year_id", "source_period_id");

CREATE INDEX IF NOT EXISTS "fee_year_structure_drafts_school_id_academic_year_id_status_idx"
    ON "fee_year_structure_drafts"("school_id", "academic_year_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_structure_drafts_school_id_id_key"
    ON "fee_year_structure_drafts"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_yr_struct_draft_src_uq"
    ON "fee_year_structure_drafts"("school_id", "academic_year_id", "source_structure_id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_yr_struct_draft_dedup_uq"
    ON "fee_year_structure_drafts"("school_id", "academic_year_id", "fee_category_id", "target_type", "target_signature", "gender_key", "due_date");

CREATE INDEX IF NOT EXISTS "fee_year_concession_plans_school_id_academic_year_id_status_idx"
    ON "fee_year_concession_plans"("school_id", "academic_year_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_concession_plans_school_id_id_key"
    ON "fee_year_concession_plans"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_yr_concession_plan_uq"
    ON "fee_year_concession_plans"("school_id", "academic_year_id", "student_id", "concession_category_id");

-- 4. Foreign Keys (idempotent guards)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_collection_periods_school_id_academic_year_id_fkey') THEN
        ALTER TABLE "fee_collection_periods"
            ADD CONSTRAINT "fee_collection_periods_school_id_academic_year_id_fkey"
            FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_structures_school_id_academic_year_id_fkey') THEN
        ALTER TABLE "fee_structures"
            ADD CONSTRAINT "fee_structures_school_id_academic_year_id_fkey"
            FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_setups_school_id_fkey') THEN
        ALTER TABLE "fee_year_setups"
            ADD CONSTRAINT "fee_year_setups_school_id_fkey"
            FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_setups_school_id_academic_year_id_fkey') THEN
        ALTER TABLE "fee_year_setups"
            ADD CONSTRAINT "fee_year_setups_school_id_academic_year_id_fkey"
            FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_category_configs_school_id_fkey') THEN
        ALTER TABLE "fee_year_category_configs"
            ADD CONSTRAINT "fee_year_category_configs_school_id_fkey"
            FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_category_configs_school_id_academic_year_id_fkey') THEN
        ALTER TABLE "fee_year_category_configs"
            ADD CONSTRAINT "fee_year_category_configs_school_id_academic_year_id_fkey"
            FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_category_configs_school_id_setup_id_fkey') THEN
        ALTER TABLE "fee_year_category_configs"
            ADD CONSTRAINT "fee_year_category_configs_school_id_setup_id_fkey"
            FOREIGN KEY ("school_id", "setup_id") REFERENCES "fee_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_category_configs_school_id_fee_category_id_fkey') THEN
        ALTER TABLE "fee_year_category_configs"
            ADD CONSTRAINT "fee_year_category_configs_school_id_fee_category_id_fkey"
            FOREIGN KEY ("school_id", "fee_category_id") REFERENCES "fee_categories"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_collection_period_drafts_school_id_fkey') THEN
        ALTER TABLE "fee_year_collection_period_drafts"
            ADD CONSTRAINT "fee_year_collection_period_drafts_school_id_fkey"
            FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_collection_period_drafts_school_id_academic_year__fkey') THEN
        ALTER TABLE "fee_year_collection_period_drafts"
            ADD CONSTRAINT "fee_year_collection_period_drafts_school_id_academic_year__fkey"
            FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_collection_period_drafts_school_id_setup_id_fkey') THEN
        ALTER TABLE "fee_year_collection_period_drafts"
            ADD CONSTRAINT "fee_year_collection_period_drafts_school_id_setup_id_fkey"
            FOREIGN KEY ("school_id", "setup_id") REFERENCES "fee_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_structure_drafts_school_id_fkey') THEN
        ALTER TABLE "fee_year_structure_drafts"
            ADD CONSTRAINT "fee_year_structure_drafts_school_id_fkey"
            FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_structure_drafts_school_id_academic_year_id_fkey') THEN
        ALTER TABLE "fee_year_structure_drafts"
            ADD CONSTRAINT "fee_year_structure_drafts_school_id_academic_year_id_fkey"
            FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_structure_drafts_school_id_setup_id_fkey') THEN
        ALTER TABLE "fee_year_structure_drafts"
            ADD CONSTRAINT "fee_year_structure_drafts_school_id_setup_id_fkey"
            FOREIGN KEY ("school_id", "setup_id") REFERENCES "fee_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_structure_drafts_school_id_fee_category_id_fkey') THEN
        ALTER TABLE "fee_year_structure_drafts"
            ADD CONSTRAINT "fee_year_structure_drafts_school_id_fee_category_id_fkey"
            FOREIGN KEY ("school_id", "fee_category_id") REFERENCES "fee_categories"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_structure_drafts_collection_period_draft_id_fkey') THEN
        ALTER TABLE "fee_year_structure_drafts"
            ADD CONSTRAINT "fee_year_structure_drafts_collection_period_draft_id_fkey"
            FOREIGN KEY ("collection_period_draft_id") REFERENCES "fee_year_collection_period_drafts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_concession_plans_school_id_fkey') THEN
        ALTER TABLE "fee_year_concession_plans"
            ADD CONSTRAINT "fee_year_concession_plans_school_id_fkey"
            FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_concession_plans_school_id_academic_year_id_fkey') THEN
        ALTER TABLE "fee_year_concession_plans"
            ADD CONSTRAINT "fee_year_concession_plans_school_id_academic_year_id_fkey"
            FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_concession_plans_school_id_setup_id_fkey') THEN
        ALTER TABLE "fee_year_concession_plans"
            ADD CONSTRAINT "fee_year_concession_plans_school_id_setup_id_fkey"
            FOREIGN KEY ("school_id", "setup_id") REFERENCES "fee_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_concession_plans_school_id_student_id_fkey') THEN
        ALTER TABLE "fee_year_concession_plans"
            ADD CONSTRAINT "fee_year_concession_plans_school_id_student_id_fkey"
            FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_concession_plans_school_id_concession_category_id_fkey') THEN
        ALTER TABLE "fee_year_concession_plans"
            ADD CONSTRAINT "fee_year_concession_plans_school_id_concession_category_id_fkey"
            FOREIGN KEY ("school_id", "concession_category_id") REFERENCES "concession_categories"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

-- 5. Safe idempotent backfill:
-- Set academic_year_id on fee_collection_periods and fee_structures ONLY where due_date
-- falls inside exactly one academic year of that school. Unmatched or ambiguous rows stay NULL.
UPDATE "fee_collection_periods" p
SET "academic_year_id" = m."year_id"
FROM (
    SELECT p2."id" AS "period_id", MIN(ay."id"::text)::uuid AS "year_id"
    FROM "fee_collection_periods" p2
    JOIN "academic_years" ay
      ON ay."school_id" = p2."school_id"
     AND LEFT(p2."due_date", 10) >= ay."start_date"
     AND LEFT(p2."due_date", 10) <= ay."end_date"
    WHERE p2."academic_year_id" IS NULL
    GROUP BY p2."id"
    HAVING COUNT(*) = 1
) m
WHERE p."id" = m."period_id"
  AND p."academic_year_id" IS NULL;

UPDATE "fee_structures" fs
SET "academic_year_id" = m."year_id"
FROM (
    SELECT fs2."id" AS "structure_id", MIN(ay."id"::text)::uuid AS "year_id"
    FROM "fee_structures" fs2
    JOIN "academic_years" ay
      ON ay."school_id" = fs2."school_id"
     AND LEFT(fs2."due_date", 10) >= ay."start_date"
     AND LEFT(fs2."due_date", 10) <= ay."end_date"
    WHERE fs2."academic_year_id" IS NULL
    GROUP BY fs2."id"
    HAVING COUNT(*) = 1
) m
WHERE fs."id" = m."structure_id"
  AND fs."academic_year_id" IS NULL;
