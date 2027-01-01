import {
  firstFiscalYear,
  addDays,
  countMonths,
  isFoodTaxCategory,
  monthPeriodEnd,
  resolveTaxRule,
  type CalendarDate,
} from "@niho-finance/ledger";
import {
  buildConsumptionTaxSummary,
  collectTaxYear,
  TAX_RATE_KEYS,
  taxRateKeyOf,
  type CountedLine,
} from "./consumption-tax";
import { atLeastZero, roundDown, totalOf, zeroRates, type RateAmounts } from "./consumption-rates";
import {
  calculateSimplifiedConsumption,
  consumptionSalesBasis,
  countedFilingTaxLines,
} from "./simplified-consumption";
import { filingRow, type FilingRow, type FilingSection } from "./filing-rows";
import { readFilingAmount } from "./corporate-filing";
import { SIMPLIFIED_TAX_CLASS_LABELS, type SimplifiedTaxClass } from "./settings";
import {
  previousFiscalYear,
  type FinancialStatementsFiscalYear,
  type FinancialStatementsSource,
} from "./source";

const FORMS_URL = "https://www.nta.go.jp/law/tsutatsu/kobetsu/kansetsu/951225/01.htm";
const LEDGER = "税区分別の集計";
const CALCULATED = "計算値";
const RECORDED = "申告の入力";
const RATE_NAME = { standard: "7.8%", reduced: "6.24%" };
const COLUMN = { standard: "B", reduced: "A" };
export interface ConsumptionClassOverride {
  entryNo: number;
  lineNo: number;
  taxClass: SimplifiedTaxClass;
}

export interface ConsumptionClassDefault {
  match: string;
  taxClass: SimplifiedTaxClass;
}

export interface ConsumptionFilingInputs {
  interimNational?: string;
  interimLocal?: string;
  finalNational?: string;
  classDefault?: SimplifiedTaxClass;
  byPartner?: ConsumptionClassDefault[];
  byItem?: ConsumptionClassDefault[];
  overrides?: ConsumptionClassOverride[];
  /** Use proportional allocation when the full-credit test is not met. */
  proportional?: boolean;
  /** This is a confirmation that reverse charge, doubtful debt, and stock/asset adjustments were reviewed. */
  ordinaryTransactions?: boolean;
  voluntaryInterim?: boolean;
}

type YearPeriod = Pick<FinancialStatementsFiscalYear, "startDate" | "endDate"> & { no?: number };

function section(id: string, title: string, edition: string, rows: FilingRow[]): FilingSection {
  return { id, title, edition, url: FORMS_URL, rows };
}

function byRate(
  field: string,
  label: string,
  values: RateAmounts | null,
  source: string,
): FilingRow[] {
  return (["reduced", "standard"] as const).map((rate) =>
    filingRow(
      `${field}${COLUMN[rate]}`,
      `${label}（${RATE_NAME[rate]}）`,
      values?.[rate] ?? null,
      source,
    ),
  );
}

export interface ConsumptionInterim {
  required: number | null;
  prior: bigint | null;
  months: number | null;
  periods: {
    from: CalendarDate;
    to: CalendarDate;
    due: CalendarDate;
    national: bigint;
    local: bigint;
  }[];
}

export function consumptionInterim(
  year: YearPeriod,
  previous: YearPeriod | null,
  confirmed?: string,
  voluntary = false,
): ConsumptionInterim {
  const prior = readFilingAmount(confirmed);
  const months = previous ? countMonths(previous.startDate, previous.endDate) : null;
  const result: ConsumptionInterim = { prior, months, required: null, periods: [] };
  if (!previous && (year.no ?? 1) > 1) return result;
  if (!previous || countMonths(year.startDate, year.endDate) <= 1)
    return { ...result, required: 0 };
  if (prior === null || !months) return result;
  const annualized = prior * 12n;
  const duration = BigInt(months);
  const planned =
    annualized > 48_000_000n * duration
      ? 11
      : annualized > 4_000_000n * duration
        ? 3
        : annualized > 480_000n * duration || voluntary
          ? 1
          : 0;
  if (planned === 0) return { ...result, required: 0 };
  const interval = planned === 11 ? 1 : planned === 3 ? 3 : 6;
  const national = roundDown((prior * BigInt(interval)) / BigInt(months), 100n);
  const local = roundDown((national * 22n) / 78n, 100n);
  for (let i = 0; i < planned; i += 1) {
    const from =
      i === 0 ? year.startDate : addDays(monthPeriodEnd(year.startDate, i * interval), 1);
    const to = monthPeriodEnd(year.startDate, (i + 1) * interval);
    if (to >= year.endDate) break;
    const due =
      planned === 11 && i === 0
        ? monthPeriodEnd(year.startDate, 4)
        : monthPeriodEnd(addDays(to, 1), 2);
    result.periods.push({ from, to, due, national, local });
  }
  return { ...result, required: result.periods.length };
}

function simplify(
  source: FinancialStatementsSource,
  lines: readonly CountedLine[],
  output: RateAmounts,
  returnTax: RateAmounts,
  inputs: ConsumptionFilingInputs,
  fallback: SimplifiedTaxClass | null,
) {
  const { classes, amounts, netByRate, candidates, selected, unclassified, classificationLines } =
    calculateSimplifiedConsumption(source, lines, output, returnTax, inputs, fallback);
  const credits = selected?.credit ?? null;
  return {
    credits,
    unclassified,
    classificationLines,
    rows: [
      ...byRate("④", "控除対象仕入税額の基礎となる消費税額", netByRate, CALCULATED),
      ...amounts.flatMap((row) => [
        ...byRate(
          String(6 + row.key),
          `${SIMPLIFIED_TAX_CLASS_LABELS[row.key]}の課税売上高（税抜き）`,
          classes[row.key],
          LEDGER,
        ),
        filingRow(
          String(6 + row.key) + "C",
          `${SIMPLIFIED_TAX_CLASS_LABELS[row.key]}の課税売上高`,
          row.gross,
          LEDGER,
        ),
        filingRow(
          "みなし仕入率",
          SIMPLIFIED_TAX_CLASS_LABELS[row.key],
          `${row.deemed}%`,
          "事業区分",
        ),
      ]),
      ...candidates.map((item) =>
        filingRow(item.name, "控除対象仕入税額", totalOf(item.credit), CALCULATED),
      ),
      filingRow("計算式区分", "選択した計算式区分", selected?.name ?? null, CALCULATED),
      ...byRate("37", "選択した控除対象仕入税額", credits, CALCULATED),
      filingRow("37C", "選択した控除対象仕入税額", credits ? totalOf(credits) : null, CALCULATED),
    ],
  };
}

export function buildConsumptionFiling(
  source: FinancialStatementsSource,
  fiscalYearId: string,
  inputs: ConsumptionFilingInputs,
  previousInputs: ConsumptionFilingInputs | null,
  basisSales: bigint | null,
) {
  const data = collectTaxYear(source, fiscalYearId);
  const year = data.fiscalYear;
  if (year.consumptionTax === "exempt") return null;
  const summary = buildConsumptionTaxSummary(source, fiscalYearId, data, inputs);
  const previous = previousFiscalYear(source, year);
  const missingBasis = basisSales === null && (firstFiscalYear(source.fiscalYears)?.no ?? 1) > 1;
  const interim = consumptionInterim(
    year,
    previous,
    previous?.consumptionTax === "exempt" ? "0" : previousInputs?.finalNational,
    inputs.voluntaryInterim,
  );
  const counted = countedFilingTaxLines(data.collected.lines);
  const { gross, refunds, salesExcludingTax, base, output, returnTax } =
    consumptionSalesBasis(counted);
  const purchaseTax = zeroRates();
  const purchaseGross = zeroRates();
  const transitionalTax = zeroRates();
  const transitionalGross = zeroRates();
  let unsupportedRate = false;
  for (const item of counted) {
    const rate = taxRateKeyOf(item.code);
    if (isFoodTaxCategory(item.code)) unsupportedRate = true;
    if (!rate) continue;
    const ratePercent = resolveTaxRule(
      item.code,
      item.entry.entryDate,
      source.taxRules,
    )?.ratePercent;
    if (ratePercent !== (rate === "standard" ? 10 : 8)) unsupportedRate = true;
    if (item.direction === "purchase") {
      purchaseTax[rate] += item.tax;
      if (item.code === "purchase_10_ni" || item.code === "purchase_8r_ni") {
        transitionalTax[rate] += item.tax;
        transitionalGross[rate] += item.inclusive;
      } else {
        purchaseGross[rate] += item.inclusive;
      }
    }
  }
  const inputTax = zeroRates();
  const transitionalInputTax = zeroRates();
  const ordinaryInputTax = zeroRates();
  for (const rate of TAX_RATE_KEYS) {
    inputTax[rate] = (purchaseTax[rate] * 78n) / 100n;
    transitionalInputTax[rate] = (transitionalTax[rate] * 78n) / 100n;
    ordinaryInputTax[rate] = inputTax[rate] - transitionalInputTax[rate];
  }
  const simple = year.consumptionTax === "simplified";
  const months = BigInt(countMonths(summary.excludedBefore ?? year.startDate, year.endDate));
  const ratio = summary.ratio;
  const full =
    ratio.numerator * 12n <= 500_000_000n * months &&
    ratio.denominator > 0n &&
    ratio.numerator * 100n >= ratio.denominator * 95n;
  const simpleDetails = simple
    ? simplify(
        source,
        counted,
        output,
        returnTax,
        inputs,
        year.statementSettings?.simplifiedTaxClass ?? null,
      )
    : null;
  const deductible: RateAmounts | null = simple
    ? simpleDetails!.credits
    : full
      ? inputTax
      : inputs.proportional && ratio.denominator > 0n && ratio.numerator >= 0n
        ? {
            standard: (inputTax.standard * ratio.numerator) / ratio.denominator,
            reduced: (inputTax.reduced * ratio.numerator) / ratio.denominator,
          }
        : null;
  const specialReviewed = inputs.ordinaryTransactions === true;
  const beforeInstallments =
    deductible && !unsupportedRate && specialReviewed && summary.issues.length === 0
      ? totalOf(output) - totalOf(returnTax) - totalOf(deductible)
      : null;
  const national =
    beforeInstallments === null
      ? null
      : beforeInstallments < 0n
        ? beforeInstallments
        : roundDown(beforeInstallments, 100n);
  const localUnrounded = national === null ? null : (national * 22n) / 78n;
  const local =
    localUnrounded === null
      ? null
      : localUnrounded < 0n
        ? localUnrounded
        : roundDown(localUnrounded, 100n);
  const paidNational =
    readFilingAmount(inputs.interimNational) ?? (interim.required === 0 ? 0n : null);
  const paidLocal = readFilingAmount(inputs.interimLocal) ?? (interim.required === 0 ? 0n : null);
  const balance = (total: bigint | null, paid: bigint | null) =>
    total === null || paid === null ? null : total - paid;
  const nationalBalance = balance(national, paidNational);
  const localBalance = balance(local, paidLocal);
  const total =
    nationalBalance === null || localBalance === null ? null : nationalBalance + localBalance;
  const version =
    (summary.excludedBefore ?? year.startDate) >= "2026-10-01"
      ? "令和8年10月1日以後開始分"
      : "令和5年10月1日以後終了分";
  const attachment = simple ? "付表4-3" : "付表1-3";
  const firstSource = simple ? "付表4-3・5-3" : "付表1-3・2-3";
  const validBasis = !unsupportedRate && year.endDate >= "2023-10-01";
  const show = (value: bigint | null) => (validBasis ? value : null);
  const byNational = national === null ? null : national >= 0n ? national : 0n;
  const localBase = national === null ? null : national;
  const sections = [
    section("consumption-first", `消費税 第一表（${simple ? "簡易課税用" : "一般用"}）`, version, [
      filingRow("①", "課税標準額", show(totalOf(base)), "第二表 ①"),
      filingRow("②", "消費税額", show(totalOf(output)), "第二表 ⑪"),
      filingRow(
        "③",
        simple ? "貸倒回収に係る消費税額" : "控除過大調整税額",
        specialReviewed ? 0n : null,
        RECORDED,
      ),
      filingRow(
        "④",
        "控除対象仕入税額",
        show(deductible ? totalOf(deductible) : null),
        firstSource,
      ),
      filingRow("⑤", "返還等対価に係る税額", show(totalOf(returnTax)), "第二表 ⑰"),
      filingRow("⑥", "貸倒れに係る税額", specialReviewed ? 0n : null, RECORDED),
      filingRow(
        "⑧",
        "控除不足還付税額",
        show(national === null ? null : atLeastZero(-national)),
        attachment,
      ),
      filingRow("⑨", "差引税額", show(byNational), attachment),
      filingRow("⑩", "中間納付税額", paidNational, RECORDED),
      filingRow(
        "⑪",
        "納付税額",
        show(nationalBalance === null ? null : atLeastZero(nationalBalance)),
        CALCULATED,
      ),
      filingRow(
        "⑫",
        "中間納付還付税額",
        show(
          nationalBalance === null || national === null || paidNational === null
            ? null
            : atLeastZero(paidNational - atLeastZero(national)),
        ),
        CALCULATED,
      ),
      ...(!simple
        ? [
            filingRow("⑮", "課税資産の譲渡等の対価の額", ratio.numerator, LEDGER),
            filingRow("⑯", "資産の譲渡等の対価の額", ratio.denominator, LEDGER),
          ]
        : [
            filingRow("⑮", "この課税期間の課税売上高", ratio.numerator, LEDGER),
            filingRow(
              "⑯",
              "基準期間の課税売上高",
              missingBasis ? "資料なし" : basisSales,
              "消費税の課税判定",
            ),
          ]),
      filingRow(
        "⑰",
        "地方消費税の課税標準となる控除不足還付税額",
        show(localBase === null ? null : atLeastZero(-localBase)),
        attachment,
      ),
      filingRow("⑱", "地方消費税の課税標準となる差引税額", show(byNational), attachment),
      filingRow(
        "⑲",
        "地方消費税 還付額",
        show(local === null ? null : atLeastZero(-local)),
        CALCULATED,
      ),
      filingRow(
        "⑳",
        "地方消費税 納税額",
        show(local === null ? null : atLeastZero(local)),
        CALCULATED,
      ),
      filingRow("㉑", "中間納付譲渡割額", paidLocal, RECORDED),
      filingRow(
        "㉒",
        "納付譲渡割額",
        show(localBalance === null ? null : atLeastZero(localBalance)),
        CALCULATED,
      ),
      filingRow(
        "㉓",
        "中間納付還付譲渡割額",
        show(
          localBalance === null || local === null || paidLocal === null
            ? null
            : atLeastZero(paidLocal - atLeastZero(local)),
        ),
        CALCULATED,
      ),
      filingRow("㉖", "消費税及び地方消費税の合計（還付は負）", show(total), CALCULATED),
    ]),
    section("consumption-second", "消費税 第二表 課税標準額等の内訳", "令和4年4月1日以後終了分", [
      filingRow("①", "課税標準額", show(totalOf(base)), CALCULATED),
      filingRow(
        "⑤",
        "軽減税率の課税資産の譲渡等の対価の額",
        show(salesExcludingTax.reduced),
        LEDGER,
      ),
      filingRow(
        "⑥",
        "標準税率の課税資産の譲渡等の対価の額",
        show(salesExcludingTax.standard),
        LEDGER,
      ),
      filingRow(
        "⑦",
        "課税資産の譲渡等の対価の額の合計額",
        show(totalOf(salesExcludingTax)),
        CALCULATED,
      ),
      filingRow("⑪", "消費税額", show(totalOf(output)), CALCULATED),
      filingRow("⑮", "消費税額 6.24%適用分", show(output.reduced), CALCULATED),
      filingRow("⑯", "消費税額 7.8%適用分", show(output.standard), CALCULATED),
      filingRow("⑰・⑱", "売上げの返還等対価に係る税額", show(totalOf(returnTax)), LEDGER),
      filingRow("⑳・㉓", "地方消費税の課税標準となる消費税額", show(localBase), attachment),
    ]),
    section("consumption-rates", `消費税 ${attachment} 税率別消費税額計算表`, "標準・軽減税率", [
      ...byRate("①", "課税標準額", validBasis ? base : null, "第二表 ⑤・⑥"),
      ...byRate("②", "消費税額", validBasis ? output : null, CALCULATED),
      ...byRate("④", "控除対象仕入税額", validBasis ? deductible : null, firstSource),
      ...byRate(
        simple ? "⑤" : "⑤-1",
        "売上げの返還等対価に係る税額",
        validBasis ? returnTax : null,
        LEDGER,
      ),
    ]),
    simple
      ? section(
          "consumption-credit",
          "消費税 付表5-3 控除対象仕入税額",
          "令和元年10月1日以後終了分",
          validBasis
            ? simpleDetails!.rows
            : simpleDetails!.rows.map((row) =>
                typeof row.value === "bigint" ? { ...row, value: null } : row,
              ),
        )
      : section(
          "consumption-credit",
          "消費税 付表2-3 課税売上割合・仕入控除",
          "令和5年10月1日以後終了分",
          [
            filingRow("④", "課税資産の譲渡等の対価の額", ratio.numerator, LEDGER),
            filingRow("⑥", "非課税売上額", ratio.denominator - ratio.numerator, LEDGER),
            filingRow("⑦", "資産の譲渡等の対価の額", ratio.denominator, LEDGER),
            filingRow("⑧", "課税売上割合", ratio.label, CALCULATED),
            ...byRate(
              "⑨",
              "課税仕入れに係る支払対価の額（税込）",
              validBasis ? purchaseGross : null,
              LEDGER,
            ),
            ...byRate(
              "⑩",
              "課税仕入れに係る消費税額",
              validBasis ? ordinaryInputTax : null,
              LEDGER,
            ),
            ...byRate(
              "⑪",
              "経過措置対象の課税仕入れに係る支払対価の額（税込）",
              validBasis ? transitionalGross : null,
              LEDGER,
            ),
            ...byRate(
              "⑫",
              "経過措置によりみなされる消費税額",
              validBasis ? transitionalInputTax : null,
              LEDGER,
            ),
            ...byRate("⑰", "課税仕入れ等の税額の合計額", validBasis ? inputTax : null, LEDGER),
            ...byRate(
              full ? "⑱" : "㉒",
              full
                ? "全額控除する課税仕入れ等の税額"
                : "一括比例配分方式により控除する課税仕入れ等の税額",
              validBasis ? deductible : null,
              CALCULATED,
            ),
          ],
        ),
  ];
  const missing = !previous && year.no > 1;
  const interimSection = section(
    "consumption-interim",
    "消費税及び地方消費税の中間申告書",
    "予定申告",
    [
      filingRow("G01", "前課税期間の確定消費税額", missing ? "資料なし" : interim.prior, RECORDED),
      filingRow(
        "判定",
        "中間申告の回数",
        missing
          ? "資料なし"
          : interim.required === null
            ? null
            : interim.required === 0
              ? "不要"
              : `${interim.required}回`,
        CALCULATED,
      ),
      ...interim.periods.flatMap((period, index) => [
        filingRow(
          "N06・N07",
          `第${index + 1}回 対象期間`,
          `${period.from}〜${period.to}`,
          "会計期間",
        ),
        filingRow("期限", `第${index + 1}回 提出・納付期限`, period.due, CALCULATED),
        filingRow("G04", "納付すべき消費税額", period.national, CALCULATED),
        filingRow("G05", "納付すべき地方消費税額", period.local, CALCULATED),
      ]),
    ],
  );
  const issues = [...summary.issues];
  if (!validBasis) issues.push("この期の適用税率または様式を申告ソフトで確かめてください");
  if (!specialReviewed)
    issues.push("棚卸資産・固定資産の調整、特定課税仕入れと貸倒れを確かめてください");
  if (!simple && !full && deductible === null) issues.push("仕入税額の控除方式を確かめてください");
  if (simpleDetails?.unclassified.length)
    issues.push(
      `簡易課税の事業区分が未入力の売上が ${simpleDetails.unclassified.length} 件あります`,
    );
  return {
    summary,
    sections,
    interim,
    interimSection,
    validBasis,
    issues,
    unclassified: simpleDetails?.unclassified ?? [],
    classificationLines: simpleDetails?.classificationLines ?? [],
    figures: {
      taxableBase: validBasis ? totalOf(base) : null,
      output: validBasis ? totalOf(output) : null,
      netTaxableBase:
        ((gross.standard - refunds.standard) * 100n) / 110n +
        ((gross.reduced - refunds.reduced) * 100n) / 108n,
      refundTax: totalOf(returnTax),
      refundGross: refunds,
      national,
      local,
      total,
    },
  };
}
