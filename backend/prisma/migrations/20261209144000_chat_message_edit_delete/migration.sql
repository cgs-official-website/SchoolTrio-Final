-- Additive chat message edit & delete support (edited_at, deleted_at, chat_message_hidden)
ALTER TABLE "chat_messages" ADD COLUMN IF NOT EXISTS "edited_at" TIMESTAMP(3);
ALTER TABLE "chat_messages" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "chat_message_hidden" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "school_id" UUID NOT NULL,
  "message_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_message_hidden_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "chat_message_hidden_message_id_user_id_key"
  ON "chat_message_hidden"("message_id", "user_id");

CREATE INDEX IF NOT EXISTS "chat_message_hidden_school_id_user_id_idx"
  ON "chat_message_hidden"("school_id", "user_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_message_hidden_school_id_message_id_fkey'
  ) THEN
    ALTER TABLE "chat_message_hidden"
      ADD CONSTRAINT "chat_message_hidden_school_id_message_id_fkey"
      FOREIGN KEY ("school_id", "message_id") REFERENCES "chat_messages"("school_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chat_message_hidden_user_id_fkey'
  ) THEN
    ALTER TABLE "chat_message_hidden"
      ADD CONSTRAINT "chat_message_hidden_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
