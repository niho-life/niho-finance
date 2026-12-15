ALTER TABLE "expense_claim" ADD COLUMN "transport" JSONB;
ALTER TABLE "expense_claim" ADD CONSTRAINT "expense_claim_transport_amount" CHECK (
  "transport" IS NULL OR (
    jsonb_typeof("transport") = 'object' AND
    "transport"->>'direction' IN ('one_way', 'round_trip') AND
    "transport"->>'oneWayFare' ~ '^[1-9][0-9]{0,8}$' AND
    ("transport"->>'oneWayFare')::BIGINT *
      (CASE "transport"->>'direction' WHEN 'round_trip' THEN 2 ELSE 1 END) = "amount"
  ) IS TRUE
);
