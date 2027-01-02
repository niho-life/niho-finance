import { isTaxCategoryCode, parseYenInput, type Money } from "@niho-finance/ledger";

import { type Conversion, fromText, ok, orNull, problem } from "../schema-fields";
export {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  positiveYen,
  optionalSignedYen,
  integerInRange,
  optionalIntegerInRange,
  idField,
  optionalIdField,
  booleanField,
  enumField,
  nonNegativeYen,
} from "../schema-fields";
export * from "../user-schemas";

export function taxCategoryCodeField(label = "税区分") {
  return fromText(label, (text) => {
    if (text === "") return problem(`${label}を選んでください`);
    if (!isTaxCategoryCode(text)) return problem(`${label}が正しくありません`);
    return ok(text);
  });
}

/** Empty → `null`. */
export function optionalTaxCategoryCodeField(label = "税区分") {
  return orNull(
    fromText(label, (text): Conversion<string | null> => {
      if (text === "") return ok(null);
      if (!isTaxCategoryCode(text)) return problem(`${label}が正しくありません`);
      return ok(text);
    }),
  );
}

/** 法人番号: normalized (full-width digits, hyphens) and check-digit verified. Empty → `null`. */
export * from "../company-schema";

/** Whole yen, 1 or more; empty or 0 → `null` (an optional amount such as a transfer fee). */
export function optionalPositiveYen(label: string) {
  return orNull(
    fromText(label, (text): Conversion<Money | null> => {
      if (text === "") return ok(null);
      const amount = parseYenInput(text);
      if (amount === null) return problem(`${label}は円の整数で入力してください`);
      return ok(amount === 0n ? null : amount);
    }),
  );
}

/** Whole yen, negative allowed (a discount), 0 allowed; required. */
export function signedYen(label: string) {
  return fromText(label, (text): Conversion<Money> => {
    if (text === "") return problem(`${label}を入力してください`);
    const amount = parseYenInput(text, { allowNegative: true });
    if (amount === null) return problem(`${label}は円の整数で入力してください`);
    return ok(amount);
  });
}

/** Whole yen, 0 or more; empty → `null`. Accepts `3980`, `3,980`, full-width digits and bigint. */
export function optionalNonNegativeYen(label: string) {
  return orNull(
    fromText(label, (text): Conversion<Money | null> => {
      if (text === "") return ok(null);
      const amount = parseYenInput(text);
      if (amount === null) return problem(`${label}は 0 以上の円の整数で入力してください`);
      return ok(amount);
    }),
  );
}

/** One of `values`; empty → `null` (e.g. 「すべて」 in a select). */
export function optionalEnumField<const T extends readonly [string, ...string[]]>(
  label: string,
  values: T,
) {
  return orNull(
    fromText(label, (text): Conversion<T[number] | null> => {
      if (text === "") return ok(null);
      if (!(values as readonly string[]).includes(text)) return problem(`${label}を選んでください`);
      return ok(text as T[number]);
    }),
  );
}
