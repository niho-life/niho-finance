// Requires features: books
import { sha256Hex } from "@niho-finance/importers";
import { describe, expect, it, vi } from "vitest";
import {
  attachEmailDocument,
  attachImportBatchDocument,
  cancelImportBatch,
  countStatementSections,
  createWallet,
  importMailedStatement,
  inspectStatementFile,
  intakeStatementFile,
  loadActionCenter,
  newId,
  registerDocument,
  statementMailSender,
  toDbDate,
  voidDocument,
  type Db,
} from "../src";
import { DOCUMENT_INBOX_WHERE } from "../src/documents";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = "owner@example.com";
const job = "system:job";
const today = "2026-12-15";
const sender = "statements@bank.example";
const fileName = "明細.csv";
const options = { actor: job, afterImport: vi.fn(async () => {}) };
const pending = { imported: 0, pending: true };

function section(month: number, account = "1234567", bad = false, lines = true) {
  const date = "08" + String(month).padStart(2, "0") + "01";
  return [
    `1,03,0,${date},${date},${date},9999,架空銀行,999,架空支店,000,1,${account},架空口座,1,0,${(month - 1) * 100},`,
    ...(lines ? [`2,00001,${date},${date},1,11,100,0,,,,,,,,,,入金${account},`] : []),
    ...(bad ? ["2,不明"] : []),
    lines ? "8,1,100,0,0,1," + month * 100 : "8,0,0,0,0,1," + (month - 1) * 100,
  ].join("\n");
}

async function receive(
  db: Db,
  sections: string[],
  from = sender,
  channel: string | null = "automatic",
) {
  const bytes = new TextEncoder().encode([...sections, "9"].join("\n"));
  const messageKey = sha256Hex(Buffer.from(newId()));
  const { document: mail } = await registerDocument(
    db,
    {
      sha256: messageKey,
      storageKey: `documents/email/${messageKey}.eml`,
      source: "email",
      mime: "message/rfc822",
      byteSize: 100,
      kind: "other",
      originalName: "通知.eml",
    },
    { actor },
  );
  await db.documentEmail.create({
    data: {
      documentId: mail.id,
      messageKey,
      channel,
      sender: from,
      subject: "明細のお知らせ",
      receivedOn: toDbDate(today),
      previewText: "",
      needsOriginal: false,
      readAsMessage: false,
    },
  });
  const sha256 = sha256Hex(bytes);
  const { document } = await registerDocument(
    db,
    {
      sha256,
      storageKey: `documents/email/${sha256}.csv`,
      source: "email",
      mime: "text/csv",
      byteSize: bytes.length,
      kind: "statement",
      originalName: fileName,
    },
    { actor },
  );
  await attachEmailDocument(db, mail.id, document.id, actor);
  await db.document.update({
    where: { id: document.id },
    data: {
      statementSections: countStatementSections(
        await inspectStatementFile(db, { bytes, fileName }),
      ),
    },
  });
  return { documentId: document.id, emailId: mail.id, bytes, fileName };
}

async function fixture(run: (db: Db, walletId: string) => Promise<void>) {
  const rollback = new Error("rollback statement mail");
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await tx.wallet.updateMany({ data: { isActive: false } });
        const wallet = await createWallet(
          tx,
          {
            name: "架空 " + newId(),
            kind: "bank",
            openingBalance: "100",
            openingBalanceDate: "2025-12-31",
          },
          { actor },
        );
        await run(tx, wallet.id);
        throw rollback;
      },
      { timeout: 30_000 },
    ),
  ).rejects.toBe(rollback);
}

/** What the screen does when a person presses 取り込む. */
async function confirm(
  db: Db,
  mail: Awaited<ReturnType<typeof receive>>,
  walletId: string,
  section = 0,
) {
  const { outcome } = await intakeStatementFile(
    db,
    { ...mail, section, walletId },
    { actor, statementSender: await statementMailSender(db, mail.emailId, mail.bytes) },
  );
  const batchId = outcome!.batchId!;
  await attachImportBatchDocument(db, { documentId: mail.documentId, batchId }, { actor });
  return batchId;
}

const second = (db: Db) =>
  createWallet(
    db,
    {
      name: "架空 " + newId(),
      kind: "bank",
      openingBalance: "200",
      openingBalanceDate: "2025-12-31",
    },
    { actor },
  );

async function actions(db: Db, id: string) {
  return (await loadActionCenter(db, today)).items.filter(
    (row) => row.key === `statement-mail:${id}`,
  );
}

describe.skipIf(!hasTestDatabase)("statement mail", () => {
  it("learns only the confirmed address and wallet, and forgets cancelled imports", async () => {
    await fixture(async (db, walletId) => {
      const first = await receive(db, [section(2)], "架空銀行 <statements@bank.example>");
      expect(await importMailedStatement(db, first, options)).toEqual(pending);
      expect(await actions(db, first.documentId)).toMatchObject([
        {
          kind: "problem",
          category: "record",
          title: fileName,
          detail: "明細のお知らせ",
          status: "届いた明細の確認",
          tone: "warn",
          date: today,
          label: "内容を確かめる",
          href: `/imports?document=${first.documentId}`,
        },
      ]);
      expect(
        await db.document.count({
          where: {
            AND: [DOCUMENT_INBOX_WHERE, { id: { in: [first.documentId, first.emailId] } }],
          },
        }),
      ).toBe(0);
      await confirm(db, first, walletId);
      expect(await actions(db, first.documentId)).toEqual([]);
      const second = await receive(db, [section(3)]);
      expect(await importMailedStatement(db, second, options)).toEqual({
        imported: 1,
        pending: false,
      });
      expect(await actions(db, second.documentId)).toEqual([]);
      const resend = await receive(db, [section(3)]);
      expect(resend.documentId).toBe(second.documentId);
      expect(await importMailedStatement(db, resend, options)).toEqual({
        imported: 0,
        pending: false,
      });
      expect(await db.importBatch.count({ where: { walletId, cancelledAt: null } })).toBe(2);
      for (const [index, from] of [
        "other@bank.example",
        sender + " <other@bank.example>",
      ].entries()) {
        const other = await receive(db, [section(4 + index)], from);
        expect(await importMailedStatement(db, other, options)).toEqual(pending);
        await voidDocument(db, { id: other.documentId, reason: "確認済み" }, { actor });
        expect(await actions(db, other.documentId)).toEqual([]);
      }
      const batches = await db.importBatch.findMany({ where: { walletId, cancelledAt: null } });
      for (const batch of batches)
        await cancelImportBatch(db, batch.id, "確認をやり直す", { actor });
      expect(await actions(db, first.documentId)).toHaveLength(1);
      expect(await actions(db, second.documentId)).toHaveLength(1);
      expect(await importMailedStatement(db, first, options)).toEqual(pending);
      expect(await db.importBatch.count({ where: { walletId, cancelledAt: null } })).toBe(0);
    });
  });

  it("accepts manual forwarding immediately but does not trust an unknown channel", async () => {
    await fixture(async (db, walletId) => {
      const first = await receive(db, [section(2)], sender, "manual");
      options.afterImport.mockClear();
      expect(await importMailedStatement(db, first, options)).toEqual({
        imported: 1,
        pending: false,
      });
      expect(options.afterImport).toHaveBeenCalledTimes(1);
      const legacy = await receive(db, [section(3)], sender, null);
      expect(await importMailedStatement(db, legacy, options)).toEqual({
        imported: 0,
        pending: true,
      });
      expect(await db.importBatch.count({ where: { walletId, cancelledAt: null } })).toBe(1);
    });
  });

  it("does not let a file forwarded by hand approve its sender", async () => {
    await fixture(async (db) => {
      const manual = await receive(db, [section(2)], sender, "manual");
      expect(await importMailedStatement(db, manual, options)).toMatchObject({ imported: 1 });
      const automatic = await receive(db, [section(3)]);
      expect(await importMailedStatement(db, automatic, options)).toEqual(pending);
    });
  });

  it("approves only the address on the screen when two had sent the file", async () => {
    await fixture(async (db, walletId) => {
      await receive(db, [section(2)], "statements@other.example");
      await confirm(db, await receive(db, [section(2)]), walletId);
      const other = await receive(db, [section(3)], "statements@other.example");
      expect(await importMailedStatement(db, other, options)).toEqual(pending);
      const next = await receive(db, [section(3) + "\n"]);
      expect(await importMailedStatement(db, next, options)).toMatchObject({ imported: 1 });
    });
  });

  it("approves nobody when the file was taken from the bank's site instead", async () => {
    await fixture(async (db, walletId) => {
      const mail = await receive(db, [section(2)]);
      const { outcome } = await intakeStatementFile(
        db,
        { ...mail, section: 0, walletId },
        { actor },
      );
      const batchId = outcome!.batchId!;
      await attachImportBatchDocument(db, { documentId: mail.documentId, batchId }, { actor });
      expect(await actions(db, mail.documentId)).toEqual([]);
      const next = await receive(db, [section(3)]);
      expect(await importMailedStatement(db, next, options)).toEqual(pending);
    });
  });

  it("stays in 要対応 until every account with lines is imported", async () => {
    await fixture(async (db, walletId) => {
      const other = await second(db);
      const mail = await receive(db, [
        section(2),
        section(3, "7654321"),
        section(2, "5550001", false, false),
      ]);
      await confirm(db, mail, walletId, 0);
      expect(await actions(db, mail.documentId)).toHaveLength(1);
      const batchId = await confirm(db, mail, other.id, 1);
      expect(await actions(db, mail.documentId)).toEqual([]);
      await cancelImportBatch(db, batchId, "やり直す", { actor });
      expect(await actions(db, mail.documentId)).toHaveLength(1);
    });
  });

  it("has nothing to import from a statement with no lines", async () => {
    await fixture(async (db) => {
      const mail = await receive(db, [section(2, "1234567", false, false)]);
      expect(await actions(db, mail.documentId)).toEqual([]);
      expect(await importMailedStatement(db, mail, options)).toEqual({
        imported: 0,
        pending: false,
      });
    });
  });

  it("links a file that was imported before its mail came", async () => {
    await fixture(async (db, walletId) => {
      const bytes = new TextEncoder().encode([section(2), "9"].join("\n"));
      const { outcome } = await intakeStatementFile(
        db,
        { bytes, fileName, section: 0, walletId },
        { actor },
      );
      const mail = await receive(db, [section(2)]);
      expect(await actions(db, mail.documentId)).toHaveLength(1);
      expect(await importMailedStatement(db, mail, options)).toEqual({
        imported: 0,
        pending: false,
      });
      expect(
        await db.importBatch.findUnique({
          where: { id: outcome!.batchId! },
          select: { documentId: true },
        }),
      ).toEqual({ documentId: mail.documentId });
    });
  });

  it("writes no section when one of two accounts needs review", async () => {
    await fixture(async (db, walletId) => {
      const other = await second(db);
      const input = await receive(db, [section(2), section(3, "7654321", true)], sender, "manual");
      expect((await inspectStatementFile(db, input)).map(({ status }) => status)).toEqual([
        "ready",
        "review",
      ]);
      expect(await importMailedStatement(db, input, options)).toEqual({
        imported: 0,
        pending: true,
      });
      const where = { walletId: { in: [walletId, other.id] } };
      expect(await db.importBatch.count({ where })).toBe(0);
      expect(await db.walletTransaction.count({ where })).toBe(0);
      expect(await actions(db, input.documentId)).toHaveLength(1);
    });
  });
});
