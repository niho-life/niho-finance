import { randomBytes, randomUUID } from "node:crypto";
import type { ProviderResult, ReaderProvider } from "@niho-finance/reader";
import type { CalendarDate } from "@niho-finance/ledger";
import type { FiscalYear, PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cancelRecordedEvidence,
  checkEntryEvidence,
  checkRecordedEvidence,
  claimDocumentReading,
  countDocuments,
  createWallet,
  discardStagedDocument,
  documentSearchSchema,
  exportBackupSnapshot,
  findDocumentBySha256,
  finishDocumentReading,
  getDocumentDetail,
  getDocumentFile,
  getStagedFile,
  isDocumentDiscarded,
  keepStagedDocument,
  linkDocument,
  listBookComments,
  listStagedFiles,
  loadBackupSource,
  loadDocumentIndex,
  loadHandoverDocuments,
  loadReadingStates,
  newId,
  performDocumentReading,
  postSimpleEntryWithDocument,
  recordDiscardedFile,
  recordKeptDocument,
  registerDocument,
  registerWalletTransaction,
  removeIfUnregistered,
  replaceDocument,
  saveExpenseWait,
  searchDocuments,
  SettingsError,
  toDbDate,
  updateDocument,
  voidDocument,
  type DocumentRegisterInput,
} from "../src";
import { DOCUMENT_CONTENT_FIELDS } from "../src/document-content";
import { backupModels } from "../src/generated/backup/models";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";

const actor = "staging-tester@example.com";
/** A year of its own, before 2400 (entry-candidates.db.test.ts reads the newest lines there). */
const DAY = "2350-05-10" as const;

describe.skipIf(!hasTestDatabase)("仮置きと取り消し (13 §4.2)", () => {
  let prisma: PrismaClient;
  let refs: SeededRefs;
  let year: FiscalYear;
  let bank: { id: string };
  let cash: { id: string };
  let owner: { id: string };

  beforeAll(async () => {
    prisma = testPrisma();
    refs = await seededRefs(prisma);
    year = await createFiscalYear(prisma, {
      no: 950,
      startDate: "2350-04-01",
      endDate: "2351-03-31",
    });
    const wallet = (kind: "bank" | "cash" | "owner") =>
      createWallet(prisma, { name: `仮置き試験${kind}${newId()}`, kind }, { actor });
    bank = await wallet("bank");
    cash = await wallet("cash");
    owner = await wallet("owner");
  });

  // Other tests of the shared database take the first active account they find.
  afterAll(async () => {
    const ids = [bank, cash, owner].filter(Boolean).map((wallet) => wallet.id);
    await prisma.wallet.updateMany({ where: { id: { in: ids } }, data: { isActive: false } });
  });

  function fileInput(overrides: Partial<DocumentRegisterInput> = {}): DocumentRegisterInput {
    return {
      storageKey: `documents/2350/05/${newId()}.jpg`,
      sha256: randomBytes(32).toString("hex"),
      mime: "image/jpeg",
      byteSize: 1_234,
      originalName: "photo.jpg",
      source: "camera",
      ...overrides,
    };
  }

  async function photo(
    overrides: Partial<DocumentRegisterInput> = {},
    db: PrismaClient | Tx = prisma,
  ) {
    const result = await registerDocument(db, fileInput(overrides), { actor, staging: "staged" });
    expect(result.duplicate).toBe(false);
    return result.document;
  }

  const row = (id: string, db: PrismaClient | Tx = prisma) =>
    db.document.findUniqueOrThrow({ where: { id } });
  const stagingOf = async (id: string, db: PrismaClient | Tx = prisma) =>
    (await row(id, db)).staging;

  function expense(
    counterpart: string,
    description = "架空の消耗品",
    entryDate: CalendarDate = DAY,
  ) {
    return {
      type: "expense" as const,
      entryDate,
      description,
      counterpart: `wallet:${counterpart}`,
      accountId: refs.account("5320"),
      amount: "1200",
      taxCategoryCode: "purchase_10",
      segmentId: refs.segment("corporate"),
    };
  }

  const record = (documentId: string, walletId = cash.id, entryDate: CalendarDate = DAY) =>
    postSimpleEntryWithDocument(prisma, expense(walletId, "架空の消耗品", entryDate), documentId, {
      actor,
    });

  const wait = (documentId: string) =>
    saveExpenseWait(
      prisma,
      { requestId: randomUUID(), walletId: bank.id, form: expense(bank.id), documentId },
      { actor },
    );

  async function statementLine(amount: bigint) {
    const line = await prisma.walletTransaction.create({
      data: {
        id: newId(),
        walletId: bank.id,
        txnDate: toDbDate(DAY),
        amount,
        descriptionRaw: "架空の明細",
        externalId: `staging-${newId()}`,
      },
    });
    return line.id;
  }

  describe("状態の遷移 (SQL を直接打っても守る)", () => {
    const set = (id: string, staging: string | null) =>
      prisma.$executeRawUnsafe(
        `UPDATE "document" SET "staging" = ${staging ? `'${staging}'` : "NULL"} WHERE "id" = $1`,
        id,
      );

    it("allows staged → keeping → null and refuses every other step", async () => {
      const { id } = await photo();
      await expect(set(id, null)).rejects.toThrow(/ledger guard: staging/);
      await expect(set(id, "discarding")).rejects.toThrow(/document_staging_discarded/);
      await set(id, "keeping");
      await expect(set(id, "staged")).rejects.toThrow(/ledger guard: staging/);
      await expect(set(id, "discarding")).rejects.toThrow(/ledger guard: staging/);
      await set(id, null);
      for (const staging of ["staged", "keeping", "discarding"])
        await expect(set(id, staging)).rejects.toThrow(/ledger guard: staging/);
    });

    it("refuses to discard a photo that is in use or kept, and to keep any content of a cancelled one", async () => {
      const discard = (id: string, extra = "") =>
        prisma.$executeRawUnsafe(
          `UPDATE "document" SET "staging" = 'discarding', "status" = 'voided', "voided_at" = now(),
             "void_reason" = '架空', "discarded_at" = now(), "original_name" = NULL ${extra}
           WHERE "id" = $1`,
          id,
        );
      const staged = await photo();
      await expect(discard(staged.id, `, "note" = 'まだある'`)).rejects.toThrow(
        /document_discarded_empty/,
      );
      const keeping = await photo();
      await set(keeping.id, "keeping");
      await expect(discard(keeping.id)).rejects.toThrow(/ledger guard/);
      const { document: kept } = await registerDocument(prisma, fileInput(), { actor });
      await expect(discard(kept.id)).rejects.toThrow(/ledger guard/);
      await expect(
        prisma.$executeRawUnsafe(
          `UPDATE "document" SET "status" = 'voided', "discarded_at" = now(), "original_name" = NULL WHERE "id" = $1`,
          kept.id,
        ),
      ).rejects.toThrow(/ledger guard/);
    });

    it("freezes a cancelled document except for the end of the deletion", async () => {
      const { id } = await photo();
      await discardStagedDocument(prisma, id, { actor });
      for (const change of [
        `"note" = '戻す'`,
        `"thumbnail" = '\\x00'`,
        `"discarded_at" = NULL`,
        `"void_reason" = '別の理由'`,
        `"auto_read_queued_at" = now()`,
        `"staging" = 'keeping'`,
      ])
        await expect(
          prisma.$executeRawUnsafe(`UPDATE "document" SET ${change} WHERE "id" = $1`, id),
        ).rejects.toThrow();
      await expect(
        prisma.$executeRawUnsafe(`DELETE FROM "document" WHERE "id" = $1`, id),
      ).rejects.toThrow(/cannot be deleted/);
      await recordDiscardedFile(prisma, id);
      expect(await stagingOf(id)).toBeNull();
      await expect(set(id, "discarding")).rejects.toThrow(/ledger guard: staging/);
    });

    it("moves a photo to keeping when its own columns use it", async () => {
      const voided = await photo();
      await voidDocument(prisma, { id: voided.id, reason: "紙の原本がない" }, { actor });
      expect(await stagingOf(voided.id)).toBe("keeping");
      const attachment = await photo({ mailAttachmentOnly: true });
      expect(await stagingOf(attachment.id)).toBe("keeping");
      const original = await photo();
      const { document: replacement } = await replaceDocument(
        prisma,
        { id: original.id, reason: "撮り直し", replacement: fileInput() },
        { actor, inStaging: true },
      );
      expect(await stagingOf(original.id)).toBe("keeping");
      expect(await stagingOf(replacement.id)).toBe("keeping");
    });
  });

  describe("使う側の表", () => {
    /** Every foreign key to `document`, except the cost records (they do not use the photo). */
    const users = () => prisma.$queryRaw<{ table: string; column: string }[]>`
      SELECT c.conrelid::regclass::text AS "table", a.attname::text AS "column"
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.contype = 'f' AND c.confrelid = 'document'::regclass
         AND c.conrelid <> 'external_api_usage'::regclass
       ORDER BY 1, 2`;

    it("has the trigger on every foreign key to document", async () => {
      const triggers = await prisma.$queryRaw<{ table: string; definition: string }[]>`
        SELECT tgrelid::regclass::text AS "table", pg_get_triggerdef(oid) AS "definition"
          FROM pg_trigger
         WHERE tgfoid = 'ledger_document_in_use'::regproc AND tgenabled = 'O'`;
      const covered = triggers.map(({ table, definition }) => {
        const match =
          /AFTER INSERT OR UPDATE OF (\w+) ON .* FOR EACH ROW EXECUTE FUNCTION ledger_document_in_use\('(\w+)'\)$/.exec(
            definition,
          );
        expect(match?.[1], definition).toBe(match?.[2]);
        return `${table}.${match?.[1]}`;
      });
      const expected = (await users()).map(({ table, column }) => `${table}.${column}`);
      expect(expected).toHaveLength(19);
      expect(expected).toContain("card_receipt.document_id");
      expect(covered.sort()).toEqual(expected.sort());
    });

    it("keeps the photo from every one of them, and refuses a cancelled one", async () => {
      for (const { table, column } of await users()) {
        const error = await rejectionOf(
          prisma.$transaction(async (tx) => {
            const [inserted, updated, cancelled] = [
              await photo({}, tx),
              await photo({}, tx),
              await photo({}, tx),
            ];
            await discardStagedDocument(tx, cancelled.id, { actor });
            // Only this table's trigger matters here: everything else that a row needs is taken
            // off, and the rollback puts it back.
            await tx.$executeRawUnsafe(`
              DO $$
              DECLARE item RECORD;
              BEGIN
                FOR item IN SELECT conname FROM pg_constraint
                  WHERE conrelid = '${table}'::regclass AND contype IN ('c', 'f') LOOP
                  EXECUTE format('ALTER TABLE ${table} DROP CONSTRAINT %I', item.conname);
                END LOOP;
                FOR item IN SELECT attname FROM pg_attribute
                  WHERE attrelid = '${table}'::regclass AND attnum > 0 AND attnotnull
                    AND NOT attisdropped AND attnum <> ALL (
                      SELECT unnest(conkey) FROM pg_constraint
                       WHERE conrelid = '${table}'::regclass AND contype = 'p') LOOP
                  EXECUTE format('ALTER TABLE ${table} ALTER COLUMN %I DROP NOT NULL', item.attname);
                END LOOP;
              END $$`);
            await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
            await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${column}_in_use`);
            const keys = await tx.$queryRawUnsafe<{ name: string; type: string }[]>(
              `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type
                 FROM pg_constraint c JOIN pg_attribute a
                   ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
                WHERE c.conrelid = '${table}'::regclass AND c.contype = 'p' AND a.attname <> $1`,
              column,
            );
            const insert = (documentId: string) =>
              tx.$executeRawUnsafe(
                `INSERT INTO ${table} (${[...keys.map((key) => key.name), column].join(", ")})
                 VALUES (${[...keys.map((key) => (key.type === "uuid" ? `'${randomUUID()}'` : `'${newId()}'`)), "$1"].join(", ")})`,
                documentId,
              );
            // `document` itself: its guard is off here, but the photo's row still changes.
            await insert(inserted.id);
            expect(await stagingOf(inserted.id, tx), `${table}.${column} insert`).toBe("keeping");
            await tx.$executeRawUnsafe(
              `UPDATE ${table} SET ${column} = $1 WHERE ${column} = $2`,
              updated.id,
              inserted.id,
            );
            expect(await stagingOf(updated.id, tx), `${table}.${column} update`).toBe("keeping");
            await insert(cancelled.id);
          }),
        );
        expect(String(error), `${table}.${column}`).toMatch(/is discarded and cannot be used by/);
      }
    });

    it("keeps a photo that the server got again, unless it is cancelled already", async () => {
      const [again, cancelled] = [await photo(), await photo()];
      await discardStagedDocument(prisma, cancelled.id, { actor });
      await keepStagedDocument(prisma, again.id);
      await keepStagedDocument(prisma, cancelled.id);
      expect(await stagingOf(again.id)).toBe("keeping");
      expect(await stagingOf(cancelled.id)).toBe("discarding");
    });

    it("does not count the cost of a reading as a use", async () => {
      const { id } = await photo();
      await prisma.externalApiUsage.create({
        data: {
          id: newId(),
          service: "reader",
          provider: "recorded",
          model: "synthetic",
          outcome: "ok",
          documentId: id,
          actor,
        },
      });
      expect(await stagingOf(id)).toBe("staged");
    });
  });

  describe("取り消しと登録の同時実行", () => {
    /** Waits until some statement of this database waits for a lock. */
    async function untilBlocked() {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const [waiting] = await prisma.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) AS "count" FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (waiting && waiting.count > 0n) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("nothing waits for a lock");
    }

    /** `first` holds its locks until `second` waits for them, then commits. */
    async function race(first: (tx: Tx) => Promise<unknown>, second: () => Promise<unknown>) {
      let blocked: Promise<unknown> = Promise.resolve();
      await prisma.$transaction(async (tx) => {
        await first(tx);
        blocked = second().then(
          () => null,
          (error: unknown) => error,
        );
        await untilBlocked();
      });
      return blocked;
    }

    const linkRow = (db: PrismaClient | Tx, documentId: string, lineId: string) =>
      db.documentLink.create({
        data: { id: newId(), documentId, walletTransactionId: lineId, createdBy: actor },
      });

    it("the use comes first: the cancel is refused and the photo is kept", async () => {
      const { id } = await photo();
      const line = await statementLine(-1_200n);
      const error = await race(
        (tx) => linkRow(tx, id, line),
        () => discardStagedDocument(prisma, id, { actor }),
      );
      expect(error).toBeInstanceOf(SettingsError);
      expect(await row(id)).toMatchObject({
        staging: "keeping",
        discardedAt: null,
        originalName: "photo.jpg",
      });
    });

    it("the cancel comes first: no record of the photo is made", async () => {
      const line = await statementLine(-1_300n);
      const uses: ((id: string) => Promise<unknown>)[] = [
        // A bare insert, stopped by the trigger alone.
        (id) => linkRow(prisma, id, line),
        (id) =>
          linkDocument(prisma, { kind: "wallet_transaction", id: line, documentId: id }, { actor }),
        (id) => record(id),
        (id) => wait(id),
        (id) => voidDocument(prisma, { id, reason: "架空" }, { actor }),
        (id) => updateDocument(prisma, { id, note: "取り消しの後" }, { actor }),
      ];
      for (const use of uses) {
        const { id } = await photo();
        const entries = await prisma.journalEntry.count();
        const error = await race(
          (tx) => discardStagedDocument(tx, id, { actor }),
          () => use(id),
        );
        expect(error).toBeInstanceOf(Error);
        expect(await row(id)).toMatchObject({ staging: "discarding", note: null });
        expect(await prisma.documentLink.count({ where: { documentId: id } })).toBe(0);
        expect(await prisma.expenseWait.count({ where: { documentId: id } })).toBe(0);
        expect(await prisma.journalEntry.count()).toBe(entries);
      }
    });

    it("cancelling twice at the same time is one cancel", async () => {
      const { id } = await photo();
      const error = await race(
        (tx) => discardStagedDocument(tx, id, { actor }),
        () => discardStagedDocument(prisma, id, { actor }),
      );
      expect(error).toBeNull();
      expect(
        await prisma.auditLog.count({ where: { entityId: id, action: "document.discard" } }),
      ).toBe(1);
    });

    it("an unused upload is deleted only while no document has its key", async () => {
      const storageKey = `documents/2350/05/${newId()}.jpg`;
      const removed: string[] = [];
      const remove = () => {
        removed.push("removed");
        return Promise.resolve();
      };
      await photo({ storageKey });
      expect(await removeIfUnregistered(prisma, storageKey, remove)).toBe(false);
      expect(removed).toEqual([]);
      const unused = `documents/2350/05/${newId()}.jpg`;
      expect(await removeIfUnregistered(prisma, unused, remove)).toBe(true);
      expect(removed).toHaveLength(1);
    });
  });

  describe("内容を残さない", () => {
    /** Tables with a row that contains `text` (bytes too). */
    async function tablesWith(text: string): Promise<string[]> {
      const tables = await prisma.$queryRaw<{ name: string }[]>`
        SELECT format('%I', tablename) AS "name" FROM pg_tables WHERE schemaname = current_schema()`;
      const hex = Buffer.from(text).toString("hex");
      const found: string[] = [];
      for (const { name } of tables) {
        const [hit] = await prisma.$queryRawUnsafe<{ hit: boolean }[]>(
          `SELECT EXISTS (SELECT 1 FROM ${name} t WHERE strpos(t::text, $1) > 0 OR strpos(t::text, $2) > 0) AS hit`,
          text,
          hex,
        );
        if (hit?.hit) found.push(name);
      }
      return found.sort();
    }

    function reader(issuerName: string, during?: () => Promise<void>): ReaderProvider {
      return {
        provider: "anthropic",
        model: "claude-haiku-5-5",
        async read(): Promise<ProviderResult> {
          await during?.();
          return {
            usage: { inputTokens: 2_000, outputTokens: 1_000 },
            raw: {
              documentType: "receipt",
              legible: true,
              issuerName,
              registrationNumber: null,
              transactionDate: DAY,
              currency: "JPY",
              totalAmount: 4_321,
              rates: [{ ratePercent: 10, amount: 4_321, taxIncluded: true, taxAmount: null }],
              description: `${issuerName}の品`,
            },
          };
        },
      };
    }

    const read = (documentId: string, provider: ReaderProvider, leaseId?: string) =>
      performDocumentReading(
        prisma,
        {
          reader: provider,
          registry: null,
          today: DAY,
          readFile: () => Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff])),
        },
        { documentId, ...(leaseId ? { leaseId } : {}) },
        { actor },
      );

    /** Upload, reading, edits and thumbnail, each with `marker` in it. */
    async function filled(marker: string) {
      const document = await photo({ originalName: `${marker}.jpg` });
      await read(document.id, reader(marker));
      await updateDocument(
        prisma,
        {
          id: document.id,
          txnDate: DAY,
          amount: "4321",
          partnerName: `${marker}商店`,
          evidenceNumber: `${marker}-1`,
          evidenceReference: `${marker}-2`,
          evidenceIssuerName: `${marker}発行`,
          note: `${marker}のメモ`,
        },
        { actor },
      );
      await prisma.document.update({
        where: { id: document.id },
        data: { thumbnail: Buffer.from(marker) },
      });
      return document;
    }

    const snapshotText = async () => JSON.stringify(await exportBackupSnapshot(prisma));

    it("keeps the content in the document's own row only, and nowhere after the cancel", async () => {
      const marker = `架空秘密${newId()}`;
      const { id, sha256 } = await filled(marker);
      await prisma.document.update({ where: { id }, data: { evidenceDisposition: "settlement" } });
      expect(await tablesWith(marker)).toEqual(["document"]);
      expect(await snapshotText()).not.toContain(marker);
      const audits = await prisma.auditLog.findMany({ where: { entityId: id } });
      expect(audits.map((log) => log.action)).toEqual(
        expect.arrayContaining(["document.create", "document.read", "document.update"]),
      );
      const update = audits.find((log) => log.action === "document.update");
      expect(update?.before).toBeNull();
      expect(update?.after).toEqual({
        changedFields: expect.arrayContaining(["amount", "note", "txnDate"]) as unknown,
      });

      await discardStagedDocument(prisma, id, { actor });
      expect(await tablesWith(marker)).toEqual([]);
      expect(await snapshotText()).not.toContain(marker);
      const cancelled = await row(id);
      for (const field of DOCUMENT_CONTENT_FIELDS) expect(cancelled[field], field).toBeNull();
      expect(cancelled).toMatchObject({
        status: "voided",
        voidReason: "登録前に取り消し",
        staging: "discarding",
        sha256,
      });
      const log = await prisma.auditLog.findFirstOrThrow({
        where: { entityId: id, action: "document.discard" },
      });
      expect(log).toMatchObject({ actor, before: null, after: null, reason: null });
    });

    it("leaves no name of a staged photo in the reading of another one", async () => {
      const marker = `架空重複${newId()}`;
      const first = await photo({ originalName: `${marker}.jpg` });
      const issuer = `架空同一商店${newId()}`;
      await read(first.id, reader(issuer));
      const second = await photo();
      await read(second.id, reader(issuer));
      expect((await row(second.id)).extraction).toMatchObject({ issues: [{ code: "duplicate" }] });
      expect(await tablesWith(marker)).toEqual(["document"]);
      await discardStagedDocument(prisma, first.id, { actor });
      expect(await tablesWith(marker)).toEqual([]);
    });

    it("writes everything to the audit log once the photo is kept", async () => {
      const marker = `架空確定${newId()}`;
      const { id } = await filled(marker);
      await record(id);
      expect(await getStagedFile(prisma, id)).toMatchObject({ id, staging: "keeping" });
      expect((await listStagedFiles(prisma, "keeping", 10_000)).map((file) => file.id)).toContain(
        id,
      );
      await recordKeptDocument(prisma, id, { actor: "system" });
      await recordKeptDocument(prisma, id, { actor: "system" });
      expect(await stagingOf(id)).toBeNull();
      const logs = await prisma.auditLog.findMany({
        where: { entityId: id, action: "document.keep" },
      });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        actor: "system",
        after: {
          id,
          originalName: `${marker}.jpg`,
          txnDate: expect.stringContaining(DAY) as unknown,
          amount: "1200",
          note: "架空の消耗品",
          evidenceNumber: `${marker}-1`,
          extraction: { reading: { issuerName: marker } },
        },
      });
      expect(logs[0]?.after).not.toHaveProperty("thumbnail");
      expect(await snapshotText()).toContain(marker);
    });

    it("names the same columns in the CHECK as in DOCUMENT_CONTENT_FIELDS", async () => {
      const [check] = await prisma.$queryRaw<{ definition: string }[]>`
        SELECT pg_get_constraintdef(oid) AS "definition" FROM pg_constraint
         WHERE conname = 'document_discarded_empty'`;
      const listed = /num_nonnulls\(([^)]*)\)/.exec(check?.definition ?? "")?.[1]?.split(", ");
      const model = backupModels.find((candidate) => candidate.name === "Document");
      const columns = DOCUMENT_CONTENT_FIELDS.map((name) => {
        const field = model?.fields.find((candidate) => candidate.name === name);
        return field?.dbName ?? name;
      });
      expect(listed?.sort()).toEqual([...columns].sort());
    });

    it("drops a reading that ends after the cancel, except for its cost", async () => {
      for (const leased of [false, true]) {
        const marker = `架空途中${newId()}`;
        const { id } = await photo();
        const leaseId = leased ? await claimDocumentReading(prisma, id) : null;
        const result = await read(
          id,
          reader(marker, () => discardStagedDocument(prisma, id, { actor })),
          leaseId ?? undefined,
        );
        expect(result).toMatchObject({ status: "failed", issues: [] });
        if (leaseId) await finishDocumentReading(prisma, id, leaseId, result.error ?? null);
        expect(await tablesWith(marker)).toEqual([]);
        expect(await row(id)).toMatchObject({ extraction: null, autoReadError: null });
        expect(await prisma.externalApiUsage.count({ where: { documentId: id } })).toBe(1);
        expect(await claimDocumentReading(prisma, id)).toBeNull();
        // One that starts after the cancel does not even call the reader.
        expect((await read(id, reader(marker))).status).toBe("failed");
        expect(await prisma.externalApiUsage.count({ where: { documentId: id } })).toBe(1);
      }
    });
  });

  describe("取り消した後の表示", () => {
    it("is gone from every list, and the same photo can be stored again", async () => {
      const before = await countDocuments(prisma);
      const name = `架空一覧${newId()}`;
      const input = fileInput({ originalName: `${name}.jpg`, txnDate: DAY, amount: 777n });
      const { document } = await registerDocument(prisma, input, { actor, staging: "staged" });
      const filters = documentSearchSchema.parse({ from: DAY, to: DAY, amountMin: "777" });
      const range = { from: DAY, to: DAY };
      const handover = async () =>
        (await loadHandoverDocuments(prisma, range)).map((item) => item.archive.id);
      expect((await searchDocuments(prisma, filters)).rows.map((item) => item.id)).toContain(
        document.id,
      );
      expect((await getDocumentDetail(prisma, document.id))?.staged).toBe(true);
      // Staged: on the screens, not in a package handed to somebody else.
      expect(await handover()).not.toContain(document.id);
      const backup = async () =>
        (await loadBackupSource(prisma)).documents.find((item) => item.id === document.id);
      expect(await backup()).toMatchObject({ originalName: null, txnDate: null, amount: null });

      await discardStagedDocument(prisma, document.id, { actor });
      expect(await countDocuments(prisma)).toEqual(before);
      for (const tab of ["inbox", "all", "voided"]) {
        const found = await searchDocuments(prisma, documentSearchSchema.parse({ tab }), {
          pageSize: 100,
        });
        expect(found.rows.map((item) => item.id)).not.toContain(document.id);
      }
      expect(await isDocumentDiscarded(prisma, document.id)).toBe(true);
      expect(await getDocumentDetail(prisma, document.id)).toBeNull();
      expect(await getDocumentFile(prisma, document.id)).toBeNull();
      expect(await listBookComments(prisma, "document", document.id)).toEqual([]);
      expect((await loadReadingStates(prisma, [document.id])).size).toBe(0);
      expect(await backup()).toBeUndefined();
      const index = await loadDocumentIndex(prisma, documentSearchSchema.parse({ tab: "all" }));
      expect(
        JSON.stringify(index, (_, value: unknown) =>
          typeof value === "bigint" ? String(value) : value,
        ),
      ).not.toContain(document.id);
      expect(await handover()).not.toContain(document.id);

      expect(await findDocumentBySha256(prisma, document.sha256)).toBeNull();
      const again = await registerDocument(
        prisma,
        { ...input, storageKey: `documents/2350/05/${newId()}.jpg` },
        { actor, staging: "staged" },
      );
      expect(again.duplicate).toBe(false);
      expect(again.document.id).not.toBe(document.id);
    });
  });

  describe("登録した後の取り消し", () => {
    const cancel = (documentId: string, targetId: string, reason = "間違えて登録した") =>
      cancelRecordedEvidence(prisma, { documentId, targetId, reason }, { actor });

    it("voids the entry and its evidence together (現金・役員立替)", async () => {
      for (const wallet of [cash, owner]) {
        const document = await photo();
        const entry = await record(document.id, wallet.id);
        const { target } = await checkRecordedEvidence(prisma, document.id);
        expect(target).toMatchObject({
          kind: "entry",
          id: entry.id,
          amount: 1_200n,
          reversalDate: DAY,
        });
        expect(await checkEntryEvidence(prisma, entry.id)).toEqual({ target, blockedReason: null });
        await expect(discardStagedDocument(prisma, document.id, { actor })).rejects.toThrow(
          /無効にする/,
        );

        await cancel(document.id, entry.id);
        const voided = await prisma.journalEntry.findUniqueOrThrow({
          where: { id: entry.id },
          include: { reversal: true },
        });
        expect(voided).toMatchObject({ status: "voided", voidReason: "間違えて登録した" });
        expect(voided.reversal?.entryDate).toEqual(toDbDate(DAY));
        // The photo stays with the record: it goes on to the evidence bucket.
        expect(await row(document.id)).toMatchObject({
          status: "voided",
          voidReason: "間違えて登録した",
          staging: "keeping",
          originalName: "photo.jpg",
        });
        expect(await checkEntryEvidence(prisma, entry.id)).toMatchObject({ target: null });
        await expect(cancel(document.id, entry.id)).rejects.toBeInstanceOf(SettingsError);
      }
    });

    it("cancels a waiting expense and its evidence together (明細待ち)", async () => {
      const document = await photo();
      const { id } = await wait(document.id);
      expect((await checkRecordedEvidence(prisma, document.id)).target).toMatchObject({
        kind: "wait",
        id,
        reversalDate: null,
      });
      await cancel(document.id, id);
      expect(await prisma.expenseWait.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: "cancelled",
        cancelReason: "間違えて登録した",
      });
      expect(await row(document.id)).toMatchObject({ status: "voided", staging: "keeping" });
    });

    it("undoes both when the second one fails", async () => {
      const document = await photo();
      const entry = await record(document.id);
      // 300 characters: enough for the entry (500), too long for the evidence (200).
      await expect(cancel(document.id, entry.id, "あ".repeat(300))).rejects.toThrow();
      expect(
        await prisma.journalEntry.findUniqueOrThrow({ where: { id: entry.id } }),
      ).toMatchObject({ status: "posted", voidReason: null });
      expect(await prisma.journalEntry.count({ where: { reversalOfId: entry.id } })).toBe(0);
      expect(await row(document.id)).toMatchObject({ status: "linked", voidedAt: null });
    });

    it("dates the reversing entry like 取消 when the month is closed", async () => {
      const closed = await createFiscalYear(prisma, {
        no: 951,
        startDate: "2351-04-01",
        endDate: "2352-03-31",
      });
      const document = await photo();
      const entry = await record(document.id, cash.id, "2351-05-10");
      await prisma.fiscalYear.update({
        where: { id: closed.id },
        data: { lockedThrough: toDbDate("2351-05-31") },
      });
      expect((await checkRecordedEvidence(prisma, document.id)).target?.reversalDate).toBe(
        "2351-06-01",
      );
      await cancel(document.id, entry.id);
      const reversal = await prisma.journalEntry.findFirstOrThrow({
        where: { reversalOfId: entry.id },
      });
      expect(reversal.entryDate).toEqual(toDbDate("2351-06-01"));
    });

    it("says what to undo first, and changes nothing, when more than the pair is recorded", async () => {
      const refused = async (documentId: string, targetId: string, reason: RegExp) => {
        const check = await checkRecordedEvidence(prisma, documentId);
        expect(check.target).toBeNull();
        expect(check.blockedReason).toMatch(reason);
        await expect(cancel(documentId, targetId)).rejects.toThrow(reason);
        expect((await row(documentId)).status).not.toBe("voided");
        expect(
          (await prisma.journalEntry.findUnique({ where: { id: targetId } }))?.status ?? "posted",
        ).toBe("posted");
      };

      // Two evidences for one entry.
      const [one, two] = [await photo(), await photo()];
      const shared = await record(one.id);
      await linkDocument(
        prisma,
        { kind: "journal_entry", id: shared.id, documentId: two.id },
        { actor },
      );
      await refused(one.id, shared.id, /証憑が複数/);
      expect((await checkEntryEvidence(prisma, shared.id)).target).toBeNull();

      // One evidence for two entries.
      const both = await photo();
      const first = await record(both.id);
      const bare = await photo();
      const other = await record(bare.id);
      await prisma.documentLink.create({
        data: { id: newId(), documentId: both.id, journalEntryId: other.id, createdBy: actor },
      });
      await refused(both.id, first.id, /複数の取引/);

      // Linked to a statement line.
      const lined = await photo();
      const linedEntry = await record(lined.id);
      await prisma.documentLink.create({
        data: {
          id: newId(),
          documentId: lined.id,
          walletTransactionId: await statementLine(-1_200n),
          createdBy: actor,
        },
      });
      await refused(lined.id, linedEntry.id, /明細に紐づいています/);

      // Registered from a statement line.
      const imported = await registerWalletTransaction(
        prisma,
        await statementLine(-1_200n),
        {
          description: "架空の明細",
          lines: [
            {
              accountId: refs.account("5320"),
              taxCategoryCode: "purchase_10",
              segmentId: refs.segment("corporate"),
            },
          ],
        },
        { actor },
      );
      const evidence = await photo();
      await linkDocument(
        prisma,
        { kind: "journal_entry", id: imported.entry.id, documentId: evidence.id },
        { actor },
      );
      await refused(evidence.id, imported.entry.id, /明細/);

      // The entry an asset was bought with, and one with a receipt issued.
      const asset = await photo();
      const bought = await record(asset.id);
      const machine = await prisma.fixedAsset.create({
        data: {
          id: newId(),
          name: "架空の機械",
          accountId: refs.account("5320"),
          acquisitionDate: toDbDate(DAY),
          cost: 1_200n,
          method: "straight_line",
          usefulLifeYears: 5,
          acquisitionEntryId: bought.id,
        },
      });
      await refused(asset.id, bought.id, /固定資産/);
      // The tests of the asset register read every asset of the database.
      await prisma.fixedAsset.delete({ where: { id: machine.id } });
      const receipted = await photo();
      const sale = await record(receipted.id);
      await prisma.receipt.create({
        data: {
          id: newId(),
          journalEntryId: sale.id,
          number: `RC-2350-${newId()}`,
          issueDate: toDbDate(DAY),
          receivedOn: toDbDate(DAY),
          amount: 1_200n,
          proviso: "架空",
          recipientSnapshot: {},
          issuerSnapshot: {},
          subtotalByRate: {},
          taxByRate: {},
          issuedBy: actor,
        },
      });
      await refused(receipted.id, sale.id, /領収書/);

      // Not recorded at all: nothing to offer, nothing to say.
      const { id: unused } = await photo();
      expect(await checkRecordedEvidence(prisma, unused)).toEqual({
        target: null,
        blockedReason: null,
      });
      expect(year.no).toBe(950);
    });
  });
});
