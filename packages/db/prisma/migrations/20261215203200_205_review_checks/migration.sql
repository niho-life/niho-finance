CREATE TABLE "review_check" (
  "kind" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "confirmed" BOOLEAN NOT NULL,
  "reason" TEXT,
  "actor" TEXT NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "review_check_pkey" PRIMARY KEY ("kind", "target")
);
