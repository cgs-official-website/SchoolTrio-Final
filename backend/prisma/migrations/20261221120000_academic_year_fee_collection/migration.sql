-- Additive migration for Academic-Year-wise Fee Collection & Year-end Dues Carry Forward

ALTER TABLE "invoices"
  ADD COLUMN IF NOT EXISTS "academic_year_id" UUID,
  ADD COLUMN IF NOT EXISTS "carried_from_invoice_id" UUID,
  ADD COLUMN IF NOT EXISTS "carry_forward_batch_id" UUID;

CREATE TABLE IF NOT EXISTS "fee_year_carry_forwards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "from_year_id" UUID NOT NULL,
    "to_year_id" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'APPLIED',
    "target_due_date" VARCHAR(10) NOT NULL,
    "include_late_fee" BOOLEAN NOT NULL DEFAULT false,
    "carried_count" INTEGER NOT NULL DEFAULT 0,
    "carried_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "written_off_count" INTEGER NOT NULL DEFAULT 0,
    "written_off_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "created_by_id" UUID,
    "created_by_name" VARCHAR(150),
    "reversed_by_id" UUID,
    "reversed_by_name" VARCHAR(150),
    "reversed_at" TIMESTAMP(3),
    "reverse_reason" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_year_carry_forwards_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "fee_write_offs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "academic_year_id" UUID,
    "batch_id" UUID,
    "amount" DECIMAL(10,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "written_off_by_id" UUID,
    "written_off_by_name" VARCHAR(150) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "reversed_by_id" UUID,
    "reversed_by_name" VARCHAR(150),
    "reversed_at" TIMESTAMP(3),
    "reverse_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_write_offs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fee_year_carry_forwards_school_id_from_year_id_to_year_id_idx"
  ON "fee_year_carry_forwards"("school_id", "from_year_id", "to_year_id");
CREATE INDEX IF NOT EXISTS "fee_year_carry_forwards_school_id_status_idx"
  ON "fee_year_carry_forwards"("school_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_year_carry_forwards_school_id_id_key"
  ON "fee_year_carry_forwards"("school_id", "id");

CREATE INDEX IF NOT EXISTS "fee_write_offs_school_id_academic_year_id_status_idx"
  ON "fee_write_offs"("school_id", "academic_year_id", "status");
CREATE INDEX IF NOT EXISTS "fee_write_offs_school_id_invoice_id_status_idx"
  ON "fee_write_offs"("school_id", "invoice_id", "status");
CREATE INDEX IF NOT EXISTS "fee_write_offs_school_id_student_id_idx"
  ON "fee_write_offs"("school_id", "student_id");
CREATE INDEX IF NOT EXISTS "fee_write_offs_school_id_batch_id_idx"
  ON "fee_write_offs"("school_id", "batch_id");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_write_offs_school_id_id_key"
  ON "fee_write_offs"("school_id", "id");

CREATE INDEX IF NOT EXISTS "invoices_school_id_academic_year_id_idx"
  ON "invoices"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "invoices_school_id_carry_forward_batch_id_idx"
  ON "invoices"("school_id", "carry_forward_batch_id");
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_school_id_carried_from_invoice_id_key"
  ON "invoices"("school_id", "carried_from_invoice_id");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_school_id_academic_year_id_fkey') THEN
    ALTER TABLE "invoices" ADD CONSTRAINT "invoices_school_id_academic_year_id_fkey"
      FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_school_id_carried_from_invoice_id_fkey') THEN
    ALTER TABLE "invoices" ADD CONSTRAINT "invoices_school_id_carried_from_invoice_id_fkey"
      FOREIGN KEY ("school_id", "carried_from_invoice_id") REFERENCES "invoices"("school_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_school_id_carry_forward_batch_id_fkey') THEN
    ALTER TABLE "invoices" ADD CONSTRAINT "invoices_school_id_carry_forward_batch_id_fkey"
      FOREIGN KEY ("school_id", "carry_forward_batch_id") REFERENCES "fee_year_carry_forwards"("school_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_carry_forwards_school_id_fkey') THEN
    ALTER TABLE "fee_year_carry_forwards" ADD CONSTRAINT "fee_year_carry_forwards_school_id_fkey"
      FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_carry_forwards_school_id_from_year_id_fkey') THEN
    ALTER TABLE "fee_year_carry_forwards" ADD CONSTRAINT "fee_year_carry_forwards_school_id_from_year_id_fkey"
      FOREIGN KEY ("school_id", "from_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_year_carry_forwards_school_id_to_year_id_fkey') THEN
    ALTER TABLE "fee_year_carry_forwards" ADD CONSTRAINT "fee_year_carry_forwards_school_id_to_year_id_fkey"
      FOREIGN KEY ("school_id", "to_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_write_offs_school_id_fkey') THEN
    ALTER TABLE "fee_write_offs" ADD CONSTRAINT "fee_write_offs_school_id_fkey"
      FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_write_offs_school_id_invoice_id_fkey') THEN
    ALTER TABLE "fee_write_offs" ADD CONSTRAINT "fee_write_offs_school_id_invoice_id_fkey"
      FOREIGN KEY ("school_id", "invoice_id") REFERENCES "invoices"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_write_offs_school_id_student_id_fkey') THEN
    ALTER TABLE "fee_write_offs" ADD CONSTRAINT "fee_write_offs_school_id_student_id_fkey"
      FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_write_offs_school_id_academic_year_id_fkey') THEN
    ALTER TABLE "fee_write_offs" ADD CONSTRAINT "fee_write_offs_school_id_academic_year_id_fkey"
      FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_write_offs_school_id_batch_id_fkey') THEN
    ALTER TABLE "fee_write_offs" ADD CONSTRAINT "fee_write_offs_school_id_batch_id_fkey"
      FOREIGN KEY ("school_id", "batch_id") REFERENCES "fee_year_carry_forwards"("school_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END $$;

-- Idempotent backfill 1: stamp Invoice.academic_year_id from FeeStructure.academic_year_id
UPDATE "invoices" i
SET "academic_year_id" = fs."academic_year_id"
FROM "fee_structures" fs
WHERE i."fee_structure_id" = fs."id"
  AND i."school_id" = fs."school_id"
  AND i."academic_year_id" IS NULL
  AND fs."academic_year_id" IS NOT NULL;

-- Idempotent backfill 2: for remaining NULL rows (e.g., NULL-year structure), match unique academic_year by due_date window
WITH unique_match AS (
  SELECT
    i."id" AS invoice_id,
    i."school_id",
    (ARRAY_AGG(ay."id"))[1] AS matched_year_id
  FROM "invoices" i
  JOIN "academic_years" ay
    ON ay."school_id" = i."school_id"
   AND ay."start_date" <> ''
   AND ay."end_date" <> ''
   AND i."due_date" >= ay."start_date"
   AND i."due_date" <= ay."end_date"
  WHERE i."academic_year_id" IS NULL
  GROUP BY i."id", i."school_id"
  HAVING COUNT(*) = 1
)
UPDATE "invoices" i
SET "academic_year_id" = um.matched_year_id
FROM unique_match um
WHERE i."id" = um.invoice_id
  AND i."school_id" = um."school_id"
  AND i."academic_year_id" IS NULL;
