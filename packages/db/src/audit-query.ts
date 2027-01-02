import { journalSummary } from "./trade-origin";
import { tradeOrigin } from "./trade-origin";
/**
 * 監査ログ (11-transactions §8): the append-only audit log, newest first, narrowed by target and by
 * period (JST calendar days), with each row's target named as the owner knows it (「仕訳 No. 12」).
 * Reading never writes: the audit log does not grow by being looked at.
 */
import {
  addDays,
  auditOperationOf,
  visibleAuditAction,
  visibleAuditTarget,
  AUDIT_ENTITY_LABELS,
  displayDate,
  DOCUMENT_KIND_LABELS,
  isAuditEntity,
  type AuditEntity,
  type CalendarDate,
} from "@niho-finance/ledger";
import type { Prisma } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate } from "./dates";
import { ruleDisplayName } from "./rule-json";
import { customerImportName, invoiceAuditName } from "./audit-labels";
import { payableAuditName } from "./audit-labels";
import type { AuditLogFilter } from "./audit-filter";
import { formatStatementAmount } from "./audit-labels";

import { redactYearEndAuditPayload } from "./audit-redaction";

export const AUDIT_PAGE_SIZE = 50;

/** The filters of the list; left out = not narrowed. */
export const AUDIT_LOG_VIEWS = ["operations", "notifications", "personal"] as const;
export type AuditLogView = (typeof AUDIT_LOG_VIEWS)[number];
export type AuditLogFilters = Partial<Omit<AuditLogFilter, "page">> & { view?: AuditLogView };

export interface AuditLogRow {
  id: string;
  at: Date;
  actor: string;
  action: string;
  entity: string;
  entityId: string | null;
  /** 「仕訳 No. 12」「勘定科目 1100 普通預金」, or `null` when the target cannot be named. */
  target: string | null;
  /** Set for journal entries: the detail can be opened. */
  journalEntryId: string | null;
  before: Prisma.JsonValue | null;
  after: Prisma.JsonValue | null;
  reason: string | null;
}

export interface AuditLogPage {
  rows: AuditLogRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

/** The start of a JST calendar day as an instant (`at` is a UTC timestamp). */
function startOfJapanDay(date: CalendarDate): Date {
  return new Date(`${date}T00:00:00+09:00`);
}

async function auditWhere(db: Db, filters: AuditLogFilters): Promise<Prisma.AuditLogWhereInput> {
  const and: Prisma.AuditLogWhereInput[] = [];
  if (filters.view === "operations") {
    and.push({ NOT: [{ entity: "notification" }, { action: "personal_data.view" }] });
  } else if (filters.view === "notifications") {
    and.push({ entity: "notification" });
  } else if (filters.view === "personal") {
    and.push({ entity: "personal_data", action: "personal_data.view" });
  }
  if (filters.entity === "setup") {
    // The setup's choices are recorded on the company row with `setup.*` actions.
    and.push({ action: { startsWith: "setup." } });
  } else if (filters.entity) {
    and.push({ entity: filters.entity });
  }
  if (filters.from) and.push({ at: { gte: startOfJapanDay(filters.from) } });
  if (filters.to) and.push({ at: { lt: startOfJapanDay(addDays(filters.to, 1)) } });
  if (filters.actor) and.push({ actor: filters.actor });
  if (filters.operation || filters.q) {
    const actions = await db.auditLog.groupBy({ by: ["action"] });
    if (filters.operation) {
      and.push({
        action: {
          in: actions
            .filter(({ action }) => auditOperationOf(action) === filters.operation)
            .map(({ action }) => action),
        },
      });
    }
    if (filters.q) {
      const keyword = filters.q.toLocaleLowerCase("ja-JP");
      const matches = await db.$queryRaw<{ id: string }[]>`
        SELECT id FROM audit_log
        WHERE strpos(lower(concat_ws(' ', actor, reason,
          CASE WHEN entity = 'payroll_year_end_declaration'
            THEN (before #- '{declarations,recipient,address}' #- '{declarations,previousEmployer,payer,address}')::text
            ELSE before::text END,
          CASE WHEN entity = 'payroll_year_end_declaration'
            THEN (after #- '{declarations,recipient,address}' #- '{declarations,previousEmployer,payer,address}')::text
            ELSE after::text END
        )), lower(${filters.q})) > 0
      `;
      and.push({
        OR: [
          { id: { in: matches.map(({ id }) => id) } },
          {
            action: {
              in: actions
                .filter(({ action }) =>
                  visibleAuditAction(action).toLocaleLowerCase("ja-JP").includes(keyword),
                )
                .map(({ action }) => action),
            },
          },
          {
            entity: {
              in: Object.keys(AUDIT_ENTITY_LABELS).filter((entity) =>
                visibleAuditTarget(entity, null).toLocaleLowerCase("ja-JP").includes(keyword),
              ),
            },
          },
        ],
      });
    }
  }
  return { AND: and };
}

const key = (entity: string, id: string) => `${entity}:${id}`;

/**
 * Names the targets of audit rows, one query per kind of target: journal entries by their number,
 * fiscal years as 第 n 期, documents by their number (「見積書（下書き）」 before the issue), the other
 * rows by their name. Keys are `<entity>:<id>`.
 */
export async function describeAuditTargets(
  db: Db,
  rows: readonly { entity: string; entityId: string | null }[],
): Promise<Map<string, string>> {
  type Target = AuditEntity | "library" | "contract" | "workflow_form" | "workflow_request";
  const ids = new Map<Target, string[]>();
  for (const row of rows) {
    if (
      !row.entityId ||
      !(
        isAuditEntity(row.entity) ||
        row.entity === "library" ||
        row.entity === "contract" ||
        row.entity === "workflow_form" ||
        row.entity === "workflow_request"
      )
    )
      continue;
    const list = ids.get(row.entity) ?? [];
    list.push(row.entityId);
    ids.set(row.entity, list);
  }
  const names = new Map<string, string>();
  const label = (entity: Target, id: string, name: string) => {
    const title =
      entity === "library"
        ? "資料"
        : entity === "contract"
          ? "契約書"
          : entity === "workflow_form"
            ? "申請の様式"
            : entity === "workflow_request"
              ? "稟議・届出"
              : AUDIT_ENTITY_LABELS[entity];
    names.set(key(entity, id), title + " " + name);
  };
  const of = (entity: Target) => ({ in: [...new Set(ids.get(entity) ?? [])] });

  if (ids.has("journal_entry")) {
    const entries = await db.journalEntry.findMany({
      where: { id: of("journal_entry") },
      select: { id: true, no: true },
    });
    for (const entry of entries) label("journal_entry", entry.id, `No. ${entry.no}`);
  }
  if (ids.has("manual_open_trade")) {
    const trades = await db.manualOpenTrade.findMany({
      where: { id: of("manual_open_trade") },
      include: { journalEntry: { select: journalSummary } },
    });
    for (const trade of trades) {
      const origin = tradeOrigin(trade);
      label("manual_open_trade", trade.id, origin.entry ? `No. ${origin.entry.no}` : origin.title);
    }
  }
  if (ids.has("fiscal_year")) {
    const years = await db.fiscalYear.findMany({
      where: { id: of("fiscal_year") },
      select: { id: true, no: true },
    });
    for (const year of years) label("fiscal_year", year.id, `第 ${year.no} 期`);
  }
  if (ids.has("company")) {
    const companies = await db.company.findMany({
      where: { id: of("company") },
      select: { id: true, name: true },
    });
    for (const company of companies) label("company", company.id, company.name);
  }
  if (ids.has("account")) {
    const accounts = await db.account.findMany({
      where: { id: of("account") },
      select: { id: true, code: true, name: true },
    });
    for (const account of accounts) label("account", account.id, `${account.code} ${account.name}`);
  }
  if (ids.has("sub_account")) {
    const subAccounts = await db.subAccount.findMany({
      where: { id: of("sub_account") },
      select: { id: true, name: true, account: { select: { name: true } } },
    });
    for (const sub of subAccounts)
      label("sub_account", sub.id, `${sub.account.name} / ${sub.name}`);
  }
  if (ids.has("tax_rate_rule")) {
    const rules = await db.taxRateRule.findMany({
      where: { id: of("tax_rate_rule") },
      select: {
        id: true,
        ratePercent: true,
        effectiveFrom: true,
        taxCategory: { select: { name: true } },
      },
    });
    for (const rule of rules) {
      const from = displayDate(fromDbDate(rule.effectiveFrom));
      label("tax_rate_rule", rule.id, `${rule.taxCategory.name} ${rule.ratePercent}%（${from}〜）`);
    }
  }
  const select = { id: true, name: true } as const;
  if (ids.has("wallet")) {
    for (const row of await db.wallet.findMany({ where: { id: of("wallet") }, select }))
      label("wallet", row.id, row.name);
  }
  if (ids.has("customer_import")) {
    for (const row of await db.customerImport.findMany({
      where: { id: of("customer_import") },
      select: { id: true, fileName: true },
    }))
      label("customer_import", row.id, customerImportName(row.fileName));
  }
  if (ids.has("customer_merge")) {
    for (const row of await db.customerMerge.findMany({
      where: { id: of("customer_merge") },
      select: { id: true, into: { select: { name: true } } },
    }))
      label("customer_merge", row.id, row.into.name);
  }
  if (ids.has("customer_distinct")) {
    for (const row of await db.customer.findMany({
      where: { id: of("customer_distinct") },
      select,
    }))
      label("customer_distinct", row.id, row.name);
  }
  if (ids.has("customer")) {
    for (const row of await db.customer.findMany({ where: { id: of("customer") }, select }))
      label("customer", row.id, row.name);
  }
  if (ids.has("customer_contact")) {
    for (const row of await db.customerContact.findMany({
      where: { id: of("customer_contact") },
      select,
    }))
      label("customer_contact", row.id, row.name);
  }
  if (ids.has("deal")) {
    for (const row of await db.deal.findMany({
      where: { id: of("deal") },
      select: { id: true, title: true },
    }))
      label("deal", row.id, row.title);
  }
  if (ids.has("work_hour")) {
    for (const row of await db.workHour.findMany({
      where: { id: of("work_hour") },
      select: {
        id: true,
        workDate: true,
        user: { select: { name: true, email: true } },
        deal: { select: { title: true } },
        category: { select: { name: true } },
      },
    }))
      label(
        "work_hour",
        row.id,
        [
          row.user.name ?? row.user.email,
          fromDbDate(row.workDate),
          row.deal?.title ?? row.category?.name,
        ].join(" / "),
      );
  }
  if (ids.has("work_category"))
    for (const row of await db.workCategory.findMany({
      where: { id: of("work_category") },
      select: { id: true, name: true },
    }))
      label("work_category", row.id, row.name);
  if (ids.has("hour_rate"))
    for (const row of await db.hourRate.findMany({
      where: { id: of("hour_rate") },
      select: { id: true, fromMonth: true },
    }))
      label("hour_rate", row.id, fromDbDate(row.fromMonth).slice(0, 7));
  if (ids.has("library"))
    for (const row of await db.libraryItem.findMany({
      where: { id: of("library"), purgedAt: null },
      select: { id: true, name: true },
    }))
      label("library", row.id, row.name);
  if (ids.has("contract"))
    for (const row of await db.contract.findMany({
      where: { id: of("contract") },
      select: { id: true, title: true },
    }))
      label("contract", row.id, row.title);
  if (ids.has("workflow_form"))
    for (const row of await db.workflowForm.findMany({
      where: { id: of("workflow_form") },
      select: { id: true, name: true },
    }))
      label("workflow_form", row.id, row.name);
  if (ids.has("workflow_request"))
    for (const row of await db.workflowRequest.findMany({
      where: { id: of("workflow_request") },
      select: { id: true, no: true },
    }))
      label("workflow_request", row.id, row.no === null ? "下書き" : "No. " + row.no);
  if (ids.has("deal_hours"))
    for (const row of await db.deal.findMany({
      where: { id: of("deal_hours") },
      select: { id: true, title: true },
    }))
      label("deal_hours", row.id, row.title);
  if (ids.has("deal_fee")) {
    for (const row of await db.deal.findMany({
      where: { id: of("deal_fee") },
      select: { id: true, title: true },
    }))
      label("deal_fee", row.id, row.title);
  }
  if (ids.has("deal_plan")) {
    for (const row of await db.deal.findMany({
      where: { id: of("deal_plan") },
      select: { id: true, title: true },
    }))
      label("deal_plan", row.id, row.title);
  }
  const dealTitle = { id: true, deal: { select: { title: true } } } as const;
  if (ids.has("deal_order")) {
    for (const row of await db.dealOrder.findMany({
      where: { id: of("deal_order") },
      select: dealTitle,
    }))
      label("deal_order", row.id, row.deal.title);
  }
  if (ids.has("deal_fee_result")) {
    for (const row of await db.dealFeeResult.findMany({
      where: { id: of("deal_fee_result") },
      select: dealTitle,
    }))
      label("deal_fee_result", row.id, row.deal.title);
  }
  if (ids.has("deal_item")) {
    for (const row of await db.dealItem.findMany({
      where: { id: of("deal_item") },
      select: dealTitle,
    }))
      label("deal_item", row.id, row.deal.title);
  }
  if (ids.has("deal_link")) {
    for (const row of await db.dealLink.findMany({
      where: { id: of("deal_link") },
      select: dealTitle,
    }))
      label("deal_link", row.id, row.deal.title);
  }
  if (ids.has("deal_stage")) {
    for (const row of await db.dealStage.findMany({ where: { id: of("deal_stage") }, select }))
      label("deal_stage", row.id, row.name);
  }
  if (ids.has("customer_record")) {
    for (const row of await db.customerRecord.findMany({
      where: { id: of("customer_record") },
      select: { id: true, customer: { select: { name: true } } },
    }))
      label("customer_record", row.id, row.customer.name);
  }
  if (ids.has("customer_task")) {
    for (const row of await db.customerTask.findMany({
      where: { id: of("customer_task") },
      select: { id: true, customer: { select: { name: true } } },
    }))
      label("customer_task", row.id, row.customer.name);
  }
  if (ids.has("customer_record_version")) {
    for (const row of await db.customerRecordVersion.findMany({
      where: { id: of("customer_record_version") },
      select: { id: true, record: { select: { customer: { select: { name: true } } } } },
    }))
      label("customer_record_version", row.id, row.record.customer.name);
  }
  if (ids.has("deal_stage_change")) {
    for (const row of await db.dealStageChange.findMany({
      where: { id: of("deal_stage_change") },
      select: { id: true, deal: { select: { title: true } } },
    }))
      label("deal_stage_change", row.id, row.deal.title);
  }
  if (ids.has("partner")) {
    for (const row of await db.partner.findMany({ where: { id: of("partner") }, select }))
      label("partner", row.id, row.name);
  }
  if (ids.has("document")) {
    const documents = await db.document.findMany({
      where: { id: of("document") },
      select: { id: true, kind: true, originalName: true },
    });
    for (const row of documents)
      label("document", row.id, row.originalName ?? DOCUMENT_KIND_LABELS[row.kind]);
  }
  if (ids.has("segment")) {
    for (const row of await db.segment.findMany({ where: { id: of("segment") }, select }))
      label("segment", row.id, row.name);
  }
  if (ids.has("memo_tag")) {
    for (const row of await db.memoTag.findMany({ where: { id: of("memo_tag") }, select }))
      label("memo_tag", row.id, row.name);
  }
  if (ids.has("wallet_transaction")) {
    const lines = await db.walletTransaction.findMany({
      where: { cancelledAt: null, id: of("wallet_transaction") },
      select: { id: true, txnDate: true, amount: true },
    });
    for (const line of lines) {
      const date = displayDate(fromDbDate(line.txnDate));
      label("wallet_transaction", line.id, `${date} ${formatStatementAmount(line.amount)}`);
    }
  }
  if (ids.has("entry_template")) {
    const templates = await db.entryTemplate.findMany({
      where: { id: of("entry_template") },
      select: { id: true, name: true },
    });
    for (const item of templates) label("entry_template", item.id, item.name);
  }
  if (ids.has("rule")) {
    const rules = await db.rule.findMany({
      where: { id: of("rule") },
      select: { id: true, name: true, match: true },
    });
    for (const rule of rules) label("rule", rule.id, ruleDisplayName(rule));
  }
  if (ids.has("payable")) {
    const documents = await db.document.findMany({
      where: { id: of("payable") },
      select: {
        id: true,
        note: true,
        originalName: true,
        partnerName: true,
        partner: { select: { name: true } },
      },
    });
    for (const row of documents) {
      const partnerName = row.partner?.name ?? row.partnerName;
      label("payable", row.id, payableAuditName({ ...row, partnerName }));
    }
  }
  if (ids.has("invoice")) {
    const invoices = await db.invoice.findMany({
      where: { id: of("invoice") },
      select: { id: true, docType: true, number: true },
    });
    for (const invoice of invoices) label("invoice", invoice.id, invoiceAuditName(invoice));
  }
  // 「定期請求 顧問料 架空デザイン」「領収書 RC-2026-0001」 (18 §14.6, §15.5).
  if (ids.has("recurring_invoice")) {
    const where = { id: of("recurring_invoice") };
    for (const row of await db.recurringInvoice.findMany({ where, select }))
      label("recurring_invoice", row.id, row.name);
  }
  if (ids.has("receipt")) {
    const receipts = await db.receipt.findMany({
      where: { id: of("receipt") },
      select: { id: true, number: true },
    });
    for (const receipt of receipts) label("receipt", receipt.id, receipt.number);
  }
  if (ids.has("calendar_item")) {
    const items = await db.calendarItem.findMany({
      where: { id: of("calendar_item") },
      select: { id: true, title: true, fiscalYear: { select: { no: true } } },
    });
    // 「第 1 期 法人税…の申告と納付」; a payroll payment has no fiscal year (22 §7.1).
    for (const item of items) {
      const year = item.fiscalYear ? `第 ${item.fiscalYear.no} 期 ` : "";
      label("calendar_item", item.id, `${year}${item.title}`);
    }
  }
  if (ids.has("fixed_asset")) {
    for (const row of await db.fixedAsset.findMany({ where: { id: of("fixed_asset") }, select }))
      label("fixed_asset", row.id, row.name);
  }
  // 「利用者 架空 太郎」, the email without a name (23 §4).
  if (ids.has("user")) {
    const users = await db.user.findMany({
      where: { id: of("user") },
      select: { id: true, email: true, name: true },
    });
    for (const user of users) label("user", user.id, user.name ?? user.email);
  }
  if (ids.has("integration")) {
    for (const row of await db.integration.findMany({ where: { id: of("integration") }, select }))
      label("integration", row.id, row.name);
  }
  if (ids.has("personal_data")) {
    const where = { id: of("personal_data") };
    const [employees, partners] = await Promise.all([
      db.employee.findMany({ where, select }),
      db.partner.findMany({ where, select }),
    ]);
    for (const person of [...employees, ...partners])
      label("personal_data", person.id, person.name);
  }
  // 「立替精算 2026/11/05 タクシー代」 (23 §5.2).
  if (ids.has("card_receipt")) {
    const receipts = await db.cardReceipt.findMany({
      where: { id: of("card_receipt") },
      select: { id: true, spentOn: true, description: true },
    });
    for (const row of receipts)
      label("card_receipt", row.id, `${row.spentOn.toISOString().slice(0, 10)} ${row.description}`);
  }
  if (ids.has("expense_claim")) {
    const claims = await db.expenseClaim.findMany({
      where: { id: of("expense_claim") },
      select: { id: true, spentOn: true, description: true },
    });
    for (const claim of claims) {
      const date = displayDate(fromDbDate(claim.spentOn));
      label("expense_claim", claim.id, `${date} ${claim.description}`);
    }
  }
  if (ids.has("recurring_item")) {
    const where = { id: of("recurring_item") };
    for (const row of await db.recurringItem.findMany({ where, select }))
      label("recurring_item", row.id, row.name);
  }
  return names;
}

/** The audit log, newest first, `pageSize` (50) per page (11 §8). Read only. */
export async function listAuditLog(
  db: Db,
  filters: AuditLogFilters,
  page = 1,
  options: { pageSize?: number } = {},
): Promise<AuditLogPage> {
  const pageSize = options.pageSize ?? AUDIT_PAGE_SIZE;
  const where = await auditWhere(db, filters);
  const total = await db.auditLog.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, Math.trunc(page)), pageCount);
  const rows = await db.auditLog.findMany({
    where,
    orderBy: [{ at: "desc" }, { id: "desc" }],
    skip: (current - 1) * pageSize,
    take: pageSize,
  });
  return { rows: await toAuditRows(db, rows), total, page: current, pageSize, pageCount };
}

async function toAuditRows(
  db: Db,
  rows: readonly Prisma.AuditLogGetPayload<object>[],
): Promise<AuditLogRow[]> {
  const targets = await describeAuditTargets(db, rows);
  return rows.map((row) => ({
    ...row,
    ...(row.entity === "payroll_year_end_declaration"
      ? {
          before: redactYearEndAuditPayload(row.before),
          after: redactYearEndAuditPayload(row.after),
        }
      : {}),
    target: row.entityId
      ? (targets.get(key(row.entity, row.entityId)) ?? null)
      : row.entity === "standard_data" || row.entity === "document"
        ? AUDIT_ENTITY_LABELS[row.entity]
        : null,
    journalEntryId: row.entity === "journal_entry" ? row.entityId : null,
  }));
}

export async function listAuditActors(db: Db): Promise<string[]> {
  const rows = await db.auditLog.groupBy({ by: ["actor"], orderBy: { actor: "asc" } });
  return rows.map(({ actor }) => actor);
}

export async function exportAuditLog(
  db: Db,
  filters: AuditLogFilters,
  actor: string,
): Promise<AuditLogRow[]> {
  const rows = await db.auditLog.findMany({
    where: await auditWhere(db, filters),
    orderBy: [{ at: "desc" }, { id: "desc" }],
  });
  const visible = await toAuditRows(db, rows);
  const { q, ...recordedFilters } = filters;
  await appendAuditLog(db, {
    actor,
    action: "audit_log.export",
    entity: "export",
    after: { count: visible.length, filters: recordedFilters, keywordUsed: Boolean(q) },
  });
  return visible;
}

/** Rows of the audit log (the settings index shows it). */
export async function countAuditLog(db: Db): Promise<number> {
  return db.auditLog.count();
}
