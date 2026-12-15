CREATE TYPE "comment_target" AS ENUM ('entry', 'document', 'closing');

ALTER TYPE "notification_kind" ADD VALUE 'comment_received';

CREATE TABLE "comment" (
    "id" TEXT NOT NULL,
    "target" "comment_target" NOT NULL,
    "target_id" TEXT NOT NULL,
    "step" TEXT,
    "thread_id" TEXT,
    "author_id" TEXT NOT NULL,
    "outside" BOOLEAN NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "comment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "comment_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "comment_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "comment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "comment_closing_step_check" CHECK (("target" = 'closing') = ("step" IS NOT NULL)),
    CONSTRAINT "comment_top_level_resolution_check" CHECK ("thread_id" IS NULL OR "resolved_at" IS NULL)
);

CREATE INDEX "comment_target_target_id_step_idx" ON "comment"("target", "target_id", "step");
CREATE INDEX "comment_thread_id_created_at_idx" ON "comment"("thread_id", "created_at");
