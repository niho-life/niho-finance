import { FinancialStatementPage } from "../_components/financial-statement-page";

export const metadata = { title: "損益計算書" };

export default async function IncomeStatementPage({
  searchParams,
}: PageProps<"/reports/income-statement">) {
  return <FinancialStatementPage tab="income-statement" searchParams={await searchParams} />;
}
