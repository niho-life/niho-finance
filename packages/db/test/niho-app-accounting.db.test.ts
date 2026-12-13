import { describe, expect, it } from "vitest";
import {
  applyNihoAppAccountingCorrection,
  createWallet,
  createRule,
  getWalletTransaction,
  resetNihoAppAccountingPosition,
  importNihoAppAccountingPage,
  registerWalletTransaction,
  newId,
  saveNihoAppAccountingWallet,
  settleImportedWalletTransactions,
  startNihoAppAccountingBatch,
  type NihoAppAccountingItem,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = "accounting-test@example.test";
const dateTime = "2026-12-12T16:10:00Z";

const sale: NihoAppAccountingItem = {
  kind: "BILLING_SALE",
  id: "fixture-sale",
  status: "UPSERT",
  number: 1,
  recordedAt: dateTime,
  occurredAt: dateTime,
  categoryKey: "MERCHANDISE",
  categoryName: "商品売上",
  correctsEntryId: null,
  currency: "JPY",
  paymentMethod: "CASH",
  amountYen: 1500,
  stripe: null,
  tax: { treatment: "REDUCED", ratePercent: 8 },
};

describe.skipIf(!hasTestDatabase)("NIHO アプリの会計同期", () => {
  it("applies an explicit category rule only to NIHO imports with confirmed tax", async () => {
    const db = testPrisma();
    const spotId = `fixture-${newId()}`;
    const wallet = await createWallet(db, { name: `現金 ${newId()}`, kind: "cash" }, { actor });
    await saveNihoAppAccountingWallet(db, {
      walletId: wallet.id,
      spotId,
      paymentMethod: "CASH",
      actor,
    });
    const batch = await startNihoAppAccountingBatch(db, wallet.id, actor);
    const account = await db.account.findFirstOrThrow({ where: { code: "4010" } });
    const segment = await db.segment.findFirstOrThrow({ where: { code: "kamakura" } });
    await createRule(
      db,
      {
        name: "アプリから取り込んだ商品売上",
        walletId: wallet.id,
        match: { nihoAppCategoryKey: "MERCHANDISE" },
        action: {
          mode: "register",
          accountId: account.id,
          taxCategoryCode: "sales_8r",
          segmentId: segment.id,
        },
        autoPost: true,
      },
      { actor },
    );
    await importNihoAppAccountingPage({
      db,
      spotId,
      actor,
      batchIds: new Map([[wallet.id, batch.id]]),
      documentIds: new Map(),
      expectedGeneration: 0,
      expectedCheckpoint: null,
      expectedContinuation: null,
      page: {
        items: [
          sale,
          { ...sale, id: "unconfirmed-tax", tax: null },
          { ...sale, id: "different-rate", tax: { treatment: "STANDARD", ratePercent: 10 } },
        ],
        nextCursor: null,
        checkpoint: "initial",
      },
    });
    const pending = await db.walletTransaction.findMany({ where: { walletId: wallet.id } });
    const outcome = await settleImportedWalletTransactions(
      db,
      pending.map(({ id }) => id),
      { actor, nihoAppRulesOnly: true },
    );
    expect(outcome).toMatchObject({
      registered: 1,
      failed: [
        expect.objectContaining({ message: "NIHO アプリで確認した税率とルールの税率が異なります" }),
      ],
    });
    const rows = await db.walletTransaction.findMany({ where: { walletId: wallet.id } });
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nihoAppCategoryKey: "MERCHANDISE", status: "registered" }),
        expect.objectContaining({ nihoAppCategoryKey: "MERCHANDISE", status: "pending" }),
        expect.objectContaining({ nihoAppCategoryKey: null, status: "pending" }),
      ]),
    );
  });

  it("resets the cursor without deleting imports and rejects a response held by the previous sync", async () => {
    const db = testPrisma();
    const spotId = `fixture-${newId()}`;
    const wallet = await createWallet(db, { name: `現金 ${newId()}`, kind: "cash" }, { actor });
    await saveNihoAppAccountingWallet(db, {
      walletId: wallet.id,
      spotId,
      paymentMethod: "CASH",
      actor,
    });
    const batch = await startNihoAppAccountingBatch(db, wallet.id, actor);
    const page = { items: [sale], nextCursor: null, checkpoint: "initial" };
    const options = {
      db,
      spotId,
      actor,
      batchIds: new Map([[wallet.id, batch.id]]),
      documentIds: new Map(),
      expectedCheckpoint: null,
      expectedContinuation: null,
      page,
    };
    await importNihoAppAccountingPage({ ...options, expectedGeneration: 0 });
    await resetNihoAppAccountingPosition(db, { walletId: wallet.id, actor });
    expect(await db.nihoAppAccountingSpot.findUnique({ where: { spotId } })).toMatchObject({
      checkpoint: null,
      continuation: null,
      syncGeneration: 1,
    });
    await expect(
      importNihoAppAccountingPage({ ...options, expectedGeneration: 0 }),
    ).rejects.toThrow("別の同期");
    expect(await importNihoAppAccountingPage({ ...options, expectedGeneration: 1 })).toMatchObject({
      duplicateCount: 1,
    });
    expect(await db.walletTransaction.count({ where: { walletId: wallet.id } })).toBe(1);
  });

  it("resumes a page sequence, keeps one mutable pending row, and records a cancellation", async () => {
    const db = testPrisma();
    const spotId = `fixture-${newId()}`;
    const wallet = await createWallet(db, { name: `現金 ${newId()}`, kind: "cash" }, { actor });
    await saveNihoAppAccountingWallet(db, {
      walletId: wallet.id,
      spotId,
      paymentMethod: "CASH",
      actor,
    });
    const batch = await startNihoAppAccountingBatch(db, wallet.id, actor);
    const options = {
      db,
      spotId,
      actor,
      batchIds: new Map([[wallet.id, batch.id]]),
      documentIds: new Map(),
    };
    await importNihoAppAccountingPage({
      ...options,
      expectedGeneration: 0,
      expectedCheckpoint: null,
      expectedContinuation: null,
      page: { items: [sale], nextCursor: "page-2", checkpoint: null },
    });
    expect(await db.nihoAppAccountingSpot.findUnique({ where: { spotId } })).toMatchObject({
      checkpoint: null,
      continuation: "page-2",
    });
    const corrected = { ...sale, number: 2, amountYen: 2000 };
    const result = await importNihoAppAccountingPage({
      ...options,
      expectedGeneration: 0,
      expectedCheckpoint: null,
      expectedContinuation: "page-2",
      page: { items: [sale, corrected], nextCursor: null, checkpoint: "checked-2" },
    });
    expect(result).toMatchObject({ importedCount: 1, duplicateCount: 1 });
    const rows = await db.walletTransaction.findMany({ where: { walletId: wallet.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "pending",
      amount: 2000n,
      txnDate: new Date("2026-12-13"),
    });

    await importNihoAppAccountingPage({
      ...options,
      expectedGeneration: 0,
      expectedCheckpoint: "checked-2",
      expectedContinuation: null,
      page: {
        items: [
          {
            kind: "BILLING_SALE",
            id: sale.id,
            number: 3,
            status: "CANCELED",
            recordedAt: dateTime,
          },
        ],
        nextCursor: null,
        checkpoint: "checked-3",
      },
    });
    expect(await db.walletTransaction.findUnique({ where: { id: rows[0]!.id } })).toMatchObject({
      status: "ignored",
    });
  });

  it("keeps a posted journal intact and exposes its latest replacement amount", async () => {
    const db = testPrisma();
    const spotId = `fixture-${newId()}`;
    const wallet = await createWallet(db, { name: `現金 ${newId()}`, kind: "cash" }, { actor });
    await saveNihoAppAccountingWallet(db, {
      walletId: wallet.id,
      spotId,
      paymentMethod: "CASH",
      actor,
    });
    const batch = await startNihoAppAccountingBatch(db, wallet.id, actor);
    const options = {
      db,
      spotId,
      actor,
      batchIds: new Map([[wallet.id, batch.id]]),
      documentIds: new Map(),
    };
    await importNihoAppAccountingPage({
      ...options,
      expectedGeneration: 0,
      expectedCheckpoint: null,
      expectedContinuation: null,
      page: { items: [sale], nextCursor: null, checkpoint: "checked-1" },
    });
    const line = await db.walletTransaction.findFirstOrThrow({ where: { walletId: wallet.id } });
    const account = await db.account.findFirstOrThrow({ where: { code: "4010" } });
    const segment = await db.segment.findFirstOrThrow({ where: { code: "kamakura" } });
    const { entry } = await registerWalletTransaction(
      db,
      line.id,
      {
        description: "",
        partnerId: "",
        lines: [
          {
            accountId: account.id,
            amount: "",
            taxCategoryCode: "sales_10",
            segmentId: segment.id,
            partnerId: "",
            description: "",
          },
        ],
      },
      { actor },
    );
    const corrected = await importNihoAppAccountingPage({
      ...options,
      expectedGeneration: 0,
      expectedCheckpoint: "checked-1",
      expectedContinuation: null,
      page: {
        items: [{ ...sale, amountYen: 2500, number: 2 }],
        nextCursor: null,
        checkpoint: "checked-2",
      },
    });
    expect(corrected.correctionCount).toBe(1);
    expect(await getWalletTransaction(db, line.id)).toMatchObject({
      entry: { id: entry.id },
      amount: 1500n,
      status: "registered",
      nihoAppCorrection: { status: "replacement", amountYen: 2500 },
    });
    const correction = { id: line.id, reason: "入金額を訂正", actor };
    await expect(
      applyNihoAppAccountingCorrection(db, { ...correction, expectedRevision: 1 }),
    ).rejects.toThrow("新しい訂正");
    const applied = await applyNihoAppAccountingCorrection(db, {
      ...correction,
      expectedRevision: 2,
    });
    expect(applied.reversal).not.toBeNull();
    expect(await db.journalEntry.count({ where: { reversalOfId: entry.id } })).toBe(1);
    expect(await getWalletTransaction(db, line.id)).toMatchObject({
      entry: null,
      amount: 2500n,
      status: "pending",
    });
    await expect(
      applyNihoAppAccountingCorrection(db, { ...correction, expectedRevision: 2 }),
    ).rejects.toThrow("処理済み");
    expect(await db.journalEntry.count({ where: { reversalOfId: entry.id } })).toBe(1);
  });

  it("keeps the original Stripe amount when linking the NIHO category and tax", async () => {
    const db = testPrisma();
    const spotId = `fixture-${newId()}`;
    const wallet = await createWallet(db, { name: `Stripe ${newId()}`, kind: "stripe" }, { actor });
    await db.stripeAccountLink.create({
      data: {
        id: newId(),
        walletId: wallet.id,
        stripeAccountId: "acct_fixture",
        secretName: "FIXTURE",
      },
    });
    await saveNihoAppAccountingWallet(db, {
      walletId: wallet.id,
      spotId,
      paymentMethod: "STRIPE",
      actor,
    });
    const batch = await startNihoAppAccountingBatch(db, wallet.id, actor);
    const line = await db.walletTransaction.create({
      data: {
        id: newId(),
        walletId: wallet.id,
        externalId: "txn_fixture",
        amount: 3100n,
        txnDate: new Date("2026-12-13"),
        descriptionRaw: "Stripe 決済",
        raw: { source: "ch_fixture" },
      },
    });
    const stripeSale = {
      ...sale,
      paymentMethod: "STRIPE",
      amountYen: null,
      stripe: { chargeId: "ch_fixture", paymentIntentId: null, refundId: null },
    };
    const result = await importNihoAppAccountingPage({
      db,
      spotId,
      actor,
      batchIds: new Map([[wallet.id, batch.id]]),
      documentIds: new Map(),
      expectedGeneration: 0,
      expectedCheckpoint: null,
      expectedContinuation: null,
      page: {
        items: [
          stripeSale,
          {
            ...stripeSale,
            id: "fixture-second-item",
            tax: { treatment: "STANDARD" as const, ratePercent: 10 },
          },
        ],
        nextCursor: null,
        checkpoint: "checked-stripe",
      },
    });
    expect(result.unmatchedStripeCount).toBe(0);
    expect(await db.walletTransaction.count({ where: { walletId: wallet.id } })).toBe(1);
    const stripeStatement = await db.walletTransaction.findUniqueOrThrow({
      where: { id: line.id },
    });
    expect(stripeStatement.amount).toBe(3100n);
    expect(stripeStatement.nihoAppCategoryKey).toBeNull();
    const raw = stripeStatement.raw;
    const hints =
      raw && typeof raw === "object" && !Array.isArray(raw) ? raw.nihoAppAccounting : null;
    expect(hints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tax: { treatment: "REDUCED", ratePercent: 8 } }),
        expect.objectContaining({ tax: { treatment: "STANDARD", ratePercent: 10 } }),
      ]),
    );
    const importAgain = (
      page: Parameters<typeof importNihoAppAccountingPage>[0]["page"],
      checkpoint: string,
    ) =>
      importNihoAppAccountingPage({
        db,
        spotId,
        actor,
        batchIds: new Map([[wallet.id, batch.id]]),
        documentIds: new Map(),
        expectedGeneration: 0,
        expectedCheckpoint: checkpoint,
        expectedContinuation: null,
        page,
      });
    const delayed = {
      ...stripeSale,
      id: "fixture-intent-only",
      stripe: { chargeId: null, paymentIntentId: "pi_fixtureLater", refundId: null },
    };
    expect(
      await importAgain(
        {
          items: [delayed],
          nextCursor: null,
          checkpoint: "checked-delay",
        },
        "checked-stripe",
      ),
    ).toMatchObject({ unmatchedStripeCount: 1 });
    await db.walletTransaction.update({
      where: { id: line.id },
      data: { raw: { source: "ch_fixture", sourcePaymentIntentId: "pi_fixtureLater" } },
    });
    await importAgain(
      { items: [], nextCursor: null, checkpoint: "checked-linked" },
      "checked-delay",
    );
    expect(
      await db.nihoAppAccountingRecord.findFirst({
        where: { spotId, sourceId: delayed.id },
      }),
    ).toMatchObject({ walletTransactionId: line.id });
  });
});
