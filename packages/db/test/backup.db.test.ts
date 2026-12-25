import { randomBytes } from "node:crypto";
import { sealTokens } from "@niho-finance/importers";
import type { PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Wallet } from "../src/prisma";
import {
  BACKUP_TABLES,
  connectBankAccount,
  exportBackup,
  exportBackupSnapshot,
  getBankLink,
  restoreBackupSnapshot,
  saveBankAuthorization,
  syncAllBankWallets,
  trialBalancesForBackup,
  type BackupSnapshot,
} from "../src";
import { ACCOUNT_ID, ACCOUNT_LABEL, FakeBankApi } from "./support/bank-api";
import { hasTestDatabase } from "./support/database";
import { restoreTestPrisma, testPrisma } from "./support/prisma";

/** What the export files hold: the JSON text read back. */
function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Export of the seeded test database, restored into the migrated-only restore database
 * (`<test db>_restore`, not shared with the setup wizard test). One test builds on the previous.
 */
/** An imported CSV kept as bytes (`import_batch.file_bytes`, S4): written as base64. */
const BYTES_BATCH_ID = "01JBACKUPBYTESTEST00000000";
const CSV_TEXT = "日付,金額\n2026-11-20,1000\n";
/** Fictional sealed tokens and bank account of a connected wallet: never in an export. */
const SEALED_TOKENS = sealTokens(
  {
    accessToken: "fake-access",
    refreshToken: "fake-refresh",
    accessTokenExpiresAt: "2026-12-30T00:00:00.000Z",
    scope: "openid offline_access private:account",
  },
  randomBytes(32).toString("base64"),
);
const BANK_ACCOUNT_ID = "301019999996";

describe.skipIf(!hasTestDatabase)("backup export and restore", () => {
  let source: PrismaClient;
  let target: PrismaClient;
  let snapshot: BackupSnapshot;
  let createdPayrollSettings = false;
  /** A bank wallet of the seeded book, connected to the bank API for these tests. */
  let bankWallet: Wallet;

  beforeAll(async () => {
    source = testPrisma();
    target = restoreTestPrisma();
    if (!(await source.payrollSettings.findUnique({ where: { id: 1 } }))) {
      await source.payrollSettings.create({
        data: { id: 1, proration: "workdays", weekdays: [1, 3, 5] },
      });
      createdPayrollSettings = true;
    }
    const wallet = await source.wallet.findFirstOrThrow({ orderBy: { id: "asc" } });
    await source.importBatch.create({
      data: {
        id: BYTES_BATCH_ID,
        walletId: wallet.id,
        source: "csv",
        originalName: "fictional.csv",
        fileBytes: Buffer.from(CSV_TEXT, "utf8"),
        executedBy: "tester@example.com",
      },
    });
    bankWallet = await source.wallet.findFirstOrThrow({
      where: { kind: "bank", isActive: true, bankApiStatus: null },
      orderBy: { id: "asc" },
    });
    await source.wallet.update({
      where: { id: bankWallet.id },
      data: {
        bankApiEnv: "stg",
        bankApiStatus: "connected",
        bankApiAccountId: BANK_ACCOUNT_ID,
        bankApiAccountLabel: ACCOUNT_LABEL,
        bankApiTokens: SEALED_TOKENS,
      },
    });
  });

  // The test database is shared by the files: take the batch and the connection out again.
  afterAll(async () => {
    if (bankWallet) {
      const { bankApiEnv, bankApiStatus, bankApiAccountId, bankApiAccountLabel, bankApiTokens } =
        bankWallet;
      await source.wallet.update({
        where: { id: bankWallet.id },
        data: { bankApiEnv, bankApiStatus, bankApiAccountId, bankApiAccountLabel, bankApiTokens },
      });
    }
    await source?.importBatch.deleteMany({ where: { id: BYTES_BATCH_ID } });
    if (createdPayrollSettings) await source.payrollSettings.delete({ where: { id: 1 } });
  });

  it("exports every table with JSON-safe values and the applied migration", async () => {
    const exported = await exportBackup(source, { now: new Date("2026-11-20T18:00:00.000Z") });
    snapshot = roundTrip(exported.snapshot);
    expect(snapshot.format).toBe("niho-finance-snapshot");
    expect(snapshot.exportedAt).toBe("2026-11-20T18:00:00.000Z");
    expect(snapshot.migration).toMatch(/^\d{14}_/);
    expect(Object.keys(snapshot.tables)).toEqual(BACKUP_TABLES.map((entry) => entry.table));
    const line = snapshot.tables.journal_line?.[0];
    expect(typeof line?.amount).toBe("string");
    expect(line).toHaveProperty("journal_entry_id");
    expect(snapshot.tables.company?.[0]?.founded_on).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
    expect(exported.trialBalances.length).toBe(await source.fiscalYear.count());
    expect(exported.extra).toBeUndefined();
    const batch = snapshot.tables.import_batch?.find((row) => row.id === BYTES_BATCH_ID);
    expect(batch?.file_bytes).toBe(Buffer.from(CSV_TEXT, "utf8").toString("base64"));
  });

  it("leaves the bank API's tokens and account ID out of the export", () => {
    const rows = snapshot.tables.wallet ?? [];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toMatchObject({ bank_api_tokens: null, bank_api_account_id: null });
    }
    // The rest of the connection is there as it was.
    expect(rows.find((row) => row.id === bankWallet.id)).toMatchObject({
      name: bankWallet.name,
      bank_api_env: "stg",
      bank_api_status: "connected",
      bank_api_account_label: ACCOUNT_LABEL,
    });
    const text = JSON.stringify(snapshot);
    expect(text).not.toContain(SEALED_TOKENS);
    expect(text).not.toContain(BANK_ACCOUNT_ID);
  });

  it("reads the extra source in the same view as the snapshot", async () => {
    const exported = await exportBackup(source, {
      extra: async (tx) => tx.journalEntry.count(),
    });
    expect(exported.extra).toBe(exported.snapshot.tables.journal_entry?.length);
  });

  it("restores into an empty database with the same rows and trial balances", async () => {
    const result = await restoreBackupSnapshot(target, snapshot);
    for (const { table, model } of BACKUP_TABLES) {
      const delegate = (target as unknown as Record<string, { count(): Promise<number> }>)[
        `${model.charAt(0).toLowerCase()}${model.slice(1)}`
      ];
      expect(result.tables[table], table).toBe(snapshot.tables[table]?.length);
      expect(await delegate?.count(), table).toBe(snapshot.tables[table]?.length);
    }
    expect(await target.auditLog.count()).toBe(await source.auditLog.count());
    expect(await target.payrollSettings.findUnique({ where: { id: 1 } })).toEqual(
      await source.payrollSettings.findUnique({ where: { id: 1 } }),
    );
    const batch = await target.importBatch.findUniqueOrThrow({ where: { id: BYTES_BATCH_ID } });
    expect(Buffer.from(batch.fileBytes ?? new Uint8Array()).toString("utf8")).toBe(CSV_TEXT);
    expect(await target.journalEntry.count({ where: { status: "voided" } })).toBeGreaterThan(0);
    expect(await trialBalancesForBackup(target)).toEqual(
      roundTrip(await trialBalancesForBackup(source)),
    );
    // Every row and column comes back as it was (IDs, timestamps, voids and links included),
    // except that a bank API connection needs reconnecting.
    const again = roundTrip(await exportBackupSnapshot(target));
    const wallets = (tables: BackupSnapshot["tables"]) =>
      (tables.wallet ?? []).map((row) =>
        row.bank_api_status === null
          ? row
          : { ...row, bank_api_status: "", bank_api_error: "", updated_at: "" },
      );
    expect({ ...again.tables, wallet: wallets(again.tables) }).toEqual({
      ...snapshot.tables,
      wallet: wallets(snapshot.tables),
    });
  });

  it("brings a bank API connection back as 再接続が必要, up to choosing the account again", async () => {
    const walletId = bankWallet.id;
    const reason = "バックアップから復元しました。再接続して、銀行の口座を選び直してください";
    expect(await getBankLink(target, walletId)).toMatchObject({
      status: "reauth_required",
      accountLabel: ACCOUNT_LABEL,
      error: reason,
    });
    // The daily job says so too, without calling the bank.
    const api = new FakeBankApi({ balance: 0n });
    const actor = "restore@example.com";
    const outcomes = await syncAllBankWallets(target, { actor, apiFor: () => api });
    expect(outcomes.find((outcome) => outcome.walletId === walletId)?.error).toBe(reason);
    expect(api.calls).toEqual([]);

    // 再接続 leads to 口座の選択, and from there to a connection that syncs.
    await saveBankAuthorization(target, { walletId, env: "sunabar", tokens: null }, { actor });
    expect(await getBankLink(target, walletId)).toMatchObject({
      status: "authorized",
      error: null,
    });
    const connected = await connectBankAccount(
      target,
      { walletId, accountId: ACCOUNT_ID },
      { actor, api },
    );
    expect(connected.error).toBeNull();
    expect(await getBankLink(target, walletId)).toMatchObject({ status: "connected" });
  });

  it("keeps the ledger guards in force on the restored book", async () => {
    const line = await target.journalLine.findFirstOrThrow();
    await expect(
      target.journalLine.update({ where: { id: line.id }, data: { description: "changed" } }),
    ).rejects.toThrow(/ledger guard/);
    const entry = await target.journalEntry.findFirstOrThrow({ where: { status: "posted" } });
    await expect(
      target.journalEntry.update({ where: { id: entry.id }, data: { description: "changed" } }),
    ).rejects.toThrow(/ledger guard/);
  });

  it("refuses to restore into a database that is not empty", async () => {
    await expect(restoreBackupSnapshot(target, snapshot)).rejects.toThrow(/空ではありません/);
    await expect(restoreBackupSnapshot(source, snapshot)).rejects.toThrow(/空ではありません/);
  });

  it("refuses a file that is not a snapshot or has columns the schema lacks", async () => {
    await expect(
      restoreBackupSnapshot(target, { ...snapshot, format: "other" } as unknown as BackupSnapshot),
    ).rejects.toThrow(/スナップショットではありません/);
    const extraColumn = roundTrip(snapshot);
    const company = extraColumn.tables.company?.[0];
    if (company) company.removed_column = "x";
    await expect(restoreBackupSnapshot(target, extraColumn)).rejects.toThrow(/removed_column/);
  });
});
