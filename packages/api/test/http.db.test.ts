// Requires features: invoicing
/** The entrance itself: what is refused before an operation runs, and the lists of 設定. */
import type { PrismaClient } from "@niho-finance/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { countRows, newIntegration, setExternalApi, testApi } from "./support/api";

describe.skipIf(!hasTestDatabase)("API: 入口", () => {
  let db: PrismaClient;
  let key: string;

  beforeAll(async () => {
    db = testPrisma();
    await setExternalApi(db, true);
    ({ key } = await newIntegration(db, "入口の検査", [
      "settings:read",
      "partners:read",
      "partners:write",
    ]));
  });
  afterAll(() => setExternalApi(db, false));

  function open(now?: () => Date) {
    const api = testApi(db, now);
    api.useKey(key);
    return api;
  }

  it("経路の外はキーを見る前に本文の無い 404、別のメソッドは 405", async () => {
    const api = open();
    for (const path of ["/", "/nope", "/partners/a/b/c", "/partners/", "/accounts/1100"]) {
      const answer = await api.call("GET", path, { key: null });
      expect([answer.status, answer.body], path).toEqual([404, null]);
    }
    const wrong = await api.call("DELETE", "/partners/x", { key: null });
    expect([wrong.status, wrong.headers.get("allow")]).toEqual([405, "GET, PATCH"]);
  });

  it("壊れた本文・大きすぎる本文・JSON でない種類・知らないキーを断り、何も書かない", async () => {
    const api = open();
    const before = await countRows(db);
    const post = async (body: unknown, headers?: Record<string, string>, query = "") => {
      const answer = await api.call("POST", `/partners${query}`, {
        body,
        ...(headers && { headers }),
      });
      expect(answer.headers.get("content-type")).toBe("application/problem+json");
      return [answer.status, answer.body.code, answer.body.errors?.[0]?.field];
    };
    const body = { name: "架空商店", kind: "customer" };
    expect(await post("{broken")).toEqual([400, "invalid_request", undefined]);
    expect(await post("[]")).toEqual([400, "invalid_request", undefined]);
    expect(await post(JSON.stringify({ name: "x".repeat(1024 * 1024) }))).toEqual([
      413,
      "payload_too_large",
      undefined,
    ]);
    expect(await post(body, { "Content-Type": "text/plain" })).toEqual([
      415,
      "unsupported_media_type",
      undefined,
    ]);
    expect(await post({ ...body, namekana: "カクウ" })).toEqual([
      400,
      "invalid_request",
      "namekana",
    ]);
    expect(await post(`{"name":"架空","kind":"customer","__proto__":{"x":1}}`)).toEqual([
      400,
      "invalid_request",
      "__proto__",
    ]);
    expect(await post({ ...body, name: "a\0b" })).toEqual([400, "invalid_request", "name"]);
    expect(await post(`{"name":"\\ud800","kind":"customer"}`)).toEqual([
      400,
      "invalid_request",
      "name",
    ]);
    // Values in the URL of a write would stay in the access log.
    expect(await post({ kind: "customer" }, undefined, "?name=x")).toEqual([
      400,
      "invalid_request",
      "name",
    ]);
    expect(await countRows(db)).toEqual(before);
  });

  it("Authorization 以外のキーは項目名や入れ子も含めて断り、値を返さない", async () => {
    const api = open();
    const before = await countRows(db);
    const body = { name: "架空商店", kind: "customer" };
    const embedded = `前${key}後`;
    const answers = [
      await api.call("POST", "/partners", { body, once: `x-${key}` }),
      await api.call("PUT", `/partners/external/${key}`, { body }),
      await api.call("GET", `/partners?externalId=${key}`),
      await api.call("POST", `/partners?name=${key}`, { body }),
      await api.call("GET", `/partners?${key}=x`),
      await api.call("POST", "/partners", { body: { ...body, name: embedded } }),
      await api.call("POST", "/partners", { body: { ...body, extra: [{ value: embedded }] } }),
      await api.call("POST", "/partners", { body: { ...body, extra: [{ [embedded]: "x" }] } }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({
        code: "invalid_request",
        detail: "キーは Authorization だけに付けてください",
      });
      expect(JSON.stringify(answer.body)).not.toContain(key);
    }
    expect(await countRows(db)).toEqual(before);
  });

  it("項目名は英数字と _ の 40 文字までを返す", async () => {
    const api = open();
    const names = ["a_1", "x".repeat(40), "x".repeat(41), "名前", "a-b"];
    const query = names.map((name) => `${name}=x`).join("&");
    for (const method of ["GET", "POST"]) {
      const answer = await api.call(method, `/partners?${query}`);
      expect(answer.body.errors?.map(({ field }) => field)).toEqual([
        names[0],
        names[1],
        "",
        "",
        "",
      ]);
    }
  });

  it("経路の値を本文やクエリで上書きできない", async () => {
    const api = open();
    const put = await api.call("PUT", "/partners/external/A-1", {
      body: { name: "架空商店", kind: "customer", externalId: "B-1" },
    });
    expect(put.body.errors).toMatchObject([{ field: "externalId" }]);
    expect((await api.call("GET", "/partners/x?id=y")).body.errors).toMatchObject([
      { field: "id" },
    ]);
    expect((await api.call("GET", "/partners?limit=1&limit=2")).status).toBe(400);
    expect((await api.call("GET", "/partners?limit=101")).body.errors).toEqual([
      { field: "limit", message: "100 以下にしてください" },
    ]);
  });

  it("連携先ごとに 1 分 120 回、キーの誤りは送信元ごとに 1 分 20 回で止める", async () => {
    let now = new Date("2027-01-01T00:00:00Z");
    const api = open(() => now);
    for (let count = 0; count < 120; count += 1) {
      expect((await api.call("GET", "/segments")).status).toBe(200);
    }
    const limited = await api.call("GET", "/segments");
    expect([limited.status, limited.body.code]).toEqual([429, "rate_limited"]);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    for (let count = 0; count < 20; count += 1) {
      const wrong = await api.call("GET", "/segments", { key: "nf_wrong", source: "a" });
      expect([wrong.status, wrong.body.code]).toEqual([401, "invalid_key"]);
      expect(wrong.headers.get("www-authenticate")).toBe("Bearer");
    }
    expect((await api.call("GET", "/segments", { key: null, source: "a" })).status).toBe(429);
    expect((await api.call("GET", "/segments", { key: null, source: "b" })).status).toBe(401);

    now = new Date(now.getTime() + 60_000);
    expect((await api.call("GET", "/segments", { source: "a" })).status).toBe(200);
  });

  it("設定の一覧をコードで返し、続きを読める", async () => {
    const api = open();
    const codes: string[] = [];
    let after: string | null = null;
    do {
      const query: string = after === null ? "" : `&after=${after}`;
      const { status, body } = await api.call("GET", `/accounts?limit=40${query}`);
      expect(status).toBe(200);
      codes.push(...body.items.map((item: { code: string }) => item.code));
      after = body.next;
    } while (after !== null);
    expect(codes).toEqual(
      (await db.account.findMany({ orderBy: { code: "asc" } })).map(({ code }) => code),
    );
    expect((await api.call("GET", "/accounts?after=nope")).status).toBe(400);

    const taxes = await api.call("GET", "/tax-categories?limit=100");
    expect(
      taxes.body.items.find((item: { code: string }) => item.code === "sales_10"),
    ).toMatchObject({ direction: "sales", rates: [{ ratePercent: 10 }] });
    const wallets = await api.call("GET", "/wallets");
    expect(wallets.body.items.length).toBeGreaterThan(0);
    const years = await api.call("GET", "/fiscal-years");
    expect(years.body.items[0]).toMatchObject({ no: 1, status: "open" });
  });
});
