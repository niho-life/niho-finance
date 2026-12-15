CREATE TABLE "rule_suggestion_dismissal" (
    "key" TEXT NOT NULL,
    "dismissed_until" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rule_suggestion_dismissal_pkey" PRIMARY KEY ("key")
);
