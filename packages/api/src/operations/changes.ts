import { latestChange, readChanges } from "@niho-finance/db";
import { z } from "zod";
import { ApiError } from "../errors";
import { defineOperation, type OperationGroup } from "../operation";

const read = {
  method: "GET",
  scope: null,
  transactional: true,
  access: "viewer",
  feature: null,
} as const;

const list = defineOperation({
  ...read,
  name: "changes.list",
  summary: "変化を順に取得する",
  path: "/changes",
  input: z.strictObject({
    after: z.string().max(128).optional().describe("前回の next。省略時は保存期間の最初から"),
    limit: z.coerce
      .number<number>()
      .int()
      .min(1)
      .max(100)
      .default(100)
      .describe("権限で絞る前に調べる件数"),
  }),
  output: z.strictObject({
    data: z.array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        entity: z.string(),
        entityId: z.string(),
        externalId: z.string().nullable(),
        relatedId: z.string().nullable(),
        occurredAt: z.iso.datetime(),
      }),
    ),
    next: z.string().describe("空のページでも次に使う値"),
    hasMore: z.boolean(),
  }),
  async run(tx, input, context) {
    const result = await readChanges(tx, input, context);
    if (!result) throw new ApiError("cursor_expired", "最新の番号を控え、一覧を読み直してください");
    return result;
  },
});

const latest = defineOperation({
  ...read,
  name: "changes.latest",
  summary: "変化の最新の番号を取得する",
  path: "/changes/latest",
  input: z.strictObject({}),
  output: z.strictObject({ next: z.string() }),
  run: latestChange,
});

export const changeOperations = {
  resource: "changes",
  label: "変化",
  operations: [list, latest],
} as const satisfies OperationGroup;
