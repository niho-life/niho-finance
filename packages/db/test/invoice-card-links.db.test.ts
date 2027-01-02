import type { PaymentLinkClient } from "@niho-finance/importers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyInvoiceAdvance,
  CARD_LINK_ERROR,
  checkInvoiceCardPayment,
  syncChangedInvoiceCardLinks,
  runInTransaction,
  createInvoiceDraft,
  issueInvoice,
  ensureInvoiceCardLink,
  skipInvoiceCardLink,
  getInvoiceDetail,
  loadInvoiceDraftInput,
  recordInvoicePayment,
  cancelInvoicePayment,
  voidInvoice,
  saveStripeAccountLink,
  syncStripeWallet,
  settleImportedWalletTransactions,
  invoiceCardPaymentProblem,
  createRecurringInvoice,
  runRecurringInvoiceAutomation,
  updateInvoicePaymentMethods,
  invoicePaymentSettings,
  type InvoiceDraftInput,
} from "../src";
import { readPayments } from "../src/invoices";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";
import { balanceTransaction, FakeBalanceTransactionSource, jst } from "./support/stripe-source";

describe.skipIf(!hasTestDatabase)("card links and statement settlement", () => {
  let db: ReturnType<typeof testPrisma>;
  let partnerId: string;
  let walletId: string;
  let bankId: string;
  const create = vi.fn().mockImplementation(() => {
    const id = "link-" + create.mock.calls.length;
    return { id, url: "https://pay.example.com/" + id, active: true };
  });
  const update = vi.fn().mockImplementation((_id: string, params: { active: boolean }) => params);
  const sdk = { create, update } as unknown as PaymentLinkClient;
  const options = { actor: "tester@example.com", sdk };
  const date = "2051-06-01";
  const draft = (overrides: Partial<InvoiceDraftInput> = {}) =>
    createInvoiceDraft(
      db,
      {
        docType: "invoice",
        partnerId,
        issueDate: date,
        pricesIncludeTax: true,
        paymentMethods: ["card", "bank_transfer"],
        lines: [{ name: "作業", quantity: "1", unitPrice: "500", taxCategoryCode: "sales_10" }],
        ...overrides,
      },
      options,
    );
  const link = (invoiceId: string) =>
    db.invoiceCardLink.findUniqueOrThrow({ where: { invoiceId } });
  const issue = async () => {
    const row = await issueInvoice(db, (await draft()).id, options);
    expect(await ensureInvoiceCardLink(db, row.id, options)).toBe(true);
    return row.id;
  };
  const cancel = async (id: string) => {
    const payment = readPayments(
      (await db.invoice.findUniqueOrThrow({ where: { id } })).payments,
    )[0]!;
    await cancelInvoicePayment(db, id, { paymentId: payment.id, reason: "訂正" }, options);
    return payment;
  };
  beforeAll(async () => {
    db = testPrisma();
    partnerId = (await db.partner.findFirstOrThrow({ where: { kind: "customer" } })).id;
    walletId = (await db.wallet.findFirstOrThrow({ where: { kind: "stripe" } })).id;
    bankId = (await db.wallet.findFirstOrThrow({ where: { kind: "bank" } })).id;
    await createFiscalYear(db, { no: 51, startDate: "2051-04-01", endDate: "2052-03-31" });
    const secretName = "NIHO_FINANCE_STRIPE_TEST_READ";
    const paymentSecretName = "NIHO_FINANCE_STRIPE_TEST_PAYMENT";
    vi.stubEnv(secretName, "fake-read");
    vi.stubEnv(paymentSecretName, "fake-write");
    await saveStripeAccountLink(
      db,
      { walletId, stripeAccountId: "acct_FICTIONALPF01", secretName, paymentSecretName },
      options,
    );
    expect((await invoicePaymentSettings(db)).reason).toBeTruthy();
    await syncStripeWallet(
      db,
      { walletId },
      { ...options, source: new FakeBalanceTransactionSource([]) },
    );
    expect((await invoicePaymentSettings(db)).reason).toBeNull();
  });
  afterAll(() => vi.unstubAllEnvs());

  it("guards the issued body and link, and retries a failed create only once", async () => {
    const { id } = await issueInvoice(db, (await draft()).id, options);
    create.mockRejectedValueOnce(new Error("fake"));
    expect(await ensureInvoiceCardLink(db, id, options)).toBe(false);
    expect(await link(id)).toMatchObject({ failure: "rejected", url: null });
    expect(await db.invoice.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "issued",
      pdfDocumentId: null,
      sentAt: null,
    });
    const attempts = create.mock.calls.length;
    await Promise.all([
      ensureInvoiceCardLink(db, id, options),
      ensureInvoiceCardLink(db, id, options),
    ]);
    expect(create).toHaveBeenCalledTimes(attempts + 1);
    expect(await link(id)).toMatchObject({ active: true, failure: null });
    await expect(
      db.invoice.update({ where: { id }, data: { paymentMethods: ["bank_transfer"] } }),
    ).rejects.toThrow();
    await expect(db.invoiceCardLink.delete({ where: { invoiceId: id } })).rejects.toThrow();
    for (const data of [
      { amount: 700n },
      { paymentLinkId: "different" },
      { url: "https://pay.example.com/other" },
    ])
      await expect(db.invoiceCardLink.update({ where: { invoiceId: id }, data })).rejects.toThrow();
    await expect(
      db.company.updateMany({ data: { invoicePaymentMethods: ["invalid"] } }),
    ).rejects.toThrow();
  });

  it("records a skipped card without changing the issued invoice", async () => {
    const { id } = await issueInvoice(db, (await draft()).id, options);
    create.mockRejectedValueOnce(new Error("fake"));
    await ensureInvoiceCardLink(db, id, options);
    await skipInvoiceCardLink(db, id, options);
    expect(await ensureInvoiceCardLink(db, id, options)).toBe(true);
    expect(await getInvoiceDetail(db, id, { today: date })).toMatchObject({
      paymentMethods: ["bank_transfer"],
      cardPaymentSkipped: true,
    });
  });

  it("uses company defaults, copies and converts, checking the amount at issue", async () => {
    await updateInvoicePaymentMethods(db, ["direct_debit"], options);
    const original = await draft({ paymentMethods: undefined });
    const values = (await loadInvoiceDraftInput(db, original.id))!.values;
    expect(values.paymentMethods).toEqual(["direct_debit"]);
    expect(
      (await loadInvoiceDraftInput(db, (await createInvoiceDraft(db, values, options)).id))!.values
        .paymentMethods,
    ).toEqual(values.paymentMethods);
    const quote = await issueInvoice(
      db,
      (await draft({ docType: "quote", paymentMethod: "bank_transfer", paymentMethods: undefined }))
        .id,
      options,
    );
    const converted = await draft({ sourceInvoiceId: quote.id, paymentMethods: undefined });
    expect((await loadInvoiceDraftInput(db, converted.id))!.values.paymentMethods).toEqual([
      "bank_transfer",
    ]);
    for (const unitPrice of ["49", "100000000"]) {
      const row = await draft({
        lines: [{ name: "作業", quantity: "1", unitPrice, taxCategoryCode: "sales_10" }],
      });
      await expect(issueInvoice(db, row.id, options)).rejects.toThrow("50 円");
    }
  });

  it("stops on a transfer, reopens on cancellation and stops on void", async () => {
    const id = await issue();
    await recordInvoicePayment(db, id, { paidOn: date, amount: "100", walletId: bankId }, options);
    expect((await link(id)).active).toBe(false);
    await cancel(id);
    expect((await link(id)).active).toBe(true);
    await voidInvoice(db, id, { reason: "訂正" }, options);
    expect((await link(id)).active).toBe(false);
  });

  const sourceFor = async (id: string, externalId: string, day = "2051-06-02") =>
    new FakeBalanceTransactionSource([
      balanceTransaction({
        id: externalId,
        amount: 500,
        created: jst(day + "T10:00"),
        nihoFinanceInvoiceId: (await link(id)).metadataId,
      }),
    ]);

  it("checks only a live page and posts a charge exactly once", async () => {
    const source = new FakeBalanceTransactionSource([]);
    const check = (id: string) => checkInvoiceCardPayment(db, id, { ...options, source });
    const bank = await issueInvoice(
      db,
      (await draft({ paymentMethods: ["bank_transfer"] })).id,
      options,
    );
    expect(await check(bank.id)).toBe("unpaid");
    expect(source.calls).toHaveLength(0);
    const id = await issue();
    const second = await issue();
    expect(await checkInvoiceCardPayment(db, [id, second], { ...options, source })).toBe("unpaid");
    expect(source.calls).toHaveLength(1);
    const paid = await sourceFor(id, "txn_6");
    expect(await checkInvoiceCardPayment(db, id, { ...options, source: paid })).toBe("recorded");
    expect(await check(id)).toBe("recorded");
    expect(source.calls).toHaveLength(1);
    expect(
      readPayments((await db.invoice.findUniqueOrThrow({ where: { id } })).payments),
    ).toHaveLength(1);
  });

  it("closes a page after a payment or void made without the Stripe key", async () => {
    const [paid, voided, open] = [await issue(), await issue(), await issue()];
    await syncChangedInvoiceCardLinks(db, options);
    update.mockClear();
    // The API passes its own transaction, and holds no key.
    await runInTransaction(db, (tx) =>
      recordInvoicePayment(tx, paid, { paidOn: date, amount: "500", walletId: bankId }, options),
    );
    await runInTransaction(db, (tx) => voidInvoice(tx, voided, { reason: "重複" }, options));
    expect(update).not.toHaveBeenCalled();
    const fail = (invoiceId: string, failure: string) =>
      db.invoiceCardLink.update({ where: { invoiceId }, data: { failure } });
    await fail(paid, "network");
    await fail(voided, "permission");
    expect(await syncChangedInvoiceCardLinks(db, options)).toEqual({ synced: 1, failed: 0 });
    expect((await link(voided)).active).toBe(true);
    await fail(voided, "network");
    expect(await syncChangedInvoiceCardLinks(db, options)).toEqual({ synced: 1, failed: 0 });
    expect((await link(paid)).active).toBe(false);
    expect((await link(voided)).active).toBe(false);
    expect((await link(open)).active).toBe(true);
    update.mockClear();
    expect(await syncChangedInvoiceCardLinks(db, options)).toEqual({ synced: 0, failed: 0 });
    expect(update).not.toHaveBeenCalled();
  });

  it("does not record a failed sync where the key is not installed", async () => {
    const id = await issue();
    const failures = () => db.importBatch.count({ where: { walletId, error: { not: null } } });
    const before = await failures();
    vi.stubEnv("NIHO_FINANCE_STRIPE_TEST_READ", "");
    try {
      expect(await checkInvoiceCardPayment(db, id, options)).toBe("unknown");
    } finally {
      vi.stubEnv("NIHO_FINANCE_STRIPE_TEST_READ", "fake-read");
    }
    expect(await failures()).toBe(before);
    expect((await link(id)).failure).toBeNull();
  });

  it("distinguishes unavailable checks from programming errors", async () => {
    const id = await issue();
    const source = {
      list: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("fake"), { type: "StripePermissionError" }))
        .mockRejectedValueOnce(new TypeError("fake")),
    };
    const check = () => checkInvoiceCardPayment(db, id, { ...options, source });
    expect(await check()).toBe("unknown");
    expect(
      (
        await db.importBatch.findFirstOrThrow({
          where: { walletId, error: { not: null } },
          orderBy: { executedAt: "desc" },
        })
      ).error,
    ).toContain("Charges");
    await expect(check()).rejects.toThrow(TypeError);
  });

  it("leaves a late charge for review after a timeout and a manual payment", async () => {
    const id = await issue();
    const late = await sourceFor(id, "txn_7");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const source = {
      list: async (params: Parameters<typeof late.list>[0]) => {
        await gate;
        return late.list(params);
      },
    };
    expect(await checkInvoiceCardPayment(db, id, { ...options, source, timeoutMs: 10 })).toBe(
      "unknown",
    );
    await recordInvoicePayment(db, id, { paidOn: date, amount: "500", walletId: bankId }, options);
    release();
    await vi.waitFor(async () => expect((await link(id)).paidAt).not.toBeNull());
    const line = await db.walletTransaction.findFirstOrThrow({
      where: { walletId, externalId: "txn_7" },
    });
    expect(line.status).toBe("pending");
    expect(await invoiceCardPaymentProblem(db, line)).toContain("二重");
    expect(
      readPayments((await db.invoice.findUniqueOrThrow({ where: { id } })).payments),
    ).toHaveLength(1);
  });

  it("posts only the first matching gross charge, even after cancellation and overlap", async () => {
    const id = await issue();
    const wrong = await issue();
    const review = await issue();
    const invalid = await issue();
    const closed = await issue();
    await voidInvoice(db, invalid, { reason: "訂正" }, options);
    await db.fiscalYear.update({
      where: { id: (await db.fiscalYear.findFirstOrThrow({ where: { no: 51 } })).id },
      data: { lockedThrough: new Date("2051-06-01") },
    });
    const blocked = await sourceFor(review, "txn_8", date);
    expect(await checkInvoiceCardPayment(db, review, { ...options, source: blocked })).toBe(
      "review",
    );
    const line = await db.walletTransaction.findFirstOrThrow({
      where: { walletId, externalId: "txn_8" },
    });
    expect(
      await checkInvoiceCardPayment(db, review, { ...options, walletTransactionId: line.id }),
    ).toBe("unpaid");
    for (const status of ["ignored", "pending"] as const) {
      await db.walletTransaction.update({ where: { id: line.id }, data: { status } });
      expect(await checkInvoiceCardPayment(db, review, options)).toBe(
        status === "pending" ? "review" : "unpaid",
      );
    }
    const charge = async (
      invoiceId: string,
      externalId: string,
      amount = 500,
      day = "2051-06-02",
    ) =>
      balanceTransaction({
        id: externalId,
        amount,
        fee: 12,
        created: jst(day + "T10:00"),
        nihoFinanceInvoiceId: (await link(invoiceId)).metadataId,
      });
    const source = new FakeBalanceTransactionSource(
      await Promise.all([
        charge(id, "txn_1"),
        charge(id, "txn_2"),
        charge(wrong, "txn_3", 499),
        charge(invalid, "txn_4"),
        charge(closed, "txn_5", 500, date),
      ]),
    );
    const sync = () =>
      syncStripeWallet(
        db,
        { walletId },
        {
          ...options,
          source,
          afterImport: async (tx, batch) => {
            await settleImportedWalletTransactions(tx, batch.transactionIds, options);
          },
        },
      );
    await sync();
    const lines = await db.walletTransaction.findMany({
      where: {
        walletId,
        category: "charge",
        externalId: { in: ["txn_1", "txn_2", "txn_3", "txn_4", "txn_5"] },
      },
      orderBy: { externalId: "asc" },
    });
    expect(
      lines.filter((line) => line.status === "registered").map((line) => line.externalId),
    ).toEqual(["txn_1"]);
    const pending = lines.filter((line) => line.status === "pending");
    expect(pending).toHaveLength(4);
    for (const line of pending) {
      expect(await invoiceCardPaymentProblem(db, line)).toContain(
        line.externalId === "txn_3"
          ? "金額"
          : line.externalId === "txn_4"
            ? "無効"
            : line.externalId === "txn_5"
              ? "締め"
              : "二重",
      );
    }
    expect((await cancel(id)).fee).toBe("0");
    expect((await link(id)).active).toBe(false);
    await sync();
    expect((await link(id)).active).toBe(false);
  });

  it("asks only for what the advances leave, and stops when one is applied later", async () => {
    const line = (unitPrice: string) => [
      { name: "作業", quantity: "1", unitPrice, taxCategoryCode: "sales_10" },
    ];
    const open = async (overrides: Partial<InvoiceDraftInput>) => {
      const input = { issueDate: "2051-06-02", ...overrides };
      const row = await issueInvoice(db, (await draft(input)).id, options);
      await ensureInvoiceCardLink(db, row.id, options);
      return row;
    };
    const charge = async (invoiceId: string, externalId: string, amount: number) =>
      syncStripeWallet(
        db,
        { walletId },
        {
          ...options,
          source: new FakeBalanceTransactionSource([
            balanceTransaction({
              id: externalId,
              amount,
              fee: 12,
              created: jst("2051-06-03T10:00"),
              nihoFinanceInvoiceId: (await link(invoiceId)).metadataId,
            }),
          ]),
          afterImport: async (tx, batch) => {
            await settleImportedWalletTransactions(tx, batch.transactionIds, options);
          },
        },
      );
    const detail = (id: string) => getInvoiceDetail(db, id, { today: "2051-06-30" });

    const source = await open({ advance: true, lines: line("1000") });
    expect(await link(source.id)).toMatchObject({ amount: 1000n, active: true });
    await charge(source.id, "txn_advance", 1000);
    expect(await detail(source.id)).toMatchObject({ status: "paid", advanceRemaining: 1000n });
    const [payment] = readPayments(
      (await db.invoice.findUniqueOrThrow({ where: { id: source.id } })).payments,
    );
    const posted = await db.journalLine.findMany({
      where: { journalEntryId: payment!.journalEntryId, side: "credit" },
      select: { amount: true, account: { select: { code: true } } },
    });
    expect(posted).toEqual([{ amount: 1000n, account: { code: "2200" } }]);

    const advances = (amount: string) => [{ invoiceId: source.id, amount }];
    const target = await open({ lines: line("900"), advances: advances("400") });
    expect(create.mock.lastCall![0]).toMatchObject({
      line_items: [{ price_data: { unit_amount: 500 } }],
    });
    expect(await link(target.id)).toMatchObject({ amount: 500n, active: true });
    await charge(target.id, "txn_target", 500);
    expect(await detail(target.id)).toMatchObject({ status: "paid", balance: 0n });

    const later = await open({ lines: line("900") });
    expect(await link(later.id)).toMatchObject({ amount: 900n, active: true });
    await applyInvoiceAdvance(
      db,
      later.id,
      { advanceInvoiceId: source.id, amount: "100", paidOn: "2051-06-04" },
      { ...options, today: "2051-06-30" },
    );
    expect((await link(later.id)).active).toBe(false);

    const covered = await open({ lines: line("500"), advances: advances("500") });
    expect(await detail(covered.id)).toMatchObject({
      status: "paid",
      paymentMethods: ["bank_transfer"],
    });
    expect(await db.invoiceCardLink.count({ where: { invoiceId: covered.id } })).toBe(0);
  });

  it("retries only the card preparation step on the next automatic run", async () => {
    const user = await db.user.findFirstOrThrow({ where: { role: "owner" } });
    const row = await createRecurringInvoice(
      db,
      {
        name: "月額",
        partnerId,
        pricesIncludeTax: true,
        frequency: "monthly",
        issueDay: "1",
        targetMonthOffset: "0",
        dueMonths: "1",
        dueDay: "31",
        startDate: "2051-07-01",
        automation: "issue",
        paymentMethods: ["card"],
        lines: [{ name: "作業", quantity: "1", unitPrice: "500", taxCategoryCode: "sales_10" }],
      },
      { actor: user.email, today: "2051-07-01" },
    );
    create.mockRejectedValueOnce(new Error("fake"));
    const deliver = async (id: string) =>
      (await ensureInvoiceCardLink(db, id, options)) ? null : CARD_LINK_ERROR;
    await runRecurringInvoiceAutomation(db, "2051-07-01", deliver);
    const run = await db.recurringInvoiceRun.findFirstOrThrow({
      where: { recurringInvoiceId: row.id },
    });
    expect(run.reason).toBe(CARD_LINK_ERROR);
    await runRecurringInvoiceAutomation(db, "2051-07-02", deliver);
    expect(await link(run.invoiceId!)).toMatchObject({ active: true });
  });
});
