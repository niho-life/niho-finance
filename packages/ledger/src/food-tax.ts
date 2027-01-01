import { isCalendarDate, type CalendarDate } from "./date";
import { bookOnlyPurchase, FOOD_RATE_PERIOD } from "./tax-categories";

/** 新聞図書費: a newspaper subscription stays at 8% while food and drink are at 1%. */
export const NEWSPAPER_ACCOUNT_CODE = "5420";

/** 8%（軽減） and 1%（飲食料品） of the same use. */
const FOOD_TAX_PAIRS = [
  ["sales_8r", "sales_1r"],
  ["purchase_8r", "purchase_1r"],
  ["purchase_8r_ni", "purchase_1r_ni"],
  ["purchase_8r_books_small", "purchase_1r_books_small"],
  ["purchase_8r_books_vending", "purchase_1r_books_vending"],
] as const;
const TO_FOOD: ReadonlyMap<string, string> = new Map(FOOD_TAX_PAIRS);
const TO_REDUCED: ReadonlyMap<string, string> = new Map(
  FOOD_TAX_PAIRS.map(([reduced, food]) => [food, reduced]),
);

/** 1%（飲食料品）, インボイスなし and 帳簿のみ特例 included. */
export function isFoodTaxCategory(code: string): boolean {
  return TO_REDUCED.has(code);
}

/** 8%（軽減）, インボイスなし and every 帳簿のみ特例 included. */
export function isReducedTaxCategory(code: string): boolean {
  return TO_FOOD.has(code) || bookOnlyPurchase(code)?.ratePercent === 8;
}

/** One is the 8%（軽減） and the other the 1%（飲食料品） of the same use. */
export function differsOnlyInFoodRate(a: string, b: string): boolean {
  return TO_FOOD.get(a) === b || TO_REDUCED.get(a) === b;
}

export interface TaxCategoryOnInput {
  /** The transaction's date. Until it is a full date, the code stays as it is. */
  date: string;
  /**
   * Where the candidate comes from: a setting (科目・取引先・経費の種類・自動ルール), the date of the
   * past entry it was read from, or `saved` for what is posted without a look (定期取引・毎月の経費).
   */
  origin: "default" | "saved" | CalendarDate;
  accountCode?: string | null | undefined;
  /** The rate written on the evidence, when one was read: it decides between 8% and 1%. */
  evidenceRate?: number | null | undefined;
}

/**
 * The tax category a default or a candidate has on a transaction date (02 §3). Only for values the
 * user has not chosen by hand.
 */
export function taxCategoryCodeOn(code: string, input: TaxCategoryOnInput): string;
export function taxCategoryCodeOn(code: string | null, input: TaxCategoryOnInput): string | null;
export function taxCategoryCodeOn(code: string | null, input: TaxCategoryOnInput): string | null {
  const { date, origin } = input;
  if (code === null || !isCalendarDate(date)) return code;
  if (date < FOOD_RATE_PERIOD.from || input.evidenceRate === 8) return TO_REDUCED.get(code) ?? code;
  // After the period too: a seller can still have charged 1%.
  if (input.evidenceRate === 1) return TO_FOOD.get(code) ?? code;
  if (date > FOOD_RATE_PERIOD.to) return TO_REDUCED.get(code) ?? code;
  if (origin === "saved" || (origin !== "default" && origin >= FOOD_RATE_PERIOD.from)) return code;
  if (input.accountCode === NEWSPAPER_ACCOUNT_CODE) return code;
  return TO_FOOD.get(code) ?? code;
}

/**
 * Whether a list of choices has the code: 1% from its first day, and always where there is no date
 * (settings) or where it is the chosen value.
 */
export function offersTaxCategory(
  code: string,
  date: string | null | undefined,
  selected?: string | null,
): boolean {
  return (
    !isFoodTaxCategory(code) ||
    code === selected ||
    !date ||
    !isCalendarDate(date) ||
    date >= FOOD_RATE_PERIOD.from
  );
}
