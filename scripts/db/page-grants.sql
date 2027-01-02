-- Run as the migration owner, only when the page login is provisioned.
-- PUBLIC includes every login. Function EXECUTE is granted to PUBLIC by default,
-- and a per-schema revoke alone cannot undo a global default.
REVOKE CREATE ON SCHEMA public FROM PUBLIC, niho_finance_page;
GRANT USAGE ON SCHEMA public TO niho_finance_page;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, niho_finance_page;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, niho_finance_page;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, niho_finance_page;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO niho_finance_app;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM PUBLIC, niho_finance_page;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM PUBLIC, niho_finance_page;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, niho_finance_page;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, niho_finance_page;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, niho_finance_page;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, niho_finance_page;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO niho_finance_app;
GRANT EXECUTE ON FUNCTION invoice_page_open(bytea), invoice_page_file(bytea,text),
  invoice_page_request_receipt(bytea,text) TO niho_finance_page;
