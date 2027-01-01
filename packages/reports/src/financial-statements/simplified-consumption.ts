import type { ConsumptionFilingInputs } from "./consumption-filing";
import type { CountedLine } from "./consumption-tax";
import {
  atLeastZero,
  nationalPart,
  nationalTax,
  netOfTax,
  ratesOf,
  roundDown,
  TAX_RATE_KEYS,
  taxRateKeyOf,
  totalOf,
  zeroRates,
  type RateAmounts,
  type TaxRateKey,
} from "./consumption-rates";
import { DEEMED_PURCHASE_PERCENT, type SimplifiedTaxClass } from "./settings";
import type { FinancialStatementsSource } from "./source";

const CLASS_KEYS = [1, 2, 3, 4, 5, 6] as const;
type ClassAmounts = Record<SimplifiedTaxClass, RateAmounts>;

export function countedFilingTaxLines(lines: readonly CountedLine[]) {
  const inPeriod = new Set(lines.map((row) => row.entry.id));
  const canceled = new Set(
    lines.flatMap(({ entry }) =>
      entry.reversalOfId && inPeriod.has(entry.reversalOfId) ? [entry.id, entry.reversalOfId] : [],
    ),
  );
  return lines.filter(({ entry }) => !canceled.has(entry.id));
}

export function consumptionSalesBasis(lines: readonly CountedLine[]) {
  const gross = zeroRates();
  const refunds = zeroRates();
  for (const item of lines) {
    const rate = taxRateKeyOf(item.code);
    if (!rate || item.direction !== "sales") continue;
    if (item.inclusive >= 0n) gross[rate] += item.inclusive;
    else refunds[rate] -= item.inclusive;
  }
  const salesExcludingTax = zeroRates();
  const base = zeroRates();
  const output = zeroRates();
  const returnTax = zeroRates();
  for (const rate of TAX_RATE_KEYS) {
    salesExcludingTax[rate] = netOfTax(gross[rate], rate);
    base[rate] = roundDown(salesExcludingTax[rate], 1_000n);
    output[rate] = nationalTax(base[rate], rate);
    returnTax[rate] = nationalPart(refunds[rate], rate);
  }
  return { gross, refunds, salesExcludingTax, base, output, returnTax };
}

/**
 * 簡易課税 (17 §8.4). 飲食料品 at 1% is outside the 事業区分 and the 75% test: its credit is its own tax
 * on sales (令和9年4月1日からの特例).
 */
export function calculateSimplifiedConsumption(
  source: FinancialStatementsSource,
  lines: readonly CountedLine[],
  output: RateAmounts,
  returnTax: RateAmounts,
  inputs: ConsumptionFilingInputs,
  fallback: SimplifiedTaxClass | null,
) {
  const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
  const byPartner = new Map(
    inputs.byPartner?.map((rule) => [normalize(rule.match), rule.taxClass]),
  );
  const byItem = new Map(inputs.byItem?.map((rule) => [normalize(rule.match), rule.taxClass]));
  const override = new Map(
    inputs.overrides?.map((value) => [`${value.entryNo}/${value.lineNo}`, value.taxClass]),
  );
  const names = new Map(source.partners.map((partner) => [partner.id, partner.name]));
  const classes = Object.fromEntries(CLASS_KEYS.map((key) => [key, zeroRates()])) as ClassAmounts;
  const classificationLines = new Map<
    string,
    { entryNo: number; lineNo: number; description: string }
  >();
  const unclassified: { entryNo: number; lineNo: number; description: string }[] = [];
  for (const item of lines) {
    const rate = taxRateKeyOf(item.code);
    if (item.direction !== "sales" || !rate || rate === "food") continue;
    const original = item.entry.reversalOfId
      ? source.entries.find((entry) => entry.id === item.entry.reversalOfId)
      : undefined;
    const entry = original ?? item.entry;
    const key = `${entry.no}/${item.line.lineNo}`;
    const detail = item.line.description ?? entry.description;
    const choice = { entryNo: entry.no, lineNo: item.line.lineNo, description: detail };
    classificationLines.set(key, choice);
    const partner = names.get(item.line.partnerId ?? "");
    const taxClass =
      override.get(key) ??
      byItem.get(normalize(detail)) ??
      byPartner.get(normalize(partner ?? "")) ??
      inputs.classDefault ??
      fallback;
    if (taxClass === null) {
      unclassified.push(choice);
      continue;
    }
    classes[taxClass][rate] += item.exclusive;
  }
  const amounts = CLASS_KEYS.map((key) => ({
    key,
    gross: totalOf(classes[key]),
    deemed: BigInt(DEEMED_PURCHASE_PERCENT[key]),
  }));
  const total = amounts.reduce((sum, row) => sum + row.gross, 0n);
  const netByRate = zeroRates();
  for (const rate of TAX_RATE_KEYS) netByRate[rate] = atLeastZero(output[rate] - returnTax[rate]);

  const unavailable =
    unclassified.length > 0 ||
    amounts.some((row) => TAX_RATE_KEYS.some((rate) => classes[row.key][rate] < 0n));
  const candidates: { name: string; credit: RateAmounts }[] = [];
  // Negative when the returns exceed the sales: 付表4-3 ④Y is not cut to 0, so that ⑤Y cancels out.
  const foodCredit = output.food - returnTax.food;
  const makeCredit = (calculate: (rate: TaxRateKey) => bigint) =>
    ratesOf((rate) => (rate === "food" ? foodCredit : calculate(rate)));
  const classTax = (key: SimplifiedTaxClass, rate: TaxRateKey) =>
    nationalTax(classes[key][rate], rate);
  if (!unavailable) {
    candidates.push({
      name: "20 原則計算",
      credit: makeCredit((rate) => {
        const denominator = amounts.reduce((sum, row) => sum + classTax(row.key, rate), 0n);
        const weighted = amounts.reduce(
          (sum, row) => sum + classTax(row.key, rate) * row.deemed,
          0n,
        );
        return denominator > 0n ? (netByRate[rate] * weighted) / (denominator * 100n) : 0n;
      }),
    });
    for (const row of amounts) {
      if (row.gross > 0n && row.gross * 4n >= total * 3n) {
        candidates.push({
          name: `21 75%特例 第${row.key}種`,
          credit: makeCredit((rate) => (netByRate[rate] * row.deemed) / 100n),
        });
      }
    }
    for (const [index, high] of amounts.entries()) {
      for (const low of amounts.slice(index + 1)) {
        if (high.gross <= 0n || low.gross <= 0n || (high.gross + low.gross) * 4n < total * 3n)
          continue;
        const field = 21 + (5 * index - (index * (index - 1)) / 2) + (low.key - high.key);
        candidates.push({
          name: `${field} 75%特例 第${high.key}・${low.key}種`,
          credit: makeCredit((rate) => {
            const denominator = amounts.reduce((sum, row) => sum + classTax(row.key, rate), 0n);
            const larger = classTax(high.key, rate);
            return denominator > 0n
              ? (netByRate[rate] * (larger * high.deemed + (denominator - larger) * low.deemed)) /
                  (denominator * 100n)
              : 0n;
          }),
        });
      }
    }
  }
  const selected = candidates.reduce<(typeof candidates)[number] | null>(
    (best, row) => (best === null || totalOf(row.credit) > totalOf(best.credit) ? row : best),
    null,
  );
  return {
    classes,
    amounts,
    netByRate,
    candidates,
    selected,
    unclassified,
    classificationLines: [...classificationLines.values()],
  };
}
