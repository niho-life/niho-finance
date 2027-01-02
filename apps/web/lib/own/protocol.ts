import { z } from "zod";
import { ERROR_STATUS, type ApiError, type ErrorCode } from "@niho-finance/api/problem";
import { targets } from "./items";
export const MB = 1024 * 1024;
export const resultLimit = 4 * MB;
export const messageLimit = 1000;
export const hash = z.string().regex(/^[0-9a-f]{64}$/);
const number = z.int().min(1).max(messageLimit);
export const requestKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[!-~]+$/);
const key = z.string().max(200).nullable();
const user = z.strictObject({
  id: z.string(),
  name: z.string().nullable(),
  role: z.enum(["owner", "viewer", "employee", "accountant"]),
});
export const run = z.strictObject({
  type: z.literal("run"),
  contract: z.literal(2),
  hash,
  kind: z.enum(["api", "change"]),
  name: z.string(),
  input: z.json(),
  key,
  user: user.nullable(),
  today: z.iso.date(),
  remaining: z.int().min(1).max(20000),
});
export type Run = z.infer<typeof run>;
const askBase = { type: z.literal("ask"), number };
export const ask = z.discriminatedUnion("action", [
  z.strictObject({ ...askBase, action: z.literal("call"), name: z.string(), input: z.json(), key }),
  z.strictObject({
    ...askBase,
    action: z.literal("sql"),
    text: z.string(),
    values: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
  }),
  z.strictObject({
    ...askBase,
    action: z.literal("values.get"),
    on: z.enum(targets),
    id: z.string(),
  }),
  z.strictObject({
    ...askBase,
    action: z.literal("values.set"),
    on: z.enum(targets),
    id: z.string(),
    values: z.record(z.string(), z.json()),
  }),
  z.strictObject({ ...askBase, action: z.literal("begin") }),
  z.strictObject({ ...askBase, action: z.literal("rollback") }),
  z.strictObject({ ...askBase, action: z.literal("commit") }),
]);
export type Ask = z.infer<typeof ask>;
const problem = z.strictObject({
  code: z.enum(Object.keys(ERROR_STATUS) as ErrorCode[]),
  detail: z.string().min(1).max(500),
  fields: z.strictObject({
    errors: z
      .array(z.strictObject({ field: z.string().max(100), message: z.string().max(500) }))
      .max(50)
      .optional(),
    existingId: z.string().max(200).optional(),
  }),
});
export function issue(error: ApiError) {
  return problem.parse({ code: error.code, detail: error.message, fields: error.extra });
}
export function problemError(value: z.infer<typeof problem>, ErrorType: typeof ApiError) {
  return new ErrorType(value.code, value.detail, value.fields);
}
export const answer = z.union([
  z.strictObject({ type: z.literal("answer"), number, value: z.json() }),
  z.strictObject({ type: z.literal("answer"), number, error: problem }),
]);
export const result = z.union([
  z.strictObject({ type: z.literal("done"), value: z.json() }),
  z.strictObject({ type: z.literal("failed"), kind: z.enum(["release", "timeout", "error"]) }),
  z.strictObject({ type: z.literal("failed"), kind: z.literal("api"), error: problem }),
]);
export function encode(value: unknown, limit = MB) {
  const line = JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? String(item) : item,
  );
  if (Buffer.byteLength(line) > limit) throw new Error("size");
  return line + "\n";
}
export class Lines {
  private parts: Buffer[] = [];
  private size = 0;
  private large = false;
  private decoder = new TextDecoder("utf-8", { fatal: true });
  constructor(private limit = MB) {}
  push(chunk: Buffer, receive: (value: unknown, size: number) => void) {
    let offset = 0;
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset);
      const part = chunk.subarray(offset, end < 0 ? chunk.length : end);
      this.size += part.length;
      if (this.size > this.limit) throw new Error("size");
      this.parts.push(part);
      if (this.size > MB && !this.large) {
        const prefix = this.parts[0]?.subarray(0, 14);
        const header = prefix?.length === 14 ? prefix : Buffer.concat(this.parts, 14);
        if (header.toString() !== '{"type":"done"') throw new Error("size");
        this.large = true;
      }
      if (end < 0) return;
      const value: unknown = JSON.parse(this.decoder.decode(Buffer.concat(this.parts, this.size)));
      const length = this.size;
      this.parts = [];
      this.size = 0;
      this.large = false;
      receive(value, length);
      offset = end + 1;
    }
  }
  finish() {
    if (this.size) throw new Error("incomplete");
  }
}
