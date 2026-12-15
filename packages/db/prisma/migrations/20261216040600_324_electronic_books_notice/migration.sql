ALTER TABLE "company"
    ADD COLUMN "electronic_books_notice_filed_on" DATE,
    ADD COLUMN "electronic_books_notice_opted_out" BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT "company_electronic_books_notice_state"
        CHECK (NOT "electronic_books_notice_opted_out" OR "electronic_books_notice_filed_on" IS NULL);
