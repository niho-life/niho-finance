import type { InvoiceItemValues } from "@niho-finance/db";
import {
  formatQuantity,
  formatUnitPrice,
  isCalendarDate,
  offersTaxCategory,
  parseUnitPrice,
  priceHundredths,
  resolveTaxRule,
  STANDARD_TAX_RATE_RULES,
  type TaxRateRule,
} from "@niho-finance/ledger";

type Values = { unitPrice: string; unit: string; taxCategoryCode: string };
export type AppliedItem = { values: Values; notice?: string };

/** 「税込 1,000 円」, or nothing for an item without a price. */
export function itemPriceLabel(item: InvoiceItemValues) {
  const price = item.unitPrice === null ? null : parseUnitPrice(item.unitPrice);
  if (price === null) return "";
  return `${item.pricesIncludeTax ? "税込" : "税抜"} ${formatUnitPrice(price)} 円`;
}

export function invoiceItemValues(
  item: InvoiceItemValues,
  line: Values,
  options: {
    taxDate: string;
    pricesIncludeTax: boolean;
    supplier?: boolean | undefined;
    taxRules?: readonly TaxRateRule[] | undefined;
    previous?: AppliedItem | undefined;
  },
): AppliedItem | undefined {
  const previous = options.previous?.values;
  if (
    line.unitPrice &&
    (!previous ||
      line.unitPrice !== previous.unitPrice ||
      line.unit !== previous.unit ||
      line.taxCategoryCode !== previous.taxCategoryCode)
  )
    return;
  const taxCategoryCode = offersTaxCategory(item.taxCategoryCode, options.taxDate)
    ? item.taxCategoryCode
    : line.taxCategoryCode;
  const values = { unitPrice: "", unit: item.unit ?? "", taxCategoryCode };
  if (options.supplier || item.unitPrice === null) return { values };
  if (item.pricesIncludeTax === options.pricesIncludeTax)
    return { values: { ...values, unitPrice: item.unitPrice } };
  const rate = isCalendarDate(options.taxDate)
    ? resolveTaxRule(
        item.taxCategoryCode,
        options.taxDate,
        options.taxRules ?? STANDARD_TAX_RATE_RULES,
      )
    : undefined;
  const price = priceHundredths(item.unitPrice);
  if (rate && price !== null) {
    const factor = 100n + BigInt(rate.ratePercent);
    const numerator = price * (item.pricesIncludeTax ? 100n : factor);
    const denominator = item.pricesIncludeTax ? factor : 100n;
    if (numerator % denominator === 0n)
      return { values: { ...values, unitPrice: formatQuantity(numerator / denominator) } };
  }
  return { values, notice: `登録は${itemPriceLabel(item)}` };
}
