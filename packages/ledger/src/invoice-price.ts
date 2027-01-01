import { formatYen, type Money } from "./money";
import { parseYenInput } from "./yen-input";
/** Quantities are held as hundredths (`1.5` → `150n`): never floating point. */
export const QUANTITY_SCALE = 100n;

const QUANTITY_PATTERN = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

function toHalfWidth(text: string): string {
  return text
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[．。]/g, ".")
    .replace(/[,，、]/g, "");
}

/**
 * A quantity typed by the owner → hundredths: `1`, `1.5`, `0.25`, `1,000`, full-width digits.
 * At most 2 decimals and 9 integer digits. `null` when it is not such a number or not above 0.
 */
export function parseQuantity(text: string): bigint | null {
  const match = QUANTITY_PATTERN.exec(toHalfWidth(text.trim()));
  if (!match?.[1]) return null;
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const value = BigInt(match[1]) * QUANTITY_SCALE + BigInt(fraction);
  return value > 0n ? value : null;
}

/** Hundredths → the shortest decimal text: `150n` → `"1.5"`, `105n` → `"1.05"`, `300n` → `"3"`. */
export function formatQuantity(hundredths: bigint): string {
  const negative = hundredths < 0n;
  const value = negative ? -hundredths : hundredths;
  const whole = (value / QUANTITY_SCALE).toString();
  const fraction = (value % QUANTITY_SCALE).toString().padStart(2, "0").replace(/0+$/, "");
  const text = fraction ? `${whole}.${fraction}` : whole;
  return negative ? `-${text}` : text;
}

export type UnitPrice = Money | string;

export function priceHundredths(text: string): bigint | null {
  const normalized = text
    .normalize("NFKC")
    .trim()
    .replace(/^¥\s*/, "")
    .replace(/\s*円$/, "");
  const match = /^([-−]?)\s*([\d,]+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match?.[2]) return null;
  const whole = parseYenInput(match[2]);
  if (whole === null) return null;
  const value = whole * QUANTITY_SCALE + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -value : value;
}

export function parseUnitPrice(text: string): UnitPrice | null {
  const scaled = priceHundredths(text);
  if (scaled === null) return null;
  return scaled % QUANTITY_SCALE === 0n ? scaled / QUANTITY_SCALE : formatQuantity(scaled);
}

export function formatUnitPrice(price: UnitPrice): string {
  if (typeof price === "bigint") return formatYen(price);
  return price.replace(/\B(?=(\d{3})+\.)/g, ",");
}
