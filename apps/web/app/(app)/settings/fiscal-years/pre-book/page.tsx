import { getCompany, listFiscalYears } from "@niho-finance/db";
import {
  addDays,
  addMonthsClamped,
  isFoundingYear,
  type FiscalYearPeriod,
} from "@niho-finance/ledger";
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
  // The two years before the book, a year each and not before the founding date.
  const proposals: ({ no: number } & FiscalYearPeriod)[] = [];
  let next: { no: number; startDate: FiscalYearPeriod["startDate"] } = first;
  while (next.no > Math.max(1, first.no - 2)) {
    const no: number = next.no - 1;
    const saved = company.preBookTax.years.find((year) => year.no === no);
    const yearBefore = addMonthsClamped(next.startDate, -12);
    const proposal = {
      no,
      startDate:
        saved?.startDate ??
        (no === 1 || yearBefore < company.foundedOn ? company.foundedOn : yearBefore),
      endDate: addDays(next.startDate, -1),
    };
    proposals.push(proposal);
    next = proposal;
  }
  return (
    <>
      <PageHeader title="導入前の期" back={{ href: "/settings/fiscal-years", label: "会計期間" }} />
      <PreBookForm
        proposals={proposals}
        initial={company.preBookTax}
        readOnly={user.state === "unregistered" || user.role !== "owner"}
      />
    </>
  );
}
