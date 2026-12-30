import { getCompany, listFiscalYears, loadOpeningBalance } from "@niho-finance/db";
import { isFoundingYear } from "@niho-finance/ledger";
import Link from "next/link";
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
    redirect("/settings/fiscal-years");
  const view = await loadOpeningBalance(prisma);
  return (
    <>
      <PageHeader title="開始残高" back={{ href: "/settings/fiscal-years", label: "会計期間" }} />
      {view.entryId && (
        <Link
          className="mb-4 block text-sm font-bold underline underline-offset-4"
          href="/settings/fiscal-years/carried-trades"
        >
          売掛金・買掛金の引き継ぎ
        </Link>
      )}
      <OpeningBalanceTable
        view={view}
        readOnly={user.state === "unregistered" || user.role !== "owner"}
      />
    </>
  );
}
