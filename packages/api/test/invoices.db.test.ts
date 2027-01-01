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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  const issueDate = "2562-07-01";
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
      startDate: "2562-04-01",
      endDate: "2563-03-31",
      lockedThrough: "2562-06-30",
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
    expect((await api.call("PATCH", path, { body: { issueDate: "2562-06-01" } })).status).toBe(200);
    expect(await api.call("POST", path + "/issue", { body: {} })).toMatchObject({
      status: 409,
      body: { code: "period_closed" },
    });
    expect((await api.call("GET", path)).body).toMatchObject({ status: "draft" });
  });
  it("領収書を下書きし、同じ ID で発行する", async () => {
    const date = "2026-06-01";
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
            storageKey: "documents/2562/07/" + newId() + ".pdf",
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
    const job = () =>
      savePendingInvoicePdfs(db, async (kind, key) =>
        kind === "invoice" && key === id ? keep() : null,
      );
    await Promise.all([job(), keep()]);
    await job();
    expect(saves).toBe(1);
    expect(await db.documentLink.count({ where: { invoiceId: id } })).toBe(1);
    expect((await api.call("GET", "/invoices/" + id)).body).toMatchObject({ pdf: "ready" });
  });
});
