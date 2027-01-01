import {
  newId,
  postJournalEntry,
  postJournalEntriesInTransaction,
  registerDocument,
  type PrismaClient,
} from "@niho-finance/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findIntegrationByKey } from "@niho-finance/db";
import { entryOperations } from "../src/operations/entries";
import { runOperation } from "../src/run";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { createFiscalYear, seededRefs } from "../../db/test/support/refs";
import { countRows, newIntegration, setExternalApi, testApi } from "./support/api";

describe.skipIf(!hasTestDatabase)("API: 取引", () => {
  let db: PrismaClient;
  let api: ReturnType<typeof testApi>;
  let payrollKey: string;
  let key: string;
  let partnerId: string;
  const entryDate = "2361-07-01";
  const scopes = ["entries:read", "entries:write", "partners:write"];
  const journal = {
    entryDate,
    description: "消耗品の未払",
    lines: [
      {
        side: "debit",
        accountCode: "5330",
        segmentCode: "corporate",
        taxCategoryCode: "purchase_10",
        amount: 2000,
      },
      { side: "credit", accountCode: "2110", taxCategoryCode: "na", amount: 2000 },
    ],
  };
  beforeAll(async () => {
    db = testPrisma();
    await createFiscalYear(db, {
      no: 561,
      startDate: "2361-04-01",
      endDate: "2362-03-31",
      lockedThrough: "2361-06-30",
    });
    await setExternalApi(db, true);
    api = testApi(db);
    key = (await newIntegration(db, "取引の検査", scopes)).key;
    api.useKey(key);
    payrollKey = (await newIntegration(db, "給与の検査", [...scopes, "payroll:read"])).key;
    partnerId = (
      await api.call("POST", "/partners", {
        body: { name: "架空商店", kind: "both", externalId: "C-56" },
      })
    ).body.id;
  });
  afterAll(() => setExternalApi(db, false));
  it("同時の送り直しは一件だけ。取消後に番号を再利用しても履歴が残る", async () => {
    const body = { ...journal, externalId: "J-1", partnerExternalId: "C-56" };
    const request = { once: newId(), body };
    const [first, second] = await Promise.all([
      api.call("POST", "/entries/journal", request),
      api.call("POST", "/entries/journal", request),
    ]);
    expect(first.status).toBe(201);
    expect(second.body).toEqual(first.body);
    const { id } = first.body;
    expect(
      await db.journalEntry.count({
        where: { fiscalYear: { no: 561 }, description: journal.description },
      }),
    ).toBe(1);
    expect((await api.call("POST", "/entries/journal", { body })).body).toMatchObject({
      code: "duplicate_external_id",
      existingId: id,
    });
    expect((await api.call("GET", "/entries/" + id)).body).toMatchObject({
      externalId: "J-1",
      lines: [
        { accountCode: "5330", segmentCode: "corporate", partnerId },
        { accountCode: "2110" },
      ],
    });
    const cancelled = await api.call("POST", "/entries/" + id + "/void", {
      body: { reason: "二重計上" },
    });
    expect(cancelled.status).toBe(200);
    expect((await api.call("GET", "/entries/" + cancelled.body.id)).body).toMatchObject({
      reversalOfId: id,
    });
    expect((await api.call("POST", "/entries/journal", { body })).status).toBe(201);
    expect((await api.call("GET", "/entries?externalId=J-1")).body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, status: "voided" })]),
    );
    expect((await api.call("GET", "/entries/" + id)).body).toMatchObject({
      reversalId: cancelled.body.id,
      externalId: "J-1",
    });
  });
  it("未収の期日を登録し、元の記録から取り消すよう案内する", async () => {
    const body = {
      entryDate,
      description: "未収の売上",
      partnerId,
      type: "income",
      accountCode: "4040",
      segmentCode: "corporate",
      taxCategoryCode: "sales_10",
      amount: 1100,
      dueDate: "2361-07-31",
    };
    const created = await api.call("POST", "/entries/income-expense", { body });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect(await db.manualOpenTrade.count({ where: { journalEntryId: id } })).toBe(1);
    expect(
      (await api.call("POST", "/entries/" + id + "/void", { body: { reason: "誤り" } })).status,
    ).toBe(422);
  });
  it("締め・貸借不一致・業務の途中の失敗で仕訳、監査、番号、キーが残らない", async () => {
    const before = { ...(await countRows(db)), entries: await db.journalEntry.count() };
    const once = newId();
    const caller = await findIntegrationByKey(db, key);
    const op = entryOperations.operations.find((item) => item.name === "entries.create_journal");
    if (!caller || !op || op.method === "GET") throw new Error("missing journal operation");
    await expect(
      runOperation(
        db,
        {
          ...op,
          async run(...args: Parameters<typeof op.run>) {
            await op.run(...args);
            throw new Error("after posting");
          },
        },
        {
          caller,
          readInput: () => ({ ...journal, externalId: "J-rollback" }),
          idempotencyKey: once,
          now: new Date(),
        },
      ),
    ).rejects.toThrow("after posting");
    const send = (body: unknown) => api.call("POST", "/entries/journal", { once, body });
    expect(await send({ ...journal, entryDate: "2361-06-20" })).toMatchObject({
      status: 409,
      body: { code: "period_closed" },
    });
    expect(
      await send({ ...journal, lines: [journal.lines[0], { ...journal.lines[1], amount: 100 }] }),
    ).toMatchObject({ status: 422, body: { code: "rejected" } });
    expect(
      await send({
        ...journal,
        externalId: "J-fail",
        lines: [{ ...journal.lines[0], accountCode: "X" }, journal.lines[1]],
      }),
    ).toMatchObject({ status: 422, body: { errors: [{ field: "lines.0.accountCode" }] } });
    expect({ ...(await countRows(db)), entries: await db.journalEntry.count() }).toEqual(before);
  });
  it("証憑を更新して紐づけ、登録済みの証憑の再利用を断る", async () => {
    const { document } = await registerDocument(
      db,
      {
        storageKey: "documents/2561/07/" + newId() + ".pdf",
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 1024,
        originalName: "架空の領収書.pdf",
        source: "upload",
        kind: "receipt",
      },
      { actor: "system" },
    );
    const body = {
      entryDate,
      description: "架空の支出",
      type: "expense",
      partnerId,
      accountCode: "5330",
      segmentCode: "corporate",
      taxCategoryCode: "purchase_10",
      amount: 1100,
      dueDate: "2361-07-31",
      documentId: document.id,
    };
    const send = () => api.call("POST", "/entries/income-expense", { body });
    const created = await send();
    expect(created.status).toBe(201);
    expect(await db.document.findUnique({ where: { id: document.id } })).toMatchObject({
      txnDate: new Date(entryDate),
      amount: 1100n,
      partnerId,
      note: body.description,
    });
    expect(
      await db.documentLink.count({
        where: { documentId: document.id, journalEntryId: created.body.id },
      }),
    ).toBe(1);
    expect((await send()).status).toBe(422);
    expect(await db.journalEntry.count({ where: { description: body.description } })).toBe(1);
  });
  it("給与の明細を伏せ、絞り込みと取消を制限する", async () => {
    const refs = await seededRefs(db);
    const row = await postJournalEntry(
      db,
      {
        entryDate,
        kind: "normal",
        sourceKind: "payroll",
        sourceId: newId(),
        description: "架空の給与",
        lines: [
          {
            side: "debit",
            accountId: refs.account("2100"),
            amount: 500n,
            taxCategoryCode: "na",
            taxAmount: 0n,
            partnerId,
          },
          {
            side: "credit",
            accountId: refs.account("2110"),
            amount: 500n,
            taxCategoryCode: "na",
            taxAmount: 0n,
          },
        ],
      },
      { actor: "system" },
    );
    const get = (path: string, key?: string) => api.call("GET", path, { key });
    const path = "/entries/" + row.id;
    const hidden = { entryDate, no: row.no, status: "posted", restricted: true };
    expect((await get(path)).body).toEqual(hidden);
    expect((await get(path, payrollKey)).body).toMatchObject({
      restricted: false,
      description: "架空の給与",
      lines: [{ amount: 500 }, { amount: 500 }],
    });
    const list = "/entries?from=" + entryDate + "&to=" + entryDate + "&limit=1";
    const page = (await get(list)).body;
    expect(page.items).toEqual([hidden]);
    expect(page.next).toBe((await get(list, payrollKey)).body.next);
    for (const query of ["accountCode=2100", "partnerId=" + partnerId]) {
      expect((await get("/entries?" + query)).body.items).not.toContainEqual(hidden);
      expect((await get("/entries?" + query, payrollKey)).body.items).toContainEqual(
        expect.objectContaining({ id: row.id }),
      );
    }
    const denied = await api.call("POST", path + "/void", { body: { reason: "誤り" } });
    expect(denied).toMatchObject({
      status: 422,
      body: {
        detail: "給与に関わる取引は給与の画面で取り消してください",
      },
    });
    expect((await get(list + "&after=" + row.id)).body.items).toHaveLength(1);
    const missingCursor = await get(list + "&after=" + newId());
    expect(missingCursor.body).toMatchObject({
      detail: "続きの位置が見つかりません。after を付けずに読み直してください",
    });
    expect((await get(list + "&partnerId=" + partnerId + "&after=" + row.id)).status).toBe(400);
    for (const key of [undefined, payrollKey])
      expect(
        (await api.call("POST", path + "/void", { key, body: { reason: "誤り" } })).status,
      ).toBe(422);
  });
  it("同日 1,003 件を番号の降順で重複なく読む", async () => {
    const date = "2361-09-01";
    const refs = await seededRefs(db);
    const year = await db.fiscalYear.findFirstOrThrow({ where: { no: 561 } });
    const entry = {
      entryDate: date,
      kind: "normal",
      sourceKind: "manual",
      description: "架空のまとめ登録",
      lines: [
        {
          side: "debit",
          accountId: refs.account("2100"),
          amount: 500n,
          taxCategoryCode: "na",
          taxAmount: 0n,
        },
        {
          side: "credit",
          accountId: refs.account("2110"),
          amount: 500n,
          taxCategoryCode: "na",
          taxAmount: 0n,
        },
      ],
    } as const;
    const inserted = await db.$transaction(
      (tx) =>
        postJournalEntriesInTransaction(
          tx,
          year,
          Array.from({ length: 1003 }, () => entry),
          "system",
        ),
      { timeout: 30000 },
    );
    const path = "/entries?from=" + date + "&to=" + date + "&limit=100";
    const ids: string[] = [];
    let next: string | null = null;
    do {
      const page = await api.call("GET", path + (next ? "&after=" + next : ""));
      expect(page.status).toBe(200);
      ids.push(...page.body.items.map((item) => item.id));
      next = page.body.next;
      if (next) expect(next).toBe(ids.at(-1));
      expect(ids.length).toBeLessThanOrEqual(inserted.length);
    } while (next);
    expect(ids).toEqual(inserted.map((row) => row.id).reverse());
    expect((await api.call("GET", path + "&after=" + newId())).status).toBe(400);
  });
});
