-- Additive follow-up migration for year-only Transport stops, draft routes, and year route/stop links.
-- Safe to run both after the earlier 20261222100000 migration AND after the consolidated 20261222100000 migration.

CREATE TABLE IF NOT EXISTS "transport_year_stops" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "bus_stop_id" UUID,
    "stop_name" VARCHAR(150) NOT NULL,
    "slab_name" VARCHAR(100),
    "geocode" VARCHAR(100),
    "carried_from_year_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_year_stops_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "transport_year_stops_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stops_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stops_school_id_setup_id_fkey" FOREIGN KEY ("school_id", "setup_id") REFERENCES "transport_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stops_school_id_bus_stop_id_fkey" FOREIGN KEY ("school_id", "bus_stop_id") REFERENCES "bus_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "transport_year_stops_school_id_academic_year_id_idx" ON "transport_year_stops"("school_id", "academic_year_id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_stops_school_id_id_key" ON "transport_year_stops"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "tr_yr_stops_bus_stop_uq" ON "transport_year_stops"("school_id", "academic_year_id", "bus_stop_id");
CREATE UNIQUE INDEX IF NOT EXISTS "tr_yr_stops_name_uq" ON "transport_year_stops"("school_id", "academic_year_id", "stop_name");

ALTER TABLE "transport_year_routes" ALTER COLUMN "route_id" DROP NOT NULL;
ALTER TABLE "transport_year_routes" ADD COLUMN IF NOT EXISTS "draft_key" VARCHAR(200);
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_routes_school_id_academic_year_id_draft_key_key"
    ON "transport_year_routes"("school_id", "academic_year_id", "draft_key");

ALTER TABLE "transport_year_stop_routes" ALTER COLUMN "bus_stop_id" DROP NOT NULL;
ALTER TABLE "transport_year_stop_routes" ALTER COLUMN "route_id" DROP NOT NULL;
ALTER TABLE "transport_year_stop_routes" ADD COLUMN IF NOT EXISTS "year_stop_id" UUID;
ALTER TABLE "transport_year_stop_routes" ADD COLUMN IF NOT EXISTS "year_route_id" UUID;
CREATE INDEX IF NOT EXISTS "tr_yr_stop_routes_yr_route_idx"
    ON "transport_year_stop_routes"("school_id", "academic_year_id", "year_route_id");
CREATE UNIQUE INDEX IF NOT EXISTS "tr_yr_stop_route_yr_uq"
    ON "transport_year_stop_routes"("school_id", "academic_year_id", "year_stop_id", "year_route_id");

ALTER TABLE "transport_year_bus_fee_drafts" ADD COLUMN IF NOT EXISTS "year_stop_id" UUID;

ALTER TABLE "transport_year_assignments" ALTER COLUMN "route_id" DROP NOT NULL;
ALTER TABLE "transport_year_assignments" ALTER COLUMN "bus_stop_id" DROP NOT NULL;
ALTER TABLE "transport_year_assignments" ADD COLUMN IF NOT EXISTS "year_route_id" UUID;
ALTER TABLE "transport_year_assignments" ADD COLUMN IF NOT EXISTS "year_stop_id" UUID;
CREATE INDEX IF NOT EXISTS "tr_yr_assign_yr_route_idx"
    ON "transport_year_assignments"("school_id", "academic_year_id", "year_route_id");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transport_year_stop_routes_school_id_year_stop_id_fkey') THEN
        ALTER TABLE "transport_year_stop_routes"
            ADD CONSTRAINT "transport_year_stop_routes_school_id_year_stop_id_fkey"
            FOREIGN KEY ("school_id", "year_stop_id") REFERENCES "transport_year_stops"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transport_year_stop_routes_school_id_year_route_id_fkey') THEN
        ALTER TABLE "transport_year_stop_routes"
            ADD CONSTRAINT "transport_year_stop_routes_school_id_year_route_id_fkey"
            FOREIGN KEY ("school_id", "year_route_id") REFERENCES "transport_year_routes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transport_year_bus_fee_drafts_school_id_year_stop_id_fkey') THEN
        ALTER TABLE "transport_year_bus_fee_drafts"
            ADD CONSTRAINT "transport_year_bus_fee_drafts_school_id_year_stop_id_fkey"
            FOREIGN KEY ("school_id", "year_stop_id") REFERENCES "transport_year_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transport_year_assignments_school_id_year_route_id_fkey') THEN
        ALTER TABLE "transport_year_assignments"
            ADD CONSTRAINT "transport_year_assignments_school_id_year_route_id_fkey"
            FOREIGN KEY ("school_id", "year_route_id") REFERENCES "transport_year_routes"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transport_year_assignments_school_id_year_stop_id_fkey') THEN
        ALTER TABLE "transport_year_assignments"
            ADD CONSTRAINT "transport_year_assignments_school_id_year_stop_id_fkey"
            FOREIGN KEY ("school_id", "year_stop_id") REFERENCES "transport_year_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;
END $$;
