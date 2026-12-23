-- Additive migration for Transport Academic Year Workflow (PREPARE -> REVIEW -> APPROVE -> ACTIVATE)
-- Contains only CREATE TABLE and CREATE INDEX statements.

CREATE TABLE IF NOT EXISTS "transport_year_setups" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "source_year_id" UUID,
    "started_by_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "activated_at" TIMESTAMP(3),
    "reopened_by_id" UUID,
    "reopened_at" TIMESTAMP(3),
    "reopen_reason" TEXT,
    "cancelled_by_id" UUID,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_year_setups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "transport_year_setups_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_setups_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "transport_year_setups_school_id_academic_year_id_idx" ON "transport_year_setups"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "transport_year_setups_school_id_status_idx" ON "transport_year_setups"("school_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_setups_school_id_id_key" ON "transport_year_setups"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_setups_school_id_academic_year_id_key" ON "transport_year_setups"("school_id", "academic_year_id");

CREATE TABLE IF NOT EXISTS "transport_year_routes" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "route_id" UUID,
    "draft_key" VARCHAR(200),
    "vehicle_id" UUID,
    "driver_name" VARCHAR(100),
    "driver_phone" VARCHAR(20),
    "capacity" INTEGER NOT NULL DEFAULT 30,
    "name" VARCHAR(150),
    "route_number" VARCHAR(50),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "carried_from_year_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_year_routes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "transport_year_routes_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_routes_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_routes_school_id_setup_id_fkey" FOREIGN KEY ("school_id", "setup_id") REFERENCES "transport_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_routes_school_id_route_id_fkey" FOREIGN KEY ("school_id", "route_id") REFERENCES "transport_routes"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_routes_school_id_vehicle_id_fkey" FOREIGN KEY ("school_id", "vehicle_id") REFERENCES "transport_vehicles"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "transport_year_routes_school_id_academic_year_id_idx" ON "transport_year_routes"("school_id", "academic_year_id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_routes_school_id_id_key" ON "transport_year_routes"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_routes_school_id_academic_year_id_route_id_key" ON "transport_year_routes"("school_id", "academic_year_id", "route_id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_routes_school_id_academic_year_id_draft_key_key" ON "transport_year_routes"("school_id", "academic_year_id", "draft_key");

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

CREATE TABLE IF NOT EXISTS "transport_year_stop_routes" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "bus_stop_id" UUID,
    "route_id" UUID,
    "year_stop_id" UUID,
    "year_route_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_year_stop_routes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "transport_year_stop_routes_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stop_routes_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stop_routes_school_id_setup_id_fkey" FOREIGN KEY ("school_id", "setup_id") REFERENCES "transport_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stop_routes_school_id_bus_stop_id_fkey" FOREIGN KEY ("school_id", "bus_stop_id") REFERENCES "bus_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stop_routes_school_id_route_id_fkey" FOREIGN KEY ("school_id", "route_id") REFERENCES "transport_routes"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stop_routes_school_id_year_stop_id_fkey" FOREIGN KEY ("school_id", "year_stop_id") REFERENCES "transport_year_stops"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_stop_routes_school_id_year_route_id_fkey" FOREIGN KEY ("school_id", "year_route_id") REFERENCES "transport_year_routes"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "transport_year_stop_routes_school_id_academic_year_id_idx" ON "transport_year_stop_routes"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "transport_year_stop_routes_school_id_academic_year_id_route_idx" ON "transport_year_stop_routes"("school_id", "academic_year_id", "route_id");
CREATE INDEX IF NOT EXISTS "tr_yr_stop_routes_yr_route_idx" ON "transport_year_stop_routes"("school_id", "academic_year_id", "year_route_id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_stop_routes_school_id_id_key" ON "transport_year_stop_routes"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_stop_routes_school_id_academic_year_id_bus_s_key" ON "transport_year_stop_routes"("school_id", "academic_year_id", "bus_stop_id", "route_id");
CREATE UNIQUE INDEX IF NOT EXISTS "tr_yr_stop_route_yr_uq" ON "transport_year_stop_routes"("school_id", "academic_year_id", "year_stop_id", "year_route_id");

CREATE TABLE IF NOT EXISTS "transport_year_bus_fee_drafts" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL DEFAULT 'STOP',
    "bus_stop_id" UUID,
    "year_stop_id" UUID,
    "slab_name" VARCHAR(100),
    "target_key" VARCHAR(150) NOT NULL,
    "due_date" VARCHAR(10),
    "amount" DECIMAL(12,2),
    "reference_due_date" VARCHAR(10),
    "reference_amount" DECIMAL(12,2),
    "source_bus_fee_id" UUID,
    "published_bus_fee_id" UUID,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_year_bus_fee_drafts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "transport_year_bus_fee_drafts_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_bus_fee_drafts_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_bus_fee_drafts_school_id_setup_id_fkey" FOREIGN KEY ("school_id", "setup_id") REFERENCES "transport_year_setups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_bus_fee_drafts_school_id_bus_stop_id_fkey" FOREIGN KEY ("school_id", "bus_stop_id") REFERENCES "bus_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_bus_fee_drafts_school_id_year_stop_id_fkey" FOREIGN KEY ("school_id", "year_stop_id") REFERENCES "transport_year_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "transport_year_bus_fee_drafts_school_id_academic_year_id_idx" ON "transport_year_bus_fee_drafts"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "transport_year_bus_fee_drafts_school_id_academic_year_id_st_idx" ON "transport_year_bus_fee_drafts"("school_id", "academic_year_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_bus_fee_drafts_school_id_id_key" ON "transport_year_bus_fee_drafts"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "tr_yr_fee_draft_src_uq" ON "transport_year_bus_fee_drafts"("school_id", "academic_year_id", "source_bus_fee_id");
CREATE UNIQUE INDEX IF NOT EXISTS "tr_yr_fee_draft_dedup_uq" ON "transport_year_bus_fee_drafts"("school_id", "academic_year_id", "kind", "target_key", "due_date");

CREATE TABLE IF NOT EXISTS "transport_year_assignments" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "setup_id" UUID,
    "student_id" UUID NOT NULL,
    "enrollment_id" UUID,
    "route_id" UUID,
    "bus_stop_id" UUID,
    "year_route_id" UUID,
    "year_stop_id" UUID,
    "travel_mode" VARCHAR(30) NOT NULL DEFAULT 'Pickup & Drop',
    "effect_from" VARCHAR(10),
    "status" VARCHAR(20) NOT NULL DEFAULT 'PROPOSED',
    "source" VARCHAR(20) NOT NULL DEFAULT 'CARRIED',
    "carried_from_year_id" UUID,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_year_assignments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "transport_year_assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_setup_id_fkey" FOREIGN KEY ("school_id", "setup_id") REFERENCES "transport_year_setups"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_enrollment_id_fkey" FOREIGN KEY ("school_id", "enrollment_id") REFERENCES "student_academic_year_enrollments"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_route_id_fkey" FOREIGN KEY ("school_id", "route_id") REFERENCES "transport_routes"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_bus_stop_id_fkey" FOREIGN KEY ("school_id", "bus_stop_id") REFERENCES "bus_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_year_route_id_fkey" FOREIGN KEY ("school_id", "year_route_id") REFERENCES "transport_year_routes"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "transport_year_assignments_school_id_year_stop_id_fkey" FOREIGN KEY ("school_id", "year_stop_id") REFERENCES "transport_year_stops"("school_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "transport_year_assignments_school_id_academic_year_id_idx" ON "transport_year_assignments"("school_id", "academic_year_id");
CREATE INDEX IF NOT EXISTS "transport_year_assignments_school_id_academic_year_id_route_idx" ON "transport_year_assignments"("school_id", "academic_year_id", "route_id");
CREATE INDEX IF NOT EXISTS "tr_yr_assign_yr_route_idx" ON "transport_year_assignments"("school_id", "academic_year_id", "year_route_id");
CREATE INDEX IF NOT EXISTS "transport_year_assignments_school_id_academic_year_id_statu_idx" ON "transport_year_assignments"("school_id", "academic_year_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_assignments_school_id_id_key" ON "transport_year_assignments"("school_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "transport_year_assignments_school_id_academic_year_id_stude_key" ON "transport_year_assignments"("school_id", "academic_year_id", "student_id");
