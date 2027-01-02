import { isCalendarDate, parseYenInput, type CalendarDate, type Money } from "@niho-finance/ledger";
import { z } from "zod";

export type Conversion<T> = { ok: true; value: T } | { ok: false; message: string };

/** Strings are trimmed; `null` / `undefined` (a missing form field) become "". */
export function asText(value: unknown): unknown {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (value === null || value === undefined) return "";
  return value;
}

/** A form field converted from its text; the conversion reports the owner-facing problem. */
export function fromText<T>(label: string, convert: (text: string) => Conversion<T>) {
  return z
    .preprocess(asText, z.string({ error: `${label}の形式が正しくありません` }))
    .transform((text, ctx): T => {
      const result = convert(text);
      if (result.ok) return result.value;
      ctx.addIssue({ code: "custom", message: result.message });
      return z.NEVER;
    });
}

export const ok = <T>(value: T): Conversion<T> => ({ ok: true, value });

/**
 * An optional field: a missing key, `null` or "" all become `null`, and the key is optional in the
 * input type. In update schemas add `.optional()` again so that a missing key leaves the column as is.
 */
export function orNull<T>(schema: z.ZodType<T | null>) {
  return schema.optional().transform((value): T | null => value ?? null);
}
export const problem = (message: string): Conversion<never> => ({ ok: false, message });

export function requiredText(label: string, max = 200) {
  return fromText(label, (text) => {
    if (text === "") return problem(`${label}を入力してください`);
    if (text.length > max) return problem(`${label}は ${max} 文字以内にしてください`);
    return ok(text);
  });
}

/** Empty → `null`. */
export function optionalText(label: string, max = 500) {
  return orNull(
    fromText(label, (text): Conversion<string | null> => {
      if (text.length > max) return problem(`${label}は ${max} 文字以内にしてください`);
      return ok(text === "" ? null : text);
    }),
  );
}

export function requiredDate(label: string) {
  return fromText(label, (text): Conversion<CalendarDate> => {
    if (text === "") return problem(`${label}を入力してください`);
    if (!isCalendarDate(text)) return problem(`${label}は 2026-11-02 の形の日付にしてください`);
    return ok(text);
  });
}

/** Empty → `null`. */
export function optionalDate(label: string) {
  return orNull(
    fromText(label, (text): Conversion<CalendarDate | null> => {
      if (text === "") return ok(null);
      if (!isCalendarDate(text)) return problem(`${label}は 2026-11-02 の形の日付にしてください`);
      return ok(text);
    }),
  );
}

/** Whole yen, 1 or more. Accepts `50000`, `50,000`, full-width digits and bigint. */
export function positiveYen(label: string) {
  return fromText(label, (text): Conversion<Money> => {
    if (text === "") return problem(`${label}を入力してください`);
    const amount = parseYenInput(text);
    if (amount === null) return problem(`${label}は円の整数で入力してください`);
    if (amount <= 0n) return problem(`${label}は 1 円以上にしてください`);
    return ok(amount);
  });
}

/** Whole yen, negative allowed; empty → `null`. */
export function optionalSignedYen(label: string) {
  return orNull(
    fromText(label, (text): Conversion<Money | null> => {
      if (text === "") return ok(null);
      const amount = parseYenInput(text, { allowNegative: true });
      if (amount === null) return problem(`${label}は円の整数で入力してください`);
      return ok(amount);
    }),
  );
}

export function toHalfWidthDigits(text: string): string {
  return text.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
}

export function convertInteger(
  label: string,
  text: string,
  min: number,
  max: number,
): Conversion<number> {
  const normalized = toHalfWidthDigits(text);
  if (!/^\d+$/.test(normalized)) return problem(`${label}は整数で入力してください`);
  const value = Number(normalized);
  if (value < min || value > max) return problem(`${label}は ${min}〜${max} にしてください`);
  return ok(value);
}

export function integerInRange(label: string, min: number, max: number) {
  return fromText(label, (text) => {
    if (text === "") return problem(`${label}を入力してください`);
    return convertInteger(label, text, min, max);
  });
}

/** Empty → `null`. */
export function optionalIntegerInRange(label: string, min: number, max: number) {
  return orNull(
    fromText(label, (text): Conversion<number | null> =>
      text === "" ? ok(null) : convertInteger(label, text, min, max),
    ),
  );
}

export function idField(label: string) {
  return fromText(label, (text) => {
    if (text === "") return problem(`${label}を選んでください`);
    if (text.length > 64) return problem(`${label}が正しくありません`);
    return ok(text);
  });
}

/** Empty → `null` (e.g. 「なし」 in a select). */
export function optionalIdField(label: string) {
  return orNull(
    fromText(label, (text): Conversion<string | null> => {
      if (text.length > 64) return problem(`${label}が正しくありません`);
      return ok(text === "" ? null : text);
    }),
  );
}

/** `true` / `false`, a checkbox's `on`, or the strings `"true"` / `"false"`. */
export function booleanField(label: string) {
  return z.preprocess(
    (value) => {
      if (typeof value === "boolean") return value;
      if (value === "on" || value === "true") return true;
      if (value === "" || value === "false" || value === null || value === undefined) return false;
      return value;
    },
    z.boolean({ error: `${label}の形式が正しくありません` }),
  );
}

export function enumField<const T extends readonly [string, ...string[]]>(
  label: string,
  values: T,
) {
  return z.preprocess(asText, z.enum(values, { error: `${label}を選んでください` }));
}

/** One of `values`; a missing key, `null` or "" → `fallback`. */
export function enumWithDefault<const T extends readonly [string, ...string[]]>(
  label: string,
  values: T,
  fallback: T[number],
) {
  return fromText(label, (text): Conversion<T[number]> => {
    if (text === "") return ok(fallback);
    if (!(values as readonly string[]).includes(text)) return problem(`${label}を選んでください`);
    return ok(text as T[number]);
  })
    .optional()
    .transform((value): T[number] => value ?? fallback);
}

export function nonNegativeYen<Empty = Money>(label: string, options: { emptyAs?: Empty } = {}) {
  return fromText(label, (text): Conversion<Money | Empty> => {
    if (text === "") {
      return options.emptyAs === undefined
        ? problem(`${label}を入力してください`)
        : ok(options.emptyAs);
    }
    const amount = parseYenInput(text);
    if (amount === null) return problem(`${label}は 0 円以上の円の整数で入力してください`);
    return ok(amount);
  });
}
