import { randomInt } from "node:crypto";
import { expect, it, describe, vi } from "vitest";
import { sha256Hex } from "@niho-finance/importers";
import {
  cancelImportBatch,
  createWallet,
  importCsv,
  inspectStatementFile,
  intakeStatementFile,
  newId,
  previewCsvImport,
  SettingsError,
  updateWalletImporter,
  type Db,
  type StatementFileInput,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = "intake@example.com";
const options = { actor };
const file = (text: string) => ({ fileName: "test.csv", bytes: new TextEncoder().encode(text) });
const account = () => String(randomInt(100000000, 999999999));
function records(number: string, month: number, before: number, bad = false) {
  const day = "08" + String(month).padStart(2, "0") + "01";
  return [
    [
      "1",
      "03",
      "0",
      day,
      day,
      day,
      "9999",
      "架空銀行",
      "999",
      "架空支店",
      "000",
      "1",
      number,
      "架空口座",
      "1",
      "0",
      before,
      "",
    ].join(","),
    [
      "2",
      "00001",
      day,
      day,
      "1",
      "11",
      "100",
      "0",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "入金" + number,
      "",
    ].join(","),
    ...(bad ? ["2,不明"] : []),
    "8,1,100,0,0,1," + (before + 100),
  ].join("\n");
}
const statement = (...sections: string[]) => file([...sections, "9"].join("\n"));

describe.skipIf(!hasTestDatabase)("statement intake", () => {
  const db = testPrisma;
  const wallet = (kind: "bank" | "card" = "bank") =>
    createWallet(db(), { name: "架空 " + newId(), kind }, options);
  const inspect = async (input: StatementFileInput) =>
    (await inspectStatementFile(db(), input))[0]!;
  const intake = (input: StatementFileInput, section = 0) =>
    intakeStatementFile(db(), { ...input, section }, options);
  const count = (walletId: string) =>
    db().walletTransaction.count({ where: { walletId, cancelledAt: null } });

  /** Runs with only the wallets the case makes: a decision depends on every active wallet. */
  async function alone(run: (tx: Db) => Promise<void>) {
    const rollback = new Error("rollback statement intake");
    await expect(
      db().$transaction(
        async (tx) => {
          await tx.wallet.updateMany({ data: { isActive: false } });
          await run(tx);
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  }
  const opened = (tx: Db, balance: number | null) =>
    createWallet(
      tx,
      {
        name: "架空 " + newId(),
        kind: "bank",
        ...(balance === null
          ? {}
          : { openingBalance: String(balance), openingBalanceDate: "2025-12-31" }),
      },
      options,
    );
  const take = (tx: Db, input: StatementFileInput) =>
    intakeStatementFile(tx, { ...input, section: 0 }, options);

  it("カードの符号を推定しても確認で止める", async () => {
    const { id } = await wallet("card");
    const bytes = Buffer.from("日付,摘要,金額\n2026/12/01,利用,1000\n2026/12/02,返金,-200\n");
    const result = await intake({ bytes, walletId: id, fileName: "card.csv" });
    expect(result.inspection).toMatchObject({ status: "review", reason: "列の対応を推定しました" });
    expect(result.outcome).toBeNull();
    expect(await count(id)).toBe(0);
  });

  it("orders six files by period and finds each wallet by its own balance then source key", async () => {
    await alone(async (tx) => {
      const files = [];
      for (const start of [500000, 80000]) {
        const { id } = await opened(tx, start);
        const number = account();
        for (const month of [3, 1, 2]) {
          const input = statement(records(number, month, start + (month - 1) * 100));
          const [inspection] = await inspectStatementFile(tx, input);
          files.push({ input, id, period: inspection!.period! });
        }
      }
      files.sort((a, b) => a.period.from.localeCompare(b.period.from));
      for (const { input, id } of files) {
        expect((await take(tx, input)).outcome).toMatchObject({ walletId: id, importedCount: 1 });
      }
      for (const id of new Set(files.map((item) => item.id)))
        expect(await tx.walletTransaction.count({ where: { walletId: id } })).toBe(3);
    });
  });

  it("asks when the balance fits one wallet but another one's is unknown", async () => {
    await alone(async (tx) => {
      const a = await opened(tx, 100000);
      const b = await opened(tx, null);
      const { inspection, outcome } = await take(tx, statement(records(account(), 1, 100000)));
      expect(outcome).toBeNull();
      expect(inspection.status).toBe("wallet");
      expect(inspection.candidates.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    });
  });

  it("asks when a short file only repeats a line of another account, or two wallets share a number", async () => {
    await alone(async (tx) => {
      const a = await opened(tx, null);
      await opened(tx, null);
      const number = account();
      const first = statement(records(number, 1, 5000));
      const { outcome } = await take(tx, { ...first, walletId: a.id });
      await tx.importBatch.update({ where: { id: outcome!.batchId! }, data: { sourceKey: null } });
      // The same day, amount and wording, but another account and balance.
      const repeated = statement(records(number, 1, 7000).replace("9999", "9998"));
      expect((await take(tx, repeated)).inspection.status).toBe("wallet");

      const c = await opened(tx, null);
      for (const [id, month] of [
        [a.id, 2],
        [c.id, 3],
      ] as const) {
        const batch = await importCsv(
          tx,
          { ...statement(records(number, month, 0)), walletId: id, rememberFormat: true },
          options,
        );
        expect(batch.importedCount).toBe(1);
      }
      expect((await take(tx, statement(records(number, 4, 100)))).inspection.status).toBe("wallet");
    });
  });

  it("does not read the lines of the bank API as an overlap", async () => {
    await alone(async (tx) => {
      const a = await opened(tx, null);
      await opened(tx, null);
      const batch = await tx.importBatch.create({
        data: { id: newId(), walletId: a.id, source: "api", executedBy: actor },
      });
      for (let i = 0; i < 3; i++) {
        await tx.walletTransaction.create({
          data: {
            id: newId(),
            walletId: a.id,
            externalId: newId(),
            importBatchId: batch.id,
            txnDate: new Date("2026-01-01T00:00:00Z"),
            amount: 100n,
            descriptionRaw: "別の摘要",
          },
        });
      }
      const [header, line, trailer] = records(account(), 1, 900).split("\n");
      const input = statement([header, line, line, line, trailer].join("\n"));
      expect((await take(tx, input)).inspection.status).toBe("wallet");
    });
  });

  it("checks an account number it cannot read", async () => {
    const { id } = await wallet();
    const input = statement(records("", 1, 0));
    expect((await intake({ ...input, walletId: id })).inspection).toMatchObject({
      status: "review",
      reason: "口座番号を読めません",
    });
  });

  it("offers wallets of other accounts last, checks them, and forgets a cancelled key", async () => {
    const a = await wallet();
    const b = await wallet();
    const number = account();
    const first = statement(records(number, 1, 0));
    const { outcome } = await intake({ ...first, walletId: a.id });
    const second = statement(records(account(), 2, 0));
    const other = await inspect(second);
    expect(other.status).toBe("wallet");
    expect(other.candidates).toContainEqual({ id: b.id, name: b.name });
    const offered = other.candidates.map((c) => c.id);
    expect(offered).toContain(a.id);
    expect(offered.indexOf(b.id)).toBeLessThan(offered.indexOf(a.id));
    expect(await intake({ ...second, walletId: a.id })).toMatchObject({
      inspection: { status: "review", reason: "前回までと口座番号が違います" },
      outcome: null,
    });
    expect((await inspect(first)).status).toBe("duplicate");
    await cancelImportBatch(db(), outcome!.batchId!, "", options);
    const retry = await inspect(first);
    expect(retry.status).toBe("wallet");
    expect(retry.candidates.map((c) => c.id)).toContain(a.id);
  });

  it("uses continuity and overlap for historical imports with no source key", async () => {
    await alone(async (tx) => {
      const { id } = await opened(tx, null);
      await opened(tx, 300);
      const number = account();
      const [header, line, trailer] = records(number, 1, 50000).split("\n");
      const lines = [1, 2, 3].map((i) => line!.replace("入金", "入金" + i));
      const input = statement([header, ...lines, trailer].join("\n"));
      const batch = await importCsv(tx, { ...input, walletId: id, rememberFormat: true }, options);
      await tx.importBatch.update({ where: { id: batch.batchId! }, data: { sourceKey: null } });
      const overlap = file(new TextDecoder().decode(input.bytes) + "\n");
      expect((await inspectStatementFile(tx, overlap))[0]!.wallet?.id).toBe(id);
      const next = statement(records(number, 2, 50300));
      expect((await inspectStatementFile(tx, next))[0]!.wallet?.id).toBe(id);
    });
  });

  it("uses a saved generic mapping and pauses for inferred columns", async () => {
    const saved = await wallet("card");
    const guessed = await wallet("card");
    await updateWalletImporter(
      db(),
      {
        walletId: saved.id,
        importer: "generic",
        importerConfig: { headerRows: 1, columns: { date: 0, description: 1, amount: 2 } },
      },
      options,
    );
    const input = file("日付,摘要,金額\n2026/01/01," + newId() + ",-500");
    expect((await intake({ ...input, walletId: guessed.id })).inspection.status).toBe("review");
    expect(await count(guessed.id)).toBe(0);
    expect((await intake({ ...input, walletId: saved.id })).outcome?.importedCount).toBe(1);
    const next = file("日付,摘要,金額\n2026/02/01," + newId() + ",-500");
    const undecided = await inspect(next);
    expect(undecided.status).toBe("wallet");
    expect(undecided.candidates.map((item) => item.id)).toContain(saved.id);
    expect(undecided.candidates.map((item) => item.id)).toContain(guessed.id);
    expect(undecided.candidates.map((item) => item.id).indexOf(saved.id)).toBeLessThan(
      undecided.candidates.map((item) => item.id).indexOf(guessed.id),
    );
  });

  it("lets the owner map a table whose headings it cannot read", async () => {
    const { id } = await wallet("card");
    for (const text of [
      "Posted,Memo,Value\n2026-01-01,Example,-500\n2026-01-02,Example,-600",
      "2026/01/01,架空商店,500\n2026/01/02,架空商店,600",
    ]) {
      const input = file(text);
      const inspected = await inspect(input);
      expect(inspected).toMatchObject({ status: "wallet", recognized: false });
      expect(inspected.candidates.map((c) => c.id)).toContain(id);
      const chosen = await intake({ ...input, walletId: id });
      expect(chosen).toMatchObject({
        inspection: { status: "review", wallet: { id } },
        outcome: null,
      });
      expect(await count(id)).toBe(0);
    }
    expect((await inspect(file("架空のお知らせ\n明細はありません"))).status).toBe("unreadable");
  });

  it("still offers the wallet when its bank changes the layout of the file", async () => {
    const { id } = await wallet("card");
    await updateWalletImporter(
      db(),
      {
        walletId: id,
        importer: "generic",
        importerConfig: { headerRows: 1, columns: { date: 0, description: 1, amount: 2 } },
      },
      options,
    );
    const before = file("日付,摘要,金額\n2026/01/01," + newId() + ",-500");
    expect((await intake({ ...before, walletId: id })).outcome?.importedCount).toBe(1);
    const after = file("利用日,金額,利用先\n2026/02/01,-500," + newId());
    const changed = await inspect(after);
    expect(changed.status).toBe("wallet");
    expect(changed.candidates.map((c) => c.id)).toContain(id);
    expect((await inspect({ ...after, walletId: id })).status).toBe("review");
  });

  it("leaves broken balances, unreadable rows and incompatible formats for the owner", async () => {
    const { id } = await wallet();
    const number = account();
    await intake({ ...statement(records(number, 1, 0)), walletId: id });
    for (const input of [
      statement(records(number, 2, 200)),
      statement(records(number, 2, 100, true)),
    ]) {
      expect(await intake(input)).toMatchObject({
        inspection: { status: "review", wallet: { id } },
        outcome: null,
      });
      expect(await count(id)).toBe(1);
    }
    const card = await wallet("card");
    expect(
      (await inspect({ ...statement(records(number, 3, 100)), walletId: card.id })).status,
    ).toBe("wallet");
    expect(
      (
        await inspect(
          file("1,03,0,080101,080101,080131,9999,,999,,000,1,1234567,,1,0,,\n8,0,0,0,0,1,\n9"),
        )
      ).reason,
    ).toBe("この期間の明細はありません");
    expect((await inspect({ fileName: "test.txt", bytes: new Uint8Array([0, 1, 2]) })).status).toBe(
      "unreadable",
    );
  });

  it("imports each section once, runs the hook and omits the key from the audit", async () => {
    const wallets = [await wallet(), await wallet()];
    const numbers = [account(), account()];
    const input = statement(...numbers.map((n) => records(n, 1, 0)));
    const afterImport = vi.fn(async () => {});
    expect((await inspectStatementFile(db(), input)).map((row) => row.section)).toEqual([0, 1]);
    for (const [section, { id }] of wallets.entries()) {
      const selected = { ...input, section, walletId: id };
      expect((await previewCsvImport(db(), selected)).rowCount).toBe(1);
      const { outcome } = await intakeStatementFile(db(), selected, { actor, afterImport });
      expect(outcome).toMatchObject({ walletId: id, importedCount: 1 });
      const batch = await db().importBatch.findUniqueOrThrow({ where: { id: outcome!.batchId! } });
      expect(batch.fileSha256).toBe(sha256Hex(sha256Hex(input.bytes) + "#" + section));
      expect(batch.sourceKey).toBe("account:" + sha256Hex("9999|999|1|" + numbers[section]));
      const logs = await db().auditLog.findMany({ where: { entityId: batch.id } });
      expect(logs.length).toBeGreaterThan(0);
      expect(JSON.stringify(logs)).not.toContain("sourceKey");
      expect(JSON.stringify(logs)).not.toContain(batch.sourceKey);
      expect(await count(id)).toBe(1);
    }
    expect(afterImport).toHaveBeenCalledTimes(2);
    expect((await inspectStatementFile(db(), input)).map((row) => row.status)).toEqual([
      "duplicate",
      "duplicate",
    ]);
    await expect(
      previewCsvImport(db(), { ...input, walletId: wallets[0]!.id, section: 2 }),
    ).rejects.toThrow(SettingsError);
  });
});
