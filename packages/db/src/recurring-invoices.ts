/**
 * 定期請求 (18-invoicing §14): the template of an invoice with the rule of its due dates, the due
 * dates that have no invoice yet (やること and `/invoices/recurring/due`), the drafts made from them,
 * and 自動処理 (§14.4), which the morning job runs.
 *
 * Nothing is stored about a month being 作成済み (derive, don't sync, 00 §5): it is the invoice that
 * carries the recurring invoice and the month of its due date (`recurringInvoiceId`,
 * `recurringMonth`), whatever its state; a partial unique index keeps one invoice per month. Every
 * write runs in one transaction that first locks the recurring invoice's row, and appends to the
 * audit log (`recurring_invoice.*`; a draft is `invoice.create`).
 */
import {
  addDays,
  computeInvoiceTotals,
  dateParts,
  describeRecurringInvoiceDueRule,
  describeRecurringInvoiceSchedule,
  expandTargetMonth,
  formatQuantity,
  invoiceMonthLabel,
  invoiceNumberLabel,
  invoiceRateLabel,
  isLastDayOfMonth,
  isRecurringMonth,
  LedgerValidationError,
  lineAmount,
  nextRecurringInvoiceDates,
  parseQuantity,
  parseUnitPrice,
  type UnitPrice,
  type InvoiceRounding,
  recurringInvoiceDateInMonth,
  recurringInvoiceDates,
  recurringInvoiceDueDate,
  recurringInvoiceTargetOffsetLabel,
  recurringMonth,
  REDUCED_TAX_CATEGORY_CODES,
  taxCategoryCodeOn,
  type CalendarDate,
  type InvoiceStatus,
  type InvoiceTotals,
  type Money,
  type RecurringInvoiceFrequency,
  type RecurringInvoiceSchedule,
  type RecurringMonth,
  type SalesTaxCategoryCode,
  type TaxRateRule,
} from "@niho-finance/ledger";
import type { Prisma, RecurringInvoice, RecurringInvoiceRun, InvoiceAutomation } from "./prisma";
import { ZodError } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { CARD_LINK_ERROR } from "./invoice-card-links";
import { formPaymentMethods, resolveInvoicePaymentMethods } from "./invoice-payment-settings";
import { enabledFeatures, featureColumns } from "./company-features";
import { fromDbDate, fromDbDateOrNull, todayInJapan, toDbDate } from "./dates";
import { loadTaxRules } from "./entries";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import {
  insertInvoiceDraft,
  issueInvoice,
  lockInvoice,
  issueDateProblem,
  fiscalYearOn,
  json,
  loadInvoiceFormOptions,
  loadBillingSettings,
  requireInvoicePartner,
  resolveRevenueAccount,
  resolveSegment,
  stableJson,
  type InvoiceFormOptions,
  type InvoiceHistoryRow,
  type InvoiceRateRow,
  type InvoiceRecord,
  type InvoiceRef,
} from "./invoices";
import { getDocumentApprovalTypes, submitDocumentIssueRequest } from "./document-issue-approvals";
import type { ActorOptions } from "./journal";
import { RECURRING_DUE_DAYS } from "./recurring-post";
import {
  INVOICE_TEXT_MAX,
  invoiceMailSchema,
  recurringInvoiceDraftSchema,
  recurringInvoiceDraftsSchema,
  invoicePaymentMethodsSchema,
  recurringInvoiceSchema,
  type ParsedRecurringInvoice,
  type RecurringInvoiceDraftInput,
  type RecurringInvoiceDraftsInput,
  type RecurringInvoiceInput,
} from "./schemas/invoicing";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

/** How many due dates the form and the detail show ahead (「次回 3 回の予定日」). */
export const RECURRING_INVOICE_NEXT_DATES = 3;

const NOT_FOUND = "定期請求が見つかりません。画面を読み込み直してください";
const PAUSED = "この定期請求は停止しています";
const NOT_DUE = "この月は予定日ではありません";

// ---------------------------------------------------------------------------
// The template
// ---------------------------------------------------------------------------

/** A line of the template as stored in `lines` (18 §3.3 without the date and the amount). */
export interface StoredRecurringInvoiceLine {
  name: string;
  /** `formatQuantity`: `"1.5"`. */
  quantity: string;
  unit: string | null;
  unitPrice: string;
  taxCategoryCode: string;
}

function readLines(value: Prisma.JsonValue): StoredRecurringInvoiceLine[] {
  return Array.isArray(value) ? (value as unknown as StoredRecurringInvoiceLine[]) : [];
}

/** When a row's drafts are due (18 §14.1). */
export function recurringInvoiceScheduleOf(
  row: Pick<RecurringInvoice, "frequency" | "issueDay" | "startDate" | "endDate">,
): RecurringInvoiceSchedule {
  return {
    frequency: row.frequency,
    issueDay: row.issueDay,
    startDate: fromDbDate(row.startDate),
    endDate: fromDbDateOrNull(row.endDate),
  };
}

function quantityOf(line: StoredRecurringInvoiceLine): bigint {
  return parseQuantity(line.quantity) ?? 0n;
}

/** The lines a draft of the date gets: 8% and 1% are read from the last save to it (18 §14.4). */
function linesOn(
  row: Pick<RecurringInvoice, "lines" | "savedOn">,
  date: CalendarDate,
): StoredRecurringInvoiceLine[] {
  const origin = fromDbDate(row.savedOn);
  return readLines(row.lines).map((line) => ({
    ...line,
    taxCategoryCode: taxCategoryCodeOn(line.taxCategoryCode, { date, origin }),
  }));
}

/** A draft of the date would change 8% or 1% of the template: a person looks at it first. */
function changesFoodRate(row: RecurringInvoice, date: CalendarDate): boolean {
  const saved = readLines(row.lines);
  return linesOn(row, date).some(
    (line, index) => line.taxCategoryCode !== saved[index]?.taxCategoryCode,
  );
}

/** The totals of the template on a date's tax rules; `null` when a category has no rule then. */
export function totalsOn(
  row: Pick<RecurringInvoice, "lines" | "savedOn" | "pricesIncludeTax">,
  date: CalendarDate,
  rules: readonly TaxRateRule[],
  rounding: InvoiceRounding,
): InvoiceTotals | null {
  try {
    return computeInvoiceTotals(
      linesOn(row, date).map((line) => ({
        quantity: quantityOf(line),
        unitPrice: parseUnitPrice(line.unitPrice)!,
        taxCategoryCode: line.taxCategoryCode,
      })),
      { pricesIncludeTax: row.pricesIncludeTax, issueDate: date, taxRules: rules, rounding },
    );
  } catch (error) {
    if (error instanceof LedgerValidationError) return null;
    throw error;
  }
}

/** The totals as the screens show them (per tax category with its name). */
export interface RecurringInvoiceTotals {
  rates: InvoiceRateRow[];
  amountExclusive: Money;
  taxTotal: Money;
  /** 税込の合計 */
  total: Money;
}

function totalsView(totals: InvoiceTotals | null): RecurringInvoiceTotals | null {
  if (!totals) return null;
  return {
    rates: totals.rates.map((rate) => ({ ...rate, label: invoiceRateLabel(rate) })),
    amountExclusive: totals.amountExclusive,
    taxTotal: totals.taxTotal,
    total: totals.total,
  };
}

/** The next due date after `today`, or `null` when the schedule has ended. */
function nextDateOf(row: RecurringInvoice, today: CalendarDate): CalendarDate | null {
  return (
    nextRecurringInvoiceDates(recurringInvoiceScheduleOf(row), { after: today, count: 1 })[0] ??
    null
  );
}

// ---------------------------------------------------------------------------
// 作成済み and the due dates (18 §14.2)
// ---------------------------------------------------------------------------

/** An invoice made from a recurring invoice. */
interface MadeInvoice {
  id: string;
  number: string;
  status: InvoiceStatus;
  issuedAt: Date | null;
  issueDate: Date;
  total: Money;
  recurringMonth: string | null;
  taxByRate: Prisma.JsonValue;
  revenueDate: Date | null;
  dueDate: Date | null;
}

/** The invoices made from the recurring invoices, by recurring invoice and month. */
export async function madeInvoicesOf(
  db: Db,
  recurringInvoiceIds: readonly string[],
): Promise<Map<string, Map<string, MadeInvoice>>> {
  const made = new Map<string, Map<string, MadeInvoice>>();
  if (recurringInvoiceIds.length === 0) return made;
  const rows = await db.invoice.findMany({
    where: { recurringInvoiceId: { in: [...new Set(recurringInvoiceIds)] } },
    select: {
      id: true,
      number: true,
      status: true,
      issuedAt: true,
      issueDate: true,
      total: true,
      recurringInvoiceId: true,
      recurringMonth: true,
      taxByRate: true,
      revenueDate: true,
      dueDate: true,
    },
  });
  for (const row of rows) {
    if (!row.recurringInvoiceId || !row.recurringMonth) continue;
    const months = made.get(row.recurringInvoiceId) ?? new Map<string, MadeInvoice>();
    months.set(row.recurringMonth, row);
    made.set(row.recurringInvoiceId, months);
  }
  return made;
}

/** 「INV-2026-0001」「下書き」「破棄した下書き」「INV-2026-0001（無効）」: the invoice of a month. */
function madeLabel(invoice: Pick<MadeInvoice, "number" | "status" | "issuedAt">): string {
  if (invoice.status === "void") {
    return invoice.issuedAt === null ? "破棄した下書き" : `${invoice.number}（無効）`;
  }
  return invoiceNumberLabel(invoice.number);
}

/** A due date the job has not handled within this many days is left to a person (18 §14.4). */
const AUTOMATION_DAYS = 7;

/** Whether 自動処理 handles the due date: on or after the day it was set, and not too old. */
function automaticOn(row: RecurringInvoice, date: CalendarDate, today: CalendarDate): boolean {
  return (
    row.automationFrom !== null &&
    date >= fromDbDate(row.automationFrom) &&
    date >= addDays(today, -AUTOMATION_DAYS)
  );
}

/** 使う機能 › 請求書・見積書: while it is off, 自動処理 stops and every due date is left to a person. */
async function invoicingOn(db: Db): Promise<boolean> {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: featureColumns,
  });
  return enabledFeatures(company).invoicing;
}

/** The due dates in the window `today − 92 < d ≤ today` (21 §10.2's window, 18 §14.2). */
function dueDatesOf(row: RecurringInvoice, today: CalendarDate): CalendarDate[] {
  return recurringInvoiceDates(recurringInvoiceScheduleOf(row), {
    after: addDays(today, -RECURRING_DUE_DAYS),
    through: today,
  });
}

/** A due date without an invoice: a row of `/invoices/recurring/due` (18 §14.5). */
export interface RecurringInvoiceDueRow {
  /** `<recurring invoice>:<YYYY-MM>` (React keys). */
  key: string;
  recurringInvoiceId: string;
  name: string;
  partnerId: string;
  partnerName: string;
  /** 予定日 = the draft's issue date. */
  date: CalendarDate;
  month: RecurringMonth;
  /** 件名 with the target month written in. */
  title: string | null;
  /** 税込の合計 on the date's tax rules (`null` when a category has no rule then). */
  total: Money | null;
  /** Why 自動処理 could not make the draft (`null` when it did not try). */
  reason: string | null;
}

const dueInclude = { partner: { select: { name: true, invoiceRounding: true } } } as const;

/**
 * The due dates of the rows whose month has no invoice yet, in the order of the rows. A date that
 * 自動処理 handles is left out until the draft could not be made.
 */
async function dueWithoutInvoice<T extends RecurringInvoice>(
  db: Db,
  rows: readonly T[],
  today: CalendarDate,
): Promise<{ row: T; date: CalendarDate; month: RecurringMonth; reason: string | null }[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [automatic, made, refused] = await Promise.all([
    invoicingOn(db),
    madeInvoicesOf(db, ids),
    db.recurringInvoiceRun.findMany({
      where: { recurringInvoiceId: { in: ids }, stage: "pending", reason: { not: null } },
      select: { recurringInvoiceId: true, date: true, reason: true },
    }),
  ]);
  const reasons = new Map(
    refused.map((run) => [`${run.recurringInvoiceId}:${fromDbDate(run.date)}`, run.reason]),
  );
  return rows.flatMap((row) =>
    dueDatesOf(row, today)
      .map((date) => ({
        row,
        date,
        month: recurringMonth(date),
        reason: reasons.get(`${row.id}:${date}`) ?? null,
      }))
      .filter(
        (item) =>
          !made.get(row.id)?.has(item.month) &&
          (item.reason !== null || !automatic || !automaticOn(row, item.date, today)),
      ),
  );
}

async function loadDue(db: Db, today: CalendarDate): Promise<RecurringInvoiceDueRow[]> {
  const rows = await db.recurringInvoice.findMany({
    where: { isActive: true },
    include: dueInclude,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  if (rows.length === 0) return [];
  const [rules, billing] = await Promise.all([loadTaxRules(db), loadBillingSettings(db)]);
  const due = (await dueWithoutInvoice(db, rows, today)).map(
    ({ row, date, month, reason }): RecurringInvoiceDueRow => ({
      key: `${row.id}:${month}`,
      recurringInvoiceId: row.id,
      name: row.name,
      partnerId: row.partnerId,
      partnerName: row.partner.name,
      date,
      month,
      title: row.title === null ? null : expandTargetMonth(row.title, date, row.targetMonthOffset),
      total:
        totalsOn(row, date, rules, row.partner.invoiceRounding ?? billing.invoiceRounding)?.total ??
        null,
      reason,
    }),
  );
  due.sort(
    (a, b) =>
      (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.recurringInvoiceId < b.recurringInvoiceId ? -1 : 1),
  );
  return due;
}

/**
 * The due dates without an invoice (18 §14.2): of the active recurring invoices, dated
 * `today − 92 < date ≤ today` between the start and the end date, whose month has no invoice (a
 * discarded draft and a void invoice count). Oldest first, then by name.
 */
export async function listDueRecurringInvoices(
  db: Db,
  options: { today: CalendarDate },
): Promise<RecurringInvoiceDueRow[]> {
  return loadDue(db, options.today);
}

/** 定期請求の下書きを作る n 件 (18 §14.4): the rows of `listDueRecurringInvoices`, counted. */
export async function countDueRecurringInvoices(
  db: Db,
  options: { today: CalendarDate },
): Promise<number> {
  const rows = await db.recurringInvoice.findMany({ where: { isActive: true } });
  return (await dueWithoutInvoice(db, rows, options.today)).length;
}

// ---------------------------------------------------------------------------
// Reads: the list and the detail (18 §14.5)
// ---------------------------------------------------------------------------

export interface RecurringInvoiceListRow {
  automation: InvoiceAutomation;
  id: string;
  name: string;
  title: string | null;
  startDate: CalendarDate;
  partnerId: string;
  partnerName: string;
  partnerIsActive: boolean;
  frequency: RecurringInvoiceFrequency;
  /** 「毎月 25 日」「隔月 末日」「毎年 3 月 31 日」 */
  scheduleLabel: string;
  /** 税込の合計 on the next due date's tax rules (today's when it has ended). */
  total: Money | null;
  /** 次回の予定日: the first one after today; `null` once it has ended. */
  nextDate: CalendarDate | null;
  /** Due dates without an invoice (0 while paused). */
  dueCount: number;
  isActive: boolean;
}

export interface RecurringInvoiceList {
  /** Active ones first, then by name. */
  rows: RecurringInvoiceListRow[];
  /** 有効 n 件 */
  activeCount: number;
  /** 下書きを作る n 件 */
  dueCount: number;
  /** 「次回 2026/11/25 <名前>」 of the active ones (`/invoices`, 18 §14.5). */
  next: { id: string; name: string; date: CalendarDate } | null;
}

/** 定期請求の一覧 and the line of 請求の一覧 (18 §14.5). */
export async function listRecurringInvoices(
  db: Db,
  options: { today: CalendarDate },
): Promise<RecurringInvoiceList> {
  const { today } = options;
  const rows = await db.recurringInvoice.findMany({
    include: { partner: { select: { name: true, isActive: true, invoiceRounding: true } } },
    orderBy: [{ isActive: "desc" }, { name: "asc" }, { id: "asc" }],
  });
  const active = rows.filter((row) => row.isActive);
  const due = await dueWithoutInvoice(db, active, today);
  const [rules, billing] = await Promise.all([loadTaxRules(db), loadBillingSettings(db)]);
  let next: RecurringInvoiceList["next"] = null;
  const listed = rows.map((row): RecurringInvoiceListRow => {
    const nextDate = nextDateOf(row, today);
    if (row.isActive && nextDate !== null && (next === null || nextDate < next.date)) {
      next = { id: row.id, name: row.name, date: nextDate };
    }
    return {
      id: row.id,
      name: row.name,
      title: row.title,
      startDate: fromDbDate(row.startDate),
      partnerId: row.partnerId,
      partnerName: row.partner.name,
      partnerIsActive: row.partner.isActive,
      automation: row.automation,
      frequency: row.frequency,
      scheduleLabel: describeRecurringInvoiceSchedule(recurringInvoiceScheduleOf(row)),
      total:
        totalsOn(
          row,
          nextDate ?? today,
          rules,
          row.partner.invoiceRounding ?? billing.invoiceRounding,
        )?.total ?? null,
      nextDate,
      dueCount: due.filter((item) => item.row.id === row.id).length,
      isActive: row.isActive,
    };
  });
  return { rows: listed, activeCount: active.length, dueCount: due.length, next };
}

/** A line of the template with its amount (the amount is never stored). */
export interface RecurringInvoiceLineView {
  name: string;
  /** As text (`"1.5"`). */
  quantity: string;
  unit: string | null;
  unitPrice: UnitPrice;
  /** On `totalsDate`, as `totals`. */
  taxCategoryCode: string;
  /** 軽減税率 (※). */
  reduced: boolean;
  amount: Money;
}

/** An invoice made from the recurring invoice (作成した請求書, 18 §14.5). */
export interface RecurringInvoiceMadeRow extends InvoiceRef {
  month: RecurringMonth;
  /** 「2026年11月」 */
  monthLabel: string;
  issueDate: CalendarDate;
  total: Money;
}

export interface RecurringInvoiceDetail {
  automation: InvoiceAutomation;
  id: string;
  name: string;
  isActive: boolean;
  partner: { id: string; name: string; address: string | null; isActive: boolean };
  /** As written, with `{対象月}`. */
  title: string | null;
  /** 件名 with the target month of the next due date (the form's 見本). */
  titlePreview: string | null;
  lines: RecurringInvoiceLineView[];
  pricesIncludeTax: boolean;
  note: string | null;
  revenueAccount: { id: string; code: string; name: string } | null;
  segment: { id: string; code: string; name: string } | null;
  frequency: RecurringInvoiceFrequency;
  issueDay: number;
  targetMonthOffset: number;
  dueMonths: number;
  dueDay: number;
  startDate: CalendarDate;
  endDate: CalendarDate | null;
  /** 「毎月 25 日」 */
  scheduleLabel: string;
  /** 「翌月末」 */
  dueRuleLabel: string;
  /** 「当月分」 */
  targetMonthLabel: string;
  /** On the tax rules of `totalsDate`; `null` when a category has no rule then. */
  totals: RecurringInvoiceTotals | null;
  /** The next due date, or today once the schedule has ended. */
  totalsDate: CalendarDate;
  /** 次回 3 回の予定日 */
  nextDates: CalendarDate[];
  /** Due dates without an invoice (empty while paused). */
  due: { date: CalendarDate; month: RecurringMonth }[];
  /** 作成した請求書, the newest month first. */
  invoices: RecurringInvoiceMadeRow[];
  createdAt: Date;
  updatedAt: Date;
}

/** One recurring invoice with everything its detail draws (18 §14.5); `null` when not found. */
export async function getRecurringInvoiceDetail(
  db: Db,
  id: string,
  options: { today: CalendarDate },
): Promise<RecurringInvoiceDetail | null> {
  const row = await db.recurringInvoice.findUnique({
    where: { id },
    include: {
      partner: {
        select: { id: true, name: true, address: true, isActive: true, invoiceRounding: true },
      },
      revenueAccount: { select: { id: true, code: true, name: true } },
      segment: { select: { id: true, code: true, name: true } },
      invoices: {
        select: {
          id: true,
          docType: true,
          number: true,
          status: true,
          issueDate: true,
          total: true,
          recurringMonth: true,
        },
      },
    },
  });
  if (!row) return null;
  const { today } = options;
  const schedule = recurringInvoiceScheduleOf(row);
  const nextDates = nextRecurringInvoiceDates(schedule, {
    after: today,
    count: RECURRING_INVOICE_NEXT_DATES,
  });
  const totalsDate = nextDates[0] ?? today;
  const rounding = row.partner.invoiceRounding ?? (await loadBillingSettings(db)).invoiceRounding;
  const totals = totalsOn(row, totalsDate, await loadTaxRules(db), rounding);
  const lines = linesOn(row, totalsDate).map((line, index): RecurringInvoiceLineView => {
    const quantity = quantityOf(line);
    const unitPrice = parseUnitPrice(line.unitPrice)!;
    return {
      name: line.name,
      quantity: line.quantity,
      unit: line.unit,
      unitPrice,
      taxCategoryCode: line.taxCategoryCode,
      reduced: (REDUCED_TAX_CATEGORY_CODES as readonly string[]).includes(line.taxCategoryCode),
      amount: totals?.lineAmounts[index] ?? lineAmount(quantity, unitPrice, rounding),
    };
  });
  const due = row.isActive
    ? (await dueWithoutInvoice(db, [row], today)).map(({ date, month }) => ({ date, month }))
    : [];
  const invoices = row.invoices
    .flatMap((invoice): RecurringInvoiceMadeRow[] => {
      const month = invoice.recurringMonth;
      if (!isRecurringMonth(month)) return [];
      return [
        {
          id: invoice.id,
          docType: invoice.docType,
          number: invoice.number,
          status: invoice.status,
          month,
          monthLabel: invoiceMonthLabel(month),
          issueDate: fromDbDate(invoice.issueDate),
          total: invoice.total,
        },
      ];
    })
    .sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
  return {
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    automation: row.automation,
    partner: row.partner,
    title: row.title,
    titlePreview:
      row.title === null ? null : expandTargetMonth(row.title, totalsDate, row.targetMonthOffset),
    lines,
    pricesIncludeTax: row.pricesIncludeTax,
    note: row.note,
    revenueAccount: row.revenueAccount,
    segment: row.segment,
    frequency: row.frequency,
    issueDay: row.issueDay,
    targetMonthOffset: row.targetMonthOffset,
    dueMonths: row.dueMonths,
    dueDay: row.dueDay,
    startDate: schedule.startDate,
    endDate: schedule.endDate,
    scheduleLabel: describeRecurringInvoiceSchedule(schedule),
    dueRuleLabel: describeRecurringInvoiceDueRule(row),
    targetMonthLabel: recurringInvoiceTargetOffsetLabel(row.targetMonthOffset),
    totals: totalsView(totals),
    totalsDate,
    nextDates,
    due,
    invoices,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The audit log of the recurring invoice (`entity = recurring_invoice`), oldest first. */
export async function loadRecurringInvoiceHistory(
  db: Db,
  id: string,
): Promise<InvoiceHistoryRow[]> {
  const rows = await db.auditLog.findMany({
    where: { entity: "recurring_invoice", entityId: id },
    orderBy: [{ at: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    entity: row.entity,
    at: row.at,
    actor: row.actor,
    action: row.action,
    before: row.before,
    after: row.after,
    reason: row.reason,
  }));
}

// ---------------------------------------------------------------------------
// Reads: the form (18 §14.5)
// ---------------------------------------------------------------------------

/** A line of the form, as text. */
export interface RecurringInvoiceLineFormValues {
  name: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  taxCategoryCode: string;
}

/** The values of the new / edit form (strings, as the form holds them). */
export interface RecurringInvoiceFormValues {
  paymentMethods?: ParsedRecurringInvoice["paymentMethods"];
  automation: InvoiceAutomation;
  name: string;
  partnerId: string;
  title: string;
  pricesIncludeTax: boolean;
  note: string;
  revenueAccountId: string;
  segmentId: string;
  lines: RecurringInvoiceLineFormValues[];
  frequency: RecurringInvoiceFrequency;
  issueDay: string;
  /** `"-1"` / `"0"` / `"1"` */
  targetMonthOffset: string;
  dueMonths: string;
  dueDay: string;
  startDate: string;
  endDate: string;
}

export interface RecurringInvoiceForm {
  approvalRequired: boolean;
  /** The choices of the invoice form (partners, revenue accounts, segments, tax categories …). */
  options: InvoiceFormOptions;
  values: RecurringInvoiceFormValues;
  /** The invoice of `from` the template was taken from. */
  source: InvoiceRef | null;
  /** Why `from` cannot be a template; the values are then the defaults. */
  sourceProblem: string | null;
  /** The recurring invoice being edited. */
  recurringInvoice: { id: string; name: string; isActive: boolean } | null;
}

/** The day of a rule: 31 for the last day of the month (末日). */
function ruleDay(date: CalendarDate): number {
  return isLastDayOfMonth(date) ? 31 : dateParts(date).day;
}

function monthsBetween(from: CalendarDate, to: CalendarDate): number {
  const a = dateParts(from);
  const b = dateParts(to);
  return (b.year - a.year) * 12 + (b.month - a.month);
}

function defaultValues(today: CalendarDate): RecurringInvoiceFormValues {
  return {
    name: "",
    partnerId: "",
    title: "",
    pricesIncludeTax: false,
    note: "",
    revenueAccountId: "",
    segmentId: "",
    lines: [{ name: "", quantity: "1", unit: "", unitPrice: "", taxCategoryCode: "sales_10" }],
    automation: "none",
    frequency: "monthly",
    issueDay: "31",
    targetMonthOffset: "0",
    dueMonths: "1",
    dueDay: "31",
    startDate: today,
    endDate: "",
  };
}

function valuesOfRow(row: RecurringInvoice): RecurringInvoiceFormValues {
  return {
    name: row.name,
    partnerId: row.partnerId,
    title: row.title ?? "",
    paymentMethods: row.paymentMethods.length
      ? invoicePaymentMethodsSchema.parse(row.paymentMethods)
      : undefined,
    pricesIncludeTax: row.pricesIncludeTax,
    note: row.note ?? "",
    revenueAccountId: row.revenueAccountId ?? "",
    segmentId: row.segmentId ?? "",
    lines: readLines(row.lines).map((line) => ({
      name: line.name,
      quantity: line.quantity,
      unit: line.unit ?? "",
      unitPrice: line.unitPrice,
      taxCategoryCode: line.taxCategoryCode,
    })),
    automation: row.automation,
    frequency: row.frequency,
    issueDay: String(row.issueDay),
    targetMonthOffset: String(row.targetMonthOffset),
    dueMonths: String(row.dueMonths),
    dueDay: String(row.dueDay),
    startDate: fromDbDate(row.startDate),
    endDate: fromDbDateOrNull(row.endDate) ?? "",
  };
}

/**
 * The new / edit form of a recurring invoice (18 §14.5): the invoice form's choices and the initial
 * values: the recurring invoice's (`id`, edit), an invoice's body (`from`: its partner, title,
 * lines, prices, account, segment and note; its issue day and the due rule of its dates), or the
 * defaults (毎月 末日, 当月分, 翌月末, from today). `null` when `id` is not found.
 */
export async function loadRecurringInvoiceFormOptions(
  db: Db,
  options: { today: CalendarDate; id?: string | null; from?: string | null },
): Promise<RecurringInvoiceForm | null> {
  let values = defaultValues(options.today);
  let source: InvoiceRef | null = null;
  let sourceProblem: string | null = null;
  let recurringInvoice: RecurringInvoiceForm["recurringInvoice"] = null;

  if (options.id) {
    const row = await db.recurringInvoice.findUnique({ where: { id: options.id } });
    if (!row) return null;
    // Edited today, it starts from what the saved lines mean today.
    values = valuesOfRow({ ...row, lines: linesOn(row, options.today) as unknown as object[] });
    recurringInvoice = { id: row.id, name: row.name, isActive: row.isActive };
  } else if (options.from) {
    const invoice = await db.invoice.findUnique({
      where: { id: options.from },
      include: { partner: { select: { name: true } }, cardLink: { select: { skippedAt: true } } },
    });
    if (!invoice) {
      sourceProblem = "雛形にする請求書が見つかりません。画面を読み込み直してください";
    } else if (invoice.docType !== "invoice" || invoice.advance) {
      sourceProblem = "定期請求の雛形にできるのは請求書だけです";
    } else {
      source = {
        id: invoice.id,
        docType: invoice.docType,
        number: invoice.number,
        status: invoice.status,
      };
      const issueDate = fromDbDate(invoice.issueDate);
      const dueDate = fromDbDateOrNull(invoice.dueDate);
      const dueMonths = dueDate ? monthsBetween(issueDate, dueDate) : -1;
      const keepsDueRule = dueDate !== null && dueMonths >= 0 && dueMonths <= 3;
      const lines = Array.isArray(invoice.lines)
        ? (invoice.lines as unknown as (StoredRecurringInvoiceLine & {
            date?: CalendarDate | null;
          })[])
        : [];
      values = {
        ...values,
        name: [invoice.title, invoice.partner.name]
          .filter((part): part is string => Boolean(part))
          .join(" ")
          .slice(0, 60),
        partnerId: invoice.partnerId,
        title: invoice.title ?? "",
        paymentMethods: formPaymentMethods(invoice),
        pricesIncludeTax: invoice.pricesIncludeTax,
        note: invoice.note ?? "",
        revenueAccountId: invoice.revenueAccountId ?? "",
        segmentId: invoice.segmentId ?? "",
        lines: lines.map((line) => ({
          name: line.name,
          quantity: line.quantity,
          unit: line.unit ?? "",
          unitPrice: line.unitPrice,
          taxCategoryCode: taxCategoryCodeOn(line.taxCategoryCode, {
            date: options.today,
            origin: line.date || fromDbDateOrNull(invoice.revenueDate) || issueDate,
          }),
        })),
        issueDay: String(ruleDay(issueDate)),
        dueMonths: keepsDueRule ? String(dueMonths) : values.dueMonths,
        dueDay: keepsDueRule && dueDate ? String(ruleDay(dueDate)) : values.dueDay,
      };
    }
  }
  const includeIds = [values.partnerId, values.revenueAccountId, values.segmentId].filter(
    (value) => value !== "",
  );
  return {
    approvalRequired: (await getDocumentApprovalTypes(db)).includes("invoice"),
    options: await loadInvoiceFormOptions(db, { includeIds }),
    values,
    source,
    sourceProblem,
    recurringInvoice,
  };
}

// ---------------------------------------------------------------------------
// Writes: the template (18 §14.1, §14.6)
// ---------------------------------------------------------------------------

/** What a recurring invoice's writes return. */
export interface RecurringInvoiceRecord {
  id: string;
  name: string;
  partnerId: string;
  isActive: boolean;
  startDate: CalendarDate;
  endDate: CalendarDate | null;
  updatedAt: Date;
}

function toRecord(row: RecurringInvoice): RecurringInvoiceRecord {
  return {
    id: row.id,
    name: row.name,
    partnerId: row.partnerId,
    isActive: row.isActive,
    startDate: fromDbDate(row.startDate),
    endDate: fromDbDateOrNull(row.endDate),
    updatedAt: row.updatedAt,
  };
}

/**
 * The columns of a template: the partner (active), the revenue account and the segment when chosen
 * (empty = the defaults when a draft is made), and the lines, whose tax categories must have a rule
 * on the first due date (or the start date).
 */
type AutomationOptions = ActorOptions & {
  today?: CalendarDate;
  senderReady?: boolean;
  confirmedEmail?: string;
};

async function templateColumns(tx: Tx, data: ParsedRecurringInvoice, options: AutomationOptions) {
  const partner = await requireInvoicePartner(tx, data.partnerId);
  if (data.automation === "send") {
    if (!options.senderReady)
      throw new SettingsError("差出の設定を確認してください", { field: "automation" });
    if (!invoiceMailSchema.shape.to.safeParse(partner.email).success || !partner.email)
      throw new SettingsError("取引先にメールアドレスを設定してください", { field: "automation" });
    if (options.confirmedEmail !== undefined && options.confirmedEmail !== partner.email)
      throw new SettingsError("宛先が変わりました。画面を読み込み直してください", {
        field: "automation",
      });
  }
  if (data.revenueAccountId) await resolveRevenueAccount(tx, data.revenueAccountId, null);
  if (data.segmentId) await resolveSegment(tx, data.segmentId, []);
  const schedule: RecurringInvoiceSchedule = {
    frequency: data.frequency,
    issueDay: data.issueDay,
    startDate: data.startDate,
    endDate: data.endDate,
  };
  const firstDate =
    nextRecurringInvoiceDates(schedule, { after: addDays(data.startDate, -1), count: 1 })[0] ??
    data.startDate;
  const origin = options.today ?? todayInJapan();
  // Throws naming the line (`lines.<n>.taxCategoryCode`) for a category without a rule.
  computeInvoiceTotals(
    data.lines.map((line) => ({
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      taxCategoryCode: taxCategoryCodeOn(line.taxCategoryCode, { date: firstDate, origin }),
    })),
    {
      pricesIncludeTax: data.pricesIncludeTax,
      issueDate: firstDate,
      rounding: partner.invoiceRounding ?? (await loadBillingSettings(tx)).invoiceRounding,
      taxRules: await loadTaxRules(tx),
    },
  );
  const lines: StoredRecurringInvoiceLine[] = data.lines.map((line) => ({
    name: line.name,
    quantity: formatQuantity(line.quantity),
    unit: line.unit,
    unitPrice: line.unitPrice.toString(),
    taxCategoryCode: line.taxCategoryCode,
  }));
  return {
    name: data.name,
    paymentMethods: await resolveInvoicePaymentMethods(tx, data.paymentMethods),
    partnerId: data.partnerId,
    title: data.title,
    lines: json(lines),
    pricesIncludeTax: data.pricesIncludeTax,
    revenueAccountId: data.revenueAccountId,
    segmentId: data.segmentId,
    note: data.note,
    automation: data.automation,
    frequency: data.frequency,
    issueDay: data.issueDay,
    targetMonthOffset: data.targetMonthOffset,
    dueMonths: data.dueMonths,
    dueDay: data.dueDay,
    startDate: toDbDate(data.startDate),
    endDate: data.endDate === null ? null : toDbDate(data.endDate),
  };
}

const TEMPLATE_KEYS = [
  "automation",
  "name",
  "partnerId",
  "title",
  "lines",
  "pricesIncludeTax",
  "paymentMethods",
  "revenueAccountId",
  "segmentId",
  "note",
  "frequency",
  "issueDay",
  "targetMonthOffset",
  "dueMonths",
  "dueDay",
  "startDate",
  "endDate",
] as const;

/** Locks the recurring invoice's row until the transaction ends, then reads it. */
async function lockRecurringInvoice(tx: Tx, id: string): Promise<RecurringInvoice> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "recurring_invoice" WHERE "id" = ${id} FOR UPDATE`;
  if (locked.length === 0) throw new SettingsError(NOT_FOUND);
  return tx.recurringInvoice.findUniqueOrThrow({ where: { id } });
}

/** 定期請求の追加 (18 §14.5): active from the start. */
export async function createRecurringInvoice(
  db: Db,
  input: RecurringInvoiceInput,
  options: AutomationOptions,
): Promise<RecurringInvoiceRecord> {
  const data = recurringInvoiceSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const columns = await templateColumns(tx, data, options);
    const row = await tx.recurringInvoice.create({
      data: {
        id: newId(),
        ...columns,
        ...saveSettings(columns.automation, options),
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "recurring_invoice.create",
      entity: "recurring_invoice",
      entityId: row.id,
      after: row,
    });
    return toRecord(row);
  });
}

/**
 * 定期請求の編集 (18 §14.5): the template and the rule are rewritten. The drafts and invoices made
 * before never change; a month already made stays 作成済み.
 */
export async function updateRecurringInvoice(
  db: Db,
  id: string,
  input: RecurringInvoiceInput,
  options: AutomationOptions,
): Promise<RecurringInvoiceRecord> {
  const data = recurringInvoiceSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const current = await lockRecurringInvoice(tx, id);
    const columns = await templateColumns(
      tx,
      {
        ...data,
        paymentMethods:
          data.paymentMethods ??
          (current.paymentMethods.length
            ? invoicePaymentMethodsSchema.parse(current.paymentMethods)
            : undefined),
      },
      options,
    );
    const settings = saveSettings(columns.automation, options);
    const pick = (row: Record<string, unknown>) =>
      Object.fromEntries(TEMPLATE_KEYS.map((key) => [key, row[key]]));
    // Saved as it is on a later day, it confirms its 8% or 1% from that day (18 §14.4).
    if (
      current.savedOn.getTime() === settings.savedOn.getTime() &&
      stableJson(pick(current)) === stableJson(pick(columns))
    )
      return toRecord(current);
    const row = await tx.recurringInvoice.update({
      where: { id },
      data: { ...columns, ...settings },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "recurring_invoice.update",
      entity: "recurring_invoice",
      entityId: id,
      before: current,
      after: row,
    });
    return toRecord(row);
  });
}

async function setActive(
  db: Db,
  id: string,
  isActive: boolean,
  options: ActorOptions,
): Promise<RecurringInvoiceRecord> {
  return runInTransaction(db, async (tx) => {
    const current = await lockRecurringInvoice(tx, id);
    if (current.isActive === isActive) {
      throw new SettingsError(
        isActive
          ? "この定期請求は有効です。画面を読み込み直してください"
          : "この定期請求はすでに停止しています。画面を読み込み直してください",
      );
    }
    const row = await tx.recurringInvoice.update({
      where: { id },
      data: {
        isActive,
        ...(isActive && current.automationFrom ? { automationFrom: toDbDate(todayInJapan()) } : {}),
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: isActive ? "recurring_invoice.resume" : "recurring_invoice.pause",
      entity: "recurring_invoice",
      entityId: id,
      before: { isActive: current.isActive },
      after: { isActive: row.isActive },
    });
    return toRecord(row);
  });
}

/** 停止 (18 §14.1): no due dates until it is resumed; never deleted. */
export async function pauseRecurringInvoice(
  db: Db,
  id: string,
  options: ActorOptions,
): Promise<RecurringInvoiceRecord> {
  return setActive(db, id, false, options);
}

/** 再開: the due dates in the window come back (the months already made stay 作成済み). */
export async function resumeRecurringInvoice(
  db: Db,
  id: string,
  options: ActorOptions,
): Promise<RecurringInvoiceRecord> {
  return setActive(db, id, true, options);
}

// ---------------------------------------------------------------------------
// Writes: the drafts (18 §14.3)
// ---------------------------------------------------------------------------

export interface RecurringInvoiceDraftResult {
  recurringInvoiceId: string;
  month: RecurringMonth;
  /** The recurring invoice's name (「<名前> の下書きを作りました」). */
  name: string;
  invoice: InvoiceRecord;
}

/** The template's fields: a rejection naming one says where to fix it. */
const TEMPLATE_FIELDS = new Set(["partnerId", "revenueAccountId", "segmentId"]);
const FIX_HINT = "（定期請求の編集で直してください）";

function withTemplateHint(message: string, field: string | undefined): string {
  return field && TEMPLATE_FIELDS.has(field) && !message.includes(FIX_HINT)
    ? `${message}${FIX_HINT}`
    : message;
}

/** The row's due date in `month` (18 §14.2): in force and within the window; else `null`. */
function dueDateInMonth(
  row: RecurringInvoice,
  month: RecurringMonth,
  today: CalendarDate,
): CalendarDate | null {
  const schedule = recurringInvoiceScheduleOf(row);
  const date = recurringInvoiceDateInMonth(schedule, month);
  if (date === null) return null;
  const inWindow = date > addDays(today, -RECURRING_DUE_DAYS) && date <= today;
  const inForce =
    date >= schedule.startDate && (schedule.endDate === null || date <= schedule.endDate);
  return inWindow && inForce ? date : null;
}

/**
 * Why a draft would pass the limits of an invoice (`INVOICE_TEXT_MAX`) once `{対象月}` is written
 * in (18 §14.3), or `null`: the edit form could not save such an invoice.
 */
function expandedTooLong(
  title: string | null,
  lines: readonly { name: string }[],
  note: string | null,
): string | null {
  const over = (label: string, text: string | null, max: number) =>
    text !== null && text.length > max
      ? `{対象月} を入れると${label}が ${max} 文字を超えます。定期請求の${label}を短くしてください`
      : null;
  return (
    over("件名", title, INVOICE_TEXT_MAX.title) ??
    lines
      .map((line) => over("品名", line.name, INVOICE_TEXT_MAX.lineName))
      .find((problem) => problem !== null) ??
    over("備考", note, INVOICE_TEXT_MAX.note)
  );
}

/**
 * 下書きの作成 (18 §14.3) in one transaction: the recurring invoice's row is locked (`FOR UPDATE`, so
 * two requests for the same month queue), it must be active and the month a due date (§14.2) with
 * no invoice yet (the partial unique index is the last guard); then an invoice draft is saved as
 * `createInvoiceDraft` saves one (same checks, `invoice.create` with the recurring invoice and the
 * month): issued on the due date, due by the rule, the template's body with `{対象月}` written in.
 */
export async function createRecurringInvoiceDraft(
  db: Db,
  input: RecurringInvoiceDraftInput,
  options: ActorOptions & { today?: CalendarDate },
): Promise<RecurringInvoiceDraftResult> {
  const data = recurringInvoiceDraftSchema.parse(input);
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    const row = await lockRecurringInvoice(tx, data.recurringInvoiceId);
    if (!row.isActive) throw new SettingsError(PAUSED, { field: "month" });
    const date = dueDateInMonth(row, data.month, today);
    if (date === null) throw new SettingsError(NOT_DUE, { field: "month" });
    const made = (await madeInvoicesOf(tx, [row.id])).get(row.id)?.get(data.month);
    if (made) {
      throw new SettingsError(`この月の請求書はすでに作成済みです（${madeLabel(made)}）`, {
        field: "month",
      });
    }

    const offset = row.targetMonthOffset;
    const expand = (text: string) => expandTargetMonth(text, date, offset);
    const lines = linesOn(row, date).map((line) => ({
      kind: "amount" as const,
      date: null,
      name: expand(line.name),
      quantity: quantityOf(line),
      unit: line.unit,
      unitPrice: parseUnitPrice(line.unitPrice)!,
      taxCategoryCode: line.taxCategoryCode as SalesTaxCategoryCode,
    }));
    const title = row.title === null ? null : expand(row.title);
    const note = row.note === null ? null : expand(row.note);
    const tooLong = expandedTooLong(title, lines, note);
    if (tooLong) throw new SettingsError(tooLong, { field: "month" });
    try {
      const invoice = await insertInvoiceDraft(
        tx,
        {
          docType: "invoice",
          partnerId: row.partnerId,
          recipientHonorific: "company",
          title,
          issueDate: date,
          dueDate: recurringInvoiceDueDate(date, row),
          pricesIncludeTax: row.pricesIncludeTax,
          note,
          paymentMethods: row.paymentMethods.length
            ? invoicePaymentMethodsSchema.parse(row.paymentMethods)
            : undefined,
          paymentMethod: null,
          issuerContactName: null,
          internalMemo: null,
          revenueAccountId: row.revenueAccountId,
          segmentId: row.segmentId,
          sourceInvoiceId: null,
          lines,
        },
        options,
        { recurringInvoiceId: row.id, recurringMonth: data.month },
      );
      return { recurringInvoiceId: row.id, month: data.month, name: row.name, invoice };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new SettingsError(
          "この月の請求書はすでに作成済みです。画面を読み込み直してください",
          {
            field: "month",
          },
        );
      }
      if (error instanceof SettingsError) {
        throw new SettingsError(withTemplateHint(error.message, error.field), {
          field: error.field,
        });
      }
      throw error;
    }
  });
}

/** One item of `createRecurringInvoiceDrafts`: the draft, or why it was not made. */
export type RecurringInvoiceDraftsItem =
  | ({ ok: true } & RecurringInvoiceDraftResult)
  | { ok: false; recurringInvoiceId: string; month: RecurringMonth; message: string };

export interface RecurringInvoiceDraftsResult {
  items: RecurringInvoiceDraftsItem[];
  created: number;
  failed: number;
}

function rejectionMessage(error: unknown): string | null {
  if (error instanceof SettingsError) return error.message;
  if (error instanceof LedgerValidationError) {
    return error.errors.map((item) => item.message).join(" / ");
  }
  if (error instanceof ZodError) return error.issues.map((issue) => issue.message).join(" / ");
  return null;
}

/**
 * まとめて下書きを作る (18 §14.3): each item in a transaction of its own; a rejected item (paused,
 * not due, already made, an inactive partner …) is reported and does not stop the others.
 */
export async function createRecurringInvoiceDrafts(
  db: Db,
  input: RecurringInvoiceDraftsInput,
  options: ActorOptions & { today?: CalendarDate },
): Promise<RecurringInvoiceDraftsResult> {
  const data = recurringInvoiceDraftsSchema.parse(input);
  const today = options.today ?? todayInJapan();
  const items: RecurringInvoiceDraftsItem[] = [];
  for (const item of data.items) {
    try {
      const made = await createRecurringInvoiceDraft(db, item, { ...options, today });
      items.push({ ok: true, ...made });
    } catch (error) {
      const message = rejectionMessage(error);
      if (message === null) throw error;
      items.push({ ok: false, ...item, message });
    }
  }
  const created = items.filter((item) => item.ok).length;
  return { items, created, failed: items.length - created };
}

// ---------------------------------------------------------------------------
// 自動処理 (18 §14.4)
// ---------------------------------------------------------------------------

/** Each save starts 自動処理 again from its day; earlier due dates are left to a person. */
function saveSettings(automation: InvoiceAutomation, options: AutomationOptions) {
  const savedOn = toDbDate(options.today ?? todayInJapan());
  return {
    savedOn,
    automationFrom: automation === "none" ? null : savedOn,
    configuredBy: automation === "none" ? null : options.actor,
  };
}

const system = { actor: "system" };
/** Issued, then stopped or left for a week before the mail went out. */
const NOT_SENT = "自動では送付していません。請求書からメールで送ってください";
const FOOD_RATE_CHANGED = "飲食料品の税率が変わりました。下書きを確かめて発行してください";

/** The record of a due date: one row, whatever number of times the job runs. */
async function ensureRun(tx: Tx, row: RecurringInvoice, date: CalendarDate) {
  const key = { recurringInvoiceId: row.id, date: toDbDate(date) };
  const existing = await tx.recurringInvoiceRun.findUnique({
    where: { recurringInvoiceId_date: key },
  });
  if (existing) return existing;
  return tx.recurringInvoiceRun.create({
    data: {
      ...key,
      id: newId(),
      automation: row.automation,
      configuredBy: row.configuredBy!,
    },
  });
}

/** Moves the row on and logs what came of it (the delivery's start and the PDF kept are not logged). */
async function advanceRun(
  tx: Tx,
  run: RecurringInvoiceRun,
  data: Prisma.RecurringInvoiceRunUpdateInput,
) {
  const updated = await tx.recurringInvoiceRun.update({ where: { id: run.id }, data });
  const working =
    updated.stage === "sending" || (run.stage === "sending" && updated.stage === "issued");
  if (updated.reason || !working) {
    await appendAuditLog(tx, {
      ...system,
      action: "recurring_invoice.automation",
      entity: "recurring_invoice",
      entityId: updated.recurringInvoiceId,
      after: {
        date: fromDbDate(updated.date),
        automation: updated.automation,
        configuredBy: updated.configuredBy,
        stage: updated.stage,
        invoiceId: updated.invoiceId,
      },
      reason: updated.reason,
    });
  }
  return updated;
}

/** One step on the locked row, or `null` when another run of the job has already taken it. */
async function withRun(
  db: Db,
  run: RecurringInvoiceRun,
  work: (tx: Tx, row: RecurringInvoice) => Promise<RecurringInvoiceRun | null>,
) {
  return runInTransaction(db, async (tx) => {
    const row = await lockRecurringInvoice(tx, run.recurringInvoiceId);
    const current = await tx.recurringInvoiceRun.findUniqueOrThrow({ where: { id: run.id } });
    if (current.stage !== run.stage || current.reason !== run.reason) return null;
    return work(tx, row);
  });
}

/** `withRun` for a step that makes or sends something: it waits while 請求書・見積書 is off. */
function startStep(
  db: Db,
  run: RecurringInvoiceRun,
  work: (tx: Tx, row: RecurringInvoice) => Promise<RecurringInvoiceRun>,
) {
  return withRun(db, run, async (tx, row) => {
    await lockSettings(tx, "company");
    return (await invoicingOn(tx)) ? work(tx, row) : null;
  });
}

async function createAutomaticDraft(
  tx: Tx,
  run: RecurringInvoiceRun,
  row: RecurringInvoice,
  today: CalendarDate,
) {
  const date = fromDbDate(run.date);
  const month = recurringMonth(date);
  const existing = (await madeInvoicesOf(tx, [run.recurringInvoiceId]))
    .get(run.recurringInvoiceId)
    ?.get(month);
  if (existing) return advanceRun(tx, run, { stage: "skipped" });
  const { invoice } = await createRecurringInvoiceDraft(
    tx,
    { recurringInvoiceId: run.recurringInvoiceId, month },
    { ...system, today },
  );
  // The settings may have changed since the row was made.
  return advanceRun(tx, run, {
    stage: "draft",
    automation: row.automation,
    configuredBy: row.configuredBy!,
    invoice: { connect: { id: invoice.id } },
    ...(changesFoodRate(row, date) ? { reason: FOOD_RATE_CHANGED } : {}),
  });
}

/** 発行, or the request for it when the company approves 請求書 before the issue (23 §9). */
async function issueAutomatically(tx: Tx, run: RecurringInvoiceRun) {
  const date = fromDbDate(run.date);
  const problem = issueDateProblem("invoice", date, await fiscalYearOn(tx, date));
  if (problem) throw new SettingsError(problem);
  const applicant = await tx.user.findUnique({ where: { email: run.configuredBy } });
  if (!applicant?.isActive || !["owner", "accountant"].includes(applicant.role))
    throw new SettingsError("自動処理を設定した利用者の権限を確認してください");
  const invoiceId = run.invoiceId!;
  const draft = await lockInvoice(tx, invoiceId);
  if (
    draft.status !== "draft" ||
    draft.issueDate.getTime() !== run.date.getTime() ||
    draft.revenueDate
  )
    throw new SettingsError("下書きの変更を確認してください");
  if ((await getDocumentApprovalTypes(tx)).includes("invoice")) {
    const request = await tx.documentIssueApproval.create({
      data: {
        id: newId(),
        docType: "invoice",
        requestedById: applicant.id,
        invoiceId,
        title: draft.title ?? "請求書",
        issueDate: draft.issueDate,
      },
    });
    await submitDocumentIssueRequest(tx, request.id, applicant, true);
    return advanceRun(tx, run, { stage: "approval" });
  }
  await issueInvoice(tx, invoiceId, system);
  return advanceRun(tx, run, { stage: "issued" });
}

/**
 * Keeps the PDF of the issued invoice and, when `send`, mails it under `key` (the id of the run, so
 * that one due date is mailed once). The answer is what to confirm, or `null` when all is done.
 */
type AutomaticDelivery = (invoiceId: string, key: string, send: boolean) => Promise<string | null>;

/** Takes a due date as far as its 自動処理 goes; a refusal keeps the step with its reason. */
async function processRun(
  db: Db,
  initial: RecurringInvoiceRun,
  today: CalendarDate,
  deliver: AutomaticDelivery,
) {
  let run = initial;
  try {
    if (run.stage === "pending") {
      const draft = await startStep(db, run, async (tx, row) => {
        if (!row.isActive || !automaticOn(row, fromDbDate(run.date), today))
          return advanceRun(tx, run, { stage: "skipped" });
        return createAutomaticDraft(tx, run, row, today);
      });
      if (!draft || draft.reason) return draft;
      run = draft;
    }
    if (run.stage === "draft" && run.automation !== "draft") {
      const issued = await startStep(db, run, (tx, row) => {
        if (
          !row.isActive ||
          !automaticOn(row, fromDbDate(run.date), today) ||
          (row.automation !== "issue" && row.automation !== "send")
        )
          return advanceRun(tx, run, { stage: "skipped" });
        return issueAutomatically(tx, run);
      });
      if (!issued) return null;
      run = issued;
    }
    if (run.stage === "issued") {
      const delivery = await startStep(db, run, (tx, row) =>
        run.automation === "send" &&
        !(
          row.isActive &&
          row.automation === "send" &&
          automaticOn(row, fromDbDate(run.date), today)
        )
          ? advanceRun(tx, run, { reason: NOT_SENT })
          : advanceRun(tx, run, { stage: "sending", reason: null }),
      );
      if (!delivery || delivery.reason) return delivery;
      run = delivery;
      const reason = await deliver(run.invoiceId!, run.id, run.automation === "send");
      return withRun(db, run, (tx) =>
        advanceRun(
          tx,
          run,
          reason
            ? { stage: "issued", reason }
            : { stage: run.automation === "send" ? "sent" : "issued" },
        ),
      );
    } else if (run.stage === "sending" && Date.now() - run.updatedAt.getTime() > 20 * 60_000) {
      return withRun(db, run, async (tx) => {
        const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: run.invoiceId! } });
        return advanceRun(
          tx,
          run,
          invoice.sentAt
            ? { stage: "sent" }
            : run.automation === "issue" && invoice.pdfDocumentId
              ? { stage: "issued" }
              : {
                  stage: "issued",
                  reason:
                    run.automation === "send"
                      ? "メールの送付結果を確認してください"
                      : "PDF の保存を確認してください",
                },
        );
      });
    }
  } catch (error) {
    const reason =
      rejectionMessage(error) ??
      (run.stage === "sending"
        ? "メールの送付結果を確認してください"
        : "自動処理に失敗しました。書類の状態を確認してください");
    return withRun(db, run, (tx) =>
      advanceRun(tx, run, { stage: run.stage === "sending" ? "issued" : run.stage, reason }),
    );
  }
  return run;
}

/**
 * 毎朝の自動処理 (18 §14.4). Each step is recorded before the next one, so running it again, or twice
 * at once, repeats nothing; one due date's failure leaves the others to go on.
 */
export async function runRecurringInvoiceAutomation(
  db: Db,
  today: CalendarDate,
  deliver: AutomaticDelivery,
): Promise<{ failed: number }> {
  if (!(await invoicingOn(db))) return { failed: 0 };
  const rows = await db.recurringInvoice.findMany({
    where: { isActive: true, automation: { not: "none" } },
  });
  const runs = await db.recurringInvoiceRun.findMany({
    where: {
      date: { lte: toDbDate(today) },
      AND: [{ OR: [{ reason: null }, { stage: "issued", reason: CARD_LINK_ERROR }] }],
      OR: [
        { stage: { in: ["pending", "sending"] } },
        { stage: "draft", automation: { in: ["issue", "send"] } },
        { stage: "issued", automation: "send" },
        { stage: "issued", automation: "issue", invoice: { pdfDocumentId: null } },
      ],
    },
  });
  const known = new Set(runs.map((run) => run.id));
  let failed = 0;
  for (const row of rows) {
    for (const date of dueDatesOf(row, today)) {
      if (!automaticOn(row, date, today)) continue;
      try {
        const run = await runInTransaction(db, async (tx) => {
          const current = await lockRecurringInvoice(tx, row.id);
          if (
            !current.isActive ||
            !automaticOn(current, date, today) ||
            !dueDatesOf(current, today).includes(date)
          )
            return null;
          return ensureRun(tx, current, date);
        });
        if (run && !known.has(run.id) && !run.reason && run.stage === "pending") runs.push(run);
      } catch {
        failed++;
      }
    }
  }
  for (const run of runs) {
    try {
      const result = await processRun(db, run, today, deliver);
      if (result?.reason) failed++;
    } catch {
      failed++;
    }
  }
  return { failed };
}
