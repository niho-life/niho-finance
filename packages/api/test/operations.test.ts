// Requires features: books invoicing expenses attendance payroll customers deal-profit hours
/** What every operation must keep, whoever adds the next one. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createRequestHandler, isScope, openApiDocument, SCOPE_RESOURCES } from "../src";
import { ERROR_STATUS } from "../src/errors";
import { scopesOf } from "../src/operation";
import { OPERATION_GROUPS } from "../src/operations";

const OPERATIONS = OPERATION_GROUPS.flatMap((group) => group.operations);

interface Described {
  operationId: string;
  security: { key: string[] }[];
  parameters: { name?: string; in?: string; $ref?: string }[];
  responses: Record<string, { $ref?: string }>;
}
const document = openApiDocument() as {
  paths: Record<string, Record<string, Described>>;
  components: {
    parameters: Record<string, unknown>;
    responses: Record<string, { description: string }>;
    schemas: Record<string, unknown>;
  };
};

/** The object schemas inside a schema that let an unknown key through. */
function looseObjects(schema: unknown, at = ""): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const own =
    "properties" in schema &&
    (schema as { additionalProperties?: unknown }).additionalProperties !== false
      ? [at]
      : [];
  return [
    ...own,
    ...Object.entries(schema).flatMap(([key, value]) => looseObjects(value, `${at}/${key}`)),
  ];
}

describe("操作の一覧", () => {
  it("操作の群を公開順に一度ずつ並べる", () => {
    expect(OPERATION_GROUPS.map((group) => group.resource)).toEqual([
      "settings",
      "partners",
      "entries",
      "invoices",
      "reports",
      "documents",
      "payables",
      "attendance",
      "employees",
      "expenses",
      "payroll",
      "customers",
      "deals",
      "hours",
      "changes",
    ]);
  });

  it("固定の顧客経路を優先して Allow を返す", async () => {
    const handle = createRequestHandler({ db: {} as never });
    for (const [path, allow] of [
      ["/customers/records", "GET, POST"],
      ["/customers/intake", "POST"],
      ["/customers/stages", "GET"],
      ["/customers/deals/external/stage", "PUT"],
      ["/customers/records/contacts", "GET, PATCH"],
    ]) {
      const response = await handle(
        new Request("https://example.com/api/v1" + path, { method: "DELETE" }),
        "test",
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe(allow);
    }
  });

  it("名前と経路が重ならない", () => {
    const names = OPERATIONS.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    const shapes = OPERATIONS.map(
      ({ method, path }) => `${method} ${path.replace(/\{\w+\}/g, "{}")}`,
    );
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it.each(OPERATION_GROUPS.map((group) => [group.resource, group] as const))(
    "%s: 権限はまとまりの名前から作り、読み取りと書き込みが操作に合う",
    (resource, group) => {
      for (const { name, method, scope } of group.operations) {
        if (scope === null) {
          expect(resource).toBe("changes");
          expect(method).toBe("GET");
          continue;
        }
        expect([scope].flat(), name).toContain(
          `${resource}:${method === "GET" ? "read" : "write"}`,
        );
        for (const value of [scope].flat()) expect(isScope(value), name).toBe(true);
      }
    },
  );

  it("給与の明細を読む権限も一覧に出る", () => {
    expect(SCOPE_RESOURCES.map(({ read, write }) => [read, write])).toEqual([
      ["settings:read", null],
      ["partners:read", "partners:write"],
      ["entries:read", "entries:write"],
      ["invoices:read", "invoices:write"],
      ["reports:read", null],
      ["documents:read", "documents:write"],
      ["payables:read", "payables:write"],
      ["attendance:read", "attendance:write"],
      ["employees:read", "employees:write"],
      ["expenses:read", null],
      ["payroll:read", null],
      ["customers:read", "customers:write"],
      ["deals:read", "deals:write"],
      ["hours:read", "hours:write"],
    ]);
    for (const scope of ["payroll:write", "settings:write", "partners", "", "__proto__"]) {
      expect(isScope(scope), scope).toBe(false);
    }
  });

  it.each(OPERATIONS.map((operation) => [operation.name, operation] as const))(
    "%s: 経路の名前が入力にあり、知らないキーを断る",
    (_name, operation) => {
      const inPath = [...operation.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      expect(Object.keys(operation.input.shape)).toEqual(expect.arrayContaining(inPath));
      expect(looseObjects(z.toJSONSchema(operation.input, { io: "input" }))).toEqual([]);
    },
  );
});

describe("OpenAPI の文書", () => {
  it("docs/api/openapi.json が今の操作と同じ（違えば npm -C packages/api run openapi）", () => {
    const file = new URL("../../../docs/api/openapi.json", import.meta.url);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(document);
  });

  it("全部の操作を、権限と返しうるエラーごと載せる", () => {
    const described = Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, item]) => [
        item.operationId,
        `${method.toUpperCase()} ${path}`,
        item.security.flatMap((s) => s.key),
      ]),
    );
    expect(described.sort()).toEqual(
      OPERATIONS.map((operation) => [
        operation.name,
        `${operation.method.toUpperCase()} ${operation.path}`,
        scopesOf(operation),
      ]).sort(),
    );

    const codes = Object.values(document.components.responses).flatMap(({ description }) =>
      [...description.matchAll(/`(\w+)`/g)].map((match) => match[1]),
    );
    expect(codes.sort()).toEqual(Object.keys(ERROR_STATUS).sort());

    const write = document.paths["/partners"]?.post;
    const statuses = [...new Set(Object.values(ERROR_STATUS))]
      .map(String)
      .filter((status) => status !== "410");
    expect(document.paths["/changes"]?.get?.responses["410"]).toEqual({
      $ref: "#/components/responses/Error410",
    });
    expect(document.paths["/changes/latest"]?.get?.responses["410"]).toBeUndefined();
    expect(Object.keys(write?.responses ?? {}).sort()).toEqual(["201", ...statuses].sort());
    expect(write?.parameters).toContainEqual({ $ref: "#/components/parameters/IdempotencyKey" });
  });

  it("参照の先がすべてある", () => {
    const refs = [...JSON.stringify(document).matchAll(/"\$ref":"#\/components\/(\w+)\/(\w+)"/g)];
    expect(refs.length).toBeGreaterThan(0);
    for (const [, kind, name] of refs) {
      expect(document.components).toHaveProperty([kind ?? "", name ?? ""]);
    }
  });
});
