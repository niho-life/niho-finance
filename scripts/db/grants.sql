-- Privileges of the application role. Run by the migrate job (scripts/db/migrate.sh) as the
-- migration role, which owns every table, after `prisma migrate deploy`. Idempotent.
--
-- The ledger guards (packages/db/prisma/migrations/*_ledger_guards) already reject the changes
-- below; the role is a second line of defence (docs/design/06-architecture.md §3.1, §6).

GRANT USAGE ON SCHEMA public TO niho_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO niho_finance_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO niho_finance_app;

-- Tables that are created by later migrations get the same privileges.
ALTER DEFAULT PRIVILEGES FOR ROLE niho_finance_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO niho_finance_app;
ALTER DEFAULT PRIVILEGES FOR ROLE niho_finance_migrate IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO niho_finance_app;

-- Append-only and immutable tables: the app never rewrites history.
REVOKE DELETE, TRUNCATE ON workflow_form, workflow_request, workflow_step, workflow_attachment FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON contract FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON work_category, work_hour, work_hour_day, hour_rate, deal_hours FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON deal_order, deal_link, deal_item, deal_plan, deal_fee, deal_fee_result FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON customer_mail_delivery FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON customer, customer_contact, customer_record, customer_import, customer_import_fill, customer_merge, customer_distinct FROM niho_finance_app;
REVOKE UPDATE, DELETE, TRUNCATE ON deal_stage_change FROM niho_finance_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM niho_finance_app;
REVOKE UPDATE, DELETE, TRUNCATE ON journal_line FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON journal_entry FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON document FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON document_timestamp FROM niho_finance_app;
-- A request sent again must find the first one, however late: only its answer is erased (UPDATE).
REVOKE DELETE, TRUNCATE ON webhook_endpoint, webhook_delivery FROM niho_finance_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON own_release FROM niho_finance_app;
GRANT UPDATE (approved_rows, approved_by, approved_at) ON own_release TO niho_finance_app;
REVOKE DELETE, TRUNCATE ON invoice_item FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON invoice_page, invoice_page_receipt_request FROM niho_finance_app;
REVOKE DELETE, TRUNCATE ON integration_request FROM niho_finance_app;
-- The daily export records the last applied migration; nothing else touches this table.
REVOKE ALL ON _prisma_migrations FROM niho_finance_app;
GRANT SELECT ON _prisma_migrations TO niho_finance_app;
