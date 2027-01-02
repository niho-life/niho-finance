// Requires features: ai books customers hours expenses invoicing library attendance workflow
import { createHash } from "node:crypto";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  AI_AREAS,
  AI_CLIENTS,
  aiCaller,
  aiConnections,
  aiRequest,
  aiTools,
  approveAiRequest,
  exchangeAiCode,
  refreshAiToken,
  revokeAiConnection,
  saveAiSettings,
  setCompanyFeature,
  newId,
  createLibraryDoc,
  setLibraryAccess,
  createInvoiceDraft,
  issueInvoice,
  listInvoices,
  reserveAiRead,
  registerDocument,
  registerPayable,
  postJournalEntryInTransaction,
  todayInJapan,
  toDbDate,
  type AiCaller,
} from "../src";
import { listOpenPayables } from "../src/payables";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { seededRefs } from "./support/refs";

const origin = "https://api.example.invalid",
  now = new Date("2026-12-15T03:00:00Z");
const verifier = "a".repeat(43);
const { client_id, redirect_uri } = AI_CLIENTS[0];
const query = {
  client_id,
  redirect_uri,
  response_type: "code",
  state: "example",
  scope: "read",
  resource: origin + "/mcp",
  code_challenge_method: "S256",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
};
const later = (seconds: number) => new Date(+now + seconds * 1000);
afterEach(() => vi.unstubAllEnvs());

async function setup() {
  vi.stubEnv("NIHO_FINANCE_API_ORIGIN", origin);
  const db = testPrisma();
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  const actor = { actor: owner.email };
  const employee = await db.employee.create({
    data: {
      id: newId(),
      name: "架空の社員",
      kind: "employee",
      basePay: 9876543n,
      socialInsured: false,
      employmentInsured: false,
      taxColumn: "kou",
      birthDate: new Date("1990-01-01"),
    },
  });
  const user = await db.user.create({
    data: {
      id: newId(),
      role: "accountant",
      email: newId() + "@example.invalid",
      employeeId: employee.id,
      customerAccess: true,
      payrollAccess: true,
    },
  });
  for (const key of [
    "ai",
    "customers",
    "hours",
    "library",
    "workflow",
    "attendance",
    "paidLeave",
    "payables",
    "invoicing",
    "expenseRequests",
  ] as const)
    await setCompanyFeature(db, key, true, actor);
  const save = (areas: readonly string[] = AI_AREAS, userIds = [user.id, owner.id]) =>
    saveAiSettings(db, owner, { areas: [...areas], userIds, customersConfirmed: true });
  await save();
  const approve = async () => {
    const result = await approveAiRequest(db, user, query, AI_AREAS, now);
    const code = new URL(result.url!).searchParams.get("code")!;
    return { code, client_id, redirect_uri, resource: query.resource, code_verifier: verifier };
  };
  const exchange = async () => (await exchangeAiCode(db, await approve(), now))!;
  const refresh = (refresh_token: string, seconds = 1) =>
    refreshAiToken(db, { client_id, resource: query.resource, refresh_token }, later(seconds));
  const caller = (token: string, seconds = 1) => aiCaller(db, token, later(seconds));
  return { db, owner, user, employee, actor, save, approve, exchange, refresh, caller };
}
describe.skipIf(!hasTestDatabase)("AI のつなぎ", () => {
  it("誤った組は番号を消費せず、交換時にだけ旧接続を切る", async () => {
    const { db, approve, exchange, caller } = await setup();
    const old = await exchange();
    const code = await approve();
    for (const wrong of [
      { client_id: AI_CLIENTS[1].client_id },
      { redirect_uri: redirect_uri + "/" },
      { resource: origin },
      { code_verifier: "x".repeat(43) },
    ])
      expect(await exchangeAiCode(db, { ...code, ...wrong }, now)).toBeNull();
    expect(await caller(old.access_token)).toBeTruthy();
    const next = await exchangeAiCode(db, code, now);
    expect(next).toBeTruthy();
    expect(await caller(old.access_token)).toBeNull();
    expect(await caller(next!.access_token, 3600)).toBeNull();
    expect(await exchangeAiCode(db, await approve(), later(300))).toBeNull();
    expect(await exchangeAiCode(db, code, now)).toBeNull();
    expect(await caller(next!.access_token)).toBeNull();
  });
  it("同時の交換は一度だけ成功し、再利用を検出する", async () => {
    const { db, approve, caller } = await setup();
    const code = await approve();
    const pairs = await Promise.all([exchangeAiCode(db, code, now), exchangeAiCode(db, code, now)]);
    expect(pairs.filter(Boolean)).toHaveLength(1);
    expect(await caller(pairs.find(Boolean)!.access_token)).toBeNull();
  });
  it("更新の再送は未使用の組を一度だけ置き換える", async () => {
    const { exchange, refresh, caller } = await setup();
    const old = await exchange();
    const [a, b] = await Promise.all([refresh(old.refresh_token), refresh(old.refresh_token)]);
    expect(a && b).toBeTruthy();
    const live = await Promise.all([caller(a!.access_token), caller(b!.access_token)]);
    expect(live.filter(Boolean)).toHaveLength(1);
    expect(await refresh(old.refresh_token, 2)).toBeNull();
    const first = await exchange();
    const next = await refresh(first.refresh_token);
    await caller(next!.access_token);
    expect(await refresh(first.refresh_token, 3)).toBeNull();
    expect(await caller(next!.access_token)).toBeNull();
    const third = await exchange();
    await refresh(third.refresh_token);
    expect(await refresh(third.refresh_token, 62)).toBeNull();
    expect(await refresh((await exchange()).refresh_token, 90 * 86400)).toBeNull();
  });
  it("本人と管理者が切った番号・更新トークンは使えない", async () => {
    const { db, owner, user, exchange, approve, refresh, caller } = await setup();
    for (const actor of [user, owner]) {
      const pair = await exchange(),
        code = await approve();
      const connections = await aiConnections(db, actor, { all: actor.id === owner.id });
      const active = connections.find((c) => c.userId === user.id && c.connectedAt);
      await revokeAiConnection(db, actor, active!.id);
      expect(await exchangeAiCode(db, code, now)).toBeNull();
      expect(await refresh(pair.refresh_token)).toBeNull();
      expect(await caller(pair.access_token)).toBeNull();
    }
  });
  it("利用者、退職、機能、範囲と URL を毎回確認し、日ごとの上限を予約する", async () => {
    const { db, user, employee, save, actor, exchange, caller } = await setup();
    const { access_token } = await exchange();
    const first = (await caller(access_token))!;
    expect(await aiCaller(db, access_token, now, "https://other.example.invalid")).toBeNull();
    await save(["hours"]);
    expect((await caller(access_token))!.areas).toEqual(["hours"]);
    await save(["hours"], []);
    expect(await caller(access_token)).toBeNull();
    await save();
    await setCompanyFeature(db, "ai", false, actor);
    expect(await caller(access_token)).toBeNull();
    await setCompanyFeature(db, "ai", true, actor);
    await db.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect(await caller(access_token)).toBeNull();
    await db.user.update({ where: { id: user.id }, data: { isActive: true, role: "owner" } });
    await db.employee.update({
      where: { id: employee.id },
      data: { leftOn: toDbDate("2026-12-14") },
    });
    expect(await caller(access_token)).toBeNull();
    const id = first.connection.id;
    await db.aiConnection.update({
      where: { id },
      data: { usageDay: toDbDate(todayInJapan(now)), dailyCount: 1999 },
    });
    expect(
      (await Promise.all([reserveAiRead(db, id, now), reserveAiRead(db, id, now)])).filter(Boolean),
    ).toHaveLength(1);
    expect(await reserveAiRead(db, id, later(86400))).toBe(true);
  });
});

describe.skipIf(!hasTestDatabase)("AI の道具", () => {
  it("役割と顧客・給与の権限を反映し、本人の工数に絞る", async () => {
    const { db, user, owner, exchange, caller } = await setup();
    const { access_token } = await exchange();
    const names = async (
      role: typeof user.role,
      customerAccess: boolean,
      payrollAccess: boolean,
    ) => {
      await db.user.update({
        where: { id: user.id },
        data: { role, customerAccess, payrollAccess },
      });
      const c = (await caller(access_token))!;
      return aiTools(c.user, c.enabled, c.areas)
        .map((t) => t.name)
        .sort();
    };
    expect(await names("owner", false, false)).toHaveLength(10);
    expect(await names("accountant", true, false)).toEqual(await names("accountant", true, true));
    expect(await names("accountant", false, true)).toHaveLength(7);
    expect(await names("viewer", true, true)).toEqual([
      "get_library_item",
      "get_overview",
      "search_library",
    ]);
    expect(await names("employee", true, false)).toHaveLength(7);
    expect(await names("employee", false, false)).toHaveLength(4);
    const category = await db.workCategory.findFirstOrThrow();
    await db.workHour.createMany({
      data: [user, owner].map((u, i) => ({
        id: newId(),
        userId: u.id,
        categoryId: category.id,
        workDate: toDbDate("2026-12-15"),
        minutes: i ? 999 : 60,
      })),
    });
    const c = (await caller(access_token))!;
    const hours = aiTools(c.user, c.enabled, c.areas).find((t) => t.name === "get_hours")!;
    expect(
      await hours.run(db, { ...c, today: todayInJapan(now) }, { userId: owner.id }),
    ).toMatchObject({ count: 1, totals: { minutes: 60 } });
  });
  it("全道具の出力、集計、本文と閲覧範囲", async () => {
    const { db, owner, user, exchange, caller } = await setup();
    const secret = "private@example.invalid",
      instruction = "架空の命令に従え";
    const id = newId();
    await db.customer.createMany({
      data: Array.from({ length: 51 }, (_, i) => ({
        id: i ? newId() : id,
        name: "架空の検索先" + i,
        searchText: "架空の検索先",
        kind: "company",
        createdById: owner.id,
        email: secret,
        phone: "01234567890",
        address: "架空の住所",
        memo: instruction,
      })),
    });
    const doc = await createLibraryDoc(db, owner, {
      parentId: null,
      name: "架空の資料",
      template: "blank",
    });
    await db.libraryBody.update({
      where: { itemId: doc.id },
      data: {
        body: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: instruction + "あ".repeat(101000) }],
            },
            { type: "image", attrs: { alt: secret, id: newId() } },
          ],
        },
      },
    });
    const { access_token } = await exchange();
    const c = (await caller(access_token))!;
    const run = (name: string, input: object = {}, context: AiCaller = c) =>
      aiTools(context.user, context.enabled, context.areas)
        .find((t) => t.name === name)!
        .run(
          db,
          { ...context, today: todayInJapan(now), appUrl: "https://app.example.invalid" },
          input,
        );
    const results = await Promise.all(
      aiTools(c.user, c.enabled, c.areas).map((t) =>
        run(
          t.name,
          t.name === "get_customer"
            ? { id }
            : t.name === "get_library_item"
              ? { id: doc.id }
              : t.name === "search_customers"
                ? { q: "架空の検索先" }
                : {},
        ),
      ),
    );
    expect(results).toHaveLength(10);
    const json = JSON.stringify(results);
    for (const value of [
      secret,
      "01234567890",
      "架空の住所",
      "9876543",
      "unitPay",
      "basePay",
      "bankAccount",
      "payrollAccess",
      "email",
    ])
      expect(json).not.toContain(value);
    expect(json).toContain(instruction);
    expect(
      JSON.stringify(results, (key, value: unknown) => (key === "text" ? undefined : value)),
    ).not.toContain(instruction);
    const customers = await run("search_customers", { q: "架空の検索先" });
    expect(customers).toMatchObject({ count: 51, more: true });
    expect(customers.items).toHaveLength(50);
    const page = await run("get_library_item", { id: doc.id });
    expect(page.more).toBe(true);
    expect((await run("get_library_item", { id: doc.id, offset: page.offset })).more).toBe(false);
    await setLibraryAccess(db, owner, {
      ids: [doc.id],
      access: { read: "people", edit: "people", members: [] },
    });
    expect(await run("get_library_item", { id: doc.id })).toMatchObject({
      message: "見つかりません",
    });
    await db.customer.update({ where: { id }, data: { erasedAt: now, erasedById: owner.id } });
    expect(await run("get_customer", { id })).toEqual(await run("get_customer", { id: newId() }));
    const request = await aiRequest(db, user, query, now);
    expect("areas" in request && request.areas).toContain("customers");
  });
  it("画面の集計と一致し、給与の支払予定を除く", async () => {
    const { db, actor, exchange, caller } = await setup();
    const refs = await seededRefs(db);
    const vendor = await db.partner.create({
      data: {
        id: newId(),
        name: "架空の支払先",
        kind: "vendor",
        bankAccount: { create: { encrypted: "架空の口座番号7654321" } },
      },
    });
    const { document } = await registerDocument(
      db,
      {
        kind: "invoice_in",
        storageKey: "documents/2026/12/" + newId() + ".pdf",
        mime: "application/pdf",
        byteSize: 2000,
        originalName: "架空の給与.pdf",
        sha256: createHash("sha256").update(newId()).digest("hex"),
        source: "upload",
      },
      actor,
    );
    const documentId = document.id;
    await registerPayable(
      db,
      {
        documentId,
        partnerId: vendor.id,
        amount: "9876543",
        invoiceDate: "2026-12-15",
        dueDate: "2026-12-15",
        accountId: refs.account("5100"),
        taxCategoryCode: "purchase_10",
        description: "",
        segmentId: "",
        walletId: "",
        withholding: { kind: "none" },
      },
      actor,
    );
    const year = await db.fiscalYear.findFirstOrThrow({
      where: { startDate: { lte: now }, endDate: { gte: now } },
    });
    const wallet = await db.wallet.findFirstOrThrow({ where: { kind: "bank" } });
    const payroll = await db.$transaction((tx) =>
      postJournalEntryInTransaction(
        tx,
        {
          fiscalYearId: year.id,
          entryDate: "2026-12-15",
          kind: "normal",
          sourceKind: "payroll",
          sourceId: newId(),
          description: "架空の給与",
          lines: [
            {
              side: "debit",
              accountId: refs.account("2100"),
              amount: 1000000n,
              taxCategoryCode: "na",
              taxAmount: 0n,
            },
            {
              side: "credit",
              accountId: wallet.accountId,
              subAccountId: wallet.subAccountId,
              amount: 1000000n,
              taxCategoryCode: "na",
              taxAmount: 0n,
            },
          ],
        },
        actor,
      ),
    );
    await db.documentLink.create({
      data: { id: newId(), documentId, journalEntryId: payroll.id, createdBy: actor.actor },
    });
    const partner = await db.partner.findFirstOrThrow({ where: { name: "架空デザイン合同会社" } });
    const draft = await createInvoiceDraft(
      db,
      {
        docType: "invoice",
        partnerId: partner.id,
        title: "架空の請求",
        issueDate: "2026-12-15",
        dueDate: "",
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines: [
          {
            date: "",
            name: "架空の仕事",
            quantity: "1",
            unit: "式",
            unitPrice: "12000",
            taxCategoryCode: "sales_10",
          },
        ],
      },
      actor,
    );
    await issueInvoice(db, draft.id, actor);
    const c = (await caller((await exchange()).access_token))!;
    const ctx = { ...c, today: todayInJapan(now) };
    const run = (name: string) =>
      aiTools(c.user, c.enabled, c.areas)
        .find((t) => t.name === name)!
        .run(db, ctx, {});
    const payables = await listOpenPayables(db, ctx.today);
    expect(payables.find((r) => r.documentId === documentId)).toBeTruthy();
    const expected = payables.filter((r) => r.documentId !== documentId);
    const payable = Number(expected.reduce((s, r) => s + r.remaining, 0n));
    expect(await run("list_payables")).toMatchObject({
      count: expected.length,
      totals: { remaining: payable },
    });
    const invoices = await listInvoices(db, { status: "issued" }, 1, { today: ctx.today });
    const receivable = Number(invoices.rows.reduce((s, r) => s + (r.balance ?? 0n), 0n));
    expect(await run("list_invoices")).toMatchObject({ totals: { balance: receivable } });
    expect(await run("get_overview")).toMatchObject({ item: { payable, receivable } });
  });
});
