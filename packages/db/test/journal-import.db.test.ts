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
const actor = { actor: "tester@example.com" };
import { fixture, header, throughDate } from "./support/journal-import";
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
      // Use an empty migrated target, as in the backup restore test.
      const url = new URL(process.env.DATABASE_URL!);
      const base = describeDatabaseUrl(url.toString()).database;
      const name = base + "_journal_restore";
      if (!/^[a-z0-9_]+$/.test(name)) throw new Error("invalid test database");
      await db.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${base}_journal_template"`);
      url.pathname = "/" + name;
      const target = createPrismaClient({ databaseUrl: url.toString() });
      try {
        await restoreBackupSnapshot(target, snapshot);
        const current = await target.journalImport.findFirstOrThrow();
        expect(await target.journalImportItem.count()).toBe(40);
        expect(await target.walletTransaction.count({ where: { status: "ignored" } })).toBe(1);
        await voidJournalImport(target, { id: current.id, reason: "復元確認" }, actor);
        expect(await balances(target)).toEqual({ "1000": 100000n, "3000": 100000n });
      } finally {
        await target.$disconnect();
        await db.$executeRawUnsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
      }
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
        data: { id: "link", walletId: "stripe", stripeAccountId: "acct_FICTIONAL", secretName },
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
