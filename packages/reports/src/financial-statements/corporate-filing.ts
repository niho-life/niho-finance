import {
  corporateTaxRates,
  isTokyoWard,
  type LocalTaxSetting,
  countMonths,
  estimateCorporateTax,
  isLossUsable,
  type CalendarDate,
  type CorporateTaxEstimate,
} from "@niho-finance/ledger";
import { filingRow, type FilingSection } from "./filing-rows";
import {
  FILING_ADJUSTMENTS,
  TAX_PAYMENT_ROWS,
  type CorporateFilingInputs,
  type FilingShareholder,
  type FilingTaxKey,
} from "./filing-inputs";
import type { FinancialStatementsReport } from "./report";
import { yearEntries, type FinancialStatementsSource } from "./source";

export const CORPORATE_FORMS_URL =
  "https://www.nta.go.jp/taxes/tetsuzuki/shinsei/annai/hojin/shinkoku/itiran2026/01.htm";
const localForms = new Map([
  ["神奈川県", "https://www.pref.kanagawa.jp/zei/kenzei/a006/019.html"],
  ["鎌倉市", "https://www.city.kamakura.kanagawa.jp/shiminzei/shinseisho_26houjinshiminzei.html"],
  ["東京都", "https://www.tax.metro.tokyo.lg.jp/ja/application/kakusyuyoshiki/shomei/z1"],
]);
const CORPORATE_EDITION = "令和8年4月1日以後終了分";
const LOCAL_EDITION = "令和5年4月1日以後開始分";
const BOOK = "帳簿";
const INPUT = "申告の入力";
const CALC = "計算値";

export const readFilingAmount = (value?: string): bigint | null =>
  value !== undefined && /^-?\d+$/.test(value) ? BigInt(value) : null;

const floor100 = (value: bigint) => (value > 0n ? (value / 100n) * 100n : 0n);
const positive = (value: bigint) => (value > 0n ? value : 0n);
const sum = (amounts: readonly bigint[]) => amounts.reduce((total, value) => total + value, 0n);
const smaller = (a: bigint, b: bigint) => (a < b ? a : b);

function form(
  id: string,
  title: string,
  rows: FilingSection["rows"],
  url: string | null = CORPORATE_FORMS_URL,
) {
  return {
    id,
    title,
    edition: url === CORPORATE_FORMS_URL ? CORPORATE_EDITION : LOCAL_EDITION,
    url,
    rows,
  };
}

export interface FilingAsset {
  carriedAccumulated?: bigint | null;
  accumulatedBefore?: bigint;
  name: string;
  accountName: string;
  method: string;
  acquisitionDate: CalendarDate;
  cost: bigint;
  depreciation: bigint;
  plannedDepreciation: bigint;
  isSpecialSmallAsset: boolean;
}

export interface CorporateFilingReport {
  sections: FilingSection[];
  intermediate: FilingSection[];
  mealEntries: { entryNo: number; date: CalendarDate; description: string; amount: bigint }[];
  adjustments: FilingSection[];
  local: FilingSection[];
  figures: {
    netIncome: bigint;
    assessableIncome: bigint | null;
    incomeAfterLoss: bigint | null;
    retainedIncome: bigint | null;
    openingReserve: bigint | null;
    closingReserve: bigint | null;
    unpaidFromPayments: bigint | null;
    depreciation: bigint;
    entertainment: bigint;
    lossesOpening: bigint | null;
    lossesNext: bigint | null;
    corporationTaxBase: bigint | null;
    corporateTax: bigint | null;
    localMonths: number | null;
  };
}

function filingLosses(
  period: FinancialStatementsReport["fiscalYear"],
  inputs: CorporateFilingInputs,
  previous: CorporateFilingInputs | null,
  beforeLoss: bigint | null,
  isFounding: boolean,
) {
  const available = inputs.priorLosses ?? previous?.carriedLosses ?? (isFounding ? [] : null);
  let room = beforeLoss === null ? null : positive(beforeLoss);
  const losses =
    available
      ?.filter(
        (item) => isLossUsable(item.startDate, period.startDate) && item.endDate < period.startDate,
      )
      .sort((a, b) => a.startDate.localeCompare(b.startDate)) ?? [];
  const used = losses.map((loss) => {
    const remaining = BigInt(loss.remaining);
    const applied = room === null ? null : smaller(room, remaining);
    if (room !== null && applied !== null) room -= applied;
    return { ...loss, applied, next: applied === null ? null : remaining - applied };
  });
  const start = available ? sum(losses.map((loss) => BigInt(loss.remaining))) : null;
  const deduction =
    start !== null && beforeLoss !== null ? smaller(positive(beforeLoss), start) : null;
  const lossThisYear = beforeLoss === null ? null : positive(-beforeLoss);
  return {
    start,
    deduction,
    next:
      start !== null && deduction !== null && lossThisYear !== null
        ? start - deduction + lossThisYear
        : null,
    rows: [
      filingRow(
        "1",
        "控除前所得金額",
        beforeLoss === null ? null : positive(beforeLoss),
        "別表四 43",
      ),
      filingRow("2", "損金算入限度額", beforeLoss === null ? null : positive(beforeLoss), CALC),
      ...used.flatMap((loss) => [
        filingRow(
          "3",
          `${loss.startDate}〜${loss.endDate} 控除未済欠損金額`,
          BigInt(loss.remaining),
          INPUT,
        ),
        filingRow("4", `${loss.startDate} 当期控除額`, loss.applied, CALC),
        filingRow("5", `${loss.startDate} 翌期繰越額`, loss.next, CALC),
      ]),
      filingRow("3 計", "控除未済欠損金額", start, INPUT),
      filingRow("4 計", "当期控除額", deduction, CALC),
      filingRow("当期分 青色欠損金額", "当期発生分", lossThisYear, "別表四 52"),
    ],
  };
}

function shareholderRows(
  all: readonly FilingShareholder[],
  end: CalendarDate,
  shares: number | null,
) {
  const shareholders = all.filter((row) => row.since <= end && (!row.until || end < row.until));
  const counted = sum(shareholders.map((row) => BigInt(row.shares)));
  const ranking = new Map<string, bigint>();
  for (const holder of shareholders)
    ranking.set(holder.group, (ranking.get(holder.group) ?? 0n) + BigInt(holder.shares));
  const top = sum([...ranking.values()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)).slice(0, 3));
  const issued = shares === null ? null : BigInt(shares);
  const reconciled = issued !== null && issued > 0n && issued === counted;
  const shareRatio = (n: bigint) => {
    if (!reconciled) return null;
    const bp = (n * 10_000n) / issued;
    return `${bp / 100n}.${String(bp % 100n).padStart(2, "0")}%`;
  };
  return [
    filingRow("1", "期末現在の発行済株式の総数", issued, "決算書の設定"),
    filingRow("2", "上位3順位の株主の株式数", reconciled ? top : null, "株主名簿"),
    filingRow("3", "株式数による割合", shareRatio(top), "株主名簿"),
    filingRow(
      "18",
      "判定結果（株式数による判定）",
      reconciled && top * 2n > issued ? "同族会社" : null,
      "株主名簿",
    ),
    ...shareholders.map((holder) =>
      filingRow(
        "19・21",
        `${holder.name}の所有株式数 ${shareRatio(BigInt(holder.shares)) ?? ""}`.trim(),
        BigInt(holder.shares),
        "株主名簿",
      ),
    ),
  ];
}

function assetSections(assets: readonly FilingAsset[], start: CalendarDate) {
  const ordinary = (id: string, label: string, method: string, limit: string, excess: string) =>
    form(
      id,
      label,
      assets
        .filter((row) => row.method === method)
        .flatMap((row) => [
          filingRow("1・2", row.name, row.accountName, "固定資産台帳"),
          filingRow("5", `${row.name} 取得価額`, row.cost, "固定資産台帳"),
          ...(row.carriedAccumulated === null || row.carriedAccumulated === undefined
            ? []
            : [
                filingRow(
                  "",
                  row.name + " 期首の償却累計額",
                  row.accumulatedBefore ?? row.carriedAccumulated,
                  "固定資産台帳",
                ),
                filingRow(
                  "",
                  row.name + " 期首帳簿価額",
                  row.cost - (row.accumulatedBefore ?? row.carriedAccumulated),
                  "固定資産台帳",
                ),
              ]),
          filingRow("14", `${row.name} 損金に計上した当期償却額`, row.depreciation, "固定資産台帳"),
          filingRow(
            limit,
            `${row.name} 当期分の償却限度額`,
            row.plannedDepreciation,
            "固定資産台帳",
          ),
          filingRow(
            excess,
            `${row.name} 償却超過額`,
            positive(row.depreciation - row.plannedDepreciation),
            CALC,
          ),
        ]),
    );
  const small = assets.filter((row) => row.isSpecialSmallAsset && row.acquisitionDate >= start);
  const smallCost = sum(small.map((row) => row.cost));
  return {
    smallCost,
    depreciation: sum(assets.map((row) => row.depreciation)),
    excess: sum(assets.map((row) => positive(row.depreciation - row.plannedDepreciation))),
    sections: [
      ordinary("schedule-16-1", "別表十六（一） 定額法", "straight_line", "34", "37"),
      ordinary("schedule-16-2", "別表十六（二） 定率法", "declining_balance", "38", "41"),
      ...(assets.some((row) => row.method === "manual_annual")
        ? [ordinary("schedule-16-manual", "別表十六 年額を入力", "manual_annual", "", "")]
        : []),
      form("schedule-16-7", "別表十六（七） 少額減価償却資産", [
        ...small.flatMap((row) => [
          filingRow("2", row.name, row.acquisitionDate, "固定資産台帳"),
          filingRow("5", `${row.name} 取得価額`, row.cost, "固定資産台帳"),
        ]),
        filingRow("8", "当期の少額減価償却資産の取得価額の合計額", smallCost, "固定資産台帳"),
      ]),
    ],
  };
}

function previousTaxSections(
  period: FinancialStatementsReport["fiscalYear"],
  previous: FinancialStatementsReport["previousFiscalYear"],
  prior: CorporateFilingInputs | null,
  local: LocalTaxSetting | undefined,
) {
  const localScope = !!local?.prefecture.name && !!local.municipality.name;
  const tokyo = local && isTokyoWard(local);
  const months = previous ? BigInt(countMonths(previous.startDate, previous.endDate)) : null;
  const calc = (key: FilingTaxKey) => {
    const amount = readFilingAmount(prior?.finalTaxes?.[key]);
    return amount === null || !months ? null : floor100((amount * 6n) / months);
  };
  const corporate = calc("corporate");
  const missing = !previous && period.no > 1;
  const required = missing
    ? null
    : previous && countMonths(period.startDate, period.endDate) > 6
      ? corporate === null
        ? null
        : corporate > 100_000n
      : false;
  const status = missing ? "資料なし" : required === null ? null : required ? "必要" : "不要";
  const due = (key: FilingTaxKey) =>
    missing ? "資料なし" : required ? calc(key) : required === null ? null : 0n;
  const localDue = (key: FilingTaxKey) => (localScope ? due(key) : null);
  const flat = (key: "prefecture" | "municipality") =>
    localScope && required
      ? floor100(local[key].perCapitaAnnual / 2n)
      : localDue(key === "prefecture" ? "prefectureFlat" : "municipalityFlat");
  const prev = (key: FilingTaxKey) =>
    missing ? "資料なし" : readFilingAmount(prior?.finalTaxes?.[key]);
  return [
    form("interim-corporate", "別表十九 法人税・地方法人税の予定申告", [
      filingRow("判定", "予定申告", status, "前期の確定法人税"),
      filingRow("前事業年度の法人税額", "法人税額", prev("corporate"), "前期 別表一 13"),
      filingRow(
        "前課税事業年度の地方法人税額",
        "地方法人税額",
        prev("localCorporate"),
        "前期 別表一 38",
      ),
      filingRow("月数換算", "前事業年度の月数", missing ? "資料なし" : months, "会計期間"),
      filingRow("納付すべき法人税額", "予定額", due("corporate"), CALC),
      filingRow("納付すべき地方法人税額", "予定額", due("localCorporate"), CALC),
    ]),
    form(
      "interim-prefecture",
      tokyo ? "第六号の三様式 都の予定申告" : "第六号の三様式 道府県の予定申告",
      [
        filingRow(
          "④",
          tokyo ? "都民税 法人税割" : "道府県民税 法人税割",
          localDue("prefecture"),
          CALC,
        ),
        filingRow("⑥", tokyo ? "都民税 均等割" : "道府県民税 均等割", flat("prefecture"), CALC),
        filingRow("⑳", "事業税 所得割", localDue("enterprise"), CALC),
        filingRow("㉕", "特別法人事業税", localDue("specialEnterprise"), CALC),
      ],
      localForms.get(local?.prefecture.name ?? "") ?? null,
    ),
    ...(tokyo
      ? []
      : [
          form(
            "interim-municipality",
            "第二十号の三様式 市町村の予定申告",
            [
              filingRow("④", "市町村民税 法人税割", localDue("municipality"), CALC),
              filingRow("⑥", "市町村民税 均等割", flat("municipality"), CALC),
            ],
            localForms.get(local?.municipality.name ?? "") ?? null,
          ),
        ]),
  ];
}

export function buildCorporateFiling(
  source: FinancialStatementsSource,
  statements: FinancialStatementsReport,
  assets: readonly FilingAsset[],
  inputs: CorporateFilingInputs,
  previous: CorporateFilingInputs | null,
  shareholders: readonly FilingShareholder[],
): CorporateFilingReport | null {
  const period = statements.fiscalYear;
  if (period.endDate < "2026-04-01") return null;
  const { during } = yearEntries(source, period);
  const accounts = new Map(source.accounts.map((account) => [account.id, account]));
  const entries = during.map((entry) => {
    let entertainment = 0n;
    let interest = 0n;
    for (const line of entry.lines) {
      const code = accounts.get(line.accountId)?.code;
      if (code === "4500") interest += line.side === "credit" ? line.amount : -line.amount;
      if (code !== "5380") continue;
      const sign = line.side === "debit" ? 1n : -1n;
      entertainment += line.amount * sign;
    }
    return { entry, entertainment, interest };
  });
  // Only a reversal in this fiscal year cancels the original meal input in this year's report.
  const inPeriodReversals = new Set(
    entries.flatMap(({ entry }) => (entry.reversalOfId ? [entry.reversalOfId] : [])),
  );
  const interest = sum(entries.map((row) => row.interest));
  const entertainment = positive(sum(entries.map((row) => row.entertainment)));
  const mealEntries = new Map((inputs.meals ?? []).map((meal) => [meal.entryNo, meal]));
  const isMealsComplete = entertainment === 0n || inputs.confirmedMeals === true;
  let excluded = 0n;
  let meals = 0n;
  for (const { entry, entertainment: amount } of entries) {
    const original = entry.reversalOfId
      ? entries.find((row) => row.entry.id === entry.reversalOfId)
      : undefined;
    const meal = mealEntries.get(original?.entry.no ?? entry.no);
    if (!meal || meal.internal) continue;
    const gross = original?.entertainment ?? amount;
    const limit = (original?.entry.entryDate ?? entry.entryDate) >= "2024-04-01" ? 10_000n : 5_000n;
    if (positive(gross) <= limit * BigInt(meal.people)) excluded += amount;
    else meals += amount;
  }
  const entertainTaxable = positive(entertainment - excluded);
  const months = BigInt(countMonths(period.startDate, period.endDate));
  const entertainmentFlat = smaller(entertainTaxable, (8_000_000n * months) / 12n);
  const entertainmentHalf = positive(meals) / 2n;
  const entertainmentDeduction =
    entertainmentFlat > entertainmentHalf ? entertainmentFlat : entertainmentHalf;
  const entertainmentAdd = isMealsComplete
    ? positive(entertainTaxable - entertainmentDeduction)
    : null;
  const withholding = readFilingAmount(inputs.interestTax) ?? (interest === 0n ? 0n : null);
  const fixed = assetSections(assets, period.startDate);
  const netIncome = statements.incomeStatement.netIncome;
  const bookedTaxes = statements.incomeStatement.groupTotals.income_taxes;
  const changes = FILING_ADJUSTMENTS.map((item) => ({
    ...item,
    amount:
      readFilingAmount(inputs.adjustments?.[item.key]) ?? (inputs.confirmedAdjustments ? 0n : null),
  }));
  const otherAdd = sum(
    changes.filter((item) => !item.key.endsWith("Subtract")).map((item) => item.amount ?? 0n),
  );
  const otherSubtract = sum(
    changes.filter((item) => item.key.endsWith("Subtract")).map((item) => item.amount ?? 0n),
  );
  const ready = inputs.confirmedAdjustments && entertainmentAdd !== null && withholding !== null;
  const beforeLoss = ready
    ? netIncome +
      bookedTaxes +
      otherAdd +
      fixed.excess +
      entertainmentAdd +
      withholding -
      otherSubtract
    : null;
  const loss = filingLosses(period, inputs, previous, beforeLoss, statements.isFoundingYear);
  const income =
    beforeLoss !== null && loss.deduction !== null ? beforeLoss - loss.deduction : null;
  const estimate =
    beforeLoss === null || loss.deduction === null
      ? null
      : estimateCorporateTax({
          period,
          pretaxIncome: beforeLoss,
          lossCarryforward: loss.deduction,
          local: source.company.localTax,
        });
  const moneyLine = (key: CorporateTaxEstimate["lines"][number]["key"]) =>
    estimate?.lines.find((line) => line.key === key);
  const brackets = estimate?.brackets;
  const grossTax = brackets ? brackets.reducedTax + brackets.standardTax : null;
  const netTax =
    grossTax !== null && withholding !== null ? floor100(grossTax - withholding) : null;
  const rate = corporateTaxRates(period.startDate);
  const assessed = (key: FilingTaxKey) =>
    readFilingAmount(inputs.interimAssessed?.[key]) ?? (statements.isFoundingYear ? 0n : null);
  const due = (total: bigint | null | undefined, key: FilingTaxKey) => {
    const paid = assessed(key);
    return total === null || total === undefined || paid === null ? null : total - paid;
  };
  const retained =
    beforeLoss !== null
      ? netIncome +
        bookedTaxes +
        fixed.excess +
        sum(
          changes
            .filter((item) => item.retained)
            .map((item) =>
              item.key.endsWith("Subtract") ? -(item.amount ?? 0n) : (item.amount ?? 0n),
            ),
        )
      : null;
  const openingReserve =
    readFilingAmount(inputs.openingReserve) ?? (statements.isFoundingYear ? 0n : null);
  const taxRows = new Map((inputs.taxPayments ?? []).map((row) => [row.code, row]));
  const paymentBalances = (group: (typeof TAX_PAYMENT_ROWS)[number]["code"][]) =>
    sum(
      group.map((code) => {
        const row = taxRows.get(code);
        return row
          ? BigInt(row.opening) +
              BigInt(row.assessed) -
              BigInt(row.reserve) -
              BigInt(row.advance) -
              BigInt(row.expensed)
          : 0n;
      }),
    );
  const unpaid =
    inputs.taxPayments !== undefined
      ? paymentBalances([
          "1",
          "2",
          "3",
          "4",
          "6",
          "7",
          "8",
          "9",
          "11",
          "12",
          "13",
          "14",
          "16",
          "17",
          "18",
        ])
      : null;
  const nationalAndResident =
    inputs.taxPayments === undefined
      ? null
      : sum(
          inputs.taxPayments
            .filter((row) => ["3", "4", "8", "9", "13", "14"].includes(row.code))
            .map((row) => BigInt(row.assessed)),
        );
  const closingReserve =
    openingReserve !== null && retained !== null && nationalAndResident !== null
      ? openingReserve + retained - nationalAndResident
      : null;
  const national = [
    form("schedule-1", "別表一 法人税・地方法人税", [
      filingRow("1", "所得金額又は欠損金額", income, "別表四 52①"),
      filingRow("2", "法人税額", grossTax, "別表一次葉二 77・79"),
      filingRow(
        "12",
        "控除税額",
        grossTax === null || withholding === null ? null : smaller(grossTax, withholding),
        "別表六（一）6③",
      ),
      filingRow("13", "差引所得に対する法人税額", netTax, CALC),
      filingRow("14", "中間申告分の法人税額", assessed("corporate"), INPUT),
      filingRow("15", "差引確定法人税額", due(netTax, "corporate"), CALC),
      filingRow("16", "所得税の額", withholding, "別表六（一）6③"),
      filingRow("30", "課税標準法人税額", moneyLine("local_corporate_tax")?.base ?? null, CALC),
      filingRow("38", "差引地方法人税額", moneyLine("local_corporate_tax")?.amount ?? null, CALC),
      filingRow("39", "中間申告分の地方法人税額", assessed("localCorporate"), INPUT),
      filingRow(
        "40",
        "差引確定地方法人税額",
        due(moneyLine("local_corporate_tax")?.amount, "localCorporate"),
        CALC,
      ),
    ]),
    ...(rate.defenseTaxBp === null
      ? []
      : [
          form("schedule-1-defense", "別表一次葉一 防衛特別法人税", [
            filingRow("47", "基礎控除額", (5_000_000n * months) / 12n, CALC),
            filingRow("49", "課税標準法人税額", moneyLine("defense_tax")?.base ?? null, CALC),
            filingRow("57", "差引防衛特別法人税額", moneyLine("defense_tax")?.amount ?? null, CALC),
            filingRow("58", "中間申告分の防衛特別法人税額", assessed("defense"), INPUT),
            filingRow(
              "59",
              "差引確定防衛特別法人税額",
              due(moneyLine("defense_tax")?.amount, "defense"),
              CALC,
            ),
          ]),
        ]),
    form("schedule-1-rates", "別表一次葉二 税額の計算", [
      filingRow("74", "年800万円相当以下の所得金額", brackets?.reducedIncome ?? null, CALC),
      filingRow("76", "その他の所得金額", brackets?.standardIncome ?? null, CALC),
      filingRow("77", "軽減税率分の法人税額", brackets?.reducedTax ?? null, CALC),
      filingRow("79", "標準税率分の法人税額", brackets?.standardTax ?? null, CALC),
    ]),
    form(
      "schedule-2",
      "別表二 同族会社の判定",
      shareholderRows(shareholders, period.endDate, statements.settings.issuedShares),
    ),
    form("schedule-5-2", "別表五（二） 租税公課の納付状況", [
      ...TAX_PAYMENT_ROWS.flatMap(({ code, label }) => {
        const row = taxRows.get(code);
        if (!row) return [];
        return [
          filingRow(`${code}①`, `${label} 期首未納`, BigInt(row.opening), INPUT),
          filingRow(`${code}②`, `${label} 当期発生`, BigInt(row.assessed), INPUT),
          filingRow(`${code}③`, `${label} 充当金取崩し`, BigInt(row.reserve), INPUT),
          filingRow(`${code}④`, `${label} 仮払経理`, BigInt(row.advance), INPUT),
          filingRow(`${code}⑤`, `${label} 損金経理`, BigInt(row.expensed), INPUT),
          filingRow(`${code}⑥`, `${label} 期末未納`, paymentBalances([code]), CALC),
        ];
      }),
      filingRow("⑥ 照合用合計", "期末未納の合計", unpaid, CALC),
    ]),
    form("schedule-6-1", "別表六（一） 所得税額の控除", [
      filingRow("1①", "預貯金の利子等の収入金額", interest, "受取利息"),
      filingRow("1②", "源泉所得税額", withholding, INPUT),
      filingRow("1③・6③", "控除を受ける所得税額", withholding, INPUT),
    ]),
    form("schedule-7-1", "別表七（一） 欠損金の損金算入", loss.rows),
    form("schedule-15", "別表十五 交際費等の損金算入", [
      filingRow(
        "1",
        "支出交際費等の額",
        isMealsComplete ? entertainTaxable : null,
        "交際費・飲食明細",
      ),
      filingRow("2", "接待飲食費損金算入基準額", isMealsComplete ? entertainmentHalf : null, CALC),
      filingRow("3", "定額控除限度額", isMealsComplete ? entertainmentFlat : null, CALC),
      filingRow("4", "損金算入限度額", isMealsComplete ? entertainmentDeduction : null, CALC),
      filingRow("5", "損金不算入額", entertainmentAdd, CALC),
      filingRow("6", "交際費の帳簿額", entertainment, BOOK),
      filingRow("7", "交際費から控除される費用の額", isMealsComplete ? excluded : null, "飲食明細"),
      filingRow("9", "うち接待飲食費の額", isMealsComplete ? positive(meals) : null, "飲食明細"),
    ]),
    ...fixed.sections,
    form("benefits", "適用額明細書", [
      filingRow(
        "00380",
        "措法42条の3の2第1項 軽減税率の適用額",
        rate.reducedRateBp === 1500 ? (brackets?.reducedIncome ?? null) : null,
        "別表一次葉二 74",
      ),
      filingRow("00277", "措法67条の5第1項 少額減価償却資産", fixed.smallCost, "別表十六（七）8"),
    ]),
  ];
  const adjustments = [
    form("schedule-4", "別表四 所得の金額の計算（簡易様式）", [
      filingRow("1①", "当期利益又は当期欠損の額", netIncome, "損益計算書"),
      filingRow("4①・②", "損金経理をした納税充当金（帳簿計上額）", bookedTaxes, "損益計算書"),
      filingRow("6", "減価償却の償却超過額", fixed.excess, "別表十六"),
      filingRow("8", "交際費等の損金不算入額", entertainmentAdd, "別表十五 5"),
      ...changes
        .filter((item) => !item.key.endsWith("Subtract"))
        .map((item) =>
          filingRow(
            item.field,
            item.name,
            item.amount,
            `${INPUT}・${item.retained ? "留保" : "社外流出"}`,
          ),
        ),
      ...changes
        .filter((item) => item.key.endsWith("Subtract"))
        .map((item) => filingRow(item.field, item.name, item.amount, `${INPUT}・留保`)),
      filingRow("29", "法人税額から控除される所得税額", withholding, "別表六（一）6③"),
      filingRow("43①", "欠損金控除前所得金額", beforeLoss, CALC),
      filingRow("44", "欠損金等の当期控除額", loss.deduction, "別表七（一）4"),
      filingRow("52①", "所得金額又は欠損金額", income, CALC),
      filingRow("52②", "留保所得金額又は欠損金額", retained, CALC),
    ]),
    form("schedule-5-1", "別表五（一） 利益積立金額", [
      filingRow("26④", "納税充当金の期末残高", unpaid, "別表五（二）⑥"),
      filingRow("31①", "期首の利益積立金額", openingReserve, INPUT),
      filingRow(
        "31②・③",
        "当期の増減",
        closingReserve !== null && openingReserve !== null ? closingReserve - openingReserve : null,
        "別表四・別表五（二）",
      ),
      filingRow("31④", "差引翌期首現在利益積立金額", closingReserve, CALC),
    ]),
  ];

  const localTax = (key: CorporateTaxEstimate["lines"][number]["key"], scope: boolean) =>
    scope ? (moneyLine(key)?.amount ?? null) : null;
  const settings = source.company.localTax;
  const localScope = !!settings?.prefecture.name && !!settings.municipality.name;
  const tokyo = settings && isTokyoWard(settings);
  const prefecture = localTax("prefecture_tax", localScope);
  const municipality = localTax("municipal_tax", localScope);
  const local = [
    form(
      "prefecture",
      tokyo ? "第六号様式 都民税・事業税" : "第六号様式 道府県民税・事業税",
      [
        filingRow(
          "⑤",
          tokyo ? "都民税 法人税割の課税標準" : "県民税 法人税割の課税標準",
          localScope ? (moneyLine("prefecture_tax")?.base ?? null) : null,
          "別表一・地方税の端数処理",
        ),
        filingRow("⑬", tokyo ? "都民税 法人税割" : "道府県民税 法人税割", prefecture, CALC),
        filingRow(
          "⑰",
          "均等割の対象月数",
          localScope && estimate ? String(estimate.localMonths) : null,
          "会計期間",
        ),
        filingRow(
          "⑱",
          tokyo ? "都民税 均等割" : "道府県民税 均等割",
          localTax("prefecture_per_capita", localScope),
          CALC,
        ),
        filingRow("㉜", "事業税 所得割", localTax("enterprise_tax", localScope), CALC),
        filingRow("55", "特別法人事業税", localTax("special_enterprise_tax", localScope), CALC),
      ],
      localForms.get(settings?.prefecture.name ?? "") ?? null,
    ),
    ...(tokyo
      ? []
      : [
          form(
            "municipality",
            "第二十号様式 市町村民税",
            [
              filingRow(
                "⑤（課税標準）",
                "市民税 法人税割の課税標準",
                localScope ? (moneyLine("municipal_tax")?.base ?? null) : null,
                "別表一・地方税の端数処理",
              ),
              filingRow("⑫", "市町村民税 法人税割", municipality, CALC),
              filingRow(
                "⑯",
                "均等割の対象月数",
                localScope && estimate ? String(estimate.localMonths) : null,
                "会計期間",
              ),
              filingRow(
                "⑰",
                "市町村民税 均等割",
                localTax("municipal_per_capita", localScope),
                CALC,
              ),
            ],
            localForms.get(settings?.municipality.name ?? "") ?? null,
          ),
        ]),
  ];
  return {
    sections: [...national, ...adjustments, ...local],
    adjustments,
    local,
    intermediate: previousTaxSections(period, statements.previousFiscalYear, previous, settings),
    mealEntries: entries
      .filter(
        ({ entry, entertainment }) =>
          !entry.reversalOfId &&
          entertainment > 0n &&
          (entry.status === "posted" ||
            (entry.status === "voided" && !inPeriodReversals.has(entry.id))),
      )
      .map(({ entry, entertainment }) => ({
        entryNo: entry.no,
        date: entry.entryDate,
        description: entry.description,
        amount: entertainment,
      })),
    figures: {
      netIncome,
      assessableIncome: beforeLoss,
      incomeAfterLoss: income,
      retainedIncome: retained,
      openingReserve,
      closingReserve,
      unpaidFromPayments: unpaid,
      depreciation: fixed.depreciation,
      entertainment,
      lossesOpening: loss.start,
      lossesNext: loss.next,
      corporationTaxBase: moneyLine("prefecture_tax")?.base ?? null,
      corporateTax: netTax,
      localMonths: estimate?.localMonths ?? null,
    },
  };
}
