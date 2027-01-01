import { dateParts, lastDayOfMonth, addDays } from "@niho-finance/ledger";
import { filingRow, type FilingSection } from "./filing-rows";
import type { FinancialStatementsReport } from "./report";
import { yearEntries, type FinancialStatementsSource } from "./source";

export function buildBusinessOverviewFiling(
  source: FinancialStatementsSource,
  report: FinancialStatementsReport,
  employees: number | null,
  paymentEntryIds: ReadonlySet<string>,
): FilingSection {
  const year = report.fiscalYear;
  const accounts = new Map(source.accounts.map((row) => [row.id, row]));
  const withholding = new Set(
    source.subAccounts.filter((row) => row.name.includes("源泉所得税")).map((row) => row.id),
  );
  const periods = new Map<
    string,
    { sales: bigint; purchases: bigint; payroll: bigint; withheld: bigint }
  >();
  for (let day = year.startDate; day <= year.endDate;) {
    periods.set(day.slice(0, 7), { sales: 0n, purchases: 0n, payroll: 0n, withheld: 0n });
    const { year: calendarYear, month } = dateParts(day);
    day = addDays(lastDayOfMonth(calendarYear, month), 1);
  }
  const { during } = yearEntries(source, year);
  for (const entry of during) {
    const amounts = periods.get(entry.entryDate.slice(0, 7));
    if (!amounts) continue;
    for (const line of entry.lines) {
      const account = accounts.get(line.accountId);
      const debit = line.side === "debit" ? line.amount : -line.amount;
      if (account?.group === "sales") amounts.sales -= debit;
      const inventory =
        account?.standardChart !== false && (account?.code === "5010" || account?.code === "5020");
      if (account?.group === "cost_of_sales" && !inventory) amounts.purchases += debit;
      if (
        account?.code === "5200" ||
        account?.code === "5210" ||
        (account?.code === "5215" && account.standardChart !== false)
      )
        amounts.payroll += debit;
      if (!paymentEntryIds.has(entry.id) && line.subAccountId && withholding.has(line.subAccountId))
        amounts.withheld -= debit;
    }
  }
  const rows = [
    filingRow("法人名", "法人名", source.company.name, "会社情報"),
    filingRow("事業年度", "事業年度の期間", `${year.startDate}〜${year.endDate}`, "会計期間"),
    filingRow("所在地", "本店の所在地", source.company.address, "会社情報"),
    filingRow("1", "事業内容", null, "事業の実態"),
    filingRow("4", "期末従業員数", employees === null ? null : String(employees), "従業員名簿"),
    filingRow(
      "10 売上高",
      "売上（収入）高（千円）",
      report.incomeStatement.sales / 1_000n,
      "損益計算書",
    ),
    filingRow(
      "10 当期利益",
      "税引前当期損益（千円）",
      report.incomeStatement.subtotals.pretaxIncome / 1_000n,
      "損益計算書",
    ),
    filingRow(
      "10 資産の部",
      "資産の部合計（千円）",
      report.balanceSheet.assets / 1_000n,
      "貸借対照表",
    ),
    filingRow(
      "10 負債の部",
      "負債の部合計（千円）",
      report.balanceSheet.liabilities / 1_000n,
      "貸借対照表",
    ),
    ...[...periods].flatMap(([month, row]) => [
      filingRow("18", `${month} 売上（千円）`, row.sales / 1_000n, "帳簿"),
      filingRow("18", `${month} 仕入（千円）`, row.purchases / 1_000n, "帳簿"),
      filingRow("18", `${month} 人件費（千円）`, row.payroll / 1_000n, "帳簿"),
      filingRow(
        "18",
        `${month} 源泉徴収税額（円）`,
        withholding.size ? row.withheld : null,
        "預り金の源泉所得税",
      ),
    ]),
  ];
  return {
    id: "business-overview",
    title: "法人事業概況説明書",
    edition: "国税庁 様式35",
    url: "https://www.nta.go.jp/law/tsutatsu/kobetsu/hojin/010705/01.htm",
    rows,
  };
}
