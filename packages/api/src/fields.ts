/** The inputs and outputs that several operations share (27-platform §5.4 and §5.5). */
import { EXTERNAL_ID_PATTERN } from "@niho-finance/db";
import { z } from "zod";
import { ApiError } from "./errors";

export const base64Content = z
  .base64()
  .refine(
    (value) => Buffer.from(value, "base64").toString("base64") === value,
    "base64 の形式を確かめてください",
  );
export const externalIdField = z
  .string()
  .regex(EXTERNAL_ID_PATTERN, "先方の番号は半角の英数字と . _ : - で 100 文字以内にしてください")
  .describe("先方の番号。連携先ごとに重ならない");

export const yen = z.int();

export function safeYen(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError("JPY outside the safe integer range");
  return result;
}

export const dates = { from: z.iso.date().optional(), to: z.iso.date().optional() };

export const updated = {
  updatedFrom: z.iso.datetime().optional().describe("この時刻以後に変わった物（UTC）"),
};
export function dateRange(input: { from?: string | undefined; to?: string | undefined }) {
  if (input.from && input.to && input.from > input.to)
    throw new ApiError("invalid_request", "終了日は開始日以後にしてください");
  return {
    gte: input.from ? new Date(input.from) : undefined,
    lte: input.to ? new Date(input.to) : undefined,
  };
}

export const pageInput = {
  limit: z.coerce.number<number>().int().min(1).max(100).default(50),
  after: z.string().optional().describe("前の応答の next"),
};

export function pageOutput<Item extends z.ZodType>(item: Item) {
  return z.object({
    items: z.array(item),
    next: z.string().nullable().describe("続きがあるとき、次の要求の after"),
  });
}

/** One page of a short list that is read whole. `cursor` must be unique in it. */
export function pageOf<Item>(
  items: readonly Item[],
  { limit, after }: { limit: number; after?: string | undefined },
  cursor: (item: Item) => string,
): { items: Item[]; next: string | null } {
  let start = 0;
  if (after !== undefined) {
    start = items.findIndex((item) => cursor(item) === after) + 1;
    if (start === 0) {
      const message = "続きの位置が見つかりません。after を付けずに読み直してください";
      throw new ApiError("invalid_request", message, { errors: [{ field: "after", message }] });
    }
  }
  const page = items.slice(start, start + limit);
  const last = page.at(-1);
  return { items: page, next: last && start + limit < items.length ? cursor(last) : null };
}
