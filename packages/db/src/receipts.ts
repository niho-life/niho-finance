/**
 * 領収書 (18-invoicing §15): issued from a paid invoice, a paid sale, or direct input.
 * The issued body is immutable. A standalone receipt can acquire its accounting source once;
 * otherwise only the void and the stored PDF change. Every write is audited. A receipt optionally
 * posts a new sale and its payment in the same transaction using the normal ledger rules.
 */
import {
  computeInvoiceTotals,
  defaultReceiptProviso,
  invoiceReceiptAmount,
  displayDate,
  formatReceiptNumber,
  getTaxCategory,
  inclusiveTaxAmount,
  INVOICE_STATUS_LABELS,
  isQualifiedInvoice,
  isSalesTaxCategoryCode,
  resolveTaxRule,
  nextInvoiceSequence,
  RECEIPT_STAMP_HELP,
  RECEIPT_PROVISO_MAX,
  receiptDateProblem,
  receiptNumberPrefix,
  receiptStampNote,
  REDUCED_TAX_CATEGORY_CODES,
  type CalendarDate,
  type Money,
  type SalesTaxCategoryCode,
} from "@niho-finance/ledger";
import type { FiscalYear, Invoice, Prisma, Receipt } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, todayInJapan, toDbDate } from "./dates";
import { booksEnabled } from "./company-features";
import {
  loadTaxRules,
  lockFiscalYearOn,
  postSimpleEntry,
  voidJournalEntryWithOpenDate,
} from "./entries";
import {
  assertApprovalIssuePeriod,
  assertReceiptApprovalForIssue,
} from "./document-approval-guards";
import { assertNoDocumentMailSchedule } from "./document-mail-schedules";
import { listDocumentPresets } from "./document-presets";
import { linkDocument } from "./documents";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import {
  fiscalYearOn,
  getInvoiceSettings,
  issuerAuditSnapshot,
  json,
  lockInvoice,
  noFiscalYearMessage,
  readIssuerSnapshot,
  readPayments,
  paymentAmounts,
  readLines,
  balanceOf,
  readRecipientSnapshot,
  storedRates,
  type InvoiceIssuerSnapshot,
  type InvoiceRateRow,
  type InvoiceRecipientSnapshot,
  type StoredInvoicePayment,
} from "./invoices";
import type { ActorOptions } from "./journal";
import { tradeOrigin } from "./trade-origin";
import {
  cancelManualOpenTrade,
  cancelManualTradeSettlementInTransaction,
  postManualTradeSettlement,
} from "./manual-trades";
import {
  receiptIssueSchema,
  receiptVoidSchema,
  standaloneReceiptSchema,
  type StandaloneReceiptInput,
  type ReceiptIssueInput,
  type ReceiptVoidInput,
} from "./schemas/invoicing";
import { isCommitted, runInTransaction, type Tx } from "./transaction";

/** The advisory lock of the receipts' numbering, next to the documents' (7_316_00x). */
const RECEIPT_NUMBER_LOCK_KEY = 7_316_004;

const NOT_FOUND = "領収書が見つかりません。画面を読み込み直してください";
const ONLY_PAID = "領収書を発行できるのは入金済みの請求書だけです";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** A receipt as the invoice's detail and the PDF show it. */
export interface ReceiptView {
  id: string;
  invoiceId: string | null;
  journalEntryId: string | null;
  standalone: boolean;
  recipientPartnerId: string | null;
  recipientEmail: string | null;
  title: string | null;
  transactionDate: CalendarDate | null;
  /** RC-2026-0001 */
  number: string;
  issueDate: CalendarDate;
  /** 入金日: the last payment of the invoice. */
  receivedOn: CalendarDate;
  amount: Money;
  /** 但し書き */
  proviso: string;
  note: string | null;
  /** 宛名 as copied (the screens and the PDF add 「様」). */
  recipientName: string;
  /** The stored copy of the issued PDF (証憑); `null` until it is saved. */
  pdfDocumentId: string | null;
  issuedAt: Date;
  issuedBy: string;
  voided: boolean;
  voidedAt: Date | null;
  voidReason: string | null;
}

function toView(row: Receipt): ReceiptView {
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    journalEntryId: row.journalEntryId,
    standalone: row.standalone,
    recipientPartnerId: row.recipientPartnerId,
    recipientEmail: row.recipientEmail,
    title: row.title,
    transactionDate: row.transactionDate ? fromDbDate(row.transactionDate) : null,
    number: row.number,
    issueDate: fromDbDate(row.issueDate),
    receivedOn: fromDbDate(row.receivedOn),
    amount: row.amount,
    proviso: row.proviso,
    note: row.note,
    recipientName: readRecipientSnapshot(row.recipientSnapshot)?.name ?? "",
    pdfDocumentId: row.pdfDocumentId,
    issuedAt: row.issuedAt,
    issuedBy: row.issuedBy,
    voided: row.voidedAt !== null,
    voidedAt: row.voidedAt,
    voidReason: row.voidReason,
  };
}

function paymentsInForce(invoice: Pick<Invoice, "payments">): StoredInvoicePayment[] {
  return readPayments(invoice.payments).filter(
    (payment) => payment.cancelledAt === null && !payment.kind,
  );
}

/** 入金日 of a receipt: the date of the last payment in force. */
export function receiptAmount(invoice: Pick<Invoice, "total" | "payments">) {
  return invoiceReceiptAmount(invoice.total, readPayments(invoice.payments).map(paymentAmounts));
}
function receiptProviso(invoice: Invoice) {
  if (!invoice.advance) return defaultReceiptProviso(invoice.title);
  const content = readLines(invoice.lines)[0]!.name;
  return `${[...content].slice(0, RECEIPT_PROVISO_MAX - 3).join("")}として`;
}
function receiptRates(invoice: Invoice) {
  return receiptAmount(invoice) === invoice.total ? storedRates(invoice) : [];
}
/** Without the tax per rate the 収入印紙 is judged on the whole amount (18 §15.1). */
function stampNote(rates: InvoiceRateRow[], amount: Money): string | null {
  return receiptStampNote(rates.length ? rates : [{ amountExclusive: amount }]);
}
function lastPaidOn(invoice: Pick<Invoice, "payments">): CalendarDate | null {
  return paymentsInForce(invoice).reduce<CalendarDate | null>(
    (latest, payment) => (latest === null || payment.paidOn > latest ? payment.paidOn : latest),
    null,
  );
}

/** Why the invoice takes no receipt now (not paid, a payment dated after today), or `null`. */
function issueProblem(
  invoice: Pick<Invoice, "docType" | "status" | "payments">,
  today: CalendarDate,
): string | null {
  if (invoice.docType !== "invoice" || invoice.status !== "paid") return ONLY_PAID;
  const receivedOn = lastPaidOn(invoice);
  if (receivedOn === null) return ONLY_PAID;
  if (receivedOn > today) {
    return `入金日（${displayDate(receivedOn)}）が来てから発行できます`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reads (18 §15.4, §15.2)
// ---------------------------------------------------------------------------

/** The 領収書 section of an invoice's detail (18 §15.4). */
export interface InvoiceReceipts {
  invoiceId: string;
  /** Only a paid invoice shows the section; void receipts show whatever the state. */
  available: boolean;
  /** The receipt in force. */
  current: ReceiptView | null;
  /** Void receipts, the newest first (番号・無効の理由). */
  voided: ReceiptView[];
  /** 「領収書を発行」: paid, no receipt in force, the last payment not after today. */
  canIssue: boolean;
  /** Why not, when the invoice is paid and none is in force (e.g. a payment dated later). */
  blocked: string | null;
  /** The issue sheet's defaults and its 見本. */
  defaults: {
    /** Today. */
    issueDate: CalendarDate;
    proviso: string;
    receivedOn: CalendarDate | null;
    amount: Money;
    /** 宛名 without 「様」. */
    recipientName: string;
    recipientContactName: string | null;
    /** 「紙に印刷して渡すときは収入印紙が要ります（5 万円以上）」 at or above 50,000 円 without tax. */
    stampHelp: string | null;
  };
}

const salePartnerSelect = {
  id: true,
  name: true,
  address: true,
  contactName: true,
  recipientHonorific: true,
  email: true,
  invoiceCc: true,
  isActive: true,
} satisfies Prisma.PartnerSelect;

type SaleReceiptPartner = Prisma.PartnerGetPayload<{ select: typeof salePartnerSelect }>;

const saleSource = {
  id: true,
  no: true,
  description: true,
  entryDate: true,
  fiscalYear: { select: { accountingMethod: true } },
  saleReceipts: { where: { voidedAt: null }, select: { id: true }, take: 1 },
  lines: {
    orderBy: { lineNo: "asc" },
    select: {
      amount: true,
      side: true,
      account: { select: { kind: true, code: true, isCashLike: true } },
      partner: { select: salePartnerSelect },
      taxCategoryCode: true,
      taxAmount: true,
    },
  },
  manualTradeSettlement: {
    select: {
      trade: {
        include: {
          journalEntry: true,
          partner: { select: salePartnerSelect },
          settlements: {
            where: { reversalEntryId: null, journalEntry: { status: "posted" } },
            orderBy: { id: "asc" },
            select: {
              amount: true,
              journalEntryId: true,
              journalEntry: { select: { entryDate: true } },
            },
          },
        },
      },
    },
  },
  manualOpenTrade: {
    select: {
      balance: true,
      direction: true,
      cancelEntryId: true,
      partner: { select: salePartnerSelect },
      settlements: {
        where: { reversalEntryId: null, journalEntry: { status: "posted" } },
        select: { amount: true, journalEntry: { select: { entryDate: true } } },
      },
    },
  },
} satisfies Prisma.JournalEntrySelect;

type SaleSource = Prisma.JournalEntryGetPayload<{ select: typeof saleSource }>;

const eligibleSales = {
  status: "posted",
  kind: "normal",
  reversalOfId: null,
  invoices: { none: {} },
  sourceKind: { in: ["manual", "wallet_txn", "stripe", "import"] },
  OR: [
    {
      manualTradeSettlement: {
        reversalEntryId: null,
        trade: {
          journalEntryId: null,
          direction: "receivable",
          balance: 0n,
          voidedAt: null,
          cancelEntryId: null,
        },
      },
    },
    {
      lines: { some: { side: "credit", account: { kind: "revenue" } } },
      OR: [
        {
          manualOpenTrade: {
            direction: "receivable",
            balance: 0n,
            cancelEntryId: null,
            voidedAt: null,
          },
        },
        {
          manualOpenTrade: null,
          lines: { some: { side: "debit", account: { isCashLike: true } } },
        },
      ],
    },
  ],
} satisfies Prisma.JournalEntryWhereInput;

function salePartner(row: SaleSource): SaleReceiptPartner | null {
  if (row.manualTradeSettlement) return row.manualTradeSettlement.trade.partner;
  if (row.manualOpenTrade) return row.manualOpenTrade.partner;
  const partners = new Map(
    row.lines.flatMap(({ partner }) => (partner ? [[partner.id, partner]] : [])),
  );
  return partners.size === 1 ? [...partners.values()][0]! : null;
}

function paidSale(row: SaleSource, today: CalendarDate) {
  const carried = row.manualTradeSettlement?.trade;
  const origin = carried ? tradeOrigin(carried) : null;
  if (
    carried &&
    (!origin?.active ||
      origin.entry ||
      carried.balance !== 0n ||
      carried.settlements[0]?.journalEntryId !== row.id)
  )
    return null;
  const soldOn = origin?.date ?? fromDbDate(row.entryDate);
  const saleAmounts = new Map<SalesTaxCategoryCode, { gross: Money; count: number }>();
  for (const line of row.lines) {
    if (line.account.kind !== "revenue") continue;
    const code = line.taxCategoryCode === "na" ? "sales_out" : line.taxCategoryCode;
    if (!isSalesTaxCategoryCode(code)) return null;
    const signed = line.side === "credit" ? 1n : -1n;
    const gross =
      line.amount + (row.fiscalYear.accountingMethod === "tax_exclusive" ? line.taxAmount : 0n);
    const group = saleAmounts.get(code) ?? { gross: 0n, count: 0 };
    saleAmounts.set(code, { gross: group.gross + signed * gross, count: group.count + 1 });
  }
  const groups = [...saleAmounts.values()];
  if (groups.some((group) => group.gross < 0n)) return null;
  const total = groups.reduce((sum, group) => sum + group.gross, 0n);
  const trade = carried ?? row.manualOpenTrade;
  const amount = trade
    ? trade.settlements.reduce((sum, settlement) => sum + settlement.amount, 0n)
    : row.lines.reduce(
        (sum, line) =>
          line.account.isCashLike
            ? sum + (line.side === "debit" ? line.amount : -line.amount)
            : sum,
        0n,
      );
  const receivedOn = trade
    ? trade.settlements.reduce((latest, { journalEntry }) => {
        const date = fromDbDate(journalEntry.entryDate);
        return date > latest ? date : latest;
      }, soldOn)
    : soldOn;
  if (amount <= 0n || (carried ? carried.amount : total) !== amount || receivedOn > today)
    return null;

  const partner = salePartner(row);
  return {
    id: row.id,
    no: row.no,
    description: origin?.title ?? row.description,
    carried: !!carried,
    soldOn,
    receivedOn,
    amount,
    recipientName: partner?.name ?? null,
    currentReceiptId: row.saleReceipts[0]?.id ?? null,
    partner,
    saleAmounts,
  };
}

function saleReceiptCandidate(sale: NonNullable<ReturnType<typeof paidSale>>) {
  const { id, no, description, receivedOn, amount, recipientName, currentReceiptId } = sale;
  return { id, no, description, receivedOn, amount, recipientName, currentReceiptId };
}

async function saleReceiptRates(db: Db, sale: NonNullable<ReturnType<typeof paidSale>>) {
  const taxRules = await loadTaxRules(db);
  return [...sale.saleAmounts].flatMap(([code, { gross, count }]) => {
    if (gross === 0n) return [];
    const taxable = getTaxCategory(code)?.kind === "taxable";
    const rule = taxable ? resolveTaxRule(code, sale.soldOn, taxRules) : null;
    if (taxable && !rule) throw new SettingsError("売上日の税率を設定してください");
    const ratePercent = rule?.ratePercent ?? 0;
    const tax = inclusiveTaxAmount(gross, ratePercent);
    return [
      {
        code,
        tax,
        subtotal: {
          ratePercent,
          reduced: REDUCED_TAX_CATEGORY_CODES.includes(code),
          taxable,
          lineCount: count,
          subtotal: gross,
          amountExclusive: gross - tax,
          amountInclusive: gross,
        },
      },
    ];
  });
}

export async function getSaleReceiptCandidate(db: Db, id: string, today = todayInJapan()) {
  const row = await db.journalEntry.findFirst({
    where: { ...eligibleSales, id },
    select: saleSource,
  });
  const sale = row && paidSale(row, today);
  if (!sale) return null;
  const rates = await saleReceiptRates(db, sale);
  return {
    ...saleReceiptCandidate(sale),
    stampHelp: receiptStampNote(rates.map(({ subtotal }) => subtotal)) !== null,
  };
}

export async function listSaleReceiptCandidates(db: Db, today = todayInJapan()) {
  const rows = await db.journalEntry.findMany({
    where: {
      ...eligibleSales,
      entryDate: { lte: toDbDate(today) },
      saleReceipts: { none: { voidedAt: null } },
    },
    select: saleSource,
    orderBy: [{ entryDate: "desc" }, { no: "desc" }],
  });
  return rows.flatMap((row) => {
    const sale = paidSale(row, today);
    return sale ? [saleReceiptCandidate(sale)] : [];
  });
}

async function lockSaleSource(tx: Tx, entryId: string): Promise<void> {
  // Settlement corrections take the trade lock before they change any of its entries.
  await tx.$queryRaw`SELECT "id" FROM "manual_open_trade" WHERE "journal_entry_id" = ${entryId} OR id IN (SELECT trade_id FROM manual_open_trade_settlement WHERE journal_entry_id=${entryId}) FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "journal_entry" WHERE "id" = ${entryId} FOR UPDATE`;
}

export async function issueSaleReceipt(
  db: Db,
  entryId: string,
  input: ReceiptIssueInput,
  options: ActorOptions & { today?: CalendarDate; approvalId?: string },
): Promise<ReceiptView> {
  const data = receiptIssueSchema.parse(input);
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    await lockSaleSource(tx, entryId);
    await assertReceiptApprovalForIssue(tx, { journalEntryId: entryId }, options.approvalId);
    const row = await tx.journalEntry.findFirst({
      where: { ...eligibleSales, id: entryId },
      select: saleSource,
    });
    const sale = row && paidSale(row, today);
    if (!sale) throw new SettingsError("入金済みの売上を選んでください");
    if (sale.currentReceiptId) {
      throw new SettingsError(
        "領収書を発行済みです。発行し直すには、先にその領収書を無効にしてください",
      );
    }
    const dateProblem = receiptDateProblem(data.issueDate, sale.receivedOn, today);
    if (dateProblem) throw new SettingsError(dateProblem, { field: "issueDate" });
    const settings = await getInvoiceSettings(tx);
    if (!settings.issuer) {
      throw new SettingsError("書類の設定で発行者を登録してください");
    }
    const qualified = !sale.carried && isQualifiedInvoice(settings.issuer, sale.soldOn);
    const issuer: InvoiceIssuerSnapshot = {
      ...settings.issuer,
      qualified,
      invoiceRegistrationNumber: qualified ? settings.issuer.invoiceRegistrationNumber : null,
      invoiceRegisteredOn: qualified ? settings.issuer.invoiceRegisteredOn : null,
      bankAccount: null,
    };
    const name = sale.recipientName ?? data.recipientName ?? "上様";
    const honorific = sale.partner?.recipientHonorific;
    const recipient: InvoiceRecipientSnapshot = {
      name,
      address: sale.partner?.address ?? null,
      contactName: sale.partner?.contactName ?? null,
      honorific:
        name === "上様"
          ? "none"
          : honorific === "company" || honorific === "none"
            ? honorific
            : "individual",
    };
    const rates = await saleReceiptRates(tx, sale);
    await lockNumbering(tx);
    const year = options.approvalId
      ? await lockFiscalYearOn(tx, data.issueDate)
      : await fiscalYearOn(tx, data.issueDate);
    if (!year) throw new SettingsError(noFiscalYearMessage(data.issueDate), { field: "issueDate" });
    assertApprovalIssuePeriod(year, toDbDate(data.issueDate), options.approvalId);
    const receipt = await tx.receipt.create({
      data: {
        id: newId(),
        journalEntryId: entryId,
        number: await nextReceiptNumber(tx, year),
        issueDate: toDbDate(data.issueDate),
        receivedOn: toDbDate(sale.receivedOn),
        amount: sale.amount,
        proviso: data.proviso ?? defaultReceiptProviso(sale.description),
        note: data.note === undefined ? (await listDocumentPresets(tx)).receipt?.note : data.note,
        recipientSnapshot: json(recipient),
        issuerSnapshot: json(issuer),
        subtotalByRate: json(
          Object.fromEntries(rates.map(({ code, subtotal }) => [code, subtotal])),
        ),
        taxByRate: json(Object.fromEntries(rates.map(({ code, tax }) => [code, tax]))),
        issuedBy: options.actor,
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "receipt.issue",
      entity: "receipt",
      entityId: receipt.id,
      after: { ...receipt, issuerSnapshot: issuerAuditSnapshot(issuer) },
    });
    return toView(receipt);
  });
}

/** The receipts of an invoice and what can be done (18 §15.4); `null` when the invoice is missing. */
export async function getInvoiceReceipts(
  db: Db,
  invoiceId: string,
  options: { today?: CalendarDate } = {},
): Promise<InvoiceReceipts | null> {
  const invoice = await db.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) return null;
  const today = options.today ?? todayInJapan();
  const rows = await db.receipt.findMany({
    where: { invoiceId },
    orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
  });
  const receipts = rows.map(toView);
  const current = receipts.find((receipt) => !receipt.voided) ?? null;
  const paid = invoice.docType === "invoice" && invoice.status === "paid";
  const problem = issueProblem(invoice, today);
  const recipient = readRecipientSnapshot(invoice.recipientSnapshot);
  return {
    invoiceId,
    // A void receipt stays in view after its payment was cancelled (18 §15.4).
    available: (paid && receiptAmount(invoice) > 0n) || receipts.length > 0,
    current,
    voided: receipts.filter((receipt) => receipt.voided),
    canIssue: current === null && problem === null,
    blocked: current === null && (paid || receipts.length > 0) ? problem : null,
    defaults: {
      issueDate: today,
      proviso: receiptProviso(invoice),
      receivedOn: lastPaidOn(invoice),
      amount: receiptAmount(invoice),
      recipientName: recipient?.name ?? "",
      recipientContactName: recipient?.contactName ?? null,
      stampHelp:
        stampNote(receiptRates(invoice), receiptAmount(invoice)) === null
          ? null
          : RECEIPT_STAMP_HELP,
    },
  };
}

/** What the PDF of a receipt draws (18 §15.2), all from the copies on the receipt. */
export interface ReceiptPdfData {
  invoiceTaxNote?: string | null;
  receipt: ReceiptView;
  /** The invoice the receipt refers to (件名・請求書番号). */
  invoice: { id: string; number: string; title: string | null } | null;
  sale: { id: string; description: string; partner: SaleReceiptPartner | null } | null;
  recipient: InvoiceRecipientSnapshot;
  issuer: InvoiceIssuerSnapshot;
  /** 適格請求書 → 登録番号 and per rate 対価の額・消費税額; else 税込の対価 and うち消費税相当額. */
  qualified: boolean;
  rates: InvoiceRateRow[];
  amountExclusive: Money;
  taxTotal: Money;
  /** 「電子領収書につき収入印紙は不要です」 at or above 50,000 円 without the tax, else `null`. */
  stampNote: string | null;
}

/**
 * The PDF data of an invoice's receipt: `receiptId`, else the receipt in force, else the latest void
 * one (the PDF then says 無効 with the reason). `null` when the invoice has none.
 */
export async function getReceiptPdfData(
  db: Db,
  invoiceId: string,
  options: { receiptId?: string | null } = {},
): Promise<ReceiptPdfData | null> {
  const rows = await db.receipt.findMany({
    where: { invoiceId, ...(options.receiptId ? { id: options.receiptId } : {}) },
    orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
    include: receiptPdfSource,
  });
  const row = rows.find((item) => item.voidedAt === null) ?? rows[0];
  return receiptPdfData(row);
}

const receiptPdfSource = {
  invoice: { select: { id: true, number: true, title: true, advance: true } },
  journalEntry: { select: saleSource },
} satisfies Prisma.ReceiptInclude;

export async function getReceiptPdfDataById(db: Db, id: string): Promise<ReceiptPdfData | null> {
  return receiptPdfData(await db.receipt.findUnique({ where: { id }, include: receiptPdfSource }));
}

function receiptPdfData(
  row: Prisma.ReceiptGetPayload<{ include: typeof receiptPdfSource }> | null | undefined,
): ReceiptPdfData | null {
  if (!row) return null;
  const issuer = readIssuerSnapshot(row.issuerSnapshot);
  const recipient = readRecipientSnapshot(row.recipientSnapshot);
  if (!issuer || !recipient) return null;
  const rates = storedRates(row);
  let amountExclusive = 0n;
  let taxTotal = 0n;
  for (const rate of rates) {
    amountExclusive += rate.amountExclusive;
    taxTotal += rate.taxAmount;
  }
  return {
    receipt: toView(row),
    invoice: row.invoice,
    invoiceTaxNote:
      row.invoice && !row.invoice.advance && !rates.length
        ? `税率ごとの内訳は請求書 ${row.invoice.number} に記載`
        : null,
    sale: row.journalEntry
      ? {
          id: row.journalEntry.id,
          description: row.journalEntry.description,
          partner: salePartner(row.journalEntry),
        }
      : null,
    recipient,
    issuer,
    qualified: issuer.qualified,
    rates,
    amountExclusive,
    taxTotal,
    stampNote: stampNote(rates, row.amount),
  };
}

// ---------------------------------------------------------------------------
// Writes (18 §15.1, §15.3, §15.4)
// ---------------------------------------------------------------------------

async function lockNumbering(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${RECEIPT_NUMBER_LOCK_KEY}::bigint)::text AS "locked"`;
}

/** The next receipt number of the fiscal year (void ones count: no gaps). */
async function nextReceiptNumber(tx: Tx, fiscalYear: FiscalYear): Promise<string> {
  const startDate = fromDbDate(fiscalYear.startDate);
  const prefix = receiptNumberPrefix(startDate);
  const given = await tx.receipt.findMany({
    where: { number: { startsWith: prefix } },
    select: { number: true },
  });
  return formatReceiptNumber(
    startDate,
    nextInvoiceSequence(
      given.map((row) => row.number),
      prefix,
    ),
  );
}

/** Locks the source, then the receipt, and reads it. */
export async function lockReceipt(
  tx: Tx,
  receiptId: string,
): Promise<{ invoice: Invoice | null; row: Receipt }> {
  const found = await tx.receipt.findUnique({
    where: { id: receiptId },
    select: { invoiceId: true, journalEntryId: true },
  });
  if (!found) throw new SettingsError(NOT_FOUND);
  const invoice = found.invoiceId ? await lockInvoice(tx, found.invoiceId) : null;
  if (found.journalEntryId) await lockSaleSource(tx, found.journalEntryId);
  await tx.$queryRaw`SELECT "id" FROM "receipt" WHERE "id" = ${receiptId} FOR UPDATE`;
  const row = await tx.receipt.findUniqueOrThrow({ where: { id: receiptId } });
  // A standalone receipt may have acquired its source while waiting for its row.
  // Retry with the source lock before performing a write that depends on it.
  if (row.invoiceId !== found.invoiceId || row.journalEntryId !== found.journalEntryId)
    throw new SettingsError("領収書の関連取引が変わりました。画面を読み込み直してください");
  return { invoice, row };
}

/** Issue using the values entered on the receipt itself. A request ID is reused on retries. */
export async function issueStandaloneReceipt(
  db: Db,
  input: StandaloneReceiptInput,
  options: ActorOptions & { today?: CalendarDate },
): Promise<ReceiptView> {
  const data = standaloneReceiptSchema.parse(input);
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"standalone-receipt:" + data.requestId}, 0))::text AS "locked"`;
    const existing = await tx.receipt.findUnique({ where: { id: data.requestId } });
    if (existing) {
      if (!existing.standalone || existing.issuedBy !== options.actor || existing.voidedAt)
        throw new SettingsError("この発行操作は完了しています。画面を開き直してください");
      return toView(existing);
    }
    if (data.transactionDate > data.receivedOn)
      throw new SettingsError("取引日は入金日以前にしてください", { field: "transactionDate" });
    const dateProblem = receiptDateProblem(data.issueDate, data.receivedOn, today);
    if (dateProblem) throw new SettingsError(dateProblem, { field: "issueDate" });
    const settings = await getInvoiceSettings(tx);
    if (!settings.issuer) throw new SettingsError("書類の設定で発行者を登録してください");
    const qualified = isQualifiedInvoice(settings.issuer, data.transactionDate);
    const issuer: InvoiceIssuerSnapshot = {
      ...settings.issuer,
      qualified,
      invoiceRegistrationNumber: qualified ? settings.issuer.invoiceRegistrationNumber : null,
      invoiceRegisteredOn: qualified ? settings.issuer.invoiceRegisteredOn : null,
      bankAccount: null,
    };
    const partner = data.recipientPartnerId
      ? await tx.partner.findFirst({
          where: { id: data.recipientPartnerId, isActive: true },
          select: salePartnerSelect,
        })
      : null;
    if (data.recipientPartnerId && !partner)
      throw new SettingsError("有効な取引先を選んでください", { field: "recipientPartnerId" });
    const name = data.recipientName ?? partner?.name ?? "上様";
    const recipient: InvoiceRecipientSnapshot = {
      name,
      address: data.recipientAddress,
      contactName: data.recipientContactName ?? null,
      honorific:
        name === "上様"
          ? "none"
          : partner?.recipientHonorific === "company" || partner?.recipientHonorific === "none"
            ? partner.recipientHonorific
            : "individual",
    };
    const totals = computeInvoiceTotals(
      data.amounts.map(({ amount, taxCategoryCode }) => ({
        quantity: 100n,
        unitPrice: amount,
        taxCategoryCode,
      })),
      { pricesIncludeTax: true, issueDate: data.transactionDate, taxRules: await loadTaxRules(tx) },
    );
    // Approval-based receipt issuance takes the numbering lock before the fiscal year.
    // Use the same order when a standalone issue also posts to the ledger.
    await lockNumbering(tx);
    let journalEntryId: string | undefined;
    if (data.recordSale) {
      const separatePayment = data.transactionDate !== data.receivedOn;
      if (separatePayment && !partner)
        throw new SettingsError("売上と入金の日が異なる場合は取引先を選んでください", {
          field: "recipientPartnerId",
        });
      if (!data.walletId || !data.accountId)
        throw new SettingsError("入金先と売上科目を選んでください");
      const wallet = await tx.wallet.findFirst({
        where: { id: data.walletId, isActive: true, account: { isActive: true, isCashLike: true } },
        select: { id: true },
      });
      if (!wallet) throw new SettingsError("入金先を確認してください", { field: "walletId" });
      const details = totals.rates.map((rate) => ({
        accountId: data.accountId,
        amount: rate.amountInclusive,
        taxCategoryCode: rate.taxCategoryCode,
        segmentId: data.segmentId,
      }));
      const first = details[0]!;
      const entry = await postSimpleEntry(
        tx,
        {
          type: "income",
          entryDate: data.transactionDate,
          description: data.title ?? data.proviso ?? defaultReceiptProviso(null),
          timing: separatePayment ? "later" : "settled",
          dueDate: separatePayment ? data.receivedOn : undefined,
          counterpart: separatePayment ? "" : `wallet:${wallet.id}`,
          partnerId: partner?.id,
          ...first,
          detailLines: details.slice(1),
        },
        options,
      );
      if (separatePayment) {
        if (!entry.openTradeId) throw new SettingsError("売上の登録を確認してください");
        await postManualTradeSettlement(
          tx,
          {
            tradeId: entry.openTradeId,
            walletId: wallet.id,
            paidOn: data.receivedOn,
            amount: totals.total,
          },
          options,
        );
      }
      journalEntryId = entry.id;
    }
    const year = (await booksEnabled(tx))
      ? await fiscalYearOn(tx, data.issueDate)
      : await lockFiscalYearOn(tx, data.issueDate);
    if (!year) throw new SettingsError(noFiscalYearMessage(data.issueDate), { field: "issueDate" });
    const row = await tx.receipt.create({
      data: {
        id: data.requestId,
        standalone: true,
        journalEntryId,
        recipientPartnerId: partner?.id,
        recipientEmail: data.recipientEmail,
        title: data.title,
        transactionDate: toDbDate(data.transactionDate),
        issueDate: toDbDate(data.issueDate),
        receivedOn: toDbDate(data.receivedOn),
        number: await nextReceiptNumber(tx, year),
        amount: totals.total,
        proviso: data.proviso ?? defaultReceiptProviso(data.title),
        note: data.note === undefined ? (await listDocumentPresets(tx)).receipt?.note : data.note,
        recipientSnapshot: json(recipient),
        issuerSnapshot: json(issuer),
        subtotalByRate: json(
          Object.fromEntries(
            totals.rates.map(
              ({
                taxCategoryCode,
                ratePercent,
                reduced,
                taxable,
                lineCount,
                subtotal,
                amountExclusive,
                amountInclusive,
              }) => [
                taxCategoryCode,
                {
                  ratePercent,
                  reduced,
                  taxable,
                  lineCount,
                  subtotal,
                  amountExclusive,
                  amountInclusive,
                },
              ],
            ),
          ),
        ),
        taxByRate: json(
          Object.fromEntries(
            totals.rates.map(({ taxCategoryCode, taxAmount }) => [taxCategoryCode, taxAmount]),
          ),
        ),
        issuedBy: options.actor,
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "receipt.issue",
      entity: "receipt",
      entityId: row.id,
      after: { ...row, issuerSnapshot: issuerAuditSnapshot(issuer) },
    });
    return toView(row);
  });
}

export type ReceiptLinkSource = { kind: "invoice" | "sale"; id: string };

function matchesReceiptRates(receipt: Receipt, rates: ReturnType<typeof storedRates>): boolean {
  const saved = storedRates(receipt);
  return (
    saved.length === rates.length &&
    saved.every((rate) =>
      rates.some(
        (other) =>
          rate.taxCategoryCode === other.taxCategoryCode &&
          rate.ratePercent === other.ratePercent &&
          rate.amountInclusive === other.amountInclusive &&
          rate.taxAmount === other.taxAmount,
      ),
    )
  );
}

function matchesPaidInvoice(receipt: Receipt, invoice: Invoice, today: CalendarDate): boolean {
  return (
    !issueProblem(invoice, today) &&
    lastPaidOn(invoice) === fromDbDate(receipt.receivedOn) &&
    receiptAmount(invoice) === receipt.amount &&
    paymentsInForce(invoice).reduce((sum, p) => sum + BigInt(p.amount) + BigInt(p.fee), 0n) ===
      receipt.amount &&
    matchesReceiptRates(receipt, receiptRates(invoice))
  );
}

async function matchesPaidSale(
  db: Db,
  receipt: Receipt,
  sale: NonNullable<ReturnType<typeof paidSale>>,
) {
  if (sale.amount !== receipt.amount || sale.receivedOn !== fromDbDate(receipt.receivedOn))
    return false;
  const rates = await saleReceiptRates(db, sale);
  const saved = storedRates(receipt);
  return (
    saved.length === rates.length &&
    saved.every((rate) =>
      rates.some(
        ({ code, subtotal, tax }) =>
          rate.taxCategoryCode === code &&
          rate.ratePercent === subtotal.ratePercent &&
          rate.amountInclusive === subtotal.amountInclusive &&
          rate.taxAmount === tax,
      ),
    )
  );
}

export interface ReceiptLinkCandidate extends ReceiptLinkSource {
  label: string;
  recipient: string | null;
}

export async function listReceiptLinkCandidates(
  db: Db,
  receiptId: string,
  today = todayInJapan(),
): Promise<ReceiptLinkCandidate[]> {
  const receipt = await db.receipt.findUnique({ where: { id: receiptId } });
  if (!receipt?.standalone || receipt.voidedAt || receipt.invoiceId || receipt.journalEntryId)
    return [];
  const [invoices, entries] = await Promise.all([
    db.invoice.findMany({
      where: {
        docType: "invoice",
        status: "paid",
        total: { gte: receipt.amount },
        OR: [{ advance: true }, { journalEntry: { is: { status: "posted" } } }],
        receipts: { none: { voidedAt: null } },
      },
      include: { partner: { select: { name: true } } },
      orderBy: { issueDate: "desc" },
    }),
    db.journalEntry.findMany({
      where: {
        ...eligibleSales,
        entryDate: { lte: receipt.receivedOn },
        saleReceipts: { none: { voidedAt: null } },
      },
      select: saleSource,
      orderBy: { entryDate: "desc" },
    }),
  ]);
  const candidates: ReceiptLinkCandidate[] = invoices
    .filter((invoice) => matchesPaidInvoice(receipt, invoice, today))
    .map((invoice) => ({
      kind: "invoice",
      id: invoice.id,
      label: `請求書 ${invoice.number}${invoice.title ? " · " + invoice.title : ""}`,
      recipient: invoice.partner.name,
    }));
  for (const entry of entries) {
    const sale = paidSale(entry, today);
    if (sale && (await matchesPaidSale(db, receipt, sale))) {
      candidates.push({
        kind: "sale",
        id: sale.id,
        label: `売上 · ${sale.description}`,
        recipient: sale.recipientName,
      });
    }
  }
  return candidates;
}

async function linkReceiptEvidence(
  tx: Tx,
  receipt: Pick<Receipt, "invoiceId" | "journalEntryId">,
  invoice: Invoice | null,
  documentId: string,
  options: ActorOptions,
) {
  if (invoice) {
    await linkDocument(tx, { kind: "invoice", id: invoice.id, documentId }, options);
  }
  const entryIds = new Set(
    invoice ? paymentsInForce(invoice).map((payment) => payment.journalEntryId) : [],
  );
  if (receipt.journalEntryId) {
    entryIds.add(receipt.journalEntryId);
    const trade = await tx.manualOpenTrade.findFirst({
      where: {
        OR: [
          { journalEntryId: receipt.journalEntryId },
          { settlements: { some: { journalEntryId: receipt.journalEntryId } } },
        ],
      },
      select: {
        settlements: { where: { reversalEntryId: null }, select: { journalEntryId: true } },
      },
    });
    for (const payment of trade?.settlements ?? []) entryIds.add(payment.journalEntryId);
  }
  for (const entryId of entryIds) {
    await linkDocument(tx, { kind: "journal_entry", id: entryId, documentId }, options);
  }
}

/** Link an already issued and immutable standalone receipt to its confirmed payment. */
export async function linkStandaloneReceipt(
  db: Db,
  receiptId: string,
  source: ReceiptLinkSource,
  options: ActorOptions & { today?: CalendarDate },
): Promise<ReceiptView> {
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    const invoice = source.kind === "invoice" ? await lockInvoice(tx, source.id) : null;
    if (source.kind === "sale") await lockSaleSource(tx, source.id);
    await tx.$queryRaw`SELECT "id" FROM "receipt" WHERE "id" = ${receiptId} FOR UPDATE`;
    const receipt = await tx.receipt.findUnique({ where: { id: receiptId } });
    if (!receipt?.standalone || receipt.voidedAt)
      throw new SettingsError("有効な単独発行の領収書を選んでください");
    if (
      (invoice && receipt.invoiceId === source.id) ||
      (source.kind === "sale" && receipt.journalEntryId === source.id)
    )
      return toView(receipt);
    if (receipt.invoiceId || receipt.journalEntryId)
      throw new SettingsError("この領収書はすでに取引に紐づいています");
    const delivery = await tx.receiptDelivery.findUnique({
      where: { receiptId },
      select: { status: true },
    });
    if (delivery?.status === "processing" || delivery?.status === "uncertain")
      throw new SettingsError("領収書の送付結果を確かめてください");

    if (invoice) {
      await assertReceiptApprovalForIssue(tx, { sourceInvoiceId: invoice.id });
      const posted = await tx.journalEntry.count({
        where: { id: invoice.journalEntryId ?? "", status: "posted" },
      });
      if (
        (!posted && !invoice.advance) ||
        !matchesPaidInvoice(receipt, invoice, today) ||
        (await tx.receipt.count({ where: { invoiceId: invoice.id, voidedAt: null } }))
      )
        throw new SettingsError(
          "金額・入金日・税内訳が一致する未発行の入金済み請求書を選んでください",
        );
    } else {
      await assertReceiptApprovalForIssue(tx, { journalEntryId: source.id });
      const entry = await tx.journalEntry.findFirst({
        where: { ...eligibleSales, id: source.id },
        select: saleSource,
      });
      const sale = entry && paidSale(entry, today);
      if (!sale || sale.currentReceiptId || !(await matchesPaidSale(tx, receipt, sale)))
        throw new SettingsError(
          "金額・入金日・税内訳が一致する未発行の入金済み売上を選んでください",
        );
    }
    const row = await tx.receipt.update({
      where: { id: receiptId },
      data: invoice ? { invoiceId: invoice.id } : { journalEntryId: source.id },
    });
    if (receipt.pdfDocumentId)
      await linkReceiptEvidence(tx, row, invoice, receipt.pdfDocumentId, options);
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "receipt.link",
      entity: "receipt",
      entityId: receiptId,
      before: { invoiceId: null, journalEntryId: null },
      after: { invoiceId: row.invoiceId, journalEntryId: row.journalEntryId },
    });
    return toView(row);
  });
}

/**
 * 領収書を発行 (18 §15.1): a paid invoice gets a receipt of its total (the payments' applied amounts:
 * a fee the customer deducted is received in full), dated `issueDate` (on or after the last payment,
 * not after today, in a fiscal year), with the 但し書き (empty → 「<件名> の代金として」), the copies
 * of the invoice's recipient, issuer and totals per rate, and the next number `RC-<期>-<連番>`.
 * Refused while a receipt is in force (void it first).
 */
export async function issueReceipt(
  db: Db,
  invoiceId: string,
  input: ReceiptIssueInput,
  options: ActorOptions & { today?: CalendarDate; approvalId?: string; fromInvoicePage?: boolean },
): Promise<ReceiptView> {
  const data = receiptIssueSchema.parse(input);
  const today = options.today ?? todayInJapan();
  const result = await runInTransaction(db, async (tx) => {
    const invoice = await lockInvoice(tx, invoiceId);
    await assertReceiptApprovalForIssue(tx, { sourceInvoiceId: invoiceId }, options.approvalId);
    if (invoice.docType !== "invoice" || invoice.status !== "paid") {
      const state = INVOICE_STATUS_LABELS[invoice.status];
      throw new SettingsError(
        invoice.docType === "invoice" ? `${ONLY_PAID}（この請求書は${state}です）` : ONLY_PAID,
      );
    }
    const inForce = await tx.receipt.findFirst({
      where: { invoiceId, voidedAt: null },
      select: { number: true },
    });
    if (inForce) {
      throw new SettingsError(
        `領収書 ${inForce.number} を発行済みです。発行し直すには、先にその領収書を無効にしてください`,
      );
    }
    const payments = paymentsInForce(invoice);
    const receivedOn = lastPaidOn(invoice);
    const applied = payments.reduce(
      (sum, payment) => sum + BigInt(payment.amount) + BigInt(payment.fee),
      0n,
    );
    if (receivedOn === null || applied !== receiptAmount(invoice) || balanceOf(invoice) !== 0n) {
      throw new SettingsError(`${ONLY_PAID}。画面を読み込み直してください`);
    }
    const dateProblem = receiptDateProblem(data.issueDate, receivedOn, today);
    if (dateProblem) throw new SettingsError(dateProblem, { field: "issueDate" });
    const invoiceRecipient = readRecipientSnapshot(invoice.recipientSnapshot);
    const invoiceIssuer = readIssuerSnapshot(invoice.issuerSnapshot);
    if (!invoiceRecipient || !invoiceIssuer) {
      throw new SettingsError(
        "請求書の宛名と発行者の写しがありません。画面を読み込み直してください",
      );
    }
    const settings = await getInvoiceSettings(tx);
    const issuer: InvoiceIssuerSnapshot = {
      ...invoiceIssuer,
      sealImage: settings.issuer?.sealImage,
      logoImage: settings.issuer?.logoImage,
    };

    await lockNumbering(tx);
    const fiscalYear = options.approvalId
      ? await lockFiscalYearOn(tx, data.issueDate)
      : await fiscalYearOn(tx, data.issueDate);
    if (!fiscalYear) {
      throw new SettingsError(noFiscalYearMessage(data.issueDate), { field: "issueDate" });
    }
    if (options.fromInvoicePage && fiscalYear.status === "closed") {
      throw new SettingsError("領収書の発行日が決算済みの期に入っています");
    }
    assertApprovalIssuePeriod(fiscalYear, toDbDate(data.issueDate), options.approvalId);
    const number = await nextReceiptNumber(tx, fiscalYear);
    let row: Receipt;
    try {
      row = await tx.receipt.create({
        data: {
          id: newId(),
          invoiceId,
          number,
          issueDate: toDbDate(data.issueDate),
          receivedOn: toDbDate(receivedOn),
          amount: receiptAmount(invoice),
          proviso: data.proviso ?? receiptProviso(invoice),
          note: data.note === undefined ? (await listDocumentPresets(tx)).receipt?.note : data.note,
          recipientSnapshot: json({
            ...invoiceRecipient,
            contactName:
              data.recipientContactName === undefined
                ? invoiceRecipient.contactName
                : data.recipientContactName,
          }),
          issuerSnapshot: json(issuer),
          subtotalByRate: json(receiptRates(invoice).length ? invoice.subtotalByRate : {}),
          taxByRate: json(receiptRates(invoice).length ? invoice.taxByRate : {}),
          issuedBy: options.actor,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new SettingsError(
          "領収書を同時に発行しようとしました。画面を読み込み直して確かめてください",
        );
      }
      throw error;
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "receipt.issue",
      entity: "receipt",
      entityId: row.id,
      after: options.fromInvoicePage
        ? { invoiceId, number, amount: row.amount, source: "受取ページ" }
        : { ...row, issuerSnapshot: issuerAuditSnapshot(issuer) },
    });
    return toView(row);
  });
  return afterReceiptChange(db, result);
}

async function afterReceiptChange(db: Db, receipt: ReceiptView) {
  if (receipt.invoiceId && isCommitted(db) && process.env.NIHO_FINANCE_PAGE_URL) {
    const { syncInvoicePage } = await import("./invoice-pages");
    await syncInvoicePage(db, receipt.invoiceId).catch(() => undefined);
  }
  return receipt;
}

/** The sale that voiding this receipt also reverses: one recorded as it was issued, with 帳簿 off. */
export async function receiptSaleToReverse(
  db: Db,
  receipt: Pick<Receipt, "id" | "standalone" | "journalEntryId">,
): Promise<string | null> {
  const entryId = receipt.journalEntryId;
  if (!receipt.standalone || !entryId || (await booksEnabled(db))) return null;
  // A later link to an existing sale only appears in receipt.link.
  const issued = await db.auditLog.findFirst({
    where: {
      entity: "receipt",
      entityId: receipt.id,
      action: "receipt.issue",
      after: { path: ["journalEntryId"], equals: entryId },
    },
    select: { id: true },
  });
  return issued ? entryId : null;
}

async function reverseIssuedSale(tx: Tx, receipt: Receipt, reason: string, options: ActorOptions) {
  const entryId = await receiptSaleToReverse(tx, receipt);
  if (!entryId) return;
  const trade = await tx.manualOpenTrade.findUnique({
    where: { journalEntryId: entryId },
    select: { id: true, settlements: { where: { reversalEntryId: null }, select: { id: true } } },
  });
  if (trade) {
    for (const payment of trade.settlements)
      await cancelManualTradeSettlementInTransaction(tx, payment.id, reason, options);
    await cancelManualOpenTrade(tx, trade.id, reason, options);
  } else {
    await voidJournalEntryWithOpenDate(tx, entryId, { reason }, options);
  }
}

/**
 * 領収書を無効にする (18 §15.1): the receipt keeps its number with the reason; a new one can then be
 * issued (with a new number), and the invoice's payments can be cancelled again.
 */
export async function voidReceipt(
  db: Db,
  receiptId: string,
  input: ReceiptVoidInput,
  options: ActorOptions,
): Promise<ReceiptView> {
  const data = receiptVoidSchema.parse(input);
  const result = await runInTransaction(db, async (tx) => {
    const { row: current } = await lockReceipt(tx, receiptId);
    await assertNoDocumentMailSchedule(tx, { receiptId });
    const delivery = await tx.receiptDelivery.findUnique({ where: { receiptId } });
    if (delivery?.status === "processing" || delivery?.status === "uncertain") {
      throw new SettingsError("領収書の送付結果を確かめてください");
    }
    if (current.voidedAt !== null) {
      throw new SettingsError("この領収書はすでに無効です。画面を読み込み直してください");
    }
    const row = await tx.receipt.update({
      where: { id: receiptId },
      data: { voidedAt: new Date(), voidReason: data.reason },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "receipt.void",
      entity: "receipt",
      entityId: receiptId,
      before: { voidedAt: null },
      after: { voidedAt: row.voidedAt, voidReason: row.voidReason },
      reason: data.reason,
    });
    await reverseIssuedSale(tx, row, data.reason, options);
    return toView(row);
  });
  return afterReceiptChange(db, result);
}

/**
 * Ties the stored copy of an issued receipt's PDF (a document the app saved with
 * `source = generated`, 18 §15.3) to the receipt: `Receipt.pdfDocumentId` (set once; the DB trigger
 * refuses a second value) and the 証憑's links to the invoice and to its payments' entries in force.
 * A void receipt never changes. Attaching the same document again changes nothing.
 */
export async function attachReceiptPdf(
  db: Db,
  receiptId: string,
  input: { documentId: string },
  options: ActorOptions,
): Promise<ReceiptView> {
  return runInTransaction(db, async (tx) => {
    const { invoice, row: current } = await lockReceipt(tx, receiptId);
    if (current.voidedAt !== null) {
      throw new SettingsError("無効の領収書には PDF を保存できません");
    }
    if (current.pdfDocumentId === input.documentId) return toView(current);
    if (current.pdfDocumentId !== null) {
      throw new SettingsError("この領収書の PDF はすでに証憑に保存しています");
    }
    const delivery = await tx.receiptDelivery.findUnique({ where: { receiptId } });
    if (delivery?.status === "processing" || delivery?.status === "uncertain") {
      throw new SettingsError("領収書の送付結果を確かめてください");
    }
    await linkReceiptEvidence(tx, current, invoice, input.documentId, options);
    const row = await tx.receipt.update({
      where: { id: receiptId },
      data: { pdfDocumentId: input.documentId },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "receipt.attach_pdf",
      entity: "receipt",
      entityId: receiptId,
      before: { pdfDocumentId: null },
      after: { pdfDocumentId: input.documentId },
    });
    return toView(row);
  });
}
