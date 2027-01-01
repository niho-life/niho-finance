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
            "201": {
              content: {
                "application/json": {
                  schema: { type: "object", properties: { id: { type: "string" } } },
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
