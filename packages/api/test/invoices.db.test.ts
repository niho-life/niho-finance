// Requires features: invoicing
import { randomBytes } from "node:crypto";
import {
  newId,
  registerDocument,
  saveIssuedPdf,
  savePendingInvoicePdfs,
  setCompanyFeature,
  setDocumentApprovalTypes,
  type PrismaClient,
} from "@niho-finance/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { createFiscalYear } from "../../db/test/support/refs";
import { newIntegration, setExternalApi, testApi } from "./support/api";

describe.skipIf(!hasTestDatabase)("API: 請求書類", () => {
  let db: PrismaClient;
  let api: ReturnType<typeof testApi>;
  let partnerId: string;
  let walletId: string;
  const actor = "owner@example.com";
  const issueDate = "2363-07-01";
  const draft = () => ({
    docType: "invoice",
    partnerId,
    issueDate,
    pricesIncludeTax: true,
    externalId: newId(),
    lines: [{ name: "作業", quantity: "1.5", unitPrice: "2000", taxCategoryCode: "sales_10" }],
  });
  beforeAll(async () => {
    db = testPrisma();
    await createFiscalYear(db, {
      no: 562,
      startDate: "2363-04-01",
      endDate: "2364-03-31",
      lockedThrough: "2363-06-30",
    });
    await setExternalApi(db, true);
    api = testApi(db);
    api.useKey(
      (await newIntegration(db, "請求の検査", ["invoices:read", "invoices:write", "entries:write"]))
        .key,
    );
    partnerId = (await db.partner.findFirstOrThrow({ where: { name: "架空デザイン合同会社" } })).id;
    walletId = (await db.wallet.findFirstOrThrow({ where: { name: "架空銀行 普通" } })).id;
  });
  afterAll(() => setExternalApi(db, false));
  it("品目を登録・検索・変更し、同じ要求は一度だけ反映する", async () => {
    const path = "/invoice-items";
    const body = {
      name: "架空の保守 " + newId(),
      taxCategoryCode: "sales_10",
      unitPrice: "100",
      pricesIncludeTax: false,
    };
    const request = { body, once: newId() };
    const created = await api.call("POST", path, request);
    expect(created.status).toBe(201);
    expect((await api.call("POST", path, request)).body).toEqual(created.body);
    const id = created.body.id;
    const patch = { body: { isActive: false, unitPrice: "200" }, once: newId() };
    expect((await api.call("PATCH", path + "/" + id, patch)).status).toBe(200);
    expect((await api.call("PATCH", path + "/" + id, patch)).status).toBe(200);
    expect((await api.call("GET", path + "/" + id)).body).toMatchObject({ ...body, ...patch.body });
    expect(
      (await api.call("GET", path + "?query=" + encodeURIComponent(body.name))).body.items,
    ).toHaveLength(1);
    expect(await db.auditLog.count({ where: { entity: "invoice_item", entityId: id } })).toBe(2);
    const { key } = await newIntegration(db, "架空の閲覧先", ["invoices:read"]);
    expect(
      (await api.call("PATCH", path + "/" + id, { key, body: { isActive: true } })).body.code,
    ).toBe("insufficient_scope");
  });

  it("下書きの一部を直し、発行と入金で仕訳を一つずつ登録する", async () => {
    const body = draft();
    const request = { body, once: newId() };
    const created = await api.call("POST", "/invoices", request);
    expect(created.status).toBe(201);
    const id = created.body.id;
    const path = "/invoices/" + id;
    expect((await api.call("POST", "/invoices", request)).body).toEqual(created.body);
    expect((await api.call("POST", "/invoices", { body })).body).toMatchObject({
      code: "duplicate_external_id",
      existingId: id,
    });
    expect((await api.call("PATCH", path, { body: { title: "架空の売上" } })).status).toBe(200);
    expect((await api.call("GET", path)).body).toMatchObject({
      title: "架空の売上",
      total: 3000,
      pdf: null,
      lines: [{ quantity: "1.5", unitPrice: "2000" }],
    });
    const count = () => db.journalEntry.count({ where: { sourceKind: "invoice", sourceId: id } });
    expect(await count()).toBe(0);
    const issue = { body: {}, once: newId() };
    for (let i = 0; i < 2; i++)
      expect((await api.call("POST", path + "/issue", issue)).status).toBe(200);
    expect(await count()).toBe(1);
    expect((await api.call("PATCH", path, { body: { title: "変更" } })).status).toBe(422);
    expect(
      (await api.call("GET", "/invoices?unpaid=true&externalId=" + body.externalId)).body.items,
    ).toMatchObject([{ id, balance: 3000 }]);
    expect((await api.call("GET", path)).body).toMatchObject({
      pdf: "preparing",
      rates: [{ amountInclusive: 3000 }],
    });
    const payment = { body: { paidOn: issueDate, walletId, amount: 3000 }, once: newId() };
    for (let i = 0; i < 2; i++)
      expect((await api.call("POST", path + "/payments", payment)).status).toBe(200);
    expect(await count()).toBe(2);
    expect((await api.call("GET", path)).body).toMatchObject({
      status: "paid",
      balance: 0,
      payments: [{ amount: 3000 }],
    });
    for (const row of await db.journalEntry.findMany({ where: { sourceId: id } }))
      expect(
        (await api.call("POST", "/entries/" + row.id + "/void", { body: { reason: "誤り" } }))
          .status,
      ).toBe(422);
  });
  it("承認が必要な書類と締めた期間の発行を断る", async () => {
    const created = await api.call("POST", "/invoices", { body: draft() });
    const path = "/invoices/" + created.body.id;
    await setDocumentApprovalTypes(db, ["invoice"], actor);
    try {
      expect((await api.call("POST", path + "/issue", { body: {} })).status).toBe(422);
    } finally {
      await setDocumentApprovalTypes(db, [], actor);
    }
    expect((await api.call("PATCH", path, { body: { issueDate: "2363-06-01" } })).status).toBe(200);
    expect(await api.call("POST", path + "/issue", { body: {} })).toMatchObject({
      status: 409,
      body: { code: "period_closed" },
    });
    expect((await api.call("GET", path)).body).toMatchObject({ status: "draft" });
  });
  it("領収書を下書きし、同じ ID で発行する", async () => {
    const date = "2026-12-01";
    const body = {
      docType: "receipt",
      partnerId,
      issueDate: date,
      receivedOn: date,
      transactionDate: date,
      amounts: [{ taxCategoryCode: "sales_10", amount: 1100 }],
    };
    const created = await api.call("POST", "/invoices", { body });
    expect(created.status).toBe(201);
    const path = "/invoices/" + created.body.id;
    expect((await api.call("PATCH", path, { body: { proviso: "作業代" } })).status).toBe(200);
    expect((await api.call("POST", path + "/issue", { body: {} })).status).toBe(200);
    expect((await api.call("GET", path)).body).toMatchObject({
      docType: "receipt",
      status: "issued",
      total: 1100,
      proviso: "作業代",
    });
  });
  it("大きすぎる行と合計は作成・変更のどちらでも保存しない", async () => {
    const line = { ...draft().lines[0], quantity: "1", unitPrice: "600000000000000" };
    const receipt = {
      docType: "receipt",
      partnerId,
      issueDate,
      receivedOn: issueDate,
      transactionDate: issueDate,
      amounts: [{ amount: 600_000_000_000_000, taxCategoryCode: "sales_10" }],
    };
    for (const [body, patch] of [
      [draft(), { lines: [{ ...line, quantity: "2" }] }],
      [draft(), { lines: [line, line] }],
      [draft(), { pricesIncludeTax: false, lines: [{ ...line, unitPrice: "999999999999999" }] }],
      [
        receipt,
        {
          amounts: [
            ...receipt.amounts,
            { amount: 600_000_000_000_000, taxCategoryCode: "sales_8r" },
          ],
        },
      ],
    ] as const) {
      const before = (await db.invoice.count()) + (await db.apiReceiptDraft.count());
      expect(await api.call("POST", "/invoices", { body: { ...body, ...patch } })).toMatchObject({
        status: 422,
        body: { code: "rejected" },
      });
      expect((await db.invoice.count()) + (await db.apiReceiptDraft.count())).toBe(before);
      const created = await api.call("POST", "/invoices", { body });
      expect(created.status).toBe(201);
      const path = "/invoices/" + created.body.id;
      const original = await api.call("GET", path);
      expect((await api.call("PATCH", path, { body: patch })).status).toBe(422);
      expect((await api.call("GET", path)).body).toEqual(original.body);
    }
    const raw = JSON.stringify(receipt).replace("600000000000000", "9007199254740992");
    expect((await api.call("POST", "/invoices", { body: raw })).status).toBe(400);
    expect((await api.call("GET", "/invoices")).status).toBe(200);
  });

  it("同日 1,000 件超の請求書・領収書・下書きを発行日と ID の降順で一度ずつ読む", async () => {
    const date = "2026-12-02";
    const partnerId = newId();
    await db.partner.create({ data: { id: partnerId, name: "架空の一覧", kind: "customer" } });
    const bulkIds = Array.from({ length: 903 }, () => newId());
    const invoice = await api.call("POST", "/invoices", {
      body: { ...draft(), partnerId, issueDate: date },
    });
    expect(invoice.status).toBe(201);
    const receipt = {
      docType: "receipt",
      issueDate: date,
      receivedOn: date,
      transactionDate: date,
      partnerId,
      amounts: [{ taxCategoryCode: "sales_10", amount: 1100 }],
    };
    const issued = await api.call("POST", "/invoices", { body: receipt });
    expect(
      (await api.call("POST", "/invoices/" + issued.body.id + "/issue", { body: {} })).status,
    ).toBe(200);
    const pending = await api.call("POST", "/invoices", {
      body: { ...receipt, issueDate: "2026-12-03" },
    });
    expect(
      (await api.call("PATCH", "/invoices/" + pending.body.id, { body: { issueDate: date } }))
        .status,
    ).toBe(200);
    // The receipt draft is the last row of the first page and the receipt starts the second.
    bulkIds.push(...Array.from({ length: 99 }, () => newId()));
    await db.$executeRaw`
      INSERT INTO invoice (id, doc_type, number, partner_id, issue_date, lines,
        subtotal_by_rate, tax_by_rate, total, prices_include_tax, updated_at)
      SELECT generated.id, doc_type,
        'INV-draft-' || generated.id, partner_id, issue_date, lines,
        subtotal_by_rate, tax_by_rate, total, prices_include_tax, now()
      FROM invoice CROSS JOIN unnest(${bulkIds}::text[]) AS generated(id)
      WHERE invoice.id = ${invoice.body.id}
    `;
    const path = "/invoices?from=" + date + "&to=" + date + "&partnerId=" + partnerId;
    const expected = [invoice.body.id, issued.body.id, pending.body.id, ...bulkIds]
      .sort()
      .reverse();
    const ids: string[] = [];
    let next: string | null = null;
    do {
      const page = await api.call("GET", path + "&limit=100" + (next ? "&after=" + next : ""));
      expect(page.status).toBe(200);
      ids.push(...page.body.items.map((item) => item.id));
      next = page.body.next;
      if (next) expect(next).toBe(ids.at(-1));
      expect(ids.length).toBeLessThanOrEqual(expected.length);
    } while (next);
    expect(ids).toEqual(expected);
    expect(ids.slice(99, 101)).toEqual([pending.body.id, issued.body.id]);
    for (const [status, id] of [
      ["issued", issued.body.id],
      ["draft", pending.body.id],
    ]) {
      const page = await api.call("GET", path + "&docType=receipt&status=" + status);
      expect(page.body.items).toMatchObject([{ id }]);
    }
    expect((await api.call("GET", path + "&docType=receipt&after=" + invoice.body.id)).status).toBe(
      400,
    );
    expect((await api.call("GET", path + "&unpaid=true")).body.items).toEqual([]);
    expect((await api.call("GET", path + "&unpaid=false&limit=1")).body.items).toMatchObject([
      { id: expected[0] },
    ]);
  });
  it("請求が切なら操作と保管を止める", async () => {
    await setCompanyFeature(db, "invoicing", false, { actor });
    try {
      expect(await api.call("GET", "/invoices")).toMatchObject({
        status: 403,
        body: { code: "feature_disabled" },
      });
      expect((await api.call("POST", "/invoices", { body: draft() })).status).toBe(403);
      expect(
        await savePendingInvoicePdfs(db, () => Promise.reject(new Error("unexpected save"))),
      ).toEqual({ skipped: true });
    } finally {
      await setCompanyFeature(db, "invoicing", true, { actor });
    }
  });
  it("控えのジョブは古い未保管分から一度に 20 件だけ選び、失敗分も再試行する", async () => {
    const bulkIds = Array.from({ length: 25 }, () => newId());
    await db.$executeRaw`
      INSERT INTO invoice (id, doc_type, number, partner_id, issue_date, lines,
        subtotal_by_rate, tax_by_rate, total, status, issued_at, updated_at)
      SELECT id, 'quote',
        'Q-' || id, ${partnerId}, '2026-12-03', '[]', '{}', '{}', 1000,
        'issued', now() - interval '3 minutes', now()
      FROM unnest(${bulkIds}::text[]) AS generated(id)
    `;
    const seen = new Set<string>();
    for (let attempt = 0; attempt < 3 && seen.size <= 20; attempt++) {
      const batch = new Set<string>();
      expect(
        await savePendingInvoicePdfs(db, (_, id) => {
          batch.add(id);
          seen.add(id);
          return Promise.resolve(null);
        }),
      ).toMatchObject({ failed: 20, saved: 0 });
      expect(batch.size).toBe(20);
    }
    expect(seen.size).toBeGreaterThan(20);
  });
  it("画面との競合とジョブの再実行でも控えは一つ", async () => {
    const {
      body: { id },
    } = await api.call("POST", "/invoices", { body: draft() });
    expect((await api.call("POST", "/invoices/" + id + "/issue", { body: {} })).status).toBe(200);
    let saves = 0;
    const keep = () =>
      saveIssuedPdf(db, "invoice", id, { actor }, async (tx) => {
        saves++;
        const saved = await registerDocument(
          tx,
          {
            storageKey: "documents/2363/07/" + newId() + ".pdf",
            sha256: randomBytes(32).toString("hex"),
            mime: "application/pdf",
            byteSize: 2048,
            originalName: "架空の請求書.pdf",
            source: "generated",
            kind: "invoice_out",
          },
          { actor },
        );
        return { documentId: saved.document.id };
      });
    const job = async () => {
      const pending = new Set<string>();
      await savePendingInvoicePdfs(db, (_, key) => {
        pending.add(key);
        return Promise.resolve(null);
      });
      return pending;
    };
    const issuedAt = (await db.invoice.findUniqueOrThrow({ where: { id } })).issuedAt!;
    const clock = vi.spyOn(Date, "now").mockReturnValue(issuedAt.getTime() + 119_999);
    try {
      expect(await job()).not.toContain(id);
      expect(saves).toBe(0);
      clock.mockReturnValue(issuedAt.getTime() + 120_000);
      const results = await Promise.all([keep(), keep()]);
      expect(results[0]).toBe(results[1]);
      expect(await job()).not.toContain(id);
    } finally {
      clock.mockRestore();
    }
    expect(saves).toBe(1);
    expect(await db.documentLink.count({ where: { invoiceId: id } })).toBe(1);
    const { pdfDocumentId } = await db.invoice.findUniqueOrThrow({ where: { id } });
    expect((await api.call("GET", "/invoices/" + id)).body).toMatchObject({
      pdf: "ready",
      pdfDocumentId,
    });
  });
});
