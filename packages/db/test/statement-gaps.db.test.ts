import { describe, expect, it } from "vitest";
import {
  clearStatementNone,
  createWallet,
  getStatementSource,
  listStatementCoverage,
  loadActionCenter,
  loadBackupSource,
  loadMonthlyReview,
  markStatementNone,
  SettingsError,
  updateStatementSource,
  type Db,
} from "../src";
import { toDbDate } from "../src/dates";
import { newId } from "../src/ids";
import type { Prisma } from "../src/prisma";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const options = { actor: "statement-test@example.test" };
const today = "2027-02-10";
const statementUrl = "https://bank.example/statements";

async function withRollback(run: (tx: Db) => Promise<void>) {
  const rollback = new Error("rollback statement gaps");
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await run(tx);
        throw rollback;
      },
      { timeout: 30_000 },
    ),
  ).rejects.toBe(rollback);
}

async function batch(
  tx: Db,
  walletId: string,
  data: Partial<Prisma.ImportBatchUncheckedCreateInput> = {},
) {
  return tx.importBatch.create({
    data: {
      id: newId(),
      walletId,
      source: "csv",
      executedBy: options.actor,
      periodTo: toDbDate("2026-12-28"),
      executedAt: new Date("2026-12-29T00:00:00Z"),
      ...data,
    },
  });
}

describe.skipIf(!hasTestDatabase)("明細の取り込み待ち", () => {
  it("接続・無効・未取込・取消・失敗を除外し、通知オフは取込済みの日だけを返す", async () => {
    await withRollback(async (tx) => {
      const bank = await createWallet(tx, { name: "テスト銀行", kind: "bank" }, options);
      const make = async (name: string, data: Prisma.WalletUncheckedUpdateInput = {}) => {
        const id = newId();
        await tx.wallet.create({ data: { id, name, accountId: bank.accountId, kind: "bank" } });
        await tx.wallet.update({ where: { id }, data });
        return id;
      };
      const api = await make("テスト銀行 API", { bankApiStatus: "connected", bankApiEnv: "stg" });
      const linked = await make("テスト連携", { kind: "other" });
      await tx.nihoAppWalletLink.create({
        data: { id: newId(), walletId: linked, spotId: newId(), method: "paypay" },
      });
      const inactive = await make("テスト無効", { isActive: false });
      const empty = await make("テスト未取込");
      const cancelled = await make("テスト取消");
      const muted = await make("テスト通知オフ", { statementReminder: false });
      for (const id of [api, linked, inactive, muted]) await batch(tx, id);
      await batch(tx, cancelled, { cancelledAt: new Date("2027-01-01T00:00:00Z") });
      await batch(tx, empty, { error: "取込失敗" });
      await batch(tx, empty, { source: "api" });
      await batch(tx, empty, { periodTo: null });
      const ids = [api, linked, inactive, empty, cancelled, muted];
      const own = (await listStatementCoverage(tx, today)).filter(({ walletId }) =>
        ids.includes(walletId),
      );
      expect(own).toEqual([
        expect.objectContaining({ walletId: muted, through: "2026-12-28", gap: null }),
      ]);
      for (const id of [api, linked, inactive]) expect(await getStatementSource(tx, id)).toBeNull();
      expect(await getStatementSource(tx, empty)).toMatchObject({ statementReminder: true });
      await expect(
        markStatementNone(tx, { walletId: muted, through: "2027-01-31", today }, options),
      ).rejects.toBeInstanceOf(SettingsError);
    });
  });

  it("期間末が早いファイルの後日の取込も反映し、取引なしを記録・取消できる", async () => {
    await withRollback(async (tx) => {
      const { id: walletId } = await createWallet(
        tx,
        { name: "テスト銀行", kind: "bank" },
        options,
      );
      await updateStatementSource(tx, { walletId, statementUrl, statementReminder: true }, options);
      await batch(tx, walletId);
      await batch(tx, walletId, {
        periodTo: toDbDate("2026-12-14"),
        executedAt: new Date("2026-12-31T15:00:00Z"),
      });
      const coverage = async () =>
        (await listStatementCoverage(tx, today)).find((row) => row.walletId === walletId);
      const initial = await coverage();
      expect(initial).toMatchObject({
        statementUrl,
        through: "2026-12-31",
        gap: { from: "2027-01-01", to: "2027-01-31" },
      });
      const through = "2027-01-31";
      // Pressed after the month turned: only the period that was on the screen is recorded.
      const later = "2027-03-01";
      await expect(
        markStatementNone(tx, { walletId, through: "2027-03-01", today: later }, options),
      ).rejects.toBeInstanceOf(SettingsError);
      expect(await markStatementNone(tx, { walletId, through, today: later }, options)).toBe(
        through,
      );
      expect(await coverage()).toMatchObject({ through, gap: null });
      await expect(
        markStatementNone(tx, { walletId, through, today }, options),
      ).rejects.toBeInstanceOf(SettingsError);
      expect(await tx.walletTransaction.count({ where: { walletId } })).toBe(0);
      const backup = await loadBackupSource(tx);
      expect(backup.settings.wallets.find(({ id }) => id === walletId)).toMatchObject({
        statementUrl,
        statementReminder: true,
        statementNoneThrough: "2027-01-31",
      });
      await clearStatementNone(tx, walletId, options);
      expect(await coverage()).toEqual(initial);
      const audit = await tx.auditLog.findMany({
        where: { entityId: walletId, action: { startsWith: "wallet." } },
      });
      expect(audit).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "wallet.update_statement_source",
            after: { statementUrl, statementReminder: true },
          }),
          expect.objectContaining({
            action: "wallet.statement_none",
            after: { statementNoneThrough: "2027-01-31" },
          }),
          expect.objectContaining({
            action: "wallet.clear_statement_none",
            after: { statementNoneThrough: null },
          }),
        ]),
      );
    });
  });

  it("要対応のエラーと別に 1 件出し、取込後に月次確認からも消す", async () => {
    await withRollback(async (tx) => {
      const { id: walletId } = await createWallet(
        tx,
        { name: "テスト銀行", kind: "bank" },
        options,
      );
      const key = `statement-gap:${walletId}`;
      const actions = async () => (await loadActionCenter(tx, today)).items;
      const count = async () =>
        (await loadMonthlyReview(tx, "2027-01-01", "2027-01-31", today)).statementGaps;
      const initial = await count();
      await batch(tx, walletId);
      const failed = await batch(tx, walletId, {
        error: "取込失敗",
        executedAt: new Date("2027-02-01T00:00:00Z"),
      });
      const items = await actions();
      expect(items.filter((item) => item.key === key)).toEqual([
        {
          key,
          category: "record",
          kind: "problem",
          date: null,
          title: "テスト銀行",
          detail: "12/29〜1/31",
          status: "明細の取り込み待ち",
          tone: "warn",
          label: "明細を取り込む",
          href: "/imports",
        },
      ]);
      expect(items.some((item) => item.key === `import:${failed.id}`)).toBe(true);
      expect(await count()).toBe(initial + 1);
      await batch(tx, walletId, {
        periodTo: toDbDate("2027-01-29"),
        executedAt: new Date("2027-02-03T00:00:00Z"),
      });
      expect((await actions()).some((item) => item.key === key)).toBe(false);
      expect(await count()).toBe(initial);
    });
  });

  it("カードの取引なしは当日までとし、取消で利用日からの期間に戻る", async () => {
    await withRollback(async (tx) => {
      const { id: walletId } = await createWallet(
        tx,
        { name: "テストカード", kind: "card" },
        options,
      );
      await batch(tx, walletId, { periodTo: toDbDate("2026-12-14") });
      const coverage = async () =>
        (await listStatementCoverage(tx, today)).find((row) => row.walletId === walletId);
      expect(await coverage()).toMatchObject({ gap: { from: "2026-12-14", to: null } });
      expect(await markStatementNone(tx, { walletId, through: today, today }, options)).toBe(today);
      expect(await coverage()).toMatchObject({ through: today, gap: null });
      await clearStatementNone(tx, walletId, options);
      expect(await coverage()).toMatchObject({ through: "2026-12-14" });
    });
  });
});
