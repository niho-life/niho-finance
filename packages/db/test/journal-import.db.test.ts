// Requires features: books
import { buildSubsidiaryLedger } from "@niho-finance/reports";
import type { CalendarDate } from "@niho-finance/ledger";
import {
  cancelCarriedTrade,
  cancelImportBatch,
  registerCarriedTrades,
  loadFirstMonthGuide,
  loadHandover,
  skipHandoverStep,
  unskipHandoverStep,
  previewCarriedTrades,
  loadCarriedTrades,
  postOpeningBalance,
  loadOpeningBalance,
  loadAgingReport,
  loadReportSource,
  loadDepositReview,
  loadActionCenter,
  loadCashflowInputs,
  loadTransferOptions,
  loadOutgoingMatches,
  listSales,
  listManualOpenTrades,
  getManualOpenTrade,
  postManualTradeSettlement,
  reconcileIncomingDeposit,
  cancelIncomingDeposit,
  getSaleReceiptCandidate,
  type CarriedTradeInput,
} from "../src";
import { describe, expect, it, vi } from "vitest";
import {
  bootstrapStandardData,
  correctJournalEntry,
  exportBackupSnapshot,
  ignoreWalletTransaction,
  reopenWalletTransaction,
  saveNihoAppWalletLink,
  restoreBackupSnapshot,
  importCsv,
  loadTrialBalance,
  previewCsvImport,
  previewJournalImport,
  registerJournalImport,
  syncStripeWallet,
  voidJournalImport,
  type JournalImportInput,
} from "../src";
import { createPrismaClient } from "../src/client";
import { toDbDate } from "../src/dates";
import { describeDatabaseUrl } from "../src/env";
import { postJournalEntry, voidJournalEntry } from "../src/journal";
import { correctOpeningBalance } from "../src/opening-balance";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { balanceTransaction, FakeBalanceTransactionSource, jst } from "./support/stripe-source";
import type { PrismaClient } from "../src/prisma";
import { fixture, freeeFixture, header, throughDate } from "./support/journal-import";
const actor = { actor: "tester@example.com" };
/** Restores into an empty migrated database, as in the backup restore test. */
async function restored(
  db: PrismaClient,
  snapshot: Awaited<ReturnType<typeof exportBackupSnapshot>>,
  check: (target: PrismaClient) => Promise<void>,
) {
  const url = new URL(process.env.DATABASE_URL!);
  const base = describeDatabaseUrl(url.toString()).database;
  const name = base + "_journal_restore";
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error("invalid test database");
  await db.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${base}_journal_template"`);
  url.pathname = "/" + name;
  const target = createPrismaClient({ databaseUrl: url.toString() });
  try {
    await restoreBackupSnapshot(target, snapshot);
    await check(target);
  } finally {
    await target.$disconnect();
    await db.$executeRawUnsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
  }
}
async function book(
  exclusive: boolean,
  check: (db: PrismaClient, other: PrismaClient) => Promise<void>,
) {
  const admin = testPrisma();
  const url = new URL(process.env.DATABASE_URL!);
  const base = describeDatabaseUrl(url.toString()).database;
  const name = base + "_journal_case";
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error("invalid test database");
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${base}_journal_template"`);
  url.pathname = "/" + name;
  const db = createPrismaClient({ databaseUrl: url.toString() });
  const other = createPrismaClient({ databaseUrl: url.toString() });
  try {
    await db.company.create({
      data: {
        id: "fictional",
        name: "架空商事",
        foundedOn: toDbDate("2019-04-01"),
        fiscalYearStartMonth: 4,
      },
    });
    await db.fiscalYear.create({
      data: {
        id: "year8",
        companyId: "fictional",
        no: 8,
        startDate: toDbDate("2026-04-01"),
        endDate: toDbDate("2027-03-31"),
        consumptionTax: "general",
        accountingMethod: exclusive ? "tax_exclusive" : "tax_inclusive",
      },
    });
    await bootstrapStandardData(db, actor);
    await check(db, other);
  } finally {
    vi.unstubAllEnvs();
    await Promise.all([db.$disconnect(), other.$disconnect()]);
    await admin.$executeRawUnsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
  }
}
async function prepare(db: PrismaClient, input: JournalImportInput) {
  const preview = await previewJournalImport(db, input);
  expect(preview.reasons).toEqual([]);
  return { ...input, basis: preview.basis };
}
async function balances(db: PrismaClient) {
  return Object.fromEntries(
    (await loadTrialBalance(db, "year8")).rows
      .filter((r) => r.balance !== 0n)
      .map((r) => [r.code, r.balance]),
  );
}
describe.skipIf(!hasTestDatabase)("仕訳の引き継ぎ", () => {
  it.each([false, true])("第8期の40本を照合して登録・取消・再登録する 税抜 %s", async (exclusive) =>
    book(exclusive, async (db, other) => {
      await db.company.update({ where: { id: "fictional" }, data: { externalApiEnabled: true } });
      await db.integration.create({
        data: {
          id: "reader",
          name: "架空の連携先",
          scopes: ["entries:read"],
          createdBy: actor.actor,
        },
      });
      const input = fixture(exclusive);
      const preview = await previewJournalImport(db, input);
      expect(preview.reconciliation.matched).toBe(true);
      expect(preview.entryCount).toBe(40);
      expect(await db.journalEntry.count()).toBe(0);
      const attempts = await Promise.allSettled([
        registerJournalImport(db, { ...input, basis: preview.basis }, actor),
        registerJournalImport(other, { ...input, basis: preview.basis }, actor),
      ]);
      expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
      const current = await db.journalImport.findFirstOrThrow();
      expect(current.reconciliation).toMatchObject({ matched: true });
      expect(JSON.stringify(current.reconciliation)).toContain('"opening":"100000"');
      expect(await db.journalImportItem.count()).toBe(40);
      expect(await balances(db)).toEqual({
        "1000": 56040n,
        "3000": 100000n,
        "5330": exclusive ? 40040n : 43960n,
        ...(exclusive ? { "1400": 3920n } : {}),
      });
      const entries = await db.journalEntry.findMany({
        where: { sourceKind: "import" },
        orderBy: { no: "asc" },
        include: { lines: true },
      });
      expect(entries.map((e) => e.no)).toEqual(Array.from({ length: 40 }, (_, i) => i + 2));
      expect(entries.at(-1)?.kind).toBe("adjusting");
      const posted = await db.changeEvent.findMany({ where: { name: "entry.posted" } });
      const opening = await db.journalEntry.findFirstOrThrow({ where: { kind: "opening" } });
      expect(posted.map((row) => row.entityId).sort()).toEqual(
        [opening.id, ...entries.map((row) => row.id)].sort(),
      );
      expect((await previewJournalImport(db, input)).reasons.join()).toContain("引き継ぎ済み");
      const another = { ...input, file: { ...input.file, bytes: String(input.file.bytes) + "\n" } };
      await expect(
        registerJournalImport(
          db,
          { ...another, basis: (await previewJournalImport(db, another)).basis },
          actor,
        ),
      ).rejects.toThrow("すでに");
      await voidJournalImport(db, { id: current.id, reason: "再確認" }, actor);
      const reversals = await db.journalEntry.findMany({ where: { kind: "reversal" } });
      const voids = await db.changeEvent.findMany({ where: { name: "entry.voided" } });
      expect(voids).toHaveLength(40);
      expect(await db.changeEvent.count()).toBe(81);
      for (const reversal of reversals)
        expect(voids).toContainEqual(
          expect.objectContaining({ entityId: reversal.reversalOfId, relatedId: reversal.id }),
        );
      expect(await balances(db)).toEqual({ "1000": 100000n, "3000": 100000n });
      const second = await registerJournalImport(db, await prepare(db, input), actor);
      expect(second.id).not.toBe(current.id);
      await db.fiscalYear.update({
        where: { id: "year8" },
        data: { lockedThrough: toDbDate("2026-05-31") },
      });
      await expect(
        voidJournalImport(db, { id: second.id, reason: "再確認" }, actor),
      ).rejects.toThrow("締めた月");
      await db.fiscalYear.update({ where: { id: "year8" }, data: { lockedThrough: null } });
      const original = await db.journalEntry.findFirstOrThrow({
        where: { sourceKind: "import", status: "posted", kind: "normal" },
        include: { lines: true },
      });
      await correctJournalEntry(
        db,
        original.id,
        {
          reason: "摘要訂正",
          replacement: {
            kind: "normal",
            entryDate: "2026-05-01",
            description: "訂正した備品",
            lines: original.lines.map((line) => ({ ...line, amount: line.amount.toString() })),
          },
        },
        actor,
      );
      await expect(
        voidJournalImport(db, { id: second.id, reason: "再確認" }, actor),
      ).rejects.toThrow("取消済み");
      expect(
        await db.journalEntry.count({
          where: { status: "posted", sourceKind: "import", kind: { in: ["normal", "adjusting"] } },
        }),
      ).toBe(39);
    }),
  );
  it("誤りがあれば科目も開始残高も残さない", async () =>
    book(false, async (db) => {
      const input = fixture(false);
      const broken: JournalImportInput = {
        ...input,
        createAccounts: [{ account: "架空費", code: "5899", kind: "expense", group: "sga" }],
        file: {
          ...input.file,
          bytes:
            String(input.file.bytes).replace("消耗品費", "架空費") +
            "\n2026/05/03,,現金,1,,,資本金,2,誤り,",
        },
      };
      await expect(
        registerJournalImport(
          db,
          { ...broken, basis: (await previewJournalImport(db, broken)).basis },
          actor,
        ),
      ).rejects.toThrow("読めない行");
      expect(await db.account.count({ where: { code: "5899" } })).toBe(0);
      expect(await db.journalEntry.count()).toBe(0);
      const invalid = {
        ...broken,
        file: { ...input.file, bytes: String(input.file.bytes).replace("消耗品費", "架空費") },
        differenceReason: "照合差額",
      };
      const prepared = await prepare(db, invalid);
      // Fail after the account and opening have been posted.
      await db.$executeRaw`CREATE FUNCTION fail_import() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture'; END $$`;
      await db.$executeRaw`CREATE TRIGGER fail_import BEFORE INSERT ON journal_import_item FOR EACH ROW EXECUTE FUNCTION fail_import()`;
      await expect(registerJournalImport(db, prepared, actor)).rejects.toThrow("fixture");
      expect(await db.account.count({ where: { code: "5899" } })).toBe(0);
      expect(await db.journalEntry.count()).toBe(0);
      expect(await db.journalImport.count()).toBe(0);
    }));
  it("取り消した取込の明細を切替日の判定から除く", () =>
    book(false, async (db) => {
      const account = await db.account.findUniqueOrThrow({ where: { code: "1100" } });
      await db.wallet.create({
        data: { id: "bank", kind: "bank", name: "架空口座", accountId: account.id },
      });
      await db.importBatch.create({
        data: { id: "batch", walletId: "bank", source: "csv", executedBy: actor.actor },
      });
      await db.walletTransaction.create({
        data: {
          id: "line",
          walletId: "bank",
          externalId: "line",
          amount: 100n,
          txnDate: toDbDate(throughDate),
          descriptionRaw: "引き継ぎ前",
          importBatchId: "batch",
        },
      });
      await cancelImportBatch(db, "batch", "", actor);
      expect((await previewJournalImport(db, fixture(false))).reasons).toEqual([]);
    }));

  it("引き継ぎと明細を復元して取消できる", async () => {
    let snapshot: Awaited<ReturnType<typeof exportBackupSnapshot>> | undefined;
    await book(false, async (db) => {
      const account = await db.account.findUniqueOrThrow({ where: { code: "1100" } });
      await db.wallet.create({
        data: { id: "bank", kind: "bank", name: "架空口座", accountId: account.id },
      });
      const line = { id: "line", walletId: "bank", externalId: "line", amount: 100n };
      await db.walletTransaction.create({
        data: { ...line, txnDate: toDbDate(throughDate), descriptionRaw: "引き継ぎ前" },
      });
      expect((await previewJournalImport(db, fixture(false))).reasons).toEqual([
        "切替日までの口座の明細が 1 件あります。無視にしてから登録してください",
      ]);
      await ignoreWalletTransaction(db, line.id, {}, actor);
      await registerJournalImport(db, await prepare(db, fixture(false)), actor);
      await expect(reopenWalletTransaction(db, line.id, {}, actor)).rejects.toThrow(
        "仕訳を引き継いだ期間",
      );
      await expect(
        db.walletTransaction.update({ where: { id: line.id }, data: { status: "pending" } }),
      ).rejects.toThrow();
      snapshot = await exportBackupSnapshot(db);
    });
    await book(false, async (db) => {
      if (!snapshot) throw new Error("missing snapshot");
      await restored(db, snapshot, async (target) => {
        const current = await target.journalImport.findFirstOrThrow();
        expect(await target.journalImportItem.count()).toBe(40);
        expect(await target.walletTransaction.count({ where: { status: "ignored" } })).toBe(1);
        await voidJournalImport(target, { id: current.id, reason: "復元確認" }, actor);
        expect(await balances(target)).toEqual({ "1000": 100000n, "3000": 100000n });
      });
    });
  });
  it("照合後の変更を検出する", async () =>
    book(false, async (db) => {
      const input = fixture(false);
      const check = async (change: () => Promise<unknown>) => {
        const prepared = await prepare(db, input);
        await change();
        await expect(registerJournalImport(db, prepared, actor)).rejects.toThrow(
          "帳簿が変わりました",
        );
      };
      const account = await db.account.findUniqueOrThrow({ where: { code: "5330" } });
      await check(() =>
        db.account.update({ where: { id: account.id }, data: { isActive: false } }),
      );
      await db.account.update({ where: { id: account.id }, data: { isActive: true } });
      await check(() =>
        db.fiscalYear.update({
          where: { id: "year8" },
          data: { lockedThrough: toDbDate("2026-04-30") },
        }),
      );
      await db.fiscalYear.update({ where: { id: "year8" }, data: { lockedThrough: null } });
      await check(() =>
        db.fiscalYear.update({
          where: { id: "year8" },
          data: { accountingMethod: "tax_exclusive" },
        }),
      );
      await db.fiscalYear.update({
        where: { id: "year8" },
        data: { accountingMethod: "tax_inclusive" },
      });
      const current = await registerJournalImport(db, await prepare(db, input), actor);
      await voidJournalImport(db, { id: current.id, reason: "再確認" }, actor);
      const opening = await db.journalEntry.findFirstOrThrow({
        where: { kind: "opening" },
        include: { lines: true },
      });
      await check(() =>
        correctOpeningBalance(
          db,
          opening.lines.map((line) => ({ ...line, amount: line.amount + 1n })),
          { ...actor, entryId: opening.id, reason: "訂正" },
        ),
      );
    }));

  it("設立の期の開始仕訳と、NIHOアプリとの接続があると登録できない", async () =>
    book(false, async (db) => {
      await db.fiscalYear.update({ where: { id: "year8" }, data: { no: 1 } });
      await db.company.updateMany({ data: { foundedOn: toDbDate("2026-04-01") } });
      const [cash, capital] = await Promise.all(
        ["1000", "3000"].map((code) => db.account.findUniqueOrThrow({ where: { code } })),
      );
      const segment = await db.segment.findFirstOrThrow();
      const line = { amount: 100000n, taxCategoryCode: "na", taxAmount: 0n, segmentId: segment.id };
      const entry = await postJournalEntry(
        db,
        {
          entryDate: "2026-04-01",
          description: "資本金の払込",
          kind: "opening",
          sourceKind: "system",
          lines: [
            { ...line, side: "debit", accountId: cash!.id },
            { ...line, side: "credit", accountId: capital!.id },
          ],
        },
        actor,
      );
      expect((await previewJournalImport(db, fixture(false))).reasons).toEqual(
        expect.arrayContaining([
          "この期間には、すでに 1 件の仕訳があります。取り消してから登録してください",
          "設立の期には期首残高を登録できません",
        ]),
      );
      await voidJournalEntry(db, entry.id, { ...actor, reason: "引き継ぎのため" });
      expect((await previewJournalImport(db, fixture(false))).reasons.join()).not.toContain(
        "すでに",
      );
      const wallet = await db.wallet.create({
        data: { id: "till", kind: "cash", name: "架空現金", accountId: cash!.id },
      });
      await saveNihoAppWalletLink(db, { walletId: wallet.id, spotId: "fictional-spot" }, actor);
      expect((await previewJournalImport(db, fixture(false))).reasons.join()).toContain(
        "NIHO アプリと接続した口座",
      );
    }));
  it.each([false, true])(
    "freee のファイルから、取引先も作って登録する 税抜 %s",
    async (exclusive) =>
      book(exclusive, async (db) => {
        const input = { ...freeeFixture(exclusive), createPartners: ["架空工房", "架空商会"] };
        await registerJournalImport(db, await prepare(db, input), actor);
        expect(await db.partner.findMany({ select: { name: true, kind: true } })).toEqual(
          expect.arrayContaining([
            { name: "架空工房", kind: "both" },
            { name: "架空商会", kind: "both" },
          ]),
        );
        expect(await db.auditLog.count({ where: { action: "partner.create" } })).toBe(2);
        const entries = await db.journalEntry.findMany({
          where: { sourceKind: "import" },
          orderBy: { no: "asc" },
          include: { lines: { include: { partner: true }, orderBy: { lineNo: "asc" } } },
        });
        expect(entries.map((entry) => [entry.description, entry.kind])).toEqual([
          ["4月分の制作", "normal"],
          ["架空商会", "normal"],
          ["通信費 / 現金", "normal"],
          ["値引", "adjusting"],
        ]);
        expect(entries[0]!.lines[0]!.partner?.name).toBe("架空工房");
        expect(await balances(db)).toMatchObject({ "1000": 45620n, "1200": 9900n, "3000": 50000n });
        // The same names again: the partners are there already.
        const again = await previewJournalImport(db, freeeFixture(exclusive));
        expect(again.missing).toEqual([]);
        await expect(
          previewJournalImport(db, { ...input, createPartners: ["架空工房"] }),
        ).rejects.toThrow("すでにあります");
      }),
  );
  it("NIHOアプリとの接続と引き継ぎを同時に行っても、片方だけが成功する", async () =>
    book(false, async (db, other) => {
      const cash = await db.account.findUniqueOrThrow({ where: { code: "1000" } });
      const wallet = await db.wallet.create({
        data: { id: "till", kind: "cash", name: "架空現金", accountId: cash.id },
      });
      const input = fixture(false);
      const { basis } = await previewJournalImport(db, input);
      const attempts = await Promise.allSettled([
        registerJournalImport(db, { ...input, basis }, actor),
        saveNihoAppWalletLink(other, { walletId: wallet.id, spotId: "fictional-spot" }, actor),
      ]);
      expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
      expect((await db.journalImport.count()) + (await db.nihoAppWalletLink.count())).toBe(1);
    }));
  it("同じ旧科目の補助科目を別の科目に分けられない", async () =>
    book(false, async (db) => {
      const input = fixture(false);
      const other = await db.account.findUniqueOrThrow({ where: { code: "5330" } });
      await expect(
        previewJournalImport(db, {
          ...input,
          createAccounts: [{ account: "消耗品費", code: "5899", kind: "expense", group: "sga" }],
          createSubAccounts: [{ account: "消耗品費", subAccount: "B", accountId: other.id }],
        }),
      ).rejects.toThrow("同じ勘定科目に対応させてください");
    }));
  it("CSVと同期は翌日の明細だけを保存する", async () =>
    book(false, async (db) => {
      await registerJournalImport(db, await prepare(db, fixture(false)), actor);
      const account = await db.account.findUniqueOrThrow({ where: { code: "1100" } });
      await db.wallet.create({
        data: { id: "bank", kind: "bank", name: "架空口座", accountId: account.id },
      });
      const bytes = new TextEncoder().encode(
        "日付,内容,出金金額(円),入金金額(円),残高(円),メモ\n2026/07/01,翌日,,100,200,\n2026/06/30,切替日,,100,100,",
      );
      const csv = { walletId: "bank", fileName: "明細.csv", bytes, rememberFormat: false };
      expect(await previewCsvImport(db, csv)).toMatchObject({ carriedCount: 1, rowCount: 1 });
      expect(await importCsv(db, csv, actor)).toMatchObject({
        carriedCount: 1,
        importedCount: 1,
        failedCount: 0,
      });
      await db.wallet.create({
        data: { id: "stripe", kind: "stripe", name: "架空決済", accountId: account.id },
      });
      const secretName = "NIHO_FINANCE_STRIPE_FIXTURE";
      vi.stubEnv(secretName, "fictional");
      await db.stripeAccountLink.create({
        data: { id: "link", walletId: "stripe", stripeAccountId: "fictional", secretName },
      });
      const source = new FakeBalanceTransactionSource(
        ["2026-07-01", "2026-06-30"].map((day, i) =>
          balanceTransaction({ id: "item" + i, created: jst(day + "T10:00"), amount: 100 }),
        ),
      );
      expect(
        await syncStripeWallet(db, { walletId: "stripe" }, { ...actor, source }),
      ).toMatchObject({ carriedCount: 1, importedCount: 1, failedCount: 0 });
      expect(await db.walletTransaction.count({ where: { txnDate: toDbDate("2026-07-01") } })).toBe(
        2,
      );
      await expect(
        db.walletTransaction.updateMany({ data: { txnDate: toDbDate(throughDate) } }),
      ).rejects.toThrow();
    }));
  it("一括と個別の登録・取消で仕訳と監査の形が一致する", async () => {
    async function run(batch: boolean) {
      let result: unknown;
      await book(false, async (db) => {
        if (batch) {
          const input: JournalImportInput = {
            file: {
              fileName: "仕訳.csv",
              bytes: header + "\n2026/05/01,,消耗品費,1100,課対仕入10%,100,現金,1100,備品,",
            },
            throughDate,
            differenceReason: "試算表なし",
          };
          const current = await registerJournalImport(db, await prepare(db, input), actor);
          await voidJournalImport(db, { id: current.id, reason: "取消" }, actor);
        } else {
          const account = async (code: string) =>
            (await db.account.findUniqueOrThrow({ where: { code } })).id;
          const segmentId = (await db.segment.findUniqueOrThrow({ where: { code: "corporate" } }))
            .id;
          const entry = await postJournalEntry(
            db,
            {
              entryDate: "2026-05-01",
              sourceKind: "import",
              sourceId: "item",
              kind: "normal",
              description: "備品",
              lines: [
                {
                  accountId: await account("5330"),
                  side: "debit",
                  amount: 1100n,
                  taxCategoryCode: "purchase_10",
                  taxAmount: 100n,
                  segmentId,
                },
                {
                  accountId: await account("1000"),
                  side: "credit",
                  amount: 1100n,
                  taxCategoryCode: "na",
                  taxAmount: 0n,
                  segmentId,
                },
              ],
            },
            actor,
          );
          await voidJournalEntry(db, entry.id, { ...actor, reason: "取消" });
        }
        const logs = await db.auditLog.findMany({
          where: { entity: "journal_entry" },
          orderBy: { id: "asc" },
          select: { action: true, reason: true, before: true, after: true },
        });
        const entries = await db.journalEntry.findMany({
          orderBy: { no: "asc" },
          include: { lines: { orderBy: { lineNo: "asc" } } },
        });
        result = JSON.parse(
          JSON.stringify({ logs, entries }, (key, value: unknown): unknown => {
            if (
              [
                "id",
                "accountId",
                "sourceId",
                "journalEntryId",
                "reversalOfId",
                "reversalEntryId",
                "segmentId",
                "createdAt",
                "postedAt",
                "voidedAt",
              ].includes(key) &&
              value !== null
            )
              return "value";
            return typeof value === "bigint" ? value.toString() : value;
          }),
        ) as unknown;
      });
      return result;
    }
    expect(await run(true)).toEqual(await run(false));
  });
  it(
    "3,000本・9,000行の所要時間",
    async () =>
      book(false, async (db) => {
        const input: JournalImportInput = {
          throughDate,
          differenceReason: "試算表なし",
          file: {
            fileName: "仕訳.csv",
            bytes: [
              header,
              ...Array.from(
                { length: 3000 },
                (_, i) =>
                  `2026/05/01,${i + 1},消耗品費,100,,,現金,200,備品,\n2026/05/01,${i + 1},消耗品費,100,,,,,備品,`,
              ),
            ].join("\n"),
          },
        };
        const prepared = await prepare(db, input);
        const start = performance.now();
        const current = await registerJournalImport(db, prepared, actor);
        const registered = performance.now();
        expect(await db.journalLine.count()).toBe(9000);
        await voidJournalImport(db, { id: current.id, reason: "計測" }, actor);
        console.info(
          `3,000本 登録 ${registered - start} ms 取消 ${performance.now() - registered} ms`,
        );
        expect(await db.journalLine.count()).toBe(18000);
      }),
    120000,
  );
});
describe.skipIf(!hasTestDatabase)("未決済取引の引き継ぎ", () => {
  const today = "2026-07-01";
  async function account(db: PrismaClient, code: string) {
    return (await db.account.findUniqueOrThrow({ where: { code } })).id;
  }
  async function setup(db: PrismaClient) {
    const [receivable, payable, unpaid, capital, bank] = await Promise.all(
      ["1200", "2000", "2100", "資本金", "1000"].map(async (code) =>
        code === "資本金"
          ? (await db.account.findFirstOrThrow({ where: { name: code } })).id
          : account(db, code),
      ),
    );
    const wallet = await db.wallet.create({
      data: { id: "bank", kind: "bank", name: "架空口座", accountId: bank! },
    });
    const opening = await postOpeningBalance(
      db,
      [
        { accountId: receivable!, side: "debit", amount: 10000n },
        { accountId: payable!, side: "credit", amount: 2000n },
        { accountId: unpaid!, side: "credit", amount: 1000n },
        { accountId: capital!, side: "credit", amount: 7000n },
      ],
      { ...actor, no: 8, startDate: "2026-04-01" },
    );
    return { opening, wallet, receivable: receivable!, payable: payable!, unpaid: unpaid! };
  }
  function row(accountId: string, overrides: Partial<CarriedTradeInput> = {}): CarriedTradeInput {
    return {
      direction: "receivable",
      partnerName: "架空商店",
      accountId,
      occurredOn: "2026-03-02",
      dueDate: "2026-03-31",
      title: "制作",
      sourceNumber: "請求甲",
      amount: 6000n,
      ...overrides,
    };
  }
  async function checkAging(db: PrismaClient, asOf: CalendarDate) {
    const source = await loadReportSource(db);
    const trial = await loadTrialBalance(db, "year8", { asOf });
    const reports = await Promise.all(
      (["receivable", "payable"] as const).map((side) => loadAgingReport(db, source, side, asOf)),
    );
    for (const report of reports) {
      for (const a of report.accounts) {
        const sum = report.rows.reduce(
          (total, group) =>
            total +
            [...group.items, ...group.unresolved]
              .filter((r) => r.accountId === a.id)
              .reduce((s, r) => s + r.amount, 0n),
          0n,
        );
        expect(sum).toBe(trial.rows.find((r) => r.code === a.code)?.balance ?? 0n);
      }
    }
    return reports[0]!;
  }
  it.each([true, false])("取引先別の開始残高 %s と入金、補助元帳、年齢表", (splitOpening) =>
    book(false, async (db) => {
      const { receivable, wallet } = await setup(db);
      const [trade] = await registerCarriedTrades(db, [row(receivable)], {
        ...actor,
        splitOpening,
      });
      expect(trade!.journalEntryId).toBeNull();
      expect(
        (await loadOpeningBalance(db)).lines
          .filter((l) => l.accountId === receivable)
          .reduce((s, l) => s + l.amount, 0n),
      ).toBe(10000n);
      const opened = await checkAging(db, today);
      expect(opened.unknown).toBe(4000n);
      expect(opened.rows.map((group) => [group.name, group.total, group.unknown])).toEqual([
        ["架空商店", 6000n, 0n],
        ["取引先なし", 4000n, 4000n],
      ]);
      const before = await balances(db);
      await db.walletTransaction.create({
        data: {
          id: "deposit",
          walletId: wallet.id,
          externalId: "deposit",
          txnDate: toDbDate(today),
          amount: 6000n,
          descriptionRaw: "入金",
        },
      });
      expect((await loadDepositReview(db, "deposit", today))?.choices).toContainEqual(
        expect.objectContaining({ title: "請求甲 制作" }),
      );
      await reconcileIncomingDeposit(
        db,
        "deposit",
        {
          expectedRemaining: "6000",
          fee: "0",
          allocations: [{ kind: "trade", id: trade!.id, expectedBalance: "6000", applied: "6000" }],
        },
        actor,
      );
      expect(await balances(db)).toEqual({ ...before, "1200": 4000n, "1000": 6000n });
      const aging = await checkAging(db, today);
      expect(aging.total).toBe(4000n);
      expect(aging.unknown).toBe(4000n);
      expect(aging.rows.map((group) => [group.name, group.total])).toEqual([["取引先なし", 4000n]]);
      const source = await loadReportSource(db);
      const ledger = buildSubsidiaryLedger(
        source,
        {
          fiscalYear: source.fiscalYears[0]!,
          preset: "custom",
          from: "2026-04-01",
          to: today,
          segmentId: null,
        },
        { accountId: receivable },
        "partner",
      );
      expect(ledger.rows.find((r) => r.key === trade!.partnerId)?.closing).toBe(
        splitOpening ? 0n : -6000n,
      );
      expect(
        (await listSales(db, { type: "invoice", queue: "receivable", page: 1, today })).rows,
      ).toHaveLength(0);
      const detail = await getManualOpenTrade(db, trade!.id);
      expect(
        await getSaleReceiptCandidate(db, detail!.settlements[0]!.journalEntryId, today),
      ).toMatchObject({ amount: 6000n });
      expect((await loadCarriedTrades(db)).summary.find((r) => r.id === receivable)?.carried).toBe(
        6000n,
      );
    }),
  );
  it("引き継ぎの一覧は、登録した分だけ残りを減らし、不要を監査ログに残す", () =>
    book(false, async (db) => {
      const state = async () => {
        const view = await loadHandover(db, { payroll: false });
        return [view?.left, view?.facts.trades.remaining, view?.steps.map((step) => step.status)];
      };
      expect(await state()).toEqual([5, 0n, ["open", "open", "waiting", "waiting", "open"]]);
      // 導入前の給与 is one more step, for the people who handle 給与 only.
      expect((await loadHandover(db, { payroll: true }))?.steps.at(-1)).toMatchObject({
        key: "handover-payroll",
        status: "unneeded",
      });
      const { receivable, payable, unpaid, opening } = await setup(db);
      expect(await state()).toEqual([3, 13000n, ["open", "done", "open", "unneeded", "open"]]);
      // A card's 未払金 is a 口座: no trade is carried for it.
      const card = await db.wallet.create({
        data: { id: "card", kind: "card", name: "架空カード", accountId: unpaid },
      });
      expect((await state())[1]).toBe(12000n);
      await db.wallet.delete({ where: { id: card.id } });
      await registerCarriedTrades(
        db,
        [
          row(receivable, { amount: 10000n }),
          row(payable, { direction: "payable", sourceNumber: "請求乙", amount: 2000n }),
          row(unpaid, { direction: "payable", sourceNumber: "請求丙", amount: 1000n }),
        ],
        { ...actor, splitOpening: false },
      );
      expect(await state()).toEqual([2, 0n, ["open", "done", "done", "unneeded", "open"]]);
      const guide = await loadFirstMonthGuide(db, today);
      expect(guide?.steps[0]).toMatchObject({ key: "handover", done: false });
      await skipHandoverStep(db, { key: "handover-journal" }, actor);
      await skipHandoverStep(db, { key: "handover-pre-book" }, actor);
      expect((await loadFirstMonthGuide(db, today))?.steps[0]).toMatchObject({ done: true });
      await unskipHandoverStep(db, { key: "handover-journal" }, actor);
      expect((await state())[0]).toBe(1);
      expect(
        await db.auditLog.count({ where: { action: { startsWith: "setup.handover_" } } }),
      ).toBe(3);
      await expect(skipHandoverStep(db, { key: "account" }, actor)).rejects.toThrow(
        "見つかりません",
      );
      // 売上 of one of the two years is still missing.
      await db.company.updateMany({
        data: {
          preBookTax: {
            years: [
              {
                no: 7,
                startDate: "2025-04-01",
                endDate: "2026-03-31",
                sales: "1000",
                specificSales: "500",
                payroll: null,
              },
            ],
            losses: [],
          },
        },
      });
      expect((await loadHandover(db, { payroll: true }))?.facts.preBook).toEqual({
        years: [6, 7],
        missing: [6],
        losses: 0,
      });
      // Carried trades stay to be looked at after the opening balance loses the account.
      const { lines } = await loadOpeningBalance(db);
      const without = lines.filter(
        (line) => ![receivable, payable, unpaid].includes(line.accountId),
      );
      const bank = await account(db, "1000");
      await correctOpeningBalance(
        db,
        [...without, { accountId: bank, side: "debit", amount: 7000n }],
        { ...actor, entryId: opening.id, reason: "架空の訂正" },
      );
      expect((await state())[1]).toBe(13000n);
      expect((await state())[2]).toEqual(["open", "done", "open", "unneeded", "skipped"]);
      // An asset carried into the ledger with nothing in the opening balance is a difference.
      await db.fixedAsset.create({
        data: {
          id: "asset",
          name: "架空の車両",
          accountId: await account(db, "1510"),
          acquisitionDate: toDbDate("2025-04-01"),
          cost: 500000n,
          method: "straight_line",
          carriedAccumulated: 100000n,
        },
      });
      expect((await state())[2]).toEqual(["open", "done", "open", "open", "skipped"]);
    }));
  it("取引先に付いた逆向きの残高と、統合した取引先のある開始残高を分ける", () =>
    book(false, async (db) => {
      const { receivable, opening, wallet } = await setup(db);
      const [shop, old, next] = await Promise.all(
        ["架空商店", "架空旧社", "架空新社"].map((name, i) =>
          db.partner.create({ data: { id: `partner${i}`, name, kind: "both" } }),
        ),
      );
      const view = await loadOpeningBalance(db);
      await correctOpeningBalance(
        db,
        [
          ...view.lines.filter((line) => line.accountId !== receivable),
          { accountId: receivable, side: "debit", amount: 8000n },
          { accountId: receivable, partnerId: shop!.id, side: "credit", amount: 2000n },
          { accountId: receivable, partnerId: old!.id, side: "debit", amount: 3000n },
          { accountId: receivable, partnerId: next!.id, side: "debit", amount: 1000n },
        ],
        { ...actor, entryId: opening.id, reason: "取引先ごとの残高" },
      );
      await db.partner.update({
        where: { id: old!.id },
        data: { mergedIntoId: next!.id, isActive: false },
      });
      const [trade] = await registerCarriedTrades(db, [row(receivable)], {
        ...actor,
        splitOpening: true,
      });
      const amounts = new Map(
        (await loadOpeningBalance(db)).lines
          .filter((line) => line.accountId === receivable)
          .map((line) => [line.partnerId, line.side === "debit" ? line.amount : -line.amount]),
      );
      expect(amounts).toEqual(
        new Map([
          [shop!.id, 6000n],
          [next!.id, 4000n],
        ]),
      );
      await postManualTradeSettlement(
        db,
        { tradeId: trade!.id, walletId: wallet.id, paidOn: today, amount: 6000n },
        actor,
      );
      expect((await checkAging(db, today)).rows.map((group) => [group.name, group.total])).toEqual([
        ["架空新社", 4000n],
      ]);
    }));
  it("無効な取引先のある開始残高は分けずに登録する", () =>
    book(false, async (db) => {
      const { receivable, opening } = await setup(db);
      const closed = await db.partner.create({
        data: { id: "closed", name: "架空休業", kind: "both" },
      });
      const view = await loadOpeningBalance(db);
      await correctOpeningBalance(
        db,
        view.lines.flatMap((line) =>
          line.accountId === receivable
            ? [
                { ...line, amount: 9000n },
                { ...line, partnerId: closed.id, amount: 1000n },
              ]
            : [line],
        ),
        { ...actor, entryId: opening.id, reason: "取引先ごとの残高" },
      );
      await db.partner.update({ where: { id: closed.id }, data: { isActive: false } });
      expect((await previewCarriedTrades(db, [row(receivable)])).splitReason).toBe(
        "開始残高を分けられません。取引先を選び直してください",
      );
      await registerCarriedTrades(db, [row(receivable)], actor);
      expect((await checkAging(db, today)).unknown).toBe(4000n);
    }));
  it("消し込んだ引き継ぎと取り消した引き継ぎを、バックアップから同じ状態に戻す", () =>
    book(false, async (db) => {
      const { receivable, wallet } = await setup(db);
      const [paid, cancelled] = await registerCarriedTrades(
        db,
        [row(receivable), row(receivable, { amount: 2000n, sourceNumber: "請求乙" })],
        actor,
      );
      await postManualTradeSettlement(
        db,
        { tradeId: paid!.id, walletId: wallet.id, paidOn: today, amount: 6000n },
        actor,
      );
      await cancelCarriedTrade(db, cancelled!.id, "訂正", actor);
      const rows = (book: PrismaClient) =>
        Promise.all([
          book.manualOpenTrade.findMany({ orderBy: { id: "asc" } }),
          book.manualOpenTradeSettlement.findMany({ orderBy: { id: "asc" } }),
        ]);
      const before = await rows(db);
      await restored(db, await exportBackupSnapshot(db), async (target) => {
        expect(await rows(target)).toEqual(before);
        expect((await checkAging(target, today)).total).toBe(4000n);
        expect((await loadCarriedTrades(target)).trades).toMatchObject([
          { id: paid!.id, balance: 0n },
        ]);
      });
    }));
  it("一部入金、手数料、複数の取引の割当と取消", () =>
    book(false, async (db) => {
      const { receivable, wallet } = await setup(db);
      const [first, second] = await registerCarriedTrades(
        db,
        [row(receivable), row(receivable, { amount: 2000n, sourceNumber: "請求乙" })],
        actor,
      );
      await postManualTradeSettlement(
        db,
        { tradeId: first!.id, walletId: wallet.id, paidOn: today, amount: 2000n },
        actor,
      );
      expect((await checkAging(db, today)).total).toBe(8000n);
      await db.walletTransaction.create({
        data: {
          id: "deposit",
          walletId: wallet.id,
          externalId: "deposit",
          txnDate: toDbDate(today),
          amount: 5900n,
          descriptionRaw: "入金",
        },
      });
      await reconcileIncomingDeposit(
        db,
        "deposit",
        {
          expectedRemaining: "5900",
          fee: "100",
          allocations: [
            { kind: "trade", id: first!.id, expectedBalance: "4000", applied: "4000" },
            { kind: "trade", id: second!.id, expectedBalance: "2000", applied: "2000" },
          ],
        },
        actor,
      );
      expect(await listManualOpenTrades(db, "receivable")).toEqual([]);
      expect((await checkAging(db, today)).unknown).toBe(2000n);
      await expect(cancelCarriedTrade(db, first!.id, "訂正", actor)).rejects.toThrow(
        "登録した入出金があります",
      );
      const allocations = await db.depositAllocation.findMany({
        where: { statementId: "deposit" },
      });
      for (const { journalEntryId } of allocations)
        await cancelIncomingDeposit(db, "deposit", { journalEntryId, reason: "訂正" }, actor);
      expect((await getManualOpenTrade(db, first!.id))?.balance).toBe(4000n);
      expect((await getManualOpenTrade(db, second!.id))?.balance).toBe(2000n);
      expect((await checkAging(db, today)).total).toBe(8000n);
    }));
  it("買掛金・未払金の消込と取り消した引き継ぎの除外", () =>
    book(false, async (db) => {
      const { payable, unpaid, wallet } = await setup(db);
      const [cancelled] = await registerCarriedTrades(
        db,
        [row(unpaid, { direction: "payable", amount: 1000n, sourceNumber: "請求丙" })],
        actor,
      );
      await cancelCarriedTrade(db, cancelled!.id, "訂正", actor);
      expect((await loadTransferOptions(db, "general")).rows).toEqual([]);
      await db.walletTransaction.create({
        data: {
          id: "payment",
          walletId: wallet.id,
          externalId: "payment",
          txnDate: toDbDate(today),
          amount: -1000n,
          descriptionRaw: "支払",
          counterpartyRaw: "架空商店",
        },
      });
      expect((await loadOutgoingMatches(db, today)).get("payment") ?? []).toEqual([]);
      const trades = await registerCarriedTrades(
        db,
        [
          row(payable, { direction: "payable", amount: 2000n }),
          row(unpaid, { direction: "payable", amount: 1000n }),
        ],
        actor,
      );
      for (const trade of trades)
        await postManualTradeSettlement(
          db,
          { tradeId: trade.id, walletId: wallet.id, paidOn: today, amount: trade.amount },
          actor,
        );
      await checkAging(db, today);
      const trial = await loadTrialBalance(db, "year8");
      for (const code of ["2000", "2100"])
        expect(trial.rows.find((r) => r.code === code)?.balance ?? 0n).toBe(0n);
      const [sale] = await registerCarriedTrades(db, [row(await account(db, "1200"))], actor);
      await cancelCarriedTrade(db, sale!.id, "訂正", actor);
      expect(await listManualOpenTrades(db, "receivable", { status: "all" })).toEqual([]);
      expect((await loadCashflowInputs(db, { start: today, days: 30 })).receivables).toEqual([]);
      expect(
        (await loadActionCenter(db, today)).items.some((i) => i.key === `trade:${sale!.id}`),
      ).toBe(false);
      expect((await checkAging(db, today)).rows.flatMap((r) => r.items)).toEqual([]);
    }));

  it("仕訳の引き継ぎの最終日と年齢表の境界", () =>
    book(false, async (db) => {
      const input = fixture(false);
      input.file.bytes =
        String(input.file.bytes) + "\n2026/05/12,甲,売掛金,6000,対象外,0,現金,6000,制作,";
      input.trialBalances![0]!.bytes =
        String(input.trialBalances![0]!.bytes).replace(
          "現金,100000,0,43960,56040",
          "現金,100000,0,49960,50040",
        ) + "\n売掛金,0,6000,0,6000";
      const imported = await registerJournalImport(db, await prepare(db, input), actor);
      const receivable = await account(db, "1200");
      const may = row(receivable, { occurredOn: "2026-05-12", dueDate: "2026-06-01" });
      const wallet = await db.wallet.create({
        data: { id: "bank", kind: "bank", name: "架空口座", accountId: await account(db, "1000") },
      });
      await expect(
        registerCarriedTrades(db, [{ ...may, occurredOn: today }], actor),
      ).rejects.toThrow("発生日は 2026/06/30 以前");
      const preview = await previewCarriedTrades(db, [may]);
      expect(preview.splitReason).toBe("仕訳を引き継いだ帳簿では、開始残高を分けられません");
      const [trade] = await registerCarriedTrades(db, [may], actor);
      expect((await checkAging(db, "2026-06-29")).unknown).toBe(6000n);
      expect((await checkAging(db, throughDate)).unknown).toBe(0n);
      const payment = {
        walletId: wallet.id,
        tradeId: trade!.id,
        amount: 6000n,
        paidOn: throughDate,
      } as const;
      await expect(postManualTradeSettlement(db, payment, actor)).rejects.toThrow("基準日より後");
      await postManualTradeSettlement(db, { ...payment, paidOn: today }, actor);
      expect((await checkAging(db, today)).total).toBe(0n);
      await expect(
        voidJournalImport(db, { id: imported.id, reason: "訂正" }, actor),
      ).rejects.toThrow("先に取り消してください");
    }));
  it("開始残高、重複、日付、超過を検査して一括で拒否する", () =>
    book(false, async (db) => {
      const receivable = await account(db, "1200");
      const valid = row(receivable);
      await expect(registerCarriedTrades(db, [valid], actor)).rejects.toThrow(
        "先に開始残高を登録してください",
      );
      await setup(db);
      for (const bad of [
        { ...valid, occurredOn: "2026-04-01" as const },
        { ...valid, amount: 0n },
        valid,
        { ...valid, sourceNumber: "別", amount: 4001n },
      ]) {
        await expect(registerCarriedTrades(db, [valid, bad], actor)).rejects.toThrow();
        expect(await db.manualOpenTrade.count()).toBe(0);
      }
      expect(await db.partner.count({ where: { name: "架空商店" } })).toBe(0);
      await registerCarriedTrades(db, [valid], actor);
      await expect(registerCarriedTrades(db, [valid], actor)).rejects.toThrow("同じ取引先");
      await expect(
        registerJournalImport(db, { ...fixture(false), basis: "未確認" }, actor),
      ).rejects.toThrow("先に取り消してください");
    }));
  it("訂正後も引き継ぎを残して不足額を表示する", () =>
    book(false, async (db) => {
      const { receivable, opening } = await setup(db);
      await registerCarriedTrades(db, [row(receivable)], actor);
      const view = await loadOpeningBalance(db);
      await correctOpeningBalance(
        db,
        view.lines.map((line) => ({
          ...line,
          amount:
            line.accountId === receivable
              ? 5000n
              : line.side === "credit" && line.amount === 7000n
                ? 2000n
                : line.amount,
        })),
        { ...actor, entryId: opening.id, reason: "残高の訂正" },
      );
      expect(
        (await loadCarriedTrades(db)).summary.find((r) => r.id === receivable)?.difference,
      ).toBe(-1000n);
      expect((await checkAging(db, today)).unknown).toBe(-1000n);
    }));
  it("締めた月がある場合は開始残高を分けずに登録する", () =>
    book(false, async (db) => {
      const { receivable } = await setup(db);
      await db.fiscalYear.update({
        where: { id: "year8" },
        data: { lockedThrough: toDbDate("2026-04-30") },
      });
      const input = [row(receivable)];
      expect((await previewCarriedTrades(db, input)).splitReason).toBe(
        "締めた月があるため、開始残高を分けられません",
      );
      await expect(
        registerCarriedTrades(db, input, { ...actor, splitOpening: true }),
      ).rejects.toThrow("締めた月");
      await registerCarriedTrades(db, input, actor);
      expect(await db.journalEntry.count()).toBe(1);
    }));
  it("設立の期では拒否する", () =>
    book(false, async (db) => {
      await db.fiscalYear.update({ where: { id: "year8" }, data: { no: 1 } });
      await db.company.update({
        where: { id: "fictional" },
        data: { foundedOn: toDbDate("2026-04-01") },
      });
      await expect(
        registerCarriedTrades(db, [row(await account(db, "1200"))], actor),
      ).rejects.toThrow("設立の期");
    }));
  it("並行した登録でも同じ残高を使い切れない", () =>
    book(false, async (db, other) => {
      const { receivable } = await setup(db);
      const result = await Promise.allSettled([
        registerCarriedTrades(db, [row(receivable)], actor),
        registerCarriedTrades(other, [row(receivable, { sourceNumber: "別" })], actor),
      ]);
      expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    }));
});
