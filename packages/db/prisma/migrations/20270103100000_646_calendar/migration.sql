ALTER TABLE "company" ADD COLUMN "calendar_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "calendar_feed" (
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "sources" TEXT[] NOT NULL,
    "with_names" BOOLEAN NOT NULL DEFAULT false,
    "last_read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "calendar_feed_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "calendar_feed_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "calendar_feed_token_hash_key" ON "calendar_feed"("token_hash");
