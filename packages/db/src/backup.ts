import type { CalendarDate } from "@niho-finance/ledger";
import { Prisma, type PrismaClient } from "./prisma";
import { newId } from "./ids";
import { toAuditJson, type Db } from "./audit";

import { DOCUMENT_CONTENT_FIELDS, isContentWithheld } from "./document-content";
import { readOwnSnapshot, restoreOwnSnapshot, type OwnSnapshot } from "./own-backup";
import { backupModels } from "./generated/backup/models";

/*
 * Daily export (06-architecture §6, docs/ops/deploy.md §7): every table as JSON (keyed by the
 * table name, rows keyed by the column names, in primary key order) and the trial balance of every
 * fiscal year. `restoreBackupSnapshot` loads a snapshot into an empty, migrated database through
 * the ledger guards, so a restored book obeys the same rules as the original. Column names and
 * types come from model metadata generated from the Prisma schema; only the table order is written down here.
 */

/** A JSON value as written to the export files. */
export type BackupJson =
  null | boolean | number | string | BackupJson[] | { [key: string]: BackupJson };

export type BackupRow = Record<string, BackupJson>;

export const BACKUP_SNAPSHOT_FORMAT = "niho-finance-snapshot";
export const BACKUP_SNAPSHOT_VERSION = 1;

export interface BackupSnapshot {
  own?: OwnSnapshot;
  format: typeof BACKUP_SNAPSHOT_FORMAT;
  version: typeof BACKUP_SNAPSHOT_VERSION;
  exportedAt: string;
  /** The last migration applied to the exported database (`_prisma_migrations`). */
  migration: string | null;
  /** Rows by table name: column → value (bigint as a decimal string, dates as ISO strings). */
  tables: Record<string, BackupRow[]>;
}

export interface BackupTrialBalance {
  fiscalYearNo: number;
  startDate: CalendarDate;
  endDate: CalendarDate;
  /** `ledger.trialBalance` of the year through its end, JSON-safe (amounts as decimal strings). */
  trialBalance: BackupJson;
}

/**
 * Every model in foreign-key order, except the deferred Invoice.dealOrder reference.
 * Restore inserts in this order. A model missing here fails the export (see `backupTableSpecs`).
 */
export const BACKUP_TABLES = [
  { table: "company", model: "Company" },
  { table: "fiscal_year", model: "FiscalYear" },
  { table: "tax_category", model: "TaxCategory" },
  { table: "tax_rate_rule", model: "TaxRateRule" },
  { table: "segment", model: "Segment" },
  { table: "account", model: "Account" },
  { table: "partner", model: "Partner" },
  { table: "partner_payer_name", model: "PartnerPayerName" },
  { table: "partner_bank_account", model: "PartnerBankAccount" },
  { table: "employee", model: "Employee" },
  { table: "prior_pay", model: "PriorPay" },
  { table: "labor_insurance_year", model: "LaborInsuranceYear" },
  { table: "employee_profile_change_request", model: "EmployeeProfileChangeRequest" },
  { table: "assessment_days", model: "AssessmentDays" },
  { table: "revision_notice", model: "RevisionNotice" },
  { table: "employee_standard_remuneration", model: "EmployeeStandardRemuneration" },
  { table: "employment_absence", model: "EmploymentAbsence" },
  { table: "labor_roster", model: "LaborRoster" },
  { table: "labor_notice", model: "LaborNotice" },
  { table: "wage_period", model: "WagePeriod" },
  { table: "year_end_submission", model: "YearEndSubmission" },
  { table: "year_end_submission_file", model: "YearEndSubmissionFile" },
  { table: "year_end_settlement_setting", model: "YearEndSettlementSetting" },
  { table: "resident_tax_year", model: "ResidentTaxYear" },
  { table: "resident_tax_municipality", model: "ResidentTaxMunicipality" },
  { table: "attendance_summary", model: "AttendanceSummary" },
  { table: "attendance_alias", model: "AttendanceAlias" },
  { table: "officer_terms", model: "OfficerTerms" },
  { table: "officer_pay_revision", model: "OfficerPayRevision" },
  { table: "employee_profile", model: "EmployeeProfile" },
  { table: "employee_address_year", model: "EmployeeAddressYear" },
  { table: "allowance", model: "Allowance" },
  { table: "employee_allowance", model: "EmployeeAllowance" },
  { table: "payroll_settings", model: "PayrollSettings" },
  { table: "payroll_edit_draft", model: "PayrollEditDraft" },
  { table: "payroll_delivery", model: "PayrollDelivery" },
  { table: "sub_account", model: "SubAccount" },
  { table: "memo_tag", model: "MemoTag" },
  { table: "wallet", model: "Wallet" },
  { table: "monthly_wallet_balance", model: "MonthlyWalletBalance" },
  { table: "transfer_batch", model: "TransferBatch" },
  { table: "niho_app_wallet_link", model: "NihoAppWalletLink" },
  { table: "stripe_account_link", model: "StripeAccountLink" },
  { table: "entry_template", model: "EntryTemplate" },
  { table: "rule", model: "Rule" },
  { table: "rule_suggestion_dismissal", model: "RuleSuggestionDismissal" },
  { table: "journal_import", model: "JournalImport" },
  { table: "journal_import_item", model: "JournalImportItem" },
  { table: "journal_entry", model: "JournalEntry" },
  { table: "journal_export", model: "JournalExport" },
  { table: "journal_export_entry", model: "JournalExportEntry" },
  { table: "retirement_payment", model: "RetirementPayment" },
  { table: "payable_withholding", model: "PayableWithholding" },
  { table: "external_document_number", model: "ExternalDocumentNumber" },
  { table: "journal_line", model: "JournalLine" },
  { table: "expense_schedule", model: "ExpenseSchedule" },
  { table: "expense_schedule_posting", model: "ExpenseSchedulePosting" },
  { table: "journal_line_memo_tag", model: "JournalLineMemoTag" },
  // A document points at its payable's entry (25-payables §8.1), so it comes after the journal.
  { table: "document", model: "Document" },
  { table: "document_retention", model: "DocumentRetention" },
  { table: "document_timestamp", model: "DocumentTimestamp" },
  { table: "service_contract", model: "ServiceContract" },
  { table: "contract_notice", model: "ContractNotice" },
  { table: "contract_installment", model: "ContractInstallment" },
  { table: "review_check", model: "ReviewCheck" },
  { table: "document_email", model: "DocumentEmail" },
  { table: "document_email_attachment", model: "DocumentEmailAttachment" },
  { table: "import_batch", model: "ImportBatch" },
  { table: "payroll_run", model: "PayrollRun" },
  { table: "payroll_bonus_run", model: "PayrollBonusRun" },
  { table: "payroll_year_end_declaration", model: "PayrollYearEndDeclaration" },
  { table: "payroll_year_end", model: "PayrollYearEnd" },
  { table: "wallet_transaction", model: "WalletTransaction" },
  { table: "payroll_payout", model: "PayrollPayout" },
  { table: "niho_app_sales_group", model: "NihoAppSalesGroup" },
  { table: "niho_app_sales_payout", model: "NihoAppSalesPayout" },
  { table: "expense_wait", model: "ExpenseWait" },
  { table: "deposit_allocation", model: "DepositAllocation" },
  { table: "niho_app_record", model: "NihoAppRecord" },
  { table: "recurring_invoice", model: "RecurringInvoice" },
  { table: "invoice_item", model: "InvoiceItem" },
  { table: "invoice", model: "Invoice" },
  { table: "invoice_card_link", model: "InvoiceCardLink" },
  { table: "stripe_dispute", model: "StripeDispute" },
  { table: "recurring_invoice_run", model: "RecurringInvoiceRun" },
  { table: "invoice_source", model: "InvoiceSource" },
  { table: "manual_open_trade", model: "ManualOpenTrade" },
  { table: "manual_open_trade_settlement", model: "ManualOpenTradeSettlement" },
  // A receipt points at its invoice and at the stored PDF (document), so it comes after both.
  { table: "receipt", model: "Receipt" },
  { table: "api_receipt_draft", model: "ApiReceiptDraft" },
  { table: "receipt_delivery", model: "ReceiptDelivery" },
  { table: "customer_mail_delivery", model: "CustomerMailDelivery" },
  { table: "document_mail_attachment", model: "DocumentMailAttachment" },
  { table: "document_mail_schedule", model: "DocumentMailSchedule" },
  { table: "document_link", model: "DocumentLink" },
  { table: "fixed_asset", model: "FixedAsset" },
  { table: "carried_deferred_asset", model: "CarriedDeferredAsset" },
  { table: "recurring_item", model: "RecurringItem" },
  { table: "calendar_item", model: "CalendarItem" },
  { table: "fee_withholding_payment", model: "FeeWithholdingPayment" },
  { table: "cash_plan", model: "CashPlan" },
  { table: "cash_plan_line", model: "CashPlanLine" },
  { table: "cash_plan_version", model: "CashPlanVersion" },
  { table: "segment_allocation", model: "SegmentAllocation" },
  { table: "audit_log", model: "AuditLog" },
  { table: "external_api_usage", model: "ExternalApiUsage" },
  { table: "sign_in_session", model: "SignInSession" },
  { table: "app_user", model: "User" },
  { table: "customer_import", model: "CustomerImport" },
  { table: "customer", model: "Customer" },
  { table: "customer_contact", model: "CustomerContact" },
  { table: "customer_merge", model: "CustomerMerge" },
  { table: "customer_distinct", model: "CustomerDistinct" },
  { table: "customer_import_fill", model: "CustomerImportFill" },
  { table: "deal_stage", model: "DealStage" },
  { table: "deal", model: "Deal" },
  { table: "deal_stage_change", model: "DealStageChange" },
  { table: "deal_order", model: "DealOrder" },
  { table: "deal_link", model: "DealLink" },
  { table: "deal_item", model: "DealItem" },
  { table: "deal_plan", model: "DealPlan" },
  { table: "deal_fee", model: "DealFee" },
  { table: "deal_fee_result", model: "DealFeeResult" },

  { table: "work_category", model: "WorkCategory" },
  { table: "work_hour", model: "WorkHour" },
  { table: "work_hour_day", model: "WorkHourDay" },
  { table: "hour_rate", model: "HourRate" },
  { table: "deal_hours", model: "DealHours" },
  { table: "customer_record", model: "CustomerRecord" },
  { table: "customer_record_version", model: "CustomerRecordVersion" },
  { table: "customer_task", model: "CustomerTask" },
  { table: "company_holiday", model: "CompanyHoliday" },
  { table: "employee_work_terms", model: "EmployeeWorkTerms" },
  { table: "integration", model: "Integration" },
  { table: "own_value", model: "OwnValue" },
  { table: "own_release", model: "OwnRelease" },
  { table: "attendance_punch", model: "AttendancePunch" },
  { table: "special_leave_type", model: "SpecialLeaveType" },
  { table: "leave_grant", model: "LeaveGrant" },
  { table: "attendance_day", model: "AttendanceDay" },
  { table: "attendance_day_override", model: "AttendanceDayOverride" },
  { table: "attendance_closing", model: "AttendanceClosing" },
  { table: "leave_request", model: "LeaveRequest" },
  { table: "attendance_correction", model: "AttendanceCorrection" },
  { table: "preapproval_request", model: "PreapprovalRequest" },
  { table: "preapproval_attachment", model: "PreapprovalAttachment" },
  { table: "workflow_form", model: "WorkflowForm" },
  { table: "workflow_request", model: "WorkflowRequest" },
  { table: "workflow_step", model: "WorkflowStep" },
  { table: "workflow_attachment", model: "WorkflowAttachment" },
  { table: "contract", model: "Contract" },
  { table: "contract_document", model: "ContractDocument" },
  { table: "document_issue_approval", model: "DocumentIssueApproval" },
  { table: "comment", model: "Comment" },
  { table: "employee_onboarding", model: "EmployeeOnboarding" },
  { table: "employee_onboarding_attachment", model: "EmployeeOnboardingAttachment" },
  { table: "notification", model: "Notification" },
  { table: "chat_settings", model: "ChatSettings" },
  { table: "chat_event", model: "ChatEvent" },
  { table: "chat_attempt", model: "ChatAttempt" },
  { table: "expense_item", model: "ExpenseItem" },
  { table: "card_receipt", model: "CardReceipt" },
  { table: "expense_payment", model: "ExpensePayment" },
  { table: "expense_report", model: "ExpenseReport" },
  { table: "expense_draft_evidence", model: "ExpenseDraftEvidence" },
  { table: "expense_claim", model: "ExpenseClaim" },
  { table: "payment_request", model: "PaymentRequest" },
  { table: "scheduled_job_slot", model: "ScheduledJobSlot" },
  { table: "integration_key", model: "IntegrationKey" },
  { table: "integration_request", model: "IntegrationRequest" },
  { table: "external_reference", model: "ExternalReference" },
] as const satisfies readonly { table: string; model: Prisma.ModelName }[];

/**
 * Columns written as null, by table. The exports are kept for 10 years and cannot be deleted
 * sooner, so the bank API's sealed tokens and the bank's account ID never go in (19-bank-api
 * §2.3). A restored connection has to be made again: see `restoreBackupSnapshot`.
 * The answers kept for the API (27-platform §5.3) are erased after 30 days: they stay out too. A
 * request sent again after a restore gets the ID of what it made.
 */
export const WITHHELD_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  wallet: ["bank_api_tokens", "bank_api_account_id"],
  integration_request: ["response"],
};

/**
 * Fields left out of one row: what is on a photo that is only staged (13-documents §4.2). It may
 * still be cancelled, and an export cannot be erased. `staging` itself is exported.
 */
function withheldFields(table: string, row: Row): readonly string[] {
  if (table !== "document") return [];
  return isContentWithheld(row as { staging: string | null; discardedAt: Date | null })
    ? DOCUMENT_CONTENT_FIELDS
    : [];
}

export interface BackupColumn {
  /** Prisma field name. */
  field: string;
  /** Database column name (`@map`). */
  column: string;
  /** Prisma scalar type (`BigInt`, `DateTime`, `Json`, ...) or the enum name. */
  type: string;
}

export interface BackupTableSpec {
  table: string;
  model: Prisma.ModelName;
  columns: BackupColumn[];
  byColumn: Map<string, BackupColumn>;
  /** Primary key fields (the export order). */
  primaryKey: string[];
  /** Foreign key fields that reference the same table. */
  selfReferences: string[];
}

/** Scalar types the JSON conversion does not round-trip (Bytes is written as base64). */
const UNSUPPORTED_TYPES = new Set<string>();

/** A column value before the JSON conversion: bytes (e.g. an imported file) become base64 text. */
function columnValue(column: BackupColumn, value: unknown): unknown {
  if (column.type === "Decimal" && value instanceof Prisma.Decimal) return value.toString();
  if (column.type === "Bytes" && value instanceof Uint8Array) {
    return Buffer.from(value).toString("base64");
  }
  return value;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

let tableSpecs: BackupTableSpec[] | undefined;

/** The tables of `BACKUP_TABLES` with their columns, checked against the Prisma schema. */
export function backupTableSpecs(): BackupTableSpec[] {
  if (tableSpecs) return tableSpecs;
  const models = new Map(backupModels.map((model) => [model.name, model]));
  // Feed positions and delivery credentials belong to the live database. Re-register after restore.
  models.delete("ChangeEvent");
  models.delete("ChangeCursor");
  models.delete("WebhookEndpoint");
  models.delete("WebhookDelivery");
  models.delete("InvoicePage");
  models.delete("InvoicePageReceiptRequest");
  const listed = new Set<string>(BACKUP_TABLES.map((entry) => entry.model));
  const unlisted = [...models.keys()].filter((name) => !listed.has(name));
  if (unlisted.length > 0) {
    throw new Error(`backup: add the models ${unlisted.join(", ")} to BACKUP_TABLES`);
  }
  tableSpecs = BACKUP_TABLES.map(({ table, model }) => {
    const definition = models.get(model);
    if (!definition) throw new Error(`backup: ${model} is not a Prisma model`);
    if ((definition.dbName ?? definition.name) !== table) {
      throw new Error(`backup: ${model} is stored in ${definition.dbName ?? model}, not ${table}`);
    }
    const columns: BackupColumn[] = [];
    for (const field of definition.fields) {
      if (field.kind === "object") continue;
      if (field.kind === "unsupported" || UNSUPPORTED_TYPES.has(field.type)) {
        throw new Error(
          `backup: ${table}.${field.name} (${field.type}) cannot be exported as JSON`,
        );
      }
      columns.push({ field: field.name, column: field.dbName ?? field.name, type: field.type });
    }
    const primaryKey = definition.primaryKey
      ? [...definition.primaryKey.fields]
      : definition.fields.filter((field) => field.isId).map((field) => field.name);
    const selfReferences = definition.fields
      .filter((field) => field.kind === "object" && field.type === model)
      .flatMap((field) => [...(field.relationFromFields ?? [])]);
    return {
      table,
      model,
      columns,
      byColumn: new Map(columns.map((column) => [column.column, column])),
      primaryKey,
      selfReferences,
    };
  });
  return tableSpecs;
}

type Row = Record<string, unknown>;

/** The model delegate (`db.journalEntry`, ...) with untyped rows: the columns come from the schema. */
interface ModelDelegate {
  findMany(args: { orderBy: Record<string, "asc">[] }): Promise<Row[]>;
  createMany(args: { data: Row[] }): Promise<{ count: number }>;
  update(args: { where: Row; data: Row }): Promise<unknown>;
  count(): Promise<number>;
}

function delegateOf(db: Db, model: Prisma.ModelName): ModelDelegate {
  const key = `${model.charAt(0).toLowerCase()}${model.slice(1)}`;
  const delegate = (db as unknown as Record<string, ModelDelegate | undefined>)[key];
  if (!delegate) throw new Error(`backup: the Prisma client has no ${key}`);
  return delegate;
}

/** JSON-safe copy (bigint → decimal string, Date → ISO string): the audit log's conversion. */
export function toBackupJson(value: unknown): BackupJson {
  return toAuditJson(value) as BackupJson;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The last migration applied to the database (`_prisma_migrations`), or `null` without any. */
export async function latestAppliedMigration(db: Db): Promise<string | null> {
  try {
    const rows = await db.$queryRaw<{ migration_name: string }[]>`
      SELECT "migration_name" FROM "_prisma_migrations"
       WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
       ORDER BY "migration_name" DESC
       LIMIT 1`;
    return rows[0]?.migration_name ?? null;
  } catch (error) {
    throw new Error(
      `_prisma_migrations を読めません（接続するロールに SELECT の権限が要ります）: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

/** Every table of the database as JSON, in primary key order, without what is withheld above. */
export async function exportBackupSnapshot(
  db: Db,
  options: { now?: Date } = {},
): Promise<BackupSnapshot> {
  const exportedAt = (options.now ?? new Date()).toISOString();
  const migration = await latestAppliedMigration(db);
  const tables: Record<string, BackupRow[]> = {};
  for (const spec of backupTableSpecs()) {
    if (spec.table === "own_value" && !tables.integration?.some((row) => row.id === "own")) {
      tables.own_value = [];
      continue;
    }
    // Keep the schema complete without exporting live credentials.
    if (spec.model === "SignInSession") {
      tables[spec.table] = [];
      continue;
    }
    const rows = await delegateOf(db, spec.model).findMany({
      orderBy: spec.primaryKey.map((field) => ({ [field]: "asc" as const })),
    });
    const withheld = WITHHELD_COLUMNS[spec.table] ?? [];
    const byColumn = rows.map((row) => {
      const hidden = withheldFields(spec.table, row);
      return Object.fromEntries(
        spec.columns.map((column) => [
          column.column,
          withheld.includes(column.column) || hidden.includes(column.field)
            ? null
            : columnValue(column, row[column.field]),
        ]),
      );
    });
    tables[spec.table] = toBackupJson(byColumn) as BackupRow[];
  }
  return {
    format: BACKUP_SNAPSHOT_FORMAT,
    version: BACKUP_SNAPSHOT_VERSION,
    exportedAt,
    migration,
    tables,
    ...(tables.integration?.some((row) => row.id === "own")
      ? { own: await readOwnSnapshot(db) }
      : {}),
  };
}

export const BACKUP_TRANSACTION = { maxWait: 60_000, timeout: 10 * 60_000 } as const;

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------
export interface RestoreBackupResult {
  /** Rows inserted, by table name. */
  tables: Record<string, number>;
}

/** Rows per createMany (well below the bind parameter limit). */
const INSERT_CHUNK = 500;

function fromBackupValue(table: string, column: BackupColumn, value: BackupJson): unknown {
  if (column.type === "Json") return value === null ? Prisma.DbNull : value;
  if (value === null) return null;
  switch (column.type) {
    case "Decimal":
      if (typeof value === "number" && Number.isSafeInteger(value))
        return new Prisma.Decimal(value);
      if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value))
        return new Prisma.Decimal(value);
      break;
    case "BigInt":
      if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
      if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
      break;
    case "DateTime":
      if (Array.isArray(value)) return value.map((item) => fromBackupValue(table, column, item));
      if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value);
      break;
    case "Bytes":
      if (typeof value === "string" && value.length % 4 === 0 && BASE64.test(value)) {
        return Buffer.from(value, "base64");
      }
      break;
    default:
      return value;
  }
  throw new Error(
    `スナップショットの ${table}.${column.column} の値 ${JSON.stringify(value)} を ${column.type} として読めません`,
  );
}

/** Snapshot rows as Prisma create data (field names, bigint and Date restored). */
export function readSnapshotTables(
  snapshot: BackupSnapshot,
  specs: BackupTableSpec[],
): Map<string, Row[]> {
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    snapshot.format !== BACKUP_SNAPSHOT_FORMAT ||
    snapshot.version !== BACKUP_SNAPSHOT_VERSION ||
    typeof snapshot.tables !== "object" ||
    snapshot.tables === null
  ) {
    throw new Error(
      `${BACKUP_SNAPSHOT_FORMAT} の version ${BACKUP_SNAPSHOT_VERSION} のスナップショットではありません`,
    );
  }
  const known = new Set(specs.map((spec) => spec.table));
  const unknown = Object.keys(snapshot.tables).filter((table) => !known.has(table));
  if (unknown.length > 0) {
    throw new Error(
      `スナップショットに今のスキーマにない表があります（${unknown.join("、")}）。manifest.json の gitSha のコードで復元してください`,
    );
  }
  const result = new Map<string, Row[]>();
  for (const spec of specs) {
    const rows = snapshot.tables[spec.table] ?? [];
    if (spec.model === "SignInSession" && rows.length > 0) {
      throw new Error("ログインの情報は復元できません");
    }
    result.set(
      spec.table,
      rows.map((row) => {
        const data: Row = {};
        for (const [columnName, value] of Object.entries(row)) {
          const column = spec.byColumn.get(columnName);
          if (!column) {
            throw new Error(
              `スナップショットの列 ${spec.table}.${columnName} は今のスキーマにありません。manifest.json の gitSha のコードで復元してください`,
            );
          }
          data[column.field] = fromBackupValue(spec.table, column, value);
        }
        if (spec.table === "chat_settings") {
          data.candidate = null;
          data.candidateCategories = [];
          data.candidateAttempts = 0;
          data.candidateNextAt = null;
          data.testResult = null;
          if (data.destination) data.stoppedAt = new Date();
        }
        return data;
      }),
    );
  }
  return result;
}

async function assertEmptyDatabase(db: Db, specs: BackupTableSpec[]): Promise<void> {
  const filled: string[] = [];
  for (const spec of specs) {
    if ((await delegateOf(db, spec.model).count()) > 0) filled.push(spec.table);
  }
  if (filled.length > 0) {
    throw new Error(
      `復元先のデータベースが空ではありません（${filled.join("、")}）。migration だけを流した空のデータベースに復元してください`,
    );
  }
}

/** A text key of a row (IDs are ULID strings); `null` when the value is empty. */
function key(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`スナップショットの ID ${JSON.stringify(value)} が文字列ではありません`);
  }
  return value;
}

/** Rows ordered so that a row referencing its own table comes after the row it references. */
function orderBySelfReferences(spec: BackupTableSpec, rows: Row[]): Row[] {
  if (spec.selfReferences.length === 0) return rows;
  const ids = new Set(rows.map((row) => key(row.id)));
  const placed = new Set<string | null>();
  const ordered: Row[] = [];
  let pending = rows;
  while (pending.length > 0) {
    const waiting: Row[] = [];
    for (const row of pending) {
      const ready = spec.selfReferences.every((field) => {
        const target = key(row[field]);
        return target === null || !ids.has(target) || placed.has(target);
      });
      if (ready) {
        ordered.push(row);
        placed.add(key(row.id));
      } else {
        waiting.push(row);
      }
    }
    if (waiting.length === pending.length) {
      throw new Error(`スナップショットの ${spec.table} の参照が循環しています`);
    }
    pending = waiting;
  }
  return ordered;
}

async function insertRows(db: Db, model: Prisma.ModelName, rows: Row[]): Promise<void> {
  const delegate = delegateOf(db, model);
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    await delegate.createMany({ data: rows.slice(start, start + INSERT_CHUNK) });
  }
}

/**
 * Journal entries through the ledger guards: each entry is inserted as posted and followed by its
 * lines in the same transaction (lines can only join the entry inserted last). Voids are applied
 * afterwards (posted → voided with voided_at and void_reason), then the replacement links.
 */
async function restoreJournal(
  db: Db,
  spec: BackupTableSpec,
  entries: Row[],
  lines: Row[],
): Promise<void> {
  const linesByEntry = new Map<string, Row[]>();
  for (const line of lines) {
    const entryId = key(line.journalEntryId) ?? "";
    const entryLines = linesByEntry.get(entryId);
    if (entryLines) entryLines.push(line);
    else linesByEntry.set(entryId, [line]);
  }
  const entryIds = new Set(entries.map((entry) => key(entry.id) ?? ""));
  const orphans = [...linesByEntry.keys()].filter((id) => !entryIds.has(id));
  if (orphans.length > 0) {
    throw new Error(`スナップショットの仕訳行が、ない仕訳を指しています（${orphans.join("、")}）`);
  }

  const journalEntries = delegateOf(db, "JournalEntry");
  const journalLines = delegateOf(db, "JournalLine");
  const asPosted = entries.map((entry) => ({
    ...entry,
    status: "posted",
    voidedAt: null,
    voidReason: null,
    replacedById: null,
  }));
  for (const entry of orderBySelfReferences(spec, asPosted)) {
    await journalEntries.createMany({ data: [entry] });
    const entryLines = linesByEntry.get(key(entry.id) ?? "") ?? [];
    if (entryLines.length > 0) await journalLines.createMany({ data: entryLines });
  }
  for (const entry of entries) {
    if (entry.status !== "voided") continue;
    await journalEntries.update({
      where: { id: entry.id },
      data: { status: "voided", voidedAt: entry.voidedAt, voidReason: entry.voidReason },
    });
  }
  for (const entry of entries) {
    if (entry.replacedById === null || entry.replacedById === undefined) continue;
    await journalEntries.update({
      where: { id: entry.id },
      data: { replacedById: entry.replacedById },
    });
  }
}

/**
 * Loads a snapshot into an empty, migrated database in one transaction (all or nothing), keeping
 * every ID, timestamp and audit log row. The ledger guards stay in force: entries go in as posted
 * with their lines and are voided afterwards, so the restored book passes the same checks. Bank
 * API connections come back as 再接続が必要: their tokens and account are not in a snapshot.
 */
export async function restoreBackupSnapshot(
  db: PrismaClient,
  snapshot: BackupSnapshot,
): Promise<RestoreBackupResult> {
  const specs = backupTableSpecs();
  const rows = readSnapshotTables(snapshot, specs);
  return db.$transaction(async (tx) => {
    if (snapshot.own) {
      await restoreOwnSnapshot(tx, snapshot.own);
      const existing = await tx.ownRelease.findMany({
        select: { hash: true, manifest: true, payroll: true },
      });
      const incoming = rows.get("own_release") ?? [];
      if (
        existing.length !== incoming.length ||
        existing.some(
          (current) =>
            !incoming.some(
              (row) =>
                row.hash === current.hash &&
                row.payroll === current.payroll &&
                JSON.stringify(row.manifest) === JSON.stringify(current.manifest),
            ),
        )
      )
        throw new Error("会社専用の版を確認してください");
      await tx.integration.deleteMany({ where: { id: "own", createdBy: "own", isActive: false } });
    }
    await assertEmptyDatabase(
      tx,
      specs.filter((spec) => !snapshot.own || spec.table !== "own_release"),
    );
    await tx.changeEvent.deleteMany();
    await tx.changeCursor.update({
      where: { id: 1 },
      data: { generation: newId(), expiredThrough: 0n },
    });
    // 見積書 → 受注 → 書類の参照を、本文を書き換えずに復元する。
    await tx.$executeRaw`SET CONSTRAINTS invoice_deal_order_id_fkey DEFERRED`;
    const tables: Record<string, number> = {};
    for (const spec of specs) {
      const tableRows = rows.get(spec.table) ?? [];
      tables[spec.table] = tableRows.length;
      if (spec.table === "own_release" && snapshot.own) {
        await tx.ownRelease.updateMany({ where: { active: true }, data: { active: false } });
        for (const row of tableRows) {
          const { hash, manifest: _, payroll: __, ...data } = row;
          await delegateOf(tx, spec.model).update({ where: { hash }, data });
        }
        continue;
      }
      if (spec.table === "journal_line") continue; // inserted with their entries
      if (spec.table === "journal_entry") {
        await restoreJournal(tx, spec, tableRows, rows.get("journal_line") ?? []);
        continue;
      }
      await insertRows(tx, spec.model, orderBySelfReferences(spec, tableRows));
    }
    if (snapshot.own) {
      await tx.integration.update({ where: { id: "own" }, data: { isActive: false, scopes: [] } });
    }
    await tx.wallet.updateMany({
      where: { bankApiStatus: { not: null } },
      data: {
        bankApiStatus: "reauth_required",
        bankApiTokens: null,
        bankApiError: "バックアップから復元しました。再接続して、銀行の口座を選び直してください",
      },
    });
    if (snapshot.tables.expense_draft_evidence === undefined) {
      tables.expense_draft_evidence = await tx.$executeRaw`
        INSERT INTO expense_draft_evidence (report_id, document_id)
        SELECT DISTINCT r.id, d.id
        FROM expense_report r
        CROSS JOIN LATERAL jsonb_array_elements(r.lines) AS line
        JOIN document d ON d.id = line->>'documentId'
        WHERE r.status IN ('draft', 'returned', 'pending') AND d.status <> 'voided'
      `;
    }
    return { tables };
  }, BACKUP_TRANSACTION);
}
