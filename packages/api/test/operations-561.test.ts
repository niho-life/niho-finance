import { describe, expect, it, vi } from "vitest";
import { type Db } from "@niho-finance/db";
import { createRequestHandler, openApiDocument } from "../src";
import { OPERATION_GROUPS } from "../src/operations";
import { documentsOperations } from "../src/operations/documents";

const operations = OPERATION_GROUPS.flatMap((group) => group.operations);
const upload = documentsOperations.operations.find((op) => op.name === "documents.create")!;
const input = {
  fileName: "invoice.pdf",
  mime: "application/pdf",
  kind: "invoice_in",
  content: "eA==",
};

describe("証憑の登録", () => {
  it("証憑と資料のファイル登録は本文の上限を広げる。取引前の準備は証憑の保管とカードの入金確認", () => {
    expect(
      operations
        .filter((op) => op.method !== "GET" && op.bodyLimitMB)
        .map((op) => [op.name, op.method === "GET" ? null : op.bodyLimitMB]),
    ).toEqual([
      [upload.name, 14],
      ...["library.addFile", "library.addVersion"]
        .filter((name) => operations.some((op) => op.name === name))
        .map((name) => [name, 14]),
    ]);
    const invoicing = ["invoices.record_payment", "invoices.void"].filter((name) =>
      operations.some((op) => op.name === name),
    );
    expect(operations.filter((op) => "prepare" in op).map((op) => op.name)).toEqual([
      ...invoicing,
      upload.name,
    ]);
    expect(upload).toMatchObject({ bodyLimitMB: 14, scope: "documents:write", feature: null });
    expect(openApiDocument()).toMatchObject({
      paths: {
        "/documents": { post: { requestBody: { description: "本文は 14 MB まで" } } },
        "/documents/{id}/file": {
          get: { responses: { "409": { $ref: "#/components/responses/Error409" } } },
        },
      },
    });
  });
  it.each(["*", "eA", "eA===", "eB==", "eA==\n", "eA==eA=="])(
    "不正な base64 %s を断る",
    (content) => {
      expect(upload.input.safeParse({ ...input, content }).success).toBe(false);
    },
  );
  it("正しい base64 を受ける", () => expect(upload.input.parse(input)).toEqual(input));
});

function handler(scopes: string[]) {
  const db = {
    integrationKey: {
      findUnique: vi.fn().mockResolvedValue({
        id: "key",
        lastUsedAt: new Date(),
        integration: { id: "integration", scopes },
      }),
    },
    integrationRequest: { findUnique: vi.fn().mockResolvedValue(null) },
    company: { findFirst: vi.fn().mockResolvedValue({ externalApiEnabled: true }) },
    employee: { findFirst: vi.fn().mockResolvedValue(null) },
    user: { findFirst: vi.fn().mockResolvedValue(null) },
    segment: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
  } as unknown as Db;
  return createRequestHandler({ db });
}
const key = "Bearer nf_" + "a".repeat(43);
function post(path: string, body: string, authorization = key) {
  return new Request("http://api.test/api/v1" + path, {
    method: "POST",
    headers: { authorization, "content-type": "application/json", "idempotency-key": "request-1" },
    body,
  });
}
it("キーと権限を確かめる前は本文を読まない", async () => {
  for (const [auth, scopes, status] of [
    ["wrong", [], 401],
    [key, [], 403],
  ] as const) {
    const req = post("/documents", "x".repeat(15 * 1024 * 1024), auth);
    expect((await handler([...scopes])(req, "test")).status).toBe(status);
    expect(req.bodyUsed).toBe(false);
  }
});
it("証憑の中身は 10 MB まで", async () => {
  const handle = handler(["documents:write"]);
  const body = JSON.stringify({
    ...input,
    content: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"),
  });
  const response = await handle(post("/documents", body), "test");
  expect(response.status).toBe(413);
});

it("本文を操作ごとの上限で断る", async () => {
  const handle = handler(["documents:write", "partners:write"]);
  for (const [path, mb] of [
    ["/documents", 14],
    ["/partners", 1],
  ] as const) {
    const body = " ".repeat(mb * 1024 * 1024);
    expect((await handle(post(path, body), "test")).status).toBe(400);
    expect((await handle(post(path, body + " "), "test")).status).toBe(413);
  }
});
