// Requires features: books invoicing payroll
import {
  appendAuditLog,
  cancelInvoicePayment,
  createPartner,
  eraseChanges,
  newId,
  updateIntegration,
  voidInvoice,
  type AuditEntry,
  type PrismaClient,
  type Tx,
} from "@niho-finance/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { createFiscalYear } from "../../db/test/support/refs";
import { lockSettings } from "../../db/src/transaction";
import { newIntegration, setExternalApi, testApi } from "./support/api";

const actor = "owner@example.com";
const scopes = [
  "partners:read",
  "partners:write",
  "entries:read",
  "entries:write",
  "invoices:read",
  "invoices:write",
];
const partner = (entityId: string): AuditEntry => ({
  actor,
  action: "partner.create",
  entity: "partner",
  entityId,
  after: { id: entityId },
});

describe.skipIf(!hasTestDatabase)("API: 変化", () => {
  let db: PrismaClient;
  let api: ReturnType<typeof testApi>;
  let reader: { key: string; id: string };
  let payroll: string;
  let limited: string;
  let writer: string;
  let partnerId: string;
  const issueDate = "2371-07-01";
  const latest = async () => {
    const result = await api.call("GET", "/changes/latest");
    expect(result.status).toBe(200);
    expect(Object.keys(result.body)).toEqual(["next"]);
    expect(typeof result.body.next).toBe("string");
    return result.body.next!;
  };
  const page = (after: string, key?: string, limit = 100) =>
    api.call("GET", "/changes?after=" + after + "&limit=" + limit, { key });

  beforeAll(async () => {
    db = testPrisma();
    api = testApi(db);
    await createFiscalYear(db, { no: 571, startDate: "2371-04-01", endDate: "2372-03-31" });
    await setExternalApi(db, true);
    reader = await newIntegration(db, "架空の読取先", scopes);
    api.useKey(reader.key);
    payroll = (await newIntegration(db, "給与の確認", ["entries:read", "payroll:read"])).key;
    limited = (await newIntegration(db, "設定の確認", ["settings:read"])).key;
    writer = (await newIntegration(db, "登録専用", ["partners:write"])).key;
    partnerId = (await db.partner.findFirstOrThrow({ where: { name: "架空デザイン合同会社" } })).id;
  });
  afterAll(() => setExternalApi(db, false));

  it("外部連携が切、連携先なし、権限なしでは監査だけ残る", async () => {
    const ids = [newId(), newId(), newId(), newId()];
    const rollback = new Error("rollback");
    await expect(
      db.$transaction(async (tx) => {
        await tx.company.updateMany({ data: { externalApiEnabled: false } });
        await appendAuditLog(tx, partner(ids[0]!));
        await tx.company.updateMany({ data: { externalApiEnabled: true } });
        await tx.integration.updateMany({ data: { isActive: false } });
        await appendAuditLog(tx, partner(ids[1]!));
        await tx.integration.updateMany({
          where: { scopes: { has: "partners:write" } },
          data: { isActive: true, scopes: ["partners:write"] },
        });
        await appendAuditLog(tx, partner(ids[2]!));
        await tx.integration.update({
          where: { id: reader.id },
          data: { scopes: ["entries:read"] },
        });
        await appendAuditLog(tx, {
          actor,
          entity: "journal_entry",
          entityId: ids[3]!,
          action: "journal_entry.post",
          after: { kind: "normal", status: "posted", sourceKind: "payroll" },
        });
        expect(await tx.auditLog.count({ where: { entityId: { in: ids } } })).toBe(4);
        expect(await tx.changeEvent.count({ where: { entityId: { in: ids } } })).toBe(0);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await api.call("GET", "/changes/latest", { key: writer })).toMatchObject({
      status: 403,
      body: { code: "insufficient_scope" },
    });
  });

  it("各変化が一度だけ残り、後続の失敗で監査とともに戻る", async () => {
    const id = newId();
    const invoice = { actor, entity: "invoice", entityId: id };
    const entry = { actor, entity: "journal_entry", entityId: id };
    const payment = { id: "payment", cancelledAt: null };
    const logs: AuditEntry[] = [
      partner(id),
      { ...partner(id), action: "partner.update", before: { name: "旧" }, after: { name: "新" } },
      {
        ...entry,
        action: "journal_entry.post",
        after: { kind: "normal", status: "posted", sourceKind: "manual" },
      },
      {
        ...entry,
        action: "journal_entry.void",
        before: { status: "posted" },
        after: { status: "voided", reversalEntryId: "r" },
      },
      {
        ...invoice,
        action: "invoice.issue",
        before: { status: "draft" },
        after: { status: "issued" },
      },
      {
        ...invoice,
        action: "invoice.pay",
        before: { remaining: 1n },
        after: { ...payment, remaining: 0n },
      },
      {
        ...invoice,
        action: "invoice.cancel_payment",
        before: { payment },
        after: { payment: { ...payment, cancelledAt: "2027-01-01T00:00:00Z" } },
      },
      {
        ...invoice,
        action: "invoice.void",
        before: { status: "issued" },
        after: { status: "void" },
      },
    ];
    const separate = newId();
    const targets = { entityId: { in: [id, separate] } };
    const write = async (tx: Tx) => {
      await appendAuditLog(tx, { ...logs[1]!, entityId: separate });
      for (const log of [...logs, ...logs]) await appendAuditLog(tx, log);
    };
    const rollback = new Error("rollback");
    await expect(
      db.$transaction(async (tx) => {
        await write(tx);
        expect(await tx.changeEvent.count({ where: targets })).toBe(9);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await db.auditLog.count({ where: targets })).toBe(0);
    expect(await db.changeEvent.count({ where: targets })).toBe(0);
    await db.$transaction(write);

    const rows = await db.changeEvent.findMany({
      where: targets,
      orderBy: { name: "asc" },
    });
    expect(rows.map((row) => row.name)).toEqual([
      "entry.posted",
      "entry.voided",
      "invoice.issued",
      "invoice.paid",
      "invoice.payment_cancelled",
      "invoice.payment_recorded",
      "invoice.voided",
      "partner.created",
      "partner.updated",
    ]);
    expect(rows.find((row) => row.name === "partner.updated")?.entityId).toBe(separate);
    expect(rows.every((row) => row.position === null)).toBe(true);
  });

  it("変化の記録に失敗すると業務の書き込みも監査も戻る", async () => {
    const name = "架空の登録失敗" + newId();
    const count = await db.auditLog.count();
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`ALTER TABLE change_event ADD CONSTRAINT reject_change CHECK (false) NOT VALID`;
        await createPartner(tx, { name, kind: "customer" }, { actor });
      }),
    ).rejects.toThrow(/reject_change/);
    expect(await db.partner.count({ where: { name } })).toBe(0);
    expect(await db.auditLog.count()).toBe(count);
  });

  it("先に書いて後で確定する取引を飛ばさず、同時の読み出しでも採番は一度", async () => {
    const start = await latest();
    const late = newId();
    const early = newId();
    let release!: () => void;
    let ready!: () => void;
    const written = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = db.$transaction(async (tx) => {
      await appendAuditLog(tx, partner(late));
      ready();
      await wait;
    });
    await Promise.race([written, pending]);
    let next: string;
    try {
      await db.$transaction((tx) => appendAuditLog(tx, partner(early)));
      const first = await page(start);
      expect(first.body).toMatchObject({ data: [{ entityId: early }], hasMore: false });
      next = first.body.next!;
    } finally {
      release();
      await pending;
    }
    const [a, b] = await Promise.all([page(next), page(next)]);
    expect(a.body).toEqual(b.body);
    expect(a.body).toMatchObject({ data: [{ entityId: late }], hasMore: false });
    const rows = await db.changeEvent.findMany({
      where: { entityId: { in: [late, early] } },
      orderBy: { position: "asc" },
    });
    expect(rows.map((row) => row.entityId)).toEqual([early, late]);
    expect(rows[1]!.position).toBe(rows[0]!.position! + 1n);
    expect((await page(a.body.next!)).body).toEqual({
      data: [],
      next: a.body.next,
      hasMore: false,
    });
  });

  it("現在の権限、給与、連携先の番号で絞り、空のページも進める", async () => {
    const start = await latest();
    const id = newId();
    await appendAuditLog(db, {
      actor,
      action: "journal_entry.post",
      entity: "journal_entry",
      entityId: id,
      after: { status: "posted", kind: "normal", sourceKind: "payroll" },
    });
    const created = await api.call("POST", "/partners", {
      body: { name: "架空の変化商店", kind: "customer", externalId: "P-557" },
    });
    expect(created.status).toBe(201);
    const first = await page(start, reader.key, 1);
    expect(first.body).toMatchObject({ data: [], hasMore: true });
    expect(first.body.next).not.toBe(start);
    expect((await page(first.body.next!)).body).toMatchObject({
      data: [
        {
          name: "partner.created",
          entityId: created.body.id,
          externalId: "P-557",
          relatedId: null,
        },
      ],
    });
    expect((await page(start, payroll)).body).toMatchObject({
      data: [{ name: "entry.posted", entityId: id, externalId: null }],
    });
    expect((await page(start, limited)).body).toEqual({
      data: [],
      next: await latest(),
      hasMore: false,
    });
    const update = (allowed: string[]) =>
      updateIntegration(db, { id: reader.id, name: "架空の読取先", scopes: allowed }, { actor });
    try {
      await update(["partners:read", "entries:read", "payroll:read"]);
      expect((await page(start)).body).toMatchObject({
        data: [{ entityId: id }, { entityId: created.body.id }],
      });
      await update(["entries:read"]);
      expect((await page(start)).body).toMatchObject({ data: [], hasMore: false });
    } finally {
      await update(scopes);
    }
    await db.partner.delete({ where: { id: created.body.id } });
  });

  it("順番を待つ間に外された権限では、その後の給与の変化を返さない", async () => {
    const start = await latest();
    const id = newId();
    const update = (allowed: string[]) =>
      updateIntegration(db, { id: reader.id, name: "架空の読取先", scopes: allowed }, { actor });
    await update(["entries:read", "payroll:read"]);
    try {
      const waiting = await db.$transaction(async (tx) => {
        await lockSettings(tx, "changes");
        const answer = page(start);
        await vi.waitFor(async () => {
          const [lock] = await db.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database()))
              AS waiting`;
          expect(lock!.waiting).toBe(true);
        });
        await update(["entries:read"]);
        await appendAuditLog(db, {
          actor,
          action: "journal_entry.post",
          entity: "journal_entry",
          entityId: id,
          after: { status: "posted", kind: "normal", sourceKind: "payroll" },
        });
        return { answer };
      });
      expect((await waiting.answer).body).toMatchObject({ data: [], hasMore: false });
      expect(await db.changeEvent.count({ where: { entityId: id } })).toBe(1);
    } finally {
      await update(scopes);
    }
  });

  it("発行・一部入金・完済・取消・無効の変化", async () => {
    const walletId = (await db.wallet.findFirstOrThrow({ where: { name: "架空銀行 普通" } })).id;
    const draft = await api.call("POST", "/invoices", {
      body: {
        docType: "invoice",
        partnerId,
        issueDate,
        pricesIncludeTax: true,
        lines: [{ name: "作業", quantity: "1", unitPrice: "3000", taxCategoryCode: "sales_10" }],
      },
    });
    expect(draft.status).toBe(201);
    const id = draft.body.id;
    const path = "/invoices/" + id;
    const names = async () =>
      (
        await db.changeEvent.findMany({
          where: { entityId: id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      ).map((row) => row.name);
    expect(await names()).toEqual([]);
    expect((await api.call("POST", path + "/issue", { body: {} })).status).toBe(200);
    const pay = (amount: number) =>
      api.call("POST", path + "/payments", { body: { paidOn: issueDate, walletId, amount } });
    expect((await pay(1000)).status).toBe(200);
    expect(await names()).toEqual(["invoice.issued", "invoice.payment_recorded"]);
    expect((await pay(2000)).status).toBe(200);
    expect((await names()).sort()).toEqual([
      "invoice.issued",
      "invoice.paid",
      "invoice.payment_recorded",
      "invoice.payment_recorded",
    ]);
    const details = (await api.call("GET", path)).body as unknown as { payments: { id: string }[] };
    for (const payment of details.payments)
      await cancelInvoicePayment(db, id, { paymentId: payment.id, reason: "訂正" }, { actor });
    await voidInvoice(db, id, { reason: "取消" }, { actor });
    expect((await names()).slice(-3)).toEqual([
      "invoice.payment_cancelled",
      "invoice.payment_cancelled",
      "invoice.voided",
    ]);
  });

  it("30日の境界、全件削除後の再開、復元で世代が変わったときの410", async () => {
    const start = await latest();
    const id = newId();
    await appendAuditLog(db, partner(id));
    const end = await latest();
    const row = await db.changeEvent.findFirstOrThrow({ where: { entityId: id } });
    const boundary = row.createdAt.getTime() + 30 * 86_400_000;
    await eraseChanges(db, new Date(boundary));
    expect((await page(start)).status).toBe(200);
    await eraseChanges(db, new Date(boundary + 1));
    expect(await db.changeEvent.count()).toBe(0);
    expect(await page(start)).toMatchObject({ status: 410, body: { code: "cursor_expired" } });
    expect((await page(end)).body).toEqual({ data: [], next: end, hasMore: false });
    await appendAuditLog(db, partner(newId()));
    expect((await page(end)).body).toMatchObject({ data: [{ name: "partner.created" }] });
    const previous = await latest();
    await db.changeCursor.update({ where: { id: 1 }, data: { generation: newId() } });
    expect(await page(previous)).toMatchObject({ status: 410, body: { code: "cursor_expired" } });
  });
});
