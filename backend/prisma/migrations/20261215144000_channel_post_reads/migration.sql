-- Broadcast channel post read tracking for teacher WhatsApp-style read ticks
CREATE TABLE IF NOT EXISTS "channel_post_reads" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "post_id" UUID NOT NULL,
  "reader_user_id" UUID NOT NULL,
  "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "channel_post_reads_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "channel_post_reads_post_id_reader_user_id_key"
  ON "channel_post_reads"("post_id", "reader_user_id");

CREATE INDEX IF NOT EXISTS "channel_post_reads_school_id_post_id_idx"
  ON "channel_post_reads"("school_id", "post_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'channel_post_reads_school_id_post_id_fkey'
  ) THEN
    ALTER TABLE "channel_post_reads"
      ADD CONSTRAINT "channel_post_reads_school_id_post_id_fkey"
      FOREIGN KEY ("school_id", "post_id") REFERENCES "channel_posts"("school_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
