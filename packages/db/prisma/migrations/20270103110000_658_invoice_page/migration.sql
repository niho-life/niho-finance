ALTER TABLE company ADD COLUMN invoice_page_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE invoice_page (
  invoice_id text PRIMARY KEY REFERENCES invoice(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  encrypted_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  stopped_at timestamptz,
  first_opened_at timestamptz,
  last_opened_at timestamptz,
  copied_at timestamptz NOT NULL DEFAULT now(),
  content jsonb,
  invoice_pdf bytea,
  receipt_pdf bytea,
  invoice_pdf_id text,
  receipt_pdf_id text
);

CREATE TABLE invoice_page_receipt_request (
  invoice_id text PRIMARY KEY REFERENCES invoice_page(invoice_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  contact_name text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'issued', 'failed'))
);

CREATE FUNCTION invoice_page_open(digest bytea)
RETURNS TABLE (content jsonb, copied_at timestamptz, invoice_pdf boolean, receipt_pdf boolean, request_state text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH opened AS (
    UPDATE public.invoice_page p
    SET first_opened_at = coalesce(p.first_opened_at, statement_timestamp()),
        last_opened_at = statement_timestamp()
    WHERE octet_length(digest) = 32 AND p.token_hash = digest
      AND p.stopped_at IS NULL AND p.expires_at > clock_timestamp() AND p.content IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.company WHERE invoice_page_enabled AND invoicing_enabled)
    RETURNING p.invoice_id, p.content, p.copied_at, p.invoice_pdf IS NOT NULL AS has_invoice,
              p.receipt_pdf IS NOT NULL AS has_receipt
  )
  SELECT o.content, o.copied_at, o.has_invoice, o.has_receipt, r.state
  FROM opened o LEFT JOIN public.invoice_page_receipt_request r USING (invoice_id)
$$;

CREATE FUNCTION invoice_page_file(digest bytea, kind text)
RETURNS TABLE (pdf bytea)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE kind WHEN 'invoice' THEN p.invoice_pdf WHEN 'receipt' THEN p.receipt_pdf END
  FROM public.invoice_page p
  WHERE octet_length(digest) = 32 AND p.token_hash = digest
    AND p.stopped_at IS NULL AND p.expires_at > clock_timestamp() AND p.content IS NOT NULL
    AND p.content->>'status' <> 'void'
    AND ((kind = 'invoice' AND p.invoice_pdf IS NOT NULL)
      OR (kind = 'receipt' AND p.receipt_pdf IS NOT NULL AND p.content->>'status' = 'paid'))
    AND EXISTS (SELECT 1 FROM public.company WHERE invoice_page_enabled AND invoicing_enabled)
$$;

CREATE FUNCTION invoice_page_request_receipt(digest bytea, contact text)
RETURNS TABLE (accepted boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH eligible AS (
    SELECT p.invoice_id FROM public.invoice_page p
    WHERE octet_length(digest) = 32 AND p.token_hash = digest
      AND p.stopped_at IS NULL AND p.expires_at > clock_timestamp()
      AND p.content->>'status' = 'paid' AND p.content->>'hasReceipt' = 'false'
      AND char_length(btrim(coalesce(contact, ''), ' 　')) <= 50
      AND coalesce(contact, '') !~ '[[:cntrl:]\u007f-\u009f\u2028\u2029]'
      AND EXISTS (SELECT 1 FROM public.company WHERE invoice_page_enabled AND invoicing_enabled)
    FOR UPDATE OF p
  ), added AS (
    INSERT INTO public.invoice_page_receipt_request (invoice_id, contact_name)
    SELECT invoice_id, nullif(btrim(contact, ' 　'), '') FROM eligible
    ON CONFLICT (invoice_id) DO NOTHING RETURNING invoice_id
  )
  INSERT INTO public.audit_log (id, actor, action, entity, entity_id, reason)
  SELECT gen_random_uuid()::text, 'system', 'invoice.page_receipt_request', 'invoice', invoice_id, '受取ページ'
  FROM added RETURNING true
$$;

REVOKE EXECUTE ON FUNCTION invoice_page_open(bytea), invoice_page_file(bytea,text),
  invoice_page_request_receipt(bytea,text) FROM PUBLIC;
