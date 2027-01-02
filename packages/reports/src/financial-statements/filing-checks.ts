import { isLossUsable } from "@niho-finance/ledger";
import { buildTrialBalance } from "../trial-balance";
import { buildAccountDetails } from "./account-details";
import type { buildConsumptionFiling } from "./consumption-filing";
import {
  nationalTax,
  netOfTax,
  ratesOf,
  roundDown,
  taxRateKeyOf,
  totalOf,
} from "./consumption-rates";
import type { CorporateFilingReport } from "./corporate-filing";
import { hot010SourceRows } from "./etax/hot010";
import type { CorporateFilingInputs } from "./filing-inputs";
import type { FilingSection } from "./filing-rows";
import type { FinancialStatementsReport } from "./report";
import type { FinancialStatementsSource } from "./source";

type CheckValue = { name: string; value: bigint | null };
type CheckStatus = "mismatch" | "pending" | "match";
export interface FilingCheck {
  key: string;
  label: string;
  status: CheckStatus;
  values: CheckValue[];
  href: string;
}

const val = (name: string, value: bigint | null): CheckValue => ({ name, value });

export function compareFilingValues(
  key: string,
  label: string,
  values: CheckValue[],
  href: string,
): FilingCheck {
  const known = values.filter((row) => row.value !== null);
  return {
    key,
    label,
    values,
    href,
    status:
      new Set(known.map((row) => row.value)).size > 1
        ? "mismatch"
        : known.length !== values.length
          ? "pending"
          : "match",
  };
}

function amount(sections: readonly FilingSection[], id: string, field: string): bigint | null {
  const value = sections
    .find((section) => section.id === id)
    ?.rows.find((row) => row.field === field)?.value;
  return typeof value === "bigint" ? value : null;
}

export function buildFilingChecks(args: {
  source: FinancialStatementsSource;
  statements: FinancialStatementsReport;
  corporate: CorporateFilingReport;
  inputs: CorporateFilingInputs;
  previousInput: CorporateFilingInputs | null;
  previousCorporate: CorporateFilingReport | null;
  consumption: ReturnType<typeof buildConsumptionFiling>;
}) {
  const { source, statements, corporate, previousInput, previousCorporate, consumption, inputs } =
    args;
  const { fiscalYear: year } = statements;
  const rows = corporate.sections;
  const form = (id: string, field: string) => amount(rows, id, field);
  const checks: FilingCheck[] = [];
  const add = (key: string, title: string, href: string, ...values: CheckValue[]) =>
    checks.push(compareFilingValues(key, title, values, href));
  const balance = buildTrialBalance(source, {
    fiscalYear: year,
    from: year.startDate,
    to: year.endDate,
    preset: "year",
    segmentId: null,
  });
  const netIncomeCode = statements.edition.layout.incomeStatementTotals.find(
    (row) => row.value && "income" in row.value && row.value.income === "netIncome",
  )?.code;
  const hotIncome = hot010SourceRows(statements, "PL").find(
    (row) => row.code === netIncomeCode,
  )?.value;
  add(
    "profit",
    "当期純利益",
    `/closing/statements?fy=${year.no}`,
    val("損益計算書", statements.incomeStatement.netIncome),
    val("別表四 1①", form("schedule-4", "1①")),
    val("財務諸表 CSV", typeof hotIncome === "bigint" ? hotIncome : null),
  );
  add(
    "income",
    "所得金額",
    "#schedule-4",
    val("別表四 52①", form("schedule-4", "52①")),
    val("別表一 1", form("schedule-1", "1")),
  );
  const opening = form("schedule-5-1", "31①");
  const retained = form("schedule-4", "52②");
  const taxes = inputs.taxPayments
    ?.filter((row) => ["3", "4", "8", "9", "13", "14"].includes(row.code))
    .reduce((total, row) => total + BigInt(row.assessed), 0n);
  add(
    "reserve",
    "利益積立金",
    "#schedule-5-1",
    val(
      "期首＋留保－中間・確定税額",
      opening !== null && retained !== null && taxes !== undefined
        ? opening + retained - taxes
        : null,
    ),
    val("別表五（一）31④", form("schedule-5-1", "31④")),
  );

  const balanceById = new Map(
    balance.balanceSheet.rows.flatMap((row) =>
      row.kind === "account" && row.accountId ? [[row.accountId, row.value.balance] as const] : [],
    ),
  );
  const accountBalance = (code: string) =>
    source.accounts
      .filter((row) => row.code === code)
      .reduce((total, row) => total + (balanceById.get(row.id) ?? 0n), 0n);
  if (consumption) {
    const payable = accountBalance("2130");
    const receivable = accountBalance("1250");
    const filed = consumption.figures.total;
    const booked = filed === null ? null : filed >= 0n ? payable : -receivable;
    add(
      "consumption-payable",
      "未払消費税等（帳簿）",
      "/closing",
      val("未払消費税等（帳簿）", booked),
      val("申告の納付税額", filed),
    );
  }
  add(
    "unpaid",
    "納税充当金・未払法人税等",
    "#schedule-5-2",
    val("帳簿の未払法人税等", accountBalance("2120")),
    val("別表五（一）26④", form("schedule-5-1", "26④")),
    val("別表五（二）⑥", form("schedule-5-2", "⑥ 照合用合計")),
  );
  const depreciation = balance.incomeStatement.rows
    .filter((row) => row.kind === "account" && row.code === "5460")
    .reduce((total, row) => total + row.value.period, 0n);
  add(
    "depreciation",
    "減価償却",
    `/closing/assets?year=${year.no}`,
    val("損益計算書の減価償却費", depreciation),
    val("別表十六・固定資産台帳", corporate.figures.depreciation),
  );
  const transferred = previousInput?.carriedLosses
    ?.filter((row) => isLossUsable(row.startDate, year.startDate))
    .reduce((total, row) => total + BigInt(row.remaining), 0n);
  const initial = inputs.priorLosses
    ?.filter((row) => isLossUsable(row.startDate, year.startDate) && row.endDate < year.startDate)
    .reduce((total, row) => total + BigInt(row.remaining), 0n);
  add(
    "loss",
    "欠損金の繰越し",
    "#schedule-7-1",
    val("別表七（一）3 計", corporate.figures.lossesOpening),
    val(
      inputs.priorLosses ? "確認済みの初期明細" : "前期の翌期繰越額",
      initial ?? (statements.isFoundingYear ? 0n : (transferred ?? null)),
    ),
  );
  const details = buildAccountDetails(source, year.id);
  for (const code of ["1100", "1200", "2100"]) {
    const name = source.accounts.find((row) => row.code === code)?.name;
    if (!name) continue;
    const detail = details.rows
      .filter((row) => !row.total && row.accountCode === code)
      .reduce((total, row) => total + (row.closing ?? 0n), 0n);
    add(
      `account:${code}`,
      `${name}の内訳`,
      `/closing/statements?fy=${year.no}#exports`,
      val("貸借対照表への帳簿残高", accountBalance(code)),
      val("勘定科目内訳明細書", detail),
    );
  }
  const grossTax = form("schedule-1", "2");
  const municipal = rows.some((section) => section.id === "municipality");
  const localBase = grossTax === null ? null : (grossTax / 1_000n) * 1_000n;
  add(
    "local-base",
    "地方税の法人税割",
    "#prefecture",
    val("別表一から求めた課税標準", localBase),
    val("第六号様式 ⑤", form("prefecture", "⑤")),
    ...(municipal ? [val("第二十号様式 ⑤", form("municipality", "⑤（課税標準）"))] : []),
  );
  const months = corporate.figures.localMonths;
  const localMonths = (id: string, field: string) => {
    const value = rows
      .find((section) => section.id === id)
      ?.rows.find((row) => row.field === field)?.value;
    return typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : null;
  };
  add(
    "local-months",
    "均等割の月数",
    municipal ? "#municipality" : "#prefecture",
    val("会計期間の対象月数", months === null ? null : BigInt(months)),
    val("第六号様式 ⑰", localMonths("prefecture", "⑰")),
    ...(municipal ? [val("第二十号様式 ⑯", localMonths("municipality", "⑯"))] : []),
  );
  if (consumption) {
    const base = ratesOf((rate) => {
      const net = consumption.summary.categories.reduce(
        (sum, row) =>
          row.direction === "sales" && taxRateKeyOf(row.code) === rate
            ? sum + row.amountInclusive
            : sum,
        0n,
      );
      return roundDown(netOfTax(net + consumption.figures.refundGross[rate], rate), 1_000n);
    });
    const onBooks = (value: bigint) =>
      val("帳簿の税区分別集計から計算", consumption.validBasis ? value : null);
    add(
      "consumption-base",
      "消費税の課税標準額",
      "#consumption-second",
      onBooks(totalOf(base)),
      val("申告書第二表 ①", amount(consumption.sections, "consumption-second", "①")),
    );
    add(
      "consumption-tax",
      "消費税の税額",
      "#consumption-first",
      onBooks(totalOf(ratesOf((rate) => nationalTax(base[rate], rate)))),
      val("申告書第一表 ②", amount(consumption.sections, "consumption-first", "②")),
    );
    if (consumption.issues.length || consumption.figures.total === null) {
      add("consumption-inputs", "消費税の入力", "#consumption-inputs", val("転記する税額", null));
    }
  }
  const order: Record<CheckStatus, number> = { mismatch: 0, pending: 1, match: 2 };
  checks.sort((a, b) => order[a.status] - order[b.status]);
  const abs = (value: bigint) => (value < 0n ? -value : value);
  const comparisons = (
    [
      ["所得", "incomeAfterLoss"],
      ["法人税額", "corporateTax"],
      ["交際費", "entertainment"],
    ] as const
  ).flatMap(([label, field]) => {
    const previous = previousCorporate?.figures[field];
    const current = corporate.figures[field];
    if (
      previous === undefined ||
      previous === null ||
      current === null ||
      current === previous ||
      abs(current - previous) * 5n < abs(previous)
    )
      return [];
    return [{ label, previous, current, difference: current - previous }];
  });
  return { checks, comparisons, ready: checks.every((check) => check.status === "match") };
}
