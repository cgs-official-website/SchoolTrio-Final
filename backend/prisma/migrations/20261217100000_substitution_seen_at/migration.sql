-- Additive migration for tracking when a substitute teacher has seen a published substitution assignment.

ALTER TABLE "substitution_assignments"
  ADD COLUMN IF NOT EXISTS "seen_at" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "substitution_assignments_school_id_substitute_teacher_id_st_idx"
  ON "substitution_assignments" ("school_id", "substitute_teacher_id", "status", "seen_at", "date");
