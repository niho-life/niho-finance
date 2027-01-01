import { TAX_CATEGORIES, type Money, type Side, type TaxCategoryCode } from "@niho-finance/ledger";
import { FREEE_TAX_NAMES, YAYOI_TAX_NAMES } from "@niho-finance/reports";
import { headerKey } from "../csv/cells";

export type TaxInput = "included" | "separate" | "unspecified";
export type SourceTax = { code: TaxCategoryCode; input: TaxInput } | { unknown: string };

const names = new Map<string, TaxCategoryCode>();
for (const { code, name } of TAX_CATEGORIES) {
  names.set(headerKey(name), code);
  // An export name shared with an ordinary purchase or 対象外 is ambiguous.
  for (const table of [FREEE_TAX_NAMES, YAYOI_TAX_NAMES]) {
    const label = table[code];
    if (label && !names.has(headerKey(label))) names.set(headerKey(label), code);
  }
}
names.set("対象外", "na");
names.set("", "na");
// freee.
names.set("不課税", "na");
names.set("対外売上", "sales_out");
names.set("対外仕入", "purchase_out");

/** 返 is a return of the same sale or purchase: it stands on the opposite side. */
const taxable =
  /^(課税売上|課税売返|課対仕入|課対仕返|課税仕入)(\(控(?:80|70|50|30|除(?:80|70|50|30)%)\))?([内込外別]?)(軽減|\(軽\))?(10|8|1)%(\(軽(?:減)?\))?(適格|区分(?:80|70|50|30)%|(?:80|70|50|30)%控除|控除なし)?$/;

/**
 * The creditable share a name of 経過措置 states: 「区分80%」 (弥生), 「（控80）」 (freee), 「80%控除」 and
 * 「控除なし」 (マネーフォワード).
 */
export function sourceDeductiblePercent(name: string): number | null {
  const key = headerKey(name);
  if (key.endsWith("控除なし")) return 0;
  const ratio = /(?:区分|控除?)(80|70|50|30)(?=[%)])|(80|70|50|30)%控除$/.exec(key);
  return ratio ? Number(ratio[1] ?? ratio[2]) : null;
}

/**
 * The whole tax of which `written` is the creditable share (経過措置, 控70: 200 for 140). The ledger
 * keeps the whole one (02-accounting-rules §3). `expected` is worked out from the amount; when the
 * source rounded in another way, it is the smallest tax whose share is the written one.
 */
export function wholeTaxAmount(written: Money, expected: Money, percent: number): Money {
  if (percent === 0 || (expected * BigInt(percent)) / 100n === written) return expected;
  return (written * 100n + BigInt(percent - 1)) / BigInt(percent);
}

export function sourceTaxInput(name: string): TaxInput {
  const mode = /^[^0-9%]*?(内|込|外|別)(?=軽減|\d)/.exec(
    headerKey(name).replace(/\(控.*?\)/, ""),
  )?.[1];
  return mode === "別" ? "separate" : mode ? "included" : "unspecified";
}

export function parseSourceTaxName(name: string, _side: Side): SourceTax {
  const key = headerKey(name);
  const direct = names.get(key);
  if (direct) return { code: direct, input: "unspecified" };
  const match = taxable.exec(key);
  if (!match) return { unknown: name };
  const [, category, share, , before, rate, after, invoice] = match;
  // 8% is 軽減 with its mark only (the old rate has none), and 10% never has one. 1% is food alone.
  const marked = Boolean(before || after);
  if ((rate !== "1" && (rate === "8") !== marked) || (before && after) || (share && invoice))
    return { unknown: name };
  const suffix = rate === "10" ? "10" : rate === "8" ? "8r" : "1r";
  const input = sourceTaxInput(name);
  if (category!.startsWith("課税売")) {
    if (share || (invoice && invoice !== "適格")) return { unknown: name };
    return { code: `sales_${suffix}`, input };
  }
  const transitional = Boolean(share) || (invoice !== undefined && invoice !== "適格");
  return { code: transitional ? `purchase_${suffix}_ni` : `purchase_${suffix}`, input };
}
