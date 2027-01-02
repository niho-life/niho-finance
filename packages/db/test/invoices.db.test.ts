import {
  buildMonthlyTrend,
  buildFinancialStatements,
  buildConsumptionTaxSummary,
  resolveReportPeriod,
} from "@niho-finance/reports";
import {
  LedgerValidationError,
  RECEIPT_STAMP_HELP,
  RECEIPT_STAMP_NOTE,
  type CalendarDate,
} from "@niho-finance/ledger";
import type { Company, FiscalYear, PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { createHash, randomBytes } from "node:crypto";
import {
  attachInvoicePdf,
  saveInvoiceItem,
  previousInvoiceItems,
  registerPreviousInvoiceItems,
  createRecurringInvoice,
  applyInvoiceAdvance,
  refundInvoiceAdvance,
  decidePartnerDuplicate,
  getInvoiceReceipts,
  getReceiptPdfData,
  cancelInvoicePayment,
  createInvoiceDraft,
  saveDocumentPreset,
  listDocumentPresets,
  updateInvoiceLogo,
  addDocumentMailAttachment,
  listDocumentMailAttachments,
  matchDocumentMailAttachments,
  removeDocumentMailAttachment,
  createConsolidatedInvoice,
  copyPaymentNoticeDraft,
  registerPayable,
  payPayable,
  updatePayableWithholding,
  createPartner,
  createPaymentNoticeDraft,
  postPurchaseOrderPayable,
  listOrderPayments,
  createQuoteRevisionDraft,
  describeAuditTargets,
  discardInvoiceDraft,
  fromDbDate,
  getCompany,
  getDocumentDetail,
  getInvoiceDetail,
  getInvoiceSettings,
  issueInvoice,
  listInvoices,
  listSales,
  listReceivableInvoices,
  countOpenReceivableInvoices,
  reserveInvoiceMail,
  finishInvoiceMail,
  finishReceiptMail,
  markReceiptDelivered,
  reserveReceiptMail,
  resolveReceiptMail,
  resolveInvoiceMailAttempt,
  issueReceipt,
  loadDepositCandidates,
  loadReportSource,
  loadFinancialStatementsSource,
  loadAgingReport,
  exportInvoiceCsv,
  loadInvoiceDraftInput,
  loadInvoiceFormOptions,
  loadInvoiceHistory,
  loadInvoicesForDeposit,
  markInvoiceSent,
  newId,
  recordInvoicePayment,
  cancelIncomingDeposit,
  getDepositAllocationResult,
  reconcileIncomingDeposit,
  loadDepositReview,
  addPartnerPayerName,
  registerDocument,
  SettingsError,
  toDbDate,
  updateInvoiceBuildingName,
  updateInvoiceDraft,
  updateInvoiceSeal,
  updateInvoiceSettings,
  correctJournalEntry,
  getJournalEntryDetail,
  getManualOpenTrade,
  postSimpleEntry,
  reopenWalletTransaction,
  setSegmentActive,
  voidInvoice,
  voidJournalEntry,
  voidJournalEntryWithOpenDate,
  type InvoiceDraftInput,
  type InvoiceLineFormInput,
  type InvoicePaymentInput,
  type InvoiceRecord,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { fictionalCorporateNumber, rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";
import { lockSettings } from "../src/transaction";

const actor = "tester@example.com";
const options = { actor };

/** The fixture of 18 §3.2: 10% and 8% mixed, with a discount (prices without tax). */
const FIXTURE_LINES: InvoiceLineFormInput[] = [
  {
    date: "",
    name: "設計・開発 一式",
    quantity: "1",
    unit: "式",
    unitPrice: "100,000",
    taxCategoryCode: "sales_10",
  },
  {
    date: "",
    name: "保守（2 か月）",
    quantity: "2",
    unit: "月",
    unitPrice: "15005",
    taxCategoryCode: "sales_10",
  },
  {
    date: "",
    name: "打合せの飲料",
    quantity: "3",
    unit: "本",
    unitPrice: "345",
    taxCategoryCode: "sales_8r",
  },
  {
    date: "",
    name: "値引き",
    quantity: "1",
    unit: "",
    unitPrice: "-5,005",
    taxCategoryCode: "sales_10",
  },
];

function fixtureLine(
  index: number,
  overrides: Partial<InvoiceLineFormInput> = {},
): InvoiceLineFormInput {
  const line = FIXTURE_LINES[index];
  if (!line) throw new Error(`no fixture line ${index}`);
  return { ...line, ...overrides };
}

function ledgerErrors(error: unknown) {
  expect(error).toBeInstanceOf(LedgerValidationError);
  return (error as LedgerValidationError).errors.map(({ code, field }) => ({ code, field }));
}

function settingsError(error: unknown) {
  expect(error).toBeInstanceOf(SettingsError);
  const { message, field } = error as SettingsError;
  return { message, field };
}

/**
 * 請求 (18-invoicing): drafts, the issue with its number, copies and 売掛金 / 売上, payments and
 * their cancellation, voids, conversions and the list, on fiscal years of their own (第 51〜53 期)
 * far from the seeded year 1 and the other test files.
 */
describe.skipIf(!hasTestDatabase)("invoicing (請求)", () => {
  let prisma: PrismaClient;
  let refs: SeededRefs;
  /** 第 51 期: exempt, tax-inclusive. */
  let exemptYear: FiscalYear;
  /** 第 52 期: 本則課税, tax-exclusive. */
  let exclusiveYear: FiscalYear;
  let company: Company;
  let partnerId: string;
  let bankWalletId: string;
  let cardWalletId: string;

  beforeAll(async () => {
    prisma = testPrisma();
    refs = await seededRefs(prisma);
    exemptYear = await createFiscalYear(prisma, {
      no: 51,
      startDate: "2051-04-01",
      endDate: "2052-03-31",
    });
    exclusiveYear = await createFiscalYear(prisma, {
      no: 52,
      startDate: "2052-04-01",
      endDate: "2053-03-31",
      tax: { consumptionTax: "general", accountingMethod: "tax_exclusive" },
    });
    await createFiscalYear(prisma, {
      no: 53,
      startDate: "2053-04-01",
      endDate: "2054-03-31",
      lockedThrough: "2053-06-30",
    });
    await createFiscalYear(prisma, {
      no: 54,
      startDate: "2054-04-01",
      endDate: "2055-03-31",
    });
    company = await prisma.company.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
    // Start from a company without a registration (区分記載請求書); restored afterwards.
    await prisma.company.update({
      where: { id: company.id },
      data: { invoiceRegistrationNumber: null, invoiceRegisteredOn: null },
    });
    partnerId = (await prisma.partner.findFirstOrThrow({ where: { name: "架空デザイン合同会社" } }))
      .id;
    const wallets = new Map(
      (await prisma.wallet.findMany()).map((row) => [row.name, row.id] as const),
    );
    bankWalletId = wallets.get("架空銀行 普通") ?? "";
    cardWalletId = wallets.get("架空カード") ?? "";
  });

  afterAll(async () => {
    if (!company) return;
    await prisma.company.update({
      where: { id: company.id },
      data: {
        invoiceRegistrationNumber: company.invoiceRegistrationNumber,
        invoiceRegisteredOn: company.invoiceRegisteredOn,
        bankAccountForInvoice: company.bankAccountForInvoice ?? undefined,
      },
    });
  });

  const draftInput = (overrides: Partial<InvoiceDraftInput> = {}): InvoiceDraftInput => ({
    docType: "invoice",
    partnerId,
    title: "架空サイトの開発",
    issueDate: "2051-06-01",
    dueDate: "",
    pricesIncludeTax: false,
    note: "",
    revenueAccountId: "",
    segmentId: "",
    sourceInvoiceId: "",
    lines: FIXTURE_LINES,
    ...overrides,
  });

  async function issued(overrides: Partial<InvoiceDraftInput> = {}): Promise<InvoiceRecord> {
    const draft = await createInvoiceDraft(prisma, draftInput(overrides), options);
    return issueInvoice(prisma, draft.id, options);
  }

  const payment = (overrides: Partial<InvoicePaymentInput> = {}): InvoicePaymentInput => ({
    paidOn: "2052-06-20",
    walletId: bankWalletId,
    amount: "100,000",
    fee: "",
    walletTransactionId: "",
    ...overrides,
  });

  async function entryLines(entryId: string) {
    const lines = await prisma.journalLine.findMany({
      where: { journalEntryId: entryId },
      orderBy: { lineNo: "asc" },
      include: { account: { select: { code: true } } },
    });
    return lines.map((line) => [
      line.side,
      line.account.code,
      line.amount,
      line.taxCategoryCode,
      line.taxAmount,
    ]);
  }

  async function storedPayments(invoiceId: string) {
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    return row.payments as {
      id: string;
      kind?: string;
      journalEntryId: string;
      applicationEntryId?: string;
      cancelledAt: string | null;
    }[];
  }

  async function statementLine(amount: bigint, txnDate: CalendarDate, walletId = bankWalletId) {
    return prisma.walletTransaction.create({
      data: {
        id: newId(),
        walletId,
        txnDate: toDbDate(txnDate),
        amount,
        descriptionRaw: "フリコミ カクウデザイン",
        externalId: `invoice-test-${newId()}`,
      },
    });
  }

  it("saves a draft with the totals of 18 §3.2 and issues it: number, copies, 売掛金 / 売上", async () => {
    const draft = await createInvoiceDraft(prisma, draftInput(), options);
    expect(draft).toMatchObject({
      docType: "invoice",
      status: "draft",
      total: 138_622n,
      balance: 138_622n,
      journalEntryId: null,
    });
    expect(draft.number).toBe(`INV-draft-${draft.id}`);
    expect(draft.dueDate).toBeNull();

    const stored = await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    // 10% 125,005 → 12,500 once (per line it would be 12,501); 8% 1,035 → 82.
    expect(stored.subtotalByRate).toEqual({
      sales_10: {
        ratePercent: 10,
        reduced: false,
        taxable: true,
        lineCount: 3,
        subtotal: "125005",
        amountExclusive: "125005",
        amountInclusive: "137505",
      },
      sales_8r: {
        ratePercent: 8,
        reduced: true,
        taxable: true,
        lineCount: 1,
        subtotal: "1035",
        amountExclusive: "1035",
        amountInclusive: "1117",
      },
    });
    expect(stored.taxByRate).toEqual({ sales_10: "12500", sales_8r: "82" });
    expect(stored.total).toBe(138_622n);
    expect(stored.lines).toEqual([
      {
        kind: "amount",
        date: null,
        name: "設計・開発 一式",
        quantity: "1",
        unit: "式",
        unitPrice: "100000",
        taxCategoryCode: "sales_10",
        amount: "100000",
      },
      {
        kind: "amount",
        date: null,
        name: "保守（2 か月）",
        quantity: "2",
        unit: "月",
        unitPrice: "15005",
        taxCategoryCode: "sales_10",
        amount: "30010",
      },
      {
        kind: "amount",
        date: null,
        name: "打合せの飲料",
        quantity: "3",
        unit: "本",
        unitPrice: "345",
        taxCategoryCode: "sales_8r",
        amount: "1035",
      },
      {
        kind: "amount",
        date: null,
        name: "値引き",
        quantity: "1",
        unit: null,
        unitPrice: "-5005",
        taxCategoryCode: "sales_10",
        amount: "-5005",
      },
    ]);
    expect(stored).toMatchObject({
      revenueAccountId: refs.account("4040"),
      segmentId: refs.segment("contract"),
      issuerSnapshot: null,
      recipientSnapshot: null,
    });

    const before = await getInvoiceDetail(prisma, draft.id, { today: "2051-06-01" });
    expect(before).toMatchObject({
      qualified: false,
      plannedNumber: "INV-2051-0001",
      checklist: { qualified: false, ready: true },
      issuer: { name: company.name, invoiceRegistrationNumber: null, bankAccount: null },
      recipient: { name: "架空デザイン合同会社" },
      actions: {
        canEdit: true,
        canIssue: true,
        canDiscard: true,
        canSend: false,
        canPay: false,
        canVoid: false,
      },
    });

    const result = await issueInvoice(prisma, draft.id, options);
    expect(result).toMatchObject({
      number: "INV-2051-0001",
      status: "issued",
      total: 138_622n,
      balance: 138_622n,
    });
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.issuedAt).not.toBeNull();
    expect(row.issuerSnapshot).toEqual({
      name: company.name,
      address: company.address,
      buildingName: null,
      representative: company.representative,
      contactName: null,
      invoiceRegistrationNumber: null,
      invoiceRegisteredOn: null,
      qualified: false,
      bankAccount: null,
    });
    expect(row.recipientSnapshot).toEqual({
      name: "架空デザイン合同会社",
      address: null,
      contactName: null,
      honorific: "company",
    });

    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: result.journalEntryId ?? "" },
    });
    expect(entry).toMatchObject({
      fiscalYearId: exemptYear.id,
      kind: "normal",
      sourceKind: "invoice",
      sourceId: draft.id,
      description: "請求書 INV-2051-0001 架空デザイン合同会社",
    });
    expect(fromDbDate(entry.entryDate)).toBe("2051-06-01");
    // 税込経理: the revenue lines carry the tax-inclusive amounts with the document's taxes.
    expect(await entryLines(entry.id)).toEqual([
      ["debit", "1200", 138_622n, "na", 0n],
      ["credit", "4040", 137_505n, "sales_10", 12_500n],
      ["credit", "4040", 1_117n, "sales_8r", 82n],
    ]);

    const detail = await getInvoiceDetail(prisma, draft.id, { today: "2051-06-02" });
    expect(detail).toMatchObject({
      number: "INV-2051-0001",
      status: "issued",
      total: 138_622n,
      taxTotal: 12_582n,
      balance: 138_622n,
      hasReducedRate: true,
      overdue: false,
      checklist: null,
      plannedNumber: null,
      journalEntry: { id: entry.id, no: entry.no, voided: false, reversal: null },
      revenueAccount: { code: "4040" },
      segment: { code: "contract" },
      actions: {
        canEdit: false,
        canIssue: false,
        canSend: true,
        canPay: true,
        canVoid: true,
        blocked: { edit: "発行済みのため編集できません。直すには無効にして複製します" },
        convertTo: [],
      },
    });
    expect(detail?.rates.map((rate) => [rate.label, rate.amountInclusive, rate.taxAmount])).toEqual(
      [
        ["10%", 137_505n, 12_500n],
        ["8%（軽減）", 1_117n, 82n],
      ],
    );
    expect(
      detail?.lines
        .filter((line) => line.kind === "amount")
        .map((line) => [line.quantity, line.amount, line.reduced]),
    ).toEqual([
      ["1", 100_000n, false],
      ["2", 30_010n, false],
      ["3", 1_035n, true],
      ["1", -5_005n, false],
    ]);
  });

  it("keeps text rows out of totals and freezes the document fields on issue", async () => {
    const draft = await createInvoiceDraft(
      prisma,
      draftInput({
        issueDate: "2054-06-01",
        recipientHonorific: "individual",
        paymentMethod: "bank_transfer",
        issuerContactName: "架空担当",
        internalMemo: "社内だけの確認メモ",
        lines: [{ kind: "text", date: "", name: "作業内容の補足" }, ...FIXTURE_LINES],
      }),
      options,
    );
    expect(draft.total).toBe(138_622n);
    const before = await getInvoiceDetail(prisma, draft.id, { today: "2054-06-01" });
    expect(before).toMatchObject({
      internalMemo: "社内だけの確認メモ",
      paymentMethod: "bank_transfer",
      issuerContactName: "架空担当",
      recipient: { honorific: "individual" },
    });
    expect(before?.lines.slice(0, 2)).toMatchObject([
      { kind: "text", name: "作業内容の補足" },
      { kind: "amount" },
    ]);

    await issueInvoice(prisma, draft.id, options);
    const after = await getInvoiceDetail(prisma, draft.id, { today: "2054-06-02" });
    expect(after).toMatchObject({
      internalMemo: "社内だけの確認メモ",
      paymentMethod: "bank_transfer",
      recipient: { honorific: "individual" },
      issuer: { contactName: "架空担当" },
    });
    expect(after?.lines.slice(0, 2)).toMatchObject([
      { kind: "text", name: "作業内容の補足" },
      { kind: "amount" },
    ]);

    const textOnly = await createInvoiceDraft(
      prisma,
      draftInput({
        issueDate: "2054-06-01",
        lines: [{ kind: "text", date: "", name: "作業内容の補足" }],
      }),
      options,
    );
    expect(textOnly.total).toBe(0n);
    expect(
      settingsError(await rejectionOf(issueInvoice(prisma, textOnly.id, options))).message,
    ).toBe("請求書の発行には金額のある行を 1 行以上入れてください");
  });

  it("books tax-exclusive amounts and 仮受消費税 in a tax-exclusive year", async () => {
    const result = await issued({ issueDate: "2052-06-01", dueDate: "2052-07-31" });
    expect(result.number).toBe("INV-2052-0001");
    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: result.journalEntryId ?? "" },
    });
    expect(entry.fiscalYearId).toBe(exclusiveYear.id);
    expect(await entryLines(entry.id)).toEqual([
      ["debit", "1200", 138_622n, "na", 0n],
      ["credit", "4040", 125_005n, "sales_10", 12_500n],
      ["credit", "4040", 1_035n, "sales_8r", 82n],
      ["credit", "2310", 12_582n, "na", 0n],
    ]);

    // Tax-inclusive unit prices: the tax is taken out of the rate's total once.
    const inclusive = await createInvoiceDraft(
      prisma,
      draftInput({
        issueDate: "2052-06-02",
        dueDate: "",
        pricesIncludeTax: "true",
        lines: [fixtureLine(0, { quantity: "1", unitPrice: "11,000" })],
      }),
      options,
    );
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: inclusive.id } });
    expect(row.pricesIncludeTax).toBe(true);
    expect(row.subtotalByRate).toMatchObject({
      sales_10: { subtotal: "11000", amountExclusive: "10000", amountInclusive: "11000" },
    });
    expect(row.taxByRate).toEqual({ sales_10: "1000" });
    expect(row.total).toBe(11_000n);
  });

  it("numbers per type and fiscal year without gaps: void numbers count", async () => {
    const second = await issued({ issueDate: "2051-06-10" });
    expect(second.number).toBe("INV-2051-0002");
    await voidInvoice(prisma, second.id, { reason: "宛先の誤り" }, options);
    const third = await issued({ issueDate: "2051-06-11" });
    expect(third.number).toBe("INV-2051-0003");

    const quote = await issued({ docType: "quote", issueDate: "2051-06-12" });
    expect(quote).toMatchObject({ number: "QT-2051-0001", journalEntryId: null });
    const delivery = await issued({
      docType: "delivery",
      issueDate: "2051-06-12",
      dueDate: "2051-07-12",
    });
    expect(delivery).toMatchObject({ number: "DN-2051-0001", dueDate: null });
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(row).toMatchObject({ revenueAccountId: null, segmentId: null });
    expect(row.issuerSnapshot).toMatchObject({ bankAccount: null });

    // A draft's planned number is not reserved: an issue in between moves it.
    const waiting = await createInvoiceDraft(
      prisma,
      draftInput({ issueDate: "2051-06-20" }),
      options,
    );
    const planned = (await getInvoiceDetail(prisma, waiting.id, { today: "2051-06-20" }))
      ?.plannedNumber;
    expect(planned).toBe("INV-2051-0004");
    expect((await issued({ issueDate: "2051-06-13" })).number).toBe("INV-2051-0004");
    expect((await issueInvoice(prisma, waiting.id, options)).number).toBe("INV-2051-0005");
  });

  it("never rewrites an issued document: the app and the DB trigger refuse", async () => {
    const result = await issued({ issueDate: "2051-06-15" });
    const edit = await rejectionOf(
      updateInvoiceDraft(prisma, result.id, draftInput({ title: "書き換え" }), options),
    );
    expect(settingsError(edit).message).toBe(
      "発行済みのため編集できません。直すには無効にして複製します",
    );
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "title" = '書き換え' WHERE "id" = ${result.id}`,
    ).rejects.toThrow(/ledger guard: invoice .* its body is immutable/);
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "total" = 1 WHERE "id" = ${result.id}`,
    ).rejects.toThrow(/its body is immutable/);
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "recipient_contact_name" = '架空担当' WHERE "id" = ${result.id}`,
    ).rejects.toThrow(/its body is immutable/);
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "status" = 'draft' WHERE "id" = ${result.id}`,
    ).rejects.toThrow(/cannot go back to draft/);
    await expect(
      prisma.$executeRaw`DELETE FROM "invoice" WHERE "id" = ${result.id}`,
    ).rejects.toThrow(/ledger guard: invoice .* cannot be deleted/);
    await expect(prisma.$executeRawUnsafe(`TRUNCATE "invoice" CASCADE`)).rejects.toThrow(
      /TRUNCATE on invoice is not allowed/,
    );
    // The state columns may change after the issue (送付).
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "sent_to" = 'a@example.com' WHERE "id" = ${result.id}`,
    ).resolves.toBe(1);

    // A draft's body is free; it is still never deleted.
    const draft = await createInvoiceDraft(prisma, draftInput(), options);
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "title" = '下書きの件名' WHERE "id" = ${draft.id}`,
    ).resolves.toBe(1);
    await expect(
      prisma.$executeRaw`DELETE FROM "invoice" WHERE "id" = ${draft.id}`,
    ).rejects.toThrow(/cannot be deleted/);

    // A void document never changes again.
    await voidInvoice(prisma, result.id, { reason: "テスト" }, options);
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "sent_to" = 'b@example.com' WHERE "id" = ${result.id}`,
    ).rejects.toThrow(/is void and cannot change/);
  });

  it("edits a draft (totals recomputed) and discards it logically", async () => {
    const draft = await createInvoiceDraft(prisma, draftInput(), options);
    const edited = await updateInvoiceDraft(
      prisma,
      draft.id,
      draftInput({
        docType: "quote",
        title: "保守のみ",
        lines: [fixtureLine(1)],
      }),
      options,
    );
    // The type never changes on an edit.
    expect(edited).toMatchObject({ docType: "invoice", total: 33_011n });
    // Saving the same body again writes nothing.
    await updateInvoiceDraft(
      prisma,
      draft.id,
      draftInput({ title: "保守のみ", lines: [fixtureLine(1)] }),
      options,
    );
    const history = await loadInvoiceHistory(prisma, draft.id);
    expect(history.map((row) => row.action)).toEqual(["invoice.create", "invoice.update"]);

    const discarded = await discardInvoiceDraft(prisma, draft.id, options);
    expect(discarded).toMatchObject({ status: "void", number: `INV-draft-${draft.id}` });
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row).toMatchObject({ status: "void", voidReason: "下書きを破棄" });
    expect(row.voidedAt).not.toBeNull();
    expect(
      settingsError(await rejectionOf(discardInvoiceDraft(prisma, draft.id, options))).message,
    ).toMatch(/すでに破棄/);
    expect(
      settingsError(await rejectionOf(issueInvoice(prisma, draft.id, options))).message,
    ).toMatch(/無効の書類は発行できません/);
  });

  it("keeps an existing draft editable when its segment is disabled", async () => {
    const rollback = new Error("ROLLBACK_DISABLED_INVOICE_SEGMENT_CASE");
    const result = prisma.$transaction(async (tx) => {
      const segmentId = refs.segment("platform");
      const otherSegmentId = refs.segment("contract");
      const draft = await createInvoiceDraft(tx, draftInput({ segmentId }), options);
      await setSegmentActive(tx, { id: segmentId, isActive: false }, options);
      await setSegmentActive(tx, { id: otherSegmentId, isActive: false }, options);

      await updateInvoiceDraft(
        tx,
        draft.id,
        draftInput({ segmentId, title: "無効化後に更新した件名" }),
        options,
      );
      expect((await loadInvoiceDraftInput(tx, draft.id))?.values.title).toBe(
        "無効化後に更新した件名",
      );
      await expect(
        updateInvoiceDraft(tx, draft.id, draftInput({ segmentId: otherSegmentId }), options),
      ).rejects.toMatchObject({ field: "segmentId" });

      throw rollback;
    });
    await expect(result).rejects.toBe(rollback);
  });

  it("records edits and removal of the addressee contact without other changes", async () => {
    const input = draftInput({ docType: "quote" });
    const draft = await createInvoiceDraft(prisma, input, options);
    await updateInvoiceDraft(
      prisma,
      draft.id,
      { ...input, recipientContactName: "　架空受付 " },
      options,
    );
    expect((await loadInvoiceDraftInput(prisma, draft.id))?.values.recipientContactName).toBe(
      "架空受付",
    );
    await updateInvoiceDraft(prisma, draft.id, input, options);
    const view = { today: "2051-06-15" } as const;
    expect(await getInvoiceDetail(prisma, draft.id, view)).toMatchObject({
      recipient: { contactName: "架空受付" },
    });
    await updateInvoiceDraft(prisma, draft.id, { ...input, recipientContactName: "　" }, options);
    expect(await getInvoiceDetail(prisma, draft.id, view)).toMatchObject({
      recipient: { contactName: null },
    });
    const history = await loadInvoiceHistory(prisma, draft.id);
    expect(history.map((row) => row.action)).toEqual([
      "invoice.create",
      "invoice.update",
      "invoice.update",
    ]);
  });

  it("validates the form: quantities, sales categories, dates, partners and accounts", async () => {
    const zod = async (input: InvoiceDraftInput) => {
      const error = await rejectionOf(createInvoiceDraft(prisma, input, options));
      expect(error).toBeInstanceOf(ZodError);
      return (error as ZodError).issues.map(({ path, message }) => ({ path, message }));
    };
    expect(await zod(draftInput({ lines: [fixtureLine(0, { quantity: "0" })] }))).toContainEqual({
      path: ["lines", 0, "quantity"],
      message: "数量は 0 より大きい数（小数 2 桁まで）にしてください",
    });
    expect(
      await zod(draftInput({ lines: [fixtureLine(0, { quantity: "1.234" })] })),
    ).toContainEqual(expect.objectContaining({ path: ["lines", 0, "quantity"] }));
    expect(
      await zod(draftInput({ lines: [fixtureLine(0, { taxCategoryCode: "purchase_10" })] })),
    ).toContainEqual({
      path: ["lines", 0, "taxCategoryCode"],
      message: "税区分は売上の税区分から選んでください",
    });
    expect(await zod(draftInput({ lines: [] }))).toContainEqual({
      path: ["lines"],
      message: "行は 1 行以上にしてください",
    });
    expect(await zod(draftInput({ dueDate: "2051-05-31" }))).toContainEqual({
      path: ["dueDate"],
      message: "期限は発行日以後にしてください",
    });

    const inactive = await prisma.partner.create({
      data: { id: newId(), name: "架空休止株式会社", kind: "customer", isActive: false },
    });
    expect(
      settingsError(
        await rejectionOf(
          createInvoiceDraft(prisma, draftInput({ partnerId: inactive.id }), options),
        ),
      ),
    ).toEqual({
      message:
        "取引先「架空休止株式会社」は無効です。有効な取引先を選ぶか、設定 › 取引先 で有効にしてください",
      field: "partnerId",
    });
    expect(
      settingsError(
        await rejectionOf(
          createInvoiceDraft(
            prisma,
            draftInput({ revenueAccountId: refs.account("1100") }),
            options,
          ),
        ),
      ),
    ).toEqual({ message: "売上の科目は収益の科目から選んでください", field: "revenueAccountId" });

    // The choices of the form: customers (not vendors), revenue accounts, the defaults.
    const choices = await loadInvoiceFormOptions(prisma);
    expect(choices.partners.map((partner) => partner.name)).toContain("架空デザイン合同会社");
    expect(choices.partners.map((partner) => partner.name)).not.toContain("架空クラウド株式会社");
    expect(choices.revenueAccounts.every((account) => account.code.startsWith("4"))).toBe(true);
    expect(choices.taxCategories.map((category) => category.code)).toEqual([
      "sales_10",
      "sales_8r",
      "sales_1r",
      "sales_exempt",
      "sales_out",
      "sales_export",
    ]);
    expect(choices.defaults).toEqual({
      revenueAccountId: refs.account("4040"),
      segmentId: refs.segment("contract"),
      taxCategoryCode: "sales_10",
    });
  });

  it("registers payments: partial, with a fee (支払手数料・仮払消費税), from a statement line, and cancels them", async () => {
    const invoice = await issued({ issueDate: "2052-06-01", dueDate: "2052-07-31" });

    // A partial payment lowers the balance only.
    const partial = await recordInvoicePayment(prisma, invoice.id, payment(), options);
    expect(partial).toMatchObject({ status: "issued", balance: 38_622n });
    const [first] = await storedPayments(invoice.id);
    expect(await entryLines(first?.journalEntryId ?? "")).toEqual([
      ["debit", "1100", 100_000n, "na", 0n],
      ["credit", "1200", 100_000n, "na", 0n],
    ]);
    const firstEntry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: first?.journalEntryId ?? "" },
    });
    expect(firstEntry).toMatchObject({
      sourceKind: "invoice",
      sourceId: invoice.id,
      description: `入金 ${invoice.number} 架空デザイン合同会社`,
    });

    expect(
      settingsError(
        await rejectionOf(
          recordInvoicePayment(prisma, invoice.id, payment({ paidOn: "2052-05-31" }), options),
        ),
      ),
    ).toEqual({ message: "入金日は発行日以後にしてください", field: "paidOn" });
    expect(
      settingsError(
        await rejectionOf(
          recordInvoicePayment(
            prisma,
            invoice.id,
            payment({ amount: "38,622", fee: "1" }),
            options,
          ),
        ),
      ),
    ).toEqual({
      message: "入金額と手数料の合計が残高 38,622 円を超えています",
      field: "amount",
    });

    // The rest with the transfer fee the customer deducted: the balance reaches 0.
    const paid = await recordInvoicePayment(
      prisma,
      invoice.id,
      payment({ paidOn: "2052-06-25", amount: "38,182", fee: "440" }),
      options,
    );
    expect(paid).toMatchObject({ status: "paid", balance: 0n });
    const [, second] = await storedPayments(invoice.id);
    expect(await entryLines(second?.journalEntryId ?? "")).toEqual([
      ["debit", "1100", 38_182n, "na", 0n],
      ["debit", "5400", 400n, "purchase_10", 40n],
      ["debit", "1400", 40n, "na", 0n],
      ["credit", "1200", 38_622n, "na", 0n],
    ]);
    const feeLine = await prisma.journalLine.findFirstOrThrow({
      where: { journalEntryId: second?.journalEntryId ?? "", lineNo: 2 },
    });
    expect(feeLine.segmentId).toBe(refs.segment("contract"));
    expect(
      settingsError(await rejectionOf(recordInvoicePayment(prisma, invoice.id, payment(), options)))
        .message,
    ).toMatch(/入金済み/);

    // A paid invoice records its first sending and stays paid.
    const sent = await markInvoiceSent(
      prisma,
      invoice.id,
      { sentTo: "billing@example.com" },
      options,
    );
    expect(sent.status).toBe("paid");
    expect(sent.sentAt).not.toBeNull();
    await expect(markInvoiceSent(prisma, invoice.id, { sentTo: "" }, options)).rejects.toThrow(
      /送付の記録があります/,
    );

    // Cancelling the payment reverses its entry; a sent invoice returns to 送付済み.
    const cancelled = await cancelInvoicePayment(
      prisma,
      invoice.id,
      { paymentId: second?.id ?? "", reason: "金額の誤り" },
      options,
    );
    expect(cancelled).toMatchObject({ status: "sent", balance: 38_622n });
    const voidedEntry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: second?.journalEntryId ?? "" },
      include: { reversal: true },
    });
    expect(voidedEntry).toMatchObject({ status: "voided", voidReason: "金額の誤り" });
    expect(voidedEntry.reversal?.kind).toBe("reversal");
    const afterCancel = await storedPayments(invoice.id);
    expect(afterCancel[1]).toMatchObject({
      cancelReason: "金額の誤り",
      reversalEntryId: voidedEntry.reversal?.id,
    });
    expect(afterCancel[1]?.cancelledAt).not.toBeNull();
    await expect(
      cancelInvoicePayment(
        prisma,
        invoice.id,
        { paymentId: second?.id ?? "", reason: "二度目" },
        options,
      ),
    ).rejects.toThrow(/取消済み/);

    // From a statement line: the closest deposits are offered, the line becomes registered.
    const exact = await statementLine(38_622n, "2052-07-01");
    const smaller = await statementLine(30_000n, "2052-07-02");
    const larger = await statementLine(50_000n, "2052-07-03");
    const candidates = await loadDepositCandidates(prisma, invoice.id);
    expect(candidates[0]).toMatchObject({
      id: exact.id,
      walletName: "架空銀行 普通",
      txnDate: "2052-07-01",
      amount: 38_622n,
      difference: 0n,
    });
    expect(candidates.findIndex((row) => row.id === smaller.id)).toBeGreaterThan(0);
    expect(candidates.some((row) => row.id === larger.id)).toBe(false);

    expect(
      settingsError(
        await rejectionOf(
          recordInvoicePayment(
            prisma,
            invoice.id,
            payment({ walletTransactionId: exact.id, walletId: cardWalletId }),
            options,
          ),
        ),
      ).field,
    ).toBe("walletId");
    // The line's date, wallet and amount are used, whatever the form said.
    const fromLine = await recordInvoicePayment(
      prisma,
      invoice.id,
      payment({ walletTransactionId: exact.id, paidOn: "2052-06-30", amount: "1" }),
      options,
    );
    expect(fromLine).toMatchObject({ status: "paid", balance: 0n });
    const third = (await storedPayments(invoice.id))[2] as unknown as {
      id: string;
      paidOn: string;
      amount: string;
      walletTransactionId: string;
      journalEntryId: string;
    };
    expect(third).toMatchObject({
      paidOn: "2052-07-01",
      amount: "38622",
      walletTransactionId: exact.id,
    });
    expect(
      await prisma.walletTransaction.findUniqueOrThrow({ where: { id: exact.id } }),
    ).toMatchObject({ status: "registered", journalEntryId: third.journalEntryId });
    const lineAudit = await prisma.auditLog.findMany({
      where: { entity: "wallet_transaction", entityId: exact.id },
      orderBy: [{ at: "asc" }, { id: "asc" }],
    });
    expect(lineAudit.map((row) => row.action)).toEqual(["wallet_transaction.register"]);

    // Cancelling it puts the line back to pending.
    await cancelInvoicePayment(
      prisma,
      invoice.id,
      { paymentId: third.id, reason: "別の請求の入金" },
      options,
    );
    expect(
      await prisma.walletTransaction.findUniqueOrThrow({ where: { id: exact.id } }),
    ).toMatchObject({ status: "pending", journalEntryId: null });

    const detail = await getInvoiceDetail(prisma, invoice.id, { today: "2052-08-01" });
    expect(detail).toMatchObject({
      status: "sent",
      balance: 38_622n,
      overdue: true,
      overdueDays: 1,
      sentTo: "billing@example.com",
      actions: {
        canPay: true,
        canVoid: false,
        blocked: { void: "入金が残っています。先に入金を取り消してください" },
      },
    });
    expect(
      detail?.payments.map((row) => [row.walletName, row.applied, row.cancelled, row.cancelReason]),
    ).toEqual([
      ["架空銀行 普通", 100_000n, false, null],
      ["架空銀行 普通", 38_622n, true, "金額の誤り"],
      ["架空銀行 普通", 38_622n, true, "別の請求の入金"],
    ]);
    expect(detail?.payments[1]?.reversalEntry?.no).toBe(voidedEntry.reversal?.no);

    // A payment in force keeps the invoice from being voided.
    expect(
      settingsError(
        await rejectionOf(voidInvoice(prisma, invoice.id, { reason: "取りやめ" }, options)),
      ).message,
    ).toBe("入金が残っています。先に入金を取り消してください");
  });

  it("voids an invoice with the reversal of its 売掛金 entry; the number stays", async () => {
    const invoice = await issued({ issueDate: "2051-07-01" });
    const voided = await voidInvoice(prisma, invoice.id, { reason: "取引の取りやめ" }, options);
    expect(voided).toMatchObject({ status: "void", number: invoice.number });
    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: invoice.journalEntryId ?? "" },
      include: { reversal: true },
    });
    expect(entry).toMatchObject({ status: "voided", voidReason: "取引の取りやめ" });
    expect(entry.reversal).toMatchObject({ kind: "reversal", reversalOfId: entry.id });
    expect(fromDbDate(entry.reversal?.entryDate ?? new Date(0))).toBe("2051-07-01");

    const detail = await getInvoiceDetail(prisma, invoice.id, { today: "2051-07-02" });
    expect(detail).toMatchObject({
      status: "void",
      voidReason: "取引の取りやめ",
      journalEntry: { voided: true, reversal: { id: entry.reversal?.id } },
      actions: { canVoid: false, canPay: false, canSend: false, canEdit: false },
    });
    await expect(voidInvoice(prisma, invoice.id, { reason: "二度目" }, options)).rejects.toThrow(
      /すでに無効/,
    );
    await expect(voidInvoice(prisma, invoice.id, { reason: " " }, options)).rejects.toBeInstanceOf(
      ZodError,
    );
  });

  it("takes no payment once the 売掛金 entry was voided outside the invoice (an internal path), but voids", async () => {
    const invoice = await issued({ issueDate: "2051-07-05" });
    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: invoice.journalEntryId ?? "" },
    });
    // The screens cannot void it any more (decision 2026-10-29); the ledger's own void still can.
    await voidJournalEntry(prisma, entry.id, { reason: "内部の取消", actor });
    const message = `売掛金の仕訳 No. ${entry.no} が取消済みです。書類を無効にして、必要なら複製して発行し直してください`;
    expect(
      settingsError(
        await rejectionOf(
          recordInvoicePayment(prisma, invoice.id, payment({ paidOn: "2051-07-10" }), options),
        ),
      ),
    ).toEqual({ message, field: undefined });
    const detail = await getInvoiceDetail(prisma, invoice.id, { today: "2051-07-10" });
    expect(detail?.actions).toMatchObject({
      canPay: false,
      canVoid: true,
      blocked: { pay: message },
    });

    // Voiding the document keeps the reversal made outside it.
    const voided = await voidInvoice(
      prisma,
      invoice.id,
      { reason: "仕訳の取消に合わせる" },
      options,
    );
    expect(voided.status).toBe("void");
    const reversals = await prisma.journalEntry.findMany({ where: { reversalOfId: entry.id } });
    expect(reversals).toHaveLength(1);
    const history = await loadInvoiceHistory(prisma, invoice.id);
    expect(history.at(-1)?.after).toMatchObject({
      status: "void",
      reversalEntryId: reversals[0]?.id,
    });
  });

  it("converts an issued quote into an invoice and a delivery note; refuses other sources", async () => {
    const draftQuote = await createInvoiceDraft(prisma, draftInput({ docType: "quote" }), options);
    expect(
      settingsError(
        await rejectionOf(
          createInvoiceDraft(prisma, draftInput({ sourceInvoiceId: draftQuote.id }), options),
        ),
      ),
    ).toEqual({
      message: "変換元の見積書は下書きです。発行してから請求書を作ってください",
      field: "sourceInvoiceId",
    });

    const quote = await issued({
      docType: "quote",
      issueDate: "2051-08-01",
      recipientContactName: "架空担当",
    });
    const source = await loadInvoiceDraftInput(prisma, quote.id);
    expect(source?.values.recipientContactName).toBe("架空担当");
    const invoice = await createInvoiceDraft(
      prisma,
      draftInput({
        issueDate: "2051-08-10",
        sourceInvoiceId: quote.id,
        recipientContactName: source?.values.recipientContactName,
      }),
      options,
    );
    const delivery = await createInvoiceDraft(
      prisma,
      draftInput({ docType: "delivery", issueDate: "2051-08-05", sourceInvoiceId: quote.id }),
      options,
    );
    const issuedInvoice = await issueInvoice(prisma, invoice.id, options);
    expect(
      settingsError(
        await rejectionOf(
          createInvoiceDraft(prisma, draftInput({ sourceInvoiceId: issuedInvoice.id }), options),
        ),
      ),
    ).toEqual({
      message:
        "請求書から請求書は作れません。見積書から納品書・請求書を、納品書から請求書を作れます",
      field: "sourceInvoiceId",
    });

    const quoteDetail = await getInvoiceDetail(prisma, quote.id, { today: "2051-08-10" });
    expect(quoteDetail?.recipient.contactName).toBe("架空担当");
    expect(quoteDetail?.actions.convertTo).toEqual(["delivery"]);
    expect(quoteDetail?.convertedTo.map((ref) => ref.id)).toEqual([invoice.id, delivery.id]);
    await discardInvoiceDraft(prisma, delivery.id, options);
    const afterDiscard = await getInvoiceDetail(prisma, quote.id, { today: "2051-08-10" });
    expect(afterDiscard?.convertedTo).toEqual([
      { id: invoice.id, docType: "invoice", number: issuedInvoice.number, status: "issued" },
    ]);
    const invoiceDetail = await getInvoiceDetail(prisma, invoice.id, { today: "2051-08-10" });
    expect(invoiceDetail?.recipient.contactName).toBe("架空担当");
    expect(invoiceDetail?.source).toEqual({
      id: quote.id,
      docType: "quote",
      number: quote.number,
      status: "issued",
    });

    // The form values of a document (edit / conversion / copy), lines as text.
    expect(source).toMatchObject({ docType: "quote", number: quote.number, status: "issued" });
    expect(source?.values.lines.map((line) => [line.quantity, line.unitPrice])).toEqual([
      ["1", "100000"],
      ["2", "15005"],
      ["3", "345"],
      ["1", "-5005"],
    ]);
    const copy = await createInvoiceDraft(
      prisma,
      {
        ...(source ? source.values : draftInput()),
        sourceInvoiceId: "",
        issueDate: "2051-08-20",
        dueDate: "",
      },
      options,
    );
    expect(copy).toMatchObject({ docType: "quote", status: "draft", total: 138_622n });
  });

  it("issues a 区分記載請求書 before the registration date and a 適格請求書 from it, with the 振込先", async () => {
    const registration = `T${fictionalCorporateNumber()}`;
    try {
      await prisma.company.update({
        where: { id: company.id },
        data: {
          invoiceRegistrationNumber: registration,
          invoiceRegisteredOn: toDbDate("2051-09-01"),
        },
      });
      const settings = await updateInvoiceSettings(
        prisma,
        {
          bankName: "架空銀行",
          branchName: "見本支店",
          accountType: "ordinary",
          accountNumber: "１２３４５６７",
          accountHolder: "カクウシヨウカイ",
          note: "振込手数料は貴社にてご負担ください",
        },
        options,
      );
      expect(settings.bankAccount).toEqual({
        bankName: "架空銀行",
        branchName: "見本支店",
        accountType: "ordinary",
        accountNumber: "1234567",
        accountHolder: "カクウシヨウカイ",
        note: "振込手数料は貴社にてご負担ください",
      });
      await expect(
        updateInvoiceSettings(prisma, { accountNumber: "12-34" }, options),
      ).rejects.toThrow(/口座番号は数字にしてください/);

      const before = await createInvoiceDraft(
        prisma,
        draftInput({ issueDate: "2051-08-31", dueDate: "" }),
        options,
      );
      const from = await createInvoiceDraft(
        prisma,
        draftInput({ issueDate: "2051-09-01", dueDate: "" }),
        options,
      );
      const beforeDetail = await getInvoiceDetail(prisma, before.id, { today: "2051-09-01" });
      expect(beforeDetail).toMatchObject({
        qualified: false,
        issuer: { invoiceRegistrationNumber: null },
      });
      expect(
        beforeDetail?.checklist?.items.find((item) => item.key === "registration"),
      ).toMatchObject({ state: "info" });
      const fromDetail = await getInvoiceDetail(prisma, from.id, { today: "2051-09-01" });
      expect(fromDetail).toMatchObject({
        qualified: true,
        issuer: { invoiceRegistrationNumber: registration, bankAccount: settings.bankAccount },
      });

      await issueInvoice(prisma, before.id, options);
      await issueInvoice(prisma, from.id, options);
      const quote = await issued({ docType: "quote", issueDate: "2051-09-02" });
      const snapshot = async (id: string) =>
        (await prisma.invoice.findUniqueOrThrow({ where: { id } })).issuerSnapshot;
      expect(await snapshot(before.id)).toMatchObject({
        qualified: false,
        invoiceRegistrationNumber: null,
        invoiceRegisteredOn: null,
        bankAccount: settings.bankAccount,
      });
      expect(await snapshot(from.id)).toMatchObject({
        qualified: true,
        invoiceRegistrationNumber: registration,
        invoiceRegisteredOn: "2051-09-01",
        bankAccount: settings.bankAccount,
      });
      expect(await snapshot(quote.id)).toMatchObject({ qualified: true, bankAccount: null });

      // Later settings never reach an issued document.
      const cleared = await updateInvoiceSettings(
        prisma,
        { bankName: "", branchName: "", accountType: "", accountNumber: "", accountHolder: "" },
        options,
      );
      expect(cleared.bankAccount).toBeNull();
      expect((await getInvoiceSettings(prisma)).bankAccount).toBeNull();
      const audit = await prisma.auditLog.findMany({
        where: { entity: "company", entityId: company.id, action: "company.update" },
        orderBy: [{ at: "desc" }, { id: "desc" }],
        take: 2,
      });
      expect(audit.map((row) => [row.before, row.after])).toEqual([
        [{ bankAccountForInvoice: settings.bankAccount }, { bankAccountForInvoice: null }],
        [{ bankAccountForInvoice: null }, { bankAccountForInvoice: settings.bankAccount }],
      ]);
      const fromAfter = await getInvoiceDetail(prisma, from.id, { today: "2051-09-02" });
      expect(fromAfter?.issuer).toMatchObject({
        qualified: true,
        bankAccount: settings.bankAccount,
      });
    } finally {
      await prisma.company.update({
        where: { id: company.id },
        data: { invoiceRegistrationNumber: null, invoiceRegisteredOn: null },
      });
    }
  });

  it("reads the building or department name in company settings and freezes it on issue", async () => {
    const date = "2051-09-04";
    const original = await getInvoiceSettings(prisma);
    const quote = await createInvoiceDraft(
      prisma,
      draftInput({ docType: "quote", issueDate: date }),
      options,
    );
    const buildingName = "架空交流センター 総務部";

    await expect(
      updateInvoiceBuildingName(prisma, { buildingName: "別館\n二階" }, options),
    ).rejects.toThrow(/建物名・部署名は1行で入力してください/);
    await updateInvoiceBuildingName(prisma, { buildingName: ` ${buildingName} ` }, options);
    expect(await getCompany(prisma)).toMatchObject({
      address: original.issuer?.address,
      invoiceBuildingName: buildingName,
    });
    expect(await getInvoiceSettings(prisma)).toEqual({
      ...original,
      issuer: { ...original.issuer, buildingName },
    });
    expect((await loadInvoiceFormOptions(prisma)).issuer?.buildingName).toBe(buildingName);
    expect((await getInvoiceDetail(prisma, quote.id, { today: date }))?.issuer.buildingName).toBe(
      buildingName,
    );

    await issueInvoice(prisma, quote.id, options);
    await updateInvoiceBuildingName(prisma, { buildingName: "" }, options);
    expect(await getCompany(prisma)).toMatchObject({ invoiceBuildingName: null });
    expect(await getInvoiceSettings(prisma)).toEqual(original);
    expect((await getInvoiceDetail(prisma, quote.id, { today: date }))?.issuer.buildingName).toBe(
      buildingName,
    );
    expect(
      await prisma.auditLog.findFirst({
        where: {
          actor,
          entity: "company",
          entityId: company.id,
          after: { equals: { invoiceBuildingName: buildingName } },
        },
      }),
    ).toMatchObject({ action: "company.update", before: { invoiceBuildingName: null } });
  });

  it("uses the current seal on drafts and freezes it on issue", async () => {
    const date = "2051-09-04";
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=",
      "base64",
    );
    const sealImage = `data:image/png;base64,${png.toString("base64")}`;
    const quote = await createInvoiceDraft(
      prisma,
      draftInput({ docType: "quote", issueDate: date }),
      options,
    );
    const readSeal = async () =>
      (await getInvoiceDetail(prisma, quote.id, { today: date }))?.issuer.sealImage;
    expect(await readSeal()).toBeUndefined();
    await updateInvoiceSeal(prisma, png, options);
    try {
      expect(await readSeal()).toBe(sealImage);
      expect((await loadInvoiceFormOptions(prisma)).issuer?.sealImage).toBe(sealImage);
      await issueInvoice(prisma, quote.id, options);
    } finally {
      await updateInvoiceSeal(prisma, null, options);
    }
    expect((await getInvoiceSettings(prisma)).issuer?.sealImage).toBeUndefined();
    expect(await readSeal()).toBe(sealImage);
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: quote.id, action: "invoice.issue" },
    });
    expect(log.after).toMatchObject({
      issuerSnapshot: { sealImageSha256: createHash("sha256").update(png).digest("hex") },
    });
    expect(JSON.stringify(log.after)).not.toContain(sealImage);
  });

  it("refuses to issue on a closed date or outside the fiscal years, naming the issue date", async () => {
    const closed = await createInvoiceDraft(
      prisma,
      draftInput({ issueDate: "2053-06-15", dueDate: "" }),
      options,
    );
    const detail = await getInvoiceDetail(prisma, closed.id, { today: "2053-07-01" });
    expect(detail?.actions.canIssue).toBe(false);
    expect(detail?.actions.blocked.issue).toMatch(/2053\/06\/30 までは締めています/);
    expect(ledgerErrors(await rejectionOf(issueInvoice(prisma, closed.id, options)))).toEqual([
      { code: "PERIOD_LOCKED", field: "issueDate" },
    ]);
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: closed.id } })).toMatchObject({
      status: "draft",
      journalEntryId: null,
    });

    const outside = await createInvoiceDraft(
      prisma,
      draftInput({ issueDate: "2099-01-01", dueDate: "" }),
      options,
    );
    expect(
      (await getInvoiceDetail(prisma, outside.id, { today: "2099-01-01" }))?.plannedNumber,
    ).toBeNull();
    expect(ledgerErrors(await rejectionOf(issueInvoice(prisma, outside.id, options)))).toEqual([
      { code: "OUT_OF_FISCAL_YEAR", field: "issueDate" },
    ]);

    // The refused issue took no number: the next one in the year is still 0001.
    expect((await issued({ issueDate: "2053-07-01", dueDate: "" })).number).toBe("INV-2053-0001");
  });

  it("lists the overdue invoices first, then by issue date, with the filters", async () => {
    const partner = await prisma.partner.create({
      data: { id: newId(), name: "架空リスト合同会社", kind: "customer" },
    });
    const of = (overrides: Partial<InvoiceDraftInput>) =>
      issued({ partnerId: partner.id, ...overrides });
    const a = await of({ issueDate: "2051-10-01", dueDate: "2051-10-31", title: "保守 10 月" });
    const d = await of({ issueDate: "2051-09-01", dueDate: "2051-11-30", title: "保守 9 月" });
    await markInvoiceSent(prisma, d.id, { sentTo: "" }, options);
    const b = await of({ issueDate: "2051-11-01", dueDate: "2051-12-31", title: "開発 11 月" });
    const c = await createInvoiceDraft(
      prisma,
      draftInput({
        partnerId: partner.id,
        issueDate: "2051-12-01",
        dueDate: "2052-01-31",
        title: "開発 12 月",
      }),
      options,
    );
    const e = await of({ issueDate: "2051-08-01", dueDate: "2051-08-31", title: "完了分" });
    await recordInvoicePayment(
      prisma,
      e.id,
      payment({ paidOn: "2051-08-20", amount: "138,622" }),
      options,
    );
    const q = await of({ docType: "quote", issueDate: "2051-11-15", dueDate: "", title: "次期" });

    const today: CalendarDate = "2051-12-15";
    const ids = async (filters: Parameters<typeof listInvoices>[1], page = 1, pageSize = 50) =>
      (
        await listInvoices(prisma, { partner: partner.id, ...filters }, page, { today, pageSize })
      ).rows.map((row) => row.id);

    const page = await listInvoices(prisma, { partner: partner.id }, 1, { today });
    expect(page.rows.map((row) => row.id)).toEqual([a.id, d.id, c.id, b.id]);
    expect(page).toMatchObject({ total: 4, page: 1, pageCount: 1, truncated: false });
    expect(page.rows[0]).toMatchObject({
      overdue: true,
      overdueDays: 45,
      partnerName: "架空リスト合同会社",
      balance: 138_622n,
    });
    expect(page.rows[1]).toMatchObject({ status: "sent", overdue: true, overdueDays: 15 });
    expect(page.rows[2]).toMatchObject({ status: "draft", overdue: false });

    expect(await ids({ status: "draft" })).toEqual([c.id]);
    expect(await ids({ status: "issued" })).toEqual([a.id, d.id, b.id]);
    expect(await ids({ status: "paid" })).toEqual([e.id]);
    expect(await ids({ type: "quote" })).toEqual([q.id]);
    expect(await ids({ type: "all", status: "all" })).toEqual([a.id, d.id, c.id, q.id, b.id, e.id]);
    expect(await ids({ q: a.number.toLowerCase() })).toEqual([a.id]);
    expect(await ids({ q: "保守" })).toEqual([a.id, d.id]);
    // A draft's placeholder number is never searched.
    expect(await ids({ q: "draft", status: "all" })).toEqual([]);
    expect(await ids({}, 2, 2)).toEqual([c.id, b.id]);
    expect(await ids({}, 99, 3)).toEqual([b.id]);

    expect(await ids({ type: "all", status: "sent" })).toEqual([d.id]);
    expect(await ids({ type: "all", status: "unsent" })).toEqual([a.id, q.id, b.id]);
    await markInvoiceSent(prisma, e.id, { sentTo: "paid@example.com" }, options);
    const sent = await listInvoices(
      prisma,
      { type: "all", status: "sent", partner: partner.id },
      1,
      { today },
    );
    const paidAndSent = sent.rows.find((row) => row.id === e.id);
    expect(paidAndSent).toMatchObject({ status: "paid", sentTo: "paid@example.com" });
    expect(paidAndSent?.sentAt).toBeInstanceOf(Date);
    expect(await getInvoiceDetail(prisma, b.id, { today })).toMatchObject({
      lastPartnerSentTo: "paid@example.com",
    });
    await recordInvoicePayment(
      prisma,
      a.id,
      payment({ paidOn: "2051-10-20", amount: "10000" }),
      options,
    );
    const sales = await listSales(prisma, {
      type: "invoice",
      queue: "receivable",
      partner: partner.id,
      page: 1,
      today,
    });
    expect(sales).toMatchObject({ unpaidAmount: 405866n, overdueAmount: 267244n });
    const overdue = await listSales(prisma, {
      type: "invoice",
      queue: "overdue",
      partner: partner.id,
      page: 1,
      today,
      q: "保守",
    });
    expect(overdue.rows.find((row) => row.id === a.id)).toMatchObject({
      amount: 128622n,
      total: 138622n,
    });
    expect(overdue.unpaidAmount).toBe(267244n);
    expect(await ids({ type: "all", status: "unsent" })).toEqual([a.id, q.id, b.id]);
  });

  it("records the history of a document in the audit log", async () => {
    const draft = await createInvoiceDraft(
      prisma,
      draftInput({ issueDate: "2051-10-05", dueDate: "" }),
      options,
    );
    await updateInvoiceDraft(
      prisma,
      draft.id,
      draftInput({ issueDate: "2051-10-06", dueDate: "" }),
      options,
    );
    const result = await issueInvoice(prisma, draft.id, options);
    await markInvoiceSent(prisma, draft.id, { sentTo: "billing@example.com" }, options);
    await recordInvoicePayment(
      prisma,
      draft.id,
      payment({ paidOn: "2051-10-20", amount: "50,000" }),
      options,
    );
    const [paid] = await storedPayments(draft.id);
    await cancelInvoicePayment(
      prisma,
      draft.id,
      { paymentId: paid?.id ?? "", reason: "二重登録" },
      options,
    );
    await voidInvoice(prisma, draft.id, { reason: "金額の誤り" }, options);

    const history = await loadInvoiceHistory(prisma, draft.id);
    expect(history.map((row) => row.action)).toEqual([
      "invoice.create",
      "invoice.update",
      "invoice.issue",
      "invoice.send",
      "invoice.pay",
      "invoice.cancel_payment",
      "invoice.void",
    ]);
    expect(history.map((row) => row.reason)).toEqual([
      null,
      null,
      null,
      null,
      null,
      "二重登録",
      "金額の誤り",
    ]);
    expect(history[2]).toMatchObject({
      actor,
      before: { status: "draft", issueDate: "2051-10-06" },
      after: { number: result.number, status: "issued", journalEntryId: result.journalEntryId },
    });
    expect(history[4]?.before).toMatchObject({ remaining: String(result.total) });
    expect(history[4]?.after).toMatchObject({
      amount: "50000",
      fee: "0",
      paidOn: "2051-10-20",
      remaining: String(result.total - 50_000n),
    });

    const quote = await createInvoiceDraft(prisma, draftInput({ docType: "quote" }), options);
    const names = await describeAuditTargets(prisma, [
      { entity: "invoice", entityId: draft.id },
      { entity: "invoice", entityId: quote.id },
    ]);
    expect(names.get(`invoice:${draft.id}`)).toBe(`請求 ${result.number}`);
    expect(names.get(`invoice:${quote.id}`)).toBe("請求 見積書（下書き）");
  });

  it("ties the stored copy of an issued PDF to the document once (18 §11)", async () => {
    const pdfDocument = async () =>
      (
        await registerDocument(
          prisma,
          {
            storageKey: `documents/2051/11/${newId()}.pdf`,
            sha256: randomBytes(32).toString("hex"),
            mime: "application/pdf",
            byteSize: 2_048,
            originalName: "20511101-架空デザイン合同会社御中_請求書.pdf",
            source: "generated",
            kind: "invoice_out",
          },
          options,
        )
      ).document;

    const draft = await createInvoiceDraft(
      prisma,
      draftInput({ issueDate: "2051-11-01" }),
      options,
    );
    const copy = await pdfDocument();
    expect(
      settingsError(
        await rejectionOf(attachInvoicePdf(prisma, draft.id, { documentId: copy.id }, options)),
      ).message,
    ).toContain("下書き");

    const invoice = await issueInvoice(prisma, draft.id, options);
    await attachInvoicePdf(prisma, invoice.id, { documentId: copy.id }, options);
    const detail = await getInvoiceDetail(prisma, invoice.id, { today: "2051-11-02" });
    expect(detail?.pdfDocumentId).toBe(copy.id);
    const linked = await getDocumentDetail(prisma, copy.id);
    expect(linked?.status).toBe("linked");
    expect(linked?.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "invoice", id: invoice.id, number: invoice.number }),
        expect.objectContaining({ kind: "journal_entry", id: invoice.journalEntryId }),
      ]),
    );
    expect(linked?.links).toHaveLength(2);

    // The same copy again changes nothing; another one is refused, and so is the DB.
    await attachInvoicePdf(prisma, invoice.id, { documentId: copy.id }, options);
    const other = await pdfDocument();
    expect(
      settingsError(
        await rejectionOf(attachInvoicePdf(prisma, invoice.id, { documentId: other.id }, options)),
      ).message,
    ).toContain("すでに");
    await expect(
      prisma.invoice.update({ where: { id: invoice.id }, data: { pdfDocumentId: other.id } }),
    ).rejects.toThrow(/already set/);

    const history = await loadInvoiceHistory(prisma, invoice.id);
    expect(history.filter((row) => row.action === "invoice.attach_pdf")).toHaveLength(1);

    // A void document never changes: its copy stays, and none can be attached any more.
    const voided = await issued({ issueDate: "2051-11-03" });
    await voidInvoice(prisma, voided.id, { reason: "宛名の誤り" }, options);
    expect(
      settingsError(
        await rejectionOf(attachInvoicePdf(prisma, voided.id, { documentId: other.id }, options)),
      ).message,
    ).toContain("無効");
  });

  it("offers the invoices a deposit of the statements can pay, the closest first (18 §9.4)", async () => {
    const line = (name: string, unitPrice: string): InvoiceLineFormInput => ({
      date: "",
      name,
      quantity: "1",
      unit: "",
      unitPrice,
      taxCategoryCode: "sales_10",
    });
    // Tax-exclusive prices at 10%: 100,000 → 110,000; 100,600 → 110,660; 50,000 → 55,000.
    const exact = await issued({ issueDate: "2051-12-01", lines: [line("保守", "100000")] });
    const withFee = await issued({ issueDate: "2051-12-02", lines: [line("保守", "100600")] });
    const smaller = await issued({ issueDate: "2051-12-03", lines: [line("保守", "50000")] });
    const later = await issued({ issueDate: "2051-12-20", lines: [line("保守", "100000")] });
    const draft = await createInvoiceDraft(
      prisma,
      draftInput({ issueDate: "2051-12-01", lines: [line("保守", "100000")] }),
      options,
    );
    const deposit = await statementLine(110_000n, "2051-12-15");

    const offer = await loadInvoicesForDeposit(prisma, deposit.id, { today: "2051-12-16" });
    expect(offer?.problem).toBeNull();
    expect(offer?.line).toMatchObject({ amount: 110_000n, txnDate: "2051-12-15" });
    const ids = offer?.invoices.map((invoice) => invoice.id) ?? [];
    expect(ids.slice(0, 2)).toEqual([exact.id, withFee.id]);
    expect(offer?.invoices[1]?.difference).toBe(660n);
    for (const excluded of [smaller.id, later.id, draft.id]) expect(ids).not.toContain(excluded);

    // Paying from the line settles it; the line is then no longer offered.
    await recordInvoicePayment(
      prisma,
      withFee.id,
      payment({
        paidOn: "2051-12-15",
        amount: "110,000",
        fee: "660",
        walletTransactionId: deposit.id,
      }),
      options,
    );
    expect((await getInvoiceDetail(prisma, withFee.id, { today: "2051-12-16" }))?.status).toBe(
      "paid",
    );
    const after = await loadInvoicesForDeposit(prisma, deposit.id, { today: "2051-12-16" });
    expect(after?.problem).toContain("処理済み");
    expect(after?.invoices).toEqual([]);

    const outflow = await statementLine(-5_000n, "2051-12-15");
    expect(
      (await loadInvoicesForDeposit(prisma, outflow.id, { today: "2051-12-16" }))?.problem,
    ).toContain("出金");
    const card = await statementLine(110_000n, "2051-12-15", cardWalletId);
    expect(
      (await loadInvoicesForDeposit(prisma, card.id, { today: "2051-12-16" }))?.problem,
    ).toContain("架空カード");
    expect(await loadInvoicesForDeposit(prisma, newId(), { today: "2051-12-16" })).toBeNull();
  });

  it("records every mail of a paid document, while marking it sent by hand stays once (18 §11)", async () => {
    const invoice = await issued({ issueDate: "2051-12-05" });
    await recordInvoicePayment(
      prisma,
      invoice.id,
      payment({ paidOn: "2051-12-06", amount: "138,622" }),
      options,
    );
    await markInvoiceSent(prisma, invoice.id, { sentTo: "郵送" }, options);
    expect(
      settingsError(
        await rejectionOf(markInvoiceSent(prisma, invoice.id, { sentTo: "郵送" }, options)),
      ).message,
    ).toContain("送付の記録があります");

    const mailed = await markInvoiceSent(
      prisma,
      invoice.id,
      { sentTo: "billing@example.com", mailSubject: "請求書（再送）" },
      options,
    );
    expect(mailed.status).toBe("paid");
    const detail = await getInvoiceDetail(prisma, invoice.id, { today: "2051-12-07" });
    expect(detail?.sentTo).toBe("billing@example.com");
    const sends = (await loadInvoiceHistory(prisma, invoice.id)).filter(
      (row) => row.action === "invoice.send",
    );
    expect(sends).toHaveLength(2);
    expect(sends[1]?.after).toMatchObject({
      status: "paid",
      sentTo: "billing@example.com",
      mailSubject: "請求書（再送）",
    });
  });

  it("resumes one quote revision and only supersedes the sent original on issue", async () => {
    const today = "2052-09-19";
    const original = await issued({
      docType: "quote",
      issueDate: "2052-09-18",
      title: "当初の見積",
      recipientContactName: "架空担当",
    });
    await markInvoiceSent(prisma, original.id, { sentTo: "billing@example.com" }, options);
    const copy = (
      await registerDocument(
        prisma,
        {
          storageKey: `documents/2052/09/${newId()}.pdf`,
          sha256: randomBytes(32).toString("hex"),
          mime: "application/pdf",
          byteSize: 2_048,
          originalName: "当初の見積.pdf",
          source: "generated",
          kind: "other",
        },
        options,
      )
    ).document;
    await attachInvoicePdf(prisma, original.id, { documentId: copy.id }, options);
    const originalBefore = await prisma.invoice.findUniqueOrThrow({ where: { id: original.id } });

    const originalInput = await loadInvoiceDraftInput(prisma, original.id);
    const input = draftInput({
      docType: "quote",
      issueDate: today,
      title: "修正後の見積",
      recipientContactName: originalInput?.values.recipientContactName,
    });
    const candidates = await Promise.allSettled([
      createQuoteRevisionDraft(prisma, original.id, input, options),
      createQuoteRevisionDraft(prisma, original.id, input, options),
    ]);
    expect(candidates.filter((candidate) => candidate.status === "rejected")).toHaveLength(1);
    const draft = candidates.find((candidate) => candidate.status === "fulfilled")?.value;
    if (!draft) throw new Error("Expected one revision draft");
    expect((await loadInvoiceDraftInput(prisma, draft.id))?.values.recipientContactName).toBe(
      "架空担当",
    );
    expect((await loadInvoiceDraftInput(prisma, original.id))?.revisionDraftId).toBe(draft.id);
    expect(await getInvoiceDetail(prisma, original.id, { today })).toMatchObject({
      status: "sent",
      actions: { canEdit: true },
      convertedTo: [],
      revision: { id: draft.id, status: "draft" },
    });

    await discardInvoiceDraft(prisma, draft.id, options);
    expect(await getInvoiceDetail(prisma, original.id, { today })).toMatchObject({
      status: "sent",
      revision: null,
    });
    const pending = await createQuoteRevisionDraft(prisma, original.id, input, options);
    const revision = await issueInvoice(prisma, pending.id, options);
    expect(revision.number).not.toBe(original.number);
    expect(await getInvoiceDetail(prisma, revision.id, { today })).toMatchObject({
      status: "issued",
      title: "修正後の見積",
      sentAt: null,
      sentTo: null,
      source: null,
      revisionSource: { id: original.id, status: "void" },
      journalEntry: null,
    });
    expect(await getInvoiceDetail(prisma, original.id, { today })).toMatchObject({
      status: "void",
      revision: { id: revision.id, status: "issued" },
      voidReason: `修正版 ${revision.number} を発行`,
    });
    const originalAfter = await prisma.invoice.findUniqueOrThrow({ where: { id: original.id } });
    expect(originalAfter).toMatchObject({
      number: originalBefore.number,
      title: originalBefore.title,
      lines: originalBefore.lines,
      issuerSnapshot: originalBefore.issuerSnapshot,
      recipientSnapshot: originalBefore.recipientSnapshot,
      sentAt: originalBefore.sentAt,
      sentTo: originalBefore.sentTo,
      pdfDocumentId: copy.id,
    });
    expect((await loadInvoiceHistory(prisma, original.id)).map((row) => row.action)).toContain(
      "invoice.void",
    );
  });

  it("keeps the original valid on a failed issue and blocks a revision of a void quote", async () => {
    const original = await issued({ docType: "quote", issueDate: "2052-09-20" });
    const input = draftInput({ docType: "quote", issueDate: "2099-01-01" });
    const draft = await createQuoteRevisionDraft(prisma, original.id, input, options);
    await expect(issueInvoice(prisma, draft.id, options)).rejects.toThrow();
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
      status: "issued",
    });

    await updateInvoiceDraft(prisma, draft.id, { ...input, issueDate: "2052-09-21" }, options);
    await voidInvoice(prisma, original.id, { reason: "取り下げ" }, options);
    await expect(issueInvoice(prisma, draft.id, options)).rejects.toThrow(
      "元の見積書が無効になったため",
    );
    expect(await getInvoiceDetail(prisma, draft.id, { today: "2052-09-21" })).toMatchObject({
      status: "draft",
      actions: { canIssue: false },
    });
  });

  it("keeps the entries of an invoice out of the transaction and statement screens (decision 2026-10-29)", async () => {
    const invoice = await issued({ issueDate: "2051-12-08" });
    const deposit = await statementLine(138_622n, "2051-12-09");
    await recordInvoicePayment(
      prisma,
      invoice.id,
      payment({ paidOn: "2051-12-09", amount: "138,622", walletTransactionId: deposit.id }),
      options,
    );
    const paymentEntryId = (await storedPayments(invoice.id))[0]?.journalEntryId ?? "";
    const receivableId = invoice.journalEntryId ?? "";

    for (const entryId of [receivableId, paymentEntryId]) {
      const message = settingsError(
        await rejectionOf(
          voidJournalEntryWithOpenDate(prisma, entryId, { reason: "取引画面から" }, options),
        ),
      ).message;
      expect(message).toContain(`請求書 ${invoice.number} から作った仕訳です`);
      expect(message).toContain("請求 の画面");
      const detail = await getJournalEntryDetail(prisma, entryId);
      expect(detail).toMatchObject({ reversalDate: null, sourceKind: "invoice" });
      expect(detail?.blockedReason).toContain(invoice.number);
    }
    const original = await getJournalEntryDetail(prisma, receivableId);
    expect(
      settingsError(
        await rejectionOf(
          correctJournalEntry(
            prisma,
            receivableId,
            {
              reason: "訂正",
              replacement: {
                kind: "normal",
                entryDate: "2051-12-08",
                description: "訂正",
                partnerId: "",
                memoTagIds: [],
                lines: (original?.lines ?? []).map((line) => ({
                  side: line.side,
                  accountId: line.accountId,
                  subAccountId: line.subAccountId ?? "",
                  amount: line.amount.toString(),
                  taxCategoryCode: line.taxCategoryCode,
                  segmentId: line.segmentId ?? "",
                  partnerId: line.partnerId ?? "",
                  description: "",
                })),
              },
            },
            options,
          ),
        ),
      ).message,
    ).toContain("請求 の画面");

    // 明細: the line that paid the invoice is not reopened there.
    const reopened = await rejectionOf(
      reopenWalletTransaction(prisma, deposit.id, { reason: "やり直し" }, options),
    );
    expect(settingsError(reopened).message).toContain(
      `請求書 ${invoice.number} の入金に充てています`,
    );
    expect(
      (await prisma.walletTransaction.findUniqueOrThrow({ where: { id: deposit.id } })).status,
    ).toBe("registered");

    // The invoice itself still cancels its payment and voids its document.
    const paymentId = (await storedPayments(invoice.id))[0]?.id ?? "";
    await cancelInvoicePayment(prisma, invoice.id, { paymentId, reason: "金額の確認" }, options);
    expect(
      (await prisma.walletTransaction.findUniqueOrThrow({ where: { id: deposit.id } })).status,
    ).toBe("pending");
    expect((await voidInvoice(prisma, invoice.id, { reason: "宛名の誤り" }, options)).status).toBe(
      "void",
    );
  });
  it("waits for the partners lock before it holds the invoice or the fiscal year", async () => {
    const invoice = await issued({ issueDate: "2052-06-01", dueDate: "2052-07-31" });
    const bank = await statementLine(invoice.total, "2052-06-25");
    let paying: Promise<unknown> | undefined;
    await prisma.$transaction(async (tx) => {
      await lockSettings(tx, "partners");
      paying = recordInvoicePayment(
        prisma,
        invoice.id,
        payment({ walletTransactionId: bank.id }),
        options,
      );
      await expect
        .poll(async () => {
          const [row] = await tx.$queryRaw<{ waiting: number }[]>`
            SELECT count(*)::int AS waiting FROM pg_locks
            WHERE locktype = 'advisory' AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
          return row?.waiting;
        })
        .toBeGreaterThan(0);
      await tx.$queryRaw`SELECT id FROM invoice WHERE id = ${invoice.id} FOR UPDATE NOWAIT`;
      await tx.$queryRaw`SELECT id FROM fiscal_year WHERE no = 52 FOR UPDATE NOWAIT`;
    });
    await paying;
  });

  it("saves only eligible payer names from a statement and applies the same limits to manual names", async () => {
    const partner = await createPartner(
      prisma,
      { name: "架空の入金先", kind: "customer" },
      options,
    );
    for (const [descriptionRaw, counterpartyRaw, expected] of [
      ["振込入金：架空太郎 普通 1234567", null, null],
      ["振込：架空代理", null, null],
      ["振込：カクウダイリ", "架空１２３４", null],
      ["入金：ｶｸｳﾀﾞｲﾘ", null, "ｶｸｳﾀﾞｲﾘ"],
      ["自由記述", "架空総務", "架空総務"],
    ] as const) {
      const invoice = await issued({
        partnerId: partner.id,
        issueDate: "2052-06-01",
        dueDate: "2052-07-31",
      });
      const bank = await statementLine(invoice.total, "2052-06-25");
      await prisma.walletTransaction.update({
        where: { id: bank.id },
        data: { descriptionRaw, counterpartyRaw },
      });
      const result = await recordInvoicePayment(
        prisma,
        invoice.id,
        payment({ walletTransactionId: bank.id }),
        options,
      );
      expect(result).toMatchObject({ remembered: expected });
    }
    for (const name of ["架空１２３４", "カ".repeat(49)])
      await expect(addPartnerPayerName(prisma, partner.id, name, actor)).rejects.toThrow("48");
    await addPartnerPayerName(prisma, partner.id, "架空経理", actor);
    expect(
      (await prisma.partnerPayerName.findMany({ where: { partnerId: partner.id } })).map(
        (row) => row.name,
      ),
    ).toEqual(expect.arrayContaining(["ｶｸｳﾀﾞｲﾘ", "架空総務", "架空経理"]));
    expect(await prisma.partnerPayerName.count({ where: { partnerId: partner.id } })).toBe(3);
  });

  it("reconciles multiple invoices atomically, preserves the remaining deposit, and reverses one allocation", async () => {
    const a = await issued({ issueDate: "2052-06-01", dueDate: "2052-07-31" });
    const b = await issued({ issueDate: "2052-06-02", dueDate: "2052-07-31" });
    const bank = await statementLine(150_000n, "2052-06-25");
    await prisma.walletTransaction.update({
      where: { id: bank.id },
      data: { counterpartyRaw: "ｶ)ｶｸｳﾀﾞｲﾘ" },
    });
    const entries = await prisma.journalEntry.count();
    const lines = [
      { kind: "invoice", id: a.id, applied: "100000", expectedBalance: String(a.total) },
      { kind: "invoice", id: b.id, applied: "45000", expectedBalance: String(b.total) },
    ];
    await expect(
      reconcileIncomingDeposit(
        prisma,
        bank.id,
        {
          expectedRemaining: "150000",
          fee: "440",
          allocations: [lines[0], { ...lines[1], expectedBalance: "10" }],
        },
        options,
      ),
    ).rejects.toThrow("未入金額が変わりました");
    expect(await prisma.journalEntry.count()).toBe(entries);
    expect(await prisma.depositAllocation.count({ where: { statementId: bank.id } })).toBe(0);
    const input = { expectedRemaining: "150000", fee: "440", allocations: lines };
    const attempts = await Promise.allSettled([
      reconcileIncomingDeposit(prisma, bank.id, input, options),
      reconcileIncomingDeposit(prisma, bank.id, input, options),
    ]);
    const success = attempts.find((r) => r.status === "fulfilled");
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    if (!success || success.status !== "fulfilled") throw new Error("missing result");
    expect(success.value.remaining).toBe(5_440n);
    expect(success.value.remembered).toBe("ｶ)ｶｸｳﾀﾞｲﾘ");
    const other = await createPartner(prisma, { name: "架空の別顧客", kind: "customer" }, options);
    await addPartnerPayerName(prisma, other.id, "架空代理", actor);
    await addPartnerPayerName(prisma, other.id, "カクウダイリ", actor);
    const c = await issued({ partnerId: other.id, issueDate: "2052-06-03", dueDate: "2052-07-31" });
    const review = await loadDepositReview(prisma, bank.id, "2052-06-25");
    expect(review?.choices.filter((row) => row.matchesPartner).map((row) => row.id)).toEqual(
      expect.arrayContaining([a.id, b.id, c.id]),
    );
    await voidInvoice(prisma, c.id, { reason: "試験の取消" }, options);
    const result = await getDepositAllocationResult(prisma, bank.id, success.value.groupId);
    expect(result?.rows).toHaveLength(2);
    expect(result?.rows.reduce((sum, row) => sum + row.fee, 0n)).toBe(440n);
    expect(result?.deposit.remaining).toBe(5_440n);
    await expect(
      reopenWalletTransaction(prisma, bank.id, { reason: "組み直す" }, options),
    ).rejects.toThrow("入金照合");
    const payment = (await storedPayments(b.id))[0]!;
    await cancelIncomingDeposit(
      prisma,
      bank.id,
      { journalEntryId: payment.journalEntryId, reason: "配分先の修正" },
      options,
    );
    expect((await getInvoiceDetail(prisma, b.id, { today: "2052-06-25" }))?.balance).toBe(b.total);
    expect(
      (await getDepositAllocationResult(prisma, bank.id, success.value.groupId))?.deposit.remaining,
    ).toBe(50_440n);
    expect(
      (await prisma.walletTransaction.findUniqueOrThrow({ where: { id: bank.id } })).status,
    ).toBe("registered");
    expect(
      (
        await prisma.journalEntry.findUniqueOrThrow({
          where: { id: payment.journalEntryId },
          include: { reversal: true },
        })
      ).reversal,
    ).not.toBeNull();
    const first = (await storedPayments(a.id))[0]!;
    await cancelIncomingDeposit(
      prisma,
      bank.id,
      { journalEntryId: first.journalEntryId, reason: "配分を戻す" },
      options,
    );
    expect(
      (await prisma.walletTransaction.findUniqueOrThrow({ where: { id: bank.id } })).status,
    ).toBe("pending");
  });
  it("continues a partial deposit across a manual receivable and an invoice", async () => {
    const invoice = await issued({ issueDate: "2052-06-02" });
    const posted = await postSimpleEntry(
      prisma,
      {
        type: "income",
        timing: "later",
        entryDate: "2052-06-01",
        dueDate: "2052-07-01",
        amount: "11000",
        accountId: refs.account("4040"),
        taxCategoryCode: "sales_10",
        partnerId,
        segmentId: refs.segment("contract"),
        description: "手入力の架空取引",
      },
      options,
    );
    const trade = await prisma.manualOpenTrade.findUniqueOrThrow({
      where: { journalEntryId: posted.id },
    });
    const bank = await statementLine(20000n, "2052-06-25");
    const first = await reconcileIncomingDeposit(
      prisma,
      bank.id,
      {
        expectedRemaining: "20000",
        fee: "440",
        allocations: [{ kind: "trade", id: trade.id, applied: "4400", expectedBalance: "11000" }],
      },
      options,
    );
    expect(first.remaining).toBe(16040n);
    const second = await reconcileIncomingDeposit(
      prisma,
      bank.id,
      {
        expectedRemaining: "16040",
        fee: "0",
        allocations: [
          { kind: "trade", id: trade.id, applied: "6600", expectedBalance: "6600" },
          {
            kind: "invoice",
            id: invoice.id,
            applied: "9440",
            expectedBalance: String(invoice.total),
          },
        ],
      },
      options,
    );
    expect(second.remaining).toBe(0n);
    expect((await getManualOpenTrade(prisma, trade.id))?.balance).toBe(0n);
    const result = await getDepositAllocationResult(prisma, bank.id, first.groupId);
    expect(result?.rows[0]?.fee).toBe(440n);
    await cancelIncomingDeposit(
      prisma,
      bank.id,
      {
        journalEntryId: result?.rows[0]?.journalEntryId,
        reason: "先の配分の取消",
      },
      options,
    );
    expect((await getManualOpenTrade(prisma, trade.id))?.balance).toBe(4400n);
    expect(
      (await getDepositAllocationResult(prisma, bank.id, second.groupId))?.deposit.remaining,
    ).toBe(3960n);
    expect(
      (await prisma.walletTransaction.findUniqueOrThrow({ where: { id: bank.id } })).status,
    ).toBe("registered");
  });

  it("separates sales queues and totals posted receivables without adding bank deposits", async () => {
    const prefix = "売上キュー専用";
    const base = { issueDate: "2051-10-01", dueDate: "2051-10-10" };
    const send = (id: string) =>
      markInvoiceSent(prisma, id, { sentTo: "test@example.com" }, options);
    const unpaid = await issued({ ...base, title: `${prefix} 未送付` });
    const draft = await createInvoiceDraft(
      prisma,
      draftInput({ ...base, title: `${prefix} 下書き` }),
      options,
    );
    const dueToday = await issued({ ...base, title: `${prefix} 当日` });
    await send(dueToday.id);
    await recordInvoicePayment(
      prisma,
      dueToday.id,
      payment({
        paidOn: "2051-10-05",
        amount: "1000",
        fee: "100",
      }),
      options,
    );
    const late = await issued({ ...base, dueDate: "2051-10-09", title: `${prefix} 超過` });
    await send(late.id);
    const paid = await issued({ ...base, title: `${prefix} 入金済み` });
    await send(paid.id);
    await recordInvoicePayment(
      prisma,
      paid.id,
      payment({
        paidOn: "2051-10-08",
        amount: String(paid.total),
      }),
      options,
    );
    const quote = await issued({ ...base, docType: "quote", title: `${prefix} 見積` });
    await send(quote.id);
    const delivery = await issued({
      ...base,
      docType: "delivery",
      dueDate: "",
      title: `${prefix} 納品`,
    });
    await send(delivery.id);
    const voidedEntry = await issued({ ...base, title: `${prefix} 取消仕訳` });
    await send(voidedEntry.id);
    await voidJournalEntry(prisma, voidedEntry.journalEntryId ?? "", {
      reason: "架空取引の訂正",
      actor,
    });
    const receipt = await issueReceipt(
      prisma,
      paid.id,
      {
        issueDate: "2051-10-08",
        proviso: `${prefix} 領収`,
      },
      { ...options, today: "2051-10-10" },
    );
    const manualEntry = await postSimpleEntry(
      prisma,
      {
        type: "income",
        timing: "later",
        entryDate: "2051-10-01",
        dueDate: base.dueDate,
        amount: "11000",
        accountId: refs.account("4040"),
        taxCategoryCode: "sales_10",
        partnerId,
        segmentId: refs.segment("contract"),
        description: `${prefix} 手入力`,
      },
      options,
    );
    const manual = await prisma.manualOpenTrade.findUniqueOrThrow({
      where: { journalEntryId: manualEntry.id },
    });
    await statementLine(9_999_999n, "2051-10-09");
    const filters = { today: "2051-10-10", type: "all", q: prefix, page: 1 } as const;
    const receivable = await listSales(prisma, { ...filters, queue: "receivable" });
    expect(receivable.rows.map((row) => row.id).sort()).toEqual(
      [unpaid.id, dueToday.id, manual.id].sort(),
    );
    expect(receivable.queueAmount).toBe(unpaid.total + dueToday.total - 1_100n + manual.balance);
    expect(receivable.outstanding).toBe(
      unpaid.total + dueToday.total - 1_100n + late.total + manual.balance,
    );
    expect(receivable.counts).toMatchObject({
      draft: 1,
      unsent: 1,
      receivable: 3,
      overdue: 1,
      paid: 1,
    });
    for (const [queue, expected] of [
      ["draft", draft.id],
      ["unsent", unpaid.id],
      ["overdue", late.id],
      ["paid", paid.id],
    ] as const) {
      expect((await listSales(prisma, { ...filters, queue })).rows.map((row) => row.id)).toEqual([
        expected,
      ]);
    }
    const onlyReceipts = await listSales(prisma, {
      ...filters,
      type: "receipt",
      from: "2051-10-08",
      to: "2051-10-08",
      queue: "all",
    });
    expect(onlyReceipts.rows).toMatchObject([{ id: receipt.id, invoiceId: paid.id }]);
    expect(
      (await listSales(prisma, { ...filters, type: "quote", queue: "awaiting-reply" })).rows.map(
        ({ id }) => id,
      ),
    ).toEqual([quote.id]);
    expect(
      (
        await listSales(prisma, { ...filters, type: "delivery", queue: "awaiting-invoice" })
      ).rows.map(({ id }) => id),
    ).toEqual([delivery.id]);
    const entriesBeforeDelivery = await prisma.journalEntry.count();
    const receiptMailOptions = {
      ...options,
      pdfDocumentId: receipt.pdfDocumentId,
      to: "recipient@example.test",
    };
    await expect(
      reserveReceiptMail(prisma, receipt.id, "stale-document", {
        ...receiptMailOptions,
        pdfDocumentId: "different-document",
      }),
    ).resolves.toBe("changed");
    const reservations = await Promise.all([
      reserveReceiptMail(prisma, receipt.id, "mail-1", receiptMailOptions),
      reserveReceiptMail(prisma, receipt.id, "mail-2", receiptMailOptions),
    ]);
    expect([...reservations].sort()).toEqual(["pending", "reserved"]);
    await expect(markReceiptDelivered(prisma, receipt.id, options)).rejects.toThrow("送付結果");
    const key = reservations[0] === "reserved" ? "mail-1" : "mail-2";
    await expect(
      finishReceiptMail(prisma, receipt.id, key, { status: "failed" }, options),
    ).resolves.toBe(true);
    await reserveReceiptMail(prisma, receipt.id, "mail-uncertain", receiptMailOptions);
    await finishReceiptMail(prisma, receipt.id, "mail-uncertain", { status: "uncertain" }, options);
    await resolveReceiptMail(prisma, receipt.id, "mail-uncertain", true, options);
    expect(
      await prisma.receiptDelivery.findUnique({ where: { receiptId: receipt.id } }),
    ).toMatchObject({
      status: "succeeded",
      sentTo: receiptMailOptions.to,
    });
    await markReceiptDelivered(prisma, receipt.id, options);
    expect(
      (await listSales(prisma, { ...filters, type: "receipt", queue: "sent" })).rows.map(
        ({ id }) => id,
      ),
    ).toEqual([receipt.id]);
    await expect(
      reserveReceiptMail(prisma, receipt.id, "next-message", receiptMailOptions),
    ).resolves.toBe("sent");
    expect(await prisma.journalEntry.count()).toBe(entriesBeforeDelivery);

    const byPartner = await listSales(prisma, {
      ...filters,
      type: "invoice",
      q: "架空デザイン",
      queue: "overdue",
      from: "2051-10-01",
      to: "2051-10-01",
    });
    expect(byPartner.rows.map((row) => row.id)).toEqual([late.id]);
  });

  it("issues supplier documents without postings and links split payables exactly once", async () => {
    const vendor = await createPartner(prisma, { name: "架空の発注先", kind: "vendor" }, options);
    const input = draftInput({
      docType: "purchase_order",
      partnerId: vendor.id,
      title: "架空の資材",
      issueDate: "2051-10-10",
      dueDate: "2051-10-31",
      deliveryDeadline: "2051-10-17",
      deliveryPlace: "架空の倉庫",
      paymentMethod: "cash",
    });
    const entryCount = await prisma.journalEntry.count();
    await expect(createInvoiceDraft(prisma, { ...input, partnerId }, options)).rejects.toThrow(
      "仕入先",
    );
    const order = await issued(input);
    expect(order.number).toMatch(/^PO-2051-/);
    expect(order.journalEntryId).toBeNull();
    const orderDetail = await getInvoiceDetail(prisma, order.id, { today: "2051-10-10" });
    expect(orderDetail?.supplierDetails).toMatchObject({
      kind: "order",
      deliveryDeadline: "2051-10-17",
      deliveryPlace: "架空の倉庫",
    });
    await markInvoiceSent(prisma, order.id, { sentTo: "郵送" }, options);
    expect(await prisma.journalEntry.count()).toBe(entryCount);
    const expense = await prisma.account.findFirstOrThrow({
      where: { kind: "expense", isActive: true },
    });
    const payable = {
      type: "expense" as const,
      timing: "later" as const,
      counterpart: "",
      entryDate: "2051-10-10",
      dueDate: "2051-10-31",
      description: "架空の資材 分割",
      amount: "20000",
      partnerId: vendor.id,
      accountId: expense.id,
      taxCategoryCode: "purchase_10",
      segmentId: refs.segment("contract"),
    };
    const first = await postPurchaseOrderPayable(
      prisma,
      order.id,
      "first-order-payment",
      payable,
      options,
    );
    await expect(
      postPurchaseOrderPayable(prisma, order.id, "first-order-payment", payable, options),
    ).resolves.toBe(first);
    await postPurchaseOrderPayable(prisma, order.id, "second-order-payment", payable, options);
    expect(await listOrderPayments(prisma, order.id)).toHaveLength(2);
    expect(await prisma.journalEntry.count()).toBe(entryCount + 2);
    const noticeDraft = await createPaymentNoticeDraft(
      prisma,
      { kind: "manual", id: first },
      { ...options, today: "2051-10-10" },
    );
    const notice = await issueInvoice(prisma, noticeDraft.id, options);
    expect(notice.number).toMatch(/^PN-2051-/);
    expect(notice.total).toBe(20_000n);
    expect(notice.journalEntryId).toBeNull();
    await voidInvoice(prisma, notice.id, { reason: "架空の書類を訂正" }, options);
    await voidInvoice(prisma, order.id, { reason: "架空の書類を訂正" }, options);
    expect(await prisma.journalEntry.count()).toBe(entryCount + 2);
  });

  it("shares the gross billing cap across a quote and its delivery through competing drafts", async () => {
    const date = "2051-10-10";
    const quote = await issued({
      docType: "quote",
      issueDate: date,
      pricesIncludeTax: true,
      lines: [fixtureLine(0, { quantity: "1", unitPrice: "100000" })],
    });
    const delivery = await issued({
      docType: "delivery",
      sourceInvoiceId: quote.id,
      issueDate: date,
      pricesIncludeTax: true,
      lines: [fixtureLine(0, { quantity: "1", unitPrice: "100000" })],
    });
    const draft = (sourceInvoiceId: string, amount: number) =>
      draftInput({
        sourceInvoiceId,
        issueDate: date,
        pricesIncludeTax: true,
        lines: [fixtureLine(0, { quantity: "1", unitPrice: String(amount) })],
      });
    const first = await createInvoiceDraft(prisma, draft(delivery.id, 60000), options);
    expect((await getInvoiceDetail(prisma, quote.id, { today: date }))?.billing).toEqual({
      billed: 60_000n,
      remaining: 40_000n,
    });
    await expect(createInvoiceDraft(prisma, draft(quote.id, 40001), options)).rejects.toThrow(
      "残りの額を超え",
    );
    const raced = await Promise.allSettled([
      createInvoiceDraft(prisma, draft(quote.id, 40000), options),
      createInvoiceDraft(prisma, draft(delivery.id, 40000), options),
    ]);
    expect(raced.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const details = await getInvoiceDetail(prisma, quote.id, { today: date });
    expect(details?.billing).toEqual({ billed: 100_000n, remaining: 0n });
    expect(details?.actions.convertTo).not.toContain("invoice");
    const revision = await createQuoteRevisionDraft(
      prisma,
      quote.id,
      {
        ...draft(quote.id, 100000),
      },
      options,
    );
    const revised = await issueInvoice(prisma, revision.id, options);
    expect((await getInvoiceDetail(prisma, revised.id, { today: date }))?.billing).toEqual({
      billed: 100_000n,
      remaining: 0n,
    });
    await expect(createInvoiceDraft(prisma, draft(revised.id, 1), options)).rejects.toThrow(
      "残りの額を超え",
    );
    await expect(
      updateInvoiceDraft(prisma, first.id, draft(delivery.id, 60001), options),
    ).rejects.toThrow("残りの額を超え");
    const invoice = await issueInvoice(prisma, first.id, options);
    await voidInvoice(prisma, invoice.id, { reason: "架空の分割請求の差し替え" }, options);
    expect((await getInvoiceDetail(prisma, delivery.id, { today: date }))?.billing?.remaining).toBe(
      60_000n,
    );
  });

  it("copies a payment notice using the unpaid gross and withholding after a partial payment", async () => {
    const rollback = new Error("rollback payment notice fixture");
    await expect(
      prisma.$transaction(
        async (tx) => {
          const date = "2051-10-10" as const;
          const partner = await createPartner(
            tx,
            {
              name: "架空の通知書報酬先",
              kind: "vendor",
            },
            options,
          );
          await tx.partner.update({ where: { id: partner.id }, data: { isIndividual: true } });
          const { document } = await registerDocument(
            tx,
            {
              storageKey: `documents/2051/10/${newId()}.pdf`,
              sha256: randomBytes(32).toString("hex"),
              mime: "application/pdf",
              byteSize: 2048,
              source: "upload",
              kind: "invoice_in",
              originalName: "架空の報酬請求書.pdf",
            },
            options,
          );
          const wallet = await tx.wallet.findFirstOrThrow({
            where: { kind: "bank", isActive: true },
          });
          await registerPayable(
            tx,
            {
              documentId: document.id,
              partnerId: partner.id,
              invoiceDate: date,
              dueDate: "2051-10-30",
              amount: "110000",
              accountId: refs.account("5100"),
              taxCategoryCode: "purchase_10",
              segmentId: refs.segment("corporate"),
              walletId: wallet.id,
              description: "架空の報酬",
            },
            options,
          );
          await updatePayableWithholding(
            tx,
            document.id,
            {
              kind: "professional",
              baseAmount: "100000",
              overrideTax: "",
              reason: "",
              specialDue: false,
            },
            options,
          );
          const original = await createPaymentNoticeDraft(
            tx,
            { kind: "document", id: document.id },
            { ...options, today: date },
          );
          await payPayable(
            tx,
            document.id,
            {
              paidOn: date,
              walletId: wallet.id,
              amount: "49895",
              grossPayment: "55000",
              walletTransactionId: "",
            },
            options,
          );
          const copied = await copyPaymentNoticeDraft(tx, original.id, { ...options, today: date });
          expect(copied.total).toBe(55_000n);
          expect(
            (await getInvoiceDetail(tx, copied.id, { today: date }))?.supplierDetails,
          ).toMatchObject({ withheld: "5105" });
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });

  it("allows only the tax rounding difference when consolidating full tax-exclusive sources", async () => {
    const line = fixtureLine(0, { quantity: "1", unitPrice: "15", taxCategoryCode: "sales_10" });
    const sources = await Promise.all(
      [1, 2].map((index) =>
        issued({
          docType: "delivery",
          issueDate: `2052-10-1${index}`,
          title: `架空の端数 ${index}`,
          pricesIncludeTax: false,
          lines: [line],
        }),
      ),
    );
    expect(sources.map((source) => source.total)).toEqual([16n, 16n]);
    const ids = sources.map(({ id }) => id);
    const combined = await createConsolidatedInvoice(prisma, ids, {
      ...options,
      today: "2052-10-13",
    });
    expect(combined).toMatchObject({ difference: 1n, draft: { total: 33n } });
    await expect(
      updateInvoiceDraft(
        prisma,
        combined.draft.id,
        draftInput({
          issueDate: "2052-10-13",
          pricesIncludeTax: false,
          lines: [line, { ...line, unitPrice: "16" }],
        }),
        options,
      ),
    ).rejects.toThrow("請求額");
    const posted = await issueInvoice(prisma, combined.draft.id, options);
    expect(posted.total).toBe(33n);
    await expect(
      createConsolidatedInvoice(prisma, ids, { ...options, today: "2052-10-13" }),
    ).rejects.toThrow("請求書がある");
  });

  it("consolidates unbilled deliveries and releases them after discard or void", async () => {
    const choices = await Promise.all(
      [1, 2, 3].map((index) =>
        issued({
          docType: "delivery",
          issueDate: `2051-10-${10 + index}`,
          title: `合算の納品 ${index}`,
          lines: [fixtureLine(0, { unitPrice: "20000", date: "" })],
        }),
      ),
    );
    const ids = choices.map(({ id }) => id);
    const expected = choices.reduce((total, item) => total + item.total, 0n);
    const when = { ...options, today: "2051-10-13" as const };
    const initialEntries = await prisma.journalEntry.count();
    const first = await createConsolidatedInvoice(prisma, ids, when);
    expect(first.draft.total).toBe(expected);
    expect(first.difference).toBe(0n);
    const detail = await getInvoiceDetail(prisma, first.draft.id, when);
    expect(detail?.consolidationSources.map(({ id }) => id)).toEqual(ids);
    expect(detail?.lines).toHaveLength(6);
    expect(detail?.lines.filter((line) => line.kind === "amount").map((line) => line.date)).toEqual(
      ["2051-10-11", "2051-10-12", "2051-10-13"],
    );
    await expect(createConsolidatedInvoice(prisma, ids, when)).rejects.toThrow("請求書がある");
    const query = { type: "delivery", q: "合算の納品", today: when.today, page: 1 } as const;
    expect((await listSales(prisma, { ...query, queue: "billed" })).total).toBe(3);
    expect(await prisma.journalEntry.count()).toBe(initialEntries);
    await discardInvoiceDraft(prisma, first.draft.id, options);
    expect((await listSales(prisma, { ...query, queue: "awaiting-invoice" })).total).toBe(3);
    const otherPartner = await createPartner(
      prisma,
      { name: "同時に選べない架空の顧客", kind: "customer" },
      options,
    );
    const different = await issued({
      docType: "delivery",
      partnerId: otherPartner.id,
      issueDate: "2051-10-12",
      title: "別の取引先",
    });
    await expect(createConsolidatedInvoice(prisma, [ids[0]!, different.id], when)).rejects.toThrow(
      "同じ取引先",
    );
    const race = await Promise.allSettled([
      createConsolidatedInvoice(prisma, ids, when),
      createConsolidatedInvoice(prisma, [...ids].reverse(), when),
    ]);
    const made = race.filter((result) => result.status === "fulfilled");
    expect(made).toHaveLength(1);
    const consolidated = await issueInvoice(prisma, made[0]!.value.draft.id, options);
    expect(consolidated.journalEntryId).not.toBeNull();
    expect(await prisma.journalEntry.count()).toBe(initialEntries + 1);
    await voidInvoice(prisma, consolidated.id, { reason: "架空の合算請求の取消" }, options);
    expect((await listSales(prisma, { ...query, queue: "awaiting-invoice" })).total).toBe(3);
  });

  it("issues a reviewed draft once and rejects a stale review before posting", async () => {
    const input = draftInput({ title: "確認する下書き" });
    const draft = await createInvoiceDraft(prisma, input, options);
    const today = draft.issueDate;
    const reviewed = await getInvoiceDetail(prisma, draft.id, { today });
    expect(reviewed?.draftReviewToken).toMatch(/^[a-f0-9]{64}$/);
    await updateInvoiceDraft(prisma, draft.id, { ...input, title: "更新した件名" }, options);
    await expect(
      issueInvoice(prisma, draft.id, { ...options, reviewToken: reviewed!.draftReviewToken! }),
    ).rejects.toThrow("確認した内容が変わりました");
    const current = await getInvoiceDetail(prisma, draft.id, { today });
    expect(current).toMatchObject({ status: "draft", journalEntry: null });

    const issueOptions = { ...options, reviewToken: current!.draftReviewToken! };
    const results = await Promise.allSettled([
      issueInvoice(prisma, draft.id, issueOptions),
      issueInvoice(prisma, draft.id, issueOptions),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const history = await loadInvoiceHistory(prisma, draft.id);
    expect(history.filter((row) => row.action === "invoice.issue")).toHaveLength(1);
    expect(history.filter((row) => row.action === "invoice.send")).toHaveLength(0);
  });

  it("serializes simultaneous send requests, blocks uncertain delivery, and audits safe retries", async () => {
    const invoice = await issued({ title: "送付の競合テスト" });
    const key = "8f3af271-d764-4947-98e3-fc72a1ecda15";
    const otherKey = "b76a08bf-092f-4d60-9d95-53ab37a38913";
    const request = { key, pdfDocumentId: null, review: { mode: "unsent" } } as const;
    const results = await Promise.all([
      reserveInvoiceMail(prisma, invoice.id, request, options),
      reserveInvoiceMail(prisma, invoice.id, request, options),
    ]);
    expect(results.sort()).toEqual(["processing", "reserved"]);
    await expect(
      markInvoiceSent(prisma, invoice.id, { sentTo: "test@example.com" }, options),
    ).rejects.toThrow("メールの送付結果");
    await finishInvoiceMail(
      prisma,
      invoice.id,
      key,
      { status: "uncertain", error: "record_failed" },
      options,
    );
    expect(
      await reserveInvoiceMail(prisma, invoice.id, { ...request, key: otherKey }, options),
    ).toBe("uncertain");
    await expect(
      resolveInvoiceMailAttempt(prisma, invoice.id, otherKey, { sent: false }, options),
    ).rejects.toThrow("送付の状態が変わりました");
    await resolveInvoiceMailAttempt(prisma, invoice.id, key, { sent: false }, options);
    expect(
      await reserveInvoiceMail(prisma, invoice.id, { ...request, key: otherKey }, options),
    ).toBe("reserved");
    await finishInvoiceMail(
      prisma,
      invoice.id,
      otherKey,
      {
        status: "succeeded",
        sentTo: "billing@example.com",
        subject: "発行した書類",
      },
      options,
    );
    expect(await reserveInvoiceMail(prisma, invoice.id, request, options)).toBe("already_sent");
    const stored = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(stored).toMatchObject({
      status: "sent",
      sentTo: "billing@example.com",
      mailAttemptStatus: "succeeded",
      mailAttemptError: null,
    });
    expect(stored.sentAt).toBeInstanceOf(Date);
    const history = await loadInvoiceHistory(prisma, invoice.id);
    const attempts = history.filter((row) => row.action === "invoice.mail_attempt");
    expect(attempts.map((row) => row.after)).toMatchObject([
      { status: "processing", error: null },
      { status: "uncertain", error: "record_failed" },
      { status: "failed", error: "verified_unsent" },
      { status: "processing", error: null },
    ]);
    expect(history.find((row) => row.action === "invoice.send")?.after).toMatchObject({
      attemptStatus: "succeeded",
      mailSubject: "発行した書類",
    });
  });
  it("copies the configured note and logo to a new document and freezes its delivery fields", async () => {
    await saveDocumentPreset(prisma, "quote", { note: "架空の既定備考" }, options);
    await saveDocumentPreset(prisma, "quote", { subject: "お見積り {{書類番号}}" }, options);
    expect((await listDocumentPresets(prisma)).quote).toMatchObject({
      note: "架空の既定備考",
      subject: "お見積り {{書類番号}}",
    });
    const logo = new Uint8Array([1, 2, 3, 4]);
    await updateInvoiceLogo(prisma, logo, options);
    const draft = await createInvoiceDraft(
      prisma,
      draftInput({
        docType: "quote",
        note: undefined,
        deliveryDeadline: "2051-07-05",
        deliveryPlace: "架空の納品先",
      }),
      options,
    );
    const read = () => getInvoiceDetail(prisma, draft.id, { today: "2051-06-01" });
    expect(await read()).toMatchObject({
      note: "架空の既定備考",
      deliveryDeadline: "2051-07-05",
      deliveryPlace: "架空の納品先",
      issuer: { logoImage: "data:image/png;base64,AQIDBA==" },
    });
    await issueInvoice(prisma, draft.id, options);
    await updateInvoiceLogo(prisma, null, options);
    await saveDocumentPreset(prisma, "quote", { note: "更新後の備考" }, options);
    expect(await read()).toMatchObject({
      note: "架空の既定備考",
      issuer: { logoImage: "data:image/png;base64,AQIDBA==" },
    });
  });

  it("tracks the reviewed set of attachments separately from an issued document", async () => {
    const invoice = await issued({ docType: "quote" });
    const documentId = newId();
    await prisma.document.create({
      data: {
        id: documentId,
        kind: "other",
        storageKey: "test-attachment/" + documentId,
        sha256: "312".padEnd(64, "0"),
        mime: "application/pdf",
        byteSize: 100,
        source: "upload",
        uploadedBy: actor,
      },
    });
    const target = { invoiceId: invoice.id };
    await addDocumentMailAttachment(prisma, target, documentId, "案内.pdf", options);
    const rows = await listDocumentMailAttachments(prisma, target);
    expect(rows).toMatchObject([{ filename: "案内.pdf" }]);
    expect(await matchDocumentMailAttachments(prisma, target, [])).toBeNull();
    expect(await matchDocumentMailAttachments(prisma, target, [rows[0]!.id])).toEqual(rows);
    await removeDocumentMailAttachment(prisma, target, rows[0]!.id, options);
    expect(await listDocumentMailAttachments(prisma, target)).toEqual([]);
    expect(await getInvoiceDetail(prisma, invoice.id, { today: "2051-06-01" })).toMatchObject({
      status: "issued",
    });
  });
  it("計上日の期で売上・税・年齢表を集計し、発行日の期で採番する", async () => {
    const partner = await prisma.partner.create({
      data: {
        id: newId(),
        name: "架空の請求先",
        kind: "customer",
        billingClosingDay: 20,
        billingDueMonths: 1,
        billingDueDay: 31,
        invoiceRounding: "half_up",
      },
    });
    const source = await createInvoiceDraft(
      prisma,
      draftInput({
        docType: "delivery",
        partnerId: partner.id,
        issueDate: "2052-03-28",
        deliveryDate: "2052-04-05",
        lines: [fixtureLine(0, { quantity: "1.25", unitPrice: "12.34" })],
      }),
      options,
    );
    await issueInvoice(prisma, source.id, options);
    const converted = await createInvoiceDraft(
      prisma,
      draftInput({
        partnerId: partner.id,
        issueDate: "2052-03-30",
        sourceInvoiceId: source.id,
        lines: [fixtureLine(0, { quantity: "1.25", unitPrice: "12.34" })],
      }),
      options,
    );
    expect(converted.dueDate).toBeNull();
    const beforeReport = await loadReportSource(prisma);
    const period = resolveReportPeriod({ fy: 52 }, beforeReport.fiscalYears, "2052-04-05")!;
    const beforeMonthly = buildMonthlyTrend(beforeReport, period);
    const beforeTax = buildConsumptionTaxSummary(
      await loadFinancialStatementsSource(prisma),
      exclusiveYear.id,
    );
    const invoice = await issueInvoice(prisma, converted.id, options);
    expect(invoice.number).toMatch(/^INV-2051-/);
    expect(invoice.total).toBe(17n);
    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: invoice.journalEntryId! },
    });
    expect(entry.fiscalYearId).toBe(exclusiveYear.id);
    expect(fromDbDate(entry.entryDate)).toBe("2052-04-05");
    await prisma.partner.update({ where: { id: partner.id }, data: { invoiceRounding: "up" } });
    const detail = await getInvoiceDetail(prisma, invoice.id, { today: "2052-04-06" });
    expect(detail).toMatchObject({
      invoiceRounding: "half_up",
      total: 17n,
      revenueDate: "2052-04-05",
    });
    const csv = await exportInvoiceCsv(prisma, { fiscalYearId: exclusiveYear.id });
    expect(new TextDecoder().decode(csv.content)).toContain("12.34");
    const report = await loadReportSource(prisma);
    const before = await loadAgingReport(prisma, report, "receivable", "2052-04-04");
    const after = await loadAgingReport(prisma, report, "receivable", "2052-04-05");
    expect(before.rows.find((row) => row.id === partner.id)).toBeUndefined();
    expect(after.rows.find((row) => row.id === partner.id)?.total).toBe(17n);
    const monthly = buildMonthlyTrend(report, period);
    const accountId = (await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } }))
      .revenueAccountId;
    const sales = (trend: typeof monthly) =>
      trend.rows.find((row) => row.accountId === accountId)?.value[0] ?? 0n;
    expect(monthly.columns[0]?.key).toBe("2052-04");
    expect(sales(monthly) - sales(beforeMonthly)).toBe(15n);
    const tax = buildConsumptionTaxSummary(
      await loadFinancialStatementsSource(prisma),
      exclusiveYear.id,
    );
    expect(tax.sales.taxAmount - beforeTax.sales.taxAmount).toBe(2n);
    await expect(
      recordInvoicePayment(
        prisma,
        invoice.id,
        payment({ paidOn: "2052-03-29", amount: "17" }),
        options,
      ),
    ).rejects.toThrow("発行日");
    await recordInvoicePayment(
      prisma,
      invoice.id,
      payment({ paidOn: "2052-04-05", amount: "17" }),
      options,
    );
    expect((await getInvoiceDetail(prisma, invoice.id, { today: "2052-04-05" }))?.balance).toBe(0n);
  });

  it("合算と再発行で小数の単価を引き継ぐ", async () => {
    const lines = [fixtureLine(0, { quantity: "1.25", unitPrice: "12.34" })];
    const first = await issued({ docType: "delivery", issueDate: "2052-09-01", lines });
    const second = await issued({ docType: "delivery", issueDate: "2052-09-02", lines });
    const { draft: combined } = await createConsolidatedInvoice(prisma, [first.id, second.id], {
      ...options,
      today: "2052-10-01",
    });
    expect(combined.dueDate).not.toBeNull();
    const input = await loadInvoiceDraftInput(prisma, combined.id);
    expect(
      input?.values.lines.filter((line) => line.kind === "amount").map((line) => line.unitPrice),
    ).toEqual(["12.34", "12.34"]);
    const invoice = await issueInvoice(prisma, combined.id, options);
    expect(invoice.total).toBe(33n);
    await voidInvoice(prisma, invoice.id, { reason: "架空の再発行" }, options);
    const copy = await createInvoiceDraft(
      prisma,
      { ...input!.values, issueDate: "2052-10-02", revenueDate: "2052-09-30" },
      options,
    );
    const replacement = await issueInvoice(prisma, copy.id, options);
    expect(replacement.total).toBe(33n);
    expect(replacement.revenueDate).toBe("2052-09-30");
  });

  it("発行日の前月に計上し、無効で反対仕訳を作る", async () => {
    const invoice = await issued({ issueDate: "2052-07-01", revenueDate: "2052-06-30" });
    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: invoice.journalEntryId! },
    });
    expect(fromDbDate(entry.entryDate)).toBe("2052-06-30");
    await voidInvoice(prisma, invoice.id, { reason: "架空の再発行" }, options);
    const original = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: entry.id },
      include: { reversal: true },
    });
    expect(original.reversal?.kind).toBe("reversal");
  });

  it.each(["2053-06-15", "2099-01-01"])("計上日 %s を拒否する", async (revenueDate) => {
    const draft = await createInvoiceDraft(
      prisma,
      draftInput({ issueDate: "2053-07-15", revenueDate }),
      options,
    );
    expect(ledgerErrors(await rejectionOf(issueInvoice(prisma, draft.id, options)))[0]?.field).toBe(
      "revenueDate",
    );
  });

  it("期末の前受金と計上日の消込を分け、期全体の締めでは両方の取消を止める", async () => {
    const year = await createFiscalYear(prisma, {
      no: 9301,
      startDate: "2931-01-01",
      endDate: "2931-12-31",
    });
    await createFiscalYear(prisma, { no: 9302, startDate: "2932-01-01", endDate: "2932-12-31" });
    const partner = await createPartner(
      prisma,
      { name: "架空の前受先", kind: "customer" },
      options,
    );
    const today = "2931-12-25";
    const before = await countOpenReceivableInvoices(prisma, today);
    const invoice = await issued({
      issueDate: "2931-12-10",
      revenueDate: "2932-01-31",
      partnerId: partner.id,
    });
    const query = {
      type: "invoice",
      queue: "receivable",
      partner: partner.id,
      page: 1,
      today,
    } as const;
    expect(await listSales(prisma, query)).toMatchObject({
      outstanding: invoice.total,
      counts: { receivable: 1 },
    });
    expect(await countOpenReceivableInvoices(prisma, today)).toBe(before + 1);
    const list = await listReceivableInvoices(prisma, { today, status: "open", page: 1 });
    expect(list.total).toBe(before + 1);
    // The other tests of the file leave their balances: the payment is compared with before it.
    const balances = async () => {
      const sheet = buildFinancialStatements(
        await loadFinancialStatementsSource(prisma),
        year.id,
      ).balanceSheet;
      return ["1200", "2200"].map(
        (code) =>
          sheet.lines.find(
            (line) => line.kind === "amount" && line.accountIds.includes(refs.account(code)),
          )?.amount ?? 0n,
      ) as [bigint, bigint];
    };
    const [receivable, advances] = await balances();
    await recordInvoicePayment(
      prisma,
      invoice.id,
      payment({ paidOn: today, amount: "99000", fee: "1000" }),
      options,
    );
    const first = (await storedPayments(invoice.id))[0]!;
    expect(await entryLines(first.journalEntryId)).toEqual([
      ["debit", "1100", 99000n, "na", 0n],
      ["debit", "5400", 1000n, "purchase_10", 90n],
      ["credit", "2200", 100000n, "na", 0n],
    ]);
    expect(await entryLines(first.applicationEntryId!)).toEqual([
      ["debit", "2200", 100000n, "na", 0n],
      ["credit", "1200", 100000n, "na", 0n],
    ]);
    const source = await loadReportSource(prisma);
    const aging = async (date: CalendarDate) =>
      (await loadAgingReport(prisma, source, "receivable", date)).rows.find(
        (row) => row.id === partner.id,
      );
    expect(await aging("2931-12-31")).toBeUndefined();
    expect(await aging("2932-01-31")).toMatchObject({
      total: invoice.total - 100000n,
      lastPayment: "2932-01-31",
    });
    expect(await balances()).toEqual([receivable, advances + 100000n]);
    await prisma.fiscalYear.update({
      where: { id: year.id },
      data: { lockedThrough: toDbDate("2931-12-31") },
    });
    await expect(
      recordInvoicePayment(prisma, invoice.id, payment({ paidOn: today, amount: "100" }), options),
    ).rejects.toThrow("締め");
    await expect(
      cancelInvoicePayment(
        prisma,
        invoice.id,
        { paymentId: first.id, reason: "入金の訂正" },
        options,
      ),
    ).rejects.toThrow("締め");
    expect(
      await prisma.journalEntry.count({
        where: { reversalOfId: { in: [first.journalEntryId, first.applicationEntryId!] } },
      }),
    ).toBe(0);
    await prisma.fiscalYear.update({
      where: { id: year.id },
      data: { lockedThrough: toDbDate("2931-11-30") },
    });
    await cancelInvoicePayment(
      prisma,
      invoice.id,
      { paymentId: first.id, reason: "入金の訂正" },
      options,
    );
    const reversed = await prisma.journalEntry.findMany({
      where: { reversalOfId: { in: [first.journalEntryId, first.applicationEntryId!] } },
    });
    expect(reversed.map((row) => fromDbDate(row.entryDate)).sort()).toEqual([
      "2931-12-25",
      "2932-01-31",
    ]);
    await voidInvoice(prisma, invoice.id, { reason: "試験終了" }, options);
  });

  it.each(["明細", "照合"])("前受金の全額入金と取消（%s）", async (route) => {
    const date = "2932-03-10";
    const invoice = await issued({ issueDate: date, revenueDate: "2932-03-31" });
    const bank = await statementLine(invoice.total, date);
    expect(
      (await loadDepositCandidates(prisma, invoice.id)).some((row) => row.id === bank.id),
    ).toBe(true);
    expect(
      (await loadDepositReview(prisma, bank.id, date))?.choices.find((row) => row.id === invoice.id)
        ?.applicationDate,
    ).toBe("2932-03-31");
    if (route === "照合") {
      await reconcileIncomingDeposit(
        prisma,
        bank.id,
        {
          expectedRemaining: String(invoice.total),
          fee: "0",
          allocations: [
            {
              kind: "invoice",
              id: invoice.id,
              applied: String(invoice.total),
              expectedBalance: String(invoice.total),
            },
          ],
        },
        options,
      );
    } else {
      await recordInvoicePayment(
        prisma,
        invoice.id,
        payment({ paidOn: date, walletTransactionId: bank.id }),
        options,
      );
    }
    expect(await getInvoiceDetail(prisma, invoice.id, { today: date })).toMatchObject({
      balance: 0n,
      status: "paid",
    });
    const paid = (await storedPayments(invoice.id))[0]!;
    const reason = "再確認";
    if (route === "照合")
      await cancelIncomingDeposit(
        prisma,
        bank.id,
        { journalEntryId: paid.journalEntryId, reason },
        options,
      );
    else {
      await expect(
        reopenWalletTransaction(prisma, bank.id, { reason }, options),
      ).rejects.toMatchObject({ code: "INVOICE_PAYMENT" });
      await cancelInvoicePayment(prisma, invoice.id, { paymentId: paid.id, reason }, options);
    }
    expect(
      await prisma.journalEntry.count({
        where: { reversalOfId: { in: [paid.journalEntryId, paid.applicationEntryId!] } },
      }),
    ).toBe(2);
    expect(
      await prisma.walletTransaction.findUniqueOrThrow({ where: { id: bank.id } }),
    ).toMatchObject({ status: "pending", journalEntryId: null });
    await voidInvoice(prisma, invoice.id, { reason }, options);
  });

  it("入金の月を締めた後は最初の開いた日に反対仕訳を登録する", async () => {
    const invoice = await issued({ issueDate: "2932-04-01", revenueDate: "2932-05-31" });
    const paidOn = "2932-04-12";
    const year = await prisma.fiscalYear.findFirstOrThrow({ where: { no: 9302 } });
    await recordInvoicePayment(prisma, invoice.id, payment({ paidOn }), options);
    const paid = (await storedPayments(invoice.id))[0]!;
    await prisma.fiscalYear.update({
      where: { id: year.id },
      data: { lockedThrough: toDbDate("2932-04-30") },
    });
    await cancelInvoicePayment(prisma, invoice.id, { paymentId: paid.id, reason: "訂正" }, options);
    const reversed = await prisma.journalEntry.findMany({
      where: { reversalOfId: { in: [paid.journalEntryId, paid.applicationEntryId!] } },
    });
    expect(reversed.map((row) => fromDbDate(row.entryDate)).sort()).toEqual([
      "2932-05-01",
      "2932-05-31",
    ]);
    await voidInvoice(prisma, invoice.id, { reason: "試験終了" }, options);
  });

  describe("advance invoices", () => {
    const date = "2052-06-20";
    const input = (amount: string, advance = false): Partial<InvoiceDraftInput> => ({
      advance,
      issueDate: "2052-06-01",
      pricesIncludeTax: true,
      lines: [fixtureLine(0, { name: advance ? "着手金" : "納品", unitPrice: amount })],
    });
    const paid = async (amount = "330000", customer = partnerId) => {
      const source = await issued({ ...input(amount, true), partnerId: customer });
      expect(source.journalEntryId).toBeNull();
      await recordInvoicePayment(prisma, source.id, payment({ amount }), options);
      return source;
    };
    const selection = (source: InvoiceRecord, amount = "330000") => ({
      invoiceId: source.id,
      amount,
    });
    const remaining = async (source: InvoiceRecord) =>
      (await getInvoiceDetail(prisma, source.id, { today: date }))?.advanceRemaining;
    const cancel = async (invoice: InvoiceRecord, index = 0) =>
      cancelInvoicePayment(
        prisma,
        invoice.id,
        { paymentId: (await storedPayments(invoice.id))[index]!.id, reason: "取消" },
        options,
      );
    const liability = async () => {
      const lines = await prisma.journalLine.findMany({
        where: { account: { code: "2200" } },
        select: { side: true, amount: true },
      });
      return lines.reduce((sum, l) => sum + (l.side === "credit" ? l.amount : -l.amount), 0n);
    };
    it("posts the entire sale, applies the deposit atomically and restores it on void", async () => {
      const before = await liability();
      const source = await paid();
      const target = await issued({ ...input("1100000"), advances: [selection(source)] });
      expect(target.balance).toBe(770000n);
      expect(await remaining(source)).toBe(0n);
      expect(await liability()).toBe(before);
      expect((await getInvoiceReceipts(prisma, source.id, { today: date }))?.defaults.proviso).toBe(
        "着手金として",
      );
      const [entry] = await storedPayments(target.id);
      expect(await entryLines(entry!.journalEntryId)).toEqual([
        ["debit", "2200", 330000n, "na", 0n],
        ["credit", "1200", 330000n, "na", 0n],
      ]);
      await expect(cancel(target)).rejects.toThrow();
      await expect(cancel(source)).rejects.toThrow(target.number);
      await voidInvoice(prisma, target.id, { reason: "無効" }, options);
      expect(await remaining(source)).toBe(330000n);
      expect(await liability()).toBe(before + 330000n);
      await cancel(source);
      expect(await liability()).toBe(before);
    });
    it("issues a receipt for the cash portion only", async () => {
      const source = await paid();
      const target = await issued({ ...input("1100000"), advances: [selection(source)] });
      await recordInvoicePayment(prisma, target.id, payment({ amount: "770000" }), options);
      const receipt = await issueReceipt(
        prisma,
        target.id,
        { issueDate: date, proviso: "", note: "", recipientName: "" },
        { ...options, today: date },
      );
      expect(receipt.amount).toBe(770000n);
      expect(
        (await getInvoiceReceipts(prisma, target.id, { today: date }))?.defaults,
      ).toMatchObject({ amount: 770000n, stampHelp: RECEIPT_STAMP_HELP });
      const pdf = (id: string) => getReceiptPdfData(prisma, id);
      expect(await pdf(target.id)).toMatchObject({ rates: [], stampNote: RECEIPT_STAMP_NOTE });
      const receiptOf = async (amount: string) => {
        const advance = await paid(amount);
        await issueReceipt(
          prisma,
          advance.id,
          { issueDate: date, proviso: "", note: "", recipientName: "" },
          { ...options, today: date },
        );
        return (await pdf(advance.id))?.stampNote;
      };
      expect(await receiptOf("50000")).toBe(RECEIPT_STAMP_NOTE);
      expect(await receiptOf("49999")).toBeNull();
    });
    it("splits and combines advances, including full payment", async () => {
      const a = await paid(),
        b = await paid();
      const first = await issued({ ...input("100000"), advances: [selection(a, "100000")] });
      expect(first.status).toBe("paid");
      expect((await getInvoiceReceipts(prisma, first.id, { today: date }))?.canIssue).toBe(false);
      const second = await issued({
        ...input("560000"),
        advances: [selection(a, "230000"), selection(b)],
      });
      expect(second.status).toBe("paid");
      expect(await remaining(a)).toBe(0n);
      expect(await remaining(b)).toBe(0n);
    });
    it("reverses a later application and refund separately", async () => {
      const source = await paid();
      const target = await issued(input("500000"));
      await applyInvoiceAdvance(
        prisma,
        target.id,
        { advanceInvoiceId: source.id, amount: "100000", paidOn: date },
        { ...options, today: date },
      );
      await expect(voidInvoice(prisma, target.id, { reason: "無効" }, options)).rejects.toThrow(
        "入金が残っています",
      );
      expect((await cancel(target)).balance).toBe(500000n);
      const refund = await refundInvoiceAdvance(
        prisma,
        source.id,
        { amount: "200000", paidOn: date, walletId: bankWalletId },
        { ...options, today: date },
      );
      expect(refund.status).toBe("paid");
      expect(await remaining(source)).toBe(130000n);
      await expect(cancel(source)).rejects.toThrow(source.number);
      expect((await cancel(source, 1)).status).toBe("paid");
      expect(await remaining(source)).toBe(330000n);
    });
    it("refunds the rest of a partly applied advance and lists it as settled", async () => {
      const source = await paid();
      await issued({ ...input("1100000"), advances: [selection(source, "130000")] });
      const list = async () => {
        const page = await listSales(prisma, {
          type: "advance",
          queue: "all",
          page: 1,
          today: date,
          q: source.number,
        });
        return { ...page.counts, queue: page.rows[0]?.queue };
      };
      expect(await list()).toMatchObject({ remaining: 1, paid: 0, queue: "paid" });
      await refundInvoiceAdvance(
        prisma,
        source.id,
        { amount: "200000", paidOn: date, walletId: bankWalletId },
        { ...options, today: date },
      );
      // The application belongs to the other invoice; it is never copied here.
      expect((await storedPayments(source.id)).map((p) => p.kind)).toEqual([undefined, "refund"]);
      expect(await remaining(source)).toBe(0n);
      expect(await list()).toMatchObject({ remaining: 0, paid: 1, queue: "paid" });
      await cancel(source, 1);
      expect(await storedPayments(source.id)).toHaveLength(2);
      expect(await remaining(source)).toBe(200000n);
    });
    it("allows only one concurrent issue to use an advance", async () => {
      const source = await paid();
      const drafts = await Promise.all(
        [1, 2].map(() =>
          createInvoiceDraft(
            prisma,
            draftInput({ ...input("1100000"), advances: [selection(source)] }),
            options,
          ),
        ),
      );
      const results = await Promise.allSettled(
        drafts.map((d) => issueInvoice(prisma, d.id, options)),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await remaining(source)).toBe(0n);
      expect(
        await prisma.invoice.count({
          where: { id: { in: drafts.map((d) => d.id) }, status: "draft", journalEntryId: null },
        }),
      ).toBe(1);
    });
    it("rejects a closed period and respects the merged customer", async () => {
      const old = await prisma.partner.create({
        data: { id: newId(), kind: "customer", name: "架空統合先", nameKana: "カクウトウゴウサキ" },
      });
      const next = await prisma.partner.create({
        data: { id: newId(), kind: "customer", name: "架空統合先", nameKana: "カクウトウゴウサキ" },
      });
      const source = await paid("330000", old.id);
      const target = await issued({ ...input("1100000"), partnerId: next.id });
      const data = { advanceInvoiceId: source.id, amount: "100000", paidOn: date };
      await expect(
        applyInvoiceAdvance(prisma, target.id, data, { ...options, today: date }),
      ).rejects.toThrow();
      await decidePartnerDuplicate(prisma, old.id, next.id, "merge", actor);
      await expect(
        applyInvoiceAdvance(
          prisma,
          target.id,
          { ...data, paidOn: "2053-06-30" },
          { ...options, today: "2053-07-01" },
        ),
      ).rejects.toThrow();
      expect(
        (await applyInvoiceAdvance(prisma, target.id, data, { ...options, today: date })).balance,
      ).toBe(1000000n);
    });
    it("matches a statement, allocates the remainder and reconciles 2200 with the list", async () => {
      const source = await issued(input("330000", true));
      const bank = await statementLine(329000n, date);
      expect(
        (await loadInvoicesForDeposit(prisma, bank.id, { today: date }))?.invoices.some(
          (i) => i.id === source.id,
        ),
      ).toBe(true);
      await recordInvoicePayment(
        prisma,
        source.id,
        payment({ walletTransactionId: bank.id }),
        options,
      );
      const second = await statementLine(560n, date);
      await reconcileIncomingDeposit(
        prisma,
        second.id,
        {
          expectedRemaining: "560",
          fee: "440",
          allocations: [
            { kind: "invoice", id: source.id, applied: "1000", expectedBalance: "1000" },
          ],
        },
        options,
      );
      expect(await remaining(source)).toBe(330000n);
      const sales = await listSales(prisma, {
        type: "advance",
        queue: "all",
        page: 1,
        today: date,
      });
      expect(sales.advanceRemaining).toBe(await liability());
    });
    it("keeps advance invoices out of revenue, receivables, aging and consumption tax", async () => {
      const partner = await prisma.partner.create({
        data: { id: newId(), kind: "customer", name: "架空前受先" },
      });
      const before = await loadReportSource(prisma);
      const period = resolveReportPeriod({ fy: 52 }, before.fiscalYears, date)!;
      const beforeTax = buildConsumptionTaxSummary(
        await loadFinancialStatementsSource(prisma),
        exclusiveYear.id,
      );
      await paid("330000", partner.id);
      const after = await loadReportSource(prisma);
      expect(
        (await loadAgingReport(prisma, after, "receivable", date)).rows.some(
          (r) => r.id === partner.id,
        ),
      ).toBe(false);
      const accounts = after.accounts
        .filter((a) => a.kind === "revenue" || a.code === "1200")
        .map((a) => a.id);
      const figures = (report: typeof after) =>
        buildMonthlyTrend(report, period)
          .rows.filter((r) => r.accountId && accounts.includes(r.accountId))
          .map((r) => r.value);
      expect(figures(after)).toEqual(figures(before));
      expect(
        buildConsumptionTaxSummary(await loadFinancialStatementsSource(prisma), exclusiveYear.id)
          .sales,
      ).toEqual(beforeTax.sales);
    });
  });

  it("品目に写した値を変えても発行済み・下書き・定期請求の明細は変わらない", async () => {
    const name = "架空の作業 " + newId();
    const line = { ...FIXTURE_LINES[0]!, name, unitPrice: "120" };
    const lines = [
      line,
      line,
      { ...line, name: name + "値引き", unitPrice: "-5" },
      { ...line, name: name + "追加" },
    ];
    const document = await issued({ docType: "quote", lines });
    const draft = await createInvoiceDraft(prisma, draftInput({ lines: [line] }), options);
    const recurring = await createRecurringInvoice(
      prisma,
      {
        name,
        partnerId,
        title: name,
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        lines: [line],
        frequency: "monthly",
        issueDay: "1",
        targetMonthOffset: "0",
        dueMonths: "1",
        dueDay: "31",
        startDate: "2051-06-01",
        endDate: "",
      },
      options,
    );
    const snapshot = async () => [
      await prisma.invoice.findMany({
        where: { id: { in: [document.id, draft.id] } },
        select: { lines: true },
        orderBy: { id: "asc" },
      }),
      await prisma.recurringInvoice.findUniqueOrThrow({
        where: { id: recurring.id },
        select: { lines: true },
      }),
    ];
    const before = await snapshot();
    const candidates = (await previousInvoiceItems(prisma)).filter((row) =>
      row.name.startsWith(name),
    );
    expect(candidates).toMatchObject([
      { name, count: 2, unitPrice: "120" },
      { name: name + "追加", count: 1 },
    ]);
    expect(
      await registerPreviousInvoiceItems(
        prisma,
        candidates.map((row) => row.name),
        actor,
      ),
    ).toBe(2);
    const item = await prisma.invoiceItem.findFirstOrThrow({ where: { name } });
    await saveInvoiceItem(prisma, { unitPrice: "250" }, actor, item.id);
    expect(await snapshot()).toEqual(before);
    expect((await loadInvoiceFormOptions(prisma)).items).toContainEqual(
      expect.objectContaining({ name, unitPrice: "250" }),
    );
    await prisma.recurringInvoice.update({
      where: { id: recurring.id },
      data: { isActive: false },
    });
  });
});
