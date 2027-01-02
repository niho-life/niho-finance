import type {
  PaymentLinkClient,
  StripeBalanceTransaction,
  StripeDispute,
} from "@niho-finance/importers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cancelInvoicePayment,
  checkInvoiceCardPayment,
  createInvoiceDraft,
  createRule,
  ensureInvoiceCardLink,
  getInvoiceDetail,
  getWalletTransaction,
  issueInvoice,
  loadActionCenter,
  offsetCardStatements,
  registerWalletTransaction,
  saveStripeAccountLink,
  settleImportedWalletTransactions,
  syncStripeWallet,
  voidInvoice,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";
import { balanceTransaction, FakeBalanceTransactionSource, jst } from "./support/stripe-source";

describe.skipIf(!hasTestDatabase)("card refunds and disputes", () => {
  let db: ReturnType<typeof testPrisma>;
  let walletId: string;
  let partnerId: string;
  const today = "2072-06-01";
  const create = vi.fn().mockImplementation(() => {
    const id = "link-" + create.mock.calls.length;
    return { id, url: "https://pay.example.com/" + id, active: true };
  });
  const options = {
    actor: "tester@example.com",
    sdk: {
      create,
      update: vi.fn().mockImplementation((_id: string, params: { active: boolean }) => params),
    } as unknown as PaymentLinkClient,
  };
  const retrieveDispute = vi.fn<(id: string) => Promise<StripeDispute>>();
  const sync = (...rows: StripeBalanceTransaction[]) =>
    syncStripeWallet(
      db,
      { walletId },
      {
        ...options,
        source: Object.assign(new FakeBalanceTransactionSource(rows), { retrieveDispute }),
        afterImport: async (tx, batch) => {
          await settleImportedWalletTransactions(tx, batch.transactionIds, options);
        },
      },
    );
  const detail = async (id: string) => (await getInvoiceDetail(db, id, { today }))!;
  const actions = async () => (await loadActionCenter(db, today)).items;
  const line = (bt: StripeBalanceTransaction) =>
    db.walletTransaction.findFirstOrThrow({
      where: { walletId, externalId: bt.id },
    });
  const charge = (id: number) => "ch_test_pf_" + id;
  const dispute = (id: number) => "dp_test_km_" + id;
  let sequence = 0;
  const bt = (fields: Partial<StripeBalanceTransaction> & { amount: number }, date = today) =>
    balanceTransaction({
      id: "txn_test_pf_" + ++sequence,
      created: jst(date + "T10:00"),
      ...fields,
    });
  const refund = (id: number, amount = -500, date = today) =>
    bt(
      {
        amount,
        chargeId: charge(id),
        source: "re_test_pf_" + id,
        reporting_category: amount < 0 ? "refund" : "refund_failure",
      },
      date,
    );
  const issue = async (id: number, mixed = false) => {
    const draft = await createInvoiceDraft(
      db,
      {
        docType: "invoice",
        partnerId,
        issueDate: today,
        pricesIncludeTax: !mixed,
        paymentMethods: ["card"],
        lines: [
          {
            name: "作業",
            quantity: "1",
            unitPrice: mixed ? "105" : "500",
            taxCategoryCode: "sales_10",
          },
          ...(mixed
            ? [
                {
                  name: "食品",
                  quantity: "1",
                  unitPrice: "112",
                  taxCategoryCode: "sales_8r" as const,
                },
              ]
            : []),
        ],
      },
      options,
    );
    const invoice = await issueInvoice(db, draft.id, options);
    expect(await ensureInvoiceCardLink(db, invoice.id, options)).toBe(true);
    const { metadataId } = await db.invoiceCardLink.findUniqueOrThrow({
      where: { invoiceId: invoice.id },
    });
    const payment = bt({
      amount: Number(invoice.total),
      source: charge(id),
      nihoFinanceInvoiceId: metadataId,
    });
    return { invoice, payment, metadataId };
  };
  const duplicate = async (id: number, date = today) => {
    const { invoice, payment, metadataId } = await issue(id);
    await sync(payment);
    const second = bt(
      { amount: 500, source: charge(id + 1), nihoFinanceInvoiceId: metadataId },
      date,
    );
    await sync(second);
    return { invoice, second, id: (await line(second)).id };
  };
  beforeAll(async () => {
    db = testPrisma();
    partnerId = (await db.partner.findFirstOrThrow({ where: { kind: "customer" } })).id;
    walletId = (await db.wallet.findFirstOrThrow({ where: { kind: "stripe" } })).id;
    await createFiscalYear(db, {
      no: 72,
      startDate: "2072-04-01",
      endDate: "2073-03-31",
      lockedThrough: "2072-04-30",
      tax: { consumptionTax: "general", accountingMethod: "tax_exclusive" },
    });
    const secretName = "NIHO_FINANCE_STRIPE_TEST_READ";
    const paymentSecretName = "NIHO_FINANCE_STRIPE_TEST_PAYMENT";
    vi.stubEnv(secretName, "fake-read");
    vi.stubEnv(paymentSecretName, "fake-write");
    await saveStripeAccountLink(
      db,
      { walletId, stripeAccountId: "acct_FICTIONALPF01", secretName, paymentSecretName },
      options,
    );
    await sync();
    const refs = await seededRefs(db);
    await createRule(
      db,
      {
        name: "返金の自動登録",
        walletId,
        match: { descriptionContains: "返金", sign: "out" },
        action: {
          mode: "register",
          accountId: refs.account("5400"),
          taxCategoryCode: "purchase_10",
          segmentId: refs.segment("corporate"),
        },
        priority: "10",
        autoPost: true,
      },
      options,
    );
  });
  afterAll(() => vi.unstubAllEnvs());

  it("offsets only a fully refunded duplicate, once, with no change to the invoice", async () => {
    const { invoice, id } = await duplicate(10);
    const before = await detail(invoice.id);
    expect(await actions()).toContainEqual(
      expect.objectContaining({
        statementId: id,
        stripe: { kind: "payment", id: charge(11), account: "acct_FICTIONALPF01" },
      }),
    );
    const part = refund(11, -200);
    await sync(part);
    expect((await actions()).some((item) => item.offsetId === id)).toBe(false);
    await expect(offsetCardStatements(db, id, options)).rejects.toThrow();
    const rest = refund(11, -300);
    await sync(rest);
    expect(await actions()).toContainEqual(
      expect.objectContaining({ offsetId: id, status: "全額を返金済みです" }),
    );
    const results = await Promise.allSettled([
      offsetCardStatements(db, id, options),
      offsetCardStatements(db, id, options),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const ids = [id, (await line(part)).id, (await line(rest)).id];
    const rows = await db.walletTransaction.findMany({
      where: { id: { in: ids } },
      include: { journalEntry: { include: { lines: true } } },
    });
    const totals = new Map<string, bigint>();
    for (const row of rows) {
      expect(row.status).toBe("registered");
      for (const item of row.journalEntry!.lines) {
        expect(item.taxCategoryCode).toBe("na");
        totals.set(
          item.accountId,
          (totals.get(item.accountId) ?? 0n) + (item.side === "debit" ? item.amount : -item.amount),
        );
      }
    }
    const wallet = await db.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(totals).toEqual(
      new Map([
        [wallet.accountId, 0n],
        [(await seededRefs(db)).account("2200"), 0n],
      ]),
    );
    expect((await detail(invoice.id)).payments).toEqual(before.payments);
    expect(
      await db.auditLog.count({
        where: { action: "wallet_transaction.register", entityId: { in: ids } },
      }),
    ).toBe(3);
    await cancelInvoicePayment(
      db,
      invoice.id,
      { paymentId: before.payments[0]!.id, reason: "訂正" },
      options,
    );
    expect(await checkInvoiceCardPayment(db, invoice.id, options)).toBe("review");
    await registerWalletTransaction(
      db,
      before.payments[0]!.walletTransactionId!,
      {
        partnerId,
        lines: [{ accountId: (await seededRefs(db)).account("2200"), taxCategoryCode: "na" }],
      },
      options,
    );
    expect(await checkInvoiceCardPayment(db, invoice.id, options)).toBe("unpaid");
    await voidInvoice(db, invoice.id, { reason: "訂正" }, options);
  });

  it("nets refund failures, and rolls back a closed statement date", async () => {
    const { id } = await duplicate(20);
    await sync(refund(21), refund(21, 500));
    expect((await actions()).some((item) => item.offsetId === id)).toBe(false);
    await sync(refund(21));
    expect((await offsetCardStatements(db, id, options)).transactionIds).toHaveLength(4);
    const closed = await duplicate(30);
    const returned = refund(31, -500, "2072-05-30");
    await sync(returned);
    const lock = (day: string) =>
      db.fiscalYear.updateMany({ where: { no: 72 }, data: { lockedThrough: new Date(day) } });
    await lock("2072-05-31");
    await expect(offsetCardStatements(db, closed.id, options)).rejects.toThrow("締め");
    await lock("2072-04-30");
    expect((await line(closed.second)).status).toBe("pending");
    expect((await line(returned)).status).toBe("pending");
  });

  it("links before rules even within a page, leaving unrelated refunds to the rule", async () => {
    const { invoice, payment, metadataId } = await issue(40);
    const part = refund(40, -100);
    const unrelated = refund(41);
    await sync(part, payment, unrelated);
    expect(await line(part)).toMatchObject({
      status: "pending",
      raw: { nihoFinanceInvoiceId: metadataId },
    });
    expect(await line(unrelated)).toMatchObject({ status: "registered", autoPosted: true });
    expect(
      (await getWalletTransaction(db, (await line(part)).id))?.cardRefund?.lines,
    ).toMatchObject([{ amount: "100", taxCategoryCode: "sales_10" }]);
    expect((await detail(invoice.id)).status).toBe("paid");
    expect(await actions()).toContainEqual(
      expect.objectContaining({ title: "請求書の返金を確認", amount: -100n }),
    );
  });

  it("uses the issued tax totals for full refunds and leaves a mixed partial refund open", async () => {
    for (const id of [50, 51]) {
      const { invoice, payment } = await issue(id, id === 51);
      const full = refund(id, -Number(invoice.total));
      await sync(payment, full);
      const entry = await getWalletTransaction(db, (await line(full)).id);
      const defaults = entry!.cardRefund!;
      expect(defaults.lines).toHaveLength(id === 51 ? 2 : 1);
      expect(defaults.lines.reduce((sum, l) => sum + BigInt(l.amount), 0n)).toBe(invoice.total);
      const before = await detail(invoice.id);
      const posted = await registerWalletTransaction(db, entry!.id, defaults, options);
      const lines = await db.journalLine.findMany({
        where: { journalEntryId: posted.entry.id, accountId: before.revenueAccount!.id },
      });
      expect(lines.reduce((sum, l) => sum + l.taxAmount, 0n)).toBe(before.taxTotal);
      expect(await detail(invoice.id)).toMatchObject({
        status: "paid",
        payments: before.payments,
        cardAdjustments: [{ amount: -invoice.total, label: "返金" }],
      });
      if (id === 51) {
        const part = refund(id, -100);
        await sync(part);
        expect((await getWalletTransaction(db, (await line(part)).id))?.cardRefund?.lines).toEqual(
          [],
        );
      }
    }
  });

  it("refreshes only open disputes, including unrelated ones, and handles both results", async () => {
    const withdrawal = (id: number) =>
      bt({
        amount: -500,
        source: dispute(id),
        chargeId: charge(id),
        reporting_category: "dispute",
        disputeId: dispute(id),
        disputeStatus: "needs_response",
        disputeDueBy: jst("2072-06-05T15:00"),
      });
    const won = await issue(60);
    const lost = await issue(61);
    const debit = withdrawal(60);
    const other = withdrawal(62);
    await sync(won.payment, lost.payment, debit, withdrawal(61), other);
    const deadlines = (await actions()).filter((item) => item.stripe?.kind === "dispute");
    expect(deadlines).toHaveLength(3);
    expect(deadlines[0]).toMatchObject({ dueDate: "2072-06-05", title: "チャージバックに回答" });
    retrieveDispute.mockRejectedValue(new Error("fake"));
    expect((await sync()).error).toBeNull();
    expect(
      (await sync({ ...debit, disputeStatus: "under_review", disputeDueBy: null })).error,
    ).toBeNull();
    expect(
      await db.stripeDispute.findFirstOrThrow({ where: { disputeId: dispute(60) } }),
    ).toMatchObject({
      status: "under_review",
      dueAt: null,
    });
    expect((await actions()).filter((item) => item.stripe?.kind === "dispute")).toHaveLength(2);
    retrieveDispute.mockImplementation((id) =>
      Promise.resolve({
        chargeId: charge(Number(id.split("_").at(-1))),
        dueBy: null,
        status: id === dispute(60) ? "won" : id === dispute(61) ? "lost" : "under_review",
      }),
    );
    await sync(
      bt({
        amount: 500,
        source: dispute(60),
        chargeId: charge(60),
        reporting_category: "dispute_reversal",
        disputeId: dispute(60),
      }),
    );
    const items = await actions();
    expect(items.some((item) => item.stripe?.kind === "dispute")).toBe(false);
    expect(items).toContainEqual(
      expect.objectContaining({ status: "認められませんでした", label: "明細を登録する" }),
    );
    expect(items).toContainEqual(
      expect.objectContaining({ status: "認められました", offsetId: (await line(debit)).id }),
    );
    await offsetCardStatements(db, (await line(debit)).id, options);
    expect((await detail(won.invoice.id)).cardAdjustments).toMatchObject([
      { amount: -500n },
      { amount: 500n },
    ]);
    retrieveDispute.mockClear();
    await sync();
    expect(retrieveDispute.mock.calls).toEqual([[dispute(62)]]);
  });
});
