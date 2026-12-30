import { getCompany, listFiscalYears, loadOpeningBalance } from "@niho-finance/db";
import { isFoundingYear } from "@niho-finance/ledger";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { currentUser } from "@/lib/authz";
import { OpeningBalanceTable } from "@/app/setup/_components/opening-balance-table";

export const metadata = { title: "開始残高" };

export default async function OpeningBalancePage() {
  const prisma = await db();
  const [company, years, user] = await Promise.all([
    getCompany(prisma),
    listFiscalYears(prisma),
    currentUser(),
  ]);
  const first = years[0];
  if (!company || !first || isFoundingYear(first, company.foundedOn))
    redirect("/settings/handover");
  const view = await loadOpeningBalance(prisma);
  return (
    <>
      <PageHeader title="開始残高" back={{ href: "/settings/handover", label: "引き継ぎ" }} />
      <OpeningBalanceTable
        view={view}
        readOnly={user.state === "unregistered" || user.role !== "owner"}
      />
    </>
  );
}
