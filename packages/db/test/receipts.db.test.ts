import type { CalendarDate } from "@niho-finance/ledger";
import type { Company, PrismaClient } from "../src/prisma";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  attachReceiptPdf,
  cancelInvoicePayment,
  cancelManualTradeSettlement,
  getSaleReceiptCandidate,
  getReceiptPdfDataById,
  issueSaleReceipt,
  issueStandaloneReceipt,
  reserveReceiptMail,
  finishReceiptMail,
  linkStandaloneReceipt,
  listReceiptLinkCandidates,
  listSales,
  listSaleReceiptCandidates,
  postManualTradeSettlement,
  postSimpleEntry,
  voidJournalEntry,
  createInvoiceDraft,
  describeAuditTargets,
  getDocumentDetail,
  getInvoiceDetail,
  getInvoiceReceipts,
  getReceiptPdfData,
  issueInvoice,
  issueReceipt,
  loadActionCenter,
  listInvoices,
  loadInvoiceHistory,
  newId,
  recordInvoicePayment,
  registerDocument,
  SettingsError,
  updateInvoiceSeal,
  voidInvoice,
  voidReceipt,
  type InvoiceDraftInput,
  type InvoiceRecord,
  type StandaloneReceiptInput,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const actor = "receipt-tester@example.com";
const options = { actor };
/** 第 67 期 (2067-04-01〜2068-03-31) is this file's own year. */
const TODAY: CalendarDate = "2067-07-01";

function settingsError(error: unknown) {
  expect(error).toBeInstanceOf(SettingsError);
  const { message, field } = error as SettingsError;
  return { message, field };
}

/**
 * 領収書 (18-invoicing §15): only a paid invoice takes one, numbered RC-<期>-<連番>, one in force per
 * invoice, frozen after the issue (application and DB), voided and issued again, blocking the
 * invoice's 入金の取消 and 無効, with the copies fixed and every write in the audit log.
 */
describe.skipIf(!hasTestDatabase)("receipts (領収書)", () => {
  let prisma: PrismaClient;
  let company: Company;
  let partnerId: string;
  let bankWalletId: string;

  beforeAll(async () => {
    prisma = testPrisma();
    await createFiscalYear(prisma, { no: 67, startDate: "2067-04-01", endDate: "2068-03-31" });
    company = await prisma.company.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
    partnerId = (
      await prisma.partner.create({
        data: {
          id: newId(),
          name: "架空受領株式会社",
          kind: "customer",
          address: "架空県架空市 1-2-3",
        },
      })
    ).id;
    bankWalletId = (await prisma.wallet.findFirstOrThrow({ where: { name: "架空銀行 普通" } })).id;
  });

  afterAll(async () => {
    if (!company) return;
    await prisma.company.update({ where: { id: company.id }, data: { name: company.name } });
  });

  const draftInput = (overrides: Partial<InvoiceDraftInput> = {}): InvoiceDraftInput => ({
    docType: "invoice",
    partnerId,
    title: "架空アプリの保守",
    issueDate: "2067-06-01",
    dueDate: "",
    pricesIncludeTax: false,
    note: "",
    revenueAccountId: "",
    segmentId: "",
    sourceInvoiceId: "",
    lines: [
      {
        date: "",
        name: "保守 一式",
        quantity: "1",
        unit: "式",
        unitPrice: "100,000",
        taxCategoryCode: "sales_10",
      },
    ],
    ...overrides,
  });

  async function issued(overrides: Partial<InvoiceDraftInput> = {}): Promise<InvoiceRecord> {
    const draft = await createInvoiceDraft(prisma, draftInput(overrides), options);
    return issueInvoice(prisma, draft.id, options);
  }

  /** Issued and paid in full on 6/20 (入金 109,340 円 + 振込手数料 660 円 = 110,000 円). */
  async function paid(overrides: Partial<InvoiceDraftInput> = {}): Promise<InvoiceRecord> {
    const invoice = await issued(overrides);
    return recordInvoicePayment(
      prisma,
      invoice.id,
      {
        paidOn: "2067-06-20",
        walletId: bankWalletId,
        amount: "109,340",
        fee: "660",
        walletTransactionId: "",
      },
      options,
    );
  }

  const issueOn = (invoiceId: string, issueDate: CalendarDate = "2067-06-25", proviso = "") =>
    issueReceipt(prisma, invoiceId, { issueDate, proviso }, { ...options, today: TODAY });

  it("issues only for a paid invoice", async () => {
    const draft = await createInvoiceDraft(prisma, draftInput(), options);
    expect(settingsError(await rejectionOf(issueOn(draft.id))).message).toBe(
      "領収書を発行できるのは入金済みの請求書だけです（この請求書は下書きです）",
    );
    const open = await issued();
    expect(settingsError(await rejectionOf(issueOn(open.id))).message).toBe(
      "領収書を発行できるのは入金済みの請求書だけです（この請求書は発行済みです）",
    );
    // A partial payment leaves it 発行済み.
    await recordInvoicePayment(
      prisma,
      open.id,
      {
        paidOn: "2067-06-10",
        walletId: bankWalletId,
        amount: "10,000",
        fee: "",
        walletTransactionId: "",
      },
      options,
    );
    expect(settingsError(await rejectionOf(issueOn(open.id))).message).toMatch(
      /入金済みの請求書だけ/,
    );
    const quoteDraft = await createInvoiceDraft(prisma, draftInput({ docType: "quote" }), options);
    const quote = await issueInvoice(prisma, quoteDraft.id, options);
    expect(settingsError(await rejectionOf(issueOn(quote.id))).message).toBe(
      "領収書を発行できるのは入金済みの請求書だけです",
    );
    const section = await getInvoiceReceipts(prisma, open.id, { today: TODAY });
    expect(section).toMatchObject({ available: false, canIssue: false, current: null });
  });

  it("numbers RC-<期>-<連番>, copies the invoice and keeps one in force", async () => {
    const invoice = await paid();
    const section = await getInvoiceReceipts(prisma, invoice.id, { today: TODAY });
    expect(section).toMatchObject({
      available: true,
      canIssue: true,
      blocked: null,
      defaults: {
        issueDate: TODAY,
        proviso: "架空アプリの保守 の代金として",
        receivedOn: "2067-06-20",
        amount: 110_000n,
        recipientName: "架空受領株式会社",
        stampHelp: "紙に印刷して渡すときは収入印紙が要ります（5 万円以上）",
      },
    });

    const receipt = await issueOn(invoice.id);
    expect(receipt).toMatchObject({
      number: "RC-2067-0001",
      issueDate: "2067-06-25",
      receivedOn: "2067-06-20",
      // The fee the customer deducted is received in full: the invoice's total.
      amount: 110_000n,
      proviso: "架空アプリの保守 の代金として",
      recipientName: "架空受領株式会社",
      pdfDocumentId: null,
      voided: false,
      issuedBy: actor,
    });
    const { items } = await loadActionCenter(prisma, TODAY);
    expect(items.find((row) => row.key === `receipt:${receipt.id}`)).toMatchObject({
      category: "sales",
      salesDocumentType: "receipt",
      title: receipt.number,
      status: "送付待ち",
      label: "送付を確認",
      href: `/sales/receipts/${receipt.id}`,
    });

    const stored = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    const row = await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(row.issuerSnapshot).toEqual(stored.issuerSnapshot);
    expect(row.recipientSnapshot).toEqual(stored.recipientSnapshot);
    expect(row.subtotalByRate).toEqual(stored.subtotalByRate);
    expect(row.taxByRate).toEqual(stored.taxByRate);

    // One in force: refused by the application, and by the partial unique index under it.
    expect(settingsError(await rejectionOf(issueOn(invoice.id))).message).toBe(
      "領収書 RC-2067-0001 を発行済みです。発行し直すには、先にその領収書を無効にしてください",
    );
    const twin = newId();
    await expect(
      prisma.$executeRaw`
        INSERT INTO "receipt" ("id", "invoice_id", "number", "issue_date", "received_on", "amount",
          "proviso", "recipient_snapshot", "issuer_snapshot", "subtotal_by_rate", "tax_by_rate",
          "issued_by")
        SELECT ${twin}, "invoice_id", 'RC-2067-9999', "issue_date", "received_on", "amount",
          "proviso", "recipient_snapshot", "issuer_snapshot", "subtotal_by_rate", "tax_by_rate",
          "issued_by"
        FROM "receipt" WHERE "id" = ${receipt.id}`,
    ).rejects.toThrow(/Raw query failed\. Code: `23505`[\s\S]*receipt_invoice_in_force_key/);

    // The next invoice's receipt takes the next number; the custom 但し書き is kept.
    const other = await paid({ title: "" });
    const second = await issueOn(other.id, "2067-06-30", "システム保守料として");
    expect(second).toMatchObject({ number: "RC-2067-0002", proviso: "システム保守料として" });
    const third = await paid({ title: "" });
    expect((await issueOn(third.id)).proviso).toBe("お品代として");

    // The list and the detail show it.
    const detail = await getInvoiceDetail(prisma, invoice.id, { today: TODAY });
    expect(detail?.receipt).toEqual({
      id: receipt.id,
      number: "RC-2067-0001",
      issueDate: "2067-06-25",
      pdfDocumentId: null,
    });
    const page = await listInvoices(prisma, { status: "paid", partner: partnerId }, 1, {
      today: TODAY,
    });
    expect(page.rows.find((item) => item.id === invoice.id)?.receipt?.number).toBe("RC-2067-0001");
  });

  it("inherits, overrides and clears the recipient contact on each receipt", async () => {
    const invoice = await paid({ recipientContactName: "架空請求担当" });
    const section = await getInvoiceReceipts(prisma, invoice.id, { today: TODAY });
    expect(section?.defaults.recipientContactName).toBe("架空請求担当");

    const inherited = await issueOn(invoice.id);
    expect((await getReceiptPdfData(prisma, invoice.id))?.recipient.contactName).toBe(
      "架空請求担当",
    );
    await voidReceipt(prisma, inherited.id, { reason: "担当者の変更" }, options);

    const overridden = await issueReceipt(
      prisma,
      invoice.id,
      { issueDate: TODAY, recipientContactName: "　架空入金担当 " },
      { ...options, today: TODAY },
    );
    expect((await getReceiptPdfData(prisma, invoice.id))?.recipient.contactName).toBe(
      "架空入金担当",
    );
    const audit = await prisma.auditLog.findFirst({
      where: { entityId: overridden.id, action: "receipt.issue" },
    });
    expect(audit?.after).toMatchObject({ recipientSnapshot: { contactName: "架空入金担当" } });
    await voidReceipt(prisma, overridden.id, { reason: "担当者名の削除" }, options);

    await issueReceipt(
      prisma,
      invoice.id,
      { issueDate: TODAY, recipientContactName: null },
      { ...options, today: TODAY },
    );
    expect((await getReceiptPdfData(prisma, invoice.id))?.recipient.contactName).toBeNull();
    const previous = await getReceiptPdfData(prisma, invoice.id, { receiptId: overridden.id });
    expect(previous?.recipient.contactName).toBe("架空入金担当");
    const invoiceDetail = await getInvoiceDetail(prisma, invoice.id, { today: TODAY });
    expect(invoiceDetail?.recipient.contactName).toBe("架空請求担当");
  });

  it("checks the issue date: after the last payment, not after today, in a fiscal year", async () => {
    const invoice = await paid();
    expect(settingsError(await rejectionOf(issueOn(invoice.id, "2067-06-19")))).toEqual({
      message: "発行日は入金日（2067/06/20）以後にしてください",
      field: "issueDate",
    });
    expect(settingsError(await rejectionOf(issueOn(invoice.id, "2067-07-02")))).toEqual({
      message: "発行日は今日以前にしてください",
      field: "issueDate",
    });
    const noYear = await rejectionOf(
      issueReceipt(
        prisma,
        invoice.id,
        { issueDate: "2069-01-10", proviso: "" },
        { ...options, today: "2069-01-10" },
      ),
    );
    expect(settingsError(noYear)).toEqual({
      message:
        "2069/01/10 を含む会計期間がありません。会計期間の中の日付にするか、設定 › 会計期間 で期を作ってください",
      field: "issueDate",
    });
    // The refused issues took no number.
    expect((await issueOn(invoice.id)).number).toMatch(/^RC-2067-\d{4}$/);
  });

  it("refuses rewriting an issued receipt (application and DB trigger)", async () => {
    const invoice = await paid();
    const receipt = await issueOn(invoice.id);
    await expect(
      prisma.$executeRaw`UPDATE "receipt" SET "amount" = 1 WHERE "id" = ${receipt.id}`,
    ).rejects.toThrow(/ledger guard: receipt .* its body is immutable/);
    await expect(
      prisma.$executeRaw`UPDATE "receipt" SET "proviso" = '書き換え' WHERE "id" = ${receipt.id}`,
    ).rejects.toThrow(/its body is immutable/);
    await expect(
      prisma.$executeRaw`UPDATE "receipt" SET "issuer_snapshot" = '{}' WHERE "id" = ${receipt.id}`,
    ).rejects.toThrow(/its body is immutable/);
    await expect(
      prisma.$executeRaw`DELETE FROM "receipt" WHERE "id" = ${receipt.id}`,
    ).rejects.toThrow(/ledger guard: receipt .* cannot be deleted/);
    await expect(
      prisma.$executeRawUnsafe(
        `TRUNCATE "receipt", "receipt_delivery", "customer_mail_delivery", "document_mail_attachment", "document_mail_schedule", "document_issue_approval"`,
      ),
    ).rejects.toThrow(/ledger guard: TRUNCATE on receipt is not allowed/);
    await expect(
      prisma.$executeRaw`UPDATE "receipt" SET "voided_at" = now() WHERE "id" = ${receipt.id}`,
    ).rejects.toThrow(/receipt_void_fields/);

    // A void receipt never changes again.
    await voidReceipt(prisma, receipt.id, { reason: "宛名の誤り" }, options);
    await expect(
      prisma.$executeRaw`UPDATE "receipt" SET "voided_at" = NULL, "void_reason" = NULL WHERE "id" = ${receipt.id}`,
    ).rejects.toThrow(/receipt .* is void and cannot change/);
    expect(
      settingsError(
        await rejectionOf(voidReceipt(prisma, receipt.id, { reason: "二度目" }, options)),
      ).message,
    ).toBe("この領収書はすでに無効です。画面を読み込み直してください");
  });

  it("is voided with a reason and issued again with a new number", async () => {
    const invoice = await paid();
    const first = await issueOn(invoice.id);
    const voided = await voidReceipt(prisma, first.id, { reason: "但し書きの誤り" }, options);
    expect(voided).toMatchObject({
      number: first.number,
      voided: true,
      voidReason: "但し書きの誤り",
    });
    const again = await issueOn(invoice.id, "2067-06-26", "保守料として");
    expect(again.number).not.toBe(first.number);
    const section = await getInvoiceReceipts(prisma, invoice.id, { today: TODAY });
    expect(section?.current?.id).toBe(again.id);
    expect(section?.voided.map((receipt) => [receipt.number, receipt.voidReason])).toEqual([
      [first.number, "但し書きの誤り"],
    ]);
    expect(section?.canIssue).toBe(false);
    // The PDF of the invoice takes the receipt in force, or the one asked for.
    expect((await getReceiptPdfData(prisma, invoice.id))?.receipt.id).toBe(again.id);
    expect(
      (await getReceiptPdfData(prisma, invoice.id, { receiptId: first.id }))?.receipt,
    ).toMatchObject({ voided: true, voidReason: "但し書きの誤り" });
  });

  it("blocks 入金の取消 and 無効 of the invoice while a receipt is in force", async () => {
    const invoice = await paid();
    const receipt = await issueOn(invoice.id);
    const detail = await getInvoiceDetail(prisma, invoice.id, { today: TODAY });
    const blocked = `領収書 ${receipt.number} を発行しています。先に領収書を無効にしてください`;
    expect(detail?.actions).toMatchObject({
      canVoid: false,
      canCancelPayment: false,
      blocked: { void: blocked, cancelPayment: blocked },
    });
    const paymentId = detail?.payments[0]?.id ?? "";
    expect(
      settingsError(
        await rejectionOf(
          cancelInvoicePayment(prisma, invoice.id, { paymentId, reason: "誤登録" }, options),
        ),
      ).message,
    ).toBe(blocked);
    expect(
      settingsError(await rejectionOf(voidInvoice(prisma, invoice.id, { reason: "誤り" }, options)))
        .message,
    ).toBe(blocked);

    // Once the receipt is void, the payment can be cancelled (and then the invoice voided).
    await voidReceipt(prisma, receipt.id, { reason: "入金の誤登録" }, options);
    const reopened = await cancelInvoicePayment(
      prisma,
      invoice.id,
      { paymentId, reason: "誤登録" },
      options,
    );
    expect(reopened.status).toBe("issued");
    // The void receipt stays in view (its PDF too), saying why none can be issued now.
    expect(await getInvoiceReceipts(prisma, invoice.id, { today: TODAY })).toMatchObject({
      available: true,
      current: null,
      voided: [{ id: receipt.id }],
      canIssue: false,
      blocked: "領収書を発行できるのは入金済みの請求書だけです",
    });
    expect(settingsError(await rejectionOf(issueOn(invoice.id))).message).toMatch(
      /入金済みの請求書だけ/,
    );
    await voidInvoice(prisma, invoice.id, { reason: "誤り" }, options);
  });

  it("keeps its copies when the settings change afterwards", async () => {
    const invoice = await paid();
    const receipt = await issueOn(invoice.id);
    const before = await getReceiptPdfData(prisma, invoice.id);
    await prisma.company.update({
      where: { id: company.id },
      data: { name: "架空変更後株式会社" },
    });
    await prisma.partner.update({ where: { id: partnerId }, data: { name: "架空改名株式会社" } });
    const after = await getReceiptPdfData(prisma, invoice.id);
    expect(after?.issuer).toEqual(before?.issuer);
    expect(after?.issuer.name).toBe(company.name);
    expect(after?.recipient).toEqual({
      name: "架空受領株式会社",
      address: "架空県架空市 1-2-3",
      contactName: null,
      honorific: "company",
    });
    expect(after).toMatchObject({
      receipt: { id: receipt.id, amount: 110_000n },
      invoice: { id: invoice.id, number: invoice.number, title: "架空アプリの保守" },
      amountExclusive: 100_000n,
      taxTotal: 10_000n,
      stampNote: "電子領収書につき収入印紙は不要です",
    });
    expect(after?.rates.map((rate) => [rate.label, rate.amountExclusive, rate.taxAmount])).toEqual([
      ["10%", 100_000n, 10_000n],
    ]);
    await prisma.company.update({ where: { id: company.id }, data: { name: company.name } });
    await prisma.partner.update({ where: { id: partnerId }, data: { name: "架空受領株式会社" } });

    // Below 50,000 円 without the tax: no stamp note.
    const small = await issued({
      lines: [
        {
          date: "",
          name: "相談",
          quantity: "1",
          unit: "",
          unitPrice: "45,000",
          taxCategoryCode: "sales_10",
        },
      ],
    });
    await recordInvoicePayment(
      prisma,
      small.id,
      {
        paidOn: "2067-06-20",
        walletId: bankWalletId,
        amount: "49,500",
        fee: "",
        walletTransactionId: "",
      },
      options,
    );
    await issueOn(small.id);
    expect((await getReceiptPdfData(prisma, small.id))?.stampNote).toBeNull();
    expect(
      (await getInvoiceReceipts(prisma, small.id, { today: TODAY }))?.defaults.stampHelp,
    ).toBeNull();
  });

  it("ties the stored PDF once and logs every write", async () => {
    const invoice = await paid();
    const receipt = await issueOn(invoice.id);
    const pdf = async () =>
      (
        await registerDocument(
          prisma,
          {
            storageKey: `documents/2067/06/${newId()}.pdf`,
            sha256: randomBytes(32).toString("hex"),
            mime: "application/pdf",
            byteSize: 2_048,
            originalName: "20670625-架空受領株式会社様_領収書.pdf",
            source: "generated",
            kind: "other",
          },
          options,
        )
      ).document;
    const copy = await pdf();
    const attached = await attachReceiptPdf(prisma, receipt.id, { documentId: copy.id }, options);
    expect(attached.pdfDocumentId).toBe(copy.id);
    // The same copy again changes nothing; another one is refused, and so is the DB.
    await attachReceiptPdf(prisma, receipt.id, { documentId: copy.id }, options);
    const other = await pdf();
    expect(
      settingsError(
        await rejectionOf(attachReceiptPdf(prisma, receipt.id, { documentId: other.id }, options)),
      ).message,
    ).toBe("この領収書の PDF はすでに証憑に保存しています");
    await expect(
      prisma.receipt.update({ where: { id: receipt.id }, data: { pdfDocumentId: other.id } }),
    ).rejects.toThrow(/pdf_document_id of receipt .* is already set/);
    const detail = await getInvoiceDetail(prisma, invoice.id, { today: TODAY });
    const paymentEntryId = detail?.payments[0]?.journalEntry?.id;
    const linked = await getDocumentDetail(prisma, copy.id);
    expect(linked?.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "invoice", id: invoice.id }),
        expect.objectContaining({ kind: "journal_entry", id: paymentEntryId }),
      ]),
    );

    await voidReceipt(prisma, receipt.id, { reason: "再発行のため" }, options);
    expect(
      settingsError(
        await rejectionOf(attachReceiptPdf(prisma, receipt.id, { documentId: other.id }, options)),
      ).message,
    ).toBe("無効の領収書には PDF を保存できません");

    const history = await loadInvoiceHistory(prisma, invoice.id);
    const receiptRows = history.filter((row) => row.entity === "receipt");
    expect(receiptRows.map((row) => row.action)).toEqual([
      "receipt.issue",
      "receipt.attach_pdf",
      "receipt.void",
    ]);
    expect(receiptRows[2]?.reason).toBe("再発行のため");
    expect(history.some((row) => row.action === "invoice.pay")).toBe(true);
    const names = await describeAuditTargets(prisma, [{ entity: "receipt", entityId: receipt.id }]);
    expect(names.get(`receipt:${receipt.id}`)).toBe(`領収書 ${receipt.number}`);
  });

  it("keeps the seal from receipt issue, including for an older invoice", async () => {
    const invoice = await paid();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=",
      "base64",
    );
    await updateInvoiceSeal(prisma, png, options);
    try {
      await issueOn(invoice.id);
    } finally {
      await updateInvoiceSeal(prisma, null, options);
    }
    expect(
      (await getInvoiceDetail(prisma, invoice.id, { today: TODAY }))?.issuer.sealImage,
    ).toBeUndefined();
    expect((await getReceiptPdfData(prisma, invoice.id))?.issuer.sealImage).toBe(
      `data:image/png;base64,${png.toString("base64")}`,
    );
  });
  it("issues one receipt from a settled sale without a journal posting", async () => {
    const refs = await seededRefs(prisma);
    const entry = await postSimpleEntry(
      prisma,
      {
        type: "income",
        timing: "settled",
        counterpart: `wallet:${bankWalletId}`,
        entryDate: "2067-06-20",
        description: "架空の現金売上",
        amount: "55,000",
        taxCategoryCode: "sales_10",
        accountId: refs.account("4040"),
        segmentId: refs.segment("corporate"),
      },
      options,
    );
    const candidates = await listSaleReceiptCandidates(prisma, TODAY);
    expect(candidates).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: entry.id, amount: 55_000n })]),
    );
    const count = await prisma.journalEntry.count();
    const issue = () =>
      issueSaleReceipt(prisma, entry.id, { issueDate: TODAY }, { ...options, today: TODAY });
    const result = await Promise.allSettled([issue(), issue()]);
    expect(result.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const issued = result.find((item) => item.status === "fulfilled")!.value;
    const pdf = await getReceiptPdfDataById(prisma, issued.id);
    expect(pdf).toMatchObject({
      invoice: null,
      sale: { id: entry.id },
      recipient: { name: "上様", honorific: "none" },
      taxTotal: 5_000n,
    });
    expect(issued.number).toMatch(/^RC-2067-\d+$/);
    expect(await prisma.journalEntry.count()).toBe(count);
    expect(await listSaleReceiptCandidates(prisma, TODAY)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: entry.id })]),
    );
    await expect(
      voidJournalEntry(prisma, entry.id, { ...options, reason: "訂正" }),
    ).rejects.toThrow(issued.number);
    await voidReceipt(prisma, issued.id, { reason: "訂正" }, options);
    await expect(
      issueSaleReceipt(
        prisma,
        entry.id,
        { issueDate: TODAY, recipientName: "架空商店" },
        { ...options, today: TODAY },
      ),
    ).resolves.toMatchObject({ recipientName: "架空商店" });
  });

  it("only allows fully settled manual receivables and guards their payments", async () => {
    const refs = await seededRefs(prisma);
    const entry = await postSimpleEntry(
      prisma,
      {
        type: "income",
        timing: "later",
        entryDate: "2067-06-20",
        dueDate: "2067-06-30",
        description: "架空の売掛",
        amount: "1,100",
        taxCategoryCode: "sales_10",
        accountId: refs.account("4040"),
        segmentId: refs.segment("corporate"),
        partnerId,
      },
      options,
    );
    const tradeId = entry.openTradeId!;
    expect(await getSaleReceiptCandidate(prisma, entry.id, TODAY)).toBeNull();
    const earlier = await postManualTradeSettlement(
      prisma,
      { tradeId, walletId: bankWalletId, paidOn: "2067-06-24", amount: 700n },
      options,
    );
    expect(await getSaleReceiptCandidate(prisma, entry.id, TODAY)).toBeNull();
    const payment = await postManualTradeSettlement(
      prisma,
      { tradeId, walletId: bankWalletId, paidOn: "2067-06-28", amount: 400n },
      options,
    );
    const receipt = await issueSaleReceipt(
      prisma,
      entry.id,
      { issueDate: TODAY, recipientName: "別の宛名" },
      { ...options, today: TODAY },
    );
    expect(receipt).toMatchObject({
      receivedOn: "2067-06-28",
      amount: 1100n,
      recipientName: "架空受領株式会社",
    });
    for (const { id } of [payment, earlier])
      await expect(cancelManualTradeSettlement(prisma, id, "訂正", options)).rejects.toThrow(
        receipt.number,
      );
    await voidReceipt(prisma, receipt.id, { reason: "訂正" }, options);
    await cancelManualTradeSettlement(prisma, payment.id, "訂正", options);
    expect(await getSaleReceiptCandidate(prisma, entry.id, TODAY)).toBeNull();
  });

  const standaloneInput = (
    overrides: Partial<StandaloneReceiptInput> = {},
  ): StandaloneReceiptInput => ({
    requestId: newId(),
    title: "架空の受領",
    recipientName: "架空顧客",
    recordSale: false,
    recipientEmail: "customer@example.com",
    transactionDate: "2067-06-20",
    receivedOn: "2067-06-20",
    issueDate: TODAY,
    amounts: [
      { amount: "1100", taxCategoryCode: "sales_10" },
      { amount: "1080", taxCategoryCode: "sales_8r" },
    ],
    ...overrides,
  });

  it("issues a standalone receipt, freezes its contents, and retries the same request without posting", async () => {
    const entries = await prisma.journalEntry.count();
    const input = standaloneInput();
    const [first, again] = await Promise.all([
      issueStandaloneReceipt(prisma, input, { ...options, today: TODAY }),
      issueStandaloneReceipt(prisma, input, { ...options, today: TODAY }),
    ]);
    expect(first.id).toBe(again.id);
    expect(first).toMatchObject({
      standalone: true,
      invoiceId: null,
      journalEntryId: null,
      amount: 2180n,
      title: "架空の受領",
      recipientName: "架空顧客",
    });
    expect(await prisma.journalEntry.count()).toBe(entries);
    const pdf = await getReceiptPdfDataById(prisma, first.id);
    expect(pdf).toMatchObject({
      invoice: null,
      sale: null,
      taxTotal: 180n,
      recipient: { name: "架空顧客" },
    });
    expect(
      await prisma.auditLog.count({ where: { entityId: first.id, action: "receipt.issue" } }),
    ).toBe(1);
    expect(
      (await listSales(prisma, { type: "receipt", queue: "all", page: 1, today: TODAY })).rows,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: first.id, title: "架空の受領" })]),
    );
    await expect(
      prisma.receipt.update({ where: { id: first.id }, data: { title: "変更" } }),
    ).rejects.toThrow(/body is immutable/);
    await expect(
      issueStandaloneReceipt(prisma, standaloneInput({ receivedOn: "2067-07-02" }), {
        ...options,
        today: TODAY,
      }),
    ).rejects.toBeInstanceOf(SettingsError);
    await expect(
      issueStandaloneReceipt(
        prisma,
        standaloneInput({ amounts: [{ amount: "1.5", taxCategoryCode: "sales_10" }] }),
        { ...options, today: TODAY },
      ),
    ).rejects.toThrow();
  });

  it("records a paid sale and issues its standalone receipt atomically and once", async () => {
    const refs = await seededRefs(prisma);
    const input = standaloneInput({
      recordSale: true,
      walletId: bankWalletId,
      accountId: refs.account("4040"),
      segmentId: refs.segment("corporate"),
      recipientPartnerId: partnerId,
    });
    const entries = await prisma.journalEntry.count();
    const result = await issueStandaloneReceipt(prisma, input, { ...options, today: TODAY });
    expect(result.journalEntryId).toBeTruthy();
    expect(await getSaleReceiptCandidate(prisma, result.journalEntryId!, TODAY)).toMatchObject({
      amount: 2180n,
      currentReceiptId: result.id,
    });
    expect(await issueStandaloneReceipt(prisma, input, { ...options, today: TODAY })).toMatchObject(
      { id: result.id },
    );
    expect(await prisma.journalEntry.count()).toBe(entries + 1);
    await expect(
      voidJournalEntry(prisma, result.journalEntryId!, { ...options, reason: "訂正" }),
    ).rejects.toThrow(result.number);
    const invalid = { ...input, requestId: newId(), issueDate: "2099-07-01" };
    await expect(
      issueStandaloneReceipt(prisma, invalid, { ...options, today: "2099-07-01" }),
    ).rejects.toBeInstanceOf(SettingsError);
    expect(await prisma.journalEntry.count()).toBe(entries + 1);
  });

  it("links an already issued standalone receipt to a paid invoice without changing its printed fields", async () => {
    const invoice = await paid();
    const input = standaloneInput({
      transactionDate: "2067-06-01",
      recipientName: "架空の宛名",
      amounts: [{ amount: "110000", taxCategoryCode: "sales_10" }],
    });
    const receipt = await issueStandaloneReceipt(prisma, input, { ...options, today: TODAY });
    expect(await listReceiptLinkCandidates(prisma, receipt.id, TODAY)).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "invoice", id: invoice.id })]),
    );
    const original = await getReceiptPdfDataById(prisma, receipt.id);
    const entries = await prisma.journalEntry.count();
    const attemptKey = newId();
    expect(
      await reserveReceiptMail(prisma, receipt.id, attemptKey, {
        ...options,
        pdfDocumentId: null,
        to: "customer@example.com",
      }),
    ).toBe("reserved");
    await expect(
      linkStandaloneReceipt(
        prisma,
        receipt.id,
        { kind: "invoice", id: invoice.id },
        { ...options, today: TODAY },
      ),
    ).rejects.toThrow("送付結果");
    expect(
      await finishReceiptMail(prisma, receipt.id, attemptKey, { status: "failed" }, options),
    ).toBe(true);
    await linkStandaloneReceipt(
      prisma,
      receipt.id,
      { kind: "invoice", id: invoice.id },
      { ...options, today: TODAY },
    );
    const linked = await getReceiptPdfDataById(prisma, receipt.id);
    expect(linked?.receipt).toEqual({ ...original!.receipt, invoiceId: invoice.id });
    expect(linked?.recipient).toEqual(original?.recipient);
    expect(await prisma.journalEntry.count()).toBe(entries);
    expect((await getInvoiceReceipts(prisma, invoice.id, { today: TODAY }))?.current?.id).toBe(
      receipt.id,
    );
    await expect(
      issueReceipt(prisma, invoice.id, { issueDate: TODAY }, { ...options, today: TODAY }),
    ).rejects.toThrow(receipt.number);
    await expect(
      prisma.receipt.update({ where: { id: receipt.id }, data: { invoiceId: null } }),
    ).rejects.toThrow(/body is immutable/);
    expect(
      await prisma.auditLog.count({ where: { entityId: receipt.id, action: "receipt.link" } }),
    ).toBe(1);
  });

  it("records the sale and its later payment with the original dates in one operation", async () => {
    const refs = await seededRefs(prisma);
    const count = await prisma.journalEntry.count();
    const receipt = await issueStandaloneReceipt(
      prisma,
      standaloneInput({
        transactionDate: "2067-06-15",
        receivedOn: "2067-06-29",
        recipientPartnerId: partnerId,
        recordSale: true,
        walletId: bankWalletId,
        accountId: refs.account("4040"),
        segmentId: refs.segment("corporate"),
      }),
      { ...options, today: TODAY },
    );
    const trade = await prisma.manualOpenTrade.findUniqueOrThrow({
      where: { journalEntryId: receipt.journalEntryId! },
      include: { journalEntry: true, settlements: { include: { journalEntry: true } } },
    });
    expect(trade.balance).toBe(0n);
    expect(trade.journalEntry!.entryDate.toISOString().slice(0, 10)).toBe("2067-06-15");
    expect(trade.settlements[0]?.journalEntry.entryDate.toISOString().slice(0, 10)).toBe(
      "2067-06-29",
    );
    expect(await prisma.journalEntry.count()).toBe(count + 2);
    await expect(
      cancelManualTradeSettlement(prisma, trade.settlements[0]!.id, "訂正", options),
    ).rejects.toThrow(receipt.number);
  });

  it("links a standalone receipt to an existing sale and its saved evidence", async () => {
    const refs = await seededRefs(prisma);
    const entry = await postSimpleEntry(
      prisma,
      {
        type: "income",
        counterpart: `wallet:${bankWalletId}`,
        entryDate: "2067-06-20",
        description: "架空の売上",
        amount: "11,000",
        taxCategoryCode: "sales_10",
        accountId: refs.account("4040"),
        segmentId: refs.segment("corporate"),
      },
      options,
    );
    const receipt = await issueStandaloneReceipt(
      prisma,
      standaloneInput({
        amounts: [{ amount: "11000", taxCategoryCode: "sales_10" }],
      }),
      { ...options, today: TODAY },
    );
    const document = (
      await registerDocument(
        prisma,
        {
          storageKey: `documents/2067/06/${newId()}.pdf`,
          sha256: randomBytes(32).toString("hex"),
          mime: "application/pdf",
          byteSize: 2048,
          originalName: "架空領収書.pdf",
          source: "generated",
          kind: "other",
          txnDate: "2067-06-20",
          amount: 11000n,
          partnerName: "架空顧客",
        },
        { ...options, outgoing: true },
      )
    ).document;
    expect(
      (await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).evidenceDisposition,
    ).toBe("outgoing");
    await attachReceiptPdf(prisma, receipt.id, { documentId: document.id }, options);
    expect(await listReceiptLinkCandidates(prisma, receipt.id, TODAY)).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "sale", id: entry.id })]),
    );
    await linkStandaloneReceipt(
      prisma,
      receipt.id,
      { kind: "sale", id: entry.id },
      { ...options, today: TODAY },
    );
    expect((await getReceiptPdfDataById(prisma, receipt.id))?.sale?.id).toBe(entry.id);
    expect((await getDocumentDetail(prisma, document.id))?.links).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "journal_entry", id: entry.id })]),
    );
    await expect(
      issueSaleReceipt(prisma, entry.id, { issueDate: TODAY }, { ...options, today: TODAY }),
    ).rejects.toThrow("領収書を発行済み");
  });
});
