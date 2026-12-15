import { FinancialStatementPage } from "../_components/financial-statement-page";

export const metadata = { title: "貸借対照表" };

export default async function BalanceSheetPage({
  searchParams,
}: PageProps<"/reports/balance-sheet">) {
  return <FinancialStatementPage tab="balance-sheet" searchParams={await searchParams} />;
}
