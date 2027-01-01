CREATE TABLE "sign_in_session" (
    "id" TEXT PRIMARY KEY,
    "token_sha256" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "method" TEXT NOT NULL CHECK ("method" IN ('oidc', 'handoff')),
    "ticket_sha256" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "ended_at" TIMESTAMPTZ(6),
    CHECK (("method" = 'handoff') = ("ticket_sha256" IS NOT NULL))
);

CREATE UNIQUE INDEX "sign_in_session_token_sha256_key" ON "sign_in_session" ("token_sha256");
CREATE UNIQUE INDEX "sign_in_session_ticket_sha256_key" ON "sign_in_session" ("ticket_sha256");
CREATE INDEX "sign_in_session_expires_at_idx" ON "sign_in_session" ("expires_at");
