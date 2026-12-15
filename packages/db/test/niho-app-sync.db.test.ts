import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyNihoAppCorrection,
  applyRuleToPending,
  countRuleMatches,
  createRule,
  createWallet,
  getWalletTransaction,
  NihoAppSyncError,
  nihoAppRevisionSchema,
  registerDocument,
  saveNihoAppWalletLink,
  setNihoAppBankMatch,
  syncNihoAppWallet,
  toDbDate,
  type NihoAppEvidence,
  type NihoAppRevision,
  type WalletSettings,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "fixture-accountant@example.com";
const spotId = "fixture_spot_92";
const file = Buffer.from("%PDF-1.4\nFixture evidence\n%%EOF\n");
const sha256 = createHash("sha256").update(file).digest("hex");
const proof: NihoAppEvidence = {
  id: "fixture_doc",
  sha256,
  byteSize: file.length,
  mime: "application/pdf",
  kind: "receipt",
  receivedOn: "2076-05-01",
  receiptMethod: "electronic",
};

function revision(overrides: Record<string, unknown> = {}): NihoAppRevision {
  return nihoAppRevisionSchema.parse({
    kind: "movement",
    method: "cash",
    recordId: "fixture_sale",
    version: 1,
    type: "sale",
    occurredAt: "2076-04-29T17:00:00.000Z",
    amountYen: 1_100,
    categoryKey: "fictional_admission",
    categoryName: "入場料",
    taxCategoryCode: "sales_10",
    ...overrides,
  });
}

describe.skipIf(!hasTestDatabase)("NIHO app accounting sync", () => {
  let db: ReturnType<typeof testPrisma>;
  let cash: WalletSettings;
  let paypay: WalletSettings;
  let stripe: WalletSettings;
  let yearId: string;

  beforeAll(async () => {
    db = testPrisma();
    cash = await createWallet(db, { name: "架空店 現金", kind: "cash" }, { actor });
    const account = await db.account.findUniqueOrThrow({ where: { code: "1250" } });
    paypay = await createWallet(
      db,
      { name: "架空店 PayPay", kind: "other", accountId: account.id },
      { actor },
    );
    stripe = await createWallet(db, { name: "架空店 Stripe", kind: "stripe" }, { actor });
    await saveNihoAppWalletLink(db, { walletId: cash.id, spotId }, { actor });
    await saveNihoAppWalletLink(db, { walletId: paypay.id, spotId }, { actor });
    // Keep this period clear of the fixed-assets suite's 2072–2074 projections in the shared book.
    yearId = (
      await createFiscalYear(db, { no: 76, startDate: "2076-04-01", endDate: "2077-03-31" })
    ).id;
  });

  afterAll(() => db?.$disconnect());

  async function sync(records: NihoAppRevision[]) {
    const readPage = vi.fn(({ cursor }: { cursor: string | null }) => {
      const offset = cursor?.startsWith("page-") ? Number(cursor.slice(5)) : 0;
      const hasMore = offset + 2 < records.length;
      return Promise.resolve({
        records: records.slice(offset, offset + 2),
        nextCursor: hasMore ? `page-${offset + 2}` : null,
        checkpoint: hasMore ? null : "completed",
      });
    });
    const saveEvidence = vi.fn(async () => {
      const { document } = await registerDocument(
        db,
        {
          storageKey: "documents/2076/05/fixture.pdf",
          sha256,
          byteSize: file.length,
          mime: "application/pdf",
          source: "niho_app",
          kind: "receipt",
        },
        { actor },
      );
      return document.id;
    });
    const outcome = await syncNihoAppWallet(db, cash.id, {
      actor,
      feed: { readPage },
      saveEvidence,
    });
    return { outcome, readPage, saveEvidence };
  }

  async function sourceLine(recordId: string) {
    return (
      await db.nihoAppRecord.findUniqueOrThrow({
        where: { spotId_recordId: { spotId, recordId } },
        include: { walletTransaction: true },
      })
    ).walletTransaction!;
  }

  it("imports evidence and signs, replays safely, preserves Stripe amounts, and confirms revisions in open periods", async () => {
    const stripeRow = await db.walletTransaction.create({
      data: {
        id: "stripe-fixture-92",
        walletId: stripe.id,
        externalId: "txn_Fixture92",
        txnDate: toDbDate("2076-04-30"),
        amount: 2_500n,
        descriptionRaw: "決済",
        category: "charge",
        raw: { source: "ch_Fixture92", paymentIntentId: "pi_Fixture92" },
      },
    });
    const sale = revision();
    const expense = revision({
      type: "expense",
      recordId: "fixture_expense",
      amountYen: 900,
      evidence: [proof],
      categoryKey: "fictional_supplies",
      taxCategoryCode: "purchase_10",
      counterparty: "架空商店",
    });
    const pending = revision({ method: "paypay", recordId: "fixture_paypay", amountYen: 550 });
    const refund = revision({ type: "refund", recordId: "fixture_refund", amountYen: 220 });
    const stripeHint = revision({
      kind: "stripe",
      recordId: "fixture_stripe",
      paymentIntentId: "pi_Fixture92",
      amountYen: 9_999_999,
    });
    const fixtures = [sale, expense, pending, refund, stripeHint];

    const first = await sync(fixtures);
    expect(first.outcome).toMatchObject({ error: null, importedCount: 5 });
    expect(first.readPage).toHaveBeenCalledTimes(3);
    expect(first.saveEvidence).toHaveBeenCalledTimes(1);
    const next = await sync(fixtures);
    expect(next.outcome).toMatchObject({
      error: null,
      importedCount: 0,
      duplicateCount: 5,
      batchId: null,
    });
    expect(next.readPage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ cursor: "completed" }),
    );
    expect(next.saveEvidence).not.toHaveBeenCalled();

    const saleLine = await sourceLine("fixture_sale");
    expect(saleLine).toMatchObject({ amount: 1_100n, status: "pending", journalEntryId: null });
    expect(saleLine.txnDate).toEqual(toDbDate("2076-04-30"));
    expect(await sourceLine("fixture_paypay")).toMatchObject({ amount: 550n, walletId: paypay.id });
    const expenseLine = await sourceLine("fixture_expense");
    expect(expenseLine).toMatchObject({
      amount: -900n,
      status: "pending",
      counterpartyRaw: "架空商店",
    });
    expect(await db.document.findMany({ where: { sha256 }, include: { links: true } })).toEqual([
      expect.objectContaining({
        links: [expect.objectContaining({ walletTransactionId: expenseLine.id })],
      }),
    ]);
    expect(await getWalletTransaction(db, stripeRow.id)).toMatchObject({
      amount: 2_500n,
      nihoAppHint: { categoryKey: "fictional_admission", taxCategoryCode: "sales_10" },
      suggestion: { taxCategoryCode: "sales_10" },
    });
    expect(await db.walletTransaction.count({ where: { walletId: stripe.id } })).toBe(1);

    const revenue = await db.account.findUniqueOrThrow({ where: { code: "4010" } });
    const segment = await db.segment.findFirstOrThrow({ where: { code: "kamakura" } });
    const match = { nihoAppCategory: "fictional_admission" };
    const action = {
      mode: "register" as const,
      accountId: revenue.id,
      taxCategoryCode: "sales_10",
      segmentId: segment.id,
    };
    const stripeRule = await createRule(
      db,
      {
        walletId: stripe.id,
        match,
        action: { ...action, taxCategoryCode: "sales_8r" },
      },
      { actor },
    );
    const mismatch = await applyRuleToPending(db, stripeRule.id, { actor });
    expect(mismatch.registered).toBe(0);
    expect(mismatch.failed).toEqual([
      {
        id: stripeRow.id,
        message: "ルールの税区分が NIHO アプリの税区分と一致しません",
      },
    ]);
    expect(await getWalletTransaction(db, stripeRow.id)).toMatchObject({
      status: "pending",
      amount: 2_500n,
    });
    const saleRule = await createRule(
      db,
      { walletId: cash.id, match: { ...match, sign: "in" }, action },
      { actor },
    );
    const refundRule = await createRule(
      db,
      { walletId: cash.id, match: { ...match, sign: "out" }, action },
      { actor },
    );
    expect(await countRuleMatches(db, { walletId: cash.id, match })).toEqual({
      count: 2,
      inflow: 1_100n,
      outflow: 220n,
    });
    for (const rule of [saleRule, refundRule]) {
      expect(await applyRuleToPending(db, rule.id, { actor })).toMatchObject({
        registered: 1,
        failed: [],
      });
    }
    const posted = (await sourceLine("fixture_sale")).journalEntryId!;
    const originalLines = await db.journalLine.findMany({ where: { journalEntryId: posted } });
    expect(originalLines).toContainEqual(
      expect.objectContaining({ accountId: revenue.id, side: "credit" }),
    );
    const refundPosted = (await sourceLine("fixture_refund")).journalEntryId!;
    expect(
      await db.journalLine.findMany({ where: { journalEntryId: refundPosted } }),
    ).toContainEqual(
      expect.objectContaining({
        accountId: revenue.id,
        side: "debit",
        taxCategoryCode: "sales_10",
      }),
    );
    await db.fiscalYear.update({
      where: { id: yearId },
      data: { lockedThrough: toDbDate("2076-04-30") },
    });

    const newer = revision({ version: 2, amountYen: 2_200 });
    const moved = revision({
      version: 2,
      method: "paypay",
      recordId: "fixture_paypay",
      amountYen: 600,
    });
    const cancelled = revision({ version: 2, kind: "cancelled", recordId: "fixture_expense" });
    const cancelPosted = revision({ version: 2, kind: "cancelled", recordId: "fixture_refund" });
    expect(
      (await sync([...fixtures, newer, moved, cancelled, cancelPosted])).outcome.error,
    ).toBeNull();
    expect(await sourceLine("fixture_paypay")).toMatchObject({ amount: 600n, status: "pending" });
    expect(await sourceLine("fixture_expense")).toMatchObject({ status: "ignored" });
    expect(await sourceLine("fixture_sale")).toMatchObject({
      amount: 1_100n,
      journalEntryId: posted,
    });
    expect(await getWalletTransaction(db, saleLine.id)).toMatchObject({
      nihoAppCorrection: {
        version: 2,
        reversalDate: "2076-05-01",
        replacement: { amount: "2200", entryDate: "2076-05-01" },
      },
    });
    await expect(applyNihoAppCorrection(db, saleLine.id, 1, { actor })).rejects.toThrow(
      "訂正候補が変わりました",
    );
    await applyNihoAppCorrection(db, saleLine.id, 2, { actor });
    await applyNihoAppCorrection(db, (await sourceLine("fixture_refund")).id, 2, { actor });
    const corrected = await sourceLine("fixture_sale");
    expect(corrected).toMatchObject({ amount: 2_200n, status: "registered" });
    expect(await db.journalEntry.findUnique({ where: { id: posted } })).toMatchObject({
      status: "voided",
      replacedById: corrected.journalEntryId,
    });
    expect(await db.journalLine.findMany({ where: { journalEntryId: posted } })).toEqual(
      originalLines,
    );
    expect(await db.journalEntry.findFirst({ where: { reversalOfId: posted } })).toMatchObject({
      entryDate: toDbDate("2076-05-01"),
    });
    expect(await sourceLine("fixture_refund")).toMatchObject({
      status: "ignored",
      journalEntryId: null,
    });
    expect((await getWalletTransaction(db, saleLine.id))?.nihoAppCorrection).toBeNull();
  });

  it("resumes after a completed page, including empty pages, without skipping a failed request", async () => {
    const first = await syncNihoAppWallet(db, cash.id, {
      actor,
      feed: {
        readPage: vi
          .fn()
          .mockResolvedValueOnce({
            records: [],
            nextCursor: "after-filtered-records",
            checkpoint: null,
          })
          .mockRejectedValueOnce(new NihoAppSyncError("network")),
      },
      saveEvidence: vi.fn(),
    });
    expect(first.failedCount).toBe(1);
    const link = await db.nihoAppWalletLink.findUniqueOrThrow({ where: { walletId: cash.id } });
    expect(link.cursor).toBe("after-filtered-records");

    const readPage = vi.fn().mockResolvedValue({
      records: [],
      nextCursor: null,
      checkpoint: "new-checkpoint",
    });
    const resumed = await syncNihoAppWallet(db, cash.id, {
      actor,
      feed: { readPage },
      saveEvidence: vi.fn(),
    });
    expect(resumed.error).toBeNull();
    expect(readPage).toHaveBeenCalledWith({ spotId, cursor: "after-filtered-records" });
    const links = await db.nihoAppWalletLink.findMany({ where: { spotId } });
    expect(links.map(({ cursor }) => cursor)).toEqual(["new-checkpoint", "new-checkpoint"]);
  });

  it("enriches only a chosen bank statement and flags later source changes", async () => {
    const bank = await createWallet(db, { name: "架空店 普通預金", kind: "bank" }, { actor });
    const expenseAccount = await db.account.findFirstOrThrow({ where: { name: "消耗品費" } });
    const segment = await db.segment.findFirstOrThrow({ where: { code: "kamakura" } });
    const rule = await createRule(
      db,
      {
        walletId: bank.id,
        match: { nihoAppCategory: "fixture_bank_supplies" },
        action: {
          mode: "register",
          accountId: expenseAccount.id,
          taxCategoryCode: "purchase_10",
          segmentId: segment.id,
        },
      },
      { actor },
    );
    const amount = 4_320n;
    for (const [id, date, signed] of [
      ["fixture-bank-match", "2076-05-07", -amount],
      ["fixture-bank-duplicate", "2076-05-06", -amount],
      ["fixture-bank-too-late", "2076-05-08", -amount],
      ["fixture-bank-inflow", "2076-05-07", amount],
    ] as const) {
      await db.walletTransaction.create({
        data: {
          id,
          externalId: id,
          walletId: bank.id,
          txnDate: toDbDate(date),
          amount: signed,
          descriptionRaw: "振込",
        },
      });
    }
    const source = revision({
      recordId: "fixture_bank_supplies",
      method: "bank_transfer",
      type: "expense",
      amountYen: Number(amount),
      evidence: [proof],
      categoryKey: "fixture_bank_supplies",
      categoryName: "備品",
      taxCategoryCode: "purchase_10",
    });
    const second = { ...source, recordId: "fixture_bank_alt", categoryName: "家賃", evidence: [] };
    expect((await sync([source, second])).outcome.error).toBeNull();
    expect(await sourceLine(source.recordId)).toBeNull();
    const id = "fixture-bank-match";
    const row = await getWalletTransaction(db, id);
    expect(row).toMatchObject({ nihoAppBankMatch: null, nihoAppHint: null, hasDocument: false });
    expect(row?.nihoAppBankCandidates).toHaveLength(2);
    expect(
      (await getWalletTransaction(db, "fixture-bank-too-late"))?.nihoAppBankCandidates,
    ).toEqual([]);
    expect((await getWalletTransaction(db, "fixture-bank-inflow"))?.nihoAppBankCandidates).toEqual(
      [],
    );
    const key = row!.nihoAppBankCandidates!.find((candidate) => candidate.evidenceCount === 1)!.key;
    await setNihoAppBankMatch(db, id, key, { actor });
    await expect(setNihoAppBankMatch(db, "fixture-bank-duplicate", key, { actor })).rejects.toThrow(
      "候補が変わりました",
    );
    expect(await getWalletTransaction(db, id)).toMatchObject({
      nihoAppBankMatch: "matched",
      hasDocument: true,
      suggestion: {
        accountId: expenseAccount.id,
        taxCategoryCode: "purchase_10",
        segmentId: segment.id,
      },
    });
    expect((await applyRuleToPending(db, rule.id, { actor })).registered).toBe(1);
    const posted = await db.walletTransaction.findUniqueOrThrow({ where: { id } });
    expect(posted.journalEntryId).not.toBeNull();
    expect(
      (await sync([revision({ ...source, version: 2, description: "備品の訂正" })])).outcome.error,
    ).toBeNull();
    expect(await getWalletTransaction(db, id)).toMatchObject({ nihoAppBankMatch: "changed" });
    expect(
      (await sync([revision({ recordId: source.recordId, version: 3, kind: "cancelled" })])).outcome
        .error,
    ).toBeNull();
    expect(await getWalletTransaction(db, id)).toMatchObject({
      nihoAppBankMatch: "cancelled",
      amount: -amount,
      status: "registered",
      hasDocument: true,
    });
    expect(
      await db.journalEntry.findUnique({ where: { id: posted.journalEntryId! } }),
    ).toMatchObject({ status: "posted" });
  });

  it("keeps the checkpoint advanced by another run", async () => {
    let advance: (() => void) | undefined;
    let waitForRead: (() => void) | undefined;
    const readStarted = new Promise<void>((resolve) => {
      waitForRead = resolve;
    });
    const finishOldRead = new Promise<void>((resolve) => {
      advance = resolve;
    });
    const stale = syncNihoAppWallet(db, cash.id, {
      actor,
      feed: {
        readPage: async () => {
          waitForRead?.();
          await finishOldRead;
          return { records: [], nextCursor: null, checkpoint: "older-checkpoint" };
        },
      },
      saveEvidence: vi.fn(),
    });
    await readStarted;
    const newer = await syncNihoAppWallet(db, cash.id, {
      actor,
      feed: {
        readPage: () =>
          Promise.resolve({
            records: [],
            nextCursor: null,
            checkpoint: "concurrent-checkpoint",
          }),
      },
      saveEvidence: vi.fn(),
    });
    advance?.();
    expect(newer.error).toBeNull();
    expect((await stale).failedCount).toBe(1);
    const stored = await db.nihoAppWalletLink.findUniqueOrThrow({ where: { walletId: cash.id } });
    expect(stored.cursor).toBe("concurrent-checkpoint");
  });

  it("keeps the checkpoint and records a failed batch when the source is unavailable", async () => {
    const where = { walletId: cash.id };
    const before = await db.nihoAppWalletLink.findUniqueOrThrow({ where });
    const result = await syncNihoAppWallet(db, cash.id, {
      actor,
      feed: {
        readPage: () => Promise.reject(new NihoAppSyncError("auth")),
      },
      saveEvidence: vi.fn(),
    });
    expect(result.failedCount).toBe(1);
    expect(result.error).toContain("認証");
    expect(await db.nihoAppWalletLink.findUniqueOrThrow({ where })).toEqual(before);
    expect(await db.importBatch.findUnique({ where: { id: result.batchId! } })).toMatchObject({
      importer: "niho_app",
      error: result.error,
      failedCount: 1,
    });
  });
});
