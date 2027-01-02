import { DEFAULT_BRAND_NAME } from "@niho-finance/ledger";
import { z } from "zod";
import { ERROR_STATUS, problemSchema, type ErrorCode } from "./errors";
import { scopesOf, type Operation } from "./operation";
import { OPERATION_GROUPS } from "./operations";

type Json = Record<string, unknown>;

const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];
const ERROR_RESPONSES = [...new Set(Object.values(ERROR_STATUS))].map((status) => ({
  status: String(status),
  codes: ERROR_CODES.filter((code) => ERROR_STATUS[code] === status),
}));

/** What only a write can answer. */
const WRITE_ONLY = new Set(["409", "413", "415"]);

let cached: Json | undefined;

/** The OpenAPI document of every operation (27-platform §5.6). */
export function openApiDocument(): Json {
  return (cached ??= build());
}

function build(): Json {
  const schemas: Json = {};

  /** A JSON Schema whose named parts are in `components`. */
  function schemaOf(schema: z.ZodType, io: "input" | "output"): Json {
    const {
      $defs,
      $schema: _dialect,
      ...json
    } = JSON.parse(
      JSON.stringify(z.toJSONSchema(schema, { io })).replaceAll(
        '"#/$defs/',
        '"#/components/schemas/',
      ),
    ) as Json;
    Object.assign(schemas, $defs);
    return json;
  }

  function describe(operation: Operation): Json {
    const { properties = {}, required = [] } = schemaOf(operation.input, "input") as {
      properties?: Record<string, Json>;
      required?: string[];
    };
    const inPath = new Set([...operation.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]));
    const isWrite = operation.method !== "GET";
    const parameters: Json[] = [];
    const body: Record<string, Json> = {};
    for (const [name, { description, ...schema }] of Object.entries(properties)) {
      if (isWrite && !inPath.has(name)) {
        body[name] = { ...schema, ...(description !== undefined && { description }) };
        continue;
      }
      parameters.push({
        name,
        in: inPath.has(name) ? "path" : "query",
        required: required.includes(name),
        ...(description !== undefined && { description }),
        schema,
      });
    }
    if (isWrite) parameters.push({ $ref: "#/components/parameters/IdempotencyKey" });
    return {
      operationId: operation.name,
      summary: operation.summary,
      description: operation.scope
        ? "権限: " +
          scopesOf(operation)
            .map((scope) => "`" + scope + "`")
            .join(" または ") +
          (operation.feature === "library"
            ? "。資料がオフのときは feature_disabled"
            : operation.feature === "books"
              ? "。帳簿がオフのときは feature_disabled"
              : "")
        : "読み取り権限が一つ以上必要です。変化ごとに対象の読み取り権限が必要です。給与の取引・支払予定には payroll:read も必要です。",
      security: operation.scope
        ? scopesOf(operation).map((scope) => ({ key: [scope] }))
        : [{ key: [] }],
      parameters,
      ...(isWrite && {
        requestBody: {
          required: true,
          description: `本文は ${operation.bodyLimitMB ?? 1} MB まで`,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: body,
                required: required.filter((name) => !inPath.has(name)),
                additionalProperties: false,
              },
            },
          },
        },
      }),
      responses: {
        [isWrite ? operation.status : 200]: {
          description: isWrite ? "30 日を過ぎた送り直しには `id` だけを返す" : "OK",
          ...(isWrite && {
            headers: {
              "Idempotency-Replayed": {
                description: "送り直しに、前の要求の応答を返したとき true",
                schema: { type: "string", enum: ["true"] },
              },
            },
          }),
          content: { "application/json": { schema: schemaOf(operation.output, "output") } },
        },
        ...Object.fromEntries(
          ERROR_RESPONSES.filter(
            ({ status }) =>
              (isWrite || !WRITE_ONLY.has(status) || (operation.conflict && status === "409")) &&
              (status !== "410" || operation.name === "changes.list"),
          ).map(({ status }) => [status, { $ref: `#/components/responses/Error${status}` }]),
        ),
      },
    };
  }

  const paths: Record<string, Json> = {};
  for (const group of OPERATION_GROUPS) {
    for (const operation of group.operations) {
      (paths[operation.path] ??= {})[operation.method.toLowerCase()] = {
        tags: [group.label],
        ...describe(operation),
      };
    }
  }
  const problem = schemaOf(problemSchema, "output");

  return {
    openapi: "3.1.0",
    info: { title: `${DEFAULT_BRAND_NAME} API`, version: "1" },
    servers: [{ url: "/api/v1" }],
    tags: OPERATION_GROUPS.map(({ label, contents }) => ({
      name: label,
      ...(contents !== undefined && { description: contents }),
    })),
    paths,
    components: {
      securitySchemes: {
        key: {
          type: "http",
          scheme: "bearer",
          description: "設定 › 外部連携 で発行したキー。操作ごとに権限が要る",
        },
      },
      parameters: {
        IdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description:
            "要求ごとに変える 1〜200 文字。同じキーで送り直すと、2 件目を作らずに前の応答を返す。30 日を過ぎた送り直しには、作った物の id だけを返す",
          schema: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
      responses: Object.fromEntries(
        ERROR_RESPONSES.map(({ status, codes }) => [
          `Error${status}`,
          {
            description: codes.map((code) => "`" + code + "`").join("、"),
            ...(status === "429" && {
              headers: {
                "Retry-After": { description: "待つ秒数", schema: { type: "integer" } },
              },
            }),
            content: { "application/problem+json": { schema: problem } },
          },
        ]),
      ),
      schemas,
    },
  };
}
