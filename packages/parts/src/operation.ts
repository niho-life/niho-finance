import { z } from "zod";
import { ja } from "zod/v4/locales";
import { isCalendarDate } from "@niho-finance/ledger";

/** A law, rate table or form version a result was computed with. */
export interface Basis {
  id: string;
  title: string;
  from: string;
  /** `null`: no end is set. */
  to: string | null;
}

export interface Operation {
  name: string;
  title: string;
  input: z.ZodType;
  run(input: unknown): { result: unknown; basis?: readonly Basis[] };
}

export interface Part {
  name: string;
  title: string;
  version: string;
  operations: readonly Operation[];
  /** The rates and tables the part has, with the periods they cover. */
  periods: readonly Basis[];
}

export function defineOperation<Schema extends z.ZodType>(operation: {
  name: string;
  title: string;
  input: Schema;
  run(input: z.output<Schema>): { result: unknown; basis?: readonly Basis[] };
}): Operation {
  return operation;
}

/** Whole yen. JSON has no integers beyond ±9,007,199,254,740,991, so nothing outside is taken. */
export const yen = z
  .int({ error: "円の整数で指定してください（±9,007,199,254,740,991 まで）" })
  .transform((value) => BigInt(value));
export const date = z
  .string()
  .refine(isCalendarDate, { error: "日付は YYYY-MM-DD で指定してください" })
  .transform((value) => value);
export const text = z.string({ error: "文字で指定してください" });

export interface OperationProblem {
  /** Path in the input, e.g. `lines.0.amount`. */
  field?: string;
  code: string;
  message: string;
}

export class InputError extends Error {
  readonly errors: readonly OperationProblem[];
  constructor(
    problem: string | readonly OperationProblem[],
    field?: string,
    code = "INVALID_INPUT",
  ) {
    super(typeof problem === "string" ? problem : "入力を確かめてください");
    this.errors = typeof problem === "string" ? [{ message: problem, field, code }] : problem;
  }
}

export type OperationOutput =
  | { part: string; version: string; operation: string; result: unknown; basis: readonly Basis[] }
  | { error: { code: string; message: string; errors: OperationProblem[] } };

/** Amounts go out as the integers they came in as; a larger one is an error, never a rounded value. */
function toJson(value: unknown): unknown {
  if (typeof value === "bigint") {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new InputError("計算した金額が扱える範囲を超えました");
    return number;
  }
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) =>
        item === undefined ? [] : [[key, toJson(item)]],
      ),
    );
  }
  return value;
}

/** The problems the calculations name themselves (`issues` of 給与, `errors` of 帳簿). */
function problemsOf(error: Error): OperationProblem[] {
  const { issues, errors } = error as { issues?: unknown; errors?: unknown };
  const list = (
    Array.isArray(issues) ? issues : Array.isArray(errors) ? errors : []
  ) as OperationProblem[];
  if (!list.every((row) => row && typeof row.code === "string" && typeof row.message === "string"))
    return [];
  return list.map((row: OperationProblem) => ({
    ...(row.field ? { field: row.field } : {}),
    code: row.code,
    message: row.message,
  }));
}

export function runOperation(part: Part, name: string, input: unknown): OperationOutput {
  const operation = part.operations.find((row) => row.name === name);
  if (!operation) {
    return {
      error: {
        code: "UNKNOWN_OPERATION",
        message: `操作がありません（${part.operations.map((row) => row.name).join("・")}）`,
        errors: [],
      },
    };
  }
  const parsed = operation.input.safeParse(input, { error: ja().localeError });
  if (!parsed.success) {
    return {
      error: {
        code: "INVALID_INPUT",
        message: "入力を確かめてください",
        errors: parsed.error.issues.flatMap((issue) =>
          (issue.code === "unrecognized_keys" ? issue.keys : [undefined]).map((key) => ({
            field: [...issue.path, ...(key === undefined ? [] : [key])].join("."),
            code: issue.code.toUpperCase(),
            message: key === undefined ? issue.message : "知らない項目です",
          })),
        ),
      },
    };
  }
  try {
    const { result, basis = [] } = operation.run(parsed.data);
    return {
      part: part.name,
      version: part.version,
      operation: name,
      result: toJson(result),
      basis,
    };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const errors = error instanceof InputError ? [...error.errors] : problemsOf(error);
    const missing =
      error.name === "PayrollTableMissingError" ||
      errors.some((row) => row.code === "TAX_RULE_MISSING" || row.code === "UNSUPPORTED_PERIOD");
    // Anything else is a defect of the part, not of the input.
    if (!errors.length && !missing) throw error;
    return {
      error: {
        code: missing ? "UNSUPPORTED_PERIOD" : "INVALID_INPUT",
        message: missing ? "この期間の表がありません" : "入力を確かめてください",
        errors,
      },
    };
  }
}

export function inputSchema(operation: Operation) {
  return z.toJSONSchema(operation.input, { io: "input", unrepresentable: "any" });
}

export const internalError = {
  error: { code: "INTERNAL_ERROR", message: "部品の不具合です", errors: [] },
};

export function stackFrames(error: unknown): string[] {
  // The thrown message can contain input. Keep only V8 stack frames on stderr.
  if (!(error instanceof Error)) return [];
  return error.stack?.split("\n").filter((line) => /^ {4}at .*:\d+:\d+\)?$/.test(line)) ?? [];
}
