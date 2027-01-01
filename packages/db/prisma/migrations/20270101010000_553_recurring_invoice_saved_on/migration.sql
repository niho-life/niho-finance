-- The day the template was last saved decides whether its 8%（軽減） is still meant on a due date in
-- the 1% period. "updated_at" also moves on 停止・再開; every row so far is before the period.
ALTER TABLE "recurring_invoice" ADD COLUMN "saved_on" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "recurring_invoice" SET "saved_on" = ("updated_at" AT TIME ZONE 'Asia/Tokyo')::date;
