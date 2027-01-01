import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { incompatible } from "../scripts/check-compatible";

function document() {
  const schema = {
    type: "object",
    properties: {
      lines: {
        type: "array",
        items: {
          type: "object",
          properties: { amount: { type: "integer" } },
          required: [] as string[],
        },
      },
    },
  };
  return {
    paths: {
      "/entries": {
        post: {
          operationId: "entries.create",
          parameters: [],
          requestBody: { content: { "application/json": { schema } } },
          responses: {
            "422": { $ref: "#/components/responses/Error422" },
            "201": {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { id: { type: "string" }, restricted: { const: false } },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Problem: {
          type: "object",
          properties: { code: { type: "string", enum: ["invalid_request", "rejected"] } },
        },
      },
      parameters: {},
      responses: {
        Error422: {
          content: {
            "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } },
          },
        },
      },
    },
  };
}
it("操作と入出力の項目、型、必須の追加、エラーの code を検査する", () => {
  const old = document();
  const next = document();
  const op = next.paths["/entries"].post;
  const line = op.requestBody.content["application/json"].schema.properties.lines.items;
  line.required.push("amount");
  line.properties.amount.type = "string";
  Reflect.deleteProperty(op.responses["201"].content["application/json"].schema.properties, "id");
  next.components.schemas.Problem.properties.code.enum.pop();
  expect(incompatible(old, next)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("newly required"),
      expect.stringContaining("type changed"),
      expect.stringContaining("id removed"),
      expect.stringContaining("rejected removed"),
    ]),
  );
  expect(incompatible(old, { ...next, paths: {} })).toContain("post /entries removed");
});
it("項目と code の追加を許す", () => {
  const next = document();
  next.components.schemas.Problem.properties.code.enum.push("conflict");
  expect(incompatible(document(), next)).toEqual([]);
});

it("実際の文書を別々に読み込んでも型の配列を同じものとして扱う", () => {
  const read = () =>
    JSON.parse(
      readFileSync(new URL("../../../docs/api/openapi.json", import.meta.url), "utf8"),
    ) as Parameters<typeof incompatible>[0];
  expect(incompatible(read(), read())).toEqual([]);
});
it("応答の削除と参照先の変更、判別用の固定値の変更を検出する", () => {
  const next = document();
  const responses = next.paths["/entries"].post.responses;
  Reflect.deleteProperty(responses, "422");
  Reflect.deleteProperty(next.components.responses, "Error422");
  responses["201"].content["application/json"].schema.properties.restricted.const = true;
  expect(incompatible(document(), next)).toEqual(
    expect.arrayContaining([
      "post /entries.422 removed",
      "responses.Error422 removed",
      expect.stringContaining("restricted const changed"),
    ]),
  );
  const changed = document();
  changed.paths["/entries"].post.responses["422"].$ref = "#/components/responses/Error400";
  changed.components.responses.Error422.content["application/problem+json"].schema.$ref =
    "#/components/schemas/Other";
  expect(incompatible(document(), changed)).toEqual([
    "post /entries.422 $ref changed",
    "responses.Error422.application/problem+json type changed",
  ]);
});
