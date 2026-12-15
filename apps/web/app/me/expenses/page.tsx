import { expenseReportLines, EXPENSE_REPORT_LABELS, listExpenseReports } from "@niho-finance/db";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatYenDisplay } from "@/lib/format";

export const metadata = { title: "申請" };

export default async function SelfExpenseList() {
  const user = await selfServiceIdentity();
  const { own, approvals } = await listExpenseReports(await db(), user);
  return (
    <>
      <PageHeader
        title="申請"
        actions={
          <ButtonLink href="/me/expenses/new" variant="primary">
            立替精算を申請
          </ButtonLink>
        }
      />
      {approvals.length ? (
        <section className="mb-6">
          <h2 className="mb-1 font-semibold">承認待ち {approvals.length} 件</h2>
          <ul className="divide-y divide-border border-y border-border">
            {approvals.map((report) => (
              <li key={report.id}>
                <Link href={`/me/expenses/${report.id}`} className="block px-1 py-3">
                  <span className="font-medium">{report.title}</span>
                  <span className="ml-2 text-sm text-muted">
                    {report.claimant.name ?? "申請者"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {own.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {own.map((report) => (
            <li key={report.id}>
              <Link
                href={`/me/expenses/${report.id}`}
                className="flex flex-wrap justify-between gap-2 px-1 py-3"
              >
                <span className="min-w-0 break-words font-medium">{report.title}</span>
                <span className="text-sm text-muted">
                  {EXPENSE_REPORT_LABELS[report.status]} ·{" "}
                  {formatYenDisplay(
                    expenseReportLines(report.lines).reduce(
                      (total, line) => total + BigInt(line.amount),
                      0n,
                    ),
                  )}{" "}
                  円
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">立替精算の申請はありません。</p>
      )}
    </>
  );
}
