import { getExpenseReport, listExpenseReports, listPaymentRequests } from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatAmountDisplay, formatDateTime, formatYenDisplay } from "@/lib/format";
import { approvalRows } from "../application-rows";
import { ReportDetail } from "../report-detail";

export default async function ExpenseReportPage({
  params,
  searchParams,
}: PageProps<"/me/expenses/[id]">) {
  const { id } = await params;
  const { from } = await searchParams;
  const user = await selfServiceIdentity();
  const prisma = await db();
  const report = await getExpenseReport(prisma, id, user);
  if (!report) notFound();

  const accounting = user.role === "accountant" || user.role === "owner";
  const fromActions = accounting && from === "actions";
  const back = fromActions
    ? { href: "/actions?category=payment", label: "要対応" }
    : { href: "/me/expenses", label: "本人の画面" };
  const approving = (report.approverId === user.id && report.claimantId !== user.id) || fromActions;

  if (!approving) {
    return (
      <>
        <SelfServiceHeader title={report.title} back={{ ...back, label: "申請" }} />
        <ReportDetail report={report} user={user} sheet />
      </>
    );
  }

  const [{ approvals }, payments] = await Promise.all([
    listExpenseReports(prisma, user),
    listPaymentRequests(prisma, user, "self_service"),
  ]);
  const waiting = approvalRows(approvals, payments, user.id);
  const queuedTotal = waiting.reduce((sum, row) => sum + (row.total ?? 0n), 0n);
  return (
    <>
      <SelfServiceHeader
        title="承認"
        back={back}
        meta={
          waiting.length ? `${waiting.length} 件 · ${formatYenDisplay(queuedTotal)} 円` : "0 件"
        }
      />
      <div className="grid items-start gap-5 md:grid-cols-[minmax(13rem,16rem)_minmax(0,1fr)]">
        <div className="min-w-0 md:col-start-2 md:row-start-1">
          <ReportDetail report={report} user={user} />
        </div>
        <nav
          aria-label="承認待ちの申請"
          className="overflow-hidden rounded-card border border-border md:col-start-1 md:row-start-1"
        >
          <ul className="divide-y divide-border">
            {waiting.map((row) => {
              const selected = row.id === report.id && row.kind === "立替精算";
              const href =
                fromActions && row.kind === "立替精算" ? `${row.href}?from=actions` : row.href;
              return (
                <li key={row.href}>
                  <Link
                    href={href}
                    aria-current={selected ? "page" : undefined}
                    className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2.5 text-sm hover:bg-surface-2 ${selected ? "bg-primary-soft" : ""}`}
                  >
                    <span className="break-words">
                      <span className="block font-semibold">{row.applicant ?? "申請者"}</span>
                      <span className="block text-xs text-muted">
                        {row.kind} · {formatDateTime(row.date).slice(0, 10)}
                      </span>
                    </span>
                    <span className="num">{formatAmountDisplay(row.total)}</span>
                  </Link>
                </li>
              );
            })}
            {!waiting.length ? (
              <li className="px-3 py-4 text-sm text-muted">承認待ちはありません</li>
            ) : null}
          </ul>
        </nav>
      </div>
    </>
  );
}
