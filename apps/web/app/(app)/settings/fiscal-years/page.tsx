import {
  getCompany,
  listCloseOptions,
  listFiscalYears,
  loadConsumptionTaxAssessments,
  proposeNextFiscalYear,
  todayInJapan,
} from "@niho-finance/db";
import { isFoundingYear } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { DEFAULT_FISCAL_YEAR_END_MONTH } from "@/lib/form-values";
import { FiscalYearsTable } from "./fiscal-years-table";

export const metadata: Metadata = { title: "会計期間" };

/** 設定 › 会計期間 (10 §4.2) with 締め (11 §7). Years are never deleted. */
export default async function FiscalYearsPage({
  searchParams,
}: PageProps<"/settings/fiscal-years">) {
  const prisma = await db();
  const [fiscalYears, next, company, user, query] = await Promise.all([
    listFiscalYears(prisma),
    proposeNextFiscalYear(prisma),
    getCompany(prisma),
    currentUser(),
    searchParams,
  ]);
  const assessments = await loadConsumptionTaxAssessments(prisma, fiscalYears, company, next);
  const today = todayInJapan();
  return (
    <>
      <PageHeader title="会計期間" back={{ href: "/settings", label: "設定" }} />
      <FiscalYearsTable
        fiscalYears={fiscalYears}
        founding={
          !!company && !!fiscalYears[0] && isFoundingYear(fiscalYears[0], company.foundedOn)
        }
        nextMissing={assessments.proposed?.missingBefore}
        canManage={user.state !== "unregistered" && user.role === "owner"}
        openNext={query.next === "1"}
        today={today}
        next={next}
        assessments={assessments.years}
        nextTaxable={assessments.proposed?.taxable ?? null}
        fiscalYearEndMonth={company?.fiscalYearEndMonth ?? DEFAULT_FISCAL_YEAR_END_MONTH}
        closeOptions={Object.fromEntries(
          fiscalYears.map((year) => [year.id, listCloseOptions(year, today)]),
        )}
      />
    </>
  );
}
