ALTER TABLE "payroll_run"
    ADD COLUMN "wage_cutoff_date" DATE,
    ADD COLUMN "attendance_table_id" TEXT,
    ADD COLUMN "track_delivery" BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE "payroll_bonus_run" ADD COLUMN "track_delivery" BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE "payroll_run" SET "track_delivery" = FALSE
WHERE "confirmed_at" < (
    SELECT "finished_at" FROM "_prisma_migrations"
    WHERE "migration_name" = '20261216001000_235_payroll_delivery'
      AND "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
    ORDER BY "finished_at" DESC LIMIT 1
);
UPDATE "payroll_bonus_run" SET "track_delivery" = FALSE
WHERE "confirmed_at" < (
    SELECT "finished_at" FROM "_prisma_migrations"
    WHERE "migration_name" = '20261216001000_235_payroll_delivery'
      AND "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
    ORDER BY "finished_at" DESC LIMIT 1
);
