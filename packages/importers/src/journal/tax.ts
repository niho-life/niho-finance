import { TAX_CATEGORIES, type Side, type TaxCategoryCode } from "@niho-finance/ledger";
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

const taxable =
  /^(課税売上|課対仕入|課税仕入)([内込外別]?)(軽減)?(10|8)%(\(軽(?:減)?\))?(適格|区分(?:80|70|50|30)%)?$/;

export function sourceTaxInput(name: string): TaxInput {
  const mode = /^[^0-9%]*?(内|込|外|別)(?=軽減|\d)/.exec(headerKey(name))?.[1];
  return mode === "別" ? "separate" : mode ? "included" : "unspecified";
}

export function parseSourceTaxName(name: string, _side: Side): SourceTax {
  const key = headerKey(name);
  const direct = names.get(key);
  if (direct) return { code: direct, input: "unspecified" };
  const match = taxable.exec(
    key.replace(/^課対仕入\(控除80%\)(10%|8%\(軽減\))$/, "課対仕入$1区分80%"),
  );
  if (!match) return { unknown: name };
  const [, category, , before, rate, after, invoice] = match;
  const reduced = Boolean(before || after);
  if ((rate === "8") !== reduced || (before && after)) return { unknown: name };
  const input = sourceTaxInput(name);
  if (category === "課税売上") {
    if (invoice && invoice !== "適格") return { unknown: name };
    return { code: reduced ? "sales_8r" : "sales_10", input };
  }
  const transitional = invoice?.startsWith("区分");
  return {
    code: reduced
      ? transitional
        ? "purchase_8r_ni"
        : "purchase_8r"
      : transitional
        ? "purchase_10_ni"
        : "purchase_10",
    input,
  };
}
