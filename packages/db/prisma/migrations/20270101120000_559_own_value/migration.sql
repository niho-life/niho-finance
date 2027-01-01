CREATE TABLE own_value (
  target text NOT NULL,
  target_id text NOT NULL,
  values jsonb NOT NULL,
  PRIMARY KEY (target, target_id)
);

ALTER TABLE webhook_endpoint DROP CONSTRAINT webhook_endpoint_check1;
ALTER TABLE webhook_endpoint ADD CHECK (
  NOT enabled OR integration_id = 'own' OR (url IS NOT NULL AND secret IS NOT NULL)
);
