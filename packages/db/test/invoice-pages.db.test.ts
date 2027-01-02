import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  attachInvoicePdf,
  attachReceiptPdf,
  cancelInvoicePayment,
  createInvoiceDraft,
  ensureInvoicePageUrl,
  getInvoiceDetail,
  getInvoiceReceipts,
  type InvoicePageContent,
  issueInvoice,
  issueReceipt,
  loadActionCenter,
  newId,
  processInvoicePageReceipts,
  recordInvoicePayment,
  registerDocument,
  renewInvoicePageUrl,
  stopInvoicePage,
  syncChangedInvoicePages,
  updateInvoicePageEnabled,
  voidInvoice,
  voidReceipt,
} from "../src";
import type { PrismaClient } from "../src/prisma";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const today = "2067-07-01";
const actor = "system";
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest();
const token = (url: string) => url.split("/").at(-1)!;
const pdf = Buffer.from("%PDF-fictional");
const readFile = vi.fn(() => Promise.resolve(pdf));
const options = { actor, readFile };

describe.skipIf(!hasTestDatabase)("invoice page, restricted login", () => {
  let db: PrismaClient;
  let owner: Client;
  let page: Pool;
  let partnerId: string;
  let walletId: string;
  const created: string[] = [];

  beforeAll(async () => {
    db = testPrisma();
    owner = new Client({ connectionString: process.env.DATABASE_URL });
    await owner.connect();
    const roles = await owner.query<{ rolname: string }>(
      "SELECT rolname FROM pg_roles WHERE rolname IN ('niho_finance_page','niho_finance_app','niho_finance_migrate')",
    );
    if (roles.rows.some((r) => r.rolname === "niho_finance_page"))
      throw new Error("Use a disposable test cluster without the page login");
    const url = new URL(process.env.DATABASE_URL!);
    url.username = "niho_finance_page";
    url.password = randomBytes(20).toString("hex");
    const env = {
      ...process.env,
      NIHO_FINANCE_PAGE_DATABASE_URL: url.href,
      NIHO_FINANCE_APP_DATABASE_URL: "",
    };
    for (const role of ["niho_finance_app", "niho_finance_migrate"]) {
      if (roles.rows.some((r) => r.rolname === role)) continue;
      await owner.query(`CREATE ROLE ${role} NOLOGIN`);
      created.push(role);
    }
    created.push("niho_finance_page");
    const root = resolve(import.meta.dirname, "../../..");
    execFileSync("bash", ["scripts/db/migrate.sh", root], { cwd: root, env, stdio: "pipe" });
    page = new Pool({ connectionString: url.href, max: 2 });
    vi.stubEnv("NIHO_FINANCE_PAGE_URL", "https://page.example.invalid");
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({
        active: "test",
        keys: { test: randomBytes(32).toString("base64url") },
      }),
    );
    await createFiscalYear(db, { no: 67, startDate: "2067-04-01", endDate: "2068-03-31" });
    partnerId = (
      await db.partner.create({
        data: {
          id: newId(),
          name: "架空受取商店",
          kind: "customer",
          email: "fictional@example.invalid",
        },
      })
    ).id;
    walletId = (await db.wallet.findFirstOrThrow({ where: { name: "架空銀行 普通" } })).id;
  }, 60000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await page?.end();
    for (const role of created) {
      await owner.query(`DROP OWNED BY ${role}`);
      await owner.query(`DROP ROLE ${role}`);
    }
    await owner?.end();
  });

  it("品目をアプリの権限で削除できない", async () => {
    const { rows } = await owner.query(
      "SELECT has_table_privilege('niho_finance_app','invoice_item','DELETE') AS remove, has_table_privilege('niho_finance_app','invoice_item','TRUNCATE') AS truncate",
    );
    expect(rows[0]).toEqual({ remove: false, truncate: false });
  });

  async function invoice() {
    const draft = await createInvoiceDraft(
      db,
      {
        docType: "invoice",
        partnerId,
        title: "架空の保守",
        issueDate: "2067-06-01",
        dueDate: "",
        recipientContactName: "非公開担当",
        internalMemo: "非公開メモ",
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines: [
          {
            date: "",
            name: "保守",
            quantity: "1",
            unit: "式",
            unitPrice: "100,000",
            taxCategoryCode: "sales_10",
          },
        ],
      },
      options,
    );
    return (await issueInvoice(db, draft.id, options)).id;
  }

  const pay = (id: string, amount = "110000") =>
    recordInvoicePayment(
      db,
      id,
      {
        paidOn: "2067-06-20",
        walletId,
        amount,
        fee: "0",
        walletTransactionId: "",
      },
      options,
    );
  const open = async (url: string) =>
    (
      await page.query<{
        content: InvoicePageContent;
        copied_at: Date;
        request_state: string | null;
      }>("SELECT * FROM invoice_page_open($1)", [hash(token(url))])
    ).rows[0];
  const request = (url: string, contact: string) =>
    page.query<{ accepted: boolean }>("SELECT * FROM invoice_page_request_receipt($1,$2)", [
      hash(token(url)),
      contact,
    ]);
  const file = async (url: string, kind: string) =>
    (
      await page.query<{ pdf: Buffer }>("SELECT * FROM invoice_page_file($1,$2)", [
        hash(token(url)),
        kind,
      ])
    ).rows[0]?.pdf;
  const sync = () => syncChangedInvoicePages(db, readFile);
  async function save(kind: "invoice" | "receipt", id: string) {
    const { document } = await registerDocument(
      db,
      {
        storageKey: `documents/2067/06/${newId()}.pdf`,
        sha256: hash(pdf).toString("hex"),
        mime: "application/pdf",
        byteSize: pdf.length,
        originalName: "架空の控え.pdf",
        source: "generated",
        kind: kind === "invoice" ? "invoice_out" : "other",
      },
      options,
    );
    const attach = kind === "invoice" ? attachInvoicePdf : attachReceiptPdf;
    await attach(db, id, { documentId: document.id }, options);
    return document.id;
  }

  it("denies every table operation, including on objects created after the grants", async () => {
    await owner.query(
      "CREATE TABLE page_future_test(id int); CREATE SEQUENCE page_future_seq; CREATE FUNCTION page_future_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    );
    const tables = await owner.query<{ name: string; col: string }>(`
      SELECT quote_ident(t.tablename) AS name, min(quote_ident(c.column_name)) AS col
      FROM pg_tables t JOIN information_schema.columns c ON c.table_schema=t.schemaname AND c.table_name=t.tablename
      WHERE t.schemaname='public' GROUP BY t.tablename
    `);
    expect(tables.rows.length).toBeGreaterThan(2);
    for (const { name, col } of tables.rows) {
      for (const sql of [
        `SELECT * FROM public.${name}`,
        `INSERT INTO public.${name} DEFAULT VALUES`,
        `UPDATE public.${name} SET ${col}=DEFAULT WHERE false`,
        `DELETE FROM public.${name} WHERE false`,
      ]) {
        await expect(page.query(sql)).rejects.toMatchObject({ code: "42501" });
      }
    }
    const functions = await page.query<{ proname: string }>(
      "SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace AND has_function_privilege(oid,'EXECUTE') ORDER BY proname",
    );
    expect(functions.rows.map((r) => r.proname)).toEqual([
      "invoice_page_file",
      "invoice_page_open",
      "invoice_page_request_receipt",
    ]);
    await expect(page.query("SELECT page_future_fn()")).rejects.toMatchObject({ code: "42501" });
    await expect(page.query("SELECT nextval('page_future_seq')")).rejects.toMatchObject({
      code: "42501",
    });
    expect(
      (await page.query<{ statement_timeout: string }>("SHOW statement_timeout")).rows[0]!
        .statement_timeout,
    ).toBe("5s");
    expect(
      (
        await page.query<{ rolconnlimit: number }>(
          "SELECT rolconnlimit FROM pg_roles WHERE rolname=current_user",
        )
      ).rows[0]!.rolconnlimit,
    ).toBe(5);
    for (const length of [0, 31, 33]) {
      for (const fn of [
        "invoice_page_open($1)",
        "invoice_page_file($1,'invoice')",
        "invoice_page_request_receipt($1,'')",
      ]) {
        expect((await page.query("SELECT * FROM " + fn, [Buffer.alloc(length)])).rows).toEqual([]);
      }
    }
    await owner.query(
      "DROP TABLE page_future_test; DROP SEQUENCE page_future_seq; DROP FUNCTION page_future_fn()",
    );
  });

  it("keeps one encrypted token and exposes only the allowed fields and files", async () => {
    const id = await invoice();
    expect(await db.invoicePage.count()).toBe(0);
    await expect(ensureInvoicePageUrl(db, id, options)).rejects.toThrow();
    await updateInvoicePageEnabled(db, true, options);
    await save("invoice", id);
    expect((await getInvoiceDetail(db, id, { today }))?.invoicePage?.created).toBe(false);
    const url = await ensureInvoicePageUrl(db, id, options);
    expect(token(url)).toMatch(/^[\w-]{43}$/);
    expect(await ensureInvoicePageUrl(db, id, options)).toBe(url);
    const row = await db.invoicePage.findUniqueOrThrow({ where: { invoiceId: id } });
    expect(row.encryptedToken).not.toContain(token(url));
    expect(Buffer.from(row.tokenHash)).toEqual(hash(token(url)));
    const content = (await open(url))!.content;
    expect(Object.keys(content).sort()).toEqual(
      [
        "status",
        "issuer",
        "address",
        "logo",
        "number",
        "title",
        "recipient",
        "issueDate",
        "dueDate",
        "paidOn",
        "total",
        "balance",
        "bank",
        "cardUrl",
        "hasReceipt",
      ].sort(),
    );
    expect(JSON.stringify(content)).not.toMatch(/非公開|@example/);
    expect(content).toMatchObject({
      status: "unpaid",
      total: "110000",
      balance: "110000",
      recipient: "架空受取商店 御中",
    });
    expect(await file(url, "invoice")).toEqual(pdf);
    const opened = await db.invoicePage.findUniqueOrThrow({ where: { invoiceId: id } });
    expect(opened.firstOpenedAt).toBeInstanceOf(Date);
    expect(opened.lastOpenedAt).toBeInstanceOf(Date);
    expect((await getInvoiceDetail(db, id, { today }))?.invoicePage).toEqual({
      created: true,
      stopped: false,
      lastOpenedAt: opened.lastOpenedAt,
    });
    const wrong = url.slice(0, -1) + (url.endsWith("A") ? "B" : "A");
    expect(await open(wrong)).toBeUndefined();
    expect(await file(wrong, "invoice")).toBeUndefined();
    const next = await renewInvoicePageUrl(db, id, options);
    expect(await open(url)).toBeUndefined();
    expect(await open(next)).toBeDefined();
    await updateInvoicePageEnabled(db, false, options);
    expect(await open(next)).toBeUndefined();
    expect(await file(next, "invoice")).toBeUndefined();
    expect((await getInvoiceDetail(db, id, { today }))?.invoicePage).toBeNull();
    await updateInvoicePageEnabled(db, true, options);
    await db.invoicePage.update({ where: { invoiceId: id }, data: { expiresAt: new Date(0) } });
    expect((await getInvoiceDetail(db, id, { today }))?.invoicePage?.stopped).toBe(true);
    expect(await open(next)).toBeUndefined();
    await sync();
    expect(
      (await db.invoicePage.findUniqueOrThrow({ where: { invoiceId: id } })).invoicePdf,
    ).toBeNull();
    const last = await renewInvoicePageUrl(db, id, options);
    await stopInvoicePage(db, id, options);
    expect((await getInvoiceDetail(db, id, { today }))?.invoicePage?.stopped).toBe(true);
    expect(await open(last)).toBeUndefined();
    await sync();
    expect(
      (await db.invoicePage.findUniqueOrThrow({ where: { invoiceId: id } })).content,
    ).toBeNull();
    const audits = await db.auditLog.findMany({
      where: { entityId: id, action: { startsWith: "invoice.page_" } },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      "invoice.page_create",
      "invoice.page_renew",
      "invoice.page_renew",
      "invoice.page_stop",
    ]);
    expect(JSON.stringify(audits)).not.toContain(token(last));
  });

  it("follows partial payment, cancellation and void, and skips unchanged copies", async () => {
    const id = await invoice();
    const url = await ensureInvoicePageUrl(db, id, options);
    await pay(id, "10000");
    expect((await open(url))!.content).toMatchObject({ status: "partial", balance: "100000" });
    const detail = await getInvoiceDetail(db, id, { today });
    await cancelInvoicePayment(
      db,
      id,
      { paymentId: detail!.payments[0]!.id, reason: "誤登録" },
      options,
    );
    const before = (await open(url))!;
    expect(before.content.status).toBe("unpaid");
    await sync();
    expect((await open(url))!.copied_at).toEqual(before.copied_at);
    await voidInvoice(db, id, { reason: "誤登録" }, options);
    expect((await open(url))!.content.status).toBe("void");
    expect(await file(url, "invoice")).toBeUndefined();
  });

  it("issues one receipt after concurrent requests, then copies only the receipt in force", async () => {
    const id = await invoice();
    const url = await ensureInvoicePageUrl(db, id, options);
    await pay(id);
    expect((await open(url))!.content).toMatchObject({ status: "paid", paidOn: "2067-06-20" });
    for (const bad of ["字".repeat(51), "氏\n名", "氏\u007f名"])
      expect((await request(url, bad)).rows).toEqual([]);
    const wrong = url.slice(0, -1) + (url.endsWith("A") ? "B" : "A");
    expect((await request(wrong, "")).rows).toEqual([]);
    await updateInvoicePageEnabled(db, false, options);
    expect((await request(url, "")).rows).toEqual([]);
    await updateInvoicePageEnabled(db, true, options);
    const results = await Promise.all([request(url, " 架空窓口 "), request(url, " 架空窓口 ")]);
    expect(results.flatMap((result) => result.rows)).toEqual([{ accepted: true }]);
    const job = () =>
      processInvoicePageReceipts(db, {
        actor,
        today,
        keep: (receiptId) => save("receipt", receiptId),
      });
    await Promise.all([job(), job()]);
    await sync();
    expect(await db.receipt.count({ where: { invoiceId: id } })).toBe(1);
    const receipt = (await getInvoiceReceipts(db, id, { today }))!.current!;
    expect(receipt.amount).toBe(110000n);
    expect(
      (await db.receipt.findUniqueOrThrow({ where: { id: receipt.id } })).recipientSnapshot,
    ).toMatchObject({ name: "架空受取商店", contactName: "架空窓口" });
    expect(await file(url, "receipt")).toEqual(pdf);
    const audits = await db.auditLog.findMany({ where: { entityId: { in: [id, receipt.id] } } });
    expect(audits.filter((a) => a.action === "invoice.page_receipt_request")).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain("架空窓口");
    await voidReceipt(db, receipt.id, { reason: "訂正" }, options);
    expect(await file(url, "receipt")).toBeUndefined();
    expect((await request(url, "")).rows).toEqual([]);
    await issueReceipt(db, id, { issueDate: today }, { actor, today });
    expect((await open(url))!.content.hasReceipt).toBe(true);
  });

  it("catches up with a payment recorded without the page origin", async () => {
    const id = await invoice();
    const url = await ensureInvoicePageUrl(db, id, options);
    vi.stubEnv("NIHO_FINANCE_PAGE_URL", "");
    await pay(id);
    vi.stubEnv("NIHO_FINANCE_PAGE_URL", "https://page.example.invalid");
    await sync();
    expect((await open(url))!.content.status).toBe("paid");
  });

  it("reports a failed request and continues issuing the next one", async () => {
    const id = await invoice();
    const url = await ensureInvoicePageUrl(db, id, options);
    await pay(id);
    await request(url, "");
    const paymentId = (await getInvoiceDetail(db, id, { today }))!.payments[0]!.id;
    await cancelInvoicePayment(db, id, { paymentId, reason: "誤登録" }, options);
    const next = await invoice();
    await pay(next);
    await request(await ensureInvoicePageUrl(db, next, options), "");
    await processInvoicePageReceipts(db, {
      actor,
      today,
      keep: (receiptId) => save("receipt", receiptId),
    });
    expect((await open(url))!.request_state).toBe("failed");
    expect(await db.receipt.count({ where: { invoiceId: next } })).toBe(1);
    await pay(id);
    const hasRequest = async () =>
      (await loadActionCenter(db, today)).items.some(
        (item) => item.key === `invoice-page-receipt:${id}` && item.status === "領収書の依頼を確認",
      );
    expect(await hasRequest()).toBe(true);
    await updateInvoicePageEnabled(db, false, options);
    expect(await hasRequest()).toBe(false);
    await updateInvoicePageEnabled(db, true, options);
    vi.stubEnv("NIHO_FINANCE_PAGE_URL", "");
    expect(await hasRequest()).toBe(false);
    expect((await getInvoiceDetail(db, id, { today }))?.invoicePage).toBeNull();
  });
});
