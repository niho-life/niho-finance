import { randomBytes } from "node:crypto";
import { LedgerValidationError } from "@niho-finance/ledger";
import type { PrismaClient } from "../src/prisma";
import { beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  cancelManualOpenTrade,
  cancelManualTradeSettlement,
  cancelManualTradeSettlementInTransaction,
  getManualOpenTrade,
  listRecordedManualTrades,
  listPendingManualOpenTrades,
  newId,
  postManualTradeSettlement,
  postManualTradeSettlementInTransaction,
  postSimpleEntry,
  registerDocument,
  registerPayable,
  updateDocument,
  toDbDate,
  voidJournalEntryWithOpenDate,
  type SimpleEntryFormInput,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { fictionalCorporateNumber, rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";

const options = { actor: "tester@example.com" };

describe.skipIf(!hasTestDatabase)("manual open trades", () => {
  let db: PrismaClient;
  let refs: SeededRefs;
  let yearId: string;
  let partnerId: string;
  let walletId: string;
  let tagId: string;

  beforeAll(async () => {
    db = testPrisma();
    refs = await seededRefs(db);
    yearId = (
      await createFiscalYear(db, {
        no: 79,
        startDate: "2079-04-01",
        endDate: "2080-03-31",
        lockedThrough: "2079-04-30",
        tax: { consumptionTax: "general", accountingMethod: "tax_exclusive" },
      })
    ).id;
    walletId = (await db.wallet.findFirstOrThrow({ where: { name: "架空銀行 普通" } })).id;
    partnerId = (await db.partner.findFirstOrThrow({ where: { name: "架空クラウド株式会社" } })).id;
    tagId = (await db.memoTag.findFirstOrThrow({ where: { name: "設立" } })).id;
  });

  function income(overrides: Record<string, unknown> = {}): SimpleEntryFormInput {
    return {
      type: "income",
      timing: "later",
      entryDate: "2079-05-05",
      dueDate: "2079-06-30",
      description: "架空の売上",
      amount: "1,100",
      taxCategoryCode: "sales_10",
      accountId: refs.account("4040"),
      segmentId: refs.segment("corporate"),
      partnerId,
      ...overrides,
    };
  }

  function expense(overrides: Record<string, unknown> = {}): SimpleEntryFormInput {
    return income({
      type: "expense",
      accountId: refs.account("5320"),
      taxCategoryCode: "purchase_10",
      description: "架空の外注費",
      ...overrides,
    });
  }

  async function postingState() {
    const year = await db.fiscalYear.findUniqueOrThrow({ where: { id: yearId } });
    return { next: year.nextEntryNo, trades: await db.manualOpenTrade.count() };
  }

  it("builds one balanced accrual with signed details, tax, segments and tags", async () => {
    const posted = await postSimpleEntry(
      db,
      income({
        detailLines: [
          {
            accountId: refs.account("4040"),
            amount: "550",
            taxCategoryCode: "sales_10",
            segmentId: refs.segment("platform"),
            memoTagIds: [tagId],
          },
          {
            accountId: refs.account("4040"),
            amount: "-110",
            taxCategoryCode: "sales_10",
            segmentId: refs.segment("corporate"),
          },
        ],
      }),
      options,
    );
    expect(
      posted.lines.map(({ side, accountId, amount, taxAmount, segmentId, memoTagIds }) => [
        side,
        accountId,
        amount,
        taxAmount,
        segmentId,
        memoTagIds,
      ]),
    ).toEqual([
      ["debit", refs.account("1200"), 1540n, 0n, null, []],
      ["credit", refs.account("4040"), 1000n, 100n, refs.segment("corporate"), []],
      ["credit", refs.account("2310"), 100n, 0n, null, []],
      ["credit", refs.account("4040"), 500n, 50n, refs.segment("platform"), [tagId]],
      ["credit", refs.account("2310"), 50n, 0n, null, [tagId]],
      ["debit", refs.account("4040"), 100n, 10n, refs.segment("corporate"), []],
      ["debit", refs.account("2310"), 10n, 0n, null, []],
    ]);
    expect(posted.lines[0]).toMatchObject({ partnerId, subAccountId: null });
    const trade = await getManualOpenTrade(db, posted.openTradeId!);
    expect(trade).toMatchObject({
      direction: "receivable",
      partnerId,
      journalEntryId: posted.id,
      amount: 1540n,
      balance: 1540n,
    });
    expect(trade?.dueDate).toEqual(toDbDate("2079-06-30"));
    expect(await listPendingManualOpenTrades(db, "receivable")).toContainEqual(
      expect.objectContaining({ id: posted.openTradeId, balance: 1540n }),
    );
  });

  it("posts the payable without a credit card subaccount and can settle it by hand", async () => {
    const posted = await postSimpleEntry(
      db,
      expense({ description: "一覧確認用の未払費用" }),
      options,
    );
    expect(posted.lines.at(-1)).toMatchObject({
      side: "credit",
      amount: 1100n,
      accountId: refs.account("2100"),
      subAccountId: null,
      partnerId,
    });
    expect(await getManualOpenTrade(db, posted.openTradeId!)).toMatchObject({
      direction: "payable",
      balance: 1100n,
    });
    expect(await listRecordedManualTrades(db, { query: "一覧確認用" })).toEqual([]);
    const payment = await postManualTradeSettlement(
      db,
      {
        tradeId: posted.openTradeId!,
        walletId,
        paidOn: "2079-06-10",
        amount: 1100n,
      },
      options,
    );
    expect(payment.balance).toBe(0n);
    expect(
      await db.journalLine.findFirst({
        where: { journalEntryId: payment.journalEntryId, side: "debit" },
      }),
    ).toMatchObject({
      accountId: refs.account("2100"),
      partnerId,
      subAccountId: null,
      amount: 1100n,
    });
    expect(await listRecordedManualTrades(db, { query: "一覧確認用" })).toEqual([
      expect.objectContaining({
        id: posted.openTradeId,
        entryId: posted.id,
        spentOn: "2079-05-05",
        payee: "架空クラウド株式会社",
        paymentMethod: "company",
        walletName: "架空銀行 普通",
        amount: 1100n,
      }),
    ]);
  });

  it("rejects missing partner, missing and invalid due dates, a closed date, and nonpositive totals without posting", async () => {
    const before = await postingState();
    for (const [overrides, path] of [
      [{ partnerId: "" }, "partnerId"],
      [{ dueDate: "" }, "dueDate"],
      [{ dueDate: "2079-05-04" }, "dueDate"],
      [{ dueDate: "2079-06-31" }, "dueDate"],
    ] as const) {
      const failure = await rejectionOf(postSimpleEntry(db, income(overrides), options));
      expect(failure).toBeInstanceOf(ZodError);
      expect((failure as ZodError).issues.map((issue) => issue.path)).toContainEqual([path]);
    }
    await expect(
      postSimpleEntry(db, income({ entryDate: "2079-04-16" }), options),
    ).rejects.toBeInstanceOf(LedgerValidationError);
    await expect(
      postSimpleEntry(
        db,
        income({
          detailLines: [
            {
              accountId: refs.account("4040"),
              amount: "-1100",
              taxCategoryCode: "sales_10",
              segmentId: refs.segment("corporate"),
            },
          ],
        }),
        options,
      ),
    ).rejects.toMatchObject({ errors: [expect.objectContaining({ field: "amount" })] });
    expect(await postingState()).toEqual(before);
  });

  it("deducts fees, keeps statement status for its caller and reverses allocation atomically", async () => {
    const entry = await postSimpleEntry(db, income(), options);
    const tradeId = entry.openTradeId!;
    const statementLineId = newId();
    await db.walletTransaction.create({
      data: {
        id: statementLineId,
        walletId,
        externalId: statementLineId,
        txnDate: toDbDate("2079-06-10"),
        amount: 880n,
        descriptionRaw: "架空の振込",
      },
    });
    const settlementInput = {
      tradeId,
      walletId,
      paidOn: "2079-06-10",
      amount: 880n,
      fee: 110n,
      statementLineId,
    } as const;
    await expect(
      db.$transaction(async (tx) => {
        await postManualTradeSettlementInTransaction(tx, settlementInput, options);
        throw new Error("outer rollback");
      }),
    ).rejects.toThrow("outer rollback");
    expect(await getManualOpenTrade(db, tradeId)).toMatchObject({
      balance: 1100n,
      settlements: [],
    });

    const posted = await db.$transaction((tx) =>
      postManualTradeSettlementInTransaction(tx, settlementInput, options),
    );
    expect(posted).toMatchObject({ tradeId, amount: 990n, balance: 110n, statementLineId });
    expect(await db.walletTransaction.findUnique({ where: { id: statementLineId } })).toMatchObject(
      { status: "pending", journalEntryId: null },
    );
    expect(
      await db.journalEntry.findUnique({ where: { id: posted.journalEntryId } }),
    ).toMatchObject({ sourceKind: "wallet_txn", sourceId: statementLineId });
    await expect(
      voidJournalEntryWithOpenDate(db, posted.journalEntryId, { reason: "確認" }, options),
    ).rejects.toThrow("後日入出金");
    await expect(cancelManualTradeSettlement(db, posted.id, "確認", options)).rejects.toThrow(
      "明細の画面",
    );
    await expect(cancelManualOpenTrade(db, tradeId, "確認", options)).rejects.toThrow("先に入出金");
    const once = await db.$transaction((tx) =>
      cancelManualTradeSettlementInTransaction(tx, posted.id, "誤った紐づけ", {
        ...options,
        statementLineId,
      }),
    );
    expect(once.balance).toBe(1100n);
    expect(once.reversalEntryId).toBeTruthy();
    expect(
      await db.journalEntry.findUnique({ where: { id: once.reversalEntryId! } }),
    ).toMatchObject({ reversalOfId: posted.journalEntryId });
    await expect(
      db.$transaction((tx) =>
        cancelManualTradeSettlementInTransaction(tx, posted.id, "再試行", {
          ...options,
          statementLineId,
        }),
      ),
    ).rejects.toThrow("取り消し済み");
    const cancelled = await cancelManualOpenTrade(db, tradeId, "重複", options);
    expect(cancelled.balance).toBe(0n);
    expect(cancelled.cancelEntryId).toBeTruthy();
    expect(
      await db.auditLog.count({ where: { entityId: tradeId, entity: "manual_open_trade" } }),
    ).toBe(4);
  });

  it("serializes equivalent supplier numbers and checks a receipt reference against the open trade", async () => {
    const supplier = await db.partner.create({
      data: {
        id: newId(),
        name: "架空の仕入先835",
        kind: "vendor",
        invoiceRegistrationNumber: `T${fictionalCorporateNumber("999999999835")}`,
      },
    });
    const results = await Promise.allSettled([
      postSimpleEntry(
        db,
        expense({ partnerId: supplier.id, externalNumber: "Ｎｏ． 架空－８３５" }),
        options,
      ),
      postSimpleEntry(
        db,
        expense({ partnerId: supplier.id, externalNumber: "#架空-835" }),
        options,
      ),
    ]);
    const recorded = results.find((row) => row.status === "fulfilled");
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.find((row) => row.status === "rejected")).toMatchObject({
      reason: { field: "externalNumber", relatedEntryId: recorded?.value.id },
    });
    const { document } = await registerDocument(
      db,
      {
        storageKey: `documents/2079/05/${newId()}.pdf`,
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 200,
        originalName: "架空の領収書.pdf",
        source: "upload",
      },
      options,
    );
    await updateDocument(
      db,
      { id: document.id, partnerId, evidenceNumber: "RECEIPT-835", evidenceReference: "架空-835" },
      options,
    );
    const receipt = expense({
      partnerId: supplier.id,
      timing: "settled",
      counterpart: `wallet:${walletId}`,
      documentId: document.id,
      amount: "1200",
    });
    await expect(postSimpleEntry(db, receipt, options)).rejects.toThrow("金額が違います");
    const distinct = await postSimpleEntry(
      db,
      expense({ ...receipt, duplicateReason: "架空取引の別契約を照合済み" }),
      options,
    );
    expect(
      await db.auditLog.findFirst({
        where: { entityId: distinct.id, action: "journal_entry.external_number" },
      }),
    ).toMatchObject({
      actor: options.actor,
      reason: "架空取引の別契約を照合済み",
    });
  });

  it("matches a registered partner when a receipt names the same issuer", async () => {
    const partner = await db.partner.create({
      data: {
        id: newId(),
        name: "架空番号照合株式会社",
        kind: "vendor",
        invoiceRegistrationNumber: `T${fictionalCorporateNumber("999999999390")}`,
      },
    });
    const original = await postSimpleEntry(
      db,
      expense({ partnerId: partner.id, externalNumber: "ALIAS-390" }),
      options,
    );
    const { document } = await registerDocument(
      db,
      {
        storageKey: `documents/2079/05/${newId()}.pdf`,
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 200,
        originalName: "架空照合.pdf",
        source: "upload",
      },
      options,
    );
    await updateDocument(
      db,
      {
        id: document.id,
        partnerId: partner.id,
        evidenceNumber: "ALIAS-390",
        evidenceIssuerName: partner.name,
      },
      options,
    );
    await expect(
      postSimpleEntry(
        db,
        expense({
          partnerId: partner.id,
          documentId: document.id,
          timing: "settled",
          counterpart: `wallet:${walletId}`,
        }),
        options,
      ),
    ).rejects.toMatchObject({ field: "externalNumber", relatedEntryId: original.id });
  });

  it("serializes concurrent settlements and prevents using evidence for a second accrual", async () => {
    const { document } = await registerDocument(
      db,
      {
        storageKey: `documents/2079/05/${newId()}.pdf`,
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 200,
        originalName: "架空の請求書.pdf",
        source: "upload",
      },
      options,
    );
    const entry = await postSimpleEntry(db, expense({ documentId: document.id }), options);
    expect(await db.documentLink.findFirst({ where: { documentId: document.id } })).toMatchObject({
      journalEntryId: entry.id,
    });
    await expect(
      postSimpleEntry(db, expense({ documentId: document.id }), options),
    ).rejects.toThrow("登録済み");
    await expect(
      registerPayable(
        db,
        {
          documentId: document.id,
          partnerId,
          invoiceDate: "2079-05-05",
          amount: "1100",
          accountId: refs.account("5320"),
          taxCategoryCode: "purchase_10",
        },
        options,
      ),
    ).rejects.toThrow("後日入出金として登録済み");
    const results = await Promise.allSettled(
      Array.from({ length: 2 }, () =>
        postManualTradeSettlement(
          db,
          {
            tradeId: entry.openTradeId!,
            paidOn: "2079-05-10",
            amount: 700n,
            walletId,
          },
          options,
        ),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await getManualOpenTrade(db, entry.openTradeId!)).toMatchObject({
      balance: 400n,
      settlements: [expect.objectContaining({ amount: 700n })],
    });
  });
});
