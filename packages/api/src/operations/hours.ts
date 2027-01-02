// Requires features: hours
import { fromDbDate, normalizeUserEmail, readWorkHours, saveWorkHours } from "@niho-finance/db";
import { z } from "zod";
import { ApiError } from "../errors";
import { dateRange, pageInput, pageOutput } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";
import { hoursResource } from "../resources";

const access = { access: "dealProfit", feature: "hours" } as const;
const id = z.string().min(1).max(64);
const list = defineOperation({
  ...access,
  name: "hours.list",
  summary: "工数の一覧",
  method: "GET",
  path: "/hours",
  scope: "hours:read",
  input: z.strictObject({
    from: z.iso.date(),
    to: z.iso.date().describe("開始日を含めて62日まで"),
    userId: id.optional(),
    ...pageInput,
  }),
  output: pageOutput(
    z.object({
      id,
      date: z.iso.date(),
      user: z.object({ id, name: z.string().nullable(), email: z.string() }),
      deal: z.object({ id, title: z.string() }).nullable(),
      category: z.object({ id, name: z.string() }).nullable(),
      minutes: z.int(),
      note: z.string().nullable(),
    }),
  ),
  async run(db, input) {
    const { gte, lte } = dateRange(input);
    if (lte!.getTime() - gte!.getTime() >= 62 * 86400000)
      throw new ApiError("invalid_request", "期間は62日以内にしてください");
    const rows = await readWorkHours(db, input);
    const items = rows
      .slice(0, input.limit)
      .map(({ id, workDate, user, deal, category, minutes, note }) => ({
        id,
        date: fromDbDate(workDate),
        user,
        deal: deal ? { id: deal.id, title: deal.title } : null,
        category,
        minutes,
        note,
      }));
    return { items, next: rows.length > input.limit ? items.at(-1)!.id : null };
  },
});
const replace = defineOperation({
  ...access,
  name: "hours.days.replace",
  summary: "1人の1日の工数を入れ替える",
  method: "PUT",
  path: "/hours/days",
  scope: "hours:write",
  status: 200,
  entity: "work_hour_day",
  input: z.strictObject({
    userId: id.optional(),
    email: z.email().optional(),
    date: z.iso.date(),
    expectedRevision: z.int().nonnegative().optional(),
    rows: z.array(
      z.strictObject({
        dealId: id.optional(),
        categoryId: id.optional(),
        minutes: z.int().min(0).max(1440),
        note: z.string().max(200).nullish(),
      }),
    ),
  }),
  output: z.object({ id, revision: z.int(), minutes: z.int() }),
  async run(tx, { userId, email, ...day }, context) {
    if (Boolean(userId) === Boolean(email))
      throw new ApiError("invalid_request", "利用者のIDかメールのどちらかを指定してください");
    const user = await tx.user.findUnique({
      where: userId ? { id: userId } : { email: normalizeUserEmail(email!) },
      select: { id: true },
    });
    if (!user) throw new ApiError("not_found", "利用者が見つかりません");
    const [result] = await saveWorkHours(
      tx,
      { userId: user.id, days: [day] },
      { ...context, replaceDay: true },
    );
    return {
      id: user.id + ":" + day.date,
      revision: result!.revision,
      minutes: day.rows.reduce((sum, row) => sum + row.minutes, 0),
    };
  },
});
export const hoursOperations = {
  resource: hoursResource.resource,
  label: hoursResource.label,
  operations: [list, replace],
} as const satisfies OperationGroup;
