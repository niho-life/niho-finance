import { isCalendarDate, type CalendarDate, type Money } from "@niho-finance/ledger";
import { PayrollTableFormatError } from "./errors";
import { isYearMonth, type YearMonth } from "./month";
import { fromDecimalString, ratio, type Rational } from "./rational";
import type { PayrollTableKind, TableHeader } from "./tables";

export type JsonObject = Record<string, unknown>;

export interface Context {
  table: string;
}

export function fail(context: Context, path: string, problem: string): never {
  throw new PayrollTableFormatError(context.table, path, problem);
}

export function pathOf(path: string, key: string | number): string {
  if (typeof key === "number") return `${path}[${key}]`;
  return path === "" ? key : `${path}.${key}`;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readObject(
  context: Context,
  value: unknown,
  path: string,
  keys: readonly string[],
): JsonObject {
  if (!isJsonObject(value)) fail(context, path, "must be an object");
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) fail(context, pathOf(path, key), "is not a known field");
  }
  for (const key of keys) {
    if (!(key in value)) fail(context, pathOf(path, key), "is missing");
  }
  return value;
}

export function readArray(context: Context, value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(context, path, "must be an array");
  return value as readonly unknown[];
}

export function readText(context: Context, value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    fail(context, path, "must be a non-empty string");
  }
  return value;
}

export function readYen(context: Context, value: unknown, path: string): Money {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    fail(context, path, "must be a whole number of yen (0 or more)");
  }
  return BigInt(value);
}

export function readPositiveYen(context: Context, value: unknown, path: string): Money {
  const yen = readYen(context, value, path);
  if (yen === 0n) fail(context, path, "must be 1 yen or more");
  return yen;
}

export function readNullableYen(context: Context, value: unknown, path: string): Money | null {
  return value === null ? null : readYen(context, value, path);
}

const RATE_PATTERN = /^\d+(?:\.\d+)?$/;

/** A non-negative decimal string such as `"9.92"`, divided by `divisor` (100 for percent). */
export function readRate(
  context: Context,
  value: unknown,
  path: string,
  divisor: bigint,
): Rational {
  if (typeof value !== "string" || !RATE_PATTERN.test(value)) {
    fail(context, path, 'must be a decimal string such as "9.92"');
  }
  const rate = fromDecimalString(value);
  return ratio(rate.num, rate.den * divisor);
}

export function readDate(context: Context, value: unknown, path: string): CalendarDate {
  if (!isCalendarDate(value)) fail(context, path, "must be a date (YYYY-MM-DD)");
  return value;
}

export function readYearMonth(context: Context, value: unknown, path: string): YearMonth {
  if (!isYearMonth(value)) fail(context, path, "must be a month (YYYY-MM)");
  return value;
}

const HEADER_KEYS = [
  "kind",
  "id",
  "title",
  "effectiveFrom",
  "effectiveTo",
  "legalBasis",
  "source",
] as const;

export function readHeader<Kind extends PayrollTableKind, Period extends string>(
  json: unknown,
  kind: Kind,
  bodyKeys: readonly string[],
  readPeriod: (context: Context, value: unknown, path: string) => Period,
): { context: Context; object: JsonObject; header: TableHeader<Kind, Period> } {
  const context: Context = {
    table: isJsonObject(json) && typeof json.id === "string" ? json.id : kind,
  };
  const object = readObject(context, json, "", [...HEADER_KEYS, ...bodyKeys]);
  if (object.kind !== kind) fail(context, "kind", `must be "${kind}"`);
  const id = readText(context, object.id, "id");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) fail(context, "id", "must be kebab-case");
  const effectiveFrom = readPeriod(context, object.effectiveFrom, "effectiveFrom");
  const effectiveTo =
    object.effectiveTo === null ? null : readPeriod(context, object.effectiveTo, "effectiveTo");
  if (effectiveTo !== null && effectiveTo < effectiveFrom) {
    fail(context, "effectiveTo", "must not be before effectiveFrom");
  }
  const source = readObject(context, object.source, "source", [
    "url",
    "fetchedAt",
    "sha256",
    "note",
  ]);
  const url = readText(context, source.url, "source.url");
  if (!/^https:\/\/\S+$/.test(url)) fail(context, "source.url", "must be an https URL");
  const sha256 = source.sha256 === null ? null : readText(context, source.sha256, "source.sha256");
  if (sha256 !== null && !/^[0-9a-f]{64}$/.test(sha256)) {
    fail(context, "source.sha256", "must be 64 lowercase hex digits or null");
  }
  return {
    context,
    object,
    header: {
      kind,
      id,
      title: readText(context, object.title, "title"),
      effectiveFrom,
      effectiveTo,
      legalBasis: readText(context, object.legalBasis, "legalBasis"),
      source: {
        url,
        fetchedAt: readDate(context, source.fetchedAt, "source.fetchedAt"),
        sha256,
        note: readText(context, source.note, "source.note"),
      },
    },
  };
}
