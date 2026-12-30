import { getCompany, listFiscalYears } from "@niho-finance/db";
import { isFoundingYear } from "@niho-finance/ledger";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { PreBookForm } from "./pre-book-form";

export const metadata = { title: "導入前の期" };

export default async function PreBookPage() {
  const prisma = await db();
  const [company, years, user] = await Promise.all([
    getCompany(prisma),
    listFiscalYears(prisma),
    currentUser(),
  ]);
  const first = years[0];
  if (!company || !first || isFoundingYear(first, company.foundedOn))
    redirect("/settings/fiscal-years");
  return (
    <>
      <PageHeader title="導入前の期" back={{ href: "/settings/fiscal-years", label: "会計期間" }} />
      <PreBookForm
        firstNo={first.no}
        initial={company.preBookTax}
        readOnly={user.state === "unregistered" || user.role !== "owner"}
      />
    </>
  );
}
